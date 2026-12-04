const serverless = require('serverless-http');
const { connectLambda } = require('@netlify/blobs');
const app = require('./index');

const serverlessHandler = serverless(app, {
    binary: ['application/pdf', 'application/octet-stream', 'image/*']
});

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
 * Normaliza la ruta de entrada asegurando el prefijo /api cuando llega desde /.netlify/functions/netlify-handler.
 */
function _normalizePath(pathname = '/') {
    const reqPath = pathname || '/';
    const fnPrefix = '/.netlify/functions/netlify-handler';
    if (!reqPath.startsWith(fnPrefix)) return reqPath;

    const suffix = reqPath.slice(fnPrefix.length);
    if (!suffix) return '/api';
    if (suffix.startsWith('/api')) return suffix;
    return suffix.startsWith('/') ? `/api${suffix}` : `/api/${suffix}`;
}

/**
 * Adapter Web Request/Response para Netlify Functions v2 (sin límite de 4KB de env vars).
 */
async function handleWebRequest(req, context = {}) {
    _syncNetlifyEnv();

    const url = new URL(req.url);
    const reqPath = _normalizePath(url.pathname);
    const method = String(req.method || 'GET').toUpperCase();

    const headers = {};
    req.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
    });
    if (!headers.host && url.host) headers.host = url.host;
    if (!headers['x-forwarded-proto'] && url.protocol) {
        headers['x-forwarded-proto'] = url.protocol.replace(/:$/, '');
    }

    const multiValueQueryStringParameters = {};
    for (const [key, value] of url.searchParams.entries()) {
        if (!multiValueQueryStringParameters[key]) {
            multiValueQueryStringParameters[key] = [value];
        } else {
            multiValueQueryStringParameters[key].push(value);
        }
    }

    const bodyBuf = (method === 'GET' || method === 'HEAD')
        ? Buffer.alloc(0)
        : Buffer.from(await req.arrayBuffer());

    const event = {
        httpMethod: method,
        path: reqPath,
        headers,
        multiValueQueryStringParameters,
        body: bodyBuf,
        isBase64Encoded: false,
        requestContext: {
            identity: {
                sourceIp: context?.ip || headers['x-nf-client-connection-ip'] || '127.0.0.1'
            },
            requestId: context?.requestId || ''
        }
    };

    const result = await serverlessHandler(event, context || {});
    const status = result?.statusCode || 200;
    const resHeaders = new Headers();
    const multiKeys = new Set(Object.keys(result?.multiValueHeaders || {}).map(k => k.toLowerCase()));

    if (result?.headers) {
        for (const [k, v] of Object.entries(result.headers)) {
            if (v === undefined || v === null) continue;
            if (multiKeys.has(k.toLowerCase())) continue;
            resHeaders.set(k, String(v));
        }
    }

    if (result?.multiValueHeaders) {
        for (const [k, arr] of Object.entries(result.multiValueHeaders)) {
            if (!Array.isArray(arr)) continue;
            for (const v of arr) {
                if (v !== undefined && v !== null) {
                    resHeaders.append(k, String(v));
                }
            }
        }
    }

    let resBody = null;
    if (status !== 204 && status !== 304) {
        resBody = result?.isBase64Encoded
            ? Buffer.from(result.body || '', 'base64')
            : (result?.body ?? '');
    }

    return new Response(resBody, { status, headers: resHeaders });
}

/**
 * Handler heredado compatible con invocaciones Lambda v1 internas.
 */
async function handler(event, context) {
    try {
        connectLambda(event);
    } catch (_) {
        // Permite invocaciones locales de prueba sin contexto completo de Netlify Lambda
    }

    if (event && typeof event.path === 'string') {
        event.path = _normalizePath(event.path);
    }

    return serverlessHandler(event, context);
}

module.exports = {
    handleWebRequest,
    handler
};
