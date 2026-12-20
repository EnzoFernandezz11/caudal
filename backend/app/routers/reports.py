from __future__ import annotations

import hashlib
import os
import re
from datetime import datetime, timedelta, timezone

import aiosqlite
from fastapi import APIRouter, HTTPException, Request, status

from app.db import connect_db
from app.models import ReportCreate, ReportOut
from app.services.aggregator import validate_river_and_checkpoint
from app.services.moderation import moderate_note
from app.services.risk_engine import HAZARD_REPORT_TYPES
from app.services.snapshot import mark_dirty

router = APIRouter(prefix="/api/v1/reports", tags=["reports"])

# shortcut: static default salt when RIOS_IP_SALT is unset; set RIOS_IP_SALT in production
IP_HASH_SALT = os.getenv("RIOS_IP_SALT", "rios-cordoba-default-salt-v1")
RATE_LIMIT_MAX = 5
IP_RATE_LIMIT_MAX = 15
CONFIRM_RATE_LIMIT_MAX = 15
IP_CONFIRM_RATE_LIMIT_MAX = 30
RATE_LIMIT_WINDOW_MIN = 15
HAZARD_DEDUP_MIN = 60
NON_HAZARD_DEDUP_MIN = 45
AUTO_MERGE_WINDOW_MIN = 45

# (initial_ttl_min, confirm_extension_min, max_total_ttl_min)
REPORT_TTL_POLICY: dict[str, tuple[int, int, int]] = {
    "vado_cortado": (120, 45, 240),
    "agua_turbia": (120, 45, 180),
    "corriente_fuerte": (90, 30, 180),
    "guardavidas": (180, 60, 360),
    "tranquilo": (45, 15, 60),
}

_CLIENT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")


def _extract_client_ip(request: Request) -> str:
    ip = request.client.host if request.client else "unknown"
    if os.getenv("RIOS_TRUST_PROXY") == "1":
        forwarded = request.headers.get("x-forwarded-for")
        if forwarded:
            ip = forwarded.split(",")[0].strip()
    return ip


def _client_identities(request: Request) -> tuple[str, str]:
    """Return (ip_hash, client_hash) so shared WiFi/CGNAT clients stay distinct while IP cap prevents abuse."""
    ip = _extract_client_ip(request)
    ip_hash = hashlib.sha256(f"{IP_HASH_SALT}:{ip}".encode("utf-8")).hexdigest()
    raw_cid = (request.headers.get("x-client-id") or "").strip()
    if raw_cid and _CLIENT_ID_RE.match(raw_cid):
        client_hash = hashlib.sha256(f"{IP_HASH_SALT}:{ip}:{raw_cid}".encode("utf-8")).hexdigest()
    else:
        client_hash = ip_hash
    return ip_hash, client_hash


def _parse_iso_utc(value: str) -> datetime:
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def _extend_expiry(report_type: str, created_at_iso: str, current_expires_iso: str, now: datetime) -> str:
    _, ext_min, max_min = REPORT_TTL_POLICY.get(report_type, (120, 45, 240))
    created_dt = _parse_iso_utc(created_at_iso)
    current_exp = _parse_iso_utc(current_expires_iso)
    max_exp = created_dt + timedelta(minutes=max_min)
    candidate = max(current_exp, now + timedelta(minutes=ext_min))
    return min(max_exp, candidate).isoformat()


