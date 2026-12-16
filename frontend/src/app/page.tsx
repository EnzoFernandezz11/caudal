"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Clock,
  CloudRain,
  MapPin,
  MessageSquare,
  RefreshCw,
  Search,
  ShieldAlert,
  Sun,
  X,
} from "lucide-react";
import RiverMap from "@/components/RiverMap";
import {
  fmtNum,
  formatFloodEtaWindow,
  formatRelativeTime,
  getRivers,
  RISK_META,
  SAFETY_NOTICE,
  weatherCodeToLabel,
  type RiversResponse,
  type RiverSummary,
} from "@/lib/api";

const VALLEYS = [
  "Todos",
  "Punilla",
  "Calamuchita",
  "Traslasierra",
  "Paravachasca",
] as const;

const RIVERS_ERROR_MSG =
  "No pudimos conectar con el monitor hidrológico. Verificá tu conexión o intentá nuevamente.";

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "");
}

function sensorStatusLabel(status: "live" | "stale" | "unavailable"): {
  text: string;
  dotClass: string;
} {
  if (status === "live") {
    return { text: "En línea", dotClass: "bg-[#059669]" };
  }
  if (status === "stale") {
    return { text: "Demorado", dotClass: "bg-[#D97706]" };
  }
  return { text: "Sin dato", dotClass: "bg-[#DC2626]" };
}

function RadarDeRiosContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialQ = searchParams.get("q") ?? "";
  const initialValleyParam = searchParams.get("valle") ?? "Todos";
  const initialValley = VALLEYS.includes(
    initialValleyParam as (typeof VALLEYS)[number]
  )
    ? initialValleyParam
    : "Todos";

  const [rivers, setRivers] = useState<RiverSummary[]>([]);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState(initialQ);
  const [selectedValley, setSelectedValley] = useState<string>(initialValley);
  const [highlightedSlug, setHighlightedSlug] = useState<string | null>(null);

  // Sync URL query params cleanly on filter change
  useEffect(() => {
    const params = new URLSearchParams();
    if (query.trim()) params.set("q", query.trim());
    if (selectedValley !== "Todos") params.set("valle", selectedValley);
    const qs = params.toString();
    const nextUrl = qs
      ? `${window.location.pathname}?${qs}`
      : window.location.pathname;
    window.history.replaceState(null, "", nextUrl);
  }, [query, selectedValley]);

  const applyRivers = (data: RiversResponse) => {
    setRivers(data.rivers ?? []);
    setUpdatedAt(data.updated_at ?? null);
    setError(null);
  };

  useEffect(() => {
    let cancelled = false;
    getRivers()
      .then((data) => {
        if (!cancelled) applyRivers(data);
      })
      .catch(() => {
        if (!cancelled) setError(RIVERS_ERROR_MSG);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleRefresh = async (isRetry = false) => {
    if (isRetry) setLoading(true);
    else setRefreshing(true);
    setError(null);
    try {
      const data = await getRivers();
      applyRivers(data);
    } catch {
      setError(RIVERS_ERROR_MSG);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const filteredRivers = useMemo(() => {
    const normQuery = normalizeText(query.trim());
    return [...rivers]
      .filter((river) => {
        if (
          selectedValley !== "Todos" &&
          normalizeText(river.valley) !== normalizeText(selectedValley)
        ) {
          return false;
        }
        if (!normQuery) return true;
        const inRiver =
          normalizeText(river.name).includes(normQuery) ||
          normalizeText(river.valley).includes(normQuery);
        const inCheckpoints = (river.checkpoint_names ?? []).some((cpName) =>
          normalizeText(cpName).includes(normQuery)
        );
        return inRiver || inCheckpoints;
      })
      .sort((a, b) => (b.irc_score ?? -1) - (a.irc_score ?? -1));
  }, [rivers, query, selectedValley]);

  const matchingCheckpointHint = (river: RiverSummary): string | null => {
    const normQuery = normalizeText(query.trim());
    if (!normQuery) return null;
    const match = (river.checkpoint_names ?? []).find((name) =>
      normalizeText(name).includes(normQuery)
    );
    return match ?? null;
  };

  return (
    <div className="flex min-h-screen flex-col bg-[#F6F7F4]">
      {/* Header */}
      <header className="border-b border-[#E2E6DF] bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <div
              aria-hidden="true"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#14212B] bg-[#14212B] font-mono text-sm font-bold text-white"
            >
              CC
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight text-[#14212B] sm:text-xl text-balance">
                Caudal Córdoba
              </h1>
              <p className="text-xs text-[#52626D]">
                Radar hidrológico serrano · Cuenca alta, sensores INA y balnearios
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {updatedAt && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E2E6DF] bg-[#F6F7F4] px-3 py-1 text-xs font-medium text-[#52626D]">
                <Clock className="h-3.5 w-3.5 text-[#0E7490]" aria-hidden="true" />
                Actualizado {formatRelativeTime(updatedAt)}
              </span>
            )}
            <button
              type="button"
              onClick={() => void handleRefresh(false)}
              disabled={refreshing || loading}
              aria-label="Actualizar datos de ríos"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E6DF] bg-white px-3 py-1.5 text-xs font-semibold text-[#14212B] hover:border-[#14212B] hover:bg-[#F6F7F4] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490] disabled:opacity-60"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  refreshing ? "animate-spin motion-reduce:animate-none" : ""
                }`}
                aria-hidden="true"
              />
              {refreshing ? "Actualizando…" : "Actualizar"}
            </button>
          </div>
        </div>

        {/* Calm safety notice */}
        <div className="border-t border-[#E2E6DF] bg-[#F6F7F4]">
          <div className="mx-auto flex max-w-7xl items-start gap-2 px-4 py-2 text-xs text-[#52626D] sm:items-center sm:px-6">
            <ShieldAlert
              className="mt-0.5 h-4 w-4 shrink-0 text-[#0E7490] sm:mt-0"
              aria-hidden="true"
            />
            <p className="leading-snug">{SAFETY_NOTICE}</p>
          </div>
        </div>
      </header>

      <main
        id="main-content"
        className="mx-auto w-full max-w-7xl flex-1 px-4 py-5 sm:px-6"
      >
        {/* Search & Valley filter toolbar */}
        <section
          aria-label="Filtros de ríos y balnearios"
          className="flex flex-col gap-3 rounded-xl border border-[#E2E6DF] bg-white p-3.5 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="relative flex-1 sm:max-w-md">
            <label htmlFor="river-search" className="sr-only">
              Buscar río o balneario
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#52626D]"
              aria-hidden="true"
            />
            <input
              id="river-search"
              name="q"
              type="search"
              autoComplete="off"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar río o balneario (ej. Mina Clavero, El Fantasio)…"
              className="w-full rounded-lg border border-[#CBD2C7] bg-[#F6F7F4] py-2 pr-11 pl-9 text-sm text-[#14212B] placeholder:text-[#52626D] focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Limpiar búsqueda"
                className="absolute top-1/2 right-1 flex min-h-10 min-w-10 -translate-y-1/2 items-center justify-center rounded-md p-2 text-[#52626D] hover:text-[#14212B] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>

          <div
            role="group"
            aria-label="Filtrar por valle"
            className="flex flex-wrap items-center gap-1.5"
          >
            {VALLEYS.map((valley) => {
              const active = selectedValley === valley;
              return (
                <button
                  key={valley}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedValley(valley)}
                  className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490] ${
                    active
                      ? "border-[#14212B] bg-[#14212B] text-white"
                      : "border-[#E2E6DF] bg-[#F6F7F4] text-[#52626D] hover:border-[#14212B]/40 hover:text-[#14212B]"
                  }`}
                >
                  {valley}
                </button>
              );
            })}
          </div>
        </section>

        {/* Error banner with retry */}
        {error && (
          <div
            role="alert"
            aria-live="polite"
            className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-4 text-sm text-[#B91C1C]"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle
                className="mt-0.5 h-5 w-5 shrink-0"
                aria-hidden="true"
              />
              <div>
                <p className="font-semibold">Servidor no disponible</p>
                <p className="mt-0.5 text-xs text-[#991B1B]">{error}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleRefresh(true)}
              className="rounded-lg border border-[#FCA5A5] bg-white px-3.5 py-1.5 text-xs font-semibold text-[#B91C1C] hover:bg-[#FEF2F2] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#DC2626]"
            >
              Reintentar ahora
            </button>
          </div>
        )}

        {/* Loading skeleton */}
        {loading ? (
          <div
            aria-label="Cargando estado de ríos…"
            className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-12"
          >
            <div className="h-[300px] animate-pulse motion-reduce:animate-none rounded-xl border border-[#E2E6DF] bg-[#EEF0EB] lg:col-span-5 lg:h-[540px]" />
            <div className="space-y-4 lg:col-span-7">
              {[1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  className="h-48 animate-pulse motion-reduce:animate-none rounded-xl border border-[#E2E6DF] bg-white p-4"
                >
                  <div className="flex justify-between">
                    <div className="h-5 w-44 rounded bg-[#EEF0EB]" />
                    <div className="h-6 w-24 rounded-full bg-[#EEF0EB]" />
                  </div>
                  <div className="mt-3 h-4 w-3/4 rounded bg-[#F6F7F4]" />
                  <div className="mt-4 h-16 rounded-lg bg-[#F6F7F4]" />
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
            {/* Overview MapLibre map */}
            <div className="lg:col-span-5 lg:sticky lg:top-4">
              <RiverMap
                mode="overview"
                rivers={filteredRivers}
                highlightedSlug={highlightedSlug}
                onHoverRiver={setHighlightedSlug}
                onSelectRiver={(slug) => router.push(`/rio/${slug}`)}
                className="h-[300px] sm:h-[360px] lg:h-[calc(100vh-11rem)] lg:min-h-[460px]"
              />
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-[#52626D]">
                <span>Tocá un río en el mapa para abrir su ruta fluvial</span>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-[#059669]" />
                    Bajo
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-[#D97706]" />
                    Precaución
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-[#DC2626]" />
                    Peligro
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-[#475569]" />
                    Sin datos
                  </span>
                </div>
              </div>
            </div>

            {/* Sorted river cards */}
            <div className="space-y-3.5 lg:col-span-7">
              <div className="flex items-center justify-between px-0.5 text-xs text-[#52626D]">
                <span>
                  Mostrando{" "}
                  <strong className="font-mono text-[#14212B] tabular-nums">
                    {filteredRivers.length}
                  </strong>{" "}
                  {filteredRivers.length === 1 ? "río" : "ríos"} (ordenados por
                  índice IRC)
                </span>
              </div>

              {filteredRivers.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#CBD2C7] bg-white p-8 text-center">
                  <p className="text-sm font-semibold text-[#14212B]">
                    No encontramos ríos o balnearios con ese filtro
                  </p>
                  <p className="mt-1 text-xs text-[#52626D]">
                    Probá borrando la búsqueda o cambiando el valle seleccionado.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setQuery("");
                      setSelectedValley("Todos");
                    }}
                    className="mt-3 rounded-lg border border-[#E2E6DF] bg-[#F6F7F4] px-3.5 py-1.5 text-xs font-semibold text-[#14212B] hover:border-[#14212B] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]"
                  >
                    Ver todos los ríos
                  </button>
                </div>
              ) : (
                filteredRivers.map((river) => {
                  const risk = RISK_META[river.risk_level] ?? RISK_META.sin_datos;
                  const isNoData = river.risk_level === "sin_datos";
                  const cpHint = matchingCheckpointHint(river);
                  const sensor = river.ina_sensor;
                  const sStatus = sensor
                    ? sensorStatusLabel(sensor.status)
                    : null;
                  const etaWindow = river.flood_eta?.active
                    ? formatFloodEtaWindow(river.flood_eta)
                    : null;

                  return (
                    <Link
                      key={river.slug}
                      href={`/rio/${river.slug}`}
                      onMouseEnter={() => setHighlightedSlug(river.slug)}
                      onMouseLeave={() => setHighlightedSlug(null)}
                      onFocus={() => setHighlightedSlug(river.slug)}
                      onBlur={() => setHighlightedSlug(null)}
                      className={`group block rounded-xl border bg-white p-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490] ${
                        highlightedSlug === river.slug
                          ? "border-[#14212B] shadow-sm"
                          : "border-[#E2E6DF] hover:border-[#14212B]/60"
                      }`}
                    >
                      {/* Top row: River title + IRC pill */}
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h2 className="text-base font-bold text-[#14212B] group-hover:text-[#0E7490]">
                              {river.name}
                            </h2>
                            <span className="rounded bg-[#EEF0EB] px-2 py-0.5 text-[11px] font-semibold text-[#52626D]">
                              {river.valley}
                            </span>
                          </div>
                          <p className="mt-0.5 font-mono text-[11px] text-[#52626D] tabular-nums">
                            {fmtNum(river.length_km)} km · −
                            {fmtNum(river.elevation_drop_m, 0)} m de desnivel ·{" "}
                            {river.checkpoints_count} balnearios
                          </p>
                        </div>

                        <div
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-bold ${risk.pillClass}`}
                        >
                          {isNoData ? (
                            <>
                              <AlertTriangle
                                className="h-3.5 w-3.5 shrink-0"
                                aria-hidden="true"
                              />
                              <span>{risk.label}</span>
                            </>
                          ) : (
                            <>
                              <span className="font-mono tabular-nums">
                                IRC {fmtNum(river.irc_score, 0)}
                              </span>
                              <span>·</span>
                              <span>{risk.label}</span>
                            </>
                          )}
                        </div>
                      </div>

                      {cpHint && (
                        <div className="mt-2 inline-flex items-center gap-1 rounded bg-[#ECFEFF] px-2 py-0.5 text-[11px] font-semibold text-[#0E7490]">
                          <MapPin className="h-3 w-3" aria-hidden="true" />
                          Incluye balneario: {cpHint}
                        </div>
                      )}

                      <p className="mt-2 text-sm font-medium leading-snug text-[#14212B]">
                        {river.headline}
                      </p>

                      {isNoData && (
                        <div className="mt-2.5 flex items-start gap-2 rounded-lg border border-[#CBD5E1] bg-[#F1F5F9] px-3 py-2 text-xs font-semibold text-[#334155]">
                          <AlertTriangle
                            className="mt-0.5 h-4 w-4 shrink-0 text-[#475569]"
                            aria-hidden="true"
                          />
                          <span>
                            Sin datos en vivo de lluvia ni sensores: no asumir
                            cauce seguro
                          </span>
                        </div>
                      )}

                      {/* Flood ETA alert strip */}
                      {river.flood_eta?.active && (
                        <div
                          className={`mt-2.5 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs font-semibold ${
                            river.risk_level === "peligro"
                              ? "border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]"
                              : "border-[#FDE68A] bg-[#FFFBEB] text-[#B45309]"
                          }`}
                        >
                          <AlertTriangle
                            className="mt-0.5 h-4 w-4 shrink-0"
                            aria-hidden="true"
                          />
                          <div className="min-w-0 flex-1">
                            <span>{river.flood_eta.message}</span>
                            {etaWindow && (
                              <span className="ml-1.5 font-mono tabular-nums">
                                (ventana estimada: {etaWindow})
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Balneario weather vs Cuenca Alta rain comparison */}
                      <div className="mt-3 grid grid-cols-1 gap-2 rounded-lg border border-[#E2E6DF] bg-[#F6F7F4] p-2.5 sm:grid-cols-2">
                        <div className="flex items-center gap-2">
                          <Sun
                            className="h-4 w-4 shrink-0 text-[#D97706]"
                            aria-hidden="true"
                          />
                          <div className="min-w-0 text-xs">
                            <div className="text-[11px] font-medium text-[#52626D]">
                              En el balneario
                            </div>
                            <div className="font-semibold text-[#14212B] tabular-nums">
                              {river.balneario_temp_c !== null
                                ? `${fmtNum(river.balneario_temp_c, 0)}°C`
                                : "—°C"}{" "}
                              · {weatherCodeToLabel(river.balneario_weather_code)}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 border-t border-[#E2E6DF] pt-2 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-3">
                          <CloudRain
                            className="h-4 w-4 shrink-0 text-[#0E7490]"
                            aria-hidden="true"
                          />
                          <div className="min-w-0 text-xs">
                            <div className="text-[11px] font-medium text-[#52626D]">
                              Lluvia en cuenca alta
                            </div>
                            <div className="font-mono text-xs font-semibold text-[#14212B] tabular-nums">
                              3h: {fmtNum(river.rain_upper_3h_mm)} mm · 12h:{" "}
                              {fmtNum(river.rain_upper_12h_mm)} mm · 24h:{" "}
                              {fmtNum(river.rain_upper_24h_mm)} mm
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Footer: INA sensor, reports, action */}
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex flex-wrap items-center gap-3">
                          <span className="inline-flex items-center gap-1.5 text-[#52626D]">
                            <Activity
                              className="h-3.5 w-3.5 text-[#0E7490]"
                              aria-hidden="true"
                            />
                            {sensor ? (
                              <>
                                <span
                                  className={`h-2 w-2 rounded-full ${sStatus?.dotClass}`}
                                  aria-hidden="true"
                                />
                                <span className="font-medium text-[#14212B]">
                                  INA {sensor.station}:
                                </span>
                                <span className="font-mono font-semibold text-[#14212B] tabular-nums">
                                  {sensor.value !== null
                                    ? `${sensor.value} ${sensor.unit}`
                                    : sStatus?.text}
                                </span>
                                {sensor.delta_3h !== null && (
                                  <span
                                    className={`font-mono tabular-nums ${
                                      sensor.delta_3h > 0.05
                                        ? "text-[#B45309] font-semibold"
                                        : "text-[#52626D]"
                                    }`}
                                  >
                                    ({sensor.delta_3h >= 0 ? "+" : ""}
                                    {fmtNum(sensor.delta_3h, 2)} {sensor.unit}
                                    /3h)
                                  </span>
                                )}
                              </>
                            ) : (
                              <span>Sin sensor INA directo</span>
                            )}
                          </span>

                          <span className="inline-flex items-center gap-1 text-[#52626D]">
                            <MessageSquare
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                            <span className="font-mono tabular-nums">
                              {river.active_reports_count}
                            </span>{" "}
                            {river.active_reports_count === 1
                              ? "reporte"
                              : "reportes"}
                          </span>
                        </div>

                        <span className="inline-flex items-center gap-1 font-semibold text-[#0E7490] group-hover:translate-x-0.5 transition-transform">
                          Abrir ruta fluvial
                          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </span>
                      </div>
                    </Link>
                  );
                })
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

export default function RadarDeRiosPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#F6F7F4] p-6">
          <div className="mx-auto max-w-7xl space-y-4">
            <div className="h-16 animate-pulse motion-reduce:animate-none rounded-xl border border-[#E2E6DF] bg-white" />
            <div className="h-96 animate-pulse motion-reduce:animate-none rounded-xl border border-[#E2E6DF] bg-[#EEF0EB]" />
          </div>
        </div>
      }
    >
      <RadarDeRiosContent />
    </Suspense>
  );
}
