const crypto = require('crypto');
const ArbaService = require('../services/arbaService');
const ArbaPlaywrightService = require('../services/arbaPlaywrightService');
const FinnegansService = require('../services/finnegansService');
const MailerService = require('../services/mailerService');

const arba = new ArbaService();
const finnegans = new FinnegansService();

const jobsStore = new Map();
const jobControlStore = new Map();
const JOB_RETENTION_MS = 2 * 60 * 60 * 1000; // 2 horas

/**
 * Limpia jobs antiguos finalizados para evitar crecimiento indefinido de memoria.
 */
function _cleanupOldJobs() {
    const now = Date.now();
    for (const [id, job] of jobsStore.entries()) {
        if (job.status !== 'running' && now - job.startedAtMs > JOB_RETENTION_MS) {
            jobsStore.delete(id);
            jobControlStore.delete(id);
        }
    }
}

/**
 * Valida los datos obligatorios de vehículo y transportista.
 */
function _validarDatosTransporte(transporte = {}) {
    const errores = [];
    const cuit = String(transporte.cuitTransportista || '').replace(/\D/g, '');
    const razonSocial = String(transporte.razonSocialTransportista || '').trim();
    const patente = String(transporte.patente || '').toUpperCase().trim();
    const patenteAcoplado = String(transporte.patenteAcoplado || '').toUpperCase().trim();
    const fechaPartida = String(transporte.fechaPartida || '').trim();
    const horaPartida = String(transporte.horaPartida || '').trim();

    if (!razonSocial) errores.push('Transportista obligatorio');
    if (cuit.length !== 11) errores.push('CUIT del Transportista debe tener 11 dígitos');
    if (!patente || !/^[A-Z0-9]{6,7}$/.test(patente)) errores.push('Patente Camión inválida (6 o 7 caracteres alfanuméricos)');
    if (patenteAcoplado && !/^[A-Z0-9]{6,7}$/.test(patenteAcoplado)) errores.push('Patente Acoplado inválida (6 o 7 caracteres alfanuméricos)');
    if (!fechaPartida || !/^\d{4}-\d{2}-\d{2}$/.test(fechaPartida)) errores.push('Fecha de Partida inválida');
    if (!/^\d{4}$/.test(horaPartida)) {
        errores.push('Hora de Partida inválida (formato HHmm)');
    } else {
        const hh = parseInt(horaPartida.substring(0, 2), 10);
        const mm = parseInt(horaPartida.substring(2, 4), 10);
        if (hh > 23 || mm > 59) errores.push('Hora de Partida fuera de rango (0000 a 2359)');
    }

    return errores;
}

/**
 * Marca los remitos restantes a partir de startIndex como no procesados por cancelación.
 */
function _marcarRestantesComoOmitidos(job, startIndex) {
    for (let j = startIndex; j < job.results.length; j++) {
        job.results[j] = {
            ...job.results[j],
            pending: false,
            status: 'skipped',
            success: false,
            nroCOT: null,
            error: 'No procesado debido a la cancelación del proceso.'
        };
    }
}

/**
 * Ejecuta el ciclo por cada remito en segundo plano y envía el email resumen al finalizar o cancelar.
 */
