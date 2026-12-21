// ═══════════════════════════════════════════════════════════════
//  src/interaction.js  —  VibeCraft · Interacción 1:1 Minecraft
//
//  Responsabilidades:
//    • Raycaster de bloques (chunk meshes + meshes individuales) y mobs
//    • Highlight wireframe de selección
//    • Minado progresivo en Supervivencia con overlay de grietas
//      (CRACK_TEXTURES 0..9) y partículas continuas; instantáneo en Creativo
//    • Colocación de bloques con normal en espacio mundo (fix antorchas)
//      y guardia ante slot vacío
//    • Pick Block (botón central del ratón)
//    • Interacción con Crafting Table (abrir 3×3) y TNT (explosión)
//    • Combate cuerpo a cuerpo contra mobs (mobs.js)
// ═══════════════════════════════════════════════════════════════

import * as THREE from 'three';
import { CONFIG, HALF_W } from './config.js';
import * as World from './world.js';
import {
  addBlock,
  removeBlock,
  hasBlock,
  getBlockMeshes,
  getBlockType,
  MATERIALS,
} from './world.js';
import { getBlockDef, isSolidBlock, isBreakableBlock } from './blocks.js';
import { CRACK_TEXTURES } from './textures.js';
import { spawnParticles, spawnExplosionParticles } from './particles.js';
import { player, triggerPunch, setMining, damagePlayer } from './player.js';
import * as UI from './ui.js';
import { sendBlockUpdate, sendPunchAction } from './multiplayer.js';
import * as Audio from './audio.js';
import { getMobMeshes, hitMob } from './mobs.js';

// ── Referencias de módulo ───────────────────────────────────────
let _scene    = null;
let _controls = null;
let _camera   = null;

// ── Callbacks configurables por main.js / ui.js ─────────────────
const _callbacks = {
  onOpenCrafting: null,
  onBlockBroken : null,
  onBlockPlaced : null,
  onPickBlock   : null,
  onHitMob      : null,
};

export function setInteractionCallbacks(cbs = {}) {
  if ('onOpenCrafting' in cbs) _callbacks.onOpenCrafting = cbs.onOpenCrafting;
  if ('onBlockBroken'  in cbs) _callbacks.onBlockBroken  = cbs.onBlockBroken;
  if ('onBlockPlaced'  in cbs) _callbacks.onBlockPlaced  = cbs.onBlockPlaced;
  if ('onPickBlock'    in cbs) _callbacks.onPickBlock    = cbs.onPickBlock;
  if ('onHitMob'       in cbs) _callbacks.onHitMob       = cbs.onHitMob;
}

// ═══════════════════════════════════════════════════════════════
//  🎯  RAYCASTER Y HIGHLIGHT
// ═══════════════════════════════════════════════════════════════

const raycaster  = new THREE.Raycaster();
raycaster.far    = CONFIG.MAX_REACH;
const NDC_CENTER = new THREE.Vector2(0, 0);

const highlightMesh = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
  new THREE.LineBasicMaterial({ color: 0x000000, linewidth: 1 })
);
highlightMesh.visible = false;

// ── Overlay de grietas de minado (CRACK_TEXTURES 0..9) ──────────
const _crackMat = new THREE.MeshBasicMaterial({
  map                : CRACK_TEXTURES?.[0] ?? null,
  transparent        : true,
  opacity            : 0.85,
  depthWrite         : false,
  polygonOffset      : true,
  polygonOffsetFactor: -2,
  polygonOffsetUnits : -2,
});
const _crackMesh = new THREE.Mesh(
  new THREE.BoxGeometry(1.008, 1.008, 1.008),
  _crackMat
);
_crackMesh.visible = false;
_crackMesh.renderOrder = 10;

let targetBlock      = null;
let targetFaceNormal = null;
let _lastBlockDist   = Infinity;

// ── Estado de minado progresivo (Supervivencia) ─────────────────
let _isLeftDown       = false;
let _miningKey        = null;
let _miningProgress   = 0;
let _miningStage      = -1;
let _miningPartTimer  = 0;

