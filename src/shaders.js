// ═══════════════════════════════════════════════════════════════
//  src/shaders.js  —  VibeCraft · BSL / Complementary-Inspired GLSL Shaders
//  ─────────────────────────────────────────────────────────────
//  High-FPS WebGL1 / WebGL2 shaders for Three.js r158:
//    • SHADER_UNIFORMS          — Shared uniform table (zero per-frame alloc)
//    • updateShaders            — Smooth time, sun, day/sunset, underwater sync
//    • applyWaterShader         — Multi-wave ripples, caustics, Fresnel & sun glint
//    • applyFoliageShader       — Organic wind sway for leaves, grass & flowers
//    • applyTerrainShader       — Golden dawn/dusk warmth, cool shadows & vibrancy
//    • createSkyDome            — Atmospheric sky gradient + glowing sun halo
//    • configureRendererShaders — ACES Filmic tone mapping toggle
// ═══════════════════════════════════════════════════════════════

import * as THREE from 'three';

// ═══════════════════════════════════════════════════════════════
//  1. SHARED UNIFORMS
// ═══════════════════════════════════════════════════════════════

export const SHADER_UNIFORMS = {
  uTime:           { value: 0 },
  uSunDir:         { value: new THREE.Vector3(0.3, 0.8, 0.2).normalize() },
  uDayFactor:      { value: 1.0 },
  uSunsetFactor:   { value: 0.0 },
  uUnderwater:     { value: 0.0 },
  uShadersEnabled: { value: 1.0 },
  uHorizonColor:   { value: new THREE.Color(0.448, 0.768, 0.978) },
};

// ── Linear-sRGB horizon palette (shared by getSkyHorizonColor & SkyDome) ──
const _HORIZON_DAY         = new THREE.Color(0.448, 0.768, 0.978); // sRGB ~(0.70, 0.89, 0.99)
const _HORIZON_NIGHT       = new THREE.Color(0.005, 0.011, 0.036); // sRGB ~(0.065, 0.105, 0.21)
const _HORIZON_SUNSET      = new THREE.Color(0.956, 0.215, 0.038); // sRGB ~(0.98, 0.50, 0.22)
const _HORIZON_UNDERWATER  = new THREE.Color(0.009, 0.063, 0.231); // sRGB ~(0.09, 0.28, 0.52)

const _FLAT_DAY            = new THREE.Color(0.242, 0.617, 0.831); // #87CEEB linear
const _FLAT_NIGHT          = new THREE.Color(0.002, 0.004, 0.009); // #080c18 linear
const _FLAT_SUNSET         = new THREE.Color(1.000, 0.195, 0.051); // warm orange linear
const _FLAT_UNDERWATER     = new THREE.Color(0.007, 0.047, 0.171); // #143d73 linear

/**
 * Computes the exact linear-sRGB sky horizon color matching createSkyDome()
 * for the current day/sunset/night/underwater/enabled shader state.
 * Copy this into scene.fog.color (and scene.background) so distant chunks
 * dissolve invisibly into the sky horizon at all times of day & render distances.
 *
 * @param {THREE.Color} [targetColor] — Optional color to write into (avoids allocation)
 * @returns {THREE.Color}
 */
export function getSkyHorizonColor(targetColor = new THREE.Color()) {
  const day    = clamp01(SHADER_UNIFORMS.uDayFactor.value);
  const sunset = clamp01(SHADER_UNIFORMS.uSunsetFactor.value);
  const uw     = clamp01(SHADER_UNIFORMS.uUnderwater.value);
  const on     = SHADER_UNIFORMS.uShadersEnabled.value >= 0.5;

  if (on) {
    targetColor.copy(_HORIZON_NIGHT).lerp(_HORIZON_DAY, day);
    targetColor.lerp(_HORIZON_SUNSET, clamp01(sunset * 0.82));
    targetColor.lerp(_HORIZON_UNDERWATER, uw);
  } else {
    targetColor.copy(_FLAT_NIGHT).lerp(_FLAT_DAY, day);
    targetColor.lerp(_FLAT_SUNSET, clamp01(sunset * 0.70));
    targetColor.lerp(_FLAT_UNDERWATER, uw);
  }

  return targetColor;
}

// ── Internal helpers ────────────────────────────────────────────

