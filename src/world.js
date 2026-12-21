// ═══════════════════════════════════════════════════════════════
//  src/world.js  —  VibeCraft · Voxel World, Biomes, AO & Lighting
//
//  • Per-face BufferGeometry chunk meshing with:
//      - Minecraft smooth per-vertex Ambient Occlusion (4-level + quad flip)
//      - Directional face shading (+Y 1.0, ±Z 0.82, ±X 0.68, -Y 0.50)
//      - Baked voxel block light from torches, glowstone, lava, redstone_ore
//        (ZERO unbounded THREE.PointLights!)
//      - Cross-quad geometry for tall_grass & flowers
//      - Fluid step faces between different water/lava levels
//  • Deterministic biome worldgen (plains, forest, desert, taiga,
//    mountains, snowy_peaks), SEA_LEVEL=2, beaches, ores, caves,
//    bedrock at y=-64, deterministic trees/cacti/flora.
//  • Delta tracking (_worldDeltas) for instant V2 saves & multiplayer sync.
//  • O(1) queued leaf decay & active-set water/lava fluid simulation.
// ═══════════════════════════════════════════════════════════════

import * as THREE from 'three';
import { CONFIG, SETTINGS } from './config.js';
import { createNoise2D, createNoise3D } from 'https://unpkg.com/simplex-noise@4.0.1/dist/esm/simplex-noise.js';
import {
  BLOCKS,
  resolveBlockId,
  getBlockDef,
  isSolidBlock,
  isTransparentBlock,
  isLiquidBlock,
  isBreakableBlock,
  isCrossMeshBlock,
  isLogBlock,
  isLeafBlock,
} from './blocks.js';
import { MATERIALS, CHUNK_MATERIALS, IS_MULTI_FACE } from './textures.js';

export { MATERIALS };

let _scene = null;
export function initWorld(scene) { _scene = scene; }

export const BLOCK_GEO = new THREE.BoxGeometry(1, 1, 1);
const _TORCH_GEO = new THREE.BoxGeometry(0.18, 0.62, 0.18);

// ═══════════════════════════════════════════════════════════════
//  WORLD STATE & CONSTANTS
// ═══════════════════════════════════════════════════════════════

export const blockMap = new Map();

const _chunkMeshes       = new Map(); // "cx,cz" -> { ims: THREE.Mesh[], torches: THREE.Mesh[] }
const _generatedChunks   = new Set(); // "cx,cz"
const _chunkMinYGenerated = new Map();
const _worldDeltas       = new Map(); // "x,y,z" -> { x, y, z, type: string|null, normal: {x,y,z}|null }
const _lightSources      = new Map(); // "x,y,z" -> { x, y, z, light: number }
const _activeFluids      = new Set(); // "x,y,z"
const _leafDecayQueue    = [];
const _leafDecaySet      = new Set();

const SEA_LEVEL  = 2;
const Y_SCAN_MIN = -64;
const Y_SCAN_MAX = 64;

let _noiseSeed  = Math.random();
let _seedInt    = Math.round(_noiseSeed * 0xffffffff) >>> 0;
let _noise2D    = null;
let _noise3D    = null;
let _lastChunkX = null;
let _lastChunkZ = null;
let _fluidTick  = 0;

const blockKey = (x, y, z) => `${x},${y},${z}`;
const chunkKey = (cx, cz)  => `${cx},${cz}`;

// Initialize noise with default seed
setNoiseSeed(_noiseSeed);

export const hasBlock = (x, y, z) => blockMap.has(blockKey(x, y, z));
export const getBlock = (x, y, z) => blockMap.get(blockKey(x, y, z)) ?? null;

export function getBlockType(x, y, z) {
  const data = blockMap.get(blockKey(x, y, z));
  return data ? data.type : null;
}

export function getNoiseSeed() {
  return _noiseSeed;
}

export function setNoiseSeed(seed) {
  const num = Number(seed);
  _noiseSeed = Number.isFinite(num) ? num : 0.42;
  let s = Math.round(_noiseSeed * 0xffffffff) >>> 0;
  _seedInt = s || 1;
  const prng = () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
  _noise2D = createNoise2D(prng);
  _noise3D = createNoise3D(prng);
}

// ── Deterministic Integer Coordinate Hashes (NO Math.random!) ───
function hash2D(x, z, salt = 0) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263) + Math.imul(salt | 0, 1442695041) + _seedInt) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function hash3D(x, y, z, salt = 0) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 1274126177) + Math.imul(z | 0, 668265263) + Math.imul(salt | 0, 1442695041) + _seedInt) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// ═══════════════════════════════════════════════════════════════
//  FACE DEFINITIONS, DIRECTIONAL SHADING & PRECOMPUTED AO OFFSETS
// ═══════════════════════════════════════════════════════════════

const AO_CURVE = [0.52, 0.70, 0.85, 1.00];

// Directional face brightness: top 1.0, N/S 0.82, E/W 0.68, bottom 0.50
const FACE_DEFS = [
  { dir: [-1,  0,  0], slot: 1, shade: 0.68, // -X (West)
    corners: [[-0.5, 0.5,-0.5],[-0.5,-0.5,-0.5],[-0.5, 0.5, 0.5],[-0.5,-0.5, 0.5]],
    uvs: [[0,1],[0,0],[1,1],[1,0]] },
  { dir: [ 1,  0,  0], slot: 0, shade: 0.68, // +X (East)
    corners: [[ 0.5, 0.5, 0.5],[ 0.5,-0.5, 0.5],[ 0.5, 0.5,-0.5],[ 0.5,-0.5,-0.5]],
    uvs: [[0,1],[0,0],[1,1],[1,0]] },
  { dir: [ 0, -1,  0], slot: 3, shade: 0.50, // -Y (Bottom)
    corners: [[ 0.5,-0.5, 0.5],[-0.5,-0.5, 0.5],[ 0.5,-0.5,-0.5],[-0.5,-0.5,-0.5]],
    uvs: [[1,0],[0,0],[1,1],[0,1]] },
  { dir: [ 0,  1,  0], slot: 2, shade: 1.00, // +Y (Top)
    corners: [[-0.5, 0.5, 0.5],[ 0.5, 0.5, 0.5],[-0.5, 0.5,-0.5],[ 0.5, 0.5,-0.5]],
    uvs: [[1,0],[0,0],[1,1],[0,1]] },
  { dir: [ 0,  0, -1], slot: 5, shade: 0.82, // -Z (North)
    corners: [[ 0.5,-0.5,-0.5],[-0.5,-0.5,-0.5],[ 0.5, 0.5,-0.5],[-0.5, 0.5,-0.5]],
    uvs: [[0,0],[1,0],[0,1],[1,1]] },
  { dir: [ 0,  0,  1], slot: 4, shade: 0.82, // +Z (South)
    corners: [[-0.5,-0.5, 0.5],[ 0.5,-0.5, 0.5],[-0.5, 0.5, 0.5],[ 0.5, 0.5, 0.5]],
    uvs: [[0,0],[1,0],[0,1],[1,1]] },
];

// Precompute the 3 AO neighbor offsets (side1, side2, corner) for each face & corner
for (const fd of FACE_DEFS) {
  const [dx, dy, dz] = fd.dir;
  fd.aoOffsets = fd.corners.map(([cx, cy, cz]) => {
    const sx = cx > 0 ? 1 : -1;
    const sy = cy > 0 ? 1 : -1;
    const sz = cz > 0 ? 1 : -1;
    if (dx !== 0) {
      return [
        dx, sy, 0,
        dx, 0, sz,
        dx, sy, sz,
      ];
    } else if (dy !== 0) {
      return [
        sx, dy, 0,
        0, dy, sz,
        sx, dy, sz,
      ];
    } else {
      return [
        sx, 0, dz,
        0, sy, dz,
        sx, sy, dz,
      ];
    }
  });
}

// Cross-quad geometry (2 intersecting diagonal quads) for tall_grass & flowers
const CROSS_R = 0.35;
const CROSS_QUADS = [
  {
    corners: [
      [-CROSS_R, -0.5, -CROSS_R],
      [ CROSS_R, -0.5,  CROSS_R],
      [-CROSS_R,  0.42, -CROSS_R],
      [ CROSS_R,  0.42,  CROSS_R],
    ],
    uvs: [[0, 0], [1, 0], [0, 1], [1, 1]],
  },
  {
    corners: [
      [-CROSS_R, -0.5,  CROSS_R],
      [ CROSS_R, -0.5, -CROSS_R],
      [-CROSS_R,  0.42,  CROSS_R],
      [ CROSS_R,  0.42, -CROSS_R],
    ],
    uvs: [[0, 0], [1, 0], [0, 1], [1, 1]],
  },
];

