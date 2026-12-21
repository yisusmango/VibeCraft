// ═══════════════════════════════════════════════════════════════
//  src/mobs.js  —  VibeCraft · Sistema de Mobs Voxel Articulados
//
//  Mobs disponibles:
//    • pig    (pasivo, día sobre césped)
//    • sheep  (pasivo, día sobre césped)
//    • cow    (pasivo, día sobre césped)
//    • zombie (hostil, noche o cuevas, persigue al jugador, arde al sol)
//
//  Exports:
//    initMobs(scene)
//    updateMobs(dt, playerPos, dayT, onPlayerHit)
//    getMobMeshes()
//    hitMob(mobId, knockbackDir, damage)
//    clearMobs()
//    getMobCount()
// ═══════════════════════════════════════════════════════════════

import * as THREE from 'three';
import { hasBlock, getBlockType } from './world.js';
import { spawnParticles } from './particles.js';
import * as Audio from './audio.js';

// ── Constantes ──────────────────────────────────────────────────
const MAX_MOBS        = 14;
const DESPAWN_DIST    = 64;
const SPAWN_MIN_DIST  = 16;
const SPAWN_MAX_DIST  = 40;
const SPAWN_INTERVAL  = 2.5;
const MOB_GRAVITY     = -20.0;
const MOB_JUMP_FORCE  = 6.8;

const NON_SOLID_TYPES = new Set([
  'water', 'lava', 'torch', 'tall_grass', 'flower_red', 'flower_yellow',
]);

const MOB_DEFS = {
  pig: {
    hostile  : false,
    maxHealth: 10,
    speed    : 1.9,
    fleeSpeed: 3.8,
    halfW    : 0.4,
    height   : 0.9,
    drop     : 'dirt',
    bloodCol : 0xf2a0a0,
  },
  sheep: {
    hostile  : false,
    maxHealth: 8,
    speed    : 1.9,
    fleeSpeed: 3.7,
    halfW    : 0.42,
    height   : 1.25,
    drop     : 'wool',
    bloodCol : 0xeeeeee,
  },
  cow: {
    hostile  : false,
    maxHealth: 10,
    speed    : 1.8,
    fleeSpeed: 3.6,
    halfW    : 0.45,
    height   : 1.35,
    drop     : 'dirt',
    bloodCol : 0x5b3b24,
  },
  zombie: {
    hostile  : true,
    maxHealth: 20,
    speed    : 2.6,
    fleeSpeed: 2.6,
    halfW    : 0.3,
    height   : 1.85,
    damage   : 3,
    drop     : 'cobblestone',
    bloodCol : 0x4b7a3d,
  },
};

const PASSIVE_TYPES = ['pig', 'sheep', 'cow'];

// ── Estado interno ──────────────────────────────────────────────
let _scene      = null;
let _nextMobId  = 1;
let _spawnTimer = 0;
const _mobs     = [];

// ── Caché de geometrías compartidas (no disponer al morir) ──────
const _geoCache = new Map();
function _boxGeo(w, h, d) {
  const key = `${w}_${h}_${d}`;
  let g = _geoCache.get(key);
  if (!g) {
    g = new THREE.BoxGeometry(w, h, d);
    _geoCache.set(key, g);
  }
  return g;
}

const _deathMatCache = new Map();
function _getDeathMaterial(hex) {
  let m = _deathMatCache.get(hex);
  if (!m) {
    m = new THREE.MeshLambertMaterial({ color: hex });
    _deathMatCache.set(hex, m);
  }
  return m;
}

// ═══════════════════════════════════════════════════════════════
//  🧱  CONSTRUCCIÓN DE MODELOS VOXEL ARTICULADOS
// ═══════════════════════════════════════════════════════════════

function _makePart(w, h, d, mat, mobId, px = 0, py = 0, pz = 0) {
  const mesh = new THREE.Mesh(_boxGeo(w, h, d), mat);
  mesh.position.set(px, py, pz);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.mobId = mobId;
  mesh.userData.isMob = true;
  return mesh;
}

