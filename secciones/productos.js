// secciones/productos.js
import { getCollection, saveDocument, deleteDocument, formatCurrency, getTodayDate, updateDocument, capitalizeFirstLetter, showAlertModal, showConfirmationModal, roundUpToNearest50, normalizeString, showToast, fetchAndSquareImageUrl, showProgressModal, showInputModal, populateRubroSelect, promptCrearNuevoRubro, populateMarcaSelect, promptCrearNuevaMarca, findSimilarRubro, levenshteinDistance, getListaRubrosOficiales, getListaMarcasOficiales, buscarConflictoCodigoProducto, validarCodigosVariantesEnTabla, initCostoIvaControls } from '../utils.js';
import { getFirestore, collection, onSnapshot, query, orderBy, getDocs, writeBatch, Timestamp, doc, where, addDoc, updateDoc, deleteDoc } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";
import { functions } from '../firebase.js';
import { httpsCallable } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-functions.js";
import { getProductos, getMarcas, getColores, getRubros, getAppConfig } from './dataManager.js';

const db = getFirestore();

function getDefaultProfitMargin() {
    const v = parseFloat(getAppConfig()?.defaultProfitMargin);
    return (!isNaN(v) && v >= 0) ? v : 75;
}

// --- Estado de la Sección de Productos ---
let listaCompletaProductos = [];
let productosFiltradosActuales = [];
let searchDebounceProductos = null;
let currentSortColumn = 'nombre';
let currentSortDirection = 'asc';

// --- Estado para Carga Perezosa ---
let currentlyDisplayedCount = 0;
const PRODUCTS_PER_PAGE = 50;
let isLoading = false;
let tableContainer;

let expandedProducts = new Set(); // NUEVO: Almacena los IDs de los productos expandidos

// --- Elementos del DOM ---
let tablaProductosBody, tablaProductosHead, btnNuevoProducto, productoModalEl, productoModal, formProducto, modalProductoLabel, btnExportarProductos;
let filtroProductos, filtroMarca, filtroColor, filtroRubro, filtroStockMin, filtroStockMax, filtroVentaMin, filtroVentaMax, filtroWeb, filtroOfertas, btnAplicarFiltros, btnLimpiarFiltros, btnVerificarPreciosWeb;
let updateField, updateTypePercentage, updateTypeFixed, updateAmount, btnAplicarActualizacionMasiva, btnCalcularPreciosWebMasivo;
let filtroFechaActDesde, filtroFechaActHasta;
let datalistMarcasFiltro, datalistColoresFiltro, datalistRubrosFiltro;
let datalistMarcasModal, datalistColoresModal, datalistRubrosModal;
let productoId, productoNombre, productoCodigo, productoMarca, productoColor, productoRubro, productoCosto, productoVenta, productoPorcentaje, productoStock, productoStockMinimo, productoDestacado;
let productoPublicarWeb, productoPeso, productoCategoriaWeb;
let modalProductoTieneVariantes, modalVariantesContainer, modalVariantesTbody, btnModalAddVariante;
let quillModal;
let productoDestacadoWeb, productoEnOfertaWeb, productoOfertaFields, productoPrecioPromocional;
let productoAlto, productoAncho, productoProfundidad;
let productoEcommerceFields;
let tnPrecioBase, tnRecargo, tnPrecioFinal, btnResetTnPrecio; // NUEVO: Campos de precios TN
let productoSeoTitulo, productoSeoDescripcion; // NUEVO: Campos SEO
let productoImagenesInput, productoImagenesPreview, productoImagenUrlInput, btnAddProductoImagenUrl;
let modalImagenes = [];
let draggedImageIndex = null;
let btnImportarProductos, importarArchivoInput;
let cachedSocialPosts = { instagram: null, whatsapp: null }; // Memoria para los posts generados

// --- Funciones de la Sección de Productos ---

function sortProducts(products, column, direction) {
    // --- INICIO DE LA MODIFICACIÓN: Ordenamiento por bloques ---
    // Creamos un mapa para agrupar variantes con su padre
    const productMap = new Map();
    products.forEach(p => {
        // Usamos el parentId si es una variante, o el id propio si es un padre
        const parentId = p.parentId || p.id;
        if (!productMap.has(parentId)) {
            productMap.set(parentId, products.find(prod => prod.id === parentId));
        }
    });
    // --- FIN DE LA MODIFICACIÓN ---
    return [...products].sort((a, b) => {
        let valA = a[column];
        let valB = b[column];

        if (column === 'fechaUltimoCambioPrecio') {
            valA = valA ? valA.toDate().getTime() : 0;
            valB = valB ? valB.toDate().getTime() : 0;
        } else if (typeof valA === 'string' && typeof valB === 'string') {
            valA = valA.toLowerCase();
            valB = valB.toLowerCase();
        } else if (column === 'porcentajeGanancia') {
            const calcPercent = (p) => {
                if (p.costo > 0) return ((p.venta - p.costo) / p.costo) * 100;
                if (p.costo === 0 && p.venta > 0) return Infinity;
                return 0;
            };
            valA = calcPercent(a);
            valB = calcPercent(b);
        }

        // --- INICIO DE LA MODIFICACIÓN: Lógica de ordenamiento por grupo ---
        const parentA = productMap.get(a.parentId || a.id);
        const parentB = productMap.get(b.parentId || b.id);

        if (parentA.id !== parentB.id) {
            // Si son de diferentes productos padre, ordenamos los padres
            let parentValA = parentA[column];
            let parentValB = parentB[column];
            if (typeof parentValA === 'string') parentValA = parentValA.toLowerCase();
            if (typeof parentValB === 'string') parentValB = parentValB.toLowerCase();

            if (parentValA < parentValB) return direction === 'asc' ? -1 : 1;
            if (parentValA > parentValB) return direction === 'asc' ? 1 : -1;
        }

        // Si son del mismo producto padre (o son el mismo producto), ordenamos por su propia data
        // Esto asegura que el padre siempre vaya primero que sus variantes
        if (a.isVariant && !b.isVariant) return 1;
        if (!a.isVariant && b.isVariant) return -1;
        // --- FIN DE LA MODIFICACIÓN ---

        if (valA < valB) return direction === 'asc' ? -1 : 1;
        if (valA > valB) return direction === 'asc' ? 1 : -1;
        return 0;
    });
}

function renderProductRows(productos) {
    if (!tablaProductosBody) return;

    const appConfig = getAppConfig();
    const storeUrl = appConfig?.tiendanube?.storeUrl || '';

    let rowsHtml = '';
    productos.forEach(p => {
        // --- INICIO DE LA MODIFICACIÓN: Renderizado con filas anidadas ---
        let c = p.stock <= 0 ? 'table-danger' : (p.stock <= p.stockMinimo ? 'table-warning' : '');
        // Opción 3: Resaltar toda la fila si está en oferta
        if (p.publicarEnWeb && p.promotional_price && p.promotional_price > 0) {
            c += ' table-warning'; // Añade la clase de Bootstrap para un fondo amarillo
        }

        const ultimaActualizacion = p.fechaUltimoCambioPrecio ? p.fechaUltimoCambioPrecio.toDate().toLocaleDateString('es-AR') : 'N/A';

        let vCosto = p.costo ? formatCurrency(p.costo) : '0.00';
        let vVenta = p.venta ? formatCurrency(p.venta) : '0.00';
        let vGanancia = '0.00%';

        if (p.costo > 0) {
            vGanancia = (((p.venta - p.costo) / p.costo) * 100).toFixed(2) + '%';
        } else if (p.costo === 0 && p.venta > 0) {
            vGanancia = '100%+';
        }

        // --- INICIO: Lógica para la nueva columna "Precio Web" ---
        const appConfig = getAppConfig();
        const recargoPorDefectoTN = appConfig?.tiendanube?.surchargePercentage || 0;
        let precioWebHtml = '';

        if (p.tieneVariantes && p.variantes && p.variantes.length > 0) {
            const firstVariant = p.variantes[0];
            const allSameCosto = p.variantes.every(v => (v.costo ?? p.costo) === (firstVariant.costo ?? p.costo));
            const allSameVenta = p.variantes.every(v => (v.venta ?? p.venta) === (firstVariant.venta ?? p.venta));

            if (allSameCosto && allSameVenta) {
                const c = firstVariant.costo !== undefined ? firstVariant.costo : p.costo;
                const v = firstVariant.venta !== undefined ? firstVariant.venta : p.venta;
                vCosto = formatCurrency(c || 0);
                vVenta = formatCurrency(v || 0);
                if (c > 0) vGanancia = (((v - c) / c) * 100).toFixed(2) + '%';
                else if (c === 0 && v > 0) vGanancia = '100%+';
                else vGanancia = '0.00%';
            } else {
                vCosto = `<span class="badge bg-light text-dark">Varios</span>`;
                vVenta = `<span class="badge bg-light text-dark">Varios</span>`;
                vGanancia = `<span class="badge bg-light text-dark">Varios</span>`;
            }

            // Si el producto padre tiene un precio promocional, lo mostramos y omitimos el cálculo de variantes.
            if (p.publicarEnWeb && p.promotional_price && p.promotional_price > 0) {
                const regularWebPrice = p.precio_web || Math.round(p.venta * (1 + recargoPorDefectoTN / 100));
                precioWebHtml = `
                    <s class="text-muted">${formatCurrency(regularWebPrice)}</s> 
                    <strong class="text-danger">${formatCurrency(p.promotional_price)}</strong> 
                    <i class="fas fa-tag text-danger" title="¡En oferta!"></i>`;
            } else {
                // Si no hay oferta, mostramos el resumen de precios de las variantes.
                const preciosWebVariantes = p.variantes.map(v => v.precio_web || Math.round((v.venta || p.venta) * (1 + recargoPorDefectoTN / 100)));
                // --- INICIO DE LA CORRECCIÓN ---
                // Nos aseguramos de que el cálculo se haga siempre sobre los precios de las variantes.
                const preciosVentaVariantes = p.variantes.map(v => v.venta !== undefined ? v.venta : p.venta);
                const preciosWebCalculados = preciosVentaVariantes.map(pv => Math.round(pv * (1 + recargoPorDefectoTN / 100)));
                const allSameWebPrice = preciosWebCalculados.every(price => Math.abs(price - preciosWebCalculados[0]) < 0.01);
                precioWebHtml = allSameWebPrice ? formatCurrency(preciosWebCalculados[0]) : `<span class="badge bg-light text-dark" title="Los precios web de las variantes son diferentes.">Varios</span>`;
                // --- FIN DE LA CORRECCIÓN ---
            }
        } else if (p.tieneVariantes) {
            vCosto = `<span class="badge bg-light text-dark">N/A</span>`;
            vVenta = `<span class="badge bg-light text-dark">N/A</span>`;
            vGanancia = `<span class="badge bg-light text-dark">N/A</span>`;
        } else {
            // Lógica para productos simples (sin variantes)
            if (!p.publicarEnWeb) {
                precioWebHtml = '-';
            } else if (p.promotional_price && p.promotional_price > 0) {
                const regularWebPrice = p.precio_web || Math.round(p.venta * (1 + recargoPorDefectoTN / 100));
                precioWebHtml = `<s class="text-muted">${formatCurrency(regularWebPrice)}</s> <strong class="text-danger">${formatCurrency(p.promotional_price)}</strong> <i class="fas fa-tag text-danger" title="¡En oferta!"></i>`;
            } else {
                const precioWebEsperado = Math.round(p.venta * (1 + recargoPorDefectoTN / 100));
                const tienePrecioWebValido = p.precio_web && p.precio_web > 0;
                if (tienePrecioWebValido && Math.abs(p.precio_web - precioWebEsperado) < 0.01) {
                    precioWebHtml = `${formatCurrency(p.precio_web)} <i class="fas fa-check-circle text-success" title="Precio web actualizado"></i>`;
                } else {
                    precioWebHtml = `${formatCurrency(precioWebEsperado)} <i class="fas fa-exclamation-triangle text-warning" data-bs-toggle="tooltip" title="Precio web desactualizado. Usa la acción masiva o abre el producto para guardarlo."></i>`;
                }
            }
        }

        let socialPostBtn = '';
        if (p.publicarEnWeb) {
            socialPostBtn = `<button class="btn btn-sm text-white btn-social-post ms-1" style="background: linear-gradient(45deg, #833ab4, #fd1d1d, #fcb045); border: none;" data-id="${p.id}" title="Generar Post IA (Redes Sociales)"><i class="fas fa-share-alt"></i></button>`;
        }

        let cloudIcon = '';
        if (p.publicarEnWeb) {
            const hasImage = p.imagenes && p.imagenes.length > 0;
            const popoverAttributes = hasImage 
                ? `data-bs-toggle="popover" data-bs-trigger="hover" data-bs-html="true" data-bs-custom-class="image-popover" data-bs-content="<img src='${p.imagenes[0]}'>"`
                : '';

            if (storeUrl) {
                // Construimos la URL ("slug") imitando el algoritmo exacto de Tiendanube
                const slug = p.nombre.replace(/\//g, ' ') // Reemplaza '/' por espacio
                    .toLowerCase()
                    .normalize("NFD").replace(/[\u0300-\u036f]/g, "") // Quita tildes
                    .replace(/[^a-z0-9\s-]/g, "")                     // Quita símbolos no alfanuméricos
                    .trim()
                    .replace(/\s+/g, "-")                             // Reemplaza espacios por guiones
                    .replace(/-+/g, "-");                             // Evita guiones dobles
                
                const productUrl = `${storeUrl.replace(/\/$/, '')}/productos/${slug}/`;
                cloudIcon = `<a href="${productUrl}" target="_blank" title="Ver publicación en Tiendanube" class="text-decoration-none" ${popoverAttributes}><i class="fas fa-cloud text-primary ms-2"></i></a>`;
            } else {
                cloudIcon = `<i class="fas fa-cloud text-primary ms-2" title="Sincronizado con Tiendanube" ${popoverAttributes}></i>`;
            }
        }

        const vCodigo = p.tieneVariantes ? `<span class="badge bg-primary">Varios</span>` : `<code>${p.codigo || 'N/A'}</code>`;
        const vStock = p.tieneVariantes ? `<span class="badge bg-info" title="Suma total de variantes">${p.variantes?.reduce((acc, v)=>acc+(parseInt(v.stock)||0),0) || 0}</span>` : (p.stock || 0);

        const isExpanded = expandedProducts.has(p.id);
        const toggleIcon = p.tieneVariantes ? `<button class="btn btn-sm btn-light p-0 me-2 toggle-variants-btn" data-product-id="${p.id}" style="width: 20px; height: 20px;"><i class="fas ${isExpanded ? 'fa-chevron-down' : 'fa-chevron-right'}"></i></button>` : '<span class="me-2" style="display: inline-block; width: 20px;"></span>';

        const normMarcaRow = normalizeString(p.marca || '');
        const marcaBadgeHtml = normMarcaRow
            ? `<span class="badge bg-light text-dark border btn-inline-marca" style="cursor: pointer;" data-id="${p.id}" data-marca="${normMarcaRow}" title="Clic para cambiar la marca">${capitalizeFirstLetter(normMarcaRow)} <i class="fas fa-pen fa-2xs ms-1 opacity-50"></i></span>`
            : `<span class="badge bg-light text-muted border border-dashed btn-inline-marca" style="cursor: pointer;" data-id="${p.id}" data-marca="" title="Sin marca asignada - Clic para asignar">Sin Marca <i class="fas fa-plus fa-2xs ms-1 opacity-50"></i></span>`;

        const normRubroRow = normalizeString(p.rubro || '');
        const rubroBadgeHtml = normRubroRow
            ? `<span class="badge bg-secondary btn-inline-rubro" style="cursor: pointer;" data-id="${p.id}" data-rubro="${normRubroRow}" title="Clic para cambiar el rubro">${capitalizeFirstLetter(normRubroRow)} <i class="fas fa-pen fa-2xs ms-1 opacity-50"></i></span>`
            : `<span class="badge bg-danger bg-opacity-10 text-danger border border-danger btn-inline-rubro" style="cursor: pointer;" data-id="${p.id}" data-rubro="" title="Sin rubro asignado - Clic para asignar"><i class="fas fa-exclamation-triangle me-1"></i>Sin Rubro</span>`;

        rowsHtml += `<tr class="${c} parent-product" data-id="${p.id}">
            <td><div class="d-flex align-items-center">${toggleIcon} ${p.nombre || 'N/A'}${cloudIcon}</div></td>
            <td>${vCodigo}</td>
            <td>${marcaBadgeHtml}</td>
            <td>${capitalizeFirstLetter(p.color) || 'N/A'}</td>
            <td>${rubroBadgeHtml}</td>
            <td>${vCosto}</td>
            <td class="precio-venta">${vVenta}</td>
            <td>${precioWebHtml}</td>
            <td>${vGanancia}</td>
            <td>${vStock}</td>
            <td>${ultimaActualizacion}</td>
            <td>
                <button class="btn btn-secondary btn-sm btn-historial-producto" data-id="${p.id}" data-nombre="${p.nombre}" title="Ver Historial"><i class="fas fa-history"></i></button>
                <button class="btn btn-warning btn-sm btn-editar-producto" data-id="${p.id}" title="Editar"><i class="fas fa-edit"></i></button>
                <button class="btn btn-info btn-sm btn-duplicar-producto" data-id="${p.id}" title="Duplicar"><i class="fas fa-copy"></i></button>
                ${socialPostBtn}
                <button class="btn btn-danger btn-sm btn-eliminar-producto" data-id="${p.id}" title="Eliminar"><i class="fas fa-trash-alt"></i></button>
            </td>
        </tr>`;

        if (p.tieneVariantes && p.variantes) {
            p.variantes.forEach(v => {
                const vStockVal = v.stock !== undefined ? v.stock : 0;
                const vCostoVal = v.costo !== undefined ? v.costo : p.costo;
                const vVentaVal = v.venta !== undefined ? v.venta : p.venta;
                let vGananciaVal = '0.00%';
                if (vCostoVal > 0) vGananciaVal = (((vVentaVal - vCostoVal) / vCostoVal) * 100).toFixed(2) + '%';

                // --- INICIO CORRECCIÓN PRECIO WEB VARIANTE ---
                let precioWebVarianteHtml = '-';
                if (p.publicarEnWeb) {
                    const precioWebVarianteEsperado = Math.round(vVentaVal * (1 + recargoPorDefectoTN / 100));
                    precioWebVarianteHtml = `${formatCurrency(precioWebVarianteEsperado)} <i class="fas fa-exclamation-triangle text-warning" data-bs-toggle="tooltip" title="Precio web desactualizado."></i>`;

                    if (v.precio_web && Math.abs(v.precio_web - precioWebVarianteEsperado) < 0.01) {
                        precioWebVarianteHtml = `${formatCurrency(v.precio_web)} <i class="fas fa-check-circle text-success" title="Precio web actualizado"></i>`;
                    }
                }
                // --- FIN CORRECCIÓN PRECIO WEB VARIANTE ---
                
                const vStockClass = vStockVal <= 0 ? 'table-danger' : '';

                rowsHtml += `
                    <tr class="variant-row ${vStockClass} ${isExpanded ? '' : 'd-none'}" data-parent-id="${p.id}">
                        <td><div class="d-flex align-items-center"><span style="width: 28px;"></span><i class="fas fa-level-up-alt fa-rotate-90 me-2 text-muted"></i> ${v.nombre}</div></td>
                        <td><code>${v.codigo || 'N/A'}</code></td>
                        <td>-</td>
                        <td>-</td>
                        <td>-</td>
                        <td>${formatCurrency(vCostoVal)}</td>
                        <td class="precio-venta">${formatCurrency(vVentaVal)}</td>
                        <td>${precioWebVarianteHtml}</td>
                        <td>${vGananciaVal}</td>
                        <td>${vStockVal}</td>
                        <td>-</td>
                        <td>
                            <button class="btn btn-warning btn-sm btn-editar-producto" data-id="${p.id}" title="Editar Producto Padre"><i class="fas fa-edit"></i></button>
                        </td>
                    </tr>
                `;
            });
        }
        // --- FIN DE LA MODIFICACIÓN ---
    });
    tablaProductosBody.innerHTML += rowsHtml;
    isLoading = false;

    // --- INICIO: Inicializar tooltips de Bootstrap ---
    // Después de agregar las filas al DOM, buscamos todos los elementos que necesiten un tooltip.
    const tooltipTriggerList = [].slice.call(document.querySelectorAll('[data-bs-toggle="tooltip"]'));
    tooltipTriggerList.map(tooltipTriggerEl => new bootstrap.Tooltip(tooltipTriggerEl));
    // --- FIN: Inicializar tooltips ---

    // --- INICIO: Inicializar popovers de Bootstrap para las imágenes ---
    const popoverTriggerList = [].slice.call(document.querySelectorAll('[data-bs-toggle="popover"]'));
    popoverTriggerList.map(popoverTriggerEl => new bootstrap.Popover(popoverTriggerEl));
    // --- FIN: Inicializar popovers ---
}

function loadMoreProducts() {
    if (isLoading || !tablaProductosBody) return;

    const nextProducts = productosFiltradosActuales.slice(currentlyDisplayedCount, currentlyDisplayedCount + PRODUCTS_PER_PAGE);

    if (nextProducts.length > 0) {
        isLoading = true;
        renderProductRows(nextProducts);
        currentlyDisplayedCount += nextProducts.length;
    }
}

function handleScroll() {
    if (!tableContainer) return;
    if (tableContainer.scrollTop + tableContainer.clientHeight >= tableContainer.scrollHeight * 0.8) {
        loadMoreProducts();
    }
}

function aplicarFiltrosYRenderizar() {
    if (!tablaProductosBody) return;

    // --- INICIO DE LA MODIFICACIÓN: Lógica de filtrado para grupos ---
    let productosFiltrados = [...listaCompletaProductos];

    // Limpiamos y preparamos el set de expansión automática solo si hay un término de búsqueda.
    const searchTerm = filtroProductos ? filtroProductos.value.trim() : '';
    if (searchTerm) {
        expandedProducts.clear();
    }
    if (filtroProductos && filtroProductos.value.trim() !== '') {
        const userInput = normalizeString(filtroProductos.value.trim());
        const searchTerms = userInput.split(/\s+/).filter(term => term.length > 0);
        if (searchTerms.length > 0) {
            // Obtenemos los IDs de los productos padre que coinciden
            const matchingParentIds = new Set();
            listaCompletaProductos.forEach(p => {
                let searchableString = p._searchStr || normalizeString([p.nombre || p.nombre_lowercase || '', p.codigo || '', p.marca || '', p.color || '', p.rubro || ''].join(' '));
                let variantMatch = false;

                if (p.tieneVariantes && p.variantes) {
                    const variantsSearchableString = p._variantsSearchStr || normalizeString(p.variantes.map(v => `${v.codigo || ''} ${v.nombre || ''}`).join(' '));
                    if (searchTerms.some(term => variantsSearchableString.includes(term))) {
                        variantMatch = true;
                    }
                    if (!p._searchStr) searchableString += ' ' + variantsSearchableString;
                }

                // Ahora buscamos en la cadena de texto unificada pre-normalizada.
                if (searchTerms.every(term => searchableString.includes(term))) {
                    matchingParentIds.add(p.id);
                    if (variantMatch) {
                        expandedProducts.add(p.id);
                    }
                }
            });
            // Filtramos la lista para quedarnos solo con los padres que coinciden
            productosFiltrados = productosFiltrados.filter(p => matchingParentIds.has(p.id));
        }
    }

    if (filtroMarca && filtroMarca.value.trim() !== '') {
        const marcaVal = filtroMarca.value.trim();
        if (marcaVal === '__SIN_MARCA__') {
            productosFiltrados = productosFiltrados.filter(p => !normalizeString(p.marca || ''));
        } else {
            const marcaNorm = normalizeString(marcaVal);
            productosFiltrados = productosFiltrados.filter(p => normalizeString(p.marca || '') === marcaNorm);
        }
    }
    if (filtroColor && filtroColor.value.trim() !== '') {
        const color = filtroColor.value.toLowerCase().trim();
        productosFiltrados = productosFiltrados.filter(p => (p.color || '').toLowerCase().includes(color));
    }
    if (filtroRubro && filtroRubro.value.trim() !== '') {
        const rubroVal = filtroRubro.value.trim();
        if (rubroVal === '__SIN_RUBRO__') {
            productosFiltrados = productosFiltrados.filter(p => !normalizeString(p.rubro || ''));
        } else {
            const rubroNorm = normalizeString(rubroVal);
            productosFiltrados = productosFiltrados.filter(p => normalizeString(p.rubro || '') === rubroNorm);
        }
    }
    if (filtroStockMin && !isNaN(parseFloat(filtroStockMin.value))) {
        const stockMin = parseFloat(filtroStockMin.value);
        productosFiltrados = productosFiltrados.filter(p => p.stock >= stockMin);
    }
    if (filtroStockMax && !isNaN(parseFloat(filtroStockMax.value))) {
        const stockMax = parseFloat(filtroStockMax.value);
        productosFiltrados = productosFiltrados.filter(p => p.stock <= stockMax);
    }
    if (filtroVentaMin && !isNaN(parseFloat(filtroVentaMin.value))) {
        const ventaMin = parseFloat(filtroVentaMin.value);
        productosFiltrados = productosFiltrados.filter(p => p.venta >= ventaMin);
    }
    if (filtroVentaMax && !isNaN(parseFloat(filtroVentaMax.value))) {
        const ventaMax = parseFloat(filtroVentaMax.value);
        productosFiltrados = productosFiltrados.filter(p => p.venta <= ventaMax);
    }
    const fechaDesdeStr = filtroFechaActDesde.value;
    if (fechaDesdeStr) {
        const fechaDesde = new Date(fechaDesdeStr + 'T00:00:00');
        productosFiltrados = productosFiltrados.filter(p => p.fechaUltimoCambioPrecio && p.fechaUltimoCambioPrecio.toDate() >= fechaDesde);
    }
    const fechaHastaStr = filtroFechaActHasta.value;
    if (fechaHastaStr) {
        const fechaHasta = new Date(fechaHastaStr + 'T23:59:59');
        productosFiltrados = productosFiltrados.filter(p => p.fechaUltimoCambioPrecio && p.fechaUltimoCambioPrecio.toDate() <= fechaHasta);
    }
    
    if (filtroWeb && filtroWeb.value !== 'todos') {
        const estadoWeb = filtroWeb.value;
        productosFiltrados = productosFiltrados.filter(p => estadoWeb === 'publicados' ? p.publicarEnWeb === true : !p.publicarEnWeb);
    }

    // --- INICIO: Lógica para el nuevo filtro de ofertas ---
    if (filtroOfertas && filtroOfertas.value !== 'todos') {
        const estadoOferta = filtroOfertas.value === 'en-oferta';
        productosFiltrados = productosFiltrados.filter(p => (p.promotional_price && p.promotional_price > 0) === estadoOferta);
    }
    // --- FIN: Lógica para el nuevo filtro de ofertas ---

    // --- INICIO DE LA CORRECCIÓN ---
    // Aseguramos que `productosFiltradosActuales` siempre tenga los objetos completos de `listaCompletaProductos`.
    const idsFiltrados = new Set(productosFiltrados.map(p => p.id));
    productosFiltradosActuales = listaCompletaProductos.filter(p => idsFiltrados.has(p.id));
    productosFiltradosActuales = sortProducts(productosFiltradosActuales, currentSortColumn, currentSortDirection);
    // --- FIN DE LA CORRECCIÓN ---

    currentlyDisplayedCount = 0;
    tablaProductosBody.innerHTML = '';
    if (tableContainer) tableContainer.scrollTop = 0;
    
    if (productosFiltradosActuales.length === 0) {
        tablaProductosBody.innerHTML = '<tr><td colspan="12" class="text-center">No se encontraron productos con los filtros aplicados.</td></tr>';
    } else {
        loadMoreProducts();
    }

    // Habilitar o deshabilitar el botón de acción masiva
    if (btnCalcularPreciosWebMasivo) btnCalcularPreciosWebMasivo.disabled = productosFiltradosActuales.length === 0;
    
    updateSortIcons();
}

function updateSortIcons() {
    if (tablaProductosHead) {
        tablaProductosHead.querySelectorAll('.sortable-header').forEach(header => {
            const sortIcon = header.querySelector('.sort-icon');
            if (sortIcon) {
                sortIcon.classList.remove('fa-sort-up', 'fa-sort-down', 'fa-sort');
                if (header.dataset.sortBy === currentSortColumn) {
                    sortIcon.classList.add(currentSortDirection === 'asc' ? 'fa-sort-up' : 'fa-sort-down');
                } else {
                    sortIcon.classList.add('fa-sort');
                }
            }
        });
    }
}

async function handleAddModalImagenUrl() {
    const url = productoImagenUrlInput.value.trim();
    if (url && (url.startsWith('http://') || url.startsWith('https://'))) {
        const originalText = btnAddProductoImagenUrl.innerHTML;
        btnAddProductoImagenUrl.innerHTML = '<span class="spinner-border spinner-border-sm"></span>';
        btnAddProductoImagenUrl.disabled = true;
        try {
            const file = await fetchAndSquareImageUrl(url, `link_${Date.now()}`);
            modalImagenes.push({ type: 'new', file });
            showToast('Link descargado y encuadrado automáticamente', 'fa-check', '#1cc88a');
        } catch(e) {
            console.warn("Fallo descarga, usando link directo", e);
            modalImagenes.push({ type: 'existing', url });
            showToast('Añadido como link directo (no se pudo encuadrar)', 'fa-info-circle', '#f6c23e');
        }
        renderModalImagenesPreview();
        productoImagenUrlInput.value = '';
        btnAddProductoImagenUrl.innerHTML = originalText;
        btnAddProductoImagenUrl.disabled = false;
    } else if (url) {
        showToast('Por favor ingresa un link válido que comience con http:// o https://', 'fa-exclamation-triangle', '#f6c23e');
    }
}

function handleModalImagenesSelection(e) {
    const files = Array.from(e.target.files);
    files.forEach(file => modalImagenes.push({ type: 'new', file }));
    renderModalImagenesPreview();
    productoImagenesInput.value = '';
}

function handleDragStart(e) {
    draggedImageIndex = parseInt(this.dataset.index);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', this.dataset.index);
    this.classList.add('opacity-50');
}

function handleDragOver(e) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    return false;
}

