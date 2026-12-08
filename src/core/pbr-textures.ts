import * as THREE from 'three';

/**
 * Pure-math procedural PBR DataTexture utilities.
 * Uses THREE.DataTexture (RGBAFormat) so procedural textures render in WebGL AND
 * export cleanly to embedded PNGs inside .glb files in both Browser and headless Node CLI!
 */

export interface ProceduralPBRSet {
  baseColorMap: THREE.DataTexture;
  normalMap: THREE.DataTexture;
  /** Packed glTF 2.0 & Unreal Engine 5 standard ORM map: R = Ambient Occlusion, G = Roughness, B = Metalness */
  ormMap: THREE.DataTexture;
  /** Raw height/roughness/metalness/ao buffers in case Unity URP/HDRP MaskMap packing is also requested */
  channels: {
    size: number;
    ao: Float32Array;
    roughness: Float32Array;
    metalness: Float32Array;
  };
}

function hash2D(x: number, y: number, seed: number): number {
  let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** Seamless tileable value noise on [0..period). */
export function tileableNoise2D(u: number, v: number, period: number, seed = 1): number {
  const x = u * period;
  const y = v * period;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;

  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const ix0 = ((x0 % period) + period) % period;
  const iy0 = ((y0 % period) + period) % period;
  const ix1 = (ix0 + 1) % period;
  const iy1 = (iy0 + 1) % period;

  const n00 = hash2D(ix0, iy0, seed);
  const n10 = hash2D(ix1, iy0, seed);
  const n01 = hash2D(ix0, iy1, seed);
  const n11 = hash2D(ix1, iy1, seed);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

/** Seamless tileable Fractal Brownian Motion (fBm). */
export function tileableFbm(u: number, v: number, basePeriod = 8, octaves = 4, seed = 1): number {
  let value = 0;
  let amplitude = 0.5;
  let totalAmp = 0;
  let period = basePeriod;

  for (let i = 0; i < octaves; i++) {
    value += amplitude * tileableNoise2D(u, v, period, seed + i * 31);
    totalAmp += amplitude;
    amplitude *= 0.5;
    period *= 2;
  }

  return value / totalAmp;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Converts a scalar heightfield [0..1] into an OpenGL (+Y) or DirectX (-Y) Tangent-Space Normal Map.
 * Note: glTF 2.0 specification mandates OpenGL (+Y up) normal maps; Unreal Engine 5's glTF Interchange
 * and Unity glTFast automatically handle glTF's tangent-space normal convention on import!
 */
export function createNormalMapFromHeight(
  heightField: Float32Array,
  size: number,
  strength = 2.0,
  flipGreenForDirectX = false,
  name = 'T_Procedural_N'
): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);

  const sample = (x: number, y: number): number => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return heightField[wy * size + wx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Sobel filter for smooth tangent normals
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dX = tr + 2 * r + br - (tl + 2 * l + bl);
      const dY = bl + 2 * b + br - (tl + 2 * t + tr);

      let nx = -dX * strength;
      let ny = (flipGreenForDirectX ? dY : -dY) * strength;
      let nz = 1.0;

      const invLen = 1.0 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * size + x) * 4;
      data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.name = name;
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Packs Ambient Occlusion (R), Roughness (G), and Metalness (B) into a single ORM DataTexture.
 * Compatible directly with Three.js (aoMap + roughnessMap + metalnessMap), glTF 2.0, and Unreal Engine 5!
 */
export function createORMTexture(
  ao: Float32Array,
  roughness: Float32Array,
  metalness: Float32Array,
  size: number,
  name = 'T_Procedural_ORM'
): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const total = size * size;

  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    data[idx] = Math.round(clamp01(ao[i]) * 255); // R: Ambient Occlusion
    data[idx + 1] = Math.round(clamp01(roughness[i]) * 255); // G: Roughness
    data[idx + 2] = Math.round(clamp01(metalness[i]) * 255); // B: Metallic
    data[idx + 3] = 255;
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.name = name;
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Packs Unity URP/HDRP Metallic-Smoothness / Mask Map:
 * - R = Metallic
 * - G = Ambient Occlusion
 * - B = Detail Mask (1.0)
 * - A = Smoothness (1.0 - Roughness)
 */
export function packUnityMaskMapRGBA(
  ao: Float32Array,
  roughness: Float32Array,
  metalness: Float32Array,
  size: number
): Uint8Array {
  const total = size * size;
  const rgba = new Uint8Array(total * 4);
  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    rgba[idx] = Math.round(clamp01(metalness[i]) * 255); // R: Metallic
    rgba[idx + 1] = Math.round(clamp01(ao[i]) * 255); // G: Occlusion
    rgba[idx + 2] = 255; // B: Detail mask
    rgba[idx + 3] = Math.round((1.0 - clamp01(roughness[i])) * 255); // A: Smoothness
  }
  return rgba;
}

export interface IndustrialPanelMaterialOptions {
  name: string;
  baseColorHex: string | number;
  baseRoughness?: number;
  baseMetalness?: number;
  wearAmount?: number;
  panelGrid?: number;
  size?: number;
  seed?: number;
}

/**
 * High-level helper that generates a complete game-ready MeshStandardMaterial with
 * tileable BaseColor, Normal, and packed ORM (AO/Roughness/Metallic) procedural textures.
 */
export function createIndustrialPBRMaterial(
  opts: IndustrialPanelMaterialOptions
): THREE.MeshStandardMaterial {
  const size = opts.size ?? 256;
  const seed = opts.seed ?? 42;
  const baseRoughness = opts.baseRoughness ?? 0.45;
  const baseMetalness = opts.baseMetalness ?? 0.75;
  const wear = clamp01(opts.wearAmount ?? 0.35);
  const grid = Math.max(1, opts.panelGrid ?? 2);

  const baseCol = new THREE.Color(opts.baseColorHex);
  const edgeMetalCol = new THREE.Color(0xd4dae3);

  const total = size * size;
  const colorBytes = new Uint8Array(total * 4);
  const height = new Float32Array(total);
  const ao = new Float32Array(total);
  const roughness = new Float32Array(total);
  const metalness = new Float32Array(total);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const i = y * size + x;

      const fineNoise = tileableFbm(u, v, 12, 4, seed);
      const grimeNoise = tileableFbm(u, v, 6, 3, seed + 101);

      // Panel seam groove lines
      const gu = (u * grid) % 1;
      const gv = (v * grid) % 1;
      const borderDist = Math.min(gu, 1 - gu, gv, 1 - gv);
      const seamGroove = borderDist < 0.035 ? borderDist / 0.035 : 1.0;
      const bevelEdge = borderDist >= 0.035 && borderDist < 0.075 ? 1.0 : 0.0;

      // Scratches / edge wear mask
      const edgeWear = clamp01((bevelEdge * 0.65 + (fineNoise - 0.45) * 1.3) * wear);

      height[i] = clamp01(0.5 * seamGroove + (fineNoise - 0.5) * 0.18 + bevelEdge * 0.08);
      ao[i] = clamp01(0.55 + 0.45 * seamGroove - grimeNoise * 0.12);
      roughness[i] = clamp01(
        baseRoughness + (grimeNoise - 0.5) * 0.22 - edgeWear * 0.2 + (1 - seamGroove) * 0.25
      );
      metalness[i] = clamp01(baseMetalness + edgeWear * (1.0 - baseMetalness));

      const shade = 0.88 + fineNoise * 0.22;
      const r = clamp01((baseCol.r * shade * (1 - edgeWear) + edgeMetalCol.r * edgeWear) * seamGroove + (1 - seamGroove) * 0.06);
      const g = clamp01((baseCol.g * shade * (1 - edgeWear) + edgeMetalCol.g * edgeWear) * seamGroove + (1 - seamGroove) * 0.06);
      const b = clamp01((baseCol.b * shade * (1 - edgeWear) + edgeMetalCol.b * edgeWear) * seamGroove + (1 - seamGroove) * 0.06);

      const idx = i * 4;
      colorBytes[idx] = Math.round(r * 255);
      colorBytes[idx + 1] = Math.round(g * 255);
      colorBytes[idx + 2] = Math.round(b * 255);
      colorBytes[idx + 3] = 255;
    }
  }

  const cleanTexBase = opts.name.replace(/^(M_|MI_|Mat_)/i, '');

  const baseColorMap = new THREE.DataTexture(colorBytes, size, size, THREE.RGBAFormat);
  baseColorMap.name = `T_${cleanTexBase}_BaseColor`;
  baseColorMap.colorSpace = THREE.SRGBColorSpace;
  baseColorMap.wrapS = THREE.RepeatWrapping;
  baseColorMap.wrapT = THREE.RepeatWrapping;
  baseColorMap.magFilter = THREE.LinearFilter;
  baseColorMap.minFilter = THREE.LinearMipmapLinearFilter;
  baseColorMap.generateMipmaps = true;
  baseColorMap.needsUpdate = true;

  const normalMap = createNormalMapFromHeight(height, size, 2.2, false, `T_${cleanTexBase}_Normal`);
  const ormMap = createORMTexture(ao, roughness, metalness, size, `T_${cleanTexBase}_ORM`);

  const mat = new THREE.MeshStandardMaterial({
    name: opts.name.startsWith('M_') ? opts.name : `M_${opts.name}`,
    color: 0xffffff,
    map: baseColorMap,
    normalMap,
    normalScale: new THREE.Vector2(1, 1),
    aoMap: ormMap,
    aoMapIntensity: 1.0,
    roughnessMap: ormMap,
    roughness: 1.0,
    metalnessMap: ormMap,
    metalness: 1.0,
  });

  return mat;
}
