from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx

from app.sources._utils import safe_float

INA_OBS_URL = "https://alerta.ina.gob.ar/a5/obs/puntual/series/{series_id}/observaciones"


def _parse_ts(raw: str | None) -> datetime | None:
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _extract_observations(payload: Any) -> list[tuple[datetime, float]]:
    rows = (
        payload
        if isinstance(payload, list)
        else (payload.get("observaciones") or payload.get("data") or [] if isinstance(payload, dict) else [])
    )
    obs: list[tuple[datetime, float]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        val = safe_float(row.get("valor"))
        if val is None:
            continue
        ts = _parse_ts(row.get("timestart") or row.get("timeend"))
        if ts is None:
            continue
        obs.append((ts, val))
    obs.sort(key=lambda item: item[0])
    return obs


def _compute_delta_3h(obs: list[tuple[datetime, float]]) -> float | None:
    if len(obs) < 2:
        return None
    latest_ts, latest_val = obs[-1]
    target_ts = latest_ts - timedelta(hours=3)
    best_val: float | None = None
    best_diff = float("inf")
    for ts, val in obs[:-1]:
        age_sec = (latest_ts - ts).total_seconds()
        if 5400 <= age_sec <= 21600:
            diff = abs((ts - target_ts).total_seconds())
            if diff < best_diff:
                best_diff = diff
                best_val = val
    return round(latest_val - best_val, 3) if best_val is not None else None


def _status_from_age(age_hours: float) -> str:
    if age_hours < 6.0:
        return "live"
    if age_hours <= 24.0:
        return "stale"
    return "unavailable"


def _station_label(series: dict[str, Any]) -> str:
    return str(series.get("station") or series.get("station_name") or series.get("name") or "")


async def _fetch_one_series(
    client: httpx.AsyncClient,
    series: dict[str, Any],
    timestart: str,
    timeend: str,
) -> dict[str, Any]:
    series_id = series.get("series_id") or series.get("id")
    if series_id is None:
        return {"series": series, "obs": []}
    url = INA_OBS_URL.format(series_id=series_id)
    try:
        resp = await client.get(
            url,
            params={"timestart": timestart, "timeend": timeend, "format": "json"},
        )
        if resp.status_code != 200:
            return {"series": series, "obs": []}
        return {"series": series, "obs": _extract_observations(resp.json())}
    except Exception:
        return {"series": series, "obs": []}


async def fetch_ina_series(
    client: httpx.AsyncClient,
    series_list: list[dict[str, Any]] | None,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    default_station = ""
    for s in series_list or []:
        if (s.get("kind") or "").lower() == "level":
            default_station = _station_label(s)
            break

    empty: dict[str, Any] = {
        "status": "unavailable",
        "station": default_station,
        "value": None,
        "unit": "m",
        "delta_3h": None,
        "updated_at": None,
        "rain_3h_mm": None,
        "rain_status": "unavailable",
        "rain_updated_at": None,
    }
    if not series_list:
        return empty

    now = now_utc or datetime.now(timezone.utc)
    timestart = (now - timedelta(hours=48)).strftime("%Y-%m-%dT%H:%M:%SZ")
    timeend = now.strftime("%Y-%m-%dT%H:%M:%SZ")

    results = await asyncio.gather(
        *(_fetch_one_series(client, s, timestart, timeend) for s in series_list),
        return_exceptions=True,
    )
    valid_results = [r for r in results if isinstance(r, dict) and r.get("obs")]
    if not valid_results:
        return empty

    rain_candidates = [r for r in valid_results if (r["series"].get("kind") or "").lower() == "rain"]
    rain_3h_mm: float | None = None
    rain_status = "unavailable"
    rain_updated_at: str | None = None
    if rain_candidates:
        best_rain = max(rain_candidates, key=lambda r: r["obs"][-1][0])
        r_obs: list[tuple[datetime, float]] = best_rain["obs"]
        r_age = max(0.0, (now - r_obs[-1][0]).total_seconds() / 3600.0)
        rain_status = _status_from_age(r_age)
        if rain_status != "unavailable":
            rain_updated_at = r_obs[-1][0].isoformat()
        if rain_status == "live":
            cutoff = now - timedelta(hours=3)
            recent_rain = [v for ts, v in r_obs if ts >= cutoff and v >= 0]
            rain_3h_mm = round(sum(recent_rain), 2) if recent_rain else 0.0

    # Never fall back to rain series for level in meters
    level_candidates = [r for r in valid_results if (r["series"].get("kind") or "").lower() == "level"]
    if not level_candidates:
        return {
            **empty,
            "rain_3h_mm": rain_3h_mm,
            "rain_status": rain_status,
            "rain_updated_at": rain_updated_at,
        }

    primary = max(level_candidates, key=lambda r: r["obs"][-1][0])
    obs: list[tuple[datetime, float]] = primary["obs"]
    latest_ts, latest_val = obs[-1]
    age_hours = max(0.0, (now - latest_ts).total_seconds() / 3600.0)
    status = _status_from_age(age_hours)

    return {
        "status": status,
        "station": _station_label(primary["series"]) or default_station,
        "value": round(latest_val, 3) if status != "unavailable" else None,
        "unit": str(primary["series"].get("unit") or "m"),
        "delta_3h": _compute_delta_3h(obs) if status != "unavailable" else None,
        "updated_at": latest_ts.isoformat() if status != "unavailable" else None,
        "rain_3h_mm": rain_3h_mm,
        "rain_status": rain_status,
        "rain_updated_at": rain_updated_at,
    }
