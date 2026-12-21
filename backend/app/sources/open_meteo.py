from __future__ import annotations

import asyncio
import os
from datetime import datetime, timezone
from typing import Any

import httpx

from app.sources._utils import CBA_TZ, safe_float

DEFAULT_OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
DEFAULT_OPEN_METEO_ENSEMBLE_URL = "https://ensemble-api.open-meteo.com/v1/ensemble"
WINDOW_KEYS = (
    "rain_upper_3h_mm",
    "rain_upper_6h_mm",
    "rain_upper_12h_mm",
    "rain_upper_24h_mm",
    "rain_prev_72h_mm",
    "forecast_next_3h_mm",
    "forecast_next_24h_mm",
)


def _open_meteo_url() -> str:
    return (os.getenv("RIOS_OPEN_METEO_URL") or DEFAULT_OPEN_METEO_URL).strip()


def _open_meteo_ensemble_url() -> str:
    return (os.getenv("RIOS_OPEN_METEO_ENSEMBLE_URL") or DEFAULT_OPEN_METEO_ENSEMBLE_URL).strip()


def _find_current_hour_index(times: list[str], now_cba: datetime | None = None) -> int:
    if not times:
        return -1
    now_naive = (now_cba or datetime.now(CBA_TZ)).replace(tzinfo=None, minute=0, second=0, microsecond=0)
    best_idx = -1
    for i, raw in enumerate(times):
        try:
            ts = datetime.fromisoformat(raw).replace(tzinfo=None)
        except ValueError:
            continue
        if ts <= now_naive:
            best_idx = i
        else:
            break
    return best_idx


def _sum_slice(values: list[float | None], start: int, end: int) -> float | None:
    s = max(0, start)
    e = min(len(values), end)
    valid = [v for v in values[s:e] if v is not None]
    return round(sum(valid), 2) if valid else None


def _normalize_weather_code(
    code: int | None,
    precip_mm: float | None,
    cloud_pct: float | None,
) -> int | None:
    if code is None:
        return None
    if code in (51, 53, 55) and precip_mm is not None and precip_mm < 0.1:
        return 3 if (cloud_pct is not None and cloud_pct >= 70.0) else 2
    return code


def _parse_current_weather(payload: Any) -> tuple[float | None, int | None]:
    if not isinstance(payload, dict):
        return None, None
    current = payload.get("current") or {}
    temp_c = safe_float(current.get("temperature_2m"))
    raw_code = safe_float(current.get("weather_code"))
    precip_mm = safe_float(current.get("precipitation"))
    cloud_pct = safe_float(current.get("cloud_cover"))
    code = _normalize_weather_code(
        int(raw_code) if raw_code is not None else None,
        precip_mm,
        cloud_pct,
    )
    return temp_c, code


def _max_slice(values: list[float | None], start: int, end: int) -> float | None:
    s = max(0, start)
    e = min(len(values), end)
    valid = [v for v in values[s:e] if v is not None]
    return round(max(valid), 2) if valid else None


def _min_slice(values: list[float | None], start: int, end: int) -> float | None:
    s = max(0, start)
    e = min(len(values), end)
    valid = [v for v in values[s:e] if v is not None]
    return round(min(valid), 2) if valid else None


