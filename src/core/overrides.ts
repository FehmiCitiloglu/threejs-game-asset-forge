import * as THREE from 'three';
import { createBoxCollider, createSocket, isColliderObject, isSocketObject } from './geometry-utils';
import type {
  AddedNodeKind,
  AddedNodeSpec,
  BuiltGameAsset,
  MaterialOverride,
  SceneOverrideData,
  SerializedAnimationClip,
  SerializedKeyframeTrack,
  TrackInterpolationMode,
  VFXEmitterConfig,
  VFXPresetType,
} from './types';
import { createShockwaveRingGeometry, createSlashArcGeometry } from './vfx-mesh-helpers';

/**
 * Ensures every node under `root` has a deterministic, unique `.name` so both
 * Blender-style Outliner selection, Transform gizmo overrides, and AnimationClips
 * can address every single sub-part reliably (even if AI code omitted `mesh.name`).
 */
export function ensureUniqueNodeNames(root: THREE.Group): void {
  const used = new Set<string>();
  const counters = new Map<string, number>();

  root.traverse((node) => {
    if (node === root) {
      if (!node.name) node.name = 'AssetRoot';
      used.add(node.name);
      return;
    }

    let base = node.name?.trim();
    if (!base) {
      if (node instanceof THREE.Mesh) {
        const gType = node.geometry.type.replace(/BufferGeometry|Geometry/g, '') || 'Mesh';
        base = gType;
      } else {
        base = 'Group';
      }
    }

    if (!used.has(base)) {
      node.name = base;
      used.add(base);
      return;
    }

    let idx = (counters.get(base) ?? 1) + 1;
    while (used.has(`${base}_${String(idx).padStart(2, '0')}`)) {
      idx++;
    }
    counters.set(base, idx);
    const unique = `${base}_${String(idx).padStart(2, '0')}`;
    node.name = unique;
    used.add(unique);
  });
}

export function createEmptyOverrideData(assetId: string): SceneOverrideData {
  return {
    assetId,
    updatedAt: new Date().toISOString(),
    nodeTransforms: {},
    addedNodes: [],
    deletedNodes: [],
    materialOverrides: {},
    customAnimations: [],
    vfxEmitters: [],
  };
}

export function hasAnyOverrides(data: SceneOverrideData | null | undefined): boolean {
  if (!data) return false;
  return (
    Object.keys(data.nodeTransforms).length > 0 ||
    data.addedNodes.length > 0 ||
    data.deletedNodes.length > 0 ||
    Object.keys(data.materialOverrides).length > 0 ||
    data.customAnimations.length > 0 ||
    data.vfxEmitters.length > 0 ||
    (data.params !== undefined && Object.keys(data.params).length > 0)
  );
}

export function createDefaultVFXEmitter(
  preset: VFXPresetType,
  targetNode = '',
  index = 1
): VFXEmitterConfig {
  const id = `vfx_${Date.now().toString(36)}_${index}`;
  const presets: Record<VFXPresetType, Omit<VFXEmitterConfig, 'id' | 'targetNode'>> = {
    fire: {
      name: `VFX_Fire_${index}`,
      preset: 'fire',
      enabled: true,
      rate: 45,
      lifetime: 0.85,
      speed: 0.9,
      spread: 0.32,
      sizeStart: 0.22,
      sizeEnd: 0.04,
      colorStart: '#fde047',
      colorEnd: '#ef4444',
      gravity: 1.4,
      direction: 'local-y',
      blending: 'additive',
    },
    sparks: {
      name: `VFX_Sparks_${index}`,
      preset: 'sparks',
      enabled: true,
      rate: 35,
      lifetime: 0.65,
      speed: 2.8,
      spread: 0.65,
      sizeStart: 0.065,
      sizeEnd: 0.015,
      colorStart: '#fef08a',
      colorEnd: '#f97316',
      gravity: -6.5,
      direction: 'local-z',
      blending: 'additive',
    },
    smoke: {
      name: `VFX_Smoke_${index}`,
      preset: 'smoke',
      enabled: true,
      rate: 22,
      lifetime: 1.9,
      speed: 0.55,
      spread: 0.38,
      sizeStart: 0.16,
      sizeEnd: 0.52,
      colorStart: '#94a3b8',
      colorEnd: '#1e293b',
      gravity: 0.45,
      direction: 'local-y',
      blending: 'normal',
    },
    'muzzle-flash': {
      name: `VFX_MuzzleFlash_${index}`,
      preset: 'muzzle-flash',
      enabled: true,
      rate: 55,
      lifetime: 0.16,
      speed: 4.5,
      spread: 0.22,
      sizeStart: 0.24,
      sizeEnd: 0.03,
      colorStart: '#e0f2fe',
      colorEnd: '#38bdf8',
      gravity: 0,
      direction: 'local-z',
      blending: 'additive',
    },
    'energy-aura': {
      name: `VFX_EnergyAura_${index}`,
      preset: 'energy-aura',
      enabled: true,
      rate: 40,
      lifetime: 1.2,
      speed: 0.45,
      spread: 1.0,
      sizeStart: 0.12,
      sizeEnd: 0.02,
      colorStart: '#38bdf8',
      colorEnd: '#a855f7',
      gravity: 0.2,
      direction: 'radial',
      blending: 'additive',
    },
    thruster: {
      name: `VFX_Thruster_${index}`,
      preset: 'thruster',
      enabled: true,
      rate: 75,
      lifetime: 0.28,
      speed: 3.6,
      spread: 0.12,
      sizeStart: 0.18,
      sizeEnd: 0.03,
      colorStart: '#7dd3fc',
      colorEnd: '#2563eb',
      gravity: 0,
      direction: 'local-z',
      blending: 'additive',
    },
  };

  return {
    id,
    targetNode,
    ...presets[preset],
  };
}

