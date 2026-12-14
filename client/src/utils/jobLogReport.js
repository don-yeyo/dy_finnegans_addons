/**
 * Utilidades puras para formatear y copiar informes completos de trabajos COT ARBA
 * en formato texto plano y HTML con estilos inline compatibles con clientes de correo y mensajería.
 */

const JOB_STATUS_LABELS = {
    pending: 'En cola',
    running: 'En ejecución',
    cancelling: 'Cancelando...',
    cancelled: 'Cancelado',
    completed: 'Finalizado',
    completed_with_errors: 'Finalizado con errores',
    failed: 'Fallido',
    error: 'Error'
};

const ITEM_STATUS_LABELS = {
    pending: 'Pendiente',
    processing: 'Procesando',
    success: 'Exitoso',
    error: 'Error',
    cancelled: 'Cancelado',
    skipped: 'Omitido',
    uncertain: 'Requiere verificación'
};

const LEVEL_STYLES = {
    INFO: { bg: '#eff6ff', border: '#93c5fd', text: '#1d4ed8' },
    SUCCESS: { bg: '#ecfdf5', border: '#6ee7b7', text: '#047857' },
    WARNING: { bg: '#fffbeb', border: '#fcd34d', text: '#b45309' },
    ERROR: { bg: '#fef2f2', border: '#fca5a5', text: '#b91c1c' }
};

export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function sanitizeReportText(value) {
    return String(value ?? '')
        .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
        .replace(/(ACCESS_TOKEN|token|password|clave_?cit|secret|cookie)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]');
}

export function formatJobStatusLabel(status) {
    return JOB_STATUS_LABELS[status] || String(status || 'Desconocido');
}

export function formatItemStatusLabel(status) {
    return ITEM_STATUS_LABELS[status] || String(status || 'Pendiente');
}

export function formatDateTimeLocal(iso) {
    if (!iso) return '-';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('es-AR', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    });
}

