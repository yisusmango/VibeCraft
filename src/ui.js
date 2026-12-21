import { sendChatMessage } from './multiplayer.js';
import { MATERIALS }       from './world.js';
import * as BlocksMod      from './blocks.js';
import * as TexturesMod    from './textures.js';
import * as AudioMod       from './audio.js';
import { SETTINGS }        from './config.js';

// ═══════════════════════════════════════════════════════════════
//  src/ui.js — VibeCraft 1.0 · Minecraft Edition UI & Inventory
//  ─────────────────────────────────────────────────────────────
//  Responsabilidades:
//    • Menú principal (splash texts aleatorios, username, skin,
//      modal de creación de mundo, modal de opciones)
//    • HUD limpio estilo Minecraft:
//      – Pantalla de debug F3 / F2 (FPS, XYZ, Chunk, Biome, Facing…)
//      – Barras de supervivencia (10 corazones, 10 hambre, 10 oxígeno, XP)
//      – Nombre flotante del objeto en mano (fade out 2s)
//      – Overlays de bajo el agua, daño y pantalla de muerte
//    • Inventario Creativo (búsqueda, pestañas, catálogo infinito)
//    • Inventario Supervivencia (stacks 1-64, crafteo 2×2)
//    • Mesa de Crafteo (3×3) con recetas clásicas de Minecraft
//    • Chat con comandos slash (/time, /gamemode, /tp, /give)
// ═══════════════════════════════════════════════════════════════

const BLOCKS = BlocksMod.BLOCKS ?? {};
const resolveBlockId = BlocksMod.resolveBlockId ?? (t => t);

// ── Splash texts estilo Minecraft ────────────────────────────────
const SPLASH_TEXTS = [
  '100% Voxel Powered!',
  '¡Ahora con biomas y cuevas!',
  'Creeper? Aww man!',
  '¡Hecho con Three.js!',
  'Also try Minecraft!',
  '¡Cuidado con los Zombies!',
  '64 bloques por stack!',
  '¡Craftea tu mesa 3x3!',
  'Pulsa F3 para Debug!',
  '¡Nubes volumétricas!',
  'Diggy Diggy Hole!',
  '¡Sobrevive a la noche!',
  'Open Source & WebGL!',
  '¡Pica hacia abajo! (No lo hagas)',
];

// ── Estado global de UI ──────────────────────────────────────────
let _controls           = null;
let _callbacks          = {};
let _optionsCallback    = null;
let _createWorldCb      = null;

let currentGamemode     = 'creative';   // 'creative' | 'survival'
let isChatting          = false;
let isInventoryOpen     = false;
let isCraftingTableMode = false;
let isOptionsOpen       = false;
let isCreateModalOpen   = false;
let isDeathScreenOpen   = false;
let isDebugOpen         = false;

// Estado de opciones
const uiOptions = {
  renderDistance: SETTINGS?.renderDistance ?? 5,
  fov:            SETTINGS?.fov ?? 75,
  sensitivity:    SETTINGS?.sensitivity ?? 1.0,
  volume:         SETTINGS?.volume ?? 1.0,
  shadows:        SETTINGS?.shadows ?? true,
  shaders:        SETTINGS?.shaders ?? true,
  gamemode:       'creative',
};

// FPS smoothing para F3
let _lastHudTime = performance.now();
let _smoothFps   = 60;

// Timer para fade-out de #held-item-name
let _heldNameTimer = null;

// Timer para flash de daño
let _damageTimer = null;

// ═══════════════════════════════════════════════════════════════
//  🛡️  UTILIDADES: escapeHtml & nombres de bloques
// ═══════════════════════════════════════════════════════════════

/**
 * Escapa caracteres HTML peligrosos para prevenir XSS en chat y listas.
 * @param {string} str
 * @returns {string}
 */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getBlockDisplayName(type) {
  if (!type) return '';
  const id = resolveBlockId(type);
  if (BLOCKS[id]?.name) return BLOCKS[id].name;
  return String(id)
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function playClick() {
  try {
    AudioMod.playClickSound?.();
  } catch (_) { /* audio opcional */ }
}

function isTypingInInput() {
  const tag = document.activeElement?.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

// ═══════════════════════════════════════════════════════════════
//  🎒  INVENTARIO — ESTADO GLOBAL
//  Índices 0-8  → Hotbar (9 slots)
//  Índices 9-35 → Inventario interno (27 slots)
//  Cada slot: { type: string, count: number } | null
// ═══════════════════════════════════════════════════════════════

const MAX_STACK = 64;

let inventoryState    = new Array(36).fill(null);
let cursorItem        = null;   // { type: string, count: number } | null
let selectedSlotIndex = 0;

// Grids de crafteo temporales
let craftGrid2x2 = new Array(4).fill(null);
let craftGrid3x3 = new Array(9).fill(null);
let craftResult2x2 = null;
let craftResult3x3 = null;

// Filtros del catálogo creativo
let activeCatalogCategory = 'all';
let catalogSearchQuery    = '';

export const HOTBAR_BLOCKS = [
  'grass',
  'dirt',
  'stone',
  'wood',
  'oak_planks',
  'cobblestone',
  'glass',
  'torch',
  'crafting_table',
];

function initDefaultInventory(mode = 'creative') {
  inventoryState = new Array(36).fill(null);
  if (mode === 'creative') {
    HOTBAR_BLOCKS.forEach((type, i) => {
      const id = resolveBlockId(type);
      if (BLOCKS[id] || MATERIALS[id]) {
        inventoryState[i] = { type: id, count: 64 };
      } else {
        inventoryState[i] = { type: 'stone', count: 64 };
      }
    });
  } else {
    // Survival starts with a classic starter kit (empty or minimal: 4 torches & 1 crafting table? Real MC starts empty, let's keep empty or tiny starter if needed — let's start clean empty so players gather & craft!)
    // Actually in survival starting completely empty is 1:1 Minecraft!
  }
}

initDefaultInventory('creative');

/**
 * Devuelve el tipo de bloque del slot activo del hotbar (o null si vacío).
 * @returns {string|null}
 */
export const getCurrentBlockType = () => {
  const item = inventoryState[selectedSlotIndex];
  if (!item || (currentGamemode === 'survival' && item.count <= 0)) return null;
  return item.type;
};

// ═══════════════════════════════════════════════════════════════
//  🧪  RECETAS DE CRAFTEO CLÁSICAS DE MINECRAFT
// ═══════════════════════════════════════════════════════════════

const CRAFTING_RECIPES = [
  // Logs -> 4 Oak Planks (shapeless)
  { shapeless: true, ingredients: ['wood'],       result: { type: 'oak_planks', count: 4 }, hint: '1 Madera → 4 Tablones' },
  { shapeless: true, ingredients: ['birch_log'],  result: { type: 'oak_planks', count: 4 }, hint: '1 Abedul → 4 Tablones' },
  { shapeless: true, ingredients: ['spruce_log'], result: { type: 'oak_planks', count: 4 }, hint: '1 Abeto → 4 Tablones' },

  // 4 Oak Planks (2x2) -> Crafting Table
  {
    pattern: ['PP', 'PP'],
    key: { P: 'oak_planks' },
    result: { type: 'crafting_table', count: 1 },
    hint: '4 Tablones (2×2) → Mesa de Crafteo',
  },

  // 2 Oak Planks vertical -> 4 Torches (shortcut without stick item)
  {
    pattern: ['P', 'P'],
    key: { P: 'oak_planks' },
    result: { type: 'torch', count: 4 },
    hint: '2 Tablones (vertical) → 4 Antorchas',
  },

  // Coal Ore + Oak Planks -> 6 Torches
  {
    pattern: ['C', 'P'],
    key: { C: 'coal_ore', P: 'oak_planks' },
    result: { type: 'torch', count: 6 },
    hint: 'Carbón sobre Tablón → 6 Antorchas',
  },

  // 8 Cobblestone ring (3x3) -> Furnace
  {
    pattern: ['CCC', 'C C', 'CCC'],
    key: { C: 'cobblestone' },
    result: { type: 'furnace', count: 1 },
    hint: '8 Roca (anillo 3×3) → Horno',
  },

  // 4 Stone (2x2) -> 4 Stone Bricks
  {
    pattern: ['SS', 'SS'],
    key: { S: 'stone' },
    result: { type: 'stone_bricks', count: 4 },
    hint: '4 Piedra (2×2) → 4 Ladrillos de Piedra',
  },

  // 4 Cobblestone (2x2) -> 4 Stone Bricks (convenience)
  {
    pattern: ['CC', 'CC'],
    key: { C: 'cobblestone' },
    result: { type: 'stone_bricks', count: 4 },
    hint: '4 Roca (2×2) → 4 Ladrillos de Piedra',
  },

  // 4 Clay (2x2) -> 4 Bricks
  {
    pattern: ['CC', 'CC'],
    key: { C: 'clay' },
    result: { type: 'bricks', count: 4 },
    hint: '4 Arcilla (2×2) → 4 Ladrillos',
  },

  // 4 Sand (2x2) -> 4 Glass
  {
    pattern: ['SS', 'SS'],
    key: { S: 'sand' },
    result: { type: 'glass', count: 4 },
    hint: '4 Arena (2×2) → 4 Cristal',
  },

  // 4 Torches (2x2) -> Glowstone
  {
    pattern: ['TT', 'TT'],
    key: { T: 'torch' },
    result: { type: 'glowstone', count: 1 },
    hint: '4 Antorchas (2×2) → Piedra Luminosa',
  },

  // Bookshelf (3x3: Planks top/bottom, Wool middle)
  {
    pattern: ['PPP', 'WWW', 'PPP'],
    key: { P: 'oak_planks', W: 'wool_white' },
    result: { type: 'bookshelf', count: 1 },
    hint: 'Tablones + Lana (3×3) → Librería',
  },

  // TNT (2x2: Sand + Coal)
  {
    pattern: ['SC', 'CS'],
    key: { S: 'sand', C: 'coal_ore' },
    result: { type: 'tnt', count: 1 },
    hint: '2 Arena + 2 Carbón (2×2) → TNT',
  },

  // Snow (2x2) -> Ice
  {
    pattern: ['NN', 'NN'],
    key: { N: 'snow' },
    result: { type: 'ice', count: 4 },
    hint: '4 Nieve (2×2) → 4 Hielo',
  },

  // Colored Wool (shapeless)
  { shapeless: true, ingredients: ['wool_white', 'flower_red'],    result: { type: 'wool_red',    count: 1 }, hint: 'Lana + Amapola → Lana Roja' },
  { shapeless: true, ingredients: ['wool_white', 'flower_yellow'], result: { type: 'wool_yellow', count: 1 }, hint: 'Lana + Diente de León → Lana Amarilla' },
  { shapeless: true, ingredients: ['wool_white', 'ice'],           result: { type: 'wool_blue',   count: 1 }, hint: 'Lana + Hielo → Lana Azul' },

  // Cobblestone + Coal -> 2 Stone (quick smelt)
  { shapeless: true, ingredients: ['cobblestone', 'coal_ore'], result: { type: 'stone', count: 2 }, hint: 'Roca + Carbón → 2 Piedra' },
];

/**
 * Busca la receta coincidente para un grid de crafteo (size = 2 o 3).
 * @param {Array<{type:string,count:number}|null>} grid
 * @param {number} size
 * @returns {{ type: string, count: number } | null}
 */
function matchCraftingRecipe(grid, size) {
  const nonEmpty = [];
  let minR = size, maxR = -1, minC = size, maxC = -1;

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const slot = grid[r * size + c];
      if (slot && slot.count > 0) {
        nonEmpty.push(resolveBlockId(slot.type));
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
        if (c < minC) minC = c;
        if (c > maxC) maxC = c;
      }
    }
  }

  if (nonEmpty.length === 0) return null;

  const boxH = maxR - minR + 1;
  const boxW = maxC - minC + 1;
  const sortedItems = [...nonEmpty].sort();

  for (const recipe of CRAFTING_RECIPES) {
    if (recipe.shapeless) {
      if (recipe.ingredients.length !== sortedItems.length) continue;
      const req = [...recipe.ingredients].map(resolveBlockId).sort();
      let ok = true;
      for (let i = 0; i < req.length; i++) {
        if (req[i] !== sortedItems[i]) { ok = false; break; }
      }
      if (ok) return { ...recipe.result };
    } else if (recipe.pattern) {
      const patH = recipe.pattern.length;
      const patW = recipe.pattern[0].length;
      if (patH !== boxH || patW !== boxW) continue;

      let ok = true;
      for (let r = 0; r < patH && ok; r++) {
        for (let c = 0; c < patW && ok; c++) {
          const ch = recipe.pattern[r][c];
          const expected = ch === ' ' ? null : resolveBlockId(recipe.key[ch]);
          const actualSlot = grid[(minR + r) * size + (minC + c)];
          const actual = actualSlot && actualSlot.count > 0 ? resolveBlockId(actualSlot.type) : null;
          if (expected !== actual) ok = false;
        }
      }
      if (ok) return { ...recipe.result };
    }
  }

  return null;
}

