"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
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
  formatExpiresIn,
  formatRelativeTime,
  isReportActive,
  isWarningReportType,
  REPORT_TTL_LABEL,
  REPORT_TYPE_META,
  sortReportsByPriority,
  WAZE_RISK_HEX,
  type Checkpoint,
  type Hazard,
  type HazardType,
  type Report,
  type RiverDetail,
  type SpotAlertLevel,
} from "@/lib/api";
import {
  buildColoredRiverSegments,
  type GeoCoords,
  type RiverSegmentOverlay,
} from "@/lib/geo";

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
  hasFeedbackNotice?: boolean;
  className?: string;
}

interface CheckpointMarkerEntry {
  id: string;
  el: HTMLButtonElement;
}

interface HazardMarkerEntry {
  id: string | null;
  el: HTMLButtonElement;
}

const FRIENDLY_HAZARD_LABELS: Record<HazardType, string> = {
  weir: "Azud o salto de agua",
  ford: "Vado que se corta al crecer",
  steep_drop: "Bajada con corriente fuerte",
  confluence: "Unión de arroyos",
};

// shortcut: public Esri World Street Map / World Imagery / OSM tiles without API key; replace with dedicated tile proxy under load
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
        maxzoom: 17,
        attribution: "Esri, Maxar, Earthstar Geographics",
      },
      "esri-street": {
        type: "raster",
        tiles: [
          "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
        ],
        tileSize: 256,
        maxzoom: 17,
        attribution: "© Esri · © OpenStreetMap",
      },
      "osm-fallback": {
        type: "raster",
        tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
        tileSize: 256,
        maxzoom: 18,
        attribution: "© OpenStreetMap",
      },
    },
    layers: [
      {
        id: "osm-fallback-layer",
        type: "raster",
        source: "osm-fallback",
        layout: { visibility: "none" },
        paint: {
          "raster-saturation": -0.78,
          "raster-contrast": -0.05,
        },
      },
      {
        id: "esri-street-layer",
        type: "raster",
        source: "esri-street",
        layout: { visibility: initialBasemap === "topo" ? "visible" : "none" },
        paint: {
          "raster-saturation": -0.78,
          "raster-contrast": -0.05,
        },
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
    return { top: 80, bottom: 160, left: 48, right: 48 };
  }
  if (window.innerWidth < 1024) {
    return {
      top: 64,
      bottom: Math.round(window.innerHeight * 0.34),
      left: 24,
      right: 24,
    };
  }
  const leftPad = Math.min(440, Math.round(window.innerWidth * 0.42));
  return { top: 80, bottom: 56, left: leftPad, right: 56 };
}

function buildHazardPopupHtml(hz: Hazard): string {
  const typeLabel = FRIENDLY_HAZARD_LABELS[hz.type] ?? "Punto de cuidado";
  return `<div class="max-w-[240px] text-xs leading-snug">
    <span class="inline-flex items-center rounded-full bg-[#FBF2E1] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#9A5B0A]">Cuidado fijo del lugar</span>
    <div class="mt-1.5 text-[11px] font-semibold text-[#8A6220]">${escapeHtml(typeLabel)}</div>
    <div class="mt-0.5 text-sm font-semibold text-[#1F1C1A]">${escapeHtml(hz.label)}</div>
    ${
      hz.description
        ? `<p class="mt-1 text-xs leading-relaxed text-[#5C554E]">${escapeHtml(
            hz.description
          )}</p>`
        : ""
    }
    <p class="mt-1.5 border-t border-[#DED7C9] pt-1.5 text-[11px] text-[#5C554E]">Siempre presente acá, incluso con el río tranquilo.</p>
  </div>`;
}

function effectiveSpotAlertLevel(
  cp: Checkpoint,
  warningReps: Report[]
): SpotAlertLevel {
  if (warningReps.length === 0) return "none";
  if (cp.alert_level === "peligro" || cp.alert_level === "precaucion") {
    return cp.alert_level;
  }
  return "precaucion";
}

