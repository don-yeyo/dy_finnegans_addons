const crypto = require('crypto');
const {
    JOB_STATUSES,
    TERMINAL_JOB_STATUSES,
    ITEM_STATUSES,
    DEFAULT_STALE_MS,
    getJobRepository
} = require('../repositories/jobRepository');
const { parseEmailList } = require('../middleware/authMiddleware');
const { normalizeTransporte, validarDatosTransporte } = require('../utils/cotValidation');

const RETRYABLE_JOB_STATUSES = new Set([
    JOB_STATUSES.COMPLETED_WITH_ERRORS,
    JOB_STATUSES.FAILED,
    JOB_STATUSES.CANCELLED
]);

function setNoCacheHeaders(res) {
    if (typeof res.setHeader === 'function') {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
    }
}

function isUserAdmin(user) {
    if (!user?.email) return false;
    const admins = parseEmailList(process.env.COT_ADMIN_EMAILS || '');
    return admins.includes(String(user.email).trim().toLowerCase());
}

function isJobOwnerOrAdmin(user, job) {
    if (!user?.email || !job) return false;
    if (isUserAdmin(user)) return true;
    return String(job.createdByEmail || '').trim().toLowerCase() === String(user.email).trim().toLowerCase();
}

function formatJobResponse(job) {
    if (!job) return null;
    return {
        jobId: job.jobId,
        parentJobId: job.parentJobId || null,
        status: job.status,
        percent: job.percent ?? 0,
        currentStepDescription: job.currentStepDescription || '',
        currentRemitoIndex: job.currentRemitoIndex ?? 0,
        totalRemitos: job.totalRemitos ?? 0,
        processedCount: job.processedCount ?? 0,
        successCount: job.successCount ?? 0,
        errorCount: job.errorCount ?? 0,
        cancelledCount: job.cancelledCount ?? 0,
        uncertainCount: job.uncertainCount ?? 0,
        createdByEmail: job.createdByEmail,
        createdByName: job.createdByName,
        hojaRutaNro: job.hojaRutaNro,
        hojaRuta: job.hojaRuta,
        transporte: job.transporte,
        cancelled: Boolean(job.cancelled),
        cancelRequestedAt: job.cancelRequestedAt || null,
        cancelledBy: job.cancelledBy || null,
        cancelledAtStep: job.cancelledAtStep || null,
        workerId: job.workerId || null,
        heartbeatAt: job.heartbeatAt || null,
        isStale: Boolean(job.isStale),
        startedAt: job.startedAt || null,
        finishedAt: job.finishedAt || null,
        createdAt: job.createdAt || null,
        updatedAt: job.updatedAt || null,
        results: Array.isArray(job.results) ? job.results.map(item => ({
            id: item.id,
            itemIndex: item.itemIndex,
            remitoId: item.remitoId,
            comprobante: item.comprobante,
            docNroInt: item.docNroInt,
            cliente: item.cliente,
            importeTotal: item.importeTotal,
            cantidadProductos: item.cantidadProductos,
            status: item.status,
            pending: Boolean(item.pending),
            success: Boolean(item.success),
            nroCOT: item.nroCOT || null,
            errorCode: item.errorCode || null,
            error: item.error || null,
            requiresVerification: Boolean(item.requiresVerification),
            attempts: item.attempts || 0,
            startedAt: item.startedAt || null,
            finishedAt: item.finishedAt || null
        })) : [],
        emailSummary: job.emailSummary || { sent: false, recipients: [], error: null },
        error: job.error || null
    };
}

/**
 * POST /api/jobs
 * Crea un nuevo trabajo persistente en estado pending para ser ejecutado por el Worker Playwright.
 */
const crearJob = async (req, res) => {
    try {
        const { hojaRuta = {}, transporte = {}, remitos = [], humanSimulation } = req.body || {};

        if (!Array.isArray(remitos) || remitos.length === 0) {
            return res.status(400).json({ error: 'Debe seleccionar al menos un remito para regenerar.' });
        }

        const missingId = remitos.some(r => r === null || r === undefined || !String(r.id || '').trim());
        if (missingId) {
            return res.status(400).json({ error: 'Cada remito debe incluir un identificador id válido.' });
        }

        const normTransporte = normalizeTransporte(transporte);
        const erroresValidacion = validarDatosTransporte(normTransporte);
        if (erroresValidacion.length > 0) {
            return res.status(400).json({
                error: `Datos de transporte inválidos: ${erroresValidacion.join('. ')}.`
            });
        }

        const repo = getJobRepository();
        const remitoIds = remitos.map(r => String(r.id));
        const duplicates = await repo.findActiveDuplicateRemitos(remitoIds);
        if (duplicates.length > 0) {
            const lista = duplicates.map(d => `${d.comprobante || d.remitoId} (job ${d.jobId})`).join(', ');
            return res.status(409).json({
                error: `Ya existe un proceso activo para alguno(s) de los remitos seleccionados: ${lista}.`,
                duplicates
            });
        }

        const jobId = crypto.randomUUID();
        const created = await repo.createJob({
            jobId,
            createdBy: {
                email: req.user?.email,
                name: req.user?.name
            },
            hojaRuta,
            transporte: normTransporte,
            remitos,
            options: {
                humanSimulation: typeof humanSimulation === 'boolean'
                    ? humanSimulation
                    : (process.env.ARBA_PLAYWRIGHT_HUMAN_SIMULATION === 'true')
            }
        });

        await repo.appendLog(jobId, {
            level: 'INFO',
            step: 'QUEUE',
            message: `Trabajo creado por ${req.user?.email} con ${remitos.length} remito(s). Transporte: ${normTransporte.razonSocialTransportista} (${normTransporte.patente}).`
        });

        return res.status(202).json(formatJobResponse(created));
    } catch (err) {
        console.error('[JobsAPI] Error creando job:', err.message);
        return res.status(500).json({ error: 'No se pudo crear el trabajo de regeneración.' });
    }
};

