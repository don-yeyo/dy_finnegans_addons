const express = require('express');
const router = express.Router();
const {
    iniciarRegeneracionLote,
    cancelarRegeneracionLote,
    obtenerEstadoLote,
    regenerarCOT,
    previewCOT
} = require('../controllers/cotController');
const { requireAuth, requireCOTPermission } = require('../middleware/authMiddleware');

// Todas las rutas del módulo COT requieren sesión Microsoft 365 válida y estar en COT_AUTHORIZED_EMAILS
router.use(requireAuth, requireCOTPermission);

// Iniciar lote de regeneración en segundo plano (Playwright + resumen por email)
router.post('/regenerar-lote', iniciarRegeneracionLote);

// Cancelar inmediatamente un lote en curso
router.post('/regenerar-lote/:jobId/cancelar', cancelarRegeneracionLote);

// Consultar progreso en vivo del lote
router.get('/regenerar-lote/:jobId', obtenerEstadoLote);

// Regenerar COT individual (compatibilidad)
router.post('/regenerar', regenerarCOT);

// Preview del archivo COT (sin enviar)
router.post('/preview', previewCOT);

module.exports = router;
