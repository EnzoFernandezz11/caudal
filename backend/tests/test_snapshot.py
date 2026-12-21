from __future__ import annotations

import asyncio
import gzip
import json
import sqlite3
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.db import init_db  # noqa: E402
from app.main import app  # noqa: E402
from app.routers import rivers as rivers_router  # noqa: E402
from app.services import aggregator, snapshot  # noqa: E402
from app.sources.smn_cap import clear_smn_cache  # noqa: E402


def _write_minimal_catalog(tmp_path: Path) -> tuple[Path, Path]:
    cat_file = tmp_path / "catalog.json"
    geo_file = tmp_path / "geo.json"
    catalog = {
        "anisacate": {
            "slug": "anisacate",
            "name": "Río Anisacate",
            "valley": "Valle de Paravachasca",
            "headwater": {"lat": -31.65, "lon": -64.65, "name": "Cabecera"},
            "balneario_ref": {"lat": -31.72, "lon": -64.43, "name": "Villa La Bolsa"},
            "ina_series": [
                {
                    "series_id": 36828,
                    "station": "Anisacate - Santa Ana",
                    "kind": "level",
                    "unit": "m",
                    "alert_level_m": 0.15,
                    "danger_level_m": 0.40,
                }
            ],
            "checkpoints": [
                {"id": "la-serranita", "name": "La Serranita", "lat": -31.73, "lon": -64.46},
                {"id": "villa-la-bolsa", "name": "Villa La Bolsa", "lat": -31.72, "lon": -64.43},
            ],
        }
    }
    geo = {
        "anisacate": {
            "length_km": 40.0,
            "elevation_drop_m": 900.0,
            "avg_slope_m_per_km": 22.5,
            "geometry": {
                "type": "LineString",
                "coordinates": [[-64.65, -31.65], [-64.43, -31.72]],
            },
            "basin_polygon": {
                "type": "Polygon",
                "coordinates": [
                    [
                        [-64.75, -31.55],
                        [-64.35, -31.55],
                        [-64.35, -31.80],
                        [-64.75, -31.80],
                        [-64.75, -31.55],
                    ]
                ],
            },
            "headwater": {"name": "Cabecera", "lat": -31.65, "lon": -64.65, "elevation_m": 1380.0},
            "balneario_ref": {"name": "Villa La Bolsa", "lat": -31.72, "lon": -64.43, "elevation_m": 485.0},
            "elevation_profile": [
                {"km": 0.0, "elevation_m": 1380.0, "lat": -31.65, "lon": -64.65, "slope_m_per_km": 22.5},
                {"km": 40.0, "elevation_m": 485.0, "lat": -31.72, "lon": -64.43, "slope_m_per_km": 10.0},
            ],
            "checkpoints": [
                {"id": "la-serranita", "name": "La Serranita", "lat": -31.73, "lon": -64.46, "km_downstream": 18.0, "elevation_m": 550.0},
                {"id": "villa-la-bolsa", "name": "Villa La Bolsa", "lat": -31.72, "lon": -64.43, "km_downstream": 27.0, "elevation_m": 485.0},
            ],
            "hazards": [],
        }
    }
    cat_file.write_text(json.dumps(catalog), encoding="utf-8")
    geo_file.write_text(json.dumps(geo), encoding="utf-8")
    return cat_file, geo_file


def _live_sources_payload(now_iso: str) -> dict[str, Any]:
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


