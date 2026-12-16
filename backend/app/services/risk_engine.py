from __future__ import annotations

from typing import Any

REPORT_HAZARD_WEIGHTS: dict[str, float] = {
    "vado_cortado": 50.0,
    "corriente_fuerte": 35.0,
    "agua_turbia": 25.0,
    "guardavidas": 0.0,
    "tranquilo": 0.0,
}

NO_DATA_HEADLINE = "Sin datos en vivo de lluvia ni sensores: no asumir cauce seguro."


def _piecewise_linear(val: float, points: list[tuple[float, float]]) -> float:
    if val <= points[0][0]:
        return points[0][1]
    for i in range(1, len(points)):
        x0, y0 = points[i - 1]
        x1, y1 = points[i]
        if val <= x1:
            return y0 + (val - x0) / (x1 - x0) * (y1 - y0)
    return points[-1][1]


def _score_rain(
    rain_3h: float | None,
    rain_12h: float | None,
    forecast_3h: float | None,
    ina_rain_3h: float | None,
) -> int:
    r3 = max(rain_3h or 0.0, ina_rain_3h or 0.0)
    r12 = rain_12h or 0.0
    f3 = forecast_3h or 0.0

    s3 = _piecewise_linear(r3, [(0.0, 0.0), (15.0, 60.0), (35.0, 100.0)])
    s12 = _piecewise_linear(r12, [(0.0, 0.0), (30.0, 60.0), (60.0, 100.0)])
    sf3 = _piecewise_linear(f3, [(0.0, 0.0), (10.0, 35.0), (25.0, 70.0)])
    return int(round(min(100.0, max(s3, s12, sf3))))


def _score_sensor(ina_status: str, ina_delta_3h: float | None) -> int:
    if ina_status != "live" or ina_delta_3h is None or ina_delta_3h < 0.08:
        return 0
    return int(round(_piecewise_linear(ina_delta_3h, [(0.08, 25.0), (0.20, 55.0), (0.50, 100.0)])))


def _score_glofas(ratio: float | None) -> int:
    if ratio is None or ratio <= 1.2:
        return 0
    return int(round(_piecewise_linear(ratio, [(1.2, 0.0), (2.0, 50.0), (3.0, 100.0)])))


def _score_reports(active_reports: list[Any]) -> int:
    total = 0.0
    for rep in active_reports:
        if isinstance(rep, dict):
            rtype = rep.get("report_type", "")
            confs = int(rep.get("confirmations") or 1)
        else:
            rtype = getattr(rep, "report_type", "")
            confs = int(getattr(rep, "confirmations", 1) or 1)
        base = REPORT_HAZARD_WEIGHTS.get(rtype, 0.0)
        if base > 0:
            total += base * (1.0 + 0.25 * min(4, max(0, confs - 1)))
    return int(round(min(100.0, total)))


def _soil_multiplier(soil_moisture: float | None, rain_prev_72h_mm: float | None) -> float:
    soil_part = 0.0
    if soil_moisture is not None and soil_moisture > 0.32:
        soil_part = min(0.15, (soil_moisture - 0.32) / 0.13 * 0.15)
    rain_part = 0.0
    if rain_prev_72h_mm is not None and rain_prev_72h_mm > 40.0:
        rain_part = min(0.10, (rain_prev_72h_mm - 40.0) / 60.0 * 0.10)
    return round(min(1.25, 1.0 + soil_part + rain_part), 3)


def _slope_multiplier(avg_slope_m_per_km: float | None) -> float:
    if avg_slope_m_per_km is None or avg_slope_m_per_km <= 20.0:
        return 1.0
    return round(_piecewise_linear(avg_slope_m_per_km, [(20.0, 1.0), (40.0, 1.15)]), 3)


def _build_headline(
    risk_level: str,
    rain_3h: float | None,
    forecast_3h: float | None,
    ina_status: str,
    ina_delta_3h: float | None,
    active_reports: list[Any],
) -> str:
    if risk_level == "sin_datos":
        return NO_DATA_HEADLINE

    r3 = rain_3h or 0.0
    f3 = forecast_3h or 0.0
    hazard_reports = sum(
        1
        for rep in active_reports
        if REPORT_HAZARD_WEIGHTS.get(
            rep.get("report_type", "") if isinstance(rep, dict) else getattr(rep, "report_type", ""),
            0.0,
        )
        > 0
    )

    if risk_level == "peligro":
        if ina_status == "live" and ina_delta_3h is not None and ina_delta_3h >= 0.20:
            return f"Riesgo alto de creciente: nivel INA subió +{ina_delta_3h:.2f} m en 3h."
        if r3 >= 15.0:
            return f"Alerta por lluvia intensa en cabecera ({r3:.1f} mm en 3h); posible crecida."
        return "Riesgo alto en el río: evitar cruzar vados y permanecer lejos del cauce."

    if risk_level == "precaucion":
        if r3 >= 10.0 or f3 >= 10.0:
            return f"Precaución por lluvias en cuenca alta ({r3:.1f} mm recientes, {f3:.1f} mm previstos)."
        if hazard_reports > 0:
            return f"Precaución: {hazard_reports} reporte(s) ciudadano(s) de peligro activo."
        return "Precaución moderada: vigilar cambios de turbidez y nivel del cauce."

    return "Condiciones estables en cuenca alta; riesgo bajo de creciente."