function handleDragEnter(e) {
    e.preventDefault();
    this.classList.add('border-primary', 'border-2');
}

function handleDragLeave(e) {
    this.classList.remove('border-primary', 'border-2');
}

function handleDrop(e) {
    e.stopPropagation();
    this.classList.remove('border-primary', 'border-2');
    
    const targetIndex = parseInt(this.dataset.index);
    if (draggedImageIndex !== null && draggedImageIndex !== targetIndex) {
        const draggedItem = modalImagenes.splice(draggedImageIndex, 1)[0];
        modalImagenes.splice(targetIndex, 0, draggedItem);
        renderModalImagenesPreview();
    }
    return false;
}

function handleDragEnd(e) {
    this.classList.remove('opacity-50');
    draggedImageIndex = null;
}

function renderModalImagenesPreview() {
    if (!productoImagenesPreview) return;
    productoImagenesPreview.innerHTML = '';

    if (modalImagenes.length === 0) {
        const emptyState = document.createElement('div');
        emptyState.className = 'w-100 d-flex flex-column align-items-center justify-content-center text-muted p-4 rounded bg-light mb-2';
        emptyState.style.border = '2px dashed #adb5bd';
        emptyState.style.cursor = 'pointer';
        emptyState.innerHTML = `
            <i class="fas fa-cloud-upload-alt fa-3x mb-2 text-secondary opacity-50"></i>
            <p class="mb-0 fw-bold text-dark">Añadir imagen principal</p>
            <small>Haz clic, usa un Link, o presiona <b>Ctrl+V</b> para pegar</small>
        `;
        emptyState.onclick = () => {
            if (productoImagenesInput) productoImagenesInput.click();
        };
        productoImagenesPreview.appendChild(emptyState);
    }

    modalImagenes.forEach((imgObj, index) => {
        const div = document.createElement('div');
        div.className = 'position-relative border rounded p-1 bg-white';
        div.style.width = '80px'; div.style.height = '80px';
        div.style.cursor = 'move';
        div.draggable = true;
        div.dataset.index = index;

        div.addEventListener('dragstart', handleDragStart);
        div.addEventListener('dragover', handleDragOver);
        div.addEventListener('dragenter', handleDragEnter);
        div.addEventListener('dragleave', handleDragLeave);
        div.addEventListener('drop', handleDrop);
        div.addEventListener('dragend', handleDragEnd);

        const img = document.createElement('img');
        img.className = 'w-100 h-100 object-fit-cover rounded';

        if (imgObj.type === 'existing') {
            img.src = imgObj.url;
            img.onerror = function() {
                this.onerror=null; 
                this.src='https://placehold.co/80x80/dc3545/ffffff?text=Bloqueada'; 
                this.title='El sitio original no permite usar sus imágenes mediante un link directo.';
            };
        } else {
            if (imgObj.previewData) {
                img.src = imgObj.previewData;
            } else {
                const reader = new FileReader();
                reader.onload = e => {
                    img.src = e.target.result;
                    imgObj.previewData = e.target.result;
                };
                reader.readAsDataURL(imgObj.file);
            }
        }
        
        div.appendChild(img);

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-sm btn-danger position-absolute top-0 start-100 translate-middle rounded-circle';
        btn.style = 'width:24px;height:24px;padding:0;line-height:1; z-index: 10;'; 
        btn.innerHTML = '&times;';
        btn.onclick = (e) => { 
            e.stopPropagation();
            modalImagenes.splice(index, 1); 
            renderModalImagenesPreview(); 
        };
        div.appendChild(btn);

        if (index === 0) {
            const badge = document.createElement('span');
            badge.className = 'badge bg-primary position-absolute bottom-0 start-50 translate-middle-x w-100';
            badge.style.fontSize = '0.6rem';
            badge.style.whiteSpace = 'nowrap';
            badge.style.borderRadius = '0 0 0.25rem 0.25rem';
            badge.textContent = 'Principal';
            div.appendChild(badge);
        }

        productoImagenesPreview.appendChild(div);
    });

    // 3. Imágenes de variantes (Dinámico)
    if (modalProductoTieneVariantes && modalProductoTieneVariantes.checked && modalVariantesTbody) {
        const filas = modalVariantesTbody.querySelectorAll('tr:not(.variant-settings-row)');
        filas.forEach(filaMain => {
            const varNombre = filaMain.querySelector('.var-nombre').value.trim() || 'Variante';
            const varUrl = filaMain.querySelector('.var-img-url').value;
            const fileInput = filaMain.querySelector('.var-img-input');
            
            const createPreviewDiv = (src) => {
                const div = document.createElement('div');
                div.className = 'position-relative border border-primary rounded p-1 bg-white';
                div.style.width = '80px'; div.style.height = '80px';
                div.innerHTML = `<img src="${src}" class="w-100 h-100 object-fit-cover rounded" onerror="this.onerror=null; this.src='https://placehold.co/80x80/dc3545/ffffff?text=Bloqueada'"><span class="badge bg-primary position-absolute bottom-0 start-50 translate-middle-x w-100" style="font-size: 0.6rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; border-radius: 0 0 0.25rem 0.25rem;">${varNombre}</span>`;
                productoImagenesPreview.appendChild(div);
            };
            if (fileInput && fileInput.files.length > 0) {
                const reader = new FileReader(); reader.onload = e => createPreviewDiv(e.target.result); reader.readAsDataURL(fileInput.files[0]);
            } else if (varUrl) {
                createPreviewDiv(varUrl);
            }
        });
    }
}

function agregarFilaVarianteModal(variante = null) {
    if (!modalVariantesTbody) return;
    const trMain = document.createElement('tr');
    // --- INICIO DE LA CORRECCIÓN ---
    // Si la variante no tiene un costo/venta, usamos el valor del campo general del formulario como fallback.
    const mainCosto = parseFloat(productoCosto.value) || '';
    const mainVenta = parseFloat(productoVenta.value) || '';
    const imagenSrc = (variante && variante.imagenUrl) ? variante.imagenUrl : 'https://placehold.co/100x100?text=Foto';
    let cVal = variante && variante.costo !== undefined ? variante.costo : mainCosto;
    let vVal = variante && variante.venta !== undefined ? variante.venta : mainVenta;
    // --- FIN DE LA CORRECCIÓN ---

    trMain.innerHTML = `
        <td><input type="text" class="form-control form-control-sm var-nombre" placeholder="Ej: Rojo - XL" value="${variante ? variante.nombre : ''}"></td>
        <td><input type="text" class="form-control form-control-sm var-codigo" placeholder="SKU Único" value="${variante ? variante.codigo : ''}"></td>
        <td><input type="number" class="form-control form-control-sm var-stock text-end" value="${variante ? variante.stock : '1'}"></td>
        <td class="text-center align-middle">
            <div class="d-flex align-items-center justify-content-center gap-2">
                <label style="cursor: pointer;" class="mb-0" title="Subir foto para esta variante">
                    <img src="${imagenSrc}" class="var-img-preview rounded shadow-sm border" style="width: 35px; height: 35px; object-fit: cover;">
                    <input type="file" class="var-img-input d-none" accept="image/png, image/jpeg, image/webp">
                    <input type="hidden" class="var-img-url" value="${variante && variante.imagenUrl ? variante.imagenUrl : ''}">
                </label>
                <button type="button" class="btn btn-sm btn-outline-primary btn-add-link-variante" title="Agregar imagen desde un link">
                    <i class="fas fa-link"></i>
                </button>
            </div>
        </td>
        <td class="text-center"><button type="button" class="btn btn-sm btn-light btn-toggle-settings text-secondary" title="Ajustes de precio individual"><i class="fas fa-cog"></i></button></td>
        <td class="text-center"><button type="button" class="btn btn-sm btn-outline-danger btn-remove-variante"><i class="fas fa-trash"></i></button></td>
    `;
    
    const trSettings = document.createElement('tr');
    trSettings.className = 'bg-light variant-settings-row';
    trSettings.style.display = 'none';
    trSettings.innerHTML = `
        <td colspan="6" class="p-2 border-bottom">
            <div class="d-flex gap-3 align-items-end px-2">
                <div class="flex-grow-1">
                    <label class="form-label small text-muted mb-1">Costo Específico</label>
                    <input type="number" class="form-control form-control-sm var-costo text-end" step="0.01" value="${cVal}" placeholder="Igual al gral.">
                </div>
                <div class="flex-grow-1">
                    <label class="form-label small text-muted mb-1">Ganancia %</label>
                    <input type="number" class="form-control form-control-sm var-ganancia text-end" step="0.01" placeholder="Auto">
                </div>
                <div class="flex-grow-1">
                    <label class="form-label small text-muted mb-1">Venta Específica</label>
                    <input type="number" class="form-control form-control-sm var-venta text-end" step="0.01" value="${vVal}" placeholder="Igual al gral.">
                </div>
            </div>
        </td>
    `;

    const iCosto = trSettings.querySelector('.var-costo');
    const iGanancia = trSettings.querySelector('.var-ganancia');
    const iVenta = trSettings.querySelector('.var-venta');

    const calcVenta = () => { const c = parseFloat(iCosto.value) || 0; const g = parseFloat(iGanancia.value) || 0; if(c > 0 && g > 0) iVenta.value = (c * (1 + g/100)).toFixed(2); };
    const calcGanancia = () => { const c = parseFloat(iCosto.value) || 0; const v = parseFloat(iVenta.value) || 0; if(c > 0 && v > c) iGanancia.value = (((v - c) / c) * 100).toFixed(2); };
    iCosto.addEventListener('input', calcVenta);
    iGanancia.addEventListener('input', calcVenta);
    iVenta.addEventListener('input', calcGanancia);
    if(cVal && vVal) calcGanancia();

    trMain.querySelector('.btn-toggle-settings').addEventListener('click', () => {
        trSettings.style.display = trSettings.style.display === 'none' ? 'table-row' : 'none';
    });

    const fileInput = trMain.querySelector('.var-img-input');
    const imgPreview = trMain.querySelector('.var-img-preview');
    fileInput.addEventListener('change', (e) => { const file = e.target.files[0]; if (file) { const reader = new FileReader(); reader.onload = (ev) => imgPreview.src = ev.target.result; reader.readAsDataURL(file); } });

    // --- INICIO DE LA MODIFICACIÓN: Usamos el modal personalizado ---
    trMain.querySelector('.btn-add-link-variante').addEventListener('click', async (e) => {
        // --- INICIO DE LA CORRECCIÓN ---
        // 1. Capturamos el botón y su estado ANTES de mostrar el modal.
        const btn = e.currentTarget;
        const originalHtml = btn.innerHTML;
        btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span>';
        btn.disabled = true;
        // --- FIN DE LA CORRECCIÓN ---

        const url = await showInputModal('Agregar Imagen desde Link', 'Pega aquí el link de la imagen para la variante:', {
            inputType: 'url',
            placeholder: 'https://ejemplo.com/imagen.jpg',
            confirmText: 'Agregar Link'
        });

        if (!url || !(url.startsWith('http://') || url.startsWith('https://'))) {
            if (url) showToast('El link no es válido.', 'fa-exclamation-triangle', '#f6c23e');
            if (btn) { btn.innerHTML = originalHtml; btn.disabled = false; } // Restauramos si el link es inválido
            return;
        }

        try {
            const file = await fetchAndSquareImageUrl(url, `variant_link_${Date.now()}`); // Descargamos la imagen
            const dataTransfer = new DataTransfer();
            dataTransfer.items.add(file);
            fileInput.files = dataTransfer.files;
            fileInput.dispatchEvent(new Event('change')); // Disparamos el evento para que la preview se actualice
            showToast('Imagen de variante descargada y asignada.', 'fa-check', '#1cc88a');
        } catch (error) {
            showToast('No se pudo descargar la imagen del link.', 'fa-times-circle', '#dc3545');
        } finally {
            // --- CORRECCIÓN CLAVE ---
            // Restauramos el botón solo si fue definido.
            if (btn) { btn.innerHTML = originalHtml; btn.disabled = false; }
        }
    });

    const validarVariantesModal = () => validarCodigosVariantesEnTabla(modalVariantesTbody, { excludeProductId: productoId?.value || null });
    trMain.querySelector('.var-nombre').addEventListener('input', renderModalImagenesPreview);
    const varCodInput = trMain.querySelector('.var-codigo');
    if (varCodInput) {
        varCodInput.addEventListener('input', validarVariantesModal);
        varCodInput.addEventListener('blur', validarVariantesModal);
    }
    trMain.querySelector('.btn-remove-variante').addEventListener('click', () => {
        trMain.remove();
        trSettings.remove();
        renderModalImagenesPreview();
        validarVariantesModal();
    });
    modalVariantesTbody.appendChild(trMain);
    modalVariantesTbody.appendChild(trSettings);
    renderModalImagenesPreview();
    validarVariantesModal();
}

