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

from app.db import init_db  # noqa: E402
from app.main import app  # noqa: E402
from app.routers import rivers as rivers_router  # noqa: E402
from app.services import aggregator  # noqa: E402
from app.services.risk_engine import (  # noqa: E402
    NO_ALERT_HEADLINE,
    NO_DATA_HEADLINE,
    compute_checkpoint_alert_levels,
    compute_risk,
)
from app.sources.ina_alerta5 import fetch_ina_series  # noqa: E402
from app.sources.open_meteo import CBA_TZ, fetch_weather  # noqa: E402
from app.sources.smn_cap import (  # noqa: E402
    alerts_for_points,
    clear_smn_cache,
    fetch_smn_alerts,
    parse_cap,
)


# --- Risk engine unit tests (fail-closed + veto logic) ---


def test_dry_baseline_is_bajo_no_alerts_not_safe() -> None:
    now = datetime(2026, 12, 16, 18, 0, tzinfo=timezone.utc)
    res = compute_risk(
        weather_live=True,
        rain_upper_3h_mm=0.0,
        rain_upper_12h_mm=0.0,
        forecast_next_3h_mm=0.0,
        active_reports=[],
        smn_alerts=[],
        ina_status="live",
        ina_station="Anisacate - Santa Ana",
        ina_level_m=-0.10,
        ina_delta_3h=0.0,
        ina_updated_at=(now - timedelta(minutes=20)).isoformat(),
        ina_alert_level_m=0.15,
        ina_danger_level_m=0.40,
        now=now,
    )
    assert res["risk_level"] == "bajo"
    assert res["headline"] == NO_ALERT_HEADLINE
    assert res["rain_level"] == "sin_lluvia"
    assert res["breakdown"]["triggers"] == []


def test_sin_datos_when_weather_not_live_even_with_cached_zero_rain() -> None:
    res = compute_risk(
        weather_live=False,
        rain_upper_3h_mm=0.0,
        rain_upper_12h_mm=0.0,
        forecast_next_3h_mm=0.0,
        active_reports=[],
        smn_alerts=[],
        ina_status="unavailable",
    )
    assert res["risk_level"] == "sin_datos"
    assert res["headline"] == NO_DATA_HEADLINE
    assert res["rain_level"] is None


def test_veto_ina_rise_without_rain() -> None:
    now = datetime(2026, 12, 16, 18, 0, tzinfo=timezone.utc)
    res = compute_risk(
        weather_live=True,
        rain_upper_3h_mm=0.0,
        rain_upper_12h_mm=0.0,
        forecast_next_3h_mm=0.0,
        active_reports=[],
        smn_alerts=[],
        ina_status="live",
        ina_station="Anisacate - Santa Ana",
        ina_level_m=0.10,
        ina_delta_3h=0.20,
        ina_updated_at=(now - timedelta(minutes=15)).isoformat(),
        ina_alert_level_m=0.15,
        ina_danger_level_m=0.40,
        now=now,
    )
    assert res["risk_level"] == "peligro"
    assert "creciendo rápido" in res["headline"]
    assert "Sensor" not in res["headline"]
    assert "subió +0.20 m" in (res["headline_detail"] or "")
    assert "subió +0.20 m" in res["breakdown"]["triggers"][0]


def test_veto_ina_absolute_high_level_even_falling_and_ignores_over_24h() -> None:
    now = datetime(2026, 12, 16, 18, 0, tzinfo=timezone.utc)
    # Real Anisacate Nov 2026 flood recession: 0.51 m, delta -0.17 m, 3h old (stale)
    res = compute_risk(
        weather_live=True,
        rain_upper_3h_mm=0.0,
        rain_upper_12h_mm=0.0,
        forecast_next_3h_mm=0.0,
        active_reports=[],
        smn_alerts=[],
        ina_status="stale",
        ina_station="Anisacate - Santa Ana",
        ina_level_m=0.51,
        ina_delta_3h=-0.17,
        ina_updated_at=(now - timedelta(hours=3)).isoformat(),
        ina_alert_level_m=0.15,
        ina_danger_level_m=0.40,
        now=now,
    )
    assert res["risk_level"] == "peligro"
    assert "sigue crecido" in res["headline"]
    assert "río crecido (0.51 m" in (res["headline_detail"] or "")
    assert "río crecido (0.51 m" in res["breakdown"]["triggers"][0]

    # Over 24h old must not trigger and must fall to sin_datos if weather is down
    expired = compute_risk(
        weather_live=False,
        rain_upper_3h_mm=None,
        rain_upper_12h_mm=None,
        forecast_next_3h_mm=None,
        active_reports=[],
        smn_alerts=None,
        ina_status="stale",
        ina_station="Anisacate - Santa Ana",
        ina_level_m=0.80,
        ina_delta_3h=0.50,
        ina_updated_at=(now - timedelta(hours=25)).isoformat(),
        ina_alert_level_m=0.15,
        ina_danger_level_m=0.40,
        now=now,
    )
    assert expired["risk_level"] == "sin_datos"


