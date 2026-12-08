import type { GameAssetDefinition } from './types';

class AssetRegistry {
  private readonly definitions = new Map<string, GameAssetDefinition<any>>();

  register<TParams extends object>(
    definition: GameAssetDefinition<TParams>
  ): GameAssetDefinition<TParams> {
    if (this.definitions.has(definition.id)) {
      throw new Error(`Duplicate game asset id registered: "${definition.id}"`);
    }
    this.definitions.set(definition.id, definition);
    return definition;
  }

  get(id: string): GameAssetDefinition<any> | undefined {
    return this.definitions.get(id);
  }

  list(): GameAssetDefinition<any>[] {
    return Array.from(this.definitions.values());
  }
}

export const assetRegistry = new AssetRegistry();

export function defineGameAsset<TParams extends object>(
  definition: GameAssetDefinition<TParams>
): GameAssetDefinition<TParams> {
  return definition;
}
