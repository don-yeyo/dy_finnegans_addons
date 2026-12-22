# Don Yeyo Tools (`dy_finnegans_addons`) — Don Yeyo S.A.

Sistema web interno (**Don Yeyo Tools** en escritorio y **Tools** en vista móvil, con diseño adaptable, sin footer y tokens de contraste en modo claro/oscuro) que integra consultas al ERP Finnegans con servicios externos (ARBA, ARCA) y notificaciones corporativas.

> **Documentación funcional y operativa:**
> - Paso a paso para usuarios finales: [manual_de_usuario_cot.md](./manual_de_usuario_cot.md).
> - Guía de despliegue y rollback en AWS EC2 + Docker: [DEPLOY_AWS_DOCKER.md](./DEPLOY_AWS_DOCKER.md).

## Stack Tecnológico

- **Frontend**: React 19 + Vite (PWA instalable con `vite-plugin-pwa`, Montserrat, CSS Variables, Glassmorphism, Dark/Light mode, MSAL Microsoft 365)
- **Backend**: Node.js + Express 5 (soporte dual: servidor local + Netlify Functions & Background Functions)
- **Integraciones**: Finnegans ERP API (OAuth2), Finnegans GO PDF (con fallback PDF local vía PDFKit), ARBA COT (`playwright-core` local con Chrome o serverless en Netlify mediante `@sparticuz/chromium-min` + `@netlify/blobs`), Email SMTP (Nodemailer)

## Funcionalidades

### Regeneración de COT (Asistente de 3 Pasos)
Cuando un camión deja de estar disponible (avería mecánica, falla en cámara de frío, etc.) y es necesario trasladar la mercadería en otro vehículo, el módulo permite:

1. **Búsqueda de Viaje y Selección de Remitos (dos modalidades)**:
   - **Por Número de Remito (por defecto)**: Enfoca automáticamente el campo de número de remito al iniciar el paso (admite número corto ej. `00500066`, punto de venta `0005-00500066`, completo `R-0005-00500066` o interno `REMVTA - 181414`), recupera automáticamente la Hoja de Ruta asociada y lista todos sus remitos (preseleccionando el buscado).
   - **Por Viajes Vigentes (alternativa con acordeón)**: Permite alternar al listado de Hojas de Ruta vigentes de hasta los últimos 5 días, expandir cualquiera para ver sus remitos y seleccionarlos.
   - Ambas modalidades incluyen filtro instantáneo en el cliente (por número de remito, documento interno, cliente, condición de pago, CAE o importe), acción de **Marcar / Desmarcar todos** y botón para **abrir cada remito en PDF**.
2. **Configuración de Vehículo y Transportista**:
   - Solicita los datos obligatorios del nuevo vehículo y transportista (razón social, CUIT de 11 dígitos, patente camión, patente acoplado opcional, fecha y hora de partida) con validaciones estrictas. La fecha y hora de partida se presetean automáticamente sumando `VITE_DEFAULT_DEPARTURE_OFFSET_HOURS` horas sobre la hora actual (por defecto `3` horas, contemplando cruce de medianoche), y esos valores son los que Playwright ingresa en el formulario web de ARBA. Además, los campos de patente de camión y acoplado recuerdan las últimas patentes usadas en el dispositivo y las sugieren nativamente mediante `<datalist>`.
   - Permite activar/desactivar el flag de **simulación de interacción humana** (pausas variables, movimiento de cursor, tipeo con errores y autocorrección).
   - Muestra debajo la grilla con los remitos seleccionados en el paso anterior y permite abrir cada PDF antes de confirmar.
