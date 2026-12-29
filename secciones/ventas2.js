// secciones/ventas2.js — Punto de Venta Profesional 2.0 (INFOTECH POS 2025)
import { haySesionActiva, getSesionActivaId, verificarEstadoCaja } from './caja.js';
import { getFirestore, collection, query, where, orderBy, limit, getDocs, runTransaction, doc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";
import { ref as storageRef, uploadBytes, getDownloadURL } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-storage.js";
import { storage } from '../firebase.js';
import {
    saveDocument, formatCurrency, getTodayDate, updateDocument, getFormattedDateTime,
    generatePDF, printThermalTicket, showAlertModal, showConfirmationModal, showInputModal,
    facturarEnArca, marcarVentaFacturada, showToast, consultarPadronArca, CONDICIONES_IVA_ARCA,
    normalizeString, capitalizeFirstLetter
} from '../utils.js';
import { getProductos, getAppConfig, getClientes } from './dataManager.js';
import { getActiveUserProfile } from '../userSession.js';

const db = getFirestore();

// --- Estado del POS 2 ---
let productos = [];
let productosPlanos = [];
let barcodeMapV2 = new Map();
let clientes = [];
let ticket = [];
let ticketsEnEspera = []; // [{ id, label, cliente, items, descuento }]
let totalVentaBase = 0;
let descuentoTicket = { tipo: 'ninguno', valor: 0 }; // tipo: 'ninguno' | 'porcentaje' | 'fijo'
let clienteSeleccionado = { id: null, nombre: 'Consumidor Final', cuit: '99999999999', condicionIva: 'Consumidor Final', condicionIvaId: 5, domicilio: '', saldoDeudor: 0, puntos: 0 };
let selectedIndex = -1;
let clienteSelectedIndex = -1;
let lastEnterPressTime = 0;
let activeQuickRubro = 'todos';
let searchDebounceV2 = null;
let productoConsultadoActual = null;
let genericProductToAdd = null;
let editingItemIndex = -1;
let ventaExitosaTimer = null;
let imgModalProdTarget = null;
let imgModalPendingFile = null;
let imgModalPendingEmoji = '';
let draggedQuickCardId = null;
let ordenVentaDiariaLocal = null;
let billetesConteo = {};
const MAX_DROPDOWN_V2 = 30;
const ORDEN_VD_STORAGE_KEY = 'pos2025_orden_venta_diaria';

// --- Referencias DOM ---
let elSearch, elSearchResults, elSearchBox, elSearchIcon, elClearSearch, elModoConsultor;
let elConsultorCard, elConsultorImg, elConsultorCodigo, elConsultorNombre, elConsultorMeta, elConsultorPrecio, elConsultorCredito, elConsultorCredLabel;
let elQuickRubroTabs, elQuickProducts;
let elClienteSearch, elClienteResults, elBtnLimpiarCliente, elBtnNuevoCliente;
let elCliAvatar, elCliNombre, elCliSaldo, elCliExtra, elBtnDeuda, elBtnEditCli, elBtnDeselectCli;
let elTicketItems, elTicketCount, elTotalVenta, elBadgeDesc, elSubtotalInfo;
let elHoldTabs, elBtnPausar;
let elInputPagaCon, elVueltoDisplay;
let txtContado, txtTransferencia, txtDebito, txtQR, txtCredito, txtRecargoCredito, txtACuenta, txtACuentaHelp, elRestanteMixto, btnFinalizarVenta;
let btnContado, btnTransferencia, btnDebito, btnQR, btnCredito, btnACuenta;
let lblContado, lblTransferencia, lblDebito, lblQR, lblCredito, lblACuenta, badgeACuentaEstado;

// Modales globales reutilizados de index.html
let clienteModalEl, clienteModal, genericPriceModalEl, genericPriceModal, genericProductName, genericPriceInput, btnConfirmGenericPrice;
let editPriceModalEl, editPriceModal, editPriceProductName, editPriceInput, btnConfirmEditPrice, btnFullEditProduct;
let cobroDeudaModalEl, cobroDeudaModal;

// --- Utilidades de Datos ---
function aplanarProductos(lista) {
    const planos = [];
    barcodeMapV2 = new Map();

    const indexar = (item) => {
        item._searchStr = normalizeString([
            item.nombre || '',
            item.codigo || '',
            item.marca || '',
            item.color || '',
            item.rubro || ''
        ].join(' '));
        const cod = String(item.codigo || '').trim().toLowerCase();
        if (cod && cod !== 'varios') barcodeMapV2.set(cod, item);
        planos.push(item);
    };

    lista.forEach(p => {
        if (p.tieneVariantes && p.variantes && p.variantes.length > 0) {
            p.variantes.forEach(v => {
                indexar({
                    ...p,
                    id: `${p.id}_${v.codigo}`,
                    parentId: p.id,
                    parentNombre: p.nombre,
                    isVariant: true,
                    varianteCodigo: v.codigo,
                    nombre: `${p.nombre} - ${v.nombre}`,
                    codigo: v.codigo,
                    imagenUrl: v.imagenUrl || (p.imagenes && p.imagenes[0]) || p.imagenUrl || '',
                    imagenPos: p.imagenPos || '',
                    iconoPos: p.iconoPos || '',
                    imagenCardUrl: p.imagenPos || v.imagenUrl || (p.imagenes && p.imagenes[0]) || p.imagenUrl || '',
                    costo: parseFloat(v.costo !== undefined ? v.costo : p.costo) || 0,
                    venta: parseFloat(v.venta !== undefined ? v.venta : p.venta) || 0,
                    stock: parseInt(v.stock) || 0
                });
            });
        } else {
            indexar({
                ...p,
                parentId: p.id,
                parentNombre: p.nombre,
                imagenUrl: (p.imagenes && p.imagenes[0]) || p.imagenUrl || '',
                imagenPos: p.imagenPos || '',
                iconoPos: p.iconoPos || '',
                imagenCardUrl: p.imagenPos || (p.imagenes && p.imagenes[0]) || p.imagenUrl || '',
                isVariant: false
            });
        }
    });
    return planos;
}

function loadData() {
    productos = getProductos() || [];
    productosPlanos = aplanarProductos(productos);
    clientes = getClientes() || [];

    // Sincronizar precios, nombres y costos de los ítems que ya están en el ticket actual
    if (ticket && ticket.length > 0) {
        ticket.forEach(item => {
            if (item.isDeuda) return;
            const productoActualizado = productosPlanos.find(p => p.id === item.id || (item.parentId && p.id === item.parentId));
            if (productoActualizado) {
                if (!item.precioManual && !item.isGeneric) {
                    item.precio = Number(productoActualizado.venta) || 0;
                }
                item.nombre = productoActualizado.nombre;
                item.costo = Number(productoActualizado.costo) || 0;
                item.codigo = productoActualizado.codigo || item.codigo || '';
                item.rubro = productoActualizado.rubro || item.rubro || '';
                item.marca = productoActualizado.marca || item.marca || '';
                item.total = item.precio * item.cantidad;
            }
        });
    }

    renderQuickAccessRubroTabs();
    renderQuickAccessProducts();
    renderTicket();
}

// --- Artículos de Venta Diaria (Destacados con Filtro por Rubro) ---
function renderQuickAccessRubroTabs() {
    if (!elQuickRubroTabs) return;
    const destacados = productosPlanos.filter(p => p.isFeatured);
    const rubrosSet = new Set();
    destacados.forEach(p => {
        const r = normalizeString(p.rubro || '');
        if (r) rubrosSet.add(r);
    });
    const rubros = [...rubrosSet].sort((a, b) => a.localeCompare(b, 'es'));

    if (activeQuickRubro !== 'todos' && !rubrosSet.has(activeQuickRubro)) {
        activeQuickRubro = 'todos';
    }

    let html = `<button type="button" class="v2-rubro-pill ${activeQuickRubro === 'todos' ? 'active' : ''}" data-rubro="todos">⭐ Todos (${destacados.length})</button>`;
    rubros.forEach(r => {
        html += `<button type="button" class="v2-rubro-pill ${activeQuickRubro === r ? 'active' : ''}" data-rubro="${r}">${capitalizeFirstLetter(r)}</button>`;
    });
    elQuickRubroTabs.innerHTML = html;
}

function buildCloudIconV2(prod, extraClass = 'ms-1') {
    if (!prod || !prod.publicarEnWeb) return '';
    const storeUrl = getAppConfig()?.tiendanube?.storeUrl || '';
    const imgUrl = prod.imagenUrl || (prod.imagenes && prod.imagenes[0]) || '';
    const popoverAttrs = imgUrl
        ? `data-bs-toggle="popover" data-bs-trigger="hover" data-bs-html="true" data-bs-custom-class="image-popover" data-bs-content="<img src='${imgUrl.replace(/'/g, '&#39;')}' alt='Foto'>"`
        : '';

    if (storeUrl) {
        const baseName = String(prod.parentNombre || prod.nombre || '');
        const slug = baseName.replace(/\//g, ' ')
            .toLowerCase()
            .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
            .replace(/[^a-z0-9\s-]/g, "")
            .trim()
            .replace(/\s+/g, "-")
            .replace(/-+/g, "-");
        const productUrl = `${storeUrl.replace(/\/$/, '')}/productos/${slug}/`;
        return `<a href="${productUrl}" target="_blank" rel="noopener noreferrer" class="v2-cloud-link text-decoration-none ${extraClass}" title="Ver publicación en Tiendanube" ${popoverAttrs}><i class="fas fa-cloud text-primary"></i></a>`;
    }
    return `<span class="v2-cloud-link ${extraClass}" title="Sincronizado con Tiendanube" ${popoverAttrs}><i class="fas fa-cloud text-primary"></i></span>`;
}

function disposePopoversIn(container) {
    if (!container) return;
    container.querySelectorAll('[data-bs-toggle="popover"]').forEach(el => {
        const inst = bootstrap.Popover.getInstance(el);
        if (inst) inst.dispose();
    });
}

function initPopoversIn(container) {
    if (!container) return;
    container.querySelectorAll('[data-bs-toggle="popover"]').forEach(el => {
        const existing = bootstrap.Popover.getInstance(el);
        if (existing) existing.dispose();
        new bootstrap.Popover(el);
    });
}

function getOrdenVentaDiaria() {
    if (Array.isArray(ordenVentaDiariaLocal)) return ordenVentaDiariaLocal;
    const fromConfig = getAppConfig()?.pos?.ordenVentaDiaria;
    if (Array.isArray(fromConfig) && fromConfig.length > 0) {
        ordenVentaDiariaLocal = [...fromConfig];
        return ordenVentaDiariaLocal;
    }
    try {
        const raw = localStorage.getItem(ORDEN_VD_STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                ordenVentaDiariaLocal = parsed;
                return ordenVentaDiariaLocal;
            }
        }
    } catch (_) {}
    return [];
}

async function guardarOrdenVentaDiaria(nuevoOrden) {
    ordenVentaDiariaLocal = [...nuevoOrden];
    try {
        localStorage.setItem(ORDEN_VD_STORAGE_KEY, JSON.stringify(ordenVentaDiariaLocal));
    } catch (_) {}
    try {
        const configRef = doc(db, 'app_settings', 'main');
        await setDoc(configRef, { pos: { ordenVentaDiaria: ordenVentaDiariaLocal } }, { merge: true });
        showToast('Orden de Venta Diaria guardado.', 'fa-arrows-alt', '#0d6efd');
    } catch (err) {
        console.error('Error guardando orden de Venta Diaria:', err);
    }
}

function renderQuickAccessProducts() {
    if (!elQuickProducts) return;
    disposePopoversIn(elQuickProducts);
    let destacados = productosPlanos.filter(p => p.isFeatured);

    // Ordenar según orden personalizado (app_settings/main -> pos.ordenVentaDiaria)
    const ordenIds = getOrdenVentaDiaria();
    if (ordenIds.length > 0) {
        const rankMap = new Map(ordenIds.map((id, idx) => [id, idx]));
        destacados.sort((a, b) => {
            const ra = rankMap.has(a.id) ? rankMap.get(a.id) : 999999;
            const rb = rankMap.has(b.id) ? rankMap.get(b.id) : 999999;
            if (ra !== rb) return ra - rb;
            return (a.nombre || '').localeCompare(b.nombre || '', 'es');
        });
    }

    if (activeQuickRubro !== 'todos') {
        destacados = destacados.filter(p => normalizeString(p.rubro || '') === activeQuickRubro);
    }

    if (destacados.length === 0) {
        elQuickProducts.innerHTML = `<div class="col-12 text-center text-muted py-4 small">No hay artículos destacados${activeQuickRubro !== 'todos' ? ' en este rubro' : ''}. Marcá "Producto Destacado" al editar un artículo para verlo aquí.</div>`;
        return;
    }

    const fragment = document.createDocumentFragment();
    destacados.forEach(p => {
        const stockClass = p.stock <= 0 ? 'stock-danger' : (p.stock <= (p.stockMinimo || 0) ? 'stock-warning' : 'stock-ok');
        const cloudIcon = buildCloudIconV2(p, 'ms-1');
        const iniciales = (p.nombre || 'PR').trim().split(/\s+/).slice(0, 2).map(w => w[0] || '').join('').toUpperCase() || 'PR';
        const hasVisual = Boolean(p.imagenCardUrl || p.iconoPos);
        let thumbInner = '';
        if (p.imagenCardUrl) {
            thumbInner = `
                <img src="${p.imagenCardUrl}" alt="" loading="lazy" onerror="this.style.display='none'; if(this.nextElementSibling) this.nextElementSibling.style.display='inline';">
                <span class="v2-quick-initials" style="display:none;">${iniciales}</span>
            `;
        } else if (p.iconoPos) {
            thumbInner = `<span class="v2-quick-emoji">${p.iconoPos}</span>`;
        } else {
            thumbInner = `<span class="v2-quick-initials">${iniciales}</span>`;
        }
        const isOutOfStock = !p.isGeneric && (p.stock || 0) <= 0;
        const stockBadgeClass = isOutOfStock ? 'bg-danger text-white' : 'bg-light text-muted border';
        const stockLabel = p.isGeneric ? 'Genérico' : (isOutOfStock ? 'Sin stock' : `${p.stock || 0} u.`);
        const marcaHtml = p.marca
            ? `<div class="v2-quick-marca text-truncate" title="Marca: ${capitalizeFirstLetter(p.marca)}">${capitalizeFirstLetter(p.marca)}</div>`
            : '';
        const col = document.createElement('div');
        col.className = 'col-6 col-sm-4 col-lg-3';
        col.innerHTML = `
            <div class="v2-quick-card ${stockClass} ${isOutOfStock ? 'v2-out-of-stock' : ''} p-2 h-100 d-flex flex-column justify-content-between" data-id="${p.id}" data-parent-id="${p.parentId || p.id}" draggable="true">
                <span class="v2-quick-grip" title="Arrastrar para ordenar"><i class="fas fa-grip-vertical"></i></span>
                <span class="v2-in-ticket-badge d-none"></span>
                <div class="pe-2">
                    <div class="v2-quick-title fw-bold text-dark" title="${p.nombre}">
                        ${p.nombre}${cloudIcon}
                    </div>
                    ${marcaHtml}
                </div>
                <div class="d-flex align-items-end justify-content-between gap-2 mt-1">
                    <div class="overflow-hidden flex-grow-1">
                        <div class="text-muted text-truncate" style="font-size: 0.67rem;" title="Código: ${p.codigo || 'S/C'}">
                            <i class="fas fa-barcode opacity-50 me-1"></i><span class="fw-semibold">${p.codigo || 'S/C'}</span>
                        </div>
                        <div class="${p.isGeneric ? 'v2-quick-price-manual' : 'v2-quick-price'} my-1">
                            ${p.isGeneric ? 'Precio Manual' : formatCurrency(p.venta)}
                        </div>
                        <span class="badge ${stockBadgeClass}" style="font-size: 0.64rem;">${stockLabel}</span>
                    </div>
                    <div class="v2-quick-thumb flex-shrink-0">
                        ${thumbInner}
                        <button type="button" class="v2-quick-cam-btn ${hasVisual ? '' : 'always-visible'}" data-prod-id="${p.id}" title="${hasVisual ? 'Cambiar imagen o ícono' : 'Agregar imagen o ícono'}">
                            <i class="fas fa-camera"></i>
                        </button>
                    </div>
                </div>
            </div>
        `;
        fragment.appendChild(col);
    });
    elQuickProducts.innerHTML = '';
    elQuickProducts.appendChild(fragment);
    initPopoversIn(elQuickProducts);
    syncQuickCardsTicketBadges();
}

function syncQuickCardsTicketBadges() {
    if (!elQuickProducts) return;
    const qtyById = new Map();
    const qtyByParent = new Map();
    ticket.forEach(item => {
        if (item.isDeuda) return;
        const q = Number(item.cantidad) || 0;
        if (q <= 0) return;
        qtyById.set(item.id, (qtyById.get(item.id) || 0) + q);
        if (item.isGeneric && item.parentId) {
            qtyByParent.set(item.parentId, (qtyByParent.get(item.parentId) || 0) + q);
        }
    });

    elQuickProducts.querySelectorAll('.v2-quick-card').forEach(card => {
        const id = card.dataset.id;
        const parentId = card.dataset.parentId;
        const qty = (qtyById.get(id) || 0) + (qtyByParent.get(parentId) || 0);
        const badge = card.querySelector('.v2-in-ticket-badge');
        card.classList.toggle('in-ticket', qty > 0);
        if (badge) {
            if (qty > 0) {
                badge.textContent = `×${qty}`;
                badge.classList.remove('d-none');
            } else {
                badge.classList.add('d-none');
            }
        }
    });
}

// --- Imagen Rápida de Tarjetas de Venta Diaria ---
async function comprimirImagenPos(file, maxDim = 320) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('No se pudo leer la imagen.'));
        reader.onload = (ev) => {
            const img = new Image();
            img.onerror = () => reject(new Error('Formato de imagen inválido.'));
            img.onload = () => {
                const canvas = document.createElement('canvas');
                let w = img.width;
                let h = img.height;
                if (w > maxDim || h > maxDim) {
                    if (w >= h) { h = Math.round((h * maxDim) / w); w = maxDim; }
                    else { w = Math.round((w * maxDim) / h); h = maxDim; }
                }
                canvas.width = w;
                canvas.height = h;
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, w, h);
                ctx.drawImage(img, 0, 0, w, h);
                canvas.toBlob(
                    (blob) => {
                        if (blob) resolve(blob);
                        else reject(new Error('No se pudo comprimir la imagen.'));
                    },
                    'image/webp',
                    0.82
                );
            };
            img.src = ev.target.result;
        };
        reader.readAsDataURL(file);
    });
}

