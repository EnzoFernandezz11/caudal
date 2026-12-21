export type RiskLevel = "bajo" | "precaucion" | "peligro" | "sin_datos";
export type AlertPhase = "none" | "preventivo" | "activo";
export type SpotAlertLevel = "none" | "precaucion" | "peligro";
export type RainLevel = "sin_lluvia" | "suave" | "fuerte";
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
  rain_3h_mm?: number | null;
  rain_station?: string | null;
  rain_status?: SensorStatus;
  rain_updated_at?: string | null;
}

export interface WeatherAlert {
  level: "amarillo" | "naranja" | "rojo";
  title: string;
  message: string;
  urgency?: string | null;
  expires?: string | null;
  source?: string;
  smn_url: string;
}

export interface RiverGeometry {
  type: "LineString";
  coordinates: [number, number][];
}

export interface EmergencyContact {
  name: string;
  phone?: string | null;
  distance_km?: number | null;
}

export interface RiverGauge {
  code: string;
  name: string;
  source: string;
  role: string;
  value_m: number | null;
  unit: string;
  delta_1h?: number | null;
  delta_3h?: number | null;
  excess_24h?: number | null;
  discharge_ls?: number | null;
  official_level?: string | null;
  is_flat_12h?: boolean;
  status: SensorStatus;
  updated_at?: string | null;
}

export interface RainGauge {
  code: string;
  name: string;
  source: string;
  rain_1h_mm?: number | null;
  rain_3h_mm?: number | null;
  rain_6h_mm?: number | null;
  rain_12h_mm?: number | null;
  rain_24h_mm?: number | null;
  status: SensorStatus;
  updated_at?: string | null;
}

export interface BasinContext {
  burned_ha_3y: number;
  burned_pct_upper: number;
  last_fire_date?: string | null;
  soil_saturated: boolean;
  convective_environment: boolean;
  cape_max_6h?: number | null;
  ensemble_p90_3h_mm?: number | null;
  ensemble_extreme_prob_pct?: number | null;
  wrf_next_3h_mm?: number | null;
  glm_flashes_15m?: number | null;
  lightning_jump: boolean;
  sat_rain_3h_mm?: number | null;
  sat_rain_6h_mm?: number | null;
  ina_cirsa_basin_level?: string | null;
  downstream_reservoir?: {
    code?: string;
    name?: string;
    spillway_m?: number;
    level_m?: number | null;
    updated_at?: string | null;
  } | null;
}

export interface MatteoSummary {
  reports_48h_count: number;
  max_rain_mm?: number | null;
  max_rain_station?: string | null;
  hail_reported: boolean;
  hail_stations: string[];
  latest_at?: string | null;
}

export interface RouteAlert {
  route: string;
  stretch: string;
  status: string;
  notes?: string | null;
  updated_at?: string | null;
  source: string;
  coverage?: string | null;
  coverage_note?: string | null;
}

export interface RiverSummary {
  slug: string;
  name: string;
  valley: string | null;
  risk_level: RiskLevel;
  alert_phase?: AlertPhase;
  basin_phase?: AlertPhase;
  headline: string;
  headline_detail?: string | null;
  rain_level: RainLevel | null;
  has_level_sensor: boolean;
  rain_upper_3h_mm: number | null;
  rain_upper_6h_mm?: number | null;
  rain_upper_12h_mm: number | null;
  rain_upper_24h_mm: number | null;
  forecast_next_3h_mm?: number | null;
  forecast_next_24h_mm?: number | null;
  weather_alert?: WeatherAlert | null;
  balneario_temp_c: number | null;
  balneario_weather_code: number | null;
  active_reports_count: number;
  ina_sensor: InaSensor | null;
  primary_gauge?: RiverGauge | null;
  basin_context?: BasinContext | null;
  geometry: RiverGeometry;
  length_km: number | null;
  elevation_drop_m: number | null;
  avg_slope_m_per_km?: number | null;
  checkpoints_count: number;
  checkpoint_names: string[];
  sources_status?: SourceStatus[];
  fetched_at: string;
}

