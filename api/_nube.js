/* Datos de la app (contabilidad y CRM) guardados en la nube, en el mismo Upstash Redis de la bandeja de solicitudes.
   Así el PC, la tableta y el celular ven y editan los mismos datos.
   Variables de entorno (ya las crea la integración de Upstash/KV en Vercel → Storage):
   - UPSTASH_REDIS_REST_URL y UPSTASH_REDIS_REST_TOKEN   (o KV_REST_API_URL y KV_REST_API_TOKEN)

   Claves en Redis:
   - cg:datos                  hash { ver, datos (JSON comprimido en gzip y base64), meta (JSON) }: la versión vigente
   - cg:datos:anterior         hash { datos, meta }: la versión inmediatamente anterior (30 días)
   - cg:respaldo:AAAA-MM-DD    hash { datos, meta }: el último guardado de cada día, hora de Bogotá (se conservan 35 días)
   - cg:copia:<id>             hash { datos, meta }: copias de seguridad de un equipo (conflictos o datos que tenía antes de la nube; 120 días) */
const zlib = require('zlib');

const url = () => process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
const token = () => process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
const configurado = () => !!url() && !!token();

const CLAVE = 'cg:datos', ANTERIOR = 'cg:datos:anterior';
const DIA_SEG = 86400, TTL_RESPALDO = 35 * DIA_SEG, TTL_ANTERIOR = 30 * DIA_SEG, TTL_COPIA = 120 * DIA_SEG;
const RE_CLAVE = /^cg:(respaldo:\d{4}-\d{2}-\d{2}|copia:[a-z0-9_-]{4,40}|datos:anterior)$/;

async function llamar(cuerpo, ruta) {
  const r = await fetch(url() + (ruta || ''), { method: 'POST', headers: { Authorization: 'Bearer ' + token(), 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || (j && j.error)) throw new Error((j && j.error) || 'Upstash ' + r.status);
  return j;
}
const cmd = async args => (await llamar(args)).result;
async function tuberia(lista) {
  const j = await llamar(lista, '/pipeline');
  return (Array.isArray(j) ? j : []).map(x => { if (x && x.error) throw new Error(x.error); return x ? x.result : null; });
}

/* Guarda solo si nadie más guardó desde la versión que tenía el equipo (verBase). Devuelve {1, ver} o {0, verActual}. */
const LUA_GUARDAR = `
local v = tonumber(redis.call('HGET', KEYS[1], 'ver') or '0')
if v ~= tonumber(ARGV[1]) then return {0, v} end
local prev = redis.call('HMGET', KEYS[1], 'datos', 'meta')
if prev[1] then
  redis.call('HSET', KEYS[3], 'datos', prev[1], 'meta', prev[2] or '{}')
  redis.call('EXPIRE', KEYS[3], tonumber(ARGV[5]))
end
local meta = string.gsub(ARGV[3], '"ver":0', '"ver":' .. (v + 1), 1)
redis.call('HSET', KEYS[1], 'ver', v + 1, 'datos', ARGV[2], 'meta', meta)
redis.call('HSET', KEYS[2], 'datos', ARGV[2], 'meta', meta)
redis.call('EXPIRE', KEYS[2], tonumber(ARGV[4]))
return {1, v + 1}`;

const hoyBogota = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
const parsear = s => { try { return JSON.parse(s); } catch (e) { return null; } };

/* Comprime el JSON validado; lanza un error con .estado si no es un respaldo de CG Finance */
function empacar(texto) {
  let o; try { o = JSON.parse(texto); } catch (e) { const x = new Error('Los datos no son un JSON válido.'); x.estado = 400; throw x; }
  if (!o || typeof o !== 'object' || o.app !== 'cgfinance') { const x = new Error('Los datos no son de CG Finance.'); x.estado = 400; throw x; }
  const resumen = {};
  for (const k of ['terceros', 'asientos', 'oportunidades', 'interacciones', 'tareas', 'extractos']) resumen[k] = Array.isArray(o[k]) ? o[k].length : 0;
  return { gz: zlib.gzipSync(Buffer.from(texto, 'utf8'), { level: 9 }).toString('base64'), resumen, guardadoEn: o.guardadoEn || null, bytes: Buffer.byteLength(texto) };
}
const desempacar = gz => zlib.gunzipSync(Buffer.from(gz, 'base64')).toString('utf8');

async function version() {
  const [ver, meta] = await cmd(['HMGET', CLAVE, 'ver', 'meta']);
  return { ver: Number(ver) || 0, meta: parsear(meta) };
}
async function leer(clave) {
  const k = clave || CLAVE;
  const [ver, datos, meta] = await cmd(['HMGET', k, 'ver', 'datos', 'meta']);
  return { ver: Number(ver) || 0, gz: datos || null, meta: parsear(meta) };
}
async function guardar(verBase, texto, quien) {
  const p = empacar(texto);
  const meta = { ver: 0, fecha: new Date().toISOString(), guardadoEn: p.guardadoEn, usuario: quien.usuario, equipo: quien.equipo, bytes: p.bytes, resumen: p.resumen };
  const [ok, ver] = await cmd(['EVAL', LUA_GUARDAR, '3', CLAVE, 'cg:respaldo:' + hoyBogota(), ANTERIOR, String(verBase), p.gz, JSON.stringify(meta), String(TTL_RESPALDO), String(TTL_ANTERIOR)]);
  return { ok: Number(ok) === 1, ver: Number(ver) || 0, meta: Object.assign(meta, { ver: Number(ver) || 0 }) };
}
async function guardarCopia(texto, quien, motivo) {
  const p = empacar(texto);
  const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  const meta = { fecha: new Date().toISOString(), guardadoEn: p.guardadoEn, usuario: quien.usuario, equipo: quien.equipo, bytes: p.bytes, resumen: p.resumen, motivo: String(motivo || '').slice(0, 200) };
  await tuberia([['HSET', 'cg:copia:' + id, 'datos', p.gz, 'meta', JSON.stringify(meta)], ['EXPIRE', 'cg:copia:' + id, String(TTL_COPIA)]]);
  return { clave: 'cg:copia:' + id, meta };
}
async function listar() {
  const claves = [].concat(await cmd(['KEYS', 'cg:respaldo:*']) || [], await cmd(['KEYS', 'cg:copia:*']) || [], await cmd(['KEYS', ANTERIOR]) || []);
  if (!claves.length) return [];
  const metas = await tuberia(claves.map(k => ['HGET', k, 'meta']));
  return claves.map((clave, i) => ({ clave, tipo: clave.startsWith('cg:copia:') ? 'copia' : clave === ANTERIOR ? 'anterior' : 'diario', meta: parsear(metas[i]) || {} }))
    .sort((a, b) => String(b.meta.fecha || '').localeCompare(String(a.meta.fecha || '')));
}

module.exports = { configurado, version, leer, guardar, guardarCopia, listar, desempacar, RE_CLAVE };
