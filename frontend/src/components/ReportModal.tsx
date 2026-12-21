"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { AlertCircle, CheckCircle2, Loader2, X } from "lucide-react";
import {
  ApiError,
  createReport,
  fmtNum,
  LEGAL_NOTICE_PATH,
  REPORT_TTL_LABEL,
  REPORT_TYPE_META,
  type Checkpoint,
  type Report,
  type ReportType,
  type RiskLevel,
} from "@/lib/api";

interface ReportModalProps {
  open: boolean;
  riverSlug: string;
  riverName: string;
  riverRiskLevel?: RiskLevel;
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
  riverRiskLevel,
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
  const onCloseRef = useRef(onClose);

  const [checkpointId, setCheckpointId] = useState<string>(
    initialCheckpointId || checkpoints[0]?.id || ""
  );
  const [reportType, setReportType] = useState<ReportType | null>(null);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    submittingRef.current = submitting;
  }, [submitting]);

  // Mount-only focus setup, Tab trap, Escape handling, and focus restoration
  useEffect(() => {
    previousFocusRef.current = document.activeElement as HTMLElement | null;

    const dialogEl = dialogRef.current;
    const getFocusable = () => {
      if (!dialogEl) return [];
      return Array.from(
        dialogEl.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
    };

    const firstFocusable = getFocusable()[0];
    firstFocusable?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (!submittingRef.current) onCloseRef.current();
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
  }, []);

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
          "Ya enviaste varios avisos recientes desde este dispositivo. Esperá unos minutos antes de publicar otro."
        );
      } else if (err instanceof ApiError && err.status === 409) {
        setErrorMsg(err.message);
      } else if (err instanceof ApiError) {
        setErrorMsg(
          `No pudimos guardar el aviso (${err.message}). Intentá nuevamente.`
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

  const selectedTtl = reportType
    ? REPORT_TTL_LABEL[reportType]
    : "vigencia según tipo";

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#1F1C1A]/50 p-0 sm:items-center sm:p-4 overscroll-contain"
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
        className="w-full max-w-lg rounded-t-3xl border border-[#DED7C9] bg-[#FAF7F1] p-5 shadow-[0_20px_48px_rgba(31,28,26,0.2)] sm:rounded-2xl max-h-[92dvh] overflow-y-auto overscroll-contain"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#DED7C9] pb-3.5">
          <div>
            <h2
              id={titleId}
              className="text-lg font-semibold tracking-tight text-[#1F1C1A]"
            >
              Avisar cómo está el río
            </h2>
            <p className="mt-0.5 text-xs text-[#5C554E]">
              {riverName} · Sin registro · {selectedTtl}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Cerrar ventana de aviso"
            className="rounded-full border border-[#DED7C9] bg-[#F6F2EA] p-2 text-[#5C554E] hover:border-[#1F1C1A] hover:text-[#1F1C1A] cursor-pointer disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div>
            <label
              htmlFor={checkpointSelectId}
              className="block text-xs font-semibold text-[#1F1C1A]"
            >
              1. ¿En qué balneario o cruce estás?
            </label>
            <select
              id={checkpointSelectId}
              name="checkpoint_id"
              value={checkpointId}
              onChange={(e) => setCheckpointId(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-[#DED7C9] bg-[#F6F2EA] px-3 py-2.5 text-sm font-medium text-[#1F1C1A] focus:bg-[#FAF7F1]"
            >
              {checkpoints.map((cp) => (
                <option key={cp.id} value={cp.id}>
                  {cp.name} (km {fmtNum(cp.km_downstream)})
                </option>
              ))}
            </select>
          </div>

          <fieldset>
            <legend className="text-xs font-semibold text-[#1F1C1A]">
              2. ¿Qué ves en el cauce ahora?
            </legend>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {REPORT_TYPES.map((type) => {
                const meta = REPORT_TYPE_META[type] ?? {
                  label: type,
                  badgeClass: "",
                  dotHex: "#52504D",
                };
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
                    className={`flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left text-xs font-semibold transition-colors cursor-pointer ${
                      active
                        ? "border-[#1F1C1A] bg-[#1F1C1A] text-[#FAF7F1]"
                        : "border-[#DED7C9] bg-[#F6F2EA] text-[#1F1C1A] hover:border-[#1F1C1A]/50"
                    }`}
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-[#FAF7F1]/70"
                      style={{ backgroundColor: meta.dotHex }}
                      aria-hidden="true"
                    />
                    <span className="flex-1">{meta.label}</span>
                    {active && (
                      <CheckCircle2
                        className="h-4 w-4 shrink-0 text-[#FAF7F1]"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </fieldset>

          {riverRiskLevel === "peligro" && reportType === "tranquilo" && (
            <div
              role="status"
              className="rounded-xl border border-[#E6CE9E] bg-[#FBF2E1] px-3 py-2 text-xs leading-snug text-[#9A5B0A]"
            >
              Hay una alerta activa en la cuenca. Aunque acá el agua se vea
              tranquila, una crecida puede estar bajando.
            </div>
          )}

          <div>
            <div className="flex items-center justify-between">
              <label
                htmlFor={noteInputId}
                className="text-xs font-semibold text-[#1F1C1A]"
              >
                Detalle breve (opcional)
              </label>
              <span className="font-mono text-[11px] text-[#5C554E] tabular-nums">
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
              className="mt-1.5 w-full rounded-xl border border-[#DED7C9] bg-[#F6F2EA] px-3 py-2 text-sm text-[#1F1C1A] placeholder:text-[#5C554E] focus:bg-[#FAF7F1]"
            />
          </div>

          <p className="border-t border-[#DED7C9] pt-3 text-xs leading-relaxed text-[#5C554E]">
            Ante una emergencia en curso llamá al{" "}
            <a
              href="tel:911"
              className="font-mono font-semibold text-[#1F1C1A] underline underline-offset-2 hover:text-[#255C42]"
            >
              911
            </a>
            , Defensa Civil{" "}
            <a
              href="tel:103"
              className="font-mono font-semibold text-[#1F1C1A] underline underline-offset-2 hover:text-[#255C42]"
            >
              103
            </a>{" "}
            o Bomberos{" "}
            <a
              href="tel:100"
              className="font-mono font-semibold text-[#1F1C1A] underline underline-offset-2 hover:text-[#255C42]"
            >
              100
            </a>
            . Los avisos son comunitarios, no verificados y no reemplazan dar
            aviso a emergencias.{" · "}
            <Link
              href={LEGAL_NOTICE_PATH}
              className="font-medium text-[#1F1C1A] underline underline-offset-2 hover:text-[#255C42]"
            >
              Aviso legal
            </Link>
          </p>

          {errorMsg && (
            <div
              role="alert"
              aria-live="polite"
              className="flex items-start gap-2 rounded-xl border border-[#E9C0B7] bg-[#FCECE8] px-3 py-2.5 text-xs font-medium text-[#B33A22]"
            >
              <AlertCircle
                className="mt-0.5 h-4 w-4 shrink-0"
                aria-hidden="true"
              />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-[#DED7C9] pt-3.5">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="rounded-full border border-[#DED7C9] bg-[#F6F2EA] px-4 py-2 text-xs font-semibold text-[#5C554E] hover:border-[#1F1C1A] hover:text-[#1F1C1A] cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 rounded-full bg-[#1F1C1A] px-5 py-2 text-xs font-semibold text-[#FAF7F1] hover:bg-[#332E2B] cursor-pointer disabled:opacity-60"
            >
              {submitting && (
                <Loader2
                  className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              )}
              {submitting ? "Publicando aviso…" : "Publicar aviso"}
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
      riverRiskLevel={props.riverRiskLevel}
      checkpoints={props.checkpoints}
      initialCheckpointId={props.initialCheckpointId}
      onClose={props.onClose}
      onCreated={props.onCreated}
    />
  );
}
