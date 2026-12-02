const axios = require('axios');
const PDFDocument = require('pdfkit');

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

        // Finnegans GO PDF API
        this.pdfAuthUrl = process.env.FG_PDF_AUTH || '';
        this.pdfClientId = process.env.FG_PDF_AUTH_CLIENTID || '';
        this.pdfClientSecret = process.env.FG_PDF_AUTH_CLIENTSECRET || '';
        this.pdfReportFindUrl = process.env.FG_REPORT_ID || '';
        this.pdfExecuteUrl = process.env.FG_PDF || '';
        this.cuitEmpresa = process.env.ARBA_CUIT_EMPRESA || '';

        this._accessToken = null;
        this._tokenExpiry = null;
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
     * Obtiene y cachea el Access Token OAuth2 (client_credentials).
     */
    async _getAccessToken() {
        if (this._accessToken && this._tokenExpiry && Date.now() < this._tokenExpiry - 60000) {
            return this._accessToken;
        }

        const params = new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: this.clientId,
            client_secret: this.clientSecret
        });

        console.log(`[Finnegans] Solicitando nuevo Access Token a: ${this.tokenUrl}`);
        const response = await axios.get(`${this.tokenUrl}?${params.toString()}`, {
            timeout: this.timeout
        });

        this._accessToken = response.data.toString().trim();
        this._tokenExpiry = Date.now() + 3600000;
        console.log('[Finnegans] Token obtenido exitosamente.');
        return this._accessToken;
    }

    /**
     * Ejecuta un reporte de Finnegans con los parámetros dados.
     */
    async executeReport(reportName, params = {}) {
        const token = await this._getAccessToken();
        const url = `${this.apiBase}/reports/${reportName}`;

        const queryParams = {
            ACCESS_TOKEN: token,
            ...params
        };

        this._logCurl(url, queryParams);

        const response = await axios.get(url, {
            params: queryParams,
            timeout: this.timeout
        });

        return response.data;
    }

    /**
     * Consulta genérica a un endpoint REST de Finnegans.
     */
    async query(endpoint, params = {}) {
        const token = await this._getAccessToken();
        const url = `${this.apiBase}/${endpoint}`;

        const queryParams = { ACCESS_TOKEN: token, ...params };
        this._logCurl(url, queryParams);

        const response = await axios.get(url, {
            params: queryParams,
            timeout: this.timeout
        });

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
        const token = await this._getAccessToken();
        const url = `${this.apiBase}/transaccion/${hojaRutaId}`;
        const queryParams = { ACCESS_TOKEN: token };
        this._logCurl(url, queryParams);

        const response = await axios.get(url, {
            params: queryParams,
            timeout: this.timeout
        });
        return response.data;
    }

    /**
     * Obtiene el detalle de un remito para la generación de COT (cabecera + ítems).
     */
    async getDetalleRemitoCOT(transaccionId) {
        const params = {
            PARAMWEBREPORT_TransaccionID: transaccionId
        };
        return this.executeReport(this.cotMasivoReport, params);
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
     * Obtiene la lista de transportistas habilitados desde proveedores activos en Finnegans.
     */
    async getTransportistas() {
        try {
            const proveedores = await this.query('proveedor/list');
            if (!Array.isArray(proveedores)) return [];

            const transportistas = proveedores
                .filter(p => p.activo === true)
                .map(p => ({
                    codigo: p.codigo,
                    nombre: p.nombre,
                    razonSocial: p.nombre,
                    email: '',
                    cuit: String(p.codigo || '').replace(/-/g, '').trim()
                }))
                .sort((a, b) => a.nombre.localeCompare(b.nombre));

            transportistas.unshift({
                codigo: 'PROPIO',
                nombre: 'TRANSPORTE PROPIO',
                razonSocial: 'TRANSPORTE PROPIO',
                email: '',
                cuit: (process.env.ARBA_CUIT_EMPRESA || '').replace(/-/g, '').trim()
            });

            return transportistas;
        } catch (error) {
            console.error('[Finnegans] Error en getTransportistas:', error.message);
            throw error;
        }
    }
}

module.exports = FinnegansService;
