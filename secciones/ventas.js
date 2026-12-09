// secciones/ventas.js
import { haySesionActiva, getSesionActivaId, verificarEstadoCaja } from './caja.js';
import { getFirestore, collection, onSnapshot, query, orderBy, runTransaction, doc, updateDoc, serverTimestamp, getDoc, increment } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";
import { getCollection, saveDocument, formatCurrency, getTodayDate, updateDocument, deleteDocument, getFormattedDateTime, generatePDF, printThermalTicket, showAlertModal, showConfirmationModal, facturarEnArca, marcarVentaFacturada, showToast, consultarPadronArca, CONDICIONES_IVA_ARCA, normalizeString } from '../utils.js';
import { getProductos, getAppConfig, getClientes } from './dataManager.js'; // <-- Importamos getClientes
import { getActiveUserProfile } from '../userSession.js';

const db = getFirestore();

// --- Estado de la Sección de Ventas ---
let productos = [];
let productosPlanos = []; // Caché aplanado para buscar variantes rápidamente
let barcodeMapVentas = new Map(); // Índice O(1) para escaneo instantáneo con lectora de códigos de barras
let searchDebounceVentas = null;
const MAX_DROPDOWN_RESULTS_VENTAS = 30;
let clientes = [];
let ticket = [];
let totalVentaBase = 0;
let productoSearch, searchResults, ticketItems, totalVentaSpan, btnFinalizarVenta, camposPago, btnsPagoRapido;
let btnCrearProductoVentas, productoModalEl, productoModal;
let txtContado, txtCredito, txtRecargoCredito;
let montoContadoRapidoSpan, montoTransferenciaRapidoSpan, montoDebitoRapidoSpan, montoCreditoRapidoSpan;

// Elementos del cliente
let clienteSearch, clienteSearchResults, btnLimpiarClienteSearch, btnNuevoClienteRapido, btnEditarCliente, btnDeseleccionarCliente;
let clienteNombreDisplay, clienteSaldoBadge, clienteDetalleExtra, clienteAvatarCircle, clienteSeleccionadoCard;
let btnAgregarDeudaTicket;
let cobroDeudaModalEl, cobroDeudaModal, cobroDeudaClienteNombre, cobroDeudaSaldoActual, btnCobroDeudaTotal, btnCobroDeudaMitad, cobroDeudaMontoInput, btnConfirmarCobroDeudaTicket;
let clienteModal, clienteModalLabel, clienteId, clienteNombre, clienteCuit, clienteCondicionIva, btnVentasBuscarArca, ventasArcaStatusBox, clienteDomicilio, clienteEmail, clienteTelefono, clienteLimiteCreditoInput, btnGuardarCliente;
let ventasArcaMeta = null;
let clienteSeleccionado = null;
let clienteSelectedIndex = -1;
let selectedIndex = -1;

// Elementos de Métodos de Pago
let btnPagoRapidoACuenta, badgeACuentaEstado, montoACuentaRapidoSpan, txtACuenta, txtACuentaHelp;

// Elementos del modal, spinner y botones de ticket
let confirmacionVentaModal, btnGenerarTicketModal, btnImprimirTicketModal, loadingOverlay;
let ventaData;
let genericPriceModalEl, genericPriceModal, genericProductName, genericPriceInput, btnConfirmGenericPrice;
let genericProductToAdd = null; // Nuevo estado para el producto genérico

let ventaExitosaTimer = null;
let lastEnterPressTime = 0;
// --- Funciones de la Sección de Ventas ---

// Manejadores nombrados para evitar duplicación de eventos de modales
function handleConfirmacionVentaHidden() {
    if (ventaExitosaTimer) {
        clearInterval(ventaExitosaTimer);
        ventaExitosaTimer = null;
    }
    resetVentas();
}

function handleGenericPriceModalShown() {
    genericPriceInput.focus();
    genericPriceInput.select();
}

// AÑADE ESTA FUNCIÓN NUEVA EN ventas.js

function startVentaExitosaCountdown() {
    // Detenemos cualquier temporizador anterior por si acaso
    if (ventaExitosaTimer) clearInterval(ventaExitosaTimer);

    let countdown = 10;
    const countdownElement = document.getElementById('venta-exitosa-countdown');
    const okButton = document.getElementById('btnConfirmacionVentaOK');

    // Nos aseguramos de que el contador esté visible y en 10
    if (countdownElement) {
        countdownElement.textContent = countdown;
        countdownElement.style.display = 'inline-block';
    }

    ventaExitosaTimer = setInterval(() => {
        countdown--;
        if (countdownElement) {
            countdownElement.textContent = countdown;
        }

        // Si el contador llega a 0
        if (countdown <= 0) {
            clearInterval(ventaExitosaTimer); // Detenemos el temporizador
            if (okButton) {
                okButton.click(); // Simulamos un clic en el botón OK
            }
        }
    }, 1000); // 1000ms = 1 segundo AUTO CIERRE DE LA VENTANA  VENTA EXITOSA
}

/**
 * Desarma los productos con variantes para que el buscador de caja los trate como ítems individuales.
 */
function aplanarProductos(lista) {
    let planos = [];
    barcodeMapVentas = new Map();

    const indexar = (item) => {
        item._searchStr = normalizeString([
            item.nombre || '',
            item.codigo || '',
            item.marca || '',
            item.color || '',
            item.rubro || ''
        ].join(' '));
        const cod = String(item.codigo || '').trim().toLowerCase();
        if (cod && cod !== 'varios') {
            barcodeMapVentas.set(cod, item);
        }
        planos.push(item);
    };

    lista.forEach(p => {
        if (p.tieneVariantes && p.variantes && p.variantes.length > 0) {
            p.variantes.forEach(v => {
                indexar({
                    ...p,
                    id: `${p.id}_${v.codigo}`, // ID virtual único para el ticket
                    parentId: p.id,
                    isVariant: true,
                    varianteCodigo: v.codigo,
                    nombre: `${p.nombre} - ${v.nombre}`,
                    codigo: v.codigo,
                    costo: parseFloat(v.costo) || 0,
                    venta: parseFloat(v.venta) || 0,
                    stock: parseInt(v.stock) || 0
                });
            });
        } else {
            indexar({ ...p });
        }
    });
    return planos;
}

async function loadData() {
    // Obtenemos la lista de productos directamente del caché. ¡Sin lecturas a Firebase!
    productos = getProductos();
    productosPlanos = aplanarProductos(productos);

    // Renderizamos los productos de acceso rápido con la lista que ya tenemos.
    renderQuickAccessProducts();

    // Cargamos clientes desde el caché local.
    loadClientes();
    renderTicket();
}



async function loadClientes() {
    clientes = getClientes();

    // Comprobamos si "Consumidor Final" existe
    const consumidorFinalExiste = clientes.some(c => c.nombre === 'Consumidor Final');

    if (!consumidorFinalExiste) {
        // Si no existe, lo creamos
        const nuevoCliente = { nombre: 'Consumidor Final', cuit: '99-99999999-9' };
        await saveDocument('clientes', nuevoCliente);
        // Volvemos a cargar la lista para incluir el recién creado
        clientes = getClientes(); // Firebase Snapshot actualizará pronto, lo llamamos de nuevo localmente
    }

    renderClientesList();
    setDefaultCliente();
}

function renderClientesList() {
    // Mantenido para compatibilidad
}

function setDefaultCliente() {
    const defaultClient = clientes.find(c => c.nombre === 'Consumidor Final') || { nombre: 'Consumidor Final', cuit: '99-99999999-9' };
    seleccionarCliente(defaultClient);
}

function checkStockIssuesGlobally() {
    const hasStockIssues = ticket.some(item => {
        const p = productosPlanos.find(x => x.id === item.id);
        return p && p.publicarEnWeb && item.cantidad > p.stock;
    });

    const metodosPagoCard = document.querySelector('.btn-pago-rapido')?.closest('.card');

    if (hasStockIssues) {
        btnsPagoRapido.forEach(btn => btn.disabled = true);
        camposPago.forEach(input => input.disabled = true);
        document.getElementById('txtRecargoCredito').disabled = true;

        if (metodosPagoCard && !document.getElementById('stock-issue-banner')) {
            const banner = document.createElement('div');
            banner.id = 'stock-issue-banner';
            banner.className = 'alert alert-danger m-3 fw-bold shadow-sm animate-bump';
            banner.innerHTML = '<i class="fas fa-lock me-2"></i>Caja Bloqueada: Hay productos sin stock suficiente.';
            metodosPagoCard.querySelector('.card-body').prepend(banner);
        }
    } else {
        btnsPagoRapido.forEach(btn => btn.disabled = false);
        camposPago.forEach(input => input.disabled = false);
        document.getElementById('txtRecargoCredito').disabled = false;

        const banner = document.getElementById('stock-issue-banner');
        if (banner) banner.remove();
    }

    checkFinalizarVenta();
}


function renderTicket() {
    ticketItems.innerHTML = '';
    totalVentaBase = ticket.reduce((sum, item) => sum + item.total, 0);
    updateTotalDisplay();
    updateQuickPayButtons();
    if (ticket.length === 0) {
        camposPago.forEach(input => input.value = '0');
        txtRecargoCredito.value = '10';
    } else {
        updateContadoValue();
    }
    ticket.forEach((item, index) => {
        const productoOriginal = productosPlanos.find(p => p.id === item.id);
        const isExceeded = productoOriginal && productoOriginal.publicarEnWeb && item.cantidad > productoOriginal.stock;

        const itemDiv = document.createElement('div');
        itemDiv.className = `list-group-item d-flex justify-content-between align-items-center p-2 ticket-item ${isExceeded ? 'bg-danger bg-opacity-10 border-danger' : ''}`;

        // --- Lógica para el efecto visual ---
        if (item.justAdded || item.justChanged) {
            itemDiv.classList.add('animate-highlight');
            // Limpiamos las marcas para que no se repita la animación
            delete item.justAdded;
            delete item.justChanged;
        }
        // --- Fin de la lógica para el efecto visual ---

        const genericIndicator = item.isDeuda
            ? '<span class="badge bg-warning text-dark ms-2"><i class="fas fa-file-invoice-dollar me-1"></i>Cta. Cte.</span>'
            : (item.isGeneric ? '<i class="fas fa-pencil-alt fa-xs text-info ms-2" title="Precio manual"></i>' : '');
        const marcaTexto = item.marca ? `<span class="text-muted fw-normal"> - ${item.marca}</span>` : '';

        // --- INICIO: Lógica para el ícono de edición de precio ---
        // No mostramos el lápiz para productos genéricos ni para cobro de deuda de cuenta corriente.
        // Usamos un botón sin bordes con data-bs-toggle nativo para evitar bugs de JS y saltos de pantalla
        const editPriceIcon = (!item.isGeneric && !item.isDeuda) ? `
            <button type="button" class="btn btn-link p-0 ms-2 text-primary edit-price-btn" 
               data-bs-toggle="modal" 
               data-bs-target="#editPriceModal"
               data-product-id="${item.id}"
               title="Editar precio">
                <i class="fas fa-pen-to-square"></i>
            </button>` : '';

        const stockWarningHtml = isExceeded ? `<small class="text-danger fw-bold d-block stock-warning-text mt-1"><i class="fas fa-exclamation-triangle"></i> Límite excedido (Stock TN: ${productoOriginal.stock})</small>` : '';
        // --- FIN: Lógica para el ícono de edición de precio ---

        const isControlsDisabled = item.isGeneric || item.isDeuda;

        itemDiv.innerHTML = `
            <div>
                <h6 class="mb-1 ticket-item-nombre">${item.nombre}${marcaTexto}${genericIndicator}</h6>
                <small class="text-muted" id="desc-${index}">${item.cantidad} x ${formatCurrency(item.precio)}</small>${editPriceIcon}
                ${stockWarningHtml}
            </div>
            <div class="d-flex align-items-center">
                <div class="input-group me-2" style="width: 140px;">
                    <button class="btn btn-outline-secondary btn-sm change-quantity" type="button" data-action="decrement" data-index="${index}" ${isControlsDisabled ? 'disabled' : ''}><i class="fas fa-minus"></i></button>
                    <input type="number" class="form-control text-center quantity-input" value="${item.cantidad}" data-index="${index}" min="1" ${isControlsDisabled ? 'disabled' : ''}>
                    <button class="btn btn-outline-secondary btn-sm change-quantity" type="button" data-action="increment" data-index="${index}" ${isControlsDisabled ? 'disabled' : ''}><i class="fas fa-plus"></i></button>
                </div>
                <div class="fw-bold text-end" style="width: 100px;" id="subtotal-${index}">${formatCurrency(item.total)}</div>
                <button class="btn btn-sm btn-link text-danger remove-item ms-2" data-index="${index}"><i class="fas fa-trash-alt"></i></button>
            </div>
        `;
        ticketItems.appendChild(itemDiv);
    });
    checkStockIssuesGlobally();
}

// =========================================================================
// INICIO: LÓGICA PARA EDITAR PRECIO DE PRODUCTO EN TICKET
// =========================================================================

let currentEditingProductId = null;

function initEditPriceModalListeners() {
    const editPriceModalEl = document.getElementById('editPriceModal');
    if (!editPriceModalEl) return; // Si el modal no existe, no hacemos nada

    // Prevenir duplicación de eventos e instancias al cambiar de sección
    if (editPriceModalEl.dataset.initialized) return;
    editPriceModalEl.dataset.initialized = 'true';

    const editPriceProductName = document.getElementById('editPriceProductName');
    const editPriceInput = document.getElementById('editPriceInput');
    const btnConfirmEditPrice = document.getElementById('btnConfirmEditPrice');
    const btnFullEditProduct = document.getElementById('btnFullEditProduct');

    // Restauramos el listener nativo de Bootstrap para cuando se abre el modal
    editPriceModalEl.addEventListener('show.bs.modal', (event) => {
        const button = event.relatedTarget;
        if (!button) return; // Si no hay botón, fue abierto por JS de otra forma
        currentEditingProductId = button.getAttribute('data-product-id');
        const productoEnTicket = ticket.find(p => p.id === currentEditingProductId);
        if (!productoEnTicket) return;

        editPriceProductName.textContent = productoEnTicket.nombre;
        editPriceInput.value = productoEnTicket.precio.toFixed(2);
    });

    editPriceModalEl.addEventListener('shown.bs.modal', () => {
        document.getElementById('editPriceInput').focus();
        document.getElementById('editPriceInput').select();
    });

    // --- NUEVO: Listener para confirmar con Enter ---
    editPriceInput.addEventListener('keyup', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault(); // Previene cualquier comportamiento por defecto del Enter
            btnConfirmEditPrice.click(); // Simula un clic en el botón de confirmar
        }
    });

    // Limpieza forzada ultra-agresiva al cerrar
    editPriceModalEl.addEventListener('hidden.bs.modal', () => {
        setTimeout(() => {
            if (!document.querySelector('.modal.show')) {
                document.querySelectorAll('.modal-backdrop').forEach(b => b.remove());
                document.body.classList.remove('modal-open');
                document.body.style.overflow = '';
                document.body.style.paddingRight = '';
            }
        }, 100);
    });

    // --- NUEVO: Listener para el botón de Edición Completa ---
    btnFullEditProduct.addEventListener('click', async () => {
        const productoEnTicket = ticket.find(p => p.id === currentEditingProductId);
        if (!productoEnTicket) return;

        // Buscamos el producto completo en la lista de productos (no la aplanada)
        const productosOriginales = getProductos();
        const realDocId = productoEnTicket.parentId || currentEditingProductId;
        const productoOriginal = productosOriginales.find(p => p.id === realDocId);

        if (productoOriginal) {
            const modalInstance = bootstrap.Modal.getInstance(editPriceModalEl);
            if (modalInstance) modalInstance.hide();

            // Esperamos un poco para que el modal se cierre bien
            await new Promise(resolve => setTimeout(resolve, 200));

            // Reutilizamos la función del módulo de productos para abrir el modal
            const productosModule = await import('./productos.js');
            productosModule.abrirProductoModal('editar', productoOriginal);
        }
    });

    btnConfirmEditPrice.addEventListener('click', async () => {
        const newPriceForTicket = parseFloat(editPriceInput.value);
        if (isNaN(newPriceForTicket) || newPriceForTicket < 0) {
            showToast('Por favor, ingresa un precio válido para esta venta.', 'fa-exclamation-triangle', '#f6c23e');
            return;
        }

        const productIndex = ticket.findIndex(p => p.id === currentEditingProductId);
        if (productIndex > -1) {
            ticket[productIndex].precio = newPriceForTicket;
            ticket[productIndex].total = newPriceForTicket * ticket[productIndex].cantidad;
            ticket[productIndex].precioManual = true; // <-- MARCAMOS EL PRECIO COMO MANUAL
            ticket[productIndex].justChanged = true;
        }

        renderTicket();
        const modalInstance = bootstrap.Modal.getInstance(editPriceModalEl);
        if (modalInstance) modalInstance.hide();
    });
}