@router.post("", response_model=ReportOut, status_code=status.HTTP_201_CREATED)
async def create_report(payload: ReportCreate, request: Request) -> ReportOut:
    river_ok, cp_ok = validate_river_and_checkpoint(payload.river_slug, payload.checkpoint_id)
    if not river_ok:
        raise HTTPException(status_code=404, detail=f"Río '{payload.river_slug}' no encontrado")
    if not cp_ok:
        raise HTTPException(
            status_code=404,
            detail=f"Balneario/punto '{payload.checkpoint_id}' no encontrado en '{payload.river_slug}'",
        )

    mod = moderate_note(payload.note)
    final_note = mod.cleaned_note if mod.allowed else None
    note_moderated = not mod.allowed
    moderation_notice = mod.notice if note_moderated else None

    ip_hash, client_hash = _client_identities(request)
    now = datetime.now(timezone.utc)
    window_start = (now - timedelta(minutes=RATE_LIMIT_WINDOW_MIN)).isoformat()
    created_at = now.isoformat()
    init_ttl_min, _, _ = REPORT_TTL_POLICY.get(payload.report_type, (120, 45, 240))
    expires_at = (now + timedelta(minutes=init_ttl_min)).isoformat()

    result: ReportOut | None = None
    async with connect_db() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        try:
            client_cur = await conn.execute(
                "SELECT COUNT(*) FROM reports WHERE reporter_hash = ? AND created_at >= ?",
                (client_hash, window_start),
            )
            client_row = await client_cur.fetchone()
            if client_row and client_row[0] >= RATE_LIMIT_MAX:
                await conn.rollback()
                raise HTTPException(
                    status_code=429,
                    detail="Límite alcanzado: máximo 5 reportes cada 15 minutos.",
                )

            ip_cur = await conn.execute(
                "SELECT COUNT(*) FROM reports WHERE COALESCE(ip_hash, reporter_hash) = ? AND created_at >= ?",
                (ip_hash, window_start),
            )
            ip_row = await ip_cur.fetchone()
            if ip_row and ip_row[0] >= IP_RATE_LIMIT_MAX:
                await conn.rollback()
                raise HTTPException(
                    status_code=429,
                    detail="Demasiados avisos recientes desde esta conexión. Esperá unos minutos.",
                )

            if final_note is None:
                merge_since = (now - timedelta(minutes=AUTO_MERGE_WINDOW_MIN)).isoformat()
                merge_cur = await conn.execute(
                    """
                    SELECT id, river_slug, checkpoint_id, report_type, note, confirmations,
                           created_at, expires_at, reporter_hash
                    FROM reports
                    WHERE river_slug = ? AND checkpoint_id = ? AND report_type = ?
                      AND expires_at > ?
                      AND COALESCE(last_confirmed_at, created_at) >= ?
                    ORDER BY created_at DESC
                    LIMIT 1
                    """,
                    (payload.river_slug, payload.checkpoint_id, payload.report_type, created_at, merge_since),
                )
                existing = await merge_cur.fetchone()
                if existing:
                    if existing["reporter_hash"] == client_hash:
                        await conn.rollback()
                        raise HTTPException(
                            status_code=409,
                            detail="Ya publicaste un aviso igual en este balneario.",
                        )
                    try:
                        await conn.execute(
                            """
                            INSERT INTO report_confirmations (report_id, reporter_hash, ip_hash, confirmed_at)
                            VALUES (?, ?, ?, ?)
                            """,
                            (existing["id"], client_hash, ip_hash, created_at),
                        )
                    except aiosqlite.IntegrityError:
                        await conn.rollback()
                        raise HTTPException(
                            status_code=409,
                            detail="Ya confirmaste este aviso en este balneario.",
                        )
                    new_expires_at = _extend_expiry(
                        existing["report_type"], existing["created_at"], existing["expires_at"], now
                    )
                    await conn.execute(
                        """
                        UPDATE reports
                        SET confirmations = confirmations + 1, last_confirmed_at = ?, expires_at = ?
                        WHERE id = ?
                        """,
                        (created_at, new_expires_at, existing["id"]),
                    )
                    await conn.commit()
                    result = ReportOut(
                        id=existing["id"],
                        river_slug=existing["river_slug"],
                        checkpoint_id=existing["checkpoint_id"],
                        report_type=existing["report_type"],
                        note=existing["note"],
                        confirmations=int(existing["confirmations"]) + 1,
                        created_at=existing["created_at"],
                        expires_at=new_expires_at,
                        last_confirmed_at=created_at,
                        note_moderated=note_moderated,
                        merged_into_existing=True,
                        moderation_notice=moderation_notice,
                    )

            if result is None:
                if payload.report_type in HAZARD_REPORT_TYPES:
                    dedup_since = (now - timedelta(minutes=HAZARD_DEDUP_MIN)).isoformat()
                    placeholders = ",".join("?" for _ in HAZARD_REPORT_TYPES)
                    dup_cur = await conn.execute(
                        f"""
                        SELECT 1 FROM reports
                        WHERE reporter_hash = ? AND river_slug = ? AND expires_at > ?
                          AND created_at >= ? AND report_type IN ({placeholders})
                        LIMIT 1
                        """,
                        (client_hash, payload.river_slug, created_at, dedup_since, *HAZARD_REPORT_TYPES),
                    )
                    if await dup_cur.fetchone():
                        await conn.rollback()
                        raise HTTPException(
                            status_code=409,
                            detail="Ya publicaste un aviso reciente en este río; podés confirmar avisos existentes.",
                        )
                else:
                    dedup_since = (now - timedelta(minutes=NON_HAZARD_DEDUP_MIN)).isoformat()
                    dup_cur = await conn.execute(
                        """
                        SELECT 1 FROM reports
                        WHERE reporter_hash = ? AND river_slug = ? AND checkpoint_id = ?
                          AND report_type = ? AND expires_at > ? AND created_at >= ?
                        LIMIT 1
                        """,
                        (
                            client_hash,
                            payload.river_slug,
                            payload.checkpoint_id,
                            payload.report_type,
                            created_at,
                            dedup_since,
                        ),
                    )
                    if await dup_cur.fetchone():
                        await conn.rollback()
                        raise HTTPException(
                            status_code=409,
                            detail="Ya publicaste este reporte recientemente en este balneario.",
                        )

                insert_cur = await conn.execute(
                    """
                    INSERT INTO reports (
                        river_slug, checkpoint_id, report_type, note,
                        confirmations, created_at, expires_at, last_confirmed_at, reporter_hash, ip_hash
                    ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
                    """,
                    (
                        payload.river_slug,
                        payload.checkpoint_id,
                        payload.report_type,
                        final_note,
                        created_at,
                        expires_at,
                        created_at,
                        client_hash,
                        ip_hash,
                    ),
                )
                await conn.commit()
                result = ReportOut(
                    id=insert_cur.lastrowid,
                    river_slug=payload.river_slug,
                    checkpoint_id=payload.checkpoint_id,
                    report_type=payload.report_type,
                    note=final_note,
                    confirmations=1,
                    created_at=created_at,
                    expires_at=expires_at,
                    last_confirmed_at=created_at,
                    note_moderated=note_moderated,
                    merged_into_existing=False,
                    moderation_notice=moderation_notice,
                )
        except HTTPException:
            raise
        except Exception:
            await conn.rollback()
            raise

    await mark_dirty()
    return result


