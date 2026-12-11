const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const CotWorker = require('../worker/cotWorker');
const {
    JOB_STATUSES,
    ITEM_STATUSES,
    MemoryJobRepository
} = require('../repositories/jobRepository');

const makeRemitos = (n) => Array.from({ length: n }, (_, idx) => ({
    id: `REM-${idx + 1}`,
    comprobante: `R-0005-0000${String(idx + 1).padStart(4, '0')}`,
    docNroInt: `REMVTA - ${2000 + idx}`,
    cliente: `Cliente ${idx + 1}`,
    importeTotal: 1000 + idx,
    cantidadItems: 3
}));

const sampleTransporte = {
    razonSocialTransportista: 'TRANSPORTE PROPIO',
    cuitTransportista: '30643380265',
    patente: 'AF326NI',
    fechaPartida: '2026-12-12',
    horaPartida: '1000'
};

function createFakeFinnegans({ failingIds = new Set() } = {}) {
    return {
        getDetalleRemitoCOT: async (remitoId, { signal } = {}) => {
            if (signal?.aborted) throw Object.assign(new Error('Aborted'), { code: 'JOB_CANCELLED' });
            if (failingIds.has(remitoId)) {
                throw new Error(`Fallo Finnegans simulado para ${remitoId}`);
            }
            return [{ DOCNROINT: `DOC-${remitoId}`, DESTINATARIO_CUIT: '20123456789' }];
        },
        prepararItemsArbaDesdeDetalle: async () => ([
            { index: 1, codigoPropio: 'P1', codigoArba: '190220', cantidadTexto: '10', descripcion: 'Pasta' }
        ]),
        resolverDestinatarioEntrega: async () => ({
            cuit: '20123456789',
            provinciaArbaCode: 'B',
            localidadNombre: 'CHACABUCO',
            calle: 'Calle Falsa',
            numero: '123'
        }),
        enriquecerFamiliasProductos: async (items) => items
    };
}

