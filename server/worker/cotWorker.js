const os = require('os');
const FinnegansService = require('../services/finnegansService');
const ArbaPlaywrightService = require('../services/arbaPlaywrightService');
const MailerService = require('../services/mailerService');
const {
    JOB_STATUSES,
    ITEM_STATUSES,
    DEFAULT_STALE_MS,
    getJobRepository
} = require('../repositories/jobRepository');

/**
 * Worker independiente y persistente encargado de tomar trabajos pendientes
 * desde el repositorio (MySQL / memoria) y ejecutar Playwright secuencialmente.
 */
class CotWorker {
    constructor(options = {}) {
        this.repo = options.repo || getJobRepository();
        this.finnegansFactory = options.finnegansFactory || (() => new FinnegansService());
        this.arbaPlaywrightFactory = options.arbaPlaywrightFactory || (() => new ArbaPlaywrightService());
        this.mailerFactory = options.mailerFactory || (() => new MailerService());

        this.workerId = options.workerId || process.env.COT_WORKER_ID || `${os.hostname()}-${process.pid}`;
        this.pollIntervalMs = Math.max(100, options.pollIntervalMs ?? (parseInt(process.env.COT_WORKER_POLL_MS, 10) || 2000));
        this.heartbeatMs = Math.max(200, options.heartbeatMs ?? (parseInt(process.env.COT_WORKER_HEARTBEAT_MS, 10) || 10000));
        this.cancelPollMs = Math.max(50, options.cancelPollMs ?? (parseInt(process.env.COT_WORKER_CANCEL_POLL_MS, 10) || 1000));
        this.staleThresholdMs = Math.max(1000, options.staleThresholdMs ?? (parseInt(process.env.COT_JOB_STALE_MS, 10) || DEFAULT_STALE_MS));
        this.remitoTimeoutMs = Math.max(200, options.remitoTimeoutMs ?? (parseInt(process.env.ARBA_REMITO_TIMEOUT_MS, 10) || 300000));
        this.recyclePageEvery = options.recyclePageEvery ?? (parseInt(process.env.ARBA_RECYCLE_PAGE_EVERY, 10) || 5);
        this.progressThrottleMs = Math.max(100, options.progressThrottleMs ?? 1000);

        this.running = false;
        this.stopping = false;
        this._loopPromise = null;
        this._wakeResolver = null;
        this._activeJobAbortController = null;
        this._activeSession = null;
        this._activeArbaService = null;
    }

    async start() {
        if (this.running) return;
        this.stopping = false;
        this.running = true;

        await this.repo.init();
        const recovered = await this.repo.recoverStaleJobs(this.staleThresholdMs);
        if (recovered.length > 0) {
            console.warn(`[CotWorker ${this.workerId}] Jobs huérfanos recuperados al iniciar (sin re-ejecutar): ${recovered.join(', ')}`);
        }

        console.log(`[CotWorker ${this.workerId}] Iniciado (driver=${this.repo.driver}, poll=${this.pollIntervalMs}ms, heartbeat=${this.heartbeatMs}ms).`);
        this._loopPromise = this._runLoop();
    }

    async stop({ wait = true } = {}) {
        this.stopping = true;
        this.running = false;
        if (this._wakeResolver) {
            this._wakeResolver();
            this._wakeResolver = null;
        }
        if (this._activeJobAbortController && !this._activeJobAbortController.signal.aborted) {
            this._activeJobAbortController.abort('WORKER_STOPPING');
        }
        if (this._activeSession && this._activeArbaService && typeof this._activeArbaService.forceCloseBrowser === 'function') {
            await this._activeArbaService.forceCloseBrowser(this._activeSession).catch(() => { });
        }
        if (wait && this._loopPromise) {
            await this._loopPromise.catch(() => { });
        }
        console.log(`[CotWorker ${this.workerId}] Detenido limpiamente.`);
    }

    async _waitNextPoll() {
        if (this.stopping) return;
        await new Promise((resolve) => {
            const timer = setTimeout(() => {
                this._wakeResolver = null;
                resolve();
            }, this.pollIntervalMs);
            if (typeof timer.unref === 'function') timer.unref();
            this._wakeResolver = () => {
                clearTimeout(timer);
                resolve();
            };
        });
    }