// AÑADE ESTA NUEVA FUNCIÓN EN ventas.js

function handleQuantityLiveUpdate(e) {
    const index = parseInt(e.target.dataset.index);
    const item = ticket[index];
    if (!item) return;

    let newQuantity = parseInt(e.target.value) || 0;

    item.cantidad = newQuantity;
    item.total = item.precio * newQuantity;

    const productoOriginal = productosPlanos.find(p => p.id === item.id);
    const isExceeded = productoOriginal && productoOriginal.publicarEnWeb && newQuantity > productoOriginal.stock;

    const itemDiv = e.target.closest('.ticket-item');
    if (itemDiv) {
        if (isExceeded) {
            itemDiv.classList.add('bg-danger', 'bg-opacity-10', 'border-danger');
            let warning = itemDiv.querySelector('.stock-warning-text');
            if (!warning) {
                const descContainer = itemDiv.querySelector('div:first-child');
                warning = document.createElement('small');
                warning.className = 'text-danger fw-bold d-block stock-warning-text mt-1';
                warning.innerHTML = `<i class="fas fa-exclamation-triangle"></i> Límite excedido (Stock TN: ${productoOriginal.stock})`;
                descContainer.appendChild(warning);
            } else {
                warning.innerHTML = `<i class="fas fa-exclamation-triangle"></i> Límite excedido (Stock TN: ${productoOriginal.stock})`;
            }
        } else {
            itemDiv.classList.remove('bg-danger', 'bg-opacity-10', 'border-danger');
            const warning = itemDiv.querySelector('.stock-warning-text');
            if (warning) warning.remove();
        }
    }

    const descElement = document.getElementById(`desc-${index}`);
    const subtotalElement = document.getElementById(`subtotal-${index}`);

    if (descElement) {
        descElement.textContent = `${newQuantity} x ${formatCurrency(item.precio)}`;
    }
    if (subtotalElement) {
        subtotalElement.textContent = formatCurrency(item.total);
    }

    totalVentaBase = ticket.reduce((sum, currentItem) => sum + currentItem.total, 0);
    updateTotalDisplay();
    updateQuickPayButtons();
    checkStockIssuesGlobally();
}
// AÑADE ESTA NUEVA FUNCIÓN COMPLETA EN ventas.js

async function handleQuantityManualChange(e) {
    const index = parseInt(e.target.dataset.index);
    const newQuantity = parseInt(e.target.value);
    const item = ticket[index];

    if (!item) return;

    // Si la cantidad no es un número válido o es menor a 1, eliminamos el producto
    if (isNaN(newQuantity) || newQuantity < 1) {
        const removedItem = ticket.splice(index, 1)[0];
        if (removedItem) {
            showToast(`Eliminado: <strong>${removedItem.nombre}</strong>`, 'fa-trash-alt', '#dc3545');
        }
    }

    // Si todo es correcto, actualizamos la cantidad y el total
    else {
        item.cantidad = newQuantity;
        item.total = item.cantidad * item.precio;
        item.justChanged = true;
    }

    renderTicket(); // Volvemos a renderizar el ticket para reflejar todos los cambios
}

function updateTotalDisplay() {
    const montoCredito = parseFloat(txtCredito.value) || 0;
    const recargo = (parseFloat(txtRecargoCredito.value) || 0) / 100;
    const montoRecargo = Math.round(montoCredito * recargo);
    const totalConRecargo = totalVentaBase + montoRecargo;
    totalVentaSpan.textContent = formatCurrency(totalConRecargo);

    // --- NUEVO: Animación de "Latido" en el Total ---
    totalVentaSpan.classList.remove('animate-bump');
    void totalVentaSpan.offsetWidth; // Este truco fuerza al navegador a reiniciar la animación CSS
    totalVentaSpan.classList.add('animate-bump');
}

function updateQuickPayButtons() {
    const recargo = (parseFloat(txtRecargoCredito.value) || 0) / 100;
    const montoConRecargo = Math.round(totalVentaBase * (1 + recargo));

    montoContadoRapidoSpan.textContent = formatCurrency(totalVentaBase);
    montoTransferenciaRapidoSpan.textContent = formatCurrency(totalVentaBase);
    montoDebitoRapidoSpan.textContent = formatCurrency(totalVentaBase);
    montoCreditoRapidoSpan.textContent = formatCurrency(montoConRecargo);
    if (montoACuentaRapidoSpan) {
        montoACuentaRapidoSpan.textContent = formatCurrency(totalVentaBase);
    }
}

function updateContadoValue() {
    const montoCredito = parseFloat(txtCredito.value) || 0;
    const montoACuenta = parseFloat(document.getElementById('txtACuenta')?.value) || 0;
    const otrosPagos = (parseFloat(document.getElementById('txtTransferencia')?.value) || 0) +
        (parseFloat(document.getElementById('txtDebito')?.value) || 0) +
        montoCredito +
        montoACuenta;

    const restante = totalVentaBase - otrosPagos;
    txtContado.value = Math.max(0, restante);
}

function checkFinalizarVenta() {
    const hasStockIssues = ticket.some(item => {
        const p = productosPlanos.find(x => x.id === item.id);
        return p && p.publicarEnWeb && item.cantidad > p.stock;
    });

    const montoContado = parseFloat(txtContado.value) || 0;
    const montoTransferencia = parseFloat(document.getElementById('txtTransferencia')?.value) || 0;
    const montoDebito = parseFloat(document.getElementById('txtDebito')?.value) || 0;
    const montoCredito = parseFloat(txtCredito.value) || 0;
    const montoACuenta = parseFloat(document.getElementById('txtACuenta')?.value) || 0;

    const recargo = (parseFloat(txtRecargoCredito.value) || 0) / 100;
    const montoCreditoConRecargo = Math.round(montoCredito * (1 + recargo));

    const totalPagado = montoContado + montoTransferencia + montoDebito + montoCreditoConRecargo + montoACuenta;
    const totalConRecargo = totalVentaBase + Math.round(montoCredito * recargo);

    // Validación de A Cuenta: solo permitido si hay un cliente que NO sea Consumidor Final
    const isClienteInvalidoParaFiado = montoACuenta > 0 && (!clienteSeleccionado || clienteSeleccionado.nombre === 'Consumidor Final');
    if (txtACuentaHelp) {
        txtACuentaHelp.style.display = isClienteInvalidoParaFiado ? 'inline-block' : 'none';
    }

    if (totalPagado >= totalConRecargo && totalConRecargo > 0 && !hasStockIssues && !isClienteInvalidoParaFiado) {
        btnFinalizarVenta.disabled = false;
    } else {
        btnFinalizarVenta.disabled = true;
    }
}


function handleSearch(e) {
    selectedIndex = -1;
    const rawValue = e.target.value.trim();

    if (searchDebounceVentas) clearTimeout(searchDebounceVentas);

    if (rawValue.length < 2) {
        searchResults.innerHTML = '';
        return;
    }

    // Debounce de 90ms: ignora los 12 eventos intermedios de la lectora de código de barras antes del Enter
    searchDebounceVentas = setTimeout(() => {
        renderSearchDropdownVentas(rawValue);
    }, 90);
}

function renderSearchDropdownVentas(rawValue) {
    const userInput = normalizeString(rawValue);
    searchResults.innerHTML = '';

    if (userInput.length < 2) return;

    const searchTerms = userInput.split(/\s+/).filter(term => term.length > 0);
    if (searchTerms.length === 0) return;

    const filteredProducts = [];
    let totalMatches = 0;

    for (let i = 0; i < productosPlanos.length; i++) {
        const p = productosPlanos[i];
        const s = p._searchStr || '';
        let match = true;
        for (let t = 0; t < searchTerms.length; t++) {
            if (!s.includes(searchTerms[t])) {
                match = false;
                break;
            }
        }
        if (match) {
            totalMatches++;
            if (filteredProducts.length < MAX_DROPDOWN_RESULTS_VENTAS) {
                filteredProducts.push(p);
            }
        }
    }

    if (filteredProducts.length > 0) {
        const fragment = document.createDocumentFragment();
        filteredProducts.forEach(producto => {
            const resultItem = document.createElement('a');
            resultItem.href = '#';
            resultItem.className = 'list-group-item list-group-item-action';

            let detalles = [];
            if (producto.marca) detalles.push(producto.marca.toUpperCase());
            if (producto.color) detalles.push(producto.color);
            const detallesTexto = detalles.join(' - ');

            let stockIndicator = '';
            if (producto.stock <= 0) {
                stockIndicator = ` <span class="badge bg-danger rounded-pill" title="Sin stock"><i class="fas fa-times-circle"></i></span>`;
            } else if (producto.stockMinimo > 0 && producto.stock <= producto.stockMinimo) {
                stockIndicator = ` <span class="badge bg-warning rounded-pill" title="Stock bajo"><i class="fas fa-exclamation-triangle"></i></span>`;
            }

            const cloudIcon = producto.publicarEnWeb ? '<i class="fas fa-cloud text-primary ms-1 me-1" title="Sincronizado con Tiendanube"></i>' : '';

            resultItem.innerHTML = `<span class="fw-bold">${producto.nombre}</span>${cloudIcon}(${producto.codigo || 'S/C'}) [${detallesTexto}] - <span class="fw-bold text-primary">${formatCurrency(producto.venta)}</span> - Stock: ${producto.stock || 0}${stockIndicator}`;
            resultItem.dataset.id = producto.id;
            fragment.appendChild(resultItem);
        });

        if (totalMatches > MAX_DROPDOWN_RESULTS_VENTAS) {
            const moreNotice = document.createElement('div');
            moreNotice.className = 'list-group-item text-center small text-muted bg-light py-1';
            moreNotice.textContent = `Mostrando ${MAX_DROPDOWN_RESULTS_VENTAS} de ${totalMatches} coincidencias — seguí escribiendo para afinar`;
            fragment.appendChild(moreNotice);
        }

        searchResults.appendChild(fragment);
    } else {
        searchResults.innerHTML = '<div class="list-group-item">No se encontraron productos.</div>';
    }
}

// REEMPLAZA ESTA FUNCIÓN ENTERA EN ventas.js
async function addProductToTicket(productId) {
    const producto = productosPlanos.find(p => p.id === productId);
    if (!producto) {
        console.error("Error: Producto no encontrado con el ID:", productId);
        return;
    }

    if (producto.isGeneric) {
        // Guardamos el producto que queremos agregar
        genericProductToAdd = producto;

        // Destruimos la instancia anterior y creamos una nueva limpia para evitar bugs de Bootstrap
        if (genericPriceModalEl) {
            const oldInstance = bootstrap.Modal.getInstance(genericPriceModalEl);
            if (oldInstance) oldInstance.dispose();
            genericPriceModal = new bootstrap.Modal(genericPriceModalEl);
        }

        // Preparamos y mostramos el modal
        genericProductName.textContent = producto.nombre;
        const visualBox = document.getElementById('genericProductVisual');
        const metaBox = document.getElementById('genericProductMeta');
        if (visualBox) {
            const imgSrc = producto.imagenPos || producto.imagenUrl || (producto.imagenes && producto.imagenes[0]) || '';
            if (imgSrc) {
                visualBox.innerHTML = `<img src="${imgSrc}" alt="" onerror="this.parentElement.innerHTML='<i class=\\'fas fa-box-open fa-2x text-primary opacity-50\\'></i>'">`;
            } else if (producto.iconoPos) {
                visualBox.innerHTML = `<span style="font-size: 2.8rem; line-height: 1;">${producto.iconoPos}</span>`;
            } else {
                visualBox.innerHTML = `<i class="fas fa-box-open fa-2x text-primary opacity-50"></i>`;
            }
        }
        if (metaBox) {
            const parts = [];
            if (producto.codigo) parts.push(`Cód: ${producto.codigo}`);
            if (producto.marca) parts.push(producto.marca);
            metaBox.textContent = parts.join(' · ');
            metaBox.style.display = parts.length ? 'block' : 'none';
        }
        genericPriceInput.value = '';

        // Pequeño timeout para asegurar que el DOM esté listo y no se cruce con otros eventos
        setTimeout(() => {
            genericPriceModal.show();
        }, 50);

    } else {
        // La lógica para productos normales sigue igual
        let productoEncontradoEnTicket = false;
        for (const item of ticket) {
            if (item.id === productId && !item.isGeneric) {
                // Simplemente incrementamos la cantidad, sin importar el stock.
                item.cantidad++;
                item.total = item.precio * item.cantidad;
                item.justChanged = true;
                showToast(`Actualizado: <strong>${item.cantidad}x ${item.nombre}</strong>`);

                productoEncontradoEnTicket = true;
                break;
            }
        }
        if (!productoEncontradoEnTicket) {
            ticket.push({
                id: producto.id,
                parentId: producto.parentId || null,
                isVariant: producto.isVariant || false,
                varianteCodigo: producto.varianteCodigo || null,
                codigo: producto.codigo || '',
                nombre: producto.nombre,
                marca: producto.marca || '',
                precio: producto.venta,
                costo: producto.costo,
                cantidad: 1,
                total: producto.venta,
                isGeneric: false,
                justAdded: true
            });
            showToast(`Agregado: <strong>${producto.nombre}</strong>`);
        }
        productoSearch.value = '';
        searchResults.innerHTML = '';
        renderTicket();
    }
}


function handleSearchResultClick(e) {
    e.preventDefault();
    const productId = e.target.closest('.list-group-item-action').dataset.id;
    if (productId) {
        addProductToTicket(productId);
    }
}