function clamp01(x) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Computes dayFactor (1 = full day, 0 = full night) and sunsetFactor
 * (peaks at dawn and dusk) matching VibeCraft's environment.js dayT cycle:
 *   dawn ~ 0.000..0.075, day ~ 0.075..0.575, dusk ~ 0.575..0.650, night ~ 0.650..0.925
 */
function computeCycleFactors(dayT, sunY) {
  if (typeof dayT === 'number' && Number.isFinite(dayT)) {
    const t = ((dayT % 1) + 1) % 1;

    // Day factor: 1 during day plateau, 0 during night plateau, smooth dawn/dusk ramps
    let dayFactor = 0.0;
    if (t >= 0.075 && t <= 0.575) {
      dayFactor = 1.0;
    } else if (t > 0.575 && t < 0.655) {
      dayFactor = 1.0 - smoothstep(0.575, 0.655, t);
    } else if (t >= 0.655 && t <= 0.945) {
      dayFactor = 0.0;
    } else {
      // Wraps smoothly across 0.945 -> 1.000 -> 0.075
      const tWrap = t < 0.5 ? t + 1.0 : t;
      dayFactor = smoothstep(0.945, 1.075, tWrap);
    }

    // Sunset / dawn factor: smooth Gaussian-like peaks centered at dawn (0.015) and dusk (0.6125)
    let dawnDist = Math.abs(t - 0.015);
    if (dawnDist > 0.5) dawnDist = 1.0 - dawnDist;
    const dawnPeak = Math.exp(-Math.pow(dawnDist / 0.048, 2));

    const duskDist = Math.abs(t - 0.6125);
    const duskPeak = Math.exp(-Math.pow(duskDist / 0.042, 2));

    const sunsetFactor = clamp01(Math.max(dawnPeak, duskPeak));
    return { dayFactor, sunsetFactor };
  }

  // Fallback from sun elevation if dayT is not provided
  const sy = Number.isFinite(sunY) ? sunY : 0.8;
  const dayFactor = smoothstep(-0.12, 0.24, sy);
  const sunsetFactor = clamp01(Math.exp(-Math.pow((sy - 0.06) / 0.16, 2)));
  return { dayFactor, sunsetFactor };
}

function attachSharedUniforms(shader) {
  shader.uniforms.uTime           = SHADER_UNIFORMS.uTime;
  shader.uniforms.uSunDir         = SHADER_UNIFORMS.uSunDir;
  shader.uniforms.uDayFactor      = SHADER_UNIFORMS.uDayFactor;
  shader.uniforms.uSunsetFactor   = SHADER_UNIFORMS.uSunsetFactor;
  shader.uniforms.uUnderwater     = SHADER_UNIFORMS.uUnderwater;
  shader.uniforms.uShadersEnabled = SHADER_UNIFORMS.uShadersEnabled;
  shader.uniforms.uHorizonColor   = SHADER_UNIFORMS.uHorizonColor;
}

// ═══════════════════════════════════════════════════════════════
//  2. PER-FRAME UNIFORM UPDATE
// ═══════════════════════════════════════════════════════════════

/**
 * Advances shader clock and smoothly updates lighting/atmosphere uniforms.
 *
 * @param {number}        dt           — Delta time in seconds
 * @param {THREE.Vector3} [sunDir]     — Direction toward active sun/moon
 * @param {number}        [dayT]       — Normalized time of day [0, 1)
 * @param {boolean|number}[isUnderwater=false] — True (or 0..1 blend) when eyes are submerged
 * @param {boolean}       [enabled=true]       — Master shader toggle
 */
