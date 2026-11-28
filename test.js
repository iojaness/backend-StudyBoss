// Pruebas del backend contra un "Gemini" falso (no gasta cuota ni necesita clave real).
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from './server.js';
import { createGemini } from './gemini.js';
import { validateAndTrim } from './rules.js';

const mkQ = (n, tag) => Array.from({ length: n }, (_, i) => ({ enunciado: `${tag} P${i + 1}?`, opciones: ['a', 'b', 'c', 'd'], correcta: i % 4, explicacion: 'Porque sí.' }));
const adv = (nEn = 5, nJefe = 7) => ({ titulo: 'Tema', enemigos: [
  { nombre: 'Uno', sprite: 'rana', preguntas: mkQ(nEn, 'u') }, { nombre: 'Dos', sprite: 'NO_EXISTE', preguntas: mkQ(nEn, 'd') }],
  jefe: { nombre: 'Jefe', sprite: 'lich', preguntas: mkQ(nJefe, 'j') } });
const wrap = (obj) => ({ candidates: [{ content: { parts: [{ thought: true, text: 'pensando' }, { text: JSON.stringify(obj) }] } }] });

// --- Gemini falso: la prueba decide qué responder ---
let script = () => ({ status: 200, body: wrap({ mensaje: 'ok', aventura: adv() }) });
const seen = [];
const fake = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    const body = JSON.parse(b); seen.push({ url: req.url, key: req.headers['x-goog-api-key'], body });
    const r = script(body, seen.length);
    setTimeout(() => { res.writeHead(r.status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(r.body)); }, r.delay || 0);
  });
});
await new Promise((r) => fake.listen(0, r));
const baseUrl = `http://127.0.0.1:${fake.address().port}`;
const gemini = createGemini({ apiKey: 'KEY123', model: 'gemini-3.8-flash', thinking: 'low', baseUrl });

