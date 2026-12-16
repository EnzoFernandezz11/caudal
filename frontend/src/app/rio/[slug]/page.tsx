"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  LocateFixed,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import BasinProfileChart from "@/components/BasinProfileChart";
import ReportItem from "@/components/ReportItem";
import ReportModal from "@/components/ReportModal";
import RiverMap, {
  type BasemapKind,
  type MapFocusPoint,
} from "@/components/RiverMap";
import RiverRouteTimeline from "@/components/RiverRouteTimeline";
import {
  ApiError,
  buildHumanSummary,
  confirmReport,
  fmtNum,
  formatCellSignal,
  formatRelativeTime,
  getRiverDetail,
  isWarningReportType,
  normalizeText,
  parseHourlyTimestampMs,
  RISK_META,
  SAFETY_NOTICE,
  weatherCodeToLabel,
  type Report,
  type RiskLevel,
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

type DrawerTab = "lluvia" | "recorrido";

const STEP_LEVELS: Array<{
  level: Exclude<RiskLevel, "sin_datos">;
  label: string;
  hex: string;
}> = [
  { level: "bajo", label: "Tranquilo", hex: "#10B981" },
  { level: "precaucion", label: "Precaución", hex: "#F59E0B" },
  { level: "peligro", label: "Alerta crecida", hex: "#EF4444" },
];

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

function friendlySkyLabel(code: number | null | undefined): string {
  if (code === 0) return "Sol";
  return weatherCodeToLabel(code);
}

function sensorTrendText(delta3h: number): string {
  if (delta3h >= 0.15) return "subiendo rápido";
  if (delta3h >= 0.04) return "subiendo despacio";
  if (delta3h <= -0.05) return "bajando";
  return "nivel estable";
}

function formatHourShort(iso: string): string {
  const ms = parseHourlyTimestampMs(iso);
  if (Number.isNaN(ms)) return "—";
  const hh = new Intl.DateTimeFormat("es-AR", {
    hour: "2-digit",
    hour12: false,
    timeZone: "America/Argentina/Cordoba",
  }).format(new Date(ms));
  return `${hh} h`;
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
  const [corridorTrigger, setCorridorTrigger] = useState(0);
  const [focusPoint, setFocusPoint] = useState<MapFocusPoint | null>(null);

  const [techOpen, setTechOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<DrawerTab>("lluvia");
  const techDrawerRef = useRef<HTMLElement | null>(null);
  const techPrevFocusRef = useRef<HTMLElement | null>(null);
  const tabLluviaRef = useRef<HTMLButtonElement | null>(null);
  const tabRecorridoRef = useRef<HTMLButtonElement | null>(null);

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

  // Strict focus trap, initial focus, Escape close, and focus restoration for info drawer
  useEffect(() => {
    if (!techOpen) return;
    techPrevFocusRef.current = document.activeElement as HTMLElement | null;

    const drawerEl = techDrawerRef.current;
    const getFocusables = () => {
      if (!drawerEl) return [];
      return Array.from(
        drawerEl.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], summary, select:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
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
      if (!drawerEl || !drawerEl.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
        return;
      }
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

  const handleFocusHazardPoint = (point: {
    lat: number;
    lon: number;
    hazardId?: string;
  }) => {
    setTechOpen(false);
    setFocusPoint((prev) => ({
      lat: point.lat,
      lon: point.lon,
      zoom: 15.4,
      hazardId: point.hazardId,
      trigger: (prev?.trigger ?? 0) + 1,
    }));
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
              `Estás a ${Math.round(
                distKm
              )} km de este río; mantenemos el mapa en el tramo.`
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

  const checkpointNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const cp of river?.checkpoints ?? []) {
      map.set(cp.id, cp.name);
    }
    return map;
  }, [river]);

  const spotDistanceKm = useMemo(() => {
    if (!selectedCheckpoint || !userCoords) return null;
    const d = haversineKm(userCoords, {
      lat: selectedCheckpoint.lat,
      lon: selectedCheckpoint.lon,
    });
    return d <= 200 ? Math.max(1, Math.round(d)) : null;
  }, [selectedCheckpoint, userCoords]);

  const spotReportsInfo = useMemo(() => {
    if (!river) return { reports: [] as Report[], isFallback: false };
    const cpReports = selectedCheckpoint?.active_reports ?? [];
    if (cpReports.length > 0) {
      return { reports: cpReports.slice(0, 2), isFallback: false };
    }
    const riverReports = (river.active_reports ?? []).slice(0, 2);
    return { reports: riverReports, isFallback: riverReports.length > 0 };
  }, [river, selectedCheckpoint]);

  const nearbyHazards = useMemo(() => {
    if (!river || !selectedCheckpoint) return [];
    return (river.hazards ?? [])
      .map((hz) => ({
        hazard: hz,
        distKm: haversineKm(
          { lat: selectedCheckpoint.lat, lon: selectedCheckpoint.lon },
          { lat: hz.lat, lon: hz.lon }
        ),
      }))
      .filter((item) => item.distKm <= 1.8)
      .sort((a, b) => a.distKm - b.distKm)
      .slice(0, 2)
      .map((item) => item.hazard);
  }, [river, selectedCheckpoint]);

  const riskMeta = river
    ? RISK_META[river.risk_level] ?? RISK_META.sin_datos
    : null;

  // Summarize hourly_rain_upper into 6 readable clock-hour blocks
  const sixRainBlocks = useMemo(() => {
    const raw = river?.hourly_rain_upper ?? [];
    if (raw.length === 0) return [];

    const rainSource = (river?.sources_status ?? []).find((s) =>
      /cuenca|open-meteo/i.test(s.name)
    );
    const rainSourceLive = !rainSource || rainSource.status === "live";

    const past: typeof raw = [];
    const future: typeof raw = [];
    for (const slot of raw) {
      const tMs = parseHourlyTimestampMs(slot.time);
      if (fetchedAtMs > 0 && !Number.isNaN(tMs) && tMs > fetchedAtMs) {
        future.push(slot);
      } else {
        past.push(slot);
      }
    }

    let picked: typeof raw;
    let nowIdx = -1;
    if (past.length >= 4 && future.length >= 2) {
      const recentPast = past.slice(-4);
      picked = [...recentPast, ...future.slice(0, 2)];
      if (rainSourceLive) {
        nowIdx = recentPast.length - 1;
      }
    } else {
      picked = raw.slice(-6);
    }

    return picked.map((slot, idx) => {
      const mm = slot.mm ?? 0;
      const level = mm >= 5 ? "Fuerte" : mm >= 0.5 ? "Suave" : "Seco";
      const barColor =
        mm >= 5 ? "#EF4444" : mm >= 0.5 ? "#F59E0B" : "#DED7C9";
      const barHeightClass =
        mm >= 5 ? "h-9" : mm >= 0.5 ? "h-5" : "h-2";
      return {
        key: `${slot.time}-${idx}`,
        timeLabel: formatHourShort(slot.time),
        isNow: idx === nowIdx,
        level,
        barColor,
        barHeightClass,
      };
    });
  }, [river, fetchedAtMs]);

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
  }
  if (selectedCheckpoint) {
    spotSubtitleParts.push(
      selectedCheckpoint.has_lifeguard ? "Con guardavidas" : "Sin guardavidas"
    );
    spotSubtitleParts.push(
      formatCellSignal(selectedCheckpoint.cell_signal).label
    );
  }

  const hasPermanentSpotNote = Boolean(
    selectedCheckpoint?.safety_note ||
      selectedCheckpoint?.permanent_hazards?.length
  );
  const spotNote =
    selectedCheckpoint?.safety_note ||
    (selectedCheckpoint?.permanent_hazards?.length
      ? `Atención en este sector: ${selectedCheckpoint.permanent_hazards.join(
          ", "
        )}.`
      : buildHumanSummary(river));

  const headwaterName = river.headwater?.name ?? "la sierra";
  const rain3h = river.rain_upper_3h_mm ?? 0;
  const rain12h = river.rain_upper_12h_mm ?? 0;
  const isHeavyRain = rain12h >= 15 || rain3h >= 5;
  const isSoftRain = !isHeavyRain && (rain12h >= 2 || rain3h >= 0.5);

  const etaPlainSentence = river.flood_eta?.active
    ? river.flood_eta.min_hours != null && river.flood_eta.max_hours != null
      ? `Si bajara agua desde la sierra, podría llegar en ${fmtNum(
          river.flood_eta.min_hours,
          1
        )} a ${fmtNum(
          river.flood_eta.max_hours,
          1
        )} horas. Alejate de la orilla.`
      : "Si bajara agua desde la sierra, podría llegar en las próximas horas. Alejate de la orilla."
    : null;

  const hasTemporalHydroAlert =
    river.risk_level === "peligro" ||
    river.risk_level === "precaucion" ||
    Boolean(etaPlainSentence);
  const temporalHydroText = etaPlainSentence ?? buildHumanSummary(river);
  const hasWarningInSpotReports = spotReportsInfo.reports.some((r) =>
    isWarningReportType(r.report_type)
  );

  const upperRainPhrase = isHeavyRain
    ? river.flood_eta?.active &&
      river.flood_eta.min_hours != null &&
      river.flood_eta.max_hours != null
      ? `Llovió fuerte hace poco — puede bajar agua en ${fmtNum(
          river.flood_eta.min_hours,
          1
        )} a ${fmtNum(river.flood_eta.max_hours, 1)} h`
      : "Llovió fuerte hace poco — conviene mirar la orilla"
    : isSoftRain
    ? "Llovió suave en las últimas horas"
    : "No llovió en las últimas horas";

  const rainBarsActive = isHeavyRain ? 3 : isSoftRain ? 2 : 1;
  const rainBarsColor = isHeavyRain
    ? "#C63622"
    : isSoftRain
    ? "#C97A10"
    : "#255C42";
  const rainStatusWord = isHeavyRain
    ? "Lluvia fuerte"
    : isSoftRain
    ? "Lluvia suave"
    : "Sin lluvia";

  const modalOpen = techOpen || reportModalOpen;

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (
      e.key === "ArrowRight" ||
      e.key === "ArrowLeft" ||
      e.key === "Home" ||
      e.key === "End"
    ) {
      e.preventDefault();
      if (e.key === "Home") {
        setActiveTab("lluvia");
        tabLluviaRef.current?.focus();
      } else if (e.key === "End") {
        setActiveTab("recorrido");
        tabRecorridoRef.current?.focus();
      } else {
        const next: DrawerTab = activeTab === "lluvia" ? "recorrido" : "lluvia";
        setActiveTab(next);
        (next === "lluvia" ? tabLluviaRef : tabRecorridoRef).current?.focus();
      }
    }
  };

  return (
    <main
      id="main-content"
      className="relative h-dvh w-full overflow-hidden bg-[#ECE6DA] text-[#1F1C1A]"
    >
      {/* Background map + floating controls (inert when drawer or report modal is open) */}
      <div inert={modalOpen} className="h-full w-full">
        <RiverMap
          river={river}
          basemap={basemap}
          initialCenter={corridor.center}
          initialZoom={corridor.zoom}
          corridorBounds={corridor.corridorBounds}
          minZoom={corridor.minZoom}
          maxBounds={corridor.maxBounds}
          userCoords={userCoords}
          selectedCheckpointId={selectedCheckpoint?.id ?? null}
          onSelectCheckpoint={handleSelectCheckpoint}
          showHazards={techOpen && activeTab === "recorrido"}
          recenterTrigger={recenterTrigger}
          corridorTrigger={corridorTrigger}
          zoomTrigger={zoomTrigger}
          focusPoint={focusPoint}
          hasFeedbackNotice={Boolean(feedbackNotice)}
          className="h-full w-full"
        />

        {/* Top floating controls (single row at 320-360px by hiding redundant status pill on < sm) */}
        <div className="pointer-events-none fixed inset-x-2.5 top-2.5 z-20 flex items-center justify-between gap-1.5 sm:inset-x-5 sm:top-4 sm:gap-2">
          <Link
            href={`/?rio=${encodeURIComponent(river.slug)}`}
            className="pointer-events-auto inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border border-[#DED7C9] bg-[#FAF7F1] px-2.5 py-1.5 text-[11px] font-semibold text-[#1F1C1A] shadow-[0_4px_14px_rgba(31,28,26,0.1)] hover:border-[#1F1C1A] sm:gap-1.5 sm:px-3.5 sm:py-2 sm:text-xs"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Volver</span>
          </Link>

          <div className="pointer-events-auto flex items-center gap-1.5 sm:gap-2">
            <div className="hidden shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full border border-[#DED7C9] bg-[#FAF7F1] px-3 py-2 text-xs font-semibold text-[#1F1C1A] shadow-[0_4px_14px_rgba(31,28,26,0.1)] sm:inline-flex">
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
              className="inline-flex shrink-0 items-center rounded-full border border-[#DED7C9] bg-[#FAF7F1] p-0.5 shadow-[0_4px_14px_rgba(31,28,26,0.1)]"
            >
              <button
                type="button"
                aria-pressed={basemap === "topo"}
                onClick={() => setBasemap("topo")}
                className={`shrink-0 whitespace-nowrap rounded-full px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer sm:px-2.5 sm:py-1.5 sm:text-xs ${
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
                className={`shrink-0 whitespace-nowrap rounded-full px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer sm:px-2.5 sm:py-1.5 sm:text-xs ${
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
              onClick={() => setCorridorTrigger((n) => n + 1)}
              aria-label="Ver todo el tramo del río"
              className="inline-flex shrink-0 whitespace-nowrap items-center rounded-full border border-[#DED7C9] bg-[#FAF7F1] px-2.5 py-1.5 text-[11px] font-semibold text-[#1F1C1A] shadow-[0_4px_14px_rgba(31,28,26,0.1)] hover:border-[#1F1C1A] cursor-pointer sm:px-3 sm:py-2 sm:text-xs"
            >
              <span className="hidden min-[360px]:inline">Ver tramo</span>
              <span className="min-[360px]:hidden">Tramo</span>
            </button>

            <button
              type="button"
              onClick={handleRecenterGps}
              aria-label="Centrar en mi ubicación"
              className="inline-flex shrink-0 h-8 w-8 items-center justify-center rounded-full border border-[#DED7C9] bg-[#FAF7F1] text-[#1F1C1A] shadow-[0_4px_14px_rgba(31,28,26,0.1)] hover:border-[#1F1C1A] cursor-pointer sm:h-9 sm:w-9"
            >
              <LocateFixed
                className="h-3.5 w-3.5 text-[#1A73E8] sm:h-4 sm:w-4"
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        {/* Feedback notice pill (below mobile legend top-[54px]) */}
        {feedbackNotice && (
          <div
            role="status"
            aria-live="polite"
            className="fixed top-[92px] left-1/2 z-30 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-start gap-2 rounded-2xl border border-[#BFD4C7] bg-[#E6F0EA] px-4 py-2 text-xs font-semibold leading-snug text-[#255C42] shadow-[0_6px_20px_rgba(31,28,26,0.12)] lg:top-16"
          >
            <span className="min-w-0">{feedbackNotice}</span>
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
              {[...river.checkpoints]
                .sort((a, b) => (a.km_downstream ?? 0) - (b.km_downstream ?? 0))
                .map((cp, idx) => {
                  const active = selectedCheckpoint?.id === cp.id;
                  return (
                    <button
                      key={cp.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => handleSelectCheckpoint(cp.id)}
                      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
                        active
                          ? "bg-[#1F1C1A] text-[#FAF7F1]"
                          : "bg-[#ECE6DA] text-[#5C554E] hover:text-[#1F1C1A]"
                      }`}
                    >
                      <span
                        className={`tabular-nums font-semibold ${
                          active ? "text-[#FAF7F1]" : "text-[#5C554E]"
                        }`}
                      >
                        {idx + 1}
                      </span>
                      <span>{cp.name}</span>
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

          {hasTemporalHydroAlert && (
            <div
              className={`mt-2.5 rounded-xl border px-3 py-2 text-xs leading-snug ${
                river.risk_level === "peligro"
                  ? "border-[#E9C0B7] bg-[#FCECE8] text-[#B33A22]"
                  : "border-[#E6CE9E] bg-[#FBF2E1] text-[#9A5B0A]"
              }`}
            >
              <span className="inline-block text-[10px] font-semibold uppercase tracking-wide">
                Alerta temporal · ahora
              </span>
              <p className="mt-0.5 font-medium text-[#1F1C1A]">
                {temporalHydroText}
              </p>
            </div>
          )}

          <div className="mt-2.5">
            {hasPermanentSpotNote && (
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[#8A6220]">
                Cuidado fijo del lugar
              </p>
            )}
            <p className="mt-0.5 text-sm leading-snug text-[#1F1C1A]">
              {spotNote}
            </p>
          </div>

          {nearbyHazards.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {nearbyHazards.map((hz) => (
                <button
                  key={hz.id}
                  type="button"
                  onClick={() =>
                    handleFocusHazardPoint({
                      lat: hz.lat,
                      lon: hz.lon,
                      hazardId: hz.id,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#E6CE9E] bg-[#FBF2E1]/70 px-2.5 py-1 text-[11px] font-medium text-[#8A6220] hover:border-[#8A6220] cursor-pointer"
                >
                  <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span className="max-w-[200px] truncate">{hz.label}</span>
                  <span className="font-semibold">· Ver</span>
                </button>
              ))}
            </div>
          )}

          {spotReportsInfo.reports.length > 0 && (
            <div className="mt-3 space-y-2.5 border-t border-[#DED7C9] pt-3">
              <p className="text-[11px] font-medium text-[#5C554E]">
                {hasWarningInSpotReports
                  ? spotReportsInfo.isFallback
                    ? "Avisos temporales en otro sector · duran 4 h"
                    : "Avisos temporales en este sector · duran 4 h"
                  : spotReportsInfo.isFallback
                  ? "En otros sectores de este río:"
                  : "Reportes recientes"}
              </p>
              {spotReportsInfo.reports.map((rep) => (
                <ReportItem
                  key={rep.id}
                  report={rep}
                  isConfirmed={confirmedReportIds.has(rep.id)}
                  isConfirming={confirmingReportId === rep.id}
                  onConfirm={handleConfirmReport}
                  compactLabel
                  locationLabel={
                    spotReportsInfo.isFallback
                      ? checkpointNameById.get(rep.checkpoint_id)
                      : undefined
                  }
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
              onClick={() => {
                setActiveTab("lluvia");
                setTechOpen((v) => !v);
              }}
              className="inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-semibold text-[#1F1C1A] hover:bg-[#ECE6DA] cursor-pointer"
            >
              <span>Ver cómo está el río</span>
              {techOpen ? (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          </div>
        </section>
      </div>

      {/* Human-friendly 2-tab drawer */}
      {techOpen && (
        <div
          className="fixed inset-0 z-40 bg-[#1F1C1A]/40 overscroll-contain"
          onClick={() => setTechOpen(false)}
        >
          <aside
            ref={techDrawerRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="river-drawer-title"
            onClick={(e) => e.stopPropagation()}
            className="fixed inset-x-0 bottom-0 z-50 max-h-[86dvh] overflow-y-auto rounded-t-3xl border-t border-[#DED7C9] bg-[#FAF7F1] p-5 shadow-[0_-16px_40px_rgba(31,28,26,0.18)] overscroll-contain lg:inset-y-4 lg:right-4 lg:left-auto lg:w-[480px] lg:max-h-none lg:rounded-2xl lg:border"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="river-drawer-title"
                  className="text-lg font-semibold text-[#1F1C1A]"
                >
                  {river.name}
                </h2>
                <p className="mt-0.5 text-xs text-[#5C554E]">
                  Valle de {river.valley}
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
                  aria-label="Cerrar panel"
                  className="rounded-full border border-[#DED7C9] bg-[#F6F2EA] p-2 text-[#5C554E] hover:border-[#1F1C1A] hover:text-[#1F1C1A] cursor-pointer"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* 2 clean tabs with ArrowLeft/ArrowRight keyboard navigation */}
            <div
              role="tablist"
              aria-label="Secciones del río"
              className="mt-4 flex items-center gap-6 border-b border-[#DED7C9]"
            >
              <button
                ref={tabLluviaRef}
                type="button"
                role="tab"
                id="tab-lluvia"
                tabIndex={activeTab === "lluvia" ? 0 : -1}
                aria-selected={activeTab === "lluvia"}
                aria-controls="panel-lluvia"
                onClick={() => setActiveTab("lluvia")}
                onKeyDown={handleTabKeyDown}
                className={`pb-2.5 text-sm transition-colors cursor-pointer border-b-2 -mb-px ${
                  activeTab === "lluvia"
                    ? "border-[#1F1C1A] font-semibold text-[#1F1C1A]"
                    : "border-transparent text-[#5C554E] hover:text-[#1F1C1A]"
                }`}
              >
                Lluvia y crecida
              </button>
              <button
                ref={tabRecorridoRef}
                type="button"
                role="tab"
                id="tab-recorrido"
                tabIndex={activeTab === "recorrido" ? 0 : -1}
                aria-selected={activeTab === "recorrido"}
                aria-controls="panel-recorrido"
                onClick={() => setActiveTab("recorrido")}
                onKeyDown={handleTabKeyDown}
                className={`pb-2.5 text-sm transition-colors cursor-pointer border-b-2 -mb-px ${
                  activeTab === "recorrido"
                    ? "border-[#1F1C1A] font-semibold text-[#1F1C1A]"
                    : "border-transparent text-[#5C554E] hover:text-[#1F1C1A]"
                }`}
              >
                Recorrido y cuidados
              </button>
            </div>

            {/* TAB 1: Lluvia y crecida */}
            {activeTab === "lluvia" && (
              <div
                id="panel-lluvia"
                role="tabpanel"
                aria-labelledby="tab-lluvia"
                className="mt-5 space-y-5"
              >
                {/* 1. 3-step visual meter */}
                <section aria-label="Estado general del río">
                  {river.risk_level === "sin_datos" ? (
                    <div className="space-y-2">
                      <div className="grid grid-cols-3 gap-1.5">
                        <div className="h-2 rounded-full bg-[#DED7C9]" />
                        <div className="h-2 rounded-full bg-[#DED7C9]" />
                        <div className="h-2 rounded-full bg-[#DED7C9]" />
                      </div>
                      <p className="text-xs font-semibold text-[#52504D]">
                        Sin datos en vivo
                      </p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-3 gap-1.5">
                      {STEP_LEVELS.map((step) => {
                        const isCurrent = river.risk_level === step.level;
                        return (
                          <div key={step.level} className="space-y-1.5">
                            <div
                              className="h-2 rounded-full transition-colors"
                              style={{
                                backgroundColor: isCurrent
                                  ? step.hex
                                  : "#DED7C9",
                              }}
                            />
                            <span
                              className={`block text-[11px] ${
                                isCurrent
                                  ? "font-semibold text-[#1F1C1A]"
                                  : "text-[#5C554E]"
                              }`}
                            >
                              {step.label}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <p className="mt-3 font-editorial italic text-xl leading-snug text-[#1F1C1A]">
                    {buildHumanSummary(river)}
                  </p>
                </section>

                {/* 2. Simple 2-column comparison (sierras vs balneario) */}
                <section
                  aria-label="Comparación entre la sierra y el balneario"
                  className="grid grid-cols-1 gap-4 border-t border-[#DED7C9] pt-4 sm:grid-cols-2"
                >
                  <div>
                    <p className="text-xs font-semibold text-[#1F1C1A]">
                      Arriba en las sierras
                    </p>
                    <p className="text-[11px] text-[#5C554E]">
                      {headwaterName}
                    </p>

                    <div className="mt-2.5 flex items-end gap-1.5">
                      <span
                        className="h-2.5 w-3 rounded-xs"
                        style={{ backgroundColor: rainBarsColor }}
                        aria-hidden="true"
                      />
                      <span
                        className="h-4 w-3 rounded-xs"
                        style={{
                          backgroundColor:
                            rainBarsActive >= 2 ? rainBarsColor : "#DED7C9",
                        }}
                        aria-hidden="true"
                      />
                      <span
                        className="h-6 w-3 rounded-xs"
                        style={{
                          backgroundColor:
                            rainBarsActive >= 3 ? rainBarsColor : "#DED7C9",
                        }}
                        aria-hidden="true"
                      />
                      <span className="ml-1.5 text-xs font-semibold text-[#1F1C1A]">
                        {rainStatusWord}
                      </span>
                    </div>

                    <p className="mt-1.5 text-xs leading-snug text-[#5C554E]">
                      {upperRainPhrase}
                    </p>
                  </div>

                  <div className="border-t border-[#DED7C9] pt-4 sm:border-t-0 sm:pt-0">
                    <p className="text-xs font-semibold text-[#1F1C1A]">
                      Acá en el balneario
                    </p>
                    <p className="text-[11px] text-[#5C554E]">
                      {selectedCheckpoint?.name ??
                        river.balneario_ref?.name ??
                        river.name}
                    </p>

                    <div className="mt-2 flex items-baseline gap-2.5">
                      <span className="text-3xl font-normal leading-none tracking-tight text-[#1F1C1A] tabular-nums">
                        {river.balneario_temp_c !== null
                          ? `${fmtNum(river.balneario_temp_c, 0)}°`
                          : "—°"}
                      </span>
                      <span className="text-sm font-medium text-[#1F1C1A]">
                        {friendlySkyLabel(river.balneario_weather_code)}
                      </span>
                    </div>
                  </div>
                </section>

                {/* 3. Simple 6-block timeline "Lluvia en la sierra" */}
                {sixRainBlocks.length > 0 && (
                  <section
                    aria-label="Lluvia en la sierra por bloques"
                    className="border-t border-[#DED7C9] pt-4"
                  >
                    <p className="text-xs font-semibold text-[#1F1C1A]">
                      Lluvia en la sierra
                    </p>
                    <div className="mt-3 grid grid-cols-6 gap-2 text-center">
                      {sixRainBlocks.map((block) => (
                        <div
                          key={block.key}
                          className="flex flex-col items-center justify-end"
                        >
                          <div className="flex h-10 w-full items-end justify-center">
                            <span
                              className={`w-full max-w-[34px] rounded-md ${block.barHeightClass}`}
                              style={{ backgroundColor: block.barColor }}
                              aria-hidden="true"
                            />
                          </div>
                          <span className="mt-1.5 text-[11px] font-medium text-[#1F1C1A]">
                            {block.level}
                          </span>
                          <span
                            className={`text-[11px] tabular-nums ${
                              block.isNow
                                ? "font-semibold text-[#1F1C1A]"
                                : "text-[#5C554E]"
                            }`}
                          >
                            {block.timeLabel}
                          </span>
                          {block.isNow && (
                            <span className="text-[11px] font-semibold text-[#255C42]">
                              Ahora
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {/* 4. Flood arrival notice (only if active) */}
                {etaPlainSentence && (
                  <p
                    className={`border-t border-[#DED7C9] pt-4 text-sm font-medium leading-snug ${
                      river.risk_level === "peligro"
                        ? "text-[#B33A22]"
                        : "text-[#9A5B0A]"
                    }`}
                  >
                    {etaPlainSentence}
                  </p>
                )}

                {/* 5. Human-readable river sensor (never claims stable if stale or delta_3h === null) */}
                {river.ina_sensor &&
                  river.ina_sensor.status !== "unavailable" && (
                    <div className="flex items-start gap-2 border-t border-[#DED7C9] pt-4 text-xs text-[#1F1C1A]">
                      <Activity
                        className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                          river.ina_sensor.status === "stale"
                            ? "text-[#9A5B0A]"
                            : "text-[#255C42]"
                        }`}
                        aria-hidden="true"
                      />
                      <p className="leading-snug">
                        {river.ina_sensor.status === "stale" ? (
                          <>
                            <span className="font-semibold">
                              Último dato del sensor demorado
                            </span>{" "}
                            (puede estar desactualizado)
                          </>
                        ) : river.ina_sensor.delta_3h === null ? (
                          <>
                            <span className="font-semibold">
                              Medidor en {river.ina_sensor.station}:
                            </span>{" "}
                            sin dato reciente de variación
                          </>
                        ) : (
                          <>
                            <span className="font-semibold">
                              Medidor en {river.ina_sensor.station}:
                            </span>{" "}
                            {sensorTrendText(river.ina_sensor.delta_3h)}
                          </>
                        )}
                        {river.ina_sensor.updated_at && (
                          <span className="text-[#5C554E]">
                            {" "}
                            · {formatRelativeTime(river.ina_sensor.updated_at)}
                          </span>
                        )}
                      </p>
                    </div>
                  )}

                {/* 6. Discrete closed-by-default technical details */}
                <details className="border-t border-[#DED7C9] pt-4 text-xs">
                  <summary className="cursor-pointer select-none font-medium text-[#5C554E] hover:text-[#1F1C1A]">
                    Ver fuentes y datos técnicos
                  </summary>

                  <div className="mt-3 space-y-3 text-xs text-[#1F1C1A]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {river.sources_status?.map((src) => (
                        <span
                          key={src.name}
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${sourcePillClass(
                            src.status
                          )}`}
                        >
                          <span>{src.name}</span>
                          <span>· {sourceStatusText(src.status)}</span>
                        </span>
                      ))}
                    </div>

                    <div className="grid grid-cols-2 gap-x-4 gap-y-2 font-mono tabular-nums">
                      <div className="border-b border-[#DED7C9] pb-1.5">
                        <div className="font-sans text-[11px] text-[#5C554E]">
                          Índice IRC
                        </div>
                        <div className="font-semibold">
                          {fmtNum(river.irc_score, 0)}/100
                        </div>
                      </div>
                      <div className="border-b border-[#DED7C9] pb-1.5">
                        <div className="font-sans text-[11px] text-[#5C554E]">
                          Lluvia cuenca alta
                        </div>
                        <div className="font-semibold">
                          {fmtNum(river.rain_upper_3h_mm)} /{" "}
                          {fmtNum(river.rain_upper_12h_mm)} /{" "}
                          {fmtNum(river.rain_upper_24h_mm)} mm
                        </div>
                      </div>
                      {river.ina_sensor && (
                        <div className="border-b border-[#DED7C9] pb-1.5">
                          <div className="font-sans text-[11px] text-[#5C554E]">
                            Sensor INA ({river.ina_sensor.station})
                          </div>
                          <div className="font-semibold">
                            {river.ina_sensor.value !== null
                              ? `${river.ina_sensor.value} ${river.ina_sensor.unit}`
                              : "Sin lectura"}
                            {river.ina_sensor.delta_3h !== null &&
                              ` (${
                                river.ina_sensor.delta_3h >= 0 ? "+" : ""
                              }${fmtNum(river.ina_sensor.delta_3h, 2)})`}
                          </div>
                        </div>
                      )}
                      <div className="border-b border-[#DED7C9] pb-1.5">
                        <div className="font-sans text-[11px] text-[#5C554E]">
                          Componentes
                        </div>
                        <div className="font-semibold">
                          L {fmtNum(river.breakdown.rain_score, 0)} · S{" "}
                          {fmtNum(river.breakdown.sensor_score, 0)} · G{" "}
                          {fmtNum(river.breakdown.glofas_score, 0)} · R{" "}
                          {fmtNum(river.breakdown.reports_score, 0)}
                        </div>
                      </div>
                    </div>

                    {river.breakdown.explanation_bullets?.length > 0 && (
                      <ul className="list-disc space-y-1 pl-4 text-[#5C554E]">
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
                </details>
              </div>
            )}

            {/* TAB 2: Recorrido y cuidados */}
            {activeTab === "recorrido" && (
              <div
                id="panel-recorrido"
                role="tabpanel"
                aria-labelledby="tab-recorrido"
                className="mt-5 space-y-5"
              >
                <BasinProfileChart
                  river={river}
                  selectedCheckpointId={selectedCheckpoint?.id ?? null}
                  onSelectCheckpoint={(id) => {
                    setTechOpen(false);
                    handleSelectCheckpoint(id);
                  }}
                />

                <RiverRouteTimeline
                  checkpoints={river.checkpoints}
                  hazards={river.hazards}
                  activeReports={river.active_reports}
                  checkpointNameById={checkpointNameById}
                  onSelectCheckpoint={(id) => {
                    setTechOpen(false);
                    handleSelectCheckpoint(id);
                  }}
                  onFocusPoint={handleFocusHazardPoint}
                />
              </div>
            )}

            <p className="mt-5 border-t border-[#DED7C9] pt-4 text-xs leading-relaxed text-[#5C554E]">
              {SAFETY_NOTICE}
            </p>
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
