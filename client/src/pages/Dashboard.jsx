import React from 'react';
import { useNavigate } from 'react-router-dom';
import { RefreshCcw, ArrowRight, Wrench, Lock } from 'lucide-react';
import { useAuth } from '../config/AuthContext';

const Dashboard = () => {
    const navigate = useNavigate();
    const { user } = useAuth();
    const canOperateCOT = !!user?.permissions?.canOperateCOT;

    const addons = [
        {
            icon: <RefreshCcw size={28} />,
            title: 'Regeneración de COT',
            description: canOperateCOT
                ? 'Buscar viaje por número de remito, seleccionar comprobantes y regenerar el COT en ARBA.'
                : 'Acceso restringido a cuentas corporativas autorizadas (COT_AUTHORIZED_EMAILS).',
            path: '/regeneracion-cot',
            ready: canOperateCOT,
            locked: !canOperateCOT
        },
        {
            icon: <Wrench size={28} />,
            title: 'Próximamente',
            description: 'Nuevas funcionalidades en desarrollo.',
            path: '#',
            ready: false,
            locked: false
        }
    ];

    return (
        <div className="card-anim page-container">
            <header className="page-header">
                <h1 style={{ fontSize: '2.2rem', fontWeight: '900' }}>
                    Dashboard<span style={{ color: 'var(--accent-text)' }}>.</span>
                </h1>
                <p style={{ color: 'var(--text-muted)', marginTop: '6px', fontSize: '1rem' }}>
                    Herramientas auxiliares para la gestión operativa de Don Yeyo.
                </p>
            </header>

            <div className="addons-grid">
                {addons.map((addon, index) => (
                    <div
                        key={index}
                        className="addon-card"
                        onClick={() => addon.ready && navigate(addon.path)}
                        style={{ opacity: addon.ready ? 1 : 0.55, cursor: addon.ready ? 'pointer' : 'default' }}
                    >
                        <div className="addon-card-icon">
                            {addon.icon}
                        </div>
                        <div className="addon-card-content" style={{ flex: 1, minWidth: 0 }}>
                            <h3>{addon.title}</h3>
                            <p>{addon.description}</p>
                        </div>
                        {addon.ready ? (
                            <ArrowRight size={22} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                        ) : addon.locked ? (
                            <Lock size={20} style={{ color: 'var(--accent-text)', flexShrink: 0 }} />
                        ) : null}
                    </div>
                ))}
            </div>
        </div>
    );
};

export default Dashboard;