export const getTargetBlock      = () => targetBlock;
export const getTargetFaceNormal = () => targetFaceNormal;

function _resetMiningState() {
  _miningKey       = null;
  _miningProgress  = 0;
  _miningStage     = -1;
  _miningPartTimer = 0;
  _crackMesh.visible = false;
}

function _stopAllMining() {
  _isLeftDown = false;
  setMining(false);
  _resetMiningState();
}

// ═══════════════════════════════════════════════════════════════
//  🔦  updateRaycaster — llamar cada frame
// ═══════════════════════════════════════════════════════════════

export function updateRaycaster(camera, controls) {
  _camera = camera;

  if (!controls.isLocked) {
    highlightMesh.visible = false;
    targetBlock = targetFaceNormal = null;
    _lastBlockDist = Infinity;
    _stopAllMining();
    return;
  }

  raycaster.setFromCamera(NDC_CENTER, camera);
  const hits = raycaster.intersectObjects(getBlockMeshes());

  function _hitToBlockCoords(h) {
    const nx = h.face.normal.x, ny = h.face.normal.y, nz = h.face.normal.z;
    return {
      x: Math.round(h.point.x - nx * 0.5),
      y: Math.round(h.point.y - ny * 0.5),
      z: Math.round(h.point.z - nz * 0.5),
    };
  }

  let validHit = null;
  for (const h of hits) {
    if (h.object.userData.isChunkMesh) {
      const { x, y, z } = _hitToBlockCoords(h);
      const bType = getBlockType(x, y, z);
      if (bType === 'water' || bType === 'lava') continue;
    } else if (h.instanceId !== undefined && h.object.userData.instances) {
      const inst = h.object.userData.instances[h.instanceId];
      if (inst && (inst.type === 'water' || inst.type === 'lava')) continue;
    }
    validHit = h;
    break;
  }

  if (!validHit) {
    targetBlock = targetFaceNormal = null;
    _lastBlockDist = Infinity;
    highlightMesh.visible = false;
    _resetMiningState();
    return;
  }

  const hit = validHit;
  _lastBlockDist = hit.distance;

  if (hit.object.userData.isChunkMesh) {
    const { x: bx, y: by, z: bz } = _hitToBlockCoords(hit);

    targetBlock      = { x: bx, y: by, z: bz };
    targetFaceNormal = hit.face.normal.clone();

    highlightMesh.position.set(bx, by, bz);
    highlightMesh.quaternion.set(0, 0, 0, 1);
    highlightMesh.scale.set(1.03, 1.03, 1.03);
    highlightMesh.visible = true;
  } else {
    // Mesh individual (antorcha, plantas, etc.):
    // BUG FIX: transformar hit.face.normal con hit.object.quaternion a espacio mundo
    targetBlock      = hit.object.userData.blockPos;
    targetFaceNormal = hit.face.normal.clone().applyQuaternion(hit.object.quaternion);

    highlightMesh.position.copy(hit.object.position);
    highlightMesh.quaternion.copy(hit.object.quaternion);

    if (hit.object.userData.blockType === 'torch') {
      highlightMesh.scale.set(0.22, 0.62, 0.22);
    } else {
      highlightMesh.scale.set(1.03, 1.03, 1.03);
    }

    highlightMesh.visible = true;
  }

  // Si cambió el bloque apuntado, reiniciar progreso de minado
  if (targetBlock) {
    const key = `${targetBlock.x},${targetBlock.y},${targetBlock.z}`;
    if (_miningKey !== null && _miningKey !== key) {
      _resetMiningState();
    }
  }
}

// ═══════════════════════════════════════════════════════════════
//  ⛏️  updateInteraction — minado progresivo en Supervivencia
// ═══════════════════════════════════════════════════════════════

