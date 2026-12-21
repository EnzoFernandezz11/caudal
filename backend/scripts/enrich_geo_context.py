"""Enrich backend/data/rivers_geo.json with real subbasin polygons, IDECOR burned areas (2024-2026), and nearest BBVV fire stations."""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path
from typing import Any

import httpx
from shapely.geometry import LineString, MultiPoint, Point, mapping, shape
from shapely.ops import unary_union

ROOT = Path(__file__).resolve().parent.parent
GEO_PATH = ROOT / "data" / "rivers_geo.json"
REGISTRY_PATH = ROOT / "data" / "cordoba_stations_registry.json"

APRHI_SUBCUENCAS_URL = (
    "https://services1.arcgis.com/atxllciEI8CHWvwW/arcgis/rest/services/"
    "SubcuencasEmablsesPUBLICA/FeatureServer/0/query"
)
IDECOR_WFS_URL = "https://idecor-ws.mapascordoba.gob.ar/geoserver/idecor/wfs"

SUBCUENCA_CODES_BY_RIVER: dict[str, list[str]] = {
    "san-antonio": ["SR-07"],
    "cosquin": ["SR-02", "SR-06", "SR-03"],
    "santa-rosa": ["RT-03", "RT-04", "RT-05", "RT-06"],
    "los-reartes": ["LM-07", "LM-08"],
    "mina-clavero": ["LV-01", "LV-02"],
}

# Verified corrections over raw IDECOR BBVV records (phone errors and missing accents).
BBVV_OVERRIDES: dict[str, dict[str, str]] = {
    "102 AS": {"name": "Villas Ciudad de América", "phone": "03547-494340"},
    "168 FB": {"phone": "0351-153033966"},
    "044 AS": {"name": "Cosquín"},
    "096 FB": {"name": "Bialet Massé"},
    "064 FB": {"name": "Santa Rosa de Calamuchita"},
}

MIN_BASIN_PART_RATIO = 0.02
HEADWATER_CONTAINMENT_BUFFER_DEG = 0.02


