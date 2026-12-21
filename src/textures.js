// ═══════════════════════════════════════════════════════════════
//  src/textures.js  —  VibeCraft · Deterministic 16×16 Pixel Art
//
//  • 100% deterministic seeded PRNG (FNV-1a + Mulberry32) — identical
//    textures on every reload and across multiplayer clients.
//  • Classic Minecraft 16×16 pixel-art aesthetic for all 43 blocks.
//  • Exports:
//      MATERIALS          — 6-slot material arrays (vertexColors: false)
//                           for BoxGeometry (particles, held item, remote players, UI)
//      CHUNK_MATERIALS    — chunk mesh materials (vertexColors: true) for
//                           per-vertex AO, directional shading & baked voxel light
//      IS_MULTI_FACE      — Set of block IDs requiring 6 face slots in chunks
//      CRACK_TEXTURES     — 10 CanvasTextures (stages 0..9) for mining cracks
//      getBlockIconCanvas — cached isometric 3D icon (or sprite) renderer
// ═══════════════════════════════════════════════════════════════

import * as THREE from 'three';
import { BLOCKS, resolveBlockId } from './blocks.js';
import { applyWaterShader, applyFoliageShader, applyTerrainShader } from './shaders.js';

const S = 16;

// ── Deterministic Seeded PRNG (FNV-1a + Mulberry32) ─────────────
function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function makeRng(seedStr) {
  let a = hashString(seedStr) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── Canvas & Texture Factory ────────────────────────────────────
function createCanvas(size = S) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return c;
}

function makeTex(seedName, drawFn) {
  const canvas = createCanvas(S);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  const rng = makeRng(seedName);
  drawFn(ctx, rng, S, S);

  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestMipmapNearestFilter;
  if ('SRGBColorSpace' in THREE) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.needsUpdate = true;
  return { tex, canvas };
}

function fillNoise(ctx, rng, x0, y0, w, h, palette) {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      ctx.fillStyle = palette[(rng() * palette.length) | 0];
      ctx.fillRect(x, y, 1, 1);
    }
  }
}

function px(ctx, x, y, color, w = 1, h = 1) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

// ═══════════════════════════════════════════════════════════════
//  PIXEL-ART TEXTURES (16×16)
// ═══════════════════════════════════════════════════════════════

const T_DIRT = makeTex('dirt', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#866043', '#79553a', '#966c4a', '#6b482f', '#8e6646']);
  // Small pebble specks
  for (let i = 0; i < 10; i++) {
    px(ctx, (rng() * w) | 0, (rng() * h) | 0, rng() < 0.5 ? '#593b25' : '#a97d56');
  }
});

const T_GRASS_TOP = makeTex('grass_top', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#5d9b3b', '#528f32', '#68a645', '#4a832c', '#62a03f']);
  for (let i = 0; i < 16; i++) {
    px(ctx, (rng() * w) | 0, (rng() * h) | 0, rng() < 0.5 ? '#75b550' : '#417626');
  }
});

const T_GRASS_SIDE = makeTex('grass_side', (ctx, rng, w, h) => {
  ctx.drawImage(T_DIRT.canvas, 0, 0);
  // Jagged overhanging grass fringe
  const fringe = [3, 4, 3, 5, 4, 3, 4, 6, 4, 3, 5, 4, 3, 4, 5, 3];
  const greens = ['#5d9b3b', '#528f32', '#68a645', '#4a832c'];
  for (let x = 0; x < w; x++) {
    const depth = fringe[x];
    for (let y = 0; y < depth; y++) {
      px(ctx, x, y, greens[(rng() * greens.length) | 0]);
    }
    px(ctx, x, depth, 'rgba(30,20,10,0.35)');
  }
});

const T_SNOW = makeTex('snow', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#ffffff', '#f2f7fb', '#ffffff', '#e8f1f8', '#f7fbfe']);
});

const T_SNOW_GRASS_SIDE = makeTex('snow_grass_side', (ctx, rng, w, h) => {
  ctx.drawImage(T_DIRT.canvas, 0, 0);
  const fringe = [4, 5, 4, 6, 5, 4, 5, 7, 5, 4, 6, 5, 4, 5, 6, 4];
  const whites = ['#ffffff', '#f2f7fb', '#ffffff', '#e8f1f8'];
  for (let x = 0; x < w; x++) {
    const depth = fringe[x];
    for (let y = 0; y < depth; y++) {
      px(ctx, x, y, whites[(rng() * whites.length) | 0]);
    }
    px(ctx, x, depth, 'rgba(30,30,45,0.22)');
  }
});

const T_STONE = makeTex('stone', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#7f7f7f', '#757575', '#8a8a8a', '#6d6d6d', '#848484']);
  // Subtle horizontal stone striations
  for (let i = 0; i < 8; i++) {
    const x = (rng() * (w - 4)) | 0;
    const y = (rng() * h) | 0;
    px(ctx, x, y, rng() < 0.5 ? '#616161' : '#969696', 3 + ((rng() * 3) | 0), 1);
  }
});