// AÑADE ESTA FUNCIÓN NUEVA EN ventas.js
async function handleConfirmGenericPrice() {
    if (!genericProductToAdd) return;

    const finalPrice = parseFloat(genericPriceInput.value);

    if (isNaN(finalPrice) || finalPrice < 0) {
        showToast('Por favor, ingrese un precio válido.', 'fa-exclamation-triangle', '#f6c23e');
        return;
    }

    ticket.push({
        id: genericProductToAdd.id,
        nombre: genericProductToAdd.nombre,
        precio: finalPrice,
        costo: 0,
        cantidad: 1,
        total: finalPrice,
        isGeneric: true,
        genericProfitMargin: genericProductToAdd.genericProfitMargin || 70,
        justAdded: true
    });

    showToast(`Agregado: <strong>${genericProductToAdd.nombre}</strong>`);

    const modalInstance = bootstrap.Modal.getInstance(document.getElementById('genericPriceModal'));
    if (modalInstance) modalInstance.hide();
    genericProductToAdd = null; // Limpiamos la variable temporal

    productoSearch.value = '';
    searchResults.innerHTML = '';
    renderTicket();
}

// REEMPLAZA LA FUNCIÓN handleSearchKeyUp ENTERA en ventas.js con esta:

// REEMPLAZA ESTA FUNCIÓN ENTERA EN ventas.js

function handleSearchKeyUp(e) {
    // Esta función ahora solo se ocupa de la navegación de la lista de resultados.
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;

    e.preventDefault();
    const items = searchResults.querySelectorAll('.list-group-item-action');
    if (items.length === 0) return;

    selectedIndex = (e.key === 'ArrowDown')
        ? (selectedIndex + 1) % items.length
        : (selectedIndex - 1 + items.length) % items.length;

    items.forEach((item, index) => item.classList.toggle('active', index === selectedIndex));
    if (selectedIndex > -1) items[selectedIndex].scrollIntoView({ block: 'nearest' });
}






function changeQuantity(e) {
    const index = parseInt(e.target.closest('.change-quantity').dataset.index);
    const action = e.target.closest('.change-quantity').dataset.action;
    const item = ticket[index];

    if (action === 'increment') {
        item.cantidad++;
    } else if (action === 'decrement') {
        item.cantidad--;
    }

    if (item.cantidad <= 0) {
        const removedItem = ticket.splice(index, 1)[0];
        if (removedItem) {
            showToast(`Eliminado: <strong>${removedItem.nombre}</strong>`, 'fa-trash-alt', '#dc3545');
        }
    } else {
        item.total = item.cantidad * item.precio;
        // item.justChanged = true;
    }

    renderTicket();
}

function handleTicketItemRemove(e) {
    const index = e.target.closest('.remove-item').dataset.index;
    const removedItem = ticket.splice(index, 1)[0];
    if (removedItem) {
        showToast(`Eliminado: <strong>${removedItem.nombre}</strong>`, 'fa-trash-alt', '#dc3545');
        if (removedItem.isDeuda) {
            actualizarUIClienteSeleccionado();
        }
    }
    renderTicket();
}

function handlePaymentChange() {
    updateTotalDisplay();
    updateContadoValue();
    checkFinalizarVenta();
    updateQuickPayButtons();
}

async function handleQuickPayment(e) {
    if (totalVentaBase <= 0) {
        showToast('No hay productos en el ticket para pagar.', 'fa-exclamation-triangle', '#f6c23e');
        return;
    }

    const hasStockIssues = ticket.some(item => {
        const p = productosPlanos.find(x => x.id === item.id);
        return p && p.publicarEnWeb && item.cantidad > p.stock;
    });
    if (hasStockIssues) {
        showToast('Caja bloqueada. Ajusta el stock para continuar.', 'fa-lock', '#dc3545');
        return;
    }

    const metodo = e.target.closest('.btn-pago-rapido').dataset.metodo;

    if (metodo === 'a_cuenta') {
        if (!clienteSeleccionado || clienteSeleccionado.nombre === 'Consumidor Final') {
            showToast('Para vender A Cuenta debes seleccionar o registrar un cliente.', 'fa-user-tag', '#ffc107');
            if (clienteSearch) {
                clienteSearch.focus();
                clienteSearch.select();
            }
            return;
        }
    }

    camposPago.forEach(input => input.value = '0');

    if (metodo === 'credito') {
        txtCredito.value = totalVentaBase;
        handlePaymentChange();
    } else if (metodo === 'a_cuenta') {
        const aCuentaInput = document.getElementById('txtACuenta');
        if (aCuentaInput) aCuentaInput.value = totalVentaBase;
    } else {
        document.getElementById(`txt${metodo.charAt(0).toUpperCase() + metodo.slice(1)}`).value = totalVentaBase;
    }

    await finalizarVenta();
}

// REEMPLAZA ESTA FUNCIÓN ENTERA EN ventas.js

function startCheckoutProcessUI(montoTotal, willInvoiceARCA) {
    const modalEl = document.getElementById('confirmacionVentaModal');
    if (!modalEl) return;

    const modalBody = modalEl.querySelector('.modal-body');
    const modalFooter = modalEl.querySelector('.modal-footer');
    const modalHeader = modalEl.querySelector('.modal-header');

    // Ocultamos la cabecera y el pie mientras procesa
    if (modalHeader) modalHeader.style.display = 'none';
    if (modalFooter) modalFooter.style.display = 'none';

    // Le damos un estilo moderno y redondeado a los bordes del modal
    const modalContent = modalEl.querySelector('.modal-content');
    if (modalContent) {
        modalContent.style.borderRadius = '1.5rem';
        modalContent.style.border = 'none';
        modalContent.style.boxShadow = '0 15px 35px rgba(0,0,0,0.15)';
    }

    // Prevenimos que el usuario cierre el modal haciendo clic afuera mientras procesa
    modalEl.setAttribute('data-bs-backdrop', 'static');
    modalEl.setAttribute('data-bs-keyboard', 'false');

    modalBody.innerHTML = `
        <div id="checkout-processing-ui" class="text-center py-5 animate-fade-in">
            <div class="mb-4">
                <div class="spinner-border text-primary" style="width: 3.5rem; height: 3.5rem; border-width: 0.35rem;" role="status"></div>
            </div>
            <h4 class="fw-bold text-gray-800 mb-2">Procesando Venta</h4>
            <h2 class="display-4 fw-bold text-primary mb-4">${formatCurrency(montoTotal)}</h2>
            
            <div class="text-start bg-light p-4 rounded-4 mx-auto border border-light" style="max-width: 400px;">
                <div class="checkout-step" id="step-stock" style="margin-bottom: 15px; display: flex; align-items: center; font-size: 1.1rem; color: #495057;">
                    <div class="step-icon" style="width: 30px; text-align: center; margin-right: 15px;"><div class="spinner-border spinner-border-sm text-primary" role="status"></div></div>
                    <div class="step-text fw-medium">Preparando ticket y stock...</div>
                </div>
                <div class="checkout-step" id="step-caja" style="margin-bottom: ${willInvoiceARCA ? '15px' : '0'}; display: flex; align-items: center; font-size: 1.1rem; color: #adb5bd; transition: color 0.3s;">
                    <div class="step-icon" style="width: 30px; text-align: center; margin-right: 15px;"><i class="far fa-circle"></i></div>
                    <div class="step-text fw-medium">Registrando en BD...</div>
                </div>
                ${willInvoiceARCA ? `
                <div class="checkout-step" id="step-afip" style="margin-bottom: 15px; display: flex; align-items: center; font-size: 1.1rem; color: #adb5bd; transition: color 0.3s;">
                    <div class="step-icon" style="width: 30px; text-align: center; margin-right: 15px;"><i class="far fa-circle"></i></div>
                    <div class="step-text fw-medium">Conectando con ARCA/AFIP...</div>
                </div>
                <div class="checkout-step" id="step-cae" style="display: flex; align-items: center; font-size: 1.1rem; color: #adb5bd; transition: color 0.3s;">
                    <div class="step-icon" style="width: 30px; text-align: center; margin-right: 15px;"><i class="far fa-circle"></i></div>
                    <div class="step-text fw-medium">Obteniendo autorización...</div>
                </div>
                ` : ''}
            </div>
        </div>
    `;

    const modalInstance = bootstrap.Modal.getOrCreateInstance(modalEl);
    modalInstance.show();
}

function updateCheckoutStep(stepId, status) {
    const stepEl = document.getElementById(stepId);
    if (!stepEl) return;

    stepEl.style.color = status === 'pending' ? '#495057' : (status === 'success' ? '#198754' : '#dc3545');

    const iconEl = stepEl.querySelector('.step-icon');
    if (status === 'pending') {
        iconEl.innerHTML = '<div class="spinner-border spinner-border-sm text-primary" role="status"></div>';
    } else if (status === 'success') {
        iconEl.innerHTML = '<i class="fas fa-check-circle" style="color: #198754; font-size: 1.2rem;"></i>';
    } else if (status === 'error') {
        iconEl.innerHTML = '<i class="fas fa-times-circle" style="color: #dc3545; font-size: 1.2rem;"></i>';
    }
}

function setCheckoutSuccessUI(venta, docId) {
    const modalEl = document.getElementById('confirmacionVentaModal');
    if (!modalEl) return;

    // Restauramos la posibilidad de cerrar el modal
    modalEl.removeAttribute('data-bs-backdrop');
    modalEl.removeAttribute('data-bs-keyboard');

    const modalBody = modalEl.querySelector('.modal-body');
    const modalFooter = modalEl.querySelector('.modal-footer');

    const capitalize = s => s.charAt(0).toUpperCase() + s.slice(1);
    let detallesHtml = '';
    for (const [metodo, monto] of Object.entries(venta.pagos)) {
        if (monto > 0 && metodo !== 'recargoCredito') {
            const nombreLabel = metodo === 'a_cuenta' ? 'A Cuenta (Fiado)' : capitalize(metodo);
            const iconClass = metodo === 'a_cuenta' ? 'fa-file-invoice-dollar text-purple' : 'fa-check text-success';
            detallesHtml += `
                <div class="d-flex justify-content-between mb-2">
                    <span class="text-muted"><i class="fas ${iconClass} me-2"></i>${nombreLabel}</span>
                    <span class="fw-bold text-gray-800">${formatCurrency(monto)}</span>
                </div>
            `;
        }
    }
    if (venta.montoDeudaCobrada && venta.montoDeudaCobrada > 0) {
        detallesHtml += `
            <div class="d-flex justify-content-between mb-2 border-top pt-2 text-warning-emphasis">
                <span><i class="fas fa-file-invoice-dollar me-2"></i>Cobro Deuda Cta. Cte.</span>
                <span class="fw-bold">${formatCurrency(venta.montoDeudaCobrada)}</span>
            </div>
        `;
    }

    modalBody.innerHTML = `
        <div id="checkout-success-ui" class="text-center py-4 animate-fade-in">
            <div class="success-checkmark mb-3">
                <div class="check-icon">
                    <span class="icon-line line-tip"></span>
                    <span class="icon-line line-long"></span>
                    <div class="icon-circle"></div>
                    <div class="icon-fix"></div>
                </div>
            </div>
            <h2 class="fw-bold text-success mb-1">¡Venta Exitosa!</h2>
            <p class="text-muted mb-4">Ticket #${venta.ticketId} generado correctamente</p>
            
            <div class="bg-light rounded-4 p-4 mx-auto shadow-sm border border-light" style="max-width: 400px;">
                <p class="text-muted text-uppercase fw-bold mb-2" style="font-size: 0.75rem; letter-spacing: 1px;">Monto Cobrado</p>
                <h1 class="display-4 fw-bold text-gray-900 mb-4">${formatCurrency(venta.total)}</h1>
                <hr class="border-secondary opacity-10 mb-4">
                <div class="text-start">${detallesHtml}</div>
            </div>
        </div>
    `;

    if (modalFooter) {
        modalFooter.style.display = 'flex';
        modalFooter.className = 'modal-footer justify-content-center border-0 pt-0 pb-4 flex-wrap gap-2';

        let arcaBtnHtml = '';
        if (venta.facturadoEnArca) {
            arcaBtnHtml = `<span class="badge bg-info p-3 fs-6 rounded-pill shadow-sm" title="Facturado en ARCA"><i class="fas fa-check-circle me-2"></i> ARCA</span>`;
        } else {
            arcaBtnHtml = `<button id="btnFacturarArcaModal" class="btn btn-info text-white rounded-pill px-4 py-2 shadow-sm" title="Facturar en ARCA"><i class="fas fa-file-invoice me-2"></i> ARCA</button>`;
        }

        // Inyectamos los botones modernos
        modalFooter.innerHTML = `
            ${arcaBtnHtml}
            <button id="btnGenerarTicketModal" class="btn btn-outline-danger rounded-pill px-4 py-2 shadow-sm"><i class="fas fa-file-pdf me-2"></i> Ver PDF</button>
            <button id="btnImprimirTicketModal" class="btn btn-outline-dark rounded-pill px-4 py-2 shadow-sm"><i class="fas fa-print me-2"></i> Imprimir</button>
            <button id="btnConfirmacionVentaOK" class="btn btn-primary rounded-pill px-4 py-2 fw-bold shadow-sm">Aceptar (<span id="venta-exitosa-countdown">10</span>)</button>
        `;

        // Reconectamos los eventos
        document.getElementById('btnConfirmacionVentaOK').addEventListener('click', () => {
            const modalInstance = bootstrap.Modal.getInstance(modalEl);
            if (modalInstance) modalInstance.hide();
        });

        document.getElementById('btnGenerarTicketModal').addEventListener('click', () => {
            generatePDF(venta.ticketId, venta);
            const modalInstance = bootstrap.Modal.getInstance(modalEl);
            if (modalInstance) modalInstance.hide();
        });

        document.getElementById('btnImprimirTicketModal').addEventListener('click', () => {
            printThermalTicket(venta.ticketId, venta);
            const modalInstance = bootstrap.Modal.getInstance(modalEl);
            if (modalInstance) modalInstance.hide();
        });

        const btnFacturar = document.getElementById('btnFacturarArcaModal');
        if (btnFacturar && btnFacturar.tagName === 'BUTTON') {
            btnFacturar.addEventListener('click', async () => {
                const prodsFacturables = (venta.productos || []).filter(p => !p.isDeuda);
                const totalFacturable = Math.max(0, venta.total - (venta.montoDeudaCobrada || 0));
                if (prodsFacturables.length === 0 || totalFacturable <= 0) {
                    showToast('Este ticket solo contiene cobro de deuda previa. No corresponde emitir factura fiscal ARCA.', 'fa-info-circle', '#17a2b8');
                    btnFacturar.disabled = true;
                    return;
                }

                if (typeof ventaExitosaTimer !== 'undefined' && ventaExitosaTimer) {
                    clearInterval(ventaExitosaTimer);
                    const countdown = document.getElementById('venta-exitosa-countdown');
                    if (countdown) countdown.style.display = 'none';
                }
                btnFacturar.classList.add('btn-conectando-afip');
                btnFacturar.innerHTML = '<span class="spinner-grow spinner-grow-sm me-2"></span>Conectando...';
                btnFacturar.disabled = true;

                const result = await facturarEnArca(venta);
                if (result.success) {
                    btnFacturar.classList.remove('btn-conectando-afip');
                    await marcarVentaFacturada(docId, result.data);
                    venta.facturadoEnArca = true;
                    venta.arcaData = result.data;
                    btnFacturar.outerHTML = '<span class="badge bg-info p-3 fs-6 rounded-pill shadow-sm" title="Facturado en ARCA"><i class="fas fa-check-circle me-2"></i> ARCA</span>';
                } else {
                    btnFacturar.classList.remove('btn-conectando-afip');
                    showToast('Error al facturar: ' + result.error, 'fa-times-circle', '#dc3545');
                    btnFacturar.innerHTML = '<i class="fas fa-file-invoice me-2"></i> Reintentar ARCA';
                    btnFacturar.disabled = false;
                }
            });
        }
    }

    startVentaExitosaCountdown();
}

