"""NOAA GOES-19 satellite nowcasting: Enterprise RRQPE rainfall rate (~2.5 km) + GLM lightning."""

from __future__ import annotations

import asyncio
import io
import math
import os
import re
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx
import numpy as np
from shapely.geometry import Point, shape

try:
    import h5netcdf
except ImportError:  # pragma: no cover
    h5netcdf = None  # type: ignore[assignment]

DEFAULT_RAIN_BUCKET_URL = "https://noaa-enterprise-rainrate-pds.s3.amazonaws.com"
DEFAULT_GLM_BUCKET_URL = "https://noaa-goes19.s3.amazonaws.com"
_KEY_RE = re.compile(r"<Key>([^<]+\.nc)</Key>")


def _is_enabled() -> bool:
    return (os.getenv("RIOS_ENABLE_SATELLITE") or "1").strip() != "0"


def _parse_utc_ts(raw: str) -> datetime:
    dt = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def _latlon_to_abi_xy(
    lat_deg: float,
    lon_deg: float,
    r_eq: float,
    r_pol: float,
    H: float,
    lambda_0_deg: float,
) -> tuple[float, float] | None:
    """Forward geodetic (lat, lon) -> GOES-R ABI fixed-grid scan angles (x, y) in radians."""
    phi = math.radians(lat_deg)
    lam = math.radians(lon_deg)
    lam0 = math.radians(lambda_0_deg)
    e2 = (r_eq**2 - r_pol**2) / (r_eq**2)
    phi_c = math.atan((r_pol**2 / r_eq**2) * math.tan(phi))
    r_c = r_pol / math.sqrt(1.0 - e2 * (math.cos(phi_c) ** 2))
    sx = H - r_c * math.cos(phi_c) * math.cos(lam - lam0)
    sy = -r_c * math.cos(phi_c) * math.sin(lam - lam0)
    sz = r_c * math.sin(phi_c)
    if H * (H - sx) < (sy**2 + ((r_eq**2 / r_pol**2) * sz**2)):
        return None
    r_sat = math.sqrt(sx**2 + sy**2 + sz**2)
    x_rad = math.asin(-sy / r_sat)
    y_rad = math.atan(sz / sx)
    return x_rad, y_rad


def _river_headwater_box(river: dict[str, Any]) -> tuple[float, float, float, float]:
    """Return (min_lon, min_lat, max_lon, max_lat) covering headwater + upper channel with ~4 km buffer."""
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
    pad = 0.04  # ~4 km buffer for parallax & storm cells
    return (min(lons) - pad, min(lats) - pad, max(lons) + pad, max(lats) + pad)


async def _list_s3_keys(client: httpx.AsyncClient, bucket_url: str, prefix: str) -> list[str]:
    resp = await client.get(bucket_url, params={"list-type": 2, "prefix": prefix}, timeout=8.0)
    if resp.status_code != 200:
        return []
    return _KEY_RE.findall(resp.text)


