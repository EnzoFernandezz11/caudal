from __future__ import annotations

import hmac
import os
import time

from fastapi import APIRouter, Header, HTTPException, Request, Response

from app.models import RiverDetailOut, RiverListOut
from app.services.snapshot import get_snapshot, trigger_refresh

router = APIRouter(prefix="/api/v1", tags=["rivers"])

ADMIN_REFRESH_COOLDOWN_SEC = 60.0
CACHE_CONTROL_HEADER = "public, max-age=15, stale-while-revalidate=60"
_last_manual_refresh: float = 0.0


def _accepts_gzip(accept_encoding: str | None) -> bool:
    if not accept_encoding:
        return False
    for part in accept_encoding.split(","):
        tokens = [t.strip().lower() for t in part.split(";")]
        if tokens[0] != "gzip":
            continue
        q = 1.0
        for param in tokens[1:]:
            if param.startswith("q="):
                try:
                    q = float(param[2:])
                except ValueError:
                    q = 0.0
        if q > 0:
            return True
    return False


def _etag_matches(if_none_match: str | None, etag: str) -> bool:
    if not if_none_match:
        return False
    raw = if_none_match.strip()
    if raw == "*":
        return True
    target = etag.strip()
    for part in raw.split(","):
        token = part.strip()
        if token.startswith("W/"):
            token = token[2:].strip()
        if token == target:
            return True
    return False


def _serve_snapshot_bytes(
    request: Request,
    raw_json: bytes,
    gzip_json: bytes,
    etag: str,
) -> Response:
    base_headers = {
        "ETag": etag,
        "Cache-Control": CACHE_CONTROL_HEADER,
        "Vary": "Accept-Encoding",
    }
    if _etag_matches(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers=base_headers)
    if _accepts_gzip(request.headers.get("accept-encoding")):
        return Response(
            content=gzip_json,
            media_type="application/json",
            headers={**base_headers, "Content-Encoding": "gzip"},
        )
    return Response(
        content=raw_json,
        media_type="application/json",
        headers=base_headers,
    )


@router.get("/rivers", response_model=RiverListOut)
async def list_rivers(request: Request) -> Response:
    snap = await get_snapshot()
    if snap is None:
        raise HTTPException(
            status_code=503,
            detail="Datos aún cargándose, reintentá en unos segundos.",
            headers={"Retry-After": "5"},
        )
    return _serve_snapshot_bytes(request, snap.list_json, snap.list_gzip, snap.etag)


@router.get("/rivers/{slug}", response_model=RiverDetailOut)
async def get_river(slug: str, request: Request) -> Response:
    snap = await get_snapshot()
    if snap is None:
        raise HTTPException(
            status_code=503,
            detail="Datos aún cargándose, reintentá en unos segundos.",
            headers={"Retry-After": "5"},
        )
    raw = snap.detail_json.get(slug)
    if raw is None:
        raise HTTPException(status_code=404, detail=f"Río '{slug}' no encontrado")
    return _serve_snapshot_bytes(request, raw, snap.detail_gzip[slug], snap.etag)


@router.post("/admin/refresh")
async def admin_refresh(
    x_admin_token: str | None = Header(default=None),
) -> dict[str, str]:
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
    trigger_refresh()
    return {"status": "accepted"}