const FALLBACK_HARDNESS = {
  bedrock       : -1,
  obsidian      : 10.0,
  stone         : 1.5,
  cobblestone   : 1.6,
  coal_ore      : 2.0,
  iron_ore      : 2.2,
  gold_ore      : 2.4,
  diamond_ore   : 3.0,
  wood          : 1.0,
  planks        : 1.0,
  crafting_table: 1.0,
  dirt          : 0.5,
  grass         : 0.6,
  sand          : 0.5,
  gravel        : 0.6,
  leaves        : 0.2,
  glass         : 0.25,
  tnt           : 0.15,
  torch         : 0.1,
  tall_grass    : 0.1,
  flower_red    : 0.1,
  flower_yellow : 0.1,
};

function _getBlockHardness(blockType) {
  const def = typeof getBlockDef === 'function' ? getBlockDef(blockType) : null;
  if (def && typeof def.hardness === 'number') {
    if (def.breakable === false || def.hardness < 0) return -1;
    return def.hardness;
  }
  if (typeof isBreakableBlock === 'function' && !isBreakableBlock(blockType)) {
    return -1;
  }
  if (blockType in FALLBACK_HARDNESS) return FALLBACK_HARDNESS[blockType];
  return 0.8;
}

export function updateInteraction(dt) {
  if (!_controls || !_controls.isLocked || player.isDead) {
    if (_isLeftDown || _crackMesh.visible) _stopAllMining();
    return;
  }

  if (!_isLeftDown || player.gamemode !== 'survival' || !targetBlock) {
    if (_crackMesh.visible) _resetMiningState();
    return;
  }

  const { x, y, z } = targetBlock;
  const blockType = getBlockType(x, y, z);
  if (!blockType) {
    _resetMiningState();
    return;
  }

  const hardness = _getBlockHardness(blockType);
  if (hardness < 0) {
    // Bloque irrompible (p. ej. bedrock) en supervivencia
    _resetMiningState();
    return;
  }

  const key = `${x},${y},${z}`;
  if (_miningKey !== key) {
    _miningKey       = key;
    _miningProgress  = 0;
    _miningStage     = -1;
    _miningPartTimer = 0;
  }

  const clampedDt = Math.min(dt, 0.05);
  const effectiveTime = Math.max(0.12, hardness);
  _miningProgress += clampedDt / effectiveTime;

  // Actualizar textura de grietas (stages 0..9)
  const stage = Math.min(9, Math.max(0, Math.floor(_miningProgress * 10)));
  if (stage !== _miningStage) {
    _miningStage = stage;
    if (CRACK_TEXTURES && CRACK_TEXTURES[stage]) {
      _crackMat.map = CRACK_TEXTURES[stage];
      _crackMat.needsUpdate = true;
    }
  }
  _crackMesh.position.set(x, y, z);
  _crackMesh.visible = true;

  // Pequeñas partículas de picado periódicas
  _miningPartTimer += clampedDt;
  if (_miningPartTimer >= 0.18) {
    _miningPartTimer = 0;
    const mat = MATERIALS[blockType];
    if (mat && _scene) {
      spawnParticles(_scene, x, y, z, mat, 2);
    }
  }

  if (_miningProgress >= 1.0) {
    destroyBlock();
    _resetMiningState();
  }
}

// ═══════════════════════════════════════════════════════════════
//  🖱️  ACCIONES DE INTERACCIÓN
// ═══════════════════════════════════════════════════════════════

const NON_SOLID_TYPES = new Set([
  'torch', 'water', 'lava', 'tall_grass', 'flower_red', 'flower_yellow',
]);

const REPLACEABLE_TYPES = new Set([
  'water', 'lava', 'tall_grass', 'flower_red', 'flower_yellow',
]);

function wouldOverlapPlayer(bx, by, bz, blockType = 'grass') {
  if (NON_SOLID_TYPES.has(blockType)) return false;
  if (typeof isSolidBlock === 'function' && !isSolidBlock(blockType)) return false;

  const { x: px, y: py, z: pz } = player.position;
  return (
    px + HALF_W               > bx - 0.5 && px - HALF_W               < bx + 0.5 &&
    py + CONFIG.PLAYER_HEIGHT > by - 0.5 && py                         < by + 0.5 &&
    pz + HALF_W               > bz - 0.5 && pz - HALF_W               < bz + 0.5
  );
}

