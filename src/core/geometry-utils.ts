import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import type { PivotMode } from './types';

const COLLIDER_PREFIX_REGEX = /^(UCX|UBX|USP|UCP|COL)_/i;
const SOCKET_PREFIX_REGEX = /^SOCKET_/i;

export function isColliderObject(obj: THREE.Object3D): boolean {
  return Boolean(obj.userData?.isCollider) || COLLIDER_PREFIX_REGEX.test(obj.name);
}

export function isSocketObject(obj: THREE.Object3D): boolean {
  return Boolean(obj.userData?.isSocket) || SOCKET_PREFIX_REGEX.test(obj.name);
}

/**
 * Creates a clean attachment socket (exported as an empty node transform in glTF).
 * In Unreal Engine: SOCKET_<Name> can be snapped/attached to in Blueprints or Skeletal/Static setups.
 * In Unity: Arrives as a named child GameObject Transform (e.g. SOCKET_Muzzle).
 */
export function createSocket(
  name: string,
  position: THREE.Vector3Tuple = [0, 0, 0],
  rotationEuler: THREE.Vector3Tuple = [0, 0, 0]
): THREE.Object3D {
  const cleanName = name.startsWith('SOCKET_') ? name : `SOCKET_${name}`;
  const socket = new THREE.Object3D();
  socket.name = cleanName;
  socket.position.set(...position);
  socket.rotation.set(...rotationEuler);
  socket.userData.isSocket = true;
  return socket;
}

/**
 * Creates a custom box collision hull following Unreal Engine's UBX_<AssetName>_<Index> convention,
 * and tagged with userData.isCollider for Unity/Studio visualization.
 */
export function createBoxCollider(
  assetBaseName: string,
  size: THREE.Vector3Tuple,
  center: THREE.Vector3Tuple = [0, size[1] / 2, 0],
  index = 0
): THREE.Mesh {
  const geometry = new THREE.BoxGeometry(size[0], size[1], size[2]);
  geometry.translate(center[0], center[1], center[2]);

  const material = new THREE.MeshBasicMaterial({
    color: 0x22c55e,
    wireframe: true,
    transparent: true,
    opacity: 0.35,
    depthWrite: false,
  });
  material.name = 'M_ColliderDebug';

  const suffix = String(index).padStart(2, '0');
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = `UBX_${assetBaseName}_${suffix}`;
  mesh.userData.isCollider = true;
  mesh.userData.colliderType = 'box';
  return mesh;
}

/**
 * Creates a convex hull/custom mesh collider following Unreal's UCX_<AssetName>_<Index> convention.
 */
export function createConvexCollider(
  assetBaseName: string,
  geometry: THREE.BufferGeometry,
  index = 0
): THREE.Mesh {
  const mat = new THREE.MeshBasicMaterial({
    color: 0x22c55e,
    wireframe: true,
    transparent: true,
    opacity: 0.35,
    depthWrite: false,
  });
  mat.name = 'M_ColliderDebug';

  const suffix = String(index).padStart(2, '0');
  const mesh = new THREE.Mesh(geometry, mat);
  mesh.name = `UCX_${assetBaseName}_${suffix}`;
  mesh.userData.isCollider = true;
  mesh.userData.colliderType = 'convex';
  return mesh;
}

/**
 * Computes the world-space bounding box of visual meshes only (excluding debug colliders & sockets).
 */
export function computeVisualBoundingBox(root: THREE.Object3D): THREE.Box3 {
  root.updateWorldMatrix(true, true);
  const box = new THREE.Box3();
  const tempBox = new THREE.Box3();
  let hasVisualMesh = false;

  root.traverse((child) => {
    if (child instanceof THREE.Mesh && !isColliderObject(child)) {
      const geom = child.geometry;
      if (!geom.boundingBox) {
        geom.computeBoundingBox();
      }
      if (geom.boundingBox) {
        tempBox.copy(geom.boundingBox).applyMatrix4(child.matrixWorld);
        box.union(tempBox);
        hasVisualMesh = true;
      }
    }
  });

  if (!hasVisualMesh) {
    box.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0));
  }

  return box;
}

