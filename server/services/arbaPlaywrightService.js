const { chromium } = require('playwright');
const ArbaService = require('./arbaService');

/**
 * ArbaPlaywrightService — Automatización con Playwright para la plataforma web de ARBA COT.
 *
 * Soporta:
 * - Modo Supervisor (ARBA_PLAYWRIGHT_SUPERVISOR_MODE=true): muestra el navegador visible para auditar clics.
 * - Modo Segundo Plano (ARBA_PLAYWRIGHT_SUPERVISOR_MODE=false): ejecuta en modo headless.
 * - Motor opcional de simulación de interacción humana (pausas variables, movimiento interpolado,
 *   tipeo carácter por carácter con errores y autocorrección, e ingreso especial de fechas ARBA).
 */
class ArbaPlaywrightService {
    constructor() {
        this.supervisorMode = process.env.ARBA_PLAYWRIGHT_SUPERVISOR_MODE === 'true';
        this.headless = this.supervisorMode ? false : (process.env.ARBA_PLAYWRIGHT_HEADLESS !== 'false');
        this.supervisorHoldOpenMs = parseInt(process.env.ARBA_SUPERVISOR_HOLD_OPEN_MS, 10) || 30000;
        this.channel = (process.env.ARBA_PLAYWRIGHT_CHANNEL || 'chrome').trim();
        this.targetUrl = (
            process.env.ARBA_PLAYWRIGHT_TARGET_URL ||
            'https://www.arba.gov.ar/GuiaTramites/TramiteSeleccionado.asp?tramite=652&categ=34'
        ).trim();
        this.timeoutMs = parseInt(process.env.ARBA_PLAYWRIGHT_TIMEOUT_MS, 10) || 60000;
        this.timeZone = (process.env.ARBA_TIMEZONE || 'America/Argentina/Buenos_Aires').trim();

        // Simulación humana
        this.humanSimulation = process.env.ARBA_PLAYWRIGHT_HUMAN_SIMULATION !== 'false';
        this.minDelayMs = parseInt(process.env.ARBA_HUMAN_MIN_DELAY_MS, 10) || 60;
        this.maxDelayMs = parseInt(process.env.ARBA_HUMAN_MAX_DELAY_MS, 10) || 180;
        this.actionPauseMs = parseInt(process.env.ARBA_HUMAN_ACTION_PAUSE_MS, 10) || 450;
        this.typoProbability = parseFloat(process.env.ARBA_HUMAN_TYPO_PROBABILITY || '0.12');

        // Credenciales y datos fijos de origen (parametrizados por env vars)
        this.cuitEmpresa = String(process.env.ARBA_CUIT_EMPRESA || '30643380265').replace(/\D/g, '').trim();
        this.webCuit = String(process.env.ARBA_WEB_CUIT || this.cuitEmpresa || '').replace(/\D/g, '').trim();
        this.webClaveCit = process.env.ARBA_WEB_CLAVE_CIT || '';
        this.arbaUser = process.env.ARBA_COT_USER || '';
        this.arbaPassword = process.env.ARBA_COT_PASSWORD || '';
        this.cotMode = (process.env.ARBA_COT_MODE || 'PLAYWRIGHT').toUpperCase();

        this.origenProvinciaTemp = (process.env.ARBA_ORIGEN_PROVINCIA_TEMP || 'C').trim();
        this.origenProvincia = (process.env.ARBA_ORIGEN_PROVINCIA || 'B').trim();
        this.origenLocalidadValue = (process.env.ARBA_ORIGEN_LOCALIDAD_VALUE || '8029').trim();
        this.origenCalle = process.env.ARBA_ORIGEN_CALLE || 'Elguea Román';
        this.origenNumero = process.env.ARBA_ORIGEN_NUMERO || '552';

        // Selectores DOM parametrizables por variable de entorno
        this.selectors = {
            iniciarTramite: process.env.ARBA_SEL_INICIAR_TRAMITE ||
                'body > div.container-fluid.pt-2.pr-5.mr-5.contPagina > div > div.col-12.col.col-md-4.pr-4 > div.col-9.offset-3.pt-5.pr-0 > button',
            loginCuit: process.env.ARBA_SEL_LOGIN_CUIT || '#CUIT',
            loginClave: process.env.ARBA_SEL_LOGIN_CLAVE || '#clave_Cuit',
            loginSubmit: process.env.ARBA_SEL_LOGIN_SUBMIT || '#frmDatos > div > button',
            continuar: process.env.ARBA_SEL_CONTINUAR ||
                'body > div.container-fluid.py-1.contPagina > form > div > div > div > div > div.card-footer.d-flex.justify-content-center.mt-4 > button',
            obtenerCodigo: process.env.ARBA_SEL_OBTENER_CODIGO || '#cmenu > li:nth-child(1) > a',
            sujetoGenerador: process.env.ARBA_SEL_SUJETO_GENERADOR ||
                '#collapseOne > div > fieldset.mb-5.mt-2 > div > div > label:nth-child(3)',
            emisorTenedorLabel: process.env.ARBA_SEL_EMISOR_TENEDOR_LABEL ||
                '#collapseOne > div > fieldset.mb-5.my-4 > div:nth-child(3) > div > label:nth-child(4)',
            emisorProvincia: process.env.ARBA_SEL_EMISOR_PROVINCIA || '#emisorTenedorNO',
            emisorLocalidades: process.env.ARBA_SEL_EMISOR_LOCALIDADES || '#SEL2emisorLocalidades',
            origenCalle: process.env.ARBA_SEL_ORIGEN_CALLE ||
                '#collapseOne > div > fieldset.my-3 > div:nth-child(5) > div > input',
            origenNumero: process.env.ARBA_SEL_ORIGEN_NUMERO ||
                '#collapseOne > div > fieldset.my-3 > div:nth-child(6) > div:nth-child(2) > input',
            transportePropio: process.env.ARBA_SEL_TRANSPORTE_PROPIO || '#transportePropio',
            transporteTerceros: process.env.ARBA_SEL_TRANSPORTE_TERCEROS || '#transporteTerceros',
            transportistaCuit: process.env.ARBA_SEL_TRANSPORTISTA_CUIT || '#auxTransportistaCuit',
            patenteCamion: process.env.ARBA_SEL_PATENTE_CAMION ||
                '#collapseTwo > div > fieldset.mt-1 > div:nth-child(5) > div > input',
            patenteAcoplado: process.env.ARBA_SEL_PATENTE_ACOPLADO ||
                '#collapseTwo > div > fieldset.mt-1 > div:nth-child(6) > div > input',
            radioRecorrido: process.env.ARBA_SEL_RADIO_RECORRIDO || '#radioUrbano',
            fechaTraslado: process.env.ARBA_SEL_FECHA_TRASLADO || '#auxFechaOrigenTrasladoBienes',
            horaTraslado: process.env.ARBA_SEL_HORA_TRASLADO ||
                '#collapseTwo > div > fieldset:nth-child(5) > div:nth-child(3) > div.col-12.col-sm-7.col-md-5.col-lg-5.col-xl-3.col-xxl-3 > input:nth-child(1)',
            minutoTraslado: process.env.ARBA_SEL_MINUTO_TRASLADO ||
                '#collapseTwo > div > fieldset:nth-child(5) > div:nth-child(3) > div.col-12.col-sm-7.col-md-5.col-lg-5.col-xl-3.col-xxl-3 > input:nth-child(2)',
            distancia: process.env.ARBA_SEL_DISTANCIA || '#distanciaE500y1000',
            operacion: process.env.ARBA_SEL_OPERACION || '#operacionIdentificada'
        };

        this.arbaService = new ArbaService();
    }