/**
 * Destruye el bloque apuntado y dispara partículas, sonido y callbacks.
 */
function destroyBlock() {
  if (!targetBlock) return;
  const { x, y, z } = targetBlock;

  const blockType = getBlockType(x, y, z);
  if (!blockType) return;

  // En supervivencia no se puede romper bedrock
  if (player.gamemode === 'survival' && _getBlockHardness(blockType) < 0) {
    return;
  }

  const mat = MATERIALS[blockType] ?? null;
  const def = typeof getBlockDef === 'function' ? getBlockDef(blockType) : null;
  const dropType = def && 'drop' in def ? def.drop : blockType;

  removeBlock(x, y, z);
  sendBlockUpdate('remove', x, y, z, null, null);

  Audio.playBreakSound?.(blockType);

  if (mat && _scene) {
    spawnParticles(_scene, x, y, z, mat);
  }

  // Entregar ítem en supervivencia si hay callback o helper en ui.js
  if (_callbacks.onBlockBroken) {
    _callbacks.onBlockBroken(blockType, x, y, z, dropType);
  } else if (player.gamemode === 'survival' && dropType && typeof UI.giveItem === 'function') {
    UI.giveItem(dropType, 1);
  }

  targetBlock = null;
  highlightMesh.visible = false;
}

/**
 * Detona un bloque de TNT en (x, y, z).
 */
function _detonateTNT(x, y, z) {
  removeBlock(x, y, z);
  sendBlockUpdate('remove', x, y, z, null, null);

  if (typeof World.explodeAt === 'function') {
    World.explodeAt(x, y, z, 4);
  } else {
    // Fallback local si world.js no expone explodeAt
    const r = 3;
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dz = -r; dz <= r; dz++) {
          if (dx * dx + dy * dy + dz * dz > r * r) continue;
          const bx = x + dx, by = y + dy, bz = z + dz;
          const bt = getBlockType(bx, by, bz);
          if (!bt || _getBlockHardness(bt) < 0) continue;
          removeBlock(bx, by, bz, { rebuild: true });
          sendBlockUpdate('remove', bx, by, bz, null, null);
        }
      }
    }
  }

  if (_scene) {
    spawnExplosionParticles(_scene, x, y, z);
  }

  if (typeof Audio.playExplosionSound === 'function') {
    Audio.playExplosionSound();
  } else {
    Audio.playBreakSound?.('stone');
  }

  // Daño por proximidad al jugador en supervivencia
  const distToPlayer = Math.hypot(
    player.position.x - x,
    (player.position.y + 0.9) - y,
    player.position.z - z
  );
  if (distToPlayer < 5.5) {
    const dmg = Math.max(1, Math.round((1 - distToPlayer / 5.5) * 14));
    damagePlayer(dmg, 'explosion');
  }

  targetBlock = null;
  highlightMesh.visible = false;
}

/**
 * Coloca un bloque en la cara adyacente o interactúa con Crafting Table / TNT.
 */
function placeBlock() {
  if (!targetBlock || !targetFaceNormal) return;

  const targetType = getBlockType(targetBlock.x, targetBlock.y, targetBlock.z);

  // Interacciones especiales con clic derecho (si no está agachado)
  if (!player.isSneaking) {
    if (targetType === 'crafting_table') {
      _callbacks.onOpenCrafting?.(targetBlock);
      return;
    }
    if (targetType === 'tnt') {
      _detonateTNT(targetBlock.x, targetBlock.y, targetBlock.z);
      return;
    }
  }

  // BUG FIX: Guardia cuando la mano está vacía / slot null
  const selectedType = UI.getCurrentBlockType?.();
  if (!selectedType) return;

  const nx = targetBlock.x + Math.round(targetFaceNormal.x);
  const ny = targetBlock.y + Math.round(targetFaceNormal.y);
  const nz = targetBlock.z + Math.round(targetFaceNormal.z);

  const existing = getBlockType(nx, ny, nz);
  if (hasBlock(nx, ny, nz) && !REPLACEABLE_TYPES.has(existing)) return;
  if (wouldOverlapPlayer(nx, ny, nz, selectedType)) return;

  addBlock(nx, ny, nz, selectedType, targetFaceNormal);
  sendBlockUpdate('add', nx, ny, nz, selectedType, targetFaceNormal);

  Audio.playPlaceSound?.(selectedType);

  if (_callbacks.onBlockPlaced) {
    _callbacks.onBlockPlaced(selectedType, nx, ny, nz);
  } else if (player.gamemode === 'survival' && typeof UI.consumeCurrentItem === 'function') {
    UI.consumeCurrentItem();
  }
}

