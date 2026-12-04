const crypto = require('crypto');
const axios = require('axios');
const ArbaService = require('../services/arbaService');
const FinnegansService = require('../services/finnegansService');
const MailerService = require('../services/mailerService');
const jobStore = require('../services/jobStoreService');

const arba = new ArbaService();
const finnegans = new FinnegansService();

const JOB_LOG_MAX_LINES = parseInt(process.env.ARBA_JOB_LOG_MAX_LINES, 10) || 2000;

/**
 * Obtiene el secreto compartido para autenticar invocaciones internas al Background Worker.
 */
function getInternalWorkerSecret() {
    return (process.env.INTERNAL_WORKER_SECRET || '').trim();
}

/**
 * Resuelve la URL base del sitio Netlify actual para invocar /.netlify/functions/cot-worker-background.
 */
function _resolveWorkerBaseUrl(req) {
    const explicit = (process.env.NETLIFY_WORKER_BASE_URL || '').trim();
    if (explicit) return explicit.replace(/\/+$/, '');

    const contextUrl = process.env.CONTEXT && process.env.CONTEXT !== 'production'
        ? (process.env.DEPLOY_PRIME_URL || '').trim()
        : '';
    const netlifyUrl = (contextUrl || process.env.URL || process.env.DEPLOY_PRIME_URL || '').trim();
    if (netlifyUrl) return netlifyUrl.replace(/\/+$/, '');

    const proto = String(req?.headers?.['x-forwarded-proto'] || req?.protocol || 'https').split(',')[0].trim();
    const host = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').split(',')[0].trim();
    if (host) return `${proto}://${host}`.replace(/\/+$/, '');

    throw new Error('No se pudo determinar la URL base para despachar la Netlify Background Function.');
}

/**
 * Despacha la ejecución asíncrona del lote hacia /.netlify/functions/cot-worker-background.
 */
async function _dispatchBackgroundWorker(req, workerPayload) {
    const secret = getInternalWorkerSecret();
    if (!secret) {
        throw new Error('INTERNAL_WORKER_SECRET no está configurada en el entorno de Netlify.');
    }

    const baseUrl = _resolveWorkerBaseUrl(req);
    const workerUrl = `${baseUrl}/.netlify/functions/cot-worker-background`;
    const timeoutMs = parseInt(process.env.NETLIFY_WORKER_DISPATCH_TIMEOUT_MS, 10) || 15000;

    console.log(`[COT Job ${workerPayload?.jobId || '-'}] Despachando Background Worker hacia ${workerUrl}...`);
    const response = await axios.post(workerUrl, workerPayload, {
        headers: {
            'Content-Type': 'application/json',
            'x-internal-worker-secret': secret
        },
        timeout: timeoutMs,
        validateStatus: (status) => status >= 200 && status < 300
    });

    console.log(`[COT Job ${workerPayload?.jobId || '-'}] Background Worker aceptado (HTTP ${response.status}).`);
    return response.status;
}

/**
 * Crea un recolector de logs en memoria por lote (sin acceso a disco, apto serverless/Netlify).
 */
