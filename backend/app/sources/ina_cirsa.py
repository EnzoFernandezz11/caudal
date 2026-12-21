"""INA-CIRSA SGA (GeoServer WFS) connector: 5-min ALERT telemetry & basin threat levels."""

from __future__ import annotations

import asyncio
import os
from datetime import datetime, timezone
from typing import Any
from zoneinfo import ZoneInfo

import httpx

from app.sources._utils import safe_float

DEFAULT_INA_CIRSA_WFS_URL = "https://sgainacirsa.ddns.net/geoserver/wspCirsa/ows"
CBA_ZONE = ZoneInfo("America/Argentina/Cordoba")
LIVE_HOURS = 2.0
STALE_HOURS = 24.0


def _cirsa_wfs_url() -> str:
    return (os.getenv("RIOS_INA_CIRSA_WFS_URL") or DEFAULT_INA_CIRSA_WFS_URL).strip()


def parse_cirsa_ts(raw: Any) -> datetime | None:
    """Parse INA-CIRSA local timestamp ('DD-MM-YYYY HH:MM:SS' in Córdoba UTC-3) or ISO string to UTC."""
    if not raw or not isinstance(raw, str):
        return None
    txt = raw.strip()
    if not txt:
        return None
    for fmt in ("%d-%m-%Y %H:%M:%S", "%Y-%m-%d %H:%M:%S", "%d/%m/%Y %H:%M:%S"):
        try:
            naive = datetime.strptime(txt, fmt)
            return naive.replace(tzinfo=CBA_ZONE).astimezone(timezone.utc)
        except ValueError:
            continue
    try:
        dt = datetime.fromisoformat(txt.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=CBA_ZONE)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def _valid_coords(coords: Any) -> bool:
    if not isinstance(coords, list) or len(coords) != 2:
        return False
    try:
        lon, lat = float(coords[0]), float(coords[1])
    except (TypeError, ValueError):
        return False
    # Reject (0.0, 0.0) defective duplicate like 1403 La Hoyada
    return not (abs(lat) < 0.01 and abs(lon) < 0.01)


def _norm_level(raw: Any) -> str | None:
    if not raw:
        return None
    s = str(raw).strip().upper()
    if not s or s == "INACTIVA":
        return None
    return s


async def _fetch_wfs(client: httpx.AsyncClient, params: dict[str, Any]) -> list[dict[str, Any]]:
    resp = await client.get(
        _cirsa_wfs_url(),
        params={
            "service": "WFS",
            "version": "1.0.0",
            "request": "GetFeature",
            "outputFormat": "application/json",
            **params,
        },
        timeout=8.0,
    )
    if resp.status_code != 200:
        raise RuntimeError(f"INA-CIRSA WFS status {resp.status_code}")
    data = resp.json()
    return data.get("features") or []


