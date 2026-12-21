"""Build static river GIS dataset (data/rivers_geo.json) from catalog + OpenStreetMap Overpass (IDECOR WFS fallback) + Open-Meteo DEM."""

from __future__ import annotations

import json
import math
import time
from pathlib import Path
from typing import Any

import httpx
import numpy as np
from shapely.geometry import LineString, MultiLineString, Point, shape
from shapely.ops import linemerge, unary_union

ROOT = Path(__file__).resolve().parent.parent
CATALOG_PATH = ROOT / "data" / "rivers_catalog.json"
OUT_PATH = ROOT / "data" / "rivers_geo.json"

OVERPASS_MIRRORS = [
    "https://overpass.openstreetmap.fr/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
]
IDECOR_WFS = "https://idecor-ws.mapascordoba.gob.ar/geoserver/idecor/wfs"
OPEN_METEO_ELEV = "https://api.open-meteo.com/v1/elevation"

SAMPLE_POINTS = 35
SIMPLIFY_TOLERANCE_DEG = 0.00003
STEEP_DROP_THRESHOLD = 25.0
MAX_AUTO_STEEP_DROPS = 4
MIN_STEEP_DROP_SPACING_KM = 2.0
MAX_SEG_JUMP_KM = 0.8
MAX_SNAP_KM = 1.2
MIN_CHECKPOINT_SPACING_KM = 0.25


def haversine_km(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def line_length_km(line: LineString) -> float:
    coords = list(line.coords)
    return sum(
        haversine_km(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1])
        for i in range(1, len(coords))
    )


def trim_extreme_endpoint_jumps(line: LineString, max_jump_km: float = MAX_SEG_JUMP_KM) -> LineString:
    """Trim anomalous head/tail segments whose vertex-to-vertex jump exceeds max_jump_km."""
    coords = list(line.coords)
    while len(coords) > 2 and haversine_km(coords[0][0], coords[0][1], coords[1][0], coords[1][1]) > max_jump_km:
        coords.pop(0)
    while len(coords) > 2 and haversine_km(coords[-2][0], coords[-2][1], coords[-1][0], coords[-1][1]) > max_jump_km:
        coords.pop()
    return LineString(coords)


def assemble_linestring(lines: list[LineString]) -> tuple[LineString, float]:
    geom = unary_union(lines)
    if isinstance(geom, LineString):
        return geom, 0.0
    merged = linemerge(geom)
    if isinstance(merged, LineString):
        return merged, 0.0
    if not isinstance(merged, MultiLineString) or not merged.geoms:
        raise ValueError(f"Unsupported geometry after linemerge: {merged.geom_type}")

    # Seed from longest trunk and connect endpoints <= MAX_SEG_JUMP_KM, discarding orphan branches.
    remaining = sorted(
        [list(part.coords) for part in merged.geoms if len(part.coords) >= 2],
        key=lambda coords: LineString(coords).length,
        reverse=True,
    )
    chain = remaining.pop(0)
    max_jump_km = 0.0
    while remaining:
        head, tail = chain[0], chain[-1]
        best = (float("inf"), 0, False, False)  # (dist_km, idx, at_head, reverse)
        for idx, seg in enumerate(remaining):
            candidates = [
                (haversine_km(tail[0], tail[1], seg[0][0], seg[0][1]), idx, False, False),
                (haversine_km(tail[0], tail[1], seg[-1][0], seg[-1][1]), idx, False, True),
                (haversine_km(head[0], head[1], seg[-1][0], seg[-1][1]), idx, True, False),
                (haversine_km(head[0], head[1], seg[0][0], seg[0][1]), idx, True, True),
            ]
            best = min(best, *candidates, key=lambda item: item[0])
        dist_km, idx, at_head, rev = best
        if dist_km > MAX_SEG_JUMP_KM:
            break
        max_jump_km = max(max_jump_km, dist_km)
        nxt = remaining.pop(idx)
        if rev:
            nxt = nxt[::-1]
        chain = (nxt + chain) if at_head else (chain + nxt)
    return trim_extreme_endpoint_jumps(LineString(chain)), round(max_jump_km, 3)