export function buildAddedNodeObject(spec: AddedNodeSpec, assetBaseName = 'Asset'): THREE.Object3D {
  let obj: THREE.Object3D;

  if (spec.kind === 'socket') {
    obj = createSocket(spec.name);
  } else if (spec.kind === 'collider-box') {
    obj = createBoxCollider(assetBaseName, [1, 1, 1], [0, 0, 0], 0);
    obj.name = spec.name;
  } else if (spec.kind === 'collider-sphere') {
    const geom = new THREE.SphereGeometry(0.5, 16, 12);
    const mat = new THREE.MeshBasicMaterial({
      name: 'M_ColliderDebug',
      color: 0x22c55e,
      wireframe: true,
      transparent: true,
      opacity: 0.35,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = spec.name.startsWith('USP_') ? spec.name : `USP_${assetBaseName}_00`;
    mesh.userData.isCollider = true;
    mesh.userData.colliderType = 'sphere';
    obj = mesh;
  } else {
    let geometry: THREE.BufferGeometry;
    switch (spec.kind) {
      case 'cylinder':
        geometry = new THREE.CylinderGeometry(0.25, 0.25, 0.8, 20);
        break;
      case 'sphere':
        geometry = new THREE.SphereGeometry(0.35, 24, 16);
        break;
      case 'cone':
        geometry = new THREE.ConeGeometry(0.3, 0.7, 20);
        break;
      case 'torus':
        geometry = new THREE.TorusGeometry(0.35, 0.1, 14, 28);
        break;
      case 'capsule':
        geometry = new THREE.CapsuleGeometry(0.22, 0.45, 8, 16);
        break;
      case 'vfx-slash':
        geometry = createSlashArcGeometry({ colorHex: spec.material?.color ?? '#38bdf8' });
        break;
      case 'vfx-ring':
        geometry = createShockwaveRingGeometry(0.35, 0.9, 0.14, 32, spec.material?.color ?? '#38bdf8');
        break;
      case 'box':
      default:
        geometry = new THREE.BoxGeometry(0.5, 0.5, 0.5);
        break;
    }

    const isVfxMesh = spec.kind === 'vfx-slash' || spec.kind === 'vfx-ring';
    const matName = spec.materialName || (isVfxMesh ? `M_VFX_${spec.name}` : `M_Kitbash_${spec.name}`);
    const mat = new THREE.MeshStandardMaterial({
      name: matName,
      color: new THREE.Color(spec.material?.color ?? (isVfxMesh ? '#ffffff' : '#64748b')),
      roughness: spec.material?.roughness ?? (isVfxMesh ? 0.2 : 0.45),
      metalness: spec.material?.metalness ?? (isVfxMesh ? 0.0 : 0.6),
      emissive: new THREE.Color(
        spec.material?.emissive ?? (isVfxMesh ? (spec.material?.color ?? '#38bdf8') : '#000000')
      ),
      emissiveIntensity: spec.material?.emissiveIntensity ?? (isVfxMesh ? 2.0 : 1.0),
      flatShading: Boolean(spec.material?.flatShading),
      side: isVfxMesh || spec.material?.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
      vertexColors: isVfxMesh,
    });

    const mesh = new THREE.Mesh(geometry, mat);
    mesh.name = spec.name;
    mesh.castShadow = !isVfxMesh;
    mesh.receiveShadow = !isVfxMesh;
    obj = mesh;
  }

  obj.position.fromArray(spec.position);
  obj.quaternion.fromArray(spec.quaternion);
  obj.scale.fromArray(spec.scale);
  obj.userData.addedNodeId = spec.id;
  obj.userData.addedNodeKind = spec.kind;
  return obj;
}

export function applyMaterialOverride(
  mat: THREE.MeshStandardMaterial,
  ov: MaterialOverride
): void {
  if (ov.color !== undefined) mat.color.set(ov.color);
  if (ov.metalness !== undefined) mat.metalness = ov.metalness;
  if (ov.roughness !== undefined) mat.roughness = ov.roughness;
  if (ov.emissive !== undefined) mat.emissive.set(ov.emissive);
  if (ov.emissiveIntensity !== undefined) mat.emissiveIntensity = ov.emissiveIntensity;
  if (ov.flatShading !== undefined && mat.flatShading !== ov.flatShading) {
    mat.flatShading = ov.flatShading;
    mat.needsUpdate = true;
  }
  if (ov.doubleSided !== undefined) {
    mat.side = ov.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
    mat.needsUpdate = true;
  }
}

function toThreeInterpolation(mode: TrackInterpolationMode): THREE.InterpolationModes {
  if (mode === 'step') return THREE.InterpolateDiscrete;
  if (mode === 'smooth') return THREE.InterpolateSmooth;
  return THREE.InterpolateLinear;
}

function fromThreeInterpolation(mode: THREE.InterpolationModes): TrackInterpolationMode {
  if (mode === THREE.InterpolateDiscrete) return 'step';
  if (mode === THREE.InterpolateSmooth) return 'smooth';
  return 'linear';
}

export function serializeAnimationClip(clip: THREE.AnimationClip): SerializedAnimationClip {
  const tracks: SerializedKeyframeTrack[] = [];

  for (const track of clip.tracks) {
    const dot = track.name.lastIndexOf('.');
    if (dot <= 0) continue;
    const nodeName = track.name.slice(0, dot);
    const prop = track.name.slice(dot + 1);
    if (prop !== 'position' && prop !== 'quaternion' && prop !== 'scale') continue;

    tracks.push({
      nodeName,
      property: prop,
      interpolation: fromThreeInterpolation(track.getInterpolation()),
      times: Array.from(track.times, (t) => Math.round(t * 10000) / 10000),
      values: Array.from(track.values, (v) => Math.round(v * 10000) / 10000),
    });
  }

  return {
    name: clip.name || 'Clip',
    duration: Math.max(0.1, Math.round(clip.duration * 1000) / 1000),
    tracks,
  };
}

export function deserializeAnimationClip(data: SerializedAnimationClip): THREE.AnimationClip {
  const threeTracks: THREE.KeyframeTrack[] = [];

  for (const t of data.tracks) {
    if (t.times.length === 0) continue;
    const trackName = `${t.nodeName}.${t.property}`;
    const interp = toThreeInterpolation(t.interpolation);
    // Smooth cubic interpolation requires >= 3 keyframes; fall back cleanly to linear for 1-2 keys
    const safeInterp =
      interp === THREE.InterpolateSmooth && t.times.length < 3 ? THREE.InterpolateLinear : interp;

    if (t.property === 'quaternion') {
      threeTracks.push(new THREE.QuaternionKeyframeTrack(trackName, t.times, t.values, safeInterp));
    } else {
      threeTracks.push(new THREE.VectorKeyframeTrack(trackName, t.times, t.values, safeInterp));
    }
  }

  return new THREE.AnimationClip(data.name, data.duration, threeTracks);
}

/**
 * Applies saved human overrides (deleted nodes, added primitives/sockets/colliders,
 * gizmo transform overrides, PBR material overrides, timeline animations, and VFX emitters)
 * onto a built procedural asset!
 */
export function applySceneOverridesToBuiltAsset(
  built: BuiltGameAsset,
  overrideData: SceneOverrideData | null | undefined,
  assetBaseName = 'Asset'
): {
  animations: THREE.AnimationClip[];
  vfxEmitters: VFXEmitterConfig[];
} {
  ensureUniqueNodeNames(built.root);

  const baseAnimations = built.animations ? built.animations.map((c) => c.clone()) : [];
  const baseVfx = built.vfxEmitters ? structuredClone(built.vfxEmitters) : [];

  if (!overrideData) {
    return { animations: baseAnimations, vfxEmitters: baseVfx };
  }

  // 1. Remove deleted nodes
  if (overrideData.deletedNodes.length > 0) {
    const deletedSet = new Set(overrideData.deletedNodes);
    const toRemove: THREE.Object3D[] = [];
    built.root.traverse((node) => {
      if (node !== built.root && deletedSet.has(node.name)) {
        toRemove.push(node);
      }
    });
    for (const r of toRemove) {
      r.parent?.remove(r);
    }
  }

  // 2. Spawn user-added primitives / sockets / colliders / VFX meshes
  for (const spec of overrideData.addedNodes) {
    const parent =
      (spec.parentName && spec.parentName !== built.root.name
        ? built.root.getObjectByName(spec.parentName)
        : null) ?? built.root;
    const addedObj = buildAddedNodeObject(spec, assetBaseName);
    parent.add(addedObj);
  }

  // 3. Apply gizmo node transform overrides
  for (const [nodeName, tf] of Object.entries(overrideData.nodeTransforms)) {
    const target = nodeName === built.root.name ? built.root : built.root.getObjectByName(nodeName);
    if (!target) continue;
    target.position.fromArray(tf.position);
    target.quaternion.fromArray(tf.quaternion);
    target.scale.fromArray(tf.scale);
    if (tf.visible !== undefined) {
      target.visible = tf.visible;
    }
  }

  // 4. Apply PBR material overrides by material name
  if (Object.keys(overrideData.materialOverrides).length > 0) {
    built.root.traverse((node) => {
      if (!(node instanceof THREE.Mesh) || isColliderObject(node) || isSocketObject(node)) return;
      const mats = Array.isArray(node.material) ? node.material : [node.material];
      for (const m of mats) {
        if (m instanceof THREE.MeshStandardMaterial && m.name) {
          const ov = overrideData.materialOverrides[m.name];
          if (ov) applyMaterialOverride(m, ov);
        }
      }
    });
  }

  built.root.updateMatrixWorld(true);

  // 5. Merge or replace animations (custom timeline clips override clips with same name, or append)
  let finalAnimations = baseAnimations;
  if (overrideData.customAnimations.length > 0) {
    const byName = new Map<string, THREE.AnimationClip>();
    for (const c of baseAnimations) byName.set(c.name, c);
    for (const serialized of overrideData.customAnimations) {
      byName.set(serialized.name, deserializeAnimationClip(serialized));
    }
    finalAnimations = Array.from(byName.values());
  }

  // 6. VFX emitters (use override list if non-empty, else base asset defaults)
  const finalVfx =
    overrideData.vfxEmitters.length > 0 ? structuredClone(overrideData.vfxEmitters) : baseVfx;

  return {
    animations: finalAnimations,
    vfxEmitters: finalVfx,
  };
}

export function createAddedNodeDefaultSpec(
  kind: AddedNodeKind,
  existingRoot: THREE.Object3D,
  parentName: string
): AddedNodeSpec {
  const labelMap: Record<AddedNodeKind, string> = {
    box: 'BoxPart',
    cylinder: 'CylinderPart',
    sphere: 'SpherePart',
    cone: 'ConePart',
    torus: 'TorusPart',
    capsule: 'CapsulePart',
    socket: 'SOCKET_Attach',
    'collider-box': 'UBX_Custom_00',
    'collider-sphere': 'USP_Custom_00',
    'vfx-slash': 'VFX_SlashArc',
    'vfx-ring': 'VFX_ShockwaveRing',
  };

  const base = labelMap[kind];
  let idx = 1;
  let candidate = base;
  while (existingRoot.getObjectByName(candidate)) {
    idx++;
    candidate =
      kind === 'socket'
        ? `SOCKET_Attach_${idx}`
        : kind.startsWith('collider')
          ? `${base.slice(0, -2)}${String(idx).padStart(2, '0')}`
          : `${base}_${String(idx).padStart(2, '0')}`;
  }

  return {
    id: `node_${Date.now().toString(36)}_${idx}`,
    name: candidate,
    parentName,
    kind,
    position: [0, kind === 'socket' ? 0.5 : 0.4, 0],
    quaternion: [0, 0, 0, 1],
    scale: [1, 1, 1],
  };
}
