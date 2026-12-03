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

module.exports.handler = async (event, context) => {
    if (context && typeof context.callbackWaitsForEmptyEventLoop === 'boolean') {
        context.callbackWaitsForEmptyEventLoop = false;
    }

    try {
        connectLambda(event);
    } catch (_) {
        // Permite pruebas locales sin contexto Lambda completo
    }

    const method = String(event?.httpMethod || event?.requestContext?.http?.method || 'POST').toUpperCase();
    if (method !== 'POST') {
        return {
            statusCode: 405,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: 'Method Not Allowed' })
        };
    }

    const expectedSecret = getInternalWorkerSecret();
    const providedSecret = _getHeaderIgnoreCase(event?.headers, 'x-internal-worker-secret');
    if (!_isValidSecret(providedSecret, expectedSecret)) {
        return {
            statusCode: 401,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: 'Unauthorized' })
        };
    }

    let payload;
    try {
        const rawBody = event?.isBase64Encoded
            ? Buffer.from(event.body || '', 'base64').toString('utf8')
            : (event?.body || '{}');
        payload = typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody;
    } catch (parseErr) {
        return {
            statusCode: 400,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: 'Payload JSON inválido.' })
        };
    }

    const { jobId, usuarioEjecutor, hojaRuta, transporte, remitos, humanSimulation } = payload || {};
    if (!jobId || !Array.isArray(remitos) || remitos.length === 0) {
        return {
            statusCode: 400,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: 'Parámetros jobId y remitos son obligatorios.' })
        };
    }

    try {
        await ejecutarJobRegeneracion(jobId, usuarioEjecutor, {
            hojaRuta,
            transporte,
            remitos,
            humanSimulation
        });

        return {
            statusCode: 200,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ok: true, jobId })
        };
    } catch (err) {
        console.error(`[Netlify COT Worker] Error fatal ejecutando job ${jobId}:`, err);
        return {
            statusCode: 500,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: err.message || 'Error interno en worker COT.' })
        };
    }
};
