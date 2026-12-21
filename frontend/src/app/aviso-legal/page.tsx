import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";

export const metadata: Metadata = {
  title: "Aviso legal y límites · Caudal",
  description:
    "Alcance, fuentes, límites técnicos y exención de responsabilidad de Caudal.",
};

export default function AvisoLegalPage() {
  return (
    <div className="min-h-dvh bg-[#F6F2EA] text-[#1F1C1A]">
      <header className="mx-auto flex w-full max-w-3xl items-center justify-between gap-4 px-5 pt-5 sm:px-8 sm:pt-7">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 rounded-full border border-[#DED7C9] bg-[#FAF7F1] px-3.5 py-1.5 text-xs font-semibold text-[#1F1C1A] hover:border-[#1F1C1A]"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Volver a Caudal</span>
        </Link>

        <Link
          href="/"
          translate="no"
          className="text-sm font-semibold tracking-tight text-[#1F1C1A] hover:text-[#255C42]"
        >
          Caudal
        </Link>
      </header>

      <main
        id="main-content"
        className="mx-auto w-full max-w-3xl px-5 py-8 sm:px-8 sm:py-12"
      >
        <h1 className="font-display text-[clamp(2.5rem,9vw,4.25rem)] uppercase leading-[0.92] tracking-[-0.02em] text-[#1F1C1A]">
          AVISO LEGAL Y LÍMITES
        </h1>
        <p className="mt-4 font-editorial italic text-[clamp(1.35rem,3.8vw,1.9rem)] leading-snug text-[#5C554E]">
          Caudal es una herramienta informativa y orientativa, no una fuente
          oficial de alertas ni una garantía de seguridad.
        </p>

        <div className="mt-8 space-y-6">
          <section className="border-t border-[#DED7C9] pt-6">
            <h2 className="text-base font-semibold tracking-tight text-[#1F1C1A]">
              1. No es un organismo ni canal oficial
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-[#5C554E]">
              Caudal es un proyecto independiente, abierto y sin fines de lucro.
              No pertenece, no representa ni tiene vínculo institucional con la
              Administración Provincial de Recursos Hídricos (APRHI), el
              Servicio Meteorológico Nacional (SMN), el Instituto Nacional del
              Agua (INA / INA-CIRSA), Defensa Civil, Policía de Córdoba / DUAR,
              Bomberos Voluntarios, Vialidad Nacional ni municipios o comunas
              serranas.
            </p>
          </section>

          <section className="border-t border-[#DED7C9] pt-6">
            <h2 className="text-base font-semibold tracking-tight text-[#1F1C1A]">
              2. Carácter orientativo y ausencia de garantías
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-[#5C554E]">
              Toda la información se muestra{" "}
              <em className="text-[#1F1C1A]">&ldquo;tal cual&rdquo;</em> y{" "}
              <em className="text-[#1F1C1A]">
                &ldquo;según disponibilidad&rdquo;
              </em>
              , sin garantía de exactitud, integridad, oportunidad ni
              funcionamiento continuo. Que un río figure como{" "}
              <strong className="font-semibold text-[#1F1C1A]">
                &ldquo;Sin alertas&rdquo;
              </strong>{" "}
              nunca significa que sea seguro ingresar al agua, acampar en la
              orilla o cruzar un vado.
            </p>
          </section>

          <section className="border-t border-[#DED7C9] pt-6">
            <h2 className="text-base font-semibold tracking-tight text-[#1F1C1A]">
              3. Límites técnicos de la información
            </h2>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-[#5C554E]">
              <li>
                Aunque una cuenca cuente con estaciones o limnímetros en vivo,
                no existe cobertura continua en cada tramo: una tormenta
                localizada en un afluente no instrumentado puede generar una
                crecida rápida antes de llegar a un sensor o sin quedar reflejada
                a tiempo.
              </li>
              <li>
                Los modelos meteorológicos tienen resolución acotada y pueden no
                captar tormentas convectivas intensas localizadas en una
                quebrada o cabecera.
              </li>
              <li>
                La aplicación no detecta maniobras o apertura de compuertas en
                diques y embalses, desmoronamientos ni cambios recientes en
                pozones, saltos o remolinos.
              </li>
              <li>
                Las fuentes públicas de terceros (APRHI, INA-CIRSA, INA Alerta5,
                SMN, Open-Meteo, GOES-19, Vialidad Nacional y servicios de
                mapas) pueden sufrir cortes, descalibraciones, demoras o errores
                de medición propios.
              </li>
            </ul>
          </section>

          <section className="border-t border-[#DED7C9] pt-6">
            <h2 className="text-base font-semibold tracking-tight text-[#1F1C1A]">
              4. Avisos publicados por la comunidad
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-[#5C554E]">
              Los avisos sobre el estado del cauce o los balnearios son
              publicados por personas usuarias sin registro ni verificación
              oficial en el lugar. Caudal no controla ni garantiza su veracidad,
              vigencia ni exactitud.
            </p>
          </section>

          <section className="border-t border-[#DED7C9] pt-6">
            <h2 className="text-base font-semibold tracking-tight text-[#1F1C1A]">
              5. Responsabilidad al acercarse al río
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-[#5C554E]">
              Cada persona debe evaluar las condiciones reales del entorno y
              asumir la responsabilidad exclusiva por sus decisiones. Tienen
              prioridad absoluta las indicaciones de guardavidas en playa,
              Defensa Civil, personal de emergencia y cartelería o vallas en el
              lugar.
            </p>
            <p className="mt-2 text-sm leading-relaxed text-[#5C554E]">
              Teléfonos de emergencia:{" "}
              <a
                href="tel:911"
                className="font-mono font-semibold text-[#1F1C1A] underline underline-offset-2 hover:text-[#255C42]"
              >
                911
              </a>{" "}
              (Emergencias) ·{" "}
              <a
                href="tel:103"
                className="font-mono font-semibold text-[#1F1C1A] underline underline-offset-2 hover:text-[#255C42]"
              >
                103
              </a>{" "}
              (Defensa Civil) ·{" "}
              <a
                href="tel:100"
                className="font-mono font-semibold text-[#1F1C1A] underline underline-offset-2 hover:text-[#255C42]"
              >
                100
              </a>{" "}
              (Bomberos).
            </p>
          </section>

          <section className="border-t border-[#DED7C9] pt-6">
            <h2 className="text-base font-semibold tracking-tight text-[#1F1C1A]">
              6. Exención de responsabilidad
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-[#5C554E]">
              En la máxima medida permitida por la ley aplicable, los autores,
              mantenedores y colaboradores de Caudal no serán responsables por
              daños personales, materiales, directos o indirectos derivados del
              uso, interpretación o imposibilidad de uso de la aplicación o de
              sus datos, en línea con la licencia MIT disponible en el{" "}
              <a
                href="https://github.com/EnzoFernandezz11/caudal"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-[#1F1C1A] underline underline-offset-2 hover:text-[#255C42]"
              >
                repositorio en GitHub
              </a>
              .
            </p>
          </section>

          <section className="border-t border-[#DED7C9] pt-6">
            <h2 className="text-base font-semibold tracking-tight text-[#1F1C1A]">
              7. Privacidad y ubicación
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-[#5C554E]">
              Compartir la ubicación del dispositivo (GPS) es opcional: se
              utiliza localmente en el navegador para ubicarte cerca de un río o
              balneario y no se almacena en servidores de Caudal. Los avisos
              comunitarios no solicitan registro, cuenta ni datos personales.
            </p>
          </section>
        </div>

        <footer className="mt-10 border-t border-[#DED7C9] pt-6">
          <Link
            href="/"
            className="inline-flex items-center rounded-full bg-[#1F1C1A] px-6 py-3 text-xs font-semibold text-[#FAF7F1] hover:bg-[#332E2B]"
          >
            Volver a elegir río
          </Link>
        </footer>
      </main>
    </div>
  );
}
