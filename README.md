<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="frontend/public/logo-caudal-dark.svg" />
    <img src="frontend/public/logo-caudal.svg" alt="Caudal" width="88" height="88" />
  </picture>
</p>

<h1 align="center">Caudal</h1>

<p align="center">
  Monitor ciudadano y abierto del estado de los ríos serranos de Córdoba antes de bajar al agua.
</p>

---

**Caudal** es una aplicación web abierta pensada para vecinos, familias y turistas que van a los ríos de Córdoba. En las sierras, un balneario puede estar con sol pleno mientras cae una tormenta fuerte arriba en la naciente — y la creciente bajar de golpe una o dos horas después.

Esta herramienta cruza sensores públicos en vivo (altura, caudal y lluvia), alertas del Servicio Meteorológico Nacional, satélite, modelos meteorológicos y avisos recientes de la gente en un mapa cercano tipo Waze, con lenguaje cotidiano y sin tecnicismos en primer plano.

> **Aviso importante de seguridad:** Caudal es una referencia **orientativa**. Nunca afirma que un río está "100% seguro". En las sierras una creciente puede llegar rápido y sin lluvia local: respetá siempre a **guardavidas, Bomberos (100), Defensa Civil (103), Emergencias (911), DUAR y cartelería en el lugar**.

---

## Cómo se usa (en 2 pasos)

1. **Elegí el río (`/`):** un río por vez con su estado actual en lenguaje claro (*"Sin alertas activas en las sierras: mirá igual el agua antes de entrar"*), buscador por río o balneario y botón **"Cerca mío"** por ubicación.
2. **Mapa cercano + avisos (`/rio/[slug]`):** mapa enfocado en el tramo de balnearios (calle/topo y satélite HD), colores de tramo (*Sin alertas · Aviso preventivo punteado · Precaución activa · Alerta crecida*), cuidados fijos (vados, diquecitos y zonas de ollas), botón **`+ Avisar`** en 2 toques sin registro, y panel **`Ver cómo está el río`** con lluvia horaria y perfil de bajada desde la sierra.

### Ríos incluidos hoy

- **Valle de Punilla:** Río San Antonio (`Cuesta Blanca` → `El Fantasio`) y Río Cosquín (`Uranga` → `Bialet Massé`)
- **Valle de Calamuchita:** Río Santa Rosa (`Playa Miami` → `Santa Rita`) y Río Los Reartes (`Villa Berna` → `Playa de los Sueños`)
- **Traslasierra:** Río Mina Clavero (`Nacimiento` → `Los Elefantes`)
- **Paravachasca:** Río Anisacate (`La Serranita` → `Diquecito RP5`)

---

## De dónde sale cada dato y cada cuánto se actualiza

Caudal consulta **exclusivamente fuentes públicas y gratuitas** (sin APIs privadas ni lecturas inventadas), con refresco escalonado según la cadencia real de cada servicio:

| Fuente pública | Qué aporta | Frecuencia / caché |
|---|---|---|
| **APRHI Córdoba — SIHM** (`Estaciones_ultimamedicion_Publico` + `nivel10min_ultimas24hs_tab`) | Limnímetros (nivel en metros, caudal `Caudal_ls`, variaciones 1 h / 3 h y exceso sobre mínimo 24 h), pluviómetros (`1 h / 3 h / 6 h / 12 h / 24 h`) y nivel de diques receptores en los 6 ríos. | Estaciones cada 10 min · caché app 5 min |
| **INA-CIRSA SGA** (GeoServer WFS `wspCirsa`) | 74 estaciones telemétricas VHF/ALERT y nivel oficial de amenaza por cuenca (`NORMAL` a `PELIGRO`). | Estaciones cada 5 min · caché app 5 min |
| **INA Alerta5** (`alerta.ina.gob.ar/a5`) | Respaldo nacional hidrométrico y pluviométrico (`Anisacate - Santa Ana`, `PN Quebrada del Condorito`, `Bosque Alegre`, `El Durazno`, acumulados `3 h / 6 h / 12 h`). | Cada ~1–4 h según estación · caché app 5 min |
| **Servicio Meteorológico Nacional (SMN CAP 1.2)** | Alertas meteorológicas oficiales (amarilla/naranja/roja) y **Avisos a Muy Corto Plazo (ACP)** intersectados geométricamente contra el polígono real de cada cuenca. | Caché app 5 min (XML con TTL 15 min) |
| **Open-Meteo Forecast** | Lluvia horaria y pronóstico en **4 puntos de la mitad superior** de cada cuenca (regla del peor punto), humedad del suelo (`0–81 cm`), inestabilidad convectiva (`CAPE / CIN / LI`) y clima por balneario. | Caché app 5 min |
| **Open-Meteo Ensemble** (`icon_global` 40 m + `ecmwf_ifs025` 51 m) | Percentil 90 (`P90`) y probabilidad de tormentas intensas en cabecera. | Caché app 30 min |
| **NOAA GOES-19** (`RRQPE-AWIPS` + `GLM`) | Lluvia satelital observada (~2,5 km, integrada en ventanas `1 h / 3 h / 6 h`) y rayos sobre la cabecera para detectar tormentas locales que escapan a modelos globales. | Scans cada 10 min / rayos ~2 min · caché app 5 min |
| **WRF-SMN 4 km** (`s3://smn-ar-wrf`) | Pronóstico horario orográfico de alta resolución sobre Altas Cumbres, Achala, Los Gigantes y Champaquí. | Worker en segundo plano · caché 6 h en SQLite |
| **IDECOR Mapas Córdoba + OSM + Copernicus DEM** | Trazas reales del cauce, perfil de elevación, subcuencas, **áreas quemadas últimos 3 años** y cuartel de **Bomberos Voluntarios** más cercano con teléfono. | Precalculado en `backend/data/rivers_geo.json` |
| **Proyecto MATTEO** (UNC / APRHI) y **Vialidad Nacional** | Capa informativa comunitaria de lluvia y granizo (48 h) y estado de rutas nacionales de acceso (`RN`, no incluye rutas provinciales `RP` ni altera el semáforo del río). | Caché app 30 min |
| **Reportes ciudadanos** (SQLite local `rios.db`) | Avisos sin login con vigencia diferenciada (`45 min` a `3 h`), confirmaciones `+1`, auto-fusión y moderación automática. | Tiempo real (reconstrucción de snapshot inmediata) |

> **Criterio de honestidad por cuenca:** si una estación pertenece a un dique aguas abajo (como el Dique San Roque para el Río San Antonio), se muestra solo como contexto de embalse y **nunca** como nivel del río en el balneario.

---

## Cómo calcula el estado paso a paso (`risk_engine.py`)

Caudal **no promedia señales ni calcula un puntaje porcentual**. Usa un **motor determinista con lógica de veto (*fail-closed*)**: alcanza con que una sola señal válida supere un umbral crítico para fijar el nivel correspondiente, y un sensor tranquilo aguas abajo **jamás anula** una lluvia fuerte o alerta arriba.

### 1. Regla *fail-closed* y resiliencia ante microcortes
- **Sin lluvia en vivo no declara calma:** si no hay al menos una fuente de lluvia en vivo para la cuenca alta, el motor devuelve **`Sin datos`** (nunca `Sin alertas`, aunque un limnímetro aguas abajo marque normal). Si en cambio ese limnímetro está subiendo o hay una alerta vigente, la alerta igual prevalece.
- **Microcortes de fuentes (< 1 h):** si SMN, APRHI, INA-CIRSA, GOES-19 o Ensemble fallan de forma transitoria en un ciclo, Caudal conserva la última lectura válida como *demorada* (`stale`) hasta **1 hora** para **no borrar alertas ni crecidas en curso** (filtrando siempre alertas SMN ya vencidas). Datos viejos tranquilos nunca sirven para declarar `Sin alertas`.

### 2. `Aviso preventivo` vs. `Evento activo en el cauce`
Para evitar que un pronóstico a varias horas se confunda con agua ya bajando (y para que los avisos locales de la gente por balneario no queden tapados), el motor separa dos fases cuando el estado es `precaucion`:

| Estado visible | Traza en el mapa | Qué lo dispara |
|---|---|---|
| **Sin alertas** (`bajo`) | Verde pizarra continuo (`#5B7065`) | Hay lluvia en vivo sin alertas activas ni preventivas. No garantiza seguridad. |
| **Aviso preventivo** (`precaucion` + `preventivo`) | **Ocre punteado (`#C47F17`)** — deja resaltar avisos amarillos locales por balneario | Señales a futuro o de vigilancia sin lluvia fuerte ni crecida confirmada todavía: alerta SMN no inmediata (`Future`), pronóstico Open-Meteo `≥ 10 mm / 3 h`, WRF 4 km `≥ 12 mm / 3 h`, Ensemble `P90 ≥ 20 mm` (≥ 20 % miembros), inestabilidad convectiva (`CAPE ≥ 1000`, `CIN ≤ 75`, `LI ≤ -3` con prob. ≥ 50 %) o sensor `MODERADO` aislado sin lluvia ni subida. |
| **Precaución** (`precaucion` + `activo`) | **Ámbar continuo (`#F59E0B`)** | Evento ya en curso o reciente en la cuenca: lluvia observada fuerte (`3 h / 6 h / 12 h`), rayos GOES-19 sobre cabecera (`≥ 15 / 15 min`), limnímetro empezando a subir o elevado sobre base 24 h, alerta oficial de cuenca INA-CIRSA o aviso ciudadano local de peligro sin confirmar. |
| **Alerta crecida** (`peligro` + `activo`) | **Rojo continuo (`#EF4444`)** | Aviso a Muy Corto Plazo SMN (`Immediate`), lluvia intensa en cuenca alta (`3 h / 6 h / 12 h`), subida rápida o nivel alto sostenido en limnímetros, umbral oficial `PELIGRO` / `MODERADO` corroborado, o avisos ciudadanos confirmados. |
| **Sin datos** (`sin_datos`) | Gris neutro (`#64748B`) | Faltan datos de lluvia en vivo (o modo sin conexión en el celular) y no hay alertas activas. |

### 3. Lluvia en cabecera (ventanas `3 h`, `6 h` post-tormenta y `12 h`) y sensibilidad
Toma el **máximo en vivo** entre Open-Meteo (4 puntos superiores), pluviómetros APRHI, INA Alerta5 y satélite GOES-19. La ventana intermedia de **`6 h`** evita el "falso verde" cuando para de llover en las sierras pero la onda de crecida todavía está viajando hacia los balnearios:

| Ventana | Precaución (cuenca normal `1,0x`) | Alerta crecida (cuenca normal `1,0x`) | Suelo saturado / cuenca rápida (`0,80x`) | Cuenca quemada reciente (`0,70x`) |
|---|---:|---:|---:|---:|
| **Últimas ~3 h** | `≥ 8,0 mm` | `≥ 20,0 mm` | `6,4 / 16,0 mm` | `5,6 / 14,0 mm` |
| **Últimas 6 h** *(onda en tránsito)* | `≥ 10,0 mm` | `≥ 25,0 mm` | `8,0 / 20,0 mm` | `7,0 / 17,5 mm` |
| **Últimas 12 h** | `≥ 15,0 mm` | `≥ 40,0 mm` | `12,0 / 32,0 mm` | `10,5 / 28,0 mm` |

- **Cuenca quemada (`0,70x`):** `≥ 5 %` de superficie superior o `≥ 500 ha` quemadas en los últimos 3 años (IDECOR).
- **Suelo saturado o respuesta rápida (`0,80x`):** humedad de suelo `≥ 0,36` o lluvia previa `72 h ≥ 45 mm`, o cuencas de fuerte pendiente (`San Antonio`, `Mina Clavero`, `Anisacate`).

### 4. Sensores de nivel y filtros anti-fallas
- **Subida rápida:** `+0,08 m` en 3 h activa `Precaución`; `+0,15 m` en 3 h o `+0,10 m` en 1 h activa `Alerta crecida`.
- **Bajante peligrosa (exceso sobre base de 24 h):** `+0,20 m` sobre el mínimo de las últimas 24 h mantiene `Precaución` y `+0,40 m` mantiene `Alerta crecida` aunque el río ya esté bajando (`delta_3h < 0`).
- **Higiene de telemetría:** descarta valores centinela (`-9999`, fuera de `[-5, 25] m`), elimina picos ultrasónicos aislados de 1 muestra (`> 3 m` en ≤ 30 min que revierten), suaviza con mediana de 45 min, rechaza coordenadas `(0, 0)` o lecturas sin timestamp válido, ignora `HorasSinRegistro` cuando viene `null` y degrada a `Aviso preventivo` (con nota de posible descalibración) un sensor INA-CIRSA `MODERADO` aislado y plano durante 12 h sin lluvia ni subida en otros sensores.