export interface RiversResponse {
  updated_at: string;
  rivers: RiverSummary[];
}

export interface Report {
  id: number;
  river_slug: string;
  checkpoint_id: string;
  report_type: ReportType;
  note: string | null;
  confirmations: number;
  created_at: string;
  expires_at: string;
  last_confirmed_at?: string | null;
  note_moderated?: boolean;
  merged_into_existing?: boolean;
  moderation_notice?: string | null;
}

export interface RiverBreakdown {
  triggers: string[];
  explanation_bullets: string[];
}

export interface SourceStatus {
  name: string;
  status: SensorStatus | string;
  updated_at: string | null;
}

export interface BasinEndpoint {
  name: string | null;
  lat: number;
  lon: number;
  elevation_m: number | null;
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
  temp_c?: number | null;
  weather_code?: number | null;
  alert_level?: SpotAlertLevel;
  has_lifeguard: boolean | null;
  cell_signal: boolean | string | null;
  permanent_hazards: string[];
  safety_note: string | null;
  nearest_bomberos?: EmergencyContact | null;
  active_reports: Report[];
}

export interface Hazard {
  id: string | null;
  type: HazardType;
  label: string;
  lat: number;
  lon: number;
  km_downstream: number | null;
  source: string | null;
  severity: string | null;
  description: string | null;
}

export interface HourlyRain {
  time: string;
  mm: number;
}

export interface RiverDetail extends RiverSummary {
  breakdown: RiverBreakdown;
  sources_status: SourceStatus[];
  headwater: BasinEndpoint | null;
  balneario_ref: BasinEndpoint | null;
  elevation_profile: ElevationPoint[];
  checkpoints: Checkpoint[];
  hazards: Hazard[];
  gauges?: RiverGauge[];
  rain_gauges?: RainGauge[];
  matteo_community?: MatteoSummary | null;
  route_alerts?: RouteAlert[];
  rain_prev_72h_mm?: number | null;
  soil_moisture?: number | null;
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

const CLIENT_ID_STORAGE_KEY = "caudal:client-id";
const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export function getOrCreateClientId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const existing = window.localStorage.getItem(CLIENT_ID_STORAGE_KEY);
    if (existing && CLIENT_ID_PATTERN.test(existing)) {
      return existing;
    }
    const generated =
      typeof window.crypto?.randomUUID === "function"
        ? window.crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    window.localStorage.setItem(CLIENT_ID_STORAGE_KEY, generated);
    return generated;
  } catch {
    return null;
  }
}

export function createReport(payload: CreateReportPayload): Promise<Report> {
  const clientId = getOrCreateClientId();
  return apiFetch<Report>("/api/v1/reports", {
    method: "POST",
    headers: clientId ? { "X-Client-Id": clientId } : undefined,
    body: JSON.stringify(payload),
  });
}

export function confirmReport(reportId: number): Promise<Report> {
  const clientId = getOrCreateClientId();
  return apiFetch<Report>(
    `/api/v1/reports/${encodeURIComponent(String(reportId))}/confirm`,
    {
      method: "POST",
      headers: clientId ? { "X-Client-Id": clientId } : undefined,
    }
  );
}

export function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "");
}

export function fmtNum(v: number | null | undefined, digits = 1): string {
  return v == null || !Number.isFinite(v) ? "—" : v.toFixed(digits);
}

export function formatDischargeM3s(dischargeLs: number): string {
  if (!Number.isFinite(dischargeLs)) return "—";
  const m3s = dischargeLs / 1000;
  const digits = Math.abs(m3s) < 10 ? 2 : 1;
  return `${fmtNum(m3s, digits)} m³/s`;
}

export const WAZE_RISK_HEX: Record<RiskLevel, string> = {
  bajo: "#5B7065",
  precaucion: "#F59E0B",
  peligro: "#EF4444",
  sin_datos: "#64748B",
};

export const RISK_META: Record<
  RiskLevel,
  {
    label: string;
    hex: string;
    pillClass: string;
  }
