// ═══════════════════════════════════════════════════════════════
//  src/player.js
//  Responsabilidades:
//    • Estado del jugador (position, velocity, isOnGround, salud,
//      hambre, oxígeno, xp, gamemode, sprint/sneak/fly/swim)
//    • Captura de teclado (WASD, Espacio, Shift, Ctrl, doble-tap)
//      con limpieza garantizada en window blur / controls unlock
//    • Detección de colisiones AABB contra el mundo
//    • Bucle de física 1:1 Minecraft: sprint, sneak con protección
//      de bordes, vuelo creativo, natación, daño por caída/lava/ahogo
//    • Brazo en primera persona con refreshPlayerArmSkin(),
//      mining swing, punch y Arm Sway corregido (sin snap ±π)
// ═══════════════════════════════════════════════════════════════

import * as THREE from 'three';
import { CONFIG, SETTINGS, HALF_W } from './config.js';
import { hasBlock, getBlockType, MATERIALS } from './world.js';
import { isSolidBlock } from './blocks.js';
import * as Audio from './audio.js';
import { createPlayerModel } from './SkinModel.js';
import { getSavedSkin, getCurrentBlockType } from './ui.js';
import { spawnParticles } from './particles.js';

const _WATER_SPLASH_MAT = new THREE.MeshBasicMaterial({
  color      : 0x7fd4ff,
  transparent: true,
  opacity    : 0.85,
});

// ═══════════════════════════════════════════════════════════════
//  🧍  ESTADO DEL JUGADOR
// ═══════════════════════════════════════════════════════════════

export const player = {
  position    : new THREE.Vector3(15.5, 2.0, 15.5),
  velocity    : new THREE.Vector3(0, 0, 0),
  isOnGround  : false,

  // ── Supervivencia ────────────────────────────────────────────
  health      : CONFIG.MAX_HEALTH,
  maxHealth   : CONFIG.MAX_HEALTH,
  hunger      : CONFIG.MAX_HUNGER,
  maxHunger   : CONFIG.MAX_HUNGER,
  oxygen      : CONFIG.MAX_OXYGEN,
  maxOxygen   : CONFIG.MAX_OXYGEN,
  xp          : 0,
  level       : 0,
  gamemode    : 'creative', // 'creative' | 'survival'

  // ── Estados de movimiento y supervivencia ────────────────────
  isSprinting : false,
  isSneaking  : false,
  isFlying    : false,
  isInWater   : false,
  isUnderwater: false,
  isDead      : false,
  fallStartY  : null,
};

// ── Callbacks opcionales para UI / main.js ──────────────────────
const _callbacks = {
  onDamage : null,
  onDeath  : null,
  onRespawn: null,
};

export function setPlayerCallbacks(cbs = {}) {
  if ('onDamage'  in cbs) _callbacks.onDamage  = cbs.onDamage;
  if ('onDeath'   in cbs) _callbacks.onDeath   = cbs.onDeath;
  if ('onRespawn' in cbs) _callbacks.onRespawn = cbs.onRespawn;
}

// ═══════════════════════════════════════════════════════════════
//  🦶  ACUMULADOR DE PASOS Y TEMPORIZADORES DE SUPERVIVENCIA
// ═══════════════════════════════════════════════════════════════

let stepAccumulator = 0;
const STEP_THRESHOLD = 1.8;

let _hurtCooldown    = 0;
let _drownTimer      = 0;
let _lavaTimer       = 0;
let _regenTimer      = 0;
let _starveTimer     = 0;
let _damageTiltTimer = 0;

let _currentEyeHeight = CONFIG.EYE_HEIGHT;
let _controls         = null;

// ═══════════════════════════════════════════════════════════════
//  🕹️  TECLADO Y DOBLE-TAP
// ═══════════════════════════════════════════════════════════════

const keys = {
  w    : false,
  a    : false,
  s    : false,
  d    : false,
  space: false,
  shift: false,
  ctrl : false,
};

const DOUBLE_TAP_MS = 300;
let _lastWTapTime     = 0;
let _lastSpaceTapTime = 0;
let _sprintToggle     = false;

/**
 * Limpia todas las teclas pulsadas y detiene el picado.
 * Llamado automáticamente en `window.blur` y `controls.unlock`
 * para evitar teclas atascadas al abrir chat, inventario o pausa.
 */
