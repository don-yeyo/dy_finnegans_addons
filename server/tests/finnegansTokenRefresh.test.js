const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const FinnegansService = require('../services/finnegansService');

const originalAxiosGet = axios.get;

afterEach(() => {
    axios.get = originalAxiosGet;
    delete process.env.FINNEGANS_TOKEN_TTL_MIN;
});

function makeHttpError(status, message = `Request failed with status code ${status}`) {
    const err = new Error(message);
    err.response = { status };
    return err;
}

describe('FinnegansService - renovación automática de token OAuth2 ante HTTP 401', () => {
    it('renueva token ante HTTP 401 en query() y enriquecerFamiliasProductos()', async () => {
        let tokenCount = 0;
        const usedTokens = [];

        axios.get = async (url, config = {}) => {
            if (url.includes('/oauth/token')) {
                tokenCount++;
                return { data: `TOKEN_${tokenCount}` };
            }
            const used = config?.params?.ACCESS_TOKEN;
            usedTokens.push(used);
            if (used === 'TOKEN_1') {
                throw makeHttpError(401);
            }
            return { data: { Codigo: '20321C', ProductoFamiliaCodigo: 'PAS' } };
        };

        const svc = new FinnegansService();
        svc.tokenUrl = 'https://mock.finnegans.test/oauth/token';
        svc.apiBase = 'https://mock.finnegans.test/api';
        svc.clientId = 'cid';
        svc.clientSecret = 'csec';

        const items = [{ codigoPropio: '20321C' }];
        const res = await svc.enriquecerFamiliasProductos(items);

        assert.equal(tokenCount, 2);
        assert.deepEqual(usedTokens, ['TOKEN_1', 'TOKEN_2']);
        assert.equal(res[0].familiaCodigo, 'PAS');
    });

    it('renueva token ante HTTP 401 en executeReport() y deduplica refresh concurrente', async () => {
        let tokenCalls = 0;
        let activeCalls = 0;

        axios.get = async (url, config = {}) => {
            if (url.includes('/oauth/token')) {
                tokenCalls++;
                await new Promise(r => setTimeout(r, 25));
                return { data: `TOK_CONC_${tokenCalls}` };
            }
            activeCalls++;
            if (config?.params?.ACCESS_TOKEN === 'TOK_CONC_1') {
                throw makeHttpError(401);
            }
            return { data: [{ ok: true }] };
        };

        const svc = new FinnegansService();
        svc.tokenUrl = 'https://mock.finnegans.test/oauth/token';
        svc.apiBase = 'https://mock.finnegans.test/api';
        svc.clientId = 'cid';
        svc.clientSecret = 'csec';

        // Dos llamadas concurrentes sin token previo deben pedir un único token inicial
        const [r1, r2] = await Promise.all([
            svc.executeReport('REP_A'),
            svc.executeReport('REP_B')
        ]);

        assert.deepEqual(r1, [{ ok: true }]);
        assert.deepEqual(r2, [{ ok: true }]);
        assert.equal(tokenCalls, 2); // 1 inicial compartido + 1 refresh compartido tras 401
        assert.ok(activeCalls >= 4);
    });

    it('no entra en bucle infinito si el segundo intento también devuelve 401', async () => {
        let tokenCalls = 0;
        let apiCalls = 0;

        axios.get = async (url) => {
            if (url.includes('/oauth/token')) {
                tokenCalls++;
                return { data: `BAD_TOK_${tokenCalls}` };
            }
            apiCalls++;
            throw makeHttpError(401);
        };

        const svc = new FinnegansService();
        svc.tokenUrl = 'https://mock.finnegans.test/oauth/token';
        svc.apiBase = 'https://mock.finnegans.test/api';
        svc.clientId = 'cid';
        svc.clientSecret = 'csec';

        await assert.rejects(() => svc.query('producto/123'), (err) => err.response?.status === 401);
        assert.equal(tokenCalls, 2);
        assert.equal(apiCalls, 2);
    });
});
