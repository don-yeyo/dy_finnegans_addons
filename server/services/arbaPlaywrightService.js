const { chromium } = require('playwright-core');
const ArbaService = require('./arbaService');

const DEFAULT_REGLAS_AGRUPAMIENTO_FAMILIAS = [
    { familias: ['PAS'], codigoArba: '190220', descripcion: 'PASTAS FRESCAS' },
    { familias: ['HOJ'], codigoArba: '210690', descripcion: 'TAPAS Y PASCUALINAS' },
    { familias: ['PAN', 'FIE'], codigoArba: '210690', descripcion: 'PANIFICADOS/TORTILLAS' },
    { familias: ['DER'], codigoArba: '210690', descripcion: 'VAINILLAS/PIONONOS' }
];

/**
 * ArbaPlaywrightService — Automatización con Playwright para la plataforma web de ARBA COT.
 *
 * Soporta:
 * - Modo Supervisor (ARBA_PLAYWRIGHT_SUPERVISOR_MODE=true): muestra el navegador visible para auditar clics.
 * - Modo Segundo Plano (ARBA_PLAYWRIGHT_SUPERVISOR_MODE=false): ejecuta en modo headless.
 * - Motor opcional de simulación de interacción humana (pausas variables, movimiento interpolado,
 *   tipeo carácter por carácter con errores y autocorrección, e ingreso especial de fechas ARBA).
 */
class ArbaPlaywrightService {
    constructor() {
        this.isServerless = (
            process.env.NETLIFY === 'true' ||
            Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME) ||
            typeof globalThis.Netlify !== 'undefined' ||
            process.env.ARBA_PLAYWRIGHT_SERVERLESS === 'true'
        );
        this.supervisorMode = this.isServerless ? false : (process.env.ARBA_PLAYWRIGHT_SUPERVISOR_MODE === 'true');
        this.supervisorKeepOpen = this.isServerless ? false : (process.env.ARBA_SUPERVISOR_KEEP_OPEN === 'true');
        this.supervisorMaxItems = parseInt(process.env.ARBA_SUPERVISOR_MAX_ITEMS, 10) || 0;
        this.maxProductosTabla = parseInt(process.env.ARBA_MAX_PRODUCTOS_TABLA, 10) || 30;
        this.productoAgregarRetries = Math.max(1, parseInt(process.env.ARBA_PRODUCTO_AGREGAR_RETRIES, 10) || 2);
        this.productoDescTimeoutMs = Math.max(1000, parseInt(process.env.ARBA_PRODUCTO_DESC_TIMEOUT_MS, 10) || 10000);
        this.productoDescRetries = Math.max(1, parseInt(process.env.ARBA_PRODUCTO_DESC_RETRIES, 10) || 3);
        this.productoRetryDelayMs = Math.max(200, parseInt(process.env.ARBA_PRODUCTO_RETRY_DELAY_MS, 10) || 2000);
        this.agruparProductosExcedente = process.env.ARBA_AGRUPAR_PRODUCTOS_EXCEDENTE !== 'false';
        this.agruparProductosSiempre = process.env.ARBA_AGRUPAR_PRODUCTOS_SIEMPRE === 'true';
        this.reglasAgrupamientoFamilias = this._parseReglasAgrupamientoFamilias(process.env.ARBA_AGRUPAMIENTO_FAMILIAS_JSON);
        this.headless = this.isServerless ? true : (this.supervisorMode ? false : (process.env.ARBA_PLAYWRIGHT_HEADLESS !== 'false'));
        this.chromiumPackUrl = (
            process.env.ARBA_CHROMIUM_PACK_URL ||
            'https://github.com/Sparticuz/chromium/releases/download/v158.0.0/chromium-v158.0.0-pack.x64.tar'
        ).trim();
        const rawBlockAssets = String(process.env.ARBA_BLOCK_NON_ESSENTIAL_ASSETS || '').trim().toLowerCase();
        this.blockNonEssentialAssets = rawBlockAssets !== ''
            ? rawBlockAssets === 'true'
            : this.isServerless;
        this.supervisorHoldOpenMs = parseInt(process.env.ARBA_SUPERVISOR_HOLD_OPEN_MS, 10) || 30000;
        this.finalConfirmEnabled = process.env.ARBA_FINAL_CONFIRM_ENABLED === 'true';
        this.docTipoComprobante = (process.env.ARBA_DOC_TIPO_COMPROBANTE || 'REMITO R').trim();
        this.channel = (process.env.ARBA_PLAYWRIGHT_CHANNEL !== undefined ? process.env.ARBA_PLAYWRIGHT_CHANNEL : 'chrome').trim();
        this.targetUrl = (
            process.env.ARBA_PLAYWRIGHT_TARGET_URL ||
            'https://www.arba.gov.ar/GuiaTramites/TramiteSeleccionado.asp?tramite=652&categ=34'
        ).trim();
        this.logoutUrl = (process.env.ARBA_LOGOUT_URL || 'https://cot.arba.gov.ar/TransporteBienes/Logout').trim();
        this.timeoutMs = parseInt(process.env.ARBA_PLAYWRIGHT_TIMEOUT_MS, 10) || 60000;
        this.confirmTimeoutMs = parseInt(process.env.ARBA_CONFIRM_TIMEOUT_MS, 10) || Math.max(60000, this.timeoutMs);
        this.localidadAjaxRetries = Math.max(1, parseInt(process.env.ARBA_LOCALIDAD_AJAX_RETRIES, 10) || 2);
        this.timeZone = (process.env.ARBA_TIMEZONE || 'America/Argentina/Buenos_Aires').trim();
        this.locale = (process.env.ARBA_PLAYWRIGHT_LOCALE || 'es-AR').trim();
        this.acceptLanguage = (process.env.ARBA_PLAYWRIGHT_ACCEPT_LANGUAGE || 'es-AR,es;q=0.9,en-US;q=0.8,en;q=0.7').trim();
        this.userAgentOverride = (process.env.ARBA_PLAYWRIGHT_USER_AGENT || '').trim();
        this.viewportWidth = parseInt(process.env.ARBA_PLAYWRIGHT_VIEWPORT_WIDTH, 10) || 1366;
        this.viewportHeight = parseInt(process.env.ARBA_PLAYWRIGHT_VIEWPORT_HEIGHT, 10) || 900;

        // Simulación humana (desactivada por defecto salvo ARBA_PLAYWRIGHT_HUMAN_SIMULATION=true)
        this.humanSimulation = process.env.ARBA_PLAYWRIGHT_HUMAN_SIMULATION === 'true';
        this.minDelayMs = parseInt(process.env.ARBA_HUMAN_MIN_DELAY_MS, 10) || 60;
        this.maxDelayMs = parseInt(process.env.ARBA_HUMAN_MAX_DELAY_MS, 10) || 180;
        this.actionPauseMs = parseInt(process.env.ARBA_HUMAN_ACTION_PAUSE_MS, 10) || 450;
        this.typoProbability = parseFloat(process.env.ARBA_HUMAN_TYPO_PROBABILITY || '0.12');

        // Credenciales y datos fijos de origen (parametrizados por env vars)
        this.cuitEmpresa = String(process.env.ARBA_CUIT_EMPRESA || '30643380265').replace(/\D/g, '').trim();
        this.webCuit = String(process.env.ARBA_WEB_CUIT || this.cuitEmpresa || '').replace(/\D/g, '').trim();
        this.webClaveCit = process.env.ARBA_WEB_CLAVE_CIT || '';
        this.arbaUser = process.env.ARBA_COT_USER || '';
        this.arbaPassword = process.env.ARBA_COT_PASSWORD || '';
        this.cotMode = (process.env.ARBA_COT_MODE || 'PLAYWRIGHT').toUpperCase();

        this.origenProvinciaTemp = (process.env.ARBA_ORIGEN_PROVINCIA_TEMP || 'C').trim();
        this.origenProvincia = (process.env.ARBA_ORIGEN_PROVINCIA || 'B').trim();
        this.origenLocalidadValue = (process.env.ARBA_ORIGEN_LOCALIDAD_VALUE || '8029').trim();
        this.origenCalle = process.env.ARBA_ORIGEN_CALLE || 'Elguea Román';
        this.origenNumero = process.env.ARBA_ORIGEN_NUMERO || '552';
        this.recorridoUrbanoLocalidadValue = (process.env.ARBA_RECORRIDO_URBANO_LOCALIDAD_VALUE || this.origenLocalidadValue || '8029').trim();
        this.recorridoUrbanoCalle = process.env.ARBA_RECORRIDO_URBANO_CALLE || this.origenCalle || 'Elguea Román';
        this.itemUnidadMedidaDefault = (process.env.ARBA_ITEM_UNIDAD_MEDIDA_DEFAULT || '3').trim();
        this.itemUnidadMedidaPropiaDefault = (process.env.ARBA_ITEM_UNIDAD_MEDIDA_PROPIA_DEFAULT || 'Unidades').trim();

        // Selectores DOM parametrizables por variable de entorno
        this.selectors = {
            iniciarTramite: process.env.ARBA_SEL_INICIAR_TRAMITE ||
                'body > div.container-fluid.pt-2.pr-5.mr-5.contPagina > div > div.col-12.col.col-md-4.pr-4 > div.col-9.offset-3.pt-5.pr-0 > button',
            loginCuit: process.env.ARBA_SEL_LOGIN_CUIT || '#CUIT',
            loginClave: process.env.ARBA_SEL_LOGIN_CLAVE || '#clave_Cuit',
            loginSubmit: process.env.ARBA_SEL_LOGIN_SUBMIT || '#frmDatos > div > button',
            continuar: process.env.ARBA_SEL_CONTINUAR ||
                'body > div.container-fluid.py-1.contPagina > form > div > div > div > div > div.card-footer.d-flex.justify-content-center.mt-4 > button',
            obtenerCodigo: process.env.ARBA_SEL_OBTENER_CODIGO || '#cmenu > li:nth-child(1) > a',
            sujetoGenerador: process.env.ARBA_SEL_SUJETO_GENERADOR ||
                '#collapseOne > div > fieldset.mb-5.mt-2 > div > div > label:nth-child(3)',
            emisorTenedorLabel: process.env.ARBA_SEL_EMISOR_TENEDOR_LABEL ||
                '#collapseOne > div > fieldset.mb-5.my-4 > div:nth-child(3) > div > label:nth-child(4)',
            emisorProvincia: process.env.ARBA_SEL_EMISOR_PROVINCIA || '#emisorTenedorNO',
            emisorLocalidades: process.env.ARBA_SEL_EMISOR_LOCALIDADES || '#SEL2emisorLocalidades',
            origenCalle: process.env.ARBA_SEL_ORIGEN_CALLE ||
                '#collapseOne > div > fieldset.my-3 > div:nth-child(5) > div > input',
            origenNumero: process.env.ARBA_SEL_ORIGEN_NUMERO ||
                '#collapseOne > div > fieldset.my-3 > div:nth-child(6) > div:nth-child(2) > input',
            transportePropio: process.env.ARBA_SEL_TRANSPORTE_PROPIO || '#transportePropio',
            transporteTerceros: process.env.ARBA_SEL_TRANSPORTE_TERCEROS || '#transporteTerceros',
            transportistaCuit: process.env.ARBA_SEL_TRANSPORTISTA_CUIT || '#auxTransportistaCuit',
            patenteCamion: process.env.ARBA_SEL_PATENTE_CAMION ||
                '#collapseTwo > div > fieldset.mt-1 > div:nth-child(5) > div > input',
            patenteAcoplado: process.env.ARBA_SEL_PATENTE_ACOPLADO ||
                '#collapseTwo > div > fieldset.mt-1 > div:nth-child(6) > div > input',
            radioRecorrido: process.env.ARBA_SEL_RADIO_RECORRIDO || '#radioUrbano',
            recorridoUrbanoLocalidad: process.env.ARBA_SEL_RECORRIDO_URBANO_LOCALIDAD || '#SEL2recorridoUrbanoLocalidad',
            recorridoUrbanoCalle: process.env.ARBA_SEL_RECORRIDO_URBANO_CALLE || '#recorridoUrbano > div:nth-child(3) > div > input',
            fechaTraslado: process.env.ARBA_SEL_FECHA_TRASLADO || '#auxFechaOrigenTrasladoBienes',
            horaTraslado: process.env.ARBA_SEL_HORA_TRASLADO ||
                '#collapseTwo > div > fieldset:nth-child(5) > div:nth-child(3) > div.col-12.col-sm-7.col-md-5.col-lg-5.col-xl-3.col-xxl-3 > input:nth-child(1)',
            minutoTraslado: process.env.ARBA_SEL_MINUTO_TRASLADO ||
                '#collapseTwo > div > fieldset:nth-child(5) > div:nth-child(3) > div.col-12.col-sm-7.col-md-5.col-lg-5.col-xl-3.col-xxl-3 > input:nth-child(2)',
            distancia: process.env.ARBA_SEL_DISTANCIA || '#distanciaE500y1000',
            operacion: process.env.ARBA_SEL_OPERACION || '#operacionIdentificada',
            continuarOperacion: process.env.ARBA_SEL_CONTINUAR_OPERACION ||
                '#collapseThree > div > fieldset > div.form-group.row.my-3.ml-3 > div > button',
            destinatarioCuit: process.env.ARBA_SEL_DESTINATARIO_CUIT || '#auxDestinatarioCuit',
            destinatarioTenedorSi: process.env.ARBA_SEL_DESTINATARIO_TENEDOR_SI || '#destinatarioTenedorSI',
            destinatarioProvincia: process.env.ARBA_SEL_DESTINATARIO_PROVINCIA || '[name="destinatarioDomicilioProvincia"]',
            destinatarioLocalidades: process.env.ARBA_SEL_DESTINATARIO_LOCALIDADES || '#SEL2destinatarioLocalidades',
            destinatarioCalle: process.env.ARBA_SEL_DESTINATARIO_CALLE || '[name="destinatarioDomicilioCalle"]',
            destinatarioNumero: process.env.ARBA_SEL_DESTINATARIO_NUMERO || '[name="destinatarioDomicilioNumero"]',
            agregarProd: process.env.ARBA_SEL_AGREGAR_PROD || '[name="agregarProd"]',
            itemCodigoUnicoPrefix: (process.env.ARBA_SEL_ITEM_CODIGO_UNICO_PREFIX || 'operacionProductoTablaCodigoUnico').trim(),
            itemUnidadMedidaPrefix: (process.env.ARBA_SEL_ITEM_UNIDAD_MEDIDA_PREFIX || 'operacionProductoTablaUnidadMedida').trim(),
            itemCantidadPrefix: (process.env.ARBA_SEL_ITEM_CANTIDAD_PREFIX || 'operacionProductoTablaCantidad').trim(),
            itemDetallePrefix: (process.env.ARBA_SEL_ITEM_DETALLE_PREFIX || 'operacionProductoTablaDetalle').trim(),
            itemUnidadPropiaPrefix: (process.env.ARBA_SEL_ITEM_UNIDAD_PROPIA_PREFIX || 'operacionProductoTablaUnidadMedidaPropia').trim(),
            itemCantidadPropiaPrefix: (process.env.ARBA_SEL_ITEM_CANTIDAD_PROPIA_PREFIX || 'operacionProductoTablaCantidadPropia').trim(),
            itemDescProductoPrefix: (process.env.ARBA_SEL_ITEM_DESC_PRODUCTO_PREFIX || 'descProducto').trim(),
            itemEliminarPrefix: (process.env.ARBA_SEL_ITEM_ELIMINAR_PREFIX || 'eliminar').trim(),
            botonAgregarItem: process.env.ARBA_SEL_BOTON_AGREGAR_ITEM || '[name="botonAgregar"]',
            confirmarProductos: process.env.ARBA_SEL_CONFIRMAR_PRODUCTOS || '[name="confirmarProductos"]',
            agregarDoc: process.env.ARBA_SEL_AGREGAR_DOC || '#collapseThree > div > fieldset > div > div > input',
            docTipoComprobante: process.env.ARBA_SEL_DOC_TIPO_COMPROBANTE || '[name="operacionDocumentacionTipoComprobante"]',
            docPrefijo: process.env.ARBA_SEL_DOC_PREFIJO || '[name="operacionDocumentacionGralPrefijo"]',
            docNumero: process.env.ARBA_SEL_DOC_NUMERO || '[name="operacionDocumentacionGralNumero"]',
            docFecha: process.env.ARBA_SEL_DOC_FECHA || '[name="auxOperacionDocumentacionFechaComprobante"]',
            docImporte: process.env.ARBA_SEL_DOC_IMPORTE || '[name="operacionDocumentacionImporte"]',
            docAceptar: process.env.ARBA_SEL_DOC_ACEPTAR || '[name="aceptar"]',
            aceptarOperacion: process.env.ARBA_SEL_ACEPTAR_OPERACION ||
                'body > div.container-fluid.py-4.contPagina > div.row.mt-2 > div > form > div.card-footer.d-flex.justify-content-center.mt-4 > input.btn.btn-primary',
            preconfirmarCot: process.env.ARBA_SEL_PRECONFIRMAR_COT ||
                '#emisor > div.row.mt-1 > div > form > div > div > div.card-footer.d-flex.justify-content-center.mt-4 > input.btn.btn-primary.mr-2',
            confirmarCotFinal: process.env.ARBA_SEL_CONFIRMAR_COT_FINAL ||
                'body > div.container-fluid.py-4.contPagina > form > div > div > div > div.card-body > div > div > input:nth-child(1)',
            navSesionBtn: process.env.ARBA_SEL_NAV_SESION_BTN ||
                'body > nav.navbar.navbar-expand-lg.navApps.fixed-top.no-gutters.p-0 > div > button',
            cerrarSesion: process.env.ARBA_SEL_CERRAR_SESION || '#collapseDatosSesionApp > small > a'
        };

