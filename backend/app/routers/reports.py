from __future__ import annotations

import hashlib
import os
from datetime import datetime, timedelta, timezone

import aiosqlite
from fastapi import APIRouter, HTTPException, Request, status

from app.db import connect_db
from app.models import ReportCreate, ReportOut
from app.services.aggregator import validate_river_and_checkpoint

router = APIRouter(prefix="/api/v1/reports", tags=["reports"])

# shortcut: static default salt when RIOS_IP_SALT is unset; set RIOS_IP_SALT in production
IP_HASH_SALT = os.getenv("RIOS_IP_SALT", "rios-cordoba-default-salt-v1")
RATE_LIMIT_MAX = 5
RATE_LIMIT_WINDOW_MIN = 15
REPORT_TTL_HOURS = 4


def _hash_client_ip(request: Request) -> str:
    ip = request.client.host if request.client else "unknown"
    if os.getenv("RIOS_TRUST_PROXY") == "1":
        forwarded = request.headers.get("x-forwarded-for")
        if forwarded:
            ip = forwarded.split(",")[0].strip()
    return hashlib.sha256(f"{IP_HASH_SALT}:{ip}".encode("utf-8")).hexdigest()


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

    reporter_hash = _hash_client_ip(request)
    now = datetime.now(timezone.utc)
    window_start = (now - timedelta(minutes=RATE_LIMIT_WINDOW_MIN)).isoformat()
    created_at = now.isoformat()
    expires_at = (now + timedelta(hours=REPORT_TTL_HOURS)).isoformat()

    async with connect_db() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        try:
            cursor = await conn.execute(
                "SELECT COUNT(*) FROM reports WHERE reporter_hash = ? AND created_at >= ?",
                (reporter_hash, window_start),
            )
            row = await cursor.fetchone()
            if row and row[0] >= RATE_LIMIT_MAX:
                await conn.rollback()
                raise HTTPException(
                    status_code=429,
                    detail="Límite alcanzado: máximo 5 reportes cada 15 minutos.",
                )

            insert_cur = await conn.execute(
                """
                INSERT INTO reports (
                    river_slug, checkpoint_id, report_type, note,
                    confirmations, created_at, expires_at, reporter_hash
                ) VALUES (?, ?, ?, ?, 1, ?, ?, ?)
                """,
                (
                    payload.river_slug,
                    payload.checkpoint_id,
                    payload.report_type,
                    payload.note,
                    created_at,
                    expires_at,
                    reporter_hash,
                ),
            )
            await conn.commit()
            report_id = insert_cur.lastrowid
        except HTTPException:
            raise
        except Exception:
            await conn.rollback()
            raise

    return ReportOut(
        id=report_id,
        river_slug=payload.river_slug,
        checkpoint_id=payload.checkpoint_id,
        report_type=payload.report_type,
        note=payload.note,
        confirmations=1,
        created_at=created_at,
        expires_at=expires_at,
    )


@router.post("/{report_id}/confirm", response_model=ReportOut)
async def confirm_report(report_id: int, request: Request) -> ReportOut:
    reporter_hash = _hash_client_ip(request)
    now_iso = datetime.now(timezone.utc).isoformat()

    async with connect_db() as conn:
        cur = await conn.execute(
            """
            SELECT id, river_slug, checkpoint_id, report_type, note, confirmations, created_at, expires_at
            FROM reports
            WHERE id = ? AND expires_at > ?
            """,
            (report_id, now_iso),
        )
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Reporte no encontrado o expirado")

        try:
            await conn.execute(
                "INSERT INTO report_confirmations (report_id, reporter_hash) VALUES (?, ?)",
                (report_id, reporter_hash),
            )
        except aiosqlite.IntegrityError:
            raise HTTPException(status_code=409, detail="Ya confirmaste este reporte")

        await conn.execute(
            "UPDATE reports SET confirmations = confirmations + 1 WHERE id = ?",
            (report_id,),
        )
        await conn.commit()

        updated_cur = await conn.execute(
            """
            SELECT id, river_slug, checkpoint_id, report_type, note, confirmations, created_at, expires_at
            FROM reports
            WHERE id = ?
            """,
            (report_id,),
        )
        updated = await updated_cur.fetchone()

    return ReportOut.model_validate(dict(updated))