async function _ejecutarJobRegeneracion(jobId, usuarioEjecutor, { hojaRuta, transporte, remitos, humanSimulation }) {
    const job = jobsStore.get(jobId);
    const control = jobControlStore.get(jobId);
    if (!job || !control) return;

    const total = remitos.length;
    const arbaPlaywright = new ArbaPlaywrightService();

    try {
        for (let i = 0; i < total; i++) {
            if (control.cancelled) {
                _marcarRestantesComoOmitidos(job, i);
                break;
            }

            const remito = remitos[i];
            const basePct = (i / total) * 90;
            const spanPct = 90 / total;
            const remitoLabel = remito.comprobante || remito.docNroInt || remito.id;

            job.currentRemitoIndex = i;
            job.results[i] = {
                ...job.results[i],
                pending: true,
                status: 'processing'
            };
            job.percent = Math.max(job.percent, Math.round(basePct + spanPct * 0.08));
            job.currentStepDescription = `Remito ${i + 1} de ${total} (${remitoLabel}): Consultando cabecera y detalle de productos en Finnegans...`;

            try {
                const detalleRaw = await finnegans.getDetalleRemitoCOT(remito.id);

                if (control.cancelled) {
                    job.results[i] = {
                        ...job.results[i],
                        pending: false,
                        status: 'cancelled',
                        success: false,
                        nroCOT: null,
                        error: `Cancelado por el usuario en: ${control.cancelledAtStep || job.currentStepDescription}`
                    };
                    _marcarRestantesComoOmitidos(job, i + 1);
                    break;
                }

                const filasReporte = Array.isArray(detalleRaw) ? detalleRaw : (detalleRaw ? [detalleRaw] : []);
                if (!filasReporte.length || !filasReporte[0]) {
                    throw new Error('No se pudo obtener el detalle de cabecera y productos desde Finnegans.');
                }

                const cabecera = filasReporte[0];
                const productos = filasReporte.map(fila => ({
                    codigoArba: fila.CODIGO_UNICO_PRODUCTO,
                    unidadMedida: fila.RENTAS_CODIGO_UNIDAD_MEDIDA,
                    cantidad: fila.CANTIDAD,
                    codigoPropio: fila.PROPIO_CODIGO_PRODUCTO,
                    descripcion: fila.PROPIO_DESCRIPCION_PRODUCTO,
                    unidadDescripcion: fila.PROPIO_DESCRIPCION_UNIDAD_MEDIDA,
                    cantidadAjustada: fila.CANTIDAD_AJUSTADA
                }));

                const resPlaywright = await arbaPlaywright.procesarRemito({
                    remito,
                    cabecera,
                    productos,
                    transporte,
                    humanSimulation,
                    isCancelled: () => control.cancelled,
                    onBrowserStarted: ({ browser, context }) => {
                        control.activeBrowser = browser;
                        control.activeContext = context;
                    },
                    onProgress: (stepMsg, subPercent) => {
                        if (control.cancelled) return;
                        const normalizedSub = Math.min(100, Math.max(0, Number(subPercent) || 0)) / 100;
                        job.percent = Math.min(90, Math.round(basePct + spanPct * (0.1 + 0.9 * normalizedSub)));
                        job.currentStepDescription = `Remito ${i + 1} de ${total} (${remitoLabel}): ${stepMsg}`;
                    }
                });

                if (resPlaywright.cancelled || control.cancelled) {
                    const punto = control.cancelledAtStep || job.currentStepDescription;
                    job.results[i] = {
                        remitoId: remito.id,
                        comprobante: remito.comprobante || remitoLabel,
                        docNroInt: remito.docNroInt || '',
                        cliente: remito.cliente || cabecera.DESTINATARIO_RAZON_SOCIAL || '',
                        importeTotal: remito.importeTotal ?? null,
                        cantidadProductos: productos.length,
                        pending: false,
                        status: 'cancelled',
                        success: false,
                        nroCOT: null,
                        error: `Cancelado por el usuario en: ${punto}`,
                        detalle: resPlaywright.detalle,
                        archivo: resPlaywright.archivo
                    };
                    _marcarRestantesComoOmitidos(job, i + 1);
                    break;
                }

                const firstErr = resPlaywright.errores?.[0];
                const errorTexto = firstErr
                    ? (firstErr.codigo && firstErr.codigo !== 'UNKNOWN' ? `[${firstErr.codigo}] ${firstErr.descripcion}` : firstErr.descripcion)
                    : 'Error no identificado en plataforma ARBA';

                job.results[i] = {
                    remitoId: remito.id,
                    comprobante: remito.comprobante || remitoLabel,
                    docNroInt: remito.docNroInt || '',
                    cliente: remito.cliente || cabecera.DESTINATARIO_RAZON_SOCIAL || '',
                    importeTotal: remito.importeTotal ?? null,
                    cantidadProductos: productos.length,
                    pending: false,
                    status: resPlaywright.success ? 'success' : 'error',
                    success: !!resPlaywright.success,
                    nroCOT: resPlaywright.nroCOT || null,
                    error: resPlaywright.success ? null : errorTexto,
                    detalle: resPlaywright.detalle,
                    archivo: resPlaywright.archivo
                };
            } catch (remitoErr) {
                if (control.cancelled) {
                    const punto = control.cancelledAtStep || job.currentStepDescription;
                    job.results[i] = {
                        ...job.results[i],
                        pending: false,
                        status: 'cancelled',
                        success: false,
                        nroCOT: null,
                        error: `Cancelado por el usuario en: ${punto}`
                    };
                    _marcarRestantesComoOmitidos(job, i + 1);
                    break;
                }

                console.error(`[COT Job ${jobId}] Error controlado en remito ${remitoLabel}:`, remitoErr.message);
                job.results[i] = {
                    ...job.results[i],
                    pending: false,
                    status: 'error',
                    success: false,
                    nroCOT: null,
                    error: remitoErr.message || 'Error inesperado procesando el remito.'
                };
            }

            job.percent = Math.round(((i + 1) / total) * 90);
        }

        const wasCancelled = control.cancelled;
        const puntoCancelacion = control.cancelledAtStep || job.currentStepDescription;

        job.percent = wasCancelled ? Math.min(95, Math.max(5, job.percent)) : 95;
        job.currentStepDescription = wasCancelled
            ? 'Proceso cancelado. Generando y enviando resumen por email...'
            : 'Generando resumen y enviando notificación por email...';

        const mailer = new MailerService();
        const emailSummary = await mailer.enviarResumenRegeneracionCOT({
            hojaRuta,
            transporte,
            usuarioEjecutor,
            resultados: job.results,
            fechaInicio: job.startedAt,
            duracionMs: Date.now() - job.startedAtMs,
            cancelado: wasCancelled,
            puntoCancelacion: wasCancelled ? puntoCancelacion : null,
            fechaCancelacion: control.cancelRequestedAt
        });

        job.emailSummary = emailSummary;
        job.finishedAt = new Date().toISOString();

        if (wasCancelled) {
            job.status = 'cancelled';
            job.cancelled = true;
            job.cancelledAtStep = puntoCancelacion;
            job.currentStepDescription = emailSummary.sent
                ? `Proceso cancelado en "${puntoCancelacion}". Resumen enviado por email a ${emailSummary.recipients.join(', ')}.`
                : `Proceso cancelado en "${puntoCancelacion}". No se pudo enviar el email de resumen (${emailSummary.error || 'SMTP no configurado'}).`;
        } else {
            job.percent = 100;
            job.status = 'completed';
            job.cancelled = false;
            job.cancelledAtStep = null;
            job.currentStepDescription = emailSummary.sent
                ? `Proceso finalizado. Resumen enviado por email a ${emailSummary.recipients.join(', ')}.`
                : `Proceso finalizado. No se pudo enviar el email de resumen (${emailSummary.error || 'SMTP no configurado'}).`;
        }
    } catch (fatalErr) {
        console.error(`[COT Job ${jobId}] Error general controlado:`, fatalErr.message);
        job.status = 'error';
        job.error = fatalErr.message;
        job.finishedAt = new Date().toISOString();
        job.currentStepDescription = `Proceso interrumpido: ${fatalErr.message}`;
    } finally {
        control.activeContext = null;
        control.activeBrowser = null;
    }
}

