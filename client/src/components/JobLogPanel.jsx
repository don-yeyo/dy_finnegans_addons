import React, { useState, useEffect, useRef } from 'react';
import { ChevronDown, ChevronUp, Terminal, Copy, Check, ArrowDown } from 'lucide-react';
import { copyJobReportToClipboard, formatLogTime } from '../utils/jobLogReport';

const JobLogPanel = ({ jobState, logs = [] }) => {
    const [isOpen, setIsOpen] = useState(false);
    const [copiedState, setCopiedState] = useState('idle'); // 'idle' | 'copied' | 'error'
    const [autoScrollPinned, setAutoScrollPinned] = useState(true);
    const [hasUnreadBelow, setHasUnreadBelow] = useState(false);

    const viewportRef = useRef(null);
    const copyTimerRef = useRef(null);
    const prevLogCountRef = useRef(0);

    useEffect(() => {
        return () => {
            if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        };
    }, []);

    useEffect(() => {
        const newCount = logs.length;
        const added = newCount > prevLogCountRef.current;
        prevLogCountRef.current = newCount;

        if (!isOpen || !viewportRef.current || !added) return;
        const el = viewportRef.current;
        if (autoScrollPinned) {
            el.scrollTop = el.scrollHeight;
            setHasUnreadBelow(false);
        } else {
            setHasUnreadBelow(true);
        }
    }, [logs.length, isOpen, autoScrollPinned]);

    useEffect(() => {
        if (isOpen && autoScrollPinned && viewportRef.current) {
            viewportRef.current.scrollTop = viewportRef.current.scrollHeight;
            setHasUnreadBelow(false);
        }
    }, [isOpen]);

    const handleScroll = () => {
        const el = viewportRef.current;
        if (!el) return;
        const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
        const nearBottom = distanceToBottom <= 24;
        setAutoScrollPinned(nearBottom);
        if (nearBottom) {
            setHasUnreadBelow(false);
        }
    };

    const scrollToBottom = () => {
        if (!viewportRef.current) return;
        viewportRef.current.scrollTop = viewportRef.current.scrollHeight;
        setAutoScrollPinned(true);
        setHasUnreadBelow(false);
    };

    const handleCopy = async () => {
        try {
            await copyJobReportToClipboard(jobState, logs);
            setCopiedState('copied');
        } catch (err) {
            console.error('Error copiando informe completo:', err);
            setCopiedState('error');
        }
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setCopiedState('idle'), 2500);
    };

    return (
        <div className="dy-log-panel">
            <div className="dy-log-header">
                <button
                    type="button"
                    className="dy-log-toggle-btn"
                    onClick={() => setIsOpen(prev => !prev)}
                    aria-expanded={isOpen}
                >
                    <Terminal size={15} />
                    <span>Ver log detallado</span>
                    <span className="dy-log-count-pill">{logs.length}</span>
                    {isOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                </button>

                <div className="dy-log-actions">
                    <button
                        type="button"
                        className="dy-log-copy-btn"
                        onClick={handleCopy}
                        title="Copiar informe completo en HTML y texto plano"
                    >
                        {copiedState === 'copied' ? <Check size={14} /> : <Copy size={14} />}
                        <span>
                            {copiedState === 'copied'
                                ? 'Informe copiado'
                                : copiedState === 'error'
                                    ? 'Error al copiar'
                                    : 'Copiar log completo'}
                        </span>
                    </button>
                </div>
            </div>

            {isOpen && (
                <div className="dy-log-body">
                    <div
                        ref={viewportRef}
                        className="dy-log-viewport"
                        onScroll={handleScroll}
                    >
                        {logs.length === 0 ? (
                            <div className="dy-log-empty">
                                Aguardando eventos del worker...
                            </div>
                        ) : (
                            logs.map((entry, idx) => {
                                const level = String(entry.level || 'INFO').toUpperCase();
                                const levelClass = `dy-log-level-${level.toLowerCase()}`;
                                return (
                                    <div key={entry.id ?? idx} className="dy-log-row">
                                        <span className="dy-log-ts">[{formatLogTime(entry.createdAt)}]</span>
                                        <span className={`dy-log-level ${levelClass}`}>{level}</span>
                                        {entry.step && (
                                            <span className="dy-log-step">[{entry.step}]</span>
                                        )}
                                        <span className="dy-log-msg">{entry.message}</span>
                                    </div>
                                );
                            })
                        )}
                    </div>

                    {hasUnreadBelow && (
                        <button
                            type="button"
                            className="dy-log-jump-btn"
                            onClick={scrollToBottom}
                        >
                            <ArrowDown size={13} /> Ir al último mensaje
                        </button>
                    )}
                </div>
            )}
        </div>
    );
};

export default JobLogPanel;