    async _runLoop() {
        while (!this.stopping) {
            try {
                const processed = await this.runOnce();
                if (!processed && !this.stopping) {
                    await this._waitNextPoll();
                }
            } catch (err) {
                console.error(`[CotWorker ${this.workerId}] Error en ciclo principal:`, err);
                if (!this.stopping) {
                    await this._waitNextPoll();
                }
            }
        }
    }

    /**
     * Reclama y procesa el siguiente job pendiente si existe. Útil en producción y en tests determinísticos.
     */
    async runOnce() {
        const job = await this.repo.claimNextPendingJob(this.workerId);
        if (!job) return false;
        await this.processJob(job);
        return true;
    }

    _mapLogLevel(rawLevel) {
        const up = String(rawLevel || 'INFO').trim().toUpperCase();
        if (up === 'WARN' || up === 'WARNING') return 'WARNING';
        if (up === 'SUCCESS') return 'SUCCESS';
        if (up === 'ERROR') return 'ERROR';
        return 'INFO';
    }

    async processJob(job) {
        const jobId = job.jobId;
        const items = Array.isArray(job.results) ? job.results : [];
        const total = items.length;
        const transporte = job.transporte || {};
        const hojaRuta = job.hojaRuta || {};
        const humanSimulation = typeof job.options?.humanSimulation === 'boolean'
            ? job.options.humanSimulation
            : (process.env.ARBA_PLAYWRIGHT_HUMAN_SIMULATION === 'true');
        const usuarioEjecutor = {
            email: job.createdByEmail,
            name: job.createdByName || job.createdByEmail
        };

        const finnegans = this.finnegansFactory();
        const arbaPlaywright = this.arbaPlaywrightFactory();
        const mailer = this.mailerFactory();

        const jobAbortController = new AbortController();
        this._activeJobAbortController = jobAbortController;
        this._activeArbaService = arbaPlaywright;

        let activeItemAbortController = null;
        let activeSession = null;
        let cancelTriggered = false;
        let cancelAtStep = null;
        let cancelClosingPromise = null;
        let confirmInFlight = false;
        let currentStepDesc = job.currentStepDescription || 'Iniciando worker...';
        let lastProgressAt = 0;
        let lastProgressText = '';
        let progressChain = Promise.resolve();
        let logChain = Promise.resolve();
        let heartbeatTimer = null;
        let cancelPollTimer = null;
        let checkingCancel = false;

        const appendLog = (level, step, message, itemId = null) => {
            const normLevel = this._mapLogLevel(level);
            logChain = logChain
                .then(() => this.repo.appendLog(jobId, { itemId, level: normLevel, step, message }))
                .catch((err) => {
                    console.warn(`[CotWorker ${this.workerId}] Error guardando log de job ${jobId}:`, err.message);
                });
            return logChain;
        };

        const reportProgress = (stepMsg, percent, itemIndex, force = false) => {
            if (cancelTriggered) return Promise.resolve();
            currentStepDesc = String(stepMsg || currentStepDesc);
            const now = Date.now();
            if (!force && currentStepDesc === lastProgressText && now - lastProgressAt < this.progressThrottleMs) {
                return Promise.resolve();
            }
            if (!force && now - lastProgressAt < this.progressThrottleMs) {
                return Promise.resolve();
            }
            lastProgressAt = now;
            lastProgressText = currentStepDesc;
            progressChain = progressChain
                .then(() => this.repo.updateJobProgress(jobId, {
                    percent,
                    currentStep: currentStepDesc,
                    currentItemIndex: itemIndex
                }))
                .catch((err) => {
                    console.warn(`[CotWorker ${this.workerId}] Error actualizando progreso de job ${jobId}:`, err.message);
                });
            return progressChain;
        };

        const checkAndHandleCancel = async () => {
            if (checkingCancel || cancelTriggered) return;
            checkingCancel = true;
            try {
                if (jobAbortController.signal.aborted && !cancelTriggered) {
                    // Aborto externo (ej: stop del worker)
                    cancelTriggered = true;
                    cancelAtStep = currentStepDesc;
                    return;
                }
                const requested = await this.repo.isCancelRequested(jobId);
                if (requested && !cancelTriggered) {
                    cancelTriggered = true;
                    cancelAtStep = currentStepDesc;

                    if (!jobAbortController.signal.aborted) {
                        jobAbortController.abort('JOB_CANCELLED');
                    }
                    if (activeItemAbortController && !activeItemAbortController.signal.aborted) {
                        activeItemAbortController.abort('JOB_CANCELLED');
                    }

                    if (activeSession && typeof arbaPlaywright.forceCloseBrowser === 'function') {
                        cancelClosingPromise = arbaPlaywright.forceCloseBrowser(activeSession, {
                            onLog: (lvl, msg) => appendLog(lvl, 'BROWSER_CLOSE', msg)
                        }).catch(() => { });
                    }

                    await appendLog(
                        'WARNING',
                        'CANCEL',
                        `Señal de cancelación detectada en "${cancelAtStep}"${confirmInFlight ? ' (durante confirmación final ARBA)' : ''}. Abortando operaciones y cerrando navegador...`
                    );
                }
            } catch (err) {
                console.warn(`[CotWorker ${this.workerId}] Error consultando señal de cancelación:`, err.message);
            } finally {
                checkingCancel = false;
            }
        };

        const cleanupTimers = () => {
            if (heartbeatTimer) {
                clearInterval(heartbeatTimer);
                heartbeatTimer = null;
            }
            if (cancelPollTimer) {
                clearInterval(cancelPollTimer);
                cancelPollTimer = null;
            }
        };

        let fatalErrorMsg = null;
        const startMs = Date.now();

        try {
            await appendLog(
                'INFO',
                'START',
                `Inicio ejecución en worker=${this.workerId} | HojaRuta=${hojaRuta?.DOCNROINTERNO || hojaRuta?.docNroInternal || '-'} | Remitos=${total} | Transporte=${transporte.razonSocialTransportista || '-'} (${transporte.patente || '-'})`
            );

            heartbeatTimer = setInterval(() => {
                this.repo.updateHeartbeat(jobId, this.workerId).catch(() => { });
            }, this.heartbeatMs);
            if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();

            await checkAndHandleCancel();
            cancelPollTimer = setInterval(() => {
                checkAndHandleCancel().catch(() => { });
            }, this.cancelPollMs);
            if (typeof cancelPollTimer.unref === 'function') cancelPollTimer.unref();

            if (!cancelTriggered && arbaPlaywright.cotMode !== 'HTTP_TXT') {
                await reportProgress('Iniciando navegador y autenticando sesión única en ARBA...', 4, 0, true);
                activeSession = await arbaPlaywright.iniciarSesionArba({
                    humanSimulation,
                    isCancelled: () => cancelTriggered,
                    abortSignal: jobAbortController.signal,
                    onLog: (lvl, msg) => appendLog(lvl, 'ARBA_LOGIN', msg),
                    onBrowserStarted: ({ browser, context }) => {
                        if (browser || context) {
                            activeSession = {
                                ...(activeSession || {}),
                                browser: browser || activeSession?.browser || null,
                                context: context || activeSession?.context || null
                            };
                            this._activeSession = activeSession;
                        }
                    },
                    onProgress: (stepMsg, subPct) => {
                        const pct = Math.min(8, Math.max(4, Math.round(Number(subPct) || 4)));
                        reportProgress(stepMsg, pct, 0, false);
                    }
                });
                this._activeSession = activeSession;
            }

            for (let i = 0; i < total; i++) {
                await checkAndHandleCancel();
                if (cancelTriggered) {
                    await this.repo.markRemainingItemsSkipped(jobId, i, 'No procesado debido a la cancelación del proceso.');
                    break;
                }

                const item = items[i];
                const remito = item.remito && item.remito.id ? item.remito : {
                    id: item.remitoId,
                    comprobante: item.comprobante,
                    docNroInt: item.docNroInt,
                    cliente: item.cliente,
                    importeTotal: item.importeTotal,
                    cantidadItems: item.cantidadProductos
                };
                const remitoLabel = item.comprobante || item.docNroInt || item.remitoId;
                const basePct = (i / total) * 90;
                const spanPct = 90 / total;

                if (
                    i > 0 &&
                    this.recyclePageEvery > 0 &&
                    i % this.recyclePageEvery === 0 &&
                    arbaPlaywright.cotMode !== 'HTTP_TXT' &&
                    activeSession &&
                    typeof arbaPlaywright.reciclarPaginaEnSesion === 'function'
                ) {
                    await arbaPlaywright.reciclarPaginaEnSesion(activeSession, {
                        humanSimulation,
                        isCancelled: () => cancelTriggered,
                        abortSignal: jobAbortController.signal,
                        onLog: (lvl, msg) => appendLog(lvl, 'BROWSER_RECYCLE', msg, item.id)
                    });
                }

                await this.repo.updateItem(jobId, i, {
                    status: ITEM_STATUSES.PROCESSING,
                    attempts: (item.attempts || 0) + 1,
                    startedAt: new Date().toISOString()
                });
                await reportProgress(
                    `Remito ${i + 1} de ${total} (${remitoLabel}): Consultando detalle en Finnegans...`,
                    Math.max(8, Math.round(basePct + spanPct * 0.08)),
                    i,
                    true
                );
                await appendLog('INFO', `ITEM_${i + 1}`, `Iniciando procesamiento de remito ${remitoLabel} (${i + 1}/${total}).`, item.id);

                const itemAbortController = new AbortController();
                activeItemAbortController = itemAbortController;
                const onJobAbort = () => {
                    if (!itemAbortController.signal.aborted) {
                        itemAbortController.abort(jobAbortController.signal.reason || 'JOB_CANCELLED');
                    }
                };
                if (jobAbortController.signal.aborted) {
                    onJobAbort();
                } else {
                    jobAbortController.signal.addEventListener('abort', onJobAbort, { once: true });
                }

                const remitoTimeoutTimer = setTimeout(() => {
                    if (!itemAbortController.signal.aborted) {
                        itemAbortController.abort('REMITO_TIMEOUT');
                    }
                }, this.remitoTimeoutMs);
                if (typeof remitoTimeoutTimer.unref === 'function') remitoTimeoutTimer.unref();

                try {
                    const detalleRaw = await finnegans.getDetalleRemitoCOT(remito.id, {
                        signal: itemAbortController.signal
                    });

                    if (cancelTriggered || itemAbortController.signal.aborted) {
                        throw Object.assign(new Error('Proceso cancelado por el usuario.'), { code: 'JOB_CANCELLED' });
                    }

                    const filasReporte = Array.isArray(detalleRaw) ? detalleRaw : (detalleRaw ? [detalleRaw] : []);
                    if (!filasReporte.length || !filasReporte[0]) {
                        throw new Error('No se pudo obtener el detalle de cabecera y productos desde Finnegans.');
                    }

                    const cabecera = filasReporte[0];
                    const [productos, destinatario] = await Promise.all([
                        finnegans.prepararItemsArbaDesdeDetalle(filasReporte),
                        finnegans.resolverDestinatarioEntrega(remito, cabecera, { signal: itemAbortController.signal })
                    ]);

                    let productosParaArba = productos;
                    const debeAgrupar = typeof arbaPlaywright.shouldAgruparProductos === 'function'
                        ? arbaPlaywright.shouldAgruparProductos(productos.length)
                        : (arbaPlaywright.agruparProductosSiempre
                            ? productos.length > 1
                            : (productos.length > arbaPlaywright.maxProductosTabla && arbaPlaywright.agruparProductosExcedente));

                    if (debeAgrupar) {
                        const porSiempre = Boolean(arbaPlaywright.agruparProductosSiempre);
                        await appendLog(
                            porSiempre ? 'INFO' : 'WARNING',
                            `ITEM_${i + 1}`,
                            porSiempre
                                ? `Remito ${remitoLabel}: ARBA_AGRUPAR_PRODUCTOS_SIEMPRE=true (${productos.length} ítems). Consultando rubros en Finnegans para agrupar...`
                                : `Remito ${remitoLabel}: ${productos.length} ítems superan límite ARBA (${arbaPlaywright.maxProductosTabla}); agrupando por familia...`,
                            item.id
                        );
                        productosParaArba = await finnegans.enriquecerFamiliasProductos(
                            productos,
                            (lvl, msg) => appendLog(lvl, `ITEM_${i + 1}`, msg, item.id),
                            { signal: itemAbortController.signal }
                        );
                    }

                    const itemProgressCb = (stepMsg, subPercent) => {
                        if (cancelTriggered) return;
                        const normSub = Math.min(100, Math.max(0, Number(subPercent) || 0)) / 100;
                        const pct = Math.min(90, Math.round(basePct + spanPct * (0.1 + 0.9 * normSub)));
                        reportProgress(`Remito ${i + 1} de ${total} (${remitoLabel}): ${stepMsg}`, pct, i, false);
                    };

                    let resPlaywright;
                    if (arbaPlaywright.cotMode === 'HTTP_TXT') {
                        resPlaywright = await arbaPlaywright.procesarRemito({
                            remito,
                            cabecera,
                            destinatario,
                            productos: productosParaArba,
                            transporte,
                            humanSimulation,
                            isCancelled: () => cancelTriggered,
                            abortSignal: itemAbortController.signal,
                            onLog: (lvl, msg) => appendLog(lvl, `ITEM_${i + 1}`, msg, item.id),
                            onProgress: itemProgressCb
                        });
                    } else {
                        if (!activeSession || !activeSession.activePage || activeSession.activePage.isClosed()) {
                            await appendLog('WARNING', `ITEM_${i + 1}`, `Sesión ARBA no disponible antes de ${remitoLabel}; reabriendo navegador...`, item.id);
                            activeSession = await arbaPlaywright.iniciarSesionArba({
                                humanSimulation,
                                isCancelled: () => cancelTriggered,
                                abortSignal: itemAbortController.signal,
                                onLog: (lvl, msg) => appendLog(lvl, 'ARBA_LOGIN', msg, item.id)
                            });
                            this._activeSession = activeSession;
                        }

                        resPlaywright = await arbaPlaywright.procesarRemitoEnSesion(activeSession, {
                            remito,
                            cabecera,
                            destinatario,
                            productos: productosParaArba,
                            transporte,
                            humanSimulation,
                            isCancelled: () => cancelTriggered,
                            abortSignal: itemAbortController.signal,
                            onConfirmStateChange: (inFlight) => {
                                confirmInFlight = Boolean(inFlight);
                            },
                            onLog: (lvl, msg) => appendLog(lvl, `ITEM_${i + 1}`, msg, item.id),
                            onProgress: itemProgressCb
                        });
                    }

                    if (resPlaywright.cancelled || cancelTriggered) {
                        const isUncertain = Boolean(resPlaywright.uncertain || resPlaywright.requiresVerification || confirmInFlight);
                        const punto = cancelAtStep || currentStepDesc;
                        await this.repo.updateItem(jobId, i, {
                            status: isUncertain ? ITEM_STATUSES.UNCERTAIN : ITEM_STATUSES.CANCELLED,
                            errorCode: isUncertain ? 'CANCELLED_IN_CONFIRM' : 'JOB_CANCELLED',
                            requiresVerification: isUncertain,
                            error: isUncertain
                                ? `Cancelado durante confirmación final ARBA (${punto}); verificar en ARBA si el COT fue emitido.`
                                : `Cancelado por el usuario en: ${punto}`,
                            resultDetail: resPlaywright.detalle || null,
                            finishedAt: new Date().toISOString()
                        });
                        await appendLog(
                            'WARNING',
                            `ITEM_${i + 1}`,
                            isUncertain
                                ? `Remito ${remitoLabel} marcado como INCIERTO (cancelado durante confirmación final ARBA).`
                                : `Remito ${remitoLabel} cancelado en "${punto}".`,
                            item.id
                        );
                        await this.repo.markRemainingItemsSkipped(jobId, i + 1, 'No procesado debido a la cancelación del proceso.');
                        break;
                    }

                    if (resPlaywright.success) {
                        await this.repo.updateItem(jobId, i, {
                            status: ITEM_STATUSES.SUCCESS,
                            nroCOT: resPlaywright.nroCOT || null,
                            errorCode: null,
                            error: null,
                            requiresVerification: false,
                            resultDetail: resPlaywright.detalle || null,
                            finishedAt: new Date().toISOString()
                        });
                        await appendLog(
                            'SUCCESS',
                            `ITEM_${i + 1}`,
                            `Remito ${remitoLabel} procesado OK. COT generado: ${resPlaywright.nroCOT || '-'}`,
                            item.id
                        );
                    } else {
                        const firstErr = resPlaywright.errores?.[0];
                        const errorCode = firstErr?.codigo || 'ARBA_ERROR';
                        const errorTexto = firstErr
                            ? (firstErr.codigo && firstErr.codigo !== 'UNKNOWN' ? `[${firstErr.codigo}] ${firstErr.descripcion}` : firstErr.descripcion)
                            : 'Error no identificado en plataforma ARBA';

                        await this.repo.updateItem(jobId, i, {
                            status: ITEM_STATUSES.ERROR,
                            nroCOT: null,
                            errorCode,
                            error: errorTexto,
                            requiresVerification: false,
                            resultDetail: resPlaywright.detalle || null,
                            finishedAt: new Date().toISOString()
                        });
                        await appendLog('ERROR', `ITEM_${i + 1}`, `Remito ${remitoLabel} falló: ${errorTexto}`, item.id);
                    }
                } catch (remitoErr) {
                    const reason = itemAbortController.signal.reason;
                    if (cancelTriggered || remitoErr.code === 'JOB_CANCELLED' || reason === 'JOB_CANCELLED') {
                        const isUncertain = Boolean(confirmInFlight || remitoErr.uncertain || remitoErr.requiresVerification);
                        const punto = cancelAtStep || currentStepDesc;
                        await this.repo.updateItem(jobId, i, {
                            status: isUncertain ? ITEM_STATUSES.UNCERTAIN : ITEM_STATUSES.CANCELLED,
                            errorCode: isUncertain ? 'CANCELLED_IN_CONFIRM' : 'JOB_CANCELLED',
                            requiresVerification: isUncertain,
                            error: isUncertain
                                ? `Cancelado durante confirmación final ARBA (${punto}); verificar en ARBA si el COT fue emitido.`
                                : `Cancelado por el usuario en: ${punto}`,
                            finishedAt: new Date().toISOString()
                        });
                        await appendLog('WARNING', `ITEM_${i + 1}`, `Remito ${remitoLabel} interrumpido por cancelación en "${punto}".`, item.id);
                        await this.repo.markRemainingItemsSkipped(jobId, i + 1, 'No procesado debido a la cancelación del proceso.');
                        break;
                    }

                    const isTimeout = reason === 'REMITO_TIMEOUT';
                    const errCode = isTimeout ? 'REMITO_TIMEOUT' : (remitoErr.code || 'REMITO_ERROR');
                    const errMsg = isTimeout
                        ? `Timeout individual superado (${Math.round(this.remitoTimeoutMs / 1000)}s) procesando remito ${remitoLabel}.`
                        : (remitoErr.message || 'Error inesperado procesando el remito.');

                    await this.repo.updateItem(jobId, i, {
                        status: ITEM_STATUSES.ERROR,
                        errorCode: errCode,
                        error: errMsg,
                        requiresVerification: false,
                        finishedAt: new Date().toISOString()
                    });
                    await appendLog('ERROR', `ITEM_${i + 1}`, `Error aislado en remito ${remitoLabel}: ${errMsg}`, item.id);

                    // Si el remito agotó su timeout, forzar cierre de sesión para que el siguiente arranque limpio
                    if (isTimeout && activeSession && typeof arbaPlaywright.forceCloseBrowser === 'function') {
                        await arbaPlaywright.forceCloseBrowser(activeSession, {
                            onLog: (lvl, msg) => appendLog(lvl, 'BROWSER_RESET', msg, item.id)
                        }).catch(() => { });
                        activeSession = null;
                        this._activeSession = null;
                    }
                } finally {
                    clearTimeout(remitoTimeoutTimer);
                    jobAbortController.signal.removeEventListener('abort', onJobAbort);
                    activeItemAbortController = null;
                    confirmInFlight = false;
                }

                if (!cancelTriggered) {
                    await reportProgress(
                        `Remito ${i + 1} de ${total} (${remitoLabel}) finalizado.`,
                        Math.round(((i + 1) / total) * 90),
                        i,
                        true
                    );
                }
            }
        } catch (fatalErr) {
            if (cancelTriggered || fatalErr.code === 'JOB_CANCELLED') {
                await this.repo.markRemainingItemsSkipped(jobId, 0, 'No procesado debido a la cancelación del proceso.');
                await appendLog('WARNING', 'CANCEL', `Ejecución cancelada en "${cancelAtStep || currentStepDesc}".`);
            } else {
                fatalErrorMsg = fatalErr.message || 'Error fatal ejecutando el lote COT.';
                await appendLog('ERROR', 'FATAL', `Fallo general en job ${jobId}: ${fatalErrorMsg}`);
                await this.repo.markRemainingItemsSkipped(jobId, 0, `No procesado por error general: ${fatalErrorMsg}`);
            }
        } finally {
            cleanupTimers();
            if (cancelClosingPromise) {
                await cancelClosingPromise.catch(() => { });
            }
            if (activeSession) {
                if (cancelTriggered) {
                    if (typeof arbaPlaywright.forceCloseBrowser === 'function') {
                        await arbaPlaywright.forceCloseBrowser(activeSession, {
                            onLog: (lvl, msg) => appendLog(lvl, 'BROWSER_CLOSE', msg)
                        }).catch(() => { });
                    }
                } else if (typeof arbaPlaywright.cerrarSesionArba === 'function') {
                    await arbaPlaywright.cerrarSesionArba(activeSession, {
                        humanSimulation,
                        isCancelled: () => cancelTriggered,
                        forceClose: false,
                        onLog: (lvl, msg) => appendLog(lvl, 'ARBA_LOGOUT', msg)
                    }).catch(() => { });
                    if (typeof arbaPlaywright.forceCloseBrowser === 'function') {
                        await arbaPlaywright.forceCloseBrowser(activeSession, {
                            onLog: (lvl, msg) => appendLog(lvl, 'BROWSER_CLOSE', msg)
                        }).catch(() => { });
                    }
                }
                activeSession = null;
            }
            this._activeSession = null;
            this._activeArbaService = null;
            this._activeJobAbortController = null;
        }

        await progressChain;
        await logChain;

        const latestJob = await this.repo.getJobById(jobId);
        const allLogsResp = await this.repo.getLogs(jobId, { afterId: 0, limit: 2000 });
        const logAttachment = {
            filename: `log_cot_${jobId}.txt`,
            content: allLogsResp.logs.map(l => `[${l.createdAt}] [${l.level}] ${l.step ? `[${l.step}] ` : ''}${l.message}`).join('\r\n')
        };

        let emailSummary = { sent: false, recipients: [], error: 'Mailer deshabilitado.' };
        try {
            emailSummary = await mailer.enviarResumenRegeneracionCOT({
                hojaRuta,
                transporte,
                usuarioEjecutor,
                resultados: latestJob?.results || [],
                fechaInicio: latestJob?.startedAt,
                duracionMs: Date.now() - startMs,
                cancelado: cancelTriggered,
                puntoCancelacion: cancelTriggered ? (cancelAtStep || currentStepDesc) : null,
                fechaCancelacion: latestJob?.cancelRequestedAt,
                logAttachment
            });
        } catch (mailErr) {
            emailSummary = { sent: false, recipients: [], error: mailErr.message };
        }

        const errCnt = latestJob?.errorCount || 0;
        const uncCnt = latestJob?.uncertainCount || 0;
        const sucCnt = latestJob?.successCount || 0;

        let finalStatus;
        let finalStep;
        let finalPercent;

        if (cancelTriggered) {
            finalStatus = JOB_STATUSES.CANCELLED;
            finalPercent = latestJob?.percent ?? 0;
            finalStep = `Proceso cancelado en "${cancelAtStep || currentStepDesc}".`;
        } else if (fatalErrorMsg && sucCnt === 0) {
            finalStatus = JOB_STATUSES.FAILED;
            finalPercent = latestJob?.percent ?? 0;
            finalStep = `Proceso fallido: ${fatalErrorMsg}`;
        } else if (errCnt > 0 || uncCnt > 0) {
            finalStatus = JOB_STATUSES.COMPLETED_WITH_ERRORS;
            finalPercent = 100;
            finalStep = `Proceso finalizado con ${sucCnt} exitoso(s) y ${errCnt + uncCnt} con error/verificación.`;
        } else {
            finalStatus = JOB_STATUSES.COMPLETED;
            finalPercent = 100;
            finalStep = emailSummary.sent
                ? `Proceso finalizado. Resumen enviado por email a ${(emailSummary.recipients || []).join(', ')}.`
                : 'Proceso finalizado exitosamente.';
        }

        await appendLog(
            finalStatus === JOB_STATUSES.COMPLETED ? 'SUCCESS' : (finalStatus === JOB_STATUSES.FAILED ? 'ERROR' : 'WARNING'),
            'FINISH',
            finalStep
        );
        await logChain;

        await this.repo.finalizeJob(jobId, {
            status: finalStatus,
            percent: finalPercent,
            currentStep: finalStep,
            emailSummary,
            errorMessage: fatalErrorMsg,
            cancelledAtStep: cancelTriggered ? (cancelAtStep || currentStepDesc) : null
        });
    }
}

module.exports = CotWorker;
