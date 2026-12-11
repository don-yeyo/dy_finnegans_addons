const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const axios = require('axios');

const CotWorker = require('../worker/cotWorker');
const ArbaPlaywrightService = require('../services/arbaPlaywrightService');
const {
    JOB_STATUSES,
    ITEM_STATUSES,
    MemoryJobRepository,
    setJobRepositoryForTests
} = require('../repositories/jobRepository');

const apiClient = axios.create({ proxy: false });

const makeRemitos = (n) => Array.from({ length: n }, (_, idx) => ({
    id: `C-REM-${idx + 1}`,
    comprobante: `R-0005-0000${String(idx + 1).padStart(4, '0')}`,
    docNroInt: `REMVTA - ${3000 + idx}`,
    cliente: `Cliente Cancel ${idx + 1}`,
    importeTotal: 3200 + idx,
    cantidadItems: 4
}));

const sampleTransporte = {
    razonSocialTransportista: 'TRANSPORTE PROPIO',
    cuitTransportista: '30643380265',
    patente: 'AF326NI',
    fechaPartida: '2026-12-12',
    horaPartida: '1200'
};

function baseFinnegansMock() {
    return {
        getDetalleRemitoCOT: async (remitoId, { signal } = {}) => {
            if (signal?.aborted) throw Object.assign(new Error('Aborted'), { code: 'JOB_CANCELLED' });
            return [{ DOCNROINT: `DOC-${remitoId}`, DESTINATARIO_CUIT: '20123456789' }];
        },
        prepararItemsArbaDesdeDetalle: async () => ([
            { index: 1, codigoPropio: 'P1', codigoArba: '190220', cantidadTexto: '5', descripcion: 'Pasta' }
        ]),
        resolverDestinatarioEntrega: async () => ({
            cuit: '20123456789',
            provinciaArbaCode: 'B',
            localidadNombre: 'CHACABUCO',
            calle: 'Calle 1',
            numero: '10'
        }),
        enriquecerFamiliasProductos: async (items) => items
    };
}

