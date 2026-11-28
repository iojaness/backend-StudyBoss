// Backend de StudyBoss: protege la clave de Gemini y entrega aventuras ya validadas.
// Dos modos: síncrono (/api/adventure, /api/notes) y en segundo plano (/api/jobs/*), que sigue
// trabajando aunque la app se cierre o el usuario salga del chat.
import express from 'express';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import swaggerUi from 'swagger-ui-express';
import { createGemini } from './gemini.js';
import { buildSpec } from './openapi.js';

const {
  GEMINI_API_KEY, GEMINI_MODEL = 'gemini-3.8-flash', THINKING_LEVEL = 'low', APP_TOKEN = '',
  PORT = '3000', RATE_LIMIT = '20', RATE_WINDOW_MS = '600000', GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com',
  GEMINI_TIMEOUT_MS = '180000', JOB_TTL_MS = '1800000', JOB_PENDING_TTL_MS = '900000', MAX_RUNNING_JOBS = '4', POLL_LIMIT = '240',
} = process.env;

const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_B64 = 10 * 1024 * 1024;   // ~7,5 MB de imagen real
const MAX_TEXT = 4000;
const MAX_JOBS = 200;                      // trabajos guardados en memoria (pendientes + terminados)

const bad = (m) => Object.assign(new Error(m), { http: 400 });

