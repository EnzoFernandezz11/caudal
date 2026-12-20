"""Unit tests for all new connectors and all 12 empirically detected edge cases."""

from __future__ import annotations

import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import pytest

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.services.risk_engine import compute_risk  # noqa: E402
from app.sources.aprhi import clean_level_series, fetch_aprhi_batch  # noqa: E402
from app.sources.goes19 import aggregate_rrqpe_frames  # noqa: E402
from app.sources.ina_cirsa import fetch_ina_cirsa_batch, parse_cirsa_ts  # noqa: E402
from app.sources.matteo import fetch_matteo_community  # noqa: E402
from app.sources.open_meteo import CBA_TZ, fetch_ensemble, fetch_weather  # noqa: E402
from app.sources.smn_cap import alerts_for_basin  # noqa: E402
from app.sources.vialidad import fetch_vialidad_cordoba, match_route_alerts  # noqa: E402


def test_aprhi_edge_cases_null_horassinregistro_buggy_caudal_and_spikes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime(2026, 12, 17, 15, 0, tzinfo=timezone.utc)
    # Edge case #4: -9999 sentinel + single-sample +5.2 m spike are stripped
    raw = [
        (now - timedelta(minutes=40), 1.15),
        (now - timedelta(minutes=30), -9999.0),
        (now - timedelta(minutes=20), 6.35),  # single-sample ultrasonic spike
        (now - timedelta(minutes=10), 1.16),
    ]
    cleaned = clean_level_series(raw)
    assert [v for _, v in cleaned] == [1.15, 1.16]


