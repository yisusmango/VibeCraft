// ═══════════════════════════════════════════════════════════════
//  src/particles.js  —  VibeCraft · Sistema de Partículas
//
//  RESPONSABILIDADES:
//    • spawnParticles(scene, x, y, z, material, count?)
//        Instancia mini-cubos de esquirla reutilizando _SHARD_GEO.
//    • spawnExplosionParticles(scene, x, y, z)
//        Instancia una ráfaga de fuego y humo para explosiones (TNT).
//    • updateParticles(dt, scene)
//        Avanza la simulación física y retira partículas expiradas
//        sin disponer geometrías ni materiales compartidos.
//    • clearParticles(scene)
//        Limpia todas las partículas activas (p. ej. al cambiar de mundo).
// ═══════════════════════════════════════════════════════════════

import * as THREE from 'three';

// ── Constantes de simulación ────────────────────────────────────
const GRAVITY = -20;   // m/s²
const MIN_Y   = -64;   // cota mínima antes de reclamar la partícula

// ── Pool interno ─────────────────────────────────────────────────
const particles = [];

// ── Geometrías compartidas (NUNCA llamar dispose al morir) ───────
const _SHARD_GEO = new THREE.BoxGeometry(0.2, 0.2, 0.2);

// ── Materiales compartidos para explosiones ──────────────────────
const _EXPLOSION_MATERIALS = [
  new THREE.MeshBasicMaterial({ color: 0xff6a00 }), // naranja fuego
  new THREE.MeshBasicMaterial({ color: 0xffd000 }), // amarillo chispa
  new THREE.MeshBasicMaterial({ color: 0x444444 }), // humo oscuro
  new THREE.MeshBasicMaterial({ color: 0x888888 }), // humo claro
];

/**
 * Instancia mini-cubos de "esquirla" alrededor de (x, y, z).
 * Reutiliza `_SHARD_GEO` y el material compartido del bloque.
 *
 * @param {THREE.Scene}    scene    — Escena Three.js activa
 * @param {number}         x        — Coordenada X (centro del bloque)
 * @param {number}         y        — Coordenada Y (centro del bloque)
 * @param {number}         z        — Coordenada Z (centro del bloque)
 * @param {THREE.Material} material — Material del bloque (compartido)
 * @param {number}         [count]  — Cantidad de partículas (default 12..15)
 */
export function spawnParticles(scene, x, y, z, material, count) {
  if (!scene || !material) return;

  const total = typeof count === 'number'
    ? Math.max(1, Math.floor(count))
    : 12 + Math.floor(Math.random() * 4);

  for (let i = 0; i < total; i++) {
    const mesh = new THREE.Mesh(_SHARD_GEO, material);

    // Dispersión aleatoria dentro del cubo 1×1×1
    mesh.position.set(
      x + (Math.random() - 0.5),
      y + (Math.random() - 0.5),
      z + (Math.random() - 0.5)
    );

    const s = 0.65 + Math.random() * 0.6;
    mesh.scale.setScalar(s);

    const velocity = new THREE.Vector3(
      (Math.random() - 0.5) * 6,
      2 + Math.random() * 5,
      (Math.random() - 0.5) * 6
    );

    const angularVelocity = new THREE.Vector3(
      (Math.random() - 0.5) * 10,
      (Math.random() - 0.5) * 10,
      (Math.random() - 0.5) * 10
    );

    const lifespan = 0.8 + Math.random() * 0.6;

    scene.add(mesh);
    particles.push({ mesh, velocity, angularVelocity, lifespan, gravityScale: 1.0 });
  }
}

/**
 * Instancia una ráfaga de partículas de explosión (fuego + humo) en (x, y, z).
 *
 * @param {THREE.Scene} scene
 * @param {number}      x
 * @param {number}      y
 * @param {number}      z
 */
export function spawnExplosionParticles(scene, x, y, z) {
  if (!scene) return;

  const total = 28;
  for (let i = 0; i < total; i++) {
    const matIdx = Math.floor(Math.random() * _EXPLOSION_MATERIALS.length);
    const isSmoke = matIdx >= 2;
    const mesh = new THREE.Mesh(_SHARD_GEO, _EXPLOSION_MATERIALS[matIdx]);

    const s = isSmoke ? (1.6 + Math.random() * 1.4) : (0.9 + Math.random() * 0.9);
    mesh.scale.setScalar(s);

    mesh.position.set(
      x + (Math.random() - 0.5) * 1.4,
      y + (Math.random() - 0.5) * 1.4,
      z + (Math.random() - 0.5) * 1.4
    );

    const speed = isSmoke ? (3 + Math.random() * 4) : (6 + Math.random() * 7);
    const theta = Math.random() * Math.PI * 2;
    const phi   = Math.acos(2 * Math.random() - 1);

    const velocity = new THREE.Vector3(
      Math.sin(phi) * Math.cos(theta) * speed,
      Math.abs(Math.cos(phi)) * speed + (isSmoke ? 2.5 : 3.5),
      Math.sin(phi) * Math.sin(theta) * speed
    );

    const angularVelocity = new THREE.Vector3(
      (Math.random() - 0.5) * 8,
      (Math.random() - 0.5) * 8,
      (Math.random() - 0.5) * 8
    );

    const lifespan = isSmoke ? (1.0 + Math.random() * 0.8) : (0.45 + Math.random() * 0.45);
    const gravityScale = isSmoke ? -0.15 : 0.65;

    scene.add(mesh);
    particles.push({ mesh, velocity, angularVelocity, lifespan, gravityScale });
  }
}

/**
 * Avanza la simulación de todas las partículas activas y recoge
 * las que han expirado o caído por debajo del límite inferior.
 *
 * @param {number}      dt    — Delta time en segundos
 * @param {THREE.Scene} scene — Escena (para scene.remove)
 */
export function updateParticles(dt, scene) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];

    // 1. Gravedad
    p.velocity.y += GRAVITY * p.gravityScale * dt;

    // 2. Traslación
    p.mesh.position.x += p.velocity.x * dt;
    p.mesh.position.y += p.velocity.y * dt;
    p.mesh.position.z += p.velocity.z * dt;

    // 3. Rotación
    p.mesh.rotation.x += p.angularVelocity.x * dt;
    p.mesh.rotation.y += p.angularVelocity.y * dt;
    p.mesh.rotation.z += p.angularVelocity.z * dt;

    // 4. Tiempo de vida
    p.lifespan -= dt;

    // 5. Recolección (NO disponer _SHARD_GEO ni materiales compartidos)
    if (p.lifespan <= 0 || p.mesh.position.y < MIN_Y) {
      if (scene) {
        scene.remove(p.mesh);
      } else {
        p.mesh.removeFromParent();
      }
      particles.splice(i, 1);
    }
  }
}

/**
 * Elimina todas las partículas activas de la escena y vacía el pool.
 *
 * @param {THREE.Scene} [scene]
 */
export function clearParticles(scene) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    if (scene) {
      scene.remove(p.mesh);
    } else {
      p.mesh.removeFromParent();
    }
  }
  particles.length = 0;
}