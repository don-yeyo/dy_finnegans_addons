const crypto = require('crypto');
const axios = require('axios');

const JWKS_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hora
let jwksCache = {
    tenantId: null,
    keys: [],
    fetchedAt: 0
};

/**
 * Parsea una variable de entorno de emails separados por coma a un array normalizado en minúsculas.
 */
function parseEmailList(rawValue) {
    if (!rawValue || typeof rawValue !== 'string') return [];
    return rawValue
        .split(',')
        .map(item => item.trim().toLowerCase())
        .filter(item => item.length > 0 && item.includes('@'));
}

/**
 * Decodifica un segmento Base64Url a Buffer o JSON.
 */
function decodeBase64Url(segment) {
    const padded = segment.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(segment.length / 4) * 4, '=');
    return Buffer.from(padded, 'base64');
}

/**
 * Obtiene y cachea las claves públicas JWKS del tenant de Microsoft Entra ID.
 */
async function getMicrosoftSigningKeys(tenantId, forceRefresh = false) {
    const now = Date.now();
    if (
        !forceRefresh &&
        jwksCache.tenantId === tenantId &&
        jwksCache.keys.length > 0 &&
        now - jwksCache.fetchedAt < JWKS_CACHE_TTL_MS
    ) {
        return jwksCache.keys;
    }

    const jwksUrl = `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/discovery/v2.0/keys`;
    const response = await axios.get(jwksUrl, { timeout: 10000 });
    const keys = Array.isArray(response.data?.keys) ? response.data.keys : [];

    jwksCache = {
        tenantId,
        keys,
        fetchedAt: now
    };

    return keys;
}

/**
 * Verifica criptográficamente un JWT emitido por Microsoft Entra ID (RS256).
 */
async function verifyMicrosoftJwt(token) {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) {
        throw new Error('Formato de token JWT inválido.');
    }

    const [headerB64, payloadB64, signatureB64] = parts;
    const header = JSON.parse(decodeBase64Url(headerB64).toString('utf8'));
    const payload = JSON.parse(decodeBase64Url(payloadB64).toString('utf8'));

    if (header.alg !== 'RS256' || !header.kid) {
        throw new Error('Algoritmo o identificador de clave JWT no soportado.');
    }

    const tenantId = (process.env.AZURE_AD_TENANT_ID || '').trim();
    if (!tenantId) {
        throw new Error('AZURE_AD_TENANT_ID no está configurado en el servidor.');
    }

    let keys = await getMicrosoftSigningKeys(tenantId, false);
    let jwk = keys.find(k => k.kid === header.kid);

    if (!jwk) {
        keys = await getMicrosoftSigningKeys(tenantId, true);
        jwk = keys.find(k => k.kid === header.kid);
    }

    if (!jwk) {
        throw new Error('No se encontró la clave pública de firma para el token.');
    }

    const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    const signedData = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
    const signature = decodeBase64Url(signatureB64);

    const isSignatureValid = crypto.verify('RSA-SHA256', signedData, publicKey, signature);
    if (!isSignatureValid) {
        throw new Error('Firma criptográfica del token inválida.');
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp <= nowSec) {
        throw new Error('El token de sesión ha expirado.');
    }
    if (payload.nbf && payload.nbf - 60 > nowSec) {
        throw new Error('El token aún no es válido.');
    }

    // Validar Tenant ID
    if (payload.tid && payload.tid.toLowerCase() !== tenantId.toLowerCase()) {
        throw new Error('El token no pertenece al tenant corporativo autorizado.');
    }

    // Validar Issuer
    const allowedIssuers = [
        `https://login.microsoftonline.com/${tenantId.toLowerCase()}/v2.0`,
        `https://sts.windows.net/${tenantId.toLowerCase()}/`
    ];
    if (!payload.iss || !allowedIssuers.includes(String(payload.iss).toLowerCase())) {
        throw new Error('Emisor del token no autorizado.');
    }

    // Validar Audience (Client IDs habilitados)
    const allowedClientIds = (process.env.AZURE_AD_CLIENT_ID || '')
        .split(',')
        .map(id => id.trim().toLowerCase())
        .filter(Boolean);

    if (allowedClientIds.length === 0) {
        throw new Error('AZURE_AD_CLIENT_ID no está configurado en el servidor.');
    }

    const tokenAud = String(payload.aud || '').toLowerCase();
    if (!allowedClientIds.includes(tokenAud)) {
        throw new Error('Audiencia del token no corresponde a esta aplicación.');
    }

    const rawEmail = payload.preferred_username || payload.email || payload.upn || '';
    const email = String(rawEmail).trim().toLowerCase();
    if (!email || !email.includes('@')) {
        throw new Error('El token no contiene un email corporativo válido.');
    }

    return {
        email,
        name: payload.name || email.split('@')[0],
        oid: payload.oid || payload.sub || null,
        provider: 'microsoft'
    };
}

