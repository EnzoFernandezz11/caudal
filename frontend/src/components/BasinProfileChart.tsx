"use client";

import { useMemo } from "react";
import { CloudRain, TrendingDown } from "lucide-react";
import { fmtNum, RISK_META, type RiverDetail } from "@/lib/api";

interface BasinProfileChartProps {
  river: RiverDetail;
  selectedCheckpointId: string | null;
  onSelectCheckpoint: (id: string) => void;
}

const SVG_W = 640;
const SVG_H = 224;
const PAD = { top: 40, right: 28, bottom: 32, left: 52 };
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
    const minElev = Math.floor((rawMin - span * 0.08) / 50) * 50;
    const maxElev = Math.ceil((rawMax + span * 0.1) / 50) * 50;
    const elevRange = Math.max(maxElev - minElev, 50);

    const xForKm = (km: number) =>
      PAD.left + Math.min(1, Math.max(0, km / maxKm)) * PLOT_W;
    const yForElev = (elev: number) =>
      PAD.top + (1 - (elev - minElev) / elevRange) * PLOT_H;

    const linePoints = profile
      .map(
        (p) => `${fmtNum(xForKm(p.km), 1)},${fmtNum(yForElev(p.elevation_m), 1)}`
      )
      .join(" ");

    const areaPath = [
      `M ${fmtNum(xForKm(profile[0].km), 1)},${fmtNum(PAD.top + PLOT_H, 1)}`,
      ...profile.map(
        (p) =>
          `L ${fmtNum(xForKm(p.km), 1)},${fmtNum(yForElev(p.elevation_m), 1)}`
      ),
      `L ${fmtNum(xForKm(profile[profile.length - 1].km), 1)},${fmtNum(
        PAD.top + PLOT_H,
        1
      )}`,
      "Z",
    ].join(" ");

    const elevTicks = [minElev, Math.round((minElev + maxElev) / 2), maxElev];
    const kmStep = maxKm > 30 ? 10 : maxKm > 14 ? 5 : 2;
    const kmTicks: number[] = [];
    for (let k = 0; k <= maxKm; k += kmStep) {
      kmTicks.push(k);
    }
    if (kmTicks[kmTicks.length - 1] < maxKm - 0.5) {
      kmTicks.push(Number(fmtNum(maxKm, 1)));
    }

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

    const sortedCps = [...(river.checkpoints ?? [])]
      .map((cp, idx) => ({ cp, idx: idx + 1 }))
      .sort(
        (a, b) => (a.cp.km_downstream ?? 0) - (b.cp.km_downstream ?? 0)
      );

    let lastPinX = -Infinity;
    const checkpointCoords = sortedCps.map(({ cp, idx }) => {
      const km = cp.km_downstream ?? 0;
      const trueX = xForKm(km);
      const y = yForElev(cp.elevation_m ?? interpolateElev(km));
      let pinX = trueX;
      if (pinX - lastPinX < 18) {
        pinX = Math.min(PAD.left + PLOT_W - 6, lastPinX + 18);
      }
      lastPinX = pinX;
      return { cp, idx, trueX, pinX, y };
    });

    const hazardCoords = (river.hazards ?? []).map((hz) => {
      const km = hz.km_downstream ?? 0;
      return {
        hz,
        x: xForKm(km),
        y: yForElev(interpolateElev(km)),
      };
    });

    return {
      maxKm,
      linePoints,
      areaPath,
      elevTicks,
      kmTicks,
      xForKm,
      yForElev,
      checkpointCoords,
      hazardCoords,
    };
  }, [profile, river.checkpoints, river.hazards, river.length_km]);

  const riskHex = RISK_META[river.risk_level]?.hex ?? "#255C42";
  const selectedCp = (river.checkpoints ?? []).find(
    (c) => c.id === selectedCheckpointId
  );

  const headwaterName = river.headwater?.name ?? "Naciente";
  const headwaterElev = river.headwater?.elevation_m ?? 0;
  const balnearioName = river.balneario_ref?.name ?? "Balneario";
  const balnearioElev = river.balneario_ref?.elevation_m ?? 0;

  const traceStartElev = profile?.[0]?.elevation_m;
  const showsSeparateTraceStart =
    traceStartElev != null && Math.abs(traceStartElev - headwaterElev) >= 5;

  return (
    <section
      aria-labelledby="basin-profile-heading"
      className="border-t border-[#DED7C9] pt-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3
            id="basin-profile-heading"
            className="text-sm font-semibold text-[#1F1C1A]"
          >
            Perfil de cuenca y desnivel
          </h3>
          <p className="mt-0.5 text-xs text-[#5C554E]">
            {showsSeparateTraceStart ? (
              <>
                Traza desde{" "}
                <span className="font-mono font-semibold text-[#1F1C1A] tabular-nums">
                  {fmtNum(traceStartElev, 0)} m
                </span>{" "}
                (naciente {headwaterName}: {fmtNum(headwaterElev, 0)} m) hasta{" "}
                <span className="font-medium text-[#1F1C1A]">
                  {balnearioName}
                </span>{" "}
                ({fmtNum(balnearioElev, 0)} m)
              </>
            ) : (
              <>
                De{" "}
                <span className="font-medium text-[#1F1C1A]">
                  {headwaterName}
                </span>{" "}
                ({fmtNum(headwaterElev, 0)} m) a{" "}
                <span className="font-medium text-[#1F1C1A]">
                  {balnearioName}
                </span>{" "}
                ({fmtNum(balnearioElev, 0)} m)
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-[#5C554E]">
          <span className="inline-flex items-center gap-1.5">
            <CloudRain
              className="h-3.5 w-3.5 text-[#255C42]"
              aria-hidden="true"
            />
            <span>Cuenca alta:</span>
            <span className="font-mono font-semibold text-[#1F1C1A] tabular-nums">
              {fmtNum(river.rain_upper_3h_mm)} mm/3h
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {fmtNum(river.rain_upper_12h_mm)} mm/12h
            </span>
          </span>
          <span className="inline-flex items-center gap-1 font-mono font-semibold text-[#1F1C1A] tabular-nums">
            <TrendingDown
              className="h-3.5 w-3.5 text-[#5C554E]"
              aria-hidden="true"
            />
            −{fmtNum(river.elevation_drop_m, 0)} m
          </span>
        </div>
      </div>

      {!chart ? (
        <p className="mt-3 py-4 text-center text-xs text-[#5C554E]">
          Sin datos de perfil altimétrico para este cauce.
        </p>
      ) : (
        <div className="mt-3">
          <svg
            viewBox={`0 0 ${SVG_W} ${SVG_H}`}
            className="h-auto w-full select-none rounded-xl bg-[#F6F2EA] p-1"
            role="img"
            aria-label={`Perfil topográfico del ${river.name}: desnivel de ${fmtNum(
              river.elevation_drop_m,
              0
            )} metros en ${fmtNum(river.length_km)} kilómetros`}
          >
            <defs>
              <linearGradient
                id={`basin-fill-${river.slug}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop offset="0%" stopColor={riskHex} stopOpacity="0.2" />
                <stop offset="100%" stopColor="#F6F2EA" stopOpacity="0.04" />
              </linearGradient>
            </defs>

            {chart.elevTicks.map((tick) => {
              const y = chart.yForElev(tick);
              return (
                <g key={tick}>
                  <line
                    x1={PAD.left}
                    y1={y}
                    x2={SVG_W - PAD.right}
                    y2={y}
                    stroke="#DED7C9"
                    strokeDasharray="3 3"
                    strokeWidth="1"
                  />
                  <text
                    x={PAD.left - 8}
                    y={y + 4}
                    textAnchor="end"
                    className="fill-[#5C554E] font-mono text-[11px]"
                  >
                    {tick}m
                  </text>
                </g>
              );
            })}

            <path
              d={chart.areaPath}
              fill={`url(#basin-fill-${river.slug})`}
            />
            <polyline
              fill="none"
              stroke={riskHex}
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={chart.linePoints}
            />

            <g transform={`translate(${PAD.left}, 8)`}>
              <rect
                x="0"
                y="0"
                width="164"
                height="22"
                rx="11"
                fill="#1F1C1A"
              />
              <text
                x="11"
                y="14.5"
                className="fill-[#FAF7F1] font-mono text-[11px] font-medium"
              >
                {`Naciente · ${fmtNum(river.rain_upper_3h_mm)} mm/3h`}
              </text>
            </g>

            {chart.hazardCoords.map(({ hz, x, y }) => (
              <g key={hz.id} transform={`translate(${x}, ${y})`}>
                <title>{`${hz.label} (km ${fmtNum(hz.km_downstream)})`}</title>
                <polygon
                  points="0,-9 -4.5,-1 4.5,-1"
                  fill="#B33A22"
                  stroke="#FAF7F1"
                  strokeWidth="1"
                />
              </g>
            ))}

            {chart.checkpointCoords.map(({ cp, idx, trueX, pinX, y }) => {
              const isSelected = cp.id === selectedCheckpointId;
              return (
                <g key={cp.id}>
                  <line
                    x1={trueX}
                    y1={y}
                    x2={trueX}
                    y2={PAD.top + PLOT_H}
                    stroke={isSelected ? "#255C42" : "#DED7C9"}
                    strokeWidth={isSelected ? "1.5" : "1"}
                    strokeDasharray="2 2"
                  />
                  {Math.abs(pinX - trueX) > 1 && (
                    <line
                      x1={trueX}
                      y1={y}
                      x2={pinX}
                      y2={y}
                      stroke="#5C554E"
                      strokeWidth="1"
                    />
                  )}
                  <g
                    transform={`translate(${pinX}, ${y})`}
                    role="button"
                    tabIndex={0}
                    aria-label={`Seleccionar balneario ${cp.name}, km ${fmtNum(
                      cp.km_downstream
                    )}, ${fmtNum(cp.elevation_m, 0)} metros`}
                    onClick={() => onSelectCheckpoint(cp.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelectCheckpoint(cp.id);
                      }
                    }}
                    className="cursor-pointer focus:outline-none [&:focus-visible_.cp-focus-ring]:opacity-100"
                  >
                    <title>{`${idx}. ${cp.name} · km ${fmtNum(
                      cp.km_downstream
                    )} · ${fmtNum(cp.elevation_m, 0)} m`}</title>
                    <circle r={22} fill="transparent" />
                    <circle
                      r={14}
                      fill="none"
                      stroke="#255C42"
                      strokeWidth="2.5"
                      className="cp-focus-ring opacity-0 transition-opacity"
                    />
                    <circle
                      r={isSelected ? 11 : 9}
                      fill={isSelected ? "#1F1C1A" : "#FAF7F1"}
                      stroke="#1F1C1A"
                      strokeWidth={isSelected ? "2" : "1.5"}
                    />
                    <text
                      y="3.5"
                      textAnchor="middle"
                      className={`font-mono text-[11px] font-semibold ${
                        isSelected ? "fill-[#FAF7F1]" : "fill-[#1F1C1A]"
                      }`}
                    >
                      {idx}
                    </text>
                  </g>
                </g>
              );
            })}

            <line
              x1={PAD.left}
              y1={PAD.top + PLOT_H}
              x2={SVG_W - PAD.right}
              y2={PAD.top + PLOT_H}
              stroke="#DED7C9"
              strokeWidth="1"
            />
            {chart.kmTicks.map((km) => {
              const x = chart.xForKm(km);
              return (
                <g key={km} transform={`translate(${x}, ${PAD.top + PLOT_H})`}>
                  <line y1="0" y2="4" stroke="#DED7C9" strokeWidth="1" />
                  <text
                    y="17"
                    textAnchor="middle"
                    className="fill-[#5C554E] font-mono text-[11px]"
                  >
                    {km} km
                  </text>
                </g>
              );
            })}
          </svg>

          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#5C554E]">
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-full border border-[#1F1C1A] bg-[#FAF7F1]" />
                Balneario (tocá para centrar)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="inline-block h-0 w-0 border-x-4 border-b-[7px] border-x-transparent border-b-[#B33A22]"
                  aria-hidden="true"
                />
                Peligro del cauce
              </span>
            </div>
            {selectedCp && (
              <span className="font-mono text-[11px] font-semibold text-[#255C42] tabular-nums">
                {selectedCp.name} (km {fmtNum(selectedCp.km_downstream)})
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