async function handleFormSubmit(e) {
    e.preventDefault();
    const saveButton = document.getElementById('btnGuardarProducto');
    if (!formProducto || !saveButton) return;

    const id = productoId.value;
    const isNew = !id;
    const tieneVariantes = modalProductoTieneVariantes && modalProductoTieneVariantes.checked;
    
    let variantes = [];
    if (tieneVariantes) {
        const mainCosto = parseFloat(productoCosto.value) || 0;
        const mainVenta = parseFloat(productoVenta.value) || 0;

        const filas = modalVariantesTbody.querySelectorAll('tr:not(.variant-settings-row)');
        let varianteInvalida = false;
        filas.forEach(filaMain => {
            const filaSettings = filaMain.nextElementSibling;
            const vNom = filaMain.querySelector('.var-nombre').value.trim();
            const vCod = filaMain.querySelector('.var-codigo').value.trim();
            const fileInput = filaMain.querySelector('.var-img-input');
            const vFile = fileInput && fileInput.files.length > 0 ? fileInput.files[0] : null;
            const vUrl = filaMain.querySelector('.var-img-url').value;
            const vStock = parseInt(filaMain.querySelector('.var-stock').value) || 0;

            const rawCosto = filaSettings.querySelector('.var-costo').value;
            const rawVenta = filaSettings.querySelector('.var-venta').value;
            const vCosto = rawCosto !== '' ? (parseFloat(rawCosto) || mainCosto) : mainCosto;
            const vVenta = rawVenta !== '' ? (parseFloat(rawVenta) || mainVenta) : mainVenta;

            if (!vNom || !vCod) varianteInvalida = true;
            else variantes.push({ 
                nombre: vNom, codigo: vCod, 
                costo: vCosto, 
                venta: vVenta, 
                stock: vStock,
                imagenFile: vFile, imagenUrl: vUrl
            });
        });
        if (varianteInvalida || variantes.length === 0) {
            showToast("Todas las variantes deben tener Opción y Código (SKU).", "fa-exclamation-triangle", "#f6c23e");
            return;
        }

        const nombresUnicos = new Set(variantes.map(v => v.nombre.toLowerCase()));
        if (nombresUnicos.size !== variantes.length) {
            showToast("Las opciones de las variantes no pueden repetirse (Ej: No puede haber dos 'Rojo').", "fa-exclamation-triangle", "#f6c23e");
            return;
        }

        const validacionCodigos = validarCodigosVariantesEnTabla(modalVariantesTbody, { excludeProductId: id || null });
        if (!validacionCodigos.valido) {
            const primero = validacionCodigos.conflictos[0];
            if (primero?.input) {
                primero.input.focus();
                primero.input.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
            showToast(`Código duplicado: ${primero.mensaje}`, "fa-ban", "#dc3545");
            return;
        }
    } else {
        const codigoSimple = productoCodigo ? productoCodigo.value.trim() : '';
        if (codigoSimple) {
            const conflictoSimple = buscarConflictoCodigoProducto(codigoSimple, { excludeProductId: id || null });
            if (conflictoSimple.duplicado) {
                if (productoCodigo) {
                    productoCodigo.classList.add('is-invalid');
                    productoCodigo.focus();
                }
                showToast(`El código "${codigoSimple}" ya pertenece a "${conflictoSimple.nombre}".`, "fa-ban", "#dc3545");
                return;
            }
            if (productoCodigo) productoCodigo.classList.remove('is-invalid');
    if (productoCosto && typeof productoCosto._resetIvaControls === 'function') {
        productoCosto._resetIvaControls();
    }
        }
    }

    const codigo = tieneVariantes ? 'VARIOS' : productoCodigo.value.trim();
    if (!tieneVariantes && !codigo) {
        showToast("El Código es obligatorio si el producto no tiene variantes.", "fa-exclamation-triangle", "#f6c23e");
        return;
    }

    if (!productoNombre.value.trim()) {
        showToast("El Nombre es obligatorio.", "fa-exclamation-triangle", "#f6c23e");
        return;
    }

    if (!productoRubro || !productoRubro.value.trim()) {
        showToast("El Rubro es obligatorio. Selecciona un rubro de la lista o crea uno con el botón (+).", "fa-exclamation-triangle", "#f6c23e");
        if (productoRubro) {
            productoRubro.classList.add('is-invalid');
            productoRubro.focus();
        }
        return;
    }
    
    const codigosAVerificar = tieneVariantes ? variantes.map(v => v.codigo) : [codigo];
    for (const c of codigosAVerificar) {
        const existe = listaCompletaProductos.find(p => 
            p.id !== id && (p.codigo === c || (p.tieneVariantes && p.variantes?.some(v => v.codigo === c)))
        );
        if (existe) {
            showToast(`El código "${c}" ya existe en el producto "${existe.nombre}".`, "fa-exclamation-triangle", "#f6c23e");
            saveButton.disabled = false;
            return;
        }
    }

    const productoData = {
        nombre: productoNombre.value.trim(),
        nombre_lowercase: productoNombre.value.trim().toLowerCase(),
        codigo: codigo,
        marca: normalizeString(productoMarca.value.trim()),
        color: normalizeString(productoColor.value.trim()),
        rubro: normalizeString(productoRubro.value.trim()),
        costo: parseFloat(productoCosto.value) || 0,
        venta: parseFloat(productoVenta.value) || 0,
        stock: tieneVariantes ? variantes.reduce((acc, v) => acc + v.stock, 0) : (parseInt(productoStock.value) || 0),
        stockMinimo: parseInt(productoStockMinimo.value) || 0,
        isGeneric: document.getElementById('producto-generico').checked,
        genericProfitMargin: parseFloat(document.getElementById('producto-margen-generico').value) || 0,
        isFeatured: document.getElementById('producto-destacado').checked,
        tieneVariantes: tieneVariantes,
        fechaUltimoCambioPrecio: Timestamp.now(),
        publicarEnWeb: productoPublicarWeb ? productoPublicarWeb.checked : false,
        descripcionWeb: quillModal ? (quillModal.root.innerHTML === '<p><br></p>' ? '' : quillModal.root.innerHTML) : '',
        peso: parseInt(productoPeso ? productoPeso.value : 0) || 0,
        alto: parseInt(productoAlto ? productoAlto.value : 0) || 0,
        ancho: parseInt(productoAncho ? productoAncho.value : 0) || 0,
        profundidad: parseInt(productoProfundidad ? productoProfundidad.value : 0) || 0,
        categoriaWeb: productoCategoriaWeb ? productoCategoriaWeb.value : '',
        seo_title: productoSeoTitulo ? productoSeoTitulo.value.trim() : '', // NUEVO
        precio_web: parseFloat(tnPrecioFinal.value) || 0, // NUEVO
        seo_description: productoSeoDescripcion ? productoSeoDescripcion.value.trim() : '', // NUEVO
        imagenes: [],
        featured: productoDestacadoWeb ? productoDestacadoWeb.checked : false,
        promotional_price: (productoEnOfertaWeb && productoEnOfertaWeb.checked) ? (parseFloat(productoPrecioPromocional.value) || 0) : 0
    };
    
    if (tieneVariantes) productoData.variantes = variantes;

    if (!tieneVariantes && (isNaN(productoData.costo) || isNaN(productoData.venta) || isNaN(productoData.stock))) {
        showToast("Por favor, completa los valores numéricos.", "fa-exclamation-triangle", "#f6c23e");
        return;
    }

    const originalButtonContent = saveButton.innerHTML;
    saveButton.disabled = true;
    
    const updateStatus = (msg) => {
        saveButton.innerHTML = `<span class="spinner-border spinner-border-sm" role="status" aria-hidden="true"></span> ${msg}`;
    };
    updateStatus('Preparando datos...');

    try {
        let oldProducto = null;
        if (!isNew) {
            oldProducto = listaCompletaProductos.find(p => p.id === id);
        }
        
        let finalId = id;
        
        // 1. Si es nuevo, generamos el ID de Firebase ANTES de guardar para evitar múltiples disparadores en la nube
        if (isNew) {
            finalId = doc(collection(db, 'productos')).id;
        }
        
        const { uploadProductImage, autoSquareImageIfNeeded } = await import('../utils.js');

        // Auto-cuadrar imágenes existentes si es necesario antes de procesar
        if (modalImagenes.some(img => img.type === 'existing')) {
            updateStatus('Revisando dimensiones de imágenes...');
        }
        for (let i = 0; i < modalImagenes.length; i++) {
            if (modalImagenes[i].type === 'existing') {
                updateStatus(`Optimizando imagen ${i + 1} de ${modalImagenes.length}...`);
                const fixedFile = await autoSquareImageIfNeeded(modalImagenes[i].url, `autofix_${Date.now()}_${i}`);
                if (fixedFile) modalImagenes[i] = { type: 'new', file: fixedFile };
            }
        }

        // Auto-cuadrar imágenes de variantes si es necesario
        if (tieneVariantes) {
            if (variantes.some(v => !v.imagenFile && v.imagenUrl)) {
                updateStatus('Revisando imágenes de variantes...');
            }
            for (let i = 0; i < variantes.length; i++) {
                if (!variantes[i].imagenFile && variantes[i].imagenUrl) {
                    updateStatus(`Optimizando variante ${i + 1} de ${variantes.length}...`);
                    const fixedFile = await autoSquareImageIfNeeded(variantes[i].imagenUrl, `autofix_var_${Date.now()}_${i}`);
                    if (fixedFile) variantes[i].imagenFile = fixedFile;
                }
            }
        }

        updateStatus('Subiendo imágenes y guardando...');

        // 2. Subimos imágenes generales del producto
        if (modalImagenes.length > 0) {
            for (let i = 0; i < modalImagenes.length; i++) {
                if (modalImagenes[i].type === 'existing') {
                    productoData.imagenes.push(modalImagenes[i].url);
                } else if (modalImagenes[i].type === 'new') {
                    const url = await uploadProductImage(modalImagenes[i].file, finalId, i, productoData.nombre, productoData.codigo);
                    productoData.imagenes.push(url);
                }
            }
        }

        if (tieneVariantes) {
            for (let i = 0; i < variantes.length; i++) {
                if (variantes[i].imagenFile) {
                    const url = await uploadProductImage(variantes[i].imagenFile, finalId, `var_${i}`, `${productoData.nombre}-${variantes[i].nombre}`, variantes[i].codigo);
                    variantes[i].imagenUrl = url;
                }
                delete variantes[i].imagenFile;
            }
            productoData.variantes = variantes;

            // Si no hay imagen principal pero sí hay en variantes, asignamos la primera como portada
            if (productoData.imagenes.length === 0) {
                const primerVarConFoto = variantes.find(v => v.imagenUrl);
                if (primerVarConFoto) {
                    productoData.imagenes.push(primerVarConFoto.imagenUrl);
                }
            }
        }

        // 3. Guardamos el documento final de una sola vez con todas las URLs listas
        await saveDocument('productos', productoData, finalId);
        
        if (isNew) {
            await addUniqueItem('marcas', productoData.marca);
            await addUniqueItem('colores', productoData.color);
            await addUniqueItem('rubros', productoData.rubro);
        }
        
        import('../utils.js').then(async ({ logProducto }) => {
            let detalles = [];
            const extraLog = {
                stockResultante: Number(productoData.stock) || 0,
                precioUnitario: Number(productoData.venta) || 0
            };
            if (isNew) {
                detalles.push(`Venta: $${productoData.venta}, Costo: $${productoData.costo}, Stock inicial: ${productoData.stock}`);
                if ((Number(productoData.stock) || 0) > 0) {
                    extraLog.deltaStock = Number(productoData.stock);
                }
                if (productoData.publicarEnWeb) {
                    detalles.push(`Tiendanube: Publicado (Cat: ${productoData.categoriaWeb || 'Sin categoría'})`);
                }
            } else if (oldProducto) {
                if (oldProducto.venta !== productoData.venta) detalles.push(`Venta: $${oldProducto.venta} -> $${productoData.venta}`);
                if (oldProducto.costo !== productoData.costo) detalles.push(`Costo: $${oldProducto.costo} -> $${productoData.costo}`);
                if (oldProducto.stock !== productoData.stock) {
                    const diffStock = (Number(productoData.stock) || 0) - (Number(oldProducto.stock) || 0);
                    detalles.push(`Stock: ${oldProducto.stock} -> ${productoData.stock} (${diffStock >= 0 ? '+' : ''}${diffStock})`);
                    if (diffStock !== 0) extraLog.deltaStock = diffStock;
                }
                if (!!oldProducto.publicarEnWeb !== !!productoData.publicarEnWeb) {
                    detalles.push(`Tiendanube: ${productoData.publicarEnWeb ? 'Publicado' : 'Oculto'}`);
                }
                if (productoData.publicarEnWeb && oldProducto.categoriaWeb !== productoData.categoriaWeb) {
                    detalles.push(`Cat. TN: ${oldProducto.categoriaWeb || 'Ninguna'} -> ${productoData.categoriaWeb || 'Ninguna'}`);
                }
            }
            if (detalles.length > 0 || isNew) {
                await logProducto(finalId, productoData.nombre, isNew ? 'creación' : 'edición', detalles.join(' | '), extraLog);
            }
        });

        if (productoModal) productoModal.hide();
        showToast(`Producto ${isNew ? 'creado' : 'actualizado'} correctamente.`);
    } catch (e) {
        console.error('Error al guardar el producto:', e);
        showToast('Ocurrió un error al guardar el producto.', 'fa-times-circle', '#dc3545');
        saveButton.disabled = false;
        saveButton.innerHTML = originalButtonContent;
    }
}

async function addUniqueItem(collectionName, itemName) {
    if (!itemName) return;
    const itemNormalizado = normalizeString(itemName);
    
    // OPTIMIZACIÓN: Revisamos la caché local antes de gastar una lectura de BD
    if (collectionName === 'marcas' && getMarcas().some(m => normalizeString(m) === itemNormalizado)) return;
    if (collectionName === 'colores' && getColores().some(c => normalizeString(c) === itemNormalizado)) return;
    if (collectionName === 'rubros' && getRubros().some(r => normalizeString(r) === itemNormalizado)) return;

    const itemRef = collection(db, collectionName);
    const q = query(itemRef, where('nombre', '==', itemNormalizado));
    const querySnapshot = await getDocs(q);
    if (querySnapshot.empty) {
        await addDoc(itemRef, { nombre: itemNormalizado });
    }
}

async function handleDelete(e) {
    const id = e.target.closest('.btn-eliminar-producto').dataset.id;
    const confirmado = await showConfirmationModal('¿Estás seguro de que deseas eliminar este producto?');
    if (confirmado) {
        try {
            const prodToDelete = listaCompletaProductos.find(p => p.id === id);
            await deleteDocument('productos', id);
            if (prodToDelete) {
                const { logProducto } = await import('../utils.js');
                await logProducto(id, prodToDelete.nombre, 'eliminación', 'Producto eliminado del sistema');
            }
            await showAlertModal('Producto eliminado.');
        } catch (e) {
            console.error('Error al eliminar el producto:', e);
            await showAlertModal('Ocurrió un error al eliminar el producto.');
        }
    }
}

/**
 * Actualiza los campos de precio de todas las variantes en el modal
 * basándose en los valores de los campos principales del producto.
 */
function actualizarPreciosVariantes() {
    if (!modalProductoTieneVariantes || !modalProductoTieneVariantes.checked || !modalVariantesTbody) {
        return;
    }

    const mainCosto = parseFloat(productoCosto.value) || 0;
    const mainVenta = parseFloat(productoVenta.value) || 0;

    const filas = modalVariantesTbody.querySelectorAll('tr:not(.variant-settings-row)');
    filas.forEach(filaMain => {
        const filaSettings = filaMain.nextElementSibling;
        if (!filaSettings) return;

        const iCosto = filaSettings.querySelector('.var-costo');
        const iGanancia = filaSettings.querySelector('.var-ganancia');
        const iVenta = filaSettings.querySelector('.var-venta');

        // Asignamos los nuevos valores base a los campos de la variante
        iCosto.value = mainCosto > 0 ? mainCosto.toFixed(2) : '';
        iVenta.value = mainVenta > 0 ? mainVenta.toFixed(2) : '';

        // Recalculamos la ganancia de la variante con los nuevos valores
        if (mainCosto > 0 && mainVenta > mainCosto) {
            const ganancia = ((mainVenta - mainCosto) / mainCosto) * 100;
            iGanancia.value = ganancia.toFixed(2);
        } else {
            iGanancia.value = '';
        }
    });
}

/**
 * Calcula el precio para la web basándose en el precio de venta y el recargo.
 */
const calcularPrecioWeb = () => {
    if (!productoVenta || !tnRecargo || !tnPrecioBase || !tnPrecioFinal) return;
    const precioBase = parseFloat(productoVenta.value) || 0;
    const recargo = parseFloat(tnRecargo.value) || 0;
    const precioCalculado = Math.round(precioBase * (1 + recargo / 100));
    tnPrecioBase.value = precioBase.toFixed(2);
    tnPrecioFinal.value = precioCalculado;
};

function updatePorcentajeField() {
    if (!productoCosto || !productoVenta || !productoPorcentaje) return;
    const costo = parseFloat(productoCosto.value) || 0;
    const venta = parseFloat(productoVenta.value) || 0;
    let porcentaje = '0.00';
    if (costo > 0) {
        porcentaje = ((venta - costo) / costo * 100).toFixed(2);
    } else if (costo === 0 && venta > 0) {
        porcentaje = "100+";
    } else if (costo === 0 && venta === 0) {
        porcentaje = productoPorcentaje.value.replace('%', '') || String(getDefaultProfitMargin());
    }
    calcularPrecioWeb(); // <-- CORRECCIÓN: Llamamos al recálculo web aquí.
    productoPorcentaje.value = `${porcentaje}%`;
    actualizarPreciosVariantes(); // Sincronizamos variantes
}

function updateVentaField() {
    if (!productoCosto || !productoVenta || !productoPorcentaje) return;
    const costo = parseFloat(productoCosto.value) || 0;
    let porcentajeStr = productoPorcentaje.value.replace('%', '').replace('+', '');
    const porcentaje = parseFloat(porcentajeStr) || 0;
    if (!isNaN(costo) && !isNaN(porcentaje) && costo >= 0) {
        const venta = costo * (1 + porcentaje / 100);
        const ventaRedondeada = roundUpToNearest50(venta);
        if (productoVenta.value !== ventaRedondeada.toFixed(2)) {
            productoVenta.value = ventaRedondeada.toFixed(2);
            calcularPrecioWeb(); // <-- CORRECCIÓN: Llamamos al recálculo web aquí también.
            actualizarPreciosVariantes(); // Sincronizamos variantes
        }
    }
}

function handleSort(e) {
    const header = e.target.closest('.sortable-header');
    if (!header) return;
    const sortBy = header.dataset.sortBy;
    const sortDirection = currentSortColumn === sortBy && currentSortDirection === 'asc' ? 'desc' : 'asc';
    currentSortColumn = sortBy;
    currentSortDirection = sortDirection;
    aplicarFiltrosYRenderizar();
}

async function handleActualizacionMasiva() {
    if (!updateField || !updateAmount || !updateTypePercentage) return;
    const field = updateField.value;
    const type = updateTypePercentage.checked ? 'percentage' : 'fixed';
    const amount = parseFloat(updateAmount.value);
    const fieldNameText = field === 'venta' ? 'Precio de Venta' : 'Precio de Costo';

    if (isNaN(amount) || amount === 0) {
        await showAlertModal('Por favor, ingresá un monto válido para la actualización.');
        return;
    }
    if (productosFiltradosActuales.length === 0) {
        await showAlertModal('No hay productos filtrados para actualizar.');
        return;
    }

    const confirmado = await showConfirmationModal(`¿Estás seguro de que quieres actualizar el "${fieldNameText}" de ${productosFiltradosActuales.length} productos? Esta acción también ajustará los precios de venta si se modifica el costo.`);
    if (!confirmado) return;

    const batch = writeBatch(db);
    const { getAuth } = await import("https://www.gstatic.com/firebasejs/9.6.1/firebase-auth.js");
    const userEmail = getAuth().currentUser ? getAuth().currentUser.email : 'Sistema';

    productosFiltradosActuales.forEach(p => {
        const docRef = doc(db, 'productos', p.id);
        let updateData = {};
        let detailsMsg = `Actualización masiva (${type === 'percentage' ? amount + '%' : formatCurrency(amount)} en ${fieldNameText})`;

        if (p.tieneVariantes && p.variantes && p.variantes.length > 0) {
            // Lógica para productos con variantes
            const nuevasVariantes = p.variantes.map(v => {
                const varianteActualizada = { ...v };
                if (field === 'costo') {
                    const oldCost = v.costo !== undefined ? v.costo : (p.costo || 0);
                    let newCost = type === 'percentage' ? oldCost * (1 + amount / 100) : oldCost + amount;
                    newCost = newCost < 0 ? 0 : newCost;
                    varianteActualizada.costo = newCost;

                    const oldSale = v.venta !== undefined ? v.venta : (p.venta || 0);
                    if (oldCost > 0) {
                        const profitPercentage = (oldSale - oldCost) / oldCost;
                        varianteActualizada.venta = roundUpToNearest50(newCost * (1 + profitPercentage));
                    }
                } else { // field === 'venta'
                    const oldSale = v.venta !== undefined ? v.venta : (p.venta || 0);
                    let newSale = type === 'percentage' ? oldSale * (1 + amount / 100) : oldSale + amount;
                    newSale = newSale < 0 ? 0 : newSale;
                    varianteActualizada.venta = roundUpToNearest50(newSale);
                }
                return varianteActualizada;
            });
            updateData.variantes = nuevasVariantes;
        } else {
            // Lógica para productos simples (la que ya existía)
            if (field === 'costo') {
                const oldCost = p.costo || 0;
                let newCost = type === 'percentage' ? oldCost * (1 + amount / 100) : oldCost + amount;
                newCost = newCost < 0 ? 0 : newCost;
                updateData.costo = newCost;
                if (oldCost > 0) {
                    const profitPercentage = (p.venta - oldCost) / oldCost;
                    const newSalePrice = newCost * (1 + profitPercentage);
                    updateData.venta = roundUpToNearest50(newSalePrice);
                }
            } else {
                const oldSalePrice = p.venta || 0;
                let newSalePrice = type === 'percentage' ? oldSalePrice * (1 + amount / 100) : oldSalePrice + amount;
                newSalePrice = newSalePrice < 0 ? 0 : newSalePrice;
                updateData.venta = roundUpToNearest50(newSalePrice);
            }
        }

        updateData.fechaUltimoCambioPrecio = Timestamp.now();
        batch.update(docRef, updateData);

        const logRef = doc(collection(db, 'productos_logs'));
        batch.set(logRef, {
            productoId: p.id,
            productoNombre: p.nombre,
            accion: 'actualización masiva',
            detalles: detailsMsg,
            usuario: userEmail,
            fecha: new Date()
        });
    });

    try {
        await batch.commit();
        await showAlertModal('¡Actualización masiva completada con éxito!');
    } catch (e) {
        console.error('Error al realizar la actualización masiva:', e);
        await showAlertModal('Ocurrió un error al realizar la actualización masiva.');
    }
}

async function exportarProductosAExcel() {
    const productosAExportar = productosFiltradosActuales;
    if (productosAExportar.length === 0) {
        await showAlertModal('No hay productos en la lista actual para exportar.');
        return;
    }
    const capitalize = (s) => s && typeof s === 'string' ? s.charAt(0).toUpperCase() + s.slice(1) : '';
    
    const data = [];
    
    productosAExportar.forEach(p => {
        const ultimaActualizacion = p.fechaUltimoCambioPrecio?.toDate()?.toLocaleDateString('es-AR') || 'N/A';
        const marca = capitalize(p.marca);
        const color = capitalize(p.color);
        const rubro = capitalize(p.rubro);

        if (p.tieneVariantes && p.variantes && p.variantes.length > 0) {
            p.variantes.forEach(v => {
                const c = v.costo !== undefined ? v.costo : p.costo;
                const ve = v.venta !== undefined ? v.venta : p.venta;
                let ganancia = '0';
                if (c > 0) ganancia = (((ve - c) / c) * 100).toFixed(2);
                else if (c === 0 && ve > 0) ganancia = '100';

                data.push([
                    v.codigo || 'N/A', 
                    `${p.nombre} - ${v.nombre}`, 
                    marca, color, rubro,
                    c?.toFixed(2) || '0.00', 
                    ve?.toFixed(2) || '0.00', 
                    ganancia,
                    v.stock || 0, 
                    p.stockMinimo || 0, 
                    ultimaActualizacion
                ]);
            });
        } else {
            let ganancia = '0';
            if (p.costo > 0) ganancia = (((p.venta - p.costo) / p.costo) * 100).toFixed(2);
            else if (p.costo === 0 && p.venta > 0) ganancia = '100';
            
            data.push([
                p.codigo || 'N/A', p.nombre || 'N/A', marca, color, rubro,
                p.costo?.toFixed(2) || '0.00', p.venta?.toFixed(2) || '0.00', ganancia,
                p.stock || 0, p.stockMinimo || 0, ultimaActualizacion
            ]);
        }
    });
    
    const headers = ["Codigo", "Nombre", "Marca", "Color", "Rubro", "Costo", "Venta", "Porcentaje", "Stock", "Stock Minimo", "Fecha Ultimo Cambio Precio"];
    const csvContent = [
        headers.join(';'),
        ...data.map(row => row.map(item => {
            const stringItem = String(item);
            return stringItem.includes(';') || stringItem.includes('"') || stringItem.includes('\n') ? `"${stringItem.replace(/"/g, '""')}"` : stringItem;
        }).join(';'))
    ].join('\n');
    const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `productos_exportados_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

async function handleOptimizarImagenesMasivo(e) {
    const btn = e.currentTarget;
    if (productosFiltradosActuales.length === 0) {
        return showToast('No hay productos filtrados para optimizar.', 'fa-info-circle', '#f6c23e');
    }

    const confirmado = await showConfirmationModal(
        `¿Deseas revisar y optimizar las imágenes de los <strong>${productosFiltradosActuales.length}</strong> productos filtrados?<br><br>
        El sistema descargará, cuadrará a 1024x1024 y subirá a Firebase <b>solo</b> las fotos que no sean cuadradas.<br><br>
        Al actualizarse en la base de datos, Tiendanube las reemplazará solas. <br><br><small class="text-danger">Aviso: No cierres la pestaña durante el proceso.</small>`,
        "Optimización Masiva de Imágenes"
    );
    if (!confirmado) return;

    const progress = showProgressModal("Optimizando Imágenes Masivamente");
    
    let procesados = 0;
    let modificados = 0;
    const total = productosFiltradosActuales.length;

    try {
        const { uploadProductImage, autoSquareImageIfNeeded } = await import('../utils.js'); // Ya estaba importado, pero lo dejamos por claridad
        
        for (const p of productosFiltradosActuales) {
            procesados++;
            const progressPercentage = (procesados / total) * 100;
            progress.update(progressPercentage, `Procesando ${procesados} de ${total}...`, `Revisando: <strong>${p.nombre}</strong>`);
            
            let productChanged = false;
            let newImagenes = [...(p.imagenes || [])];
            let newVariantes = p.tieneVariantes && p.variantes ? JSON.parse(JSON.stringify(p.variantes)) : [];
            
            for (let i = 0; i < newImagenes.length; i++) {
                const fixedFile = await autoSquareImageIfNeeded(newImagenes[i], `autofix_${Date.now()}_${i}`);
                if (fixedFile) {
                    const newUrl = await uploadProductImage(fixedFile, p.id, i, p.nombre, p.codigo);
                    newImagenes[i] = newUrl;
                    productChanged = true;
                }
            }
            
            if (p.tieneVariantes) {
                for (let i = 0; i < newVariantes.length; i++) {
                    if (newVariantes[i].imagenUrl) {
                        const fixedFile = await autoSquareImageIfNeeded(newVariantes[i].imagenUrl, `autofix_var_${Date.now()}_${i}`);
                        if (fixedFile) {
                            const newUrl = await uploadProductImage(fixedFile, p.id, `var_${i}`, `${p.nombre}-${newVariantes[i].nombre}`, newVariantes[i].codigo);
                            newVariantes[i].imagenUrl = newUrl;
                            productChanged = true;
                        }
                    }
                }
            }
            
            if (productChanged) {
                modificados++;
                await updateDocument('productos', p.id, {
                    imagenes: newImagenes,
                    ...(p.tieneVariantes ? { variantes: newVariantes } : {})
                });
            }
        }
        
        progress.finish(
            "¡Optimización Completada!",
            `Se revisaron ${procesados} productos.<br>Se corrigieron las fotos de <strong>${modificados}</strong> productos.<br><br>Tiendanube se actualizará en breve.`
        );
    } catch (error) {
        console.error("Error en optimización masiva:", error);
        progress.error("Ocurrió un error durante la optimización. Revisa la consola para más detalles.");
    }
}

async function handleFileUpload(event) {
    const file = event.target.files[0];
    if (!file) return;

    const loader = document.getElementById('loader-overlay');
    const importButton = document.getElementById('btnImportarProductos');
    const reader = new FileReader();

    reader.onload = async (e) => {
        const csvContent = e.target.result;
        const rows = csvContent.trim().split('\n');
        const headersRow = rows.shift();
        const headers = headersRow.split(';').map(h => h.trim().replace(/"/g, ''));

        if (rows.length === 0) {
            await showAlertModal("El archivo CSV está vacío o no tiene un formato válido.");
            return;
        }

        const confirmado = await showConfirmationModal(`Se encontraron ${rows.length} productos en el archivo. ¿Deseas continuar?`, "Confirmar Importación");
        if (!confirmado) {
            event.target.value = '';
            return;
        }

        if (loader) loader.classList.remove('d-none');
        if (importButton) importButton.disabled = true;

        let productosAgregados = 0, productosActualizados = 0;
        try {
            const batch = writeBatch(db);
            
            // OPTIMIZACIÓN: Usamos los productos en caché en lugar de descargar la base entera de nuevo
            const productosExistentes = {};
            listaCompletaProductos.forEach(data => {
                if (data.codigo) productosExistentes[data.codigo] = data;
            });

            const nuevasCategorias = { marcas: new Set(), colores: new Set(), rubros: new Set() };

            for (const row of rows) {
                if (row.trim() === '') continue;
                const values = row.split(';');
                const productoCSV = headers.reduce((obj, header, index) => {
                    const keyMap = {
                        "Codigo": "codigo", "Nombre": "nombre", "Marca": "marca", "Color": "color",
                        "Rubro": "rubro", "Costo": "costo", "Venta": "venta", "Stock": "stock",
                        "Stock Minimo": "stockMinimo", "Porcentaje": "porcentajeGanancia"
                    };
                    const key = keyMap[header];
                    if (key) obj[key] = (values[index] || '').trim().replace(/"/g, '');
                    return obj;
                }, {});

                if (!productoCSV.codigo || !productoCSV.nombre) continue;

                const costo = parseFloat((productoCSV.costo || '0').replace('$', '').trim()) || 0;
                const ventaCSV = parseFloat((productoCSV.venta || '0').replace('$', '').trim());
                const porcentajeCSV = parseFloat((productoCSV.porcentajeGanancia || '0').replace('%', '').trim());
                let ventaFinal = (ventaCSV > 0) ? ventaCSV : (costo * (1 + (porcentajeCSV / 100)));
                const ventaRedondeada = roundUpToNearest50(ventaFinal);

                const productoData = {
                    nombre: productoCSV.nombre, nombre_lowercase: productoCSV.nombre.toLowerCase(),
                    codigo: productoCSV.codigo, 
                    marca: normalizeString(productoCSV.marca || ''), 
                    color: normalizeString(productoCSV.color || ''),
                    rubro: normalizeString(productoCSV.rubro || ''), 
                    costo: costo, venta: ventaRedondeada,
                    stock: parseInt(productoCSV.stock, 10) || 0, stockMinimo: parseInt(productoCSV.stockMinimo, 10) || 0,
                    fechaUltimoCambioPrecio: Timestamp.now(),
                    publicarEnWeb: false, // Por seguridad no se publican solos al importar masivamente
                    descripcionWeb: '',
                    peso: 0,
                    alto: 0,
                    ancho: 0,
                    profundidad: 0,
                    categoriaWeb: ''
                };

                const productoExistente = productosExistentes[productoData.codigo];
                if (productoExistente) {
                    const docRef = doc(db, 'productos', productoExistente.id);
                    batch.update(docRef, productoData);
                    productosActualizados++;
                } else {
                    const newDocRef = doc(collection(db, 'productos'));
                    batch.set(newDocRef, productoData);
                    productosAgregados++;
                }
                if (productoData.marca) nuevasCategorias.marcas.add(productoData.marca);
                if (productoData.color) nuevasCategorias.colores.add(productoData.color);
                if (productoData.rubro) nuevasCategorias.rubros.add(productoData.rubro);
            }
            await batch.commit();
            for (const marca of nuevasCategorias.marcas) await addUniqueItem('marcas', marca);
            for (const color of nuevasCategorias.colores) await addUniqueItem('colores', color);
            for (const rubro of nuevasCategorias.rubros) await addUniqueItem('rubros', rubro);

            await showAlertModal(`¡Importación completada!<br>- Nuevos: <strong>${productosAgregados}</strong><br>- Actualizados: <strong>${productosActualizados}</strong>`);
        } catch (error) {
            console.error("Error durante la importación masiva:", error);
            await showAlertModal("Ocurrió un error durante la importación.");
        } finally {
            if (loader) loader.classList.add('d-none');
            if (importButton) importButton.disabled = false;
            event.target.value = '';
        }
    };
    reader.readAsText(file, 'UTF-8');
}

function abrirProductoModal(modo, producto = null) {
    if (!productoId) {
        init();
    }

    if (productoCodigo) productoCodigo.classList.remove('is-invalid');
    if (productoCosto && typeof productoCosto._resetIvaControls === 'function') {
        productoCosto._resetIvaControls();
    }
    const modalTitle = document.getElementById('productoModalLabel');
    const saveButton = document.getElementById('btnGuardarProducto');

    resetProductoModal();

    if (modo === 'editar' && producto) {
        modalTitle.textContent = 'Editar Producto';
        saveButton.textContent = 'Guardar Cambios';
        productoId.value = producto.id ?? '';
        productoCodigo.value = producto.codigo ?? '';
    } else if (modo === 'duplicar' && producto) {
        modalTitle.textContent = 'Duplicar Producto';
        saveButton.textContent = 'Crear Producto';
        productoId.value = '';
        productoCodigo.value = '';
    }

    if (modo === 'editar' || modo === 'duplicar') {
        productoNombre.value = producto.nombre ?? '';
        const marcaWarningEl = document.getElementById('producto-marca-warning');
        const normMarcaProd = normalizeString(producto.marca ?? '');
        populateMarcaSelect(productoMarca, { preserveValue: false });
        if (normMarcaProd && !Array.from(productoMarca.options).some(o => o.value === normMarcaProd)) {
            const optM = document.createElement('option');
            optM.value = normMarcaProd;
            optM.textContent = `⚠️ ${capitalizeFirstLetter(normMarcaProd)} (No estandarizada)`;
            productoMarca.appendChild(optM);
            if (marcaWarningEl) {
                marcaWarningEl.textContent = `⚠️ La marca "${capitalizeFirstLetter(normMarcaProd)}" no está en el catálogo oficial.`;
                marcaWarningEl.classList.remove('d-none');
            }
        } else if (marcaWarningEl) {
            marcaWarningEl.classList.add('d-none');
        }
        productoMarca.value = normMarcaProd;
        productoColor.value = producto.color ?? '';
        const rubroWarningEl = document.getElementById('producto-rubro-warning');
        const normRubroProd = normalizeString(producto.rubro ?? '');
        populateRubroSelect(productoRubro, { preserveValue: false });
        if (!normRubroProd) {
            productoRubro.value = '';
            productoRubro.classList.add('is-invalid');
            if (rubroWarningEl) {
                rubroWarningEl.textContent = '⚠️ Este producto no tiene rubro asignado. Selecciona uno obligatorio antes de guardar.';
                rubroWarningEl.classList.remove('d-none');
            }
        } else {
            const optExists = Array.from(productoRubro.options).some(o => o.value === normRubroProd);
            if (!optExists) {
                const opt = document.createElement('option');
                opt.value = normRubroProd;
                opt.textContent = `⚠️ ${capitalizeFirstLetter(normRubroProd)} (No estandarizado)`;
                productoRubro.appendChild(opt);
                if (rubroWarningEl) {
                    rubroWarningEl.textContent = `⚠️ El rubro "${capitalizeFirstLetter(normRubroProd)}" no está en el catálogo oficial. Te sugerimos elegir un rubro estandarizado.`;
                    rubroWarningEl.classList.remove('d-none');
                }
            } else if (rubroWarningEl) {
                rubroWarningEl.classList.add('d-none');
            }
            productoRubro.value = normRubroProd;
            productoRubro.classList.remove('is-invalid');
        }
        // --- INICIO DE LA CORRECCIÓN ---
        // Si el producto tiene variantes, los precios principales del formulario
        // deben reflejar los de la primera variante para consistencia.
        if (producto.tieneVariantes && producto.variantes && producto.variantes.length > 0) {
            productoCosto.value = producto.variantes[0].costo ?? producto.costo ?? 0;
            productoVenta.value = producto.variantes[0].venta ?? producto.venta ?? 0;
        } else {
            productoCosto.value = producto.costo ?? 0;
            productoVenta.value = producto.venta ?? 0;
        }
        // --- FIN DE LA CORRECCIÓN ---
        productoStock.value = producto.stock ?? 0;
        productoStockMinimo.value = producto.stockMinimo ?? 0;
        document.getElementById('producto-generico').checked = producto.isGeneric ?? false;
        document.getElementById('producto-margen-generico').value = producto.genericProfitMargin ?? getDefaultProfitMargin();
        document.getElementById('producto-destacado').checked = producto.isFeatured ?? false;
        
        if (modalProductoTieneVariantes) {
            // --- INICIO DE LA MODIFICACIÓN PARA CARGAR DATOS DE DESTAQUE ---
            if (productoEnOfertaWeb) {
                const enOferta = (producto.promotional_price || 0) > 0;
                productoEnOfertaWeb.checked = enOferta;
                productoOfertaFields.style.display = enOferta ? 'block' : 'none';
                if (productoPrecioPromocional) productoPrecioPromocional.value = producto.promotional_price || '';
            }
            modalProductoTieneVariantes.checked = producto.tieneVariantes || false;
            modalProductoTieneVariantes.dispatchEvent(new Event('change'));
            if (modalVariantesTbody) modalVariantesTbody.innerHTML = '';
            if (producto.tieneVariantes && producto.variantes) {
                producto.variantes.forEach(v => agregarFilaVarianteModal(v));
            }
        }
        
        if (productoPublicarWeb) productoPublicarWeb.checked = producto.publicarEnWeb ?? false;
        if (productoEcommerceFields) {
            // --- INICIO DE LA CORRECCIÓN ---
            // Disparamos el evento 'change' manualmente para que la UI se actualice
            // y la pestaña se habilite/deshabilite correctamente.
            productoPublicarWeb.dispatchEvent(new Event('change'));
            productoEcommerceFields.style.display = producto.publicarEnWeb ? 'flex' : 'none';
        }
    if (quillModal) quillModal.root.innerHTML = producto.descripcionWeb ?? '';
        if (productoPeso) productoPeso.value = producto.peso ?? 0;
        if (productoAlto) productoAlto.value = producto.alto ?? 0;
        if (productoAncho) productoAncho.value = producto.ancho ?? 0;
        if (productoProfundidad) productoProfundidad.value = producto.profundidad ?? 0;
        if (productoCategoriaWeb) {
            if (tnPrecioBase) tnPrecioBase.value = producto.venta?.toFixed(2) || '0.00';
            if (tnRecargo) tnRecargo.value = getAppConfig().tiendanube?.surchargePercentage || 10;
            if (tnPrecioFinal) tnPrecioFinal.value = producto.precio_web || 0;
            
            // --- INICIO DE LA CORRECCIÓN ---
            // Comparamos el precio guardado con el que se calcularía. Si son diferentes,
            // significa que el usuario guardó un precio manual y no debemos recalcularlo al abrir.
            const recargo = parseFloat(tnRecargo.value) || 0;
            const precioCalculado = (producto.venta || 0) * (1 + recargo / 100);
            if (Math.abs(precioCalculado - (producto.precio_web || 0)) < 0.01) {
                if(tnRecargo) tnRecargo.dispatchEvent(new Event('input')); // Solo recalculamos si el precio no fue modificado manualmente.
            }
            if (productoSeoTitulo) productoSeoTitulo.value = producto.seo_title || ''; // NUEVO
            if (productoSeoDescripcion) productoSeoDescripcion.value = producto.seo_description || ''; // NUEVO
            if (producto.categoriaWeb && !Array.from(productoCategoriaWeb.options).some(o => o.value === producto.categoriaWeb)) {
                const opt = document.createElement('option');
                opt.value = producto.categoriaWeb; opt.textContent = producto.categoriaWeb;
                productoCategoriaWeb.appendChild(opt);
            }
            productoCategoriaWeb.value = producto.categoriaWeb ?? '';
        }
        modalImagenes = (producto.imagenes || []).map(url => ({ type: 'existing', url }));
        renderModalImagenesPreview();
        document.getElementById('generic-profit-fields').style.display = producto.isGeneric ? 'block' : 'none';
        updatePorcentajeField();
    }
    if (productoModal) productoModal.show();
}

function handleEdit(e) {
    const id = e.target.closest('.btn-editar-producto').dataset.id;
    const producto = listaCompletaProductos.find(p => p.id === id);
    if (producto) abrirProductoModal('editar', producto);
}

function handleDuplicate(e) {
    const id = e.target.closest('.btn-duplicar-producto').dataset.id;
    const producto = listaCompletaProductos.find(p => p.id === id);
    if (producto) abrirProductoModal('duplicar', producto);
}

function handleNewProduct() {
    resetProductoModal();
    if (productoModal) productoModal.show();
}

async function handleCodigoBlur() {
    productoCodigo.classList.remove('is-invalid');
    const codigo = productoCodigo.value.trim();
    const idProductoActual = productoId.value;
    if (codigo === '' || codigo === 'VARIOS') return;

    const productoExistente = listaCompletaProductos.find(p => p.codigo === codigo);
    if (productoExistente) {
        if (productoExistente.id === idProductoActual) return;

        productoCodigo.classList.add('is-invalid');
        const confirmado = await showConfirmationModal(
            `El código <strong>${codigo}</strong> ya está en uso para:<br><strong class="text-primary">"${productoExistente.nombre}"</strong>.<br>¿Deseas editar ese producto?`,
            "Código Duplicado", { confirmText: 'Sí, editar', cancelText: 'No, cambiar código' }
        );
        if (confirmado) {
            abrirProductoModal('editar', productoExistente);
        } else {
            productoCodigo.focus();
            productoCodigo.select();
        }
    }
}

function resetProductoModal() {
    if (!formProducto) return;
    formProducto.reset();
    productoId.value = '';
    modalProductoLabel.textContent = 'Nuevo Producto';
    const saveButton = document.getElementById('btnGuardarProducto');
    if (saveButton) saveButton.textContent = 'Crear Producto';
        if (saveButton) saveButton.disabled = false;
    if (quillModal) quillModal.root.innerHTML = '';
    const genericProfitFields = document.getElementById('generic-profit-fields');
    if (genericProfitFields) genericProfitFields.style.display = 'none';
    if (productoCodigo) productoCodigo.classList.remove('is-invalid');
    if (productoCosto && typeof productoCosto._resetIvaControls === 'function') {
        productoCosto._resetIvaControls();
    }
    if (productoRubro) {
        populateRubroSelect(productoRubro, { preserveValue: false });
        productoRubro.value = '';
        productoRubro.classList.remove('is-invalid');
    }
    if (productoMarca) {
        populateMarcaSelect(productoMarca, { preserveValue: false });
        productoMarca.value = '';
    }
    const marcaWarningEl = document.getElementById('producto-marca-warning');
    if (marcaWarningEl) marcaWarningEl.classList.add('d-none');
    const rubroWarningEl = document.getElementById('producto-rubro-warning');
    if (rubroWarningEl) rubroWarningEl.classList.add('d-none');
    
    if (productoEnOfertaWeb) productoEnOfertaWeb.checked = false;
    // --- INICIO DE LA MODIFICACIÓN: Porcentaje por defecto ---
    if (productoPorcentaje) {
        const defMargin = String(getDefaultProfitMargin());
        productoPorcentaje.value = defMargin;
        const margenGenEl = document.getElementById('producto-margen-generico');
        if (margenGenEl) margenGenEl.value = defMargin;
    }
    // --- FIN DE LA MODIFICACIÓN ---
    if (productoOfertaFields) productoOfertaFields.style.display = 'none';
    if (productoPrecioPromocional) productoPrecioPromocional.value = '';
    // --- FIN DE LA MODIFICACIÓN ---

    if (tnPrecioBase) tnPrecioBase.value = '';
    if (tnRecargo) tnRecargo.value = getAppConfig().tiendanube?.surchargePercentage || 10;
    if (tnPrecioFinal) tnPrecioFinal.value = '';
    if (productoSeoTitulo) productoSeoTitulo.value = ''; // NUEVO
    if (productoSeoDescripcion) productoSeoDescripcion.value = ''; // NUEVO
    if (modalVariantesTbody) modalVariantesTbody.innerHTML = '';
    if (modalProductoTieneVariantes) {
        modalProductoTieneVariantes.checked = false;
        modalProductoTieneVariantes.dispatchEvent(new Event('change'));
    }
    
    modalImagenes = [];
    if(productoImagenesInput) productoImagenesInput.value = '';
    renderModalImagenesPreview();
    if (productoImagenUrlInput) productoImagenUrlInput.value = '';
    
    // Volver a la primera pestaña de forma automática
    const firstTabEl = document.querySelector('#productoModalTabs button[data-bs-target="#general-pane"]');
    if (firstTabEl && window.bootstrap) {
        const tab = new bootstrap.Tab(firstTabEl);
        tab.show();
    }
}

// --- LÓGICA DEL MODAL KARDEX / HISTORIAL COMPLETO DEL PRODUCTO ---
let historialModalInstance = null;
let historialLogsCache = [];
let historialFiltroActivo = 'todos';
let historialProductoActualId = null;

function inferDeltaStockFromLog(log) {
    if (typeof log.deltaStock === 'number' && !isNaN(log.deltaStock)) {
        return log.deltaStock;
    }
    const detalles = String(log.detalles || '');
    // Fallback para registros viejos de ingreso express: "Suma Stock: +4"
    const matchSuma = detalles.match(/Suma Stock:\s*([+-]?\d+)/i);
    if (matchSuma) return parseInt(matchSuma[1], 10);
    // Fallback para ediciones viejas: "Stock: 5 -> 9"
    const matchStock = detalles.match(/Stock:\s*(\d+)\s*->\s*(\d+)/i);
    if (matchStock) return parseInt(matchStock[2], 10) - parseInt(matchStock[1], 10);
    return null;
}

function getHistorialCategory(accionRaw) {
    const a = normalizeString(accionRaw || '');
    if (a === 'venta') return 'ventas';
    if (a === 'devolucion' || a === 'anulacion') return 'devoluciones';
    if (a === 'ingreso express' || a === 'creacion' || a === 'ingreso') return 'ingresos';
    return 'precios';
}

function renderHistorialKardexTabla() {
    const tbody = document.getElementById('historial-tbody');
    if (!tbody) return;

    // 1. Calcular KPIs en base a todos los registros cargados en memoria
    let totalIngresado = 0;
    let totalVendido = 0;
    let cantVentas = 0;
    let totalDevuelto = 0;

    historialLogsCache.forEach(log => {
        const delta = inferDeltaStockFromLog(log);
        const cat = getHistorialCategory(log.accion);
        if (cat === 'ventas') {
            cantVentas++;
            totalVendido += delta !== null ? Math.abs(delta) : 0;
        } else if (cat === 'devoluciones') {
            totalDevuelto += delta !== null ? Math.abs(delta) : 0;
        } else if (delta !== null && delta > 0) {
            totalIngresado += delta;
        }
    });

    const elKpiIng = document.getElementById('kpi-hist-ingresado');
    const elKpiVend = document.getElementById('kpi-hist-vendido');
    const elKpiVendSub = document.getElementById('kpi-hist-vendido-sub');
    const elKpiIngSub = document.getElementById('kpi-hist-ingresado-sub');
    if (elKpiIng) elKpiIng.textContent = `+${totalIngresado} u.`;
    if (elKpiIngSub) elKpiIngSub.textContent = totalDevuelto > 0 ? `Incluye +${totalDevuelto} u. devueltas aparte` : 'Ingresos registrados';
    if (elKpiVend) elKpiVend.textContent = `${totalVendido} u.`;
    if (elKpiVendSub) elKpiVendSub.textContent = `${cantVentas} venta${cantVentas === 1 ? '' : 's'} registrada${cantVentas === 1 ? '' : 's'}`;

    // 2. Filtrar según pestaña activa
    let logsFiltrados = historialLogsCache;
    if (historialFiltroActivo !== 'todos') {
        logsFiltrados = historialLogsCache.filter(log => {
            const cat = getHistorialCategory(log.accion);
            if (historialFiltroActivo === 'ingresos') {
                const delta = inferDeltaStockFromLog(log);
                return cat === 'ingresos' || (delta !== null && delta > 0 && cat !== 'devoluciones');
            }
            return cat === historialFiltroActivo;
        });
    }

    if (logsFiltrados.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="text-center py-4 text-muted">No hay movimientos para este filtro.</td></tr>';
        return;
    }

    tbody.innerHTML = logsFiltrados.map(log => {
        const date = log.fecha?.toDate ? log.fecha.toDate() : new Date(log.fecha);
        const dateStr = isNaN(date) ? '-' : date.toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' });
        const accNorm = normalizeString(log.accion || '');
        const delta = inferDeltaStockFromLog(log);

        let badgeColor = 'bg-secondary';
        let iconAccion = 'fa-info-circle';
        if (accNorm === 'venta') { badgeColor = 'bg-primary'; iconAccion = 'fa-shopping-cart'; }
        else if (accNorm === 'devolucion') { badgeColor = 'bg-info text-dark'; iconAccion = 'fa-undo-alt'; }
        else if (accNorm === 'ingreso express') { badgeColor = 'bg-success'; iconAccion = 'fa-truck-loading'; }
        else if (accNorm === 'creacion') { badgeColor = 'bg-success bg-opacity-75'; iconAccion = 'fa-plus-circle'; }
        else if (accNorm === 'edicion') { badgeColor = 'bg-warning text-dark'; iconAccion = 'fa-pen'; }
        else if (accNorm === 'eliminacion') { badgeColor = 'bg-danger'; iconAccion = 'fa-trash'; }
        else if (accNorm === 'actualizacion masiva') { badgeColor = 'bg-dark'; iconAccion = 'fa-layer-group'; }

        let cantHtml = '<span class="text-muted">-</span>';
        if (delta !== null && delta !== 0) {
            if (delta > 0) {
                cantHtml = `<span class="badge bg-success bg-opacity-10 text-success border border-success fw-bold">+${delta} u.</span>`;
            } else {
                cantHtml = `<span class="badge bg-danger bg-opacity-10 text-danger border border-danger fw-bold">${delta} u.</span>`;
            }
        }

        const stockFinalHtml = (log.stockResultante !== undefined && log.stockResultante !== null)
            ? `<span class="fw-bold text-dark">${log.stockResultante} u.</span>`
            : '<span class="text-muted">-</span>';

        const usuarioDisplay = log.userName || (log.usuario ? log.usuario.split('@')[0] : 'Sistema');
        const origenTag = log._fromPastSales ? ' <span class="badge bg-light text-muted border ms-1" title="Recuperado de archivo histórico de ventas">Histórico</span>' : '';

        let detallesHtml = log.detalles || '-';
        detallesHtml = detallesHtml.replace(/Ticket\s*#(\d+)/gi, (match, num) => {
            return `<a href="#" class="fw-bold text-primary text-decoration-underline btn-abrir-ticket-historial" data-ticket-id="${num}" title="Clic para abrir el detalle del Ticket #${num}"><i class="fas fa-receipt me-1"></i>Ticket #${num}</a>`;
        });

        return `
            <tr>
                <td class="text-nowrap small">${dateStr}</td>
                <td><span class="small fw-bold text-dark">${usuarioDisplay}</span></td>
                <td><span class="badge ${badgeColor}"><i class="fas ${iconAccion} me-1"></i>${(log.accion || '').toUpperCase()}</span>${origenTag}</td>
                <td class="text-center text-nowrap">${cantHtml}</td>
                <td class="text-center text-nowrap small">${stockFinalHtml}</td>
                <td class="small text-muted">${detallesHtml}</td>
            </tr>
        `;
    }).join('');
}

