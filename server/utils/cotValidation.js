/**
 * Helpers compartidos de validación y normalización para datos de transporte COT ARBA.
 */

function normalizeTransporte(transporte = {}) {
    return {
        ...transporte,
        razonSocialTransportista: String(transporte.razonSocialTransportista || '').trim(),
        cuitTransportista: String(transporte.cuitTransportista || '').replace(/\D/g, ''),
        patente: String(transporte.patente || '').toUpperCase().trim(),
        patenteAcoplado: String(transporte.patenteAcoplado || '').toUpperCase().trim(),
        fechaPartida: String(transporte.fechaPartida || '').trim(),
        horaPartida: String(transporte.horaPartida || '').trim()
    };
}

function validarDatosTransporte(transporte = {}) {
    const errores = [];
    const norm = normalizeTransporte(transporte);

    if (!norm.razonSocialTransportista) errores.push('Transportista obligatorio');
    if (norm.cuitTransportista.length !== 11) errores.push('CUIT del Transportista debe tener 11 dígitos');
    if (!norm.patente || !/^[A-Z0-9]{6,7}$/.test(norm.patente)) {
        errores.push('Patente Camión inválida (6 o 7 caracteres alfanuméricos)');
    }
    if (norm.patenteAcoplado && !/^[A-Z0-9]{6,7}$/.test(norm.patenteAcoplado)) {
        errores.push('Patente Acoplado inválida (6 o 7 caracteres alfanuméricos)');
    }
    if (!norm.fechaPartida || !/^\d{4}-\d{2}-\d{2}$/.test(norm.fechaPartida)) {
        errores.push('Fecha de Partida inválida');
    }
    if (!/^\d{4}$/.test(norm.horaPartida)) {
        errores.push('Hora de Partida inválida (formato HHmm)');
    } else {
        const hh = parseInt(norm.horaPartida.substring(0, 2), 10);
        const mm = parseInt(norm.horaPartida.substring(2, 4), 10);
        if (hh > 23 || mm > 59) errores.push('Hora de Partida fuera de rango (0000 a 2359)');
    }

    return errores;
}

module.exports = {
    normalizeTransporte,
    validarDatosTransporte
};
