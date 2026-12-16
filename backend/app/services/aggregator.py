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

from app.db import connect_db
from app.services.risk_engine import compute_irc
from app.sources.glofas import fetch_glofas
from app.sources.ina_alerta5 import fetch_ina_series
from app.sources.open_meteo import fetch_weather

DATA_DIR = Path(__file__).resolve().parent.parent.parent / "data"
CACHE_TTL_SECONDS = 600.0
SNAPSHOT_RETENTION_DAYS = 7

# shortcut: process-local in-memory cache (10-min TTL) backed by SQLite snapshots, upgrade to Redis for multi-worker
_source_cache: dict[str, dict[str, Any]] = {}
_config_cache: tuple[tuple[str, str, float, float], list[dict[str, Any]]] | None = None
_refresh_locks: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock] = (
    weakref.WeakKeyDictionary()
)


def _get_refresh_lock() -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    lock = _refresh_locks.get(loop)
    if lock is None:
        lock = asyncio.Lock()
        _refresh_locks[loop] = lock
    return lock


def clear_cache() -> None:
    global _config_cache
    _source_cache.clear()
    _config_cache = None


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


async def _fetch_river_sources(client: httpx.AsyncClient, river: dict[str, Any]) -> dict[str, Any]:
    hw = river.get("headwater") or {}
    bal = river.get("balneario_ref") or {}
    hw_lat, hw_lon = hw.get("lat"), hw.get("lon")
    bal_lat, bal_lon = bal.get("lat") or hw_lat, bal.get("lon") or hw_lon

    weather_coro = (
        fetch_weather(client, float(hw_lat), float(hw_lon), float(bal_lat), float(bal_lon))
        if hw_lat is not None and hw_lon is not None and bal_lat is not None and bal_lon is not None
        else asyncio.sleep(0, result={"status": "unavailable", "updated_at": None})
    )
    glofas_coro = (
        fetch_glofas(client, float(bal_lat), float(bal_lon))
        if bal_lat is not None and bal_lon is not None
        else asyncio.sleep(0, result={"status": "unavailable", "updated_at": None})
    )
    ina_coro = fetch_ina_series(client, river.get("ina_series") or [])

    weather, glofas, ina = await asyncio.gather(
        weather_coro, glofas_coro, ina_coro, return_exceptions=True
    )
    if isinstance(weather, Exception) or not isinstance(weather, dict):
        weather = {"status": "unavailable", "updated_at": None}
    if isinstance(glofas, Exception) or not isinstance(glofas, dict):
        glofas = {"status": "unavailable", "updated_at": None}
    if isinstance(ina, Exception) or not isinstance(ina, dict):
        ina = {"status": "unavailable", "station": "", "value": None, "unit": "m", "delta_3h": None, "updated_at": None}

    return {
        "fetched_at": datetime.now(timezone.utc).isoformat(),
        "weather": weather,
        "glofas": glofas,
        "ina": ina,
    }


async def _fetch_active_reports_by_river(
    db_path: Path | str | None = None,
) -> dict[str, list[dict[str, Any]]]:
    now_iso = datetime.now(timezone.utc).isoformat()
    grouped: dict[str, list[dict[str, Any]]] = {}
    async with connect_db(db_path) as conn:
        cursor = await conn.execute(
            """
            SELECT id, river_slug, checkpoint_id, report_type, note, confirmations, created_at, expires_at
            FROM reports
            WHERE expires_at > ?
            ORDER BY created_at DESC
            """,
            (now_iso,),
        )
        for row in await cursor.fetchall():
            item = dict(row)
            grouped.setdefault(item["river_slug"], []).append(item)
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
            "glofas": payload.get("glofas") or {"status": "unavailable"},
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


def _source_available(source: dict[str, Any]) -> bool:
    return source.get("status", "unavailable") != "unavailable" or source.get("rain_status", "unavailable") != "unavailable"


