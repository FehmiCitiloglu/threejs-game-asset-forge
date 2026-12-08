import { assetRegistry } from '../core/registry';
import { defenseTurretAsset } from './defense-turret';
import { modularWallAsset } from './modular-wall';
import { plasmaBladeAsset } from './plasma-blade';
import { sciFiCrateAsset } from './scifi-crate';

/**
 * Tüm oyun assetlerinizi buraya kaydedin.
 * Buraya eklenen her asset hem Web 3D Studio'da hem de `npm run export` CLI komutunda otomatik görünür.
 */
export function registerAllAssets(): void {
  if (assetRegistry.list().length > 0) return;

  assetRegistry.register(sciFiCrateAsset);
  assetRegistry.register(modularWallAsset);
  assetRegistry.register(defenseTurretAsset);
  assetRegistry.register(plasmaBladeAsset);
}

registerAllAssets();

export { assetRegistry };