function actualizarPreviewModalImagen({ url = '', emoji = '' } = {}) {
    const box = document.getElementById('v2-img-preview-box');
    if (!box) return;
    if (url) {
        box.innerHTML = `<img src="${url}" alt="Vista previa" style="max-height: 126px; max-width: 90%; object-fit: contain; border-radius: 0.5rem;" onerror="this.parentElement.innerHTML='<span class=\\'text-danger small\\'>No se pudo cargar esa URL de imagen</span>'">`;
    } else if (emoji) {
        box.innerHTML = `<span style="font-size: 3.5rem; line-height: 1;">${emoji}</span>`;
    } else {
        box.innerHTML = `<span class="text-muted small">Sin imagen seleccionada</span>`;
    }
    document.querySelectorAll('#v2-img-emoji-palette .v2-emoji-btn').forEach(btn => {
        btn.classList.toggle('active', Boolean(emoji && btn.dataset.emoji === emoji));
    });
}

function abrirModalImagenRapida(productId) {
    const prod = productosPlanos.find(p => p.id === productId);
    if (!prod) return;
    imgModalProdTarget = prod;
    imgModalPendingFile = null;
    imgModalPendingEmoji = prod.iconoPos || '';

    const modalEl = document.getElementById('v2-modalImagenRapida');
    const lblNombre = document.getElementById('v2-img-modal-prod-nombre');
    const fileInput = document.getElementById('v2-img-file-input');
    const urlInput = document.getElementById('v2-img-url-input');
    const btnQuitar = document.getElementById('v2-img-btn-quitar');

    if (lblNombre) lblNombre.textContent = prod.parentNombre || prod.nombre || 'Producto';
    if (fileInput) fileInput.value = '';
    if (urlInput) urlInput.value = prod.imagenPos || '';
    if (btnQuitar) btnQuitar.disabled = !(prod.imagenPos || prod.iconoPos);

    if (prod.imagenCardUrl) {
        actualizarPreviewModalImagen({ url: prod.imagenCardUrl });
    } else if (prod.iconoPos) {
        actualizarPreviewModalImagen({ emoji: prod.iconoPos });
    } else {
        actualizarPreviewModalImagen({});
    }

    if (modalEl) {
        bootstrap.Modal.getOrCreateInstance(modalEl).show();
    }
}

async function guardarImagenRapida() {
    if (!imgModalProdTarget) return;
    const btnGuardar = document.getElementById('v2-img-btn-guardar');
    const urlInput = document.getElementById('v2-img-url-input');
    const docId = imgModalProdTarget.parentId || imgModalProdTarget.id;

    const origHtml = btnGuardar ? btnGuardar.innerHTML : '';
    if (btnGuardar) {
        btnGuardar.disabled = true;
        btnGuardar.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Guardando...';
    }

    try {
        let nuevaImagenPos = (urlInput?.value || '').trim();
        let nuevoIconoPos = imgModalPendingEmoji || '';

        if (imgModalPendingFile) {
            const blob = await comprimirImagenPos(imgModalPendingFile, 320);
            const path = `productos_pos/${docId}_${Date.now()}.webp`;
            const refObj = storageRef(storage, path);
            await uploadBytes(refObj, blob, { contentType: 'image/webp' });
            nuevaImagenPos = await getDownloadURL(refObj);
            nuevoIconoPos = '';
        } else if (nuevaImagenPos) {
            nuevoIconoPos = '';
        }

        await updateDocument('productos', docId, {
            imagenPos: nuevaImagenPos,
            iconoPos: nuevoIconoPos
        });

        // Actualizar caché en memoria inmediatamente
        const prodOrig = productos.find(p => p.id === docId);
        if (prodOrig) {
            prodOrig.imagenPos = nuevaImagenPos;
            prodOrig.iconoPos = nuevoIconoPos;
        }
        productosPlanos = aplanarProductos(productos);
        renderQuickAccessProducts();

        const modalEl = document.getElementById('v2-modalImagenRapida');
        if (modalEl) bootstrap.Modal.getInstance(modalEl)?.hide();
        showToast('Imagen de Venta Diaria actualizada.', 'fa-camera', '#198754');
    } catch (err) {
        console.error('Error guardando imagen rápida:', err);
        showToast('No se pudo guardar la imagen: ' + (err.message || err), 'fa-exclamation-triangle', '#dc3545');
    } finally {
        if (btnGuardar) {
            btnGuardar.disabled = false;
            btnGuardar.innerHTML = origHtml;
        }
    }
}

async function quitarImagenRapida() {
    if (!imgModalProdTarget) return;
    const docId = imgModalProdTarget.parentId || imgModalProdTarget.id;
    try {
        await updateDocument('productos', docId, { imagenPos: '', iconoPos: '' });
        const prodOrig = productos.find(p => p.id === docId);
        if (prodOrig) {
            prodOrig.imagenPos = '';
            prodOrig.iconoPos = '';
        }
        productosPlanos = aplanarProductos(productos);
        renderQuickAccessProducts();

        const modalEl = document.getElementById('v2-modalImagenRapida');
        if (modalEl) bootstrap.Modal.getInstance(modalEl)?.hide();
        showToast('Imagen personalizada quitada.', 'fa-check', '#6c757d');
    } catch (err) {
        console.error('Error quitando imagen rápida:', err);
        showToast('No se pudo quitar la imagen.', 'fa-exclamation-triangle', '#dc3545');
    }
}

// --- Buscador Ultra-Rápido O(1) + Consultor de Precios ---
function handleSearchInput(e) {
    selectedIndex = -1;
    const rawValue = e.target.value.trim();
    if (elClearSearch) elClearSearch.classList.toggle('d-none', !rawValue);

    if (searchDebounceV2) clearTimeout(searchDebounceV2);
    if (rawValue.length < 2) {
        disposePopoversIn(elSearchResults);
        elSearchResults.innerHTML = '';
        return;
    }

    searchDebounceV2 = setTimeout(() => renderSearchDropdown(rawValue), 90);
}

function renderSearchDropdown(rawValue) {
    const userInput = normalizeString(rawValue);
    disposePopoversIn(elSearchResults);
    elSearchResults.innerHTML = '';
    if (userInput.length < 2) return;

    const searchTerms = userInput.split(/\s+/).filter(Boolean);
    const matches = [];
    let totalMatches = 0;

    for (let i = 0; i < productosPlanos.length; i++) {
        const p = productosPlanos[i];
        const s = p._searchStr || '';
        let ok = true;
        for (let t = 0; t < searchTerms.length; t++) {
            if (!s.includes(searchTerms[t])) { ok = false; break; }
        }
        if (ok) {
            totalMatches++;
            if (matches.length < MAX_DROPDOWN_V2) matches.push(p);
        }
    }

    if (matches.length === 0) {
        elSearchResults.innerHTML = '<div class="list-group-item text-muted small">No se encontraron productos.</div>';
        return;
    }

    const fragment = document.createDocumentFragment();
    matches.forEach(p => {
        const row = document.createElement('div');
        row.className = 'list-group-item list-group-item-action py-2 px-3';
        row.style.cursor = 'pointer';
        row.dataset.id = p.id;
        const marcaTxt = p.marca ? `[${p.marca.toUpperCase()}]` : '';
        const cloudIcon = buildCloudIconV2(p, 'ms-1 me-1');
        const stockBadge = p.stock <= 0
            ? '<span class="badge bg-danger ms-1">Sin stock</span>'
            : `<span class="badge bg-light text-dark border ms-1">${p.stock} u.</span>`;
        row.innerHTML = `
            <div class="d-flex justify-content-between align-items-center gap-2">
                <div class="text-truncate">
                    <span class="fw-bold">${p.nombre}</span>${cloudIcon}
                    <small class="text-muted ms-1">(${p.codigo || 'S/C'}) ${marcaTxt}</small>
                </div>
                <div class="text-nowrap">
                    <strong class="text-primary">${p.isGeneric ? 'Precio Manual' : formatCurrency(p.venta)}</strong>${stockBadge}
                </div>
            </div>
        `;
        fragment.appendChild(row);
    });

    if (totalMatches > MAX_DROPDOWN_V2) {
        const notice = document.createElement('div');
        notice.className = 'list-group-item text-center small text-muted bg-light py-1';
        notice.textContent = `Mostrando ${MAX_DROPDOWN_V2} de ${totalMatches} coincidencias — seguí escribiendo para afinar`;
        fragment.appendChild(notice);
    }
    elSearchResults.appendChild(fragment);
    initPopoversIn(elSearchResults);
}

