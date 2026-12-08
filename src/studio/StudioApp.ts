import GUI from 'lil-gui';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { ViewHelper } from 'three/addons/helpers/ViewHelper.js';
import { assetRegistry } from '../assets';
import { exportGameAsset, prepareAssetForExport } from '../core/exporter';
import {
  applyPivotAlignment,
  computeVisualBoundingBox,
  disposeObject3D,
  isColliderObject,
  isSocketObject,
} from '../core/geometry-utils';
import {
  applySceneOverridesToBuiltAsset,
  createAddedNodeDefaultSpec,
  createDefaultVFXEmitter,
  createEmptyOverrideData,
  hasAnyOverrides,
} from '../core/overrides';
import type {
  AddedNodeKind,
  BuiltGameAsset,
  EngineTarget,
  ExportArtifactFile,
  ExportFormat,
  GameAssetDefinition,
  SceneOverrideData,
  VFXEmitterConfig,
  VFXPresetType,
} from '../core/types';
import { validateGameAsset } from '../core/validator';
import { EditorHistory } from './EditorHistory';
import { TimelineController } from './TimelineController';
import { VFXSystem } from './VFXSystem';

type ShadingMode = 'pbr' | 'wireframe' | 'uv-checker' | 'normals';
type GizmoToolMode = 'select' | 'translate' | 'rotate' | 'scale';
type LightingPreset = 'studio' | 'daylight' | 'dark-vfx';

const bundledOverrides = import.meta.glob<SceneOverrideData>('../assets/overrides/*.override.json', {
  eager: true,
  import: 'default',
});

export class StudioApp {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;