3. **Ejecución en Segundo Plano (o Modo Supervisor), Logs, Cancelación y Reintento**:
   - Ejecuta la automatización vía `/api/jobs` en el worker persistente mostrando en vivo una **barra de progreso** (estado general, porcentaje, `procesados / total`, exitosos, fallidos), la **tabla de resultados individuales por remito** (`Pendiente`, `Procesando`, `Exitoso`, `Error`, `Cancelado`, `Omitido`, `Requiere verificación`), recuperación automática del lote al recargar el navegador, **botón `Cancelar Proceso`** cooperativo y **botón `Reintentar pendientes / fallidos`** al finalizar con incidencias.
   - Incorpora un panel desplegable **`Ver log detallado`** (cerrado por defecto, scroll interno monoespaciado, niveles `INFO` / `SUCCESS` / `WARNING` / `ERROR`, auto-scroll respetando navegación manual) y un botón **`Copiar log completo`** que copia al portapapeles el informe enriquecido (HTML inline para email/mensajería + texto plano) con `jobId`, fechas, totales, resultados y log cronológico completo sin exponer secretos.
   - En Modo Supervisor (`ARBA_PLAYWRIGHT_SUPERVISOR_MODE=true`), puede activarse `ARBA_SUPERVISOR_KEEP_OPEN=true` para dejar el navegador abierto sin cierre automático al finalizar e inspeccionar visualmente el formulario completo.
   - Prepara y normaliza los ítems del remito resolviendo el **código ARBA de 6 dígitos** desde `USR_ViewApiCOTMasivo` (`CODIGO_UNICO_PRODUCTO`) o desde `GET /api/producto/{codigo}` (`CodigoMercosur` sin puntos) con caché en memoria (`FINNEGANS_PRODUCTOS_CACHE_TTL_MIN`). Si `ARBA_AGRUPAR_PRODUCTOS_SIEMPRE=true`, consulta `ProductoFamiliaCodigo` y consolida **siempre** todos los ítems por rubro/familia (aun con <= 30 ítems) para acelerar la carga en ARBA; si está en `false`, aplica el **agrupamiento escalonado por familia** únicamente al superar `ARBA_MAX_PRODUCTOS_TABLA` (`30` filas en `PrepareProducto.do`) mediante las reglas configurables de `ARBA_AGRUPAMIENTO_FAMILIAS_JSON` (`PAS` -> `190220 PASTAS FRESCAS`, `HOJ` -> `210690 TAPAS Y PASCUALINAS`, `PAN`/`FIE` -> `210690 PANIFICADOS/TORTILLAS`, `DER` -> `210690 VAINILLAS/PIONONOS`).
   - Resuelve el domicilio de entrega (`Tipo: 2`) desde `GET /api/cliente/{codigo}` + `GET /api/localidad/{codigo}` con tabla de mapeo de las 24 provincias Finnegans -> ARBA, separando calle y altura, y automatiza en ARBA la carga completa de destinatario, todos los ítems de productos, la documentación respaldatoria (`REMITO R`, prefijo/número, fecha e importe) y el avance hasta `PreConfirmacion.do` (y confirmación definitiva si `ARBA_FINAL_CONFIRM_ENABLED=true`, aguardando la transición real hacia `SaveCodigo.do`). Para lotes de múltiples remitos, reutiliza la sesión iniciada volviendo a `#cmenu > li:nth-child(1) > a` (con recuperación automática vía SSO si la sesión caducó), sincroniza la carga real de DOM/scripts/AJAX en cada pantalla, registra cualquier diálogo JS nativo en el log y cierra sesión limpiamente al finalizar.
   - Al finalizar (o al cancelar), genera y envía un **email HTML con el resumen completo** (incluyendo el punto de cancelación y detalle de remitos procesados/cancelados/omitidos) junto con un **archivo `.txt` adjunto con el log completo generado en memoria** (sin uso de disco local, compatible con despliegues serverless) a las casillas configuradas en `ALERTA_EMAIL_DESTINO` y al operador corporativo logueado.

## Arquitectura Desacoplada (Frontend Netlify + Backend Persistente API/Worker + MySQL)

La solución soporta un **backend persistente independiente (API + Worker Playwright)** sobre **MySQL 5.6+** (esquema independiente `dy_cot_automation`) para ejecutar lotes de 30+ remitos sin el límite de 15 minutos de Netlify Background Functions:

- **API (`server/index.js` + `server/routes/jobs.js`)**: crea trabajos en estado `pending`, valida duplicados activos, consulta progreso/resultados individuales, entrega logs cronológicos paginados (`/api/jobs/:jobId/logs`), solicita cancelación cooperativa (`/api/jobs/:jobId/cancel`) y reintenta solo ítems elegibles (`/api/jobs/:jobId/retry`). Protegida con JWT Microsoft Entra ID, CORS restringido (`CORS_ALLOWED_ORIGINS`) y verificación de propietario/admin (`COT_ADMIN_EMAILS`).
- **Worker (`server/worker/index.js` + `server/worker/cotWorker.js`)**: proceso persistente desacoplado que recupera trabajos huérfanos al iniciar (sin re-ejecutar remitos previos para evitar duplicación de COT), mantiene *heartbeat* periódico, recicla pestañas del navegador cada `ARBA_RECYCLE_PAGE_EVERY` remitos para contener memoria RAM, aplica timeout individual (`ARBA_REMITO_TIMEOUT_MS`), aborta operaciones Finnegans/Playwright mediante `AbortController` ante cancelación y garantiza el cierre sin procesos Chromium huérfanos (`forceCloseBrowser`).
- **Compatibilidad heredada (Netlify)**: se mantienen `server/functions/` y `/api/cot/*` como compatibilidad transitoria durante la migración.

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
| `FINNEGANS_COT_MASIVO_REPORT` | Reporte de cabecera y detalle COT (incluye código ARBA por producto) | `USR_ViewApiCOTMasivo` |
| `FINNEGANS_DETALLE_TX_REPORT` | Reporte de identificación de transacción | `DETALLEXTRANSACCION` |
| `FINNEGANS_PRODUCTOS_CACHE_TTL_MIN` | TTL en minutos del caché en memoria para códigos ARBA y fichas de productos | `120` |
| `FINNEGANS_TOKEN_TTL_MIN` | TTL en minutos del token OAuth2 de Finnegans en memoria (con refresh automático ante HTTP `401`) | `20` |
| `FINNEGANS_PRODUCTOS_CONCURRENCY` | Concurrencia máxima para consultar `GET /api/producto/{codigo}` al resolver familias (> límite ARBA) | `6` |
| `FG_PDF_AUTH`, `FG_PDF_AUTH_CLIENTID`, `FG_PDF_AUTH_CLIENTSECRET`, `FG_REPORT_ID`, `FG_PDF` | Endpoints y credenciales de Finnegans GO PDF | `https://go.finneg.com/...` |
| `ARBA_COT_USER` / `ARBA_COT_PASSWORD` / `ARBA_CUIT_EMPRESA` | Credenciales y CUIT para ARBA COT | `30643380265` |
| `ARBA_COT_URL` | URL de presentación directa HTTP COT | `https://cot.test.arba.gov.ar/...` |
| `ARBA_COT_MODE` | Modo de ejecución (`PLAYWRIGHT` o `HTTP_TXT`) | `PLAYWRIGHT` |
| `ARBA_FINAL_CONFIRM_ENABLED` | `true` ejecuta el clic final en `PreConfirmacion.do` emitiendo COT real; `false` detiene en resumen para pruebas seguras | `true` |
| `ARBA_DOC_TIPO_COMPROBANTE` | Tipo de comprobante por defecto en Documentación Respaldatoria | `REMITO R` |
| `ARBA_PLAYWRIGHT_SUPERVISOR_MODE` | `true` abre el navegador visible para auditar clics; `false` ejecuta en segundo plano | `false` |
| `ARBA_SUPERVISOR_KEEP_OPEN` | `true` deja abierto el navegador al finalizar en Modo Supervisor para inspección manual (sin cierre automático) | `false` |
| `ARBA_SUPERVISOR_MAX_ITEMS` | Cantidad máxima de ítems de producto a cargar en Modo Supervisor (`0` = todos los ítems del remito) | `0` |
| `ARBA_MAX_PRODUCTOS_TABLA` | Máximo de filas admitido por la grilla de productos de ARBA (`PrepareProducto.do`) | `30` |
| `ARBA_PRODUCTO_AGREGAR_RETRIES` | Reintentos automáticos al presionar `botonAgregar` en `PrepareProducto.do` si la fila siguiente no se habilita de inmediato | `2` |
| `ARBA_PRODUCTO_DESC_TIMEOUT_MS`, `ARBA_PRODUCTO_DESC_RETRIES`, `ARBA_PRODUCTO_RETRY_DELAY_MS` | Timeout (ms) esperando `#descProducto{idx}`, cantidad de reintentos y pausa (ms) antes de recuperar vía `#eliminar{idx}` | `10000`, `3`, `2000` |
| `ARBA_AGRUPAR_PRODUCTOS_EXCEDENTE` | `true` activa el agrupamiento escalonado por familia de producto sí y solo sí el remito supera `ARBA_MAX_PRODUCTOS_TABLA` | `true` |
| `ARBA_AGRUPAR_PRODUCTOS_SIEMPRE` | `true` agrupa **siempre** los ítems por rubro/familia (aun con <= 30 ítems) para acelerar la carga en ARBA | `false` |
| `ARBA_AGRUPAMIENTO_FAMILIAS_JSON` | Array JSON ordenado con las reglas de agrupamiento escalonado (`familias`, `codigoArba`, `descripcion`) | `[{"familias":["PAS"],...}]` |
| `ARBA_JOB_LOG_MAX_LINES` | Tope de líneas del log en memoria adjunto como `.txt` en el correo resumen | `2000` |
| `ARBA_SUPERVISOR_HOLD_OPEN_MS` | Tiempo (ms) que queda abierto el navegador al finalizar en Modo Supervisor (si `ARBA_SUPERVISOR_KEEP_OPEN=false`) | `30000` |
| `ARBA_PLAYWRIGHT_HEADLESS` | Ejecutar navegador en segundo plano (cuando Supervisor es `false`) | `true` |
| `ARBA_PLAYWRIGHT_CHANNEL` | Canal del navegador (`chrome`, `msedge` o vacío) | `chrome` |
| `ARBA_PLAYWRIGHT_TARGET_URL` | URL inicial del trámite en la plataforma web ARBA COT | `https://www.arba.gov.ar/GuiaTramites/...` |
| `ARBA_LOGOUT_URL` | URL directa de cierre de sesión en ARBA COT al finalizar el lote | `https://cot.arba.gov.ar/TransporteBienes/Logout` |
| `ARBA_PLAYWRIGHT_TIMEOUT_MS` | Timeout de navegación Playwright (ms) | `60000` |
| `ARBA_CONFIRM_TIMEOUT_MS` | Timeout dedicado (ms) para esperar la respuesta de `SaveCodigo.do` tras confirmar el COT | `60000` |
| `ARBA_LOCALIDAD_AJAX_RETRIES` | Reintentos automáticos si la recarga AJAX de localidades (`#SEL2...Localidades`) demora | `2` |
| `ARBA_PLAYWRIGHT_LOCALE`, `ARBA_PLAYWRIGHT_ACCEPT_LANGUAGE` | Configuración regional (`es-AR`) y cabecera `Accept-Language` del navegador (Supervisor y Headless) | `es-AR` |
| `ARBA_PLAYWRIGHT_USER_AGENT` | User-Agent opcional explícito (vacío = se genera desde la versión real de Chrome sin `HeadlessChrome`) | _(auto)_ |
| `ARBA_PLAYWRIGHT_VIEWPORT_WIDTH`, `ARBA_PLAYWRIGHT_VIEWPORT_HEIGHT` | Resolución de ventana utilizada en modo headless | `1366`, `900` |
| `ARBA_PLAYWRIGHT_HUMAN_SIMULATION` | Activar pausas, tipeo y corrección humana por defecto | `false` |
| `ARBA_HUMAN_MIN_DELAY_MS`, `ARBA_HUMAN_MAX_DELAY_MS`, `ARBA_HUMAN_ACTION_PAUSE_MS`, `ARBA_HUMAN_TYPO_PROBABILITY` | Parámetros de simulación humana | `60`, `180`, `450`, `0.12` |
| `ARBA_WEB_CUIT`, `ARBA_WEB_CLAVE_CIT` | Credenciales de ingreso web ARBA (CUIT y Clave CIT) | `30643380265`, `...` |
| `ARBA_ORIGEN_PROVINCIA_TEMP`, `ARBA_ORIGEN_PROVINCIA`, `ARBA_ORIGEN_LOCALIDAD_VALUE`, `ARBA_ORIGEN_CALLE`, `ARBA_ORIGEN_NUMERO` | Datos fijos de origen del emisor para el formulario web ARBA | `C`, `B`, `8029`, `Elguea Román`, `552` |
| `ARBA_RECORRIDO_URBANO_LOCALIDAD_VALUE`, `ARBA_RECORRIDO_URBANO_CALLE` | Localidad (`#SEL2recorridoUrbanoLocalidad`) y calle del recorrido urbano en ARBA | `8029`, `Elguea Román` |
| `ARBA_ITEM_UNIDAD_MEDIDA_DEFAULT`, `ARBA_ITEM_UNIDAD_MEDIDA_PROPIA_DEFAULT` | Valores por defecto de unidad de medida ARBA (`3`) y propia (`Unidades`) para carga de productos | `3`, `Unidades` |
| `ARBA_SEL_*` | Selectores DOM configurables para cada paso de la web de ARBA (`ARBA_SEL_INICIAR_TRAMITE`, `ARBA_SEL_DESTINATARIO_*`, `ARBA_SEL_ITEM_*`, etc.) | `#CUIT`, `#auxDestinatarioCuit`, ... |
| `ALERTA_SMTP_HOST`, `ALERTA_SMTP_PORT`, `ALERTA_SMTP_SECURE`, `ALERTA_SMTP_USER`, `ALERTA_SMTP_PASSWORD` | Configuración del servidor SMTP | `smtp-mail.outlook.com` |
| `ALERTA_SMTP_TLS_MIN_VERSION`, `ALERTA_SMTP_TLS_MAX_VERSION`, `ALERTA_SMTP_TIMEOUT_MS` | Versión TLS (evita timeout de handshake STARTTLS) y timeout SMTP (ms) | `TLSv1.2`, `TLSv1.2`, `20000` |
| `ALERTA_SMTP_NAME`, `ALERTA_EMAIL_REMITENTE`, `ALERTA_EMAIL_DESTINO`, `ALERTA_SMTP_SUBJECT` | Remitente, destinatarios (coma) y asunto | `admin@donyeyo.com.ar` |
| `JOB_STORE_DRIVER`, `NETLIFY_BLOBS_COT_STORE` | Driver de estado (`memory`/`netlify-blobs`; vacío = auto) y nombre del store en Netlify Blobs | _(auto)_ / `cot-jobs` |
| `INTERNAL_WORKER_SECRET` | Secreto compartido para autenticar llamadas a `/.netlify/functions/cot-worker-background` | _(64 chars hex)_ |
| `NETLIFY_WORKER_BASE_URL`, `NETLIFY_WORKER_DISPATCH_TIMEOUT_MS` | URL base opcional y timeout de despacho (ms) de la Background Function | _(auto)_ / `15000` |
| `COT_JOB_PROGRESS_PERSIST_MS`, `COT_JOB_CANCEL_POLL_MS`, `COT_JOB_RETENTION_MS` | Throttling de escritura de progreso, polling de cancelación en worker y retención en memoria (ms) | `1500`, `1500`, `7200000` |
| `ARBA_PLAYWRIGHT_SERVERLESS`, `ARBA_CHROMIUM_PACK_URL`, `ARBA_BLOCK_NON_ESSENTIAL_ASSETS` | Chromium serverless (`@sparticuz/chromium-min`), URL del pack `.tar` y bloqueo de assets no esenciales | `false`, `.../v158.0.0-pack.x64.tar`, `false` (local) / `true` (Netlify) |
| `COT_JOB_STORE_DRIVER` | Driver para `/api/jobs` y worker (`mysql` o `memory`; vacío = `mysql` si `COT_DB_HOST` tiene valor) | `mysql` |
| `COT_DB_HOST`, `COT_DB_PORT`, `COT_DB_NAME`, `COT_DB_USER`, `COT_DB_PASSWORD` | Conexión al esquema dedicado MySQL (`dy_cot_automation`) | `donyeyo-mysql-prod`, `3306`, `dy_cot_automation` |
| `COT_WORKER_ID`, `COT_WORKER_POLL_MS`, `COT_WORKER_HEARTBEAT_MS`, `COT_WORKER_CANCEL_POLL_MS`, `COT_JOB_STALE_MS` | Identificador, polling de cola, heartbeat, polling de cancelación y umbral stale (ms) | `worker-1`, `2000`, `10000`, `1000`, `90000` |
| `ARBA_REMITO_TIMEOUT_MS`, `ARBA_RECYCLE_PAGE_EVERY` | Timeout individual por remito (ms) y reciclado periódico de pestaña Chromium | `300000`, `5` |
| `CORS_ALLOWED_ORIGINS`, `COT_ADMIN_EMAILS` | Orígenes CORS autorizados y lista de emails administradores de jobs (coma) | `https://dy-cot.netlify.app` |

