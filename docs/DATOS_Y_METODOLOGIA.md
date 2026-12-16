# Fuentes de Datos, Metodología y Límites

Este documento explica con total transparencia de dónde saca **Caudal** cada dato, cómo los cruza para estimar el estado de un río serrano y cuáles son sus límites reales.

---

## 1. Fuentes públicas y gratuitas

Caudal no usa APIs privadas ni inventa lecturas: consulta exclusivamente servicios públicos y abiertos.

| Qué necesitamos | Fuente | Cómo se usa |
|---|---|---|
| **Traza real del río** | **OpenStreetMap (Overpass API)** y **IDECOR Mapas Córdoba (WFS `idecor:cursos_agua`)** | El script `backend/scripts/build_geo_data.py` descarga la geometría del cauce (`~3 m` de detalle en OSM; IDECOR como respaldo oficial), une segmentos aguas abajo y snappea sobre esa línea todos los balnearios y puntos de cuidado. |
| **Desnivel desde la sierra** | **Open-Meteo Elevation (Copernicus DEM)** | Muestrea 35 puntos desde la naciente hasta la desembocadura, aplica un suavizado monótono aguas abajo y estima la pendiente media de la cuenca y zonas con caída brusca (*saltos y ollas*). |
| **Lluvia en cuenca alta y clima local** | **Open-Meteo Weather Forecast** | Consulta cada 10 minutos la lluvia horaria de las últimas 72 h, las próximas 3 h y la humedad superficial del suelo en las **nacientes serranas** (no solo en el pueblo), además de temperatura y tiempo actual en el balneario. |
| **Caudal modelado a escala de cuenca** | **Open-Meteo GloFAS Flood API** | Compara el caudal diario estimado (`m³/s`) frente al promedio histórico del punto. |
| **Sensores telemétricos locales** | **INA Alerta5 (`alerta.ina.gob.ar`, INA-CIRSA)** | Lee observaciones reales de estaciones en la cuenca correspondiente cuando existen y transmiten (actualmente `Anisacate - Santa Ana` para nivel en Anisacate y `Bosque Alegre` para lluvia en San Antonio/Anisacate). |
| **Mapas y vista satelital** | **Esri World Street Map** y **Esri World Imagery** (con respaldo **OpenStreetMap**) | Basemaps en MapLibre GL limitados a `maxzoom 17` para evitar cuadros vacíos al acercar en balnearios. |
| **Avisos de la gente** | **Reportes en SQLite local (`rios.db`)** | Reportes rápidos sin login (*Agua turbia / creciendo*, *Vado cortado*, *Corriente fuerte*, *Hay guardavidas*, *Tranquilo*) que vencen automáticamente a las **4 horas** y permiten confirmación `+1` (rate-limit por IP hasheada). |

> **Criterio de honestidad por cuenca:** Si una estación oficial pertenece a un dique aguas abajo (como el Lago San Roque respecto del Río San Antonio) o a otra subcuenca (como El Durazno respecto de Los Reartes/Santa Rosa), **no se muestra como nivel del río** para no confundir a quien va al balneario.

---

## 2. Cómo se estima el estado del río (`risk_engine.py`)

El backend calcula un índice explicable de `0` a `100` (que la interfaz traduce a **Tranquilo**, **Precaución**, **Alerta crecida** o **Sin datos**) combinando cuatro señales:

1. **Lluvia en la naciente (`rain`, peso base 45%):** toma el peor escenario entre la lluvia acumulada en cuenca alta en las últimas **3 h** (desde `15 mm` empieza a subir fuerte; `>= 35 mm` puntúa `100`), las últimas **12 h** (`30–60 mm`), el pronóstico de las próximas **3 h** y el pluviómetro INA si está activo en vivo.
2. **Tendencia en sensor de altura INA (`sensor`, peso base 25%):** solo se usa si la estación mide nivel del propio río y transmitió en las últimas **6 h** (`live`). Evalúa cuánto subió en 3 h (`>= +0,20 m` activa precaución; `>= +0,50 m` puntúa `100`).
3. **Caudal GloFAS frente a su media histórica (`glofas`, peso base 15%):** detecta si el río viene ya cargado respecto a lo normal (`ratio >= 1,5`).
4. **Avisos ciudadanos vigentes (`reports`, peso base 15%):** reportes de peligro activos en las últimas 4 h, con peso acotado para resistir spam.

