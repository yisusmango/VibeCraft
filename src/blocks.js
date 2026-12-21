// ═══════════════════════════════════════════════════════════════
//  src/blocks.js  —  VibeCraft · Block Registry & Helpers
//
//  Canonical block definitions for 43 classic Minecraft blocks.
//  Preserves backwards-compatible IDs:
//    'grass', 'dirt', 'stone', 'wood', 'leaves', 'sand', 'glass',
//    'water', 'torch'
//  and resolves common aliases ('oak_log' -> 'wood', 'oak_leaves' -> 'leaves').
// ═══════════════════════════════════════════════════════════════

const BLOCK_ALIASES = Object.freeze({
  oak_log   : 'wood',
  oak_leaves: 'leaves',
});

function def(id, name, opts = {}) {
  const liquid    = Boolean(opts.liquid);
  const crossMesh = Boolean(opts.crossMesh);
  const solid     = opts.solid !== undefined ? opts.solid : (!liquid && !crossMesh);
  const transparent = opts.transparent !== undefined ? opts.transparent : (liquid || crossMesh);
  const breakable = opts.breakable !== undefined ? opts.breakable : !liquid;
  const hardness  = opts.hardness !== undefined ? opts.hardness : (breakable ? 1.0 : Infinity);
  const light     = opts.light ?? 0;
  const drop      = opts.drop !== undefined ? opts.drop : (breakable ? id : null);
  const category  = opts.category ?? 'building';

  return Object.freeze({
    id,
    name,
    solid,
    transparent,
    liquid,
    breakable,
    hardness,
    light,
    drop,
    crossMesh,
    category,
  });
}

export const BLOCKS = Object.freeze({
  // ── Nature / Terrain ──────────────────────────────────────────
  grass        : def('grass',         'Grass Block',    { hardness: 0.6,  drop: 'dirt',        category: 'nature' }),
  dirt         : def('dirt',          'Dirt',           { hardness: 0.5,  category: 'nature' }),
  stone        : def('stone',         'Stone',          { hardness: 1.5,  drop: 'cobblestone', category: 'building' }),
  cobblestone  : def('cobblestone',   'Cobblestone',    { hardness: 2.0,  category: 'building' }),
  deepslate    : def('deepslate',     'Deepslate',      { hardness: 3.0,  category: 'building' }),
  bedrock      : def('bedrock',       'Bedrock',        { breakable: false, hardness: Infinity, drop: null, category: 'nature' }),
  sand         : def('sand',          'Sand',           { hardness: 0.5,  category: 'nature' }),
  gravel       : def('gravel',        'Gravel',         { hardness: 0.6,  category: 'nature' }),
  clay         : def('clay',          'Clay',           { hardness: 0.6,  category: 'nature' }),
  snow         : def('snow',          'Snow Block',     { hardness: 0.4,  category: 'nature' }),
  snow_grass   : def('snow_grass',    'Snowy Grass',    { hardness: 0.6,  drop: 'dirt',        category: 'nature' }),
  ice          : def('ice',           'Ice',            { hardness: 0.5,  transparent: true, solid: true, drop: null, category: 'nature' }),

  // ── Woods & Leaves ────────────────────────────────────────────
  wood         : def('wood',          'Oak Log',        { hardness: 2.0,  category: 'nature' }),
  oak_planks   : def('oak_planks',    'Oak Planks',     { hardness: 2.0,  category: 'building' }),
  leaves       : def('leaves',        'Oak Leaves',     { hardness: 0.25, transparent: true, solid: true, drop: null, category: 'nature' }),
  birch_log    : def('birch_log',     'Birch Log',      { hardness: 2.0,  category: 'nature' }),
  birch_leaves : def('birch_leaves',  'Birch Leaves',   { hardness: 0.25, transparent: true, solid: true, drop: null, category: 'nature' }),
  spruce_log   : def('spruce_log',    'Spruce Log',     { hardness: 2.0,  category: 'nature' }),
  spruce_leaves: def('spruce_leaves', 'Spruce Leaves',  { hardness: 0.25, transparent: true, solid: true, drop: null, category: 'nature' }),

  // ── Ores ──────────────────────────────────────────────────────
  coal_ore     : def('coal_ore',      'Coal Ore',       { hardness: 3.0,  category: 'ores' }),
  iron_ore     : def('iron_ore',      'Iron Ore',       { hardness: 3.0,  category: 'ores' }),
  gold_ore     : def('gold_ore',      'Gold Ore',       { hardness: 3.0,  category: 'ores' }),
  diamond_ore  : def('diamond_ore',   'Diamond Ore',    { hardness: 3.5,  category: 'ores' }),
  redstone_ore : def('redstone_ore',  'Redstone Ore',   { hardness: 3.0,  light: 3, category: 'ores' }),

  // ── Building & Architecture ───────────────────────────────────
  glass        : def('glass',         'Glass',          { hardness: 0.3,  transparent: true, solid: true, drop: null, category: 'building' }),
  bricks       : def('bricks',        'Bricks',         { hardness: 2.0,  category: 'building' }),
  stone_bricks : def('stone_bricks',  'Stone Bricks',   { hardness: 1.5,  category: 'building' }),
  obsidian     : def('obsidian',      'Obsidian',       { hardness: 8.0,  category: 'building' }),

  // ── Functional & Light ────────────────────────────────────────
  crafting_table: def('crafting_table', 'Crafting Table', { hardness: 2.5, category: 'functional' }),
  furnace      : def('furnace',       'Furnace',        { hardness: 3.5,  category: 'functional' }),
  tnt          : def('tnt',           'TNT',            { hardness: 0.1,  category: 'functional' }),
  torch        : def('torch',         'Torch',          { solid: false, transparent: true, hardness: 0.05, light: 14, category: 'functional' }),
  glowstone    : def('glowstone',     'Glowstone',      { hardness: 0.4,  light: 15, category: 'decor' }),

  // ── Decor & Wool ──────────────────────────────────────────────
  bookshelf    : def('bookshelf',     'Bookshelf',      { hardness: 1.5,  category: 'decor' }),
  wool_white   : def('wool_white',    'White Wool',     { hardness: 0.8,  category: 'decor' }),
  wool_red     : def('wool_red',      'Red Wool',       { hardness: 0.8,  category: 'decor' }),
  wool_blue    : def('wool_blue',     'Blue Wool',      { hardness: 0.8,  category: 'decor' }),
  wool_yellow  : def('wool_yellow',   'Yellow Wool',    { hardness: 0.8,  category: 'decor' }),

  // ── Fluids ────────────────────────────────────────────────────
  water        : def('water',         'Water',          { liquid: true, solid: false, transparent: true, breakable: false, drop: null, category: 'nature' }),
  lava         : def('lava',          'Lava',           { liquid: true, solid: false, transparent: true, breakable: false, light: 15, drop: null, category: 'nature' }),

  // ── Flora & Cross-Mesh ────────────────────────────────────────
  tall_grass   : def('tall_grass',    'Tall Grass',     { crossMesh: true, solid: false, transparent: true, hardness: 0.05, drop: null, category: 'nature' }),
  flower_red   : def('flower_red',    'Poppy',          { crossMesh: true, solid: false, transparent: true, hardness: 0.05, category: 'decor' }),
  flower_yellow: def('flower_yellow', 'Dandelion',      { crossMesh: true, solid: false, transparent: true, hardness: 0.05, category: 'decor' }),
  cactus       : def('cactus',        'Cactus',         { hardness: 0.4,  category: 'nature' }),
  sugar_cane   : def('sugar_cane',    'Sugar Cane',     { crossMesh: true, solid: false, transparent: true, hardness: 0.05, category: 'nature' }),
});

