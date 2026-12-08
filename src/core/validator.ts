import * as THREE from 'three';
import { computeVisualBoundingBox, isColliderObject, isSocketObject } from './geometry-utils';
import type { AssetStats, GameAssetDefinition, ValidationIssue, ValidationReport } from './types';

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Inspects a Three.js Object3D asset graph for Unity & Unreal Engine 5 compatibility:
 * - Scale sanity (1 unit = 1 meter check)
 * - Pivot / ground alignment check
 * - Negative scale transform check (causes flipped normals / physics collider errors in UE5 & Unity)
 * - Missing UVs / Normals check
 * - Material PBR compatibility check (MeshStandardMaterial vs unsupported materials, DoubleSide warnings, unnamed materials)
 * - Polygon budget check
 */
export function validateGameAsset(
  root: THREE.Group,
  definition?: Pick<GameAssetDefinition, 'pivot' | 'maxTriangles' | 'name'>,
  animations: THREE.AnimationClip[] = [],
  vfxEmitterCount = 0
): ValidationReport {
  const issues: ValidationIssue[] = [];
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();

  let triangles = 0;
  let vertices = 0;
  let visualMeshCount = 0;
  let colliderMeshCount = 0;
  let socketCount = 0;

  root.updateWorldMatrix(true, true);

  root.traverse((node) => {
    if (isSocketObject(node)) {
      socketCount++;
      return;
    }

    // Check for negative scale on any node
    if (node.scale.x < 0 || node.scale.y < 0 || node.scale.z < 0) {
      issues.push({
        severity: 'warning',
        code: 'NEGATIVE_SCALE',
        objectName: node.name || node.type,
        message: `"${node.name || node.type}" negatif scale içeriyor. Unity ve Unreal fizik collider'larında ters yüzey normali (inverted normals) oluşturabilir.`,
      });
    }

    if (!(node instanceof THREE.Mesh)) return;

    if (isColliderObject(node)) {
      colliderMeshCount++;
      return;
    }

    visualMeshCount++;
    const geom = node.geometry;
    const pos = geom.getAttribute('position');

    if (!pos || pos.count === 0) {
      issues.push({
        severity: 'error',
        code: 'EMPTY_GEOMETRY',
        objectName: node.name,
        message: `"${node.name || 'UnnamedMesh'}" boş geometri içeriyor.`,
      });
      return;
    }

    vertices += pos.count;
    if (geom.index) {
      triangles += Math.floor(geom.index.count / 3);
    } else {
      triangles += Math.floor(pos.count / 3);
    }

    if (!geom.getAttribute('normal')) {
      issues.push({
        severity: 'warning',
        code: 'MISSING_NORMALS',
        objectName: node.name,
        message: `"${node.name || 'UnnamedMesh'}" normal attribute içermiyor (export sırasında otomatik hesaplanacak).`,
      });
    }

    if (!geom.getAttribute('uv')) {
      issues.push({
        severity: 'warning',
        code: 'MISSING_UV0',
        objectName: node.name,
        message: `"${node.name || 'UnnamedMesh'}" UV0 (TEXCOORD_0) içermiyor. Doku kaplama ve lightmap üretimi için UV gereklidir.`,
      });
    }

    const nodeMats = Array.isArray(node.material) ? node.material : [node.material];
    for (const mat of nodeMats) {
      if (!mat) continue;
      materials.add(mat);

      for (const val of Object.values(mat)) {
        if (val instanceof THREE.Texture) {
          textures.add(val);
        }
      }
    }
  });

  // Material checks
  for (const mat of materials) {
    if (!mat.name || mat.name.trim() === '') {
      issues.push({
        severity: 'warning',
        code: 'UNNAMED_MATERIAL',
        message: `İsimsiz materyal (${mat.type}) bulundu. Unity/Unreal materyal slot eşleşmesi için açıklayıcı isim verin (ör. M_Metal).`,
      });
    }

    if (!(mat instanceof THREE.MeshStandardMaterial)) {
      issues.push({
        severity: 'error',
        code: 'NON_PBR_MATERIAL',
        objectName: mat.name || mat.type,
        message: `"${mat.name || mat.type}" PBR uyumlu MeshStandardMaterial değil (${mat.type}). glTF üzerinden Unity ve Unreal'a doğru aktarım için MeshStandardMaterial kullanın.`,
      });
    }

    if (mat.side === THREE.DoubleSide) {
      issues.push({
        severity: 'info',
        code: 'DOUBLE_SIDED_MATERIAL',
        objectName: mat.name,
        message: `"${mat.name || mat.type}" DoubleSide kullanıyor. Bitki/kumaş dışındaki katı modellerde performans ve gölge kalitesi için FrontSide tercih edilir.`,
      });
    }
  }

  const bbox = computeVisualBoundingBox(root);
  const size = new THREE.Vector3();
  bbox.getSize(size);

  if (visualMeshCount === 0) {
    issues.push({
      severity: 'error',
      code: 'NO_VISUAL_MESH',
      message: 'Asset içinde hiçbir görsel Mesh bulunamadı.',
    });
  } else {
    const maxDim = Math.max(size.x, size.y, size.z);
    if (maxDim > 200) {
      issues.push({
        severity: 'warning',
        code: 'EXTREME_LARGE_SCALE',
        message: `Asset boyutu çok büyük (${round3(maxDim)} m). Three.js/glTF standardında 1 birim = 1 metredir (cm cinsinden modellemediğinizden emin olun).`,
      });
    } else if (maxDim > 0 && maxDim < 0.01) {
      issues.push({
        severity: 'warning',
        code: 'EXTREME_SMALL_SCALE',
        message: `Asset boyutu çok küçük (${round3(maxDim)} m < 1 cm). Ölçeği metre bazında kontrol edin.`,
      });
    }

    if (definition?.pivot === 'bottom-center' && Math.abs(bbox.min.y) > 0.005) {
      issues.push({
        severity: 'warning',
        code: 'PIVOT_NOT_GROUNDED',
        message: `Bottom-center pivot seçili ancak alt sınır y=${round3(bbox.min.y)}m seviyesinde (export sırasında y=0 zemine hizalanacak).`,
      });
    }
  }

  const budget = definition?.maxTriangles ?? 50_000;
  if (triangles > budget) {
    issues.push({
      severity: 'warning',
      code: 'TRIANGLE_BUDGET_EXCEEDED',
      message: `Üçgen sayısı (${triangles.toLocaleString()}) önerilen bütçeyi (${budget.toLocaleString()}) aşıyor.`,
    });
  }

  const stats: AssetStats = {
    triangles,
    vertices,
    visualMeshCount,
    colliderMeshCount,
    socketCount,
    materialCount: materials.size,
    textureCount: textures.size,
    animationCount: animations.length,
    vfxEmitterCount,
    dimensionsMeters: {
      x: round3(size.x),
      y: round3(size.y),
      z: round3(size.z),
    },
    boundsMin: {
      x: round3(bbox.min.x),
      y: round3(bbox.min.y),
      z: round3(bbox.min.z),
    },
    boundsMax: {
      x: round3(bbox.max.x),
      y: round3(bbox.max.y),
      z: round3(bbox.max.z),
    },
  };

  return {
    valid: !issues.some((i) => i.severity === 'error'),
    stats,
    issues,
  };
}