def _window_sums(entry: Any, now_cba: datetime | None) -> dict[str, Any] | None:
    hourly = (entry or {}).get("hourly") or {} if isinstance(entry, dict) else {}
    times: list[str] = hourly.get("time") or []
    precip = [safe_float(v) for v in (hourly.get("precipitation") or [])]
    idx = _find_current_hour_index(times, now_cba=now_cba)
    if idx < 0 or not precip:
        return None
    soil = []
    for key in ("soil_moisture_9_to_27cm", "soil_moisture_3_to_9cm", "soil_moisture_0_to_1cm"):
        raw_soil = hourly.get(key)
        if raw_soil:
            soil = [safe_float(v) for v in raw_soil]
            break
    soil_val = None
    for i in range(min(idx, len(soil) - 1), -1, -1):
        if soil[i] is not None:
            soil_val = round(soil[i], 3)
            break
    deep_soil = [safe_float(v) for v in (hourly.get("soil_moisture_27_to_81cm") or [])]
    soil_deep_val = None
    for i in range(min(idx, len(deep_soil) - 1), -1, -1):
        if deep_soil[i] is not None:
            soil_deep_val = round(deep_soil[i], 3)
            break

    showers = [safe_float(v) for v in (hourly.get("showers") or [])]
    precip_prob = [safe_float(v) for v in (hourly.get("precipitation_probability") or [])]
    cape = [safe_float(v) for v in (hourly.get("cape") or [])]
    cin = [safe_float(v) for v in (hourly.get("convective_inhibition") or [])]
    li = [safe_float(v) for v in (hourly.get("lifted_index") or [])]
    gusts = [safe_float(v) for v in (hourly.get("wind_gusts_10m") or [])]

    cape_6h = _max_slice(cape, idx, idx + 7)
    cin_6h = _min_slice(cin, idx, idx + 7)
    li_6h = _min_slice(li, idx, idx + 7)
    convective_env = bool(
        cape_6h is not None
        and cape_6h >= 1000.0
        and (cin_6h is None or cin_6h <= 75.0)
        and (li_6h is None or li_6h <= -3.0)
    )

    start_chart = max(0, idx - 23)
    end_chart = min(len(times), len(precip), idx + 4)
    return {
        "rain_upper_3h_mm": _sum_slice(precip, idx - 2, idx + 1),
        "rain_upper_6h_mm": _sum_slice(precip, idx - 5, idx + 1),
        "rain_upper_12h_mm": _sum_slice(precip, idx - 11, idx + 1),
        "rain_upper_24h_mm": _sum_slice(precip, idx - 23, idx + 1),
        "rain_prev_72h_mm": _sum_slice(precip, idx - 71, idx + 1),
        "forecast_next_3h_mm": _sum_slice(precip, idx + 1, idx + 4),
        "forecast_next_24h_mm": _sum_slice(precip, idx + 1, idx + 25),
        "showers_next_3h_mm": _sum_slice(showers, idx + 1, idx + 4) if showers else None,
        "precip_prob_next_6h_max": _max_slice(precip_prob, idx + 1, idx + 7) if precip_prob else None,
        "cape_max_6h": cape_6h,
        "cin_min_6h": cin_6h,
        "lifted_index_min_6h": li_6h,
        "wind_gusts_max_3h_kmh": _max_slice(gusts, idx, idx + 4) if gusts else None,
        "convective_environment": convective_env,
        "soil_moisture": soil_val,
        "soil_moisture_deep": soil_deep_val,
        "hourly": [
            {"time": times[i], "mm": round(precip[i] or 0.0, 2)} for i in range(start_chart, end_chart)
        ],
    }


async def _get_with_retry(
    client: httpx.AsyncClient,
    url: str,
    params: dict[str, Any],
) -> httpx.Response | Exception:
    last_exc: Exception | None = None
    for attempt in range(2):
        try:
            resp = await client.get(url, params=params)
            if resp.status_code == 200 or attempt == 1:
                return resp
        except httpx.HTTPError as exc:
            last_exc = exc
        if attempt == 0:
            await asyncio.sleep(0.15)
    return last_exc or RuntimeError("Request failed")