### 5. Reportes ciudadanos y corroboración física
- **Vigencia inicial por tipo:** `45 min` (*Tranquilo*), `1 h 30` (*Corriente fuerte*), `2 h` (*Agua turbia* / *Vado cortado*), `3 h` (*Guardavidas*), extensible con confirmaciones `+1` hasta un tope.
- **Anti-spam y decaimiento:** un único reporte suma como máximo `1,0` (`0,75` en corriente fuerte) → `Precaución` (y resalta solo el tramo local de `±0,6 km` en el mapa). Múltiples personas desde la misma IP tienen un tope combinado de `1,25`. Pasados `60 min` sin confirmaciones nuevas, el peso decae a `0,5x`.
- **Escalamiento a `Alerta crecida` (`≥ 2,0`):** requiere confirmaciones de distintas IPs/personas, o bien 1 reporte fresco corroborado (`+1,0`) por una señal física **activa** en la cuenca (lluvia observada, rayos, sensor subiendo/elevado o alerta oficial activa; nunca por un mero pronóstico preventivo).

---

## Límites reales y honestos

1. **Quebradas y afluentes cortos no instrumentados:** una tormenta muy localizada entre la cabecera y un balneario puede provocar repuntes antes de llegar al limnímetro principal.
2. **Crecidas continuas de más de 24 h en APRHI:** la tabla pública `nivel10min_ultimas24hs_tab` de APRHI solo expone las últimas 24 h; si el nivel queda alto sin bajar durante más de un día completo, `excess_24h` pierde la base previa (en ese caso siguen actuando los niveles oficiales INA-CIRSA, la lluvia acumulada 12 h y los avisos ciudadanos).
3. **Paralaje y cobertura satelital:** GOES-19 estima lluvia desde la nube cada ~10 min y puede subestimar tormentas muy chicas o en arranque en frío tras un reinicio del servidor.
4. **Maniobras de compuertas sin feed anticipado:** no existen avisos automáticos públicos de apertura de diques antes de que suba un sensor aguas abajo.
5. **Zonas sin señal celular:** en sectores encajonados sin cobertura la app guarda el último mapa y cuidados fijos en el teléfono, pero muestra siempre **`Sin datos`** hasta recuperar conexión.

> Más detalle técnico sobre el registro maestro de estaciones futuras y el simulador histórico en **[docs/DATOS_Y_METODOLOGIA.md](docs/DATOS_Y_METODOLOGIA.md)**.

---

## Cómo correrlo en tu computadora

### Opción rápida (local con Python + Node)

Requisitos: Python 3.12+ (con entorno virtual en `backend/.venv`), Node 20+ y `npm`.

```bash
git clone https://github.com/EnzoFernandezz11/caudal.git
cd caudal

# Si es la primera vez, instalá dependencias:
cd backend && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt && cd ..
cd frontend && npm ci && cd ..

# Levantar backend (8000) + frontend (3000) juntos:
./start.sh
```

Abrí `http://127.0.0.1:3000` (la API interactiva queda en `http://127.0.0.1:8000/docs`).

### Con Docker

```bash
./start.sh docker
# o: docker compose up --build
```

### Tests y simulador de días históricos

```bash
# Backend (motor de riesgo, conectores, replays históricos, snapshots e integridad GIS)
cd backend && .venv/bin/pytest -v

# Reporte comparativo de escenarios históricos (crecida Achala, cuenca quemada, glitches, caída total)
cd backend && .venv/bin/python scripts/run_simulation_report.py

# Frontend (tests de segmentación de mapa, ESLint y build de producción)
cd frontend && node --test src/lib/geo.test.mjs && npm run lint && npm run build
```

---

## Arquitectura breve

- **`backend/` (Python + FastAPI + SQLite):** pipeline GIS (`scripts/build_geo_data.py` con Shapely + NumPy) que genera las trazas, perfiles de elevación y puntos del cauce en `data/rivers_geo.json`; agregador asíncrono (`app/services/aggregator.py`, caché escalonada `5 min / 30 min / 6 h`, retención `stale` ≤ 1 h y snapshots en `rios.db`); motor de riesgo determinista con veto *fail-closed* (`app/services/risk_engine.py`); y API REST de reportes ciudadanos con vigencia diferenciada (`45 min` a `3 h` inicial, `app/routers/reports.py`).
- **`frontend/` (Next.js App Router + TypeScript + Tailwind + MapLibre GL):** interfaz diurna mobile-first sin tarjetas técnicas pesadas y mapa con tiles de Esri World Street Map y World Imagery (`maxzoom 17`, respaldo OpenStreetMap).

---

## Documentación y aportes

- **[Fuentes públicas, metodología y registro futuro](docs/DATOS_Y_METODOLOGIA.md)**
- **[Cómo contribuir al proyecto](CONTRIBUTING.md):** tanto si conocés un balneario/vado peligroso (sin saber programar) como si querés sumar ríos, sensores o código.
- **[Licencia MIT](LICENSE)**