def parse_rrqpe_nc(nc_bytes: bytes, rivers: list[dict[str, Any]]) -> dict[str, float]:
    """Extract max RRQPE (mm/h) over each river's upper basin from GOES-19 ABI-L2-FLDK-RRQPE-AWIPS."""
    if h5netcdf is None:
        return {}
    out: dict[str, float] = {}
    with h5netcdf.File(io.BytesIO(nc_bytes), "r") as ds:
        proj = ds.variables["goes_imager_projection"].attrs
        r_eq = float(proj.get("semi_major_axis", 6378137.0))
        r_pol = float(proj.get("semi_minor_axis", 6356752.3))
        h_sat = float(proj.get("perspective_point_height", 35786023.0))
        H = r_eq + h_sat
        lam0 = float(proj.get("longitude_of_projection_origin", -75.0))

        x_var = ds.variables["x"]
        y_var = ds.variables["y"]
        x_rad = x_var[:] * float(x_var.attrs.get("scale_factor", 1.0)) + float(x_var.attrs.get("add_offset", 0.0))
        y_rad = y_var[:] * float(y_var.attrs.get("scale_factor", 1.0)) + float(y_var.attrs.get("add_offset", 0.0))

        rr_var = ds.variables["RRQPE"]
        fill_val = float(rr_var.attrs.get("_FillValue", -999))
        scale = float(rr_var.attrs.get("scale_factor", 0.1))
        offset = float(rr_var.attrs.get("add_offset", 0.0))

        # First slice whole Sierras bbox once to avoid decompressing full disk
        corners = [
            _latlon_to_abi_xy(-32.5, -65.4, r_eq, r_pol, H, lam0),
            _latlon_to_abi_xy(-30.8, -64.1, r_eq, r_pol, H, lam0),
        ]
        valid_c = [c for c in corners if c is not None]
        if len(valid_c) < 2:
            return {}
        x_lo, x_hi = min(c[0] for c in valid_c) - 0.002, max(c[0] for c in valid_c) + 0.002
        y_lo, y_hi = min(c[1] for c in valid_c) - 0.002, max(c[1] for c in valid_c) + 0.002

        x_idx = np.where((x_rad >= x_lo) & (x_rad <= x_hi))[0]
        y_idx = np.where((y_rad >= y_lo) & (y_rad <= y_hi))[0]
        if len(x_idx) == 0 or len(y_idx) == 0:
            return {}
        y0, y1 = int(y_idx.min()), int(y_idx.max()) + 1
        x0, x1 = int(x_idx.min()), int(x_idx.max()) + 1

        sub_raw = rr_var[y0:y1, x0:x1].astype(np.float32)
        sub_x = x_rad[x0:x1]
        sub_y = y_rad[y0:y1]

        for river in rivers:
            min_lon, min_lat, max_lon, max_lat = _river_headwater_box(river)
            pts = [
                _latlon_to_abi_xy(min_lat, min_lon, r_eq, r_pol, H, lam0),
                _latlon_to_abi_xy(max_lat, max_lon, r_eq, r_pol, H, lam0),
                _latlon_to_abi_xy(min_lat, max_lon, r_eq, r_pol, H, lam0),
                _latlon_to_abi_xy(max_lat, min_lon, r_eq, r_pol, H, lam0),
            ]
            vpts = [p for p in pts if p is not None]
            if not vpts:
                continue
            rx0, rx1 = min(p[0] for p in vpts), max(p[0] for p in vpts)
            ry0, ry1 = min(p[1] for p in vpts), max(p[1] for p in vpts)
            xi = np.where((sub_x >= rx0) & (sub_x <= rx1))[0]
            yi = np.where((sub_y >= ry0) & (sub_y <= ry1))[0]
            if len(xi) == 0 or len(yi) == 0:
                continue
            patch = sub_raw[yi.min() : yi.max() + 1, xi.min() : xi.max() + 1]
            valid = patch[patch != fill_val]
            if valid.size == 0:
                continue
            mm_h = valid * scale + offset
            mm_h = mm_h[(mm_h >= 0.0) & (mm_h <= 250.0)]
            if mm_h.size == 0:
                continue
            out[river["slug"]] = round(float(mm_h.max()), 2)
    return out


def parse_glm_nc(nc_bytes: bytes) -> list[tuple[float, float]]:
    """Extract (lon, lat) flash centroids inside Sierras de Córdoba bbox from GOES-19 GLM-L2-LCFA."""
    if h5netcdf is None:
        return []
    pts: list[tuple[float, float]] = []
    with h5netcdf.File(io.BytesIO(nc_bytes), "r") as ds:
        if "flash_lat" not in ds.variables or "flash_lon" not in ds.variables:
            return []
        lats = ds.variables["flash_lat"][:]
        lons = ds.variables["flash_lon"][:]
        mask = (lats >= -32.6) & (lats <= -30.8) & (lons >= -65.5) & (lons <= -64.0)
        for la, lo in zip(lats[mask], lons[mask]):
            pts.append((float(lo), float(la)))
    return pts