> = {
  bajo: {
    label: "Sin alertas",
    hex: "#4A5A52",
    pillClass: "bg-[#EAEBE8] text-[#3B4A43] border-[#C8CFCB]",
  },
  precaucion: {
    label: "Precaución",
    hex: "#9A5B0A",
    pillClass: "bg-[#FBF2E1] text-[#9A5B0A] border-[#E6CE9E]",
  },
  peligro: {
    label: "Alerta crecida",
    hex: "#B33A22",
    pillClass: "bg-[#FCECE8] text-[#B33A22] border-[#E9C0B7]",
  },
  sin_datos: {
    label: "Sin datos",
    hex: "#52504D",
    pillClass: "bg-[#EAE7E1] text-[#52504D] border-[#D4CFC5]",
  },
};

export interface RiskDisplayMeta {
  label: string;
  hex: string;
  pillClass: string;
  isPreventive: boolean;
}

export function getRiskDisplayMeta(
  river: Pick<RiverSummary, "risk_level" | "alert_phase">
): RiskDisplayMeta {
  if (river.risk_level === "precaucion" && river.alert_phase === "preventivo") {
    return {
      label: "Aviso preventivo",
      hex: "#8A6220",
      pillClass: "bg-[#FBF6EC] text-[#7A5416] border-[#D6BC8B] border-dashed",
      isPreventive: true,
    };
  }
  const base = RISK_META[river.risk_level] ?? RISK_META.sin_datos;
  return { ...base, isPreventive: false };
}

export function buildHumanSummary(river: RiverSummary): string {
  const headline = river.headline?.trim();
  if (headline) {
    return headline;
  }
  if (river.risk_level === "peligro") {
    return "Alerta activa en las sierras: evitá el cauce y no cruces vados.";
  }
  if (river.risk_level === "precaucion") {
    return "Atención en las sierras: mantenete atento al nivel y color del agua.";
  }
  if (river.risk_level === "sin_datos") {
    return "Sin datos en vivo ahora: revisá el cielo y el agua antes de bajar al río.";
  }
  return "Sin alertas activas en las sierras: mirá igual el agua antes de entrar.";
}

export function isWarningReportType(type: ReportType): boolean {
  return (
    type === "vado_cortado" ||
    type === "agua_turbia" ||
    type === "corriente_fuerte"
  );
}

export const REPORT_TTL_LABEL: Record<ReportType, string> = {
  vado_cortado: "dura 2 h",
  agua_turbia: "dura 2 h",
  corriente_fuerte: "dura 1 h 30",
  guardavidas: "dura 3 h",
  tranquilo: "dura 45 min",
};

export const REPORT_TYPE_PRIORITY: Record<ReportType, number> = {
  vado_cortado: 3,
  agua_turbia: 2,
  corriente_fuerte: 1,
  guardavidas: 0,
  tranquilo: 0,
};

export function isReportActive(report: Report, nowMs = Date.now()): boolean {
  const expMs = Date.parse(report.expires_at);
  if (Number.isNaN(expMs)) return true;
  return expMs > nowMs;
}

export function sortReportsByPriority(reports: Report[]): Report[] {
  return [...reports].sort(
    (a, b) =>
      (REPORT_TYPE_PRIORITY[b.report_type] ?? 0) -
        (REPORT_TYPE_PRIORITY[a.report_type] ?? 0) ||
      b.confirmations - a.confirmations ||
      new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );
}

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
    badgeClass: "bg-[#FBF2E1] text-[#9A5B0A] border-[#E6CE9E]",
    dotHex: "#9A5B0A",
  },
  vado_cortado: {
    label: "Vado cortado",
    badgeClass: "bg-[#FCECE8] text-[#B33A22] border-[#E9C0B7]",
    dotHex: "#B33A22",
  },
  corriente_fuerte: {
    label: "Corriente fuerte",
    badgeClass: "bg-[#FBF2E1] text-[#9A5B0A] border-[#E6CE9E]",
    dotHex: "#9A5B0A",
  },
  guardavidas: {
    label: "Hay guardavidas",
    badgeClass: "bg-[#E6F0EA] text-[#255C42] border-[#BFD4C7]",
    dotHex: "#255C42",
  },
  tranquilo: {
    label: "Tranquilo / agua clara",
    badgeClass: "bg-[#E6F0EA] text-[#255C42] border-[#BFD4C7]",
    dotHex: "#255C42",
  },
};

