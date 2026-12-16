"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AttributionControl,
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  Popup,
  setWorkerUrl,
  type GeoJSONSource,
  type StyleSpecification,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  fmtNum,
  type Hazard,
  type HazardType,
  type RiskLevel,
  type RiverDetail,
} from "@/lib/api";
import { extractLocalRiverSegment, type GeoCoords } from "@/lib/geo";

export type BasemapKind = "topo" | "satellite";

export interface MapFocusPoint {
  lat: number;
  lon: number;
  zoom?: number;
  hazardId?: string;
  trigger: number;
}

interface RiverMapProps {
  river: RiverDetail;
  basemap: BasemapKind;
  initialCenter: [number, number];
  initialZoom: number;
  corridorBounds: [[number, number], [number, number]];
  minZoom?: number;
  maxBounds: [[number, number], [number, number]];
  userCoords?: GeoCoords | null;
  selectedCheckpointId: string | null;
  onSelectCheckpoint: (id: string) => void;
  showHazards?: boolean;
  recenterTrigger?: number;
  corridorTrigger?: number;
  zoomTrigger?: number;
  focusPoint?: MapFocusPoint | null;
  className?: string;
}

interface CheckpointMarkerEntry {
  id: string;
  el: HTMLButtonElement;
}

const WAZE_RIVER_COLORS: Record<RiskLevel, string> = {
  bajo: "#255C42",
  precaucion: "#C97A10",
  peligro: "#C63622",
  sin_datos: "#6B6660",
};

const FRIENDLY_HAZARD_LABELS: Record<HazardType, string> = {
  weir: "Azud o salto de agua",
  ford: "Vado que se corta al crecer",
  steep_drop: "Bajada con corriente fuerte",
  confluence: "Unión de arroyos",
};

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

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function getDetailFlyPadding() {
  if (typeof window === "undefined") {
    return { top: 64, bottom: 160, left: 48, right: 48 };
  }
  if (window.innerWidth < 1024) {
    return {
      top: 64,
      bottom: Math.round(window.innerHeight * 0.34),
      left: 24,
      right: 24,
    };
  }
  return { top: 64, bottom: 48, left: 220, right: 48 };
}

function buildHazardPopupHtml(hz: Hazard): string {
  const typeLabel = FRIENDLY_HAZARD_LABELS[hz.type] ?? "Punto de cuidado";
  return `<div class="max-w-[220px] text-xs leading-snug">
    <div class="font-semibold text-[#C63622]">${escapeHtml(typeLabel)}</div>
    <div class="font-semibold text-[#1F1C1A] mt-0.5">${escapeHtml(hz.label)}</div>
    ${
      hz.description
        ? `<p class="mt-1 text-[11px] text-[#5C554E]">${escapeHtml(
            hz.description
          )}</p>`
        : ""
    }
  </div>`;
}

const CP_WRAPPER_CLASS =
  "group flex flex-col items-center rounded-full cursor-pointer z-10 data-[selected=true]:z-20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#255C42] focus-visible:ring-offset-2";
const CP_PILL_CLASS =
  "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium shadow-[0_4px_12px_rgba(31,28,26,0.12)] transition-transform border-[#DED7C9] bg-[#FAF7F1] text-[#1F1C1A] group-hover:border-[#1F1C1A] group-hover:scale-105 group-data-[selected=true]:border-[#1F1C1A] group-data-[selected=true]:bg-[#1F1C1A] group-data-[selected=true]:text-[#FAF7F1] group-data-[selected=true]:scale-105";
const CP_DOT_CLASS =
  "h-1.5 w-1.5 rounded-full bg-[#1F1C1A] group-data-[selected=true]:h-2 group-data-[selected=true]:w-2 group-data-[selected=true]:ring-2 group-data-[selected=true]:ring-[#FAF7F1]";