async function finalizarVenta() {
    if (!haySesionActiva()) {
        await showAlertModal('Operación denegada: No hay una sesión de caja abierta.', 'Caja Cerrada');
        return;
    }
    if (ticket.length === 0) {
        showToast('No hay productos en el ticket.', 'fa-exclamation-triangle', '#f6c23e');
        return;
    }

    // --- NUEVO BLOQUE DE SEGURIDAD OFFLINE ---
    if (!navigator.onLine) {
        await showAlertModal('<b>Modo Offline Activo:</b><br>No se pueden finalizar ventas sin conexión a internet para garantizar la integridad del stock y la caja.<br><br>Por favor, espera a que vuelva la señal.', 'Sin Conexión');
        return;
    }
    // -----------------------------------------

    const appConfig = getAppConfig();
    const arcaConfig = appConfig.arca?.autoFacturar || {};
    const montoContado = parseFloat(txtContado.value) || 0;
    const montoTransferencia = parseFloat(document.getElementById('txtTransferencia').value) || 0;
    const montoDebito = parseFloat(document.getElementById('txtDebito').value) || 0;
    const montoCredito = parseFloat(txtCredito.value) || 0;
    const recargo = (parseFloat(txtRecargoCredito.value) || 0) / 100;
    const montoCreditoConRecargo = Math.round(montoCredito * (1 + recargo));
    const totalConRecargo = totalVentaBase + Math.round(montoCredito * recargo);

    const itemDeuda = ticket.find(item => item.isDeuda);
    const montoDeudaCobrada = itemDeuda ? (parseFloat(itemDeuda.total) || 0) : 0;
    const tieneProductosFacturables = ticket.some(item => !item.isDeuda);

    const autoFacturar = tieneProductosFacturables && (
        (montoContado > 0 && arcaConfig.contado) ||
        (montoTransferencia > 0 && arcaConfig.transferencia) ||
        (montoDebito > 0 && arcaConfig.debito) ||
        (montoCreditoConRecargo > 0 && arcaConfig.credito)
    );

    // --- VALIDACIÓN DE VENTA A CUENTA (FIADO) Y LÍMITE DE CRÉDITO ---
    const montoACuenta = parseFloat(document.getElementById('txtACuenta')?.value) || 0;
    if (montoACuenta > 0) {
        if (!clienteSeleccionado || clienteSeleccionado.nombre === 'Consumidor Final') {
            showToast('Para registrar una venta "A cuenta" debes seleccionar un cliente registrado.', 'fa-user-tag', '#dc3545');
            return;
        }

        const saldoActual = Number(clienteSeleccionado.saldoDeudor || 0);
        const limiteCredito = clienteSeleccionado.limiteCredito !== undefined && clienteSeleccionado.limiteCredito !== null && clienteSeleccionado.limiteCredito !== ''
            ? Number(clienteSeleccionado.limiteCredito)
            : 50000;
        const saldoProyectado = saldoActual + montoACuenta;

        if (saldoProyectado > limiteCredito) {
            const excedePor = saldoProyectado - limiteCredito;
            const confirmado = await showConfirmationModal(
                `<div class="text-center mb-3">
                    <div class="rounded-circle bg-warning bg-opacity-10 d-inline-flex align-items-center justify-content-center p-3 text-warning mb-2">
                        <i class="fas fa-exclamation-triangle fa-2x"></i>
                    </div>
                    <h5 class="fw-bold text-dark mb-1">Límite de Crédito Superado</h5>
                    <p class="text-muted small mb-0">El cliente <strong>${clienteSeleccionado.nombre}</strong> superará su límite autorizado para fiado.</p>
                </div>
                <div class="bg-light p-3 rounded-3 border mb-3 small">
                    <div class="d-flex justify-content-between mb-1">
                        <span class="text-muted">Límite asignado:</span>
                        <strong class="text-primary">${formatCurrency(limiteCredito)}</strong>
                    </div>
                    <div class="d-flex justify-content-between mb-1">
                        <span class="text-muted">Deuda actual:</span>
                        <strong>${formatCurrency(saldoActual)}</strong>
                    </div>
                    <div class="d-flex justify-content-between mb-1">
                        <span class="text-muted">Esta compra a cuenta:</span>
                        <strong class="text-danger">+${formatCurrency(montoACuenta)}</strong>
                    </div>
                    <hr class="my-2">
                    <div class="d-flex justify-content-between align-items-center">
                        <span class="fw-bold text-dark">Deuda total resultante:</span>
                        <strong class="text-danger fs-6">${formatCurrency(saldoProyectado)}</strong>
                    </div>
                    <div class="d-flex justify-content-between text-danger fw-semibold mt-1">
                        <span>Exceso sobre el límite:</span>
                        <strong>+${formatCurrency(excedePor)}</strong>
                    </div>
                </div>
                <p class="text-center small mb-0 text-dark">¿Deseas autorizar la operación y finalizar la venta de todos modos?</p>`,
                'Autorización de Crédito Requerida',
                { confirmText: 'Sí, autorizar venta', cancelText: 'Cancelar operación', type: 'warning' }
            );
            if (!confirmado) {
                return;
            }
        }
    }
    // -----------------------------------------------------------------

    startCheckoutProcessUI(totalConRecargo, autoFacturar);

    try {
        let loyaltyPercentage = 1;
        let loyaltyConfig = { percentage: 1, expirationEnabled: false, expirationDays: 365 };

        if (appConfig && appConfig.loyalty) {
            loyaltyConfig = { ...loyaltyConfig, ...appConfig.loyalty };
            loyaltyPercentage = loyaltyConfig.percentage;
        }

        updateCheckoutStep('step-stock', 'success');
        updateCheckoutStep('step-caja', 'pending');

        await runTransaction(db, async (transaction) => {

            // 1. PREPARAR TODAS LAS REFERENCIAS
            const counterRef = doc(db, 'config', 'ticket_counter');

            // Filtramos los productos que requieren verificación de stock
            const itemsNoGenericos = ticket.filter(item => !item.isGeneric);
            const productRefs = itemsNoGenericos.map(item => doc(db, 'productos', item.parentId || item.id));

            let clienteRef = null;
            if (clienteSeleccionado && clienteSeleccionado.id) {
                clienteRef = doc(db, 'clientes', clienteSeleccionado.id);
            }

            // 2. EJECUTAR TODAS LAS LECTURAS EN PARALELO (Una sola ida al servidor)
            const reads = [
                transaction.get(counterRef),                    // Index 0: Contador
                ...productRefs.map(ref => transaction.get(ref)) // Index 1..N: Productos
            ];
            // Si hay cliente, lo agregamos al final
            if (clienteRef) {
                reads.push(transaction.get(clienteRef));
            }

            const results = await Promise.all(reads);

            // 3. PROCESAR RESULTADOS

            // A) Procesar Número de Ticket (Instantáneo)
            const counterDoc = results[0];
            let ticketNumber = 1;
            if (counterDoc.exists()) {
                ticketNumber = counterDoc.data().lastTicketNumber + 1;
                transaction.update(counterRef, { lastTicketNumber: ticketNumber });
            } else {
                transaction.set(counterRef, { lastTicketNumber: 1 });
            }

            // B) Procesar Productos
            const productsToUpdate = [];
            const productDocs = results.slice(1, 1 + productRefs.length);

            itemsNoGenericos.forEach((item, index) => {
                const productDoc = productDocs[index];
                if (!productDoc.exists()) throw new Error(`El producto "${item.nombre}" ya no existe.`);

                const data = productDoc.data();
                let newData = {};

                if (item.isVariant) {
                    const varArr = data.variantes || [];
                    const vIndex = varArr.findIndex(v => v.codigo === item.varianteCodigo);
                    if (vIndex > -1) {
                        varArr[vIndex].stock = (varArr[vIndex].stock || 0) - item.cantidad;
                    }
                    newData = { variantes: varArr, stock: (data.stock || 0) - item.cantidad };
                } else {
                    newData = { stock: (data.stock || 0) - item.cantidad };
                }
                productsToUpdate.push({ ref: productRefs[index], newData: newData });
            });

            // C) Procesar Cliente
            let clienteDoc = null;
            if (clienteRef) {
                clienteDoc = results[results.length - 1];
            }

            productsToUpdate.forEach(p => transaction.update(p.ref, p.newData));

            const productosParaGuardar = ticket.map(item => {
                if (item.isGeneric && !item.isDeuda) {
                    const margen = (item.genericProfitMargin || 70) / 100;
                    return { ...item, costo: item.precio / (1 + margen) };
                }
                if (item.isDeuda) {
                    return { ...item, costo: item.precio }; // Sin ganancia ficticia en estadísticas
                }
                return item;
            });

            const gananciaTotal = productosParaGuardar.reduce((sum, item) => sum + ((item.precio - item.costo) * item.cantidad), 0);
            const montoCredito = parseFloat(txtCredito.value) || 0;
            const recargo = (parseFloat(txtRecargoCredito.value) || 0) / 100;
            const montoCreditoConRecargo = Math.round(montoCredito * (1 + recargo));
            const totalConRecargo = totalVentaBase + Math.round(montoCredito * recargo);

            let puntosGanados = 0;
            let puntosTotalSnapshot = 0;

            // --- INICIO DE LA MODIFICACIÓN ---
            const vendedorProfile = getActiveUserProfile();
            const vendedorInfo = vendedorProfile
                ? { email: vendedorProfile.email, nombre: vendedorProfile.displayName || vendedorProfile.email.split('@')[0] }
                : { email: 'desconocido', nombre: 'Desconocido' };
            // --- FIN DE LA MODIFICACIÓN ---

            const nuevaVenta = {
                estado: 'finalizada',
                sesionCajaId: getSesionActivaId(),
                fecha: getTodayDate(),
                timestamp: getFormattedDateTime(),
                ticketId: ticketNumber,
                cliente: clienteSeleccionado,
                vendedor: vendedorInfo, // <-- AÑADIMOS EL VENDEDOR
                facturadoEnArca: false, // <-- NUEVO ESTADO DE FACTURACION
                arcaData: null,
                montoDeudaCobrada: montoDeudaCobrada, // <-- MONTO DE DEUDA COBRADA
                productos: productosParaGuardar.map(item => {
                    const pRef = productosPlanos.find(p => p.id === item.id);
                    return {
                        id: item.parentId || item.id, // ID real para base de datos
                        codigo: item.varianteCodigo || item.codigo || pRef?.codigo || '',
                        varianteCodigo: item.varianteCodigo || null,
                        isVariant: item.isVariant || false,
                        isDeuda: item.isDeuda || false, // <-- MARCADOR PARA EXCLUIR DE STOCK Y ARCA
                        nombre: item.nombre, precio: item.precio, costo: item.costo, cantidad: item.cantidad,
                        rubro: item.isDeuda ? 'Cuenta Corriente' : (pRef?.rubro || 'Desconocido'),
                        marca: item.isDeuda ? 'Cobro Deuda' : (pRef?.marca || 'Desconocido')
                    };
                }),
                pagos: {
                    contado: parseFloat(txtContado.value) || 0,
                    transferencia: parseFloat(document.getElementById('txtTransferencia')?.value) || 0,
                    debito: parseFloat(document.getElementById('txtDebito')?.value) || 0,
                    credito: montoCreditoConRecargo,
                    a_cuenta: parseFloat(document.getElementById('txtACuenta')?.value) || 0,
                    recargoCredito: parseFloat(txtRecargoCredito.value) || 0,
                },
                total: totalConRecargo,
                ganancia: gananciaTotal
            };

            const montoACuenta = nuevaVenta.pagos.a_cuenta || 0;
            if (montoACuenta > 0) {
                if (!clienteRef || !clienteSeleccionado || clienteSeleccionado.nombre === 'Consumidor Final') {
                    throw new Error('No se puede registrar una venta "A cuenta" a Consumidor Final. Seleccione un cliente registrado.');
                }
            }

            // Actualizaciones del cliente (puntos loyalty y/o saldo deuda)
            if (clienteRef && clienteDoc && clienteDoc.exists()) {
                const cData = clienteDoc.data();
                const clientUpdates = {};

                // Lógica de Loyalty: Sumar puntos al cliente (solo sobre productos, excluyendo deuda previa)
                const baseLoyalty = Math.max(0, totalConRecargo - montoDeudaCobrada);
                puntosGanados = Math.floor(baseLoyalty * (loyaltyPercentage / 100));
                let currentPuntos = cData.puntos || 0;
                let lastActivity = cData.lastLoyaltyActivity;

                // Verificar vencimiento
                if (loyaltyConfig.expirationEnabled && lastActivity) {
                    const lastDate = lastActivity.toDate();
                    const diffTime = Math.abs(new Date() - lastDate);
                    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
                    if (diffDays > loyaltyConfig.expirationDays) {
                        currentPuntos = 0; // Vencieron los puntos
                    }
                }

                puntosTotalSnapshot = currentPuntos + puntosGanados;
                clientUpdates.puntos = puntosTotalSnapshot;
                clientUpdates.lastLoyaltyActivity = serverTimestamp();

                // Actualizar saldo deudor si hay pago a cuenta O si se cobró deuda previa
                if (montoACuenta > 0 || montoDeudaCobrada > 0) {
                    const currentSaldo = cData.saldoDeudor || 0;
                    const nuevoSaldoDeudor = Math.max(0, currentSaldo - montoDeudaCobrada + montoACuenta);
                    clientUpdates.saldoDeudor = nuevoSaldoDeudor;
                    nuevaVenta.saldoDeudorSnapshot = nuevoSaldoDeudor;
                }

                transaction.update(clienteRef, clientUpdates);

                // Guardamos info de loyalty en la venta para el ticket
                nuevaVenta.loyalty = {
                    puntosGanados: puntosGanados,
                    puntosTotalSnapshot: puntosTotalSnapshot
                };
            } else if (clienteRef && (montoACuenta > 0 || montoDeudaCobrada > 0)) {
                const cData = (clienteDoc && clienteDoc.exists()) ? clienteDoc.data() : {};
                const currentSaldo = cData.saldoDeudor || 0;
                const nuevoSaldoDeudor = Math.max(0, currentSaldo - montoDeudaCobrada + montoACuenta);
                transaction.update(clienteRef, { saldoDeudor: nuevoSaldoDeudor });
                nuevaVenta.saldoDeudorSnapshot = nuevoSaldoDeudor;
            }

            // Guardar la venta
            const newVentaRef = doc(collection(db, 'ventas'));
            transaction.set(newVentaRef, nuevaVenta);

            // Registrar movimientos Kardex en productos_logs (en la misma transacción, 0 lecturas extra)
            const stockResultanteMap = new Map();
            itemsNoGenericos.forEach((item, index) => {
                const pUpdate = productsToUpdate[index];
                if (pUpdate) {
                    const pid = item.parentId || item.id;
                    stockResultanteMap.set(pid, pUpdate.newData.stock);
                }
            });
            const vendedorEmailLog = vendedorInfo.email || 'Sistema';
            const vendedorNombreLog = vendedorInfo.nombre || vendedorEmailLog.split('@')[0];
            const vendedorAvatarLog = vendedorProfile?.photoURL || `https://ui-avatars.com/api/?name=${encodeURIComponent(vendedorNombreLog)}&background=random`;
            const cliNombreLog = clienteSeleccionado?.nombre || 'Consumidor Final';

            nuevaVenta.productos.forEach(item => {
                if (item.isDeuda || item.isGeneric) return;
                const prodIdReal = item.id;
                if (!prodIdReal) return;
                const logRef = doc(collection(db, 'productos_logs'));
                const cantVendida = Number(item.cantidad) || 1;
                const precioUnit = Number(item.precio) || 0;
                const varTag = item.isVariant && item.varianteCodigo ? ` [Var: ${item.varianteCodigo}]` : '';
                const logPayload = {
                    productoId: prodIdReal,
                    productoNombre: item.nombre || 'Producto',
                    accion: 'venta',
                    detalles: `Ticket #${ticketNumber} | Cliente: ${cliNombreLog} | ${cantVendida} x ${formatCurrency(precioUnit)}${varTag}`,
                    deltaStock: -cantVendida,
                    ticketId: ticketNumber,
                    clienteNombre: cliNombreLog,
                    precioUnitario: precioUnit,
                    usuario: vendedorEmailLog,
                    userName: vendedorNombreLog,
                    userAvatar: vendedorAvatarLog,
                    fecha: new Date()
                };
                if (stockResultanteMap.has(prodIdReal)) {
                    logPayload.stockResultante = stockResultanteMap.get(prodIdReal);
                }
                transaction.set(logRef, logPayload);
            });

            // Si se cobró deuda previa de cuenta corriente, registramos el movimiento de abono
            if (montoDeudaCobrada > 0) {
                const movAbonoRef = doc(collection(db, 'cuentas_corrientes_movimientos'));
                const saldoAnterior = (clienteDoc && clienteDoc.exists()) ? (clienteDoc.data().saldoDeudor || 0) : (clienteSeleccionado.saldoDeudor || 0);
                transaction.set(movAbonoRef, {
                    clienteId: clienteSeleccionado.id,
                    clienteNombre: clienteSeleccionado.nombre,
                    clienteCuit: clienteSeleccionado.cuit || '',
                    tipo: 'abono', // abono = pago/cancelación de deuda
                    monto: -montoDeudaCobrada, // negativo para reflejar disminución en cuenta corriente
                    ticketId: ticketNumber,
                    ventaDocId: newVentaRef.id,
                    fecha: getTodayDate(),
                    timestamp: getFormattedDateTime(),
                    vendedor: vendedorInfo.nombre || vendedorInfo.email || 'Sistema',
                    concepto: `Cobro Deuda en Ticket #${ticketNumber}`,
                    saldoAnterior: saldoAnterior,
                    saldoRestante: nuevaVenta.saldoDeudorSnapshot !== undefined ? nuevaVenta.saldoDeudorSnapshot : Math.max(0, saldoAnterior - montoDeudaCobrada),
                    facturadoEnArca: false,
                    arcaData: null
                });
            }

            // Si hay cargo a cuenta, registramos el movimiento en cuentas_corrientes_movimientos
            if (montoACuenta > 0) {
                const movRef = doc(collection(db, 'cuentas_corrientes_movimientos'));
                transaction.set(movRef, {
                    clienteId: clienteSeleccionado.id,
                    clienteNombre: clienteSeleccionado.nombre,
                    tipo: 'cargo', // cargo = aumento de deuda
                    monto: montoACuenta,
                    ticketId: ticketNumber,
                    ventaDocId: newVentaRef.id,
                    fecha: getTodayDate(),
                    timestamp: getFormattedDateTime(),
                    vendedor: vendedorInfo.nombre || vendedorInfo.email || 'Sistema',
                    concepto: `Venta #${ticketNumber} (A cuenta)`
                });
            }

            ventaData = { id: ticketNumber, data: nuevaVenta, docId: newVentaRef.id };
        });

        // Actualizar el saldo en memoria del cliente seleccionado
        if (clienteSeleccionado && (montoDeudaCobrada > 0 || montoACuenta > 0)) {
            clienteSeleccionado.saldoDeudor = Math.max(0, (clienteSeleccionado.saldoDeudor || 0) - montoDeudaCobrada + montoACuenta);
            actualizarUIClienteSeleccionado();
        }

        updateCheckoutStep('step-caja', 'success');

        // --- INICIO DE AUTO-FACTURACIÓN ARCA ---
        if (autoFacturar) {
            const prodsFacturables = (ventaData.data.productos || []).filter(p => !p.isDeuda);
            const totalFacturable = Math.max(0, ventaData.data.total - (ventaData.data.montoDeudaCobrada || 0));

            if (prodsFacturables.length === 0 || totalFacturable <= 0) {
                console.log("Auto-facturación ARCA omitida: El ticket corresponde únicamente a cobranza de cuenta corriente.");
                updateCheckoutStep('step-afip', 'success');
                updateCheckoutStep('step-cae', 'success');
            } else {
                updateCheckoutStep('step-afip', 'pending');
                const result = await facturarEnArca(ventaData.data);
                if (result.success) {
                    updateCheckoutStep('step-afip', 'success');
                    updateCheckoutStep('step-cae', 'pending');
                    await marcarVentaFacturada(ventaData.docId, result.data);
                    ventaData.data.facturadoEnArca = true;
                    ventaData.data.arcaData = result.data;
                    updateCheckoutStep('step-cae', 'success');
                } else {
                    updateCheckoutStep('step-afip', 'error');
                    showToast('La venta se guardó, pero hubo un error en ARCA: ' + result.error, 'fa-times-circle', '#dc3545');
                }
            }
        }
        // --- FIN DE AUTO-FACTURACIÓN ARCA ---

        // Damos un breve respiro para que el usuario vea los tildes verdes
        await new Promise(r => setTimeout(r, 400));

        // --- INICIO DE LA MODIFICACIÓN: Auto-impresión ---
        const printingConfig = appConfig.printing || {};
        if (printingConfig.autoPrintTicket) {
            // No esperamos a que termine (no usamos await), lo lanzamos en segundo plano para no bloquear la UI
            printThermalTicket(ventaData.id, ventaData.data);
        }

        // Aplicamos el diseño de éxito moderno al modal que ya está en pantalla
        setCheckoutSuccessUI(ventaData.data, ventaData.docId);

    } catch (e) {
        console.error('Error al finalizar la venta:', e);
        const modalInstance = bootstrap.Modal.getInstance(document.getElementById('confirmacionVentaModal'));
        if (modalInstance) modalInstance.hide();
        showToast(`No se pudo completar la venta: ${e.message}`, 'fa-times-circle', '#dc3545');
    }
}