def aggregate_rrqpe_frames(
    frames: list[dict[str, Any]],
    rivers: list[dict[str, Any]],
    now_utc: datetime,
) -> dict[str, dict[str, float | None]]:
    """Integrate 10-min RRQPE frames (mm/h * 1/6 h) into 1h, 3h and 6h satellite rain totals."""
    now_ref = now_utc if now_utc.tzinfo is not None else now_utc.replace(tzinfo=timezone.utc)
    cutoff_6h = now_ref - timedelta(hours=6)
    cutoff_3h = now_ref - timedelta(hours=3)
    cutoff_1h = now_ref - timedelta(hours=1)
    valid_frames = [
        f for f in frames if cutoff_6h <= _parse_utc_ts(f["ts"]) <= now_ref + timedelta(minutes=10)
    ]
    out: dict[str, dict[str, float | None]] = {}
    for river in rivers:
        slug = river["slug"]
        rates_6h = [
            float(f["rates"][slug])
            for f in valid_frames
            if slug in (f.get("rates") or {})
        ]
        if not rates_6h:
            continue
        rates_3h = [
            float(f["rates"][slug])
            for f in valid_frames
            if _parse_utc_ts(f["ts"]) >= cutoff_3h and slug in (f.get("rates") or {})
        ]
        rates_1h = [
            float(f["rates"][slug])
            for f in valid_frames
            if _parse_utc_ts(f["ts"]) >= cutoff_1h and slug in (f.get("rates") or {})
        ]
        # Each 10-min scan represents ~1/6 hour; keep 3h/1h None when no recent scans exist (fail-closed)
        out[slug] = {
            "sat_rate_mm_h": round(rates_3h[-1], 2) if rates_3h else None,
            "sat_rain_1h_mm": round(sum(r / 6.0 for r in rates_1h), 2) if rates_1h else None,
            "sat_rain_3h_mm": round(sum(r / 6.0 for r in rates_3h), 2) if rates_3h else None,
            "sat_rain_6h_mm": round(sum(r / 6.0 for r in rates_6h), 2),
        }
    return out