/**
 * Aligns all direct children of `root` so that `(0, 0, 0)` matches the requested PivotMode.
 * Moves visual meshes, colliders, and sockets together so relative offsets stay intact.
 */
export function applyPivotAlignment(root: THREE.Group, mode: PivotMode): THREE.Vector3 {
  if (mode === 'origin') {
    return new THREE.Vector3(0, 0, 0);
  }

  // Ensure root starts at identity while measuring local asset space
  const savedPos = root.position.clone();
  const savedQuat = root.quaternion.clone();
  const savedScale = root.scale.clone();
  root.position.set(0, 0, 0);
  root.quaternion.identity();
  root.scale.set(1, 1, 1);
  root.updateMatrixWorld(true);

  const box = computeVisualBoundingBox(root);
  const center = new THREE.Vector3();
  box.getCenter(center);

  const offset = new THREE.Vector3();
  if (mode === 'bottom-center') {
    offset.set(-center.x, -box.min.y, -center.z);
  } else if (mode === 'center') {
    offset.set(-center.x, -center.y, -center.z);
  }

  if (offset.lengthSq() > 1e-10) {
    for (const child of root.children) {
      child.position.add(offset);
    }
  }

  root.position.copy(savedPos);
  root.quaternion.copy(savedQuat);
  root.scale.copy(savedScale);
  root.updateMatrixWorld(true);

  return offset;
}

/**
 * Ensures a BufferGeometry has normals, UVs (UV0), optional UV1 (for Unity/Unreal lightmaps),
 * and indexed vertices so glTF/OBJ exporters produce clean game-ready meshes.
 */
export function sanitizeGeometry(
  geometry: THREE.BufferGeometry,
  options: { ensureUV1?: boolean; weldVertices?: boolean } = {}
): THREE.BufferGeometry {
  let geom = geometry.clone();

  if (!geom.getAttribute('normal')) {
    geom.computeVertexNormals();
  }

  const posAttr = geom.getAttribute('position');
  if (posAttr && !geom.getAttribute('uv')) {
    // Generate simple planar/box fallback UV0 so engines never fail shader/lightmap compilation
    const uvs = new Float32Array(posAttr.count * 2);
    const normAttr = geom.getAttribute('normal');
    for (let i = 0; i < posAttr.count; i++) {
      const x = posAttr.getX(i);
      const y = posAttr.getY(i);
      const z = posAttr.getZ(i);
      const nx = normAttr ? Math.abs(normAttr.getX(i)) : 0;
      const ny = normAttr ? Math.abs(normAttr.getY(i)) : 1;
      const nz = normAttr ? Math.abs(normAttr.getZ(i)) : 0;

      if (ny >= nx && ny >= nz) {
        uvs[i * 2] = x * 0.5 + 0.5;
        uvs[i * 2 + 1] = z * 0.5 + 0.5;
      } else if (nx >= ny && nx >= nz) {
        uvs[i * 2] = z * 0.5 + 0.5;
        uvs[i * 2 + 1] = y * 0.5 + 0.5;
      } else {
        uvs[i * 2] = x * 0.5 + 0.5;
        uvs[i * 2 + 1] = y * 0.5 + 0.5;
      }
    }
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  }

  if (options.ensureUV1 && geom.getAttribute('uv') && !geom.getAttribute('uv1')) {
    const uv0 = geom.getAttribute('uv');
    geom.setAttribute('uv1', uv0.clone());
  }

  if (options.weldVertices !== false && !geom.index) {
    geom = mergeVertices(geom, 1e-5);
  }

  return geom;
}

/**
 * Normalizes geometry attributes across a list of BufferGeometries so `mergeGeometries` succeeds
 * even if one primitive had `uv1` or `tangent` and another did not.
 */