const T_COBBLESTONE = makeTex('cobblestone', (ctx, rng, w, h) => {
  // Dark mortar base
  px(ctx, 0, 0, '#4f4f4f', w, h);
  const stones = [
    [1, 1, 5, 3], [7, 1, 4, 4], [12, 1, 3, 3],
    [0, 5, 4, 3], [5, 6, 5, 3], [11, 5, 5, 4],
    [1, 9, 6, 3], [8, 10, 4, 3], [13, 10, 3, 3],
    [0, 13, 5, 3], [6, 13, 5, 3], [12, 14, 4, 2],
  ];
  const grays = ['#8c8c8c', '#7c7c7c', '#9a9a9a', '#6e6e6e', '#858585'];
  for (const [sx, sy, sw, sh] of stones) {
    fillNoise(ctx, rng, sx, sy, sw, sh, grays);
    px(ctx, sx, sy, '#a6a6a6', sw, 1);
    px(ctx, sx, sy + sh - 1, '#5d5d5d', sw, 1);
  }
});

const T_BEDROCK = makeTex('bedrock', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#222222', '#3a3a3a', '#161616', '#545454', '#2c2c2c', '#0d0d0d']);
  for (let i = 0; i < 18; i++) {
    px(ctx, (rng() * (w - 2)) | 0, (rng() * h) | 0, rng() < 0.5 ? '#0b0b0b' : '#636363', 2, 1);
  }
});

const T_SAND = makeTex('sand', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#dfd39c', '#d7ca8f', '#e7dca8', '#cfc184', '#dcd097']);
  for (let i = 0; i < 18; i++) {
    px(ctx, (rng() * w) | 0, (rng() * h) | 0, rng() < 0.5 ? '#c4b476' : '#efe6b9');
  }
});

const T_GRAVEL = makeTex('gravel', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#827e7d', '#6e6a69', '#979291', '#787473', '#a6a19e', '#5e5a59']);
  for (let i = 0; i < 14; i++) {
    px(ctx, (rng() * w) | 0, (rng() * h) | 0, rng() < 0.5 ? '#524e4d' : '#b4afac');
  }
});

const T_CLAY = makeTex('clay', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#9ea4b0', '#949aa7', '#a8aeb9', '#8c929f', '#a2a8b4']);
});

const T_ICE = makeTex('ice', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#8bb8f8', '#80aff4', '#97c2fc', '#79a8ef']);
  // Diagonal specular glints
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  for (let i = 0; i < 6; i++) {
    px(ctx, 2 + i, 7 - i, 'rgba(255,255,255,0.55)');
    px(ctx, 3 + i, 7 - i, 'rgba(255,255,255,0.35)');
  }
  for (let i = 0; i < 4; i++) {
    px(ctx, 9 + i, 13 - i, 'rgba(255,255,255,0.45)');
  }
});

// ── Logs & Planks ───────────────────────────────────────────────
function makeLogTop(seedName, barkColor, ringLight, ringDark) {
  return makeTex(seedName, (ctx, rng, w, h) => {
    px(ctx, 0, 0, barkColor, w, h);
    fillNoise(ctx, rng, 1, 1, w - 2, h - 2, [ringLight, ringDark]);
    // Concentric rings
    ctx.strokeStyle = ringDark;
    ctx.lineWidth = 1;
    ctx.strokeRect(2.5, 2.5, 11, 11);
    ctx.strokeRect(4.5, 4.5, 7, 7);
    px(ctx, 7, 7, ringDark, 2, 2);
  });
}

function makeLogSide(seedName, palette, streakColor) {
  return makeTex(seedName, (ctx, rng, w, h) => {
    fillNoise(ctx, rng, 0, 0, w, h, palette);
    for (let x = 0; x < w; x += 2) {
      if (rng() < 0.65) {
        const y0 = (rng() * 6) | 0;
        px(ctx, x, y0, streakColor, 1, h - y0 - ((rng() * 4) | 0));
      }
    }
  });
}

const T_WOOD_TOP    = makeLogTop('wood_top', '#574227', '#b5925d', '#8c6b3f');
const T_WOOD_SIDE   = makeLogSide('wood_side', ['#6d5232', '#61482b', '#775a38', '#563f24'], '#49341d');

const T_BIRCH_TOP   = makeLogTop('birch_top', '#d7d4cc', '#cdb98a', '#ab9669');
const T_BIRCH_SIDE  = makeTex('birch_side', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#e6e4de', '#dcdad3', '#efede8', '#d2cfc7']);
  // Classic horizontal dark birch bark dashes
  const marks = [
    [1, 2, 4, 1], [9, 3, 5, 2], [3, 6, 3, 1], [11, 8, 4, 1],
    [0, 10, 5, 2], [8, 12, 4, 1], [2, 14, 3, 1], [12, 14, 3, 1],
  ];
  for (const [mx, my, mw, mh] of marks) {
    px(ctx, mx, my, '#3b3936', mw, mh);
    px(ctx, mx + 1, my, '#232220', Math.max(1, mw - 2), 1);
  }
});

const T_SPRUCE_TOP  = makeLogTop('spruce_top', '#3b2615', '#876542', '#64482c');
const T_SPRUCE_SIDE = makeLogSide('spruce_side', ['#462d18', '#3c2513', '#51351d', '#331f0f'], '#26160a');

const T_OAK_PLANKS = makeTex('oak_planks', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#a88753', '#9d7c49', '#b4925d', '#927242', '#ae8c57']);
  // 4 horizontal plank seams
  for (let y = 0; y < h; y += 4) {
    px(ctx, 0, y, '#6b512c', w, 1);
    px(ctx, 0, y + 1, '#be9d67', w, 1);
  }
  // Vertical plank joints (staggered)
  px(ctx, 7, 0, '#6b512c', 1, 4);
  px(ctx, 13, 4, '#6b512c', 1, 4);
  px(ctx, 4, 8, '#6b512c', 1, 4);
  px(ctx, 10, 12, '#6b512c', 1, 4);
});

