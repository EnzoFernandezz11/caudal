# Fuentes de Datos, Metodología y Límites

Este documento explica con total transparencia de dónde saca **Caudal** cada dato, cómo los evalúa para estimar alertas en un río serrano, cómo se conservan las estaciones de cuencas futuras y cómo funciona el simulador de días históricos.

---

## 1. Fuentes públicas y gratuitas

Caudal no usa APIs privadas ni inventa lecturas: consulta exclusivamente servicios públicos y abiertos.

| Qué necesitamos | Fuente | Cómo se usa |
|---|---|---|
| **Sensores de altura, caudal y lluvia (10 min)** | **APRHI Córdoba — SIHM (`Estaciones_ultimamedicion_Publico` + `nivel10min_ultimas24hs_tab`)** | Endpoint ArcGIS REST público sin autenticación. Agrega estaciones de **APRHI**, **INA-CIRSA**, **Bioagroindustria**, **EPEC** (diques), **DPV** (Altas Cumbres) y **SNIH**, dando cobertura de nivel real (`m`), caudal (`Caudal_ls`) y lluvia en **los 6 ríos** cada 10 min. |
| **Alertas telemétricas por estación y cuenca (5 min)** | **INA-CIRSA SGA (`sgainacirsa.ddns.net/geoserver/wspCirsa/ows`)** | GeoServer WFS público sin autenticación (`sgaViewEstaciones`, `sgaViewDWData24h`, `sgaViewAlertasCuencas`). Aporta 73 estaciones VHF/ALERT y el nivel oficial de amenaza por cuenca (`NORMAL` a `PELIGRO`). |
| **Respaldo nacional hidrométrico** | **INA Alerta5 (`alerta.ina.gob.ar/a5`)** | Mantiene respaldo histórico/4-horario en estaciones `RHN - SAT` (ej. `Anisacate - Santa Ana`, `PN Quebrada del Condorito`, `Bosque Alegre`, `El Durazno`). |
| **Lluvia modelada, inestabilidad convectiva y ensambles** | **Open-Meteo Forecast & Ensemble API** | Consulta cada 5 min 4 puntos de la mitad superior de cada cuenca (regla del peor punto) incluyendo `precipitation`, `showers`, `cape`, `convective_inhibition`, `lifted_index`, `wind_gusts_10m` y `soil_moisture` (`0–81 cm`), más clima local por balneario. Suma **Open-Meteo Ensemble** (`icon_global` 40 m. + `ecmwf_ifs025` 51 m., P90 cada 30 min). |
| **Alertas oficiales y ACP** | **Servicio Meteorológico Nacional (`ssl.smn.gob.ar/CAP/AR.php`)** | Descarga los documentos CAP 1.2 oficiales (alertas meteorológicas y **Avisos a Muy Corto Plazo / ACP**) y verifica intersección geométrica contra el polígono real de la cuenca. |
| **Lluvia y rayos por satélite (~2,5 km)** | **NOAA GOES-19 (`noaa-enterprise-rainrate-pds` RRQPE-AWIPS + `noaa-goes19` GLM)** | Estima tasa de lluvia observada cada 10 min y densidad de rayos sobre cada cabecera cada ~2–5 min (detección temprana de celdas convectivas que escapan a grillas de 9 km o al bloqueo orográfico de Traslasierra). |
| **Pronóstico orográfico 4 km** | **WRF-SMN (`s3://smn-ar-wrf`)** | Worker en segundo plano (caché 6 h en SQLite) sobre corridas `WRFDETAR_01H` para resolver precipitación en Altas Cumbres, Achala, Los Gigantes y Champaquí. |
| **Áreas quemadas, subcuencas y Bomberos** | **IDECOR Mapas Córdoba WFS + APRHI `SubcuencasEmablsesPUBLICA`** | Precalcula en `rivers_geo.json` polígonos reales de subcuenca, hectáreas quemadas en los últimos 3 años (`area_quemada_2024..2026`) para ajustar sensibilidad de escorrentía, y el cuartel de **Bomberos Voluntarios (`idecor:cuarteles_bbvv`)** más cercano con teléfono por balneario. |
| **Lluvia comunitaria y granizo** | **Proyecto MATTEO (UNC FCEFyN / APRHI — `_Proyecto_MATTEO_CPA`)** | Capa informativa comunitaria (escuelas y vecinos vía app Colectar) de lluvia acumulada y reportes de granizo en las últimas 48 h. |
| **Estado de rutas de acceso** | **Vialidad Nacional (CSV público)** | Detecta cortes o precauciones únicamente en **rutas nacionales (`RN 38`, `RN 20`, `RN 36`)** sin alterar el semáforo del río; **no incluye rutas provinciales (`RP 5`, `RP 14`, `RP 34`, `RP S271`)**. |
| **Traza del cauce y relieve** | **OpenStreetMap (Overpass) + IDECOR WFS + Copernicus DEM** | Geometría continua del cauce (`rivers_geo.json`), perfil longitudinal y peligros fijos (vados, diquecitos/azudes, confluencias, saltos). |
| **Avisos de la gente** | **Reportes en SQLite local (`rios.db`)** | Reportes rápidos sin login con vigencia diferenciada (`45 min` a `3 h` inicial según tipo), auto-fusión, confirmación `+1`, moderación automática y tope de peso por IP. |

