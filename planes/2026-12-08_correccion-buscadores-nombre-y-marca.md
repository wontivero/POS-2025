# Plan de Corrección: Buscadores por Nombre + Marca (Normalización de Tildes y Búsqueda Multi-Palabra)

## Diagnóstico
1. **Desfase de tildes / acentos tras normalizar Marcas y Rubros**: `p.marca` y `p.rubro` se guardan sin tildes (`normalizeString`), pero los buscadores de **Productos**, **Ventas**, **Ingreso Rápido** y **Compras** comparaban solo con `.toLowerCase()` sin quitar tildes ni al texto buscado ni a los campos del producto.
2. **Búsqueda en Compras (`secciones/compras.js`)**: Comparaba la frase completa contra un solo campo a la vez (`nombre.includes(q) || marca.includes(q)`), impidiendo combinar palabras de **nombre + marca** (ej. `"mouse logitech"`).
3. **Respaldo de nombre en Productos (`secciones/productos.js`)**: Usaba solo `p.nombre_lowercase` en lugar de `p.nombre || p.nombre_lowercase`.

## Solución
- Agregar un helper compartido `matchesProductSearch(producto, rawQuery)` en [utils.js](file:///d:/Curso/POS%202025/utils.js) que normaliza con `normalizeString()` (minúsculas + sin tildes) y valida búsqueda multi-palabra combinada sobre `nombre`, `marca`, `codigo`, `codigoBarras`, `color`, `rubro` y `variantes`.
- Aplicarlo en [secciones/productos.js](file:///d:/Curso/POS%202025/secciones/productos.js), [secciones/ventas.js](file:///d:/Curso/POS%202025/secciones/ventas.js), [secciones/recepcion.js](file:///d:/Curso/POS%202025/secciones/recepcion.js) y [secciones/compras.js](file:///d:/Curso/POS%202025/secciones/compras.js), normalizando además los filtros dropdown de Marca y Rubro en Compras.