    /**
     * Genera un entero aleatorio entre min y max (inclusive).
     */
    _randomInt(min, max) {
        const low = Math.min(min, max);
        const high = Math.max(min, max);
        return Math.floor(Math.random() * (high - low + 1)) + low;
    }

    /**
     * Verifica si el usuario solicitó cancelar el lote en curso.
     */
    _checkCancelled(isCancelled) {
        if (typeof isCancelled === 'function' && isCancelled()) {
            const err = new Error('Proceso cancelado por el usuario.');
            err.code = 'JOB_CANCELLED';
            throw err;
        }
    }

    /**
     * Pausa asíncrona con soporte de cancelación inmediata en intervalos cortos.
     */
    async _sleep(ms, isCancelled = null) {
        if (typeof isCancelled !== 'function') {
            return new Promise(resolve => setTimeout(resolve, ms));
        }

        const stepMs = 150;
        let elapsed = 0;
        while (elapsed < ms) {
            this._checkCancelled(isCancelled);
            const chunk = Math.min(stepMs, ms - elapsed);
            await new Promise(resolve => setTimeout(resolve, chunk));
            elapsed += chunk;
        }
        this._checkCancelled(isCancelled);
    }

    /**
     * Pausa variable para emular tiempos de lectura y reacción humana.
     */
    async humanPause(minMs = 250, maxMs = 700, enabled = this.humanSimulation, isCancelled = null) {
        this._checkCancelled(isCancelled);
        if (!enabled) return;
        const delay = this._randomInt(minMs, maxMs);
        await this._sleep(delay, isCancelled);
    }