// ═══════════════════════════════════════════════════════════════
//  🎨  FALLBACK ICON PAINTERS (usados solo si textures.js falla)
// ═══════════════════════════════════════════════════════════════

function iconNoise(ctx, x0, y0, w, h, palette) {
  for (let y = y0; y < y0 + h; y++)
    for (let x = x0; x < x0 + w; x++) {
      ctx.fillStyle = palette[((x * 31 + y * 17) & 0xff) % palette.length];
      ctx.fillRect(x, y, 1, 1);
    }
}

const ICON_PAINTERS = {
  grass(ctx, w, h) {
    iconNoise(ctx, 0, (h * 0.45) | 0, w, h - ((h * 0.45) | 0), ['#8B5E3C', '#7a4d2b', '#9a6e4c']);
    iconNoise(ctx, 0, 0, w, (h * 0.45) | 0, ['#5d8a3c', '#4a7a2b', '#6a9a49']);
  },
  dirt(ctx, w, h)   { iconNoise(ctx, 0, 0, w, h, ['#8B5E3C', '#7a4d2b', '#9a6e4c', '#6a3d1c']); },
  stone(ctx, w, h)  { iconNoise(ctx, 0, 0, w, h, ['#888', '#777', '#999', '#6e6e6e']); },
  wood(ctx, w, h)   { iconNoise(ctx, 0, 0, w, h, ['#8B6340', '#7a5230', '#9a7352']); },
  leaves(ctx, w, h) { iconNoise(ctx, 0, 0, w, h, ['#2d6e1e', '#1f5214', '#3a7e28']); },
  sand(ctx, w, h)   { iconNoise(ctx, 0, 0, w, h, ['#DDD06A', '#ccc060', '#e8da78']); },
  glass(ctx, w, h) {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(180,220,242,0.38)';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, w - 2, h - 2);
  },
  water(ctx, w, h) {
    ctx.fillStyle = 'rgba(30,100,210,0.82)';
    ctx.fillRect(0, 0, w, h);
  },
  torch(ctx, w, h) {
    const cx = (w / 2) | 0;
    ctx.fillStyle = '#6b3a1f';
    ctx.fillRect(cx - 2, (h * 0.38) | 0, 4, (h * 0.56) | 0);
    ctx.fillStyle = '#ffcc00';
    ctx.fillRect(cx - 4, (h * 0.08) | 0, 9, (h * 0.34) | 0);
    ctx.fillStyle = '#ff8800';
    ctx.fillRect(cx - 2, (h * 0.12) | 0, 6, (h * 0.24) | 0);
  },
};

function paintUnknown(ctx, w, h) {
  ctx.fillStyle = '#8b00ff';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, (w / 2) | 0, (h / 2) | 0);
  ctx.fillRect((w / 2) | 0, (h / 2) | 0, w - ((w / 2) | 0), h - ((h / 2) | 0));
}

/**
 * Crea un <canvas> de 36×36 con el icono 3D del bloque usando
 * `getBlockIconCanvas` de textures.js (con fallback a ICON_PAINTERS).
 * Siempre crea un canvas nuevo copiando la imagen para no mover nodos cacheados.
 * @param {string} blockType
 * @param {number} [size=36]
 * @returns {HTMLCanvasElement}
 */
function createSlotCanvas(blockType, size = 36) {
  const canvas  = document.createElement('canvas');
  canvas.width  = size;
  canvas.height = size;
  const ctx     = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  const id = resolveBlockId(blockType);
  if (typeof TexturesMod.getBlockIconCanvas === 'function') {
    try {
      const cached = TexturesMod.getBlockIconCanvas(id, size);
      if (cached) {
        ctx.drawImage(cached, 0, 0, size, size);
        return canvas;
      }
    } catch (_) { /* fallback below */ }
  }

  (ICON_PAINTERS[id] ?? paintUnknown)(ctx, size, size);
  return canvas;
}

// ═══════════════════════════════════════════════════════════════
//  ❤️  ICONOS SVG PIXEL-ART PARA BARRAS DE SUPERVIVENCIA
// ═══════════════════════════════════════════════════════════════

function heartSVG(state) {
  // state: 'full' | 'half' | 'empty'
  const leftFill  = state === 'empty' ? '#2c2c2c' : '#e02020';
  const rightFill = state === 'full'  ? '#e02020' : '#2c2c2c';
  const shine     = state === 'empty' ? 'none' : '#ff9090';
  return `<svg class="mc-icon" viewBox="0 0 9 9" shape-rendering="crispEdges">
    <path d="M2 0h2v1h1V0h2v1h1v1h1v3H8v1H7v1H6v1H5v1H4V8H3V7H2V6H1V5H0V2h1V1h1z" fill="#000"/>
    <path d="M2 1h2v1h1v6H4V7H3V6H2V5H1V2h1z" fill="${leftFill}"/>
    <path d="M5 1h2v1h1v3H7v1H6v1H5V2z" fill="${rightFill}"/>
    ${shine !== 'none' ? `<rect x="2" y="2" width="1" height="1" fill="${shine}"/>` : ''}
  </svg>`;
}

function hungerSVG(state) {
  // state: 'full' | 'half' | 'empty'
  const fillOuter = state === 'empty' ? '#3a2b20' : '#b86828';
  const fillInner = state === 'full'  ? '#df8d3e' : (state === 'half' ? '#8c4b1c' : '#2c2018');
  return `<svg class="mc-icon" viewBox="0 0 9 9" shape-rendering="crispEdges">
    <path d="M3 0h3v1h2v2h1v3H8v1H6v1H4v1H1V8H0V6h1V4h1V1h1z" fill="#000"/>
    <path d="M3 1h3v1h2v3H7v1H5v1H3V5H2V2h1z" fill="${fillOuter}"/>
    <path d="M4 2h2v1h1v2H6v1H4V4H3V2z" fill="${fillInner}"/>
    <rect x="1" y="6" width="2" height="2" fill="#e8dcc0"/>
  </svg>`;
}