function _createMobModel(type, mobId) {
  const root = new THREE.Group();
  const mats = [];
  const hitMeshes = [];
  const limbs = { legs: [], arms: [] };

  const makeMat = (color) => {
    const m = new THREE.MeshLambertMaterial({ color });
    mats.push(m);
    return m;
  };

  const addPart = (parent, w, h, d, mat, px = 0, py = 0, pz = 0) => {
    const mesh = _makePart(w, h, d, mat, mobId, px, py, pz);
    parent.add(mesh);
    hitMeshes.push(mesh);
    return mesh;
  };

  const addPivotLimb = (parent, w, h, d, mat, pivotX, pivotY, pivotZ, list) => {
    const pivot = new THREE.Group();
    pivot.position.set(pivotX, pivotY, pivotZ);
    addPart(pivot, w, h, d, mat, 0, -h / 2, 0);
    parent.add(pivot);
    list.push(pivot);
    return pivot;
  };

  if (type === 'pig') {
    const pink     = makeMat(0xf09da0);
    const snoutMat = makeMat(0xe57f84);
    const eyeMat   = makeMat(0x1e1e1e);

    // Cuerpo
    addPart(root, 0.56, 0.44, 0.90, pink, 0, 0.52, 0);
    // Cabeza
    const head = new THREE.Group();
    head.position.set(0, 0.64, 0.52);
    addPart(head, 0.44, 0.42, 0.44, pink, 0, 0, 0);
    addPart(head, 0.22, 0.16, 0.08, snoutMat, 0, -0.06, 0.24);
    addPart(head, 0.06, 0.06, 0.04, eyeMat, -0.12, 0.05, 0.22);
    addPart(head, 0.06, 0.06, 0.04, eyeMat,  0.12, 0.05, 0.22);
    root.add(head);

    // 4 patas cortas
    addPivotLimb(root, 0.18, 0.32, 0.18, pink, -0.17, 0.32,  0.30, limbs.legs);
    addPivotLimb(root, 0.18, 0.32, 0.18, pink,  0.17, 0.32,  0.30, limbs.legs);
    addPivotLimb(root, 0.18, 0.32, 0.18, pink, -0.17, 0.32, -0.30, limbs.legs);
    addPivotLimb(root, 0.18, 0.32, 0.18, pink,  0.17, 0.32, -0.30, limbs.legs);
  } else if (type === 'sheep') {
    const wool   = makeMat(0xf4f4f0);
    const face   = makeMat(0xe5c8a8);
    const hoof   = makeMat(0x7a6a58);
    const eyeMat = makeMat(0x1e1e1e);

    // Cuerpo lanudo
    addPart(root, 0.66, 0.58, 0.96, wool, 0, 0.78, 0);
    // Cabeza
    const head = new THREE.Group();
    head.position.set(0, 0.96, 0.56);
    addPart(head, 0.40, 0.38, 0.46, face, 0, 0, 0);
    addPart(head, 0.44, 0.16, 0.38, wool, 0, 0.18, -0.02);
    addPart(head, 0.06, 0.06, 0.04, eyeMat, -0.12, 0.04, 0.23);
    addPart(head, 0.06, 0.06, 0.04, eyeMat,  0.12, 0.04, 0.23);
    root.add(head);

    // 4 patas
    addPivotLimb(root, 0.18, 0.52, 0.18, hoof, -0.18, 0.52,  0.30, limbs.legs);
    addPivotLimb(root, 0.18, 0.52, 0.18, hoof,  0.18, 0.52,  0.30, limbs.legs);
    addPivotLimb(root, 0.18, 0.52, 0.18, hoof, -0.18, 0.52, -0.30, limbs.legs);
    addPivotLimb(root, 0.18, 0.52, 0.18, hoof,  0.18, 0.52, -0.30, limbs.legs);
  } else if (type === 'cow') {
    const brown  = makeMat(0x4b3222);
    const patch  = makeMat(0xe8e4dc);
    const horn   = makeMat(0xc8c2b4);
    const eyeMat = makeMat(0x111111);

    // Cuerpo + manchas blancas
    addPart(root, 0.68, 0.62, 1.06, brown, 0, 0.84, 0);
    addPart(root, 0.70, 0.28, 0.38, patch, 0, 0.92, -0.15);
    addPart(root, 0.70, 0.24, 0.26, patch, 0, 0.72,  0.26);

    // Cabeza con cuernos
    const head = new THREE.Group();
    head.position.set(0, 1.05, 0.62);
    addPart(head, 0.44, 0.44, 0.40, brown, 0, 0, 0);
    addPart(head, 0.28, 0.16, 0.10, patch, 0, -0.12, 0.20);
    addPart(head, 0.07, 0.18, 0.07, horn, -0.22, 0.24, -0.04);
    addPart(head, 0.07, 0.18, 0.07, horn,  0.22, 0.24, -0.04);
    addPart(head, 0.06, 0.06, 0.04, eyeMat, -0.14, 0.06, 0.20);
    addPart(head, 0.06, 0.06, 0.04, eyeMat,  0.14, 0.06, 0.20);
    root.add(head);

    // 4 patas
    addPivotLimb(root, 0.18, 0.56, 0.18, brown, -0.20, 0.56,  0.34, limbs.legs);
    addPivotLimb(root, 0.18, 0.56, 0.18, brown,  0.20, 0.56,  0.34, limbs.legs);
    addPivotLimb(root, 0.18, 0.56, 0.18, brown, -0.20, 0.56, -0.34, limbs.legs);
    addPivotLimb(root, 0.18, 0.56, 0.18, brown,  0.20, 0.56, -0.34, limbs.legs);
  } else {
    // Zombie humanoide
    const skin  = makeMat(0x568245);
    const shirt = makeMat(0x1f8a8a);
    const pants = makeMat(0x2f3b8c);
    const eye   = makeMat(0x141414);

    // Cabeza
    const head = new THREE.Group();
    head.position.set(0, 1.62, 0);
    addPart(head, 0.46, 0.46, 0.46, skin, 0, 0, 0);
    addPart(head, 0.10, 0.07, 0.04, eye, -0.11, 0.03, 0.23);
    addPart(head, 0.10, 0.07, 0.04, eye,  0.11, 0.03, 0.23);
    root.add(head);

    // Torso
    addPart(root, 0.48, 0.68, 0.26, shirt, 0, 1.05, 0);

    // Brazos extendidos hacia adelante (postura clásica de zombie)
    const armL = addPivotLimb(root, 0.20, 0.66, 0.20, skin, -0.35, 1.34, 0, limbs.arms);
    const armR = addPivotLimb(root, 0.20, 0.66, 0.20, skin,  0.35, 1.34, 0, limbs.arms);
    armL.rotation.x = -Math.PI / 2 + 0.12;
    armR.rotation.x = -Math.PI / 2 + 0.12;

    // Piernas
    addPivotLimb(root, 0.21, 0.70, 0.22, pants, -0.12, 0.70, 0, limbs.legs);
    addPivotLimb(root, 0.21, 0.70, 0.22, pants,  0.12, 0.70, 0, limbs.legs);
  }

  // Caja de llama oculta (visible cuando un zombie arde a la luz del día)
  const flameMat = new THREE.MeshBasicMaterial({
    color      : 0xff6600,
    transparent: true,
    opacity    : 0.7,
    wireframe  : false,
  });
  mats.push(flameMat);
  const flameMesh = new THREE.Mesh(
    _boxGeo(0.75, 1.1, 0.75),
    flameMat
  );
  flameMesh.position.set(0, 0.85, 0);
  flameMesh.visible = false;
  root.add(flameMesh);

  return { root, mats, hitMeshes, limbs, flameMesh };
}

