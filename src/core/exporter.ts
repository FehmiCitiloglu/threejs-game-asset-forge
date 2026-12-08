import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import {
  applyPivotAlignment,
  cloneAssetGraph,
  isColliderObject,
  isSocketObject,
  mergeStaticVisualMeshesByMaterial,
  sanitizeGeometry,
} from './geometry-utils';
import { applySceneOverridesToBuiltAsset } from './overrides';
import type {
  BuiltGameAsset,
  EngineTarget,
  ExportArtifactFile,
  ExportOptions,
  ExportResult,
  GameAssetDefinition,
  HierarchyMode,
  VFXEmitterConfig,
} from './types';
import { validateGameAsset } from './validator';

export const ENGINE_EXPORT_PRESETS: Record<EngineTarget, ExportOptions> = {
  unreal: {
    target: 'unreal',
    format: 'glb',
    applyNamingConvention: true,
    hierarchyOverride: 'auto',
    includeColliders: true,
    ensureLightmapUV1: true,
    includeVFXBlueprint: true,
    scaleMultiplier: 1.0, // UE5 Interchange glTF automatically converts 1.0 glTF meter -> 100 Unreal cm
    forwardAxis: 'gltf-z-forward',
    maxTextureSize: 2048,
  },
  unity: {
    target: 'unity',
    format: 'glb',
    applyNamingConvention: true,
    hierarchyOverride: 'auto',
    includeColliders: true,
    ensureLightmapUV1: true,
    includeVFXBlueprint: true,
    scaleMultiplier: 1.0, // Unity native scale: 1 unit = 1 meter
    forwardAxis: 'gltf-z-forward',
    maxTextureSize: 2048,
  },
  raw: {
    target: 'raw',
    format: 'glb',
    applyNamingConvention: false,
    hierarchyOverride: 'auto',
    includeColliders: true,
    ensureLightmapUV1: false,
    includeVFXBlueprint: true,
    scaleMultiplier: 1.0,
    forwardAxis: 'gltf-z-forward',
    maxTextureSize: 2048,
  },
};

function sanitizeIdentifier(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, '') || 'Asset';
}

function formatAssetMeshName(baseName: string, target: EngineTarget, hasSkinnedMesh: boolean): string {
  const clean = sanitizeIdentifier(baseName);
  if (target === 'unreal') {
    const prefix = hasSkinnedMesh ? 'SK_' : 'SM_';
    return clean.startsWith(prefix) ? clean : `${prefix}${clean.replace(/^(SM|SK)_/, '')}`;
  }
  if (target === 'unity') {
    return clean.replace(/^(SM|SK)_/, '');
  }
  return clean;
}

function formatMaterialName(rawName: string, target: EngineTarget, fallbackIndex: number): string {
  const stripped = sanitizeIdentifier(rawName || `Material_${fallbackIndex}`).replace(
    /^(M_|MI_|Mat_)/i,
    ''
  );
  if (target === 'unreal') {
    return `M_${stripped}`;
  }
  if (target === 'unity') {
    return `Mat_${stripped}`;
  }
  return rawName || `M_${stripped}`;
}

function ensurePBRStandardMaterial(mat: THREE.Material): THREE.MeshStandardMaterial {
  if (mat instanceof THREE.MeshStandardMaterial) {
    return mat;
  }

  const anyMat = mat as unknown as Record<string, unknown>;
  return new THREE.MeshStandardMaterial({
    name: mat.name,
    color: anyMat.color instanceof THREE.Color ? anyMat.color.clone() : new THREE.Color(0xffffff),
    map: anyMat.map instanceof THREE.Texture ? anyMat.map : null,
    emissive:
      anyMat.emissive instanceof THREE.Color ? anyMat.emissive.clone() : new THREE.Color(0x000000),
    emissiveMap: anyMat.emissiveMap instanceof THREE.Texture ? anyMat.emissiveMap : null,
    roughness: 0.65,
    metalness: 0.0,
    transparent: mat.transparent,
    opacity: mat.opacity,
    alphaTest: mat.alphaTest,
    side: mat.side,
    vertexColors: mat.vertexColors,
  });
}