function oxygenSVG(state) {
  // state: 'full' | 'half' | 'empty'
  if (state === 'empty') {
    return `<svg class="mc-icon" viewBox="0 0 9 9" shape-rendering="crispEdges"></svg>`;
  }
  const color = state === 'full' ? '#38b6ff' : '#9adfff';
  return `<svg class="mc-icon" viewBox="0 0 9 9" shape-rendering="crispEdges">
    <path d="M2 0h5v1h1v1h1v5H8v1H7v1H2V8H1V7H0V2h1V1h1z" fill="#0d4f8b"/>
    <rect x="2" y="1" width="5" height="7" fill="${color}"/>
    <rect x="1" y="2" width="7" height="5" fill="${color}"/>
    <rect x="2" y="2" width="2" height="2" fill="#ffffff"/>
  </svg>`;
}

/**
 * Actualiza barras de vida, hambre, oxígeno, XP y overlay submarino.
 * @param {object} player
 */
export function updateHealthHungerUI(player) {
  if (!player) return;

  // Underwater screen tint (works in both Survival & Creative)
  const uwEl = document.getElementById('underwater-overlay');
  if (uwEl) {
    uwEl.classList.toggle('active', Boolean(player.isUnderwater));
  }

  // Hearts (10 icons = 20 HP)
  const heartsEl = document.getElementById('hearts-bar');
  if (heartsEl) {
    const hp = Math.max(0, Math.min(player.maxHealth ?? 20, player.health ?? 20));
    let html = '';
    for (let i = 0; i < 10; i++) {
      const rem = hp - i * 2;
      html += heartSVG(rem >= 2 ? 'full' : (rem >= 1 ? 'half' : 'empty'));
    }
    if (heartsEl.dataset.hp !== String(Math.round(hp))) {
      heartsEl.dataset.hp = String(Math.round(hp));
      heartsEl.innerHTML = html;
    }
  }

  // Hunger (10 icons = 20 hunger)
  const hungerEl = document.getElementById('hunger-bar');
  if (hungerEl) {
    const hg = Math.max(0, Math.min(player.maxHunger ?? 20, player.hunger ?? 20));
    let html = '';
    for (let i = 0; i < 10; i++) {
      const rem = hg - (9 - i) * 2;
      html += hungerSVG(rem >= 2 ? 'full' : (rem >= 1 ? 'half' : 'empty'));
    }
    if (hungerEl.dataset.hg !== String(Math.round(hg))) {
      hungerEl.dataset.hg = String(Math.round(hg));
      hungerEl.innerHTML = html;
    }
  }

  // Oxygen (10 bubbles, visible only when underwater or oxygen < max)
  const oxyEl = document.getElementById('oxygen-bar');
  if (oxyEl) {
    const maxOxy = player.maxOxygen ?? 20;
    const oxy    = Math.max(0, Math.min(maxOxy, player.oxygen ?? maxOxy));
    const showOxy = Boolean(player.isUnderwater) || oxy < maxOxy;
    oxyEl.style.display = showOxy ? 'flex' : 'none';
    if (showOxy && oxyEl.dataset.oxy !== String(Math.round(oxy))) {
      oxyEl.dataset.oxy = String(Math.round(oxy));
      let html = '';
      for (let i = 0; i < 10; i++) {
        const rem = oxy - (9 - i) * 2;
        html += oxygenSVG(rem >= 2 ? 'full' : (rem >= 1 ? 'half' : 'empty'));
      }
      oxyEl.innerHTML = html;
    }
  }

  // XP bar & level
  const xpFill  = document.getElementById('xp-bar-fill');
  const xpLevel = document.getElementById('xp-level');
  if (xpFill && xpLevel) {
    const level = player.level ?? 0;
    const xp    = Math.max(0, Math.min(1, player.xp ?? 0));
    xpLevel.textContent = String(level);
    xpLevel.style.display = level > 0 ? 'block' : 'none';
    xpFill.style.width = `${Math.round(xp * 100)}%`;
  }
}

// ═══════════════════════════════════════════════════════════════
//  🏗️  HOTBAR & FLOATING HELD ITEM NAME
// ═══════════════════════════════════════════════════════════════

function showHeldItemName(blockType) {
  const el = document.getElementById('held-item-name');
  if (!el) return;
  if (_heldNameTimer) clearTimeout(_heldNameTimer);

  if (!blockType) {
    el.classList.remove('visible');
    return;
  }

  el.textContent = getBlockDisplayName(blockType);
  el.classList.add('visible');
  _heldNameTimer = setTimeout(() => {
    el.classList.remove('visible');
  }, 2000);
}

function buildHotbar() {
  const hotbar = document.getElementById('hotbar');
  if (!hotbar) return;
  hotbar.innerHTML = '';

  for (let i = 0; i < 9; i++) {
    const item = inventoryState[i];
    const slot = document.createElement('div');
    slot.className    = 'hotbar-slot' + (i === selectedSlotIndex ? ' selected' : '');
    slot.dataset.slot = String(i);

    if (item && item.type) {
      slot.appendChild(createSlotCanvas(item.type, 36));
      if (currentGamemode === 'survival' && (item.count ?? 1) > 1) {
        const cnt = document.createElement('span');
        cnt.className   = 'slot-count';
        cnt.textContent = String(item.count);
        slot.appendChild(cnt);
      }
    }

    const num = document.createElement('span');
    num.className   = 'slot-number';
    num.textContent = String(i + 1);
    slot.appendChild(num);

    hotbar.appendChild(slot);
  }
}

function setSlot(index) {
  const clamped = ((index % 9) + 9) % 9;
  const slots = document.querySelectorAll('.hotbar-slot');
  slots[selectedSlotIndex]?.classList.remove('selected');
  selectedSlotIndex = clamped;
  slots[selectedSlotIndex]?.classList.add('selected');
  showHeldItemName(getCurrentBlockType());
}

// ═══════════════════════════════════════════════════════════════
//  🧱  INVENTARIO & CRAFTEO (Creative + Survival 2×2 + Table 3×3)
// ═══════════════════════════════════════════════════════════════

function updateCursorItem() {
  const el = document.getElementById('cursor-item');
  if (!el) return;

  if (cursorItem && cursorItem.type) {
    el.innerHTML = '';
    el.appendChild(createSlotCanvas(cursorItem.type, 36));
    if (currentGamemode === 'survival' && (cursorItem.count ?? 1) > 1) {
      const cnt = document.createElement('span');
      cnt.className   = 'slot-count';
      cnt.textContent = String(cursorItem.count);
      el.appendChild(cnt);
    }
    el.style.display = 'block';
  } else {
    el.style.display = 'none';
  }
}

function renderSlotContent(slotEl, item, showCount = true) {
  if (!slotEl) return;
  slotEl.innerHTML = '';
  if (item && item.type) {
    slotEl.title = getBlockDisplayName(item.type);
    slotEl.appendChild(createSlotCanvas(item.type, 36));
    if (showCount && (item.count ?? 1) > 1) {
      const cnt = document.createElement('span');
      cnt.className   = 'slot-count';
      cnt.textContent = String(item.count);
      slotEl.appendChild(cnt);
    }
  } else {
    slotEl.title = '';
  }
}

function renderInventorySlot(index) {
  const slotEl = document.querySelector(`.inv-slot[data-index="${index}"]`);
  renderSlotContent(slotEl, inventoryState[index], currentGamemode === 'survival');
}

function refreshAllInventorySlots() {
  for (let i = 0; i < 36; i++) renderInventorySlot(i);
  buildHotbar();
}

function updateCraftingOutputs() {
  // 2x2
  craftResult2x2 = matchCraftingRecipe(craftGrid2x2, 2);
  const out2 = document.getElementById('craft-output-2x2');
  if (out2) {
    renderSlotContent(out2, craftResult2x2, true);
    out2.classList.toggle('has-result', Boolean(craftResult2x2));
  }

  // 3x3
  craftResult3x3 = matchCraftingRecipe(craftGrid3x3, 3);
  const out3 = document.getElementById('craft-output-3x3');
  if (out3) {
    renderSlotContent(out3, craftResult3x3, true);
    out3.classList.toggle('has-result', Boolean(craftResult3x3));
  }
}

function renderCraftGrid(grid, containerId) {
  const el = document.getElementById(containerId);
  if (!el) return;
  const slots = el.querySelectorAll('.inv-slot--craft');
  slots.forEach((slotEl, i) => {
    renderSlotContent(slotEl, grid[i], true);
  });
}

function returnCraftingGridToInventory(grid) {
  for (let i = 0; i < grid.length; i++) {
    const item = grid[i];
    if (item && item.count > 0) {
      giveItem(item.type, item.count);
      grid[i] = null;
    }
  }
}