function showLoading() {
    loadingOverlay.style.display = 'flex';
}

function hideLoading() {
    loadingOverlay.style.display = 'none';
}



function resetVentas() {
    ticket = [];
    totalVentaBase = 0;
    camposPago.forEach(input => input.value = '0');
    txtRecargoCredito.value = '10';

    setDefaultCliente();

    renderTicket();
}


// --- Lógica para el manejo de clientes (Selector Modernizado y Cuenta Corriente) ---

function seleccionarCliente(cliente) {
    if (!cliente) return;
    clienteSeleccionado = cliente;
    actualizarUIClienteSeleccionado();
    actualizarEstadoMetodosPago();
}

function actualizarUIClienteSeleccionado() {
    if (!clienteSeleccionadoCard) return;

    // Comprobamos si ya hay un ítem de cobro de deuda en el ticket
    const itemDeudaEnTicket = ticket.find(i => i.isDeuda);

    if (!clienteSeleccionado || clienteSeleccionado.nombre === 'Consumidor Final') {
        // Si no hay cliente registrado, removemos cualquier ítem de deuda previo del ticket
        if (itemDeudaEnTicket) {
            const idx = ticket.indexOf(itemDeudaEnTicket);
            if (idx > -1) {
                ticket.splice(idx, 1);
                renderTicket();
            }
        }

        if (clienteSearch) clienteSearch.value = '';
        if (btnLimpiarClienteSearch) btnLimpiarClienteSearch.style.display = 'none';
        if (clienteSearchResults) clienteSearchResults.style.display = 'none';

        if (clienteAvatarCircle) {
            clienteAvatarCircle.textContent = 'CF';
            clienteAvatarCircle.className = 'rounded-circle bg-secondary text-white d-flex align-items-center justify-content-center fw-bold me-2 flex-shrink-0';
        }
        if (clienteNombreDisplay) clienteNombreDisplay.textContent = 'Consumidor Final';
        if (clienteSaldoBadge) {
            clienteSaldoBadge.className = 'badge bg-secondary-subtle text-secondary small';
            clienteSaldoBadge.textContent = 'Sin cuenta';
        }
        if (clienteDetalleExtra) {
            clienteDetalleExtra.innerHTML = '<span>Venta general al público</span>';
        }
        if (btnAgregarDeudaTicket) btnAgregarDeudaTicket.style.display = 'none';
        if (btnEditarCliente) btnEditarCliente.style.display = 'none';
        if (btnDeseleccionarCliente) btnDeseleccionarCliente.style.display = 'none';
    } else {
        // Si el cliente cambió y había una deuda cargada de otro cliente distinto, la removemos
        if (itemDeudaEnTicket && itemDeudaEnTicket.clienteId !== clienteSeleccionado.id) {
            const idx = ticket.indexOf(itemDeudaEnTicket);
            if (idx > -1) {
                ticket.splice(idx, 1);
                renderTicket();
            }
        }

        if (clienteSearch) clienteSearch.value = '';
        if (btnLimpiarClienteSearch) btnLimpiarClienteSearch.style.display = 'none';
        if (clienteSearchResults) clienteSearchResults.style.display = 'none';

        // Iniciales para el avatar
        const initials = (clienteSeleccionado.nombre || 'C')
            .trim()
            .split(' ')
            .filter(n => n.length > 0)
            .map(n => n[0])
            .slice(0, 2)
            .join('')
            .toUpperCase() || 'C';

        if (clienteAvatarCircle) {
            clienteAvatarCircle.textContent = initials;
            clienteAvatarCircle.className = 'rounded-circle bg-primary text-white d-flex align-items-center justify-content-center fw-bold me-2 flex-shrink-0';
        }
        if (clienteNombreDisplay) clienteNombreDisplay.textContent = clienteSeleccionado.nombre;

        // Saldo / Deuda y Límite
        const saldo = parseFloat(clienteSeleccionado.saldoDeudor) || 0;
        const limite = clienteSeleccionado.limiteCredito !== undefined && clienteSeleccionado.limiteCredito !== null && clienteSeleccionado.limiteCredito !== ''
            ? Number(clienteSeleccionado.limiteCredito)
            : 50000;
        const excede = saldo > limite;

        if (clienteSaldoBadge) {
            if (excede) {
                clienteSaldoBadge.className = 'badge bg-danger text-white small shadow-sm';
                clienteSaldoBadge.innerHTML = `<i class="fas fa-exclamation-triangle me-1"></i>Debe ${formatCurrency(saldo)} (Excede límite: ${formatCurrency(limite)})`;
            } else if (saldo > 0) {
                clienteSaldoBadge.className = 'badge bg-warning text-dark small shadow-sm';
                clienteSaldoBadge.innerHTML = `<i class="fas fa-clock me-1"></i>Debe ${formatCurrency(saldo)} / Límite: ${formatCurrency(limite)}`;
            } else {
                clienteSaldoBadge.className = 'badge bg-success-subtle text-success border border-success-subtle small';
                clienteSaldoBadge.innerHTML = `<i class="fas fa-check me-1"></i>Al día (Límite: ${formatCurrency(limite)})`;
            }
        }

        // Subtítulo con datos de contacto y condición IVA
        if (clienteDetalleExtra) {
            const parts = [];
            if (clienteSeleccionado.cuit) parts.push(`DNI/CUIT: ${clienteSeleccionado.cuit}`);
            if (clienteSeleccionado.condicionIva) {
                const catStr = clienteSeleccionado.categoriaMonotributo ? ` (${clienteSeleccionado.categoriaMonotributo})` : '';
                parts.push(`${clienteSeleccionado.condicionIva}${catStr}`);
            }
            if (clienteSeleccionado.telefono) parts.push(`Tel: ${clienteSeleccionado.telefono}`);
            clienteDetalleExtra.textContent = parts.join(' • ') || 'Cliente registrado';
        }

        // Botón para Cobrar Deuda en Ticket
        if (btnAgregarDeudaTicket) {
            const deudaEnTicketActual = ticket.find(i => i.isDeuda && i.clienteId === clienteSeleccionado.id);
            if (saldo > 0 || deudaEnTicketActual) {
                btnAgregarDeudaTicket.style.display = 'inline-block';
                if (deudaEnTicketActual) {
                    btnAgregarDeudaTicket.className = 'btn btn-sm btn-success text-white py-1 px-2 fw-bold shadow-sm';
                    btnAgregarDeudaTicket.innerHTML = `<i class="fas fa-check-circle me-1"></i>Deuda en Ticket (${formatCurrency(deudaEnTicketActual.total)})`;
                } else {
                    btnAgregarDeudaTicket.className = 'btn btn-sm btn-outline-warning text-dark py-1 px-2 fw-bold shadow-sm';
                    btnAgregarDeudaTicket.innerHTML = `<i class="fas fa-file-invoice-dollar me-1 text-warning-emphasis"></i>Cobrar Deuda`;
                }
            } else {
                btnAgregarDeudaTicket.style.display = 'none';
            }
        }

        if (btnEditarCliente) btnEditarCliente.style.display = 'inline-block';
        if (btnDeseleccionarCliente) btnDeseleccionarCliente.style.display = 'inline-block';
    }
}

function abrirCobroDeudaModal() {
    if (!clienteSeleccionado || clienteSeleccionado.nombre === 'Consumidor Final') {
        showToast('Debe seleccionar un cliente registrado.', 'fa-exclamation-triangle', '#f6c23e');
        return;
    }

    const saldo = parseFloat(clienteSeleccionado.saldoDeudor) || 0;
    const itemDeuda = ticket.find(i => i.isDeuda && i.clienteId === clienteSeleccionado.id);

    if (saldo <= 0 && !itemDeuda) {
        showToast(`El cliente ${clienteSeleccionado.nombre} no posee deuda pendiente.`, 'fa-info-circle', '#0dcaf0');
        return;
    }

    if (!cobroDeudaModalEl) return;
    if (!cobroDeudaModal) {
        cobroDeudaModal = bootstrap.Modal.getOrCreateInstance(cobroDeudaModalEl);
    }

    if (cobroDeudaClienteNombre) cobroDeudaClienteNombre.textContent = clienteSeleccionado.nombre;
    if (cobroDeudaSaldoActual) cobroDeudaSaldoActual.textContent = formatCurrency(saldo);

    if (cobroDeudaMontoInput) {
        if (itemDeuda) {
            cobroDeudaMontoInput.value = itemDeuda.precio;
        } else {
            cobroDeudaMontoInput.value = Math.round(saldo);
        }
    }

    cobroDeudaModal.show();
    setTimeout(() => {
        if (cobroDeudaMontoInput) {
            cobroDeudaMontoInput.focus();
            cobroDeudaMontoInput.select();
        }
    }, 300);
}

