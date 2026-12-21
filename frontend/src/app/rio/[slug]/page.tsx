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
import DisclaimerNotice from "@/components/DisclaimerNotice";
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
  formatDischargeM3s,
  formatRelativeTime,
  getRiskDisplayMeta,
  getRiverDetail,
  isReportActive,
  isWarningReportType,
  normalizeText,
  parseHourlyTimestampMs,
  sortReportsByPriority,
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

const OFFLINE_RIVER_PREFIX = "caudal:offline-river:";
const OWN_REPORTS_STORAGE_KEY = "caudal:own-reports";

function loadOwnReportIds(): Set<number> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.sessionStorage.getItem(OWN_REPORTS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((v): v is number => typeof v === "number"));
    }
  } catch {
    // ignore storage parse errors
  }
  return new Set();
}

function saveOwnReportIds(ids: Set<number>): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      OWN_REPORTS_STORAGE_KEY,
      JSON.stringify(Array.from(ids))
    );
  } catch {
    // ignore storage errors
  }
}

const STEP_LEVELS: Array<{
  level: Exclude<RiskLevel, "sin_datos">;
  label: string;
  hex: string;
}> = [
  { level: "bajo", label: "Sin alertas", hex: "#5B7065" },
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
  const [ownReportIds, setOwnReportIds] = useState<Set<number>>(
    () => new Set()
  );
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [fetchedAtMs, setFetchedAtMs] = useState<number>(0);
  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const applyRiverDetail = (data: RiverDetail, preserveSelected = false) => {
    setRiver(data);
    setFetchedAtMs(Date.now());
    setError(null);

    const cachedCoords = loadUserCoords();
    if (cachedCoords) setUserCoords(cachedCoords);
    setOwnReportIds(loadOwnReportIds());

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
        if (cancelled) return;
        try {
          window.localStorage.setItem(
            `${OFFLINE_RIVER_PREFIX}${slug}`,
            JSON.stringify(data)
          );
        } catch {
          // ignore storage quota errors
        }
        applyRiverDetail(data, false);
      })
      .catch(() => {
        if (cancelled) return;
        try {
          const raw = window.localStorage.getItem(
            `${OFFLINE_RIVER_PREFIX}${slug}`
          );
          if (raw) {
            const cached = JSON.parse(raw) as RiverDetail;
            const offlineSafe: RiverDetail = {
              ...cached,
              risk_level: "sin_datos",
              alert_phase: "none",
              basin_phase: "none",
              rain_level: null,
              headline:
                "Sin señal: mostrando mapa y cuidados fijos guardados.",
              weather_alert: null,
              route_alerts: [],
              active_reports: [],
              active_reports_count: 0,
              checkpoints: (cached.checkpoints ?? []).map((cp) => ({
                ...cp,
                alert_level: "none",
                active_reports: [],
              })),
            };
            applyRiverDetail(offlineSafe, false);
            setFeedbackNotice(
              "Sin señal: mostrando mapa y cuidados fijos guardados. Estado en vivo no disponible."
            );
            return;
          }
        } catch {
          // ignore parse errors
        }
        setError(DETAIL_ERROR_MSG);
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
    if (created.merged_into_existing) {
      setConfirmedReportIds((prev) => new Set(prev).add(created.id));
      setRiver((prev) => {
        if (!prev) return prev;
        const patchOrPrepend = (list: Report[]) =>
          list.some((r) => r.id === created.id)
            ? list.map((r) => (r.id === created.id ? created : r))
            : [created, ...list];
        return {
          ...prev,
          active_reports: patchOrPrepend(prev.active_reports),
          checkpoints: prev.checkpoints.map((cp) =>
            cp.id === created.checkpoint_id
              ? { ...cp, active_reports: patchOrPrepend(cp.active_reports ?? []) }
              : cp
          ),
        };
      });
      setFeedbackNotice(
        created.moderation_notice ||
          "Sumamos tu confirmación al aviso activo. ¡Gracias!"
      );
    } else {
      setOwnReportIds((prev) => {
        const next = new Set(prev).add(created.id);
        saveOwnReportIds(next);
        return next;
      });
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
        created.moderation_notice ||
          "Aviso publicado. Gracias por avisar a quienes van al río."
      );
    }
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
      void handleRefresh(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        if (/propio aviso/i.test(err.message)) {
          setOwnReportIds((prev) => {
            const next = new Set(prev).add(reportId);
            saveOwnReportIds(next);
            return next;
          });
        } else {
          setConfirmedReportIds((prev) => new Set(prev).add(reportId));
        }
        setFeedbackNotice(err.message);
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
    if (!river) {
      return { reports: [] as Report[], totalCount: 0, isFallback: false };
    }
    const cpReports = sortReportsByPriority(
      (selectedCheckpoint?.active_reports ?? []).filter((r) =>
        isReportActive(r, nowMs)
      )
    );
    if (cpReports.length > 0) {
      return {
        reports: cpReports.slice(0, 2),
        totalCount: cpReports.length,
        isFallback: false,
      };
    }
    const riverReports = sortReportsByPriority(
      (river.active_reports ?? []).filter((r) => isReportActive(r, nowMs))
    );
    return {
      reports: riverReports.slice(0, 2),
      totalCount: riverReports.length,
      isFallback: riverReports.length > 0,
    };
  }, [river, selectedCheckpoint, nowMs]);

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

  const riskMeta = river ? getRiskDisplayMeta(river) : null;

  // Summarize hourly_rain_upper into 6 clock-hour blocks + past/forecast summaries
  const upperRainSummary = useMemo(() => {
    const raw = river?.hourly_rain_upper ?? [];
    if (raw.length === 0) return null;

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

    let picked: Array<{ slot: (typeof raw)[number]; isPast: boolean }>;
    let nowIdx = -1;
    if (past.length >= 4 && future.length >= 2) {
      const recentPast = past.slice(-4);
      picked = [
        ...recentPast.map((slot) => ({ slot, isPast: true })),
        ...future.slice(0, 2).map((slot) => ({ slot, isPast: false })),
      ];
      if (rainSourceLive) {
        nowIdx = recentPast.length - 1;
      }
    } else {
      picked = raw.slice(-6).map((slot) => {
        const tMs = parseHourlyTimestampMs(slot.time);
        const isFuture =
          fetchedAtMs > 0 && !Number.isNaN(tMs) && tMs > fetchedAtMs;
        return { slot, isPast: !isFuture };
      });
    }

    const blocks = picked.map(({ slot, isPast }, idx) => {
      const mm = slot.mm ?? 0;
      const tone: "fuerte" | "suave" | "seco" =
        mm >= 5 ? "fuerte" : mm >= 0.5 ? "suave" : "seco";
      const level =
        tone === "fuerte" ? "Fuerte" : tone === "suave" ? "Suave" : "Seco";
      const solidColor =
        tone === "fuerte"
          ? "#C63622"
          : tone === "suave"
          ? "#D98A16"
          : "#DDD6C8";
      const borderColor =
        tone === "fuerte"
          ? "#C63622"
          : tone === "suave"
          ? "#D98A16"
          : "#C8BFAE";
      return {
        key: `${slot.time}-${idx}`,
        timeLabel: formatHourShort(slot.time),
        isNow: idx === nowIdx,
        isPast,
        mm,
        tone,
        level,
        solidColor,
        borderColor,
      };
    });

    const pastBlocks = blocks.filter((b) => b.isPast);
    const futureBlocks = blocks.filter((b) => !b.isPast);

    const pastHeavy = pastBlocks.filter((b) => b.tone === "fuerte");
    const pastSoft = pastBlocks.filter((b) => b.tone === "suave");
    let pastTone: "fuerte" | "suave" | "seco" = "seco";
    let pastHeadline = "Sin lluvia reciente";
    if (pastHeavy.length > 0) {
      pastTone = "fuerte";
      const peak = pastHeavy.reduce((a, b) => (b.mm > a.mm ? b : a));
      pastHeadline =
        peak.mm >= 1
          ? `Fuerte a las ${peak.timeLabel} (${Math.round(peak.mm)} mm)`
          : `Fuerte a las ${peak.timeLabel}`;
    } else if (pastSoft.length > 0) {
      pastTone = "suave";
      pastHeadline =
        pastSoft.length === 1
          ? `Suave a las ${pastSoft[0].timeLabel}`
          : `Suave (${pastSoft[0].timeLabel.replace(" h", "")}–${pastSoft[pastSoft.length - 1].timeLabel})`;
    } else if (pastBlocks.length >= 2) {
      pastHeadline = `Sin lluvia (${pastBlocks[0].timeLabel.replace(" h", "")}–${pastBlocks[pastBlocks.length - 1].timeLabel})`;
    }

    const futHeavy = futureBlocks.filter((b) => b.tone === "fuerte");
    const futSoft = futureBlocks.filter((b) => b.tone === "suave");
    let futureTone: "fuerte" | "suave" | "seco" = "seco";
    let futureHeadline = "Sin pronóstico horario";
    if (futureBlocks.length > 0) {
      if (futHeavy.length > 0) {
        futureTone = "fuerte";
        futureHeadline =
          futHeavy.length >= 2
            ? `Fuerte entre ${futHeavy[0].timeLabel} y ${futHeavy[futHeavy.length - 1].timeLabel}`
            : `Fuerte a las ${futHeavy[0].timeLabel}`;
      } else if (futSoft.length > 0) {
        futureTone = "suave";
        futureHeadline = `Suave desde las ${futSoft[0].timeLabel}`;
      } else if (futureBlocks.length >= 2) {
        futureHeadline = `Sigue seco (${futureBlocks[0].timeLabel.replace(" h", "")}–${futureBlocks[futureBlocks.length - 1].timeLabel})`;
      } else {
        futureHeadline = "Sin lluvia prevista";
      }
    }

    return {
      blocks,
      pastTone,
      pastHeadline,
      futureTone,
      futureHeadline,
    };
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
      selectedCheckpoint.has_lifeguard === true
        ? "Guardavidas en temporada (confirmar en playa)"
        : selectedCheckpoint.has_lifeguard === false
        ? "Sin servicio de guardavidas"
        : "Sin dato de guardavidas"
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
  const hasTemporalHydroAlert =
    river.risk_level === "peligro" || river.risk_level === "precaucion";
  const temporalHydroText = river.headline || buildHumanSummary(river);
  const hasWarningInSpotReports = spotReportsInfo.reports.some((r) =>
    isWarningReportType(r.report_type)
  );

  const upperRainPhrase =
    river.rain_level === "fuerte"
      ? "Lluvia fuerte en la cuenca alta — mantenerse lejos de la orilla"
      : river.rain_level === "suave"
      ? "Llovió suave en las últimas horas"
      : river.rain_level === "sin_lluvia"
      ? "Sin lluvia registrada en el punto de cuenca"
      : "No pudimos consultar lluvia en vivo";

  const rainBarsActive =
    river.rain_level === "fuerte"
      ? 3
      : river.rain_level === "suave"
      ? 2
      : river.rain_level === "sin_lluvia"
      ? 1
      : 0;
  const rainBarsColor =
    river.rain_level === "fuerte"
      ? "#C63622"
      : river.rain_level === "suave"
      ? "#C97A10"
      : river.rain_level === "sin_lluvia"
      ? "#5B7065"
      : "#DED7C9";
  const rainStatusWord =
    river.rain_level === "fuerte"
      ? "Lluvia fuerte"
      : river.rain_level === "suave"
      ? "Lluvia suave"
      : river.rain_level === "sin_lluvia"
      ? "Sin lluvia modelada"
      : "Sin datos de lluvia";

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
            <div
              className={`hidden shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full border px-3 py-2 text-xs font-semibold shadow-[0_4px_14px_rgba(31,28,26,0.1)] sm:inline-flex ${
                riskMeta.isPreventive
                  ? "border-dashed border-[#D6BC8B] bg-[#FBF6EC] text-[#7A5416]"
                  : "border-[#DED7C9] bg-[#FAF7F1] text-[#1F1C1A]"
              }`}
            >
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
                  : riskMeta.isPreventive
                  ? "border-dashed border-[#D6BC8B] bg-[#FBF6EC] text-[#7A5416]"
                  : "border-[#E6CE9E] bg-[#FBF2E1] text-[#9A5B0A]"
              }`}
            >
              <span className="inline-block text-[10px] font-semibold uppercase tracking-wide">
                {river.risk_level === "peligro"
                  ? "Alerta activa en el cauce · ahora"
                  : riskMeta.isPreventive
                  ? "Aviso preventivo · vigilancia en sierra"
                  : "Precaución activa en el río · ahora"}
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
              {nearbyHazards.map((hz, idx) => (
                <button
                  key={hz.id ?? `${hz.type}-${hz.lat}-${hz.lon}-${idx}`}
                  type="button"
                  onClick={() =>
                    handleFocusHazardPoint({
                      lat: hz.lat,
                      lon: hz.lon,
                      hazardId: hz.id ?? undefined,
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

          {selectedCheckpoint?.nearest_bomberos &&
            (() => {
              const bomberos = selectedCheckpoint.nearest_bomberos;
              const phones = (bomberos.phone ?? "")
                .trim()
                .split(/\s+/)
                .filter(Boolean);
              return (
                <p className="mt-2 text-[11px] text-[#5C554E]">
                  <span className="font-medium text-[#1F1C1A]">
                    {bomberos.name}
                  </span>
                  {bomberos.distance_km != null &&
                    ` (${fmtNum(bomberos.distance_km, 1)} km)`}
                  {phones.length > 0 && (
                    <>
                      {" · "}
                      {phones.map((num, idx) => {
                        const cleanTel = num.replace(/[^\d+]/g, "");
                        return (
                          <span key={`${num}-${idx}`}>
                            {idx > 0 && " / "}
                            <a
                              href={`tel:${cleanTel || num}`}
                              className="font-mono font-semibold text-[#1F1C1A] underline underline-offset-2 hover:text-[#255C42]"
                            >
                              {num}
                            </a>
                          </span>
                        );
                      })}
                    </>
                  )}
                </p>
              );
            })()}

          {spotReportsInfo.reports.length > 0 && (
            <div className="mt-3 space-y-2.5 border-t border-[#DED7C9] pt-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-medium text-[#5C554E]">
                  {hasWarningInSpotReports
                    ? spotReportsInfo.isFallback
                      ? "Avisos temporales en otro sector"
                      : "Avisos temporales en este sector"
                    : spotReportsInfo.isFallback
                    ? "En otros sectores de este río:"
                    : "Reportes recientes"}
                </p>
                {spotReportsInfo.totalCount > 2 && (
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab("recorrido");
                      setTechOpen(true);
                    }}
                    className="text-[11px] font-semibold text-[#5C554E] underline hover:text-[#1F1C1A] cursor-pointer"
                  >
                    Ver los {spotReportsInfo.totalCount} avisos
                  </button>
                )}
              </div>
              {spotReportsInfo.reports.map((rep) => (
                <ReportItem
                  key={rep.id}
                  report={rep}
                  isConfirmed={confirmedReportIds.has(rep.id)}
                  isConfirming={confirmingReportId === rep.id}
                  isOwnReport={ownReportIds.has(rep.id)}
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

          <DisclaimerNotice
            compact
            className="mt-2.5 border-t border-[#DED7C9] pt-2 text-[11px] leading-snug text-[#5C554E]"
          />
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
                {river.valley && (
                  <p className="mt-0.5 text-xs text-[#5C554E]">
                    Valle de {river.valley}
                  </p>
                )}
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
                        const stepIsPreventive =
                          step.level === "precaucion" && riskMeta.isPreventive;
                        const stepHex = stepIsPreventive ? "#C47F17" : step.hex;
                        const stepLabel = stepIsPreventive
                          ? "Aviso preventivo"
                          : step.label;
                        return (
                          <div key={step.level} className="space-y-1.5">
                            <div
                              className="h-2 rounded-full transition-colors"
                              style={{
                                backgroundColor: isCurrent
                                  ? stepHex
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
                              {stepLabel}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <p className="mt-3 font-editorial italic text-xl leading-snug text-[#1F1C1A]">
                    {buildHumanSummary(river)}
                  </p>

                  {(() => {
                    const summaryText = buildHumanSummary(river);
                    const detailTriggers = (
                      river.breakdown?.triggers ?? []
                    ).filter((t) => t.trim() && t.trim() !== summaryText);
                    if (detailTriggers.length === 0) return null;
                    return (
                      <ul className="mt-2 space-y-1 text-xs leading-snug text-[#5C554E]">
                        {detailTriggers.map((trigger, i) => (
                          <li key={i}>{trigger}</li>
                        ))}
                      </ul>
                    );
                  })()}
                </section>

                {/* 2. Unified upper-basin rain (past vs forecast + 6h micro-strip) & local balneario */}
                <section
                  aria-label="Lluvia en la sierra y clima en el balneario"
                  className="space-y-4 border-t border-[#DED7C9] pt-4"
                >
                  <div>
                    <div className="flex flex-wrap items-baseline justify-between gap-1">
                      <p className="text-xs font-semibold text-[#1F1C1A]">
                        Arriba en las sierras
                      </p>
                      <p className="text-[11px] text-[#5C554E]">
                        {headwaterName}
                      </p>
                    </div>

                    {upperRainSummary ? (
                      <div className="mt-2.5 space-y-3">
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          {(
                            [
                              {
                                key: "past",
                                question: "¿Ya llovió arriba?",
                                headline: upperRainSummary.pastHeadline,
                                helper: "Lo que puede traer agua al río.",
                                tone: upperRainSummary.pastTone,
                                dashed: false,
                              },
                              {
                                key: "future",
                                question: "¿Qué viene ahora?",
                                headline: upperRainSummary.futureHeadline,
                                helper: "Pronóstico para las próximas horas.",
                                tone: upperRainSummary.futureTone,
                                dashed: true,
                              },
                            ] as const
                          ).map((card) => {
                            const palette =
                              card.tone === "fuerte"
                                ? {
                                    dot: "#C63622",
                                    bg: "#FCE9E5",
                                    text: "#A62817",
                                    border: "#E9C0B7",
                                  }
                                : card.tone === "suave"
                                ? {
                                    dot: "#D98A16",
                                    bg: "#FBF0DA",
                                    text: "#9A5B0A",
                                    border: "#E6CE9E",
                                  }
                                : {
                                    dot: "#5B7065",
                                    bg: "#EFECE4",
                                    text: "#3E4A43",
                                    border: "#DED7C9",
                                  };
                            return (
                              <div
                                key={card.key}
                                className={`rounded-xl border px-3 py-2.5 ${
                                  card.dashed ? "border-dashed" : ""
                                }`}
                                style={{
                                  backgroundColor: palette.bg,
                                  borderColor: palette.border,
                                }}
                              >
                                <p
                                  className="text-[11px] font-medium uppercase tracking-wide opacity-85"
                                  style={{ color: palette.text }}
                                >
                                  {card.question}
                                </p>
                                <div className="mt-1 flex items-center gap-2">
                                  <span
                                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                                    style={{ backgroundColor: palette.dot }}
                                    aria-hidden="true"
                                  />
                                  <p
                                    className="text-sm font-semibold leading-snug"
                                    style={{ color: palette.text }}
                                  >
                                    {card.headline}
                                  </p>
                                </div>
                                <p className="mt-1 text-[11px] leading-snug text-[#5C554E]">
                                  {card.helper}
                                </p>
                              </div>
                            );
                          })}
                        </div>

                        <div
                          aria-label="Lluvia hora por hora en la sierra"
                          className="grid grid-cols-6 gap-1.5 pt-0.5 text-center"
                        >
                          {upperRainSummary.blocks.map((block) => (
                            <div
                              key={block.key}
                              className="flex flex-col items-center gap-1"
                              title={`${block.timeLabel}: ${block.level}${
                                block.isPast ? " (ya pasó)" : " (pronóstico)"
                              }`}
                            >
                              <span
                                className="h-2.5 w-full rounded-full"
                                style={
                                  block.isPast
                                    ? { backgroundColor: block.solidColor }
                                    : {
                                        border: `1.5px dashed ${block.borderColor}`,
                                        backgroundColor:
                                          block.tone === "fuerte"
                                            ? "rgba(198, 54, 34, 0.16)"
                                            : block.tone === "suave"
                                            ? "rgba(217, 138, 22, 0.16)"
                                            : "rgba(200, 191, 174, 0.22)",
                                      }
                                }
                                aria-hidden="true"
                              />
                              <span
                                className={`text-[11px] tabular-nums ${
                                  block.isNow
                                    ? "font-semibold text-[#255C42]"
                                    : "text-[#5C554E]"
                                }`}
                              >
                                {block.timeLabel}
                              </span>
                              {block.isNow && (
                                <span className="-mt-0.5 text-[10px] font-semibold leading-none text-[#255C42]">
                                  Ahora
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="mt-2.5 flex items-end gap-1.5">
                          <span
                            className="h-2.5 w-3 rounded-xs"
                            style={{
                              backgroundColor:
                                rainBarsActive >= 1 ? rainBarsColor : "#DED7C9",
                            }}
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
                      </>
                    )}
                  </div>

                  <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-[#DED7C9] pt-3">
                    <div>
                      <p className="text-xs font-semibold text-[#1F1C1A]">
                        Acá en el balneario
                      </p>
                      <p className="text-[11px] text-[#5C554E]">
                        {selectedCheckpoint?.name ??
                          river.balneario_ref?.name ??
                          river.name}
                      </p>
                    </div>

                    <div className="flex items-baseline gap-2">
                      <span className="text-2xl font-normal leading-none tracking-tight text-[#1F1C1A] tabular-nums">
                        {(selectedCheckpoint?.temp_c ?? river.balneario_temp_c) !==
                        null
                          ? `${fmtNum(
                              selectedCheckpoint?.temp_c ??
                                river.balneario_temp_c,
                              0
                            )}°`
                          : "—°"}
                      </span>
                      <span className="text-sm font-medium text-[#1F1C1A]">
                        {friendlySkyLabel(
                          selectedCheckpoint?.weather_code ??
                            river.balneario_weather_code
                        )}
                      </span>
                    </div>
                  </div>
                </section>

                {/* 4. Official SMN weather/storm alert & basin context alerts */}
                {river.weather_alert && (
                  <div
                    className={`rounded-xl border px-3.5 py-2.5 text-xs leading-snug ${
                      river.weather_alert.level === "rojo" ||
                      river.weather_alert.level === "naranja"
                        ? "border-[#E9C0B7] bg-[#FCECE8] text-[#B33A22]"
                        : "border-[#E6CE9E] bg-[#FBF2E1] text-[#9A5B0A]"
                    }`}
                  >
                    <p className="font-semibold">
                      Alerta oficial SMN · {river.weather_alert.title}
                    </p>
                    <p className="mt-1 text-[#1F1C1A]">
                      {river.weather_alert.message}{" "}
                      <a
                        href={river.weather_alert.smn_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold underline hover:opacity-80"
                      >
                        Ver alertas SMN
                      </a>
                    </p>
                  </div>
                )}

                {river.basin_context &&
                  (river.basin_context.burned_pct_upper >= 5 ||
                    river.basin_context.burned_ha_3y >= 500) && (
                    <div className="rounded-xl border border-[#E6CE9E] bg-[#FBF2E1] px-3.5 py-2.5 text-xs leading-snug text-[#1F1C1A]">
                      <p className="font-semibold text-[#9A5B0A]">
                        Cuenca afectada por incendios recientes (
                        {fmtNum(river.basin_context.burned_ha_3y, 0)} ha ·{" "}
                        {fmtNum(river.basin_context.burned_pct_upper, 1)}%)
                      </p>
                      <p className="mt-0.5 text-[#5C554E]">
                        El suelo quemado absorbe menos agua: las crecidas bajan
                        más rápido y con ceniza incluso ante lluvias moderadas.
                      </p>
                    </div>
                  )}

                {river.basin_context &&
                  (river.basin_context.lightning_jump ||
                    (river.basin_context.glm_flashes_15m ?? 0) >= 15 ||
                    river.basin_context.convective_environment) && (
                    <div className="rounded-xl border border-[#E6CE9E] bg-[#FBF2E1]/80 px-3.5 py-2.5 text-xs leading-snug text-[#1F1C1A]">
                      <p className="font-semibold text-[#9A5B0A]">
                        {river.basin_context.lightning_jump ||
                        (river.basin_context.glm_flashes_15m ?? 0) >= 15
                          ? `Actividad eléctrica en cabecera (${river.basin_context.glm_flashes_15m ?? 0} rayos/15 min · GOES-19)`
                          : "Inestabilidad convectiva alta en las sierras"}
                      </p>
                      <p className="mt-0.5 text-[#5C554E]">
                        Condiciones favorables para tormentas aisladas y
                        chaparrones intensos en la cuenca alta.
                      </p>
                    </div>
                  )}

                {(() => {
                  const routeAlerts = river.route_alerts ?? [];
                  const vialidadSource = (river.sources_status ?? []).find(
                    (s) => /vialidad/i.test(s.name)
                  );
                  const vialidadUnavailable =
                    river.risk_level === "sin_datos" ||
                    vialidadSource?.status === "unavailable";
                  const coverageNote =
                    routeAlerts.find((ra) => ra.coverage_note)?.coverage_note ||
                    "Vialidad Nacional cubre únicamente rutas nacionales (RN); no incluye rutas provinciales (RP).";

                  if (routeAlerts.length > 0) {
                    return (
                      <div className="rounded-xl border border-[#E9C0B7] bg-[#FCECE8]/80 px-3.5 py-2.5 text-xs leading-snug text-[#1F1C1A]">
                        <p className="font-semibold text-[#B33A22]">
                          Aviso en rutas de acceso (Vialidad Nacional)
                        </p>
                        <ul className="mt-1 space-y-1">
                          {routeAlerts.slice(0, 3).map((ra, idx) => (
                            <li key={idx} className="text-[#1F1C1A]">
                              <span className="font-semibold">{ra.route}</span>
                              {ra.stretch ? ` (${ra.stretch})` : ""}: {ra.status}
                              {ra.notes ? ` — ${ra.notes}` : ""}
                            </li>
                          ))}
                        </ul>
                        <p className="mt-1.5 text-[11px] text-[#5C554E]">
                          {coverageNote}
                        </p>
                      </div>
                    );
                  }

                  return (
                    <div className="rounded-xl border border-[#DED7C9] bg-[#F6F2EA] px-3.5 py-2 text-[11px] leading-snug text-[#5C554E]">
                      <span className="font-semibold text-[#1F1C1A]">
                        Rutas de acceso (Vialidad Nacional):
                      </span>{" "}
                      {vialidadUnavailable
                        ? "estado en vivo no disponible. "
                        : "sin cortes reportados en rutas nacionales (RN). "}
                      {coverageNote}
                    </div>
                  );
                })()}

                {/* 5. Honest sensor availability & freshness */}
                <div className="space-y-2 border-t border-[#DED7C9] pt-4 text-xs text-[#1F1C1A]">
                  {!river.has_level_sensor ? (
                    <div className="flex items-start gap-2 text-[#5C554E]">
                      <Activity
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#5C554E]"
                        aria-hidden="true"
                      />
                      <p className="leading-snug">
                        Este río no tiene medidor de altura en vivo; el aviso se
                        basa en alertas SMN, lluvia y reportes.
                      </p>
                    </div>
                  ) : (
                    (() => {
                      const pg = river.primary_gauge;
                      const st = pg?.status ?? river.ina_sensor?.status ?? "unavailable";
                      const stName = pg?.name ?? river.ina_sensor?.station ?? "cuenca";
                      const stVal = pg ? pg.value_m : river.ina_sensor?.value ?? null;
                      const stUnit = pg?.unit ?? river.ina_sensor?.unit ?? "m";
                      const stDelta = pg ? pg.delta_3h ?? null : river.ina_sensor?.delta_3h ?? null;
                      const stUpd = pg?.updated_at ?? river.ina_sensor?.updated_at ?? null;
                      const stQ = pg?.discharge_ls;
                      return (
                        <div className="space-y-1.5">
                          <div className="flex items-start gap-2">
                            <Activity
                              className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                                st === "live"
                                  ? "text-[#255C42]"
                                  : st === "stale"
                                  ? "text-[#9A5B0A]"
                                  : "text-[#B33A22]"
                              }`}
                              aria-hidden="true"
                            />
                            <p className="leading-snug">
                              {st === "unavailable" ? (
                                <span>
                                  <span className="font-semibold">
                                    Medidor ({stName}):
                                  </span>{" "}
                                  sin lectura reciente
                                </span>
                              ) : (
                                <>
                                  <span className="font-semibold">
                                    Medidor en {stName}
                                    {st === "stale" ? " (demorado)" : ""}:
                                  </span>{" "}
                                  {stVal !== null
                                    ? `${fmtNum(stVal, 2)} ${stUnit}`
                                    : "sin dato"}
                                  {stQ != null &&
                                    stQ > 0 &&
                                    ` · ${formatDischargeM3s(stQ)}`}
                                  {stDelta !== null &&
                                    ` · ${sensorTrendText(stDelta)} (${
                                      stDelta >= 0 ? "+" : ""
                                    }${fmtNum(stDelta, 2)} m/3h)`}
                                  {stUpd && ` · ${formatRelativeTime(stUpd)}`}
                                </>
                              )}
                            </p>
                          </div>

                          {(river.gauges?.length ?? 0) > 1 && (
                            <div className="flex flex-wrap gap-1.5 pl-5.5">
                              {river.gauges!
                                .filter((g) => g.code !== pg?.code && g.status !== "unavailable")
                                .slice(0, 4)
                                .map((g) => (
                                  <span
                                    key={g.code}
                                    className="rounded-full border border-[#DED7C9] bg-[#F6F2EA] px-2 py-0.5 text-[11px] text-[#5C554E] tabular-nums"
                                  >
                                    {g.name}:{" "}
                                    <strong className="font-semibold text-[#1F1C1A]">
                                      {fmtNum(g.value_m, 2)} m
                                    </strong>
                                    {g.official_level && g.official_level !== "NORMAL"
                                      ? ` (${g.official_level})`
                                      : ""}
                                  </span>
                                ))}
                            </div>
                          )}
                        </div>
                      );
                    })()
                  )}

                  {river.ina_sensor?.rain_status === "live" &&
                    river.ina_sensor.rain_3h_mm != null && (
                      <p className="pl-5.5 text-[11px] text-[#5C554E]">
                        Pluviómetro en sierra ({river.ina_sensor.rain_station || "cuenca"}):{" "}
                        {fmtNum(river.ina_sensor.rain_3h_mm, 1)} mm en 3 h
                        {river.ina_sensor.rain_updated_at &&
                          ` · ${formatRelativeTime(
                            river.ina_sensor.rain_updated_at
                          )}`}
                      </p>
                    )}
                </div>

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
                          {src.updated_at && (
                            <span>· {formatRelativeTime(src.updated_at)}</span>
                          )}
                        </span>
                      ))}
                    </div>

                    <div className="grid grid-cols-2 gap-x-4 gap-y-2 font-mono tabular-nums">
                      <div className="border-b border-[#DED7C9] pb-1.5">
                        <div className="font-sans text-[11px] text-[#5C554E]">
                          Lluvia cuenca alta (3h / 12h / 24h)
                        </div>
                        <div className="font-semibold">
                          {fmtNum(river.rain_upper_3h_mm)} /{" "}
                          {fmtNum(river.rain_upper_12h_mm)} /{" "}
                          {fmtNum(river.rain_upper_24h_mm)} mm
                        </div>
                      </div>
                      <div className="border-b border-[#DED7C9] pb-1.5">
                        <div className="font-sans text-[11px] text-[#5C554E]">
                          Sensor primario
                        </div>
                        <div className="font-semibold">
                          {river.primary_gauge?.value_m != null
                            ? `${fmtNum(river.primary_gauge.value_m, 2)} m`
                            : river.ina_sensor?.value != null
                            ? `${river.ina_sensor.value} ${river.ina_sensor.unit}`
                            : "Sin lectura"}
                        </div>
                      </div>
                      {river.basin_context && (
                        <>
                          <div className="border-b border-[#DED7C9] pb-1.5">
                            <div className="font-sans text-[11px] text-[#5C554E]">
                              Satélite GOES-19 / WRF 4km
                            </div>
                            <div className="font-semibold">
                              {fmtNum(river.basin_context.sat_rain_3h_mm)} mm /{" "}
                              {fmtNum(river.basin_context.wrf_next_3h_mm)} mm
                            </div>
                          </div>
                          <div className="border-b border-[#DED7C9] pb-1.5">
                            <div className="font-sans text-[11px] text-[#5C554E]">
                              Ensamble P90 (3h) / CAPE
                            </div>
                            <div className="font-semibold">
                              {fmtNum(river.basin_context.ensemble_p90_3h_mm)} mm /{" "}
                              {fmtNum(river.basin_context.cape_max_6h, 0)} J/kg
                            </div>
                          </div>
                        </>
                      )}
                    </div>

                    {river.matteo_community && river.matteo_community.reports_48h_count > 0 && (
                      <p className="rounded-lg border border-[#DED7C9] bg-[#F6F2EA] px-2.5 py-2 text-[11px] text-[#5C554E]">
                        <span className="font-semibold text-[#1F1C1A]">
                          Proyecto MATTEO (últimas 48 h):
                        </span>{" "}
                        {river.matteo_community.reports_48h_count} reportes comunitarios
                        {river.matteo_community.max_rain_mm != null &&
                          ` · máx. ${fmtNum(river.matteo_community.max_rain_mm, 1)} mm (${
                            river.matteo_community.max_rain_station || "sierra"
                          })`}
                        {river.matteo_community.hail_reported &&
                          ` · granizo reportado en ${river.matteo_community.hail_stations.join(", ")}`}
                      </p>
                    )}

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

                <section
                  aria-labelledby="natural-cues-heading"
                  className="border-t border-[#DED7C9] pt-5"
                >
                  <h3
                    id="natural-cues-heading"
                    className="text-sm font-semibold text-[#1F1C1A]"
                  >
                    Cómo detectar una crecida en la orilla
                  </h3>
                  <ul className="mt-2 list-disc space-y-1 pl-4 text-xs leading-relaxed text-[#5C554E]">
                    <li>
                      Salí del cauce si el agua cambia rápido a color marrón o
                      turbio, trae espuma, hojas o ramas, o escuchás ruido sordo
                      aguas arriba.
                    </li>
                    <li>
                      Las crecientes también pueden llegar sin lluvia local por
                      tormentas en las sierras altas o apertura de compuertas en
                      diques.
                    </li>
                    <li>
                      Emergencias:{" "}
                      <a
                        href="tel:911"
                        className="font-mono font-semibold text-[#1F1C1A] underline underline-offset-2 hover:text-[#255C42]"
                      >
                        911
                      </a>{" "}
                      · Defensa Civil{" "}
                      <a
                        href="tel:103"
                        className="font-mono font-semibold text-[#1F1C1A] underline underline-offset-2 hover:text-[#255C42]"
                      >
                        103
                      </a>{" "}
                      · Bomberos{" "}
                      <a
                        href="tel:100"
                        className="font-mono font-semibold text-[#1F1C1A] underline underline-offset-2 hover:text-[#255C42]"
                      >
                        100
                      </a>
                      .
                    </li>
                  </ul>
                </section>
              </div>
            )}

            <DisclaimerNotice className="mt-5 border-t border-[#DED7C9] pt-4 text-xs leading-relaxed text-[#5C554E]" />
          </aside>
        </div>
      )}

      {/* 2-tap Report Modal */}
      <ReportModal
        open={reportModalOpen}
        riverSlug={river.slug}
        riverName={river.name}
        riverRiskLevel={river.risk_level}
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
