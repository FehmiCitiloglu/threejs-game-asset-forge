import * as THREE from 'three';
import type { VFXEmitterConfig } from '../core/types';

interface ParticlePool {
  config: VFXEmitterConfig;
  maxParticles: number;
  points: THREE.Points;
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  positions: Float32Array;
  colors: Float32Array;
  sizes: Float32Array;
  alphas: Float32Array;
  velocities: Float32Array;
  ages: Float32Array;
  lifetimes: Float32Array;
  alive: Uint8Array;
  spawnAccumulator: number;
  cursor: number;
}

const PARTICLE_VERT_SHADER = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  attribute vec3 aColor;
  varying vec3 vColor;
  varying float vAlpha;
  uniform float uPixelRatio;

  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    float dist = max(0.15, -mvPosition.z);
    gl_PointSize = clamp((aSize * 420.0 * uPixelRatio) / dist, 1.0, 256.0);
  }
`;

const PARTICLE_FRAG_SHADER = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec2 uv = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(uv, uv);
    if (r2 > 1.0 || vAlpha <= 0.001) discard;
    float falloff = pow(1.0 - r2, 1.85);
    gl_FragColor = vec4(vColor, vAlpha * falloff);
  }
`;

/**
 * Real-time Socket-Attached Game VFX Particle Simulator.
 * Renders soft glowing / volumetric particles attached to any `SOCKET_*` or sub-node
 * in world space (even while animations move the socket!), without polluting the exported mesh graph.
 */
export class VFXSystem {
  public readonly group = new THREE.Group();
  private pools = new Map<string, ParticlePool>();
  private targetRoot: THREE.Object3D | null = null;
  private pixelRatio = 1;

  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpColorStart = new THREE.Color();
  private readonly tmpColorEnd = new THREE.Color();

  constructor(pixelRatio = 1) {
    this.group.name = '__StudioVFXPreview__';
    this.pixelRatio = pixelRatio;
  }

  public setPixelRatio(ratio: number): void {
    this.pixelRatio = ratio;
    for (const pool of this.pools.values()) {
      pool.material.uniforms.uPixelRatio.value = ratio;
    }
  }

  public setTargetRoot(root: THREE.Object3D | null): void {
    this.targetRoot = root;
  }

  public syncEmitters(configs: VFXEmitterConfig[]): void {
    const incomingIds = new Set(configs.map((c) => c.id));

    for (const [id, pool] of this.pools.entries()) {
      if (!incomingIds.has(id)) {
        this.disposePool(pool);
        this.pools.delete(id);
      }
    }

    for (const cfg of configs) {
      const existing = this.pools.get(cfg.id);
      if (!existing) {
        const pool = this.createPool(cfg);
        this.pools.set(cfg.id, pool);
        this.group.add(pool.points);
      } else {
        existing.config = cfg;
        const desiredBlending =
          cfg.blending === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending;
        if (existing.material.blending !== desiredBlending) {
          existing.material.blending = desiredBlending;
          existing.material.needsUpdate = true;
        }
        existing.points.visible = cfg.enabled;
      }
    }
  }

