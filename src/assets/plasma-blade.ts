import * as THREE from 'three';
import { createBoxCollider, createSocket, disposeObject3D } from '../core/geometry-utils';
import { createDefaultVFXEmitter } from '../core/overrides';
import { createIndustrialPBRMaterial } from '../core/pbr-textures';
import { defineGameAsset } from '../core/registry';
import { createSlashArcGeometry } from '../core/vfx-mesh-helpers';

export interface PlasmaBladeParams {
  bladeLength: number;
  plasmaColor: string;
  hiltColor: string;
  showSlashVfxMesh: boolean;
}

export const plasmaBladeAsset = defineGameAsset<PlasmaBladeParams>({
  id: 'plasma-blade',
  name: 'PlasmaBlade',
  label: 'Sci-Fi Plasma Blade (VFX + Weapon)',
  category: 'weapon',
  description:
    'Kabza merkezli origin pivot (karakter el kemiğine doğrudan bağlanır), Vertex Color geçişli export edilebilir Slash VFX Mesh, canlı partikül efektleri ve SlashCombo animasyonu içerir.',
  pivot: 'origin',
  hierarchy: 'preserve-hierarchy',
  maxTriangles: 6000,
  defaultParams: {
    bladeLength: 0.95,
    plasmaColor: '#38bdf8',
    hiltColor: '#1e293b',
    showSlashVfxMesh: true,
  },
  paramSchema: {
    bladeLength: { type: 'number', label: 'Blade Length (m)', min: 0.5, max: 1.6, step: 0.05 },
    plasmaColor: { type: 'color', label: 'Plasma Energy' },
    hiltColor: { type: 'color', label: 'Hilt Alloy' },
    showSlashVfxMesh: { type: 'boolean', label: 'Include Slash VFX Mesh' },
  },
  build(params) {
    const root = new THREE.Group();
    root.name = 'PlasmaBlade';

    const hiltMat = createIndustrialPBRMaterial({
      name: 'M_BladeHilt',
      baseColorHex: params.hiltColor,
      baseRoughness: 0.36,
      baseMetalness: 0.86,
      wearAmount: 0.35,
      panelGrid: 2,
      size: 256,
      seed: 707,
    });

    const plasmaCol = new THREE.Color(params.plasmaColor);
    const plasmaMat = new THREE.MeshStandardMaterial({
      name: 'M_PlasmaEdge',
      color: plasmaCol,
      emissive: plasmaCol,
      emissiveIntensity: 2.8,
      roughness: 0.15,
      metalness: 0.1,
    });

    const slashVfxMat = new THREE.MeshStandardMaterial({
      name: 'M_VFX_SlashArc',
      color: 0xffffff,
      emissive: plasmaCol,
      emissiveIntensity: 2.2,
      roughness: 0.2,
      metalness: 0.0,
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
    });

    // Weapon root pivot (0,0,0) = exact hand grip center!
    const weaponRig = new THREE.Group();
    weaponRig.name = 'WeaponGripRig';
    root.add(weaponRig);

    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.026, 0.24, 14), hiltMat);
    grip.name = 'GripHandle';
    weaponRig.add(grip);

    const pommel = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.024, 0.06, 12), hiltMat);
    pommel.name = 'PommelCap';
    pommel.position.y = -0.14;
    weaponRig.add(pommel);

    const guard = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.055, 0.065), hiltMat);
    guard.name = 'CrossGuard';
    guard.position.y = 0.14;
    weaponRig.add(guard);

    const powerCell = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.08, 12), plasmaMat);
    powerCell.name = 'EnergyCoreCell';
    powerCell.rotation.z = Math.PI * 0.5;
    powerCell.position.set(0, 0.14, 0);
    weaponRig.add(powerCell);

    // Metallic spine + glowing plasma cutting edge along +Y/+Z
    const bLen = params.bladeLength;
    const spine = new THREE.Mesh(new THREE.BoxGeometry(0.018, bLen * 0.94, 0.042), hiltMat);
    spine.name = 'BladeSpine';
    spine.position.set(0, 0.17 + bLen * 0.47, -0.014);
    weaponRig.add(spine);

    const edgeGeom = new THREE.BoxGeometry(0.008, bLen, 0.052);
    const plasmaEdge = new THREE.Mesh(edgeGeom, plasmaMat);
    plasmaEdge.name = 'PlasmaCuttingEdge';
    plasmaEdge.position.set(0, 0.17 + bLen * 0.5, 0.018);
    weaponRig.add(plasmaEdge);

    // Tapered tip
    const tipGeom = new THREE.ConeGeometry(0.032, 0.14, 4);
    tipGeom.rotateY(Math.PI * 0.25);
    const bladeTip = new THREE.Mesh(tipGeom, plasmaMat);
    bladeTip.name = 'PlasmaTip';
    bladeTip.scale.set(0.3, 1, 1.1);
    bladeTip.position.set(0, 0.17 + bLen + 0.06, 0.006);
    weaponRig.add(bladeTip);

    // Exportable 3D VFX Slash Trail Mesh (Vertex-Color falloff + 0..1 UVs for Niagara / Unity VFX)
    if (params.showSlashVfxMesh) {
      const slashGeom = createSlashArcGeometry({
        innerRadius: 0.35,
        outerRadius: 0.25 + bLen,
        arcAngleRad: Math.PI * 0.95,
        segments: 28,
        colorHex: params.plasmaColor,
      });
      const slashMesh = new THREE.Mesh(slashGeom, slashVfxMat);
      slashMesh.name = 'VFX_SlashTrailMesh';
      slashMesh.position.set(0, 0.22, 0);
      slashMesh.rotation.z = -0.32;
      root.add(slashMesh);
    }

    // Game Engine Sockets
    weaponRig.add(createSocket('HandGrip', [0, 0, 0]));
    weaponRig.add(createSocket('PlasmaCore', [0, 0.2, 0.02]));
    weaponRig.add(createSocket('BladeTip', [0, 0.17 + bLen + 0.1, 0.01]));

    // Hitbox collider along blade
    weaponRig.add(
      createBoxCollider('PlasmaBlade', [0.08, bLen + 0.35, 0.12], [0, (bLen + 0.15) * 0.5, 0], 0)
    );

    // Slash swing preview animation clip
    const qIdle = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.15, 0, -0.1));
    const qWindup = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.55, -0.85, 0.45));
    const qSlashEnd = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.95, 1.05, -0.5));

    const slashAnim = new THREE.AnimationClip('SlashSwing', 1.4, [
      new THREE.QuaternionKeyframeTrack(
        'WeaponGripRig.quaternion',
        [0, 0.35, 0.62, 1.4],
        [
          ...qIdle.toArray(),
          ...qWindup.toArray(),
          ...qSlashEnd.toArray(),
          ...qIdle.toArray(),
        ]
      ),
    ]);

    // Preconfigured real-time socket particle VFX
    const coreAura = createDefaultVFXEmitter('energy-aura', 'SOCKET_PlasmaCore', 1);
    coreAura.colorStart = params.plasmaColor;
    coreAura.rate = 28;
    coreAura.sizeStart = 0.08;

    const tipSparks = createDefaultVFXEmitter('sparks', 'SOCKET_BladeTip', 2);
    tipSparks.colorStart = '#ffffff';
    tipSparks.colorEnd = params.plasmaColor;
    tipSparks.rate = 24;
    tipSparks.speed = 1.4;

    return {
      root,
      animations: [slashAnim],
      vfxEmitters: [coreAura, tipSparks],
      dispose: () => disposeObject3D(root),
    };
  },
});