def fetch_overpass_geometry(client: httpx.Client, overpass_query: str) -> tuple[LineString, float] | None:
    payload = f"[out:json][timeout:25];({overpass_query});out geom;"
    for mirror in OVERPASS_MIRRORS:
        for attempt in range(3):
            try:
                resp = client.post(mirror, data={"data": payload}, timeout=30.0)
                if resp.status_code == 200 and resp.text.lstrip().startswith("{"):
                    elements = resp.json().get("elements") or []
                    lines = [
                        LineString([(pt["lon"], pt["lat"]) for pt in el["geometry"]])
                        for el in elements
                        if el.get("type") == "way" and len(el.get("geometry") or []) >= 2
                    ]
                    if lines:
                        return assemble_linestring(lines)
                if resp.status_code in (403, 406, 500):
                    break  # Mirror blocked/rejected client; move immediately to next mirror.
            except Exception:
                pass
            time.sleep(2.5)
    return None


def fetch_idecor_geometry(client: httpx.Client, idecor_names: list[str]) -> tuple[LineString, float]:
    quoted = ",".join(f"'{name}'" for name in idecor_names)
    resp = client.get(
        IDECOR_WFS,
        params={
            "service": "WFS",
            "version": "2.0.0",
            "request": "GetFeature",
            "typeNames": "idecor:cursos_agua",
            "outputFormat": "application/json",
            "srsName": "EPSG:4326",
            "cql_filter": f"ncompleto IN ({quoted})",
        },
        timeout=25.0,
    )
    resp.raise_for_status()
    features = resp.json().get("features") or []
    if not features:
        raise ValueError(f"No IDECOR feature found for {idecor_names!r}")
    lines: list[LineString] = []
    for feat in features:
        geom = shape(feat["geometry"])
        if isinstance(geom, LineString):
            lines.append(geom)
        elif isinstance(geom, MultiLineString):
            lines.extend(geom.geoms)
    return assemble_linestring(lines)


def fetch_elevations(client: httpx.Client, lon_lat_pairs: list[tuple[float, float]]) -> list[float]:
    if not lon_lat_pairs:
        return []
    # shortcut: assumes <= 100 points per river batch; chunk into <= 100-point calls if checkpoints grow.
    lats = ",".join(f"{lat:.6f}" for _, lat in lon_lat_pairs)
    lons = ",".join(f"{lon:.6f}" for lon, _ in lon_lat_pairs)
    resp = client.get(OPEN_METEO_ELEV, params={"latitude": lats, "longitude": lons}, timeout=20.0)
    resp.raise_for_status()
    elevs = resp.json().get("elevation")
    if not isinstance(elevs, list) or len(elevs) != len(lon_lat_pairs):
        raise ValueError(f"Unexpected Open-Meteo elevation payload: {resp.text[:200]}")

    valid = [(i, float(e)) for i, e in enumerate(elevs) if e is not None]
    if not valid:
        raise ValueError("Open-Meteo returned null elevations for all requested coordinates")
    if len(valid) == len(elevs):
        return [e for _, e in valid]

    vx, vy = zip(*valid)
    return [float(x) for x in np.interp(range(len(elevs)), vx, vy)]


def snap_to_river(
    line: LineString, length_km: float, lon: float, lat: float, ctx: str
) -> tuple[Point, float, float]:
    pt_orig = Point(lon, lat)
    pt_on_line = line.interpolate(line.project(pt_orig))
    dist_km = haversine_km(lon, lat, pt_on_line.x, pt_on_line.y)
    assert dist_km < MAX_SNAP_KM, f"{ctx}: {dist_km:.2f} km from river line (>= {MAX_SNAP_KM} km)"
    km_down = round(line.project(pt_orig, normalized=True) * length_km, 2)
    return pt_on_line, km_down, dist_km


def detect_steep_drops(
    slug: str, profile: list[dict[str, Any]], min_km: float, max_km: float
) -> list[dict[str, Any]]:
    candidates = [
        p
        for p in profile
        if min_km <= p["km"] <= max_km and p["slope_m_per_km"] > STEEP_DROP_THRESHOLD
    ]
    candidates.sort(key=lambda p: p["slope_m_per_km"], reverse=True)
    selected: list[dict[str, Any]] = []
    for pt in candidates:
        if any(abs(pt["km"] - s["km_downstream"]) < MIN_STEEP_DROP_SPACING_KM for s in selected):
            continue
        selected.append(
            {
                "id": f"{slug}-steep-{len(selected) + 1}",
                "type": "steep_drop",
                "label": "Zona de saltos y ollas",
                "lat": pt["lat"],
                "lon": pt["lon"],
                "km_downstream": pt["km"],
                "severity": "high" if pt["slope_m_per_km"] > 45.0 else "medium",
                "description": (
                    "El río baja con pendiente fuerte entre piedras: puede haber pozones profundos y corriente rápida."
                ),
                "source": "dem",
            }
        )
        if len(selected) >= MAX_AUTO_STEEP_DROPS:
            break
    return selected


