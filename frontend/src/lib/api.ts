export type RiskLevel = "bajo" | "precaucion" | "peligro" | "sin_datos";
export type SensorStatus = "live" | "stale" | "unavailable";
export type ReportType =
  | "agua_turbia"
  | "vado_cortado"
  | "corriente_fuerte"
  | "guardavidas"
  | "tranquilo";
export type HazardType = "steep_drop" | "weir" | "ford" | "confluence";

export interface InaSensor {
  station: string;
  value: number | null;
  unit: string;
  delta_3h: number | null;
  updated_at: string | null;
  status: SensorStatus;
}

export interface FloodEta {
  active: boolean;
  message: string;
  min_hours: number | null;
  max_hours: number | null;
}

export interface RiverGeometry {
  type: "LineString";
  coordinates: [number, number][];
}

export interface RiverSummary {
  slug: string;
  name: string;
  valley: string;
  irc_score: number | null;
  risk_level: RiskLevel;
  headline: string;
  rain_upper_3h_mm: number | null;
  rain_upper_12h_mm: number | null;
  rain_upper_24h_mm: number | null;
  balneario_temp_c: number | null;
  balneario_weather_code: number | null;
  active_reports_count: number;
  ina_sensor: InaSensor | null;
  flood_eta: FloodEta | null;
  geometry: RiverGeometry;
  length_km: number | null;
  elevation_drop_m: number | null;
  checkpoints_count: number;
  checkpoint_names: string[];
}

export interface RiversResponse {
  updated_at: string;
  rivers: RiverSummary[];
}

export interface Report {
  id: string;
  river_slug: string;
  checkpoint_id: string;
  report_type: ReportType;
  note: string | null;
  confirmations: number;
  created_at: string;
  expires_at: string;
}

export interface RiverBreakdown {
  rain_score: number;
  sensor_score: number;
  glofas_score: number;
  reports_score: number;
  soil_multiplier: number;
  slope_multiplier: number;
  weights_used: Record<string, number>;
  explanation_bullets: string[];
}

export interface SourceStatus {
  name: string;
  status: SensorStatus | string;
  updated_at: string | null;
}

export interface BasinEndpoint {
  name: string;
  lat: number;
  lon: number;
  elevation_m: number;
}

export interface ElevationPoint {
  km: number;
  lat: number;
  lon: number;
  elevation_m: number;
  slope_m_per_km: number;
}

export interface Checkpoint {
  id: string;
  name: string;
  lat: number;
  lon: number;
  km_downstream: number | null;
  elevation_m: number | null;
  has_lifeguard: boolean;
  cell_signal: boolean | string;
  permanent_hazards: string[];
  safety_note: string | null;
  active_reports: Report[];
}

export interface Hazard {
  id: string;
  type: HazardType;
  label: string;
  lat: number;
  lon: number;
  km_downstream: number | null;
  source: string;
  severity: string;
  description: string | null;
}

export interface HourlyRain {
  time: string;
  mm: number;
}

export interface RiverDetail extends RiverSummary {
  breakdown: RiverBreakdown;
  sources_status: SourceStatus[];
  headwater: BasinEndpoint;
  balneario_ref: BasinEndpoint;
  elevation_profile: ElevationPoint[];
  checkpoints: Checkpoint[];
  hazards: Hazard[];
  active_reports: Report[];
  hourly_rain_upper: HourlyRain[];
}

export interface CreateReportPayload {
  river_slug: string;
  checkpoint_id: string;
  report_type: ReportType;
  note?: string;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

const API_BASE =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") ||
  "http://127.0.0.1:8000";

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
    cache: "no-store",
  });

  if (!res.ok) {
    let detail = `Error ${res.status}`;
    try {
      const body = (await res.json()) as {
        detail?: string | Array<{ msg?: string; loc?: Array<string | number> }>;
        message?: string;
      };
      if (typeof body.detail === "string" && body.detail) {
        detail = body.detail;
      } else if (Array.isArray(body.detail) && body.detail.length > 0) {
        const msgs = body.detail
          .map((item) => item?.msg)
          .filter((m): m is string => Boolean(m));
        if (msgs.length > 0) detail = msgs.join(". ");
      } else if (body.message) {
        detail = body.message;
      }
    } catch {
      // ignore non-JSON error body
    }
    throw new ApiError(detail, res.status);
  }

  return (await res.json()) as T;
}

// shortcut: client-side on-demand fetch without background polling; add SWR/interval polling when push freshness is required
export function getRivers(): Promise<RiversResponse> {
  return apiFetch<RiversResponse>("/api/v1/rivers");
}

export function getRiverDetail(slug: string): Promise<RiverDetail> {
  return apiFetch<RiverDetail>(`/api/v1/rivers/${encodeURIComponent(slug)}`);
}

