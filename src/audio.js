// ═══════════════════════════════════════════════════════════════
//  src/audio.js  —  VibeCraft · Sistema de Audio Espacial & Sintetizado
//  ─────────────────────────────────────────────────────────────
//  Responsabilidades:
//    1. Instanciar THREE.AudioListener sobre la cámara y un nodo
//       masterGain para control de volumen global (0..1)
//    2. Cargar los assets .ogg con THREE.AudioLoader como AudioBuffers
//       y reproducirlos mediante AudioBufferSourceNode ligeros
//       (voces superpuestas sin cortes abruptos, detune ±150 cents)
//    3. Sintetizar sonidos procedurales WebAudio específicos por
//       material (piedra, madera, arena/grava/nieve, cristal) y eventos
//       (salpicadura, daño, explosión TNT, clic UI, comer, pop)
// ═══════════════════════════════════════════════════════════════

import * as THREE from 'three';

// ── Estado de módulo (singleton) ────────────────────────────────
/** @type {THREE.AudioListener|null} */
let listener = null;

/** @type {GainNode|null} */
let masterGain = null;

/** @type {AudioBuffer|null} */
let noiseBuffer = null;

/** @type {number} */
let masterVolume = 1.0;

/**
 * Diccionario de buffers decodificados indexados por clave de asset.
 * @type {Record<string, { buffer: AudioBuffer, volume: number }>}
 */
const buffers = {};

// ── Utilidades WebAudio ─────────────────────────────────────────

/**
 * Devuelve el AudioContext activo si el audio está inicializado.
 * @returns {AudioContext|null}
 */
function _getContext() {
  if (!listener || !listener.context) return null;
  return listener.context;
}

/**
 * Devuelve (o genera una sola vez) un buffer de ruido blanco reutilizable.
 * @param {AudioContext} ctx
 * @returns {AudioBuffer}
 */
function _getNoiseBuffer(ctx) {
  if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) {
    return noiseBuffer;
  }
  const length = Math.floor(ctx.sampleRate * 1.5);
  const buf = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  noiseBuffer = buf;
  return buf;
}

/**
 * Nodo de salida maestro (masterGain → listener.getInput()).
 * @param {AudioContext} ctx
 * @returns {AudioNode}
 */
function _getOutput(ctx) {
  if (masterGain) return masterGain;
  if (listener && typeof listener.getInput === 'function') {
    return listener.getInput();
  }
  return ctx.destination;
}

/**
 * Reproduce un AudioBuffer precargado usando un AudioBufferSourceNode
 * independiente por disparo (soporta voces superpuestas sin cortes).
 * Aplica variación de pitch aleatoria ±150 cents (anti-machine-gun).
 *
 * @param {string} key          — Clave en `buffers`
 * @param {number} [volScale=1] — Multiplicador opcional de volumen
 * @param {number} [detuneBias=0] — Desplazamiento base en cents
 * @returns {boolean} true si el buffer existía y se reprodujo
 */
function _play(key, volScale = 1.0, detuneBias = 0) {
  const ctx = _getContext();
  const entry = buffers[key];
  if (!ctx || !entry || !entry.buffer) return false;
  if (ctx.state === 'suspended') return false;

  const src = ctx.createBufferSource();
  src.buffer = entry.buffer;
  if (src.detune) {
    src.detune.value = detuneBias + (Math.random() - 0.5) * 300;
  }

  const gain = ctx.createGain();
  gain.gain.value = Math.max(0, entry.volume * volScale);

  src.connect(gain);
  gain.connect(_getOutput(ctx));
  src.start(0);
  return true;
}

/**
 * Carga un archivo .ogg de ./assets/sounds/ como AudioBuffer.
 * @param {string} key
 * @param {string} file
 * @param {number} volume
 */
