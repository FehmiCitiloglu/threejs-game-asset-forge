import * as THREE from 'three';
import { createBoxCollider, createSocket, disposeObject3D } from '../core/geometry-utils';
import { createDefaultVFXEmitter } from '../core/overrides';
import { createIndustrialPBRMaterial } from '../core/pbr-textures';
import { defineGameAsset } from '../core/registry';

export interface DefenseTurretParams {
  [key: string]: unknown;
  barrelLength: number;
  headScale: number;
  armorColor: string;
  gunMetalColor: string;
  sensorColor: string;
  hasRadar: boolean;
}

export const defenseTurretAsset = defineGameAsset<DefenseTurretParams>({
  id: 'defense-turret',
  name: 'DefenseTurret',
  label: 'Automated Defense Turret (Animated)',
  category: 'weapon',
  description:
    'Korunmuş node hiyerarşisine (Yaw/Pitch/Recoil), namlu uçlarında SOCKET_Muzzle noktalarına ve GLB içine gömülü 2 animasyon klibine (IdleScan & FireRecoil) sahip taret.',
  pivot: 'bottom-center',
  hierarchy: 'preserve-hierarchy',
  maxTriangles: 8000,
  defaultParams: {
    barrelLength: 1.15,
    headScale: 1.0,
    armorColor: '#3b4d61',
    gunMetalColor: '#1f242d',
    sensorColor: '#ef4444',
    hasRadar: true,
  },
  paramSchema: {
    barrelLength: { type: 'number', label: 'Barrel Length (m)', min: 0.6, max: 2.0, step: 0.05 },
    headScale: { type: 'number', label: 'Turret Head Scale', min: 0.7, max: 1.4, step: 0.05 },
    armorColor: { type: 'color', label: 'Armor Paint' },
    gunMetalColor: { type: 'color', label: 'Gunmetal' },
    sensorColor: { type: 'color', label: 'Optic Sensor' },
    hasRadar: { type: 'boolean', label: 'Spinning Radar' },
  },
  build(params) {
    const root = new THREE.Group();
    root.name = 'DefenseTurret';

    const armorMat = createIndustrialPBRMaterial({
      name: 'M_TurretArmor',
      baseColorHex: params.armorColor,
      baseRoughness: 0.44,
      baseMetalness: 0.68,
      wearAmount: 0.35,
      panelGrid: 2,
      size: 256,
      seed: 512,
    });

    const gunMat = createIndustrialPBRMaterial({
      name: 'M_TurretGunmetal',
      baseColorHex: params.gunMetalColor,
      baseRoughness: 0.34,
      baseMetalness: 0.9,
      wearAmount: 0.45,
      panelGrid: 1,
      size: 256,
      seed: 513,
    });

    const sensorCol = new THREE.Color(params.sensorColor);
    const sensorMat = new THREE.MeshStandardMaterial({
      name: 'M_TurretSensor',
      color: sensorCol,
      emissive: sensorCol,
      emissiveIntensity: 2.5,
      roughness: 0.15,
      metalness: 0.1,
    });

    // 1. Static Ground Pedestal (TurretBase)
    const baseGroup = new THREE.Group();
    baseGroup.name = 'TurretBase';
    root.add(baseGroup);

    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.72, 0.22, 8), gunMat);
    plinth.name = 'BasePlinth';
    plinth.position.y = 0.11;
    baseGroup.add(plinth);

    // 4 Stabilizer legs
    const legGeom = new THREE.BoxGeometry(0.16, 0.14, 0.48);
    for (let i = 0; i < 4; i++) {
      const angle = (i * Math.PI) / 2 + Math.PI / 4;
      const leg = new THREE.Mesh(legGeom, armorMat);
      leg.name = `StabilizerLeg_${i}`;
      leg.position.set(Math.sin(angle) * 0.65, 0.07, Math.cos(angle) * 0.65);
      leg.rotation.y = angle;
      baseGroup.add(leg);
    }

    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.42, 0.45, 16), gunMat);
    neck.name = 'TurretRingColumn';
    neck.position.y = 0.44;
    baseGroup.add(neck);

    // 2. Yaw Head Pivot (rotates left/right around +Y)
    const yawPivot = new THREE.Group();
    yawPivot.name = 'TurretYawHead';
    yawPivot.position.set(0, 0.72, 0);
    yawPivot.scale.setScalar(params.headScale);
    baseGroup.add(yawPivot);

    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.48, 0.88), armorMat);
    housing.name = 'HeadHousing';
    housing.position.set(0, 0.24, -0.05);
    yawPivot.add(housing);

    // Optic targeting eye on front (+Z)
    const opticLens = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.06, 16), sensorMat);
    opticLens.name = 'TargetingOptic';
    opticLens.rotation.x = Math.PI * 0.5;
    opticLens.position.set(0, 0.3, 0.4);
    yawPivot.add(opticLens);

    // 3. Pitch Mount Pivot (tilts barrels up/down around X, facing +Z front!)
    const pitchMount = new THREE.Group();
    pitchMount.name = 'TurretPitchMount';
    pitchMount.position.set(0, 0.24, 0.25);
    yawPivot.add(pitchMount);

    const cradle = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.22, 0.32), gunMat);
    cradle.name = 'BarrelCradle';
    pitchMount.add(cradle);

    // Dual reciprocating barrels + Muzzle VFX sockets
    const bLen = params.barrelLength;
    const barrelTubeGeom = new THREE.CylinderGeometry(0.055, 0.068, bLen, 14);
    barrelTubeGeom.rotateX(Math.PI * 0.5); // Align cylinder along +Z forward!

    const muzzleBrakeGeom = new THREE.CylinderGeometry(0.075, 0.075, 0.14, 12);
    muzzleBrakeGeom.rotateX(Math.PI * 0.5);

    const createBarrelAssembly = (sideName: 'BarrelLeft' | 'BarrelRight', xOffset: number) => {
      const barrelNode = new THREE.Group();
      barrelNode.name = sideName;
      barrelNode.position.set(xOffset, 0, 0);

      const tube = new THREE.Mesh(barrelTubeGeom, gunMat);
      tube.name = `${sideName}_Tube`;
      tube.position.z = bLen * 0.5;
      barrelNode.add(tube);

      const brake = new THREE.Mesh(muzzleBrakeGeom, armorMat);
      brake.name = `${sideName}_Brake`;
      brake.position.z = bLen + 0.04;
      barrelNode.add(brake);

      const socketName = sideName === 'BarrelLeft' ? 'MuzzleLeft' : 'MuzzleRight';
      barrelNode.add(createSocket(socketName, [0, 0, bLen + 0.12]));
      return barrelNode;
    };

    pitchMount.add(createBarrelAssembly('BarrelLeft', -0.36));
    pitchMount.add(createBarrelAssembly('BarrelRight', 0.36));

    // 4. Optional top spinning radar dish
    const radarGroup = new THREE.Group();
    radarGroup.name = 'RadarDish';
    radarGroup.position.set(0, 0.52, -0.2);
    yawPivot.add(radarGroup);

    if (params.hasRadar) {
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 0.16, 10), gunMat);
      mast.name = 'RadarMast';
      mast.position.y = 0.08;
      radarGroup.add(mast);

      const dish = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.14, 0.05), armorMat);
      dish.name = 'RadarAntenna';
      dish.position.set(0, 0.19, 0.02);
      radarGroup.add(dish);
    }

    // 5. Base collider
    root.add(createBoxCollider('DefenseTurret', [1.45, 1.4, 1.45], [0, 0.7, 0], 0));

    // 6. Exportable GLTF AnimationClips (Unity Animator & Unreal AnimationSequence compatible!)
    const q0 = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0));
    const qLeft = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.65, 0));
    const qRight = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -0.65, 0));

    const pNeutral = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0));
    const pUp = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.22, 0, 0));
    const pDown = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.1, 0, 0));

    const r0 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0);
    const r120 = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      (Math.PI * 2) / 3
    );
    const r240 = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      (Math.PI * 4) / 3
    );

    const idleScanClip = new THREE.AnimationClip('IdleScan', 4.0, [
      new THREE.QuaternionKeyframeTrack(
        'TurretYawHead.quaternion',
        [0, 1.0, 2.0, 3.0, 4.0],
        [
          ...q0.toArray(),
          ...qLeft.toArray(),
          ...q0.toArray(),
          ...qRight.toArray(),
          ...q0.toArray(),
        ]
      ),
      new THREE.QuaternionKeyframeTrack(
        'TurretPitchMount.quaternion',
        [0, 1.3, 2.7, 4.0],
        [...pNeutral.toArray(), ...pUp.toArray(), ...pDown.toArray(), ...pNeutral.toArray()]
      ),
      new THREE.QuaternionKeyframeTrack(
        'RadarDish.quaternion',
        [0, 1.333, 2.666, 4.0],
        [...r0.toArray(), ...r120.toArray(), ...r240.toArray(), ...r0.toArray()]
      ),
    ]);

    const fireRecoilClip = new THREE.AnimationClip('FireRecoil', 0.6, [
      new THREE.VectorKeyframeTrack(
        'BarrelLeft.position',
        [0, 0.06, 0.28, 0.6],
        [-0.36, 0, 0, -0.36, 0, -0.18, -0.36, 0, 0, -0.36, 0, 0]
      ),
      new THREE.VectorKeyframeTrack(
        'BarrelRight.position',
        [0, 0.3, 0.36, 0.6],
        [0.36, 0, 0, 0.36, 0, 0, 0.36, 0, -0.18, 0.36, 0, 0]
      ),
    ]);

    const muzzleLeftVfx = createDefaultVFXEmitter('muzzle-flash', 'SOCKET_MuzzleLeft', 1);
    muzzleLeftVfx.rate = 18;
    const muzzleRightVfx = createDefaultVFXEmitter('muzzle-flash', 'SOCKET_MuzzleRight', 2);
    muzzleRightVfx.rate = 18;

    return {
      root,
      animations: [idleScanClip, fireRecoilClip],
      vfxEmitters: [muzzleLeftVfx, muzzleRightVfx],
      dispose: () => disposeObject3D(root),
    };
  },
});
