# Plan de Implementación: Sección "Ventas 2" — Punto de Venta Profesional (POS Moderno)

## Objetivo
Crear una nueva sección **`Ventas 2`** (`secciones/ventas2.html` + `secciones/ventas2.js`) accesible desde la barra de navegación junto a la `Ventas` original, conservando el 100% de las funciones y atajos actuales, separando **Débito (`F3`)** y **QR (`F6`)** en dos métodos de pago independientes, y sumando mejoras profesionales de mostrador.

## Mejoras Clave Incluidas
1. **Separación de Débito y QR**: Botones y campos independientes (`pagos.debito` y `pagos.qr`), con soporte completo en Reportes, PDF A4 y Ticket Térmico.
2. **Tickets en Espera / Múltiples Carritos (`F8`)**: Pausar la compra de un cliente mientras busca otro producto, atender al siguiente y retomar el ticket pausado en 1 clic.
3. **Calculadora de Vuelto Exprés (`F9`)**: Botones de billetes argentinos (`$1.000`, `$2.000`, `$5.000`, `$10.000`, `$20.000`, `Exacto`) con cálculo inmediato del vuelto.
4. **Modo "Consultor de Precios"**: Toggle junto al buscador para escanear con la lectora y ver precio contado/crédito y stock sin agregar al ticket.
5. **Acceso Rápido por Rubros**: Productos destacados filtrables por pills de rubro con tarjetas táctiles modernas.
6. **Descuento Rápido (`-5%`, `-10%` o monto fijo)** prorrateado en los ítems para cuadrar reportes y ARCA.
7. **Panel de "Últimas Ventas de Hoy"**: Reimprimir ticket, ver PDF o facturar en ARCA sin salir de Ventas 2.
8. **Motor Ultra-Rápido**: Índice Hash O(1) (`barcodeMap`) + `_searchStr` pre-normalizado + `debounce` cancelable con `Enter`.
