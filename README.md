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

Esta herramienta cruza datos públicos de sensores oficiales en vivo (altura, caudal y lluvia), alertas del Servicio Meteorológico Nacional, lluvia en cuenca alta, satélite y avisos recientes de la gente en un mapa cercano tipo Waze, con lenguaje cotidiano y sin tecnicismos en primer plano.

> **Aviso importante de seguridad:** Caudal es una referencia **orientativa**. Nunca afirma que un río está "100% seguro". En las sierras una creciente puede llegar rápido y sin lluvia local: respetá siempre a **guardavidas, Bomberos (100), Defensa Civil (103), Emergencias (911), DUAR y cartelería en el lugar**.

---

## Cómo se usa (en 2 pasos)

1. **Elegí el río (`/`):** un río por vez con su estado actual en lenguaje claro (*"Sin alertas activas en las sierras: mirá igual el agua antes de entrar"*), buscador por río o balneario y botón **"Cerca mío"** por ubicación.
2. **Mapa cercano + avisos (`/rio/[slug]`):** mapa enfocado en el tramo de balnearios (calle/topo y satélite HD), colores de tramo tipo Waze (*Sin alertas · Precaución · Alerta crecida · Sin datos*), advertencias conocidas de vados, diquecitos y zonas de ollas, botón **`+ Avisar`** en 2 toques sin registro, y panel **`Ver cómo está el río`** con lluvia horaria simple y perfil de bajada desde la sierra.

### Ríos incluidos hoy

- **Valle de Punilla:** Río San Antonio (`Cuesta Blanca` → `El Fantasio`) y Río Cosquín (`Uranga` → `Bialet Massé`)
- **Valle de Calamuchita:** Río Santa Rosa (`Playa Miami` → `Santa Rita`) y Río Los Reartes (`Villa Berna` → `Playa de los Sueños`)
- **Traslasierra:** Río Mina Clavero (`Nacimiento` → `Los Elefantes`)
- **Paravachasca:** Río Anisacate (`La Serranita` → `Diquecito RP5`)

---

## Qué datos toma y cómo los usa

Caudal consulta **fuentes públicas y gratuitas** (sin APIs privadas ni lecturas inventadas) con **caché escalonada de `5 min / 30 min / 6 h`** según la frecuencia real de cada servicio:

1. **Sensores oficiales en vivo (caché 5 min):** lee telemetría provincial de nivel, caudal, lluvia y diques desde **APRHI SIHM**, estaciones VHF/ALERT y alertas oficiales por cuenca desde **INA-CIRSA**, y respaldo hidrométrico nacional desde **INA Alerta5** con cobertura en los 6 ríos activos.
2. **Lluvia en cuenca alta, alertas y satélite (caché 5 min / 30 min / 6 h):**
   - **Open-Meteo Forecast & Ensemble** (GFS/ECMWF/ICON): lluvia horaria y humedad del suelo en cuenca alta + clima por balneario cada **5 min**, y ensambles probabilísticos (P90) cada **30 min**.
   - **SMN CAP:** alertas meteorológicas oficiales y Avisos a Muy Corto Plazo (ACP) intersectados con cada cuenca cada **5 min**.
   - **NOAA GOES-19:** tasa de lluvia satelital (**RRQPE**) y densidad de rayos (**GLM**) cada **5 min**.
   - **WRF-SMN:** pronóstico horario orográfico de alta resolución (4 km en AWS S3), actualizado en segundo plano con caché de **6 h** en SQLite.
3. **Geografía, contexto de cuenca y accesos:**
   - **IDECOR** (subcuencas, áreas quemadas recientes para ajustar sensibilidad de escorrentía y cuarteles de Bomberos Voluntarios), **OpenStreetMap (Overpass)** y **Copernicus DEM** para traza del cauce y relieve.
   - **Proyecto MATTEO** (capa comunitaria de lluvia y granizo 48 h, caché **30 min**) y **Vialidad Nacional** (estado de rutas de acceso, caché **30 min** — cubre solo rutas nacionales `RN`, no rutas provinciales `RP`).
4. **Mapas y avisos de la gente:** dibuja calles y satélite con **Esri World Street Map / World Imagery** (respaldo OpenStreetMap) y suma reportes ciudadanos sin login con **vigencia diferenciada de `45 min` a `3 h` inicial** según el tipo de reporte (extensible con confirmaciones `+1` hasta un tope, auto-fusión y moderación automática).

### Cómo calcula el estado que ves

Usa un **motor de riesgo determinista con lógica de veto (*fail-closed*)** que **no promedia** señales ni calcula puntajes ponderados:
- Cualquier disparador crítico activo —alerta oficial SMN/ACP, lluvia intensa en cuenca alta (multi-fuente), subida rápida o nivel elevado sobre base 24 h en limnímetros, alerta oficial de cuenca INA-CIRSA o avisos ciudadanos corroborados— fija el nivel más alto correspondiente, ajustando umbrales de lluvia ante suelo saturado, pendiente rápida o áreas quemadas recientes.
- Si falta telemetría o falla una fuente crítica sin datos en vivo suficientes, nunca asume que el río está seguro y muestra **`Sin datos`**.
- El resultado se traduce siempre a uno de los cuatro estados reales del sistema: **`Sin alertas`**, **`Precaución`**, **`Alerta crecida`** o **`Sin datos`**.

> El detalle completo de fórmulas, límites y cobertura por cuenca está en **[docs/DATOS_Y_METODOLOGIA.md](docs/DATOS_Y_METODOLOGIA.md)**.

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

### Tests y verificación

```bash
# Backend (motor de riesgo, parsers, SQLite e integridad de rivers_geo.json)
cd backend && .venv/bin/pytest -v

# Frontend (ESLint + build de producción)
cd frontend && npm run lint && npm run build
```

---

## Arquitectura breve

- **`backend/` (Python + FastAPI + SQLite):** pipeline GIS (`scripts/build_geo_data.py` con Shapely + NumPy) que genera las trazas, perfiles de elevación y puntos del cauce en `data/rivers_geo.json`; agregador asíncrono (`httpx` + caché escalonada `5 min / 30 min / 6 h` + snapshots en `rios.db`); motor de riesgo determinista con lógica de veto *fail-closed* (`app/services/risk_engine.py`); y API REST de reportes ciudadanos con vigencia diferenciada (`45 min` a `3 h` inicial según el tipo de reporte).
- **`frontend/` (Next.js App Router + TypeScript + Tailwind + MapLibre GL):** interfaz diurna mobile-first sin tarjetas técnicas pesadas y mapa con tiles de Esri World Street Map y World Imagery (`maxzoom 17`).

---

## Documentación y aportes

- **[Cómo funcionan los datos, fuentes públicas y límites](docs/DATOS_Y_METODOLOGIA.md):** explicación completa de dónde sale cada dato, cómo se cruza y qué cosas no puede detectar la app.
- **[Cómo contribuir al proyecto](CONTRIBUTING.md):** tanto si conocés un balneario/vado peligroso (sin saber programar) como si querés sumar ríos, sensores o código.
- **[Licencia MIT](LICENSE)**
