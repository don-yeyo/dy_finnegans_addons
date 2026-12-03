import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { useMsal, useIsAuthenticated } from "@azure/msal-react";
import { loginRequest } from "./msal";
import { InteractionStatus } from "@azure/msal-browser";
import { SystemService, setAuthTokenGetter } from '../services/api';

const DEFAULT_AUTH_CONTEXT = {
    isAuthenticated: false,
    user: null,
    loading: true,
    inProgress: InteractionStatus.None,
    authError: null,
    login: () => {},
    logout: () => {}
};

const AuthContext = (import.meta.hot?.data?.AuthContext) || createContext(DEFAULT_AUTH_CONTEXT);
if (import.meta.hot) {
    import.meta.hot.data.AuthContext = AuthContext;
}

export const AuthProvider = ({ children }) => {
    const { instance, accounts, inProgress } = useMsal();
    const isMsAuthenticated = useIsAuthenticated();

    const [isAuthenticated, setIsAuthenticated] = useState(false);
    const [user, setUser] = useState(null);
    const [loading, setLoading] = useState(true);
    const [authError, setAuthError] = useState(null);

    const isDevBypassEnabled = import.meta.env.DEV && import.meta.env.VITE_DEV_AUTH_BYPASS === 'true';

    // Limpieza preventiva de restos heredados inseguros en localStorage
    useEffect(() => {
        localStorage.removeItem('google_user');
    }, []);

    const getSessionToken = useCallback(async () => {
        if (isMsAuthenticated && accounts.length > 0) {
            try {
                const tokenResponse = await instance.acquireTokenSilent({
                    ...loginRequest,
                    account: accounts[0]
                });
                return tokenResponse?.idToken || null;
            } catch (err) {
                console.warn('[MSAL] Error renovando token silenciosamente:', err.message);
                return null;
            }
        }

        if (isDevBypassEnabled) {
            return 'DEV_LOCAL_TOKEN';
        }

        return null;
    }, [instance, accounts, isMsAuthenticated, isDevBypassEnabled]);

    // Registrar proveedor de token para todas las llamadas Axios
    useEffect(() => {
        setAuthTokenGetter(getSessionToken);
    }, [getSessionToken]);

    useEffect(() => {
        let cancelled = false;

        const verifyServerSession = async () => {
            if (inProgress !== InteractionStatus.None) {
                return;
            }

            const hasMsAccount = isMsAuthenticated && accounts.length > 0;
            if (!hasMsAccount && !isDevBypassEnabled) {
                if (!cancelled) {
                    setIsAuthenticated(false);
                    setUser(null);
                    setAuthError(null);
                    setLoading(false);
                }
                return;
            }

            try {
                setAuthTokenGetter(getSessionToken);
                const response = await SystemService.getMe();
                if (!cancelled && response.data?.authenticated && response.data?.user) {
                    setIsAuthenticated(true);
                    setUser(response.data.user);
                    setAuthError(null);
                } else if (!cancelled) {
                    setIsAuthenticated(false);
                    setUser(null);
                    setAuthError('No se pudo validar la sesión corporativa.');
                }
            } catch (error) {
                if (!cancelled) {
                    const serverMessage = error.response?.data?.error;
                    const statusCode = error.response?.status;
                    const fallbackMessage = statusCode
                        ? `Error de conexión al validar credenciales corporativas (HTTP ${statusCode}).`
                        : 'Error de conexión al validar credenciales corporativas.';
                    setIsAuthenticated(false);
                    setUser(null);
                    setAuthError(serverMessage || fallbackMessage);
                }
            } finally {
                if (!cancelled) {
                    setLoading(false);
                }
            }
        };

        verifyServerSession();

        return () => {
            cancelled = true;
        };
    }, [isMsAuthenticated, accounts, inProgress, isDevBypassEnabled, getSessionToken]);

    const login = () => {
        setAuthError(null);
        if (inProgress === InteractionStatus.None) {
            instance.loginRedirect(loginRequest).catch(e => {
                console.error("[MSAL] Error en loginRedirect:", e);
                setAuthError('Error iniciando sesión con Microsoft 365.');
            });
        }
    };

    const logout = () => {
        setIsAuthenticated(false);
        setUser(null);
        if (isMsAuthenticated && accounts.length > 0) {
            instance.logoutRedirect({
                postLogoutRedirectUri: window.location.origin,
            }).catch(e => {
                console.error("[MSAL] Error en logoutRedirect:", e);
            });
        } else {
            window.location.reload();
        }
    };

    return (
        <AuthContext.Provider value={{
            isAuthenticated,
            user,
            loading: loading || inProgress !== InteractionStatus.None,
            inProgress,
            authError,
            login,
            logout
        }}>
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => useContext(AuthContext) || DEFAULT_AUTH_CONTEXT;
