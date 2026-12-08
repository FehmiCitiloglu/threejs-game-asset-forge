import * as THREE from 'three';

export type EngineTarget = 'unity' | 'unreal' | 'raw';

export type ExportFormat = 'glb' | 'gltf' | 'obj';

export type AssetCategory =
  | 'prop'
  | 'modular'
  | 'weapon'
  | 'vehicle'
  | 'character'
  | 'environment'
  | 'vfx-mesh';

/**
 * Pivot alignment rule applied in authoring/export space (1 unit = 1 meter):
 * - 'bottom-center': Grounds the asset so minY = 0 and X/Z are centered at 0.
 * - 'center': Centers bounding box around (0, 0, 0).
 * - 'origin': Preserves custom authored (0, 0, 0) pivot as-is (hinges, grips, wheels).
 */
export type PivotMode = 'bottom-center' | 'center' | 'origin';

/**
 * Determines how child meshes are structured for game engine import:
 * - 'merge-by-material': Merges static visual meshes sharing a material into 1 Mesh with clean Material Slots
 *   (1 StaticMesh in UE5 / 1 MeshRenderer in Unity), while keeping SOCKET_ and UCX_/UBX_/USP_ collision nodes separate.
 * - 'preserve-hierarchy': Keeps individual Object3D / Mesh hierarchy intact (required for articulated/animated parts).
 */
export type HierarchyMode = 'merge-by-material' | 'preserve-hierarchy';

export type ParamControlDef =
  | {
      type: 'number';
      label: string;
      min: number;
      max: number;
      step?: number;
    }
  | {
      type: 'boolean';
      label: string;
    }
  | {
      type: 'color';
      label: string;
    }
  | {
      type: 'select';
      label: string;
      options: readonly string[];
    };

export type ParamSchema = Record<string, ParamControlDef>;

// ---------------------------------------------------------------------------
// Real-Time Game VFX Emitter Types (Preview in Studio + Export .vfx.json Blueprint)
// ---------------------------------------------------------------------------

export type VFXPresetType =
  | 'fire'
  | 'sparks'
  | 'smoke'
  | 'muzzle-flash'
  | 'energy-aura'
  | 'thruster';

export interface VFXEmitterConfig {
  id: string;
  name: string;
  /** Name of the SOCKET_* or Object3D node this emitter is attached to ('' = root origin). */
  targetNode: string;
  preset: VFXPresetType;
  enabled: boolean;
  /** Particles spawned per second. */
  rate: number;
  /** Particle lifetime in seconds. */
  lifetime: number;
  /** Initial velocity along the socket's local +Z (or +Y for fire/smoke) in m/s. */
  speed: number;
  /** Cone spread angle / randomness (0..1). */
  spread: number;
  /** Start particle world size in meters. */
  sizeStart: number;
  /** End particle world size in meters. */
  sizeEnd: number;
  /** Hex start color (e.g. '#ffaa22'). */
  colorStart: string;
  /** Hex end color (e.g. '#ef4444'). */
  colorEnd: string;
  /** Vertical acceleration in m/s^2 (negative = falls down, positive = rises like smoke/fire). */
  gravity: number;
  /** Emission direction in target node's local space. */
  direction: 'local-z' | 'local-y' | 'radial';
  blending: 'additive' | 'normal';
}

// ---------------------------------------------------------------------------
// Non-Destructive Human Intervention / Blender-Style Override Types
// ---------------------------------------------------------------------------

export interface NodeTransformOverride {
  position: [number, number, number];
  quaternion: [number, number, number, number];
  scale: [number, number, number];
  visible?: boolean;
}

export interface MaterialOverride {
  color?: string;
  metalness?: number;
  roughness?: number;
  emissive?: string;
  emissiveIntensity?: number;
  flatShading?: boolean;
  doubleSided?: boolean;
}

export type AddedNodeKind =
  | 'box'
  | 'cylinder'
  | 'sphere'
  | 'cone'
  | 'torus'
  | 'capsule'
  | 'socket'
  | 'collider-box'
  | 'collider-sphere'
  | 'vfx-slash'
  | 'vfx-ring';

export interface AddedNodeSpec {
  id: string;
  name: string;
  parentName: string;
  kind: AddedNodeKind;
  position: [number, number, number];
  quaternion: [number, number, number, number];
  scale: [number, number, number];
  materialName?: string;
  material?: MaterialOverride;
}

export type TrackInterpolationMode = 'linear' | 'smooth' | 'step';

export interface SerializedKeyframeTrack {
  nodeName: string;
  property: 'position' | 'quaternion' | 'scale';
  interpolation: TrackInterpolationMode;
  times: number[];
  values: number[];
}

export interface SerializedAnimationClip {
  name: string;
  duration: number;
  tracks: SerializedKeyframeTrack[];
}