// ═══════════════════════════════════════════════════════════════
//  VOXEL LIGHT HELPERS
// ═══════════════════════════════════════════════════════════════

/**
 * Returns baked block light level (0..15) at integer voxel (x, y, z)
 * from nearby light-emitting blocks (torch, glowstone, lava, redstone_ore).
 */
export function getBlockLight(x, y, z) {
  if (_lightSources.size === 0) return 0;
  let maxL = 0;
  for (const src of _lightSources.values()) {
    const dist = Math.abs(src.x - x) + Math.abs(src.y - y) + Math.abs(src.z - z);
    if (dist < src.light) {
      const lvl = src.light - dist;
      if (lvl > maxL) {
        maxL = lvl;
        if (maxL >= 15) return 15;
      }
    }
  }
  return maxL;
}

function _sampleLocalLight(x, y, z, localLights) {
  if (localLights.length === 0) return 0;
  let maxL = 0;
  for (let i = 0; i < localLights.length; i++) {
    const src = localLights[i];
    const dist = Math.abs(src.x - x) + Math.abs(src.y - y) + Math.abs(src.z - z);
    if (dist < src.light) {
      const lvl = src.light - dist;
      if (lvl > maxL) {
        maxL = lvl;
        if (maxL >= 15) return 15;
      }
    }
  }
  return maxL;
}

function _occludesAO(x, y, z) {
  const d = blockMap.get(blockKey(x, y, z));
  return d && d.occludesAO ? 1 : 0;
}

// ═══════════════════════════════════════════════════════════════
//  CHUNK VISUAL MANAGEMENT & MESHING
// ═══════════════════════════════════════════════════════════════

function _unloadChunkVisuals(key, entry) {
  for (const m of entry.ims) {
    m.removeFromParent();
    m.geometry.dispose();
  }
  for (const tm of entry.torches) {
    tm.visible = false;
  }
  _chunkMeshes.delete(key);
}

export function resetChunks() {
  for (const [key, entry] of Array.from(_chunkMeshes)) {
    _unloadChunkVisuals(key, entry);
  }
  _generatedChunks.clear();
  _chunkMinYGenerated.clear();
  _lastChunkX = null;
  _lastChunkZ = null;
}

function _rebuildAffectedChunks(x, z, lightRadius = 0) {
  const CS = CONFIG.CHUNK_SIZE;
  const cx = Math.floor(x / CS);
  const cz = Math.floor(z / CS);
  const toRebuild = new Set([chunkKey(cx, cz)]);

  const lx = ((x % CS) + CS) % CS;
  const lz = ((z % CS) + CS) % CS;

  // Neighbor chunks on border (covers exposed faces + AO corners)
  const nearMinX = lx === 0 || (lightRadius > 0 && lx < lightRadius);
  const nearMaxX = lx === CS - 1 || (lightRadius > 0 && (CS - 1 - lx) < lightRadius);
  const nearMinZ = lz === 0 || (lightRadius > 0 && lz < lightRadius);
  const nearMaxZ = lz === CS - 1 || (lightRadius > 0 && (CS - 1 - lz) < lightRadius);

  if (nearMinX && _chunkMeshes.has(chunkKey(cx - 1, cz))) toRebuild.add(chunkKey(cx - 1, cz));
  if (nearMaxX && _chunkMeshes.has(chunkKey(cx + 1, cz))) toRebuild.add(chunkKey(cx + 1, cz));
  if (nearMinZ && _chunkMeshes.has(chunkKey(cx, cz - 1))) toRebuild.add(chunkKey(cx, cz - 1));
  if (nearMaxZ && _chunkMeshes.has(chunkKey(cx, cz + 1))) toRebuild.add(chunkKey(cx, cz + 1));

  // Diagonal corners for smooth AO across chunk corners
  if (lx === 0 && lz === 0 && _chunkMeshes.has(chunkKey(cx - 1, cz - 1))) toRebuild.add(chunkKey(cx - 1, cz - 1));
  if (lx === 0 && lz === CS - 1 && _chunkMeshes.has(chunkKey(cx - 1, cz + 1))) toRebuild.add(chunkKey(cx - 1, cz + 1));
  if (lx === CS - 1 && lz === 0 && _chunkMeshes.has(chunkKey(cx + 1, cz - 1))) toRebuild.add(chunkKey(cx + 1, cz - 1));
  if (lx === CS - 1 && lz === CS - 1 && _chunkMeshes.has(chunkKey(cx + 1, cz + 1))) toRebuild.add(chunkKey(cx + 1, cz + 1));

  for (const key of toRebuild) {
    const [rcx, rcz] = key.split(',').map(Number);
    buildChunkMesh(rcx, rcz);
  }
}