export const HAZARD_TYPE_META: Record<
  HazardType,
  { label: string; colorClass: string }
> = {
  weir: {
    label: "Azud / resalto",
    colorClass: "bg-[#FBF2E1] text-[#9A5B0A] border-[#E6CE9E]",
  },
  ford: {
    label: "Vado inundable",
    colorClass: "bg-[#FCECE8] text-[#B33A22] border-[#E9C0B7]",
  },
  steep_drop: {
    label: "Quiebre de pendiente",
    colorClass: "bg-[#ECE6DA] text-[#1F1C1A] border-[#DED7C9]",
  },
  confluence: {
    label: "Confluencia",
    colorClass: "bg-[#E6F0EA] text-[#255C42] border-[#BFD4C7]",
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

export function formatExpiresIn(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const parsedMs = new Date(iso).getTime();
  if (Number.isNaN(parsedMs)) return null;
  const diffMs = parsedMs - Date.now();
  if (diffMs <= 0) return null;
  const diffMin = Math.round(diffMs / 60000);
  if (diffMin < 15) return "vence pronto";
  if (diffMin < 60) return `vence en ${diffMin} min`;
  const diffH = Math.max(1, Math.round(diffMin / 60));
  return `vence en ${diffH} h`;
}

export function parseHourlyTimestampMs(iso: string | null | undefined): number {
  if (!iso) return Number.NaN;
  const trimmed = iso.trim();
  const hasOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  const normalized = hasOffset ? trimmed : `${trimmed}-03:00`;
  return new Date(normalized).getTime();
}

export function formatClockTime(iso: string | null | undefined): string {
  const ms = parseHourlyTimestampMs(iso);
  if (Number.isNaN(ms)) return "—";
  return new Intl.DateTimeFormat("es-AR", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Argentina/Cordoba",
  }).format(new Date(ms));
}

export function formatCellSignal(
  signal: boolean | string | null | undefined
): {
  ok: boolean;
  label: string;
} {
  if (signal === null || signal === undefined) {
    return { ok: false, label: "Sin dato" };
  }
  if (typeof signal === "boolean") {
    return signal
      ? { ok: true, label: "Con señal" }
      : { ok: false, label: "Sin señal" };
  }
  const normalized = signal.trim().toLowerCase();
  if (!normalized) {
    return { ok: false, label: "Sin dato" };
  }
  if (
    normalized === "none" ||
    normalized === "sin_senal" ||
    normalized === "sin señal" ||
    normalized === "no" ||
    normalized === "false"
  ) {
    return { ok: false, label: "Sin señal" };
  }
  if (
    normalized === "baja" ||
    normalized === "low" ||
    normalized === "weak" ||
    normalized === "debil" ||
    normalized === "débil"
  ) {
    return { ok: false, label: "Señal baja" };
  }
  if (
    normalized === "media" ||
    normalized === "medium" ||
    normalized === "regular"
  ) {
    return { ok: true, label: "Señal media" };
  }
  if (
    normalized === "alta" ||
    normalized === "high" ||
    normalized === "good" ||
    normalized === "buena" ||
    normalized === "ok"
  ) {
    return { ok: true, label: "Señal alta" };
  }
  return { ok: true, label: signal };
}

export const LEGAL_NOTICE_PATH = "/aviso-legal";

export const DISCLAIMER_ACK_STORAGE_KEY = "caudal:disclaimer-ack:v1";

export const SAFETY_NOTICE =
  "Herramienta informativa, no oficial. Los datos y avisos son orientativos y pueden tener demoras o errores; respetá siempre guardavidas, Defensa Civil (103) y cartelería en el lugar.";
