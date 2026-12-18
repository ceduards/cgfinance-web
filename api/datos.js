/* Datos de la app en la nube. Solo con sesión iniciada.
   GET                       → { ok, ver, meta, datos | datosGz }   (ver 0 = aún no hay datos en la nube)
   GET ?solo=ver             → { ok, ver, meta }
   GET ?lista=1              → { ok, respaldos: [{ clave, tipo, meta }] }
   GET ?clave=cg:respaldo:…  → { ok, meta, datos | datosGz }
   PUT  (cuerpo: JSON de la app, o gzip con X-Cg-Formato: gzip; X-Cg-Base-Ver: versión que tenía el equipo)
        → 200 { ok, ver, meta }  |  409 { ok:false, conflicto:true, ver, meta }  (otro equipo guardó antes)
   POST ?copia=1 (mismo cuerpo; X-Cg-Motivo) → { ok, clave }   guarda una copia de seguridad de un equipo
   Con el encabezado X-Cg-Gz: 1 los datos vuelven comprimidos (datosGz, gzip en base64). */
const zlib = require('zlib');
const A = require('./_auth');
const N = require('./_nube');

const MAX_CUERPO = 4 * 1024 * 1024, MAX_JSON = 40 * 1024 * 1024;

function responder(res, estado, cuerpo) {
  res.statusCode = estado;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.end(JSON.stringify(cuerpo));
}
async function leerTexto(req) {
  const partes = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > MAX_CUERPO) { const e = new Error('Los datos superan el tamaño permitido.'); e.estado = 413; throw e; } partes.push(c); }
  const buf = Buffer.concat(partes);
  if (String(req.headers['x-cg-formato'] || '') === 'gzip') {
    try { return zlib.gunzipSync(buf, { maxOutputLength: MAX_JSON }).toString('utf8'); }
    catch (e) { const x = new Error('No se pudieron descomprimir los datos.'); x.estado = 400; throw x; }
  }
  return buf.toString('utf8');
}
const conDatos = (req, base, gz) => {
  if (!gz) return Object.assign(base, { datos: null });
  if (String(req.headers['x-cg-gz'] || '') === '1') return Object.assign(base, { datosGz: gz });
  return Object.assign(base, { datos: JSON.parse(N.desempacar(gz)) });
};
const equipo = req => {
  const ua = String(req.headers['user-agent'] || '');
  const so = /iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? (/Mobile/.test(ua) ? 'Celular Android' : 'Tableta Android') : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : 'Otro';
  const nav = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : '';
  return (so + (nav ? ' · ' + nav : '')).slice(0, 60);
};

module.exports = async (req, res) => {
  const usuario = A.sesion(req);
  if (!usuario) return responder(res, 401, { ok: false, sesion: false, error: 'Su sesión terminó. Ingrese de nuevo.' });
  if (!N.configurado()) return responder(res, 503, { ok: false, error: 'La nube no está configurada (falta Upstash en Vercel).' });
  const q = new URL(req.url, 'http://x').searchParams;
  try {
    if (req.method === 'GET') {
      if (q.get('solo') === 'ver') return responder(res, 200, Object.assign({ ok: true }, await N.version()));
      if (q.get('lista')) return responder(res, 200, { ok: true, respaldos: await N.listar() });
      const clave = q.get('clave');
      if (clave) {
        if (!N.RE_CLAVE.test(clave)) return responder(res, 400, { ok: false, error: 'Respaldo no válido.' });
        const r = await N.leer(clave);
        if (!r.gz) return responder(res, 404, { ok: false, error: 'Ese respaldo ya no existe.' });
        return responder(res, 200, conDatos(req, { ok: true, meta: r.meta }, r.gz));
      }
      const r = await N.leer();
      return responder(res, 200, conDatos(req, { ok: true, ver: r.ver, meta: r.meta }, r.gz));
    }
    if (req.method === 'PUT' || req.method === 'POST') {
      if (req.headers['x-requested-with'] !== 'cgfinance') return responder(res, 403, { ok: false, error: 'Solicitud no válida.' });
      const quien = { usuario, equipo: equipo(req) };
      const texto = await leerTexto(req);
      if (req.method === 'POST' && q.get('copia')) {
        const c = await N.guardarCopia(texto, quien, req.headers['x-cg-motivo'] ? decodeURIComponent(String(req.headers['x-cg-motivo'])) : '');
        return responder(res, 200, { ok: true, clave: c.clave, meta: c.meta });
      }
      if (req.method === 'PUT') {
        const base = Number(req.headers['x-cg-base-ver']);
        if (!Number.isInteger(base) || base < 0) return responder(res, 400, { ok: false, error: 'Falta la versión de base.' });
        const r = await N.guardar(base, texto, quien);
        if (!r.ok) { const v = await N.version(); return responder(res, 409, { ok: false, conflicto: true, ver: v.ver, meta: v.meta }); }
        return responder(res, 200, { ok: true, ver: r.ver, meta: r.meta });
      }
    }
    res.setHeader('Allow', 'GET, PUT, POST'); return responder(res, 405, { ok: false, error: 'Método no permitido.' });
  } catch (e) {
    console.error('datos', e.message);
    return responder(res, e.estado || 502, { ok: false, error: e.estado ? e.message : 'La nube no respondió. Sus cambios quedan en este equipo y se suben al volver la conexión.' });
  }
};
