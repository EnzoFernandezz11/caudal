"""Generate the 5 deterministic historical replay scenario JSON files under tests/fixtures/scenarios/."""

from __future__ import annotations

import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
SCENARIOS_DIR = ROOT / "tests" / "fixtures" / "scenarios"
CATALOG_PATH = ROOT / "data" / "rivers_catalog.json"

CBA_OFFSET = timedelta(hours=-3)


def _epoch_ms(dt: datetime) -> int:
    return int(dt.timestamp() * 1000)


def _cirsa_ts(dt: datetime) -> str:
    return (dt + CBA_OFFSET).strftime("%d-%m-%Y %H:%M:%S")


def _om_hourly_entry(
    now_utc: datetime,
    rain_last_3h: list[float],
    forecast_next_3h: list[float],
    *,
    soil: float = 0.22,
    cape: float = 150.0,
    cin: float = 120.0,
    li: float = 1.0,
    prob: float = 10.0,
) -> dict[str, Any]:
    now_cba = (now_utc + CBA_OFFSET).replace(minute=0, second=0, microsecond=0, tzinfo=None)
    start = now_cba - timedelta(hours=72)
    times = [(start + timedelta(hours=i)).strftime("%Y-%m-%dT%H:%M") for i in range(120)]
    precip = [0.0] * 120
    # idx = 72 is current hour
    for offset, mm in enumerate(rain_last_3h):
        # rain_last_3h[0] = idx-2, [1] = idx-1, [2] = idx
        precip[70 + offset] = mm
    for offset, mm in enumerate(forecast_next_3h):
        precip[73 + offset] = mm
    return {
        "hourly": {
            "time": times,
            "precipitation": precip,
            "showers": precip,
            "precipitation_probability": [prob] * 120,
            "cape": [cape] * 120,
            "convective_inhibition": [cin] * 120,
            "lifted_index": [li] * 120,
            "wind_gusts_10m": [25.0] * 120,
            "soil_moisture_0_to_1cm": [soil] * 120,
            "soil_moisture_3_to_9cm": [soil] * 120,
            "soil_moisture_9_to_27cm": [soil] * 120,
            "soil_moisture_27_to_81cm": [soil] * 120,
        }
    }


def _om_ensemble_entry(now_utc: datetime, p90_target_3h: float) -> dict[str, Any]:
    now_cba = (now_utc + CBA_OFFSET).replace(minute=0, second=0, microsecond=0, tzinfo=None)
    start = now_cba - timedelta(hours=6)
    times = [(start + timedelta(hours=i)).strftime("%Y-%m-%dT%H:%M") for i in range(30)]
    hourly: dict[str, Any] = {"time": times}
    for m in range(20):
        arr = [0.0] * 30
        if p90_target_3h >= 20.0 and m >= 14:
            # 6/20 = 30% of members hit >= 15 mm in next 3h
            val = round(p90_target_3h / 3.0, 2)
            arr[7] = val
            arr[8] = val
            arr[9] = val
        hourly[f"precipitation_member{m:02d}"] = arr
    return {"hourly": hourly}


def _aprhi_series(
    now_utc: datetime,
    code: str,
    name: str,
    values_24h: list[float],
    interval_min: int = 10,
) -> list[dict[str, Any]]:
    n = len(values_24h)
    rows: list[dict[str, Any]] = []
    for i, val in enumerate(values_24h):
        ts = now_utc - timedelta(minutes=(n - 1 - i) * interval_min)
        rows.append(
            {
                "OBJECTID": i + 1,
                "codigo": code,
                "nombre_estacion": name,
                "nivel_m": val,
                "fecha": _epoch_ms(ts),
                "ultima_actualizacion": _epoch_ms(ts),
                "caudal": val,  # Intentionally mirrors buggy APRHI view
            }
        )
    return rows