// ═══════════════════════════════════════════════════════════════
//  💥  COLISIONES Y TERRENO PARA MOBS
// ═══════════════════════════════════════════════════════════════

function _isSolidAt(bx, by, bz) {
  if (!hasBlock(bx, by, bz)) return false;
  return !NON_SOLID_TYPES.has(getBlockType(bx, by, bz));
}

function _checkMobCollision(pos, halfW, height) {
  const minX = pos.x - halfW, maxX = pos.x + halfW;
  const minY = pos.y,         maxY = pos.y + height;
  const minZ = pos.z - halfW, maxZ = pos.z + halfW;

  const x0 = Math.floor(minX), x1 = Math.ceil(maxX);
  const y0 = Math.floor(minY), y1 = Math.ceil(maxY);
  const z0 = Math.floor(minZ), z1 = Math.ceil(maxZ);

  for (let bx = x0; bx <= x1; bx++) {
    for (let by = y0; by <= y1; by++) {
      for (let bz = z0; bz <= z1; bz++) {
        if (!_isSolidAt(bx, by, bz)) continue;
        if (
          maxX > bx - 0.5 && minX < bx + 0.5 &&
          maxY > by - 0.5 && minY < by + 0.5 &&
          maxZ > bz - 0.5 && minZ < bz + 0.5
        ) return true;
      }
    }
  }
  return false;
}

