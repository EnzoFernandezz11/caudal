"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import {
  Activity,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Clock,
  CloudRain,
  LocateFixed,
  Plus,
  RefreshCw,
  Sun,
  X,
} from "lucide-react";
import BasinProfileChart from "@/components/BasinProfileChart";
import ReportItem from "@/components/ReportItem";
import ReportModal from "@/components/ReportModal";
import RiverMap, { type BasemapKind } from "@/components/RiverMap";
import RiverRouteTimeline from "@/components/RiverRouteTimeline";
import {
  ApiError,
  buildHumanSummary,
  confirmReport,
  fmtNum,
  formatCellSignal,
  formatClockTime,
  formatFloodEtaWindow,
  formatRelativeTime,
  getRiverDetail,
  normalizeText,
  parseHourlyTimestampMs,
  RISK_META,
  SAFETY_NOTICE,
  weatherCodeToLabel,
  type Report,
  type RiverDetail,
} from "@/lib/api";
import {
  computeLocalCorridor,
  distanceToRiverKm,
  haversineKm,
  loadUserCoords,
  NEARBY_THRESHOLD_KM,
  saveUserCoords,
  type GeoCoords,
} from "@/lib/geo";

const DETAIL_ERROR_MSG =
  "No pudimos cargar los datos de este río. Verificá tu conexión o volvé a elegir río.";

function sourcePillClass(status: string): string {
  if (status === "live") {
    return "border-[#BFD4C7] bg-[#E6F0EA] text-[#255C42]";
  }
  if (status === "stale") {
    return "border-[#E6CE9E] bg-[#FBF2E1] text-[#9A5B0A]";
  }
  return "border-[#E9C0B7] bg-[#FCECE8] text-[#B33A22]";
}

function sourceStatusText(status: string): string {
  if (status === "live") return "En línea";
  if (status === "stale") return "Demorado";
  return "No disponible";
}

function DetailLoadingView() {
  return (
    <main
      id="main-content"
      className="flex min-h-dvh flex-col items-center justify-center bg-[#F6F2EA] px-6 text-center"
    >
      <h1 className="font-display text-5xl uppercase tracking-tight text-[#1F1C1A]">
        CARGANDO TRAMO
      </h1>
      <p className="mt-3 font-editorial italic text-2xl text-[#5C554E]">
        preparando el mapa cercano del río…
      </p>
    </main>
  );
}

