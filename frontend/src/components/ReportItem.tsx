"use client";

import { Check, ThumbsUp } from "lucide-react";
import {
  formatRelativeTime,
  REPORT_TYPE_META,
  type Report,
} from "@/lib/api";

interface ReportItemProps {
  report: Report;
  isConfirmed: boolean;
  isConfirming: boolean;
  onConfirm: (reportId: string) => void;
  compactLabel?: boolean;
}

export default function ReportItem({
  report,
  isConfirmed,
  isConfirming,
  onConfirm,
  compactLabel = false,
}: ReportItemProps) {
  const rMeta = REPORT_TYPE_META[report.report_type];

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2E6DF] bg-[#F6F7F4] px-2.5 py-1.5 text-xs">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${rMeta.badgeClass}`}
          >
            {rMeta.label}
          </span>
          <span className="text-[11px] text-[#52626D]">
            {formatRelativeTime(report.created_at)}
          </span>
        </div>
        {report.note && (
          <p className="mt-1 break-words text-xs text-[#14212B]">
            {report.note}
          </p>
        )}
      </div>

      <button
        type="button"
        disabled={isConfirming || isConfirmed}
        onClick={() => onConfirm(report.id)}
        className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2.5 py-1 font-mono text-[11px] font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E7490] ${
          isConfirmed
            ? "border-[#A7F3D0] bg-[#ECFDF5] text-[#047857] cursor-default"
            : "border-[#E2E6DF] bg-white text-[#14212B] hover:border-[#14212B] cursor-pointer disabled:opacity-60"
        }`}
      >
        {isConfirmed ? (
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
    </div>
  );
}
