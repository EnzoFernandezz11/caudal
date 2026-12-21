from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

# Safety rules (fail-closed):
# 1. Critical signals VETO: any single trigger sets the level; signals are never averaged.
# 2. Without live rain data the engine returns "sin_datos", never a calm state.
# 3. "bajo" means "no alerts detected", never "safe".

HAZARD_REPORT_TYPES = {"vado_cortado", "corriente_fuerte", "agua_turbia"}

REPORT_TYPE_WEIGHT: dict[str, float] = {
    "vado_cortado": 1.0,
    "agua_turbia": 1.0,
    "corriente_fuerte": 0.75,
}
REPORT_TYPE_PRIORITY: dict[str, int] = {
    "vado_cortado": 3,
    "agua_turbia": 2,
    "corriente_fuerte": 1,
    "guardavidas": 0,
    "tranquilo": 0,
}
DECAY_FULL_MIN = 60.0
DECAY_LATE_FACTOR = 0.5
SAME_IP_MAX_WEIGHT = 1.25
HAZARD_CAUTION_THRESHOLD = 0.75
HAZARD_DANGER_THRESHOLD = 2.0
PHYSICAL_CORROBORATION_BONUS = 1.0

NO_DATA_HEADLINE = "Sin datos en vivo ahora: revisá el cielo y el agua antes de bajar al río."
NO_ALERT_HEADLINE = "Sin alertas activas en las sierras: mirá igual el agua antes de entrar."
LIGHT_RAIN_NO_ALERT_HEADLINE = "Lluvia leve en las sierras sin alertas activas: mirá el agua antes de entrar."

# shortcut: provisional thresholds from Oct–Dec 2026 INA records (Condorito 25 mm/4 h preceded
# Anisacate +0.6 m peaks); backtest against INA-CIRSA flood history before calling them calibrated.
RAIN_3H_CAUTION = 8.0
RAIN_3H_DANGER = 20.0
RAIN_6H_CAUTION = 10.0
RAIN_6H_DANGER = 25.0
RAIN_12H_CAUTION = 15.0
RAIN_12H_DANGER = 40.0
FORECAST_3H_CAUTION = 10.0
WRF_3H_CAUTION = 12.0
INA_RISE_CAUTION_M = 0.08
INA_RISE_DANGER_M = 0.15
APRHI_RISE_1H_DANGER_M = 0.10
APRHI_EXCESS_24H_CAUTION_M = 0.20
APRHI_EXCESS_24H_DANGER_M = 0.40
INA_MAX_AGE_H = 24.0
SOIL_SATURATED_THRESHOLD = 0.36
RAIN_72H_SATURATED_MM = 45.0
BURNED_PCT_THRESHOLD = 5.0
BURNED_HA_THRESHOLD = 500.0
GLM_FLASHES_15M_CAUTION = 15

_RANK = {"bajo": 0, "precaucion": 1, "peligro": 2}


def risk_rank(level: str) -> int:
    return _RANK.get(level, -1)


def rain_level(
    rain_3h: float | None,
    rain_12h: float | None,
    *,
    rain_6h: float | None = None,
    rain_scale: float = 1.0,
) -> str | None:
    if rain_3h is None and rain_6h is None and rain_12h is None:
        return None
    r3, r6, r12 = rain_3h or 0.0, rain_6h or 0.0, rain_12h or 0.0
    if (
        r3 >= round(RAIN_3H_CAUTION * rain_scale, 1)
        or r6 >= round(RAIN_6H_CAUTION * rain_scale, 1)
        or r12 >= round(RAIN_12H_CAUTION * rain_scale, 1)
    ):
        return "fuerte"
    if r3 >= 0.5 or r6 >= 1.0 or r12 >= 2.0:
        return "suave"
    return "sin_lluvia"


def _get(rep: Any, key: str, default: Any = None) -> Any:
    return rep.get(key, default) if isinstance(rep, dict) else getattr(rep, key, default)


