"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Clock,
  CloudRain,
  LifeBuoy,
  Map as MapIcon,
  MessageSquarePlus,
  RefreshCw,
  Route,
  Satellite,
  ShieldAlert,
  Signal,
  SignalZero,
  Sun,
  X,
} from "lucide-react";
import BasinProfileChart from "@/components/BasinProfileChart";
import ReportItem from "@/components/ReportItem";
import ReportModal from "@/components/ReportModal";
import RiverMap from "@/components/RiverMap";
import RiverRouteTimeline from "@/components/RiverRouteTimeline";
import {
  ApiError,
  confirmReport,
  fmtNum,
  formatCellSignal,
  formatClockTime,
  formatFloodEtaWindow,
  formatRelativeTime,
  getRiverDetail,
  RISK_META,
  SAFETY_NOTICE,
  weatherCodeToLabel,
  type Report,
  type RiverDetail,
} from "@/lib/api";

const DETAIL_ERROR_MSG =
  "No pudimos cargar los datos de este río. Verificá tu conexión o volvé al radar.";

function sourcePillClass(status: string): string {
  if (status === "live") {
    return "border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]";
  }
  if (status === "stale") {
    return "border-[#FDE68A] bg-[#FFFBEB] text-[#B45309]";
  }
  return "border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]";
}

function sourceStatusText(status: string): string {
  if (status === "live") return "En línea";
  if (status === "stale") return "Demorado";
  return "No disponible";
}

