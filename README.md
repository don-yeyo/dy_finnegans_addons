# Finnegans Addons — Don Yeyo S.A.

Sistema web interno de herramientas auxiliares para Don Yeyo S.A. que integra consultas al ERP Finnegans con servicios externos (ARBA, ARCA) y notificaciones corporativas.

## Stack Tecnológico

- **Frontend**: React 19 + Vite (Montserrat, CSS Variables, Glassmorphism, Dark/Light mode, MSAL Microsoft 365)
- **Backend**: Node.js + Express 5
- **Integraciones**: Finnegans ERP API (OAuth2), Finnegans GO PDF (con fallback PDF local vía PDFKit), ARBA COT (Playwright Headless en segundo plano + HTTP multipart), Email SMTP (Nodemailer)

## Funcionalidades

### Regeneración de COT (Asistente de 3 Pasos)
Cuando un camión deja de estar disponible (avería mecánica, falla en cámara de frío, etc.) y es necesario trasladar la mercadería en otro vehículo, el módulo permite:

1. **Búsqueda de Viaje y Selección de Remitos (dos modalidades)**:
   - **Por Número de Remito (por defecto)**: Solicita el número de uno de los remitos afectados (admite número corto ej. `00500066`, punto de venta `0005-00500066`, completo `R-0005-00500066` o interno `REMVTA - 181414`), recupera automáticamente la Hoja de Ruta asociada y lista todos sus remitos (preseleccionando el buscado).
   - **Por Viajes Vigentes (alternativa con acordeón)**: Permite alternar al listado de Hojas de Ruta vigentes de hasta los últimos 5 días, expandir cualquiera para ver sus remitos y seleccionarlos.
   - Ambas modalidades incluyen filtro instantáneo en el cliente (por número de remito, documento interno, cliente, condición de pago, CAE o importe), acción de **Marcar / Desmarcar todos** y botón para **abrir cada remito en PDF**.
2. **Configuración de Vehículo y Transportista**:
   - Solicita los datos obligatorios del nuevo vehículo y transportista (razón social, CUIT de 11 dígitos, patente camión, patente acoplado opcional, fecha y hora de partida) con validaciones estrictas.
   - Permite activar/desactivar el flag de **simulación de interacción humana** (pausas variables, movimiento de cursor, tipeo con errores y autocorrección).
   - Muestra debajo la grilla con los remitos seleccionados en el paso anterior y permite abrir cada PDF antes de confirmar.
3. **Ejecución en Segundo Plano (o Modo Supervisor), Cancelación y Resumen por Email**:
   - Ejecuta la automatización en `ArbaPlaywrightService` mostrando una **barra de progreso en tiempo real** con descripción clara de la etapa actual y el botón **Cancelar Proceso** para abortar inmediatamente.
   - Al finalizar (o al cancelar), genera y envía un **email HTML con el resumen completo** (incluyendo el punto de cancelación y detalle de remitos procesados/cancelados/omitidos) a las casillas configuradas en `ALERTA_EMAIL_DESTINO` y al operador corporativo logueado.

## Seguridad y Autenticación

- **Microsoft 365 Corporativo (`@donyeyo.com.ar`)**: El acceso exige cuenta Microsoft 365 del dominio corporativo mediante MSAL.
- **Validación en Servidor**: Todos los endpoints de negocio (`/api/finnegans/*`, `/api/cot/*`, `/api/system/me`) validan criptográficamente el JWT (`idToken` RS256 contra las claves JWKS de Microsoft Entra ID) en `server/middleware/authMiddleware.js`.
- **Permisos por Módulo (`COT_AUTHORIZED_EMAILS`)**: La autorización para operar Regeneración de COT se evalúa exclusivamente en el backend (política *fail-closed*). Manipular DOM, `localStorage` o cookies en el navegador no permite eludir los controles ni sustituir identidades o permisos.
- **Sin Exposición de Credenciales**: Ningún secreto de Finnegans, ARBA o SMTP viaja al frontend. La descarga de PDFs se realiza mediante proxy binario autenticado.

## Setup

### Requisitos
- Node.js 20+ (v24+ probado con `--use-system-ca` para proxies/CA corporativos)
- Credenciales OAuth de Finnegans (`client_id` + `client_secret`) y Finnegans GO PDF
- Credenciales COT de ARBA (`usuario` + `password`)
- App Registration en Microsoft Entra ID (Azure AD)

### Instalación

```bash
# Instalar dependencias (root, server y client)
npm run install-all
```
*(Si estás detrás de un proxy/firewall corporativo con inspección SSL en Windows, ejecutá en PowerShell `$env:NODE_OPTIONS="--use-system-ca"` antes de `npm install`).*

### Configuración

1. Copiar los archivos `.env.template` a `.env` en `server/` y `client/`.
2. Configurar las credenciales y parámetros en cada `.env`.

#### Server (`server/.env`)

