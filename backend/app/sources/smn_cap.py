from __future__ import annotations

import asyncio
import os
import re
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx
from shapely.geometry import Point, Polygon, shape

# Official SMN alerts and "Avisos a muy corto plazo" (CAP 1.2, CC BY 4.0).
SMN_CAP_INDEX_URL = "https://ssl.smn.gob.ar/CAP/AR.php"
SMN_ALERTS_PAGE = "https://www.smn.gob.ar/alertas"
CAP_NS = "{urn:oasis:names:tc:emergency:cap:1.2}"
# The RSS index is not well-formed XML, so links are extracted with a regex.
_LINK_RE = re.compile(r"<link>\s*(https?://[^<\s]+\.xml)\s*</link>")
_HYDRO_KEYWORDS = ("tormenta", "lluvia", "precipit", "granizo", "crecida", "inundaci")
_CAP_CACHE_LIMIT = 300
_CAP_CACHE_TTL_SECONDS = 900.0
_cap_url_cache: dict[str, tuple[float, list[dict[str, Any]]]] = {}


def clear_smn_cache() -> None:
    _cap_url_cache.clear()


def _text(node: ET.Element, tag: str) -> str | None:
    found = node.find(f"{CAP_NS}{tag}")
    return found.text.strip() if found is not None and found.text else None


def _level(headline: str, severity: str | None) -> str:
    up = headline.upper()
    if "ROJ" in up or severity == "Extreme":
        return "rojo"
    if "NARANJA" in up or severity == "Severe":
        return "naranja"
    return "amarillo"


def _is_hydro_alert(alert: dict[str, Any], source_url: str | None = None) -> bool:
    if source_url and "/avisocortoplazo/" in source_url:
        return True
    haystack = f"{alert.get('event') or ''} {alert.get('headline') or ''}".lower()
    return any(kw in haystack for kw in _HYDRO_KEYWORDS)


def parse_cap(xml_bytes: bytes, source_url: str | None = None) -> list[dict[str, Any]]:
    root = ET.fromstring(xml_bytes)
    alerts: list[dict[str, Any]] = []
    for info in root.iter(f"{CAP_NS}info"):
        polygons: list[list[tuple[float, float]]] = []
        for poly in info.iter(f"{CAP_NS}polygon"):
            pts: list[tuple[float, float]] = []
            for pair in (poly.text or "").split():
                parts = pair.split(",", 1)
                if len(parts) != 2:
                    continue
                try:
                    lat, lon = float(parts[0]), float(parts[1])
                except ValueError:
                    continue
                pts.append((lon, lat))
            if len(pts) >= 3:
                polygons.append(pts)
        event = _text(info, "event")
        headline = _text(info, "headline") or event or "Alerta SMN"
        severity = _text(info, "severity")
        item = {
            "event": event,
            "headline": headline,
            "description": _text(info, "description"),
            "severity": severity,
            "urgency": _text(info, "urgency"),
            "onset": _text(info, "onset") or _text(root, "sent"),
            "expires": _text(info, "expires"),
            "level": _level(headline, severity),
            "polygons": polygons,
        }
        if _is_hydro_alert(item, source_url):
            alerts.append(item)
    return alerts


_ART_TZ = timezone(timedelta(hours=-3))


def _not_expired(alert: dict[str, Any], now: datetime) -> bool:
    try:
        raw = alert["expires"]
        if not isinstance(raw, str):
            return True
        exp = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
        if exp.tzinfo is None:
            exp = exp.replace(tzinfo=_ART_TZ)
        ref = now if now.tzinfo is not None else now.replace(tzinfo=timezone.utc)
        return exp > ref
    except (TypeError, ValueError, KeyError):
        return True  # unknown expiry: keep it (fail-safe)


def _cache_put(url: str, parsed: list[dict[str, Any]]) -> None:
    _cap_url_cache[url] = (time.monotonic(), parsed)
    while len(_cap_url_cache) > _CAP_CACHE_LIMIT:
        oldest_key = next(iter(_cap_url_cache))
        _cap_url_cache.pop(oldest_key, None)


async def fetch_smn_alerts(client: httpx.AsyncClient, now: datetime | None = None) -> dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    index_url = (os.getenv("RIOS_SMN_CAP_INDEX_URL") or SMN_CAP_INDEX_URL).strip()
    try:
        index = await client.get(index_url)
        if index.status_code != 200:
            return {"status": "unavailable", "updated_at": None, "alerts": []}
    except httpx.HTTPError:
        return {"status": "unavailable", "updated_at": None, "alerts": []}

    links = list(dict.fromkeys(_LINK_RE.findall(index.text)))
    sem = asyncio.Semaphore(10)

    async def one(url: str) -> list[dict[str, Any]]:
        cached = _cap_url_cache.get(url)
        if cached is not None and (time.monotonic() - cached[0]) < _CAP_CACHE_TTL_SECONDS:
            return cached[1]
        async with sem:
            try:
                resp = await client.get(url)
                if resp.status_code != 200:
                    return []
                parsed = parse_cap(resp.content, source_url=url)
                _cache_put(url, parsed)
                return parsed
            except (httpx.HTTPError, ET.ParseError, ValueError):
                return []

    batches = await asyncio.gather(*(one(u) for u in links))
    alerts = [a for batch in batches for a in batch if a["polygons"] and _not_expired(a, now)]
    return {"status": "live", "updated_at": now.isoformat(), "alerts": alerts}


def _valid_polygons(alert: dict[str, Any]) -> list[Polygon]:
    """Build valid non-empty Shapely polygons for an alert, repairing self-intersections."""
    polys: list[Polygon] = []
    for ring in alert.get("polygons") or []:
        try:
            geom = Polygon(ring)
            if not geom.is_valid:
                geom = geom.buffer(0)
        except Exception:
            continue
        if geom.is_empty or not geom.is_valid:
            continue
        if isinstance(geom, Polygon):
            polys.append(geom)
        elif hasattr(geom, "geoms"):
            for part in geom.geoms:
                if isinstance(part, Polygon) and not part.is_empty and part.is_valid:
                    polys.append(part)
    return polys


def alerts_for_points(alerts: list[dict[str, Any]], points: list[tuple[float, float]]) -> list[dict[str, Any]]:
    """Alerts whose polygon covers any (lon, lat) point of the basin."""
    shapely_points = [Point(lon, lat) for lon, lat in points]
    matched = []
    for alert in alerts:
        polys = _valid_polygons(alert)
        if any(poly.covers(pt) for poly in polys for pt in shapely_points):
            matched.append(alert)
    return matched


def alerts_for_basin(
    alerts: list[dict[str, Any]],
    points: list[tuple[float, float]],
    basin_polygon: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Alerts intersecting the basin polygon (when available) or covering any basin sample point."""
    if not basin_polygon:
        return alerts_for_points(alerts, points)
    try:
        basin_geom = shape(basin_polygon)
        if not basin_geom.is_valid:
            basin_geom = basin_geom.buffer(0)
        if basin_geom.is_empty or not basin_geom.is_valid:
            return alerts_for_points(alerts, points)
    except Exception:
        return alerts_for_points(alerts, points)

    shapely_points = [Point(lon, lat) for lon, lat in points]
    matched = []
    for alert in alerts:
        polys = _valid_polygons(alert)
        if any(poly.intersects(basin_geom) or any(poly.covers(pt) for pt in shapely_points) for poly in polys):
            matched.append(alert)
    return matched