function RiverDetailContent() {
  const params = useParams<{ slug: string }>();
  const slug = typeof params?.slug === "string" ? params.slug : "";

  const [river, setRiver] = useState<RiverDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [mobileTab, setMobileTab] = useState<"mapa" | "ruta">("ruta");
  const [selectedCheckpointId, setSelectedCheckpointId] = useState<
    string | null
  >(null);
  const [zoomTrigger, setZoomTrigger] = useState(0);
  const [showBreakdown, setShowBreakdown] = useState(false);

  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [reportModalCheckpointId, setReportModalCheckpointId] = useState<
    string | null
  >(null);

  const [confirmingReportId, setConfirmingReportId] = useState<string | null>(
    null
  );
  // shortcut: confirmedReportIds kept in memory only (resets on reload); persist in localStorage if needed
  const [confirmedReportIds, setConfirmedReportIds] = useState<Set<string>>(
    () => new Set()
  );
  const [fetchedAtMs, setFetchedAtMs] = useState<number>(0);

  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null);

  const applyRiverDetail = (data: RiverDetail) => {
    setRiver(data);
    setFetchedAtMs(Date.now());
    setError(null);
    setSelectedCheckpointId((prev) =>
      prev && data.checkpoints.some((c) => c.id === prev) ? prev : null
    );
  };

  useEffect(() => {
    if (!slug) return;
    let cancelled = false;
    getRiverDetail(slug)
      .then((data) => {
        if (!cancelled) applyRiverDetail(data);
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
  }, [slug]);

  const handleRefresh = async (isRetry = false) => {
    if (!slug) return;
    if (isRetry) setLoading(true);
    else setRefreshing(true);
    setError(null);
    try {
      const data = await getRiverDetail(slug);
      applyRiverDetail(data);
    } catch {
      setError(DETAIL_ERROR_MSG);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const selectedCheckpoint = useMemo(() => {
    if (!river || !selectedCheckpointId) return null;
    return (
      river.checkpoints.find((cp) => cp.id === selectedCheckpointId) ?? null
    );
  }, [river, selectedCheckpointId]);

  const handleSelectCheckpoint = (id: string) => {
    setSelectedCheckpointId(id);
    setZoomTrigger((n) => n + 1);
  };

  const handleZoomToCheckpointOnMap = (id: string) => {
    setSelectedCheckpointId(id);
    setZoomTrigger((n) => n + 1);
    setMobileTab("mapa");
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
      "Reporte publicado. Gracias por avisar a quienes van al río."
    );
    void handleRefresh(false);
  };

  const handleConfirmReport = async (reportId: string) => {
    if (confirmingReportId || confirmedReportIds.has(reportId)) return;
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
        setFeedbackNotice("Ya confirmaste este reporte");
      } else {
        setFeedbackNotice(
          "No pudimos confirmar el reporte ahora. Probá de nuevo en unos segundos."
        );
      }
    } finally {
      setConfirmingReportId(null);
    }
  };

  const riskMeta = river ? RISK_META[river.risk_level] ?? RISK_META.sin_datos : null;
  const isNoData = river?.risk_level === "sin_datos";

  const hourlyBars = useMemo(() => {
    const raw = (river?.hourly_rain_upper ?? []).slice(-24);
    if (raw.length === 0) return [];
    const refMs = fetchedAtMs;
    const maxMm = Math.max(1, ...raw.map((h) => h.mm));
    return raw.map((slot) => {
      const tMs = new Date(slot.time).getTime();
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

  return (
    <div className="flex min-h-screen flex-col bg-[#F6F7F4]">
      {/* Sticky top bar (compact on mobile) */}
      <header className="sticky top-0 z-30 border-b border-[#E2E6DF] bg-white">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2 px-3 py-2 sm:px-6 sm:py-2.5">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <Link
              href="/"
              className="inline-flex items-center gap-1 rounded-lg border border-[#E2E6DF] bg-[#F6F7F4] px-2.5 py-1.5 text-xs font-semibold text-[#14212B] hover:border-[#14212B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Radar</span>
            </Link>

            <div className="min-w-0 flex items-center gap-2">
              <h1 className="truncate text-sm font-bold text-[#14212B] sm:text-lg">
                {river
                  ? river.name
                  : error
                  ? "Río no disponible"
                  : "Cargando río…"}
              </h1>
              {river && (
                <span className="hidden rounded bg-[#EEF0EB] px-2 py-0.5 text-[11px] font-semibold text-[#52626D] sm:inline">
                  {river.valley}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            {river && riskMeta && (
              <span
                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-bold sm:px-2.5 sm:text-xs ${riskMeta.pillClass}`}
              >
                {isNoData ? (
                  <>
                    <AlertTriangle
                      className="h-3.5 w-3.5 shrink-0"
                      aria-hidden="true"
                    />
                    <span>{riskMeta.label}</span>
                  </>
                ) : (
                  <>
                    <span className="font-mono tabular-nums">
                      IRC {fmtNum(river.irc_score, 0)}
                    </span>
                    <span>·</span>
                    <span>{riskMeta.label}</span>
                  </>
                )}
              </span>
            )}

            <button
              type="button"
              onClick={() => void handleRefresh(false)}
              disabled={refreshing || loading}
              aria-label="Actualizar río"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E6DF] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#14212B] hover:border-[#14212B] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490] disabled:opacity-60"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  refreshing ? "animate-spin motion-reduce:animate-none" : ""
                }`}
                aria-hidden="true"
              />
              <span className="hidden sm:inline">
                {refreshing ? "Actualizando…" : "Actualizar"}
              </span>
            </button>

            {river && (
              <button
                type="button"
                onClick={() => handleOpenReport(selectedCheckpointId)}
                className={`items-center gap-1.5 rounded-lg bg-[#14212B] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#1E3140] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490] sm:px-3 ${
                  mobileTab === "mapa" ? "inline-flex" : "hidden sm:inline-flex"
                }`}
              >
                <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="sm:hidden">Reportar</span>
                <span className="hidden sm:inline">Reportar ahora</span>
              </button>
            )}
          </div>
        </div>

        {/* Calm safety notice */}
        <div className="border-t border-[#E2E6DF] bg-[#F6F7F4]">
          <div className="mx-auto flex max-w-[1440px] items-start gap-2 px-3 py-1.5 text-[11px] text-[#52626D] sm:items-center sm:px-6 sm:text-xs">
            <ShieldAlert
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0E7490] sm:mt-0"
              aria-hidden="true"
            />
            <p className="leading-snug">{SAFETY_NOTICE}</p>
          </div>
        </div>

        {/* Mobile Mapa / Ruta segmented toggle */}
        {river && (
          <div className="border-t border-[#E2E6DF] bg-white px-3 py-1.5 lg:hidden">
            <div
              role="group"
              aria-label="Cambiar entre mapa y ruta fluvial"
              className="grid grid-cols-2 gap-1 rounded-lg border border-[#E2E6DF] bg-[#EEF0EB] p-0.5"
            >
              <button
                type="button"
                aria-pressed={mobileTab === "mapa"}
                onClick={() => setMobileTab("mapa")}
                className={`inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-bold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490] ${
                  mobileTab === "mapa"
                    ? "bg-white text-[#14212B] shadow-xs"
                    : "text-[#52626D]"
                }`}
              >
                <MapIcon className="h-3.5 w-3.5" aria-hidden="true" />
                Mapa
              </button>
              <button
                type="button"
                aria-pressed={mobileTab === "ruta"}
                onClick={() => setMobileTab("ruta")}
                className={`inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-bold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490] ${
                  mobileTab === "ruta"
                    ? "bg-white text-[#14212B] shadow-xs"
                    : "text-[#52626D]"
                }`}
              >
                <Route className="h-3.5 w-3.5" aria-hidden="true" />
                Ruta ({river.checkpoints.length})
              </button>
            </div>
          </div>
        )}
      </header>

      <main
        id="main-content"
        className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-4 sm:px-6"
      >
        {/* Feedback toast inline */}
        {feedbackNotice && (
          <div
            role="status"
            aria-live="polite"
            className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-3.5 py-2 text-xs font-semibold text-[#047857]"
          >
            <span>{feedbackNotice}</span>
            <button
              type="button"
              onClick={() => setFeedbackNotice(null)}
              aria-label="Descartar aviso"
              className="rounded p-1.5 hover:bg-white/60 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {error && (
          <div
            role="alert"
            aria-live="polite"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-4 text-sm text-[#B91C1C]"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle
                className="mt-0.5 h-5 w-5 shrink-0"
                aria-hidden="true"
              />
              <div>
                <p className="font-semibold">No se pudo cargar el río</p>
                <p className="mt-0.5 text-xs text-[#991B1B]">{error}</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Link
                href="/"
                className="rounded-lg border border-[#FECACA] bg-white px-3 py-1.5 text-xs font-semibold text-[#B91C1C] hover:bg-[#FEF2F2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#DC2626]"
              >
                Volver al radar
              </Link>
              <button
                type="button"
                onClick={() => void handleRefresh(true)}
                className="rounded-lg bg-[#DC2626] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#B91C1C] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]"
              >
                Reintentar
              </button>
            </div>
          </div>
        )}

        {loading && !river && (
          <div
            aria-label="Cargando detalle del río…"
            className="flex flex-col gap-5 lg:flex-row"
          >
            <div className="h-[400px] w-full animate-pulse motion-reduce:animate-none rounded-xl border border-[#E2E6DF] bg-[#EEF0EB] lg:w-[60%] lg:h-[620px]" />
            <div className="w-full space-y-4 lg:w-[40%]">
              <div className="h-44 animate-pulse motion-reduce:animate-none rounded-xl border border-[#E2E6DF] bg-white" />
              <div className="h-52 animate-pulse motion-reduce:animate-none rounded-xl border border-[#E2E6DF] bg-white" />
              <div className="h-64 animate-pulse motion-reduce:animate-none rounded-xl border border-[#E2E6DF] bg-white" />
            </div>
          </div>
        )}

        {river && riskMeta && (
          <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
            {/* LEFT 60%: Sticky MapLibre map (desktop always visible, mobile toggled) */}
            <div
              className={`lg:sticky lg:top-[6.75rem] lg:block lg:w-[60%] ${
                mobileTab === "mapa" ? "block" : "hidden"
              }`}
            >
              <RiverMap
                mode="detail"
                river={river}
                selectedCheckpointId={selectedCheckpointId}
                onSelectCheckpoint={handleSelectCheckpoint}
                zoomTrigger={zoomTrigger}
                className="h-[calc(100vh-14.5rem)] min-h-[380px] lg:h-[calc(100vh-8.25rem)]"
              />

              {/* Selected Checkpoint compact bar under map on mobile Mapa view */}
              {selectedCheckpoint && (
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#0E7490] bg-white px-3.5 py-2.5 text-xs lg:hidden">
                  <div className="min-w-0">
                    <div className="font-bold text-[#14212B]">
                      {selectedCheckpoint.name}
                    </div>
                    <div className="font-mono text-[11px] text-[#52626D] tabular-nums">
                      km {fmtNum(selectedCheckpoint.km_downstream)} ·{" "}
                      {fmtNum(selectedCheckpoint.elevation_m, 0)} m
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setMobileTab("ruta")}
                      className="rounded-lg border border-[#E2E6DF] bg-[#F6F7F4] px-2.5 py-1.5 font-semibold text-[#14212B] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]"
                    >
                      Ver ficha
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenReport(selectedCheckpoint.id)}
                      className="rounded-lg bg-[#14212B] px-2.5 py-1.5 font-semibold text-white cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]"
                    >
                      Reportar
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* RIGHT 40%: Scrollable Diagnostics, Profile, Checkpoint Drawer & Waze Fluvial Route */}
            <div
              className={`w-full space-y-4 pb-24 lg:block lg:w-[40%] lg:pb-8 ${
                mobileTab === "ruta" ? "block" : "hidden"
              }`}
            >
              {/* IRC Diagnostic Header */}
              <section
                aria-label="Diagnóstico hidrológico"
                className="rounded-xl border border-[#E2E6DF] bg-white p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="font-mono text-[11px] text-[#52626D] tabular-nums">
                      {fmtNum(river.length_km)} km · −
                      {fmtNum(river.elevation_drop_m, 0)} m de desnivel ·{" "}
                      {river.valley}
                    </div>
                    <p className="mt-1 text-base font-bold leading-snug text-[#14212B]">
                      {river.headline}
                    </p>
                  </div>
                </div>

                {isNoData && (
                  <div className="mt-3 flex items-start gap-2 rounded-lg border border-[#CBD5E1] bg-[#F1F5F9] px-3 py-2.5 text-xs font-semibold text-[#334155]">
                    <AlertTriangle
                      className="mt-0.5 h-4 w-4 shrink-0 text-[#475569]"
                      aria-hidden="true"
                    />
                    <span>
                      Sin datos en vivo de lluvia ni sensores: no asumir cauce
                      seguro
                    </span>
                  </div>
                )}

                {/* Flood ETA banner */}
                {river.flood_eta?.active && (
                  <div
                    className={`mt-3 flex items-start gap-2 rounded-lg border px-3 py-2.5 text-xs font-semibold ${
                      river.risk_level === "peligro"
                        ? "border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]"
                        : "border-[#FDE68A] bg-[#FFFBEB] text-[#B45309]"
                    }`}
                  >
                    <AlertTriangle
                      className="mt-0.5 h-4 w-4 shrink-0"
                      aria-hidden="true"
                    />
                    <div>
                      <p>{river.flood_eta.message}</p>
                      {etaWindow && (
                        <p className="mt-0.5 font-mono text-[11px] tabular-nums">
                          Tiempo de tránsito estimado: {etaWindow}
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {/* Balneario vs Cuenca Alta + INA sensor */}
                <div className="mt-3 grid grid-cols-1 gap-2 rounded-lg border border-[#E2E6DF] bg-[#F6F7F4] p-3 sm:grid-cols-2">
                  <div className="flex items-start gap-2">
                    <Sun
                      className="mt-0.5 h-4 w-4 shrink-0 text-[#D97706]"
                      aria-hidden="true"
                    />
                    <div className="text-xs">
                      <div className="text-[11px] font-medium text-[#52626D]">
                        En {river.balneario_ref.name}
                      </div>
                      <div className="font-semibold text-[#14212B] tabular-nums">
                        {river.balneario_temp_c !== null
                          ? `${fmtNum(river.balneario_temp_c, 0)}°C`
                          : "—°C"}{" "}
                        · {weatherCodeToLabel(river.balneario_weather_code)}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-start gap-2 border-t border-[#E2E6DF] pt-2 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-3">
                    <CloudRain
                      className="mt-0.5 h-4 w-4 shrink-0 text-[#0E7490]"
                      aria-hidden="true"
                    />
                    <div className="text-xs">
                      <div className="text-[11px] font-medium text-[#52626D]">
                        Cuenca alta ({river.headwater.name})
                      </div>
                      <div className="font-mono font-semibold text-[#14212B] tabular-nums">
                        3h: {fmtNum(river.rain_upper_3h_mm)} mm · 12h:{" "}
                        {fmtNum(river.rain_upper_12h_mm)} mm
                      </div>
                      <div className="font-mono text-[11px] text-[#52626D] tabular-nums">
                        24h: {fmtNum(river.rain_upper_24h_mm)} mm
                      </div>
                    </div>
                  </div>
                </div>

                {/* INA sensor strip */}
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2E6DF] bg-white px-3 py-2 text-xs">
                  <div className="flex items-center gap-2">
                    <Activity
                      className="h-3.5 w-3.5 text-[#0E7490]"
                      aria-hidden="true"
                    />
                    {river.ina_sensor ? (
                      <span>
                        <span className="font-semibold text-[#14212B]">
                          INA {river.ina_sensor.station}:
                        </span>{" "}
                        <span className="font-mono font-bold text-[#14212B] tabular-nums">
                          {river.ina_sensor.value !== null
                            ? `${river.ina_sensor.value} ${river.ina_sensor.unit}`
                            : "Sin lectura"}
                        </span>
                        {river.ina_sensor.delta_3h !== null && (
                          <span className="ml-1.5 font-mono text-[11px] text-[#52626D] tabular-nums">
                            ({river.ina_sensor.delta_3h >= 0 ? "+" : ""}
                            {fmtNum(river.ina_sensor.delta_3h, 2)}{" "}
                            {river.ina_sensor.unit}/3h)
                          </span>
                        )}
                      </span>
                    ) : (
                      <span className="text-[#52626D]">
                        Sin estación telemétrica INA directa en este tramo
                      </span>
                    )}
                  </div>
                  {river.ina_sensor && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-[#52626D]">
                      <Clock className="h-3 w-3" aria-hidden="true" />
                      {formatRelativeTime(river.ina_sensor.updated_at)}
                    </span>
                  )}
                </div>

                {/* Hourly upper-basin rain mini bars (observed vs forecasted) */}
                {hourlyBars.length > 0 && (
                  <div className="mt-3 border-t border-[#EEF0EB] pt-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#52626D]">
                      <span className="font-semibold text-[#14212B]">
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
                      )} milímetros por hora. Barras sólidas son observadas y barras punteadas son pronosticadas.`}
                      className="mt-1.5 flex h-11 items-end gap-0.5"
                    >
                      {hourlyBars.map(({ slot, isForecast, pct }) => {
                        const titleText = `${formatClockTime(slot.time)}: ${fmtNum(
                          slot.mm
                        )} mm (${isForecast ? "pronosticado" : "observado"})`;
                        const solidColor =
                          slot.mm >= 10
                            ? "#DC2626"
                            : slot.mm >= 3
                            ? "#0E7490"
                            : slot.mm > 0
                            ? "#38BDF8"
                            : "#E2E6DF";
                        return (
                          <div
                            key={slot.time}
                            title={titleText}
                            className={`flex-1 rounded-t-xs transition-[height,background-color] ${
                              isForecast
                                ? "border border-dashed border-[#0E7490] bg-[#E0F2FE]"
                                : ""
                            }`}
                            style={{
                              height: `${pct}%`,
                              ...(isForecast ? {} : { backgroundColor: solidColor }),
                            }}
                          />
                        );
                      })}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[10px] text-[#52626D]">
                      <span className="inline-flex items-center gap-1">
                        <span className="inline-block h-2.5 w-2.5 rounded-xs bg-[#0E7490]" />
                        Observada
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="inline-block h-2.5 w-2.5 rounded-xs border border-dashed border-[#0E7490] bg-[#E0F2FE]" />
                        Próx. horas pronosticadas
                      </span>
                    </div>
                  </div>
                )}

                {/* Expandable "¿Cómo se calculó?" */}
                <div className="mt-3 border-t border-[#EEF0EB] pt-2.5">
                  <button
                    type="button"
                    aria-expanded={showBreakdown}
                    onClick={() => setShowBreakdown((v) => !v)}
                    className="flex w-full items-center justify-between rounded-lg bg-[#F6F7F4] px-3 py-2 text-xs font-semibold text-[#14212B] hover:bg-[#EEF0EB] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]"
                  >
                    <span>
                      ¿Cómo se calculó el IRC ({fmtNum(river.irc_score, 0)}/100)?
                    </span>
                    {showBreakdown ? (
                      <ChevronUp className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>

                  {showBreakdown && (
                    <div className="mt-2.5 space-y-3 rounded-lg border border-[#E2E6DF] bg-[#F6F7F4] p-3 text-xs">
                      <div className="grid grid-cols-2 gap-2 font-mono tabular-nums">
                        <div className="rounded bg-white p-2 border border-[#E2E6DF]">
                          <div className="font-sans text-[11px] text-[#52626D]">
                            Lluvia cuenca
                          </div>
                          <div className="font-bold text-[#14212B]">
                            {fmtNum(river.breakdown.rain_score)}
                            {river.breakdown.weights_used?.rain !== undefined && (
                              <span className="ml-1 text-[10px] font-normal text-[#52626D]">
                                (×{river.breakdown.weights_used.rain})
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="rounded bg-white p-2 border border-[#E2E6DF]">
                          <div className="font-sans text-[11px] text-[#52626D]">
                            Sensor INA
                          </div>
                          <div className="font-bold text-[#14212B]">
                            {fmtNum(river.breakdown.sensor_score)}
                            {river.breakdown.weights_used?.sensor !== undefined && (
                              <span className="ml-1 text-[10px] font-normal text-[#52626D]">
                                (×{river.breakdown.weights_used.sensor})
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="rounded bg-white p-2 border border-[#E2E6DF]">
                          <div className="font-sans text-[11px] text-[#52626D]">
                            Modelo GloFAS
                          </div>
                          <div className="font-bold text-[#14212B]">
                            {fmtNum(river.breakdown.glofas_score)}
                            {river.breakdown.weights_used?.glofas !== undefined && (
                              <span className="ml-1 text-[10px] font-normal text-[#52626D]">
                                (×{river.breakdown.weights_used.glofas})
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="rounded bg-white p-2 border border-[#E2E6DF]">
                          <div className="font-sans text-[11px] text-[#52626D]">
                            Reportes
                          </div>
                          <div className="font-bold text-[#14212B]">
                            {fmtNum(river.breakdown.reports_score)}
                            {river.breakdown.weights_used?.reports !== undefined && (
                              <span className="ml-1 text-[10px] font-normal text-[#52626D]">
                                (×{river.breakdown.weights_used.reports})
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-2 font-mono text-[11px] text-[#52626D] tabular-nums">
                        <span className="rounded border border-[#E2E6DF] bg-white px-2 py-0.5">
                          Suelo: ×{fmtNum(river.breakdown.soil_multiplier, 2)}
                        </span>
                        <span className="rounded border border-[#E2E6DF] bg-white px-2 py-0.5">
                          Pendiente: ×
                          {fmtNum(river.breakdown.slope_multiplier, 2)}
                        </span>
                      </div>

                      {river.breakdown.explanation_bullets?.length > 0 && (
                        <ul className="list-disc space-y-1 pl-4 text-[#14212B]">
                          {river.breakdown.explanation_bullets.map((bullet, i) => (
                            <li key={i} className="leading-snug">
                              {bullet}
                            </li>
                          ))}
                        </ul>
                      )}

                      {river.sources_status?.length > 0 && (
                        <div className="border-t border-[#E2E6DF] pt-2">
                          <div className="mb-1.5 text-[11px] font-semibold text-[#52626D]">
                            Estado de fuentes
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {river.sources_status.map((src) => (
                              <span
                                key={src.name}
                                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${sourcePillClass(
                                  src.status
                                )}`}
                              >
                                <span>{src.name}:</span>
                                <span>{sourceStatusText(src.status)}</span>
                                {src.updated_at && (
                                  <span className="opacity-85">
                                    ({formatRelativeTime(src.updated_at)})
                                  </span>
                                )}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </section>

              {/* Selected Checkpoint Detail Drawer/Panel */}
              {selectedCheckpoint && (
                <section
                  aria-label={`Detalle de ${selectedCheckpoint.name}`}
                  className="rounded-xl border-2 border-[#0E7490] bg-white p-4 shadow-sm"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-mono text-[11px] font-semibold text-[#0E7490] tabular-nums">
                        Balneario seleccionado · km{" "}
                        {fmtNum(selectedCheckpoint.km_downstream)} ·{" "}
                        {fmtNum(selectedCheckpoint.elevation_m, 0)} m s.n.m.
                      </div>
                      <h2 className="mt-0.5 text-base font-bold text-[#14212B]">
                        {selectedCheckpoint.name}
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedCheckpointId(null)}
                      aria-label="Cerrar detalle del balneario"
                      className="rounded-lg border border-[#E2E6DF] p-1.5 text-[#52626D] hover:bg-[#F6F7F4] hover:text-[#14212B] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>

                  {/* Safety badges */}
                  <div className="mt-2.5 flex flex-wrap gap-1.5 text-xs">
                    <span
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-medium ${
                        selectedCheckpoint.has_lifeguard
                          ? "border-[#BFDBFE] bg-[#EFF6FF] text-[#1D4ED8]"
                          : "border-[#E2E6DF] bg-[#F6F7F4] text-[#52626D]"
                      }`}
                    >
                      <LifeBuoy className="h-3.5 w-3.5" aria-hidden="true" />
                      {selectedCheckpoint.has_lifeguard
                        ? "Cuenta con guardavidas"
                        : "Sin guardavidas asignado"}
                    </span>

                    {(() => {
                      const sig = formatCellSignal(
                        selectedCheckpoint.cell_signal
                      );
                      return (
                        <span
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-medium ${
                            sig.ok
                              ? "border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]"
                              : "border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]"
                          }`}
                        >
                          {sig.ok ? (
                            <Signal className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <SignalZero
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                          )}
                          {sig.label}
                        </span>
                      );
                    })()}
                  </div>

                  {selectedCheckpoint.safety_note && (
                    <p className="mt-2.5 rounded-lg border border-[#E2E6DF] bg-[#F6F7F4] px-3 py-2 text-xs leading-relaxed text-[#14212B]">
                      {selectedCheckpoint.safety_note}
                    </p>
                  )}

                  {selectedCheckpoint.permanent_hazards?.length > 0 && (
                    <div className="mt-2.5">
                      <div className="text-[11px] font-semibold text-[#52626D]">
                        Condiciones permanentes del lugar
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {selectedCheckpoint.permanent_hazards.map((item) => (
                          <span
                            key={item}
                            className="rounded bg-[#EEF0EB] px-2 py-0.5 text-[11px] font-medium text-[#14212B]"
                          >
                            {item}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {selectedCheckpoint.active_reports?.length > 0 && (
                    <div className="mt-3 space-y-1.5 border-t border-[#EEF0EB] pt-2.5">
                      <div className="text-[11px] font-semibold text-[#52626D]">
                        Reportes recientes en este punto
                      </div>
                      {selectedCheckpoint.active_reports.map((rep) => (
                        <ReportItem
                          key={rep.id}
                          report={rep}
                          isConfirmed={confirmedReportIds.has(rep.id)}
                          isConfirming={confirmingReportId === rep.id}
                          onConfirm={(id) => void handleConfirmReport(id)}
                          compactLabel
                        />
                      ))}
                    </div>
                  )}

                  <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#EEF0EB] pt-3">
                    <button
                      type="button"
                      onClick={() =>
                        handleZoomToCheckpointOnMap(selectedCheckpoint.id)
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD2C7] bg-[#F6F7F4] px-3 py-1.5 text-xs font-semibold text-[#14212B] hover:border-[#14212B] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]"
                    >
                      <Satellite
                        className="h-3.5 w-3.5 text-[#0E7490]"
                        aria-hidden="true"
                      />
                      Ver en satélite
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenReport(selectedCheckpoint.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#14212B] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1E3140] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]"
                    >
                      <MessageSquarePlus
                        className="h-3.5 w-3.5"
                        aria-hidden="true"
                      />
                      Reportar en este punto
                    </button>
                  </div>
                </section>
              )}

              {/* DEM Basin Profile SVG Chart */}
              <BasinProfileChart
                river={river}
                selectedCheckpointId={selectedCheckpointId}
                onSelectCheckpoint={handleSelectCheckpoint}
              />

              {/* Vertical Waze Fluvial Timeline */}
              <RiverRouteTimeline
                headwaterName={river.headwater.name}
                headwaterElevation={river.headwater.elevation_m}
                checkpoints={river.checkpoints}
                hazards={river.hazards}
                selectedCheckpointId={selectedCheckpointId}
                confirmingReportId={confirmingReportId}
                confirmedReportIds={confirmedReportIds}
                onSelectCheckpoint={handleSelectCheckpoint}
                onConfirmReport={(id) => void handleConfirmReport(id)}
                onOpenReportForCheckpoint={(cpId) => handleOpenReport(cpId)}
              />
            </div>
          </div>
        )}
      </main>

      {/* Mobile floating "Reportar ahora" button (hidden on Mapa tab where header has Reportar) */}
      {river && mobileTab === "ruta" && (
        <div
          className="fixed right-4 bottom-20 z-40 sm:hidden"
          style={{ marginBottom: "env(safe-area-inset-bottom)" }}
        >
          <button
            type="button"
            onClick={() => handleOpenReport(selectedCheckpointId)}
            className="inline-flex items-center gap-2 rounded-full border border-[#14212B] bg-[#14212B] px-4 py-3 text-xs font-bold text-white shadow-lg hover:bg-[#1E3140] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]"
          >
            <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
            Reportar ahora
          </button>
        </div>
      )}

      {/* Report Modal */}
      {river && reportModalOpen && (
        <ReportModal
          open={reportModalOpen}
          riverSlug={river.slug}
          riverName={river.name}
          checkpoints={river.checkpoints}
          initialCheckpointId={reportModalCheckpointId}
          onClose={() => setReportModalOpen(false)}
          onCreated={handleReportCreated}
        />
      )}
    </div>
  );
}

export default function RiverDetailPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#F6F7F4] p-6">
          <div className="mx-auto max-w-[1440px] space-y-4">
            <div className="h-14 animate-pulse motion-reduce:animate-none rounded-xl border border-[#E2E6DF] bg-white" />
            <div className="flex flex-col gap-5 lg:flex-row">
              <div className="h-[400px] w-full animate-pulse motion-reduce:animate-none rounded-xl border border-[#E2E6DF] bg-[#EEF0EB] lg:w-[60%] lg:h-[600px]" />
              <div className="w-full space-y-4 lg:w-[40%]">
                <div className="h-44 animate-pulse motion-reduce:animate-none rounded-xl border border-[#E2E6DF] bg-white" />
                <div className="h-52 animate-pulse motion-reduce:animate-none rounded-xl border border-[#E2E6DF] bg-white" />
              </div>
            </div>
          </div>
        </div>
      }
    >
      <RiverDetailContent />
    </Suspense>
  );
}
