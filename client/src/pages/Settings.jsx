import React from 'react';
import { Card, Switch } from '../components/FormElements';
import { useTheme } from '../config/ThemeContext';
import { Sun, Moon } from 'lucide-react';

const Settings = () => {
    const { theme, toggleTheme } = useTheme();

    return (
        <div className="card-anim" style={{ maxWidth: '800px', margin: '0 auto', width: '100%' }}>
            <header className="page-header">
                <h1 style={{ fontSize: '2.2rem', fontWeight: '900', color: 'var(--primary)' }}>
                    Configuración<span style={{ color: 'var(--accent-text)' }}>.</span>
                </h1>
                <p style={{ color: 'var(--text-muted)', fontSize: '1rem', marginTop: '6px' }}>Personaliza tu experiencia de usuario.</p>
            </header>

            <Card>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '16px', padding: '6px 0' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '14px', minWidth: 0, flex: '1 1 220px' }}>
                        <div style={{
                            width: '44px', height: '44px', borderRadius: '12px', flexShrink: 0,
                            background: theme === 'light' ? '#fff7ed' : '#0f172a',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            color: theme === 'light' ? '#d97706' : '#fbbf24'
                        }}>
                            {theme === 'light' ? <Sun size={22} /> : <Moon size={22} />}
                        </div>
                        <div style={{ minWidth: 0 }}>
                            <h3 style={{ fontSize: '1.05rem', marginBottom: '4px' }}>Modo de Visualización</h3>
                            <p style={{ fontSize: '0.875rem', color: 'var(--text-muted)' }}>Cambia entre el tema claro y oscuro del sistema.</p>
                        </div>
                    </div>

                    <Switch
                        checked={theme === 'dark'}
                        onChange={toggleTheme}
                        activeLabel="Modo Oscuro"
                        inactiveLabel="Modo Claro"
                    />
                </div>
            </Card>
        </div>
    );
};

export default Settings;