    /**
     * Devuelve un carácter erróneo cercano para simular equivocaciones humanas al tipear.
     */
    _getNearbyTypoChar(char) {
        const keyboardNeighbors = {
            a: 'sqwz', b: 'vghn', c: 'xdfv', d: 'serfcx', e: 'wsdr',
            f: 'drtgvc', g: 'ftyhbv', h: 'gyujnb', i: 'ujko', j: 'huikmn',
            k: 'jiolm', l: 'kop', m: 'njk', n: 'bhjm', o: 'iklp',
            p: 'ol', q: 'wa', r: 'edft', s: 'awedxz', t: 'rfgy',
            u: 'yhji', v: 'cfgb', w: 'qase', x: 'zsdc', y: 'tghu',
            z: 'asx',
            '0': '9o', '1': '2q', '2': '13w', '3': '24e', '4': '35r',
            '5': '46t', '6': '57y', '7': '68u', '8': '79i', '9': '80o'
        };
        const lower = String(char).toLowerCase();
        const pool = keyboardNeighbors[lower];
        if (!pool) return 'x';
        const picked = pool[this._randomInt(0, pool.length - 1)];
        return char === char.toUpperCase() && char !== lower ? picked.toUpperCase() : picked;
    }

    /**
     * Obtiene día, mes, año, hora y minutos en la zona horaria configurada (Argentina por defecto).
     */
    _getDateTimeParts(dateInput = new Date()) {
        const dateObj = dateInput instanceof Date ? dateInput : new Date(dateInput);
        const formatter = new Intl.DateTimeFormat('en-GB', {
            timeZone: this.timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
        });
        const partsMap = {};
        for (const p of formatter.formatToParts(dateObj)) {
            if (p.type !== 'literal') {
                partsMap[p.type] = p.value;
            }
        }
        return {
            dd: partsMap.day,
            mm: partsMap.month,
            yyyy: partsMap.year,
            hh: partsMap.hour === '24' ? '00' : partsMap.hour,
            min: partsMap.minute
        };
    }

    /**
     * Mueve el mouse de forma gradual hacia un elemento y ejecuta el clic.
     */
    async humanMoveAndClick(page, selector, enabled = this.humanSimulation) {
        const locator = page.locator(selector).first();
        await locator.waitFor({ state: 'visible', timeout: this.timeoutMs });
        await locator.scrollIntoViewIfNeeded().catch(() => {});

        if (!enabled) {
            await locator.click();
            return;
        }

        const box = await locator.boundingBox();
        if (box) {
            const targetX = box.x + box.width * (0.25 + Math.random() * 0.5);
            const targetY = box.y + box.height * (0.25 + Math.random() * 0.5);
            await page.mouse.move(targetX, targetY, { steps: this._randomInt(8, 18) });
            await this.humanPause(80, 220, true);
            await page.mouse.click(targetX, targetY);
        } else {
            await locator.click();
        }
    }

    /**
     * Hace clic sobre un radio, checkbox o botón, soportando controles Bootstrap estilizados con labels asociados.
     */
    async _clickRadioOrControl(page, selector, enabled = this.humanSimulation) {
        const locator = page.locator(selector).first();
        await locator.waitFor({ state: 'attached', timeout: this.timeoutMs });
        await locator.scrollIntoViewIfNeeded().catch(() => {});

        if (await locator.isVisible().catch(() => false)) {
            try {
                await this.humanMoveAndClick(page, selector, enabled);
                return;
            } catch (_) {
                // Fallback si algún elemento overlay intercepta el click
            }
        }

        const elementId = await locator.getAttribute('id').catch(() => null);
        if (elementId) {
            const labelSelector = `label[for="${elementId}"]`;
            const labelLoc = page.locator(labelSelector).first();
            if (await labelLoc.isVisible().catch(() => false)) {
                await this.humanMoveAndClick(page, labelSelector, enabled);
                return;
            }
        }

        await locator.click({ force: true });
    }