function mostrarConsultorPrecio(producto) {
    if (!elConsultorCard || !producto) return;
    disposePopoversIn(elConsultorCard);
    productoConsultadoActual = producto;
    const recargo = parseFloat(txtRecargoCredito?.value) || 10;
    const precioContado = Number(producto.venta) || 0;
    const precioCredito = Math.round(precioContado * (1 + recargo / 100));

    elConsultorCodigo.textContent = producto.codigo || 'S/C';
    elConsultorNombre.innerHTML = `${producto.nombre}${buildCloudIconV2(producto, 'ms-1')}`;
    elConsultorMeta.textContent = `${producto.marca ? capitalizeFirstLetter(producto.marca) : 'Sin Marca'} | ${producto.rubro ? capitalizeFirstLetter(producto.rubro) : 'Sin Rubro'} | Stock: ${producto.stock || 0} u.`;
    elConsultorPrecio.textContent = producto.isGeneric ? 'Manual' : formatCurrency(precioContado);
    elConsultorCredLabel.textContent = `CRÉDITO (+${recargo}%)`;
    elConsultorCredito.textContent = producto.isGeneric ? 'Manual' : formatCurrency(precioCredito);

    const imgUrl = (producto.imagenes && producto.imagenes[0]) || producto.imagenUrl || '';
    if (imgUrl) {
        elConsultorImg.src = imgUrl;
        elConsultorImg.classList.remove('d-none');
    } else {
        elConsultorImg.classList.add('d-none');
    }

    elConsultorCard.classList.remove('d-none');
    initPopoversIn(elConsultorCard);
    elSearch.value = '';
    disposePopoversIn(elSearchResults);
    elSearchResults.innerHTML = '';
    if (elClearSearch) elClearSearch.classList.add('d-none');
    elSearch.focus();
}

function procesarSeleccionProducto(productId) {
    const producto = productosPlanos.find(p => p.id === productId);
    if (!producto) return;
    if (elModoConsultor && elModoConsultor.checked) {
        mostrarConsultorPrecio(producto);
    } else {
        addProductToTicket(productId);
    }
}

// --- Gestión del Ticket ---
function addProductToTicket(productId) {
    const producto = productosPlanos.find(p => p.id === productId);
    if (!producto) return;

    if (producto.isGeneric) {
        genericProductToAdd = producto;
        if (genericPriceModalEl) {
            const old = bootstrap.Modal.getInstance(genericPriceModalEl);
            if (old) old.dispose();
            genericPriceModal = new bootstrap.Modal(genericPriceModalEl);
        }
        genericProductName.textContent = producto.nombre;
        const visualBox = document.getElementById('genericProductVisual');
        const metaBox = document.getElementById('genericProductMeta');
        if (visualBox) {
            const imgSrc = producto.imagenCardUrl || producto.imagenPos || producto.imagenUrl || (producto.imagenes && producto.imagenes[0]) || '';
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
            if (producto.marca) parts.push(capitalizeFirstLetter(producto.marca));
            metaBox.textContent = parts.join(' · ');
            metaBox.style.display = parts.length ? 'block' : 'none';
        }
        genericPriceInput.value = '';
        if (genericPriceModalEl) {
            genericPriceModalEl.addEventListener('shown.bs.modal', () => {
                genericPriceInput?.focus();
            }, { once: true });
        }
        setTimeout(() => genericPriceModal.show(), 40);
    } else {
        const existente = ticket.find(item => item.id === productId && !item.isGeneric && !item.isDeuda);
        if (existente) {
            existente.cantidad++;
            existente.total = existente.precio * existente.cantidad;
            showToast(`Actualizado: <strong>${existente.cantidad}x ${existente.nombre}</strong>`);
        } else {
            ticket.push({
                id: producto.id,
                parentId: producto.parentId || producto.id,
                isVariant: producto.isVariant || false,
                varianteCodigo: producto.varianteCodigo || null,
                codigo: producto.codigo || '',
                rubro: producto.rubro || '',
                marca: producto.marca || '',
                nombre: producto.nombre,
                precio: Number(producto.venta) || 0,
                costo: Number(producto.costo) || 0,
                cantidad: 1,
                total: Number(producto.venta) || 0,
                isGeneric: false,
                isDeuda: false
            });
            showToast(`Agregado: <strong>${producto.nombre}</strong>`);
        }
        renderTicket();
    }

    elSearch.value = '';
    disposePopoversIn(elSearchResults);
    elSearchResults.innerHTML = '';
    if (elClearSearch) elClearSearch.classList.add('d-none');
    elSearch.focus();
}

function calcularSubtotalYDescuento() {
    const bruto = ticket.reduce((sum, item) => sum + (Number(item.total) || 0), 0);
    const brutoProductos = ticket.filter(i => !i.isDeuda).reduce((sum, item) => sum + (Number(item.total) || 0), 0);
    let montoDesc = 0;
    if (descuentoTicket.tipo === 'porcentaje' && descuentoTicket.valor > 0) {
        montoDesc = Math.round(brutoProductos * (descuentoTicket.valor / 100));
    } else if (descuentoTicket.tipo === 'fijo' && descuentoTicket.valor > 0) {
        montoDesc = Math.min(brutoProductos, Math.round(descuentoTicket.valor));
    }
    return { bruto, montoDesc, neto: Math.max(0, bruto - montoDesc) };
}

function renderTicket() {
    if (!elTicketItems) return;
    disposePopoversIn(elTicketItems);

    const { bruto, montoDesc, neto } = calcularSubtotalYDescuento();
    totalVentaBase = neto;

    const totalUnidades = ticket.reduce((acc, i) => acc + (i.isDeuda ? 1 : (Number(i.cantidad) || 0)), 0);
    if (elTicketCount) elTicketCount.textContent = `${totalUnidades} ${totalUnidades === 1 ? 'ítem' : 'ítems'}`;

    if (ticket.length === 0) {
        elTicketItems.innerHTML = `
            <div class="text-center text-muted py-5 small">
                <i class="fas fa-barcode fa-2x opacity-25 mb-2 d-block"></i>
                Escanea un producto o elige de Venta Diaria
            </div>`;
        descuentoTicket = { tipo: 'ninguno', valor: 0 };
    } else {
        let html = '';
        ticket.forEach((item, index) => {
            const prodRef = productosPlanos.find(p => p.id === item.id);
            const webStockErr = prodRef && prodRef.publicarEnWeb && item.cantidad > prodRef.stock;
            const cloudIconTicket = buildCloudIconV2(prodRef, 'ms-1');
            html += `
                <div class="v2-ticket-row ${webStockErr ? 'border-danger bg-danger bg-opacity-10' : ''}" data-index="${index}">
                    <div class="d-flex justify-content-between align-items-start gap-2">
                        <div class="overflow-hidden flex-grow-1">
                            <div class="fw-bold text-dark small text-truncate" title="${item.nombre}">
                                ${item.isDeuda ? '<i class="fas fa-file-invoice-dollar text-warning me-1"></i>' : ''}${item.nombre}${cloudIconTicket}
                            </div>
                            <div class="d-flex align-items-center gap-2 mt-1">
                                ${item.isDeuda ? '<span class="badge bg-warning-subtle text-dark">Abono Cta. Cte.</span>' : `
                                    <div class="v2-qty-stepper">
                                        <button class="v2-qty-btn v2-btn-qty-minus" data-index="${index}" type="button" title="Restar 1"><i class="fas fa-minus"></i></button>
                                        <input type="number" class="v2-qty-input" data-index="${index}" value="${item.cantidad}" min="1" inputmode="numeric">
                                        <button class="v2-qty-btn v2-btn-qty-plus" data-index="${index}" type="button" title="Sumar 1"><i class="fas fa-plus"></i></button>
                                    </div>
                                    <span class="small text-muted">x ${formatCurrency(item.precio)}</span>
                                    <button type="button" class="v2-ticket-edit-btn v2-btn-edit-price" data-index="${index}" title="Editar precio o producto"><i class="fas fa-pen"></i></button>
                                `}
                            </div>
                            ${webStockErr ? `<div class="text-danger fw-bold mt-1" style="font-size:0.7rem;"><i class="fas fa-exclamation-triangle me-1"></i>Stock Web insuficiente (Disp: ${prodRef.stock})</div>` : ''}
                        </div>
                        <div class="text-end flex-shrink-0">
                            <div class="fw-bold text-dark">${formatCurrency(item.total)}</div>
                            <button type="button" class="btn btn-link btn-sm p-0 text-danger v2-btn-remove" data-index="${index}" title="Quitar"><i class="fas fa-trash-alt fa-xs"></i></button>
                        </div>
                    </div>
                </div>
            `;
        });
        elTicketItems.innerHTML = html;
        initPopoversIn(elTicketItems);
    }
    syncQuickCardsTicketBadges();

    if (elBadgeDesc) {
        if (montoDesc > 0) {
            const labelDesc = descuentoTicket.tipo === 'porcentaje' ? `-${descuentoTicket.valor}%` : `-${formatCurrency(montoDesc)}`;
            elBadgeDesc.innerHTML = `<i class="fas fa-tag me-1"></i>Dto. ${labelDesc} (-${formatCurrency(montoDesc)}) <i class="fas fa-times ms-1" style="cursor:pointer;" id="v2-quitar-desc" title="Quitar descuento"></i>`;
            elBadgeDesc.classList.remove('d-none');
            if (elSubtotalInfo) elSubtotalInfo.textContent = `Subtotal: ${formatCurrency(bruto)}`;
        } else {
            elBadgeDesc.classList.add('d-none');
            if (elSubtotalInfo) elSubtotalInfo.textContent = 'Total a cobrar';
        }
    }

    updateTotalsAndPayButtons();
    actualizarVueltoDisplay();
}

function updateTotalsAndPayButtons() {
    const recargo = (parseFloat(txtRecargoCredito?.value) || 0) / 100;
    const montoCredManual = parseFloat(txtCredito?.value) || 0;
    const totalConRecargoManual = totalVentaBase + Math.round(montoCredManual * recargo);
    const totalCreditoCompleto = Math.round(totalVentaBase * (1 + recargo));

    if (elTotalVenta) elTotalVenta.textContent = formatCurrency(totalConRecargoManual);
    if (lblContado) lblContado.textContent = formatCurrency(totalVentaBase);
    if (lblTransferencia) lblTransferencia.textContent = formatCurrency(totalVentaBase);
    if (lblDebito) lblDebito.textContent = formatCurrency(totalVentaBase);
    if (lblQR) lblQR.textContent = formatCurrency(totalVentaBase);
    if (lblCredito) lblCredito.textContent = formatCurrency(totalCreditoCompleto);
    if (lblACuenta) lblACuenta.textContent = formatCurrency(totalVentaBase);

    const hasItems = ticket.length > 0 && totalVentaBase > 0;
    const hasStockIssues = ticket.some(item => {
        const p = productosPlanos.find(x => x.id === item.id);
        return p && p.publicarEnWeb && item.cantidad > p.stock;
    });
    const isCliRegistrado = clienteSeleccionado && clienteSeleccionado.nombre !== 'Consumidor Final';

    [btnContado, btnTransferencia, btnDebito, btnQR, btnCredito].forEach(b => {
        if (b) b.disabled = !hasItems || hasStockIssues;
    });
    if (btnACuenta) btnACuenta.disabled = !hasItems || hasStockIssues || !isCliRegistrado;
    if (badgeACuentaEstado) {
        badgeACuentaEstado.textContent = isCliRegistrado ? 'Disponible' : 'Req. Cli';
        badgeACuentaEstado.className = isCliRegistrado ? 'badge bg-success text-white' : 'badge bg-light text-dark';
    }

    checkPagoMixto();
}