export function updateShaders(dt, sunDir, dayT, isUnderwater = false, enabled = true) {
  const safeDt = (typeof dt === 'number' && Number.isFinite(dt) && dt > 0)
    ? Math.min(dt, 0.25)
    : 0;

  SHADER_UNIFORMS.uTime.value += safeDt;

  if (sunDir && typeof sunDir.x === 'number' && typeof sunDir.y === 'number' && typeof sunDir.z === 'number') {
    const lenSq = sunDir.x * sunDir.x + sunDir.y * sunDir.y + sunDir.z * sunDir.z;
    if (lenSq > 1e-6) {
      SHADER_UNIFORMS.uSunDir.value.set(sunDir.x, sunDir.y, sunDir.z).normalize();
    }
  }

  const { dayFactor, sunsetFactor } = computeCycleFactors(dayT, SHADER_UNIFORMS.uSunDir.value.y);

  // Smooth interpolation (snaps immediately on large jumps like /time set or dt === 0)
  const blend = safeDt > 0 ? (1.0 - Math.exp(-8.0 * safeDt)) : 1.0;

  if (Math.abs(dayFactor - SHADER_UNIFORMS.uDayFactor.value) > 0.35) {
    SHADER_UNIFORMS.uDayFactor.value = dayFactor;
  } else {
    SHADER_UNIFORMS.uDayFactor.value += (dayFactor - SHADER_UNIFORMS.uDayFactor.value) * blend;
  }

  if (Math.abs(sunsetFactor - SHADER_UNIFORMS.uSunsetFactor.value) > 0.35) {
    SHADER_UNIFORMS.uSunsetFactor.value = sunsetFactor;
  } else {
    SHADER_UNIFORMS.uSunsetFactor.value += (sunsetFactor - SHADER_UNIFORMS.uSunsetFactor.value) * blend;
  }

  const targetUW = typeof isUnderwater === 'number'
    ? clamp01(isUnderwater)
    : (isUnderwater ? 1.0 : 0.0);
  const uwBlend = safeDt > 0 ? (1.0 - Math.exp(-12.0 * safeDt)) : 1.0;
  SHADER_UNIFORMS.uUnderwater.value += (targetUW - SHADER_UNIFORMS.uUnderwater.value) * uwBlend;
  if (Math.abs(targetUW - SHADER_UNIFORMS.uUnderwater.value) < 0.002) {
    SHADER_UNIFORMS.uUnderwater.value = targetUW;
  }

  SHADER_UNIFORMS.uShadersEnabled.value = enabled ? 1.0 : 0.0;
  getSkyHorizonColor(SHADER_UNIFORMS.uHorizonColor.value);
}

// ═══════════════════════════════════════════════════════════════
//  3. WATER SHADER (MeshLambertMaterial.onBeforeCompile)
//     Multi-wave vertex ripple, animated caustic shimmer,
//     Fresnel sky reflection & crisp sun/moon specular glint.
// ═══════════════════════════════════════════════════════════════

/**
 * Enhances a Three.js r158 MeshLambertMaterial for animated water rendering.
 * Safe to call multiple times (idempotent).
 *
 * @param {THREE.Material} material
 * @returns {THREE.Material}
 */