export function createReport(payload: CreateReportPayload): Promise<Report> {
  return apiFetch<Report>("/api/v1/reports", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function confirmReport(reportId: string): Promise<Report> {
  return apiFetch<Report>(
    `/api/v1/reports/${encodeURIComponent(reportId)}/confirm`,
    { method: "POST" }
  );
}

export function fmtNum(v: number | null | undefined, digits = 1): string {
  return v == null || !Number.isFinite(v) ? "—" : v.toFixed(digits);
}

export function formatFloodEtaWindow(eta: FloodEta): string | null {
  if (eta.min_hours == null || eta.max_hours == null) return null;
  // Avoid duplicating window if backend message already states hours
  if (/\d+\s*[–-]\s*\d+\s*h|horas?|ventana/i.test(eta.message)) {
    return null;
  }
  return `${fmtNum(eta.min_hours, 1)}–${fmtNum(eta.max_hours, 1)} h`;
}

export const RISK_META: Record<
  RiskLevel,
  {
    label: string;
    hex: string;
    textClass: string;
    bgSoftClass: string;
    borderClass: string;
    pillClass: string;
  }
> = {
  bajo: {
    label: "Bajo",
    hex: "#059669",
    textClass: "text-[#059669]",
    bgSoftClass: "bg-[#ECFDF5]",
    borderClass: "border-[#A7F3D0]",
    pillClass: "bg-[#ECFDF5] text-[#047857] border-[#A7F3D0]",
  },
  precaucion: {
    label: "Precaución",
    hex: "#D97706",
    textClass: "text-[#B45309]",
    bgSoftClass: "bg-[#FFFBEB]",
    borderClass: "border-[#FDE68A]",
    pillClass: "bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]",
  },
  peligro: {
    label: "Peligro",
    hex: "#DC2626",
    textClass: "text-[#DC2626]",
    bgSoftClass: "bg-[#FEF2F2]",
    borderClass: "border-[#FECACA]",
    pillClass: "bg-[#FEF2F2] text-[#B91C1C] border-[#FECACA]",
  },
  sin_datos: {
    label: "Sin datos en vivo",
    hex: "#475569",
    textClass: "text-[#475569]",
    bgSoftClass: "bg-[#F1F5F9]",
    borderClass: "border-[#CBD5E1]",
    pillClass: "bg-[#F1F5F9] text-[#334155] border-[#CBD5E1]",
  },
};

export const REPORT_TYPE_META: Record<
  ReportType,
  {
    label: string;
    badgeClass: string;
    dotHex: string;
  }
> = {
  agua_turbia: {
    label: "Agua turbia / creciendo",
    badgeClass: "bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]",
    dotHex: "#D97706",
  },
  vado_cortado: {
    label: "Vado cortado",
    badgeClass: "bg-[#FEF2F2] text-[#B91C1C] border-[#FECACA]",
    dotHex: "#DC2626",
  },
  corriente_fuerte: {
    label: "Corriente fuerte",
    badgeClass: "bg-[#FEF2F2] text-[#B91C1C] border-[#FECACA]",
    dotHex: "#DC2626",
  },
  guardavidas: {
    label: "Hay guardavidas",
    badgeClass: "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]",
    dotHex: "#2563EB",
  },
  tranquilo: {
    label: "Tranquilo / agua clara",
    badgeClass: "bg-[#ECFDF5] text-[#047857] border-[#A7F3D0]",
    dotHex: "#059669",
  },
};

export const HAZARD_TYPE_META: Record<
  HazardType,
  { label: string; colorClass: string }
> = {
  weir: {
    label: "Azud / resalto",
    colorClass: "bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]",
  },
  ford: {
    label: "Vado inundable",
    colorClass: "bg-[#FEF2F2] text-[#B91C1C] border-[#FECACA]",
  },
  steep_drop: {
    label: "Quiebre de pendiente",
    colorClass: "bg-[#EEF0EB] text-[#14212B] border-[#CBD2C7]",
  },
  confluence: {
    label: "Confluencia",
    colorClass: "bg-[#EFF6FF] text-[#1E40AF] border-[#BFDBFE]",
  },
};

export function weatherCodeToLabel(code: number | null | undefined): string {
  if (code === null || code === undefined) return "Sin dato";
  if (code === 0) return "Despejado";
  if (code === 1 || code === 2) return "Algo nublado";
  if (code === 3) return "Nublado";
  if (code === 45 || code === 48) return "Niebla";
  if (code >= 51 && code <= 57) return "Llovizna";
  if (code >= 61 && code <= 67) return "Lluvia";
  if (code >= 71 && code <= 77) return "Nieve / aguanieve";
  if (code >= 80 && code <= 82) return "Chaparrones";
  if (code >= 85 && code <= 86) return "Nieve intensa";
  if (code === 95) return "Tormenta";
  if (code === 96 || code === 99) return "Tormenta con granizo";
  return `Tiempo (${code})`;
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "sin dato";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "sin dato";

  const diffMs = Date.now() - parsed.getTime();
  const diffMin = Math.max(0, Math.round(diffMs / 60000));

  if (diffMin < 1) return "recién";
  if (diffMin < 60) return `hace ${diffMin} min`;
  const diffH = Math.round(diffMin / 60);
  if (diffH < 24) return `hace ${diffH} h`;
  const diffD = Math.round(diffH / 24);
  return `hace ${diffD} d`;
}

export function formatClockTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "—";
  return new Intl.DateTimeFormat("es-AR", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(parsed);
}

export function formatCellSignal(signal: boolean | string): {
  ok: boolean;
  label: string;
} {
  if (typeof signal === "boolean") {
    return signal
      ? { ok: true, label: "Con señal" }
      : { ok: false, label: "Sin señal" };
  }
  const normalized = signal.toLowerCase();
  if (
    normalized === "none" ||
    normalized === "sin_senal" ||
    normalized === "no" ||
    normalized === "false"
  ) {
    return { ok: false, label: "Sin señal" };
  }
  if (normalized === "weak" || normalized === "debil") {
    return { ok: true, label: "Señal débil" };
  }
  return { ok: true, label: signal === "good" ? "Señal OK" : signal };
}

export const SAFETY_NOTICE =
  "Datos orientativos en tiempo real. En las sierras una creciente puede llegar sin lluvia local. Respetá siempre guardavidas, Defensa Civil y cartelería.";
