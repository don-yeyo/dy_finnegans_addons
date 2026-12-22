const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const tls = require('tls');
require('dotenv').config();

const { getJobRepository, resolveRepositoryDriver } = require('./repositories/jobRepository');

let activeInlineWorker = null;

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

const buildCorsOriginValidator = () => {
    const raw = String(process.env.CORS_ALLOWED_ORIGINS || '').trim();
    const configured = raw
        .split(',')
        .map(s => s.trim().replace(/\/+$/, ''))
        .filter(Boolean);

    return (origin, callback) => {
        // Permitir peticiones server-to-server, curl o healthchecks sin Origin
        if (!origin) return callback(null, true);
        const cleanOrigin = String(origin).trim().replace(/\/+$/, '');

        if (configured.includes(cleanOrigin)) {
            return callback(null, true);
        }

        const isDev = process.env.NODE_ENV !== 'production';
        if (isDev && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(cleanOrigin)) {
            return callback(null, true);
        }

        return callback(new Error(`Origen no permitido por CORS: ${origin}`));
    };
};

app.use(cors({
    origin: buildCorsOriginValidator(),
    credentials: true
}));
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
const jobsRoutes = require('./routes/jobs');
const systemRoutes = require('./routes/system');

app.get('/api/health', async (req, res) => {
    try {
        const repo = getJobRepository();
        const health = await repo.healthCheck();
        res.json({
            status: 'ok',
            service: 'dy-cot-api',
            driver: health?.driver || resolveRepositoryDriver(),
            dbOk: Boolean(health?.ok),
            inlineWorker: Boolean(activeInlineWorker),
            timestamp: new Date().toISOString()
        });
    } catch (err) {
        console.error('[Health] Error en verificación de salud:', err.message);
        res.status(503).json({
            status: 'error',
            service: 'dy-cot-api',
            driver: resolveRepositoryDriver(),
            dbOk: false,
            error: 'Base de datos no disponible.',
            timestamp: new Date().toISOString()
        });
    }
});

app.use('/api/finnegans', finnegansRoutes);
app.use('/api/cot', cotRoutes);
app.use('/api/jobs', jobsRoutes);
app.use('/api/system', systemRoutes);

app.get('/', (req, res) => {
    res.json({ message: 'Finnegans Addons API - Don Yeyo S.A.' });
});

// Error handling
app.use((err, req, res, next) => {
    if (err && String(err.message || '').startsWith('Origen no permitido por CORS')) {
        return res.status(403).json({ error: 'Origen no autorizado por política CORS.' });
    }
    console.error(err.stack);
    res.status(500).json({ error: 'Error interno del servidor.' });
});

// Iniciar el servidor únicamente en ejecución directa fuera de entorno serverless
if (require.main === module && process.env.NETLIFY !== 'true') {
    (async () => {
        const repo = getJobRepository();
        const driver = resolveRepositoryDriver();
        try {
            await repo.init();
            console.log(`[API] Persistencia inicializada (driver=${driver}).`);

            const inlineEnv = String(process.env.COT_INLINE_WORKER || '').trim().toLowerCase();
            const shouldStartInlineWorker = inlineEnv === 'true' || (driver === 'memory' && inlineEnv !== 'false');

            if (shouldStartInlineWorker) {
                const CotWorker = require('./worker/cotWorker');
                activeInlineWorker = new CotWorker({ repo });
                await activeInlineWorker.start();
                console.log(`[API] Worker embebido iniciado (driver=${driver}).`);
            }
        } catch (initErr) {
            console.error('[API] Error inicializando repositorio/worker de trabajos:', initErr.message);
        }

        const server = app.listen(PORT, () => {
            const { version: appVersion } = require('./package.json');
            console.log(`[Finnegans Addons] v${appVersion} - Server running on port ${PORT}`);
        });

        let shuttingDown = false;
        const gracefulShutdown = async (signal) => {
            if (shuttingDown) return;
            shuttingDown = true;
            console.log(`[API] Señal ${signal} recibida. Cerrando servidor ordenadamente...`);
            try {
                await new Promise((resolve) => server.close(() => resolve()));
            } catch (_) { }
            try {
                if (activeInlineWorker) {
                    await activeInlineWorker.stop({ wait: true });
                }
            } catch (workerErr) {
                console.error('[API] Error deteniendo worker embebido:', workerErr.message);
            }
            try {
                await repo.close();
            } catch (repoErr) {
                console.error('[API] Error cerrando repositorio:', repoErr.message);
            }
            process.exit(0);
        };

        process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
        process.on('SIGINT', () => gracefulShutdown('SIGINT'));
    })();
}

module.exports = app;