function handleSlotInteraction(arr, index, isRightClick, isShiftClick, onAfter) {
  const slotItem = arr[index];

  // Shift-click quick move (inventory <-> hotbar)
  if (isShiftClick && arr === inventoryState && slotItem) {
    const start = index < 9 ? 9 : 0;
    const end   = index < 9 ? 36 : 9;
    let remaining = slotItem.count ?? 1;

    // 1. Stack onto matching slots
    for (let i = start; i < end && remaining > 0; i++) {
      const target = inventoryState[i];
      if (target && target.type === slotItem.type && (target.count ?? 1) < MAX_STACK) {
        const add = Math.min(remaining, MAX_STACK - (target.count ?? 1));
        target.count = (target.count ?? 1) + add;
        remaining -= add;
        renderInventorySlot(i);
      }
    }
    // 2. Empty slots
    for (let i = start; i < end && remaining > 0; i++) {
      if (!inventoryState[i]) {
        const add = Math.min(remaining, MAX_STACK);
        inventoryState[i] = { type: slotItem.type, count: add };
        remaining -= add;
        renderInventorySlot(i);
      }
    }
    arr[index] = remaining > 0 ? { type: slotItem.type, count: remaining } : null;
    onAfter();
    return;
  }

  // Creative mode simple swap/place on main inventory
  if (currentGamemode === 'creative' && arr === inventoryState && !isRightClick) {
    if (cursorItem !== null) {
      arr[index] = { type: cursorItem.type, count: 64 };
      cursorItem = slotItem ? { type: slotItem.type, count: 64 } : null;
    } else if (slotItem !== null) {
      cursorItem = { type: slotItem.type, count: 64 };
      arr[index] = null;
    }
    onAfter();
    return;
  }

  // Survival / Crafting slot interaction
  if (isRightClick) {
    if (cursorItem === null) {
      if (slotItem !== null) {
        const total = slotItem.count ?? 1;
        const half  = Math.ceil(total / 2);
        cursorItem = { type: slotItem.type, count: half };
        const left = total - half;
        arr[index] = left > 0 ? { type: slotItem.type, count: left } : null;
      }
    } else {
      // Place 1 item from cursor
      if (slotItem === null) {
        arr[index] = { type: cursorItem.type, count: 1 };
        cursorItem.count -= 1;
        if (cursorItem.count <= 0) cursorItem = null;
      } else if (slotItem.type === cursorItem.type && (slotItem.count ?? 1) < MAX_STACK) {
        slotItem.count = (slotItem.count ?? 1) + 1;
        cursorItem.count -= 1;
        if (cursorItem.count <= 0) cursorItem = null;
      }
    }
  } else {
    // Left click
    if (cursorItem !== null) {
      if (slotItem === null) {
        arr[index] = { type: cursorItem.type, count: cursorItem.count ?? 1 };
        cursorItem = null;
      } else if (slotItem.type === cursorItem.type) {
        const space = MAX_STACK - (slotItem.count ?? 1);
        if (space > 0) {
          const move = Math.min(space, cursorItem.count ?? 1);
          slotItem.count = (slotItem.count ?? 1) + move;
          cursorItem.count -= move;
          if (cursorItem.count <= 0) cursorItem = null;
        }
      } else {
        // Swap
        const tmp = arr[index];
        arr[index] = { type: cursorItem.type, count: cursorItem.count ?? 1 };
        cursorItem = { type: tmp.type, count: tmp.count ?? 1 };
      }
    } else if (slotItem !== null) {
      cursorItem = { type: slotItem.type, count: slotItem.count ?? 1 };
      arr[index] = null;
    }
  }

  onAfter();
}

function handleCraftOutputClick(grid, containerId, isShiftClick) {
  const result = grid === craftGrid2x2 ? craftResult2x2 : craftResult3x3;
  if (!result) return;

  const consumeOnce = () => {
    for (let i = 0; i < grid.length; i++) {
      if (grid[i]) {
        grid[i].count -= 1;
        if (grid[i].count <= 0) grid[i] = null;
      }
    }
  };

  if (isShiftClick) {
    // Craft as many as possible directly into inventory
    let guard = 64;
    while (guard-- > 0) {
      const r = matchCraftingRecipe(grid, grid === craftGrid2x2 ? 2 : 3);
      if (!r) break;
      giveItem(r.type, r.count);
      consumeOnce();
    }
    playClick();
  } else {
    if (cursorItem === null) {
      cursorItem = { type: result.type, count: result.count };
      consumeOnce();
      playClick();
    } else if (cursorItem.type === result.type && cursorItem.count + result.count <= MAX_STACK) {
      cursorItem.count += result.count;
      consumeOnce();
      playClick();
    }
  }

  updateCursorItem();
  renderCraftGrid(grid, containerId);
  updateCraftingOutputs();
  refreshAllInventorySlots();
}

function getAllCatalogBlockIds() {
  const ids = Object.keys(BLOCKS).length > 0
    ? Object.keys(BLOCKS)
    : Object.keys(MATERIALS);
  return ids;
}

function renderCreativeCatalog() {
  const catalogEl = document.getElementById('creative-catalog');
  if (!catalogEl) return;

  const query = catalogSearchQuery.trim().toLowerCase();
  const ids = getAllCatalogBlockIds().filter(id => {
    const def = BLOCKS[id];
    if (activeCatalogCategory !== 'all' && def && def.category !== activeCatalogCategory) {
      return false;
    }
    if (query) {
      const name = (def?.name ?? id).toLowerCase();
      return name.includes(query) || id.toLowerCase().includes(query);
    }
    return true;
  });

  catalogEl.innerHTML = '';
  for (const blockType of ids) {
    const slot = document.createElement('div');
    slot.className     = 'inv-slot inv-slot--catalog';
    slot.dataset.block = blockType;
    slot.title         = getBlockDisplayName(blockType);
    slot.appendChild(createSlotCanvas(blockType, 36));
    catalogEl.appendChild(slot);
  }
}

function buildCraftGridDOM(containerId, grid) {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.innerHTML = '';
  for (let i = 0; i < grid.length; i++) {
    const slot = document.createElement('div');
    slot.className = 'inv-slot inv-slot--craft';
    slot.dataset.craftIdx = String(i);

    slot.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const isRight = e.button === 2;
      handleSlotInteraction(grid, i, isRight, e.shiftKey, () => {
        updateCursorItem();
        renderCraftGrid(grid, containerId);
        updateCraftingOutputs();
      });
    });

    el.appendChild(slot);
  }
}

function buildRecipeHints() {
  const hints2 = document.getElementById('craft-hints-2x2');
  const hints3 = document.getElementById('craft-hints-3x3');

  const lines2 = CRAFTING_RECIPES
    .filter(r => !r.pattern || (r.pattern.length <= 2 && r.pattern[0].length <= 2))
    .slice(0, 7)
    .map(r => `<div>• ${escapeHtml(r.hint)}</div>`)
    .join('');

  const lines3 = CRAFTING_RECIPES
    .slice(0, 10)
    .map(r => `<div>• ${escapeHtml(r.hint)}</div>`)
    .join('');

  if (hints2) hints2.innerHTML = `<strong>Recetas 2×2:</strong>${lines2}`;
  if (hints3) hints3.innerHTML = `<strong>Recetas 3×3:</strong>${lines3}`;
}

function buildInventoryPanel() {
  // ── Creative catalog + tabs + search ───────────────────────────
  renderCreativeCatalog();

  const catalogEl = document.getElementById('creative-catalog');
  if (catalogEl) {
    catalogEl.addEventListener('mousedown', (e) => {
      e.preventDefault();
      if (cursorItem !== null) {
        cursorItem = null;
        updateCursorItem();
        return;
      }
      const slotEl = e.target.closest('.inv-slot--catalog');
      if (!slotEl) return;
      cursorItem = { type: slotEl.dataset.block, count: 64 };
      updateCursorItem();
    });
  }

  const tabsEl = document.getElementById('creative-tabs');
  if (tabsEl) {
    tabsEl.addEventListener('click', (e) => {
      const btn = e.target.closest('.inv-tab');
      if (!btn) return;
      playClick();
      activeCatalogCategory = btn.dataset.cat || 'all';
      tabsEl.querySelectorAll('.inv-tab').forEach(b => b.classList.toggle('active', b === btn));
      renderCreativeCatalog();
    });
  }

  const searchEl = document.getElementById('catalog-search');
  if (searchEl) {
    searchEl.addEventListener('input', (e) => {
      catalogSearchQuery = e.target.value;
      renderCreativeCatalog();
    });
  }

  // ── Crafting grids (2x2 & 3x3) ─────────────────────────────────
  buildCraftGridDOM('craft-grid-2x2', craftGrid2x2);
  buildCraftGridDOM('craft-grid-3x3', craftGrid3x3);
  buildRecipeHints();

  const out2 = document.getElementById('craft-output-2x2');
  if (out2) {
    out2.addEventListener('mousedown', (e) => {
      e.preventDefault();
      handleCraftOutputClick(craftGrid2x2, 'craft-grid-2x2', e.shiftKey);
    });
  }
  const out3 = document.getElementById('craft-output-3x3');
  if (out3) {
    out3.addEventListener('mousedown', (e) => {
      e.preventDefault();
      handleCraftOutputClick(craftGrid3x3, 'craft-grid-3x3', e.shiftKey);
    });
  }

  // Prevent browser right-click context menu inside inventory panel
  const panelEl = document.getElementById('inventory-panel');
  if (panelEl) {
    panelEl.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  // ── Main Inventory (9-35) & Hotbar Strip (0-8) ─────────────────
  const makeSlot = (index) => {
    const slot = document.createElement('div');
    slot.className     = 'inv-slot';
    slot.dataset.index = String(index);
    renderSlotContent(slot, inventoryState[index], currentGamemode === 'survival');

    slot.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const isRight = e.button === 2;
      handleSlotInteraction(inventoryState, index, isRight, e.shiftKey, () => {
        updateCursorItem();
        renderInventorySlot(index);
        if (index < 9) buildHotbar();
      });
    });
    return slot;
  };

  const mainGridEl = document.getElementById('inv-main-grid');
  if (mainGridEl) {
    mainGridEl.innerHTML = '';
    for (let i = 9; i < 36; i++) mainGridEl.appendChild(makeSlot(i));
  }

  const hotbarGridEl = document.getElementById('inv-hotbar-grid');
  if (hotbarGridEl) {
    hotbarGridEl.innerHTML = '';
    for (let i = 0; i < 9; i++) hotbarGridEl.appendChild(makeSlot(i));
  }
}

