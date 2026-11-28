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
    res.writeHead(r.status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(r.body));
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
assert.deepEqual(j, { ok: true, model: 'gemini-3.8-flash' });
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
assert.deepEqual(Object.keys(spec.paths).sort(), ['/api/adventure', '/api/notes', '/health', '/healthz']);
assert.equal(spec.components.schemas.Enemy.properties.preguntas.minItems, 5);
assert.equal(spec.components.schemas.Boss.properties.preguntas.minItems, 7);
assert.ok(spec.components.schemas.Boss.properties.sprite.enum.includes('lich'));
assert.deepEqual(spec.paths['/healthz'].get.security, []);
assert.equal(spec.paths['/api/notes'].post.responses[413].description.length > 0, true);
ok('/docs y /openapi.json públicos, con las reglas 5/7 y los sprites reales');

[t.srv, open.srv, lim.srv, fake].forEach((s) => s.close());
console.log('\nBACKEND OK');