function checkPagoMixto() {
    const mCont = parseFloat(txtContado?.value) || 0;
    const mTrans = parseFloat(txtTransferencia?.value) || 0;
    const mDeb = parseFloat(txtDebito?.value) || 0;
    const mQR = parseFloat(txtQR?.value) || 0;
    const mCred = parseFloat(txtCredito?.value) || 0;
    const mACta = parseFloat(txtACuenta?.value) || 0;

    const recargo = (parseFloat(txtRecargoCredito?.value) || 0) / 100;
    const mCredRec = Math.round(mCred * (1 + recargo));
    const totalEsperado = totalVentaBase + Math.round(mCred * recargo);
    const totalPagado = mCont + mTrans + mDeb + mQR + mCredRec + mACta;
    const restante = Math.max(0, totalEsperado - totalPagado);

    const isCliInvalid = mACta > 0 && (!clienteSeleccionado || clienteSeleccionado.nombre === 'Consumidor Final');
    if (txtACuentaHelp) txtACuentaHelp.style.display = isCliInvalid ? 'block' : 'none';

    if (elRestanteMixto) {
        elRestanteMixto.textContent = formatCurrency(restante);
        elRestanteMixto.className = restante === 0 && totalEsperado > 0 ? 'text-success fw-bold' : 'text-danger fw-bold';
    }

    const hasStockIssues = ticket.some(item => {
        const p = productosPlanos.find(x => x.id === item.id);
        return p && p.publicarEnWeb && item.cantidad > p.stock;
    });

    if (btnFinalizarVenta) {
        btnFinalizarVenta.disabled = !(totalPagado >= totalEsperado && totalEsperado > 0 && !hasStockIssues && !isCliInvalid);
    }
}

// --- Tickets en Espera (Multi-Carrito F8) ---
function pausarTicketActual() {
    if (ticket.length === 0) {
        if (ticketsEnEspera.length > 0) {
            retomarTicketEnEspera(ticketsEnEspera[0].id);
        } else {
            showToast('No hay productos en el ticket actual para poner en espera.', 'fa-info-circle', '#0dcaf0');
        }
        return;
    }

    const labelCli = clienteSeleccionado?.nombre !== 'Consumidor Final'
        ? clienteSeleccionado.nombre.split(' ')[0]
        : `Espera #${ticketsEnEspera.length + 1}`;

    ticketsEnEspera.push({
        id: Date.now().toString(),
        label: labelCli,
        cliente: { ...clienteSeleccionado },
        items: JSON.parse(JSON.stringify(ticket)),
        descuento: { ...descuentoTicket },
        total: totalVentaBase
    });

    resetVentas2(false);
    renderHoldTabs();
    showToast(`Ticket puesto en espera (${labelCli}). Podés atender al siguiente cliente.`, 'fa-pause-circle', '#f6c23e');
}

function retomarTicketEnEspera(holdId) {
    const idx = ticketsEnEspera.findIndex(h => h.id === holdId);
    if (idx === -1) return;

    // Si el ticket actual también tiene ítems, lo guardamos automáticamente en espera para no perderlo
    if (ticket.length > 0) {
        const currentLabel = clienteSeleccionado?.nombre !== 'Consumidor Final'
            ? clienteSeleccionado.nombre.split(' ')[0]
            : `Espera #${ticketsEnEspera.length + 1}`;
        ticketsEnEspera.push({
            id: (Date.now() + 1).toString(),
            label: currentLabel,
            cliente: { ...clienteSeleccionado },
            items: JSON.parse(JSON.stringify(ticket)),
            descuento: { ...descuentoTicket },
            total: totalVentaBase
        });
    }

    const [restored] = ticketsEnEspera.splice(idx, 1);
    ticket = restored.items;
    descuentoTicket = restored.descuento || { tipo: 'ninguno', valor: 0 };
    seleccionarCliente(restored.cliente);
    renderTicket();
    renderHoldTabs();
    showToast(`Retomaste el ticket de "${restored.label}".`, 'fa-play-circle', '#198754');
    elSearch?.focus();
}

function renderHoldTabs() {
    if (!elHoldTabs) return;
    let html = `<span class="badge bg-primary-subtle text-primary border border-primary-subtle v2-hold-pill px-3 py-2"><i class="fas fa-shopping-cart me-1"></i>Ticket Actual</span>`;
    ticketsEnEspera.forEach(h => {
        html += `
            <button type="button" class="btn btn-sm btn-warning text-dark v2-hold-pill px-3 py-1 v2-btn-resume-hold shadow-sm" data-hold-id="${h.id}" title="Clic para retomar este ticket">
                <i class="fas fa-pause me-1"></i>${h.label} (${h.items.length}) · ${formatCurrency(h.total)}
            </button>
        `;
    });
    elHoldTabs.innerHTML = html;
}

// --- Calculadora de Vuelto (F9) ---
function syncBilletesUI() {
    const cont = document.getElementById('v2-billetes-rapidos');
    if (!cont) return;
    cont.querySelectorAll('button[data-billete]').forEach(btn => {
        const val = btn.dataset.billete;
        const count = billetesConteo[val] || 0;
        const badge = btn.querySelector('.v2-bill-badge');
        btn.classList.toggle('active', count > 0);
        if (badge) {
            if (count > 0) {
                badge.textContent = `×${count}`;
                badge.classList.remove('d-none');
            } else {
                badge.classList.add('d-none');
            }
        }
    });
}

function limpiarCalculadoraVuelto() {
    billetesConteo = {};
    if (elInputPagaCon) elInputPagaCon.value = '';
    syncBilletesUI();
    actualizarVueltoDisplay();
}

function actualizarVueltoDisplay() {
    if (!elVueltoDisplay || !elInputPagaCon) return;
    const pagaCon = parseFloat(elInputPagaCon.value) || 0;
    const vuelto = pagaCon - totalVentaBase;
    if (pagaCon <= 0) {
        elVueltoDisplay.textContent = '$0';
        elVueltoDisplay.className = 'fs-5 fw-bold text-muted';
    } else if (vuelto < 0) {
        elVueltoDisplay.textContent = `Faltan ${formatCurrency(Math.abs(vuelto))}`;
        elVueltoDisplay.className = 'fs-6 fw-bold text-danger';
    } else {
        elVueltoDisplay.textContent = formatCurrency(vuelto);
        elVueltoDisplay.className = 'fs-5 fw-bold text-success';
    }
}

// --- Descuento Rápido ---
async function abrirDialogoDescuento() {
    if (ticket.length === 0) {
        showToast('Agrega productos al ticket primero.', 'fa-info-circle', '#0dcaf0');
        return;
    }
    const val = await showInputModal(
        'Aplicar Descuento Rápido',
        'Ingresá un porcentaje con <code>%</code> (ej: <strong>10%</strong>) o un monto fijo en pesos (ej: <strong>500</strong>). Ingresá <strong>0</strong> para quitar:',
        {
            placeholder: 'Ej: 10% o 500',
            defaultValue: descuentoTicket.tipo === 'porcentaje' ? `${descuentoTicket.valor}%` : (descuentoTicket.valor || ''),
            confirmText: 'Aplicar Descuento'
        }
    );
    if (val === null) return;
    const trimmed = val.trim();
    if (!trimmed || trimmed === '0' || trimmed === '0%') {
        descuentoTicket = { tipo: 'ninguno', valor: 0 };
    } else if (trimmed.endsWith('%')) {
        const pct = Math.min(99, Math.max(0, parseFloat(trimmed.replace('%', '')) || 0));
        descuentoTicket = pct > 0 ? { tipo: 'porcentaje', valor: pct } : { tipo: 'ninguno', valor: 0 };
    } else {
        const fijo = Math.max(0, parseFloat(trimmed) || 0);
        descuentoTicket = fijo > 0 ? { tipo: 'fijo', valor: fijo } : { tipo: 'ninguno', valor: 0 };
    }
    renderTicket();
}

// --- Selector de Clientes ---
function seleccionarCliente(cli) {
    if (!cli || cli.nombre === 'Consumidor Final') {
        clienteSeleccionado = { id: null, nombre: 'Consumidor Final', cuit: '99999999999', condicionIva: 'Consumidor Final', condicionIvaId: 5, domicilio: '', saldoDeudor: 0, puntos: 0 };
    } else {
        clienteSeleccionado = { ...cli };
    }

    const isCF = !clienteSeleccionado.id || clienteSeleccionado.nombre === 'Consumidor Final';
    if (elCliNombre) elCliNombre.textContent = clienteSeleccionado.nombre;
    if (elCliAvatar) {
        const iniciales = clienteSeleccionado.nombre.split(' ').slice(0, 2).map(w => w[0] || '').join('').toUpperCase() || 'CF';
        elCliAvatar.textContent = isCF ? 'CF' : iniciales;
        elCliAvatar.className = `rounded-circle ${isCF ? 'bg-secondary' : 'bg-primary'} text-white d-flex align-items-center justify-content-center fw-bold me-2 flex-shrink-0`;
    }
    const saldo = Number(clienteSeleccionado.saldoDeudor) || 0;
    if (elCliSaldo) {
        if (isCF) {
            elCliSaldo.textContent = 'Sin cuenta';
            elCliSaldo.className = 'badge bg-secondary-subtle text-secondary';
        } else if (saldo > 0) {
            elCliSaldo.textContent = `Debe ${formatCurrency(saldo)}`;
            elCliSaldo.className = 'badge bg-danger text-white';
        } else {
            elCliSaldo.textContent = 'Al día';
            elCliSaldo.className = 'badge bg-success-subtle text-success';
        }
    }
    if (elCliExtra) {
        if (isCF) {
            elCliExtra.textContent = 'Venta general al público';
        } else {
            const parts = [];
            if (clienteSeleccionado.cuit && clienteSeleccionado.cuit !== '99999999999') parts.push(`CUIT/DNI: ${clienteSeleccionado.cuit}`);
            if (clienteSeleccionado.condicionIva) parts.push(clienteSeleccionado.condicionIva);
            if (clienteSeleccionado.puntos > 0) parts.push(`${clienteSeleccionado.puntos} pts`);
            elCliExtra.textContent = parts.join(' · ') || 'Cliente registrado';
        }
    }
    if (elBtnDeuda) elBtnDeuda.style.display = (!isCF && saldo > 0) ? 'inline-block' : 'none';
    if (elBtnEditCli) elBtnEditCli.style.display = !isCF ? 'inline-block' : 'none';
    if (elBtnDeselectCli) elBtnDeselectCli.style.display = !isCF ? 'inline-block' : 'none';

    updateTotalsAndPayButtons();
}

function handleClienteSearchInput() {
    clienteSelectedIndex = -1;
    const raw = elClienteSearch.value.trim();
    if (elBtnLimpiarCliente) elBtnLimpiarCliente.classList.toggle('d-none', !raw);
    if (!raw) {
        elClienteResults.style.display = 'none';
        return;
    }
    const qNorm = normalizeString(raw);
    const matches = clientes.filter(c => {
        const s = normalizeString(`${c.nombre || ''} ${c.cuit || ''} ${c.telefono || ''}`);
        return s.includes(qNorm);
    }).slice(0, 15);

    if (matches.length === 0) {
        elClienteResults.innerHTML = `<div class="list-group-item small text-muted text-center">Sin resultados</div>`;
    } else {
        elClienteResults.innerHTML = matches.map(c => `
            <a href="#" class="list-group-item list-group-item-action py-2 px-3 small v2-cli-item" data-id="${c.id}">
                <div class="d-flex justify-content-between align-items-center">
                    <strong class="text-dark">${c.nombre}</strong>
                    ${(c.saldoDeudor || 0) > 0 ? `<span class="badge bg-danger-subtle text-danger">Debe ${formatCurrency(c.saldoDeudor)}</span>` : ''}
                </div>
                <div class="text-muted" style="font-size:0.72rem;">${c.cuit || 'S/D'} ${c.telefono ? '· ' + c.telefono : ''}</div>
            </a>
        `).join('');
    }
    elClienteResults.style.display = 'block';
}

// --- Cobro Rápido (1 Clic / Teclas F1, F2, F3, F4, F6, F7) ---
async function handlePagoRapido(metodo) {
    if (ticket.length === 0 || totalVentaBase <= 0) return;

    txtContado.value = 0;
    txtTransferencia.value = 0;
    txtDebito.value = 0;
    txtQR.value = 0;
    txtCredito.value = 0;
    txtACuenta.value = 0;

    if (metodo === 'contado') txtContado.value = totalVentaBase;
    else if (metodo === 'transferencia') txtTransferencia.value = totalVentaBase;
    else if (metodo === 'debito') txtDebito.value = totalVentaBase;
    else if (metodo === 'qr') txtQR.value = totalVentaBase;
    else if (metodo === 'credito') txtCredito.value = totalVentaBase;
    else if (metodo === 'a_cuenta') txtACuenta.value = totalVentaBase;

    await finalizarVentaV2();
}