describe('Pruebas funcionales obligatorias de Cancelación Cooperativa Real', () => {
    it('1. Cancelación antes de iniciar el trabajo (pending -> cancelled sin lanzar Playwright)', async () => {
        const repo = new MemoryJobRepository();
        let browserLaunched = false;

        await repo.createJob({
            jobId: 'cancel-before-start',
            createdBy: { email: 'user@donyeyo.com.ar' },
            transporte: sampleTransporte,
            remitos: makeRemitos(4)
        });

        const cancelRes = await repo.requestCancel('cancel-before-start', { cancelledBy: 'user@donyeyo.com.ar' });
        assert.equal(cancelRes.immediate, true);
        assert.equal(cancelRes.job.status, JOB_STATUSES.CANCELLED);

        const worker = new CotWorker({
            repo,
            arbaPlaywrightFactory: () => ({
                iniciarSesionArba: async () => {
                    browserLaunched = true;
                    return {};
                }
            })
        });
        const ran = await worker.runOnce();
        assert.equal(ran, false);
        assert.equal(browserLaunched, false);

        const job = await repo.getJobById('cancel-before-start');
        assert.equal(job.status, JOB_STATUSES.CANCELLED);
        assert.ok(job.results.every(r => r.status === ITEM_STATUSES.SKIPPED));
    });

    it('2, 3, 7, 8, 9, 10. Cancelación durante espera prolongada de Playwright en el 1er remito: aborta rápido, cierra navegador y persiste logs', async () => {
        const repo = new MemoryJobRepository();
        const arbaService = new ArbaPlaywrightService();

        const startedIds = [];
        let pageClosed = false;
        let contextClosed = false;
        let browserClosed = false;

        const fakeSession = {
            activePage: { isClosed: () => pageClosed, close: async () => { pageClosed = true; } },
            context: { close: async () => { contextClosed = true; } },
            browser: { close: async () => { browserClosed = true; }, process: () => null }
        };

        const worker = new CotWorker({
            repo,
            cancelPollMs: 60,
            finnegansFactory: baseFinnegansMock,
            arbaPlaywrightFactory: () => ({
                cotMode: 'PLAYWRIGHT',
                maxProductosTabla: 30,
                agruparProductosExcedente: true,
                iniciarSesionArba: async () => fakeSession,
                procesarRemitoEnSesion: async (_session, { remito, isCancelled, abortSignal }) => {
                    startedIds.push(remito.id);
                    // Simula espera prolongada de Playwright (30s) usando _sleep cooperativo real
                    await arbaService._sleep(30000, isCancelled, abortSignal);
                    return { success: true, nroCOT: 'SHOULD_NOT_HAPPEN', errores: [] };
                },
                forceCloseBrowser: (sess, opts) => arbaService.forceCloseBrowser(sess, opts),
                cerrarSesionArba: async () => {}
            }),
            mailerFactory: () => ({
                enviarResumenRegeneracionCOT: async () => ({ sent: false, recipients: [], error: 'N/A' })
            })
        });

        await repo.createJob({
            jobId: 'cancel-first-wait',
            createdBy: { email: 'user@donyeyo.com.ar' },
            transporte: sampleTransporte,
            remitos: makeRemitos(5)
        });

        // Programar cancelación 120ms después de arrancar y medir tiempo de interrupción
        const t0 = Date.now();
        setTimeout(() => {
            repo.requestCancel('cancel-first-wait', { cancelledBy: 'user@donyeyo.com.ar' }).catch(() => {});
        }, 120);

        await worker.runOnce();
        const elapsedMs = Date.now() - t0;

        assert.ok(elapsedMs < 2000, `La cancelación demoró demasiado (${elapsedMs}ms)`);
        assert.deepEqual(startedIds, ['C-REM-1'], 'No deben iniciarse remitos luego de cancelar');
        assert.equal(pageClosed, true);
        assert.equal(contextClosed, true);
        assert.equal(browserClosed, true);

        const job = await repo.getJobById('cancel-first-wait');
        assert.equal(job.status, JOB_STATUSES.CANCELLED);
        assert.equal(job.results[0].status, ITEM_STATUSES.CANCELLED);
        assert.equal(job.results[1].status, ITEM_STATUSES.SKIPPED);
        assert.equal(job.results[4].status, ITEM_STATUSES.SKIPPED);

        const logsRes = await repo.getLogs('cancel-first-wait', { afterId: 0, limit: 100 });
        assert.ok(logsRes.logs.some(l => l.level === 'WARNING' && l.step === 'CANCEL'));
        assert.ok(logsRes.logs.some(l => l.step === 'FINISH'));
    });

    it('4 y 5. Cancelación entre remitos y tras varios remitos procesados preserva resultados previos y omite restantes', async () => {
        const repo = new MemoryJobRepository();
        const arbaService = new ArbaPlaywrightService();
        const executed = [];

        const fakeSession = {
            activePage: { isClosed: () => false, close: async () => {} },
            context: { close: async () => {} },
            browser: { close: async () => {}, process: () => null }
        };

        const worker = new CotWorker({
            repo,
            cancelPollMs: 50,
            finnegansFactory: baseFinnegansMock,
            arbaPlaywrightFactory: () => ({
                cotMode: 'PLAYWRIGHT',
                maxProductosTabla: 30,
                agruparProductosExcedente: true,
                iniciarSesionArba: async () => fakeSession,
                procesarRemitoEnSesion: async (_s, { remito }) => {
                    executed.push(remito.id);
                    const n = executed.length;
                    if (n === 3) {
                        // Al terminar el remito #3, el usuario presiona cancelar antes de arrancar el #4
                        await repo.requestCancel('cancel-mid-batch', { cancelledBy: 'user@donyeyo.com.ar' });
                    }
                    return { success: true, nroCOT: `COT-BATCH-${n}`, errores: [] };
                },
                forceCloseBrowser: (sess, opts) => arbaService.forceCloseBrowser(sess, opts),
                cerrarSesionArba: async () => {}
            }),
            mailerFactory: () => ({
                enviarResumenRegeneracionCOT: async () => ({ sent: false, recipients: [], error: null })
            })
        });

        await repo.createJob({
            jobId: 'cancel-mid-batch',
            createdBy: { email: 'user@donyeyo.com.ar' },
            transporte: sampleTransporte,
            remitos: makeRemitos(6)
        });

        await worker.runOnce();

        assert.deepEqual(executed, ['C-REM-1', 'C-REM-2', 'C-REM-3']);
        const job = await repo.getJobById('cancel-mid-batch');
        assert.equal(job.status, JOB_STATUSES.CANCELLED);
        assert.equal(job.successCount, 3);
        assert.equal(job.cancelledCount, 3);
        assert.equal(job.results[0].nroCOT, 'COT-BATCH-1');
        assert.equal(job.results[1].nroCOT, 'COT-BATCH-2');
        assert.equal(job.results[2].nroCOT, 'COT-BATCH-3');
        assert.equal(job.results[3].status, ITEM_STATUSES.SKIPPED);
        assert.equal(job.results[4].status, ITEM_STATUSES.SKIPPED);
        assert.equal(job.results[5].status, ITEM_STATUSES.SKIPPED);
    });

    it('6. Cancelación durante confirmación crítica en ARBA marca remito como uncertain (requiresVerification=true)', async () => {
        const repo = new MemoryJobRepository();
        const arbaService = new ArbaPlaywrightService();

        const fakeSession = {
            activePage: { isClosed: () => false, close: async () => {} },
            context: { close: async () => {} },
            browser: { close: async () => {}, process: () => null }
        };

        const worker = new CotWorker({
            repo,
            cancelPollMs: 50,
            finnegansFactory: baseFinnegansMock,
            arbaPlaywrightFactory: () => ({
                cotMode: 'PLAYWRIGHT',
                maxProductosTabla: 30,
                agruparProductosExcedente: true,
                iniciarSesionArba: async () => fakeSession,
                procesarRemitoEnSesion: async (_s, { isCancelled, abortSignal, onConfirmStateChange }) => {
                    onConfirmStateChange?.(true);
                    setTimeout(() => {
                        repo.requestCancel('cancel-in-confirm', { cancelledBy: 'user@donyeyo.com.ar' }).catch(() => {});
                    }, 50);
                    try {
                        await arbaService._sleep(10000, isCancelled, abortSignal);
                        return { success: true, nroCOT: 'NEVER' };
                    } catch (err) {
                        if (err.code === 'JOB_CANCELLED') {
                            return { cancelled: true, uncertain: true, requiresVerification: true };
                        }
                        throw err;
                    } finally {
                        onConfirmStateChange?.(false);
                    }
                },
                forceCloseBrowser: (sess, opts) => arbaService.forceCloseBrowser(sess, opts),
                cerrarSesionArba: async () => {}
            }),
            mailerFactory: () => ({
                enviarResumenRegeneracionCOT: async () => ({ sent: false, recipients: [], error: null })
            })
        });

        await repo.createJob({
            jobId: 'cancel-in-confirm',
            createdBy: { email: 'user@donyeyo.com.ar' },
            transporte: sampleTransporte,
            remitos: makeRemitos(2)
        });

        await worker.runOnce();

        const job = await repo.getJobById('cancel-in-confirm');
        assert.equal(job.status, JOB_STATUSES.CANCELLED);
        assert.equal(job.uncertainCount, 1);
        assert.equal(job.results[0].status, ITEM_STATUSES.UNCERTAIN);
        assert.equal(job.results[0].requiresVerification, true);
        assert.equal(job.results[1].status, ITEM_STATUSES.SKIPPED);
    });

    it('10b. Integración completa API REST + Worker en vivo: POST /api/jobs/:id/cancel detiene Playwright y actualiza estado', async () => {
        const savedEnv = { ...process.env };
        process.env.NODE_ENV = 'development';
        process.env.ALLOW_DEV_MOCK_AUTH = 'true';
        process.env.ALLOWED_EMAIL_DOMAIN = 'donyeyo.com.ar';
        process.env.AUTHORIZED_EMAILS = 'operador@donyeyo.com.ar';
        process.env.COT_AUTHORIZED_EMAILS = 'operador@donyeyo.com.ar';
        process.env.DEV_MOCK_USER_EMAIL = 'operador@donyeyo.com.ar';
        process.env.DEV_MOCK_USER_NAME = 'Operador';

        const repo = new MemoryJobRepository();
        setJobRepositoryForTests(repo);
        const arbaService = new ArbaPlaywrightService();

        const app = require('../index');
        const server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const baseUrl = `http://127.0.0.1:${server.address().port}`;
        const authHeaders = { Authorization: 'Bearer DEV_LOCAL_TOKEN' };

        const worker = new CotWorker({
            repo,
            pollIntervalMs: 100,
            cancelPollMs: 50,
            finnegansFactory: baseFinnegansMock,
            arbaPlaywrightFactory: () => ({
                cotMode: 'PLAYWRIGHT',
                maxProductosTabla: 30,
                agruparProductosExcedente: true,
                iniciarSesionArba: async () => ({
                    activePage: { isClosed: () => false, close: async () => {} },
                    context: { close: async () => {} },
                    browser: { close: async () => {}, process: () => null }
                }),
                procesarRemitoEnSesion: async (_s, { isCancelled, abortSignal }) => {
                    await arbaService._sleep(15000, isCancelled, abortSignal);
                    return { success: true, nroCOT: 'NEVER' };
                },
                forceCloseBrowser: (sess, opts) => arbaService.forceCloseBrowser(sess, opts),
                cerrarSesionArba: async () => {}
            }),
            mailerFactory: () => ({
                enviarResumenRegeneracionCOT: async () => ({ sent: false, recipients: [], error: null })
            })
        });

        try {
            const createRes = await apiClient.post(
                `${baseUrl}/api/jobs`,
                { transporte: sampleTransporte, remitos: makeRemitos(3) },
                { headers: authHeaders }
            );
            assert.equal(createRes.status, 202);
            const { jobId } = createRes.data;

            await worker.start();
            // Esperar a que pase a running
            for (let k = 0; k < 30; k++) {
                const st = await apiClient.get(`${baseUrl}/api/jobs/${jobId}`, { headers: authHeaders });
                if (st.data.status === JOB_STATUSES.RUNNING) break;
                await new Promise(r => setTimeout(r, 40));
            }

            const cancelRes = await apiClient.post(`${baseUrl}/api/jobs/${jobId}/cancel`, {}, { headers: authHeaders });
            assert.ok([200, 202].includes(cancelRes.status));
            assert.ok([JOB_STATUSES.CANCELLING, JOB_STATUSES.CANCELLED].includes(cancelRes.data.status));

            // Esperar a que el worker finalice limpiamente en estado cancelled
            let finalJob = null;
            for (let k = 0; k < 40; k++) {
                const st = await apiClient.get(`${baseUrl}/api/jobs/${jobId}`, { headers: authHeaders });
                if (st.data.status === JOB_STATUSES.CANCELLED) {
                    finalJob = st.data;
                    break;
                }
                await new Promise(r => setTimeout(r, 50));
            }

            assert.ok(finalJob, 'El job no alcanzó el estado terminal cancelled');
            assert.equal(finalJob.status, JOB_STATUSES.CANCELLED);
        } finally {
            await worker.stop({ wait: true });
            setJobRepositoryForTests(null);
            await new Promise((resolve) => server.close(resolve));
            Object.keys(process.env).forEach((k) => {
                if (!(k in savedEnv)) delete process.env[k];
            });
            Object.assign(process.env, savedEnv);
        }
    });

    it('11. Ausencia de procesos huérfanos: forceCloseBrowser termina el PID hijo si browser.close() se cuelga', async () => {
        const arbaService = new ArbaPlaywrightService();
        const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], {
            stdio: 'ignore'
        });
        const pid = child.pid;
        assert.ok(pid > 0);

        // Confirmar que está vivo antes de cerrar
        assert.doesNotThrow(() => process.kill(pid, 0));

        const hangingBrowserSession = {
            activePage: { close: () => new Promise(() => {}) },
            context: { close: () => new Promise(() => {}) },
            browser: {
                close: () => new Promise(() => {}),
                process: () => child
            }
        };

        const res = await arbaService.forceCloseBrowser(hangingBrowserSession, { timeoutMs: 150 });
        assert.equal(res.closed, true);
        assert.equal(res.killedPid, pid);

        // Esperar brevemente a que el SO libere el proceso
        await new Promise((resolve) => setTimeout(resolve, 150));

        let stillAlive = true;
        try {
            process.kill(pid, 0);
        } catch (err) {
            if (err.code === 'ESRCH') stillAlive = false;
        }
        assert.equal(stillAlive, false, `El proceso PID ${pid} quedó huérfano`);
    });
});
