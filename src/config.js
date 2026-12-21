// ═══════════════════════════════════════════════════════════════
//  src/config.js
//  Configuración centralizada del juego VibeCraft.
// ═══════════════════════════════════════════════════════════════

export const CONFIG = Object.freeze({
  // ── Movimiento del jugador ──────────────────────────────────
  MOVE_SPEED      : 5.0,
  SPRINT_SPEED    : 7.2,
  SNEAK_SPEED     : 2.2,
  SWIM_SPEED      : 3.2,
  FLY_SPEED       : 11.0,
  JUMP_FORCE      : 8.0,
  GRAVITY         : -20.0,

  // ── Cuerpo del jugador ──────────────────────────────────────
  PLAYER_HEIGHT   : 1.8,
  PLAYER_WIDTH    : 0.6,
  EYE_HEIGHT      : 1.6,
  SNEAK_EYE_HEIGHT: 1.35,

  // ── Supervivencia (salud, hambre, oxígeno) ──────────────────
  MAX_HEALTH      : 20,
  MAX_HUNGER      : 20,
  MAX_OXYGEN      : 20,

  // ── Sistema de Chunks ────────────────────────────────────────
  //  CHUNK_SIZE      : lado en bloques de un chunk (X y Z).
  //  RENDER_DISTANCE : radio en chunks alrededor del jugador.
  CHUNK_SIZE      : 16,
  RENDER_DISTANCE : 6,

  // ── Compatibilidad con player.js ─────────────────────────────
  //  WORLD_SIZE ya NO controla la generación de terreno.
  //  Se retiene ÚNICAMENTE para la barrera de seguridad en player.js.
  WORLD_SIZE      : 208,

  // ── Interacción ─────────────────────────────────────────────
  MAX_REACH       : 5.0,
});

/**
 * SETTINGS — Configuración mutable en tiempo de ejecución
 * controlada desde el menú de Opciones.
 */
export const SETTINGS = {
  renderDistance: CONFIG.RENDER_DISTANCE,
  fov           : 75,
  sensitivity   : 1.0,
  volume        : 1.0,
  shadows       : true,
  shaders       : true,
};

/**
 * HALF_W — Semiancho del jugador.
 * Exportado por separado porque lo usan player.js e interaction.js.
 */
export const HALF_W = CONFIG.PLAYER_WIDTH / 2;  // = 0.3