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

Esta herramienta cruza datos públicos de lluvia en cuenca alta, humedad del suelo, caudal modelado, sensores oficiales y avisos recientes de la gente en un mapa cercano tipo Waze, con lenguaje cotidiano y sin tecnicismos en primer plano.

> **Aviso importante de seguridad:** Caudal es una referencia **orientativa**. Nunca afirma que un río está "100% seguro". En las sierras una creciente puede llegar rápido y sin lluvia local: respetá siempre a **guardavidas, Defensa Civil (103), DUAR, bomberos (911) y cartelería en el lugar**.

---

## Cómo se usa (en 2 pasos)

1. **Elegí el río (`/`):** un río por vez con su estado actual en lenguaje claro (*"agua clara hoy, sin lluvias en las sierras"*), buscador por río o balneario y botón **"Cerca mío"** por ubicación.
2. **Mapa cercano + avisos (`/rio/[slug]`):** mapa enfocado en el tramo de balnearios (calle/topo y satélite HD), colores de tramo tipo Waze (*Tranquilo · Precaución · Crecida*), advertencias conocidas de vados, diquecitos y zonas de ollas, botón **`+ Avisar`** en 2 toques sin registro, y panel **`Ver cómo está el río`** con lluvia horaria simple y perfil de bajada desde la sierra.

### Ríos incluidos hoy

- **Valle de Punilla:** Río San Antonio (`Cuesta Blanca` → `El Fantasio`) y Río Cosquín (`Uranga` → `Bialet Massé`)
- **Valle de Calamuchita:** Río Santa Rosa (`Playa Miami` → `Santa Rita`) y Río Los Reartes (`Villa Berna` → `Playa de los Sueños`)
- **Traslasierra:** Río Mina Clavero (`Nacimiento` → `Los Elefantes`)
- **Paravachasca:** Río Anisacate (`La Serranita` → `Diquecito RN5`)

---

## Cómo correrlo en tu computadora

### Opción rápida (local con Python + Node)

Requisitos: Python 3.12+ (con entorno virtual en `backend/.venv`), Node 20+ y `npm`.

```bash
git clone <url-del-repo>
cd rios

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

- **`backend/` (Python + FastAPI + SQLite):** pipeline GIS (`scripts/build_geo_data.py` con Shapely + NumPy) que genera las trazas, perfiles de elevación y puntos del cauce en `data/rivers_geo.json`; agregador asíncrono (`httpx` + caché 10 min + snapshots en `rios.db`); motor de índice de riesgo (`app/services/risk_engine.py`); y API REST de reportes ciudadanos con expiración a las 4 horas.
- **`frontend/` (Next.js App Router + TypeScript + Tailwind + MapLibre GL):** interfaz diurna mobile-first sin tarjetas técnicas pesadas y mapa con tiles de Esri World Street Map y World Imagery (`maxzoom 17`).

---

## Documentación y aportes

- **[Cómo funcionan los datos, fuentes públicas y límites](docs/DATOS_Y_METODOLOGIA.md):** explicación completa de dónde sale cada dato, cómo se cruza y qué cosas no puede detectar la app.
- **[Cómo contribuir al proyecto](CONTRIBUTING.md):** tanto si conocés un balneario/vado peligroso (sin saber programar) como si querés sumar ríos, sensores o código.
- **[Licencia MIT](LICENSE)**