export const BLOCK_IDS = Object.freeze(Object.keys(BLOCKS));

const LOG_IDS  = new Set(['wood', 'birch_log', 'spruce_log']);
const LEAF_IDS = new Set(['leaves', 'birch_leaves', 'spruce_leaves']);

/**
 * Resolves a block type string (including backwards-compat aliases like
 * 'oak_log' -> 'wood' and 'oak_leaves' -> 'leaves') to a canonical ID in BLOCKS.
 * Returns null if the type is invalid or unknown.
 */
export function resolveBlockId(type) {
  if (!type || typeof type !== 'string') return null;
  if (Object.prototype.hasOwnProperty.call(BLOCKS, type)) return type;
  const alias = BLOCK_ALIASES[type];
  return alias && Object.prototype.hasOwnProperty.call(BLOCKS, alias) ? alias : null;
}

export function getBlockDef(type) {
  const id = resolveBlockId(type);
  return id ? BLOCKS[id] : null;
}

export function isSolidBlock(type) {
  const d = getBlockDef(type);
  return d ? d.solid : false;
}

export function isTransparentBlock(type) {
  const d = getBlockDef(type);
  return d ? d.transparent : false;
}

export function isLiquidBlock(type) {
  const d = getBlockDef(type);
  return d ? d.liquid : false;
}

export function isBreakableBlock(type) {
  const d = getBlockDef(type);
  return d ? d.breakable : false;
}

export function isCrossMeshBlock(type) {
  const d = getBlockDef(type);
  return d ? d.crossMesh : false;
}

export function isLogBlock(type) {
  const id = resolveBlockId(type);
  return id ? LOG_IDS.has(id) : false;
}

export function isLeafBlock(type) {
  const id = resolveBlockId(type);
  return id ? LEAF_IDS.has(id) : false;
}