    /**
     * Escribe texto en un campo simulando cadencia humana, errores ocasionales y corrección con Backspace.
     */
    async humanType(page, selector, value, enabled = this.humanSimulation) {
        const text = String(value ?? '');
        const locator = page.locator(selector).first();
        await locator.waitFor({ state: 'visible', timeout: this.timeoutMs });
        await locator.scrollIntoViewIfNeeded().catch(() => {});

        if (!enabled) {
            await locator.fill(text);
            return;
        }

        await this.humanMoveAndClick(page, selector, true);
        await page.keyboard.press('Control+A').catch(() => {});
        await page.keyboard.press('Backspace').catch(() => {});
        await this.humanPause(120, 280, true);

        for (let i = 0; i < text.length; i++) {
            const ch = text[i];

            if (text.length > 2 && /[a-zA-Z0-9]/.test(ch) && Math.random() < this.typoProbability) {
                const wrongChar = this._getNearbyTypoChar(ch);
                await page.keyboard.type(wrongChar, { delay: this._randomInt(this.minDelayMs, this.maxDelayMs) });
                await this._sleep(this._randomInt(150, 340));
                await page.keyboard.press('Backspace');
                await this._sleep(this._randomInt(90, 190));
            }

            await page.keyboard.type(ch, { delay: this._randomInt(this.minDelayMs, this.maxDelayMs) });
        }

        await this.humanPause(150, this.actionPauseMs, true);
    }

    /**
     * Completa campos de fecha en ARBA: foco + 2 dígitos día + 2 dígitos mes + ArrowRight + 4 dígitos año (AAAA).
     */
    async humanTypeDate(page, selector, dateInput = new Date(), enabled = this.humanSimulation, keyboardPage = page) {
        const { dd, mm, yyyy } = this._getDateTimeParts(dateInput);
        const locator = page.locator(selector).first();
        await locator.waitFor({ state: 'visible', timeout: this.timeoutMs });
        await locator.scrollIntoViewIfNeeded().catch(() => {});

        if (enabled) {
            await this.humanMoveAndClick(page, selector, true);
            await this.humanPause(100, 220, true);
        } else {
            await locator.click();
        }

        const keyDelay = enabled ? this._randomInt(this.minDelayMs, this.maxDelayMs) : 20;
        await keyboardPage.keyboard.type(`${dd}${mm}`, { delay: keyDelay });
        if (enabled) await this.humanPause(80, 180, true);
        await keyboardPage.keyboard.press('ArrowRight');
        if (enabled) await this.humanPause(80, 180, true);
        await keyboardPage.keyboard.type(yyyy, { delay: keyDelay });

        if (enabled) {
            await this.humanPause(150, this.actionPauseMs, true);
        }

        return { dd, mm, yyyy };
    }