function _hasRoofAbove(x, y, z) {
  const bx = Math.round(x);
  const bz = Math.round(z);
  const startY = Math.round(y) + 2;
  for (let by = startY; by <= startY + 24; by++) {
    if (_isSolidAt(bx, by, bz)) return true;
  }
  return false;
}

function _findSpawnSpot(playerPos, isNight) {
  const angle = Math.random() * Math.PI * 2;
  const dist  = SPAWN_MIN_DIST + Math.random() * (SPAWN_MAX_DIST - SPAWN_MIN_DIST);
  const sx    = Math.round(playerPos.x + Math.cos(angle) * dist);
  const sz    = Math.round(playerPos.z + Math.sin(angle) * dist);

  const topY = Math.min(Math.round(playerPos.y) + 22, 64);
  const botY = Math.max(Math.round(playerPos.y) - 22, -20);

  for (let by = topY; by >= botY; by--) {
    if (!_isSolidAt(sx, by, sz)) continue;
    // Verificar que hay 2 bloques libres arriba (y sin agua/lava)
    const above1 = getBlockType(sx, by + 1, sz);
    const above2 = getBlockType(sx, by + 2, sz);
    if (above1 !== null || above2 !== null) continue;

    const floorType = getBlockType(sx, by, sz);
    if (floorType === 'leaves' || floorType === 'water' || floorType === 'lava') continue;

    if (isNight) {
      return { x: sx, y: by + 0.5, z: sz, type: 'zombie' };
    }

    // De día: pasivos sobre césped, o zombie si está en cueva techada
    if (_hasRoofAbove(sx, by + 1, sz)) {
      return { x: sx, y: by + 0.5, z: sz, type: 'zombie' };
    }
    if (floorType === 'grass') {
      const pType = PASSIVE_TYPES[Math.floor(Math.random() * PASSIVE_TYPES.length)];
      return { x: sx, y: by + 0.5, z: sz, type: pType };
    }
    return null;
  }
  return null;
}

// ═══════════════════════════════════════════════════════════════
//  🧬  CREACIÓN Y ELIMINACIÓN DE MOBS
// ═══════════════════════════════════════════════════════════════

function _spawnMob(type, x, y, z) {
  if (!_scene) return null;
  const def = MOB_DEFS[type];
  if (!def) return null;

  const id = _nextMobId++;
  const { root, mats, hitMeshes, limbs, flameMesh } = _createMobModel(type, id);
  root.position.set(x, y, z);
  _scene.add(root);

  const mob = {
    id,
    type,
    def,
    root,
    mats,
    hitMeshes,
    limbs,
    flameMesh,
    position    : new THREE.Vector3(x, y, z),
    velocity    : new THREE.Vector3(0, 0, 0),
    yaw         : Math.random() * Math.PI * 2,
    health      : def.maxHealth,
    isOnGround  : false,
    walkPhase   : 0,
    aiTimer     : 1 + Math.random() * 3,
    moveDirX    : 0,
    moveDirZ    : 0,
    isMoving    : false,
    fleeTimer   : 0,
    hurtTimer   : 0,
    attackTimer : 0,
    burnTimer   : 0,
    isBurning   : false,
  };

  _mobs.push(mob);
  return mob;
}

