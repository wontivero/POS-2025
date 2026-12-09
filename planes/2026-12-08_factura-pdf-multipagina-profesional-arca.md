# Plan: Factura PDF Profesional Multipágina (Estándar ARCA / Grandes Empresas)

## Diagnóstico del Problema Detectado en la Prueba de Fuego
Al revisar el PDF de 21 artículos generado en la prueba, se detectaron **4 fallas concretas** en `generatePDF()` ([utils.js](file:///d:/Curso/POS%202025/utils.js#L404-L920)):

1. **Corte prematuro en Hoja 1**: La tabla cortaba en `y = 194mm` (apenas 15 ítems) dejando casi media hoja vacía innecesariamente.
2. **Hoja 2 "huérfana" sin estructura**: Al hacer `doc.addPage()`, el código saltaba directo a `rowY = 20` **sin repetir el encabezado oficial** (Emisor / Comprobante / Cliente), **sin repetir los títulos de columna** de la tabla y **sin pie ARCA en la Hoja 1**.
3. **Numeración fija `Pág. 1/1`**: Aunque el documento tenía 2 hojas, imprimía `Pág. 1/1` solo en la última hoja.
4. **Superposición de textos en columnas**:
   - Códigos largos de 11 dígitos (`12345678333`) chocaban con el inicio de `Producto / Servicio` (`Código` tenía solo `18mm`).
   - En el encabezado de la tabla, `% Bonif` chocaba con `Imp. Bonif.` (`12mm` y `13mm`).

---

## Cómo lo Resuelven las Grandes Empresas y el Estándar ARCA
En sistemas profesionales (ARCA oficial, SAP, Tango, Mercado Libre):
- **Aprovechamiento inteligente del espacio**: Hasta ~22–24 ítems entran limpios y cómodos en **1 sola hoja** (`Pág. 1/1`).
- **Cuando realmente supera 1 hoja (25, 40, 80+ ítems)**:
  - **Todas las hojas** repiten el **Encabezado Oficial completo** (`ORIGINAL` + Logo INFOTECH + `C / COD. 011` + Datos del Emisor + Datos del Comprobante + Datos del Receptor).
  - **Todas las hojas** repiten el **Encabezado gris de la tabla** (`Código | Producto / Servicio | Cantidad | ...`).
  - **Todas las hojas** llevan el **Pie Oficial ARCA** (QR + Logo ARCA + `Comprobante Autorizado` + CAE + Vto. CAE) y la numeración real dinámica **`Pág. 1/2`**, **`Pág. 2/2`**, etc.
  - En las **hojas intermedias** (antes de la última), la tabla aprovecha hasta el fondo (`y = 232mm`, metiendo ~30 ítems por hoja!) y muestra una barra limpia de **"Subtotal acumulado (Transporte) — Continúa en página siguiente →"**.
  - El **Recuadro de Totales + Detalle de Pago + Condiciones de Garantía** se dibuja prolijamente anclado al pie de la **última página** (y si la última página no tiene espacio suficiente para el recuadro de totales, abre automáticamente una nueva hoja con encabezado oficial completo para que nunca se encimen filas con totales).

---

## Cambios Propuestos en [utils.js](file:///d:/Curso/POS%202025/utils.js)

### 1. Reajuste de anchos de columnas (suma exacta = `190mm`, cero choques)
| Columna | Antes | Propuesto | Mejora |
|---|---|---|---|
| `Código` | `18 mm` | **`23 mm`** | Códigos de hasta 13 dígitos con respiro limpio (`fontSize: 7.4`) |
| `Producto / Servicio` | `69 mm` | **`66 mm`** | Descripción limpia con salto de línea controlado |
| `Cantidad` | `18 mm` | **`15 mm`** | Más proporcionado para cantidades |
| `U. Medida` | `18 mm` | **`15 mm`** | `unidades` entra holgado centrado |
| `Precio Unit.` | `22 mm` | **`21 mm`** | Montos hasta decenas de millones |
| `% Bonif` | `12 mm` | **`13 mm`** | Sin toque con columna vecina |
| `Imp. Bonif.` | `13 mm` | **`16 mm`** | Título `Imp. Bonif.` completo sin desbordar |
| `Subtotal` | `20 mm` | **`21 mm`** | Totales holgados alineados a la derecha |

### 2. Modularización interna en `generatePDF()`
Extraer 3 funciones internas limpias:
- `drawPageHeader()`: Dibuja Sección 1 (`ORIGINAL`), Sección 2 (Logo INFOTECH, recuadro `C COD. 011`, datos Emisor y Comprobante) y Sección 3 (Recuadro Cliente).
- `drawTableHeader()`: Dibuja el encabezado gris de 8 columnas en `tableY = 93.5`.
- `drawPageFooter(pageNum, totalPages)`: Dibuja el Pie Oficial ARCA (QR + Logo ARCA + Leyendas + CAE + Vto. CAE) y la numeración exacta **`Pág. ${pageNum}/${totalPages}`** (o pie no fiscal si es comprobante interno).

### 3. Motor de paginación profesional con dos pasadas
- **Filas compactas y legibles**: `fontSize: 7.8`, interlineado `3.7mm`, padding vertical `0.9mm` y **sombreado cebra ultra-suave (`#f8fafc`)** en filas pares + línea divisoria sutil, haciendo mucho más fácil leer facturas largas sin perder el renglón.
- **Límite dinámico de filas**:
  - Mientras queden ítems, la tabla fluye hasta `y = 232mm` (aprovechando casi toda la hoja!).
  - Si se alcanza `y = 232mm` y todavía quedan productos, imprime la barra **"Transporte (Subtotal parcial): $ ... — Continúa en pág. siguiente →"**, agrega página (`doc.addPage()`), y vuelve a dibujar `drawPageHeader()` + `drawTableHeader()`.
- **Anclaje seguro del Cuadro de Totales**:
  - Al terminar todos los productos: si `rowY <= 196mm`, dibuja el **Cuadro de Totales + Garantía** en la misma página (anclado en `totalsBoxY = 198mm`).
  - Si `rowY > 196mm` (los productos ocuparon casi toda la última hoja y no entra el cuadro de totales), imprime **"Transporte (Subtotal parcial) — Totales en pág. siguiente →"**, abre una última página con `drawPageHeader()` y dibuja el cuadro de totales limpio sin superposiciones.
- **Pasada final de pie de página**:
  - Obtiene `totalPages = doc.internal.getNumberOfPages()`.
  - Recorre `p = 1 .. totalPages`, llama `doc.setPage(p)` y estampa `drawPageFooter(p, totalPages)` en **todas las hojas** con **`Pág. 1/N`**, **`Pág. 2/N`**, etc.

---

## Plan de Verificación
1. Ejecutar `node --check utils.js` para validar sintaxis.
2. Probar generando PDFs con:
   - **Caso A (Factura normal de 3–10 ítems)**: 1 sola hoja impecable (`Pág. 1/1`), columnas sin choques.
   - **Caso B (Prueba de fuego de 21 ítems como el PDF enviado)**: Entra prolijamente en **1 sola hoja** (`Pág. 1/1`) con sombreado cebra y códigos sin chocar.
   - **Caso C (Factura extensa de 35+ ítems)**: Genera 2 hojas profesionales, **ambas** con encabezado completo, cabecera de tabla repetida, barra de *Transporte / Continúa en página siguiente* en la Hoja 1, totales y garantía en la Hoja 2, y pie ARCA + `Pág. 1/2` y `Pág. 2/2` en ambas hojas.
