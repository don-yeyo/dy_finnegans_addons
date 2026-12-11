const mysqlPool = require('../db/mysqlPool');

const JOB_STATUSES = Object.freeze({
    PENDING: 'pending',
    RUNNING: 'running',
    CANCELLING: 'cancelling',
    CANCELLED: 'cancelled',
    COMPLETED: 'completed',
    COMPLETED_WITH_ERRORS: 'completed_with_errors',
    FAILED: 'failed'
});

const TERMINAL_JOB_STATUSES = new Set([
    JOB_STATUSES.CANCELLED,
    JOB_STATUSES.COMPLETED,
    JOB_STATUSES.COMPLETED_WITH_ERRORS,
    JOB_STATUSES.FAILED
]);

const ACTIVE_JOB_STATUSES = [
    JOB_STATUSES.PENDING,
    JOB_STATUSES.RUNNING,
    JOB_STATUSES.CANCELLING
];

const ITEM_STATUSES = Object.freeze({
    PENDING: 'pending',
    PROCESSING: 'processing',
    SUCCESS: 'success',
    ERROR: 'error',
    CANCELLED: 'cancelled',
    SKIPPED: 'skipped',
    UNCERTAIN: 'uncertain'
});

const LOG_LEVELS = new Set(['INFO', 'SUCCESS', 'WARNING', 'ERROR']);

const DEFAULT_STALE_MS = 90000;

let repositoryOverrideForTests = null;
let sharedRepository = null;
let sharedRepositoryDriver = null;

/**
 * Sanitiza texto de log para evitar filtrar secretos, tokens Bearer o cookies en la persistencia.
 */