export function buildChunkMesh(cx, cz) {
  if (!_scene) return;

  const key    = chunkKey(cx, cz);
  const CS     = CONFIG.CHUNK_SIZE;
  const xStart = cx * CS;
  const xEnd   = xStart + CS;
  const zStart = cz * CS;
  const zEnd   = zStart + CS;

  // 1. Dispose old chunk visuals
  if (_chunkMeshes.has(key)) {
    const old = _chunkMeshes.get(key);
    for (const m of old.ims) {
      m.removeFromParent();
      m.geometry.dispose();
    }
    _chunkMeshes.delete(key);
  }

  // 2. Collect light sources influencing this chunk (fast O(1) skip when none)
  const localLights = [];
  if (_lightSources.size > 0) {
    for (const src of _lightSources.values()) {
      const r = src.light;
      if (src.x >= xStart - r && src.x < xEnd + r && src.z >= zStart - r && src.z < zEnd + r) {
        localLights.push(src);
      }
    }
  }
  const hasLights = localLights.length > 0;

  // 3. Lazy per-type face buffers
  const makeBuf = () => ({ pos: [], nrm: [], uv: [], col: [], idx: [], vcnt: 0 });
  const faceData = new Map();

  function getBuf(type, slot) {
    let slots = faceData.get(type);
    if (!slots) {
      slots = IS_MULTI_FACE.has(type)
        ? Array.from({ length: 6 }, makeBuf)
        : [makeBuf()];
      faceData.set(type, slots);
    }
    return IS_MULTI_FACE.has(type) ? slots[slot] : slots[0];
  }

  const torches = [];

  // 4. Scan blocks in chunk and emit exposed faces
  for (let x = xStart; x < xEnd; x++) {
    for (let z = zStart; z < zEnd; z++) {
      for (let y = Y_SCAN_MIN; y <= Y_SCAN_MAX; y++) {
        const data = blockMap.get(blockKey(x, y, z));
        if (!data) continue;

        if (data.mesh) {
          data.mesh.visible = true;
          torches.push(data.mesh);
          continue;
        }

        const type = data.type;
        const def = BLOCKS[type];
        if (!def) continue;

        // ── Cross-Mesh (tall_grass, flowers) ──────────────────────
        if (def.crossMesh) {
          const buf = getBuf(type, 0);
          const bl = hasLights ? _sampleLocalLight(x, y, z, localLights) / 15 : 0;
          const r = 0.92 + bl * 0.65;
          const g = 0.92 + bl * 0.55;
          const b = 0.92 + bl * 0.35;

          for (let q = 0; q < CROSS_QUADS.length; q++) {
            const cq = CROSS_QUADS[q];
            const base = buf.vcnt;
            for (let vi = 0; vi < 4; vi++) {
              const [cx_off, cy_off, cz_off] = cq.corners[vi];
              buf.pos.push(x + cx_off, y + cy_off, z + cz_off);
              buf.nrm.push(0, 1, 0);
              buf.uv.push(cq.uvs[vi][0], cq.uvs[vi][1]);
              buf.col.push(r, g, b);
            }
            buf.idx.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
            buf.vcnt += 4;
          }
          continue;
        }

        // ── Fluid height & step-face logic ────────────────────────
        const isFluid  = def.liquid;
        const maxLevel = 8;
        let yTop = y + 0.5;
        if (isFluid) {
          const above = blockMap.get(blockKey(x, y + 1, z));
          if (above && above.type === type) {
            yTop = y + 0.5;
          } else {
            yTop = y - 0.5 + Math.min(1, (data.waterLevel || maxLevel) / maxLevel) * 0.88;
          }
        }
        const isSelfLit = (type === 'lava' || type === 'glowstone');

        for (let fi = 0; fi < 6; fi++) {
          const fd = FACE_DEFS[fi];
          const [dnx, dny, dnz] = fd.dir;
          const nx = x + dnx, ny = y + dny, nz = z + dnz;
          const neighb = blockMap.get(blockKey(nx, ny, nz));

          if (neighb) {
            const nDef = BLOCKS[neighb.type];
            if (isFluid && neighb.type === type) {
              // Render side step-face if neighbor fluid has lower waterLevel
              if (dny !== 0) continue;
              if ((neighb.waterLevel || maxLevel) >= (data.waterLevel || maxLevel)) continue;
            } else if (nDef && (!nDef.transparent || neighb.type === type)) {
              // Cull face against opaque neighbor or same transparent type (e.g. glass-glass, leaves-leaves)
              // Exception: render leaves-leaves interior? Actually culling same-type leaves keeps FPS high and avoids z-fighting!
              continue;
            }
          }

          const buf = getBuf(type, fd.slot);
          const base = buf.vcnt;

          // Sample voxel light at the air/neighbor space adjacent to this face
          const faceLight = hasLights && !isSelfLit
            ? _sampleLocalLight(nx, ny, nz, localLights) / 15
            : 0;

          const aoVals = [3, 3, 3, 3];

          for (let vi = 0; vi < 4; vi++) {
            const [cx_off, cy_off, cz_off] = fd.corners[vi];
            const vx = x + cx_off;
            const vy = isFluid ? (cy_off > 0 ? yTop : y - 0.5) : (y + cy_off);
            const vz = z + cz_off;

            buf.pos.push(vx, vy, vz);
            buf.nrm.push(dnx, dny, dnz);
            buf.uv.push(fd.uvs[vi][0], fd.uvs[vi][1]);

            if (isSelfLit) {
              const s = 0.88 + fd.shade * 0.12;
              buf.col.push(s, s, s);
            } else {
              let ao = 3;
              if (!isFluid) {
                const off = fd.aoOffsets[vi];
                const s1 = _occludesAO(x + off[0], y + off[1], z + off[2]);
                const s2 = _occludesAO(x + off[3], y + off[4], z + off[5]);
                const c  = (s1 && s2) ? 1 : _occludesAO(x + off[6], y + off[7], z + off[8]);
                ao = (s1 && s2) ? 0 : (3 - (s1 + s2 + c));
              }
              aoVals[vi] = ao;

              const shade = fd.shade * AO_CURVE[ao];
              // Warm HDR vertex light boost from torches/glowstone/lava
              const r = shade + faceLight * 0.90;
              const g = shade + faceLight * 0.72;
              const b = shade + faceLight * 0.44;
              buf.col.push(r, g, b);
            }
          }

          // Quad diagonal flip to prevent Minecraft AO anisotropy artifacts
          if (aoVals[0] + aoVals[3] > aoVals[1] + aoVals[2]) {
            buf.idx.push(base, base + 1, base + 3, base, base + 3, base + 2);
          } else {
            buf.idx.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
          }
          buf.vcnt += 4;
        }
      }
    }
  }

  // 5. Build BufferGeometry + Mesh per active block type
  const meshes = [];

  for (const [type, slots] of faceData) {
    let totalVerts = 0;
    let totalIdx   = 0;
    for (let s = 0; s < slots.length; s++) {
      totalVerts += slots[s].vcnt;
      totalIdx   += slots[s].idx.length;
    }
    if (totalVerts === 0) continue;

    const posArr = new Float32Array(totalVerts * 3);
    const nrmArr = new Float32Array(totalVerts * 3);
    const uvArr  = new Float32Array(totalVerts * 2);
    const colArr = new Float32Array(totalVerts * 3);
    const idxArr = new Uint32Array(totalIdx);

    const geo = new THREE.BufferGeometry();
    const isMulti = IS_MULTI_FACE.has(type);

    let posOff = 0, nrmOff = 0, uvOff = 0, colOff = 0, idxOff = 0, vertBase = 0;

    for (let s = 0; s < slots.length; s++) {
      const buf = slots[s];
      if (buf.vcnt === 0) continue;

      for (let i = 0; i < buf.pos.length; i++) posArr[posOff++] = buf.pos[i];
      for (let i = 0; i < buf.nrm.length; i++) nrmArr[nrmOff++] = buf.nrm[i];
      for (let i = 0; i < buf.uv.length;  i++) uvArr[uvOff++]   = buf.uv[i];
      for (let i = 0; i < buf.col.length; i++) colArr[colOff++] = buf.col[i];

      const groupIdxStart = idxOff;
      for (let i = 0; i < buf.idx.length; i++) {
        idxArr[idxOff++] = vertBase + buf.idx[i];
      }
      vertBase += buf.vcnt;

      if (isMulti) {
        const groupCount = idxOff - groupIdxStart;
        if (groupCount > 0) geo.addGroup(groupIdxStart, groupCount, s);
      }
    }

    geo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    geo.setAttribute('normal',   new THREE.BufferAttribute(nrmArr, 3));
    geo.setAttribute('uv',       new THREE.BufferAttribute(uvArr,  2));
    geo.setAttribute('color',    new THREE.BufferAttribute(colArr, 3));
    geo.setIndex(new THREE.BufferAttribute(idxArr, 1));
    geo.computeBoundingSphere();

    const def  = BLOCKS[type];
    const mat  = CHUNK_MATERIALS[type];
    const mesh = new THREE.Mesh(geo, mat);
    const casts = def && !def.liquid && !def.crossMesh && type !== 'glass' && type !== 'ice';
    mesh.castShadow    = Boolean(casts);
    mesh.receiveShadow = true;
    mesh.userData.isChunkMesh = true;
    if (def && def.crossMesh) mesh.userData.isCrossMesh = true;
    if (def && def.liquid)    mesh.userData.isLiquidMesh = true;

    _scene.add(mesh);
    meshes.push(mesh);
  }

  _chunkMeshes.set(key, { ims: meshes, torches });
}

export function getBlockMeshes() {
  const result = [];
  for (const entry of _chunkMeshes.values()) {
    for (const im of entry.ims)     result.push(im);
    for (const tm of entry.torches) result.push(tm);
  }
  return result;
}

// ═══════════════════════════════════════════════════════════════
//  FLUID & LEAF QUEUE HELPERS
// ═══════════════════════════════════════════════════════════════

const SIX_DIRS = [
  [ 1,  0,  0], [-1,  0,  0],
  [ 0,  1,  0], [ 0, -1,  0],
  [ 0,  0,  1], [ 0,  0, -1],
];

function _wakeAdjacentFluids(x, y, z) {
  for (let i = 0; i < 6; i++) {
    const nx = x + SIX_DIRS[i][0];
    const ny = y + SIX_DIRS[i][1];
    const nz = z + SIX_DIRS[i][2];
    const nKey = blockKey(nx, ny, nz);
    const n = blockMap.get(nKey);
    if (n && isLiquidBlock(n.type)) {
      _activeFluids.add(nKey);
    }
  }
}

function _enqueueNearbyLeaves(x, y, z) {
  for (let dx = -4; dx <= 4; dx++) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dz = -4; dz <= 4; dz++) {
        const lk = blockKey(x + dx, y + dy, z + dz);
        if (_leafDecaySet.has(lk)) continue;
        const d = blockMap.get(lk);
        if (d && isLeafBlock(d.type)) {
          _leafDecaySet.add(lk);
          _leafDecayQueue.push(lk);
        }
      }
    }
  }
}

// ═══════════════════════════════════════════════════════════════
//  addBlock & removeBlock
// ═══════════════════════════════════════════════════════════════