> **Criterio de honestidad por cuenca:** Si una estación oficial pertenece a un dique aguas abajo (como el Lago San Roque respecto del Río San Antonio), se muestra solo como contexto de embalse receptor y **nunca** como nivel del río en el balneario.

---

## 2. Cómo se estima el estado del río (`risk_engine.py`)

Caudal **no promedia** señales ni calcula un puntaje compuesto. Opera con **lógica de veto (*fail-closed*)** y protecciones empíricas contra sensores defectuosos:

1. **Alertas oficiales SMN (`smn_cap.py`):** si un polígono CAP vigente cubre la cuenca (deduplicado por evento, con TTL de 15 min por XML), activa **`Aviso preventivo`** (`precaucion` + `preventivo`) cuando es una alerta a futuro, o **`Alerta crecida` (`peligro` + `activo`)** si es un **Aviso a Muy Corto Plazo (`urgency == Immediate`)**.
2. **Múltiples limnímetros en vivo (APRHI 10 min + INA-CIRSA 5 min + fallback INA5):**
   - **Filtrado anti-glitches:** descarta valores centinela (`-9999`, fuera de `[-5, 25] m`), elimina picos aislados de 1 muestra (`> 3 m` en 10 min que revierten), suaviza con mediana de las últimas 2–3 muestras, descarta lecturas sin timestamp válido y lee `Caudal_ls` solo del snapshot principal (evitando la columna `caudal` duplicada de la vista 10-min). La frescura usa siempre `UltimaActualizacion` (ignorando `HorasSinRegistro` cuando es `null`).
   - **Subida rápida y nivel sobre base 24 h (sin depender de cero absoluto):** activa **`Precaución`** desde `+0,08 m` en 3 h o `+0,20 m` sobre el mínimo de 24 h; y **`Alerta crecida`** desde `+0,15 m` en 3 h, `+0,10 m` en 1 h o **`>= +0,40 m` sobre la base de 24 h** (mantiene la alerta durante la bajante peligrosa aunque `delta_3h` ya sea negativo).
   - **Protección contra sensores pegados en día seco:** si un único sensor INA-CIRSA marca `MODERADO` sin lluvia (`< 2 mm / 3 h` y `< 4 mm / 6 h`) ni subida en ningún sensor de la cuenca, se mantiene en **`Aviso preventivo`** (`precaucion` + `preventivo`) con nota de posible descalibración, sin disparar falso `peligro`.
3. **Sensibilidad por suelo saturado y cuenca quemada:**
   - Si la cuenca tiene **>= 5 % o >= 500 ha quemadas** en los últimos 3 años (ej. Los Reartes), los umbrales de lluvia se escalan a **`0,70x`** (`5,6 / 14 mm` en 3 h; `7,0 / 17,5 mm` en 6 h).
   - Si el suelo está saturado (`soil_moisture >= 0,36` o `rain_prev_72h >= 45 mm`) o la cuenca es de respuesta rápida (`san-antonio`, `mina-clavero`, `anisacate`), se escalan a **`0,80x`**.