async function cargarVentasHistoricasProducto(productoId, dias = 30, btnEl = null) {
    const originalHtml = btnEl ? btnEl.innerHTML : '';
    if (btnEl) {
        btnEl.disabled = true;
        btnEl.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Buscando...';
    }

    try {
        const fechaLimite = new Date();
        fechaLimite.setDate(fechaLimite.getDate() - dias);
        const yyyy = fechaLimite.getFullYear();
        const mm = String(fechaLimite.getMonth() + 1).padStart(2, '0');
        const dd = String(fechaLimite.getDate()).padStart(2, '0');
        const fechaCorteStr = `${yyyy}-${mm}-${dd}`;

        const qVentas = query(collection(db, 'ventas'), where('fecha', '>=', fechaCorteStr));
        const snapVentas = await getDocs(qVentas);

        // Tickets ya presentes en productos_logs para no duplicar
        const ticketsExistentes = new Set(
            historialLogsCache
                .filter(l => l.ticketId !== undefined && l.ticketId !== null)
                .map(l => `${normalizeString(l.accion)}_${l.ticketId}`)
        );

        let agregados = 0;
        snapVentas.forEach(docSnap => {
            const v = docSnap.data();
            const itemsMatch = (v.productos || []).filter(p => !p.isDeuda && p.id === productoId);
            if (itemsMatch.length === 0) return;

            // Parsear fecha real del ticket
            let fechaObj = new Date(`${v.fecha}T12:00:00`);
            if (v.timestamp && typeof v.timestamp === 'string') {
                // Formato típico "DD/MM/YYYY, HH:MM:SS"
                const m = v.timestamp.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})[\s,]+(\d{1,2}):(\d{2})/);
                if (m) {
                    fechaObj = new Date(parseInt(m[3]), parseInt(m[2]) - 1, parseInt(m[1]), parseInt(m[4]), parseInt(m[5]));
                }
            }

            const vendedorNom = v.vendedor?.nombre || (v.vendedor?.email ? v.vendedor.email.split('@')[0] : 'Sistema');
            const cliNom = v.cliente?.nombre || 'Consumidor Final';

            itemsMatch.forEach(item => {
                const cant = Number(item.cantidad) || 1;
                const precio = Number(item.precio) || 0;
                const varTag = item.isVariant && item.varianteCodigo ? ` [Var: ${item.varianteCodigo}]` : '';

                const keyVenta = `venta_${v.ticketId}`;
                if (!ticketsExistentes.has(keyVenta)) {
                    historialLogsCache.push({
                        productoId,
                        productoNombre: item.nombre || '',
                        accion: 'venta',
                        detalles: `Ticket #${v.ticketId || '-'} | Cliente: ${cliNom} | ${cant} x ${formatCurrency(precio)}${varTag}${v.estado === 'anulada' ? ' (Venta Anulada)' : ''}`,
                        deltaStock: -cant,
                        ticketId: v.ticketId,
                        usuario: v.vendedor?.email || vendedorNom,
                        userName: vendedorNom,
                        fecha: fechaObj,
                        _fromPastSales: true
                    });
                    ticketsExistentes.add(keyVenta);
                    agregados++;
                }

                if (v.estado === 'anulada') {
                    const keyDev = `devolucion_${v.ticketId}`;
                    if (!ticketsExistentes.has(keyDev)) {
                        historialLogsCache.push({
                            productoId,
                            productoNombre: item.nombre || '',
                            accion: 'devolución',
                            detalles: `Anulación Ticket #${v.ticketId || '-'} | Cliente: ${cliNom} | Devueltas +${cant} u.`,
                            deltaStock: cant,
                            ticketId: v.ticketId,
                            usuario: v.vendedor?.email || vendedorNom,
                            userName: vendedorNom,
                            fecha: new Date(fechaObj.getTime() + 1000),
                            _fromPastSales: true
                        });
                        ticketsExistentes.add(keyDev);
                        agregados++;
                    }
                }
            });
        });

        historialLogsCache.sort((a, b) => {
            const dateA = a.fecha?.toDate ? a.fecha.toDate() : new Date(a.fecha);
            const dateB = b.fecha?.toDate ? b.fecha.toDate() : new Date(b.fecha);
            return dateB - dateA;
        });

        renderHistorialKardexTabla();
        showToast(
            agregados > 0
                ? `Se incorporaron ${agregados} movimientos de ventas de los últimos ${dias} días.`
                : `No se encontraron ventas adicionales en los últimos ${dias} días.`,
            agregados > 0 ? 'fa-check-circle' : 'fa-info-circle',
            agregados > 0 ? '#1cc88a' : '#0dcaf0'
        );
    } catch (err) {
        console.error('Error buscando ventas históricas:', err);
        showToast('No se pudieron cargar las ventas anteriores.', 'fa-times-circle', '#dc3545');
    } finally {
        if (btnEl) {
            btnEl.disabled = false;
            btnEl.innerHTML = originalHtml;
        }
    }
}