function handleConfirmarCobroDeudaTicket() {
    if (!clienteSeleccionado || clienteSeleccionado.nombre === 'Consumidor Final') {
        showToast('No hay un cliente válido seleccionado.', 'fa-exclamation-triangle', '#dc3545');
        return;
    }

    const monto = parseFloat(cobroDeudaMontoInput?.value) || 0;
    if (monto <= 0) {
        showToast('Por favor, ingresa un monto válido mayor a 0.', 'fa-exclamation-triangle', '#f6c23e');
        cobroDeudaMontoInput?.focus();
        return;
    }

    const saldoActual = parseFloat(clienteSeleccionado.saldoDeudor) || 0;
    if (monto > saldoActual) {
        showToast(`El monto a cobrar (${formatCurrency(monto)}) no puede superar la deuda actual (${formatCurrency(saldoActual)}).`, 'fa-exclamation-triangle', '#dc3545');
        cobroDeudaMontoInput?.focus();
        return;
    }

    const deudaIndex = ticket.findIndex(i => i.isDeuda);
    if (deudaIndex > -1) {
        ticket[deudaIndex].precio = monto;
        ticket[deudaIndex].costo = monto;
        ticket[deudaIndex].total = monto;
        ticket[deudaIndex].nombre = `Cancelación Deuda Cta. Cte. (${clienteSeleccionado.nombre})`;
        ticket[deudaIndex].clienteId = clienteSeleccionado.id;
        ticket[deudaIndex].justChanged = true;
    } else {
        ticket.push({
            id: 'deuda_cta_cte_' + clienteSeleccionado.id,
            nombre: `Cancelación Deuda Cta. Cte. (${clienteSeleccionado.nombre})`,
            marca: 'Cta. Cte.',
            precio: monto,
            costo: monto, // Margen 0 para no alterar ganancia comercial de productos
            cantidad: 1,
            total: monto,
            isGeneric: true, // No descontar inventario
            isDeuda: true,   // Marcador para cuenta corriente y exclusión de ARCA
            clienteId: clienteSeleccionado.id,
            justAdded: true
        });
    }

    if (cobroDeudaModal) {
        cobroDeudaModal.hide();
    }

    renderTicket();
    actualizarUIClienteSeleccionado();
    showToast(`Cobro de deuda por <strong>${formatCurrency(monto)}</strong> agregado al ticket.`, 'fa-file-invoice-dollar', '#198754');
}

function actualizarEstadoMetodosPago() {
    const isClienteRegistrado = clienteSeleccionado && clienteSeleccionado.nombre !== 'Consumidor Final';

    if (btnPagoRapidoACuenta) {
        if (isClienteRegistrado && totalVentaBase > 0) {
            btnPagoRapidoACuenta.disabled = false;
        } else {
            btnPagoRapidoACuenta.disabled = true;
        }
    }

    if (badgeACuentaEstado) {
        if (isClienteRegistrado) {
            badgeACuentaEstado.className = 'badge bg-success-subtle text-success small';
            badgeACuentaEstado.textContent = 'Habilitado';
        } else {
            badgeACuentaEstado.className = 'badge bg-light text-dark opacity-75 small';
            badgeACuentaEstado.textContent = 'Req. Cliente';
        }
    }

    checkFinalizarVenta();
}

function handleClienteSearchInput(e) {
    const termino = e.target.value.trim().toLowerCase();
    clienteSelectedIndex = -1;

    if (!termino) {
        if (btnLimpiarClienteSearch) btnLimpiarClienteSearch.style.display = 'none';
        if (clienteSearchResults) clienteSearchResults.style.display = 'none';
        return;
    }

    if (btnLimpiarClienteSearch) btnLimpiarClienteSearch.style.display = 'block';

    const matches = clientes.filter(c =>
        c.nombre !== 'Consumidor Final' && (
            (c.nombre && c.nombre.toLowerCase().includes(termino)) ||
            (c.cuit && c.cuit.includes(termino)) ||
            (c.telefono && c.telefono.includes(termino))
        )
    );

    renderClienteSearchResults(matches, termino);
}

function renderClienteSearchResults(matches, termino) {
    if (!clienteSearchResults) return;
    clienteSearchResults.innerHTML = '';

    if (matches.length === 0) {
        clienteSearchResults.innerHTML = `
            <div class="list-group-item text-muted small p-3 text-center">
                No se encontró ningún cliente con "<strong>${termino}</strong>".
            </div>
            <button type="button" class="list-group-item list-group-item-action text-primary fw-bold text-center py-2" id="btnCrearClienteDesdeResultados">
                <i class="fas fa-user-plus me-1"></i>Crear cliente "${termino}"
            </button>
        `;
        const btnCrear = clienteSearchResults.querySelector('#btnCrearClienteDesdeResultados');
        if (btnCrear) {
            btnCrear.onclick = () => handleNuevoClienteRapido(termino);
        }
        clienteSearchResults.style.display = 'block';
        return;
    }

    // Mostramos los primeros 8 resultados para máxima agilidad
    matches.slice(0, 8).forEach((c, idx) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'list-group-item list-group-item-action p-2 d-flex justify-content-between align-items-center client-search-item';
        item.dataset.index = idx;

        const initials = (c.nombre || 'C').split(' ').filter(n => n.length > 0).map(n => n[0]).slice(0, 2).join('').toUpperCase();
        const saldo = parseFloat(c.saldoDeudor) || 0;
        const limite = c.limiteCredito !== undefined && c.limiteCredito !== null && c.limiteCredito !== '' ? Number(c.limiteCredito) : 50000;
        const excede = saldo > limite;

        let badgeHtml = '';
        if (excede) {
            badgeHtml = `<span class="badge bg-danger text-white small shadow-sm">Debe ${formatCurrency(saldo)} (Excede límite)</span>`;
        } else if (saldo > 0) {
            badgeHtml = `<span class="badge bg-danger-subtle text-danger border border-danger-subtle small">Debe ${formatCurrency(saldo)} / Lím. ${formatCurrency(limite)}</span>`;
        } else {
            badgeHtml = `<span class="badge bg-success-subtle text-success border border-success-subtle small">Al día (Lím. ${formatCurrency(limite)})</span>`;
        }

        item.innerHTML = `
            <div class="d-flex align-items-center overflow-hidden me-2">
                <div class="rounded-circle bg-light text-primary fw-bold d-flex align-items-center justify-content-center me-2 flex-shrink-0" style="width: 32px; height: 32px; font-size: 0.85rem;">
                    ${initials}
                </div>
                <div class="text-truncate text-start">
                    <div class="fw-bold text-dark text-truncate" style="font-size: 0.9rem;">${c.nombre}</div>
                    <div class="small text-muted text-truncate" style="font-size: 0.75rem;">
                        ${c.cuit ? 'DNI ' + c.cuit : ''} ${c.telefono ? '• ' + c.telefono : ''}
                    </div>
                </div>
            </div>
            <div class="text-end flex-shrink-0">
                ${badgeHtml}
            </div>
        `;

        item.onclick = () => {
            seleccionarCliente(c);
            showToast(`Cliente <strong>${c.nombre}</strong> seleccionado.`, 'fa-user-check', '#198754');
        };

        clienteSearchResults.appendChild(item);
    });

    // Opción inferior para crear un cliente nuevo si se desea
    const optCrearNuevo = document.createElement('button');
    optCrearNuevo.type = 'button';
    optCrearNuevo.className = 'list-group-item list-group-item-action text-primary small text-center py-2 border-top';
    optCrearNuevo.innerHTML = `<i class="fas fa-plus-circle me-1"></i>Crear cliente nuevo...`;
    optCrearNuevo.onclick = () => handleNuevoClienteRapido(termino);
    clienteSearchResults.appendChild(optCrearNuevo);

    clienteSearchResults.style.display = 'block';
}

function handleClienteSearchKeydown(e) {
    if (!clienteSearchResults || clienteSearchResults.style.display === 'none') {
        if (e.key === 'Enter') {
            e.preventDefault();
            handleClienteSearchInput(e);
        }
        return;
    }

    const items = clienteSearchResults.querySelectorAll('.client-search-item');
    if (items.length === 0) {
        if (e.key === 'Enter') {
            e.preventDefault();
            const btnCrear = clienteSearchResults.querySelector('#btnCrearClienteDesdeResultados');
            if (btnCrear) btnCrear.click();
        }
        return;
    }

    if (e.key === 'ArrowDown') {
        e.preventDefault();
        clienteSelectedIndex = (clienteSelectedIndex + 1) % items.length;
        items.forEach((it, i) => it.classList.toggle('active', i === clienteSelectedIndex));
        items[clienteSelectedIndex]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        clienteSelectedIndex = (clienteSelectedIndex - 1 + items.length) % items.length;
        items.forEach((it, i) => it.classList.toggle('active', i === clienteSelectedIndex));
        items[clienteSelectedIndex]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
        e.preventDefault();
        if (clienteSelectedIndex >= 0 && items[clienteSelectedIndex]) {
            items[clienteSelectedIndex].click();
        } else if (items.length === 1) {
            items[0].click();
        }
    } else if (e.key === 'Escape') {
        e.preventDefault();
        handleLimpiarClienteSearch();
    }
}

function handleLimpiarClienteSearch() {
    if (clienteSearch) clienteSearch.value = '';
    if (btnLimpiarClienteSearch) btnLimpiarClienteSearch.style.display = 'none';
    if (clienteSearchResults) clienteSearchResults.style.display = 'none';
    clienteSelectedIndex = -1;
}

function handleDeseleccionarCliente() {
    setDefaultCliente();
    showToast('Se restableció a <strong>Consumidor Final</strong>.');
}

function renderVentasArcaStatusBox(meta) {
    if (!ventasArcaStatusBox) return;
    if (!meta) {
        ventasArcaStatusBox.classList.add('d-none');
        ventasArcaStatusBox.innerHTML = '';
        return;
    }

    const badges = [];
    if (meta.condicion_iva || meta.condicionIva) {
        badges.push(`<span class="badge bg-primary text-white"><i class="fas fa-receipt me-1"></i>${meta.condicion_iva || meta.condicionIva}</span>`);
    }
    if (meta.categoria_monotributo || meta.categoriaMonotributo) {
        badges.push(`<span class="badge bg-info text-dark fw-bold">Cat. ${meta.categoria_monotributo || meta.categoriaMonotributo}</span>`);
    }
    if (meta.tipo_persona || meta.tipoPersona) {
        const tp = (meta.tipo_persona || meta.tipoPersona) === 'JURIDICA' ? 'Persona Jurídica' : 'Persona Física';
        badges.push(`<span class="badge bg-secondary-subtle text-dark border">${tp}</span>`);
    }
    if (meta.origen_padron || meta.origenPadron) {
        badges.push(`<span class="badge bg-success-subtle text-success border border-success-subtle"><i class="fas fa-check-circle me-1"></i>Padrón ${meta.origen_padron || meta.origenPadron}</span>`);
    }

    ventasArcaStatusBox.className = 'mt-2 p-2 rounded-3 bg-white border border-info-subtle shadow-sm animate-fade-in';
    ventasArcaStatusBox.innerHTML = `
        <div class="d-flex align-items-center justify-content-between flex-wrap gap-1">
            <span class="small fw-bold text-success"><i class="fas fa-shield-check me-1"></i>Verificado en ARCA:</span>
            <div class="d-flex flex-wrap gap-1">${badges.join('')}</div>
        </div>
    `;
}

function marcarVentasCamposArcaCargados(mostrarChecks = false) {
    const groupBox = document.getElementById('ventas-arca-group-box');
    const fields = [
        { input: clienteCuit, badge: document.getElementById('ventas-check-cuit') },
        { input: clienteNombre, badge: document.getElementById('ventas-check-nombre') },
        { input: clienteCondicionIva, badge: document.getElementById('ventas-check-iva') },
        { input: clienteDomicilio, badge: document.getElementById('ventas-check-domicilio') }
    ];

    if (groupBox) {
        groupBox.classList.toggle('arca-verified', Boolean(mostrarChecks));
    }

    fields.forEach(({ input, badge }) => {
        if (!input) return;
        const hasVal = String(input.value || '').trim().length > 0;
        const active = Boolean(mostrarChecks && hasVal);
        input.classList.toggle('is-valid', active);
        if (badge) {
            badge.classList.toggle('d-none', !active);
        }
    });
}

function actualizarVentasEstadoCamposManuales() {
    const badgeTel = document.getElementById('ventas-status-telefono');
    const badgeEmail = document.getElementById('ventas-status-email');
    const manualBox = document.getElementById('ventas-manual-group-box');
    const summaryBadge = document.getElementById('ventas-manual-pending-badge');

    const hasTel = Boolean(clienteTelefono && clienteTelefono.value.trim().length > 0);
    const hasEmail = Boolean(clienteEmail && clienteEmail.value.trim().length > 0);

    if (clienteTelefono) {
        clienteTelefono.classList.toggle('is-valid', hasTel);
        clienteTelefono.classList.toggle('manual-empty-input', !hasTel);
    }
    if (badgeTel) {
        if (hasTel) {
            badgeTel.className = 'badge bg-success-subtle text-success border border-success-subtle';
            badgeTel.innerHTML = '<i class="fas fa-check-circle me-1"></i>Cargado';
        } else {
            badgeTel.className = 'badge bg-warning-subtle text-warning-emphasis border border-warning-subtle';
            badgeTel.innerHTML = '<i class="fas fa-exclamation-circle me-1"></i>Falta cargar';
        }
    }

    if (clienteEmail) {
        clienteEmail.classList.toggle('is-valid', hasEmail);
        clienteEmail.classList.toggle('manual-empty-input', !hasEmail);
    }
    if (badgeEmail) {
        if (hasEmail) {
            badgeEmail.className = 'badge bg-success-subtle text-success border border-success-subtle';
            badgeEmail.innerHTML = '<i class="fas fa-check-circle me-1"></i>Cargado';
        } else {
            badgeEmail.className = 'badge bg-warning-subtle text-warning-emphasis border border-warning-subtle';
            badgeEmail.innerHTML = '<i class="fas fa-exclamation-circle me-1"></i>Falta cargar';
        }
    }

    const faltantes = [];
    if (!hasTel) faltantes.push('Teléfono');
    if (!hasEmail) faltantes.push('Email');

    if (manualBox) {
        manualBox.classList.toggle('manual-highlight-pending', faltantes.length > 0);
    }
    if (summaryBadge) {
        if (faltantes.length === 0) {
            summaryBadge.className = 'badge bg-success-subtle text-success border border-success-subtle small';
            summaryBadge.innerHTML = '<i class="fas fa-check-double me-1"></i>Contacto completo';
        } else {
            summaryBadge.className = 'badge bg-warning-subtle text-warning-emphasis border border-warning-subtle small';
            summaryBadge.innerHTML = `<i class="fas fa-pen me-1"></i>Falta completar: ${faltantes.join(' y ')}`;
        }
    }
}