function updateInventoryModeVisibility() {
  const titleEl   = document.getElementById('inv-panel-title');
  const creative  = document.getElementById('creative-section');
  const survival  = document.getElementById('survival-crafting-section');
  const tableSec  = document.getElementById('crafting-table-section');

  if (isCraftingTableMode) {
    if (titleEl)  titleEl.textContent = 'Mesa de Crafteo';
    if (creative) creative.style.display = 'none';
    if (survival) survival.style.display = 'none';
    if (tableSec) tableSec.style.display = 'block';
  } else if (currentGamemode === 'creative') {
    if (titleEl)  titleEl.textContent = 'Inventario Creativo';
    if (creative) creative.style.display = 'block';
    if (survival) survival.style.display = 'none';
    if (tableSec) tableSec.style.display = 'none';
  } else {
    if (titleEl)  titleEl.textContent = 'Inventario';
    if (creative) creative.style.display = 'none';
    if (survival) survival.style.display = 'block';
    if (tableSec) tableSec.style.display = 'none';
  }
}

function openInventory(controls, craftingTable = false) {
  isInventoryOpen     = true;
  isCraftingTableMode = craftingTable;
  updateInventoryModeVisibility();
  refreshAllInventorySlots();
  updateCraftingOutputs();

  const overlay = document.getElementById('inventory-overlay');
  if (overlay) overlay.style.display = 'flex';
  document.body.classList.add('inventory-active');
  controls?.unlock();
}

function closeInventory(controls) {
  // Return any items left in cursor or crafting grids in survival
  if (cursorItem && currentGamemode === 'survival') {
    giveItem(cursorItem.type, cursorItem.count ?? 1);
  }
  cursorItem = null;
  updateCursorItem();

  returnCraftingGridToInventory(craftGrid2x2);
  returnCraftingGridToInventory(craftGrid3x3);
  renderCraftGrid(craftGrid2x2, 'craft-grid-2x2');
  renderCraftGrid(craftGrid3x3, 'craft-grid-3x3');
  updateCraftingOutputs();

  isInventoryOpen     = false;
  isCraftingTableMode = false;
  const overlay = document.getElementById('inventory-overlay');
  if (overlay) overlay.style.display = 'none';
  document.body.classList.remove('inventory-active');

  if (controls && !document.body.classList.contains('menu-active') && !isDeathScreenOpen) {
    setTimeout(() => controls.lock(), 10);
  }
}

/**
 * Abre la mesa de crafteo 3×3 (llamada al hacer clic derecho sobre crafting_table).
 * @param {object} [controls]
 */
export function openCraftingTable(controls) {
  openInventory(controls ?? _controls, true);
}

// ═══════════════════════════════════════════════════════════════
//  🎮  PUBLIC GAMEPLAY & INVENTORY HELPERS
// ═══════════════════════════════════════════════════════════════

/**
 * Cambia la UI entre modo 'creative' y 'survival'.
 * @param {'creative'|'survival'} mode
 */
export function setGamemodeUI(mode) {
  currentGamemode = mode === 'survival' ? 'survival' : 'creative';
  uiOptions.gamemode = currentGamemode;

  document.body.classList.toggle('gamemode-creative', currentGamemode === 'creative');
  document.body.classList.toggle('gamemode-survival', currentGamemode === 'survival');

  const gmBtn = document.getElementById('opt-gamemode');
  if (gmBtn) {
    gmBtn.textContent = `Modo: ${currentGamemode === 'survival' ? 'Survival' : 'Creative'}`;
  }

  updateInventoryModeVisibility();
  refreshAllInventorySlots();
}

/**
 * Selecciona un tipo de bloque (Pick Block — botón central del ratón).
 * @param {string} type
 */
export function selectBlockType(type) {
  if (!type) return;
  const id = resolveBlockId(type);
  if (!BLOCKS[id] && !MATERIALS[id]) return;

  // 1. Ya está en el hotbar (0..8)
  for (let i = 0; i < 9; i++) {
    if (inventoryState[i]?.type === id) {
      setSlot(i);
      return;
    }
  }

  // 2. En modo creativo: colocarlo en el slot actual (o primer slot vacío)
  if (currentGamemode === 'creative') {
    let targetIdx = selectedSlotIndex;
    if (inventoryState[targetIdx] !== null) {
      const emptyIdx = inventoryState.slice(0, 9).findIndex(s => s === null);
      if (emptyIdx !== -1) targetIdx = emptyIdx;
    }
    inventoryState[targetIdx] = { type: id, count: 64 };
    selectedSlotIndex = targetIdx;
    buildHotbar();
    renderInventorySlot(targetIdx);
    showHeldItemName(id);
    return;
  }

  // 3. En modo survival: si está en inventario (9..35), intercambiar con slot activo
  for (let i = 9; i < 36; i++) {
    if (inventoryState[i]?.type === id) {
      const tmp = inventoryState[selectedSlotIndex];
      inventoryState[selectedSlotIndex] = inventoryState[i];
      inventoryState[i] = tmp;
      buildHotbar();
      renderInventorySlot(selectedSlotIndex);
      renderInventorySlot(i);
      showHeldItemName(id);
      return;
    }
  }
}

/**
 * Añade `count` unidades de `type` al inventario (apilando hasta 64).
 * @param {string} type
 * @param {number} [count=1]
 * @returns {boolean}
 */
export function giveItem(type, count = 1) {
  if (!type || count <= 0) return false;
  const id = resolveBlockId(type);
  let remaining = Math.floor(count);
  let addedAny  = false;

  // 1. Apilar en slots existentes con el mismo tipo
  for (let i = 0; i < 36 && remaining > 0; i++) {
    const slot = inventoryState[i];
    if (slot && slot.type === id && (slot.count ?? 1) < MAX_STACK) {
      const add = Math.min(remaining, MAX_STACK - (slot.count ?? 1));
      slot.count = (slot.count ?? 1) + add;
      remaining -= add;
      addedAny = true;
      renderInventorySlot(i);
    }
  }

  // 2. Llenar slots vacíos (primero hotbar 0..8, luego inventario 9..35)
  for (let i = 0; i < 36 && remaining > 0; i++) {
    if (!inventoryState[i]) {
      const add = Math.min(remaining, MAX_STACK);
      inventoryState[i] = { type: id, count: add };
      remaining -= add;
      addedAny = true;
      renderInventorySlot(i);
    }
  }

  if (addedAny) buildHotbar();
  return addedAny;
}

/**
 * Consume 1 unidad del bloque seleccionado en el hotbar.
 * En Creative no decrementa y siempre devuelve true si hay bloque.
 * @returns {boolean}
 */
export function consumeCurrentItem() {
  const item = inventoryState[selectedSlotIndex];
  if (!item) return false;
  if (currentGamemode === 'creative') return true;

  item.count = (item.count ?? 1) - 1;
  if (item.count <= 0) {
    inventoryState[selectedSlotIndex] = null;
  }
  buildHotbar();
  renderInventorySlot(selectedSlotIndex);
  return true;
}

/**
 * Devuelve un snapshot serializable del inventario para guardar en IndexedDB.
 */
export function getInventorySnapshot() {
  return {
    selectedSlotIndex,
    slots: inventoryState.map(s => (s ? { type: s.type, count: s.count ?? 64 } : null)),
  };
}

/**
 * Restaura el inventario desde un snapshot guardado.
 * @param {object|Array|null} snap
 */
export function loadInventorySnapshot(snap) {
  if (!snap) {
    initDefaultInventory(currentGamemode);
    selectedSlotIndex = 0;
    refreshAllInventorySlots();
    return;
  }

  const slots = Array.isArray(snap) ? snap : snap.slots;
  if (Array.isArray(slots)) {
    inventoryState = new Array(36).fill(null);
    for (let i = 0; i < Math.min(36, slots.length); i++) {
      const s = slots[i];
      if (s && s.type) {
        inventoryState[i] = {
          type:  resolveBlockId(s.type),
          count: Math.max(1, Math.min(MAX_STACK, Number(s.count) || 1)),
        };
      }
    }
  }
  if (typeof snap.selectedSlotIndex === 'number') {
    selectedSlotIndex = Math.max(0, Math.min(8, snap.selectedSlotIndex));
  }
  refreshAllInventorySlots();
}

// ═══════════════════════════════════════════════════════════════
//  💀  DEATH SCREEN & DAMAGE FLASH
// ═══════════════════════════════════════════════════════════════

export function showDeathScreen(score = 0) {
  isDeathScreenOpen = true;
  if (isInventoryOpen) closeInventory(null);

  const el = document.getElementById('death-screen');
  const scoreEl = document.getElementById('death-score');
  if (scoreEl) scoreEl.textContent = `Score: ${score}`;
  if (el) el.style.display = 'flex';

  const overlayEl = document.getElementById('overlay');
  if (overlayEl) overlayEl.style.display = 'none';
  document.body.classList.remove('pause-active');

  _controls?.unlock();
}

