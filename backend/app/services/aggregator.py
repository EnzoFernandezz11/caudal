from __future__ import annotations

import asyncio
import json
import os
import time
import weakref
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx

from app.db import connect_db, get_external_cache, set_external_cache
from app.services.risk_engine import (
    REPORT_TYPE_PRIORITY,
    _age_hours,
    compute_checkpoint_alert_levels,
    compute_risk,
)
from app.sources.aprhi import fetch_aprhi_batch
from app.sources.goes19 import fetch_goes19_nowcast
from app.sources.ina_alerta5 import fetch_ina_series
from app.sources.ina_cirsa import fetch_ina_cirsa_batch
from app.sources.matteo import fetch_matteo_community
from app.sources.open_meteo import CBA_TZ, fetch_ensemble, fetch_weather
from app.sources.smn_cap import (
    SMN_ALERTS_PAGE,
    _not_expired,
    alerts_for_basin,
    alerts_for_points,
    clear_smn_cache,
    fetch_smn_alerts,
)
from app.sources.vialidad import fetch_vialidad_cordoba, match_route_alerts
from app.sources.wrf_smn import fetch_wrf_smn

DATA_DIR = Path(__file__).resolve().parent.parent.parent / "data"
CACHE_TTL_SECONDS = 300.0
SLOW_CACHE_TTL_SECONDS = 1800.0
STALE_FEED_MAX_AGE_SECONDS = 3600.0
WRF_CACHE_TTL_SECONDS = 21600.0
SNAPSHOT_RETENTION_DAYS = 7

# shortcut: process-local in-memory cache (5-min TTL) backed by SQLite snapshots, upgrade to Redis for multi-worker
_source_cache: dict[str, dict[str, Any]] = {}
_smn_cache: dict[str, Any] | None = None
_smn_cache_mono: float = 0.0
_smn_matches_by_slug: dict[str, list[dict[str, Any]]] = {}
_global_feeds_cache: dict[str, Any] = {}
_last_sim_key: tuple[str, str] | None = None
_wrf_bg_task: asyncio.Task[None] | None = None
_config_cache: tuple[tuple[str, str, float, float], list[dict[str, Any]]] | None = None
_refresh_locks: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock] = (
    weakref.WeakKeyDictionary()
)


def _now_utc() -> datetime:
    raw = (os.getenv("RIOS_SIMULATION_NOW") or "").strip()
    if raw:
        try:
            dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)
        except ValueError:
            pass
    return datetime.now(timezone.utc)


def _get_refresh_lock() -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    lock = _refresh_locks.get(loop)
    if lock is None:
        lock = asyncio.Lock()
        _refresh_locks[loop] = lock
    return lock


def clear_cache() -> None:
    global _config_cache, _smn_cache, _smn_cache_mono, _last_sim_key
    _source_cache.clear()
    _global_feeds_cache.clear()
    _smn_matches_by_slug.clear()
    _smn_cache = None
    _smn_cache_mono = 0.0
    _last_sim_key = None
    _config_cache = None
    from app.services import snapshot

    snapshot.reset_state()


def _file_mtime(path: Path) -> float:
    try:
        return path.stat().st_mtime
    except OSError:
        return -1.0