function _disposeMob(mob) {
  if (_scene) {
    _scene.remove(mob.root);
  } else {
    mob.root.removeFromParent();
  }
  for (const m of mob.mats) {
    m.dispose();
  }
}

// ═══════════════════════════════════════════════════════════════
//  🚀  API PÚBLICA
// ═══════════════════════════════════════════════════════════════

export function initMobs(scene) {
  clearMobs();
  _scene = scene;
  _spawnTimer = 0;
}

export function clearMobs() {
  for (let i = _mobs.length - 1; i >= 0; i--) {
    _disposeMob(_mobs[i]);
  }
  _mobs.length = 0;
}

export function getMobCount() {
  return _mobs.length;
}

export function getMobMeshes() {
  const list = [];
  for (let i = 0; i < _mobs.length; i++) {
    const meshes = _mobs[i].hitMeshes;
    for (let j = 0; j < meshes.length; j++) {
      list.push(meshes[j]);
    }
  }
  return list;
}

/**
 * Aplica daño y retroceso a un mob por ID.
 *
 * @param {number}        mobId
 * @param {THREE.Vector3} [knockbackDir]
 * @param {number}        [damage=2]
 * @returns {{ killed: boolean, type?: string, drop?: string, health?: number } | null}
 */
export function hitMob(mobId, knockbackDir, damage = 2) {
  const idx = _mobs.findIndex(m => m.id === mobId);
  if (idx === -1) return null;

  const mob = _mobs[idx];
  mob.health -= damage;
  mob.hurtTimer = 0.25;

  // Destello rojo en materiales del mob
  for (const m of mob.mats) {
    if (m.emissive) m.emissive.setHex(0x991111);
  }

  // Retroceso físico
  if (knockbackDir) {
    mob.velocity.x = knockbackDir.x * 5.5;
    mob.velocity.z = knockbackDir.z * 5.5;
  }
  mob.velocity.y = 4.2;
  mob.isOnGround = false;

  // Los mobs pasivos huyen al ser golpeados
  if (!mob.def.hostile) {
    mob.fleeTimer = 4.0;
    const angle = knockbackDir
      ? Math.atan2(knockbackDir.x, knockbackDir.z)
      : Math.random() * Math.PI * 2;
    mob.moveDirX = Math.sin(angle);
    mob.moveDirZ = Math.cos(angle);
    mob.isMoving = true;
  }

  if (typeof Audio.playHurtSound === 'function') {
    Audio.playHurtSound();
  } else {
    Audio.playPopSound?.();
  }

  if (mob.health <= 0) {
    const { x, y, z } = mob.position;
    if (_scene) {
      spawnParticles(_scene, x, y + mob.def.height * 0.5, z, _getDeathMaterial(mob.def.bloodCol), 14);
    }
    const result = { killed: true, type: mob.type, drop: mob.def.drop };
    _disposeMob(mob);
    _mobs.splice(idx, 1);
    return result;
  }

  return { killed: false, type: mob.type, health: mob.health };
}

// Vector temporal para colisión AABB de mobs
const _mobTest = new THREE.Vector3();

/**
 * Actualiza IA, física, animaciones, spawn y despawn de todos los mobs.
 *
 * @param {number}        dt
 * @param {THREE.Vector3} playerPos
 * @param {number}        dayT         — Tiempo normalizado [0, 1) de environment.js
 * @param {Function}      [onPlayerHit] — Callback (damage, source) cuando un zombie golpea al jugador
 */