async function showHistorialModal(productoId, productoNombre) {
    historialProductoActualId = productoId;
    historialFiltroActivo = 'todos';
    historialLogsCache = [];

    let modalEl = document.getElementById('historialProductoModal');
    if (!modalEl) {
        modalEl = document.createElement('div');
        modalEl.className = 'modal fade';
        modalEl.id = 'historialProductoModal';
        modalEl.innerHTML = `
            <div class="modal-dialog modal-xl modal-dialog-centered modal-dialog-scrollable">
                <div class="modal-content border-0 shadow-lg" style="border-radius: 1rem;">
                    <div class="modal-header bg-primary text-white border-0 py-3 px-4">
                        <div>
                            <h5 class="modal-title fw-bold mb-0"><i class="fas fa-history me-2"></i>Kardex e Historial: <span id="historial-prod-nombre"></span></h5>
                            <small class="text-white-50" id="historial-prod-subtitulo">Movimientos de stock, ventas, devoluciones y cambios de precio</small>
                        </div>
                        <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
                    </div>
                    <div class="modal-body p-4">
                        <!-- 4 Tarjetas KPI Superiores -->
                        <div class="row g-3 mb-4">
                            <div class="col-6 col-md-3">
                                <div class="card border-0 shadow-sm rounded-4 bg-light h-100">
                                    <div class="card-body p-3">
                                        <span class="text-muted small fw-bold text-uppercase d-block">Stock Actual</span>
                                        <h4 class="fw-bold mb-0" id="kpi-hist-stock">0 u.</h4>
                                        <small class="text-muted" id="kpi-hist-sku">SKU: -</small>
                                    </div>
                                </div>
                            </div>
                            <div class="col-6 col-md-3">
                                <div class="card border-0 shadow-sm rounded-4 bg-light h-100">
                                    <div class="card-body p-3">
                                        <span class="text-muted small fw-bold text-uppercase d-block">Total Ingresado</span>
                                        <h4 class="fw-bold text-success mb-0" id="kpi-hist-ingresado">+0 u.</h4>
                                        <small class="text-muted" id="kpi-hist-ingresado-sub">Ingresos registrados</small>
                                    </div>
                                </div>
                            </div>
                            <div class="col-6 col-md-3">
                                <div class="card border-0 shadow-sm rounded-4 bg-light h-100">
                                    <div class="card-body p-3">
                                        <span class="text-muted small fw-bold text-uppercase d-block">Total Vendido</span>
                                        <h4 class="fw-bold text-primary mb-0" id="kpi-hist-vendido">0 u.</h4>
                                        <small class="text-muted" id="kpi-hist-vendido-sub">0 ventas registradas</small>
                                    </div>
                                </div>
                            </div>
                            <div class="col-6 col-md-3">
                                <div class="card border-0 shadow-sm rounded-4 bg-light h-100">
                                    <div class="card-body p-3">
                                        <span class="text-muted small fw-bold text-uppercase d-block">Precio Actual</span>
                                        <h4 class="fw-bold text-dark mb-0" id="kpi-hist-precio">$0</h4>
                                        <small class="text-muted" id="kpi-hist-costo">Costo: $0</small>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <!-- Barra de Filtros Rápidos + Búsqueda Opcional de Ventas Anteriores -->
                        <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
                            <div class="btn-group btn-group-sm" role="group" id="historial-filtros-group">
                                <button type="button" class="btn btn-primary fw-semibold" data-filter="todos">Todos</button>
                                <button type="button" class="btn btn-outline-primary" data-filter="ventas"><i class="fas fa-shopping-cart me-1"></i>Ventas</button>
                                <button type="button" class="btn btn-outline-success" data-filter="ingresos"><i class="fas fa-boxes me-1"></i>Ingresos / Stock</button>
                                <button type="button" class="btn btn-outline-info" data-filter="devoluciones"><i class="fas fa-undo-alt me-1"></i>Devoluciones</button>
                                <button type="button" class="btn btn-outline-secondary" data-filter="precios"><i class="fas fa-dollar-sign me-1"></i>Precios / Ediciones</button>
                            </div>
                            <div class="btn-group btn-group-sm">
                                <button type="button" class="btn btn-outline-dark rounded-start-pill" id="btn-hist-ventas-30" title="Busca ventas anteriores a esta actualización en los últimos 30 días">
                                    <i class="fas fa-search me-1"></i>Ventas anteriores (30d)
                                </button>
                                <button type="button" class="btn btn-outline-dark rounded-end-pill" id="btn-hist-ventas-90" title="Busca ventas anteriores a esta actualización en los últimos 90 días">
                                    90d
                                </button>
                            </div>
                        </div>

                        <!-- Tabla Kardex -->
                        <div class="table-responsive border rounded-4" style="max-height: 430px; overflow-y: auto;">
                            <table class="table table-hover table-striped align-middle mb-0 text-sm">
                                <thead class="table-light sticky-top small text-uppercase text-muted">
                                    <tr>
                                        <th>Fecha y Hora</th>
                                        <th>Usuario / Vendedor</th>
                                        <th>Movimiento</th>
                                        <th class="text-center">Cant.</th>
                                        <th class="text-center">Stock Final</th>
                                        <th>Detalles</th>
                                    </tr>
                                </thead>
                                <tbody id="historial-tbody">
                                </tbody>
                            </table>
                        </div>
                    </div>
                    <div class="modal-footer bg-light border-0 px-4 py-2 d-flex justify-content-between">
                        <small class="text-muted"><i class="fas fa-bolt text-success me-1"></i>Consulta optimizada: solo lee los movimientos de este producto.</small>
                        <button type="button" class="btn btn-secondary btn-sm rounded-pill px-4 fw-bold" data-bs-dismiss="modal">Cerrar</button>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(modalEl);

        // Listeners de filtros rápidos (en memoria, 0 lecturas)
        const filtrosGroup = modalEl.querySelector('#historial-filtros-group');
        filtrosGroup.addEventListener('click', (e) => {
            const btn = e.target.closest('button[data-filter]');
            if (!btn) return;
            historialFiltroActivo = btn.dataset.filter;
            filtrosGroup.querySelectorAll('button').forEach(b => {
                b.className = b === btn ? 'btn btn-primary fw-semibold' : 'btn btn-outline-secondary';
            });
            renderHistorialKardexTabla();
        });

        modalEl.querySelector('#btn-hist-ventas-30').onclick = (e) => {
            if (historialProductoActualId) cargarVentasHistoricasProducto(historialProductoActualId, 30, e.currentTarget);
        };
        modalEl.querySelector('#btn-hist-ventas-90').onclick = (e) => {
            if (historialProductoActualId) cargarVentasHistoricasProducto(historialProductoActualId, 90, e.currentTarget);
        };

        // Click en "Ticket #NNN" para abrir el detalle completo de esa venta (1 sola lectura bajo demanda)
        modalEl.querySelector('#historial-tbody').addEventListener('click', (e) => {
            const linkTicket = e.target.closest('.btn-abrir-ticket-historial');
            if (!linkTicket) return;
            e.preventDefault();
            const ticketNum = linkTicket.dataset.ticketId;
            if (ticketNum) abrirDetalleTicketDesdeHistorial(ticketNum);
        });
    }

    if (!historialModalInstance) {
        historialModalInstance = new bootstrap.Modal(modalEl);
    }

    // Reset visual de botones de filtro
    const filtrosGroup = modalEl.querySelector('#historial-filtros-group');
    if (filtrosGroup) {
        filtrosGroup.querySelectorAll('button').forEach(b => {
            b.className = b.dataset.filter === 'todos' ? 'btn btn-primary fw-semibold' : 'btn btn-outline-secondary';
        });
    }

    // Poblar KPIs instantáneos desde el caché local del producto (0 lecturas)
    const prodActual = listaCompletaProductos.find(p => p.id === productoId);
    document.getElementById('historial-prod-nombre').textContent = productoNombre;
    const stockActualNum = prodActual
        ? (prodActual.tieneVariantes && prodActual.variantes ? prodActual.variantes.reduce((acc, v) => acc + (parseInt(v.stock) || 0), 0) : (parseInt(prodActual.stock) || 0))
        : 0;
    const elStock = document.getElementById('kpi-hist-stock');
    if (elStock) {
        elStock.textContent = `${stockActualNum} u.`;
        elStock.className = `fw-bold mb-0 ${stockActualNum <= 0 ? 'text-danger' : (prodActual && stockActualNum <= (prodActual.stockMinimo || 0) ? 'text-warning-emphasis' : 'text-dark')}`;
    }
    const elSku = document.getElementById('kpi-hist-sku');
    if (elSku) elSku.textContent = `SKU: ${prodActual?.codigo || 'N/A'}`;
    const elPrecio = document.getElementById('kpi-hist-precio');
    if (elPrecio) elPrecio.textContent = formatCurrency(prodActual?.venta || 0);
    const elCosto = document.getElementById('kpi-hist-costo');
    if (elCosto) elCosto.textContent = `Costo: ${formatCurrency(prodActual?.costo || 0)}`;
    const elIng = document.getElementById('kpi-hist-ingresado');
    if (elIng) elIng.textContent = '...';
    const elVend = document.getElementById('kpi-hist-vendido');
    if (elVend) elVend.textContent = '...';

    const tbody = document.getElementById('historial-tbody');
    tbody.innerHTML = '<tr><td colspan="6" class="text-center py-4"><div class="spinner-border text-primary"></div> Cargando movimientos del producto...</td></tr>';

    historialModalInstance.show();

    try {
        const q = query(collection(db, 'productos_logs'), where('productoId', '==', productoId));
        const snapshot = await getDocs(q);

        const logs = [];
        snapshot.forEach(d => logs.push(d.data()));

        logs.sort((a, b) => {
            const dateA = a.fecha?.toDate ? a.fecha.toDate() : new Date(a.fecha);
            const dateB = b.fecha?.toDate ? b.fecha.toDate() : new Date(b.fecha);
            return dateB - dateA;
        });

        historialLogsCache = logs;
        renderHistorialKardexTabla();
    } catch (e) {
        console.error("Error fetching logs", e);
        tbody.innerHTML = '<tr><td colspan="6" class="text-center py-3 text-danger">Error al cargar el historial.</td></tr>';
    }
}

async function abrirDetalleTicketDesdeHistorial(ticketIdRaw) {
    const ticketNum = Number(ticketIdRaw);
    let modalEl = document.getElementById('historialTicketDetalleModal');
    if (!modalEl) {
        modalEl = document.createElement('div');
        modalEl.className = 'modal fade';
        modalEl.id = 'historialTicketDetalleModal';
        modalEl.style.zIndex = '1090';
        modalEl.innerHTML = `
            <div class="modal-dialog modal-lg modal-dialog-centered modal-dialog-scrollable">
                <div class="modal-content border-0 shadow-lg" style="border-radius: 1rem;">
                    <div class="modal-header bg-dark text-white border-0 py-3 px-4">
                        <h5 class="modal-title fw-bold mb-0" id="hist-ticket-titulo"><i class="fas fa-receipt me-2"></i>Detalle de Venta</h5>
                        <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
                    </div>
                    <div class="modal-body p-4" id="hist-ticket-body"></div>
                    <div class="modal-footer bg-light border-0 px-4 py-2 d-flex justify-content-between">
                        <div class="d-flex gap-2" id="hist-ticket-actions"></div>
                        <button type="button" class="btn btn-secondary btn-sm rounded-pill px-4 fw-bold" data-bs-dismiss="modal">Cerrar</button>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(modalEl);
    }

    const tituloEl = modalEl.querySelector('#hist-ticket-titulo');
    const bodyEl = modalEl.querySelector('#hist-ticket-body');
    const actionsEl = modalEl.querySelector('#hist-ticket-actions');
    tituloEl.innerHTML = `<i class="fas fa-receipt me-2"></i>Detalle de Venta #${ticketIdRaw}`;
    bodyEl.innerHTML = '<div class="text-center py-5"><div class="spinner-border text-primary"></div><p class="text-muted mt-2 mb-0">Cargando comprobante...</p></div>';
    actionsEl.innerHTML = '';

    const bsModal = bootstrap.Modal.getOrCreateInstance(modalEl);
    bsModal.show();
    setTimeout(() => {
        const backdrops = document.querySelectorAll('.modal-backdrop');
        if (backdrops.length > 1) {
            backdrops[backdrops.length - 1].style.setProperty('z-index', '1085', 'important');
        }
    }, 30);

    try {
        let q = query(collection(db, 'ventas'), where('ticketId', '==', isNaN(ticketNum) ? ticketIdRaw : ticketNum));
        let snap = await getDocs(q);
        if (snap.empty && !isNaN(ticketNum)) {
            // Fallback por si ticketId fue guardado como string
            q = query(collection(db, 'ventas'), where('ticketId', '==', String(ticketIdRaw)));
            snap = await getDocs(q);
        }

        if (snap.empty) {
            bodyEl.innerHTML = `<div class="alert alert-warning mb-0">No se encontró la venta <strong>#${ticketIdRaw}</strong> en la base de datos.</div>`;
            return;
        }

        const venta = { id: snap.docs[0].id, ...snap.docs[0].data() };
        const isAnulada = venta.estado === 'anulada';
        const estadoBadge = isAnulada
            ? '<span class="badge bg-danger">ANULADA</span>'
            : '<span class="badge bg-success">FINALIZADA</span>';

        const productosHtml = (venta.productos || []).map(p => {
            const isActual = p.id === historialProductoActualId;
            return `
                <li class="list-group-item d-flex justify-content-between align-items-center ${isActual ? 'bg-primary bg-opacity-10' : ''}">
                    <div>
                        <strong class="${isActual ? 'text-primary' : ''}">${p.nombre || 'Producto'}</strong>
                        ${isActual ? '<span class="badge bg-primary ms-2" style="font-size: 0.65rem;">Este producto</span>' : ''}
                        <br>
                        <small class="text-muted">${p.cantidad} x ${formatCurrency(p.precio)}</small>
                    </div>
                    <span class="fw-bold">${formatCurrency((Number(p.precio) || 0) * (Number(p.cantidad) || 1))}</span>
                </li>
            `;
        }).join('');

        let afipHtml = '';
        if (venta.facturadoEnArca && venta.arcaData?.CAE) {
            const cbtNro = String(venta.arcaData.CbteNro || '').padStart(8, '0');
            const ptoVta = String(venta.arcaData.PtoVta || '0003').padStart(5, '0');
            afipHtml = `
                <div class="alert alert-info border-0 rounded-3 mt-3 mb-0 py-2 px-3 small">
                    <strong><i class="fas fa-file-invoice me-1"></i>Factura Electrónica ARCA:</strong>
                    Comp. ${ptoVta}-${cbtNro} | CAE: <strong>${venta.arcaData.CAE}</strong>
                </div>
            `;
        }

        const pagos = venta.pagos || {};
        bodyEl.innerHTML = `
            <div class="row mb-3">
                <div class="col-md-7">
                    <div class="small text-muted fw-bold text-uppercase">Cliente</div>
                    <div class="fw-semibold mb-2">${venta.cliente?.nombre || 'Consumidor Final'}</div>
                    <div class="small text-muted fw-bold text-uppercase">Fecha y Hora</div>
                    <div class="mb-2">${venta.timestamp || venta.fecha || '-'}</div>
                    <div class="small text-muted fw-bold text-uppercase">Vendedor</div>
                    <div>${venta.vendedor?.nombre || venta.vendedor?.email || 'No especificado'}</div>
                </div>
                <div class="col-md-5 text-md-end">
                    <div class="small text-muted fw-bold text-uppercase">Total Venta</div>
                    <h3 class="text-primary fw-bold mb-1">${formatCurrency(venta.total || 0)}</h3>
                    ${estadoBadge}
                </div>
            </div>
            <hr>
            <h6 class="fw-bold small text-uppercase text-muted mb-2"><i class="fas fa-boxes me-1"></i>Productos del Ticket</h6>
            <ul class="list-group list-group-flush border rounded-3 mb-3">${productosHtml}</ul>
            <h6 class="fw-bold small text-uppercase text-muted mb-2"><i class="fas fa-money-bill-wave me-1"></i>Desglose de Pagos</h6>
            <div class="row bg-light py-2 px-2 rounded-3 mx-0 small">
                <div class="col-6">Contado:</div><div class="col-6 text-end fw-bold">${formatCurrency(pagos.contado || 0)}</div>
                <div class="col-6">Transferencia:</div><div class="col-6 text-end fw-bold">${formatCurrency(pagos.transferencia || 0)}</div>
                <div class="col-6">Débito:</div><div class="col-6 text-end fw-bold">${formatCurrency(pagos.debito || 0)}</div>
                <div class="col-6">Crédito:</div><div class="col-6 text-end fw-bold">${formatCurrency(pagos.credito || 0)}</div>
                ${(pagos.a_cuenta || 0) > 0 ? `<div class="col-6 text-warning-emphasis fw-bold">A Cuenta (Fiado):</div><div class="col-6 text-end fw-bold text-warning-emphasis">${formatCurrency(pagos.a_cuenta)}</div>` : ''}
            </div>
            ${afipHtml}
        `;

        actionsEl.innerHTML = `
            <button type="button" class="btn btn-outline-danger btn-sm rounded-pill px-3 fw-bold" id="btn-hist-ticket-pdf">
                <i class="fas fa-file-pdf me-1"></i>Ver PDF (A4)
            </button>
            <button type="button" class="btn btn-outline-dark btn-sm rounded-pill px-3 fw-bold" id="btn-hist-ticket-thermal">
                <i class="fas fa-print me-1"></i>Imprimir Ticket
            </button>
        `;

        actionsEl.querySelector('#btn-hist-ticket-pdf').onclick = async () => {
            const { generatePDF } = await import('../utils.js');
            generatePDF(venta.ticketId, venta);
        };
        actionsEl.querySelector('#btn-hist-ticket-thermal').onclick = async () => {
            const { printThermalTicket } = await import('../utils.js');
            printThermalTicket(venta.ticketId, venta);
        };
    } catch (err) {
        console.error('Error al cargar detalle del ticket desde historial:', err);
        bodyEl.innerHTML = '<div class="alert alert-danger mb-0">Ocurrió un error al consultar el ticket.</div>';
    }
}

function updateSocialModalColors(plataforma) {
    const spinner = document.getElementById('post-spinner');
    const btnCopy = document.getElementById('btn-copy-ig');
    const btnGenerar = document.getElementById('btn-generar-post-ia');

    if (plataforma === 'whatsapp') {
        if (spinner) spinner.style.color = '#25D366';
        if (btnCopy) btnCopy.style.background = 'linear-gradient(45deg, #11998e, #25D366)';
        if (btnGenerar) btnGenerar.style.background = 'linear-gradient(45deg, #11998e, #25D366)';
        document.querySelector('#igPostModal .modal-header').style.background = 'linear-gradient(45deg, #11998e, #25D366)';
        document.querySelector('#igPostModal .modal-title').innerHTML = '<i class="fab fa-whatsapp me-2"></i>Post para WhatsApp / FB';
    } else {
        if (spinner) spinner.style.color = '#e1306c';
        if (btnCopy) btnCopy.style.background = 'linear-gradient(45deg, #f09433 0%, #e6683c 25%, #dc2743 50%, #cc2366 75%, #bc1888 100%)';
        if (btnGenerar) btnGenerar.style.background = 'linear-gradient(45deg, #f09433 0%, #e6683c 25%, #dc2743 50%, #cc2366 75%, #bc1888 100%)';
        document.querySelector('#igPostModal .modal-header').style.background = 'linear-gradient(45deg, #f09433 0%, #e6683c 25%, #dc2743 50%, #cc2366 75%, #bc1888 100%)';
        document.querySelector('#igPostModal .modal-title').innerHTML = '<i class="fab fa-instagram me-2"></i>Generador de Posts IA';
    }
}

function openSocialPostModal(id) {
    const producto = listaCompletaProductos.find(p => p.id === id);
    if (!producto) return;

    let igModalEl = document.getElementById('igPostModal');
    if (!igModalEl) return;
    let igModal = bootstrap.Modal.getOrCreateInstance(igModalEl);
    
    igModalEl.dataset.currentId = id;
    cachedSocialPosts = { instagram: null, whatsapp: null }; // Reseteamos la memoria al abrir un producto nuevo

    const loader = document.getElementById('ig-post-loader');
    const content = document.getElementById('ig-post-content');
    const btnGenerar = document.getElementById('btn-generar-post-ia');
    const btnCopy = document.getElementById('btn-copy-ig');

    // Preparar UI inicial: ocultar loader y content, habilitar botón generar
    loader.classList.add('d-none');
    content.classList.add('d-none');
    if (btnGenerar) {
        btnGenerar.disabled = false;
        btnGenerar.innerHTML = '<i class="fas fa-magic me-2"></i>Redactar Post con IA';
        btnGenerar.style.display = 'block';
    }
    if (btnCopy) btnCopy.style.display = 'none';

    // Disparamos el cambio de colores por defecto
    const checkedRadio = document.querySelector('input[name="post-platform"]:checked');
    updateSocialModalColors(checkedRadio ? checkedRadio.value : 'instagram');

    igModal.show();
}

async function handleIgPost(id) {
    const producto = listaCompletaProductos.find(p => p.id === id);
    if (!producto) return;

    const checkedRadio = document.querySelector('input[name="post-platform"]:checked');
    const plataforma = checkedRadio ? checkedRadio.value : 'instagram';

    const loader = document.getElementById('ig-post-loader');
    const content = document.getElementById('ig-post-content');
    const textArea = document.getElementById('ig-post-text');
    const imgPreview = document.getElementById('ig-post-image');
    const btnGenerar = document.getElementById('btn-generar-post-ia');
    const btnCopy = document.getElementById('btn-copy-ig');
    
    // UI Update para cargar
    loader.classList.remove('d-none');
    content.classList.add('d-none');
    if (btnGenerar) {
        btnGenerar.disabled = true;
        btnGenerar.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Redactando...';
    }
    if (btnCopy) btnCopy.style.display = 'none';
    
    if (producto.imagenes && producto.imagenes.length > 0) {
        imgPreview.src = producto.imagenes[0];
        imgPreview.classList.remove('d-none');
    } else {
        imgPreview.classList.add('d-none');
    }

    const appConfig = getAppConfig();
    const storeUrl = appConfig?.tiendanube?.storeUrl || '';
    let productUrl = '';
    if (producto.publicarEnWeb && storeUrl) {
        const slug = producto.nombre.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9\s-]/g, "").trim().replace(/\s+/g, "-").replace(/-+/g, "-");
        productUrl = `${storeUrl.replace(/\/$/, '')}/productos/${slug}/`;
    }

    try {
        const generarPostIG = httpsCallable(functions, 'generarPostIG');
        const result = await generarPostIG({
            nombre: producto.nombre,
            descripcion: producto.descripcionWeb || '',
            precio: formatCurrency(producto.venta),
            url: productUrl,
            plataforma: plataforma
        });

        if (result.data && result.data.success) {
            textArea.value = result.data.data;
            cachedSocialPosts[plataforma] = result.data.data; // Guardamos el texto en memoria
            loader.classList.add('d-none');
            content.classList.remove('d-none');
            if (btnGenerar) btnGenerar.style.display = 'none';
            if (btnCopy) btnCopy.style.display = 'inline-block';
        }
    } catch (e) {
        console.error("Error generando post IG:", e);
        let errorMsg = "Ocurrió un error al generar el post. Asegurate de actualizar tus Cloud Functions.";
        if (e.message && (e.message.includes("429") || e.message.includes("quota"))) {
            errorMsg = "La IA está procesando muchas consultas gratuitas. Esperá unos segundos y volvé a intentarlo.";
        }
        showToast(errorMsg, "fa-times-circle", "#dc3545");
        let igModalEl = document.getElementById('igPostModal');
        if (igModalEl) {
            let igModal = bootstrap.Modal.getOrCreateInstance(igModalEl);
            igModal.hide();
        }
    }
}

async function handleCalcularPreciosWebMasivo() {
    const appConfig = getAppConfig();
    const recargoPorDefecto = appConfig?.tiendanube?.surchargePercentage || 0;

    // Se quita el filtro para forzar la actualización de TODOS los productos en la vista.
    const productosParaActualizar = [...productosFiltradosActuales];

    if (productosParaActualizar.length === 0) {
        return showAlertModal("No hay productos en la lista filtrada para actualizar.", "Nada que hacer");
    }

    const confirmado = await showConfirmationModal(
        `Se forzará el recálculo del precio web para <strong>${productosParaActualizar.length}</strong> productos usando el recargo del <strong>${recargoPorDefecto}%</strong>.<br><br>
         ¿Deseas continuar?`,
        "Cálculo Masivo de Precios Web"
    );

    if (!confirmado) return;

    const progress = showProgressModal("Calculando Precios Web");
    let contador = 0;
    const totalProductos = productosParaActualizar.length;

    try {
        for (const producto of productosParaActualizar) {
            contador++;
            progress.update((contador / totalProductos) * 100, `Procesando ${contador} de ${totalProductos}: ${producto.nombre}`);
            const docRef = doc(db, 'productos', producto.id);
            let updateData = {};

            if (producto.tieneVariantes && producto.variantes && producto.variantes.length > 0) {
                // Lógica para productos con variantes: calcular precio web para CADA variante.
                const nuevasVariantes = producto.variantes.map(v => {
                    const precioVentaVariante = v.venta !== undefined ? v.venta : producto.venta;
                    return { ...v, precio_web: Math.round(precioVentaVariante * (1 + recargoPorDefecto / 100)) };
                });
                // Se actualiza el array de variantes completo y se fuerza la sincronización.
                // No se toca el `precio_web` del producto padre, ya que Tiendanube lo ignora.
                updateData = { variantes: nuevasVariantes, forceSync: true };
            } else {
                // Lógica para productos simples.
                const precioWeb = Math.round(producto.venta * (1 + recargoPorDefecto / 100));
                updateData = { precio_web: precioWeb, forceSync: true };
            }

            // Actualizamos un producto a la vez
            await updateDoc(docRef, updateData);

            // Pausa de 2.5 segundos para dar tiempo a que el trigger de Tiendanube se ejecute de forma segura
            await new Promise(resolve => setTimeout(resolve, 1000));
        }
        progress.finish("¡Éxito!", `Se procesaron <strong>${productosParaActualizar.length}</strong> productos. La sincronización con Tiendanube puede tardar unos minutos en reflejarse.`);
    } catch (error) {
        console.error("Error en el cálculo masivo de precios web:", error);
        progress.error("Ocurrió un error durante el proceso. Revisa la consola para más detalles.");
    }
}


async function handleVerificarPreciosWeb() {
    const productosParaVerificar = productosFiltradosActuales.filter(p => p.publicarEnWeb);

    if (productosParaVerificar.length === 0) {
        return showAlertModal("No hay productos publicados en la web en la lista actual para verificar.", "Nada que hacer");
    }

    const confirmado = await showConfirmationModal(
        `Se van a comparar los precios de <strong>${productosParaVerificar.length}</strong> productos con Tiendanube.<br><br>Al finalizar, la tabla mostrará solo los productos con precios desactualizados.`,
        "Verificar Precios Web"
    );

    if (!confirmado) return;

    const progress = showProgressModal("Verificando Precios con Tiendanube");

    try {
        const skus = [];
        productosParaVerificar.forEach(p => {
            if (p.tieneVariantes && p.variantes) {
                p.variantes.forEach(v => {
                    if (v.codigo) skus.push(v.codigo);
                });
            } else if (p.codigo) {
                skus.push(p.codigo);
            }
        });

        progress.update(40, "Consultando catálogo y precios en Tiendanube...");
        
        const verificarPreciosTiendanube = httpsCallable(functions, 'verificarPreciosTiendanube');
        const result = await verificarPreciosTiendanube({ skus });

        if (!result.data || !result.data.success) {
            throw new Error(result.data?.error || "Error al consultar precios en Tiendanube.");
        }
        const todosLosPreciosTN = result.data.data || [];

        progress.update(70, "Comparando precios recibidos...");
        const preciosTN = new Map(todosLosPreciosTN.map(item => [item.sku, parseFloat(item.price) || 0]));
        const idsDesactualizados = new Set();
        const recargoPorDefecto = getAppConfig().tiendanube?.surchargePercentage || 0;

        productosParaVerificar.forEach(p => {
            const checkAndUpdate = (sku, precioVentaLocal) => {
                if (!sku || !preciosTN.has(sku)) return;
                const precioPOSCalculado = Math.round(precioVentaLocal * (1 + recargoPorDefecto / 100));
                const precioTiendaNube = preciosTN.get(sku);
                const diferencia = Math.abs(precioPOSCalculado - precioTiendaNube);
                const tolerancia = precioPOSCalculado * 0.01; // Tolerancia del 1%

                if (diferencia > tolerancia) {
                    idsDesactualizados.add(p.id);
                }
            };

            if (p.tieneVariantes && p.variantes) {
                p.variantes.forEach(v => checkAndUpdate(v.codigo, v.venta !== undefined ? v.venta : p.venta));
            } else {
                checkAndUpdate(p.codigo, p.venta);
            }
        });

        productosFiltradosActuales = listaCompletaProductos.filter(p => idsDesactualizados.has(p.id));
        tablaProductosBody.innerHTML = ''; // Limpiamos la tabla
        currentlyDisplayedCount = 0; // Reseteamos el contador de carga perezosa
        loadMoreProducts(); // Cargamos la primera página de resultados (ya filtrados)
        progress.finish(
            "¡Verificación Completa!", 
            `Se encontraron <strong>${idsDesactualizados.size}</strong> productos con precios desactualizados. La tabla ahora los muestra filtrados, listos para que presiones el botón <strong>"Sincronizar Precios Web"</strong> y corregirlos.`
        );

    } catch (error) {
        console.error("Error al verificar precios web:", error);
        progress.error("Ocurrió un error durante la verificación. Revisa la consola para más detalles.");
    }
}