async def fetch_ina_cirsa_batch(
    client: httpx.AsyncClient,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    """Fetch INA-CIRSA active gauges, 3h/12h rainfall, and official basin threat levels."""
    now = now_utc or datetime.now(timezone.utc)
    empty: dict[str, Any] = {
        "status": "unavailable",
        "updated_at": None,
        "level_stations": {},
        "rain_3h": {},
        "rain_12h": {},
        "cuencas": {},
    }
    try:
        est_feats, rain3_feats, rain12_feats, cuenca_feats = await asyncio.gather(
            _fetch_wfs(client, {"typeName": "wspCirsa:sgaViewEstaciones"}),
            _fetch_wfs(client, {"typeName": "wspCirsa:sgaViewDWData24h", "viewparams": "p_ventana:3"}),
            _fetch_wfs(client, {"typeName": "wspCirsa:sgaViewDWData24h", "viewparams": "p_ventana:12"}),
            _fetch_wfs(
                client,
                {
                    "typeName": "wspCirsa:sgaViewAlertasCuencas",
                    "propertyName": "fecha_calculo,hs_ventana,mm_promedio,nivel,nro,nombre,nombre_corto",
                },
            ),
            return_exceptions=True,
        )
    except Exception:
        return empty

    if all(isinstance(x, Exception) for x in (est_feats, rain3_feats, rain12_feats, cuenca_feats)):
        return empty

    level_stations: dict[str, dict[str, Any]] = {}
    if isinstance(est_feats, list):
        for feat in est_feats:
            props = feat.get("properties") or {}
            coords = (feat.get("geometry") or {}).get("coordinates")
            if not _valid_coords(coords):
                continue
            if props.get("activo") is False or props.get("en_mantenimiento") is True:
                continue
            if str(props.get("tipo") or "").upper() != "NIVEL":
                continue
            code = str(props.get("codigo") or "").strip()
            if not code:
                continue
            val = safe_float(props.get("data"))
            if val is None or not (-5.0 <= val <= 25.0):
                continue
            ts = parse_cirsa_ts(props.get("fecha_calculo") or props.get("fecha"))
            if ts is None:
                continue
            age_h = max(0.0, (now - ts).total_seconds() / 3600.0)
            status = "live" if age_h <= LIVE_HOURS else ("stale" if age_h <= STALE_HOURS else "unavailable")
            level_stations[code] = {
                "code": code,
                "name": str(props.get("nombre") or code).strip(),
                "value_m": round(val, 3) if status != "unavailable" else None,
                "unit": str(props.get("unidad") or "m").strip(),
                "official_level": _norm_level(props.get("nivel")),
                "status": status,
                "updated_at": ts.isoformat(),
            }

    def _parse_rain_feats(feats: Any) -> dict[str, dict[str, Any]]:
        out: dict[str, dict[str, Any]] = {}
        if not isinstance(feats, list):
            return out
        for feat in feats:
            props = feat.get("properties") or {}
            coords = (feat.get("geometry") or {}).get("coordinates")
            if coords is not None and not _valid_coords(coords):
                continue
            code = str(props.get("codigo") or "").strip()
            val = safe_float(props.get("data"))
            if not code or val is None or val < 0.0 or val > 500.0:
                continue
            out[code] = {
                "code": code,
                "name": str(props.get("nombre") or code).strip(),
                "mm": round(val, 2),
                "official_level": _norm_level(props.get("nivel")),
            }
        return out

    rain_3h = _parse_rain_feats(rain3_feats)
    rain_12h = _parse_rain_feats(rain12_feats)

    cuencas: dict[int, dict[str, Any]] = {}
    latest_ts: datetime | None = None
    if isinstance(cuenca_feats, list):
        for feat in cuenca_feats:
            props = feat.get("properties") or {}
            nro = props.get("nro")
            if nro is None:
                continue
            try:
                nro_int = int(nro)
            except (TypeError, ValueError):
                continue
            level = _norm_level(props.get("nivel"))
            if level is None:
                continue
            ts = parse_cirsa_ts(props.get("fecha_calculo"))
            if ts is None:
                continue
            if latest_ts is None or ts > latest_ts:
                latest_ts = ts
            age_h = max(0.0, (now - ts).total_seconds() / 3600.0)
            if age_h > STALE_HOURS:
                continue
            hs_v = props.get("hs_ventana")
            mm_avg = safe_float(props.get("mm_promedio"))
            # Multiple windows may exist per cuenca; keep highest alert level (or shortest window if tied)
            sev_order = {"NORMAL": 0, "ATENCION": 1, "PRECAUCION": 2, "MODERADO": 3, "PELIGRO": 4, "ROJO": 4}
            prev = cuencas.get(nro_int)
            if prev is None or sev_order.get(level, 0) > sev_order.get(prev["nivel"], 0):
                cuencas[nro_int] = {
                    "nro": nro_int,
                    "nombre": str(props.get("nombre") or "").strip(),
                    "nivel": level,
                    "hs_ventana": hs_v,
                    "mm_promedio": round(mm_avg, 2) if mm_avg is not None else None,
                    "updated_at": ts.isoformat(),
                    "status": "live" if age_h <= LIVE_HOURS else "stale",
                }

    has_live = any(x["status"] == "live" for x in level_stations.values()) or any(
        x["status"] == "live" for x in cuencas.values()
    )
    overall_status = "live" if has_live else ("stale" if (level_stations or cuencas or rain_3h) else "unavailable")
    return {
        "status": overall_status,
        "updated_at": latest_ts.isoformat() if latest_ts else (now.isoformat() if overall_status != "unavailable" else None),
        "level_stations": level_stations,
        "rain_3h": rain_3h,
        "rain_12h": rain_12h,
        "cuencas": cuencas,
    }