### Redistribución automática y multiplicadores físicos

- **Si una cuenca no tiene sensor INA de nivel en vivo** (o el sensor está demorado > 6 h), su `25%` **se redistribuye automáticamente** entre lluvia en cuenca alta (`60%`) y caudal GloFAS (`25%`). Si tampoco responde GloFAS, la lluvia en cuenca alta pasa a pesar `85%`.
- **Saturación del suelo (`×1,00` a `×1,25`):** si ya llovió en las 72 h previas o la humedad superficial supera `0,32`, el suelo absorbe menos y la misma lluvia genera una crecida más violenta.
- **Pendiente de la sierra (`×1,00` a `×1,15`):** las cuencas más empinadas concentran el agua mucho más rápido.
- **Sin falso seguro (`sin_datos`):** si fallan todas las fuentes de telemetría a la vez (`rain_upper_3h_mm is None`, sin sensor INA vivo y sin GloFAS), el motor **nunca** devuelve `"Tranquilo"`: emite `sin_datos` y advierte explícitamente que no debe asumirse el cauce como seguro.
- **Ventana estimada de llegada:** cuando llueve `>= 15 mm` en cabecera (reciente o prevista), estima de forma orientativa el rango horario en que el repunte podría bajar hasta los balnearios según longitud del cauce y velocidad típica serrana (`10–15 km/h`).

---

## 3. Cobertura actual por río

| Río | Valle | Traza usada | Naciente monitoreada | Balnearios | Sensores INA vinculados |
|---|---|---|---|---|---|
| **Río San Antonio** | Punilla | OpenStreetMap (`64,9 km`) | Pampa de Achala / Copina | 5 (`Cuesta Blanca` → `El Fantasio`) | Pluviómetro `Bosque Alegre` |
| **Río Cosquín** | Punilla | OpenStreetMap (`75,3 km`) | Río Yuspe / Los Gigantes | 5 (`Uranga` → `Bialet Massé`) | Sin sensor directo en río |
| **Río Santa Rosa** | Calamuchita | OpenStreetMap (`53,1 km`) | Cerro Champaquí / Tabaquillos | 5 (`Playa Miami` → `Santa Rita`) | Sin sensor directo en río |
| **Río Los Reartes** | Calamuchita | IDECOR (`59,0 km`) | La Cumbrecita / Achala Sur | 4 (`Villa Berna` → `Playa de los Sueños`) | Sin sensor directo en río |
| **Río Mina Clavero** | Traslasierra | OpenStreetMap (`25,3 km`) | Nacimiento / Pampa de Achala | 5 (`Nacimiento` → `Los Elefantes`) | Sin sensor directo en río |
| **Río Anisacate** | Paravachasca | OpenStreetMap (`44,4 km`) | Altas Cumbres / La Bolsa Alta | 5 (`La Serranita` → `Diquecito RN5`) | Nivel `Anisacate - Santa Ana` + Pluv. `Bosque Alegre` |

---

## 4. Qué NO hace Caudal (límites importantes)

1. **No detecta remolinos ni pozones nuevos en tiempo real:** los satélites gratuitos (~10 m por píxel) no ven piedras ni pozos sumergidos de 1–2 m. Los avisos de ollas, vados y diquecitos surgen de **puntos curados conocidos** + **zonas con caída abrupta detectadas por el perfil DEM** + **avisos de la comunidad**.
2. **Los modelos meteorológicos tienen resolución de grilla (~9–11 km):** una tormenta muy localizada de verano en una quebrada puntual puede no quedar capturada con exactitud milimétrica por Open-Meteo.
3. **La telemetría estatal puede demorarse durante tormentas:** muchas estaciones transmiten cada 1–4 horas o pierden señal con lluvia intensa. Por eso el backend marca claramente cuándo un dato está `"stale"` (demorado) y nunca inventa estabilidad.
4. **No reemplaza guardavidas ni organismos oficiales:** si en el balneario hay bandera roja, sirena o personal pidiendo salir del agua, eso siempre tiene prioridad absoluta sobre cualquier pantalla.