function _loadSound(key, file, volume = 0.6) {
  const loader = new THREE.AudioLoader();
  loader.load(
    `./assets/sounds/${file}`,
    (buffer) => {
      buffers[key] = { buffer, volume };
    },
    undefined,
    (err) => {
      console.warn(`[Audio] No se pudo cargar "${file}":`, err);
    }
  );
}

// ═══════════════════════════════════════════════════════════════
//  🧱  CLASIFICACIÓN DE MATERIALES DE BLOQUE
// ═══════════════════════════════════════════════════════════════

const GLASS_TYPES = new Set(['glass', 'ice', 'glowstone']);
const STONE_TYPES = new Set([
  'stone', 'cobblestone', 'bedrock',
  'coal_ore', 'iron_ore', 'gold_ore', 'diamond_ore', 'redstone_ore',
  'bricks', 'stone_bricks', 'furnace', 'obsidian',
]);
const WOOD_TYPES = new Set([
  'wood', 'oak_log', 'oak_planks', 'birch_log', 'spruce_log',
  'bookshelf', 'crafting_table', 'torch',
]);
const SAND_TYPES = new Set(['sand', 'gravel', 'snow', 'clay']);
const WOOL_TYPES = new Set(['wool_white', 'wool_red', 'wool_blue', 'wool_yellow']);
const WATER_TYPES = new Set(['water', 'lava']);

function _getMaterialGroup(type) {
  if (!type) return 'grass';
  if (GLASS_TYPES.has(type)) return 'glass';
  if (STONE_TYPES.has(type)) return 'stone';
  if (WOOD_TYPES.has(type))  return 'wood';
  if (SAND_TYPES.has(type))  return 'sand';
  if (WOOL_TYPES.has(type))  return 'wool';
  if (WATER_TYPES.has(type)) return 'water';
  return 'grass';
}

// ═══════════════════════════════════════════════════════════════
//  🎛️  SINTETIZADORES PROCEDURALES WEBAUDIO
// ═══════════════════════════════════════════════════════════════

function _randRange(min, max) {
  return min + Math.random() * (max - min);
}

/**
 * Emite una ráfaga de ruido filtrado con envolvente exponencial.
 */
function _playFilteredNoise(ctx, {
  startTime = ctx.currentTime,
  duration = 0.12,
  filterType = 'bandpass',
  freqStart = 1000,
  freqEnd = freqStart,
  Q = 1.2,
  gain = 0.25,
  attack = 0.004,
}) {
  const src = ctx.createBufferSource();
  src.buffer = _getNoiseBuffer(ctx);
  // Offset aleatorio en el buffer de ruido para que cada disparo suene único
  const offset = Math.random() * Math.max(0.01, src.buffer.duration - duration - 0.05);

  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.Q.setValueAtTime(Q, startTime);
  filter.frequency.setValueAtTime(Math.max(20, freqStart), startTime);
  if (freqEnd !== freqStart) {
    filter.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), startTime + duration);
  }

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, startTime);
  env.gain.linearRampToValueAtTime(Math.max(0.0002, gain), startTime + attack);
  env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

  src.connect(filter);
  filter.connect(env);
  env.connect(_getOutput(ctx));

  src.start(startTime, offset, duration + 0.02);
}

/**
 * Emite un tono corto (oscilador con barrido de frecuencia y envolvente).
 */
function _playTone(ctx, {
  startTime = ctx.currentTime,
  duration = 0.1,
  type = 'triangle',
  freqStart = 200,
  freqEnd = freqStart,
  gain = 0.25,
  attack = 0.003,
}) {
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(Math.max(20, freqStart), startTime);
  if (freqEnd !== freqStart) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), startTime + duration);
  }

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, startTime);
  env.gain.linearRampToValueAtTime(Math.max(0.0002, gain), startTime + attack);
  env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

  osc.connect(env);
  env.connect(_getOutput(ctx));

  osc.start(startTime);
  osc.stop(startTime + duration + 0.015);
}

// ── Sonidos de materiales ───────────────────────────────────────