def apply_bbvv_overrides(stations: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Apply curated name/phone overrides to BBVV station dicts without mutating inputs."""
    patched: list[dict[str, Any]] = []
    for st in stations:
        item = dict(st)
        override = BBVV_OVERRIDES.get(str(item.get("code") or "").strip())
        if override:
            item.update(override)
        patched.append(item)
    return patched


def clean_basin_polygon(basin_geom: Any, river: dict[str, Any]) -> Any:
    """Ensure basin_geom strictly contains headwater & geometry[0] and drop tiny (<2%) slivers."""
    if not basin_geom.is_valid:
        basin_geom = basin_geom.buffer(0)

    key_points: list[Point] = []
    hw = river.get("headwater") or {}
    if hw.get("lon") is not None and hw.get("lat") is not None:
        key_points.append(Point(float(hw["lon"]), float(hw["lat"])))
    coords = (river.get("geometry") or {}).get("coordinates") or []
    if coords:
        key_points.append(Point(float(coords[0][0]), float(coords[0][1])))

    missing_buffers = [pt.buffer(HEADWATER_CONTAINMENT_BUFFER_DEG) for pt in key_points if not basin_geom.contains(pt)]
    if missing_buffers:
        basin_geom = unary_union([basin_geom, *missing_buffers])
        if not basin_geom.is_valid:
            basin_geom = basin_geom.buffer(0)

    if basin_geom.geom_type == "MultiPolygon":
        total_area = basin_geom.area
        if total_area > 0:
            kept = [
                poly
                for poly in basin_geom.geoms
                if (poly.area / total_area) >= MIN_BASIN_PART_RATIO
                or any(poly.contains(pt) or poly.touches(pt) for pt in key_points)
            ]
            if kept:
                basin_geom = unary_union(kept)

    simplified = basin_geom.simplify(0.002, preserve_topology=True)
    if not simplified.is_valid:
        simplified = simplified.buffer(0)

    post_missing = [pt.buffer(HEADWATER_CONTAINMENT_BUFFER_DEG) for pt in key_points if not simplified.contains(pt)]
    if post_missing:
        simplified = unary_union([simplified, *post_missing]).simplify(0.001, preserve_topology=True)
        if not simplified.is_valid:
            simplified = simplified.buffer(0)
    return simplified


def assign_nearest_bomberos(river: dict[str, Any], bbvv_stations: list[dict[str, Any]]) -> None:
    """Attach nearest BBVV fire station (with overrides applied) to every checkpoint."""
    bbvv = apply_bbvv_overrides(bbvv_stations)
    if not bbvv:
        return
    for cp in river.get("checkpoints") or []:
        lat = cp.get("lat")
        lon = cp.get("lon")
        if lat is None or lon is None:
            continue
        best_bbvv = min(
            bbvv,
            key=lambda st: haversine_km(float(lat), float(lon), float(st["lat"]), float(st["lon"])),
        )
        dist_km = haversine_km(float(lat), float(lon), float(best_bbvv["lat"]), float(best_bbvv["lon"]))
        cp["nearest_bomberos"] = {
            "name": f"Bomberos Voluntarios {best_bbvv['name']}",
            "phone": best_bbvv.get("phone"),
            "distance_km": round(dist_km, 1),
        }


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2.0 * r * math.asin(min(1.0, math.sqrt(a)))


def _approx_polygon_area_ha(geom: Any) -> float:
    """Approximate planar area in hectares around lat -31.7°."""
    # At -31.7°, 1 deg lat ≈ 110.88 km, 1 deg lon ≈ 94.68 km => 1 deg² ≈ 1,049,811 ha
    return float(geom.area) * 1_049_811.0


def _fallback_basin_polygon(river: dict[str, Any]) -> Any:
    coords = (river.get("geometry") or {}).get("coordinates") or []
    pts = [(float(lon), float(lat)) for lon, lat in coords]
    hw = river.get("headwater") or {}
    if hw.get("lat") is not None and hw.get("lon") is not None:
        pts.append((float(hw["lon"]), float(hw["lat"])))
    if len(pts) >= 2:
        # ~6 km buffer around channel + headwater
        return LineString(pts).buffer(0.055)
    return MultiPoint(pts).buffer(0.055)


def _fetch_subbasin_polygons(client: httpx.Client) -> dict[str, Any]:
    by_code: dict[str, Any] = {}
    try:
        resp = client.get(
            APRHI_SUBCUENCAS_URL,
            params={"where": "1=1", "outFields": "COD_CUENC,RIO_PRINCI,NOMBRE", "f": "geojson"},
        )
        if resp.status_code == 200:
            for feat in resp.json().get("features") or []:
                props = feat.get("properties") or {}
                code = str(props.get("COD_CUENC") or "").strip()
                if code and feat.get("geometry"):
                    by_code[code] = shape(feat["geometry"])
    except Exception:
        pass
    return by_code


def _fetch_burned_areas(client: httpx.Client) -> dict[str, list[tuple[Any, dict[str, Any]]]]:
    years: dict[str, list[tuple[Any, dict[str, Any]]]] = {}
    for yr in ("2024", "2025", "2026"):
        items: list[tuple[Any, dict[str, Any]]] = []
        try:
            resp = client.get(
                IDECOR_WFS_URL,
                params={
                    "service": "WFS",
                    "version": "1.0.0",
                    "request": "GetFeature",
                    "typeName": f"idecor:area_quemada_{yr}",
                    "srsName": "EPSG:4326",
                    "outputFormat": "application/json",
                },
            )
            if resp.status_code == 200:
                for feat in resp.json().get("features") or []:
                    if feat.get("geometry"):
                        geom = shape(feat["geometry"])
                        if not geom.is_valid:
                            geom = geom.buffer(0)
                        items.append((geom, feat.get("properties") or {}))
        except Exception:
            pass
        years[yr] = items
    return years


def enrich_geo_data(
    geo_path: Path = GEO_PATH,
    registry_path: Path = REGISTRY_PATH,
) -> dict[str, Any]:
    geo = json.loads(geo_path.read_text(encoding="utf-8"))
    registry = json.loads(registry_path.read_text(encoding="utf-8")) if registry_path.exists() else {}
    bbvv_raw = registry.get("fire_stations_bbvv") or []
    bbvv = apply_bbvv_overrides(bbvv_raw)
    if registry and bbvv != bbvv_raw:
        registry["fire_stations_bbvv"] = bbvv
        registry_path.write_text(json.dumps(registry, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    with httpx.Client(timeout=30.0, follow_redirects=True) as client:
        subbasins = _fetch_subbasin_polygons(client)
        burned_by_year = _fetch_burned_areas(client)

    for slug, river in geo.items():
        codes = SUBCUENCA_CODES_BY_RIVER.get(slug) or []
        matched_geoms = [subbasins[c] for c in codes if c in subbasins]
        if matched_geoms:
            basin_geom = unary_union(matched_geoms)
        else:
            basin_geom = _fallback_basin_polygon(river)

        basin_geom = clean_basin_polygon(basin_geom, river)
        river["basin_polygon"] = mapping(basin_geom)

        # Upper half of the channel + headwater buffer for burned-area runoff sensitivity
        coords = (river.get("geometry") or {}).get("coordinates") or []
        upper_n = max(2, len(coords) // 2)
        upper_geom = LineString(coords[:upper_n]).buffer(0.06) if len(coords) >= 2 else basin_geom
        upper_zone = basin_geom.intersection(upper_geom)
        if upper_zone.is_empty:
            upper_zone = upper_geom
        upper_area_ha = max(100.0, _approx_polygon_area_ha(upper_zone))

        years_ha: dict[str, float] = {}
        latest_fire_date: str | None = None
        for yr, items in burned_by_year.items():
            yr_ha = 0.0
            for bgeom, props in items:
                if not upper_zone.intersects(bgeom):
                    continue
                inter = upper_zone.intersection(bgeom)
                if not inter.is_empty:
                    ha = _approx_polygon_area_ha(inter)
                    yr_ha += ha
                    raw_dt = str(props.get("fecha_deteccion") or "").rstrip("Z").strip()
                    if raw_dt and (latest_fire_date is None or raw_dt > latest_fire_date):
                        latest_fire_date = raw_dt
            years_ha[yr] = round(yr_ha, 1)

        total_ha_3y = round(sum(years_ha.values()), 1)
        burned_pct = min(100.0, round((total_ha_3y / upper_area_ha) * 100.0, 2))
        river["burned_area_stats"] = {
            "burned_ha_3y": total_ha_3y,
            "burned_pct_upper": burned_pct,
            "last_fire_date": latest_fire_date,
            "years": years_ha,
        }

        assign_nearest_bomberos(river, bbvv)

    geo_path.write_text(json.dumps(geo, ensure_ascii=False, indent=2), encoding="utf-8")
    return geo


def main() -> int:
    geo = enrich_geo_data()
    for slug, r in geo.items():
        print(
            f"{slug:14s} | burned={r['burned_area_stats']} | "
            f"cp0_bbvv={(r.get('checkpoints') or [{}])[0].get('nearest_bomberos')}"
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