async def fetch_weather(
    client: httpx.AsyncClient,
    headwater_lat: float,
    headwater_lon: float,
    balneario_lat: float,
    balneario_lon: float,
    checkpoints: list[dict[str, Any]] | None = None,
    now_cba: datetime | None = None,
    upper_points: list[tuple[float, float]] | None = None,
) -> dict[str, Any]:
    """Model rain over the headwater plus extra (lat, lon) points of the upper channel; worst point wins."""
    pts = [(headwater_lat, headwater_lon)] + list(upper_points or [])
    hw_params = {
        "latitude": ",".join(str(lat) for lat, _ in pts),
        "longitude": ",".join(str(lon) for _, lon in pts),
        "hourly": (
            "precipitation,showers,precipitation_probability,"
            "cape,convective_inhibition,lifted_index,wind_gusts_10m,"
            "soil_moisture_0_to_1cm,soil_moisture_3_to_9cm,soil_moisture_9_to_27cm,soil_moisture_27_to_81cm"
        ),
        "past_days": 3,
        "forecast_days": 2,
        "timezone": "America/Argentina/Cordoba",
    }

    valid_cps = [
        cp
        for cp in (checkpoints or [])
        if isinstance(cp, dict)
        and cp.get("id")
        and cp.get("lat") is not None
        and cp.get("lon") is not None
    ]
    lats = [str(balneario_lat)] + [str(float(cp["lat"])) for cp in valid_cps]
    lons = [str(balneario_lon)] + [str(float(cp["lon"])) for cp in valid_cps]
    bal_params: dict[str, Any] = {
        "latitude": ",".join(lats),
        "longitude": ",".join(lons),
        "current": "temperature_2m,weather_code,precipitation,cloud_cover",
        "timezone": "America/Argentina/Cordoba",
    }

    om_url = _open_meteo_url()
    hw_res, bal_res = await asyncio.gather(
        _get_with_retry(client, om_url, hw_params),
        _get_with_retry(client, om_url, bal_params),
        return_exceptions=True,
    )

    result: dict[str, Any] = {
        "status": "unavailable",
        "updated_at": None,
        **{k: None for k in WINDOW_KEYS},
        "showers_next_3h_mm": None,
        "precip_prob_next_6h_max": None,
        "cape_max_6h": None,
        "cin_min_6h": None,
        "lifted_index_min_6h": None,
        "wind_gusts_max_3h_kmh": None,
        "convective_environment": False,
        "soil_moisture": None,
        "soil_moisture_deep": None,
        "hourly_rain_upper": [],
        "balneario_temp_c": None,
        "balneario_weather_code": None,
        "checkpoints_weather": {},
    }

    if isinstance(hw_res, httpx.Response) and hw_res.status_code == 200:
        try:
            payload = hw_res.json()
            entries = payload if isinstance(payload, list) else [payload]
            sums = [s for s in (_window_sums(e, now_cba) for e in entries) if s is not None]
            if sums:
                result["status"] = "live"
                now_ref = (
                    now_cba.astimezone(timezone.utc)
                    if now_cba is not None
                    else datetime.now(timezone.utc)
                )
                result["updated_at"] = now_ref.isoformat()
                for key in WINDOW_KEYS:
                    vals = [s[key] for s in sums if s[key] is not None]
                    result[key] = max(vals) if vals else None
                for key in (
                    "showers_next_3h_mm",
                    "precip_prob_next_6h_max",
                    "cape_max_6h",
                    "wind_gusts_max_3h_kmh",
                ):
                    vals = [s[key] for s in sums if s.get(key) is not None]
                    result[key] = max(vals) if vals else None
                for key in ("cin_min_6h", "lifted_index_min_6h"):
                    vals = [s[key] for s in sums if s.get(key) is not None]
                    result[key] = min(vals) if vals else None
                result["convective_environment"] = any(bool(s.get("convective_environment")) for s in sums)
                result["soil_moisture"] = next(
                    (s["soil_moisture"] for s in sums if s["soil_moisture"] is not None),
                    None,
                )
                result["soil_moisture_deep"] = next(
                    (s["soil_moisture_deep"] for s in sums if s.get("soil_moisture_deep") is not None),
                    None,
                )
                max_by_time: dict[str, float] = {}
                ordered_times: list[str] = []
                for s in sums:
                    for slot in s["hourly"]:
                        t = slot["time"]
                        if t not in max_by_time:
                            ordered_times.append(t)
                            max_by_time[t] = slot["mm"]
                        elif slot["mm"] > max_by_time[t]:
                            max_by_time[t] = slot["mm"]
                result["hourly_rain_upper"] = [
                    {"time": t, "mm": max_by_time[t]} for t in ordered_times
                ]
        except Exception:
            pass

    if isinstance(bal_res, httpx.Response) and bal_res.status_code == 200:
        try:
            payload = bal_res.json()
            entries = payload if isinstance(payload, list) else [payload]
            if entries:
                bal_temp, bal_code = _parse_current_weather(entries[0])
                result["balneario_temp_c"] = bal_temp
                result["balneario_weather_code"] = bal_code
                cp_weather: dict[str, dict[str, Any]] = {}
                for cp, entry in zip(valid_cps, entries[1:]):
                    cp_temp, cp_code = _parse_current_weather(entry)
                    if cp_temp is not None or cp_code is not None:
                        cp_weather[str(cp["id"])] = {
                            "temp_c": cp_temp,
                            "weather_code": cp_code,
                        }
                result["checkpoints_weather"] = cp_weather
        except Exception:
            pass

    return result