export function applyWaterShader(material) {
  if (!material || material.userData._vcWaterShader) return material;
  material.userData._vcWaterShader = true;

  const prevCompile = material.onBeforeCompile;
  material.customProgramCacheKey = () => 'vc_water_shader_v1';

  material.onBeforeCompile = (shader, renderer) => {
    if (typeof prevCompile === 'function') prevCompile(shader, renderer);
    attachSharedUniforms(shader);

    // ── Vertex Shader ───────────────────────────────────────────
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTime;
uniform float uShadersEnabled;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying float vWaveHeight;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vec4 vcWaterWPos = modelMatrix * vec4( transformed, 1.0 );
float vcWaterOn = step( 0.5, uShadersEnabled );
float vcW1 = sin( vcWaterWPos.x * 1.35 + uTime * 2.10 + vcWaterWPos.z * 0.45 );
float vcW2 = cos( vcWaterWPos.z * 1.65 - uTime * 1.75 + vcWaterWPos.x * 0.55 );
float vcW3 = sin( ( vcWaterWPos.x - vcWaterWPos.z ) * 2.35 + uTime * 2.85 ) * 0.45;
float vcWave = ( vcW1 + vcW2 + vcW3 ) * 0.018;
float vcTopMask = smoothstep( 0.45, 0.85, abs( normal.y ) );
float vcDisp = vcWave * vcTopMask * vcWaterOn;
transformed.y += vcDisp;
vcWaterWPos.y += vcDisp;
vWorldPos = vcWaterWPos.xyz;
vWorldNormal = normalize( mat3( modelMatrix ) * normal );
vWaveHeight = vcWave;`
      );

    // ── Fragment Shader ─────────────────────────────────────────
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTime;
uniform vec3 uSunDir;
uniform float uDayFactor;
uniform float uSunsetFactor;
uniform float uUnderwater;
uniform float uShadersEnabled;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying float vWaveHeight;`
      )
      .replace(
        '#include <opaque_fragment>',
        `if ( uShadersEnabled > 0.5 ) {
  vec3 vcViewDir = normalize( cameraPosition - vWorldPos );
  vec2 vcUvA = vWorldPos.xz * 1.15 + vec2( uTime * 0.42, uTime * 0.28 );
  vec2 vcUvB = vWorldPos.xz * 1.85 - vec2( uTime * 0.34, -uTime * 0.48 );

  // Procedural animated caustic / ripple interference
  float vcR1 = sin( vcUvA.x * 2.1 + cos( vcUvA.y * 1.9 ) );
  float vcR2 = cos( vcUvB.y * 2.3 - sin( vcUvB.x * 2.0 ) );
  float vcCaustic = smoothstep( 0.35, 0.98, 0.5 + 0.25 * ( vcR1 + vcR2 ) );

  // Perturbed water surface normal for dancing reflections & sun glint
  float vcTopW = smoothstep( 0.45, 0.85, abs( vWorldNormal.y ) );
  vec3 vcPerturb = vec3(
    ( cos( vcUvA.x * 2.4 ) + sin( vcUvB.x * 2.7 ) ) * 0.085,
    0.0,
    ( sin( vcUvA.y * 2.4 ) + cos( vcUvB.y * 2.7 ) ) * 0.085
  ) * vcTopW;
  vec3 vcN = normalize( vWorldNormal + vcPerturb );
  if ( !gl_FrontFacing ) vcN = -vcN;

  // Fresnel sky reflection tint
  float vcNdotV = clamp( abs( dot( vcN, vcViewDir ) ), 0.0, 1.0 );
  float vcFresnel = pow( 1.0 - vcNdotV, 3.0 );

  vec3 vcDayRefl    = vec3( 0.42, 0.76, 1.00 );
  vec3 vcNightRefl  = vec3( 0.06, 0.11, 0.24 );
  vec3 vcSunsetRefl = vec3( 1.00, 0.55, 0.28 );
  vec3 vcSkyRefl = mix( vcNightRefl, vcDayRefl, uDayFactor );
  vcSkyRefl = mix( vcSkyRefl, vcSunsetRefl, uSunsetFactor * 0.75 );

  // Subtle turquoise caustic shimmer on wave crests
  vec3 vcShimmerCol = mix( vec3( 0.18, 0.32, 0.55 ), vec3( 0.55, 0.92, 1.00 ), uDayFactor );
  outgoingLight += vcShimmerCol * ( vcCaustic * 0.16 + max( vWaveHeight, 0.0 ) * 1.2 ) * ( 1.0 - uUnderwater * 0.4 );

  // Blend Fresnel reflection (attenuated when looking from underwater)
  float vcReflStrength = vcFresnel * 0.56 * ( 1.0 - uUnderwater * 0.65 );
  outgoingLight = mix( outgoingLight, vcSkyRefl, vcReflStrength );

  // Crisp sun / moon specular glint along uSunDir
  vec3 vcSun = normalize( uSunDir );
  vec3 vcHalf = normalize( vcSun + vcViewDir );
  float vcNdotH = max( dot( vcN, vcHalf ), 0.0 );
  float vcSpecTight = pow( vcNdotH, 160.0 );
  float vcSpecBroad = pow( vcNdotH, 26.0 ) * 0.22;

  vec3 vcSpecCol = mix( vec3( 0.55, 0.72, 1.00 ), vec3( 1.00, 0.97, 0.88 ), uDayFactor );
  vcSpecCol = mix( vcSpecCol, vec3( 1.00, 0.72, 0.36 ), uSunsetFactor * 0.85 );
  float vcAstroVis = smoothstep( -0.05, 0.12, vcSun.y );
  float vcSpecIntensity = mix( 0.42, 1.25, uDayFactor ) * vcAstroVis * ( 1.0 - uUnderwater * 0.7 );

  outgoingLight += vcSpecCol * ( vcSpecTight + vcSpecBroad ) * vcSpecIntensity;
  diffuseColor.a = clamp( diffuseColor.a + vcFresnel * 0.20, 0.0, 0.94 );
}
#include <opaque_fragment>`
      );
  };

  material.needsUpdate = true;
  return material;
}

