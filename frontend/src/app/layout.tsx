import { Suspense } from "react";
import type { Metadata, Viewport } from "next";
import {
  Albert_Sans,
  Anton,
  Instrument_Serif,
  JetBrains_Mono,
} from "next/font/google";
import FirstVisitDisclaimer from "@/components/FirstVisitDisclaimer";
import "./globals.css";

const anton = Anton({
  variable: "--font-display",
  subsets: ["latin"],
  weight: "400",
  display: "swap",
});

const instrumentSerif = Instrument_Serif({
  variable: "--font-editorial",
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
  display: "swap",
});

const albertSans = Albert_Sans({
  variable: "--font-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "Caudal · Ríos de las sierras de Córdoba",
  description:
    "Consultá antes de salir al río en las sierras de Córdoba si conviene bajar al agua hoy, con avisos cercanos y datos hidrológicos.",
};

export const viewport: Viewport = {
  themeColor: "#F6F2EA",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="es-AR"
      className={`${anton.variable} ${instrumentSerif.variable} ${albertSans.variable} ${jetbrainsMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col bg-[#F6F2EA] text-[#1F1C1A]">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-full focus:bg-[#1F1C1A] focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-[#FAF7F1]"
        >
          Ir al contenido principal
        </a>
        {children}
        <Suspense fallback={null}>
          <FirstVisitDisclaimer />
        </Suspense>
      </body>
    </html>
  );
}
