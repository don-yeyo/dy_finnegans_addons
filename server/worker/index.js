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
    console.warn('[Worker TLS] No se pudieron cargar certificados del sistema:', err.message);
}

const CotWorker = require('./cotWorker');

const worker = new CotWorker();

const shutdown = async (signal) => {
    console.log(`[Worker] Señal ${signal} recibida. Deteniendo worker ordenadamente...`);
    try {
        await worker.stop({ wait: true });
        await worker.repo.close();
    } catch (err) {
        console.error('[Worker] Error durante apagado:', err.message);
    }
    process.exit(0);
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

process.on('uncaughtException', (err) => {
    console.error('[Worker CRITICAL] Uncaught Exception:', err);
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('[Worker CRITICAL] Unhandled Rejection at:', promise, 'reason:', reason);
});

worker.start().catch((err) => {
    console.error('[Worker] Fallo crítico al iniciar:', err);
    process.exit(1);
});