    /**
     * Resuelve el control <select> de Provincia del Emisor y espera la recarga de #SEL2emisorLocalidades.
     */
    async _selectProvinciaEmisor(page, targetValue, expectedLocalidadVal, enabled) {
        const provLocator = page.locator(this.selectors.emisorProvincia).first();
        await provLocator.waitFor({ state: 'attached', timeout: this.timeoutMs });

        const tagName = await provLocator.evaluate(el => el.tagName.toUpperCase()).catch(() => '');
        let selectLocator = provLocator;

        // Si el selector configurado apunta al contenedor/radio en lugar del <select>, localizamos el <select> de provincias
        if (tagName !== 'SELECT') {
            const locId = this.selectors.emisorLocalidades.replace(/^#/, '');
            const candidateHandle = await page.evaluateHandle((excludeId) => {
                const selects = Array.from(document.querySelectorAll('#collapseOne select'));
                return selects.find(s =>
                    s.id !== excludeId &&
                    s.querySelector('option[value="C"]') &&
                    s.querySelector('option[value="B"]')
                ) || null;
            }, locId);

            const foundEl = candidateHandle.asElement();
            if (!foundEl) {
                throw new Error(`El selector ${this.selectors.emisorProvincia} no es un <select> y no se halló un <select> de provincias en #collapseOne.`);
            }
            const realId = await foundEl.evaluate(el => el.id || el.name || '(sin id)');
            console.log(`[ArbaPlaywright] Selector ${this.selectors.emisorProvincia} es <${tagName}>; usando <select> de provincias detectado: #${realId}`);
            selectLocator = foundEl;
        }

        const locSelect = page.locator(this.selectors.emisorLocalidades).first();
        const prevSnapshot = await locSelect.evaluate(
            el => Array.from(el.options).map(o => `${o.value}:${o.text}`).join('|')
        ).catch(() => '');

        await selectLocator.scrollIntoViewIfNeeded().catch(() => {});
        if (enabled) {
            await this.humanPause(180, 420, true);
        }

        await selectLocator.selectOption(String(targetValue));

        await page.waitForFunction(
            ({ sel, prev, expectedVal }) => {
                const el = document.querySelector(sel);
                if (!el) return false;
                if (expectedVal) {
                    return Array.from(el.options).some(o => o.value === expectedVal);
                }
                const current = Array.from(el.options).map(o => `${o.value}:${o.text}`).join('|');
                return current !== prev && el.options.length > 0;
            },
            {
                sel: this.selectors.emisorLocalidades,
                prev: prevSnapshot,
                expectedVal: expectedLocalidadVal || null
            },
            { timeout: this.timeoutMs }
        );

        await this.humanPause(250, 550, enabled);
    }

    /**
     * En Modo Supervisor mantiene abierta la pestaña para inspección visual hasta que expire el tiempo, el usuario la cierre o se cancele el lote.
     */
    async _waitForSupervisorHold(page, isCancelled = null) {
        if (!this.supervisorMode || !page || page.isClosed()) return;
        console.log(`[ArbaPlaywright] Modo Supervisor activo: navegador abierto ${this.supervisorHoldOpenMs / 1000}s para inspección...`);
        await Promise.race([
            this._sleep(this.supervisorHoldOpenMs, isCancelled),
            new Promise(resolve => page.once('close', resolve))
        ]);
    }

    /**
     * Inicia una instancia de Chromium en modo supervisor (visible) o segundo plano (headless).
     */
    async _launchBrowser() {
        const launchArgs = [
            '--disable-blink-features=AutomationControlled',
            '--no-sandbox',
            '--disable-dev-shm-usage'
        ];
        if (this.supervisorMode) {
            launchArgs.push('--start-maximized');
        }

        if (this.channel) {
            try {
                return await chromium.launch({
                    headless: this.headless,
                    channel: this.channel,
                    args: launchArgs
                });
            } catch (err) {
                console.warn(`[Playwright] No se pudo iniciar canal "${this.channel}", intentando Chromium integrado:`, err.message);
            }
        }

        return chromium.launch({
            headless: this.headless,
            args: launchArgs
        });
    }

    /**
     * Ejecuta en la plataforma web de ARBA la secuencia de pasos 1 a 27.
     */
    async _ejecutarPasosPlataformaArba(page, context, datos, onProgress, useHumanSim, isCancelled = null) {
        if (!this.targetUrl) {
            throw new Error('ARBA_PLAYWRIGHT_TARGET_URL no está configurada en las variables de entorno del servidor.');
        }
        if (!this.webCuit || !this.webClaveCit) {
            throw new Error('ARBA_WEB_CUIT o ARBA_WEB_CLAVE_CIT no están configuradas en el servidor.');
        }

        const { transporte } = datos;
        let activePage = page;

        // Paso 1: Ingresar a la guía del trámite y hacer click en "Iniciar trámite"
        this._checkCancelled(isCancelled);
        onProgress?.('Paso 1/27: Ingresando a ARBA y presionando "Iniciar trámite"...', 18);
        await activePage.goto(this.targetUrl, {
            waitUntil: 'domcontentloaded',
            timeout: this.timeoutMs
        });
        await this.humanPause(350, 750, useHumanSim, isCancelled);

        const popupPromise = context.waitForEvent('page', { timeout: 6000 }).catch(() => null);
        await this.humanMoveAndClick(activePage, this.selectors.iniciarTramite, useHumanSim);
        const maybeNewPage = await popupPromise;
        if (maybeNewPage) {
            activePage = maybeNewPage;
            activePage.setDefaultTimeout(this.timeoutMs);
        }
        await activePage.waitForLoadState('domcontentloaded', { timeout: this.timeoutMs }).catch(() => {});

        // Pasos 2-3: Login con CUIT y Clave CIT
        this._checkCancelled(isCancelled);
        onProgress?.('Pasos 2-3/27: Ingresando CUIT y clave CIT en login ARBA...', 26);
        await activePage.locator(this.selectors.loginCuit).first().waitFor({ state: 'visible', timeout: this.timeoutMs });
        await this.humanType(activePage, this.selectors.loginCuit, this.webCuit, useHumanSim);
        await this.humanType(activePage, this.selectors.loginClave, this.webClaveCit, useHumanSim);
        await this.humanMoveAndClick(activePage, this.selectors.loginSubmit, useHumanSim);

        // Pasos 4-5: Pantalla CodigoTrasladoInicio.do -> Click en Continuar
        this._checkCancelled(isCancelled);
        onProgress?.('Pasos 4-5/27: Confirmando pantalla de inicio de traslado (Continuar)...', 34);
        await activePage.locator(this.selectors.continuar).first().waitFor({ state: 'visible', timeout: this.timeoutMs });
        await this.humanPause(250, 600, useHumanSim, isCancelled);
        await this.humanMoveAndClick(activePage, this.selectors.continuar, useHumanSim);

        // Pasos 6-8: Menú CodigoTrasladoMercaderiasMenu.do -> Click en "Obtener Código"
        this._checkCancelled(isCancelled);
        onProgress?.('Pasos 6-8/27: Seleccionando "Obtener Código" y esperando carga del formulario...', 42);
        await activePage.locator(this.selectors.obtenerCodigo).first().waitFor({ state: 'visible', timeout: this.timeoutMs });
        await this.humanPause(250, 600, useHumanSim, isCancelled);
        await this.humanMoveAndClick(activePage, this.selectors.obtenerCodigo, useHumanSim);

        await activePage.locator(this.selectors.sujetoGenerador).first().waitFor({ state: 'visible', timeout: this.timeoutMs });
        await activePage.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});