function init() {
    tablaProductosBody = document.getElementById('tabla-productos');
    tablaProductosHead = document.getElementById('tablaProductosHead');
    btnNuevoProducto = document.getElementById('btnNuevoProducto');
    productoModalEl = document.getElementById('productoModal');
    if (productoModalEl) productoModal = bootstrap.Modal.getOrCreateInstance(productoModalEl);
    formProducto = document.getElementById('formProducto');
    modalProductoLabel = document.getElementById('productoModalLabel');
    btnExportarProductos = document.getElementById('btnExportarProductos');
    filtroProductos = document.getElementById('filtro-productos');
    filtroMarca = document.getElementById('filtro-marca');
    filtroColor = document.getElementById('filtro-color');
    filtroRubro = document.getElementById('filtro-rubro');
    filtroStockMin = document.getElementById('filtro-stock-min');
    filtroStockMax = document.getElementById('filtro-stock-max');
    filtroVentaMin = document.getElementById('filtro-venta-min');
    filtroVentaMax = document.getElementById('filtro-venta-max');
    filtroWeb = document.getElementById('filtro-web');
    filtroOfertas = document.getElementById('filtro-ofertas'); // <-- Obtenemos el nuevo elemento
    filtroFechaActDesde = document.getElementById('filtro-fecha-act-desde');
    filtroFechaActHasta = document.getElementById('filtro-fecha-act-hasta');
    btnAplicarFiltros = document.getElementById('btnAplicarFiltros');
    btnLimpiarFiltros = document.getElementById('btnLimpiarFiltros');
    updateField = document.getElementById('update-field');
    updateTypePercentage = document.getElementById('updateTypePercentage');
    updateTypeFixed = document.getElementById('updateTypeFixed');
    updateAmount = document.getElementById('update-amount');
    btnAplicarActualizacionMasiva = document.getElementById('btnAplicarActualizacionMasiva');
    btnVerificarPreciosWeb = document.getElementById('btnVerificarPreciosWeb');
    btnCalcularPreciosWebMasivo = document.getElementById('btnCalcularPreciosWebMasivo');
    datalistMarcasFiltro = document.getElementById('marcas-list-filtro');
    datalistColoresFiltro = document.getElementById('colores-list-filtro');
    datalistRubrosFiltro = document.getElementById('rubros-list-filtro');
    datalistMarcasModal = document.getElementById('marcas-list');
    datalistColoresModal = document.getElementById('colores-list');
    datalistRubrosModal = document.getElementById('rubros-list');
    productoId = document.getElementById('producto-id');
    productoNombre = document.getElementById('producto-nombre');
    productoCodigo = document.getElementById('producto-codigo');
    productoMarca = document.getElementById('producto-marca');
    productoColor = document.getElementById('producto-color');
    productoRubro = document.getElementById('producto-rubro');
    productoCosto = document.getElementById('producto-costo');
    initCostoIvaControls(productoCosto, document.getElementById('producto-costo-iva-controls'));
    productoVenta = document.getElementById('producto-venta');
    productoPorcentaje = document.getElementById('producto-porcentaje');
    productoStock = document.getElementById('producto-stock');
    productoStockMinimo = document.getElementById('producto-stock-minimo');
    productoDestacado = document.getElementById('producto-destacado');
    productoPublicarWeb = document.getElementById('producto-publicar-web');
    productoPeso = document.getElementById('producto-peso');
    productoCategoriaWeb = document.getElementById('producto-categoria-web');
    productoAlto = document.getElementById('producto-alto');
    productoAncho = document.getElementById('producto-ancho');
    productoProfundidad = document.getElementById('producto-profundidad');
    productoEcommerceFields = document.getElementById('producto-ecommerce-fields');
    modalProductoTieneVariantes = document.getElementById('modal-producto-tiene-variantes');
    modalVariantesContainer = document.getElementById('modal-variantes-container');
    modalVariantesTbody = document.getElementById('modal-variantes-tbody');
    btnModalAddVariante = document.getElementById('btn-modal-add-variante');
    productoImagenesInput = document.getElementById('producto-imagenes');
    productoImagenesPreview = document.getElementById('producto-imagenes-preview');
    productoImagenUrlInput = document.getElementById('producto-imagen-url');
    btnAddProductoImagenUrl = document.getElementById('btn-add-producto-imagen-url');
    productoDestacadoWeb = document.getElementById('producto-destacado-web');
    productoEnOfertaWeb = document.getElementById('producto-en-oferta-web');
    productoOfertaFields = document.getElementById('producto-oferta-fields');
    productoPrecioPromocional = document.getElementById('producto-precio-promocional');
    tnPrecioBase = document.getElementById('tn-precio-base');
    tnRecargo = document.getElementById('tn-recargo');
    tnPrecioFinal = document.getElementById('tn-precio-final');
    btnResetTnPrecio = document.getElementById('btn-reset-tn-precio');
    productoSeoTitulo = document.getElementById('producto-seo-titulo'); // NUEVO
    productoSeoDescripcion = document.getElementById('producto-seo-descripcion'); // NUEVO

    const productoGenericoSwitch = document.getElementById('producto-generico');
    const genericProfitFields = document.getElementById('generic-profit-fields');
    btnImportarProductos = document.getElementById('btnImportarProductos');
    importarArchivoInput = document.getElementById('importarArchivoInput');

    if (document.getElementById('producto-descripcion-web-editor') && !quillModal) {
        quillModal = new Quill('#producto-descripcion-web-editor', {
            theme: 'snow',
            modules: { toolbar: [['bold', 'italic', 'underline'], [{ 'list': 'ordered'}, { 'list': 'bullet' }], ['clean']] },
            placeholder: 'Describe los detalles, materiales o usos del producto...'
        });
    }

    const btnIaModal = document.getElementById('btn-ia-modal');
    if (btnIaModal) {
        // Usamos .onclick para evitar que se dupliquen los eventos al cambiar de sección
        btnIaModal.onclick = async () => {
            const nombre = productoNombre.value.trim();
            if (!nombre) {
                showToast("Por favor, ingresa el nombre del producto primero.", "fa-info-circle", "#f6c23e");
                return;
            }

            const descripcionActual = quillModal.root.innerHTML === '<p><br></p>' ? '' : quillModal.root.innerHTML;
            const categoriasOptions = Array.from(productoCategoriaWeb.options).map(o => o.value).filter(v => v !== '');
            btnIaModal.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Pensando...';
            btnIaModal.disabled = true;

            try {
                const optimizarDescripcionIA = httpsCallable(functions, 'optimizarDescripcionIA');
                const result = await optimizarDescripcionIA({ nombre: nombre, descripcion: descripcionActual, categoriasDisponibles: categoriasOptions });
                if (result.data && result.data.success) {
                    const aiData = result.data.data;
                    
                    if (aiData.descripcionHtml) quillModal.clipboard.dangerouslyPasteHTML(aiData.descripcionHtml);
                    if (aiData.peso) document.getElementById('producto-peso').value = aiData.peso;
                    if (aiData.alto) document.getElementById('producto-alto').value = aiData.alto;
                    if (aiData.ancho) document.getElementById('producto-ancho').value = aiData.ancho;
                    if (aiData.profundidad) document.getElementById('producto-profundidad').value = aiData.profundidad;
                    if (aiData.categoria) {
                        const optExists = categoriasOptions.includes(aiData.categoria);
                        if (optExists) productoCategoriaWeb.value = aiData.categoria;
                    }
                    showToast("¡Datos de E-commerce autocompletados con éxito!", "fa-magic", "#0dcaf0");
                }
            } catch (error) {
                console.error("Error con IA:", error);
                let errorMsg = "Hubo un error al autocompletar con IA.";
                if (error.message && (error.message.includes("429") || error.message.includes("quota"))) {
                    errorMsg = "La IA está procesando muchas consultas gratuitas. Esperá unos segundos y volvé a intentarlo.";
                }
                showToast(errorMsg, "fa-times-circle", "#dc3545");
            } finally {
                btnIaModal.innerHTML = '<i class="fas fa-magic me-1"></i>Completar E-commerce con IA';
                btnIaModal.disabled = false;
            }
        };
    }

    const btnIaSeoModal = document.getElementById('btn-ia-seo-modal');
    if (btnIaSeoModal) {
        btnIaSeoModal.onclick = async () => {
            const nombre = productoNombre.value.trim();
            if (!nombre) {
                showToast("Ingresa el nombre del producto antes de generar el SEO.", "fa-info-circle", "#f6c23e");
                return;
            }

            btnIaSeoModal.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Optimizando...';
            btnIaSeoModal.disabled = true;

            try {
                const generarSeoIA = httpsCallable(functions, 'generarSeoIA');
                const result = await generarSeoIA({ nombre: nombre, descripcion: quillModal.getText() });
                
                if (result.data && result.data.success) {
                    const seoData = result.data.data;
                    if (productoSeoTitulo && seoData.titulo) productoSeoTitulo.value = seoData.titulo;
                    if (productoSeoDescripcion && seoData.descripcion) productoSeoDescripcion.value = seoData.descripcion;
                    showToast("¡SEO para Google generado con éxito!", "fa-search-dollar", "#1cc88a");
                }
            } catch (error) {
                console.error("Error con IA SEO:", error);
                let errorMsg = "Hubo un error al generar el SEO con IA.";
                if (error.message && (error.message.includes("429") || error.message.includes("quota"))) {
                    errorMsg = "La IA está procesando muchas consultas gratuitas. Espera unos segundos.";
                }
                showToast(errorMsg, "fa-times-circle", "#dc3545");
            } finally {
                btnIaSeoModal.innerHTML = '<i class="fas fa-magic me-1"></i>Generar SEO con IA';
                btnIaSeoModal.disabled = false;
            }
        };
    }

    const btnIaTituloModal = document.getElementById('btn-ia-titulo-modal');
    if (btnIaTituloModal) {
        btnIaTituloModal.onclick = async () => {
            const nombre = productoNombre.value.trim();
            if (!nombre) {
                showToast("Por favor, ingresa un nombre inicial para optimizar.", "fa-info-circle", "#f6c23e");
                return;
            }

            btnIaTituloModal.innerHTML = '<span class="spinner-border spinner-border-sm"></span>';
            btnIaTituloModal.disabled = true;

            try {
                const optimizarTituloIA = httpsCallable(functions, 'optimizarTituloIA');
                const result = await optimizarTituloIA({ nombre: nombre });
                if (result.data && result.data.success) {
                    productoNombre.value = result.data.data;
                }
            } catch (error) {
                console.error("Error con IA:", error);
                let errorMsg = "Hubo un error al optimizar el título con IA.";
                if (error.message && (error.message.includes("429") || error.message.includes("quota"))) {
                    errorMsg = "La IA está procesando muchas consultas gratuitas. Esperá unos segundos y volvé a intentarlo.";
                }
                showToast(errorMsg, "fa-times-circle", "#dc3545");
            } finally {
                btnIaTituloModal.innerHTML = '<i class="fas fa-magic me-1"></i> IA';
                btnIaTituloModal.disabled = false;
            }
        };
    }

    const actualizarDatalists = () => {
        const poblar = (el, lista) => { if (el) el.innerHTML = lista.map(item => `<option value="${capitalizeFirstLetter(item)}"></option>`).join(''); };
        poblar(datalistColoresFiltro, getColores());
        poblar(datalistColoresModal, getColores());
        populateRubroSelect(productoRubro, { preserveValue: true });
        populateMarcaSelect(productoMarca, { preserveValue: true });
        populateRubroSelect(filtroRubro, {
            placeholder: 'Todos los Rubros',
            includeTodos: true,
            includeSinRubro: true,
            showCounts: true,
            preserveValue: true
        });
        populateMarcaSelect(filtroMarca, {
            placeholder: 'Todas las Marcas',
            includeTodos: true,
            includeSinMarca: true,
            showCounts: true,
            preserveValue: true
        });
        const massRubroSelect = document.getElementById('mass-rubro-select');
        if (massRubroSelect) {
            populateRubroSelect(massRubroSelect, {
                placeholder: '-- Seleccionar Rubro Destino --',
                preserveValue: true
            });
        }
        const massMarcaSelect = document.getElementById('mass-marca-select');
        if (massMarcaSelect) {
            populateMarcaSelect(massMarcaSelect, {
                placeholder: '-- Seleccionar Marca Destino --',
                preserveValue: true
            });
        }
        actualizarBadgeAlertasRubros();
        actualizarBadgeAlertasMarcas();
    };
    const actualizarTablaProductos = () => {
        listaCompletaProductos = getProductos().map(p => {
            const variantsStr = (p.tieneVariantes && p.variantes)
                ? normalizeString(p.variantes.map(v => `${v.codigo || ''} ${v.nombre || ''}`).join(' '))
                : '';
            p._variantsSearchStr = variantsStr;
            p._searchStr = normalizeString([p.nombre || p.nombre_lowercase || '', p.codigo || '', p.marca || '', p.color || '', p.rubro || ''].join(' ')) + (variantsStr ? ' ' + variantsStr : '');
            return p;
        });
        actualizarDatalists();
        aplicarFiltrosYRenderizar();
    };

    if (!window.productosGlobalListenersAttached) {
        document.addEventListener('productos-updated', actualizarTablaProductos);
        document.addEventListener('marcas-updated', actualizarDatalists);
        document.addEventListener('colores-updated', actualizarDatalists);
        document.addEventListener('rubros-updated', actualizarDatalists);
        window.productosGlobalListenersAttached = true;
    }
    actualizarTablaProductos();
    actualizarDatalists();
    
    if (productoCategoriaWeb) {
        getDocs(query(collection(db, 'categorias_web'), orderBy('ruta'))).then(catSnap => {
            productoCategoriaWeb.innerHTML = '<option value="">-- Seleccionar --</option>';
            catSnap.forEach(doc => {
                const catData = doc.data();
                const nombreMostrar = catData.ruta || catData.nombre;
                const opt = document.createElement('option');
                opt.value = nombreMostrar;
                opt.textContent = nombreMostrar;
                productoCategoriaWeb.appendChild(opt);
            });
        }).catch(e => console.error(e));
    }

    if (modalProductoTieneVariantes) {
        modalProductoTieneVariantes.onchange = (e) => {
            const isChecked = e.target.checked;
            if(modalVariantesContainer) modalVariantesContainer.style.display = isChecked ? 'block' : 'none';
            
            [productoCodigo, productoStock].forEach(el => {
                if(el) {
                    el.disabled = isChecked;
                    if (isChecked && el.type !== 'checkbox') el.value = ''; 
                }
            });

            if (isChecked && modalVariantesTbody && modalVariantesTbody.children.length === 0) {
                agregarFilaVarianteModal();
            }
            renderModalImagenesPreview();
        };
    }
    if (btnModalAddVariante) btnModalAddVariante.onclick = () => agregarFilaVarianteModal();

    if (productoCodigo) {
        productoCodigo.removeEventListener('blur', handleCodigoBlur);
        productoCodigo.addEventListener('blur', handleCodigoBlur);
        productoCodigo.oninput = () => productoCodigo.classList.remove('is-invalid');
    }
    if (productoImagenesInput) {
        productoImagenesInput.removeEventListener('change', handleModalImagenesSelection);
        productoImagenesInput.addEventListener('change', handleModalImagenesSelection);
    }
    if (btnAddProductoImagenUrl) {
        btnAddProductoImagenUrl.removeEventListener('click', handleAddModalImagenUrl);
        btnAddProductoImagenUrl.addEventListener('click', handleAddModalImagenUrl);
    }

    if (productoImagenUrlInput) {
        productoImagenUrlInput.onkeydown = (e) => {
            if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); handleAddModalImagenUrl(); }
        };
    }
    if (btnImportarProductos) {
        btnImportarProductos.onclick = () => importarArchivoInput?.click();
    }
    if (importarArchivoInput) {
        importarArchivoInput.removeEventListener('change', handleFileUpload);
        importarArchivoInput.addEventListener('change', handleFileUpload);
    }

    const btnCopyIg = document.getElementById('btn-copy-ig');
    if (btnCopyIg) {
        btnCopyIg.onclick = () => {
            const textArea = document.getElementById('ig-post-text');
            if (navigator.clipboard) {
                navigator.clipboard.writeText(textArea.value);
            } else {
                textArea.select();
                document.execCommand('copy');
            }
            const originalHtml = btnCopyIg.innerHTML;
            btnCopyIg.innerHTML = '<i class="fas fa-check me-2"></i>¡Copiado!';
            setTimeout(() => btnCopyIg.innerHTML = originalHtml, 2000);
        };
    }

    // Escuchamos los botones de Instagram/WhatsApp en el modal
    const radiosPlatform = document.querySelectorAll('input[name="post-platform"]');
    radiosPlatform.forEach(radio => {
        radio.onchange = (e) => {
            const platform = e.target.value;
            updateSocialModalColors(platform);
            
            const content = document.getElementById('ig-post-content');
            const btnGenerar = document.getElementById('btn-generar-post-ia');
            const btnCopy = document.getElementById('btn-copy-ig');
            const textArea = document.getElementById('ig-post-text');
            
            if (cachedSocialPosts[platform]) {
                // Si ya teníamos el texto generado en memoria, lo mostramos directo
                if (textArea) textArea.value = cachedSocialPosts[platform];
                if (content) content.classList.remove('d-none');
                if (btnGenerar) btnGenerar.style.display = 'none';
                if (btnCopy) btnCopy.style.display = 'inline-block';
            } else {
                // Si no hay memoria para esta red, mostramos el botón de generar
                if (content && !content.classList.contains('d-none')) content.classList.add('d-none');
                if (btnGenerar) { btnGenerar.style.display = 'block'; btnGenerar.disabled = false; btnGenerar.innerHTML = '<i class="fas fa-magic me-2"></i>Redactar Post con IA'; }
                if (btnCopy) btnCopy.style.display = 'none';
            }
        };
    });

    const btnGenerarPost = document.getElementById('btn-generar-post-ia');
    if (btnGenerarPost) {
        btnGenerarPost.onclick = () => {
            const modalEl = document.getElementById('igPostModal');
            const id = modalEl?.dataset.currentId;
            if (id) handleIgPost(id);
        };
    }

    if (btnNuevoProducto) {
        btnNuevoProducto.removeEventListener('click', handleNewProduct);
        btnNuevoProducto.addEventListener('click', handleNewProduct);
    }
    if (productoModalEl) {
        productoModalEl.removeEventListener('hidden.bs.modal', resetProductoModal);
        productoModalEl.addEventListener('hidden.bs.modal', resetProductoModal);
    }
    if (formProducto) {
        formProducto.removeEventListener('submit', handleFormSubmit);
        formProducto.addEventListener('submit', handleFormSubmit);
        // --- INICIO DE LA CORRECCIÓN: Prevenir submit con Enter en campos de código ---
        formProducto.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                const targetId = e.target.id;
                const targetClassList = e.target.classList;
                if (targetId === 'producto-codigo' || targetClassList.contains('var-codigo')) {
                    e.preventDefault(); // Detiene el envío del formulario
                }
            }
        });
    }
    if (btnExportarProductos) {
        btnExportarProductos.removeEventListener('click', exportarProductosAExcel);
        btnExportarProductos.addEventListener('click', exportarProductosAExcel);
        
        // Inyectamos el botón de Optimización Masiva al lado de Exportar
        if (!document.getElementById('btnOptimizarImagenesMasivo')) {
            const btnOpt = document.createElement('button');
            btnOpt.className = 'btn btn-outline-info rounded-pill ms-2 shadow-sm fw-bold';
            btnOpt.id = 'btnOptimizarImagenesMasivo';
            btnOpt.innerHTML = '<i class="fas fa-magic me-1"></i> Optimizar Imágenes';
            btnOpt.title = 'Revisa los productos filtrados y cuadra sus fotos a 1024x1024';
            btnExportarProductos.parentNode.insertBefore(btnOpt, btnExportarProductos.nextSibling);
            btnOpt.addEventListener('click', handleOptimizarImagenesMasivo);
        }
    }
    if (tablaProductosBody) {
        tablaProductosBody.addEventListener('click', (e) => {
            if (e.target.closest('.btn-eliminar-producto')) handleDelete(e);
            if (e.target.closest('.btn-editar-producto')) handleEdit(e);
            if (e.target.closest('.btn-duplicar-producto')) handleDuplicate(e);
            if (e.target.closest('.btn-historial-producto')) showHistorialModal(e.target.closest('.btn-historial-producto').dataset.id, e.target.closest('.btn-historial-producto').dataset.nombre);
            if (e.target.closest('.btn-inline-rubro')) {
                handleInlineRubroEdit(e.target.closest('.btn-inline-rubro'));
                return;
            }
            if (e.target.closest('.btn-inline-marca')) {
                handleInlineMarcaEdit(e.target.closest('.btn-inline-marca'));
                return;
            }
            if (e.target.closest('.btn-social-post')) {
                const id = e.target.closest('.btn-social-post').dataset.id;
                // Forzamos selección inicial en Instagram al abrir
                const radioIg = document.getElementById('platform-ig');
                if (radioIg) radioIg.checked = true;
                openSocialPostModal(id);
            }
            // --- INICIO DE LA MODIFICACIÓN: Listener para expandir/colapsar ---
            const toggleBtn = e.target.closest('.toggle-variants-btn');
            if (toggleBtn) {
                const productId = toggleBtn.dataset.productId;
                const icon = toggleBtn.querySelector('i');
                document.querySelectorAll(`.variant-row[data-parent-id="${productId}"]`).forEach(row => {
                    row.classList.toggle('d-none');
                });
                icon.classList.toggle('fa-chevron-right');
                icon.classList.toggle('fa-chevron-down');
                if (icon.classList.contains('fa-chevron-down')) expandedProducts.add(productId); else expandedProducts.delete(productId);
            }
            // --- FIN DE LA MODIFICACIÓN ---
        });
    }
    if (tablaProductosHead) tablaProductosHead.addEventListener('click', handleSort);
    if (filtroProductos) {
        filtroProductos.addEventListener('input', () => {
            if (searchDebounceProductos) clearTimeout(searchDebounceProductos);
            searchDebounceProductos = setTimeout(aplicarFiltrosYRenderizar, 150);
        });
        filtroProductos.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                if (searchDebounceProductos) {
                    clearTimeout(searchDebounceProductos);
                    searchDebounceProductos = null;
                }
                aplicarFiltrosYRenderizar();
            }
        });
    }
    if (filtroMarca) filtroMarca.addEventListener('change', aplicarFiltrosYRenderizar);
    if (filtroColor) filtroColor.addEventListener('input', aplicarFiltrosYRenderizar);
    if (filtroRubro) filtroRubro.addEventListener('change', aplicarFiltrosYRenderizar);
    if (filtroWeb) filtroWeb.addEventListener('change', aplicarFiltrosYRenderizar);
    if (filtroOfertas) filtroOfertas.addEventListener('change', aplicarFiltrosYRenderizar); // <-- Añadimos el listener
    if (btnAplicarFiltros) btnAplicarFiltros.addEventListener('click', aplicarFiltrosYRenderizar);
    if (btnLimpiarFiltros) {
        btnLimpiarFiltros.addEventListener('click', () => {
            if (filtroProductos) filtroProductos.value = '';
            if (filtroMarca) filtroMarca.value = '';
            if (filtroColor) filtroColor.value = '';
            if (filtroRubro) filtroRubro.value = '';
            if (filtroStockMin) filtroStockMin.value = '';
            if (filtroStockMax) filtroStockMax.value = '';
            if (filtroVentaMin) filtroVentaMin.value = '';
            if (filtroVentaMax) filtroVentaMax.value = '';
            if (filtroWeb) filtroWeb.value = 'todos';
            if (filtroOfertas) filtroOfertas.value = 'todos'; // <-- Limpiamos el nuevo filtro
            if (filtroFechaActDesde) filtroFechaActDesde.value = '';
            if (filtroFechaActHasta) filtroFechaActHasta.value = '';
            aplicarFiltrosYRenderizar();
        });
    }
    if (btnAplicarActualizacionMasiva) btnAplicarActualizacionMasiva.addEventListener('click', handleActualizacionMasiva);
    if (btnCalcularPreciosWebMasivo) {
        btnCalcularPreciosWebMasivo.addEventListener('click', handleCalcularPreciosWebMasivo);
        btnCalcularPreciosWebMasivo.disabled = true; // Deshabilitado por defecto
    }
    if (btnVerificarPreciosWeb) {
        btnVerificarPreciosWeb.addEventListener('click', handleVerificarPreciosWeb);
    }

    if (productoRubro) {
        productoRubro.onchange = () => {
            if (productoRubro.value) {
                productoRubro.classList.remove('is-invalid');
                const rubroWarningEl = document.getElementById('producto-rubro-warning');
                if (rubroWarningEl) rubroWarningEl.classList.add('d-none');
            }
        };
    }

    const btnNuevoRubroModal = document.getElementById('btn-nuevo-rubro-modal');
    if (btnNuevoRubroModal) {
        btnNuevoRubroModal.onclick = async () => {
            await promptCrearNuevoRubro(productoRubro);
            actualizarDatalists();
        };
    }

    const btnNuevoRubroMasivo = document.getElementById('btn-nuevo-rubro-masivo');
    if (btnNuevoRubroMasivo) {
        btnNuevoRubroMasivo.onclick = async () => {
            const massRubroSelect = document.getElementById('mass-rubro-select');
            await promptCrearNuevoRubro(massRubroSelect);
            actualizarDatalists();
        };
    }

    const btnGestionarRubrosModal = document.getElementById('btn-gestionar-rubros-modal');
    if (btnGestionarRubrosModal) {
        btnGestionarRubrosModal.onclick = () => abrirModalGestionRubros('rubros');
    }

    const btnGestionarRubros = document.getElementById('btnGestionarRubros');
    if (btnGestionarRubros) {
        btnGestionarRubros.onclick = () => abrirModalGestionRubros('rubros');
    }

    const btnGestionarMarcas = document.getElementById('btnGestionarMarcas');
    if (btnGestionarMarcas) {
        btnGestionarMarcas.onclick = () => abrirModalGestionRubros('marcas');
    }

    const btnGestionarMarcasModal = document.getElementById('btn-gestionar-marcas-modal');
    if (btnGestionarMarcasModal) {
        btnGestionarMarcasModal.onclick = () => abrirModalGestionRubros('marcas');
    }

    const btnNuevaMarcaModal = document.getElementById('btn-nueva-marca-modal');
    if (btnNuevaMarcaModal) {
        btnNuevaMarcaModal.onclick = async () => {
            await promptCrearNuevaMarca(productoMarca);
            actualizarDatalists();
        };
    }

    if (productoMarca) {
        productoMarca.onchange = () => {
            const marcaWarningEl = document.getElementById('producto-marca-warning');
            if (marcaWarningEl) marcaWarningEl.classList.add('d-none');
        };
    }

    const btnNuevaMarcaMasiva = document.getElementById('btn-nueva-marca-masiva');
    if (btnNuevaMarcaMasiva) {
        btnNuevaMarcaMasiva.onclick = async () => {
            const massMarcaSelect = document.getElementById('mass-marca-select');
            await promptCrearNuevaMarca(massMarcaSelect);
            actualizarDatalists();
        };
    }

    const btnAplicarRubroMasivo = document.getElementById('btnAplicarRubroMasivo');
    if (btnAplicarRubroMasivo) {
        btnAplicarRubroMasivo.onclick = handleAsignarRubroMasivo;
    }

    const btnAplicarMarcaMasiva = document.getElementById('btnAplicarMarcaMasiva');
    if (btnAplicarMarcaMasiva) {
        btnAplicarMarcaMasiva.onclick = handleAsignarMarcaMasiva;
    }

    const btnFiltrarSinRubroRapido = document.getElementById('btnFiltrarSinRubroRapido');
    if (btnFiltrarSinRubroRapido) {
        btnFiltrarSinRubroRapido.onclick = () => {
            if (filtroRubro) {
                filtroRubro.value = '__SIN_RUBRO__';
                aplicarFiltrosYRenderizar();
                showToast('Mostrando productos sin rubro asignado.', 'fa-filter', '#f6c23e');
            }
        };
    }

    const btnFiltrarSinMarcaRapido = document.getElementById('btnFiltrarSinMarcaRapido');
    if (btnFiltrarSinMarcaRapido) {
        btnFiltrarSinMarcaRapido.onclick = () => {
            if (filtroMarca) {
                filtroMarca.value = '__SIN_MARCA__';
                aplicarFiltrosYRenderizar();
                showToast('Mostrando productos sin marca asignada.', 'fa-filter', '#f6c23e');
            }
        };
    }

    setupGestorRubrosListeners();

    if (productoCosto) productoCosto.addEventListener('input', updateVentaField);
    if (productoVenta) productoVenta.addEventListener('input', updatePorcentajeField);
    if (productoPorcentaje) productoPorcentaje.addEventListener('input', updateVentaField);
    if (productoGenericoSwitch && genericProfitFields) {
        productoGenericoSwitch.addEventListener('change', () => {
            genericProfitFields.style.display = productoGenericoSwitch.checked ? 'block' : 'none';
        });
    }
    if (productoPublicarWeb && productoEcommerceFields) {
        productoPublicarWeb.addEventListener('change', (e) => {
            const isChecked = e.target.checked;
            const pane = document.getElementById('ecommerce-pane');
            if (isChecked) pane.classList.add('active-pane');
            else pane.classList.remove('active-pane');
            // CORRECCIÓN: Aseguramos que el contenedor se muestre u oculte.
            productoEcommerceFields.style.display = isChecked ? 'flex' : 'none';
        });
    };
    if (tnRecargo) {
        tnRecargo.addEventListener('input', calcularPrecioWeb);
    }
    if (productoVenta) {
        productoVenta.addEventListener('input', calcularPrecioWeb);
    }
    if (btnResetTnPrecio) {
        btnResetTnPrecio.addEventListener('click', () => {
            calcularPrecioWeb();
            showToast('Precio online restaurado al valor calculado.', 'fa-sync-alt', '#0dcaf0');
        });
    }
    if (productoEnOfertaWeb && productoOfertaFields) {
        productoEnOfertaWeb.addEventListener('change', (e) => {
            productoOfertaFields.style.display = e.target.checked ? 'block' : 'none';
            if (e.target.checked) productoPrecioPromocional.focus();
        });
    }

    const collapseFiltrosEl = document.getElementById('collapseFiltros');
    const filtroChevronIcon = document.getElementById('filtro-chevron-icon');
    if (collapseFiltrosEl && filtroChevronIcon) {
        collapseFiltrosEl.addEventListener('show.bs.collapse', () => filtroChevronIcon.classList.replace('fa-chevron-down', 'fa-chevron-up'));
        collapseFiltrosEl.addEventListener('hide.bs.collapse', () => filtroChevronIcon.classList.replace('fa-chevron-up', 'fa-chevron-down'));
    }

    tableContainer = document.querySelector('.table-responsive-scroll');
    if (tableContainer) tableContainer.addEventListener('scroll', handleScroll);

    // LISTENER GLOBAL PARA CAPTURAR Ctrl+V (PEGAR IMÁGENES O LINKS)
    if (!window.pasteListenerProductosModal) {
        document.addEventListener('paste', (e) => {
            if (productoModalEl && productoModalEl.classList.contains('show')) {
                const items = (e.clipboardData || e.originalEvent.clipboardData).items;
                let imagePasted = false;
                
                for (let index in items) {
                    const item = items[index];
                    if (item.kind === 'file' && item.type.startsWith('image/')) {
                        const blob = item.getAsFile();
                        const file = new File([blob], `pasted_image_${Date.now()}.png`, { type: blob.type });
                        modalImagenes.push({ type: 'new', file });
                        imagePasted = true;
                    }
                }
                
                if (imagePasted) {
                    renderModalImagenesPreview();
                    showToast('Imagen agregada desde el portapapeles', 'fa-check', '#1cc88a');
                } else {
                    const pastedText = (e.clipboardData || window.clipboardData).getData('text');
                    if (pastedText && (pastedText.startsWith('http://') || pastedText.startsWith('https://'))) {
                        if (e.target.tagName !== 'INPUT' && e.target.tagName !== 'TEXTAREA') {
                            modalImagenes.push({ type: 'existing', url: pastedText.trim() });
                            renderModalImagenesPreview();
                            showToast('Link de imagen agregado automáticamente', 'fa-check', '#1cc88a');
                        }
                    }
                }
            }
        });
        window.pasteListenerProductosModal = true;
    }

    return productoModal;
}

