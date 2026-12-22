const axios = require('axios');
const PDFDocument = require('pdfkit');

/**
 * Mapeo oficial de códigos de provincia Finnegans -> código ARBA y nombre normalizado.
 */
const PROVINCIA_FINNEGANS_MAP = {
    BSAS: { arbaCode: 'B', nombre: 'BUENOS AIRES' },
    CAT: { arbaCode: 'K', nombre: 'CATAMARCA' },
    CHA: { arbaCode: 'H', nombre: 'CHACO' },
    CHU: { arbaCode: 'U', nombre: 'CHUBUT' },
    CABA: { arbaCode: 'C', nombre: 'CAPITAL FEDERAL' },
    CDB: { arbaCode: 'X', nombre: 'CORDOBA' },
    CRR: { arbaCode: 'W', nombre: 'CORRIENTES' },
    ENT: { arbaCode: 'E', nombre: 'ENTRE RIOS' },
    FOR: { arbaCode: 'P', nombre: 'FORMOSA' },
    JJY: { arbaCode: 'Y', nombre: 'JUJUY' },
    LPA: { arbaCode: 'L', nombre: 'LA PAMPA' },
    LRI: { arbaCode: 'F', nombre: 'LA RIOJA' },
    MEN: { arbaCode: 'M', nombre: 'MENDOZA' },
    MIS: { arbaCode: 'N', nombre: 'MISIONES' },
    NQN: { arbaCode: 'Q', nombre: 'NEUQUEN' },
    RNE: { arbaCode: 'R', nombre: 'RIO NEGRO' },
    SAL: { arbaCode: 'A', nombre: 'SALTA' },
    SJU: { arbaCode: 'J', nombre: 'SAN JUAN' },
    SLU: { arbaCode: 'D', nombre: 'SAN LUIS' },
    SCR: { arbaCode: 'Z', nombre: 'SANTA CRUZ' },
    SFE: { arbaCode: 'S', nombre: 'SANTA FE' },
    SES: { arbaCode: 'G', nombre: 'SANTIAGO DEL ESTERO' },
    TFU: { arbaCode: 'V', nombre: 'TIERRA DEL FUEGO' },
    TUC: { arbaCode: 'T', nombre: 'TUCUMAN' }
};

/**
 * FinnegansService — Cliente de integración con Finnegans ERP y Finnegans GO PDF.
 * Todos los endpoints y parámetros de búsqueda son configurables por variables de entorno.
 */
class FinnegansService {
    constructor() {
        this.clientId = process.env.FINNEGANS_CLIENT_ID;
        this.clientSecret = process.env.FINNEGANS_CLIENT_SECRET;
        this.tokenUrl = process.env.FINNEGANS_TOKEN_URL || 'https://api.teamplace.finneg.com/api/oauth/token';
        this.apiBase = process.env.FINNEGANS_API_BASE || 'https://api.finneg.com/api';
        this.empresaCod = process.env.FINNEGANS_EMPRESA_COD || 'EMPRE01';
        this.timeout = (parseInt(process.env.FINNEGANS_TIMEOUT, 10) || 60) * 1000;

        this.enviosReport = process.env.FINNEGANS_ENVIOS_REPORT || 'ANAHOJADERUTADY';
        this.hojasRutaReport = process.env.FINNEGANS_HOJAS_RUTA_REPORT || 'ANAHOJADERUTADY';
        this.firmaRemitosReport = process.env.FINNEGANS_FIRMA_REMITOS_REPORT || 'AnalisisFirmaRemitosDY';
        this.despachosHdrReport = process.env.FINNEGANS_DESPACHOS_HDR_REPORT || 'USR_Despachos_x_HDRDY';
        this.cotMasivoReport = process.env.FINNEGANS_COT_MASIVO_REPORT || 'USR_ViewApiCOTMasivo';
        this.detalleTxReport = process.env.FINNEGANS_DETALLE_TX_REPORT || 'DETALLEXTRANSACCION';
        this.remitoSearchDays = parseInt(process.env.FINNEGANS_REMITO_SEARCH_DAYS, 10) || 30;
        this.productosCacheTtlMs = (parseInt(process.env.FINNEGANS_PRODUCTOS_CACHE_TTL_MIN, 10) || 120) * 60 * 1000;
        this.productosConcurrency = Math.max(1, parseInt(process.env.FINNEGANS_PRODUCTOS_CONCURRENCY, 10) || 6);
        this.tokenTtlMs = Math.max(5, parseInt(process.env.FINNEGANS_TOKEN_TTL_MIN, 10) || 20) * 60 * 1000;

        // Finnegans GO PDF API
        this.pdfAuthUrl = process.env.FG_PDF_AUTH || '';
        this.pdfClientId = process.env.FG_PDF_AUTH_CLIENTID || '';
        this.pdfClientSecret = process.env.FG_PDF_AUTH_CLIENTSECRET || '';
        this.pdfReportFindUrl = process.env.FG_REPORT_ID || '';
        this.pdfExecuteUrl = process.env.FG_PDF || '';
        this.cuitEmpresa = process.env.ARBA_CUIT_EMPRESA || '';

        this._accessToken = null;
        this._tokenExpiry = null;
        this._tokenInFlight = null;
        this._productoArbaCache = new Map();
        this._productoDetalleCache = new Map();
        this._clienteCache = new Map();
        this._localidadCache = new Map();
        this._proveedorCache = new Map();
    }

    /**
     * Helper de debug para imprimir la traza de llamada ocultando credenciales sensibles.
     */
    _logCurl(url, params = {}, method = 'GET') {
        const sanitized = { ...params };
        if (sanitized.ACCESS_TOKEN) sanitized.ACCESS_TOKEN = '***';
        const query = new URLSearchParams(sanitized).toString();
        const fullUrl = query ? `${url}?${query}` : url;
        console.log(`\n[${new Date().toISOString()}] --- FINNEGANS ${method} --- ${fullUrl}`);
    }

    /**
     * Lanza JOB_CANCELLED si el AbortSignal recibido ya fue abortado.
     */
    _throwIfAborted(signal) {
        if (signal?.aborted) {
            const err = new Error('Proceso cancelado por el usuario.');
            err.code = 'JOB_CANCELLED';
            throw err;
        }
    }

    /**
     * Invalida el Access Token cacheado (solo si coincide con el token fallido, evitando pisar un refresh más reciente).
     */
    _invalidateToken(failedToken = null) {
        if (!failedToken || this._accessToken === failedToken) {
            this._accessToken = null;
            this._tokenExpiry = null;
        }
    }