/**
 * GET /api/jobs
 * Lista los trabajos recientes autorizados para el usuario autenticado (o todos si es admin).
 */
const listarJobs = async (req, res) => {
    try {
        setNoCacheHeaders(res);
        const repo = getJobRepository();
        const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
        const jobs = await repo.listJobs({
            createdByEmail: req.user?.email,
            isAdmin: isUserAdmin(req.user),
            limit
        });
        return res.json({
            jobs: jobs.map(formatJobResponse)
        });
    } catch (err) {
        console.error('[JobsAPI] Error listando jobs:', err.message);
        return res.status(500).json({ error: 'No se pudo consultar el historial de trabajos.' });
    }
};

/**
 * GET /api/jobs/:jobId
 * Devuelve el estado actual, progreso, métricas y resultados por remito de un job.
 */
const obtenerJob = async (req, res) => {
    try {
        setNoCacheHeaders(res);
        const { jobId } = req.params;
        const repo = getJobRepository();
        const job = await repo.getJobById(jobId);

        if (!job) {
            return res.status(404).json({ error: 'Trabajo no encontrado.' });
        }
        if (!isJobOwnerOrAdmin(req.user, job)) {
            return res.status(403).json({ error: 'No tiene permisos para consultar este trabajo.' });
        }

        return res.json(formatJobResponse(job));
    } catch (err) {
        console.error('[JobsAPI] Error consultando job:', err.message);
        return res.status(500).json({ error: 'No se pudo consultar el estado del trabajo.' });
    }
};

/**
 * GET /api/jobs/:jobId/logs
 * Devuelve logs cronológicos persistidos en base de datos, con paginación incremental ?afterId=.
 */
const obtenerLogsJob = async (req, res) => {
    try {
        setNoCacheHeaders(res);
        const { jobId } = req.params;
        const repo = getJobRepository();
        const job = await repo.getJobById(jobId);

        if (!job) {
            return res.status(404).json({ error: 'Trabajo no encontrado.' });
        }
        if (!isJobOwnerOrAdmin(req.user, job)) {
            return res.status(403).json({ error: 'No tiene permisos para consultar los logs de este trabajo.' });
        }

        const afterId = Math.max(0, parseInt(req.query.afterId, 10) || 0);
        const limit = Math.min(2000, Math.max(1, parseInt(req.query.limit, 10) || 500));
        const { logs, lastId, hasMore } = await repo.getLogs(jobId, { afterId, limit });

        return res.json({
            jobId,
            logs,
            lastId,
            hasMore
        });
    } catch (err) {
        console.error('[JobsAPI] Error consultando logs:', err.message);
        return res.status(500).json({ error: 'No se pudieron consultar los logs del trabajo.' });
    }
};

/**
 * POST /api/jobs/:jobId/cancel
 * Solicita la cancelación real y cooperativa de un job pending o running.
 */
const cancelarJob = async (req, res) => {
    try {
        setNoCacheHeaders(res);
        const { jobId } = req.params;
        const repo = getJobRepository();
        const existing = await repo.getJobById(jobId);

        if (!existing) {
            return res.status(404).json({ error: 'Trabajo no encontrado.' });
        }
        if (!isJobOwnerOrAdmin(req.user, existing)) {
            return res.status(403).json({ error: 'No tiene permisos para cancelar este trabajo.' });
        }

        const staleThresholdMs = parseInt(process.env.COT_JOB_STALE_MS, 10) || DEFAULT_STALE_MS;
        const result = await repo.requestCancel(jobId, {
            cancelledBy: req.user?.email || 'usuario',
            staleThresholdMs
        });

        if (!result) {
            return res.status(404).json({ error: 'Trabajo no encontrado.' });
        }

        if (!result.alreadyFinished) {
            const msg = result.immediate
                ? `Cancelación ejecutada inmediatamente por ${req.user?.email}${result.staleClosed ? ' (worker sin heartbeat)' : ''}.`
                : `Cancelación solicitada por ${req.user?.email} en "${existing.currentStepDescription}".`;
            await repo.appendLog(jobId, {
                level: 'WARNING',
                step: 'CANCEL',
                message: msg
            });
        }

        const statusCode = result.alreadyFinished || result.immediate ? 200 : 202;
        return res.status(statusCode).json({
            ...formatJobResponse(result.job),
            alreadyFinished: Boolean(result.alreadyFinished),
            immediate: Boolean(result.immediate)
        });
    } catch (err) {
        console.error('[JobsAPI] Error solicitando cancelación:', err.message);
        return res.status(500).json({ error: 'No se pudo solicitar la cancelación del trabajo.' });
    }
};

