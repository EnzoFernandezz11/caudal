import Link from "next/link";
import { LEGAL_NOTICE_PATH, SAFETY_NOTICE } from "@/lib/api";

interface DisclaimerNoticeProps {
  compact?: boolean;
  className?: string;
}

export default function DisclaimerNotice({
  compact = false,
  className = "",
}: DisclaimerNoticeProps) {
  return (
    <p className={className}>
      {compact ? (
        <>
          Datos orientativos, no oficiales. No garantiza seguridad.{" · "}
          <Link
            href={LEGAL_NOTICE_PATH}
            className="font-medium text-[#1F1C1A] underline underline-offset-2 hover:text-[#255C42]"
          >
            Aviso legal
          </Link>
        </>
      ) : (
        <>
          {SAFETY_NOTICE}
          {" · "}
          <Link
            href={LEGAL_NOTICE_PATH}
            className="font-medium text-[#1F1C1A] underline underline-offset-2 hover:text-[#255C42]"
          >
            Aviso legal y límites
          </Link>
        </>
      )}
    </p>
  );
}
