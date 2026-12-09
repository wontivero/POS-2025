# Plan: Imágenes y Visualización Rápida en Tarjetas de "Venta Diaria" (Ventas 2)

## Objetivo
Hacer que las tarjetas de **Artículos de Venta Diaria** en **Ventas 2** sean mucho más rápidas de reconocer visualmente al atender al público, combinando lo mejor de dos mundos:
1. **Automático para productos con foto / Tiendanube**: Si el producto ya tiene imagen cargada (foto principal de Tiendanube en `imagenes[0]` o foto de variante en `variantes[].imagenUrl`), se muestra automáticamente sin hacer nada extra.
2. **Carga rápida en 1 clic desde Ventas 2**: Para artículos de venta diaria que **no** están en Tiendanube (ej. *Fotocopias*, *Impresiones*, *Anillados*, *Artículos de librería*, *Bolsas*) o que todavía no tienen foto, poder asignarles una foto o un ícono visual directamente desde la misma tarjeta en **Ventas 2** en 3 segundos.

---

## Arquitectura Recomendada (Sin afectar Tiendanube)

### 1. Prioridad de imagen en cada tarjeta
Cada tarjeta de **Venta Diaria** resolverá su miniatura siguiendo esta prioridad:
1. **`imagenPos`** *(nuevo campo opcional en Firestore)*: Foto personalizada exclusiva para el POS si el usuario la cargó desde Ventas 2.
2. **`variante.imagenUrl` / `imagenes[0]`**: Imagen principal ya existente del producto o de su variante (incluye automáticamente todas las fotos principales subidas a Tiendanube).
3. **`iconoPos`** *(nuevo campo opcional en Firestore)*: Ícono/emoji rápido elegido por el usuario (ej. `🖨️`, `📄`, `📎`, `🛍️`, `🔌`, `🖱️`, `🔋`, `🎧`) para servicios o artículos genéricos sin foto real.
4. **Placeholder limpio automático**: Si no tiene nada de lo anterior, muestra un bloque suave con las iniciales del producto y color sutil según el rubro.

> [!TIP]
> **¿Por qué guardar la foto rápida en `imagenPos` / `iconoPos` y no pisar `imagenes[]`?**
> Porque si un producto está sincronizado con Tiendanube, guardar `imagenPos` **no sobrescribe ni altera las fotos oficiales de la tienda online**, y si el producto no está en Tiendanube, tampoco dispara sincronizaciones innecesarias. Además, los productos de Tiendanube que ya tienen foto la muestran automáticamente en el paso 2 sin duplicar archivos.

---

## Cambios Propuestos

### 1. Diseño visual de las tarjetas ([secciones/ventas2.js](file:///d:/Curso/POS%202025/secciones/ventas2.js) y [style.css](file:///d:/Curso/POS%202025/style.css))
- Rediseñar `.v2-quick-card` al estilo POS moderno (tipo Square / Mercado Pago Point):
  - **Zona superior visual (`84px` de alto)** con fondo neutro suave (`#f8fafc`), bordes redondeados e imagen con `object-fit: contain` y `loading="lazy"` (evita que fotos de productos con fondo blanco queden recortadas).
  - **Badge de stock** flotante discreto en la esquina superior izquierda de la foto (`12 u.` o `Sin stock`).
  - **Botón rápido de cámara (`📷`)** en la esquina superior derecha de la tarjeta (aparece suavemente al pasar el mouse; en productos sin foto queda sutilmente visible para invitar a cargarle una). Al hacer clic **no suma el producto al ticket** (`stopPropagation`), sino que abre el mini-modal de imagen rápida.
  - **Zona inferior compacta**: Nombre del producto (+ ícono de nube TN si corresponde), marca/código y precio grande en azul.
- Ampliar ligeramente el alto visible del contenedor `#v2-quick-access-products` (`max-height: 540px`) para que sigan viéndose varias filas cómodamente.

### 2. Mini-Modal "Imagen Rápida de Venta Diaria" ([secciones/ventas2.html](file:///d:/Curso/POS%202025/secciones/ventas2.html) y [secciones/ventas2.js](file:///d:/Curso/POS%202025/secciones/ventas2.js))
Al tocar el botón `📷` de cualquier tarjeta de Venta Diaria se abre un modal liviano (`#v2ModalImagenRapida`) con 3 formas ultra-rápidas de asignar visual al producto:
1. **Subir foto desde la PC** (o arrastrar/pegar):
   - Se redimensiona y comprime automáticamente en el navegador con `<canvas>` a **máximo `320×320 px` en formato WebP/JPEG** (~15–30 KB por foto) para que las tarjetas carguen instantáneamente.
   - Se sube a Firebase Storage en `productos_pos/{productId}_{timestamp}.webp` y se guarda la URL en `productos/{id}.imagenPos`.
2. **Pegar link de imagen (`https://...`)**:
   - Vista previa inmediata y guardado directo en `imagenPos`.
3. **Elegir un ícono rápido (1 clic)**:
   - Paleta curada de íconos pensados para el rubro (ej. `🖨️`, `📄`, `📚`, `📎`, `✏️`, `🛍️`, `🔌`, `🖱️`, `⌨️`, `🎧`, `🔋`, `💾`, `📱`, `🔧`, `🏷️`, `📦`), ideal para servicios como *Fotocopias*, *Impresiones*, *Anillados* o *Service* sin tener que buscar fotos.
- Botón **"Quitar imagen personalizada"** para volver a la foto principal de Tiendanube (si tiene) o al placeholder.

### 3. Sincronización en tiempo real en memoria ([secciones/ventas2.js](file:///d:/Curso/POS%202025/secciones/ventas2.js))
- En `aplanarProductos(lista)`: propagar `imagenPos` e `iconoPos` junto con `imagenUrl` (dando prioridad a `imagenPos` → `v.imagenUrl` → `p.imagenes[0]` → `p.imagenUrl`).
- Al guardar desde el mini-modal: actualizar el documento en Firestore con `updateDocument('productos', docId, { imagenPos, iconoPos })`, actualizar el objeto en memoria y re-renderizar al instante las tarjetas sin recargar la página.

---

## Plan de Verificación
1. Verificar sintaxis con `node --check secciones/ventas2.js`.
2. Probar en **Ventas 2**:
   - Producto destacado **con Tiendanube / foto previa**: debe mostrar automáticamente su foto principal en la tarjeta.
   - Producto destacado **sin foto** (ej. servicio o librería): clic en `📷` → subir foto desde PC → verificar que se comprime, se guarda y aparece al instante en la tarjeta y tras recargar (`Ctrl + F5`).
   - Probar elegir un **ícono rápido** (ej. `🖨️`) y verificar que se guarda y se ve limpio en la tarjeta.
   - Confirmar que hacer clic en `📷` o en la nube de TN **no** agrega el producto al ticket, mientras que hacer clic en el resto de la tarjeta sí lo suma inmediatamente.
