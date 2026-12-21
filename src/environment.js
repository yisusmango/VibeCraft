// ═══════════════════════════════════════════════════════════════
//  src/environment.js
//  Responsabilidades:
//    • Ciclo de día y noche (paleta de colores para cielo, niebla,
//      ambientLight y sunLight interpolados con lerp)
//    • Sol, Luna y campo estelar nocturno (800 estrellas procedurales)
//      en un pivote que rota sobre el eje X y sigue al jugador
//    • Atmósfera submarina (transición suave de niebla y fondo azul)
//    • Nubes 3D voxel estilo Minecraft (InstancedMesh optimizado 2×2
//      con sombreado direccional por cara y wrap-around infinito)
//    • Control dinámico de distancia de niebla y sombras
// ═══════════════════════════════════════════════════════════════

import * as THREE from 'three';
import { CONFIG } from './config.js';
import * as Shaders from './shaders.js';

// ═══════════════════════════════════════════════════════════════
//  ⏱️  CONSTANTES DE TIEMPO
// ═══════════════════════════════════════════════════════════════
const DAY_DURATION = 1200; // 20 minutos reales por ciclo completo (1:1 Minecraft)

// ── Colores reutilizados para plateaus y atmósfera submarina ────
const _noonSky     = new THREE.Color(0x87CEEB);
const _noonFog     = new THREE.Color(0x87CEEB);
const _noonAmbient = new THREE.Color(0xffffff);
const _noonSun     = new THREE.Color(0xfffbe0);
const _noonCloud   = new THREE.Color(0xffffff);

const _nightSky     = new THREE.Color(0x080c18);
const _nightFog     = new THREE.Color(0x0a0f20);
const _nightAmbient = new THREE.Color(0x3a5588);
const _nightSun     = new THREE.Color(0x6688cc);
const _nightCloud   = new THREE.Color(0x242c44);

const _underwaterFogColor     = new THREE.Color(0x1a4d8f);
const _underwaterBgColor      = new THREE.Color(0x143d73);
const _underwaterAmbientColor = new THREE.Color(0x5a8fd4);

const UNDERWATER_FOG_NEAR = 1.5;
const UNDERWATER_FOG_FAR  = 22;

// Vectores reutilizables para evitar presión sobre el GC en update()
const _worldPos  = new THREE.Vector3();
const _sunWorld  = new THREE.Vector3();
const _moonWorld = new THREE.Vector3();
const _lightDir  = new THREE.Vector3();

// ─── Tabla de stops del ciclo día/noche (6 stops con plateaus) ──
const PHASE_ORDER = [
  // Stop 0 ─ AMANECER
  {
    t: 0.000,
    sky: new THREE.Color(0xffb347), fog: new THREE.Color(0xff9966),
    ambient: new THREE.Color(0xffa070), sun: new THREE.Color(0xffe0aa),
    sunIntensity: 0.45, ambientIntensity: 0.40,
    cloud: new THREE.Color(0xffbb88),
  },
  // Stop 1 ─ DÍA (plateau START)
  {
    t: 0.075,
    sky: _noonSky, fog: _noonFog, ambient: _noonAmbient, sun: _noonSun,
    sunIntensity: 0.90, ambientIntensity: 0.55,
    cloud: _noonCloud,
  },
  // Stop 2 ─ DÍA (plateau END)
  {
    t: 0.575,
    sky: _noonSky, fog: _noonFog, ambient: _noonAmbient, sun: _noonSun,
    sunIntensity: 0.90, ambientIntensity: 0.55,
    cloud: _noonCloud,
  },
  // Stop 3 ─ ATARDECER (pico naranja)
  {
    t: 0.613,
    sky: new THREE.Color(0xff6030), fog: new THREE.Color(0xff7755),
    ambient: new THREE.Color(0xff8844), sun: new THREE.Color(0xffaa55),
    sunIntensity: 0.35, ambientIntensity: 0.30,
    cloud: new THREE.Color(0xff9966),
  },
  // Stop 4 ─ NOCHE (plateau START)
  {
    t: 0.650,
    sky: _nightSky, fog: _nightFog, ambient: _nightAmbient, sun: _nightSun,
    sunIntensity: 0.28, ambientIntensity: 0.38,
    cloud: _nightCloud,
  },
  // Stop 5 ─ NOCHE (plateau END)
  {
    t: 0.925,
    sky: _nightSky, fog: _nightFog, ambient: _nightAmbient, sun: _nightSun,
    sunIntensity: 0.28, ambientIntensity: 0.38,
    cloud: _nightCloud,
  },
];