  private createPool(config: VFXEmitterConfig): ParticlePool {
    const maxParticles = 400;
    const positions = new Float32Array(maxParticles * 3);
    const colors = new Float32Array(maxParticles * 3);
    const sizes = new Float32Array(maxParticles);
    const alphas = new Float32Array(maxParticles);
    const velocities = new Float32Array(maxParticles * 3);
    const ages = new Float32Array(maxParticles);
    const lifetimes = new Float32Array(maxParticles);
    const alive = new Uint8Array(maxParticles);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geometry.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));

    const material = new THREE.ShaderMaterial({
      uniforms: {
        uPixelRatio: { value: this.pixelRatio },
      },
      vertexShader: PARTICLE_VERT_SHADER,
      fragmentShader: PARTICLE_FRAG_SHADER,
      transparent: true,
      depthWrite: false,
      blending: config.blending === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending,
    });

    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    points.visible = config.enabled;

    return {
      config,
      maxParticles,
      points,
      geometry,
      material,
      positions,
      colors,
      sizes,
      alphas,
      velocities,
      ages,
      lifetimes,
      alive,
      spawnAccumulator: 0,
      cursor: 0,
    };
  }

  public update(dt: number): void {
    const clampedDt = Math.min(dt, 0.08);
    if (this.targetRoot) {
      this.targetRoot.updateMatrixWorld(true);
    }

    for (const pool of this.pools.values()) {
      const cfg = pool.config;
      if (!cfg.enabled) {
        pool.points.visible = false;
        continue;
      }
      pool.points.visible = true;

      // Locate target socket/node transform
      this.tmpPos.set(0, 0, 0);
      this.tmpQuat.identity();

      if (this.targetRoot) {
        const targetObj = cfg.targetNode
          ? this.targetRoot.getObjectByName(cfg.targetNode)
          : this.targetRoot;
        if (targetObj) {
          targetObj.getWorldPosition(this.tmpPos);
          targetObj.getWorldQuaternion(this.tmpQuat);
        }
      }

      // Spawn new particles
      pool.spawnAccumulator += cfg.rate * clampedDt;
      const toSpawn = Math.min(32, Math.floor(pool.spawnAccumulator));
      pool.spawnAccumulator -= toSpawn;

      for (let s = 0; s < toSpawn; s++) {
        this.spawnParticle(pool);
      }

      this.tmpColorStart.set(cfg.colorStart);
      this.tmpColorEnd.set(cfg.colorEnd);

      // Simulate active particles
      for (let i = 0; i < pool.maxParticles; i++) {
        if (pool.alive[i] === 0) continue;

        pool.ages[i] += clampedDt;
        const life = pool.lifetimes[i];
        if (pool.ages[i] >= life) {
          pool.alive[i] = 0;
          pool.alphas[i] = 0;
          pool.sizes[i] = 0;
          continue;
        }

        const t = pool.ages[i] / life;
        const i3 = i * 3;

        pool.velocities[i3 + 1] += cfg.gravity * clampedDt;
        pool.positions[i3] += pool.velocities[i3] * clampedDt;
        pool.positions[i3 + 1] += pool.velocities[i3 + 1] * clampedDt;
        pool.positions[i3 + 2] += pool.velocities[i3 + 2] * clampedDt;

        pool.sizes[i] = cfg.sizeStart + (cfg.sizeEnd - cfg.sizeStart) * t;

        // Quick fade-in over first 12% of life, smooth fade-out over remaining life
        const fadeIn = Math.min(1.0, t / 0.12);
        const fadeOut = 1.0 - t * t;
        pool.alphas[i] = Math.max(0, fadeIn * fadeOut);

        pool.colors[i3] =
          this.tmpColorStart.r + (this.tmpColorEnd.r - this.tmpColorStart.r) * t;
        pool.colors[i3 + 1] =
          this.tmpColorStart.g + (this.tmpColorEnd.g - this.tmpColorStart.g) * t;
        pool.colors[i3 + 2] =
          this.tmpColorStart.b + (this.tmpColorEnd.b - this.tmpColorStart.b) * t;
      }

      pool.geometry.getAttribute('position').needsUpdate = true;
      pool.geometry.getAttribute('aColor').needsUpdate = true;
      pool.geometry.getAttribute('aSize').needsUpdate = true;
      pool.geometry.getAttribute('aAlpha').needsUpdate = true;
    }
  }

  private spawnParticle(pool: ParticlePool): void {
    const idx = pool.cursor;
    pool.cursor = (pool.cursor + 1) % pool.maxParticles;
    const cfg = pool.config;

    const i3 = idx * 3;
    // Slight jitter around emitter origin
    const jitter = 0.03;
    pool.positions[i3] = this.tmpPos.x + (Math.random() - 0.5) * jitter;
    pool.positions[i3 + 1] = this.tmpPos.y + (Math.random() - 0.5) * jitter;
    pool.positions[i3 + 2] = this.tmpPos.z + (Math.random() - 0.5) * jitter;

    if (cfg.direction === 'radial') {
      this.tmpDir
        .set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1)
        .normalize();
    } else {
      if (cfg.direction === 'local-y') {
        this.tmpDir.set(0, 1, 0);
      } else {
        this.tmpDir.set(0, 0, 1);
      }
      this.tmpDir.applyQuaternion(this.tmpQuat);

      // Apply cone spread perturbation
      this.tmpDir.x += (Math.random() - 0.5) * 2.0 * cfg.spread;
      this.tmpDir.y += (Math.random() - 0.5) * 2.0 * cfg.spread;
      this.tmpDir.z += (Math.random() - 0.5) * 2.0 * cfg.spread;
      if (this.tmpDir.lengthSq() > 1e-6) {
        this.tmpDir.normalize();
      }
    }

    const speedVar = cfg.speed * (0.75 + Math.random() * 0.5);
    pool.velocities[i3] = this.tmpDir.x * speedVar;
    pool.velocities[i3 + 1] = this.tmpDir.y * speedVar;
    pool.velocities[i3 + 2] = this.tmpDir.z * speedVar;

    pool.ages[idx] = 0;
    pool.lifetimes[idx] = Math.max(0.05, cfg.lifetime * (0.8 + Math.random() * 0.4));
    pool.sizes[idx] = cfg.sizeStart;
    pool.alphas[idx] = 0.01;
    pool.alive[idx] = 1;
  }

  public clearAll(): void {
    for (const pool of this.pools.values()) {
      this.disposePool(pool);
    }
    this.pools.clear();
  }

  private disposePool(pool: ParticlePool): void {
    this.group.remove(pool.points);
    pool.geometry.dispose();
    pool.material.dispose();
  }
}