// ── Leaves (alpha-punched for alphaTest: 0.5) ───────────────────
function makeLeaves(seedName, palette, highlight) {
  return makeTex(seedName, (ctx, rng, w, h) => {
    fillNoise(ctx, rng, 0, 0, w, h, palette);
    for (let i = 0; i < 16; i++) {
      px(ctx, (rng() * (w - 1)) | 0, (rng() * (h - 1)) | 0, highlight, 2, 1);
    }
    // Deterministic transparent holes
    for (let i = 0; i < 48; i++) {
      ctx.clearRect((rng() * w) | 0, (rng() * h) | 0, 1, 1);
    }
  });
}

const T_LEAVES        = makeLeaves('leaves',        ['#377a22', '#2d671b', '#448a2d', '#245715', '#3e8128'], '#59a63c');
const T_BIRCH_LEAVES  = makeLeaves('birch_leaves',  ['#5b8c3e', '#4d7c33', '#6b9d4b', '#446f2c', '#629443'], '#7eb359');
const T_SPRUCE_LEAVES = makeLeaves('spruce_leaves', ['#2d5636', '#24472c', '#366340', '#1d3c24', '#315d3b'], '#447850');

// ── Ores (Stone base + authentic pixel ore clusters) ────────────
function makeOre(seedName, c1, c2, c3) {
  return makeTex(seedName, (ctx, rng) => {
    ctx.drawImage(T_STONE.canvas, 0, 0);
    const blobs = [
      [3, 3], [4, 3], [4, 4], [5, 4],
      [10, 2], [11, 2], [11, 3],
      [2, 10], [3, 10], [3, 11], [4, 11],
      [9, 9], [10, 9], [10, 10], [11, 10], [10, 11],
      [6, 13], [7, 13],
    ];
    for (const [bx, by] of blobs) {
      const r = rng();
      px(ctx, bx, by, r < 0.35 ? c1 : r < 0.75 ? c2 : c3);
    }
  });
}

const T_COAL_ORE     = makeOre('coal_ore',     '#171717', '#292929', '#3b3b3b');
const T_IRON_ORE     = makeOre('iron_ore',     '#d8af93', '#c4987a', '#e8c7ae');
const T_GOLD_ORE     = makeOre('gold_ore',     '#fcee4b', '#e6c229', '#fff799');
const T_DIAMOND_ORE  = makeOre('diamond_ore',  '#4aedd9', '#2bc7b8', '#a0fff5');
const T_REDSTONE_ORE = makeOre('redstone_ore', '#ff1e1e', '#cc0000', '#ff6e6e');

// ── Building & Architecture ─────────────────────────────────────
const T_GLASS = makeTex('glass', (ctx, _rng, w, h) => {
  ctx.clearRect(0, 0, w, h);
  px(ctx, 0, 0, 'rgba(185,228,248,0.16)', w, h);
  // Crisp outer frame
  px(ctx, 0, 0, 'rgba(215,242,255,0.9)', w, 1);
  px(ctx, 0, h - 1, 'rgba(170,215,240,0.85)', w, 1);
  px(ctx, 0, 0, 'rgba(215,242,255,0.9)', 1, h);
  px(ctx, w - 1, 0, 'rgba(170,215,240,0.85)', 1, h);
  // Classic diagonal white pixel reflections
  px(ctx, 2, 4, 'rgba(255,255,255,0.9)');
  px(ctx, 3, 3, 'rgba(255,255,255,0.9)');
  px(ctx, 4, 2, 'rgba(255,255,255,0.9)');
  px(ctx, 11, 13, 'rgba(255,255,255,0.85)');
  px(ctx, 12, 12, 'rgba(255,255,255,0.85)');
});

const T_BRICKS = makeTex('bricks', (ctx, rng, w, h) => {
  // Light mortar
  px(ctx, 0, 0, '#c2beb8', w, h);
  const reds = ['#9e4a38', '#8d3f2f', '#ab5440', '#964534', '#843a2b'];
  for (let row = 0; row < 4; row++) {
    const y = row * 4;
    const offset = (row % 2) * 4;
    for (let bx = -4; bx < w; bx += 8) {
      const x = bx + offset;
      const sx = Math.max(0, x + 1);
      const ex = Math.min(w, x + 8);
      if (ex > sx) {
        fillNoise(ctx, rng, sx, y + 1, ex - sx, 3, reds);
      }
    }
  }
});

const T_STONE_BRICKS = makeTex('stone_bricks', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#7d7d7d', '#737373', '#888888', '#6e6e6e']);
  // Mortar seams
  px(ctx, 0, 0, '#4f4f4f', w, 1);
  px(ctx, 0, 8, '#4f4f4f', w, 1);
  px(ctx, 0, 0, '#4f4f4f', 1, 8);
  px(ctx, 8, 8, '#4f4f4f', 1, 8);
  // Subtle highlights below seams
  px(ctx, 1, 1, '#989898', w - 1, 1);
  px(ctx, 1, 9, '#989898', w - 1, 1);
});