#### Client (`client/.env`)

| Variable | Descripción | Ejemplo |
|---|---|---|
| `VITE_API_URL` | URL base del backend | `http://localhost:5000/api` |
| `VITE_AZURE_AD_CLIENT_ID` | Client ID de Entra ID para MSAL | `0d162b93-...` |
| `VITE_AZURE_AD_TENANT_ID` | Tenant ID de Entra ID para MSAL | `fd8a7e94-...` |
| `VITE_DEV_AUTH_BYPASS` | Solicita bypass local en modo `DEV` (validado en backend) | `false` |
| `VITE_DEFAULT_COT_DAYS` | Días por defecto para el listado alternativo de viajes vigentes (1 a 5) | `5` |
| `VITE_DEFAULT_DEPARTURE_OFFSET_HOURS` | Horas a sumar sobre la hora actual para presetear Fecha y Hora de Partida en Paso 2 | `3` |
| `VITE_JOB_POLL_INTERVAL_MS` | Intervalo (ms) para consultar el estado del lote COT (recomendado `2500` en Netlify para ahorrar créditos) | `2500` |
| `VITE_DEFAULT_HUMAN_SIMULATION` | Estado inicial del switch de simulación humana (`true` / `false`) | `false` |
| `VITE_PWA_NAME`, `VITE_PWA_SHORT_NAME`, `VITE_PWA_DESCRIPTION` | Nombre completo, nombre corto y descripción del manifiesto PWA (`manifest.webmanifest`) | `Don Yeyo Tools`, `Tools` |