def test_veto_reports_require_distinct_reporters() -> None:
    calm = compute_risk(
        weather_live=True,
        rain_upper_3h_mm=0.0,
        rain_upper_12h_mm=0.0,
        forecast_next_3h_mm=0.0,
        active_reports=[
            {"report_type": "tranquilo", "confirmations": 3, "reporter_hashes": ["a", "b", "c"]},
            {"report_type": "guardavidas", "confirmations": 2, "reporter_hashes": ["d", "e"]},
        ],
    )
    assert calm["risk_level"] == "bajo"

    one_person = compute_risk(
        weather_live=True,
        rain_upper_3h_mm=0.0,
        rain_upper_12h_mm=0.0,
        forecast_next_3h_mm=0.0,
        active_reports=[
            {"report_type": "vado_cortado", "confirmations": 3, "reporter_hashes": ["same-hash"]},
        ],
    )
    assert one_person["risk_level"] == "precaucion"

    two_people = compute_risk(
        weather_live=True,
        rain_upper_3h_mm=0.0,
        rain_upper_12h_mm=0.0,
        forecast_next_3h_mm=0.0,
        active_reports=[
            {"report_type": "vado_cortado", "confirmations": 2, "reporter_hashes": ["h1", "h2"]},
        ],
    )
    assert two_people["risk_level"] == "peligro"


def test_veto_smn_official_alerts() -> None:
    future_storm = compute_risk(
        weather_live=True,
        rain_upper_3h_mm=0.0,
        rain_upper_12h_mm=0.0,
        forecast_next_3h_mm=0.0,
        active_reports=[],
        smn_alerts=[{"headline": "Tormentas", "urgency": "Future", "level": "amarillo"}],
    )
    assert future_storm["risk_level"] == "precaucion"

    acp = compute_risk(
        weather_live=True,
        rain_upper_3h_mm=0.0,
        rain_upper_12h_mm=0.0,
        forecast_next_3h_mm=0.0,
        active_reports=[],
        smn_alerts=[{"headline": "AVISO NARANJA POR TORMENTAS FUERTES", "urgency": "Immediate", "level": "naranja"}],
    )
    assert acp["risk_level"] == "peligro"


# --- Source parser tests ---


@pytest.mark.anyio
async def test_smn_cap_parser_hydro_filter_and_polygon_match() -> None:
    clear_smn_cache()
    now = datetime(2026, 12, 16, 22, 0, tzinfo=timezone.utc)

    storm_cap = b"""<?xml version="1.0" encoding="UTF-8"?>
    <alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
      <sent>2026-12-16T18:30:00-03:00</sent>
      <info>
        <event>Tormentas</event>
        <urgency>Future</urgency>
        <severity>Moderate</severity>
        <expires>2026-12-17T03:00:00-03:00</expires>
        <headline>Tormentas</headline>
        <description>Tormentas aisladas</description>
        <area><polygon>-31.2,-64.9 -31.2,-64.3 -31.8,-64.3 -31.8,-64.9 -31.2,-64.9</polygon></area>
      </info>
    </alert>"""

    wind_cap = b"""<?xml version="1.0" encoding="UTF-8"?>
    <alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
      <info>
        <event>Viento</event>
        <urgency>Future</urgency>
        <severity>Moderate</severity>
        <expires>2026-12-17T03:00:00-03:00</expires>
        <headline>Vientos fuertes</headline>
        <area><polygon>-31.2,-64.9 -31.2,-64.3 -31.8,-64.3 -31.8,-64.9 -31.2,-64.9</polygon></area>
      </info>
    </alert>"""

    # Unescaped ampersand in RSS title simulates SMN's non-well-formed RSS feed
    rss_index = """<?xml version="1.0"?>
    <rss version="2.0"><channel>
      <item><title>Tormentas & lluvias</title><link>https://ssl.smn.gob.ar/feeds/CAP/xml_generados/CAP_1.xml</link></item>
      <item><title>Viento</title><link>https://ssl.smn.gob.ar/feeds/CAP/xml_generados/CAP_2.xml</link></item>
    </channel></rss>"""

    assert len(parse_cap(storm_cap)) == 1
    assert len(parse_cap(wind_cap)) == 0  # non-hydro alert filtered out

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.endswith("AR.php"):
            return httpx.Response(200, text=rss_index)
        if url.endswith("CAP_1.xml"):
            return httpx.Response(200, content=storm_cap)
        if url.endswith("CAP_2.xml"):
            return httpx.Response(200, content=wind_cap)
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        feed = await fetch_smn_alerts(client, now=now)

    assert feed["status"] == "live"
    assert len(feed["alerts"]) == 1
    assert len(alerts_for_points(feed["alerts"], [(-64.6, -31.5)])) == 1
    assert len(alerts_for_points(feed["alerts"], [(-63.0, -33.0)])) == 0
    clear_smn_cache()