const T_OBSIDIAN = makeTex('obsidian', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#14121d', '#1c1829', '#0e0c14', '#261e38', '#191524']);
  for (let i = 0; i < 16; i++) {
    px(ctx, (rng() * w) | 0, (rng() * h) | 0, rng() < 0.4 ? '#4a3269' : '#35254d');
  }
});

// ── Functional & Light ──────────────────────────────────────────
const T_CRAFTING_TOP = makeTex('crafting_top', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#a07346', '#94683e', '#ad7e4f']);
  // Dark wood border
  px(ctx, 0, 0, '#5a3a1e', w, 1);
  px(ctx, 0, h - 1, '#5a3a1e', w, 1);
  px(ctx, 0, 0, '#5a3a1e', 1, h);
  px(ctx, w - 1, 0, '#5a3a1e', 1, h);
  // 3×3 crafting grid
  for (let gx = 0; gx < 3; gx++) {
    for (let gy = 0; gy < 3; gy++) {
      px(ctx, 2 + gx * 4, 2 + gy * 4, '#6b4726', 3, 3);
      px(ctx, 3 + gx * 4, 3 + gy * 4, '#b88a58', 2, 2);
    }
  }
});

const T_CRAFTING_SIDE = makeTex('crafting_side', (ctx, rng, w, h) => {
  ctx.drawImage(T_OAK_PLANKS.canvas, 0, 0);
  // Top brown trim
  px(ctx, 0, 0, '#634123', w, 3);
  px(ctx, 0, 3, '#4a2e16', w, 1);
  // Hanging saw & hammer silhouette
  px(ctx, 3, 5, '#4a2e16', 2, 6);
  px(ctx, 5, 5, '#9ea4aa', 2, 5);
  px(ctx, 10, 5, '#6b4726', 2, 7);
  px(ctx, 9, 5, '#8a9096', 4, 2);
});

const T_FURNACE_TOP = makeTex('furnace_top', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#828282', '#787878', '#8d8d8d', '#707070']);
  px(ctx, 0, 0, '#565656', w, 1);
  px(ctx, 0, h - 1, '#565656', w, 1);
  px(ctx, 0, 0, '#565656', 1, h);
  px(ctx, w - 1, 0, '#565656', 1, h);
});

const T_FURNACE_SIDE = makeTex('furnace_side', (ctx, _rng, w, h) => {
  ctx.drawImage(T_COBBLESTONE.canvas, 0, 0);
  px(ctx, 0, 7, '#585858', w, 2);
});

const T_FURNACE_FRONT = makeTex('furnace_front', (ctx, _rng, w, h) => {
  ctx.drawImage(T_COBBLESTONE.canvas, 0, 0);
  // Upper firebox arch
  px(ctx, 3, 2, '#222222', 10, 5);
  px(ctx, 4, 1, '#222222', 8, 1);
  // Glowing ember pixels inside
  px(ctx, 5, 5, '#4a2a16', 6, 2);
  px(ctx, 6, 6, '#b84b14', 4, 1);
  // Stone divider
  px(ctx, 0, 8, '#666666', w, 2);
  // Lower fuel chamber
  px(ctx, 4, 11, '#1d1d1d', 8, 4);
});

const T_TNT_TOP = makeTex('tnt_top', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#b32c22', '#c73428', '#99221a']);
  // Bundle outlines & center fuse
  for (let x = 0; x < w; x += 4) px(ctx, x, 0, '#5c140e', 1, h);
  for (let y = 0; y < h; y += 4) px(ctx, 0, y, '#5c140e', w, 1);
  px(ctx, 6, 6, '#333333', 4, 4);
  px(ctx, 7, 7, '#e6d8b5', 2, 2);
});

const T_TNT_BOTTOM = makeTex('tnt_bottom', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#9e241b', '#b32c22', '#821c14']);
  for (let x = 0; x < w; x += 4) px(ctx, x, 0, '#5c140e', 1, h);
});

const T_TNT_SIDE = makeTex('tnt_side', (ctx, rng, w, h) => {
  // Red dynamite sticks
  fillNoise(ctx, rng, 0, 0, w, h, ['#c93226', '#b82a1e', '#d63b2e']);
  for (let x = 0; x < w; x += 4) {
    px(ctx, x, 0, '#781912', 1, h);
  }
  // White center band
  px(ctx, 0, 5, '#eaeaea', w, 6);
  px(ctx, 0, 5, '#cfcfcf', w, 1);
  px(ctx, 0, 10, '#cfcfcf', w, 1);
  // Pixel "TNT" lettering
  // T
  px(ctx, 2, 6, '#1a1a1a', 3, 1);
  px(ctx, 3, 7, '#1a1a1a', 1, 3);
  // N
  px(ctx, 6, 6, '#1a1a1a', 1, 4);
  px(ctx, 7, 7, '#1a1a1a', 1, 1);
  px(ctx, 8, 8, '#1a1a1a', 1, 1);
  px(ctx, 9, 6, '#1a1a1a', 1, 4);
  // T
  px(ctx, 11, 6, '#1a1a1a', 3, 1);
  px(ctx, 12, 7, '#1a1a1a', 1, 3);
});

const T_GLOWSTONE = makeTex('glowstone', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#f5d76e', '#e5b842', '#fff0a6', '#c98e2c', '#f2c957']);
  for (let i = 0; i < 18; i++) {
    px(ctx, (rng() * (w - 1)) | 0, (rng() * (h - 1)) | 0, rng() < 0.45 ? '#fff9d6' : '#9c6419', 2, 1);
  }
});