### Ejecución

```bash
# Iniciar server + client en paralelo (cuando driver=memory en local, la API levanta un worker embebido automáticamente)
npm run dev

# Solo server (o API standalone; con COT_INLINE_WORKER=false no inicia worker embebido)
npm run server

# Solo client
npm run client

# Solo worker persistente COT (en terminal separada o contenedor dedicado cuando COT_JOB_STORE_DRIVER=mysql)
npm run worker

# Levantar stack productivo con Docker Compose (API + Worker Playwright; agregar --profile tunnel para Cloudflare Tunnel)
docker compose up -d --build

# Validación completa pre-commit (lint + tests + build + anti-secretos)
npm run precommit

# Suites individuales de prueba
npm run test:unit
npm run test:integration
npm run test:cancel
```

## Estructura del Proyecto

```
dy_finnegans_addons/
├── package.json
├── netlify.toml
├── docker-compose.yml                   # Orquestación cot-api + cot-worker (+ perfil tunnel)
├── Dockerfile.api                       # Imagen Node.js ligera para API Express
├── Dockerfile.worker                    # Imagen Node.js + Chromium oficial de playwright-core
├── DEPLOY_AWS_DOCKER.md                 # Guía de despliegue, monitoreo y rollback en AWS EC2
├── .dockerignore
├── .gitignore
├── README.md
├── client/                              # Frontend (React + Vite)
│   └── src/
│       ├── components/                  # Layout, Header, Drawer, Modal, Button, FormElements, JobLogPanel
│       ├── config/                      # ThemeContext, AuthContext, msal
│       ├── pages/                       # Dashboard, Settings, cot/RegeneracionCOT
│       ├── services/                    # api.js (Axios + FinnegansService + JobsService + CotService)
│       └── utils/                       # jobLogReport.js (informe HTML/texto y Clipboard API)
└── server/                              # Backend (Express + Worker Playwright)
    ├── docker.env.template              # Plantilla de variables para despliegue Docker en AWS EC2
    ├── db/                              # schema.sql (MySQL 5.6+) y mysqlPool.js
    ├── repositories/                    # jobRepository.js (MemoryJobRepository + MysqlJobRepository)
    ├── worker/                          # index.js + cotWorker.js (ejecución secuencial y cancelación cooperativa)
    ├── functions/
    │   ├── netlify-handler.js           # Entrypoint Functions v2 API Express (comparte server/node_modules)
    │   └── cot-worker-background.js     # Background Function v2 (15 min) para Playwright COT
    ├── netlify-handler.js               # Adapter Web Request/Response + Lambda -> Express
    ├── netlify-cot-worker.js            # Lógica autenticada del Background Worker COT
    ├── middleware/                      # authMiddleware (JWKS Microsoft + COT_AUTHORIZED_EMAILS)
    ├── controllers/                     # finnegansController, jobsController, cotController, systemController
    ├── routes/                          # finnegans, jobs, cot, system
    └── services/                        # finnegansService, arbaService, arbaPlaywrightService, jobStoreService, mailerService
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
- `GET /api/finnegans/transportistas/:codigo` — Detalle y CUIT real (`IdentificacionTributariaNumero` sin guiones) de un transportista/proveedor
- `GET /api/finnegans/hojas-ruta/rango?dias=X` — Hojas de ruta por rango de días
- `GET /api/finnegans/hojas-ruta/:id/remitos` — Remitos vinculados a una hoja de ruta

### Trabajos Persistentes `/api/jobs` y Healthcheck (requiere JWT + `COT_AUTHORIZED_EMAILS`)
- `GET /api/health` — Salud de la API y conectividad MySQL (público para Docker/proxy healthcheck)
- `POST /api/jobs` — Crea un trabajo `pending` en BD para ser tomado por el worker (bloquea duplicados activos con `409`)
- `GET /api/jobs` — Lista trabajos recientes del usuario (o todos si figura en `COT_ADMIN_EMAILS`)
- `GET /api/jobs/:jobId` — Estado, métricas y resultados individuales por remito
- `GET /api/jobs/:jobId/logs?afterId=0&limit=500` — Logs cronológicos incrementales persistidos en BD
- `POST /api/jobs/:jobId/cancel` — Cancela de forma real y cooperativa (cierra Playwright y marca pendientes como `skipped`)
- `POST /api/jobs/:jobId/retry` — Genera un nuevo trabajo solo con los remitos fallidos/cancelados elegibles

### COT Legado (Netlify Background Functions)
- `POST /api/cot/regenerar-lote` — Inicia el proceso cíclico en segundo plano (Playwright + resumen por email) y devuelve `jobId`
- `POST /api/cot/regenerar-lote/:jobId/cancelar` — Cancela inmediatamente un proceso en ejecución y envía el resumen por email
- `GET /api/cot/regenerar-lote/:jobId` — Consulta el progreso en tiempo real y resultados acumulados del lote
- `POST /api/cot/preview` — Vista previa del archivo TXT COT
- `POST /api/cot/regenerar` — Envío individual directo a ARBA

## Licencia

Uso interno — Don Yeyo S.A.