// --- Finalizar Venta (Transacción Atómica + Kardex + ARCA + QR Separado) ---
async function finalizarVentaV2() {
    if (!haySesionActiva()) {
        await showAlertModal('Operación denegada: No hay una sesión de caja abierta.', 'Caja Cerrada');
        return;
    }
    if (ticket.length === 0) {
        showToast('No hay productos en el ticket.', 'fa-exclamation-triangle', '#f6c23e');
        return;
    }
    if (!navigator.onLine) {
        await showAlertModal('<b>Modo Offline Activo:</b><br>No se pueden finalizar ventas sin conexión a internet.', 'Sin Conexión');
        return;
    }

    const appConfig = getAppConfig();
    const arcaConfig = appConfig.arca?.autoFacturar || {};
    const mCont = parseFloat(txtContado.value) || 0;
    const mTrans = parseFloat(txtTransferencia.value) || 0;
    const mDeb = parseFloat(txtDebito.value) || 0;
    const mQR = parseFloat(txtQR.value) || 0;
    const mCred = parseFloat(txtCredito.value) || 0;
    const mACta = parseFloat(txtACuenta.value) || 0;
    const recargoPct = parseFloat(txtRecargoCredito.value) || 0;
    const recargo = recargoPct / 100;
    const mCredConRecargo = Math.round(mCred * (1 + recargo));
    const totalConRecargo = totalVentaBase + Math.round(mCred * recargo);

    const itemDeuda = ticket.find(i => i.isDeuda);
    const montoDeudaCobrada = itemDeuda ? (parseFloat(itemDeuda.total) || 0) : 0;
    const tieneProductosFacturables = ticket.some(i => !i.isDeuda);

    const autoFacturar = tieneProductosFacturables && (
        (mCont > 0 && arcaConfig.contado) ||
        (mTrans > 0 && arcaConfig.transferencia) ||
        (mDeb > 0 && arcaConfig.debito) ||
        (mQR > 0 && (arcaConfig.qr !== undefined ? arcaConfig.qr : arcaConfig.debito)) ||
        (mCredConRecargo > 0 && arcaConfig.credito)
    );

    if (mACta > 0) {
        if (!clienteSeleccionado || clienteSeleccionado.nombre === 'Consumidor Final') {
            showToast('Para vender "A cuenta" seleccioná un cliente registrado.', 'fa-user-tag', '#dc3545');
            return;
        }
        const saldoActual = Number(clienteSeleccionado.saldoDeudor || 0);
        const limite = clienteSeleccionado.limiteCredito !== undefined && clienteSeleccionado.limiteCredito !== '' ? Number(clienteSeleccionado.limiteCredito) : 50000;
        if (saldoActual + mACta > limite) {
            const ok = await showConfirmationModal(
                `El cliente <strong>${clienteSeleccionado.nombre}</strong> superará su límite de crédito (${formatCurrency(limite)}).<br>Saldo proyectado: <strong class="text-danger">${formatCurrency(saldoActual + mACta)}</strong>.<br><br>¿Deseás autorizar esta venta fiada de todas formas?`,
                'Límite de Crédito Excedido'
            );
            if (!ok) return;
        }
    }

    const loyaltyConfig = appConfig.loyalty || { enabled: false, percentage: 1, expirationEnabled: false, expirationDays: 180 };
    const loyaltyPercentage = loyaltyConfig.enabled ? (loyaltyConfig.percentage || 0) : 0;

    // Prorrateo de descuento del ticket sobre los productos (si hubo descuento)
    const { bruto, montoDesc } = calcularSubtotalYDescuento();
    const brutoProductos = ticket.filter(i => !i.isDeuda).reduce((s, i) => s + (Number(i.total) || 0), 0);
    const factorDescuento = (montoDesc > 0 && brutoProductos > 0) ? ((brutoProductos - montoDesc) / brutoProductos) : 1;

    // Mostrar modal paso a paso en lugar del spinner gris
    startCheckoutProcessUIV2(totalConRecargo, autoFacturar);

    let ventaData = null;

    try {
        await runTransaction(db, async (transaction) => {
            const counterRef = doc(db, 'counters', 'ventas');
            const itemsNoGenericos = ticket.filter(item => !item.isGeneric && !item.isDeuda);
            const productRefs = itemsNoGenericos.map(item => doc(db, 'productos', item.parentId || item.id));
            let clienteRef = (clienteSeleccionado && clienteSeleccionado.id && clienteSeleccionado.nombre !== 'Consumidor Final')
                ? doc(db, 'clientes', clienteSeleccionado.id) : null;

            const reads = [transaction.get(counterRef), ...productRefs.map(r => transaction.get(r))];
            if (clienteRef) reads.push(transaction.get(clienteRef));
            const results = await Promise.all(reads);

            const counterDoc = results[0];
            let ticketNumber = 1;
            if (counterDoc.exists()) {
                ticketNumber = counterDoc.data().lastTicketNumber + 1;
                transaction.update(counterRef, { lastTicketNumber: ticketNumber });
            } else {
                transaction.set(counterRef, { lastTicketNumber: 1 });
            }

            const productDocs = results.slice(1, 1 + productRefs.length);
            const productsToUpdate = [];
            const stockResultanteMap = new Map();

            itemsNoGenericos.forEach((item, idx) => {
                const pDoc = productDocs[idx];
                if (!pDoc.exists()) throw new Error(`El producto "${item.nombre}" ya no existe.`);
                const data = pDoc.data();
                let newData = {};
                if (item.isVariant) {
                    const varArr = data.variantes || [];
                    const vIdx = varArr.findIndex(v => v.codigo === item.varianteCodigo);
                    if (vIdx > -1) varArr[vIdx].stock = (varArr[vIdx].stock || 0) - item.cantidad;
                    newData = { variantes: varArr, stock: (data.stock || 0) - item.cantidad };
                } else {
                    newData = { stock: (data.stock || 0) - item.cantidad };
                }
                productsToUpdate.push({ ref: productRefs[idx], newData });
                stockResultanteMap.set(item.parentId || item.id, newData.stock);
            });

            productsToUpdate.forEach(p => transaction.update(p.ref, p.newData));
            updateCheckoutStepV2('v2-step-stock', 'success');
            updateCheckoutStepV2('v2-step-caja', 'pending');

            const clienteDoc = clienteRef ? results[results.length - 1] : null;
            const productosParaGuardar = ticket.map(item => {
                const precioFinalUnit = item.isDeuda ? item.precio : Math.round(item.precio * factorDescuento * 100) / 100;
                if (item.isGeneric && !item.isDeuda) {
                    const margen = (item.genericProfitMargin || 70) / 100;
                    return { ...item, precio: precioFinalUnit, costo: precioFinalUnit / (1 + margen) };
                }
                if (item.isDeuda) return { ...item, costo: item.precio };
                return { ...item, precio: precioFinalUnit };
            });

            const gananciaTotal = productosParaGuardar.reduce((sum, i) => sum + ((i.precio - i.costo) * i.cantidad), 0);
            const vendedorProfile = getActiveUserProfile();
            const vendedorInfo = vendedorProfile
                ? { email: vendedorProfile.email, nombre: vendedorProfile.displayName || vendedorProfile.email.split('@')[0] }
                : { email: 'desconocido', nombre: 'Desconocido' };

            const nuevaVenta = {
                estado: 'finalizada',
                sesionCajaId: getSesionActivaId(),
                fecha: getTodayDate(),
                timestamp: getFormattedDateTime(),
                ticketId: ticketNumber,
                cliente: clienteSeleccionado,
                vendedor: vendedorInfo,
                facturadoEnArca: false,
                arcaData: null,
                montoDeudaCobrada,
                descuentoAplicado: montoDesc,
                productos: productosParaGuardar.map(item => {
                    const pRef = productosPlanos.find(p => p.id === item.id)
                        || (item.parentId ? productosPlanos.find(p => p.id === item.parentId) : null)
                        || (item.parentId ? productos.find(p => p.id === item.parentId) : null);
                    const rubroReal = item.isDeuda
                        ? 'Cuenta Corriente'
                        : (item.rubro || pRef?.rubro || 'Desconocido');
                    const marcaReal = item.isDeuda
                        ? 'Cobro Deuda'
                        : (item.marca || pRef?.marca || 'Desconocido');
                    return {
                        id: item.parentId || item.id,
                        codigo: item.varianteCodigo || item.codigo || pRef?.codigo || '',
                        varianteCodigo: item.varianteCodigo || null,
                        isVariant: item.isVariant || false,
                        isDeuda: item.isDeuda || false,
                        nombre: item.nombre,
                        precio: item.precio,
                        costo: item.costo,
                        cantidad: item.cantidad,
                        rubro: rubroReal,
                        marca: marcaReal
                    };
                }),
                pagos: {
                    contado: mCont,
                    transferencia: mTrans,
                    debito: mDeb,
                    qr: mQR,
                    credito: mCredConRecargo,
                    a_cuenta: mACta,
                    recargoCredito: recargoPct
                },
                total: totalConRecargo,
                ganancia: gananciaTotal
            };

            if (clienteRef && clienteDoc && clienteDoc.exists()) {
                const cData = clienteDoc.data();
                const updates = {};
                const baseLoyalty = Math.max(0, totalConRecargo - montoDeudaCobrada);
                const puntosGanados = Math.floor(baseLoyalty * (loyaltyPercentage / 100));
                const puntosTotalSnapshot = (cData.puntos || 0) + puntosGanados;
                updates.puntos = puntosTotalSnapshot;
                updates.lastLoyaltyActivity = serverTimestamp();

                if (mACta > 0 || montoDeudaCobrada > 0) {
                    const nuevoSaldo = Math.max(0, (cData.saldoDeudor || 0) - montoDeudaCobrada + mACta);
                    updates.saldoDeudor = nuevoSaldo;
                    nuevaVenta.saldoDeudorSnapshot = nuevoSaldo;
                }
                transaction.update(clienteRef, updates);
                nuevaVenta.loyalty = { puntosGanados, puntosTotalSnapshot };
            }

            const newVentaRef = doc(collection(db, 'ventas'));
            transaction.set(newVentaRef, nuevaVenta);

            // Kardex en productos_logs
            const vEmail = vendedorInfo.email || 'Sistema';
            const vNom = vendedorInfo.nombre || vEmail.split('@')[0];
            const vAv = vendedorProfile?.photoURL || `https://ui-avatars.com/api/?name=${encodeURIComponent(vNom)}&background=random`;
            const cliNom = clienteSeleccionado?.nombre || 'Consumidor Final';

            nuevaVenta.productos.forEach(item => {
                if (item.isDeuda || item.isGeneric || !item.id) return;
                const logRef = doc(collection(db, 'productos_logs'));
                const cant = Number(item.cantidad) || 1;
                const payload = {
                    productoId: item.id,
                    productoNombre: item.nombre || 'Producto',
                    accion: 'venta',
                    detalles: `Ticket #${ticketNumber} | Cliente: ${cliNom} | ${cant} x ${formatCurrency(item.precio)}`,
                    deltaStock: -cant,
                    ticketId: ticketNumber,
                    clienteNombre: cliNom,
                    precioUnitario: item.precio,
                    usuario: vEmail,
                    userName: vNom,
                    userAvatar: vAv,
                    fecha: new Date()
                };
                if (stockResultanteMap.has(item.id)) payload.stockResultante = stockResultanteMap.get(item.id);
                transaction.set(logRef, payload);
            });

            if (montoDeudaCobrada > 0 && clienteSeleccionado?.id) {
                const movRef = doc(collection(db, 'cuentas_corrientes_movimientos'));
                transaction.set(movRef, {
                    clienteId: clienteSeleccionado.id,
                    clienteNombre: clienteSeleccionado.nombre,
                    tipo: 'abono',
                    monto: -montoDeudaCobrada,
                    ticketId: ticketNumber,
                    ventaDocId: newVentaRef.id,
                    fecha: getTodayDate(),
                    timestamp: getFormattedDateTime(),
                    vendedor: vNom,
                    concepto: `Cobro Deuda en Ticket #${ticketNumber}`
                });
            }
            if (mACta > 0 && clienteSeleccionado?.id) {
                const movRef = doc(collection(db, 'cuentas_corrientes_movimientos'));
                transaction.set(movRef, {
                    clienteId: clienteSeleccionado.id,
                    clienteNombre: clienteSeleccionado.nombre,
                    tipo: 'cargo',
                    monto: mACta,
                    ticketId: ticketNumber,
                    ventaDocId: newVentaRef.id,
                    fecha: getTodayDate(),
                    timestamp: getFormattedDateTime(),
                    vendedor: vNom,
                    concepto: `Venta #${ticketNumber} (A cuenta)`
                });
            }

            ventaData = { id: ticketNumber, data: nuevaVenta, docId: newVentaRef.id };
        });

        updateCheckoutStepV2('v2-step-caja', 'success');

        if (autoFacturar && ventaData) {
            updateCheckoutStepV2('v2-step-afip', 'pending');
            const res = await facturarEnArca(ventaData.data);
            if (res.success) {
                updateCheckoutStepV2('v2-step-afip', 'success');
                updateCheckoutStepV2('v2-step-cae', 'pending');
                await marcarVentaFacturada(ventaData.docId, res.data);
                ventaData.data.facturadoEnArca = true;
                ventaData.data.arcaData = res.data;
                updateCheckoutStepV2('v2-step-cae', 'success');
            } else {
                updateCheckoutStepV2('v2-step-afip', 'error');
                updateCheckoutStepV2('v2-step-cae', 'error');
                showToast('Venta guardada, pero falló auto-facturación ARCA: ' + res.error, 'fa-exclamation-triangle', '#dc3545');
            }
        }

        await new Promise(r => setTimeout(r, 380));
        setCheckoutSuccessUIV2(ventaData.data, ventaData.docId);
        resetVentas2(false);
    } catch (error) {
        const modalEl = document.getElementById('confirmacionVentaModal');
        if (modalEl) {
            modalEl.removeAttribute('data-bs-backdrop');
            modalEl.removeAttribute('data-bs-keyboard');
            bootstrap.Modal.getInstance(modalEl)?.hide();
        }
        console.error('Error al finalizar venta en Ventas 2:', error);
        await showAlertModal('Error al guardar la venta: ' + (error.message || error), 'Error');
    }
}

