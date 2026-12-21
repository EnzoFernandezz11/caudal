"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { DISCLAIMER_ACK_STORAGE_KEY, LEGAL_NOTICE_PATH } from "@/lib/api";

let memoryAck = false;
const ackListeners = new Set<() => void>();

function notifyAckListeners() {
  for (const listener of ackListeners) {
    listener();
  }
}

function subscribeAck(onStoreChange: () => void): () => void {
  ackListeners.add(onStoreChange);
  const handleStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === DISCLAIMER_ACK_STORAGE_KEY) {
      onStoreChange();
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", handleStorage);
  }
  return () => {
    ackListeners.delete(onStoreChange);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", handleStorage);
    }
  };
}

function getAckSnapshot(): boolean {
  if (memoryAck) return true;
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(DISCLAIMER_ACK_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function getAckServerSnapshot(): boolean {
  return true;
}

function acknowledgeDisclaimer() {
  memoryAck = true;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(DISCLAIMER_ACK_STORAGE_KEY, "1");
    } catch {
      // ignore storage quota/private mode errors
    }
  }
  notifyAckListeners();
}

export default function FirstVisitDisclaimer() {
  const pathname = usePathname();
  const acknowledged = useSyncExternalStore(
    subscribeAck,
    getAckSnapshot,
    getAckServerSnapshot
  );

  const open = pathname !== LEGAL_NOTICE_PATH && !acknowledged;

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;

    previousFocusRef.current = document.activeElement as HTMLElement | null;
    confirmBtnRef.current?.focus();

    const dialogEl = dialogRef.current;
    const getFocusable = () => {
      if (!dialogEl) return [];
      return Array.from(
        dialogEl.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        acknowledgeDisclaimer();
        return;
      }
      if (e.key !== "Tab") return;

      const focusables = getFocusable();
      if (focusables.length === 0) return;

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!dialogEl || !dialogEl.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
        return;
      }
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
  }, [open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[#1F1C1A]/50 p-0 sm:items-center sm:p-4 overscroll-contain">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="first-visit-disclaimer-title"
        className="w-full max-w-lg rounded-t-3xl border border-[#DED7C9] bg-[#FAF7F1] p-5 shadow-[0_20px_48px_rgba(31,28,26,0.2)] sm:rounded-2xl max-h-[90dvh] overflow-y-auto overscroll-contain"
      >
        <h2
          id="first-visit-disclaimer-title"
          className="text-lg font-semibold tracking-tight text-[#1F1C1A]"
        >
          Antes de usar Caudal
        </h2>
        <p className="mt-1 font-editorial italic text-xl leading-snug text-[#5C554E]">
          Referencia orientativa, no oficial.
        </p>

        <ul className="mt-4 list-disc space-y-2 pl-4 text-xs leading-relaxed text-[#1F1C1A]">
          <li>
            <strong>No es fuente oficial:</strong> proyecto abierto e
            independiente; no reemplaza al SMN, INA, Defensa Civil (
            <a
              href="tel:103"
              className="font-mono font-semibold text-[#1F1C1A] underline underline-offset-2 hover:text-[#255C42]"
            >
              103
            </a>
            ), Bomberos (
            <a
              href="tel:100"
              className="font-mono font-semibold text-[#1F1C1A] underline underline-offset-2 hover:text-[#255C42]"
            >
              100
            </a>
            ), Emergencias (
            <a
              href="tel:911"
              className="font-mono font-semibold text-[#1F1C1A] underline underline-offset-2 hover:text-[#255C42]"
            >
              911
            </a>
            ), DUAR ni guardavidas.
          </li>
          <li>
            <strong>No garantiza seguridad:</strong> que figure{" "}
            <em>&ldquo;Sin alertas&rdquo;</em> no asegura que el cauce esté
            seguro; una crecida serrana puede bajar sin lluvia local ni aviso
            previo.
          </li>
          <li>
            <strong>Uso bajo tu responsabilidad:</strong> los datos de terceros
            y los avisos de la gente pueden tener demoras, cortes o errores.
          </li>
        </ul>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[#DED7C9] pt-3.5">
          <Link
            href={LEGAL_NOTICE_PATH}
            className="text-xs font-medium text-[#5C554E] underline underline-offset-2 hover:text-[#1F1C1A]"
          >
            Leer aviso legal completo
          </Link>
          <button
            ref={confirmBtnRef}
            type="button"
            onClick={acknowledgeDisclaimer}
            className="rounded-full bg-[#1F1C1A] px-5 py-2.5 text-xs font-semibold text-[#FAF7F1] hover:bg-[#332E2B] cursor-pointer"
          >
            Entendido
          </button>
        </div>
      </div>
    </div>
  );
}