export function createApp({
  gemini, appToken = APP_TOKEN, rateLimit = Number(RATE_LIMIT), windowMs = Number(RATE_WINDOW_MS), model = GEMINI_MODEL,
  jobTtlMs = Number(JOB_TTL_MS),            // cuánto se conserva un trabajo terminado (la app puede volver a leerlo)
  pendingTtlMs = Number(JOB_PENDING_TTL_MS), // si sigue pendiente tras este tiempo se marca como error
  maxRunning = Number(MAX_RUNNING_JOBS),     // generaciones simultáneas permitidas
  pollLimit = Number(POLL_LIMIT),            // consultas de estado por IP por minuto
}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '14mb' }));

  const safeEq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
  const auth = (req, res, next) => {
    if (!appToken) return next();                     // sin APP_TOKEN = abierto (solo para desarrollo)
    return safeEq(String(req.get('x-app-token') || ''), appToken) ? next() : res.status(401).json({ error: 'Token incorrecto' });
  };

  const makeLimiter = (max, win, message) => {       // límite por IP en memoria
    const hits = new Map();
    return (req, res, next) => {
      const now = Date.now(), h = (hits.get(req.ip) || []).filter((t) => now - t < win);
      if (h.length >= max) { res.set('Retry-After', String(Math.ceil(win / 1000))); return res.status(429).json({ error: message }); }
      h.push(now); hits.set(req.ip, h);
      return next();
    };
  };
  const limiter = makeLimiter(rateLimit, windowMs, 'Demasiadas solicitudes');
  const pollLimiter = makeLimiter(pollLimit, 60000, 'Demasiadas consultas de estado');

  // Traduce un error interno a { status, message } (lo usan las rutas síncronas y los trabajos).
  const describe = (e) => {
    if (e.http) return { status: e.http, message: e.message };
    if (e.upstream) {
      console.error('[gemini]', e.message);
      return e.status === 429
        ? { status: 429, message: 'La IA no tiene cuota ahora mismo. Intenta en un momento.' }
        : { status: 502, message: e.message };
    }
    console.error('[error]', e.message);
    return { status: 500, message: 'Error interno' };
  };
  const run = (fn, okStatus = 200) => async (req, res) => {
    try { res.status(okStatus).json(await fn(req)); }
    catch (e) { const d = describe(e); res.status(d.status).json({ error: d.message }); }
  };

  // Validan la entrada y devuelven la función que llama a Gemini (así el error 400/413 es inmediato).
  const parseAdventure = (body) => {
    const { text, history } = body || {};
    if (typeof text !== 'string' || !text.trim()) throw bad("Falta 'text'");
    if (text.length > MAX_TEXT) throw bad('Texto demasiado largo');
    const hist = Array.isArray(history) ? history.filter((m) => m && typeof m.text === 'string' && (m.role === 'user' || m.role === 'assistant')) : [];
    return () => gemini.fromText(text.trim(), hist);
  };
  const parseNotes = (body) => {
    const { imageBase64, mimeType, hint } = body || {};
    if (typeof imageBase64 !== 'string' || !imageBase64) throw bad("Falta 'imageBase64'");
    if (!ALLOWED_MIME.has(mimeType)) throw bad('Formato no permitido (usa JPEG, PNG o WebP)');
    if (imageBase64.length > MAX_IMAGE_B64) throw Object.assign(new Error('La imagen es demasiado grande'), { http: 413 });
    if (!/^[A-Za-z0-9+/=\r\n]+$/.test(imageBase64)) throw bad('Imagen no válida');
    const h = typeof hint === 'string' ? hint.trim().slice(0, 300) : '';
    return () => gemini.fromImage(imageBase64.replace(/\s+/g, ''), mimeType, h);
  };

  // ---------- Trabajos en segundo plano ----------
  const jobs = new Map();
  const runningCount = () => { let n = 0; for (const j of jobs.values()) if (j.status === 'pending') n++; return n; };
  const sweep = () => {
    const now = Date.now();
    for (const [id, j] of jobs) {
      if (j.status === 'pending' && now - j.createdAt > pendingTtlMs) {
        j.status = 'error'; j.error = { status: 504, message: 'La generación tardó demasiado.' }; j.finishedAt = now;
      } else if (j.status !== 'pending' && now - j.finishedAt > jobTtlMs) jobs.delete(id);
    }
  };
  setInterval(sweep, Math.min(60000, Math.max(20, Math.floor(jobTtlMs / 2)))).unref();

  const startJob = (kind, thunk) => {
    sweep();
    if (runningCount() >= maxRunning) throw Object.assign(new Error('Hay demasiadas aventuras generándose ahora mismo. Intenta en un minuto.'), { http: 429 });
    if (jobs.size >= MAX_JOBS) throw Object.assign(new Error('Servidor ocupado. Intenta en un minuto.'), { http: 503 });
    const job = { id: randomUUID(), kind, status: 'pending', createdAt: Date.now() };
    jobs.set(job.id, job);
    Promise.resolve().then(thunk).then(
      (result) => { if (job.status === 'pending') { job.status = 'done'; job.result = result; job.finishedAt = Date.now(); } },
      (e) => { if (job.status === 'pending') { job.status = 'error'; job.error = describe(e); job.finishedAt = Date.now(); } },
    );
    return job;
  };

  const spec = buildSpec({ model });
  app.get('/openapi.json', (req, res) => res.json(spec));               // contrato público (no contiene secretos)
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(spec, { customSiteTitle: 'StudyBoss API', swaggerOptions: { persistAuthorization: true } }));

  app.get('/healthz', (req, res) => res.json({ ok: true }));   // público: lo usa Railway para saber si el servicio vive
  app.get('/health', auth, (req, res) => res.json({ ok: true, model, jobs: true }));

  // Modo síncrono: la conexión debe mantenerse abierta hasta que Gemini responda.
  app.post('/api/adventure', auth, limiter, run(async (req) => parseAdventure(req.body)()));
  app.post('/api/notes', auth, limiter, run(async (req) => parseNotes(req.body)()));

  // Modo en segundo plano: responde 202 al instante y el trabajo sigue aunque el cliente se desconecte.
  app.post('/api/jobs/adventure', auth, limiter, run(async (req) => ({ jobId: startJob('adventure', parseAdventure(req.body)).id, status: 'pending' }), 202));
  app.post('/api/jobs/notes', auth, limiter, run(async (req) => ({ jobId: startJob('notes', parseNotes(req.body)).id, status: 'pending' }), 202));
  app.get('/api/jobs/:id', auth, pollLimiter, (req, res) => {
    sweep();
    const j = jobs.get(req.params.id);
    res.set('Cache-Control', 'no-store');
    if (!j) return res.status(404).json({ error: 'Trabajo no encontrado o expirado' });
    const out = { id: j.id, kind: j.kind, status: j.status, ageSec: Math.round((Date.now() - j.createdAt) / 1000) };
    if (j.status === 'done') out.result = j.result;
    if (j.status === 'error') out.error = { status: j.error.status, message: j.error.message };
    return res.json(out);
  });

  app.use((err, req, res, next) => {                 // JSON roto o cuerpo demasiado grande
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'La imagen es demasiado grande' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido' });
    console.error('[error]', err.message);
    return res.status(500).json({ error: 'Error interno' });
  });
  return app;
}

// Arranque (se omite al importar desde las pruebas)
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  if (!GEMINI_API_KEY) { console.error('Falta GEMINI_API_KEY (ver .env.example)'); process.exit(1); }
  if (!APP_TOKEN) console.warn('AVISO: APP_TOKEN vacío: cualquiera con la URL podría usar tu clave. Defínelo antes de publicar.');
  const gemini = createGemini({ apiKey: GEMINI_API_KEY, model: GEMINI_MODEL, thinking: THINKING_LEVEL, baseUrl: GEMINI_BASE_URL, timeoutMs: Number(GEMINI_TIMEOUT_MS) });
  createApp({ gemini }).listen(Number(PORT), '0.0.0.0', () => console.log(`StudyBoss backend en :${PORT} · modelo ${GEMINI_MODEL} · razonamiento ${THINKING_LEVEL}`));
}