export interface SceneOverrideData {
  assetId: string;
  updatedAt: string;
  /** Optional procedural slider overrides saved by the user. */
  params?: Record<string, unknown>;
  /** Transform tweaks made with Move/Rotate/Scale gizmos keyed by unique node name. */
  nodeTransforms: Record<string, NodeTransformOverride>;
  /** Extra kitbash primitives, sockets, colliders, or VFX meshes added manually in Studio. */
  addedNodes: AddedNodeSpec[];
  /** Procedural sub-nodes hidden/deleted manually by the user. */
  deletedNodes: string[];
  /** PBR material tweaks keyed by material name. */
  materialOverrides: Record<string, MaterialOverride>;
  /** Custom or edited keyframe animations authored in the Studio Timeline. */
  customAnimations: SerializedAnimationClip[];
  /** Live VFX emitters configured on sockets/nodes. */
  vfxEmitters: VFXEmitterConfig[];
}

// ---------------------------------------------------------------------------
// Asset Definition & Export Types
// ---------------------------------------------------------------------------

export interface BuiltGameAsset {
  /** Root container in Three.js space (1 unit = 1 meter, +Y Up, +Z Front). */
  root: THREE.Group;
  /** Optional animation clips exported directly into GLB/glTF for Unity & Unreal. */
  animations?: THREE.AnimationClip[];
  /** Optional default VFX emitters attached to sockets for live preview & .vfx.json blueprint export. */
  vfxEmitters?: VFXEmitterConfig[];
  /** Optional cleanup callback for custom disposable resources. */
  dispose?: () => void;
}

export interface GameAssetDefinition<TParams extends object = Record<string, any>> {
  /** Unique kebab-case ID (e.g. 'scifi-crate'). */
  id: string;
  /** Base PascalCase asset name without engine prefix (e.g. 'SciFiCrate'). */
  name: string;
  /** Human-readable title shown in the Studio UI. */
  label: string;
  /** Asset category for organization and recommended budgets. */
  category: AssetCategory;
  /** Short description of the asset. */
  description?: string;
  /** Pivot behavior enforced during preparation/export. */
  pivot: PivotMode;
  /** Whether to combine static meshes into material slots or preserve transform hierarchy. */
  hierarchy: HierarchyMode;
  /** Recommended triangle budget warning threshold. */
  maxTriangles?: number;
  /** Default procedural parameters. */
  defaultParams: TParams;
  /** UI parameter schema for interactive tweaking in the Studio. */
  paramSchema?: ParamSchema;
  /** Factory function creating the asset from current parameters. */
  build: (params: TParams) => BuiltGameAsset;
}

export interface ExportOptions {
  target: EngineTarget;
  format: ExportFormat;
  /** Automatically apply engine naming conventions (e.g. SM_, SK_, M_ for Unreal). */
  applyNamingConvention?: boolean;
  /** Override hierarchy mode ('auto' uses the asset definition's setting). */
  hierarchyOverride?: HierarchyMode | 'auto';
  /** Include custom collision meshes (UCX_, UBX_, USP_, UCP_). */
  includeColliders?: boolean;
  /** Generate UV1 (TEXCOORD_1) channel if missing for lightmap baking in Unity/UE5. */
  ensureLightmapUV1?: boolean;
  /** Export companion <AssetName>.vfx.json particle blueprint if VFX emitters are present. */
  includeVFXBlueprint?: boolean;
  /** Optional scale multiplier override (defaults to standard glTF 1 unit = 1m, or 100x for Unreal OBJ). */
  scaleMultiplier?: number;
  /**
   * Forward-axis alignment:
   * - 'gltf-z-forward' (default): Standard +Z forward (Unity native forward, UE5 Interchange glTF standard).
   * - 'unreal-x-forward': Rotates -90 deg around Y so +Z authored front aligns with +X axis on import if needed.
   */
  forwardAxis?: 'gltf-z-forward' | 'unreal-x-forward';
  /** Maximum embedded procedural texture resolution. */
  maxTextureSize?: number;
  /** Optional human override patch applied on top of procedural asset build. */
  overrideData?: SceneOverrideData | null;
}

export type ValidationSeverity = 'error' | 'warning' | 'info';

export interface ValidationIssue {
  severity: ValidationSeverity;
  code: string;
  message: string;
  objectName?: string;
}

export interface AssetStats {
  triangles: number;
  vertices: number;
  visualMeshCount: number;
  colliderMeshCount: number;
  socketCount: number;
  materialCount: number;
  textureCount: number;
  animationCount: number;
  vfxEmitterCount: number;
  dimensionsMeters: { x: number; y: number; z: number };
  boundsMin: { x: number; y: number; z: number };
  boundsMax: { x: number; y: number; z: number };
}

export interface ValidationReport {
  valid: boolean;
  stats: AssetStats;
  issues: ValidationIssue[];
}

export interface ExportArtifactFile {
  filename: string;
  mimeType: string;
  data: Uint8Array | string;
}

export interface ExportResult {
  assetId: string;
  target: EngineTarget;
  format: ExportFormat;
  primaryFile: ExportArtifactFile;
  auxiliaryFiles: ExportArtifactFile[];
  report: ValidationReport;
}