@pytest.mark.anyio
async def test_open_meteo_multipoint_worst_wins_and_soil_depth() -> None:
    now_cba = datetime(2026, 12, 16, 14, 20, tzinfo=CBA_TZ)
    start = datetime(2026, 12, 13, 0, 0)
    times = [(start + timedelta(hours=i)).strftime("%Y-%m-%dT%H:%M") for i in range(96)]
    dry_precip = [0.0] * 96
    storm_precip: list[float | None] = [0.0] * 96
    storm_precip[84] = 5.0
    storm_precip[85] = 7.0
    storm_precip[86] = 8.0
    storm_precip[87] = None
    storm_precip[88] = None
    storm_precip[89] = None

    def handler(request: httpx.Request) -> httpx.Response:
        if "hourly" in str(request.url):
            return httpx.Response(
                200,
                json=[
                    {
                        "hourly": {
                            "time": times,
                            "precipitation": dry_precip,
                            "soil_moisture_0_to_1cm": [0.15] * 96,
                            "soil_moisture_9_to_27cm": [0.35] * 96,
                        }
                    },
                    {
                        "hourly": {
                            "time": times,
                            "precipitation": storm_precip,
                            "soil_moisture_0_to_1cm": [0.15] * 96,
                            "soil_moisture_9_to_27cm": [0.35] * 96,
                        }
                    },
                ],
            )
        return httpx.Response(
            200,
            json=[
                {"current": {"temperature_2m": 26.5, "weather_code": 51, "precipitation": 0.02, "cloud_cover": 80}},
                {"current": {"temperature_2m": 22.0, "weather_code": 51, "precipitation": 0.0, "cloud_cover": 40}},
            ],
        )

    cps = [{"id": "cp-alto", "name": "Alto", "lat": -31.7, "lon": -64.9}]
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        data = await fetch_weather(
            client,
            -31.5,
            -64.7,
            -31.4,
            -64.5,
            checkpoints=cps,
            now_cba=now_cba,
            upper_points=[(-31.48, -64.62)],
        )

    assert data["status"] == "live"
    assert data["rain_upper_3h_mm"] == 20.0
    assert data["forecast_next_3h_mm"] == 0.0  # max of [0.0, None] -> 0.0 from dry point
    assert data["soil_moisture"] == 0.35  # 9_to_27cm preferred over 0_to_1cm
    assert data["balneario_weather_code"] == 3
    assert data["checkpoints_weather"]["cp-alto"] == {"temp_c": 22.0, "weather_code": 2}
    # hourly_rain_upper reflects the worst point
    assert any(slot["mm"] == 8.0 for slot in data["hourly_rain_upper"])


@pytest.mark.anyio
async def test_ina_series_worst_rain_gauge_and_level_freshness() -> None:
    now_utc = datetime(2026, 12, 16, 17, 0, tzinfo=timezone.utc)

    # 1. Level series 2h old -> stale (LEVEL_LIVE_HOURS = 1.5h)
    #    Two rain gauges: Bosque Alegre 0mm (10m ago) vs Condorito 25.5mm (3h ago) -> worst wins
    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "/36828/" in url:
            return httpx.Response(
                200,
                json=[
                    {"timestart": "2026-12-16T11:00:00Z", "valor": 0.10},
                    {"timestart": "2026-12-16T15:00:00Z", "valor": 0.45},
                ],
            )
        if "/39167/" in url:
            return httpx.Response(
                200,
                json=[{"timestart": "2026-12-16T16:50:00Z", "valor": 0.0}],
            )
        if "/39130/" in url:
            return httpx.Response(
                200,
                json=[{"timestart": "2026-12-16T14:00:00Z", "valor": 25.5}],
            )
        return httpx.Response(200, json=[])

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        data = await fetch_ina_series(
            client,
            [
                {"series_id": 36828, "kind": "level", "station": "Anisacate - Santa Ana", "alert_level_m": 0.15, "danger_level_m": 0.40},
                {"series_id": 39167, "kind": "rain", "station": "Bosque Alegre"},
                {"series_id": 39130, "kind": "rain", "station": "PN Quebrada del Condorito (Achala)"},
            ],
            now_utc=now_utc,
        )

    assert data["status"] == "stale"
    assert data["value"] == 0.45
    assert data["delta_3h"] == 0.35
    assert data["alert_level_m"] == 0.15
    assert data["danger_level_m"] == 0.40
    assert data["rain_status"] == "live"
    assert data["rain_3h_mm"] == 25.5
    assert data["rain_station"] == "PN Quebrada del Condorito (Achala)"


# --- API integration tests ---