export function hideDeathScreen() {
  isDeathScreenOpen = false;
  const el = document.getElementById('death-screen');
  if (el) el.style.display = 'none';
}

export function flashDamage() {
  const el = document.getElementById('damage-overlay');
  if (!el) return;
  if (_damageTimer) clearTimeout(_damageTimer);
  el.classList.add('flash');
  _damageTimer = setTimeout(() => {
    el.classList.remove('flash');
  }, 180);
}

// ═══════════════════════════════════════════════════════════════
//  ⚙️  OPTIONS MODAL & CREATE WORLD MODAL
// ═══════════════════════════════════════════════════════════════

function updateFooterShaderBadge() {
  const badge = document.getElementById('mc-version-left');
  if (badge) {
    badge.textContent = `VibeCraft 1.0 · Shaders ${uiOptions.shaders ? 'ON' : 'OFF'}`;
  }
}

function syncOptionsUI() {
  const rdEl   = document.getElementById('opt-render-distance');
  const rdVal  = document.getElementById('opt-render-distance-val');
  const fovEl  = document.getElementById('opt-fov');
  const fovVal = document.getElementById('opt-fov-val');
  const senEl  = document.getElementById('opt-sensitivity');
  const senVal = document.getElementById('opt-sensitivity-val');
  const volEl  = document.getElementById('opt-volume');
  const volVal = document.getElementById('opt-volume-val');
  const shdBtn = document.getElementById('opt-shadows');
  const shdrBtn = document.getElementById('opt-shaders');
  const gmBtn  = document.getElementById('opt-gamemode');

  if (rdEl)    rdEl.value = String(uiOptions.renderDistance);
  if (rdVal)   rdVal.textContent = `${uiOptions.renderDistance} chunks`;
  if (fovEl)   fovEl.value = String(uiOptions.fov);
  if (fovVal)  fovVal.textContent = `${uiOptions.fov}°`;
  if (senEl)   senEl.value = String(uiOptions.sensitivity);
  if (senVal)  senVal.textContent = `${Number(uiOptions.sensitivity).toFixed(1)}×`;
  if (volEl)   volEl.value = String(Math.round(uiOptions.volume * 100));
  if (volVal)  volVal.textContent = `${Math.round(uiOptions.volume * 100)}%`;
  if (shdBtn)  shdBtn.textContent = `Sombras: ${uiOptions.shadows ? 'ON' : 'OFF'}`;
  if (shdrBtn) {
    shdrBtn.textContent = `Shaders (Agua, Viento, Cielo GLSL): ${uiOptions.shaders ? 'ON' : 'OFF'}`;
    shdrBtn.classList.toggle('mc-btn--shader-on', Boolean(uiOptions.shaders));
  }
  if (gmBtn)   gmBtn.textContent  = `Modo: ${uiOptions.gamemode === 'survival' ? 'Survival' : 'Creative'}`;
  updateFooterShaderBadge();
}

function emitOptionsChange() {
  if (SETTINGS) {
    SETTINGS.renderDistance = uiOptions.renderDistance;
    SETTINGS.fov            = uiOptions.fov;
    SETTINGS.sensitivity    = uiOptions.sensitivity;
    SETTINGS.volume         = uiOptions.volume;
    SETTINGS.shadows        = uiOptions.shadows;
    SETTINGS.shaders        = uiOptions.shaders;
  }
  try {
    AudioMod.setMasterVolume?.(uiOptions.volume);
  } catch (_) { /* optional */ }

  updateFooterShaderBadge();
  _optionsCallback?.({ ...uiOptions });
}

export function setOptionsCallback(fn) {
  _optionsCallback = typeof fn === 'function' ? fn : null;
}

export function openOptionsModal() {
  isOptionsOpen = true;
  syncOptionsUI();
  const modal = document.getElementById('options-modal');
  if (modal) modal.style.display = 'flex';
}

function closeOptionsModal() {
  isOptionsOpen = false;
  const modal = document.getElementById('options-modal');
  if (modal) modal.style.display = 'none';
}

export function openCreateWorldModal(onConfirm) {
  if (typeof onConfirm === 'function') _createWorldCb = onConfirm;
  isCreateModalOpen = true;
  const modal  = document.getElementById('create-world-modal');
  const nameEl = document.getElementById('new-world-name');
  const seedEl = document.getElementById('new-world-seed');
  if (nameEl) nameEl.value = 'Nuevo Mundo';
  if (seedEl) seedEl.value = '';
  if (modal)  modal.style.display = 'flex';
  setTimeout(() => nameEl?.focus(), 20);
}

function closeCreateWorldModal() {
  isCreateModalOpen = false;
  const modal = document.getElementById('create-world-modal');
  if (modal) modal.style.display = 'none';
}

function initModals() {
  // ── Options Modal ──────────────────────────────────────────────
  const btnSettings = document.getElementById('btn-settings');
  const btnOptions  = document.getElementById('btn-options');
  const btnOptDone  = document.getElementById('btn-options-done');

  btnSettings?.addEventListener('click', () => openOptionsModal());
  btnOptions?.addEventListener('click', () => openOptionsModal());
  btnOptDone?.addEventListener('click', () => closeOptionsModal());

  document.getElementById('opt-render-distance')?.addEventListener('input', (e) => {
    uiOptions.renderDistance = Math.max(2, Math.min(12, parseInt(e.target.value, 10) || 5));
    syncOptionsUI();
    emitOptionsChange();
  });

  document.getElementById('opt-fov')?.addEventListener('input', (e) => {
    uiOptions.fov = parseInt(e.target.value, 10);
    syncOptionsUI();
    emitOptionsChange();
  });

  document.getElementById('opt-sensitivity')?.addEventListener('input', (e) => {
    uiOptions.sensitivity = parseFloat(e.target.value);
    syncOptionsUI();
    emitOptionsChange();
  });

  document.getElementById('opt-volume')?.addEventListener('input', (e) => {
    uiOptions.volume = parseInt(e.target.value, 10) / 100;
    syncOptionsUI();
    emitOptionsChange();
  });

  document.getElementById('opt-shaders')?.addEventListener('click', () => {
    uiOptions.shaders = !uiOptions.shaders;
    syncOptionsUI();
    emitOptionsChange();
  });

  document.getElementById('opt-shadows')?.addEventListener('click', () => {
    uiOptions.shadows = !uiOptions.shadows;
    syncOptionsUI();
    emitOptionsChange();
  });

  document.getElementById('opt-gamemode')?.addEventListener('click', () => {
    const next = uiOptions.gamemode === 'creative' ? 'survival' : 'creative';
    setGamemodeUI(next);
    emitOptionsChange();
  });

  // Sync initial footer shader badge & options UI
  syncOptionsUI();

  // ── Create World Modal ─────────────────────────────────────────
  const gmContainer = document.getElementById('new-world-gamemode');
  const gmHint      = document.getElementById('new-world-gm-hint');

  gmContainer?.addEventListener('click', (e) => {
    const btn = e.target.closest('.mc-gm-btn');
    if (!btn) return;
    const gm = btn.dataset.gm === 'creative' ? 'creative' : 'survival';
    gmContainer.dataset.gamemode = gm;
    gmContainer.querySelectorAll('.mc-gm-btn').forEach(b => b.classList.toggle('active', b === btn));
    if (gmHint) {
      gmHint.textContent = gm === 'survival'
        ? 'Recolecta recursos, craftea, cuida tu salud y hambre.'
        : 'Bloques infinitos, vuelo libre (doble Espacio) y sin daño.';
    }
  });

  const confirmCreate = () => {
    const nameRaw = document.getElementById('new-world-name')?.value ?? '';
    const name    = nameRaw.trim() || 'Nuevo Mundo';
    const gamemode = gmContainer?.dataset.gamemode === 'creative' ? 'creative' : 'survival';
    const seedRaw = document.getElementById('new-world-seed')?.value?.trim() ?? '';

    let seed = null;
    if (seedRaw) {
      const asNum = Number(seedRaw);
      if (Number.isFinite(asNum)) {
        seed = asNum;
      } else {
        // Deterministic string hash -> [0, 1)
        let h = 2166136261;
        for (let i = 0; i < seedRaw.length; i++) {
          h ^= seedRaw.charCodeAt(i);
          h = Math.imul(h, 16777619);
        }
        seed = ((h >>> 0) % 1000000) / 1000000;
      }
    }

    closeCreateWorldModal();
    const cb = _createWorldCb ?? _callbacks.onCreateWorld;
    cb?.({ name, gamemode, seed });
  };

  document.getElementById('btn-create-world-confirm')?.addEventListener('click', confirmCreate);
  document.getElementById('btn-create-world-cancel')?.addEventListener('click', () => closeCreateWorldModal());
  document.getElementById('new-world-name')?.addEventListener('keydown', (e) => {
    if (e.code === 'Enter') { e.preventDefault(); confirmCreate(); }
  });
  document.getElementById('new-world-seed')?.addEventListener('keydown', (e) => {
    if (e.code === 'Enter') { e.preventDefault(); confirmCreate(); }
  });
}

// ═══════════════════════════════════════════════════════════════
//  👤  SKINS & USERNAME + LIVE 32×32 FACE PREVIEW
// ═══════════════════════════════════════════════════════════════