export function resetInputState() {
  keys.w = false;
  keys.a = false;
  keys.s = false;
  keys.d = false;
  keys.space = false;
  keys.shift = false;
  keys.ctrl  = false;
  _sprintToggle      = false;
  player.isSprinting = false;
  player.isSneaking  = false;
  setMining(false);
}

function initKeyboard() {
  document.addEventListener('keydown', (e) => {
    if (document.activeElement && (
      document.activeElement.tagName === 'INPUT' ||
      document.activeElement.tagName === 'TEXTAREA'
    )) return;
    if (player.isDead) return;

    const now = performance.now();

    switch (e.code) {
      case 'KeyW':
        if (!keys.w) {
          if (now - _lastWTapTime <= DOUBLE_TAP_MS) {
            _sprintToggle = true;
          }
          _lastWTapTime = now;
        }
        keys.w = true;
        break;
      case 'KeyA': keys.a = true; break;
      case 'KeyS': keys.s = true; break;
      case 'KeyD': keys.d = true; break;
      case 'ShiftLeft':
      case 'ShiftRight':
        keys.shift = true;
        break;
      case 'ControlLeft':
      case 'ControlRight':
        keys.ctrl = true;
        break;
      case 'Space':
        e.preventDefault();
        if (!keys.space) {
          // Doble-tap Space en modo creativo alterna vuelo
          if (player.gamemode === 'creative' && now - _lastSpaceTapTime <= DOUBLE_TAP_MS) {
            player.isFlying = !player.isFlying;
            player.velocity.y = 0;
            player.fallStartY = null;
            _lastSpaceTapTime = 0;
          } else {
            _lastSpaceTapTime = now;
            if (!player.isFlying && !player.isInWater && player.isOnGround) {
              player.velocity.y = CONFIG.JUMP_FORCE;
              player.isOnGround = false;
            }
          }
        }
        keys.space = true;
        break;
    }
  });

  document.addEventListener('keyup', (e) => {
    switch (e.code) {
      case 'KeyW':
        keys.w = false;
        _sprintToggle = false;
        break;
      case 'KeyA': keys.a = false; break;
      case 'KeyS': keys.s = false; break;
      case 'KeyD': keys.d = false; break;
      case 'ShiftLeft':
      case 'ShiftRight':
        keys.shift = false;
        break;
      case 'ControlLeft':
      case 'ControlRight':
        keys.ctrl = false;
        break;
      case 'Space':
        keys.space = false;
        break;
    }
  });

  // Evitar teclas pegadas al perder foco de la ventana
  window.addEventListener('blur', resetInputState);
}

// ═══════════════════════════════════════════════════════════════
//  💥  DETECCIÓN DE COLISIONES — AABB
// ═══════════════════════════════════════════════════════════════

const NON_SOLID_TYPES = new Set([
  'torch', 'water', 'lava', 'tall_grass', 'flower_red', 'flower_yellow',
]);

function _isSolidBlockType(type) {
  if (!type) return false;
  if (typeof isSolidBlock === 'function') {
    return isSolidBlock(type);
  }
  return !NON_SOLID_TYPES.has(type);
}

/**
 * Comprueba si la posición hipotética `pos` colisiona con algún bloque
 * SÓLIDO del mundo usando el AABB del jugador.
 *
 * @param {THREE.Vector3} pos — Posición candidata de los pies
 * @returns {boolean}
 */
export function checkBlockCollision(pos) {
  const pMinX = pos.x - HALF_W,  pMaxX = pos.x + HALF_W;
  const pMinY = pos.y,            pMaxY = pos.y + CONFIG.PLAYER_HEIGHT;
  const pMinZ = pos.z - HALF_W,  pMaxZ = pos.z + HALF_W;

  const x0 = Math.floor(pMinX), x1 = Math.ceil(pMaxX);
  const y0 = Math.floor(pMinY), y1 = Math.ceil(pMaxY);
  const z0 = Math.floor(pMinZ), z1 = Math.ceil(pMaxZ);

  for (let bx = x0; bx <= x1; bx++) {
    for (let by = y0; by <= y1; by++) {
      for (let bz = z0; bz <= z1; bz++) {
        if (!hasBlock(bx, by, bz)) continue;
        if (!_isSolidBlockType(getBlockType(bx, by, bz))) continue;

        if (
          pMaxX > bx - 0.5 && pMinX < bx + 0.5 &&
          pMaxY > by - 0.5 && pMinY < by + 0.5 &&
          pMaxZ > bz - 0.5 && pMinZ < bz + 0.5
        ) return true;
      }
    }
  }
  return false;
}

