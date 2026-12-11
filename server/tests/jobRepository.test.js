const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
    JOB_STATUSES,
    ITEM_STATUSES,
    MemoryJobRepository,
    MysqlJobRepository,
    sanitizeLogMessage
} = require('../repositories/jobRepository');

const sampleTransporte = {
    razonSocialTransportista: 'TRANSPORTE PROPIO',
    cuitTransportista: '30643380265',
    patente: 'AF326NI',
    patenteAcoplado: 'AE435IL',
    fechaPartida: '2026-12-12',
    horaPartida: '1400'
};

const makeRemitos = (count = 3) => Array.from({ length: count }, (_, idx) => ({
    id: `REM-${100 + idx}`,
    comprobante: `R-0005-00000${100 + idx}`,
    docNroInt: `REMVTA - ${1000 + idx}`,
    cliente: `Cliente ${idx + 1}`,
    importeTotal: 1500 + idx,
    cantidadItems: 5
}));

describe('JobRepository (Memory + Schema MySQL 5.6)', () => {
    it('el esquema SQL cumple compatibilidad MySQL 5.6 (sin tipo JSON nativo e índices <= 191)', () => {
        const sqlPath = path.join(__dirname, '..', 'db', 'schema.sql');
        const sql = fs.readFileSync(sqlPath, 'utf8');
        assert.match(sql, /CREATE TABLE IF NOT EXISTS cot_jobs/i);
        assert.match(sql, /CREATE TABLE IF NOT EXISTS cot_job_items/i);
        assert.match(sql, /CREATE TABLE IF NOT EXISTS cot_job_logs/i);
        assert.doesNotMatch(sql, /\bJSON\b/);
        assert.match(sql, /VARCHAR\(191\)/);
        assert.match(sql, /ENGINE=InnoDB DEFAULT CHARSET=utf8mb4/);
    });

    it('crea un job, reclama FIFO con claimNextPendingJob y actualiza ítems y contadores', async () => {
        const repo = new MemoryJobRepository();
        await repo.createJob({
            jobId: 'job-1',
            createdBy: { email: 'user@donyeyo.com.ar', name: 'User' },
            hojaRuta: { DOCNROINTERNO: 'HOJARUTA - 25543' },
            transporte: sampleTransporte,
            remitos: makeRemitos(3)
        });

        const claimed = await repo.claimNextPendingJob('worker-1');
        assert.equal(claimed.status, JOB_STATUSES.RUNNING);
        assert.equal(claimed.workerId, 'worker-1');
        assert.equal(claimed.totalRemitos, 3);
        assert.ok(claimed.heartbeatAt);

        const secondClaim = await repo.claimNextPendingJob('worker-2');
        assert.equal(secondClaim, null);

        await repo.updateItem('job-1', 0, { status: ITEM_STATUSES.SUCCESS, nroCOT: '12345678', finishedAt: new Date().toISOString() });
        await repo.updateItem('job-1', 1, { status: ITEM_STATUSES.ERROR, errorCode: 'ARBA_ERR', error: 'Error de prueba', finishedAt: new Date().toISOString() });

        const job = await repo.getJobById('job-1');
        assert.equal(job.processedCount, 2);
        assert.equal(job.successCount, 1);
        assert.equal(job.errorCount, 1);
        assert.equal(job.results[0].nroCOT, '12345678');
        assert.equal(job.results[1].error, 'Error de prueba');
    });

    it('detecta remitos duplicados activos y permite re-enviar tras finalizar', async () => {
        const repo = new MemoryJobRepository();
        const remitos = makeRemitos(2);
        await repo.createJob({
            jobId: 'job-dup-1',
            createdBy: { email: 'user@donyeyo.com.ar' },
            transporte: sampleTransporte,
            remitos
        });

        const dups = await repo.findActiveDuplicateRemitos(['REM-101', 'REM-999']);
        assert.equal(dups.length, 1);
        assert.equal(dups[0].remitoId, 'REM-101');

        await repo.finalizeJob('job-dup-1', { status: JOB_STATUSES.COMPLETED, percent: 100 });
        const dupsAfter = await repo.findActiveDuplicateRemitos(['REM-101']);
        assert.equal(dupsAfter.length, 0);
    });

    it('cancela inmediatamente un job en pending sin tocar ejecución futura', async () => {
        const repo = new MemoryJobRepository();
        await repo.createJob({
            jobId: 'job-pending-cancel',
            createdBy: { email: 'user@donyeyo.com.ar' },
            transporte: sampleTransporte,
            remitos: makeRemitos(2)
        });

        const res = await repo.requestCancel('job-pending-cancel', { cancelledBy: 'admin@donyeyo.com.ar' });
        assert.equal(res.immediate, true);
        assert.equal(res.job.status, JOB_STATUSES.CANCELLED);
        assert.equal(res.job.cancelledCount, 2);
        assert.ok(res.job.results.every(r => r.status === ITEM_STATUSES.SKIPPED));

        const nextClaim = await repo.claimNextPendingJob('worker-1');
        assert.equal(nextClaim, null);
    });

    it('recupera jobs huérfanos con heartbeat vencido sin re-encolar ni duplicar COT', async () => {
        const repo = new MemoryJobRepository();
        await repo.createJob({
            jobId: 'job-stale',
            createdBy: { email: 'user@donyeyo.com.ar' },
            transporte: sampleTransporte,
            remitos: makeRemitos(3)
        });
        await repo.claimNextPendingJob('worker-crashed');
        await repo.updateItem('job-stale', 0, { status: ITEM_STATUSES.SUCCESS, nroCOT: '99988877' });
        await repo.updateItem('job-stale', 1, { status: ITEM_STATUSES.PROCESSING });

        // Envejecer heartbeat manualmente
        const rawJob = repo.jobs.get('job-stale');
        rawJob.heartbeatAt = new Date(Date.now() - 120000).toISOString();

        const recoveredIds = await repo.recoverStaleJobs(60000);
        assert.deepEqual(recoveredIds, ['job-stale']);

        const jobAfter = await repo.getJobById('job-stale');
        assert.equal(jobAfter.status, JOB_STATUSES.FAILED);
        assert.equal(jobAfter.results[0].status, ITEM_STATUSES.SUCCESS);
        assert.equal(jobAfter.results[1].status, ITEM_STATUSES.UNCERTAIN);
        assert.equal(jobAfter.results[1].requiresVerification, true);
        assert.equal(jobAfter.results[2].status, ITEM_STATUSES.SKIPPED);

        // No vuelve a ser reclamado por ningún worker
        const claimed = await repo.claimNextPendingJob('worker-new');
        assert.equal(claimed, null);
    });

    it('persiste logs paginados por afterId y sanitiza credenciales', async () => {
        const repo = new MemoryJobRepository();
        await repo.createJob({
            jobId: 'job-logs',
            createdBy: { email: 'user@donyeyo.com.ar' },
            transporte: sampleTransporte,
            remitos: makeRemitos(1)
        });

        await repo.appendLog('job-logs', { level: 'INFO', step: 'INIT', message: 'Inicio Bearer secret.jwt.token.123' });
        await repo.appendLog('job-logs', { level: 'SUCCESS', step: 'COT', message: 'password=miClaveSecreta123 emitido' });
        await repo.appendLog('job-logs', { level: 'ERROR', step: 'ERR', message: 'Fallo controlado' });

        const page1 = await repo.getLogs('job-logs', { afterId: 0, limit: 2 });
        assert.equal(page1.logs.length, 2);
        assert.equal(page1.hasMore, true);
        assert.doesNotMatch(page1.logs[0].message, /secret\.jwt\.token/);
        assert.match(page1.logs[0].message, /\[REDACTED\]/);
        assert.doesNotMatch(page1.logs[1].message, /miClaveSecreta123/);

        const page2 = await repo.getLogs('job-logs', { afterId: page1.lastId, limit: 10 });
        assert.equal(page2.logs.length, 1);
        assert.equal(page2.hasMore, false);
        assert.equal(page2.logs[0].level, 'ERROR');

        assert.equal(sanitizeLogMessage('ACCESS_TOKEN=abc123456'), 'ACCESS_TOKEN=[REDACTED]');
    });

    it('MysqlJobRepository inicializa esquema y ejecuta consultas contra mock pool', async () => {
        const queries = [];
        const mockConn = {
            beginTransaction: async () => {},
            commit: async () => {},
            rollback: async () => {},
            release: () => {},
            query: async (sql, params) => {
                queries.push({ sql, params });
                if (sql.includes('SELECT job_id FROM cot_jobs')) return [[{ job_id: 'mysql-job-1' }]];
                return [[]];
            }
        };
        const mockPool = {
            query: async (sql, params) => {
                queries.push({ sql, params });
                if (sql.includes('SELECT 1')) return [[{ ok: 1 }]];
                if (sql.includes('FROM cot_jobs WHERE job_id')) {
                    return [[{
                        job_id: 'mysql-job-1',
                        status: 'running',
                        percent: 1,
                        current_step: 'OK',
                        current_item_index: 0,
                        total_items: 1,
                        created_by_email: 'a@donyeyo.com.ar',
                        created_at: new Date(),
                        updated_at: new Date()
                    }]];
                }
                if (sql.includes('FROM cot_job_items WHERE job_id')) {
                    return [[{
                        id: 10,
                        job_id: 'mysql-job-1',
                        item_index: 0,
                        remito_id: 'R1',
                        status: 'pending'
                    }]];
                }
                return [[]];
            },
            getConnection: async () => mockConn
        };

        const repo = new MysqlJobRepository(mockPool);
        await repo.init();
        const health = await repo.healthCheck();
        assert.equal(health.ok, true);
        const claimed = await repo.claimNextPendingJob('w-1');
        assert.equal(claimed.jobId, 'mysql-job-1');
        assert.equal(claimed.results.length, 1);
        assert.ok(queries.some(q => q.sql.includes('FOR UPDATE')));
    });
});
