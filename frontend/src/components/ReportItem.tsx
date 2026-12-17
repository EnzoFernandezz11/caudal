"use client";

import { Check, ThumbsUp } from "lucide-react";
import {
  formatExpiresIn,
  formatRelativeTime,
  REPORT_TYPE_META,
  type Report,
} from "@/lib/api";

interface ReportItemProps {
  report: Report;
  isConfirmed: boolean;
  isConfirming: boolean;
  isOwnReport?: boolean;
  onConfirm: (reportId: number) => void;
  compactLabel?: boolean;
  locationLabel?: string;
}

export default function ReportItem({
  report,
  isConfirmed,
  isConfirming,
  isOwnReport = false,
  onConfirm,
  compactLabel = false,
  locationLabel,
}: ReportItemProps) {
  const rMeta = REPORT_TYPE_META[report.report_type] ?? {
    label: report.report_type,
    badgeClass: "bg-[#EAE7E1] text-[#52504D] border-[#D4CFC5]",
    dotHex: "#52504D",
  };

  const expiresIn = formatExpiresIn(report.expires_at);
  const timestampParts = [
    locationLabel,
    formatRelativeTime(report.created_at),
    expiresIn,
  ].filter(Boolean);

  const confirmAriaLabel = isConfirmed
    ? `Aviso confirmado, ${report.confirmations} confirmaciones`
    : `Confirmar aviso (+1), actualmente ${report.confirmations} confirmaciones`;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#DED7C9] pt-2.5 text-xs first:border-t-0 first:pt-0">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${rMeta.badgeClass}`}
          >
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: rMeta.dotHex }}
              aria-hidden="true"
            />
            {rMeta.label}
          </span>
          <span className="text-[11px] text-[#5C554E]">
            {timestampParts.join(" · ")}
          </span>
        </div>
        {report.note && (
          <p className="mt-1 break-words text-xs leading-snug text-[#1F1C1A]">
            {report.note}
          </p>
        )}
      </div>

      {isOwnReport ? (
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#DED7C9] bg-[#F6F2EA] px-3 py-1 font-sans text-[11px] font-semibold tabular-nums text-[#5C554E]">
          Tu aviso ({report.confirmations})
        </span>
      ) : (
        <button
          type="button"
          disabled={isConfirming || isConfirmed}
          onClick={() => onConfirm(report.id)}
          aria-label={compactLabel ? confirmAriaLabel : undefined}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 font-sans text-[11px] font-semibold tabular-nums transition-colors ${
            isConfirmed
              ? "border-[#BFD4C7] bg-[#E6F0EA] text-[#255C42] cursor-default"
              : "border-[#DED7C9] bg-[#FAF7F1] text-[#1F1C1A] hover:border-[#1F1C1A] cursor-pointer disabled:opacity-60"
          }`}
        >
          {isConfirming ? (
            <Check className="h-3 w-3 opacity-0" aria-hidden="true" />
          ) : isConfirmed ? (
            <Check className="h-3 w-3" aria-hidden="true" />
          ) : (
            <ThumbsUp className="h-3 w-3" aria-hidden="true" />
          )}
          <span>
            {isConfirming
              ? "…"
              : isConfirmed
              ? `Confirmado (${report.confirmations})`
              : compactLabel
              ? `+1 (${report.confirmations})`
              : `+1 Confirmar (${report.confirmations})`}
          </span>
        </button>
      )}
    </div>
  );
}
