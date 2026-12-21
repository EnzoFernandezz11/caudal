"""Unit tests for all new connectors and all 12 empirically detected edge cases."""

from __future__ import annotations

import io
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import h5netcdf
import httpx
import numpy as np
import pytest
from shapely.geometry import Polygon

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.services.risk_engine import compute_risk  # noqa: E402
from app.sources.aprhi import clean_level_series, fetch_aprhi_batch  # noqa: E402
from app.sources.goes19 import (  # noqa: E402
    _latlon_to_abi_xy,
    aggregate_rrqpe_frames,
    fetch_goes19_nowcast,
    parse_rrqpe_nc,
)
from app.sources.ina_cirsa import fetch_ina_cirsa_batch, parse_cirsa_ts  # noqa: E402
from app.sources.matteo import fetch_matteo_community  # noqa: E402
from app.sources.open_meteo import CBA_TZ, fetch_ensemble, fetch_weather  # noqa: E402
from app.sources.smn_cap import _not_expired, alerts_for_basin, alerts_for_points  # noqa: E402
from app.sources.vialidad import _norm_route, fetch_vialidad_cordoba, match_route_alerts  # noqa: E402
from app.sources.wrf_smn import extract_wrf_pp_by_river, fetch_wrf_smn  # noqa: E402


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


def _make_wrf_nc(pp_val: float, lat_val: float = -31.55, lon_val: float = -64.75) -> bytes:
    buf = io.BytesIO()
    with h5netcdf.File(buf, "w") as ds:
        ds.dimensions = {"time": 1, "y": 2, "x": 2}
        lat_grid = np.array([[lat_val, lat_val], [lat_val + 0.01, lat_val + 0.01]], dtype=np.float32)
        lon_grid = np.array([[lon_val, lon_val + 0.01], [lon_val, lon_val + 0.01]], dtype=np.float32)
        pp_grid = np.full((1, 2, 2), pp_val, dtype=np.float32)
        ds.create_variable("lat", ("y", "x"), data=lat_grid)
        ds.create_variable("lon", ("y", "x"), data=lon_grid)
        pp_var = ds.create_variable("PP", ("time", "y", "x"), data=pp_grid)
        pp_var.attrs["_FillValue"] = np.float32(1e20)
    return buf.getvalue()


def _make_rrqpe_nc(lat_deg: float, lon_deg: float, raw_val: float, fill_val: float = -999.0) -> bytes:
    r_eq = 6378137.0
    r_pol = 6356752.3
    h_sat = 35786023.0
    H = r_eq + h_sat
    lam0 = -75.0
    xy = _latlon_to_abi_xy(lat_deg, lon_deg, r_eq, r_pol, H, lam0)
    assert xy is not None
    x_c, y_c = xy
    buf = io.BytesIO()
    with h5netcdf.File(buf, "w") as ds:
        ds.dimensions = {"y": 3, "x": 3}
        proj = ds.create_variable("goes_imager_projection", (), data=np.int32(0))
        proj.attrs["semi_major_axis"] = r_eq
        proj.attrs["semi_minor_axis"] = r_pol
        proj.attrs["perspective_point_height"] = h_sat
        proj.attrs["longitude_of_projection_origin"] = lam0
        x_var = ds.create_variable("x", ("x",), data=np.array([x_c - 0.0005, x_c, x_c + 0.0005], dtype=np.float64))
        x_var.attrs["scale_factor"] = 1.0
        x_var.attrs["add_offset"] = 0.0
        y_var = ds.create_variable("y", ("y",), data=np.array([y_c - 0.0005, y_c, y_c + 0.0005], dtype=np.float64))
        y_var.attrs["scale_factor"] = 1.0
        y_var.attrs["add_offset"] = 0.0
        rr = ds.create_variable("RRQPE", ("y", "x"), data=np.full((3, 3), raw_val, dtype=np.float32))
        rr.attrs["_FillValue"] = np.float32(fill_val)
        rr.attrs["scale_factor"] = 0.1
        rr.attrs["add_offset"] = 0.0
    return buf.getvalue()


def _make_glm_nc(flashes: list[tuple[float, float]]) -> bytes:
    buf = io.BytesIO()
    with h5netcdf.File(buf, "w") as ds:
        n = len(flashes)
        ds.dimensions = {"number_of_flashes": n}
        lats = np.array([lat for _, lat in flashes], dtype=np.float32)
        lons = np.array([lon for lon, _ in flashes], dtype=np.float32)
        ds.create_variable("flash_lat", ("number_of_flashes",), data=lats)
        ds.create_variable("flash_lon", ("number_of_flashes",), data=lons)
    return buf.getvalue()