function startCheckoutProcessUIV2(montoTotal, willInvoiceARCA) {
    const modalEl = document.getElementById('confirmacionVentaModal');
    if (!modalEl) return;

    const modalBody = modalEl.querySelector('.modal-body');
    const modalFooter = modalEl.querySelector('.modal-footer');
    const modalHeader = modalEl.querySelector('.modal-header');

    if (modalHeader) modalHeader.style.display = 'none';
    if (modalFooter) modalFooter.style.display = 'none';

    const modalContent = modalEl.querySelector('.modal-content');
    if (modalContent) {
        modalContent.style.borderRadius = '1.5rem';
        modalContent.style.border = 'none';
        modalContent.style.boxShadow = '0 15px 35px rgba(0,0,0,0.15)';
    }

    modalEl.setAttribute('data-bs-backdrop', 'static');
    modalEl.setAttribute('data-bs-keyboard', 'false');

    modalBody.innerHTML = `
        <div id="v2-checkout-processing-ui" class="text-center py-5 animate-fade-in">
            <div class="mb-4">
                <div class="spinner-border text-primary" style="width: 3.5rem; height: 3.5rem; border-width: 0.35rem;" role="status"></div>
            </div>
            <h4 class="fw-bold text-gray-800 mb-2">Procesando Venta</h4>
            <h2 class="display-4 fw-bold text-primary mb-4">${formatCurrency(montoTotal)}</h2>
            
            <div class="text-start bg-light p-4 rounded-4 mx-auto border border-light" style="max-width: 400px;">
                <div class="checkout-step" id="v2-step-stock" style="margin-bottom: 15px; display: flex; align-items: center; font-size: 1.05rem; color: #495057;">
                    <div class="step-icon" style="width: 30px; text-align: center; margin-right: 15px;"><div class="spinner-border spinner-border-sm text-primary" role="status"></div></div>
                    <div class="step-text fw-medium">Preparando ticket y stock...</div>
                </div>
                <div class="checkout-step" id="v2-step-caja" style="margin-bottom: ${willInvoiceARCA ? '15px' : '0'}; display: flex; align-items: center; font-size: 1.05rem; color: #adb5bd; transition: color 0.3s;">
                    <div class="step-icon" style="width: 30px; text-align: center; margin-right: 15px;"><i class="far fa-circle"></i></div>
                    <div class="step-text fw-medium">Registrando en BD y Kardex...</div>
                </div>
                ${willInvoiceARCA ? `
                <div class="checkout-step" id="v2-step-afip" style="margin-bottom: 15px; display: flex; align-items: center; font-size: 1.05rem; color: #adb5bd; transition: color 0.3s;">
                    <div class="step-icon" style="width: 30px; text-align: center; margin-right: 15px;"><i class="far fa-circle"></i></div>
                    <div class="step-text fw-medium">Conectando con ARCA/AFIP...</div>
                </div>
                <div class="checkout-step" id="v2-step-cae" style="display: flex; align-items: center; font-size: 1.05rem; color: #adb5bd; transition: color 0.3s;">
                    <div class="step-icon" style="width: 30px; text-align: center; margin-right: 15px;"><i class="far fa-circle"></i></div>
                    <div class="step-text fw-medium">Obteniendo autorización CAE...</div>
                </div>
                ` : ''}
            </div>
        </div>
    `;

    bootstrap.Modal.getOrCreateInstance(modalEl).show();
}