function harmonizeGeometriesForMerge(
  geometries: THREE.BufferGeometry[],
  ensureUV1: boolean
): THREE.BufferGeometry[] {
  // Convert all to non-indexed temporarily if mixed indexed/non-indexed, then weld cleanly
  const prepared = geometries.map((g) => {
    const clean = sanitizeGeometry(g, { ensureUV1, weldVertices: false });
    return clean.index ? clean.toNonIndexed() : clean;
  });

  // Keep only common standard attributes: position, normal, uv, uv1, color
  const hasColor = prepared.some((g) => Boolean(g.getAttribute('color')));
  const hasUV1 = ensureUV1 || prepared.some((g) => Boolean(g.getAttribute('uv1')));

  for (const g of prepared) {
    const count = g.getAttribute('position').count;
    if (hasColor && !g.getAttribute('color')) {
      const white = new Float32Array(count * 3).fill(1);
      g.setAttribute('color', new THREE.BufferAttribute(white, 3));
    }
    if (hasUV1 && !g.getAttribute('uv1')) {
      const uv0 = g.getAttribute('uv');
      g.setAttribute('uv1', uv0.clone());
    }
    // Strip non-standard extra attributes (like tangent on only one primitive) to prevent merge mismatch
    for (const attrName of Object.keys(g.attributes)) {
      if (!['position', 'normal', 'uv', 'uv1', 'color'].includes(attrName)) {
        g.deleteAttribute(attrName);
      }
    }
  }

  return prepared.map((g) => mergeVertices(g, 1e-5));
}

/**
 * Deep-clones an asset hierarchy while also cloning geometries so mutations (baking/scaling/UV1)
 * during export never mutate the live Studio scene objects.
 */
export function cloneAssetGraph(root: THREE.Group): THREE.Group {
  const cloned = root.clone(true);
  const materialClones = new Map<THREE.Material, THREE.Material>();

  const cloneMatShared = (m: THREE.Material): THREE.Material => {
    const cached = materialClones.get(m);
    if (cached) return cached;
    const c = m.clone();
    materialClones.set(m, c);
    return c;
  };

  cloned.traverse((node) => {
    if (node instanceof THREE.Mesh) {
      node.geometry = node.geometry.clone();
      if (Array.isArray(node.material)) {
        node.material = node.material.map(cloneMatShared);
      } else if (node.material) {
        node.material = cloneMatShared(node.material);
      }
    }
  });
  return cloned;
}

/**
 * Merges all static visual meshes in `root` grouped by Material into ONE clean `THREE.Mesh`
 * with submesh material slots (`geometry.groups` + `Material[]`).
 *
 * Result in engines:
 * - Unreal Engine 5: Imports as 1 StaticMesh (`SM_<Name>`) with N clean Material Slots.
 * - Unity: Imports as 1 MeshFilter + 1 MeshRenderer with N Material Slots (minimal draw calls).
 *
 * Preserves all `SOCKET_*` transforms and `UCX_*`/`UBX_*`/`USP_*` collision meshes as direct children!
 */