function _createMemoryLogger(timeZone = process.env.ARBA_TIMEZONE || 'America/Argentina/Buenos_Aires') {
    const lines = [];
    let lastProgressMsg = '';

    const append = (level = 'info', msg = '') => {
        if (lines.length >= JOB_LOG_MAX_LINES) {
            if (lines.length === JOB_LOG_MAX_LINES) {
                lines.push(`[LOG_TRUNCATED] Límite máximo alcanzado (${JOB_LOG_MAX_LINES} líneas).`);
            }
            return;
        }
        const ts = new Date().toLocaleString('sv-SE', { timeZone, hour12: false });
        lines.push(`[${ts}] [${String(level).toUpperCase()}] ${msg}`);
    };

    const appendProgress = (msg) => {
        if (!msg || msg === lastProgressMsg) return;
        lastProgressMsg = msg;
        append('progress', msg);
    };

    return { lines, append, appendProgress };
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
 * Construye una estructura inicial de job (usada al crear el lote o como respaldo en el worker).
 */
function _buildInitialJob(jobId, { hojaRuta = {}, transporte = {}, remitos = [] }) {
    const now = Date.now();
    return {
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
}

/**
 * Ejecuta el ciclo por cada remito en segundo plano (local o Background Worker) y envía el email resumen al finalizar o cancelar.
 */
async function ejecutarJobRegeneracion(jobId, usuarioEjecutor, { hojaRuta, transporte, remitos, humanSimulation }) {
    const isPersistent = jobStore.isPersistent();
    const progressPersistMs = parseInt(process.env.COT_JOB_PROGRESS_PERSIST_MS, 10) || 1500;
    const cancelPollMs = parseInt(process.env.COT_JOB_CANCEL_POLL_MS, 10) || 1500;
    const total = Array.isArray(remitos) ? remitos.length : 0;

    let job = null;
    let control = jobStore.getOrCreateLocalControl(jobId);
    let lastPersistedAt = 0;
    let persistChain = Promise.resolve();
    let cancelPollTimer = null;
    let pollingCancel = false;
    let arbaSession = null;
    let arbaPlaywright = null;
    let logger = null;

    const persistJob = (force = false) => {
        if (!isPersistent || !job) return Promise.resolve();
        const now = Date.now();
        if (!force && now - lastPersistedAt < progressPersistMs) {
            return Promise.resolve();
        }
        lastPersistedAt = now;
        const snapshot = JSON.parse(JSON.stringify(job));
        persistChain = persistChain
            .then(() => jobStore.saveJob(jobId, snapshot))
            .catch((err) => {
                console.warn(`[COT Job ${jobId}] Error persistiendo estado en Netlify Blobs:`, err.message);
            });
        return persistChain;
    };

    const syncCancelSignal = async () => {
        if (pollingCancel || control.cancelled || !job) return;
        pollingCancel = true;
        try {
            const sig = await jobStore.getCancelSignal(jobId);
            if (sig?.cancelled && !control.cancelled) {
                control.cancelled = true;
                control.cancelRequestedAt = sig.cancelRequestedAt || new Date().toISOString();
                control.cancelledAtStep = sig.cancelledAtStep || job.currentStepDescription;
                control.cancelledBy = sig.cancelledBy || 'usuario';
                logger?.append('warn', `Señal de cancelación recibida (${control.cancelledBy}) en "${control.cancelledAtStep}". Cerrando navegador...`);
                if (control.activeContext) control.activeContext.close().catch(() => {});
                if (control.activeBrowser) control.activeBrowser.close().catch(() => {});
            }
        } catch (sigErr) {
            console.warn(`[COT Job ${jobId}] Error verificando señal de cancelación:`, sigErr.message);
        } finally {
            pollingCancel = false;
        }
    };

    try {
        job = await jobStore.getJob(jobId);
        if (!job) {
            console.warn(`[COT Job ${jobId}] Estado inicial no encontrado en jobStore (${jobStore.getDriver()}); reconstruyendo respaldo en el worker.`);
            job = _buildInitialJob(jobId, { hojaRuta, transporte, remitos });
        }

        job.percent = Math.max(job.percent || 0, 2);
        job.currentStepDescription = 'Worker iniciado. Preparando navegador headless...';
        await persistJob(true);

        const ArbaPlaywrightService = require('../services/arbaPlaywrightService');
        arbaPlaywright = new ArbaPlaywrightService();
        logger = _createMemoryLogger();

        logger.append('info', `=== INICIO JOB ${jobId} (driver=${jobStore.getDriver()}, serverless=${arbaPlaywright.isServerless}) ===`);
        logger.append('info', `Operador: ${usuarioEjecutor?.name || '-'} (${usuarioEjecutor?.email || '-'})`);
        logger.append('info', `Hoja de Ruta: ${hojaRuta?.DOCNROINTERNO || hojaRuta?.docNroInternal || '-'} | Viaje: ${hojaRuta?.VIAJE || '-'}`);
        logger.append('info', `Transporte: ${transporte?.razonSocialTransportista || '-'} (CUIT: ${transporte?.cuitTransportista || '-'}) | Patente: ${transporte?.patente || '-'} | Acoplado: ${transporte?.patenteAcoplado || 'N/A'} | Salida: ${transporte?.fechaPartida || '-'} ${transporte?.horaPartida || '-'}`);
        logger.append('info', `Remitos seleccionados (${total}): ${remitos.map(r => r.comprobante || r.docNroInt || r.id).join(', ')}`);
        logger.append('info', `Config ARBA: mode=${arbaPlaywright.cotMode} supervisor=${arbaPlaywright.supervisorMode} finalConfirm=${arbaPlaywright.finalConfirmEnabled} maxTabla=${arbaPlaywright.maxProductosTabla} agruparExcedente=${arbaPlaywright.agruparProductosExcedente}`);

        if (isPersistent) {
            await syncCancelSignal();
            cancelPollTimer = setInterval(syncCancelSignal, cancelPollMs);
        }

        if (!control.cancelled && arbaPlaywright.cotMode !== 'HTTP_TXT') {
            job.percent = 4;
            job.currentStepDescription = 'Iniciando navegador y autenticando sesión única en ARBA...';
            logger.appendProgress(job.currentStepDescription);
            await persistJob(true);
            arbaSession = await arbaPlaywright.iniciarSesionArba({
                humanSimulation,
                isCancelled: () => control.cancelled,
                onLog: logger.append,
                onBrowserStarted: ({ browser, context }) => {
                    control.activeBrowser = browser;
                    control.activeContext = context;
                },
                onProgress: (stepMsg, subPercent) => {
                    if (control.cancelled) return;
                    const pct = Math.min(8, Math.max(4, Math.round(Number(subPercent) || 4)));
                    job.percent = Math.max(job.percent, pct);
                    job.currentStepDescription = stepMsg;
                    logger.appendProgress(stepMsg);
                    persistJob(false);
                }
            });
        }

        for (let i = 0; i < total; i++) {
            if (control.cancelled) {
                _marcarRestantesComoOmitidos(job, i);
                await persistJob(true);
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
            logger.appendProgress(job.currentStepDescription);
            await persistJob(true);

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
                    await persistJob(true);
                    break;
                }

                const filasReporte = Array.isArray(detalleRaw) ? detalleRaw : (detalleRaw ? [detalleRaw] : []);
                if (!filasReporte.length || !filasReporte[0]) {
                    throw new Error('No se pudo obtener el detalle de cabecera y productos desde Finnegans.');
                }

                const cabecera = filasReporte[0];
                const [productos, destinatario] = await Promise.all([
                    finnegans.prepararItemsArbaDesdeDetalle(filasReporte),
                    finnegans.resolverDestinatarioEntrega(remito, cabecera)
                ]);
                logger.append('info', `Remito ${remitoLabel}: ${productos.length} ítem(s) en Finnegans | Destinatario CUIT=${destinatario?.cuit || '-'} Prov=${destinatario?.provinciaArbaCode || '-'} Loc="${destinatario?.localidadNombre || '-'}" Calle="${destinatario?.calle || '-'} ${destinatario?.numero || ''}"`);

                let productosParaArba = productos;
                if (productos.length > arbaPlaywright.maxProductosTabla && arbaPlaywright.agruparProductosExcedente) {
                    logger.append(
                        'warn',
                        `Remito ${remitoLabel}: ${productos.length} ítems superan límite ARBA (${arbaPlaywright.maxProductosTabla}). Consultando ProductoFamiliaCodigo en Finnegans para agrupamiento escalonado...`
                    );
                    productosParaArba = await finnegans.enriquecerFamiliasProductos(productos, logger.append);
                }

                let resPlaywright;
                if (arbaPlaywright.cotMode === 'HTTP_TXT') {
                    resPlaywright = await arbaPlaywright.procesarRemito({
                        remito,
                        cabecera,
                        destinatario,
                        productos: productosParaArba,
                        transporte,
                        humanSimulation,
                        isCancelled: () => control.cancelled,
                        onLog: logger.append,
                        onProgress: (stepMsg, subPercent) => {
                            if (control.cancelled) return;
                            const normalizedSub = Math.min(100, Math.max(0, Number(subPercent) || 0)) / 100;
                            job.percent = Math.min(90, Math.round(basePct + spanPct * (0.1 + 0.9 * normalizedSub)));
                            job.currentStepDescription = `Remito ${i + 1} de ${total} (${remitoLabel}): ${stepMsg}`;
                            logger.appendProgress(job.currentStepDescription);
                            persistJob(false);
                        }
                    });
                } else {
                    if (!arbaSession || !arbaSession.activePage || arbaSession.activePage.isClosed()) {
                        logger.append('warn', `Sesión ARBA no disponible antes de remito ${remitoLabel}; reabriendo navegador...`);
                        arbaSession = await arbaPlaywright.iniciarSesionArba({
                            humanSimulation,
                            isCancelled: () => control.cancelled,
                            onLog: logger.append,
                            onBrowserStarted: ({ browser, context }) => {
                                control.activeBrowser = browser;
                                control.activeContext = context;
                            }
                        });
                    }

                    resPlaywright = await arbaPlaywright.procesarRemitoEnSesion(arbaSession, {
                        remito,
                        cabecera,
                        destinatario,
                        productos: productosParaArba,
                        transporte,
                        humanSimulation,
                        isCancelled: () => control.cancelled,
                        onLog: logger.append,
                        onProgress: (stepMsg, subPercent) => {
                            if (control.cancelled) return;
                            const normalizedSub = Math.min(100, Math.max(0, Number(subPercent) || 0)) / 100;
                            job.percent = Math.min(90, Math.round(basePct + spanPct * (0.1 + 0.9 * normalizedSub)));
                            job.currentStepDescription = `Remito ${i + 1} de ${total} (${remitoLabel}): ${stepMsg}`;
                            logger.appendProgress(job.currentStepDescription);
                            persistJob(false);
                        }
                    });
                }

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
                    await persistJob(true);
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
                logger.append(
                    resPlaywright.success ? 'info' : 'error',
                    `Resultado ${remitoLabel}: status=${job.results[i].status} nroCOT=${job.results[i].nroCOT || '-'}${job.results[i].error ? ` error="${job.results[i].error}"` : ''}`
                );
            } catch (remitoErr) {
                if (control.cancelled) {
                    const punto = control.cancelledAtStep || job.currentStepDescription;
                    logger.append('warn', `Remito ${remitoLabel} cancelado en "${punto}".`);
                    job.results[i] = {
                        ...job.results[i],
                        pending: false,
                        status: 'cancelled',
                        success: false,
                        nroCOT: null,
                        error: `Cancelado por el usuario en: ${punto}`
                    };
                    _marcarRestantesComoOmitidos(job, i + 1);
                    await persistJob(true);
                    break;
                }

                console.error(`[COT Job ${jobId}] Error controlado en remito ${remitoLabel}:`, remitoErr.message);
                logger.append('error', `Excepción controlada en remito ${remitoLabel}: ${remitoErr.stack || remitoErr.message}`);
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
            await persistJob(true);
        }

        const wasCancelled = control.cancelled;
        const puntoCancelacion = control.cancelledAtStep || job.currentStepDescription;

        if (arbaSession) {
            if (!wasCancelled) {
                job.currentStepDescription = 'Cerrando sesión en ARBA...';
                await persistJob(true);
            }
            await arbaPlaywright.cerrarSesionArba(arbaSession, {
                humanSimulation,
                isCancelled: () => control.cancelled,
                forceClose: control.cancelled,
                onLog: logger.append
            }).catch(() => {});
            arbaSession = null;
            control.activeContext = null;
            control.activeBrowser = null;
        }

        job.percent = wasCancelled ? Math.min(95, Math.max(5, job.percent)) : 95;
        job.currentStepDescription = wasCancelled
            ? 'Proceso cancelado. Generando y enviando resumen por email...'
            : 'Generando resumen y enviando notificación por email...';
        await persistJob(true);

        logger.append('info', `=== FIN LOTE ${jobId} (cancelado=${wasCancelled}, duración=${((Date.now() - job.startedAtMs) / 1000).toFixed(1)}s) ===`);

        const hrTag = String(hojaRuta?.DOCNROINTERNO || hojaRuta?.docNroInternal || 'LOTE')
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .replace(/_+/g, '_');
        const tsTag = new Date().toLocaleString('sv-SE', {
            timeZone: process.env.ARBA_TIMEZONE || 'America/Argentina/Buenos_Aires',
            hour12: false
        }).replace(/[-: ]/g, (ch) => (ch === ' ' ? '_' : ''));
        const logAttachment = {
            filename: `log_cot_${hrTag}_${tsTag}.txt`,
            content: logger.lines.join('\r\n')
        };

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
            fechaCancelacion: control.cancelRequestedAt,
            logAttachment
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
        await persistJob(true);
    } catch (fatalErr) {
        console.error(`[COT Job ${jobId}] Error general controlado:`, fatalErr);
        if (!job) {
            job = _buildInitialJob(jobId, { hojaRuta, transporte, remitos });
        }
        job.status = 'error';
        job.error = fatalErr.message || 'Error inesperado ejecutando el lote.';
        job.finishedAt = new Date().toISOString();
        job.currentStepDescription = `Proceso interrumpido: ${job.error}`;
        await persistJob(true);
    } finally {
        if (cancelPollTimer) {
            clearInterval(cancelPollTimer);
            cancelPollTimer = null;
        }
        if (arbaSession && arbaPlaywright) {
            await arbaPlaywright.cerrarSesionArba(arbaSession, {
                humanSimulation,
                isCancelled: () => control.cancelled,
                forceClose: control.cancelled,
                onLog: logger?.append
            }).catch(() => {});
        }
        await persistChain;
        jobStore.clearLocalControl(jobId);
    }
}

/**
 * Inicia un proceso cíclico de regeneración COT en segundo plano (local o Netlify Background Function).
 * POST /api/cot/regenerar-lote
 */
const iniciarRegeneracionLote = async (req, res) => {
    try {
        jobStore.cleanupOldJobs();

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
        const initialJob = _buildInitialJob(jobId, { hojaRuta, transporte, remitos });

        await jobStore.createJob(jobId, initialJob);

        if (jobStore.isServerlessRuntime()) {
            try {
                await _dispatchBackgroundWorker(req, {
                    jobId,
                    usuarioEjecutor: req.user,
                    hojaRuta,
                    transporte: initialJob.transporte,
                    remitos,
                    humanSimulation
                });
                initialJob.percent = 1;
                initialJob.currentStepDescription = 'Worker en segundo plano encolado. Aguardando inicio...';
                await jobStore.saveJob(jobId, initialJob);
            } catch (dispatchErr) {
                console.error(`[COT Job ${jobId}] Error despachando Background Function:`, dispatchErr.message);
                initialJob.status = 'error';
                initialJob.error = `No se pudo iniciar el worker en segundo plano: ${dispatchErr.message}`;
                initialJob.finishedAt = new Date().toISOString();
                initialJob.currentStepDescription = initialJob.error;
                await jobStore.saveJob(jobId, initialJob);
                return res.status(500).json({ error: initialJob.error });
            }
        } else {
            setImmediate(() => {
                ejecutarJobRegeneracion(jobId, req.user, {
                    hojaRuta,
                    transporte: initialJob.transporte,
                    remitos,
                    humanSimulation
                });
            });
        }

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
    try {
        const { jobId } = req.params;
        const job = await jobStore.getJob(jobId);

        if (!job) {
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

        const control = jobStore.getOrCreateLocalControl(jobId);
        const existingSig = await jobStore.getCancelSignal(jobId);
        let cancelledAtStep = control.cancelledAtStep || existingSig?.cancelledAtStep;

        if (!control.cancelled && !existingSig?.cancelled) {
            const cancelMeta = {
                cancelled: true,
                cancelRequestedAt: new Date().toISOString(),
                cancelledAtStep: job.currentStepDescription,
                cancelledBy: req.user?.email || 'usuario'
            };
            cancelledAtStep = cancelMeta.cancelledAtStep;
            await jobStore.setCancelSignal(jobId, cancelMeta);

            job.currentStepDescription = `Cancelando proceso inmediatamente (detenido en: ${cancelMeta.cancelledAtStep})...`;
            await jobStore.saveJob(jobId, job);

            console.warn(`[COT Job ${jobId}] Cancelación solicitada por ${cancelMeta.cancelledBy} en: ${cancelMeta.cancelledAtStep}`);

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
            cancelledAtStep
        });
    } catch (error) {
        console.error('[COT] Error solicitando cancelación:', error.message);
        res.status(500).json({ error: 'No se pudo registrar la cancelación del proceso.' });
    }
};

/**
 * Devuelve el progreso y resultados acumulados de un lote en ejecución, finalizado o cancelado.
 * GET /api/cot/regenerar-lote/:jobId
 */
const obtenerEstadoLote = async (req, res) => {
    try {
        if (typeof res.setHeader === 'function') {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
        }

        const { jobId } = req.params;
        const job = await jobStore.getJob(jobId);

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
    } catch (error) {
        console.error('[COT] Error consultando estado de lote:', error.message);
        res.status(500).json({ error: 'No se pudo consultar el progreso del proceso.' });
    }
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
    previewCOT,
    ejecutarJobRegeneracion,
    getInternalWorkerSecret
};