function remapAnimationTracks(
  animations: THREE.AnimationClip[],
  renameMap: Map<string, string>,
  scaleMultiplier: number
): THREE.AnimationClip[] {
  return animations.map((clip) => {
    const cloned = clip.clone();
    for (const track of cloned.tracks) {
      const dotIdx = track.name.indexOf('.');
      if (dotIdx > 0) {
        const nodeName = track.name.slice(0, dotIdx);
        const propPart = track.name.slice(dotIdx);
        const mapped = renameMap.get(nodeName);
        if (mapped) {
          track.name = `${mapped}${propPart}`;
        }
        if (scaleMultiplier !== 1 && propPart === '.position') {
          for (let i = 0; i < track.values.length; i++) {
            track.values[i] *= scaleMultiplier;
          }
        }
      }
    }
    return cloned;
  });
}

/**
 * Generates an engine-friendly companion `.vfx.json` blueprint describing all socket-attached
 * particle emitters in Unity (m/s, Shuriken/VFX Graph) and Unreal Engine 5 (cm/s, Niagara) units.
 */
function buildVFXBlueprintJson(
  assetName: string,
  target: EngineTarget,
  root: THREE.Object3D,
  emitters: VFXEmitterConfig[]
): string {
  root.updateMatrixWorld(true);
  const unitScale = target === 'unreal' ? 100 : 1;
  const unitName = target === 'unreal' ? 'cm (Unreal Niagara)' : 'm (Unity Shuriken / VFX Graph)';

  const serializedEmitters = emitters
    .filter((e) => e.enabled)
    .map((e) => {
      const node = e.targetNode ? root.getObjectByName(e.targetNode) : root;
      const worldPos = new THREE.Vector3();
      const worldQuat = new THREE.Quaternion();
      if (node) {
        node.getWorldPosition(worldPos);
        node.getWorldQuaternion(worldQuat);
      }

      const cStart = new THREE.Color(e.colorStart);
      const cEnd = new THREE.Color(e.colorEnd);

      return {
        name: e.name,
        preset: e.preset,
        attachSocket: e.targetNode || 'ROOT',
        socketPosition: [
          Math.round(worldPos.x * unitScale * 1000) / 1000,
          Math.round(worldPos.y * unitScale * 1000) / 1000,
          Math.round(worldPos.z * unitScale * 1000) / 1000,
        ],
        emissionDirection: e.direction,
        spawnRatePerSec: e.rate,
        lifetimeSec: e.lifetime,
        initialSpeed: Math.round(e.speed * unitScale * 1000) / 1000,
        coneSpreadNormalized: e.spread,
        sizeStart: Math.round(e.sizeStart * unitScale * 1000) / 1000,
        sizeEnd: Math.round(e.sizeEnd * unitScale * 1000) / 1000,
        gravityAccel: Math.round(e.gravity * unitScale * 1000) / 1000,
        blendMode: e.blending,
        colorStartHex: e.colorStart,
        colorEndHex: e.colorEnd,
        colorStartLinearRGB: [
          Number(cStart.r.toFixed(4)),
          Number(cStart.g.toFixed(4)),
          Number(cStart.b.toFixed(4)),
        ],
        colorEndLinearRGB: [
          Number(cEnd.r.toFixed(4)),
          Number(cEnd.g.toFixed(4)),
          Number(cEnd.b.toFixed(4)),
        ],
      };
    });

  return (
    JSON.stringify(
      {
        asset: assetName,
        targetEngine: target,
        units: unitName,
        emitterCount: serializedEmitters.length,
        emitters: serializedEmitters,
      },
      null,
      2
    ) + '\n'
  );
}

/**
 * Prepares a clean, engine-compliant clone of a built asset (including human overrides)
 * without mutating the live Studio scene.
 */
