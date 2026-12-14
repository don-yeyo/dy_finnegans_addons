const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');

const ArbaPlaywrightService = require('../services/arbaPlaywrightService');
const CotWorker = require('../worker/cotWorker');
const { JOB_STATUSES, MemoryJobRepository } = require('../repositories/jobRepository');

const makeItem = (idx, familiaCodigo, cantidad, codigoArba = '190220') => ({
    index: idx,
    codigoPropio: `PROD-${idx}`,
    codigoArba,
    unidadMedida: '3',
    unidadDescripcion: 'Unidades',
    cantidadNumerica: cantidad,
    cantidad,
    cantidadTexto: String(cantidad),
    descripcion: `Producto ${idx}`,
    familiaCodigo
});

describe('Agrupamiento de productos por rubro/familia (ARBA_AGRUPAR_PRODUCTOS_SIEMPRE)', () => {
    const prevSiempre = process.env.ARBA_AGRUPAR_PRODUCTOS_SIEMPRE;
    const prevExcedente = process.env.ARBA_AGRUPAR_PRODUCTOS_EXCEDENTE;
    const prevMax = process.env.ARBA_MAX_PRODUCTOS_TABLA;

    beforeEach(() => {
        delete process.env.ARBA_AGRUPAR_PRODUCTOS_SIEMPRE;
        process.env.ARBA_AGRUPAR_PRODUCTOS_EXCEDENTE = 'true';
        process.env.ARBA_MAX_PRODUCTOS_TABLA = '30';
    });

    after(() => {
        if (prevSiempre === undefined) delete process.env.ARBA_AGRUPAR_PRODUCTOS_SIEMPRE;
        else process.env.ARBA_AGRUPAR_PRODUCTOS_SIEMPRE = prevSiempre;

        if (prevExcedente === undefined) delete process.env.ARBA_AGRUPAR_PRODUCTOS_EXCEDENTE;
        else process.env.ARBA_AGRUPAR_PRODUCTOS_EXCEDENTE = prevExcedente;

        if (prevMax === undefined) delete process.env.ARBA_MAX_PRODUCTOS_TABLA;
        else process.env.ARBA_MAX_PRODUCTOS_TABLA = prevMax;
    });

    it('con ARBA_AGRUPAR_PRODUCTOS_SIEMPRE=false no agrupa remitos con <= 30 ítems', () => {
        process.env.ARBA_AGRUPAR_PRODUCTOS_SIEMPRE = 'false';
        const svc = new ArbaPlaywrightService();
        assert.equal(svc.agruparProductosSiempre, false);
        assert.equal(svc.shouldAgruparProductos(8), false);

        const items = [
            makeItem(1, 'PAS', 5),
            makeItem(2, 'PAS', 3),
            makeItem(3, 'HOJ', 4, '210690'),
            makeItem(4, 'HOJ', 6, '210690')
        ];
        const res = svc._agruparProductosEscalonadoPorFamilia(items);
        assert.equal(res.applied, false);
        assert.equal(res.items.length, 4);
    });

    it('con ARBA_AGRUPAR_PRODUCTOS_SIEMPRE=true agrupa todos los rubros aunque haya pocos ítems', () => {
        process.env.ARBA_AGRUPAR_PRODUCTOS_SIEMPRE = 'true';
        const svc = new ArbaPlaywrightService();
        assert.equal(svc.agruparProductosSiempre, true);
        assert.equal(svc.shouldAgruparProductos(8), true);
        assert.equal(svc.shouldAgruparProductos(1), false);

        const items = [
            makeItem(1, 'PAS', 10),
            makeItem(2, 'PAS', 5),
            makeItem(3, 'PAS', 2.5),
            makeItem(4, 'HOJ', 4, '210690'),
            makeItem(5, 'HOJ', 6, '210690'),
            makeItem(6, 'HOJ', 1, '210690'),
            makeItem(7, 'PAN', 8, '210690'),
            makeItem(8, 'PAN', 12, '210690')
        ];

        const res = svc._agruparProductosEscalonadoPorFamilia(items);
        assert.equal(res.applied, true);
        assert.equal(res.etapasAplicadas.length, 3);
        assert.equal(res.items.length, 3);
        assert.equal(res.items[0].codigoArba, '190220');
        assert.equal(res.items[0].cantidadTexto, '17.50');
        assert.equal(res.items[1].codigoArba, '210690');
        assert.equal(res.items[1].cantidadTexto, '11');
        assert.equal(res.items[2].codigoArba, '210690');
        assert.equal(res.items[2].cantidadTexto, '20');
    });

    it('con ARBA_AGRUPAR_PRODUCTOS_SIEMPRE=false y > 30 ítems frena el escalonamiento apenas baja a <= 30', () => {
        process.env.ARBA_AGRUPAR_PRODUCTOS_SIEMPRE = 'false';
        const svc = new ArbaPlaywrightService();

        const items = [];
        for (let i = 1; i <= 10; i++) items.push(makeItem(i, 'PAS', 1));
        for (let i = 11; i <= 22; i++) items.push(makeItem(i, 'HOJ', 1, '210690'));
        for (let i = 23; i <= 32; i++) items.push(makeItem(i, 'PAN', 1, '210690'));

        const res = svc._agruparProductosEscalonadoPorFamilia(items);
        assert.equal(res.applied, true);
        // Al agrupar PAS (10 -> 1 fila), baja de 32 a 23 filas (<= 30) y detiene sin tocar HOJ ni PAN
        assert.equal(res.etapasAplicadas.length, 1);
        assert.equal(res.items.length, 23);
    });

    it('CotWorker consulta familias en Finnegans cuando ARBA_AGRUPAR_PRODUCTOS_SIEMPRE=true incluso con <= 30 ítems', async () => {
        process.env.ARBA_AGRUPAR_PRODUCTOS_SIEMPRE = 'true';
        const repo = new MemoryJobRepository();
        let enriquecerCalls = 0;

        const svc = new ArbaPlaywrightService();
        const worker = new CotWorker({
            repo,
            recyclePageEvery: 0,
            finnegansFactory: () => ({
                getDetalleRemitoCOT: async () => [{ DOCNROINT: 'DOC-1' }],
                prepararItemsArbaDesdeDetalle: async () => [
                    makeItem(1, '', 5),
                    makeItem(2, '', 3),
                    makeItem(3, '', 4, '210690'),
                    makeItem(4, '', 6, '210690')
                ],
                resolverDestinatarioEntrega: async () => ({
                    cuit: '20123456789',
                    provinciaArbaCode: 'B',
                    localidadNombre: 'CHACABUCO',
                    calle: 'Calle',
                    numero: '10'
                }),
                enriquecerFamiliasProductos: async (items) => {
                    enriquecerCalls++;
                    return items.map((it, idx) => ({ ...it, familiaCodigo: idx < 2 ? 'PAS' : 'HOJ' }));
                }
            }),
            arbaPlaywrightFactory: () => ({
                cotMode: 'PLAYWRIGHT',
                maxProductosTabla: svc.maxProductosTabla,
                agruparProductosExcedente: svc.agruparProductosExcedente,
                agruparProductosSiempre: svc.agruparProductosSiempre,
                shouldAgruparProductos: (n) => svc.shouldAgruparProductos(n),
                iniciarSesionArba: async () => ({
                    activePage: { isClosed: () => false, close: async () => {} },
                    context: { close: async () => {} },
                    browser: { close: async () => {}, process: () => null }
                }),
                procesarRemitoEnSesion: async (_s, { productos }) => {
                    const grouped = svc._agruparProductosEscalonadoPorFamilia(productos);
                    assert.equal(grouped.items.length, 2);
                    return { success: true, nroCOT: '55566677', errores: [] };
                },
                cerrarSesionArba: async () => {},
                forceCloseBrowser: async () => ({ closed: true })
            }),
            mailerFactory: () => ({
                enviarResumenRegeneracionCOT: async () => ({ sent: false, recipients: [], error: null })
            })
        });

        await repo.createJob({
            jobId: 'job-always-group',
            createdBy: { email: 'user@donyeyo.com.ar' },
            transporte: { razonSocialTransportista: 'PROPIO', cuitTransportista: '30643380265', patente: 'AF326NI', fechaPartida: '2026-12-12', horaPartida: '1000' },
            remitos: [{ id: 'REM-G1', comprobante: 'R-0005-00000001' }]
        });

        await worker.runOnce();
        const job = await repo.getJobById('job-always-group');
        assert.equal(job.status, JOB_STATUSES.COMPLETED);
        assert.equal(enriquecerCalls, 1);
    });
});
