// ═══════════════════════════════════════════════════════════════
//  src/main.js  —  Punto de entrada de VibeCraft
//  ─────────────────────────────────────────────────────────────
//  Responsabilidades EXCLUSIVAS de este archivo:
//    1. Crear y configurar Renderer, Scene, Camera e Iluminación
//    2. Inicializar PointerLockControls y aplicar SETTINGS
//    3. Orquestar la inicialización de todos los módulos y callbacks
//    4. Gestionar el Gestor de Mundos (v1/v2), Multijugador y Menú
//    5. Gestionar el resize de ventana y comandos de chat
//    6. Ejecutar el bucle de animación principal (requestAnimationFrame)
// ═══════════════════════════════════════════════════════════════

import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';

import { CONFIG, SETTINGS }                 from './config.js';
import { BLOCKS, resolveBlockId, isSolidBlock } from './blocks.js';
import {
  initWorld, updateChunks, resetChunks, blockMap, hasBlock, getBlockType,
  setNoiseSeed, getBiomeAt, getSurfaceHeightAt,
  serializeWorld, deserializeWorld,
  serializeWorldV2, deserializeWorldV2, applyWorldDeltas,
  checkLeafDecay, updateFluids,
} from './world.js';
import * as PlayerMod from './player.js';
import {
  initPlayer, updatePhysics, player,
  setPlayerCallbacks, setGamemode, damagePlayer, respawnPlayer,
  refreshPlayerArmSkin, resetInputState,
} from './player.js';

const setFirstPersonArmVisible = (visible) => {
  if (typeof PlayerMod.setFirstPersonArmVisible === 'function') {
    PlayerMod.setFirstPersonArmVisible(visible);
  }
};
import {
  initInteraction, updateRaycaster, updateInteraction,
  getTargetBlock, setInteractionCallbacks,
} from './interaction.js';
import {
  initUI, updateHUD, updateHealthHungerUI, openCraftingTable,
  setGamemodeUI, selectBlockType, giveItem, consumeCurrentItem,
  getInventorySnapshot, loadInventorySnapshot,
  showDeathScreen, hideDeathScreen, flashDamage,
  openCreateWorldModal, escapeHtml, addChatMessage,
} from './ui.js';
import { Environment }                      from './environment.js';
import {
  getAllWorlds, saveWorld, loadWorld, deleteWorld,
} from './storage.js';
import {
  initMultiplayer, disconnectMultiplayer, sendUpdate,
  updateOtherPlayers, sendAdminTimeUpdate,
} from './multiplayer.js';
import {
  initAudio, resumeAudio, setMasterVolume,
} from './audio.js';
import { updateParticles, clearParticles }  from './particles.js';
import {
  initMobs, updateMobs, clearMobs, getMobCount,
} from './mobs.js';
import { configureRendererShaders }         from './shaders.js';

// ═══════════════════════════════════════════════════════════════
//  🖥️  RENDERER
// ═══════════════════════════════════════════════════════════════