export function addBlock(
  x, y, z,
  type = 'grass',
  normal = null,
  { rebuild = true, waterLevel = null, isSource = true, recordDelta = rebuild } = {}
) {
  // Guard against falsy or unknown block types
  const resolved = resolveBlockId(type);
  if (!resolved) return;

  const def = BLOCKS[resolved];
  const key = blockKey(x, y, z);
  const existing = blockMap.get(key);

  if (existing && !isLiquidBlock(existing.type) && !isCrossMeshBlock(existing.type)) {
    return;
  }
  if (existing && (isLiquidBlock(existing.type) || isCrossMeshBlock(existing.type)) && existing.type !== resolved) {
    _lightSources.delete(key);
    _activeFluids.delete(key);
    blockMap.delete(key);
  }

  const normObj = normal ? { x: normal.x, y: normal.y, z: normal.z } : null;

  if (resolved === 'torch') {
    if (normal && normal.y === -1) return;

    const TILT = Math.PI / 6, WALL_OFF = 0.35, WALL_Y = y - 0.15;
    const mesh = new THREE.Mesh(_TORCH_GEO, MATERIALS.torch);
    mesh.castShadow = mesh.receiveShadow = false;

    if (!normal || normal.y === 1) {
      mesh.position.set(x, y - 0.19, z);
    } else if (normal.x === 1) {
      mesh.position.set(x - WALL_OFF, WALL_Y, z);
      mesh.rotation.z = -TILT;
    } else if (normal.x === -1) {
      mesh.position.set(x + WALL_OFF, WALL_Y, z);
      mesh.rotation.z = TILT;
    } else if (normal.z === 1) {
      mesh.position.set(x, WALL_Y, z - WALL_OFF);
      mesh.rotation.x = TILT;
    } else if (normal.z === -1) {
      mesh.position.set(x, WALL_Y, z + WALL_OFF);
      mesh.rotation.x = -TILT;
    }

    mesh.userData.blockPos  = { x, y, z };
    mesh.userData.blockType = 'torch';
    mesh.userData.normal    = normObj;
    if (_scene) _scene.add(mesh);

    blockMap.set(key, {
      x, y, z,
      type      : 'torch',
      normal    : normObj,
      isSolid   : false,
      occludesAO: false,
      mesh,
    });

    _lightSources.set(key, { x, y, z, light: def.light });
    if (recordDelta) _worldDeltas.set(key, { x, y, z, type: 'torch', normal: normObj });
    if (rebuild) _rebuildAffectedChunks(x, z, def.light);
    return;
  }

  const lvl = def.liquid ? (waterLevel ?? 8) : 0;

  blockMap.set(key, {
    x, y, z,
    type      : resolved,
    normal    : normObj,
    isSolid   : def.solid,
    occludesAO: def.solid && !def.transparent,
    waterLevel: lvl,
    isSource  : def.liquid ? isSource : undefined,
  });

  if (def.light > 0) {
    _lightSources.set(key, { x, y, z, light: def.light });
  }
  if (def.liquid && rebuild) {
    _activeFluids.add(key);
  }
  if (recordDelta) {
    _worldDeltas.set(key, { x, y, z, type: resolved, normal: normObj });
  }
  if (rebuild) {
    _rebuildAffectedChunks(x, z, def.light);
  }
}

export function removeBlock(x, y, z, { rebuild = true, recordDelta = rebuild } = {}) {
  const key = blockKey(x, y, z);
  const data = blockMap.get(key);
  if (!data) return;

  const def = BLOCKS[data.type];
  const oldLight = def ? def.light : 0;
  const wasLog = isLogBlock(data.type);

  if (data.mesh) {
    if (_scene) _scene.remove(data.mesh);
    if (data.mesh.geometry && data.mesh.geometry !== _TORCH_GEO) {
      data.mesh.geometry.dispose();
    }
  }

  blockMap.delete(key);
  _lightSources.delete(key);
  _activeFluids.delete(key);

  if (recordDelta) {
    _worldDeltas.set(key, { x, y, z, type: null, normal: null });
  }

  if (rebuild) {
    _wakeAdjacentFluids(x, y, z);
    if (wasLog) _enqueueNearbyLeaves(x, y, z);
    _rebuildAffectedChunks(x, z, oldLight);
  }
}

// ═══════════════════════════════════════════════════════════════
//  explodeAt — TNT / Explosion Crater
// ═══════════════════════════════════════════════════════════════

/**
 * Carves a spherical explosion crater centered at (x, y, z) with given radius.
 * Respects bedrock and obsidian. Records deltas, wakes fluids, rebuilds chunks.
 * Returns array of destroyed blocks: [{ x, y, z, type }].
 */
export function explodeAt(x, y, z, radius = 4) {
  const CS = CONFIG.CHUNK_SIZE;
  const rCeil = Math.ceil(radius);
  const rSq = radius * radius;
  const destroyed = [];
  const dirtyChunks = new Set();

  for (let dx = -rCeil; dx <= rCeil; dx++) {
    for (let dy = -rCeil; dy <= rCeil; dy++) {
      for (let dz = -rCeil; dz <= rCeil; dz++) {
        const distSq = dx * dx + dy * dy + dz * dz;
        if (distSq > rSq) continue;

        const bx = Math.round(x + dx);
        const by = Math.round(y + dy);
        const bz = Math.round(z + dz);

        // Organic edge falloff on outer shell
        const dist = Math.sqrt(distSq);
        if (dist > radius * 0.75 && hash3D(bx, by, bz, 777) > 0.65) continue;

        const data = blockMap.get(blockKey(bx, by, bz));
        if (!data) continue;
        if (data.type === 'bedrock' || data.type === 'obsidian') continue;
        if (by <= -64) continue;

        destroyed.push({ x: bx, y: by, z: bz, type: data.type });
        removeBlock(bx, by, bz, { rebuild: false, recordDelta: true });
        _wakeAdjacentFluids(bx, by, bz);

        const ccx = Math.floor(bx / CS);
        const ccz = Math.floor(bz / CS);
        dirtyChunks.add(chunkKey(ccx, ccz));
        const lx = ((bx % CS) + CS) % CS;
        const lz = ((bz % CS) + CS) % CS;
        if (lx === 0)      dirtyChunks.add(chunkKey(ccx - 1, ccz));
        if (lx === CS - 1) dirtyChunks.add(chunkKey(ccx + 1, ccz));
        if (lz === 0)      dirtyChunks.add(chunkKey(ccx, ccz - 1));
        if (lz === CS - 1) dirtyChunks.add(chunkKey(ccx, ccz + 1));
      }
    }
  }

  for (const key of dirtyChunks) {
    if (_chunkMeshes.has(key)) {
      const [ccx, ccz] = key.split(',').map(Number);
      buildChunkMesh(ccx, ccz);
    }
  }

  return destroyed;
}

// ═══════════════════════════════════════════════════════════════
//  BIOMES & DETERMINISTIC WORLD GENERATION (Caves & Cliffs 1:1)
// ═══════════════════════════════════════════════════════════════

