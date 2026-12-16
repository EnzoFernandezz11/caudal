from __future__ import annotations

import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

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
    reporter_hash TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reports_slug_expires
    ON reports (river_slug, expires_at);

CREATE TABLE IF NOT EXISTS report_confirmations (
    report_id INTEGER NOT NULL,
    reporter_hash TEXT NOT NULL,
    PRIMARY KEY (report_id, reporter_hash)
);
"""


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
        await conn.commit()