const _groundCheckVec = new THREE.Vector3();
function _hasGroundSupport(pos) {
  _groundCheckVec.set(pos.x, pos.y - 0.15, pos.z);
  return checkBlockCollision(_groundCheckVec);
}

// ═══════════════════════════════════════════════════════════════
//  ❤️  MODO DE JUEGO, DAÑO Y RESPAWN
// ═══════════════════════════════════════════════════════════════

export function setGamemode(mode) {
  const normalized = mode === 'survival' ? 'survival' : 'creative';
  player.gamemode = normalized;

  if (normalized === 'survival') {
    player.isFlying   = false;
    player.fallStartY = player.isOnGround ? null : player.position.y;
  } else {
    player.health     = player.maxHealth;
    player.hunger     = player.maxHunger;
    player.oxygen     = player.maxOxygen;
    player.isDead     = false;
    player.fallStartY = null;
  }
}

export function damagePlayer(amount, source = 'generic') {
  if (player.isDead || amount <= 0) return;
  if (player.gamemode === 'creative' && source !== 'void') return;

  // Breve inmunidad entre golpes (excepto caída y vacío)
  if (_hurtCooldown > 0 && source !== 'fall' && source !== 'void') return;

  player.health = Math.max(0, player.health - amount);
  _hurtCooldown = 0.45;
  _damageTiltTimer = 0.22;

  if (typeof Audio.playHurtSound === 'function') {
    Audio.playHurtSound();
  } else {
    Audio.playPopSound?.();
  }

  _callbacks.onDamage?.(amount, source, player.health);

  if (player.health <= 0) {
    player.isDead = true;
    player.velocity.set(0, 0, 0);
    resetInputState();
    _callbacks.onDeath?.(source);
  }
}

export function respawnPlayer(x, y, z) {
  const rx = typeof x === 'number' ? x : CONFIG.WORLD_SIZE / 2;
  const ry = typeof y === 'number' ? y : 32;
  const rz = typeof z === 'number' ? z : CONFIG.WORLD_SIZE / 2;

  player.position.set(rx, ry, rz);
  player.velocity.set(0, 0, 0);
  player.health       = player.maxHealth;
  player.hunger       = player.maxHunger;
  player.oxygen       = player.maxOxygen;
  player.isDead       = false;
  player.isFlying     = false;
  player.isOnGround   = false;
  player.fallStartY   = null;
  _hurtCooldown       = 0;
  _drownTimer         = 0;
  _lavaTimer          = 0;
  _regenTimer         = 0;
  _starveTimer        = 0;
  _damageTiltTimer    = 0;
  _currentEyeHeight   = CONFIG.EYE_HEIGHT;

  resetInputState();

  if (_controls) {
    _controls.getObject().position.set(rx, ry + CONFIG.EYE_HEIGHT, rz);
  }

  _callbacks.onRespawn?.();
}

// ═══════════════════════════════════════════════════════════════
//  🎮  HEAD BOBBING & ARM SWAY
// ═══════════════════════════════════════════════════════════════

const BOB_SPEED     = 11.0;
const BOB_AMPLITUDE = 0.055;
const BOB_LERP      = 12.0;

const SWAY_FACTOR = -0.1;
const SWAY_LERP   = 5.0;
const SWAY_CLAMP  = 0.12;

let _bobAccum  = 0;
let _bobOffset = 0;

let _prevCamRot = new THREE.Vector2();  // (yaw, pitch) del frame anterior
let _targetSway = new THREE.Vector2();  // (pitchSway -> X, yawSway -> Y)

// ═══════════════════════════════════════════════════════════════
//  First-Person Arm
// ═══════════════════════════════════════════════════════════════

let _fpArm            = null;
let _fpArmVisible     = true;
let _armR             = null;
let _camera           = null;
let _heldMesh         = null;
let _currentHeldType  = null;