export function mergeStaticVisualMeshesByMaterial(
  root: THREE.Group,
  mergedMeshName: string,
  options: { ensureUV1?: boolean } = {}
): THREE.Group {
  const outputRoot = new THREE.Group();
  outputRoot.name = root.name || mergedMeshName;
  outputRoot.userData = { ...root.userData };

  root.updateWorldMatrix(true, true);
  const rootInverse = root.matrixWorld.clone().invert();

  const buckets = new Map<string, { material: THREE.Material; geometries: THREE.BufferGeometry[] }>();
  const preservedNodes: THREE.Object3D[] = [];

  root.traverse((node) => {
    if (node === root) return;

    if (isSocketObject(node)) {
      const socketClone = new THREE.Object3D();
      socketClone.name = node.name;
      socketClone.userData = { ...node.userData };
      const relMatrix = rootInverse.clone().multiply(node.matrixWorld);
      relMatrix.decompose(socketClone.position, socketClone.quaternion, socketClone.scale);
      preservedNodes.push(socketClone);
      return;
    }

    if (node instanceof THREE.Mesh && isColliderObject(node)) {
      const colClone = node.clone();
      colClone.geometry = node.geometry.clone();
      const relMatrix = rootInverse.clone().multiply(node.matrixWorld);
      colClone.geometry.applyMatrix4(relMatrix);
      colClone.position.set(0, 0, 0);
      colClone.quaternion.identity();
      colClone.scale.set(1, 1, 1);
      preservedNodes.push(colClone);
      return;
    }

    if (node instanceof THREE.Mesh && !(node instanceof THREE.SkinnedMesh)) {
      const relMatrix = rootInverse.clone().multiply(node.matrixWorld);
      const isNegativeDet = relMatrix.determinant() < 0;

      const pushBucket = (mat: THREE.Material, geomSlice: THREE.BufferGeometry) => {
        geomSlice.applyMatrix4(relMatrix);
        if (isNegativeDet && geomSlice.index) {
          // Fix inverted winding order caused by mirrored negative scale!
          const idx = geomSlice.index.array;
          for (let i = 0; i < idx.length; i += 3) {
            const tmp = idx[i + 1];
            idx[i + 1] = idx[i + 2];
            idx[i + 2] = tmp;
          }
          geomSlice.index.needsUpdate = true;
        }
        const key = mat.name ? `${mat.type}:${mat.name}` : mat.uuid;
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = { material: mat, geometries: [] };
          buckets.set(key, bucket);
        }
        bucket.geometries.push(geomSlice);
      };

      if (Array.isArray(node.material) && node.geometry.groups.length > 0) {
        const nonIndexed = node.geometry.index ? node.geometry.toNonIndexed() : node.geometry.clone();
        for (const group of node.geometry.groups) {
          const mat = node.material[group.materialIndex ?? 0] ?? node.material[0];
          const subGeom = sliceNonIndexedGeometry(nonIndexed, group.start, group.count);
          pushBucket(mat, subGeom);
        }
      } else {
        const mat = Array.isArray(node.material) ? node.material[0] : node.material;
        pushBucket(mat, node.geometry.clone());
      }
    }
  });

  // First merge within each material bucket -> 1 BufferGeometry per unique Material
  const perMaterialGeometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  for (const { material, geometries } of buckets.values()) {
    const harmonized = harmonizeGeometriesForMerge(geometries, Boolean(options.ensureUV1));
    const singleMatGeom =
      harmonized.length === 1 ? harmonized[0] : mergeGeometries(harmonized, false);
    if (singleMatGeom) {
      perMaterialGeometries.push(singleMatGeom);
      materials.push(material);
    }
  }

  if (perMaterialGeometries.length > 0) {
    const finalHarmonized = harmonizeGeometriesForMerge(
      perMaterialGeometries,
      Boolean(options.ensureUV1)
    );
    const combinedGeometry =
      finalHarmonized.length === 1
        ? finalHarmonized[0]
        : mergeGeometries(finalHarmonized, true);

    if (combinedGeometry) {
      const mergedMesh = new THREE.Mesh(
        combinedGeometry,
        materials.length === 1 ? materials[0] : materials
      );
      mergedMesh.name = mergedMeshName;
      mergedMesh.castShadow = true;
      mergedMesh.receiveShadow = true;
      outputRoot.add(mergedMesh);
    }
  }

  for (const extra of preservedNodes) {
    outputRoot.add(extra);
  }

  return outputRoot;
}

function sliceNonIndexedGeometry(
  geom: THREE.BufferGeometry,
  start: number,
  count: number
): THREE.BufferGeometry {
  const sliced = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(geom.attributes)) {
    if (!(attr instanceof THREE.BufferAttribute)) continue;
    const itemSize = attr.itemSize;
    const subArray = attr.array.slice(start * itemSize, (start + count) * itemSize);
    sliced.setAttribute(name, new THREE.BufferAttribute(subArray, itemSize, attr.normalized));
  }
  return sliced;
}

/**
 * Disposes all geometries, materials, and textures owned by an Object3D subtree.
 */
export function disposeObject3D(root: THREE.Object3D): void {
  const textures = new Set<THREE.Texture>();
  const materials = new Set<THREE.Material>();
  const geometries = new Set<THREE.BufferGeometry>();

  root.traverse((node) => {
    if (node instanceof THREE.Mesh) {
      if (node.geometry) geometries.add(node.geometry);
      const mats = Array.isArray(node.material) ? node.material : [node.material];
      for (const mat of mats) {
        if (!mat) continue;
        materials.add(mat);
        for (const value of Object.values(mat)) {
          if (value instanceof THREE.Texture) {
            textures.add(value);
          }
        }
      }
    }
  });

  geometries.forEach((g) => g.dispose());
  materials.forEach((m) => m.dispose());
  textures.forEach((t) => t.dispose());
}
