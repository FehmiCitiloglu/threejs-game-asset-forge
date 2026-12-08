import * as THREE from 'three';

/**
 * Exportable Game VFX Geometry Generators.
 *
 * In Unity (VFX Graph / Shuriken / ShaderGraph) and Unreal Engine 5 (Niagara / Material Editor),
 * melee slashes, shockwaves, energy shields, beams, and thruster plumes use specialized low-poly
 * 3D meshes with:
 * 1. Clean [0..1] UVs for scrolling noise/voronoi/gradient textures.
 * 2. Baked Vertex Colors (`COLOR_0`) encoding edge/tip intensity falloff so additive/translucent
 *    shaders fade smoothly without hard polygon edges!
 */

export interface SlashArcOptions {
  innerRadius?: number;
  outerRadius?: number;
  arcAngleRad?: number;
  segments?: number;
  taperEnds?: number;
  colorHex?: string | number;
}

/**
 * Generates a curved melee sword/plasma slash arc mesh on the XZ plane facing +Z,
 * with `uv` (U = progress along slash 0..1, V = inner-to-outer edge 0..1)
 * and `color` (RGB vertex color weighted by smooth edge + tail fade).
 */
export function createSlashArcGeometry(opts: SlashArcOptions = {}): THREE.BufferGeometry {
  const innerR = opts.innerRadius ?? 0.55;
  const outerR = opts.outerRadius ?? 1.15;
  const arcAngle = opts.arcAngleRad ?? Math.PI * 1.15;
  const segs = Math.max(8, opts.segments ?? 32);
  const taper = opts.taperEnds ?? 0.65;
  const baseCol = new THREE.Color(opts.colorHex ?? 0x38bdf8);

  const vertCount = (segs + 1) * 2;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const colors = new Float32Array(vertCount * 3);
  const indices: number[] = [];

  const startAngle = -arcAngle * 0.5;

  for (let i = 0; i <= segs; i++) {
    const u = i / segs; // 0 = tail, 1 = leading head
    const angle = startAngle + u * arcAngle;

    // Smooth bell envelope so the slash tapers cleanly at tail and tip
    const envelope = Math.sin(u * Math.PI);
    const widthScale = 1 - taper + taper * Math.pow(envelope, 0.7);
    const midR = (innerR + outerR) * 0.5;
    const halfW = (outerR - innerR) * 0.5 * widthScale;

    const rIn = Math.max(0.02, midR - halfW);
    const rOut = midR + halfW;

    const sinA = Math.sin(angle);
    const cosA = Math.cos(angle);

    // Inner vertex (v = 0) & Outer vertex (v = 1)
    const idxIn = i * 2;
    const idxOut = i * 2 + 1;

    positions[idxIn * 3] = sinA * rIn;
    positions[idxIn * 3 + 1] = 0;
    positions[idxIn * 3 + 2] = cosA * rIn;

    positions[idxOut * 3] = sinA * rOut;
    positions[idxOut * 3 + 1] = 0;
    positions[idxOut * 3 + 2] = cosA * rOut;

    normals[idxIn * 3 + 1] = 1;
    normals[idxOut * 3 + 1] = 1;

    uvs[idxIn * 2] = u;
    uvs[idxIn * 2 + 1] = 0;
    uvs[idxOut * 2] = u;
    uvs[idxOut * 2 + 1] = 1;

    // Fade inner edge to 0, outer leading edge bright, tail fades smoothly
    const headIntensity = Math.pow(u, 1.35) * Math.sin(Math.min(1, (1 - u) * 5) * (Math.PI * 0.5));
    const innerFade = 0.08 * headIntensity;
    const outerFade = Math.min(1, 1.15 * headIntensity);

    colors[idxIn * 3] = baseCol.r * innerFade;
    colors[idxIn * 3 + 1] = baseCol.g * innerFade;
    colors[idxIn * 3 + 2] = baseCol.b * innerFade;

    colors[idxOut * 3] = baseCol.r * outerFade;
    colors[idxOut * 3 + 1] = baseCol.g * outerFade;
    colors[idxOut * 3 + 2] = baseCol.b * outerFade;

    if (i < segs) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setAttribute('uv1', new THREE.BufferAttribute(uvs.slice(), 2));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.setIndex(indices);
  return geom;
}

/**
 * Generates an expanding ground/impact shockwave ring with radial UV scrolling (V = 0..1)
 * and soft inner/outer vertex color falloff.
 */
export function createShockwaveRingGeometry(
  innerRadius = 0.4,
  outerRadius = 1.0,
  height = 0.14,
  radialSegments = 36,
  colorHex: string | number = 0x38bdf8
): THREE.BufferGeometry {
  const col = new THREE.Color(colorHex);
  const rings = 3; // inner rim -> bright crest -> outer rim
  const vertCount = (radialSegments + 1) * rings;

  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const colors = new Float32Array(vertCount * 3);
  const indices: number[] = [];

  const radii = [innerRadius, (innerRadius + outerRadius) * 0.55, outerRadius];
  const heights = [0, height, 0.02];
  const weights = [0.0, 1.0, 0.0];

  for (let r = 0; r < rings; r++) {
    const v = r / (rings - 1);
    for (let s = 0; s <= radialSegments; s++) {
      const u = s / radialSegments;
      const theta = u * Math.PI * 2;
      const idx = r * (radialSegments + 1) + s;

      positions[idx * 3] = Math.cos(theta) * radii[r];
      positions[idx * 3 + 1] = heights[r];
      positions[idx * 3 + 2] = Math.sin(theta) * radii[r];

      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;

      const w = weights[r];
      colors[idx * 3] = col.r * w;
      colors[idx * 3 + 1] = col.g * w;
      colors[idx * 3 + 2] = col.b * w;
    }
  }

  for (let r = 0; r < rings - 1; r++) {
    for (let s = 0; s < radialSegments; s++) {
      const a = r * (radialSegments + 1) + s;
      const b = a + 1;
      const c = a + (radialSegments + 1);
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setAttribute('uv1', new THREE.BufferAttribute(uvs.slice(), 2));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

/**
 * Generates an open-ended thruster exhaust / energy beam cone oriented along +Z,
 * fading vertex color from 1.0 at the nozzle base (z=0) to 0.0 at the exhaust tip (z=length).
 */
export function createThrusterConeGeometry(
  nozzleRadius = 0.14,
  tipRadius = 0.28,
  length = 0.9,
  radialSegments = 20,
  colorHex: string | number = 0x38bdf8
): THREE.BufferGeometry {
  const geom = new THREE.CylinderGeometry(tipRadius, nozzleRadius, length, radialSegments, 8, true);
  geom.rotateX(Math.PI * 0.5);
  geom.translate(0, 0, length * 0.5);

  const pos = geom.getAttribute('position');
  const col = new THREE.Color(colorHex);
  const colors = new Float32Array(pos.count * 3);

  for (let i = 0; i < pos.count; i++) {
    const z = pos.getZ(i);
    const t = Math.max(0, Math.min(1, z / Math.max(0.001, length)));
    // Bright hot core near nozzle, smooth falloff to 0 at exhaust tail
    const intensity = Math.pow(1 - t, 1.6);
    colors[i * 3] = col.r * intensity;
    colors[i * 3 + 1] = col.g * intensity;
    colors[i * 3 + 2] = col.b * intensity;
  }

  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const uv0 = geom.getAttribute('uv');
  if (uv0) {
    geom.setAttribute('uv1', uv0.clone());
  }
  return geom;
}