function updateCheckoutStepV2(stepId, status) {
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

function startVentaExitosaCountdownV2() {
    if (ventaExitosaTimer) clearInterval(ventaExitosaTimer);
    let countdown = 10;
    const countdownEl = document.getElementById('venta-exitosa-countdown');
    const okBtn = document.getElementById('btnConfirmacionVentaOK');
    if (countdownEl) {
        countdownEl.textContent = countdown;
        countdownEl.style.display = 'inline-block';
    }
    ventaExitosaTimer = setInterval(() => {
        countdown--;
        if (countdownEl) countdownEl.textContent = countdown;
        if (countdown <= 0) {
            clearInterval(ventaExitosaTimer);
            ventaExitosaTimer = null;
            if (okBtn) okBtn.click();
        }
    }, 1000);
}

function setCheckoutSuccessUIV2(venta, docId) {
    const modalEl = document.getElementById('confirmacionVentaModal');
    if (!modalEl) return;

    modalEl.removeAttribute('data-bs-backdrop');
    modalEl.removeAttribute('data-bs-keyboard');

    const modalBody = modalEl.querySelector('.modal-body');
    const modalFooter = modalEl.querySelector('.modal-footer');

    let detallesHtml = '';
    const labelsPago = {
        contado: 'Contado',
        transferencia: 'Transferencia',
        debito: 'Débito',
        qr: 'QR',
        credito: 'Crédito',
        a_cuenta: 'A Cuenta (Fiado)'
    };
    for (const [metodo, monto] of Object.entries(venta.pagos || {})) {
        if (monto > 0 && metodo !== 'recargoCredito') {
            const nombreLabel = labelsPago[metodo] || capitalizeFirstLetter(metodo);
            const iconClass = metodo === 'qr' ? 'fa-qrcode text-info' : (metodo === 'a_cuenta' ? 'fa-file-invoice-dollar text-purple' : 'fa-check text-success');
            detallesHtml += `
                <div class="d-flex justify-content-between mb-2">
                    <span class="text-muted"><i class="fas ${iconClass} me-2"></i>${nombreLabel}</span>
                    <span class="fw-bold text-gray-800">${formatCurrency(monto)}</span>
                </div>
            `;
        }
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
            <p class="text-muted mb-4">Ticket #${venta.ticketId} · ${venta.cliente?.nombre || 'Consumidor Final'}</p>
            
            <div class="bg-light rounded-4 p-4 mx-auto shadow-sm border border-light" style="max-width: 400px;">
                <p class="text-muted text-uppercase fw-bold mb-2" style="font-size: 0.75rem; letter-spacing: 1px;">Monto Cobrado</p>
                <h1 class="display-4 fw-bold text-gray-900 mb-4">${formatCurrency(venta.total)}</h1>
                <hr class="border-secondary opacity-10 mb-3">
                <div class="text-start">${detallesHtml}</div>
            </div>
        </div>
    `;

    if (modalFooter) {
        modalFooter.style.display = 'flex';
        modalFooter.className = 'modal-footer flex-column align-items-center border-0 pt-1 pb-4 px-3 gap-2';

        const arcaBtnHtml = venta.facturadoEnArca
            ? `<span class="badge bg-info text-white px-4 py-2 fs-6 rounded-pill shadow-sm d-inline-flex align-items-center" title="Facturado en ARCA"><i class="fas fa-check-circle me-2"></i>ARCA</span>`
            : `<button type="button" id="v2-btn-facturar-ahora" class="btn btn-info text-white rounded-pill px-4 py-2 shadow-sm fw-semibold" title="Facturar en ARCA"><i class="fas fa-file-invoice me-2"></i>ARCA</button>`;

        modalFooter.innerHTML = `
            <div class="d-flex justify-content-center align-items-center flex-wrap gap-2 w-100">
                ${arcaBtnHtml}
                <button type="button" id="btnGenerarTicketModal" class="btn btn-outline-danger rounded-pill px-4 py-2 shadow-sm"><i class="fas fa-file-pdf me-2"></i>Ver PDF</button>
                <button type="button" id="btnImprimirTicketModal" class="btn btn-outline-dark rounded-pill px-4 py-2 shadow-sm"><i class="fas fa-print me-2"></i>Imprimir</button>
            </div>
            <div class="w-100 text-center mt-1">
                <button type="button" id="btnConfirmacionVentaOK" class="btn btn-primary rounded-pill px-4 py-2 fw-bold shadow-sm" style="min-width: 140px; font-variant-numeric: tabular-nums;" data-bs-dismiss="modal">Aceptar (<span id="venta-exitosa-countdown">10</span>)</button>
            </div>
        `;

        modalFooter.querySelector('#btnImprimirTicketModal').onclick = () => printThermalTicket(venta.ticketId, venta);
        modalFooter.querySelector('#btnGenerarTicketModal').onclick = () => generatePDF(venta.ticketId, venta);

        const btnFact = modalFooter.querySelector('#v2-btn-facturar-ahora');
        if (btnFact) {
            btnFact.onclick = async () => {
                if (ventaExitosaTimer) { clearInterval(ventaExitosaTimer); ventaExitosaTimer = null; }
                btnFact.disabled = true;
                btnFact.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Conectando...';
                const res = await facturarEnArca(venta);
                if (res.success) {
                    await marcarVentaFacturada(docId, res.data);
                    venta.facturadoEnArca = true;
                    venta.arcaData = res.data;
                    btnFact.outerHTML = `<span class="badge bg-info text-dark p-3 fs-6 rounded-pill shadow-sm"><i class="fas fa-check-circle me-1"></i>ARCA</span>`;
                } else {
                    showToast('Error ARCA: ' + res.error, 'fa-times-circle', '#dc3545');
                    btnFact.disabled = false;
                    btnFact.innerHTML = '<i class="fas fa-file-invoice me-2"></i>Reintentar ARCA';
                }
            };
        }

        modalEl.addEventListener('hidden.bs.modal', () => {
            if (ventaExitosaTimer) { clearInterval(ventaExitosaTimer); ventaExitosaTimer = null; }
            elSearch?.focus();
        }, { once: true });
    }

    startVentaExitosaCountdownV2();
}

function resetVentas2(focusSearch = true) {
    ticket = [];
    descuentoTicket = { tipo: 'ninguno', valor: 0 };
    if (txtContado) txtContado.value = 0;
    if (txtTransferencia) txtTransferencia.value = 0;
    if (txtDebito) txtDebito.value = 0;
    if (txtQR) txtQR.value = 0;
    if (txtCredito) txtCredito.value = 0;
    if (txtACuenta) txtACuenta.value = 0;
    limpiarCalculadoraVuelto();
    seleccionarCliente(null);
    renderTicket();
    if (focusSearch && elSearch) elSearch.focus();
}

// --- Últimas Ventas de Hoy ---
async function abrirVentasRecientes() {
    const modalEl = document.getElementById('v2-modalRecientes');
    const bodyEl = document.getElementById('v2-recientes-body');
    if (!modalEl || !bodyEl) return;
    bodyEl.innerHTML = '<div class="text-center py-4"><div class="spinner-border text-primary"></div></div>';
    bootstrap.Modal.getOrCreateInstance(modalEl).show();

    try {
        const q = query(collection(db, 'ventas'), where('fecha', '==', getTodayDate()));
        const snap = await getDocs(q);
        const lista = snap.docs.map(d => ({ id: d.id, ...d.data() }))
            .sort((a, b) => (b.ticketId || 0) - (a.ticketId || 0))
            .slice(0, 15);

        if (lista.length === 0) {
            bodyEl.innerHTML = '<div class="text-center py-4 text-muted">Todavía no hay ventas registradas hoy.</div>';
            return;
        }

        bodyEl.innerHTML = lista.map((v, i) => `
            <div class="d-flex justify-content-between align-items-center border rounded-3 p-2 mb-2 ${v.estado === 'anulada' ? 'bg-danger bg-opacity-10' : 'bg-light'}">
                <div>
                    <strong class="text-dark">Ticket #${v.ticketId}</strong>
                    <span class="badge ${v.facturadoEnArca ? 'bg-info text-dark' : 'bg-secondary'} ms-1">${v.facturadoEnArca ? 'ARCA' : 'X'}</span>
                    ${v.estado === 'anulada' ? '<span class="badge bg-danger ms-1">ANULADA</span>' : ''}
                    <div class="small text-muted">${v.cliente?.nombre || 'Consumidor Final'} · ${v.timestamp || ''}</div>
                </div>
                <div class="d-flex align-items-center gap-2">
                    <strong class="text-primary">${formatCurrency(v.total || 0)}</strong>
                    <button class="btn btn-sm btn-outline-dark v2-rec-thermal" data-idx="${i}" title="Ticket Térmico"><i class="fas fa-print"></i></button>
                    <button class="btn btn-sm btn-outline-danger v2-rec-pdf" data-idx="${i}" title="PDF A4"><i class="fas fa-file-pdf"></i></button>
                </div>
            </div>
        `).join('');

        bodyEl.onclick = (e) => {
            const bT = e.target.closest('.v2-rec-thermal');
            const bP = e.target.closest('.v2-rec-pdf');
            if (bT) {
                const v = lista[parseInt(bT.dataset.idx)];
                if (v) printThermalTicket(v.ticketId, v);
            } else if (bP) {
                const v = lista[parseInt(bP.dataset.idx)];
                if (v) generatePDF(v.ticketId, v);
            }
        };
    } catch (err) {
        console.error('Error cargando ventas recientes:', err);
        bodyEl.innerHTML = '<div class="alert alert-danger mb-0">No se pudieron cargar las ventas de hoy.</div>';
    }
}

// --- Inicialización de la Sección ---
export async function init() {
    elSearch = document.getElementById('v2-productoSearch');
    elSearchResults = document.getElementById('v2-searchResults');
    elSearchBox = document.getElementById('v2-search-bar-box');
    elSearchIcon = document.getElementById('v2-search-icon');
    elClearSearch = document.getElementById('v2-btn-clear-search');
    elModoConsultor = document.getElementById('v2-modo-consultor');
    elConsultorCard = document.getElementById('v2-consultor-card');
    elConsultorImg = document.getElementById('v2-consultor-img');
    elConsultorCodigo = document.getElementById('v2-consultor-codigo');
    elConsultorNombre = document.getElementById('v2-consultor-nombre');
    elConsultorMeta = document.getElementById('v2-consultor-meta');
    elConsultorPrecio = document.getElementById('v2-consultor-precio');
    elConsultorCredito = document.getElementById('v2-consultor-credito');
    elConsultorCredLabel = document.getElementById('v2-consultor-cred-label');

    elQuickRubroTabs = document.getElementById('v2-quick-rubro-tabs');
    elQuickProducts = document.getElementById('v2-quick-access-products');

    elClienteSearch = document.getElementById('v2-clienteSearch');
    elClienteResults = document.getElementById('v2-clienteSearchResults');
    elBtnLimpiarCliente = document.getElementById('v2-btnLimpiarClienteSearch');
    elBtnNuevoCliente = document.getElementById('v2-btnNuevoClienteRapido');
    elCliAvatar = document.getElementById('v2-clienteAvatarCircle');
    elCliNombre = document.getElementById('v2-clienteNombreDisplay');
    elCliSaldo = document.getElementById('v2-clienteSaldoBadge');
    elCliExtra = document.getElementById('v2-clienteDetalleExtra');
    elBtnDeuda = document.getElementById('v2-btnAgregarDeudaTicket');
    elBtnEditCli = document.getElementById('v2-btnEditarCliente');
    elBtnDeselectCli = document.getElementById('v2-btnDeseleccionarCliente');

    elTicketItems = document.getElementById('v2-ticketItems');
    elTicketCount = document.getElementById('v2-ticket-count');
    elTotalVenta = document.getElementById('v2-totalVenta');
    elBadgeDesc = document.getElementById('v2-badge-descuento');
    elSubtotalInfo = document.getElementById('v2-subtotal-info');
    elHoldTabs = document.getElementById('v2-hold-tabs');
    elBtnPausar = document.getElementById('v2-btn-pausar-ticket');
    elInputPagaCon = document.getElementById('v2-input-paga-con');
    elVueltoDisplay = document.getElementById('v2-vuelto-display');

    txtContado = document.getElementById('v2-txtContado');
    txtTransferencia = document.getElementById('v2-txtTransferencia');
    txtDebito = document.getElementById('v2-txtDebito');
    txtQR = document.getElementById('v2-txtQR');
    txtCredito = document.getElementById('v2-txtCredito');
    txtRecargoCredito = document.getElementById('v2-txtRecargoCredito');
    txtACuenta = document.getElementById('v2-txtACuenta');
    txtACuentaHelp = document.getElementById('v2-txtACuentaHelp');
    elRestanteMixto = document.getElementById('v2-restante-mixto');
    btnFinalizarVenta = document.getElementById('v2-btnFinalizarVenta');

    btnContado = document.getElementById('v2-btnPagoContado');
    btnTransferencia = document.getElementById('v2-btnPagoTransferencia');
    btnDebito = document.getElementById('v2-btnPagoDebito');
    btnQR = document.getElementById('v2-btnPagoQR');
    btnCredito = document.getElementById('v2-btnPagoCredito');
    btnACuenta = document.getElementById('v2-btnPagoACuenta');

    lblContado = document.getElementById('v2-montoContado');
    lblTransferencia = document.getElementById('v2-montoTransferencia');
    lblDebito = document.getElementById('v2-montoDebito');
    lblQR = document.getElementById('v2-montoQR');
    lblCredito = document.getElementById('v2-montoCredito');
    lblACuenta = document.getElementById('v2-montoACuenta');
    badgeACuentaEstado = document.getElementById('v2-badgeACuentaEstado');

    genericPriceModalEl = document.getElementById('genericPriceModal');
    genericProductName = document.getElementById('genericProductName');
    genericPriceInput = document.getElementById('genericPriceInput');
    btnConfirmGenericPrice = document.getElementById('btnConfirmGenericPrice');
    editPriceModalEl = document.getElementById('editPriceModal');
    editPriceProductName = document.getElementById('editPriceProductName');
    editPriceInput = document.getElementById('editPriceInput');
    btnConfirmEditPrice = document.getElementById('btnConfirmEditPrice');
    btnFullEditProduct = document.getElementById('btnFullEditProduct');
    clienteModalEl = document.getElementById('clienteModal');
    cobroDeudaModalEl = document.getElementById('cobroDeudaModal');

    // Eventos de Búsqueda y Consultor
    elSearch.oninput = handleSearchInput;
    elClearSearch.onclick = () => { elSearch.value = ''; disposePopoversIn(elSearchResults); elSearchResults.innerHTML = ''; elClearSearch.classList.add('d-none'); elSearch.focus(); };
    elModoConsultor.onchange = () => {
        const on = elModoConsultor.checked;
        elSearchBox.classList.toggle('consultor-mode', on);
        elSearchIcon.className = on ? 'fas fa-tag fa-lg text-info' : 'fas fa-search fa-lg';
        elSearch.placeholder = on ? 'MODO CONSULTA: Escanea un producto para ver su precio...' : 'Escanea código de barras o escribe nombre + marca...';
        elSearch.focus();
    };
    document.getElementById('v2-consultor-cerrar').onclick = () => elConsultorCard.classList.add('d-none');
    document.getElementById('v2-consultor-agregar').onclick = () => {
        if (productoConsultadoActual) {
            addProductToTicket(productoConsultadoActual.id);
            elConsultorCard.classList.add('d-none');
        }
    };

    elSearchResults.onclick = (e) => {
        if (e.target.closest('.v2-cloud-link')) return;
        const a = e.target.closest('.list-group-item-action');
        if (!a) return;
        e.preventDefault();
        procesarSeleccionProducto(a.dataset.id);
    };

    // Acceso Rápido por Rubros
    elQuickRubroTabs.onclick = (e) => {
        const btn = e.target.closest('button[data-rubro]');
        if (!btn) return;
        activeQuickRubro = btn.dataset.rubro;
        renderQuickAccessRubroTabs();
        renderQuickAccessProducts();
    };
    elQuickProducts.onclick = (e) => {
        const camBtn = e.target.closest('.v2-quick-cam-btn');
        if (camBtn) {
            e.stopPropagation();
            abrirModalImagenRapida(camBtn.dataset.prodId);
            return;
        }
        if (e.target.closest('.v2-cloud-link')) return;
        const card = e.target.closest('.v2-quick-card');
        if (card) {
            card.classList.remove('v2-click-flash');
            void card.offsetWidth;
            card.classList.add('v2-click-flash');
            setTimeout(() => card.classList.remove('v2-click-flash'), 300);
            procesarSeleccionProducto(card.dataset.id);
        }
    };

    // Drag & Drop para reordenar tarjetas de Venta Diaria (1 sola escritura en app_settings/main)
    elQuickProducts.ondragstart = (e) => {
        const card = e.target.closest('.v2-quick-card');
        if (!card) return;
        draggedQuickCardId = card.dataset.id;
        card.classList.add('v2-dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', draggedQuickCardId);
    };
    elQuickProducts.ondragover = (e) => {
        const card = e.target.closest('.v2-quick-card');
        if (!card || !draggedQuickCardId || card.dataset.id === draggedQuickCardId) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        elQuickProducts.querySelectorAll('.v2-drag-over').forEach(el => {
            if (el !== card) el.classList.remove('v2-drag-over');
        });
        card.classList.add('v2-drag-over');
    };
    elQuickProducts.ondragleave = (e) => {
        const card = e.target.closest('.v2-quick-card');
        if (card && !card.contains(e.relatedTarget)) {
            card.classList.remove('v2-drag-over');
        }
    };
    elQuickProducts.ondrop = (e) => {
        e.preventDefault();
        const targetCard = e.target.closest('.v2-quick-card');
        elQuickProducts.querySelectorAll('.v2-drag-over, .v2-dragging').forEach(el => {
            el.classList.remove('v2-drag-over', 'v2-dragging');
        });
        if (!targetCard || !draggedQuickCardId) return;
        const targetId = targetCard.dataset.id;
        if (targetId === draggedQuickCardId) { draggedQuickCardId = null; return; }

        // Construir lista completa actual de destacados ordenados para preservar ítems de otros rubros
        const todosDestacados = productosPlanos.filter(p => p.isFeatured);
        const ordenActual = getOrdenVentaDiaria();
        const rankMap = new Map(ordenActual.map((id, idx) => [id, idx]));
        todosDestacados.sort((a, b) => {
            const ra = rankMap.has(a.id) ? rankMap.get(a.id) : 999999;
            const rb = rankMap.has(b.id) ? rankMap.get(b.id) : 999999;
            if (ra !== rb) return ra - rb;
            return (a.nombre || '').localeCompare(b.nombre || '', 'es');
        });

        const ids = todosDestacados.map(p => p.id);
        const fromIdx = ids.indexOf(draggedQuickCardId);
        const toIdx = ids.indexOf(targetId);
        if (fromIdx > -1 && toIdx > -1) {
            const [moved] = ids.splice(fromIdx, 1);
            ids.splice(toIdx, 0, moved);
            ordenVentaDiariaLocal = ids;
            renderQuickAccessProducts();
            guardarOrdenVentaDiaria(ids);
        }
        draggedQuickCardId = null;
    };
    elQuickProducts.ondragend = () => {
        draggedQuickCardId = null;
        elQuickProducts.querySelectorAll('.v2-drag-over, .v2-dragging').forEach(el => {
            el.classList.remove('v2-drag-over', 'v2-dragging');
        });
    };

    // Eventos del Modal de Imagen Rápida
    const v2ImgFile = document.getElementById('v2-img-file-input');
    const v2ImgUrl = document.getElementById('v2-img-url-input');
    const v2ImgUrlBtn = document.getElementById('v2-img-url-preview-btn');
    const v2ImgPalette = document.getElementById('v2-img-emoji-palette');
    const v2ImgBtnGuardar = document.getElementById('v2-img-btn-guardar');
    const v2ImgBtnQuitar = document.getElementById('v2-img-btn-quitar');

    if (v2ImgFile) {
        v2ImgFile.onchange = (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            imgModalPendingFile = file;
            imgModalPendingEmoji = '';
            if (v2ImgUrl) v2ImgUrl.value = '';
            const previewUrl = URL.createObjectURL(file);
            actualizarPreviewModalImagen({ url: previewUrl });
        };
    }
    if (v2ImgUrlBtn) {
        v2ImgUrlBtn.onclick = () => {
            const url = (v2ImgUrl?.value || '').trim();
            if (!url) return;
            imgModalPendingFile = null;
            imgModalPendingEmoji = '';
            if (v2ImgFile) v2ImgFile.value = '';
            actualizarPreviewModalImagen({ url });
        };
    }
    if (v2ImgPalette) {
        v2ImgPalette.onclick = (e) => {
            const btn = e.target.closest('.v2-emoji-btn');
            if (!btn) return;
            imgModalPendingFile = null;
            imgModalPendingEmoji = btn.dataset.emoji || '';
            if (v2ImgFile) v2ImgFile.value = '';
            if (v2ImgUrl) v2ImgUrl.value = '';
            actualizarPreviewModalImagen({ emoji: imgModalPendingEmoji });
        };
    }
    if (v2ImgBtnGuardar) v2ImgBtnGuardar.onclick = guardarImagenRapida;
    if (v2ImgBtnQuitar) v2ImgBtnQuitar.onclick = quitarImagenRapida;

    // Ticket Items (cantidad, editar precio, eliminar)
    elTicketItems.onclick = (e) => {
        const bMinus = e.target.closest('.v2-btn-qty-minus');
        const bPlus = e.target.closest('.v2-btn-qty-plus');
        const bRem = e.target.closest('.v2-btn-remove');
        const bEdit = e.target.closest('.v2-btn-edit-price');
        if (bMinus) {
            const idx = parseInt(bMinus.dataset.index);
            if (ticket[idx].cantidad > 1) {
                ticket[idx].cantidad--;
                ticket[idx].total = ticket[idx].cantidad * ticket[idx].precio;
            } else ticket.splice(idx, 1);
            renderTicket();
        } else if (bPlus) {
            const idx = parseInt(bPlus.dataset.index);
            ticket[idx].cantidad++;
            ticket[idx].total = ticket[idx].cantidad * ticket[idx].precio;
            renderTicket();
        } else if (bRem) {
            ticket.splice(parseInt(bRem.dataset.index), 1);
            renderTicket();
        } else if (bEdit) {
            editingItemIndex = parseInt(bEdit.dataset.index);
            const item = ticket[editingItemIndex];
            if (!item || !editPriceModalEl) return;
            editPriceProductName.textContent = item.nombre;
            editPriceInput.value = item.precio;
            editPriceModal = bootstrap.Modal.getOrCreateInstance(editPriceModalEl);
            editPriceModalEl.addEventListener('shown.bs.modal', () => {
                editPriceInput?.focus();
                editPriceInput?.select();
            }, { once: true });
            editPriceModal.show();
            btnConfirmEditPrice.onclick = () => {
                const np = parseFloat(editPriceInput.value);
                if (!isNaN(np) && np >= 0 && ticket[editingItemIndex]) {
                    ticket[editingItemIndex].precio = np;
                    ticket[editingItemIndex].total = np * ticket[editingItemIndex].cantidad;
                    ticket[editingItemIndex].precioManual = true;
                    renderTicket();
                }
                editPriceModal.hide();
            };
            if (editPriceInput) {
                editPriceInput.onkeydown = (ev) => {
                    if (ev.key === 'Enter') {
                        ev.preventDefault();
                        btnConfirmEditPrice.click();
                    }
                };
            }
            if (btnFullEditProduct) {
                btnFullEditProduct.onclick = async () => {
                    const productoEnTicket = ticket[editingItemIndex];
                    if (!productoEnTicket) return;
                    const productosOriginales = getProductos();
                    const realDocId = productoEnTicket.parentId || productoEnTicket.id;
                    const productoOriginal = productosOriginales.find(p => p.id === realDocId);
                    if (productoOriginal) {
                        productoEnTicket.precioManual = false;
                        const modalInstance = bootstrap.Modal.getInstance(editPriceModalEl);
                        if (modalInstance) modalInstance.hide();
                        await new Promise(resolve => setTimeout(resolve, 200));
                        const productosModule = await import('./productos.js');
                        productosModule.abrirProductoModal('editar', productoOriginal);
                    }
                };
            }
        }
    };
    elTicketItems.onchange = (e) => {
        const inp = e.target.closest('.v2-qty-input');
        if (!inp) return;
        const idx = parseInt(inp.dataset.index);
        const q = parseInt(inp.value) || 0;
        if (q < 1) ticket.splice(idx, 1);
        else {
            ticket[idx].cantidad = q;
            ticket[idx].total = q * ticket[idx].precio;
        }
        renderTicket();
    };

    // Descuento, Vaciar, Tickets en Espera, Vuelto, Recientes y Nuevo Producto
    document.getElementById('v2-btn-descuento').onclick = abrirDialogoDescuento;
    elBadgeDesc.onclick = (e) => {
        if (e.target.id === 'v2-quitar-desc') {
            descuentoTicket = { tipo: 'ninguno', valor: 0 };
            renderTicket();
        }
    };
    document.getElementById('v2-btn-vaciar-ticket').onclick = async () => {
        if (ticket.length === 0) return;
        const ok = await showConfirmationModal('¿Deseás vaciar todo el ticket actual?', 'Vaciar Ticket');
        if (ok) resetVentas2(true);
    };
    elBtnPausar.onclick = pausarTicketActual;
    elHoldTabs.onclick = (e) => {
        const b = e.target.closest('.v2-btn-resume-hold');
        if (b) retomarTicketEnEspera(b.dataset.holdId);
    };
    document.getElementById('v2-btn-vuelto-rapido').onclick = () => {
        const colEl = document.getElementById('v2-collapseVuelto');
        if (colEl) {
            bootstrap.Collapse.getOrCreateInstance(colEl).toggle();
            setTimeout(() => { elInputPagaCon?.focus(); elInputPagaCon?.select(); }, 200);
        }
    };
    const elBilletesRapidos = document.getElementById('v2-billetes-rapidos');
    if (elBilletesRapidos) {
        elBilletesRapidos.onclick = (e) => {
            const b = e.target.closest('button[data-billete]');
            if (!b) return;
            const denom = parseInt(b.dataset.billete) || 0;
            if (denom <= 0) return;
            billetesConteo[denom] = (billetesConteo[denom] || 0) + 1;
            const actual = parseFloat(elInputPagaCon.value) || 0;
            elInputPagaCon.value = actual + denom;
            syncBilletesUI();
            actualizarVueltoDisplay();
        };
        elBilletesRapidos.oncontextmenu = (e) => {
            const b = e.target.closest('button[data-billete]');
            if (!b) return;
            e.preventDefault();
            const denom = parseInt(b.dataset.billete) || 0;
            if (denom <= 0 || !billetesConteo[denom]) return;
            billetesConteo[denom]--;
            const actual = parseFloat(elInputPagaCon.value) || 0;
            const nuevo = Math.max(0, actual - denom);
            elInputPagaCon.value = nuevo > 0 ? nuevo : '';
            syncBilletesUI();
            actualizarVueltoDisplay();
        };
    }
    const btnLimpiarVuelto = document.getElementById('v2-btn-limpiar-vuelto');
    if (btnLimpiarVuelto) btnLimpiarVuelto.onclick = limpiarCalculadoraVuelto;

    const btnPagaUp = document.getElementById('v2-btn-paga-up');
    const btnPagaDown = document.getElementById('v2-btn-paga-down');
    if (btnPagaUp) {
        btnPagaUp.onclick = () => {
            const actual = parseFloat(elInputPagaCon.value) || 0;
            elInputPagaCon.value = actual + 100;
            actualizarVueltoDisplay();
        };
    }
    if (btnPagaDown) {
        btnPagaDown.onclick = () => {
            const actual = parseFloat(elInputPagaCon.value) || 0;
            const nuevo = Math.max(0, actual - 100);
            elInputPagaCon.value = nuevo > 0 ? nuevo : '';
            actualizarVueltoDisplay();
        };
    }
    elInputPagaCon.oninput = () => {
        billetesConteo = {};
        syncBilletesUI();
        actualizarVueltoDisplay();
    };
    document.getElementById('v2-btn-ventas-recientes').onclick = abrirVentasRecientes;
    document.getElementById('v2-btn-crear-producto').onclick = async () => {
        const pm = await import('./productos.js');
        pm.abrirProductoModal('nuevo');
    };

    // Clientes
    elClienteSearch.oninput = handleClienteSearchInput;
    elBtnLimpiarCliente.onclick = () => { elClienteSearch.value = ''; elClienteResults.style.display = 'none'; elBtnLimpiarCliente.classList.add('d-none'); };
    elClienteResults.onclick = (e) => {
        const a = e.target.closest('.v2-cli-item');
        if (!a) return;
        e.preventDefault();
        const cli = clientes.find(c => c.id === a.dataset.id);
        if (cli) seleccionarCliente(cli);
        elClienteSearch.value = '';
        elClienteResults.style.display = 'none';
        elBtnLimpiarCliente.classList.add('d-none');
    };
    elBtnDeselectCli.onclick = () => seleccionarCliente(null);
    elBtnNuevoCliente.onclick = async () => {
        const ventasMod = await import('./ventas.js');
        if (clienteModalEl) bootstrap.Modal.getOrCreateInstance(clienteModalEl).show();
    };
    elBtnDeuda.onclick = () => {
        const saldo = Number(clienteSeleccionado?.saldoDeudor) || 0;
        if (saldo <= 0) return;
        const ya = ticket.find(i => i.isDeuda);
        if (ya) { showToast('Ya agregaste un cobro de deuda en este ticket.', 'fa-info-circle', '#0dcaf0'); return; }
        ticket.push({
            id: `DEUDA_${Date.now()}`,
            nombre: `Cobro Cta. Cte. (${clienteSeleccionado.nombre})`,
            precio: saldo,
            costo: saldo,
            cantidad: 1,
            total: saldo,
            isGeneric: true,
            isDeuda: true
        });
        renderTicket();
    };

    // Precio Genérico Confirm
    if (btnConfirmGenericPrice) {
        btnConfirmGenericPrice.onclick = () => {
            if (!genericProductToAdd) return;
            const precio = parseFloat(genericPriceInput.value);
            if (isNaN(precio) || precio <= 0) return;
            ticket.push({
                id: `${genericProductToAdd.id}_${Date.now()}`,
                parentId: genericProductToAdd.parentId || genericProductToAdd.id,
                codigo: genericProductToAdd.codigo || '',
                rubro: genericProductToAdd.rubro || '',
                marca: genericProductToAdd.marca || '',
                nombre: genericProductToAdd.nombre,
                precio,
                costo: 0,
                cantidad: 1,
                total: precio,
                isGeneric: true,
                genericProfitMargin: genericProductToAdd.genericProfitMargin || 70,
                isDeuda: false
            });
            genericProductToAdd = null;
            genericPriceModal?.hide();
            renderTicket();
            elSearch?.focus();
        };
    }
    if (genericPriceInput) {
        genericPriceInput.onkeydown = (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                btnConfirmGenericPrice?.click();
            }
        };
    }

    // Botones de Pago Rápido (Débito y QR separados)
    btnContado.onclick = () => handlePagoRapido('contado');
    btnTransferencia.onclick = () => handlePagoRapido('transferencia');
    btnDebito.onclick = () => handlePagoRapido('debito');
    btnQR.onclick = () => handlePagoRapido('qr');
    btnCredito.onclick = () => handlePagoRapido('credito');
    btnACuenta.onclick = () => handlePagoRapido('a_cuenta');

    document.querySelectorAll('#seccion-ventas2 .v2-campo-pago').forEach(inp => {
        inp.oninput = () => updateTotalsAndPayButtons();
    });
    if (txtRecargoCredito) txtRecargoCredito.oninput = () => updateTotalsAndPayButtons();
    if (btnFinalizarVenta) btnFinalizarVenta.onclick = finalizarVentaV2;

    // Atajos de Teclado Globales exclusivos cuando #seccion-ventas2 está activa
    if (!window.ventas2KeyListenerAttached) {
        document.addEventListener('keydown', async (e) => {
            if (!document.getElementById('seccion-ventas2')) return;
            const active = document.activeElement;
            const isSearch = active === elSearch;

            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                if (isSearch && elSearchResults.children.length > 0) {
                    e.preventDefault();
                    const items = elSearchResults.querySelectorAll('.list-group-item-action');
                    if (items.length === 0) return;
                    selectedIndex = e.key === 'ArrowDown'
                        ? (selectedIndex + 1) % items.length
                        : (selectedIndex - 1 + items.length) % items.length;
                    items.forEach((it, idx) => it.classList.toggle('active', idx === selectedIndex));
                    if (selectedIndex > -1) items[selectedIndex].scrollIntoView({ block: 'nearest' });
                }
                return;
            }

            if (e.key === 'Enter' && isSearch) {
                e.preventDefault();
                if (searchDebounceV2) { clearTimeout(searchDebounceV2); searchDebounceV2 = null; }
                const term = elSearch.value.trim();

                const now = Date.now();
                if (!term && (now - lastEnterPressTime) < 400 && ticket.length > 0) {
                    const lastQty = elTicketItems.querySelector(`.v2-qty-input[data-index="${ticket.length - 1}"]`);
                    if (lastQty) { lastQty.focus(); lastQty.select(); }
                    lastEnterPressTime = 0;
                    return;
                }
                lastEnterPressTime = now;

                if (term) {
                    const byBarcode = barcodeMapV2.get(term.toLowerCase());
                    if (byBarcode) {
                        procesarSeleccionProducto(byBarcode.id);
                        return;
                    }
                    if (term.length >= 2 && elSearchResults.children.length === 0) {
                        renderSearchDropdown(term);
                    }
                    const activeItem = elSearchResults.querySelector('.list-group-item-action.active');
                    const items = elSearchResults.querySelectorAll('.list-group-item-action');
                    if (activeItem) procesarSeleccionProducto(activeItem.dataset.id);
                    else if (items.length === 1) procesarSeleccionProducto(items[0].dataset.id);
                }
                return;
            }

            switch (e.key) {
                case 'F1': e.preventDefault(); if (!btnContado.disabled) btnContado.click(); break;
                case 'F2': e.preventDefault(); if (!btnTransferencia.disabled) btnTransferencia.click(); break;
                case 'F3': e.preventDefault(); if (!btnDebito.disabled) btnDebito.click(); break;
                case 'F4': e.preventDefault(); if (!btnCredito.disabled) btnCredito.click(); break;
                case 'F6': e.preventDefault(); if (!btnQR.disabled) btnQR.click(); break;
                case 'F7': e.preventDefault(); if (!btnACuenta.disabled) btnACuenta.click(); else showToast('Seleccioná un cliente para vender A Cuenta.', 'fa-user-tag', '#ffc107'); break;
                case 'F8': e.preventDefault(); pausarTicketActual(); break;
                case 'F9': e.preventDefault(); document.getElementById('v2-btn-vuelto-rapido')?.click(); break;
                case 'Escape':
                    e.preventDefault();
                    if (elSearch.value.trim()) {
                        elSearch.value = ''; disposePopoversIn(elSearchResults); elSearchResults.innerHTML = ''; elClearSearch.classList.add('d-none');
                    } else if (elConsultorCard && !elConsultorCard.classList.contains('d-none')) {
                        elConsultorCard.classList.add('d-none');
                    } else {
                        elSearch.focus();
                    }
                    break;
            }
        });
        window.ventas2KeyListenerAttached = true;
    }

    if (!window.ventas2DataListenersAttached) {
        document.addEventListener('productos-updated', () => { if (document.getElementById('seccion-ventas2')) loadData(); });
        document.addEventListener('clientes-updated', () => { clientes = getClientes() || []; });
        window.ventas2DataListenersAttached = true;
    }

    await verificarEstadoCaja();
    loadData();
    renderHoldTabs();
    seleccionarCliente(clienteSeleccionado);
    elSearch?.focus();
}
