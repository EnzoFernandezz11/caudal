from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from app.services.moderation import sanitize_note_text

ReportType = Literal[
    "agua_turbia",
    "vado_cortado",
    "corriente_fuerte",
    "guardavidas",
    "tranquilo",
]
RiskLevel = Literal["bajo", "precaucion", "peligro", "sin_datos"]
AlertPhase = Literal["none", "preventivo", "activo"]
SpotAlertLevel = Literal["none", "precaucion", "peligro"]
RainLevel = Literal["sin_lluvia", "suave", "fuerte"]
InaStatus = Literal["live", "stale", "unavailable"]


class ReportCreate(BaseModel):
    river_slug: str = Field(min_length=1, max_length=80)
    checkpoint_id: str = Field(min_length=1, max_length=80)
    report_type: ReportType
    note: str | None = None

    @field_validator("river_slug", "checkpoint_id")
    @classmethod
    def _strip_required(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Campo requerido")
        return cleaned

    @field_validator("note")
    @classmethod
    def _clean_note(cls, v: str | None) -> str | None:
        cleaned = sanitize_note_text(v)
        if cleaned is None:
            return None
        if len(cleaned) > 120:
            raise ValueError("La nota no puede superar los 120 caracteres")
        return cleaned


class ReportOut(BaseModel):
    id: int
    river_slug: str
    checkpoint_id: str
    report_type: ReportType
    note: str | None = None
    confirmations: int
    created_at: str
    expires_at: str
    last_confirmed_at: str | None = None
    note_moderated: bool = False
    merged_into_existing: bool = False
    moderation_notice: str | None = None


class InaSensorOut(BaseModel):
    station: str
    value: float | None = None
    unit: str = "m"
    delta_3h: float | None = None
    updated_at: str | None = None
    status: InaStatus
    rain_3h_mm: float | None = None
    rain_station: str | None = None
    rain_status: InaStatus = "unavailable"
    rain_updated_at: str | None = None


class WeatherAlertOut(BaseModel):
    level: Literal["amarillo", "naranja", "rojo"]
    title: str
    message: str
    urgency: str | None = None
    expires: str | None = None
    source: str = "SMN"
    smn_url: str = "https://www.smn.gob.ar/alertas"


class SourceStatusItem(BaseModel):
    name: str
    status: str
    updated_at: str | None = None


class RiskBreakdownOut(BaseModel):
    triggers: list[str] = Field(default_factory=list)
    explanation_bullets: list[str] = Field(default_factory=list)


class LocationRefOut(BaseModel):
    name: str | None = None
    lat: float
    lon: float
    elevation_m: float | None = None


class ElevationPointOut(BaseModel):
    km: float
    lat: float
    lon: float
    elevation_m: float
    slope_m_per_km: float


class EmergencyContactOut(BaseModel):
    name: str
    phone: str | None = None
    distance_km: float | None = None


class RiverGaugeOut(BaseModel):
    code: str
    name: str
    source: str
    role: str = "primary"
    value_m: float | None = None
    unit: str = "m"
    delta_1h: float | None = None
    delta_3h: float | None = None
    excess_24h: float | None = None
    discharge_ls: float | None = None
    official_level: str | None = None
    is_flat_12h: bool = False
    status: InaStatus = "unavailable"
    updated_at: str | None = None


class RainGaugeOut(BaseModel):
    code: str
    name: str
    source: str
    rain_1h_mm: float | None = None
    rain_3h_mm: float | None = None
    rain_6h_mm: float | None = None
    rain_12h_mm: float | None = None
    rain_24h_mm: float | None = None
    status: InaStatus = "unavailable"
    updated_at: str | None = None


class BasinContextOut(BaseModel):
    burned_ha_3y: float = 0.0
    burned_pct_upper: float = 0.0
    last_fire_date: str | None = None
    soil_saturated: bool = False
    convective_environment: bool = False
    cape_max_6h: float | None = None
    ensemble_p90_3h_mm: float | None = None
    ensemble_extreme_prob_pct: float | None = None
    wrf_next_3h_mm: float | None = None
    glm_flashes_15m: int | None = None
    lightning_jump: bool = False
    sat_rain_3h_mm: float | None = None
    sat_rain_6h_mm: float | None = None
    ina_cirsa_basin_level: str | None = None
    downstream_reservoir: dict[str, Any] | None = None


class MatteoSummaryOut(BaseModel):
    reports_48h_count: int = 0
    max_rain_mm: float | None = None
    max_rain_station: str | None = None
    hail_reported: bool = False
    hail_stations: list[str] = Field(default_factory=list)
    latest_at: str | None = None


class RouteAlertOut(BaseModel):
    route: str
    stretch: str = ""
    status: str
    notes: str | None = None
    updated_at: str | None = None
    source: str = "Vialidad Nacional"


class CheckpointOut(BaseModel):
    id: str
    name: str
    lat: float
    lon: float
    has_lifeguard: bool | None = None
    cell_signal: str | None = None
    permanent_hazards: list[str] = Field(default_factory=list)
    safety_note: str | None = None
    km_downstream: float | None = None
    elevation_m: float | None = None
    temp_c: float | None = None
    weather_code: int | None = None
    alert_level: SpotAlertLevel = "none"
    nearest_bomberos: EmergencyContactOut | None = None
    active_reports: list[ReportOut] = Field(default_factory=list)


class HazardOut(BaseModel):
    id: str | None = None
    label: str
    type: str
    lat: float
    lon: float
    km_downstream: float | None = None
    source: str | None = None
    severity: str | None = None
    description: str | None = None


class RiverSummaryOut(BaseModel):
    slug: str
    name: str
    valley: str | None = None
    length_km: float | None = None
    elevation_drop_m: float | None = None
    avg_slope_m_per_km: float | None = None
    risk_level: RiskLevel
    alert_phase: AlertPhase = "none"
    basin_phase: AlertPhase = "none"
    headline: str
    headline_detail: str | None = None
    rain_level: RainLevel | None = None
    has_level_sensor: bool = False
    rain_upper_3h_mm: float | None = None
    rain_upper_6h_mm: float | None = None
    rain_upper_12h_mm: float | None = None
    rain_upper_24h_mm: float | None = None
    forecast_next_3h_mm: float | None = None
    forecast_next_24h_mm: float | None = None
    weather_alert: WeatherAlertOut | None = None
    balneario_temp_c: float | None = None
    balneario_weather_code: int | None = None
    ina_sensor: InaSensorOut
    primary_gauge: RiverGaugeOut | None = None
    basin_context: BasinContextOut | None = None
    active_reports_count: int = 0
    checkpoints_count: int = 0
    checkpoint_names: list[str] = Field(default_factory=list)
    sources_status: list[SourceStatusItem] = Field(default_factory=list)
    geometry: dict[str, Any] | None = None
    fetched_at: str


class RiverListOut(BaseModel):
    updated_at: str
    rivers: list[RiverSummaryOut]


class RiverDetailOut(RiverSummaryOut):
    headwater: LocationRefOut | None = None
    balneario_ref: LocationRefOut | None = None
    elevation_profile: list[ElevationPointOut] = Field(default_factory=list)
    checkpoints: list[CheckpointOut] = Field(default_factory=list)
    hazards: list[HazardOut] = Field(default_factory=list)
    gauges: list[RiverGaugeOut] = Field(default_factory=list)
    rain_gauges: list[RainGaugeOut] = Field(default_factory=list)
    matteo_community: MatteoSummaryOut | None = None
    route_alerts: list[RouteAlertOut] = Field(default_factory=list)
    rain_prev_72h_mm: float | None = None
    soil_moisture: float | None = None
    hourly_rain_upper: list[dict[str, Any]] = Field(default_factory=list)
    active_reports: list[ReportOut] = Field(default_factory=list)
    breakdown: RiskBreakdownOut
