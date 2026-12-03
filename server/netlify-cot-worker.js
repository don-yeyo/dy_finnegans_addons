const crypto = require('crypto');
const tls = require('tls');
require('dotenv').config();

try {
    if (typeof tls.setDefaultCACertificates === 'function' && typeof tls.getCACertificates === 'function') {
        tls.setDefaultCACertificates([
            ...tls.getCACertificates('default'),
            ...tls.getCACertificates('system')
        ]);
    }
} catch (err) {
    console.warn('[TLS] No se pudieron cargar certificados del sistema en worker:', err.message);
}

const { connectLambda } = require('@netlify/blobs');
const { ejecutarJobRegeneracion, getInternalWorkerSecret } = require('./controllers/cotController');

/**
 * Sincroniza variables del runtime Netlify Functions v2 hacia process.env si faltan.
 */
function _syncNetlifyEnv() {
    try {
        if (typeof globalThis.Netlify?.env?.toObject === 'function') {
            const envObj = globalThis.Netlify.env.toObject();
            for (const [k, v] of Object.entries(envObj)) {
                if (v !== undefined && process.env[k] === undefined) {
                    process.env[k] = String(v);
                }
            }
        }
    } catch (_) {
        // Ignorar fuera de runtime Netlify v2
    }
}

/**
 * Compara dos cadenas en tiempo constante para validar el secreto interno del worker.
 */
function _isValidSecret(provided, expected) {
    if (!provided || !expected) return false;
    const a = Buffer.from(String(provided), 'utf8');
    const b = Buffer.from(String(expected), 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

/**
 * Lee un header HTTP de event.headers sin sensibilidad a mayúsculas/minúsculas.
 */
function _getHeaderIgnoreCase(headers = {}, targetName) {
    const lowerTarget = targetName.toLowerCase();
    for (const [k, v] of Object.entries(headers || {})) {
        if (k.toLowerCase() === lowerTarget) {
            return Array.isArray(v) ? v[0] : v;
        }
    }
    return '';
}

/**
 * Ejecuta el background worker autenticado y retorna { statusCode, payload }.
 */
async function _processWorkerInvocation({ method, providedSecret, parsePayload }) {
    if (String(method || 'POST').toUpperCase() !== 'POST') {
        return { statusCode: 405, payload: { error: 'Method Not Allowed' } };
    }

    const expectedSecret = getInternalWorkerSecret();
    if (!_isValidSecret(providedSecret, expectedSecret)) {
        return { statusCode: 401, payload: { error: 'Unauthorized' } };
    }

    let payload;
    try {
        payload = await parsePayload();
    } catch (_) {
        return { statusCode: 400, payload: { error: 'Payload JSON inválido.' } };
    }

    const { jobId, usuarioEjecutor, hojaRuta, transporte, remitos, humanSimulation } = payload || {};
    if (!jobId || !Array.isArray(remitos) || remitos.length === 0) {
        return { statusCode: 400, payload: { error: 'Parámetros jobId y remitos son obligatorios.' } };
    }

    try {
        await ejecutarJobRegeneracion(jobId, usuarioEjecutor, {
            hojaRuta,
            transporte,
            remitos,
            humanSimulation
        });

        return { statusCode: 200, payload: { ok: true, jobId } };
    } catch (err) {
        console.error(`[Netlify COT Worker] Error fatal ejecutando job ${jobId}:`, err);
        return { statusCode: 500, payload: { error: err.message || 'Error interno en worker COT.' } };
    }
}

/**
 * Handler Web Standard Request/Response para Netlify Functions v2 (Background Function).
 */
async function handleWebRequest(req, context = {}) {
    _syncNetlifyEnv();

    const result = await _processWorkerInvocation({
        method: req.method,
        providedSecret: req.headers.get('x-internal-worker-secret') || '',
        parsePayload: () => req.json()
    });

    return new Response(JSON.stringify(result.payload), {
        status: result.statusCode,
        headers: { 'Content-Type': 'application/json' }
    });
}

/**
 * Handler heredado compatible con invocaciones Lambda v1 internas.
 */
async function handler(event, context) {
    if (context && typeof context.callbackWaitsForEmptyEventLoop === 'boolean') {
        context.callbackWaitsForEmptyEventLoop = false;
    }

    try {
        connectLambda(event);
    } catch (_) {
        // Permite pruebas locales sin contexto Lambda completo
    }

    const method = String(event?.httpMethod || event?.requestContext?.http?.method || 'POST').toUpperCase();
    const providedSecret = _getHeaderIgnoreCase(event?.headers, 'x-internal-worker-secret');

    const result = await _processWorkerInvocation({
        method,
        providedSecret,
        parsePayload: () => {
            const rawBody = event?.isBase64Encoded
                ? Buffer.from(event.body || '', 'base64').toString('utf8')
                : (event?.body || '{}');
            return typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody;
        }
    });

    return {
        statusCode: result.statusCode,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(result.payload)
    };
}

module.exports = {
    handleWebRequest,
    handler
};