// ═══════════════════════════════════════════════════════════════
//  4. FOLIAGE SHADER (MeshLambertMaterial.onBeforeCompile)
//     Organic wind sway for leaves, tall_grass & flowers.
// ═══════════════════════════════════════════════════════════════

/**
 * Enhances a Three.js r158 MeshLambertMaterial for gentle wind-swaying foliage.
 * Safe to call multiple times (idempotent).
 *
 * @param {THREE.Material} material
 * @returns {THREE.Material}
 */
export function applyFoliageShader(material) {
  if (!material || material.userData._vcFoliageShader) return material;
  material.userData._vcFoliageShader = true;

  const prevCompile = material.onBeforeCompile;
  material.customProgramCacheKey = () => 'vc_foliage_shader_v1';

  material.onBeforeCompile = (shader, renderer) => {
    if (typeof prevCompile === 'function') prevCompile(shader, renderer);
    attachSharedUniforms(shader);

    // ── Vertex Shader ───────────────────────────────────────────
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTime;
uniform float uShadersEnabled;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vec4 vcFolWPos = modelMatrix * vec4( transformed, 1.0 );
float vcWindOn = step( 0.5, uShadersEnabled );
float vcSwayX = sin( uTime * 1.8 + vcFolWPos.x * 0.7 + vcFolWPos.z * 0.5 ) * 0.045;
float vcSwayZ = cos( uTime * 1.45 + vcFolWPos.z * 0.65 + vcFolWPos.x * 0.4 ) * 0.032;
float vcGust  = 0.82 + 0.18 * sin( uTime * 0.65 + vcFolWPos.x * 0.14 - vcFolWPos.z * 0.12 );
transformed.x += vcSwayX * vcGust * vcWindOn;
transformed.z += vcSwayZ * vcGust * vcWindOn;`
      );

    // ── Fragment Shader ─────────────────────────────────────────
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uDayFactor;
uniform float uSunsetFactor;
uniform float uUnderwater;
uniform float uShadersEnabled;`
      )
      .replace(
        '#include <opaque_fragment>',
        `if ( uShadersEnabled > 0.5 ) {
  // Subtle warm sunlit foliage translucency at dawn/dusk + gentle vibrancy
  vec3 vcWarmTint = mix( vec3( 1.0 ), vec3( 1.14, 0.96, 0.78 ), uSunsetFactor * 0.65 );
  outgoingLight *= vcWarmTint;
  float vcLuma = dot( outgoingLight, vec3( 0.299, 0.587, 0.114 ) );
  outgoingLight = mix( vec3( vcLuma ), outgoingLight, 1.12 );
  if ( uUnderwater > 0.01 ) {
    outgoingLight *= mix( vec3( 1.0 ), vec3( 0.70, 0.88, 1.05 ), uUnderwater );
  }
}
#include <opaque_fragment>`
      );
  };

  material.needsUpdate = true;
  return material;
}

// ═══════════════════════════════════════════════════════════════
//  5. TERRAIN SHADER (MeshLambertMaterial.onBeforeCompile)
//     Complementary/BSL-style warm golden dawn/dusk sunlight,
//     cool soft ambient shadows & tasteful vibrancy boost.
// ═══════════════════════════════════════════════════════════════

/**
 * Enhances an opaque terrain MeshLambertMaterial with atmospheric lighting
 * grading (warm sunset light, cool shadow tint, gentle vibrancy).
 * Safe to call multiple times (idempotent).
 *
 * @param {THREE.Material} material
 * @returns {THREE.Material}
 */
