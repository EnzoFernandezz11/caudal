"use client";

import { useMemo } from "react";
import { AlertTriangle, MapPin } from "lucide-react";
import type { Checkpoint, Hazard, HazardType } from "@/lib/api";

interface RiverRouteTimelineProps {
  checkpoints: Checkpoint[];
  hazards: Hazard[];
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
  onFocusPoint,
}: RiverRouteTimelineProps) {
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
    <section
      aria-labelledby="route-timeline-heading"
      className="border-t border-[#DED7C9] pt-5"
    >
      <h3
        id="route-timeline-heading"
        className="text-sm font-semibold text-[#1F1C1A]"
      >
        Puntos con cuidado en este río
      </h3>
      <p className="mt-0.5 text-xs text-[#5C554E]">
        Azudes, vados y sectores donde conviene prestar más atención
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
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-[#9A5B0A]">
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
                    className="h-3 w-3 text-[#255C42]"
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
  );
}
