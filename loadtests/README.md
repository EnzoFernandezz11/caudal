# Pruebas de carga (k6) para Caudal Córdoba

Esta suite mide cuántas consultas y reportes concurrentes soporta el backend de **Caudal** antes de degradarse, sin tocar la base de datos de trabajo ni el servidor que ya tengas corriendo.

## Requisitos

- `k6` instalado en el sistema.
- Entorno Python del backend ya configurado en `backend/.venv`.

## Qué simula el script (`k6_caudal.js`)

Mezcla de tráfico orientada a uso real en fin de semana / alerta en sierras:

- **55%** `GET /api/v1/rivers` (pantalla principal / mapa de todos los ríos)
- **38%** `GET /api/v1/rivers/{slug}` (vista de detalle de un río al azar)
- **4%** `POST /api/v1/reports` (avisos ciudadanos nuevos y auto-fusión `merged_into_existing`)
- **3%** `POST /api/v1/reports/{id}/confirm` (confirmaciones de avisos existentes)

Perfiles disponibles (`PROFILE`):

- `smoke`: 5 VUs constantes durante 15s (verificación rápida).
- `realistic` (default): rampa de 10 → 25 → 50 → 80 VUs durante 70s con pausas humanas entre acciones (`1.5s–3.5s`).
- `stress`: tasa de llegada abierta (`ramping-arrival-rate`) de 2 hasta `MAX_RPS` (default `50` req/s) en 90s para encontrar el punto de quiebre real.
- `capacity`: tasa de llegada abierta sin pausas, 8 escalones de 15s (120s) hasta `MAX_RPS` (default `600` req/s), hasta 1500 VUs, timeout 10s. Mide el techo de req/s; los GET envían `Accept-Encoding: gzip` como un navegador. Corrida total < 240s (TTL de caché del backend: 300s).

Antes de correr k6, `run_local_loadtest.sh` imprime el estado de la fuente `Alertas SMN`; si no es `live`, avisa con un WARNING porque los tiempos serán irrealmente bajos.

## Cómo ejecutar en local (instancia aislada)

El script `run_local_loadtest.sh` crea una SQLite temporal en `/tmp`, levanta `uvicorn` en el puerto `18000`, calienta la caché en todos los workers, corre `k6` y limpia todo al terminar.

```bash
# Uso realista con 1 worker (igual al Dockerfile actual)
./loadtests/run_local_loadtest.sh

# Prueba de estrés hasta 40 req/s con 1 worker
PROFILE=stress MAX_RPS=40 ./loadtests/run_local_loadtest.sh

# Capacidad máxima (req/s) con 1 worker, exportando resumen
PROFILE=capacity MAX_RPS=600 SUMMARY_OUT=/tmp/capacity.json ./loadtests/run_local_loadtest.sh

# Prueba de estrés escalando a 4 workers
PROFILE=stress WORKERS=4 MAX_RPS=60 ./loadtests/run_local_loadtest.sh

# Modo 100% offline usando el simulador WireMock del repo
MODE=mock PROFILE=realistic ./loadtests/run_local_loadtest.sh

# Exportar resumen JSON de k6
SUMMARY_OUT=/tmp/resumen_k6.json PROFILE=realistic ./loadtests/run_local_loadtest.sh
```

## Cómo ejecutar contra staging o producción (solo lectura)

Para medir un servidor ya desplegado sin crear reportes ciudadanos falsos en su base:

```bash
BASE_URL="https://tu-dominio-staging.example" PROFILE=realistic ENABLE_WRITES=0 k6 run loadtests/k6_caudal.js
```
