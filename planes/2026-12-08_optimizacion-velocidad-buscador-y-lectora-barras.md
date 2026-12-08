# Plan de Optimización de Velocidad: Lectora de Códigos de Barras y Buscadores (+4.500 Productos)

## Cuellos de Botella Detectados
1. **Sin `debounce` al escanear**: Un código de barras de 13 dígitos dispara 13 búsquedas y 13 renderizados masivos de DOM en ~30ms antes de que llegue el `Enter`.
2. **Normalización repetida por tecla**: `normalizeString()` se ejecutaba sobre 4.500 productos en cada tecla (~58.000 normalizaciones por escaneo).
3. **Sin límite de nodos DOM**: Escribir 2 letras renderizaba cientos de elementos `<a>` en los desplegables de Ventas e Ingreso Rápido.
4. **Búsqueda lineal `O(n)` por código**: El `Enter` recorría todo el array en vez de consultar un `Map` en `O(1)`.
5. **Bug en `ventas.js`**: Al presionar `Enter` con 1 solo resultado sin usar flechas, `items[selectedIndex]` fallaba porque `selectedIndex` era `-1`.

## Optimizaciones a Implementar
- **`barcodeMap` (`Map` O(1))** y **`_searchStr` pre-normalizado** al cargar productos en `ventas.js`, `recepcion.js` y `productos.js`.
- **`debounce` inteligente** (90ms en Ventas/Recepción, 150ms en Productos) que se cancela al llegar `Enter`, logrando que el escaneo con lectora salte directo al `barcodeMap.get()` en **< 1 ms** sin dibujar ningún dropdown intermedio.
- **Tope de 30 resultados + `DocumentFragment`** en los dropdowns de Ventas e Ingreso Rápido.
- **Fix de `items[0]`** al presionar `Enter` con 1 resultado en Ventas.