/**
 * Construye el objeto de permisos del usuario a partir de las variables de entorno del servidor (fail-closed).
 */
function buildUserWithPermissions(identity) {
    const allowedDomain = (process.env.ALLOWED_EMAIL_DOMAIN || 'donyeyo.com.ar').trim().toLowerCase();
    const email = String(identity.email || '').trim().toLowerCase();

    if (!email.endsWith(`@${allowedDomain}`)) {
        const err = new Error(`Acceso restringido exclusivamente a cuentas @${allowedDomain}.`);
        err.statusCode = 403;
        throw err;
    }

    const generalAuthorized = parseEmailList(process.env.AUTHORIZED_EMAILS);
    const cotAuthorized = process.env.COT_AUTHORIZED_EMAILS !== undefined
        ? parseEmailList(process.env.COT_AUTHORIZED_EMAILS)
        : generalAuthorized;

    const canAccessApp = generalAuthorized.includes(email) || cotAuthorized.includes(email);
    const canOperateCOT = cotAuthorized.includes(email);

    if (!canAccessApp) {
        const err = new Error(`La cuenta ${email} no está habilitada para acceder al sistema.`);
        err.statusCode = 403;
        throw err;
    }

    return {
        email,
        name: identity.name || email,
        oid: identity.oid || null,
        provider: identity.provider,
        permissions: {
            canAccessApp,
            canOperateCOT
        }
    };
}

/**
 * Middleware que exige autenticación válida con Microsoft 365 (@donyeyo.com.ar).
 * En desarrollo local, acepta el token DEV_LOCAL_TOKEN únicamente si NODE_ENV === 'development' y ALLOW_DEV_MOCK_AUTH === 'true',
 * tomando la identidad exclusivamente desde las variables de entorno del servidor.
 */
const requireAuth = async (req, res, next) => {
    try {
        const authHeader = req.headers.authorization || '';
        if (!authHeader.startsWith('Bearer ')) {
            return res.status(401).json({ error: 'Sesión no autenticada. Token requerido.' });
        }

        const token = authHeader.slice(7).trim();
        if (!token) {
            return res.status(401).json({ error: 'Token de autenticación vacío.' });
        }

        let identity;
        const isDevBypassAllowed =
            process.env.NODE_ENV === 'development' &&
            process.env.ALLOW_DEV_MOCK_AUTH === 'true';

        if (isDevBypassAllowed && token === 'DEV_LOCAL_TOKEN') {
            const devEmail = (process.env.DEV_MOCK_USER_EMAIL || '').trim().toLowerCase();
            const devName = (process.env.DEV_MOCK_USER_NAME || 'Usuario Desarrollo').trim();
            if (!devEmail) {
                return res.status(401).json({ error: 'DEV_MOCK_USER_EMAIL no configurado en el servidor.' });
            }
            identity = {
                email: devEmail,
                name: devName,
                oid: 'dev-local',
                provider: 'dev-local'
            };
        } else {
            identity = await verifyMicrosoftJwt(token);
        }

        req.user = buildUserWithPermissions(identity);
        next();
    } catch (error) {
        const status = error.statusCode || 401;
        console.warn(`[Auth] Acceso denegado (${status}): ${error.message}`);
        return res.status(status).json({ error: error.message || 'No autorizado.' });
    }
};

/**
 * Middleware que restringe el acceso al módulo de Regeneración de COT
 * según la lista configurada en COT_AUTHORIZED_EMAILS.
 */
const requireCOTPermission = (req, res, next) => {
    if (!req.user || !req.user.permissions?.canOperateCOT) {
        return res.status(403).json({
            error: 'Su cuenta corporativa no tiene permisos para operar el módulo de Regeneración de COT.'
        });
    }
    next();
};

module.exports = {
    requireAuth,
    requireCOTPermission,
    parseEmailList
};