export function prepareAssetForExport(
  definition: GameAssetDefinition<any>,
  built: BuiltGameAsset,
  userOptions: Partial<ExportOptions> = {}
): {
  exportRoot: THREE.Group;
  animations: THREE.AnimationClip[];
  vfxEmitters: VFXEmitterConfig[];
  resolvedOptions: ExportOptions;
  primaryAssetName: string;
} {
  const target = userOptions.target ?? 'unreal';
  const preset = ENGINE_EXPORT_PRESETS[target];

  const defaultScale =
    target === 'unreal' && userOptions.format === 'obj' ? 100.0 : preset.scaleMultiplier ?? 1.0;

  const options: ExportOptions = {
    ...preset,
    ...userOptions,
    scaleMultiplier: userOptions.scaleMultiplier ?? defaultScale,
  };

  const clonedBuilt: BuiltGameAsset = {
    root: cloneAssetGraph(built.root),
    animations: built.animations ? built.animations.map((a) => a.clone()) : [],
    vfxEmitters: built.vfxEmitters ? structuredClone(built.vfxEmitters) : [],
  };

  // Apply non-destructive human Studio overrides if supplied
  const { animations: rawAnimations, vfxEmitters } = applySceneOverridesToBuiltAsset(
    clonedBuilt,
    options.overrideData,
    definition.name
  );

  let workingRoot = clonedBuilt.root;

  // 1. Align pivot in 1m authoring space
  applyPivotAlignment(workingRoot, definition.pivot);

  // 2. Filter out colliders if excluded, or ensure collider materials export as solid TRIANGLES (never LINES!)
  const toRemove: THREE.Object3D[] = [];
  let hasSkinnedMesh = false;

  workingRoot.traverse((node) => {
    if (node instanceof THREE.SkinnedMesh) {
      hasSkinnedMesh = true;
    }
    if (isColliderObject(node)) {
      if (options.includeColliders === false) {
        toRemove.push(node);
      } else if (node instanceof THREE.Mesh) {
        const solidColliderMat = new THREE.MeshStandardMaterial({
          name: target === 'unreal' ? 'M_CollisionHull' : 'Mat_Collider',
          color: 0x22c55e,
          roughness: 0.9,
          metalness: 0.0,
          wireframe: false,
        });
        node.material = solidColliderMat;
      }
    }
  });
  for (const r of toRemove) {
    r.parent?.remove(r);
  }

  const primaryAssetName = options.applyNamingConvention
    ? formatAssetMeshName(definition.name, target, hasSkinnedMesh)
    : sanitizeIdentifier(definition.name);

  // 3. Convert materials to strict PBR MeshStandardMaterial & apply engine material naming
  const seenMaterials = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  let matCounter = 0;

  workingRoot.traverse((node) => {
    if (!(node instanceof THREE.Mesh) || isColliderObject(node)) return;

    const convertOne = (m: THREE.Material): THREE.MeshStandardMaterial => {
      const existing = seenMaterials.get(m);
      if (existing) return existing;
      const pbr = ensurePBRStandardMaterial(m);
      if (options.applyNamingConvention) {
        pbr.name = formatMaterialName(pbr.name, target, matCounter++);
      } else if (!pbr.name) {
        pbr.name = `M_Surface_${matCounter++}`;
      }
      seenMaterials.set(m, pbr);
      return pbr;
    };

    if (Array.isArray(node.material)) {
      node.material = node.material.map(convertOne);
    } else if (node.material) {
      node.material = convertOne(node.material);
    }
  });

  // 4. Determine hierarchy mode (never collapse hierarchy if animations or SkinnedMesh exist unless forced)
  const effectiveHierarchy: HierarchyMode =
    options.hierarchyOverride && options.hierarchyOverride !== 'auto'
      ? options.hierarchyOverride
      : rawAnimations.length > 0 || hasSkinnedMesh
        ? 'preserve-hierarchy'
        : definition.hierarchy;

  const renameMap = new Map<string, string>();

  if (effectiveHierarchy === 'merge-by-material') {
    workingRoot = mergeStaticVisualMeshesByMaterial(workingRoot, primaryAssetName, {
      ensureUV1: options.ensureLightmapUV1,
    });
  } else {
    workingRoot.traverse((node) => {
      if (node instanceof THREE.Mesh && !isColliderObject(node)) {
        node.geometry = sanitizeGeometry(node.geometry, {
          ensureUV1: options.ensureLightmapUV1,
          weldVertices: !(node instanceof THREE.SkinnedMesh),
        });
      }
    });
  }

  workingRoot.name = primaryAssetName;

  // 5. Align collider names to engine convention (e.g. UBX_SM_SciFiCrate_00 for UE5!)
  let colliderIdx = 0;
  workingRoot.traverse((node) => {
    if (node instanceof THREE.Mesh && isColliderObject(node)) {
      const suffix = String(colliderIdx++).padStart(2, '0');
      if (options.applyNamingConvention) {
        if (target === 'unreal') {
          const prefixMatch = node.name.match(/^(UCX|UBX|USP|UCP)_/i);
          const prefix = prefixMatch ? prefixMatch[1].toUpperCase() : 'UCX';
          node.name = `${prefix}_${primaryAssetName}_${suffix}`;
        } else if (target === 'unity') {
          node.name = `Col_${primaryAssetName}_${suffix}`;
        }
      }
    }
  });

  // 6. Optional forward axis rotation (-90 deg around Y to map +Z forward -> +X forward)
  if (options.forwardAxis === 'unreal-x-forward') {
    const rotMatrix = new THREE.Matrix4().makeRotationY(-Math.PI / 2);
    if (effectiveHierarchy === 'merge-by-material' && rawAnimations.length === 0) {
      for (const child of workingRoot.children) {
        if (child instanceof THREE.Mesh) {
          child.geometry.applyMatrix4(rotMatrix);
        } else {
          child.applyMatrix4(rotMatrix);
        }
      }
    } else {
      workingRoot.rotation.y = -Math.PI / 2;
      workingRoot.updateMatrixWorld(true);
    }
  }

  // 7. Optional scale multiplier
  const scale = options.scaleMultiplier ?? 1.0;
  if (scale !== 1.0) {
    const scaleMat = new THREE.Matrix4().makeScale(scale, scale, scale);
    workingRoot.traverse((node) => {
      if (node === workingRoot) return;
      node.position.multiplyScalar(scale);
      if (node instanceof THREE.Mesh && !(node instanceof THREE.SkinnedMesh)) {
        node.geometry.applyMatrix4(scaleMat);
      }
    });
    workingRoot.updateMatrixWorld(true);
  }

  const exportedAnimations = remapAnimationTracks(rawAnimations, renameMap, scale);

  return {
    exportRoot: workingRoot,
    animations: exportedAnimations,
    vfxEmitters,
    resolvedOptions: options,
    primaryAssetName,
  };
}