/**
 * Pick Block (botón central del ratón): selecciona el tipo del bloque apuntado.
 */
function pickBlock() {
  if (!targetBlock) return;
  const blockType = getBlockType(targetBlock.x, targetBlock.y, targetBlock.z);
  if (!blockType) return;

  if (_callbacks.onPickBlock) {
    _callbacks.onPickBlock(blockType);
  } else if (typeof UI.selectBlockType === 'function') {
    UI.selectBlockType(blockType);
  }
}

const _kbDir = new THREE.Vector3();

/**
 * Comprueba si el clic izquierdo impactó a un mob antes que a un bloque.
 * Devuelve true si se golpeó un mob.
 */
function _tryAttackMob() {
  if (!_camera) return false;
  const mobMeshes = getMobMeshes();
  if (!mobMeshes || mobMeshes.length === 0) return false;

  raycaster.setFromCamera(NDC_CENTER, _camera);
  const mobHits = raycaster.intersectObjects(mobMeshes, false);
  if (mobHits.length === 0) return false;

  const firstHit = mobHits[0];
  // No golpear a través de una pared
  if (firstHit.distance > _lastBlockDist) return false;

  let obj = firstHit.object;
  let mobId = null;
  while (obj) {
    if (obj.userData && obj.userData.mobId !== undefined) {
      mobId = obj.userData.mobId;
      break;
    }
    obj = obj.parent;
  }
  if (mobId === null) return false;

  _camera.getWorldDirection(_kbDir);
  _kbDir.y = 0;
  if (_kbDir.lengthSq() > 0.0001) _kbDir.normalize();

  const damage = player.gamemode === 'creative' ? 6 : 4;
  const result = hitMob(mobId, _kbDir, damage);
  if (result) {
    _callbacks.onHitMob?.(mobId, result);
    if (result.killed && result.drop && player.gamemode === 'survival' && typeof UI.giveItem === 'function') {
      UI.giveItem(result.drop, 1);
    }
    return true;
  }
  return false;
}

// ═══════════════════════════════════════════════════════════════
//  🚀  INICIALIZACIÓN
// ═══════════════════════════════════════════════════════════════

export function initInteraction(scene, controls) {
  _scene    = scene;
  _controls = controls;

  scene.add(highlightMesh);
  scene.add(_crackMesh);

  controls.addEventListener('unlock', _stopAllMining);
  window.addEventListener('blur', _stopAllMining);

  document.addEventListener('mousedown', (e) => {
    if (!controls.isLocked || player.isDead) return;
    e.preventDefault();

    if (e.button === 0) {
      triggerPunch();
      sendPunchAction();

      // Prioridad: atacar mob si está en el rango y frente a bloques
      if (_tryAttackMob()) return;

      _isLeftDown = true;
      setMining(true);

      // En Creativo, rotura instantánea; en Supervivencia, minado progresivo en updateInteraction()
      if (player.gamemode === 'creative') {
        destroyBlock();
      }
    } else if (e.button === 1) {
      pickBlock();
    } else if (e.button === 2) {
      placeBlock();
      triggerPunch();
      sendPunchAction();
    }
  });

  document.addEventListener('mouseup', (e) => {
    if (e.button === 0) {
      _stopAllMining();
    }
  });

  document.addEventListener('contextmenu', (e) => e.preventDefault());
}