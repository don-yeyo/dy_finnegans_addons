import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Card, Input, Switch } from '../../components/FormElements';
import { Button } from '../../components/Button';
import Modal from '../../components/Modal';
import JobLogPanel from '../../components/JobLogPanel';
import { FinnegansService, JobsService } from '../../services/api';
import { formatJobStatusLabel, formatItemStatusLabel } from '../../utils/jobLogReport';
import {
    Search, ArrowLeft, ArrowRight, RefreshCcw, Send,
    Truck, FileText, CheckCircle, AlertCircle, Package, MapPin,
    Calendar, User, Mail, CheckSquare, Square, ExternalLink,
    ChevronDown, ChevronUp, XCircle, List, Clock, AlertTriangle
} from 'lucide-react';

const STEPS = [
    { label: 'Buscar Remito', icon: Search },
    { label: 'Vehículo', icon: Truck },
    { label: 'Regenerar', icon: RefreshCcw }
];

const DEFAULT_DAYS = Math.min(5, Math.max(1, parseInt(import.meta.env.VITE_DEFAULT_COT_DAYS || '5', 10) || 5));

const DEFAULT_DEPARTURE_OFFSET_HOURS = (() => {
    const parsed = Number(import.meta.env.VITE_DEFAULT_DEPARTURE_OFFSET_HOURS);
    return Number.isFinite(parsed) ? parsed : 3;
})();

const JOB_POLL_INTERVAL_MS = Math.max(
    1000,
    parseInt(import.meta.env.VITE_JOB_POLL_INTERVAL_MS, 10) || 2500
);

const DEFAULT_HUMAN_SIMULATION = String(import.meta.env.VITE_DEFAULT_HUMAN_SIMULATION || 'false').trim().toLowerCase() === 'true';

const getDefaultDepartureDateTime = (offsetHours = DEFAULT_DEPARTURE_OFFSET_HOURS, nowMs = Date.now()) => {
    const target = new Date(nowMs + offsetHours * 60 * 60 * 1000);
    const yyyy = String(target.getFullYear());
    const mm = String(target.getMonth() + 1).padStart(2, '0');
    const dd = String(target.getDate()).padStart(2, '0');
    const hh = String(target.getHours()).padStart(2, '0');
    const min = String(target.getMinutes()).padStart(2, '0');
    return {
        fechaPartida: `${yyyy}-${mm}-${dd}`,
        horaPartida: `${hh}${min}`
    };
};

const STORAGE_KEY_PATENTES_CAMION = 'dy_cot_patentes_camion';
const STORAGE_KEY_PATENTES_ACOPLADO = 'dy_cot_patentes_acoplado';
const STORAGE_KEY_ACTIVE_JOB = 'dy_cot_active_job_id';
const MAX_PATENTES_HISTORY = 20;

const ACTIVE_JOB_STATUSES = new Set(['pending', 'running', 'cancelling']);
const TERMINAL_JOB_STATUSES = new Set(['completed', 'completed_with_errors', 'failed', 'cancelled', 'error']);

const loadPatentesHistory = (storageKey) => {
    try {
        const raw = window.localStorage.getItem(storageKey);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed
            .map(p => String(p || '').toUpperCase().replace(/[^A-Z0-9]/g, ''))
            .filter(p => p.length >= 6 && p.length <= 7)
            .slice(0, MAX_PATENTES_HISTORY);
    } catch (_) {
        return [];
    }
};

