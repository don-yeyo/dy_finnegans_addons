const nodemailer = require('nodemailer');

/**
 * MailerService — Envío de resúmenes HTML de Regeneración de COT vía SMTP (Nodemailer).
 * Parametrizado por env vars (incluye versión TLS y timeouts para compatibilidad STARTTLS Office365/Outlook).
 */
class MailerService {
    constructor() {
        this.smtpHost = (process.env.ALERTA_SMTP_HOST || '').trim();
        this.smtpPort = parseInt(process.env.ALERTA_SMTP_PORT || '587', 10);
        this.smtpSecure = process.env.ALERTA_SMTP_SECURE === 'true' || this.smtpPort === 465;
        this.smtpUser = (process.env.ALERTA_SMTP_USER || '').trim();
        this.smtpPass = process.env.ALERTA_SMTP_PASSWORD || '';
        this.senderName = process.env.ALERTA_SMTP_NAME || 'Don Yeyo - Regeneración COT ARBA';
        this.senderEmail = (process.env.ALERTA_EMAIL_REMITENTE || this.smtpUser).trim();
        this.defaultSubject = process.env.ALERTA_SMTP_SUBJECT || 'Resumen Regeneración de COT ARBA';
        this.rejectUnauthorized = process.env.SMTP_TLS_REJECT_UNAUTHORIZED !== '0';
        this.tlsMinVersion = (process.env.ALERTA_SMTP_TLS_MIN_VERSION || 'TLSv1.2').trim();
        this.tlsMaxVersion = (process.env.ALERTA_SMTP_TLS_MAX_VERSION || 'TLSv1.2').trim();
        this.smtpTimeoutMs = parseInt(process.env.ALERTA_SMTP_TIMEOUT_MS || '20000', 10);

        this.destinatarios = (process.env.ALERTA_EMAIL_DESTINO || '')
            .split(',')
            .map(e => e.trim().toLowerCase())
            .filter(e => e.length > 0 && e.includes('@'));
    }

    _escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    _buildRecipients(extraEmail) {
        const set = new Set(this.destinatarios);
        if (extraEmail && typeof extraEmail === 'string' && extraEmail.includes('@')) {
            set.add(extraEmail.trim().toLowerCase());
        }
        return Array.from(set);
    }

    isConfigured(recipients) {
        if (!this.smtpHost) return { ok: false, reason: 'ALERTA_SMTP_HOST no configurado.' };
        if (!this.smtpUser || !this.smtpPass) return { ok: false, reason: 'Faltan credenciales SMTP (ALERTA_SMTP_USER / ALERTA_SMTP_PASSWORD).' };
        if (!recipients || recipients.length === 0) return { ok: false, reason: 'No hay casillas de destino configuradas.' };
        return { ok: true };
    }

    _createTransporter() {
        const tlsOptions = {
            rejectUnauthorized: this.rejectUnauthorized
        };
        if (this.tlsMinVersion) tlsOptions.minVersion = this.tlsMinVersion;
        if (this.tlsMaxVersion) tlsOptions.maxVersion = this.tlsMaxVersion;

        return nodemailer.createTransport({
            host: this.smtpHost,
            port: this.smtpPort,
            secure: this.smtpSecure,
            connectionTimeout: this.smtpTimeoutMs,
            greetingTimeout: this.smtpTimeoutMs,
            socketTimeout: this.smtpTimeoutMs,
            auth: {
                user: this.smtpUser,
                pass: this.smtpPass
            },
            tls: tlsOptions
        });
    }

