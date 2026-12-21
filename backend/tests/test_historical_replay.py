"""Full end-to-end historical scenario replay tests using WireMock-style mock server over ASGI."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.db import init_db  # noqa: E402
from app.main import app  # noqa: E402
from app.services import aggregator  # noqa: E402
from app.sources.smn_cap import clear_smn_cache  # noqa: E402
from scripts import mock_sources_server  # noqa: E402


async def _run_scenario_step(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    scenario: str,
    step: str,
    *,
    clear_db: bool = True,
) -> dict:
    db_file = tmp_path / "replay.db"
    if clear_db and db_file.exists():
        db_file.unlink()
    await init_db(db_file)
    monkeypatch.setenv("RIOS_DB_PATH", str(db_file))
    monkeypatch.delenv("RIOS_CATALOG_PATH", raising=False)
    monkeypatch.delenv("RIOS_GEO_PATH", raising=False)
    for k, v in mock_sources_server.simulation_env("http://mocksim:8099").items():
        monkeypatch.setenv(k, v)

    monkeypatch.delenv("RIOS_SIMULATION_NOW", raising=False)
    st = mock_sources_server._load_scenario(scenario, step)
    monkeypatch.setenv("RIOS_SIMULATION_NOW", st["data"]["now_utc"])
    clear_smn_cache()
    aggregator.clear_cache()

    transport = httpx.ASGITransport(app=mock_sources_server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://mocksim:8099") as sim_client:
        return await aggregator.refresh_all_rivers(db_path=db_file, client=sim_client)


@pytest.mark.anyio
async def test_replay_crecida_serrana_achala_2025_all_timesteps(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for step in ("t0_inicio", "t1_pico", "t2_bajante"):
        payload = await _run_scenario_step(tmp_path, monkeypatch, "crecida_serrana_achala_2025", step)
        expected = mock_sources_server._active()["expected_risk"]
        got = {r["slug"]: r["risk_level"] for r in payload["rivers"]}
        assert got == expected, f"Mismatch at {step}: got={got}, expected={expected}"

        if step == "t1_pico":
            san = next(r for r in payload["rivers"] if r["slug"] == "san-antonio")
            assert san["primary_gauge"]["discharge_ls"] == 42500.0
            assert san["matteo_community"]["hail_reported"] is True
            assert len(san["route_alerts"]) >= 1
        if step == "t2_bajante":
            san = next(r for r in payload["rivers"] if r["slug"] == "san-antonio")
            assert san["primary_gauge"]["delta_3h"] < 0
            assert san["primary_gauge"]["excess_24h"] >= 0.40
            assert san["risk_level"] == "peligro"


@pytest.mark.anyio
async def test_replay_tormenta_localizada_quebrada(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    payload = await _run_scenario_step(tmp_path, monkeypatch, "tormenta_localizada_quebrada", "default")
    expected = mock_sources_server._active()["expected_risk"]
    got = {r["slug"]: r["risk_level"] for r in payload["rivers"]}
    assert got == expected
    sr = next(r for r in payload["rivers"] if r["slug"] == "santa-rosa")
    assert sr["rain_upper_3h_mm"] >= 20.0


@pytest.mark.anyio
async def test_replay_cuenca_quemada_lluvia_moderada(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    payload = await _run_scenario_step(tmp_path, monkeypatch, "cuenca_quemada_lluvia_moderada", "default")
    expected = mock_sources_server._active()["expected_risk"]
    got = {r["slug"]: r["risk_level"] for r in payload["rivers"]}
    assert got == expected
    lr = next(r for r in payload["rivers"] if r["slug"] == "los-reartes")
    assert lr["basin_context"]["burned_pct_upper"] >= 5.0


@pytest.mark.anyio
async def test_replay_dia_seco_con_glitches_zero_false_peligro(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    payload = await _run_scenario_step(tmp_path, monkeypatch, "dia_seco_con_glitches", "default")
    expected = mock_sources_server._active()["expected_risk"]
    got = {r["slug"]: r["risk_level"] for r in payload["rivers"]}
    assert got == expected
    assert "peligro" not in got.values()
    cosq = next(r for r in payload["rivers"] if r["slug"] == "cosquin")
    assert cosq["primary_gauge"]["value_m"] == 1.16


@pytest.mark.anyio
async def test_replay_caida_parcial_y_total_fail_closed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Step 1: partial outage -> APRHI + Open-Meteo sustain all 6 rivers in "bajo" & populate SQLite snapshot
    partial = await _run_scenario_step(
        tmp_path, monkeypatch, "caida_parcial_y_total", "partial_outage", clear_db=True
    )
    assert {r["slug"]: r["risk_level"] for r in partial["rivers"]} == mock_sources_server._active()["expected_risk"]

    # Step 2: total outage against SAME SQLite db -> cached stale data must NEVER produce "bajo"; all "sin_datos"
    total = await _run_scenario_step(
        tmp_path, monkeypatch, "caida_parcial_y_total", "total_outage", clear_db=False
    )
    assert {r["slug"]: r["risk_level"] for r in total["rivers"]} == mock_sources_server._active()["expected_risk"]


def test_http_api_contract_over_historical_replay(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify full FastAPI /api/v1/rivers & /api/v1/rivers/{slug} contract against mock scenario."""
    db_file = tmp_path / "api_replay.db"
    monkeypatch.setenv("RIOS_DB_PATH", str(db_file))
    for k, v in mock_sources_server.simulation_env("http://mocksim:8099").items():
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("RIOS_SIMULATION_NOW", raising=False)
    st = mock_sources_server._load_scenario("crecida_serrana_achala_2025", "t1_pico")
    monkeypatch.setenv("RIOS_SIMULATION_NOW", st["data"]["now_utc"])
    clear_smn_cache()
    aggregator.clear_cache()

    transport = httpx.ASGITransport(app=mock_sources_server.app)
    orig_refresh = aggregator.refresh_all_rivers

    async def _sim_refresh(**kwargs):
        async with httpx.AsyncClient(transport=transport, base_url="http://mocksim:8099") as sim_client:
            return await orig_refresh(client=sim_client, **kwargs)

    monkeypatch.setattr(aggregator, "refresh_all_rivers", _sim_refresh)

    with TestClient(app) as client:
        r_list = client.get("/api/v1/rivers")
        assert r_list.status_code == 200
        rivers = r_list.json()["rivers"]
        assert len(rivers) == 6
        assert all(r["has_level_sensor"] is True for r in rivers)
        assert all(r["risk_level"] == "peligro" for r in rivers)

        r_det = client.get("/api/v1/rivers/san-antonio")
        assert r_det.status_code == 200
        det = r_det.json()
        assert det["primary_gauge"]["code"] == "30391"
        assert det["checkpoints"][0]["nearest_bomberos"]["name"]
        assert det["matteo_community"]["hail_reported"] is True

    aggregator.clear_cache()