| Variable | Descripción | Ejemplo |
|---|---|---|
| `PORT` | Puerto del servidor | `5000` |
| `NODE_ENV` | Entorno (`development` / `production`) | `development` |
| `AZURE_AD_CLIENT_ID` | Client ID(s) de Azure AD separados por coma | `0d162b93-...` |
| `AZURE_AD_TENANT_ID` | Tenant ID corporativo en Entra ID | `fd8a7e94-...` |
| `ALLOWED_EMAIL_DOMAIN` | Dominio corporativo permitido | `donyeyo.com.ar` |
| `AUTHORIZED_EMAILS` | Correos con acceso general al sistema | `usuario@donyeyo.com.ar` |
| `COT_AUTHORIZED_EMAILS` | Correos habilitados para operar el módulo COT | `usuario@donyeyo.com.ar` |
| `ALLOW_DEV_MOCK_AUTH` | Bypass local (solo si `NODE_ENV=development`) | `false` |
| `DEV_MOCK_USER_EMAIL` / `DEV_MOCK_USER_NAME` | Identidad mock en desarrollo local | `usuario@donyeyo.com.ar` |
| `FINNEGANS_CLIENT_ID` / `FINNEGANS_CLIENT_SECRET` | Credenciales OAuth2 Finnegans | `abc123...` |
| `FINNEGANS_TOKEN_URL` / `FINNEGANS_API_BASE` | URLs de autenticación y API Finnegans | `https://api.finneg.com/api` |
| `FINNEGANS_EMPRESA_COD` / `FINNEGANS_TIMEOUT` | Código de empresa y timeout (seg.) | `EMPRE01` / `30` |
| `FINNEGANS_REMITO_SEARCH_DAYS` | Ventana de días para localizar remitos | `30` |
| `FINNEGANS_FIRMA_REMITOS_REPORT` | Reporte de remitos para localizar viaje | `AnalisisFirmaRemitosDY` |
| `FINNEGANS_DESPACHOS_HDR_REPORT` | Reporte de remitos por Hoja de Ruta | `USR_Despachos_x_HDRDY` |
| `FINNEGANS_COT_MASIVO_REPORT` | Reporte de cabecera y detalle COT | `USR_ViewApiCOTMasivo` |
| `FINNEGANS_DETALLE_TX_REPORT` | Reporte de identificación de transacción | `DETALLEXTRANSACCION` |
| `FG_PDF_AUTH`, `FG_PDF_AUTH_CLIENTID`, `FG_PDF_AUTH_CLIENTSECRET`, `FG_REPORT_ID`, `FG_PDF` | Endpoints y credenciales de Finnegans GO PDF | `https://go.finneg.com/...` |
| `ARBA_COT_USER` / `ARBA_COT_PASSWORD` / `ARBA_CUIT_EMPRESA` | Credenciales y CUIT para ARBA COT | `30643380265` |
| `ARBA_COT_URL` | URL de presentación directa HTTP COT | `https://cot.test.arba.gov.ar/...` |
| `ARBA_COT_MODE` | Modo de ejecución (`PLAYWRIGHT` o `HTTP_TXT`) | `PLAYWRIGHT` |
| `ARBA_PLAYWRIGHT_SUPERVISOR_MODE` | `true` abre el navegador visible para auditar clics; `false` ejecuta en segundo plano | `false` |
| `ARBA_SUPERVISOR_HOLD_OPEN_MS` | Tiempo (ms) que queda abierto el navegador al finalizar en Modo Supervisor | `30000` |
| `ARBA_PLAYWRIGHT_HEADLESS` | Ejecutar navegador en segundo plano (cuando Supervisor es `false`) | `true` |
| `ARBA_PLAYWRIGHT_CHANNEL` | Canal del navegador (`chrome`, `msedge` o vacío) | `chrome` |
| `ARBA_PLAYWRIGHT_TARGET_URL` | URL inicial del trámite en la plataforma web ARBA COT | `https://www.arba.gov.ar/GuiaTramites/...` |
| `ARBA_PLAYWRIGHT_TIMEOUT_MS` | Timeout de navegación Playwright (ms) | `60000` |
| `ARBA_PLAYWRIGHT_HUMAN_SIMULATION` | Activar pausas, tipeo y corrección humana | `true` |
| `ARBA_HUMAN_MIN_DELAY_MS`, `ARBA_HUMAN_MAX_DELAY_MS`, `ARBA_HUMAN_ACTION_PAUSE_MS`, `ARBA_HUMAN_TYPO_PROBABILITY` | Parámetros de simulación humana | `60`, `180`, `450`, `0.12` |
| `ARBA_WEB_CUIT`, `ARBA_WEB_CLAVE_CIT` | Credenciales de ingreso web ARBA (CUIT y Clave CIT) | `30643380265`, `...` |
| `ARBA_ORIGEN_PROVINCIA_TEMP`, `ARBA_ORIGEN_PROVINCIA`, `ARBA_ORIGEN_LOCALIDAD_VALUE`, `ARBA_ORIGEN_CALLE`, `ARBA_ORIGEN_NUMERO` | Datos fijos de origen del emisor para el formulario web ARBA | `C`, `B`, `8029`, `Elguea Román`, `552` |
| `ARBA_SEL_*` | Selectores DOM configurables para cada paso de la web de ARBA (`ARBA_SEL_INICIAR_TRAMITE`, `ARBA_SEL_LOGIN_CUIT`, etc.) | `#CUIT`, `#clave_Cuit`, ... |
| `ALERTA_SMTP_HOST`, `ALERTA_SMTP_PORT`, `ALERTA_SMTP_SECURE`, `ALERTA_SMTP_USER`, `ALERTA_SMTP_PASSWORD` | Configuración del servidor SMTP | `smtp-mail.outlook.com` |
| `ALERTA_SMTP_TLS_MIN_VERSION`, `ALERTA_SMTP_TLS_MAX_VERSION`, `ALERTA_SMTP_TIMEOUT_MS` | Versión TLS (evita timeout de handshake STARTTLS) y timeout SMTP (ms) | `TLSv1.2`, `TLSv1.2`, `20000` |
| `ALERTA_SMTP_NAME`, `ALERTA_EMAIL_REMITENTE`, `ALERTA_EMAIL_DESTINO`, `ALERTA_SMTP_SUBJECT` | Remitente, destinatarios (coma) y asunto | `admin@donyeyo.com.ar` |

