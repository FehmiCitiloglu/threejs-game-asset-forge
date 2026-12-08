import * as THREE from 'three';
import { createBoxCollider, createSocket, disposeObject3D } from '../core/geometry-utils';
import { createIndustrialPBRMaterial } from '../core/pbr-textures';
import { defineGameAsset } from '../core/registry';

export interface SciFiCrateParams {
  [key: string]: unknown;
  width: number;
  height: number;
  depth: number;
  ribCount: number;
  bodyColor: string;
  frameColor: string;
  emissiveColor: string;
  wearAmount: number;
  includeCollider: boolean;
}

export const sciFiCrateAsset = defineGameAsset<SciFiCrateParams>({
  id: 'scifi-crate',
  name: 'SciFiCrate',
  label: 'Sci-Fi Supply Crate',
  category: 'prop',
  description:
    'Prosedürel PBR dokulu (BaseColor + Normal + ORM), tek StaticMesh altında 3 materyal slotuna birleşen ve özel UBX fizik collider içeren kargo sandığı.',
  pivot: 'bottom-center',
  hierarchy: 'merge-by-material',
  maxTriangles: 4000,
  defaultParams: {
    width: 1.2,
    height: 0.85,
    depth: 0.9,
    ribCount: 4,
    bodyColor: '#334155',
    frameColor: '#1e293b',
    emissiveColor: '#38bdf8',
    wearAmount: 0.4,
    includeCollider: true,
  },
  paramSchema: {
    width: { type: 'number', label: 'Width (m)', min: 0.5, max: 3.0, step: 0.05 },
    height: { type: 'number', label: 'Height (m)', min: 0.4, max: 2.5, step: 0.05 },
    depth: { type: 'number', label: 'Depth (m)', min: 0.5, max: 3.0, step: 0.05 },
    ribCount: { type: 'number', label: 'Side Ribs', min: 2, max: 8, step: 1 },
    bodyColor: { type: 'color', label: 'Body Paint' },
    frameColor: { type: 'color', label: 'Armor Frame' },
    emissiveColor: { type: 'color', label: 'LED Strip' },
    wearAmount: { type: 'number', label: 'Edge Wear', min: 0, max: 1, step: 0.05 },
    includeCollider: { type: 'boolean', label: 'Custom Box Collider' },
  },
  build(params) {
    const root = new THREE.Group();
    root.name = 'SciFiCrate';

    const { width: w, height: h, depth: d } = params;

    // 1. Procedural PBR Materials (packed ORM: R=AO, G=Roughness, B=Metalness)
    const bodyMat = createIndustrialPBRMaterial({
      name: 'M_CrateBody',
      baseColorHex: params.bodyColor,
      baseRoughness: 0.48,
      baseMetalness: 0.65,
      wearAmount: params.wearAmount,
      panelGrid: 2,
      size: 256,
      seed: 17,
    });

    const frameMat = createIndustrialPBRMaterial({
      name: 'M_CrateFrame',
      baseColorHex: params.frameColor,
      baseRoughness: 0.38,
      baseMetalness: 0.85,
      wearAmount: Math.min(1, params.wearAmount + 0.15),
      panelGrid: 1,
      size: 256,
      seed: 93,
    });

    const emissiveCol = new THREE.Color(params.emissiveColor);
    const glowMat = new THREE.MeshStandardMaterial({
      name: 'M_CrateGlow',
      color: emissiveCol,
      emissive: emissiveCol,
      emissiveIntensity: 2.2,
      roughness: 0.2,
      metalness: 0.1,
    });

    // 2. Main inner container hull
    const coreW = w * 0.92;
    const coreH = h * 0.9;
    const coreD = d * 0.92;
    const coreMesh = new THREE.Mesh(new THREE.BoxGeometry(coreW, coreH, coreD), bodyMat);
    coreMesh.position.y = h * 0.5;
    root.add(coreMesh);

    // 3. Corner vertical bumper pillars & top/bottom rails
    const beamThick = Math.min(w, h, d) * 0.1;
    const pillarGeom = new THREE.BoxGeometry(beamThick, h, beamThick);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const pillar = new THREE.Mesh(pillarGeom, frameMat);
        pillar.position.set(
          sx * (w * 0.5 - beamThick * 0.5),
          h * 0.5,
          sz * (d * 0.5 - beamThick * 0.5)
        );
        root.add(pillar);
      }
    }

    // Horizontal long rails (X axis)
    const railXGeom = new THREE.BoxGeometry(w - beamThick * 1.8, beamThick * 0.85, beamThick * 0.9);
    for (const sy of [beamThick * 0.425, h - beamThick * 0.425]) {
      for (const sz of [-1, 1]) {
        const rail = new THREE.Mesh(railXGeom, frameMat);
        rail.position.set(0, sy, sz * (d * 0.5 - beamThick * 0.45));
        root.add(rail);
      }
    }

    // Horizontal side rails (Z axis)
    const railZGeom = new THREE.BoxGeometry(beamThick * 0.9, beamThick * 0.85, d - beamThick * 1.8);
    for (const sy of [beamThick * 0.425, h - beamThick * 0.425]) {
      for (const sx of [-1, 1]) {
        const rail = new THREE.Mesh(railZGeom, frameMat);
        rail.position.set(sx * (w * 0.5 - beamThick * 0.45), sy, 0);
        root.add(rail);
      }
    }

    // 4. Beveled lid cap
    const lidGeom = new THREE.BoxGeometry(w * 0.84, h * 0.08, d * 0.84);
    const lidMesh = new THREE.Mesh(lidGeom, bodyMat);
    lidMesh.position.set(0, h * 0.97, 0);
    root.add(lidMesh);

    // 5. Structural reinforcement ribs along front (+Z) and back (-Z)
    const ribs = Math.max(2, Math.round(params.ribCount));
    const ribSpan = w - beamThick * 2.6;
    const ribW = Math.min(0.06, (ribSpan / ribs) * 0.45);
    const ribGeom = new THREE.BoxGeometry(ribW, h * 0.62, beamThick * 0.45);

    for (let i = 0; i < ribs; i++) {
      const t = ribs === 1 ? 0.5 : i / (ribs - 1);
      const xPos = -ribSpan * 0.5 + t * ribSpan;
      for (const sz of [-1, 1]) {
        const rib = new THREE.Mesh(ribGeom, frameMat);
        rib.position.set(xPos, h * 0.5, sz * (coreD * 0.5 + beamThick * 0.15));
        root.add(rib);
      }
    }

    // 6. Side carry handles (-X / +X)
    const handleGeom = new THREE.CylinderGeometry(0.022, 0.022, d * 0.36, 10);
    handleGeom.rotateX(Math.PI * 0.5);
    for (const sx of [-1, 1]) {
      const handle = new THREE.Mesh(handleGeom, frameMat);
      handle.position.set(sx * (w * 0.5 + 0.015), h * 0.56, 0);
      root.add(handle);
    }

    // 7. Front & Back glowing LED lock indicator (+Z is Front)
    const ledGeom = new THREE.BoxGeometry(w * 0.28, 0.032, 0.02);
    for (const sz of [-1, 1]) {
      const led = new THREE.Mesh(ledGeom, glowMat);
      led.position.set(0, h * 0.82, sz * (d * 0.5 - 0.005));
      root.add(led);
    }

    // 8. Attachment sockets (stacking & front interaction prompt)
    root.add(createSocket('TopStack', [0, h + 0.01, 0]));
    root.add(createSocket('FrontLatch', [0, h * 0.82, d * 0.5 + 0.02]));

    // 9. Engine collision hull (UBX_SM_SciFiCrate_00 in Unreal / Col_SciFiCrate_00 in Unity)
    if (params.includeCollider) {
      root.add(createBoxCollider('SciFiCrate', [w, h + 0.01, d], [0, (h + 0.01) * 0.5, 0], 0));
    }

    return {
      root,
      dispose: () => disposeObject3D(root),
    };
  },
});