def _assemble_river_detail(
    river: dict[str, Any],
    fetched_at: str,
    weather: dict[str, Any],
    glofas: dict[str, Any],
    ina: dict[str, Any],
    active_reports: list[dict[str, Any]],
) -> dict[str, Any]:
    ina_series = river.get("ina_series") or []
    has_ina_series = bool(ina_series)
    has_ina_level = any((s.get("kind") or "").lower() == "level" for s in ina_series)

    irc = compute_irc(
        rain_upper_3h_mm=weather.get("rain_upper_3h_mm"),
        rain_upper_12h_mm=weather.get("rain_upper_12h_mm"),
        forecast_next_3h_mm=weather.get("forecast_next_3h_mm"),
        rain_prev_72h_mm=weather.get("rain_prev_72h_mm"),
        soil_moisture=weather.get("soil_moisture"),
        ina_status=ina.get("status", "unavailable"),
        ina_delta_3h=ina.get("delta_3h"),
        glofas_ratio=glofas.get("ratio"),
        active_reports=active_reports,
        avg_slope_m_per_km=river.get("avg_slope_m_per_km"),
        length_km=river.get("length_km"),
        ina_level_m=ina.get("value"),
        ina_rain_3h_mm=ina.get("rain_3h_mm"),
        has_ina_level=has_ina_level,
        ina_rain_status=ina.get("rain_status"),
    )

    reports_by_cp: dict[str, list[dict[str, Any]]] = {}
    for rep in active_reports:
        reports_by_cp.setdefault(rep["checkpoint_id"], []).append(rep)

    checkpoints = [
        {**cp, "active_reports": reports_by_cp.get(cp["id"], [])}
        for cp in river.get("checkpoints") or []
    ]

    ina_sensor = {
        "station": ina.get("station") or _default_station(river),
        "value": ina.get("value"),
        "unit": ina.get("unit") or "m",
        "delta_3h": ina.get("delta_3h"),
        "updated_at": ina.get("updated_at"),
        "status": ina.get("status", "unavailable"),
    }

    sources_status = [
        {
            "name": "Open-Meteo Cuenca",
            "status": weather.get("status", "unavailable"),
            "updated_at": weather.get("updated_at"),
        },
        {
            "name": "GloFAS Caudal",
            "status": glofas.get("status", "unavailable"),
            "updated_at": glofas.get("updated_at"),
        },
    ]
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

    return {
        "slug": river["slug"],
        "name": river["name"],
        "valley": river.get("valley"),
        "length_km": river.get("length_km"),
        "elevation_drop_m": river.get("elevation_drop_m"),
        "avg_slope_m_per_km": river.get("avg_slope_m_per_km"),
        "irc_score": irc["irc_score"],
        "risk_level": irc["risk_level"],
        "headline": irc["headline"],
        "rain_upper_3h_mm": weather.get("rain_upper_3h_mm"),
        "rain_upper_12h_mm": weather.get("rain_upper_12h_mm"),
        "rain_upper_24h_mm": weather.get("rain_upper_24h_mm"),
        "rain_prev_72h_mm": weather.get("rain_prev_72h_mm"),
        "forecast_next_3h_mm": weather.get("forecast_next_3h_mm"),
        "soil_moisture": weather.get("soil_moisture"),
        "hourly_rain_upper": weather.get("hourly_rain_upper") or [],
        "balneario_temp_c": weather.get("balneario_temp_c"),
        "balneario_weather_code": weather.get("balneario_weather_code"),
        "ina_sensor": ina_sensor,
        "glofas_discharge_m3s": glofas.get("discharge_m3s"),
        "glofas_mean_m3s": glofas.get("mean_m3s"),
        "glofas_ratio": glofas.get("ratio"),
        "flood_eta": irc["flood_eta"],
        "active_reports_count": len(active_reports),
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
        "active_reports": active_reports,
        "breakdown": irc["breakdown"],
    }