@pytest.fixture()
def api_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_file = tmp_path / "test_rios.db"
    cat_file = tmp_path / "rivers_catalog.json"
    geo_file = tmp_path / "rivers_geo.json"

    catalog = {
        "anisacate": {
            "slug": "anisacate",
            "name": "Río Anisacate",
            "valley": "Paravachasca",
            "headwater": {"lat": -31.67, "lon": -64.65, "name": "Altas Cumbres"},
            "balneario_ref": {"lat": -31.72, "lon": -64.43, "name": "Anisacate"},
            "ina_series": [
                {"series_id": 36828, "kind": "level", "station": "Anisacate - Santa Ana", "unit": "m", "alert_level_m": 0.15, "danger_level_m": 0.40}
            ],
            "checkpoints": [
                {"id": "la-serranita", "name": "La Serranita", "lat": -31.735, "lon": -64.458},
                {"id": "villa-la-bolsa", "name": "Villa La Bolsa", "lat": -31.729, "lon": -64.429},
            ],
        }
    }
    geo = {
        "anisacate": {
            "slug": "anisacate",
            "name": "Río Anisacate",
            "valley": "Paravachasca",
            "length_km": 44.42,
            "elevation_drop_m": 356.0,
            "avg_slope_m_per_km": 8.01,
            "headwater": {"name": "Altas Cumbres", "lat": -31.67, "lon": -64.65, "elevation_m": 1200.0},
            "balneario_ref": {"name": "Anisacate", "lat": -31.72, "lon": -64.43, "elevation_m": 480.0},
            "geometry": {
                "type": "LineString",
                "coordinates": [[-64.65, -31.67], [-64.55, -31.70], [-64.458, -31.735], [-64.429, -31.729]],
            },
            "elevation_profile": [
                {"km": 0.0, "lat": -31.67, "lon": -64.65, "elevation_m": 1200.0, "slope_m_per_km": 0.0}
            ],
            "checkpoints": [
                {"id": "la-serranita", "name": "La Serranita", "lat": -31.735, "lon": -64.458, "km_downstream": 19.3, "elevation_m": 531.0},
                {"id": "villa-la-bolsa", "name": "Villa La Bolsa", "lat": -31.729, "lon": -64.429, "km_downstream": 27.0, "elevation_m": 484.9},
            ],
            "hazards": [],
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

    async def fake_smn_feed(_client):
        return {"status": "live", "updated_at": now_iso, "alerts": []}

    async def fake_fetch_sources(_client, river):
        return {
            "fetched_at": now_iso,
            "weather": {
                "status": "live",
                "updated_at": now_iso,
                "rain_upper_3h_mm": 0.0,
                "rain_upper_12h_mm": 0.0,
                "rain_upper_24h_mm": 0.0,
                "rain_prev_72h_mm": 0.0,
                "forecast_next_3h_mm": 0.0,
                "forecast_next_24h_mm": 0.0,
                "soil_moisture": 0.20,
                "hourly_rain_upper": [{"time": "2026-12-16T14:00", "mm": 0.0}],
                "balneario_temp_c": 25.0,
                "balneario_weather_code": 0,
            },
            "ina": {
                "status": "live",
                "station": "Anisacate - Santa Ana",
                "value": -0.05,
                "unit": "m",
                "delta_3h": 0.0,
                "updated_at": now_iso,
                "alert_level_m": 0.15,
                "danger_level_m": 0.40,
                "rain_3h_mm": None,
                "rain_status": "unavailable",
                "rain_updated_at": None,
                "rain_station": "",
            },
        }

    monkeypatch.setattr(aggregator, "_fetch_smn_feed", fake_smn_feed)
    monkeypatch.setattr(aggregator, "_fetch_river_sources", fake_fetch_sources)

    with TestClient(app) as client:
        yield client

    aggregator.clear_cache()


def test_rivers_reports_antispam_and_self_confirm_blocked(api_client: TestClient) -> None:
    assert api_client.get("/health").json() == {"status": "ok"}

    rivers_resp = api_client.get("/api/v1/rivers")
    assert rivers_resp.status_code == 200
    r0 = rivers_resp.json()["rivers"][0]
    assert r0["slug"] == "anisacate"
    assert r0["risk_level"] == "bajo"
    assert r0["rain_level"] == "sin_lluvia"
    assert r0["has_level_sensor"] is True
    assert "irc_score" not in r0
    assert "flood_eta" not in r0
    assert [s["name"] for s in r0["sources_status"]] == ["Open-Meteo Cuenca", "Alertas SMN", "INA Alerta5"]

    # Create hazard report from IP 1 -> 201
    created = api_client.post(
        "/api/v1/reports",
        json={"river_slug": "anisacate", "checkpoint_id": "la-serranita", "report_type": "vado_cortado"},
    )
    assert created.status_code == 201
    rep = created.json()

    # Self-confirm by same IP -> 409
    self_conf = api_client.post(f"/api/v1/reports/{rep['id']}/confirm")
    assert self_conf.status_code == 409
    assert "propio aviso" in self_conf.json()["detail"]

    # Duplicate hazard report on same river by same IP -> 409
    dup_hazard = api_client.post(
        "/api/v1/reports",
        json={"river_slug": "anisacate", "checkpoint_id": "villa-la-bolsa", "report_type": "agua_turbia"},
    )
    assert dup_hazard.status_code == 409

    # Non-hazard report still allowed -> 201
    calm = api_client.post(
        "/api/v1/reports",
        json={"river_slug": "anisacate", "checkpoint_id": "villa-la-bolsa", "report_type": "guardavidas"},
    )
    assert calm.status_code == 201

    # Single reporter escalates river to precaucion (not bajo, not peligro yet)
    detail = api_client.get("/api/v1/rivers/anisacate").json()
    assert detail["risk_level"] == "precaucion"
    assert detail["active_reports_count"] == 2
    assert "reporter_hash" not in detail["active_reports"][0]


def test_sqlite_snapshot_fallback_is_fail_closed_sin_datos(
    api_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = api_client.get("/api/v1/rivers")
    assert first.status_code == 200
    assert first.json()["rivers"][0]["risk_level"] == "bajo"

    aggregator.clear_cache()

    async def failing_fetch(_client, _river):
        raise httpx.ConnectTimeout("timeout")

    monkeypatch.setattr(aggregator, "_fetch_river_sources", failing_fetch)

    fallback = api_client.get("/api/v1/rivers")
    assert fallback.status_code == 200
    r0 = fallback.json()["rivers"][0]
    # Cached SQLite weather is stale -> MUST NOT claim "bajo"
    assert r0["risk_level"] == "sin_datos"
    assert r0["rain_level"] is None
    assert r0["headline"] == NO_DATA_HEADLINE
    assert r0["ina_sensor"]["status"] == "stale"


def test_rivers_geo_integrity() -> None:
    import math
    from shapely.geometry import Point, shape

    def _hav_km(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
        r = 6371.0
        p1, p2 = math.radians(lat1), math.radians(lat2)
        dp = math.radians(lat2 - lat1)
        dl = math.radians(lon2 - lon1)
        a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
        return 2.0 * r * math.asin(min(1.0, math.sqrt(a)))

    geo_path = BACKEND_DIR / "data" / "rivers_geo.json"
    if not geo_path.exists():
        pytest.skip("data/rivers_geo.json not present")

    geo = json.loads(geo_path.read_text(encoding="utf-8"))
    catalog_path = BACKEND_DIR / "data" / "rivers_catalog.json"
    catalog = json.loads(catalog_path.read_text(encoding="utf-8")) if catalog_path.exists() else {}
    registry_path = BACKEND_DIR / "data" / "cordoba_stations_registry.json"
    registry = json.loads(registry_path.read_text(encoding="utf-8")) if registry_path.exists() else {}

    assert len(geo) == 6
    forbidden_phones = {"3547458628", "3546431913"}

    for slug, river in geo.items():
        geom = shape(river["geometry"])
        assert geom.is_valid, f"{slug} invalid geometry"
        coords = river["geometry"]["coordinates"]
        assert len(coords) >= 2

        # No vertex-to-vertex jump > 1.0 km
        for i in range(1, len(coords)):
            seg_km = _hav_km(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1])
            assert seg_km <= 1.0, f"{slug} segment {i - 1}->{i} jump {seg_km:.3f} km > 1.0 km"

        assert river["headwater"]["elevation_m"] >= river["balneario_ref"]["elevation_m"]
        profile = river["elevation_profile"]
        assert profile[0]["elevation_m"] >= profile[-1]["elevation_m"]

        # Basin polygon must contain both headwater and geometry[0]
        basin_poly = river.get("basin_polygon")
        assert basin_poly is not None, f"{slug} missing basin_polygon"
        basin = shape(basin_poly)
        assert basin.is_valid, f"{slug} invalid basin_polygon"
        hw_pt = Point(river["headwater"]["lon"], river["headwater"]["lat"])
        g0_pt = Point(coords[0][0], coords[0][1])
        assert basin.contains(hw_pt), f"{slug} basin_polygon does not contain headwater"
        assert basin.contains(g0_pt), f"{slug} basin_polygon does not contain geometry[0]"

        # Burned area 3-year sum must match rounded sum of annual figures
        burned = river.get("burned_area_stats") or {}
        years = burned.get("years") or {}
        assert burned.get("burned_ha_3y") == round(sum(float(v) for v in years.values()), 1), (
            f"{slug} burned_ha_3y mismatch: {burned}"
        )

        # Checkpoints sorted ascending by km_downstream, no RN5 typo, valid BBVV phone
        kms: list[float] = []
        for cp in river["checkpoints"]:
            assert cp["lat"] is not None and cp["lon"] is not None and cp["km_downstream"] is not None
            kms.append(cp["km_downstream"])
            assert "rn5" not in cp["id"].lower() and "rn5" not in cp["name"].lower(), (
                f"{slug} checkpoint has RN5 typo: {cp['id']} / {cp['name']}"
            )
            nb = cp.get("nearest_bomberos") or {}
            phone = str(nb.get("phone") or "")
            for bad_phone in forbidden_phones:
                assert bad_phone not in phone, f"{slug}/{cp['id']} has forbidden BBVV phone {bad_phone}"
        assert kms == sorted(kms), f"{slug} checkpoints not sorted ascending by km_downstream: {kms}"
        assert all(kms[i] < kms[i + 1] for i in range(len(kms) - 1)), (
            f"{slug} checkpoints not strictly increasing: {kms}"
        )

        if slug in catalog:
            cat_cp_ids = [c["id"] for c in catalog[slug]["checkpoints"]]
            geo_cp_ids = [c["id"] for c in river["checkpoints"]]
            assert cat_cp_ids == geo_cp_ids, f"{slug} catalog checkpoint order {cat_cp_ids} != geo {geo_cp_ids}"

        for hz in river["hazards"]:
            assert hz["lat"] is not None and hz["lon"] is not None and hz["km_downstream"] is not None

    for st in registry.get("fire_stations_bbvv") or []:
        phone = str(st.get("phone") or "")
        for bad_phone in forbidden_phones:
            assert bad_phone not in phone, f"Registry BBVV {st.get('code')} has forbidden phone {bad_phone}"


def test_weighted_hazard_scoring_decay_ip_cap_and_physical_corroboration() -> None:
    now = datetime(2026, 12, 17, 15, 0, tzinfo=timezone.utc)
    cps = [{"id": "la-serranita"}, {"id": "villa-la-bolsa"}]

    # 1. Single fresh agua_turbia -> river precaucion AND checkpoint precaucion (never peligro)
    single_rep = [
        {
            "checkpoint_id": "la-serranita",
            "report_type": "agua_turbia",
            "created_at": (now - timedelta(minutes=10)).isoformat(),
            "last_confirmed_at": (now - timedelta(minutes=10)).isoformat(),
            "participant_identities": [("ip1", "c1")],
        }
    ]
    res_single = compute_risk(
        weather_live=True,
        rain_upper_3h_mm=0.0,
        rain_upper_12h_mm=0.0,
        forecast_next_3h_mm=0.0,
        active_reports=single_rep,
        smn_alerts=[],
        now=now,
    )
    assert res_single["risk_level"] == "precaucion"
    cp_levels = compute_checkpoint_alert_levels(
        cps, single_rep, now=now, has_physical_caution=res_single["has_physical_caution"]
    )
    assert cp_levels == {"la-serranita": "precaucion", "villa-la-bolsa": "none"}

    # 2. Single fresh agua_turbia + upper rain >= 8 mm/3h -> physical corroboration escalates to peligro
    res_rain = compute_risk(
        weather_live=True,
        rain_upper_3h_mm=9.5,
        rain_upper_12h_mm=10.0,
        forecast_next_3h_mm=0.0,
        active_reports=single_rep,
        smn_alerts=[],
        now=now,
    )
    assert res_rain["risk_level"] == "peligro"
    cp_levels_rain = compute_checkpoint_alert_levels(
        cps, single_rep, now=now, has_physical_caution=res_rain["has_physical_caution"]
    )
    assert cp_levels_rain == {"la-serranita": "peligro", "villa-la-bolsa": "none"}

    # 3. Same IP with 2 distinct clients -> capped at 1.25 -> precaucion
    same_ip_reps = [
        {
            "checkpoint_id": "la-serranita",
            "report_type": "vado_cortado",
            "created_at": (now - timedelta(minutes=5)).isoformat(),
            "last_confirmed_at": (now - timedelta(minutes=5)).isoformat(),
            "participant_identities": [("ip-shared", "c1"), ("ip-shared", "c2")],
        }
    ]
    res_same_ip = compute_risk(
        weather_live=True,
        rain_upper_3h_mm=0.0,
        rain_upper_12h_mm=0.0,
        forecast_next_3h_mm=0.0,
        active_reports=same_ip_reps,
        smn_alerts=[],
        now=now,
    )
    assert res_same_ip["risk_level"] == "precaucion"

    # 4. corriente_fuerte needs 3 distinct IPs to reach peligro (2 stays precaucion)
    two_corriente = [
        {
            "checkpoint_id": "la-serranita",
            "report_type": "corriente_fuerte",
            "created_at": (now - timedelta(minutes=10)).isoformat(),
            "last_confirmed_at": (now - timedelta(minutes=10)).isoformat(),
            "participant_identities": [("ip1", "c1"), ("ip2", "c2")],
        }
    ]
    assert (
        compute_risk(
            weather_live=True,
            rain_upper_3h_mm=0.0,
            rain_upper_12h_mm=0.0,
            forecast_next_3h_mm=0.0,
            active_reports=two_corriente,
            smn_alerts=[],
            now=now,
        )["risk_level"]
        == "precaucion"
    )
    three_corriente = [
        {
            "checkpoint_id": "la-serranita",
            "report_type": "corriente_fuerte",
            "created_at": (now - timedelta(minutes=10)).isoformat(),
            "last_confirmed_at": (now - timedelta(minutes=10)).isoformat(),
            "participant_identities": [("ip1", "c1"), ("ip2", "c2"), ("ip3", "c3")],
        }
    ]
    assert (
        compute_risk(
            weather_live=True,
            rain_upper_3h_mm=0.0,
            rain_upper_12h_mm=0.0,
            forecast_next_3h_mm=0.0,
            active_reports=three_corriente,
            smn_alerts=[],
            now=now,
        )["risk_level"]
        == "peligro"
    )

    # 5. Freshness decay: 2 distinct IPs aged 75 min without new confirmations drop from peligro to precaucion
    stale_two = [
        {
            "checkpoint_id": "la-serranita",
            "report_type": "vado_cortado",
            "created_at": (now - timedelta(minutes=75)).isoformat(),
            "last_confirmed_at": (now - timedelta(minutes=75)).isoformat(),
            "participant_identities": [("ip1", "c1"), ("ip2", "c2")],
        }
    ]
    assert (
        compute_risk(
            weather_live=True,
            rain_upper_3h_mm=0.0,
            rain_upper_12h_mm=0.0,
            forecast_next_3h_mm=0.0,
            active_reports=stale_two,
            smn_alerts=[],
            now=now,
        )["risk_level"]
        == "precaucion"
    )


def test_reports_ttl_merge_moderation_shared_wifi_and_ordering(
    api_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("RIOS_TRUST_PROXY", "1")

    # 1. Soft-strip moderation: offensive note is stripped without blocking the hazard alert
    r_mod = api_client.post(
        "/api/v1/reports",
        headers={"X-Forwarded-For": "203.0.113.1", "X-Client-Id": "client-one-1111"},
        json={
            "river_slug": "anisacate",
            "checkpoint_id": "la-serranita",
            "report_type": "agua_turbia",
            "note": "son todos pelotudos en el rio",
        },
    )
    assert r_mod.status_code == 201
    mod_data = r_mod.json()
    assert mod_data["note"] is None
    assert mod_data["note_moderated"] is True
    assert mod_data["moderation_notice"]
    assert mod_data["merged_into_existing"] is False

    # Check differentiated TTL (~120 min for agua_turbia)
    ttl_min = (
        datetime.fromisoformat(mod_data["expires_at"])
        - datetime.fromisoformat(mod_data["created_at"])
    ).total_seconds() / 60.0
    assert 119.0 <= ttl_min <= 121.0

    # Single report -> river & spot are precaucion (NOT peligro)
    detail1 = api_client.get("/api/v1/rivers/anisacate").json()
    assert detail1["risk_level"] == "precaucion"
    cp1 = next(c for c in detail1["checkpoints"] if c["id"] == "la-serranita")
    assert cp1["alert_level"] == "precaucion"

    # 2. Shared WiFi (same IP, different X-Client-Id) can confirm without 409, but stays precaucion
    r_wifi = api_client.post(
        f"/api/v1/reports/{mod_data['id']}/confirm",
        headers={"X-Forwarded-For": "203.0.113.1", "X-Client-Id": "client-two-2222"},
    )
    assert r_wifi.status_code == 200
    assert r_wifi.json()["confirmations"] == 2
    detail_wifi = api_client.get("/api/v1/rivers/anisacate").json()
    assert detail_wifi["risk_level"] == "precaucion"

    # 3. Different IP posting identical report without note auto-merges into +1 confirmation -> peligro!
    r_merge = api_client.post(
        "/api/v1/reports",
        headers={"X-Forwarded-For": "203.0.113.2", "X-Client-Id": "client-three-3333"},
        json={
            "river_slug": "anisacate",
            "checkpoint_id": "la-serranita",
            "report_type": "agua_turbia",
        },
    )
    assert r_merge.status_code == 201
    merged = r_merge.json()
    assert merged["id"] == mod_data["id"]
    assert merged["confirmations"] == 3
    assert merged["merged_into_existing"] is True

    detail2 = api_client.get("/api/v1/rivers/anisacate").json()
    assert detail2["risk_level"] == "peligro"
    cp2 = next(c for c in detail2["checkpoints"] if c["id"] == "la-serranita")
    assert cp2["alert_level"] == "peligro"

    # 4. tranquilo has 45 min TTL, deduplicates, and cannot push hazard reports below it in ordering
    r_calm = api_client.post(
        "/api/v1/reports",
        headers={"X-Forwarded-For": "203.0.113.9", "X-Client-Id": "client-calm-9999"},
        json={
            "river_slug": "anisacate",
            "checkpoint_id": "la-serranita",
            "report_type": "tranquilo",
            "note": "acá en la orilla está calma",
        },
    )
    assert r_calm.status_code == 201
    calm_data = r_calm.json()
    calm_ttl = (
        datetime.fromisoformat(calm_data["expires_at"])
        - datetime.fromisoformat(calm_data["created_at"])
    ).total_seconds() / 60.0
    assert 44.0 <= calm_ttl <= 46.0

    # Duplicate tranquilo from same client -> 409
    r_calm_dup = api_client.post(
        "/api/v1/reports",
        headers={"X-Forwarded-For": "203.0.113.9", "X-Client-Id": "client-calm-9999"},
        json={
            "river_slug": "anisacate",
            "checkpoint_id": "la-serranita",
            "report_type": "tranquilo",
            "note": "otra vez tranquilo",
        },
    )
    assert r_calm_dup.status_code == 409

    # Hazard report remains ordered BEFORE tranquilo even though tranquilo is newer
    detail3 = api_client.get("/api/v1/rivers/anisacate").json()
    assert detail3["risk_level"] == "peligro"
    assert detail3["active_reports"][0]["report_type"] == "agua_turbia"


def test_confirm_rate_limit_and_legacy_db_migration(
    api_client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import asyncio
    import sqlite3

    # Legacy DB migration test (pre-existing schema without last_confirmed_at / ip_hash / confirmed_at)
    legacy_db = tmp_path / "legacy.db"
    conn = sqlite3.connect(legacy_db)
    conn.executescript(
        """
        CREATE TABLE reports (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            river_slug TEXT NOT NULL,
            checkpoint_id TEXT NOT NULL,
            report_type TEXT NOT NULL,
            note TEXT,
            confirmations INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            reporter_hash TEXT NOT NULL
        );
        CREATE TABLE report_confirmations (
            report_id INTEGER NOT NULL,
            reporter_hash TEXT NOT NULL,
            PRIMARY KEY (report_id, reporter_hash)
        );
        """
    )
    conn.close()
    asyncio.run(init_db(legacy_db))

    conn2 = sqlite3.connect(legacy_db)
    rep_cols = {r[1] for r in conn2.execute("PRAGMA table_info(reports)").fetchall()}
    conf_cols = {r[1] for r in conn2.execute("PRAGMA table_info(report_confirmations)").fetchall()}
    conn2.close()
    assert {"last_confirmed_at", "ip_hash"}.issubset(rep_cols)
    assert {"ip_hash", "confirmed_at"}.issubset(conf_cols)

    # Confirm rate-limit test (15 confirms per client within 15 min)
    monkeypatch.setenv("RIOS_TRUST_PROXY", "1")
    created = api_client.post(
        "/api/v1/reports",
        headers={"X-Forwarded-For": "198.51.100.1", "X-Client-Id": "creator-11111111"},
        json={
            "river_slug": "anisacate",
            "checkpoint_id": "villa-la-bolsa",
            "report_type": "corriente_fuerte",
        },
    ).json()

    # Create 16 distinct reports from other clients so one confirmer hits the 15/15m limit
    report_ids = [created["id"]]
    for idx in range(15):
        resp = api_client.post(
            "/api/v1/reports",
            headers={
                "X-Forwarded-For": f"198.51.100.{idx + 10}",
                "X-Client-Id": f"creator-{idx + 10:08d}",
            },
            json={
                "river_slug": "anisacate",
                "checkpoint_id": "villa-la-bolsa",
                "report_type": "guardavidas",
                "note": f"guardavidas puesto {idx}",
            },
        )
        assert resp.status_code == 201
        report_ids.append(resp.json()["id"])

    for idx in range(15):
        c_resp = api_client.post(
            f"/api/v1/reports/{report_ids[idx]}/confirm",
            headers={"X-Forwarded-For": "198.51.100.99", "X-Client-Id": "spam-confirmer-1"},
        )
        assert c_resp.status_code == 200

    blocked = api_client.post(
        f"/api/v1/reports/{report_ids[15]}/confirm",
        headers={"X-Forwarded-For": "198.51.100.99", "X-Client-Id": "spam-confirmer-1"},
    )
    assert blocked.status_code == 429


def test_parse_cors_origins() -> None:
    from app.main import DEFAULT_CORS_ORIGINS, parse_cors_origins

    assert parse_cors_origins(None) == DEFAULT_CORS_ORIGINS
    assert parse_cors_origins("   ,  ") == DEFAULT_CORS_ORIGINS
    assert parse_cors_origins(
        " https://caudal.vercel.app/ , http://localhost:3000/ , "
    ) == ["https://caudal.vercel.app", "http://localhost:3000"]
