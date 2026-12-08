import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { installNodeGLTFPolyfills } from './node-gltf-polyfills';

installNodeGLTFPolyfills();

import { assetRegistry } from '../src/assets';
import { exportGameAsset, prepareAssetForExport } from '../src/core/exporter';
import { disposeObject3D } from '../src/core/geometry-utils';
import type {
  EngineTarget,
  ExportArtifactFile,
  ExportFormat,
  SceneOverrideData,
} from '../src/core/types';
import { validateGameAsset } from '../src/core/validator';

interface CliArgs {
  target: 'unity' | 'unreal' | 'both' | 'raw';
  format: ExportFormat;
  assetId?: string;
  outDir: string;
  forwardAxis: 'gltf-z-forward' | 'unreal-x-forward';
  includeColliders: boolean;
  ignoreOverrides: boolean;
  validateOnly: boolean;
}

function parseCliArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    target: 'both',
    format: 'glb',
    outDir: path.resolve(process.cwd(), 'exports'),
    forwardAxis: 'gltf-z-forward',
    includeColliders: true,
    ignoreOverrides: false,
    validateOnly: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--target' && argv[i + 1]) {
      const val = argv[++i] as CliArgs['target'];
      if (['unity', 'unreal', 'both', 'raw'].includes(val)) args.target = val;
    } else if (token === '--format' && argv[i + 1]) {
      const val = argv[++i] as ExportFormat;
      if (['glb', 'gltf', 'obj'].includes(val)) args.format = val;
    } else if (token === '--asset' && argv[i + 1]) {
      args.assetId = argv[++i];
    } else if (token === '--out' && argv[i + 1]) {
      args.outDir = path.resolve(process.cwd(), argv[++i]);
    } else if (token === '--forward' && argv[i + 1]) {
      const val = argv[++i];
      if (val === 'unreal-x-forward' || val === 'gltf-z-forward') {
        args.forwardAxis = val;
      }
    } else if (token === '--no-colliders') {
      args.includeColliders = false;
    } else if (token === '--no-overrides') {
      args.ignoreOverrides = true;
    } else if (token === '--validate-only') {
      args.validateOnly = true;
    }
  }

  return args;
}

async function loadSavedOverride(assetId: string): Promise<SceneOverrideData | null> {
  const overridePath = path.resolve(
    process.cwd(),
    'src/assets/overrides',
    `${assetId}.override.json`
  );
  try {
    const raw = await readFile(overridePath, 'utf8');
    return JSON.parse(raw) as SceneOverrideData;
  } catch {
    return null;
  }
}

async function saveArtifactFile(dir: string, file: ExportArtifactFile): Promise<string> {
  await mkdir(dir, { recursive: true });
  const fullPath = path.join(dir, file.filename);
  if (typeof file.data === 'string') {
    await writeFile(fullPath, file.data, 'utf8');
  } else {
    await writeFile(fullPath, file.data);
  }
  return fullPath;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function run(): Promise<void> {
  const cli = parseCliArgs(process.argv.slice(2));
  const allAssets = assetRegistry.list();
  const selectedAssets = cli.assetId
    ? allAssets.filter((a) => a.id === cli.assetId)
    : allAssets;

  if (selectedAssets.length === 0) {
    console.error(
      `Asset bulunamadı: "${cli.assetId}". Kayıtlı assetler: ${allAssets.map((a) => a.id).join(', ')}`
    );
    process.exit(1);
  }

  if (cli.validateOnly) {
    console.log('\n=== Three.js Game Asset Forge — Engine Compatibility Validation ===\n');
    let hasErrors = false;

    for (const def of selectedAssets) {
      const overrideData = cli.ignoreOverrides ? null : await loadSavedOverride(def.id);
      const effectiveParams = { ...def.defaultParams, ...(overrideData?.params ?? {}) };
      const built = def.build(effectiveParams);
      const { exportRoot, animations, vfxEmitters } = prepareAssetForExport(def, built, {
        target: 'unreal',
        overrideData,
      });
      const report = validateGameAsset(
        exportRoot,
        def,
        animations,
        vfxEmitters.filter((e) => e.enabled).length
      );

      const status = report.valid ? 'PASS' : 'FAIL';
      const d = report.stats.dimensionsMeters;
      const ovTag = overrideData ? ' [+override]' : '';
      console.log(
        `[${status}] ${def.id}${ovTag} (${def.name}) | ${report.stats.triangles} tris | ` +
          `${report.stats.visualMeshCount} mesh | ${report.stats.materialCount} PBR mats | ` +
          `${d.x}x${d.y}x${d.z}m`
      );

      for (const issue of report.issues) {
        console.log(`   - [${issue.severity.toUpperCase()}] ${issue.message}`);
      }

      if (!report.valid) hasErrors = true;
      disposeObject3D(exportRoot);
      built.dispose?.();
    }

    console.log('');
    process.exit(hasErrors ? 1 : 0);
  }

  const targets: EngineTarget[] =
    cli.target === 'both' ? ['unreal', 'unity'] : [cli.target];

  console.log('\n=== Three.js Game Asset Forge — Headless Exporter ===');
  console.log(`Targets : ${targets.join(', ')}`);
  console.log(`Format  : ${cli.format.toUpperCase()}`);
  console.log(`Output  : ${cli.outDir}\n`);

  for (const target of targets) {
    const targetSubDir =
      targets.length > 1 || cli.outDir.endsWith('exports')
        ? path.join(cli.outDir, target)
        : cli.outDir;

    for (const def of selectedAssets) {
      const overrideData = cli.ignoreOverrides ? null : await loadSavedOverride(def.id);
      const effectiveParams = { ...def.defaultParams, ...(overrideData?.params ?? {}) };
      const assetDestDir =
        cli.format === 'gltf' ? path.join(targetSubDir, def.id) : targetSubDir;

      const result = await exportGameAsset(def, effectiveParams, {
        target,
        format: cli.format,
        forwardAxis: cli.forwardAxis,
        includeColliders: cli.includeColliders,
        overrideData,
      });

      const savedPrimary = await saveArtifactFile(assetDestDir, result.primaryFile);
      for (const aux of result.auxiliaryFiles) {
        await saveArtifactFile(assetDestDir, aux);
      }

      const byteLen =
        typeof result.primaryFile.data === 'string'
          ? Buffer.byteLength(result.primaryFile.data)
          : result.primaryFile.data.byteLength;

      const s = result.report.stats;
      const relPath = path.relative(process.cwd(), savedPrimary);
      console.log(
        `[${target.toUpperCase()}] ${relPath} (${formatBytes(byteLen)})` +
          ` | ${s.triangles} tris, ${s.visualMeshCount} mesh, ${s.materialCount} mats` +
          (s.animationCount > 0 ? `, ${s.animationCount} anims` : '') +
          (s.vfxEmitterCount > 0 ? `, ${s.vfxEmitterCount} vfx` : '') +
          (overrideData ? ' [override applied]' : '') +
          (result.auxiliaryFiles.length > 0 ? ` (+${result.auxiliaryFiles.length} aux)` : '')
      );
    }
  }

  console.log('\nExport tamamlandı.\n');
}

run().catch((err) => {
  console.error('Export hatası:', err);
  process.exit(1);
});
