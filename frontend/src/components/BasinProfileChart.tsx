"use client";

import { useMemo } from "react";
import { CloudRain } from "lucide-react";
import { fmtNum, WAZE_RISK_HEX, type RiverDetail } from "@/lib/api";

interface BasinProfileChartProps {
  river: RiverDetail;
  selectedCheckpointId: string | null;
  onSelectCheckpoint: (id: string) => void;
}

const SVG_W = 380;
const SVG_H = 155;
const PAD = { top: 20, right: 16, bottom: 38, left: 48 };
const PLOT_W = SVG_W - PAD.left - PAD.right;
const PLOT_H = SVG_H - PAD.top - PAD.bottom;
const MIN_PIN_GAP = 24;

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
    const minElev = Math.floor((rawMin - span * 0.08) / 50) * 50;
    const maxElev = Math.ceil((rawMax + span * 0.1) / 50) * 50;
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

    const midElev = Math.round((minElev + maxElev) / 2);
    const elevTicks = [maxElev, midElev, minElev];

    const midKm = Number((maxKm / 2).toFixed(1));
    const endKm = Number(maxKm.toFixed(1));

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

    const minX = PAD.left + 8;
    const maxX = PAD.left + PLOT_W - 8;
    const pinXs = sortedCps.map((cp) => xForKm(cp.km_downstream ?? 0));

    // Forward pass: enforce MIN_PIN_GAP left-to-right
    for (let i = 0; i < pinXs.length; i++) {
      if (i === 0) {
        pinXs[i] = Math.max(minX, Math.min(maxX, pinXs[i]));
      } else {
        pinXs[i] = Math.max(pinXs[i], pinXs[i - 1] + MIN_PIN_GAP);
      }
    }
    // Backward pass: if right edge overflowed, clamp and propagate push backward
    if (pinXs.length > 0 && pinXs[pinXs.length - 1] > maxX) {
      pinXs[pinXs.length - 1] = maxX;
      for (let i = pinXs.length - 2; i >= 0; i--) {
        pinXs[i] = Math.min(pinXs[i], pinXs[i + 1] - MIN_PIN_GAP);
      }
      // Guard left edge if there are many checkpoints
      if (pinXs[0] < minX) {
        const availSpan = Math.max(maxX - minX, 1);
        const step =
          pinXs.length > 1 ? availSpan / (pinXs.length - 1) : 0;
        for (let i = 0; i < pinXs.length; i++) {
          pinXs[i] = minX + i * step;
        }
      }
    }

    const checkpointCoords = sortedCps.map((cp, idx) => {
      const km = cp.km_downstream ?? 0;
      const trueX = xForKm(km);
      const pinX = pinXs[idx];
      const moved = Math.abs(pinX - trueX) > 0.5;
      const effectiveKm = moved ? ((pinX - PAD.left) / PLOT_W) * maxKm : km;
      const elevAtPoint =
        moved || cp.elevation_m == null
          ? interpolateElev(effectiveKm)
          : cp.elevation_m;
      const y = yForElev(elevAtPoint);
      return { cp, idx: idx + 1, pinX, y, elevAtPoint };
    });

    return {
      linePoints,
      areaPath,
      elevTicks,
      midKm,
      endKm,
      xForKm,
      yForElev,
      checkpointCoords,
    };
  }, [profile, river.checkpoints, river.length_km]);

  const wazeHex = WAZE_RISK_HEX[river.risk_level] ?? "#10B981";
  const selectedCoord = chart?.checkpointCoords.find(
    (c) => c.cp.id === selectedCheckpointId
  );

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
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3
            id="basin-profile-heading"
            className="text-sm font-semibold text-[#1F1C1A]"
          >
            Cómo baja el río
          </h3>
          <p className="mt-0.5 text-xs text-[#5C554E]">
            Cuanto más empinada la bajada, más rápido llega una crecida.
          </p>
        </div>

        <span className="inline-flex items-center gap-1.5 text-xs text-[#5C554E]">
          <CloudRain
            className={`h-3.5 w-3.5 ${
              rain12h >= 15 || rain3h >= 5
                ? "text-[#B33A22]"
                : rain12h >= 2 || rain3h >= 0.5
                ? "text-[#9A5B0A]"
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
          {selectedCoord && (
            <p className="mb-1.5 text-xs text-[#5C554E]">
              Balneario elegido:{" "}
              <span className="font-semibold text-[#1F1C1A] tabular-nums">
                {selectedCoord.cp.name} ·{" "}
                {fmtNum(selectedCoord.elevAtPoint, 0)} m
              </span>
            </p>
          )}

          <svg
            viewBox={`0 0 ${SVG_W} ${SVG_H}`}
            className="h-auto w-full select-none rounded-xl bg-[#F6F2EA] p-1"
            role="group"
            aria-label={`Cómo baja el ${river.name}: perfil de altura sobre el mar desde la naciente hasta los balnearios`}
          >
            <defs>
              <linearGradient
                id={`basin-fill-${river.slug}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop offset="0%" stopColor={wazeHex} stopOpacity="0.24" />
                <stop offset="100%" stopColor="#F6F2EA" stopOpacity="0.03" />
              </linearGradient>
            </defs>

            {/* Discreet Y axis title */}
            <text
              aria-hidden="true"
              x={PAD.left}
              y="12"
              textAnchor="start"
              className="fill-[#5C554E] text-[10.5px] font-medium"
            >
              Altura sobre el mar
            </text>

            {/* Y axis 3 elevation ticks + dashed guides */}
            {chart.elevTicks.map((tick) => {
              const y = chart.yForElev(tick);
              return (
                <g key={tick} aria-hidden="true">
                  <line
                    x1={PAD.left}
                    y1={y}
                    x2={SVG_W - PAD.right}
                    y2={y}
                    stroke="#E5DFD2"
                    strokeDasharray="3 3"
                    strokeWidth="1"
                  />
                  <text
                    x={PAD.left - 6}
                    y={y + 3.5}
                    textAnchor="end"
                    className="fill-[#5C554E] font-mono text-[10.5px]"
                  >
                    {tick} m
                  </text>
                </g>
              );
            })}

            {/* Slope area & curve in vivid Waze status color */}
            <path
              aria-hidden="true"
              d={chart.areaPath}
              fill={`url(#basin-fill-${river.slug})`}
            />
            <polyline
              aria-hidden="true"
              fill="none"
              stroke={wazeHex}
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={chart.linePoints}
            />

            {/* Selected checkpoint vertical drop line to X axis */}
            {selectedCoord && (
              <line
                aria-hidden="true"
                x1={selectedCoord.pinX}
                y1={selectedCoord.y}
                x2={selectedCoord.pinX}
                y2={PAD.top + PLOT_H}
                stroke="#1F1C1A"
                strokeDasharray="3 3"
                strokeWidth="1.25"
              />
            )}

            {/* Clickable checkpoint pins */}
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
                  <circle r={16} fill="transparent" />
                  <circle
                    r={13}
                    fill="none"
                    stroke="#255C42"
                    strokeWidth="2.25"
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
                    className={`font-sans text-[10.5px] font-semibold ${
                      isSelected ? "fill-[#FAF7F1]" : "fill-[#1F1C1A]"
                    }`}
                  >
                    {idx}
                  </text>
                </g>
              );
            })}

            {/* X axis baseline + 3 clear distance marks + discreet title */}
            <line
              aria-hidden="true"
              x1={PAD.left}
              y1={PAD.top + PLOT_H}
              x2={SVG_W - PAD.right}
              y2={PAD.top + PLOT_H}
              stroke="#DED7C9"
              strokeWidth="1"
            />
            <g aria-hidden="true">
              <text
                x={PAD.left}
                y={PAD.top + PLOT_H + 14}
                textAnchor="start"
                className="fill-[#5C554E] text-[10.5px]"
              >
                Naciente · 0 km
              </text>
              <text
                x={PAD.left + PLOT_W / 2}
                y={PAD.top + PLOT_H + 14}
                textAnchor="middle"
                className="fill-[#5C554E] font-mono text-[10.5px]"
              >
                {`${chart.midKm} km`}
              </text>
              <text
                x={SVG_W - PAD.right}
                y={PAD.top + PLOT_H + 14}
                textAnchor="end"
                className="fill-[#5C554E] text-[10.5px]"
              >
                {`Final · ${chart.endKm} km`}
              </text>
              <text
                x={PAD.left + PLOT_W / 2}
                y={SVG_H - 5}
                textAnchor="middle"
                className="fill-[#5C554E] text-[10.5px] font-medium"
              >
                Recorrido del río
              </text>
            </g>
          </svg>

          {/* Compact numbered chips matching map markers 1:1 */}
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