  // Perspective + Orthographic + Quad-View cameras
  private readonly perspCamera: THREE.PerspectiveCamera;
  private readonly orthoCamera: THREE.OrthographicCamera;
  private activeCamera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  private isOrtho = false;
  private isQuadView = false;
  private readonly quadOrthoTop = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.05, 200);
  private readonly quadOrthoFront = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.05, 200);
  private readonly quadOrthoRight = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.05, 200);

  private readonly controls: OrbitControls;
  private readonly transformControls: TransformControls;
  private readonly viewHelper: ViewHelper;
  private readonly clock = new THREE.Clock();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerDownPos = new THREE.Vector2();

  // Lights
  private hemiLight!: THREE.HemisphereLight;
  private keyLight!: THREE.DirectionalLight;
  private rimLight!: THREE.DirectionalLight;
  private studioEnvTex: THREE.Texture;

  // Viewport helpers
  private readonly gridGroup = new THREE.Group();
  private readonly mannequinGroup = new THREE.Group();
  private readonly axesGroup = new THREE.Group();
  private readonly socketVizGroup = new THREE.Group();
  private boxHelper: THREE.Box3Helper | null = null;
  private selectionBoxHelper: THREE.BoxHelper | null = null;
  private readonly uvCheckerTexture: THREE.DataTexture;

  // Active asset & human override state
  private activeDef: GameAssetDefinition<any> | null = null;
  private activeParams: Record<string, any> = {};
  private overrideData: SceneOverrideData = createEmptyOverrideData('init');
  private isDirty = false;

  private activeBuilt: BuiltGameAsset | null = null;
  private activeVfxEmitters: VFXEmitterConfig[] = [];
  private selectedObject: THREE.Object3D | null = null;

  private readonly activeContainer = new THREE.Group();
  private readonly wireframeOverlayGroup = new THREE.Group();
  private gui: GUI | null = null;

  // Subsystems
  private readonly history = new EditorHistory(60);
  private readonly vfxSystem: VFXSystem;
  private readonly timeline: TimelineController;

  private toolMode: GizmoToolMode = 'translate';
  private snapEnabled = false;
  private shadingMode: ShadingMode = 'pbr';
  private toastTimer: number | null = null;

  constructor(container: HTMLElement) {
    this.container = container;

    const pixelRatio = Math.min(window.devicePixelRatio, 2);
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      preserveDrawingBuffer: true, // Enables 1-click PNG Snapshot capture!
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.autoClear = false;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.studioEnvTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.studioEnvTex;
    pmrem.dispose();

    const aspect = Math.max(0.1, container.clientWidth / Math.max(1, container.clientHeight));
    this.perspCamera = new THREE.PerspectiveCamera(45, aspect, 0.05, 500);
    this.perspCamera.position.set(2.6, 2.0, 3.2);

    this.orthoCamera = new THREE.OrthographicCamera(
      -2.5 * aspect,
      2.5 * aspect,
      2.5,
      -2.5,
      0.05,
      500
    );
    this.orthoCamera.position.copy(this.perspCamera.position);
    this.activeCamera = this.perspCamera;

    this.controls = new OrbitControls(this.activeCamera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.target.set(0, 0.7, 0);

    // Blender-style 3D Transform Gizmo (Three.js r174: getHelper() adds Object3D root)
    this.transformControls = new TransformControls(this.activeCamera, this.renderer.domElement);
    this.transformControls.setSpace('local');
    this.transformControls.setSize(0.85);
    this.scene.add(this.transformControls.getHelper());

    this.transformControls.addEventListener('dragging-changed', (e) => {
      const dragging = Boolean(e.value);
      this.controls.enabled = !dragging;
      if (dragging) {
        this.timeline.setPlaying(false);
      } else {
        this.commitSelectedTransformOverride();
      }
    });

    this.transformControls.addEventListener('objectChange', () => {
      this.syncTransformInputsFromSelection();
      this.refreshSelectionVisuals();
      this.refreshSocketGizmos();
    });

    // Bottom-right Blender 3D Axis Orientation Gizmo
    this.viewHelper = new ViewHelper(this.perspCamera, this.renderer.domElement);

    this.uvCheckerTexture = this.createUVCheckerTexture();
    this.vfxSystem = new VFXSystem(pixelRatio);
    this.scene.add(this.vfxSystem.group);

    this.timeline = new TimelineController({
      getSelectedObject: () => this.selectedObject,
      selectObjectByName: (name) => this.selectObjectByName(name),
      onClipsMutated: (clips) => {
        this.overrideData.customAnimations = clips;
        this.pushHistoryAndMarkDirty();
        this.updateStatsAndValidation();
      },
      onPoseUpdated: () => {
        this.syncTransformInputsFromSelection();
        this.refreshSelectionVisuals();
        this.refreshSocketGizmos();
      },
    });

    this.setupLighting();
    this.setupMetricGrid();
    this.setupHumanReferenceMannequin();
    this.setupOriginAndForwardGizmo();

    this.scene.add(this.activeContainer);
    this.scene.add(this.wireframeOverlayGroup);
    this.scene.add(this.socketVizGroup);

    this.bindUI();
    this.bindViewportPicking();
    this.bindKeyboardShortcuts();
    this.populateAssetCatalog();

    const first = assetRegistry.list()[0];
    if (first) {
      void this.selectAsset(first.id, true);
    }

    window.addEventListener('resize', this.onResize);
    this.renderer.setAnimationLoop(this.animate);
  }

  private setupLighting(): void {
    this.hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.55);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xffffff, 1.8);
    this.keyLight.position.set(5, 8, 6);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.camera.near = 0.5;
    this.keyLight.shadow.camera.far = 35;
    const d = 7;
    this.keyLight.shadow.camera.left = -d;
    this.keyLight.shadow.camera.right = d;
    this.keyLight.shadow.camera.top = d;
    this.keyLight.shadow.camera.bottom = -d;
    this.keyLight.shadow.bias = -0.0005;
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(0x7dd3fc, 0.65);
    this.rimLight.position.set(-5, 4, -5);
    this.scene.add(this.rimLight);

    const shadowCatcher = new THREE.Mesh(
      new THREE.PlaneGeometry(40, 40),
      new THREE.ShadowMaterial({ opacity: 0.28 })
    );
    shadowCatcher.rotation.x = -Math.PI / 2;
    shadowCatcher.position.y = -0.001;
    shadowCatcher.receiveShadow = true;
    this.scene.add(shadowCatcher);
  }

  private applyLightingPreset(preset: LightingPreset): void {
    if (preset === 'studio') {
      this.scene.environment = this.studioEnvTex;
      this.renderer.toneMappingExposure = 1.05;
      this.hemiLight.intensity = 0.55;
      this.keyLight.intensity = 1.8;
      this.keyLight.color.setHex(0xffffff);
      this.rimLight.intensity = 0.65;
    } else if (preset === 'daylight') {
      this.scene.environment = this.studioEnvTex;
      this.renderer.toneMappingExposure = 1.2;
      this.hemiLight.intensity = 0.9;
      this.keyLight.intensity = 2.6;
      this.keyLight.color.setHex(0xfff7ed);
      this.rimLight.intensity = 0.4;
    } else if (preset === 'dark-vfx') {
      this.scene.environment = this.studioEnvTex;
      this.renderer.toneMappingExposure = 0.72;
      this.hemiLight.intensity = 0.15;
      this.keyLight.intensity = 0.45;
      this.keyLight.color.setHex(0x93c5fd);
      this.rimLight.intensity = 0.9;
    }
  }

  private setupMetricGrid(): void {
    const minorGrid = new THREE.GridHelper(10, 100, 0x1e293b, 0x151e30);
    minorGrid.position.y = -0.0005;
    const majorGrid = new THREE.GridHelper(20, 20, 0x475569, 0x293548);
    this.gridGroup.add(minorGrid, majorGrid);
    this.scene.add(this.gridGroup);
  }

  private setupHumanReferenceMannequin(): void {
    const ghostMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      roughness: 0.4,
      metalness: 0.1,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    });

    const legs = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.11, 0.88, 14), ghostMat);
    legs.position.y = 0.44;
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.18, 0.34, 6, 14), ghostMat);
    torso.position.y = 1.18;
    const shoulders = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.14, 0.22), ghostMat);
    shoulders.position.y = 1.4;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.115, 16, 12), ghostMat);
    head.position.y = 1.685;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 1.8, 6), ghostMat);
    pole.position.set(0.32, 0.9, 0);
    const capTop = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.01, 0.02), ghostMat);
    capTop.position.set(0.32, 1.8, 0);

    this.mannequinGroup.add(legs, torso, shoulders, head, pole, capTop);
    this.mannequinGroup.position.set(-1.35, 0, 0);
    this.scene.add(this.mannequinGroup);
  }

  private setupOriginAndForwardGizmo(): void {
    const axes = new THREE.AxesHelper(0.75);
    axes.position.y = 0.002;
    const forwardArrow = new THREE.ArrowHelper(
      new THREE.Vector3(0, 0, 1),
      new THREE.Vector3(0, 0.004, 0),
      1.15,
      0x38bdf8,
      0.2,
      0.12
    );
    const originRing = new THREE.Mesh(
      new THREE.RingGeometry(0.06, 0.085, 24),
      new THREE.MeshBasicMaterial({ color: 0xfacc15, side: THREE.DoubleSide })
    );
    originRing.rotation.x = -Math.PI / 2;
    originRing.position.y = 0.003;

    this.axesGroup.add(axes, forwardArrow, originRing);
    this.scene.add(this.axesGroup);
  }

  private createUVCheckerTexture(): THREE.DataTexture {
    const size = 256;
    const cells = 16;
    const cellSize = size / cells;
    const data = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const isDark = (Math.floor(x / cellSize) + Math.floor(y / cellSize)) % 2 === 0;
        const idx = (y * size + x) * 4;
        const base = isDark ? 42 : 215;
        data[idx] = Math.min(255, Math.round(base * (0.75 + 0.35 * (x / size))));
        data[idx + 1] = base;
        data[idx + 2] = Math.min(255, Math.round(base * (0.75 + 0.35 * (y / size))));
        data[idx + 3] = 255;
      }
    }
    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.needsUpdate = true;
    return tex;
  }

  // ---------------------------------------------------------------------------
  // Asset Loading & Override Persistence
  // ---------------------------------------------------------------------------

  private populateAssetCatalog(): void {
    const listEl = document.getElementById('asset-list');
    if (!listEl) return;
    listEl.innerHTML = '';

    for (const def of assetRegistry.list()) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'asset-item';
      btn.dataset.assetId = def.id;
      btn.innerHTML = `
        <span class="asset-item-title">${def.label}</span>
        <span class="asset-item-cat">${def.category}</span>
      `;
      btn.addEventListener('click', () => {
        void this.selectAsset(def.id, true);
      });
      listEl.appendChild(btn);
    }
  }

  public async selectAsset(id: string, refitCamera = false): Promise<void> {
    const def = assetRegistry.get(id);
    if (!def) return;

    this.activeDef = def;
    this.activeParams = structuredClone(def.defaultParams);
    this.overrideData = await this.fetchOverrideFromServer(id);
    if (this.overrideData.params) {
      Object.assign(this.activeParams, structuredClone(this.overrideData.params));
    }
    this.isDirty = false;
    this.updateSaveButtonUI();
    this.history.clear(this.overrideData);

    document.querySelectorAll<HTMLElement>('.asset-item').forEach((el) => {
      el.classList.toggle('active', el.dataset.assetId === id);
    });

    this.setText('asset-description', def.description ?? '');
    this.rebuildParamGUI(def);
    this.rebuildActiveAsset(refitCamera);
  }

  private getOverrideStorageKey(assetId: string): string {
    return `asset-forge:override:${assetId}`;
  }

  private async fetchOverrideFromServer(assetId: string): Promise<SceneOverrideData> {
    if (import.meta.env.DEV) {
      try {
        const resp = await fetch(`/api/overrides/${encodeURIComponent(assetId)}`);
        if (resp.ok) {
          const json = (await resp.json()) as { exists: boolean; data: SceneOverrideData | null };
          if (json.exists && json.data) {
            return json.data;
          }
        }
      } catch {
        // Static preview build without Vite dev middleware
      }
      return createEmptyOverrideData(assetId);
    }

    try {
      const raw = window.localStorage.getItem(this.getOverrideStorageKey(assetId));
      if (raw) {
        return JSON.parse(raw) as SceneOverrideData;
      }
    } catch {
      // Ignore unavailable or invalid localStorage entries
    }

    const bundled = bundledOverrides[`../assets/overrides/${assetId}.override.json`];
    if (bundled) {
      return structuredClone(bundled);
    }

    return createEmptyOverrideData(assetId);
  }

  private async saveOverrideToServer(): Promise<void> {
    if (!this.activeDef) return;
    this.overrideData.assetId = this.activeDef.id;
    this.overrideData.updatedAt = new Date().toISOString();
    this.overrideData.params = structuredClone(this.activeParams);

    if (import.meta.env.DEV) {
      try {
        const resp = await fetch(`/api/overrides/${encodeURIComponent(this.activeDef.id)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(this.overrideData),
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        this.isDirty = false;
        this.updateSaveButtonUI();
        this.showToast(`Saved src/assets/overrides/${this.activeDef.id}.override.json`);
      } catch (err) {
        this.showToast(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }

    try {
      window.localStorage.setItem(
        this.getOverrideStorageKey(this.activeDef.id),
        JSON.stringify(this.overrideData)
      );
      this.isDirty = false;
      this.updateSaveButtonUI();
      this.showToast('Saved overrides to browser storage');
    } catch (err) {
      this.showToast(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async revertAllManualOverrides(): Promise<void> {
    if (!this.activeDef) return;
    const id = this.activeDef.id;
    if (import.meta.env.DEV) {
      try {
        await fetch(`/api/overrides/${encodeURIComponent(id)}`, { method: 'DELETE' });
      } catch {
        // Ignore if offline
      }
    } else {
      try {
        window.localStorage.removeItem(this.getOverrideStorageKey(id));
      } catch {
        // Ignore unavailable localStorage
      }
    }
    this.overrideData = createEmptyOverrideData(id);
    this.activeParams = structuredClone(this.activeDef.defaultParams);
    this.isDirty = false;
    this.updateSaveButtonUI();
    this.history.clear(this.overrideData);
    this.rebuildParamGUI(this.activeDef);
    this.rebuildActiveAsset(false);
    this.showToast('Reverted all manual overrides');
  }

  private pushHistoryAndMarkDirty(): void {
    this.overrideData.updatedAt = new Date().toISOString();
    this.overrideData.params = structuredClone(this.activeParams);
    this.history.push(this.overrideData);
    this.isDirty = true;
    this.updateSaveButtonUI();
    this.updateUndoRedoButtons();
    this.updateOverrideSummary();
  }

  private restoreFromHistorySnapshot(snapshot: SceneOverrideData): void {
    const prevSelectedName = this.selectedObject?.name ?? null;
    this.overrideData = structuredClone(snapshot);
    if (this.activeDef) {
      this.activeParams = {
        ...structuredClone(this.activeDef.defaultParams),
        ...(this.overrideData.params ? structuredClone(this.overrideData.params) : {}),
      };
      this.rebuildParamGUI(this.activeDef);
    }
    this.isDirty = true;
    this.updateSaveButtonUI();
    this.updateUndoRedoButtons();
    this.rebuildActiveAsset(false, prevSelectedName);
  }

  private updateSaveButtonUI(): void {
    const btn = document.getElementById('btn-save-override');
    if (!btn) return;
    btn.classList.toggle('dirty', this.isDirty);
    btn.innerHTML = this.isDirty ? '💾 Save* <kbd>⌘S</kbd>' : '💾 Saved <kbd>⌘S</kbd>';
  }

  private updateUndoRedoButtons(): void {
    const undoBtn = document.getElementById('btn-undo') as HTMLButtonElement | null;
    const redoBtn = document.getElementById('btn-redo') as HTMLButtonElement | null;
    if (undoBtn) undoBtn.disabled = !this.history.canUndo();
    if (redoBtn) redoBtn.disabled = !this.history.canRedo();
  }

  private updateOverrideSummary(): void {
    const tfCount = Object.keys(this.overrideData.nodeTransforms).length;
    const addCount = this.overrideData.addedNodes.length;
    const delCount = this.overrideData.deletedNodes.length;
    const matCount = Object.keys(this.overrideData.materialOverrides).length;
    const animCount = this.overrideData.customAnimations.length;
    const vfxCount = this.overrideData.vfxEmitters.length;

    if (!hasAnyOverrides(this.overrideData)) {
      this.setText('override-summary', 'Henüz manuel müdahale yok (saf prosedürel kod).');
      return;
    }

    this.setText(
      'override-summary',
      `Aktif müdahaleler: ${tfCount} transform, ${addCount} eklenen parça, ${delCount} silinen, ${matCount} materyal, ${animCount} klip, ${vfxCount} VFX.`
    );
  }

  // ---------------------------------------------------------------------------
  // Scene Building, Outliner & Selection
  // ---------------------------------------------------------------------------

  private rebuildParamGUI(def: GameAssetDefinition<any>): void {
    if (this.gui) {
      this.gui.destroy();
      this.gui = null;
    }

    const container = document.getElementById('gui-container');
    if (!container || !def.paramSchema) return;

    this.gui = new GUI({ container, title: `${def.name} Parameters` });

    for (const [key, control] of Object.entries(def.paramSchema)) {
      const onParamChanged = () => {
        const keepSel = this.selectedObject?.name ?? null;
        this.rebuildActiveAsset(false, keepSel);
      };
      const onParamFinish = () => {
        this.pushHistoryAndMarkDirty();
      };

      if (control.type === 'number') {
        this.gui
          .add(this.activeParams, key, control.min, control.max, control.step ?? 0.05)
          .name(control.label)
          .onChange(onParamChanged)
          .onFinishChange(onParamFinish);
      } else if (control.type === 'boolean') {
        this.gui
          .add(this.activeParams, key)
          .name(control.label)
          .onChange(() => {
            onParamChanged();
            onParamFinish();
          });
      } else if (control.type === 'color') {
        this.gui
          .addColor(this.activeParams, key)
          .name(control.label)
          .onChange(onParamChanged)
          .onFinishChange(onParamFinish);
      } else if (control.type === 'select') {
        this.gui
          .add(this.activeParams, key, [...control.options])
          .name(control.label)
          .onChange(() => {
            onParamChanged();
            onParamFinish();
          });
      }
    }
  }

  private clearActiveSceneObjects(): void {
    this.selectObject(null);

    if (this.activeBuilt) {
      this.activeBuilt.dispose?.();
      disposeObject3D(this.activeBuilt.root);
      this.activeBuilt = null;
    }

    this.activeContainer.clear();
    disposeObject3D(this.wireframeOverlayGroup);
    this.wireframeOverlayGroup.clear();
    disposeObject3D(this.socketVizGroup);
    this.socketVizGroup.clear();

    if (this.boxHelper) {
      this.scene.remove(this.boxHelper);
      this.boxHelper.dispose();
      this.boxHelper = null;
    }
  }

  private rebuildActiveAsset(refitCamera: boolean, restoreSelectionName: string | null = null): void {
    if (!this.activeDef) return;
    this.clearActiveSceneObjects();

    const built = this.activeDef.build(this.activeParams);
    this.activeBuilt = built;

    // Align base pivot first, then layer human overrides cleanly on top!
    applyPivotAlignment(built.root, this.activeDef.pivot);

    const { animations, vfxEmitters } = applySceneOverridesToBuiltAsset(
      built,
      this.overrideData,
      this.activeDef.name
    );
    this.activeVfxEmitters = vfxEmitters;

    built.root.traverse((node) => {
      if (node instanceof THREE.Mesh && !isColliderObject(node)) {
        node.castShadow = true;
        node.receiveShadow = true;
      }
    });

    this.activeContainer.add(built.root);

    const bbox = computeVisualBoundingBox(built.root);
    this.mannequinGroup.position.set(Math.min(-0.95, bbox.min.x - 0.65), 0, 0);

    this.boxHelper = new THREE.Box3Helper(bbox, new THREE.Color(0xfacc15));
    const showBbox = (document.getElementById('toggle-bbox') as HTMLInputElement | null)?.checked;
    this.boxHelper.visible = Boolean(showBbox);
    this.scene.add(this.boxHelper);

    this.refreshSocketGizmos();
    this.applyShadingMode();
    this.applyVisibilityToggles();

    // Bind VFX & Timeline subsystems
    this.vfxSystem.setTargetRoot(built.root);
    this.vfxSystem.syncEmitters(this.activeVfxEmitters);
    this.timeline.bindAsset(built.root, animations, this.overrideData.customAnimations);

    this.renderOutliner();
    this.renderVFXInspector();
    this.updateOverrideSummary();
    this.updateUndoRedoButtons();
    this.updateStatsAndValidation();

    if (restoreSelectionName) {
      this.selectObjectByName(restoreSelectionName);
    }

    if (refitCamera) {
      this.frameActiveAsset();
    }
  }

  private renderOutliner(): void {
    const treeEl = document.getElementById('outliner-tree');
    if (!treeEl || !this.activeBuilt) return;
    treeEl.innerHTML = '';

    let nodeCount = 0;

    const walk = (node: THREE.Object3D, depth: number) => {
      if (node !== this.activeBuilt!.root) {
        nodeCount++;
        const row = document.createElement('div');
        row.className = 'outliner-row';
        if (this.selectedObject === node) row.classList.add('selected');
        row.style.paddingLeft = `${6 + depth * 12}px`;

        const isSock = isSocketObject(node);
        const isCol = isColliderObject(node);
        const tagClass = isSock ? 'socket' : isCol ? 'collider' : '';
        const tagText = isSock
          ? 'SOCKET'
          : isCol
            ? 'COLLIDER'
            : node instanceof THREE.Mesh
              ? 'MESH'
              : 'GROUP';

        const label = document.createElement('div');
        label.className = 'outliner-label';
        label.innerHTML = `<span class="outliner-tag ${tagClass}">${tagText}</span><span>${node.name}</span>`;

        const eyeBtn = document.createElement('button');
        eyeBtn.type = 'button';
        eyeBtn.className = 'outliner-eye';
        eyeBtn.textContent = node.visible ? '👁' : '🚫';
        eyeBtn.title = 'Toggle Visibility';
        eyeBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          node.visible = !node.visible;
          this.recordNodeTransform(node);
          this.pushHistoryAndMarkDirty();
          this.renderOutliner();
        });

        row.append(label, eyeBtn);
        row.addEventListener('click', () => this.selectObject(node));
        treeEl.appendChild(row);
      }

      for (const child of node.children) {
        walk(child, node === this.activeBuilt!.root ? 0 : depth + 1);
      }
    };

    walk(this.activeBuilt.root, 0);
    this.setText('outliner-count', `${nodeCount} parts`);
  }

  public selectObjectByName(name: string): void {
    if (!this.activeBuilt) return;
    const found = this.activeBuilt.root.getObjectByName(name) ?? null;
    this.selectObject(found);
  }

  public selectObject(obj: THREE.Object3D | null): void {
    if (obj && this.activeBuilt && obj === this.activeBuilt.root) {
      obj = null;
    }
    this.selectedObject = obj;

    if (this.selectionBoxHelper) {
      this.scene.remove(this.selectionBoxHelper);
      this.selectionBoxHelper.dispose();
      this.selectionBoxHelper = null;
    }

    if (obj) {
      this.setText('stat-selected', obj.name || obj.type);
      if (this.toolMode !== 'select') {
        this.transformControls.attach(obj);
      } else {
        this.transformControls.detach();
      }

      if (obj instanceof THREE.Mesh) {
        this.selectionBoxHelper = new THREE.BoxHelper(obj, 0x38bdf8);
        this.scene.add(this.selectionBoxHelper);
      }
    } else {
      this.setText('stat-selected', 'None');
      this.transformControls.detach();
    }

    this.renderOutliner();
    this.syncInspectorFromSelection();
  }

  private refreshSelectionVisuals(): void {
    if (this.selectionBoxHelper) {
      this.selectionBoxHelper.update();
    }
  }

  private recordNodeTransform(node: THREE.Object3D): void {
    if (!this.activeBuilt || node === this.activeBuilt.root) return;
    this.overrideData.nodeTransforms[node.name] = {
      position: [
        Number(node.position.x.toFixed(4)),
        Number(node.position.y.toFixed(4)),
        Number(node.position.z.toFixed(4)),
      ],
      quaternion: [
        Number(node.quaternion.x.toFixed(5)),
        Number(node.quaternion.y.toFixed(5)),
        Number(node.quaternion.z.toFixed(5)),
        Number(node.quaternion.w.toFixed(5)),
      ],
      scale: [
        Number(node.scale.x.toFixed(4)),
        Number(node.scale.y.toFixed(4)),
        Number(node.scale.z.toFixed(4)),
      ],
      visible: node.visible,
    };

    // Keep addedNodeSpec synced too if this node was user-added!
    const addedId = node.userData?.addedNodeId;
    if (addedId) {
      const spec = this.overrideData.addedNodes.find((a) => a.id === addedId);
      if (spec) {
        spec.position = [...this.overrideData.nodeTransforms[node.name].position];
        spec.quaternion = [...this.overrideData.nodeTransforms[node.name].quaternion];
        spec.scale = [...this.overrideData.nodeTransforms[node.name].scale];
      }
    }
  }

  private commitSelectedTransformOverride(): void {
    if (!this.selectedObject) return;
    this.recordNodeTransform(this.selectedObject);

    if (this.timeline.autoKey) {
      this.timeline.insertKeyframeForSelected();
    } else {
      this.pushHistoryAndMarkDirty();
      this.updateStatsAndValidation();
    }
  }

  // ---------------------------------------------------------------------------
  // N-Panel Object & PBR Material Inspector
  // ---------------------------------------------------------------------------

  private syncInspectorFromSelection(): void {
    const emptyEl = document.getElementById('insp-empty');
    const tfPanel = document.getElementById('insp-transform-panel');
    const matSection = document.getElementById('insp-material-section');

    if (!this.selectedObject) {
      emptyEl?.classList.remove('hidden');
      tfPanel?.classList.add('hidden');
      matSection?.classList.add('hidden');
      this.setText('insp-node-type', '-');
      return;
    }

    emptyEl?.classList.add('hidden');
    tfPanel?.classList.remove('hidden');

    const obj = this.selectedObject;
    this.setText('insp-node-name', obj.name);
    this.setText(
      'insp-node-type',
      isSocketObject(obj)
        ? 'SOCKET'
        : isColliderObject(obj)
          ? 'COLLIDER'
          : obj instanceof THREE.Mesh
            ? 'MESH'
            : 'GROUP'
    );

    this.syncTransformInputsFromSelection();

    // Material inspector if visual Mesh with MeshStandardMaterial
    if (obj instanceof THREE.Mesh && !isColliderObject(obj)) {
      const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      if (mat instanceof THREE.MeshStandardMaterial) {
        matSection?.classList.remove('hidden');
        this.setText('mat-slot-name', mat.name || 'M_Unnamed');
        this.setInputValue('mat-color', `#${mat.color.getHexString()}`);
        this.setInputValue('mat-metalness', String(mat.metalness));
        this.setText('mat-metal-val', mat.metalness.toFixed(2));
        this.setInputValue('mat-roughness', String(mat.roughness));
        this.setText('mat-rough-val', mat.roughness.toFixed(2));
        this.setInputValue('mat-emissive', `#${mat.emissive.getHexString()}`);
        this.setInputValue('mat-emissive-int', String(mat.emissiveIntensity));
        this.setText('mat-emissive-val', mat.emissiveIntensity.toFixed(1));
        const flatEl = document.getElementById('mat-flat') as HTMLInputElement | null;
        if (flatEl) flatEl.checked = mat.flatShading;
        const dblEl = document.getElementById('mat-double') as HTMLInputElement | null;
        if (dblEl) dblEl.checked = mat.side === THREE.DoubleSide;
        return;
      }
    }

    matSection?.classList.add('hidden');
  }

  private syncTransformInputsFromSelection(): void {
    const obj = this.selectedObject;
    if (!obj) return;

    this.setInputValue('tf-pos-x', obj.position.x.toFixed(3));
    this.setInputValue('tf-pos-y', obj.position.y.toFixed(3));
    this.setInputValue('tf-pos-z', obj.position.z.toFixed(3));

    const rx = THREE.MathUtils.radToDeg(obj.rotation.x);
    const ry = THREE.MathUtils.radToDeg(obj.rotation.y);
    const rz = THREE.MathUtils.radToDeg(obj.rotation.z);
    this.setInputValue('tf-rot-x', rx.toFixed(1));
    this.setInputValue('tf-rot-y', ry.toFixed(1));
    this.setInputValue('tf-rot-z', rz.toFixed(1));

    this.setInputValue('tf-scl-x', obj.scale.x.toFixed(3));
    this.setInputValue('tf-scl-y', obj.scale.y.toFixed(3));
    this.setInputValue('tf-scl-z', obj.scale.z.toFixed(3));
  }

  // ---------------------------------------------------------------------------
  // Game Modeling Actions (Kitbash Add, Delete, Mirror X, Ground, Auto-Fit Collider)
  // ---------------------------------------------------------------------------

  private addSceneNode(kind: AddedNodeKind): void {
    if (!this.activeBuilt || !this.activeDef) return;
    const parentObj =
      this.selectedObject && !isSocketObject(this.selectedObject) && !(this.selectedObject instanceof THREE.Mesh)
        ? this.selectedObject
        : this.activeBuilt.root;

    const spec = createAddedNodeDefaultSpec(kind, this.activeBuilt.root, parentObj.name);
    this.overrideData.addedNodes.push(spec);
    this.pushHistoryAndMarkDirty();
    this.rebuildActiveAsset(false, spec.name);
    this.showToast(`Added ${spec.name}`);
  }

  private deleteSelectedNode(): void {
    if (!this.selectedObject || !this.activeBuilt) return;
    const target = this.selectedObject;
    const name = target.name;
    const addedId = target.userData?.addedNodeId;

    if (addedId) {
      this.overrideData.addedNodes = this.overrideData.addedNodes.filter((a) => a.id !== addedId);
    } else if (!this.overrideData.deletedNodes.includes(name)) {
      this.overrideData.deletedNodes.push(name);
    }
    delete this.overrideData.nodeTransforms[name];

    this.pushHistoryAndMarkDirty();
    this.rebuildActiveAsset(false, null);
    this.showToast(`Removed ${name}`);
  }

  private snapSelectedToGround(): void {
    const obj = this.selectedObject;
    if (!obj) return;
    obj.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(obj);
    if (!box.isEmpty()) {
      obj.position.y -= box.min.y;
      this.commitSelectedTransformOverride();
      this.syncTransformInputsFromSelection();
      this.refreshSelectionVisuals();
    }
  }

  private mirrorCloneSelectedX(): void {
    const obj = this.selectedObject;
    if (!obj || !this.activeBuilt) return;

    const addedKind: AddedNodeKind = (obj.userData?.addedNodeKind as AddedNodeKind) ?? 'box';
    const parentName = obj.parent?.name ?? this.activeBuilt.root.name;
    const spec = createAddedNodeDefaultSpec(addedKind, this.activeBuilt.root, parentName);
    spec.name = `${obj.name}_MirrorX`;
    spec.position = [-obj.position.x, obj.position.y, obj.position.z];
    const euler = new THREE.Euler().setFromQuaternion(obj.quaternion);
    const mirroredQuat = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(euler.x, -euler.y, -euler.z)
    );
    spec.quaternion = [mirroredQuat.x, mirroredQuat.y, mirroredQuat.z, mirroredQuat.w];
    spec.scale = [obj.scale.x, obj.scale.y, obj.scale.z];

    if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial) {
      spec.materialName = obj.material.name;
      spec.material = {
        color: `#${obj.material.color.getHexString()}`,
        metalness: obj.material.metalness,
        roughness: obj.material.roughness,
      };
    }

    this.overrideData.addedNodes.push(spec);
    this.pushHistoryAndMarkDirty();
    this.rebuildActiveAsset(false, spec.name);
    this.showToast(`Mirrored -> ${spec.name}`);
  }

  private fitBoxColliderToSelected(): void {
    const obj = this.selectedObject;
    if (!obj || !this.activeBuilt) return;

    obj.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(obj);
    if (box.isEmpty()) return;

    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);

    const spec = createAddedNodeDefaultSpec(
      'collider-box',
      this.activeBuilt.root,
      this.activeBuilt.root.name
    );
    spec.position = [
      Number(center.x.toFixed(4)),
      Number(center.y.toFixed(4)),
      Number(center.z.toFixed(4)),
    ];
    spec.scale = [
      Math.max(0.05, Number(size.x.toFixed(4))),
      Math.max(0.05, Number(size.y.toFixed(4))),
      Math.max(0.05, Number(size.z.toFixed(4))),
    ];

    this.overrideData.addedNodes.push(spec);
    this.pushHistoryAndMarkDirty();
    this.rebuildActiveAsset(false, spec.name);
    this.showToast(`Fitted ${spec.name}`);
  }

  // ---------------------------------------------------------------------------
  // VFX Inspector
  // ---------------------------------------------------------------------------

  private renderVFXInspector(): void {
    const targetSelect = document.getElementById('vfx-target-select') as HTMLSelectElement | null;
    if (targetSelect && this.activeBuilt) {
      targetSelect.innerHTML = '';
      const sockets: string[] = [];
      const others: string[] = [];
      this.activeBuilt.root.traverse((n) => {
        if (n === this.activeBuilt!.root) return;
        if (isSocketObject(n)) sockets.push(n.name);
        else if (!isColliderObject(n)) others.push(n.name);
      });

      const rootOpt = document.createElement('option');
      rootOpt.value = '';
      rootOpt.textContent = 'Asset Origin (0,0,0)';
      targetSelect.appendChild(rootOpt);

      for (const s of [...sockets, ...others]) {
        const opt = document.createElement('option');
        opt.value = s;
        opt.textContent = s.startsWith('SOCKET_') ? `🎯 ${s}` : s;
        targetSelect.appendChild(opt);
      }
      if (sockets.length > 0) targetSelect.value = sockets[0];
    }

    const listEl = document.getElementById('vfx-emitter-list');
    if (!listEl) return;
    listEl.innerHTML = '';

    if (this.activeVfxEmitters.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'muted-note';
      empty.textContent = 'Aktif VFX emitter yok. Yukarıdan bir preset seçip ekleyin.';
      listEl.appendChild(empty);
      return;
    }

    const syncAndCommitVfx = () => {
      this.overrideData.vfxEmitters = structuredClone(this.activeVfxEmitters);
      this.vfxSystem.syncEmitters(this.activeVfxEmitters);
      this.pushHistoryAndMarkDirty();
      this.updateStatsAndValidation();
    };

    for (const em of this.activeVfxEmitters) {
      const card = document.createElement('div');
      card.className = 'vfx-card';

      const header = document.createElement('div');
      header.className = 'vfx-card-header';
      header.innerHTML = `<span>${em.name} <span class="muted-tag">${em.targetNode || 'Origin'}</span></span>`;

      const headerBtns = document.createElement('div');
      headerBtns.style.display = 'flex';
      headerBtns.style.gap = '4px';

      const toggleChk = document.createElement('input');
      toggleChk.type = 'checkbox';
      toggleChk.checked = em.enabled;
      toggleChk.title = 'Enable / Disable Emitter';
      toggleChk.addEventListener('change', () => {
        em.enabled = toggleChk.checked;
        syncAndCommitVfx();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'tool-btn';
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', () => {
        this.activeVfxEmitters = this.activeVfxEmitters.filter((x) => x.id !== em.id);
        syncAndCommitVfx();
        this.renderVFXInspector();
      });

      headerBtns.append(toggleChk, delBtn);
      header.appendChild(headerBtns);

      const grid = document.createElement('div');
      grid.className = 'vfx-grid';
      grid.innerHTML = `
        <label>Rate/s <input type="number" class="num-input num-compact" style="width:100%" min="1" max="300" value="${em.rate}" data-f="rate" /></label>
        <label>Life(s) <input type="number" class="num-input num-compact" style="width:100%" min="0.05" max="8" step="0.05" value="${em.lifetime}" data-f="lifetime" /></label>
        <label>Speed(m/s) <input type="number" class="num-input num-compact" style="width:100%" min="0" max="20" step="0.1" value="${em.speed}" data-f="speed" /></label>
        <label>Size(m) <input type="number" class="num-input num-compact" style="width:100%" min="0.01" max="2" step="0.02" value="${em.sizeStart}" data-f="sizeStart" /></label>
        <label>Start Color <input type="color" class="color-input" style="width:100%" value="${em.colorStart}" data-f="colorStart" /></label>
        <label>End Color <input type="color" class="color-input" style="width:100%" value="${em.colorEnd}" data-f="colorEnd" /></label>
      `;

      grid.querySelectorAll<HTMLInputElement>('input').forEach((inp) => {
        inp.addEventListener('change', () => {
          const field = inp.dataset.f as keyof VFXEmitterConfig;
          if (field === 'colorStart' || field === 'colorEnd') {
            (em as any)[field] = inp.value;
          } else {
            (em as any)[field] = Number(inp.value);
          }
          syncAndCommitVfx();
        });
      });

      card.append(header, grid);
      listEl.appendChild(card);
    }
  }

  // ---------------------------------------------------------------------------
  // Viewport Helpers, Camera Views & Quad-View
  // ---------------------------------------------------------------------------

  private refreshSocketGizmos(): void {
    disposeObject3D(this.socketVizGroup);
    this.socketVizGroup.clear();
    if (!this.activeBuilt) return;

    this.activeBuilt.root.updateMatrixWorld(true);
    const gizmoMat = new THREE.MeshBasicMaterial({ color: 0x06b6d4, depthTest: false });
    const sphereGeom = new THREE.OctahedronGeometry(0.048, 0);

    this.activeBuilt.root.traverse((node) => {
      if (!isSocketObject(node)) return;
      const marker = new THREE.Group();
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      node.getWorldPosition(pos);
      node.getWorldQuaternion(quat);

      marker.position.copy(pos);
      marker.quaternion.copy(quat);

      const diamond = new THREE.Mesh(sphereGeom, gizmoMat);
      diamond.renderOrder = 999;
      diamond.userData.targetSocketName = node.name;

      const miniAxes = new THREE.AxesHelper(0.18);
      miniAxes.renderOrder = 999;
      marker.add(diamond, miniAxes);
      this.socketVizGroup.add(marker);
    });
  }

  private applyShadingMode(): void {
    if (!this.activeBuilt) return;

    disposeObject3D(this.wireframeOverlayGroup);
    this.wireframeOverlayGroup.clear();

    const uvMat = new THREE.MeshStandardMaterial({
      map: this.uvCheckerTexture,
      roughness: 0.75,
      metalness: 0.0,
    });
    const normalMat = new THREE.MeshNormalMaterial();
    const wireMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      wireframe: true,
      transparent: true,
      opacity: 0.32,
    });

    this.activeBuilt.root.updateMatrixWorld(true);

    this.activeBuilt.root.traverse((node) => {
      if (!(node instanceof THREE.Mesh) || isColliderObject(node)) return;

      if (!node.userData.__origMaterial) {
        node.userData.__origMaterial = node.material;
      }

      if (this.shadingMode === 'pbr') {
        node.material = node.userData.__origMaterial;
      } else if (this.shadingMode === 'uv-checker') {
        node.material = uvMat;
      } else if (this.shadingMode === 'normals') {
        node.material = normalMat;
      } else if (this.shadingMode === 'wireframe') {
        node.material = node.userData.__origMaterial;
        const overlay = new THREE.Mesh(node.geometry, wireMat);
        overlay.matrixAutoUpdate = false;
        overlay.matrix.copy(node.matrixWorld);
        this.wireframeOverlayGroup.add(overlay);
      }
    });
  }

  private applyVisibilityToggles(): void {
    const showColliders =
      (document.getElementById('toggle-colliders') as HTMLInputElement | null)?.checked ?? true;
    const showSockets =
      (document.getElementById('toggle-sockets') as HTMLInputElement | null)?.checked ?? true;

    this.socketVizGroup.visible = showSockets;
    this.activeBuilt?.root.traverse((node) => {
      if (isColliderObject(node)) {
        node.visible = showColliders;
      }
    });
  }

  private setCameraViewAxis(axis: 'front' | 'right' | 'top'): void {
    const target = this.controls.target.clone();
    const dist = Math.max(1.5, this.activeCamera.position.distanceTo(target));

    if (axis === 'front') {
      this.activeCamera.position.set(target.x, target.y, target.z + dist);
    } else if (axis === 'right') {
      this.activeCamera.position.set(target.x + dist, target.y, target.z);
    } else if (axis === 'top') {
      this.activeCamera.position.set(target.x, target.y + dist, target.z + 0.001);
    }

    this.activeCamera.lookAt(target);
    this.controls.update();
  }

  private toggleOrthoCamera(): void {
    this.isOrtho = !this.isOrtho;
    const target = this.controls.target.clone();

    if (this.isOrtho) {
      this.orthoCamera.position.copy(this.perspCamera.position);
      this.orthoCamera.quaternion.copy(this.perspCamera.quaternion);
      const dist = this.perspCamera.position.distanceTo(target);
      const halfH = dist * Math.tan(THREE.MathUtils.degToRad(this.perspCamera.fov * 0.5));
      const aspect = Math.max(0.1, this.container.clientWidth / Math.max(1, this.container.clientHeight));
      this.orthoCamera.top = halfH;
      this.orthoCamera.bottom = -halfH;
      this.orthoCamera.left = -halfH * aspect;
      this.orthoCamera.right = halfH * aspect;
      this.orthoCamera.zoom = 1;
      this.orthoCamera.updateProjectionMatrix();
      this.activeCamera = this.orthoCamera;
    } else {
      this.perspCamera.position.copy(this.orthoCamera.position);
      this.perspCamera.quaternion.copy(this.orthoCamera.quaternion);
      this.activeCamera = this.perspCamera;
    }

    this.controls.object = this.activeCamera;
    this.transformControls.camera = this.activeCamera;
    this.controls.update();

    const btn = document.getElementById('view-ortho');
    if (btn) {
      btn.textContent = this.isOrtho ? 'Ortho' : 'Persp';
      btn.classList.toggle('active', this.isOrtho);
    }
  }

  private toggleQuadView(): void {
    this.isQuadView = !this.isQuadView;
    document.getElementById('quad-overlay')?.classList.toggle('hidden', !this.isQuadView);
    document.getElementById('view-quad')?.classList.toggle('active', this.isQuadView);
  }

  public frameActiveAsset(): void {
    if (!this.activeBuilt) return;
    const focusObj =
      this.selectedObject && this.selectedObject instanceof THREE.Mesh
        ? this.selectedObject
        : this.activeBuilt.root;

    const bbox =
      focusObj === this.activeBuilt.root
        ? computeVisualBoundingBox(this.activeBuilt.root)
        : new THREE.Box3().setFromObject(focusObj);

    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    bbox.getCenter(center);
    bbox.getSize(size);

    const maxDim = Math.max(size.x, size.y, size.z, 0.5);
    const dist = maxDim * 1.95;

    this.controls.target.copy(center);
    this.activeCamera.position.set(center.x + dist * 0.8, center.y + dist * 0.6, center.z + dist);
    this.controls.update();
  }

  private setToolMode(mode: GizmoToolMode): void {
    this.toolMode = mode;
    (['select', 'translate', 'rotate', 'scale'] as const).forEach((m) => {
      document.getElementById(`tool-${m}`)?.classList.toggle('active', m === mode);
    });

    if (mode === 'select') {
      this.transformControls.detach();
    } else {
      this.transformControls.setMode(mode);
      if (this.selectedObject) {
        this.transformControls.attach(this.selectedObject);
      }
    }
  }

  private toggleSnapping(): void {
    this.snapEnabled = !this.snapEnabled;
    if (this.snapEnabled) {
      this.transformControls.setTranslationSnap(0.1);
      this.transformControls.setRotationSnap(THREE.MathUtils.degToRad(15));
      this.transformControls.setScaleSnap(0.1);
    } else {
      this.transformControls.setTranslationSnap(null);
      this.transformControls.setRotationSnap(null);
      this.transformControls.setScaleSnap(null);
    }
    document.getElementById('tool-snap')?.classList.toggle('active', this.snapEnabled);
  }

  // ---------------------------------------------------------------------------
  // Stats, Validation, Snapshots, AI Brief & Engine Export
  // ---------------------------------------------------------------------------

  private updateStatsAndValidation(): void {
    if (!this.activeDef || !this.activeBuilt) return;

    const authoredReport = validateGameAsset(
      this.activeBuilt.root,
      this.activeDef,
      this.timeline.getActiveThreeClips(),
      this.activeVfxEmitters.filter((e) => e.enabled).length
    );

    const target = this.getSelectedExportTarget();
    const freshBuilt = this.activeDef.build(this.activeParams);
    const { exportRoot, animations, vfxEmitters } = prepareAssetForExport(
      this.activeDef,
      freshBuilt,
      { target, overrideData: this.overrideData }
    );
    const exportReport = validateGameAsset(
      exportRoot,
      this.activeDef,
      animations,
      vfxEmitters.filter((e) => e.enabled).length
    );
    disposeObject3D(exportRoot);
    freshBuilt.dispose?.();

    const s = exportReport.stats;
    const d = s.dimensionsMeters;

    this.setText('stat-dim-m', `${d.x.toFixed(2)}m × ${d.y.toFixed(2)}m × ${d.z.toFixed(2)}m`);
    this.setText(
      'stat-dim-cm',
      `${Math.round(d.x * 100)} × ${Math.round(d.y * 100)} × ${Math.round(d.z * 100)} UU`
    );

    this.setText('stat-tris', s.triangles.toLocaleString());
    this.setText('stat-verts', s.vertices.toLocaleString());
    this.setText('stat-meshes', `${authoredReport.stats.visualMeshCount} → ${s.visualMeshCount}`);
    this.setText('stat-mats', String(s.materialCount));
    this.setText('stat-cols', String(s.colliderMeshCount));
    this.setText('stat-sockets', String(s.socketCount));
    this.setText('stat-vfx', String(s.vfxEmitterCount));

    const badge = document.getElementById('validation-badge');
    const list = document.getElementById('validation-list');
    if (!badge || !list) return;

    list.innerHTML = '';
    const hasError = exportReport.issues.some((i) => i.severity === 'error');
    const hasWarn = exportReport.issues.some((i) => i.severity === 'warning');

    if (hasError) {
      badge.className = 'badge badge-err';
      badge.textContent = 'ERRORS';
    } else if (hasWarn) {
      badge.className = 'badge badge-warn';
      badge.textContent = 'WARNINGS';
    } else {
      badge.className = 'badge badge-ok';
      badge.textContent = 'ENGINE READY';
    }

    if (exportReport.issues.length === 0) {
      const okItem = document.createElement('div');
      okItem.className = 'validation-item';
      okItem.textContent = `Unity & Unreal Engine 5 hazır (${s.visualMeshCount} mesh, ${s.materialCount} PBR slot, ${s.animationCount} anim, ${s.vfxEmitterCount} VFX).`;
      list.appendChild(okItem);
    } else {
      for (const issue of exportReport.issues) {
        const div = document.createElement('div');
        div.className = `validation-item ${issue.severity}`;
        div.textContent = issue.message;
        list.appendChild(div);
      }
    }
  }

  private async captureViewportSnapshot(): Promise<void> {
    if (!this.activeDef) return;
    this.renderFrame(0);
    const dataUrl = this.renderer.domElement.toDataURL('image/png');
    const snapId = `${this.activeDef.id}${this.isQuadView ? '-quad' : ''}`;

    if (import.meta.env.DEV) {
      try {
        const resp = await fetch(`/api/snapshots/${encodeURIComponent(snapId)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dataUrl }),
        });
        if (resp.ok) {
          this.showToast(`Saved exports/snapshots/${snapId}.png`);
          return;
        }
      } catch {
        // Fallback browser download
      }
    }

    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${snapId}.png`;
    a.click();
    this.showToast(`Downloaded ${snapId}.png`);
  }

  private async copyAIBriefToClipboard(): Promise<void> {
    if (!this.activeDef) return;
    await this.saveOverrideToServer();

    const brief = [
      `Asset: ${this.activeDef.id} (src/assets/${this.activeDef.id}.ts)`,
      `Override File: src/assets/overrides/${this.activeDef.id}.override.json`,
      `Params: ${JSON.stringify(this.activeParams)}`,
      `Modified Node Transforms: ${Object.keys(this.overrideData.nodeTransforms).join(', ') || 'none'}`,
      `Added Kitbash Nodes: ${this.overrideData.addedNodes.map((n) => `${n.name}(${n.kind})`).join(', ') || 'none'}`,
      `Deleted Nodes: ${this.overrideData.deletedNodes.join(', ') || 'none'}`,
      `Material Overrides: ${Object.keys(this.overrideData.materialOverrides).join(', ') || 'none'}`,
      `Custom Timeline Clips: ${this.overrideData.customAnimations.map((c) => c.name).join(', ') || 'none'}`,
      `VFX Emitters: ${this.overrideData.vfxEmitters.map((v) => `${v.name}@${v.targetNode}`).join(', ') || 'none'}`,
    ].join('\n');

    await navigator.clipboard.writeText(brief);
    this.showToast('Saved override & copied AI Sync Brief to clipboard!');
  }

  private getSelectedExportTarget(): EngineTarget {
    const el = document.getElementById('export-target') as HTMLSelectElement | null;
    return (el?.value as EngineTarget) || 'unreal';
  }

  private getSelectedExportFormat(): ExportFormat {
    const el = document.getElementById('export-format') as HTMLSelectElement | null;
    return (el?.value as ExportFormat) || 'glb';
  }

  private updateExportButtonLabel(): void {
    const btn = document.getElementById('btn-export');
    if (!btn) return;
    const target = this.getSelectedExportTarget();
    const format = this.getSelectedExportFormat();
    const labelMap: Record<EngineTarget, string> = {
      unreal: 'Unreal Engine 5',
      unity: 'Unity',
      raw: 'Raw',
    };
    btn.textContent = `Export for ${labelMap[target]} (.${format})`;
  }

  private async handleBrowserExport(): Promise<void> {
    if (!this.activeDef) return;

    const statusEl = document.getElementById('export-status');
    const btn = document.getElementById('btn-export') as HTMLButtonElement | null;
    if (btn) btn.disabled = true;
    if (statusEl) statusEl.textContent = 'Packing asset & overrides...';

    try {
      const target = this.getSelectedExportTarget();
      const format = this.getSelectedExportFormat();
      const forwardEl = document.getElementById('export-forward') as HTMLSelectElement | null;
      const applyNaming =
        (document.getElementById('export-naming') as HTMLInputElement | null)?.checked ?? true;
      const includeColliders =
        (document.getElementById('export-colliders') as HTMLInputElement | null)?.checked ?? true;
      const ensureLightmapUV1 =
        (document.getElementById('export-uv1') as HTMLInputElement | null)?.checked ?? true;
      const includeVFXBlueprint =
        (document.getElementById('export-vfx-json') as HTMLInputElement | null)?.checked ?? true;

      const result = await exportGameAsset(this.activeDef, this.activeParams, {
        target,
        format,
        forwardAxis:
          (forwardEl?.value as 'gltf-z-forward' | 'unreal-x-forward') ?? 'gltf-z-forward',
        applyNamingConvention: applyNaming,
        includeColliders,
        ensureLightmapUV1,
        includeVFXBlueprint,
        overrideData: this.overrideData,
      });

      this.triggerDownload(result.primaryFile);
      for (let i = 0; i < result.auxiliaryFiles.length; i++) {
        await new Promise((r) => setTimeout(r, 140));
        this.triggerDownload(result.auxiliaryFiles[i]);
      }

      if (statusEl) {
        statusEl.textContent = `Exported ${result.primaryFile.filename}${result.auxiliaryFiles.length > 0 ? ` (+${result.auxiliaryFiles.length} aux)` : ''}`;
      }
    } catch (err) {
      if (statusEl) {
        statusEl.textContent = `Export error: ${err instanceof Error ? err.message : String(err)}`;
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  private triggerDownload(file: ExportArtifactFile): void {
    const part: BlobPart =
      typeof file.data === 'string' ? file.data : new Uint8Array(file.data);
    const blob = new Blob([part], { type: file.mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }

  // ---------------------------------------------------------------------------
  // Input Events, Picking & Hotkeys
  // ---------------------------------------------------------------------------

  private bindViewportPicking(): void {
    const dom = this.renderer.domElement;

    dom.addEventListener('pointerdown', (e) => {
      this.pointerDownPos.set(e.clientX, e.clientY);
    });

    dom.addEventListener('pointerup', (e) => {
      if (e.button !== 0) return;

      // 1. Check bottom-right ViewHelper axis click first
      if (!this.isQuadView && this.viewHelper.handleClick(e)) {
        return;
      }

      // 2. Ignore if user dragged OrbitControls or TransformControls gizmo
      if (this.transformControls.dragging || this.transformControls.axis !== null) {
        return;
      }
      const moved = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
      if (moved > 5 || !this.activeBuilt) return;

      const rect = dom.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      );

      this.raycaster.setFromCamera(ndc, this.activeCamera);

      // Check clickable SOCKET_* diamond gizmos first so sockets are easy to grab!
      if (this.socketVizGroup.visible) {
        const sockHits = this.raycaster.intersectObjects(this.socketVizGroup.children, true);
        const diamondHit = sockHits.find((h) => Boolean(h.object.userData?.targetSocketName));
        if (diamondHit) {
          this.selectObjectByName(diamondHit.object.userData.targetSocketName);
          return;
        }
      }

      const hits = this.raycaster.intersectObjects(this.activeBuilt.root.children, true);
      const validHit = hits.find((h) => h.object.visible);
      if (validHit) {
        this.selectObject(validHit.object);
      } else {
        this.selectObject(null);
      }
    });
  }

  private bindKeyboardShortcuts(): void {
    window.addEventListener('keydown', (e) => {
      const mod = e.metaKey || e.ctrlKey;

      // Save Override: Ctrl+S / Cmd+S anywhere
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void this.saveOverrideToServer();
        return;
      }

      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
        return;
      }

      // Undo / Redo
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        const snap = e.shiftKey ? this.history.redo() : this.history.undo();
        if (snap) this.restoreFromHistorySnapshot(snap);
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        const snap = this.history.redo();
        if (snap) this.restoreFromHistorySnapshot(snap);
        return;
      }

      // Quad View: Ctrl+Alt+Q
      if (mod && e.altKey && e.key.toLowerCase() === 'q') {
        e.preventDefault();
        this.toggleQuadView();
        return;
      }

      if (mod) return;

      switch (e.key.toLowerCase()) {
        case 'q':
          this.setToolMode('select');
          break;
        case 'g':
        case 'w':
          this.setToolMode('translate');
          break;
        case 'r':
        case 'e':
          this.setToolMode('rotate');
          break;
        case 's':
        case 't':
          this.setToolMode('scale');
          break;
        case 'f':
        case '.':
          this.frameActiveAsset();
          break;
        case 'i':
          this.timeline.setPlaying(false);
          if (this.timeline.insertKeyframeForSelected()) {
            this.showToast(`Inserted Keyframe @ ${this.timeline.currentTime.toFixed(2)}s`);
          } else {
            this.showToast('Select a sub-part first to insert keyframe [I]');
          }
          break;
        case ' ':
          e.preventDefault();
          this.timeline.togglePlay();
          break;
        case '1':
          this.setCameraViewAxis('front');
          break;
        case '3':
          this.setCameraViewAxis('right');
          break;
        case '7':
          this.setCameraViewAxis('top');
          break;
        case '5':
          this.toggleOrthoCamera();
          break;
        case 'delete':
        case 'backspace':
          if (this.selectedObject) {
            e.preventDefault();
            this.deleteSelectedNode();
          }
          break;
      }
    });
  }

  private bindUI(): void {
    // Inspector Tabs
    document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.dataset.tab;
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.tab-pane').forEach((p) =>
          p.classList.toggle('active', p.id === targetId)
        );
      });
    });

    // Top Toolbar Gizmo Buttons
    document.getElementById('tool-select')?.addEventListener('click', () => this.setToolMode('select'));
    document
      .getElementById('tool-translate')
      ?.addEventListener('click', () => this.setToolMode('translate'));
    document.getElementById('tool-rotate')?.addEventListener('click', () => this.setToolMode('rotate'));
    document.getElementById('tool-scale')?.addEventListener('click', () => this.setToolMode('scale'));

    document.getElementById('tool-space')?.addEventListener('click', (e) => {
      const next = this.transformControls.space === 'local' ? 'world' : 'local';
      this.transformControls.setSpace(next);
      (e.currentTarget as HTMLButtonElement).textContent = next === 'local' ? 'Local' : 'World';
    });

    document.getElementById('tool-snap')?.addEventListener('click', () => this.toggleSnapping());

    document.getElementById('add-node-select')?.addEventListener('change', (e) => {
      const sel = e.target as HTMLSelectElement;
      if (sel.value) {
        this.addSceneNode(sel.value as AddedNodeKind);
        sel.value = '';
      }
    });

    // Camera Views
    document
      .getElementById('view-front')
      ?.addEventListener('click', () => this.setCameraViewAxis('front'));
    document
      .getElementById('view-right')
      ?.addEventListener('click', () => this.setCameraViewAxis('right'));
    document.getElementById('view-top')?.addEventListener('click', () => this.setCameraViewAxis('top'));
    document.getElementById('view-ortho')?.addEventListener('click', () => this.toggleOrthoCamera());
    document.getElementById('view-quad')?.addEventListener('click', () => this.toggleQuadView());
    document
      .getElementById('btn-frame-camera')
      ?.addEventListener('click', () => this.frameActiveAsset());

    // Undo / Redo / Snapshot / AI Brief / Save
    document.getElementById('btn-undo')?.addEventListener('click', () => {
      const snap = this.history.undo();
      if (snap) this.restoreFromHistorySnapshot(snap);
    });
    document.getElementById('btn-redo')?.addEventListener('click', () => {
      const snap = this.history.redo();
      if (snap) this.restoreFromHistorySnapshot(snap);
    });
    document.getElementById('btn-snapshot')?.addEventListener('click', () => {
      void this.captureViewportSnapshot();
    });
    document.getElementById('btn-copy-ai')?.addEventListener('click', () => {
      void this.copyAIBriefToClipboard();
    });
    document.getElementById('btn-save-override')?.addEventListener('click', () => {
      void this.saveOverrideToServer();
    });

    // Left Sidebar Viewport Toggles
    document.getElementById('shading-mode')?.addEventListener('change', (e) => {
      this.shadingMode = (e.target as HTMLSelectElement).value as ShadingMode;
      this.applyShadingMode();
    });
    document.getElementById('lighting-preset')?.addEventListener('change', (e) => {
      this.applyLightingPreset((e.target as HTMLSelectElement).value as LightingPreset);
    });
    document.getElementById('toggle-grid')?.addEventListener('change', (e) => {
      this.gridGroup.visible = (e.target as HTMLInputElement).checked;
    });
    document.getElementById('toggle-mannequin')?.addEventListener('change', (e) => {
      this.mannequinGroup.visible = (e.target as HTMLInputElement).checked;
    });
    document.getElementById('toggle-axes')?.addEventListener('change', (e) => {
      this.axesGroup.visible = (e.target as HTMLInputElement).checked;
    });
    document.getElementById('toggle-colliders')?.addEventListener('change', () => {
      this.applyVisibilityToggles();
    });
    document.getElementById('toggle-sockets')?.addEventListener('change', () => {
      this.applyVisibilityToggles();
    });
    document.getElementById('toggle-bbox')?.addEventListener('change', (e) => {
      if (this.boxHelper) this.boxHelper.visible = (e.target as HTMLInputElement).checked;
    });

    // N-Panel Transform Number Inputs
    const bindTfInputs = () => {
      const ids = [
        'tf-pos-x',
        'tf-pos-y',
        'tf-pos-z',
        'tf-rot-x',
        'tf-rot-y',
        'tf-rot-z',
        'tf-scl-x',
        'tf-scl-y',
        'tf-scl-z',
      ];
      ids.forEach((id) => {
        document.getElementById(id)?.addEventListener('change', () => {
          if (!this.selectedObject) return;
          this.selectedObject.position.set(
            this.readNum('tf-pos-x', 0),
            this.readNum('tf-pos-y', 0),
            this.readNum('tf-pos-z', 0)
          );
          this.selectedObject.rotation.set(
            THREE.MathUtils.degToRad(this.readNum('tf-rot-x', 0)),
            THREE.MathUtils.degToRad(this.readNum('tf-rot-y', 0)),
            THREE.MathUtils.degToRad(this.readNum('tf-rot-z', 0))
          );
          this.selectedObject.scale.set(
            Math.max(0.01, this.readNum('tf-scl-x', 1)),
            Math.max(0.01, this.readNum('tf-scl-y', 1)),
            Math.max(0.01, this.readNum('tf-scl-z', 1))
          );
          this.commitSelectedTransformOverride();
          this.refreshSelectionVisuals();
          this.refreshSocketGizmos();
        });
      });
    };
    bindTfInputs();

    // Modeling Action Buttons
    document
      .getElementById('act-ground')
      ?.addEventListener('click', () => this.snapSelectedToGround());
    document
      .getElementById('act-mirror-x')
      ?.addEventListener('click', () => this.mirrorCloneSelectedX());
    document
      .getElementById('act-fit-collider')
      ?.addEventListener('click', () => this.fitBoxColliderToSelected());
    document.getElementById('act-reset-tf')?.addEventListener('click', () => {
      if (!this.selectedObject) return;
      delete this.overrideData.nodeTransforms[this.selectedObject.name];
      this.pushHistoryAndMarkDirty();
      this.rebuildActiveAsset(false, this.selectedObject.name);
    });
    document
      .getElementById('act-delete-node')
      ?.addEventListener('click', () => this.deleteSelectedNode());

    // PBR Material Inspector Inputs
    const onMatEdited = (commitHistory: boolean) => {
      if (!(this.selectedObject instanceof THREE.Mesh)) return;
      const mat = Array.isArray(this.selectedObject.material)
        ? this.selectedObject.material[0]
        : this.selectedObject.material;
      if (!(mat instanceof THREE.MeshStandardMaterial) || !mat.name) return;

      const color = (document.getElementById('mat-color') as HTMLInputElement).value;
      const metalness = Number((document.getElementById('mat-metalness') as HTMLInputElement).value);
      const roughness = Number((document.getElementById('mat-roughness') as HTMLInputElement).value);
      const emissive = (document.getElementById('mat-emissive') as HTMLInputElement).value;
      const emissiveIntensity = Number(
        (document.getElementById('mat-emissive-int') as HTMLInputElement).value
      );
      const flatShading = (document.getElementById('mat-flat') as HTMLInputElement).checked;
      const doubleSided = (document.getElementById('mat-double') as HTMLInputElement).checked;

      mat.color.set(color);
      mat.metalness = metalness;
      mat.roughness = roughness;
      mat.emissive.set(emissive);
      mat.emissiveIntensity = emissiveIntensity;
      if (mat.flatShading !== flatShading) {
        mat.flatShading = flatShading;
        mat.needsUpdate = true;
      }
      mat.side = doubleSided ? THREE.DoubleSide : THREE.FrontSide;

      this.setText('mat-metal-val', metalness.toFixed(2));
      this.setText('mat-rough-val', roughness.toFixed(2));
      this.setText('mat-emissive-val', emissiveIntensity.toFixed(1));

      this.overrideData.materialOverrides[mat.name] = {
        color,
        metalness,
        roughness,
        emissive,
        emissiveIntensity,
        flatShading,
        doubleSided,
      };

      const addedId = this.selectedObject.userData?.addedNodeId;
      if (addedId) {
        const spec = this.overrideData.addedNodes.find((a) => a.id === addedId);
        if (spec) spec.material = { ...this.overrideData.materialOverrides[mat.name] };
      }

      if (commitHistory) {
        this.pushHistoryAndMarkDirty();
      }
    };

    ['mat-color', 'mat-metalness', 'mat-roughness', 'mat-emissive', 'mat-emissive-int'].forEach(
      (id) => {
        document.getElementById(id)?.addEventListener('input', () => onMatEdited(false));
        document.getElementById(id)?.addEventListener('change', () => onMatEdited(true));
      }
    );
    ['mat-flat', 'mat-double'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', () => onMatEdited(true));
    });

    // Params & Reset Overrides
    document.getElementById('btn-reset-params')?.addEventListener('click', () => {
      if (!this.activeDef) return;
      this.activeParams = structuredClone(this.activeDef.defaultParams);
      this.pushHistoryAndMarkDirty();
      this.rebuildParamGUI(this.activeDef);
      this.rebuildActiveAsset(false);
    });
    document.getElementById('btn-clear-overrides')?.addEventListener('click', () => {
      void this.revertAllManualOverrides();
    });

    // VFX Add Button
    document.getElementById('btn-add-vfx')?.addEventListener('click', () => {
      const preset = (document.getElementById('vfx-preset-select') as HTMLSelectElement)
        .value as VFXPresetType;
      const targetNode = (document.getElementById('vfx-target-select') as HTMLSelectElement).value;
      const newEmitter = createDefaultVFXEmitter(
        preset,
        targetNode,
        this.activeVfxEmitters.length + 1
      );
      this.activeVfxEmitters.push(newEmitter);
      this.overrideData.vfxEmitters = structuredClone(this.activeVfxEmitters);
      this.vfxSystem.syncEmitters(this.activeVfxEmitters);
      this.pushHistoryAndMarkDirty();
      this.renderVFXInspector();
      this.updateStatsAndValidation();
    });

    // Export Controls
    document.getElementById('export-target')?.addEventListener('change', () => {
      this.updateExportButtonLabel();
      this.updateStatsAndValidation();
    });
    document.getElementById('export-format')?.addEventListener('change', () => {
      this.updateExportButtonLabel();
    });
    document.getElementById('btn-export')?.addEventListener('click', () => {
      void this.handleBrowserExport();
    });

    this.updateExportButtonLabel();
  }

  private showToast(msg: string): void {
    const el = document.getElementById('toast-pill');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => el.classList.add('hidden'), 3200);
  }

  private setText(id: string, value: string): void {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  }

  private setInputValue(id: string, value: string): void {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el && document.activeElement !== el) el.value = value;
  }

  private readNum(id: string, fallback: number): number {
    const el = document.getElementById(id) as HTMLInputElement | null;
    const n = Number(el?.value);
    return Number.isFinite(n) ? n : fallback;
  }

  private readonly onResize = (): void => {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (w === 0 || h === 0) return;

    const aspect = w / h;
    this.perspCamera.aspect = aspect;
    this.perspCamera.updateProjectionMatrix();

    const halfH = (this.orthoCamera.top - this.orthoCamera.bottom) * 0.5 || 2.5;
    this.orthoCamera.left = -halfH * aspect;
    this.orthoCamera.right = halfH * aspect;
    this.orthoCamera.updateProjectionMatrix();

    this.renderer.setSize(w, h);
  };

  private renderQuadViews(w: number, h: number): void {
    const hw = Math.floor(w * 0.5);
    const hh = Math.floor(h * 0.5);
    const aspect = Math.max(0.1, hw / Math.max(1, hh));
    const target = this.controls.target;
    const dist = Math.max(1.2, this.activeCamera.position.distanceTo(target));
    const span = dist * 0.55;

    const configureOrtho = (
      cam: THREE.OrthographicCamera,
      pos: [number, number, number],
      up: [number, number, number]
    ) => {
      cam.left = -span * aspect;
      cam.right = span * aspect;
      cam.top = span;
      cam.bottom = -span;
      cam.up.set(...up);
      cam.position.set(...pos);
      cam.lookAt(target);
      cam.updateProjectionMatrix();
    };

    configureOrtho(this.quadOrthoTop, [target.x, target.y + dist, target.z], [0, 0, -1]);
    configureOrtho(this.quadOrthoFront, [target.x, target.y, target.z + dist], [0, 1, 0]);
    configureOrtho(this.quadOrthoRight, [target.x + dist, target.y, target.z], [0, 1, 0]);

    this.renderer.setScissorTest(true);

    // Top-Left: TOP (+Y)
    this.renderer.setViewport(0, hh, hw, h - hh);
    this.renderer.setScissor(0, hh, hw, h - hh);
    this.renderer.render(this.scene, this.quadOrthoTop);

    // Top-Right: PERSPECTIVE
    const savedAspect = this.perspCamera.aspect;
    this.perspCamera.aspect = aspect;
    this.perspCamera.updateProjectionMatrix();
    this.renderer.setViewport(hw, hh, w - hw, h - hh);
    this.renderer.setScissor(hw, hh, w - hw, h - hh);
    this.renderer.render(this.scene, this.perspCamera);
    this.perspCamera.aspect = savedAspect;
    this.perspCamera.updateProjectionMatrix();

    // Bottom-Left: FRONT (+Z)
    this.renderer.setViewport(0, 0, hw, hh);
    this.renderer.setScissor(0, 0, hw, hh);
    this.renderer.render(this.scene, this.quadOrthoFront);

    // Bottom-Right: RIGHT (+X)
    this.renderer.setViewport(hw, 0, w - hw, hh);
    this.renderer.setScissor(hw, 0, w - hw, hh);
    this.renderer.render(this.scene, this.quadOrthoRight);

    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, w, h);
  }

  private renderFrame(dt: number): void {
    this.timeline.update(dt);
    this.vfxSystem.update(dt);

    if (this.viewHelper.animating) {
      this.viewHelper.update(dt);
    }
    this.controls.update();
    this.viewHelper.center.copy(this.controls.target);

    this.renderer.clear();

    const w = this.container.clientWidth;
    const h = this.container.clientHeight;

    if (this.isQuadView) {
      this.renderQuadViews(w, h);
    } else {
      this.renderer.setViewport(0, 0, w, h);
      this.renderer.render(this.scene, this.activeCamera);
      if (!this.isOrtho) {
        this.viewHelper.render(this.renderer);
      }
    }
  }

  private readonly animate = (): void => {
    const dt = this.clock.getDelta();
    this.renderFrame(dt);
  };
}
