"""Sync master registry of Córdoba hydrological stations, reservoirs, future candidate rivers, and BBVV fire stations.

Generates ``backend/data/cordoba_stations_registry.json`` without discarding any discovered stations
outside the 6 currently active rivers so future expansions have verified coordinates & station codes.
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx

ROOT = Path(__file__).resolve().parent.parent
REGISTRY_PATH = ROOT / "data" / "cordoba_stations_registry.json"
CATALOG_PATH = ROOT / "data" / "rivers_catalog.json"

APRHI_BASE = "https://services1.arcgis.com/atxllciEI8CHWvwW/arcgis/rest/services"
INA_CIRSA_WFS = "https://sgainacirsa.ddns.net/geoserver/wspCirsa/ows"
IDECOR_WFS = "https://idecor-ws.mapascordoba.gob.ar/geoserver/idecor/wfs"

SIERRA_BBOX = (-65.6, -33.0, -63.8, -30.5)  # min_lon, min_lat, max_lon, max_lat

FUTURE_CANDIDATE_RIVERS: list[dict[str, Any]] = [
    {
        "slug": "rio-grande-ume-pay",
        "name": "Río Grande (Ume Pay / Calamuchita)",
        "valley": "Calamuchita",
        "level_stations": [
            {"code": "60009", "source": "APRHI", "name": "Río Grande - Ume Pay"},
            {"code": "36950", "source": "INA_ALERTA5", "name": "Grande - Ume Pay"},
        ],
        "rain_stations": ["1570", "5060", "30440"],
        "lat": -32.2183,
        "lon": -64.7514,
    },
    {
        "slug": "el-durazno",
        "name": "Río El Durazno (Comechingones)",
        "valley": "Calamuchita",
        "level_stations": [{"code": "36918", "source": "INA_ALERTA5", "name": "Durazno - La Florida"}],
        "rain_stations": ["39108", "30433"],
        "lat": -32.2158,
        "lon": -64.7658,
    },
    {
        "slug": "quillinzo",
        "name": "Río Quillinzo",
        "valley": "Calamuchita",
        "level_stations": [{"code": "30310", "source": "APRHI", "name": "Río Quillinzo"}],
        "rain_stations": [],
        "lat": -32.33,
        "lon": -64.55,
    },
    {
        "slug": "rio-de-la-cruz",
        "name": "Río de la Cruz",
        "valley": "Calamuchita",
        "level_stations": [{"code": "30218", "source": "APRHI", "name": "Río de la Cruz"}],
        "rain_stations": [],
        "lat": -32.29,
        "lon": -64.48,
    },
    {
        "slug": "los-chorrillos",
        "name": "Arroyo Los Chorrillos (Cabalango / Tanti)",
        "valley": "Punilla",
        "level_stations": [
            {"code": "30341", "source": "APRHI", "name": "Río Los Chorrillos"},
            {"code": "1301", "source": "INA_CIRSA", "name": "Los Chorrillos"},
        ],
        "rain_stations": ["30447", "30437"],
        "lat": -31.385,
        "lon": -64.54,
    },
    {
        "slug": "las-mojarras",
        "name": "Arroyo Las Mojarras",
        "valley": "Punilla",
        "level_stations": [{"code": "30373", "source": "APRHI", "name": "Río Las Mojarras"}],
        "rain_stations": ["30447"],
        "lat": -31.3413,
        "lon": -64.4873,
    },
    {
        "slug": "rio-del-medio",
        "name": "Río del Medio (La Cumbrecita)",
        "valley": "Calamuchita",
        "level_stations": [{"code": "30219", "source": "APRHI", "name": "Río del Medio - Puente RP S271"}],
        "rain_stations": ["30730", "30061"],
        "lat": -31.8807,
        "lon": -64.5689,
    },
    {
        "slug": "los-espinillos",
        "name": "Río Los Espinillos",
        "valley": "Calamuchita",
        "level_stations": [{"code": "70009", "source": "APRHI", "name": "Río Los Espinillos - Golpe de Agua"}],
        "rain_stations": ["30725", "2500", "30232"],
        "lat": -31.8394,
        "lon": -64.6033,
    },
    {
        "slug": "san-pedro",
        "name": "Río San Pedro",
        "valley": "Calamuchita / Paravachasca",
        "level_stations": [{"code": "30381", "source": "APRHI", "name": "Río San Pedro"}],
        "rain_stations": ["30243", "30723"],
        "lat": -31.7662,
        "lon": -64.5368,
    },
    {
        "slug": "panaholma-los-sauces",
        "name": "Río Panaholma y Río de los Sauces",
        "valley": "Traslasierra",
        "level_stations": [{"code": "30213", "source": "APRHI", "name": "Puente Carretero de Nono"}],
        "rain_stations": ["4000", "3350"],
        "lat": -31.8045,
        "lon": -65.0044,
    },
    {
        "slug": "suquia",
        "name": "Río Suquía (La Calera - Córdoba)",
        "valley": "Sierras Chicas / Capital",
        "level_stations": [{"code": "30372", "source": "INA_CIRSA", "name": "Diquecito (Omixom)"}],
        "rain_stations": [],
        "lat": -31.345,
        "lon": -64.335,
    },
    {
        "slug": "guanasacate-jesus-maria",
        "name": "Río Guanasacate / Jesús María",
        "valley": "Sierras Chicas Norte",
        "level_stations": [{"code": "33948", "source": "INA_ALERTA5", "name": "Guanasacate - Jesús María"}],
        "rain_stations": ["33723", "33353"],
        "lat": -30.9703,
        "lon": -64.0911,
    },
    {
        "slug": "santa-catalina",
        "name": "Río Santa Catalina (Colonia Hogar)",
        "valley": "Sierras Chicas Norte",
        "level_stations": [
            {"code": "37559", "source": "INA_ALERTA5", "name": "Santa Catalina - Colonia Hogar"},
            {"code": "4333", "source": "INA_CIRSA", "name": "Colonia Hogar"},
        ],
        "rain_stations": ["39188"],
        "lat": -30.8492,
        "lon": -64.2739,
    },
    {
        "slug": "segundo-xanaes",
        "name": "Río Segundo / Xanaes (Los Molinos - Despeñaderos)",
        "valley": "Paravachasca / Llanura",
        "level_stations": [
            {"code": "30228", "source": "APRHI", "name": "RPE56 - Los Molinos"},
            {"code": "37574", "source": "INA_ALERTA5", "name": "Segundo - Despeñaderos RN Nº 3"},
        ],
        "rain_stations": [],
        "lat": -31.8033,
        "lon": -64.3089,
    },
    {
        "slug": "tercero-ctalamochita",
        "name": "Río Tercero / Ctalamochita (Piedras Moras - Almafuerte)",
        "valley": "Calamuchita",
        "level_stations": [{"code": "34345", "source": "INA_ALERTA5", "name": "Tercero - Piedras Moras"}],
        "rain_stations": [],
        "lat": -32.1694,
        "lon": -64.2328,
    },
]

KNOWN_RESERVOIR_NOTES: dict[str, dict[str, Any]] = {
    "30334": {"name": "Dique San Roque", "spillway_m": 35.30},
    "30336": {"name": "Dique Los Molinos", "spillway_m": 53.00},
    "30335": {"name": "Dique Embalse Río III", "spillway_m": 46.50},
    "30338": {
        "name": "Dique La Viña",
        "spillway_m": 100.50,
        "aprhi_table_spillway_m": 95.00,
        "note": "Verificar escala APRHI (95.00 m) vs cota física histórica (100.50 m) antes de usar margen absoluto.",
        "outlet_sensor_code": "60005",
    },
    "30221": {"name": "Dique La Quebrada", "spillway_m": 34.00},
    "30299": {"name": "Dique Cruz del Eje", "spillway_m": 37.20},
    "30337": {"name": "Dique Piedras Moras"},
    "30339": {"name": "Dique Cerro Pelado"},
    "30256": {"name": "Dique Arroyo Corto"},
    "30223": {"name": "Dique El Cajón"},
    "30226": {"name": "Dique Pichanas"},
    "30347": {"name": "Dique Boca de Río"},
    "30508": {"name": "Dique Reolín"},
    "30388": {"name": "Dique Dumesnil"},
}


def _in_sierra_bbox(lat: float | None, lon: float | None) -> bool:
    if lat is None or lon is None:
        return False
    if abs(lat) < 0.01 and abs(lon) < 0.01:
        return False
    min_lon, min_lat, max_lon, max_lat = SIERRA_BBOX
    return min_lon <= lon <= max_lon and min_lat <= lat <= max_lat


def _fetch_aprhi_paginated(client: httpx.Client, service_path: str, where: str = "1=1") -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    offset = 0
    while True:
        resp = client.get(
            f"{APRHI_BASE}/{service_path}/FeatureServer/0/query",
            params={
                "where": where,
                "outFields": "*",
                "returnGeometry": "false",
                "resultOffset": offset,
                "resultRecordCount": 1000,
                "f": "json",
            },
        )
        resp.raise_for_status()
        payload = resp.json()
        feats = payload.get("features") or []
        rows.extend(f.get("attributes") or {} for f in feats)
        if not payload.get("exceededTransferLimit") or not feats:
            break
        offset += len(feats)
    return rows


def sync_registry() -> dict[str, Any]:
    with httpx.Client(timeout=25.0, follow_redirects=True) as client:
        aprhi_rows = _fetch_aprhi_paginated(client, "Estaciones_ultimamedicion_Publico")
        embalse_params = _fetch_aprhi_paginated(client, "NivelEmbalses_Parametros_CPA_PUB")

        cirsa_est_resp = client.get(
            INA_CIRSA_WFS,
            params={
                "service": "WFS",
                "version": "1.0.0",
                "request": "GetFeature",
                "typeName": "wspCirsa:sgaViewEstaciones",
                "outputFormat": "application/json",
            },
        )
        cirsa_est_resp.raise_for_status()
        cirsa_est = cirsa_est_resp.json().get("features") or []

        cirsa_cuencas_resp = client.get(
            INA_CIRSA_WFS,
            params={
                "service": "WFS",
                "version": "1.0.0",
                "request": "GetFeature",
                "typeName": "wspCirsa:sgaViewAlertasCuencas",
                "outputFormat": "application/json",
                "propertyName": "nro,nombre,nombre_corto,nivel,hs_ventana",
            },
        )
        cirsa_cuencas_resp.raise_for_status()
        cirsa_cuencas = [f.get("properties") or {} for f in (cirsa_cuencas_resp.json().get("features") or [])]

        bbvv_resp = client.get(
            IDECOR_WFS,
            params={
                "service": "WFS",
                "version": "1.0.0",
                "request": "GetFeature",
                "typeName": "idecor:cuarteles_bbvv",
                "srsName": "EPSG:4326",
                "outputFormat": "application/json",
            },
        )
        bbvv_resp.raise_for_status()
        bbvv_feats = bbvv_resp.json().get("features") or []

    all_sierra_stations: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, str]] = set()
    reservoirs_by_code: dict[str, dict[str, Any]] = {}

    param_by_code: dict[str, dict[str, Any]] = {}
    for p in embalse_params:
        c = str(p.get("Codigo") or p.get("codigo") or "").strip()
        if c:
            param_by_code[c] = p

    for row in aprhi_rows:
        code = str(row.get("Codigo") or "").strip()
        if not code:
            continue
        lat = row.get("Latitud")
        lon = row.get("Longitud")
        try:
            lat_f = float(lat) if lat is not None else None
            lon_f = float(lon) if lon is not None else None
        except (TypeError, ValueError):
            lat_f, lon_f = None, None

        est_nivel = str(row.get("Estacion_Nivel") or "").strip()
        owner = str(row.get("PropietarioEstacion") or "").strip()
        name = str(row.get("NombreEstacion") or row.get("Nombre") or "").strip()

        if code in KNOWN_RESERVOIR_NOTES or est_nivel == "NivelEmbalse":
            meta = dict(KNOWN_RESERVOIR_NOTES.get(code, {}))
            p_info = param_by_code.get(code) or {}
            if meta.get("spillway_m") is None and p_info.get("Vertedero") is not None:
                meta["spillway_m"] = p_info.get("Vertedero")
            reservoirs_by_code[code] = {
                "code": code,
                "name": meta.get("name") or name,
                "owner": owner,
                "lat": lat_f,
                "lon": lon_f,
                **meta,
            }

        if not _in_sierra_bbox(lat_f, lon_f):
            continue
        dpto = str(row.get("Dpto") or "").strip()
        if "fuera del territorio" in dpto.lower():
            continue

        key = (owner or "APRHI", code)
        if key in seen_keys:
            continue
        seen_keys.add(key)
        all_sierra_stations.append(
            {
                "code": code,
                "name": name,
                "owner": owner,
                "source": "APRHI_REST",
                "type": row.get("Tipo"),
                "estacion_nivel": est_nivel or None,
                "lat": round(lat_f, 6) if lat_f is not None else None,
                "lon": round(lon_f, 6) if lon_f is not None else None,
                "department": dpto or None,
                "basin": row.get("Cuenca"),
                "subbasin": row.get("Subcuenca"),
                "subbasin_embalse": row.get("Subcuenca_Embalses"),
            }
        )

    cirsa_stations_clean: list[dict[str, Any]] = []
    for feat in cirsa_est:
        props = feat.get("properties") or {}
        coords = (feat.get("geometry") or {}).get("coordinates") or []
        if len(coords) != 2:
            continue
        lon_f, lat_f = float(coords[0]), float(coords[1])
        if not _in_sierra_bbox(lat_f, lon_f):
            continue
        code = str(props.get("codigo") or "").strip()
        if not code:
            continue
        cirsa_stations_clean.append(
            {
                "code": code,
                "name": str(props.get("nombre") or "").strip(),
                "tipo": props.get("tipo"),
                "activo": bool(props.get("activo")),
                "en_mantenimiento": bool(props.get("en_mantenimiento")),
                "lat": round(lat_f, 6),
                "lon": round(lon_f, 6),
            }
        )

    fire_stations_bbvv: list[dict[str, Any]] = []
    for feat in bbvv_feats:
        props = feat.get("properties") or {}
        geom = feat.get("geometry") or {}
        coords = geom.get("coordinates") or []
        pt: list[float] | None = None
        if geom.get("type") == "MultiPoint" and coords and isinstance(coords[0], list):
            pt = coords[0]
        elif geom.get("type") == "Point" and len(coords) == 2:
            pt = coords
        if not pt or len(pt) != 2:
            continue
        lon_f, lat_f = float(pt[0]), float(pt[1])
        phone = str(props.get("telefono") or "").strip() or None
        fire_stations_bbvv.append(
            {
                "code": str(props.get("codigo") or "").strip(),
                "name": str(props.get("nombre") or "").strip().title(),
                "department": str(props.get("departamento") or "").strip().title(),
                "phone": phone,
                "lat": round(lat_f, 6),
                "lon": round(lon_f, 6),
            }
        )

    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8")) if CATALOG_PATH.exists() else {}
    active_basins: dict[str, Any] = {}
    for slug, river in catalog.items():
        active_basins[slug] = {
            "name": river.get("name"),
            "valley": river.get("valley"),
            "aprhi_level_stations": river.get("aprhi_level_stations") or [],
            "aprhi_rain_stations": river.get("aprhi_rain_stations") or [],
            "ina_cirsa_cuenca_nros": river.get("ina_cirsa_cuenca_nros") or [],
            "ina_cirsa_level_codes": river.get("ina_cirsa_level_codes") or [],
            "downstream_reservoir": river.get("downstream_reservoir"),
        }

    registry = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "sources": {
            "aprhi_rest": f"{APRHI_BASE}/Estaciones_ultimamedicion_Publico/FeatureServer/0",
            "ina_cirsa_wfs": INA_CIRSA_WFS,
            "idecor_wfs": IDECOR_WFS,
        },
        "counts": {
            "active_basins": len(active_basins),
            "future_candidate_rivers": len(FUTURE_CANDIDATE_RIVERS),
            "reservoirs": len(reservoirs_by_code),
            "sierra_stations_aprhi_rest": len(all_sierra_stations),
            "sierra_stations_ina_cirsa": len(cirsa_stations_clean),
            "ina_cirsa_cuencas": len(cirsa_cuencas),
            "fire_stations_bbvv": len(fire_stations_bbvv),
        },
        "active_basins": active_basins,
        "future_candidate_rivers": FUTURE_CANDIDATE_RIVERS,
        "reservoirs": sorted(reservoirs_by_code.values(), key=lambda x: str(x["code"])),
        "ina_cirsa_cuencas": sorted(cirsa_cuencas, key=lambda x: int(x.get("nro") or 0)),
        "ina_cirsa_stations": sorted(cirsa_stations_clean, key=lambda x: (str(x.get("tipo") or ""), str(x["code"]))),
        "all_sierra_stations": sorted(all_sierra_stations, key=lambda x: (str(x.get("department") or ""), str(x["code"]))),
        "fire_stations_bbvv": sorted(fire_stations_bbvv, key=lambda x: x["name"]),
    }
    REGISTRY_PATH.write_text(json.dumps(registry, ensure_ascii=False, indent=2), encoding="utf-8")
    return registry


def verify_registry(path: Path = REGISTRY_PATH) -> None:
    if not path.exists():
        raise SystemExit(f"Registry missing: {path}")
    data = json.loads(path.read_text(encoding="utf-8"))
    assert len(data.get("active_basins") or {}) == 6, "Expected 6 active basins"
    assert len(data.get("future_candidate_rivers") or []) >= 14, "Expected >=14 future candidate rivers"
    assert len(data.get("reservoirs") or []) >= 10, "Expected >=10 reservoirs"
    assert len(data.get("all_sierra_stations") or []) >= 150, "Expected >=150 sierra stations"
    assert len(data.get("fire_stations_bbvv") or []) >= 150, "Expected >=150 BBVV fire stations"
    for st in data["all_sierra_stations"]:
        assert st["lat"] is not None and st["lon"] is not None
        assert not (abs(st["lat"]) < 0.01 and abs(st["lon"]) < 0.01)
    for st in data["ina_cirsa_stations"]:
        assert not (abs(st["lat"]) < 0.01 and abs(st["lon"]) < 0.01)
    print(f"OK registry verified: {data['counts']}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync & verify Córdoba hydromet stations registry")
    parser.add_argument("--verify", action="store_true", help="Verify existing registry without fetching")
    args = parser.parse_args()
    if args.verify:
        verify_registry()
        return 0
    reg = sync_registry()
    verify_registry()
    print(f"Wrote {REGISTRY_PATH} ({reg['counts']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