function drawDefaultSteveFace(ctx) {
  ctx.imageSmoothingEnabled = false;
  const p = (x, y, w, h, color) => {
    ctx.fillStyle = color;
    ctx.fillRect(x * 4, y * 4, w * 4, h * 4);
  };
  // Base warm skin (8x8 pixels scaled 4x -> 32x32)
  p(0, 0, 8, 8, '#c69373');
  p(0, 3, 1, 5, '#b88262');
  p(7, 3, 1, 5, '#b88262');
  // Hair (top + sideburns)
  p(0, 0, 8, 2, '#3d2514');
  p(0, 2, 1, 1, '#3d2514');
  p(7, 2, 1, 1, '#3d2514');
  p(1, 0, 2, 1, '#4c301c');
  p(5, 1, 2, 1, '#4c301c');
  // Eyes (white sclera + classic Steve blue/indigo pupils)
  p(1, 4, 1, 1, '#ffffff');
  p(2, 4, 1, 1, '#4a3d8f');
  p(5, 4, 1, 1, '#4a3d8f');
  p(6, 4, 1, 1, '#ffffff');
  // Nose
  p(3, 5, 2, 1, '#a67152');
  // Goatee / mouth
  p(2, 6, 4, 1, '#5b3923');
  p(2, 7, 1, 1, '#5b3923');
  p(5, 7, 1, 1, '#5b3923');
  p(3, 7, 2, 1, '#7c4c34');
}

function renderSkinFacePreview(skinDataUrl) {
  const canvas = document.getElementById('skin-face-preview');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, 32, 32);

  if (!skinDataUrl) {
    drawDefaultSteveFace(ctx);
    return;
  }

  const img = new Image();
  img.onload = () => {
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, 32, 32);
    const scale = Math.max(1, img.width / 64);
    // Standard Minecraft skin face UV: (8, 8, 8, 8)
    ctx.drawImage(img, 8 * scale, 8 * scale, 8 * scale, 8 * scale, 0, 0, 32, 32);
    // Overlay hat layer UV: (40, 8, 8, 8) if present
    if (img.width >= 48 * scale && img.height >= 16 * scale) {
      ctx.drawImage(img, 40 * scale, 8 * scale, 8 * scale, 8 * scale, 0, 0, 32, 32);
    }
  };
  img.onerror = () => {
    drawDefaultSteveFace(ctx);
  };
  img.src = skinDataUrl;
}

