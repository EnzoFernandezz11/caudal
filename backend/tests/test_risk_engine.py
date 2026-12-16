from __future__ import annotations

import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.main import app  # noqa: E402
from app.routers import rivers as rivers_router  # noqa: E402
from app.services import aggregator  # noqa: E402
from app.services.risk_engine import NO_DATA_HEADLINE, compute_irc  # noqa: E402
from app.sources.glofas import fetch_glofas  # noqa: E402
from app.sources.ina_alerta5 import fetch_ina_series  # noqa: E402
from app.sources.open_meteo import CBA_TZ, fetch_weather  # noqa: E402


# --- Risk engine unit tests ---


def test_dry_baseline_is_bajo() -> None:
    res = compute_irc(
        rain_upper_3h_mm=0.0,
        rain_upper_12h_mm=0.0,
        forecast_next_3h_mm=0.0,
        rain_prev_72h_mm=2.0,
        soil_moisture=0.18,
        ina_status="live",
        ina_delta_3h=0.01,
        glofas_ratio=0.9,
        active_reports=[],
        avg_slope_m_per_km=15.0,
        length_km=30.0,
        ina_level_m=0.8,
    )
    assert res["irc_score"] == 0
    assert res["risk_level"] == "bajo"
    assert res["flood_eta"]["active"] is False
    assert res["breakdown"]["soil_multiplier"] == 1.0
    assert res["breakdown"]["slope_multiplier"] == 1.0
    assert "weights_used" in res["breakdown"]
    assert len(res["breakdown"]["explanation_bullets"]) >= 1


def test_sin_datos_when_all_sources_fail() -> None:
    res = compute_irc(
        rain_upper_3h_mm=None,
        rain_upper_12h_mm=None,
        forecast_next_3h_mm=None,
        rain_prev_72h_mm=None,
        soil_moisture=None,
        ina_status="unavailable",
        ina_delta_3h=None,
        glofas_ratio=None,
        active_reports=[],
        avg_slope_m_per_km=25.0,
        length_km=30.0,
    )
    assert res["irc_score"] == 0
    assert res["risk_level"] == "sin_datos"
    assert res["headline"] == NO_DATA_HEADLINE
    assert NO_DATA_HEADLINE in res["breakdown"]["explanation_bullets"]


def test_soil_and_slope_multipliers() -> None:
    dry = compute_irc(
        rain_upper_3h_mm=15.0,
        rain_upper_12h_mm=15.0,
        forecast_next_3h_mm=0.0,
        rain_prev_72h_mm=0.0,
        soil_moisture=0.20,
        ina_status="live",
        ina_delta_3h=0.0,
        glofas_ratio=1.0,
        active_reports=[],
        avg_slope_m_per_km=18.0,
        length_km=25.0,
    )
    saturated_steep = compute_irc(
        rain_upper_3h_mm=15.0,
        rain_upper_12h_mm=15.0,
        forecast_next_3h_mm=0.0,
        rain_prev_72h_mm=110.0,
        soil_moisture=0.46,
        ina_status="live",
        ina_delta_3h=0.0,
        glofas_ratio=1.0,
        active_reports=[],
        avg_slope_m_per_km=45.0,
        length_km=25.0,
    )
    assert dry["breakdown"]["soil_multiplier"] == 1.0
    assert dry["breakdown"]["slope_multiplier"] == 1.0
    assert saturated_steep["breakdown"]["soil_multiplier"] == 1.25
    assert saturated_steep["breakdown"]["slope_multiplier"] == 1.15
    assert saturated_steep["irc_score"] > dry["irc_score"]


