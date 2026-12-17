"""Run all 5 historical replay scenarios end-to-end and print a comparison matrix."""

from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path

import httpx

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.db import init_db  # noqa: E402
from app.services import aggregator  # noqa: E402
from app.sources.smn_cap import clear_smn_cache  # noqa: E402
from scripts import mock_sources_server  # noqa: E402

SCENARIOS_DIR = BACKEND_DIR / "tests" / "fixtures" / "scenarios"


async def run_report() -> int:
    mismatches = 0
    with tempfile.TemporaryDirectory() as tmp:
        db_path = Path(tmp) / "sim_report.db"
        await init_db(db_path)
        for k, v in mock_sources_server.simulation_env("http://mocksim:8099").items():
            os.environ[k] = v

        transport = httpx.ASGITransport(app=mock_sources_server.app)
        for scen_path in sorted(SCENARIOS_DIR.glob("*.json")):
            scen = json.loads(scen_path.read_text(encoding="utf-8"))
            name = scen["name"]
            for step_name, step_data in scen["steps"].items():
                if name == "caida_parcial_y_total" and step_name == "partial_outage":
                    pass
                elif name != "caida_parcial_y_total" and db_path.exists():
                    db_path.unlink()
                    await init_db(db_path)

                mock_sources_server._load_scenario(name, step_name)
                os.environ["RIOS_SIMULATION_NOW"] = step_data["now_utc"]
                clear_smn_cache()
                aggregator.clear_cache()

                async with httpx.AsyncClient(transport=transport, base_url="http://mocksim:8099") as sim_client:
                    res = await aggregator.refresh_all_rivers(db_path=db_path, client=sim_client)

                expected = step_data.get("expected_risk") or {}
                print(f"\n=== {name} [{step_name}] ({step_data['now_utc']}) ===")
                for r in res["rivers"]:
                    slug = r["slug"]
                    exp = expected.get(slug, "?")
                    ok = "OK" if r["risk_level"] == exp else f"FAIL(exp={exp})"
                    if ok != "OK":
                        mismatches += 1
                    pg = r.get("primary_gauge") or {}
                    lvl_txt = f"{pg.get('value_m')}m" if pg.get("value_m") is not None else "—"
                    rain_txt = f"{r.get('rain_upper_3h_mm')}mm" if r.get("rain_upper_3h_mm") is not None else "—"
                    print(
                        f"  {slug:13s} | {r['risk_level']:10s} [{ok}] | lvl={lvl_txt:7s} | rain3h={rain_txt:7s} | {r['headline'][:75]}"
                    )
    return 1 if mismatches else 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(run_report()))