        this.arbaService = new ArbaService();
        this._activeCancelCheck = null;
        this._activeAbortSignal = null;
    }

    /**
     * Registra la señal de cancelación activa de la operación en curso.
     */
    _setActiveCancellation(isCancelled = null, abortSignal = null) {
        this._activeCancelCheck = typeof isCancelled === 'function' ? isCancelled : null;
        this._activeAbortSignal = abortSignal || null;
    }

    /**
     * Genera un entero aleatorio entre min y max (inclusive).
     */
    _randomInt(min, max) {
        const low = Math.min(min, max);
        const high = Math.max(min, max);
        return Math.floor(Math.random() * (high - low + 1)) + low;
    }

    /**
     * Construye una excepción estándar de cancelación cooperativa.
     */
    _createCancelError() {
        const err = new Error('Proceso cancelado por el usuario.');
        err.code = 'JOB_CANCELLED';
        return err;
    }

    /**
     * Verifica si el usuario solicitó cancelar vía callback o AbortSignal.
     */
    _checkCancelled(isCancelled = null, abortSignal = null) {
        const checkFn = isCancelled || this._activeCancelCheck;
        const sig = abortSignal || this._activeAbortSignal;
        if (sig?.aborted || (typeof checkFn === 'function' && checkFn())) {
            throw this._createCancelError();
        }
    }

    /**
     * Ejecuta una promesa compitiendo contra una señal de cancelación cooperativa para abortar esperas largas al instante.
     */
    async _raceAbort(promise, isCancelled = null, abortSignal = null) {
        const checkFn = isCancelled || this._activeCancelCheck;
        const sig = abortSignal || this._activeAbortSignal;
        this._checkCancelled(checkFn, sig);
        if (!sig && typeof checkFn !== 'function') {
            return promise;
        }

        // Evitar unhandled rejection si la promesa subyacente falla luego del aborto
        Promise.resolve(promise).catch(() => { });

        let abortHandler = null;
        let pollTimer = null;

        const cancelPromise = new Promise((_, reject) => {
            const triggerCancel = () => reject(this._createCancelError());

            if (sig) {
                if (sig.aborted) {
                    triggerCancel();
                    return;
                }
                abortHandler = () => triggerCancel();
                sig.addEventListener('abort', abortHandler, { once: true });
            }

            if (typeof checkFn === 'function') {
                pollTimer = setInterval(() => {
                    if (checkFn()) {
                        triggerCancel();
                    }
                }, 150);
                if (typeof pollTimer.unref === 'function') pollTimer.unref();
            }
        });

        try {
            return await Promise.race([promise, cancelPromise]);
        } finally {
            if (sig && abortHandler) {
                sig.removeEventListener('abort', abortHandler);
            }
            if (pollTimer) {
                clearInterval(pollTimer);
            }
        }
    }

    /**
     * Pausa asíncrona con soporte de cancelación inmediata vía AbortSignal y callback isCancelled.
     */
    async _sleep(ms, isCancelled = null, abortSignal = null) {
        const checkFn = isCancelled || this._activeCancelCheck;
        const sig = abortSignal || this._activeAbortSignal;
        this._checkCancelled(checkFn, sig);
        const targetMs = Math.max(0, Number(ms) || 0);
        if (targetMs === 0) return;

        if (!sig && typeof checkFn !== 'function') {
            return new Promise(resolve => setTimeout(resolve, targetMs));
        }

        return new Promise((resolve, reject) => {
            let mainTimer = null;
            let pollTimer = null;
            let settled = false;

            const cleanup = () => {
                if (mainTimer) clearTimeout(mainTimer);
                if (pollTimer) clearInterval(pollTimer);
                if (sig && onAbort) {
                    sig.removeEventListener('abort', onAbort);
                }
            };

            const finishResolve = () => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve();
            };

            const finishReject = () => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(this._createCancelError());
            };

            const onAbort = () => finishReject();

            if (sig) {
                if (sig.aborted) return finishReject();
                sig.addEventListener('abort', onAbort, { once: true });
            }

            if (typeof checkFn === 'function') {
                pollTimer = setInterval(() => {
                    if (checkFn()) finishReject();
                }, 100);
                if (typeof pollTimer.unref === 'function') pollTimer.unref();
            }

            mainTimer = setTimeout(() => {
                if (sig?.aborted || (typeof checkFn === 'function' && checkFn())) {
                    return finishReject();
                }
                finishResolve();
            }, targetMs);
        });
    }

    /**
     * Pausa variable para emular tiempos de lectura y reacción humana.
     */
    async humanPause(minMs = 250, maxMs = 700, enabled = this.humanSimulation, isCancelled = null, abortSignal = null) {
        this._checkCancelled(isCancelled, abortSignal);
        if (!enabled) return;
        const delay = this._randomInt(minMs, maxMs);
        await this._sleep(delay, isCancelled, abortSignal);
    }

    /**
     * Devuelve un carácter erróneo cercano para simular equivocaciones humanas al tipear.
     */
    _getNearbyTypoChar(char) {
        const keyboardNeighbors = {
            a: 'sqwz', b: 'vghn', c: 'xdfv', d: 'serfcx', e: 'wsdr',
            f: 'drtgvc', g: 'ftyhbv', h: 'gyujnb', i: 'ujko', j: 'huikmn',
            k: 'jiolm', l: 'kop', m: 'njk', n: 'bhjm', o: 'iklp',
            p: 'ol', q: 'wa', r: 'edft', s: 'awedxz', t: 'rfgy',
            u: 'yhji', v: 'cfgb', w: 'qase', x: 'zsdc', y: 'tghu',
            z: 'asx',
            '0': '98', '1': '23', '2': '13', '3': '24', '4': '35',
            '5': '46', '6': '57', '7': '68', '8': '79', '9': '80'
        };
        const lower = String(char).toLowerCase();
        const pool = keyboardNeighbors[lower];
        if (!pool) return 'x';
        const picked = pool[this._randomInt(0, pool.length - 1)];
        return char === char.toUpperCase() && char !== lower ? picked.toUpperCase() : picked;
    }

    /**
     * Obtiene día, mes, año, hora y minutos en la zona horaria configurada (Argentina por defecto).
     */
    _getDateTimeParts(dateInput = new Date()) {
        const dateObj = dateInput instanceof Date ? dateInput : new Date(dateInput);
        const formatter = new Intl.DateTimeFormat('en-GB', {
            timeZone: this.timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
        });
        const partsMap = {};
        for (const p of formatter.formatToParts(dateObj)) {
            if (p.type !== 'literal') {
                partsMap[p.type] = p.value;
            }
        }
        return {
            dd: partsMap.day,
            mm: partsMap.month,
            yyyy: partsMap.year,
            hh: partsMap.hour === '24' ? '00' : partsMap.hour,
            min: partsMap.minute
        };
    }

    /**
     * Resuelve fecha y hora de traslado a partir de los datos ingresados por el usuario en Paso 2,
     * utilizando la fecha/hora actual en la zona horaria configurada solo como fallback.
     */
    _resolveFechaHoraTraslado(transporte = {}) {
        const fallback = this._getDateTimeParts(new Date());
        let { dd, mm, yyyy, hh, min } = fallback;

        const fechaStr = String(transporte.fechaPartida || '').trim();
        const fechaMatch = fechaStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (fechaMatch) {
            yyyy = fechaMatch[1];
            mm = fechaMatch[2];
            dd = fechaMatch[3];
        }

        const horaStr = String(transporte.horaPartida || '').trim();
        const horaMatch = horaStr.match(/^(\d{2}):?(\d{2})$/);
        if (horaMatch) {
            const parsedHh = parseInt(horaMatch[1], 10);
            const parsedMin = parseInt(horaMatch[2], 10);
            if (parsedHh >= 0 && parsedHh <= 23 && parsedMin >= 0 && parsedMin <= 59) {
                hh = horaMatch[1];
                min = horaMatch[2];
            }
        }

        return { dd, mm, yyyy, hh, min };
    }

    /**
     * Emite una línea de log hacia consola y hacia el recolector en memoria del lote (si se suministra).
     */
    _emitLog(onLog, level, message) {
        const prefix = `[ArbaPlaywright] ${message}`;
        if (level === 'error') console.error(prefix);
        else if (level === 'warn') console.warn(prefix);
        else console.log(prefix);

        if (typeof onLog === 'function') {
            onLog(level, prefix);
        }
    }

    /**
     * Parsea y valida las reglas ordenadas de agrupamiento escalonado por familia desde ARBA_AGRUPAMIENTO_FAMILIAS_JSON.
     */
    _parseReglasAgrupamientoFamilias(rawJson) {
        const cloneDefault = () => DEFAULT_REGLAS_AGRUPAMIENTO_FAMILIAS.map(r => ({
            familias: [...r.familias],
            codigoArba: r.codigoArba,
            descripcion: r.descripcion
        }));

        if (!rawJson || !String(rawJson).trim()) {
            return cloneDefault();
        }

        try {
            const parsed = JSON.parse(String(rawJson).trim());
            if (!Array.isArray(parsed) || parsed.length === 0) {
                console.warn('[ArbaPlaywright] ARBA_AGRUPAMIENTO_FAMILIAS_JSON no es un array válido; usando reglas por defecto.');
                return cloneDefault();
            }

            const validas = [];
            for (const r of parsed) {
                const familias = Array.isArray(r?.familias)
                    ? r.familias.map(f => String(f || '').trim().toUpperCase()).filter(Boolean)
                    : [];
                const codigoArba = String(r?.codigoArba || '').replace(/\D/g, '').trim();
                const descripcion = String(r?.descripcion || '').trim();
                if (familias.length > 0 && codigoArba && descripcion) {
                    validas.push({ familias, codigoArba, descripcion });
                }
            }

            if (validas.length === 0) {
                console.warn('[ArbaPlaywright] ARBA_AGRUPAMIENTO_FAMILIAS_JSON no contiene reglas válidas; usando reglas por defecto.');
                return cloneDefault();
            }

            return validas;
        } catch (err) {
            console.warn(`[ArbaPlaywright] Error parseando ARBA_AGRUPAMIENTO_FAMILIAS_JSON (${err.message}); usando reglas por defecto.`);
            return cloneDefault();
        }
    }

    /**
     * Determina si corresponde consultar familias y consolidar los ítems del remito antes de cargar en ARBA.
     */
    shouldAgruparProductos(cantidadItems = 0, agruparSiempreOverride = undefined) {
        const total = Number(cantidadItems) || 0;
        const siempre = typeof agruparSiempreOverride === 'boolean'
            ? agruparSiempreOverride
            : this.agruparProductosSiempre;

        if (siempre) {
            return total > 1;
        }
        return Boolean(this.agruparProductosExcedente && total > this.maxProductosTabla);
    }

    /**
     * Agrupa ítems por familia/rubro de producto (ProductoFamiliaCodigo):
     * - Si agruparSiempre=true, consolida todas las familias configuradas para minimizar filas en ARBA.
     * - Si agruparSiempre=false, se ejecuta escalonadamente solo al superar ARBA_MAX_PRODUCTOS_TABLA y frena al bajar al límite.
     */
    _agruparProductosEscalonadoPorFamilia(items = [], onLog = null, { agruparSiempre = this.agruparProductosSiempre } = {}) {
        const original = Array.isArray(items) ? items.map(it => ({ ...it })) : [];
        if (!agruparSiempre && original.length <= this.maxProductosTabla) {
            return { items: original, applied: false, etapasAplicadas: [] };
        }
        if (agruparSiempre && original.length <= 1) {
            return { items: original, applied: false, etapasAplicadas: [] };
        }

        let listaActual = original;
        const etapasAplicadas = [];

        this._emitLog(
            onLog,
            agruparSiempre ? 'info' : 'warn',
            agruparSiempre
                ? `El remito posee ${listaActual.length} ítems y ARBA_AGRUPAR_PRODUCTOS_SIEMPRE=true. Iniciando agrupamiento por familia/rubro de producto...`
                : `El remito posee ${listaActual.length} ítems (> límite ARBA de ${this.maxProductosTabla}). Iniciando agrupamiento escalonado por familia de producto...`
        );

        for (let stageIdx = 0; stageIdx < this.reglasAgrupamientoFamilias.length; stageIdx++) {
            if (!agruparSiempre && listaActual.length <= this.maxProductosTabla) {
                break;
            }

            const regla = this.reglasAgrupamientoFamilias[stageIdx];
            const familiasLabel = regla.familias.join('/');

            // Agrupar posiciones coincidentes por unidad de medida para respetar tipos de bulto/unidad en ARBA
            const subgruposPorUnidad = new Map();
            for (let i = 0; i < listaActual.length; i++) {
                const it = listaActual[i];
                if (!it || it.esAgrupadoFamilia) continue;
                const fam = String(it.familiaCodigo || '').trim().toUpperCase();
                if (!regla.familias.includes(fam)) continue;

                const unidadMedida = String(it.unidadMedida || this.itemUnidadMedidaDefault || '3').trim();
                const unidadDescripcion = String(this.itemUnidadMedidaPropiaDefault || it.unidadDescripcion || 'Unidades').trim();
                const unitKey = `${unidadMedida}|${unidadDescripcion}`;

                if (!subgruposPorUnidad.has(unitKey)) {
                    subgruposPorUnidad.set(unitKey, {
                        unidadMedida,
                        unidadDescripcion,
                        indices: [i]
                    });
                } else {
                    subgruposPorUnidad.get(unitKey).indices.push(i);
                }
            }

            const subgruposConsolidables = Array.from(subgruposPorUnidad.values()).filter(g => g.indices.length >= 2);
            if (subgruposConsolidables.length === 0) {
                this._emitLog(
                    onLog,
                    'info',
                    `Etapa ${stageIdx + 1} (${familiasLabel}): sin subgrupos consolidables (>= 2 ítems). Filas actuales: ${listaActual.length}.`
                );
                continue;
            }

            const filasAntes = listaActual.length;
            const skipIndices = new Set();
            const replacements = new Map();
            const detalleEtapa = [];

            for (const subgrupo of subgruposConsolidables) {
                const firstIdx = subgrupo.indices[0];
                let cantidadSum = 0;
                const codigosPropios = [];
                const firstItem = listaActual[firstIdx];

                for (const idxItem of subgrupo.indices) {
                    const it = listaActual[idxItem];
                    let cantNum = Number(it.cantidadNumerica);
                    if (!Number.isFinite(cantNum)) {
                        const parsed = parseFloat(String(it.cantidadTexto || it.cantidad || '0').replace(',', '.'));
                        cantNum = Number.isFinite(parsed) ? parsed : 0;
                    }
                    cantidadSum += cantNum;
                    if (it.codigoPropio) codigosPropios.push(it.codigoPropio);
                    if (idxItem !== firstIdx) {
                        skipIndices.add(idxItem);
                    }
                }

                const rounded = Math.round(cantidadSum * 100) / 100;
                const cantidadTexto = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
                const descFinal = String(regla.descripcion || '').trim().substring(0, 40);

                replacements.set(firstIdx, {
                    index: 0,
                    codigoArba: regla.codigoArba,
                    codigoArbaFuente: 'agrupado_familia',
                    unidadMedida: subgrupo.unidadMedida,
                    unidadDescripcion: subgrupo.unidadDescripcion,
                    cantidad: rounded,
                    cantidadNumerica: rounded,
                    cantidadTexto,
                    codigoPropio: `FAM_${regla.familias.join('_')}(${subgrupo.indices.length})`,
                    descripcion: descFinal,
                    familiaCodigo: familiasLabel,
                    esAgrupadoFamilia: true,
                    groupedCount: subgrupo.indices.length,
                    groupedCodigosPropios: codigosPropios,
                    codigoArbaOriginalPrimero: firstItem?.codigoArba || ''
                });

                detalleEtapa.push({
                    itemsAgrupados: subgrupo.indices.length,
                    codigoArba: regla.codigoArba,
                    descripcion: descFinal,
                    cantidadTexto,
                    unidadMedida: subgrupo.unidadMedida
                });
            }

            const nuevaLista = [];
            for (let i = 0; i < listaActual.length; i++) {
                if (skipIndices.has(i)) continue;
                if (replacements.has(i)) {
                    nuevaLista.push(replacements.get(i));
                } else {
                    nuevaLista.push(listaActual[i]);
                }
            }

            listaActual = nuevaLista;
            const filasDespues = listaActual.length;
            const resumenSubgrupos = detalleEtapa
                .map(d => `${d.itemsAgrupados} ítems -> 1 fila [${d.codigoArba} "${d.descripcion}", cant=${d.cantidadTexto}]`)
                .join('; ');

            etapasAplicadas.push({
                etapa: stageIdx + 1,
                familias: [...regla.familias],
                codigoArba: regla.codigoArba,
                descripcion: regla.descripcion,
                filasAntes,
                filasDespues,
                subgrupos: detalleEtapa
            });

            this._emitLog(
                onLog,
                'warn',
                `Etapa ${stageIdx + 1} (${familiasLabel}): ${resumenSubgrupos}. Filas: ${filasAntes} -> ${filasDespues}.`
            );
        }

        listaActual = listaActual.map((it, idx) => ({
            ...it,
            index: idx + 1
        }));

        if (etapasAplicadas.length > 0 && agruparSiempre) {
            this._emitLog(
                onLog,
                'info',
                `Agrupamiento por rubro finalizado: ${original.length} -> ${listaActual.length} fila(s).`
            );
        } else if (etapasAplicadas.length > 0 && listaActual.length <= this.maxProductosTabla) {
            this._emitLog(
                onLog,
                'info',
                `Agrupamiento escalonado finalizado con ${listaActual.length} fila(s) (<= límite ${this.maxProductosTabla}). Se detiene el escalonamiento sin agrupar familias restantes.`
            );
        }

        return {
            items: listaActual,
            applied: etapasAplicadas.length > 0,
            etapasAplicadas
        };
    }

    /**
     * Mueve el mouse de forma gradual hacia un elemento y ejecuta el clic.
     */
    async humanMoveAndClick(page, selector, enabled = this.humanSimulation, clickTimeoutMs = this.timeoutMs) {
        this._checkCancelled();
        const locator = page.locator(selector).first();
        await this._raceAbort(locator.waitFor({ state: 'visible', timeout: Math.min(this.timeoutMs, clickTimeoutMs) }));
        await locator.scrollIntoViewIfNeeded().catch(() => { });
        this._checkCancelled();

        if (!enabled) {
            await this._raceAbort(locator.click({ timeout: clickTimeoutMs }));
            return;
        }

        const box = await locator.boundingBox();
        if (box) {
            const targetX = box.x + box.width * (0.25 + Math.random() * 0.5);
            const targetY = box.y + box.height * (0.25 + Math.random() * 0.5);
            await this._raceAbort(page.mouse.move(targetX, targetY, { steps: this._randomInt(8, 18) }));
            await this.humanPause(80, 220, true);
            await this._raceAbort(page.mouse.click(targetX, targetY));
        } else {
            await this._raceAbort(locator.click({ timeout: clickTimeoutMs }));
        }
    }

    /**
     * Hace clic sobre un radio, checkbox o botón, soportando controles Bootstrap estilizados con labels asociados.
     */
    async _clickRadioOrControl(page, selector, enabled = this.humanSimulation) {
        const locator = page.locator(selector).first();
        await locator.waitFor({ state: 'attached', timeout: this.timeoutMs });
        await locator.scrollIntoViewIfNeeded().catch(() => { });

        const meta = await locator.evaluate(el => ({
            type: (el.type || '').toLowerCase(),
            id: el.id || ''
        })).catch(() => ({ type: '', id: '' }));

        if ((meta.type === 'radio' || meta.type === 'checkbox') && meta.id) {
            const labelSelector = `label[for="${meta.id}"]`;
            const labelLoc = page.locator(labelSelector).first();
            if (await labelLoc.isVisible().catch(() => false)) {
                try {
                    await this.humanMoveAndClick(page, labelSelector, enabled, 3000);
                    if (await locator.isChecked().catch(() => true)) {
                        return;
                    }
                } catch (_) {
                    // Fallback al control directo
                }
            }
        }

        if (await locator.isVisible().catch(() => false)) {
            try {
                await this.humanMoveAndClick(page, selector, enabled, 3000);
                return;
            } catch (_) {
                // Fallback si algún elemento overlay intercepta el click
            }
        }

        if (meta.id) {
            const labelSelector = `label[for="${meta.id}"]`;
            const labelLoc = page.locator(labelSelector).first();
            if (await labelLoc.isVisible().catch(() => false)) {
                await this.humanMoveAndClick(page, labelSelector, enabled, 3000);
                return;
            }
        }

        await locator.click({ force: true });
    }

    /**
     * Escribe texto en un campo simulando cadencia humana, errores ocasionales y corrección con Backspace.
     * En campos numéricos/códigos desactiva typos por defecto y siempre verifica el valor final del input.
     * Con `forceKeyboard: true` usa eventos reales de teclado incluso cuando `enabled` es `false`
     * (necesario en campos de ARBA cuyos handlers escuchan keydown/keypress/keyup y Tab).
     */
    async humanType(page, selector, value, enabled = this.humanSimulation, options = {}) {
        this._checkCancelled();
        const text = String(value ?? '');
        const isNumericText = /^\d+([.,]\d+)?$/.test(text.trim());
        const allowTypos = typeof options.allowTypos === 'boolean' ? options.allowTypos : !isNumericText;
        const verify = options.verify !== false;
        const blurAfter = Boolean(options.blurAfter);
        const forceKeyboard = Boolean(options.forceKeyboard);
        const pressTabAfter = Boolean(options.pressTabAfter);

        const locator = page.locator(selector).first();
        await this._raceAbort(locator.waitFor({ state: 'visible', timeout: this.timeoutMs }));
        await locator.scrollIntoViewIfNeeded().catch(() => { });

        if (!enabled && !forceKeyboard) {
            await this._raceAbort(locator.fill(text));
        } else if (!enabled && forceKeyboard) {
            await this._raceAbort(locator.fill(''));
            await this._raceAbort(locator.click());
            await locator.focus().catch(() => { });
            await this._raceAbort(page.keyboard.type(text, { delay: 15 }));
        } else {
            await this.humanMoveAndClick(page, selector, true);
            await locator.focus().catch(() => { });
            await page.keyboard.press('Control+A').catch(() => { });
            await page.keyboard.press('Backspace').catch(() => { });
            await this.humanPause(120, 280, true);

            for (let i = 0; i < text.length; i++) {
                this._checkCancelled();
                const ch = text[i];

                if (allowTypos && text.length > 2 && /[a-zA-Z0-9]/.test(ch) && Math.random() < this.typoProbability) {
                    const wrongChar = this._getNearbyTypoChar(ch);
                    await this._raceAbort(page.keyboard.type(wrongChar, { delay: this._randomInt(this.minDelayMs, this.maxDelayMs) }));
                    await this._sleep(this._randomInt(150, 340));
                    await this._raceAbort(page.keyboard.press('Backspace'));
                    await this._sleep(this._randomInt(90, 190));
                }

                await this._raceAbort(page.keyboard.type(ch, { delay: this._randomInt(this.minDelayMs, this.maxDelayMs) }));
            }

            await this.humanPause(150, this.actionPauseMs, true);
        }

        if (verify) {
            const actualVal = await locator.inputValue().catch(() => null);
            if (actualVal !== null && actualVal.trim() !== text.trim()) {
                if (forceKeyboard) {
                    await this._raceAbort(locator.fill(''));
                    await this._raceAbort(locator.click());
                    await locator.focus().catch(() => { });
                    await this._raceAbort(page.keyboard.type(text, { delay: 15 }));
                } else {
                    await this._raceAbort(locator.fill(text));
                    await locator.evaluate((el) => {
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        el.dispatchEvent(new Event('change', { bubbles: true }));
                    }).catch(() => { });
                }
            }
        }

        if (pressTabAfter) {
            await this._raceAbort(page.keyboard.press('Tab').catch(() => { }));
        }

        if (blurAfter) {
            await locator.evaluate((el) => {
                el.dispatchEvent(new Event('change', { bubbles: true }));
                el.dispatchEvent(new Event('blur', { bubbles: true }));
                if (typeof el.blur === 'function') el.blur();
            }).catch(() => { });
        }
    }

    /**
     * Completa campos de fecha en ARBA: foco + 2 dígitos día + 2 dígitos mes + ArrowRight + 4 dígitos año (AAAA).
     * Acepta un objeto { dd, mm, yyyy }, un string 'YYYY-MM-DD' o un Date.
     */
    async humanTypeDate(page, selector, dateInput = new Date(), enabled = this.humanSimulation, keyboardPage = page) {
        let dd;
        let mm;
        let yyyy;

        if (dateInput && typeof dateInput === 'object' && !(dateInput instanceof Date) && dateInput.dd && dateInput.mm && dateInput.yyyy) {
            dd = String(dateInput.dd).padStart(2, '0');
            mm = String(dateInput.mm).padStart(2, '0');
            yyyy = String(dateInput.yyyy);
        } else if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput.trim())) {
            const [y, m, d] = dateInput.trim().split('-');
            dd = d;
            mm = m;
            yyyy = y;
        } else {
            ({ dd, mm, yyyy } = this._getDateTimeParts(dateInput));
        }

        const locator = page.locator(selector).first();
        await locator.waitFor({ state: 'visible', timeout: this.timeoutMs });
        await locator.scrollIntoViewIfNeeded().catch(() => { });

        const inputType = await locator.evaluate(el => (el.type || '').toLowerCase()).catch(() => '');
        const box = await locator.boundingBox().catch(() => null);

        if (inputType === 'date') {
            if (enabled && box) {
                await page.mouse.move(box.x + Math.min(20, box.width * 0.2), box.y + box.height * 0.5, {
                    steps: this._randomInt(6, 12)
                });
                await this.humanPause(100, 220, true);
            }

            const isoDate = `${yyyy}-${mm}-${dd}`;
            await locator.fill(isoDate);

            const finalVal = await locator.inputValue().catch(() => '');
            if (finalVal !== isoDate) {
                if (box) {
                    await page.mouse.click(box.x + 8, box.y + box.height * 0.5);
                } else {
                    await locator.click();
                }
                await keyboardPage.keyboard.press('Home').catch(() => { });
                const keyDelay = enabled ? this._randomInt(this.minDelayMs, this.maxDelayMs) : 20;
                await keyboardPage.keyboard.type(`${dd}${mm}`, { delay: keyDelay });
                await keyboardPage.keyboard.press('ArrowRight');
                await keyboardPage.keyboard.type(yyyy, { delay: keyDelay });
            }

            if (enabled) {
                await this.humanPause(150, this.actionPauseMs, true);
            }

            return { dd, mm, yyyy };
        }

        if (box) {
            const targetX = box.x + Math.min(10, box.width * 0.1);
            const targetY = box.y + box.height * 0.5;
            if (enabled) {
                await page.mouse.move(targetX, targetY, { steps: this._randomInt(8, 18) });
                await this.humanPause(80, 220, true);
            }
            await page.mouse.click(targetX, targetY);
        } else {
            await locator.click();
        }
        await keyboardPage.keyboard.press('Home').catch(() => { });
        if (enabled) await this.humanPause(100, 220, true);

        const keyDelay = enabled ? this._randomInt(this.minDelayMs, this.maxDelayMs) : 20;
        await keyboardPage.keyboard.type(`${dd}${mm}`, { delay: keyDelay });
        if (enabled) await this.humanPause(80, 180, true);
        await keyboardPage.keyboard.press('ArrowRight');
        if (enabled) await this.humanPause(80, 180, true);
        await keyboardPage.keyboard.type(yyyy, { delay: keyDelay });

        if (enabled) {
            await this.humanPause(150, this.actionPauseMs, true);
        }

        return { dd, mm, yyyy };
    }

    /**
     * Resuelve el control <select> de Provincia del Emisor y espera la recarga de #SEL2emisorLocalidades.
     */
    async _selectProvinciaEmisor(page, targetValue, expectedLocalidadVal, enabled) {
        const provLocator = page.locator(this.selectors.emisorProvincia).first();
        await provLocator.waitFor({ state: 'attached', timeout: this.timeoutMs });

        const tagName = await provLocator.evaluate(el => el.tagName.toUpperCase()).catch(() => '');
        let selectLocator = provLocator;

        // Si el selector configurado apunta al contenedor/radio en lugar del <select>, localizamos el <select> de provincias
        if (tagName !== 'SELECT') {
            const locId = this.selectors.emisorLocalidades.replace(/^#/, '');
            const candidateHandle = await page.evaluateHandle((excludeId) => {
                const selects = Array.from(document.querySelectorAll('#collapseOne select'));
                return selects.find(s =>
                    s.id !== excludeId &&
                    s.querySelector('option[value="C"]') &&
                    s.querySelector('option[value="B"]')
                ) || null;
            }, locId);

            const foundEl = candidateHandle.asElement();
            if (!foundEl) {
                throw new Error(`El selector ${this.selectors.emisorProvincia} no es un <select> y no se halló un <select> de provincias en #collapseOne.`);
            }
            const realId = await foundEl.evaluate(el => el.id || el.name || '(sin id)');
            console.log(`[ArbaPlaywright] Selector ${this.selectors.emisorProvincia} es <${tagName}>; usando <select> de provincias detectado: #${realId}`);
            selectLocator = foundEl;
        }

        const locSelect = page.locator(this.selectors.emisorLocalidades).first();
        let lastErr = null;

        for (let intento = 1; intento <= this.localidadAjaxRetries; intento++) {
            const prevSnapshot = await locSelect.evaluate(
                el => Array.from(el.options).map(o => `${o.value}:${o.text}`).join('|')
            ).catch(() => '');

            await selectLocator.scrollIntoViewIfNeeded().catch(() => { });
            if (enabled) {
                await this.humanPause(180, 420, true);
            }

            await selectLocator.selectOption(String(targetValue));
            await selectLocator.evaluate(el => {
                if (window.jQuery) window.jQuery(el).trigger('change');
            }).catch(() => { });

            const waitPerTry = intento < this.localidadAjaxRetries ? Math.min(25000, this.timeoutMs) : this.timeoutMs;
            try {
                await this._raceAbort(page.waitForFunction(
                    ({ sel, prev, expectedVal }) => {
                        const el = document.querySelector(sel);
                        if (!el) return false;
                        if (expectedVal) {
                            return Array.from(el.options).some(o => o.value === expectedVal);
                        }
                        const current = Array.from(el.options).map(o => `${o.value}:${o.text}`).join('|');
                        return current !== prev && el.options.length > 0;
                    },
                    {
                        sel: this.selectors.emisorLocalidades,
                        prev: prevSnapshot,
                        expectedVal: expectedLocalidadVal || null
                    },
                    { timeout: waitPerTry }
                ));
                lastErr = null;
                break;
            } catch (err) {
                if (err.code === 'JOB_CANCELLED') throw err;
                lastErr = err;
                if (intento < this.localidadAjaxRetries) {
                    console.warn(`[ArbaPlaywright] Localidades del emisor (${targetValue}) demoró intento ${intento}/${this.localidadAjaxRetries}; reintentando trigger change...`);
                    await this._sleep(400);
                }
            }
        }

        if (lastErr) throw lastErr;

        await this.humanPause(250, 550, enabled);
    }

    /**
     * En Modo Supervisor mantiene abierta la pestaña para inspección visual hasta que expire el tiempo,
     * el usuario la cierre o se cancele el lote. Si supervisorKeepOpen=true, retorna de inmediato para que el navegador quede abierto manualmente.
     */
    async _waitForSupervisorHold(page, isCancelled = null) {
        if (!this.supervisorMode || !page || page.isClosed()) return;
        if (this.supervisorKeepOpen) {
            console.log('[ArbaPlaywright] Modo Supervisor Keep-Open activo: el navegador permanecerá abierto hasta que el usuario lo cierre manualmente.');
            return;
        }
        console.log(`[ArbaPlaywright] Modo Supervisor activo: navegador abierto ${this.supervisorHoldOpenMs / 1000}s para inspección...`);
        await Promise.race([
            this._sleep(this.supervisorHoldOpenMs, isCancelled),
            new Promise(resolve => page.once('close', resolve))
        ]);
    }

    /**
     * Carga dinámicamente @sparticuz/chromium-min (ESM-only) evitando que esbuild lo compile a require().
     */
    async _loadChromiumMin() {
        const resolvedPath = require.resolve('@sparticuz/chromium-min');
        const { pathToFileURL } = require('url');
        const nativeImport = new Function('specifier', 'return import(specifier);');
        const mod = await nativeImport(pathToFileURL(resolvedPath).href);
        const chromiumMin = mod?.default || mod;
        if (typeof chromiumMin?.executablePath !== 'function') {
            throw new Error('No se encontró executablePath() en @sparticuz/chromium-min para entorno serverless.');
        }
        return chromiumMin;
    }

    /**
     * Inicia una instancia de Chromium en entorno serverless (@sparticuz/chromium-min) o local
     * (Modo Supervisor visible o Headless con canal Chrome), manteniendo parámetros regionales coherentes.
     */
    async _launchBrowser() {
        if (this.isServerless) {
            const chromiumMin = await this._loadChromiumMin();
            const executablePath = await chromiumMin.executablePath(this.chromiumPackUrl);
            const args = Array.from(new Set([
                ...(Array.isArray(chromiumMin.args) ? chromiumMin.args : []),
                '--disable-blink-features=AutomationControlled',
                `--lang=${this.locale}`
            ]));

            return chromium.launch({
                executablePath,
                headless: true,
                args
            });
        }

        const launchArgs = [
            '--disable-blink-features=AutomationControlled',
            '--no-sandbox',
            '--disable-dev-shm-usage',
            `--lang=${this.locale}`
        ];
        if (this.headless) {
            launchArgs.push('--disable-gpu');
        }
        if (this.supervisorMode) {
            launchArgs.push('--start-maximized');
        }

        if (this.channel) {
            try {
                return await chromium.launch({
                    headless: this.headless,
                    channel: this.channel,
                    args: launchArgs
                });
            } catch (err) {
                console.warn(`[Playwright] No se pudo iniciar canal "${this.channel}", intentando Chromium integrado:`, err.message);
            }
        }

        return chromium.launch({
            headless: this.headless,
            args: launchArgs
        });
    }

    /**
     * Construye opciones de contexto consistentes (User-Agent real sin HeadlessChrome, idioma es-AR,
     * zona horaria y cabeceras HTTP estándar) tanto para Modo Supervisor como para Headless.
     */
    _buildBrowserContextOptions(browser) {
        const rawVersion = typeof browser?.version === 'function' ? browser.version() : '';
        const majorMatch = String(rawVersion || '').match(/^(\d+)/);
        const chromeMajor = majorMatch ? majorMatch[1] : '131';
        const userAgent = this.userAgentOverride ||
            `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor}.0.0.0 Safari/537.36`;

        return {
            viewport: this.supervisorMode ? null : { width: this.viewportWidth, height: this.viewportHeight },
            ...(this.supervisorMode ? {} : { deviceScaleFactor: 1 }),
            colorScheme: 'light',
            locale: this.locale,
            timezoneId: this.timeZone,
            userAgent,
            extraHTTPHeaders: {
                'Accept-Language': this.acceptLanguage
            },
            ignoreHTTPSErrors: true
        };
    }

    /**
     * Registra listeners sobre diálogos nativos JS (alert/confirm/prompt) y errores de página para
     * evitar bloqueos silenciosos y dejar constancia en el log en memoria.
     */
    _attachPageListeners(page, onLog = null) {
        if (!page) return;
        page.__arbaOnLog = onLog;
        if (!Array.isArray(page.__arbaDialogs)) {
            page.__arbaDialogs = [];
        }
        if (page.__arbaListenersAttached) return;
        page.__arbaListenersAttached = true;

        page.on('dialog', async (dialog) => {
            const msg = String(dialog.message() || '').trim();
            const type = dialog.type();
            page.__arbaDialogs.push({ type, message: msg, at: new Date().toISOString() });
            this._emitLog(page.__arbaOnLog, 'warn', `[ARBA_DIALOG] (${type}): "${msg}"`);
            await dialog.accept().catch(() => { });
        });

        page.on('pageerror', (err) => {
            this._emitLog(page.__arbaOnLog, 'warn', `[ARBA_PAGEERROR] ${err?.message || err}`);
        });
    }

    /**
     * Espera sincronizada tras una transición entre pantallas Struts de ARBA para garantizar que
     * tanto el HTML como los scripts del pie de página terminaron de cargar antes de interactuar.
     */
    async _esperarPantallaLista(page, { requiredSelector, urlIncludes = null, readyFn = null, timeoutMs = this.timeoutMs } = {}) {
        this._checkCancelled();
        const effTimeout = timeoutMs || this.timeoutMs;
        await this._raceAbort(page.waitForLoadState('domcontentloaded', { timeout: effTimeout }).catch(() => { }));
        await this._raceAbort(page.waitForLoadState('load', { timeout: Math.min(15000, effTimeout) }).catch(() => { }));

        if (urlIncludes) {
            await this._raceAbort(page.waitForFunction(
                (frag) => window.location.href.includes(frag),
                urlIncludes,
                { timeout: effTimeout }
            ));
        }

        if (requiredSelector) {
            await this._raceAbort(page.locator(requiredSelector).first().waitFor({ state: 'visible', timeout: effTimeout }));
        }

        if (typeof readyFn === 'function') {
            await this._raceAbort(page.waitForFunction(readyFn, null, { timeout: effTimeout }));
        } else {
            await this._raceAbort(page.waitForFunction(() => document.readyState !== 'loading', null, { timeout: Math.min(10000, effTimeout) }).catch(() => { }));
        }
    }

    /**
     * Normaliza texto para comparaciones tolerantes a tildes, mayúsculas y signos de puntuación.
     */
    _normalizeMatchText(str) {
        return String(str || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toUpperCase()
            .replace(/[^A-Z0-9\s]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    /**
     * Selecciona la provincia del destinatario (auto-descubriendo el <select> si el selector no coincide exactamente)
     * y aguarda a que se recargue #SEL2destinatarioLocalidades.
     */
    async _selectProvinciaDestinatario(page, destinatario, enabled) {
        const locSel = this.selectors.destinatarioLocalidades;
        const locId = locSel.replace(/^#/, '');

        // Detectar el <select> real de provincia en el formulario de destinatario
        let provSelectHandle = await page.evaluateHandle(({ configuredSel, excludeLocId }) => {
            const isProvSelect = (el) => {
                if (!el || el.tagName !== 'SELECT' || el.id === excludeLocId || el.id === 'SEL2emisorLocalidades') return false;
                const texts = Array.from(el.options).map(o => `${o.value}|${(o.textContent || '').toUpperCase()}`).join(';');
                return /BUENOS AIRES|CORDOBA|CHACO|CAPITAL FEDERAL/.test(texts) ||
                    (Boolean(el.querySelector('option[value="B"]')) && Boolean(el.querySelector('option[value="X"]')));
            };
            const configured = document.querySelector(configuredSel);
            if (isProvSelect(configured)) return configured;
            return Array.from(document.querySelectorAll('select')).find(isProvSelect) || null;
        }, { configuredSel: this.selectors.destinatarioProvincia, excludeLocId: locId });

        const provEl = provSelectHandle.asElement();
        if (!provEl) {
            throw new Error('No se encontró el <select> de Provincia del Destinatario en PrepareOperacion.do.');
        }

        const provMeta = await provEl.evaluate(el => ({
            id: el.id || '',
            name: el.name || '',
            currentValue: el.value || '',
            options: Array.from(el.options).map(o => ({
                value: o.value,
                text: (o.textContent || '').trim()
            }))
        }));

        const targetCode = String(destinatario.provinciaArbaCode || '').trim().toUpperCase();
        const targetName = this._normalizeMatchText(destinatario.provinciaNombre || '');

        let matchedOpt = provMeta.options.find(o => String(o.value).trim().toUpperCase() === targetCode);
        if (!matchedOpt && targetName) {
            matchedOpt = provMeta.options.find(o => {
                const optText = this._normalizeMatchText(o.text);
                return optText === targetName || (optText && (optText.includes(targetName) || targetName.includes(optText)));
            });
        }

        if (!matchedOpt) {
            throw new Error(`No se halló la provincia "${targetCode || targetName}" en el selector de provincia destino (${provMeta.id || provMeta.name}).`);
        }

        console.log(`[ArbaPlaywright] Provincia destinatario (${provMeta.id || provMeta.name || 'select'}): seleccionando ${matchedOpt.value} (${matchedOpt.text})`);

        const locSelect = page.locator(locSel).first();
        await locSelect.waitFor({ state: 'attached', timeout: this.timeoutMs });

        await provEl.scrollIntoViewIfNeeded().catch(() => { });
        if (enabled) await this.humanPause(150, 380, true);

        let lastErr = null;
        for (let intento = 1; intento <= this.localidadAjaxRetries; intento++) {
            const currentLocCount = await locSelect.evaluate(el => el.options.length).catch(() => 0);
            const prevSnapshot = await locSelect.evaluate(
                el => Array.from(el.options).map(o => `${o.value}:${o.text}`).join('|')
            ).catch(() => '');

            // Si ya estaba preseleccionada y la lista de localidades está vacía, alternamos brevemente para disparar AJAX
            if ((provMeta.currentValue === matchedOpt.value || intento > 1) && currentLocCount <= 1) {
                const altOpt = provMeta.options.find(o => o.value && o.value !== matchedOpt.value);
                if (altOpt) {
                    await provEl.selectOption(altOpt.value);
                    await provEl.evaluate(el => {
                        if (window.jQuery) window.jQuery(el).trigger('change');
                    }).catch(() => { });
                    await this.humanPause(250, 450, true);
                }
            }

            await provEl.selectOption(matchedOpt.value);
            await provEl.evaluate(el => {
                if (window.jQuery) window.jQuery(el).trigger('change');
            }).catch(() => { });

            const waitPerTry = intento < this.localidadAjaxRetries ? Math.min(25000, this.timeoutMs) : this.timeoutMs;
            try {
                await this._raceAbort(page.waitForFunction(
                    ({ sel, prev }) => {
                        const el = document.querySelector(sel);
                        if (!el) return false;
                        const current = Array.from(el.options).map(o => `${o.value}:${o.text}`).join('|');
                        return (el.options.length > 1 && current !== prev) ||
                            Array.from(el.options).some(o => o.value && String(o.value).trim() !== '' && o.value !== '0');
                    },
                    { sel: locSel, prev: prevSnapshot },
                    { timeout: waitPerTry }
                ));
                lastErr = null;
                break;
            } catch (err) {
                if (err.code === 'JOB_CANCELLED') throw err;
                lastErr = err;
                if (intento < this.localidadAjaxRetries) {
                    console.warn(`[ArbaPlaywright] Localidades destinatario (${matchedOpt.value}) demoró intento ${intento}/${this.localidadAjaxRetries}; reintentando AJAX...`);
                    await this._sleep(400);
                }
            }
        }

        if (lastErr) throw lastErr;

        await this.humanPause(250, 550, enabled);
    }

    /**
     * Selecciona en #SEL2destinatarioLocalidades la localidad que mejor coincide con el domicilio de entrega.
     */
    async _selectLocalidadDestinatario(page, destinatario, enabled) {
        const locSel = this.selectors.destinatarioLocalidades;
        const locLocator = page.locator(locSel).first();
        await locLocator.waitFor({ state: 'attached', timeout: this.timeoutMs });

        const options = await locLocator.evaluate(el =>
            Array.from(el.options).map(o => ({
                value: String(o.value || ''),
                text: String(o.textContent || '').trim(),
                postal: String(o.getAttribute('postal') || '').trim(),
                descloca: String(o.getAttribute('descloca') || '').trim()
            }))
        );

        const targetLocNorm = this._normalizeMatchText(destinatario.localidadNombre || '');
        const targetLocClean = targetLocNorm
            .replace(/\b(CAPITAL|CIUDAD DE|CIUDAD)\b/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        const targetTokens = targetLocClean.split(' ').filter(t => t.length >= 2);
        const targetCP = String(destinatario.codigoPostal || '').replace(/\D/g, '').trim();

        let best = null;
        let bestScore = -1;

        for (const opt of options) {
            if (!opt.value || opt.value === '0') continue;

            const descNorm = this._normalizeMatchText(opt.descloca || opt.text);
            const textNorm = this._normalizeMatchText(opt.text);
            const optCP = String(opt.postal || '').replace(/\D/g, '').trim() ||
                (opt.text.match(/\b(\d{4})\b/)?.[1] || '');

            const cpMatch = Boolean(targetCP && optCP && targetCP === optCP);
            const exactName = Boolean(targetLocNorm && (descNorm === targetLocNorm || (targetLocClean && descNorm === targetLocClean)));
            const partialName = Boolean(
                targetLocClean &&
                (descNorm.includes(targetLocClean) || targetLocClean.includes(descNorm) || textNorm.includes(targetLocClean))
            );

            let tokenMatches = 0;
            if (targetTokens.length > 0) {
                for (const tk of targetTokens) {
                    if (descNorm.includes(tk) || textNorm.includes(tk)) tokenMatches++;
                }
            }
            const tokenRatio = targetTokens.length > 0 ? tokenMatches / targetTokens.length : 0;

            let score = 0;
            if (cpMatch && (exactName || partialName)) score = 100;
            else if (exactName) score = 92;
            else if (cpMatch && tokenRatio > 0) score = 85 + Math.round(tokenRatio * 5);
            else if (cpMatch) score = 75;
            else if (partialName) score = 68;
            else if (tokenRatio >= 0.5) score = 40 + Math.round(tokenRatio * 20);

            if (score > bestScore) {
                bestScore = score;
                best = opt;
            }
        }

        if (!best || bestScore <= 0) {
            throw new Error(
                `No se encontró coincidencia en ${locSel} para localidad "${destinatario.localidadNombre || '-'}" (CP: "${destinatario.codigoPostal || '-'}", Prov: "${destinatario.provinciaNombre || destinatario.provinciaArbaCode}").`
            );
        }

        console.log(`[ArbaPlaywright] Localidad destinatario seleccionada: value="${best.value}" ("${best.text}") [score=${bestScore}]`);
        await locLocator.selectOption(best.value);
        await locLocator.evaluate(el => {
            if (window.jQuery) window.jQuery(el).trigger('change');
        }).catch(() => { });
        await this.humanPause(180, 420, enabled);
        return best;
    }

    /**
     * Selecciona la unidad de medida (por defecto value="3") en la fila idx de la tabla de productos,
     * detectando automáticamente el <select> de esa fila si difiere el atributo name configurado.
     */
    async _selectUnidadMedidaItem(page, idx, targetValue, enabled) {
        const valueStr = String(targetValue || this.itemUnidadMedidaDefault || '3').trim();
        const exactSel = `select[name="${this.selectors.itemUnidadMedidaPrefix}[${idx}]"]`;
        const codigoSel = `[name="${this.selectors.itemCodigoUnicoPrefix}[${idx}]"]`;

        const foundHandle = await page.evaluateHandle(({ exactSelector, codigoSelector, rowIdx, val }) => {
            const exact = document.querySelector(exactSelector);
            if (exact && exact.tagName === 'SELECT') return exact;

            const bySuffix = Array.from(document.querySelectorAll(`select[name$="[${rowIdx}]"]`))
                .find(s => Array.from(s.options).some(o => String(o.value).trim() === val));
            if (bySuffix) return bySuffix;

            const codigoEl = document.querySelector(codigoSelector);
            const row = codigoEl ? (codigoEl.closest('tr') || codigoEl.closest('div.row') || codigoEl.parentElement?.parentElement) : null;
            if (row) {
                const rowSelect = Array.from(row.querySelectorAll('select'))
                    .find(s => Array.from(s.options).some(o => String(o.value).trim() === val)) || row.querySelector('select');
                if (rowSelect) return rowSelect;
            }
            return null;
        }, { exactSelector: exactSel, codigoSelector: codigoSel, rowIdx: idx, val: valueStr });

        const selectEl = foundHandle.asElement();
        if (!selectEl) {
            throw new Error(`No se halló el selector de unidad de medida para el ítem índice ${idx}.`);
        }

        const realName = await selectEl.evaluate(el => el.name || el.id || '(sin name)').catch(() => '');
        if (realName && realName !== `${this.selectors.itemUnidadMedidaPrefix}[${idx}]`) {
            console.log(`[ArbaPlaywright] Selector unidad de medida fila [${idx}] detectado: name="${realName}"`);
        }

        await selectEl.scrollIntoViewIfNeeded().catch(() => { });
        if (enabled) await this.humanPause(80, 200, true);
        await selectEl.selectOption(valueStr);
        await selectEl.evaluate(el => {
            if (window.jQuery) window.jQuery(el).trigger('change');
        }).catch(() => { });
        if (enabled) await this.humanPause(100, 250, true);
    }

    /**
     * Imprime un resumen acotado del DOM activo si falla algún paso para agilizar diagnósticos de selectores ARBA.
     */
    async _logDomDiagnostics(page, errorMsg, onLog = null) {
        try {
            if (!page || page.isClosed()) return;
            const descPrefix = this.selectors.itemDescProductoPrefix || 'descProducto';
            const info = await page.evaluate((dp) => {
                const isVis = (el) => {
                    const st = window.getComputedStyle(el);
                    return st.display !== 'none' && st.visibility !== 'hidden' && el.offsetParent !== null;
                };
                const inputs = Array.from(document.querySelectorAll('input, select, button, textarea'))
                    .filter(el => isVis(el) || el.tagName === 'SELECT')
                    .slice(0, 60)
                    .map(el => ({
                        tag: el.tagName,
                        type: el.type || '',
                        id: el.id || '',
                        name: el.name || '',
                        vis: isVis(el),
                        val: el.tagName === 'SELECT' ? `${el.value} (${el.options.length} opts)` : (el.value || '').slice(0, 30),
                        text: (el.textContent || '').trim().slice(0, 35)
                    }));
                const visibleErrors = Array.from(
                    document.querySelectorAll('.alert, .alert-danger, .invalid-feedback, .text-danger, .error, .errors, [id^="MensajeDatosProducto"], [id^="MensajeCodigoInexistente"]')
                )
                    .filter(el => isVis(el) || /^Mensaje/.test(el.id || ''))
                    .map(el => (el.textContent || '').trim())
                    .filter(Boolean)
                    .slice(0, 15);
                const descProductos = Array.from(document.querySelectorAll(`[id^="${dp}"]`))
                    .filter(el => isVis(el) || (el.textContent || '').trim())
                    .slice(0, 30)
                    .map(el => ({ id: el.id, text: (el.textContent || '').trim().slice(0, 80) }));
                const cantProdEl = document.querySelector('#cantProductos');
                const cantProductos = cantProdEl ? cantProdEl.value : null;
                return { url: window.location.href, cantProductos, visibleErrors, descProductos, inputs };
            }, descPrefix);
            this._emitLog(onLog, 'error', `[DOM_DIAG] Error: ${errorMsg} | URL: ${info.url}${info.cantProductos !== null ? ` | cantProductos=${info.cantProductos}` : ''}`);
            if (info.visibleErrors?.length) {
                this._emitLog(onLog, 'error', `[DOM_DIAG] Errores visibles ARBA: ${JSON.stringify(info.visibleErrors)}`);
            }
            if (info.descProductos?.length) {
                this._emitLog(onLog, 'error', `[DOM_DIAG] Descripciones producto (#${descPrefix}*): ${JSON.stringify(info.descProductos)}`);
            }
            this._emitLog(onLog, 'error', `[DOM_DIAG] Controles visibles/selects: ${JSON.stringify(info.inputs)}`);
        } catch (_) {
            // Ignorar error de diagnóstico
        }
    }

    /**
     * Espera a que CodigoTrasladoMercaderiasPrepareProducto.do termine de descargar el nomenclador
     * (#tablaListaProductos) y ejecutar su $(document).ready() (#cantProductos >= 1 y handlers listos),
     * evitando que el primer clic en botonAgregar ocurra antes de inicializar la tabla de productos.
     */
    async _esperarCargaInicialPrepareProducto(page, onLog = null) {
        this._checkCancelled();
        await this._raceAbort(page.waitForLoadState('domcontentloaded', { timeout: this.timeoutMs }).catch(() => { }));
        await this._raceAbort(page.waitForLoadState('load', { timeout: Math.min(15000, this.timeoutMs) }).catch(() => { }));

        const firstCodeSel = `[name="${this.selectors.itemCodigoUnicoPrefix}[0]"]`;
        await this._raceAbort(page.waitForFunction(
            ({ sel0 }) => {
                if (typeof window.agregarProducto !== 'function') return false;
                if (typeof window.validarProductosCargados !== 'function') return false;
                const cantEl = document.querySelector('#cantProductos');
                const cantVal = parseInt(cantEl?.value || '0', 10);
                if (!Number.isFinite(cantVal) || cantVal < 1) return false;
                if (document.querySelectorAll('#tablaListaProductos tr.nivelSel').length === 0) return false;
                const firstInput = document.querySelector(sel0);
                return Boolean(firstInput && firstInput.offsetParent !== null);
            },
            { sel0: firstCodeSel },
            { timeout: this.timeoutMs }
        ));

        const initMeta = await page.evaluate(() => ({
            cantProductos: document.querySelector('#cantProductos')?.value || '',
            nomencladorRows: document.querySelectorAll('#tablaListaProductos tr.nivelSel').length
        })).catch(() => ({ cantProductos: '?', nomencladorRows: '?' }));

        this._emitLog(
            onLog,
            'info',
            `PrepareProducto.do inicializada (cantProductos=${initMeta.cantProductos}, nomenclador=${initMeta.nomencladorRows} filas).`
        );
    }

    /**
     * Lee los mensajes específicos de validación por fila y estado de #cantProductos en PrepareProducto.do.
     */
    async _leerMensajesValidacionProducto(page, idx) {
        return page.evaluate((rowIdx) => {
            const filaMensajes = [];
            const msgDatos = (document.querySelector(`#MensajeDatosProducto${rowIdx}`)?.textContent || '').trim();
            const msgCod = (document.querySelector(`#MensajeCodigoInexistente${rowIdx}`)?.textContent || '').trim();
            if (msgDatos) filaMensajes.push(msgDatos);
            if (msgCod) filaMensajes.push(msgCod);

            const trMsgAll = Array.from(document.querySelectorAll('[id^="TRMensaje"], [id^="MensajeDatosProducto"], [id^="MensajeCodigoInexistente"]'))
                .map(el => (el.textContent || '').trim())
                .filter(Boolean);
            for (const m of trMsgAll) {
                if (!filaMensajes.includes(m)) filaMensajes.push(m);
            }

            const alertasGenerales = Array.from(document.querySelectorAll('.alert, .alert-danger, .text-danger, .error, .errors'))
                .filter(e => e.offsetParent !== null)
                .map(e => (e.textContent || '').trim())
                .filter(Boolean);

            const cantProductos = document.querySelector('#cantProductos')?.value ?? '';
            const nextTr = document.querySelector(`#TRDatos${rowIdx + 1}`);
            const nextRowDisplay = nextTr ? window.getComputedStyle(nextTr).display : 'missing';

            return { filaMensajes, alertasGenerales, cantProductos, nextRowDisplay };
        }, idx).catch(() => ({ filaMensajes: [], alertasGenerales: [], cantProductos: '', nextRowDisplay: 'unknown' }));
    }

    /**
     * Espera a que ARBA imprima la descripción del producto en #<descPrefix><idx> o informe código inexistente.
     */
    async _esperarDescripcionProducto(page, idx, timeoutMs = this.productoDescTimeoutMs) {
        const descSel = `#${this.selectors.itemDescProductoPrefix}${idx}`;
        const errSel = `#MensajeCodigoInexistente${idx}`;
        try {
            await this._raceAbort(page.waitForFunction(
                ({ dSel, eSel }) => {
                    const descEl = document.querySelector(dSel);
                    const descText = (descEl?.textContent || '').trim();
                    if (descText && !/^[.\-_\s]+$/.test(descText)) return true;

                    const errEl = document.querySelector(eSel);
                    const errText = (errEl?.textContent || '').trim();
                    if (errText) return true;

                    return false;
                },
                { dSel: descSel, eSel: errSel },
                { timeout: timeoutMs }
            ));
        } catch (err) {
            if (err.code === 'JOB_CANCELLED') throw err;
            return { ok: false, desc: '', errorMsg: `Tiempo agotado (${timeoutMs}ms) esperando ${descSel}.` };
        }

        const state = await page.evaluate(({ dSel, eSel }) => ({
            desc: (document.querySelector(dSel)?.textContent || '').trim(),
            errMsg: (document.querySelector(eSel)?.textContent || '').trim()
        }), { dSel: descSel, eSel: errSel }).catch(() => ({ desc: '', errMsg: '' }));

        if (state.errMsg) {
            return { ok: false, desc: state.desc, errorMsg: state.errMsg };
        }
        if (state.desc && !/^[.\-_\s]+$/.test(state.desc)) {
            return { ok: true, desc: state.desc, errorMsg: '' };
        }
        return { ok: false, desc: '', errorMsg: `${descSel} vacío tras respuesta de ARBA.` };
    }

    /**
     * Recupera una fila trabada en PrepareProducto.do: detecta dinámicamente si #<eliminarPrefix><idx> está visible,
     * elimina la fila y la reabre con botonAgregar si quedó oculta, o limpia el código in-place si permanece visible.
     */
    async _recuperarFilaProducto(page, idx, { isCancelled = null, onLog = null } = {}) {
        const eliminarSel = `#${this.selectors.itemEliminarPrefix}${idx}`;
        const selCodigo = `[name="${this.selectors.itemCodigoUnicoPrefix}[${idx}]"]`;

        const eliminarVisible = await page.evaluate((eSel) => {
            const el = document.querySelector(eSel);
            if (!el) return false;
            const st = window.getComputedStyle(el);
            return st.display !== 'none' && st.visibility !== 'hidden' && el.offsetParent !== null;
        }, eliminarSel).catch(() => false);

        if (eliminarVisible) {
            this._emitLog(onLog, 'warn', `Eliminando fila [${idx}] trabada con ${eliminarSel}...`);
            await this._raceAbort(page.locator(eliminarSel).first().click({ timeout: 5000 }).catch(() => { }));
            await this._sleep(400, isCancelled);

            const codigoVisibleTrasEliminar = await page.evaluate((cSel) => {
                const el = document.querySelector(cSel);
                if (!el) return false;
                const st = window.getComputedStyle(el);
                return st.display !== 'none' && st.visibility !== 'hidden' && el.offsetParent !== null;
            }, selCodigo).catch(() => false);

            if (!codigoVisibleTrasEliminar) {
                this._emitLog(onLog, 'info', `Fila [${idx}] quedó oculta tras ${eliminarSel}; reabriendo con botonAgregar...`);
                await this.humanMoveAndClick(page, this.selectors.botonAgregarItem, false);
                await this._raceAbort(page.locator(selCodigo).first().waitFor({ state: 'visible', timeout: Math.min(10000, this.timeoutMs) }));
                return;
            }
        } else {
            this._emitLog(onLog, 'warn', `${eliminarSel} no visible en fila [${idx}]; limpiando campo de código para reintentar...`);
        }

        const codLoc = page.locator(selCodigo).first();
        await this._raceAbort(codLoc.waitFor({ state: 'visible', timeout: Math.min(10000, this.timeoutMs) }));
        await this._raceAbort(codLoc.fill(''));
        await codLoc.evaluate((el) => {
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.dispatchEvent(new Event('blur', { bubbles: true }));
        }).catch(() => { });
        await this._sleep(250, isCancelled);
    }

    /**
     * Carga un ítem individual en PrepareProducto.do esperando confirmación de #<descPrefix><idx>,
     * con verificación estricta de campos numéricos y recuperación automática ante micro-cortes de ARBA.
     */
    async _cargarItemProductoEnGrilla(activePage, { idx, item, useHumanSim, isCancelled = null, onLog = null }) {
        const selCodigo = `[name="${this.selectors.itemCodigoUnicoPrefix}[${idx}]"]`;
        const selUnidad = `select[name="${this.selectors.itemUnidadMedidaPrefix}[${idx}]"]`;
        const selCantidad = `[name="${this.selectors.itemCantidadPrefix}[${idx}]"]`;
        const selDetalle = `[name="${this.selectors.itemDetallePrefix}[${idx}]"]`;
        const selUnidadPropia = `[name="${this.selectors.itemUnidadPropiaPrefix}[${idx}]"]`;
        const selCantidadPropia = `[name="${this.selectors.itemCantidadPropiaPrefix}[${idx}]"]`;
        const descSel = `#${this.selectors.itemDescProductoPrefix}${idx}`;

        const codigoArba = String(item.codigoArba || '').trim();
        const cantTexto = String(item.cantidadTexto || item.cantidad || '0').trim();
        const detalleTexto = String(item.descripcion || '').trim();
        const unidadPropiaTexto = this.itemUnidadMedidaPropiaDefault || String(item.unidadDescripcion || 'Unidades').trim();
        const unidadArba = String(item.unidadMedida || this.itemUnidadMedidaDefault || '3').trim();

        let lastReason = '';
        for (let intento = 1; intento <= this.productoDescRetries; intento++) {
            this._checkCancelled(isCancelled);

            // 1. Ingresar código ARBA con eventos reales de teclado + Tab para disparar búsqueda de #descProducto
            await this.humanType(activePage, selCodigo, codigoArba, useHumanSim, {
                allowTypos: false,
                forceKeyboard: true,
                verify: true,
                pressTabAfter: true,
                blurAfter: true
            });

            // 2. Esperar que el backend de ARBA resuelva y pinte #<descPrefix><idx>
            const descRes = await this._esperarDescripcionProducto(activePage, idx, this.productoDescTimeoutMs);
            if (!descRes.ok) {
                lastReason = descRes.errorMsg || `No apareció ${descSel}.`;
                if (intento < this.productoDescRetries) {
                    this._emitLog(
                        onLog,
                        'warn',
                        `Ítem [${idx}] (${codigoArba}) intento ${intento}/${this.productoDescRetries} sin descripción en ${descSel}: ${lastReason} Esperando ${this.productoRetryDelayMs}ms para reintentar...`
                    );
                    await this._sleep(this.productoRetryDelayMs, isCancelled);
                    await this._recuperarFilaProducto(activePage, idx, { isCancelled, onLog });
                    continue;
                }
                throw new Error(
                    `ARBA no devolvió la descripción (${descSel}) para el ítem [${idx}] (${item.codigoPropio || codigoArba}) tras ${this.productoDescRetries} intentos: ${lastReason}`
                );
            }

            // 3. Una vez validada la descripción, completar el resto de la fila con verificación estricta
            await this._selectUnidadMedidaItem(activePage, idx, unidadArba, useHumanSim);
            await this.humanType(activePage, selCantidad, cantTexto, useHumanSim, { allowTypos: false, verify: true });
            await this.humanType(activePage, selDetalle, detalleTexto, useHumanSim, { verify: true });
            await this.humanType(activePage, selUnidadPropia, unidadPropiaTexto, useHumanSim, { verify: true });
            await this.humanType(activePage, selCantidadPropia, cantTexto, useHumanSim, { allowTypos: false, verify: true });

            // 4. Verificación final de integridad antes de presionar Agregar/Confirmar
            const snap = await activePage.evaluate(({ cSel, uSel, qSel, qpSel, dSel }) => ({
                codigo: (document.querySelector(cSel)?.value || '').trim(),
                unidad: (document.querySelector(uSel)?.value || '').trim(),
                cant: (document.querySelector(qSel)?.value || '').trim(),
                cantPropia: (document.querySelector(qpSel)?.value || '').trim(),
                desc: (document.querySelector(dSel)?.textContent || '').trim()
            }), { cSel: selCodigo, uSel: selUnidad, qSel: selCantidad, qpSel: selCantidadPropia, dSel: descSel }).catch(() => null);

            if (snap) {
                if (snap.unidad !== unidadArba) {
                    await this._selectUnidadMedidaItem(activePage, idx, unidadArba, false);
                }
                if (snap.cant !== cantTexto) {
                    await this._raceAbort(activePage.locator(selCantidad).first().fill(cantTexto));
                }
                if (snap.cantPropia !== cantTexto) {
                    await this._raceAbort(activePage.locator(selCantidadPropia).first().fill(cantTexto));
                }
                if (snap.codigo !== codigoArba || !snap.desc) {
                    lastReason = `Integridad perdida en fila [${idx}] (codigo="${snap.codigo}", desc="${snap.desc}").`;
                    if (intento < this.productoDescRetries) {
                        this._emitLog(onLog, 'warn', `${lastReason} Recuperando y reintentando (${intento}/${this.productoDescRetries})...`);
                        await this._sleep(this.productoRetryDelayMs, isCancelled);
                        await this._recuperarFilaProducto(activePage, idx, { isCancelled, onLog });
                        continue;
                    }
                    throw new Error(lastReason);
                }
            }

            if (intento > 1) {
                this._emitLog(onLog, 'info', `Ítem [${idx}] (${codigoArba}) recuperado correctamente en intento ${intento}/${this.productoDescRetries} ("${descRes.desc.slice(0, 50)}").`);
            }
            return { desc: descRes.desc, intentos: intento };
        }

        throw new Error(`No se pudo cargar el ítem [${idx}] (${codigoArba}): ${lastReason}`);
    }

    /**
     * Completa un input auxiliar de CUIT (#auxDestinatarioCuit / #auxTransportistaCuit) tipeando dígito a dígito
     * sin errores aleatorios para disparar los handlers `onkeyup` de ARBA que formatean y pueblan los campos ocultos.
     */
    async _typeCuitControl(page, selector, cuitRaw, hiddenPrefixName, enabled) {
        const cuitDigits = String(cuitRaw || '').replace(/\D/g, '').trim();
        if (!cuitDigits) return null;

        const locator = page.locator(selector).first();
        await locator.waitFor({ state: 'visible', timeout: this.timeoutMs });
        await locator.scrollIntoViewIfNeeded().catch(() => { });

        await this.humanMoveAndClick(page, selector, enabled);
        await page.keyboard.press('Control+A').catch(() => { });
        await page.keyboard.press('Backspace').catch(() => { });
        if (enabled) await this.humanPause(80, 180, true);

        const keyDelay = enabled ? this._randomInt(this.minDelayMs, this.maxDelayMs) : 20;
        await page.keyboard.type(cuitDigits, { delay: keyDelay });
        await page.keyboard.press('Tab').catch(() => { });
        await this.humanPause(enabled ? 180 : 80, enabled ? 350 : 150, true);

        if (hiddenPrefixName) {
            let state = await page.evaluate(({ sel, prefix }) => {
                const visEl = document.querySelector(sel);
                const enteroEl = document.querySelector(`input[name="${prefix}Entero"]`);
                const prefEl = document.querySelector(`input[name="${prefix}Prefijo"]`);
                const numEl = document.querySelector(`input[name="${prefix}Numero"]`);
                const digEl = document.querySelector(`input[name="${prefix}Digito"]`);
                return {
                    visVal: visEl ? visEl.value : '',
                    enteroVal: enteroEl ? enteroEl.value : null,
                    prefijoVal: prefEl ? prefEl.value : null,
                    numeroVal: numEl ? numEl.value : null,
                    digitoVal: digEl ? digEl.value : null
                };
            }, { sel: selector, prefix: hiddenPrefixName });

            if (state.enteroVal !== null && !state.enteroVal) {
                await page.evaluate(({ sel }) => {
                    const el = document.querySelector(sel);
                    if (el) {
                        el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
                        el.dispatchEvent(new Event('change', { bubbles: true }));
                        el.dispatchEvent(new Event('blur', { bubbles: true }));
                    }
                    if (typeof window.cambioCuitDestinatario === 'function') window.cambioCuitDestinatario();
                }, { sel: selector }).catch(() => { });

                state = await page.evaluate(({ sel, prefix }) => {
                    const visEl = document.querySelector(sel);
                    const enteroEl = document.querySelector(`input[name="${prefix}Entero"]`);
                    const prefEl = document.querySelector(`input[name="${prefix}Prefijo"]`);
                    const numEl = document.querySelector(`input[name="${prefix}Numero"]`);
                    const digEl = document.querySelector(`input[name="${prefix}Digito"]`);
                    return {
                        visVal: visEl ? visEl.value : '',
                        enteroVal: enteroEl ? enteroEl.value : null,
                        prefijoVal: prefEl ? prefEl.value : null,
                        numeroVal: numEl ? numEl.value : null,
                        digitoVal: digEl ? digEl.value : null
                    };
                }, { sel: selector, prefix: hiddenPrefixName });
            }

            console.log(`[ArbaPlaywright] CUIT ${selector} -> visible="${state.visVal}", entero="${state.enteroVal || ''}"`);
            return state;
        }

        return null;
    }

    /**
     * Completa Destinatario y la iteración de Productos en CodigoTrasladoMercaderiasPrepareOperacion.do (pasos 1 a 16).
     */
    async _ejecutarCargaDestinatarioYProductos(activePage, { destinatario, productos }, onProgress, useHumanSim, isCancelled = null, onLog = null) {
        try {
            let items = Array.isArray(productos) ? productos : [];
            const originalCount = items.length;
            if (this.supervisorMode && this.supervisorMaxItems > 0 && items.length > this.supervisorMaxItems) {
                items = items.slice(0, this.supervisorMaxItems);
                this._emitLog(onLog, 'info', `Modo Supervisor: limitando carga a ${items.length} ítems (ARBA_SUPERVISOR_MAX_ITEMS=${this.supervisorMaxItems}).`);
            }

            let groupedApplied = false;
            let etapasAgrupamiento = [];
            if (this.shouldAgruparProductos(items.length)) {
                const resAgrup = this._agruparProductosEscalonadoPorFamilia(items, onLog, {
                    agruparSiempre: this.agruparProductosSiempre
                });
                items = resAgrup.items;
                groupedApplied = resAgrup.applied;
                etapasAgrupamiento = resAgrup.etapasAplicadas;
            }

            if (items.length > this.maxProductosTabla) {
                const distRestante = items.reduce((acc, it) => {
                    const fam = String(it?.familiaCodigo || '').trim().toUpperCase() || '(SIN_FAMILIA)';
                    acc[fam] = (acc[fam] || 0) + 1;
                    return acc;
                }, {});
                throw new Error(
                    `El remito conserva ${items.length} filas de productos tras agotar las ${this.reglasAgrupamientoFamilias.length} etapas de agrupamiento por familia, superando el máximo de ${this.maxProductosTabla} filas admitido por ARBA. Distribución restante: ${JSON.stringify(distRestante)}.`
                );
            }

            // Paso 1: Click en botón de continuación hacia PrepareOperacion.do
            this._checkCancelled(isCancelled);
            onProgress?.('Destinatario 1/8: Avanzando a pantalla de Destinatario y Productos...', 76);
            await this.humanMoveAndClick(activePage, this.selectors.continuarOperacion, useHumanSim);
            await this._esperarPantallaLista(activePage, {
                requiredSelector: this.selectors.destinatarioCuit,
                urlIncludes: 'PrepareOperacion',
                readyFn: () => document.readyState === 'complete' && Boolean(window.jQuery)
            });
            await this.humanPause(250, 550, useHumanSim, isCancelled);

            // Paso 2: Ingresar CUIT del destinatario disparando eventos de máscara/ocultos (onkeyup)
            this._checkCancelled(isCancelled);
            const cuitDest = String(destinatario?.cuit || '').replace(/\D/g, '').trim();
            onProgress?.(`Destinatario 2/8: Ingresando CUIT destino (${cuitDest || '-'})...`, 78);
            if (cuitDest) {
                const cuitState = await this._typeCuitControl(activePage, this.selectors.destinatarioCuit, cuitDest, 'destinatarioCuit', useHumanSim);
                if (cuitState && cuitState.enteroVal !== null && !String(cuitState.enteroVal).replace(/\D/g, '')) {
                    throw new Error(`ARBA no pobló destinatarioCuitEntero luego de ingresar el CUIT ${cuitDest}.`);
                }
            }

            // Paso 3: Click en #destinatarioTenedorSI
            this._checkCancelled(isCancelled);
            onProgress?.('Destinatario 3/8: Marcando Destinatario Tenedor SI...', 79);
            await this._clickRadioOrControl(activePage, this.selectors.destinatarioTenedorSi, useHumanSim);
            await this.humanPause(200, 450, useHumanSim, isCancelled);

            // Paso 4: Provincia de entrega y espera de recarga de #SEL2destinatarioLocalidades
            this._checkCancelled(isCancelled);
            onProgress?.(`Destinatario 4/8: Seleccionando provincia destino (${destinatario?.provinciaNombre || destinatario?.provinciaArbaCode || '-'})...`, 81);
            await this._selectProvinciaDestinatario(activePage, destinatario || {}, useHumanSim);

            // Paso 5: Localidad de entrega en #SEL2destinatarioLocalidades
            this._checkCancelled(isCancelled);
            onProgress?.(`Destinatario 5/8: Seleccionando localidad destino (${destinatario?.localidadNombre || '-'})...`, 83);
            await this._selectLocalidadDestinatario(activePage, destinatario || {}, useHumanSim);

            // Pasos 6-7: Calle y Número del domicilio de entrega
            this._checkCancelled(isCancelled);
            onProgress?.(`Destinatario 6-7/8: Ingresando domicilio de entrega (${destinatario?.calle || '-'} ${destinatario?.numero || '0'})...`, 85);
            await this.humanType(activePage, this.selectors.destinatarioCalle, destinatario?.calle || '', useHumanSim);
            await this.humanType(activePage, this.selectors.destinatarioNumero, destinatario?.numero || '0', useHumanSim);

            if (items.length === 0) {
                console.warn('[ArbaPlaywright] El remito no contiene ítems de productos para cargar en ARBA.');
                return { total: 0, cargados: 0, confirmados: false };
            }

            // Paso 8: Click en [name="agregarProd"] y esperar inicialización completa de PrepareProducto.do
            this._checkCancelled(isCancelled);
            onProgress?.('Productos 8/16: Abriendo carga de ítems de productos (agregarProd)...', 87);
            await this.humanMoveAndClick(activePage, this.selectors.agregarProd, useHumanSim);

            await this._esperarCargaInicialPrepareProducto(activePage, onLog);
            await this.humanPause(200, 450, useHumanSim, isCancelled);

            // Pasos 9-16: Bucle de carga para cada ítem de producto del remito
            let cargados = 0;
            for (let idx = 0; idx < items.length; idx++) {
                this._checkCancelled(isCancelled);
                const item = items[idx];
                const pct = Math.min(95, 87 + Math.round(((idx + 1) / items.length) * 8));
                onProgress?.(
                    `Productos (${idx + 1}/${items.length}): Cargando ${item.codigoPropio || ''} [ARBA ${item.codigoArba || '-'}]...`,
                    pct
                );

                await this._cargarItemProductoEnGrilla(activePage, {
                    idx,
                    item,
                    useHumanSim,
                    isCancelled,
                    onLog
                });

                cargados++;

                if (idx < items.length - 1) {
                    const nextCodeSel = `[name="${this.selectors.itemCodigoUnicoPrefix}[${idx + 1}]"]`;
                    let habilitada = false;
                    let ultimoErrorWait = null;

                    for (let intento = 1; intento <= this.productoAgregarRetries; intento++) {
                        await this.humanMoveAndClick(activePage, this.selectors.botonAgregarItem, useHumanSim);
                        const waitSliceMs = intento < this.productoAgregarRetries ? 4000 : Math.min(12000, this.timeoutMs);

                        try {
                            await this._raceAbort(activePage.locator(nextCodeSel).first().waitFor({ state: 'visible', timeout: waitSliceMs }));
                            habilitada = true;
                            break;
                        } catch (waitNextErr) {
                            if (waitNextErr.code === 'JOB_CANCELLED') throw waitNextErr;
                            ultimoErrorWait = waitNextErr;
                            const diag = await this._leerMensajesValidacionProducto(activePage, idx);

                            if (diag.filaMensajes.length > 0) {
                                throw new Error(
                                    `ARBA rechazó el ítem [${idx}] (${item.codigoPropio || item.codigoArba}) al presionar Agregar: ${diag.filaMensajes.join(' | ')}`
                                );
                            }

                            if (intento < this.productoAgregarRetries) {
                                this._emitLog(
                                    onLog,
                                    'warn',
                                    `Fila [${idx + 1}] aún oculta tras intento ${intento}/${this.productoAgregarRetries} (cantProductos=${diag.cantProductos}, nextRow=${diag.nextRowDisplay}); reintentando clic en botonAgregar...`
                                );
                                await this._sleep(350, isCancelled);
                            } else {
                                const extras = [...diag.filaMensajes, ...diag.alertasGenerales];
                                const extraMsg = extras.length ? ` Mensajes ARBA: ${extras.join(' | ')}` : '';
                                throw new Error(
                                    `No se habilitó la fila [${idx + 1}] (${nextCodeSel}) tras presionar Agregar (cantProductos=${diag.cantProductos}, nextRow=${diag.nextRowDisplay}).${extraMsg} (${ultimoErrorWait.message})`
                                );
                            }
                        }
                    }

                    if (!habilitada && ultimoErrorWait) {
                        throw ultimoErrorWait;
                    }
                    await this.humanPause(120, 300, useHumanSim, isCancelled);
                } else {
                    this._checkCancelled(isCancelled);
                    onProgress?.(`Productos (${items.length}/${items.length}): Confirmando ítems cargados...`, 95);
                    await this.humanMoveAndClick(activePage, this.selectors.confirmarProductos, useHumanSim);
                    await activePage.waitForFunction(
                        ({ docSel }) => {
                            const docEl = document.querySelector(docSel);
                            if (docEl && docEl.offsetParent !== null && document.readyState !== 'loading') {
                                return true;
                            }
                            if (/PrepareProducto/i.test(window.location.href)) {
                                const msg = Array.from(
                                    document.querySelectorAll('[id^="MensajeDatosProducto"], [id^="MensajeCodigoInexistente"]')
                                ).find(el => (el.textContent || '').trim().length > 0);
                                if (msg) return true;
                            }
                            return false;
                        },
                        { docSel: this.selectors.agregarDoc },
                        { timeout: this.timeoutMs }
                    );
                    const valErr = await this._leerMensajesValidacionProducto(activePage, items.length - 1);
                    if (/PrepareProducto/i.test(activePage.url()) && (valErr.filaMensajes.length > 0 || valErr.alertasGenerales.length > 0)) {
                        const motivos = [...valErr.filaMensajes, ...valErr.alertasGenerales].join(' | ');
                        throw new Error(`ARBA rechazó la confirmación de productos: ${motivos}`);
                    }
                    await this._esperarPantallaLista(activePage, {
                        requiredSelector: this.selectors.agregarDoc
                    });
                    await this.humanPause(300, 650, useHumanSim, isCancelled);
                }
            }

            return {
                total: items.length,
                originalTotal: originalCount,
                groupedApplied,
                etapasAgrupamiento,
                cargados,
                confirmados: true
            };
        } catch (err) {
            if (err.code === 'JOB_CANCELLED' && confirmInFlight) {
                err.uncertain = true;
                err.requiresVerification = true;
                this._emitLog(onLog, 'warn', 'Cancelación ejecutada durante confirmación final ARBA: el resultado del remito es incierto y requiere verificación en ARBA.');
            } else if (err.code !== 'JOB_CANCELLED') {
                await this._logDomDiagnostics(activePage, err.message, onLog);
            }
            throw err;
        }
    }

    /**
     * Etapas futuras (próxima iteración): prepara e inspecciona los ítems del remito con código ARBA resuelto,
     * unidad de medida y cantidad limpia para iterar en la grilla de productos de ARBA.
     */
    async _prepararIteracionItemsProductos(activePage, productos = [], onProgress, useHumanSim, isCancelled = null) {
        this._checkCancelled(isCancelled);
        const lista = Array.isArray(productos) ? productos : [];
        const resueltos = [];
        const faltantes = [];

        for (const item of lista) {
            this._checkCancelled(isCancelled);
            const codigoArba = String(item.codigoArba || '').trim();
            if (codigoArba) {
                resueltos.push({
                    index: item.index || resueltos.length + 1,
                    codigoPropio: item.codigoPropio,
                    codigoArba,
                    fuente: item.codigoArbaFuente || 'USR_ViewApiCOTMasivo',
                    unidadMedida: item.unidadMedida,
                    cantidad: item.cantidadTexto || item.cantidad,
                    descripcion: item.descripcion
                });
            } else {
                faltantes.push(item.codigoPropio || `ítem #${item.index || '?'}`);
            }
        }

        console.log(
            `[ArbaPlaywright] Ítems preparados para iteración en ARBA: ${resueltos.length}/${lista.length} con código ARBA` +
            (faltantes.length ? ` (sin código ARBA: ${faltantes.join(', ')})` : '')
        );
        if (resueltos.length > 0) {
            console.log('[ArbaPlaywright] Muestra de primeros 3 ítems:', JSON.stringify(resueltos.slice(0, 3)));
        }

        onProgress?.(
            `Pasos 1-27 OK. Ítems listos para siguiente etapa: ${resueltos.length}/${lista.length} con código ARBA.`,
            75
        );

        return {
            total: lista.length,
            resueltos,
            faltantes,
            humanSimulationUsed: useHumanSim,
            pageReady: Boolean(activePage && !activePage.isClosed())
        };
    }

    /**
     * Extrae punto de venta (4 dígitos) y número (8 dígitos) del comprobante del remito.
     */
    _parseComprobanteRemito(remito = {}, cabecera = {}) {
        const fuentes = [
            remito.comprobante,
            cabecera.CODIGO_UNICO,
            cabecera.CODIGO_DOC,
            remito.docNroInt
        ].filter(Boolean);

        for (const src of fuentes) {
            const txt = String(src).trim();
            const hyphenMatch = txt.match(/(\d{1,4})\s*-\s*(\d{1,8})$/);
            if (hyphenMatch) {
                return {
                    prefijo: hyphenMatch[1].padStart(4, '0'),
                    numero: hyphenMatch[2].padStart(8, '0')
                };
            }
            const compactMatch = txt.match(/(\d{12})$/);
            if (compactMatch) {
                return {
                    prefijo: compactMatch[1].substring(0, 4),
                    numero: compactMatch[1].substring(4, 12)
                };
            }
        }

        const digits = String(remito.comprobante || cabecera.CODIGO_DOC || remito.id || '0').replace(/\D/g, '');
        return {
            prefijo: '0005',
            numero: digits.slice(-8).padStart(8, '0')
        };
    }

    /**
     * Resuelve { dd, mm, yyyy } de emisión del remito desde cabecera.FECHA_EMISION o remito.fecha.
     */
    _resolveFechaComprobante(remito = {}, cabecera = {}) {
        const emision = String(cabecera.FECHA_EMISION || '').replace(/\D/g, '').trim();
        if (/^\d{8}$/.test(emision)) {
            return {
                yyyy: emision.substring(0, 4),
                mm: emision.substring(4, 6),
                dd: emision.substring(6, 8)
            };
        }

        const fechaRemito = String(remito.fecha || '').trim();
        const isoMatch = fechaRemito.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (isoMatch) {
            return { yyyy: isoMatch[1], mm: isoMatch[2], dd: isoMatch[3] };
        }
        const latamMatch = fechaRemito.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})/);
        if (latamMatch) {
            return {
                dd: latamMatch[1].padStart(2, '0'),
                mm: latamMatch[2].padStart(2, '0'),
                yyyy: latamMatch[3]
            };
        }

        const { dd, mm, yyyy } = this._getDateTimeParts(new Date());
        return { dd, mm, yyyy };
    }

    /**
     * Resuelve el importe total/neto del comprobante con punto decimal y exactamente 2 decimales (ej: "2132173.78").
     */
    _resolveImporteComprobante(remito = {}, cabecera = {}) {
        if (remito.importeTotal !== null && remito.importeTotal !== undefined && remito.importeTotal !== '') {
            const num = Number(remito.importeTotal);
            if (Number.isFinite(num) && num > 0) {
                return num.toFixed(2);
            }
        }

        const rawCab = String(cabecera.IMPORTE ?? '').trim();
        if (/^\d{5,}$/.test(rawCab)) {
            return (Number(rawCab) / 100).toFixed(2);
        }

        const parsed = parseFloat(rawCab.replace(',', '.'));
        if (Number.isFinite(parsed) && parsed > 0) {
            return parsed.toFixed(2);
        }

        return '0.00';
    }

    /**
     * Extrae el número de COT generado y posibles errores visibles tras la confirmación final (Paso 10),
     * excluyendo CUITs y números propios del remito para evitar falsos positivos.
     */
    async _extractNumeroCotFromPage(page, { excludeNumbers = [] } = {}) {
        const cleanExcludes = Array.from(new Set(
            excludeNumbers
                .map(v => String(v || '').replace(/\D/g, '').trim())
                .filter(v => v.length >= 4)
        ));

        return page.evaluate((excluded) => {
            const excludedSet = new Set(excluded);
            const isValidCotCandidate = (rawDigits, minLen = 6, maxLen = 18) => {
                if (!rawDigits) return false;
                const d = String(rawDigits).replace(/\D/g, '');
                if (d.length < minLen || d.length > maxLen) return false;
                if (excludedSet.has(d) || excludedSet.has(d.replace(/^0+/, ''))) return false;
                // Evitar años o fechas ddmmyyyy / yyyymmdd exactas de 8 dígitos tipo 2026xxxx o dd122026
                if (d.length === 8 && (/^(19|20)\d{6}$/.test(d) || /^\d{4}(19|20)\d{2}$/.test(d))) return false;
                return true;
            };

            const visibleErrors = Array.from(
                document.querySelectorAll('.alert-danger, .invalid-feedback, .text-danger, .error, .errors')
            )
                .filter(el => el.offsetParent !== null)
                .map(el => (el.textContent || '').trim())
                .filter(Boolean);

            const bodyText = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();

            // 1. Patrones flexibles sobre el texto completo
            const patterns = [
                /C[ÓO]DIGO\s+DE\s+OPERACI[ÓO]N\s+DE\s+TRASLADO[\s\S]{0,100}?(\d{6,18})/gi,
                /C[ÓO]DIGO\s+(?:ÚNICO\s+)?(?:DE\s+)?(?:TRASLADO|COT)[\s\S]{0,100}?(\d{6,18})/gi,
                /N[ÚU]MERO\s+(?:DE\s+)?(?:COMPROBANTE\s+)?COT[\s\S]{0,80}?(\d{6,18})/gi,
                /N[°ºRO.]*\s*(?:DE\s+)?COT[\s\S]{0,60}?(\d{6,18})/gi,
                /\bCOT\b[\s\S]{0,60}?(?:ES|N[°º]?|GENERADO|OBTENIDO|:)\s*[:#-]?\s*(\d{6,18})/gi
            ];

            let nroCOT = null;
            for (const re of patterns) {
                for (const m of bodyText.matchAll(re)) {
                    if (m && m[1] && isValidCotCandidate(m[1], 6, 18)) {
                        nroCOT = m[1];
                        break;
                    }
                }
                if (nroCOT) break;
            }

            // 2. Inputs (incluyendo hidden/readonly) cuyo name/id refiera a COT / codigoTraslado / comprobante
            const capturedInputs = Array.from(document.querySelectorAll('input, textarea'))
                .map(el => ({
                    name: el.name || '',
                    id: el.id || '',
                    type: el.type || '',
                    val: String(el.value || '').trim()
                }))
                .filter(i => i.val && i.val.length <= 60);

            if (!nroCOT) {
                for (const inp of capturedInputs) {
                    const key = `${inp.name} ${inp.id}`;
                    if (/cot|codigoTraslado|nroCodigo|numeroCodigo|comprobante/i.test(key) &&
                        !/cuit|prefijo|localidad|postal|token/i.test(key)) {
                        const digits = inp.val.replace(/\D/g, '');
                        if (isValidCotCandidate(digits, 6, 18)) {
                            nroCOT = digits;
                            break;
                        }
                    }
                }
            }

            // 3. Pares label-valor en tablas o divs (td, th, label, b, strong, span)
            if (!nroCOT) {
                const labelEls = Array.from(document.querySelectorAll('td, th, label, b, strong, span, div'))
                    .filter(el => el.offsetParent !== null && el.children.length <= 2)
                    .filter(el => /c[óo]digo\s*(?:de\s*)?(?:operaci[óo]n|traslado|cot)|n[°º]?\s*cot/i.test(el.textContent || ''));

                for (const el of labelEls) {
                    const candidates = [];
                    if (el.nextElementSibling) candidates.push(el.nextElementSibling.textContent || '');
                    const tr = el.closest('tr');
                    if (tr) {
                        Array.from(tr.querySelectorAll('td, th')).forEach(cell => candidates.push(cell.textContent || ''));
                    }
                    const row = el.closest('.row, .form-group');
                    if (row) candidates.push(row.textContent || '');

                    for (const txt of candidates) {
                        const matches = txt.match(/\b(\d{6,18})\b/g) || [];
                        const hit = matches.find(d => isValidCotCandidate(d, 6, 18));
                        if (hit) {
                            nroCOT = hit;
                            break;
                        }
                    }
                    if (nroCOT) break;
                }
            }

            // 4. Fallback si URL contiene SaveCod y no hay errores visibles: buscar número de 8..18 dígitos destacado
            if (!nroCOT && /SaveCod/i.test(window.location.href) && visibleErrors.length === 0) {
                const blocks = Array.from(document.querySelectorAll('.alert-success, h1, h2, h3, h4, strong, b, td'))
                    .filter(el => el.offsetParent !== null);
                for (const b of blocks) {
                    const matches = (b.textContent || '').match(/\b(\d{8,18})\b/g) || [];
                    const hit = matches.find(d => isValidCotCandidate(d, 8, 18));
                    if (hit) {
                        nroCOT = hit;
                        break;
                    }
                }
            }

            return {
                nroCOT,
                visibleErrors,
                url: window.location.href,
                snippet: bodyText.slice(0, 2500),
                inputs: capturedInputs.slice(0, 35)
            };
        }, cleanExcludes);
    }

    /**
     * Ejecuta la carga de Documentación Respaldatoria (Pasos 1-7), aceptación de operación (Pasos 8-9)
     * y confirmación final opcional (Paso 10 según ARBA_FINAL_CONFIRM_ENABLED).
     */
    async _ejecutarCargaDocumentacionYConfirmacion(activePage, { remito, cabecera, destinatario = null, transporte = null }, onProgress, useHumanSim, isCancelled = null, onLog = null, { abortSignal = null, onConfirmStateChange = null } = {}) {
        let confirmInFlight = false;
        try {
            // Paso 1: Click en botón Agregar Documentación -> CodigoTrasladoMercaderiasPrepareDocumentacion.do
            this._checkCancelled(isCancelled);
            onProgress?.('Documentación 1/10: Abriendo carga de documentación respaldatoria...', 96);
            await this.humanMoveAndClick(activePage, this.selectors.agregarDoc, useHumanSim);
            await this._esperarPantallaLista(activePage, {
                requiredSelector: this.selectors.docTipoComprobante,
                urlIncludes: 'PrepareDocumentacion'
            });
            await this.humanPause(200, 450, useHumanSim, isCancelled);

            // Paso 2: Tipo comprobante -> "REMITO R"
            this._checkCancelled(isCancelled);
            onProgress?.(`Documentación 2/10: Seleccionando tipo "${this.docTipoComprobante}"...`, 96);
            const tipoLoc = activePage.locator(this.selectors.docTipoComprobante).first();
            const tipoOptions = await tipoLoc.evaluate(el =>
                Array.from(el.options).map(o => ({ value: String(o.value || ''), text: String(o.textContent || '').trim() }))
            );
            const targetTipoNorm = this._normalizeMatchText(this.docTipoComprobante);
            const matchedTipo =
                tipoOptions.find(o => this._normalizeMatchText(o.text) === targetTipoNorm) ||
                tipoOptions.find(o => this._normalizeMatchText(o.text).includes(targetTipoNorm)) ||
                tipoOptions.find(o => String(o.value).trim().toUpperCase() === targetTipoNorm);
            if (!matchedTipo) {
                throw new Error(`No se halló la opción "${this.docTipoComprobante}" en ${this.selectors.docTipoComprobante}.`);
            }
            await tipoLoc.selectOption(matchedTipo.value);
            await tipoLoc.evaluate(el => {
                if (window.jQuery) window.jQuery(el).trigger('change');
            }).catch(() => { });
            await this.humanPause(120, 300, useHumanSim, isCancelled);

            // Pasos 3-4: Punto de venta y número de remito
            this._checkCancelled(isCancelled);
            const { prefijo, numero } = this._parseComprobanteRemito(remito, cabecera);
            onProgress?.(`Documentación 3-4/10: Ingresando comprobante ${prefijo}-${numero}...`, 97);
            await this.humanType(activePage, this.selectors.docPrefijo, prefijo, useHumanSim);
            await this.humanType(activePage, this.selectors.docNumero, numero, useHumanSim);

            // Paso 5: Fecha del remito
            this._checkCancelled(isCancelled);
            const fechaDoc = this._resolveFechaComprobante(remito, cabecera);
            onProgress?.(`Documentación 5/10: Ingresando fecha de remito (${fechaDoc.dd}/${fechaDoc.mm}/${fechaDoc.yyyy})...`, 97);
            await this.humanTypeDate(activePage, this.selectors.docFecha, fechaDoc, useHumanSim);

            // Paso 6: Importe total
            this._checkCancelled(isCancelled);
            const importeStr = this._resolveImporteComprobante(remito, cabecera);
            onProgress?.(`Documentación 6/10: Ingresando importe (${importeStr})...`, 98);
            await this.humanType(activePage, this.selectors.docImporte, importeStr, useHumanSim);

            // Paso 7: Click en [name="aceptar"] -> CodigoTrasladoMercaderiasAgregarDocumentacion.do
            this._checkCancelled(isCancelled);
            onProgress?.('Documentación 7/10: Confirmando documentación respaldatoria...', 98);
            await this.humanMoveAndClick(activePage, this.selectors.docAceptar, useHumanSim);
            await this._esperarPantallaLista(activePage, {
                requiredSelector: this.selectors.aceptarOperacion
            });
            await this.humanPause(200, 450, useHumanSim, isCancelled);

            // Paso 8: Click en Aceptar operación -> CodigoTrasladoMercaderiasAgregarOperacion.do
            this._checkCancelled(isCancelled);
            onProgress?.('Documentación 8/10: Avanzando a AgregarOperacion.do...', 99);
            await this.humanMoveAndClick(activePage, this.selectors.aceptarOperacion, useHumanSim);
            await this._esperarPantallaLista(activePage, {
                requiredSelector: this.selectors.preconfirmarCot
            });
            await this.humanPause(200, 450, useHumanSim, isCancelled);

            // Paso 9: Click en Pre-Confirmar -> CodigoTrasladoMercaderiasPreConfirmacion.do
            this._checkCancelled(isCancelled);
            onProgress?.('Documentación 9/10: Avanzando a pantalla de resumen final (PreConfirmacion.do)...', 99);
            await this.humanMoveAndClick(activePage, this.selectors.preconfirmarCot, useHumanSim);
            await this._esperarPantallaLista(activePage, {
                requiredSelector: this.selectors.confirmarCotFinal,
                urlIncludes: 'PreConfirmacion'
            });
            await this.humanPause(250, 550, useHumanSim, isCancelled);

            // Paso 10: Confirmación definitiva condicionada a ARBA_FINAL_CONFIRM_ENABLED
            if (!this.finalConfirmEnabled) {
                this._emitLog(onLog, 'info', 'PreConfirmacion.do alcanzada; ARBA_FINAL_CONFIRM_ENABLED=false, no se presiona confirmación final.');
                return {
                    success: false,
                    nroCOT: null,
                    preConfirmReached: true,
                    pendingMapping: true,
                    errores: [
                        {
                            codigo: 'ARBA_PRECONFIRMACION_LISTA',
                            descripcion: `Resumen final alcanzado en PreConfirmacion.do para ${prefijo}-${numero} ($ ${importeStr}). ARBA_FINAL_CONFIRM_ENABLED=false: no se emitió COT definitivo.`,
                            tipo: 'CONFIGURACION'
                        }
                    ]
                };
            }

            this._checkCancelled(isCancelled, abortSignal);
            onProgress?.('Confirmación 10/10: Confirmando emisión definitiva de COT en ARBA...', 99);
            const preConfirmUrl = activePage.url();
            // Único clic sobre confirmación final: esperar explícitamente transición a SaveCodigo.do o error visible (nunca reintentar para no duplicar COT)
            confirmInFlight = true;
            onConfirmStateChange?.(true);
            try {
                await this.humanMoveAndClick(activePage, this.selectors.confirmarCotFinal, useHumanSim);
                await this._raceAbort(activePage.waitForFunction(
                    ({ prevUrl }) => {
                        const urlChanged = window.location.href !== prevUrl;
                        if (urlChanged && document.readyState !== 'loading' && (document.body?.innerText || '').trim().length > 40) {
                            return true;
                        }
                        const errEl = Array.from(document.querySelectorAll('.alert-danger, .error, .errors'))
                            .find(el => el.offsetParent !== null && (el.textContent || '').trim().length > 0);
                        return Boolean(errEl);
                    },
                    { prevUrl: preConfirmUrl },
                    { timeout: this.confirmTimeoutMs }
                ).catch((e) => {
                    if (e && e.code === 'JOB_CANCELLED') throw e;
                }), isCancelled, abortSignal);
                await this._raceAbort(activePage.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => { }), isCancelled, abortSignal);
                await this._sleep(300, isCancelled, abortSignal);
                await this.humanPause(200, 500, useHumanSim, isCancelled, abortSignal);
            } finally {
                confirmInFlight = false;
                onConfirmStateChange?.(false);
            }

            const excludeNumbers = [
                this.cuitEmpresa,
                cabecera?.ORIGEN_CUIT,
                cabecera?.DESTINATARIO_CUIT,
                cabecera?.TRANSPORTISTA_CUIT,
                destinatario?.cuit,
                transporte?.cuitTransportista,
                prefijo,
                numero,
                `${prefijo}${numero}`,
                remito?.comprobante,
                remito?.docNroInt,
                remito?.id
            ];

            const resultadoFinal = await this._extractNumeroCotFromPage(activePage, { excludeNumbers });
            this._emitLog(onLog, 'info', `Página post-confirmación URL: ${resultadoFinal.url}`);
            this._emitLog(onLog, 'info', `Texto post-confirmación SaveCodigo: ${resultadoFinal.snippet}`);
            if (resultadoFinal.inputs?.length) {
                this._emitLog(onLog, 'info', `Inputs post-confirmación: ${JSON.stringify(resultadoFinal.inputs)}`);
            }

            if (resultadoFinal.nroCOT) {
                this._emitLog(onLog, 'info', `COT emitido exitosamente: ${resultadoFinal.nroCOT}`);
                return {
                    success: true,
                    nroCOT: resultadoFinal.nroCOT,
                    preConfirmReached: true,
                    errores: []
                };
            }

            const detalleErr = resultadoFinal.visibleErrors.length > 0
                ? resultadoFinal.visibleErrors.join(' | ')
                : `No se identificó el número de COT en ${resultadoFinal.url}.`;
            this._emitLog(onLog, 'warn', `No se extrajo COT: ${detalleErr}`);
            return {
                success: false,
                nroCOT: null,
                preConfirmReached: true,
                errores: [
                    {
                        codigo: 'ARBA_CONFIRMACION_SIN_COT',
                        descripcion: detalleErr,
                        tipo: 'VALIDACION'
                    }
                ]
            };
        } catch (err) {
            if (err.code === 'JOB_CANCELLED' && confirmInFlight) {
                err.uncertain = true;
                err.requiresVerification = true;
                this._emitLog(onLog, 'warn', 'Cancelación ejecutada durante confirmación final ARBA: el resultado del remito es incierto y requiere verificación en ARBA.');
            } else if (err.code !== 'JOB_CANCELLED') {
                await this._logDomDiagnostics(activePage, err.message, onLog);
            }
            throw err;
        }
    }

    /**
     * Completa el tramo operativo de un remito dentro de una sesión ARBA ya autenticada (Pasos 7 a 27 + Destinatario + Productos + Documentación).
     */
    async _ejecutarFormularioRemitoEnSesion(activePage, datos, onProgress, useHumanSim, isCancelled = null, onLog = null, { abortSignal = null, onConfirmStateChange = null } = {}) {
        const { remito, cabecera, destinatario, transporte, productos } = datos;

        // Pasos 7-8: Menú CodigoTrasladoMercaderiasMenu.do (o menú lateral tras finalizar otro remito) -> Click en "Obtener Código" (#cmenu > li:nth-child(1) > a)
        this._checkCancelled(isCancelled);
        this._attachPageListeners(activePage, onLog);
        onProgress?.('Pasos 7-8: Ingresando a "Obtener Código" y esperando carga del formulario...', 35);
        const menuLoc = activePage.locator(this.selectors.obtenerCodigo).first();
        if (!(await menuLoc.isVisible().catch(() => false))) {
            await this._raceAbort(activePage.goto('https://cot.arba.gov.ar/TransporteBienes/CodigoTrasladoMercaderiasMenu.do', {
                waitUntil: 'domcontentloaded',
                timeout: this.timeoutMs
            }).catch(() => { }), isCancelled, abortSignal);

            // Si expiró la sesión en lotes largos y ARBA redirigió al SSO, re-autenticar automáticamente
            const currentUrl = activePage.url();
            const isSsoLogin = /sso\.arba\.gov\.ar/i.test(currentUrl) ||
                await activePage.locator(this.selectors.loginCuit).first().isVisible().catch(() => false);
            if (isSsoLogin) {
                this._emitLog(onLog, 'warn', `Sesión ARBA expirada (${currentUrl}); re-autenticando automáticamente vía SSO...`);
                await this._completarLoginYMenuDesdeSSO(activePage, { onProgress, useHumanSim, isCancelled, onLog });
            }
        }
        await this._raceAbort(menuLoc.waitFor({ state: 'visible', timeout: this.timeoutMs }), isCancelled, abortSignal);
        await this.humanPause(200, 450, useHumanSim, isCancelled);
        await this.humanMoveAndClick(activePage, this.selectors.obtenerCodigo, useHumanSim);

        await this._esperarPantallaLista(activePage, {
            requiredSelector: this.selectors.sujetoGenerador
        });
        await activePage.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => { });

        // Pasos 9-10: Click en sujeto generador y esperar recarga (con verificación y reintento único si ARBA aún recargaba)
        this._checkCancelled(isCancelled);
        onProgress?.('Pasos 9-10/27: Seleccionando sujeto generador y aguardando recarga...', 49);
        await this._clickRadioOrControl(activePage, this.selectors.sujetoGenerador, useHumanSim);
        await activePage.waitForLoadState('domcontentloaded', { timeout: this.timeoutMs }).catch(() => { });
        await activePage.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => { });
        const emisorRadio = activePage.locator('#sujetoEmisor').first();
        const quedoMarcado = await emisorRadio.isChecked().catch(() => true);
        if (!quedoMarcado) {
            this._emitLog(onLog, 'warn', 'Sujeto Generador (#sujetoEmisor) no quedó marcado tras recarga inicial; reintentando selección...');
            await this._clickRadioOrControl(activePage, this.selectors.sujetoGenerador, useHumanSim);
            await activePage.waitForLoadState('domcontentloaded', { timeout: this.timeoutMs }).catch(() => { });
            await activePage.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => { });
        }
        await activePage.locator(this.selectors.emisorTenedorLabel).first().waitFor({ state: 'visible', timeout: this.timeoutMs });
        await this.humanPause(350, 750, useHumanSim, isCancelled);

        // Paso 11: Click en emisor tenedor
        this._checkCancelled(isCancelled);
        onProgress?.('Paso 11/27: Seleccionando condición de emisor/tenedor...', 54);
        await this._clickRadioOrControl(activePage, this.selectors.emisorTenedorLabel, useHumanSim);
        await this.humanPause(250, 550, useHumanSim, isCancelled);

        // Pasos 12-13: Seleccionar Provincia C (Capital Federal) y luego volver a B (Buenos Aires) para recargar #SEL2emisorLocalidades
        this._checkCancelled(isCancelled);
        onProgress?.('Pasos 12-13/27: Recargando localidades del emisor (C -> B)...', 56);
        await this._selectProvinciaEmisor(activePage, this.origenProvinciaTemp, null, useHumanSim);
        this._checkCancelled(isCancelled);
        await this._selectProvinciaEmisor(activePage, this.origenProvincia, this.origenLocalidadValue, useHumanSim);

        // Pasos 14-15: Seleccionar 6740 - CHACABUCO (8029) y esperar campos de domicilio
        this._checkCancelled(isCancelled);
        onProgress?.('Pasos 14-15/27: Seleccionando localidad de origen (Chacabuco)...', 58);
        const locSelect = activePage.locator(this.selectors.emisorLocalidades).first();
        await locSelect.selectOption(this.origenLocalidadValue);
        await locSelect.evaluate(el => {
            if (window.jQuery) window.jQuery(el).trigger('change');
        }).catch(() => { });
        await activePage.locator(this.selectors.origenCalle).first().waitFor({ state: 'visible', timeout: this.timeoutMs });
        await this.humanPause(200, 450, useHumanSim, isCancelled);

        // Pasos 16-17: Calle y Número de origen
        this._checkCancelled(isCancelled);
        onProgress?.('Pasos 16-17/27: Completando calle y altura de origen...', 60);
        await this.humanType(activePage, this.selectors.origenCalle, this.origenCalle, useHumanSim);
        await this.humanType(activePage, this.selectors.origenNumero, this.origenNumero, useHumanSim);

        // Pasos 18-19: Transporte propio vs terceros
        this._checkCancelled(isCancelled);
        const cuitTransportista = String(transporte.cuitTransportista || '').replace(/\D/g, '').trim();
        const esTransportePropio = cuitTransportista === this.cuitEmpresa;

        if (esTransportePropio) {
            onProgress?.('Paso 18/27: Marcando Transporte Propio...', 62);
            await this._clickRadioOrControl(activePage, this.selectors.transportePropio, useHumanSim);
        } else {
            onProgress?.('Pasos 18-19/27: Marcando Transporte de Terceros e ingresando CUIT...', 62);
            await this._clickRadioOrControl(activePage, this.selectors.transporteTerceros, useHumanSim);
            await activePage.locator(this.selectors.transportistaCuit).first().waitFor({ state: 'visible', timeout: this.timeoutMs });
            await this._typeCuitControl(activePage, this.selectors.transportistaCuit, cuitTransportista, 'transportistaCuit', useHumanSim);
        }

        // Pasos 20-21: Patente camión y acoplado (si existe)
        this._checkCancelled(isCancelled);
        onProgress?.('Pasos 20-21/27: Ingresando patente de camión y acoplado...', 65);
        const patenteCamion = String(transporte.patente || '').toUpperCase().trim();
        const patenteAcoplado = String(transporte.patenteAcoplado || '').toUpperCase().trim();
        await this.humanType(activePage, this.selectors.patenteCamion, patenteCamion, useHumanSim);
        if (patenteAcoplado) {
            await this.humanType(activePage, this.selectors.patenteAcoplado, patenteAcoplado, useHumanSim);
        }

        // Paso 22: Click en #radioUrbano
        this._checkCancelled(isCancelled);
        onProgress?.('Paso 22/27: Seleccionando tipo de recorrido urbano...', 67);
        await this._clickRadioOrControl(activePage, this.selectors.radioRecorrido, useHumanSim);

        // Paso 22b: Localidad y calle de Recorrido Urbano (#SEL2recorridoUrbanoLocalidad y calle)
        this._checkCancelled(isCancelled);
        onProgress?.('Paso 22b/27: Seleccionando localidad y calle de recorrido urbano...', 69);
        const recUrbLoc = activePage.locator(this.selectors.recorridoUrbanoLocalidad).first();
        await recUrbLoc.waitFor({ state: 'attached', timeout: this.timeoutMs });
        await recUrbLoc.scrollIntoViewIfNeeded().catch(() => { });
        await activePage.waitForFunction(
            ({ sel, val }) => {
                const el = document.querySelector(sel);
                return Boolean(el && Array.from(el.options).some(o => o.value === val));
            },
            { sel: this.selectors.recorridoUrbanoLocalidad, val: this.recorridoUrbanoLocalidadValue },
            { timeout: this.timeoutMs }
        );
        await recUrbLoc.selectOption(this.recorridoUrbanoLocalidadValue);
        await recUrbLoc.evaluate((el) => {
            if (window.jQuery) {
                window.jQuery(el).trigger('change');
            }
        }).catch(() => { });
        await this.humanPause(180, 420, useHumanSim, isCancelled);

        await activePage.locator(this.selectors.recorridoUrbanoCalle).first().waitFor({ state: 'visible', timeout: this.timeoutMs });
        await this.humanType(activePage, this.selectors.recorridoUrbanoCalle, this.recorridoUrbanoCalle, useHumanSim);

        // Pasos 23-25: Primero Hora/Minutos y luego Fecha (DD + MM + ArrowRight + AAAA)
        this._checkCancelled(isCancelled);
        const fechaHora = this._resolveFechaHoraTraslado(transporte);
        onProgress?.(`Pasos 23-25/27: Ingresando hora (${fechaHora.hh}:${fechaHora.min}) y fecha (${fechaHora.dd}/${fechaHora.mm}/${fechaHora.yyyy}) de traslado...`, 70);
        await this.humanType(activePage, this.selectors.horaTraslado, fechaHora.hh, useHumanSim);
        await this.humanType(activePage, this.selectors.minutoTraslado, fechaHora.min, useHumanSim);
        await this.humanTypeDate(activePage, this.selectors.fechaTraslado, { dd: fechaHora.dd, mm: fechaHora.mm, yyyy: fechaHora.yyyy }, useHumanSim);

        // Pasos 26-27: Distancia y operación identificada
        this._checkCancelled(isCancelled);
        onProgress?.('Pasos 26-27/27: Seleccionando distancia y operación identificada...', 74);
        await this._clickRadioOrControl(activePage, this.selectors.distancia, useHumanSim);
        await this._clickRadioOrControl(activePage, this.selectors.operacion, useHumanSim);

        const prepItems = await this._prepararIteracionItemsProductos(
            activePage,
            productos,
            onProgress,
            useHumanSim,
            isCancelled
        );

        const destinatarioEfectivo = destinatario || {
            cuit: String(cabecera?.DESTINATARIO_CUIT || '').replace(/\D/g, '').trim(),
            razonSocial: String(cabecera?.DESTINATARIO_RAZON_SOCIAL || '').trim(),
            provinciaArbaCode: String(cabecera?.DESTINO_DOMICILIO_PROVINCIA || '').trim(),
            provinciaNombre: '',
            localidadNombre: String(cabecera?.DESTINO_DOMICILIO_LOCALIDAD || '').trim(),
            codigoPostal: String(cabecera?.DESTINO_DOMICILIO_CODIGOP || '').trim(),
            calle: String(cabecera?.DESTINO_DOMICILIO_CALLE || '').trim(),
            numero: String(cabecera?.DESTINO_DOMICILIO_NUMERO || '0').trim()
        };

        const cargaOperacion = await this._ejecutarCargaDestinatarioYProductos(
            activePage,
            { destinatario: destinatarioEfectivo, productos },
            onProgress,
            useHumanSim,
            isCancelled,
            onLog
        );

        const docConfirm = await this._ejecutarCargaDocumentacionYConfirmacion(
            activePage,
            { remito, cabecera, destinatario: destinatarioEfectivo, transporte },
            onProgress,
            useHumanSim,
            isCancelled,
            onLog,
            { abortSignal, onConfirmStateChange }
        );

        this._checkCancelled(isCancelled);
        const supervisorMsg = docConfirm.success
            ? `COT ${docConfirm.nroCOT} generado exitosamente en ARBA.`
            : (this.supervisorMode
                ? (this.supervisorKeepOpen
                    ? `Resumen final en PreConfirmacion.do (ARBA_SUPERVISOR_KEEP_OPEN=true). Navegador abierto para inspección.`
                    : `Resumen final en PreConfirmacion.do en Modo Supervisor...`)
                : (docConfirm.errores?.[0]?.descripcion || 'Flujo ARBA completado hasta PreConfirmacion.do.'));
        onProgress?.(supervisorMsg, 99);

        await this._waitForSupervisorHold(activePage, isCancelled);

        return {
            ...docConfirm,
            itemsPreparados: prepItems,
            cargaOperacion
        };
    }

    /**
     * Construye el objeto payloadCOT normalizado reutilizado para generación de TXT de respaldo y auditoría.
     */
    _construirPayloadCOT({ cabecera, productos = [], transporte = {} }) {
        const fechaHoraResuelta = this._resolveFechaHoraTraslado(transporte);
        return {
            ...cabecera,
            cuitTransportista: String(transporte.cuitTransportista || '').replace(/\D/g, '').trim(),
            razonSocialTransportista: transporte.razonSocialTransportista,
            patente: String(transporte.patente || '').toUpperCase().trim(),
            patenteAcoplado: String(transporte.patenteAcoplado || '').toUpperCase().trim(),
            fechaPartida: transporte.fechaPartida,
            horaPartida: `${fechaHoraResuelta.hh}${fechaHoraResuelta.min}`,
            FECHA_SALIDA_TRANSPORTE: `${fechaHoraResuelta.yyyy}${fechaHoraResuelta.mm}${fechaHoraResuelta.dd}`,
            HORA_SALIDA_TRANSPORTE: `${fechaHoraResuelta.hh}${fechaHoraResuelta.min}`,
            productos
        };
    }

    /**
     * Completa el login SSO con CUIT/CIT y confirma el ingreso hasta visualizar el menú principal COT (#cmenu).
     */
    async _completarLoginYMenuDesdeSSO(activePage, { onProgress, useHumanSim, isCancelled = null, onLog = null } = {}) {
        this._attachPageListeners(activePage, onLog);
        this._checkCancelled(isCancelled);
        onProgress?.('Pasos 2-3/5: Autenticando en ARBA con CUIT y clave CIT...', 22);
        await this._esperarPantallaLista(activePage, { requiredSelector: this.selectors.loginCuit });
        await this.humanType(activePage, this.selectors.loginCuit, this.webCuit, useHumanSim);
        await this.humanType(activePage, this.selectors.loginClave, this.webClaveCit, useHumanSim);
        await this.humanMoveAndClick(activePage, this.selectors.loginSubmit, useHumanSim);

        this._checkCancelled(isCancelled);
        onProgress?.('Pasos 4-5/5: Confirmando ingreso al menú COT de ARBA...', 28);
        await this._esperarPantallaLista(activePage, { requiredSelector: this.selectors.continuar });
        await this.humanPause(250, 550, useHumanSim, isCancelled);
        await this.humanMoveAndClick(activePage, this.selectors.continuar, useHumanSim);

        await this._esperarPantallaLista(activePage, { requiredSelector: this.selectors.obtenerCodigo });
    }

    /**
     * Inicia navegador y ejecuta Pasos 1 a 5 (Guía, Login CUIT/CIT y Continuar hacia el menú COT de ARBA).
     */
    async iniciarSesionArba({ onProgress, humanSimulation, isCancelled = null, abortSignal = null, onBrowserStarted = null, onLog = null } = {}) {
        const useHumanSim = typeof humanSimulation === 'boolean' ? humanSimulation : this.humanSimulation;
        if (!this.targetUrl) {
            throw new Error('ARBA_PLAYWRIGHT_TARGET_URL no está configurada en las variables de entorno del servidor.');
        }
        if (!this.webCuit || !this.webClaveCit) {
            throw new Error('ARBA_WEB_CUIT o ARBA_WEB_CLAVE_CIT no están configuradas en el servidor.');
        }

        let browser = null;
        let context = null;
        this._setActiveCancellation(isCancelled, abortSignal);

        try {
            this._checkCancelled(isCancelled, abortSignal);
            const modoTexto = this.supervisorMode ? 'Modo Supervisor (visible)' : 'Segundo Plano (Headless)';
            onProgress?.(`Iniciando navegador e ingresando a ARBA en ${modoTexto}...`, 10);
            browser = await this._launchBrowser();
            onBrowserStarted?.({ browser, context: null });
            this._checkCancelled(isCancelled, abortSignal);

            context = await browser.newContext(this._buildBrowserContextOptions(browser));
            if (this.blockNonEssentialAssets) {
                await context.route('**/*', (route) => {
                    const req = route.request();
                    const type = req.resourceType();
                    const url = req.url();
                    if (type === 'font' || type === 'media' || url.includes('msj.arba.gov.ar')) {
                        return route.abort();
                    }
                    return route.continue();
                });
            }
            onBrowserStarted?.({ browser, context });

            let activePage = await context.newPage();
            activePage.setDefaultTimeout(this.timeoutMs);
            this._attachPageListeners(activePage, onLog);

            // Paso 1: Guía del trámite -> Iniciar trámite
            this._checkCancelled(isCancelled, abortSignal);
            onProgress?.('Paso 1/5: Abriendo plataforma ARBA y presionando "Iniciar trámite"...', 15);
            await this._raceAbort(activePage.goto(this.targetUrl, {
                waitUntil: 'domcontentloaded',
                timeout: this.timeoutMs
            }), isCancelled, abortSignal);
            await this.humanPause(300, 650, useHumanSim, isCancelled, abortSignal);

            const popupPromise = context.waitForEvent('page', { timeout: 6000 }).catch(() => null);
            await this.humanMoveAndClick(activePage, this.selectors.iniciarTramite, useHumanSim);
            const maybeNewPage = await this._raceAbort(popupPromise, isCancelled, abortSignal);
            if (maybeNewPage) {
                activePage = maybeNewPage;
                activePage.setDefaultTimeout(this.timeoutMs);
                this._attachPageListeners(activePage, onLog);
            }
            await this._raceAbort(activePage.waitForLoadState('domcontentloaded', { timeout: this.timeoutMs }).catch(() => { }), isCancelled, abortSignal);

            // Pasos 2-5: Login con CUIT/Clave CIT y continuar hasta menú
            await this._completarLoginYMenuDesdeSSO(activePage, { onProgress, useHumanSim, isCancelled, onLog });

            return { browser, context, activePage };
        } catch (err) {
            await this.forceCloseBrowser({ browser, context }, { onLog }).catch(() => { });
            onBrowserStarted?.({ browser: null, context: null });
            throw err;
        } finally {
            this._setActiveCancellation(null, null);
        }
    }

    /**
     * Recicla la pestaña activa dentro del mismo BrowserContext (conservando cookies ARBA)
     * para liberar memoria DOM acumulada en lotes largos de muchos remitos.
     */
    async reciclarPaginaEnSesion(session, { humanSimulation, isCancelled = null, abortSignal = null, onLog = null } = {}) {
        if (!session || !session.context) return session;
        const prevSignal = this._activeAbortSignal;
        const prevCheck = this._activeCancelCheck;
        this._setActiveCancellation(isCancelled, abortSignal);

        const oldPage = session.activePage;
        try {
            this._checkCancelled(isCancelled, abortSignal);
            const newPage = await session.context.newPage();
            newPage.setDefaultTimeout(this.timeoutMs);
            this._attachPageListeners(newPage, onLog);

            await this._raceAbort(newPage.goto('https://cot.arba.gov.ar/TransporteBienes/CodigoTrasladoMercaderiasMenu.do', {
                waitUntil: 'domcontentloaded',
                timeout: this.timeoutMs
            }), isCancelled, abortSignal).catch(() => { });

            const currentUrl = newPage.url();
            const isSsoLogin = /sso\.arba\.gov\.ar/i.test(currentUrl) ||
                await newPage.locator(this.selectors.loginCuit).first().isVisible().catch(() => false);
            if (isSsoLogin) {
                this._emitLog(onLog, 'warn', 'Sesión ARBA expirada durante reciclado de pestaña; re-autenticando...');
                const useHumanSim = typeof humanSimulation === 'boolean' ? humanSimulation : this.humanSimulation;
                await this._completarLoginYMenuDesdeSSO(newPage, { onProgress: null, useHumanSim, isCancelled, onLog });
            }

            session.activePage = newPage;
            if (oldPage && !oldPage.isClosed()) {
                await oldPage.close().catch(() => { });
            }
            this._emitLog(onLog, 'info', 'Pestaña del navegador reciclada para liberar memoria DOM manteniendo sesión ARBA.');
            return session;
        } finally {
            this._setActiveCancellation(prevCheck, prevSignal);
        }
    }

    /**
     * Cierra de forma forzada y acotada página, contexto, navegador y proceso hijo Chromium para evitar procesos huérfanos.
     */
    async forceCloseBrowser(sessionOrHandles, { onLog = null, timeoutMs = 4000 } = {}) {
        if (!sessionOrHandles) return { closed: true, killedPid: null };
        const { activePage = null, context = null, browser = null } = sessionOrHandles;
        const browserProc = typeof browser?.process === 'function' ? browser.process() : null;
        const pid = browserProc?.pid || null;

        const withTimeout = (promise) => Promise.race([
            Promise.resolve(promise).catch(() => { }),
            new Promise((resolve) => {
                const t = setTimeout(resolve, timeoutMs);
                if (typeof t.unref === 'function') t.unref();
            })
        ]);

        if (activePage && typeof activePage.close === 'function') {
            await withTimeout(activePage.close());
        }
        if (context && typeof context.close === 'function') {
            await withTimeout(context.close());
        }
        if (browser && typeof browser.close === 'function') {
            await withTimeout(browser.close());
        }

        let killedPid = null;
        if (pid) {
            try {
                process.kill(pid, 0);
                // El proceso sigue vivo tras close(); forzar terminación para evitar huérfanos
                try {
                    if (typeof browserProc.kill === 'function') {
                        browserProc.kill('SIGKILL');
                    } else {
                        process.kill(pid, 'SIGKILL');
                    }
                    killedPid = pid;
                    this._emitLog(onLog, 'warn', `Proceso Chromium huérfano terminado forzadamente (PID ${pid}).`);
                } catch (_) {
                    // Fallback para plataformas Windows si SIGKILL falla
                    try {
                        process.kill(pid);
                        killedPid = pid;
                    } catch (__) { }
                }
            } catch (_) {
                // ESRCH: ya finalizó limpiamente
            }
        }

        return { closed: true, killedPid };
    }

    /**
     * Procesa un remito reutilizando una sesión ARBA ya abierta (Paso 11 multi-remito: vuelve a #cmenu > li:nth-child(1) > a).
     */
    async procesarRemitoEnSesion(session, { remito, cabecera, destinatario = null, productos = [], transporte, onProgress, humanSimulation, isCancelled = null, abortSignal = null, onConfirmStateChange = null, onLog = null }) {
        const useHumanSim = typeof humanSimulation === 'boolean' ? humanSimulation : this.humanSimulation;
        const payloadCOT = this._construirPayloadCOT({ cabecera, productos, transporte });
        const archivoGenerado = this.arbaService.generarArchivoCOT(payloadCOT);

        if (this.cotMode === 'HTTP_TXT') {
            this._checkCancelled(isCancelled, abortSignal);
            onProgress?.(`Enviando archivo COT por HTTP a ARBA para remito ${remito.comprobante}...`, 70);
            const resultado = await this.arbaService.enviarCOT(archivoGenerado.contenido, archivoGenerado.nombreArchivo);
            return {
                ...resultado,
                detalle: payloadCOT,
                archivo: archivoGenerado,
                humanSimulationUsed: false
            };
        }

        if (!session || !session.activePage || session.activePage.isClosed()) {
            throw new Error('La sesión activa de Playwright en ARBA no está disponible.');
        }

        this._setActiveCancellation(isCancelled, abortSignal);
        try {
            const resultadoWeb = await this._ejecutarFormularioRemitoEnSesion(
                session.activePage,
                { remito, cabecera, destinatario, productos, transporte, payloadCOT },
                onProgress,
                useHumanSim,
                isCancelled,
                onLog,
                { abortSignal, onConfirmStateChange }
            );

            return {
                ...resultadoWeb,
                detalle: payloadCOT,
                archivo: archivoGenerado,
                humanSimulationUsed: useHumanSim
            };
        } catch (error) {
            const wasCancelled = error.code === 'JOB_CANCELLED' || abortSignal?.aborted || (typeof isCancelled === 'function' && isCancelled());
            if (wasCancelled) {
                console.warn(`[ArbaPlaywright] Remito ${remito.comprobante} cancelado inmediatamente por el usuario.`);
                return {
                    cancelled: true,
                    uncertain: Boolean(error.uncertain || error.requiresVerification),
                    requiresVerification: Boolean(error.requiresVerification || error.uncertain),
                    success: false,
                    nroCOT: null,
                    errores: [
                        {
                            codigo: error.uncertain ? 'JOB_CANCELLED_UNCERTAIN' : 'JOB_CANCELLED',
                            descripcion: error.uncertain
                                ? 'Cancelado durante confirmación final ARBA: requiere verificación manual en ARBA.'
                                : 'Proceso cancelado por el usuario.',
                            tipo: 'CANCELADO'
                        }
                    ],
                    detalle: payloadCOT,
                    archivo: archivoGenerado,
                    humanSimulationUsed: useHumanSim
                };
            }

            this._emitLog(onLog, 'error', `Error controlado procesando remito ${remito.comprobante}: ${error.message}`);
            return {
                success: false,
                nroCOT: null,
                errores: [
                    {
                        codigo: 'PLAYWRIGHT_ERROR',
                        descripcion: error.message || 'Error inesperado ejecutando Playwright.',
                        tipo: 'AUTOMATIZACION'
                    }
                ],
                detalle: payloadCOT,
                archivo: archivoGenerado,
                humanSimulationUsed: useHumanSim
            };
        } finally {
            this._setActiveCancellation(null, null);
        }
    }

    /**
     * Ejecuta el cierre de sesión en la web de ARBA (Paso 12 vía ARBA_LOGOUT_URL o menú fallback) y cierra navegador/contexto,
     * ejecutando siempre el logout web aunque ARBA_SUPERVISOR_KEEP_OPEN=true mantenga la ventana abierta para inspección.
     */
    async cerrarSesionArba(session, { humanSimulation, isCancelled = null, forceClose = false, onLog = null } = {}) {
        if (!session || !session.browser) return;
        if (session.__logoutDone) return;
        session.__logoutDone = true;

        const { browser, context, activePage } = session;
        const useHumanSim = typeof humanSimulation === 'boolean' ? humanSimulation : this.humanSimulation;
        const cancelled = Boolean(forceClose || (typeof isCancelled === 'function' && isCancelled()));
        const keepOpen = !cancelled && this.supervisorMode && this.supervisorKeepOpen && browser.isConnected();

        try {
            if (!cancelled && activePage && !activePage.isClosed()) {
                let logoutOk = false;

                if (this.logoutUrl) {
                    try {
                        this._emitLog(onLog, 'info', `Ejecutando cierre de sesión en ARBA (${this.logoutUrl})...`);
                        await activePage.goto(this.logoutUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
                        await activePage.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => { });
                        this._emitLog(onLog, 'info', `Sesión ARBA cerrada correctamente (URL: ${activePage.url()}).`);
                        logoutOk = true;
                    } catch (directLogoutErr) {
                        this._emitLog(onLog, 'warn', `No se pudo cerrar sesión vía ${this.logoutUrl} (${directLogoutErr.message}); intentando mediante menú navbar...`);
                    }
                }

                if (!logoutOk) {
                    const navBtn = activePage.locator(this.selectors.navSesionBtn).first();
                    if (await navBtn.isVisible().catch(() => false)) {
                        this._emitLog(onLog, 'info', 'Ejecutando cierre de sesión en ARBA mediante menú navbar...');
                        await this.humanMoveAndClick(activePage, this.selectors.navSesionBtn, useHumanSim, 5000);
                        const logoutLink = activePage.locator(this.selectors.cerrarSesion).first();
                        await logoutLink.waitFor({ state: 'visible', timeout: 5000 });
                        await this.humanMoveAndClick(activePage, this.selectors.cerrarSesion, useHumanSim, 5000);
                        await activePage.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => { });
                        this._emitLog(onLog, 'info', `Sesión ARBA cerrada mediante menú (URL: ${activePage.url()}).`);
                    }
                }
            }
        } catch (logoutErr) {
            this._emitLog(onLog, 'warn', `Aviso no bloqueante al cerrar sesión ARBA: ${logoutErr.message}`);
        } finally {
            if (keepOpen) {
                this._emitLog(onLog, 'info', 'Modo Supervisor Keep-Open activo: sesión ARBA cerrada; el navegador permanece abierto para inspección manual.');
                browser.once('disconnected', () => {
                    console.log('[ArbaPlaywright] Navegador de Modo Supervisor cerrado manualmente por el usuario.');
                });
            } else {
                if (context) await context.close().catch(() => { });
                if (browser) await browser.close().catch(() => { });
            }
        }
    }

    /**
     * Procesa la regeneración de COT para un único remito en Modo Supervisor (visible) o Segundo Plano (headless).
     */
    async procesarRemito({ remito, cabecera, destinatario = null, productos = [], transporte, onProgress, humanSimulation, isCancelled = null, onBrowserStarted = null, onLog = null }) {
        const useHumanSim = typeof humanSimulation === 'boolean' ? humanSimulation : this.humanSimulation;

        if (this.cotMode === 'HTTP_TXT') {
            const payloadCOT = this._construirPayloadCOT({ cabecera, productos, transporte });
            const archivoGenerado = this.arbaService.generarArchivoCOT(payloadCOT);
            this._checkCancelled(isCancelled);
            onProgress?.(`Enviando archivo COT por HTTP a ARBA para remito ${remito.comprobante}...`, 70);
            const resultado = await this.arbaService.enviarCOT(archivoGenerado.contenido, archivoGenerado.nombreArchivo);
            return {
                ...resultado,
                detalle: payloadCOT,
                archivo: archivoGenerado,
                humanSimulationUsed: false
            };
        }

        let session = null;
        try {
            session = await this.iniciarSesionArba({
                onProgress,
                humanSimulation: useHumanSim,
                isCancelled,
                onBrowserStarted,
                onLog
            });

            return await this.procesarRemitoEnSesion(session, {
                remito,
                cabecera,
                destinatario,
                productos,
                transporte,
                onProgress,
                humanSimulation: useHumanSim,
                isCancelled,
                onLog
            });
        } catch (error) {
            const payloadCOT = this._construirPayloadCOT({ cabecera, productos, transporte });
            const archivoGenerado = this.arbaService.generarArchivoCOT(payloadCOT);
            const wasCancelled = error.code === 'JOB_CANCELLED' || (typeof isCancelled === 'function' && isCancelled());

            if (wasCancelled) {
                return {
                    cancelled: true,
                    success: false,
                    nroCOT: null,
                    errores: [{ codigo: 'JOB_CANCELLED', descripcion: 'Proceso cancelado por el usuario.', tipo: 'CANCELADO' }],
                    detalle: payloadCOT,
                    archivo: archivoGenerado,
                    humanSimulationUsed: useHumanSim
                };
            }

            return {
                success: false,
                nroCOT: null,
                errores: [{ codigo: 'PLAYWRIGHT_ERROR', descripcion: error.message || 'Error inesperado ejecutando Playwright.', tipo: 'AUTOMATIZACION' }],
                detalle: payloadCOT,
                archivo: archivoGenerado,
                humanSimulationUsed: useHumanSim
            };
        } finally {
            onBrowserStarted?.({ browser: null, context: null });
            if (session) {
                await this.cerrarSesionArba(session, {
                    humanSimulation: useHumanSim,
                    isCancelled,
                    forceClose: typeof isCancelled === 'function' && isCancelled()
                });
            }
        }
    }
}

module.exports = ArbaPlaywrightService;