def _extract_identities(rep: Any, idx: int) -> list[tuple[str, str]]:
    identities = _get(rep, "participant_identities")
    if identities:
        return [(str(ip), str(cid)) for ip, cid in identities]
    hashes = _get(rep, "reporter_hashes")
    if hashes:
        return [(str(h), str(h)) for h in hashes]
    count = int(_get(rep, "confirmations") or 1)
    return [(f"anon-{idx}-{n}", f"anon-{idx}-{n}") for n in range(count)]


def _report_decay(rep: Any, now: datetime) -> float:
    ref_iso = _get(rep, "last_confirmed_at") or _get(rep, "created_at")
    age_h = _age_hours(ref_iso, now)
    if age_h is None:
        return 1.0
    return 1.0 if (age_h * 60.0) <= DECAY_FULL_MIN else DECAY_LATE_FACTOR


def count_hazard_reporters(active_reports: list[Any]) -> int:
    """Distinct people reporting danger (creators + confirmers), so one person cannot escalate alone."""
    seen: set[str] = set()
    for i, rep in enumerate(active_reports):
        if _get(rep, "report_type", "") not in HAZARD_REPORT_TYPES:
            continue
        for _, client_id in _extract_identities(rep, i):
            seen.add(client_id)
    return len(seen)


def evaluate_hazard_reports(
    active_reports: list[Any],
    *,
    now: datetime | None = None,
    has_physical_caution: bool = False,
) -> dict[str, Any]:
    """Score active citizen hazard reports using distinct identities, IP cap, decay, and physical corroboration."""
    now = now or datetime.now(timezone.utc)
    client_weights_by_ip: dict[str, dict[str, float]] = {}
    distinct_clients: set[str] = set()
    has_fresh = False

    for i, rep in enumerate(active_reports):
        rtype = _get(rep, "report_type", "")
        if rtype not in HAZARD_REPORT_TYPES:
            continue
        base_weight = REPORT_TYPE_WEIGHT.get(rtype, 0.75)
        decay = _report_decay(rep, now)
        if decay >= 1.0:
            has_fresh = True
        contrib = base_weight * decay

        for ip_id, client_id in _extract_identities(rep, i):
            distinct_clients.add(client_id)
            per_ip = client_weights_by_ip.setdefault(ip_id, {})
            if contrib > per_ip.get(client_id, 0.0):
                per_ip[client_id] = contrib

    if not distinct_clients:
        return {
            "level": "none",
            "effective_weight": 0.0,
            "raw_weight": 0.0,
            "distinct_reporters": 0,
            "distinct_ips": 0,
            "has_fresh": False,
            "reason": None,
            "headline": None,
        }

    ip_contributions = {
        ip_id: min(SAME_IP_MAX_WEIGHT, sum(clients.values()))
        for ip_id, clients in client_weights_by_ip.items()
    }
    raw_weight = sum(ip_contributions.values())
    bonus = (
        PHYSICAL_CORROBORATION_BONUS
        if (has_physical_caution and has_fresh and raw_weight >= HAZARD_CAUTION_THRESHOLD)
        else 0.0
    )
    effective_weight = raw_weight + bonus

    distinct_reporters = len(distinct_clients)
    distinct_ips = len(ip_contributions)

    if effective_weight >= HAZARD_DANGER_THRESHOLD:
        level = "peligro"
        if bonus > 0 and distinct_reporters == 1:
            reason = "1 persona avisó peligro en el río con lluvia o alerta activa en la cuenca."
            headline = "Avisaron peligro en el río con lluvia o alerta en las sierras: alejate de la orilla."
        else:
            reason = f"{distinct_reporters} personas avisaron peligro en el río en las últimas horas."
            headline = "Varias personas avisaron peligro en el río: alejate de la orilla y evitá los vados."
    else:
        level = "precaucion"
        if distinct_reporters == 1:
            reason = "1 persona avisó peligro en el río (sin confirmar)."
            headline = "Una persona avisó atención en el río: revisá el agua antes de entrar."
        else:
            reason = f"{distinct_reporters} personas avisaron atención en el río (en observación)."
            headline = "Varias personas avisaron atención en el río: mirá el agua antes de entrar."

    return {
        "level": level,
        "effective_weight": round(effective_weight, 3),
        "raw_weight": round(raw_weight, 3),
        "distinct_reporters": distinct_reporters,
        "distinct_ips": distinct_ips,
        "has_fresh": has_fresh,
        "reason": reason,
        "headline": headline,
    }