function _synthStoneBreak(ctx) {
  const now = ctx.currentTime;
  const p = _randRange(0.88, 1.14);
  // Crujido grave-medio nítido
  _playFilteredNoise(ctx, {
    startTime: now,
    duration: 0.15,
    filterType: 'bandpass',
    freqStart: 780 * p,
    freqEnd: 340 * p,
    Q: 1.4,
    gain: 0.36,
  });
  _playTone(ctx, {
    startTime: now,
    duration: 0.11,
    type: 'triangle',
    freqStart: 175 * p,
    freqEnd: 62 * p,
    gain: 0.34,
  });
  // Segundo impacto breve de escombros
  _playFilteredNoise(ctx, {
    startTime: now + 0.035,
    duration: 0.09,
    filterType: 'bandpass',
    freqStart: 1200 * p,
    freqEnd: 520 * p,
    Q: 1.8,
    gain: 0.18,
  });
}

function _synthStonePlace(ctx) {
  const now = ctx.currentTime;
  const p = _randRange(0.90, 1.12);
  _playTone(ctx, {
    startTime: now,
    duration: 0.085,
    type: 'triangle',
    freqStart: 190 * p,
    freqEnd: 85 * p,
    gain: 0.30,
  });
  _playFilteredNoise(ctx, {
    startTime: now,
    duration: 0.07,
    filterType: 'bandpass',
    freqStart: 950 * p,
    freqEnd: 480 * p,
    Q: 1.6,
    gain: 0.24,
  });
}

function _synthWoodKnock(ctx, isBreak) {
  const now = ctx.currentTime;
  const p = _randRange(0.88, 1.14);
  const scale = isBreak ? 1.0 : 0.78;
  // Golpe hueco característico de madera (dos resonancias)
  _playTone(ctx, {
    startTime: now,
    duration: isBreak ? 0.12 : 0.085,
    type: 'triangle',
    freqStart: 255 * p,
    freqEnd: 130 * p,
    gain: 0.34 * scale,
  });
  _playTone(ctx, {
    startTime: now,
    duration: isBreak ? 0.085 : 0.06,
    type: 'sine',
    freqStart: 460 * p,
    freqEnd: 290 * p,
    gain: 0.20 * scale,
  });
  _playFilteredNoise(ctx, {
    startTime: now,
    duration: isBreak ? 0.09 : 0.055,
    filterType: 'bandpass',
    freqStart: 1100 * p,
    freqEnd: 650 * p,
    Q: 2.2,
    gain: 0.18 * scale,
  });
}

function _synthWoodStep(ctx) {
  const now = ctx.currentTime;
  const p = _randRange(0.90, 1.12);
  _playTone(ctx, {
    startTime: now,
    duration: 0.055,
    type: 'triangle',
    freqStart: 230 * p,
    freqEnd: 135 * p,
    gain: 0.16,
  });
  _playFilteredNoise(ctx, {
    startTime: now,
    duration: 0.04,
    filterType: 'bandpass',
    freqStart: 900 * p,
    Q: 2.0,
    gain: 0.08,
  });
}

function _synthSandSound(ctx, mode) {
  const now = ctx.currentTime;
  const p = _randRange(0.88, 1.14);
  const isBreak = mode === 'break';
  const isStep  = mode === 'step';
  _playFilteredNoise(ctx, {
    startTime: now,
    duration: isBreak ? 0.16 : isStep ? 0.09 : 0.10,
    filterType: 'bandpass',
    freqStart: (isBreak ? 1650 : 1400) * p,
    freqEnd: (isBreak ? 950 : 1050) * p,
    Q: 0.95,
    gain: isBreak ? 0.30 : isStep ? 0.16 : 0.22,
    attack: 0.01,
  });
  if (isBreak) {
    _playFilteredNoise(ctx, {
      startTime: now + 0.03,
      duration: 0.11,
      filterType: 'highpass',
      freqStart: 2400 * p,
      Q: 0.7,
      gain: 0.12,
      attack: 0.008,
    });
  }
}