def _make_base_aprhi_snap(
    now_utc: datetime,
    levels: dict[str, tuple[str, str, float, float | None]],
    rains: dict[str, tuple[str, str, float, float]],
    reservoirs: dict[str, tuple[str, float]],
) -> list[dict[str, Any]]:
    feats: list[dict[str, Any]] = []
    upd = _epoch_ms(now_utc - timedelta(minutes=10))
    for code, (owner, name, lvl, q) in levels.items():
        feats.append(
            {
                "attributes": {
                    "Codigo": code,
                    "NombreEstacion": name,
                    "PropietarioEstacion": owner,
                    "Nivel_m": lvl,
                    "Nivel_m_7am": lvl,
                    "Caudal_ls": q,
                    "UltimaActualizacion": upd,
                    "HorasSinRegistro": None if "CIRSA" in owner else 0,
                    "EstadoEquipo": None if "CIRSA" in owner else "OK",
                    "Estacion_Nivel": "NivelRio",
                }
            }
        )
    for code, (owner, name, r3, r12) in rains.items():
        feats.append(
            {
                "attributes": {
                    "Codigo": code,
                    "NombreEstacion": name,
                    "PropietarioEstacion": owner,
                    "Lluvia_mm_1hs": round(r3 / 2.0, 1),
                    "Lluvia_mm_3hs": r3,
                    "Lluvia_mm_6hs": r12,
                    "Lluvia_mm_12hs": r12,
                    "Lluvia_mm_24hs": r12,
                    "UltimaActualizacion": upd,
                    "HorasSinRegistro": None,
                }
            }
        )
    for code, (name, lvl) in reservoirs.items():
        feats.append(
            {
                "attributes": {
                    "Codigo": code,
                    "NombreEstacion": name,
                    "PropietarioEstacion": "APRHI",
                    "Nivel_m": lvl,
                    "Nivel_m_7am": lvl,
                    "UltimaActualizacion": upd,
                    "Estacion_Nivel": "NivelEmbalse",
                }
            }
        )
    return feats


def _smn_xml(headline: str, urgency: str, severity: str, expires: datetime, polygon_latlon: str) -> str:
    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">'
        f"<sent>{(expires - timedelta(hours=3)).isoformat()}</sent>"
        "<info>"
        "<event>Tormentas</event>"
        f"<urgency>{urgency}</urgency>"
        f"<severity>{severity}</severity>"
        f"<expires>{expires.isoformat()}</expires>"
        f"<headline>{headline}</headline>"
        "<description>Tormentas fuertes con lluvias intensas en zona serrana.</description>"
        f"<area><polygon>{polygon_latlon}</polygon></area>"
        "</info></alert>"
    )


