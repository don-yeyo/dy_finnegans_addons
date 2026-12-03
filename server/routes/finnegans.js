const express = require('express');
const router = express.Router();
const {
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
} = require('../controllers/finnegansController');
const { requireAuth, requireCOTPermission } = require('../middleware/authMiddleware');

// Todas las rutas de Finnegans requieren sesión corporativa válida y permiso COT
router.use(requireAuth, requireCOTPermission);

// Lista de transportistas habilitados
router.get('/transportistas', getTransportistas);

// Detalle y CUIT real (IdentificacionTributariaNumero) de un transportista/proveedor
router.get('/transportistas/:codigo', getDetalleTransportista);

// Buscar viaje (Hoja de Ruta) y remitos asociados a partir de un nro de remito
router.get('/remitos/buscar-viaje', buscarViajePorRemito);

// Obtener PDF de un remito
router.get('/remitos/:id/pdf', descargarRemitoPDF);

// Detalle extendido para COT
router.get('/remitos/:id/detalle-cot', getDetalleRemitoCOT);

// Buscar hojas por rango de días
router.get('/hojas-ruta/rango', buscarHojasRutaRango);

// Obtener remitos asociados a una hoja
router.get('/hojas-ruta/:id/remitos', getRemitosHojaRuta);

// Buscar envíos por número o rango de fechas
router.get('/envios', buscarEnvios);

// Obtener hojas de ruta de un envío
router.get('/envios/:id/hojas-ruta', getHojasRuta);

// Detalle de una hoja de ruta específica
router.get('/hojas-ruta/:id', getDetalleHojaRuta);

module.exports = router;