const renderer = new THREE.WebGLRenderer({ antialias: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = SETTINGS.shadows;
renderer.shadowMap.type    = THREE.PCFSoftShadowMap;
configureRendererShaders(renderer, SETTINGS.shaders ?? true);
document.body.appendChild(renderer.domElement);

// ═══════════════════════════════════════════════════════════════
//  🎬  ESCENA
// ═══════════════════════════════════════════════════════════════

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x87CEEB);
const drawDistance = SETTINGS.renderDistance * CONFIG.CHUNK_SIZE;
const fogNear = Math.max(drawDistance * 0.4, 62);
scene.fog = new THREE.Fog(0x87CEEB, fogNear, Math.max(fogNear + 8, drawDistance - 4));

// ═══════════════════════════════════════════════════════════════
//  📷  CÁMARA EN PRIMERA PERSONA
//  far = 480 para que SkyDome (360), Sol/Luna (240) y Estrellas (260) nunca recorten.
// ═══════════════════════════════════════════════════════════════

const camera = new THREE.PerspectiveCamera(
  SETTINGS.fov,
  window.innerWidth / window.innerHeight,
  0.05,
  480
);

// ═══════════════════════════════════════════════════════════════
//  💡  ILUMINACIÓN
// ═══════════════════════════════════════════════════════════════

const ambientLight = new THREE.AmbientLight(0xffffff, 0.55);
scene.add(ambientLight);

const sunLight = new THREE.DirectionalLight(0xfffbe0, 0.85);
sunLight.position.set(30, 60, 20);
sunLight.castShadow            = SETTINGS.shadows;
sunLight.shadow.mapSize.set(2048, 2048);
sunLight.shadow.camera.near    = 0.5;
sunLight.shadow.camera.far     = 200;
sunLight.shadow.camera.left    = -50;
sunLight.shadow.camera.right   =  50;
sunLight.shadow.camera.top     =  50;
sunLight.shadow.camera.bottom  = -50;
sunLight.shadow.bias           = -0.001;
scene.add(sunLight);
scene.add(sunLight.target);

// ═══════════════════════════════════════════════════════════════
//  🎮  POINTER LOCK CONTROLS
// ═══════════════════════════════════════════════════════════════

const controls = new PointerLockControls(camera, renderer.domElement);
scene.add(controls.getObject());

// ═══════════════════════════════════════════════════════════════
//  🎮  ESTADO DE JUEGO — MENÚ vs JUGANDO
// ═══════════════════════════════════════════════════════════════

let isMenuVisible = true;

const PANO_CENTER = new THREE.Vector3(8, 16, 8);
const PANO_RADIUS = 14;
const PANO_SPEED  = 0.025;
const PANO_PITCH  = -0.28;
let   panoramaAngle = 0;

// ═══════════════════════════════════════════════════════════════
//  🌍  REFERENCIAS DOM Y ESTADO DEL MUNDO ACTIVO
// ═══════════════════════════════════════════════════════════════

const elBtnCol            = document.querySelector('.mc-btn-col');
const elWorldMgr          = document.getElementById('world-manager');
const elWorldsList        = document.getElementById('worlds-list');
const elUnderwaterOverlay = document.getElementById('underwater-overlay');

let currentWorldId   = null;
let currentWorldName = '';
let currentWorldIsV1 = false;

// ═══════════════════════════════════════════════════════════════
//  🔧  INICIALIZACIÓN DE MÓDULOS Y ENTORNO
// ═══════════════════════════════════════════════════════════════

initWorld(scene);
const environment = new Environment(scene, ambientLight, sunLight);

initPlayer(controls, camera);
setFirstPersonArmVisible(false);
initInteraction(scene, controls);
initMobs(scene);
initAudio(camera);

// ── Aplicar SETTINGS globales (FOV, Render Distance, Volumen, Sombras, Shaders, Sensibilidad) ──
function applyOptions(opts = SETTINGS) {
  if (opts && opts !== SETTINGS) {
    if (typeof opts.fov === 'number')            SETTINGS.fov            = opts.fov;
    if (typeof opts.renderDistance === 'number') SETTINGS.renderDistance = opts.renderDistance;
    if (typeof opts.sensitivity === 'number')    SETTINGS.sensitivity    = opts.sensitivity;
    if (typeof opts.volume === 'number')         SETTINGS.volume         = opts.volume;
    if (typeof opts.shadows === 'boolean')       SETTINGS.shadows        = opts.shadows;
    if (typeof opts.shaders === 'boolean')       SETTINGS.shaders        = opts.shaders;
  }

  camera.fov = SETTINGS.fov;
  camera.updateProjectionMatrix();

  environment.setRenderDistance(SETTINGS.renderDistance);
  setMasterVolume(SETTINGS.volume);

  const shadowsOn = Boolean(SETTINGS.shadows);
  renderer.shadowMap.enabled = shadowsOn;
  if (shadowsOn) renderer.shadowMap.needsUpdate = true;
  environment.setShadowsEnabled(shadowsOn);

  const shadersOn = SETTINGS.shaders !== false;
  configureRendererShaders(renderer, shadersOn);
  environment.setShadersEnabled?.(shadersOn);

  if ('pointerSpeed' in controls) {
    controls.pointerSpeed = SETTINGS.sensitivity;
  }

  if (opts && (opts.gamemode === 'creative' || opts.gamemode === 'survival')) {
    setGamemode(opts.gamemode);
  }
}

// ── Callbacks de Jugador ────────────────────────────────────────
setPlayerCallbacks({
  onDamage: () => flashDamage(),
  onDeath: () => {
    controls.unlock();
    showDeathScreen(player.xp);
  },
  onRespawn: () => hideDeathScreen(),
});

// ── Callbacks de Interacción ────────────────────────────────────
setInteractionCallbacks({
  onOpenCrafting: () => openCraftingTable(controls),
  onBlockBroken: (_type, _x, _y, _z, drop) => {
    if (player.gamemode === 'survival' && drop) {
      giveItem(drop, 1);
    }
  },
  onBlockPlaced: () => {
    if (player.gamemode === 'survival') {
      consumeCurrentItem();
    }
  },
  onPickBlock: (type) => selectBlockType(type),
});

// ── Comandos de Chat (/time, /gamemode, /tp, /give) ─────────────
function handleChatCommand(cmd, args = []) {
  if (cmd === 'time') {
    const rawPhase = (args[0] === 'set' ? args[1] : args[0])?.toLowerCase();
    const PHASE_ALIAS = {
      day:      'noon',
      noon:     'noon',
      night:    'midnight',
      midnight: 'midnight',
      dawn:     'dawn',
      dusk:     'dusk',
    };
    const phase = PHASE_ALIAS[rawPhase];
    if (!phase) {
      addChatMessage('Sistema', 'Uso: /time set day|noon|night|midnight|dawn|dusk');
      return true;
    }
    environment.setTime(phase);
    if (environment.isServerSynced) sendAdminTimeUpdate(environment.dayT);
    addChatMessage('Sistema', `Hora cambiada a ${rawPhase}.`);
    return true;
  }

  if (cmd === 'gamemode' || cmd === 'gm') {
    const target = args[0]?.toLowerCase();
    if (target === 'creative' || target === 'c' || target === '1') {
      setGamemode('creative');
      setGamemodeUI('creative');
      addChatMessage('Sistema', 'Modo de juego cambiado a Creative.');
      return true;
    }
    if (target === 'survival' || target === 's' || target === '0') {
      setGamemode('survival');
      setGamemodeUI('survival');
      addChatMessage('Sistema', 'Modo de juego cambiado a Survival.');
      return true;
    }
    addChatMessage('Sistema', 'Uso: /gamemode creative|survival|c|s');
    return true;
  }

  if (cmd === 'tp') {
    const x = Number(args[0]);
    const y = Number(args[1]);
    const z = Number(args[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      addChatMessage('Sistema', 'Uso: /tp <x> <y> <z>');
      return true;
    }
    player.position.set(x, y, z);
    player.velocity.set(0, 0, 0);
    controls.getObject().position.set(x, y + CONFIG.EYE_HEIGHT, z);
    generateInitialChunks(x, z, 4);
    addChatMessage('Sistema', `Teletransportado a (${x.toFixed(1)}, ${y.toFixed(1)}, ${z.toFixed(1)}).`);
    return true;
  }

  if (cmd === 'give') {
    const blockArg = args[0]?.toLowerCase();
    const count = Math.max(1, Math.min(64, parseInt(args[1], 10) || 1));
    const id = resolveBlockId(blockArg);
    if (!blockArg || !BLOCKS[id]) {
      addChatMessage('Sistema', `Bloque desconocido: "${blockArg || ''}".`);
      return true;
    }
    giveItem(id, count);
    addChatMessage('Sistema', `Entregado ${count}× ${BLOCKS[id].name}.`);
    return true;
  }

  return false;
}

// ── Inicialización de UI ────────────────────────────────────────
initUI(controls, {
  onSkinChanged: () => refreshPlayerArmSkin(),
  onRespawn: () => {
    spawnPlayerSafe();
    respawnPlayer(player.position.x, player.position.y, player.position.z);
    hideDeathScreen();
    controls.lock();
  },
  onQuitToTitle: () => quitToMainMenu(),
  onOptionsChange: (opts) => applyOptions(opts),
  onChatCommand: (cmd, args) => handleChatCommand(cmd, args),
});

applyOptions(SETTINGS);

// ═══════════════════════════════════════════════════════════════
//  🌄  HELPERS DE GENERACIÓN DE CHUNKS, SPAWN Y GUARDADO V2
// ═══════════════════════════════════════════════════════════════

/**
 * Genera sincrónicamente `count` chunks alrededor de (px, pz)
 * para evitar caer al vacío al entrar o mostrar un cielo vacío en el menú.
 */
function generateInitialChunks(px, pz, count = 9) {
  for (let i = 0; i < count; i++) {
    updateChunks(px, pz, 0);
  }
}

/**
 * Inicializa un terreno escénico 5×5 en el arranque para el panorama 3D del menú.
 */
function initMenuPanorama() {
  setNoiseSeed(0.4242);
  resetChunks();
  generateInitialChunks(8, 8, 25);
  const surfaceY = Math.max(getSurfaceHeightAt(8, 8), 2);
  PANO_CENTER.set(8, surfaceY + 6, 8);
  environment.setTime('noon');
}

initMenuPanorama();

/**
 * Construye el payload compacto v2 para IndexedDB / exportación.
 */
function buildWorldSaveData() {
  return {
    ...serializeWorldV2(),
    gamemode : player.gamemode,
    playerPos: {
      x: player.position.x,
      y: player.position.y,
      z: player.position.z,
    },
    dayT     : environment.dayT,
    inventory: getInventorySnapshot(),
  };
}

/**
 * Spawn seguro: busca el bloque sólido más alto en (sx, sz) y coloca
 * al jugador en (sx, y + 1.5, sz).
 */
function spawnPlayerSafe() {
  const sx = Math.round(player.position.x);
  const sz = Math.round(player.position.z);
  let y = 64;
  while (y >= -64) {
    if (hasBlock(sx, y, sz) && isSolidBlock(getBlockType(sx, y, sz))) break;
    y--;
  }
  if (y < -64) {
    y = Math.max(getSurfaceHeightAt(sx, sz), 2);
  }
  player.position.set(sx, y + 1.5, sz);
  player.velocity.set(0, 0, 0);
  controls.getObject().position.set(sx, y + 1.5 + CONFIG.EYE_HEIGHT, sz);
}

// ═══════════════════════════════════════════════════════════════
//  🚀  LANZAMIENTO Y SALIDA AL MENÚ PRINCIPAL
// ═══════════════════════════════════════════════════════════════

function launchWorld() {
  isMenuVisible = false;
  setFirstPersonArmVisible(true);
  document.body.classList.remove('menu-active');
  document.body.classList.remove('pause-active');
  controls.getObject().rotation.set(0, 0, 0);
  camera.rotation.set(0, 0, 0);
  resumeAudio();
  controls.lock();
}

async function quitToMainMenu() {
  if (currentWorldId !== null) {
    try {
      const payload = currentWorldIsV1 ? serializeWorld() : buildWorldSaveData();
      await saveWorld(currentWorldId, currentWorldName, payload);
      console.info(`[VibeCraft] Mundo "${currentWorldName}" guardado.`);
    } catch (err) {
      console.error('[VibeCraft] Error al guardar al salir:', err);
    }
  }

  disconnectMultiplayer();

  const mpBtn = document.getElementById('btn-multiplayer');
  if (mpBtn) {
    mpBtn.textContent = 'Multiplayer';
    mpBtn.disabled    = false;
  }

  clearParticles(scene);
  clearMobs();
  resetInputState();
  setFirstPersonArmVisible(false);

  environment.isServerSynced = false;

  if (controls.isLocked) controls.unlock();
  hideDeathScreen();

  const pauseOverlay = document.getElementById('overlay');
  if (pauseOverlay) pauseOverlay.style.display = 'none';
  if (elUnderwaterOverlay) elUnderwaterOverlay.classList.remove('active');

  document.body.classList.remove('pause-active');
  document.body.classList.remove('wm-active');
  if (elWorldMgr) elWorldMgr.style.display = 'none';
  if (elBtnCol)   elBtnCol.style.display   = 'flex';
  document.body.classList.add('menu-active');

  currentWorldId   = null;
  currentWorldName = '';
  currentWorldIsV1 = false;
  isMenuVisible    = true;
}

// ═══════════════════════════════════════════════════════════════
//  🌍  GESTOR DE MUNDOS (SINGLEPLAYER)
// ═══════════════════════════════════════════════════════════════

async function renderWorldsList() {
  elWorldsList.innerHTML = '<p style="color:#888;font-size:.6rem;padding:12px;font-family:\'Courier New\',monospace;">Cargando mundos…</p>';
  const worlds = await getAllWorlds();

  if (worlds.length === 0) {
    elWorldsList.innerHTML = '<p style="color:#666;font-size:.6rem;padding:12px;font-family:\'Courier New\',monospace;">No hay mundos guardados. ¡Crea uno nuevo!</p>';
    return;
  }

  const fmt = (iso) => {
    const d    = new Date(iso);
    const dd   = String(d.getDate()).padStart(2, '0');
    const mm   = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    const hh   = String(d.getHours()).padStart(2, '0');
    const min  = String(d.getMinutes()).padStart(2, '0');
    return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
  };

  elWorldsList.innerHTML = worlds.map((w) => {
    const safeName = escapeHtml(w.name);
    const gmLabel  = w.gamemode === 'survival' ? 'Survival' : 'Creative';
    const metaCount = w.version === 2
      ? `${Array.isArray(w.deltas) ? w.deltas.length : 0} cambios`
      : `${w.blocks.length} bloques`;
    return `
      <div class="world-item" data-id="${w.id}">
        <div class="world-item__info">
          <span class="world-item__name">${safeName}</span>
          <span class="world-item__meta">${fmt(w.lastPlayed)} &nbsp;·&nbsp; ${gmLabel} &nbsp;·&nbsp; ${metaCount}</span>
        </div>
        <div class="world-item__actions">
          <button class="mc-btn mc-btn--sm btn-play"   data-id="${w.id}" data-name="${safeName}">Jugar</button>
          <button class="mc-btn mc-btn--sm btn-export" data-id="${w.id}" data-name="${safeName}">Exportar</button>
          <button class="mc-btn mc-btn--sm mc-btn--danger btn-delete" data-id="${w.id}">Borrar</button>
        </div>
      </div>
    `;
  }).join('');
}

// ── Listener delegado ÚNICO en elWorldsList (sin duplicados) ────
elWorldsList.addEventListener('click', async (e) => {
  const playBtn   = e.target.closest('.btn-play');
  const exportBtn = e.target.closest('.btn-export');
  const deleteBtn = e.target.closest('.btn-delete');

  if (playBtn) {
    const id = Number(playBtn.dataset.id);
    try {
      const data = await loadWorld(id);
      if (!data) return;

      currentWorldId   = id;
      currentWorldName = data.name;

      clearParticles(scene);
      clearMobs();

      const isV2 = data.version === 2 ||
        (typeof data.seed === 'number' && Number.isFinite(data.seed)) ||
        Array.isArray(data.deltas);
      currentWorldIsV1 = !isV2;

      if (isV2) {
        deserializeWorldV2(data);
      } else {
        deserializeWorldV2(data.blocks ?? []);
      }

      const gm = data.gamemode === 'survival' ? 'survival' : 'creative';
      setGamemode(gm);
      setGamemodeUI(gm);

      if (data.inventory) {
        loadInventorySnapshot(data.inventory);
      }

      if (typeof data.dayT === 'number' && Number.isFinite(data.dayT)) {
        environment.setDayT(data.dayT);
      }

      const pos = data.playerPos;
      if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y) && Number.isFinite(pos.z)) {
        player.position.set(pos.x, pos.y, pos.z);
        player.velocity.set(0, 0, 0);
        generateInitialChunks(pos.x, pos.z, 9);
        if (pos.y < -62) {
          spawnPlayerSafe();
        } else {
          controls.getObject().position.set(pos.x, pos.y + CONFIG.EYE_HEIGHT, pos.z);
        }
      } else {
        player.position.set(
          CONFIG.CHUNK_SIZE / 2 + 0.5,
          64,
          CONFIG.CHUNK_SIZE / 2 + 0.5,
        );
        player.velocity.set(0, 0, 0);
        generateInitialChunks(player.position.x, player.position.z, 9);
        spawnPlayerSafe();
      }

      player.isDead = false;

      const savePayload = currentWorldIsV1 ? (data.blocks ?? []) : buildWorldSaveData();
      await saveWorld(id, currentWorldName, savePayload);
    } catch (err) {
      console.error('[VibeCraft] Error al cargar mundo:', err);
      return;
    }
    launchWorld();
  }

  if (exportBtn) {
    const id = Number(exportBtn.dataset.id);
    try {
      const data = await loadWorld(id);
      if (!data) return;
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement('a');
      a.href     = url;
      a.download = `${data.name}.vibecraft`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('[VibeCraft] Error al exportar mundo:', err);
    }
  }

  if (deleteBtn) {
    const id   = Number(deleteBtn.dataset.id);
    const item = deleteBtn.closest('.world-item');
    item.style.opacity       = '0.4';
    item.style.pointerEvents = 'none';
    try {
      await deleteWorld(id);
      await renderWorldsList();
    } catch (err) {
      console.error('[VibeCraft] Error al borrar mundo:', err);
      item.style.opacity       = '';
      item.style.pointerEvents = '';
    }
  }
});