4. **Lluvia observada multi-fuente (`3 h`, `6 h` post-tormenta y `12 h`):** toma el máximo vivo entre Open-Meteo, pluviómetros APRHI, INA-CIRSA, INA5 y GOES-19 RRQPE (`>= 8 / >= 20 mm` en 3 h, `>= 10 / >= 25 mm` en 6 h para cubrir la onda de crecida en tránsito, y `>= 15 / >= 40 mm` en 12 h sin escalar). Sin al menos una lectura de lluvia en vivo en cabecera el motor devuelve **`Sin datos`** (salvo que exista una alerta activa). Ante microcortes de feeds (< 1 h), conserva alertas previas no expiradas como `stale` sin permitir que datos viejos tranquilos declaren `Sin alertas`.
5. **Alertas tempranas convectivas (`Aviso preventivo` salvo rayos en cabecera):** `CAPE >= 1000 J/kg` + `CIN <= 75` + `LI <= -3` con probabilidad ≥ 50 %, Ensemble P90 ≥ 20 mm (≥ 20 % miembros) o WRF 4 km ≥ 12 mm/3 h activan **`Aviso preventivo`** (traza punteada ocre); los rayos GOES-19 GLM (≥ 15 flashes/15 min) activan **`Precaución` activa**.
6. **Avisos ciudadanos:** ponderados por persona e IP distinta con decaimiento a 60 min y corroboración física (`+1.0`) exigiendo al menos una señal física **activa** en la cuenca (no un mero pronóstico preventivo).

---

## 3. Cobertura actual y registro maestro de expansión (`cordoba_stations_registry.json`)

El script `backend/scripts/sync_cordoba_registry.py` mantiene un inventario actualizado sin descartar ninguna estación descubierta:
- **6 cuencas activas** con limnímetros y pluviómetros en vivo: **San Antonio**, **Cosquín**, **Santa Rosa**, **Los Reartes**, **Mina Clavero** y **Anisacate**.
- **15 ríos/arroyos candidatos futuros** con códigos de sensores ya verificados (`Río Grande/Ume Pay`, `El Durazno`, `Quillinzo`, `De la Cruz`, `Los Chorrillos`, `Las Mojarras`, `Río del Medio`, `Los Espinillos`, `San Pedro`, `Panaholma/Los Sauces`, `Suquía`, `Guanasacate`, `Santa Catalina`, `Segundo/Xanaes`, `Tercero/Ctalamochita`).
- **25 diques/embalses** (`San Roque`, `Los Molinos`, `Embalse Río III`, `La Viña`, etc.), **293 estaciones en registro serrano (`all_sierra_stations`)**, **73 estaciones INA-CIRSA** y **186 cuarteles de Bomberos Voluntarios**.

---

## 4. Simulador de días históricos (tipo WireMock)

Para reproducir crecidas históricas y casos borde sin esperar una tormenta real:
- **Escenarios (`backend/tests/fixtures/scenarios/`):** `crecida_serrana_achala_2025` (`t0_inicio` → `t1_pico` → `t2_bajante`), `tormenta_localizada_quebrada`, `cuenca_quemada_lluvia_moderada`, `dia_seco_con_glitches` y `caida_parcial_y_total`.
- **Reporte comparativo rápido:** `cd backend && .venv/bin/python scripts/run_simulation_report.py`.
- **Servidor HTTP interactivo (`mock_sources_server.py`):** permite levantar el backend + frontend completos apuntando a `http://127.0.0.1:8099` y cambiar de escenario/paso temporal en vivo (`POST /_sim/scenario/{name}/{step}`).

---

## 5. Qué NO hace Caudal (límites importantes)

1. **Sin garantía absoluta entre estaciones:** aunque los 6 ríos ya cuentan con limnímetros en vivo, una tormenta localizada en un afluente no instrumentado puede generar repuntes rápidos antes de llegar al sensor principal.
2. **Crecidas continuas de más de 24 h en APRHI:** `nivel10min_ultimas24hs_tab` entrega solo las últimas 24 h; si el nivel queda elevado más de un día sin bajar, `excess_24h` pierde la línea base previa (respaldan los umbrales INA-CIRSA, lluvia 12 h y avisos ciudadanos).
3. **No detecta maniobras programadas de compuertas sin feed público:** salvo cuando hay sensor aguas abajo o rebalse de vertedero.
4. **No reemplaza guardavidas, Bomberos ni Defensa Civil:** la presencia de guardavidas refiere a cobertura estacional habitual; ante sirenas, vados cubiertos o agua turbia, salir del cauce de inmediato.