def test_ina_and_glofas_weight_redistribution() -> None:
    no_ina = compute_irc(
        rain_upper_3h_mm=15.0,
        rain_upper_12h_mm=15.0,
        forecast_next_3h_mm=0.0,
        rain_prev_72h_mm=0.0,
        soil_moisture=0.2,
        ina_status="unavailable",
        ina_delta_3h=None,
        glofas_ratio=1.0,
        active_reports=[],
        avg_slope_m_per_km=20.0,
        length_km=20.0,
    )
    assert no_ina["breakdown"]["weights_used"] == {
        "rain": 0.60,
        "sensor": 0.0,
        "glofas": 0.25,
        "reports": 0.15,
    }
    assert no_ina["breakdown"]["sensor_score"] == 0

    neither = compute_irc(
        rain_upper_3h_mm=15.0,
        rain_upper_12h_mm=15.0,
        forecast_next_3h_mm=0.0,
        rain_prev_72h_mm=0.0,
        soil_moisture=0.2,
        ina_status="stale",
        ina_delta_3h=0.4,
        glofas_ratio=None,
        active_reports=[],
        avg_slope_m_per_km=20.0,
        length_km=20.0,
    )
    assert neither["breakdown"]["weights_used"] == {
        "rain": 0.85,
        "sensor": 0.0,
        "glofas": 0.0,
        "reports": 0.15,
    }
    assert neither["breakdown"]["sensor_score"] == 0


def test_flood_eta_calculation() -> None:
    res = compute_irc(
        rain_upper_3h_mm=16.0,
        rain_upper_12h_mm=16.0,
        forecast_next_3h_mm=0.0,
        rain_prev_72h_mm=0.0,
        soil_moisture=0.25,
        ina_status="unavailable",
        ina_delta_3h=None,
        glofas_ratio=None,
        active_reports=[],
        avg_slope_m_per_km=25.0,
        length_km=50.0,
    )
    assert res["flood_eta"]["active"] is True
    assert res["flood_eta"]["min_hours"] == 2.0
    assert res["flood_eta"]["max_hours"] == 3.0


def test_reports_score_cap_and_non_hazard_ignore() -> None:
    calm = compute_irc(
        rain_upper_3h_mm=0.0,
        rain_upper_12h_mm=0.0,
        forecast_next_3h_mm=0.0,
        rain_prev_72h_mm=0.0,
        soil_moisture=0.2,
        ina_status="unavailable",
        ina_delta_3h=None,
        glofas_ratio=None,
        active_reports=[
            {"report_type": "tranquilo", "confirmations": 3},
            {"report_type": "guardavidas", "confirmations": 2},
        ],
        avg_slope_m_per_km=20.0,
        length_km=20.0,
    )
    assert calm["breakdown"]["reports_score"] == 0

    extreme = compute_irc(
        rain_upper_3h_mm=0.0,
        rain_upper_12h_mm=0.0,
        forecast_next_3h_mm=0.0,
        rain_prev_72h_mm=0.0,
        soil_moisture=0.2,
        ina_status="unavailable",
        ina_delta_3h=None,
        glofas_ratio=None,
        active_reports=[
            {"report_type": "vado_cortado", "confirmations": 3},
            {"report_type": "corriente_fuerte", "confirmations": 2},
            {"report_type": "agua_turbia", "confirmations": 2},
        ],
        avg_slope_m_per_km=20.0,
        length_km=20.0,
    )
    assert extreme["breakdown"]["reports_score"] == 100
    assert extreme["irc_score"] == 15


# --- Source parser tests ---


