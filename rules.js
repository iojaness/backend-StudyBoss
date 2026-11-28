// Reglas y validación del JSON que devuelve Gemini (el mismo contrato que valida la app).
export const RULES = { MIN_ENEMIGOS: 2, MAX_ENEMIGOS: 3, PREG_ENEMIGO: 5, PREG_JEFE: 7 };

// Nombres de sprites que existen en la app (src/sprites.js). Gemini solo puede elegir de aquí.
export const ENEMY_SPRITES = {
  slime_verde: 'slime verde', slime_morado: 'slime morado', slime_rojo: 'slime rojo', calavera: 'calavera de hueso',
  calavera_gris: 'calavera gris', calavera_naranja: 'calavera naranja', calavera_pirata: 'calavera pirata',
  esqueleto: 'esqueleto', calavera_sangrienta: 'calavera sangrienta', fantasma: 'fantasma', arana_morada: 'araña morada',
  arana_dorada: 'araña dorada', rana: 'rana', bestia_roca: 'bestia de roca', serpiente: 'serpiente', cangrejo: 'cangrejo',
  estrella_roja: 'estrella de mar roja', estrella_morada: 'estrella de mar morada', hongo_rojo: 'hongo rojo',
  hongo_azul: 'hongo azul', calavera_morada: 'calavera morada',
};
export const BOSS_SPRITES = {
  rey_slime: 'slime rey con corona', rey_calavera: 'calavera rey con corona', reina_arana: 'araña reina con corona',
  lich: 'lich: calavera con sombrero de mago', calavera_demonio: 'calavera demonio con cuernos', cofre_mimico: 'cofre mímico',
};

const str = (x) => typeof x === 'string' && x.trim().length > 0;

function checkCombatant(e, min, quien) {
  if (!e || !str(e.nombre)) throw new Error(`${quien} sin nombre`);
  if (!Array.isArray(e.preguntas) || e.preguntas.length < min) throw new Error(`${quien} necesita ${min} preguntas`);
  e.preguntas.slice(0, min).forEach((p, i) => {
    if (!p || !str(p.enunciado)) throw new Error(`${quien}: pregunta ${i + 1} sin enunciado`);
    if (!Array.isArray(p.opciones) || p.opciones.length !== 4 || !p.opciones.every(str)) throw new Error(`${quien}: pregunta ${i + 1} debe tener 4 opciones`);
    if (!Number.isInteger(p.correcta) || p.correcta < 0 || p.correcta > 3) throw new Error(`${quien}: pregunta ${i + 1} con 'correcta' fuera de 0-3`);
    if (typeof p.explicacion !== 'string') throw new Error(`${quien}: pregunta ${i + 1} sin explicación`);
  });
}

// Valida y recorta: enemigos con 5 preguntas, jefe con 7. Lanza Error si no cumple.
export function validateAndTrim(a) {
  if (!a || typeof a !== 'object') throw new Error('aventura vacía');
  if (!str(a.titulo)) throw new Error("falta 'titulo'");
  if (!Array.isArray(a.enemigos) || a.enemigos.length < RULES.MIN_ENEMIGOS) throw new Error(`se necesitan al menos ${RULES.MIN_ENEMIGOS} enemigos`);
  const enemigos = a.enemigos.slice(0, RULES.MAX_ENEMIGOS);
  enemigos.forEach((e) => checkCombatant(e, RULES.PREG_ENEMIGO, 'enemigo'));
  checkCombatant(a.jefe, RULES.PREG_JEFE, 'jefe');
  const trim = (e, n, sprites) => ({
    nombre: e.nombre.trim(), sprite: Object.hasOwn(sprites, e.sprite) ? e.sprite : undefined,
    preguntas: e.preguntas.slice(0, n).map((p) => ({ enunciado: p.enunciado.trim(), opciones: p.opciones.map((o) => o.trim()), correcta: p.correcta, explicacion: p.explicacion.trim() })),
  });
  return {
    titulo: a.titulo.trim(),
    enemigos: enemigos.map((e) => trim(e, RULES.PREG_ENEMIGO, ENEMY_SPRITES)),
    jefe: trim(a.jefe, RULES.PREG_JEFE, BOSS_SPRITES),
  };
}