function buildTemporalReportPopupHtml(
  cp: Checkpoint,
  warningReports: Report[],
  alertLevel: SpotAlertLevel
): string {
  const sorted = sortReportsByPriority(warningReports);
  const latest = sorted[0];
  const isSevere = alertLevel === "peligro";
  const pillClass = isSevere
    ? "bg-[#FCECE8] text-[#B33A22]"
    : "bg-[#FBF2E1] text-[#9A5B0A]";
  const reportLabel =
    REPORT_TYPE_META[latest.report_type]?.label ?? latest.report_type;
  const relTime = formatRelativeTime(latest.created_at);
  const expiresIn = formatExpiresIn(latest.expires_at);
  const statusLabel =
    latest.confirmations >= 2
      ? `Confirmado (${latest.confirmations} personas)`
      : "Sin confirmar (1 persona)";
  const metaParts = [relTime, expiresIn, statusLabel].filter(Boolean);
  const extraCount = sorted.length > 1 ? sorted.length - 1 : 0;
  const ttlLabel = REPORT_TTL_LABEL[latest.report_type] ?? "dura 2 h";

  return `<div class="max-w-[245px] text-xs leading-snug">
    <span class="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${pillClass}">Alerta temporal · ahora</span>
    <div class="mt-1.5 text-sm font-semibold text-[#1F1C1A]">${escapeHtml(reportLabel)}</div>
    <div class="text-[11px] font-medium text-[#5C554E]">${escapeHtml(cp.name)}</div>
    ${
      latest.note
        ? `<p class="mt-1 text-xs leading-snug text-[#1F1C1A]">${escapeHtml(
            latest.note
          )}</p>`
        : ""
    }
    <p class="mt-1 text-[11px] text-[#5C554E]">${escapeHtml(metaParts.join(" · "))}${
    extraCount > 0 ? ` · +${extraCount} más` : ""
  }</p>
    <p class="mt-1.5 border-t border-[#DED7C9] pt-1.5 text-[11px] text-[#5C554E]">Aviso temporal de gente en el río (${escapeHtml(
      ttlLabel
    )}).</p>
  </div>`;
}

const HAZARD_WRAPPER_CLASS =
  "group flex h-9 w-9 items-center justify-center cursor-pointer z-[25] data-[active=true]:z-[28] focus-visible:outline-none";
const HAZARD_BADGE_CLASS =
  "flex h-7 w-7 items-center justify-center rounded-lg border-2 border-[#8A6220] bg-[#FAF7F1] text-[#8A6220] shadow-[0_3px_10px_rgba(31,28,26,0.18)] transition-transform group-hover:scale-110 group-hover:bg-[#FBF2E1] group-data-[active=true]:scale-110 group-data-[active=true]:bg-[#FBF2E1] group-data-[active=true]:ring-2 group-data-[active=true]:ring-[#9A5B0A]/35 group-focus-visible:ring-2 group-focus-visible:ring-[#255C42]";
const HAZARD_TRIANGLE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>';

const CP_WRAPPER_CLASS =
  "group flex flex-col items-center rounded-full cursor-pointer z-10 data-[selected=true]:z-20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#255C42] focus-visible:ring-offset-2";
const CP_PILL_CLASS =
  "inline-flex items-center gap-1.5 rounded-full border py-1 pr-2.5 pl-1.5 text-xs font-medium shadow-[0_4px_12px_rgba(31,28,26,0.14)] transition-transform border-[#DED7C9] bg-[#FAF7F1] text-[#1F1C1A] group-hover:border-[#1F1C1A] group-hover:scale-105 group-data-[selected=true]:border-[#1F1C1A] group-data-[selected=true]:bg-[#1F1C1A] group-data-[selected=true]:text-[#FAF7F1] group-data-[selected=true]:scale-105";
const CP_BADGE_CLASS =
  "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums bg-[#ECE6DA] text-[#1F1C1A] group-data-[selected=true]:bg-[#FAF7F1] group-data-[selected=true]:text-[#1F1C1A]";
