"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AttributionControl,
  LngLatBounds,
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  Popup,
  setWorkerUrl,
  type GeoJSONSource,
  type StyleSpecification,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Layers, Maximize2, Mountain, Satellite } from "lucide-react";
import {
  fmtNum,
  HAZARD_TYPE_META,
  RISK_META,
  type RiverDetail,
  type RiverSummary,
} from "@/lib/api";

type BasemapKind = "satellite" | "topo";

interface OverviewProps {
  mode: "overview";
  rivers: RiverSummary[];
  highlightedSlug?: string | null;
  onSelectRiver?: (slug: string) => void;
  onHoverRiver?: (slug: string | null) => void;
  className?: string;
}

interface DetailProps {
  mode: "detail";
  river: RiverDetail;
  selectedCheckpointId?: string | null;
  onSelectCheckpoint?: (id: string) => void;
  zoomTrigger?: number;
  className?: string;
}

export type RiverMapProps = OverviewProps | DetailProps;

const CORDOBA_SIERRAS_CENTER: [number, number] = [-64.55, -31.55];

// shortcut: public Esri/OpenTopoMap/OSM tiles without API key; replace with dedicated tile proxy under load
function buildRasterStyle(initialBasemap: BasemapKind): StyleSpecification {
  return {
    version: 8,
    sources: {
      "esri-satellite": {
        type: "raster",
        tiles: [
          "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        ],
        tileSize: 256,
        maxzoom: 19,
        attribution: "Esri, Maxar, Earthstar Geographics",
      },
      "osm-topo": {
        type: "raster",
        tiles: ["https://tile.opentopomap.org/{z}/{x}/{y}.png"],
        tileSize: 256,
        maxzoom: 17,
        attribution: "© OpenTopoMap (CC-BY-SA) · © OpenStreetMap",
      },
      "osm-fallback": {
        type: "raster",
        tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
        tileSize: 256,
        maxzoom: 19,
        attribution: "© OpenStreetMap",
      },
    },
    layers: [
      {
        id: "osm-fallback-layer",
        type: "raster",
        source: "osm-fallback",
        layout: { visibility: "none" },
      },
      {
        id: "osm-topo-layer",
        type: "raster",
        source: "osm-topo",
        layout: { visibility: initialBasemap === "topo" ? "visible" : "none" },
      },
      {
        id: "esri-satellite-layer",
        type: "raster",
        source: "esri-satellite",
        layout: {
          visibility: initialBasemap === "satellite" ? "visible" : "none",
        },
      },
    ],
  };
}

function escapeHtml(str: string): string {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function getBoundsForCoords(coords: [number, number][]): LngLatBounds | null {
  if (coords.length === 0) return null;
  const bounds = new LngLatBounds(coords[0], coords[0]);
  for (const coord of coords) {
    bounds.extend(coord);
  }
  return bounds;
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const OVERVIEW_MARKER_CLASS =
  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold shadow-sm transition-transform cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490] bg-white text-[#14212B] border-[#E2E6DF] hover:border-[#14212B] data-[active=true]:bg-[#14212B] data-[active=true]:text-white data-[active=true]:border-[#14212B] data-[active=true]:scale-105 data-[active=true]:z-10";

export default function RiverMap(props: RiverMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markersRef = useRef<Marker[]>([]);
  const overviewButtonRefs = useRef<Array<{ slug: string; el: HTMLButtonElement }>>(
    []
  );
  const popupRef = useRef<Popup | null>(null);
  const topoFailedRef = useRef(false);
  const hasFittedRef = useRef(false);

  const [mapReady, setMapReady] = useState(false);
  const [basemap, setBasemap] = useState<BasemapKind>(
    props.mode === "detail" ? "satellite" : "topo"
  );
  const [showCheckpoints, setShowCheckpoints] = useState(true);
  const [showHazards, setShowHazards] = useState(true);
  const [showHeadwater, setShowHeadwater] = useState(true);

  const overviewSelectRef = useRef(
    props.mode === "overview" ? props.onSelectRiver : undefined
  );
  const overviewHoverRef = useRef(
    props.mode === "overview" ? props.onHoverRiver : undefined
  );
  const detailSelectCpRef = useRef(
    props.mode === "detail" ? props.onSelectCheckpoint : undefined
  );

  useEffect(() => {
    if (props.mode === "overview") {
      overviewSelectRef.current = props.onSelectRiver;
      overviewHoverRef.current = props.onHoverRiver;
    } else {
      detailSelectCpRef.current = props.onSelectCheckpoint;
    }
  });

  const allBoundsCoords = useMemo<[number, number][]>(() => {
    const coords: [number, number][] = [];
    if (props.mode === "overview") {
      for (const r of props.rivers) {
        if (r.geometry?.coordinates) coords.push(...r.geometry.coordinates);
      }
    } else {
      if (props.river.geometry?.coordinates) {
        coords.push(...props.river.geometry.coordinates);
      }
      if (props.river.headwater) {
        coords.push([props.river.headwater.lon, props.river.headwater.lat]);
      }
    }
    return coords;
  }, [props]);

  const allBoundsCoordsRef = useRef(allBoundsCoords);
  useEffect(() => {
    allBoundsCoordsRef.current = allBoundsCoords;
  }, [allBoundsCoords]);

  const isDetailMode = props.mode === "detail";

  const fitMapToBounds = useCallback(
    (map: MapLibreMap, immediate = false) => {
      const container = containerRef.current;
      if (
        !container ||
        container.clientWidth === 0 ||
        container.clientHeight === 0
      ) {
        return false;
      }
      const bounds = getBoundsForCoords(allBoundsCoordsRef.current);
      if (!bounds) return false;

      map.fitBounds(bounds, {
        padding: { top: 48, bottom: 48, left: 44, right: 44 },
        maxZoom: isDetailMode ? 13 : 10.5,
        duration: immediate || prefersReducedMotion() ? 0 : 450,
      });
      hasFittedRef.current = true;
      return true;
    },
    [isDetailMode]
  );

  // Memoize river geojson
  const riversGeoJson = useMemo(() => {
    const list = props.mode === "overview" ? props.rivers : [props.river];
    return {
      type: "FeatureCollection" as const,
      features: list
        .filter((r) => r.geometry?.coordinates?.length >= 2)
        .map((r) => ({
          type: "Feature" as const,
          properties: {
            slug: r.slug,
            name: r.name,
            risk_level: r.risk_level,
            irc_score: r.irc_score ?? 0,
            color: RISK_META[r.risk_level]?.hex ?? "#0E7490",
            highlighted:
              props.mode === "overview" && props.highlightedSlug === r.slug
                ? 1
                : 0,
          },
          geometry: {
            type: "LineString" as const,
            coordinates: r.geometry.coordinates,
          },
        })),
    };
  }, [props]);

  // Initialize MapLibre once
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const initialBasemap: BasemapKind = isDetailMode ? "satellite" : "topo";

    // shortcut: worker served from public/maplibre-gl-worker.mjs for Next 16 Turbopack; refresh copy on maplibre-gl upgrade
    setWorkerUrl("/maplibre-gl-worker.mjs");

    const map = new MapLibreMap({
      container,
      style: buildRasterStyle(initialBasemap),
      center: CORDOBA_SIERRAS_CENTER,
      zoom: 8.7,
      attributionControl: false,
    });

    map.addControl(
      new AttributionControl({ compact: true }),
      "bottom-right"
    );
    map.addControl(
      new NavigationControl({ showCompass: false }),
      "top-right"
    );

    map.on("error", (ev) => {
      const sourceId =
        "sourceId" in ev ? (ev as { sourceId?: string }).sourceId : undefined;
      if (
        !topoFailedRef.current &&
        sourceId === "osm-topo" &&
        map.getLayer("osm-fallback-layer")
      ) {
        topoFailedRef.current = true;
        if (map.getLayoutProperty("osm-topo-layer", "visibility") === "visible") {
          map.setLayoutProperty("osm-topo-layer", "visibility", "none");
          map.setLayoutProperty("osm-fallback-layer", "visibility", "visible");
        }
      }
    });

    map.on("load", () => {
      map.addSource("rivers-source", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

      map.addLayer({
        id: "rivers-casing",
        type: "line",
        source: "rivers-source",
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": "#FFFFFF",
          "line-opacity": 0.92,
          "line-width": ["case", ["==", ["get", "highlighted"], 1], 10, 7],
        },
      });

      map.addLayer({
        id: "rivers-line",
        type: "line",
        source: "rivers-source",
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": ["get", "color"],
          "line-width": ["case", ["==", ["get", "highlighted"], 1], 6, 4],
        },
      });

      if (!isDetailMode) {
        map.on("mouseenter", "rivers-line", (e) => {
          map.getCanvas().style.cursor = "pointer";
          const slug = e.features?.[0]?.properties?.slug as string | undefined;
          if (slug) overviewHoverRef.current?.(slug);
        });
        map.on("mouseleave", "rivers-line", () => {
          map.getCanvas().style.cursor = "";
          overviewHoverRef.current?.(null);
        });
        map.on("click", "rivers-line", (e) => {
          const slug = e.features?.[0]?.properties?.slug as string | undefined;
          if (slug) overviewSelectRef.current?.(slug);
        });
      }

      mapRef.current = map;
      setMapReady(true);
    });

    const resizeObserver = new ResizeObserver(() => {
      map.resize();
      if (
        !hasFittedRef.current &&
        container.clientWidth > 0 &&
        container.clientHeight > 0
      ) {
        fitMapToBounds(map, true);
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];
      overviewButtonRefs.current = [];
      popupRef.current?.remove();
      popupRef.current = null;
      mapRef.current = null;
      hasFittedRef.current = false;
      setMapReady(false);
      map.remove();
    };
  }, [isDetailMode, fitMapToBounds]);

  // Switch basemap visibility cleanly
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (map.getLayer("esri-satellite-layer")) {
      map.setLayoutProperty(
        "esri-satellite-layer",
        "visibility",
        basemap === "satellite" ? "visible" : "none"
      );
    }
    const topoLayerId = topoFailedRef.current
      ? "osm-fallback-layer"
      : "osm-topo-layer";
    const otherTopoId = topoFailedRef.current
      ? "osm-topo-layer"
      : "osm-fallback-layer";
    if (map.getLayer(topoLayerId)) {
      map.setLayoutProperty(
        topoLayerId,
        "visibility",
        basemap === "topo" ? "visible" : "none"
      );
    }
    if (map.getLayer(otherTopoId)) {
      map.setLayoutProperty(otherTopoId, "visibility", "none");
    }
  }, [basemap, mapReady]);

  // Update GeoJSON data on rivers/highlight change
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const source = map.getSource("rivers-source") as GeoJSONSource | undefined;
    if (source) {
      source.setData(riversGeoJson);
    }
  }, [riversGeoJson, mapReady]);

  // Fit bounds when mode/rivers identity changes (skips hidden container; ResizeObserver handles reveal)
  const boundsSignature =
    props.mode === "overview"
      ? props.rivers.map((r) => r.slug).join(",")
      : props.river.slug;

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    hasFittedRef.current = false;
    fitMapToBounds(map, false);
  }, [boundsSignature, mapReady, fitMapToBounds]);

  // Render overview HTML markers ONLY when river list changes (never on hover!)
  const overviewRivers = props.mode === "overview" ? props.rivers : null;
  const highlightedSlug =
    props.mode === "overview" ? props.highlightedSlug ?? null : null;
  const highlightedSlugRef = useRef(highlightedSlug);
  useEffect(() => {
    highlightedSlugRef.current = highlightedSlug;
  }, [highlightedSlug]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !overviewRivers) return;

    markersRef.current.forEach((m) => m.remove());
    markersRef.current = [];
    overviewButtonRefs.current = [];
    popupRef.current?.remove();
    popupRef.current = null;

    for (const river of overviewRivers) {
      const coords = river.geometry?.coordinates;
      if (!coords || coords.length === 0) continue;
      const mid = coords[Math.floor(coords.length / 2)];
      const risk = RISK_META[river.risk_level];

      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute(
        "aria-label",
        `${river.name}, IRC ${fmtNum(river.irc_score, 0)}, riesgo ${risk.label}`
      );
      btn.className = OVERVIEW_MARKER_CLASS;
      btn.setAttribute(
        "data-active",
        String(river.slug === highlightedSlugRef.current)
      );

      const dot = document.createElement("span");
      dot.className = "h-2 w-2 rounded-full shrink-0";
      dot.style.backgroundColor = risk.hex;

      const label = document.createElement("span");
      label.textContent = river.name.replace(/^Río\s+/i, "");

      const score = document.createElement("span");
      score.className = "font-mono text-[11px] opacity-85 tabular-nums";
      score.textContent = fmtNum(river.irc_score, 0);

      btn.append(dot, label, score);
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        overviewSelectRef.current?.(river.slug);
      });
      btn.addEventListener("mouseenter", () => {
        overviewHoverRef.current?.(river.slug);
      });
      btn.addEventListener("mouseleave", () => {
        overviewHoverRef.current?.(null);
      });
      btn.addEventListener("focus", () => {
        overviewHoverRef.current?.(river.slug);
      });
      btn.addEventListener("blur", () => {
        overviewHoverRef.current?.(null);
      });

      const marker = new Marker({
        element: btn,
        anchor: "center",
      })
        .setLngLat(mid)
        .addTo(map);
      markersRef.current.push(marker);
      overviewButtonRefs.current.push({ slug: river.slug, el: btn });
    }
  }, [mapReady, overviewRivers]);

  // Toggle overview marker highlight attribute without recreating DOM nodes
  useEffect(() => {
    if (isDetailMode) return;
    for (const item of overviewButtonRefs.current) {
      item.el.setAttribute("data-active", String(item.slug === highlightedSlug));
    }
  }, [highlightedSlug, isDetailMode]);

  // Render detail markers
  const detailRiver = props.mode === "detail" ? props.river : null;
  const selectedCheckpointId =
    props.mode === "detail" ? props.selectedCheckpointId ?? null : null;

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !detailRiver) return;

    markersRef.current.forEach((m) => m.remove());
    markersRef.current = [];
    popupRef.current?.remove();
    popupRef.current = null;

    if (showHeadwater && detailRiver.headwater) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute(
        "aria-label",
        `Cuenca alta: ${detailRiver.headwater.name}, ${fmtNum(
          detailRiver.headwater.elevation_m,
          0
        )} metros`
      );
      btn.className =
        "inline-flex items-center gap-1 rounded-md border border-[#14212B] bg-[#14212B] px-2 py-1 text-[11px] font-semibold text-white shadow cursor-pointer hover:bg-[#1E3140] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]";
      btn.textContent = `▲ Naciente ${fmtNum(detailRiver.headwater.elevation_m, 0)}m`;

      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        popupRef.current?.remove();
        const popup = new Popup({ offset: 14, closeButton: true })
          .setLngLat([detailRiver.headwater.lon, detailRiver.headwater.lat])
          .setHTML(
            `<div class="text-xs leading-snug">
              <div class="font-semibold text-[#14212B]">Cuenca alta · ${escapeHtml(detailRiver.headwater.name)}</div>
              <div class="mt-1 font-mono text-[11px] text-[#52626D]">Altitud: ${fmtNum(detailRiver.headwater.elevation_m, 0)} m s.n.m.</div>
              <div class="font-mono text-[11px] text-[#0E7490]">Lluvia 3h: ${fmtNum(detailRiver.rain_upper_3h_mm)} mm · 12h: ${fmtNum(detailRiver.rain_upper_12h_mm)} mm</div>
              ${
                detailRiver.ina_sensor
                  ? `<div class="mt-1 border-t border-[#E2E6DF] pt-1 text-[11px] text-[#52626D]">Sensor INA ${escapeHtml(detailRiver.ina_sensor.station)}: <strong class="font-mono text-[#14212B]">${detailRiver.ina_sensor.value ?? "—"} ${escapeHtml(detailRiver.ina_sensor.unit)}</strong></div>`
                  : ""
              }
            </div>`
          )
          .addTo(map);
        popupRef.current = popup;
      });

      const marker = new Marker({ element: btn, anchor: "bottom" })
        .setLngLat([detailRiver.headwater.lon, detailRiver.headwater.lat])
        .addTo(map);
      markersRef.current.push(marker);
    }

    if (showHazards && detailRiver.hazards?.length) {
      for (const hz of detailRiver.hazards) {
        const meta = HAZARD_TYPE_META[hz.type];
        const btn = document.createElement("button");
        btn.type = "button";
        btn.setAttribute(
          "aria-label",
          `Peligro del cauce: ${hz.label} (${meta.label}) en km ${fmtNum(hz.km_downstream)}`
        );
        btn.className =
          "flex h-6 w-6 items-center justify-center rounded-full border-2 border-white bg-[#B45309] text-[11px] font-bold text-white shadow cursor-pointer hover:scale-110 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]";
        btn.textContent = "!";

        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          popupRef.current?.remove();
          const popup = new Popup({ offset: 12, closeButton: true })
            .setLngLat([hz.lon, hz.lat])
            .setHTML(
              `<div class="max-w-[220px] text-xs leading-snug">
                <div class="font-semibold text-[#B45309]">${escapeHtml(meta.label)}</div>
                <div class="font-semibold text-[#14212B] mt-0.5">${escapeHtml(hz.label)}</div>
                <div class="font-mono text-[11px] text-[#52626D] mt-0.5">km ${fmtNum(hz.km_downstream)} · ${escapeHtml(hz.severity)}</div>
                ${hz.description ? `<p class="mt-1 text-[11px] text-[#52626D]">${escapeHtml(hz.description)}</p>` : ""}
              </div>`
            )
            .addTo(map);
          popupRef.current = popup;
        });

        const marker = new Marker({ element: btn, anchor: "center" })
          .setLngLat([hz.lon, hz.lat])
          .addTo(map);
        markersRef.current.push(marker);
      }
    }

    if (showCheckpoints && detailRiver.checkpoints?.length) {
      detailRiver.checkpoints.forEach((cp, index) => {
        const isSelected = selectedCheckpointId === cp.id;
        const hasReports = cp.active_reports && cp.active_reports.length > 0;

        const btn = document.createElement("button");
        btn.type = "button";
        btn.setAttribute(
          "aria-label",
          `Balneario ${cp.name}, km ${fmtNum(cp.km_downstream)}`
        );
        btn.className = [
          "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold shadow-md transition-transform cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]",
          isSelected
            ? "bg-[#0E7490] text-white border-white scale-110 z-20"
            : "bg-white text-[#14212B] border-[#14212B]/30 hover:border-[#14212B] hover:scale-105 z-10",
        ].join(" ");

        const num = document.createElement("span");
        num.className = [
          "inline-flex h-4 w-4 items-center justify-center rounded-full font-mono text-[10px] font-bold tabular-nums",
          isSelected
            ? "bg-white text-[#0E7490]"
            : "bg-[#EEF0EB] text-[#14212B]",
        ].join(" ");
        num.textContent = String(index + 1);

        const nameSpan = document.createElement("span");
        nameSpan.className = "max-w-[125px] truncate";
        nameSpan.textContent = cp.name;

        btn.append(num, nameSpan);

        if (hasReports) {
          const repDot = document.createElement("span");
          repDot.className =
            "h-2 w-2 rounded-full bg-[#D97706] ring-1 ring-white shrink-0";
          btn.append(repDot);
        }

        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          detailSelectCpRef.current?.(cp.id);
        });

        const marker = new Marker({ element: btn, anchor: "bottom" })
          .setLngLat([cp.lon, cp.lat])
          .addTo(map);
        markersRef.current.push(marker);
      });
    }
  }, [
    mapReady,
    detailRiver,
    selectedCheckpointId,
    showCheckpoints,
    showHazards,
    showHeadwater,
  ]);

  // Smooth flyTo when selectedCheckpointId or zoomTrigger changes in detail mode
  const detailCheckpointsRef = useRef(detailRiver?.checkpoints ?? []);
  useEffect(() => {
    detailCheckpointsRef.current = detailRiver?.checkpoints ?? [];
  }, [detailRiver]);

  const detailZoomTrigger = props.mode === "detail" ? props.zoomTrigger : 0;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !isDetailMode || !selectedCheckpointId) {
      return;
    }
    const cp = detailCheckpointsRef.current.find(
      (c) => c.id === selectedCheckpointId
    );
    if (!cp) return;

    map.flyTo({
      center: [cp.lon, cp.lat],
      zoom: 15.3,
      duration: prefersReducedMotion() ? 0 : 750,
      essential: true,
    });
  }, [mapReady, isDetailMode, selectedCheckpointId, detailZoomTrigger]);

  const handleResetBounds = () => {
    const map = mapRef.current;
    if (!map) return;
    fitMapToBounds(map, false);
  };

  const regionLabel =
    props.mode === "overview"
      ? "Mapa general de ríos serranos de Córdoba"
      : `Mapa interactivo del ${props.river.name}`;

  return (
    <div
      role="region"
      aria-label={regionLabel}
      className={`relative overflow-hidden rounded-xl border border-[#E2E6DF] bg-[#EEF0EB] ${
        props.className ?? "h-[380px] sm:h-[440px]"
      }`}
    >
      <div ref={containerRef} className="h-full w-full" />

      {/* Top-left basemap switcher (NavigationControl is top-right) */}
      <div className="pointer-events-auto absolute top-3 left-3 z-10 flex flex-wrap items-center gap-1.5 pr-12">
        <div
          role="group"
          aria-label="Tipo de mapa"
          className="inline-flex rounded-lg border border-[#E2E6DF] bg-white p-0.5 shadow-sm"
        >
          <button
            type="button"
            aria-pressed={basemap === "satellite"}
            onClick={() => setBasemap("satellite")}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490] ${
              basemap === "satellite"
                ? "bg-[#14212B] text-white"
                : "text-[#52626D] hover:text-[#14212B]"
            }`}
          >
            <Satellite className="h-3.5 w-3.5" aria-hidden="true" />
            Satélite HD
          </button>
          <button
            type="button"
            aria-pressed={basemap === "topo"}
            onClick={() => setBasemap("topo")}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490] ${
              basemap === "topo"
                ? "bg-[#14212B] text-white"
                : "text-[#52626D] hover:text-[#14212B]"
            }`}
          >
            <Mountain className="h-3.5 w-3.5" aria-hidden="true" />
            Topográfico
          </button>
        </div>

        <button
          type="button"
          onClick={handleResetBounds}
          title="Ver trazado completo"
          aria-label="Centrar trazado completo en el mapa"
          className="inline-flex items-center gap-1 rounded-lg border border-[#E2E6DF] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#14212B] shadow-sm hover:bg-[#F6F7F4] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]"
        >
          <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">Encuadrar</span>
        </button>
      </div>

      {/* Bottom-left layer toggles in detail mode (clears bottom-right attribution on mobile) */}
      {props.mode === "detail" && (
        <div
          role="group"
          aria-label="Capas del mapa"
          className="pointer-events-auto absolute bottom-9 left-3 z-10 flex max-w-[calc(100%-3.25rem)] flex-wrap items-center gap-1 rounded-lg border border-[#E2E6DF] bg-white/95 p-1 shadow-sm sm:bottom-3 sm:gap-1.5 sm:p-1.5"
        >
          <span className="hidden items-center gap-1 px-1 text-[11px] font-semibold text-[#52626D] sm:inline-flex">
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            Capas:
          </span>
          <button
            type="button"
            aria-pressed={showCheckpoints}
            onClick={() => setShowCheckpoints((v) => !v)}
            className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490] ${
              showCheckpoints
                ? "border-[#0E7490] bg-[#ECFEFF] text-[#0E7490]"
                : "border-[#E2E6DF] bg-white text-[#52626D] hover:text-[#14212B]"
            }`}
          >
            Balnearios
          </button>
          <button
            type="button"
            aria-pressed={showHazards}
            onClick={() => setShowHazards((v) => !v)}
            className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490] ${
              showHazards
                ? "border-[#D97706] bg-[#FFFBEB] text-[#B45309]"
                : "border-[#E2E6DF] bg-white text-[#52626D] hover:text-[#14212B]"
            }`}
          >
            Peligros
          </button>
          <button
            type="button"
            aria-pressed={showHeadwater}
            onClick={() => setShowHeadwater((v) => !v)}
            className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490] ${
              showHeadwater
                ? "border-[#14212B] bg-[#14212B] text-white"
                : "border-[#E2E6DF] bg-white text-[#52626D] hover:text-[#14212B]"
            }`}
          >
            Cuenca alta
          </button>
        </div>
      )}
    </div>
  );
}