function _synthGlassShatter(ctx) {
  const now = ctx.currentTime;
  // 4 fragmentos cristalinos agudos escalonados
  const shardCount = 4;
  for (let i = 0; i < shardCount; i++) {
    const t = now + i * _randRange(0.015, 0.032);
    const freq = _randRange(1900, 4600);
    _playTone(ctx, {
      startTime: t,
      duration: _randRange(0.09, 0.19),
      type: i % 2 === 0 ? 'sine' : 'triangle',
      freqStart: freq,
      freqEnd: freq * _randRange(0.75, 0.94),
      gain: _randRange(0.10, 0.17),
      attack: 0.002,
    });
  }
  // Chispa aguda de ruido cristalino
  _playFilteredNoise(ctx, {
    startTime: now,
    duration: 0.16,
    filterType: 'highpass',
    freqStart: 3600,
    freqEnd: 2200,
    Q: 0.8,
    gain: 0.22,
    attack: 0.002,
  });
}

function _synthGlassPlace(ctx) {
  const now = ctx.currentTime;
  const freq = _randRange(2100, 2700);
  _playTone(ctx, {
    startTime: now,
    duration: 0.07,
    type: 'sine',
    freqStart: freq,
    freqEnd: freq * 0.9,
    gain: 0.15,
    attack: 0.002,
  });
  _playFilteredNoise(ctx, {
    startTime: now,
    duration: 0.045,
    filterType: 'highpass',
    freqStart: 2800,
    Q: 1.0,
    gain: 0.10,
  });
}

function _synthGrassFallback(ctx, isBreak) {
  const now = ctx.currentTime;
  const p = _randRange(0.9, 1.1);
  _playFilteredNoise(ctx, {
    startTime: now,
    duration: isBreak ? 0.13 : 0.09,
    filterType: 'bandpass',
    freqStart: 850 * p,
    freqEnd: 420 * p,
    Q: 1.1,
    gain: isBreak ? 0.26 : 0.20,
  });
}

function _synthPopFallback(ctx) {
  const now = ctx.currentTime;
  const p = _randRange(0.92, 1.12);
  _playTone(ctx, {
    startTime: now,
    duration: 0.065,
    type: 'sine',
    freqStart: 420 * p,
    freqEnd: 920 * p,
    gain: 0.24,
    attack: 0.003,
  });
}

// ═══════════════════════════════════════════════════════════════
//  🚀  INICIALIZACIÓN PÚBLICA Y CONTROL DE VOLUMEN
// ═══════════════════════════════════════════════════════════════

/**
 * Inicializa el sistema de audio y carga los assets .ogg.
 * @param {THREE.Camera} camera — La cámara principal de la escena
 */
export function initAudio(camera) {
  listener = new THREE.AudioListener();
  camera.add(listener);

  const ctx = listener.context;
  if (ctx) {
    masterGain = ctx.createGain();
    masterGain.gain.value = masterVolume;
    masterGain.connect(listener.getInput());
    _getNoiseBuffer(ctx);
  }

  _loadSound('step_grass',  'step_grass.ogg',  0.55);
  _loadSound('step_stone',  'step_stone.ogg',  0.55);
  _loadSound('pop',         'pop.ogg',         0.70);
  _loadSound('break_grass', 'break_grass.ogg', 0.75);
  _loadSound('place_grass', 'place_grass.ogg', 0.75);

  console.info('[Audio] Sistema de audio inicializado (voces superpuestas + síntesis WebAudio).');
}

/**
 * Ajusta el volumen maestro global [0..1].
 * @param {number} vol
 */
export function setMasterVolume(vol) {
  const clamped = Math.max(0, Math.min(1, Number(vol)));
  if (!Number.isFinite(clamped)) return;
  masterVolume = clamped;

  const ctx = _getContext();
  if (masterGain && ctx) {
    masterGain.gain.setTargetAtTime(masterVolume, ctx.currentTime, 0.015);
  }
  if (listener && typeof listener.setMasterVolume === 'function') {
    listener.setMasterVolume(masterVolume);
  }
}