        // Pasos 9-10: Click en sujeto generador y esperar recarga
        this._checkCancelled(isCancelled);
        onProgress?.('Pasos 9-10/27: Seleccionando sujeto generador y aguardando recarga...', 49);
        await this._clickRadioOrControl(activePage, this.selectors.sujetoGenerador, useHumanSim);
        await activePage.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
        await this.humanPause(350, 750, useHumanSim, isCancelled);

        // Paso 11: Click en emisor tenedor
        this._checkCancelled(isCancelled);
        onProgress?.('Paso 11/27: Seleccionando condición de emisor/tenedor...', 54);
        await this._clickRadioOrControl(activePage, this.selectors.emisorTenedorLabel, useHumanSim);
        await this.humanPause(250, 550, useHumanSim, isCancelled);

        // Pasos 12-13: Seleccionar Provincia C (Capital Federal) y luego volver a B (Buenos Aires) para recargar #SEL2emisorLocalidades
        this._checkCancelled(isCancelled);
        onProgress?.('Pasos 12-13/27: Recargando localidades del emisor (C -> B)...', 60);
        await this._selectProvinciaEmisor(activePage, this.origenProvinciaTemp, null, useHumanSim);
        this._checkCancelled(isCancelled);
        await this._selectProvinciaEmisor(activePage, this.origenProvincia, this.origenLocalidadValue, useHumanSim);

        // Pasos 14-15: Seleccionar 6740 - CHACABUCO (8029) y esperar campos de domicilio
        this._checkCancelled(isCancelled);
        onProgress?.('Pasos 14-15/27: Seleccionando localidad de origen (Chacabuco)...', 66);
        const locSelect = activePage.locator(this.selectors.emisorLocalidades).first();
        await locSelect.selectOption(this.origenLocalidadValue);
        await activePage.locator(this.selectors.origenCalle).first().waitFor({ state: 'visible', timeout: this.timeoutMs });
        await this.humanPause(200, 450, useHumanSim, isCancelled);

