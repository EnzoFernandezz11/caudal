"""APRHI Córdoba (SIHM / ArcGIS REST) batch hydrometric & rainfall connector."""

from __future__ import annotations

import asyncio
import os
import statistics
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx

from app.sources._utils import safe_float

DEFAULT_APRHI_BASE = (
    "https://services1.arcgis.com/atxllciEI8CHWvwW/arcgis/rest/services"
)
LEVEL_MIN_VALID_M = -5.0
LEVEL_MAX_VALID_M = 25.0
SPIKE_JUMP_M = 3.0
SPIKE_REVERT_TOL_M = 0.5
MAX_VALID_RAIN_MM = 500.0
MAX_VALID_DISCHARGE_LS = 5_000_000.0


def _aprhi_base() -> str:
    return (os.getenv("RIOS_APRHI_BASE_URL") or DEFAULT_APRHI_BASE).rstrip("/")


def _parse_epoch_ms(raw: Any) -> datetime | None:
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, str):
        raw_s = raw.strip()
        if not raw_s:
            return None
        try:
            dt = datetime.fromisoformat(raw_s.replace("Z", "+00:00"))
            return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)
        except ValueError:
            try:
                raw = float(raw_s)
            except ValueError:
                return None
    try:
        ms = float(raw)
    except (TypeError, ValueError):
        return None
    if ms <= 0:
        return None
    # Handle seconds vs milliseconds defensively
    sec = ms / 1000.0 if ms > 1e11 else ms
    try:
        return datetime.fromtimestamp(sec, tz=timezone.utc)
    except (OSError, OverflowError, ValueError):
        return None


def clean_level_series(
    points: list[tuple[datetime, float | None]],
) -> list[tuple[datetime, float]]:
    """Filter out sentinel values (-9999, out-of-range) and single-sample ultrasonic spikes."""
    valid: list[tuple[datetime, float]] = []
    for ts, val in sorted(points, key=lambda p: p[0]):
        if val is None or not (LEVEL_MIN_VALID_M <= val <= LEVEL_MAX_VALID_M):
            continue
        valid.append((ts, val))

    if len(valid) < 2:
        return valid

    cleaned: list[tuple[datetime, float]] = []
    for i, (ts, val) in enumerate(valid):
        if i == 0:
            # Check if first sample itself spikes vs next sample and reverts
            if (
                len(valid) >= 3
                and abs(val - valid[1][1]) > SPIKE_JUMP_M
                and abs(valid[1][1] - valid[2][1]) < SPIKE_REVERT_TOL_M
            ):
                continue
            cleaned.append((ts, val))
            continue

        prev_ts, prev_val = cleaned[-1] if cleaned else valid[i - 1]
        if (ts - prev_ts).total_seconds() <= 1800 and abs(val - prev_val) > SPIKE_JUMP_M:
            if i + 1 == len(valid) or abs(valid[i + 1][1] - prev_val) < SPIKE_REVERT_TOL_M:
                continue
        cleaned.append((ts, val))
    return cleaned


def _compute_delta_hours(
    obs: list[tuple[datetime, float]],
    latest_ts: datetime,
    latest_val: float,
    target_hours: float,
    min_age_sec: float,
    max_age_sec: float,
) -> float | None:
    if len(obs) < 2:
        return None
    target_ts = latest_ts - timedelta(hours=target_hours)
    best_val: float | None = None
    best_diff = float("inf")
    for ts, val in obs[:-1]:
        age_sec = (latest_ts - ts).total_seconds()
        if min_age_sec <= age_sec <= max_age_sec:
            diff = abs((ts - target_ts).total_seconds())
            if diff < best_diff:
                best_diff = diff
                best_val = val
    return round(latest_val - best_val, 3) if best_val is not None else None


async def _query_layer(
    client: httpx.AsyncClient,
    service_name: str,
    params: dict[str, Any],
) -> list[dict[str, Any]]:
    base = _aprhi_base()
    url = f"{base}/{service_name}/FeatureServer/0/query"
    out: list[dict[str, Any]] = []
    offset = 0
    while True:
        q = {
            **params,
            "returnGeometry": "false",
            "resultOffset": offset,
            "resultRecordCount": 1000,
            "f": "json",
        }
        resp = await client.get(url, params=q)
        if resp.status_code != 200:
            break
        data = resp.json()
        if isinstance(data, dict) and data.get("error"):
            break
        feats = data.get("features") or []
        out.extend(f.get("attributes") or {} for f in feats)
        if not data.get("exceededTransferLimit") or not feats:
            break
        offset += len(feats)
    return out


def _in_clause(field: str, codes: list[str]) -> str:
    quoted = ",".join(f"'{c}'" for c in sorted(set(codes)) if c)
    return f"{field} IN ({quoted})"


def _level_status(age_hours: float, owner: str) -> str:
    live_limit = 2.0 if "CIRSA" in owner.upper() else 0.75
    if age_hours <= live_limit:
        return "live"
    if age_hours <= 24.0:
        return "stale"
    return "unavailable"