export function formatLogTime(iso) {
    if (!iso) return '--:--:--';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleTimeString('es-AR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    });
}

function computeSummaryMetrics(jobState = {}) {
    const results = Array.isArray(jobState.results) ? jobState.results : [];
    const total = Number(jobState.totalRemitos ?? results.length) || 0;
    const exitosos = jobState.successCount ?? results.filter(r => r.status === 'success' || r.success).length;
    const fallidos = jobState.errorCount ?? results.filter(r => r.status === 'error').length;
    const cancelados = jobState.cancelledCount ?? results.filter(r => r.status === 'cancelled' || r.status === 'skipped').length;
    const inciertos = jobState.uncertainCount ?? results.filter(r => r.status === 'uncertain' || r.requiresVerification).length;
    const procesados = jobState.processedCount ?? results.filter(r => r.status && r.status !== 'pending' && r.status !== 'processing').length;
    const porcentaje = Number(jobState.percent ?? 0);

    return { total, procesados, exitosos, fallidos, cancelados, inciertos, porcentaje };
}

export function buildLogReportPlainText(jobState = {}, logs = []) {
    const m = computeSummaryMetrics(jobState);
    const hr = jobState.hojaRutaNro || jobState.hojaRuta?.DOCNROINTERNO || '-';
    const lines = [
        'INFORME DE REGENERACIÓN DE COT ARBA — DON YEYO S.A.',
        '='.repeat(64),
        `Job ID:        ${jobState.jobId || '-'}`,
        `Estado:        ${formatJobStatusLabel(jobState.status)} (${m.porcentaje}%)`,
        `Hoja de Ruta:  ${sanitizeReportText(hr)}`,
        `Inicio:        ${formatDateTimeLocal(jobState.startedAt || jobState.createdAt)}`,
        `Finalización:  ${formatDateTimeLocal(jobState.finishedAt)}`,
        `Resumen:       Total=${m.total} | Procesados=${m.procesados} | Exitosos=${m.exitosos} | Fallidos=${m.fallidos} | Cancelados/Omitidos=${m.cancelados}${m.inciertos > 0 ? ` | Verificación manual=${m.inciertos}` : ''}`,
        ''
    ];

    const results = Array.isArray(jobState.results) ? jobState.results : [];
    if (results.length > 0) {
        lines.push('DETALLE POR REMITO');
        lines.push('-'.repeat(64));
        for (const r of results) {
            const label = sanitizeReportText(r.comprobante || r.docNroInt || r.remitoId);
            const st = formatItemStatusLabel(r.status);
            const cot = r.nroCOT ? `COT ${sanitizeReportText(r.nroCOT)}` : '-';
            const err = r.error ? ` | ${sanitizeReportText(r.error)}` : '';
            lines.push(`- ${label} (${sanitizeReportText(r.cliente || '-')}) -> ${st} | ${cot}${err}`);
        }
        lines.push('');
    }

    lines.push('LOG CRONOLÓGICO COMPLETO');
    lines.push('-'.repeat(64));
    if (!Array.isArray(logs) || logs.length === 0) {
        lines.push('(Sin entradas de log registradas)');
    } else {
        for (const entry of logs) {
            const ts = formatDateTimeLocal(entry.createdAt);
            const lvl = String(entry.level || 'INFO').toUpperCase();
            const step = entry.step ? ` [${sanitizeReportText(entry.step)}]` : '';
            const msg = sanitizeReportText(entry.message || '');
            lines.push(`[${ts}] [${lvl}]${step} ${msg}`);
        }
    }

    lines.push('');
    lines.push('RESUMEN FINAL');
    lines.push('-'.repeat(64));
    lines.push(sanitizeReportText(jobState.currentStepDescription || formatJobStatusLabel(jobState.status)));

    return lines.join('\n');
}

export function buildLogReportHtml(jobState = {}, logs = []) {
    const m = computeSummaryMetrics(jobState);
    const hr = sanitizeReportText(jobState.hojaRutaNro || jobState.hojaRuta?.DOCNROINTERNO || '-');
    const results = Array.isArray(jobState.results) ? jobState.results : [];
    const logList = Array.isArray(logs) ? logs : [];

    const itemRowsHtml = results.map((r) => {
        const st = formatItemStatusLabel(r.status);
        const cot = r.nroCOT ? escapeHtml(sanitizeReportText(r.nroCOT)) : '-';
        const detail = r.error ? escapeHtml(sanitizeReportText(r.error)) : (r.requiresVerification ? 'Requiere verificación en ARBA' : '-');
        const stColor = r.status === 'success'
            ? '#047857'
            : (r.status === 'error' ? '#b91c1c' : (r.status === 'uncertain' || r.status === 'cancelled' ? '#b45309' : '#334155'));
        return `<tr>
            <td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;font-weight:600;color:#0f172a;">${escapeHtml(sanitizeReportText(r.comprobante || r.remitoId))}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;color:#334155;">${escapeHtml(sanitizeReportText(r.cliente || '-'))}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;font-weight:700;color:${stColor};">${escapeHtml(st)}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;font-family:Consolas,monospace;color:#0f172a;">${cot}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;color:#475569;">${detail}</td>
        </tr>`;
    }).join('');

    const logsHtml = logList.length === 0
        ? `<div style="padding:10px;color:#64748b;font-style:italic;">Sin entradas de log registradas.</div>`
        : logList.map((entry) => {
            const lvl = String(entry.level || 'INFO').toUpperCase();
            const st = LEVEL_STYLES[lvl] || LEVEL_STYLES.INFO;
            const ts = escapeHtml(formatDateTimeLocal(entry.createdAt));
            const step = entry.step ? `<span style="color:#475569;font-weight:600;">[${escapeHtml(sanitizeReportText(entry.step))}]</span> ` : '';
            const msg = escapeHtml(sanitizeReportText(entry.message || ''));
            return `<div style="padding:5px 8px;border-bottom:1px solid #e2e8f0;font-family:Consolas,'Courier New',monospace;font-size:12px;line-height:1.45;color:#1e293b;">
                <span style="color:#64748b;">[${ts}]</span>
                <span style="display:inline-block;padding:1px 6px;border-radius:4px;font-weight:700;font-size:11px;background:${st.bg};border:1px solid ${st.border};color:${st.text};">${escapeHtml(lvl)}</span>
                ${step}${msg}
            </div>`;
        }).join('');

    return `<div style="font-family:'Segoe UI',Arial,sans-serif;color:#0f172a;max-width:860px;margin:0 auto;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;background:#ffffff;">
        <div style="background:#0d2c5c;color:#ffffff;padding:16px 20px;">
            <div style="font-size:16px;font-weight:700;margin:0;">Informe de Regeneración de COT ARBA — Don Yeyo S.A.</div>
            <div style="font-size:12px;color:#cbd5e1;margin-top:4px;">Job ID: <span style="font-family:Consolas,monospace;">${escapeHtml(jobState.jobId || '-')}</span></div>
        </div>
        <div style="padding:16px 20px;">
            <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:14px;">
                <tr>
                    <td style="padding:4px 8px;color:#475569;width:140px;"><strong>Estado general:</strong></td>
                    <td style="padding:4px 8px;color:#0f172a;font-weight:700;">${escapeHtml(formatJobStatusLabel(jobState.status))} (${m.porcentaje}%)</td>
                    <td style="padding:4px 8px;color:#475569;width:130px;"><strong>Hoja de Ruta:</strong></td>
                    <td style="padding:4px 8px;color:#0f172a;">${escapeHtml(hr)}</td>
                </tr>
                <tr>
                    <td style="padding:4px 8px;color:#475569;"><strong>Inicio:</strong></td>
                    <td style="padding:4px 8px;color:#0f172a;">${escapeHtml(formatDateTimeLocal(jobState.startedAt || jobState.createdAt))}</td>
                    <td style="padding:4px 8px;color:#475569;"><strong>Finalización:</strong></td>
                    <td style="padding:4px 8px;color:#0f172a;">${escapeHtml(formatDateTimeLocal(jobState.finishedAt))}</td>
                </tr>
                <tr>
                    <td style="padding:4px 8px;color:#475569;"><strong>Totales:</strong></td>
                    <td colspan="3" style="padding:4px 8px;color:#0f172a;">
                        Total: <strong>${m.total}</strong> &nbsp;|&nbsp;
                        Procesados: <strong>${m.procesados}</strong> &nbsp;|&nbsp;
                        Exitosos: <strong style="color:#047857;">${m.exitosos}</strong> &nbsp;|&nbsp;
                        Fallidos: <strong style="color:#b91c1c;">${m.fallidos}</strong>
                        ${m.cancelados > 0 ? `&nbsp;|&nbsp; Cancelados/Omitidos: <strong style="color:#b45309;">${m.cancelados}</strong>` : ''}
                        ${m.inciertos > 0 ? `&nbsp;|&nbsp; Verificación: <strong style="color:#b45309;">${m.inciertos}</strong>` : ''}
                    </td>
                </tr>
            </table>
            ${results.length > 0 ? `
            <div style="font-size:13px;font-weight:700;color:#0d2c5c;margin:12px 0 6px 0;">Detalle por remito</div>
            <table style="width:100%;border-collapse:collapse;font-size:12px;border:1px solid #e2e8f0;margin-bottom:14px;">
                <thead>
                    <tr style="background:#f8fafc;text-align:left;color:#475569;">
                        <th style="padding:6px 10px;border-bottom:1px solid #cbd5e1;">Remito</th>
                        <th style="padding:6px 10px;border-bottom:1px solid #cbd5e1;">Cliente</th>
                        <th style="padding:6px 10px;border-bottom:1px solid #cbd5e1;">Estado</th>
                        <th style="padding:6px 10px;border-bottom:1px solid #cbd5e1;">COT</th>
                        <th style="padding:6px 10px;border-bottom:1px solid #cbd5e1;">Detalle</th>
                    </tr>
                </thead>
                <tbody>${itemRowsHtml}</tbody>
            </table>` : ''}
            <div style="font-size:13px;font-weight:700;color:#0d2c5c;margin:12px 0 6px 0;">Log cronológico completo (${logList.length} entradas)</div>
            <div style="border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;">
                ${logsHtml}
            </div>
            <div style="margin-top:14px;padding:10px 12px;background:#f1f5f9;border-left:4px solid #0d2c5c;font-size:12px;color:#1e293b;">
                <strong>Resumen final:</strong> ${escapeHtml(sanitizeReportText(jobState.currentStepDescription || formatJobStatusLabel(jobState.status)))}
            </div>
        </div>
    </div>`;
}

export async function copyJobReportToClipboard(jobState, logs = []) {
    const plain = buildLogReportPlainText(jobState, logs);
    const html = buildLogReportHtml(jobState, logs);

    if (typeof navigator !== 'undefined' && navigator.clipboard) {
        if (typeof window !== 'undefined' && typeof window.ClipboardItem === 'function' && typeof navigator.clipboard.write === 'function') {
            try {
                const item = new window.ClipboardItem({
                    'text/html': new Blob([html], { type: 'text/html' }),
                    'text/plain': new Blob([plain], { type: 'text/plain' })
                });
                await navigator.clipboard.write([item]);
                return { ok: true, mode: 'rich' };
            } catch (_) {
                // Fallback a texto plano si el navegador restringe ClipboardItem
            }
        }
        if (typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(plain);
            return { ok: true, mode: 'plain' };
        }
    }

    if (typeof document !== 'undefined') {
        const ta = document.createElement('textarea');
        ta.value = plain;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const copied = document.execCommand('copy');
        document.body.removeChild(ta);
        if (copied) return { ok: true, mode: 'fallback' };
    }

    throw new Error('El navegador no permitió copiar al portapapeles.');
}