#### Client (`client/.env`)

| Variable | Descripción | Ejemplo |
|---|---|---|
| `VITE_API_URL` | URL base del backend | `http://localhost:5000/api` |
| `VITE_AZURE_AD_CLIENT_ID` | Client ID de Entra ID para MSAL | `0d162b93-...` |
| `VITE_AZURE_AD_TENANT_ID` | Tenant ID de Entra ID para MSAL | `fd8a7e94-...` |
| `VITE_DEV_AUTH_BYPASS` | Solicita bypass local en modo `DEV` (validado en backend) | `false` |

### Ejecución

```bash
# Iniciar server + client en paralelo
npm run dev

# Solo server
npm run server

# Solo client
npm run client
```

## Estructura del Proyecto

```
dy_finnegans_addons/
├── package.json
├── .gitignore
├── README.md
├── client/                              # Frontend (React + Vite)
│   └── src/
│       ├── components/                  # Layout, Header, Drawer, Modal, Button, FormElements
│       ├── config/                      # ThemeContext, AuthContext, msal
│       ├── pages/                       # Dashboard, Settings, cot/RegeneracionCOT
│       └── services/                    # api.js (Axios + interceptor JWT)
└── server/                              # Backend (Express)
    ├── middleware/                      # authMiddleware (JWKS Microsoft + COT_AUTHORIZED_EMAILS)
    ├── controllers/                     # finnegansController, cotController, systemController
    ├── routes/                          # finnegans, cot, system
    └── services/                        # finnegansService, arbaService, arbaPlaywrightService, mailerService
```

## API Endpoints

### Sistema
- `GET /api/system/version` — Versión del backend (público)
- `GET /api/system/me` — Identidad y permisos validados en servidor (requiere JWT)

### Finnegans (requiere JWT + permiso `COT_AUTHORIZED_EMAILS`)
- `GET /api/finnegans/remitos/buscar-viaje?numero=X` — Buscar viaje (Hoja de Ruta) y todos sus remitos desde un número de remito
- `GET /api/finnegans/remitos/:id/pdf?docNroInt=X` — Obtener PDF del remito (Finnegans GO o PDF generado de respaldo)
- `GET /api/finnegans/remitos/:id/detalle-cot` — Cabecera y productos del remito para COT
- `GET /api/finnegans/transportistas` — Lista de transportistas activos
- `GET /api/finnegans/hojas-ruta/rango?dias=X` — Hojas de ruta por rango de días
- `GET /api/finnegans/hojas-ruta/:id/remitos` — Remitos vinculados a una hoja de ruta

### COT (requiere JWT + permiso `COT_AUTHORIZED_EMAILS`)
- `POST /api/cot/regenerar-lote` — Inicia el proceso cíclico en segundo plano (Playwright + resumen por email) y devuelve `jobId`
- `POST /api/cot/regenerar-lote/:jobId/cancelar` — Cancela inmediatamente un proceso en ejecución y envía el resumen por email
- `GET /api/cot/regenerar-lote/:jobId` — Consulta el progreso en tiempo real y resultados acumulados del lote
- `POST /api/cot/preview` — Vista previa del archivo TXT COT
- `POST /api/cot/regenerar` — Envío individual directo a ARBA

## Licencia

Uso interno — Don Yeyo S.A.