@pytest.fixture
def snap_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    db_file = tmp_path / "snap_test.db"
    cat_file, geo_file = _write_minimal_catalog(tmp_path)
    monkeypatch.setenv("RIOS_DB_PATH", str(db_file))
    monkeypatch.setenv("RIOS_CATALOG_PATH", str(cat_file))
    monkeypatch.setenv("RIOS_GEO_PATH", str(geo_file))
    monkeypatch.delenv("RIOS_ADMIN_TOKEN", raising=False)
    monkeypatch.delenv("RIOS_TRUST_PROXY", raising=False)
    monkeypatch.delenv("RIOS_SIMULATION_NOW", raising=False)
    monkeypatch.delenv("RIOS_SIMULATION_STATE_URL", raising=False)
    rivers_router._last_manual_refresh = 0.0
    clear_smn_cache()
    aggregator.clear_cache()

    now_iso = datetime.now(timezone.utc).isoformat()

    async def fake_smn_feed(_client: Any) -> dict[str, Any]:
        return {
            "status": "live",
            "updated_at": now_iso,
            "alerts": [
                {
                    "event": "Tormenta",
                    "level": "amarillo",
                    "headline": "Alerta amarilla por tormentas",
                    "description": "Tormentas aisladas",
                    "effective": now_iso,
                    "expires": now_iso,
                    "polygons": [
                        [
                            [-64.8, -31.5],
                            [-64.3, -31.5],
                            [-64.3, -31.85],
                            [-64.8, -31.85],
                            [-64.8, -31.5],
                        ]
                    ],
                }
            ],
        }

    async def fake_fetch_sources(_client: Any, _river: dict[str, Any]) -> dict[str, Any]:
        return _live_sources_payload(now_iso)

    monkeypatch.setattr(aggregator, "_fetch_smn_feed", fake_smn_feed)
    monkeypatch.setattr(aggregator, "_fetch_river_sources", fake_fetch_sources)
    yield db_file
    aggregator.clear_cache()


