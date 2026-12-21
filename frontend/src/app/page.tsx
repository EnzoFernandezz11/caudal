"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowRight, LocateFixed, Search, X } from "lucide-react";
import DisclaimerNotice from "@/components/DisclaimerNotice";
import {
  buildHumanSummary,
  fmtNum,
  formatDischargeM3s,
  formatRelativeTime,
  getRivers,
  normalizeText,
  RISK_META,
  type RiverSummary,
} from "@/lib/api";
import {
  distanceToRiverKm,
  findNearestRiver,
  loadUserCoords,
  saveUserCoords,
  type GeoCoords,
} from "@/lib/geo";

const RIVERS_ERROR_MSG =
  "No pudimos cargar el estado de los ríos. Verificá tu señal o intentá nuevamente.";

function shortRiverName(name: string): string {
  return name.replace(/^Río\s+/i, "");
}

function riverCoordsToSvgPath(coords: [number, number][]): string {
  if (!coords || coords.length < 2) return "";
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of coords) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }

  const midLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
  const lonScale = Math.cos(midLatRad);
  const spanLon = Math.max((maxLon - minLon) * lonScale, 0.01);
  const spanLat = Math.max(maxLat - minLat, 0.01);

  const w = 720;
  const h = 540;
  const pad = 48;
  const scale = Math.min((w - pad * 2) / spanLon, (h - pad * 2) / spanLat);
  const offsetX = (w - spanLon * scale) / 2;
  const offsetY = (h - spanLat * scale) / 2;

  return coords
    .map(([lon, lat], idx) => {
      const x = offsetX + (lon - minLon) * lonScale * scale;
      const y = offsetY + (maxLat - lat) * scale;
      return `${idx === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

interface SearchHit {
  key: string;
  label: string;
  sublabel: string;
  href: string;
  riverSlug: string;
  isSpot: boolean;
}

function RiversLoadingContent() {
  return (
    <div className="max-w-xl space-y-6">
      <h1 className="font-display text-[clamp(3.25rem,11vw,5.5rem)] uppercase leading-[0.9] tracking-[-0.02em] text-[#1F1C1A]">
        CAUDAL CÓRDOBA
      </h1>
      <p className="font-editorial italic text-2xl text-[#5C554E]">
        consultando los ríos de las sierras…
      </p>
      <div className="h-12 w-48 animate-pulse motion-reduce:animate-none rounded-full bg-[#ECE6DA]" />
    </div>
  );
}

function ElegirRioContent() {
  const searchParams = useSearchParams();
  const [initialRioParam] = useState<string | null>(() =>
    searchParams.get("rio")
  );

  const [rivers, setRivers] = useState<RiverSummary[]>([]);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(
    initialRioParam
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [userCoords, setUserCoords] = useState<GeoCoords | null>(null);
  const [locating, setLocating] = useState(false);
  const [geoNotice, setGeoNotice] = useState<string | null>(null);

  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchContainerRef = useRef<HTMLDivElement | null>(null);

  const applyRiversData = useCallback(
    (list: RiverSummary[]) => {
      setRivers(list);

      const cached = loadUserCoords();
      if (cached) setUserCoords(cached);

      if (initialRioParam && list.some((r) => r.slug === initialRioParam)) {
        setSelectedSlug(initialRioParam);
      } else if (cached) {
        const nearest = findNearestRiver(list, cached);
        if (nearest) {
          setSelectedSlug(nearest.river.slug);
        } else {
          setSelectedSlug(list[0]?.slug ?? null);
          if (list.length > 0) {
            setGeoNotice(
              "No pudimos ubicar un río cercano; mostramos el primero."
            );
          }
        }
      } else {
        setSelectedSlug(list[0]?.slug ?? null);
      }
    },
    [initialRioParam]
  );

  const handleRetry = () => {
    setLoading(true);
    setError(null);
    getRivers()
      .then((data) => applyRiversData(data.rivers ?? []))
      .catch(() => setError(RIVERS_ERROR_MSG))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    let cancelled = false;
    getRivers()
      .then((data) => {
        if (!cancelled) applyRiversData(data.rivers ?? []);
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
  }, [applyRiversData]);

  // Keep ?rio= query param in sync with active river
  useEffect(() => {
    if (!selectedSlug) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("rio") === selectedSlug) return;
    params.set("rio", selectedSlug);
    window.history.replaceState(null, "", `?${params.toString()}`);
  }, [selectedSlug]);

  useEffect(() => {
    if (!searchOpen) return;
    searchInputRef.current?.focus();

    const handlePointerDown = (e: PointerEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(e.target as Node)
      ) {
        setSearchOpen(false);
        setQuery("");
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSearchOpen(false);
        setQuery("");
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [searchOpen]);

  const activeRiver = useMemo(() => {
    if (rivers.length === 0) return null;
    return rivers.find((r) => r.slug === selectedSlug) ?? rivers[0];
  }, [rivers, selectedSlug]);

  const distanceToActiveKm = useMemo(() => {
    if (!activeRiver || !userCoords) return null;
    const d = distanceToRiverKm(activeRiver, userCoords);
    return Number.isFinite(d) ? d : null;
  }, [activeRiver, userCoords]);

  const handleLocateMe = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGeoNotice("Tu navegador no permite usar ubicación.");
      return;
    }
    setLocating(true);
    setGeoNotice(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords: GeoCoords = {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
        };
        saveUserCoords(coords);
        setUserCoords(coords);
        const nearest = findNearestRiver(rivers, coords);
        if (nearest) {
          setSelectedSlug(nearest.river.slug);
          setGeoNotice(
            `Río más cercano: ${shortRiverName(nearest.river.name)} (a ${Math.max(
              1,
              Math.round(nearest.distanceKm)
            )} km)`
          );
        } else {
          setGeoNotice(
            "No pudimos calcular el río más cercano. Elegilo manualmente arriba."
          );
        }
        setLocating(false);
      },
      () => {
        setGeoNotice(
          "No pudimos obtener tu ubicación. Podés elegir el río arriba."
        );
        setLocating(false);
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 180000 }
    );
  };

  const searchHits = useMemo<SearchHit[]>(() => {
    const q = normalizeText(query.trim());
    if (!q) return [];
    const hits: SearchHit[] = [];
    for (const r of rivers) {
      const riskLabel = (RISK_META[r.risk_level] ?? RISK_META.sin_datos).label;
      if (
        normalizeText(r.name).includes(q) ||
        (r.valley ? normalizeText(r.valley).includes(q) : false)
      ) {
        hits.push({
          key: `river-${r.slug}`,
          label: r.name,
          sublabel: r.valley ? `${r.valley} · ${riskLabel}` : riskLabel,
          href: `/rio/${r.slug}`,
          riverSlug: r.slug,
          isSpot: false,
        });
      }
      for (const cpName of r.checkpoint_names ?? []) {
        if (normalizeText(cpName).includes(q)) {
          hits.push({
            key: `spot-${r.slug}-${cpName}`,
            label: cpName,
            sublabel: `${r.name} · Balneario`,
            href: `/rio/${r.slug}?spot=${encodeURIComponent(cpName)}`,
            riverSlug: r.slug,
            isSpot: true,
          });
        }
      }
    }
    return hits.slice(0, 8);
  }, [query, rivers]);

  const riverTracePath = useMemo(() => {
    if (!activeRiver?.geometry?.coordinates) return "";
    return riverCoordsToSvgPath(activeRiver.geometry.coordinates);
  }, [activeRiver]);

  const activeRisk = activeRiver
    ? RISK_META[activeRiver.risk_level] ?? RISK_META.sin_datos
    : RISK_META.sin_datos;

  const subtleEventLine = useMemo(() => {
    if (!activeRiver) return null;
    const parts: string[] = [];
    const pg = activeRiver.primary_gauge;
    if (pg && pg.status === "live" && pg.value_m !== null) {
      const qTxt =
        pg.discharge_ls != null && pg.discharge_ls > 0
          ? ` (${formatDischargeM3s(pg.discharge_ls)})`
          : "";
      parts.push(`Nivel en ${pg.name}: ${fmtNum(pg.value_m, 2)} m${qTxt}`);
    } else if (!activeRiver.has_level_sensor) {
      parts.push("Sin medidor de altura en este río");
    }
    if (activeRiver.active_reports_count > 0) {
      parts.push(
        activeRiver.active_reports_count === 1
          ? "1 aviso reciente en balnearios"
          : `${activeRiver.active_reports_count} avisos recientes en balnearios`
      );
    }
    const ctx = activeRiver.basin_context;
    if (ctx && (ctx.burned_pct_upper >= 5 || ctx.burned_ha_3y >= 500)) {
      parts.push("Cuenca con incendios recientes");
    }
    if (ctx && (ctx.lightning_jump || (ctx.glm_flashes_15m ?? 0) >= 15)) {
      parts.push("Rayos detectados en cabecera");
    }
    return parts.length > 0 ? parts.join(" · ") : null;
  }, [activeRiver]);

  return (
    <div className="relative flex min-h-dvh flex-col overflow-x-hidden bg-[#F6F2EA] text-[#1F1C1A]">
      {/* Subtle winding trace of the active river in background */}
      {riverTracePath && (
        <svg
          aria-hidden="true"
          viewBox="0 0 720 540"
          preserveAspectRatio="xMidYMid slice"
          className="pointer-events-none fixed inset-0 h-full w-full opacity-90"
        >
          <path
            d={riverTracePath}
            fill="none"
            stroke="#E3DCD0"
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d={riverTracePath}
            fill="none"
            stroke="#ECE6DA"
            strokeWidth="1"
            strokeDasharray="6 8"
            transform="translate(18, 12)"
          />
        </svg>
      )}

      {/* Quiet top bar */}
      <header className="relative z-20 mx-auto w-full max-w-6xl px-5 pt-4 sm:px-8 sm:pt-6">
        <div ref={searchContainerRef}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Link
              href="/"
              translate="no"
              className="inline-flex items-center gap-2 text-sm font-semibold tracking-tight text-[#1F1C1A] hover:text-[#255C42]"
            >
              <img
                src="/logo-caudal.svg"
                alt=""
                width={24}
                height={24}
                aria-hidden="true"
                className="h-6 w-6 shrink-0"
              />
              <span>Caudal</span>
            </Link>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleLocateMe}
                disabled={locating || rivers.length === 0}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#DED7C9] bg-[#FAF7F1] px-3.5 py-1.5 text-xs font-medium text-[#1F1C1A] hover:border-[#1F1C1A] cursor-pointer disabled:opacity-60"
              >
                <LocateFixed
                  className={`h-3.5 w-3.5 text-[#1A73E8] ${
                    locating ? "animate-pulse motion-reduce:animate-none" : ""
                  }`}
                  aria-hidden="true"
                />
                <span>{locating ? "Buscando…" : "Cerca mío"}</span>
              </button>

              <button
                type="button"
                aria-expanded={searchOpen}
                aria-label={
                  searchOpen ? "Cerrar buscador" : "Buscar río o balneario"
                }
                onClick={() => {
                  setSearchOpen((v) => !v);
                  if (searchOpen) setQuery("");
                }}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#DED7C9] bg-[#FAF7F1] px-3.5 py-1.5 text-xs font-medium text-[#1F1C1A] hover:border-[#1F1C1A] cursor-pointer"
              >
                {searchOpen ? (
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Search className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span className="hidden sm:inline">Buscar</span>
              </button>
            </div>
          </div>

          {/* Expandable search bar + floating matches */}
          {searchOpen && (
            <div className="relative mt-3 max-w-md sm:ml-auto">
              <label htmlFor="rio-search-input" className="sr-only">
                Buscar río o balneario
              </label>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[#5C554E]"
                  aria-hidden="true"
                />
                <input
                  ref={searchInputRef}
                  id="rio-search-input"
                  name="q"
                  type="search"
                  autoComplete="off"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Buscar río o balneario…"
                  className="w-full rounded-full border border-[#DED7C9] bg-[#FAF7F1] py-2.5 pr-10 pl-10 text-sm text-[#1F1C1A] placeholder:text-[#5C554E] shadow-[0_6px_20px_rgba(31,28,26,0.06)]"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label="Limpiar búsqueda"
                    className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-full p-1.5 text-[#5C554E] hover:text-[#1F1C1A] cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              {query.trim().length > 0 && (
                <div
                  role="region"
                  aria-label="Resultados de búsqueda"
                  className="absolute right-0 left-0 z-30 mt-2 overflow-hidden rounded-2xl border border-[#DED7C9] bg-[#FAF7F1] shadow-[0_14px_32px_rgba(31,28,26,0.12)]"
                >
                  {searchHits.length === 0 ? (
                    <p className="px-4 py-3 text-xs text-[#5C554E]">
                      No encontramos ríos ni balnearios con “{query.trim()}”.
                    </p>
                  ) : (
                    <ul className="divide-y divide-[#DED7C9]">
                      {searchHits.map((hit) => (
                        <li key={hit.key}>
                          {hit.isSpot ? (
                            <Link
                              href={hit.href}
                              className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm hover:bg-[#ECE6DA]/60"
                            >
                              <div className="min-w-0">
                                <div className="truncate font-medium text-[#1F1C1A]">
                                  {hit.label}
                                </div>
                                <div className="truncate text-xs text-[#5C554E]">
                                  {hit.sublabel}
                                </div>
                              </div>
                              <ArrowRight
                                className="h-4 w-4 shrink-0 text-[#5C554E]"
                                aria-hidden="true"
                              />
                            </Link>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedSlug(hit.riverSlug);
                                setSearchOpen(false);
                                setQuery("");
                              }}
                              className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-sm hover:bg-[#ECE6DA]/60 cursor-pointer"
                            >
                              <div className="min-w-0">
                                <div className="truncate font-medium text-[#1F1C1A]">
                                  {hit.label}
                                </div>
                                <div className="truncate text-xs text-[#5C554E]">
                                  {hit.sublabel}
                                </div>
                              </div>
                              <span className="text-xs font-medium text-[#255C42]">
                                Elegir
                              </span>
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Minimalist horizontal river switcher */}
        {rivers.length > 0 && (
          <nav
            aria-label="Elegir río"
            className="mt-4 border-b border-[#DED7C9]"
          >
            <div className="no-scrollbar flex items-center gap-6 overflow-x-auto overflow-y-hidden pb-0">
              {rivers.map((r) => {
                const isActive = activeRiver?.slug === r.slug;
                return (
                  <button
                    key={r.slug}
                    type="button"
                    aria-current={isActive ? "true" : undefined}
                    onClick={() => setSelectedSlug(r.slug)}
                    className={`shrink-0 whitespace-nowrap pb-2.5 text-sm transition-colors cursor-pointer border-b-2 -mb-px ${
                      isActive
                        ? "border-[#1F1C1A] font-semibold text-[#1F1C1A]"
                        : "border-transparent font-normal text-[#5C554E] hover:text-[#1F1C1A]"
                    }`}
                  >
                    {shortRiverName(r.name)}
                  </button>
                );
              })}
            </div>
          </nav>
        )}

        {geoNotice && (
          <p
            role="status"
            aria-live="polite"
            className="mt-2.5 text-xs text-[#5C554E]"
          >
            {geoNotice}
          </p>
        )}
      </header>

      {/* Main Sculptural Stage */}
      <main
        id="main-content"
        className="relative z-10 mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center px-5 py-8 sm:px-8 sm:py-12"
      >
        {loading && <RiversLoadingContent />}

        {!loading && error && (
          <div className="max-w-xl space-y-5">
            <h1 className="font-display text-[clamp(3rem,10vw,5rem)] uppercase leading-[0.9] tracking-[-0.02em] text-[#1F1C1A]">
              SIN CONEXIÓN
            </h1>
            <p
              role="alert"
              aria-live="polite"
              className="font-editorial italic text-2xl leading-snug text-[#5C554E]"
            >
              {error}
            </p>
            <button
              type="button"
              onClick={handleRetry}
              className="inline-flex items-center rounded-full bg-[#1F1C1A] px-7 py-3.5 text-sm font-semibold text-[#FAF7F1] hover:bg-[#332E2B] cursor-pointer"
            >
              Reintentar ahora
            </button>
          </div>
        )}

        {!loading && !error && activeRiver && (
          <div className="grid grid-cols-1 gap-12 lg:grid-cols-12 lg:items-end">
            {/* Left column: Sculptural single-river presentation */}
            <div className="flex flex-col justify-between lg:col-span-7">
              <div>
                <h1 className="font-display text-[clamp(3.75rem,14vw,6rem)] uppercase leading-[0.9] tracking-[-0.02em] text-[#1F1C1A] text-balance">
                  {shortRiverName(activeRiver.name)}
                </h1>
                <p className="mt-4 max-w-md font-editorial italic text-[clamp(1.6rem,4.6vw,2.35rem)] leading-[1.15] text-[#1F1C1A]">
                  {buildHumanSummary(activeRiver)}
                </p>
              </div>

              <div className="mt-12 sm:mt-16">
                <div className="font-sans text-[clamp(3.5rem,11vw,4.75rem)] font-normal leading-none tracking-[-0.03em] text-[#1F1C1A] tabular-nums">
                  {activeRiver.balneario_temp_c !== null
                    ? `${fmtNum(activeRiver.balneario_temp_c, 0)}°`
                    : "—°"}
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-base">
                  <span className="inline-flex items-center gap-2 font-medium text-[#1F1C1A]">
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: activeRisk.hex }}
                      aria-hidden="true"
                    />
                    {activeRisk.label}
                  </span>
                  <span className="text-[#5C554E]" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-sm text-[#5C554E]">
                    {distanceToActiveKm !== null
                      ? [
                          activeRiver.valley,
                          `a ${Math.max(1, Math.round(distanceToActiveKm))} km`,
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : activeRiver.valley
                      ? `Valle de ${activeRiver.valley}`
                      : "Sierras de Córdoba"}
                    {activeRiver.fetched_at &&
                      ` · Actualizado ${formatRelativeTime(activeRiver.fetched_at)}`}
                  </span>
                </div>

                {subtleEventLine && (
                  <p className="mt-2 text-sm text-[#5C554E]">
                    {subtleEventLine}
                  </p>
                )}

                {activeRiver.headline_detail &&
                  activeRiver.headline_detail.trim() !==
                    buildHumanSummary(activeRiver) && (
                    <details
                      key={activeRiver.slug}
                      className="mt-2 max-w-md text-xs text-[#5C554E]"
                    >
                      <summary className="cursor-pointer select-none underline decoration-[#C7BFA9] underline-offset-2 hover:text-[#1F1C1A]">
                        Ver detalle técnico del aviso
                      </summary>
                      <p className="mt-1.5 leading-relaxed text-[#5C554E]">
                        {activeRiver.headline_detail}
                      </p>
                    </details>
                  )}

                {activeRiver.weather_alert && (
                  <p
                    className={`mt-2 text-xs font-medium ${
                      activeRiver.weather_alert.level === "rojo" ||
                      activeRiver.weather_alert.level === "naranja"
                        ? "text-[#B33A22] font-semibold"
                        : "text-[#9A5B0A]"
                    }`}
                  >
                    Alerta oficial SMN · {activeRiver.weather_alert.title} ·{" "}
                    <a
                      href={activeRiver.weather_alert.smn_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline hover:opacity-80"
                    >
                      Consultar SMN
                    </a>
                  </p>
                )}

                <div className="mt-7">
                  <Link
                    href={`/rio/${activeRiver.slug}`}
                    className="inline-flex w-full items-center justify-center rounded-full bg-[#1F1C1A] px-7 py-4 text-sm font-semibold text-[#FAF7F1] shadow-[0_8px_24px_rgba(31,28,26,0.16)] transition-colors hover:bg-[#332E2B] sm:w-auto"
                  >
                    Ver mi tramo en el mapa
                  </Link>
                </div>
              </div>
            </div>

            {/* Right column (desktop): Calm editorial index of balnearios */}
            <aside
              aria-label={`Balnearios del ${activeRiver.name}`}
              className="hidden lg:block lg:col-span-5 lg:pl-8"
            >
              <h2 className="font-editorial text-2xl font-normal text-[#1F1C1A]">
                Balnearios en este tramo
              </h2>
              <ul className="mt-4 divide-y divide-[#DED7C9] border-t border-b border-[#DED7C9]">
                {(activeRiver.checkpoint_names ?? []).map((cpName) => (
                  <li key={cpName}>
                    <Link
                      href={`/rio/${activeRiver.slug}?spot=${encodeURIComponent(
                        cpName
                      )}`}
                      className="group flex items-center justify-between gap-4 py-3.5 text-sm text-[#1F1C1A] transition-colors hover:text-[#255C42]"
                    >
                      <span className="font-medium">{cpName}</span>
                      <ArrowRight
                        className="h-4 w-4 shrink-0 text-[#5C554E] transition-transform group-hover:translate-x-0.5 group-hover:text-[#255C42]"
                        aria-hidden="true"
                      />
                    </Link>
                  </li>
                ))}
              </ul>
              <Link
                href={`/rio/${activeRiver.slug}`}
                className="mt-4 inline-block text-xs font-medium text-[#5C554E] underline hover:text-[#1F1C1A]"
              >
                Abrir el mapa completo del río
              </Link>
            </aside>
          </div>
        )}
      </main>

      {/* Single-line quiet safety footer */}
      <footer className="relative z-10 mx-auto w-full max-w-6xl px-5 pb-5 sm:px-8 sm:pb-6">
        <DisclaimerNotice className="border-t border-[#DED7C9] pt-4 text-xs leading-relaxed text-[#5C554E]" />
      </footer>
    </div>
  );
}

export default function ElegirRioPage() {
  return (
    <Suspense
      fallback={
        <main
          id="main-content"
          className="flex min-h-dvh flex-col justify-center bg-[#F6F2EA] px-5 sm:px-8"
        >
          <div className="mx-auto w-full max-w-6xl">
            <RiversLoadingContent />
          </div>
        </main>
      }
    >
      <ElegirRioContent />
    </Suspense>
  );
}