// ============================================================================
// --- CENTRO DE NORMALIZACIÓN, FUSIÓN Y GESTIÓN DE RUBROS Y MARCAS (4500+) ---
// ============================================================================

let activeCatalogEntity = 'rubros'; // 'rubros' | 'marcas'

const VALIDATED_PAIRS_STORAGE_KEY = 'pos2025_catalogo_pares_validados';

function getParesValidadosSet() {
    try {
        const raw = localStorage.getItem(VALIDATED_PAIRS_STORAGE_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        return new Set(Array.isArray(arr) ? arr : []);
    } catch {
        return new Set();
    }
}

function getParKey(entity, a, b) {
    const sorted = [normalizeString(a), normalizeString(b)].sort();
    return `${entity}:${sorted[0]}|${sorted[1]}`;
}

function marcarParComoValido(entity, a, b) {
    const set = getParesValidadosSet();
    set.add(getParKey(entity, a, b));
    try {
        localStorage.setItem(VALIDATED_PAIRS_STORAGE_KEY, JSON.stringify([...set]));
    } catch (e) {
        console.warn('No se pudo guardar validación en localStorage', e);
    }
}

function getEntityMeta(entity = activeCatalogEntity) {
    if (entity === 'marcas') {
        return {
            entity: 'marcas',
            field: 'marca',
            collection: 'marcas',
            singular: 'marca',
            singularCap: 'Marca',
            plural: 'marcas',
            pluralCap: 'Marcas',
            articulo: 'la',
            sinValorToken: '__SIN_MARCA__',
            filtroId: 'filtro-marca',
            getList: getMarcas,
            getOficiales: getListaMarcasOficiales,
            placeholderNuevo: 'Nueva marca oficial (ej: Logitech, Samsung, Bic, Faber-Castell)...'
        };
    }
    return {
        entity: 'rubros',
        field: 'rubro',
        collection: 'rubros',
        singular: 'rubro',
        singularCap: 'Rubro',
        plural: 'rubros',
        pluralCap: 'Rubros',
        articulo: 'el',
        sinValorToken: '__SIN_RUBRO__',
        filtroId: 'filtro-rubro',
        getList: getRubros,
        getOficiales: getListaRubrosOficiales,
        placeholderNuevo: 'Nuevo rubro oficial (ej: Librería, Informática, Juguetería)...'
    };
}

function analizarCatalogoEntidad(entity = activeCatalogEntity) {
    const meta = getEntityMeta(entity);
    const productos = getProductos() || [];
    const itemsColeccion = new Set((meta.getList() || []).map(r => normalizeString(r)).filter(Boolean));
    const conteoPorItem = new Map();
    let sinValorCount = 0;

    itemsColeccion.forEach(r => conteoPorItem.set(r, 0));

    productos.forEach(p => {
        const val = normalizeString(p[meta.field] || '');
        if (!val) {
            sinValorCount++;
        } else {
            conteoPorItem.set(val, (conteoPorItem.get(val) || 0) + 1);
        }
    });

    const todosLosItems = Array.from(conteoPorItem.keys()).sort((a, b) => a.localeCompare(b, 'es'));

    // Detectar posibles errores tipográficos (ej. "liberia" vs "libreria" o "logitec" vs "logitech")
    const paresValidados = getParesValidadosSet();
    const sugerenciasMap = new Map();
    for (let i = 0; i < todosLosItems.length; i++) {
        for (let j = i + 1; j < todosLosItems.length; j++) {
            const rA = todosLosItems[i];
            const rB = todosLosItems[j];
            if (rA.length < 3 || rB.length < 3) continue;
            if (paresValidados.has(getParKey(entity, rA, rB))) continue;
            const dist = levenshteinDistance(rA, rB);
            const maxLen = Math.max(rA.length, rB.length);
            const isSimilar = (maxLen >= 5 && dist <= 2) || (maxLen >= 4 && dist === 1);
            if (isSimilar) {
                const countA = conteoPorItem.get(rA) || 0;
                const countB = conteoPorItem.get(rB) || 0;
                let principal = rA;
                let posibleTypo = rB;
                if (countB > countA || (countB === countA && itemsColeccion.has(rB) && !itemsColeccion.has(rA))) {
                    principal = rB;
                    posibleTypo = rA;
                }
                if ((conteoPorItem.get(posibleTypo) || 0) > 0 || itemsColeccion.has(posibleTypo)) {
                    const prev = sugerenciasMap.get(posibleTypo);
                    if (!prev || dist < prev.dist) {
                        sugerenciasMap.set(posibleTypo, {
                            typo: posibleTypo,
                            target: principal,
                            dist,
                            countTypo: conteoPorItem.get(posibleTypo) || 0,
                            countTarget: conteoPorItem.get(principal) || 0
                        });
                    }
                }
            }
        }
    }

    return {
        todosLosItems,
        itemsColeccion,
        conteoPorItem,
        sinValorCount,
        sugerencias: Array.from(sugerenciasMap.values()).sort((a, b) => b.countTypo - a.countTypo)
    };
}

function actualizarBadgeAlertasRubros() {
    const badge = document.getElementById('badge-alertas-rubros');
    if (!badge) return;
    const { sinValorCount, sugerencias } = analizarCatalogoEntidad('rubros');
    if (sinValorCount > 0 || sugerencias.length > 0) {
        badge.textContent = sinValorCount > 0 ? `${sinValorCount}` : `${sugerencias.length}`;
        badge.title = `${sinValorCount} productos sin rubro | ${sugerencias.length} posibles duplicados/errores de tipeo`;
        badge.classList.remove('d-none');
    } else {
        badge.classList.add('d-none');
    }
}

function actualizarBadgeAlertasMarcas() {
    const badge = document.getElementById('badge-alertas-marcas');
    if (!badge) return;
    const { sugerencias } = analizarCatalogoEntidad('marcas');
    if (sugerencias.length > 0) {
        badge.textContent = `${sugerencias.length}`;
        badge.title = `${sugerencias.length} posibles marcas duplicadas o mal escritas`;
        badge.classList.remove('d-none');
    } else {
        badge.classList.add('d-none');
    }
}

function handleInlineMarcaEdit(badgeEl) {
    const prodId = badgeEl.dataset.id;
    const producto = listaCompletaProductos.find(p => p.id === prodId);
    if (!producto) return;

    const td = badgeEl.closest('td');
    if (!td || td.querySelector('select')) return;

    const currentMarcaNorm = normalizeString(producto.marca || '');
    const wrapper = document.createElement('div');
    wrapper.className = 'd-flex align-items-center gap-1';

    const select = document.createElement('select');
    select.className = 'form-select form-select-sm py-0 px-2';
    select.style.minWidth = '140px';
    populateMarcaSelect(select, { placeholder: '-- Sin Marca --', preserveValue: false });

    if (currentMarcaNorm && !Array.from(select.options).some(o => o.value === currentMarcaNorm)) {
        const opt = document.createElement('option');
        opt.value = currentMarcaNorm;
        opt.textContent = capitalizeFirstLetter(currentMarcaNorm);
        select.appendChild(opt);
    }
    select.value = currentMarcaNorm;

    const btnAdd = document.createElement('button');
    btnAdd.type = 'button';
    btnAdd.className = 'btn btn-sm btn-outline-primary py-0 px-1';
    btnAdd.title = 'Crear nueva marca';
    btnAdd.innerHTML = '<i class="fas fa-plus fa-xs"></i>';

    wrapper.appendChild(select);
    wrapper.appendChild(btnAdd);

    const originalHtml = td.innerHTML;
    td.innerHTML = '';
    td.appendChild(wrapper);
    select.focus();

    let isSaving = false;

    const restoreCell = (marcaNorm) => {
        const m = normalizeString(marcaNorm || '');
        td.innerHTML = m
            ? `<span class="badge bg-light text-dark border btn-inline-marca" style="cursor: pointer;" data-id="${producto.id}" data-marca="${m}" title="Clic para cambiar la marca">${capitalizeFirstLetter(m)} <i class="fas fa-pen fa-2xs ms-1 opacity-50"></i></span>`
            : `<span class="badge bg-light text-muted border border-dashed btn-inline-marca" style="cursor: pointer;" data-id="${producto.id}" data-marca="" title="Sin marca asignada - Clic para asignar">Sin Marca <i class="fas fa-plus fa-2xs ms-1 opacity-50"></i></span>`;
    };

    const saveMarcaChange = async (nuevoVal) => {
        if (isSaving) return;
        const nuevaMarcaNorm = normalizeString(nuevoVal || '');
        if (nuevaMarcaNorm === currentMarcaNorm) {
            restoreCell(currentMarcaNorm);
            return;
        }
        isSaving = true;
        select.disabled = true;
        btnAdd.disabled = true;
        try {
            await updateDoc(doc(db, 'productos', producto.id), { marca: nuevaMarcaNorm });
            if (nuevaMarcaNorm) await addUniqueItem('marcas', nuevaMarcaNorm);
            producto.marca = nuevaMarcaNorm;
            restoreCell(nuevaMarcaNorm);
            actualizarBadgeAlertasMarcas();
            showToast(nuevaMarcaNorm ? `Marca actualizada a "${capitalizeFirstLetter(nuevaMarcaNorm)}"` : 'Marca quitada (Sin Marca)', 'fa-check', '#1cc88a');
        } catch (err) {
            console.error('Error al actualizar marca inline:', err);
            showToast('No se pudo actualizar la marca.', 'fa-times-circle', '#dc3545');
            td.innerHTML = originalHtml;
        }
    };

    select.onchange = () => saveMarcaChange(select.value);
    select.onkeydown = (ev) => {
        if (ev.key === 'Escape') restoreCell(currentMarcaNorm);
    };
    select.onblur = (ev) => {
        if (ev.relatedTarget === btnAdd) return;
        setTimeout(() => {
            if (!isSaving && td.contains(wrapper)) restoreCell(currentMarcaNorm);
        }, 180);
    };

    btnAdd.onclick = async (ev) => {
        ev.stopPropagation();
        isSaving = true;
        const creada = await promptCrearNuevaMarca(select);
        isSaving = false;
        if (creada) {
            await saveMarcaChange(creada);
        } else {
            restoreCell(currentMarcaNorm);
        }
    };
}

async function handleAsignarMarcaMasiva() {
    const massMarcaSelect = document.getElementById('mass-marca-select');
    const nuevaMarcaNorm = normalizeString(massMarcaSelect?.value || '');
    if (!nuevaMarcaNorm) {
        await showAlertModal('Selecciona primero la Marca Destino que deseas asignar.', 'Marca Requerida');
        return;
    }
    if (productosFiltradosActuales.length === 0) {
        await showAlertModal('No hay productos en la vista filtrada actual para asignar.', 'Sin Productos');
        return;
    }

    const aModificar = productosFiltradosActuales.filter(p => normalizeString(p.marca || '') !== nuevaMarcaNorm);
    if (aModificar.length === 0) {
        showToast(`Los ${productosFiltradosActuales.length} productos filtrados ya tienen la marca "${capitalizeFirstLetter(nuevaMarcaNorm)}".`, 'fa-info-circle', '#0dcaf0');
        return;
    }

    const confirmado = await showConfirmationModal(
        `¿Estás seguro de asignar la marca <strong class="text-primary">"${capitalizeFirstLetter(nuevaMarcaNorm)}"</strong> a <strong>${aModificar.length}</strong> productos filtrados?`,
        'Confirmar Asignación Masiva de Marca'
    );
    if (!confirmado) return;

    await ejecutarActualizacionLoteEntidad(
        'marcas',
        aModificar,
        nuevaMarcaNorm,
        `Asignando marca "${capitalizeFirstLetter(nuevaMarcaNorm)}"`
    );
}

function handleInlineRubroEdit(badgeEl) {
    const prodId = badgeEl.dataset.id;
    const producto = listaCompletaProductos.find(p => p.id === prodId);
    if (!producto) return;

    const td = badgeEl.closest('td');
    if (!td || td.querySelector('select')) return;

    const currentRubroNorm = normalizeString(producto.rubro || '');
    const wrapper = document.createElement('div');
    wrapper.className = 'd-flex align-items-center gap-1';

    const select = document.createElement('select');
    select.className = 'form-select form-select-sm py-0 px-2';
    select.style.minWidth = '145px';
    populateRubroSelect(select, { placeholder: '-- Elegir Rubro --', preserveValue: false });

    if (currentRubroNorm && !Array.from(select.options).some(o => o.value === currentRubroNorm)) {
        const opt = document.createElement('option');
        opt.value = currentRubroNorm;
        opt.textContent = capitalizeFirstLetter(currentRubroNorm);
        select.appendChild(opt);
    }
    select.value = currentRubroNorm;

    const btnAdd = document.createElement('button');
    btnAdd.type = 'button';
    btnAdd.className = 'btn btn-sm btn-outline-primary py-0 px-1';
    btnAdd.title = 'Crear nuevo rubro';
    btnAdd.innerHTML = '<i class="fas fa-plus fa-xs"></i>';

    wrapper.appendChild(select);
    wrapper.appendChild(btnAdd);

    const originalHtml = td.innerHTML;
    td.innerHTML = '';
    td.appendChild(wrapper);
    select.focus();

    let isSaving = false;

    const restoreCell = (rubroNorm) => {
        const r = normalizeString(rubroNorm || '');
        td.innerHTML = r
            ? `<span class="badge bg-secondary btn-inline-rubro" style="cursor: pointer;" data-id="${producto.id}" data-rubro="${r}" title="Clic para cambiar el rubro">${capitalizeFirstLetter(r)} <i class="fas fa-pen fa-2xs ms-1 opacity-50"></i></span>`
            : `<span class="badge bg-danger bg-opacity-10 text-danger border border-danger btn-inline-rubro" style="cursor: pointer;" data-id="${producto.id}" data-rubro="" title="Sin rubro asignado - Clic para asignar"><i class="fas fa-exclamation-triangle me-1"></i>Sin Rubro</span>`;
    };

    const saveRubroChange = async (nuevoVal) => {
        if (isSaving) return;
        const nuevoRubroNorm = normalizeString(nuevoVal || '');
        if (!nuevoRubroNorm) {
            showToast('El rubro es obligatorio. Selecciona un rubro válido.', 'fa-exclamation-triangle', '#f6c23e');
            restoreCell(currentRubroNorm);
            return;
        }
        if (nuevoRubroNorm === currentRubroNorm) {
            restoreCell(currentRubroNorm);
            return;
        }
        isSaving = true;
        select.disabled = true;
        btnAdd.disabled = true;
        try {
            await updateDoc(doc(db, 'productos', producto.id), { rubro: nuevoRubroNorm });
            await addUniqueItem('rubros', nuevoRubroNorm);
            producto.rubro = nuevoRubroNorm;
            restoreCell(nuevoRubroNorm);
            actualizarBadgeAlertasRubros();
            showToast(`Rubro actualizado a "${capitalizeFirstLetter(nuevoRubroNorm)}"`, 'fa-check', '#1cc88a');
        } catch (err) {
            console.error('Error al actualizar rubro inline:', err);
            showToast('No se pudo actualizar el rubro.', 'fa-times-circle', '#dc3545');
            td.innerHTML = originalHtml;
        }
    };

    select.onchange = () => saveRubroChange(select.value);
    select.onkeydown = (ev) => {
        if (ev.key === 'Escape') {
            restoreCell(currentRubroNorm);
        }
    };
    select.onblur = (ev) => {
        if (ev.relatedTarget === btnAdd) return;
        setTimeout(() => {
            if (!isSaving && td.contains(wrapper)) {
                restoreCell(currentRubroNorm);
            }
        }, 180);
    };

    btnAdd.onclick = async (ev) => {
        ev.stopPropagation();
        isSaving = true;
        const creado = await promptCrearNuevoRubro(select);
        isSaving = false;
        if (creado) {
            await saveRubroChange(creado);
        } else {
            restoreCell(currentRubroNorm);
        }
    };
}

async function handleAsignarRubroMasivo() {
    const massRubroSelect = document.getElementById('mass-rubro-select');
    const nuevoRubroNorm = normalizeString(massRubroSelect?.value || '');
    if (!nuevoRubroNorm) {
        await showAlertModal('Selecciona primero el Rubro Destino que deseas asignar.', 'Rubro Requerido');
        return;
    }
    if (productosFiltradosActuales.length === 0) {
        await showAlertModal('No hay productos en la vista filtrada actual para asignar.', 'Sin Productos');
        return;
    }

    const aModificar = productosFiltradosActuales.filter(p => normalizeString(p.rubro || '') !== nuevoRubroNorm);
    if (aModificar.length === 0) {
        showToast(`Los ${productosFiltradosActuales.length} productos filtrados ya pertenecen al rubro "${capitalizeFirstLetter(nuevoRubroNorm)}".`, 'fa-info-circle', '#0dcaf0');
        return;
    }

    const confirmado = await showConfirmationModal(
        `¿Estás seguro de asignar el rubro <strong class="text-primary">"${capitalizeFirstLetter(nuevoRubroNorm)}"</strong> a <strong>${aModificar.length}</strong> productos filtrados?`,
        'Confirmar Asignación Masiva de Rubro'
    );
    if (!confirmado) return;

    await ejecutarActualizacionLoteEntidad(
        'rubros',
        aModificar,
        nuevoRubroNorm,
        `Asignando rubro "${capitalizeFirstLetter(nuevoRubroNorm)}"`
    );
}

async function ejecutarActualizacionLoteEntidad(entity, productosTarget, nuevoValorNorm, tituloProgreso = 'Actualizando Catálogo') {
    const meta = getEntityMeta(entity);
    const progress = showProgressModal(tituloProgreso);
    const total = productosTarget.length;
    const CHUNK_SIZE = 400; // Firestore soporta hasta 500 operaciones por writeBatch

    try {
        if (nuevoValorNorm) {
            await addUniqueItem(meta.collection, nuevoValorNorm);
        }

        for (let i = 0; i < total; i += CHUNK_SIZE) {
            const chunk = productosTarget.slice(i, i + CHUNK_SIZE);
            const batch = writeBatch(db);
            chunk.forEach(p => {
                const prodRef = doc(db, 'productos', p.id);
                batch.update(prodRef, { [meta.field]: nuevoValorNorm });
            });
            const procesados = Math.min(i + chunk.length, total);
            const pct = total > 0 ? Math.round((procesados / total) * 100) : 100;
            const destinoLabel = nuevoValorNorm ? capitalizeFirstLetter(nuevoValorNorm) : `Sin ${meta.singularCap}`;
            progress.update(pct, `Actualizando lote (${procesados} de ${total} productos)...`, `${meta.singularCap} destino: <strong>${destinoLabel}</strong>`);
            await batch.commit();
        }

        const destinoLabel = nuevoValorNorm ? `"${capitalizeFirstLetter(nuevoValorNorm)}"` : `Sin ${meta.singularCap}`;
        progress.finish(
            `¡${meta.pluralCap} Estandarizados con Éxito!`,
            `Se actualizaron <strong>${total}</strong> productos a ${meta.articulo} ${meta.singular} <strong>${destinoLabel}</strong>.`
        );
    } catch (error) {
        console.error(`Error en actualización masiva de ${meta.plural}:`, error);
        progress.error('Ocurrió un error al actualizar los productos en lote. Revisa la consola para más detalles.');
    }
}

async function eliminarItemDeColeccion(entity, itemNorm) {
    const meta = getEntityMeta(entity);
    const q = query(collection(db, meta.collection), where('nombre', '==', normalizeString(itemNorm)));
    const snap = await getDocs(q);
    const promesas = [];
    snap.forEach(d => promesas.push(deleteDoc(doc(db, meta.collection, d.id))));
    await Promise.all(promesas);
}

async function unificarORenombrarEntidad(entity, oldItemNorm, newItemNorm, tituloOperacion = 'Unificando Catálogo') {
    const meta = getEntityMeta(entity);
    const oldNorm = normalizeString(oldItemNorm);
    const newNorm = normalizeString(newItemNorm);
    if (!oldNorm || oldNorm === newNorm) return;
    if (entity === 'rubros' && !newNorm) return;

    const afectados = (getProductos() || []).filter(p => normalizeString(p[meta.field] || '') === oldNorm);
    await ejecutarActualizacionLoteEntidad(entity, afectados, newNorm, tituloOperacion);
    await eliminarItemDeColeccion(entity, oldNorm);
    renderTablaGestionRubros();
}

function renderTablaGestionRubros() {
    const tbody = document.getElementById('tbody-gestion-rubros');
    if (!tbody) return;

    const meta = getEntityMeta(activeCatalogEntity);
    const { todosLosItems, itemsColeccion, conteoPorItem, sinValorCount, sugerencias } = analizarCatalogoEntidad(activeCatalogEntity);
    const mapaSugerencias = new Map(sugerencias.map(s => [s.typo, s]));

    // Actualizar textos y pestañas según entidad activa ('rubros' | 'marcas')
    const btnTabRubros = document.getElementById('btn-tab-gestor-rubros');
    const btnTabMarcas = document.getElementById('btn-tab-gestor-marcas');
    if (btnTabRubros && btnTabMarcas) {
        btnTabRubros.className = activeCatalogEntity === 'rubros' ? 'btn btn-light btn-sm fw-bold px-3 active' : 'btn btn-outline-light btn-sm fw-bold px-3';
        btnTabMarcas.className = activeCatalogEntity === 'marcas' ? 'btn btn-light btn-sm fw-bold px-3 active' : 'btn btn-outline-light btn-sm fw-bold px-3';
    }
    const kpiLabelTotal = document.getElementById('kpi-label-total');
    const kpiLabelVacios = document.getElementById('kpi-label-vacios');
    const thNombre = document.getElementById('th-gestor-nombre');
    const inputNuevoGestor = document.getElementById('input-nuevo-rubro-gestor');
    if (kpiLabelTotal) kpiLabelTotal.textContent = `${meta.pluralCap} en Uso / Oficiales`;
    if (kpiLabelVacios) kpiLabelVacios.textContent = `Productos Sin ${meta.singularCap}`;
    if (thNombre) thNombre.textContent = `Nombre de ${meta.articulo} ${meta.singularCap}`;
    if (inputNuevoGestor) inputNuevoGestor.placeholder = meta.placeholderNuevo;

    // Actualizar KPIs
    const kpiTotal = document.getElementById('kpi-rubros-total');
    const kpiSinValor = document.getElementById('kpi-productos-sin-rubro');
    const kpiSimilares = document.getElementById('kpi-rubros-similares');
    const btnGestorSinValor = document.getElementById('btn-gestor-filtrar-sin-rubro');

    if (kpiTotal) kpiTotal.textContent = todosLosItems.length;
    if (kpiSinValor) kpiSinValor.textContent = sinValorCount;
    if (kpiSimilares) kpiSimilares.textContent = sugerencias.length;
    if (btnGestorSinValor) {
        if (sinValorCount > 0) btnGestorSinValor.classList.remove('d-none');
        else btnGestorSinValor.classList.add('d-none');
    }

    // Renderizar bloque de sugerencias inteligentes de fusión (1 clic)
    const sugContainer = document.getElementById('rubros-sugerencias-container');
    const sugList = document.getElementById('rubros-sugerencias-list');
    if (sugContainer && sugList) {
        if (sugerencias.length > 0) {
            sugContainer.classList.remove('d-none');
            sugList.innerHTML = sugerencias.map(s => `
                <div class="d-flex flex-wrap align-items-center justify-content-between gap-2 bg-white border border-warning rounded-3 px-3 py-2 shadow-sm">
                    <div class="small">
                        <span class="badge bg-warning text-dark me-1">${capitalizeFirstLetter(s.typo)}</span>
                        <span class="text-muted">(${s.countTypo} prod.)</span>
                        <i class="fas fa-long-arrow-alt-right mx-2 text-primary"></i>
                        parece un error de tipeo de
                        <span class="badge bg-primary ms-1">${capitalizeFirstLetter(s.target)}</span>
                        <span class="text-muted">(${s.countTarget} prod.)</span>
                    </div>
                    <div class="d-flex align-items-center gap-2">
                        <button type="button" class="btn btn-sm btn-outline-success rounded-pill fw-bold btn-validar-sugerencia"
                            data-typo="${s.typo}" data-target="${s.target}" title="Marcar ambos nombres como válidos y distintos (no es un error)">
                            <i class="fas fa-check me-1"></i>Es válida
                        </button>
                        <button type="button" class="btn btn-sm btn-primary rounded-pill fw-bold btn-unificar-sugerencia"
                            data-typo="${s.typo}" data-target="${s.target}">
                            <i class="fas fa-compress-arrows-alt me-1"></i>Unificar en "${capitalizeFirstLetter(s.target)}"
                        </button>
                    </div>
                </div>
            `).join('');
        } else {
            sugContainer.classList.add('d-none');
            sugList.innerHTML = '';
        }
    }

    // Filtrar por buscador interno del modal
    const filtroTexto = normalizeString(document.getElementById('input-buscar-rubro-gestor')?.value || '');
    const itemsFiltrados = todosLosItems.filter(r => !filtroTexto || r.includes(filtroTexto));

    if (itemsFiltrados.length === 0) {
        tbody.innerHTML = `<tr><td colspan="4" class="text-center py-4 text-muted">No se encontraron ${meta.plural} con ese criterio.</td></tr>`;
        return;
    }

    tbody.innerHTML = itemsFiltrados.map(r => {
        const count = conteoPorItem.get(r) || 0;
        const esOficial = itemsColeccion.has(r);
        const sug = mapaSugerencias.get(r);

        let estadoBadge = '';
        if (sug) {
            estadoBadge = `<span class="badge bg-warning text-dark" title="Similar a ${capitalizeFirstLetter(sug.target)}"><i class="fas fa-exclamation-circle me-1"></i>Similar a "${capitalizeFirstLetter(sug.target)}"</span>`;
        } else if (esOficial) {
            estadoBadge = `<span class="badge bg-success bg-opacity-10 text-success border border-success"><i class="fas fa-check-circle me-1"></i>Oficial</span>`;
        } else {
            estadoBadge = `<span class="badge bg-secondary bg-opacity-10 text-secondary border border-secondary" title="Presente en productos pero aún no registrado en la lista oficial"><i class="fas fa-database me-1"></i>En productos</span>`;
        }

        const btnValidarFila = sug
            ? `<button type="button" class="btn btn-sm btn-outline-success btn-gestor-validar-par" data-typo="${r}" data-target="${sug.target}" title="Validar: '${capitalizeFirstLetter(r)}' y '${capitalizeFirstLetter(sug.target)}' son distintos y están bien escritos"><i class="fas fa-check-double"></i></button>`
            : '';

        const btnOficializar = !esOficial
            ? `<button type="button" class="btn btn-sm btn-outline-success btn-gestor-oficializar" data-rubro="${r}" title="Guardar en catálogo oficial"><i class="fas fa-check"></i></button>`
            : '';

        return `
            <tr>
                <td class="ps-3 fw-bold text-dark">${capitalizeFirstLetter(r)}</td>
                <td class="text-center">
                    <span class="badge ${count > 0 ? 'bg-primary' : 'bg-light text-muted border'} rounded-pill px-3">${count}</span>
                </td>
                <td class="text-center">${estadoBadge}</td>
                <td class="text-end pe-3">
                    <div class="btn-group btn-group-sm">
                        ${btnValidarFila}
                        ${btnOficializar}
                        <button type="button" class="btn btn-outline-secondary btn-gestor-ver" data-rubro="${r}" title="Filtrar y ver estos ${count} productos en la tabla">
                            <i class="fas fa-filter"></i>
                        </button>
                        <button type="button" class="btn btn-outline-primary btn-gestor-renombrar" data-rubro="${r}" data-count="${count}" title="Corregir / Renombrar en todos los productos">
                            <i class="fas fa-pen me-1"></i>Renombrar
                        </button>
                        <button type="button" class="btn btn-outline-info btn-gestor-fusionar" data-rubro="${r}" data-count="${count}" title="Unificar / Mover productos a otro existente">
                            <i class="fas fa-compress-arrows-alt me-1"></i>Unificar
                        </button>
                        <button type="button" class="btn btn-outline-danger btn-gestor-eliminar" data-rubro="${r}" data-count="${count}" title="Eliminar">
                            <i class="fas fa-trash"></i>
                        </button>
                    </div>
                </td>
            </tr>
        `;
    }).join('');
}

function abrirModalGestionRubros(entity = 'rubros') {
    activeCatalogEntity = entity === 'marcas' ? 'marcas' : 'rubros';
    const modalEl = document.getElementById('modalGestionRubros');
    if (!modalEl) return;
    if (modalEl.parentElement !== document.body) {
        document.body.appendChild(modalEl);
    }
    const inputBuscar = document.getElementById('input-buscar-rubro-gestor');
    if (inputBuscar) inputBuscar.value = '';
    setupGestorRubrosListeners();
    renderTablaGestionRubros();
    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    modal.show();
    setTimeout(() => {
        const backdrops = document.querySelectorAll('.modal-backdrop');
        if (backdrops.length > 1) {
            backdrops[backdrops.length - 1].style.zIndex = '1060';
        }
    }, 20);
}

function setupGestorRubrosListeners() {
    const btnTabRubros = document.getElementById('btn-tab-gestor-rubros');
    const btnTabMarcas = document.getElementById('btn-tab-gestor-marcas');
    if (btnTabRubros) {
        btnTabRubros.onclick = () => {
            activeCatalogEntity = 'rubros';
            const inputBuscar = document.getElementById('input-buscar-rubro-gestor');
            if (inputBuscar) inputBuscar.value = '';
            renderTablaGestionRubros();
        };
    }
    if (btnTabMarcas) {
        btnTabMarcas.onclick = () => {
            activeCatalogEntity = 'marcas';
            const inputBuscar = document.getElementById('input-buscar-rubro-gestor');
            if (inputBuscar) inputBuscar.value = '';
            renderTablaGestionRubros();
        };
    }

    const inputBuscar = document.getElementById('input-buscar-rubro-gestor');
    if (inputBuscar) {
        inputBuscar.oninput = () => renderTablaGestionRubros();
    }

    const btnCrearGestor = document.getElementById('btn-crear-rubro-gestor');
    const inputNuevoGestor = document.getElementById('input-nuevo-rubro-gestor');
    if (btnCrearGestor && inputNuevoGestor) {
        const crearDesdeGestor = async () => {
            const meta = getEntityMeta(activeCatalogEntity);
            const raw = inputNuevoGestor.value.trim();
            const norm = normalizeString(raw);
            if (!norm) {
                showToast(`Escribe un nombre para ${meta.articulo} nuev${meta.articulo === 'la' ? 'a' : 'o'} ${meta.singular}.`, 'fa-exclamation-triangle', '#f6c23e');
                return;
            }
            const existentes = meta.getOficiales();
            if (existentes.includes(norm)) {
                await addUniqueItem(meta.collection, norm);
                inputNuevoGestor.value = '';
                renderTablaGestionRubros();
                showToast(`${capitalizeFirstLetter(meta.articulo)} ${meta.singular} "${capitalizeFirstLetter(norm)}" ya existe y está activ${meta.articulo === 'la' ? 'a' : 'o'}.`, 'fa-info-circle', '#0dcaf0');
                return;
            }
            const similar = findSimilarRubro(norm, existentes);
            if (similar) {
                const usarExistente = await showConfirmationModal(
                    `Ya existe un${meta.articulo === 'la' ? 'a' : ''} ${meta.singular} muy parecid${meta.articulo === 'la' ? 'a' : 'o'}: <strong class="text-primary">"${capitalizeFirstLetter(similar)}"</strong>.<br><br>
                    ¿Seguro que deseas crear <strong>"${capitalizeFirstLetter(norm)}"</strong> por separado?`,
                    `Posible ${meta.singularCap} Duplicad${meta.articulo === 'la' ? 'a' : 'o'}`,
                    { confirmText: `Sí, crear "${capitalizeFirstLetter(norm)}"`, cancelText: 'Cancelar' }
                );
                if (!usarExistente) return;
            }
            await addUniqueItem(meta.collection, norm);
            inputNuevoGestor.value = '';
            renderTablaGestionRubros();
            showToast(`${meta.singularCap} "${capitalizeFirstLetter(norm)}" cread${meta.articulo === 'la' ? 'a' : 'o'} correctamente.`, 'fa-check-circle', '#1cc88a');
        };

        btnCrearGestor.onclick = crearDesdeGestor;
        inputNuevoGestor.onkeydown = (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                crearDesdeGestor();
            }
        };
    }

    const btnGestorSinValor = document.getElementById('btn-gestor-filtrar-sin-rubro');
    if (btnGestorSinValor) {
        btnGestorSinValor.onclick = () => {
            const meta = getEntityMeta(activeCatalogEntity);
            const modalEl = document.getElementById('modalGestionRubros');
            if (modalEl) bootstrap.Modal.getInstance(modalEl)?.hide();
            const targetFiltro = document.getElementById(meta.filtroId);
            if (targetFiltro && document.body.contains(targetFiltro)) {
                targetFiltro.value = meta.sinValorToken;
                aplicarFiltrosYRenderizar();
            } else {
                const navProductos = document.querySelector('a[data-section="productos"]');
                if (navProductos) {
                    navProductos.click();
                    setTimeout(() => {
                        const tf = document.getElementById(meta.filtroId);
                        if (tf) {
                            tf.value = meta.sinValorToken;
                            tf.dispatchEvent(new Event('change'));
                        }
                    }, 350);
                }
            }
        };
    }

    const sugList = document.getElementById('rubros-sugerencias-list');
    if (sugList) {
        sugList.onclick = async (e) => {
            const btnValidar = e.target.closest('.btn-validar-sugerencia');
            if (btnValidar) {
                const typo = btnValidar.dataset.typo;
                const target = btnValidar.dataset.target;
                const meta = getEntityMeta(activeCatalogEntity);
                marcarParComoValido(activeCatalogEntity, typo, target);
                await addUniqueItem(meta.collection, typo);
                renderTablaGestionRubros();
                actualizarBadgeAlertasRubros();
                actualizarBadgeAlertasMarcas();
                showToast(`Validado: "${capitalizeFirstLetter(typo)}" y "${capitalizeFirstLetter(target)}" se mantendrán separados.`, 'fa-check-circle', '#1cc88a');
                return;
            }

            const btn = e.target.closest('.btn-unificar-sugerencia');
            if (!btn) return;
            const meta = getEntityMeta(activeCatalogEntity);
            const typo = btn.dataset.typo;
            const target = btn.dataset.target;
            const confirmado = await showConfirmationModal(
                `¿Deseas unificar todos los productos de ${meta.articulo} ${meta.singular} <strong class="text-danger">"${capitalizeFirstLetter(typo)}"</strong> dentro de ${meta.articulo} ${meta.singular} oficial <strong class="text-primary">"${capitalizeFirstLetter(target)}"</strong>?<br><br>
                Se eliminará automáticamente el nombre mal escrito del listado.`,
                'Confirmar Unificación Inteligente'
            );
            if (confirmado) {
                await unificarORenombrarEntidad(activeCatalogEntity, typo, target, `Unificando "${capitalizeFirstLetter(typo)}" en "${capitalizeFirstLetter(target)}"`);
            }
        };
    }

    const tbody = document.getElementById('tbody-gestion-rubros');
    if (tbody) {
        tbody.onclick = async (e) => {
            const meta = getEntityMeta(activeCatalogEntity);

            const btnValidarPar = e.target.closest('.btn-gestor-validar-par');
            if (btnValidarPar) {
                const typo = btnValidarPar.dataset.typo;
                const target = btnValidarPar.dataset.target;
                marcarParComoValido(activeCatalogEntity, typo, target);
                await addUniqueItem(meta.collection, typo);
                renderTablaGestionRubros();
                actualizarBadgeAlertasRubros();
                actualizarBadgeAlertasMarcas();
                showToast(`Validado: "${capitalizeFirstLetter(typo)}" marcada como correcta.`, 'fa-check-circle', '#1cc88a');
                return;
            }

            const btnOficializar = e.target.closest('.btn-gestor-oficializar');
            if (btnOficializar) {
                const item = btnOficializar.dataset.rubro;
                await addUniqueItem(meta.collection, item);
                renderTablaGestionRubros();
                showToast(`${meta.singularCap} "${capitalizeFirstLetter(item)}" guardad${meta.articulo === 'la' ? 'a' : 'o'} como oficial.`, 'fa-check', '#1cc88a');
                return;
            }

            const btnVer = e.target.closest('.btn-gestor-ver');
            if (btnVer) {
                const item = btnVer.dataset.rubro;
                const modalEl = document.getElementById('modalGestionRubros');
                if (modalEl) bootstrap.Modal.getInstance(modalEl)?.hide();
                const targetFiltro = document.getElementById(meta.filtroId);
                if (targetFiltro && document.body.contains(targetFiltro)) {
                    targetFiltro.value = item;
                    aplicarFiltrosYRenderizar();
                } else {
                    const navProductos = document.querySelector('a[data-section="productos"]');
                    if (navProductos) {
                        navProductos.click();
                        setTimeout(() => {
                            const tf = document.getElementById(meta.filtroId);
                            if (tf) {
                                tf.value = item;
                                tf.dispatchEvent(new Event('change'));
                            }
                        }, 350);
                    }
                }
                return;
            }

            const btnRenombrar = e.target.closest('.btn-gestor-renombrar');
            if (btnRenombrar) {
                const oldItem = btnRenombrar.dataset.rubro;
                const count = parseInt(btnRenombrar.dataset.count) || 0;
                const nuevoRaw = await promptRenombrarEntidad(activeCatalogEntity, oldItem, count);
                if (!nuevoRaw) return;
                const nuevoNorm = normalizeString(nuevoRaw);
                if (!nuevoNorm || nuevoNorm === oldItem) return;

                await unificarORenombrarEntidad(activeCatalogEntity, oldItem, nuevoNorm, `Renombrando "${capitalizeFirstLetter(oldItem)}" a "${capitalizeFirstLetter(nuevoNorm)}"`);
                return;
            }

            const btnFusionar = e.target.closest('.btn-gestor-fusionar');
            if (btnFusionar) {
                const oldItem = btnFusionar.dataset.rubro;
                const count = parseInt(btnFusionar.dataset.count) || 0;
                const otrosItems = meta.getOficiales().filter(r => r !== oldItem);
                if (otrosItems.length === 0) {
                    await showAlertModal(`No hay otr${meta.articulo === 'la' ? 'as' : 'os'} ${meta.plural} disponibles para fusionar.`);
                    return;
                }

                const destinoNorm = await promptSeleccionarDestinoEntidad(activeCatalogEntity, oldItem, count, otrosItems);
                if (!destinoNorm) return;

                await unificarORenombrarEntidad(activeCatalogEntity, oldItem, destinoNorm, `Unificando "${capitalizeFirstLetter(oldItem)}" en "${capitalizeFirstLetter(destinoNorm)}"`);
                return;
            }

            const btnEliminar = e.target.closest('.btn-gestor-eliminar');
            if (btnEliminar) {
                const item = btnEliminar.dataset.rubro;
                const count = parseInt(btnEliminar.dataset.count) || 0;
                if (count > 0) {
                    const otrosItems = meta.getOficiales().filter(r => r !== item);
                    if (activeCatalogEntity === 'marcas') {
                        const accion = await showConfirmationModal(
                            `La marca <strong>"${capitalizeFirstLetter(item)}"</strong> tiene <strong>${count} productos</strong> asociados.<br><br>
                            ¿Deseas quitarles esta marca (dejarlos como <em>Sin Marca</em>) y eliminar <strong>"${capitalizeFirstLetter(item)}"</strong> del catálogo?`,
                            'Eliminar Marca con Productos',
                            { confirmText: 'Sí, quitar marca y eliminar', cancelText: 'Cancelar' }
                        );
                        if (accion) {
                            await unificarORenombrarEntidad('marcas', item, '', `Quitando marca "${capitalizeFirstLetter(item)}"`);
                        }
                        return;
                    }
                    const reasignar = await showConfirmationModal(
                        `El rubro <strong>"${capitalizeFirstLetter(item)}"</strong> tiene <strong>${count} productos</strong> asociados.<br><br>
                        Para mantener todos los productos con un rubro obligatorio, selecciona a qué rubro deseas moverlos antes de eliminar <strong>"${capitalizeFirstLetter(item)}"</strong>.`,
                        'Rubro con Productos Asociados',
                        { confirmText: 'Elegir Rubro Destino', cancelText: 'Cancelar' }
                    );
                    if (reasignar && otrosItems.length > 0) {
                        const destinoNorm = await promptSeleccionarDestinoEntidad('rubros', item, count, otrosItems);
                        if (destinoNorm) {
                            await unificarORenombrarEntidad('rubros', item, destinoNorm, `Reasignando y eliminando "${capitalizeFirstLetter(item)}"`);
                        }
                    }
                    return;
                }

                const confirmado = await showConfirmationModal(
                    `¿Deseas eliminar ${meta.articulo} ${meta.singular} vací${meta.articulo === 'la' ? 'a' : 'o'} <strong>"${capitalizeFirstLetter(item)}"</strong> del catálogo?`,
                    `Eliminar ${meta.singularCap}`
                );
                if (confirmado) {
                    await eliminarItemDeColeccion(activeCatalogEntity, item);
                    renderTablaGestionRubros();
                    showToast(`${meta.singularCap} "${capitalizeFirstLetter(item)}" eliminad${meta.articulo === 'la' ? 'a' : 'o'}.`, 'fa-trash', '#1cc88a');
                }
            }
        };
    }
}

