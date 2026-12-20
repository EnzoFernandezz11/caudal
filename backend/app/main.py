from __future__ import annotations

import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.gzip import GZipMiddleware

from app.db import init_db
from app.routers.reports import router as reports_router
from app.routers.rivers import router as rivers_router
from app.services.snapshot import start_background_loops, stop_background_loops

DEFAULT_CORS_ORIGINS = ["http://localhost:3000", "http://127.0.0.1:3000"]


def parse_cors_origins(raw: str | None) -> list[str]:
    if not raw:
        return list(DEFAULT_CORS_ORIGINS)
    origins = [item.strip().rstrip("/") for item in raw.split(",") if item.strip()]
    return origins or list(DEFAULT_CORS_ORIGINS)


@asynccontextmanager
async def lifespan(_: FastAPI):
    await init_db()
    await start_background_loops()
    try:
        yield
    finally:
        await stop_background_loops()


app = FastAPI(
    title="Ríos de Córdoba API",
    version="0.1.0",
    lifespan=lifespan,
)

cors_origins = parse_cors_origins(os.getenv("RIOS_CORS_ORIGINS"))
cors_origin_regex = (os.getenv("RIOS_CORS_ORIGIN_REGEX") or "").strip() or None

app.add_middleware(GZipMiddleware, minimum_size=500)
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_origin_regex=cors_origin_regex,
    allow_credentials="*" not in cors_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(rivers_router)
app.include_router(reports_router)


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}
