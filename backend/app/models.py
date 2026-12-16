from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

ReportType = Literal[
    "agua_turbia",
    "vado_cortado",
    "corriente_fuerte",
    "guardavidas",
    "tranquilo",
]
RiskLevel = Literal["bajo", "precaucion", "peligro", "sin_datos"]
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
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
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


class InaSensorOut(BaseModel):
    station: str
    value: float | None = None
    unit: str = "m"
    delta_3h: float | None = None
    updated_at: str | None = None
    status: InaStatus


class FloodEtaOut(BaseModel):
    active: bool
    min_hours: float | None = None
    max_hours: float | None = None
    message: str | None = None


class SourceStatusItem(BaseModel):
    name: str
    status: str
    updated_at: str | None = None


class RiskBreakdownOut(BaseModel):
    rain_score: int
    sensor_score: int
    glofas_score: int
    reports_score: int
    soil_multiplier: float
    slope_multiplier: float
    weights_used: dict[str, float]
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
    irc_score: int
    risk_level: RiskLevel
    headline: str
    rain_upper_3h_mm: float | None = None
    rain_upper_12h_mm: float | None = None
    rain_upper_24h_mm: float | None = None
    forecast_next_3h_mm: float | None = None
    balneario_temp_c: float | None = None
    balneario_weather_code: int | None = None
    ina_sensor: InaSensorOut
    glofas_discharge_m3s: float | None = None
    glofas_mean_m3s: float | None = None
    glofas_ratio: float | None = None
    flood_eta: FloodEtaOut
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
    rain_prev_72h_mm: float | None = None
    soil_moisture: float | None = None
    hourly_rain_upper: list[dict[str, Any]] = Field(default_factory=list)
    active_reports: list[ReportOut] = Field(default_factory=list)
    breakdown: RiskBreakdownOut
