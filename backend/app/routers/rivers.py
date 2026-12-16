from __future__ import annotations

import hmac
import os
import time

from fastapi import APIRouter, Header, HTTPException

from app.models import RiverDetailOut, RiverListOut
from app.services.aggregator import get_all_rivers, get_river_detail, refresh_all_rivers

router = APIRouter(prefix="/api/v1", tags=["rivers"])

ADMIN_REFRESH_COOLDOWN_SEC = 60.0
_last_manual_refresh: float = 0.0


@router.get("/rivers", response_model=RiverListOut)
async def list_rivers() -> RiverListOut:
    data = await get_all_rivers()
    return RiverListOut.model_validate(data)


@router.get("/rivers/{slug}", response_model=RiverDetailOut)
async def get_river(slug: str) -> RiverDetailOut:
    river = await get_river_detail(slug)
    if river is None:
        raise HTTPException(status_code=404, detail=f"Río '{slug}' no encontrado")
    return RiverDetailOut.model_validate(river)


@router.post("/admin/refresh")
async def admin_refresh(
    x_admin_token: str | None = Header(default=None),
) -> dict[str, int | str]:
    global _last_manual_refresh

    expected = os.getenv("RIOS_ADMIN_TOKEN")
    if expected and not hmac.compare_digest(x_admin_token or "", expected):
        raise HTTPException(status_code=401, detail="Token de administración inválido")

    now = time.monotonic()
    if _last_manual_refresh > 0 and (now - _last_manual_refresh) < ADMIN_REFRESH_COOLDOWN_SEC:
        raise HTTPException(
            status_code=429,
            detail="Esperá al menos 60 segundos entre actualizaciones manuales.",
        )

    _last_manual_refresh = now
    data = await refresh_all_rivers()
    return {"status": "ok", "rivers_refreshed": len(data["rivers"])}