describe('CotWorker Ciclo de Vida (30 remitos, errores aislados y recuperación)', () => {
    it('procesa un lote completo de 30 remitos simulados, recicla página cada 5 y finaliza completed', async () => {
        const repo = new MemoryJobRepository();
        let recycleCount = 0;
        const processedRemitos = [];

        const worker = new CotWorker({
            repo,
            workerId: 'worker-30',
            recyclePageEvery: 5,
            heartbeatMs: 5000,
            cancelPollMs: 500,
            finnegansFactory: () => createFakeFinnegans(),
            arbaPlaywrightFactory: () => ({
                cotMode: 'PLAYWRIGHT',
                maxProductosTabla: 30,
                agruparProductosExcedente: true,
                iniciarSesionArba: async () => ({
                    browser: { close: async () => {} },
                    context: { close: async () => {} },
                    activePage: { isClosed: () => false, close: async () => {} }
                }),
                reciclarPaginaEnSesion: async (session) => {
                    recycleCount++;
                    return session;
                },
                procesarRemitoEnSesion: async (session, { remito, onProgress }) => {
                    onProgress?.('Confirmando en ARBA', 90);
                    processedRemitos.push(remito.id);
                    const num = processedRemitos.length;
                    return {
                        success: true,
                        nroCOT: `990000${String(num).padStart(2, '0')}`,
                        errores: [],
                        detalle: { cot: num }
                    };
                },
                cerrarSesionArba: async () => {},
                forceCloseBrowser: async () => ({ closed: true, killedPid: null })
            }),
            mailerFactory: () => ({
                enviarResumenRegeneracionCOT: async () => ({
                    sent: true,
                    recipients: ['user@donyeyo.com.ar'],
                    error: null
                })
            })
        });

        await repo.createJob({
            jobId: 'job-30',
            createdBy: { email: 'user@donyeyo.com.ar', name: 'User' },
            hojaRuta: { DOCNROINTERNO: 'HOJARUTA - 30000' },
            transporte: sampleTransporte,
            remitos: makeRemitos(30)
        });

        const ran = await worker.runOnce();
        assert.equal(ran, true);

        const job = await repo.getJobById('job-30');
        assert.equal(job.status, JOB_STATUSES.COMPLETED);
        assert.equal(job.percent, 100);
        assert.equal(job.totalRemitos, 30);
        assert.equal(job.processedCount, 30);
        assert.equal(job.successCount, 30);
        assert.equal(job.errorCount, 0);
        assert.equal(processedRemitos.length, 30);
        // En índices 5, 10, 15, 20, 25 => 5 reciclados
        assert.equal(recycleCount, 5);
        assert.equal(job.results[29].nroCOT, '99000030');

        const logsRes = await repo.getLogs('job-30', { afterId: 0, limit: 200 });
        assert.ok(logsRes.logs.some(l => l.level === 'SUCCESS' && l.message.includes('99000030')));
        assert.ok(logsRes.logs.some(l => l.step === 'FINISH' && l.level === 'SUCCESS'));
    });

    it('aísla error individual en remito #2, continúa el lote y finaliza completed_with_errors', async () => {
        const repo = new MemoryJobRepository();
        const worker = new CotWorker({
            repo,
            workerId: 'worker-err',
            recyclePageEvery: 0,
            finnegansFactory: () => createFakeFinnegans({ failingIds: new Set(['REM-2']) }),
            arbaPlaywrightFactory: () => ({
                cotMode: 'PLAYWRIGHT',
                maxProductosTabla: 30,
                agruparProductosExcedente: true,
                iniciarSesionArba: async () => ({
                    browser: { close: async () => {} },
                    context: { close: async () => {} },
                    activePage: { isClosed: () => false, close: async () => {} }
                }),
                procesarRemitoEnSesion: async (_s, { remito }) => {
                    if (remito.id === 'REM-4') {
                        return {
                            success: false,
                            nroCOT: null,
                            errores: [{ codigo: 'ARBA_VAL', descripcion: 'Domicilio inválido', tipo: 'VALIDACION' }]
                        };
                    }
                    return { success: true, nroCOT: `COT-${remito.id}`, errores: [] };
                },
                cerrarSesionArba: async () => {},
                forceCloseBrowser: async () => ({ closed: true })
            }),
            mailerFactory: () => ({
                enviarResumenRegeneracionCOT: async () => ({ sent: false, recipients: [], error: 'SMTP mock' })
            })
        });

        await repo.createJob({
            jobId: 'job-err',
            createdBy: { email: 'user@donyeyo.com.ar' },
            transporte: sampleTransporte,
            remitos: makeRemitos(5)
        });

        await worker.runOnce();
        const job = await repo.getJobById('job-err');
        assert.equal(job.status, JOB_STATUSES.COMPLETED_WITH_ERRORS);
        assert.equal(job.successCount, 3);
        assert.equal(job.errorCount, 2);
        assert.equal(job.results[0].status, ITEM_STATUSES.SUCCESS);
        assert.equal(job.results[1].status, ITEM_STATUSES.ERROR);
        assert.match(job.results[1].error, /Fallo Finnegans/);
        assert.equal(job.results[2].status, ITEM_STATUSES.SUCCESS);
        assert.equal(job.results[3].status, ITEM_STATUSES.ERROR);
        assert.match(job.results[3].error, /Domicilio inválido/);
        assert.equal(job.results[4].status, ITEM_STATUSES.SUCCESS);
    });

    it('al iniciar tras caída del worker recupera jobs huérfanos sin re-ejecutarlos para evitar duplicados', async () => {
        const repo = new MemoryJobRepository();
        await repo.createJob({
            jobId: 'job-crash',
            createdBy: { email: 'user@donyeyo.com.ar' },
            transporte: sampleTransporte,
            remitos: makeRemitos(3)
        });
        await repo.claimNextPendingJob('old-worker');
        await repo.updateItem('job-crash', 0, { status: ITEM_STATUSES.SUCCESS, nroCOT: '77777777' });
        await repo.updateItem('job-crash', 1, { status: ITEM_STATUSES.PROCESSING });
        repo.jobs.get('job-crash').heartbeatAt = new Date(Date.now() - 180000).toISOString();

        let executedCount = 0;
        const worker = new CotWorker({
            repo,
            workerId: 'new-worker',
            staleThresholdMs: 30000,
            pollIntervalMs: 500,
            arbaPlaywrightFactory: () => ({
                iniciarSesionArba: async () => { executedCount++; return {}; }
            })
        });

        await worker.start();
        await worker.stop({ wait: true });

        assert.equal(executedCount, 0);
        const recovered = await repo.getJobById('job-crash');
        assert.equal(recovered.status, JOB_STATUSES.FAILED);
        assert.equal(recovered.results[0].status, ITEM_STATUSES.SUCCESS);
        assert.equal(recovered.results[1].status, ITEM_STATUSES.UNCERTAIN);
        assert.equal(recovered.results[1].requiresVerification, true);
        assert.equal(recovered.results[2].status, ITEM_STATUSES.SKIPPED);
    });
});