async function handleVentasAutocompletarArca() {
    if (!clienteCuit) return;
    const docValue = clienteCuit.value.trim();
    if (!docValue) {
        showToast('Ingresa un DNI o CUIT para consultar en ARCA.', 'fa-exclamation-triangle', '#f6c23e');
        clienteCuit.focus();
        return;
    }

    const originalHtml = btnVentasBuscarArca ? btnVentasBuscarArca.innerHTML : '';
    if (btnVentasBuscarArca) {
        btnVentasBuscarArca.disabled = true;
        btnVentasBuscarArca.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Consultando ARCA...';
    }

    try {
        const res = await consultarPadronArca(docValue);
        if (!res.success) {
            showToast(res.error || 'No se encontraron datos en ARCA.', 'fa-exclamation-circle', '#dc3545');
            if (ventasArcaStatusBox) {
                ventasArcaStatusBox.className = 'mt-2 p-2 rounded-3 bg-danger-subtle text-danger border border-danger-subtle small';
                ventasArcaStatusBox.innerHTML = `<i class="fas fa-times-circle me-1"></i>${res.error}`;
            }
            return;
        }

        const d = res.data;
        if (d.cuit) clienteCuit.value = d.cuit;
        if (d.razon_social && clienteNombre) clienteNombre.value = d.razon_social;
        if (d.domicilio && clienteDomicilio) clienteDomicilio.value = d.domicilio;

        if (clienteCondicionIva && d.condicion_iva_id) {
            const optionExists = Array.from(clienteCondicionIva.options).some(opt => Number(opt.value) === Number(d.condicion_iva_id));
            if (!optionExists) {
                const newOpt = document.createElement('option');
                newOpt.value = String(d.condicion_iva_id);
                newOpt.textContent = d.condicion_iva || `Condición IVA (${d.condicion_iva_id})`;
                clienteCondicionIva.appendChild(newOpt);
            }
            clienteCondicionIva.value = String(d.condicion_iva_id);
        }

        ventasArcaMeta = {
            condicionIva: d.condicion_iva,
            condicionIvaId: d.condicion_iva_id,
            tipoPersona: d.tipo_persona,
            categoriaMonotributo: d.categoria_monotributo,
            origenPadron: d.origen_padron
        };

        renderVentasArcaStatusBox(d);
        marcarVentasCamposArcaCargados(true);
        actualizarVentasEstadoCamposManuales();
        showToast(`Datos cargados de ARCA: <strong>${d.razon_social || d.cuit}</strong>`, 'fa-check-circle', '#198754');
        if (clienteTelefono && !clienteTelefono.value) {
            clienteTelefono.focus();
        }
    } catch (e) {
        console.error('Error al consultar ARCA en Ventas:', e);
        showToast('Error al consultar el padrón de ARCA.', 'fa-times-circle', '#dc3545');
    } finally {
        if (btnVentasBuscarArca) {
            btnVentasBuscarArca.disabled = false;
            btnVentasBuscarArca.innerHTML = originalHtml;
        }
    }
}

function handleNuevoClienteRapido(prefillName = '') {
    if (!clienteModal) return;
    clienteModalLabel.textContent = 'Nuevo Cliente';
    clienteId.value = '';
    const rawTerm = (prefillName || (clienteSearch ? clienteSearch.value.trim() : '')).trim();
    const isNumericTerm = /^\d{7,11}$/.test(rawTerm.replace(/\D/g, ''));

    clienteNombre.value = isNumericTerm ? '' : rawTerm;
    clienteCuit.value = isNumericTerm ? rawTerm.replace(/\D/g, '') : '';
    if (clienteCondicionIva) clienteCondicionIva.value = '5';
    ventasArcaMeta = null;
    renderVentasArcaStatusBox(null);

    clienteDomicilio.value = '';
    clienteEmail.value = '';
    clienteTelefono.value = '';
    if (clienteLimiteCreditoInput) clienteLimiteCreditoInput.value = '50000';
    marcarVentasCamposArcaCargados(false);
    actualizarVentasEstadoCamposManuales();
    handleLimpiarClienteSearch();
    const modal = bootstrap.Modal.getOrCreateInstance(clienteModal);
    modal.show();
    setTimeout(() => {
        if (clienteCuit.value) {
            clienteCuit.focus();
            handleVentasAutocompletarArca();
        } else {
            clienteCuit.focus();
        }
    }, 400);
}

function handleEditarCliente() {
    if (!clienteSeleccionado || clienteSeleccionado.nombre === 'Consumidor Final') return;
    if (!clienteModal) return;
    clienteModalLabel.textContent = 'Editar Cliente';
    clienteId.value = clienteSeleccionado.id || '';
    clienteNombre.value = clienteSeleccionado.nombre || '';
    clienteCuit.value = clienteSeleccionado.cuit || '';
    if (clienteCondicionIva) {
        clienteCondicionIva.value = String(clienteSeleccionado.condicionIvaId || 5);
    }
    ventasArcaMeta = {
        condicionIva: clienteSeleccionado.condicionIva || CONDICIONES_IVA_ARCA[clienteSeleccionado.condicionIvaId || 5] || 'Consumidor Final',
        condicionIvaId: Number(clienteSeleccionado.condicionIvaId) || 5,
        tipoPersona: clienteSeleccionado.tipoPersona || null,
        categoriaMonotributo: clienteSeleccionado.categoriaMonotributo || null,
        origenPadron: clienteSeleccionado.origenPadron || null
    };
    renderVentasArcaStatusBox(clienteSeleccionado.origenPadron ? ventasArcaMeta : null);

    clienteDomicilio.value = clienteSeleccionado.domicilio || '';
    clienteEmail.value = clienteSeleccionado.email || '';
    clienteTelefono.value = clienteSeleccionado.telefono || '';
    if (clienteLimiteCreditoInput) {
        clienteLimiteCreditoInput.value = clienteSeleccionado.limiteCredito !== undefined && clienteSeleccionado.limiteCredito !== null && clienteSeleccionado.limiteCredito !== ''
            ? clienteSeleccionado.limiteCredito
            : 50000;
    }
    marcarVentasCamposArcaCargados(Boolean(clienteSeleccionado.origenPadron));
    actualizarVentasEstadoCamposManuales();
    handleLimpiarClienteSearch();
    const modal = bootstrap.Modal.getOrCreateInstance(clienteModal);
    modal.show();
}

async function handleGuardarCliente() {
    const id = clienteId.value;
    const nombre = clienteNombre.value.trim();

    if (!nombre) {
        showToast('El nombre del cliente es obligatorio.', 'fa-exclamation-triangle', '#f6c23e');
        clienteNombre.focus();
        return;
    }

    const limiteCredito = (clienteLimiteCreditoInput && parseFloat(clienteLimiteCreditoInput.value) >= 0)
        ? parseFloat(clienteLimiteCreditoInput.value)
        : 50000;
    const condicionIvaId = Number(clienteCondicionIva?.value) || 5;
    const condicionIva = CONDICIONES_IVA_ARCA[condicionIvaId] || ventasArcaMeta?.condicionIva || 'Consumidor Final';

    const clienteData = {
        nombre: nombre,
        cuit: clienteCuit.value.trim(),
        domicilio: clienteDomicilio.value.trim(),
        email: clienteEmail.value.trim(),
        telefono: clienteTelefono.value.trim(),
        limiteCredito: limiteCredito,
        condicionIvaId,
        condicionIva,
        tipoPersona: ventasArcaMeta?.tipoPersona || null,
        categoriaMonotributo: condicionIvaId === 6 ? (ventasArcaMeta?.categoriaMonotributo || null) : null,
        origenPadron: ventasArcaMeta?.origenPadron || null
    };

    showLoading();
    let savedId = id;

    try {
        if (id) {
            await updateDocument('clientes', id, clienteData);
        } else {
            clienteData.saldoDeudor = 0;
            clienteData.puntos = 0;
            savedId = await saveDocument('clientes', clienteData);
        }
        showToast(`Cliente <strong>${clienteData.nombre}</strong> guardado correctamente.`, 'fa-check-circle', '#198754');
    } catch (e) {
        console.error('Error al guardar el cliente:', e);
        showToast('Ocurrió un error al guardar el cliente.', 'fa-times-circle', '#dc3545');
    } finally {
        hideLoading();
    }

    const modal = bootstrap.Modal.getInstance(clienteModal);
    if (modal) modal.hide();

    await loadClientes();

    // Seleccionamos automáticamente al cliente recién creado/editado
    const nuevoOEditado = clientes.find(c => (savedId && c.id === savedId) || c.nombre.toLowerCase() === clienteData.nombre.toLowerCase());
    if (nuevoOEditado) {
        seleccionarCliente(nuevoOEditado);
    }
}



// AÑADE ESTA FUNCIÓN NUEVA EN ventas.js

function renderQuickAccessProducts() {
    const container = document.getElementById('quick-access-products');
    if (!container) return;

    // Filtramos solo los productos marcados como destacados
    const featuredProducts = productosPlanos.filter(p => p.isFeatured === true);

    // --- INICIO DEL CAMBIO ---
    // 2. Ordenamos la lista de productos destacados por su código
    featuredProducts.sort((a, b) => {
        // Usamos localeCompare con la opción 'numeric' para ordenar correctamente
        // números dentro de textos (ej: "A-10" viene después de "A-2").
        // También manejamos el caso de que un producto no tenga código.
        return (a.codigo || '').localeCompare(b.codigo || '', undefined, { numeric: true });
    });
    // --- FIN DEL CAMBIO ---

    container.innerHTML = ''; // Limpiamos antes de renderizar

    featuredProducts.forEach(p => {
        let stockClass = 'stock-ok';
        if (p.stock <= 0) {
            stockClass = 'stock-danger';
        } else if (p.stock <= p.stockMinimo) {
            stockClass = 'stock-warning';
        }

        const cardHtml = `
            <div class="col-6 col-lg-4 col-xl-3">
                <div class="card product-card-mini " data-id="${p.id}">
                    <div class="card-body">
                        <h6 class="card-title mb-1">${p.nombre}</h6>
                        <p class="card-text small text-muted mb-1">
                            ${p.marca || ''} ${p.color || ''}
                        </p>
                        <p class="card-text small mb-2"><code>${p.codigo || 'N/A'}</code></p>
                        <p class="card-price fw-bold text-primary">${formatCurrency(p.venta)}</p>
                    </div>
                </div>
            </div>
        `;
        container.innerHTML += cardHtml;
    });
}



// --- Función de inicialización para esta sección ---
// REEMPLAZA TU FUNCIÓN init ENTERA EN ventas.js CON ESTA VERSIÓN CORREGIDA Y LIMPIA