function _smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// Deterministic chunk-local PRNG (Mulberry32 seeded by world seed + cx, cz, salt)
function _makeChunkRng(cx, cz, salt = 0) {
  let a = (Math.imul(cx | 0, 374761393) + Math.imul(cz | 0, 668265263) + Math.imul(salt | 0, 1442695041) + _seedInt) >>> 0;
  if (a === 0) a = 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Multi-noise column sampler (Continentalness, Erosion, Peaks/Valleys,
// Temperature, Moisture, River channel). Continuous across all chunks.
function _sampleColumnClimate(x, z) {
  const continental = _noise2D((x + 1100) * 0.0020, (z - 1700) * 0.0020);
  const erosion     = _noise2D((x - 3700) * 0.0030, (z + 2900) * 0.0030);
  const pvRaw       = _noise2D((x + 5300) * 0.0042, (z + 4100) * 0.0042);
  const pv          = 1.0 - Math.abs(Math.abs(pvRaw) * 2.0 - 1.0); // ridge in [0, 1]
  const temp        = _noise2D((x + 8100) * 0.0023, (z - 6300) * 0.0023);
  const moist       = _noise2D((x - 9700) * 0.0023, (z + 7900) * 0.0023);
  const riverN      = _noise2D((x - 2100) * 0.0034, (z - 4700) * 0.0034)
                    + 0.22 * _noise2D((x - 2100) * 0.0105, (z - 4700) * 0.0105);

  // Gentle scenic inland lift near world origin (0..16, 0..16) so spawn & menu
  // panorama land on lush terrain with rivers/mountains nearby rather than ocean
  const distOrigin = Math.hypot(x - 8, z - 8);
  const spawnLift  = (1.0 - _smoothstep(24, 96, distOrigin)) * 0.38;

  return {
    continental: Math.min(1, continental + spawnLift),
    erosion,
    pv,
    pvRaw,
    temp,
    moist,
    riverN,
  };
}

/**
 * Smooth continuous surface height at world column (x, z).
 * Uses Continentalness + Erosion + Peaks/Valleys + River channel carving
 * with smooth blending so biome transitions have zero artificial cliffs.
 */
export function getSurfaceHeightAt(x, z) {
  const c = _sampleColumnClimate(x, z);

  // Detail noise (3 octaves)
  const n1 = _noise2D(x * 0.010, z * 0.010);
  const n2 = _noise2D(x * 0.032, z * 0.032);
  const n3 = _noise2D(x * 0.085, z * 0.085);
  const detail = n1 * 0.62 + n2 * 0.28 + n3 * 0.10;

  // 1. Continental base elevation: ocean basin (-10) -> coast (+2) -> inland (+5..+14)
  let h;
  if (c.continental < -0.28) {
    const t = _smoothstep(-0.75, -0.28, c.continental);
    h = -10 + t * 11 + detail * 2.5;
  } else {
    const inlandT = _smoothstep(-0.28, 0.55, c.continental);
    // Erosion flattens plains (erosion > 0.2) and roughens hills (erosion < -0.1)
    const rugged = 1.0 - _smoothstep(-0.35, 0.45, c.erosion);
    const amp = 3.5 + rugged * 8.5;
    h = 2.0 + inlandT * 7.5 + detail * amp;

    // Peaks & Valleys mountain uplift
    const mtnMask = _smoothstep(0.10, 0.65, c.continental) * _smoothstep(0.32, 0.85, c.pv) * (0.45 + 0.55 * rugged);
    if (mtnMask > 0.001) {
      const peakDetail = Math.abs(_noise2D((x - 900) * 0.022, (z + 900) * 0.022));
      h += mtnMask * (18 + peakDetail * 24);
    }
  }

  // 2. Winding River carving when inland
  const riverAbs = Math.abs(c.riverN);
  if (c.continental > -0.26 && riverAbs < 0.085) {
    const inlandMask = _smoothstep(-0.26, -0.05, c.continental);
    const channelT = 1.0 - _smoothstep(0.018, 0.085, riverAbs);
    const riverBed = SEA_LEVEL - 3.5 + n2 * 1.2;
    h = h * (1.0 - channelT * inlandMask) + riverBed * (channelT * inlandMask);
  }

  return Math.max(-56, Math.min(58, Math.round(h)));
}

/**
 * Returns deterministic biome ID at world column (x, z):
 * 'ocean' | 'beach' | 'plains' | 'forest' | 'birch_forest' |
 * 'desert' | 'taiga' | 'mountains' | 'snowy_peaks'
 */
export function getBiomeAt(x, z) {
  const c = _sampleColumnClimate(x, z);
  const h = getSurfaceHeightAt(x, z);

  if (c.continental < -0.32 && h < SEA_LEVEL) return 'ocean';
  if (c.continental < -0.14 && h >= SEA_LEVEL - 1 && h <= SEA_LEVEL + 2 && c.temp > -0.25) return 'beach';

  if (h >= 24 || (c.continental > 0.25 && c.pv > 0.68 && c.erosion < 0.15)) {
    return (c.temp < -0.05 || h >= 32) ? 'snowy_peaks' : 'mountains';
  }
  if (c.temp > 0.28 && c.moist < 0.08) return 'desert';
  if (c.temp < -0.22) return 'taiga';
  if (c.moist > 0.24 && c.temp > -0.05 && c.temp < 0.22) return 'birch_forest';
  if (c.moist > 0.08) return 'forest';
  return 'plains';
}

function _setGenBlock(x, y, z, type) {
  const def = BLOCKS[type];
  if (!def) return;
  const key = blockKey(x, y, z);
  blockMap.set(key, {
    x, y, z,
    type,
    normal    : null,
    isSolid   : def.solid,
    occludesAO: def.solid && !def.transparent,
    waterLevel: def.liquid ? 8 : 0,
    isSource  : def.liquid ? true : undefined,
  });
  if (def.light > 0) {
    _lightSources.set(key, { x, y, z, light: def.light });
  }
}

// ── Deterministic Trees (Oak, Birch, Spruce) ────────────────────
function _generateTree(startX, startY, startZ, variant = 'oak') {
  const logType  = variant === 'birch' ? 'birch_log' : variant === 'spruce' ? 'spruce_log' : 'wood';
  const leafType = variant === 'birch' ? 'birch_leaves' : variant === 'spruce' ? 'spruce_leaves' : 'leaves';

  if (variant === 'spruce') {
    const trunkHeight = 6 + ((hash2D(startX, startZ, 11) * 3) | 0);
    for (let y = startY + 2; y <= startY + trunkHeight + 2; y++) {
      const topDist = (startY + trunkHeight + 2) - y;
      let radius = 0;
      if (topDist === 0) radius = 0;
      else if (topDist === 1 || topDist === 2) radius = 1;
      else if (topDist <= 5) radius = 2;
      else radius = 1;

      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          if (dx === 0 && dz === 0 && y <= startY + trunkHeight) continue;
          if (radius >= 2 && Math.abs(dx) === radius && Math.abs(dz) === radius) continue;
          const lx = startX + dx, lz = startZ + dz;
          if (!hasBlock(lx, y, lz)) _setGenBlock(lx, y, lz, leafType);
        }
      }
    }
    for (let y = startY + 1; y <= startY + trunkHeight; y++) {
      _setGenBlock(startX, y, startZ, logType);
    }
    return;
  }

  const trunkHeight = (variant === 'birch' ? 5 : 4) + ((hash2D(startX, startZ, 13) * 3) | 0);
  const leafStart = startY + trunkHeight - 3;

  for (let y = leafStart; y <= startY + trunkHeight + 1; y++) {
    const relY = y - leafStart;
    const radius = relY >= 3 ? 1 : 2;
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        if (dx === 0 && dz === 0 && y <= startY + trunkHeight) continue;
        if (Math.abs(dx) === radius && Math.abs(dz) === radius && radius > 1) continue;
        if ((Math.abs(dx) === radius || Math.abs(dz) === radius) &&
            hash3D(startX + dx, y, startZ + dz, 29) < 0.18) continue;
        const lx = startX + dx, lz = startZ + dz;
        if (!hasBlock(lx, y, lz)) _setGenBlock(lx, y, lz, leafType);
      }
    }
  }

  for (let y = startY + 1; y <= startY + trunkHeight; y++) {
    _setGenBlock(startX, y, startZ, logType);
  }
}

// ── Authentic 3D Ore Vein & Underground Pocket Clusters ─────────
const ORE_SPECS = [
  // { type, veinsPerChunk, minSize, maxSize, minY, maxY, peakY (optional) }
  { type: 'coal_ore',     veins: 14, minSize: 5, maxSize: 10, minY: -15, maxY: 55,  peakY: null },
  { type: 'iron_ore',     veins: 12, minSize: 4, maxSize: 7,  minY: -55, maxY: 35,  peakY: 8    },
  { type: 'gold_ore',     veins: 4,  minSize: 3, maxSize: 6,  minY: -60, maxY: -16, peakY: -36  },
  { type: 'redstone_ore', veins: 5,  minSize: 4, maxSize: 6,  minY: -62, maxY: -36, peakY: -52  },
  { type: 'diamond_ore',  veins: 3,  minSize: 2, maxSize: 5,  minY: -62, maxY: -44, peakY: -58  },
  { type: 'gravel',       veins: 4,  minSize: 8, maxSize: 15, minY: -58, maxY: 22,  peakY: null },
  { type: 'dirt',         veins: 4,  minSize: 8, maxSize: 15, minY: -42, maxY: 26,  peakY: null },
];

const VEIN_STEPS = [
  [1, 0, 0], [-1, 0, 0],
  [0, 1, 0], [0, -1, 0],
  [0, 0, 1], [0, 0, -1],
];