@pytest.mark.anyio
async def test_open_meteo_time_slicing_and_null_guard() -> None:
    now_cba = datetime(2026, 12, 16, 14, 20, tzinfo=CBA_TZ)
    start = datetime(2026, 12, 13, 0, 0)
    times = [(start + timedelta(hours=i)).strftime("%Y-%m-%dT%H:%M") for i in range(96)]
    precip: list[float | None] = [0.0] * 96
    precip[84] = 5.0
    precip[85] = 7.0
    precip[86] = 8.0
    precip[87] = None
    precip[88] = None
    precip[89] = None
    soil = [0.35] * 96

    def handler(request: httpx.Request) -> httpx.Response:
        if "hourly" in str(request.url):
            return httpx.Response(
                200,
                json={"hourly": {"time": times, "precipitation": precip, "soil_moisture_0_to_1cm": soil}},
            )
        return httpx.Response(
            200,
            json={"current": {"temperature_2m": 26.5, "weather_code": 61}},
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        data = await fetch_weather(client, -31.5, -64.7, -31.4, -64.5, now_cba=now_cba)

    assert data["status"] == "live"
    assert data["rain_upper_3h_mm"] == 20.0
    assert data["forecast_next_3h_mm"] is None  # all nulls in forecast slice -> None
    assert data["soil_moisture"] == 0.35
    assert data["balneario_temp_c"] == 26.5

    # All-future timestamps must return unavailable instead of index 0
    future_times = [(now_cba.replace(tzinfo=None) + timedelta(hours=i + 2)).strftime("%Y-%m-%dT%H:%M") for i in range(5)]

    def future_handler(request: httpx.Request) -> httpx.Response:
        if "hourly" in str(request.url):
            return httpx.Response(
                200,
                json={"hourly": {"time": future_times, "precipitation": [10.0] * 5, "soil_moisture_0_to_1cm": [0.2] * 5}},
            )
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(future_handler)) as client:
        future_data = await fetch_weather(client, -31.5, -64.7, -31.4, -64.5, now_cba=now_cba)
    assert future_data["status"] == "unavailable"


@pytest.mark.anyio
async def test_glofas_guards_zero_mean_and_future_dates() -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "daily": {
                    "time": ["2026-12-15", "2026-12-16"],
                    "river_discharge": [12.0, 18.0],
                    "river_discharge_mean": [5.0, 0.0],
                }
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        data = await fetch_glofas(client, -31.4, -64.5)
    assert data["status"] == "live"
    assert data["discharge_m3s"] == 18.0
    assert data["ratio"] is None

    def future_handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "daily": {
                    "time": ["2099-01-01", "2099-01-02"],
                    "river_discharge": [50.0, 60.0],
                    "river_discharge_mean": [10.0, 10.0],
                }
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(future_handler)) as client:
        fut = await fetch_glofas(client, -31.4, -64.5)
    assert fut["status"] == "unavailable"


@pytest.mark.anyio
async def test_ina_series_never_falls_back_to_rain_for_level() -> None:
    now_utc = datetime(2026, 12, 16, 17, 0, tzinfo=timezone.utc)

    # Rain-only observations (e.g. level series failed, rain observation from 5h ago)
    def rain_only_handler(request: httpx.Request) -> httpx.Response:
        if "/999/" in str(request.url):
            return httpx.Response(200, json=[])
        return httpx.Response(
            200,
            json=[{"timestart": "2026-12-16T12:00:00Z", "valor": 14.0}],
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(rain_only_handler)) as client:
        data = await fetch_ina_series(
            client,
            [
                {"series_id": 999, "kind": "level", "station": "EML 01"},
                {"series_id": 888, "kind": "rain", "station": "Bosque Alegre"},
            ],
            now_utc=now_utc,
        )

    assert data["status"] == "unavailable"
    assert data["value"] is None
    assert data["delta_3h"] is None
    assert data["station"] == "EML 01"
    assert data["rain_3h_mm"] == 0.0  # 5h old rain not surfaced as recent 3h rain
    assert data["rain_status"] == "live"

    # Recent rain-only series (e.g. san-antonio Bosque Alegre)
    def live_rain_handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json=[{"timestart": "2026-12-16T16:30:00Z", "valor": 12.5}],
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(live_rain_handler)) as client:
        rain_only = await fetch_ina_series(
            client,
            [{"series_id": 39579, "kind": "rain", "station": "Bosque Alegre"}],
            now_utc=now_utc,
        )
    assert rain_only["status"] == "unavailable"
    assert rain_only["value"] is None
    assert rain_only["rain_status"] == "live"
    assert rain_only["rain_3h_mm"] == 12.5


