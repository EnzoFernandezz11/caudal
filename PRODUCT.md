# Caudal Córdoba — Producto

## Qué es
Web mobile-first para consultar antes de salir al río en las sierras de Córdoba si conviene bajar al agua hoy, con lenguaje claro para gente común (familias, turistas y vecinos que no leen partes hidrológicos técnicos).

## Flujo en 2 etapas
1. **Paso 1 — Elegir río (`/`):** un río en foco por vez, con selector superior minimalista, ubicación opcional (`Cerca mío`) y buscador por río o balneario. Muestra una sola frase humana sobre el estado real del río (lluvia arriba en las sierras + clima en el balneario + avisos recientes) sin sobrecargar con métricas técnicas.
2. **Paso 2 — Mapa cercano + profundización progresiva (`/rio/[slug]`):** mapa enfocado en un corredor acotado (~10–14 km alrededor de la ubicación actual o del balneario principal, con `maxBounds` para no mostrar otras regiones), ficha simple del balneario elegido (`+ Avisar` en 2 toques sin login) y botón **`Datos técnicos`** colapsado por defecto para quien quiera ver lluvia horaria, sensor INA y perfil de desnivel.

## Regla de seguridad
Nunca afirma *"está seguro / todo OK"*. Siempre aclara en una línea sobria que los datos son orientativos, que una creciente serrana puede bajar sin lluvia local y que mandan guardavidas, Defensa Civil y cartelería.