async function init() {
    // --- INICIO DEL NUEVO BLOQUE DE "RE-FACTURACIÓN" --- (Sin cambios)
    const ventaGuardadaStr = sessionStorage.getItem('ventaParaCorregir');
    if (ventaGuardadaStr) {
        try {
            const productosParaCargar = JSON.parse(ventaGuardadaStr);
            ticket = [];
            productosParaCargar.forEach(producto => {
                ticket.push({
                    id: producto.id,
                    nombre: producto.nombre,
                    precio: producto.precio,
                    costo: producto.costo,
                    cantidad: producto.cantidad,
                    total: producto.precio * producto.cantidad,
                    isGeneric: producto.isGeneric || false,
                    genericProfitMargin: producto.genericProfitMargin
                });
            });
        } catch (error) {
            console.error("Error al cargar la venta para corregir:", error);
            ticket = [];
        } finally {
            sessionStorage.removeItem('ventaParaCorregir');
        }
    }
    // --- FIN DEL NUEVO BLOQUE ---

    await verificarEstadoCaja();

    // 1. OBTENER ELEMENTOS DEL DOM
    productoSearch = document.getElementById('productoSearch');
    searchResults = document.getElementById('searchResults');
    ticketItems = document.getElementById('ticketItems');
    totalVentaSpan = document.getElementById('totalVenta');
    btnFinalizarVenta = document.getElementById('btnFinalizarVenta');
    camposPago = document.querySelectorAll('.campo-pago');
    txtContado = document.getElementById('txtContado');
    txtCredito = document.getElementById('txtCredito');
    txtRecargoCredito = document.getElementById('txtRecargoCredito');
    btnsPagoRapido = document.querySelectorAll('.btn-pago-rapido');
    montoContadoRapidoSpan = document.getElementById('montoContadoRapido');
    montoTransferenciaRapidoSpan = document.getElementById('montoTransferenciaRapido');
    montoDebitoRapidoSpan = document.getElementById('montoDebitoRapido');
    montoCreditoRapidoSpan = document.getElementById('montoCreditoRapido');
    confirmacionVentaModal = document.getElementById('confirmacionVentaModal');
    btnImprimirTicketModal = document.getElementById('btnImprimirTicketModal');
    btnGenerarTicketModal = document.getElementById('btnGenerarTicketModal');
    loadingOverlay = document.getElementById('loadingOverlay');
    clienteSearch = document.getElementById('clienteSearch');
    clienteSearchResults = document.getElementById('clienteSearchResults');
    btnLimpiarClienteSearch = document.getElementById('btnLimpiarClienteSearch');
    btnNuevoClienteRapido = document.getElementById('btnNuevoClienteRapido');
    btnEditarCliente = document.getElementById('btnEditarCliente');
    btnDeseleccionarCliente = document.getElementById('btnDeseleccionarCliente');
    clienteNombreDisplay = document.getElementById('clienteNombreDisplay');
    clienteSaldoBadge = document.getElementById('clienteSaldoBadge');
    clienteDetalleExtra = document.getElementById('clienteDetalleExtra');
    clienteAvatarCircle = document.getElementById('clienteAvatarCircle');
    clienteSeleccionadoCard = document.getElementById('clienteSeleccionadoCard');
    btnAgregarDeudaTicket = document.getElementById('btnAgregarDeudaTicket');

    cobroDeudaModalEl = document.getElementById('cobroDeudaModal');
    if (cobroDeudaModalEl) {
        cobroDeudaModal = bootstrap.Modal.getOrCreateInstance(cobroDeudaModalEl);
        if (cobroDeudaModalEl.parentNode !== document.body) document.body.appendChild(cobroDeudaModalEl);
    }
    cobroDeudaClienteNombre = document.getElementById('cobroDeudaClienteNombre');
    cobroDeudaSaldoActual = document.getElementById('cobroDeudaSaldoActual');
    btnCobroDeudaTotal = document.getElementById('btnCobroDeudaTotal');
    btnCobroDeudaMitad = document.getElementById('btnCobroDeudaMitad');
    cobroDeudaMontoInput = document.getElementById('cobroDeudaMontoInput');
    btnConfirmarCobroDeudaTicket = document.getElementById('btnConfirmarCobroDeudaTicket');

    btnPagoRapidoACuenta = document.getElementById('btnPagoRapidoACuenta');
    badgeACuentaEstado = document.getElementById('badgeACuentaEstado');
    montoACuentaRapidoSpan = document.getElementById('montoACuentaRapido');
    txtACuenta = document.getElementById('txtACuenta');
    txtACuentaHelp = document.getElementById('txtACuentaHelp');

    clienteModal = document.getElementById('clienteModal');
    clienteModalLabel = document.getElementById('clienteModalLabel');
    clienteId = document.getElementById('clienteId');
    clienteNombre = document.getElementById('clienteNombre');
    clienteCuit = document.getElementById('clienteCuit');
    clienteCondicionIva = document.getElementById('clienteCondicionIva');
    btnVentasBuscarArca = document.getElementById('btn-ventas-buscar-arca');
    ventasArcaStatusBox = document.getElementById('ventas-arca-status-box');
    clienteDomicilio = document.getElementById('clienteDomicilio');
    clienteEmail = document.getElementById('clienteEmail');
    clienteTelefono = document.getElementById('clienteTelefono');
    clienteLimiteCreditoInput = document.getElementById('clienteLimiteCredito');
    btnGuardarCliente = document.getElementById('btnGuardarCliente');
    btnCrearProductoVentas = document.getElementById('btnCrearProductoVentas');
    genericPriceModalEl = document.getElementById('genericPriceModal');
    if (genericPriceModalEl) {
        genericPriceModal = bootstrap.Modal.getOrCreateInstance(genericPriceModalEl);
        // Garantizamos que el modal esté en el body para evitar bugs de z-index y pantallas grises
        if (genericPriceModalEl.parentNode !== document.body) document.body.appendChild(genericPriceModalEl);

        // Agregamos la limpieza forzada al cerrar
        if (!genericPriceModalEl.dataset.cleanerAttached) {
            genericPriceModalEl.addEventListener('hidden.bs.modal', () => {
                setTimeout(() => {
                    if (!document.querySelector('.modal.show')) {
                        document.querySelectorAll('.modal-backdrop').forEach(b => b.remove());
                        document.body.classList.remove('modal-open');
                        document.body.style.overflow = '';
                        document.body.style.paddingRight = '';
                    }
                }, 100);
            });
            genericPriceModalEl.dataset.cleanerAttached = 'true';
        }
    }

    genericProductName = document.getElementById('genericProductName');
    genericPriceInput = document.getElementById('genericPriceInput');
    btnConfirmGenericPrice = document.getElementById('btnConfirmGenericPrice');

    const editPriceModalEl = document.getElementById('editPriceModal');
    if (editPriceModalEl && editPriceModalEl.parentNode !== document.body) {
        document.body.appendChild(editPriceModalEl);
    }

    // 2. INICIALIZAR MODAL (Sin cambios)
    // --- INICIO DE LA CORRECCIÓN ---
    // Reemplazamos el import estático por uno dinámico para evitar el error de carga de módulos.
    const productosModule = await import('./productos.js');
    productoModal = productosModule.init();

    // INICIALIZAR LÓGICA DE EDICIÓN DE PRECIOS
    initEditPriceModalListeners();

    // ========================================================================
    // --- INICIO DE LA CORRECCIÓN ---
    // ========================================================================

    // 3. LISTENERS LOCALES A LA SECCIÓN DE VENTAS
    // Estos listeners se reasignan CADA VEZ que se entra a la sección,
    // asegurando que funcionen con los nuevos elementos del DOM.
    // Por eso, los sacamos del bloque 'if (!window.ventasListenersAttached)'.

    productoSearch.removeEventListener('input', handleSearch);
    productoSearch.addEventListener('input', handleSearch);
    productoSearch.removeEventListener('keyup', handleSearchKeyUp);
    productoSearch.addEventListener('keyup', handleSearchKeyUp);

    if (btnCrearProductoVentas && productoModal) {
        btnCrearProductoVentas.onclick = () => {
            productoModal.show();
        };
    }

    camposPago.forEach(input => {
        input.removeEventListener('input', handlePaymentChange);
        input.addEventListener('input', handlePaymentChange);
        input.onfocus = (e) => e.target.select();
    });

    txtRecargoCredito.removeEventListener('input', handlePaymentChange);
    txtRecargoCredito.addEventListener('input', handlePaymentChange);
    btnFinalizarVenta.removeEventListener('click', finalizarVenta);
    btnFinalizarVenta.addEventListener('click', finalizarVenta);
    btnsPagoRapido.forEach(btn => {
        btn.removeEventListener('click', handleQuickPayment);
        btn.addEventListener('click', handleQuickPayment);
    });

    confirmacionVentaModal.removeEventListener('hidden.bs.modal', handleConfirmacionVentaHidden);
    confirmacionVentaModal.addEventListener('hidden.bs.modal', handleConfirmacionVentaHidden);

    if (clienteSearch) {
        clienteSearch.removeEventListener('input', handleClienteSearchInput);
        clienteSearch.addEventListener('input', handleClienteSearchInput);
        clienteSearch.removeEventListener('keydown', handleClienteSearchKeydown);
        clienteSearch.addEventListener('keydown', handleClienteSearchKeydown);
    }
    if (btnLimpiarClienteSearch) {
        btnLimpiarClienteSearch.onclick = handleLimpiarClienteSearch;
    }
    if (btnNuevoClienteRapido) {
        btnNuevoClienteRapido.onclick = () => handleNuevoClienteRapido();
    }
    if (btnEditarCliente) {
        btnEditarCliente.onclick = handleEditarCliente;
    }
    if (btnDeseleccionarCliente) {
        btnDeseleccionarCliente.onclick = handleDeseleccionarCliente;
    }
    if (btnGuardarCliente) {
        btnGuardarCliente.removeEventListener('click', handleGuardarCliente);
        btnGuardarCliente.addEventListener('click', handleGuardarCliente);
    }
    if (btnVentasBuscarArca) {
        btnVentasBuscarArca.onclick = handleVentasAutocompletarArca;
    }
    if (clienteCuit) {
        clienteCuit.onkeydown = (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                handleVentasAutocompletarArca();
            }
        };
    }
    if (clienteTelefono) {
        clienteTelefono.oninput = actualizarVentasEstadoCamposManuales;
    }
    if (clienteEmail) {
        clienteEmail.oninput = actualizarVentasEstadoCamposManuales;
    }

    if (btnAgregarDeudaTicket) {
        btnAgregarDeudaTicket.onclick = abrirCobroDeudaModal;
    }
    if (btnCobroDeudaTotal) {
        btnCobroDeudaTotal.onclick = () => {
            if (!clienteSeleccionado) return;
            const saldo = Math.round(Number(clienteSeleccionado.saldoDeudor || 0));
            if (cobroDeudaMontoInput) cobroDeudaMontoInput.value = Math.max(0, saldo);
        };
    }
    if (btnCobroDeudaMitad) {
        btnCobroDeudaMitad.onclick = () => {
            if (!clienteSeleccionado) return;
            const saldo = Math.round(Number(clienteSeleccionado.saldoDeudor || 0));
            if (cobroDeudaMontoInput) cobroDeudaMontoInput.value = Math.max(0, Math.round(saldo / 2));
        };
    }
    if (btnConfirmarCobroDeudaTicket) {
        btnConfirmarCobroDeudaTicket.removeEventListener('click', handleConfirmarCobroDeudaTicket);
        btnConfirmarCobroDeudaTicket.addEventListener('click', handleConfirmarCobroDeudaTicket);
    }
    if (cobroDeudaMontoInput) {
        cobroDeudaMontoInput.onkeyup = (e) => {
            if (e.key === 'Enter') handleConfirmarCobroDeudaTicket();
        };
    }

    if (btnConfirmGenericPrice) {
        btnConfirmGenericPrice.removeEventListener('click', handleConfirmGenericPrice);
        btnConfirmGenericPrice.addEventListener('click', handleConfirmGenericPrice);
    }

    if (genericPriceInput) {
        genericPriceInput.onkeyup = (e) => {
            if (e.key === 'Enter') handleConfirmGenericPrice();
        };
    }

    if (genericPriceModalEl) {
        genericPriceModalEl.removeEventListener('shown.bs.modal', handleGenericPriceModalShown);
        genericPriceModalEl.addEventListener('shown.bs.modal', handleGenericPriceModalShown);
    }

    // LISTENERS CLAVE PARA EL TICKET (DELEGADOS)
    // También deben reasignarse porque 'ticketItems' es un nuevo elemento.
    ticketItems.addEventListener('input', (e) => {
        if (e.target.classList.contains('quantity-input')) handleQuantityLiveUpdate(e);
    });
    ticketItems.addEventListener('change', (e) => {
        if (e.target.classList.contains('quantity-input')) handleQuantityManualChange(e);
    });
    ticketItems.addEventListener('focus', (e) => {
        if (e.target.classList.contains('quantity-input')) e.target.select();
    }, true);

    // Listener para la navegación con flechas dentro del ticket
    ticketItems.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        if (e.target.classList.contains('quantity-input')) {
            e.preventDefault();
            const currentIndex = parseInt(e.target.dataset.index);
            const nextIndex = e.key === 'ArrowDown' ? currentIndex + 1 : currentIndex - 1;
            const nextInput = ticketItems.querySelector(`.quantity-input[data-index="${nextIndex}"]`);
            if (nextInput) nextInput.focus();
        }
    });


    // 4. GESTIÓN DE LISTENERS GLOBALES Y PERSISTENTES
    // Estos se asignan al 'document' y SÓLO DEBEN AGREGARSE UNA VEZ en toda la vida de la aplicación.
    // Por eso, los dejamos dentro del bloque de seguridad.
    if (!window.ventasListenersAttached) {
        // Listener unificado para CLICS en todo el documento
        document.addEventListener('click', (e) => {
            const seccionVentas = document.getElementById('seccion-ventas');
            if (!seccionVentas || !seccionVentas.contains(e.target)) return;

            // Cerrar dropdown de búsqueda de clientes al hacer clic fuera
            if (clienteSearchResults && clienteSearchResults.style.display !== 'none') {
                if (!clienteSearchResults.contains(e.target) && e.target !== clienteSearch) {
                    clienteSearchResults.style.display = 'none';
                }
            }

            const quickAccessCard = e.target.closest('.product-card-mini');
            if (quickAccessCard) {
                addProductToTicket(quickAccessCard.dataset.id);
                return;
            }
            if (e.target.closest('.list-group-item-action')) {
                handleSearchResultClick(e);
                return;
            }
            if (e.target.closest('.remove-item')) {
                handleTicketItemRemove(e);
                return;
            }
            if (e.target.closest('.change-quantity')) {
                changeQuantity(e);
                return;
            }
        });

        // LISTENER DE TECLADO UNIFICADO Y DEFINITIVO
        document.addEventListener('keydown', async (e) => {
            const seccionVentas = document.getElementById('seccion-ventas');
            if (!seccionVentas) return;

            const activeElement = document.activeElement;
            const isQuantityInput = activeElement && activeElement.classList.contains('quantity-input');
            const isSearchInput = activeElement === productoSearch;
            const currentTime = new Date().getTime();

            if (e.key === 'Enter') {
                e.preventDefault();
                if ((currentTime - lastEnterPressTime) < 400 && ticket.length > 0) {
                    const lastItemIndex = ticket.length - 1;
                    const lastQuantityInput = ticketItems.querySelector(`.quantity-input[data-index="${lastItemIndex}"]`);
                    if (lastQuantityInput && !lastQuantityInput.disabled) lastQuantityInput.focus();
                    lastEnterPressTime = 0;
                    return;
                }
                lastEnterPressTime = currentTime;

                if (isSearchInput) {
                    if (searchDebounceVentas) {
                        clearTimeout(searchDebounceVentas);
                        searchDebounceVentas = null;
                    }
                    const searchTerm = productoSearch.value.trim();

                    // 1. Prioridad Máxima O(1): Búsqueda instantánea por código de barras exacto (< 0.01ms)
                    const productByBarcode = searchTerm ? barcodeMapVentas.get(searchTerm.toLowerCase()) : null;
                    if (productByBarcode) {
                        addProductToTicket(productByBarcode.id);
                        return;
                    }

                    // Si el usuario apretó Enter muy rápido antes del debounce, renderizamos el dropdown ahora
                    if (searchTerm.length >= 2 && searchResults.children.length === 0) {
                        renderSearchDropdownVentas(searchTerm);
                    }

                    const items = searchResults.querySelectorAll('.list-group-item-action');

                    // 2. Si hay un ítem seleccionado con las flechas, lo agregamos.
                    const activeItem = searchResults.querySelector('.list-group-item-action.active');
                    if (activeItem) {
                        addProductToTicket(activeItem.dataset.id);
                    // 3. Si NO hay selección manual y la lista tiene UN ÚNICO resultado, lo agregamos directo.
                    } else if (items.length === 1) {
                        addProductToTicket(items[0].dataset.id);
                    }
                } else if (isQuantityInput) {
                    activeElement.blur();
                    productoSearch.focus();
                    productoSearch.select();
                }
                return;
            }

            switch (e.key) {
                case 'F1': e.preventDefault(); { const b = document.getElementById('btnPagoRapidoContado'); if (b && !b.disabled) b.click(); } break;
                case 'F2': e.preventDefault(); { const b = document.getElementById('btnPagoRapidoTransferencia'); if (b && !b.disabled) b.click(); } break;
                case 'F3': e.preventDefault(); { const b = document.getElementById('btnPagoRapidoDebito'); if (b && !b.disabled) b.click(); } break;
                case 'F4': e.preventDefault(); { const b = document.getElementById('btnPagoRapidoCredito'); if (b && !b.disabled) b.click(); } break;
                case 'F7':
                    e.preventDefault();
                    {
                        const b = document.getElementById('btnPagoRapidoACuenta');
                        if (b && !b.disabled) {
                            b.click();
                        } else {
                            showToast('Para vender A Cuenta debe seleccionar o registrar un cliente.', 'fa-user-tag', '#ffc107');
                            const s = document.getElementById('clienteSearch');
                            if (s) { s.focus(); s.select(); }
                        }
                    }
                    break;
                case 'Escape':
                    e.preventDefault();
                    if (isSearchInput) {
                        if (productoSearch.value.trim() !== '') {
                            productoSearch.value = '';
                            searchResults.innerHTML = '';
                        } else if (ticket.length > 0) {
                            const confirmado = await showConfirmationModal("¿Deseas limpiar todo el ticket?", "Limpiar Ticket");
                            if (confirmado) resetVentas();
                        }
                    } else {
                        productoSearch.focus();
                    }
                    break;
            }
        });

        window.ventasListenersAttached = true;
    }
    // Este es el NUEVO bloque que agregamos para la optimización.
    // Se encarga únicamente de escuchar las actualizaciones de productos.
    if (!window.productosUpdateListenerAttached) {
        document.addEventListener('productos-updated', () => {
            console.log("Evento 'productos-updated' recibido. Actualizando UI de Ventas...");
            // Volvemos a obtener la lista actualizada y re-dibujamos los accesos rápidos.
            productos = getProductos();
            productosPlanos = aplanarProductos(productos);

            // --- INICIO DE LA CORRECCIÓN ---
            // Refrescamos los datos de los productos en el ticket actual.
            if (ticket && ticket.length > 0) {
                ticket.forEach(item => {
                    const productoActualizado = productosPlanos.find(p => p.id === item.id);
                    if (productoActualizado) {
                        // Actualizamos los datos, pero respetamos el precio si fue editado manualmente O si es un producto genérico.
                        if (!item.precioManual && !item.isGeneric) {
                            item.precio = productoActualizado.venta;
                        }
                        item.nombre = productoActualizado.nombre;
                        item.costo = productoActualizado.costo;
                        item.total = item.precio * item.cantidad;
                    }
                });
                renderTicket(); // Re-renderizamos el ticket para mostrar los cambios.
            }
            renderQuickAccessProducts();
        });
        window.productosUpdateListenerAttached = true;
    }

    // Oyente para actualizar clientes automáticamente desde la caché
    if (!window.clientesUpdateListenerAttached) {
        document.addEventListener('clientes-updated', () => {
            console.log("Evento 'clientes-updated' recibido. Actualizando UI de Ventas...");
            clientes = getClientes();
            if (clienteSeleccionado && clienteSeleccionado.id) {
                const refreshed = clientes.find(c => c.id === clienteSeleccionado.id);
                if (refreshed) {
                    seleccionarCliente(refreshed);
                } else {
                    setDefaultCliente();
                }
            } else {
                setDefaultCliente();
            }
        });
        window.clientesUpdateListenerAttached = true;
    }

    // 5. CARGAR DATOS (Sin cambios)
    await loadData();
}


export { init };