// ── btn-singleplayer ────────────────────────────────────────────
document.getElementById('btn-singleplayer').addEventListener('click', () => {
  elBtnCol.style.display   = 'none';
  elWorldMgr.style.display = 'flex';
  document.body.classList.add('wm-active');
  renderWorldsList();
});

// ── btn-world-back ──────────────────────────────────────────────
document.getElementById('btn-world-back').addEventListener('click', () => {
  elWorldMgr.style.display = 'none';
  elBtnCol.style.display   = 'flex';
  document.body.classList.remove('wm-active');
});

// ── btn-world-import (v1 y v2) ──────────────────────────────────
(function () {
  const btn = document.getElementById('btn-world-import');
  btn.disabled = false;
  btn.classList.remove('mc-btn--disabled');

  btn.addEventListener('click', () => {
    const input  = document.createElement('input');
    input.type   = 'file';
    input.accept = '.vibecraft';

    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = async (ev) => {
        try {
          const data = JSON.parse(ev.target.result);
          const isV2 = data.version === 2 ||
            (typeof data.seed === 'number' && Number.isFinite(data.seed)) ||
            Array.isArray(data.deltas);

          if (typeof data.name !== 'string' || (!isV2 && !Array.isArray(data.blocks))) {
            alert('Archivo .vibecraft inválido: faltan los campos esperados.');
            return;
          }

          const newId = Date.now();
          await saveWorld(newId, data.name, isV2 ? data : data.blocks);
          console.info(`[VibeCraft] Mundo "${data.name}" importado.`);

          elBtnCol.style.display   = 'none';
          elWorldMgr.style.display = 'flex';
          document.body.classList.add('wm-active');
          await renderWorldsList();
        } catch (err) {
          console.error('[VibeCraft] Error al importar .vibecraft:', err);
          alert('No se pudo leer el archivo. Asegúrate de que es un .vibecraft válido.');
        }
      };

      reader.readAsText(file);
    });

    input.click();
  });
})();