        // Pasos 16-17: Calle y Número de origen
        this._checkCancelled(isCancelled);
        onProgress?.('Pasos 16-17/27: Completando calle y altura de origen...', 72);
        await this.humanType(activePage, this.selectors.origenCalle, this.origenCalle, useHumanSim);
        await this.humanType(activePage, this.selectors.origenNumero, this.origenNumero, useHumanSim);

        // Pasos 18-19: Transporte propio vs terceros
        this._checkCancelled(isCancelled);
        const cuitTransportista = String(transporte.cuitTransportista || '').replace(/\D/g, '').trim();
        const esTransportePropio = cuitTransportista === this.cuitEmpresa;

        if (esTransportePropio) {
            onProgress?.('Paso 18/27: Marcando Transporte Propio...', 77);
            await this._clickRadioOrControl(activePage, this.selectors.transportePropio, useHumanSim);
        } else {
            onProgress?.('Pasos 18-19/27: Marcando Transporte de Terceros e ingresando CUIT...', 77);
            await this._clickRadioOrControl(activePage, this.selectors.transporteTerceros, useHumanSim);
            await activePage.locator(this.selectors.transportistaCuit).first().waitFor({ state: 'visible', timeout: this.timeoutMs });
            await this.humanType(activePage, this.selectors.transportistaCuit, cuitTransportista, useHumanSim);
        }

        // Pasos 20-21: Patente camión y acoplado (si existe)
        this._checkCancelled(isCancelled);
        onProgress?.('Pasos 20-21/27: Ingresando patente de camión y acoplado...', 82);
        const patenteCamion = String(transporte.patente || '').toUpperCase().trim();
        const patenteAcoplado = String(transporte.patenteAcoplado || '').toUpperCase().trim();
        await this.humanType(activePage, this.selectors.patenteCamion, patenteCamion, useHumanSim);
        if (patenteAcoplado) {
            await this.humanType(activePage, this.selectors.patenteAcoplado, patenteAcoplado, useHumanSim);
        }

        // Paso 22: Click en #radioUrbano
        this._checkCancelled(isCancelled);
        onProgress?.('Paso 22/27: Seleccionando tipo de recorrido urbano...', 86);
        await this._clickRadioOrControl(activePage, this.selectors.radioRecorrido, useHumanSim);

        // Pasos 23-25: Fecha actual (DD + MM + ArrowRight + AAAA) y hora/minutos actuales
        this._checkCancelled(isCancelled);
        onProgress?.('Pasos 23-25/27: Ingresando fecha y hora actual de traslado...', 90);
        const now = new Date();
        const { hh, min } = this._getDateTimeParts(now);
        await this.humanTypeDate(activePage, this.selectors.fechaTraslado, now, useHumanSim);
        await this.humanType(activePage, this.selectors.horaTraslado, hh, useHumanSim);
        await this.humanType(activePage, this.selectors.minutoTraslado, min, useHumanSim);

        // Pasos 26-27: Distancia y operación identificada
        this._checkCancelled(isCancelled);
        onProgress?.('Pasos 26-27/27: Seleccionando distancia y operación identificada...', 94);
        await this._clickRadioOrControl(activePage, this.selectors.distancia, useHumanSim);
        await this._clickRadioOrControl(activePage, this.selectors.operacion, useHumanSim);

        this._checkCancelled(isCancelled);
        onProgress?.(
            this.supervisorMode
                ? 'Pasos 1 a 27 completados en Modo Supervisor. Navegador abierto para verificación visual...'
                : 'Pasos 1 a 27 completados en ARBA (tramo restante pendiente de implementación).',
            96
        );

        await this._waitForSupervisorHold(activePage, isCancelled);