export function updateMobs(dt, playerPos, dayT = 0.25, onPlayerHit = null) {
  if (!_scene || !playerPos) return;
  const clampedDt = Math.min(dt, 0.05);

  // Convención de environment.js:
  //   0.075..0.575 = día, 0.650..0.925 = noche
  const isNight    = (dayT >= 0.63 || dayT < 0.04);
  const isSunlight = (dayT >= 0.075 && dayT < 0.58);

  // ── 1. Spawn periódico alrededor del jugador ────────────────
  _spawnTimer += clampedDt;
  if (_spawnTimer >= SPAWN_INTERVAL) {
    _spawnTimer = 0;
    if (_mobs.length < MAX_MOBS) {
      const spot = _findSpawnSpot(playerPos, isNight);
      if (spot) {
        _spawnMob(spot.type, spot.x, spot.y, spot.z);
      }
    }
  }

  // ── 2. Actualizar cada mob ──────────────────────────────────
  for (let i = _mobs.length - 1; i >= 0; i--) {
    const mob = _mobs[i];

    // Despawn si está demasiado lejos o cayó al vacío
    const dxP = playerPos.x - mob.position.x;
    const dzP = playerPos.z - mob.position.z;
    const distXZ = Math.hypot(dxP, dzP);
    if (distXZ > DESPAWN_DIST || mob.position.y < -60) {
      _disposeMob(mob);
      _mobs.splice(i, 1);
      continue;
    }

    // Temporizador de destello rojo por daño
    if (mob.hurtTimer > 0) {
      mob.hurtTimer -= clampedDt;
      if (mob.hurtTimer <= 0) {
        for (const m of mob.mats) {
          if (m.emissive) m.emissive.setHex(0x000000);
        }
      }
    }

    // ── Combustión diurna de zombies ──────────────────────────
    if (mob.type === 'zombie') {
      const inWater = getBlockType(
        Math.round(mob.position.x),
        Math.round(mob.position.y + 0.4),
        Math.round(mob.position.z)
      ) === 'water';

      if (isSunlight && !inWater && !_hasRoofAbove(mob.position.x, mob.position.y, mob.position.z)) {
        mob.isBurning = true;
        mob.flameMesh.visible = true;
        mob.flameMesh.rotation.y += clampedDt * 5;
        mob.burnTimer += clampedDt;
        if (mob.burnTimer >= 1.0) {
          mob.burnTimer = 0;
          const res = hitMob(mob.id, null, 2);
          if (res && res.killed) continue; // ya eliminado de _mobs
        }
      } else {
        mob.isBurning = false;
        mob.flameMesh.visible = false;
        mob.burnTimer = 0;
      }
    }

    // ── IA de movimiento ──────────────────────────────────────
    if (mob.attackTimer > 0) mob.attackTimer -= clampedDt;

    let desiredSpeed = mob.def.speed;

    if (mob.def.hostile && distXZ < 18 && Math.abs(playerPos.y - mob.position.y) < 10) {
      // Zombie persigue al jugador
      const invD = distXZ > 0.001 ? 1 / distXZ : 0;
      mob.moveDirX = dxP * invD;
      mob.moveDirZ = dzP * invD;
      mob.isMoving = distXZ > 1.25;

      // Ataque cuerpo a cuerpo
      if (distXZ < 1.65 && Math.abs(playerPos.y - mob.position.y) < 1.6 && mob.attackTimer <= 0) {
        mob.attackTimer = 1.1;
        onPlayerHit?.(mob.def.damage || 3, mob.type);
      }
    } else if (mob.fleeTimer > 0) {
      mob.fleeTimer -= clampedDt;
      desiredSpeed = mob.def.fleeSpeed;
      mob.isMoving = true;
    } else {
      // Patrulla aleatoria
      mob.aiTimer -= clampedDt;
      if (mob.aiTimer <= 0) {
        if (mob.isMoving) {
          mob.isMoving = false;
          mob.aiTimer  = 1.8 + Math.random() * 3.2;
        } else {
          mob.isMoving = true;
          mob.aiTimer  = 2.0 + Math.random() * 3.0;
          const angle  = Math.random() * Math.PI * 2;
          mob.moveDirX = Math.sin(angle);
          mob.moveDirZ = Math.cos(angle);
        }
      }
    }

    // ── Física + colisión AABB ────────────────────────────────
    const inWater = getBlockType(
      Math.round(mob.position.x),
      Math.round(mob.position.y + 0.3),
      Math.round(mob.position.z)
    ) === 'water';

    if (inWater) {
      mob.velocity.y = Math.min(mob.velocity.y + 12 * clampedDt, 2.5);
      desiredSpeed *= 0.6;
    } else {
      mob.velocity.y += MOB_GRAVITY * clampedDt;
    }

    // Mezclar velocidad horizontal (preserva retroceso si acaba de ser golpeado)
    if (mob.hurtTimer <= 0.05) {
      const targetVx = mob.isMoving ? mob.moveDirX * desiredSpeed : 0;
      const targetVz = mob.isMoving ? mob.moveDirZ * desiredSpeed : 0;
      mob.velocity.x += (targetVx - mob.velocity.x) * Math.min(1, 10 * clampedDt);
      mob.velocity.z += (targetVz - mob.velocity.z) * Math.min(1, 10 * clampedDt);
    }

    const { halfW, height } = mob.def;
    let blockedHoriz = false;

    // Eje X
    _mobTest.copy(mob.position);
    _mobTest.x += mob.velocity.x * clampedDt;
    if (!_checkMobCollision(_mobTest, halfW, height)) {
      mob.position.x = _mobTest.x;
    } else {
      mob.velocity.x = 0;
      blockedHoriz = true;
    }

    // Eje Z
    _mobTest.copy(mob.position);
    _mobTest.z += mob.velocity.z * clampedDt;
    if (!_checkMobCollision(_mobTest, halfW, height)) {
      mob.position.z = _mobTest.z;
    } else {
      mob.velocity.z = 0;
      blockedHoriz = true;
    }

    // Auto-salto de 1 bloque si chocó con un escalón mientras se mueve
    if (blockedHoriz && mob.isOnGround && mob.isMoving) {
      mob.velocity.y = MOB_JUMP_FORCE;
      mob.isOnGround = false;
    }

    // Eje Y
    mob.isOnGround = false;
    _mobTest.copy(mob.position);
    _mobTest.y += mob.velocity.y * clampedDt;
    if (!_checkMobCollision(_mobTest, halfW, height)) {
      mob.position.y = _mobTest.y;
    } else {
      if (mob.velocity.y < 0) mob.isOnGround = true;
      mob.velocity.y = 0;
    }

    // ── Orientación y animación de extremidades ───────────────
    if (mob.isMoving && Math.hypot(mob.moveDirX, mob.moveDirZ) > 0.1) {
      const targetYaw = Math.atan2(mob.moveDirX, mob.moveDirZ);
      let diff = targetYaw - mob.yaw;
      while (diff >  Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      mob.yaw += diff * Math.min(1, 8 * clampedDt);
    }

    mob.root.position.copy(mob.position);
    mob.root.rotation.y = mob.yaw;

    const hSpeed = Math.hypot(mob.velocity.x, mob.velocity.z);
    if (hSpeed > 0.2) {
      mob.walkPhase += hSpeed * clampedDt * 4.5;
      const swing = Math.sin(mob.walkPhase) * 0.65;
      const legs = mob.limbs.legs;
      if (legs.length === 4) {
        legs[0].rotation.x =  swing;
        legs[1].rotation.x = -swing;
        legs[2].rotation.x = -swing;
        legs[3].rotation.x =  swing;
      } else if (legs.length === 2) {
        legs[0].rotation.x =  swing;
        legs[1].rotation.x = -swing;
      }
    } else {
      for (const leg of mob.limbs.legs) {
        leg.rotation.x += (0 - leg.rotation.x) * Math.min(1, 10 * clampedDt);
      }
    }
  }
}
