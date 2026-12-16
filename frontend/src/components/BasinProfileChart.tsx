"use client";

import { useMemo } from "react";
import { CloudRain } from "lucide-react";
import { RISK_META, type RiverDetail } from "@/lib/api";

interface BasinProfileChartProps {
  river: RiverDetail;
  selectedCheckpointId: string | null;
  onSelectCheckpoint: (id: string) => void;
}

const SVG_W = 560;
const SVG_H = 176;
const PAD = { top: 34, right: 30, bottom: 32, left: 30 };
const PLOT_W = SVG_W - PAD.left - PAD.right;
const PLOT_H = SVG_H - PAD.top - PAD.bottom;

export default function BasinProfileChart({
  river,
  selectedCheckpointId,
  onSelectCheckpoint,
}: BasinProfileChartProps) {
  const profile = river.elevation_profile;

  const chart = useMemo(() => {
    if (!profile || profile.length < 2) return null;

    const maxKm = Math.max(
      profile[profile.length - 1].km,
      river.length_km ?? 0.1,
      0.1
    );
    const elevations = profile.map((p) => p.elevation_m);
    const rawMin = Math.min(...elevations);
    const rawMax = Math.max(...elevations);
    const span = Math.max(rawMax - rawMin, 50);
    const minElev = rawMin - span * 0.12;
    const maxElev = rawMax + span * 0.12;
    const elevRange = Math.max(maxElev - minElev, 50);

    const xForKm = (km: number) =>
      PAD.left + Math.min(1, Math.max(0, km / maxKm)) * PLOT_W;
    const yForElev = (elev: number) =>
      PAD.top + (1 - (elev - minElev) / elevRange) * PLOT_H;

    const linePoints = profile
      .map(
        (p) => `${xForKm(p.km).toFixed(1)},${yForElev(p.elevation_m).toFixed(1)}`
      )
      .join(" ");

    const areaPath = [
      `M ${xForKm(profile[0].km).toFixed(1)},${(PAD.top + PLOT_H).toFixed(1)}`,
      ...profile.map(
        (p) =>
          `L ${xForKm(p.km).toFixed(1)},${yForElev(p.elevation_m).toFixed(1)}`
      ),
      `L ${xForKm(profile[profile.length - 1].km).toFixed(1)},${(
        PAD.top + PLOT_H
      ).toFixed(1)}`,
      "Z",
    ].join(" ");

    const interpolateElev = (km: number) => {
      if (km <= profile[0].km) return profile[0].elevation_m;
      if (km >= profile[profile.length - 1].km)
        return profile[profile.length - 1].elevation_m;
      for (let i = 1; i < profile.length; i++) {
        const prev = profile[i - 1];
        const curr = profile[i];
        if (km <= curr.km) {
          const t = (km - prev.km) / Math.max(curr.km - prev.km, 0.001);
          return prev.elevation_m + t * (curr.elevation_m - prev.elevation_m);
        }
      }
      return profile[0].elevation_m;
    };

    const sortedCps = [...(river.checkpoints ?? [])].sort(
      (a, b) => (a.km_downstream ?? 0) - (b.km_downstream ?? 0)
    );

    let lastPinX = -Infinity;
    const checkpointCoords = sortedCps.map((cp, idx) => {
      const km = cp.km_downstream ?? 0;
      const trueX = xForKm(km);
      let pinX = trueX;
      if (pinX - lastPinX < 22) {
        pinX = Math.min(PAD.left + PLOT_W - 8, lastPinX + 22);
      }
      lastPinX = pinX;
      // Re-sample Y on the curve at pinX so staggered pins never float off the line
      const effectiveKm =
        Math.abs(pinX - trueX) > 0.5
          ? ((pinX - PAD.left) / PLOT_W) * maxKm
          : km;
      const y = yForElev(
        Math.abs(pinX - trueX) > 0.5 || cp.elevation_m == null
          ? interpolateElev(effectiveKm)
          : cp.elevation_m
      );
      return { cp, idx: idx + 1, pinX, y };
    });

    return {
      linePoints,
      areaPath,
      checkpointCoords,
    };
  }, [profile, river.checkpoints, river.length_km]);

  const riskHex = RISK_META[river.risk_level]?.hex ?? "#255C42";

  const rain3h = river.rain_upper_3h_mm ?? 0;
  const rain12h = river.rain_upper_12h_mm ?? 0;
  const upperRainLabel =
    rain12h >= 15 || rain3h >= 5
      ? "Lluvia fuerte arriba"
      : rain12h >= 2 || rain3h >= 0.5
      ? "Lluvia suave arriba"
      : "Sin lluvia en las sierras";

  return (
    <section aria-labelledby="basin-profile-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3
          id="basin-profile-heading"
          className="text-sm font-semibold text-[#1F1C1A]"
        >
          De la sierra al balneario
        </h3>
        <span className="inline-flex items-center gap-1.5 text-xs text-[#5C554E]">
          <CloudRain
            className={`h-3.5 w-3.5 ${
              rain12h >= 15 || rain3h >= 5
                ? "text-[#C63622]"
                : rain12h >= 2 || rain3h >= 0.5
                ? "text-[#C97A10]"
                : "text-[#255C42]"
            }`}
            aria-hidden="true"
          />
          <span>{upperRainLabel}</span>
        </span>
      </div>

      {!chart ? (
        <p className="mt-3 py-4 text-center text-xs text-[#5C554E]">
          No pudimos dibujar la bajada de este río.
        </p>
      ) : (
        <div className="mt-2.5">
          <svg
            viewBox={`0 0 ${SVG_W} ${SVG_H}`}
            className="h-auto w-full select-none rounded-xl bg-[#F6F2EA] p-1"
            role="group"
            aria-label={`Recorrido de bajada del ${river.name} desde las sierras hacia los balnearios`}
          >
            <defs>
              <linearGradient
                id={`basin-fill-${river.slug}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop offset="0%" stopColor={riskHex} stopOpacity="0.18" />
                <stop offset="100%" stopColor="#F6F2EA" stopOpacity="0.02" />
              </linearGradient>
            </defs>

            <text
              aria-hidden="true"
              x={PAD.left}
              y="18"
              textAnchor="start"
              className="fill-[#5C554E] text-[11px] font-medium"
            >
              Sierras
            </text>
            <text
              aria-hidden="true"
              x={SVG_W - PAD.right}
              y={SVG_H - 10}
              textAnchor="end"
              className="fill-[#5C554E] text-[11px] font-medium"
            >
              Balnearios
            </text>

            <path
              aria-hidden="true"
              d={chart.areaPath}
              fill={`url(#basin-fill-${river.slug})`}
            />
            <polyline
              aria-hidden="true"
              fill="none"
              stroke={riskHex}
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={chart.linePoints}
            />

            {chart.checkpointCoords.map(({ cp, idx, pinX, y }) => {
              const isSelected = cp.id === selectedCheckpointId;
              return (
                <g
                  key={cp.id}
                  transform={`translate(${pinX}, ${y})`}
                  role="button"
                  tabIndex={0}
                  aria-label={`Ir a ${idx}. ${cp.name} en el mapa`}
                  onClick={() => onSelectCheckpoint(cp.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectCheckpoint(cp.id);
                    }
                  }}
                  className="cursor-pointer focus:outline-none [&:focus-visible_.cp-focus-ring]:opacity-100"
                >
                  <title>{`${idx}. ${cp.name}`}</title>
                  <circle r={22} fill="transparent" />
                  <circle
                    r={14}
                    fill="none"
                    stroke="#255C42"
                    strokeWidth="2.5"
                    className="cp-focus-ring opacity-0 transition-opacity"
                  />
                  <circle
                    r={isSelected ? 10 : 8}
                    fill={isSelected ? "#1F1C1A" : "#FAF7F1"}
                    stroke="#1F1C1A"
                    strokeWidth={isSelected ? "2" : "1.5"}
                  />
                  <text
                    aria-hidden="true"
                    y="3.5"
                    textAnchor="middle"
                    className={`font-sans text-[11px] font-semibold ${
                      isSelected ? "fill-[#FAF7F1]" : "fill-[#1F1C1A]"
                    }`}
                  >
                    {idx}
                  </text>
                </g>
              );
            })}
          </svg>

          {/* Compact numbered chips so users know every stop without guessing */}
          <div
            role="group"
            aria-label="Paradas en este río"
            className="mt-2.5 flex flex-wrap gap-1.5"
          >
            {chart.checkpointCoords.map(({ cp, idx }) => {
              const isSelected = cp.id === selectedCheckpointId;
              return (
                <button
                  key={cp.id}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => onSelectCheckpoint(cp.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                    isSelected
                      ? "bg-[#1F1C1A] text-[#FAF7F1]"
                      : "bg-[#ECE6DA] text-[#1F1C1A] hover:bg-[#DED7C9]"
                  }`}
                >
                  <span className="tabular-nums font-semibold">{idx}</span>
                  <span>{cp.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