const CP_DOT_CLASS =
  "h-2 w-2 rounded-full border border-[#FAF7F1] bg-[#1F1C1A] group-data-[selected=true]:h-2.5 group-data-[selected=true]:w-2.5 group-data-[selected=true]:ring-2 group-data-[selected=true]:ring-[#FAF7F1]";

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
  hasFeedbackNotice = false,
  className = "h-full w-full",
}: RiverMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const checkpointMarkersRef = useRef<Marker[]>([]);
  const checkpointEntriesRef = useRef<CheckpointMarkerEntry[]>([]);
  const hazardMarkersRef = useRef<Marker[]>([]);
  const hazardEntriesRef = useRef<HazardMarkerEntry[]>([]);
  const gpsMarkerRef = useRef<Marker | null>(null);
  const popupRef = useRef<Popup | null>(null);
  const popupKindRef = useRef<"hazard" | "report" | null>(null);
  const basemapFallbackRef = useRef(false);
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
  const [initialMapLoading, setInitialMapLoading] = useState(true);
  const [tilesLoading, setTilesLoading] = useState(false);
  const [zoomShowsHazards, setZoomShowsHazards] = useState(
    initialZoom >= 14.0
  );
  const [focusedHazardId, setFocusedHazardId] = useState<string | null>(null);

  const setActiveHazardId = useCallback((activeId: string | null) => {
    for (const entry of hazardEntriesRef.current) {
      entry.el.setAttribute(
        "data-active",
        String(Boolean(activeId) && entry.id === activeId)
      );
    }
  }, []);

  const closeActivePopup = useCallback(() => {
    const prev = popupRef.current;
    popupRef.current = null;
    popupKindRef.current = null;
    prev?.remove();
    setActiveHazardId(null);
  }, [setActiveHazardId]);

  const openHazardPopup = useCallback(
    (map: MapLibreMap, hz: Hazard) => {
      closeActivePopup();
      setActiveHazardId(hz.id);
      const popup = new Popup({
        offset: 16,
        closeButton: true,
        maxWidth: "270px",
      })
        .setLngLat([hz.lon, hz.lat])
        .setHTML(buildHazardPopupHtml(hz))
        .addTo(map);
      popupRef.current = popup;
      popupKindRef.current = "hazard";
      popup.on("close", () => {
        if (popupRef.current === popup) {
          popupRef.current = null;
          popupKindRef.current = null;
          setActiveHazardId(null);
          setFocusedHazardId(null);
        }
      });
    },
    [closeActivePopup, setActiveHazardId]
  );

  const openReportPopup = useCallback(
    (map: MapLibreMap, cp: Checkpoint, warningReports: Report[]) => {
      if (warningReports.length === 0) return;
      closeActivePopup();
      const alertLevel = effectiveSpotAlertLevel(cp, warningReports);
      const popup = new Popup({
        offset: 20,
        closeButton: true,
        maxWidth: "275px",
      })
        .setLngLat([cp.lon, cp.lat])
        .setHTML(buildTemporalReportPopupHtml(cp, warningReports, alertLevel))
        .addTo(map);
      popupRef.current = popup;
      popupKindRef.current = "report";
      popup.on("close", () => {
        if (popupRef.current === popup) {
          popupRef.current = null;
          popupKindRef.current = null;
        }
      });
    },
    [closeActivePopup]
  );

  // Single partitioned GeoJSON so base river + Waze local temporal alerts share exact vertices & simplification
  const riverGeoJson = useMemo(() => {
    const coords = river.geometry?.coordinates ?? [];
    if (coords.length < 2) {
      return { type: "FeatureCollection" as const, features: [] };
    }

    const basinPhase =
      river.basin_phase ??
      (river.alert_phase === "preventivo"
        ? "preventivo"
        : river.risk_level === "precaucion" || river.risk_level === "peligro"
        ? "activo"
        : "none");

    let baseColor = WAZE_RISK_HEX.bajo;
    let basePriority = 0;
    let isBasePreventive = false;
    if (river.risk_level === "peligro") {
      baseColor = WAZE_RISK_HEX.peligro;
      basePriority = 2;
    } else if (river.risk_level === "sin_datos") {
      baseColor = WAZE_RISK_HEX.sin_datos;
      basePriority = 0;
    } else if (basinPhase === "activo") {
      baseColor = WAZE_RISK_HEX.precaucion;
      basePriority = 1;
    } else if (basinPhase === "preventivo") {
      baseColor = "#C47F17";
      basePriority = 0;
      isBasePreventive = true;
    }

    const overlays: RiverSegmentOverlay[] = [];
    for (const cp of river.checkpoints ?? []) {
      const warningReps = (cp.active_reports ?? []).filter(
        (r) => isReportActive(r) && isWarningReportType(r.report_type)
      );
      const level = effectiveSpotAlertLevel(cp, warningReps);
      if (level === "none") continue;

      const isDanger = level === "peligro";
      overlays.push({
        lat: cp.lat,
        lon: cp.lon,
        halfRadiusKm: 0.6,
        color: isDanger ? "#EF4444" : "#F59E0B",
        priority: isDanger ? 2 : 1,
      });
    }

    const segments = buildColoredRiverSegments(
      coords,
      baseColor,
      basePriority,
      overlays
    );

    return {
      type: "FeatureCollection" as const,
      features: segments.map((seg) => ({
        type: "Feature" as const,
        properties: {
          slug: river.slug,
          color: seg.color,
          priority: seg.priority,
          dashed: isBasePreventive && seg.priority === 0,
        },
        geometry: {
          type: "LineString" as const,
          coordinates: seg.coordinates,
        },
      })),
    };
  }, [
    river.geometry,
    river.slug,
    river.risk_level,
    river.alert_phase,
    river.basin_phase,
    river.checkpoints,
  ]);

  const warningAlertStats = useMemo(() => {
    let hasActive = false;
    let hasDanger = false;
    for (const cp of river.checkpoints ?? []) {
      const warningReps = (cp.active_reports ?? []).filter(
        (r) => isReportActive(r) && isWarningReportType(r.report_type)
      );
      const level = effectiveSpotAlertLevel(cp, warningReps);
      if (level !== "none") {
        hasActive = true;
        if (level === "peligro") hasDanger = true;
      }
    }
    return { hasActive, hasDanger };
  }, [river.checkpoints]);

  // Initialize MapLibre once per mount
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
      maxZoom: 17.5,
      maxBounds: cfg.maxBounds,
      fadeDuration: 180,
      maxTileCacheSize: 250,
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

    const initialSafetyTimer = window.setTimeout(() => {
      if (!destroyed) setInitialMapLoading(false);
    }, 2500);

    let tilesSafetyTimer: number | null = null;

    map.on("error", (ev) => {
      if (destroyed) return;
      const sourceId =
        "sourceId" in ev ? (ev as { sourceId?: string }).sourceId : undefined;
      if (
        !basemapFallbackRef.current &&
        sourceId === "esri-street" &&
        map.getLayer("osm-fallback-layer")
      ) {
        basemapFallbackRef.current = true;
        if (
          map.getLayoutProperty("esri-street-layer", "visibility") ===
          "visible"
        ) {
          map.setLayoutProperty("esri-street-layer", "visibility", "none");
          map.setLayoutProperty("osm-fallback-layer", "visibility", "visible");
        }
      }
    });

    map.on("sourcedataloading", (ev) => {
      if (destroyed || ev.dataType !== "source") return;
      setTilesLoading(true);
      if (tilesSafetyTimer !== null) {
        window.clearTimeout(tilesSafetyTimer);
      }
      tilesSafetyTimer = window.setTimeout(() => {
        if (!destroyed) setTilesLoading(false);
      }, 3500);
    });

    map.on("idle", () => {
      if (destroyed) return;
      setInitialMapLoading(false);
      setTilesLoading(false);
      if (tilesSafetyTimer !== null) {
        window.clearTimeout(tilesSafetyTimer);
        tilesSafetyTimer = null;
      }
    });

    map.on("zoomend", () => {
      if (destroyed) return;
      setZoomShowsHazards(map.getZoom() >= 14.0);
    });

    map.on("load", () => {
      if (destroyed) return;
      setInitialMapLoading(false);
      setTilesLoading(false);
    });

    map.once("style.load", () => {
      if (destroyed) return;

      map.addSource("river-source", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
        tolerance: 0.1,
      });

      // Layer 1: soft outer halo (butt caps prevent double-alpha blobs at junctions)
      map.addLayer({
        id: "river-halo",
        type: "line",
        source: "river-source",
        layout: {
          "line-cap": "butt",
          "line-join": "round",
          "line-sort-key": ["get", "priority"],
        },
        paint: {
          "line-color": ["get", "color"],
          "line-opacity": [
            "case",
            ["boolean", ["get", "dashed"], false],
            0.12,
            0.22,
          ],
          "line-width": ["interpolate", ["linear"], ["zoom"], 11, 16, 14, 24, 16, 34],
        },
      });

      // Layer 2: crisp white casing
      map.addLayer({
        id: "river-casing",
        type: "line",
        source: "river-source",
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": "#FFFFFF",
          "line-opacity": 0.95,
          "line-width": ["interpolate", ["linear"], ["zoom"], 11, 9, 14, 13, 16, 17],
        },
      });

      // Layer 3a: dashed stroke for preventive/forecast watch (MapLibre line-dasharray is not data-driven)
      map.addLayer({
        id: "river-line-preventive",
        type: "line",
        source: "river-source",
        filter: ["boolean", ["get", "dashed"], false],
        layout: {
          "line-cap": "butt",
          "line-join": "round",
        },
        paint: {
          "line-color": ["get", "color"],
          "line-dasharray": [2.2, 1.6],
          "line-width": ["interpolate", ["linear"], ["zoom"], 11, 5.5, 14, 8.5, 16, 11.5],
        },
      });

      // Layer 3b: vivid Waze-style solid river stroke (higher-severity caps win at junctions)
      map.addLayer({
        id: "river-line",
        type: "line",
        source: "river-source",
        filter: ["!", ["boolean", ["get", "dashed"], false]],
        layout: {
          "line-cap": "round",
          "line-join": "round",
          "line-sort-key": ["get", "priority"],
        },
        paint: {
          "line-color": ["get", "color"],
          "line-width": ["interpolate", ["linear"], ["zoom"], 11, 5.5, 14, 8.5, 16, 11.5],
        },
      });

      mapRef.current = map;
      setMapReady(true);
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && popupRef.current) {
        closeActivePopup();
        setFocusedHazardId(null);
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
      window.clearTimeout(initialSafetyTimer);
      if (tilesSafetyTimer !== null) {
        window.clearTimeout(tilesSafetyTimer);
      }
      window.removeEventListener("keydown", handleKeyDown);
      resizeObserver.disconnect();
      checkpointMarkersRef.current.forEach((m) => m.remove());
      checkpointMarkersRef.current = [];
      checkpointEntriesRef.current = [];
      hazardMarkersRef.current.forEach((m) => m.remove());
      hazardMarkersRef.current = [];
      hazardEntriesRef.current = [];
      gpsMarkerRef.current?.remove();
      gpsMarkerRef.current = null;
      popupRef.current?.remove();
      popupRef.current = null;
      popupKindRef.current = null;
      mapRef.current = null;
      setMapReady(false);
      map.remove();
    };
  }, [closeActivePopup]);

  // Update GeoJSON data for partitioned river & local alerts
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const riverSrc = map.getSource("river-source") as GeoJSONSource | undefined;
    if (riverSrc) riverSrc.setData(riverGeoJson);
  }, [riverGeoJson, mapReady]);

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
    const primaryLayerId = basemapFallbackRef.current
      ? "osm-fallback-layer"
      : "esri-street-layer";
    const otherLayerId = basemapFallbackRef.current
      ? "esri-street-layer"
      : "osm-fallback-layer";
    if (map.getLayer(primaryLayerId)) {
      map.setLayoutProperty(
        primaryLayerId,
        "visibility",
        basemap === "topo" ? "visible" : "none"
      );
    }
    if (map.getLayer(otherLayerId)) {
      map.setLayoutProperty(otherLayerId, "visibility", "none");
    }
  }, [basemap, mapReady]);

  // Ordered checkpoints matching BasinProfileChart 1:1
  const orderedCheckpoints = useMemo(
    () =>
      [...(river.checkpoints ?? [])].sort(
        (a, b) => (a.km_downstream ?? 0) - (b.km_downstream ?? 0)
      ),
    [river.checkpoints]
  );

  // Create numbered checkpoint markers ONLY when orderedCheckpoints changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    checkpointMarkersRef.current.forEach((m) => m.remove());
    checkpointMarkersRef.current = [];
    checkpointEntriesRef.current = [];

    orderedCheckpoints.forEach((cp, index) => {
      const orderNum = index + 1;
      const isSelected = selectedCheckpointIdRef.current === cp.id;
      const reps = (cp.active_reports ?? []).filter((r) => isReportActive(r));
      const warningReps = reps.filter((r) =>
        isWarningReportType(r.report_type)
      );
      const alertLevel = effectiveSpotAlertLevel(cp, warningReps);

      const wrapper = document.createElement("button");
      wrapper.type = "button";
      wrapper.setAttribute(
        "aria-label",
        `${orderNum}. Balneario ${cp.name}, km ${fmtNum(cp.km_downstream)}`
      );
      wrapper.setAttribute("aria-pressed", String(isSelected));
      wrapper.setAttribute("data-selected", String(isSelected));
      wrapper.className = CP_WRAPPER_CLASS;

      const pill = document.createElement("span");
      pill.className = CP_PILL_CLASS;

      const badge = document.createElement("span");
      badge.className = CP_BADGE_CLASS;
      badge.textContent = String(orderNum);

      const nameSpan = document.createElement("span");
      nameSpan.className = "max-w-[135px] truncate";
      nameSpan.textContent = cp.name;

      pill.append(badge, nameSpan);

      if (alertLevel !== "none") {
        const alertBadge = document.createElement("span");
        alertBadge.className = `inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold leading-none text-white shrink-0 ${
          alertLevel === "peligro" ? "bg-[#EF4444]" : "bg-[#F59E0B]"
        }`;
        alertBadge.textContent = "!";
        alertBadge.title =
          alertLevel === "peligro"
            ? "Aviso temporal confirmado"
            : "Aviso temporal en precaución";
        pill.append(alertBadge);
      } else if (
        reps.length > 0 &&
        (river.risk_level === "bajo" ||
          (river.risk_level === "precaucion" &&
            river.alert_phase === "preventivo"))
      ) {
        const calmDot = document.createElement("span");
        calmDot.className = "h-2 w-2 rounded-full bg-[#255C42] shrink-0";
        calmDot.title = "Reporte reciente tranquilo";
        pill.append(calmDot);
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
    });
  }, [mapReady, orderedCheckpoints, river.risk_level, river.alert_phase]);

  // Update selected checkpoint marker data-selected attribute in-place to preserve keyboard focus
  useEffect(() => {
    if (!mapReady) return;
    for (const entry of checkpointEntriesRef.current) {
      const isSelected = entry.id === selectedCheckpointId;
      entry.el.setAttribute("aria-pressed", String(isSelected));
      entry.el.setAttribute("data-selected", String(isSelected));
    }
  }, [mapReady, selectedCheckpointId]);

  // Render permanent caution markers when showHazards, zoom >= 14.0, or focusedHazardId is active
  const displayHazardPins =
    showHazards || zoomShowsHazards || Boolean(focusedHazardId);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    hazardMarkersRef.current.forEach((m) => m.remove());
    hazardMarkersRef.current = [];
    hazardEntriesRef.current = [];
    if (!displayHazardPins) {
      if (popupKindRef.current === "hazard") {
        closeActivePopup();
      }
      return;
    }

    for (const hz of river.hazards ?? []) {
      const typeLabel = FRIENDLY_HAZARD_LABELS[hz.type] ?? "Punto de cuidado";
      const wrapper = document.createElement("button");
      wrapper.type = "button";
      if (hz.id) {
        wrapper.setAttribute("data-hazard-id", hz.id);
      }
      wrapper.setAttribute(
        "data-active",
        String(Boolean(hz.id) && focusedHazardId === hz.id)
      );
      wrapper.setAttribute(
        "aria-label",
        `Cuidado fijo en el río: ${hz.label} (${typeLabel})`
      );
      wrapper.className = HAZARD_WRAPPER_CLASS;

      const badge = document.createElement("span");
      badge.className = HAZARD_BADGE_CLASS;
      badge.innerHTML = HAZARD_TRIANGLE_SVG;
      wrapper.append(badge);

      wrapper.addEventListener("click", (e) => {
        e.stopPropagation();
        openHazardPopup(map, hz);
        map.easeTo({
          center: [hz.lon, hz.lat],
          padding: getDetailFlyPadding(),
          duration: prefersReducedMotion() ? 0 : 350,
        });
      });

      const marker = new Marker({ element: wrapper, anchor: "center" })
        .setLngLat([hz.lon, hz.lat])
        .addTo(map);
      hazardMarkersRef.current.push(marker);
      hazardEntriesRef.current.push({ id: hz.id, el: wrapper });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  // Fly to selected checkpoint at zoom 15.2 with padding so card doesn't cover the pin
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

    closeActivePopup();
    const clearFocusTimer = window.setTimeout(
      () => setFocusedHazardId(null),
      0
    );

    const warningReps = (cp.active_reports ?? []).filter(
      (r) => isReportActive(r) && isWarningReportType(r.report_type)
    );
    const targetZoom = 15.2;
    const currentCenter = map.getCenter();
    const alreadyAtTarget =
      Math.abs(currentCenter.lng - cp.lon) < 0.00015 &&
      Math.abs(currentCenter.lat - cp.lat) < 0.00015 &&
      Math.abs(map.getZoom() - targetZoom) < 0.15;

    let cancelled = false;
    if (alreadyAtTarget) {
      if (warningReps.length > 0) {
        openReportPopup(map, cp, warningReps);
      }
    } else {
      map.flyTo({
        center: [cp.lon, cp.lat],
        zoom: targetZoom,
        padding: getDetailFlyPadding(),
        duration: prefersReducedMotion() ? 0 : 650,
        essential: true,
      });

      if (warningReps.length > 0) {
        map.once("moveend", () => {
          if (!cancelled) {
            openReportPopup(map, cp, warningReps);
          }
        });
      }
    }

    return () => {
      cancelled = true;
      window.clearTimeout(clearFocusTimer);
    };
  }, [
    mapReady,
    river.checkpoints,
    selectedCheckpointId,
    zoomTrigger,
    closeActivePopup,
    openReportPopup,
  ]);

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

    const targetZoom = focusPoint.zoom ?? 15.4;
    const currentCenter = map.getCenter();
    const alreadyAtTarget =
      Math.abs(currentCenter.lng - focusPoint.lon) < 0.00015 &&
      Math.abs(currentCenter.lat - focusPoint.lat) < 0.00015 &&
      Math.abs(map.getZoom() - targetZoom) < 0.15;

    let cancelled = false;
    if (alreadyAtTarget) {
      if (targetHz) {
        openHazardPopup(map, targetHz);
      }
      return;
    }

    map.flyTo({
      center: [focusPoint.lon, focusPoint.lat],
      zoom: targetZoom,
      padding: getDetailFlyPadding(),
      duration: prefersReducedMotion() ? 0 : 650,
      essential: true,
    });

    if (targetHz) {
      map.once("moveend", () => {
        if (cancelled) return;
        openHazardPopup(map, targetHz);
      });
    }

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

      {/* Initial map loading overlay */}
      {initialMapLoading && (
        <div
          aria-live="polite"
          className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-[#F6F2EA]/90 transition-opacity duration-200"
        >
          <div className="inline-flex items-center gap-2.5 rounded-full border border-[#DED7C9] bg-[#FAF7F1] px-4 py-2 text-xs font-semibold text-[#1F1C1A] shadow-[0_6px_20px_rgba(31,28,26,0.1)]">
            <Loader2
              className="h-4 w-4 animate-spin motion-reduce:animate-none text-[#255C42]"
              aria-hidden="true"
            />
            <span>Cargando mapa del río…</span>
          </div>
        </div>
      )}

      {/* Non-blocking tile loading pill during zoom/pan (hidden when feedbackNotice is shown) */}
      {!initialMapLoading && tilesLoading && !hasFeedbackNotice && (
        <div
          aria-live="polite"
          className="pointer-events-none fixed top-[92px] left-2.5 z-10 inline-flex items-center gap-1.5 rounded-full border border-[#DED7C9] bg-[#FAF7F1]/95 px-3 py-1 text-[11px] font-medium text-[#1F1C1A] shadow-[0_2px_8px_rgba(31,28,26,0.08)] lg:top-4 lg:left-1/2 lg:-translate-x-1/2"
        >
          <Loader2
            className="h-3 w-3 animate-spin motion-reduce:animate-none text-[#255C42]"
            aria-hidden="true"
          />
          <span>Cargando mapa…</span>
        </div>
      )}

      {/* Clean 1-line Waze-style river color legend */}
      <div
        aria-label="Referencias de color del río"
        className="pointer-events-none fixed top-[54px] left-2.5 z-10 inline-flex items-center gap-2 rounded-full border border-[#DED7C9] bg-[#FAF7F1]/95 px-2.5 py-1 text-[10.5px] font-medium text-[#1F1C1A] shadow-[0_2px_10px_rgba(31,28,26,0.08)] sm:gap-2.5 sm:px-3 sm:text-[11px] lg:top-auto lg:left-auto lg:right-3 lg:bottom-9"
      >
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          <span
            className="h-2 w-2 rounded-full bg-[#5B7065]"
            aria-hidden="true"
          />
          Sin alertas
        </span>
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          <span
            className="w-3 border-t-2 border-dashed border-[#C47F17]"
            aria-hidden="true"
          />
          Preventivo
        </span>
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          <span
            className="h-2 w-2 rounded-full bg-[#F59E0B]"
            aria-hidden="true"
          />
          Precaución
        </span>
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          <span
            className="h-2 w-2 rounded-full bg-[#EF4444]"
            aria-hidden="true"
          />
          Crecida
        </span>
        <span
          className="hidden h-3 w-px bg-[#DED7C9] sm:inline-block"
          aria-hidden="true"
        />
        <span className="hidden items-center gap-1 text-[#8A6220] sm:inline-flex">
          <span
            className="inline-flex h-3.5 w-3.5 items-center justify-center rounded border border-[#8A6220] bg-[#FAF7F1]"
            aria-hidden="true"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="9"
              height="9"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
              <path d="M12 9v4" />
              <path d="M12 17h.01" />
            </svg>
          </span>
          Cuidado fijo
        </span>
        {warningAlertStats.hasActive && (
          <span
            className={`hidden items-center gap-1 sm:inline-flex ${
              warningAlertStats.hasDanger ? "text-[#B33A22]" : "text-[#9A5B0A]"
            }`}
          >
            <span
              className={`inline-flex h-3.5 w-3.5 items-center justify-center rounded-full text-[9px] font-bold leading-none text-white ${
                warningAlertStats.hasDanger ? "bg-[#EF4444]" : "bg-[#F59E0B]"
              }`}
              aria-hidden="true"
            >
              !
            </span>
            Aviso temporal
          </span>
        )}
      </div>
    </div>
  );
}
