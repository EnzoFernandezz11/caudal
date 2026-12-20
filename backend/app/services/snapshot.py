from __future__ import annotations

import asyncio
import gzip
import hashlib
import logging
import time
import weakref
from dataclasses import dataclass, field
from typing import Any

from app.models import RiverDetailOut, RiverListOut
from app.services import aggregator

logger = logging.getLogger(__name__)

REBUILD_TICK_SECONDS = 30.0
COLD_START_TIMEOUT_SECONDS = 10.0


@dataclass(frozen=True)
class ReportSnapshot:
    list_json: bytes
    list_gzip: bytes
    detail_json: dict[str, bytes]
    detail_gzip: dict[str, bytes]
    etag: str
    built_at: float
    river_count: int


@dataclass
class _Runtime:
    build_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    refresh_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    ready_event: asyncio.Event = field(default_factory=asyncio.Event)
    refresh_event: asyncio.Event = field(default_factory=asyncio.Event)
    dirty: bool = False
    refresh_in_flight: bool = False
    running: bool = False
    tasks: list[asyncio.Task[Any]] = field(default_factory=list)


# shortcut: process-local snapshot, publish via shared store when running >1 worker
_current_snapshot: ReportSnapshot | None = None
_runtimes: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, _Runtime] = (
    weakref.WeakKeyDictionary()
)


def _get_runtime() -> _Runtime:
    loop = asyncio.get_running_loop()
    rt = _runtimes.get(loop)
    if rt is None:
        rt = _Runtime()
        if _current_snapshot is not None:
            rt.ready_event.set()
        _runtimes[loop] = rt
    return rt


def reset_state() -> None:
    global _current_snapshot
    _current_snapshot = None
    for rt in list(_runtimes.values()):
        rt.ready_event.clear()
        rt.dirty = False


def get_current_snapshot() -> ReportSnapshot | None:
    return _current_snapshot


def _serialize_snapshot(report: dict[str, Any]) -> ReportSnapshot:
    list_model = RiverListOut.model_validate(report)
    list_json = list_model.model_dump_json().encode("utf-8")
    list_gzip = gzip.compress(list_json, compresslevel=6)

    detail_json: dict[str, bytes] = {}
    detail_gzip: dict[str, bytes] = {}
    hasher = hashlib.sha256()
    hasher.update(list_json)

    for river in report.get("rivers") or []:
        slug = river["slug"]
        detail_model = RiverDetailOut.model_validate(river)
        raw = detail_model.model_dump_json().encode("utf-8")
        detail_json[slug] = raw
        detail_gzip[slug] = gzip.compress(raw, compresslevel=6)

    for slug in sorted(detail_json):
        hasher.update(b"\x00")
        hasher.update(slug.encode("utf-8"))
        hasher.update(b"\x00")
        hasher.update(detail_json[slug])

    etag = f'"{hasher.hexdigest()[:16]}"'
    return ReportSnapshot(
        list_json=list_json,
        list_gzip=list_gzip,
        detail_json=detail_json,
        detail_gzip=detail_gzip,
        etag=etag,
        built_at=time.monotonic(),
        river_count=len(detail_json),
    )


async def rebuild_snapshot() -> ReportSnapshot | None:
    """Coalesced snapshot rebuild from cached sources + SQLite active reports (no network, no Shapely)."""
    global _current_snapshot
    rt = _get_runtime()
    rt.dirty = True
    async with rt.build_lock:
        while rt.dirty:
            rt.dirty = False
            if not aggregator.has_cached_sources():
                if not await aggregator.seed_cache_from_sqlite():
                    return _current_snapshot
            report = await aggregator.build_report()
            _current_snapshot = _serialize_snapshot(report)
            rt.ready_event.set()
    return _current_snapshot


async def mark_dirty() -> None:
    """Called after a report write/confirm commit so the next GET sees the change."""
    await rebuild_snapshot()


async def run_refresh_once() -> bool:
    """Single-flight refresh_all_rivers() followed by a coalesced snapshot rebuild.
    Failures keep serving the last snapshot."""
    rt = _get_runtime()
    async with rt.refresh_lock:
        rt.refresh_in_flight = True
        try:
            await aggregator.refresh_all_rivers()
        except Exception:
            logger.exception("Background river refresh failed; keeping last snapshot")
            return False
        finally:
            rt.refresh_in_flight = False
        try:
            await rebuild_snapshot()
        except Exception:
            logger.exception("Snapshot rebuild after refresh failed; keeping last snapshot")
            return False
        return True


def trigger_refresh() -> bool:
    """Request an asynchronous background refresh (single-flight, non-blocking)."""
    rt = _get_runtime()
    if rt.refresh_in_flight or rt.refresh_lock.locked():
        return False
    if rt.running:
        rt.refresh_event.set()
        return True
    if any(not t.done() for t in rt.tasks):
        return False
    task = asyncio.create_task(run_refresh_once(), name="rivers-refresh-adhoc")
    rt.tasks.append(task)
    task.add_done_callback(lambda t: rt.tasks.remove(t) if t in rt.tasks else None)
    return True


async def _refresh_loop(rt: _Runtime) -> None:
    while True:
        rt.refresh_event.clear()
        await run_refresh_once()
        try:
            await asyncio.wait_for(
                rt.refresh_event.wait(),
                timeout=aggregator.CACHE_TTL_SECONDS,
            )
        except asyncio.TimeoutError:
            pass


async def _tick_loop(rt: _Runtime) -> None:
    while True:
        await asyncio.sleep(REBUILD_TICK_SECONDS)
        if not aggregator.has_cached_sources():
            continue
        try:
            await rebuild_snapshot()
        except Exception:
            logger.exception("Periodic snapshot rebuild failed; keeping last snapshot")


async def start_background_loops() -> None:
    rt = _get_runtime()
    if rt.running:
        return
    try:
        if await aggregator.seed_cache_from_sqlite():
            await rebuild_snapshot()
    except Exception:
        logger.exception("Failed to seed initial snapshot from SQLite")

    rt.running = True
    rt.tasks = [
        asyncio.create_task(_refresh_loop(rt), name="rivers-refresh-loop"),
        asyncio.create_task(_tick_loop(rt), name="rivers-tick-loop"),
    ]


async def stop_background_loops() -> None:
    rt = _get_runtime()
    rt.running = False
    tasks = list(rt.tasks)
    rt.tasks.clear()
    for t in tasks:
        if not t.done():
            t.cancel()
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)


async def get_snapshot() -> ReportSnapshot | None:
    snap = _current_snapshot
    if snap is not None:
        return snap

    try:
        if await aggregator.seed_cache_from_sqlite():
            snap = await rebuild_snapshot()
            if snap is not None:
                trigger_refresh()
                return snap
    except Exception:
        logger.exception("SQLite cold-start seed failed")

    rt = _get_runtime()
    trigger_refresh()
    try:
        await asyncio.wait_for(rt.ready_event.wait(), timeout=COLD_START_TIMEOUT_SECONDS)
    except asyncio.TimeoutError:
        return None
    return _current_snapshot
