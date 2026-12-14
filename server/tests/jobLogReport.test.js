const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function loadModule() {
    const abs = path.resolve(__dirname, '../../client/src/utils/jobLogReport.js');
    return import(pathToFileURL(abs).href);
}

describe('jobLogReport (informe texto + HTML inline para portapapeles)', () => {
    const sampleJob = {
        jobId: 'job-report-123',
        status: 'completed_with_errors',
        percent: 100,
        hojaRutaNro: 'HOJARUTA - 25543',
        startedAt: '2026-12-14T11:00:00.000Z',
        finishedAt: '2026-12-14T11:05:30.000Z',
        totalRemitos: 2,
        processedCount: 2,
        successCount: 1,
        errorCount: 1,
        cancelledCount: 0,
        uncertainCount: 0,
        currentStepDescription: 'Proceso finalizado con 1 exitoso(s) y 1 con error.',
        results: [
            {
                remitoId: 'R-1',
                comprobante: 'R-0005-00000001',
                cliente: 'Cliente <Uno>',
                status: 'success',
                nroCOT: '12345678',
                error: null
            },
            {
                remitoId: 'R-2',
                comprobante: 'R-0005-00000002',
                cliente: 'Cliente & Dos',
                status: 'error',
                nroCOT: null,
                error: 'Timeout <script>alert(1)</script> en ARBA'
            }
        ]
    };

    it('escapa HTML/XSS, redacta secretos e incluye todas las entradas cronológicas del log', async () => {
        const mod = await loadModule();
        const logs = Array.from({ length: 50 }, (_, idx) => ({
            id: idx + 1,
            level: idx === 49 ? 'ERROR' : (idx === 10 ? 'SUCCESS' : (idx === 5 ? 'WARNING' : 'INFO')),
            step: `STEP_${idx + 1}`,
            message: idx === 0
                ? 'Inicio Bearer eyJhbGciOi.payload.sig password=SuperSecret <img src=x onerror=alert(1)>'
                : `Evento número ${idx + 1}`,
            createdAt: '2026-12-14T11:01:00.000Z'
        }));

        const plain = mod.buildLogReportPlainText(sampleJob, logs);
        assert.match(plain, /job-report-123/);
        assert.match(plain, /Finalizado con errores \(100%\)/);
        assert.match(plain, /12345678/);
        assert.match(plain, /Evento número 50/);
        assert.doesNotMatch(plain, /eyJhbGciOi/);
        assert.doesNotMatch(plain, /SuperSecret/);
        assert.match(plain, /\[REDACTED\]/);

        const html = mod.buildLogReportHtml(sampleJob, logs);
        assert.match(html, /style="/);
        assert.match(html, /job-report-123/);
        assert.match(html, /50 entradas/);
        assert.match(html, /Evento número 50/);
        assert.match(html, /Cliente &lt;Uno&gt;/);
        assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
        assert.doesNotMatch(html, /<script>/);
        assert.doesNotMatch(html, /<img src=x/);
        assert.doesNotMatch(html, /SuperSecret/);
        assert.match(html, /#b91c1c/); // nivel ERROR diferenciado
        assert.match(html, /#047857/); // nivel SUCCESS diferenciado
        assert.match(html, /#b45309/); // nivel WARNING diferenciado
    });
});