function RiverDetailContent() {
  const params = useParams<{ slug: string }>();
  const searchParams = useSearchParams();
  const slug = typeof params?.slug === "string" ? params.slug : "";
  const [initialSpotParam] = useState<string | null>(() =>
    searchParams.get("spot")
  );

  const [river, setRiver] = useState<RiverDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [userCoords, setUserCoords] = useState<GeoCoords | null>(null);
  const [basemap, setBasemap] = useState<BasemapKind>("topo");
  const [selectedCheckpointId, setSelectedCheckpointId] = useState<
    string | null
  >(null);
  const [zoomTrigger, setZoomTrigger] = useState(0);
  const [recenterTrigger, setRecenterTrigger] = useState(0);

  const [techOpen, setTechOpen] = useState(false);
  const [showBreakdown, setShowBreakdown] = useState(false);
  const techDrawerRef = useRef<HTMLElement | null>(null);
  const techPrevFocusRef = useRef<HTMLElement | null>(null);

  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [reportModalCheckpointId, setReportModalCheckpointId] = useState<
    string | null
  >(null);

  const [confirmingReportId, setConfirmingReportId] = useState<number | null>(
    null
  );
  // shortcut: confirmedReportIds kept in memory only (resets on reload); persist in localStorage if needed
  const [confirmedReportIds, setConfirmedReportIds] = useState<Set<number>>(
    () => new Set()
  );
  const [fetchedAtMs, setFetchedAtMs] = useState<number>(0);
  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null);

  const applyRiverDetail = (data: RiverDetail, preserveSelected = false) => {
    setRiver(data);
    setFetchedAtMs(Date.now());
    setError(null);

    const cachedCoords = loadUserCoords();
    if (cachedCoords) setUserCoords(cachedCoords);

    if (preserveSelected) {
      setSelectedCheckpointId((prev) =>
        prev && data.checkpoints.some((c) => c.id === prev)
          ? prev
          : data.checkpoints[0]?.id ?? null
      );
      return;
    }

    const matchedSpot = initialSpotParam
      ? data.checkpoints.find(
          (cp) =>
            cp.id === initialSpotParam ||
            normalizeText(cp.name) === normalizeText(initialSpotParam)
        )
      : null;

    const corridor = computeLocalCorridor(
      data,
      cachedCoords,
      matchedSpot?.id ?? null
    );
    setSelectedCheckpointId(corridor.focusCheckpointId);
  };

  useEffect(() => {
    if (!slug) return;
    let cancelled = false;
    getRiverDetail(slug)
      .then((data) => {
        if (!cancelled) applyRiverDetail(data, false);
      })
      .catch(() => {
        if (!cancelled) setError(DETAIL_ERROR_MSG);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  // Focus trap, initial focus, Escape close, and focus restoration for "Datos técnicos" drawer
  useEffect(() => {
    if (!techOpen) return;
    techPrevFocusRef.current = document.activeElement as HTMLElement | null;

    const drawerEl = techDrawerRef.current;
    const getFocusables = () => {
      if (!drawerEl) return [];
      return Array.from(
        drawerEl.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], select:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
    };

    const firstFocusable = getFocusables()[0];
    firstFocusable?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setTechOpen(false);
        return;
      }
      if (e.key !== "Tab") return;

      const focusables = getFocusables();
      if (focusables.length === 0) return;

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      techPrevFocusRef.current?.focus();
    };
  }, [techOpen]);

  const corridor = useMemo(() => {
    if (!river) return null;
    const matchedSpot = initialSpotParam
      ? river.checkpoints.find(
          (cp) =>
            cp.id === initialSpotParam ||
            normalizeText(cp.name) === normalizeText(initialSpotParam)
        )
      : null;
    return computeLocalCorridor(river, userCoords, matchedSpot?.id ?? null);
  }, [river, userCoords, initialSpotParam]);

  const handleRefresh = async (isRetry = false) => {
    if (!slug) return;
    if (isRetry) {
      setLoading(true);
      setError(null);
    } else {
      setRefreshing(true);
    }
    try {
      const data = await getRiverDetail(slug);
      applyRiverDetail(data, !isRetry);
    } catch {
      if (isRetry || !river) {
        setError(DETAIL_ERROR_MSG);
      } else {
        setFeedbackNotice(
          "No pudimos actualizar las lecturas ahora. Mostramos los últimos datos."
        );
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const handleSelectCheckpoint = (id: string) => {
    setSelectedCheckpointId(id);
    setZoomTrigger((n) => n + 1);
    const cp = river?.checkpoints.find((c) => c.id === id);
    if (cp) {
      const nextParams = new URLSearchParams(window.location.search);
      nextParams.set("spot", cp.name);
      window.history.replaceState(null, "", `?${nextParams.toString()}`);
    }
  };

  const handleRecenterGps = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setFeedbackNotice("Tu navegador no permite usar ubicación.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords: GeoCoords = {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
        };
        saveUserCoords(coords);
        setUserCoords(coords);

        if (river) {
          const distKm = distanceToRiverKm(river, coords);
          if (distKm > NEARBY_THRESHOLD_KM) {
            setFeedbackNotice(
              `Estás a ${Math.round(distKm)} km de este río; mantenemos el mapa en el tramo.`
            );
          } else {
            const nextCorridor = computeLocalCorridor(river, coords, null);
            if (nextCorridor.focusCheckpointId) {
              setSelectedCheckpointId(nextCorridor.focusCheckpointId);
            }
          }
        }
        setRecenterTrigger((n) => n + 1);
      },
      () => {
        setFeedbackNotice("No pudimos acceder a tu ubicación.");
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
    );
  };

  const handleOpenReport = (checkpointId?: string | null) => {
    setReportModalCheckpointId(
      checkpointId ?? selectedCheckpointId ?? river?.checkpoints[0]?.id ?? null
    );
    setReportModalOpen(true);
  };

  const handleReportCreated = (created: Report) => {
    setRiver((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        active_reports_count: prev.active_reports_count + 1,
        active_reports: [created, ...prev.active_reports],
        checkpoints: prev.checkpoints.map((cp) =>
          cp.id === created.checkpoint_id
            ? { ...cp, active_reports: [created, ...(cp.active_reports ?? [])] }
            : cp
        ),
      };
    });
    setFeedbackNotice(
      "Aviso publicado. Gracias por avisar a quienes van al río."
    );
    void handleRefresh(false);
  };

  const handleConfirmReport = async (reportId: number) => {
    if (confirmingReportId !== null || confirmedReportIds.has(reportId)) return;
    setConfirmingReportId(reportId);
    try {
      const updated = await confirmReport(reportId);
      setConfirmedReportIds((prev) => new Set(prev).add(reportId));
      setRiver((prev) => {
        if (!prev) return prev;
        const patchList = (list: Report[]) =>
          list.map((r) => (r.id === reportId ? updated : r));
        return {
          ...prev,
          active_reports: patchList(prev.active_reports),
          checkpoints: prev.checkpoints.map((cp) => ({
            ...cp,
            active_reports: patchList(cp.active_reports ?? []),
          })),
        };
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setConfirmedReportIds((prev) => new Set(prev).add(reportId));
        setFeedbackNotice("Ya confirmaste este aviso.");
      } else {
        setFeedbackNotice(
          "No pudimos confirmar el aviso ahora. Probá de nuevo en unos segundos."
        );
      }
    } finally {
      setConfirmingReportId(null);
    }
  };

  const selectedCheckpoint = useMemo(() => {
    if (!river) return null;
    return (
      river.checkpoints.find((cp) => cp.id === selectedCheckpointId) ??
      river.checkpoints[0] ??
      null
    );
  }, [river, selectedCheckpointId]);

  const spotDistanceKm = useMemo(() => {
    if (!selectedCheckpoint || !userCoords) return null;
    const d = haversineKm(userCoords, {
      lat: selectedCheckpoint.lat,
      lon: selectedCheckpoint.lon,
    });
    return d <= 200 ? Math.max(1, Math.round(d)) : null;
  }, [selectedCheckpoint, userCoords]);

  const spotReports = useMemo(() => {
    if (!river) return [];
    const cpReports = selectedCheckpoint?.active_reports ?? [];
    if (cpReports.length > 0) return cpReports.slice(0, 2);
    return (river.active_reports ?? []).slice(0, 2);
  }, [river, selectedCheckpoint]);

  const riskMeta = river
    ? RISK_META[river.risk_level] ?? RISK_META.sin_datos
    : null;

  const hourlyBars = useMemo(() => {
    const raw = (river?.hourly_rain_upper ?? []).slice(-24);
    if (raw.length === 0) return [];
    const refMs = fetchedAtMs;
    const maxMm = Math.max(1, ...raw.map((h) => h.mm));
    return raw.map((slot) => {
      const tMs = parseHourlyTimestampMs(slot.time);
      const isForecast = refMs > 0 && !Number.isNaN(tMs) && tMs > refMs;
      const pct = Math.max(
        slot.mm > 0 ? 14 : 5,
        Math.round((slot.mm / maxMm) * 100)
      );
      return { slot, isForecast, pct };
    });
  }, [river, fetchedAtMs]);

  const maxHourlyMm = useMemo(() => {
    if (hourlyBars.length === 0) return 0;
    return Math.max(...hourlyBars.map((b) => b.slot.mm));
  }, [hourlyBars]);

  const etaWindow = river?.flood_eta?.active
    ? formatFloodEtaWindow(river.flood_eta)
    : null;

  if (loading && !river) {
    return <DetailLoadingView />;
  }

  if (error || !river || !corridor || !riskMeta) {
    return (
      <main
        id="main-content"
        className="flex min-h-dvh flex-col items-center justify-center bg-[#F6F2EA] px-6 text-center"
      >
        <h1 className="font-display text-5xl uppercase tracking-tight text-[#1F1C1A]">
          RÍO NO DISPONIBLE
        </h1>
        <p
          role="alert"
          aria-live="polite"
          className="mt-3 max-w-md font-editorial italic text-2xl text-[#5C554E]"
        >
          {error ?? DETAIL_ERROR_MSG}
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/"
            className="rounded-full border border-[#DED7C9] bg-[#FAF7F1] px-5 py-2.5 text-sm font-semibold text-[#1F1C1A] hover:border-[#1F1C1A]"
          >
            Volver a elegir río
          </Link>
          <button
            type="button"
            onClick={() => void handleRefresh(true)}
            className="rounded-full bg-[#1F1C1A] px-5 py-2.5 text-sm font-semibold text-[#FAF7F1] hover:bg-[#332E2B] cursor-pointer"
          >
            Reintentar
          </button>
        </div>
      </main>
    );
  }

  const spotSubtitleParts: string[] = [];
  if (spotDistanceKm !== null) {
    spotSubtitleParts.push(`A ${spotDistanceKm} km`);
  } else if (selectedCheckpoint?.km_downstream != null) {
    spotSubtitleParts.push(`km ${fmtNum(selectedCheckpoint.km_downstream)}`);
  }
  if (selectedCheckpoint) {
    spotSubtitleParts.push(
      selectedCheckpoint.has_lifeguard ? "Con guardavidas" : "Sin guardavidas"
    );
    spotSubtitleParts.push(
      formatCellSignal(selectedCheckpoint.cell_signal).label
    );
  }

  const spotNote =
    selectedCheckpoint?.safety_note ||
    (selectedCheckpoint?.permanent_hazards?.length
      ? `Atención en este sector: ${selectedCheckpoint.permanent_hazards.join(
          ", "
        )}.`
      : buildHumanSummary(river));

  const headwaterName = river.headwater?.name ?? "Naciente";
  const headwaterElev = river.headwater?.elevation_m ?? 0;
  const balnearioName = river.balneario_ref?.name ?? "Balneario";

  return (
    <main
      id="main-content"
      className="relative h-dvh w-full overflow-hidden bg-[#ECE6DA] text-[#1F1C1A]"
    >
      {/* Full-bleed bounded local map */}
      <RiverMap
        river={river}
        basemap={basemap}
        initialCenter={corridor.center}
        initialZoom={corridor.zoom}
        minZoom={corridor.minZoom}
        maxBounds={corridor.maxBounds}
        userCoords={userCoords}
        selectedCheckpointId={selectedCheckpoint?.id ?? null}
        onSelectCheckpoint={handleSelectCheckpoint}
        showHazards={techOpen}
        recenterTrigger={recenterTrigger}
        zoomTrigger={zoomTrigger}
        className="h-full w-full"
      />

      {/* Top floating controls (wraps cleanly at 360px) */}
      <div className="pointer-events-none fixed inset-x-2.5 top-2.5 z-20 flex flex-wrap items-center justify-between gap-1.5 sm:inset-x-5 sm:top-4 sm:gap-2">
        <Link
          href={`/?rio=${encodeURIComponent(river.slug)}`}
          className="pointer-events-auto inline-flex items-center gap-1 rounded-full border border-[#DED7C9] bg-[#FAF7F1] px-3 py-1.5 text-[11px] font-semibold text-[#1F1C1A] shadow-[0_4px_14px_rgba(31,28,26,0.1)] hover:border-[#1F1C1A] sm:gap-1.5 sm:px-3.5 sm:py-2 sm:text-xs"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Volver</span>
        </Link>

        <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-1.5 sm:gap-2">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-[#DED7C9] bg-[#FAF7F1] px-2.5 py-1.5 text-[11px] font-semibold text-[#1F1C1A] shadow-[0_4px_14px_rgba(31,28,26,0.1)] sm:px-3 sm:py-2 sm:text-xs">
            <span
              className="h-2 w-2 rounded-full shrink-0"
              style={{ backgroundColor: riskMeta.hex }}
              aria-hidden="true"
            />
            <span>{riskMeta.label}</span>
          </div>

          <div
            role="group"
            aria-label="Tipo de mapa"
            className="inline-flex items-center rounded-full border border-[#DED7C9] bg-[#FAF7F1] p-0.5 shadow-[0_4px_14px_rgba(31,28,26,0.1)]"
          >
            <button
              type="button"
              aria-pressed={basemap === "topo"}
              onClick={() => setBasemap("topo")}
              className={`rounded-full px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer sm:px-2.5 sm:py-1.5 sm:text-xs ${
                basemap === "topo"
                  ? "bg-[#1F1C1A] text-[#FAF7F1]"
                  : "text-[#5C554E] hover:text-[#1F1C1A]"
              }`}
            >
              Mapa
            </button>
            <button
              type="button"
              aria-pressed={basemap === "satellite"}
              onClick={() => setBasemap("satellite")}
              className={`rounded-full px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer sm:px-2.5 sm:py-1.5 sm:text-xs ${
                basemap === "satellite"
                  ? "bg-[#1F1C1A] text-[#FAF7F1]"
                  : "text-[#5C554E] hover:text-[#1F1C1A]"
              }`}
            >
              Satélite
            </button>
          </div>

          <button
            type="button"
            onClick={handleRecenterGps}
            aria-label="Centrar en mi ubicación"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[#DED7C9] bg-[#FAF7F1] text-[#1F1C1A] shadow-[0_4px_14px_rgba(31,28,26,0.1)] hover:border-[#1F1C1A] cursor-pointer sm:h-9 sm:w-9"
          >
            <LocateFixed
              className="h-3.5 w-3.5 text-[#1A73E8] sm:h-4 sm:w-4"
              aria-hidden="true"
            />
          </button>
        </div>
      </div>

      {/* Feedback notice pill (clears MapLibre top controls on mobile) */}
      {feedbackNotice && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-24 left-1/2 z-30 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-2 rounded-full border border-[#BFD4C7] bg-[#E6F0EA] px-4 py-2 text-xs font-semibold text-[#255C42] shadow-[0_6px_20px_rgba(31,28,26,0.12)] sm:top-16"
        >
          <span className="min-w-0 truncate">{feedbackNotice}</span>
          <button
            type="button"
            onClick={() => setFeedbackNotice(null)}
            aria-label="Descartar aviso"
            className="shrink-0 rounded-full p-0.5 hover:bg-[#FAF7F1]/70 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Progressive Floating Bottom Sheet */}
      <section
        aria-label="Ficha del balneario"
        className="fixed inset-x-3 bottom-3 z-20 max-h-[54dvh] overflow-y-auto rounded-2xl border border-[#DED7C9] bg-[#FAF7F1] p-4 shadow-[0_14px_36px_rgba(31,28,26,0.16)] sm:inset-x-5 sm:bottom-5 lg:right-auto lg:w-[410px]"
      >
        {river.checkpoints.length > 0 && (
          <div
            role="group"
            aria-label="Elegir balneario"
            className="no-scrollbar -mx-1 mb-3 flex items-center gap-1.5 overflow-x-auto overflow-y-hidden px-1 pb-1"
          >
            {river.checkpoints.map((cp) => {
              const active = selectedCheckpoint?.id === cp.id;
              return (
                <button
                  key={cp.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleSelectCheckpoint(cp.id)}
                  className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? "bg-[#1F1C1A] text-[#FAF7F1]"
                      : "bg-[#ECE6DA] text-[#5C554E] hover:text-[#1F1C1A]"
                  }`}
                >
                  {cp.name}
                </button>
              );
            })}
          </div>
        )}

        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-[#1F1C1A] text-balance">
            {selectedCheckpoint ? selectedCheckpoint.name : river.name}
          </h1>
          <p className="mt-0.5 text-xs text-[#5C554E]">
            {spotSubtitleParts.join(" · ")}
          </p>
        </div>

        <p className="mt-2.5 text-sm leading-snug text-[#1F1C1A]">{spotNote}</p>

        {river.flood_eta?.active && (
          <p
            className={`mt-2.5 border-t border-[#DED7C9] pt-2 text-xs font-medium ${
              river.risk_level === "peligro"
                ? "text-[#B33A22]"
                : "text-[#9A5B0A]"
            }`}
          >
            {river.flood_eta.message}
            {etaWindow ? ` (${etaWindow})` : ""}
          </p>
        )}

        {spotReports.length > 0 && (
          <div className="mt-3 space-y-2.5 border-t border-[#DED7C9] pt-3">
            {spotReports.map((rep) => (
              <ReportItem
                key={rep.id}
                report={rep}
                isConfirmed={confirmedReportIds.has(rep.id)}
                isConfirming={confirmingReportId === rep.id}
                onConfirm={handleConfirmReport}
                compactLabel
              />
            ))}
          </div>
        )}

        <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3 border-t border-[#DED7C9] pt-3">
          <button
            type="button"
            onClick={() => handleOpenReport(selectedCheckpoint?.id)}
            className="inline-flex items-center gap-1.5 rounded-full border border-[#9A5B0A] bg-[#FBF2E1]/60 px-4 py-2 text-xs font-semibold text-[#9A5B0A] transition-colors hover:bg-[#FBF2E1] cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Avisar</span>
          </button>

          <button
            type="button"
            aria-expanded={techOpen}
            onClick={() => setTechOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-semibold text-[#1F1C1A] hover:bg-[#ECE6DA] cursor-pointer"
          >
            <span>Datos técnicos</span>
            {techOpen ? (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </section>

      {/* Collapsed "Datos técnicos" Drawer (only mounted when open) */}
      {techOpen && (
        <div
          className="fixed inset-0 z-40 bg-[#1F1C1A]/40 overscroll-contain"
          onClick={() => setTechOpen(false)}
        >
          <aside
            ref={techDrawerRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="tech-drawer-title"
            onClick={(e) => e.stopPropagation()}
            className="fixed inset-x-0 bottom-0 z-50 max-h-[86dvh] overflow-y-auto rounded-t-3xl border-t border-[#DED7C9] bg-[#FAF7F1] p-5 shadow-[0_-16px_40px_rgba(31,28,26,0.18)] overscroll-contain lg:inset-y-4 lg:right-4 lg:left-auto lg:w-[500px] lg:max-h-none lg:rounded-2xl lg:border"
          >
            <div className="flex items-start justify-between gap-3 border-b border-[#DED7C9] pb-3.5">
              <div>
                <h2
                  id="tech-drawer-title"
                  className="text-base font-semibold text-[#1F1C1A]"
                >
                  Datos técnicos · {river.name}
                </h2>
                <p className="mt-0.5 font-mono text-[11px] text-[#5C554E] tabular-nums">
                  {fmtNum(river.length_km)} km · −
                  {fmtNum(river.elevation_drop_m, 0)} m de desnivel ·{" "}
                  {river.valley}
                </p>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleRefresh(false)}
                  disabled={refreshing}
                  aria-label="Actualizar lecturas"
                  className="rounded-full border border-[#DED7C9] bg-[#F6F2EA] p-2 text-[#5C554E] hover:border-[#1F1C1A] hover:text-[#1F1C1A] cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      refreshing ? "animate-spin motion-reduce:animate-none" : ""
                    }`}
                    aria-hidden="true"
                  />
                </button>
                <button
                  type="button"
                  onClick={() => setTechOpen(false)}
                  aria-label="Cerrar datos técnicos"
                  className="rounded-full border border-[#DED7C9] bg-[#F6F2EA] p-2 text-[#5C554E] hover:border-[#1F1C1A] hover:text-[#1F1C1A] cursor-pointer"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="mt-4 space-y-5">
              <section aria-label="Resumen hidrológico">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${riskMeta.pillClass}`}
                  >
                    <span className="font-mono tabular-nums">
                      IRC {fmtNum(river.irc_score, 0)}/100
                    </span>
                    <span>·</span>
                    <span>{riskMeta.label}</span>
                  </span>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {river.sources_status?.map((src) => (
                      <span
                        key={src.name}
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${sourcePillClass(
                          src.status
                        )}`}
                        title={
                          src.updated_at
                            ? `${src.name}: ${formatRelativeTime(src.updated_at)}`
                            : src.name
                        }
                      >
                        <span>{src.name}</span>
                        <span>· {sourceStatusText(src.status)}</span>
                      </span>
                    ))}
                  </div>
                </div>

                <p className="mt-2.5 text-sm font-medium leading-snug text-[#1F1C1A]">
                  {river.headline}
                </p>

                <div className="mt-3 grid grid-cols-1 gap-3 border-t border-[#DED7C9] pt-3 text-xs sm:grid-cols-2">
                  <div className="flex items-start gap-2">
                    <Sun
                      className="mt-0.5 h-4 w-4 shrink-0 text-[#9A5B0A]"
                      aria-hidden="true"
                    />
                    <div>
                      <div className="text-[11px] text-[#5C554E]">
                        En {balnearioName}
                      </div>
                      <div className="font-semibold text-[#1F1C1A] tabular-nums">
                        {river.balneario_temp_c !== null
                          ? `${fmtNum(river.balneario_temp_c, 0)}°C`
                          : "—°C"}{" "}
                        · {weatherCodeToLabel(river.balneario_weather_code)}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-start gap-2">
                    <CloudRain
                      className="mt-0.5 h-4 w-4 shrink-0 text-[#255C42]"
                      aria-hidden="true"
                    />
                    <div>
                      <div className="text-[11px] text-[#5C554E]">
                        Cuenca alta ({headwaterName})
                      </div>
                      <div className="font-mono font-semibold text-[#1F1C1A] tabular-nums">
                        3h: {fmtNum(river.rain_upper_3h_mm)} mm · 12h:{" "}
                        {fmtNum(river.rain_upper_12h_mm)} mm
                      </div>
                      <div className="font-mono text-[11px] text-[#5C554E] tabular-nums">
                        24h: {fmtNum(river.rain_upper_24h_mm)} mm
                      </div>
                    </div>
                  </div>
                </div>

                {/* INA sensor row (flat divider, no nested card) */}
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#DED7C9] pt-3 text-xs">
                  <div className="flex items-center gap-2">
                    <Activity
                      className="h-3.5 w-3.5 text-[#255C42]"
                      aria-hidden="true"
                    />
                    {river.ina_sensor ? (
                      <span>
                        <span className="font-semibold text-[#1F1C1A]">
                          INA {river.ina_sensor.station}:
                        </span>{" "}
                        <span className="font-mono font-semibold text-[#1F1C1A] tabular-nums">
                          {river.ina_sensor.value !== null
                            ? `${river.ina_sensor.value} ${river.ina_sensor.unit}`
                            : "Sin lectura"}
                        </span>
                        {river.ina_sensor.delta_3h !== null && (
                          <span className="ml-1.5 font-mono text-[11px] text-[#5C554E] tabular-nums">
                            ({river.ina_sensor.delta_3h >= 0 ? "+" : ""}
                            {fmtNum(river.ina_sensor.delta_3h, 2)}{" "}
                            {river.ina_sensor.unit}/3h)
                          </span>
                        )}
                      </span>
                    ) : (
                      <span className="text-[#5C554E]">
                        Sin estación telemétrica INA directa en este tramo
                      </span>
                    )}
                  </div>
                  {river.ina_sensor && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-[#5C554E]">
                      <Clock className="h-3 w-3" aria-hidden="true" />
                      {formatRelativeTime(river.ina_sensor.updated_at)}
                    </span>
                  )}
                </div>

                {/* Hourly upper-basin rainfall bars */}
                {hourlyBars.length > 0 && (
                  <div className="mt-4 border-t border-[#DED7C9] pt-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#5C554E]">
                      <span className="font-semibold text-[#1F1C1A]">
                        Lluvia horaria en cuenca alta
                      </span>
                      <span className="font-mono tabular-nums">
                        Pico: {fmtNum(maxHourlyMm)} mm/h
                      </span>
                    </div>
                    <div
                      role="img"
                      aria-label={`Lluvia horaria en cuenca alta: ${hourlyBars.length} franjas horarias, pico de ${fmtNum(
                        maxHourlyMm
                      )} milímetros por hora.`}
                      className="mt-2 flex h-12 items-end gap-0.5 rounded-xl bg-[#F6F2EA] p-2"
                    >
                      {hourlyBars.map(({ slot, isForecast, pct }) => {
                        const titleText = `${formatClockTime(slot.time)}: ${fmtNum(
                          slot.mm
                        )} mm (${isForecast ? "pronosticado" : "observado"})`;
                        const solidColor =
                          slot.mm >= 10
                            ? "#B33A22"
                            : slot.mm >= 3
                            ? "#9A5B0A"
                            : slot.mm > 0
                            ? "#255C42"
                            : "#DED7C9";
                        return (
                          <div
                            key={slot.time}
                            title={titleText}
                            className={`flex-1 rounded-t-xs transition-[height,background-color] ${
                              isForecast
                                ? "border border-dashed border-[#255C42] bg-[#E6F0EA]"
                                : ""
                            }`}
                            style={{
                              height: `${pct}%`,
                              ...(isForecast
                                ? {}
                                : { backgroundColor: solidColor }),
                            }}
                          />
                        );
                      })}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11px] text-[#5C554E]">
                      <span className="inline-flex items-center gap-1">
                        <span className="inline-block h-2.5 w-2.5 rounded-xs bg-[#255C42]" />
                        Observada
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="inline-block h-2.5 w-2.5 rounded-xs border border-dashed border-[#255C42] bg-[#E6F0EA]" />
                        Próx. horas pronosticadas
                      </span>
                    </div>
                  </div>
                )}

                {/* IRC Breakdown disclosure (flat rows, no nested card) */}
                <div className="mt-4 border-t border-[#DED7C9] pt-3">
                  <button
                    type="button"
                    aria-expanded={showBreakdown}
                    onClick={() => setShowBreakdown((v) => !v)}
                    className="flex w-full items-center justify-between rounded-full bg-[#ECE6DA]/70 px-3.5 py-2 text-xs font-semibold text-[#1F1C1A] hover:bg-[#ECE6DA] cursor-pointer"
                  >
                    <span>
                      Cómo se calculó el IRC ({fmtNum(river.irc_score, 0)}/100)
                    </span>
                    {showBreakdown ? (
                      <ChevronUp className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>

                  {showBreakdown && (
                    <div className="mt-3 space-y-3 text-xs">
                      <div className="grid grid-cols-2 gap-x-4 gap-y-2 font-mono tabular-nums">
                        <div className="border-b border-[#DED7C9] pb-1.5">
                          <div className="font-sans text-[11px] text-[#5C554E]">
                            Lluvia cuenca
                          </div>
                          <div className="font-semibold text-[#1F1C1A]">
                            {fmtNum(river.breakdown.rain_score)}
                            {river.breakdown.weights_used?.rain !== undefined && (
                              <span className="ml-1 text-[11px] font-normal text-[#5C554E]">
                                (×{river.breakdown.weights_used.rain})
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="border-b border-[#DED7C9] pb-1.5">
                          <div className="font-sans text-[11px] text-[#5C554E]">
                            Sensor INA
                          </div>
                          <div className="font-semibold text-[#1F1C1A]">
                            {fmtNum(river.breakdown.sensor_score)}
                            {river.breakdown.weights_used?.sensor !==
                              undefined && (
                              <span className="ml-1 text-[11px] font-normal text-[#5C554E]">
                                (×{river.breakdown.weights_used.sensor})
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="border-b border-[#DED7C9] pb-1.5">
                          <div className="font-sans text-[11px] text-[#5C554E]">
                            Modelo GloFAS
                          </div>
                          <div className="font-semibold text-[#1F1C1A]">
                            {fmtNum(river.breakdown.glofas_score)}
                            {river.breakdown.weights_used?.glofas !==
                              undefined && (
                              <span className="ml-1 text-[11px] font-normal text-[#5C554E]">
                                (×{river.breakdown.weights_used.glofas})
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="border-b border-[#DED7C9] pb-1.5">
                          <div className="font-sans text-[11px] text-[#5C554E]">
                            Avisos locales
                          </div>
                          <div className="font-semibold text-[#1F1C1A]">
                            {fmtNum(river.breakdown.reports_score)}
                            {river.breakdown.weights_used?.reports !==
                              undefined && (
                              <span className="ml-1 text-[11px] font-normal text-[#5C554E]">
                                (×{river.breakdown.weights_used.reports})
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-3 font-mono text-[11px] text-[#5C554E] tabular-nums">
                        <span>
                          Suelo: ×{fmtNum(river.breakdown.soil_multiplier, 2)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Pendiente: ×
                          {fmtNum(river.breakdown.slope_multiplier, 2)}
                        </span>
                      </div>

                      {river.breakdown.explanation_bullets?.length > 0 && (
                        <ul className="list-disc space-y-1 pl-4 text-[#1F1C1A]">
                          {river.breakdown.explanation_bullets.map(
                            (bullet, i) => (
                              <li key={i} className="leading-snug">
                                {bullet}
                              </li>
                            )
                          )}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              </section>

              {/* Basin topographic profile */}
              <BasinProfileChart
                river={river}
                selectedCheckpointId={selectedCheckpoint?.id ?? null}
                onSelectCheckpoint={(id) => {
                  handleSelectCheckpoint(id);
                }}
              />

              {/* Full route timeline & hydraulic hazards */}
              <RiverRouteTimeline
                headwaterName={headwaterName}
                headwaterElevation={headwaterElev}
                checkpoints={river.checkpoints}
                hazards={river.hazards}
                selectedCheckpointId={selectedCheckpoint?.id ?? null}
                confirmingReportId={confirmingReportId}
                confirmedReportIds={confirmedReportIds}
                onSelectCheckpoint={(id) => {
                  handleSelectCheckpoint(id);
                  setTechOpen(false);
                }}
                onConfirmReport={handleConfirmReport}
                onOpenReportForCheckpoint={(id) => {
                  setTechOpen(false);
                  handleOpenReport(id);
                }}
              />

              <p className="border-t border-[#DED7C9] pt-4 text-xs leading-relaxed text-[#5C554E]">
                {SAFETY_NOTICE}
              </p>
            </div>
          </aside>
        </div>
      )}

      {/* 2-tap Report Modal */}
      <ReportModal
        open={reportModalOpen}
        riverSlug={river.slug}
        riverName={river.name}
        checkpoints={river.checkpoints}
        initialCheckpointId={reportModalCheckpointId}
        onClose={() => setReportModalOpen(false)}
        onCreated={handleReportCreated}
      />
    </main>
  );
}

export default function RiverDetailPage() {
  return (
    <Suspense fallback={<DetailLoadingView />}>
      <RiverDetailContent />
    </Suspense>
  );
}