// ── btn-world-new (usa openCreateWorldModal de ui.js) ───────────
document.getElementById('btn-world-new').addEventListener('click', () => {
  openCreateWorldModal(async ({ name, gamemode, seed }) => {
    const cleanName = (name || '').trim() || 'Nuevo Mundo';
    const gm        = gamemode === 'survival' ? 'survival' : 'creative';
    const id        = Date.now();

    currentWorldId   = id;
    currentWorldName = cleanName;
    currentWorldIsV1 = false;

    clearParticles(scene);
    clearMobs();

    deserializeWorld([]);
    const actualSeed = (typeof seed === 'number' && Number.isFinite(seed))
      ? seed
      : Math.random();
    setNoiseSeed(actualSeed);
    resetChunks();

    setGamemode(gm);
    setGamemodeUI(gm);

    player.position.set(
      CONFIG.CHUNK_SIZE / 2 + 0.5,
      64,
      CONFIG.CHUNK_SIZE / 2 + 0.5,
    );
    player.velocity.set(0, 0, 0);

    generateInitialChunks(player.position.x, player.position.z, 9);
    spawnPlayerSafe();
    respawnPlayer(player.position.x, player.position.y, player.position.z);
    environment.setTime('noon');

    try {
      await saveWorld(id, cleanName, buildWorldSaveData());
    } catch (err) {
      console.error('[VibeCraft] Error al guardar mundo nuevo:', err);
    }
    launchWorld();
  });
});