def compute_irc(
    *,
    rain_upper_3h_mm: float | None,
    rain_upper_12h_mm: float | None,
    forecast_next_3h_mm: float | None,
    rain_prev_72h_mm: float | None,
    soil_moisture: float | None,
    ina_status: str,
    ina_delta_3h: float | None,
    glofas_ratio: float | None,
    active_reports: list[Any],
    avg_slope_m_per_km: float | None,
    length_km: float | None,
    ina_level_m: float | None = None,
    ina_rain_3h_mm: float | None = None,
    has_ina_level: bool = True,
    ina_rain_status: str | None = None,
) -> dict[str, Any]:
    rain_score = _score_rain(rain_upper_3h_mm, rain_upper_12h_mm, forecast_next_3h_mm, ina_rain_3h_mm)
    sensor_score = _score_sensor(ina_status, ina_delta_3h)
    glofas_score = _score_glofas(glofas_ratio)
    reports_score = _score_reports(active_reports)

    ina_usable = ina_status == "live" and ina_delta_3h is not None
    if ina_usable:
        weights = {"rain": 0.45, "sensor": 0.25, "glofas": 0.15, "reports": 0.15}
    else:
        weights = {"rain": 0.60, "sensor": 0.0, "glofas": 0.25, "reports": 0.15}

    if glofas_ratio is None:
        weights["rain"] = round(weights["rain"] + weights["glofas"], 4)
        weights["glofas"] = 0.0

    soil_mult = _soil_multiplier(soil_moisture, rain_prev_72h_mm)
    slope_mult = _slope_multiplier(avg_slope_m_per_km)

    no_live_sources = (
        rain_upper_3h_mm is None
        and ina_status != "live"
        and ina_rain_status != "live"
        and glofas_ratio is None
    )
    if no_live_sources:
        irc_score = 0
        risk_level = "sin_datos"
    else:
        base_weighted = (
            weights["rain"] * rain_score
            + weights["sensor"] * sensor_score
            + weights["glofas"] * glofas_score
            + weights["reports"] * reports_score
        )
        irc_score = int(round(min(100.0, base_weighted * soil_mult * slope_mult)))
        if irc_score >= 60:
            risk_level = "peligro"
        elif irc_score >= 30:
            risk_level = "precaucion"
        else:
            risk_level = "bajo"

    effective_3h = max(rain_upper_3h_mm or 0.0, ina_rain_3h_mm or 0.0)
    if effective_3h >= 15.0 or (forecast_next_3h_mm or 0.0) >= 15.0:
        # shortcut: constant 10-15 km/h wave speed and 0.6x river length, upgrade to basin hydraulic routing if needed
        travel_km = (length_km if length_km and length_km > 0 else 25.0) * 0.6
        min_h = round(travel_km / 15.0, 1)
        max_h = round(travel_km / 10.0, 1)
        flood_eta = {
            "active": True,
            "min_hours": min_h,
            "max_hours": max_h,
            "message": (
                f"Onda de crecida estimada en {min_h:.1f} a {max_h:.1f} h desde cabecera "
                f"(~{travel_km:.0f} km a 10–15 km/h)."
            ),
        }
    else:
        flood_eta = {"active": False, "min_hours": None, "max_hours": None, "message": None}

    bullets: list[str] = []
    if no_live_sources:
        bullets.append(NO_DATA_HEADLINE)

    if rain_upper_3h_mm is not None or rain_upper_12h_mm is not None:
        bullets.append(
            f"Lluvia en cabecera: {rain_upper_3h_mm or 0.0:.1f} mm en 3h, "
            f"{rain_upper_12h_mm or 0.0:.1f} mm en 12h "
            f"(pronóstico próx. 3h: {forecast_next_3h_mm or 0.0:.1f} mm)."
        )
    else:
        bullets.append("Sin datos recientes de precipitación satelital (Open-Meteo no disponible).")

    if ina_status == "live" and ina_level_m is not None:
        delta_txt = f"{ina_delta_3h:+.2f} m" if ina_delta_3h is not None else "sin variación 3h"
        bullets.append(f"Sensor INA en vivo: nivel {ina_level_m:.2f} m (cambio 3h: {delta_txt}).")
    elif ina_rain_status == "live":
        bullets.append(
            f"Pluviómetro INA en vivo: {ina_rain_3h_mm or 0.0:.1f} mm acumulados en las últimas 3h."
        )
    elif ina_status == "stale":
        bullets.append("Sensor INA desactualizado (>6h); su peso se redistribuyó a lluvia y GloFAS.")
    elif has_ina_level:
        bullets.append("Sensor INA sin datos recientes; peso redistribuido a lluvia y GloFAS.")

    if glofas_ratio is not None:
        bullets.append(f"Caudal GloFAS: {glofas_ratio:.2f}x respecto al promedio histórico.")
    else:
        bullets.append("Modelo hidrológico GloFAS no disponible; peso reasignado a lluvia.")

    if soil_mult > 1.0 or slope_mult > 1.0:
        bullets.append(
            f"Factores de cuenca: suelo húmedo x{soil_mult:.2f} "
            f"(72h previas: {rain_prev_72h_mm or 0.0:.1f} mm) y pendiente x{slope_mult:.2f}."
        )

    if active_reports:
        bullets.append(f"Reportes ciudadanos vigentes: {len(active_reports)} (aporte {reports_score}/100).")

    headline = _build_headline(
        risk_level, rain_upper_3h_mm, forecast_next_3h_mm, ina_status, ina_delta_3h, active_reports
    )

    return {
        "irc_score": irc_score,
        "risk_level": risk_level,
        "headline": headline,
        "flood_eta": flood_eta,
        "breakdown": {
            "rain_score": rain_score,
            "sensor_score": sensor_score,
            "glofas_score": glofas_score,
            "reports_score": reports_score,
            "soil_multiplier": soil_mult,
            "slope_multiplier": slope_mult,
            "weights_used": weights,
            "explanation_bullets": bullets,
        },
    }