const T_TORCH_STICK = makeTex('torch_stick', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#6e4621', '#5c3818', '#7d5228', '#4f2e12']);
  px(ctx, 0, 0, '#ffdd44', w, 3);
  px(ctx, 2, 0, '#fff7b0', w - 4, 2);
});

const T_TORCH_ICON = makeTex('torch_icon', (ctx, _rng, w, h) => {
  ctx.clearRect(0, 0, w, h);
  // Stick
  px(ctx, 7, 6, '#6e4621', 2, 9);
  px(ctx, 7, 8, '#4f2e12', 1, 7);
  // Flame
  px(ctx, 6, 3, '#ff8800', 4, 3);
  px(ctx, 7, 2, '#ffdd33', 2, 3);
  px(ctx, 7, 3, '#ffffff', 2, 1);
});

// ── Decor & Wool ────────────────────────────────────────────────
const T_BOOKSHELF = makeTex('bookshelf', (ctx, rng, w, h) => {
  ctx.drawImage(T_OAK_PLANKS.canvas, 0, 0);
  // Two dark shelf recesses
  px(ctx, 0, 2, '#2d2015', w, 5);
  px(ctx, 0, 9, '#2d2015', w, 5);
  const bookColors = ['#b3302a', '#2e5da8', '#3c8541', '#c79c2e', '#7c4b27', '#8a3478', '#d4d0c5'];
  for (const sy of [2, 9]) {
    let x = 0;
    while (x < w) {
      const bw = rng() < 0.6 ? 2 : 3;
      const bh = 4 + (rng() < 0.5 ? 1 : 0);
      const col = bookColors[(rng() * bookColors.length) | 0];
      px(ctx, x, sy + (5 - bh), col, Math.min(bw, w - x), bh);
      // Spine highlight
      px(ctx, x, sy + (5 - bh) + 1, 'rgba(255,255,255,0.22)', 1, bh - 2);
      x += bw;
    }
  }
});

function makeWool(seedName, palette) {
  return makeTex(seedName, (ctx, rng, w, h) => {
    fillNoise(ctx, rng, 0, 0, w, h, palette);
    // Subtle woven checker texture
    for (let y = 0; y < h; y += 2) {
      for (let x = (y % 4 === 0 ? 0 : 1); x < w; x += 2) {
        px(ctx, x, y, 'rgba(255,255,255,0.06)');
      }
    }
  });
}

const T_WOOL_WHITE  = makeWool('wool_white',  ['#e9ecec', '#dfe3e3', '#f2f5f5', '#d5dada']);
const T_WOOL_RED    = makeWool('wool_red',    ['#a12722', '#92221d', '#b02e28', '#861e1a']);
const T_WOOL_BLUE   = makeWool('wool_blue',   ['#35399d', '#2e328d', '#3e42ab', '#282c7d']);
const T_WOOL_YELLOW = makeWool('wool_yellow', ['#f0bc2e', '#e2ad24', '#f7c83e', '#d6a01c']);

// ── Fluids ──────────────────────────────────────────────────────
const T_WATER = makeTex('water', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, [
    'rgba(34,102,204,0.72)', 'rgba(28,90,188,0.72)',
    'rgba(44,116,216,0.72)', 'rgba(38,108,210,0.72)',
  ]);
  // Soft wave highlights
  px(ctx, 2, 3, 'rgba(130,200,255,0.35)', 5, 1);
  px(ctx, 9, 8, 'rgba(130,200,255,0.35)', 5, 1);
  px(ctx, 4, 13, 'rgba(160,220,255,0.30)', 4, 1);
});

const T_LAVA = makeTex('lava', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#d9450b', '#e85b0c', '#c73408', '#f57c14', '#b82806']);
  // Molten bright yellow-orange cells
  const cells = [[2, 2, 4, 3], [9, 4, 5, 3], [4, 9, 5, 4], [11, 11, 4, 3]];
  for (const [cx, cy, cw, ch] of cells) {
    px(ctx, cx, cy, '#ff9d1c', cw, ch);
    px(ctx, cx + 1, cy + 1, '#ffdd47', Math.max(1, cw - 2), Math.max(1, ch - 2));
  }
});

// ── Flora & Cross-Mesh ──────────────────────────────────────────
const T_TALL_GRASS = makeTex('tall_grass', (ctx, rng, w, h) => {
  ctx.clearRect(0, 0, w, h);
  const blades = [
    [2, 15, 7], [4, 15, 10], [6, 15, 8], [8, 15, 12],
    [10, 15, 9], [12, 15, 11], [14, 15, 6],
  ];
  const greens = ['#4c8a2c', '#5da138', '#3c7322', '#6cb344'];
  for (const [bx, by, bh] of blades) {
    for (let i = 0; i < bh; i++) {
      const sway = i > bh * 0.6 ? (bx < 8 ? -1 : 1) : 0;
      px(ctx, bx + sway, by - i, greens[(rng() * greens.length) | 0]);
    }
  }
});