// ── btn-quit ────────────────────────────────────────────────────
document.getElementById('btn-quit').addEventListener('click', () => {
  quitToMainMenu();
});

// ═══════════════════════════════════════════════════════════════
//  🌐  FLUJO MULTIJUGADOR
// ═══════════════════════════════════════════════════════════════

async function startMultiplayer() {
  const btn = document.getElementById('btn-multiplayer');
  const originalText = btn.textContent;
  btn.textContent = 'Conectando…';
  btn.disabled    = true;

  try {
    const { seed, dayT, worldDelta } = await initMultiplayer(scene, environment);

    environment.isServerSynced = true;
    if (typeof dayT === 'number' && Number.isFinite(dayT)) {
      environment.setDayT(dayT);
    }

    currentWorldId   = null;
    currentWorldName = 'Multiplayer';
    currentWorldIsV1 = false;

    clearParticles(scene);
    clearMobs();

    deserializeWorld([]);
    resetChunks();
    setNoiseSeed(seed);
    if (worldDelta) applyWorldDeltas(worldDelta);

    player.position.set(
      CONFIG.CHUNK_SIZE / 2 + 0.5,
      64,
      CONFIG.CHUNK_SIZE / 2 + 0.5,
    );
    player.velocity.set(0, 0, 0);

    generateInitialChunks(player.position.x, player.position.z, 9);
    spawnPlayerSafe();
    respawnPlayer(player.position.x, player.position.y, player.position.z);
    launchWorld();
  } catch (err) {
    console.error('[VibeCraft] Error de conexión multijugador:', err);
    alert('No se pudo conectar al servidor.\nAsegúrate de que server.js está corriendo en localhost:3000.');
    btn.textContent = originalText;
    btn.disabled    = false;
  }
}