const start = async (opts = {}) => {
  const app = createApp({ gemini, appToken: 'tok', rateLimit: 1000, ...opts });
  const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const url = `http://127.0.0.1:${srv.address().port}`;
  const post = (path, body, token = 'tok') => fetch(url + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-app-token': token }, body: JSON.stringify(body) });
  return { srv, url, post };
};
const reset = (fn) => { seen.length = 0; script = fn; };
let n = 0; const ok = (m) => console.log(`  ✔ ${++n}. ${m}`);

const t = await start();

// 1) Camino feliz + el backend envía lo correcto a Gemini
reset(() => ({ status: 200, body: wrap({ mensaje: 'Listo', aventura: adv() }) }));
let r = await t.post('/api/adventure', { text: 'fotosíntesis', history: [{ role: 'user', text: 'hola' }, { role: 'assistant', text: 'qué tal' }] });
let j = await r.json();
assert.equal(r.status, 200); assert.equal(j.mensaje, 'Listo');
assert.equal(j.aventura.enemigos.length, 2); assert.ok(j.aventura.enemigos.every((e) => e.preguntas.length === 5)); assert.equal(j.aventura.jefe.preguntas.length, 7);
assert.equal(j.aventura.enemigos[1].sprite, undefined, 'sprite inválido se descarta');
assert.equal(seen.length, 1); assert.equal(seen[0].key, 'KEY123'); assert.ok(seen[0].url.includes('gemini-3.8-flash:generateContent'));
assert.equal(seen[0].body.generationConfig.thinkingConfig.thinkingLevel, 'low');
assert.deepEqual(seen[0].body.generationConfig.responseSchema.properties.aventura.properties.jefe.properties.sprite.enum.includes('lich'), true);
assert.equal(seen[0].body.contents.length, 3); assert.equal(seen[0].body.contents[1].role, 'model');
ok('aventura válida (2 enemigos x5, jefe x7) y petición correcta a Gemini');

// 2) Preguntas de más se recortan
reset(() => ({ status: 200, body: wrap({ mensaje: 'x', aventura: adv(6, 9) }) }));
j = await (await t.post('/api/adventure', { text: 'x' })).json();
assert.ok(j.aventura.enemigos.every((e) => e.preguntas.length === 5)); assert.equal(j.aventura.jefe.preguntas.length, 7);
ok('preguntas sobrantes se recortan a 5 y 7');

// 3) Respuesta incompleta -> reintenta y se recupera
reset((_, k) => ({ status: 200, body: wrap(k === 1 ? { mensaje: 'x', aventura: adv(3, 7) } : { mensaje: 'x', aventura: adv() }) }));
r = await t.post('/api/adventure', { text: 'x' });
assert.equal(r.status, 200); assert.equal(seen.length, 2);
ok('aventura incompleta: reintenta y se recupera');

// 4) Siempre inválida -> 502 tras 3 intentos
reset(() => ({ status: 200, body: wrap({ mensaje: 'x', aventura: adv(2, 2) }) }));
r = await t.post('/api/adventure', { text: 'x' });
assert.equal(r.status, 502); assert.equal(seen.length, 3); assert.match((await r.json()).error, /válida/);
ok('siempre inválida: 502 tras 3 intentos');

// 5) 400 por thinkingConfig -> prueba variante en mayúsculas
reset((b) => (b.generationConfig.thinkingConfig?.thinkingLevel === 'low'
  ? { status: 400, body: { error: { message: 'bad enum' } } } : { status: 200, body: wrap({ mensaje: 'x', aventura: adv() }) }));
r = await t.post('/api/adventure', { text: 'x' });
assert.equal(r.status, 200); assert.deepEqual(seen.map((s) => s.body.generationConfig.thinkingConfig?.thinkingLevel), ['low', 'LOW']);
ok('400 por razonamiento: reintenta con otra variante sin perder el nivel bajo');

// 6) Errores de Gemini
reset(() => ({ status: 429, body: { error: { message: 'quota' } } }));
r = await t.post('/api/adventure', { text: 'x' }); assert.equal(r.status, 429); assert.equal(seen.length, 1);
reset(() => ({ status: 404, body: { error: { message: 'model not found' } } }));
r = await t.post('/api/adventure', { text: 'x' }); assert.equal(r.status, 502); assert.match((await r.json()).error, /404.*model not found/);
ok('429 y 404 de Gemini se traducen sin reintentos inútiles');

// 7) Auth, health y validación de entrada
assert.equal((await t.post('/api/adventure', { text: 'x' }, 'malo')).status, 401);
assert.equal((await fetch(t.url + '/health')).status, 401);
j = await (await fetch(t.url + '/health', { headers: { 'x-app-token': 'tok' } })).json();
assert.deepEqual(j, { ok: true, model: 'gemini-3.8-flash', jobs: true });
assert.deepEqual(await (await fetch(t.url + '/healthz')).json(), { ok: true });
assert.equal((await t.post('/api/adventure', {})).status, 400);
assert.equal((await t.post('/api/adventure', { text: 'a'.repeat(4001) })).status, 400);
ok('token, /health y validación de texto');

// 8) Apuntes con imagen
reset(() => ({ status: 200, body: wrap({ mensaje: 'Leí tus apuntes', aventura: adv() }) }));
const img = Buffer.from('fakejpegbytes').toString('base64');
r = await t.post('/api/notes', { imageBase64: img, mimeType: 'image/jpeg', hint: 'biología' });
assert.equal(r.status, 200); const parts = seen[0].body.contents[0].parts;
assert.deepEqual(parts[0].inlineData, { mimeType: 'image/jpeg', data: img }); assert.match(parts[1].text, /biología/);
assert.equal((await t.post('/api/notes', { imageBase64: img, mimeType: 'application/pdf' })).status, 400);
assert.equal((await t.post('/api/notes', { imageBase64: '<script>', mimeType: 'image/png' })).status, 400);
assert.equal((await t.post('/api/notes', { mimeType: 'image/png' })).status, 400);
assert.equal((await t.post('/api/notes', { imageBase64: 'A'.repeat(10 * 1024 * 1024 + 1), mimeType: 'image/png' })).status, 413);
ok('/api/notes envía la imagen a Gemini y rechaza formatos, basura y tamaños excesivos');

// 9) Sin APP_TOKEN el servidor queda abierto (solo desarrollo)
const open = await start({ appToken: '' });
reset(() => ({ status: 200, body: wrap({ mensaje: 'x', aventura: adv() }) }));
assert.equal((await open.post('/api/adventure', { text: 'x' }, '')).status, 200);
ok('sin APP_TOKEN no exige token');

// 10) Límite de uso
const lim = await start({ rateLimit: 3, windowMs: 60000 });
const codes = []; for (let i = 0; i < 5; i++) codes.push((await lim.post('/api/adventure', { text: 'x' })).status);
assert.deepEqual(codes, [200, 200, 200, 429, 429]);
ok('límite por IP: la 4.ª solicitud recibe 429');

// 11) Reglas puras
assert.throws(() => validateAndTrim({ titulo: 'x', enemigos: [adv().enemigos[0]], jefe: adv().jefe }), /al menos 2/);
assert.throws(() => validateAndTrim({ ...adv(), enemigos: adv().enemigos.map((e) => ({ ...e, preguntas: e.preguntas.map((p) => ({ ...p, opciones: ['a', 'b'] })) })) }), /4 opciones/);
assert.throws(() => validateAndTrim({ ...adv(), jefe: { ...adv().jefe, preguntas: adv().jefe.preguntas.map((p) => ({ ...p, correcta: 4 })) } }), /fuera de 0-3/);
ok('validación estricta de opciones y respuesta correcta');


// 12) Documentación Swagger: pública, coherente con las reglas reales
r = await fetch(t.url + '/docs/'); const html = await r.text();
assert.equal(r.status, 200); assert.match(html, /swagger-ui/i);
const spec = await (await fetch(t.url + '/openapi.json')).json();
assert.equal(spec.openapi, '3.0.3');
assert.deepEqual(Object.keys(spec.paths).sort(), ['/api/adventure', '/api/jobs/adventure', '/api/jobs/notes', '/api/jobs/{id}', '/api/notes', '/health', '/healthz']);
assert.equal(spec.components.schemas.Enemy.properties.preguntas.minItems, 5);
assert.equal(spec.components.schemas.Boss.properties.preguntas.minItems, 7);
assert.ok(spec.components.schemas.Boss.properties.sprite.enum.includes('lich'));
assert.deepEqual(spec.paths['/healthz'].get.security, []);
assert.equal(spec.paths['/api/notes'].post.responses[413].description.length > 0, true);
ok('/docs y /openapi.json públicos, con las reglas 5/7 y los sprites reales');

// ---------- 13) Trabajos en segundo plano ----------
const poll = (srv, id, token = 'tok') => fetch(`${srv.url}/api/jobs/${id}`, { headers: { 'x-app-token': token } });
const waitJob = async (srv, id, ms = 4000) => {
  const t0 = Date.now();
  for (;;) { const jj = await (await poll(srv, id)).json(); if (jj.status !== 'pending') return jj; if (Date.now() - t0 > ms) throw new Error('timeout esperando el trabajo'); await new Promise((x) => setTimeout(x, 20)); }
};

reset(() => ({ status: 200, delay: 150, body: wrap({ mensaje: 'Listo', aventura: adv() }) }));
r = await t.post('/api/jobs/adventure', { text: 'tema', history: [] });
assert.equal(r.status, 202); j = await r.json();
assert.equal(j.status, 'pending'); assert.match(j.jobId, /^[0-9a-f-]{36}$/);
let st = await (await poll(t, j.jobId)).json();
assert.equal(st.status, 'pending'); assert.equal(st.result, undefined);                // responde al instante, sin esperar a Gemini
const fin = await waitJob(t, j.jobId);
assert.equal(fin.status, 'done'); assert.equal(fin.result.aventura.enemigos.length, 2); assert.equal(fin.result.aventura.jefe.preguntas.length, 7);
assert.equal((await (await poll(t, j.jobId)).json()).status, 'done');                     // se puede volver a leer
ok('trabajo: 202 inmediato, queda pendiente, termina solo y se puede releer');

reset(() => ({ status: 200, delay: 30, body: wrap({ mensaje: 'Leí tus apuntes', aventura: adv() }) }));
r = await t.post('/api/jobs/notes', { imageBase64: img, mimeType: 'image/png', hint: 'x' });
assert.equal(r.status, 202); const nj = await waitJob(t, (await r.json()).jobId);
assert.equal(nj.kind, 'notes'); assert.equal(nj.status, 'done'); assert.equal(nj.result.mensaje, 'Leí tus apuntes');
assert.deepEqual(seen[0].body.contents[0].parts[0].inlineData, { mimeType: 'image/png', data: img });
assert.equal((await t.post('/api/jobs/notes', { imageBase64: img, mimeType: 'application/pdf' })).status, 400);   // error de entrada: inmediato
assert.equal((await t.post('/api/jobs/adventure', {})).status, 400);
ok('trabajo de apuntes con imagen; los errores de entrada fallan al instante (no crean trabajo)');

reset(() => ({ status: 429, body: { error: { message: 'quota' } } }));
r = await t.post('/api/jobs/adventure', { text: 'x' }); let ej = await waitJob(t, (await r.json()).jobId);
assert.equal(ej.status, 'error'); assert.equal(ej.error.status, 429); assert.match(ej.error.message, /cuota/);
reset(() => ({ status: 200, body: wrap({ mensaje: 'x', aventura: adv(2, 2) }) }));
r = await t.post('/api/jobs/adventure', { text: 'x' }); ej = await waitJob(t, (await r.json()).jobId);
assert.equal(ej.status, 'error'); assert.equal(ej.error.status, 502); assert.match(ej.error.message, /válida/);
ok('trabajo fallido: queda en estado error con el mensaje correcto (429 y 502)');

assert.equal((await fetch(`${t.url}/api/jobs/${j.jobId}`)).status, 401);
assert.equal((await poll(t, j.jobId, 'malo')).status, 401);
assert.equal((await poll(t, '00000000-0000-0000-0000-000000000000')).status, 404);
assert.equal((await t.post('/api/jobs/adventure', { text: 'x' }, 'malo')).status, 401);
ok('consultar un trabajo exige token; id desconocido responde 404');

const cc = await start({ maxRunning: 2 });
reset(() => ({ status: 200, delay: 300, body: wrap({ mensaje: 'x', aventura: adv() }) }));
const ids = []; const cs = [];
for (let i = 0; i < 3; i++) { const rr = await cc.post('/api/jobs/adventure', { text: 'x' }); cs.push(rr.status); if (rr.status === 202) ids.push((await rr.json()).jobId); }
assert.deepEqual(cs, [202, 202, 429]);
await waitJob(cc, ids[0]); await waitJob(cc, ids[1]);
assert.equal((await cc.post('/api/jobs/adventure', { text: 'x' })).status, 202);
ok('concurrencia: máximo 2 simultáneos; al terminar vuelve a aceptar');

const ttl = await start({ jobTtlMs: 1000, pendingTtlMs: 150 });
reset(() => ({ status: 200, delay: 500, body: wrap({ mensaje: 'x', aventura: adv() }) }));
let tj = await (await ttl.post('/api/jobs/adventure', { text: 'x' })).json();
await new Promise((x) => setTimeout(x, 250));
let ts = await (await poll(ttl, tj.jobId)).json();
assert.equal(ts.status, 'error'); assert.equal(ts.error.status, 504); assert.match(ts.error.message, /tardó demasiado/);
await new Promise((x) => setTimeout(x, 400));                                              // Gemini responde tarde: no debe "resucitar" el trabajo
assert.equal((await (await poll(ttl, tj.jobId)).json()).status, 'error');
reset(() => ({ status: 200, body: wrap({ mensaje: 'x', aventura: adv() }) }));
tj = await (await ttl.post('/api/jobs/adventure', { text: 'x' })).json(); await waitJob(ttl, tj.jobId);
await new Promise((x) => setTimeout(x, 1150));
assert.equal((await poll(ttl, tj.jobId)).status, 404);
ok('un trabajo pendiente demasiado tiempo pasa a error; los terminados expiran (404)');

const pl = await start({ pollLimit: 3 });
reset(() => ({ status: 200, delay: 200, body: wrap({ mensaje: 'x', aventura: adv() }) }));
const pj = await (await pl.post('/api/jobs/adventure', { text: 'x' })).json();
const pc = []; for (let i = 0; i < 5; i++) pc.push((await poll(pl, pj.jobId)).status);
assert.deepEqual(pc, [200, 200, 200, 429, 429]);
ok('límite de consultas de estado por IP');

[t.srv, open.srv, lim.srv, cc.srv, ttl.srv, pl.srv, fake].forEach((s) => s.close());
console.log('\nBACKEND OK');