function decodeDataUri(dataUri: string): { mimeType: string; bytes: Uint8Array } | null {
  const match = dataUri.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  const mimeType = match[1];
  const b64 = match[2];

  if (typeof Buffer !== 'undefined') {
    return { mimeType, bytes: new Uint8Array(Buffer.from(b64, 'base64')) };
  }
  const binStr = atob(b64);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return { mimeType, bytes };
}

function generateMtlContent(root: THREE.Object3D): string {
  const lines: string[] = ['# Generated by Three.js Game Asset Forge'];
  const exported = new Set<string>();

  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    const mats = Array.isArray(node.material) ? node.material : [node.material];
    for (const mat of mats) {
      if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
      const name = mat.name || 'M_Default';
      if (exported.has(name)) continue;
      exported.add(name);

      const c = mat.color;
      lines.push('');
      lines.push(`newmtl ${name}`);
      lines.push(`Kd ${c.r.toFixed(4)} ${c.g.toFixed(4)} ${c.b.toFixed(4)}`);
      lines.push(`Ke ${mat.emissive.r.toFixed(4)} ${mat.emissive.g.toFixed(4)} ${mat.emissive.b.toFixed(4)}`);
      lines.push(`Pr ${mat.roughness.toFixed(4)}`);
      lines.push(`Pm ${mat.metalness.toFixed(4)}`);
      lines.push(`d ${mat.opacity.toFixed(4)}`);
    }
  });

  return lines.join('\n') + '\n';
}