/**
 * Inicia un proceso cíclico de regeneración COT en segundo plano (Playwright + email).
 * POST /api/cot/regenerar-lote
 */
const iniciarRegeneracionLote = async (req, res) => {
    try {
        _cleanupOldJobs();

        const { hojaRuta = {}, transporte = {}, remitos = [], humanSimulation } = req.body || {};

        if (!Array.isArray(remitos) || remitos.length === 0) {
            return res.status(400).json({ error: 'Debe seleccionar al menos un remito para regenerar.' });
        }

        const erroresValidacion = _validarDatosTransporte(transporte);
        if (erroresValidacion.length > 0) {
            return res.status(400).json({
                error: `Datos de transporte inválidos: ${erroresValidacion.join('. ')}.`
            });
        }

        const jobId = crypto.randomUUID();
        const now = Date.now();

        const initialJob = {
            jobId,
            status: 'running',
            percent: 0,
            currentStepDescription: 'Preparando ejecución en segundo plano...',
            currentRemitoIndex: 0,
            totalRemitos: remitos.length,
            startedAt: new Date(now).toISOString(),
            startedAtMs: now,
            finishedAt: null,
            cancelled: false,
            cancelledAtStep: null,
            hojaRuta,
            transporte: {
                ...transporte,
                cuitTransportista: String(transporte.cuitTransportista || '').replace(/\D/g, ''),
                patente: String(transporte.patente || '').toUpperCase().trim(),
                patenteAcoplado: String(transporte.patenteAcoplado || '').toUpperCase().trim()
            },
            results: remitos.map(r => ({
                remitoId: r.id,
                comprobante: r.comprobante || r.docNroInt || String(r.id),
                docNroInt: r.docNroInt || '',
                cliente: r.cliente || '',
                importeTotal: r.importeTotal ?? null,
                cantidadProductos: r.cantidadItems ?? null,
                pending: true,
                status: 'pending',
                success: false,
                nroCOT: null,
                error: null
            })),
            emailSummary: { sent: false, recipients: [], error: null },
            error: null
        };

        jobsStore.set(jobId, initialJob);
        jobControlStore.set(jobId, {
            cancelled: false,
            cancelRequestedAt: null,
            cancelledAtStep: null,
            cancelledBy: null,
            activeBrowser: null,
            activeContext: null
        });

        setImmediate(() => {
            _ejecutarJobRegeneracion(jobId, req.user, {
                hojaRuta,
                transporte: initialJob.transporte,
                remitos,
                humanSimulation
            });
        });

        res.status(202).json({
            jobId,
            status: initialJob.status,
            totalRemitos: initialJob.totalRemitos
        });
    } catch (error) {
        console.error('[COT] Error iniciando lote de regeneración:', error.message);
        res.status(500).json({ error: 'No se pudo iniciar el proceso de regeneración.' });
    }
};