        return {
            success: false,
            nroCOT: null,
            pendingMapping: true,
            errores: [
                {
                    codigo: 'ARBA_PASO_27_COMPLETADO',
                    descripcion: 'Pasos 1 a 27 ejecutados en plataforma web ARBA. Pendiente implementar carga de destinatario, remito, ítems de productos y confirmación final.',
                    tipo: 'CONFIGURACION'
                }
            ]
        };
    }

    /**
     * Procesa la regeneración de COT para un remito en Modo Supervisor (visible) o Segundo Plano (headless).
     * Captura cualquier error de forma controlada para no interrumpir el ciclo de los demás remitos.
     */
    async procesarRemito({ remito, cabecera, productos, transporte, onProgress, humanSimulation, isCancelled = null, onBrowserStarted = null }) {
        const useHumanSim = typeof humanSimulation === 'boolean' ? humanSimulation : this.humanSimulation;
        const payloadCOT = {
            ...cabecera,
            cuitTransportista: String(transporte.cuitTransportista || '').replace(/\D/g, '').trim(),
            razonSocialTransportista: transporte.razonSocialTransportista,
            patente: String(transporte.patente || '').toUpperCase().trim(),
            patenteAcoplado: String(transporte.patenteAcoplado || '').toUpperCase().trim(),
            fechaPartida: transporte.fechaPartida,
            horaPartida: transporte.horaPartida,
            productos
        };

        // Generamos también el TXT estructurado de respaldo/auditoría
        const archivoGenerado = this.arbaService.generarArchivoCOT(payloadCOT);

        // Modo alternativo HTTP_TXT si se configura explícitamente en .env
        if (this.cotMode === 'HTTP_TXT') {
            this._checkCancelled(isCancelled);
            onProgress?.(`Enviando archivo COT por HTTP a ARBA para remito ${remito.comprobante}...`, 70);
            const resultado = await this.arbaService.enviarCOT(archivoGenerado.contenido, archivoGenerado.nombreArchivo);
            return {
                ...resultado,
                detalle: payloadCOT,
                archivo: archivoGenerado,
                humanSimulationUsed: false
            };
        }

        let browser = null;
        let context = null;

        try {
            this._checkCancelled(isCancelled);
            const modoTexto = this.supervisorMode ? 'Modo Supervisor (visible)' : 'Segundo Plano (Headless)';
            onProgress?.(`Iniciando navegador en ${modoTexto} para remito ${remito.comprobante}...`, 10);
            browser = await this._launchBrowser();
            onBrowserStarted?.({ browser, context: null });
            this._checkCancelled(isCancelled);

            context = await browser.newContext({
                viewport: this.supervisorMode ? null : { width: 1366, height: 900 },
                ignoreHTTPSErrors: true
            });
            onBrowserStarted?.({ browser, context });

            const page = await context.newPage();
            page.setDefaultTimeout(this.timeoutMs);

            const resultadoWeb = await this._ejecutarPasosPlataformaArba(
                page,
                context,
                { remito, cabecera, productos, transporte, payloadCOT },
                onProgress,
                useHumanSim,
                isCancelled
            );

            return {
                ...resultadoWeb,
                detalle: payloadCOT,
                archivo: archivoGenerado,
                humanSimulationUsed: useHumanSim
            };
        } catch (error) {
            const wasCancelled = error.code === 'JOB_CANCELLED' || (typeof isCancelled === 'function' && isCancelled());
            if (wasCancelled) {
                console.warn(`[ArbaPlaywright] Remito ${remito.comprobante} cancelado inmediatamente por el usuario.`);
                return {
                    cancelled: true,
                    success: false,
                    nroCOT: null,
                    errores: [
                        {
                            codigo: 'JOB_CANCELLED',
                            descripcion: 'Proceso cancelado por el usuario.',
                            tipo: 'CANCELADO'
                        }
                    ],
                    detalle: payloadCOT,
                    archivo: archivoGenerado,
                    humanSimulationUsed: useHumanSim
                };
            }

            console.error(`[ArbaPlaywright] Error controlado procesando remito ${remito.comprobante}:`, error.message);
            return {
                success: false,
                nroCOT: null,
                errores: [
                    {
                        codigo: 'PLAYWRIGHT_ERROR',
                        descripcion: error.message || 'Error inesperado ejecutando Playwright.',
                        tipo: 'AUTOMATIZACION'
                    }
                ],
                detalle: payloadCOT,
                archivo: archivoGenerado,
                humanSimulationUsed: useHumanSim
            };
        } finally {
            onBrowserStarted?.({ browser: null, context: null });
            if (context) {
                await context.close().catch(() => {});
            }
            if (browser) {
                await browser.close().catch(() => {});
            }
        }
    }
}

module.exports = ArbaPlaywrightService;