document.getElementById('btn-multiplayer').addEventListener('click', () => {
  startMultiplayer();
});

// ═══════════════════════════════════════════════════════════════
//  ⚙️  DEV TOOLS: CONTROL DE TIEMPO (botones + atajos U/I/O/P)
// ═══════════════════════════════════════════════════════════════
{
  const devPanel   = document.getElementById('dev-tools');
  const devButtons = devPanel ? devPanel.querySelectorAll('.dev-btn') : [];

  function setActiveBtn(phase) {
    devButtons.forEach((b) => b.classList.toggle('active', b.dataset.phase === phase));
  }

  devPanel?.addEventListener('click', (e) => {
    e.stopPropagation();
    const btn = e.target.closest('.dev-btn');
    if (!btn) return;
    const phase = btn.dataset.phase;
    environment.setTime(phase);
    if (environment.isServerSynced) sendAdminTimeUpdate(environment.dayT);
    setActiveBtn(phase);
  });

  const KEY_PHASE_MAP = {
    KeyU: 'dawn',
    KeyI: 'noon',
    KeyO: 'dusk',
    KeyP: 'midnight',
  };

  document.addEventListener('keydown', (e) => {
    if (isMenuVisible) return;
    if (document.activeElement && document.activeElement.tagName === 'INPUT') return;
    const phase = KEY_PHASE_MAP[e.code];
    if (!phase) return;
    e.preventDefault();
    environment.setTime(phase);
    if (environment.isServerSynced) sendAdminTimeUpdate(environment.dayT);
    setActiveBtn(phase);
  });

  setActiveBtn('noon');
}

