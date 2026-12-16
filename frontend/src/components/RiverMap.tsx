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
  HAZARD_TYPE_META,
  RISK_META,
  type RiverDetail,
} from "@/lib/api";
import type { GeoCoords } from "@/lib/geo";

export type BasemapKind = "topo" | "satellite";

interface RiverMapProps {
  river: RiverDetail;
  basemap: BasemapKind;
  initialCenter: [number, number];
  initialZoom: number;
  minZoom?: number;
  maxBounds: [[number, number], [number, number]];
  userCoords?: GeoCoords | null;
  selectedCheckpointId: string | null;
  onSelectCheckpoint: (id: string) => void;
  showHazards?: boolean;
  recenterTrigger?: number;
  zoomTrigger?: number;
  className?: string;
}

interface CheckpointMarkerEntry {
  id: string;
  el: HTMLButtonElement;
}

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
  minZoom = 11.5,
  maxBounds,
  userCoords = null,
  selectedCheckpointId,
  onSelectCheckpoint,
  showHazards = false,
  recenterTrigger = 0,
  zoomTrigger = 0,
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
  const lastZoomTriggerRef = useRef(zoomTrigger);

  const latestConfigRef = useRef({
    basemap,
    initialCenter,
    initialZoom,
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
      minZoom,
      maxBounds,
      userCoords,
    };
  });

  const [mapReady, setMapReady] = useState(false);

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
                  color: RISK_META[river.risk_level]?.hex ?? "#255C42",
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
      maxBounds: cfg.maxBounds,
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

    map.on("load", () => {
      if (destroyed) return;
      map.addSource("river-source", {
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
          "line-width": 8,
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
          "line-width": 4.5,
        },
      });

      mapRef.current = map;
      setMapReady(true);
    });

    const resizeObserver = new ResizeObserver(() => {
      if (!destroyed) {
        map.resize();
      }
    });
    resizeObserver.observe(container);

    return () => {
      destroyed = true;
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

  // Update GeoJSON data
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const source = map.getSource("river-source") as GeoJSONSource | undefined;
    if (source) {
      source.setData(riverGeoJson);
    }
  }, [riverGeoJson, mapReady]);

  // Update maxBounds & camera if river.slug changes on a mounted map
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (lastRiverSlugRef.current === river.slug) return;
    lastRiverSlugRef.current = river.slug;
    const cfg = latestConfigRef.current;
    map.setMinZoom(cfg.minZoom);
    map.setMaxBounds(cfg.maxBounds);
    map.jumpTo({
      center: cfg.initialCenter,
      zoom: cfg.initialZoom,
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
        repDot.className = "h-1.5 w-1.5 rounded-full bg-[#9A5B0A] shrink-0";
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

  // Render optional hazard markers only when showHazards is active
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    hazardMarkersRef.current.forEach((m) => m.remove());
    hazardMarkersRef.current = [];
    popupRef.current?.remove();
    popupRef.current = null;

    if (!showHazards || !river.hazards?.length) return;

    for (const hz of river.hazards) {
      const meta = HAZARD_TYPE_META[hz.type] ?? {
        label: hz.type,
        colorClass: "bg-[#ECE6DA] text-[#1F1C1A] border-[#DED7C9]",
      };
      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute(
        "aria-label",
        `Peligro del cauce: ${hz.label} (${meta.label}) en km ${fmtNum(
          hz.km_downstream
        )}`
      );
      btn.className =
        "flex h-6 w-6 items-center justify-center rounded-full border-2 border-[#FAF7F1] bg-[#B33A22] text-[11px] font-bold text-[#FAF7F1] shadow cursor-pointer hover:scale-110 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#255C42] focus-visible:ring-offset-2";
      btn.textContent = "!";

      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        popupRef.current?.remove();
        const severityLabel = hz.severity ? ` · ${escapeHtml(hz.severity)}` : "";
        const popup = new Popup({ offset: 12, closeButton: true })
          .setLngLat([hz.lon, hz.lat])
          .setHTML(
            `<div class="max-w-[220px] text-xs leading-snug">
              <div class="font-semibold text-[#B33A22]">${escapeHtml(meta.label)}</div>
              <div class="font-semibold text-[#1F1C1A] mt-0.5">${escapeHtml(hz.label)}</div>
              <div class="font-mono text-[11px] text-[#5C554E] mt-0.5">km ${fmtNum(
                hz.km_downstream
              )}${severityLabel}</div>
              ${
                hz.description
                  ? `<p class="mt-1 text-[11px] text-[#5C554E]">${escapeHtml(
                      hz.description
                    )}</p>`
                  : ""
              }
            </div>`
          )
          .addTo(map);
        popupRef.current = popup;
      });

      const marker = new Marker({ element: btn, anchor: "center" })
        .setLngLat([hz.lon, hz.lat])
        .addTo(map);
      hazardMarkersRef.current.push(marker);
    }
  }, [mapReady, river.hazards, showHazards]);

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

  // Fly to selected checkpoint with padding so bottom card doesn't cover the pin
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
      zoom: Math.max(map.getZoom(), 13.4),
      padding: getDetailFlyPadding(),
      duration: prefersReducedMotion() ? 0 : 650,
      essential: true,
    });
  }, [mapReady, river.checkpoints, selectedCheckpointId, zoomTrigger]);

  // Recenter ONLY when recenterTrigger increments (never when corridor refs change)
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

    map.flyTo({
      center: gpsInCorridor
        ? [cfg.userCoords!.lon, cfg.userCoords!.lat]
        : cfg.initialCenter,
      zoom: gpsInCorridor ? 13.2 : cfg.initialZoom,
      padding: getDetailFlyPadding(),
      duration: prefersReducedMotion() ? 0 : 650,
      essential: true,
    });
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
    </div>
  );
}