function promptRenombrarEntidad(entity, oldItemNorm, count) {
    const meta = getEntityMeta(entity);
    return new Promise((resolve) => {
        let modalEl = document.getElementById('renombrarEntidadModal');
        if (modalEl) modalEl.remove();

        const modalHtml = `
            <div class="modal fade" id="renombrarEntidadModal" tabindex="-1" aria-hidden="true" style="z-index: 1090 !important;">
              <div class="modal-dialog modal-dialog-centered">
                <div class="modal-content shadow-lg border-0" style="border-radius: 1rem;">
                  <div class="modal-header bg-primary text-white" style="border-top-left-radius: 1rem; border-top-right-radius: 1rem;">
                    <h5 class="modal-title fw-bold"><i class="fas fa-pen me-2"></i>Renombrar ${meta.singularCap}</h5>
                    <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
                  </div>
                  <div class="modal-body p-4">
                    <p class="mb-3">Estás renombrando ${meta.articulo} ${meta.singular} <span class="badge bg-secondary">${capitalizeFirstLetter(oldItemNorm)}</span>.<br>
                    Se actualizarán automáticamente <strong>${count} productos</strong> asociados.</p>
                    <label class="form-label fw-bold small text-muted">Nuevo nombre corregido:</label>
                    <input type="text" class="form-control form-control-lg" id="input-renombrar-entidad" value="${capitalizeFirstLetter(oldItemNorm)}" autocomplete="off">
                  </div>
                  <div class="modal-footer bg-light">
                    <button type="button" class="btn btn-secondary rounded-pill px-4" data-bs-dismiss="modal">Cancelar</button>
                    <button type="button" class="btn btn-primary rounded-pill px-4 fw-bold" id="btn-confirmar-renombrar-entidad">Renombrar en Cascada</button>
                  </div>
                </div>
              </div>
            </div>
        `;
        document.body.insertAdjacentHTML('beforeend', modalHtml);
        modalEl = document.getElementById('renombrarEntidadModal');
        const inputEl = document.getElementById('input-renombrar-entidad');
        const btnConfirm = document.getElementById('btn-confirmar-renombrar-entidad');

        const bsModal = new bootstrap.Modal(modalEl);
        let resolved = false;

        const confirmar = () => {
            const val = inputEl.value.trim();
            if (!val) {
                inputEl.classList.add('is-invalid');
                inputEl.focus();
                return;
            }
            resolved = true;
            bsModal.hide();
            resolve(val);
        };

        btnConfirm.onclick = confirmar;
        inputEl.onkeydown = (ev) => {
            if (ev.key === 'Enter') {
                ev.preventDefault();
                confirmar();
            }
        };

        modalEl.addEventListener('shown.bs.modal', () => {
            inputEl.focus();
            inputEl.select();
        }, { once: true });

        modalEl.addEventListener('hidden.bs.modal', () => {
            if (!resolved) resolve(null);
            modalEl.remove();
        }, { once: true });

        bsModal.show();
        setTimeout(() => {
            const backdrops = document.querySelectorAll('.modal-backdrop');
            if (backdrops.length > 1) {
                backdrops[backdrops.length - 1].style.setProperty('z-index', '1085', 'important');
            }
        }, 30);
    });
}

function promptSeleccionarDestinoEntidad(entity, oldItemNorm, count, opciones) {
    const meta = getEntityMeta(entity);
    return new Promise((resolve) => {
        let modalEl = document.getElementById('selectRubroDestinoModal');
        if (modalEl) modalEl.remove();

        const optionsHtml = opciones.map(r => `<option value="${r}">${capitalizeFirstLetter(r)}</option>`).join('');
        const similar = findSimilarRubro(oldItemNorm, opciones);

        const modalHtml = `
            <div class="modal fade" id="selectRubroDestinoModal" tabindex="-1" aria-hidden="true" style="z-index: 1080;">
              <div class="modal-dialog modal-dialog-centered">
                <div class="modal-content shadow-lg border-0" style="border-radius: 1rem;">
                  <div class="modal-header bg-primary text-white" style="border-top-left-radius: 1rem; border-top-right-radius: 1rem;">
                    <h5 class="modal-title fw-bold"><i class="fas fa-compress-arrows-alt me-2"></i>Unificar ${meta.singularCap}</h5>
                    <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
                  </div>
                  <div class="modal-body p-4">
                    <p class="mb-3">Se moverán <strong>${count} productos</strong> de ${meta.articulo} ${meta.singular} <span class="badge bg-secondary">${capitalizeFirstLetter(oldItemNorm)}</span> hacia ${meta.articulo} siguiente ${meta.singular} oficial:</p>
                    <label class="form-label fw-bold small text-muted">Seleccionar ${meta.singularCap} Destino:</label>
                    <select class="form-select form-select-lg mb-2" id="select-rubro-destino-input">
                        <option value="">-- Elegir ${meta.singularCap} Destino --</option>
                        ${optionsHtml}
                    </select>
                    ${similar ? `<div class="form-text text-primary fw-bold"><i class="fas fa-magic me-1"></i>Sugerencia automática: "${capitalizeFirstLetter(similar)}"</div>` : ''}
                  </div>
                  <div class="modal-footer bg-light">
                    <button type="button" class="btn btn-secondary rounded-pill px-4" data-bs-dismiss="modal">Cancelar</button>
                    <button type="button" class="btn btn-primary rounded-pill px-4 fw-bold" id="btn-confirmar-rubro-destino">Unificar Productos</button>
                  </div>
                </div>
              </div>
            </div>
        `;
        document.body.insertAdjacentHTML('beforeend', modalHtml);
        modalEl = document.getElementById('selectRubroDestinoModal');
        const selectEl = document.getElementById('select-rubro-destino-input');
        const btnConfirm = document.getElementById('btn-confirmar-rubro-destino');
        if (similar && selectEl) selectEl.value = similar;

        const bsModal = new bootstrap.Modal(modalEl);
        let resolved = false;

        btnConfirm.onclick = () => {
            if (!selectEl.value) {
                selectEl.classList.add('is-invalid');
                return;
            }
            resolved = true;
            bsModal.hide();
            resolve(selectEl.value);
        };

        modalEl.addEventListener('hidden.bs.modal', () => {
            if (!resolved) resolve(null);
            modalEl.remove();
        }, { once: true });

        bsModal.show();
    });
}

export { init, abrirProductoModal, abrirModalGestionRubros };