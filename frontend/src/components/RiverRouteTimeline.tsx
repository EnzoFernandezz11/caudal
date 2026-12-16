"use client";

import { useMemo } from "react";
import {
  AlertTriangle,
  ArrowDown,
  LifeBuoy,
  MapPin,
  MessageSquarePlus,
  Mountain,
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
  confirmingReportId: number | null;
  confirmedReportIds: Set<number>;
  onSelectCheckpoint: (id: string) => void;
  onConfirmReport: (reportId: number) => void;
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
    const sortedCps = [...(checkpoints ?? [])].sort(
      (a, b) => (a.km_downstream ?? 0) - (b.km_downstream ?? 0)
    );
    const cpNodes: TimelineNode[] = sortedCps.map((cp, idx) => ({
      kind: "checkpoint",
      km: cp.km_downstream ?? 0,
      index: idx + 1,
      checkpoint: cp,
    }));
    const hzNodes: TimelineNode[] = (hazards ?? []).map((hz) => ({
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
      className="border-t border-[#DED7C9] pt-5"
    >
      <div className="flex items-center justify-between gap-2 pb-3">
        <div>
          <h3
            id="route-timeline-heading"
            className="text-sm font-semibold text-[#1F1C1A]"
          >
            Paradas y peligros aguas abajo
          </h3>
          <p className="mt-0.5 text-xs text-[#5C554E]">
            Balnearios, vados y saltos en sentido de la corriente
          </p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full bg-[#ECE6DA] px-2.5 py-1 font-mono text-[11px] font-medium text-[#1F1C1A] tabular-nums">
          <ArrowDown className="h-3 w-3 text-[#255C42]" aria-hidden="true" />
          {checkpoints.length} puntos
        </span>
      </div>

      <div className="flex items-center gap-2.5 border-t border-b border-[#DED7C9] py-2.5 text-xs">
        <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#1F1C1A] text-[#FAF7F1]">
          <Mountain className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <span className="font-semibold text-[#1F1C1A]">
            Cuenca alta · {headwaterName}
          </span>
          <span className="ml-2 font-mono text-[11px] text-[#5C554E] tabular-nums">
            km 0.0 · {fmtNum(headwaterElevation, 0)} m s.n.m.
          </span>
        </div>
      </div>

      {nodes.length === 0 ? (
        <p className="mt-4 py-4 text-center text-xs text-[#5C554E]">
          No hay balnearios ni peligros cargados en esta ruta.
        </p>
      ) : (
        <ol className="relative mt-3 divide-y divide-[#DED7C9] pl-6 before:absolute before:top-2 before:bottom-2 before:left-[11px] before:w-px before:bg-[#DED7C9]">
          {nodes.map((node) => {
            if (node.kind === "hazard") {
              const { hazard } = node;
              const meta = HAZARD_TYPE_META[hazard.type] ?? {
                label: hazard.type,
                colorClass: "bg-[#ECE6DA] text-[#1F1C1A] border-[#DED7C9]",
              };
              return (
                <li key={`hz-${hazard.id}`} className="relative py-3">
                  <span
                    aria-hidden="true"
                    className="absolute top-3.5 -left-[21px] flex h-4 w-4 items-center justify-center rounded-full border border-[#FAF7F1] bg-[#B33A22] text-[11px] font-bold text-[#FAF7F1]"
                  >
                    !
                  </span>
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${meta.colorClass}`}
                      >
                        <AlertTriangle
                          className="h-2.5 w-2.5"
                          aria-hidden="true"
                        />
                        {meta.label}
                      </span>
                      <span className="text-xs font-semibold text-[#1F1C1A]">
                        {hazard.label}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] text-[#5C554E] tabular-nums">
                      km {fmtNum(hazard.km_downstream)}
                    </span>
                  </div>
                  {hazard.description && (
                    <p className="mt-1 text-xs leading-relaxed text-[#5C554E]">
                      {hazard.description}
                    </p>
                  )}
                </li>
              );
            }

            const { checkpoint: cp, index } = node;
            const isSelected = selectedCheckpointId === cp.id;
            const signal = formatCellSignal(cp.cell_signal);
            const activeReports = cp.active_reports ?? [];

            return (
              <li
                key={`cp-${cp.id}`}
                className={`relative py-3 ${
                  isSelected ? "bg-[#E6F0EA]/35 -mx-2 px-2 rounded-lg" : ""
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`absolute top-3.5 -left-[23px] flex h-5 w-5 items-center justify-center rounded-full border font-mono text-[11px] font-semibold tabular-nums ${
                    isSelected
                      ? "border-[#1F1C1A] bg-[#1F1C1A] text-[#FAF7F1]"
                      : "border-[#1F1C1A] bg-[#FAF7F1] text-[#1F1C1A]"
                  }`}
                >
                  {index}
                </span>

                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectCheckpoint(cp.id)}
                    className="group min-w-0 flex-1 text-left cursor-pointer rounded"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-[#1F1C1A] group-hover:text-[#255C42]">
                        {cp.name}
                      </span>
                      <span className="font-mono text-[11px] text-[#5C554E] tabular-nums">
                        km {fmtNum(cp.km_downstream)} ·{" "}
                        {fmtNum(cp.elevation_m, 0)} m
                      </span>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => onOpenReportForCheckpoint(cp.id)}
                    aria-label={`Avisar estado en ${cp.name}`}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#DED7C9] bg-[#FAF7F1] px-2.5 py-1 text-[11px] font-semibold text-[#1F1C1A] hover:border-[#1F1C1A] cursor-pointer"
                  >
                    <MessageSquarePlus
                      className="h-3 w-3 text-[#9A5B0A]"
                      aria-hidden="true"
                    />
                    Avisar
                  </button>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium ${
                      cp.has_lifeguard
                        ? "border-[#BFD4C7] bg-[#E6F0EA] text-[#255C42]"
                        : "border-[#DED7C9] bg-[#F6F2EA] text-[#5C554E]"
                    }`}
                  >
                    <LifeBuoy className="h-3 w-3" aria-hidden="true" />
                    {cp.has_lifeguard ? "Con guardavidas" : "Sin guardavidas"}
                  </span>

                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium ${
                      signal.ok
                        ? "border-[#BFD4C7] bg-[#E6F0EA] text-[#255C42]"
                        : "border-[#E9C0B7] bg-[#FCECE8] text-[#B33A22]"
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
                    className="inline-flex items-center gap-1 rounded-full border border-[#DED7C9] bg-[#FAF7F1] px-2 py-0.5 font-medium text-[#5C554E] hover:border-[#1F1C1A] hover:text-[#1F1C1A] cursor-pointer"
                  >
                    <MapPin className="h-3 w-3" aria-hidden="true" />
                    {isSelected ? "En mapa" : "Centrar"}
                  </button>
                </div>

                {cp.permanent_hazards?.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {cp.permanent_hazards.map((hzLabel) => (
                      <span
                        key={hzLabel}
                        className="inline-flex items-center rounded-full bg-[#ECE6DA] px-2.5 py-0.5 text-[11px] font-medium text-[#1F1C1A]"
                      >
                        {hzLabel}
                      </span>
                    ))}
                  </div>
                )}

                {activeReports.length > 0 && (
                  <div className="mt-2.5 space-y-2 border-t border-[#DED7C9] pt-2.5">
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
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