export function setFirstPersonArmVisible(visible) {
  _fpArmVisible = Boolean(visible);
  if (_fpArm) _fpArm.visible = _fpArmVisible;
}

const ARM_REST_POS = new THREE.Vector3(0.35, -0.25, -0.45);
const ARM_REST_ROT = new THREE.Euler(-1.1, 0.4, 0.15);

const PUNCH_DURATION = 0.20;
const PUNCH_ANGLE    = Math.PI / 3;
let _punchTimer      = 0;
let _isPunching      = false;

const MINING_SWING_SPEED = 15.0;
const MINING_SWING_ANGLE = 0.4;
const MINING_RETURN_LERP = 8.0;

let _isMining   = false;
let _miningTime = 0;

function _buildArmMeshFromSkin() {
  const model = createPlayerModel(getSavedSkin());
  const armR  = model.userData.armR;
  armR.removeFromParent();

  armR.position.set(0, 0, 0);
  armR.rotation.set(0, 0, 0);
  armR.scale.set(0.4, 1.2, 0.4);
  armR.renderOrder = 999;
  armR.frustumCulled = false;
  armR.traverse(child => {
    if (child.isMesh) {
      child.renderOrder = 999;
      child.frustumCulled = false;
    }
  });

  // Limpiar el resto del modelo que no se usa en primera persona
  const armMats = new Set();
  armR.traverse(c => {
    if (c.isMesh && c.material) {
      if (Array.isArray(c.material)) c.material.forEach(m => armMats.add(m));
      else armMats.add(c.material);
    }
  });

  model.traverse(child => {
    if (child === armR) return;
    if (child.isMesh) {
      child.geometry?.dispose();
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of mats) {
        if (m && !armMats.has(m)) {
          m.map?.dispose();
          m.dispose();
        }
      }
    }
  });

  return armR;
}

/**
 * Reconstruye la malla y textura del brazo en primera persona
 * cuando el usuario cambia de skin sin necesidad de recargar la página.
 */
export function refreshPlayerArmSkin() {
  if (!_fpArm) return;

  if (_armR) {
    _fpArm.remove(_armR);
    _armR.traverse(child => {
      if (child.isMesh) {
        child.geometry?.dispose();
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (const m of mats) {
          if (m) {
            m.map?.dispose();
            m.dispose();
          }
        }
      }
    });
    _armR = null;
  }

  _armR = _buildArmMeshFromSkin();
  _fpArm.add(_armR);
}

function _updateFPHeldItem(type) {
  if (type === _currentHeldType) return;

  if (_heldMesh) {
    _heldMesh.removeFromParent();
    _heldMesh.geometry.dispose();
    _heldMesh = null;
  }

  _currentHeldType = type;

  if (type && MATERIALS[type] && _fpArm) {
    const isTorch = type === 'torch';
    const geo = isTorch
      ? new THREE.BoxGeometry(0.055, 0.24, 0.055)
      : new THREE.BoxGeometry(0.22, 0.22, 0.22);
    const mesh = new THREE.Mesh(geo, MATERIALS[type]);
    mesh.scale.set(1.0, 1.0, 1.0);
    if (isTorch) {
      mesh.position.set(-0.04, 0.10, 0.06);
      mesh.rotation.set(0.35, Math.PI / 4, -0.15);
    } else {
      mesh.position.set(-0.05, 0.07, 0.06);
      mesh.rotation.set(0.42, Math.PI / 4, 0.08);
    }
    mesh.renderOrder = 1000;
    mesh.frustumCulled = false;
    mesh.userData.sharedMaterial = true;
    _fpArm.add(mesh);
    _heldMesh = mesh;
  }
}

export function triggerPunch() {
  if (_isPunching) return;
  _isPunching = true;
  _punchTimer = 0;
}

export function isPunching() {
  return _isPunching;
}

export function setMining(active) {
  _isMining = active;
  if (!active) _miningTime = 0;
}

// Vectores temporales reutilizables
const _fwd   = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up    = new THREE.Vector3(0, 1, 0);
const _test  = new THREE.Vector3();

// ═══════════════════════════════════════════════════════════════
//  🔄  BUCLE DE FÍSICA Y MOVIMIENTO
// ═══════════════════════════════════════════════════════════════

