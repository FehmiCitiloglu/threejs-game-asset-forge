import * as THREE from 'three';
import { createBoxCollider, createSocket, disposeObject3D } from '../core/geometry-utils';
import { createIndustrialPBRMaterial } from '../core/pbr-textures';
import { defineGameAsset } from '../core/registry';

export interface ModularWallParams {
  [key: string]: unknown;
  width: number;
  height: number;
  thickness: number;
  hasWindow: boolean;
  hasOverheadPipe: boolean;
  wallColor: string;
  trimColor: string;
  accentColor: string;
}

export const modularWallAsset = defineGameAsset<ModularWallParams>({
  id: 'modular-corridor-wall',
  name: 'ModularCorridorWall',
  label: 'Modular Corridor Wall (Snap Kit)',
  category: 'modular',
  description:
    'Unity ve Unreal grid-snap (1m / 50cm) sistemine tam oturan modüler duvar modülü. Yan bağlantı soketleri ve parçalı UBX çarpışma kutuları içerir.',
  pivot: 'bottom-center',
  hierarchy: 'merge-by-material',
  maxTriangles: 6000,
  defaultParams: {
    width: 4.0,
    height: 3.0,
    thickness: 0.35,
    hasWindow: true,
    hasOverheadPipe: true,
    wallColor: '#475569',
    trimColor: '#1e293b',
    accentColor: '#f59e0b',
  },
  paramSchema: {
    width: { type: 'number', label: 'Grid Width (m)', min: 1.0, max: 8.0, step: 0.5 },
    height: { type: 'number', label: 'Grid Height (m)', min: 2.0, max: 6.0, step: 0.5 },
    thickness: { type: 'number', label: 'Thickness (m)', min: 0.2, max: 1.0, step: 0.05 },
    hasWindow: { type: 'boolean', label: 'Observation Window' },
    hasOverheadPipe: { type: 'boolean', label: 'Conduit Pipe' },
    wallColor: { type: 'color', label: 'Wall Panel' },
    trimColor: { type: 'color', label: 'Structural Trim' },
    accentColor: { type: 'color', label: 'Safety Accent' },
  },
  build(params) {
    const root = new THREE.Group();
    root.name = 'ModularCorridorWall';

    const { width: w, height: h, thickness: t } = params;

    const panelMat = createIndustrialPBRMaterial({
      name: 'M_WallPanel',
      baseColorHex: params.wallColor,
      baseRoughness: 0.52,
      baseMetalness: 0.55,
      wearAmount: 0.25,
      panelGrid: 4,
      size: 256,
      seed: 301,
    });

    const trimMat = createIndustrialPBRMaterial({
      name: 'M_WallTrim',
      baseColorHex: params.trimColor,
      baseRoughness: 0.4,
      baseMetalness: 0.82,
      wearAmount: 0.35,
      panelGrid: 2,
      size: 256,
      seed: 302,
    });

    const accentMat = new THREE.MeshStandardMaterial({
      name: 'M_SafetyAccent',
      color: new THREE.Color(params.accentColor),
      roughness: 0.42,
      metalness: 0.3,
    });

    const glassMat = new THREE.MeshStandardMaterial({
      name: 'M_ArmoredGlass',
      color: new THREE.Color(0x93c5fd),
      roughness: 0.08,
      metalness: 0.15,
      transparent: true,
      opacity: 0.38,
    });

    const pillarW = 0.28;
    const baseH = 0.28;
    const topH = 0.26;
    const innerSpan = Math.max(0.4, w - pillarW * 2);
    const midH = Math.max(0.5, h - baseH - topH);

    // Left & right structural columns
    const pillarGeom = new THREE.BoxGeometry(pillarW, h, t * 1.15);
    for (const sx of [-1, 1]) {
      const col = new THREE.Mesh(pillarGeom, trimMat);
      col.position.set(sx * (w * 0.5 - pillarW * 0.5), h * 0.5, 0);
      root.add(col);
    }

    // Floor baseboard & ceiling header beam
    const baseBeam = new THREE.Mesh(new THREE.BoxGeometry(innerSpan, baseH, t * 1.08), trimMat);
    baseBeam.position.set(0, baseH * 0.5, 0);
    root.add(baseBeam);

    const topBeam = new THREE.Mesh(new THREE.BoxGeometry(innerSpan, topH, t * 1.08), trimMat);
    topBeam.position.set(0, h - topH * 0.5, 0);
    root.add(topBeam);

    // Safety accent stripe above baseboard on both sides (+Z front, -Z back)
    const stripeGeom = new THREE.BoxGeometry(innerSpan, 0.07, t * 1.1);
    const stripe = new THREE.Mesh(stripeGeom, accentMat);
    stripe.position.set(0, baseH + 0.035, 0);
    root.add(stripe);

    if (!params.hasWindow) {
      // Solid paneled wall
      const wallCore = new THREE.Mesh(new THREE.BoxGeometry(innerSpan, midH, t * 0.85), panelMat);
      wallCore.position.set(0, baseH + midH * 0.5, 0);
      root.add(wallCore);

      root.add(createBoxCollider('ModularCorridorWall', [w, h, t * 1.1], [0, h * 0.5, 0], 0));
    } else {
      // Framed observation window cutout
      const winW = innerSpan * 0.62;
      const winH = midH * 0.52;
      const sidePanelW = (innerSpan - winW) * 0.5;
      const lowerWallH = (midH - winH) * 0.55;
      const upperWallH = midH - winH - lowerWallH;

      const lowerWall = new THREE.Mesh(
        new THREE.BoxGeometry(innerSpan, lowerWallH, t * 0.85),
        panelMat
      );
      lowerWall.position.set(0, baseH + lowerWallH * 0.5, 0);
      root.add(lowerWall);

      const upperWall = new THREE.Mesh(
        new THREE.BoxGeometry(innerSpan, upperWallH, t * 0.85),
        panelMat
      );
      upperWall.position.set(0, h - topH - upperWallH * 0.5, 0);
      root.add(upperWall);

      const sideGeom = new THREE.BoxGeometry(sidePanelW, winH, t * 0.85);
      for (const sx of [-1, 1]) {
        const sideMesh = new THREE.Mesh(sideGeom, panelMat);
        sideMesh.position.set(
          sx * (winW * 0.5 + sidePanelW * 0.5),
          baseH + lowerWallH + winH * 0.5,
          0
        );
        root.add(sideMesh);
      }

      // Window sill frame & glass pane
      const sill = new THREE.Mesh(new THREE.BoxGeometry(winW + 0.08, 0.06, t * 1.05), trimMat);
      sill.position.set(0, baseH + lowerWallH, 0);
      root.add(sill);

      const glass = new THREE.Mesh(new THREE.BoxGeometry(winW, winH, 0.03), glassMat);
      glass.position.set(0, baseH + lowerWallH + winH * 0.5, 0);
      root.add(glass);

      // Clean overall collider
      root.add(createBoxCollider('ModularCorridorWall', [w, h, t * 1.1], [0, h * 0.5, 0], 0));
    }

    // Overhead conduit pipe along front (+Z)
    if (params.hasOverheadPipe) {
      const pipeGeom = new THREE.CylinderGeometry(0.065, 0.065, w, 14);
      pipeGeom.rotateZ(Math.PI * 0.5);
      const pipe = new THREE.Mesh(pipeGeom, accentMat);
      pipe.position.set(0, h - topH - 0.14, t * 0.58);
      root.add(pipe);
    }

    // Modular level-design snap sockets (exact -W/2 and +W/2 on ground Y=0)
    root.add(createSocket('SnapLeft', [-w * 0.5, 0, 0]));
    root.add(createSocket('SnapRight', [w * 0.5, 0, 0]));

    return {
      root,
      dispose: () => disposeObject3D(root),
    };
  },
});