export default function RiverMap({
  river,
  basemap,
  initialCenter,
  initialZoom,
  corridorBounds,
  minZoom = 10.5,
  maxBounds,
  userCoords = null,
  selectedCheckpointId,
  onSelectCheckpoint,
  showHazards = false,
  recenterTrigger = 0,
  corridorTrigger = 0,
  zoomTrigger = 0,
  focusPoint = null,
  className = "h-full w-full",
}: RiverMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const checkpointMarkersRef = useRef<Marker[]>([]);
  const checkpointEntriesRef = useRef<CheckpointMarkerEntry[]>([]);
  const hazardMarkersRef = useRef<Marker[]>([]);
  const gpsMarkerRef = useRef<Marker | null>(null);
  const popupRef = useRef<Popup | null>(null);
  const topoFailedRef = useRef(false);
  const selectCpRef = useRef(onSelectCheckpoint);
  const selectedCheckpointIdRef = useRef(selectedCheckpointId);
  const lastRiverSlugRef = useRef(river.slug);
  const lastRecenterRef = useRef(recenterTrigger);
  const lastCorridorRef = useRef(corridorTrigger);
  const lastZoomTriggerRef = useRef(zoomTrigger);
  const lastFocusTriggerRef = useRef(focusPoint?.trigger ?? 0);

  const latestConfigRef = useRef({
    basemap,
    initialCenter,
    initialZoom,
    corridorBounds,
    minZoom,
    maxBounds,
    userCoords,
  });

  useEffect(() => {
    selectCpRef.current = onSelectCheckpoint;
    selectedCheckpointIdRef.current = selectedCheckpointId;
    latestConfigRef.current = {
      basemap,
      initialCenter,
      initialZoom,
      corridorBounds,
      minZoom,
      maxBounds,
      userCoords,
    };
  });

  const [mapReady, setMapReady] = useState(false);
  const [zoomShowsHazards, setZoomShowsHazards] = useState(
    initialZoom >= 14.5
  );
  const [focusedHazardId, setFocusedHazardId] = useState<string | null>(null);

  const riverGeoJson = useMemo(() => {
    const coords = river.geometry?.coordinates ?? [];
    return {
      type: "FeatureCollection" as const,
      features:
        coords.length >= 2
          ? [
              {
                type: "Feature" as const,
                properties: {
                  slug: river.slug,
                  color: WAZE_RIVER_COLORS[river.risk_level] ?? "#255C42",
                },
                geometry: {
                  type: "LineString" as const,
                  coordinates: coords,
                },
              },
            ]
          : [],
    };
  }, [river]);

  // Waze-style local sub-segment alerts (~1.2 km around active danger reports & high-severity hazards)
  const alertsGeoJson = useMemo(() => {
    const coords = river.geometry?.coordinates ?? [];
    if (coords.length < 2) {
      return { type: "FeatureCollection" as const, features: [] };
    }

    const features: Array<{
      type: "Feature";
      properties: { kind: "report" | "hazard"; color: string };
      geometry: { type: "LineString"; coordinates: [number, number][] };
    }> = [];

    for (const cp of river.checkpoints ?? []) {
      const reps = cp.active_reports ?? [];
      const hasSevere = reps.some(
        (r) => r.report_type === "vado_cortado" || r.report_type === "agua_turbia"
      );
      const hasCaution = reps.some((r) => r.report_type === "corriente_fuerte");
      if (!hasSevere && !hasCaution) continue;

      const segment = extractLocalRiverSegment(
        coords,
        { lat: cp.lat, lon: cp.lon },
        0.6
      );
      if (segment.length >= 2) {
        features.push({
          type: "Feature",
          properties: {
            kind: "report",
            color: hasSevere ? "#C63622" : "#C97A10",
          },
          geometry: { type: "LineString", coordinates: segment },
        });
      }
    }

    for (const hz of river.hazards ?? []) {
      if (hz.severity?.toLowerCase() !== "high") continue;
      const segment = extractLocalRiverSegment(
        coords,
        { lat: hz.lat, lon: hz.lon },
        0.55
      );
      if (segment.length >= 2) {
        features.push({
          type: "Feature",
          properties: {
            kind: "hazard",
            color: "#C97A10",
          },
          geometry: { type: "LineString", coordinates: segment },
        });
      }
    }

    return { type: "FeatureCollection" as const, features };
  }, [river.geometry, river.checkpoints, river.hazards]);

  // Initialize MapLibre once per mount with padding so bottom card doesn't hide initial spot
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let destroyed = false;
    const cfg = latestConfigRef.current;

    // shortcut: worker served from public/maplibre-gl-worker.mjs for Next 16 Turbopack; refresh copy on maplibre-gl upgrade
    setWorkerUrl("/maplibre-gl-worker.mjs");

    const map = new MapLibreMap({
      container,
      style: buildRasterStyle(cfg.basemap),
      center: cfg.initialCenter,
      zoom: cfg.initialZoom,
      minZoom: cfg.minZoom,
      maxBounds: cfg.maxBounds,
      attributionControl: false,
    });

    map.jumpTo({
      center: cfg.initialCenter,
      zoom: cfg.initialZoom,
      padding: getDetailFlyPadding(),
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
      if (destroyed) return;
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

    map.on("zoomend", () => {
      if (destroyed) return;
      setZoomShowsHazards(map.getZoom() >= 14.5);
    });

    map.on("load", () => {
      if (destroyed) return;
      map.addSource("river-source", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

      map.addSource("river-alerts-source", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

      map.addLayer({
        id: "river-casing",
        type: "line",
        source: "river-source",
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": "#FAF7F1",
          "line-opacity": 0.94,
          "line-width": 9,
        },
      });

      map.addLayer({
        id: "river-line",
        type: "line",
        source: "river-source",
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": ["get", "color"],
          "line-width": 5,
        },
      });

      map.addLayer({
        id: "river-hazard-alerts-layer",
        type: "line",
        source: "river-alerts-source",
        minzoom: 13.5,
        filter: ["==", ["get", "kind"], "hazard"],
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": "#C97A10",
          "line-width": 6,
          "line-opacity": 0.72,
        },
      });

      map.addLayer({
        id: "river-report-alerts-layer",
        type: "line",
        source: "river-alerts-source",
        filter: ["==", ["get", "kind"], "report"],
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": ["get", "color"],
          "line-width": 6.5,
          "line-opacity": 0.95,
        },
      });

      mapRef.current = map;
      setMapReady(true);
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && popupRef.current) {
        popupRef.current.remove();
        popupRef.current = null;
      }
    };
    window.addEventListener("keydown", handleKeyDown);

    const resizeObserver = new ResizeObserver(() => {
      if (!destroyed) {
        map.resize();
      }
    });
    resizeObserver.observe(container);

    return () => {
      destroyed = true;
      window.removeEventListener("keydown", handleKeyDown);
      resizeObserver.disconnect();
      checkpointMarkersRef.current.forEach((m) => m.remove());
      checkpointMarkersRef.current = [];
      checkpointEntriesRef.current = [];
      hazardMarkersRef.current.forEach((m) => m.remove());
      hazardMarkersRef.current = [];
      gpsMarkerRef.current?.remove();
      gpsMarkerRef.current = null;
      popupRef.current?.remove();
      popupRef.current = null;
      mapRef.current = null;
      setMapReady(false);
      map.remove();
    };
  }, []);

  // Update GeoJSON data for river & Waze local alerts
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const riverSrc = map.getSource("river-source") as GeoJSONSource | undefined;
    if (riverSrc) riverSrc.setData(riverGeoJson);
    const alertsSrc = map.getSource("river-alerts-source") as
      | GeoJSONSource
      | undefined;
    if (alertsSrc) alertsSrc.setData(alertsGeoJson);
  }, [riverGeoJson, alertsGeoJson, mapReady]);

  // Adjust hazard segment layer minzoom when showHazards toggles
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (map.getLayer("river-hazard-alerts-layer")) {
      map.setLayerZoomRange(
        "river-hazard-alerts-layer",
        showHazards ? 0 : 13.5,
        24
      );
    }
  }, [showHazards, mapReady]);

  // Sync maxBounds whenever maxBounds changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    map.setMaxBounds(maxBounds);
  }, [mapReady, maxBounds]);

  // Reset camera if river.slug changes on a mounted map
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (lastRiverSlugRef.current === river.slug) return;
    lastRiverSlugRef.current = river.slug;
    const cfg = latestConfigRef.current;
    map.setMinZoom(cfg.minZoom);
    map.jumpTo({
      center: cfg.initialCenter,
      zoom: cfg.initialZoom,
      padding: getDetailFlyPadding(),
    });
  }, [river.slug, mapReady]);

  // Switch basemap cleanly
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

  // Create checkpoint markers ONLY when river.checkpoints changes (not on selection change)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    checkpointMarkersRef.current.forEach((m) => m.remove());
    checkpointMarkersRef.current = [];
    checkpointEntriesRef.current = [];

    for (const cp of river.checkpoints ?? []) {
      const isSelected = selectedCheckpointIdRef.current === cp.id;
      const hasReports = (cp.active_reports?.length ?? 0) > 0;

      const wrapper = document.createElement("button");
      wrapper.type = "button";
      wrapper.setAttribute(
        "aria-label",
        `Balneario ${cp.name}, km ${fmtNum(cp.km_downstream)}`
      );
      wrapper.setAttribute("aria-pressed", String(isSelected));
      wrapper.setAttribute("data-selected", String(isSelected));
      wrapper.className = CP_WRAPPER_CLASS;

      const pill = document.createElement("span");
      pill.className = CP_PILL_CLASS;

      const nameSpan = document.createElement("span");
      nameSpan.className = "max-w-[140px] truncate";
      nameSpan.textContent = cp.name;
      pill.append(nameSpan);

      if (hasReports) {
        const repDot = document.createElement("span");
        repDot.className = "h-1.5 w-1.5 rounded-full bg-[#C97A10] shrink-0";
        pill.append(repDot);
      }

      const stem = document.createElement("span");
      stem.className = "h-2 w-px bg-[#5C554E]";

      const anchorDot = document.createElement("span");
      anchorDot.className = CP_DOT_CLASS;

      wrapper.append(pill, stem, anchorDot);

      wrapper.addEventListener("click", (e) => {
        e.stopPropagation();
        selectCpRef.current(cp.id);
      });

      const marker = new Marker({ element: wrapper, anchor: "bottom" })
        .setLngLat([cp.lon, cp.lat])
        .addTo(map);
      checkpointMarkersRef.current.push(marker);
      checkpointEntriesRef.current.push({
        id: cp.id,
        el: wrapper,
      });
    }
  }, [mapReady, river.checkpoints]);

  // Update selected checkpoint marker data-selected attribute in-place to preserve keyboard focus
  useEffect(() => {
    if (!mapReady) return;
    for (const entry of checkpointEntriesRef.current) {
      const isSelected = entry.id === selectedCheckpointId;
      entry.el.setAttribute("aria-pressed", String(isSelected));
      entry.el.setAttribute("data-selected", String(isSelected));
    }
  }, [mapReady, selectedCheckpointId]);

  // Render hazard markers when showHazards, zoom >= 14.5, or focusedHazardId is active
  const displayHazardPins =
    showHazards || zoomShowsHazards || Boolean(focusedHazardId);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    hazardMarkersRef.current.forEach((m) => m.remove());
    hazardMarkersRef.current = [];
    if (!displayHazardPins) {
      popupRef.current?.remove();
      popupRef.current = null;
      return;
    }

    for (const hz of river.hazards ?? []) {
      const typeLabel = FRIENDLY_HAZARD_LABELS[hz.type] ?? "Punto de cuidado";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("aria-label", `Cuidado en el río: ${hz.label} (${typeLabel})`);
      btn.className =
        "flex h-8 w-8 items-center justify-center rounded-full border-2 border-[#FAF7F1] bg-[#C63622] text-xs font-bold text-[#FAF7F1] shadow cursor-pointer hover:scale-110 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#255C42] focus-visible:ring-offset-2";
      btn.textContent = "!";

      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        popupRef.current?.remove();
        const popup = new Popup({ offset: 14, closeButton: true })
          .setLngLat([hz.lon, hz.lat])
          .setHTML(buildHazardPopupHtml(hz))
          .addTo(map);
        popupRef.current = popup;
      });

      const marker = new Marker({ element: btn, anchor: "center" })
        .setLngLat([hz.lon, hz.lat])
        .addTo(map);
      hazardMarkersRef.current.push(marker);
    }
  }, [mapReady, river.hazards, displayHazardPins]);

  // Blue GPS dot marker when userCoords available
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    gpsMarkerRef.current?.remove();
    gpsMarkerRef.current = null;

    if (!userCoords) return;

    const halo = document.createElement("div");
    halo.setAttribute("aria-label", "Tu ubicación aproximada");
    halo.className =
      "pointer-events-none flex h-8 w-8 items-center justify-center rounded-full bg-[#1A73E8]/20";
    const dot = document.createElement("div");
    dot.className =
      "h-3.5 w-3.5 rounded-full border-2 border-[#FAF7F1] bg-[#1A73E8] shadow";
    halo.append(dot);

    gpsMarkerRef.current = new Marker({ element: halo, anchor: "center" })
      .setLngLat([userCoords.lon, userCoords.lat])
      .addTo(map);
  }, [mapReady, userCoords]);

  // Fly to selected checkpoint at zoom 15.2 with padding so bottom card doesn't cover the pin
  useEffect(() => {
    const map = mapRef.current;
    if (
      !map ||
      !mapReady ||
      !selectedCheckpointId ||
      zoomTrigger === 0 ||
      zoomTrigger === lastZoomTriggerRef.current
    ) {
      return;
    }
    lastZoomTriggerRef.current = zoomTrigger;
    const cp = river.checkpoints.find((c) => c.id === selectedCheckpointId);
    if (!cp) return;

    map.flyTo({
      center: [cp.lon, cp.lat],
      zoom: 15.2,
      padding: getDetailFlyPadding(),
      duration: prefersReducedMotion() ? 0 : 650,
      essential: true,
    });
  }, [mapReady, river.checkpoints, selectedCheckpointId, zoomTrigger]);

  // Fly to a specific hazard / point of care (zoom 15.4) and open its popup
  useEffect(() => {
    const map = mapRef.current;
    if (
      !map ||
      !mapReady ||
      !focusPoint ||
      focusPoint.trigger === 0 ||
      focusPoint.trigger === lastFocusTriggerRef.current
    ) {
      return;
    }
    lastFocusTriggerRef.current = focusPoint.trigger;

    const targetHz = focusPoint.hazardId
      ? river.hazards.find((h) => h.id === focusPoint.hazardId) ?? null
      : null;

    let cancelled = false;
    map.flyTo({
      center: [focusPoint.lon, focusPoint.lat],
      zoom: focusPoint.zoom ?? 15.4,
      padding: getDetailFlyPadding(),
      duration: prefersReducedMotion() ? 0 : 650,
      essential: true,
    });

    if (targetHz) {
      map.once("moveend", () => {
        if (cancelled) return;
        popupRef.current?.remove();
        const popup = new Popup({ offset: 14, closeButton: true })
          .setLngLat([targetHz.lon, targetHz.lat])
          .setHTML(buildHazardPopupHtml(targetHz))
          .addTo(map);
        popupRef.current = popup;
      });
    }

    return () => {
      cancelled = true;
    };
  }, [mapReady, focusPoint, river.hazards]);

  // Sync focusedHazardId state via event-free prop check on next focusPoint
  useEffect(() => {
    if (!focusPoint?.hazardId) return;
    const id = focusPoint.hazardId;
    const timer = window.setTimeout(() => setFocusedHazardId(id), 0);
    return () => window.clearTimeout(timer);
  }, [focusPoint]);

  // Fit all checkpoints of the corridor ("Ver tramo" button)
  useEffect(() => {
    const map = mapRef.current;
    if (
      !map ||
      !mapReady ||
      corridorTrigger === 0 ||
      corridorTrigger === lastCorridorRef.current
    ) {
      return;
    }
    lastCorridorRef.current = corridorTrigger;
    const cfg = latestConfigRef.current;
    map.fitBounds(cfg.corridorBounds, {
      padding: getDetailFlyPadding(),
      maxZoom: 14.0,
      duration: prefersReducedMotion() ? 0 : 650,
    });
  }, [mapReady, corridorTrigger]);

  // Recenter on GPS when recenterTrigger increments
  useEffect(() => {
    const map = mapRef.current;
    if (
      !map ||
      !mapReady ||
      recenterTrigger === 0 ||
      recenterTrigger === lastRecenterRef.current
    ) {
      return;
    }
    lastRecenterRef.current = recenterTrigger;

    const cfg = latestConfigRef.current;
    const [[minLon, minLat], [maxLon, maxLat]] = cfg.maxBounds;
    const gpsInCorridor =
      cfg.userCoords &&
      cfg.userCoords.lon >= minLon &&
      cfg.userCoords.lon <= maxLon &&
      cfg.userCoords.lat >= minLat &&
      cfg.userCoords.lat <= maxLat;

    if (gpsInCorridor) {
      map.flyTo({
        center: [cfg.userCoords!.lon, cfg.userCoords!.lat],
        zoom: 14.4,
        padding: getDetailFlyPadding(),
        duration: prefersReducedMotion() ? 0 : 650,
        essential: true,
      });
    } else {
      map.fitBounds(cfg.corridorBounds, {
        padding: getDetailFlyPadding(),
        maxZoom: 14.0,
        duration: prefersReducedMotion() ? 0 : 650,
      });
    }
  }, [mapReady, recenterTrigger]);

  return (
    <div
      role="region"
      aria-label={`Mapa cercano del ${river.name}`}
      className={`relative overflow-hidden bg-[#ECE6DA] ${
        basemap === "topo" ? "map-warm-canvas" : ""
      } ${className}`}
    >
      <div ref={containerRef} className="h-full w-full" />

      {/* Clean 1-line Waze-style river color legend */}
      <div
        aria-label="Referencias de color del río"
        className="pointer-events-none fixed top-[54px] left-2.5 z-10 inline-flex items-center gap-2.5 rounded-full border border-[#DED7C9] bg-[#FAF7F1]/95 px-3 py-1 text-[11px] font-medium text-[#1F1C1A] shadow-[0_2px_10px_rgba(31,28,26,0.08)] lg:top-auto lg:left-auto lg:right-3 lg:bottom-9"
      >
        <span className="inline-flex items-center gap-1">
          <span
            className="h-2 w-2 rounded-full bg-[#255C42]"
            aria-hidden="true"
          />
          Calma
        </span>
        <span className="inline-flex items-center gap-1">
          <span
            className="h-2 w-2 rounded-full bg-[#C97A10]"
            aria-hidden="true"
          />
          Cuidado
        </span>
        <span className="inline-flex items-center gap-1">
          <span
            className="h-2 w-2 rounded-full bg-[#C63622]"
            aria-hidden="true"
          />
          Alerta
        </span>
      </div>
    </div>
  );
}
