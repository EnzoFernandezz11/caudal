"use client";

import { useMemo } from "react";
import { AlertTriangle, Clock, MapPin } from "lucide-react";
import {
  formatExpiresIn,
  formatRelativeTime,
  isSevereReportType,
  isWarningReportType,
  REPORT_TYPE_META,
  type Checkpoint,
  type Hazard,
  type HazardType,
  type Report,
} from "@/lib/api";

interface RiverRouteTimelineProps {
  checkpoints: Checkpoint[];
  hazards: Hazard[];
  activeReports?: Report[];
  checkpointNameById?: Map<string, string>;
  onSelectCheckpoint?: (id: string) => void;
  onFocusPoint: (point: {
    lat: number;
    lon: number;
    hazardId?: string;
  }) => void;
}

const EVERYDAY_HAZARD_TYPE: Record<HazardType, string> = {
  weir: "Azud o salto de agua",
  ford: "Vado que se corta al crecer",
  steep_drop: "Bajada con corriente fuerte",
  confluence: "Unión de arroyos",
};

interface CarePointItem {
  key: string;
  hazardId?: string;
  km: number;
  kindLabel: string;
  title: string;
  description: string | null;
  lat: number;
  lon: number;
}

export default function RiverRouteTimeline({
  checkpoints,
  hazards,
  activeReports = [],
  checkpointNameById,
  onSelectCheckpoint,
  onFocusPoint,
}: RiverRouteTimelineProps) {
  const warningReports = useMemo(
    () =>
      [...(activeReports ?? [])]
        .filter((r) => isWarningReportType(r.report_type))
        .sort(
          (a, b) =>
            Number(isSevereReportType(b.report_type)) -
              Number(isSevereReportType(a.report_type)) ||
            new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        ),
    [activeReports]
  );

  const items = useMemo<CarePointItem[]>(() => {
    const curated: CarePointItem[] = (hazards ?? []).map((hz) => ({
      key: `hz-${hz.id}`,
      hazardId: hz.id,
      km: hz.km_downstream ?? 0,
      kindLabel: EVERYDAY_HAZARD_TYPE[hz.type] ?? "Punto de cuidado",
      title: hz.label,
      description: hz.description,
      lat: hz.lat,
      lon: hz.lon,
    }));

    if (curated.length > 0) {
      return curated.sort((a, b) => a.km - b.km);
    }

    return (checkpoints ?? [])
      .filter((cp) => (cp.permanent_hazards?.length ?? 0) > 0 || cp.safety_note)
      .sort((a, b) => (a.km_downstream ?? 0) - (b.km_downstream ?? 0))
      .map((cp) => ({
        key: `cp-${cp.id}`,
        km: cp.km_downstream ?? 0,
        kindLabel: "Cuidado en balneario",
        title: cp.name,
        description: cp.safety_note ?? cp.permanent_hazards.join(", "),
        lat: cp.lat,
        lon: cp.lon,
      }));
  }, [checkpoints, hazards]);

  return (
    <div className="space-y-5">
      {warningReports.length > 0 && (
        <section
          aria-labelledby="temporal-alerts-heading"
          className="border-t border-[#DED7C9] pt-5"
        >
          <h3
            id="temporal-alerts-heading"
            className="text-sm font-semibold text-[#1F1C1A]"
          >
            Alertas temporales activas (ahora)
          </h3>
          <p className="mt-0.5 text-xs text-[#5C554E]">
            Avisos recientes de gente en el cauce; caducan a las 4 horas
          </p>

          <ul className="mt-3 divide-y divide-[#DED7C9] border-t border-[#DED7C9]">
            {warningReports.map((rep) => {
              const meta = REPORT_TYPE_META[rep.report_type] ?? {
                label: rep.report_type,
                badgeClass: "bg-[#FBF2E1] text-[#9A5B0A] border-[#E6CE9E]",
                dotHex: "#9A5B0A",
              };
              const cpName =
                checkpointNameById?.get(rep.checkpoint_id) ?? rep.checkpoint_id;
              const expiresIn = formatExpiresIn(rep.expires_at);
              const timeMeta = [
                formatRelativeTime(rep.created_at),
                expiresIn,
              ]
                .filter(Boolean)
                .join(" · ");

              return (
                <li key={rep.id} className="py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${meta.badgeClass}`}
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: meta.dotHex }}
                            aria-hidden="true"
                          />
                          {meta.label}
                        </span>
                        <span className="inline-flex items-center gap-1 text-[11px] text-[#5C554E]">
                          <Clock className="h-3 w-3" aria-hidden="true" />
                          {timeMeta}
                        </span>
                      </div>
                      <p className="mt-1 text-sm font-semibold text-[#1F1C1A]">
                        {cpName}
                      </p>
                      {rep.note && (
                        <p className="mt-0.5 text-xs leading-relaxed text-[#5C554E]">
                          {rep.note}
                        </p>
                      )}
                    </div>

                    {onSelectCheckpoint && (
                      <button
                        type="button"
                        onClick={() => onSelectCheckpoint(rep.checkpoint_id)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#DED7C9] bg-[#F6F2EA] px-3 py-1.5 text-xs font-semibold text-[#1F1C1A] hover:border-[#1F1C1A] cursor-pointer"
                      >
                        <MapPin
                          className="h-3 w-3 text-[#B33A22]"
                          aria-hidden="true"
                        />
                        <span>Ver en mapa</span>
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section
        aria-labelledby="route-timeline-heading"
        className="border-t border-[#DED7C9] pt-5"
      >
        <h3
          id="route-timeline-heading"
          className="text-sm font-semibold text-[#1F1C1A]"
        >
          Cuidados fijos del río
        </h3>
        <p className="mt-0.5 text-xs text-[#5C554E]">
          Azudes, vados y sectores que siempre piden atención, aunque el río
          esté tranquilo
        </p>

        {items.length === 0 ? (
          <p className="mt-4 py-4 text-center text-xs text-[#5C554E]">
            No hay saltos ni vados especiales marcados en este tramo.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-[#DED7C9] border-t border-[#DED7C9]">
            {items.map((item) => (
              <li key={item.key} className="py-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-[#8A6220]">
                      <AlertTriangle
                        className="h-3 w-3 shrink-0"
                        aria-hidden="true"
                      />
                      <span>{item.kindLabel}</span>
                    </div>
                    <p className="mt-0.5 text-sm font-semibold text-[#1F1C1A]">
                      {item.title}
                    </p>
                    {item.description && (
                      <p className="mt-1 text-xs leading-relaxed text-[#5C554E]">
                        {item.description}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      onFocusPoint({
                        lat: item.lat,
                        lon: item.lon,
                        hazardId: item.hazardId,
                      })
                    }
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#DED7C9] bg-[#F6F2EA] px-3 py-1.5 text-xs font-semibold text-[#1F1C1A] hover:border-[#1F1C1A] cursor-pointer"
                  >
                    <MapPin
                      className="h-3 w-3 text-[#8A6220]"
                      aria-hidden="true"
                    />
                    <span>Ver en mapa</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
