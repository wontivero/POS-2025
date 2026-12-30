# Plan: Botones Rápidos de IVA (`+21%` / `+10.5%`) en el Campo Costo

## Objetivo
Permitir que al cargar o actualizar el costo de un producto (cuando la factura del proveedor viene con precios netos sin IVA), el usuario pueda sumar **21%** o **10,5%** con **1 solo clic**, viendo claramente que el IVA ya fue aplicado y recalculando automáticamente el Precio de Venta.

---

## Diseño UX Profesional (Reversible y Anti-Errores)

El riesgo clásico de un botón simple "+21%" es hacer clic dos veces por distracción (aplicando IVA sobre IVA) o equivocarse de alícuota y tener que recalcular a mano.

### Solución: **Interruptores (Toggles) Reversibles `+21%` y `+10.5%` junto al Costo**
Justo debajo del campo **Costo**, se agrega una barra compacta con dos pills discretos:
- `[ +21% ]` y `[ +10.5% ]`

**Comportamiento inteligente:**
1. **Aplicación en 1 clic**: Ingresás el costo neto (ej. `1000`) y tocás **`+21%`**:
   - Guarda en memoria el costo neto base (`1000`).
   - Reemplaza el valor del input **Costo** por **`1210.00`** y dispara el recálculo automático del **Precio de Venta** según la ganancia %.
   - El botón cambia a **verde sólido con tilde (`✓ +21%`)** y muestra un subtítulo sutil debajo: `Base $1.000 + 21% IVA`.
2. **Cambio instantáneo de alícuota sin acumular**: Si marcaste `+21%` por error pero el producto lleva `10,5%` (ej. informática), al tocar **`+10.5%`** calcula sobre la base original (`1000 → 1105.00`) en lugar de sumar sobre `1210`.
3. **Reversible (Deshacer en 1 clic)**: Si volvés a tocar el botón que está activo (`✓ +21%`), quita el IVA y restaura el costo neto exacto (`1000`). **Imposible aplicar IVA dos veces por accidente.**
4. **Edición manual inteligente**: Si escribís un nuevo costo a mano en el input, el indicador de IVA se apaga automáticamente y queda listo para el nuevo valor.
5. **Reseteo automático**: Al limpiar el formulario, cerrar el modal o seleccionar otro producto, los botones se reinician automáticamente.
6. **0 lecturas y 0 escrituras extra en Firebase**: El campo `costo` se guarda como siempre con el valor final ya calculado.

---

## Dónde se Implementará (Reutilizando 1 solo Helper en `utils.js`)

Se creará una función reutilizable `initCostoIvaControls(costoInputEl, containerEl)` en [utils.js](file:///d:/Curso/POS%202025/utils.js) + estilos compactos `.iva-pill-btn` en [style.css](file:///d:/Curso/POS%202025/style.css), y se conectará en los **3 lugares donde se carga o actualiza costo**:

1. **Modal de Nuevo / Editar Producto** ([index.html](file:///d:/Curso/POS%202025/index.html#L491-L497) y [secciones/productos.js](file:///d:/Curso/POS%202025/secciones/productos.js)):
   - Debajo de `#producto-costo`.
   - Se resetea al abrir el modal para un producto nuevo o al editar uno existente.
2. **Sección "Agregar Productos" (Carga Masiva)** ([secciones/carga-productos.html](file:///d:/Curso/POS%202025/secciones/carga-productos.html#L90-L97) y [secciones/carga-productos.js](file:///d:/Curso/POS%202025/secciones/carga-productos.js)):
   - Debajo de `#prod-costo`.
   - Se resetea al limpiar el formulario o al cargar un producto para editar desde la grilla.
3. **Sección "Ingreso Rápido"** ([secciones/recepcion.html](file:///d:/Curso/POS%202025/secciones/recepcion.html#L79-L86) y [secciones/recepcion.js](file:///d:/Curso/POS%202025/secciones/recepcion.js)):
   - Debajo de `#recepcionCosto`.
   - Se resetea automáticamente al escanear/cargar un producto distinto (`cargarProductoEnTarjeta`).

---

## Plan de Verificación
1. Ejecutar `node --check` en `utils.js`, `secciones/productos.js`, `secciones/carga-productos.js` y `secciones/recepcion.js`.
2. Probar en las 3 pantallas:
   - Ingresar `1000` en Costo → clic en `+21%` → verificar que Costo pasa a `1210.00`, Venta se recalcula sola, y el botón queda marcado en verde `✓ +21%` con `Base $1.000 + 21%`.
   - Clic en `+10.5%` → verificar que pasa a `1105.00` (sin acumular).
   - Clic nuevamente en `✓ +10.5%` → verificar que vuelve exactamente a `1000`.
   - Escribir otro valor a mano → verificar que se desmarca automáticamente.
