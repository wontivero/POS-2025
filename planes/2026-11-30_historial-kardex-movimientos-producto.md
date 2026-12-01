# Plan de Implementación: Kardex / Historial Completo de Movimientos de Producto (Ingresos, Ventas, Devoluciones y Precios)

## Objetivo
Convertir el botón **"Ver Historial"** (`.btn-historial-producto`) en un **Kardex de Producto completo, visual y súper liviano en lecturas de Firestore**, mostrando en orden cronológico:
- **Ingresos de mercadería y stock inicial** (creación, ingreso rápido, edición de stock).
- **Ventas** (quién vendió, cuántas unidades, en qué fecha, Ticket # y cliente).
- **Devoluciones / Anulaciones de venta** (stock reingresado y Ticket # anulado).
- **Cambios de precio / costo / Tiendanube**.
- **4 Tarjetas KPI superiores** (Stock Actual, Total Ingresado, Total Vendido, Precios Actuales) + **filtros rápidos por tipo de movimiento**.

---

## Arquitectura Óptima de Bajo Consumo en Firestore
- **Patrón Kardex en `productos_logs`**: Cada venta, anulación/devolución, ingreso rápido, creación o cambio de stock registra un documento estructurado (`deltaStock`, `stockResultante`, `ticketId`, `clienteNombre`, `precioUnitario`) en `productos_logs`.
- **1 sola consulta bajo demanda**: Al abrir el historial de un producto, solo se consulta `productos_logs` con `where('productoId', '==', productoId)`. Si no se abre el historial, consume **0 lecturas**.
- **Respaldo opcional para ventas históricas anteriores a esta actualización**: Botón manual **`🔍 Cargar ventas anteriores (últimos 30 días / 90 días)`** dentro del modal que consulta `ventas` solo para ese rango si el usuario lo solicita explícitamente, deduplicando por `ticketId`.

---

## Archivos a Modificar
1. **[utils.js](file:///d:/Curso/POS%202025/utils.js)**: Extender `logProducto(..., extraData = {})` para soportar `deltaStock`, `stockResultante`, `ticketId`, `clienteNombre`, `precioUnitario`.
2. **[secciones/ventas.js](file:///d:/Curso/POS%202025/secciones/ventas.js)**: Registrar en `productos_logs` cada producto vendido dentro de la transacción de venta (`accion: 'venta'`, `deltaStock: -cantidad`, `stockResultante`).
3. **[secciones/reportes.js](file:///d:/Curso/POS%202025/secciones/reportes.js)**: Al anular una venta (`anularVenta`), registrar en `productos_logs` la devolución de stock (`accion: 'devolución'`, `deltaStock: +cantidad`, `stockResultante`).
4. **[secciones/recepcion.js](file:///d:/Curso/POS%202025/secciones/recepcion.js)**, **[secciones/carga-productos.js](file:///d:/Curso/POS%202025/secciones/carga-productos.js)** y **[secciones/productos.js](file:///d:/Curso/POS%202025/secciones/productos.js)**: Guardar `deltaStock` y `stockResultante` en ingresos, creaciones y ediciones de stock.
5. **[secciones/productos.js](file:///d:/Curso/POS%202025/secciones/productos.js)**: Rediseñar `showHistorialModal` (`modal-xl`) con las 4 tarjetas KPI, filtros rápidos por tipo, tabla Kardex (`Fecha`, `Usuario`, `Movimiento`, `Cant.`, `Stock Final`, `Detalle`) y botón opcional para cargar ventas anteriores (30/90 días).