async def fetch_goes19_nowcast(
    client: httpx.AsyncClient,
    rivers: list[dict[str, Any]],
    prev_frames: list[dict[str, Any]] | None = None,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    """Fetch GOES-19 RRQPE rainfall rate + GLM lightning flashes over headwaters."""
    now = now_utc or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    mock_url = (os.getenv("RIOS_GOES19_MOCK_URL") or "").strip()
    if mock_url:
        try:
            resp = await client.get(mock_url, timeout=8.0)
            if resp.status_code == 200:
                data = resp.json()
                if isinstance(data, dict) and "by_river" in data:
                    return data
        except Exception:
            return {"status": "unavailable", "updated_at": None, "by_river": {}, "frames": prev_frames or []}

    if not _is_enabled() or h5netcdf is None:
        return {"status": "unavailable", "updated_at": None, "by_river": {}, "frames": prev_frames or []}

    rain_bucket = (os.getenv("RIOS_GOES19_RAIN_BASE_URL") or DEFAULT_RAIN_BUCKET_URL).rstrip("/")
    glm_bucket = (os.getenv("RIOS_GOES19_GLM_BASE_URL") or DEFAULT_GLM_BUCKET_URL).rstrip("/")

    # Check current hour and previous hour for latest RRQPE & recent GLM files
    hrs = [now - timedelta(hours=1), now]
    rain_prefixes = sorted({f"G19/ABI-L2-FLDK-RRQPE-AWIPS/{h:%Y/%m/%d/%H}/" for h in hrs})
    glm_prefixes = sorted({f"GLM-L2-LCFA/{h:%Y}/{h.timetuple().tm_yday:03d}/{h:%H}/" for h in hrs})

    try:
        listed = await asyncio.gather(
            *[_list_s3_keys(client, rain_bucket, p) for p in rain_prefixes],
            *[_list_s3_keys(client, glm_bucket, p) for p in glm_prefixes],
            return_exceptions=True,
        )
    except Exception:
        return {"status": "unavailable", "updated_at": None, "by_river": {}, "frames": prev_frames or []}

    rain_keys = [k for res in listed[: len(rain_prefixes)] if isinstance(res, list) for k in res]
    glm_keys = [k for res in listed[len(rain_prefixes) :] if isinstance(res, list) for k in res]

    frames = list(prev_frames or [])
    known_keys = {f.get("key") for f in frames if f.get("key")}
    # Fetch only the latest unseen RRQPE scan (~1.8 MB) and last ~2 min of GLM slices
    new_rain_keys = [k for k in sorted(rain_keys)[-1:] if k not in known_keys]
    glm_recent_keys = sorted(glm_keys)[-6:]  # ~2 min of 20s GLM slices

    async def _dl(url: str) -> bytes | None:
        try:
            r = await client.get(url, timeout=12.0)
            return r.content if r.status_code == 200 else None
        except Exception:
            return None

    rain_bytes_list, glm_bytes_list = await asyncio.gather(
        asyncio.gather(*(_dl(f"{rain_bucket}/{k}") for k in new_rain_keys)),
        asyncio.gather(*(_dl(f"{glm_bucket}/{k}") for k in glm_recent_keys)),
    )

    for key, raw in zip(new_rain_keys, rain_bytes_list):
        if not raw:
            continue
        try:
            rates = parse_rrqpe_nc(raw, rivers)
            if rates:
                # Extract scan time from filename _sYYYYMMDDHHMMSS
                m = re.search(r"_s(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})", key)
                if m:
                    ts = datetime(
                        int(m.group(1)),
                        int(m.group(2)),
                        int(m.group(3)),
                        int(m.group(4)),
                        int(m.group(5)),
                        tzinfo=timezone.utc,
                    )
                else:
                    ts = now
                frames.append({"key": key, "ts": ts.isoformat(), "rates": rates})
        except Exception:
            continue

    cutoff = now - timedelta(hours=6, minutes=15)
    frames = [f for f in frames if _parse_utc_ts(f["ts"]) >= cutoff]
    frames.sort(key=lambda f: _parse_utc_ts(f["ts"]))
    rain_by_river = aggregate_rrqpe_frames(frames, rivers, now)

    flash_pts: list[tuple[float, float]] = []
    glm_slices_ok = 0
    for raw in glm_bytes_list:
        if not raw:
            continue
        try:
            pts = parse_glm_nc(raw)
            flash_pts.extend(pts)
            glm_slices_ok += 1
        except Exception:
            continue
    glm_ok = glm_slices_ok > 0

    by_river: dict[str, dict[str, Any]] = {}
    for river in rivers:
        slug = river["slug"]
        min_lon, min_lat, max_lon, max_lat = _river_headwater_box(river)
        poly = None
        if river.get("basin_polygon"):
            try:
                poly = shape(river["basin_polygon"]).buffer(0.04)
            except Exception:
                poly = None
        flashes = 0
        for lo, la in flash_pts:
            if poly is not None:
                if poly.covers(Point(lo, la)):
                    flashes += 1
            elif min_lon <= lo <= max_lon and min_lat <= la <= max_lat:
                flashes += 1
        # Each GLM slice covers 20 s; 15 min = 900 s = 45 slices
        est_15m = round(flashes * (45.0 / glm_slices_ok)) if glm_slices_ok > 0 else None
        r_info = rain_by_river.get(slug) or {}
        by_river[slug] = {
            "sat_rate_mm_h": r_info.get("sat_rate_mm_h"),
            "sat_rain_1h_mm": r_info.get("sat_rain_1h_mm"),
            "sat_rain_3h_mm": r_info.get("sat_rain_3h_mm"),
            "sat_rain_6h_mm": r_info.get("sat_rain_6h_mm"),
            "glm_flashes_15m": est_15m,
            "lightning_jump": bool(est_15m is not None and est_15m >= 15),
        }

    status = "live" if (rain_by_river or glm_ok) else "unavailable"
    return {
        "status": status,
        "updated_at": now.isoformat() if status == "live" else None,
        "by_river": by_river,
        "frames": frames,
    }