// ═══════════════════════════════════════════════════════════════
//  📐  RESIZE
// ═══════════════════════════════════════════════════════════════

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ═══════════════════════════════════════════════════════════════
//  ▶️  BUCLE DE ANIMACIÓN PRINCIPAL
// ═══════════════════════════════════════════════════════════════

const clock = new THREE.Clock();
let waterTimer = 0;
let smoothFps  = 60;

function animate() {
  requestAnimationFrame(animate);

  const rawDt = clock.getDelta();
  const dt    = Math.min(rawDt, 0.05);

  if (rawDt > 0.0001 && rawDt < 0.5) {
    smoothFps = smoothFps * 0.9 + (1 / rawDt) * 0.1;
  }

  if (isMenuVisible) {
    // ── MODO MENÚ: panorama 3D sobre terreno real ────────────────
    panoramaAngle += PANO_SPEED * dt;

    const px = PANO_CENTER.x + Math.cos(panoramaAngle) * PANO_RADIUS;
    const pz = PANO_CENTER.z + Math.sin(panoramaAngle) * PANO_RADIUS;

    const yawObj = controls.getObject();
    yawObj.position.set(px, PANO_CENTER.y, pz);
    yawObj.rotation.y = Math.atan2(PANO_CENTER.x - px, PANO_CENTER.z - pz);
    yawObj.rotation.z = 0;
    camera.rotation.x = PANO_PITCH;
    camera.rotation.z = 0;
  } else {
    // ── MODO JUEGO: pipeline completo ────────────────────────────
    if (controls.isLocked && !player.isDead) {
      updatePhysics(dt, camera, controls);
      updateChunks(player.position.x, player.position.z, player.position.y);
      updateRaycaster(camera, controls);
      updateInteraction(dt);
      sendUpdate(player.position, camera);
    }

    updateOtherPlayers(dt);
    updateMobs(dt, player.position, environment.dayT, (dmg) => damagePlayer(dmg, 'zombie'));
    updateParticles(dt, scene);
    checkLeafDecay();

    waterTimer += dt;
    if (waterTimer >= 0.2) {
      waterTimer -= 0.2;
      updateFluids();
    }

    updateHealthHungerUI(player);

    if (elUnderwaterOverlay) {
      elUnderwaterOverlay.classList.toggle('active', Boolean(player.isUnderwater));
    }

    updateHUD(player, blockMap, getTargetBlock(), {
      fps     : Math.round(smoothFps),
      biome   : getBiomeAt(Math.round(player.position.x), Math.round(player.position.z)),
      dayT    : environment.dayT,
      camera,
      mobCount: getMobCount(),
    });
  }

  environment.update(dt, camera, !isMenuVisible && player.isUnderwater);
  renderer.render(scene, camera);
}

animate();