def _rain_status(age_hours: float, owner: str) -> str:
    live_limit = 6.0 if "CIRSA" in owner.upper() else 2.0
    if age_hours <= live_limit:
        return "live"
    if age_hours <= 24.0:
        return "stale"
    return "unavailable"


def _sanitize_rain(raw: Any) -> float | None:
    val = safe_float(raw)
    if val is None or val < 0.0 or val > MAX_VALID_RAIN_MM:
        return None
    return round(val, 2)


async def fetch_aprhi_batch(
    client: httpx.AsyncClient,
    level_codes: list[str],
    rain_codes: list[str],
    reservoir_codes: list[str] | None = None,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    """Fetch current APRHI/INA-CIRSA/Bioagro snapshots + 24h 10-min river levels in 2 batch queries."""
    now = now_utc or datetime.now(timezone.utc)
    all_codes = sorted(
        {str(c).strip() for c in [*level_codes, *rain_codes, *(reservoir_codes or [])] if str(c).strip()}
    )
    empty: dict[str, Any] = {
        "status": "unavailable",
        "updated_at": None,
        "levels": {},
        "rains": {},
        "reservoirs": {},
    }
    if not all_codes:
        return empty

    lvl_only = sorted({str(c).strip() for c in level_codes if str(c).strip()})
    try:
        coros: list[Any] = [
            _query_layer(
                client,
                "Estaciones_ultimamedicion_Publico",
                {"where": _in_clause("Codigo", all_codes), "outFields": "*"},
            )
        ]
        if lvl_only:
            coros.append(
                _query_layer(
                    client,
                    "nivel10min_ultimas24hs_tab",
                    {
                        "where": _in_clause("codigo", lvl_only),
                        "outFields": "codigo,nombre_estacion,nivel_m,fecha,ultima_actualizacion",
                        "orderByFields": "fecha ASC",
                    },
                )
            )
        results = await asyncio.gather(*coros, return_exceptions=True)
    except Exception:
        return empty

    snapshot_rows = results[0] if isinstance(results[0], list) else []
    series_rows = results[1] if len(results) > 1 and isinstance(results[1], list) else []
    if not snapshot_rows and not series_rows:
        return empty

    series_by_code: dict[str, list[tuple[datetime, float | None]]] = {}
    for row in series_rows:
        code = str(row.get("codigo") or "").strip()
        if not code:
            continue
        ts = _parse_epoch_ms(row.get("fecha")) or _parse_epoch_ms(row.get("ultima_actualizacion"))
        if ts is None:
            continue
        # Only ignore buggy `caudal` column here; read `nivel_m` only.
        series_by_code.setdefault(code, []).append((ts, safe_float(row.get("nivel_m"))))

    snap_by_code: dict[str, dict[str, Any]] = {}
    for row in snapshot_rows:
        code = str(row.get("Codigo") or "").strip()
        if code:
            snap_by_code[code] = row

    levels: dict[str, dict[str, Any]] = {}
    rains: dict[str, dict[str, Any]] = {}
    reservoirs: dict[str, dict[str, Any]] = {}

    for code in lvl_only:
        snap = snap_by_code.get(code) or {}
        owner = str(snap.get("PropietarioEstacion") or "APRHI").strip()
        name = str(snap.get("NombreEstacion") or snap.get("Nombre") or code).strip()
        # Edge case #1: NEVER rely on HorasSinRegistro (null for INA-CIRSA); always use UltimaActualizacion.
        snap_ts = _parse_epoch_ms(snap.get("UltimaActualizacion"))
        snap_val = safe_float(snap.get("Nivel_m"))

        raw_series = list(series_by_code.get(code, []))
        if snap_ts is not None and snap_val is not None:
            if not raw_series or snap_ts > raw_series[-1][0]:
                raw_series.append((snap_ts, snap_val))
        cleaned = clean_level_series(raw_series)
        cleaned = [(ts, val) for ts, val in cleaned if ts <= now + timedelta(minutes=15)]

        if not cleaned:
            continue
        latest_ts, latest_val = cleaned[-1]
        # Prefer UltimaActualizacion from Estaciones_ultimamedicion_Publico if it is >= latest series ts
        updated_ts = max(latest_ts, snap_ts) if (snap_ts and snap_ts <= now + timedelta(minutes=15)) else latest_ts
        age_hours = max(0.0, (now - updated_ts).total_seconds() / 3600.0)
        status = _level_status(age_hours, owner)

        recent_45m = [v for ts, v in cleaned if (latest_ts - ts).total_seconds() <= 2700]
        smooth_val = round(statistics.median(recent_45m[-3:]), 3) if len(recent_45m) >= 2 else round(latest_val, 3)

        # Edge case #2: Caudal_ls ONLY from Estaciones_ultimamedicion_Publico.
        raw_q = safe_float(snap.get("Caudal_ls"))
        discharge_ls = (
            round(raw_q, 1)
            if raw_q is not None and 0.0 <= raw_q <= MAX_VALID_DISCHARGE_LS
            else None
        )

        # shortcut: APRHI 10-min table only serves 24h so excess_24h decays on floods >24h; upgrade to calibrated per-station thresholds when APRHI publishes them
        win_24h = [v for ts, v in cleaned if (latest_ts - ts).total_seconds() <= 86400]
        min_24h = round(min(win_24h), 3) if win_24h else None
        excess_24h = round(max(0.0, smooth_val - min_24h), 3) if min_24h is not None else None

        win_12h = [(ts, v) for ts, v in cleaned if (latest_ts - ts).total_seconds() <= 43200]
        is_flat_12h = False
        if len(win_12h) >= 6:
            span_h = (win_12h[-1][0] - win_12h[0][0]).total_seconds() / 3600.0
            vals_12h = [v for _, v in win_12h]
            if span_h >= 10.0 and (max(vals_12h) - min(vals_12h)) < 0.01:
                is_flat_12h = True

        levels[code] = {
            "code": code,
            "name": name,
            "source": "APRHI" if "CIRSA" not in owner.upper() else "INA-CIRSA (vía APRHI)",
            "owner": owner,
            "value_m": smooth_val if status != "unavailable" else None,
            "unit": "m",
            "delta_1h": _compute_delta_hours(cleaned, latest_ts, smooth_val, 1.0, 1800, 7200)
            if status != "unavailable"
            else None,
            "delta_3h": _compute_delta_hours(cleaned, latest_ts, smooth_val, 3.0, 5400, 21600)
            if status != "unavailable"
            else None,
            "delta_6h": _compute_delta_hours(cleaned, latest_ts, smooth_val, 6.0, 14400, 32400)
            if status != "unavailable"
            else None,
            "min_24h": min_24h if status != "unavailable" else None,
            "excess_24h": excess_24h if status != "unavailable" else None,
            "is_flat_12h": is_flat_12h,
            "discharge_ls": discharge_ls if status != "unavailable" else None,
            "updated_at": updated_ts.isoformat(),
            "status": status,
        }

    for code in sorted({str(c).strip() for c in rain_codes if str(c).strip()}):
        snap = snap_by_code.get(code)
        if not snap:
            continue
        owner = str(snap.get("PropietarioEstacion") or "APRHI").strip()
        name = str(snap.get("NombreEstacion") or snap.get("Nombre") or code).strip()
        upd = _parse_epoch_ms(snap.get("UltimaActualizacion"))
        if upd is None or upd > now + timedelta(minutes=15):
            continue
        age_hours = max(0.0, (now - upd).total_seconds() / 3600.0)
        status = _rain_status(age_hours, owner)
        rains[code] = {
            "code": code,
            "name": name,
            "source": "APRHI" if "CIRSA" not in owner.upper() else "INA-CIRSA (vía APRHI)",
            "owner": owner,
            "rain_1h_mm": _sanitize_rain(snap.get("Lluvia_mm_1hs")) if status != "unavailable" else None,
            "rain_3h_mm": _sanitize_rain(snap.get("Lluvia_mm_3hs")) if status != "unavailable" else None,
            "rain_6h_mm": _sanitize_rain(snap.get("Lluvia_mm_6hs")) if status != "unavailable" else None,
            "rain_12h_mm": _sanitize_rain(snap.get("Lluvia_mm_12hs")) if status != "unavailable" else None,
            "rain_24h_mm": _sanitize_rain(snap.get("Lluvia_mm_24hs")) if status != "unavailable" else None,
            "updated_at": upd.isoformat(),
            "status": status,
        }

    for code in sorted({str(c).strip() for c in (reservoir_codes or []) if str(c).strip()}):
        snap = snap_by_code.get(code)
        if not snap:
            continue
        upd = _parse_epoch_ms(snap.get("UltimaActualizacion"))
        lvl = safe_float(snap.get("Nivel_m"))
        lvl_7am = safe_float(snap.get("Nivel_m_7am"))
        if upd is None or lvl is None or not (-5.0 <= lvl <= 1200.0):
            continue
        reservoirs[code] = {
            "code": code,
            "name": str(snap.get("NombreEstacion") or code).strip(),
            "level_m": round(lvl, 2),
            "level_7am_m": round(lvl_7am, 2) if lvl_7am is not None else None,
            "updated_at": upd.isoformat(),
        }

    has_live = any(x["status"] == "live" for x in levels.values()) or any(
        x["status"] == "live" for x in rains.values()
    )
    has_any = bool(levels or rains or reservoirs)
    overall_status = "live" if has_live else ("stale" if has_any else "unavailable")
    latest_upd = max(
        [x["updated_at"] for x in [*levels.values(), *rains.values()] if x.get("updated_at")],
        default=None,
    )
    return {
        "status": overall_status,
        "updated_at": latest_upd,
        "levels": levels,
        "rains": rains,
        "reservoirs": reservoirs,
    }
