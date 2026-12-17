"""WireMock-style HTTP server in Python for replaying historical Córdoba river scenarios end-to-end.

Usage:
  .venv/bin/python scripts/mock_sources_server.py --scenario crecida_serrana_achala_2025 --step t1_pico
  .venv/bin/python scripts/mock_sources_server.py --print-env
"""

from __future__ import annotations

import argparse
import json
import os
import re
from pathlib import Path
from typing import Any

import uvicorn
from fastapi import FastAPI, HTTPException, Query, Response
from fastapi.responses import PlainTextResponse

ROOT = Path(__file__).resolve().parent.parent
SCENARIOS_DIR = ROOT / "tests" / "fixtures" / "scenarios"
CATALOG_PATH = ROOT / "data" / "rivers_catalog.json"

_STATE: dict[str, Any] = {
    "scenario": "crecida_serrana_achala_2025",
    "step": "t1_pico",
    "data": {},
}


def _load_scenario(name: str, step: str | None = None) -> dict[str, Any]:
    path = SCENARIOS_DIR / f"{name}.json"
    if not path.exists():
        raise FileNotFoundError(f"Scenario not found: {path}")
    raw = json.loads(path.read_text(encoding="utf-8"))
    chosen_step = step or raw.get("default_step") or next(iter(raw["steps"].keys()))
    if chosen_step not in raw["steps"]:
        raise KeyError(f"Step '{chosen_step}' not in scenario '{name}'")
    _STATE["scenario"] = name
    _STATE["step"] = chosen_step
    _STATE["data"] = raw["steps"][chosen_step]
    os.environ["RIOS_SIMULATION_NOW"] = _STATE["data"]["now_utc"]
    return _STATE


def _active() -> dict[str, Any]:
    if not _STATE["data"]:
        _load_scenario(_STATE["scenario"], _STATE["step"])
    return _STATE["data"]


def _is_down(source_name: str) -> bool:
    return source_name in (_active().get("outages") or [])


def _match_river_slug(lat_str: str) -> str:
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    first_lat = float(lat_str.split(",")[0])
    best_slug = "san-antonio"
    best_dist = float("inf")
    for slug, r in catalog.items():
        hw = r.get("headwater") or {}
        if hw.get("lat") is not None:
            d = abs(float(hw["lat"]) - first_lat)
            if d < best_dist:
                best_dist = d
                best_slug = slug
    return best_slug


app = FastAPI(title="Caudal WireMock Historical Simulator")


@app.get("/_sim/state")
def get_state() -> dict[str, Any]:
    d = _active()
    return {
        "scenario": _STATE["scenario"],
        "step": _STATE["step"],
        "now_utc": d.get("now_utc"),
        "expected_risk": d.get("expected_risk"),
        "outages": d.get("outages", []),
    }


@app.post("/_sim/scenario/{name}")
@app.post("/_sim/scenario/{name}/{step}")
def switch_scenario(name: str, step: str | None = None) -> dict[str, Any]:
    try:
        st = _load_scenario(name, step)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {
        "scenario": st["scenario"],
        "step": st["step"],
        "now_utc": st["data"]["now_utc"],
        "expected_risk": st["data"].get("expected_risk"),
    }


@app.get("/aprhi/Estaciones_ultimamedicion_Publico/FeatureServer/0/query")
def mock_aprhi_snapshot(where: str = Query("1=1")) -> dict[str, Any]:
    if _is_down("aprhi"):
        raise HTTPException(status_code=503, detail="Simulated APRHI outage")
    feats = _active()["aprhi_snapshot"]["features"]
    m = re.search(r"IN\s*\(([^)]+)\)", where)
    if m:
        wanted = {x.strip().strip("'\"") for x in m.group(1).split(",")}
        feats = [f for f in feats if str(f["attributes"].get("Codigo")) in wanted]
    return {"features": feats}


@app.get("/aprhi/nivel10min_ultimas24hs_tab/FeatureServer/0/query")
def mock_aprhi_10m(where: str = Query("1=1")) -> dict[str, Any]:
    if _is_down("aprhi"):
        raise HTTPException(status_code=503, detail="Simulated APRHI outage")
    rows = _active()["aprhi_10m"]
    m = re.search(r"IN\s*\(([^)]+)\)", where)
    if m:
        wanted = {x.strip().strip("'\"") for x in m.group(1).split(",")}
        rows = [r for r in rows if str(r.get("codigo")) in wanted]
    return {"features": [{"attributes": r} for r in rows]}


@app.get("/ina_cirsa/ows")
def mock_ina_cirsa(
    typeName: str = Query(...),
    viewparams: str = Query(""),
) -> dict[str, Any]:
    if _is_down("ina_cirsa"):
        raise HTTPException(status_code=504, detail="Simulated INA-CIRSA DDNS outage")
    cirsa = _active()["ina_cirsa"]
    if typeName.endswith("sgaViewEstaciones"):
        return cirsa["estaciones"]
    if typeName.endswith("sgaViewAlertasCuencas"):
        return cirsa["cuencas"]
    if typeName.endswith("sgaViewDWData24h"):
        if "p_ventana:12" in viewparams:
            return cirsa["rain_12h"]
        return cirsa["rain_3h"]
    return {"type": "FeatureCollection", "features": []}


