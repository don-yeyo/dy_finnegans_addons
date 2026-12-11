const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const axios = require('axios');
const apiClient = axios.create({ proxy: false });

const {
    JOB_STATUSES,
    ITEM_STATUSES,
    MemoryJobRepository,
    setJobRepositoryForTests
} = require('../repositories/jobRepository');

const validTransporte = {
    razonSocialTransportista: 'TRANSPORTE PROPIO',
    cuitTransportista: '30643380265',
    patente: 'AF326NI',
    patenteAcoplado: 'AE435IL',
    fechaPartida: '2026-12-12',
    horaPartida: '1400'
};

const makeRemito = (id = 'R-1', idx = 1) => ({
    id,
    comprobante: `R-0005-0000010${idx}`,
    docNroInt: `REMVTA - 100${idx}`,
    cliente: `Cliente ${idx}`,
    importeTotal: 2500,
    cantidadItems: 4
});

describe('API REST /api/jobs y /api/health', () => {
    let server;
    let baseUrl;
    let repo;
    const savedEnv = { ...process.env };

    before(async () => {
        process.env.NODE_ENV = 'development';
        process.env.ALLOW_DEV_MOCK_AUTH = 'true';
        process.env.ALLOWED_EMAIL_DOMAIN = 'donyeyo.com.ar';
        process.env.AUTHORIZED_EMAILS = 'operador@donyeyo.com.ar,admin@donyeyo.com.ar,otro@donyeyo.com.ar';
        process.env.COT_AUTHORIZED_EMAILS = 'operador@donyeyo.com.ar,admin@donyeyo.com.ar,otro@donyeyo.com.ar';
        process.env.COT_ADMIN_EMAILS = 'admin@donyeyo.com.ar';
        process.env.DEV_MOCK_USER_EMAIL = 'operador@donyeyo.com.ar';
        process.env.DEV_MOCK_USER_NAME = 'Operador Test';
        process.env.CORS_ALLOWED_ORIGINS = 'https://dy-cot.netlify.app';

        repo = new MemoryJobRepository();
        setJobRepositoryForTests(repo);

        const app = require('../index');
        await new Promise((resolve) => {
            server = http.createServer(app);
            server.listen(0, '127.0.0.1', () => {
                const addr = server.address();
                baseUrl = `http://127.0.0.1:${addr.port}`;
                resolve();
            });
        });
    });

    beforeEach(() => {
        repo.jobs.clear();
        repo.logs.clear();
        process.env.DEV_MOCK_USER_EMAIL = 'operador@donyeyo.com.ar';
    });

    after(async () => {
        setJobRepositoryForTests(null);
        Object.keys(process.env).forEach((k) => {
            if (!(k in savedEnv)) delete process.env[k];
        });
        Object.assign(process.env, savedEnv);
        if (server) {
            await new Promise((resolve) => server.close(resolve));
        }
    });

    const authHeaders = { Authorization: 'Bearer DEV_LOCAL_TOKEN' };

    it('GET /api/health responde 200 con dbOk=true', async () => {
        const res = await apiClient.get(`${baseUrl}/api/health`);
        assert.equal(res.status, 200);
        assert.equal(res.data.status, 'ok');
        assert.equal(res.data.dbOk, true);
    });

    it('rechaza peticiones sin token (401) y orígenes CORS no permitidos (403)', async () => {
        const noAuth = await apiClient.get(`${baseUrl}/api/jobs`, { validateStatus: () => true });
        assert.equal(noAuth.status, 401);

        const badCors = await apiClient.get(`${baseUrl}/api/health`, {
            headers: { Origin: 'https://sitio-no-autorizado.com' },
            validateStatus: () => true
        });
        assert.equal(badCors.status, 403);
    });

    it('POST /api/jobs valida payload (400), crea trabajo (202) y bloquea duplicados activos (409)', async () => {
        const badRes = await apiClient.post(
            `${baseUrl}/api/jobs`,
            { remitos: [makeRemito()], transporte: { ...validTransporte, cuitTransportista: '123' } },
            { headers: authHeaders, validateStatus: () => true }
        );
        assert.equal(badRes.status, 400);

        const createRes = await apiClient.post(
            `${baseUrl}/api/jobs`,
            {
                hojaRuta: { DOCNROINTERNO: 'HOJARUTA - 25543' },
                transporte: validTransporte,
                remitos: [makeRemito('REM-1', 1), makeRemito('REM-2', 2)],
                humanSimulation: true
            },
            { headers: authHeaders }
        );
        assert.equal(createRes.status, 202);
        assert.equal(createRes.data.status, JOB_STATUSES.PENDING);
        assert.equal(createRes.data.totalRemitos, 2);

        const dupRes = await apiClient.post(
            `${baseUrl}/api/jobs`,
            {
                transporte: validTransporte,
                remitos: [makeRemito('REM-2', 2)]
            },
            { headers: authHeaders, validateStatus: () => true }
        );
        assert.equal(dupRes.status, 409);
        assert.equal(dupRes.data.duplicates[0].remitoId, 'REM-2');

        const logsRes = await apiClient.get(`${baseUrl}/api/jobs/${createRes.data.jobId}/logs`, { headers: authHeaders });
        assert.equal(logsRes.status, 200);
        assert.equal(logsRes.data.logs.length, 1);
        assert.equal(logsRes.data.logs[0].level, 'INFO');
    });

    it('impide consultar, cancelar o reintentar trabajos de otro usuario (403), pero permite a admin', async () => {
        await repo.createJob({
            jobId: 'job-otro',
            createdBy: { email: 'otro@donyeyo.com.ar', name: 'Otro' },
            transporte: validTransporte,
            remitos: [makeRemito('REM-OTRO', 1)]
        });

        const getOther = await apiClient.get(`${baseUrl}/api/jobs/job-otro`, {
            headers: authHeaders,
            validateStatus: () => true
        });
        assert.equal(getOther.status, 403);

        const cancelOther = await apiClient.post(`${baseUrl}/api/jobs/job-otro/cancel`, {}, {
            headers: authHeaders,
            validateStatus: () => true
        });
        assert.equal(cancelOther.status, 403);

        process.env.DEV_MOCK_USER_EMAIL = 'admin@donyeyo.com.ar';
        const getAsAdmin = await apiClient.get(`${baseUrl}/api/jobs/job-otro`, { headers: authHeaders });
        assert.equal(getAsAdmin.status, 200);
        assert.equal(getAsAdmin.data.jobId, 'job-otro');
    });

    it('POST /api/jobs/:jobId/retry solo reintenta fallidos/omitidos y excluye exitosos e inciertos', async () => {
        await repo.createJob({
            jobId: 'job-retry-src',
            createdBy: { email: 'operador@donyeyo.com.ar', name: 'Operador' },
            hojaRuta: { DOCNROINTERNO: 'HOJARUTA - 999' },
            transporte: validTransporte,
            remitos: [makeRemito('R-OK', 1), makeRemito('R-ERR', 2), makeRemito('R-UNC', 3)]
        });
        await repo.claimNextPendingJob('w-1');
        await repo.updateItem('job-retry-src', 0, { status: ITEM_STATUSES.SUCCESS, nroCOT: '11122233' });
        await repo.updateItem('job-retry-src', 1, { status: ITEM_STATUSES.ERROR, error: 'Timeout ARBA' });
        await repo.updateItem('job-retry-src', 2, {
            status: ITEM_STATUSES.UNCERTAIN,
            requiresVerification: true,
            error: 'Cancelado durante confirmación'
        });
        await repo.finalizeJob('job-retry-src', { status: JOB_STATUSES.COMPLETED_WITH_ERRORS, percent: 100 });

        const retryRes = await apiClient.post(
            `${baseUrl}/api/jobs/job-retry-src/retry`,
            {},
            { headers: authHeaders }
        );
        assert.equal(retryRes.status, 202);
        assert.equal(retryRes.data.parentJobId, 'job-retry-src');
        assert.equal(retryRes.data.totalRemitos, 1);
        assert.equal(retryRes.data.results[0].remitoId, 'R-ERR');
    });
});
