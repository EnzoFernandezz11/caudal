"use client";

import { useMemo } from "react";
import {
  AlertTriangle,
  ArrowDown,
  LifeBuoy,
  MapPin,
  MessageSquarePlus,
  Signal,
  SignalZero,
} from "lucide-react";
import ReportItem from "@/components/ReportItem";
import {
  fmtNum,
  formatCellSignal,
  HAZARD_TYPE_META,
  type Checkpoint,
  type Hazard,
  type Report,
} from "@/lib/api";

interface RiverRouteTimelineProps {
  headwaterName: string;
  headwaterElevation: number;
  checkpoints: Checkpoint[];
  hazards: Hazard[];
  selectedCheckpointId: string | null;
  confirmingReportId: string | null;
  confirmedReportIds: Set<string>;
  onSelectCheckpoint: (id: string) => void;
  onConfirmReport: (reportId: string) => void;
  onOpenReportForCheckpoint: (checkpointId: string) => void;
}

type TimelineNode =
  | {
      kind: "checkpoint";
      km: number;
      index: number;
      checkpoint: Checkpoint;
    }
  | {
      kind: "hazard";
      km: number;
      hazard: Hazard;
    };

export default function RiverRouteTimeline({
  headwaterName,
  headwaterElevation,
  checkpoints,
  hazards,
  selectedCheckpointId,
  confirmingReportId,
  confirmedReportIds,
  onSelectCheckpoint,
  onConfirmReport,
  onOpenReportForCheckpoint,
}: RiverRouteTimelineProps) {
  const nodes = useMemo<TimelineNode[]>(() => {
    const sortedCps = [...checkpoints].sort(
      (a, b) => (a.km_downstream ?? 0) - (b.km_downstream ?? 0)
    );
    const cpNodes: TimelineNode[] = sortedCps.map((cp, idx) => ({
      kind: "checkpoint",
      km: cp.km_downstream ?? 0,
      index: idx + 1,
      checkpoint: cp,
    }));
    const hzNodes: TimelineNode[] = hazards.map((hz) => ({
      kind: "hazard",
      km: hz.km_downstream ?? 0,
      hazard: hz,
    }));

    return [...cpNodes, ...hzNodes].sort((a, b) => {
      if (Math.abs(a.km - b.km) > 0.001) return a.km - b.km;
      return a.kind === "checkpoint" ? -1 : 1;
    });
  }, [checkpoints, hazards]);

  return (
    <section
      aria-labelledby="route-timeline-heading"
      className="rounded-xl border border-[#E2E6DF] bg-white p-4"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[#EEF0EB] pb-3">
        <div>
          <h2
            id="route-timeline-heading"
            className="text-sm font-bold text-[#14212B]"
          >
            Ruta fluvial aguas abajo
          </h2>
          <p className="mt-0.5 text-xs text-[#52626D]">
            Balnearios, vados y peligros del cauce en sentido de la corriente
          </p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full bg-[#EEF0EB] px-2.5 py-1 font-mono text-[11px] font-semibold text-[#14212B] tabular-nums">
          <ArrowDown className="h-3 w-3 text-[#0E7490]" aria-hidden="true" />
          {checkpoints.length} puntos
        </span>
      </div>

      {/* Upstream origin marker */}
      <div className="mt-3 flex items-center gap-2.5 rounded-lg border border-[#E2E6DF] bg-[#F6F7F4] px-3 py-2 text-xs">
        <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-[#14212B] font-mono text-[10px] font-bold text-white">
          ▲
        </span>
        <div className="min-w-0 flex-1">
          <span className="font-semibold text-[#14212B]">
            Cuenca alta · {headwaterName}
          </span>
          <span className="ml-2 font-mono text-[11px] text-[#52626D] tabular-nums">
            km 0.0 · {fmtNum(headwaterElevation, 0)} m s.n.m.
          </span>
        </div>
      </div>

      {nodes.length === 0 ? (
        <div className="mt-4 rounded-lg border border-dashed border-[#E2E6DF] p-5 text-center text-xs text-[#52626D]">
          No hay balnearios ni peligros cargados en esta ruta.
        </div>
      ) : (
        <ol className="relative mt-3 space-y-2.5 pl-6 before:absolute before:top-2 before:bottom-2 before:left-[11px] before:w-[2px] before:bg-[#D5DDD5]">
          {nodes.map((node) => {
            if (node.kind === "hazard") {
              const { hazard } = node;
              const meta = HAZARD_TYPE_META[hazard.type];
              return (
                <li key={`hz-${hazard.id}`} className="relative">
                  <span
                    aria-hidden="true"
                    className="absolute top-3 -left-[22px] flex h-4 w-4 items-center justify-center rounded-full border border-white bg-[#B45309] text-[9px] font-bold text-white shadow-xs"
                  >
                    !
                  </span>
                  <div className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB]/65 px-3 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${meta.colorClass}`}
                        >
                          <AlertTriangle
                            className="h-2.5 w-2.5"
                            aria-hidden="true"
                          />
                          {meta.label}
                        </span>
                        <span className="text-xs font-semibold text-[#14212B]">
                          {hazard.label}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-[#52626D] tabular-nums">
                        km {fmtNum(hazard.km_downstream)}
                      </span>
                    </div>
                    {hazard.description && (
                      <p className="mt-1 text-xs leading-relaxed text-[#52626D]">
                        {hazard.description}
                      </p>
                    )}
                  </div>
                </li>
              );
            }

            const { checkpoint: cp, index } = node;
            const isSelected = selectedCheckpointId === cp.id;
            const signal = formatCellSignal(cp.cell_signal);
            const activeReports = cp.active_reports ?? [];

            return (
              <li key={`cp-${cp.id}`} className="relative">
                <span
                  aria-hidden="true"
                  className={`absolute top-3.5 -left-[24px] flex h-5 w-5 items-center justify-center rounded-full border font-mono text-[10px] font-bold tabular-nums shadow-xs ${
                    isSelected
                      ? "border-[#0E7490] bg-[#0E7490] text-white"
                      : "border-[#14212B] bg-white text-[#14212B]"
                  }`}
                >
                  {index}
                </span>

                <div
                  className={`rounded-xl border transition-colors ${
                    isSelected
                      ? "border-[#0E7490] bg-[#F0F9FF]/50"
                      : "border-[#E2E6DF] bg-white hover:border-[#CBD2C7]"
                  }`}
                >
                  <div className="p-3">
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onSelectCheckpoint(cp.id)}
                        className="group min-w-0 flex-1 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490] rounded"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-[#14212B] group-hover:text-[#0E7490]">
                            {cp.name}
                          </span>
                          <span className="font-mono text-[11px] font-medium text-[#52626D] tabular-nums">
                            km {fmtNum(cp.km_downstream)} ·{" "}
                            {fmtNum(cp.elevation_m, 0)} m
                          </span>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => onOpenReportForCheckpoint(cp.id)}
                        aria-label={`Reportar estado en ${cp.name}`}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#E2E6DF] bg-[#F6F7F4] px-2 py-1 text-[11px] font-semibold text-[#14212B] hover:border-[#14212B] hover:bg-[#EEF0EB] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]"
                      >
                        <MessageSquarePlus
                          className="h-3 w-3 text-[#0E7490]"
                          aria-hidden="true"
                        />
                        Reportar
                      </button>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-medium ${
                          cp.has_lifeguard
                            ? "border-[#BFDBFE] bg-[#EFF6FF] text-[#1D4ED8]"
                            : "border-[#E2E6DF] bg-[#F6F7F4] text-[#52626D]"
                        }`}
                      >
                        <LifeBuoy className="h-3 w-3" aria-hidden="true" />
                        {cp.has_lifeguard ? "Con guardavidas" : "Sin guardavidas"}
                      </span>

                      <span
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-medium ${
                          signal.ok
                            ? "border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]"
                            : "border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]"
                        }`}
                      >
                        {signal.ok ? (
                          <Signal className="h-3 w-3" aria-hidden="true" />
                        ) : (
                          <SignalZero className="h-3 w-3" aria-hidden="true" />
                        )}
                        {signal.label}
                      </span>

                      <button
                        type="button"
                        onClick={() => onSelectCheckpoint(cp.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-[#E2E6DF] bg-white px-2 py-0.5 font-medium text-[#52626D] hover:border-[#0E7490] hover:text-[#0E7490] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]"
                      >
                        <MapPin className="h-3 w-3" aria-hidden="true" />
                        {isSelected ? "En mapa" : "Ver detalle"}
                      </button>
                    </div>

                    {cp.permanent_hazards?.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {cp.permanent_hazards.map((hzLabel) => (
                          <span
                            key={hzLabel}
                            className="inline-flex items-center rounded bg-[#EEF0EB] px-2 py-0.5 text-[11px] font-medium text-[#14212B]"
                          >
                            {hzLabel}
                          </span>
                        ))}
                      </div>
                    )}

                    {activeReports.length > 0 && (
                      <div className="mt-2.5 space-y-1.5 border-t border-[#EEF0EB] pt-2.5">
                        {activeReports.map((rep: Report) => (
                          <ReportItem
                            key={rep.id}
                            report={rep}
                            isConfirmed={confirmedReportIds.has(rep.id)}
                            isConfirming={confirmingReportId === rep.id}
                            onConfirm={onConfirmReport}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
