const express = require('express');
const router = express.Router();
const {
    crearJob,
    listarJobs,
    obtenerJob,
    obtenerLogsJob,
    cancelarJob,
    reintentarJob
} = require('../controllers/jobsController');
const { requireAuth, requireCOTPermission } = require('../middleware/authMiddleware');

router.use(requireAuth, requireCOTPermission);

router.post('/', crearJob);
router.get('/', listarJobs);
router.get('/:jobId', obtenerJob);
router.get('/:jobId/logs', obtenerLogsJob);
router.post('/:jobId/cancel', cancelarJob);
router.post('/:jobId/retry', reintentarJob);

module.exports = router;