function _placeOreVeins(cx, cz, xStart, zStart, CS) {
  const rng = _makeChunkRng(cx, cz, 9091);

  for (let si = 0; si < ORE_SPECS.length; si++) {
    const spec = ORE_SPECS[si];
    for (let v = 0; v < spec.veins; v++) {
      let vx = xStart + ((rng() * CS) | 0);
      let vz = zStart + ((rng() * CS) | 0);
      let vy;
      if (spec.peakY !== null) {
        // Triangular distribution peaking near peakY (authentic Minecraft ore curve)
        const u = (rng() + rng()) * 0.5;
        const spread = Math.max(spec.peakY - spec.minY, spec.maxY - spec.peakY);
        vy = Math.round(spec.peakY + (u * 2 - 1) * spread);
        vy = Math.max(spec.minY, Math.min(spec.maxY, vy));
      } else {
        vy = spec.minY + ((rng() * (spec.maxY - spec.minY + 1)) | 0);
      }

      const size = spec.minSize + ((rng() * (spec.maxSize - spec.minSize + 1)) | 0);
      for (let b = 0; b < size; b++) {
        if (vx >= xStart && vx < xStart + CS && vz >= zStart && vz < zStart + CS && vy > -63 && vy < 58) {
          const existing = blockMap.get(blockKey(vx, vy, vz));
          if (existing && (existing.type === 'stone' || existing.type === 'deepslate')) {
            _setGenBlock(vx, vy, vz, spec.type);
          }
        }
        const step = VEIN_STEPS[(rng() * 6) | 0];
        vx += step[0];
        vy += step[1];
        vz += step[2];
      }
    }
  }
}

// ── Authentic 1:1 Minecraft Caves (Spaghetti + Cheese + Deep Lava) ─
const CAVE_MIN_Y           = -60;
const CAVE_LAVA_LEVEL      = -54;
const CAVE_SURFACE_MARGIN  = 3;
const CAVE_ENTRANCE_CHANCE = 0.045;

function _carveCaves(xStart, xEnd, zStart, zEnd, CS, surfaceY) {
  for (let x = xStart; x < xEnd; x++) {
    for (let z = zStart; z < zEnd; z++) {
      const maxY = surfaceY[(x - xStart) * CS + (z - zStart)];
      if (maxY < CAVE_MIN_Y) continue;

      const underwater   = maxY < SEA_LEVEL;
      const allowSurface = !underwater && hash2D(x, z, 101) < CAVE_ENTRANCE_CHANCE;

      const caveFloor = CAVE_MIN_Y;
      const caveCeiling = allowSurface
        ? maxY
        : Math.min(underwater ? maxY - 3 : 16, Math.max(caveFloor, maxY - CAVE_SURFACE_MARGIN));

      if (caveFloor > caveCeiling) continue;

      for (let y = caveFloor; y <= caveCeiling; y++) {
        const key = blockKey(x, y, z);
        const data = blockMap.get(key);
        if (!data || data.type === 'bedrock' || data.type === 'water') continue;

        // 1. Spaghetti tunnels: intersection of two decorrelated 3D noise zero-isosurfaces
        const nA = _noise3D(x * 0.022, y * 0.028, z * 0.022);
        const nB = _noise3D((x + 1700) * 0.022, (y - 900) * 0.028, (z + 2300) * 0.022);
        const spaghetti = (nA * nA + nB * nB) < 0.018;

        // 2. Cheese caverns: large open underground chambers at lower Y
        let cheese = false;
        if (!spaghetti && y <= -6) {
          const cN = _noise3D((x - 3100) * 0.014, (y + 500) * 0.022, (z - 1900) * 0.014);
          cheese = cN > 0.56;
        }

        if (spaghetti || cheese) {
          _lightSources.delete(key);
          blockMap.delete(key);

          // Deep underground lava lakes at y <= -54
          if (y <= CAVE_LAVA_LEVEL) {
            _setGenBlock(x, y, z, 'lava');
          }

          // Remove floating grass/flora directly above a surface cave breach
          if (y >= maxY - 1) {
            const aboveKey = blockKey(x, y + 1, z);
            const above = blockMap.get(aboveKey);
            if (above && (above.type === 'grass' || above.type === 'snow_grass' || isCrossMeshBlock(above.type))) {
              blockMap.delete(aboveKey);
            }
          }
        }
      }
    }
  }
}

function _pickBaseStone(x, y, z) {
  // Irregular Minecraft Bedrock floor: 100% at -64, tapering -63..-61
  if (y === -63 && hash3D(x, y, z, 3) < 0.75) return 'bedrock';
  if (y === -62 && hash3D(x, y, z, 5) < 0.50) return 'bedrock';
  if (y === -61 && hash3D(x, y, z, 7) < 0.25) return 'bedrock';

  // Caves & Cliffs Deepslate transition around y = -24..-32
  if (y <= -32) return 'deepslate';
  if (y <= -24) {
    const t = (-24 - y) / 8; // 0 at -24, 1 at -32
    if (hash3D(x, y, z, 19) < t) return 'deepslate';
  }
  return 'stone';
}

function _applyChunkDeltas(cx, cz) {
  if (_worldDeltas.size === 0) return;
  const CS = CONFIG.CHUNK_SIZE;
  const xStart = cx * CS, xEnd = xStart + CS;
  const zStart = cz * CS, zEnd = zStart + CS;

  for (const delta of _worldDeltas.values()) {
    if (delta.x < xStart || delta.x >= xEnd || delta.z < zStart || delta.z >= zEnd) continue;
    if (delta.type === null) {
      removeBlock(delta.x, delta.y, delta.z, { rebuild: false, recordDelta: false });
    } else {
      const n = delta.normal ? new THREE.Vector3(delta.normal.x, delta.normal.y, delta.normal.z) : null;
      if (blockMap.has(blockKey(delta.x, delta.y, delta.z))) {
        removeBlock(delta.x, delta.y, delta.z, { rebuild: false, recordDelta: false });
      }
      addBlock(delta.x, delta.y, delta.z, delta.type, n, { rebuild: false, recordDelta: false });
    }
  }
}