def _baseline_step(now_utc: datetime, catalog: dict[str, Any]) -> dict[str, Any]:
    """Dry clean baseline across all 6 rivers."""
    levels = {
        "30391": ("APRHI", "Puente Juncal (San Antonio)", 0.52, 6200.0),
        "703": ("INA-CIRSA", "Confluencia El Cajón", 0.44, None),
        "1013": ("INA-CIRSA", "Confluencia Malambo", 0.35, None),
        "1801": ("INA-CIRSA", "El Cajón", 0.17, None),
        "30348": ("APRHI", "Villa Caeiro (Cosquín)", 1.16, 1320.0),
        "3903": ("INA-CIRSA", "Las Junturas Cosquín", 0.60, None),
        "2103": ("INA-CIRSA", "San José de los Ríos", 0.17, None),
        "1401": ("INA-CIRSA", "La Hoyada", 0.44, None),
        "1901": ("INA-CIRSA", "Carnerillo", 0.01, None),
        "30311": ("APRHI", "Puente de Hierro (Santa Rosa)", 1.10, 8500.0),
        "1563": ("INA-CIRSA", "Río San Miguel", 0.20, None),
        "1503": ("INA-CIRSA", "Puesto Ruiz", 0.15, None),
        "30215": ("APRHI", "Puente RP S271 (Los Reartes)", 0.29, 1350.0),
        "30219": ("APRHI", "Río del Medio", 0.35, 1100.0),
        "30389": ("APRHI", "Mina Clavero", 0.50, 850.0),
        "30213": ("APRHI", "Puente Carretero de Nono", 0.42, 1600.0),
        "30390": ("APRHI", "Río Anisacate - RP5", 1.05, None),
        "3801": ("INA-CIRSA", "COSAG", 0.47, None),
        "2803": ("INA-CIRSA", "La Suela", 0.20, None),
    }
    rains = {
        "200": ("INA-CIRSA", "Puesto Pereyra (Los Gigantes)", 0.0, 0.0),
        "400": ("INA-CIRSA", "Cañada Larga (Copina)", 0.0, 0.0),
        "1400": ("INA-CIRSA", "La Hoyada", 0.0, 0.0),
        "1570": ("INA-CIRSA", "Escuela Champaquí", 0.0, 0.0),
        "30738": ("APRHI", "Cca. Alta Los Reartes", 0.0, 0.0),
        "30708": ("DPV", "La Posta (Altas Cumbres)", 0.0, 0.0),
        "3200": ("INA-CIRSA", "PN El Condorito", 0.0, 0.0),
    }
    reservoirs = {
        "30334": ("Dique San Roque", 34.20),
        "30335": ("Dique Embalse Río III", 44.70),
        "30336": ("Dique Los Molinos", 50.65),
        "30338": ("Dique La Viña", 95.10),
    }
    aprhi_10m: list[dict[str, Any]] = []
    for code, (_, name, lvl, _) in levels.items():
        aprhi_10m.extend(_aprhi_series(now_utc - timedelta(minutes=10), code, name, [lvl] * 72, interval_min=20))

    cirsa_est = [
        {
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [-64.6367, -31.4858]},
            "properties": {
                "tipo": "NIVEL",
                "codigo": int(code),
                "nombre": name,
                "activo": True,
                "en_mantenimiento": False,
                "data": lvl,
                "unidad": "m",
                "nivel": "NORMAL",
                "fecha_calculo": _cirsa_ts(now_utc - timedelta(minutes=5)),
            },
        }
        for code, (owner, name, lvl, _) in levels.items()
        if owner == "INA-CIRSA"
    ]
    cirsa_cuencas = [
        {
            "type": "Feature",
            "geometry": None,
            "properties": {
                "nro": nro,
                "nombre": cname,
                "nombre_corto": cname,
                "nivel": "NORMAL",
                "hs_ventana": 6,
                "mm_promedio": 0.0,
                "fecha_calculo": _cirsa_ts(now_utc - timedelta(minutes=5)),
            },
        }
        for nro, cname in [
            (8, "Cuenca Río Cosquín"),
            (11, "San Antonio - Cuenca ALTA"),
            (12, "San Antonio - Cuenca MEDIA"),
            (13, "San Antonio - Cuenca BAJA"),
            (16, "Cuenca Río Anisacate"),
            (17, "Cuenca Río Los Espinillos"),
            (18, "Cuenca Río Santa Rosa"),
            (21, "Cuenca Río Los Sauces"),
        ]
    ]

    om_by_river = {
        slug: {
            "hourly": [_om_hourly_entry(now_utc, [0.0, 0.0, 0.0], [0.0, 0.0, 0.0])],
            "current": [{"current": {"temperature_2m": 25.0, "weather_code": 0, "precipitation": 0.0, "cloud_cover": 10}}],
            "ensemble": _om_ensemble_entry(now_utc, 0.0),
        }
        for slug in catalog
    }

    return {
        "now_utc": now_utc.isoformat(),
        "aprhi_snapshot": aprhi_snap_wrap(_make_base_aprhi_snap(now_utc, levels, rains, reservoirs)),
        "aprhi_10m": aprhi_10m,
        "ina_cirsa": {
            "estaciones": {"type": "FeatureCollection", "features": cirsa_est},
            "rain_3h": {"type": "FeatureCollection", "features": []},
            "rain_12h": {"type": "FeatureCollection", "features": []},
            "cuencas": {"type": "FeatureCollection", "features": cirsa_cuencas},
        },
        "open_meteo": om_by_river,
        "smn": {"rss": "<rss><channel></channel></rss>", "caps": {}},
        "ina5": {},
        "matteo": {"features": []},
        "vialidad_csv": "filtro-provincia,filtro-ruta,filtro-tramo,estado,observaciones,actualizado\nCórdoba,RN 38,Carlos Paz - Cosquín,HABILITADA,,17/12/2026\n",
        "goes19": {"status": "live", "updated_at": now_utc.isoformat(), "by_river": {s: {"sat_rate_mm_h": 0.0, "sat_rain_1h_mm": 0.0, "sat_rain_3h_mm": 0.0, "glm_flashes_15m": 0, "lightning_jump": False} for s in catalog}},
        "wrf": {"status": "live", "updated_at": now_utc.isoformat(), "by_river": {s: {"wrf_next_3h_mm": 0.0, "wrf_next_12h_mm": 0.0} for s in catalog}},
        "outages": [],
    }


