const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const tls = require('tls');
require('dotenv').config();

// Cargar certificados raíz del sistema operativo (necesario detrás de proxies corporativos/antivirus)
try {
    if (typeof tls.setDefaultCACertificates === 'function' && typeof tls.getCACertificates === 'function') {
        tls.setDefaultCACertificates([
            ...tls.getCACertificates('default'),
            ...tls.getCACertificates('system')
        ]);
    }
} catch (err) {
    console.warn('[TLS] No se pudieron cargar certificados del sistema:', err.message);
}
process.on('uncaughtException', (err) => {
    console.error('[CRITICAL] Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason, promise) => {
    console.error('[CRITICAL] Unhandled Rejection at:', promise, 'reason:', reason);
});

const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 5000;

// rate-limit: Protección Anti-DOS (Máximo 1000 reqs / IP cada 15 min)
const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 1000,
    message: { error: 'Demasiadas solicitudes desde esta IP, por favor intenta en 15 minutos.' }
});

// Middleware
app.use(helmet());
app.use(cors());
app.use(morgan('dev'));

// Límite de carga útil HTTP de 2MB
const MAX_SERVERLESS_BODY_BYTES = 2 * 1024 * 1024;
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// Express 5 (body-parser v2) omite el parseo cuando serverless-http entrega req.complete=true y req.body como Buffer
app.use((req, res, next) => {
    if (!Buffer.isBuffer(req.body)) {
        return next();
    }

    if (req.body.length > MAX_SERVERLESS_BODY_BYTES) {
        return res.status(413).json({ error: 'El cuerpo de la solicitud excede el límite permitido de 2 MB.' });
    }

    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    const rawText = req.body.toString('utf8');

    if (contentType.includes('application/json')) {
        if (!rawText.trim()) {
            req.body = {};
            return next();
        }
        try {
            req.body = JSON.parse(rawText);
            return next();
        } catch (_) {
            return res.status(400).json({ error: 'Cuerpo JSON inválido.' });
        }
    }

    if (contentType.includes('application/x-www-form-urlencoded')) {
        req.body = Object.fromEntries(new URLSearchParams(rawText));
    }

    return next();
});

// Aplicar rate-limit a todas las rutas de la API
app.use('/api', limiter);

// Routes
const finnegansRoutes = require('./routes/finnegans');
const cotRoutes = require('./routes/cot');
const systemRoutes = require('./routes/system');

app.use('/api/finnegans', finnegansRoutes);
app.use('/api/cot', cotRoutes);
app.use('/api/system', systemRoutes);

app.get('/', (req, res) => {
    res.json({ message: 'Finnegans Addons API - Don Yeyo S.A.' });
});

// Error handling
app.use((err, req, res, next) => {
    console.error(err.stack);
    res.status(500).json({ error: 'Error interno del servidor.' });
});

// Iniciar el servidor únicamente en ejecución directa fuera de entorno serverless
if (require.main === module && process.env.NETLIFY !== 'true') {
    app.listen(PORT, () => {
        console.log(`[Finnegans Addons] v1.0.4 - Server running on port ${PORT}`);
    });
}

module.exports = app;