def test_wrf_extract_omits_empty_bbox() -> None:
    nc = _make_wrf_nc(18.5, lat_val=-31.55, lon_val=-64.75)
    rivers = [
        {"slug": "inside", "headwater": {"lat": -31.55, "lon": -64.75}},
        {"slug": "outside", "headwater": {"lat": -33.50, "lon": -62.00}},
    ]
    out = extract_wrf_pp_by_river(nc, rivers)
    assert out == {"inside": 18.5}
    assert "outside" not in out


@pytest.mark.anyio
async def test_wrf_fetch_missing_f_start_handling(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RIOS_WRF_BASE_URL", "https://mock.wrf")
    monkeypatch.delenv("RIOS_WRF_MOCK_URL", raising=False)
    monkeypatch.setenv("RIOS_ENABLE_WRF", "1")

    rivers = [{"slug": "san-antonio", "headwater": {"lat": -31.55, "lon": -64.75}}]
    nc_3h = _make_wrf_nc(14.5)
    nc_6h = _make_wrf_nc(25.0)
    nc_12h = _make_wrf_nc(28.0)
    nc_15h = _make_wrf_nc(40.0)

    # Case 1: f_start > 0 (lead_now = 3) and fhr=003 is missing -> must return None (not inflate with pp0=0.0)
    listing_missing_f3 = (
        "<ListBucketResult>"
        "<Contents><Key>DATA/WRF/DET/2026/12/17/06/WRFDETAR_01H_20261217_06_006.nc</Key></Contents>"
        "<Contents><Key>DATA/WRF/DET/2026/12/17/06/WRFDETAR_01H_20261217_06_015.nc</Key></Contents>"
        "</ListBucketResult>"
    )

    def handler_missing_fstart(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "list-type=2" in url:
            return httpx.Response(200, text=listing_missing_f3)
        if url.endswith("_006.nc"):
            return httpx.Response(200, content=nc_6h)
        if url.endswith("_015.nc"):
            return httpx.Response(200, content=nc_15h)
        return httpx.Response(404)

    now_lead3 = datetime(2026, 12, 17, 9, 30, tzinfo=timezone.utc)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler_missing_fstart)) as client:
        res_missing = await fetch_wrf_smn(client, rivers, now_utc=now_lead3)

    assert res_missing["status"] == "live"
    assert res_missing["by_river"]["san-antonio"]["wrf_next_3h_mm"] is None
    assert res_missing["by_river"]["san-antonio"]["wrf_next_12h_mm"] is None

    # Case 2: f_start == 0 missing from listing -> uses 0.0 baseline and computes values correctly
    listing_missing_f0 = (
        "<ListBucketResult>"
        "<Contents><Key>DATA/WRF/DET/2026/12/17/06/WRFDETAR_01H_20261217_06_003.nc</Key></Contents>"
        "<Contents><Key>DATA/WRF/DET/2026/12/17/06/WRFDETAR_01H_20261217_06_012.nc</Key></Contents>"
        "</ListBucketResult>"
    )

    def handler_f0(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "list-type=2" in url:
            return httpx.Response(200, text=listing_missing_f0)
        if url.endswith("_003.nc"):
            return httpx.Response(200, content=nc_3h)
        if url.endswith("_012.nc"):
            return httpx.Response(200, content=nc_12h)
        return httpx.Response(404)

    now_lead0 = datetime(2026, 12, 17, 6, 30, tzinfo=timezone.utc)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler_f0)) as client:
        res_f0 = await fetch_wrf_smn(client, rivers, now_utc=now_lead0)

    assert res_f0["status"] == "live"
    assert res_f0["by_river"]["san-antonio"]["wrf_next_3h_mm"] == 14.5
    assert res_f0["by_river"]["san-antonio"]["wrf_next_12h_mm"] == 28.0