def aprhi_snap_wrap(feats: list[dict[str, Any]]) -> dict[str, Any]:
    return {"features": feats}


def _set_level(
    step: dict[str, Any],
    code: str,
    val: float,
    series_vals: list[float],
    now_utc: datetime,
    *,
    q: float | None = None,
    cirsa_level: str | None = None,
) -> None:
    for f in step["aprhi_snapshot"]["features"]:
        a = f["attributes"]
        if str(a.get("Codigo")) == code:
            a["Nivel_m"] = val
            if q is not None:
                a["Caudal_ls"] = q
    step["aprhi_10m"] = [r for r in step["aprhi_10m"] if str(r["codigo"]) != code]
    name = code
    step["aprhi_10m"].extend(_aprhi_series(now_utc - timedelta(minutes=10), code, name, series_vals, interval_min=20))
    if cirsa_level is not None:
        for feat in step["ina_cirsa"]["estaciones"]["features"]:
            if str(feat["properties"]["codigo"]) == code:
                feat["properties"]["data"] = val
                feat["properties"]["nivel"] = cirsa_level


def _set_rain(step: dict[str, Any], code: str, r3: float, r12: float) -> None:
    for f in step["aprhi_snapshot"]["features"]:
        a = f["attributes"]
        if str(a.get("Codigo")) == code:
            a["Lluvia_mm_1hs"] = round(r3 / 2.0, 1)
            a["Lluvia_mm_3hs"] = r3
            a["Lluvia_mm_6hs"] = r12
            a["Lluvia_mm_12hs"] = r12
            a["Lluvia_mm_24hs"] = r12