@pytest.mark.anyio
async def test_ina_series_live_level_delta() -> None:
    now_utc = datetime(2026, 12, 16, 17, 0, tzinfo=timezone.utc)
    obs = [
        {"timestart": "2026-12-16T13:55:00Z", "valor": 1.10},
        {"timestart": "2026-12-16T15:00:00Z", "valor": None},
        {"timestart": "2026-12-16T16:45:00Z", "valor": 1.45},
    ]

    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=obs)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        data = await fetch_ina_series(
            client,
            [{"series_id": 46387, "kind": "level", "station": "EML 01 - Lago San Roque"}],
            now_utc=now_utc,
        )

    assert data["status"] == "live"
    assert data["value"] == 1.45
    assert data["delta_3h"] == 0.35
    assert data["station"] == "EML 01 - Lago San Roque"
    assert data["unit"] == "m"


# --- API integration tests ---


@pytest.fixture()
def api_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_file = tmp_path / "test_rios.db"
    cat_file = tmp_path / "rivers_catalog.json"
    geo_file = tmp_path / "rivers_geo.json"

    catalog = {
        "san-antonio": {
            "slug": "san-antonio",
            "name": "Río San Antonio",
            "valley": "Punilla",
            "headwater": {"lat": -31.59, "lon": -64.78, "name": "Pampa de Achala"},
            "balneario_ref": {"lat": -31.46, "lon": -64.52, "name": "Playas de Oro"},
            "ina_series": [{"series_id": 46387, "kind": "level", "station": "EML 01", "unit": "m"}],
            "checkpoints": [
                {"id": "playas-de-oro", "name": "Playas de Oro", "lat": -31.45, "lon": -64.51},
                {"id": "cuesta-blanca", "name": "Cuesta Blanca", "lat": -31.47, "lon": -64.59},
            ],
        }
    }
    geo = {
        "san-antonio": {
            "slug": "san-antonio",
            "name": "Río San Antonio",
            "valley": "Punilla",
            "length_km": 65.41,
            "elevation_drop_m": 1353.0,
            "avg_slope_m_per_km": 20.68,
            "headwater": {"name": "Pampa de Achala", "lat": -31.59, "lon": -64.78, "elevation_m": 2180.0},
            "balneario_ref": {"name": "Mayu Sumaj", "lat": -31.46, "lon": -64.52, "elevation_m": 685.0},
            "geometry": {
                "type": "LineString",
                "coordinates": [[-64.78, -31.59], [-64.59, -31.47], [-64.52, -31.46]],
            },
            "elevation_profile": [
                {"km": 0.0, "lat": -31.59, "lon": -64.78, "elevation_m": 2180.0, "slope_m_per_km": 0.0}
            ],
            "checkpoints": [
                {"id": "playas-de-oro", "name": "Playas de Oro", "lat": -31.45, "lon": -64.51, "km_downstream": 50.0, "elevation_m": 710.0},
                {"id": "cuesta-blanca", "name": "Cuesta Blanca", "lat": -31.47, "lon": -64.59, "km_downstream": 39.4, "elevation_m": 760.0},
            ],
            "hazards": [
                {
                    "id": "vado-cb",
                    "type": "ford",
                    "name": "Vado Cuesta Blanca",
                    "lat": -31.48,
                    "lon": -64.57,
                    "km_downstream": 39.0,
                    "severity": "high",
                    "description": "Vado bajo.",
                    "source": "curated",
                }
            ],
        }
    }
    cat_file.write_text(json.dumps(catalog), encoding="utf-8")
    geo_file.write_text(json.dumps(geo), encoding="utf-8")

    monkeypatch.setenv("RIOS_DB_PATH", str(db_file))
    monkeypatch.setenv("RIOS_CATALOG_PATH", str(cat_file))
    monkeypatch.setenv("RIOS_GEO_PATH", str(geo_file))
    monkeypatch.delenv("RIOS_ADMIN_TOKEN", raising=False)
    monkeypatch.delenv("RIOS_TRUST_PROXY", raising=False)
    rivers_router._last_manual_refresh = 0.0
    aggregator.clear_cache()

    now_iso = datetime.now(timezone.utc).isoformat()

    async def fake_fetch_sources(_client, river):
        return {
            "fetched_at": now_iso,
            "weather": {
                "status": "live",
                "updated_at": now_iso,
                "rain_upper_3h_mm": 18.0,
                "rain_upper_12h_mm": 22.0,
                "rain_upper_24h_mm": 25.0,
                "rain_prev_72h_mm": 45.0,
                "forecast_next_3h_mm": 4.0,
                "soil_moisture": 0.34,
                "hourly_rain_upper": [{"time": "2026-12-16T14:00", "mm": 6.0}],
                "balneario_temp_c": 25.0,
                "balneario_weather_code": 61,
            },
            "glofas": {
                "status": "live",
                "updated_at": now_iso,
                "discharge_m3s": 14.0,
                "mean_m3s": 7.0,
                "ratio": 2.0,
            },
            "ina": {
                "status": "live",
                "station": "EML 01",
                "value": 1.35,
                "unit": "m",
                "delta_3h": 0.22,
                "updated_at": now_iso,
                "rain_3h_mm": None,
            },
        }

    monkeypatch.setattr(aggregator, "_fetch_river_sources", fake_fetch_sources)

    with TestClient(app) as client:
        yield client

    aggregator.clear_cache()