/**
 * POST /api/jobs/:jobId/retry
 * Crea un nuevo trabajo únicamente para los remitos fallidos/cancelados/omitidos elegibles.
 * Por seguridad, nunca reintenta ítems ya exitosos ni ítems inciertos (salvo includeUncertain: true explícito).
 */
const reintentarJob = async (req, res) => {
    try {
        const { jobId } = req.params;
        const { remitoIds = null, includeUncertain = false } = req.body || {};
        const repo = getJobRepository();
        const existing = await repo.getJobById(jobId);

        if (!existing) {
            return res.status(404).json({ error: 'Trabajo no encontrado.' });
        }
        if (!isJobOwnerOrAdmin(req.user, existing)) {
            return res.status(403).json({ error: 'No tiene permisos para reintentar este trabajo.' });
        }

        if (!TERMINAL_JOB_STATUSES.has(existing.status)) {
            return res.status(409).json({
                error: `El trabajo aún se encuentra activo (${existing.status}) y no puede reintentarse todavía.`
            });
        }

        if (!RETRYABLE_JOB_STATUSES.has(existing.status)) {
            return res.status(400).json({
                error: 'El trabajo finalizó completamente sin errores ni remitos pendientes de reintento.'
            });
        }

        const filterSet = Array.isArray(remitoIds) && remitoIds.length > 0
            ? new Set(remitoIds.map(String))
            : null;

        const eligibleItems = (existing.results || []).filter((item) => {
            if (filterSet && !filterSet.has(String(item.remitoId))) return false;
            if (item.status === ITEM_STATUSES.SUCCESS) return false;
            if (item.status === ITEM_STATUSES.UNCERTAIN || item.requiresVerification) {
                return Boolean(includeUncertain);
            }
            return (
                item.status === ITEM_STATUSES.ERROR ||
                item.status === ITEM_STATUSES.CANCELLED ||
                item.status === ITEM_STATUSES.SKIPPED ||
                item.status === ITEM_STATUSES.PENDING
            );
        });

        if (eligibleItems.length === 0) {
            return res.status(400).json({
                error: 'No hay remitos elegibles para reintentar (los ítems con estado incierto requieren verificación manual o includeUncertain=true).'
            });
        }

        const duplicates = await repo.findActiveDuplicateRemitos(eligibleItems.map(i => String(i.remitoId)));
        if (duplicates.length > 0) {
            return res.status(409).json({
                error: 'Alguno de los remitos seleccionados ya tiene otro trabajo activo en curso.',
                duplicates
            });
        }

        const remitosToRetry = eligibleItems.map(item => (
            item.remito && item.remito.id
                ? item.remito
                : {
                    id: item.remitoId,
                    comprobante: item.comprobante,
                    docNroInt: item.docNroInt,
                    cliente: item.cliente,
                    importeTotal: item.importeTotal,
                    cantidadItems: item.cantidadProductos
                }
        ));

        const newJobId = crypto.randomUUID();
        const created = await repo.createJob({
            jobId: newJobId,
            parentJobId: jobId,
            createdBy: {
                email: req.user?.email,
                name: req.user?.name
            },
            hojaRuta: existing.hojaRuta || {},
            transporte: existing.transporte || {},
            remitos: remitosToRetry,
            options: existing.options || {
                humanSimulation: process.env.ARBA_PLAYWRIGHT_HUMAN_SIMULATION === 'true'
            }
        });

        await repo.appendLog(newJobId, {
            level: 'INFO',
            step: 'RETRY',
            message: `Trabajo de reintento creado desde job ${jobId} por ${req.user?.email} (${remitosToRetry.length} remito(s)).`
        });
        await repo.appendLog(jobId, {
            level: 'INFO',
            step: 'RETRY',
            message: `Se generó el trabajo de reintento ${newJobId} con ${remitosToRetry.length} remito(s).`
        });

        return res.status(202).json(formatJobResponse(created));
    } catch (err) {
        console.error('[JobsAPI] Error reintentando job:', err.message);
        return res.status(500).json({ error: 'No se pudo generar el reintento del trabajo.' });
    }
};

module.exports = {
    crearJob,
    listarJobs,
    obtenerJob,
    obtenerLogsJob,
    cancelarJob,
    reintentarJob,
    formatJobResponse,
    isJobOwnerOrAdmin
};