def _read_json_dict(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _normalize_hazards(raw_hazards: Any) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for h in raw_hazards or []:
        if not isinstance(h, dict):
            continue
        out.append(
            {
                "id": h.get("id"),
                "label": str(h.get("label") or h.get("name") or h.get("type") or ""),
                "type": str(h.get("type") or ""),
                "lat": float(h["lat"]),
                "lon": float(h["lon"]),
                "km_downstream": h.get("km_downstream"),
                "source": h.get("source"),
                "severity": h.get("severity"),
                "description": h.get("description"),
            }
        )
    return out


def _normalize_checkpoints(raw_cps: Any) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for cp in raw_cps or []:
        if not isinstance(cp, dict) or not cp.get("id"):
            continue
        out.append({**cp, "id": str(cp["id"])})
    return out


def load_rivers_config(
    catalog_path: Path | str | None = None,
    geo_path: Path | str | None = None,
) -> list[dict[str, Any]]:
    global _config_cache
    c_path = Path(catalog_path or os.getenv("RIOS_CATALOG_PATH") or (DATA_DIR / "rivers_catalog.json"))
    g_path = Path(geo_path or os.getenv("RIOS_GEO_PATH") or (DATA_DIR / "rivers_geo.json"))
    cache_key = (str(c_path), str(g_path), _file_mtime(c_path), _file_mtime(g_path))

    if _config_cache is not None and _config_cache[0] == cache_key:
        return _config_cache[1]

    cat_map = _read_json_dict(c_path)
    geo_map = _read_json_dict(g_path)
    slugs = list(cat_map.keys()) or list(geo_map.keys())

    rivers: list[dict[str, Any]] = []
    for slug in slugs:
        cat = cat_map.get(slug) if isinstance(cat_map.get(slug), dict) else {}
        geo = geo_map.get(slug) if isinstance(geo_map.get(slug), dict) else {}
        if not cat and not geo:
            continue
        merged = {**cat, **geo}
        ina_series = cat.get("ina_series") or merged.get("ina_series") or []
        rivers.append(
            {
                "slug": str(merged.get("slug") or slug),
                "name": str(merged.get("name") or slug.replace("-", " ").title()),
                "valley": merged.get("valley"),
                "length_km": merged.get("length_km"),
                "elevation_drop_m": merged.get("elevation_drop_m"),
                "avg_slope_m_per_km": merged.get("avg_slope_m_per_km"),
                "headwater": merged.get("headwater"),
                "balneario_ref": merged.get("balneario_ref"),
                "ina_series": ina_series if isinstance(ina_series, list) else [],
                "aprhi_level_stations": cat.get("aprhi_level_stations") or [],
                "aprhi_rain_stations": cat.get("aprhi_rain_stations") or [],
                "ina_cirsa_cuenca_nros": cat.get("ina_cirsa_cuenca_nros") or [],
                "ina_cirsa_level_codes": cat.get("ina_cirsa_level_codes") or [],
                "downstream_reservoir": cat.get("downstream_reservoir"),
                "sensitivity_profile": cat.get("sensitivity_profile"),
                "access_routes": cat.get("access_routes") or [],
                "basin_polygon": merged.get("basin_polygon"),
                "burned_area_stats": merged.get("burned_area_stats") or {},
                "geometry": merged.get("geometry"),
                "elevation_profile": merged.get("elevation_profile") or [],
                "checkpoints": _normalize_checkpoints(merged.get("checkpoints")),
                "hazards": _normalize_hazards(merged.get("hazards")),
            }
        )

    _config_cache = (cache_key, rivers)
    return rivers


def validate_river_and_checkpoint(
    river_slug: str,
    checkpoint_id: str,
    catalog_path: Path | str | None = None,
    geo_path: Path | str | None = None,
) -> tuple[bool, bool]:
    for river in load_rivers_config(catalog_path=catalog_path, geo_path=geo_path):
        if river["slug"] == river_slug:
            return True, any(cp["id"] == checkpoint_id for cp in river["checkpoints"])
    return False, False


def _upper_sample_points(river: dict[str, Any]) -> list[tuple[float, float]]:
    """Return 3 (lat, lon) points along the upper half of the river channel."""
    coords = (river.get("geometry") or {}).get("coordinates") or []
    if len(coords) < 4:
        return []
    out: list[tuple[float, float]] = []
    for frac in (0.15, 0.30, 0.45):
        idx = min(len(coords) - 1, max(0, int(round(frac * (len(coords) - 1)))))
        lon, lat = coords[idx]
        out.append((float(lat), float(lon)))
    return out


def _basin_lonlat_points(river: dict[str, Any]) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    for key in ("headwater", "balneario_ref"):
        loc = river.get(key)
        if isinstance(loc, dict) and loc.get("lat") is not None and loc.get("lon") is not None:
            pts.append((float(loc["lon"]), float(loc["lat"])))
    for cp in river.get("checkpoints") or []:
        if cp.get("lat") is not None and cp.get("lon") is not None:
            pts.append((float(cp["lon"]), float(cp["lat"])))
    coords = (river.get("geometry") or {}).get("coordinates") or []
    if coords:
        for frac in (0.0, 0.33, 0.66, 1.0):
            idx = min(len(coords) - 1, max(0, int(round(frac * (len(coords) - 1)))))
            lon, lat = coords[idx]
            pts.append((float(lon), float(lat)))
    return pts


async def _fetch_river_sources(
    client: httpx.AsyncClient,
    river: dict[str, Any],
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    now = now_utc or _now_utc()
    now_cba = now.astimezone(CBA_TZ)
    hw = river.get("headwater") or {}
    bal = river.get("balneario_ref") or {}
    hw_lat, hw_lon = hw.get("lat"), hw.get("lon")
    bal_lat, bal_lon = bal.get("lat") or hw_lat, bal.get("lon") or hw_lon
    upper_pts = _upper_sample_points(river)
    has_extended = bool(
        river.get("aprhi_level_stations")
        or river.get("ina_cirsa_cuenca_nros")
        or river.get("basin_polygon")
        or river.get("access_routes")
    )

    weather_coro = (
        fetch_weather(
            client,
            float(hw_lat),
            float(hw_lon),
            float(bal_lat),
            float(bal_lon),
            checkpoints=river.get("checkpoints") or [],
            now_cba=now_cba,
            upper_points=upper_pts,
        )
        if hw_lat is not None and hw_lon is not None and bal_lat is not None and bal_lon is not None
        else asyncio.sleep(0, result={"status": "unavailable", "updated_at": None})
    )
    ina_coro = fetch_ina_series(client, river.get("ina_series") or [], now_utc=now)

    ens_key = f"ensemble:{river['slug']}"
    cached_ens = _global_feeds_cache.get(ens_key)
    use_ens_cache = (
        not os.getenv("RIOS_SIMULATION_NOW")
        and cached_ens is not None
        and (time.monotonic() - cached_ens["mono"]) < SLOW_CACHE_TTL_SECONDS
    )
    if not has_extended or hw_lat is None or hw_lon is None:
        ens_coro: Any = asyncio.sleep(0, result={"status": "unavailable"})
    elif use_ens_cache:
        ens_coro = asyncio.sleep(0, result=cached_ens["data"])
    else:
        ens_coro = fetch_ensemble(client, float(hw_lat), float(hw_lon), now_cba=now_cba)

    weather, ina, ensemble = await asyncio.gather(
        weather_coro, ina_coro, ens_coro, return_exceptions=True
    )
    if isinstance(weather, Exception) or not isinstance(weather, dict):
        weather = {"status": "unavailable", "updated_at": None}
    if isinstance(ina, Exception) or not isinstance(ina, dict):
        ina = {
            "status": "unavailable",
            "station": "",
            "value": None,
            "unit": "m",
            "delta_3h": None,
            "updated_at": None,
            "rain_3h_mm": None,
            "rain_status": "unavailable",
            "rain_updated_at": None,
            "rain_station": "",
        }
    if isinstance(ensemble, Exception) or not isinstance(ensemble, dict):
        ensemble = {"status": "unavailable"}
    elif ensemble.get("status") == "live" and not use_ens_cache:
        _global_feeds_cache[ens_key] = {"mono": time.monotonic(), "data": ensemble}

    if (
        ensemble.get("status") == "unavailable"
        and cached_ens is not None
        and (time.monotonic() - cached_ens["mono"]) <= STALE_FEED_MAX_AGE_SECONDS
    ):
        ensemble = _downgrade_feed_to_stale(cached_ens["data"])

    return {
        "fetched_at": now.isoformat(),
        "weather": weather,
        "ina": ina,
        "ensemble": ensemble,
    }


async def _fetch_smn_feed(
    client: httpx.AsyncClient,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    try:
        res = await fetch_smn_alerts(client, now=now_utc or _now_utc())
        if isinstance(res, dict):
            return res
    except Exception:
        pass
    return {"status": "unavailable", "updated_at": None, "alerts": []}


async def _fetch_active_reports_by_river(
    db_path: Path | str | None = None,
) -> dict[str, list[dict[str, Any]]]:
    now_iso = datetime.now(timezone.utc).isoformat()
    grouped: dict[str, list[dict[str, Any]]] = {}
    async with connect_db(db_path) as conn:
        cursor = await conn.execute(
            """
            SELECT id, river_slug, checkpoint_id, report_type, note,
                   confirmations, created_at, expires_at,
                   COALESCE(last_confirmed_at, created_at) AS last_confirmed_at,
                   reporter_hash,
                   COALESCE(ip_hash, reporter_hash) AS ip_hash
            FROM reports
            WHERE expires_at > ?
            ORDER BY created_at DESC
            """,
            (now_iso,),
        )
        rows = [dict(r) for r in await cursor.fetchall()]
        conf_by_id: dict[int, list[tuple[str, str]]] = {}
        if rows:
            ids = [r["id"] for r in rows]
            placeholders = ",".join("?" for _ in ids)
            conf_cur = await conn.execute(
                f"""
                SELECT report_id, reporter_hash, COALESCE(ip_hash, reporter_hash) AS ip_hash
                FROM report_confirmations
                WHERE report_id IN ({placeholders})
                """,
                ids,
            )
            for crow in await conf_cur.fetchall():
                conf_by_id.setdefault(crow["report_id"], []).append(
                    (crow["ip_hash"], crow["reporter_hash"])
                )

        for item in rows:
            creator_client = item.pop("reporter_hash", None)
            creator_ip = item.pop("ip_hash", None) or creator_client
            identities: list[tuple[str, str]] = []
            seen_clients: set[str] = set()
            raw_pairs = (
                [(creator_ip, creator_client)] if creator_client else []
            ) + conf_by_id.get(item["id"], [])
            for ip_h, client_h in raw_pairs:
                if client_h and client_h not in seen_clients:
                    seen_clients.add(client_h)
                    identities.append((ip_h or client_h, client_h))
            item["participant_identities"] = identities
            item["reporter_hashes"] = [cid for _, cid in identities]
            grouped.setdefault(item["river_slug"], []).append(item)

    for items in grouped.values():
        items.sort(
            key=lambda r: (
                REPORT_TYPE_PRIORITY.get(str(r.get("report_type") or ""), 0),
                int(r.get("confirmations") or 1),
                str(r.get("last_confirmed_at") or r.get("created_at") or ""),
            ),
            reverse=True,
        )
    return grouped


async def _load_latest_snapshot(
    slug: str, db_path: Path | str | None = None
) -> dict[str, Any] | None:
    async with connect_db(db_path) as conn:
        cursor = await conn.execute(
            """
            SELECT fetched_at, payload_json
            FROM river_snapshots
            WHERE river_slug = ?
            ORDER BY fetched_at DESC
            LIMIT 1
            """,
            (slug,),
        )
        row = await cursor.fetchone()
    if not row:
        return None
    try:
        payload = json.loads(row["payload_json"])
        return {
            "fetched_at": row["fetched_at"],
            "weather": payload.get("weather") or {"status": "unavailable"},
            "ina": payload.get("ina") or {"status": "unavailable"},
        }
    except Exception:
        return None


def _default_station(river: dict[str, Any]) -> str:
    for s in river.get("ina_series") or []:
        if (s.get("kind") or "").lower() == "level":
            return str(s.get("station") or s.get("station_name") or "")
    return ""


def _with_cached_status(source: dict[str, Any]) -> dict[str, Any]:
    out = dict(source)
    if out.get("status") == "live":
        out["status"] = "stale"
    if out.get("rain_status") == "live":
        out["rain_status"] = "stale"
    return out


def _stale_recent(updated_at: str | None, now: datetime) -> bool:
    age_h = _age_hours(updated_at, now)
    return age_h is not None and age_h <= (STALE_FEED_MAX_AGE_SECONDS / 3600.0)


def _downgrade_feed_to_stale(feed: dict[str, Any]) -> dict[str, Any]:
    """Downgrade a cached global feed to stale without mutating the cached copy."""
    out = dict(feed)
    if out.get("status") == "live":
        out["status"] = "stale"
    for nested_key in ("levels", "rains", "level_stations", "cuencas"):
        nested = out.get(nested_key)
        if isinstance(nested, dict):
            out[nested_key] = {
                k: ({**v, "status": "stale"} if isinstance(v, dict) and v.get("status") == "live" else v)
                for k, v in nested.items()
            }
    return out


def _source_available(source: dict[str, Any]) -> bool:
    return source.get("status", "unavailable") != "unavailable" or source.get("rain_status", "unavailable") != "unavailable"


def _empty_ina() -> dict[str, Any]:
    return {
        "status": "unavailable",
        "station": "",
        "value": None,
        "unit": "m",
        "delta_3h": None,
        "updated_at": None,
        "alert_level_m": None,
        "danger_level_m": None,
        "rain_3h_mm": None,
        "rain_6h_mm": None,
        "rain_12h_mm": None,
        "rain_status": "unavailable",
        "rain_updated_at": None,
        "rain_station": "",
    }


def _sanitize_ina_for_river(ina: dict[str, Any], river: dict[str, Any]) -> dict[str, Any]:
    ina_series = river.get("ina_series") or []
    if not ina_series:
        return _empty_ina()

    level_by_station: dict[str, dict[str, Any]] = {
        str(s.get("station") or s.get("station_name") or s.get("name") or ""): s
        for s in ina_series
        if (s.get("kind") or "").lower() == "level"
    }
    has_rain = any((s.get("kind") or "").lower() == "rain" for s in ina_series)

    out = dict(ina)
    station = str(out.get("station") or "")
    if not level_by_station or (station and station not in level_by_station):
        out["status"] = "unavailable"
        out["station"] = ""
        out["value"] = None
        out["delta_3h"] = None
        out["updated_at"] = None
        out["alert_level_m"] = None
        out["danger_level_m"] = None
    else:
        matched = level_by_station.get(station) or next(iter(level_by_station.values()))
        if out.get("alert_level_m") is None:
            out["alert_level_m"] = matched.get("alert_level_m")
        if out.get("danger_level_m") is None:
            out["danger_level_m"] = matched.get("danger_level_m")

    if not has_rain:
        out["rain_3h_mm"] = None
        out["rain_6h_mm"] = None
        out["rain_12h_mm"] = None
        out["rain_status"] = "unavailable"
        out["rain_updated_at"] = None
        out["rain_station"] = ""

    return out


def _merge_weather_fallback(
    fresh_weather: dict[str, Any],
    prev_weather: dict[str, Any] | None,
) -> dict[str, Any]:
    if not prev_weather:
        return fresh_weather
    out = dict(fresh_weather)
    if out.get("balneario_temp_c") is None and prev_weather.get("balneario_temp_c") is not None:
        out["balneario_temp_c"] = prev_weather.get("balneario_temp_c")
        if out.get("balneario_weather_code") is None:
            out["balneario_weather_code"] = prev_weather.get("balneario_weather_code")
    if not out.get("checkpoints_weather") and prev_weather.get("checkpoints_weather"):
        out["checkpoints_weather"] = prev_weather.get("checkpoints_weather")
    return out


def _pick_weather_alert(matched_alerts: list[dict[str, Any]]) -> dict[str, Any] | None:
    if not matched_alerts:
        return None
    sev_rank = {"rojo": 3, "naranja": 2, "amarillo": 1}
    top = max(
        matched_alerts,
        key=lambda a: (1 if a.get("urgency") == "Immediate" else 0, sev_rank.get(a.get("level") or "amarillo", 1)),
    )
    level = top.get("level")
    if level not in ("amarillo", "naranja", "rojo"):
        level = "amarillo"
    return {
        "level": level,
        "title": str(top.get("headline") or top.get("event") or "Alerta SMN"),
        "message": str(top.get("description") or "Revisá el detalle oficial en el Servicio Meteorológico Nacional."),
        "urgency": top.get("urgency"),
        "expires": top.get("expires"),
        "source": "SMN",
        "smn_url": SMN_ALERTS_PAGE,
    }


def _build_river_gauges_and_rain(
    river: dict[str, Any],
    aprhi_batch: dict[str, Any],
    cirsa_batch: dict[str, Any],
    ina: dict[str, Any],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], str | None, str | None, str | None]:
    aprhi_levels = aprhi_batch.get("levels") or {}
    aprhi_rains = aprhi_batch.get("rains") or {}
    cirsa_levels = cirsa_batch.get("level_stations") or {}
    cirsa_rain_3h = cirsa_batch.get("rain_3h") or {}
    cirsa_rain_12h = cirsa_batch.get("rain_12h") or {}
    cirsa_cuencas = cirsa_batch.get("cuencas") or {}

    gauges: list[dict[str, Any]] = []
    seen_codes: set[str] = set()

    for cfg in river.get("aprhi_level_stations") or []:
        code = str(cfg.get("code") or "").strip()
        if not code or code in seen_codes:
            continue
        seen_codes.add(code)
        role = str(cfg.get("role") or "primary")
        a_row = aprhi_levels.get(code)
        c_row = cirsa_levels.get(code)

        if a_row and a_row.get("status") != "unavailable":
            gauges.append(
                {
                    "code": code,
                    "name": str(cfg.get("name") or a_row.get("name") or code),
                    "source": a_row.get("source") or str(cfg.get("owner") or "APRHI"),
                    "role": role,
                    "value_m": a_row.get("value_m"),
                    "unit": "m",
                    "delta_1h": a_row.get("delta_1h"),
                    "delta_3h": a_row.get("delta_3h"),
                    "excess_24h": a_row.get("excess_24h"),
                    "discharge_ls": a_row.get("discharge_ls"),
                    "official_level": c_row.get("official_level") if c_row else None,
                    "is_flat_12h": bool(a_row.get("is_flat_12h")),
                    "status": a_row.get("status", "unavailable"),
                    "updated_at": a_row.get("updated_at"),
                }
            )
        elif c_row and c_row.get("status") != "unavailable":
            gauges.append(
                {
                    "code": code,
                    "name": str(cfg.get("name") or c_row.get("name") or code),
                    "source": "INA-CIRSA",
                    "role": role,
                    "value_m": c_row.get("value_m"),
                    "unit": c_row.get("unit") or "m",
                    "delta_1h": None,
                    "delta_3h": None,
                    "excess_24h": None,
                    "discharge_ls": None,
                    "official_level": c_row.get("official_level"),
                    "is_flat_12h": False,
                    "status": c_row.get("status", "unavailable"),
                    "updated_at": c_row.get("updated_at"),
                }
            )

    # Also check any configured INA-CIRSA level codes not already listed in aprhi_level_stations
    for raw_code in river.get("ina_cirsa_level_codes") or []:
        code = str(raw_code).strip()
        if not code or code in seen_codes:
            continue
        c_row = cirsa_levels.get(code)
        if c_row and c_row.get("status") != "unavailable":
            seen_codes.add(code)
            gauges.append(
                {
                    "code": code,
                    "name": c_row.get("name") or code,
                    "source": "INA-CIRSA",
                    "role": "headwater",
                    "value_m": c_row.get("value_m"),
                    "unit": c_row.get("unit") or "m",
                    "delta_1h": None,
                    "delta_3h": None,
                    "excess_24h": None,
                    "discharge_ls": None,
                    "official_level": c_row.get("official_level"),
                    "is_flat_12h": False,
                    "status": c_row.get("status", "unavailable"),
                    "updated_at": c_row.get("updated_at"),
                }
            )

    # Fallback: legacy INA Alerta5 level station if no APRHI/CIRSA gauge is live
    has_live_new_gauge = any(g["status"] == "live" for g in gauges)
    if not has_live_new_gauge and ina.get("status") != "unavailable" and ina.get("value") is not None:
        gauges.append(
            {
                "code": "ina-alerta5",
                "name": ina.get("station") or _default_station(river) or "INA Alerta5",
                "source": "INA Alerta5",
                "role": "fallback",
                "value_m": ina.get("value"),
                "unit": ina.get("unit") or "m",
                "delta_1h": None,
                "delta_3h": ina.get("delta_3h"),
                "excess_24h": None,
                "discharge_ls": None,
                "official_level": None,
                "is_flat_12h": False,
                "status": ina.get("status", "unavailable"),
                "updated_at": ina.get("updated_at"),
            }
        )

    rain_gauges: list[dict[str, Any]] = []
    seen_rain: set[str] = set()
    for raw_code in river.get("aprhi_rain_stations") or []:
        code = str(raw_code).strip()
        if not code or code in seen_rain:
            continue
        seen_rain.add(code)
        ar = aprhi_rains.get(code)
        cr3 = cirsa_rain_3h.get(code)
        cr12 = cirsa_rain_12h.get(code)
        if ar and ar.get("status") != "unavailable":
            r3 = ar.get("rain_3h_mm")
            if cr3 and cr3.get("mm") is not None and (r3 is None or cr3["mm"] > r3):
                r3 = cr3["mm"]
            r12 = ar.get("rain_12h_mm")
            if cr12 and cr12.get("mm") is not None and (r12 is None or cr12["mm"] > r12):
                r12 = cr12["mm"]
            rain_gauges.append(
                {
                    "code": code,
                    "name": ar.get("name") or code,
                    "source": ar.get("source") or "APRHI",
                    "rain_1h_mm": ar.get("rain_1h_mm"),
                    "rain_3h_mm": r3,
                    "rain_6h_mm": ar.get("rain_6h_mm"),
                    "rain_12h_mm": r12,
                    "rain_24h_mm": ar.get("rain_24h_mm"),
                    "status": ar.get("status", "unavailable"),
                    "updated_at": ar.get("updated_at"),
                }
            )
        elif cr3 is not None or cr12 is not None:
            rain_gauges.append(
                {
                    "code": code,
                    "name": (cr3 or cr12 or {}).get("name") or code,
                    "source": "INA-CIRSA",
                    "rain_1h_mm": None,
                    "rain_3h_mm": cr3.get("mm") if cr3 else None,
                    "rain_6h_mm": None,
                    "rain_12h_mm": cr12.get("mm") if cr12 else None,
                    "rain_24h_mm": None,
                    "status": "live" if cirsa_batch.get("status") == "live" else "stale",
                    "updated_at": cirsa_batch.get("updated_at"),
                }
            )

    sev_order = {"NORMAL": 0, "ATENCION": 1, "PRECAUCION": 2, "MODERADO": 3, "PELIGRO": 4, "ROJO": 4}
    top_cuenca = None
    for nro in river.get("ina_cirsa_cuenca_nros") or []:
        c_info = cirsa_cuencas.get(int(nro))
        if not c_info:
            continue
        if top_cuenca is None or sev_order.get(c_info["nivel"], 0) > sev_order.get(top_cuenca["nivel"], 0):
            top_cuenca = c_info

    return (
        gauges,
        rain_gauges,
        top_cuenca["nivel"] if top_cuenca else None,
        top_cuenca["nombre"] if top_cuenca else None,
        top_cuenca["updated_at"] if top_cuenca else None,
    )


def _compute_smn_matches(
    rivers: list[dict[str, Any]],
    smn_feed: dict[str, Any],
) -> dict[str, list[dict[str, Any]]]:
    if smn_feed.get("status") not in ("live", "stale"):
        return {}
    alerts = smn_feed.get("alerts") or []
    return {
        river["slug"]: alerts_for_basin(
            alerts,
            _basin_lonlat_points(river),
            basin_polygon=river.get("basin_polygon"),
        )
        for river in rivers
    }


def _unavailable_cache_entry(now_iso: str) -> dict[str, Any]:
    return {
        "fetched_mono": 0.0,
        "fetched_at": now_iso,
        "ensemble": {"status": "unavailable"},
        "weather": {"status": "unavailable", "updated_at": None},
        "ina": _empty_ina(),
    }


def _assemble_river_detail(
    river: dict[str, Any],
    fetched_at: str,
    weather: dict[str, Any],
    ina: dict[str, Any],
    smn_feed: dict[str, Any],
    active_reports: list[dict[str, Any]],
    *,
    matched_smn: list[dict[str, Any]] | None = None,
    ensemble: dict[str, Any] | None = None,
    aprhi_batch: dict[str, Any] | None = None,
    cirsa_batch: dict[str, Any] | None = None,
    matteo_feed: dict[str, Any] | None = None,
    vialidad_feed: dict[str, Any] | None = None,
    goes_feed: dict[str, Any] | None = None,
    wrf_feed: dict[str, Any] | None = None,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    now = now_utc or _now_utc()
    ina = _sanitize_ina_for_river(ina, river)
    ina_series = river.get("ina_series") or []
    has_ina_series = bool(ina_series)
    has_ina_level = any((s.get("kind") or "").lower() == "level" for s in ina_series)
    has_aprhi_cfg = bool(river.get("aprhi_level_stations") or river.get("aprhi_rain_stations"))
    has_cirsa_cfg = bool(river.get("ina_cirsa_cuenca_nros") or river.get("ina_cirsa_level_codes"))
    has_level_sensor = has_ina_level or bool(river.get("aprhi_level_stations") or river.get("ina_cirsa_level_codes"))

    smn_usable = smn_feed.get("status") in ("live", "stale")
    if matched_smn is None:
        matched_smn = (
            alerts_for_basin(
                smn_feed.get("alerts") or [],
                _basin_lonlat_points(river),
                basin_polygon=river.get("basin_polygon"),
            )
            if smn_usable
            else []
        )
    elif not smn_usable:
        matched_smn = []
    smn_alerts_arg = matched_smn if smn_usable else None

    aprhi_data = aprhi_batch or {"status": "unavailable", "levels": {}, "rains": {}, "reservoirs": {}}
    cirsa_data = cirsa_batch or {"status": "unavailable", "level_stations": {}, "rain_3h": {}, "rain_12h": {}, "cuencas": {}}
    gauges, rain_gauges, cirsa_basin_lvl, cirsa_basin_name, cirsa_basin_upd = _build_river_gauges_and_rain(
        river, aprhi_data, cirsa_data, ina
    )

    # Worst live rain from APRHI / INA-CIRSA rain gauges
    live_rg = [rg for rg in rain_gauges if rg["status"] == "live"]
    aprhi_r3_vals = [rg["rain_3h_mm"] for rg in live_rg if rg["rain_3h_mm"] is not None]
    aprhi_r6_vals = [rg["rain_6h_mm"] for rg in live_rg if rg.get("rain_6h_mm") is not None]
    aprhi_r12_vals = [rg["rain_12h_mm"] for rg in live_rg if rg["rain_12h_mm"] is not None]
    aprhi_rain_3h = max(aprhi_r3_vals) if aprhi_r3_vals else None
    aprhi_rain_6h = max(aprhi_r6_vals) if aprhi_r6_vals else None
    aprhi_rain_12h = max(aprhi_r12_vals) if aprhi_r12_vals else None

    slug = river["slug"]
    goes_river = ((goes_feed or {}).get("by_river") or {}).get(slug) or {}
    goes_live = (goes_feed or {}).get("status") == "live" and (
        goes_river.get("sat_rain_3h_mm") is not None or goes_river.get("sat_rain_6h_mm") is not None
    )
    wrf_river = ((wrf_feed or {}).get("by_river") or {}).get(slug) or {}
    ens_data = ensemble or {}
    burned = river.get("burned_area_stats") or {}

    weather_live = weather.get("status") == "live"
    # Recent stale rain (<= 1 h) can sustain caution/danger during a transient blip, never declare calm
    stale_r3_cands: list[float] = []
    stale_r6_cands: list[float] = []
    stale_r12_cands: list[float] = []
    if weather.get("status") == "stale" and _stale_recent(weather.get("updated_at"), now):
        if weather.get("rain_upper_3h_mm") is not None:
            stale_r3_cands.append(float(weather["rain_upper_3h_mm"]))
        if weather.get("rain_upper_6h_mm") is not None:
            stale_r6_cands.append(float(weather["rain_upper_6h_mm"]))
        if weather.get("rain_upper_12h_mm") is not None:
            stale_r12_cands.append(float(weather["rain_upper_12h_mm"]))
    for rg in rain_gauges:
        if rg["status"] == "stale" and _stale_recent(rg.get("updated_at"), now):
            if rg.get("rain_3h_mm") is not None:
                stale_r3_cands.append(float(rg["rain_3h_mm"]))
            if rg.get("rain_6h_mm") is not None:
                stale_r6_cands.append(float(rg["rain_6h_mm"]))
            if rg.get("rain_12h_mm") is not None:
                stale_r12_cands.append(float(rg["rain_12h_mm"]))
    if ina.get("rain_status") == "stale" and _stale_recent(ina.get("rain_updated_at"), now):
        if ina.get("rain_3h_mm") is not None:
            stale_r3_cands.append(float(ina["rain_3h_mm"]))
        if ina.get("rain_6h_mm") is not None:
            stale_r6_cands.append(float(ina["rain_6h_mm"]))
        if ina.get("rain_12h_mm") is not None:
            stale_r12_cands.append(float(ina["rain_12h_mm"]))
    if (goes_feed or {}).get("status") == "stale" and _stale_recent((goes_feed or {}).get("updated_at"), now):
        if goes_river.get("sat_rain_3h_mm") is not None:
            stale_r3_cands.append(float(goes_river["sat_rain_3h_mm"]))
        if goes_river.get("sat_rain_6h_mm") is not None:
            stale_r6_cands.append(float(goes_river["sat_rain_6h_mm"]))

    risk = compute_risk(
        weather_live=weather_live,
        rain_upper_3h_mm=weather.get("rain_upper_3h_mm"),
        rain_upper_6h_mm=weather.get("rain_upper_6h_mm"),
        rain_upper_12h_mm=weather.get("rain_upper_12h_mm"),
        forecast_next_3h_mm=weather.get("forecast_next_3h_mm"),
        active_reports=active_reports,
        smn_alerts=smn_alerts_arg,
        ina_status=ina.get("status", "unavailable"),
        ina_station=ina.get("station") or _default_station(river),
        ina_level_m=ina.get("value"),
        ina_delta_3h=ina.get("delta_3h"),
        ina_updated_at=ina.get("updated_at"),
        ina_alert_level_m=ina.get("alert_level_m"),
        ina_danger_level_m=ina.get("danger_level_m"),
        ina_rain_3h_mm=ina.get("rain_3h_mm"),
        ina_rain_6h_mm=ina.get("rain_6h_mm"),
        ina_rain_12h_mm=ina.get("rain_12h_mm"),
        ina_rain_status=ina.get("rain_status"),
        gauges=[g for g in gauges if g.get("role") != "fallback"],
        has_level_sensor=has_level_sensor,
        aprhi_rain_3h_mm=aprhi_rain_3h,
        aprhi_rain_6h_mm=aprhi_rain_6h,
        aprhi_rain_12h_mm=aprhi_rain_12h,
        aprhi_rain_live=bool(live_rg),
        cirsa_rain_3h_mm=None,
        cirsa_rain_6h_mm=None,
        cirsa_rain_12h_mm=None,
        cirsa_rain_live=False,
        cirsa_basin_level=cirsa_basin_lvl,
        cirsa_basin_name=cirsa_basin_name,
        cirsa_basin_updated_at=cirsa_basin_upd,
        goes_rain_3h_mm=goes_river.get("sat_rain_3h_mm"),
        goes_rain_6h_mm=goes_river.get("sat_rain_6h_mm"),
        goes_live=goes_live,
        stale_rain_3h_mm=max(stale_r3_cands) if stale_r3_cands else None,
        stale_rain_6h_mm=max(stale_r6_cands) if stale_r6_cands else None,
        stale_rain_12h_mm=max(stale_r12_cands) if stale_r12_cands else None,
        glm_flashes_15m=goes_river.get("glm_flashes_15m"),
        lightning_jump=bool(goes_river.get("lightning_jump")),
        wrf_next_3h_mm=wrf_river.get("wrf_next_3h_mm"),
        ensemble_p90_3h_mm=ens_data.get("ensemble_p90_3h_mm"),
        ensemble_extreme_prob_pct=ens_data.get("ensemble_extreme_prob_pct"),
        convective_environment=bool(weather.get("convective_environment")) if weather_live else False,
        precip_prob_next_6h_max=weather.get("precip_prob_next_6h_max") if weather_live else None,
        soil_moisture=weather.get("soil_moisture") if weather_live else None,
        rain_prev_72h_mm=weather.get("rain_prev_72h_mm") if weather_live else None,
        burned_pct_upper=burned.get("burned_pct_upper"),
        burned_ha_3y=burned.get("burned_ha_3y"),
        sensitivity_profile=river.get("sensitivity_profile"),
        now=now,
    )

    cp_alert_levels = compute_checkpoint_alert_levels(
        river.get("checkpoints") or [],
        active_reports,
        now=now,
        has_physical_caution=bool(risk.get("has_physical_caution")),
    )

    reports_by_cp: dict[str, list[dict[str, Any]]] = {}
    clean_reports: list[dict[str, Any]] = []
    for rep in active_reports:
        clean_rep = {
            k: v
            for k, v in rep.items()
            if k not in ("reporter_hashes", "participant_identities")
        }
        clean_reports.append(clean_rep)
        reports_by_cp.setdefault(rep["checkpoint_id"], []).append(clean_rep)

    cp_weather_map = weather.get("checkpoints_weather") or {}
    checkpoints = []
    for cp in river.get("checkpoints") or []:
        cp_wx = cp_weather_map.get(cp["id"]) or {}
        checkpoints.append(
            {
                **cp,
                "temp_c": cp_wx.get("temp_c"),
                "weather_code": cp_wx.get("weather_code"),
                "alert_level": cp_alert_levels.get(cp["id"], "none"),
                "active_reports": reports_by_cp.get(cp["id"], []),
            }
        )

    primary_gauge = next((g for g in gauges if g["role"] == "primary" and g["status"] != "unavailable"), None)
    if primary_gauge is None:
        primary_gauge = next((g for g in gauges if g["status"] != "unavailable"), None)

    # Keep ina_sensor backward-compatible while surfacing best primary reading if INA5 isn't live
    if (ina.get("status") == "unavailable" or ina.get("value") is None) and primary_gauge is not None:
        ina_sensor = {
            "station": primary_gauge["name"],
            "value": primary_gauge["value_m"],
            "unit": primary_gauge["unit"] or "m",
            "delta_3h": primary_gauge["delta_3h"],
            "updated_at": primary_gauge["updated_at"],
            "status": primary_gauge["status"],
            "rain_3h_mm": aprhi_rain_3h if aprhi_rain_3h is not None else ina.get("rain_3h_mm"),
            "rain_station": (live_rg[0]["name"] if live_rg else ina.get("rain_station")) or None,
            "rain_status": "live" if live_rg else ina.get("rain_status", "unavailable"),
            "rain_updated_at": (live_rg[0]["updated_at"] if live_rg else ina.get("rain_updated_at")),
        }
    else:
        ina_sensor = {
            "station": ina.get("station") or _default_station(river),
            "value": ina.get("value"),
            "unit": ina.get("unit") or "m",
            "delta_3h": ina.get("delta_3h"),
            "updated_at": ina.get("updated_at"),
            "status": ina.get("status", "unavailable"),
            "rain_3h_mm": ina.get("rain_3h_mm"),
            "rain_station": ina.get("rain_station") or None,
            "rain_status": ina.get("rain_status", "unavailable"),
            "rain_updated_at": ina.get("rain_updated_at"),
        }

    sources_status = [
        {
            "name": "Open-Meteo Cuenca",
            "status": weather.get("status", "unavailable"),
            "updated_at": weather.get("updated_at"),
        },
        {
            "name": "Alertas SMN",
            "status": smn_feed.get("status", "unavailable"),
            "updated_at": smn_feed.get("updated_at"),
        },
    ]
    if has_aprhi_cfg:
        sources_status.append(
            {
                "name": "APRHI Córdoba",
                "status": aprhi_data.get("status", "unavailable"),
                "updated_at": aprhi_data.get("updated_at"),
            }
        )
    if has_cirsa_cfg:
        sources_status.append(
            {
                "name": "INA-CIRSA SGA",
                "status": cirsa_data.get("status", "unavailable"),
                "updated_at": cirsa_data.get("updated_at"),
            }
        )
    if has_ina_series:
        if has_ina_level and ina.get("status", "unavailable") != "unavailable":
            ina_source_status = ina.get("status", "unavailable")
            ina_source_updated = ina.get("updated_at")
        elif ina.get("rain_status", "unavailable") != "unavailable":
            ina_source_status = ina.get("rain_status", "unavailable")
            ina_source_updated = ina.get("rain_updated_at")
        else:
            ina_source_status = "unavailable"
            ina_source_updated = None
        sources_status.append(
            {
                "name": "INA Alerta5",
                "status": ina_source_status,
                "updated_at": ina_source_updated,
            }
        )
    if goes_feed and goes_feed.get("status") != "unavailable":
        sources_status.append(
            {
                "name": "GOES-19 Satélite",
                "status": goes_feed.get("status", "unavailable"),
                "updated_at": goes_feed.get("updated_at"),
            }
        )
    if wrf_feed and wrf_feed.get("status") != "unavailable":
        sources_status.append(
            {
                "name": "WRF-SMN 4km",
                "status": wrf_feed.get("status", "unavailable"),
                "updated_at": wrf_feed.get("updated_at"),
            }
        )
    if matteo_feed and matteo_feed.get("status") != "unavailable":
        sources_status.append(
            {
                "name": "Proyecto MATTEO",
                "status": matteo_feed.get("status", "unavailable"),
                "updated_at": matteo_feed.get("updated_at"),
            }
        )

    res_cfg = river.get("downstream_reservoir")
    downstream_res = None
    if isinstance(res_cfg, dict) and res_cfg.get("code"):
        r_live = (aprhi_data.get("reservoirs") or {}).get(str(res_cfg["code"]))
        downstream_res = {
            **res_cfg,
            "level_m": r_live.get("level_m") if r_live else None,
            "updated_at": r_live.get("updated_at") if r_live else None,
        }

    basin_context = (
        {
            "burned_ha_3y": float(burned.get("burned_ha_3y") or 0.0),
            "burned_pct_upper": float(burned.get("burned_pct_upper") or 0.0),
            "last_fire_date": burned.get("last_fire_date"),
            "soil_saturated": bool(risk.get("soil_saturated")),
            "convective_environment": bool(weather.get("convective_environment")) if weather_live else False,
            "cape_max_6h": weather.get("cape_max_6h") if weather_live else None,
            "ensemble_p90_3h_mm": ens_data.get("ensemble_p90_3h_mm"),
            "ensemble_extreme_prob_pct": ens_data.get("ensemble_extreme_prob_pct"),
            "wrf_next_3h_mm": wrf_river.get("wrf_next_3h_mm"),
            "glm_flashes_15m": goes_river.get("glm_flashes_15m"),
            "lightning_jump": bool(goes_river.get("lightning_jump")),
            "sat_rain_3h_mm": goes_river.get("sat_rain_3h_mm"),
            "sat_rain_6h_mm": goes_river.get("sat_rain_6h_mm"),
            "ina_cirsa_basin_level": cirsa_basin_lvl,
            "downstream_reservoir": downstream_res,
        }
        if (has_aprhi_cfg or has_cirsa_cfg or burned or goes_river or wrf_river or ens_data.get("status") == "live")
        else None
    )

    matteo_river = ((matteo_feed or {}).get("by_river") or {}).get(slug)
    route_alerts = match_route_alerts(
        (vialidad_feed or {}).get("alerts") or [],
        river.get("access_routes") or [],
    )

    # Best effective observed upper 3h/6h/12h rain for UI summary (keep Open-Meteo when available, boost if real gauge/sat is higher)
    ina_rain_live = ina.get("rain_status") == "live"
    eff_rain_3h = weather.get("rain_upper_3h_mm")
    for cand in (
        ina.get("rain_3h_mm") if ina_rain_live else None,
        aprhi_rain_3h,
        goes_river.get("sat_rain_3h_mm") if goes_live else None,
    ):
        if cand is not None and (eff_rain_3h is None or cand > eff_rain_3h):
            eff_rain_3h = cand
    eff_rain_6h = weather.get("rain_upper_6h_mm")
    for cand in (
        ina.get("rain_6h_mm") if ina_rain_live else None,
        aprhi_rain_6h,
        goes_river.get("sat_rain_6h_mm") if goes_live else None,
    ):
        if cand is not None and (eff_rain_6h is None or cand > eff_rain_6h):
            eff_rain_6h = cand
    eff_rain_12h = weather.get("rain_upper_12h_mm")
    for cand in (ina.get("rain_12h_mm") if ina_rain_live else None, aprhi_rain_12h):
        if cand is not None and (eff_rain_12h is None or cand > eff_rain_12h):
            eff_rain_12h = cand

    return {
        "slug": river["slug"],
        "name": river["name"],
        "valley": river.get("valley"),
        "length_km": river.get("length_km"),
        "elevation_drop_m": river.get("elevation_drop_m"),
        "avg_slope_m_per_km": river.get("avg_slope_m_per_km"),
        "risk_level": risk["risk_level"],
        "alert_phase": risk["alert_phase"],
        "basin_phase": risk["basin_phase"],
        "headline": risk["headline"],
        "headline_detail": risk.get("headline_detail"),
        "rain_level": risk["rain_level"],
        "has_level_sensor": has_level_sensor,
        "rain_upper_3h_mm": eff_rain_3h,
        "rain_upper_6h_mm": eff_rain_6h,
        "rain_upper_12h_mm": eff_rain_12h,
        "rain_upper_24h_mm": weather.get("rain_upper_24h_mm"),
        "rain_prev_72h_mm": weather.get("rain_prev_72h_mm"),
        "forecast_next_3h_mm": weather.get("forecast_next_3h_mm"),
        "forecast_next_24h_mm": weather.get("forecast_next_24h_mm"),
        "weather_alert": _pick_weather_alert(matched_smn),
        "soil_moisture": weather.get("soil_moisture"),
        "hourly_rain_upper": weather.get("hourly_rain_upper") or [],
        "balneario_temp_c": weather.get("balneario_temp_c"),
        "balneario_weather_code": weather.get("balneario_weather_code"),
        "ina_sensor": ina_sensor,
        "primary_gauge": primary_gauge,
        "gauges": gauges,
        "rain_gauges": rain_gauges,
        "basin_context": basin_context,
        "matteo_community": matteo_river,
        "route_alerts": route_alerts,
        "active_reports_count": len(clean_reports),
        "checkpoints_count": len(checkpoints),
        "checkpoint_names": [cp["name"] for cp in checkpoints],
        "sources_status": sources_status,
        "fetched_at": fetched_at,
        "headwater": river.get("headwater"),
        "balneario_ref": river.get("balneario_ref"),
        "geometry": river.get("geometry"),
        "elevation_profile": river.get("elevation_profile") or [],
        "checkpoints": checkpoints,
        "hazards": river.get("hazards") or [],
        "active_reports": clean_reports,
        "breakdown": risk["breakdown"],
    }


async def _fetch_global_cached(
    key: str,
    ttl_sec: float,
    fetcher: Any,
    db_path: Path | str | None,
    now_utc: datetime,
    *,
    persist_db: bool = True,
) -> dict[str, Any]:
    sim_mode = bool(os.getenv("RIOS_SIMULATION_NOW"))
    if not sim_mode:
        mem = _global_feeds_cache.get(key)
        if mem and (time.monotonic() - mem["mono"]) < ttl_sec:
            return mem["data"]
        if persist_db:
            db_hit = await get_external_cache(key, ttl_sec, db_path=db_path, now_utc=now_utc)
            if db_hit and isinstance(db_hit.get("payload"), dict):
                _global_feeds_cache[key] = {"mono": time.monotonic(), "data": db_hit["payload"]}
                return db_hit["payload"]

    try:
        fresh = await fetcher()
    except Exception:
        fresh = {"status": "unavailable"}

    if isinstance(fresh, dict) and fresh.get("status") != "unavailable":
        _global_feeds_cache[key] = {"mono": time.monotonic(), "data": fresh}
        if persist_db and not sim_mode:
            await set_external_cache(key, fresh, fetched_at=now_utc.isoformat(), db_path=db_path)
        return fresh

    if not sim_mode and key in _global_feeds_cache:
        return _global_feeds_cache[key]["data"]
    return fresh if isinstance(fresh, dict) else {"status": "unavailable"}


async def _background_wrf_refresh(
    rivers: list[dict[str, Any]],
    db_path: Path | str | None,
    now_utc: datetime,
) -> None:
    try:
        async with httpx.AsyncClient(timeout=25.0) as bg_client:
            res = await fetch_wrf_smn(bg_client, rivers, now_utc=now_utc)
        if isinstance(res, dict) and res.get("status") != "unavailable":
            _global_feeds_cache["wrf_smn"] = {"mono": time.monotonic(), "data": res}
            await set_external_cache("wrf_smn", res, fetched_at=now_utc.isoformat(), db_path=db_path)
    except Exception:
        pass


async def _get_wrf_nonblocking(
    client: httpx.AsyncClient,
    rivers: list[dict[str, Any]],
    db_path: Path | str | None,
    now_utc: datetime,
) -> dict[str, Any]:
    global _wrf_bg_task
    if (os.getenv("RIOS_WRF_MOCK_URL") or "").strip():
        return await fetch_wrf_smn(client, rivers, now_utc=now_utc)

    mem = _global_feeds_cache.get("wrf_smn")
    if mem and (time.monotonic() - mem["mono"]) < WRF_CACHE_TTL_SECONDS:
        return mem["data"]

    db_hit = await get_external_cache("wrf_smn", WRF_CACHE_TTL_SECONDS, db_path=db_path, now_utc=now_utc)
    if db_hit and isinstance(db_hit.get("payload"), dict):
        _global_feeds_cache["wrf_smn"] = {"mono": time.monotonic(), "data": db_hit["payload"]}
        return db_hit["payload"]

    if (_wrf_bg_task is None or _wrf_bg_task.done()) and (os.getenv("RIOS_ENABLE_WRF") or "1").strip() != "0":
        _wrf_bg_task = asyncio.create_task(_background_wrf_refresh(rivers, db_path, now_utc))
    return mem["data"] if mem else {"status": "unavailable"}


async def refresh_all_rivers(
    db_path: Path | str | None = None,
    catalog_path: Path | str | None = None,
    geo_path: Path | str | None = None,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    global _smn_cache, _smn_cache_mono, _last_sim_key
    rivers = load_rivers_config(catalog_path=catalog_path, geo_path=geo_path)
    now_utc = _now_utc()
    sim_state_url = (os.getenv("RIOS_SIMULATION_STATE_URL") or "").strip()
    if sim_state_url:
        try:
            own_sim_c = client is None
            sim_c = client or httpx.AsyncClient(timeout=2.0)
            try:
                st_resp = await sim_c.get(sim_state_url, timeout=2.0)
                if st_resp.status_code == 200:
                    st_data = st_resp.json()
                    raw_sim_now = str(st_data.get("now_utc") or "").strip()
                    if raw_sim_now:
                        os.environ["RIOS_SIMULATION_NOW"] = raw_sim_now
                        now_utc = _now_utc()
                    sim_key = (str(st_data.get("scenario") or ""), str(st_data.get("step") or ""))
                    if _last_sim_key is not None and _last_sim_key != sim_key:
                        _source_cache.clear()
                        _global_feeds_cache.clear()
                        _smn_matches_by_slug.clear()
                        clear_smn_cache()
                    _last_sim_key = sim_key
            finally:
                if own_sim_c:
                    await sim_c.aclose()
        except Exception:
            pass

    now_iso = now_utc.isoformat()
    if not rivers:
        return {"updated_at": now_iso, "rivers": []}

    has_extended = any(
        r.get("aprhi_level_stations")
        or r.get("aprhi_rain_stations")
        or r.get("ina_cirsa_cuenca_nros")
        or r.get("access_routes")
        for r in rivers
    )

    all_level_codes = sorted(
        {
            str(s.get("code")).strip()
            for r in rivers
            for s in (r.get("aprhi_level_stations") or [])
            if s.get("code")
        }
    )
    all_rain_codes = sorted(
        {str(c).strip() for r in rivers for c in (r.get("aprhi_rain_stations") or []) if c}
    )
    all_reservoir_codes = sorted(
        {
            str((r.get("downstream_reservoir") or {}).get("code")).strip()
            for r in rivers
            if (r.get("downstream_reservoir") or {}).get("code")
        }
    )

    async with _get_refresh_lock():
        own_client = client is None
        http_client = client or httpx.AsyncClient(timeout=12.0)
        try:
            smn_task = _fetch_smn_feed(http_client)
            river_tasks = [_fetch_river_sources(http_client, river) for river in rivers]

            if has_extended:
                aprhi_task = fetch_aprhi_batch(
                    http_client, all_level_codes, all_rain_codes, all_reservoir_codes, now_utc=now_utc
                )
                cirsa_task = fetch_ina_cirsa_batch(http_client, now_utc=now_utc)
                matteo_task = _fetch_global_cached(
                    "matteo_48h",
                    SLOW_CACHE_TTL_SECONDS,
                    lambda: fetch_matteo_community(http_client, rivers, now_utc=now_utc),
                    db_path,
                    now_utc,
                )
                vialidad_task = _fetch_global_cached(
                    "vialidad_cba",
                    SLOW_CACHE_TTL_SECONDS,
                    lambda: fetch_vialidad_cordoba(http_client, now_utc=now_utc),
                    db_path,
                    now_utc,
                )
                prev_goes_frames = (_global_feeds_cache.get("goes19") or {}).get("data", {}).get("frames")
                goes_task = fetch_goes19_nowcast(
                    http_client, rivers, prev_frames=prev_goes_frames, now_utc=now_utc
                )
                wrf_task = _get_wrf_nonblocking(http_client, rivers, db_path, now_utc)
                gathered = await asyncio.gather(
                    smn_task,
                    aprhi_task,
                    cirsa_task,
                    matteo_task,
                    vialidad_task,
                    goes_task,
                    wrf_task,
                    *river_tasks,
                    return_exceptions=True,
                )
                smn_res, aprhi_res, cirsa_res, matteo_res, vialidad_res, goes_res, wrf_res = gathered[:7]
                raw_results = gathered[7:]
            else:
                all_res = await asyncio.gather(smn_task, *river_tasks, return_exceptions=True)
                smn_res = all_res[0]
                raw_results = all_res[1:]
                aprhi_res = cirsa_res = matteo_res = vialidad_res = goes_res = wrf_res = {"status": "unavailable"}
        finally:
            if own_client:
                await http_client.aclose()

        now_mono_feeds = time.monotonic()
        raw_smn = (
            smn_res
            if isinstance(smn_res, dict)
            else {"status": "unavailable", "updated_at": None, "alerts": []}
        )
        if raw_smn.get("status") == "live":
            smn_feed = raw_smn
            _smn_cache = raw_smn
            _smn_cache_mono = now_mono_feeds
        elif (
            _smn_cache is not None
            and (now_mono_feeds - _smn_cache_mono) <= STALE_FEED_MAX_AGE_SECONDS
        ):
            unexpired = [a for a in (_smn_cache.get("alerts") or []) if _not_expired(a, now_utc)]
            if unexpired:
                smn_feed = {
                    "status": "stale",
                    "updated_at": _smn_cache.get("updated_at"),
                    "alerts": unexpired,
                }
                _smn_cache = smn_feed
            else:
                smn_feed = {"status": "unavailable", "updated_at": None, "alerts": []}
                _smn_cache = smn_feed
        else:
            smn_feed = {"status": "unavailable", "updated_at": None, "alerts": []}
            _smn_cache = smn_feed
        _smn_matches_by_slug.clear()
        _smn_matches_by_slug.update(_compute_smn_matches(rivers, smn_feed))

        aprhi_feed = aprhi_res if isinstance(aprhi_res, dict) else {"status": "unavailable"}
        cirsa_feed = cirsa_res if isinstance(cirsa_res, dict) else {"status": "unavailable"}
        matteo_feed = matteo_res if isinstance(matteo_res, dict) else {"status": "unavailable"}
        vialidad_feed = vialidad_res if isinstance(vialidad_res, dict) else {"status": "unavailable"}
        goes_feed = goes_res if isinstance(goes_res, dict) else {"status": "unavailable"}
        wrf_feed = wrf_res if isinstance(wrf_res, dict) else {"status": "unavailable"}

        if has_extended:
            for gkey, gfeed in (("aprhi", aprhi_feed), ("cirsa", cirsa_feed), ("goes19", goes_feed)):
                if gfeed.get("status") != "unavailable":
                    _global_feeds_cache[gkey] = {"mono": now_mono_feeds, "data": gfeed}
                else:
                    prev_g = _global_feeds_cache.get(gkey)
                    if prev_g is not None and (now_mono_feeds - prev_g["mono"]) <= STALE_FEED_MAX_AGE_SECONDS:
                        downgraded = _downgrade_feed_to_stale(prev_g["data"])
                        prev_g["data"] = downgraded
                        if gkey == "aprhi":
                            aprhi_feed = downgraded
                        elif gkey == "cirsa":
                            cirsa_feed = downgraded
                        else:
                            goes_feed = downgraded
                    elif prev_g is not None:
                        _global_feeds_cache[gkey] = {"mono": 0.0, "data": gfeed}

        reports_by_river = await _fetch_active_reports_by_river(db_path)
        now_mono = time.monotonic()

        assembled: list[dict[str, Any]] = []
        snapshot_rows: list[tuple[Any, ...]] = []

        for river, res in zip(rivers, raw_results):
            slug = river["slug"]
            if isinstance(res, Exception) or not isinstance(res, dict):
                fresh = {
                    "fetched_at": now_iso,
                    "weather": {"status": "unavailable", "updated_at": None},
                    "ina": _empty_ina(),
                    "ensemble": {"status": "unavailable"},
                }
            else:
                fresh = res

            prev = _source_cache.get(slug)
            if prev is None:
                snap = await _load_latest_snapshot(slug, db_path)
                if snap:
                    prev = {"fetched_mono": 0.0, **snap}

            merged_sources: dict[str, dict[str, Any]] = {}
            any_live = False

            fresh_weather = fresh["weather"]
            prev_weather = prev.get("weather") if prev else None
            if _source_available(fresh_weather):
                merged_sources["weather"] = _merge_weather_fallback(fresh_weather, prev_weather)
                any_live = True
            elif prev_weather and _source_available(prev_weather):
                merged_sources["weather"] = _with_cached_status(prev_weather)
            else:
                merged_sources["weather"] = fresh_weather

            fresh_ina = _sanitize_ina_for_river(fresh["ina"], river)
            prev_ina = _sanitize_ina_for_river(prev.get("ina", {}), river) if prev else None
            if _source_available(fresh_ina):
                merged_sources["ina"] = fresh_ina
                any_live = True
            elif prev_ina and _source_available(prev_ina):
                merged_sources["ina"] = _with_cached_status(prev_ina)
            else:
                merged_sources["ina"] = fresh_ina

            if aprhi_feed.get("status") == "live" or cirsa_feed.get("status") == "live":
                any_live = True

            if any_live:
                fetched_mono = now_mono
                fetched_at = fresh["fetched_at"]
            elif prev:
                fetched_mono = prev.get("fetched_mono", 0.0)
                fetched_at = prev.get("fetched_at", fresh["fetched_at"])
            else:
                fetched_mono = now_mono
                fetched_at = fresh["fetched_at"]

            ensemble_data = fresh.get("ensemble") or {"status": "unavailable"}
            _source_cache[slug] = {
                "fetched_mono": fetched_mono,
                "fetched_at": fetched_at,
                "ensemble": ensemble_data,
                **merged_sources,
            }

            detail = _assemble_river_detail(
                river,
                fetched_at,
                merged_sources["weather"],
                merged_sources["ina"],
                smn_feed,
                reports_by_river.get(slug, []),
                matched_smn=_smn_matches_by_slug.get(slug, []),
                ensemble=ensemble_data,
                aprhi_batch=aprhi_feed,
                cirsa_batch=cirsa_feed,
                matteo_feed=matteo_feed,
                vialidad_feed=vialidad_feed,
                goes_feed=goes_feed,
                wrf_feed=wrf_feed,
                now_utc=now_utc,
            )
            assembled.append(detail)

            if any_live:
                payload_json = json.dumps(merged_sources)
                snapshot_rows.append(
                    (
                        slug,
                        fetched_at,
                        0,
                        detail["risk_level"],
                        detail["rain_upper_3h_mm"],
                        detail["rain_upper_12h_mm"],
                        detail["ina_sensor"]["value"],
                        detail["ina_sensor"]["delta_3h"],
                        None,
                        payload_json,
                    )
                )

        prune_cutoff = (now_utc - timedelta(days=SNAPSHOT_RETENTION_DAYS)).isoformat()
        async with connect_db(db_path) as conn:
            await conn.execute("DELETE FROM river_snapshots WHERE fetched_at < ?", (prune_cutoff,))
            await conn.execute(
                "DELETE FROM report_confirmations WHERE report_id IN (SELECT id FROM reports WHERE expires_at < ?)",
                (prune_cutoff,),
            )
            await conn.execute("DELETE FROM reports WHERE expires_at < ?", (prune_cutoff,))
            if snapshot_rows:
                await conn.executemany(
                    """
                    INSERT INTO river_snapshots (
                        river_slug, fetched_at, irc_score, risk_level,
                        rain_upper_3h, rain_upper_12h, ina_level_m,
                        ina_delta_3h, glofas_ratio, payload_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    snapshot_rows,
                )
            await conn.commit()

        updated_at = max((r["fetched_at"] for r in assembled), default=now_iso)
        return {"updated_at": updated_at, "rivers": assembled}


def has_cached_sources(
    catalog_path: Path | str | None = None,
    geo_path: Path | str | None = None,
) -> bool:
    rivers = load_rivers_config(catalog_path=catalog_path, geo_path=geo_path)
    return bool(rivers) and any(r["slug"] in _source_cache for r in rivers)


async def seed_cache_from_sqlite(
    db_path: Path | str | None = None,
    catalog_path: Path | str | None = None,
    geo_path: Path | str | None = None,
) -> bool:
    """Seed missing _source_cache entries from latest SQLite river_snapshots (marked stale)."""
    rivers = load_rivers_config(catalog_path=catalog_path, geo_path=geo_path)
    if not rivers:
        return False
    seeded_any = False
    for river in rivers:
        slug = river["slug"]
        if slug in _source_cache:
            seeded_any = True
            continue
        snap = await _load_latest_snapshot(slug, db_path)
        if snap:
            weather = snap.get("weather") or {"status": "unavailable"}
            ina = _sanitize_ina_for_river(snap.get("ina") or _empty_ina(), river)
            _source_cache[slug] = {
                "fetched_mono": 0.0,
                "fetched_at": snap["fetched_at"],
                "ensemble": {"status": "unavailable"},
                "weather": _with_cached_status(weather),
                "ina": _with_cached_status(ina),
            }
            seeded_any = True
    return seeded_any


async def build_report(
    db_path: Path | str | None = None,
    catalog_path: Path | str | None = None,
    geo_path: Path | str | None = None,
) -> dict[str, Any]:
    """Assemble all rivers from cached sources + precomputed SMN matches + active SQLite reports."""
    rivers = load_rivers_config(catalog_path=catalog_path, geo_path=geo_path)
    now_utc = _now_utc()
    now_iso = now_utc.isoformat()
    if not rivers:
        return {"updated_at": now_iso, "rivers": []}

    reports_by_river = await _fetch_active_reports_by_river(db_path)
    smn_feed = _smn_cache or {"status": "unavailable", "updated_at": None, "alerts": []}
    aprhi_feed = (_global_feeds_cache.get("aprhi") or {}).get("data")
    cirsa_feed = (_global_feeds_cache.get("cirsa") or {}).get("data")
    matteo_feed = (_global_feeds_cache.get("matteo_48h") or {}).get("data")
    vialidad_feed = (_global_feeds_cache.get("vialidad_cba") or {}).get("data")
    goes_feed = (_global_feeds_cache.get("goes19") or {}).get("data")
    wrf_feed = (_global_feeds_cache.get("wrf_smn") or {}).get("data")

    out: list[dict[str, Any]] = []
    for river in rivers:
        slug = river["slug"]
        cached = _source_cache.get(slug) or _unavailable_cache_entry(now_iso)
        out.append(
            _assemble_river_detail(
                river,
                cached["fetched_at"],
                cached["weather"],
                cached["ina"],
                smn_feed,
                reports_by_river.get(slug, []),
                matched_smn=_smn_matches_by_slug.get(slug, []),
                ensemble=cached.get("ensemble"),
                aprhi_batch=aprhi_feed,
                cirsa_batch=cirsa_feed,
                matteo_feed=matteo_feed,
                vialidad_feed=vialidad_feed,
                goes_feed=goes_feed,
                wrf_feed=wrf_feed,
                now_utc=now_utc,
            )
        )
    updated_at = max((r["fetched_at"] for r in out), default=now_iso)
    return {"updated_at": updated_at, "rivers": out}


async def get_all_rivers(
    db_path: Path | str | None = None,
    catalog_path: Path | str | None = None,
    geo_path: Path | str | None = None,
) -> dict[str, Any]:
    if not has_cached_sources(catalog_path=catalog_path, geo_path=geo_path):
        await seed_cache_from_sqlite(
            db_path=db_path, catalog_path=catalog_path, geo_path=geo_path
        )
    return await build_report(
        db_path=db_path, catalog_path=catalog_path, geo_path=geo_path
    )


async def get_river_detail(
    slug: str,
    db_path: Path | str | None = None,
    catalog_path: Path | str | None = None,
    geo_path: Path | str | None = None,
) -> dict[str, Any] | None:
    rivers = load_rivers_config(catalog_path=catalog_path, geo_path=geo_path)
    if not any(r["slug"] == slug for r in rivers):
        return None
    payload = await get_all_rivers(db_path=db_path, catalog_path=catalog_path, geo_path=geo_path)
    for r in payload["rivers"]:
        if r["slug"] == slug:
            return r
    return None