def build_river(client: httpx.Client, entry: dict[str, Any]) -> tuple[dict[str, Any], float, float]:
    slug = entry["slug"]
    osm_result = fetch_overpass_geometry(client, entry["overpass_query"]) if entry.get("overpass_query") else None
    if osm_result is not None:
        line, max_jump_km = osm_result
        source_label = "OpenStreetMap + Copernicus DEM"
    else:
        idecor_names = entry.get("idecor_names") or [entry["idecor_name"]]
        line, max_jump_km = fetch_idecor_geometry(client, idecor_names)
        source_label = "IDECOR + Copernicus DEM"

    # Guard against long anomalous head/tail segments (e.g. flat reservoir jumps).
    line = trim_extreme_endpoint_jumps(line)

    # Ensure index 0 is upstream (higher elevation) and -1 is downstream.
    end_elevs = fetch_elevations(client, [line.coords[0][:2], line.coords[-1][:2]])
    if end_elevs[0] < end_elevs[1]:
        line = LineString(list(line.coords)[::-1])

    length_km = round(line_length_km(line), 2)
    sample_pts = [line.interpolate(i / (SAMPLE_POINTS - 1), normalized=True) for i in range(SAMPLE_POINTS)]

    headwater = dict(entry["headwater"])
    balneario_ref = dict(entry["balneario_ref"])
    snapped_cps: list[tuple[dict[str, Any], Point, float]] = []
    max_snap_km = 0.0
    for cp in entry["checkpoints"]:
        pt_on_line, km_down, dist_km = snap_to_river(
            line, length_km, cp["lon"], cp["lat"], f"{slug}/checkpoint/{cp['id']}"
        )
        max_snap_km = max(max_snap_km, dist_km)
        snapped_cps.append((cp, pt_on_line, km_down))

    batch_coords: list[tuple[float, float]] = [(p.x, p.y) for p in sample_pts]
    batch_coords.append((headwater["lon"], headwater["lat"]))
    batch_coords.append((balneario_ref["lon"], balneario_ref["lat"]))

    elevs = fetch_elevations(client, batch_coords)
    raw_sample_elevs = elevs[:SAMPLE_POINTS]
    headwater["elevation_m"] = round(elevs[SAMPLE_POINTS], 1)
    balneario_ref["elevation_m"] = round(elevs[SAMPLE_POINTS + 1], 1)

    # Enforce monotonically non-increasing elevation downstream to smooth DEM noise.
    mono_elevs: list[float] = []
    running_min = float("inf")
    for e in raw_sample_elevs:
        running_min = min(running_min, e)
        mono_elevs.append(round(running_min, 1))

    profile: list[dict[str, Any]] = []
    for i, pt in enumerate(sample_pts):
        km = round((i / (SAMPLE_POINTS - 1)) * length_km, 2)
        if i > 0:
            dk = km - profile[-1]["km"]
            slope = round((mono_elevs[i - 1] - mono_elevs[i]) / dk, 2) if dk > 0 else 0.0
        else:
            slope = 0.0
        profile.append(
            {
                "km": km,
                "lat": round(pt.y, 5),
                "lon": round(pt.x, 5),
                "elevation_m": mono_elevs[i],
                "slope_m_per_km": slope,
            }
        )

    drop_m = round(profile[0]["elevation_m"] - profile[-1]["elevation_m"], 1)
    avg_slope = round(drop_m / length_km, 2) if length_km > 0 else 0.0

    prof_kms = [p["km"] for p in profile]
    checkpoints = []
    for cp, pt_on_line, km_down in snapped_cps:
        elev_m = round(float(np.interp(km_down, prof_kms, mono_elevs)), 1)
        checkpoints.append(
            {
                **cp,
                "lat": round(pt_on_line.y, 6),
                "lon": round(pt_on_line.x, 6),
                "km_downstream": km_down,
                "elevation_m": elev_m,
            }
        )
    checkpoints.sort(key=lambda c: c["km_downstream"])

    # shortcut: hazards use curated Córdoba structures + automated steep-drop detection; add OSM weir/ford sync when mirror is stable.
    hazards = []
    for hz in entry.get("hazards", []):
        pt_on_line, km_down, dist_km = snap_to_river(
            line, length_km, hz["lon"], hz["lat"], f"{slug}/hazard/{hz['id']}"
        )
        max_snap_km = max(max_snap_km, dist_km)
        hazards.append(
            {
                **hz,
                "lat": round(pt_on_line.y, 6),
                "lon": round(pt_on_line.x, 6),
                "km_downstream": km_down,
            }
        )
    first_cp_km = checkpoints[0]["km_downstream"]
    last_cp_km = checkpoints[-1]["km_downstream"]
    hazards.extend(detect_steep_drops(slug, profile, first_cp_km - 5.0, last_cp_km + 2.0))
    hazards.sort(key=lambda h: h["km_downstream"])

    simplified = line.simplify(SIMPLIFY_TOLERANCE_DEG)
    coords = [[round(c[0], 6), round(c[1], 6)] for c in simplified.coords]

    river = {
        "slug": slug,
        "name": entry["name"],
        "valley": entry["valley"],
        "source": source_label,
        "length_km": length_km,
        "elevation_drop_m": drop_m,
        "avg_slope_m_per_km": avg_slope,
        "headwater": headwater,
        "balneario_ref": balneario_ref,
        "geometry": {"type": "LineString", "coordinates": coords},
        "elevation_profile": profile,
        "checkpoints": checkpoints,
        "hazards": hazards,
    }
    return river, max_jump_km, max_snap_km