def compute_checkpoint_alert_levels(
    checkpoints: list[dict[str, Any]],
    active_reports: list[Any],
    *,
    now: datetime | None = None,
    has_physical_caution: bool = False,
) -> dict[str, str]:
    """Compute unified per-checkpoint alert_level ('none' | 'precaucion' | 'peligro')."""
    now = now or datetime.now(timezone.utc)
    by_cp: dict[str, list[Any]] = {}
    for rep in active_reports:
        cp_id = _get(rep, "checkpoint_id")
        if cp_id:
            by_cp.setdefault(str(cp_id), []).append(rep)

    out: dict[str, str] = {}
    for cp in checkpoints:
        cp_id = str(cp.get("id") or "")
        if not cp_id:
            continue
        res = evaluate_hazard_reports(
            by_cp.get(cp_id, []),
            now=now,
            has_physical_caution=has_physical_caution,
        )
        out[cp_id] = str(res["level"])
    return out


def _age_hours(iso: str | None, now: datetime) -> float | None:
    if not iso:
        return None
    try:
        ts = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    except ValueError:
        return None
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=timezone.utc)
    return max(0.0, (now - ts).total_seconds() / 3600.0)


def compute_risk(
    *,
    weather_live: bool,
    rain_upper_3h_mm: float | None,
    rain_upper_12h_mm: float | None,
    forecast_next_3h_mm: float | None,
    active_reports: list[Any],
    smn_alerts: list[dict[str, Any]] | None = None,
    ina_status: str = "unavailable",
    ina_station: str = "",
    ina_level_m: float | None = None,
    ina_delta_3h: float | None = None,
    ina_updated_at: str | None = None,
    ina_alert_level_m: float | None = None,
    ina_danger_level_m: float | None = None,
    ina_rain_3h_mm: float | None = None,
    ina_rain_6h_mm: float | None = None,
    ina_rain_12h_mm: float | None = None,
    ina_rain_status: str | None = None,
    # --- Multi-source additions (all optional for full backward compatibility) ---
    rain_upper_6h_mm: float | None = None,
    gauges: list[dict[str, Any]] | None = None,
    has_level_sensor: bool = False,
    aprhi_rain_3h_mm: float | None = None,
    aprhi_rain_6h_mm: float | None = None,
    aprhi_rain_12h_mm: float | None = None,
    aprhi_rain_live: bool = False,
    cirsa_rain_3h_mm: float | None = None,
    cirsa_rain_6h_mm: float | None = None,
    cirsa_rain_12h_mm: float | None = None,
    cirsa_rain_live: bool = False,
    cirsa_basin_level: str | None = None,
    cirsa_basin_name: str | None = None,
    cirsa_basin_updated_at: str | None = None,
    goes_rain_3h_mm: float | None = None,
    goes_rain_6h_mm: float | None = None,
    goes_live: bool = False,
    stale_rain_3h_mm: float | None = None,
    stale_rain_6h_mm: float | None = None,
    stale_rain_12h_mm: float | None = None,
    glm_flashes_15m: int | None = None,
    lightning_jump: bool = False,
    wrf_next_3h_mm: float | None = None,
    ensemble_p90_3h_mm: float | None = None,
    ensemble_extreme_prob_pct: float | None = None,
    convective_environment: bool = False,
    precip_prob_next_6h_max: float | None = None,
    soil_moisture: float | None = None,
    rain_prev_72h_mm: float | None = None,
    burned_pct_upper: float | None = None,
    burned_ha_3y: float | None = None,
    sensitivity_profile: str | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    triggers: list[tuple[str, str, str, int, str]] = []
    extra_notes: list[str] = []

    def _add_trigger(
        level: str,
        headline: str,
        detail: str,
        *,
        low_priority: bool = False,
        phase: str = "activo",
    ) -> None:
        triggers.append((level, headline, detail, 1 if low_priority else 0, phase))

    # 1. Official SMN CAP alerts (deduplicated by level + headline)
    seen_smn: set[tuple[str, str]] = set()
    for alert in smn_alerts or []:
        is_immediate = alert.get("urgency") == "Immediate"
        level = "peligro" if is_immediate else "precaucion"
        title = str(alert.get("headline") or alert.get("event") or "Tormentas").strip()
        key = (level, title)
        if key in seen_smn:
            continue
        seen_smn.add(key)
        smn_headline = (
            "Aviso a corto plazo por tormentas en las sierras: evitá el cauce y los vados."
            if level == "peligro"
            else "Alerta oficial por tormentas en las sierras: puede cambiar rápido el nivel del río."
        )
        _add_trigger(
            level,
            smn_headline,
            f"Alerta oficial SMN sobre la cuenca: {title}.",
            phase="activo" if is_immediate else "preventivo",
        )

    # 2. Basin antecedent sensitivity (burned area + saturated soil + fast slope)
    soil_saturated = (
        (soil_moisture is not None and soil_moisture >= SOIL_SATURATED_THRESHOLD)
        or (rain_prev_72h_mm is not None and rain_prev_72h_mm >= RAIN_72H_SATURATED_MM)
    )
    basin_burned = (
        (burned_pct_upper is not None and burned_pct_upper >= BURNED_PCT_THRESHOLD)
        or (burned_ha_3y is not None and burned_ha_3y >= BURNED_HA_THRESHOLD)
    )
    if basin_burned:
        rain_scale = 0.70
        extra_notes.append(
            f"Cuenca con superficie quemada reciente ({burned_ha_3y or 0:.0f} ha): umbrales de lluvia más sensibles por mayor escorrentía."
        )
    elif soil_saturated or sensitivity_profile == "fast":
        rain_scale = 0.80
        if soil_saturated:
            extra_notes.append(
                "Suelo húmedo o lluvias previas en la cuenca: el agua escurre más rápido ante nuevas lluvias."
            )
    else:
        rain_scale = 1.0

    # 3. Observed upper-basin rainfall across ALL live sources (worst live reading wins)
    gauge_live = ina_rain_status == "live" and (
        ina_rain_3h_mm is not None or ina_rain_6h_mm is not None or ina_rain_12h_mm is not None
    )
    rain_3h_candidates = [
        rain_upper_3h_mm if weather_live else None,
        ina_rain_3h_mm if gauge_live else None,
        aprhi_rain_3h_mm if aprhi_rain_live else None,
        cirsa_rain_3h_mm if cirsa_rain_live else None,
        goes_rain_3h_mm if goes_live else None,
    ]
    valid_3h = [float(v) for v in rain_3h_candidates if v is not None]
    has_live_rain = bool(valid_3h)
    obs_3h_pool = valid_3h + ([float(stale_rain_3h_mm)] if stale_rain_3h_mm is not None else [])
    observed_3h = max(obs_3h_pool) if obs_3h_pool else 0.0

    rain_6h_candidates = [
        rain_upper_6h_mm if weather_live else None,
        ina_rain_6h_mm if gauge_live else None,
        aprhi_rain_6h_mm if aprhi_rain_live else None,
        cirsa_rain_6h_mm if cirsa_rain_live else None,
        goes_rain_6h_mm if goes_live else None,
        stale_rain_6h_mm,
    ]
    valid_6h = [float(v) for v in rain_6h_candidates if v is not None]
    observed_6h = max(valid_6h) if valid_6h else None

    rain_12h_candidates = [
        rain_upper_12h_mm if weather_live else None,
        ina_rain_12h_mm if gauge_live else None,
        aprhi_rain_12h_mm if aprhi_rain_live else None,
        cirsa_rain_12h_mm if cirsa_rain_live else None,
        stale_rain_12h_mm,
    ]
    valid_12h = [float(v) for v in rain_12h_candidates if v is not None]
    observed_12h = max(valid_12h) if valid_12h else None

    r3_caution = round(RAIN_3H_CAUTION * rain_scale, 1)
    r3_danger = round(RAIN_3H_DANGER * rain_scale, 1)
    r6_caution = round(RAIN_6H_CAUTION * rain_scale, 1)
    r6_danger = round(RAIN_6H_DANGER * rain_scale, 1)
    r12_caution = round(RAIN_12H_CAUTION * rain_scale, 1)
    r12_danger = round(RAIN_12H_DANGER * rain_scale, 1)

    if observed_3h >= r3_danger:
        _add_trigger(
            "peligro",
            "Lluvia intensa en las sierras altas: puede bajar una crecida, salí de la orilla.",
            f"Lluvia intensa en la cuenca alta: {observed_3h:.1f} mm en ~3 h.",
        )
    elif observed_3h >= r3_caution:
        _add_trigger(
            "precaucion",
            "Está lloviendo fuerte en las sierras altas: mantenete atento al nivel del agua.",
            f"Lluvia fuerte en la cuenca alta: {observed_3h:.1f} mm en ~3 h.",
        )

    # Post-storm 6h window covers flood-wave transit after 3h rain stops
    if observed_6h is not None:
        if observed_6h >= r6_danger and observed_3h < r3_danger:
            _add_trigger(
                "peligro",
                "Lluvia intensa reciente en las sierras: la crecida puede estar bajando, no entres al cauce.",
                f"Lluvia intensa reciente en cuenca alta: {observed_6h:.1f} mm en las últimas 6 h (onda en tránsito).",
            )
        elif observed_6h >= r6_caution and observed_3h < r3_caution:
            _add_trigger(
                "precaucion",
                "Llovió fuerte hace pocas horas en las sierras: puede seguir bajando agua al río.",
                f"Lluvia reciente en cuenca alta: {observed_6h:.1f} mm en las últimas 6 h.",
            )

    if observed_12h is not None:
        if observed_12h >= r12_danger:
            _add_trigger(
                "peligro",
                "Mucha lluvia acumulada en las sierras: alto riesgo de crecida, no bajes al cauce.",
                f"Mucha lluvia acumulada arriba: {observed_12h:.1f} mm en 12 h.",
            )
        elif observed_12h >= r12_caution:
            _add_trigger(
                "precaucion",
                "Lluvia acumulada en las sierras en las últimas horas: prestá atención a la corriente.",
                f"Lluvia acumulada arriba: {observed_12h:.1f} mm en 12 h.",
            )

    if weather_live and (forecast_next_3h_mm or 0.0) >= FORECAST_3H_CAUTION:
        _add_trigger(
            "precaucion",
            "Se esperan lluvias fuertes en las sierras en las próximas horas: atentos al río.",
            f"Se pronostican {forecast_next_3h_mm:.1f} mm en las próximas 3 h en la cuenca alta.",
            phase="preventivo",
        )

    # 4. Multi-gauge river levels (APRHI 10-min, INA-CIRSA 5-min, and legacy INA Alerta5)
    any_expired_gauge = False
    usable_gauges: list[dict[str, Any]] = []
    for g in gauges or []:
        g_status = str(g.get("status") or "unavailable")
        g_age = _age_hours(g.get("updated_at"), now)
        if g_status == "unavailable":
            continue
        if g_age is None or g_age > INA_MAX_AGE_H:
            if g_age is not None and g_age > INA_MAX_AGE_H:
                any_expired_gauge = True
            continue
        usable_gauges.append(g)

    any_usable_gauge = bool(usable_gauges)
    any_gauge_rise = any(
        (g.get("delta_1h") is not None and g["delta_1h"] >= 0.06)
        or (g.get("delta_3h") is not None and g["delta_3h"] >= INA_RISE_CAUTION_M)
        for g in usable_gauges
    )
    rain_corroborates = observed_3h >= 2.0 or (observed_6h or 0.0) >= 4.0
    alerted_active_gauges = 0

    for g in usable_gauges:
        g_name = str(g.get("name") or g.get("code") or "Estación")
        g_src = str(g.get("source") or "Sensor")
        g_val = g.get("value_m")
        g_d1 = g.get("delta_1h")
        g_d3 = g.get("delta_3h")
        g_exc = g.get("excess_24h")
        g_flat = bool(g.get("is_flat_12h"))
        g_off = str(g.get("official_level") or "").upper()

        has_rise = (g_d1 is not None and g_d1 >= 0.06) or (g_d3 is not None and g_d3 >= INA_RISE_CAUTION_M)

        if (g_d1 is not None and g_d1 >= APRHI_RISE_1H_DANGER_M) or (
            g_d3 is not None and g_d3 >= INA_RISE_DANGER_M
        ):
            delta_lbl = f"+{g_d3:.2f} m en 3 h" if g_d3 is not None and g_d3 >= INA_RISE_DANGER_M else f"+{g_d1:.2f} m en 1 h"
            _add_trigger(
                "peligro",
                "El río está creciendo rápido: alejate de la orilla y no cruces vados.",
                f"Sensor {g_src} {g_name}: el río subió {delta_lbl}.",
            )
            alerted_active_gauges += 1
        elif g_d3 is not None and g_d3 >= INA_RISE_CAUTION_M:
            _add_trigger(
                "precaucion",
                "El nivel del río empezó a subir: mantenete lejos de la orilla.",
                f"Sensor {g_src} {g_name}: el río empezó a subir (+{g_d3:.2f} m en 3 h).",
            )
            alerted_active_gauges += 1

        if g_exc is not None:
            if g_exc >= APRHI_EXCESS_24H_DANGER_M:
                val_txt = f" ({g_val:.2f} m)" if g_val is not None else ""
                _add_trigger(
                    "peligro",
                    "El río sigue crecido y con caudal peligroso: no entres al agua ni cruces vados.",
                    f"Sensor {g_src} {g_name}: cauce crecido +{g_exc:.2f} m sobre su base de 24 h{val_txt}.",
                )
                alerted_active_gauges += 1
            elif g_exc >= APRHI_EXCESS_24H_CAUTION_M:
                _add_trigger(
                    "precaucion",
                    "El río trae más agua de lo habitual: extremá cuidados en la orilla.",
                    f"Sensor {g_src} {g_name}: nivel elevado (+{g_exc:.2f} m sobre base de 24 h).",
                )
                alerted_active_gauges += 1

        if g_off in ("PELIGRO", "ROJO"):
            _add_trigger(
                "peligro",
                "Nivel de crecida peligroso en el río: salí del cauce y no cruces vados.",
                f"INA-CIRSA {g_name}: umbral oficial en PELIGRO.",
            )
            alerted_active_gauges += 1
        elif g_off in ("MODERADO", "NARANJA"):
            # Edge case #7: isolated MODERADO gauge with 0mm rain & no rise must be corroborated before escalating to peligro
            corroborated = rain_corroborates or has_rise or any_gauge_rise
            if corroborated:
                _add_trigger(
                    "peligro",
                    "Crecida en curso en el río: alejate de la orilla y evitá los vados.",
                    f"INA-CIRSA {g_name}: nivel oficial MODERADO en crecida.",
                )
                alerted_active_gauges += 1
            else:
                reason_suffix = "sin variación en 12 h" if g_flat else "sin lluvia ni subida en la cuenca"
                _add_trigger(
                    "precaucion",
                    "Un medidor marca nivel moderado sin lluvia en las sierras: mirá el agua antes de entrar.",
                    f"Sensor {g_name} marca nivel moderado {reason_suffix} (posible descalibración).",
                    low_priority=True,
                    phase="preventivo",
                )
        elif g_off in ("PRECAUCION", "ATENCION", "AMARILLO"):
            _add_trigger(
                "precaucion",
                "Nivel de precaución en el río: mantenete atento a cambios en la corriente.",
                f"INA-CIRSA {g_name}: nivel oficial en {g_off.title()}.",
            )
            alerted_active_gauges += 1

    # Legacy single INA Alerta5 sensor support (when not superseded or when caller passes ina_* directly)
    ina_age = _age_hours(ina_updated_at, now)
    ina_usable = ina_status != "unavailable" and ina_age is not None and ina_age <= INA_MAX_AGE_H
    if ina_usable and ina_level_m is not None:
        if ina_danger_level_m is not None and ina_level_m >= ina_danger_level_m:
            _add_trigger(
                "peligro",
                "El río sigue crecido y con caudal peligroso: no entres al agua ni cruces vados.",
                f"Sensor INA {ina_station}: río crecido ({ina_level_m:.2f} m, umbral {ina_danger_level_m:.2f} m).",
            )
        elif ina_alert_level_m is not None and ina_level_m >= ina_alert_level_m:
            _add_trigger(
                "precaucion",
                "El río trae más agua de lo habitual: extremá cuidados en la orilla.",
                f"Sensor INA {ina_station}: nivel alto ({ina_level_m:.2f} m).",
            )
    if ina_usable and ina_delta_3h is not None:
        if ina_delta_3h >= INA_RISE_DANGER_M:
            _add_trigger(
                "peligro",
                "El río está creciendo rápido: alejate de la orilla y no cruces vados.",
                f"Sensor INA {ina_station}: el río subió +{ina_delta_3h:.2f} m desde la lectura anterior.",
            )
        elif ina_delta_3h >= INA_RISE_CAUTION_M:
            _add_trigger(
                "precaucion",
                "El nivel del río empezó a subir: mantenete lejos de la orilla.",
                f"Sensor INA {ina_station}: el río empezó a subir (+{ina_delta_3h:.2f} m).",
            )

    # 5. Official INA-CIRSA basin threat level
    cirsa_age = _age_hours(cirsa_basin_updated_at, now)
    if cirsa_basin_level and (cirsa_age is None or cirsa_age <= INA_MAX_AGE_H):
        lvl_up = cirsa_basin_level.upper()
        b_label = cirsa_basin_name or "cuenca"
        if lvl_up in ("PELIGRO", "ROJO"):
            _add_trigger(
                "peligro",
                "Alerta oficial por crecida en el río: no te acerques al cauce ni cruces vados.",
                f"Alerta oficial INA-CIRSA en {b_label}: nivel PELIGRO.",
            )
        elif lvl_up in ("MODERADO", "NARANJA"):
            if rain_corroborates or any_gauge_rise or alerted_active_gauges >= 1:
                _add_trigger(
                    "peligro",
                    "Alerta oficial por caudal elevado en el río: evitá la orilla y los vados.",
                    f"Alerta oficial INA-CIRSA en {b_label}: nivel MODERADO.",
                )
            else:
                _add_trigger(
                    "precaucion",
                    "Aviso preventivo oficial sin lluvia en las sierras: revisá el río antes de bajar.",
                    f"INA-CIRSA reporta estado MODERADO en {b_label}.",
                    phase="preventivo",
                    low_priority=True,
                )
        elif lvl_up in ("PRECAUCION", "ATENCION", "AMARILLO"):
            _add_trigger(
                "precaucion",
                "Aviso preventivo en el río: mantenete atento a posibles cambios de caudal.",
                f"INA-CIRSA reporta {lvl_up.title()} en {b_label}.",
                phase="preventivo",
            )

    # 6. Early convective & probabilistic caution signals (capped at precaucion alone)
    if wrf_next_3h_mm is not None and wrf_next_3h_mm >= WRF_3H_CAUTION:
        _add_trigger(
            "precaucion",
            "Se prevén lluvias fuertes en las sierras en las próximas horas: atentos al río.",
            f"WRF 4 km (SMN) pronostica {wrf_next_3h_mm:.1f} mm en las próximas 3 h en la cuenca alta.",
            phase="preventivo",
        )
    if (
        ensemble_p90_3h_mm is not None
        and ensemble_p90_3h_mm >= 20.0
        and (ensemble_extreme_prob_pct or 0.0) >= 20.0
    ):
        _add_trigger(
            "precaucion",
            "Posibles tormentas intensas en las sierras: puede crecer el río de golpe.",
            f"Posible tormenta intensa en las sierras ({ensemble_extreme_prob_pct:.0f}% de modelos marcan ≥ 15 mm; P90 {ensemble_p90_3h_mm:.1f} mm).",
            phase="preventivo",
        )
    if lightning_jump or (glm_flashes_15m is not None and glm_flashes_15m >= GLM_FLASHES_15M_CAUTION):
        fl_txt = f" ({glm_flashes_15m} rayos/15 min)" if glm_flashes_15m else ""
        _add_trigger(
            "precaucion",
            "Tormenta eléctrica activa en las sierras altas: puede bajar agua rápido.",
            f"Actividad eléctrica activa detectada por satélite sobre la cabecera{fl_txt}.",
        )
    if convective_environment and (precip_prob_next_6h_max or 0.0) >= 50.0:
        _add_trigger(
            "precaucion",
            "Inestabilidad atmosférica alta en las sierras: pueden formarse tormentas aisladas rápidas.",
            "Inestabilidad atmosférica alta en las sierras: pueden formarse tormentas aisladas rápidas.",
            phase="preventivo",
        )

    # 7. Citizen hazard reports (corroborated ONLY by active physical basin signals)
    has_active_physical = any(
        lvl in ("precaucion", "peligro") and ph == "activo" for lvl, _, _, _, ph in triggers
    )
    has_preventive_physical = any(
        lvl in ("precaucion", "peligro") and ph == "preventivo" for lvl, _, _, _, ph in triggers
    )
    has_physical_caution = has_active_physical
    basin_phase = (
        "activo"
        if has_active_physical
        else ("preventivo" if has_preventive_physical else "none")
    )
    rep_eval = evaluate_hazard_reports(
        active_reports,
        now=now,
        has_physical_caution=has_physical_caution,
    )
    if rep_eval["level"] in ("precaucion", "peligro") and rep_eval["reason"]:
        _add_trigger(
            rep_eval["level"],
            rep_eval["headline"] or rep_eval["reason"],
            rep_eval["reason"],
        )

    if has_live_rain:
        rl = rain_level(
            observed_3h,
            observed_12h,
            rain_6h=observed_6h,
            rain_scale=rain_scale,
        )
    elif (
        observed_3h >= r3_caution
        or (observed_6h is not None and observed_6h >= r6_caution)
        or (observed_12h is not None and observed_12h >= r12_caution)
    ):
        rl = "fuerte"
    else:
        rl = None

    if triggers:
        triggers.sort(key=lambda t: (-risk_rank(t[0]), 0 if t[4] == "activo" else 1, t[3]))
        risk_level = triggers[0][0]
        headline = triggers[0][1]
        headline_detail = triggers[0][2] if triggers[0][2] != headline else None
    elif has_live_rain:
        risk_level = "bajo"
        headline = LIGHT_RAIN_NO_ALERT_HEADLINE if rl == "suave" else NO_ALERT_HEADLINE
        headline_detail = None
    else:
        risk_level, headline = "sin_datos", NO_DATA_HEADLINE
        headline_detail = None

    if risk_level in ("bajo", "sin_datos"):
        alert_phase = "none"
    elif risk_level == "peligro" or any(ph == "activo" for _, _, _, _, ph in triggers):
        alert_phase = "activo"
    else:
        alert_phase = "preventivo"

    bullets = [detail for _, _, detail, _, _ in triggers] + extra_notes
    if not has_live_rain:
        bullets.append("Lluvia en cuenca alta sin dato en vivo: no se usa para declarar calma.")
    if not any_usable_gauge and not ina_usable:
        if any_expired_gauge:
            bullets.append("Último dato de los sensores de nivel tiene más de 24 h: no se usa.")
        elif ina_status != "unavailable":
            bullets.append("Último dato del sensor INA tiene más de 24 h: no se usa.")
        elif has_level_sensor or bool(gauges):
            bullets.append(
                "Sensores de nivel del río sin datos recientes: el estado se apoya en lluvia, satélite y avisos."
            )
    if smn_alerts is None:
        bullets.append("No pudimos consultar las alertas oficiales del SMN.")
    if risk_level in ("bajo", "sin_datos"):
        bullets.append("Una creciente serrana puede bajar sin lluvia local ni aviso previo.")

    return {
        "risk_level": risk_level,
        "alert_phase": alert_phase,
        "basin_phase": basin_phase,
        "headline": headline,
        "headline_detail": headline_detail,
        "has_physical_caution": has_physical_caution,
        "soil_saturated": soil_saturated,
        "rain_level": rl,
        "breakdown": {
            "triggers": [detail for _, _, detail, _, _ in triggers],
            "explanation_bullets": bullets,
        },
    }