@pytest.mark.anyio
async def test_aprhi_batch_handles_null_horas_and_ignores_10m_caudal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("RIOS_APRHI_BASE_URL", "https://mock.aprhi")
    now = datetime(2026, 12, 17, 15, 0, tzinfo=timezone.utc)
    upd_ms = int((now - timedelta(minutes=10)).timestamp() * 1000)
    prev_ms = int((now - timedelta(minutes=190)).timestamp() * 1000)

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "Estaciones_ultimamedicion_Publico" in url:
            return httpx.Response(
                200,
                json={
                    "features": [
                        {
                            "attributes": {
                                "Codigo": "30391",
                                "NombreEstacion": "Puente Juncal",
                                "PropietarioEstacion": "INA-CIRSA",
                                "Nivel_m": 1.35,
                                "Caudal_ls": 18500.0,
                                "UltimaActualizacion": upd_ms,
                                "HorasSinRegistro": None,  # Edge case #1
                                "EstadoEquipo": None,
                            }
                        },
                        {
                            "attributes": {
                                "Codigo": "400",
                                "NombreEstacion": "Cañada Larga",
                                "PropietarioEstacion": "INA-CIRSA",
                                "Lluvia_mm_1hs": 10.0,
                                "Lluvia_mm_3hs": 18.5,
                                "Lluvia_mm_12hs": 22.0,
                                "Lluvia_mm_24hs": 22.0,
                                "UltimaActualizacion": upd_ms,
                                "HorasSinRegistro": None,
                            }
                        },
                    ]
                },
            )
        # Edge case #2: 10m table has buggy `caudal` == `nivel_m`; must read Caudal_ls from snapshot!
        return httpx.Response(
            200,
            json={
                "features": [
                    {"attributes": {"codigo": "30391", "nivel_m": 0.50, "caudal": 0.50, "fecha": prev_ms}},
                    {"attributes": {"codigo": "30391", "nivel_m": 1.35, "caudal": 1.35, "fecha": upd_ms}},
                ]
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        res = await fetch_aprhi_batch(client, ["30391"], ["400"], [], now_utc=now)

    assert res["status"] == "live"
    lvl = res["levels"]["30391"]
    assert lvl["status"] == "live"
    assert lvl["value_m"] == 1.35
    assert lvl["discharge_ls"] == 18500.0
    assert lvl["delta_3h"] == 0.85
    assert lvl["excess_24h"] == 0.85
    assert res["rains"]["400"]["rain_3h_mm"] == 18.5


@pytest.mark.anyio
async def test_ina_cirsa_edge_cases_local_ts_zero_coords_and_strip(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("RIOS_INA_CIRSA_WFS_URL", "https://mock.cirsa/ows")
    # Edge case #5: DD-MM-YYYY HH:MM:SS in Córdoba UTC-3 -> UTC
    parsed = parse_cirsa_ts("17-12-2026 10:30:00")
    assert parsed == datetime(2026, 12, 17, 13, 30, tzinfo=timezone.utc)
    now = datetime(2026, 12, 17, 13, 35, tzinfo=timezone.utc)

    def handler(request: httpx.Request) -> httpx.Response:
        tn = request.url.params.get("typeName", "")
        if "sgaViewEstaciones" in tn:
            return httpx.Response(
                200,
                json={
                    "features": [
                        # Edge case #6: broken duplicate 1403 at (0,0) must be dropped
                        {
                            "geometry": {"coordinates": [0.0, 0.0]},
                            "properties": {
                                "tipo": "NIVEL",
                                "codigo": 1403,
                                "nombre": "La Hoyada",
                                "activo": True,
                                "en_mantenimiento": False,
                                "data": 9.9,
                                "nivel": "PELIGRO",
                                "fecha_calculo": "17-12-2026 10:30:00",
                            },
                        },
                        {
                            "geometry": {"coordinates": [-64.5347, -31.6944]},
                            "properties": {
                                "tipo": "NIVEL",
                                "codigo": 3801,
                                "nombre": "COSAG ",
                                "activo": True,
                                "en_mantenimiento": False,
                                "data": 0.47,
                                "unidad": "m",
                                "nivel": "NORMAL",
                                "fecha_calculo": "17-12-2026 10:30:00",
                            },
                        },
                    ]
                },
            )
        if "sgaViewAlertasCuencas" in tn:
            return httpx.Response(
                200,
                json={
                    "features": [
                        {
                            "properties": {
                                "nro": 16,
                                "nombre": "Cuenca Río Anisacate",
                                "nivel": "NORMAL",
                                "hs_ventana": 6,
                                "mm_promedio": 0.0,
                                "fecha_calculo": "17-12-2026 10:30:00",
                            }
                        }
                    ]
                },
            )
        return httpx.Response(200, json={"features": []})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        res = await fetch_ina_cirsa_batch(client, now_utc=now)

    assert "1403" not in res["level_stations"]
    assert res["level_stations"]["3801"]["name"] == "COSAG"
    assert res["cuencas"][16]["nivel"] == "NORMAL"


@pytest.mark.anyio
async def test_matteo_logitud_typo_and_vialidad_csv(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("RIOS_MATTEO_URL", "https://mock.matteo/query")
    monkeypatch.setenv("RIOS_VIALIDAD_CSV_URL", "https://mock.vialidad/csv")
    now = datetime(2026, 12, 17, 15, 0, tzinfo=timezone.utc)

    def handler(request: httpx.Request) -> httpx.Response:
        if "matteo" in str(request.url):
            return httpx.Response(
                200,
                json={
                    "features": [
                        {
                            "attributes": {
                                "operador": "Escuela VCP",
                                "localidad": "Villa Carlos Paz",
                                "medicion": 34.0,
                                "granizo": "Si",
                                "fecha": int((now - timedelta(hours=3)).timestamp() * 1000),
                                "latitud": -31.45,
                                "logitud": -64.52,  # Edge case #10: real typo in API
                            }
                        }
                    ]
                },
            )
        return httpx.Response(
            200,
            text=(
                "filtro-provincia,filtro-ruta,filtro-tramo,estado,observaciones,actualizado\n"
                "Córdoba,RN 20,Altas Cumbres,PRECAUCIÓN,Niebla y agua en calzada,17/12/2026\n"
                "Córdoba,RN 9,Villa María,HABILITADA,,17/12/2026\n"
            ),
        )

    rivers = [
        {
            "slug": "san-antonio",
            "headwater": {"lat": -31.59, "lon": -64.78},
            "balneario_ref": {"lat": -31.46, "lon": -64.52},
            "checkpoints": [],
            "access_routes": ["RN 20", "RN 38"],
        }
    ]
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        m = await fetch_matteo_community(client, rivers, now_utc=now)
        v = await fetch_vialidad_cordoba(client, now_utc=now)

    assert m["by_river"]["san-antonio"]["max_rain_mm"] == 34.0
    assert m["by_river"]["san-antonio"]["hail_reported"] is True
    matched = match_route_alerts(v["alerts"], ["RN 20"])
    assert len(matched) == 1 and matched[0]["route"] == "RN 20"


@pytest.mark.anyio
async def test_open_meteo_convective_and_ensemble(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RIOS_OPEN_METEO_URL", "https://mock.om/forecast")
    monkeypatch.setenv("RIOS_OPEN_METEO_ENSEMBLE_URL", "https://mock.om/ensemble")
    now_cba = datetime(2026, 12, 17, 14, 0, tzinfo=CBA_TZ)
    start = datetime(2026, 12, 14, 14, 0)
    times = [(start + timedelta(hours=i)).strftime("%Y-%m-%dT%H:%M") for i in range(96)]

    def handler(request: httpx.Request) -> httpx.Response:
        if "ensemble" in str(request.url):
            hourly = {"time": times}
            for i in range(10):
                arr = [0.0] * 96
                if i >= 7:  # 30% of members hit 21 mm in next 3h
                    arr[73] = 7.0
                    arr[74] = 7.0
                    arr[75] = 7.0
                hourly[f"precipitation_member{i:02d}"] = arr
            return httpx.Response(200, json={"hourly": hourly})
        if "hourly" in str(request.url):
            return httpx.Response(
                200,
                json=[
                    {
                        "hourly": {
                            "time": times,
                            "precipitation": [0.0] * 96,
                            "showers": [0.0] * 96,
                            "precipitation_probability": [70.0] * 96,
                            "cape": [1600.0] * 96,
                            "convective_inhibition": [25.0] * 96,
                            "lifted_index": [-4.2] * 96,
                            "wind_gusts_10m": [55.0] * 96,
                            "soil_moisture_9_to_27cm": [0.38] * 96,
                            "soil_moisture_27_to_81cm": [0.40] * 96,
                        }
                    }
                ],
            )
        return httpx.Response(200, json=[{"current": {"temperature_2m": 28.0, "weather_code": 3}}])

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        wx = await fetch_weather(client, -31.59, -64.78, -31.46, -64.52, now_cba=now_cba)
        ens = await fetch_ensemble(client, -31.59, -64.78, now_cba=now_cba)

    assert wx["convective_environment"] is True
    assert wx["cape_max_6h"] == 1600.0
    assert ens["ensemble_p90_3h_mm"] == 21.0
    assert ens["ensemble_extreme_prob_pct"] == 30.0


def test_stuck_flat_moderado_gauge_and_goes_aggregation_and_smn_polygon() -> None:
    now = datetime(2026, 12, 17, 15, 0, tzinfo=timezone.utc)
    # Edge case #7: isolated stuck MODERADO gauge with 0mm rain must NOT escalate to peligro
    res = compute_risk(
        weather_live=True,
        rain_upper_3h_mm=0.0,
        rain_upper_12h_mm=0.0,
        forecast_next_3h_mm=0.0,
        active_reports=[],
        smn_alerts=[],
        gauges=[
            {
                "code": "1013",
                "name": "Confluencia Malambo",
                "source": "INA-CIRSA",
                "value_m": 0.85,
                "delta_1h": 0.0,
                "delta_3h": 0.0,
                "excess_24h": 0.0,
                "is_flat_12h": True,
                "official_level": "MODERADO",
                "status": "live",
                "updated_at": (now - timedelta(minutes=10)).isoformat(),
            }
        ],
        now=now,
    )
    assert res["risk_level"] == "precaucion"
    assert "nivel moderado sin lluvia" in res["headline"]
    assert "posible descalibración" not in res["headline"]
    assert "posible descalibración" in (res["headline_detail"] or "")
    assert "posible descalibración" in res["breakdown"]["triggers"][0]

    # When convective instability coexists with an uncorroborated stuck MODERADO gauge,
    # the human headline prioritizes convective instability while preserving both technical triggers.
    conv_res = compute_risk(
        weather_live=True,
        rain_upper_3h_mm=0.0,
        rain_upper_12h_mm=0.0,
        forecast_next_3h_mm=0.0,
        active_reports=[],
        smn_alerts=[],
        convective_environment=True,
        precip_prob_next_6h_max=60.0,
        gauges=[
            {
                "code": "1013",
                "name": "Confluencia Malambo",
                "source": "INA-CIRSA",
                "value_m": 0.85,
                "delta_1h": 0.0,
                "delta_3h": 0.0,
                "excess_24h": 0.0,
                "is_flat_12h": True,
                "official_level": "MODERADO",
                "status": "live",
                "updated_at": (now - timedelta(minutes=10)).isoformat(),
            }
        ],
        now=now,
    )
    assert conv_res["risk_level"] == "precaucion"
    assert conv_res["headline"].startswith("Inestabilidad atmosférica alta")
    assert conv_res["headline_detail"] is None
    assert len(conv_res["breakdown"]["triggers"]) == 2
    assert any("Inestabilidad atmosférica alta" in t for t in conv_res["breakdown"]["triggers"])
    assert any("posible descalibración" in t for t in conv_res["breakdown"]["triggers"])

    # GOES frame integration
    frames = [
        {"ts": (now - timedelta(minutes=30)).isoformat(), "rates": {"san-antonio": 18.0}},
        {"ts": (now - timedelta(minutes=20)).isoformat(), "rates": {"san-antonio": 24.0}},
        {"ts": (now - timedelta(minutes=10)).isoformat(), "rates": {"san-antonio": 18.0}},
    ]
    sat = aggregate_rrqpe_frames(frames, [{"slug": "san-antonio"}], now)
    assert sat["san-antonio"]["sat_rain_1h_mm"] == 10.0

    # SMN polygon intersection against basin_polygon
    basin_poly = {
        "type": "Polygon",
        "coordinates": [[[-64.8, -31.6], [-64.5, -31.6], [-64.5, -31.4], [-64.8, -31.4], [-64.8, -31.6]]],
    }
    alerts = [{"polygons": [[(-64.65, -31.55), (-64.60, -31.55), (-64.60, -31.50), (-64.65, -31.50)]]}]
    assert len(alerts_for_basin(alerts, [], basin_polygon=basin_poly)) == 1
