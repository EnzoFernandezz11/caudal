"use client";

import { useEffect, useId, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Loader2, X } from "lucide-react";
import {
  ApiError,
  createReport,
  fmtNum,
  REPORT_TYPE_META,
  type Checkpoint,
  type Report,
  type ReportType,
} from "@/lib/api";

interface ReportModalProps {
  open: boolean;
  riverSlug: string;
  riverName: string;
  checkpoints: Checkpoint[];
  initialCheckpointId?: string | null;
  onClose: () => void;
  onCreated: (report: Report) => void;
}

const REPORT_TYPES: ReportType[] = [
  "agua_turbia",
  "vado_cortado",
  "corriente_fuerte",
  "guardavidas",
  "tranquilo",
];

function ReportModalDialog({
  riverSlug,
  riverName,
  checkpoints,
  initialCheckpointId,
  onClose,
  onCreated,
}: Omit<ReportModalProps, "open">) {
  const titleId = useId();
  const checkpointSelectId = useId();
  const noteInputId = useId();

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const [checkpointId, setCheckpointId] = useState<string>(
    initialCheckpointId || checkpoints[0]?.id || ""
  );
  const [reportType, setReportType] = useState<ReportType | null>(null);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Move focus into dialog on open, trap Tab/Shift+Tab, handle Escape, restore focus on close
  useEffect(() => {
    previousFocusRef.current = document.activeElement as HTMLElement | null;

    const dialogEl = dialogRef.current;
    const getFocusable = () => {
      if (!dialogEl) return [];
      return Array.from(
        dialogEl.querySelectorAll<HTMLElement>(
          'button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
    };

    const firstFocusable = getFocusable()[0];
    firstFocusable?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (!submitting) onClose();
        return;
      }
      if (e.key !== "Tab") return;

      const focusables = getFocusable();
      if (focusables.length === 0) return;

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [submitting, onClose]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkpointId) {
      setErrorMsg("Elegí un balneario o punto de referencia antes de enviar.");
      return;
    }
    if (!reportType) {
      setErrorMsg("Elegí qué estás viendo en el cauce.");
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);

    try {
      const trimmed = note.trim();
      const created = await createReport({
        river_slug: riverSlug,
        checkpoint_id: checkpointId,
        report_type: reportType,
        ...(trimmed ? { note: trimmed } : {}),
      });
      onCreated(created);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setErrorMsg(
          "Ya enviaste varios reportes recientes desde este dispositivo. Esperá unos minutos antes de publicar otro."
        );
      } else if (err instanceof ApiError) {
        setErrorMsg(
          `No pudimos guardar el reporte (${err.message}). Intentá nuevamente.`
        );
      } else {
        setErrorMsg(
          "Sin conexión con el servidor. Verificá tu señal y probá de nuevo."
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#14212B]/50 p-0 sm:items-center sm:p-4 overscroll-contain"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-t-2xl border border-[#E2E6DF] bg-white p-5 shadow-xl sm:rounded-2xl max-h-[92vh] overflow-y-auto overscroll-contain"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#EEF0EB] pb-3">
          <div>
            <h2 id={titleId} className="text-base font-bold text-[#14212B]">
              Reportar estado del río
            </h2>
            <p className="mt-0.5 text-xs text-[#52626D]">
              {riverName} · Sin registro · Tu aviso dura 4 horas
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Cerrar ventana de reporte"
            className="rounded-lg border border-[#E2E6DF] p-2 text-[#52626D] hover:bg-[#F6F7F4] hover:text-[#14212B] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490] disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div>
            <label
              htmlFor={checkpointSelectId}
              className="block text-xs font-bold text-[#14212B]"
            >
              1. ¿En qué balneario o cruce estás?
            </label>
            <select
              id={checkpointSelectId}
              name="checkpoint_id"
              value={checkpointId}
              onChange={(e) => setCheckpointId(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-[#CBD2C7] bg-white px-3 py-2.5 text-sm font-medium text-[#14212B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]"
            >
              {checkpoints.map((cp) => (
                <option key={cp.id} value={cp.id}>
                  {cp.name} (km {fmtNum(cp.km_downstream)})
                </option>
              ))}
            </select>
          </div>

          <fieldset>
            <legend className="text-xs font-bold text-[#14212B]">
              2. ¿Qué ves en el cauce ahora?
            </legend>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {REPORT_TYPES.map((type) => {
                const meta = REPORT_TYPE_META[type];
                const active = reportType === type;
                return (
                  <button
                    key={type}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setReportType(type);
                      setErrorMsg(null);
                    }}
                    className={`flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490] ${
                      active
                        ? "border-[#14212B] bg-[#14212B] text-white"
                        : "border-[#E2E6DF] bg-[#F6F7F4] text-[#14212B] hover:border-[#14212B]/40"
                    }`}
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-white/70"
                      style={{ backgroundColor: meta.dotHex }}
                      aria-hidden="true"
                    />
                    <span className="flex-1">{meta.label}</span>
                    {active && (
                      <CheckCircle2
                        className="h-4 w-4 shrink-0 text-white"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </fieldset>

          <div>
            <div className="flex items-center justify-between">
              <label
                htmlFor={noteInputId}
                className="text-xs font-bold text-[#14212B]"
              >
                Detalle breve (opcional)
              </label>
              <span className="font-mono text-[11px] text-[#52626D] tabular-nums">
                {note.length}/120
              </span>
            </div>
            <input
              id={noteInputId}
              name="note"
              type="text"
              maxLength={120}
              autoComplete="off"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Ej.: El agua subió 20 cm y viene con ramas…"
              className="mt-1.5 w-full rounded-lg border border-[#CBD2C7] bg-white px-3 py-2 text-sm text-[#14212B] placeholder:text-[#52626D] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490]"
            />
          </div>

          <p className="rounded-lg border border-[#E2E6DF] bg-[#F6F7F4] px-3 py-2 text-[11px] font-medium text-[#52626D]">
            Ante una emergencia en curso llamá al{" "}
            <strong className="font-mono text-[#14212B]">911</strong> o Defensa
            Civil <strong className="font-mono text-[#14212B]">103</strong>.
          </p>

          {errorMsg && (
            <div
              role="alert"
              aria-live="polite"
              className="flex items-start gap-2 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2.5 text-xs font-medium text-[#B91C1C]"
            >
              <AlertCircle
                className="mt-0.5 h-4 w-4 shrink-0"
                aria-hidden="true"
              />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-[#EEF0EB] pt-3">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="rounded-lg border border-[#E2E6DF] bg-white px-4 py-2 text-xs font-semibold text-[#52626D] hover:bg-[#F6F7F4] hover:text-[#14212B] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490] disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 rounded-lg bg-[#14212B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1E3140] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490] disabled:opacity-60"
            >
              {submitting && (
                <Loader2
                  className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              )}
              {submitting ? "Publicando reporte…" : "Publicar reporte"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function ReportModal(props: ReportModalProps) {
  if (!props.open) return null;
  const modalKey = `${props.riverSlug}-${props.initialCheckpointId ?? "default"}`;
  return (
    <ReportModalDialog
      key={modalKey}
      riverSlug={props.riverSlug}
      riverName={props.riverName}
      checkpoints={props.checkpoints}
      initialCheckpointId={props.initialCheckpointId}
      onClose={props.onClose}
      onCreated={props.onCreated}
    />
  );
}