export async function exportGameAsset(
  definition: GameAssetDefinition<any>,
  params: Record<string, unknown> = definition.defaultParams,
  userOptions: Partial<ExportOptions> = {}
): Promise<ExportResult> {
  const effectiveParams = {
    ...definition.defaultParams,
    ...(userOptions.overrideData?.params ?? {}),
    ...params,
  };
  const built = definition.build(effectiveParams);

  try {
    const { exportRoot, animations, vfxEmitters, resolvedOptions, primaryAssetName } =
      prepareAssetForExport(definition, built, userOptions);

    const activeVfx = vfxEmitters.filter((e) => e.enabled);
    const report = validateGameAsset(exportRoot, definition, animations, activeVfx.length);
    const auxiliaryFiles: ExportArtifactFile[] = [];

    if (resolvedOptions.includeVFXBlueprint !== false && activeVfx.length > 0) {
      auxiliaryFiles.push({
        filename: `${primaryAssetName}.vfx.json`,
        mimeType: 'application/json',
        data: buildVFXBlueprintJson(primaryAssetName, resolvedOptions.target, exportRoot, activeVfx),
      });
    }

    if (resolvedOptions.format === 'obj') {
      const objScene = new THREE.Group();
      objScene.name = primaryAssetName;
      for (const child of exportRoot.children) {
        if (isSocketObject(child)) continue;
        if (isColliderObject(child) && !resolvedOptions.includeColliders) continue;
        objScene.add(child.clone(true));
      }

      const objExporter = new OBJExporter();
      const rawObj = objExporter.parse(objScene);
      const mtlFilename = `${primaryAssetName}.mtl`;
      const objWithMtl = `mtllib ${mtlFilename}\n${rawObj}`;

      auxiliaryFiles.push({
        filename: mtlFilename,
        mimeType: 'text/plain',
        data: generateMtlContent(objScene),
      });

      return {
        assetId: definition.id,
        target: resolvedOptions.target,
        format: 'obj',
        primaryFile: {
          filename: `${primaryAssetName}.obj`,
          mimeType: 'text/plain',
          data: objWithMtl,
        },
        auxiliaryFiles,
        report,
      };
    }

    const gltfExporter = new GLTFExporter();
    const isBinary = resolvedOptions.format === 'glb';

    const exportScene = new THREE.Scene();
    exportScene.name = primaryAssetName;
    for (const child of [...exportRoot.children]) {
      exportScene.add(child);
    }

    const gltfResult = await gltfExporter.parseAsync(exportScene, {
      binary: isBinary,
      animations,
      onlyVisible: true,
      maxTextureSize: resolvedOptions.maxTextureSize ?? 2048,
      trs: animations.length > 0,
    });

    if (isBinary) {
      const arrayBuffer = gltfResult as ArrayBuffer;
      return {
        assetId: definition.id,
        target: resolvedOptions.target,
        format: 'glb',
        primaryFile: {
          filename: `${primaryAssetName}.glb`,
          mimeType: 'model/gltf-binary',
          data: new Uint8Array(arrayBuffer),
        },
        auxiliaryFiles,
        report,
      };
    }

    const gltfJson = gltfResult as Record<string, any>;

    if (Array.isArray(gltfJson.buffers)) {
      gltfJson.buffers.forEach((buf: Record<string, any>, idx: number) => {
        if (typeof buf.uri === 'string' && buf.uri.startsWith('data:')) {
          const decoded = decodeDataUri(buf.uri);
          if (decoded) {
            const binFilename =
              gltfJson.buffers.length === 1
                ? `${primaryAssetName}.bin`
                : `${primaryAssetName}_${idx}.bin`;
            buf.uri = binFilename;
            auxiliaryFiles.push({
              filename: binFilename,
              mimeType: 'application/octet-stream',
              data: decoded.bytes,
            });
          }
        }
      });
    }

    if (Array.isArray(gltfJson.images)) {
      gltfJson.images.forEach((img: Record<string, any>, idx: number) => {
        if (typeof img.uri === 'string' && img.uri.startsWith('data:')) {
          const decoded = decodeDataUri(img.uri);
          if (decoded) {
            const ext = decoded.mimeType === 'image/jpeg' ? 'jpg' : 'png';
            const rawTexName =
              gltfJson.textures?.find((t: any) => t.source === idx)?.name ||
              `${primaryAssetName}_Tex_${idx}`;
            const texFilename = `${sanitizeIdentifier(rawTexName)}.${ext}`;
            img.uri = texFilename;
            auxiliaryFiles.push({
              filename: texFilename,
              mimeType: decoded.mimeType,
              data: decoded.bytes,
            });
          }
        }
      });
    }

    return {
      assetId: definition.id,
      target: resolvedOptions.target,
      format: 'gltf',
      primaryFile: {
        filename: `${primaryAssetName}.gltf`,
        mimeType: 'model/gltf+json',
        data: JSON.stringify(gltfJson, null, 2),
      },
      auxiliaryFiles,
      report,
    };
  } finally {
    built.dispose?.();
  }
}
