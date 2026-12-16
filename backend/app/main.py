from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.db import init_db
from app.routers.reports import router as reports_router
from app.routers.rivers import router as rivers_router
from app.services.aggregator import refresh_all_rivers


async def _warmup() -> None:
    try:
        await refresh_all_rivers()
    except Exception:
        pass


@asynccontextmanager
async def lifespan(_: FastAPI):
    await init_db()
    warmup_task = asyncio.create_task(_warmup())
    try:
        yield
    finally:
        if not warmup_task.done():
            warmup_task.cancel()


app = FastAPI(
    title="Ríos de Córdoba API",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(rivers_router)
app.include_router(reports_router)


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}