def test_alerts_for_basin_not_called_on_gets_and_report_rebuilds(
    snap_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = 0
    orig_alerts_for_basin = aggregator.alerts_for_basin

    def counting_alerts_for_basin(*args: Any, **kwargs: Any) -> list[dict[str, Any]]:
        nonlocal calls
        calls += 1
        return orig_alerts_for_basin(*args, **kwargs)

    monkeypatch.setattr(aggregator, "alerts_for_basin", counting_alerts_for_basin)

    with TestClient(app) as client:
        r0 = client.get("/api/v1/rivers")
        assert r0.status_code == 200
        assert r0.json()["rivers"][0]["weather_alert"]["level"] == "amarillo"
        assert calls == 1  # computed once during the SMN fetch

        calls = 0
        for _ in range(10):
            assert client.get("/api/v1/rivers").status_code == 200
            assert client.get("/api/v1/rivers/anisacate").status_code == 200
        assert calls == 0

        # Report creation rebuilds snapshot without re-running Shapely
        created = client.post(
            "/api/v1/reports",
            json={
                "river_slug": "anisacate",
                "checkpoint_id": "la-serranita",
                "report_type": "agua_turbia",
            },
        )
        assert created.status_code == 201
        assert client.get("/api/v1/rivers/anisacate").status_code == 200
        assert calls == 0


def test_report_appears_on_next_get_and_disappears_after_expiry_rebuild(
    snap_env: Path,
) -> None:
    with TestClient(app) as client:
        before = client.get("/api/v1/rivers/anisacate")
        assert before.status_code == 200
        assert before.json()["active_reports"] == []
        etag_before = before.headers["etag"]

        created = client.post(
            "/api/v1/reports",
            headers={"X-Client-Id": "poster-11111111"},
            json={
                "river_slug": "anisacate",
                "checkpoint_id": "la-serranita",
                "report_type": "vado_cortado",
                "note": "sube rapido",
            },
        )
        assert created.status_code == 201
        report_id = created.json()["id"]

        after = client.get("/api/v1/rivers/anisacate")
        assert after.status_code == 200
        assert after.headers["etag"] != etag_before
        assert [r["id"] for r in after.json()["active_reports"]] == [report_id]

        # Confirming updates snapshot + ETag immediately
        etag_created = after.headers["etag"]
        confirmed = client.post(
            f"/api/v1/reports/{report_id}/confirm",
            headers={"X-Client-Id": "confirmer-22222222"},
        )
        assert confirmed.status_code == 200
        after_confirm = client.get("/api/v1/rivers/anisacate")
        assert after_confirm.headers["etag"] != etag_created
        assert after_confirm.json()["active_reports"][0]["confirmations"] == 2

        # Expire the report in SQLite and rebuild snapshot -> disappears
        past = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
        conn = sqlite3.connect(snap_env)
        conn.execute("UPDATE reports SET expires_at = ? WHERE id = ?", (past, report_id))
        conn.commit()
        conn.close()

        asyncio.run(snapshot.rebuild_snapshot())

        after_expiry = client.get("/api/v1/rivers/anisacate")
        assert after_expiry.status_code == 200
        assert after_expiry.json()["active_reports"] == []


def test_refresh_failure_keeps_last_snapshot_and_marks_stale_on_source_outage(
    snap_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with TestClient(app) as client:
        first = client.get("/api/v1/rivers")
        assert first.status_code == 200
        etag_live = first.headers["etag"]
        assert first.json()["rivers"][0]["ina_sensor"]["status"] == "live"

        # 1. Unhandled exception inside refresh_all_rivers keeps the exact last snapshot
        orig_refresh = aggregator.refresh_all_rivers

        async def crashing_refresh(**_kwargs: Any) -> dict[str, Any]:
            raise RuntimeError("unexpected crash")

        monkeypatch.setattr(aggregator, "refresh_all_rivers", crashing_refresh)
        ok = asyncio.run(snapshot.run_refresh_once())
        assert ok is False

        still_served = client.get("/api/v1/rivers")
        assert still_served.status_code == 200
        assert still_served.headers["etag"] == etag_live

        # 2. Source outage during normal refresh marks cached data as stale (fail-closed)
        monkeypatch.setattr(aggregator, "refresh_all_rivers", orig_refresh)

        async def failing_sources(_client: Any, _river: dict[str, Any]) -> dict[str, Any]:
            raise httpx.ConnectTimeout("timeout")

        async def failing_smn(_client: Any) -> dict[str, Any]:
            return {"status": "unavailable", "updated_at": None, "alerts": []}

        monkeypatch.setattr(aggregator, "_fetch_river_sources", failing_sources)
        monkeypatch.setattr(aggregator, "_fetch_smn_feed", failing_smn)
        ok2 = asyncio.run(snapshot.run_refresh_once())
        assert ok2 is True

        stale = client.get("/api/v1/rivers")
        assert stale.status_code == 200
        r0 = stale.json()["rivers"][0]
        assert r0["ina_sensor"]["status"] == "stale"
        assert r0["risk_level"] == "sin_datos"
        assert r0["weather_alert"] is None


def test_etag_304_gzip_cache_control_and_404(snap_env: Path) -> None:
    with TestClient(app) as client:
        # Request gzip explicitly (bypass automatic decompression by reading raw headers/stream)
        r_gz = client.get("/api/v1/rivers", headers={"Accept-Encoding": "gzip"})
        assert r_gz.status_code == 200
        assert r_gz.headers.get("content-encoding") == "gzip"
        assert r_gz.headers.get("cache-control") == "public, max-age=15, stale-while-revalidate=60"
        assert "Accept-Encoding" in r_gz.headers.get("vary", "")
        etag = r_gz.headers["etag"]
        assert etag.startswith('"') and etag.endswith('"')
        # Ensure underlying snapshot bytes decompress to valid JSON matching response
        cur = snapshot.get_current_snapshot()
        assert cur is not None
        assert json.loads(gzip.decompress(cur.list_gzip)) == r_gz.json()

        # Uncompressed when client asks for identity
        r_plain = client.get("/api/v1/rivers", headers={"Accept-Encoding": "identity"})
        assert r_plain.status_code == 200
        assert r_plain.headers.get("content-encoding") is None
        assert r_plain.json() == r_gz.json()

        # 304 Not Modified on matching ETag (list + detail + weak ETag)
        r_304 = client.get("/api/v1/rivers", headers={"If-None-Match": etag})
        assert r_304.status_code == 304
        assert r_304.content == b""
        assert r_304.headers["etag"] == etag

        r_det_304 = client.get("/api/v1/rivers/anisacate", headers={"If-None-Match": f"W/{etag}"})
        assert r_det_304.status_code == 304

        # Unknown slug still returns 404 even if If-None-Match matches
        r_404 = client.get("/api/v1/rivers/no-existe", headers={"If-None-Match": etag})
        assert r_404.status_code == 404


def test_cold_start_from_sqlite_and_503_when_empty(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_file = tmp_path / "cold.db"
    cat_file, geo_file = _write_minimal_catalog(tmp_path)
    monkeypatch.setenv("RIOS_DB_PATH", str(db_file))
    monkeypatch.setenv("RIOS_CATALOG_PATH", str(cat_file))
    monkeypatch.setenv("RIOS_GEO_PATH", str(geo_file))
    clear_smn_cache()
    aggregator.clear_cache()

    async def slow_refresh(**_kwargs: Any) -> dict[str, Any]:
        await asyncio.sleep(5.0)
        return {"updated_at": datetime.now(timezone.utc).isoformat(), "rivers": []}

    monkeypatch.setattr(aggregator, "refresh_all_rivers", slow_refresh)
    monkeypatch.setattr(snapshot, "COLD_START_TIMEOUT_SECONDS", 0.05)

    # 1. Empty DB + slow refresh -> 503 with Retry-After
    with TestClient(app) as client:
        r_503 = client.get("/api/v1/rivers")
        assert r_503.status_code == 503
        assert "retry-after" in r_503.headers

    # 2. Seed SQLite river_snapshots -> serves immediately from second 0 despite slow refresh
    now_iso = datetime.now(timezone.utc).isoformat()
    payload = _live_sources_payload(now_iso)
    asyncio.run(init_db(db_file))
    conn = sqlite3.connect(db_file)
    conn.execute(
        """
        INSERT INTO river_snapshots (
            river_slug, fetched_at, irc_score, risk_level,
            rain_upper_3h, rain_upper_12h, ina_level_m,
            ina_delta_3h, glofas_ratio, payload_json
        ) VALUES (?, ?, 0, 'bajo', 0.0, 0.0, -0.05, 0.0, NULL, ?)
        """,
        ("anisacate", now_iso, json.dumps({"weather": payload["weather"], "ina": payload["ina"]})),
    )
    conn.commit()
    conn.close()
    aggregator.clear_cache()

    with TestClient(app) as client:
        t0 = time.monotonic()
        r_cold = client.get("/api/v1/rivers")
        elapsed = time.monotonic() - t0
        assert r_cold.status_code == 200
        assert elapsed < 1.0
        assert r_cold.json()["rivers"][0]["ina_sensor"]["status"] == "stale"

    aggregator.clear_cache()


def test_admin_refresh_nonblocking_token_and_cooldown(
    snap_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("RIOS_ADMIN_TOKEN", "secret-token")

    with TestClient(app) as client:
        assert client.get("/api/v1/rivers").status_code == 200

        async def slow_refresh(**_kwargs: Any) -> dict[str, Any]:
            await asyncio.sleep(2.0)
            return {"updated_at": datetime.now(timezone.utc).isoformat(), "rivers": []}

        monkeypatch.setattr(aggregator, "refresh_all_rivers", slow_refresh)

        assert client.post("/api/v1/admin/refresh").status_code == 401
        assert client.post("/api/v1/admin/refresh", headers={"X-Admin-Token": "wrong"}).status_code == 401

        t0 = time.monotonic()
        ok = client.post("/api/v1/admin/refresh", headers={"X-Admin-Token": "secret-token"})
        elapsed = time.monotonic() - t0
        assert ok.status_code == 200
        assert elapsed < 0.5  # non-blocking

        # Cooldown enforced
        blocked = client.post("/api/v1/admin/refresh", headers={"X-Admin-Token": "secret-token"})
        assert blocked.status_code == 429


def test_concurrent_cold_start_single_flight_without_lifespan(
    snap_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = 0
    orig_refresh = aggregator.refresh_all_rivers

    async def counting_refresh(**kwargs: Any) -> dict[str, Any]:
        nonlocal calls
        calls += 1
        return await orig_refresh(**kwargs)

    monkeypatch.setattr(aggregator, "refresh_all_rivers", counting_refresh)

    async def run() -> None:
        await init_db(snap_env)
        snaps = await asyncio.gather(*[snapshot.get_snapshot() for _ in range(5)])
        assert all(s is not None for s in snaps)
        assert len({s.etag for s in snaps if s is not None}) == 1
        assert calls == 1

    asyncio.run(run())