function _generateChunk(cx, cz) {
  const CS     = CONFIG.CHUNK_SIZE;
  const xStart = cx * CS, xEnd = xStart + CS;
  const zStart = cz * CS, zEnd = zStart + CS;

  const surfaceY = new Int16Array(CS * CS);

  // Pass 1: Column terrain, biomes, rivers, beaches, trees & flora
  for (let x = xStart; x < xEnd; x++) {
    for (let z = zStart; z < zEnd; z++) {
      const c     = _sampleColumnClimate(x, z);
      const maxY  = getSurfaceHeightAt(x, z);
      const biome = getBiomeAt(x, z);
      const isRiver = c.continental > -0.26 && Math.abs(c.riverN) < 0.055;
      surfaceY[(x - xStart) * CS + (z - zStart)] = maxY;

      // 100% solid indestructible bedrock at y = -64
      _setGenBlock(x, -64, z, 'bedrock');

      // Subsurface base stone / deepslate / irregular bedrock
      const exposedRock = (biome === 'mountains' || biome === 'snowy_peaks') && maxY >= 20;
      const subDepth = exposedRock ? 0 : 4;
      const stoneTop = maxY - subDepth;
      for (let y = -63; y <= stoneTop; y++) {
        _setGenBlock(x, y, z, _pickBaseStone(x, y, z));
      }

      // Surface & subsurface layers
      if (maxY < SEA_LEVEL) {
        // Riverbed / Ocean bed: clay patches, gravel, sand
        const clayN = _noise2D((x + 6100) * 0.08, (z - 6100) * 0.08);
        const bedType = clayN > 0.48 ? 'clay'
                      : hash2D(x, z, 223) < 0.35 ? 'gravel'
                      : 'sand';
        for (let y = Math.max(-63, stoneTop + 1); y <= maxY; y++) {
          _setGenBlock(x, y, z, bedType);
        }
        for (let y = maxY + 1; y <= SEA_LEVEL; y++) {
          if (y === SEA_LEVEL && (biome === 'snowy_peaks' || (biome === 'taiga' && hash2D(x, z, 227) < 0.30))) {
            _setGenBlock(x, y, z, 'ice');
          } else {
            _setGenBlock(x, y, z, 'water');
          }
        }
      } else if (biome === 'desert') {
        for (let y = Math.max(-63, stoneTop + 1); y <= maxY; y++) {
          _setGenBlock(x, y, z, 'sand');
        }
        if (maxY >= SEA_LEVEL + 1 && hash2D(x, z, 307) < 0.007) {
          const cH = 2 + ((hash2D(x, z, 311) * 2) | 0);
          for (let cy = 1; cy <= cH; cy++) {
            _setGenBlock(x, maxY + cy, z, 'cactus');
          }
        }
      } else if (biome === 'beach' || (isRiver && maxY <= SEA_LEVEL + 1) || (maxY <= SEA_LEVEL + 1 && biome !== 'taiga' && biome !== 'snowy_peaks')) {
        // Sandy / gravel riverbanks & beaches
        const bankType = (isRiver && hash2D(x, z, 239) < 0.25) ? 'gravel' : 'sand';
        for (let y = Math.max(-63, stoneTop + 1); y <= maxY; y++) {
          _setGenBlock(x, y, z, bankType);
        }
        // Sugar cane along water edges (maxY === SEA_LEVEL)
        if (maxY === SEA_LEVEL && hash2D(x, z, 317) < 0.035) {
          const scH = 2 + ((hash2D(x, z, 319) * 2) | 0);
          for (let sy = 1; sy <= scH; sy++) {
            _setGenBlock(x, maxY + sy, z, 'sugar_cane');
          }
        }
      } else if (biome === 'snowy_peaks') {
        for (let y = Math.max(-63, stoneTop + 1); y < maxY; y++) {
          _setGenBlock(x, y, z, maxY >= 20 ? 'stone' : 'dirt');
        }
        _setGenBlock(x, maxY, z, maxY >= 16 ? 'snow' : 'snow_grass');
      } else if (biome === 'mountains') {
        for (let y = Math.max(-63, stoneTop + 1); y < maxY; y++) {
          _setGenBlock(x, y, z, maxY >= 20 ? 'stone' : 'dirt');
        }
        const topBlk = maxY >= 28 ? 'snow' : maxY >= 19 ? 'stone' : 'grass';
        _setGenBlock(x, maxY, z, topBlk);
      } else if (biome === 'taiga') {
        for (let y = Math.max(-63, stoneTop + 1); y < maxY; y++) {
          _setGenBlock(x, y, z, 'dirt');
        }
        _setGenBlock(x, maxY, z, maxY >= 12 ? 'snow_grass' : 'grass');
        if (maxY >= SEA_LEVEL + 1 && hash2D(x, z, 331) < 0.017) {
          _generateTree(x, maxY, z, 'spruce');
        }
      } else {
        // Plains, Forest & Birch Forest
        for (let y = Math.max(-63, stoneTop + 1); y < maxY; y++) {
          _setGenBlock(x, y, z, 'dirt');
        }
        _setGenBlock(x, maxY, z, 'grass');

        const treeChance = biome === 'forest' ? 0.022
                         : biome === 'birch_forest' ? 0.020
                         : 0.0045;
        const tRoll = hash2D(x, z, 349);
        if (maxY >= SEA_LEVEL + 2 && tRoll < treeChance) {
          const variant = biome === 'birch_forest'
            ? (hash2D(x, z, 353) < 0.85 ? 'birch' : 'oak')
            : (hash2D(x, z, 353) < 0.25 ? 'birch' : 'oak');
          _generateTree(x, maxY, z, variant);
        } else if (maxY >= SEA_LEVEL + 1 && !hasBlock(x, maxY + 1, z)) {
          const fRoll = hash2D(x, z, 367);
          if (fRoll < 0.095) {
            _setGenBlock(x, maxY + 1, z, 'tall_grass');
          } else if (fRoll < 0.107) {
            _setGenBlock(x, maxY + 1, z, 'flower_red');
          } else if (fRoll < 0.119) {
            _setGenBlock(x, maxY + 1, z, 'flower_yellow');
          }
        }
      }
    }
  }

  // Pass 2: Place authentic 3D ore veins & underground gravel/dirt pockets
  _placeOreVeins(cx, cz, xStart, zStart, CS);

  // Pass 3: Carve spaghetti + cheese caves and fill deep lava lakes (y <= -54)
  _carveCaves(xStart, xEnd, zStart, zEnd, CS, surfaceY);

  // Pass 4: Apply saved / multiplayer deltas for this chunk
  _applyChunkDeltas(cx, cz);
}

// ═══════════════════════════════════════════════════════════════
//  updateChunks — Circular Render Distance & Time-Budgeted Streaming
// ═══════════════════════════════════════════════════════════════

export function updateChunks(playerX, playerZ, playerY = 0) {
  const CS = CONFIG.CHUNK_SIZE;
  const RD = Math.max(2, Math.min(12, Math.round(SETTINGS?.renderDistance ?? CONFIG.RENDER_DISTANCE)));
  const loadMaxSq   = RD * RD + 1;
  const unloadR     = RD + 1; // 1-chunk hysteresis buffer prevents boundary thrashing
  const unloadMaxSq = unloadR * unloadR + 1;

  const cx = Math.floor(playerX / CS);
  const cz = Math.floor(playerZ / CS);
  _lastChunkX = cx;
  _lastChunkZ = cz;

  // Stage 1: circular unload outside (RD + 1)
  for (const [key, entry] of Array.from(_chunkMeshes)) {
    const [kcx, kcz] = key.split(',').map(Number);
    const dx = kcx - cx;
    const dz = kcz - cz;
    if (dx * dx + dz * dz > unloadMaxSq) {
      _unloadChunkVisuals(key, entry);
    }
  }

  // Stage 2: collect missing chunks within circular RD, sorted nearest-first
  const pending = [];
  for (let dx = -RD; dx <= RD; dx++) {
    for (let dz = -RD; dz <= RD; dz++) {
      const distSq = dx * dx + dz * dz;
      if (distSq > loadMaxSq) continue;
      const key = chunkKey(cx + dx, cz + dz);
      if (!_chunkMeshes.has(key)) {
        pending.push({ cx: cx + dx, cz: cz + dz, distSq, key });
      }
    }
  }
  if (pending.length === 0) return;

  pending.sort((a, b) => a.distSq - b.distSq);

  // Stage 3: time-budgeted streaming (<= 8ms, max 2 chunks/frame)
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const maxPerFrame = Math.min(2, pending.length);

  for (let i = 0; i < maxPerFrame; i++) {
    const item = pending[i];
    if (!_generatedChunks.has(item.key)) {
      _generateChunk(item.cx, item.cz);
      _generatedChunks.add(item.key);
      _chunkMinYGenerated.set(item.key, -63);
    }
    buildChunkMesh(item.cx, item.cz);

    const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    if (elapsed >= 8.0) break;
  }
}

// ═══════════════════════════════════════════════════════════════
//  SERIALIZATION / DESERIALIZATION (V1 & V2)
// ═══════════════════════════════════════════════════════════════

export function serializeWorld() {
  const result = [];
  for (const [key, data] of blockMap) {
    const n      = data.normal;
    const suffix = n ? `:${n.x},${n.y},${n.z}` : '';
    result.push(`${key}:${data.type}${suffix}`);
  }
  return result;
}

export function deserializeWorld(blocksArray) {
  for (const [key, entry] of Array.from(_chunkMeshes)) {
    _unloadChunkVisuals(key, entry);
  }
  for (const data of Array.from(blockMap.values())) {
    removeBlock(data.x, data.y, data.z, { rebuild: false, recordDelta: false });
  }

  _generatedChunks.clear();
  _chunkMinYGenerated.clear();
  _worldDeltas.clear();
  _lightSources.clear();
  _activeFluids.clear();
  _leafDecayQueue.length = 0;
  _leafDecaySet.clear();
  _lastChunkX = null;
  _lastChunkZ = null;

  if (!Array.isArray(blocksArray) || blocksArray.length === 0) return;

  for (const entry of blocksArray) {
    if (typeof entry !== 'string') continue;
    const parts = entry.split(':');
    if (parts.length < 2) continue;

    const coords = parts[0].split(',');
    const type   = parts[1];
    const x = Number(coords[0]);
    const y = Number(coords[1]);
    const z = Number(coords[2]);
    if (isNaN(x) || isNaN(y) || isNaN(z) || !type) continue;

    let normal = null;
    if (parts[2]) {
      const nc = parts[2].split(',');
      if (nc.length === 3) {
        const nx = Number(nc[0]), ny = Number(nc[1]), nz = Number(nc[2]);
        if (!isNaN(nx) && !isNaN(ny) && !isNaN(nz)) {
          normal = new THREE.Vector3(nx, ny, nz);
        }
      }
    }

    addBlock(x, y, z, type, normal, { rebuild: false, recordDelta: false });
  }

  const CS = CONFIG.CHUNK_SIZE;
  for (const data of blockMap.values()) {
    const key = chunkKey(Math.floor(data.x / CS), Math.floor(data.z / CS));
    _generatedChunks.add(key);
    _chunkMinYGenerated.set(key, -63);
  }

  for (const key of _generatedChunks) {
    const [ccx, ccz] = key.split(',').map(Number);
    buildChunkMesh(ccx, ccz);
  }
}

