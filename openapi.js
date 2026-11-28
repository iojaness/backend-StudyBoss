// Especificación OpenAPI 3.0 del backend. Se sirve en /openapi.json y se muestra en /docs (Swagger UI).
// Usa las mismas constantes que la validación real, así la documentación no se desfasa.
import { RULES, ENEMY_SPRITES, BOSS_SPRITES } from './rules.js';

const err = (description, example) => ({ description, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' }, example: { error: example } } } });
const json = (schema, example) => ({ 'application/json': { schema, ...(example ? { example } : {}) } });
const ex = (n, tag) => Array.from({ length: n }, (_, i) => ({ enunciado: `${tag} ¿Pregunta ${i + 1}?`, opciones: ['A', 'B', 'C', 'D'], correcta: i % 4, explicacion: 'Una frase que explica la respuesta.' }));
const exampleAdventure = {
  titulo: 'La fotosíntesis',
  enemigos: [{ nombre: 'Goblin Clorofila', sprite: 'slime_verde', preguntas: ex(RULES.PREG_ENEMIGO, 'G') }, { nombre: 'Rana Estoma', sprite: 'rana', preguntas: ex(RULES.PREG_ENEMIGO, 'R') }],
  jefe: { nombre: 'Lich Cloroplasto', sprite: 'lich', preguntas: ex(RULES.PREG_JEFE, 'J') },
};

export function buildSpec({ model = 'gemini-3.8-flash' } = {}) {
  return {
    openapi: '3.0.3',
    info: {
      title: 'StudyBoss API',
      version: '1.0.0',
      description: [
        'Backend de StudyBoss: convierte un tema (texto) o una foto de apuntes en una **aventura** de estudio generada con Gemini.',
        '',
        `Cada aventura trae entre ${RULES.MIN_ENEMIGOS} y ${RULES.MAX_ENEMIGOS} enemigos con **${RULES.PREG_ENEMIGO} preguntas** cada uno y un jefe con **${RULES.PREG_JEFE} preguntas**. El backend valida la respuesta de la IA y reintenta si llega incompleta; las preguntas sobrantes se recortan.`,
        '',
        '**Dos modos:** las rutas `/api/adventure` y `/api/notes` mantienen la conexión abierta hasta que Gemini responde (puede tardar). Las rutas `/api/jobs/*` responden `202` al instante con un `jobId` y el servidor sigue trabajando aunque el cliente se desconecte; el cliente consulta `GET /api/jobs/{id}` hasta que el estado sea `done` o `error`. La app móvil usa este segundo modo.',
        '',
        '**Autenticación:** todas las rutas, salvo `/healthz`, piden el encabezado `x-app-token` si el servidor tiene `APP_TOKEN` definido. Usa el botón **Authorize** para probar desde aquí.',
        '',
        '**Límite de uso:** solicitudes por IP en una ventana de tiempo (por defecto 20 cada 10 min). Al excederlo responde `429`.',
        '',
        `Modelo de IA configurado: \`${model}\`.`,
      ].join('\n'),
    },
    servers: [{ url: '/', description: 'Este mismo servidor' }],
    tags: [{ name: 'Sistema', description: 'Estado del servicio' }, { name: 'Aventuras', description: 'Generación con IA (modo síncrono)' }, { name: 'Trabajos', description: 'Generación en segundo plano: crear y consultar' }],
    components: {
      securitySchemes: { AppToken: { type: 'apiKey', in: 'header', name: 'x-app-token', description: 'Valor de la variable APP_TOKEN del servidor.' } },
      schemas: {
        Error: { type: 'object', required: ['error'], properties: { error: { type: 'string' } } },
        Question: {
          type: 'object', required: ['enunciado', 'opciones', 'correcta', 'explicacion'],
          properties: {
            enunciado: { type: 'string' },
            opciones: { type: 'array', minItems: 4, maxItems: 4, items: { type: 'string' } },
            correcta: { type: 'integer', minimum: 0, maximum: 3, description: 'Índice (0 a 3) de la opción correcta.' },
            explicacion: { type: 'string', description: 'Una sola frase.' },
          },
        },
        Enemy: {
          type: 'object', required: ['nombre', 'preguntas'],
          properties: {
            nombre: { type: 'string' },
            sprite: { type: 'string', enum: Object.keys(ENEMY_SPRITES), description: 'Opcional: si la IA elige uno inválido se omite y la app asigna uno.' },
            preguntas: { type: 'array', minItems: RULES.PREG_ENEMIGO, maxItems: RULES.PREG_ENEMIGO, items: { $ref: '#/components/schemas/Question' } },
          },
        },
        Boss: {
          type: 'object', required: ['nombre', 'preguntas'],
          properties: {
            nombre: { type: 'string' },
            sprite: { type: 'string', enum: Object.keys(BOSS_SPRITES) },
            preguntas: { type: 'array', minItems: RULES.PREG_JEFE, maxItems: RULES.PREG_JEFE, items: { $ref: '#/components/schemas/Question' } },
          },
        },
        Adventure: {
          type: 'object', required: ['titulo', 'enemigos', 'jefe'],
          properties: {
            titulo: { type: 'string' },
            enemigos: { type: 'array', minItems: RULES.MIN_ENEMIGOS, maxItems: RULES.MAX_ENEMIGOS, items: { $ref: '#/components/schemas/Enemy' } },
            jefe: { $ref: '#/components/schemas/Boss' },
          },
        },
        Reply: {
          type: 'object', required: ['mensaje'],
          properties: {
            mensaje: { type: 'string', description: 'Texto para mostrar en el chat.' },
            aventura: { type: 'object', nullable: true, allOf: [{ $ref: '#/components/schemas/Adventure' }], description: 'Nula (o ausente) si la IA no pudo armar una aventura (por ejemplo, foto ilegible).' },
          },
        },
        JobCreated: {
          type: 'object', required: ['jobId', 'status'],
          properties: { jobId: { type: 'string', format: 'uuid', description: 'Identificador para consultar el trabajo.' }, status: { type: 'string', enum: ['pending'] } },
        },
        JobStatus: {
          type: 'object', required: ['id', 'kind', 'status', 'ageSec'],
          properties: {
            id: { type: 'string', format: 'uuid' },
            kind: { type: 'string', enum: ['adventure', 'notes'] },
            status: { type: 'string', enum: ['pending', 'done', 'error'], description: '`pending`: sigue generándose. `done`: ya hay `result`. `error`: ver `error`.' },
            ageSec: { type: 'integer', description: 'Segundos desde que se creó el trabajo.' },
            result: { allOf: [{ $ref: '#/components/schemas/Reply' }], description: 'Solo cuando status = done. Mismo contenido que la respuesta de las rutas síncronas.' },
            error: {
              type: 'object', description: 'Solo cuando status = error.', required: ['message'],
              properties: { status: { type: 'integer', description: 'Código equivalente: 429 sin cuota, 502 la IA falló, 504 tardó demasiado.' }, message: { type: 'string' } },
            },
          },
        },
        ChatMessage: {
          type: 'object', required: ['role', 'text'],
          properties: { role: { type: 'string', enum: ['user', 'assistant'] }, text: { type: 'string', maxLength: 2000 } },
        },
        AdventureRequest: {
          type: 'object', required: ['text'],
          properties: {
            text: { type: 'string', minLength: 1, maxLength: 4000, example: 'Dame un tema de estudio sobre la Revolución Francesa' },
            history: { type: 'array', description: 'Mensajes previos del chat (se usan los últimos 6).', items: { $ref: '#/components/schemas/ChatMessage' } },
          },
        },
        NotesRequest: {
          type: 'object', required: ['imageBase64', 'mimeType'],
          properties: {
            imageBase64: { type: 'string', format: 'byte', description: 'Imagen en base64, sin el prefijo "data:". Máximo ~10 MB en base64 (≈7,5 MB reales).' },
            mimeType: { type: 'string', enum: ['image/jpeg', 'image/png', 'image/webp'] },
            hint: { type: 'string', maxLength: 300, description: 'Indicación opcional del estudiante (tema, materia).' },
          },
        },
      },
    },
    paths: {
      '/api/jobs/adventure': {
        post: {
          tags: ['Trabajos'], summary: 'Crear en segundo plano una aventura a partir de un tema', security: [{ AppToken: [] }],
          description: 'Valida la entrada y responde `202` al instante. La generación continúa en el servidor aunque el cliente se desconecte. Consulta el avance con `GET /api/jobs/{id}`.',
          requestBody: { required: true, content: json({ $ref: '#/components/schemas/AdventureRequest' }, { text: 'Tema: el sistema inmune', history: [] }) },
          responses: {
            202: { description: 'Trabajo creado.', content: json({ $ref: '#/components/schemas/JobCreated' }, { jobId: '3f0c2b1e-8d5a-4c7e-9a31-5b6f2d1e7a90', status: 'pending' }) },
            400: err('Falta `text`, es demasiado largo o el JSON es inválido.', "Falta 'text'"),
            401: err('Token incorrecto o ausente.', 'Token incorrecto'),
            429: err('Límite de uso excedido, o ya hay demasiadas generaciones en curso.', 'Hay demasiadas aventuras generándose ahora mismo. Intenta en un minuto.'),
            503: err('El servidor guarda demasiados trabajos.', 'Servidor ocupado. Intenta en un minuto.'),
          },
        },
      },
      '/api/jobs/notes': {
        post: {
          tags: ['Trabajos'], summary: 'Crear en segundo plano una aventura a partir de una foto de apuntes', security: [{ AppToken: [] }],
          description: 'Igual que `/api/notes`, pero responde `202` al instante. La imagen se valida antes de crear el trabajo.',
          requestBody: { required: true, content: json({ $ref: '#/components/schemas/NotesRequest' }, { imageBase64: '/9j/4AAQSkZJRg==', mimeType: 'image/jpeg', hint: 'Biología, célula' }) },
          responses: {
            202: { description: 'Trabajo creado.', content: json({ $ref: '#/components/schemas/JobCreated' }, { jobId: '3f0c2b1e-8d5a-4c7e-9a31-5b6f2d1e7a90', status: 'pending' }) },
            400: err('Falta la imagen, el formato no es JPEG/PNG/WebP, o la imagen no es válida.', 'Formato no permitido (usa JPEG, PNG o WebP)'),
            401: err('Token incorrecto o ausente.', 'Token incorrecto'),
            413: err('La imagen supera el tamaño máximo.', 'La imagen es demasiado grande'),
            429: err('Límite de uso excedido, o ya hay demasiadas generaciones en curso.', 'Hay demasiadas aventuras generándose ahora mismo. Intenta en un minuto.'),
            503: err('El servidor guarda demasiados trabajos.', 'Servidor ocupado. Intenta en un minuto.'),
          },
        },
      },
      '/api/jobs/{id}': {
        get: {
          tags: ['Trabajos'], summary: 'Consultar el estado de un trabajo', security: [{ AppToken: [] }],
          description: 'Devuelve `pending` mientras se genera, `done` con el `result` al terminar, o `error`. Un trabajo terminado se conserva unos 30 minutos y se puede leer varias veces. Si el servidor se reinició o el trabajo expiró, responde `404`: hay que pedir la aventura de nuevo. Consultas limitadas por IP.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: 'El `jobId` recibido al crear el trabajo.' }],
          responses: {
            200: { description: 'Estado actual del trabajo.', content: json({ $ref: '#/components/schemas/JobStatus' }, { id: '3f0c2b1e-8d5a-4c7e-9a31-5b6f2d1e7a90', kind: 'adventure', status: 'pending', ageSec: 12 }) },
            401: err('Token incorrecto o ausente.', 'Token incorrecto'),
            404: err('El trabajo no existe o ya expiró.', 'Trabajo no encontrado o expirado'),
            429: err('Demasiadas consultas de estado.', 'Demasiadas consultas de estado'),
          },
        },
      },
      '/healthz': {
        get: {
          tags: ['Sistema'], summary: 'Chequeo de vida (público)', description: 'Sin autenticación. Lo usa Railway para comprobar que el servicio responde.', security: [],
          responses: { 200: { description: 'El servicio está vivo.', content: json({ type: 'object', properties: { ok: { type: 'boolean' } } }, { ok: true }) } },
        },
      },
      '/health': {
        get: {
          tags: ['Sistema'], summary: 'Estado y modelo', description: 'Sirve para "Probar conexión" desde la app: confirma el token y devuelve el modelo configurado.', security: [{ AppToken: [] }],
          responses: {
            200: { description: 'Token válido.', content: json({ type: 'object', properties: { ok: { type: 'boolean' }, model: { type: 'string' }, jobs: { type: 'boolean', description: 'true si el servidor soporta trabajos en segundo plano.' } } }, { ok: true, model, jobs: true }) },
            401: err('Token incorrecto o ausente.', 'Token incorrecto'),
          },
        },
      },
      '/api/adventure': {
        post: {
          tags: ['Aventuras'], summary: 'Crear una aventura a partir de un tema', security: [{ AppToken: [] }],
          description: 'Envía el texto del estudiante (y el historial opcional). Devuelve un mensaje y, si el texto pide un tema de estudio, una aventura validada. Puede tardar varios segundos.',
          requestBody: { required: true, content: json({ $ref: '#/components/schemas/AdventureRequest' }, { text: 'Tema: el sistema inmune', history: [] }) },
          responses: {
            200: { description: 'Respuesta de la IA, validada.', content: json({ $ref: '#/components/schemas/Reply' }, { mensaje: 'Listo, aquí tienes tu aventura.', aventura: exampleAdventure }) },
            400: err('Falta `text`, o es demasiado largo, o el JSON es inválido.', "Falta 'text'"),
            401: err('Token incorrecto o ausente.', 'Token incorrecto'),
            429: err('Límite de uso excedido o la IA no tiene cuota. Revisa el encabezado `Retry-After` cuando exista.', 'Demasiadas solicitudes'),
            502: err('La IA falló, tardó demasiado o no devolvió una aventura válida tras 3 intentos.', 'Gemini no devolvió una aventura válida: enemigo necesita 5 preguntas'),
          },
        },
      },
      '/api/notes': {
        post: {
          tags: ['Aventuras'], summary: 'Crear una aventura a partir de una foto de apuntes', security: [{ AppToken: [] }],
          description: 'Envía la foto en base64. Si la imagen no contiene apuntes legibles, la respuesta trae solo `mensaje` (sin `aventura`).',
          requestBody: { required: true, content: json({ $ref: '#/components/schemas/NotesRequest' }, { imageBase64: '/9j/4AAQSkZJRg==', mimeType: 'image/jpeg', hint: 'Biología, célula' }) },
          responses: {
            200: { description: 'Respuesta de la IA, validada.', content: json({ $ref: '#/components/schemas/Reply' }, { mensaje: 'Leí tus apuntes y armé la aventura.', aventura: exampleAdventure }) },
            400: err('Falta la imagen, el formato no es JPEG/PNG/WebP, o la imagen no es válida.', 'Formato no permitido (usa JPEG, PNG o WebP)'),
            401: err('Token incorrecto o ausente.', 'Token incorrecto'),
            413: err('La imagen supera el tamaño máximo.', 'La imagen es demasiado grande'),
            429: err('Límite de uso excedido o la IA no tiene cuota.', 'Demasiadas solicitudes'),
            502: err('La IA falló, tardó demasiado o no devolvió una aventura válida.', 'Gemini tardó demasiado.'),
          },
        },
      },
    },
  };
}