/**
 * Cancela inmediatamente un lote en ejecución, cierra el navegador en curso y dispara el informe por email.
 * POST /api/cot/regenerar-lote/:jobId/cancelar
 */
const cancelarRegeneracionLote = async (req, res) => {
    const { jobId } = req.params;
    const job = jobsStore.get(jobId);
    const control = jobControlStore.get(jobId);

    if (!job || !control) {
        return res.status(404).json({ error: 'Proceso de regeneración no encontrado o expirado.' });
    }

    if (job.status !== 'running') {
        return res.json({
            jobId,
            status: job.status,
            alreadyFinished: true,
            message: 'El proceso ya había finalizado.'
        });
    }

    if (!control.cancelled) {
        control.cancelled = true;
        control.cancelRequestedAt = new Date().toISOString();
        control.cancelledAtStep = job.currentStepDescription;
        control.cancelledBy = req.user?.email || 'usuario';
        job.currentStepDescription = `Cancelando proceso inmediatamente (detenido en: ${control.cancelledAtStep})...`;

        console.warn(`[COT Job ${jobId}] Cancelación solicitada por ${control.cancelledBy} en: ${control.cancelledAtStep}`);

        if (control.activeContext) {
            control.activeContext.close().catch(() => {});
        }
        if (control.activeBrowser) {
            control.activeBrowser.close().catch(() => {});
        }
    }

    res.json({
        jobId,
        cancelling: true,
        cancelledAtStep: control.cancelledAtStep
    });
};

/**
 * Devuelve el progreso y resultados acumulados de un lote en ejecución, finalizado o cancelado.
 * GET /api/cot/regenerar-lote/:jobId
 */
const obtenerEstadoLote = (req, res) => {
    const { jobId } = req.params;
    const job = jobsStore.get(jobId);

    if (!job) {
        return res.status(404).json({ error: 'Proceso de regeneración no encontrado o expirado.' });
    }

    res.json({
        jobId: job.jobId,
        status: job.status,
        percent: job.percent,
        currentStepDescription: job.currentStepDescription,
        currentRemitoIndex: job.currentRemitoIndex,
        totalRemitos: job.totalRemitos,
        startedAt: job.startedAt,
        finishedAt: job.finishedAt,
        cancelled: !!job.cancelled,
        cancelledAtStep: job.cancelledAtStep || null,
        results: job.results,
        emailSummary: job.emailSummary,
        error: job.error
    });
};

/**
 * Regenerar COT individual (compatibilidad con endpoint directo).
 * POST /api/cot/regenerar
 */
const regenerarCOT = async (req, res) => {
    try {
        let datos = req.body;

        if (Buffer.isBuffer(datos)) {
            datos = JSON.parse(datos.toString('utf-8'));
        } else if (typeof datos === 'string') {
            datos = JSON.parse(datos);
        }

        const camposRequeridos = ['cuitTransportista', 'patente', 'fechaPartida'];
        const faltantes = camposRequeridos.filter(c => !datos[c]);
        if (faltantes.length > 0) {
            return res.status(400).json({
                error: `Campos requeridos faltantes: ${faltantes.join(', ')}`
            });
        }

        const contenidoArchivo = arba.generarArchivoCOT(datos);
        const resultado = await arba.enviarCOT(contenidoArchivo.contenido, contenidoArchivo.nombreArchivo);

        res.json({
            success: resultado.success,
            nroCOT: resultado.nroCOT,
            errores: resultado.errores,
            archivoGenerado: contenidoArchivo
        });
    } catch (error) {
        console.error('[COT] Error regenerando COT:', error.message);
        res.status(500).json({
            error: 'Error regenerando COT.',
            detalle: error.message
        });
    }
};

/**
 * Preview del archivo COT sin enviarlo a ARBA.
 * POST /api/cot/preview
 */
const previewCOT = async (req, res) => {
    try {
        const datos = req.body;
        const preview = arba.generarArchivoCOT(datos);

        res.json({
            success: true,
            ...preview
        });
    } catch (error) {
        console.error('[COT] Error generando preview:', error.message);
        res.status(500).json({
            error: 'Error generando preview del COT.',
            detalle: error.message
        });
    }
};

module.exports = {
    iniciarRegeneracionLote,
    cancelarRegeneracionLote,
    obtenerEstadoLote,
    regenerarCOT,
    previewCOT
};
