from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

import httpx

from app.sources._utils import CBA_TZ, safe_float

GLOFAS_URL = "https://flood-api.open-meteo.com/v1/flood"


async def fetch_glofas(client: httpx.AsyncClient, lat: float, lon: float) -> dict[str, Any]:
    empty: dict[str, Any] = {
        "status": "unavailable",
        "updated_at": None,
        "discharge_m3s": None,
        "mean_m3s": None,
        "ratio": None,
    }
    params = {
        "latitude": lat,
        "longitude": lon,
        "daily": "river_discharge,river_discharge_mean",
        "past_days": 3,
        "forecast_days": 1,
        "timezone": "America/Argentina/Cordoba",
    }
    try:
        resp = await client.get(GLOFAS_URL, params=params)
        if resp.status_code != 200:
            return empty
        daily = resp.json().get("daily") or {}
    except Exception:
        return empty

    dates: list[str] = daily.get("time") or []
    discharges = [safe_float(v) for v in (daily.get("river_discharge") or [])]
    means = [safe_float(v) for v in (daily.get("river_discharge_mean") or [])]
    if not dates or not discharges:
        return empty

    today_str = datetime.now(CBA_TZ).strftime("%Y-%m-%d")
    idx = -1
    for i, d in enumerate(dates):
        if d <= today_str:
            idx = i

    if idx < 0:
        return empty

    # Fall back to nearest previous day with valid discharge if today's slot is null
    discharge = None
    mean = None
    for i in range(min(idx, len(discharges) - 1), -1, -1):
        if discharges[i] is not None:
            discharge = discharges[i]
            mean = means[i] if i < len(means) else None
            break

    if discharge is None:
        return empty

    ratio = round(discharge / mean, 2) if (mean is not None and mean > 0) else None

    return {
        "status": "live",
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "discharge_m3s": round(discharge, 2),
        "mean_m3s": round(mean, 2) if mean is not None else None,
        "ratio": ratio,
    }