export function serializeWorldV2() {
  return {
    version: 2,
    seed   : _noiseSeed,
    deltas : Array.from(_worldDeltas.values()),
  };
}

export function applyWorldDeltas(deltas) {
  if (!Array.isArray(deltas) || deltas.length === 0) return;

  const CS = CONFIG.CHUNK_SIZE;
  const dirtyChunks = new Set();

  for (const d of deltas) {
    if (!d || typeof d !== 'object') continue;
    const x = Number(d.x), y = Number(d.y), z = Number(d.z);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;

    const type = d.type === null ? null : resolveBlockId(d.type);
    if (d.type !== null && !type) continue;

    const normal = d.normal ? { x: Number(d.normal.x), y: Number(d.normal.y), z: Number(d.normal.z) } : null;
    const key = blockKey(x, y, z);
    _worldDeltas.set(key, { x, y, z, type, normal });

    const cx = Math.floor(x / CS);
    const cz = Math.floor(z / CS);
    const cKey = chunkKey(cx, cz);

    if (_generatedChunks.has(cKey)) {
      if (type === null) {
        removeBlock(x, y, z, { rebuild: false, recordDelta: false });
      } else {
        if (blockMap.has(key)) {
          removeBlock(x, y, z, { rebuild: false, recordDelta: false });
        }
        const nVec = normal ? new THREE.Vector3(normal.x, normal.y, normal.z) : null;
        addBlock(x, y, z, type, nVec, { rebuild: false, recordDelta: false });
      }
      dirtyChunks.add(cKey);
      const lx = ((x % CS) + CS) % CS;
      const lz = ((z % CS) + CS) % CS;
      if (lx === 0)      dirtyChunks.add(chunkKey(cx - 1, cz));
      if (lx === CS - 1) dirtyChunks.add(chunkKey(cx + 1, cz));
      if (lz === 0)      dirtyChunks.add(chunkKey(cx, cz - 1));
      if (lz === CS - 1) dirtyChunks.add(chunkKey(cx, cz + 1));
    }
  }

  for (const cKey of dirtyChunks) {
    if (_chunkMeshes.has(cKey)) {
      const [ccx, ccz] = cKey.split(',').map(Number);
      buildChunkMesh(ccx, ccz);
    }
  }
}

export function deserializeWorldV2(data) {
  if (Array.isArray(data)) {
    deserializeWorld(data);
    return;
  }

  // Clear existing world
  deserializeWorld([]);

  if (!data || typeof data !== 'object') return;
  if (typeof data.seed === 'number' && Number.isFinite(data.seed)) {
    setNoiseSeed(data.seed);
  }
  if (Array.isArray(data.deltas)) {
    applyWorldDeltas(data.deltas);
  }
}

// ═══════════════════════════════════════════════════════════════
//  updateFluids — Active-Set Fluid Simulation (Water & Lava)
// ═══════════════════════════════════════════════════════════════

const HORIZ_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

export function updateFluids() {
  if (_activeFluids.size === 0) return;

  _fluidTick++;
  const CS = CONFIG.CHUNK_SIZE;
  const dirtyChunks = new Set();
  const pendingRemovals = [];
  const nextActive = new Set();

  // Snapshot active set to iterate safely
  const currentKeys = Array.from(_activeFluids);
  _activeFluids.clear();

  function markDirty(x, z) {
    const ccx = Math.floor(x / CS);
    const ccz = Math.floor(z / CS);
    dirtyChunks.add(chunkKey(ccx, ccz));
    const lx = ((x % CS) + CS) % CS;
    const lz = ((z % CS) + CS) % CS;
    if (lx === 0)      dirtyChunks.add(chunkKey(ccx - 1, ccz));
    if (lx === CS - 1) dirtyChunks.add(chunkKey(ccx + 1, ccz));
    if (lz === 0)      dirtyChunks.add(chunkKey(ccx, ccz - 1));
    if (lz === CS - 1) dirtyChunks.add(chunkKey(ccx, ccz + 1));
  }

  for (let i = 0; i < currentKeys.length; i++) {
    const key = currentKeys[i];
    const data = blockMap.get(key);
    if (!data || !isLiquidBlock(data.type)) continue;

    const fluidType = data.type;
    const isLava    = (fluidType === 'lava');
    const maxLevel  = 8;
    const step      = isLava ? 2 : 1;

    // Lava flows 3x slower than water
    if (isLava && (_fluidTick % 3 !== 0)) {
      nextActive.add(key);
      continue;
    }

    const { x, y, z, waterLevel } = data;

    // 1. Retraction for non-source fluid blocks without upstream support
    if (!data.isSource) {
      const above = blockMap.get(blockKey(x, y + 1, z));
      let supported = Boolean(above && above.type === fluidType);

      if (!supported && waterLevel < maxLevel) {
        for (let d = 0; d < 4; d++) {
          const n = blockMap.get(blockKey(x + HORIZ_DIRS[d][0], y, z + HORIZ_DIRS[d][1]));
          if (n && n.type === fluidType && n.waterLevel > waterLevel) {
            supported = true;
            break;
          }
        }
      }

      if (!supported) {
        pendingRemovals.push({ x, y, z, fluidType });
        continue;
      }
    }

    // 2. Downward flow (clamped strictly above bedrock y = -64)
    if (y - 1 > -64) {
      const belowKey = blockKey(x, y - 1, z);
      const below = blockMap.get(belowKey);

      if (!below || (!below.isSolid && below.type !== fluidType)) {
        if (below && below.type !== fluidType) {
          removeBlock(x, y - 1, z, { rebuild: false, recordDelta: false });
        }
        addBlock(x, y - 1, z, fluidType, null, {
          rebuild: false,
          recordDelta: false,
          waterLevel: maxLevel,
          isSource: false,
        });
        nextActive.add(belowKey);
        markDirty(x, z);
        continue;
      }

      // 3. Horizontal flow when resting on a solid block
      if (below.isSolid && waterLevel > step) {
        for (let d = 0; d < 4; d++) {
          const nx = x + HORIZ_DIRS[d][0];
          const nz = z + HORIZ_DIRS[d][1];
          const nKey = blockKey(nx, y, nz);
          const neighb = blockMap.get(nKey);

          if (!neighb || (!neighb.isSolid && neighb.type !== fluidType)) {
            if (neighb && neighb.type !== fluidType) {
              removeBlock(nx, y, nz, { rebuild: false, recordDelta: false });
            }
            addBlock(nx, y, nz, fluidType, null, {
              rebuild: false,
              recordDelta: false,
              waterLevel: waterLevel - step,
              isSource: false,
            });
            nextActive.add(nKey);
            markDirty(nx, nz);
          }
        }
      }
    }
  }

  // Apply unsupported fluid retractions and wake their neighbors
  for (let i = 0; i < pendingRemovals.length; i++) {
    const { x, y, z } = pendingRemovals[i];
    removeBlock(x, y, z, { rebuild: false, recordDelta: false });
    markDirty(x, z);
    _wakeAdjacentFluids(x, y, z);
  }

  for (const k of nextActive) _activeFluids.add(k);

  for (const cKey of dirtyChunks) {
    if (_chunkMeshes.has(cKey)) {
      const [ccx, ccz] = cKey.split(',').map(Number);
      buildChunkMesh(ccx, ccz);
    }
  }
}

// ═══════════════════════════════════════════════════════════════
//  checkLeafDecay — O(1) Queued Leaf Decay (No blockMap Scan!)
// ═══════════════════════════════════════════════════════════════

export function checkLeafDecay() {
  if (_leafDecayQueue.length === 0) return;

  const MAX_PER_TICK = 4;
  let processed = 0;

  while (processed < MAX_PER_TICK && _leafDecayQueue.length > 0) {
    const key = _leafDecayQueue.shift();
    _leafDecaySet.delete(key);

    const data = blockMap.get(key);
    if (!data || !isLeafBlock(data.type)) continue;

    processed++;
    const { x, y, z } = data;
    let hasLogNearby = false;

    outer:
    for (let dx = -4; dx <= 4; dx++) {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dz = -4; dz <= 4; dz++) {
          const n = blockMap.get(blockKey(x + dx, y + dy, z + dz));
          if (n && isLogBlock(n.type)) {
            hasLogNearby = true;
            break outer;
          }
        }
      }
    }

    if (!hasLogNearby) {
      removeBlock(x, y, z, { rebuild: true, recordDelta: false });
    }
  }
}