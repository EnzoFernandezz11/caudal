from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from typing import Any

import httpx

from app.sources._utils import CBA_TZ, safe_float

OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"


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


async def fetch_weather(
    client: httpx.AsyncClient,
    headwater_lat: float,
    headwater_lon: float,
    balneario_lat: float,
    balneario_lon: float,
    now_cba: datetime | None = None,
) -> dict[str, Any]:
    hw_params = {
        "latitude": headwater_lat,
        "longitude": headwater_lon,
        "hourly": "precipitation,soil_moisture_0_to_1cm",
        "past_days": 3,
        "forecast_days": 1,
        "timezone": "America/Argentina/Cordoba",
    }
    bal_params = {
        "latitude": balneario_lat,
        "longitude": balneario_lon,
        "current": "temperature_2m,weather_code",
        "timezone": "America/Argentina/Cordoba",
    }

    hw_res, bal_res = await asyncio.gather(
        client.get(OPEN_METEO_URL, params=hw_params),
        client.get(OPEN_METEO_URL, params=bal_params),
        return_exceptions=True,
    )

    result: dict[str, Any] = {
        "status": "unavailable",
        "updated_at": None,
        "rain_upper_3h_mm": None,
        "rain_upper_12h_mm": None,
        "rain_upper_24h_mm": None,
        "rain_prev_72h_mm": None,
        "forecast_next_3h_mm": None,
        "soil_moisture": None,
        "hourly_rain_upper": [],
        "balneario_temp_c": None,
        "balneario_weather_code": None,
    }

    if isinstance(hw_res, httpx.Response) and hw_res.status_code == 200:
        try:
            hourly = hw_res.json().get("hourly") or {}
            times: list[str] = hourly.get("time") or []
            precip = [safe_float(v) for v in (hourly.get("precipitation") or [])]
            soil = [safe_float(v) for v in (hourly.get("soil_moisture_0_to_1cm") or [])]
            idx = _find_current_hour_index(times, now_cba=now_cba)
            if idx >= 0 and precip:
                result["status"] = "live"
                result["updated_at"] = datetime.now(timezone.utc).isoformat()
                result["rain_upper_3h_mm"] = _sum_slice(precip, idx - 2, idx + 1)
                result["rain_upper_12h_mm"] = _sum_slice(precip, idx - 11, idx + 1)
                result["rain_upper_24h_mm"] = _sum_slice(precip, idx - 23, idx + 1)
                result["rain_prev_72h_mm"] = _sum_slice(precip, idx - 71, idx + 1)
                result["forecast_next_3h_mm"] = _sum_slice(precip, idx + 1, idx + 4)

                soil_val = None
                for i in range(min(idx, len(soil) - 1), -1, -1):
                    if soil[i] is not None:
                        soil_val = round(soil[i], 3)
                        break
                result["soil_moisture"] = soil_val

                start_chart = max(0, idx - 23)
                end_chart = min(len(times), len(precip), idx + 4)
                result["hourly_rain_upper"] = [
                    {"time": times[i], "mm": round(precip[i] or 0.0, 2)}
                    for i in range(start_chart, end_chart)
                ]
        except Exception:
            pass

    if isinstance(bal_res, httpx.Response) and bal_res.status_code == 200:
        try:
            current = bal_res.json().get("current") or {}
            result["balneario_temp_c"] = safe_float(current.get("temperature_2m"))
            code = safe_float(current.get("weather_code"))
            result["balneario_weather_code"] = int(code) if code is not None else None
        except Exception:
            pass

    return result