/**
 * Reanuda el AudioContext si está suspendido por la Política de Autoplay.
 */
export function resumeAudio() {
  const ctx = _getContext();
  if (ctx && ctx.state === 'suspended') {
    ctx.resume();
    console.info('[Audio] AudioContext reanudado con éxito.');
  }
}

// ═══════════════════════════════════════════════════════════════
//  🎵  API PÚBLICA DE EFECTOS DE SONIDO
// ═══════════════════════════════════════════════════════════════

/**
 * Reproduce el sonido de paso adecuado según la superficie.
 * @param {string|null} type — Tipo del bloque bajo el jugador
 */
export function playStepSound(type) {
  if (!type) return;
  const ctx = _getContext();
  if (!ctx || ctx.state === 'suspended') return;

  const group = _getMaterialGroup(type);
  if (group === 'stone' || group === 'glass') {
    if (!_play('step_stone')) _synthStonePlace(ctx);
  } else if (group === 'wood') {
    _synthWoodStep(ctx);
  } else if (group === 'sand') {
    _synthSandSound(ctx, 'step');
  } else if (group === 'water') {
    playSplashSound();
  } else {
    if (!_play('step_grass')) _synthGrassFallback(ctx, false);
  }
}

/**
 * Reproduce el sonido de "pop" (pickup / interacción genérica).
 */
export function playPopSound() {
  const ctx = _getContext();
  if (!ctx || ctx.state === 'suspended') return;
  if (!_play('pop')) {
    _synthPopFallback(ctx);
  }
}

/**
 * Reproduce el sonido de rotura específico por material del bloque.
 * @param {string|null} type — Tipo del bloque roto
 */
export function playBreakSound(type) {
  const ctx = _getContext();
  if (!ctx || ctx.state === 'suspended') return;

  const group = _getMaterialGroup(type);
  if (group === 'glass') {
    _synthGlassShatter(ctx);
  } else if (group === 'stone') {
    _synthStoneBreak(ctx);
  } else if (group === 'wood') {
    _synthWoodKnock(ctx, true);
  } else if (group === 'sand') {
    _synthSandSound(ctx, 'break');
  } else {
    if (!_play('break_grass')) _synthGrassFallback(ctx, true);
  }
}

/**
 * Reproduce el sonido de colocación específico por material del bloque.
 * @param {string|null} type — Tipo del bloque colocado
 */
export function playPlaceSound(type) {
  const ctx = _getContext();
  if (!ctx || ctx.state === 'suspended') return;

  const group = _getMaterialGroup(type);
  if (group === 'stone') {
    _synthStonePlace(ctx);
  } else if (group === 'wood') {
    _synthWoodKnock(ctx, false);
  } else if (group === 'glass') {
    _synthGlassPlace(ctx);
  } else if (group === 'sand') {
    _synthSandSound(ctx, 'place');
  } else {
    if (!_play('place_grass')) _synthGrassFallback(ctx, false);
  }
}

/**
 * Sonido de daño del jugador ("oof" / golpe sordo clásico).
 */
export function playHurtSound() {
  const ctx = _getContext();
  if (!ctx || ctx.state === 'suspended') return;

  const now = ctx.currentTime;
  const p = _randRange(0.90, 1.12);

  // Golpe seco grave-medio
  _playTone(ctx, {
    startTime: now,
    duration: 0.15,
    type: 'sawtooth',
    freqStart: 165 * p,
    freqEnd: 58 * p,
    gain: 0.28,
    attack: 0.004,
  });
  _playTone(ctx, {
    startTime: now,
    duration: 0.13,
    type: 'triangle',
    freqStart: 240 * p,
    freqEnd: 90 * p,
    gain: 0.24,
    attack: 0.003,
  });
  // Palmada de impacto
  _playFilteredNoise(ctx, {
    startTime: now,
    duration: 0.085,
    filterType: 'bandpass',
    freqStart: 620 * p,
    freqEnd: 280 * p,
    Q: 1.5,
    gain: 0.26,
  });
}