export function updatePhysics(dt, camera, controls) {
  if (player.isDead) {
    player.velocity.set(0, 0, 0);
    return;
  }

  const clampedDt = Math.min(dt, 0.05);
  if (_hurtCooldown > 0) _hurtCooldown = Math.max(0, _hurtCooldown - clampedDt);
  if (_damageTiltTimer > 0) _damageTiltTimer = Math.max(0, _damageTiltTimer - clampedDt);

  // ── 1. DETECCIÓN DE FLUIDOS (AGUA / LAVA) ───────────────────
  const rx = Math.round(player.position.x);
  const rz = Math.round(player.position.z);
  const feetBlock  = getBlockType(rx, Math.round(player.position.y + 0.1), rz);
  const torsoBlock = getBlockType(rx, Math.round(player.position.y + 0.9), rz);
  const eyeBlock   = getBlockType(rx, Math.round(player.position.y + _currentEyeHeight), rz);

  const wasInWater = player.isInWater;
  player.isInWater    = (feetBlock === 'water' || torsoBlock === 'water');
  player.isUnderwater = (eyeBlock === 'water');

  if (!wasInWater && player.isInWater) {
    player.fallStartY = null;
    if (typeof Audio.playSplashSound === 'function') {
      Audio.playSplashSound();
    }
    const scene = controls?.getObject?.()?.parent;
    if (scene) {
      spawnParticles(
        scene,
        player.position.x,
        player.position.y + 0.4,
        player.position.z,
        _WATER_SPLASH_MAT,
        8
      );
    }
  }

  const inLava = (feetBlock === 'lava' || torsoBlock === 'lava');
  if (inLava) {
    player.fallStartY = null;
    if (player.gamemode === 'survival') {
      _lavaTimer += clampedDt;
      if (_lavaTimer >= 0.5) {
        _lavaTimer = 0;
        damagePlayer(4, 'lava');
      }
    }
  } else {
    _lavaTimer = 0;
  }

  // ── 2. OXÍGENO Y AHOGAMIENTO (SUPERVIVENCIA) ────────────────
  if (player.isUnderwater && player.gamemode === 'survival') {
    player.oxygen = Math.max(0, player.oxygen - clampedDt * 1.33);
    if (player.oxygen <= 0) {
      _drownTimer += clampedDt;
      if (_drownTimer >= 1.0) {
        _drownTimer = 0;
        damagePlayer(2, 'drown');
      }
    }
  } else {
    player.oxygen = Math.min(player.maxOxygen, player.oxygen + clampedDt * 6.0);
    _drownTimer = 0;
  }

  // ── 3. ESTADOS SNEAK / SPRINT ───────────────────────────────
  player.isSneaking = keys.shift && !player.isFlying && !player.isInWater;

  const canSprint = keys.w && !player.isSneaking &&
    (player.gamemode === 'creative' || player.hunger > 6);
  player.isSprinting = canSprint && (keys.ctrl || _sprintToggle);

  // FOV dinámico suave (+10° al esprintar)
  const targetFov = SETTINGS.fov + (player.isSprinting ? 10 : 0);
  if (Math.abs(camera.fov - targetFov) > 0.05) {
    camera.fov += (targetFov - camera.fov) * Math.min(1, 10 * clampedDt);
    camera.updateProjectionMatrix();
  }

  // ── 4. DIRECCIÓN Y VELOCIDAD HORIZONTAL ─────────────────────
  camera.getWorldDirection(_fwd);
  _fwd.y = 0;
  if (_fwd.lengthSq() > 0.0001) _fwd.normalize();
  _right.crossVectors(_fwd, _up).normalize();

  let mx = 0, mz = 0;
  if (keys.w) { mx += _fwd.x;   mz += _fwd.z;   }
  if (keys.s) { mx -= _fwd.x;   mz -= _fwd.z;   }
  if (keys.a) { mx -= _right.x; mz -= _right.z; }
  if (keys.d) { mx += _right.x; mz += _right.z; }

  let moveSpeed = CONFIG.MOVE_SPEED;
  if (player.isFlying) {
    moveSpeed = player.isSprinting ? CONFIG.FLY_SPEED * 1.35 : CONFIG.FLY_SPEED;
  } else if (player.isInWater) {
    moveSpeed = CONFIG.SWIM_SPEED;
  } else if (player.isSneaking) {
    moveSpeed = CONFIG.SNEAK_SPEED;
  } else if (player.isSprinting) {
    moveSpeed = CONFIG.SPRINT_SPEED;
  }

  const horizLen = Math.hypot(mx, mz);
  if (horizLen > 0) {
    mx = (mx / horizLen) * moveSpeed;
    mz = (mz / horizLen) * moveSpeed;
  }
  player.velocity.x = mx;
  player.velocity.z = mz;

  // ── 5. GRAVEDAD / VUELO / NATACIÓN ──────────────────────────
  if (player.isFlying) {
    const flyVert = CONFIG.FLY_SPEED * 0.72;
    if (keys.space && !keys.shift)      player.velocity.y =  flyVert;
    else if (keys.shift && !keys.space) player.velocity.y = -flyVert;
    else                                player.velocity.y = 0;
  } else if (player.isInWater) {
    if (keys.space) {
      player.velocity.y = 3.8;
    } else {
      player.velocity.y += CONFIG.GRAVITY * 0.25 * clampedDt;
      if (player.velocity.y < -2.4) player.velocity.y = -2.4;
    }
    // Arrastre suave del agua
    player.velocity.y *= Math.max(0, 1 - 2.0 * clampedDt);
  } else {
    player.velocity.y += CONFIG.GRAVITY * clampedDt;
    // Permitir salto continuo si Space se mantiene presionado en el suelo
    if (keys.space && player.isOnGround) {
      player.velocity.y = CONFIG.JUMP_FORCE;
      player.isOnGround = false;
    }
  }

  // ── 6. RESOLUCIÓN DE COLISIONES EJE A EJE ───────────────────
  const wasOnGround = player.isOnGround;
  const sneakEdgeGuard = player.isSneaking && wasOnGround && !player.isFlying;

  // Eje X
  _test.copy(player.position);
  _test.x += player.velocity.x * clampedDt;
  if (!checkBlockCollision(_test) && (!sneakEdgeGuard || _hasGroundSupport(_test))) {
    player.position.x = _test.x;
  } else {
    player.velocity.x = 0;
  }

  // Eje Z
  _test.copy(player.position);
  _test.z += player.velocity.z * clampedDt;
  if (!checkBlockCollision(_test) && (!sneakEdgeGuard || _hasGroundSupport(_test))) {
    player.position.z = _test.z;
  } else {
    player.velocity.z = 0;
  }

  // Eje Y
  player.isOnGround = false;
  _test.copy(player.position);
  _test.y += player.velocity.y * clampedDt;
  if (!checkBlockCollision(_test)) {
    player.position.y = _test.y;
  } else {
    if (player.velocity.y < 0) {
      player.isOnGround = true;
      // Al tocar el suelo descendiendo en vuelo creativo, aterrizar
      if (player.isFlying) {
        player.isFlying = false;
      }
    }
    player.velocity.y = 0;
  }

  // ── 7. DAÑO POR CAÍDA (SUPERVIVENCIA) ───────────────────────
  if (!player.isOnGround && !player.isFlying && !player.isInWater) {
    if (player.velocity.y < 0) {
      if (player.fallStartY === null || player.position.y > player.fallStartY) {
        player.fallStartY = player.position.y;
      }
    }
  } else if (!wasOnGround && player.isOnGround) {
    if (player.gamemode === 'survival' && player.fallStartY !== null && !player.isInWater) {
      const fallDist = player.fallStartY - player.position.y;
      if (fallDist > 3.0) {
        const dmg = Math.floor(fallDist - 3.0);
        if (dmg > 0) damagePlayer(dmg, 'fall');
      }
    }
    player.fallStartY = null;
  } else if (player.isOnGround || player.isFlying || player.isInWater) {
    player.fallStartY = null;
  }

  // ── 8. HAMBRE Y REGENERACIÓN DE SALUD (SUPERVIVENCIA) ───────
  const horizSpeed = Math.hypot(player.velocity.x, player.velocity.z);
  if (player.gamemode === 'survival') {
    if (player.isSprinting && horizSpeed > 0.5) {
      player.hunger = Math.max(0, player.hunger - clampedDt * 0.15);
    } else if (horizSpeed > 0.5) {
      player.hunger = Math.max(0, player.hunger - clampedDt * 0.012);
    }

    // Regenerar salud si hambre >= 18
    if (player.hunger >= 18 && player.health < player.maxHealth) {
      _regenTimer += clampedDt;
      if (_regenTimer >= 2.5) {
        _regenTimer = 0;
        player.health = Math.min(player.maxHealth, player.health + 1);
        player.hunger = Math.max(0, player.hunger - 0.5);
      }
    } else {
      _regenTimer = 0;
    }

    // Daño por inanición si hambre == 0
    if (player.hunger <= 0 && player.health > 1) {
      _starveTimer += clampedDt;
      if (_starveTimer >= 4.0) {
        _starveTimer = 0;
        damagePlayer(1, 'starve');
      }
    } else {
      _starveTimer = 0;
    }
  }

  // ── 9. BARRERA DE SEGURIDAD (VACÍO) ─────────────────────────
  if (player.position.y < -100) {
    respawnPlayer(CONFIG.WORLD_SIZE / 2, 32, CONFIG.WORLD_SIZE / 2);
  }

  // ── 10. SONIDO DE PASOS (BUG FIX: Math.round para centros) ──
  const movedXZ = horizSpeed * clampedDt;
  if (player.isOnGround && movedXZ > 0.01 && !player.isSneaking) {
    stepAccumulator += movedXZ;

    if (stepAccumulator > STEP_THRESHOLD) {
      stepAccumulator = 0;

      // Bloques centrados en enteros [b-0.5, b+0.5]; con pies en by+0.5,
      // Math.round(y - 0.55) muestrea exactamente el bloque bajo los pies.
      const floorType = getBlockType(
        Math.round(player.position.x),
        Math.round(player.position.y - 0.55),
        Math.round(player.position.z)
      );

      Audio.playStepSound?.(floorType);
    }
  }

  // ── 11. CÁMARA CON ALTURA DE SNEAK Y HEAD BOBBING ───────────
  const targetEyeHeight = player.isSneaking ? CONFIG.SNEAK_EYE_HEIGHT : CONFIG.EYE_HEIGHT;
  _currentEyeHeight += (targetEyeHeight - _currentEyeHeight) * Math.min(1, 14 * clampedDt);

  const isWalking = horizSpeed > 0.1 && player.isOnGround && !player.isFlying;
  if (isWalking) {
    const bobRate = player.isSprinting ? BOB_SPEED * 1.25 : (player.isSneaking ? BOB_SPEED * 0.65 : BOB_SPEED);
    _bobAccum += bobRate * clampedDt;
    _bobOffset = Math.sin(_bobAccum) * BOB_AMPLITUDE;
  } else {
    _bobOffset += (0 - _bobOffset) * Math.min(1, BOB_LERP * clampedDt);
  }

  controls.getObject().position.set(
    player.position.x,
    player.position.y + _currentEyeHeight + _bobOffset,
    player.position.z
  );

  // Pequeña inclinación de cámara al recibir daño
  if (_damageTiltTimer > 0) {
    camera.rotation.z = Math.sin((_damageTiltTimer / 0.22) * Math.PI) * 0.12;
  } else if (camera.rotation.z !== 0) {
    camera.rotation.z = 0;
  }

  // ── 12. HELD ITEM + ANIMACIÓN DEL BRAZO EN PRIMERA PERSONA ──
  _updateFPHeldItem(getCurrentBlockType());

  if (_fpArm) {
    if (_isPunching) {
      _punchTimer += clampedDt;
      const t         = Math.min(_punchTimer / PUNCH_DURATION, 1);
      const punchAnim = Math.sin(t * Math.PI);
      _fpArm.rotation.x = ARM_REST_ROT.x + (punchAnim * PUNCH_ANGLE);
      _fpArm.position.z = ARM_REST_POS.z - 0.15 * punchAnim;

      if (t >= 1) {
        _isPunching = false;
        _punchTimer = 0;
      }
    } else if (isWalking) {
      const swingX = Math.sin(_bobAccum) * 0.06;
      const swingY = Math.cos(_bobAccum * 2) * 0.03;
      _fpArm.position.x = ARM_REST_POS.x + swingX;
      _fpArm.position.y = ARM_REST_POS.y + swingY;
      _fpArm.position.z = ARM_REST_POS.z;
      _fpArm.rotation.x = ARM_REST_ROT.x + Math.sin(_bobAccum) * 0.08;
      _fpArm.rotation.y = ARM_REST_ROT.y;
      _fpArm.rotation.z = ARM_REST_ROT.z;
    } else {
      const lf = Math.min(1, 10 * clampedDt);
      _fpArm.position.lerp(ARM_REST_POS, lf);
      _fpArm.rotation.x += (ARM_REST_ROT.x - _fpArm.rotation.x) * lf;
      _fpArm.rotation.y += (ARM_REST_ROT.y - _fpArm.rotation.y) * lf;
      _fpArm.rotation.z += (ARM_REST_ROT.z - _fpArm.rotation.z) * lf;
    }

    if (_armR) {
      if (_isPunching) {
        _armR.rotation.x += (0 - _armR.rotation.x) * Math.min(1, MINING_RETURN_LERP * clampedDt);
      } else if (_isMining) {
        _miningTime += clampedDt;
        _armR.rotation.x = Math.sin(_miningTime * MINING_SWING_SPEED) * MINING_SWING_ANGLE;
      } else {
        _miningTime = 0;
        _armR.rotation.x += (0 - _armR.rotation.x) * Math.min(1, MINING_RETURN_LERP * clampedDt);
        if (Math.abs(_armR.rotation.x) < 0.001) _armR.rotation.x = 0;
      }
    }
  }

  // ── 13. ARM SWAY CORREGIDO (EJES + NORMALIZACIÓN ±π) ────────
  if (_fpArm && _camera) {
    const yawObj   = controls.getObject();
    const curYaw   = yawObj.rotation.y;
    const curPitch = _camera.rotation.x;

    // Normalizar deltaYaw en [-π, π] para evitar latigazos al cruzar ±180°
    let deltaYaw = curYaw - _prevCamRot.x;
    if (deltaYaw >  Math.PI) deltaYaw -= Math.PI * 2;
    if (deltaYaw < -Math.PI) deltaYaw += Math.PI * 2;
    const deltaPitch = curPitch - _prevCamRot.y;

    _targetSway.x += deltaPitch * SWAY_FACTOR; // pitch → tilt en X
    _targetSway.y += deltaYaw   * SWAY_FACTOR; // yaw   → swing en Y

    const sf = Math.min(1, SWAY_LERP * clampedDt);
    _targetSway.x += (0 - _targetSway.x) * sf;
    _targetSway.y += (0 - _targetSway.y) * sf;

    _targetSway.x = THREE.MathUtils.clamp(_targetSway.x, -SWAY_CLAMP, SWAY_CLAMP);
    _targetSway.y = THREE.MathUtils.clamp(_targetSway.y, -SWAY_CLAMP, SWAY_CLAMP);

    // Aplicar ejes correctos: pitch inclina X, yaw gira Y y ladea Z
    _fpArm.rotation.x += _targetSway.x;
    _fpArm.rotation.y += _targetSway.y;
    _fpArm.rotation.z += _targetSway.y * 0.5;

    _prevCamRot.set(curYaw, curPitch);
  }
}

// ═══════════════════════════════════════════════════════════════
//  🚀  INICIALIZACIÓN
// ═══════════════════════════════════════════════════════════════

export function initPlayer(controls, camera) {
  initKeyboard();
  _controls = controls;
  _camera   = camera;

  // Limpiar teclas y minado al soltar pointer lock (chat/inventario/pausa)
  controls.addEventListener('unlock', resetInputState);

  controls.getObject().position.set(
    player.position.x,
    player.position.y + CONFIG.EYE_HEIGHT,
    player.position.z
  );

  _prevCamRot.set(controls.getObject().rotation.y, camera.rotation.x);

  const armContainer = new THREE.Group();
  armContainer.position.copy(ARM_REST_POS);
  armContainer.rotation.set(ARM_REST_ROT.x, ARM_REST_ROT.y, ARM_REST_ROT.z);
  armContainer.renderOrder = 999;
  armContainer.frustumCulled = false;
  armContainer.visible = _fpArmVisible;

  _armR = _buildArmMeshFromSkin();
  armContainer.add(_armR);
  _camera.add(armContainer);
  _fpArm = armContainer;
}