def test_goes19_parse_rrqpe_omits_empty_and_naive_ts_and_empty_1h() -> None:
    # 1. parse_rrqpe_nc omits rivers with all-_FillValue pixels or outside the grid
    nc_valid = _make_rrqpe_nc(-31.55, -64.75, raw_val=120.0)
    rivers = [
        {"slug": "inside", "headwater": {"lat": -31.55, "lon": -64.75}},
        {"slug": "outside", "headwater": {"lat": -32.20, "lon": -64.20}},
    ]
    parsed = parse_rrqpe_nc(nc_valid, rivers)
    assert parsed == {"inside": 12.0}
    assert "outside" not in parsed

    nc_fill = _make_rrqpe_nc(-31.55, -64.75, raw_val=-999.0, fill_val=-999.0)
    assert parse_rrqpe_nc(nc_fill, [{"slug": "inside", "headwater": {"lat": -31.55, "lon": -64.75}}]) == {}

    # 2. Naive timestamps in frames do not raise TypeError, and empty rates_1h yields None
    now = datetime(2026, 12, 17, 15, 0, tzinfo=timezone.utc)
    frames_only_old = [
        {"ts": "2026-12-17T13:00:00", "rates": {"san-antonio": 18.0}},  # naive, 2h ago
    ]
    sat = aggregate_rrqpe_frames(frames_only_old, [{"slug": "san-antonio"}], now)
    assert sat["san-antonio"]["sat_rain_1h_mm"] is None
    assert sat["san-antonio"]["sat_rain_3h_mm"] == 3.0
    assert sat["san-antonio"]["sat_rate_mm_h"] == 18.0