async def refresh_all_rivers(
    db_path: Path | str | None = None,
    catalog_path: Path | str | None = None,
    geo_path: Path | str | None = None,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    rivers = load_rivers_config(catalog_path=catalog_path, geo_path=geo_path)
    now_iso = datetime.now(timezone.utc).isoformat()
    if not rivers:
        return {"updated_at": now_iso, "rivers": []}

    async with _get_refresh_lock():
        own_client = client is None
        http_client = client or httpx.AsyncClient(timeout=8.0)
        try:
            raw_results = await asyncio.gather(
                *(_fetch_river_sources(http_client, river) for river in rivers),
                return_exceptions=True,
            )
        finally:
            if own_client:
                await http_client.aclose()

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
                    "glofas": {"status": "unavailable", "updated_at": None},
                    "ina": {"status": "unavailable", "updated_at": None},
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
            for key in ("weather", "glofas", "ina"):
                src = fresh[key]
                if _source_available(src):
                    merged_sources[key] = src
                    any_live = True
                elif prev and _source_available(prev.get(key, {})):
                    merged_sources[key] = _with_cached_status(prev[key])
                else:
                    merged_sources[key] = src

            # Keep previous fetched_mono & fetched_at when all sources fell back from cache
            if any_live:
                fetched_mono = now_mono
                fetched_at = fresh["fetched_at"]
            elif prev:
                fetched_mono = prev.get("fetched_mono", 0.0)
                fetched_at = prev.get("fetched_at", fresh["fetched_at"])
            else:
                fetched_mono = now_mono
                fetched_at = fresh["fetched_at"]

            _source_cache[slug] = {
                "fetched_mono": fetched_mono,
                "fetched_at": fetched_at,
                **merged_sources,
            }

            detail = _assemble_river_detail(
                river,
                fetched_at,
                merged_sources["weather"],
                merged_sources["glofas"],
                merged_sources["ina"],
                reports_by_river.get(slug, []),
            )
            assembled.append(detail)

            if any_live:
                payload_json = json.dumps(merged_sources)
                snapshot_rows.append(
                    (
                        slug,
                        fetched_at,
                        detail["irc_score"],
                        detail["risk_level"],
                        detail["rain_upper_3h_mm"],
                        detail["rain_upper_12h_mm"],
                        detail["ina_sensor"]["value"],
                        detail["ina_sensor"]["delta_3h"],
                        detail["glofas_ratio"],
                        payload_json,
                    )
                )

        prune_cutoff = (datetime.now(timezone.utc) - timedelta(days=SNAPSHOT_RETENTION_DAYS)).isoformat()
        async with connect_db(db_path) as conn:
            await conn.execute("DELETE FROM river_snapshots WHERE fetched_at < ?", (prune_cutoff,))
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


async def get_all_rivers(
    db_path: Path | str | None = None,
    catalog_path: Path | str | None = None,
    geo_path: Path | str | None = None,
) -> dict[str, Any]:
    rivers = load_rivers_config(catalog_path=catalog_path, geo_path=geo_path)
    now_iso = datetime.now(timezone.utc).isoformat()
    if not rivers:
        return {"updated_at": now_iso, "rivers": []}

    now_mono = time.monotonic()
    all_fresh = all(
        r["slug"] in _source_cache
        and (now_mono - _source_cache[r["slug"]]["fetched_mono"]) < CACHE_TTL_SECONDS
        for r in rivers
    )
    if not all_fresh:
        return await refresh_all_rivers(
            db_path=db_path, catalog_path=catalog_path, geo_path=geo_path
        )

    reports_by_river = await _fetch_active_reports_by_river(db_path)
    out: list[dict[str, Any]] = []
    for river in rivers:
        cached = _source_cache[river["slug"]]
        out.append(
            _assemble_river_detail(
                river,
                cached["fetched_at"],
                cached["weather"],
                cached["glofas"],
                cached["ina"],
                reports_by_river.get(river["slug"], []),
            )
        )
    updated_at = max((r["fetched_at"] for r in out), default=now_iso)
    return {"updated_at": updated_at, "rivers": out}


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
