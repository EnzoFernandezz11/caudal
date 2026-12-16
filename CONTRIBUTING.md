# Cómo contribuir a Caudal

Caudal es un proyecto abierto hecho para ayudar a prevenir accidentes en los ríos de Córdoba. Podés aportar tanto **conocimiento local del río (sin saber programar)** como **código y nuevas fuentes de datos**.

---

## 1. Aportar conocimiento local (sin programar)

Si sos vecino, guardavidas, bombero o conocés bien un balneario, podés abrir un **Issue** en el repositorio contando cualquiera de estas cosas:

- **Balneario faltante o mal ubicado:** nombre exacto, río al que pertenece y ubicación aproximada (o link de Google Maps / OpenStreetMap).
- **Puntos peligrosos que deberían figurar:** vados que se cortan rápido, diquecitos/azudes con remolino abajo, ollas profundas o sectores encajonados sin salida lateral.
- **Datos prácticos del lugar:** si suele haber guardavidas en verano y cómo anda la señal de celular (`buena`, `media` o `baja`).
- **Errores en descripciones:** si algo está explicado de forma confusa para alguien que visita el río por primera vez.

---

## 2. Sumar un río o balneario en el código

Toda la geografía se genera de forma reproducible desde `backend/data/rivers_catalog.json` con `backend/scripts/build_geo_data.py`.

1. Editá `backend/data/rivers_catalog.json` agregando o corrigiendo el balneario (`checkpoints`) o punto de cuidado (`hazards`) con su `lat`, `lon` y descripción en español cotidiano (evitá jerga técnica).
2. Regenerá el archivo geográfico:

```bash
cd backend
.venv/bin/python scripts/build_geo_data.py
```

El script descarga la traza oficial (Overpass OSM con respaldo IDECOR), muestrea el perfil de elevación, **snappea cada balneario y peligro sobre el cauce real** y falla automáticamente si algún punto quedó a `>= 1,2 km` del río o si dos balnearios quedaron a menos de `0,25 km` entre sí.

3. Corré los tests para validar la integridad de `rivers_geo.json`:

```bash
.venv/bin/pytest -v
```

---

## 3. Sumar sensores oficiales o mejorar la app

Algunas líneas abiertas donde un aporte suma muchísimo:

- **Más estaciones telemétricas reales:** integrar nuevas series de **INA Alerta5**, **APRHI / PIHC** o **OHMC** (`backend/app/sources/`) validando que correspondan realmente a esa subcuenca.
- **Cobertura de más ríos cordobeses:** ej. Río Grande, Río Tercero / Ctalamochita, Río Panaholma, Río Yuspe alto, Río Suquía serrano o arroyos de Sierras Chicas.
- **Calibración del tiempo de crecida:** ajustar velocidades de descenso por cuenca junto con datos históricos de bomberos o Defensa Civil.
- **Soporte offline / PWA:** cachear en el teléfono el último estado y los mapas del tramo antes de salir hacia zonas sin señal.

---

## 4. Criterios antes de enviar un Pull Request

- **Seguridad ante todo:** la app nunca debe mostrar mensajes que aseguren que meterse al agua no tiene riesgo.
- **Lenguaje simple:** lo que ve cualquier persona en la pantalla principal y en el mapa debe entenderse en segundos sin saber hidrología.
- **Código simple y verificado:** mantené los cambios chicos y directos, sin abstracciones innecesarias, y verificá que pasen:
  - Backend: `cd backend && .venv/bin/pytest -v`
  - Frontend: `cd frontend && npm run lint && npm run build`
