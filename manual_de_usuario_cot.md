<style>
@page { size: A4; margin: 12mm 15mm; }
body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; font-size: 9.5pt; line-height: 1.38; color: #1e293b; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
h1 { font-size: 16pt; color: #0f172a; margin: 0 0 3px 0; border-bottom: 2px solid #dc2626; padding-bottom: 4px; }
h2 { font-size: 12pt; color: #0f172a; margin: 10px 0 5px 0; border-bottom: 1px solid #e2e8f0; padding-bottom: 3px; break-after: avoid; page-break-after: avoid; }
h3 { font-size: 10.2pt; color: #1e293b; margin: 7px 0 3px 0; break-after: avoid; page-break-after: avoid; }
p { margin: 3px 0 5px 0; }
ul, ol { margin: 3px 0 5px 0; padding-left: 18px; }
li { margin-bottom: 2px; }
code { background: #f1f5f9; padding: 1px 4px; border-radius: 3px; font-size: 8.6pt; color: #0f172a; }
.subtitle { font-size: 9.2pt; color: #475569; margin: 0 0 6px 0; font-weight: 600; }
.page-break { page-break-before: always; break-before: page; height: 0; margin: 0; padding: 0; }
.note-box { background: #f0f9ff; border-left: 4px solid #0284c7; padding: 6px 10px; border-radius: 0 6px 6px 0; margin: 4px 0 8px 0; font-size: 8.9pt; break-inside: avoid; page-break-inside: avoid; }
.pwa-grid { display: flex; gap: 12px; margin: 5px 0 5px 0; break-inside: avoid; page-break-inside: avoid; }
.pwa-card { flex: 1; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 7px 10px; font-size: 8.7pt; }
.pwa-card h3 { margin: 0 0 4px 0; font-size: 9.5pt; color: #0f172a; border-bottom: 1px solid #e2e8f0; padding-bottom: 2px; }
.pwa-pc { font-size: 8.7pt; color: #334155; margin: 3px 0 6px 0; }
.step-split { display: flex; gap: 18px; align-items: flex-start; break-inside: avoid; page-break-inside: avoid; margin: 8px 0 12px 0; }
.step-text { flex: 1; }
.step-phone { flex: 0 0 auto; text-align: center; }
.phone-pair { display: flex; justify-content: center; gap: 28px; break-inside: avoid; page-break-inside: avoid; margin: 8px 0 12px 0; }
.phone-trio { display: flex; justify-content: center; gap: 16px; break-inside: avoid; page-break-inside: avoid; margin: 8px 0 12px 0; }
.phone-item { text-align: center; }
.phone-img { height: auto; border-radius: 12px; border: 1.5px solid #cbd5e1; box-shadow: 0 3px 10px rgba(15,23,42,0.12); display: block; margin: 0 auto; }
.caption { font-size: 8.2pt; color: #475569; margin: 5px auto 0 auto; font-style: italic; line-height: 1.25; max-width: 190px; }
.faq-list { margin-top: 6px; }
.faq-item { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 7px 10px; margin-bottom: 7px; break-inside: avoid; page-break-inside: avoid; font-size: 9.2pt; }
.faq-q { font-weight: 700; color: #0f172a; margin-bottom: 2px; }
</style>

# Manual de Usuario — Don Yeyo Tools (Regeneración de COT)
<p class="subtitle">Don Yeyo S.A. · Guía práctica multi-dispositivo (v1.0)</p>

<div class="note-box">
  <strong>Nota sobre las capturas de pantalla:</strong> Todas las imágenes de este manual corresponden a la <strong>versión móvil (celular)</strong>. Sin embargo, <strong>Don Yeyo Tools</strong> cuenta con un diseño adaptable (<em>responsivo</em>) que se ajusta automáticamente a cada pantalla, por lo que podés usarla con las mismas funciones desde <strong>celulares, tablets, notebooks o PCs de escritorio</strong>.
</div>

## 1. ¿Para qué sirve esta herramienta?

**Don Yeyo Tools** automatiza la **regeneración masiva de Códigos de Operación de Traslado (COT)** en el portal de ARBA ante imprevistos logísticos (rotura mecánica, falla de frío, cambio de chofer o reasignación de camión). Lo que antes requería cargar remito por remito en ARBA ahora se resuelve en **3 pasos simples** ingresando a: **https://dy-cot.netlify.app/**.

## 2. Cómo instalar Don Yeyo Tools como App en tu celular (Android y iOS)

**Don Yeyo Tools** funciona como una **Aplicación Web Progresiva (PWA)**: se abre en pantalla completa como una app tradicional, no requiere descargas pesadas desde la tienda y se actualiza sola.

<div class="pwa-grid">
  <div class="pwa-card">
    <h3>En Android (Google Chrome o Edge)</h3>
    <ol>
      <li>Abrí <code>https://dy-cot.netlify.app/</code> en <strong>Chrome</strong> o <strong>Edge</strong>.</li>
      <li>Tocá el menú de los <strong>tres puntos (<code>⋮</code>)</strong> arriba a la derecha.</li>
      <li>Elegí <strong>"Instalar aplicación"</strong> o <strong>"Agregar a la pantalla principal"</strong>.</li>
      <li>Confirmá con <strong>"Instalar"</strong> y el ícono aparecerá en tu inicio.</li>
    </ol>
  </div>
  <div class="pwa-card">
    <h3>En iPhone / iPad — iOS (Safari)</h3>
    <ol>
      <li>Abrí <code>https://dy-cot.netlify.app/</code> desde <strong>Safari</strong> <em>(requisito de iOS)</em>.</li>
      <li>Tocá el botón <strong>Compartir</strong> (cuadrado con flecha hacia arriba, abajo).</li>
      <li>Deslizá hacia abajo y elegí <strong>"Agregar a inicio"</strong>.</li>
      <li>Verificá el nombre y tocá <strong>"Agregar"</strong> arriba a la derecha.</li>
    </ol>
  </div>
</div>

<p class="pwa-pc"><strong>En PC, Notebook o Tablet:</strong> Podés usarla directo desde cualquier navegador web o instalarla como acceso directo desde el ícono de instalación en la barra de direcciones de Chrome/Edge.</p>

## 3. Inicio de sesión y navegación principal

<div class="step-split">
  <div class="step-text">
    <p>Al abrir <strong>Don Yeyo Tools</strong> desde el ícono instalado o desde el navegador:</p>
    <ol>
      <li>Tocá <strong>"Inicia sesión con Microsoft"</strong> e ingresá con tu cuenta corporativa <code>@donyeyo.com.ar</code>.</li>
      <li>El acceso está habilitado únicamente para usuarios autorizados del equipo.</li>
      <li>Si ya iniciaste sesión recientemente en ese dispositivo, el sistema ingresa automáticamente.</li>
      <li>En la esquina superior derecha podés alternar entre <strong>Modo Claro</strong> y <strong>Modo Oscuro</strong> desde el primer momento.</li>
    </ol>
  </div>
  <div class="step-phone">
    <img class="phone-img" src="assets/mobile_screenshots/00.jpeg" width="160" alt="Pantalla de inicio de sesión con Microsoft">
    <div class="caption">Inicio de sesión corporativo con Microsoft 365.</div>
  </div>
</div>

<div class="page-break"></div>

<p>Una vez dentro accedés al <strong>Tablero principal (Dashboard)</strong>, donde ves tus iniciales arriba a la derecha y las herramientas disponibles. Tocá la tarjeta <strong>"Regeneración de COT"</strong> para empezar, o desplegá el botón de menú (<strong><code>☰</code></strong>) arriba a la izquierda para moverte entre <strong>Dashboard</strong>, <strong>Regeneración de COT</strong> y <strong>Configuración</strong>.</p>

<div class="phone-pair">
  <div class="phone-item">
    <img class="phone-img" src="assets/mobile_screenshots/01.jpeg" width="172" alt="Tablero principal de Don Yeyo Tools">
    <div class="caption">Tablero principal con acceso a Regeneración de COT.</div>
  </div>
  <div class="phone-item">
    <img class="phone-img" src="assets/mobile_screenshots/02.jpeg" width="172" alt="Menú lateral de navegación">
    <div class="caption">Menú lateral para cambiar de sección en cualquier momento.</div>
  </div>
</div>

## 4. Paso 1: Buscar el viaje y elegir los remitos

<div class="step-split">
  <div class="step-text">
    <p>El asistente superior guía el proceso en <strong>3 etapas</strong> (<code>1 Buscar Remito · 2 Vehículo · 3 Regenerar</code>). Tenés dos pestañas para localizar los remitos:</p>
    <ul>
      <li><strong>Modalidad A — "Por Nro. Remito"</strong> <em>(por defecto)</em>: el cursor ya queda listo para escribir cualquier remito afectado en los 4 formatos admitidos:
        <ul>
          <li>Número corto: <code>00500066</code></li>
          <li>Punto de venta y número: <code>0005-00500066</code></li>
          <li>Comprobante completo: <code>R-0005-00500066</code></li>
          <li>Número interno Finnegans: <code>REMVTA - 181414</code></li>
        </ul>
        Luego tocá <strong>"Buscar Viaje"</strong>.
      </li>
      <li><strong>Modalidad B — "Viajes (5 días)"</strong>: lista las Hojas de Ruta recientes en formato desplegable (con filtro de días) para elegir sin tipear.</li>
    </ul>
  </div>
  <div class="step-phone">
    <img class="phone-img" src="assets/mobile_screenshots/03.jpeg" width="172" alt="Paso 1: Búsqueda por número de remito o viajes recientes">
    <div class="caption">Paso 1: Búsqueda rápida por remito o viajes recientes.</div>
  </div>
</div>

<div class="page-break"></div>

<h3>Resultado de la búsqueda y filtro rápido</h3>

<div class="step-split">
  <div class="step-text">
    <p>Al tocar <strong>"Buscar Viaje"</strong>, el sistema consulta Finnegans, identifica automáticamente la <strong>Hoja de Ruta</strong> completa y muestra sus datos principales:</p>
    <ul>
      <li>Número de Hoja de Ruta, fecha y estado (por ejemplo, <code>KM CERRADOS</code>).</li>
      <li>Viaje, transportista actual, patente actual y chofer asignado.</li>
    </ul>
    <p>Justo debajo contás con un buscador interno para filtrar al instante por <strong>Nro. de Remito, Cliente o Documento</strong>, junto al contador en tiempo real de remitos seleccionados (ej. <code>1 DE 27 SELECCIONADOS</code>).</p>
  </div>
  <div class="step-phone">
    <img class="phone-img" src="assets/mobile_screenshots/04.jpeg" width="190" alt="Resultado de búsqueda: detalle de Hoja de Ruta y filtro rápido">
    <div class="caption">Hoja de Ruta recuperada desde Finnegans con filtro y contador.</div>
  </div>
</div>

<h3>Selección de remitos y avance al Paso 2</h3>

<div class="step-split">
  <div class="step-text">
    <p>Debajo de la cabecera se despliegan todos los remitos incluidos en el viaje:</p>
    <ul>
      <li>El remito que buscaste aparece resaltado y preseleccionado automáticamente con la etiqueta <strong><code>BUSCADO</code></strong>.</li>
      <li>Podés tildar o destildar uno, varios o todos los remitos del viaje según necesites.</li>
      <li>En cada fila podés abrir el <strong>PDF oficial</strong> del comprobante para verificarlo antes de procesar.</li>
      <li>Cuando termines de elegir, tocá el botón inferior <strong>"Siguiente (N) →"</strong>.</li>
    </ul>
  </div>
  <div class="step-phone">
    <img class="phone-img" src="assets/mobile_screenshots/05.jpeg" width="190" alt="Listado de remitos con el buscado preseleccionado y botón Siguiente">
    <div class="caption">Remito preseleccionado con etiqueta BUSCADO y botón Siguiente.</div>
  </div>
</div>

<div class="page-break"></div>

## 5. Paso 2: Cargar el nuevo vehículo y transportista

<div class="step-split">
  <div class="step-text">
    <p>En esta segunda etapa cargás los datos del transporte reemplazante que se enviarán a ARBA para todos los remitos seleccionados.</p>
    <ul>
      <li>En la parte superior ves la referencia de la <strong>Hoja de Ruta</strong> con la que estás trabajando.</li>
      <li>Si necesitás agregar o quitar algún remito, tocá el enlace <strong><code>← Volver a Selección</code></strong> sin perder tu búsqueda.</li>
      <li>Completá los campos obligatorios marcados con asterisco (<code>*</code>) antes de continuar.</li>
    </ul>
  </div>
  <div class="step-phone">
    <img class="phone-img" src="assets/mobile_screenshots/06.jpeg" width="182" alt="Paso 2: Formulario de datos de vehículo y transportista">
    <div class="caption">Formulario del Paso 2 para definir transporte y patente.</div>
  </div>
</div>

<div class="step-split">
  <div class="step-text">
    <h3>Selección de Transportista y CUIT automático</h3>
    <ul>
      <li>Al tocar el campo <strong>Transportista</strong>, se abre un desplegable filtrable con el listado oficial del ERP y el CUIT entre paréntesis.</li>
      <li>Al elegir uno, el campo <strong>CUIT Transportista (11 dígitos)</strong> sin guiones se completa automáticamente.</li>
      <li>También funciona a la inversa: si escribís el CUIT manualmente, el sistema busca el transportista coincidente.</li>
    </ul>
  </div>
  <div class="step-phone">
    <img class="phone-img" src="assets/mobile_screenshots/07.jpeg" width="182" alt="Selector desplegable de transportistas con CUIT">
    <div class="caption">Selector filtrable de transportistas con CUIT de 11 dígitos.</div>
  </div>
</div>

<div class="page-break"></div>

<div class="step-split">
  <div class="step-text">
    <h3>Patentes, horario, simulación y revisión</h3>
    <ul>
      <li><strong>Patente Camión (<em>obligatorio</em>) y Acoplado (<em>opcional</em>):</strong> ingresá 6 o 7 caracteres sin espacios ni guiones (ej. <code>AE435IL</code>). Las patentes usadas <strong>quedan recordadas en tu dispositivo</strong> como sugerencias.</li>
      <li><strong>Fecha y Hora de Partida (<code>HHmm</code>):</strong> se completan automáticamente <strong>3 horas hacia adelante</strong> y podés editarlas libremente.</li>
      <li><strong>Comportamiento del Bot en Navegador:</strong> la <em>Simulación de interacción humana</em> viene activada por defecto para imitar pausas y tipeo naturales en ARBA.</li>
      <li>Debajo revisás la tabla <strong>REMITOS SELECCIONADOS PARA REGENERAR</strong> y tocás el botón rojo <strong>"Confirmar y Regenerar (N)"</strong>.</li>
    </ul>
  </div>
  <div class="step-phone">
    <img class="phone-img" src="assets/mobile_screenshots/08.jpeg" width="190" alt="Patentes, horario de partida, simulación humana y resumen de remitos">
    <div class="caption">Patentes sugeridas, horario de salida, simulación humana y resumen.</div>
  </div>
</div>

<div class="step-split">
  <div class="step-text">
    <h3>Confirmación final antes de enviar</h3>
    <p>Al presionar <strong>"Confirmar y Regenerar"</strong>, se abre la ventana <strong>"¿Confirmar Regeneración de COT?"</strong> para evitar envíos por error:</p>
    <ul>
      <li>Muestra cantidad de remitos, Hoja de Ruta, transportista con su CUIT, patente/acoplado, fecha/hora de salida y simulación humana.</li>
      <li>Si todo está correcto, tocá <strong>"Sí, Iniciar Proceso"</strong>; si necesitás corregir un dato, tocá <strong>"Cancelar"</strong>.</li>
    </ul>
  </div>
  <div class="step-phone">
    <img class="phone-img" src="assets/mobile_screenshots/09.jpeg" width="190" alt="Ventana modal de confirmación final">
    <div class="caption">Confirmación final con todos los datos antes de iniciar en ARBA.</div>
  </div>
</div>

<div class="page-break"></div>

## 6. Paso 3: Seguimiento en vivo, cancelación y correo resumen

<div class="step-split">
  <div class="step-text">
    <h3>Ejecución en la nube y cancelación</h3>
    <ul>
      <li>Apenas confirmás, ves el avance por remito, el porcentaje completado y la etapa exacta del portal de ARBA en tiempo real.</li>
      <li><strong>Podés minimizar la app o bloquear el celular:</strong> el proceso corre íntegramente en el servidor en la nube y no depende de tu pantalla ni de tu batería.</li>
      <li>Si un remito supera los <strong>30 renglones permitidos por ARBA</strong>, el sistema agrupa automáticamente los excedentes por familia de producto sin perder cantidades ni documentación respaldatoria (<code>REMITO R</code>).</li>
      <li><strong>Cancelar Proceso:</strong> si detectás algún dato mal cargado mientras corre, tocá el botón rojo para detener de inmediato la cola y enviar aviso de en qué paso frenó.</li>
    </ul>
  </div>
  <div class="step-phone">
    <img class="phone-img" src="assets/mobile_screenshots/10.jpeg" width="182" alt="Paso 3: Barra de progreso en vivo y botón Cancelar Proceso">
    <div class="caption">Progreso en segundo plano con opción de cancelación inmediata.</div>
  </div>
</div>

<div class="step-split">
  <div class="step-text">
    <h3>Proceso finalizado y resumen por email</h3>
    <ul>
      <li>Al terminar, la barra alcanza el <strong>100%</strong> en verde y aparecen las tarjetas de control: <strong>Total Seleccionados</strong>, <strong>Exitosos</strong>, <strong>Con Error</strong> (y cancelados si los hubiera).</li>
      <li>El banner verde <strong>"Resumen enviado por email"</strong> confirma el despacho automático del correo con el detalle completo y el archivo <code>.txt</code> adjunto a las casillas configuradas y a tu cuenta corporativa.</li>
    </ul>
  </div>
  <div class="step-phone">
    <img class="phone-img" src="assets/mobile_screenshots/11.jpeg" width="182" alt="Proceso finalizado al 100% con tarjetas y envío por email">
    <div class="caption">Cierre al 100%, totales finales y correo resumen enviado.</div>
  </div>
</div>

<div class="page-break"></div>

## 7. Personalización: Modo Claro y Modo Oscuro

Podés alternar entre **Modo Claro** y **Modo Oscuro** en cualquier momento ingresando al menú lateral (**`☰`**) → **Configuración** → **Modo de Visualización** (o desde el ícono superior derecho antes de iniciar sesión), ideal para trabajar con poca luz o en horarios nocturnos.

<div class="phone-trio">
  <div class="phone-item">
    <img class="phone-img" src="assets/mobile_screenshots/12.jpeg" width="166" alt="Configuración de Modo Claro y Modo Oscuro">
    <div class="caption">Configuración: selector de Modo Oscuro.</div>
  </div>
  <div class="phone-item">
    <img class="phone-img" src="assets/mobile_screenshots/13.jpeg" width="166" alt="Dashboard en Modo Oscuro">
    <div class="caption">Tablero principal en Modo Oscuro.</div>
  </div>
  <div class="phone-item">
    <img class="phone-img" src="assets/mobile_screenshots/14.jpeg" width="166" alt="Regeneración de COT en Modo Oscuro">
    <div class="caption">Regeneración de COT en Modo Oscuro.</div>
  </div>
</div>

## 8. Preguntas frecuentes y consejos prácticos

<div class="faq-list">
  <div class="faq-item">
    <div class="faq-q">¿Por qué tarda unos segundos al principio cuando arranca la barra de progreso?</div>
    <div>Al iniciar el lote, el servidor en la nube enciende su propio navegador seguro desde cero y se autentica en ARBA antes de cargar el primer remito. Luego avanza etapa por etapa.</div>
  </div>
  <div class="faq-item">
    <div class="faq-q">¿El sistema consume datos o memoria de mi celular?</div>
    <div>No. Todo el navegador que opera con el portal de ARBA corre en el servidor en la nube; tu celular o PC únicamente consulta el progreso actualizado cada pocos segundos.</div>
  </div>
  <div class="faq-item">
    <div class="faq-q">¿Qué pasa si ARBA está lento o tiene demoras a fin de mes?</div>
    <div>La herramienta espera las respuestas reales de las pantallas y selectores de localidades antes de avanzar (reintentando cargas parciales si ARBA demora), pero nunca hace doble clic en la confirmación final para evitar emitir COT duplicados.</div>
  </div>
  <div class="faq-item">
    <div class="faq-q">¿Puedo buscar otro viaje apenas termina un lote?</div>
    <div>Sí. Al pie de la pantalla de resultados podés iniciar una <strong>Nueva Búsqueda</strong> para dejar el asistente listo para otro viaje.</div>
  </div>
</div>