function sanitizeLogMessage(raw) {
    return String(raw ?? '')
        .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
        .replace(/(ACCESS_TOKEN|token|password|clave_?cit|secret|cookie)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
        .slice(0, 4000);
}

/**
 * Normaliza el nivel de log hacia el conjunto estándar INFO | SUCCESS | WARNING | ERROR.
 */
function normalizeLogLevel(level) {
    const up = String(level || 'INFO').trim().toUpperCase();
    if (up === 'WARN') return 'WARNING';
    if (up === 'PROGRESS') return 'INFO';
    return LOG_LEVELS.has(up) ? up : 'INFO';
}

function safeJsonParse(raw, fallback = null) {
    if (raw === null || raw === undefined || raw === '') return fallback;
    if (typeof raw === 'object') return raw;
    try {
        return JSON.parse(raw);
    } catch (_) {
        return fallback;
    }
}

function safeJsonStringify(val) {
    if (val === undefined || val === null) return null;
    return JSON.stringify(val);
}

function toIsoOrNull(val) {
    if (!val) return null;
    if (val instanceof Date) return val.toISOString();
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function computeCountersFromItems(items = []) {
    let processedCount = 0;
    let successCount = 0;
    let errorCount = 0;
    let cancelledCount = 0;
    let uncertainCount = 0;

    for (const item of items) {
        if (item.status !== ITEM_STATUSES.PENDING && item.status !== ITEM_STATUSES.PROCESSING) {
            processedCount++;
        }
        if (item.status === ITEM_STATUSES.SUCCESS) successCount++;
        else if (item.status === ITEM_STATUSES.ERROR) errorCount++;
        else if (item.status === ITEM_STATUSES.CANCELLED || item.status === ITEM_STATUSES.SKIPPED) cancelledCount++;
        else if (item.status === ITEM_STATUSES.UNCERTAIN) uncertainCount++;
    }

    return {
        processedCount,
        successCount,
        errorCount,
        cancelledCount,
        uncertainCount
    };
}

function isJobHeartbeatStale(job, staleThresholdMs = DEFAULT_STALE_MS, nowMs = Date.now()) {
    if (!job || (job.status !== JOB_STATUSES.RUNNING && job.status !== JOB_STATUSES.CANCELLING)) {
        return false;
    }
    const refIso = job.heartbeatAt || job.startedAt || job.createdAt;
    if (!refIso) return false;
    const refMs = new Date(refIso).getTime();
    if (Number.isNaN(refMs)) return false;
    return nowMs - refMs > staleThresholdMs;
}

function mapMysqlItemRow(row) {
    return {
        id: Number(row.id),
        jobId: row.job_id,
        itemIndex: Number(row.item_index),
        remitoId: row.remito_id,
        comprobante: row.comprobante || row.doc_nro_int || String(row.remito_id),
        docNroInt: row.doc_nro_int || '',
        cliente: row.cliente || '',
        importeTotal: row.importe_total !== null && row.importe_total !== undefined ? Number(row.importe_total) : null,
        cantidadProductos: row.cantidad_productos !== null && row.cantidad_productos !== undefined ? Number(row.cantidad_productos) : null,
        status: row.status,
        pending: row.status === ITEM_STATUSES.PENDING || row.status === ITEM_STATUSES.PROCESSING,
        success: row.status === ITEM_STATUSES.SUCCESS,
        nroCOT: row.nro_cot || null,
        errorCode: row.error_code || null,
        error: row.error_message || null,
        requiresVerification: Boolean(row.requires_verification),
        attempts: Number(row.attempts || 0),
        remito: safeJsonParse(row.remito_json, {}),
        resultDetail: safeJsonParse(row.result_detail_json, null),
        startedAt: toIsoOrNull(row.started_at),
        finishedAt: toIsoOrNull(row.finished_at)
    };
}

function mapMysqlJobRow(row, itemRows = []) {
    const items = itemRows.map(mapMysqlItemRow);
    const staleThreshold = parseInt(process.env.COT_JOB_STALE_MS, 10) || DEFAULT_STALE_MS;
    const job = {
        jobId: row.job_id,
        parentJobId: row.parent_job_id || null,
        status: row.status,
        percent: Number(row.percent || 0),
        currentStepDescription: row.current_step || '',
        currentRemitoIndex: Number(row.current_item_index || 0),
        totalRemitos: Number(row.total_items || items.length || 0),
        processedCount: Number(row.processed_count || 0),
        successCount: Number(row.success_count || 0),
        errorCount: Number(row.error_count || 0),
        cancelledCount: Number(row.cancelled_count || 0),
        uncertainCount: Number(row.uncertain_count || 0),
        createdByEmail: row.created_by_email,
        createdByName: row.created_by_name || row.created_by_email,
        hojaRutaNro: row.hoja_ruta_nro || null,
        hojaRuta: safeJsonParse(row.hoja_ruta_json, {}),
        transporte: safeJsonParse(row.transporte_json, {}),
        options: safeJsonParse(row.options_json, {}),
        emailSummary: safeJsonParse(row.email_summary_json, { sent: false, recipients: [], error: null }),
        error: row.error_message || null,
        cancelled: row.status === JOB_STATUSES.CANCELLED || row.status === JOB_STATUSES.CANCELLING,
        cancelRequestedAt: toIsoOrNull(row.cancel_requested_at),
        cancelledBy: row.cancelled_by || null,
        cancelledAtStep: row.cancelled_at_step || null,
        workerId: row.worker_id || null,
        heartbeatAt: toIsoOrNull(row.heartbeat_at),
        startedAt: toIsoOrNull(row.started_at),
        finishedAt: toIsoOrNull(row.finished_at),
        createdAt: toIsoOrNull(row.created_at),
        updatedAt: toIsoOrNull(row.updated_at),
        results: items
    };
    job.isStale = isJobHeartbeatStale(job, staleThreshold);
    return job;
}

/**
 * Repositorio en memoria (para desarrollo local sin MySQL y pruebas automatizadas rápidas).
 */
class MemoryJobRepository {
    constructor() {
        this.driver = 'memory';
        this.jobs = new Map();
        this.logs = new Map();
        this.nextItemId = 1;
        this.nextLogId = 1;
    }

    async init() {
        return true;
    }

    async healthCheck() {
        return { ok: true, driver: this.driver };
    }

    async close() {
        return true;
    }

    _cloneJob(job) {
        if (!job) return null;
        const copy = JSON.parse(JSON.stringify(job));
        const staleThreshold = parseInt(process.env.COT_JOB_STALE_MS, 10) || DEFAULT_STALE_MS;
        copy.isStale = isJobHeartbeatStale(copy, staleThreshold);
        return copy;
    }

    _recalcJob(job) {
        const c = computeCountersFromItems(job.results);
        job.processedCount = c.processedCount;
        job.successCount = c.successCount;
        job.errorCount = c.errorCount;
        job.cancelledCount = c.cancelledCount;
        job.uncertainCount = c.uncertainCount;
        job.updatedAt = new Date().toISOString();
    }

    async createJob({ jobId, parentJobId = null, createdBy = {}, hojaRuta = {}, transporte = {}, remitos = [], options = {} }) {
        const nowIso = new Date().toISOString();
        const hojaRutaNro = String(hojaRuta?.DOCNROINTERNO || hojaRuta?.docNroInternal || '').trim() || null;

        const items = remitos.map((r, idx) => ({
            id: this.nextItemId++,
            jobId,
            itemIndex: idx,
            remitoId: String(r.id),
            comprobante: r.comprobante || r.docNroInt || String(r.id),
            docNroInt: r.docNroInt || '',
            cliente: r.cliente || '',
            importeTotal: r.importeTotal !== null && r.importeTotal !== undefined ? Number(r.importeTotal) : null,
            cantidadProductos: r.cantidadItems ?? r.cantidadProductos ?? null,
            status: ITEM_STATUSES.PENDING,
            pending: true,
            success: false,
            nroCOT: null,
            errorCode: null,
            error: null,
            requiresVerification: false,
            attempts: 0,
            remito: JSON.parse(JSON.stringify(r)),
            resultDetail: null,
            startedAt: null,
            finishedAt: null
        }));

        const job = {
            jobId,
            parentJobId,
            status: JOB_STATUSES.PENDING,
            percent: 0,
            currentStepDescription: 'Trabajo encolado. Aguardando inicio del worker...',
            currentRemitoIndex: 0,
            totalRemitos: items.length,
            processedCount: 0,
            successCount: 0,
            errorCount: 0,
            cancelledCount: 0,
            uncertainCount: 0,
            createdByEmail: String(createdBy.email || '').trim().toLowerCase(),
            createdByName: createdBy.name || createdBy.email || 'Usuario',
            hojaRutaNro,
            hojaRuta: JSON.parse(JSON.stringify(hojaRuta || {})),
            transporte: JSON.parse(JSON.stringify(transporte || {})),
            options: JSON.parse(JSON.stringify(options || {})),
            emailSummary: { sent: false, recipients: [], error: null },
            error: null,
            cancelled: false,
            cancelRequestedAt: null,
            cancelledBy: null,
            cancelledAtStep: null,
            workerId: null,
            heartbeatAt: null,
            startedAt: null,
            finishedAt: null,
            createdAt: nowIso,
            updatedAt: nowIso,
            results: items
        };

        this.jobs.set(jobId, job);
        this.logs.set(jobId, []);
        return this._cloneJob(job);
    }

    async findActiveDuplicateRemitos(remitoIds = []) {
        const wanted = new Set(remitoIds.map(String));
        const duplicates = [];
        for (const job of this.jobs.values()) {
            if (!ACTIVE_JOB_STATUSES.includes(job.status)) continue;
            for (const item of job.results) {
                if (wanted.has(String(item.remitoId)) &&
                    (item.status === ITEM_STATUSES.PENDING || item.status === ITEM_STATUSES.PROCESSING)) {
                    duplicates.push({
                        jobId: job.jobId,
                        jobStatus: job.status,
                        remitoId: item.remitoId,
                        comprobante: item.comprobante
                    });
                }
            }
        }
        return duplicates;
    }

    async getJobById(jobId) {
        return this._cloneJob(this.jobs.get(jobId) || null);
    }

    async listJobs({ createdByEmail = null, isAdmin = false, limit = 20 } = {}) {
        const normEmail = String(createdByEmail || '').trim().toLowerCase();
        const all = Array.from(this.jobs.values())
            .filter(j => isAdmin || !normEmail || j.createdByEmail === normEmail)
            .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
            .slice(0, Math.max(1, limit));
        return all.map(j => this._cloneJob(j));
    }

    async claimNextPendingJob(workerId) {
        const pending = Array.from(this.jobs.values())
            .filter(j => j.status === JOB_STATUSES.PENDING)
            .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

        if (pending.length === 0) return null;
        const job = pending[0];
        const nowIso = new Date().toISOString();
        job.status = JOB_STATUSES.RUNNING;
        job.workerId = workerId;
        job.startedAt = job.startedAt || nowIso;
        job.heartbeatAt = nowIso;
        job.updatedAt = nowIso;
        job.percent = Math.max(job.percent || 0, 1);
        job.currentStepDescription = 'Worker asignado. Iniciando ejecución...';
        return this._cloneJob(job);
    }

    async updateHeartbeat(jobId, workerId = null) {
        const job = this.jobs.get(jobId);
        if (!job || TERMINAL_JOB_STATUSES.has(job.status)) return false;
        const nowIso = new Date().toISOString();
        job.heartbeatAt = nowIso;
        job.updatedAt = nowIso;
        if (workerId) job.workerId = workerId;
        return true;
    }

    async updateJobProgress(jobId, { percent, currentStep, currentItemIndex } = {}) {
        const job = this.jobs.get(jobId);
        if (!job) return null;
        if (typeof percent === 'number' && !TERMINAL_JOB_STATUSES.has(job.status)) {
            job.percent = Math.min(100, Math.max(0, Math.round(percent)));
        }
        if (typeof currentStep === 'string') {
            job.currentStepDescription = currentStep.slice(0, 500);
        }
        if (typeof currentItemIndex === 'number') {
            job.currentRemitoIndex = currentItemIndex;
        }
        job.updatedAt = new Date().toISOString();
        return this._cloneJob(job);
    }

    async updateItem(jobId, itemIndex, patch = {}) {
        const job = this.jobs.get(jobId);
        if (!job || !job.results[itemIndex]) return null;
        const item = job.results[itemIndex];

        if (patch.status !== undefined) {
            item.status = patch.status;
            item.pending = patch.status === ITEM_STATUSES.PENDING || patch.status === ITEM_STATUSES.PROCESSING;
            item.success = patch.status === ITEM_STATUSES.SUCCESS;
        }
        if (patch.nroCOT !== undefined) item.nroCOT = patch.nroCOT;
        if (patch.errorCode !== undefined) item.errorCode = patch.errorCode;
        if (patch.error !== undefined) item.error = patch.error;
        if (patch.requiresVerification !== undefined) item.requiresVerification = Boolean(patch.requiresVerification);
        if (patch.attempts !== undefined) item.attempts = patch.attempts;
        if (patch.resultDetail !== undefined) item.resultDetail = patch.resultDetail;
        if (patch.startedAt !== undefined) item.startedAt = patch.startedAt;
        if (patch.finishedAt !== undefined) item.finishedAt = patch.finishedAt;

        this._recalcJob(job);
        return JSON.parse(JSON.stringify(item));
    }

    async markRemainingItemsSkipped(jobId, startIndex, reason = 'No procesado debido a la cancelación del proceso.') {
        const job = this.jobs.get(jobId);
        if (!job) return 0;
        const nowIso = new Date().toISOString();
        let count = 0;

        for (let i = Math.max(0, startIndex); i < job.results.length; i++) {
            const item = job.results[i];
            if (item.status === ITEM_STATUSES.PENDING) {
                item.status = ITEM_STATUSES.SKIPPED;
                item.pending = false;
                item.success = false;
                item.error = reason;
                item.finishedAt = nowIso;
                count++;
            }
        }

        this._recalcJob(job);
        return count;
    }

    async requestCancel(jobId, { cancelledBy = 'usuario', staleThresholdMs = DEFAULT_STALE_MS } = {}) {
        const job = this.jobs.get(jobId);
        if (!job) return null;

        const nowIso = new Date().toISOString();

        if (TERMINAL_JOB_STATUSES.has(job.status)) {
            return { immediate: false, alreadyFinished: true, job: this._cloneJob(job) };
        }

        if (job.status === JOB_STATUSES.PENDING) {
            job.status = JOB_STATUSES.CANCELLED;
            job.cancelled = true;
            job.cancelRequestedAt = nowIso;
            job.cancelledBy = cancelledBy;
            job.cancelledAtStep = 'En cola (antes de iniciar ejecución)';
            job.finishedAt = nowIso;
            job.currentStepDescription = 'Proceso cancelado antes de iniciar ejecución.';
            await this.markRemainingItemsSkipped(jobId, 0, 'Cancelado antes de iniciar el proceso.');
            return { immediate: true, alreadyFinished: false, job: this._cloneJob(job) };
        }

        if (isJobHeartbeatStale(job, staleThresholdMs)) {
            job.status = JOB_STATUSES.CANCELLED;
            job.cancelled = true;
            job.cancelRequestedAt = job.cancelRequestedAt || nowIso;
            job.cancelledBy = job.cancelledBy || cancelledBy;
            job.cancelledAtStep = job.cancelledAtStep || job.currentStepDescription;
            job.finishedAt = nowIso;
            job.currentStepDescription = 'Proceso cancelado (el worker no respondía).';
            for (const item of job.results) {
                if (item.status === ITEM_STATUSES.PROCESSING) {
                    item.status = ITEM_STATUSES.UNCERTAIN;
                    item.pending = false;
                    item.requiresVerification = true;
                    item.error = 'Worker sin respuesta al cancelar; verificar estado del remito en ARBA.';
                    item.finishedAt = nowIso;
                } else if (item.status === ITEM_STATUSES.PENDING) {
                    item.status = ITEM_STATUSES.SKIPPED;
                    item.pending = false;
                    item.error = 'No procesado debido a la cancelación del proceso.';
                    item.finishedAt = nowIso;
                }
            }
            this._recalcJob(job);
            return { immediate: true, alreadyFinished: false, staleClosed: true, job: this._cloneJob(job) };
        }

        if (job.status === JOB_STATUSES.CANCELLING) {
            return { immediate: false, alreadyFinished: false, job: this._cloneJob(job) };
        }

        job.status = JOB_STATUSES.CANCELLING;
        job.cancelled = true;
        job.cancelRequestedAt = nowIso;
        job.cancelledBy = cancelledBy;
        job.cancelledAtStep = job.currentStepDescription;
        job.currentStepDescription = `Cancelando ejecución en curso (${job.currentStepDescription})...`;
        job.updatedAt = nowIso;
        return { immediate: false, alreadyFinished: false, job: this._cloneJob(job) };
    }

    async isCancelRequested(jobId) {
        const job = this.jobs.get(jobId);
        if (!job) return false;
        return job.status === JOB_STATUSES.CANCELLING || job.status === JOB_STATUSES.CANCELLED;
    }

    async finalizeJob(jobId, { status, percent, currentStep, emailSummary, errorMessage, cancelledAtStep } = {}) {
        const job = this.jobs.get(jobId);
        if (!job) return null;
        const nowIso = new Date().toISOString();

        job.status = status;
        if (typeof percent === 'number') job.percent = Math.min(100, Math.max(0, Math.round(percent)));
        if (typeof currentStep === 'string') job.currentStepDescription = currentStep.slice(0, 500);
        if (emailSummary !== undefined) job.emailSummary = emailSummary;
        if (errorMessage !== undefined) job.error = errorMessage;
        if (cancelledAtStep !== undefined) job.cancelledAtStep = cancelledAtStep;
        job.cancelled = status === JOB_STATUSES.CANCELLED;
        job.finishedAt = job.finishedAt || nowIso;
        this._recalcJob(job);
        return this._cloneJob(job);
    }

    async recoverStaleJobs(staleThresholdMs = DEFAULT_STALE_MS) {
        const nowMs = Date.now();
        const recovered = [];

        for (const job of this.jobs.values()) {
            if (!isJobHeartbeatStale(job, staleThresholdMs, nowMs)) continue;

            const wasCancelling = job.status === JOB_STATUSES.CANCELLING;
            const nowIso = new Date(nowMs).toISOString();

            for (const item of job.results) {
                if (item.status === ITEM_STATUSES.PROCESSING) {
                    item.status = ITEM_STATUSES.UNCERTAIN;
                    item.pending = false;
                    item.requiresVerification = true;
                    item.error = 'Interrupción inesperada del worker mientras procesaba el remito. Verificar estado en ARBA antes de reintentar.';
                    item.finishedAt = nowIso;
                } else if (item.status === ITEM_STATUSES.PENDING) {
                    item.status = ITEM_STATUSES.SKIPPED;
                    item.pending = false;
                    item.error = 'No procesado por interrupción del worker.';
                    item.finishedAt = nowIso;
                }
            }

            job.status = wasCancelling ? JOB_STATUSES.CANCELLED : JOB_STATUSES.FAILED;
            job.error = wasCancelling
                ? null
                : 'El worker se interrumpió inesperadamente (heartbeat vencido). No se reintenta automáticamente para evitar COT duplicados.';
            job.currentStepDescription = wasCancelling
                ? 'Proceso cancelado tras reinicio del worker.'
                : job.error;
            job.finishedAt = nowIso;
            this._recalcJob(job);

            await this.appendLog(job.jobId, {
                level: wasCancelling ? 'WARNING' : 'ERROR',
                step: 'RECOVERY',
                message: job.currentStepDescription
            });

            recovered.push(job.jobId);
        }

        return recovered;
    }

    async appendLog(jobId, { itemId = null, level = 'INFO', step = null, message = '' } = {}) {
        if (!this.logs.has(jobId)) {
            this.logs.set(jobId, []);
        }
        const entry = {
            id: this.nextLogId++,
            jobId,
            itemId,
            level: normalizeLogLevel(level),
            step: step ? String(step).slice(0, 255) : null,
            message: sanitizeLogMessage(message),
            createdAt: new Date().toISOString()
        };
        this.logs.get(jobId).push(entry);
        return entry;
    }

    async getLogs(jobId, { afterId = 0, limit = 500 } = {}) {
        const list = this.logs.get(jobId) || [];
        const minId = Math.max(0, parseInt(afterId, 10) || 0);
        const maxRows = Math.min(2000, Math.max(1, parseInt(limit, 10) || 500));
        const filtered = list.filter(l => l.id > minId);
        const sliced = filtered.slice(0, maxRows);
        const lastId = sliced.length > 0 ? sliced[sliced.length - 1].id : minId;
        return {
            logs: sliced,
            lastId,
            hasMore: filtered.length > maxRows
        };
    }
}

/**
 * Repositorio persistente sobre MySQL 5.6 (esquema independiente dy_cot_automation).
 */
class MysqlJobRepository {
    constructor(poolOverride = null) {
        this.driver = 'mysql';
        this.poolOverride = poolOverride;
        this._initialized = false;
    }

    get pool() {
        return this.poolOverride || mysqlPool.getPool();
    }

    async init() {
        if (this._initialized) return true;
        await mysqlPool.initSchema(this.pool);
        this._initialized = true;
        return true;
    }

    async healthCheck() {
        await mysqlPool.healthCheck(this.pool);
        return { ok: true, driver: this.driver };
    }

    async close() {
        if (!this.poolOverride) {
            await mysqlPool.closePool();
        }
    }

    async _syncJobCounters(conn, jobId) {
        const [rows] = await conn.query('SELECT status FROM cot_job_items WHERE job_id = ?', [jobId]);
        const counters = computeCountersFromItems(rows);
        await conn.query(
            `UPDATE cot_jobs
             SET processed_count = ?, success_count = ?, error_count = ?, cancelled_count = ?, uncertain_count = ?, updated_at = UTC_TIMESTAMP()
             WHERE job_id = ?`,
            [
                counters.processedCount,
                counters.successCount,
                counters.errorCount,
                counters.cancelledCount,
                counters.uncertainCount,
                jobId
            ]
        );
        return counters;
    }

    async createJob({ jobId, parentJobId = null, createdBy = {}, hojaRuta = {}, transporte = {}, remitos = [], options = {} }) {
        await this.init();
        const conn = await this.pool.getConnection();
        const hojaRutaNro = String(hojaRuta?.DOCNROINTERNO || hojaRuta?.docNroInternal || '').trim() || null;

        try {
            await conn.beginTransaction();

            await conn.query(
                `INSERT INTO cot_jobs (
                    job_id, parent_job_id, status, percent, current_step, current_item_index,
                    total_items, processed_count, success_count, error_count, cancelled_count, uncertain_count,
                    created_by_email, created_by_name, hoja_ruta_nro, hoja_ruta_json, transporte_json,
                    options_json, email_summary_json, created_at, updated_at
                ) VALUES (?, ?, ?, 0, ?, 0, ?, 0, 0, 0, 0, 0, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
                [
                    jobId,
                    parentJobId,
                    JOB_STATUSES.PENDING,
                    'Trabajo encolado. Aguardando inicio del worker...',
                    remitos.length,
                    String(createdBy.email || '').trim().toLowerCase(),
                    String(createdBy.name || createdBy.email || 'Usuario').slice(0, 191),
                    hojaRutaNro,
                    safeJsonStringify(hojaRuta || {}),
                    safeJsonStringify(transporte || {}),
                    safeJsonStringify(options || {}),
                    safeJsonStringify({ sent: false, recipients: [], error: null })
                ]
            );

            for (let idx = 0; idx < remitos.length; idx++) {
                const r = remitos[idx];
                const importe = r.importeTotal !== null && r.importeTotal !== undefined && r.importeTotal !== ''
                    ? Number(r.importeTotal)
                    : null;
                await conn.query(
                    `INSERT INTO cot_job_items (
                        job_id, item_index, remito_id, comprobante, doc_nro_int, cliente,
                        importe_total, cantidad_productos, status, remito_json, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
                    [
                        jobId,
                        idx,
                        String(r.id),
                        String(r.comprobante || r.docNroInt || r.id).slice(0, 100),
                        String(r.docNroInt || '').slice(0, 100),
                        String(r.cliente || '').slice(0, 191),
                        Number.isFinite(importe) ? importe : null,
                        r.cantidadItems ?? r.cantidadProductos ?? null,
                        ITEM_STATUSES.PENDING,
                        safeJsonStringify(r)
                    ]
                );
            }

            await conn.commit();
        } catch (err) {
            await conn.rollback();
            throw err;
        } finally {
            conn.release();
        }

        return this.getJobById(jobId);
    }

    async findActiveDuplicateRemitos(remitoIds = []) {
        await this.init();
        if (!Array.isArray(remitoIds) || remitoIds.length === 0) return [];
        const ids = remitoIds.map(String);
        const placeholders = ids.map(() => '?').join(',');
        const [rows] = await this.pool.query(
            `SELECT j.job_id, j.status AS job_status, i.remito_id, i.comprobante
             FROM cot_job_items i
             INNER JOIN cot_jobs j ON j.job_id = i.job_id
             WHERE j.status IN ('pending', 'running', 'cancelling')
               AND i.status IN ('pending', 'processing')
               AND i.remito_id IN (${placeholders})`,
            ids
        );
        return rows.map(r => ({
            jobId: r.job_id,
            jobStatus: r.job_status,
            remitoId: r.remito_id,
            comprobante: r.comprobante
        }));
    }

    async getJobById(jobId) {
        await this.init();
        if (!jobId) return null;
        const [jobRows] = await this.pool.query('SELECT * FROM cot_jobs WHERE job_id = ?', [jobId]);
        if (!jobRows.length) return null;
        const [itemRows] = await this.pool.query(
            'SELECT * FROM cot_job_items WHERE job_id = ? ORDER BY item_index ASC',
            [jobId]
        );
        return mapMysqlJobRow(jobRows[0], itemRows);
    }

    async listJobs({ createdByEmail = null, isAdmin = false, limit = 20 } = {}) {
        await this.init();
        const maxRows = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
        const normEmail = String(createdByEmail || '').trim().toLowerCase();

        const [jobRows] = isAdmin || !normEmail
            ? await this.pool.query('SELECT * FROM cot_jobs ORDER BY created_at DESC LIMIT ?', [maxRows])
            : await this.pool.query(
                'SELECT * FROM cot_jobs WHERE created_by_email = ? ORDER BY created_at DESC LIMIT ?',
                [normEmail, maxRows]
            );

        if (!jobRows.length) return [];
        const jobIds = jobRows.map(r => r.job_id);
        const placeholders = jobIds.map(() => '?').join(',');
        const [itemRows] = await this.pool.query(
            `SELECT * FROM cot_job_items WHERE job_id IN (${placeholders}) ORDER BY item_index ASC`,
            jobIds
        );

        const itemsByJob = new Map();
        for (const item of itemRows) {
            if (!itemsByJob.has(item.job_id)) itemsByJob.set(item.job_id, []);
            itemsByJob.get(item.job_id).push(item);
        }

        return jobRows.map(row => mapMysqlJobRow(row, itemsByJob.get(row.job_id) || []));
    }

    async claimNextPendingJob(workerId) {
        await this.init();
        const conn = await this.pool.getConnection();
        let claimedJobId = null;

        try {
            await conn.beginTransaction();
            const [rows] = await conn.query(
                `SELECT job_id FROM cot_jobs
                 WHERE status = 'pending'
                 ORDER BY created_at ASC
                 LIMIT 1
                 FOR UPDATE`
            );

            if (rows.length > 0) {
                claimedJobId = rows[0].job_id;
                await conn.query(
                    `UPDATE cot_jobs
                     SET status = 'running',
                         worker_id = ?,
                         started_at = COALESCE(started_at, UTC_TIMESTAMP()),
                         heartbeat_at = UTC_TIMESTAMP(),
                         percent = GREATEST(percent, 1),
                         current_step = 'Worker asignado. Iniciando ejecución...',
                         updated_at = UTC_TIMESTAMP()
                     WHERE job_id = ? AND status = 'pending'`,
                    [String(workerId || 'worker').slice(0, 128), claimedJobId]
                );
            }

            await conn.commit();
        } catch (err) {
            await conn.rollback();
            throw err;
        } finally {
            conn.release();
        }

        if (!claimedJobId) return null;
        return this.getJobById(claimedJobId);
    }

    async updateHeartbeat(jobId, workerId = null) {
        await this.init();
        const [res] = await this.pool.query(
            `UPDATE cot_jobs
             SET heartbeat_at = UTC_TIMESTAMP(),
                 worker_id = COALESCE(?, worker_id),
                 updated_at = UTC_TIMESTAMP()
             WHERE job_id = ? AND status IN ('running', 'cancelling')`,
            [workerId ? String(workerId).slice(0, 128) : null, jobId]
        );
        return res.affectedRows > 0;
    }

    async updateJobProgress(jobId, { percent, currentStep, currentItemIndex } = {}) {
        await this.init();
        const sets = ['updated_at = UTC_TIMESTAMP()'];
        const params = [];

        if (typeof percent === 'number') {
            sets.push("percent = CASE WHEN status IN ('cancelled','completed','completed_with_errors','failed') THEN percent ELSE ? END");
            params.push(Math.min(100, Math.max(0, Math.round(percent))));
        }
        if (typeof currentStep === 'string') {
            sets.push('current_step = ?');
            params.push(currentStep.slice(0, 500));
        }
        if (typeof currentItemIndex === 'number') {
            sets.push('current_item_index = ?');
            params.push(currentItemIndex);
        }

        params.push(jobId);
        await this.pool.query(`UPDATE cot_jobs SET ${sets.join(', ')} WHERE job_id = ?`, params);
        return this.getJobById(jobId);
    }

    async updateItem(jobId, itemIndex, patch = {}) {
        await this.init();
        const conn = await this.pool.getConnection();
        try {
            await conn.beginTransaction();
            const sets = ['updated_at = UTC_TIMESTAMP()'];
            const params = [];

            if (patch.status !== undefined) {
                sets.push('status = ?');
                params.push(patch.status);
            }
            if (patch.nroCOT !== undefined) {
                sets.push('nro_cot = ?');
                params.push(patch.nroCOT ? String(patch.nroCOT).slice(0, 64) : null);
            }
            if (patch.errorCode !== undefined) {
                sets.push('error_code = ?');
                params.push(patch.errorCode ? String(patch.errorCode).slice(0, 64) : null);
            }
            if (patch.error !== undefined) {
                sets.push('error_message = ?');
                params.push(patch.error);
            }
            if (patch.requiresVerification !== undefined) {
                sets.push('requires_verification = ?');
                params.push(patch.requiresVerification ? 1 : 0);
            }
            if (patch.attempts !== undefined) {
                sets.push('attempts = ?');
                params.push(patch.attempts);
            }
            if (patch.resultDetail !== undefined) {
                sets.push('result_detail_json = ?');
                params.push(safeJsonStringify(patch.resultDetail));
            }
            if (patch.startedAt !== undefined) {
                sets.push('started_at = ?');
                params.push(patch.startedAt ? new Date(patch.startedAt) : null);
            }
            if (patch.finishedAt !== undefined) {
                sets.push('finished_at = ?');
                params.push(patch.finishedAt ? new Date(patch.finishedAt) : null);
            }

            params.push(jobId, itemIndex);
            await conn.query(
                `UPDATE cot_job_items SET ${sets.join(', ')} WHERE job_id = ? AND item_index = ?`,
                params
            );
            await this._syncJobCounters(conn, jobId);

            const [rows] = await conn.query(
                'SELECT * FROM cot_job_items WHERE job_id = ? AND item_index = ?',
                [jobId, itemIndex]
            );
            await conn.commit();
            return rows.length ? mapMysqlItemRow(rows[0]) : null;
        } catch (err) {
            await conn.rollback();
            throw err;
        } finally {
            conn.release();
        }
    }

    async markRemainingItemsSkipped(jobId, startIndex, reason = 'No procesado debido a la cancelación del proceso.') {
        await this.init();
        const conn = await this.pool.getConnection();
        try {
            await conn.beginTransaction();
            const [res] = await conn.query(
                `UPDATE cot_job_items
                 SET status = 'skipped', error_message = ?, finished_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP()
                 WHERE job_id = ? AND item_index >= ? AND status = 'pending'`,
                [reason, jobId, Math.max(0, startIndex)]
            );
            await this._syncJobCounters(conn, jobId);
            await conn.commit();
            return res.affectedRows;
        } catch (err) {
            await conn.rollback();
            throw err;
        } finally {
            conn.release();
        }
    }

    async requestCancel(jobId, { cancelledBy = 'usuario', staleThresholdMs = DEFAULT_STALE_MS } = {}) {
        await this.init();
        const conn = await this.pool.getConnection();
        let outcome = null;

        try {
            await conn.beginTransaction();
            const [rows] = await conn.query('SELECT * FROM cot_jobs WHERE job_id = ? FOR UPDATE', [jobId]);
            if (!rows.length) {
                await conn.commit();
                return null;
            }

            const jobRow = rows[0];
            if (TERMINAL_JOB_STATUSES.has(jobRow.status)) {
                await conn.commit();
                return { immediate: false, alreadyFinished: true, job: await this.getJobById(jobId) };
            }

            if (jobRow.status === JOB_STATUSES.PENDING) {
                await conn.query(
                    `UPDATE cot_jobs
                     SET status = 'cancelled',
                         cancel_requested_at = UTC_TIMESTAMP(),
                         cancelled_by = ?,
                         cancelled_at_step = 'En cola (antes de iniciar ejecución)',
                         current_step = 'Proceso cancelado antes de iniciar ejecución.',
                         finished_at = UTC_TIMESTAMP(),
                         updated_at = UTC_TIMESTAMP()
                     WHERE job_id = ?`,
                    [String(cancelledBy).slice(0, 191), jobId]
                );
                await conn.query(
                    `UPDATE cot_job_items
                     SET status = 'skipped', error_message = 'Cancelado antes de iniciar el proceso.', finished_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP()
                     WHERE job_id = ? AND status = 'pending'`,
                    [jobId]
                );
                await this._syncJobCounters(conn, jobId);
                outcome = { immediate: true, alreadyFinished: false };
            } else {
                const mapped = mapMysqlJobRow(jobRow, []);
                if (isJobHeartbeatStale(mapped, staleThresholdMs)) {
                    await conn.query(
                        `UPDATE cot_jobs
                         SET status = 'cancelled',
                             cancel_requested_at = COALESCE(cancel_requested_at, UTC_TIMESTAMP()),
                             cancelled_by = COALESCE(cancelled_by, ?),
                             cancelled_at_step = COALESCE(cancelled_at_step, current_step),
                             current_step = 'Proceso cancelado (el worker no respondía).',
                             finished_at = UTC_TIMESTAMP(),
                             updated_at = UTC_TIMESTAMP()
                         WHERE job_id = ?`,
                        [String(cancelledBy).slice(0, 191), jobId]
                    );
                    await conn.query(
                        `UPDATE cot_job_items
                         SET status = 'uncertain', requires_verification = 1,
                             error_message = 'Worker sin respuesta al cancelar; verificar estado del remito en ARBA.',
                             finished_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP()
                         WHERE job_id = ? AND status = 'processing'`,
                        [jobId]
                    );
                    await conn.query(
                        `UPDATE cot_job_items
                         SET status = 'skipped',
                             error_message = 'No procesado debido a la cancelación del proceso.',
                             finished_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP()
                         WHERE job_id = ? AND status = 'pending'`,
                        [jobId]
                    );
                    await this._syncJobCounters(conn, jobId);
                    outcome = { immediate: true, alreadyFinished: false, staleClosed: true };
                } else if (jobRow.status === JOB_STATUSES.CANCELLING) {
                    outcome = { immediate: false, alreadyFinished: false };
                } else {
                    const stepDesc = jobRow.current_step || 'Ejecutando';
                    await conn.query(
                        `UPDATE cot_jobs
                         SET status = 'cancelling',
                             cancel_requested_at = UTC_TIMESTAMP(),
                             cancelled_by = ?,
                             cancelled_at_step = ?,
                             current_step = ?,
                             updated_at = UTC_TIMESTAMP()
                         WHERE job_id = ?`,
                        [
                            String(cancelledBy).slice(0, 191),
                            stepDesc.slice(0, 500),
                            `Cancelando ejecución en curso (${stepDesc})...`.slice(0, 500),
                            jobId
                        ]
                    );
                    outcome = { immediate: false, alreadyFinished: false };
                }
            }

            await conn.commit();
        } catch (err) {
            await conn.rollback();
            throw err;
        } finally {
            conn.release();
        }

        const updatedJob = await this.getJobById(jobId);
        return { ...outcome, job: updatedJob };
    }

    async isCancelRequested(jobId) {
        await this.init();
        const [rows] = await this.pool.query('SELECT status FROM cot_jobs WHERE job_id = ?', [jobId]);
        if (!rows.length) return false;
        return rows[0].status === JOB_STATUSES.CANCELLING || rows[0].status === JOB_STATUSES.CANCELLED;
    }

    async finalizeJob(jobId, { status, percent, currentStep, emailSummary, errorMessage, cancelledAtStep } = {}) {
        await this.init();
        const conn = await this.pool.getConnection();
        try {
            await conn.beginTransaction();
            const sets = ['status = ?', 'finished_at = COALESCE(finished_at, UTC_TIMESTAMP())', 'updated_at = UTC_TIMESTAMP()'];
            const params = [status];

            if (typeof percent === 'number') {
                sets.push('percent = ?');
                params.push(Math.min(100, Math.max(0, Math.round(percent))));
            }
            if (typeof currentStep === 'string') {
                sets.push('current_step = ?');
                params.push(currentStep.slice(0, 500));
            }
            if (emailSummary !== undefined) {
                sets.push('email_summary_json = ?');
                params.push(safeJsonStringify(emailSummary));
            }
            if (errorMessage !== undefined) {
                sets.push('error_message = ?');
                params.push(errorMessage);
            }
            if (cancelledAtStep !== undefined) {
                sets.push('cancelled_at_step = ?');
                params.push(cancelledAtStep ? String(cancelledAtStep).slice(0, 500) : null);
            }

            params.push(jobId);
            await conn.query(`UPDATE cot_jobs SET ${sets.join(', ')} WHERE job_id = ?`, params);
            await this._syncJobCounters(conn, jobId);
            await conn.commit();
        } catch (err) {
            await conn.rollback();
            throw err;
        } finally {
            conn.release();
        }
        return this.getJobById(jobId);
    }

    async recoverStaleJobs(staleThresholdMs = DEFAULT_STALE_MS) {
        await this.init();
        const thresholdSec = Math.max(10, Math.floor(staleThresholdMs / 1000));
        const [staleRows] = await this.pool.query(
            `SELECT job_id, status FROM cot_jobs
             WHERE status IN ('running', 'cancelling')
               AND COALESCE(heartbeat_at, started_at, created_at) < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? SECOND)`,
            [thresholdSec]
        );

        const recovered = [];
        for (const row of staleRows) {
            const wasCancelling = row.status === JOB_STATUSES.CANCELLING;
            const nextStatus = wasCancelling ? JOB_STATUSES.CANCELLED : JOB_STATUSES.FAILED;
            const stepMsg = wasCancelling
                ? 'Proceso cancelado tras reinicio del worker.'
                : 'El worker se interrumpió inesperadamente (heartbeat vencido). No se reintenta automáticamente para evitar COT duplicados.';

            const conn = await this.pool.getConnection();
            try {
                await conn.beginTransaction();
                await conn.query(
                    `UPDATE cot_job_items
                     SET status = 'uncertain', requires_verification = 1,
                         error_message = 'Interrupción inesperada del worker mientras procesaba el remito. Verificar estado en ARBA antes de reintentar.',
                         finished_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP()
                     WHERE job_id = ? AND status = 'processing'`,
                    [row.job_id]
                );
                await conn.query(
                    `UPDATE cot_job_items
                     SET status = 'skipped',
                         error_message = 'No procesado por interrupción del worker.',
                         finished_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP()
                     WHERE job_id = ? AND status = 'pending'`,
                    [row.job_id]
                );
                await conn.query(
                    `UPDATE cot_jobs
                     SET status = ?, error_message = ?, current_step = ?,
                         finished_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP()
                     WHERE job_id = ?`,
                    [nextStatus, wasCancelling ? null : stepMsg, stepMsg.slice(0, 500), row.job_id]
                );
                await this._syncJobCounters(conn, row.job_id);
                await conn.commit();
            } catch (err) {
                await conn.rollback();
                throw err;
            } finally {
                conn.release();
            }

            await this.appendLog(row.job_id, {
                level: wasCancelling ? 'WARNING' : 'ERROR',
                step: 'RECOVERY',
                message: stepMsg
            });
            recovered.push(row.job_id);
        }

        return recovered;
    }

    async appendLog(jobId, { itemId = null, level = 'INFO', step = null, message = '' } = {}) {
        await this.init();
        const normLevel = normalizeLogLevel(level);
        const normStep = step ? String(step).slice(0, 255) : null;
        const cleanMsg = sanitizeLogMessage(message);

        const [res] = await this.pool.query(
            `INSERT INTO cot_job_logs (job_id, item_id, level, step, message, created_at)
             VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP())`,
            [jobId, itemId, normLevel, normStep, cleanMsg]
        );

        return {
            id: Number(res.insertId),
            jobId,
            itemId,
            level: normLevel,
            step: normStep,
            message: cleanMsg,
            createdAt: new Date().toISOString()
        };
    }

    async getLogs(jobId, { afterId = 0, limit = 500 } = {}) {
        await this.init();
        const minId = Math.max(0, parseInt(afterId, 10) || 0);
        const maxRows = Math.min(2000, Math.max(1, parseInt(limit, 10) || 500));

        const [rows] = await this.pool.query(
            `SELECT id, job_id, item_id, level, step, message, created_at
             FROM cot_job_logs
             WHERE job_id = ? AND id > ?
             ORDER BY id ASC
             LIMIT ?`,
            [jobId, minId, maxRows + 1]
        );

        const hasMore = rows.length > maxRows;
        const sliced = hasMore ? rows.slice(0, maxRows) : rows;
        const logs = sliced.map(r => ({
            id: Number(r.id),
            jobId: r.job_id,
            itemId: r.item_id ? Number(r.item_id) : null,
            level: r.level,
            step: r.step || null,
            message: r.message,
            createdAt: toIsoOrNull(r.created_at)
        }));
        const lastId = logs.length > 0 ? logs[logs.length - 1].id : minId;

        return { logs, lastId, hasMore };
    }
}

/**
 * Resuelve el driver de persistencia activo ('mysql' o 'memory').
 */
function resolveRepositoryDriver() {
    const explicit = String(process.env.COT_JOB_STORE_DRIVER || '').trim().toLowerCase();
    if (explicit === 'memory' || explicit === 'mysql') return explicit;
    return String(process.env.COT_DB_HOST || '').trim() ? 'mysql' : 'memory';
}

/**
 * Devuelve la instancia singleton del repositorio de trabajos COT.
 */
function getJobRepository() {
    if (repositoryOverrideForTests) return repositoryOverrideForTests;
    const driver = resolveRepositoryDriver();
    if (!sharedRepository || sharedRepositoryDriver !== driver) {
        sharedRepository = driver === 'mysql' ? new MysqlJobRepository() : new MemoryJobRepository();
        sharedRepositoryDriver = driver;
    }
    return sharedRepository;
}

/**
 * Permite inyectar un repositorio específico (ej: MemoryJobRepository) en tests automatizados.
 */
function setJobRepositoryForTests(repo = null) {
    repositoryOverrideForTests = repo;
}

module.exports = {
    JOB_STATUSES,
    TERMINAL_JOB_STATUSES,
    ACTIVE_JOB_STATUSES,
    ITEM_STATUSES,
    DEFAULT_STALE_MS,
    MemoryJobRepository,
    MysqlJobRepository,
    sanitizeLogMessage,
    normalizeLogLevel,
    resolveRepositoryDriver,
    getJobRepository,
    setJobRepositoryForTests
};