const T_FLOWER_RED = makeTex('flower_red', (ctx, _rng, w, h) => {
  ctx.clearRect(0, 0, w, h);
  // Stem & leaves
  px(ctx, 7, 9, '#3a7a22', 2, 7);
  px(ctx, 5, 12, '#4d9630', 2, 2);
  px(ctx, 9, 11, '#4d9630', 2, 2);
  // Poppy petals
  px(ctx, 5, 4, '#d92121', 6, 5);
  px(ctx, 6, 3, '#eb3434', 4, 2);
  px(ctx, 7, 6, '#361313', 2, 2);
});

const T_FLOWER_YELLOW = makeTex('flower_yellow', (ctx, _rng, w, h) => {
  ctx.clearRect(0, 0, w, h);
  // Stem & leaves
  px(ctx, 7, 10, '#3a7a22', 2, 6);
  px(ctx, 5, 13, '#4d9630', 2, 2);
  px(ctx, 9, 12, '#4d9630', 2, 2);
  // Dandelion head
  px(ctx, 5, 5, '#f5d328', 6, 5);
  px(ctx, 6, 4, '#ffe854', 4, 2);
  px(ctx, 7, 6, '#d6a414', 2, 2);
});

const T_CACTUS_TOP = makeTex('cactus_top', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#497831', '#3f6b29', '#538638']);
  px(ctx, 2, 2, '#649646', w - 4, h - 4);
  px(ctx, 5, 5, '#3b6426', 6, 6);
});

const T_CACTUS_BOTTOM = makeTex('cactus_bottom', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#7a9a58', '#6c8c4c', '#85a662']);
});

const T_CACTUS_SIDE = makeTex('cactus_side', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#497831', '#3f6b29', '#538638', '#386124']);
  // Vertical ribs
  for (const rx of [0, 4, 8, 12]) {
    px(ctx, rx, 0, '#2c4f1c', 1, h);
    px(ctx, rx + 2, 0, '#5e9141', 1, h);
  }
  // Spines
  for (let y = 2; y < h; y += 4) {
    px(ctx, 1, y, '#1b2e11');
    px(ctx, 9, y + 1, '#1b2e11');
    px(ctx, 14, y, '#1b2e11');
  }
});

const T_DEEPSLATE = makeTex('deepslate', (ctx, rng, w, h) => {
  fillNoise(ctx, rng, 0, 0, w, h, ['#4c4c52', '#424248', '#56565d', '#3a3a40', '#48484f']);
  // Horizontal layered slate bands
  for (let y = 0; y < h; y += 3) {
    px(ctx, 0, y, '#323238', w, 1);
    px(ctx, (rng() * 6) | 0, y + 1, '#5e5e66', 5 + ((rng() * 5) | 0), 1);
  }
});

const T_SUGAR_CANE = makeTex('sugar_cane', (ctx, rng, w, h) => {
  ctx.clearRect(0, 0, w, h);
  const stalks = [3, 7, 11];
  const greens = ['#7ab849', '#6ba63d', '#89c756', '#5e9634'];
  for (const sx of stalks) {
    for (let y = 0; y < h; y++) {
      const col = (y % 5 === 0) ? '#4f822b' : greens[(rng() * greens.length) | 0];
      px(ctx, sx, y, col, 2, 1);
    }
    // Small leaf shoots
    px(ctx, sx - 1, 4, '#6ba63d', 1, 2);
    px(ctx, sx + 2, 10, '#89c756', 1, 2);
  }
});

// ═══════════════════════════════════════════════════════════════
//  CRACK_TEXTURES (Stages 0..9 for survival mining)
// ═══════════════════════════════════════════════════════════════

export const CRACK_TEXTURES = Array.from({ length: 10 }, (_, stage) => {
  const { tex } = makeTex(`crack_${stage}`, (ctx, rng, w, h) => {
    ctx.clearRect(0, 0, w, h);
    const branches = 2 + stage;
    const maxLen = 2 + Math.floor(stage * 0.9);
    for (let b = 0; b < branches; b++) {
      let cx = 7 + ((rng() * 3) | 0) - 1;
      let cy = 7 + ((rng() * 3) | 0) - 1;
      const angle = (b / branches) * Math.PI * 2 + (rng() - 0.5) * 0.6;
      const dx = Math.cos(angle);
      const dy = Math.sin(angle);
      for (let step = 0; step < maxLen; step++) {
        const pxX = Math.max(0, Math.min(w - 1, Math.round(cx + dx * step + (rng() - 0.5) * 1.1)));
        const pxY = Math.max(0, Math.min(h - 1, Math.round(cy + dy * step + (rng() - 0.5) * 1.1)));
        px(ctx, pxX, pxY, 'rgba(0,0,0,0.72)');
        if (stage >= 5 && rng() < 0.45) {
          px(ctx, Math.min(w - 1, pxX + 1), pxY, 'rgba(0,0,0,0.45)');
        }
      }
    }
  });
  return tex;
});

// ═══════════════════════════════════════════════════════════════
//  FACE TEXTURE MAPPING & MATERIAL BUILDERS
//  BoxGeometry / FACE_DEFS slot order:
//    0:+X(right), 1:-X(left), 2:+Y(top), 3:-Y(bottom), 4:+Z(front), 5:-Z(back)
// ═══════════════════════════════════════════════════════════════

