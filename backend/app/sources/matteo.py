"""Proyecto MATTEO (UNC FCEFyN / APRHI) community rainfall & hail reports connector."""

from __future__ import annotations

import math
import os
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx
from shapely.geometry import Point, shape

from app.sources._utils import safe_float

DEFAULT_MATTEO_URL = (
    "https://services1.arcgis.com/atxllciEI8CHWvwW/arcgis/rest/services/"
    "_Proyecto_MATTEO_CPA/FeatureServer/0/query"
)


def _matteo_url() -> str:
    return (os.getenv("RIOS_MATTEO_URL") or DEFAULT_MATTEO_URL).strip()


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2.0 * r * math.asin(min(1.0, math.sqrt(a)))


def _parse_matteo_ts(attrs: dict[str, Any]) -> datetime | None:
    raw = attrs.get("fecha") or attrs.get("CreationDate")
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        sec = float(raw) / 1000.0 if float(raw) > 1e11 else float(raw)
        try:
            return datetime.fromtimestamp(sec, tz=timezone.utc)
        except (OSError, ValueError):
            return None
    if isinstance(raw, str):
        try:
            dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)
        except ValueError:
            return None
    return None


async def fetch_matteo_community(
    client: httpx.AsyncClient,
    rivers: list[dict[str, Any]],
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    """Fetch last 48h community rainfall & hail reports from Proyecto MATTEO ArcGIS REST."""
    now = now_utc or datetime.now(timezone.utc)
    cutoff = now - timedelta(hours=48)
    cutoff_date = (cutoff - timedelta(days=1)).strftime("%Y-%m-%d")

    try:
        resp = await client.get(
            _matteo_url(),
            params={
                "where": f"provincia='6' AND fecha >= DATE '{cutoff_date}'",
                "outFields": "operador,localidad,tipo_de_estacion,medicion,granizo,granizo_categoria,fecha,latitud,logitud,longitud,CreationDate",
                "orderByFields": "fecha DESC",
                "resultRecordCount": 1000,
                "f": "json",
            },
            timeout=10.0,
        )
        if resp.status_code != 200:
            return {"status": "unavailable", "updated_at": None, "by_river": {}}
        payload = resp.json()
        if isinstance(payload, dict) and payload.get("error"):
            return {"status": "unavailable", "updated_at": None, "by_river": {}}
    except Exception:
        return {"status": "unavailable", "updated_at": None, "by_river": {}}

    feats = payload.get("features") or []
    records: list[dict[str, Any]] = []
    for f in feats:
        a = f.get("attributes") or {}
        ts = _parse_matteo_ts(a)
        if ts is None or ts < cutoff or ts > now + timedelta(hours=2):
            continue
        lat = safe_float(a.get("latitud"))
        # Edge case #10: MATTEO schema has typo `logitud` (no 'n')
        lon = safe_float(a.get("logitud"))
        if lon is None:
            lon = safe_float(a.get("longitud"))
        if lat is None or lon is None or (abs(lat) < 0.01 and abs(lon) < 0.01):
            continue
        rain_mm = safe_float(a.get("medicion"))
        if rain_mm is not None and (rain_mm < 0 or rain_mm > 500):
            rain_mm = None
        hail_raw = str(a.get("granizo") or "").strip().lower()
        hail = hail_raw in ("si", "sí", "true", "1", "yes") or bool(
            str(a.get("granizo_categoria") or "").strip()
        )
        station_name = str(a.get("localidad") or a.get("operador") or "MATTEO").strip()
        records.append(
            {
                "lat": lat,
                "lon": lon,
                "rain_mm": round(rain_mm, 1) if rain_mm is not None else None,
                "hail": hail,
                "station": station_name,
                "ts": ts,
            }
        )

    by_river: dict[str, dict[str, Any]] = {}
    for river in rivers:
        slug = river["slug"]
        basin_poly = None
        if river.get("basin_polygon"):
            try:
                basin_poly = shape(river["basin_polygon"]).buffer(0.05)
            except Exception:
                basin_poly = None

        ref_pts: list[tuple[float, float]] = []
        for k in ("headwater", "balneario_ref"):
            loc = river.get(k) or {}
            if loc.get("lat") is not None and loc.get("lon") is not None:
                ref_pts.append((float(loc["lat"]), float(loc["lon"])))
        for cp in river.get("checkpoints") or []:
            if cp.get("lat") is not None and cp.get("lon") is not None:
                ref_pts.append((float(cp["lat"]), float(cp["lon"])))

        matched: list[dict[str, Any]] = []
        for rec in records:
            if basin_poly is not None and basin_poly.covers(Point(rec["lon"], rec["lat"])):
                matched.append(rec)
            elif any(_haversine_km(rec["lat"], rec["lon"], rlat, rlon) <= 15.0 for rlat, rlon in ref_pts):
                matched.append(rec)

        if not matched:
            continue

        rain_vals = [m for m in matched if m["rain_mm"] is not None]
        max_rain_rec = max(rain_vals, key=lambda m: m["rain_mm"]) if rain_vals else None
        hail_stations = sorted({m["station"] for m in matched if m["hail"]})
        latest = max(m["ts"] for m in matched)
        by_river[slug] = {
            "reports_48h_count": len(matched),
            "max_rain_mm": max_rain_rec["rain_mm"] if max_rain_rec else None,
            "max_rain_station": max_rain_rec["station"] if max_rain_rec else None,
            "hail_reported": bool(hail_stations),
            "hail_stations": hail_stations[:5],
            "latest_at": latest.isoformat(),
        }

    return {
        "status": "live",
        "updated_at": now.isoformat(),
        "by_river": by_river,
    }
