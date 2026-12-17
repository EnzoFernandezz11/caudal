# Caudal — Producto

## Qué es
Web mobile-first para consultar antes de salir al río en las sierras de Córdoba señales hidrológicas y avisos disponibles sobre crecidas, con lenguaje claro para gente común (familias, turistas y vecinos que no leen partes hidrológicos técnicos).

## Flujo en 2 etapas
1. **Paso 1 — Elegir río (`/`):** un río en foco por vez, con selector superior minimalista, ubicación opcional (`Cerca mío`) y buscador por río o balneario. Muestra una sola frase honesta sobre el estado real disponible (alertas oficiales SMN + lluvia modelada en cuenca alta + medidores INA + avisos recientes), aclarando siempre si el río no tiene sensor de altura.
2. **Paso 2 — Mapa cercano + profundización progresiva (`/rio/[slug]`):** mapa enfocado en un corredor acotado (~10–14 km alrededor de la ubicación actual o del balneario principal, con `maxBounds` para no mostrar otras regiones), ficha simple del balneario elegido (`+ Avisar` en 2 toques sin login, caducidad 2 h), respaldo offline en `localStorage` para mostrar mapa y cuidados fijos sin señal celular (forzando estado `sin_datos`), y botón **`Ver cómo está el río`** con lluvia, sensor INA, guía de señales naturales de creciente y perfil de desnivel.

## Regla de seguridad (*fail-closed*)
Nunca afirma *"está seguro / agua clara / tranquilo"*. El nivel `bajo` se muestra como **`Sin alertas`** y aclara explícitamente que no garantiza seguridad, que una creciente serrana puede bajar sin lluvia local ni aviso previo (por tormentas en cabecera o apertura de compuertas) y que mandan guardavidas en playa, Defensa Civil y cartelería.