def build_all_scenarios() -> None:
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    SCENARIOS_DIR.mkdir(parents=True, exist_ok=True)

    # ------------------------------------------------------------------
    # 1. crecida_serrana_achala_2025 (3 timesteps: t0_inicio, t1_pico, t2_bajante)
    # ------------------------------------------------------------------
    t0 = datetime(2025, 2, 15, 18, 0, tzinfo=timezone.utc)
    s1_t0 = _baseline_step(t0, catalog)
    _set_rain(s1_t0, "400", 16.0, 18.0)
    _set_rain(s1_t0, "30708", 14.5, 16.0)
    _set_rain(s1_t0, "3200", 15.0, 17.0)
    _set_level(s1_t0, "30391", 0.64, [0.52] * 62 + [0.54, 0.57, 0.60, 0.64], t0, q=12000.0)
    _set_level(s1_t0, "30389", 0.62, [0.50] * 62 + [0.52, 0.55, 0.58, 0.62], t0, q=6500.0)
    for slug in ("san-antonio", "mina-clavero", "anisacate", "los-reartes"):
        s1_t0["open_meteo"][slug]["hourly"] = [
            _om_hourly_entry(t0, [4.0, 6.0, 6.0], [5.0, 4.0, 3.0], soil=0.32, cape=1850.0, cin=20.0, li=-4.5, prob=85.0)
        ]
        s1_t0["open_meteo"][slug]["ensemble"] = _om_ensemble_entry(t0, 26.0)
        s1_t0["goes19"]["by_river"][slug] = {
            "sat_rate_mm_h": 24.0, "sat_rain_1h_mm": 12.0, "sat_rain_3h_mm": 18.0,
            "glm_flashes_15m": 32, "lightning_jump": True,
        }
        s1_t0["wrf"]["by_river"][slug] = {"wrf_next_3h_mm": 18.5, "wrf_next_12h_mm": 32.0}
    achala_poly = "-31.50,-64.95 -31.50,-64.48 -31.91,-64.48 -31.91,-64.95 -31.50,-64.95"
    s1_t0["smn"] = {
        "rss": "<rss><channel><item><link>https://mock.smn/cap/acp_achala.xml</link></item></channel></rss>",
        "caps": {
            "acp_achala.xml": _smn_xml(
                "AVISO A CORTO PLAZO: TORMENTAS FUERTES CON LLUVIAS INTENSAS",
                "Immediate",
                "Severe",
                t0 + timedelta(hours=2),
                achala_poly,
            )
        },
    }

    t1 = datetime(2025, 2, 15, 20, 30, tzinfo=timezone.utc)
    s1_t1 = _baseline_step(t1, catalog)
    _set_rain(s1_t1, "400", 34.0, 48.0)
    _set_rain(s1_t1, "30708", 29.0, 42.0)
    _set_rain(s1_t1, "3200", 31.0, 45.0)
    _set_rain(s1_t1, "1570", 19.0, 26.0)
    _set_rain(s1_t1, "1400", 11.0, 16.0)
    _set_level(s1_t1, "30391", 1.37, [0.52] * 55 + [0.65, 0.80, 1.05, 1.25, 1.37], t1, q=42500.0)
    _set_level(s1_t1, "703", 1.15, [0.44] * 55 + [0.60, 0.85, 1.05, 1.15], t1, cirsa_level="PELIGRO")
    _set_level(s1_t1, "30389", 1.12, [0.50] * 55 + [0.62, 0.78, 0.95, 1.12], t1, q=28000.0)
    _set_level(s1_t1, "30390", 1.53, [1.05] * 55 + [1.15, 1.28, 1.40, 1.53], t1)
    _set_level(s1_t1, "3801", 1.05, [0.47] * 55 + [0.65, 0.85, 1.05], t1, cirsa_level="MODERADO")
    _set_level(s1_t1, "30311", 1.35, [1.10] * 55 + [1.14, 1.20, 1.28, 1.35], t1, q=19000.0)
    _set_level(s1_t1, "30215", 0.51, [0.29] * 55 + [0.33, 0.39, 0.45, 0.51], t1, q=8200.0)
    _set_level(s1_t1, "30348", 1.41, [1.16] * 55 + [1.22, 1.30, 1.38, 1.40, 1.41], t1, q=8500.0)
    for feat in s1_t1["ina_cirsa"]["cuencas"]["features"]:
        if feat["properties"]["nro"] in (11, 12, 16, 21):
            feat["properties"]["nivel"] = "PELIGRO"
        elif feat["properties"]["nro"] in (8, 17, 18):
            feat["properties"]["nivel"] = "PRECAUCION"
    for slug in catalog:
        r3 = [10.0, 12.0, 12.0] if slug in ("san-antonio", "mina-clavero", "anisacate", "los-reartes") else [3.0, 4.0, 4.0]
        s1_t1["open_meteo"][slug]["hourly"] = [_om_hourly_entry(t1, r3, [2.0, 1.0, 0.0], soil=0.39)]
        s1_t1["goes19"]["by_river"][slug] = {
            "sat_rate_mm_h": 18.0, "sat_rain_1h_mm": 12.0, "sat_rain_3h_mm": 28.0 if slug != "cosquin" else 11.0,
            "glm_flashes_15m": 22, "lightning_jump": True,
        }
    s1_t1["matteo"] = {
        "features": [
            {
                "attributes": {
                    "operador": "Aula Ambiental VCP",
                    "localidad": "Villa Carlos Paz",
                    "medicion": 42.5,
                    "granizo": "Si",
                    "granizo_categoria": "Mediano",
                    "fecha": _epoch_ms(t1 - timedelta(minutes=30)),
                    "latitud": -31.425,
                    "logitud": -64.498,
                }
            }
        ]
    }
    s1_t1["vialidad_csv"] = (
        "filtro-provincia,filtro-ruta,filtro-tramo,estado,observaciones,actualizado\n"
        "Córdoba,RN 20,Altas Cumbres - Córdoba,PRECAUCIÓN,Agua en calzada y neblina en zona alta,15/02/2025\n"
        "Córdoba,RN 38,Bialet Massé - Cosquín,HABILITADA,,15/02/2025\n"
    )

    t2 = datetime(2025, 2, 16, 1, 0, tzinfo=timezone.utc)
    s1_t2 = _baseline_step(t2, catalog)
    # Rain has stopped, delta_3h is negative (-0.18 m), but excess_24h remains >= 0.40 m -> MUST stay peligro!
    _set_level(s1_t2, "30391", 1.04, [0.52] * 35 + [1.37] * 10 + [1.22] * 10 + [1.10, 1.07, 1.04], t2, q=24000.0)
    _set_level(s1_t2, "30389", 0.94, [0.50] * 35 + [1.15] * 10 + [1.12] * 10 + [1.02, 0.98, 0.94], t2, q=14500.0)
    _set_level(s1_t2, "30390", 1.47, [1.05] * 35 + [1.65] * 10 + [1.65] * 10 + [1.56, 1.51, 1.47], t2)

    (SCENARIOS_DIR / "crecida_serrana_achala_2025.json").write_text(
        json.dumps(
            {
                "name": "crecida_serrana_achala_2025",
                "description": "Tormenta severa en Pampa de Achala con inicio convectivo, pico de crecida en múltiples ríos y bajante aún peligrosa.",
                "default_step": "t1_pico",
                "steps": {
                    "t0_inicio": {
                        **s1_t0,
                        "expected_risk": {
                            "san-antonio": "peligro",
                            "mina-clavero": "peligro",
                            "anisacate": "peligro",
                            "los-reartes": "peligro",
                            "cosquin": "bajo",
                            "santa-rosa": "bajo",
                        },
                    },
                    "t1_pico": {
                        **s1_t1,
                        "expected_risk": {
                            "san-antonio": "peligro",
                            "mina-clavero": "peligro",
                            "anisacate": "peligro",
                            "santa-rosa": "peligro",
                            "los-reartes": "peligro",
                            "cosquin": "peligro",
                        },
                    },
                    "t2_bajante": {
                        **s1_t2,
                        "expected_risk": {
                            "san-antonio": "peligro",
                            "mina-clavero": "peligro",
                            "anisacate": "peligro",
                            "cosquin": "bajo",
                            "santa-rosa": "bajo",
                            "los-reartes": "bajo",
                        },
                    },
                },
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    # ------------------------------------------------------------------
    # 2. tormenta_localizada_quebrada (Open-Meteo misses 3mm, GOES+Champaquí+APRHI catch 22mm+)
    # ------------------------------------------------------------------
    t_loc = datetime(2025, 11, 22, 21, 0, tzinfo=timezone.utc)
    s2 = _baseline_step(t_loc, catalog)
    s2["open_meteo"]["santa-rosa"]["hourly"] = [_om_hourly_entry(t_loc, [1.0, 1.0, 1.0], [0.5, 0.0, 0.0])]
    _set_rain(s2, "1570", 24.0, 24.0)
    _set_level(s2, "30311", 1.32, [1.10] * 60 + [1.14, 1.18, 1.25, 1.32], t_loc, q=22000.0)
    s2["goes19"]["by_river"]["santa-rosa"] = {
        "sat_rate_mm_h": 26.0, "sat_rain_1h_mm": 14.0, "sat_rain_3h_mm": 22.5,
        "glm_flashes_15m": 34, "lightning_jump": True,
    }
    (SCENARIOS_DIR / "tormenta_localizada_quebrada.json").write_text(
        json.dumps(
            {
                "name": "tormenta_localizada_quebrada",
                "description": "Tormenta convectiva localizada en Champaquí que Open-Meteo (9 km) subestima en 3 mm, pero GOES-19 + pluviómetro + sensor Santa Rosa capturan.",
                "default_step": "default",
                "steps": {
                    "default": {
                        **s2,
                        "expected_risk": {
                            "santa-rosa": "peligro",
                            "san-antonio": "bajo",
                            "cosquin": "bajo",
                            "los-reartes": "bajo",
                            "mina-clavero": "bajo",
                            "anisacate": "bajo",
                        },
                    }
                },
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    # ------------------------------------------------------------------
    # 3. cuenca_quemada_lluvia_moderada (6.5 mm/3h triggers precaucion on burned los-reartes, bajo on unburned cosquin)
    # ------------------------------------------------------------------
    t_burn = datetime(2026, 10, 12, 17, 0, tzinfo=timezone.utc)
    s3 = _baseline_step(t_burn, catalog)
    for slug in ("los-reartes", "cosquin"):
        s3["open_meteo"][slug]["hourly"] = [_om_hourly_entry(t_burn, [2.0, 2.5, 2.0], [0.0, 0.0, 0.0], soil=0.25)]
    _set_rain(s3, "30738", 6.5, 8.0)
    _set_rain(s3, "1400", 6.5, 8.0)
    (SCENARIOS_DIR / "cuenca_quemada_lluvia_moderada.json").write_text(
        json.dumps(
            {
                "name": "cuenca_quemada_lluvia_moderada",
                "description": "Lluvia moderada (6.5 mm/3h): escala a precaución en Los Reartes (9.6% cuenca quemada) mientras Cosquín (sin quemar) permanece sin alertas.",
                "default_step": "default",
                "steps": {
                    "default": {
                        **s3,
                        "expected_risk": {
                            "los-reartes": "precaucion",
                            "cosquin": "bajo",
                            "san-antonio": "bajo",
                            "santa-rosa": "bajo",
                            "mina-clavero": "bajo",
                            "anisacate": "bajo",
                        },
                    }
                },
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    # ------------------------------------------------------------------
    # 4. dia_seco_con_glitches (real Dec 17 dry day + Malambo stuck MODERADO + -9999 + spike + (0,0))
    # ------------------------------------------------------------------
    t_dry = datetime(2026, 12, 17, 15, 0, tzinfo=timezone.utc)
    s4 = _baseline_step(t_dry, catalog)
    # Glitch A: 1013 Confluencia Malambo stuck flat at 0.85 m for >12h with MODERADO flag and 0 mm rain
    _set_level(s4, "1013", 0.85, [0.85] * 60, t_dry, cirsa_level="MODERADO")
    # Glitch B: 30348 Cosquin has a single-sample ultrasonic +5.2 m spike and -9999 sentinel
    _set_level(s4, "30348", 1.16, [1.16] * 50 + [-9999.0, 1.16, 6.36, 1.16, 1.16], t_dry, q=1320.0)
    # Glitch C: Broken duplicate 1403 La Hoyada at (0,0) with fake 9.5 m PELIGRO
    s4["ina_cirsa"]["estaciones"]["features"].append(
        {
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [0.0, 0.0]},
            "properties": {
                "tipo": "NIVEL",
                "codigo": 1403,
                "nombre": "La Hoyada",
                "activo": True,
                "en_mantenimiento": False,
                "data": 9.5,
                "unidad": "m",
                "nivel": "PELIGRO",
                "fecha_calculo": _cirsa_ts(t_dry - timedelta(minutes=5)),
            },
        }
    )
    # Glitch D: INA5 Bosque Alegre returns -9999
    s4["ina5"]["39167"] = [{"timestart": (t_dry - timedelta(minutes=15)).isoformat(), "valor": -9999.0}]
    (SCENARIOS_DIR / "dia_seco_con_glitches.json").write_text(
        json.dumps(
            {
                "name": "dia_seco_con_glitches",
                "description": "Día seco con glitches reales (Malambo pegado en MODERADO, spike ultrasónico +5.2 m, -9999 y duplicado 1403 en 0,0): cero falsos peligro.",
                "default_step": "default",
                "steps": {
                    "default": {
                        **s4,
                        "expected_risk": {
                            "san-antonio": "precaucion",
                            "cosquin": "bajo",
                            "santa-rosa": "bajo",
                            "los-reartes": "bajo",
                            "mina-clavero": "bajo",
                            "anisacate": "bajo",
                        },
                    }
                },
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    # ------------------------------------------------------------------
    # 5. caida_parcial_y_total (partial outage vs total outage fail-closed)
    # ------------------------------------------------------------------
    t_out = datetime(2026, 12, 17, 16, 0, tzinfo=timezone.utc)
    s5_partial = _baseline_step(t_out, catalog)
    s5_partial["outages"] = ["ina_cirsa", "goes19", "matteo", "wrf"]
    s5_total = _baseline_step(t_out, catalog)
    s5_total["outages"] = ["aprhi", "ina_cirsa", "open_meteo", "smn", "ina5", "matteo", "vialidad", "goes19", "wrf"]
    (SCENARIOS_DIR / "caida_parcial_y_total.json").write_text(
        json.dumps(
            {
                "name": "caida_parcial_y_total",
                "description": "Resiliencia: caída parcial (DDNS CIRSA/GOES caídos) sostiene servicio; caída total obliga sin_datos fail-closed.",
                "default_step": "partial_outage",
                "steps": {
                    "partial_outage": {
                        **s5_partial,
                        "expected_risk": {s: "bajo" for s in catalog},
                    },
                    "total_outage": {
                        **s5_total,
                        "expected_risk": {s: "sin_datos" for s in catalog},
                    },
                },
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    print(f"Generated 5 historical scenarios in {SCENARIOS_DIR}")


if __name__ == "__main__":
    build_all_scenarios()
    sys.exit(0)
