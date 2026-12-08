# Antigravity + Human 3D Game Asset Development Guide (`AGENTS.md`)

This project is an AI-assisted + Human-editable Three.js 3D Game Asset Studio targeting **Unity** and **Unreal Engine 5**.

## Core Authoring Rules for Antigravity (AI Agent)

1. **Metric Scale & Coordinate Space**:
   - `1.0` Three.js unit = **`1.0` meter** (`100` Unreal Units / cm). Always check real-world proportions against a `1.80m` human character.
   - `+Y` is Up, **`+Z` is Front / Forward** (glTF 2.0 & Unity standard; UE5 Interchange converts automatically).
2. **Always Name Every Sub-Mesh & Group Descriptively**:
   - The user inspects and edits models interactively using the Blender-style **Outliner**, **3D Transform Gizmos (`G`/`R`/`S`)**, **Material Inspector**, and **Keyframe Timeline (`I`)**.
   - Give every `THREE.Mesh` and `THREE.Group` a clear, deterministic `.name` (e.g., `ChestBase`, `ChestLid`, `HingeLeft`, `BladeCore`) so human overrides bind cleanly by name.
3. **Materials & PBR**:
   - Always use `THREE.MeshStandardMaterial` (or `createIndustrialPBRMaterial` from `src/core/pbr-textures.ts`) and assign a descriptive material `.name` (e.g., `M_IronTrim`).
   - Do **not** store large typed arrays inside `mesh.userData` or `material.userData` (`GLTFExporter` serializes `userData` into JSON `extras`).
4. **Hierarchy, Pivots, Colliders & Sockets**:
   - Static props / modular architecture: `pivot: 'bottom-center'`, `hierarchy: 'merge-by-material'`.
   - Articulated / animated props or handheld weapons: `hierarchy: 'preserve-hierarchy'`, and use `pivot: 'origin'` when `(0,0,0)` must stay at a hand grip or door hinge.
   - Add attachment points with `createSocket('Muzzle', [x, y, z])` (`SOCKET_Muzzle`) and physics hulls with `createBoxCollider()` / `createConvexCollider()` (`UBX_` / `UCX_`).
5. **Respect Human Studio Overrides (`src/assets/overrides/<asset-id>.override.json`)**:
   - When the user edits transforms, adds kitbash parts/sockets/colliders, tweaks materials, records timeline keyframes, or configures VFX emitters in the Web Studio and presses `Ctrl+S`, their changes are saved to `src/assets/overrides/<asset-id>.override.json`.
   - **Before modifying an existing asset in `src/assets/<asset>.ts`**, check if `src/assets/overrides/<asset-id>.override.json` exists!
   - Preserve existing sub-mesh names so overrides stay attached, OR if the user asks to "bake overrides into code", fold the values from `<asset-id>.override.json` directly into the TypeScript `build()` code and remove the redundant override entries.
6. **Verification**:
   - Always run `npm run validate` and `npm run build` after creating or editing an asset.
   - Exported files can be generated via `npm run export:all` (or inspected visually in `npm run dev` using `4-View` Quad orthographic inspection and `exports/snapshots/`).