const savePatenteHistory = (storageKey, patente, prevList = []) => {
    const normalized = String(patente || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (normalized.length < 6 || normalized.length > 7) return prevList;
    const next = [normalized, ...prevList.filter(p => p !== normalized)].slice(0, MAX_PATENTES_HISTORY);
    try {
        window.localStorage.setItem(storageKey, JSON.stringify(next));
    } catch (_) {
        // Ignorar si localStorage no está disponible
    }
    return next;
};

const RegeneracionCOT = () => {
    const [currentStep, setCurrentStep] = useState(0);
    const [error, setError] = useState('');

    // Paso 1: Modo de búsqueda ('remito' por defecto | 'viajes' acordeón alternativo)
    const [searchMode, setSearchMode] = useState('remito');
    const [nroRemitoInput, setNroRemitoInput] = useState('');
    const [searchingViaje, setSearchingViaje] = useState(false);
    const [viajeData, setViajeData] = useState(null); // { hojaRuta, remitoBuscado, remitos }
    const [selectedRemitoIds, setSelectedRemitoIds] = useState([]);
    const [remitoFilter, setRemitoFilter] = useState('');
    const [loadingPdfId, setLoadingPdfId] = useState(null);

    // Paso 1 (Modo alternativo: Acordeón de Viajes hasta 5 días)
    const [rangoDias, setRangoDias] = useState(DEFAULT_DAYS);
    const [hojasRuta, setHojasRuta] = useState([]);
    const [loadingHojas, setLoadingHojas] = useState(false);
    const [hrSearchTerm, setHrSearchTerm] = useState('');
    const [expandedHojaId, setExpandedHojaId] = useState(null);
    const [remitosPorHoja, setRemitosPorHoja] = useState({});
    const [loadingRemitosHrId, setLoadingRemitosHrId] = useState(null);

    // Paso 2: Datos de Vehículo y Transportista
    const [cotForm, setCotForm] = useState(() => ({
        cuitTransportista: '',
        razonSocialTransportista: '',
        patente: '',
        patenteAcoplado: '',
        ...getDefaultDepartureDateTime()
    }));
    const [humanSimulation, setHumanSimulation] = useState(DEFAULT_HUMAN_SIMULATION);
    const [patentesCamionHistory, setPatentesCamionHistory] = useState(() => loadPatentesHistory(STORAGE_KEY_PATENTES_CAMION));
    const [patentesAcopladoHistory, setPatentesAcopladoHistory] = useState(() => loadPatentesHistory(STORAGE_KEY_PATENTES_ACOPLADO));

    // Buscador de Transportistas
    const [transportistas, setTransportistas] = useState([]);
    const [loadingTransportistas, setLoadingTransportistas] = useState(false);
    const [loadingTransportistaCuit, setLoadingTransportistaCuit] = useState(false);
    const [transportistaSearch, setTransportistaSearch] = useState('');
    const [showTransportistas, setShowTransportistas] = useState(false);
    const transportistaRef = useRef(null);
    const transportistaReqRef = useRef(0);
    const nroRemitoInputRef = useRef(null);

    // Paso 3: Proceso en segundo plano, barra de progreso, resultados individuales, logs y cancelación
    const [startingJob, setStartingJob] = useState(false);
    const [cancellingJob, setCancellingJob] = useState(false);
    const [retryingJob, setRetryingJob] = useState(false);
    const [jobState, setJobState] = useState(null);
    const [jobLogs, setJobLogs] = useState([]);
    const pollingRef = useRef(null);
    const lastLogIdRef = useRef(0);
    const activeJobIdRef = useRef(null);

    // Modales auxiliares
    const [showConfirmModal, setShowConfirmModal] = useState(false);
    const [alertModal, setAlertModal] = useState({ show: false, title: '', message: '', type: 'warning' });

    // Cerrar dropdown de transportistas al hacer clic afuera
    useEffect(() => {
        const handleClickOutside = (event) => {
            if (transportistaRef.current && !transportistaRef.current.contains(event.target)) {
                setShowTransportistas(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    // Limpiar polling al desmontar componente
    useEffect(() => {
        return () => {
            if (pollingRef.current) {
                clearInterval(pollingRef.current);
                pollingRef.current = null;
            }
        };
    }, []);

    // Recuperar estado y logs del último job activo tras recargar el navegador
    useEffect(() => {
        let savedJobId = null;
        try {
            savedJobId = window.localStorage.getItem(STORAGE_KEY_ACTIVE_JOB);
        } catch (_) {
            savedJobId = null;
        }
        if (!savedJobId) return;

        let cancelledMount = false;
        (async () => {
            try {
                lastLogIdRef.current = 0;
                const [statusRes, logsRes] = await Promise.all([
                    JobsService.obtenerJob(savedJobId),
                    JobsService.obtenerLogs(savedJobId, 0, 500)
                ]);
                if (cancelledMount) return;

                const state = statusRes.data;
                const logs = Array.isArray(logsRes.data?.logs) ? logsRes.data.logs : [];
                lastLogIdRef.current = logsRes.data?.lastId || (logs.length > 0 ? logs[logs.length - 1].id : 0);

                activeJobIdRef.current = savedJobId;
                setJobState(state);
                setJobLogs(logs);
                setCancellingJob(state.status === 'cancelling');
                setCurrentStep(2);

                if (ACTIVE_JOB_STATUSES.has(state.status)) {
                    startJobPolling(savedJobId);
                }
            } catch (err) {
                if (cancelledMount) return;
                const st = err.response?.status;
                if (st === 404 || st === 403) {
                    try {
                        window.localStorage.removeItem(STORAGE_KEY_ACTIVE_JOB);
                    } catch (_) { }
                }
            }
        })();

        return () => {
            cancelledMount = true;
        };
    }, []);

    // Volver al inicio superior al cambiar de paso en el asistente (especialmente al pasar al Paso 2)
    useEffect(() => {
        window.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
        const mainContent = document.querySelector('main.content');
        if (mainContent && typeof mainContent.scrollTo === 'function') {
            mainContent.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
        }
    }, [currentStep]);

    // Hacer foco en el ingreso de número de remito al iniciar el Paso 1
    useEffect(() => {
        if (currentStep === 0 && searchMode === 'remito' && !viajeData) {
            const timer = setTimeout(() => {
                nroRemitoInputRef.current?.focus({ preventScroll: true });
            }, 60);
            return () => clearTimeout(timer);
        }
    }, [currentStep, searchMode, viajeData]);

    // Cargar viajes cuando el usuario activa la vista alternativa de acordeón o cambia el rango
    useEffect(() => {
        if (searchMode === 'viajes') {
            cargarHojasRuta(rangoDias);
        }
    }, [searchMode, rangoDias]);

    const cargarHojasRuta = async (dias) => {
        setLoadingHojas(true);
        setError('');
        try {
            const res = await FinnegansService.buscarPorRango(dias);
            const data = Array.isArray(res.data) ? [...res.data] : [];
            data.sort((a, b) => {
                const dateA = a.FECHA ? a.FECHA.split('-').reverse().join('-') : '';
                const dateB = b.FECHA ? b.FECHA.split('-').reverse().join('-') : '';
                return dateB.localeCompare(dateA);
            });
            setHojasRuta(data);
        } catch (err) {
            console.error('Error cargando viajes recientes:', err);
            setError(err.response?.data?.error || 'Error cargando Hojas de Ruta vigentes de Finnegans.');
        } finally {
            setLoadingHojas(false);
        }
    };

    const hojasFiltradas = useMemo(() => {
        const term = hrSearchTerm.trim().toLowerCase();
        if (!term) return hojasRuta;
        return hojasRuta.filter(h =>
            String(h.DOCNROINTERNO || '').toLowerCase().includes(term) ||
            String(h.TRANSPORTISTA || '').toLowerCase().includes(term) ||
            String(h.CHOFER || '').toLowerCase().includes(term) ||
            String(h.VIAJE || '').toLowerCase().includes(term) ||
            String(h.PATENTE || '').toLowerCase().includes(term)
        );
    }, [hojasRuta, hrSearchTerm]);

    // Remitos activos según modo de búsqueda en Paso 1
    const remitosActivos = useMemo(() => {
        if (searchMode === 'remito') {
            return viajeData?.remitos || [];
        }
        if (expandedHojaId && remitosPorHoja[expandedHojaId]) {
            return remitosPorHoja[expandedHojaId];
        }
        return [];
    }, [searchMode, viajeData, expandedHojaId, remitosPorHoja]);

    const filterRemitos = (list) => {
        const term = remitoFilter.trim().toLowerCase();
        if (!term) return list;
        return list.filter(r =>
            String(r.comprobante || '').toLowerCase().includes(term) ||
            String(r.docNroInt || '').toLowerCase().includes(term) ||
            String(r.cliente || '').toLowerCase().includes(term) ||
            String(r.condicionPago || '').toLowerCase().includes(term) ||
            String(r.cae || '').toLowerCase().includes(term) ||
            String(r.fecha || '').toLowerCase().includes(term) ||
            String(r.importeTotal ?? '').toLowerCase().includes(term)
        );
    };

    const remitosFiltrados = useMemo(() => filterRemitos(remitosActivos), [remitosActivos, remitoFilter]);

    const selectedRemitos = useMemo(() => {
        const idSet = new Set(selectedRemitoIds.map(String));
        return remitosActivos.filter(r => idSet.has(String(r.id)));
    }, [remitosActivos, selectedRemitoIds]);

    const allFilteredSelected = useMemo(() => {
        if (remitosFiltrados.length === 0) return false;
        const idSet = new Set(selectedRemitoIds.map(String));
        return remitosFiltrados.every(r => idSet.has(String(r.id)));
    }, [remitosFiltrados, selectedRemitoIds]);

    // --- Handlers Paso 1 ---

    const handleSwitchMode = (mode) => {
        if (mode === searchMode) return;
        setSearchMode(mode);
        setError('');
        setSelectedRemitoIds([]);
        setRemitoFilter('');
    };

    const handleBuscarViaje = async (e) => {
        if (e) e.preventDefault();
        const numero = nroRemitoInput.trim();
        if (!numero) {
            setAlertModal({
                show: true,
                title: 'Número de Remito requerido',
                message: 'Por favor, ingrese el número de uno de los remitos para localizar su viaje.',
                type: 'warning'
            });
            return;
        }

        setSearchingViaje(true);
        setError('');
        setViajeData(null);
        setSelectedRemitoIds([]);
        setRemitoFilter('');

        try {
            const res = await FinnegansService.buscarViajePorRemito(numero);
            const data = res.data;
            const remitos = Array.isArray(data?.remitos) ? data.remitos : [];

            setViajeData(data);

            const buscado = remitos.find(r => r.isSearchedRemito);
            if (buscado) {
                setSelectedRemitoIds([buscado.id]);
            } else if (remitos.length === 1) {
                setSelectedRemitoIds([remitos[0].id]);
            }
        } catch (err) {
            const msg = err.response?.data?.error || 'No se pudo localizar el viaje para el remito ingresado.';
            setError(msg);
        } finally {
            setSearchingViaje(false);
        }
    };

    const handleToggleHojaAccordion = async (hoja) => {
        const hrId = hoja.TRANSACCIONID || hoja.DOCNROINTERNO;
        if (expandedHojaId === hrId) {
            setExpandedHojaId(null);
            setSelectedRemitoIds([]);
            return;
        }

        setExpandedHojaId(hrId);
        setSelectedRemitoIds([]);
        setRemitoFilter('');
        setViajeData({ hojaRuta: hoja, remitos: remitosPorHoja[hrId] || [] });

        if (!remitosPorHoja[hrId]) {
            setLoadingRemitosHrId(hrId);
            try {
                const res = await FinnegansService.getRemitos(hrId, hoja.FECHA);
                const list = Array.isArray(res.data) ? res.data : [];
                setRemitosPorHoja(prev => ({ ...prev, [hrId]: list }));
                setViajeData({ hojaRuta: hoja, remitos: list });
            } catch (err) {
                console.error('Error cargando remitos de HR:', err);
                setAlertModal({
                    show: true,
                    title: 'Error cargando remitos',
                    message: err.response?.data?.error || 'No se pudieron obtener los remitos vinculados a esta Hoja de Ruta.',
                    type: 'error'
                });
            } finally {
                setLoadingRemitosHrId(null);
            }
        }
    };

    const toggleSelectRemito = (remitoId) => {
        const key = String(remitoId);
        setSelectedRemitoIds(prev => {
            const exists = prev.some(id => String(id) === key);
            if (exists) {
                return prev.filter(id => String(id) !== key);
            }
            return [...prev, remitoId];
        });
    };

    const handleToggleAllFiltered = () => {
        if (remitosFiltrados.length === 0) return;
        const filteredKeys = remitosFiltrados.map(r => String(r.id));

        if (allFilteredSelected) {
            setSelectedRemitoIds(prev => prev.filter(id => !filteredKeys.includes(String(id))));
        } else {
            setSelectedRemitoIds(prev => {
                const map = new Map(prev.map(id => [String(id), id]));
                remitosFiltrados.forEach(r => map.set(String(r.id), r.id));
                return Array.from(map.values());
            });
        }
    };

    const handleAbrirPDF = async (remito) => {
        setLoadingPdfId(remito.id);
        try {
            const response = await FinnegansService.getRemitoPdfBlob(remito.id, remito.docNroInt);
            const blob = new Blob([response.data], { type: 'application/pdf' });
            const blobUrl = URL.createObjectURL(blob);

            const newWin = window.open(blobUrl, '_blank', 'noopener,noreferrer');
            if (!newWin) {
                const link = document.createElement('a');
                link.href = blobUrl;
                link.download = `Remito_${String(remito.comprobante || remito.id).replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
                document.body.appendChild(link);
                link.click();
                document.body.removeChild(link);
            }
            setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
        } catch (err) {
            console.error('Error abriendo PDF de remito:', err);
            setAlertModal({
                show: true,
                title: 'Error al abrir PDF',
                message: err.response?.data?.error || 'No se pudo obtener el PDF del remito seleccionado.',
                type: 'error'
            });
        } finally {
            setLoadingPdfId(null);
        }
    };

    const irAPasoVehiculo = async (hojaOverride = null) => {
        if (selectedRemitos.length === 0) {
            setAlertModal({
                show: true,
                title: 'Selección requerida',
                message: 'Debe marcar al menos un remito para continuar al siguiente paso.',
                type: 'warning'
            });
            return;
        }

        if (hojaOverride) {
            setViajeData({ hojaRuta: hojaOverride, remitos: remitosActivos });
        }

        setError('');
        setCurrentStep(1);

        if (transportistas.length === 0) {
            setLoadingTransportistas(true);
            try {
                const resT = await FinnegansService.getTransportistas();
                setTransportistas(Array.isArray(resT.data) ? resT.data : []);
            } catch (err) {
                console.error('Error cargando transportistas:', err);
            } finally {
                setLoadingTransportistas(false);
            }
        }
    };

    // --- Handlers Paso 2 ---

    const handleSeleccionarTransportista = async (t) => {
        const reqId = ++transportistaReqRef.current;
        const cuitPre = String(t?.cuit || '').replace(/\D/g, '');
        const hasValidCuit = cuitPre.length === 11;

        setTransportistaSearch(t.nombre);
        setShowTransportistas(false);
        setCotForm(prev => ({
            ...prev,
            razonSocialTransportista: t.razonSocial || t.nombre || '',
            cuitTransportista: hasValidCuit ? cuitPre : ''
        }));

        if (!t?.codigo || t.codigo === 'PROPIO' || hasValidCuit) {
            setLoadingTransportistaCuit(false);
            return;
        }

        setLoadingTransportistaCuit(true);
        try {
            const res = await FinnegansService.getDetalleTransportista(t.codigo);
            if (reqId !== transportistaReqRef.current) return;

            const detalle = res.data || {};
            const cuitResuelto = String(detalle.cuit || '').replace(/\D/g, '').substring(0, 11);
            const razonResuelta = String(detalle.razonSocial || t.razonSocial || t.nombre || '').trim();

            setCotForm(prev => ({
                ...prev,
                cuitTransportista: cuitResuelto,
                razonSocialTransportista: razonResuelta || prev.razonSocialTransportista
            }));

            if (cuitResuelto) {
                setTransportistas(prevList =>
                    prevList.map(item =>
                        item.codigo === t.codigo
                            ? { ...item, cuit: cuitResuelto, razonSocial: razonResuelta || item.razonSocial }
                            : item
                    )
                );
            }
        } catch (err) {
            if (reqId === transportistaReqRef.current) {
                console.error(`Error obteniendo CUIT de transportista ${t.codigo}:`, err);
            }
        } finally {
            if (reqId === transportistaReqRef.current) {
                setLoadingTransportistaCuit(false);
            }
        }
    };

    const validarFormularioTransporte = () => {
        const cuit = String(cotForm.cuitTransportista || '').replace(/\D/g, '');
        const razonSocial = String(cotForm.razonSocialTransportista || '').trim();
        const patente = String(cotForm.patente || '').toUpperCase().trim();
        const patenteAcoplado = String(cotForm.patenteAcoplado || '').toUpperCase().trim();
        const fechaPartida = String(cotForm.fechaPartida || '').trim();
        const horaPartida = String(cotForm.horaPartida || '').trim();

        if (!razonSocial || !cuit || !patente || !fechaPartida || !horaPartida) {
            return 'Complete todos los campos obligatorios: Transportista, CUIT, Patente Camión, Fecha y Hora de Partida.';
        }
        if (cuit.length !== 11) {
            return 'El CUIT del transportista debe contener exactamente 11 dígitos numéricos.';
        }
        if (!/^[A-Z0-9]{6,7}$/.test(patente)) {
            return 'La Patente Camión debe tener 6 o 7 caracteres alfanuméricos sin espacios ni guiones (ej: ABC123 o AA123BB).';
        }
        if (patenteAcoplado && !/^[A-Z0-9]{6,7}$/.test(patenteAcoplado)) {
            return 'La Patente Acoplado debe tener 6 o 7 caracteres alfanuméricos sin espacios ni guiones.';
        }
        if (!/^\d{4}$/.test(horaPartida)) {
            return 'La Hora de Partida debe tener 4 dígitos en formato HHmm (ej: 0830).';
        }
        const hh = parseInt(horaPartida.substring(0, 2), 10);
        const mm = parseInt(horaPartida.substring(2, 4), 10);
        if (hh > 23 || mm > 59) {
            return 'La Hora de Partida ingresada no es válida (debe estar entre 0000 y 2359).';
        }

        return null;
    };

    const handlePreConfirm = () => {
        const errMsg = validarFormularioTransporte();
        if (errMsg) {
            setAlertModal({
                show: true,
                title: 'Validación de Datos Obligatorios',
                message: errMsg,
                type: 'warning'
            });
            return;
        }
        setError('');
        setShowConfirmModal(true);
    };

    // --- Handlers Paso 3: Lote Persistente AWS/Worker + Polling + Logs + Cancelación + Reintento ---

    const fetchJobSnapshotAndLogs = async (jobId) => {
        const [statusRes, logsRes] = await Promise.all([
            JobsService.obtenerJob(jobId),
            JobsService.obtenerLogs(jobId, lastLogIdRef.current, 500)
        ]);

        if (activeJobIdRef.current && activeJobIdRef.current !== jobId) {
            return statusRes.data;
        }

        const state = statusRes.data;
        const incomingLogs = Array.isArray(logsRes.data?.logs) ? logsRes.data.logs : [];
        if (incomingLogs.length > 0) {
            lastLogIdRef.current = logsRes.data?.lastId || incomingLogs[incomingLogs.length - 1].id;
            setJobLogs(prev => {
                if (prev.length === 0) return incomingLogs;
                const seen = new Set(prev.map(l => l.id));
                const next = incomingLogs.filter(l => !seen.has(l.id));
                return next.length > 0 ? [...prev, ...next] : prev;
            });
        }

        setJobState(state);
        setCancellingJob(state.status === 'cancelling');

        if (TERMINAL_JOB_STATUSES.has(state.status)) {
            if (pollingRef.current) {
                clearInterval(pollingRef.current);
                pollingRef.current = null;
            }
            setCancellingJob(false);
            // Lectura final de logs por si el worker escribió eventos de cierre tras el último poll
            try {
                const tailRes = await JobsService.obtenerLogs(jobId, lastLogIdRef.current, 500);
                const tailLogs = Array.isArray(tailRes.data?.logs) ? tailRes.data.logs : [];
                if (tailLogs.length > 0) {
                    lastLogIdRef.current = tailRes.data?.lastId || tailLogs[tailLogs.length - 1].id;
                    setJobLogs(prev => {
                        const seen = new Set(prev.map(l => l.id));
                        const next = tailLogs.filter(l => !seen.has(l.id));
                        return next.length > 0 ? [...prev, ...next] : prev;
                    });
                }
            } catch (_) { }
        }

        return state;
    };

    const startJobPolling = (jobId) => {
        if (pollingRef.current) {
            clearInterval(pollingRef.current);
            pollingRef.current = null;
        }

        const pollEstado = async () => {
            try {
                await fetchJobSnapshotAndLogs(jobId);
            } catch (pollErr) {
                console.error('Error consultando progreso del lote:', pollErr);
            }
        };

        pollingRef.current = setInterval(pollEstado, JOB_POLL_INTERVAL_MS);
    };

    const activateTrackedJob = async (initialState) => {
        const { jobId } = initialState;
        activeJobIdRef.current = jobId;
        lastLogIdRef.current = 0;
        setJobLogs([]);
        setJobState(initialState);
        setCancellingJob(initialState.status === 'cancelling');
        setCurrentStep(2);

        try {
            window.localStorage.setItem(STORAGE_KEY_ACTIVE_JOB, jobId);
        } catch (_) { }

        await fetchJobSnapshotAndLogs(jobId).catch(() => { });
        if (!TERMINAL_JOB_STATUSES.has(initialState.status)) {
            startJobPolling(jobId);
        }
    };

    const iniciarProcesoRegeneracion = async () => {
        setShowConfirmModal(false);
        setStartingJob(true);
        setCancellingJob(false);
        setError('');

        try {
            const patenteCamionNorm = String(cotForm.patente || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
            const patenteAcopladoNorm = String(cotForm.patenteAcoplado || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
            setPatentesCamionHistory(prev => savePatenteHistory(STORAGE_KEY_PATENTES_CAMION, patenteCamionNorm, prev));
            if (patenteAcopladoNorm) {
                setPatentesAcopladoHistory(prev => savePatenteHistory(STORAGE_KEY_PATENTES_ACOPLADO, patenteAcopladoNorm, prev));
            }

            const payload = {
                hojaRuta: viajeData?.hojaRuta || {},
                transporte: {
                    ...cotForm,
                    cuitTransportista: String(cotForm.cuitTransportista || '').replace(/\D/g, ''),
                    patente: patenteCamionNorm,
                    patenteAcoplado: patenteAcopladoNorm
                },
                remitos: selectedRemitos,
                humanSimulation
            };

            const startRes = await JobsService.crearJob(payload);
            await activateTrackedJob(startRes.data);
        } catch (err) {
            const msg = err.response?.data?.error || 'No se pudo iniciar la regeneración masiva.';
            setError(msg);
        } finally {
            setStartingJob(false);
        }
    };

    const handleCancelarProceso = async () => {
        if (!jobState?.jobId || cancellingJob || TERMINAL_JOB_STATUSES.has(jobState.status)) return;
        setCancellingJob(true);
        try {
            await JobsService.cancelarJob(jobState.jobId);
            await fetchJobSnapshotAndLogs(jobState.jobId);
        } catch (err) {
            console.error('Error solicitando cancelación:', err);
            setAlertModal({
                show: true,
                title: 'Error al cancelar',
                message: err.response?.data?.error || 'No se pudo enviar la solicitud de cancelación.',
                type: 'error'
            });
            setCancellingJob(false);
        }
    };

    const handleReintentarFallidos = async () => {
        if (!jobState?.jobId || retryingJob) return;
        setRetryingJob(true);
        setError('');
        try {
            const res = await JobsService.reintentarJob(jobState.jobId);
            await activateTrackedJob(res.data);
        } catch (err) {
            setAlertModal({
                show: true,
                title: 'No se pudo reintentar',
                message: err.response?.data?.error || 'No se pudo crear el trabajo de reintento.',
                type: 'error'
            });
        } finally {
            setRetryingJob(false);
        }
    };

    const resetFlow = () => {
        if (pollingRef.current) {
            clearInterval(pollingRef.current);
            pollingRef.current = null;
        }
        activeJobIdRef.current = null;
        lastLogIdRef.current = 0;
        try {
            window.localStorage.removeItem(STORAGE_KEY_ACTIVE_JOB);
        } catch (_) { }
        setCurrentStep(0);
        setJobState(null);
        setJobLogs([]);
        setViajeData(null);
        setSelectedRemitoIds([]);
        setExpandedHojaId(null);
        setRemitoFilter('');
        setNroRemitoInput('');
        setCancellingJob(false);
        setRetryingJob(false);
        setError('');
        setCotForm(prev => ({
            ...prev,
            ...getDefaultDepartureDateTime()
        }));
    };

    const formatMoney = (val) => {
        if (val === null || val === undefined || val === '') return '-';
        const num = Number(val);
        if (isNaN(num)) return String(val);
        return `$ ${num.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    };

    const isJobActive = Boolean(jobState && ACTIVE_JOB_STATUSES.has(jobState.status));
    const isJobCancelling = jobState?.status === 'cancelling';
    const isJobCancelled = jobState?.status === 'cancelled';
    const isJobFailed = jobState?.status === 'failed' || jobState?.status === 'error';

    const jobMetrics = useMemo(() => {
        const results = jobState?.results || [];
        const total = jobState?.totalRemitos ?? results.length ?? 0;
        const exitosos = jobState?.successCount ?? results.filter(r => r.status === 'success' || r.success).length;
        const fallidos = jobState?.errorCount ?? results.filter(r => r.status === 'error').length;
        const canceladosUOmitidos = jobState?.cancelledCount ?? results.filter(r => r.status === 'cancelled' || r.status === 'skipped').length;
        const inciertos = jobState?.uncertainCount ?? results.filter(r => r.status === 'uncertain' || r.requiresVerification).length;
        const procesados = jobState?.processedCount ?? results.filter(r => r.status && r.status !== 'pending' && r.status !== 'processing').length;
        const reintentables = results.filter(r => r.status === 'error' || r.status === 'cancelled' || r.status === 'skipped').length;
        return {
            total,
            procesados,
            exitosos,
            fallidos,
            canceladosUOmitidos,
            inciertos,
            reintentables
        };
    }, [jobState]);

    // Render reutilizable de la grilla de selección de remitos (usada tanto en búsqueda directa como dentro del acordeón)
    const renderRemitosSelectionGrid = (remitosList, onNextClick) => (
        <>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
                <div style={{ position: 'relative', flex: '1 1 260px' }}>
                    <Search size={16} style={{ position: 'absolute', left: '14px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                    <input
                        type="text"
                        placeholder="Filtrar por Nro. Remito, Cliente, Doc. Interno, CAE o Importe..."
                        value={remitoFilter}
                        onChange={(e) => setRemitoFilter(e.target.value)}
                        style={{ paddingLeft: '40px', width: '100%' }}
                    />
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                    <span className="badge badge-info">
                        {selectedRemitos.length} de {remitosList.length} seleccionados
                    </span>
                    <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={handleToggleAllFiltered}
                        style={{ border: '1px solid var(--border)' }}
                    >
                        {allFilteredSelected ? <CheckSquare size={16} /> : <Square size={16} />}
                        {allFilteredSelected ? 'Desmarcar Todos' : 'Marcar Todos'}
                    </Button>
                </div>
            </div>

            <div style={{ overflowX: 'auto' }}>
                <table className="results-table">
                    <thead>
                        <tr>
                            <th style={{ width: '48px', textAlign: 'center' }}>
                                <input
                                    type="checkbox"
                                    className="dy-checkbox"
                                    checked={allFilteredSelected}
                                    onChange={handleToggleAllFiltered}
                                    title={allFilteredSelected ? 'Desmarcar visibles' : 'Marcar visibles'}
                                />
                            </th>
                            <th>Nro. Remito</th>
                            <th>Doc. Interno</th>
                            <th>Cliente</th>
                            <th>Fecha</th>
                            <th style={{ textAlign: 'center' }}>Ítems</th>
                            <th style={{ textAlign: 'right' }}>Importe</th>
                            <th style={{ textAlign: 'right' }}>PDF</th>
                        </tr>
                    </thead>
                    <tbody>
                        {remitosFiltrados.length === 0 ? (
                            <tr>
                                <td colSpan={8} style={{ textAlign: 'center', padding: '24px', color: 'var(--text-muted)' }}>
                                    No hay remitos que coincidan con el filtro ingresado.
                                </td>
                            </tr>
                        ) : (
                            remitosFiltrados.map((remito) => {
                                const isChecked = selectedRemitoIds.some(id => String(id) === String(remito.id));
                                return (
                                    <tr
                                        key={remito.id}
                                        className={isChecked ? 'selected' : ''}
                                        onClick={() => toggleSelectRemito(remito.id)}
                                    >
                                        <td style={{ textAlign: 'center' }} onClick={(e) => e.stopPropagation()}>
                                            <input
                                                type="checkbox"
                                                className="dy-checkbox"
                                                checked={isChecked}
                                                onChange={() => toggleSelectRemito(remito.id)}
                                            />
                                        </td>
                                        <td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>
                                            {remito.comprobante || '-'}
                                            {remito.isSearchedRemito && (
                                                <span className="badge badge-warning" style={{ marginLeft: '8px', fontSize: '0.65rem' }}>
                                                    Buscado
                                                </span>
                                            )}
                                        </td>
                                        <td style={{ fontSize: '0.85rem', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                                            {remito.docNroInt || '-'}
                                        </td>
                                        <td>{remito.cliente}</td>
                                        <td style={{ whiteSpace: 'nowrap' }}>{remito.fecha || '-'}</td>
                                        <td style={{ textAlign: 'center' }}>{remito.cantidadItems ?? '-'}</td>
                                        <td style={{ textAlign: 'right', fontWeight: 600, whiteSpace: 'nowrap' }}>
                                            {formatMoney(remito.importeTotal)}
                                        </td>
                                        <td style={{ textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                                            <Button
                                                type="button"
                                                size="sm"
                                                variant="ghost"
                                                loading={loadingPdfId === remito.id}
                                                onClick={() => handleAbrirPDF(remito)}
                                                title="Abrir Remito en PDF"
                                                style={{ border: '1px solid var(--border)' }}
                                            >
                                                <ExternalLink size={14} /> PDF
                                            </Button>
                                        </td>
                                    </tr>
                                );
                            })
                        )}
                    </tbody>
                </table>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '24px' }}>
                <Button
                    type="button"
                    size="lg"
                    disabled={selectedRemitos.length === 0}
                    onClick={onNextClick}
                >
                    Siguiente ({selectedRemitos.length}) <ArrowRight size={18} />
                </Button>
            </div>
        </>
    );

    return (
        <div className="card-anim cot-page-container">
            <header className="page-header">
                <h1 style={{ fontSize: '2.2rem', fontWeight: '900' }}>
                    Regeneración de COT<span style={{ color: 'var(--accent-text)' }}>.</span>
                </h1>
                <p className="cot-page-subtitle" style={{ color: 'var(--text-muted)', marginTop: '6px' }}>
                    Busque un remito o explore los viajes vigentes de los últimos 5 días para seleccionar los comprobantes a regenerar.
                </p>
            </header>

            {/* Stepper */}
            <div className="stepper">
                {STEPS.map((step, i) => {
                    const isCompleted = i < currentStep || (i === 2 && jobState && !isJobActive && (jobState.status === 'completed' || jobState.status === 'completed_with_errors'));
                    const isActive = i === currentStep && !isCompleted;
                    return (
                        <React.Fragment key={i}>
                            <div className={`stepper-step ${isActive ? 'active' : ''} ${isCompleted ? 'completed' : ''}`}>
                                <div className="stepper-circle">
                                    {isCompleted ? <CheckCircle size={15} /> : i + 1}
                                </div>
                                <span className="stepper-label">{step.label}</span>
                            </div>
                            {i < STEPS.length - 1 && (
                                <div className={`stepper-connector ${i < currentStep ? 'active' : ''}`} />
                            )}
                        </React.Fragment>
                    );
                })}
            </div>

            {error && (
                <div className="error-banner">
                    <AlertCircle size={20} style={{ flexShrink: 0 }} />
                    <span>{error}</span>
                </div>
            )}

            {/* ================================================================= */}
            {/* PASO 1: BUSCAR POR REMITO (DEFAULT) O LISTADO VIAJES (ACORDEÓN)   */}
            {/* ================================================================= */}
            {currentStep === 0 && (
                <Card>
                    {/* Selector de modo de búsqueda */}
                    <div className="cot-mode-tabs">
                        <Button
                            type="button"
                            size="sm"
                            className="cot-mode-tab"
                            variant={searchMode === 'remito' ? 'primary' : 'ghost'}
                            onClick={() => handleSwitchMode('remito')}
                        >
                            <Search size={15} /> Por Nro. Remito
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            className="cot-mode-tab"
                            variant={searchMode === 'viajes' ? 'primary' : 'ghost'}
                            onClick={() => handleSwitchMode('viajes')}
                        >
                            <List size={15} /> Viajes (5 días)
                        </Button>
                    </div>

                    {/* MODO A (DEFAULT): BÚSQUEDA POR REMITO */}
                    {searchMode === 'remito' && (
                        <>
                            <form onSubmit={handleBuscarViaje} style={{ marginBottom: viajeData || searchingViaje ? '24px' : '4px' }}>
                                <div className="form-section-title">
                                    <Search size={15} /> Buscar Viaje por Número de Remito
                                </div>
                                <div className="remito-search-row">
                                    <div className="remito-search-field">
                                        <label
                                            htmlFor="cotNroRemitoInput"
                                            style={{ fontSize: '0.875rem', color: 'var(--text-muted)', fontWeight: 500, display: 'block', marginBottom: '8px' }}
                                        >
                                            Número de Remito *
                                        </label>
                                        <input
                                            id="cotNroRemitoInput"
                                            ref={nroRemitoInputRef}
                                            type="text"
                                            className="remito-search-input"
                                            placeholder="Ej: 00500066 o R-0005-00500066"
                                            value={nroRemitoInput}
                                            onChange={(e) => setNroRemitoInput(e.target.value)}
                                            disabled={searchingViaje}
                                            autoFocus
                                            enterKeyHint="search"
                                            inputMode="text"
                                        />
                                    </div>
                                    <Button type="submit" size="md" loading={searchingViaje} style={{ minHeight: '46px' }}>
                                        <Search size={18} /> Buscar Viaje
                                    </Button>
                                </div>
                                {!viajeData && !searchingViaje && (
                                    <p className="remito-search-hint">
                                        Admite 00500066, 0005-00500066, R-0005-00500066 o REMVTA - 181414.
                                    </p>
                                )}
                            </form>

                            {searchingViaje && (
                                <div className="loader-inline" style={{ padding: '24px' }}>
                                    Consultando Finnegans para localizar el remito y su Hoja de Ruta...
                                </div>
                            )}

                            {viajeData && !searchingViaje && (
                                <>
                                    <div className="dy-trip-banner">
                                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px', marginBottom: '10px' }}>
                                            <span style={{ fontSize: '1.15rem', fontWeight: 800, color: 'var(--primary)' }}>
                                                {viajeData.hojaRuta?.DOCNROINTERNO}
                                            </span>
                                            <span className="badge badge-info">{viajeData.hojaRuta?.FECHA || '-'}</span>
                                            <span className="badge badge-warning">{viajeData.hojaRuta?.ESTADOHR || 'S/E'}</span>
                                        </div>
                                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px 20px', fontSize: '0.88rem', color: 'var(--text-muted)' }}>
                                            {viajeData.hojaRuta?.VIAJE && (
                                                <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                                                    <MapPin size={14} /> <strong>Viaje:</strong> {viajeData.hojaRuta.VIAJE}
                                                </span>
                                            )}
                                            <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                                                <Truck size={14} /> <strong>Transportista actual:</strong> {viajeData.hojaRuta?.TRANSPORTISTA || '-'}
                                            </span>
                                            {viajeData.hojaRuta?.PATENTE && (
                                                <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                                                    <Package size={14} /> <strong>Patente actual:</strong> {viajeData.hojaRuta.PATENTE}
                                                </span>
                                            )}
                                            {viajeData.hojaRuta?.CHOFER && (
                                                <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                                                    <User size={14} /> <strong>Chofer:</strong> {viajeData.hojaRuta.CHOFER}
                                                </span>
                                            )}
                                        </div>
                                    </div>

                                    {renderRemitosSelectionGrid(remitosActivos, () => irAPasoVehiculo())}
                                </>
                            )}
                        </>
                    )}

                    {/* MODO B (ALTERNATIVO): ACORDEÓN DE VIAJES VIGENTES HASTA 5 DÍAS */}
                    {searchMode === 'viajes' && (
                        <div>
                            <div style={{
                                display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap',
                                marginBottom: '16px', background: 'var(--surface-hover)',
                                padding: '12px 16px', borderRadius: '14px', border: '1px solid var(--border)'
                            }}>
                                <Calendar size={18} style={{ color: 'var(--accent-text)' }} />
                                <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>Viajes vigentes de los últimos:</span>
                                <select
                                    value={rangoDias}
                                    onChange={(e) => {
                                        setExpandedHojaId(null);
                                        setSelectedRemitoIds([]);
                                        setRangoDias(parseInt(e.target.value, 10));
                                    }}
                                    className="dy-select"
                                >
                                    {[1, 2, 3, 5].map(d => (
                                        <option key={d} value={d}>{d} {d === 1 ? 'día' : 'días'}</option>
                                    ))}
                                </select>
                                <div style={{ marginLeft: 'auto' }}>
                                    <Button type="button" variant="ghost" size="sm" onClick={() => cargarHojasRuta(rangoDias)} loading={loadingHojas}>
                                        <RefreshCcw size={14} /> Refrescar
                                    </Button>
                                </div>
                            </div>

                            <div style={{ position: 'relative', marginBottom: '20px' }}>
                                <Search size={18} style={{ position: 'absolute', left: '16px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                                <input
                                    type="text"
                                    placeholder="Filtrar viajes por HR, Transportista, Chofer, Viaje o Patente..."
                                    value={hrSearchTerm}
                                    onChange={(e) => setHrSearchTerm(e.target.value)}
                                    style={{ paddingLeft: '48px', width: '100%' }}
                                />
                            </div>

                            {loadingHojas ? (
                                <div className="loader-inline" style={{ padding: '32px' }}>
                                    Consultando viajes vigentes en Finnegans...
                                </div>
                            ) : hojasFiltradas.length === 0 ? (
                                <div style={{ textAlign: 'center', padding: '42px 16px', color: 'var(--text-muted)' }}>
                                    <Truck size={44} style={{ opacity: 0.25, marginBottom: '12px' }} />
                                    <h3>No se encontraron viajes</h3>
                                    <p style={{ fontSize: '0.92rem' }}>Intente ampliando el rango de días o ajustando el filtro.</p>
                                </div>
                            ) : (
                                <div className="dy-accordion-list">
                                    {hojasFiltradas.map((hoja) => {
                                        const hrId = hoja.TRANSACCIONID || hoja.DOCNROINTERNO;
                                        const isExpanded = expandedHojaId === hrId;
                                        const remitosHr = remitosPorHoja[hrId] || [];

                                        return (
                                            <div key={hrId} className={`dy-accordion ${isExpanded ? 'expanded' : ''}`}>
                                                <div className="dy-accordion-header" onClick={() => handleToggleHojaAccordion(hoja)}>
                                                    <div className="dy-accordion-info" style={{ flex: 1 }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                                                            <span className="dy-accordion-title">{hoja.DOCNROINTERNO}</span>
                                                            <span className="badge badge-info">{hoja.FECHA}</span>
                                                            <span className={`badge ${hoja.ESTADOHR === 'Pendiente' ? 'badge-warning' : 'badge-info'}`}>
                                                                {hoja.ESTADOHR || 'S/E'}
                                                            </span>
                                                        </div>
                                                        <div className="dy-accordion-subtitle" style={{ flexWrap: 'wrap', gap: '8px 16px' }}>
                                                            <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                                                                <Truck size={14} /> {hoja.TRANSPORTISTA || '-'}
                                                            </span>
                                                            <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                                                                <Package size={14} /> {hoja.PATENTE || 'S/P'}
                                                            </span>
                                                            {hoja.CHOFER && (
                                                                <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                                                                    <User size={14} /> {hoja.CHOFER}
                                                                </span>
                                                            )}
                                                            {hoja.VIAJE && (
                                                                <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                                                                    <MapPin size={14} /> {hoja.VIAJE}
                                                                </span>
                                                            )}
                                                        </div>
                                                    </div>
                                                    <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                                        {isExpanded ? <ChevronUp size={20} /> : <ChevronDown size={20} />}
                                                    </div>
                                                </div>

                                                {isExpanded && (
                                                    <div className="dy-accordion-body" style={{ paddingTop: '18px' }}>
                                                        {loadingRemitosHrId === hrId ? (
                                                            <div className="loader-inline">Cargando remitos del viaje...</div>
                                                        ) : remitosHr.length === 0 ? (
                                                            <div className="loader-inline">Este viaje no posee remitos asociados.</div>
                                                        ) : (
                                                            renderRemitosSelectionGrid(remitosHr, () => irAPasoVehiculo(hoja))
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    )}
                </Card>
            )}

            {/* ================================================================= */}
            {/* PASO 2: VEHÍCULO Y TRANSPORTISTA + GRILLA DE SELECCIONADOS        */}
            {/* ================================================================= */}
            {currentStep === 1 && (
                <Card>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '24px' }}>
                        <div>
                            <span className="badge badge-info">{viajeData?.hojaRuta?.DOCNROINTERNO}</span>
                            {viajeData?.hojaRuta?.VIAJE && (
                                <span style={{ marginLeft: '10px', fontSize: '0.9rem', color: 'var(--text-muted)' }}>
                                    {viajeData.hojaRuta.VIAJE}
                                </span>
                            )}
                        </div>
                        <Button variant="ghost" onClick={() => setCurrentStep(0)} disabled={startingJob}>
                            <ArrowLeft size={18} /> Volver a Selección
                        </Button>
                    </div>

                    <div className="form-section">
                        <div className="form-section-title">
                            <Truck size={16} /> Datos de Vehículo y Transportista
                        </div>

                        {/* Fila 1: Transportista y CUIT */}
                        <div className="form-grid" style={{ marginBottom: '16px' }}>
                            <div style={{ position: 'relative' }} ref={transportistaRef}>
                                <label style={{ fontSize: '0.875rem', color: 'var(--text-muted)', fontWeight: 500, display: 'block', marginBottom: '8px' }}>
                                    Transportista *
                                </label>
                                <input
                                    type="text"
                                    placeholder="Buscar transportista..."
                                    value={transportistaSearch}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        setTransportistaSearch(val);
                                        setShowTransportistas(true);
                                        setCotForm(prev => ({ ...prev, razonSocialTransportista: val }));
                                    }}
                                    onFocus={() => setShowTransportistas(true)}
                                    disabled={loadingTransportistas}
                                    style={{ width: '100%' }}
                                />
                                {loadingTransportistas && (
                                    <span style={{ fontSize: '0.75rem', color: 'var(--accent-text)' }}>Cargando transportistas...</span>
                                )}

                                {showTransportistas && transportistas.length > 0 && (
                                    <div style={{
                                        position: 'absolute',
                                        top: '100%',
                                        left: 0,
                                        right: 0,
                                        maxHeight: '220px',
                                        overflowY: 'auto',
                                        background: 'var(--surface)',
                                        border: '1px solid var(--border)',
                                        borderRadius: '14px',
                                        zIndex: 30,
                                        boxShadow: 'var(--shadow-lg)'
                                    }}>
                                        {transportistas
                                            .filter(t => {
                                                const term = transportistaSearch.toLowerCase();
                                                return (
                                                    t.nombre.toLowerCase().includes(term) ||
                                                    (t.cuit && t.cuit.includes(transportistaSearch)) ||
                                                    (t.codigo && String(t.codigo).toLowerCase().includes(term))
                                                );
                                            })
                                            .slice(0, 40)
                                            .map(t => (
                                                <div
                                                    key={t.codigo}
                                                    style={{
                                                        padding: '10px 14px',
                                                        cursor: 'pointer',
                                                        borderBottom: '1px solid var(--border)',
                                                        fontSize: '0.9rem'
                                                    }}
                                                    onClick={() => handleSeleccionarTransportista(t)}
                                                    onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--surface-hover)'; }}
                                                    onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                                                >
                                                    <strong>{t.nombre}</strong>{' '}
                                                    {t.cuit
                                                        ? <span style={{ color: 'var(--text-muted)' }}>({t.cuit})</span>
                                                        : (t.codigo ? <span style={{ color: 'var(--text-muted)' }}>(Cód. {t.codigo})</span> : null)}
                                                </div>
                                            ))}
                                    </div>
                                )}
                            </div>

                            <div>
                                <label style={{ fontSize: '0.875rem', color: 'var(--text-muted)', fontWeight: 500, display: 'block', marginBottom: '8px' }}>
                                    CUIT Transportista (11 dígitos) *
                                </label>
                                <input
                                    type="text"
                                    placeholder="Ej: 30643380265"
                                    maxLength={11}
                                    value={cotForm.cuitTransportista}
                                    onChange={(e) => {
                                        const cuit = e.target.value.replace(/\D/g, '').substring(0, 11);
                                        const match = transportistas.find(item => item.cuit && item.cuit.replace(/\D/g, '') === cuit);
                                        setCotForm(prev => ({
                                            ...prev,
                                            cuitTransportista: cuit,
                                            razonSocialTransportista: match ? match.razonSocial : prev.razonSocialTransportista
                                        }));
                                        if (match) setTransportistaSearch(match.nombre);
                                    }}
                                    style={{ width: '100%' }}
                                />
                                {loadingTransportistaCuit && (
                                    <span style={{ fontSize: '0.75rem', color: 'var(--accent-text)' }}>
                                        Consultando CUIT en Finnegans...
                                    </span>
                                )}
                            </div>
                        </div>

                        {/* Fila 2: Patentes */}
                        <div className="form-grid">
                            <Input
                                id="cotPatenteCamion"
                                name="patenteCamion"
                                label="Patente Camión *"
                                placeholder="Ej: ABC123 o AA123BB"
                                maxLength={7}
                                autoComplete="on"
                                list="cot-patentes-camion-list"
                                value={cotForm.patente}
                                onChange={(e) => setCotForm(prev => ({ ...prev, patente: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') }))}
                            />
                            <Input
                                id="cotPatenteAcoplado"
                                name="patenteAcoplado"
                                label="Patente Acoplado (Opcional)"
                                placeholder="Ej: GHI789"
                                maxLength={7}
                                autoComplete="on"
                                list="cot-patentes-acoplado-list"
                                value={cotForm.patenteAcoplado}
                                onChange={(e) => setCotForm(prev => ({ ...prev, patenteAcoplado: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') }))}
                            />
                            <datalist id="cot-patentes-camion-list">
                                {patentesCamionHistory.map(p => (
                                    <option key={p} value={p} />
                                ))}
                            </datalist>
                            <datalist id="cot-patentes-acoplado-list">
                                {patentesAcopladoHistory.map(p => (
                                    <option key={p} value={p} />
                                ))}
                            </datalist>
                        </div>

                        {/* Fila 3: Fecha y Hora de Partida + Flag Simulación Humana */}
                        <div className="form-grid">
                            <Input
                                type="date"
                                label="Fecha de Partida *"
                                value={cotForm.fechaPartida}
                                onChange={(e) => setCotForm(prev => ({ ...prev, fechaPartida: e.target.value }))}
                            />
                            <Input
                                type="text"
                                label="Hora de Partida (HHmm) *"
                                placeholder="Ej: 0830"
                                maxLength={4}
                                value={cotForm.horaPartida}
                                onChange={(e) => {
                                    const val = e.target.value.replace(/\D/g, '').substring(0, 4);
                                    setCotForm(prev => ({ ...prev, horaPartida: val }));
                                }}
                            />
                        </div>

                        <Switch
                            label="Comportamiento del Bot en Navegador"
                            checked={humanSimulation}
                            onChange={(e) => setHumanSimulation(!!e.target.checked)}
                            activeLabel="Simulación de interacción humana activada (pausas, tipeo y autocorrección)"
                            inactiveLabel="Modo directo sin pausas humanas"
                        />
                    </div>

                    {/* Grilla de remitos seleccionados */}
                    <div className="form-section" style={{ marginTop: '24px' }}>
                        <div className="form-section-title">
                            <FileText size={16} /> Remitos Seleccionados para Regenerar ({selectedRemitos.length})
                        </div>
                        <div style={{ overflowX: 'auto' }}>
                            <table className="results-table-sm">
                                <thead>
                                    <tr>
                                        <th>Nro. Remito</th>
                                        <th>Doc. Interno</th>
                                        <th>Cliente</th>
                                        <th>Fecha</th>
                                        <th style={{ textAlign: 'right' }}>Importe</th>
                                        <th style={{ textAlign: 'right' }}>PDF</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {selectedRemitos.map((remito) => (
                                        <tr key={remito.id}>
                                            <td style={{ fontWeight: 700 }}>{remito.comprobante || '-'}</td>
                                            <td style={{ color: 'var(--text-muted)' }}>{remito.docNroInt || '-'}</td>
                                            <td>{remito.cliente}</td>
                                            <td>{remito.fecha || '-'}</td>
                                            <td style={{ textAlign: 'right', fontWeight: 600 }}>{formatMoney(remito.importeTotal)}</td>
                                            <td style={{ textAlign: 'right' }}>
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="ghost"
                                                    loading={loadingPdfId === remito.id}
                                                    onClick={() => handleAbrirPDF(remito)}
                                                    style={{ border: '1px solid var(--border)' }}
                                                >
                                                    <ExternalLink size={14} /> Abrir PDF
                                                </Button>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: '16px', marginTop: '28px' }}>
                        <Button
                            type="button"
                            variant="primary"
                            size="lg"
                            loading={startingJob}
                            style={{
                                background: 'linear-gradient(135deg, #e40521 0%, #b3041a 100%)',
                                boxShadow: '0 10px 20px rgba(228, 5, 33, 0.2)'
                            }}
                            onClick={handlePreConfirm}
                        >
                            <Send size={18} /> Confirmar y Regenerar ({selectedRemitos.length})
                        </Button>
                    </div>
                </Card>
            )}

            {/* ================================================================= */}
            {/* PASO 3: BARRA DE PROGRESO + LOG DETALLADO + RESULTADOS + CANCELAR */}
            {/* ================================================================= */}
            {currentStep === 2 && jobState && (
                <Card>
                    <div className="dy-progress-wrapper">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                            <strong style={{ fontSize: '1.05rem', color: 'var(--primary)' }}>
                                {isJobActive
                                    ? `Procesando remito ${Math.min((jobState.currentRemitoIndex || 0) + 1, jobMetrics.total || 1)} de ${jobMetrics.total}`
                                    : formatJobStatusLabel(jobState.status)}
                            </strong>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                <span
                                    className={`badge ${
                                        isJobActive
                                            ? (isJobCancelling ? 'badge-warning' : 'badge-info')
                                            : (isJobCancelled || jobState.status === 'completed_with_errors')
                                                ? 'badge-warning'
                                                : isJobFailed
                                                    ? 'badge-error'
                                                    : 'badge-success'
                                    }`}
                                >
                                    {formatJobStatusLabel(jobState.status)} · {jobState.percent ?? 0}%
                                </span>
                            </div>
                        </div>

                        <div className="dy-progress-track">
                            <div
                                className={`dy-progress-fill ${
                                    !isJobActive && jobState.status === 'completed'
                                        ? 'completed'
                                        : (!isJobActive && isJobFailed)
                                            ? 'error'
                                            : (!isJobActive && (isJobCancelled || jobState.status === 'completed_with_errors'))
                                                ? 'warning'
                                                : ''
                                }`}
                                style={{ width: `${jobState.percent ?? 0}%` }}
                            />
                        </div>

                        <p style={{ fontSize: '0.94rem', color: 'var(--text-muted)', margin: 0 }}>
                            {jobState.currentStepDescription}
                        </p>

                        <div className="dy-job-stats">
                            <div className="dy-job-stat-pill">
                                <span>Procesados</span>
                                <strong>{jobMetrics.procesados} / {jobMetrics.total}</strong>
                            </div>
                            <div className="dy-job-stat-pill success">
                                <span>Exitosos</span>
                                <strong>{jobMetrics.exitosos}</strong>
                            </div>
                            <div className="dy-job-stat-pill error">
                                <span>Fallidos</span>
                                <strong>{jobMetrics.fallidos}</strong>
                            </div>
                            {jobMetrics.canceladosUOmitidos > 0 && (
                                <div className="dy-job-stat-pill warning">
                                    <span>Cancelados / Omitidos</span>
                                    <strong>{jobMetrics.canceladosUOmitidos}</strong>
                                </div>
                            )}
                            {jobMetrics.inciertos > 0 && (
                                <div className="dy-job-stat-pill warning">
                                    <span>Verificar en ARBA</span>
                                    <strong>{jobMetrics.inciertos}</strong>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Panel desplegable de log detallado (cerrado por defecto) + Copiar informe completo */}
                    <JobLogPanel jobState={jobState} logs={jobLogs} />

                    {/* Botón Cancelar mientras el job esté activo */}
                    {isJobActive && (
                        <div style={{ display: 'flex', justifyContent: 'center', marginTop: '18px', marginBottom: '18px' }}>
                            <Button
                                type="button"
                                variant="danger"
                                size="lg"
                                loading={cancellingJob || isJobCancelling}
                                disabled={cancellingJob || isJobCancelling}
                                onClick={handleCancelarProceso}
                            >
                                <XCircle size={18} />
                                {isJobCancelling || cancellingJob ? 'Cancelando proceso...' : 'Cancelar Proceso'}
                            </Button>
                        </div>
                    )}

                    {/* Banners de error o cancelación */}
                    {!isJobActive && isJobFailed && jobState.error && (
                        <div className="error-banner" style={{ marginTop: '16px', marginBottom: '16px' }}>
                            <AlertCircle size={20} style={{ flexShrink: 0 }} />
                            <div>
                                <strong>Error en la ejecución</strong>
                                <div style={{ marginTop: '4px' }}>{jobState.error}</div>
                            </div>
                        </div>
                    )}

                    {!isJobActive && isJobCancelled && jobState.cancelledAtStep && (
                        <div className="info-banner-warning" style={{ marginTop: '16px', marginBottom: '16px' }}>
                            <XCircle size={20} style={{ flexShrink: 0, marginTop: '2px' }} />
                            <div>
                                <strong>El proceso fue cancelado</strong>
                                <div style={{ marginTop: '4px', color: 'var(--text)' }}>
                                    Punto donde se detuvo: {jobState.cancelledAtStep}
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Resultados individuales por remito (en vivo y al finalizar) */}
                    {Array.isArray(jobState.results) && jobState.results.length > 0 && (
                        <div className="form-section" style={{ marginTop: '18px' }}>
                            <div className="form-section-title">
                                <FileText size={16} /> Resultados Individuales por Remito ({jobState.results.length})
                            </div>
                            <div style={{ overflowX: 'auto' }}>
                                <table className="results-table-sm dy-item-status-table">
                                    <thead>
                                        <tr>
                                            <th>Remito</th>
                                            <th>Cliente</th>
                                            <th>Estado</th>
                                            <th>Nro. COT</th>
                                            <th>Detalle</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {jobState.results.map((item, idx) => {
                                            const st = item.status || (item.success ? 'success' : (item.pending ? 'pending' : 'error'));
                                            const badgeClass = st === 'success'
                                                ? 'badge-success'
                                                : st === 'error'
                                                    ? 'badge-error'
                                                    : (st === 'cancelled' || st === 'skipped' || st === 'uncertain')
                                                        ? 'badge-warning'
                                                        : 'badge-info';
                                            return (
                                                <tr key={item.id ?? item.remitoId ?? idx}>
                                                    <td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>
                                                        {item.comprobante || item.docNroInt || item.remitoId}
                                                    </td>
                                                    <td>{item.cliente || '-'}</td>
                                                    <td style={{ whiteSpace: 'nowrap' }}>
                                                        <span className={`badge ${badgeClass}`}>
                                                            {st === 'uncertain' && <AlertTriangle size={12} />}
                                                            {st === 'pending' && <Clock size={12} />}
                                                            {formatItemStatusLabel(st)}
                                                        </span>
                                                    </td>
                                                    <td style={{ fontFamily: 'monospace', fontWeight: 700, whiteSpace: 'nowrap' }}>
                                                        {item.nroCOT || '-'}
                                                    </td>
                                                    <td style={{ color: st === 'error' ? 'var(--error)' : 'var(--text-muted)' }}>
                                                        {item.error || (item.requiresVerification ? 'Requiere verificación en ARBA' : '-')}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}

                    {/* Resumen por email y acciones al finalizar o cancelar */}
                    {!isJobActive && (
                        <>
                            {jobState.emailSummary && (
                                jobState.emailSummary.sent ? (
                                    <div className="info-banner-success">
                                        <Mail size={20} style={{ flexShrink: 0, marginTop: '2px' }} />
                                        <div>
                                            <strong>Resumen enviado por email</strong>
                                            <div style={{ marginTop: '4px', color: 'var(--text)' }}>
                                                Destinatarios: {(jobState.emailSummary.recipients || []).join(', ')}
                                            </div>
                                        </div>
                                    </div>
                                ) : (
                                    <div className="info-banner-warning">
                                        <Mail size={20} style={{ flexShrink: 0, marginTop: '2px' }} />
                                        <div>
                                            <strong>No se pudo enviar el resumen por email</strong>
                                            <div style={{ marginTop: '4px', color: 'var(--text)' }}>
                                                Motivo: {jobState.emailSummary.error || 'Configuración SMTP incompleta.'}
                                            </div>
                                        </div>
                                    </div>
                                )
                            )}

                            <div style={{ marginTop: '24px', display: 'flex', justifyContent: 'center', flexWrap: 'wrap', gap: '12px' }}>
                                {jobMetrics.reintentables > 0 && (isJobCancelled || isJobFailed || jobState.status === 'completed_with_errors') && (
                                    <Button
                                        type="button"
                                        variant="primary"
                                        loading={retryingJob}
                                        onClick={handleReintentarFallidos}
                                    >
                                        <RefreshCcw size={17} /> Reintentar pendientes / fallidos ({jobMetrics.reintentables})
                                    </Button>
                                )}
                                <Button onClick={resetFlow} variant="secondary">
                                    <RefreshCcw size={18} /> Nueva Búsqueda
                                </Button>
                            </div>
                        </>
                    )}
                </Card>
            )}

            {/* Modal de Alertas */}
            <Modal
                isOpen={alertModal.show}
                onClose={() => setAlertModal(prev => ({ ...prev, show: false }))}
                title={alertModal.title}
                message={alertModal.message}
                type={alertModal.type}
                confirmLabel="Entendido"
                showCancel={false}
            />

            {/* Modal de Confirmación */}
            <Modal
                isOpen={showConfirmModal}
                onClose={() => setShowConfirmModal(false)}
                title="¿Confirmar Regeneración de COT?"
                type="warning"
                onConfirm={iniciarProcesoRegeneracion}
                confirmLabel="Sí, Iniciar Proceso"
            >
                <div style={{ lineHeight: 1.6 }}>
                    <p style={{ marginBottom: '12px' }}>
                        Se iniciará el proceso cíclico para regenerar <strong>{selectedRemitos.length} remito(s)</strong> del viaje <strong>{viajeData?.hojaRuta?.DOCNROINTERNO}</strong>.
                    </p>
                    <div style={{ fontSize: '0.88rem', background: 'var(--surface-hover)', padding: '12px', borderRadius: '10px' }}>
                        <div><strong>Transportista:</strong> {cotForm.razonSocialTransportista} ({cotForm.cuitTransportista})</div>
                        <div><strong>Patente:</strong> {cotForm.patente}{cotForm.patenteAcoplado ? ` / Acoplado: ${cotForm.patenteAcoplado}` : ''}</div>
                        <div><strong>Salida:</strong> {cotForm.fechaPartida} {cotForm.horaPartida} hs</div>
                        <div><strong>Simulación humana:</strong> {humanSimulation ? 'Activada' : 'Desactivada'}</div>
                    </div>
                </div>
            </Modal>
        </div>
    );
};

export default RegeneracionCOT;