@pytest.mark.anyio
async def test_goes19_fetch_naive_prev_frames_and_proportional_glm_scaling(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("RIOS_GOES19_RAIN_BASE_URL", "https://mock.goes.rain")
    monkeypatch.setenv("RIOS_GOES19_GLM_BASE_URL", "https://mock.goes.glm")
    monkeypatch.delenv("RIOS_GOES19_MOCK_URL", raising=False)
    monkeypatch.setenv("RIOS_ENABLE_SATELLITE", "1")

    now = datetime(2026, 12, 17, 15, 0, tzinfo=timezone.utc)
    rivers = [{"slug": "san-antonio", "headwater": {"lat": -31.55, "lon": -64.75}}]
    glm_with_2_flashes = _make_glm_nc([(-64.75, -31.55), (-64.74, -31.56)])
    glm_empty = _make_glm_nc([])

    # 6 listed GLM slices, only 3 download cleanly (2 flashes across 3 slices -> round(2 * 45/3) = 30)
    glm_listing = (
        "<ListBucketResult>"
        "<Contents><Key>GLM-L2-LCFA/2026/351/15/s1.nc</Key></Contents>"
        "<Contents><Key>GLM-L2-LCFA/2026/351/15/s2.nc</Key></Contents>"
        "<Contents><Key>GLM-L2-LCFA/2026/351/15/s3.nc</Key></Contents>"
        "<Contents><Key>GLM-L2-LCFA/2026/351/15/s4.nc</Key></Contents>"
        "<Contents><Key>GLM-L2-LCFA/2026/351/15/s5.nc</Key></Contents>"
        "<Contents><Key>GLM-L2-LCFA/2026/351/15/s6.nc</Key></Contents>"
        "</ListBucketResult>"
    )

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "mock.goes.rain" in url:
            return httpx.Response(200, text="<ListBucketResult></ListBucketResult>")
        if "list-type=2" in url:
            if request.url.params.get("prefix", "").endswith("15/"):
                return httpx.Response(200, text=glm_listing)
            return httpx.Response(200, text="<ListBucketResult></ListBucketResult>")
        if url.endswith("s1.nc"):
            return httpx.Response(200, content=glm_with_2_flashes)
        if url.endswith("s2.nc") or url.endswith("s3.nc"):
            return httpx.Response(200, content=glm_empty)
        return httpx.Response(500)

    # Include a naive timestamp in prev_frames to ensure _parse_utc_ts avoids TypeError
    prev_frames = [{"key": "old.nc", "ts": "2026-12-17T13:30:00", "rates": {"san-antonio": 12.0}}]
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        res = await fetch_goes19_nowcast(client, rivers, prev_frames=prev_frames, now_utc=now)

    assert res["status"] == "live"
    info = res["by_river"]["san-antonio"]
    assert info["sat_rain_1h_mm"] is None
    assert info["sat_rain_3h_mm"] == 2.0
    assert info["glm_flashes_15m"] == 30
    assert info["lightning_jump"] is True

    # When no GLM slices parse successfully (glm_slices_ok == 0), glm_flashes_15m stays None
    def fail_glm_handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "list-type=2" in url:
            if "mock.goes.glm" in url and request.url.params.get("prefix", "").endswith("15/"):
                return httpx.Response(200, text=glm_listing)
            return httpx.Response(200, text="<ListBucketResult></ListBucketResult>")
        return httpx.Response(500)

    async with httpx.AsyncClient(transport=httpx.MockTransport(fail_glm_handler)) as client:
        res_no_glm = await fetch_goes19_nowcast(client, rivers, prev_frames=prev_frames, now_utc=now)
    assert res_no_glm["by_river"]["san-antonio"]["glm_flashes_15m"] is None
    assert res_no_glm["by_river"]["san-antonio"]["lightning_jump"] is False


def test_smn_cap_bowtie_polygon_repair_and_naive_art_expiry() -> None:
    # Self-intersecting bowtie polygon
    bowtie = [(-64.8, -31.6), (-64.5, -31.4), (-64.5, -31.6), (-64.8, -31.4)]
    assert not Polygon(bowtie).is_valid
    alerts = [{"polygons": [bowtie]}]

    # Point and basin inside the repaired lobe of the bowtie
    assert len(alerts_for_points(alerts, [(-64.55, -31.5)])) == 1
    assert len(alerts_for_points(alerts, [(-63.0, -33.0)])) == 0

    basin_poly = {
        "type": "Polygon",
        "coordinates": [[[-64.58, -31.52], [-64.52, -31.52], [-64.52, -31.48], [-64.58, -31.48], [-64.58, -31.52]]],
    }
    assert len(alerts_for_basin(alerts, [], basin_polygon=basin_poly)) == 1

    # Naive expires string is interpreted as ART (UTC-3): 15:00 ART == 18:00 UTC
    naive_alert = {"expires": "2026-12-17T15:00:00"}
    assert _not_expired(naive_alert, datetime(2026, 12, 17, 17, 30, tzinfo=timezone.utc)) is True
    assert _not_expired(naive_alert, datetime(2026, 12, 17, 18, 30, tzinfo=timezone.utc)) is False


@pytest.mark.anyio
async def test_vialidad_norm_route_hyphens_and_coverage_metadata(monkeypatch: pytest.MonkeyPatch) -> None:
    assert _norm_route("RP-S271") == "RP S271"
    assert _norm_route("RN-38") == "RN 38"
    assert _norm_route("RN–20") == "RN 20"
    assert _norm_route("RN—09") == "RN 9"

    monkeypatch.setenv("RIOS_VIALIDAD_CSV_URL", "https://mock.vialidad/csv")
    now = datetime(2026, 12, 17, 15, 0, tzinfo=timezone.utc)

    def ok_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            text=(
                "filtro-provincia,filtro-ruta,filtro-tramo,estado,observaciones,actualizado\n"
                "Córdoba,RN-38,Cosquín,PRECAUCIÓN,Agua en calzada,17/12/2026\n"
            ),
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(ok_handler)) as client:
        live = await fetch_vialidad_cordoba(client, now_utc=now)

    assert live["status"] == "live"
    assert live["coverage"] == "national_routes_only"
    assert "rutas nacionales" in live["coverage_note"].lower()
    assert match_route_alerts(live["alerts"], ["RN 38"])[0]["route"] == "RN 38"

    def err_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(503)

    async with httpx.AsyncClient(transport=httpx.MockTransport(err_handler)) as client:
        down = await fetch_vialidad_cordoba(client, now_utc=now)

    assert down["status"] == "unavailable"
    assert down["coverage"] == "national_routes_only"
    assert down["coverage_note"]


def test_risk_engine_expired_multi_gauge_bullet() -> None:
    now = datetime(2026, 12, 17, 15, 0, tzinfo=timezone.utc)
    res = compute_risk(
        weather_live=True,
        rain_upper_3h_mm=0.0,
        rain_upper_12h_mm=0.0,
        forecast_next_3h_mm=0.0,
        active_reports=[],
        smn_alerts=[],
        ina_status="unavailable",
        gauges=[
            {
                "code": "30391",
                "name": "Puente Juncal",
                "source": "APRHI",
                "value_m": 1.2,
                "delta_3h": 0.5,
                "status": "stale",
                "updated_at": (now - timedelta(hours=30)).isoformat(),
            }
        ],
        now=now,
    )
    assert res["risk_level"] == "bajo"
    assert any("24 h" in b for b in res["breakdown"]["explanation_bullets"])
