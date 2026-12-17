from __future__ import annotations

import json
import os
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, AsyncIterator

import aiosqlite

DEFAULT_DB_PATH = Path(__file__).resolve().parent.parent / "data" / "rios.db"

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS river_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    river_slug TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    irc_score INTEGER NOT NULL,
    risk_level TEXT NOT NULL,
    rain_upper_3h REAL,
    rain_upper_12h REAL,
    ina_level_m REAL,
    ina_delta_3h REAL,
    glofas_ratio REAL,
    payload_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_snapshots_slug_fetched
    ON river_snapshots (river_slug, fetched_at);

CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    river_slug TEXT NOT NULL,
    checkpoint_id TEXT NOT NULL,
    report_type TEXT NOT NULL,
    note TEXT,
    confirmations INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    last_confirmed_at TEXT,
    reporter_hash TEXT NOT NULL,
    ip_hash TEXT
);

CREATE INDEX IF NOT EXISTS idx_reports_slug_expires
    ON reports (river_slug, expires_at);

CREATE TABLE IF NOT EXISTS report_confirmations (
    report_id INTEGER NOT NULL,
    reporter_hash TEXT NOT NULL,
    ip_hash TEXT,
    confirmed_at TEXT,
    PRIMARY KEY (report_id, reporter_hash)
);

CREATE TABLE IF NOT EXISTS external_cache (
    key TEXT PRIMARY KEY,
    fetched_at TEXT NOT NULL,
    payload_json TEXT NOT NULL
);
"""


async def _ensure_migrations(conn: aiosqlite.Connection) -> None:
    """Idempotently add columns/indexes introduced after initial schema creation."""
    migrations = {
        "reports": {
            "last_confirmed_at": "TEXT",
            "ip_hash": "TEXT",
        },
        "report_confirmations": {
            "ip_hash": "TEXT",
            "confirmed_at": "TEXT",
        },
    }
    for table, cols in migrations.items():
        cur = await conn.execute(f"PRAGMA table_info({table})")
        existing = {row[1] for row in await cur.fetchall()}
        for col, col_type in cols.items():
            if col not in existing:
                await conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {col_type}")

    await conn.execute("CREATE INDEX IF NOT EXISTS idx_reports_expires ON reports (expires_at)")
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_confirmations_reporter_time ON report_confirmations (reporter_hash, confirmed_at)"
    )


async def get_external_cache(
    key: str,
    max_age_seconds: float,
    db_path: Path | str | None = None,
    now_utc: datetime | None = None,
) -> dict[str, Any] | None:
    now = now_utc or datetime.now(timezone.utc)
    try:
        async with connect_db(db_path) as conn:
            cur = await conn.execute(
                "SELECT fetched_at, payload_json FROM external_cache WHERE key = ?",
                (key,),
            )
            row = await cur.fetchone()
    except Exception:
        return None
    if not row:
        return None
    try:
        fetched_dt = datetime.fromisoformat(str(row["fetched_at"]).replace("Z", "+00:00"))
        if fetched_dt.tzinfo is None:
            fetched_dt = fetched_dt.replace(tzinfo=timezone.utc)
        age_sec = (now - fetched_dt).total_seconds()
        if age_sec < 0 or age_sec > max_age_seconds:
            return None
        payload = json.loads(row["payload_json"])
        if isinstance(payload, dict):
            return {"fetched_at": row["fetched_at"], "payload": payload}
    except Exception:
        return None
    return None


async def set_external_cache(
    key: str,
    payload: dict[str, Any],
    fetched_at: str | None = None,
    db_path: Path | str | None = None,
) -> None:
    ts = fetched_at or datetime.now(timezone.utc).isoformat()
    raw = json.dumps(payload, ensure_ascii=False)
    try:
        async with connect_db(db_path) as conn:
            await conn.execute(
                """
                INSERT INTO external_cache (key, fetched_at, payload_json)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    fetched_at = excluded.fetched_at,
                    payload_json = excluded.payload_json
                """,
                (key, ts, raw),
            )
            await conn.commit()
    except Exception:
        pass


def get_db_path(db_path: Path | str | None = None) -> Path:
    if db_path is not None:
        return Path(db_path)
    env_path = os.getenv("RIOS_DB_PATH")
    return Path(env_path) if env_path else DEFAULT_DB_PATH


@asynccontextmanager
async def connect_db(db_path: Path | str | None = None) -> AsyncIterator[aiosqlite.Connection]:
    path = get_db_path(db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = await aiosqlite.connect(path)
    try:
        conn.row_factory = aiosqlite.Row
        await conn.execute("PRAGMA busy_timeout=5000;")
        yield conn
    finally:
        await conn.close()


async def init_db(db_path: Path | str | None = None) -> None:
    async with connect_db(db_path) as conn:
        await conn.execute("PRAGMA journal_mode=WAL;")
        await conn.executescript(SCHEMA_SQL)
        await _ensure_migrations(conn)
        await conn.commit()
