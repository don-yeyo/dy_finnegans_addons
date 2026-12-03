import React from 'react';
import ReactDOM from 'react-dom/client';
import { PublicClientApplication } from "@azure/msal-browser";
import { MsalProvider } from "@azure/msal-react";
import { registerSW } from 'virtual:pwa-register';
import { msalConfig } from "./config/msal";
import App from './App';
import './index.css';

// Registro automático del Service Worker PWA
registerSW({ immediate: true });

const msalInstance = new PublicClientApplication(msalConfig);

ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
        <MsalProvider instance={msalInstance}>
            <App />
        </MsalProvider>
    </React.StrictMode>
);