@app.get("/open_meteo/forecast")
def mock_open_meteo(
    latitude: str = Query(...),
    hourly: str | None = Query(None),
) -> list[dict[str, Any]]:
    if _is_down("open_meteo"):
        raise HTTPException(status_code=503, detail="Simulated Open-Meteo outage")
    slug = _match_river_slug(latitude)
    om = _active()["open_meteo"].get(slug) or next(iter(_active()["open_meteo"].values()))
    if hourly:
        return om["hourly"]
    return om["current"]


@app.get("/open_meteo/ensemble")
def mock_open_meteo_ensemble(latitude: str = Query(...)) -> dict[str, Any]:
    if _is_down("open_meteo"):
        raise HTTPException(status_code=503, detail="Simulated Open-Meteo Ensemble outage")
    slug = _match_river_slug(latitude)
    om = _active()["open_meteo"].get(slug) or next(iter(_active()["open_meteo"].values()))
    return om["ensemble"]


@app.get("/smn/AR.php")
def mock_smn_index() -> Response:
    if _is_down("smn"):
        raise HTTPException(status_code=503, detail="Simulated SMN outage")
    rss = _active()["smn"]["rss"]
    host = os.getenv("RIOS_SIM_SELF_BASE", "http://127.0.0.1:8099")
    rss = rss.replace("https://mock.smn/cap/", f"{host}/smn/cap/")
    return PlainTextResponse(rss, media_type="application/xml")


@app.get("/smn/cap/{filename}")
def mock_smn_cap(filename: str) -> Response:
    if _is_down("smn"):
        raise HTTPException(status_code=503, detail="Simulated SMN outage")
    xml_body = (_active()["smn"].get("caps") or {}).get(filename)
    if not xml_body:
        raise HTTPException(status_code=404, detail="CAP not found")
    return PlainTextResponse(xml_body, media_type="application/xml")


@app.get("/ina5/series/{series_id}/observaciones")
def mock_ina5(series_id: str) -> list[dict[str, Any]]:
    if _is_down("ina5"):
        raise HTTPException(status_code=503, detail="Simulated INA5 outage")
    return (_active().get("ina5") or {}).get(series_id, [])


@app.get("/matteo/query")
def mock_matteo() -> dict[str, Any]:
    if _is_down("matteo"):
        raise HTTPException(status_code=503, detail="Simulated MATTEO outage")
    return _active()["matteo"]


@app.get("/vialidad/csv")
def mock_vialidad() -> Response:
    if _is_down("vialidad"):
        raise HTTPException(status_code=503, detail="Simulated Vialidad outage")
    return PlainTextResponse(_active()["vialidad_csv"], media_type="text/csv")


@app.get("/goes19/nowcast")
def mock_goes19() -> dict[str, Any]:
    if _is_down("goes19"):
        raise HTTPException(status_code=503, detail="Simulated GOES-19 outage")
    return _active()["goes19"]


@app.get("/wrf/forecast")
def mock_wrf() -> dict[str, Any]:
    if _is_down("wrf"):
        raise HTTPException(status_code=503, detail="Simulated WRF outage")
    return _active()["wrf"]


def simulation_env(base_url: str = "http://127.0.0.1:8099", now_utc: str = "") -> dict[str, str]:
    env = {
        "RIOS_APRHI_BASE_URL": f"{base_url}/aprhi",
        "RIOS_INA_CIRSA_WFS_URL": f"{base_url}/ina_cirsa/ows",
        "RIOS_OPEN_METEO_URL": f"{base_url}/open_meteo/forecast",
        "RIOS_OPEN_METEO_ENSEMBLE_URL": f"{base_url}/open_meteo/ensemble",
        "RIOS_SMN_CAP_INDEX_URL": f"{base_url}/smn/AR.php",
        "RIOS_INA_OBS_URL": f"{base_url}/ina5/series/{{series_id}}/observaciones",
        "RIOS_MATTEO_URL": f"{base_url}/matteo/query",
        "RIOS_VIALIDAD_CSV_URL": f"{base_url}/vialidad/csv",
        "RIOS_GOES19_MOCK_URL": f"{base_url}/goes19/nowcast",
        "RIOS_WRF_MOCK_URL": f"{base_url}/wrf/forecast",
        "RIOS_SIMULATION_STATE_URL": f"{base_url}/_sim/state",
        "RIOS_SIM_SELF_BASE": base_url,
    }
    if now_utc:
        env["RIOS_SIMULATION_NOW"] = now_utc
    return env


def main() -> int:
    parser = argparse.ArgumentParser(description="WireMock-style historical replay server for Caudal")
    parser.add_argument("--scenario", default="crecida_serrana_achala_2025")
    parser.add_argument("--step", default=None)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8099)
    parser.add_argument("--print-env", action="store_true")
    args = parser.parse_args()

    st = _load_scenario(args.scenario, args.step)
    if args.print_env:
        env = simulation_env(f"http://{args.host}:{args.port}", st["data"]["now_utc"])
        for k, v in env.items():
            print(f'export {k}="{v}"')
        return 0

    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