def test_rivers_and_reports_lifecycle(api_client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    assert api_client.get("/health").json() == {"status": "ok"}

    rivers_resp = api_client.get("/api/v1/rivers")
    assert rivers_resp.status_code == 200
    body = rivers_resp.json()
    assert "updated_at" in body
    assert len(body["rivers"]) == 1
    r0 = body["rivers"][0]
    assert r0["slug"] == "san-antonio"
    assert r0["valley"] == "Punilla"
    assert r0["length_km"] == 65.41
    assert r0["elevation_drop_m"] == 1353.0
    assert r0["checkpoints_count"] == 2
    assert r0["checkpoint_names"] == ["Playas de Oro", "Cuesta Blanca"]
    assert r0["ina_sensor"]["station"] == "EML 01"
    assert r0["ina_sensor"]["value"] == 1.35
    assert r0["ina_sensor"]["unit"] == "m"
    assert len(r0["sources_status"]) == 3
    assert r0["geometry"]["type"] == "LineString"
    assert len(r0["geometry"]["coordinates"]) == 3
    assert r0["flood_eta"]["active"] is True

    # Unknown slug -> 404 before external refresh
    assert api_client.get("/api/v1/rivers/no-existe").status_code == 404

    # Reports validation
    assert (
        api_client.post(
            "/api/v1/reports",
            json={"river_slug": "no-existe", "checkpoint_id": "playas-de-oro", "report_type": "vado_cortado"},
        ).status_code
        == 404
    )
    assert (
        api_client.post(
            "/api/v1/reports",
            json={"river_slug": "san-antonio", "checkpoint_id": "no-existe", "report_type": "vado_cortado"},
        ).status_code
        == 404
    )
    assert (
        api_client.post(
            "/api/v1/reports",
            json={
                "river_slug": "san-antonio",
                "checkpoint_id": "playas-de-oro",
                "report_type": "agua_turbia",
                "note": "x" * 121,
            },
        ).status_code
        == 422
    )

    # Create valid report -> 201
    created = api_client.post(
        "/api/v1/reports",
        json={
            "river_slug": "san-antonio",
            "checkpoint_id": "playas-de-oro",
            "report_type": "vado_cortado",
            "note": "  Vado cerrado por creciente  ",
        },
    )
    assert created.status_code == 201
    rep = created.json()
    assert rep["confirmations"] == 1

    # Confirm -> 200, duplicate -> 409
    assert api_client.post(f"/api/v1/reports/{rep['id']}/confirm").json()["confirmations"] == 2
    dup = api_client.post(f"/api/v1/reports/{rep['id']}/confirm")
    assert dup.status_code == 409
    assert dup.json()["detail"] == "Ya confirmaste este reporte"

    # Detail contract: checkpoints[].active_reports, breakdown.weights_used & explanation_bullets, hazards.label
    detail = api_client.get("/api/v1/rivers/san-antonio").json()
    assert detail["active_reports_count"] == 1
    assert detail["breakdown"]["reports_score"] > 0
    assert "weights_used" in detail["breakdown"]
    assert len(detail["breakdown"]["explanation_bullets"]) >= 1
    assert detail["headwater"]["elevation_m"] == 2180.0
    assert detail["balneario_ref"]["elevation_m"] == 685.0
    assert detail["hazards"][0]["label"] == "Vado Cuesta Blanca"
    cp_map = {cp["id"]: cp for cp in detail["checkpoints"]}
    assert len(cp_map["playas-de-oro"]["active_reports"]) == 1
    assert len(cp_map["cuesta-blanca"]["active_reports"]) == 0

    # Rate limit ignores X-Forwarded-For unless RIOS_TRUST_PROXY=1
    for i in range(4):
        ok = api_client.post(
            "/api/v1/reports",
            headers={"X-Forwarded-For": f"10.0.0.{i}"},
            json={
                "river_slug": "san-antonio",
                "checkpoint_id": "cuesta-blanca",
                "report_type": "agua_turbia",
                "note": "   ",
            },
        )
        assert ok.status_code == 201
        assert ok.json()["note"] is None

    assert (
        api_client.post(
            "/api/v1/reports",
            headers={"X-Forwarded-For": "10.0.0.99"},
            json={"river_slug": "san-antonio", "checkpoint_id": "cuesta-blanca", "report_type": "tranquilo"},
        ).status_code
        == 429
    )

    # Admin refresh token & cooldown
    monkeypatch.setenv("RIOS_ADMIN_TOKEN", "secret-123")
    assert api_client.post("/api/v1/admin/refresh").status_code == 401
    ok_ref = api_client.post("/api/v1/admin/refresh", headers={"X-Admin-Token": "secret-123"})
    assert ok_ref.status_code == 200
    assert ok_ref.json()["rivers_refreshed"] == 1
    assert api_client.post("/api/v1/admin/refresh", headers={"X-Admin-Token": "secret-123"}).status_code == 429


def test_graceful_degradation_missing_data_and_api_errors(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_file = tmp_path / "degrade.db"
    monkeypatch.setenv("RIOS_DB_PATH", str(db_file))
    monkeypatch.setenv("RIOS_CATALOG_PATH", str(tmp_path / "missing_cat.json"))
    monkeypatch.setenv("RIOS_GEO_PATH", str(tmp_path / "missing_geo.json"))
    aggregator.clear_cache()

    with TestClient(app) as client:
        assert client.get("/api/v1/rivers").json()["rivers"] == []
        assert client.get("/api/v1/rivers/san-antonio").status_code == 404

    cat_file = tmp_path / "cat.json"
    cat_file.write_text(
        json.dumps(
            {
                "cosquin": {
                    "slug": "cosquin",
                    "name": "Río Cosquín",
                    "valley": "Punilla",
                    "headwater": {"lat": -31.28, "lon": -64.73},
                    "balneario_ref": {"lat": -31.25, "lon": -64.47},
                    "checkpoints": [{"id": "onofre-marimon", "name": "Onofre Marimón", "lat": -31.24, "lon": -64.46}],
                }
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setenv("RIOS_CATALOG_PATH", str(cat_file))

    async def failing_fetch(_client, river):
        raise httpx.ConnectTimeout("timeout")

    monkeypatch.setattr(aggregator, "_fetch_river_sources", failing_fetch)
    aggregator.clear_cache()

    with TestClient(app) as client:
        res = client.get("/api/v1/rivers")
        assert res.status_code == 200
        rivers = res.json()["rivers"]
        assert len(rivers) == 1
        assert rivers[0]["slug"] == "cosquin"
        assert rivers[0]["risk_level"] == "sin_datos"
        assert rivers[0]["irc_score"] == 0
        assert rivers[0]["headline"] == NO_DATA_HEADLINE
        assert all(s["status"] == "unavailable" for s in rivers[0]["sources_status"])

    aggregator.clear_cache()


def test_sqlite_snapshot_fallback_uses_stale_status(
    api_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Populate SQLite snapshot from live mocked sources first
    first = api_client.get("/api/v1/rivers")
    assert first.status_code == 200
    assert first.json()["rivers"][0]["ina_sensor"]["status"] == "live"

    # Clear memory cache and make all external fetches fail -> falls back to SQLite snapshot
    aggregator.clear_cache()

    async def failing_fetch(_client, river):
        raise httpx.ConnectTimeout("timeout")

    monkeypatch.setattr(aggregator, "_fetch_river_sources", failing_fetch)

    fallback = api_client.get("/api/v1/rivers")
    assert fallback.status_code == 200
    r0 = fallback.json()["rivers"][0]
    assert r0["ina_sensor"]["status"] == "stale"
    assert r0["ina_sensor"]["value"] == 1.35
    assert all(s["status"] == "stale" for s in r0["sources_status"])


def test_ina_rain_only_and_empty_series_sources_status() -> None:
    rain_only_river = {
        "slug": "san-antonio",
        "name": "Río San Antonio",
        "valley": "Punilla",
        "length_km": 65.4,
        "avg_slope_m_per_km": 20.7,
        "ina_series": [{"series_id": 39579, "station": "Bosque Alegre", "kind": "rain", "unit": "mm"}],
        "checkpoints": [],
        "hazards": [],
    }
    no_ina_river = {
        **rain_only_river,
        "slug": "cosquin",
        "name": "Río Cosquín",
        "ina_series": [],
    }
    now_iso = datetime.now(timezone.utc).isoformat()
    weather = {"status": "live", "updated_at": now_iso, "rain_upper_3h_mm": 0.0, "rain_upper_12h_mm": 0.0}
    glofas = {"status": "live", "updated_at": now_iso, "ratio": 1.0}

    detail_rain = aggregator._assemble_river_detail(
        rain_only_river,
        now_iso,
        weather,
        glofas,
        {
            "status": "unavailable",
            "station": "",
            "value": None,
            "unit": "m",
            "delta_3h": None,
            "updated_at": None,
            "rain_3h_mm": 3.5,
            "rain_status": "live",
            "rain_updated_at": now_iso,
        },
        [],
    )
    sources_map = {s["name"]: s for s in detail_rain["sources_status"]}
    assert sources_map["INA Alerta5"]["status"] == "live"
    assert detail_rain["ina_sensor"]["value"] is None
    bullets_rain = " ".join(detail_rain["breakdown"]["explanation_bullets"])
    assert "Pluviómetro INA en vivo" in bullets_rain
    assert "Sensor INA sin datos recientes" not in bullets_rain

    detail_none = aggregator._assemble_river_detail(
        no_ina_river,
        now_iso,
        weather,
        glofas,
        {"status": "unavailable", "station": "", "value": None, "unit": "m", "delta_3h": None, "updated_at": None},
        [],
    )
    assert [s["name"] for s in detail_none["sources_status"]] == ["Open-Meteo Cuenca", "GloFAS Caudal"]
    bullets_none = " ".join(detail_none["breakdown"]["explanation_bullets"])
    assert "Sensor INA sin datos recientes" not in bullets_none


def test_rivers_geo_integrity() -> None:
    from shapely.geometry import shape

    geo_path = BACKEND_DIR / "data" / "rivers_geo.json"
    if not geo_path.exists():
        pytest.skip("data/rivers_geo.json not present")

    geo = json.loads(geo_path.read_text(encoding="utf-8"))
    assert len(geo) == 6
    for slug, river in geo.items():
        geom = shape(river["geometry"])
        assert geom.is_valid, f"{slug} invalid geometry"
        assert len(river["geometry"]["coordinates"]) >= 2
        assert river["headwater"]["elevation_m"] >= river["balneario_ref"]["elevation_m"]
        profile = river["elevation_profile"]
        assert profile[0]["elevation_m"] >= profile[-1]["elevation_m"]
        for cp in river["checkpoints"]:
            assert cp["lat"] is not None and cp["lon"] is not None and cp["km_downstream"] is not None
        for hz in river["hazards"]:
            assert hz["lat"] is not None and hz["lon"] is not None and hz["km_downstream"] is not None
