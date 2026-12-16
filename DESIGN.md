# Caudal Córdoba — Sistema Visual ("Dúo Escultórico")

Referencia aprobada: `propuesta_d` — estética editorial de guía de sierra cordobesa con contraste escultórico entre display condensado pesado y cursiva serif cálida sobre papel granito.

## Paleta (granito, arena, basalto y monte)
- **Canvas (`--bg-canvas`):** `#F6F2EA` (granito claro)
- **Superficie secundaria (`--bg-sand`):** `#ECE6DA` (arena)
- **Hoja elevada (`--bg-sheet`):** `#FAF7F1` (hueso cálido)
- **Borde fino (`--border-hairline`):** `#DED7C9`
- **Traza de río de fondo:** `#E3DCD0`
- **Tinta principal (`--ink`):** `#1F1C1A` (basalto)
- **Tinta secundaria (`--ink-muted`):** `#5C554E` (piedra, contraste >= 4.5:1 sobre `#F6F2EA` y `#FAF7F1`)

## Tokens semánticos de estado del río
- **Tranquilo (`bajo`):** `#255C42` (fondo suave `#E6F0EA`)
- **Precaución (`precaucion`):** `#9A5B0A` (fondo suave `#FBF2E1`, texto blanco o `#1F1C1A` garantizando >= 4.5:1)
- **Alerta crecida (`peligro`):** `#B33A22` (fondo suave `#FCECE8`)
- **Sin datos (`sin_datos`):** `#52504D` (fondo suave `#EAE7E1`)
- **GPS usuario:** `#1A73E8`
- **Botón `+ Avisar`:** acento contorno/tinta `#9A5B0A` / `#B33A22` o sólido basalto `#1F1C1A`

## Tipografía (`next/font/google`)
- **Display monumental (`--font-display`):** `Anton` (mayúsculas, título del río)
- **Voz editorial cursiva (`--font-editorial`):** `Instrument Serif` (`italic` 400 para la frase humana del estado del río)
- **UI y lectura (`--font-sans`):** `Albert Sans`
- **Mediciones técnicas (`--font-mono`):** `JetBrains Mono` (`tabular-nums`, reservada únicamente dentro de `Datos técnicos` y distancias)

## Reglas de composición
- Sin kickers/eyebrows encima de los títulos.
- Sin tarjetas anidadas, sin emojis, sin gradientes decorativos y sin bordes laterales de un solo lado.
- Selección de texto, caret, scrollbars y anillos `focus-visible` tematizados con `#255C42` / `#1F1C1A` / `#F6F2EA`.