export function applyTerrainShader(material) {
  if (!material || material.userData._vcTerrainShader) return material;
  material.userData._vcTerrainShader = true;

  const prevCompile = material.onBeforeCompile;
  material.customProgramCacheKey = () => 'vc_terrain_shader_v1';

  material.onBeforeCompile = (shader, renderer) => {
    if (typeof prevCompile === 'function') prevCompile(shader, renderer);
    attachSharedUniforms(shader);

    // ── Vertex Shader ───────────────────────────────────────────
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vWorldNormal;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vWorldNormal = normalize( mat3( modelMatrix ) * normal );`
      );

    // ── Fragment Shader ─────────────────────────────────────────
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uSunDir;
uniform float uDayFactor;
uniform float uSunsetFactor;
uniform float uUnderwater;
uniform float uShadersEnabled;
varying vec3 vWorldNormal;`
      )
      .replace(
        '#include <opaque_fragment>',
        `if ( uShadersEnabled > 0.5 ) {
  vec3 vcWN = normalize( vWorldNormal );
  vec3 vcSun = normalize( uSunDir );
  float vcSunAlign = clamp( dot( vcWN, vcSun ), 0.0, 1.0 );

  // Warm golden sunlight boost during dawn/dusk
  vec3 vcSunsetTint = mix(
    vec3( 1.0 ),
    vec3( 1.18, 0.94, 0.74 ),
    uSunsetFactor * ( 0.30 + 0.70 * vcSunAlign )
  );

  // Cool soft ambient shadow tint on faces turned away from the sun
  vec3 vcCoolShadow = mix( vec3( 0.91, 0.95, 1.06 ), vec3( 1.0 ), vcSunAlign );
  vec3 vcShadowMod  = mix( vec3( 1.0 ), vcCoolShadow, mix( 0.40, 0.85, uDayFactor ) );

  outgoingLight *= vcSunsetTint * vcShadowMod;

  // Gentle Complementary-style vibrancy enhancement
  float vcLuma = dot( outgoingLight, vec3( 0.299, 0.587, 0.114 ) );
  outgoingLight = mix( vec3( vcLuma ), outgoingLight, 1.10 );

  // Subtle underwater color absorption
  if ( uUnderwater > 0.01 ) {
    outgoingLight *= mix( vec3( 1.0 ), vec3( 0.68, 0.86, 1.06 ), uUnderwater );
  }
}
#include <opaque_fragment>`
      );
  };

  material.needsUpdate = true;
  return material;
}

// ═══════════════════════════════════════════════════════════════
//  6. ATMOSPHERIC SKY DOME
//     Rich zenith-to-horizon gradient, dawn/dusk orange-gold-magenta
//     band, starry midnight blue, glowing sun halo & underwater blue.
// ═══════════════════════════════════════════════════════════════