@router.post("/{report_id}/confirm", response_model=ReportOut)
async def confirm_report(report_id: int, request: Request) -> ReportOut:
    ip_hash, client_hash = _client_identities(request)
    now = datetime.now(timezone.utc)
    now_iso = now.isoformat()
    window_start = (now - timedelta(minutes=RATE_LIMIT_WINDOW_MIN)).isoformat()

    async with connect_db() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        try:
            client_cur = await conn.execute(
                "SELECT COUNT(*) FROM report_confirmations WHERE reporter_hash = ? AND confirmed_at >= ?",
                (client_hash, window_start),
            )
            client_row = await client_cur.fetchone()
            if client_row and client_row[0] >= CONFIRM_RATE_LIMIT_MAX:
                await conn.rollback()
                raise HTTPException(
                    status_code=429,
                    detail="Límite de confirmaciones alcanzado. Esperá unos minutos.",
                )

            ip_cur = await conn.execute(
                "SELECT COUNT(*) FROM report_confirmations WHERE COALESCE(ip_hash, reporter_hash) = ? AND confirmed_at >= ?",
                (ip_hash, window_start),
            )
            ip_row = await ip_cur.fetchone()
            if ip_row and ip_row[0] >= IP_CONFIRM_RATE_LIMIT_MAX:
                await conn.rollback()
                raise HTTPException(
                    status_code=429,
                    detail="Demasiadas confirmaciones recientes desde esta conexión. Esperá unos minutos.",
                )

            cur = await conn.execute(
                """
                SELECT id, river_slug, checkpoint_id, report_type, note, confirmations, created_at, expires_at, reporter_hash
                FROM reports
                WHERE id = ? AND expires_at > ?
                """,
                (report_id, now_iso),
            )
            existing = await cur.fetchone()
            if not existing:
                await conn.rollback()
                raise HTTPException(status_code=404, detail="Reporte no encontrado o expirado")
            if existing["reporter_hash"] == client_hash:
                await conn.rollback()
                raise HTTPException(status_code=409, detail="No podés confirmar tu propio aviso.")

            try:
                await conn.execute(
                    """
                    INSERT INTO report_confirmations (report_id, reporter_hash, ip_hash, confirmed_at)
                    VALUES (?, ?, ?, ?)
                    """,
                    (report_id, client_hash, ip_hash, now_iso),
                )
            except aiosqlite.IntegrityError:
                await conn.rollback()
                raise HTTPException(status_code=409, detail="Ya confirmaste este reporte")

            new_expires_at = _extend_expiry(
                existing["report_type"], existing["created_at"], existing["expires_at"], now
            )
            await conn.execute(
                """
                UPDATE reports
                SET confirmations = confirmations + 1, last_confirmed_at = ?, expires_at = ?
                WHERE id = ?
                """,
                (now_iso, new_expires_at, report_id),
            )
            await conn.commit()

            updated_cur = await conn.execute(
                """
                SELECT id, river_slug, checkpoint_id, report_type, note, confirmations,
                       created_at, expires_at, COALESCE(last_confirmed_at, created_at) AS last_confirmed_at
                FROM reports
                WHERE id = ?
                """,
                (report_id,),
            )
            updated = await updated_cur.fetchone()
        except HTTPException:
            raise
        except Exception:
            await conn.rollback()
            raise

    await mark_dirty()
    return ReportOut.model_validate(dict(updated))
