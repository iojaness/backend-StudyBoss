// Backend de StudyBoss: protege la clave de Gemini y entrega aventuras ya validadas.
import express from 'express';
import { timingSafeEqual } from 'node:crypto';
import swaggerUi from 'swagger-ui-express';
import { createGemini } from './gemini.js';
import { buildSpec } from './openapi.js';

const {
  GEMINI_API_KEY, GEMINI_MODEL = 'gemini-3.8-flash', THINKING_LEVEL = 'low', APP_TOKEN = '',
  PORT = '3000', RATE_LIMIT = '20', RATE_WINDOW_MS = '600000', GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com',
} = process.env;

const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_B64 = 10 * 1024 * 1024;   // ~7,5 MB de imagen real
const MAX_TEXT = 4000;

export function createApp({ gemini, appToken = APP_TOKEN, rateLimit = Number(RATE_LIMIT), windowMs = Number(RATE_WINDOW_MS), model = GEMINI_MODEL }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '14mb' }));

  const safeEq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
  const auth = (req, res, next) => {
    if (!appToken) return next();                     // sin APP_TOKEN = abierto (solo para desarrollo)
    return safeEq(String(req.get('x-app-token') || ''), appToken) ? next() : res.status(401).json({ error: 'Token incorrecto' });
  };

  const hits = new Map();                             // límite por IP en memoria
  const limiter = (req, res, next) => {
    const now = Date.now(), h = (hits.get(req.ip) || []).filter((t) => now - t < windowMs);
    if (h.length >= rateLimit) { res.set('Retry-After', String(Math.ceil(windowMs / 1000))); return res.status(429).json({ error: 'Demasiadas solicitudes' }); }
    h.push(now); hits.set(req.ip, h);
    return next();
  };

  const run = (fn) => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) {
      if (e.http) return res.status(e.http).json({ error: e.message });
      if (e.upstream) { console.error('[gemini]', e.message); return res.status(e.status === 429 ? 429 : 502).json({ error: e.status === 429 ? 'La IA no tiene cuota ahora mismo. Intenta en un momento.' : e.message }); }
      console.error('[error]', e.message);
      return res.status(500).json({ error: 'Error interno' });
    }
  };
  const bad = (m) => Object.assign(new Error(m), { http: 400 });

  const spec = buildSpec({ model });
  app.get('/openapi.json', (req, res) => res.json(spec));               // contrato público (no contiene secretos)
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(spec, { customSiteTitle: 'StudyBoss API', swaggerOptions: { persistAuthorization: true } }));

  app.get('/healthz', (req, res) => res.json({ ok: true }));   // público: lo usa Railway para saber si el servicio vive
  app.get('/health', auth, (req, res) => res.json({ ok: true, model }));

  app.post('/api/adventure', auth, limiter, run(async (req) => {
    const { text, history } = req.body || {};
    if (typeof text !== 'string' || !text.trim()) throw bad("Falta 'text'");
    if (text.length > MAX_TEXT) throw bad('Texto demasiado largo');
    const hist = Array.isArray(history) ? history.filter((m) => m && typeof m.text === 'string' && (m.role === 'user' || m.role === 'assistant')) : [];
    return gemini.fromText(text.trim(), hist);
  }));

  app.post('/api/notes', auth, limiter, run(async (req) => {
    const { imageBase64, mimeType, hint } = req.body || {};
    if (typeof imageBase64 !== 'string' || !imageBase64) throw bad("Falta 'imageBase64'");
    if (!ALLOWED_MIME.has(mimeType)) throw bad('Formato no permitido (usa JPEG, PNG o WebP)');
    if (imageBase64.length > MAX_IMAGE_B64) throw Object.assign(new Error('La imagen es demasiado grande'), { http: 413 });
    if (!/^[A-Za-z0-9+/=\r\n]+$/.test(imageBase64)) throw bad('Imagen no válida');
    const h = typeof hint === 'string' ? hint.trim().slice(0, 300) : '';
    return gemini.fromImage(imageBase64.replace(/\s+/g, ''), mimeType, h);
  }));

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
  const gemini = createGemini({ apiKey: GEMINI_API_KEY, model: GEMINI_MODEL, thinking: THINKING_LEVEL, baseUrl: GEMINI_BASE_URL });
  createApp({ gemini }).listen(Number(PORT), '0.0.0.0', () => console.log(`StudyBoss backend en :${PORT} · modelo ${GEMINI_MODEL} · razonamiento ${THINKING_LEVEL}`));
}
