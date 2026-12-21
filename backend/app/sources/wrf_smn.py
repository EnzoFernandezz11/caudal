"""SMN WRF 4 km high-resolution forecast (AWS Open Data s3://smn-ar-wrf) connector."""

from __future__ import annotations

import asyncio
import io
import os
import re
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx
import numpy as np

try:
    import h5netcdf
except ImportError:  # pragma: no cover
    h5netcdf = None  # type: ignore[assignment]

DEFAULT_WRF_BASE_URL = "https://smn-ar-wrf.s3.us-west-2.amazonaws.com"
_KEY_RE = re.compile(r"<Key>([^<]+WRFDETAR_01H_(\d{8})_(\d{2})_(\d{3})\.nc)</Key>")


def _is_enabled() -> bool:
    return (os.getenv("RIOS_ENABLE_WRF") or "1").strip() != "0"


def _upper_bbox(river: dict[str, Any]) -> tuple[float, float, float, float]:
    pts: list[tuple[float, float]] = []
    hw = river.get("headwater") or {}
    if hw.get("lat") is not None and hw.get("lon") is not None:
        pts.append((float(hw["lon"]), float(hw["lat"])))
    coords = (river.get("geometry") or {}).get("coordinates") or []
    for lon, lat in coords[: max(2, len(coords) // 2)]:
        pts.append((float(lon), float(lat)))
    if not pts:
        return (-65.0, -32.2, -64.3, -31.2)
    lons = [p[0] for p in pts]
    lats = [p[1] for p in pts]
    pad = 0.04
    return (min(lons) - pad, min(lats) - pad, max(lons) + pad, max(lats) + pad)


def extract_wrf_pp_by_river(nc_bytes: bytes, rivers: list[dict[str, Any]]) -> dict[str, float]:
    """Read accumulated PP (mm) max over each river's upper basin from a WRFDETAR_01H NetCDF4 file."""
    if h5netcdf is None:
        return {}
    out: dict[str, float] = {}
    with h5netcdf.File(io.BytesIO(nc_bytes), "r") as ds:
        lat = ds.variables["lat"][:]
        lon = ds.variables["lon"][:]
        pp_var = ds.variables["PP"]
        pp = pp_var[0, :, :] if len(pp_var.shape) == 3 else pp_var[:, :]
        fill = float(pp_var.attrs.get("_FillValue", 1e20))
        for river in rivers:
            min_lon, min_lat, max_lon, max_lat = _upper_bbox(river)
            mask = (
                (lat >= min_lat)
                & (lat <= max_lat)
                & (lon >= min_lon)
                & (lon <= max_lon)
                & (pp < fill * 0.5)
                & (pp >= 0.0)
            )
            vals = pp[mask]
            if vals.size:
                out[river["slug"]] = round(float(vals.max()), 2)
    return out


async def fetch_wrf_smn(
    client: httpx.AsyncClient,
    rivers: list[dict[str, Any]],
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    """Fetch 4 km WRF-SMN 3h and 12h rain forecast for all rivers."""
    now = now_utc or datetime.now(timezone.utc)
    mock_url = (os.getenv("RIOS_WRF_MOCK_URL") or "").strip()
    if mock_url:
        try:
            resp = await client.get(mock_url, timeout=8.0)
            if resp.status_code == 200:
                data = resp.json()
                if isinstance(data, dict) and "by_river" in data:
                    return data
        except Exception:
            return {"status": "unavailable", "updated_at": None, "by_river": {}}

    if not _is_enabled() or h5netcdf is None:
        return {"status": "unavailable", "updated_at": None, "by_river": {}}

    base = (os.getenv("RIOS_WRF_BASE_URL") or DEFAULT_WRF_BASE_URL).rstrip("/")
    dates = [now, now - timedelta(days=1)]
    found_keys: list[tuple[str, str, str, int]] = []

    for d in dates:
        prefix = f"DATA/WRF/DET/{d:%Y/%m/%d}/"
        try:
            r = await client.get(base, params={"list-type": 2, "prefix": prefix}, timeout=10.0)
            if r.status_code != 200:
                continue
            for full_key, ymd, cyc, fhr in _KEY_RE.findall(r.text):
                found_keys.append((full_key, ymd, cyc, int(fhr)))
            if found_keys:
                break
        except Exception:
            continue

    if not found_keys:
        return {"status": "unavailable", "updated_at": None, "by_river": {}}

    latest_ymd, latest_cyc = max((ymd, cyc) for _, ymd, cyc, _ in found_keys)
    cycle_dt = datetime(
        int(latest_ymd[:4]), int(latest_ymd[4:6]), int(latest_ymd[6:8]), int(latest_cyc), tzinfo=timezone.utc
    )
    lead_now = max(0, int((now - cycle_dt).total_seconds() // 3600))
    f_start = lead_now
    f_3h = min(72, lead_now + 3)
    f_12h = min(72, lead_now + 12)

    by_fhr = {fhr: k for k, ymd, cyc, fhr in found_keys if ymd == latest_ymd and cyc == latest_cyc}
    if f_3h not in by_fhr or (f_start > 0 and f_start not in by_fhr):
        return {"status": "unavailable", "updated_at": None, "by_river": {}}
    needed_fhrs = sorted({f for f in (f_start, f_3h, f_12h) if f in by_fhr})

    async def _dl_parse(fhr: int) -> tuple[int, dict[str, float]]:
        key = by_fhr[fhr]
        try:
            resp = await client.get(f"{base}/{key}", timeout=25.0)
            if resp.status_code != 200:
                return fhr, {}
            return fhr, extract_wrf_pp_by_river(resp.content, rivers)
        except Exception:
            return fhr, {}

    parsed_pairs = await asyncio.gather(*(_dl_parse(f) for f in needed_fhrs))
    pp_by_fhr = dict(parsed_pairs)
    if not pp_by_fhr.get(f_3h) or (f_start > 0 and not pp_by_fhr.get(f_start)):
        return {"status": "unavailable", "updated_at": None, "by_river": {}}

    by_river: dict[str, dict[str, Any]] = {}
    for river in rivers:
        slug = river["slug"]
        pp0 = pp_by_fhr.get(0, {}).get(slug, 0.0) if f_start == 0 else pp_by_fhr.get(f_start, {}).get(slug)
        pp3 = pp_by_fhr.get(f_3h, {}).get(slug)
        pp12 = pp_by_fhr.get(f_12h, {}).get(slug)
        by_river[slug] = {
            "wrf_next_3h_mm": round(max(0.0, pp3 - pp0), 2) if (pp0 is not None and pp3 is not None) else None,
            "wrf_next_12h_mm": round(max(0.0, pp12 - pp0), 2) if (pp0 is not None and pp12 is not None) else None,
            "cycle": f"{latest_ymd}_{latest_cyc}Z",
        }

    return {
        "status": "live",
        "updated_at": now.isoformat(),
        "cycle": f"{latest_ymd}_{latest_cyc}Z",
        "by_river": by_river,
    }