    /**
     * Obtiene y cachea el Access Token OAuth2 (client_credentials), deduplicando solicitudes concurrentes.
     */
    async _getAccessToken({ signal, forceRefresh = false } = {}) {
        this._throwIfAborted(signal);
        if (!forceRefresh && this._accessToken && this._tokenExpiry && Date.now() < this._tokenExpiry - 60000) {
            return this._accessToken;
        }

        if (this._tokenInFlight) {
            const token = await this._tokenInFlight;
            this._throwIfAborted(signal);
            return token;
        }

        const params = new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: this.clientId,
            client_secret: this.clientSecret
        });

        const fetchPromise = (async () => {
            console.log(`[Finnegans] Solicitando nuevo Access Token a: ${this.tokenUrl}${forceRefresh ? ' (refresh forzado)' : ''}`);
            const response = await axios.get(`${this.tokenUrl}?${params.toString()}`, {
                timeout: this.timeout,
                signal
            });
            const newToken = response.data.toString().trim();
            this._accessToken = newToken;
            this._tokenExpiry = Date.now() + this.tokenTtlMs;
            console.log('[Finnegans] Token obtenido exitosamente.');
            return newToken;
        })();

        this._tokenInFlight = fetchPromise;
        try {
            return await fetchPromise;
        } finally {
            if (this._tokenInFlight === fetchPromise) {
                this._tokenInFlight = null;
            }
        }
    }

    /**
     * Ejecuta una petición GET autenticada contra Finnegans con renovación automática de token única ante HTTP 401.
     */
    async _getWithAuthRetry(url, params = {}, { signal } = {}) {
        this._throwIfAborted(signal);
        let token = await this._getAccessToken({ signal });
        let queryParams = { ACCESS_TOKEN: token, ...params };
        this._logCurl(url, queryParams);

        try {
            return await axios.get(url, {
                params: queryParams,
                timeout: this.timeout,
                signal
            });
        } catch (err) {
            if (signal?.aborted || err.code === 'ERR_CANCELED' || err.code === 'JOB_CANCELLED') {
                throw err;
            }
            if (err.response?.status !== 401) {
                throw err;
            }

            console.warn(`[Finnegans] HTTP 401 en ${url}. Invalidando token cacheado y reintentando con un token nuevo...`);
            this._invalidateToken(token);
            token = await this._getAccessToken({ signal, forceRefresh: true });
            queryParams = { ACCESS_TOKEN: token, ...params };
            this._logCurl(url, queryParams);

            return axios.get(url, {
                params: queryParams,
                timeout: this.timeout,
                signal
            });
        }
    }

    /**
     * Ejecuta un reporte de Finnegans con los parámetros dados.
     */
    async executeReport(reportName, params = {}, { signal } = {}) {
        const url = `${this.apiBase}/reports/${reportName}`;
        const response = await this._getWithAuthRetry(url, params, { signal });
        return response.data;
    }

    /**
     * Consulta genérica a un endpoint REST de Finnegans.
     */
    async query(endpoint, params = {}, { signal } = {}) {
        const url = `${this.apiBase}/${endpoint}`;
        const response = await this._getWithAuthRetry(url, params, { signal });
        return response.data;
    }

    /**
     * Busca envíos/hojas de ruta en Finnegans.
     */
    async buscarEnvios(filtro = {}) {
        const params = {};

        if (filtro.numero) params.PARAMNumeroEnvio = filtro.numero;
        if (filtro.fechaDesde) params.FechaDesde = filtro.fechaDesde;
        if (filtro.fechaHasta) params.FechaHasta = filtro.fechaHasta;
        if (this.empresaCod) params.PARAMWEBREPORT_Empresa = this.empresaCod;

        return this.executeReport(this.enviosReport, params);
    }

    /**
     * Busca Hojas de Ruta en un rango de días hacia atrás.
     */
    async buscarHojasRutaRango(dias = 5) {
        const today = new Date();
        const pastDate = new Date();
        pastDate.setDate(today.getDate() - dias);

        const fechaDesde = pastDate.toISOString().split('T')[0];
        const fechaHasta = today.toISOString().split('T')[0];

        return this.buscarEnvios({ fechaDesde, fechaHasta });
    }

    /**
     * Normaliza una fecha DD-MM-YYYY o YYYY-MM-DD a YYYY-MM-DD.
     */
    _normalizeDateToISO(fechaStr) {
        if (!fechaStr || typeof fechaStr !== 'string') return null;
        const clean = fechaStr.trim();
        if (/^\d{4}-\d{2}-\d{2}/.test(clean)) {
            return clean.substring(0, 10);
        }
        const parts = clean.includes('-') ? clean.split('-') : clean.split('/');
        if (parts.length === 3 && parts[2].length === 4) {
            return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
        }
        return null;
    }

    /**
     * Verifica si un remito coincide con la búsqueda flexible del usuario
     * (ej: "499190", "0005-00499190", "R-0005-00499190", "REMVTA - 180563").
     */
    _matchesRemitoQuery(query, comprobante, docNroInt) {
        const q = String(query || '').trim().toUpperCase();
        if (!q) return false;

        const cbte = String(comprobante || '').trim().toUpperCase();
        const doc = String(docNroInt || '').trim().toUpperCase();

        if (cbte && q === cbte) return true;
        if (doc && (q === doc || q.replace(/\s+/g, '') === doc.replace(/\s+/g, ''))) return true;

        const qDigits = q.replace(/\D/g, '');
        const cbteDigits = cbte.replace(/\D/g, '');
        const docDigits = doc.replace(/\D/g, '');

        if (!qDigits) return false;

        // Si el usuario ingresó formato PV-NUMERO (ej: 0005-00499190 o 5-499190)
        if (q.includes('-') && !q.startsWith('REMVTA')) {
            const qParts = q.split('-').map(p => p.replace(/\D/g, '')).filter(Boolean);
            const cbteParts = cbte.split('-').map(p => p.replace(/\D/g, '')).filter(Boolean);
            if (qParts.length >= 2 && cbteParts.length >= 2) {
                const qPv = qParts[qParts.length - 2].replace(/^0+/, '');
                const qNum = qParts[qParts.length - 1].replace(/^0+/, '');
                const cPv = cbteParts[cbteParts.length - 2].replace(/^0+/, '');
                const cNum = cbteParts[cbteParts.length - 1].replace(/^0+/, '');
                if (qPv === cPv && qNum === cNum) return true;
            }
            if (cbteDigits && cbteDigits.endsWith(qDigits)) return true;
        }

        // Búsqueda sólo por número final (ej: "499190" o "180563")
        const qNoZeros = qDigits.replace(/^0+/, '');
        const cbteLastDigits = (cbte.split('-').pop() || '').replace(/\D/g, '').replace(/^0+/, '');
        const docLastDigits = docDigits.replace(/^0+/, '');

        if (qNoZeros && cbteLastDigits && cbteLastDigits === qNoZeros) return true;
        if (qNoZeros && docLastDigits && docLastDigits === qNoZeros && !q.includes('-')) return true;

        return false;
    }

    /**
     * Extrae el identificador de Hoja de Ruta desde la descripción del remito (ej: "Generado a partir de: HOJARUTA - 25381").
     */
    _extractHojaRutaRef(descripcion) {
        if (!descripcion || typeof descripcion !== 'string') return null;
        const match = descripcion.match(/HOJARUTA\s*-\s*(\d+)/i);
        if (match) {
            return `HOJARUTA - ${match[1]}`;
        }
        return null;
    }

    /**
     * Busca un remito por número flexible, recupera la Hoja de Ruta (viaje) a la que pertenece
     * y devuelve todos los remitos asociados a dicho viaje.
     */
    async buscarViajePorRemito(nroRemitoInput) {
        const query = String(nroRemitoInput || '').trim();
        if (!query) {
            const err = new Error('Debe ingresar un número de remito.');
            err.statusCode = 400;
            throw err;
        }

        let remitoHallado = null;

        // 1. Vía rápida si ingresó identificación externa explícita (ej. "REMVTA - 180563")
        if (/^REMVTA\s*-\s*\d+$/i.test(query)) {
            const normalizedDocInt = query.toUpperCase().replace(/\s*-\s*/, ' - ');
            try {
                const desp = await this.query(`despachoVenta/${encodeURIComponent(normalizedDocInt)}`);
                if (desp && desp.IdentificacionExterna) {
                    remitoHallado = {
                        TRANSACCIONID: null,
                        COMPROBANTE: desp.NumeroDocumento || '',
                        DOCNROINT: desp.IdentificacionExterna,
                        FECHA: desp.Fecha,
                        DESCRIPCION: desp.Descripcion || '',
                        CLIENTE: desp.Cliente || ''
                    };
                }
            } catch (_) {
                // Si falla, continuamos con búsqueda por reporte
            }
        }

        // 2. Búsqueda escalonada en AnalisisFirmaRemitosDY (requiere PARAMWEBREPORT_FechaDesde / PARAMWEBREPORT_FechaHasta)
        if (!remitoHallado) {
            const today = new Date();
            const windows = [];
            const firstDays = Math.min(8, this.remitoSearchDays);
            const dEnd1 = today.toISOString().split('T')[0];
            const dStart1Date = new Date(today);
            dStart1Date.setDate(today.getDate() - firstDays);
            windows.push({
                PARAMWEBREPORT_FechaDesde: dStart1Date.toISOString().split('T')[0],
                PARAMWEBREPORT_FechaHasta: dEnd1
            });

            if (this.remitoSearchDays > firstDays) {
                const dEnd2Date = new Date(dStart1Date);
                dEnd2Date.setDate(dEnd2Date.getDate() + 1); // 1 día de solapamiento para cubrir límites horarios
                const dStart2Date = new Date(today);
                dStart2Date.setDate(today.getDate() - (this.remitoSearchDays + 1));
                windows.push({
                    PARAMWEBREPORT_FechaDesde: dStart2Date.toISOString().split('T')[0],
                    PARAMWEBREPORT_FechaHasta: dEnd2Date.toISOString().split('T')[0]
                });
            }

            for (const win of windows) {
                console.log(`[Finnegans] Buscando remito "${query}" en ${this.firmaRemitosReport} (${win.PARAMWEBREPORT_FechaDesde} a ${win.PARAMWEBREPORT_FechaHasta})...`);
                const rows = await this.executeReport(this.firmaRemitosReport, win);
                if (!Array.isArray(rows) || rows.length === 0) continue;

                const matches = rows.filter(r =>
                    this._matchesRemitoQuery(query, r.COMPROBANTE, r.DOCNROINT)
                );

                if (matches.length > 0) {
                    // Priorizar registros con Hoja de Ruta asociada y de la empresa productiva
                    remitoHallado =
                        matches.find(m => this._extractHojaRutaRef(m.DESCRIPCION) && String(m.EMPRESA || '').toUpperCase().includes('DON YEYO')) ||
                        matches.find(m => this._extractHojaRutaRef(m.DESCRIPCION)) ||
                        matches[0];
                    break;
                }
            }
        }

        if (!remitoHallado) {
            const err = new Error(`No se encontró ningún remito coincidente con "${query}" en los últimos ${this.remitoSearchDays} días.`);
            err.statusCode = 404;
            throw err;
        }

        const hrRef = this._extractHojaRutaRef(remitoHallado.DESCRIPCION);
        if (!hrRef) {
            const err = new Error(
                `El remito ${remitoHallado.COMPROBANTE || remitoHallado.DOCNROINT} fue encontrado, pero no está vinculado a una Hoja de Ruta (${remitoHallado.DESCRIPCION || 'sin descripción de viaje'}).`
            );
            err.statusCode = 404;
            throw err;
        }

        // 3. Buscar la cabecera del viaje (Hoja de Ruta) en ANAHOJADERUTADY (primero ±2 días para máxima velocidad, luego ±7 días)
        const remitoIsoDate = this._normalizeDateToISO(remitoHallado.FECHA || remitoHallado.FECHACOMPROBANTE) || new Date().toISOString().split('T')[0];
        const baseDate = new Date(`${remitoIsoDate}T00:00:00`);

        const hrWindows = [2, 7];
        let hojaRuta = null;

        for (const spanDays of hrWindows) {
            const hrFrom = new Date(baseDate);
            hrFrom.setDate(baseDate.getDate() - spanDays);
            const hrTo = new Date(baseDate);
            hrTo.setDate(baseDate.getDate() + spanDays);

            const hojas = await this.buscarEnvios({
                fechaDesde: hrFrom.toISOString().split('T')[0],
                fechaHasta: hrTo.toISOString().split('T')[0]
            });

            hojaRuta = Array.isArray(hojas)
                ? hojas.find(h => String(h.DOCNROINTERNO || '').trim().toUpperCase().replace(/\s*-\s*/, ' - ') === hrRef.toUpperCase())
                : null;

            if (hojaRuta) break;
        }

        // Último fallback con ventana completa
        if (!hojaRuta) {
            const hojas = await this.buscarHojasRutaRango(this.remitoSearchDays);
            hojaRuta = Array.isArray(hojas)
                ? hojas.find(h => String(h.DOCNROINTERNO || '').trim().toUpperCase().replace(/\s*-\s*/, ' - ') === hrRef.toUpperCase())
                : null;
        }

        if (!hojaRuta) {
            const err = new Error(`Se encontró el remito (${remitoHallado.COMPROBANTE || remitoHallado.DOCNROINT}) vinculado a "${hrRef}", pero no se halló la Hoja de Ruta en Finnegans.`);
            err.statusCode = 404;
            throw err;
        }

        // 4. Obtener TODOS los remitos del viaje
        const remitosDelViaje = await this.getRemitosHojaRuta(hojaRuta.TRANSACCIONID, hojaRuta.FECHA);

        const remitosEnriquecidos = remitosDelViaje.map(r => {
            const esBuscado =
                (remitoHallado.TRANSACCIONID && String(r.id) === String(remitoHallado.TRANSACCIONID)) ||
                this._matchesRemitoQuery(query, r.comprobante, r.docNroInt);

            return {
                ...r,
                isSearchedRemito: esBuscado
            };
        });

        return {
            query,
            remitoBuscado: remitosEnriquecidos.find(r => r.isSearchedRemito) || {
                id: remitoHallado.TRANSACCIONID,
                comprobante: remitoHallado.COMPROBANTE || remitoHallado.DOCNROINT,
                docNroInt: remitoHallado.DOCNROINT || '',
                cliente: remitoHallado.CLIENTE || ''
            },
            hojaRuta: {
                transaccionId: hojaRuta.TRANSACCIONID,
                docNroInternal: hojaRuta.DOCNROINTERNO,
                DOCNROINTERNO: hojaRuta.DOCNROINTERNO,
                COMPROBANTE: hojaRuta.COMPROBANTE,
                FECHA: hojaRuta.FECHA,
                TRANSPORTISTAID: hojaRuta.TRANSPORTISTAID,
                TRANSPORTISTA: hojaRuta.TRANSPORTISTA,
                CHOFERID: hojaRuta.CHOFERID,
                CHOFER: hojaRuta.CHOFER,
                PATENTE: hojaRuta.PATENTE,
                VIAJE: hojaRuta.VIAJE,
                ESTADOHR: hojaRuta.ESTADOHR,
                KMS: hojaRuta.KMS
            },
            remitos: remitosEnriquecidos
        };
    }

    /**
     * Obtiene todos los remitos vinculados a una Hoja de Ruta.
     */
    async getRemitosHojaRuta(hojaRutaId, fechaHoja) {
        let fechaHasta = '';
        let fechaDesde = '';

        const isoFecha = this._normalizeDateToISO(fechaHoja);
        if (isoFecha) {
            const dateObj = new Date(`${isoFecha}T00:00:00`);
            if (!isNaN(dateObj.getTime())) {
                const future = new Date(dateObj);
                future.setDate(dateObj.getDate() + 3);
                fechaHasta = future.toISOString().split('T')[0];

                const past = new Date(dateObj);
                past.setDate(dateObj.getDate() - 10);
                fechaDesde = past.toISOString().split('T')[0];
            }
        }

        if (!fechaHasta) {
            fechaHasta = new Date().toISOString().split('T')[0];
            const past = new Date();
            past.setDate(past.getDate() - 15);
            fechaDesde = past.toISOString().split('T')[0];
        }

        const params = {
            ID_Hoja_de_ruta: hojaRutaId,
            fechaDesde,
            fechaHasta
        };

        try {
            console.log(`[Finnegans] Consultando remitos con ${this.despachosHdrReport} para HR ID ${hojaRutaId} (${fechaDesde} a ${fechaHasta})...`);
            const data = await this.executeReport(this.despachosHdrReport, params);
            if (!Array.isArray(data)) return [];

            return data.map(d => ({
                id: d.TRANSACCIONID || d.DOCNROINT || d.COMPROBANTE,
                transaccionId: d.TRANSACCIONID,
                hojaRutaId: d.ID_HOJA_DE_RUTA || hojaRutaId,
                docNroInt: d.DOCNROINT || d.IDENTIFICACIONEXTERNA || '',
                comprobante: d.COMPROBANTE || d.DOCNROINT || '',
                cliente: String(d.ORGANIZACION || d.CLIENTE || 'Cliente Don Yeyo').trim(),
                pedidoTipo: d.TRANSACCIONSUBTIPONOMBRE || d.TRANSACCIONSUBTIPOCODIGO || 'Remito de Venta',
                pedidoNro: d.DOCNROINT || d.COMPROBANTE || '',
                fecha: d.FECHA || d.FECHACOMPROBANTE || '',
                condicionPago: d.CONDICIONPAGO || '',
                moneda: d.MONEDA || 'Pesos',
                estado: d.ESTADO || 'Activa',
                cae: d['CAI/CAE'] || '',
                cantidadItems: d.CANTIDADTOTALITEMS ?? 0,
                importeTotal: d.IMPORTETOTAL ?? 0,
                descripcion: d.DESCRIPCION || ''
            }));
        } catch (e) {
            console.error('[Finnegans] Error en getRemitosHojaRuta:', e.message);
            return [];
        }
    }

    /**
     * Obtiene las hojas de ruta asociadas a un envío.
     */
    async getHojasDeRuta(envioId) {
        const params = {
            PARAMEnvioId: envioId,
            PARAMWEBREPORT_Empresa: this.empresaCod
        };
        return this.executeReport(this.hojasRutaReport, params);
    }

    /**
     * Obtiene el detalle completo de una hoja de ruta.
     */
    async getDetalleHojaRuta(hojaRutaId) {
        const url = `${this.apiBase}/transaccion/${hojaRutaId}`;
        const response = await this._getWithAuthRetry(url, {});
        return response.data;
    }

    /**
     * Obtiene el detalle de un remito para la generación de COT (cabecera + ítems).
     */
    async getDetalleRemitoCOT(transaccionId, { signal } = {}) {
        const params = {
            PARAMWEBREPORT_TransaccionID: transaccionId
        };
        return this.executeReport(this.cotMasivoReport, params, { signal });
    }

    /**
     * Obtiene el PDF del remito usando el esquema de Finnegans GO (Portal de Pedidos).
     * Si Finnegans GO devuelve 404 (subtipos sin formato de impresión publicado), genera un PDF oficial con los datos del remito.
     */
    async obtenerRemitoPDF(transaccionId, docNroIntParam = '') {
        let docNroInt = String(docNroIntParam || '').trim();

        if (!docNroInt && transaccionId) {
            try {
                const detTx = await this.executeReport(this.detalleTxReport, { TransaccionID: transaccionId });
                if (Array.isArray(detTx) && detTx[0]?.IDENTIFICACIONEXTERNA) {
                    docNroInt = detTx[0].IDENTIFICACIONEXTERNA;
                }
            } catch (e) {
                console.warn('[Finnegans PDF] No se pudo resolver IDENTIFICACIONEXTERNA vía DETALLEXTRANSACCION:', e.message);
            }
        }

        // 1. Intento vía Finnegans GO (mismo flujo que dy_portal_pedidos)
        if (this.pdfAuthUrl && this.pdfClientId && this.pdfClientSecret && this.pdfReportFindUrl && this.pdfExecuteUrl && docNroInt) {
            try {
                const authResp = await axios.get(
                    `${this.pdfAuthUrl}?client_id=${encodeURIComponent(this.pdfClientId)}&secret_key=${encodeURIComponent(this.pdfClientSecret)}`,
                    { timeout: this.timeout }
                );
                const pdfToken = authResp.data?.token;
                if (pdfToken) {
                    const findResp = await axios.get(
                        `${this.pdfReportFindUrl}?identificacionExterna=${encodeURIComponent(docNroInt)}&access_token=${encodeURIComponent(pdfToken)}`,
                        { timeout: this.timeout }
                    );
                    const reportId = Array.isArray(findResp.data) ? findResp.data[0]?.reportID : null;
                    if (reportId) {
                        const pdfResp = await axios.get(
                            `${this.pdfExecuteUrl}?reportID=${encodeURIComponent(reportId)}&access_token=${encodeURIComponent(pdfToken)}`,
                            { responseType: 'arraybuffer', timeout: this.timeout }
                        );
                        const buffer = Buffer.from(pdfResp.data);
                        if (buffer.length > 0) {
                            return {
                                buffer,
                                source: 'finnegans-go',
                                filename: `${docNroInt.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`
                            };
                        }
                    }
                }
            } catch (err) {
                if (err.response?.status === 404) {
                    console.log(`[Finnegans PDF] Finnegans GO no posee reporte PDF asociado para "${docNroInt}" (404). Se generará PDF con datos del ERP.`);
                } else {
                    console.warn(`[Finnegans PDF] Error consultando Finnegans GO para "${docNroInt}":`, err.message);
                }
            }
        }

        // 2. Fallback: construir PDF desde datos reales de Finnegans (USR_ViewApiCOTMasivo + despachoVenta)
        const cotRowsRaw = await this.getDetalleRemitoCOT(transaccionId);
        const cotRows = Array.isArray(cotRowsRaw) ? cotRowsRaw : (cotRowsRaw ? [cotRowsRaw] : []);
        const despacho = docNroInt
            ? await this.query(`despachoVenta/${encodeURIComponent(docNroInt)}`).catch(() => null)
            : null;

        if (cotRows.length === 0 && !despacho) {
            const err = new Error('No se encontraron datos del remito para generar el PDF.');
            err.statusCode = 404;
            throw err;
        }

        const buffer = await this._generarPdfRemitoBuffer({
            transaccionId,
            docNroInt,
            cotRows,
            despacho
        });

        const baseName = (despacho?.NumeroDocumento || cotRows[0]?.CODIGO_DOC || docNroInt || transaccionId).toString();
        return {
            buffer,
            source: 'generated',
            filename: `Remito_${baseName.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`
        };
    }

    /**
     * Convierte montos/cantidades fijas de USR_ViewApiCOTMasivo (2 últimos dígitos decimales) a número legible.
     */
    _formatCotDecimal(rawVal) {
        if (rawVal === null || rawVal === undefined || rawVal === '') return '0,00';
        const str = String(rawVal).trim();
        if (/^\d{5,}$/.test(str)) {
            const num = Number(str) / 100;
            return num.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        }
        const parsed = parseFloat(str.replace(',', '.'));
        if (isNaN(parsed)) return str;
        return parsed.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    /**
     * Genera un documento PDF A4 con los datos completos del remito en memoria.
     */
    _generarPdfRemitoBuffer({ transaccionId, docNroInt, cotRows, despacho }) {
        return new Promise((resolve, reject) => {
            try {
                const doc = new PDFDocument({ size: 'A4', margin: 40 });
                const chunks = [];
                doc.on('data', chunk => chunks.push(chunk));
                doc.on('end', () => resolve(Buffer.concat(chunks)));
                doc.on('error', reject);

                const head = cotRows[0] || {};
                const nroComprobante = despacho?.NumeroDocumento || head.CODIGO_UNICO || head.CODIGO_DOC || docNroInt || String(transaccionId);
                const fechaRaw = head.FECHA_EMISION || despacho?.Fecha || '';
                const fechaFormateada = /^\d{8}$/.test(fechaRaw)
                    ? `${fechaRaw.substring(6, 8)}/${fechaRaw.substring(4, 6)}/${fechaRaw.substring(0, 4)}`
                    : fechaRaw;

                // Cabecera corporativa
                doc.rect(40, 40, 515, 64).fill('#0d2c5c');
                doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(18).text('DON YEYO S.A.', 56, 52);
                doc.font('Helvetica').fontSize(9).text(`CUIT: ${head.ORIGEN_CUIT || this.cuitEmpresa || '-'}  |  ${head.ORIGEN_DOMICILIO_CALLE || ''} ${head.ORIGEN_DOMICILIO_NUMERO || ''} (${head.ORIGEN_DOMICILIO_LOCALIDAD || ''})`, 56, 76);

                doc.font('Helvetica-Bold').fontSize(13).text('REMITO DE VENTA', 350, 52, { align: 'right', width: 190 });
                doc.font('Helvetica').fontSize(10).text(`${nroComprobante}`, 350, 70, { align: 'right', width: 190 });
                doc.fontSize(8).text(`Fecha: ${fechaFormateada || '-'}`, 350, 84, { align: 'right', width: 190 });

                let y = 120;

                // Información del Destinatario y Transporte
                doc.fillColor('#0d2c5c').font('Helvetica-Bold').fontSize(10).text('DATOS DEL DESTINATARIO', 40, y);
                doc.text('DATOS DEL TRANSPORTE / VIAJE', 310, y);
                y += 14;
                doc.moveTo(40, y).lineTo(555, y).strokeColor('#cbd5e1').stroke();
                y += 8;

                doc.fillColor('#1e293b').font('Helvetica').fontSize(9);
                const destLines = [
                    `Razón Social: ${head.DESTINATARIO_RAZON_SOCIAL || despacho?.Cliente || '-'}`,
                    `CUIT: ${head.DESTINATARIO_CUIT || '-'}`,
                    `Domicilio: ${(head.DESTINO_DOMICILIO_CALLE || '')} ${(head.DESTINO_DOMICILIO_NUMERO || '')}`.trim() || '-',
                    `Localidad: ${head.DESTINO_DOMICILIO_LOCALIDAD || '-'} (CP: ${head.DESTINO_DOMICILIO_CODIGOP || head.DESTINO_DOMICILIO_CODIGOPOSTAL || '-'})`,
                    `Provincia (ARBA): ${head.DESTINO_DOMICILIO_PROVINCIA || '-'}`
                ];
                const transpLines = [
                    `Doc. Interno: ${docNroInt || despacho?.IdentificacionExterna || '-'}`,
                    `Código Único COT: ${head.CODIGO_UNICO || '-'}`,
                    `CUIT Transportista: ${head.TRANSPORTISTA_CUIT || '-'}`,
                    `Patente Vehículo: ${head.PATENTE_VEHICULO || '-'}  |  Acoplado: ${head.PATENTE_ACOPLADO || '-'}`,
                    `Referencia: ${despacho?.Descripcion || '-'}`
                ];

                destLines.forEach((line, idx) => doc.text(line, 40, y + idx * 14, { width: 255 }));
                transpLines.forEach((line, idx) => doc.text(line, 310, y + idx * 14, { width: 245 }));

                y += Math.max(destLines.length, transpLines.length) * 14 + 16;

                // Tabla de Productos
                doc.fillColor('#0d2c5c').font('Helvetica-Bold').fontSize(10).text('DETALLE DE PRODUCTOS', 40, y);
                y += 16;

                doc.rect(40, y, 515, 22).fill('#f1f5f9');
                doc.fillColor('#0d2c5c').font('Helvetica-Bold').fontSize(8.5);
                doc.text('CÓDIGO', 46, y + 7, { width: 70 });
                doc.text('ARBA', 120, y + 7, { width: 55 });
                doc.text('DESCRIPCIÓN', 180, y + 7, { width: 220 });
                doc.text('CANTIDAD', 405, y + 7, { width: 65, align: 'right' });
                doc.text('UNIDAD', 478, y + 7, { width: 70 });
                y += 24;

                const items = cotRows.length > 0
                    ? cotRows.map(r => ({
                        codigo: r.PROPIO_CODIGO_PRODUCTO || '-',
                        arba: r.CODIGO_UNICO_PRODUCTO || '-',
                        descripcion: r.PROPIO_DESCRIPCION_PRODUCTO || '-',
                        cantidad: this._formatCotDecimal(r.CANTIDAD),
                        unidad: r.PROPIO_DESCRIPCION_UNIDAD_MEDIDA || 'Unidades'
                    }))
                    : (despacho?.Items || []).map(it => ({
                        codigo: it.ProductoCodigo || '-',
                        arba: '-',
                        descripcion: it.IdentificacionExterna || it.ProductoCodigo || '-',
                        cantidad: Number(it.Cantidad || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
                        unidad: 'Unidades'
                    }));

                doc.font('Helvetica').fontSize(8.5).fillColor('#1e293b');
                for (const item of items) {
                    if (y > 730) {
                        doc.addPage();
                        y = 50;
                    }
                    doc.text(String(item.codigo), 46, y + 4, { width: 70 });
                    doc.text(String(item.arba), 120, y + 4, { width: 55 });
                    doc.text(String(item.descripcion), 180, y + 4, { width: 220 });
                    doc.text(String(item.cantidad), 405, y + 4, { width: 65, align: 'right' });
                    doc.text(String(item.unidad), 478, y + 4, { width: 70 });
                    y += 20;
                    doc.moveTo(40, y).lineTo(555, y).strokeColor('#e2e8f0').stroke();
                }

                // Totales
                y += 18;
                const importeStr = head.IMPORTE
                    ? `$ ${this._formatCotDecimal(head.IMPORTE)}`
                    : (despacho?.Items ? `$ ${despacho.Items.reduce((acc, it) => acc + (Number(it.Importe) || 0), 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '-');

                doc.rect(330, y, 225, 32).fill('#f8fafc').stroke('#cbd5e1');
                doc.fillColor('#0d2c5c').font('Helvetica-Bold').fontSize(10).text('IMPORTE NETO TOTAL:', 340, y + 10);
                doc.text(importeStr, 430, y + 10, { width: 115, align: 'right' });

                doc.fillColor('#64748b').font('Helvetica').fontSize(7.5).text(
                    `Documento generado desde Finnegans Addons (Transacción ID: ${transaccionId}) — Don Yeyo S.A.`,
                    40,
                    780,
                    { align: 'center', width: 515 }
                );

                doc.end();
            } catch (err) {
                reject(err);
            }
        });
    }

    /**
     * Convierte una cantidad/importe en formato fijo de USR_ViewApiCOTMasivo (2 decimales implícitos) o decimal normal
     * a valor numérico y representación textual limpia para carga en formularios ARBA.
     */
    parseCotCantidad(rawVal) {
        if (rawVal === null || rawVal === undefined || rawVal === '') {
            return { valor: 0, texto: '0' };
        }
        const str = String(rawVal).trim();
        let num;
        if (/^\d{5,}$/.test(str)) {
            num = Number(str) / 100;
        } else {
            num = parseFloat(str.replace(',', '.'));
        }
        if (!Number.isFinite(num)) {
            return { valor: 0, texto: str };
        }
        const texto = Number.isInteger(num) ? String(num) : num.toFixed(2);
        return { valor: num, texto };
    }

    /**
     * Consulta la ficha individual de un producto en Finnegans ERP (/api/producto/{codigo}) con caché en memoria.
     */
    async getProductoByCodigo(codigo, { signal } = {}) {
        const cleanCode = String(codigo || '').trim();
        if (!cleanCode) return null;

        if (this._productoDetalleCache.has(cleanCode)) {
            const cached = this._productoDetalleCache.get(cleanCode);
            if (Date.now() - cached.cachedAt < this.productosCacheTtlMs) {
                return cached.data;
            }
            this._productoDetalleCache.delete(cleanCode);
        }

        const data = await this.query(`producto/${encodeURIComponent(cleanCode)}`, {}, { signal });
        if (data) {
            this._productoDetalleCache.set(cleanCode, {
                data,
                cachedAt: Date.now()
            });
        }
        return data;
    }

    /**
     * Enriquece los ítems de un remito con `familiaCodigo` (ProductoFamiliaCodigo) desde GET /api/producto/{codigo},
     * ejecutando consultas en lotes concurrentes y aprovechando caché en memoria.
     */
    async enriquecerFamiliasProductos(items = [], onLog = null, { signal } = {}) {
        this._throwIfAborted(signal);
        const lista = Array.isArray(items) ? items : [];
        if (lista.length === 0) return [];

        const codigosFaltantes = Array.from(new Set(
            lista
                .filter(it => it && !String(it.familiaCodigo || '').trim())
                .map(it => String(it.codigoPropio || '').trim())
                .filter(Boolean)
        ));

        const familiaPorCodigo = new Map();
        const concurrency = Math.max(1, this.productosConcurrency || 6);

        for (let i = 0; i < codigosFaltantes.length; i += concurrency) {
            this._throwIfAborted(signal);
            const batch = codigosFaltantes.slice(i, i + concurrency);
            await Promise.all(batch.map(async (codigo) => {
                try {
                    const prod = await this.getProductoByCodigo(codigo, { signal });
                    const familia = String(prod?.ProductoFamiliaCodigo || '').trim().toUpperCase();
                    familiaPorCodigo.set(codigo, familia);
                } catch (err) {
                    if (signal?.aborted || err.code === 'ERR_CANCELED' || err.code === 'JOB_CANCELLED') {
                        const cancelErr = new Error('Proceso cancelado por el usuario.');
                        cancelErr.code = 'JOB_CANCELLED';
                        throw cancelErr;
                    }
                    const msg = `No se pudo obtener ProductoFamiliaCodigo para producto "${codigo}": ${err.message}`;
                    console.warn(`[Finnegans] ${msg}`);
                    if (typeof onLog === 'function') {
                        onLog('warn', `[Finnegans] ${msg}`);
                    }
                    familiaPorCodigo.set(codigo, '');
                }
            }));
        }

        const distribucion = {};
        const enriched = lista.map((item) => {
            if (!item) return item;
            const existente = String(item.familiaCodigo || '').trim().toUpperCase();
            const cleanCode = String(item.codigoPropio || '').trim();
            const familiaCodigo = existente || (cleanCode ? (familiaPorCodigo.get(cleanCode) || '') : '');
            const keyDist = familiaCodigo || '(SIN_FAMILIA)';
            distribucion[keyDist] = (distribucion[keyDist] || 0) + 1;
            return {
                ...item,
                familiaCodigo
            };
        });

        const distMsg = `[Finnegans] Familias resueltas para ${enriched.length} ítems (${codigosFaltantes.length} códigos únicos): ${JSON.stringify(distribucion)}`;
        console.log(distMsg);
        if (typeof onLog === 'function') {
            onLog('info', distMsg);
        }

        return enriched;
    }

    /**
     * Resuelve el código ARBA de 6 dígitos de un producto priorizando el valor ya provisto por USR_ViewApiCOTMasivo,
     * utilizando caché en memoria con TTL configurable y fallback a GET /api/producto/{codigo} (priorizando CodigoMercosur).
     */
    async resolverCodigoArbaProducto(codigoPropio, codigoDesdeVista = null) {
        const cleanPropio = String(codigoPropio || '').trim();
        const vistaDigits = String(codigoDesdeVista || '').replace(/\D/g, '').trim();

        if (vistaDigits.length >= 6) {
            const codigoArba = vistaDigits.substring(0, 6);
            if (cleanPropio) {
                const existing = this._productoArbaCache.get(cleanPropio);
                this._productoArbaCache.set(cleanPropio, {
                    codigoArba,
                    fuente: 'USR_ViewApiCOTMasivo',
                    nombreProducto: existing?.nombreProducto || null,
                    cachedAt: Date.now()
                });
            }
            return { codigoArba, fuente: 'USR_ViewApiCOTMasivo', nombreProducto: null };
        }

        if (cleanPropio && this._productoArbaCache.has(cleanPropio)) {
            const cached = this._productoArbaCache.get(cleanPropio);
            if (Date.now() - cached.cachedAt < this.productosCacheTtlMs) {
                return {
                    codigoArba: cached.codigoArba,
                    fuente: cached.fuente,
                    nombreProducto: cached.nombreProducto || null
                };
            }
            this._productoArbaCache.delete(cleanPropio);
        }

        if (cleanPropio) {
            try {
                const prod = await this.getProductoByCodigo(cleanPropio);
                if (prod) {
                    const nombreProducto = prod.Nombre ? String(prod.Nombre).trim() : null;
                    const candidatos = [
                        prod.CodigoMercosur,
                        prod.USR_CODIGO_ARBA,
                        prod.USR_CodigoArba,
                        prod.PosicionArancelariaCodigo
                    ];
                    for (const cand of candidatos) {
                        const digits = String(cand || '').replace(/\D/g, '');
                        if (digits.length >= 6) {
                            const codigoArba = digits.substring(0, 6);
                            this._productoArbaCache.set(cleanPropio, {
                                codigoArba,
                                fuente: 'api_producto_fallback',
                                nombreProducto,
                                cachedAt: Date.now()
                            });
                            return { codigoArba, fuente: 'api_producto_fallback', nombreProducto };
                        }
                    }
                    if (nombreProducto) {
                        this._productoArbaCache.set(cleanPropio, {
                            codigoArba: null,
                            fuente: 'no_encontrado',
                            nombreProducto,
                            cachedAt: Date.now()
                        });
                        return { codigoArba: null, fuente: 'no_encontrado', nombreProducto };
                    }
                }
            } catch (err) {
                console.warn(`[Finnegans] Fallback GET /producto/${cleanPropio} sin resultado:`, err.message);
            }
        }

        return { codigoArba: null, fuente: 'no_encontrado', nombreProducto: null };
    }

    /**
     * Normaliza los ítems de USR_ViewApiCOTMasivo resolviendo el código ARBA y parseando cantidades
     * para la iteración de productos en la web de ARBA, conservando los campos raw para el TXT.
     */
    async prepararItemsArbaDesdeDetalle(filasReporte = []) {
        const filas = Array.isArray(filasReporte) ? filasReporte : (filasReporte ? [filasReporte] : []);
        const items = [];

        for (let idx = 0; idx < filas.length; idx++) {
            const fila = filas[idx];
            if (!fila) continue;

            const codigoPropio = String(fila.PROPIO_CODIGO_PRODUCTO || '').trim();
            const { codigoArba, fuente, nombreProducto } = await this.resolverCodigoArbaProducto(
                codigoPropio,
                fila.CODIGO_UNICO_PRODUCTO
            );

            let descripcion = String(fila.PROPIO_DESCRIPCION_PRODUCTO || '').trim();
            if (!descripcion && nombreProducto) {
                descripcion = nombreProducto;
            } else if (!descripcion && codigoPropio) {
                try {
                    const prod = await this.getProductoByCodigo(codigoPropio);
                    if (prod?.Nombre) descripcion = String(prod.Nombre).trim();
                } catch (_) {
                    // Sin descripción adicional
                }
            }

            const cantParsed = this.parseCotCantidad(fila.CANTIDAD);
            const cantAdjParsed = this.parseCotCantidad(fila.CANTIDAD_AJUSTADA || fila.CANTIDAD);

            items.push({
                index: idx + 1,
                codigoArba: codigoArba || String(fila.CODIGO_UNICO_PRODUCTO || '').trim(),
                codigoArbaFuente: fuente,
                unidadMedida: String(fila.RENTAS_CODIGO_UNIDAD_MEDIDA || '').trim(),
                cantidad: fila.CANTIDAD,
                cantidadNumerica: cantParsed.valor,
                cantidadTexto: cantParsed.texto,
                codigoPropio,
                descripcion,
                unidadDescripcion: String(fila.PROPIO_DESCRIPCION_UNIDAD_MEDIDA || '').trim(),
                cantidadAjustada: fila.CANTIDAD_AJUSTADA,
                cantidadAjustadaNumerica: cantAdjParsed.valor,
                cantidadAjustadaTexto: cantAdjParsed.texto
            });
        }

        return items;
    }

    /**
     * Normaliza un código o nombre de provincia de Finnegans o ARBA a { finnegansCode, arbaCode, nombre }.
     */
    normalizarProvinciaDestino(codigoOArba) {
        const raw = String(codigoOArba || '').trim().toUpperCase();
        if (!raw) {
            return { finnegansCode: '', arbaCode: '', nombre: '' };
        }

        if (PROVINCIA_FINNEGANS_MAP[raw]) {
            return { finnegansCode: raw, ...PROVINCIA_FINNEGANS_MAP[raw] };
        }

        for (const [finCode, info] of Object.entries(PROVINCIA_FINNEGANS_MAP)) {
            if (info.arbaCode === raw || info.nombre === raw) {
                return { finnegansCode: finCode, ...info };
            }
        }

        const sinTildes = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        for (const [finCode, info] of Object.entries(PROVINCIA_FINNEGANS_MAP)) {
            if (info.nombre === sinTildes || info.nombre.includes(sinTildes) || sinTildes.includes(info.nombre)) {
                return { finnegansCode: finCode, ...info };
            }
        }

        return { finnegansCode: raw, arbaCode: raw.length === 1 ? raw : '', nombre: raw };
    }

    /**
     * Separa calle y altura evitando que la altura quede concatenada en el input de calle de ARBA.
     */
    separarCalleYNumero(calleRaw, numeroRaw) {
        let calle = String(calleRaw || '').replace(/\s+/g, ' ').trim();
        let numero = String(numeroRaw || '').replace(/\s+/g, ' ').trim();

        if (!numero && calle) {
            const match = calle.match(/^(.*?)\s+(\d+[A-Za-z]?)$/);
            if (match && match[1]) {
                calle = match[1].trim();
                numero = match[2].trim();
            }
        } else if (numero && calle) {
            const escaped = numero.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const trailingRe = new RegExp(`(?:\\s+|,\\s*)(?:N[°º]?\\s*)?${escaped}$`, 'i');
            calle = calle.replace(trailingRe, '').trim();
        }

        const numeroLimpio = (numero || '').replace(/[^\dA-Za-z]/g, '') || '0';
        return { calle, numero: numeroLimpio };
    }

    /**
     * Consulta la ficha del cliente en Finnegans ERP (/api/cliente/{codigo}) utilizando caché en memoria.
     */
    async getClienteByCodigo(codigo, { signal } = {}) {
        const cleanCode = String(codigo || '').trim();
        if (!cleanCode) return null;

        if (this._clienteCache.has(cleanCode)) {
            const cached = this._clienteCache.get(cleanCode);
            if (Date.now() - cached.cachedAt < this.productosCacheTtlMs) {
                return cached.data;
            }
            this._clienteCache.delete(cleanCode);
        }

        const data = await this.query(`cliente/${encodeURIComponent(cleanCode)}`, {}, { signal });
        if (data) {
            this._clienteCache.set(cleanCode, { data, cachedAt: Date.now() });
        }
        return data;
    }

    /**
     * Consulta una localidad en Finnegans ERP (/api/localidad/{codigo}) utilizando caché en memoria.
     */
    async getLocalidadByCodigo(codigo, { signal } = {}) {
        const cleanCode = String(codigo || '').trim();
        if (!cleanCode) return null;

        if (this._localidadCache.has(cleanCode)) {
            const cached = this._localidadCache.get(cleanCode);
            if (Date.now() - cached.cachedAt < this.productosCacheTtlMs) {
                return cached.data;
            }
            this._localidadCache.delete(cleanCode);
        }

        const data = await this.query(`localidad/${encodeURIComponent(cleanCode)}`, {}, { signal });
        if (data) {
            this._localidadCache.set(cleanCode, { data, cachedAt: Date.now() });
        }
        return data;
    }

    /**
     * Resuelve los datos de destinatario y su domicilio de entrega (priorizando Direcciones con Tipo === 2 en /api/cliente/{codigo}
     * y completando con la cabecera de USR_ViewApiCOTMasivo).
     */
    async resolverDestinatarioEntrega(remito = {}, cabecera = {}, { signal } = {}) {
        this._throwIfAborted(signal);
        const docNroInt = String(remito.docNroInt || cabecera.DOCNROINT || '').trim();
        let clienteCodigo = '';
        let clienteData = null;
        let dirEntrega = null;
        let localidadEntregaNombre = '';

        if (docNroInt) {
            try {
                const despacho = await this.query(`despachoVenta/${encodeURIComponent(docNroInt)}`, {}, { signal });
                clienteCodigo = String(despacho?.Cliente || '').trim();
            } catch (err) {
                if (signal?.aborted || err.code === 'ERR_CANCELED' || err.code === 'JOB_CANCELLED') {
                    const cancelErr = new Error('Proceso cancelado por el usuario.');
                    cancelErr.code = 'JOB_CANCELLED';
                    throw cancelErr;
                }
                console.warn(`[Finnegans] No se pudo consultar despachoVenta/${docNroInt}:`, err.message);
            }
        }

        if (clienteCodigo) {
            try {
                clienteData = await this.getClienteByCodigo(clienteCodigo, { signal });
                const dirs = Array.isArray(clienteData?.Direcciones) ? clienteData.Direcciones : [];
                dirEntrega =
                    dirs.find(d => Number(d.Tipo) === 2) ||
                    dirs.find(d => d.Principal === true) ||
                    dirs[0] ||
                    null;

                if (dirEntrega?.LocalidadCodigo) {
                    try {
                        const loc = await this.getLocalidadByCodigo(dirEntrega.LocalidadCodigo, { signal });
                        if (loc?.Nombre) {
                            localidadEntregaNombre = String(loc.Nombre).trim();
                        }
                    } catch (locErr) {
                        if (signal?.aborted || locErr.code === 'ERR_CANCELED' || locErr.code === 'JOB_CANCELLED') {
                            const cancelErr = new Error('Proceso cancelado por el usuario.');
                            cancelErr.code = 'JOB_CANCELLED';
                            throw cancelErr;
                        }
                        console.warn(`[Finnegans] No se pudo resolver localidad ${dirEntrega.LocalidadCodigo}:`, locErr.message);
                    }
                }
            } catch (cliErr) {
                if (signal?.aborted || cliErr.code === 'ERR_CANCELED' || cliErr.code === 'JOB_CANCELLED') {
                    const cancelErr = new Error('Proceso cancelado por el usuario.');
                    cancelErr.code = 'JOB_CANCELLED';
                    throw cancelErr;
                }
                console.warn(`[Finnegans] No se pudo consultar cliente/${clienteCodigo}:`, cliErr.message);
            }
        }

        const cuit = String(
            cabecera.DESTINATARIO_CUIT ||
            clienteData?.IdentificacionTributariaNumero ||
            ''
        ).replace(/\D/g, '').trim();

        const razonSocial = String(
            cabecera.DESTINATARIO_RAZON_SOCIAL ||
            clienteData?.RazonSocial ||
            clienteData?.Nombre ||
            remito.cliente ||
            ''
        ).trim();

        const rawProvincia = dirEntrega?.ProvinciaCodigo || cabecera.DESTINO_DOMICILIO_PROVINCIA || '';
        const provNorm = this.normalizarProvinciaDestino(rawProvincia);

        const localidadNombre = String(
            localidadEntregaNombre ||
            cabecera.DESTINO_DOMICILIO_LOCALIDAD ||
            ''
        ).trim();

        const codigoPostal = String(
            dirEntrega?.CodigoPostal ||
            cabecera.DESTINO_DOMICILIO_CODIGOP ||
            cabecera.DESTINO_DOMICILIO_CODIGOPOSTAL ||
            ''
        ).trim();

        const calleSrc = dirEntrega?.Calle || cabecera.DESTINO_DOMICILIO_CALLE || '';
        const numeroSrc = dirEntrega?.Numero || cabecera.DESTINO_DOMICILIO_NUMERO || '';
        const { calle, numero } = this.separarCalleYNumero(calleSrc, numeroSrc);

        const destinatario = {
            cuit,
            razonSocial,
            clienteCodigo,
            provinciaCodigoFinnegans: provNorm.finnegansCode,
            provinciaArbaCode: provNorm.arbaCode || String(cabecera.DESTINO_DOMICILIO_PROVINCIA || '').trim(),
            provinciaNombre: provNorm.nombre,
            localidadNombre,
            codigoPostal,
            calle,
            numero,
            fuente: dirEntrega ? `cliente:${clienteCodigo}(Tipo:${dirEntrega.Tipo})` : 'USR_ViewApiCOTMasivo'
        };

        console.log('[Finnegans] Destinatario entrega resuelto:', JSON.stringify(destinatario));
        return destinatario;
    }

    /**
     * Consulta la ficha individual de un proveedor/transportista en Finnegans (/api/proveedor/{codigo}) con caché en memoria.
     */
    async getProveedorByCodigo(codigo) {
        const cleanCode = String(codigo || '').trim();
        if (!cleanCode) return null;

        if (this._proveedorCache.has(cleanCode)) {
            const cached = this._proveedorCache.get(cleanCode);
            if (Date.now() - cached.cachedAt < this.productosCacheTtlMs) {
                return cached.data;
            }
            this._proveedorCache.delete(cleanCode);
        }

        const data = await this.query(`proveedor/${encodeURIComponent(cleanCode)}`);
        if (data) {
            this._proveedorCache.set(cleanCode, {
                data,
                cachedAt: Date.now()
            });
        }
        return data;
    }

    /**
     * Resuelve los datos fiscales de un transportista (incluyendo CUIT real desde IdentificacionTributariaNumero sin guiones).
     */
    async getDetalleTransportista(codigo) {
        const cleanCode = String(codigo || '').trim();
        if (!cleanCode) {
            return null;
        }

        if (cleanCode.toUpperCase() === 'PROPIO') {
            return {
                codigo: 'PROPIO',
                nombre: 'TRANSPORTE PROPIO',
                razonSocial: 'TRANSPORTE PROPIO',
                cuit: String(this.cuitEmpresa || '').replace(/\D/g, '').trim(),
                identificacionTributariaNumero: '',
                email: '',
                esTransportista: true
            };
        }

        const data = await this.getProveedorByCodigo(cleanCode);
        if (!data) {
            return null;
        }

        const cuitRaw = String(data.IdentificacionTributariaNumero || '').trim();
        const cuitDigits = cuitRaw.replace(/\D/g, '').trim();
        const iibbDigits = String(data.NroInscripcionIIBB || '').replace(/\D/g, '').trim();
        const codeDigits = cleanCode.replace(/\D/g, '').trim();

        const cuit = cuitDigits || (iibbDigits.length === 11 ? iibbDigits : (codeDigits.length === 11 ? codeDigits : ''));

        return {
            codigo: String(data.Codigo || cleanCode).trim(),
            nombre: String(data.Nombre || '').trim(),
            razonSocial: String(data.RazonSocial || data.Nombre || '').trim(),
            cuit,
            identificacionTributariaNumero: cuitRaw,
            email: String(data.Email || '').trim(),
            esTransportista: Boolean(data.EsTransportista)
        };
    }

    /**
     * Obtiene la lista de transportistas habilitados desde proveedores activos en Finnegans.
     * Solo pre-asigna CUIT cuando el código del maestro ya corresponde a 11 dígitos; de lo contrario se resuelve vía /api/proveedor/{codigo}.
     */
    async getTransportistas() {
        try {
            const proveedores = await this.query('proveedor/list');
            if (!Array.isArray(proveedores)) return [];

            const transportistas = proveedores
                .filter(p => p.activo === true)
                .map(p => {
                    const digits = String(p.codigo || '').replace(/\D/g, '').trim();
                    return {
                        codigo: p.codigo,
                        nombre: p.nombre,
                        razonSocial: p.nombre,
                        email: '',
                        cuit: digits.length === 11 ? digits : ''
                    };
                })
                .sort((a, b) => a.nombre.localeCompare(b.nombre));

            transportistas.unshift({
                codigo: 'PROPIO',
                nombre: 'TRANSPORTE PROPIO',
                razonSocial: 'TRANSPORTE PROPIO',
                email: '',
                cuit: String(this.cuitEmpresa || '').replace(/\D/g, '').trim()
            });

            return transportistas;
        } catch (error) {
            console.error('[Finnegans] Error en getTransportistas:', error.message);
            throw error;
        }
    }
}

module.exports = FinnegansService;
