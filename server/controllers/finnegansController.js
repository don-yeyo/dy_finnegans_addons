const FinnegansService = require('../services/finnegansService');
const finnegans = new FinnegansService();

/**
 * Busca el viaje (Hoja de Ruta) y todos sus remitos a partir del número de uno de los remitos.
 * GET /api/finnegans/remitos/buscar-viaje?numero=...
 */
const buscarViajePorRemito = async (req, res) => {
    try {
        const { numero } = req.query;
        if (!numero || !String(numero).trim()) {
            return res.status(400).json({ error: 'Debe ingresar el número de remito.' });
        }

        const resultado = await finnegans.buscarViajePorRemito(numero);
        res.json(resultado);
    } catch (error) {
        const status = error.statusCode || 500;
        console.error(`[Finnegans] Error buscando viaje por remito (${status}):`, error.message);
        res.status(status).json({ error: error.message || 'Error buscando el viaje del remito.' });
    }
};

/**
 * Obtiene y transmite el PDF de un remito (Finnegans GO o generación oficial de respaldo).
 * GET /api/finnegans/remitos/:id/pdf?docNroInt=...
 */
const descargarRemitoPDF = async (req, res) => {
    try {
        const { id } = req.params;
        const { docNroInt } = req.query;

        if (!id) {
            return res.status(400).json({ error: 'ID de remito requerido.' });
        }

        const { buffer, filename, source } = await finnegans.obtenerRemitoPDF(id, docNroInt);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
        res.setHeader('X-PDF-Source', source);
        res.send(buffer);
    } catch (error) {
        const status = error.statusCode || 500;
        console.error(`[Finnegans] Error obteniendo PDF del remito ${req.params.id}:`, error.message);
        res.status(status).json({ error: error.message || 'Error obteniendo el PDF del remito.' });
    }
};

/**
 * Buscar hojas de ruta en un rango de días.
 * GET /api/finnegans/hojas-ruta/rango?dias=5
 */
const buscarHojasRutaRango = async (req, res) => {
    try {
        const dias = parseInt(req.query.dias, 10) || 5;
        const resultados = await finnegans.buscarHojasRutaRango(dias);
        res.json(resultados);
    } catch (error) {
        console.error('[Finnegans] Error buscando hojas por rango:', error.message);
        res.status(500).json({ error: 'Error buscando hojas de ruta.' });
    }
};

/**
 * Obtener remitos de una hoja de ruta.
 * GET /api/finnegans/hojas-ruta/:id/remitos
 */
const getRemitosHojaRuta = async (req, res) => {
    try {
        const { id } = req.params;
        const { fecha } = req.query;
        const remitos = await finnegans.getRemitosHojaRuta(id, fecha);
        res.json(remitos);
    } catch (error) {
        console.error('[Finnegans] Error obteniendo remitos de HR:', error.message);
        res.status(500).json({ error: 'Error obteniendo remitos vinculados.' });
    }
};

/**
 * Buscar envíos en Finnegans.
 */
const buscarEnvios = async (req, res) => {
    try {
        const { numero, fechaDesde, fechaHasta } = req.query;
        const resultados = await finnegans.buscarEnvios({ numero, fechaDesde, fechaHasta });
        res.json(resultados);
    } catch (error) {
        console.error('[Finnegans] Error buscando envíos:', error.message);
        res.status(500).json({ error: 'Error consultando envíos.' });
    }
};

/**
 * Obtener hojas de ruta de un envío.
 * GET /api/finnegans/envios/:id/hojas-ruta
 */
const getHojasRuta = async (req, res) => {
    try {
        const { id } = req.params;
        if (!id) {
            return res.status(400).json({ error: 'ID de envío requerido.' });
        }
        const hojasRuta = await finnegans.getHojasDeRuta(id);
        res.json(hojasRuta);
    } catch (error) {
        console.error('[Finnegans] Error obteniendo hojas de ruta:', error.message);
        res.status(500).json({ error: 'Error obteniendo hojas de ruta.' });
    }
};

/**
 * Obtener detalle de una hoja de ruta.
 * GET /api/finnegans/hojas-ruta/:id
 */
const getDetalleHojaRuta = async (req, res) => {
    try {
        const { id } = req.params;
        if (!id) {
            return res.status(400).json({ error: 'ID de hoja de ruta requerido.' });
        }
        const detalle = await finnegans.getDetalleHojaRuta(id);
        res.json(detalle);
    } catch (error) {
        console.error('[Finnegans] Error obteniendo detalle de hoja de ruta:', error.message);
        res.status(500).json({ error: 'Error obteniendo detalle de hoja de ruta.' });
    }
};

/**
 * Obtener detalle de remito para COT.
 * GET /api/finnegans/remitos/:id/detalle-cot
 */
const getDetalleRemitoCOT = async (req, res) => {
    const { id } = req.params;
    try {
        const detalle = await finnegans.getDetalleRemitoCOT(id);
        res.json(detalle);
    } catch (error) {
        console.error(`[Finnegans] Error obteniendo detalle de remito ${id}:`, error.message);
        res.status(500).json({ error: 'Error obteniendo detalle de remito de Finnegans.' });
    }
};

/**
 * Obtener lista de transportistas habilitados.
 * GET /api/finnegans/transportistas
 */
const getTransportistas = async (req, res) => {
    try {
        const transportistas = await finnegans.getTransportistas();
        res.json(transportistas);
    } catch (error) {
        console.error('[Finnegans] Error obteniendo transportistas:', error.message);
        res.status(500).json({ error: 'Error obteniendo lista de transportistas.' });
    }
};

/**
 * Obtener detalle y CUIT real de un transportista/proveedor desde /api/proveedor/{codigo}.
 * GET /api/finnegans/transportistas/:codigo
 */
const getDetalleTransportista = async (req, res) => {
    const { codigo } = req.params;
    try {
        if (!codigo || !String(codigo).trim()) {
            return res.status(400).json({ error: 'Código de transportista requerido.' });
        }
        const detalle = await finnegans.getDetalleTransportista(codigo);
        if (!detalle) {
            return res.status(404).json({ error: `No se encontró el transportista "${codigo}" en Finnegans.` });
        }
        res.json(detalle);
    } catch (error) {
        const status = error.response?.status || error.statusCode || 500;
        console.error(`[Finnegans] Error obteniendo detalle de transportista ${codigo}:`, error.message);
        res.status(status === 404 ? 404 : 500).json({ error: 'Error obteniendo CUIT del transportista en Finnegans.' });
    }
};

module.exports = {
    buscarViajePorRemito,
    descargarRemitoPDF,
    buscarEnvios,
    getHojasRuta,
    getDetalleHojaRuta,
    buscarHojasRutaRango,
    getRemitosHojaRuta,
    getDetalleRemitoCOT,
    getTransportistas,
    getDetalleTransportista
};