/**
 * Sonido de salpicadura de agua (entrar/salir del agua).
 */
export function playSplashSound() {
  const ctx = _getContext();
  if (!ctx || ctx.state === 'suspended') return;

  const now = ctx.currentTime;
  const p = _randRange(0.88, 1.15);

  // Barrido de ruido acuático
  _playFilteredNoise(ctx, {
    startTime: now,
    duration: 0.30,
    filterType: 'bandpass',
    freqStart: 1750 * p,
    freqEnd: 420 * p,
    Q: 0.85,
    gain: 0.30,
    attack: 0.012,
  });

  // Burbujas ascendentes sutiles
  for (let i = 0; i < 3; i++) {
    const t = now + 0.03 + i * _randRange(0.035, 0.065);
    const f = _randRange(260, 440) * p;
    _playTone(ctx, {
      startTime: t,
      duration: 0.065,
      type: 'sine',
      freqStart: f,
      freqEnd: f * 1.9,
      gain: 0.09,
      attack: 0.004,
    });
  }
}

/**
 * Sonido de explosión de TNT (estruendo grave + onda expansiva).
 */
export function playExplosionSound() {
  const ctx = _getContext();
  if (!ctx || ctx.state === 'suspended') return;

  const now = ctx.currentTime;
  const p = _randRange(0.92, 1.08);

  // Sub-bass boom profundo
  _playTone(ctx, {
    startTime: now,
    duration: 0.72,
    type: 'sine',
    freqStart: 98 * p,
    freqEnd: 24 * p,
    gain: 0.55,
    attack: 0.005,
  });

  // Estallido inicial agudo
  _playFilteredNoise(ctx, {
    startTime: now,
    duration: 0.14,
    filterType: 'bandpass',
    freqStart: 1400 * p,
    freqEnd: 350 * p,
    Q: 0.7,
    gain: 0.48,
    attack: 0.003,
  });

  // Rugido prolongado de baja frecuencia
  _playFilteredNoise(ctx, {
    startTime: now + 0.02,
    duration: 0.90,
    filterType: 'lowpass',
    freqStart: 880 * p,
    freqEnd: 110 * p,
    Q: 0.9,
    gain: 0.46,
    attack: 0.015,
  });
}

/**
 * Sonido nítido de clic de botón estilo Minecraft UI.
 */
export function playClickSound() {
  const ctx = _getContext();
  if (!ctx || ctx.state === 'suspended') return;

  const now = ctx.currentTime;
  _playTone(ctx, {
    startTime: now,
    duration: 0.038,
    type: 'square',
    freqStart: 860,
    freqEnd: 520,
    gain: 0.11,
    attack: 0.002,
  });
  _playFilteredNoise(ctx, {
    startTime: now,
    duration: 0.025,
    filterType: 'highpass',
    freqStart: 1800,
    Q: 1.0,
    gain: 0.08,
    attack: 0.001,
  });
}

/**
 * Sonido de comer (mordiscos crujientes rápidos).
 */
export function playEatSound() {
  const ctx = _getContext();
  if (!ctx || ctx.state === 'suspended') return;

  const now = ctx.currentTime;
  for (let i = 0; i < 2; i++) {
    const t = now + i * 0.085;
    const p = _randRange(0.88, 1.15);
    _playFilteredNoise(ctx, {
      startTime: t,
      duration: 0.06,
      filterType: 'bandpass',
      freqStart: 1250 * p,
      freqEnd: 700 * p,
      Q: 1.4,
      gain: 0.24,
      attack: 0.004,
    });
    _playTone(ctx, {
      startTime: t,
      duration: 0.045,
      type: 'triangle',
      freqStart: 220 * p,
      freqEnd: 120 * p,
      gain: 0.14,
      attack: 0.003,
    });
  }
}