// Each entry maps blockId -> [tRight, tLeft, tTop, tBottom, tFront, tBack]
const FACE_TEX_MAP = {
  grass         : [T_GRASS_SIDE, T_GRASS_SIDE, T_GRASS_TOP, T_DIRT, T_GRASS_SIDE, T_GRASS_SIDE],
  snow_grass    : [T_SNOW_GRASS_SIDE, T_SNOW_GRASS_SIDE, T_SNOW, T_DIRT, T_SNOW_GRASS_SIDE, T_SNOW_GRASS_SIDE],
  dirt          : [T_DIRT],
  stone         : [T_STONE],
  cobblestone   : [T_COBBLESTONE],
  deepslate     : [T_DEEPSLATE],
  bedrock       : [T_BEDROCK],
  sand          : [T_SAND],
  gravel        : [T_GRAVEL],
  clay          : [T_CLAY],
  snow          : [T_SNOW],
  ice           : [T_ICE],
  wood          : [T_WOOD_SIDE, T_WOOD_SIDE, T_WOOD_TOP, T_WOOD_TOP, T_WOOD_SIDE, T_WOOD_SIDE],
  oak_planks    : [T_OAK_PLANKS],
  leaves        : [T_LEAVES],
  birch_log     : [T_BIRCH_SIDE, T_BIRCH_SIDE, T_BIRCH_TOP, T_BIRCH_TOP, T_BIRCH_SIDE, T_BIRCH_SIDE],
  birch_leaves  : [T_BIRCH_LEAVES],
  spruce_log    : [T_SPRUCE_SIDE, T_SPRUCE_SIDE, T_SPRUCE_TOP, T_SPRUCE_TOP, T_SPRUCE_SIDE, T_SPRUCE_SIDE],
  spruce_leaves : [T_SPRUCE_LEAVES],
  coal_ore      : [T_COAL_ORE],
  iron_ore      : [T_IRON_ORE],
  gold_ore      : [T_GOLD_ORE],
  diamond_ore   : [T_DIAMOND_ORE],
  redstone_ore  : [T_REDSTONE_ORE],
  glass         : [T_GLASS],
  bricks        : [T_BRICKS],
  stone_bricks  : [T_STONE_BRICKS],
  bookshelf     : [T_BOOKSHELF, T_BOOKSHELF, T_OAK_PLANKS, T_OAK_PLANKS, T_BOOKSHELF, T_BOOKSHELF],
  crafting_table: [T_CRAFTING_SIDE, T_CRAFTING_SIDE, T_CRAFTING_TOP, T_OAK_PLANKS, T_CRAFTING_SIDE, T_CRAFTING_SIDE],
  furnace       : [T_FURNACE_SIDE, T_FURNACE_SIDE, T_FURNACE_TOP, T_FURNACE_TOP, T_FURNACE_FRONT, T_FURNACE_SIDE],
  obsidian      : [T_OBSIDIAN],
  glowstone     : [T_GLOWSTONE],
  tnt           : [T_TNT_SIDE, T_TNT_SIDE, T_TNT_TOP, T_TNT_BOTTOM, T_TNT_SIDE, T_TNT_SIDE],
  wool_white    : [T_WOOL_WHITE],
  wool_red      : [T_WOOL_RED],
  wool_blue     : [T_WOOL_BLUE],
  wool_yellow   : [T_WOOL_YELLOW],
  torch         : [T_TORCH_STICK],
  water         : [T_WATER],
  lava          : [T_LAVA],
  tall_grass    : [T_TALL_GRASS],
  flower_red    : [T_FLOWER_RED],
  flower_yellow : [T_FLOWER_YELLOW],
  cactus        : [T_CACTUS_SIDE, T_CACTUS_SIDE, T_CACTUS_TOP, T_CACTUS_BOTTOM, T_CACTUS_SIDE, T_CACTUS_SIDE],
  sugar_cane    : [T_SUGAR_CANE],
};

export const IS_MULTI_FACE = new Set(
  Object.keys(FACE_TEX_MAP).filter(id => FACE_TEX_MAP[id].length === 6)
);

function createMaterialForBlock(id, texObj, forChunkMesh) {
  const vc = forChunkMesh;

  if (id === 'leaves' || id === 'birch_leaves' || id === 'spruce_leaves') {
    const mat = new THREE.MeshLambertMaterial({
      map: texObj.tex,
      alphaTest: 0.5,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      vertexColors: vc,
    });
    if (forChunkMesh) applyFoliageShader(mat);
    return mat;
  }

  if (id === 'glass') {
    return new THREE.MeshLambertMaterial({
      map: texObj.tex,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      vertexColors: vc,
    });
  }

  if (id === 'ice') {
    return new THREE.MeshLambertMaterial({
      map: texObj.tex,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      vertexColors: vc,
    });
  }

  if (id === 'water') {
    const mat = new THREE.MeshLambertMaterial({
      map: texObj.tex,
      transparent: true,
      opacity: 0.74,
      side: THREE.DoubleSide,
      depthWrite: false,
      vertexColors: vc,
    });
    if (forChunkMesh) applyWaterShader(mat);
    return mat;
  }

  if (id === 'lava') {
    return new THREE.MeshBasicMaterial({
      map: texObj.tex,
      side: THREE.DoubleSide,
      vertexColors: vc,
    });
  }

  if (id === 'glowstone') {
    return new THREE.MeshBasicMaterial({
      map: texObj.tex,
      vertexColors: vc,
    });
  }

  if (id === 'tall_grass' || id === 'flower_red' || id === 'flower_yellow' || id === 'sugar_cane') {
    const mat = new THREE.MeshLambertMaterial({
      map: texObj.tex,
      alphaTest: 0.5,
      side: THREE.DoubleSide,
      vertexColors: vc,
    });
    if (forChunkMesh) applyFoliageShader(mat);
    return mat;
  }

  const mat = new THREE.MeshLambertMaterial({
    map: texObj.tex,
    vertexColors: vc,
  });
  if (forChunkMesh) applyTerrainShader(mat);
  return mat;
}

