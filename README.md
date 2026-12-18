# CG Finance S.A.S.

- `index.html` — sitio web institucional (con el botón **Ingresar** en la barra superior).
- Contabilidad y CRM — aplicación autocontenida, protegida con usuario y contraseña. Se abre en `https://cgfinance.co/app` (o desde **Ingresar**).

## Acceso restringido (Vercel)

- `api/login.js`, `api/app.js`, `api/salir.js`, `api/_auth.js`: inicio de sesión y entrega de la app solo a quien tiene sesión válida (cookie firmada, 7 días).
- `api/_app.js`: la aplicación empaquetada (ya no existe como archivo público). Para editarla: `node herramientas/empaquetar-app.js --extraer` (crea `app.html`), modificar y volver a empaquetar con `node herramientas/empaquetar-app.js app.html`.
- `generar-usuario.html`: genera en el navegador la línea de `USUARIOS` (contraseñas cifradas con PBKDF2) y el `SESION_SECRETO`.
- Variables de entorno en Vercel: `USUARIOS` y `SESION_SECRETO`. Si faltan, nadie puede entrar.

## Formulario de contacto

- `api/contacto.js` recibe el formulario del sitio y lo envía por correo con [Resend](https://resend.com) (sin dependencias).
- Variables en Vercel: `RESEND_API_KEY` (obligatoria; sin ella el formulario avisa que use WhatsApp o correo), `CONTACTO_DESTINO` (por defecto `comercial@cgfinance.co`) y `CONTACTO_REMITENTE` (remitente verificado en Resend, p. ej. `CG Finance <contacto@cgfinance.co>`).
- **Propuesta automática:** al enviar el formulario (con la autorización de datos marcada), `api/contacto.js` envía al cliente el portafolio que corresponde (`api/_portafolio_empresas.js` o `_personas.js`, PDF en base64) con el texto de `api/_propuesta.js`, con copia oculta y respuesta a `comercial@`. El aviso a `comercial@` indica si se envió. Los dos textos (empresas y personas naturales) están en `_propuesta.js`; si un portafolio queda con texto vacío, a ese tipo de cliente no se le envía nada.
  - `PROPUESTA_AUTOMATICA`: `prueba` (por defecto: solo a los correos de `PROPUESTA_PRUEBA`, separados por coma), `si` (a todos) o `no`.
  - El remitente (`CONTACTO_REMITENTE`) debe ser una dirección de un dominio verificado en Resend.
- **Bandeja para el CRM:** cada solicitud se guarda en Upstash Redis (integración de Vercel → Storage; variables `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN` o `KV_REST_API_URL`/`KV_REST_API_TOKEN`). `api/leads.js` (solo con sesión) las entrega a la app, que las convierte en contacto, oportunidad e interacción al abrirse o con el botón *Traer solicitudes del formulario*, y luego las borra de la bandeja.
- Imágenes del sitio en `img/` (`hero.jpg`, `carlos.jpg`, `og.jpg`).

## Importar lista de contactos (CSV)

En la app: **Oportunidades → ⇡ Importar lista de contactos (CSV)**. Sirve para registrar en el CRM los portafolios que se envían desde el correo. Solo **agrega** registros (no reemplaza nada, a diferencia de *Importar JSON*) y muestra una vista previa antes de confirmar.

- **Archivo:** UTF-8, separador coma o punto y coma, la primera fila con los títulos (hasta 2.000 filas, máximo 2 MB).
- **Columnas exactas:** `empresa`, `nit`, `contacto`, `cargo`, `correo`, `telefono`, `ciudad`, `servicio`, `fecha_envio`, `asunto`, `nota`. Son obligatorias solo `empresa` y `correo`; las demás pueden ir vacías.
- **`fecha_envio`:** `AAAA-MM-DD` (también se acepta `DD/MM/AAAA`); si va vacía se usa la fecha de hoy.
- **`nit`:** con o sin puntos y guion; se guarda sin el dígito de verificación y la app lo calcula.

Por cada fila:
1. Busca la empresa (por NIT o por nombre normalizado) o la crea.
2. Busca el contacto por correo o lo crea, ligado a la empresa.
3. Usa la oportunidad abierta de la empresa o crea una con el `servicio` de la fila, en etapa *Propuesta enviada*, titulada "Portafolio enviado — {empresa}" (si la oportunidad abierta estaba en *Prospecto*, pasa a *Propuesta enviada*).
4. Agrega una interacción de correo con la fecha y la nota "Portafolio para empresas enviado desde comercial@cgfinance.co. Asunto: {asunto}. {nota}".

No se duplica nada si se importa dos veces la misma fila (misma empresa, correo, fecha de envío y asunto). Las filas con error (sin empresa, correo no válido o fecha no válida) se indican en la vista previa y no se importan.

Por cada contacto nuevo se crea además una tarea "Seguimiento: {empresa} — portafolio enviado" con vencimiento 7 días después de `fecha_envio`, ligada al contacto y a la oportunidad. Si la oportunidad ya tiene una tarea pendiente no se crea otra, y volver a importar el mismo archivo no duplica nada.

## Uso de la app

- **Datos en la nube (todos los equipos):** la contabilidad y el CRM se guardan en Upstash Redis (la misma integración de la bandeja) a través de `api/datos.js`, que exige sesión. Al entrar a `/app` desde el PC, la tableta o el celular se ven los mismos datos. Cada equipo guarda además una copia en su navegador para abrir rápido y trabajar sin conexión; los cambios suben solos un segundo después (comprimidos con gzip) y al volver a la app, o cada minuto, se traen los de otros equipos.
  - **Claves:** `cg:datos` (versión actual), `cg:datos:anterior` (la versión previa a cada cambio, 30 días), `cg:respaldo:AAAA-MM-DD` (la última versión de cada día en hora de Bogotá, 35 días) y `cg:copia:<id>` (copias de seguridad de un equipo, 120 días).
  - **Sin pérdidas:** cada guardado lleva la versión de la que partió (`X-Cg-Base-Ver`) y un script Lua lo aplica solo si nadie guardó entre tanto. Si dos equipos guardan a la vez, gana la nube y el cambio del otro equipo queda en una copia. La primera vez que un equipo con datos propios se conecta, sus datos quedan en una copia y la app pregunta si usarlos en lugar de los de la nube; si la nube está vacía, el primer equipo sube los suyos.
  - **Respaldo y configuración → Datos en la nube:** estado, *Sincronizar ahora* y *Respaldos en la nube…* para descargar, restaurar o **unir** cualquier versión guardada (en la nube o en el equipo). *Unir* agrega lo que falte sin borrar nada y deja una sola vez los terceros con el mismo NIT o cédula (sin dígito de verificación), ajustando las referencias de asientos, oportunidades, tareas e interacciones. El aviso de primera vez también ofrece *Unir los dos*.
- **Respaldo adicional en OneDrive (opcional, en el PC):** *Respaldo y configuración → Conectar carpeta de respaldo* (Edge o Chrome de escritorio). Guarda `cgfinance-actual.json` en cada cambio y `cgfinance-respaldo-AAAA-MM-DD.json` en el primer guardado de cada día (se conservan 30). Tabletas y celulares no permiten elegir carpetas; allí basta la nube.
- **OneDrive directo (Microsoft Graph, PKCE):** desactivado; se activa al pegar el identificador de cliente de Azure en `ONEDRIVE_CLIENT_ID`.
- **Catálogo:** plan de cuentas de Xubio (446 cuentas). **Exportaciones:** CSV UTF-8 con BOM y JSON completo.
- La aplicación **no emite facturas electrónicas**: se emiten en el portal gratuito de la DIAN.

## Pronóstico por escenarios

Reportes → "Pronóstico por escenarios": estado de resultados y flujo de caja proyectados en tres escenarios (pesimista, base, optimista), a 12 meses (detalle mensual) o a 3, 5 y 10 años (12 meses detallados y luego un total por año). La base sale del promedio mensual de los últimos meses completos del historial. Cada escenario tiene su crecimiento de ingresos y de costos y gastos, días de cobro y de pago, e ingresos o gastos puntuales; la tarifa de renta es común. "Exportar a Excel" genera un .xlsx con una hoja de resumen y una por escenario.

En Tareas, el botón "Crear seguimientos pendientes" crea la misma tarea para las oportunidades que están en Propuesta enviada y no tienen una tarea pendiente (por ejemplo, las importadas antes de que existieran los seguimientos). Muestra primero la lista y solo crea al confirmar.