async def fetch_ensemble(
    client: httpx.AsyncClient,
    headwater_lat: float,
    headwater_lon: float,
    now_cba: datetime | None = None,
) -> dict[str, Any]:
    """Fetch Open-Meteo ensemble (ICON 40m + ECMWF IFS 51m) to capture tail convective rain risk (P90)."""
    empty: dict[str, Any] = {
        "status": "unavailable",
        "ensemble_p90_3h_mm": None,
        "ensemble_p90_12h_mm": None,
        "ensemble_extreme_prob_pct": None,
        "members_count": 0,
    }
    params = {
        "latitude": str(headwater_lat),
        "longitude": str(headwater_lon),
        "models": "icon_global,ecmwf_ifs025",
        "hourly": "precipitation",
        "forecast_days": 1,
        "timezone": "America/Argentina/Cordoba",
    }
    res = await _get_with_retry(client, _open_meteo_ensemble_url(), params)
    if not isinstance(res, httpx.Response) or res.status_code != 200:
        return empty

    try:
        payload = res.json()
    except Exception:
        return empty

    entries = payload if isinstance(payload, list) else [payload]
    totals_3h: list[float] = []
    totals_12h: list[float] = []

    for entry in entries:
        if not isinstance(entry, dict):
            continue
        hourly = entry.get("hourly") or {}
        times = hourly.get("time") or []
        idx = _find_current_hour_index(times, now_cba=now_cba)
        if idx < 0:
            continue
        for key, arr in hourly.items():
            if not key.startswith("precipitation") or not isinstance(arr, list):
                continue
            vals = [safe_float(v) for v in arr]
            s3 = _sum_slice(vals, idx + 1, idx + 4)
            s12 = _sum_slice(vals, idx + 1, idx + 13)
            if s3 is not None:
                totals_3h.append(s3)
            if s12 is not None:
                totals_12h.append(s12)

    if not totals_3h:
        return empty

    sorted_3h = sorted(totals_3h)
    sorted_12h = sorted(totals_12h) if totals_12h else []
    p90_idx_3h = min(len(sorted_3h) - 1, max(0, int(0.9 * (len(sorted_3h) - 1))))
    p90_3h = round(sorted_3h[p90_idx_3h], 2)
    p90_12h = (
        round(sorted_12h[min(len(sorted_12h) - 1, max(0, int(0.9 * (len(sorted_12h) - 1))))], 2)
        if sorted_12h
        else None
    )
    n_members = max(len(totals_3h), len(totals_12h))
    extreme_hits = sum(
        1
        for i in range(n_members)
        if (i < len(totals_3h) and totals_3h[i] >= 15.0)
        or (i < len(totals_12h) and totals_12h[i] >= 30.0)
    )
    return {
        "status": "live",
        "ensemble_p90_3h_mm": p90_3h,
        "ensemble_p90_12h_mm": p90_12h,
        "ensemble_extreme_prob_pct": round((extreme_hits / n_members) * 100.0, 1),
        "members_count": n_members,
    }
