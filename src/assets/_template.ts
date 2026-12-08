import * as THREE from 'three';
import { createBoxCollider, createSocket } from '../core/geometry-utils';
import { defineGameAsset } from '../core/registry';

/**
 * YENİ ASSET ŞABLONU (Copy-Paste Starter Template)
 *
 * Kurallar (Unity & Unreal Engine uyumu için):
 * 1. Ölçek: 1 Three.js birimi = 1 Metre (ör. 2m kapı -> height = 2.0).
 * 2. Ön Yön (Forward): +Z yönü asset'in ön yüzüdür, +Y yukarıdır.
 * 3. Materyal: Her zaman `THREE.MeshStandardMaterial` (veya `createIndustrialPBRMaterial`) kullanın ve `.name` verin.
 * 4. Statik tek parça prop'lar için `hierarchy: 'merge-by-material'`, hareketli/animasyonlu parçalar için `'preserve-hierarchy'` seçin.
 * 5. Oluşturduğunuz dosyayı `src/assets/index.ts` içine kaydedin.
 */

export interface TemplateAssetParams {
  width: number;
  height: number;
  depth: number;
  color: string;
}

export const templateAsset = defineGameAsset<TemplateAssetParams>({
  id: 'template-prop',
  name: 'TemplateProp',
  label: 'Template Prop',
  category: 'prop',
  pivot: 'bottom-center',
  hierarchy: 'merge-by-material',
  maxTriangles: 5000,
  defaultParams: {
    width: 1.0,
    height: 1.0,
    depth: 1.0,
    color: '#4f7cac',
  },
  paramSchema: {
    width: { type: 'number', label: 'Width (m)', min: 0.2, max: 5, step: 0.1 },
    height: { type: 'number', label: 'Height (m)', min: 0.2, max: 5, step: 0.1 },
    depth: { type: 'number', label: 'Depth (m)', min: 0.2, max: 5, step: 0.1 },
    color: { type: 'color', label: 'Base Color' },
  },
  build(params) {
    const root = new THREE.Group();
    root.name = 'TemplateProp';

    const mat = new THREE.MeshStandardMaterial({
      name: 'M_TemplateSurface',
      color: new THREE.Color(params.color),
      roughness: 0.5,
      metalness: 0.2,
    });

    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(params.width, params.height, params.depth),
      mat
    );
    mesh.position.y = params.height * 0.5;
    root.add(mesh);

    // Opsiyonel: Unreal (UBX_*) / Unity fizik çarpışma kutusu
    root.add(
      createBoxCollider(
        'TemplateProp',
        [params.width, params.height, params.depth],
        [0, params.height * 0.5, 0]
      )
    );

    // Opsiyonel: Oyun motorunda efekt/eşya bağlama noktası
    root.add(createSocket('TopAttach', [0, params.height, 0]));

    return { root };
  },
});
