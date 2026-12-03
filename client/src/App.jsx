import React from 'react';
import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import { ThemeProvider, useTheme } from "./config/ThemeContext";
import { AuthProvider, useAuth } from './config/AuthContext';
import './index.css';

import Layout from './components/Layout';
import Dashboard from './pages/Dashboard';
import Settings from './pages/Settings';
import RegeneracionCOT from './pages/cot/RegeneracionCOT';
import { Button } from './components/Button';
import { Card } from './components/FormElements';

import logo from './assets/logo-don-yeyo-png-sin-fondo.png';
import microsoftLogo from './assets/microsoft-logo.png';
import { Sun, Moon, ShieldAlert } from 'lucide-react';

const COTProtectedRoute = () => {
    const { user } = useAuth();

    if (!user?.permissions?.canOperateCOT) {
        return (
            <div className="card-anim" style={{ maxWidth: '640px', margin: '48px auto' }}>
                <Card style={{ textAlign: 'center', padding: '36px 24px' }}>
                    <ShieldAlert size={48} style={{ color: 'var(--accent-text)', marginBottom: '16px' }} />
                    <h2 style={{ marginBottom: '12px' }}>Acceso Restringido</h2>
                    <p style={{ color: 'var(--text-muted)', lineHeight: 1.6 }}>
                        Su cuenta corporativa (<strong>{user?.email}</strong>) no cuenta con permisos habilitados para operar el módulo de <strong>Regeneración de COT</strong>.
                        Solicite su inclusión en la configuración autorizada del servidor (<code>COT_AUTHORIZED_EMAILS</code>).
                    </p>
                </Card>
            </div>
        );
    }

    return <RegeneracionCOT />;
};

const AuthGate = ({ children }) => {
    const { isAuthenticated, loading, login, logout, authError } = useAuth();
    const { theme, toggleTheme } = useTheme();

    if (loading) {
        return (
            <div style={{ height: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <div className="card loading-card">Validando sesión corporativa...</div>
            </div>
        );
    }

    if (!isAuthenticated) {
        return (
            <div className="glass login-container" style={{
                height: '100vh',
                display: 'flex',
                gap: '8px',
                flexDirection: 'column',
                justifyContent: 'center',
                alignItems: 'center',
                position: 'relative',
                background: 'var(--dy-bg-dark)',
            }}>
                <button
                    onClick={toggleTheme}
                    className="mode-toggle"
                    style={{
                        position: 'absolute',
                        top: '24px',
                        right: '24px',
                        background: 'var(--surface)',
                        border: '1px solid var(--border)',
                        boxShadow: 'var(--shadow-sm)'
                    }}
                    title="Cambiar modo"
                >
                    {theme === 'light' ? <Moon size={20} /> : <Sun size={20} />}
                </button>

                <img src={logo} alt="Don Yeyo" style={{ height: '140px', marginBottom: '16px', objectFit: 'contain' }} />

                <h1 style={{ fontWeight: '800', color: 'var(--header-text)', margin: 0 }}>
                    Don Yeyo Tools
                </h1>

                <p style={{ color: 'var(--text-muted)', maxWidth: '420px', margin: '16px 0 32px 0', fontSize: '1.05rem' }}>
                    Bienvenido. Inicie sesión con su cuenta Microsoft 365 corporativa (<strong>@donyeyo.com.ar</strong>) para continuar.
                </p>

                <div className="login-options">
                    {authError ? (
                        <div style={{
                            padding: '16px',
                            background: 'var(--accent-soft-bg)',
                            border: '1px solid var(--accent-soft-border)',
                            borderRadius: '14px',
                            color: 'var(--accent-text)',
                            textAlign: 'center',
                            marginBottom: '16px',
                            fontSize: '0.9rem'
                        }}>
                            <p style={{ margin: '0 0 12px 0' }}>{authError}</p>
                            <Button
                                variant="outline"
                                onClick={logout}
                                style={{ width: '100%' }}
                            >
                                Cambiar de Cuenta
                            </Button>
                        </div>
                    ) : (
                        <Button
                            className="btn-microsoft"
                            onClick={login}
                            disabled={loading}
                        >
                            <img
                                src={microsoftLogo}
                                alt="Microsoft"
                                style={{ height: '26px', width: '26px', objectFit: 'contain' }}
                            />
                            Inicia sesión con Microsoft 365
                        </Button>
                    )}
                </div>
            </div>
        );
    }

    return children;
};

function App() {
    return (
        <AuthProvider>
            <ThemeProvider>
                <Router>
                    <AuthGate>
                        <Layout>
                            <Routes>
                                <Route path="/" element={<Dashboard />} />
                                <Route path="/regeneracion-cot" element={<COTProtectedRoute />} />
                                <Route path="/configuracion" element={<Settings />} />
                            </Routes>
                        </Layout>
                    </AuthGate>
                </Router>
            </ThemeProvider>
        </AuthProvider>
    );
}

export default App;
