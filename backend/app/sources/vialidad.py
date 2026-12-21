"""Vialidad Nacional public CSV route-status connector for Córdoba access roads."""

from __future__ import annotations

import csv
import io
import os
import re
from datetime import datetime, timezone
from typing import Any

import httpx

DEFAULT_VIALIDAD_CSV_URL = (
    "https://docs.google.com/spreadsheets/d/"
    "17AqjqeNvM4nG6cOUsUFKFaKXMiNmztYfzHIxeM9FcXk/gviz/tq?tqx=out:csv&sheet=tablavisible"
)


VIALIDAD_COVERAGE = "national_routes_only"
VIALIDAD_COVERAGE_NOTE = (
    "Solo cubre rutas nacionales (RN) relevadas por Vialidad Nacional; "
    "no incluye rutas provinciales (RP)."
)


def _vialidad_url() -> str:
    return (os.getenv("RIOS_VIALIDAD_CSV_URL") or DEFAULT_VIALIDAD_CSV_URL).strip()


def _norm_route(raw: str) -> str:
    s = re.sub(r"[-–—]+", " ", (raw or "").upper().strip())
    s = re.sub(r"\s+", " ", s)
    s = s.replace("RUTA NACIONAL ", "RN ").replace("RUTA PROVINCIAL ", "RP ")
    s = re.sub(r"\b(RN|RP)\s*0*(\d+)", r"\1 \2", s)
    return s


def _is_alert_status(status: str, obs: str) -> bool:
    st = (status or "").lower()
    ob = (obs or "").lower()
    if any(k in st for k in ("corte", "cortad", "interrump", "intransit", "precauc", "desv")):
        return True
    if "habilitad" in st and any(k in ob for k in ("corte", "precauc", "desv", "crecida", "agua")):
        return True
    return "habilitad" not in st and bool(st.strip())


async def fetch_vialidad_cordoba(
    client: httpx.AsyncClient,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    """Fetch Córdoba road alerts from Vialidad Nacional public sheet CSV."""
    now = now_utc or datetime.now(timezone.utc)
    unavailable = {
        "status": "unavailable",
        "updated_at": None,
        "alerts": [],
        "coverage": VIALIDAD_COVERAGE,
        "coverage_note": VIALIDAD_COVERAGE_NOTE,
    }
    try:
        resp = await client.get(_vialidad_url(), timeout=10.0)
        if resp.status_code != 200:
            return unavailable
        text = resp.text
    except Exception:
        return unavailable

    alerts: list[dict[str, Any]] = []
    try:
        reader = csv.DictReader(io.StringIO(text))
        for row in reader:
            # Support varying header names gracefully
            norm_row = {str(k or "").strip().lower(): str(v or "").strip() for k, v in row.items()}
            prov = norm_row.get("filtro-provincia") or norm_row.get("provincia") or ""
            if "cordoba" not in prov.lower() and "córdoba" not in prov.lower():
                continue
            route = _norm_route(norm_row.get("filtro-ruta") or norm_row.get("ruta") or "")
            stretch = norm_row.get("filtro-tramo") or norm_row.get("tramo") or ""
            status = norm_row.get("estado") or ""
            obs = norm_row.get("observaciones") or norm_row.get("observacion") or ""
            updated = norm_row.get("actualizado") or ""
            if route and _is_alert_status(status, obs):
                alerts.append(
                    {
                        "route": route,
                        "stretch": stretch,
                        "status": status,
                        "notes": obs or None,
                        "updated_at": updated or None,
                        "source": "Vialidad Nacional",
                    }
                )
    except Exception:
        return unavailable

    return {
        "status": "live",
        "updated_at": now.isoformat(),
        "alerts": alerts,
        "coverage": VIALIDAD_COVERAGE,
        "coverage_note": VIALIDAD_COVERAGE_NOTE,
    }


def match_route_alerts(alerts: list[dict[str, Any]], access_routes: list[str] | None) -> list[dict[str, Any]]:
    if not alerts or not access_routes:
        return []
    wanted = {_norm_route(r) for r in access_routes}
    return [a for a in alerts if _norm_route(a.get("route") or "") in wanted]
