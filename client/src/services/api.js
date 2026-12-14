import axios from 'axios';

const api = axios.create({
    baseURL: import.meta.env.VITE_API_URL || (import.meta.env.PROD ? '/api' : 'http://localhost:5000/api'),
});

let authTokenGetter = null;

/**
 * Registra la función encargada de proveer el JWT de sesión (Microsoft 365 MSAL o token de desarrollo local).
 */
export const setAuthTokenGetter = (getterFn) => {
    authTokenGetter = getterFn;
};

api.interceptors.request.use(async (config) => {
    if (typeof authTokenGetter === 'function') {
        const token = await authTokenGetter();
        if (token) {
            config.headers = config.headers || {};
            config.headers.Authorization = `Bearer ${token}`;
        }
    }
    return config;
});

export const FinnegansService = {
    buscarViajePorRemito: (numero) =>
        api.get('/finnegans/remitos/buscar-viaje', { params: { numero } }),
    getRemitoPdfBlob: (remitoId, docNroInt) =>
        api.get(`/finnegans/remitos/${encodeURIComponent(remitoId)}/pdf`, {
            params: { docNroInt },
            responseType: 'blob'
        }),
    buscarEnvios: (filtro) =>
        api.get('/finnegans/envios', { params: filtro }),
    getHojasRuta: (envioId) =>
        api.get(`/finnegans/envios/${envioId}/hojas-ruta`),
    getDetalleHojaRuta: (hojaRutaId) =>
        api.get(`/finnegans/hojas-ruta/${hojaRutaId}`),
    buscarPorRango: (dias) =>
        api.get('/finnegans/hojas-ruta/rango', { params: { dias } }),
    getRemitos: (hojaRutaId, fecha) =>
        api.get(`/finnegans/hojas-ruta/${hojaRutaId}/remitos`, { params: { fecha } }),
    getDetalleRemitoCOT: (remitoId) =>
        api.get(`/finnegans/remitos/${remitoId}/detalle-cot`),
    getTransportistas: () =>
        api.get('/finnegans/transportistas'),
    getDetalleTransportista: (codigo) =>
        api.get(`/finnegans/transportistas/${encodeURIComponent(codigo)}`),
};

export const COTService = {
    regenerar: (data) =>
        api.post('/cot/regenerar', data),
    preview: (data) =>
        api.post('/cot/preview', data),
    iniciarLote: (data) =>
        api.post('/cot/regenerar-lote', data),
    obtenerEstadoLote: (jobId) =>
        api.get(`/cot/regenerar-lote/${encodeURIComponent(jobId)}`, {
            params: { _t: Date.now() }
        }),
    cancelarLote: (jobId) =>
        api.post(`/cot/regenerar-lote/${encodeURIComponent(jobId)}/cancelar`),
};

export const JobsService = {
    crearJob: (data) =>
        api.post('/jobs', data),
    listarJobs: (limit = 20) =>
        api.get('/jobs', { params: { limit, _t: Date.now() } }),
    obtenerJob: (jobId) =>
        api.get(`/jobs/${encodeURIComponent(jobId)}`, {
            params: { _t: Date.now() }
        }),
    obtenerLogs: (jobId, afterId = 0, limit = 500) =>
        api.get(`/jobs/${encodeURIComponent(jobId)}/logs`, {
            params: { afterId, limit, _t: Date.now() }
        }),
    cancelarJob: (jobId) =>
        api.post(`/jobs/${encodeURIComponent(jobId)}/cancel`),
    reintentarJob: (jobId, body = {}) =>
        api.post(`/jobs/${encodeURIComponent(jobId)}/retry`, body),
};

export const SystemService = {
    getVersion: (v) =>
        api.get(`/system/version${v ? `?v=${v}` : ''}`),
    getMe: () =>
        api.get('/system/me'),
};

export default api;