// ── Utilidad determinista para estrellas y fallback de nubes ────
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// ═══════════════════════════════════════════════════════════════
//  🌞  TEXTURA PIXEL-ART DEL SOL (estilo clásico Minecraft)
//  Cuadrado nítido con capas concéntricas y halo cuadrado sutil.
// ═══════════════════════════════════════════════════════════════
function makeSunTexture() {
  const size   = 32;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx    = canvas.getContext('2d');

  ctx.clearRect(0, 0, size, size);

  // Halo cuadrado suave exterior (estilo pixel-art sin bordes circulares borrosos)
  ctx.fillStyle = 'rgba(255, 215, 90, 0.12)';
  ctx.fillRect(2, 2, 28, 28);
  ctx.fillStyle = 'rgba(255, 225, 115, 0.24)';
  ctx.fillRect(5, 5, 22, 22);
  ctx.fillStyle = 'rgba(255, 238, 150, 0.45)';
  ctx.fillRect(7, 7, 18, 18);

  // Borde dorado cálido del cuadrado solar
  ctx.fillStyle = '#ffe98a';
  ctx.fillRect(9, 9, 14, 14);

  // Cuerpo crema brillante
  ctx.fillStyle = '#fff8cf';
  ctx.fillRect(10, 10, 12, 12);

  // Núcleo blanco puro
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(11, 11, 10, 10);

  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  if ('colorSpace' in tex) tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ═══════════════════════════════════════════════════════════════
//  🌕  TEXTURA PIXEL-ART DE LA LUNA (estilo clásico Minecraft)
//  Cuadrado gris-plateado nítido con cráteres pixelados y halo tenue.
// ═══════════════════════════════════════════════════════════════
function makeMoonTexture() {
  const size   = 32;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx    = canvas.getContext('2d');

  ctx.clearRect(0, 0, size, size);

  // Halo cuadrado frío luminoso para destacar entre las estrellas
  ctx.fillStyle = 'rgba(185, 210, 255, 0.16)';
  ctx.fillRect(2, 2, 28, 28);
  ctx.fillStyle = 'rgba(210, 228, 255, 0.32)';
  ctx.fillRect(5, 5, 22, 22);

  // Borde exterior luminoso de la luna
  ctx.fillStyle = '#dce6fa';
  ctx.fillRect(7, 7, 18, 18);

  // Superficie lunar principal brillante
  ctx.fillStyle = '#f2f6ff';
  ctx.fillRect(8, 8, 16, 16);

  // Brillos lunares blancos
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(9, 8, 7, 4);
  ctx.fillRect(16, 15, 6, 5);

  // Cráteres pixel-art (dos tonos para contraste nítido estilo Minecraft)
  ctx.fillStyle = '#c2cde4';
  ctx.fillRect(9, 13, 5, 5);
  ctx.fillRect(17, 10, 5, 4);
  ctx.fillRect(12, 19, 5, 4);
  ctx.fillRect(19, 20, 4, 3);

  ctx.fillStyle = '#9aa8c6';
  ctx.fillRect(10, 14, 3, 3);
  ctx.fillRect(18, 11, 3, 2);
  ctx.fillRect(13, 20, 3, 2);
  ctx.fillRect(20, 21, 2, 1);

  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  if ('colorSpace' in tex) tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ═══════════════════════════════════════════════════════════════
//  ☁️  GEOMETRÍA DE VÓXEL DE NUBE CON SOMBREADO DIRECCIONAL
//  Top = 1.0, Laterales N/S = 0.90, E/W = 0.84, Inferior = 0.74
//  Permite usar MeshBasicMaterial (0 coste de luz dinámica) con
//  el aspecto 3D clásico de las nubes de Minecraft.
// ═══════════════════════════════════════════════════════════════
function makeShadedCloudBoxGeometry() {
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const pos = geo.attributes.position;
  const nor = geo.attributes.normal;
  const colors = new Float32Array(pos.count * 3);

  for (let i = 0; i < pos.count; i++) {
    const ny = nor.getY(i);
    const nx = nor.getX(i);
    let shade = 0.90; // N/S
    if (ny > 0.5)       shade = 1.00; // Top
    else if (ny < -0.5) shade = 0.74; // Bottom
    else if (Math.abs(nx) > 0.5) shade = 0.84; // E/W

    colors[i * 3]     = shade;
    colors[i * 3 + 1] = shade;
    colors[i * 3 + 2] = shade;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

// ═══════════════════════════════════════════════════════════════
//  🌍  CLASE PRINCIPAL Environment
// ═══════════════════════════════════════════════════════════════

export class Environment {
  /**
   * @param {THREE.Scene}            scene        — Escena Three.js
   * @param {THREE.AmbientLight}     ambientLight — Luz ambiental global
   * @param {THREE.DirectionalLight} sunLight     — Luz solar/direccional
   */
  constructor(scene, ambientLight, sunLight) {
    this._scene   = scene;
    this._ambient = ambientLight;
    this._sun     = sunLight;

    // Reloj interno: 0 → 1 en DAY_DURATION segundos
    this._dayT = 0.02; // empieza en el amanecer

    // Sincronización con servidor (multijugador)
    this.isServerSynced = false;

    // Sombras dinámicas
    this._shadowsEnabled = !!sunLight.castShadow;

    // Distancia de niebla normal (se actualiza vía setRenderDistance)
    this._baseFogNear = CONFIG.RENDER_DISTANCE * CONFIG.CHUNK_SIZE * 0.65;
    this._baseFogFar  = CONFIG.RENDER_DISTANCE * CONFIG.CHUNK_SIZE * 0.96;

    // Mezcla suave de atmósfera submarina [0 = aire, 1 = bajo el agua]
    this._underwaterBlend = 0;

    // Colores interpolados reutilizables (evita GC por frame)
    this._curSky       = new THREE.Color();
    this._curFog       = new THREE.Color();
    this._curAmbient   = new THREE.Color();
    this._curSun       = new THREE.Color();
    this._curCloud     = new THREE.Color();
    this._finalSky     = new THREE.Color();
    this._finalFog     = new THREE.Color();
    this._finalAmbient = new THREE.Color();

    // Estado de las nubes (async)
    this._cloudGroup   = null;
    this._cloudMatRef  = null;
    this._cloudWindX   = 0;
    this._cloudMapSize = 768;
    this._cloudY       = 64;

    // Campo de estrellas y domo atmosférico GLSL
    this._starsPoints    = null;
    this._starsMat       = null;
    this._shadersEnabled = true;
    this._sunDir         = new THREE.Vector3(0, 1, 0);
    this._skyDome        = Shaders.createSkyDome();
    scene.add(this._skyDome);

    this.setRenderDistance(CONFIG.RENDER_DISTANCE);

    this._buildCelestials(scene);
    this._buildStarfield();
    this._buildClouds(scene);
  }

  // ─────────────────────────────────────────────────────────────
  //  🔨  CONSTRUCCIÓN — Sol, Luna, Estrellas y Nubes
  // ─────────────────────────────────────────────────────────────

  _buildCelestials(scene) {
    this._pivot = new THREE.Object3D();
    scene.add(this._pivot);

    const CELESTIAL_DIST = 240;

    // ── Sol ──────────────────────────────────────────────────────
    const sunGeo = new THREE.PlaneGeometry(44, 44);
    const sunMat = new THREE.MeshBasicMaterial({
      map:         makeSunTexture(),
      transparent: true,
      fog:         false,
      depthWrite:  false,
      blending:    THREE.AdditiveBlending,
      side:        THREE.DoubleSide,
    });
    this._sunMesh = new THREE.Mesh(sunGeo, sunMat);
    this._sunMesh.position.set(0, 0, -CELESTIAL_DIST);
    this._pivot.add(this._sunMesh);

    // ── Luna ─────────────────────────────────────────────────────
    const moonGeo = new THREE.PlaneGeometry(40, 40);
    const moonMat = new THREE.MeshBasicMaterial({
      map:         makeMoonTexture(),
      transparent: true,
      fog:         false,
      depthWrite:  false,
      blending:    THREE.NormalBlending,
      side:        THREE.DoubleSide,
    });
    this._moonMesh = new THREE.Mesh(moonGeo, moonMat);
    this._moonMesh.position.set(0, 0, CELESTIAL_DIST);
    this._pivot.add(this._moonMesh);
  }

  _buildStarfield() {
    const STAR_COUNT = 800;
    const RADIUS     = 260; // ligeramente detrás del sol/luna (240), dentro de camera.far (450)
    const rng        = mulberry32(133742);

    const positions = new Float32Array(STAR_COUNT * 3);
    const colors    = new Float32Array(STAR_COUNT * 3);

    for (let i = 0; i < STAR_COUNT; i++) {
      // Distribución uniforme sobre la esfera celeste
      const u     = rng();
      const v     = rng();
      const theta = 2 * Math.PI * u;
      const phi   = Math.acos(2 * v - 1);

      const sinPhi = Math.sin(phi);
      positions[i * 3]     = RADIUS * sinPhi * Math.cos(theta);
      positions[i * 3 + 1] = RADIUS * Math.cos(phi);
      positions[i * 3 + 2] = RADIUS * sinPhi * Math.sin(theta);

      // Tono crisp blanco / azul pálido con brillo variado
      const brightness = 0.55 + rng() * 0.45;
      const tint       = rng();
      let r = 1.0, g = 1.0, b = 1.0;
      if (tint < 0.45) {
        // Azul pálido
        r = 0.80;
        g = 0.89;
        b = 1.00;
      } else if (tint < 0.60) {
        // Blanco cálido sutil
        r = 1.00;
        g = 0.96;
        b = 0.88;
      }

      colors[i * 3]     = r * brightness;
      colors[i * 3 + 1] = g * brightness;
      colors[i * 3 + 2] = b * brightness;
    }

    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const starMat = new THREE.PointsMaterial({
      size:            2.2,
      sizeAttenuation: false, // píxeles cuadrados nítidos estilo Minecraft
      vertexColors:    true,
      transparent:     true,
      opacity:         0.0,
      fog:             false,
      depthWrite:      false,
      blending:        THREE.AdditiveBlending,
    });

    this._starsPoints = new THREE.Points(starGeo, starMat);
    this._starsPoints.frustumCulled = false;
    this._starsPoints.visible = false;
    this._starsMat = starMat;

    // Adjuntar al pivote celeste para que roten con la bóveda nocturna
    this._pivot.add(this._starsPoints);
  }

  _buildClouds(scene) {
    // ── Nubes 3D voxel optimizadas — Grid 2×2 con stride 8 ────────
    //  STRIDE = 8 sobre 512×512 → 64×64 muestras (4× menos vóxeles)
    //  VOXEL_SIZE = 12, VOXEL_H = 4 (proporción clásica plana Minecraft)
    //  MAP_WORLD_SIZE = 64 × 12 = 768 unidades
    //  Grid 2×2 (4 tiles) en lugar de 3×3 (9 tiles) → ~9× menos triángulos
    //  Con floor-snapping el jugador siempre queda ≥384 u de cualquier borde.
    const STRIDE         = 8;
    const VOXEL_SIZE     = 12;
    const VOXEL_H        = 4;
    const CLOUD_Y        = 64;
    const IMG_SIZE       = 512;
    const SAMPLES        = IMG_SIZE / STRIDE;       // 64
    const MAP_WORLD_SIZE = SAMPLES * VOXEL_SIZE;    // 768

    const cloudMat = new THREE.MeshBasicMaterial({
      color:        0xffffff,
      vertexColors: true,
      transparent:  true,
      opacity:      0.84,
      fog:          true,
      depthWrite:   false,
      side:         THREE.FrontSide,
    });

    const buildFromPositions = (positions) => {
      if (positions.length === 0) return;

      const cloudGeo  = makeShadedCloudBoxGeometry();
      const cloudMesh = new THREE.InstancedMesh(cloudGeo, cloudMat, positions.length);

      const dummy = new THREE.Object3D();
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(VOXEL_SIZE, VOXEL_H, VOXEL_SIZE);

      for (let i = 0; i < positions.length; i++) {
        dummy.position.set(positions[i].x, 0, positions[i].z);
        dummy.updateMatrix();
        cloudMesh.setMatrixAt(i, dummy.matrix);
      }
      cloudMesh.instanceMatrix.needsUpdate = true;

      // Grid 2×2: offsets (0,0), (M,0), (0,M), (M,M)
      const cloudGroup = new THREE.Group();
      cloudGroup.position.y = CLOUD_Y;

      for (let dx = 0; dx <= 1; dx++) {
        for (let dz = 0; dz <= 1; dz++) {
          const chunk = cloudMesh.clone();
          chunk.frustumCulled = false;
          chunk.position.set(dx * MAP_WORLD_SIZE, 0, dz * MAP_WORLD_SIZE);
          cloudGroup.add(chunk);
        }
      }

      scene.add(cloudGroup);

      this._cloudGroup   = cloudGroup;
      this._cloudMatRef  = cloudMat;
      this._cloudMapSize = MAP_WORLD_SIZE;
      this._cloudY       = CLOUD_Y;

      cloudMat.color.copy(this._curCloud);
    };

    const img = new Image();
    img.crossOrigin = 'anonymous';

    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = IMG_SIZE;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, IMG_SIZE, IMG_SIZE);
      const { data } = ctx.getImageData(0, 0, IMG_SIZE, IMG_SIZE);

      const positions = [];
      for (let row = 0; row < IMG_SIZE; row += STRIDE) {
        for (let col = 0; col < IMG_SIZE; col += STRIDE) {
          const r = data[(row * IMG_SIZE + col) * 4];
          if (r > 127) {
            const colIdx = col / STRIDE;
            const rowIdx = row / STRIDE;
            positions.push({
              x: (colIdx - SAMPLES / 2) * VOXEL_SIZE,
              z: (rowIdx - SAMPLES / 2) * VOXEL_SIZE,
            });
          }
        }
      }

      if (positions.length === 0) {
        console.warn('[VibeCraft] clouds.png no produjo ningún vóxel blanco.');
        return;
      }

      buildFromPositions(positions);
      console.info(`[VibeCraft] Nubes cargadas: ${positions.length} vóxeles × 4 tiles (optimizado).`);
    };

    img.onerror = () => {
      // Fallback procedural determinista si clouds.png no carga
      const rng = mulberry32(90210);
      const positions = [];
      for (let row = 0; row < SAMPLES; row += 2) {
        for (let col = 0; col < SAMPLES; col += 2) {
          if (rng() > 0.78) {
            const w = 1 + Math.floor(rng() * 3);
            const h = 1 + Math.floor(rng() * 2);
            for (let dr = 0; dr < h; dr++) {
              for (let dc = 0; dc < w; dc++) {
                const c = (col + dc) % SAMPLES;
                const r = (row + dr) % SAMPLES;
                positions.push({
                  x: (c - SAMPLES / 2) * VOXEL_SIZE,
                  z: (r - SAMPLES / 2) * VOXEL_SIZE,
                });
              }
            }
          }
        }
      }
      buildFromPositions(positions);
      console.warn('[VibeCraft] clouds.png no disponible — usando nubes procedurales.');
    };

    img.src = './clouds.png';
  }

  // ─────────────────────────────────────────────────────────────
  //  ⚙️  CONFIGURACIÓN DINÁMICA — Sombras y Distancia de Render
  // ─────────────────────────────────────────────────────────────

  /**
   * Activa o desactiva la proyección de sombras del sol/luna.
   * @param {boolean} enabled
   */
  setShadowsEnabled(enabled) {
    this._shadowsEnabled = !!enabled;
    if (this._sun) {
      this._sun.castShadow = this._shadowsEnabled;
    }
  }

  /**
   * Activa o desactiva los shaders GLSL y el domo atmosférico.
   * @param {boolean} enabled
   */
  setShadersEnabled(enabled) {
    this._shadersEnabled = !!enabled;
    if (this._skyDome) {
      this._skyDome.visible = this._shadersEnabled;
    }
    Shaders.updateShaders(0, this._sunDir, this._dayT, this._underwaterBlend, this._shadersEnabled);
    this._applyAtmosphereAndFog();
  }

  /**
   * Devuelve el vector unitario de dirección hacia el astro dominante (sol/luna).
   * @returns {THREE.Vector3}
   */
  getSunDirection() {
    return this._sunDir;
  }

  /**
   * Recalcula dinámicamente la niebla (near/far) según la distancia de render en chunks (2..12+).
   * Garantiza siempre fogNear < fogFar sin envolver terreno cercano ni nubes cenitales.
   * @param {number} chunks — Radio de render en chunks (p.ej. 2..12)
   */
  setRenderDistance(chunks) {
    const safeChunks  = Math.max(2, Math.min(24, Number(chunks) || CONFIG.RENDER_DISTANCE));
    const drawDist    = safeChunks * CONFIG.CHUNK_SIZE;
    this._baseFogNear = drawDist * 0.65;
    this._baseFogFar  = Math.max(this._baseFogNear + 4, drawDist * 0.96);

    if (this._scene.fog) {
      const uw = this._underwaterBlend;
      const near = this._baseFogNear + (UNDERWATER_FOG_NEAR - this._baseFogNear) * uw;
      const far  = this._baseFogFar  + (UNDERWATER_FOG_FAR  - this._baseFogFar)  * uw;
      this._scene.fog.near = near;
      this._scene.fog.far  = Math.max(near + 2, far);
    }
  }

  /**
   * Aplica colores de cielo, niebla (igualados al horizonte del SkyDome GLSL
   * cuando shaders están activos), distancias near/far y luz ambiental.
   */
  _applyAtmosphereAndFog() {
    const uw = this._underwaterBlend;

    if (this._shadersEnabled && typeof Shaders.getSkyHorizonColor === 'function') {
      Shaders.getSkyHorizonColor(this._finalFog);
      if (this._scene.background && this._scene.background.isColor) {
        this._scene.background.copy(this._finalFog);
      }
      if (this._scene.fog) {
        this._scene.fog.color.copy(this._finalFog);
      }
    } else if (uw > 0) {
      this._finalSky.copy(this._curSky).lerp(_underwaterBgColor, uw);
      this._finalFog.copy(this._curFog).lerp(_underwaterFogColor, uw);
      if (this._scene.background && this._scene.background.isColor) {
        this._scene.background.copy(this._finalSky);
      }
      if (this._scene.fog) {
        this._scene.fog.color.copy(this._finalFog);
      }
    } else {
      if (this._scene.background && this._scene.background.isColor) {
        this._scene.background.copy(this._curSky);
      }
      if (this._scene.fog) {
        this._scene.fog.color.copy(this._curFog);
      }
    }

    if (this._scene.fog) {
      const near = this._baseFogNear + (UNDERWATER_FOG_NEAR - this._baseFogNear) * uw;
      const far  = this._baseFogFar  + (UNDERWATER_FOG_FAR  - this._baseFogFar)  * uw;
      this._scene.fog.near = near;
      this._scene.fog.far  = Math.max(near + 2, far);
    }

    if (uw > 0) {
      this._finalAmbient.copy(this._curAmbient).lerp(_underwaterAmbientColor, uw);
      this._ambient.color.copy(this._finalAmbient);
    } else {
      this._ambient.color.copy(this._curAmbient);
    }
  }

  // ─────────────────────────────────────────────────────────────
  //  ✨  OPACIDAD DEL CAMPO ESTELAR
  //  Fade-in suave al anochecer (0.60 → 0.66), lleno de noche,
  //  fade-out suave al amanecer (0.94 → 1.06, continuo en 0/1).
  // ─────────────────────────────────────────────────────────────
  _computeStarOpacity(t) {
    if (t >= 0.60 && t < 0.66) {
      return smoothstep(0.60, 0.66, t);
    }
    if (t >= 0.66 && t <= 0.94) {
      return 1.0;
    }
    if (t > 0.94) {
      return 1.0 - smoothstep(0.94, 1.06, t);
    }
    if (t < 0.06) {
      return 1.0 - smoothstep(0.94, 1.06, t + 1.0);
    }
    return 0.0;
  }

  _updateStarfield() {
    if (!this._starsPoints || !this._starsMat) return;
    const baseOpacity = this._computeStarOpacity(this._dayT);
    const finalOpacity = baseOpacity * (1.0 - this._underwaterBlend);
    this._starsMat.opacity = finalOpacity;
    this._starsPoints.visible = finalOpacity > 0.005;
  }

  // ─────────────────────────────────────────────────────────────
  //  🔄  ACTUALIZACIÓN — llamar cada frame desde animate()
  //  @param {number}       dt           — Delta time en segundos
  //  @param {THREE.Camera} camera       — Cámara principal
  //  @param {boolean}      isUnderwater — True si los ojos están bajo el agua
  // ─────────────────────────────────────────────────────────────
  update(dt, camera, isUnderwater = false) {
    // 1. Avanzar reloj local siempre para sombras y cielo fluidos
    this._dayT = (this._dayT + dt / DAY_DURATION) % 1.0;

    // 2. Interpolar colores e intensidades del ciclo día/noche
    this._interpolatePhase();

    // 3. Transición suave de atmósfera submarina
    const targetUW = isUnderwater ? 1.0 : 0.0;
    const rate     = isUnderwater ? 14.0 : 10.0;
    const factor   = 1.0 - Math.exp(-rate * Math.max(0, dt));
    this._underwaterBlend += (targetUW - this._underwaterBlend) * factor;
    if (Math.abs(targetUW - this._underwaterBlend) < 0.002) {
      this._underwaterBlend = targetUW;
    }

    this._sun.color.copy(this._curSun);

    // 4. Actualizar opacidad de estrellas
    this._updateStarfield();

    // 5. Rotar pivote celeste y seguir posición mundial de la cámara
    this._pivot.rotation.x = this._dayTToSunAngle(this._dayT);

    camera.getWorldPosition(_worldPos);
    const camPos = _worldPos;
    this._pivot.position.copy(camPos);
    if (this._skyDome) {
      this._skyDome.position.copy(camPos);
    }

    // 6. Billboarding de Sol y Luna hacia la cámara
    this._sunMesh.lookAt(camPos);
    this._moonMesh.lookAt(camPos);

    // 7. Mover capa de nubes con viento — floor-snapping sobre grid 2×2
    if (this._cloudGroup) {
      this._cloudWindX += 0.264 * dt;
      const tileX = Math.floor((camPos.x - this._cloudWindX) / this._cloudMapSize);
      const tileZ = Math.floor(camPos.z / this._cloudMapSize);
      this._cloudGroup.position.x = this._cloudWindX + tileX * this._cloudMapSize;
      this._cloudGroup.position.z = tileZ * this._cloudMapSize;
    }

    // 8. Actualizar Luz Direccional y sombras dinámicas alrededor del jugador
    this._sunMesh.getWorldPosition(_sunWorld);
    this._moonMesh.getWorldPosition(_moonWorld);
    const activeAstro = _sunWorld.y > _moonWorld.y ? _sunWorld : _moonWorld;
    _lightDir.subVectors(activeAstro, camPos).normalize();
    this._sunDir.copy(_lightDir);
    this._sun.position.copy(camPos).addScaledVector(_lightDir, 100);
    this._sun.target.position.copy(camPos);
    if (this._shadowsEnabled) {
      this._sun.shadow.camera.updateProjectionMatrix();
    }

    // 9. Sincronizar uniforms GLSL primero para que getSkyHorizonColor() lea el frame exacto
    Shaders.updateShaders(dt, this._sunDir, this._dayT, this._underwaterBlend, this._shadersEnabled);

    // 10. Aplicar cielo, niebla (igualada al horizonte del SkyDome) y luz ambiental
    this._applyAtmosphereAndFog();
  }

  // ─────────────────────────────────────────────────────────────
  //  ☀️  _dayTToSunAngle(t) — mapeo asimétrico dayT → ángulo pivote
  // ─────────────────────────────────────────────────────────────
  _dayTToSunAngle(t) {
    const PI = Math.PI;
    const K = [
      [0.0375, 0       ], // dawn center  — sol en horizonte E
      [0.325,  PI / 2  ], // noon center  — sol en cénit
      [0.6125, PI      ], // dusk center  — sol en horizonte O
      [0.7875, PI * 1.5], // midnight ctr — luna en cénit
      [1.0375, PI * 2  ], // dawn+1 cycle — cierra el ciclo
    ];

    const tN = t < K[0][0] ? t + 1.0 : t;

    for (let i = 0; i < K.length - 1; i++) {
      const [t0, a0] = K[i];
      const [t1, a1] = K[i + 1];
      if (tN >= t0 && tN < t1) {
        return a0 + ((tN - t0) / (t1 - t0)) * (a1 - a0);
      }
    }
    return 0;
  }

  // ─────────────────────────────────────────────────────────────
  //  🌈  INTERPOLACIÓN DE FASES
  // ─────────────────────────────────────────────────────────────
  _interpolatePhase() {
    const t   = this._dayT;
    const len = PHASE_ORDER.length;

    let idx = 0;
    for (let i = 0; i < len; i++) {
      if (t >= PHASE_ORDER[i].t) idx = i;
    }

    const phaseA = PHASE_ORDER[idx];
    const phaseB = PHASE_ORDER[(idx + 1) % len];

    const tA = phaseA.t;
    const tB = phaseB.t < tA ? phaseB.t + 1.0 : phaseB.t;
    const alpha = tB > tA ? (t - tA) / (tB - tA) : 0;

    this._curSky    .copy(phaseA.sky    ).lerp(phaseB.sky,     alpha);
    this._curFog    .copy(phaseA.fog    ).lerp(phaseB.fog,     alpha);
    this._curAmbient.copy(phaseA.ambient).lerp(phaseB.ambient, alpha);
    this._curSun    .copy(phaseA.sun    ).lerp(phaseB.sun,     alpha);
    this._curCloud  .copy(phaseA.cloud  ).lerp(phaseB.cloud,   alpha);

    if (this._cloudMatRef) {
      this._cloudMatRef.color.copy(this._curCloud);
      this._cloudMatRef.opacity = 0.84;
    }

    this._ambient.intensity = phaseA.ambientIntensity +
      (phaseB.ambientIntensity - phaseA.ambientIntensity) * alpha;
    this._sun.intensity = phaseA.sunIntensity +
      (phaseB.sunIntensity - phaseA.sunIntensity) * alpha;
  }

  // ─────────────────────────────────────────────────────────────
  //  📡  setDayT(t) — corrección externa del reloj (servidor)
  // ─────────────────────────────────────────────────────────────
  setDayT(t) {
    if (typeof t !== 'number' || !isFinite(t)) return;
    this._dayT = ((t % 1.0) + 1.0) % 1.0;
  }

  // ─────────────────────────────────────────────────────────────
  //  ⏱️  setTime(phase) — salto inmediato al centro visual de fase
  // ─────────────────────────────────────────────────────────────
  setTime(phase) {
    const MAP = {
      dawn:     0.02,
      noon:     0.325,
      dusk:     0.613,
      midnight: 0.788,
    };

    if (phase in MAP) {
      this._dayT = MAP[phase];
      this._interpolatePhase();
      this._updateStarfield();

      this._sun.color.copy(this._curSun);
      this._pivot.rotation.x = this._dayTToSunAngle(this._dayT);
      Shaders.updateShaders(0, this._sunDir, this._dayT, this._underwaterBlend, this._shadersEnabled);
      this._applyAtmosphereAndFog();
    }
  }

  // ─────────────────────────────────────────────────────────────
  //  📡  Getter: hora del día normalizada [0, 1)
  // ─────────────────────────────────────────────────────────────
  get dayT() { return this._dayT; }
}