def validate_output(geo: dict[str, Any], expected_slugs: list[str]) -> None:
    assert list(geo.keys()) == expected_slugs, f"Unexpected river keys: {list(geo.keys())}"
    assert geo["cosquin"]["elevation_drop_m"] > 500, f"cosquin drop too low: {geo['cosquin']['elevation_drop_m']}"
    for slug, r in geo.items():
        n_coords = len(r["geometry"]["coordinates"])
        assert n_coords > 15, f"{slug}: expected >15 coordinates, got {n_coords}"
        assert r["elevation_drop_m"] > 0, f"{slug}: expected positive drop, got {r['elevation_drop_m']}"
        assert len(r["elevation_profile"]) == SAMPLE_POINTS, f"{slug}: expected {SAMPLE_POINTS} profile points"
        assert r["elevation_profile"][-1]["km"] == r["length_km"], (
            f"{slug}: profile end {r['elevation_profile'][-1]['km']} != length_km {r['length_km']}"
        )
        prof_elevs = [p["elevation_m"] for p in r["elevation_profile"]]
        assert all(prof_elevs[i] <= prof_elevs[i - 1] for i in range(1, len(prof_elevs))), (
            f"{slug}: elevation_profile not monotone downstream"
        )
        kms = [c["km_downstream"] for c in r["checkpoints"]]
        assert kms == sorted(kms), f"{slug}: checkpoints not sorted"
        for i in range(1, len(kms)):
            assert kms[i] - kms[i - 1] >= MIN_CHECKPOINT_SPACING_KM, (
                f"{slug}: checkpoints too close ({kms[i - 1]} vs {kms[i]} km)"
            )
        cp_elevs = [c["elevation_m"] for c in r["checkpoints"]]
        assert all(cp_elevs[i] <= cp_elevs[i - 1] for i in range(1, len(cp_elevs))), (
            f"{slug}: checkpoint elevations not monotone downstream"
        )
        assert cp_elevs[0] <= prof_elevs[0] and cp_elevs[-1] >= prof_elevs[-1], (
            f"{slug}: checkpoint elevations outside profile bounds"
        )
        for h in r["hazards"]:
            assert isinstance(h.get("label"), str) and h["label"].strip(), f"{slug}: hazard missing label: {h}"


def main() -> None:
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    geo: dict[str, Any] = {}
    with httpx.Client(headers={"User-Agent": "RiosCordobaGeoBuilder/1.0"}) as client:
        for slug, entry in catalog.items():
            print(f"Building {slug}...")
            river, max_jump_km, max_snap_km = build_river(client, entry)
            geo[slug] = river
            p0 = river["elevation_profile"][0]["elevation_m"]
            p1 = river["elevation_profile"][-1]["elevation_m"]
            print(
                f"  -> [{river['source']}] {river['length_km']} km | elev {p0}->{p1} m (drop {river['elevation_drop_m']} m) | "
                f"{len(river['geometry']['coordinates'])} coords | max_seg_jump {max_jump_km:.3f} km | "
                f"max_snap {max_snap_km:.3f} km | {len(river['checkpoints'])} checkpoints | {len(river['hazards'])} hazards"
            )
            time.sleep(2.0)

    validate_output(geo, list(catalog.keys()))
    OUT_PATH.write_text(json.dumps(geo, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {OUT_PATH} ({OUT_PATH.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