function initSkinUploader() {
  const btnUpload   = document.getElementById('btn-upload-skin');
  const avatarWrap  = document.getElementById('profile-avatar-wrap');
  const skinInput   = document.getElementById('skin-input');

  // Render saved skin or default Steve face immediately
  renderSkinFacePreview(getSavedSkin());

  if (!skinInput) return;

  const openPicker = () => {
    skinInput.value = '';
    skinInput.click();
  };

  btnUpload?.addEventListener('click', openPicker);
  avatarWrap?.addEventListener('click', openPicker);

  skinInput.addEventListener('change', () => {
    const file = skinInput.files?.[0];
    if (!file) return;

    if (file.type !== 'image/png') {
      alert('⚠️ Solo se aceptan archivos PNG.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      alert('⚠️ El archivo supera el límite de 2 MB.');
      return;
    }

    const reader = new FileReader();
    reader.addEventListener('load', () => {
      const base64String = /** @type {string} */ (reader.result);
      try {
        localStorage.setItem('vibe_skin', base64String);
        renderSkinFacePreview(base64String);
        // Refrescar brazo en primera persona inmediatamente sin recargar!
        _callbacks.onSkinChanged?.(base64String);
        alert(`✅ Skin "${file.name}" cargada y aplicada.`);
      } catch (storageError) {
        console.error('[VibeCraft] Error al guardar la skin:', storageError);
        alert('❌ No se pudo guardar la skin. El almacenamiento local podría estar lleno.');
      }
    });
    reader.addEventListener('error', () => {
      console.error('[VibeCraft] FileReader error:', reader.error);
      alert('❌ Error al leer el archivo. Intenta con otro PNG.');
    });

    reader.readAsDataURL(file);
  });
}

export function getSavedSkin() {
  return localStorage.getItem('vibe_skin');
}

export function getSavedUsername() {
  return localStorage.getItem('vibe_username');
}

function initUsernameInput() {
  const input = document.getElementById('username-input');
  if (!input) return;

  let saved = localStorage.getItem('vibe_username');
  if (!saved) {
    saved = `Player${Math.floor(Math.random() * 9000) + 1000}`;
    // Guardar inmediatamente para que multiplayer lo envíe correctamente
    localStorage.setItem('vibe_username', saved);
  }
  input.value = saved;

  input.addEventListener('input', function () {
    this.value = this.value.replace(/[^a-zA-Z0-9_]/g, '');
    localStorage.setItem('vibe_username', this.value || saved);
  });
}

// ═══════════════════════════════════════════════════════════════
//  💬  CHAT & SLASH COMMANDS
// ═══════════════════════════════════════════════════════════════

/**
 * Añade un mensaje al panel de chat con HTML escapado.
 * @param {string} username
 * @param {string} message
 */
export function addChatMessage(username, message) {
  const container = document.getElementById('chat-messages');
  if (!container) return;

  const div = document.createElement('div');
  const isSystem = username === 'Sistema' || username === 'System';
  div.className = 'chat-line' + (isSystem ? ' chat-line--system' : '');

  const safeName = escapeHtml(username);
  const safeMsg  = escapeHtml(message);
  div.innerHTML  = isSystem
    ? `<b>[${safeName}]</b> ${safeMsg}`
    : `<b>[${safeName}]</b>: ${safeMsg}`;

  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
}

function handleSlashCommand(raw) {
  const parts = raw.slice(1).trim().split(/\s+/);
  const cmd   = (parts[0] || '').toLowerCase();
  const args  = parts.slice(1);

  if (!cmd) return;

  // Permitir a main.js manejar el comando primero
  const handled = _callbacks.onChatCommand?.(cmd, args, raw);
  if (handled === true) return;

  // Fallback local para comandos manejables directamente desde UI
  if (cmd === 'give') {
    const blockArg = args[0]?.toLowerCase();
    const count    = Math.max(1, Math.min(64, parseInt(args[1], 10) || 1));
    const id       = resolveBlockId(blockArg);
    if (!blockArg || (!BLOCKS[id] && !MATERIALS[id])) {
      addChatMessage('Sistema', `Bloque desconocido: "${blockArg || ''}".`);
      return;
    }
    giveItem(id, count);
    addChatMessage('Sistema', `Entregado ${count}× ${getBlockDisplayName(id)}.`);
    return;
  }

  if (cmd === 'gamemode' || cmd === 'gm') {
    const target = args[0]?.toLowerCase();
    if (target === 'creative' || target === 'c' || target === '1') {
      setGamemodeUI('creative');
      emitOptionsChange();
      addChatMessage('Sistema', 'Modo de juego cambiado a Creative.');
    } else if (target === 'survival' || target === 's' || target === '0') {
      setGamemodeUI('survival');
      emitOptionsChange();
      addChatMessage('Sistema', 'Modo de juego cambiado a Survival.');
    } else {
      addChatMessage('Sistema', 'Uso: /gamemode creative|survival');
    }
    return;
  }

  if (cmd === 'help') {
    addChatMessage('Sistema', 'Comandos: /time set day|night|dawn|dusk, /gamemode creative|survival, /tp x y z, /give <bloque> [cantidad]');
    return;
  }

  if (handled === undefined) {
    addChatMessage('Sistema', `Comando ejecutado: /${cmd}`);
  }
}

// ═══════════════════════════════════════════════════════════════
//  🚀  INICIALIZACIÓN PÚBLICA
// ═══════════════════════════════════════════════════════════════

/**
 * Inicializa toda la UI de VibeCraft.
 * @param {object} controls — PointerLockControls
 * @param {object} [callbacks] — { onChatCommand, onSkinChanged, onOptionsChange, onRespawn, onQuitToTitle, onCreateWorld }
 */
export function initUI(controls, callbacks = {}) {
  _controls  = controls;
  _callbacks = callbacks || {};
  if (typeof _callbacks.onOptionsChange === 'function') {
    _optionsCallback = _callbacks.onOptionsChange;
  }

  const overlayEl = document.getElementById('overlay');

  // ── 0. Random Splash Text ──────────────────────────────────────
  const splashEl = document.getElementById('mc-splash');
  if (splashEl) {
    splashEl.textContent = SPLASH_TEXTS[Math.floor(Math.random() * SPLASH_TEXTS.length)];
  }

  // ── 0b. Click sound delegado para botones UI ───────────────────
  document.addEventListener('click', (e) => {
    if (e.target.closest('.mc-btn:not(:disabled), .dev-btn, .inv-close-btn')) {
      playClick();
    }
  });

  // ── 1. PointerLock: lock / unlock ─────────────────────────────
  controls.addEventListener('lock', () => {
    if (overlayEl) overlayEl.style.display = 'none';
    document.body.classList.remove('pause-active');
  });

  controls.addEventListener('unlock', () => {
    if (
      !isChatting &&
      !isInventoryOpen &&
      !isDeathScreenOpen &&
      !isOptionsOpen &&
      !document.body.classList.contains('menu-active')
    ) {
      if (overlayEl) overlayEl.style.display = 'flex';
      document.body.classList.add('pause-active');
    }
  });

  document.getElementById('btn-resume')?.addEventListener('click', () => {
    closeOptionsModal();
    controls.lock();
  });

  // Death screen buttons
  document.getElementById('btn-respawn')?.addEventListener('click', () => {
    hideDeathScreen();
    _callbacks.onRespawn?.();
    setTimeout(() => controls.lock(), 10);
  });

  document.getElementById('btn-death-title')?.addEventListener('click', () => {
    hideDeathScreen();
    if (_callbacks.onQuitToTitle) {
      _callbacks.onQuitToTitle();
    } else {
      document.getElementById('btn-quit')?.click();
    }
  });

  // ── 2. Hotbar & Panel de Inventario ───────────────────────────
  buildHotbar();
  buildInventoryPanel();

  // Botón X de cierre del inventario
  document.getElementById('btn-inv-close')?.addEventListener('click', () => {
    if (isInventoryOpen) closeInventory(controls);
  });

  // ── 3. Mouse tracking para #cursor-item ───────────────────────
  document.addEventListener('mousemove', (e) => {
    const el = document.getElementById('cursor-item');
    if (el && el.style.display !== 'none') {
      el.style.left = (e.clientX - 20) + 'px';
      el.style.top  = (e.clientY - 20) + 'px';
    }
  }, { passive: true });

  // ── 4. Click fuera del panel cierra el inventario ─────────────
  const invOverlay = document.getElementById('inventory-overlay');
  invOverlay?.addEventListener('click', (e) => {
    if (e.target === invOverlay) closeInventory(controls);
  });

  // ── 5. Teclado unificado (F3/F2, E, Escape, T, /, 1-9) ────────
  document.addEventListener('keydown', (e) => {
    const inMenu = document.body.classList.contains('menu-active');

    // Escape cierra modales abiertos primero
    if (e.code === 'Escape') {
      if (isOptionsOpen) {
        e.preventDefault();
        closeOptionsModal();
        return;
      }
      if (isCreateModalOpen) {
        e.preventDefault();
        closeCreateWorldModal();
        return;
      }
      if (isInventoryOpen) {
        e.preventDefault();
        closeInventory(controls);
        return;
      }
    }

    if (inMenu || isDeathScreenOpen || isOptionsOpen || isCreateModalOpen) return;

    // F3 o F2: toggle F3 Debug Screen
    if ((e.code === 'F3' || e.code === 'F2') && !isTypingInInput()) {
      e.preventDefault();
      isDebugOpen = !isDebugOpen;
      const dbg = document.getElementById('debug-overlay');
      if (dbg) dbg.style.display = isDebugOpen ? 'flex' : 'none';
      document.body.classList.toggle('debug-active', isDebugOpen);
      return;
    }

    // Tecla E: toggle inventario (si no estamos escribiendo en búsqueda ni chat)
    if (e.code === 'KeyE' && !isChatting && !isTypingInInput()) {
      if (isInventoryOpen) {
        e.preventDefault();
        closeInventory(controls);
        return;
      }
      if (controls.isLocked) {
        e.preventDefault();
        openInventory(controls, false);
        return;
      }
    }

    // Tecla T o '/': abrir chat
    if ((e.code === 'KeyT' || e.key === '/') && controls.isLocked && !isInventoryOpen && !isTypingInInput()) {
      e.preventDefault();
      isChatting = true;
      controls.unlock();
      const input = document.getElementById('chat-input');
      if (input) {
        input.style.display = 'block';
        input.value = e.key === '/' ? '/' : '';
        setTimeout(() => {
          input.focus();
          if (input.value) input.setSelectionRange(input.value.length, input.value.length);
        }, 10);
      }
      return;
    }

    // Teclas 1-9: cambiar slot del hotbar (guard seguro)
    if (isTypingInInput() || isInventoryOpen) return;
    const n = parseInt(e.key, 10);
    if (n >= 1 && n <= 9) {
      e.preventDefault();
      setSlot(n - 1);
    }
  });

  // ── 6. Rueda del ratón: SOLO ciclar hotbar cuando controls.isLocked ──
  //  Bug fix: permite scroll normal en #worlds-list, #chat-messages y #creative-catalog.
  document.addEventListener('wheel', (e) => {
    if (!controls.isLocked || isInventoryOpen) return;
    e.preventDefault();
    const dir  = e.deltaY > 0 ? 1 : -1;
    const next = ((selectedSlotIndex + dir) % 9 + 9) % 9;
    setSlot(next);
  }, { passive: false });

  // ── 7. Modales, Skin & Username ───────────────────────────────
  initModals();
  initSkinUploader();
  initUsernameInput();

  // ── 8. Chat input Enter / Escape ──────────────────────────────
  function closeChat(inputEl) {
    inputEl.value         = '';
    inputEl.style.display = 'none';
    isChatting = false;
    setTimeout(() => controls.lock(), 10);
  }

  const chatInputEl = document.getElementById('chat-input');
  if (chatInputEl) {
    chatInputEl.addEventListener('keydown', (e) => {
      if (e.code === 'Enter') {
        e.stopPropagation();
        const val = e.target.value.trim();
        if (val) {
          if (val.startsWith('/')) {
            handleSlashCommand(val);
          } else {
            sendChatMessage(val);
          }
        }
        closeChat(e.target);
      } else if (e.code === 'Escape') {
        e.stopPropagation();
        closeChat(e.target);
      }
    });
  }
}

// ═══════════════════════════════════════════════════════════════
//  🖥️  ACTUALIZACIÓN DEL HUD — llamar cada frame desde main.js
// ═══════════════════════════════════════════════════════════════

function getFacingLabel(yawRad) {
  // Normalizar yaw [0, 2π)
  const deg = (((-yawRad * 180) / Math.PI) % 360 + 360) % 360;
  if (deg >= 315 || deg < 45)  return 'North (-Z)';
  if (deg >= 45  && deg < 135) return 'East (+X)';
  if (deg >= 135 && deg < 225) return 'South (+Z)';
  return 'West (-X)';
}

function getTimeLabel(dayT) {
  if (typeof dayT !== 'number') return '—';
  const t = ((dayT % 1) + 1) % 1;
  let phase = 'Night';
  if (t < 0.08)      phase = 'Dawn';
  else if (t < 0.55) phase = 'Day';
  else if (t < 0.68) phase = 'Dusk';
  return `${phase} (${t.toFixed(2)})`;
}

/**
 * Actualiza barras de supervivencia y (si está visible) la pantalla F3 Debug.
 * @param {object}      player
 * @param {Map}         blockMap
 * @param {object|null} targetBlock
 * @param {object}      [extraInfo] — { biome, dayT, yaw, gamemode, fps }
 */
export function updateHUD(player, blockMap, targetBlock, extraInfo = {}) {
  // Actualizar barras de supervivencia y overlay submarino siempre
  updateHealthHungerUI(player);

  // Calcular FPS suavizado
  const now = performance.now();
  const dtMs = now - _lastHudTime;
  _lastHudTime = now;
  if (dtMs > 0 && dtMs < 500) {
    const instFps = 1000 / dtMs;
    _smoothFps = _smoothFps * 0.92 + instFps * 0.08;
  }

  // Solo tocar el DOM de F3 cuando la pantalla de debug está abierta
  if (!isDebugOpen) return;

  const elHX   = document.getElementById('hx');
  const elHY   = document.getElementById('hy');
  const elHZ   = document.getElementById('hz');
  const elHB   = document.getElementById('hb');
  const elBI   = document.getElementById('bi');
  const elVY   = document.getElementById('svy');
  const elSG   = document.getElementById('sg');
  const elFps  = document.getElementById('dbg-fps');
  const elChk  = document.getElementById('dbg-chunk');
  const elFac  = document.getElementById('dbg-facing');
  const elBio  = document.getElementById('dbg-biome');
  const elGm   = document.getElementById('dbg-gamemode');
  const elTime = document.getElementById('dbg-time');

  const px = player.position?.x ?? 0;
  const py = player.position?.y ?? 0;
  const pz = player.position?.z ?? 0;

  if (elHX)   elHX.textContent   = px.toFixed(1);
  if (elHY)   elHY.textContent   = py.toFixed(1);
  if (elHZ)   elHZ.textContent   = pz.toFixed(1);
  if (elHB)   elHB.textContent   = String(blockMap?.size ?? 0);
  if (elBI) {
    elBI.textContent = targetBlock
      ? `${getBlockDisplayName(targetBlock.type)} (${targetBlock.x}, ${targetBlock.y}, ${targetBlock.z})`
      : '—';
  }
  if (elVY)   elVY.textContent   = (player.velocity?.y ?? 0).toFixed(2);
  if (elSG)   elSG.textContent   = player.isOnGround ? '✓' : '✗';
  if (elFps)  elFps.textContent  = String(Math.round(extraInfo.fps ?? _smoothFps));
  if (elChk)  elChk.textContent  = `${Math.floor(px / 16)}, ${Math.floor(pz / 16)}`;

  const yaw = extraInfo.yaw ?? _controls?.getObject?.()?.rotation?.y ?? 0;
  if (elFac)  elFac.textContent  = getFacingLabel(yaw);
  if (elBio)  elBio.textContent  = extraInfo.biome ?? 'plains';

  const gm = extraInfo.gamemode ?? player.gamemode ?? currentGamemode;
  if (elGm)   elGm.textContent   = gm === 'survival' ? 'Survival' : 'Creative';
  if (elTime) elTime.textContent = getTimeLabel(extraInfo.dayT);
}