const SKY_VERTEX_SHADER = /* glsl */ `
varying vec3 vSkyDir;

void main() {
  vSkyDir = normalize( position );
  gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
}
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform vec3 uSunDir;
uniform float uDayFactor;
uniform float uSunsetFactor;
uniform float uUnderwater;
uniform float uShadersEnabled;
uniform vec3 uHorizonColor;

varying vec3 vSkyDir;

void main() {
  vec3 dir = normalize( vSkyDir );
  vec3 sunDir = normalize( uSunDir );

  // Classic fallback when shaders are toggled OFF (exact match with uHorizonColor / fog)
  if ( uShadersEnabled < 0.5 ) {
    gl_FragColor = vec4( uHorizonColor, 1.0 );
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    return;
  }

  float y = clamp( dir.y, -1.0, 1.0 );
  float up = clamp( y, 0.0, 1.0 );
  float horizonBand = pow( 1.0 - abs( y ), 3.2 );
  float wideHorizon = pow( 1.0 - up, 1.65 );

  // ── Day gradient (linear-sRGB): deep zenith blue -> mid-sky -> horizon cyan-blue ──
  vec3 dayZenith  = vec3( 0.016, 0.147, 0.745 );
  vec3 dayMid     = vec3( 0.095, 0.407, 0.913 );
  vec3 dayHorizon = vec3( 0.448, 0.768, 0.978 );
  vec3 daySky = mix( dayHorizon, dayMid, smoothstep( 0.06, 0.36, up ) );
  daySky = mix( daySky, dayZenith, smoothstep( 0.24, 0.88, up ) );

  // ── Night gradient (linear-sRGB): deep starry midnight blue ──
  vec3 nightZenith  = vec3( 0.001, 0.002, 0.006 );
  vec3 nightHorizon = vec3( 0.005, 0.011, 0.036 );
  vec3 nightSky = mix( nightHorizon, nightZenith, smoothstep( 0.06, 0.65, up ) );

  vec3 sky = mix( nightSky, daySky, uDayFactor );

  // ── Dawn / Dusk glowing orange / gold / magenta horizon band (linear-sRGB) ──
  float sunDot = max( dot( dir, sunDir ), 0.0 );
  float sunAzimuth = pow( sunDot, 2.2 );

  vec3 sunsetGold    = vec3( 1.000, 0.340, 0.042 );
  vec3 sunsetOrange  = vec3( 0.956, 0.215, 0.038 );
  vec3 sunsetMagenta = vec3( 0.342, 0.040, 0.195 );
  vec3 sunsetBandCol = mix( sunsetOrange, sunsetGold, sunAzimuth );
  vec3 sunsetSky = mix( sunsetMagenta, sunsetBandCol, horizonBand );

  float sunsetMask = uSunsetFactor * ( 0.36 * wideHorizon + 0.64 * horizonBand );
  sky = mix( sky, sunsetSky, clamp( sunsetMask * ( 0.75 + 0.32 * sunAzimuth ), 0.0, 0.92 ) );

  // ── Soft glowing sun / moon halo around uSunDir (fades smoothly into horizon lock) ──
  float astroAbove = smoothstep( -0.12, 0.12, sunDir.y );
  float haloHorizonFade = smoothstep( 0.04, 0.16, y );
  float haloWide  = pow( sunDot, 7.0 ) * 0.22;
  float haloInner = pow( sunDot, 56.0 ) * 0.50;
  float haloCore  = pow( sunDot, 220.0 ) * 0.45;

  vec3 sunHaloCol = mix( vec3( 1.00, 0.88, 0.58 ), vec3( 1.00, 0.32, 0.05 ), uSunsetFactor );
  vec3 moonHaloCol = vec3( 0.12, 0.26, 0.68 );
  float dayOrSunset = smoothstep( 0.05, 0.35, uDayFactor + uSunsetFactor * 0.5 );
  vec3 activeHaloCol = mix( moonHaloCol, sunHaloCol, dayOrSunset );
  float haloScale = mix( 0.28, 1.0, dayOrSunset ) * astroAbove * haloHorizonFade;

  sky += activeHaloCol * ( haloWide + haloInner + haloCore ) * haloScale;

  // ── Smooth deep ocean blue when underwater (linear-sRGB) ──
  vec3 uwHorizon = vec3( 0.009, 0.063, 0.231 );
  vec3 uwTop     = vec3( 0.018, 0.147, 0.420 );
  vec3 uwSky     = mix( uwHorizon, uwTop, smoothstep( 0.06, 0.78, up ) );
  sky = mix( sky, uwSky, uUnderwater );

  // ── Seamless horizon lock (y <= 0.06 -> exact uHorizonColor matching scene.fog.color) ──
  float aboveHorizon = smoothstep( 0.06, 0.22, y );
  sky = mix( uHorizonColor, sky, aboveHorizon );

  gl_FragColor = vec4( sky, 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Creates the atmospheric sky dome mesh (SphereGeometry radius 360, BackSide,
 * depthWrite: false, fog: false) driven by SHADER_UNIFORMS.
 *
 * @returns {THREE.Mesh}
 */
export function createSkyDome() {
  const geo = new THREE.SphereGeometry(360, 32, 20);
  const mat = new THREE.ShaderMaterial({
    uniforms: SHADER_UNIFORMS,
    vertexShader: SKY_VERTEX_SHADER,
    fragmentShader: SKY_FRAGMENT_SHADER,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    toneMapped: true,
  });
  // Ensure direct uniform reference sharing with SHADER_UNIFORMS
  mat.uniforms = SHADER_UNIFORMS;

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'VibeCraftSkyDome';
  mesh.frustumCulled = false;
  mesh.renderOrder = -100;
  return mesh;
}

// ═══════════════════════════════════════════════════════════════
//  7. RENDERER TONE MAPPING CONFIGURATION
// ═══════════════════════════════════════════════════════════════

/**
 * Configures Three.js renderer tone mapping & output color space for shaders.
 *
 * @param {THREE.WebGLRenderer} renderer
 * @param {boolean}             enabled
 */
export function configureRendererShaders(renderer, enabled = true) {
  if (!renderer) return;

  if (enabled) {
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    if ('outputColorSpace' in renderer && THREE.SRGBColorSpace) {
      renderer.outputColorSpace = THREE.SRGBColorSpace;
    }
  } else {
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.toneMappingExposure = 1.0;
  }
}