// ── Build MATERIALS (vertexColors: false) & CHUNK_MATERIALS (vertexColors: true)
export const MATERIALS = {};
export const CHUNK_MATERIALS = {};

for (const id of Object.keys(BLOCKS)) {
  if (id === 'torch') {
    const stickMat = new THREE.MeshLambertMaterial({ map: T_TORCH_STICK.tex });
    MATERIALS.torch = [
      stickMat,
      stickMat,
      new THREE.MeshBasicMaterial({ color: 0xffdd33 }),
      new THREE.MeshLambertMaterial({ color: 0x3a1a04 }),
      stickMat,
      stickMat,
    ];
    CHUNK_MATERIALS.torch = MATERIALS.torch;
    continue;
  }

  const faceList = FACE_TEX_MAP[id] || [T_STONE];
  if (faceList.length === 6) {
    // Deduplicate materials that share the same texture object within the 6 slots
    const stdCache = new Map();
    const chkCache = new Map();
    MATERIALS[id] = faceList.map(t => {
      if (!stdCache.has(t)) stdCache.set(t, createMaterialForBlock(id, t, false));
      return stdCache.get(t);
    });
    CHUNK_MATERIALS[id] = faceList.map(t => {
      if (!chkCache.has(t)) chkCache.set(t, createMaterialForBlock(id, t, true));
      return chkCache.get(t);
    });
  } else {
    const t = faceList[0];
    const stdMat = createMaterialForBlock(id, t, false);
    const chkMat = createMaterialForBlock(id, t, true);
    MATERIALS[id] = [stdMat, stdMat, stdMat, stdMat, stdMat, stdMat];
    CHUNK_MATERIALS[id] = chkMat;
  }
}

// ═══════════════════════════════════════════════════════════════
//  getBlockIconCanvas — Isometric 3D Block Icon (or 2D Sprite)
// ═══════════════════════════════════════════════════════════════

const _iconCache = new Map();

/**
 * Renders (and caches) a crisp pixel-art isometric 3D cube icon (or flat
 * centered sprite for torch / tall_grass / flowers) onto a Canvas of `size×size`.
 *
 * @param {string} type — Block ID (supports aliases)
 * @param {number} size — Pixel size (default 36)
 * @returns {HTMLCanvasElement}
 */
export function getBlockIconCanvas(type, size = 36) {
  const id = resolveBlockId(type) ?? 'stone';
  const cacheKey = `${id}:${size}`;
  if (_iconCache.has(cacheKey)) return _iconCache.get(cacheKey);

  const canvas = createCanvas(size);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  const def = BLOCKS[id];

  // Flat sprite icons for torches and cross-mesh flora
  if (id === 'torch' || (def && def.crossMesh)) {
    const srcCanvas = id === 'torch'
      ? T_TORCH_ICON.canvas
      : (FACE_TEX_MAP[id]?.[0]?.canvas ?? T_TALL_GRASS.canvas);
    const pad = Math.floor(size * 0.1);
    ctx.drawImage(srcCanvas, pad, pad, size - pad * 2, size - pad * 2);
    _iconCache.set(cacheKey, canvas);
    return canvas;
  }

  // Isometric 3D cube projection
  const faces = FACE_TEX_MAP[id] || [T_STONE];
  const topCanvas   = faces.length === 6 ? faces[2].canvas : faces[0].canvas;
  const leftCanvas  = faces.length === 6 ? faces[4].canvas : faces[0].canvas; // front-left
  const rightCanvas = faces.length === 6 ? faces[0].canvas : faces[0].canvas; // right

  const cx = size * 0.5;
  const cy = size * 0.5;
  const rx = size * 0.42; // horizontal half-span
  const ry = size * 0.22; // vertical isometric step
  const h  = size * 0.44; // vertical face height

  // Helper: draw 16×16 canvas onto parallelogram defined by origin (ox,oy),
  // u-axis (ux,uy), v-axis (vx,vy), with optional dark shading overlay.
  function drawFace(src, ox, oy, ux, uy, vx, vy, shadeAlpha) {
    ctx.save();
    ctx.setTransform(ux / S, uy / S, vx / S, vy / S, ox, oy);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, 0, 0, S, S);
    if (shadeAlpha > 0) {
      ctx.fillStyle = `rgba(0,0,0,${shadeAlpha})`;
      ctx.fillRect(0, 0, S, S);
    }
    ctx.restore();
  }

  // Top diamond: top vertex (cx, cy - h/2 - ry)
  const topY = cy - h * 0.5 - ry;
  drawFace(topCanvas,   cx,      topY,       rx,  ry, -rx, ry, 0.00);
  // Left face (front-facing): slightly shaded
  drawFace(leftCanvas,  cx - rx, topY + ry,  rx,  ry,   0,  h, 0.16);
  // Right face: deeper shade for 3D contrast
  drawFace(rightCanvas, cx,      topY + 2*ry, rx, -ry,  0,  h, 0.34);

  _iconCache.set(cacheKey, canvas);
  return canvas;
}
