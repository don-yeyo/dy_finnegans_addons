const { getStore } = require('@netlify/blobs');

const DEFAULT_RETENTION_MS = 2 * 60 * 60 * 1000; // 2 horas
const jobsStore = new Map();
const cancelStore = new Map();
const localControlMap = new Map();

let customGetStoreForTests = null;

/**
 * Indica si el proceso se ejecuta bajo un entorno serverless (Netlify / AWS Lambda)
 * o con el driver persistente explícitamente habilitado.
 */
function isServerlessRuntime() {
    const explicitDriver = String(process.env.JOB_STORE_DRIVER || '').trim().toLowerCase();
    return (
        process.env.NETLIFY === 'true' ||
        Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME) ||
        typeof globalThis.Netlify !== 'undefined' ||
        explicitDriver === 'netlify-blobs'
    );
}

/**
 * Resuelve el driver de almacenamiento activo ('memory' o 'netlify-blobs').
 */
function getDriver() {
    const explicitDriver = String(process.env.JOB_STORE_DRIVER || '').trim().toLowerCase();
    if (explicitDriver === 'memory') return 'memory';
    if (explicitDriver === 'netlify-blobs') return 'netlify-blobs';

    if (
        process.env.NETLIFY === 'true' ||
        Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME) ||
        typeof globalThis.Netlify !== 'undefined'
    ) {
        return 'netlify-blobs';
    }
    return 'memory';
}

/**
 * Devuelve true cuando los estados y señales deben persistirse externamente en Netlify Blobs.
 */
function isPersistent() {
    return getDriver() === 'netlify-blobs';
}

/**
 * Obtiene la instancia de Netlify Blobs configurada con consistencia fuerte.
 */
function _getBlobsStore() {
    const storeName = (process.env.NETLIFY_BLOBS_COT_STORE || 'cot-jobs').trim();
    const factory = customGetStoreForTests || getStore;
    return factory({ name: storeName, consistency: 'strong' });
}

/**
 * Permite inyectar un store mockeado durante pruebas unitarias locales.
 */
function _setBlobsClientForTests(customGetStore = null) {
    customGetStoreForTests = typeof customGetStore === 'function' ? customGetStore : null;
}

/**
 * Resuelve el tiempo de retención en memoria (ms) parametrizado por entorno.
 */
function _getRetentionMs() {
    const parsed = parseInt(process.env.COT_JOB_RETENTION_MS, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_RETENTION_MS;
}

/**
 * Limpia jobs antiguos finalizados de la memoria local para evitar fugas entre invocaciones cálidas.
 */
function cleanupOldJobs() {
    const now = Date.now();
    const retentionMs = _getRetentionMs();
    for (const [id, job] of jobsStore.entries()) {
        if (job.status !== 'running' && now - (job.startedAtMs || 0) > retentionMs) {
            jobsStore.delete(id);
            cancelStore.delete(id);
            localControlMap.delete(id);
        }
    }
}

/**
 * Obtiene o crea los handles de control en memoria del proceso actual (navegador/contexto y bandera rápida).
 */
function getOrCreateLocalControl(jobId) {
    if (!localControlMap.has(jobId)) {
        localControlMap.set(jobId, {
            cancelled: false,
            cancelRequestedAt: null,
            cancelledAtStep: null,
            cancelledBy: null,
            activeBrowser: null,
            activeContext: null
        });
    }
    return localControlMap.get(jobId);
}

/**
 * Libera las referencias activas del navegador/contexto para el job en el proceso actual.
 */
function clearLocalControl(jobId) {
    const ctrl = localControlMap.get(jobId);
    if (ctrl) {
        ctrl.activeContext = null;
        ctrl.activeBrowser = null;
    }
    if (isPersistent()) {
        localControlMap.delete(jobId);
    }
}

/**
 * Crea un job nuevo en el almacén activo e inicializa su estructura de control local.
 */
async function createJob(jobId, initialJob) {
    getOrCreateLocalControl(jobId);
    if (isPersistent()) {
        const store = _getBlobsStore();
        await store.setJSON(`job:${jobId}`, initialJob);
        return initialJob;
    }
    jobsStore.set(jobId, initialJob);
    return initialJob;
}

/**
 * Recupera el estado de un job por ID desde memoria o Netlify Blobs.
 */
async function getJob(jobId) {
    if (!jobId) return null;
    if (isPersistent()) {
        const store = _getBlobsStore();
        const data = await store.get(`job:${jobId}`, { type: 'json', consistency: 'strong' });
        return data || null;
    }
    return jobsStore.get(jobId) || null;
}

/**
 * Persiste una actualización del estado de un job (la clave de cancelación se mantiene independiente).
 */
async function saveJob(jobId, jobSnapshot) {
    if (!jobId || !jobSnapshot) return jobSnapshot;
    if (isPersistent()) {
        const store = _getBlobsStore();
        await store.setJSON(`job:${jobId}`, jobSnapshot);
        return jobSnapshot;
    }
    jobsStore.set(jobId, jobSnapshot);
    return jobSnapshot;
}

/**
 * Registra la señal de cancelación de forma atómica sin tocar la clave de progreso del worker.
 */
async function setCancelSignal(jobId, cancelMeta = {}) {
    if (!jobId) return null;
    const payload = {
        cancelled: true,
        cancelRequestedAt: cancelMeta.cancelRequestedAt || new Date().toISOString(),
        cancelledAtStep: cancelMeta.cancelledAtStep || null,
        cancelledBy: cancelMeta.cancelledBy || 'usuario'
    };

    const ctrl = localControlMap.get(jobId);
    if (ctrl) {
        ctrl.cancelled = true;
        ctrl.cancelRequestedAt = payload.cancelRequestedAt;
        ctrl.cancelledAtStep = payload.cancelledAtStep;
        ctrl.cancelledBy = payload.cancelledBy;
    }

    if (isPersistent()) {
        const store = _getBlobsStore();
        await store.setJSON(`cancel:${jobId}`, payload);
        return payload;
    }

    cancelStore.set(jobId, payload);
    return payload;
}

/**
 * Consulta si existe una señal de cancelación emitida para el job indicado.
 */
async function getCancelSignal(jobId) {
    if (!jobId) return null;
    if (isPersistent()) {
        const store = _getBlobsStore();
        const sig = await store.get(`cancel:${jobId}`, { type: 'json', consistency: 'strong' });
        return sig || null;
    }
    return cancelStore.get(jobId) || null;
}

module.exports = {
    getDriver,
    isPersistent,
    isServerlessRuntime,
    cleanupOldJobs,
    getOrCreateLocalControl,
    clearLocalControl,
    createJob,
    getJob,
    saveJob,
    setCancelSignal,
    getCancelSignal,
    _setBlobsClientForTests
};
