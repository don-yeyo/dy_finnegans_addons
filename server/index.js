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
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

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