    /**
     * Envía el correo con el resumen completo del lote procesado (o cancelado).
     */
    async enviarResumenRegeneracionCOT({
        hojaRuta = {},
        transporte = {},
        usuarioEjecutor = {},
        resultados = [],
        fechaInicio,
        duracionMs = 0,
        cancelado = false,
        puntoCancelacion = null,
        fechaCancelacion = null,
        logAttachment = null
    }) {
        const recipients = this._buildRecipients(usuarioEjecutor?.email);
        const check = this.isConfigured(recipients);
        if (!check.ok) {
            console.warn(`ℹ [Mailer] Envío omitido: ${check.reason}`);
            return { sent: false, recipients, error: check.reason };
        }

        const total = resultados.length;
        const exitosos = resultados.filter(r => r.success).length;
        const canceladosCount = resultados.filter(r => r.status === 'cancelled').length;
        const noProcesadosCount = resultados.filter(r => r.status === 'skipped').length;
        const fallidos = resultados.filter(r => !r.success && r.status !== 'cancelled' && r.status !== 'skipped').length;
        const pendientesOCancelados = canceladosCount + noProcesadosCount;

        let statusIcon = '✅';
        let statusText = 'Finalizado Exitosamente';
        let accentColor = '#16a34a';
        let bannerBg = '#f0fdf4';

        if (cancelado) {
            statusIcon = '🛑';
            statusText = 'Proceso Cancelado por el Usuario';
            accentColor = '#d97706';
            bannerBg = '#fffbeb';
        } else if (fallidos > 0 && exitosos > 0) {
            statusIcon = '⚠️';
            statusText = `Finalizado con ${fallidos} Observación(es) / Error(es)`;
            accentColor = '#d97706';
            bannerBg = '#fffbeb';
        } else if (fallidos > 0 && exitosos === 0) {
            statusIcon = '❌';
            statusText = 'Finalizado con Errores';
            accentColor = '#dc2626';
            bannerBg = '#fef2f2';
        }

        const hrCodigo = this._escapeHtml(hojaRuta.DOCNROINTERNO || hojaRuta.docNroInternal || '-');
        const viajeNombre = this._escapeHtml(hojaRuta.VIAJE || '-');
        const fechaHora = new Date(fechaInicio || Date.now()).toLocaleString('es-AR', {
            timeZone: 'America/Argentina/Buenos_Aires'
        });
        const fechaCancelacionFmt = fechaCancelacion
            ? new Date(fechaCancelacion).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' })
            : null;
        const duracionSeg = (duracionMs / 1000).toFixed(1);

        const subject = `${statusIcon} [Don Yeyo] ${this.defaultSubject} (${hrCodigo}) - ${statusText}`;

        const rowsHtml = resultados.map((r, idx) => {
            const bg = idx % 2 === 1 ? '#f8fafc' : '#ffffff';
            let badge;
            let detalleResultado;

            if (r.success) {
                badge = '<span style="color:#0f5132;background-color:#d1e7dd;padding:4px 8px;border-radius:4px;font-weight:bold;font-size:11px;">ÉXITO</span>';
                detalleResultado = `<strong style="color:#0f5132;">COT: ${this._escapeHtml(r.nroCOT || '-')}</strong>`;
            } else if (r.status === 'cancelled') {
                badge = '<span style="color:#92400e;background-color:#fef3c7;padding:4px 8px;border-radius:4px;font-weight:bold;font-size:11px;">CANCELADO</span>';
                detalleResultado = `<span style="color:#92400e;">${this._escapeHtml(r.error || 'Cancelado durante su procesamiento')}</span>`;
            } else if (r.status === 'skipped') {
                badge = '<span style="color:#475569;background-color:#e2e8f0;padding:4px 8px;border-radius:4px;font-weight:bold;font-size:11px;">NO PROCESADO</span>';
                detalleResultado = `<span style="color:#64748b;">${this._escapeHtml(r.error || 'Omitido por cancelación del lote')}</span>`;
            } else {
                badge = '<span style="color:#842029;background-color:#f8d7da;padding:4px 8px;border-radius:4px;font-weight:bold;font-size:11px;">ERROR</span>';
                detalleResultado = `<span style="color:#991b1b;">${this._escapeHtml(r.error || 'Error no especificado')}</span>`;
            }

            const importeFmt = typeof r.importeTotal === 'number'
                ? `$ ${r.importeTotal.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                : '-';

            return `
                <tr style="border-bottom:1px solid #e2e8f0;background-color:${bg};">
                    <td style="padding:10px;font-family:monospace;font-weight:bold;color:#0d2c5c;">${this._escapeHtml(r.comprobante || '-')}</td>
                    <td style="padding:10px;font-family:monospace;font-size:12px;">${this._escapeHtml(r.docNroInt || '-')}</td>
                    <td style="padding:10px;">${this._escapeHtml(r.cliente || '-')}</td>
                    <td style="padding:10px;text-align:center;">${r.cantidadProductos ?? r.cantidadItems ?? '-'}</td>
                    <td style="padding:10px;text-align:right;">${importeFmt}</td>
                    <td style="padding:10px;text-align:center;">${badge}</td>
                    <td style="padding:10px;font-size:12px;">${detalleResultado}</td>
                </tr>
            `;
        }).join('');

        const cancelacionBannerHtml = cancelado ? `
            <div style="margin-bottom: 20px; padding: 14px 16px; background-color: #fff7ed; border: 1px solid #fdba74; border-left: 4px solid #ea580c; border-radius: 6px; font-size: 13px; color: #9a3412;">
                <p style="margin: 0 0 4px 0; font-weight: bold;">🛑 Detalle de Cancelación</p>
                <p style="margin: 0 0 4px 0;"><strong>Punto donde se detuvo:</strong> ${this._escapeHtml(puntoCancelacion || 'En curso')}</p>
                ${fechaCancelacionFmt ? `<p style="margin: 0;"><strong>Hora de cancelación:</strong> ${this._escapeHtml(fechaCancelacionFmt)}</p>` : ''}
            </div>
        ` : '';

        const htmlBody = `
            <div style="font-family: Arial, sans-serif; color: #1e293b; max-width: 920px; margin: 0 auto; line-height: 1.5;">
                <div style="background-color: #0d2c5c; color: #ffffff; padding: 20px 24px; border-radius: 8px 8px 0 0;">
                    <h2 style="margin: 0; font-size: 20px;">🚚 Don Yeyo S.A. — Regeneración de COT (ARBA)</h2>
                    <p style="margin: 4px 0 0 0; font-size: 13px; color: #cbd5e1;">Finnegans Addons — Reporte de Ejecución</p>
                </div>

                <div style="padding: 24px; border: 1px solid #cbd5e1; border-top: none; border-radius: 0 0 8px 8px; background-color: #ffffff;">
                    <div style="margin-bottom: 20px; padding: 14px 16px; background-color: ${bannerBg}; border-left: 4px solid ${accentColor}; border-radius: 4px;">
                        <p style="margin: 0; font-size: 16px; font-weight: bold; color: #0f172a;">${statusIcon} Estado: ${statusText}</p>
                        <p style="margin: 4px 0 0 0; font-size: 13px; color: #475569;">
                            Fecha y Hora: <strong>${this._escapeHtml(fechaHora)}</strong> |
                            Operador: <strong>${this._escapeHtml(usuarioEjecutor?.name || '-')} (${this._escapeHtml(usuarioEjecutor?.email || '-')})</strong>
                        </p>
                    </div>

                    ${cancelacionBannerHtml}

                    <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px;">
                        <tr>
                            <td style="padding: 12px; background: #eef2f5; text-align: center; border-radius: 6px; width: 20%;">
                                <div style="font-size: 11px; text-transform: uppercase; color: #64748b; font-weight: bold;">Seleccionados</div>
                                <div style="font-size: 22px; font-weight: bold; color: #0d2c5c; margin-top: 4px;">${total}</div>
                            </td>
                            <td style="width: 8px;"></td>
                            <td style="padding: 12px; background: #d1e7dd; text-align: center; border-radius: 6px; width: 20%;">
                                <div style="font-size: 11px; text-transform: uppercase; color: #0f5132; font-weight: bold;">Exitosos</div>
                                <div style="font-size: 22px; font-weight: bold; color: #0f5132; margin-top: 4px;">${exitosos}</div>
                            </td>
                            <td style="width: 8px;"></td>
                            <td style="padding: 12px; background: #f8d7da; text-align: center; border-radius: 6px; width: 20%;">
                                <div style="font-size: 11px; text-transform: uppercase; color: #842029; font-weight: bold;">Con Error</div>
                                <div style="font-size: 22px; font-weight: bold; color: #842029; margin-top: 4px;">${fallidos}</div>
                            </td>
                            <td style="width: 8px;"></td>
                            <td style="padding: 12px; background: #fef3c7; text-align: center; border-radius: 6px; width: 20%;">
                                <div style="font-size: 11px; text-transform: uppercase; color: #92400e; font-weight: bold;">Cancelados / Om.</div>
                                <div style="font-size: 22px; font-weight: bold; color: #92400e; margin-top: 4px;">${pendientesOCancelados}</div>
                            </td>
                            <td style="width: 8px;"></td>
                            <td style="padding: 12px; background: #f8fafc; border: 1px solid #e2e8f0; text-align: center; border-radius: 6px; width: 20%;">
                                <div style="font-size: 11px; text-transform: uppercase; color: #64748b; font-weight: bold;">Duración</div>
                                <div style="font-size: 22px; font-weight: bold; color: #334155; margin-top: 4px;">${duracionSeg}s</div>
                            </td>
                        </tr>
                    </table>

                    <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 14px 16px; margin-bottom: 20px; font-size: 13px;">
                        <p style="margin: 0 0 6px 0;"><strong>Viaje / Hoja de Ruta:</strong> ${hrCodigo} (${viajeNombre})</p>
                        <p style="margin: 0 0 6px 0;">
                            <strong>Nuevo Transportista:</strong> ${this._escapeHtml(transporte.razonSocialTransportista || '-')}
                            (CUIT: ${this._escapeHtml(transporte.cuitTransportista || '-')})
                        </p>
                        <p style="margin: 0;">
                            <strong>Patente Camión:</strong> ${this._escapeHtml(transporte.patente || '-')} |
                            <strong>Patente Acoplado:</strong> ${this._escapeHtml(transporte.patenteAcoplado || 'N/A')} |
                            <strong>Salida:</strong> ${this._escapeHtml(transporte.fechaPartida || '-')} ${this._escapeHtml(transporte.horaPartida || '')}
                        </p>
                    </div>

                    <h3 style="font-size: 15px; margin: 20px 0 10px 0; color: #0d2c5c; border-bottom: 2px solid #e2e8f0; padding-bottom: 6px;">
                        📋 Detalle por Remito
                    </h3>

                    <table style="width: 100%; border-collapse: collapse; font-size: 13px; text-align: left;">
                        <thead>
                            <tr style="background-color: #0d2c5c; color: #ffffff;">
                                <th style="padding: 10px;">Remito</th>
                                <th style="padding: 10px;">Doc. Interno</th>
                                <th style="padding: 10px;">Cliente</th>
                                <th style="padding: 10px; text-align: center;">Ítems</th>
                                <th style="padding: 10px; text-align: right;">Importe</th>
                                <th style="padding: 10px; text-align: center;">Estado</th>
                                <th style="padding: 10px;">Resultado</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${rowsHtml}
                        </tbody>
                    </table>

                    <p style="margin-top: 20px; font-size: 11.5px; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 12px;">
                        ${logAttachment?.content ? `📎 Se adjunta el log completo de ejecución en <strong>${this._escapeHtml(logAttachment.filename || 'log_ejecucion.txt')}</strong>.<br/>` : ''}
                        Mensaje generado automáticamente por Finnegans Addons — Don Yeyo S.A.
                    </p>
                </div>
            </div>
        `;

        const textBody = [
            `DON YEYO S.A. - RESUMEN REGENERACION COT ARBA`,
            `Estado: ${statusText}`,
            ...(cancelado ? [`Punto de cancelación: ${puntoCancelacion || '-'}`] : []),
            `Fecha: ${fechaHora} | Operador: ${usuarioEjecutor?.name || '-'} (${usuarioEjecutor?.email || '-'})`,
            `Hoja de Ruta: ${hojaRuta.DOCNROINTERNO || '-'} (${hojaRuta.VIAJE || '-'})`,
            `Transportista: ${transporte.razonSocialTransportista || '-'} (CUIT: ${transporte.cuitTransportista || '-'})`,
            `Patente: ${transporte.patente || '-'} | Acoplado: ${transporte.patenteAcoplado || 'N/A'} | Salida: ${transporte.fechaPartida || '-'} ${transporte.horaPartida || ''}`,
            `Totales: ${total} seleccionados | ${exitosos} exitosos | ${fallidos} con error | ${pendientesOCancelados} cancelados/no procesados`,
            ``,
            ...resultados.map(r => {
                const tag = r.success
                    ? `EXITO COT ${r.nroCOT}`
                    : r.status === 'cancelled'
                        ? `CANCELADO (${r.error})`
                        : r.status === 'skipped'
                            ? `NO PROCESADO (${r.error})`
                            : `ERROR: ${r.error}`;
                return `- ${r.comprobante} (${r.cliente}): ${tag}`;
            }),
            ...(logAttachment?.content ? ['', `Log adjunto: ${logAttachment.filename || 'log_ejecucion.txt'}`] : [])
        ].join('\n');

        const attachments = [];
        if (logAttachment && logAttachment.content) {
            attachments.push({
                filename: logAttachment.filename || 'log_cot_arba.txt',
                content: Buffer.from(String(logAttachment.content), 'utf8'),
                contentType: 'text/plain; charset=utf-8'
            });
        }

        let lastError = null;
        for (let attempt = 1; attempt <= 2; attempt++) {
            try {
                const transporter = this._createTransporter();
                const info = await transporter.sendMail({
                    from: `"${this.senderName}" <${this.senderEmail}>`,
                    to: recipients.join(', '),
                    subject,
                    text: textBody,
                    html: htmlBody,
                    ...(attachments.length ? { attachments } : {})
                });

                console.log(`✓ [Mailer] Resumen enviado a [${recipients.join(', ')}] (MessageID: ${info.messageId})`);
                return { sent: true, recipients, messageId: info.messageId, error: null };
            } catch (err) {
                lastError = err;
                console.warn(`⚠ [Mailer] Intento ${attempt}/2 falló (${err.message})`);
            }
        }

        console.error('❌ [Mailer] Error enviando resumen por email:', lastError?.message);
        return { sent: false, recipients, error: lastError?.message || 'Error desconocido SMTP' };
    }
}

module.exports = MailerService;
