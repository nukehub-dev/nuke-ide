# Nuke CAD

## Purpose

Parametric CAD / meshing / FEM extension for NukeIDE with two authoring modes:
script-based build123d `.py` files (CadQuery is optional) and GUI-edited `.nuke-cad`
parametric documents. Both paths feed the same geometry-service pipeline and
produce identical simulation-ready artifacts (STEP, DAGMC, FEM meshes) consumed
by openmc-studio and future physics extensions.

## Ownership

All files under `extensions/nuke-cad/` except generated artifacts (`lib/`,
`node_modules/`, `*.tsbuildinfo`, `__pycache__`).

## Local Contracts

- TypeScript follows `extensions/AGENTS.md` (`src/browser/`, `src/node/`,
  `src/common/`); Python in `python/` is not pip-installed and spawns via
  `nuke-core` environment detection; CSS ships via `copy-css`. See `docs/dev/backend-pipeline.md`.
- `.nuke-cad` schema v3 lives in `src/common/cad-document.ts`
  (`validateNukeCadDocument` / `migrateNukeCadDocument` / `MIGRATIONS`); bodies
  carry labels to `selector_map`, booleans consume tool bodies, consumed targets go
  `stale`. See `docs/dev/document-schema.md`.
- `import` features (additive v3, no migration) turn a document-relative STEP/IGES/BREP
  snapshot into body geometry: lowercase SHA-256 `sourceHash` is the build/cache identity,
  `sourceSize` is advisory, `sourceUnit` overrides a lying header (`mm` header / metre
  numbers for W7-X), and `selection` + optional `placement` author the result.
  `addImportBodies` commits N bodies + N features once. See `docs/dev/document-schema.md`.
- The document store (`cad-document-store.ts`) holds validated immutable state,
  dirty/selection/feature results, sketch-param merging, dependent-guarded deletes,
  and depth-100 snapshot undo/redo. Parameter edits re-solve dependent sketches and resample curves in one
  undoable commit (cache keys move via solved primitives/samples); named configurations (additive blocks,
  switch/save-as via the same path, dual-write while active) are documented in `docs/dev/document-schema.md`.
  Export Python (`python-codegen.ts`) is a lossy
  one-way starter that now emits runnable imports, assembly placement helpers, and a
  final `model`. See `docs/dev/document-schema.md`.
- Example projects (`src/common/sample-projects.ts` + generated JSON) clone complete
  documents into a dirty unsaved store via `CadDocumentStore.createSampleDocument`;
  the full W7-X entry downloads (or takes a local) MIT-licensed STEP and stores it
  in `<document>.parts/` (never bundled). The ARC V3A 10° blanket-sector sample is generated
  from `tests/e2e/assets/arc_sector.nuke-cad`; it is a five-body revolution approximation with
  overlap warnings. See `docs/user/gui-modeler.md` and `samples/README.md`.
- The W7-X generator (`src/common/w7x-generator.ts` + `samples/w7x/w7x_geometry.json`)
  plans 10 coil + 5 shell imported bodies and 55 assembly instances; it is valid-only at
  the validated five modules, and the committed asset is metadata, never the 47 MB STEP.
  Validation is index + face count + volume; STEP product names are advisory (OCCT can
  report the root product name for every solid).
- The experimental coil study (`src/common/w7x-study.ts` + `samples/w7x/w7x_study.json`)
  reuses those bodies at 4/5/6 modules (45/55/65 instances) and marks documents with
  `designStudy`; display builds work, DAGMC/FEM export is rejected, and its banner is permanent.
- `coilSweep` (additive v3) sweeps a rectangular section along a curve with
  tilt/twist/stations, needs no sketch, and is pattern/mirror eligible. The native W7-X
  shape study (`w7x-shape-study.ts` + `samples/w7x/w7x_coils.json`) uses ten such bodies
  across five modules (50 instances), needs no STEP, approximates the B-reps (~0.55% volume),
  and rejects simulation export via its `w7x-coil-shape-study` marker.
- `src/common/samples/*.json` are generated from the canonical `tests/e2e/assets/*.nuke-cad`
  fixtures by `scripts/copy-cad-samples.js` during `yarn build`; never edit the generated
  copies. The fixture remains the single source of truth.
- New Document filters blank presets, illustrated components and examples locally in registry order.
  Preserve search, category and focus across the external STEP choice. See `docs/dev/document-templates.md`.
- The first-solid guide is opt-in for blank documents. Keep progress local to the viewport and current
  document. Skipping must preserve geometry, selection and undo history. See `docs/dev/viewport-outline.md`.
- Component templates: `src/common/component-templates/` (`index.ts` public API, family
  modules, `sketch-builders.ts`; `component-templates.ts` re-exports). Primitive, mechanical, and
  nuclear entries are fixture-backed from `tests/e2e/assets/gui_<id>.nuke-cad`. Pattern counts use
  `binding: 'template'` plus the template `configure` hook; they rebuild geometry at creation time
  and are not document parameters. See `docs/dev/document-templates.md`.
- The sketch solver is client-side only: `sketch-solver.ts` is the sole planegcs
  importer (pinned exact, WASM fallback documented); curve-level constraints stay
  lines/circles/arcs, ellipses/B-splines take point-level ones; evaluation lives in
  `sketch-curves.ts`. See `docs/dev/sketch.md`.
- Sketch suggestions and the context menu share target rules. Require explicit activation and keep
  diagnostic highlights independent of editing selection and undo history. See `docs/dev/sketch.md`.
- Sketch UI is three layers (`sketch-session.ts`, `sketch-mode-controller.ts`,
  `cad-sketch-overlay.tsx`) with session-scoped snap (default 12px, Snap + Radius S/M/L),
  a controller-owned grid toggle, a top-center constraint chip bar plus a **More**
  select (Distance X/Y and Block live there and in the right-click menu, persisted as canonical
  distance/fix constraints), a selection-aware right-click menu, and split hints/solver badges plus
  `N selected`/`Construction` state on the status line (failed gestures warn;
  selection transforms disable with reasons), session-local undo/redo (50
  snapshots; finish-save prompt on unsaved documents); face/edge picking
  (`face-picker.ts`, `edge-picker.ts`) feeds `externalRefs` as construction geometry.
  See `docs/dev/sketch.md`.
- Sketch tool names collapse to icons in narrow panes. Derive placement prompts from the live
  session and prioritize gesture warnings. See `docs/dev/sketch.md`.
- Feature recompute (`feature-graph.ts`: DAG, topological order, cycle rejection,
  `markDirty`/`recomputePlan`/`markClean`, suppression → stale) plus fingerprint
  `TopologyRef`s (`topology-refs.ts` types, Python scoring/resolver,
  `matched`/`ambiguous`/`unmatched` with fingerprint-identity repair). See
  `docs/dev/features-patterns.md`.
- Drawing Sheet workspace: grouped toolbar, framed paper + title block, cursor-centered
  zoom + Space/middle/Alt pan, grid/snap/frame toggles, inspector
  (views/dimensions/scale/Fit/delete), label/body view dragging with a minimum grab
  area, view + paper context menus, double-click Fit, selected-view status segment, tiny-1:1
  auto-fit, and Save/Refresh/SVG/DXF/PDF (A5–A2 sizes encode orientation in the size code); grounded assemblies project placed
  instances; pending edits auto-save before HLR. See `docs/dev/drawings-assemblies.md`.
- Dress-ups (fillet/chamfer/draft/shell on the accumulated B-rep via pick modes;
  fillet/chamfer edge picks optionally expand to a same-solid tangent chain, 15° / 256-edge cap),
  patterns/mirror/lattice (2500-cell cap)/multiTransform over same-body sources with
  union-fuse semantics, and the hole wizard (face ref + primary `[u, v]` plus additional centers, blind/through,
  counterbore/countersink/counterdrill mutex, ISO `modeled` threads) with `defeature`.
  Primitive, Defeature, and MultiTransform are creatable from ribbon/Q-bar/palette (Primitive sketch-free);
  boolean tool bodies toggle-pick in the viewport with dropdown fallback.
  See `docs/dev/features-patterns.md` and `docs/dev/viewport-outline.md`.
- Sweep/pipe (curve path, `frenet`/`fixedBinormal`, optional `subtractive`, closed-spine
  station lofts), loft (ordered `sectionSketchIds`, `ruled`, optional `subtractive`), helicalSweep (analytic
  helix, optional `subtractive`); pad/pocket take a draft (`angle`) taper and revolve/groove accept up-to ends
  like pad. Debounced previews build producers standalone and pull full chains for modifiers.
  See `docs/dev/features-patterns.md`.
- Pad previews and saves the same complete draft, replacing prior parameters on edit. Discard obsolete preview results
  after parsing and clear feature drafts on document replacement. See `docs/dev/features-patterns.md`.
- Overlap policy: same-body additive checks plus disjoint-skip → parallel-fuse →
  sequential-fallback for pattern instances (touching = intersecting; the W7X wall is
  accuracy-tuned, not an optimization surface); cross-body overlap is a warning with
  an outline **Fuse** auto-fix, and document `overlapCheck: false` skips cross-body +
  assembly-instance warnings for a validated large assembly (warnings only; the W7-X
  generator sets it). See `docs/dev/features-patterns.md`.
- Backend builds (`geometry_service.py` script child process at 120s — resource control, not a security sandbox;
  `sandbox_service.py` bwrap/prlimit/libseccomp path for AI script authoring with no fallback; `feature_builder.py`
  topological bodies, `curve_builder.py` wires, datums `XY`–`line2Point`, the result cache
  (`<stem>.nuke-cache.zip` sidecar with TS and Python content keys and doc-hash tess blob); display builds
  prime it, one batch load/commit serves a build, and per-body overlap verdicts are reused for
  unchanged signatures). See `docs/dev/backend-pipeline.md`.
- Imported-body features read STEP/IGES/BREP through `exchange_reader.py` (one source read
  per distinct configuration per build, exact unit scaling, streamed SHA-256 verification);
  `geometry_service --inspect-import` backs the read-only `inspectImportSource` RPC.
  See `docs/dev/backend-pipeline.md`.
- STEP display imports adapt the display tolerance from the loaded shape bbox before
  first tessellation (`--max-display-triangles` when no explicit tolerance is pinned);
  killed service processes report the signal and likely OOM instead of `code null`.
  See `docs/dev/backend-pipeline.md`.
- Imports (STEP/IGES/glTF/STL with unit adoption, build123d/CadQuery selectors) and
  default `--no-dagmc`/`--no-mesh` gates with opt-in flags; DAGMC export
  (`dagmc_export.py`: sense hard error, staged gmsh imprint, most-specific-wins
  selectors, `inspection_gates.py` warnings) and `ocp_compat.py` 7.8/7.9 shims. See
  `docs/dev/backend-pipeline.md`.
- Package requirements live in `src/common/packages.json` (single source of truth;
  `health` group → `CAD_HEALTH_PACKAGES` for `checkCadEnvironment`, rest reference
  data; shared specs must match nuke-core's registry). See `docs/dev/backend-pipeline.md`.
- CAD AI capabilities live in `src/browser/capabilities/nuke-cad-capabilities.ts`, use the
  nuke-core capability contract, and delegate to existing CAD services; never expose raw
  commands. `nuke.cad.diagnoseModel` reports build, manifest, selection, and per-solid
  findings without rebuilding. The eight authoring slices cover scalar feature
  edits, existing sketch driving dimensions or document parameters a sketch references, topology-impacting hole
  blind/through or linear/circular pattern counts, imported STEP/IGES/BREP bodies, placement-only actions on an
  existing grounded assembly, presentation settings on existing drawing sheets, Linux-only sandboxed full-file `.py`
  replacements, and shipped-template document creation through the document store (the assembly and drawing summaries
  stay read-only); it is default-off (`nukeCad.aiAuthoringEnabled`), template listing stays read-only and ungated, and
  the edit slices require a saved model. Script
  authoring additionally needs workspace-scoped
  `nukeCad.scriptAuthoringEnabled`, `bwrap` plus user namespaces and libseccomp, bounded text/hash inspection (source text reaches the
  model provider), a full-body preview with no network/workspace bind, no ghost, no chat Apply, and a panel-only approval
  nonce; apply overwrites with a hidden backup, rebuilds sandboxed, blocks DAGMC/FEM export for the sandboxed model, and
  has no unsandboxed fallback. Parameter-bound dimensions cascade to every affected sketch and curve, a sketch apply commits the
  parameter and all sketches atomically, and a topology apply replaces exact params in one commit (removing a blind
  hole's `depth` key), reports solid/region impact, and checks the saved active OpenMC project's DAGMC references and
  requires region acknowledgement. Imports use a user-chosen source: `inspectImportSource` returns
  format/size/hash/units/solids, `previewImportBodies` is plan-only (no build or ghost) and opens the review panel with a
  one-to-N-body plan, and `applyImportBodies` re-inspects the source, rejects stale hash/size/selection/plan, writes a
  backup, and commits one `addImportBodies`; the source must be in a workspace root, a regular file (no symlink), a
  supported extension, and at most 256 MiB, and the AI flow never downloads or copies it. Assembly authoring summarizes
  instances/parts/placements/grounding/selector ids/BOM/overlap policy, previews 1-16 add/remove/setPlacement actions with
  a real candidate build, placement rows, BOM delta, exact overlap warnings, and `overlapCheck:false`, and applies one
  `applyAssemblyChanges` batch; it adds only an existing `body:<id>` or reuses an existing instance part, removes only a
  non-grounded connector-free embedded instance (final count >= 1), sets pos+quat only on a grounded/unmated instance,
  requires acknowledgement only when a removal loses the last instance of a labeled embedded body, blocks on a saved
  OpenMC reference, and never changes mates, connectors, grounding, sources, parts, names, or an existing instance's
  scale. Drawing authoring summarizes sheets/views/dimensions and previews one sheet with 1-16 `setSheetSize`,
  `setViewDisplay`, or `setDimensionVisibility` actions that change only existing presentation settings; preview is
  plan-only (no build or ghost), A3→A4 is rejected when a view is outside A4 and views never move, hidden dimensions
  stay listed but leave SVG/DXF, and the title block is fixed and read-only. Drawing apply is one `applyDrawingChanges`
  commit (`markDrawing`) with backup, sheet open/refresh, undo, and no `nuke.cad.rebuild`.
  Booleans, body/feature add/delete/reorder, lattices, new sketch entities/constraints/dimensions, partial or unsandboxed
  scripts, assembly structure beyond placement, drawing creation/deletion or view placement, title-block edits,
  free-form sketch/feature creation, model-authored or user-registered templates, overwriting an existing file, and MCP
  stay excluded. Creation adds `nuke.cad.listDocumentTemplates` (read-only, ungated), parameter-only
  `nuke.cad.prepareDocumentCreation` (private real build, no install), and `nuke.cad.createDocumentFromTemplate`
  (write, confirmed, undoable; fresh `.nuke-cad` at a workspace path, dirty-document refusal, `replaceExisting` for a
  clean open document, hash-guarded undo). A successful feature, sketch, topology, or assembly
  preview publishes the candidate tessellation to `NukeCadGhostPreviewService` and reveals the **CAD Edit Review**
  panel; the panel applies the same capability and the viewport renders the candidate in the scene-level `cad-ghost`
  group only. Import preview shows the plan without a ghost; drawing preview shows the sheet/view/dimension plan without
  a build or ghost; script preview shows the diff/sandbox/audit without a ghost; repeated-body assembly ghosts are
  approximate. Creation is card-only: there is no before-model, so it never opens the review panel or publishes a ghost.
  Script apply is reachable only from the panel, which keeps the approval nonce out of the view.
  See `docs/dev/ai-capabilities.md`.
- Command search shares ribbon pins for favorites. Keep only recent command IDs in window session storage
  and resolve actions from the current registry. See `docs/dev/viewport-outline.md`.
- Viewport: purpose-built three.js widget (active-camera rule, scene-scaled
  `clip-planes.ts` near/far, `ViewerNavBar` children, scoped keys with capture phase,
  floating bottom-left command-search launcher (`/`) over the shared `cad-command-registry.ts` table
  (ribbon + search, disabled reasons, pinned commands + label-free density) with text/pick/dialog guards,
  `ViewCube`/`ViewBadge` below the toolbar, theme-adaptive colors), worker-parsed
  tessellation with content-keyed reuse that rebuilds invalidate, single-authority
  shading, visual-only section, measure (distance/angle/radius + pinnable `measurements`
  block), saved named views (`views` block + camera API), grouped explode, hidden-set picking filters,
  overlapping-face Select Other (context-menu candidate popover + Alt+click cycling), and a
  display-only world-origin triad with a master `nukeCad.showOriginAxes` switch plus per-axis
  `nukeCad.showOriginX/Y/Z` visibility (Model Outline Origin section; only rendered with a loaded model).
  See `docs/dev/viewport-outline.md`.
- Reopening the viewport restores the state manager's model + tessellation (or rebuilds
  a saved document from cache) in `onAfterAttach`; the empty-document card must never
  cover an active document. The same hook re-reveals Feature Tree + Model Outline, and
  New Document stays available with an open model: it confirms dirty/live replacement,
  then clears the old model/tokens before installing (no background restore).
- The viewport context menu appends the neutral `cad.viewport` context-action group. The same commands sit with CAD prompts in
  one `NukeAskAiMenu` beside Search. Missing commands are omitted and command preflights own missing-state warnings.
  See `nuke-core/docs/dev/context-actions.md`.
- Document opens are generation-guarded: a slower file read, rebuild, or cached-fast-path
  parse is discarded after a newer `.nuke-cad` open, and the Drawing Sheet clears per-document
  linework/results via `CadDocumentStore.documentEpoch` before refreshing the new document.
- Ribbon captions open section menus. Fit the action row to the available pane width,
  keeping captions readable at every density. See `docs/dev/viewport-outline.md`.
- Explode keeps instances and bodies together. Cache a bounds-checked full spread per direction and scale it with the slider.
  Measurement annotations follow both factor and direction. See `docs/dev/viewport-outline.md`.
- Empty assemblies start compact. Keep Add Instance visible and respect manual expansion within a document.
  See `docs/dev/viewport-outline.md`.
- Per-body appearance overrides (`BodyDef.appearance`: `color` `#rrggbb` + `opacity` 0–1,
  display-only, no rebuild) use one cloned material per overridden body; selection keeps
  the shared highlight and xray wins opacity. `nukeCad.appearancePresets` is a user-level
  preset library (normalized in `body-appearance.ts`); multi-body apply commits once via
  `setBodiesAppearance`, and the dialog uses the viewport's theme-adaptive body color as its
  draft default while keeping color out of opacity-only overrides. `nukeCad.colorByMaterial`
  adds material-tag palette colors beneath explicit appearance colors (`resolveBodyDisplayAppearance`;
  shared `materialColor`). See `docs/dev/viewport-outline.md`.
- Model Outline (read-only manifest; Document units/precision/display + material legend,
  Properties, Table, Parameters, BOM, warnings-Fuse)
  and Feature Tree (ordered bodies/datums/sketches/features/curves, suppression,
  reorder/delete guards, repair popover) with mask-based `codicon-nuke-cad-*` icons
  and `nuke-cad-preferences.ts` (faceting/display/background/navigation/rebuild/cache/
  precision/origin axes/ribbon labels+pins/appearance/material color).
  See `docs/dev/viewport-outline.md`.
- Feature Tree filters are document-local view state. Explicit viewport reveals may pause
  filters. Keep reordering disabled until filters clear. See `docs/dev/viewport-outline.md`.
- Build error actions require an unambiguous failed feature ID from the current document revision.
  Keep unstructured diagnostics read-only. See `docs/dev/viewport-outline.md`.
- Curves (`points`/`parametric`/`fourier` via `expression.ts` + units, closed-repeat
  convention, `curve_builder.py` wires), drawings (additive block, HLR
  `drawing_service.py`, SVG + optional DXF, fingerprint dimensions,
  `nuke-cad-drawing-widget`), and assemblies (frozen mate-connector spec,
  `assembly_builder.py` BFS placements, `addAssemblyInstances` batch commits, per-instance
  shared-geometry viewport, BOM panel, `fastener_data.py` threads, one-click exchange import
  with document-relative part paths, backend-routed external sample downloads).
  See `docs/dev/drawings-assemblies.md`.
- Manifest materials (`meshSize`, `materialId`/`parentId` links, `materials` cards,
  `BodyDef.material` tags → `<stem>.regions.json`), gmsh/netgen mesh parity (imprinted
  BREP, tetra10 remap), gmsh → XDMF volume+facet exports (meshio + `h5py` companions,
  cell/facet tags from blocks/sidesets, exterior-facet fallback; see `docs/dev/fem-mesh-foam.md`), CalculiX FEM
  (`fem_service.py`, manifest-first cards), OpenFOAM scaffolding + per-solid STL
  (`foam_service.py`), and the `job_service.py` run-layer with `cancelJob` RPC.
- **Send fluid–solid mesh to OpenFOAM Studio** exports the saved CAD document's named Gmsh mesh and passes its original units.
  The receiver owns region roles and solver inputs. See `docs/dev/fem-mesh-foam.md`.
- Microstructure generator (`nuke.cad.generateMicrostructure`, `python/microstructure_service.py`): deterministic
  scipy Voronoi + shapely grains, planar gmsh faces, STEP/tess/2D XDMF/regions/handoff. Volume `grain`=1/`grain_boundary`=2,
  facets `left`=1/`right`=2, `Grid` names; scipy/shapely optional reference packages. See `docs/dev/microstructure.md`.
- **Mesh for FESTIM** (`nuke.cad.meshForFestim`) shares `FestimMeshExportService` (`src/browser/mesh/`): the no-argument command opens
  the options dialog (target/min/max size, element order 1/2, optional per-volume refinement in model units), builds FEM + XDMF,
  reviews element/node/block/sideset counts and quality, writes `<stem>.festim-mesh.json`, and invokes FESTIM's neutral handoff command.
  With an argument object `{ uri?, options?, saveDirty? }` the same command runs headless, returns `{ success, handoff?, manifestPath?,
volumeFile?, facetFile?, warnings?, error? }`, and never opens a dialog or invokes FESTIM. Headless export requires a saved document
  (or explicit saved script), refuses dirty state unless `saveDirty: true` saves it first, and resolves an explicit `uri` through the
  CAD open handler. Quality is advisory (`minDihedralDeg < 10` or `maxAspectRatio > 50` warns; only zero elements blocks). See
  `docs/dev/fem-mesh-foam.md`.
- CAD AI context (`src/browser/capabilities/nuke-cad-ui-context-service.ts`): `NukeCadUiContextService` publishes the active
  document (saved GUI path or script model; unsaved GUI documents omit the path), active tab/path, bounded selection (20),
  build status, and solid/face/region counts; `NukeCadContextContribution` adds `activeExtension: 'nuke-cad'` and the neutral
  fields only while a CAD widget is focused, mapping build status to `runState`. See `docs/dev/ai-capabilities.md`.
- CAD prompt actions (`src/browser/capabilities/nuke-cad-prompt-actions.ts`): `askSelection`, `changeFeature`, `createFromTemplate`,
  `meshForFestim`, and `createFestimCase` carry context preconditions and no capability/command target; `NukeCadAskAiService`
  resolves only `nuke.cad.*` actions and executes `nuke.ai.askWithPrompt` with `{ prompt, displayText }`. The viewport Search
  launcher shows the shared `NukeAskAiMenu` when nuke-ai is present. See `docs/dev/ai-capabilities.md`.
- `nuke.cad.meshForFestim` is also a confirmed write capability (`src/browser/capabilities/nuke-cad-mesh-capabilities.ts`,
  not undoable, never MCP) over the same `FestimMeshExportService`: it returns the handoff, manifest, XDMF paths, and warnings and
  points to `nuke.festim.importCadMesh` without importing FESTIM. The flow stays two explicit steps (mesh, then confirmed import);
  FESTIM's `nuke.festim.createProjectFromCad` may call the headless command and then save the scaffold, reporting both steps separately.
- Internal `nuke.cad.selectRegions` (`NukeCadCommands.SELECT_REGIONS`, hidden from menus/palette) accepts
  `{ selectors: string[]; uri?: string }`: opens a non-active URI through the CAD open handler, maps selectors through `selectorMap`
  (a manifest surface may resolve through the parent volume its selector names), unions/dedupes solids, calls `setSelection`, reveals
  the outline, and returns `{ success, selected }` or a clear `no active document` / `selector not found` /
  `mapped solids unavailable` error. It selects bodies, never faces; a facet-only selector with no body mapping returns
  `selector not found`, and it imports no physics extension.
- Handoff tags are sorted 1-based block/sideset maps; the payload carries optional `warnings`, `quality`/`qualityReportPath`,
  `regionMaterials`/`surfaceRoles`, and `interfaces` keyed by emitted tag names. FESTIM Studio turns them into name-only
  materials bound to volumes and boundary/interface targets; it never invents Arrhenius values. The contract lives in nuke-core;
  the command/menu row hides when FESTIM Studio (the receiving command) is absent. Export-time `regionMeshSizes` override
  manifest `meshSize` without rewriting the sidecar; unmatched keys warn.
- Named manifest surfaces become sidesets; `side` (`+x`…`-z`) binds a GUI body's outer planar faces. A surface with
  `role: "interface"` + two `volumes` becomes a FESTIM `Interface` facet target, not a boundary; unresolved references warn
  and skip. A surface-less model gets one `exterior` sideset, never mixed with named ones.
- Feature deletion uses the shared pure planner (`feature-delete-plan.ts`) for both store refusal/cascade
  and the Feature Tree confirmation; cascade is one commit, stale `{rootId, epoch, revision}` confirmations are
  rejected with `The model changed. Review the features again.`, and no-dependent deletes stay one step.
- Pocket, Revolve/Groove, Fillet and Chamfer use the props-only Pad-style editors and host (`feature-editor-drafts.ts`,
  `feature-editor-dialogs.tsx`, `feature-editor-host.tsx`); invalid vs unpreviewable is distinct, preview status
  ignores stale host text while disabled, refusals keep the dialog open, migrated edits replace feature params exactly
  (`replaceFeatureParamsBatch`), existing-body labels are never overwritten, and new-body creation commits body plus
  feature atomically via `addFeatureWithNewBody` (one Undo removes both). See `docs/dev/features-patterns.md`.
- Model switching/saves share one guarded path: save intent is captured at request time and committed only for the
  current snapshot; component/sample writes finish before install and record Recent Models; late opens and AI template
  destination waits reject source drift; closing a live viewport prompts; headless commands return errors not dialogs.
  See `docs/dev/gui-modeler-architecture.md`.
- Local recovery (`recovery-model/storage/service.ts`) is workspace-scoped, opt-in (`nukeCad.keepLocalRecovery`,
  default off), never auto-writes source or stores content in recent/prefs/logs; stable sketch snapshots are cached
  at event time and cleanup conditionally deletes only the validated record in one IndexedDB transaction.
  See `docs/dev/gui-modeler-architecture.md`.
- Section picking is centralized in `section-geometry.ts` + `sectionFilter` for every face/edge/curve/box
  raycast; isolation snapshots one starting hidden set in `state/solid-isolation.ts` (Exit restores, Show All
  clears); selection action bar and Fit/Previous View consume the same current identities/stamps. See
  `docs/dev/viewport-outline.md`.
- Typed placement (`placement-dimensions.ts`), dimension handles (`dimension-handle/anchors.ts`: editor drafts,
  frozen-camera drag, preview tokens, exact Escape restore) and repair previews (`geometry/repair-preview.ts`:
  stamped build provenance, honest fallback) live in `docs/dev/sketch.md` and `docs/dev/features-patterns.md`.
- Document history entries carry action descriptions (`nextUndoDescription`/`nextRedoDescription`); sketch
  snapshots pair descriptions via `checkpoint(label?)`. Undo/Redo keep short captions while full labels flow through
  `formatCadHistoryLabel` into menus/search/tooltips. Repeat eligibility (`repeat-target.ts`) resolves against the
  live registry and stores only `{commandId, documentEpoch}` on the viewport host. See `docs/dev/viewport-outline.md`.
- Selection filters (`selection-filter.ts`, Auto/Body/Face/Edge/Vertex) are model-local viewport state with a
  single-generation transient detail; tool picks outrank them, precise modes suppress box/additive falls, `Esc`
  hides an open selection action bar first then clears detail, external selection clears stale detail, and Body
  grouping excludes hidden solids.
  Tessellation solids carry optional topological `vertices` (flat XYZ, 1-based local ids; `BUILDER_VERSION = 3`);
  legacy payloads disable Vertex with a reason. See `docs/dev/viewport-outline.md` and `docs/dev/backend-pipeline.md`.
- Exploded-view measurements are policy-driven (`explode-measure.ts`): a viewport-only capture-factor map classifies
  assembled vs exploded readings, warns with **Reset Explode**, clears pending picks on view changes and blocks
  pinning temporary exploded readings; saved measurement coordinates are untouched. See `docs/dev/viewport-outline.md`.
- Record recent models only on accepted opens and saves. Claim the shared open generation before resolving a row,
  keep other rows available until acceptance, and confirm Python scripts on every attempt, including Retry.
  See `docs/dev/viewport-outline.md`.
- Parameter usage groups (`param-usage-model.ts`) drive the Model Outline expandable reveal, and `OPEN_FEATURE_TREE` accepts both
  feature-id strings and typed `{kind, id}` targets.
- Keyboard Shortcuts is a read-only searchable reference (`shortcut-reference-model.ts`/`shortcut-reference-panel.tsx`)
  opened from the Inspect command/search and sketch toolbar, with typed-key isolation from viewport handlers.
  Repeat is transient in search (no pin control) and is cleared by **Clear recent** via a host update.
  See `docs/dev/viewport-outline.md` and `docs/dev/sketch.md`.
- Tests: minimal profile (`pytest` + `numpy`, guarded heavies, forced-absence guards),
  `.coveragerc` ratchet over the nuke-cad logic modules with the OCC/gmsh/pymoab
  pipeline omitted, `@pytest.mark.e2e` env-gated suites, tokamak GUI-authored
  sector + full-360 fixtures with drift/toponaming/perf/full-model coverage, and
  opt-in W7X suites with a conda/pip netgen env split. Import/generator coverage:
  `tests/python/test_import_feature.py` (units, selection/signatures, hash/cache,
  selection/signatures, hash/cache, assembly dirs, inspect CLI) and
  `tests/e2e/test_w7x_generator.py` (`NUKE_E2E_W7X_STEP`: 55 solids / 55 selector keys,
  plus 45/65-solid 4/6-module studies with simulation export blocked),
  `tests/e2e/test_w7x_shape_study.py` (50 native solids, no STEP),
  `tests/e2e/test_component_templates.py` / `_mechanical.py` / `_nuclear.py`
  (fourteen templates, one solid each), `tests/python/test_coil_sweep.py`, and
  `tests/python/test_microstructure_service.py` (determinism, skipped grains, 2D XDMF).
  See `docs/dev/testing-e2e.md`.

## Work Guidance

- Follow repo style: 4-space indent, single quotes, no trailing commas.
- New source files carry the BSD-2-Clause header.
- BOM panel empty state is one card; rows use the shared `Tooltip` and support Enter/Space selection. It is bound through
  `CadBomPanelWidget` + `nuke.cad.openBomPanel` (right area), the CAD Studio menu, and the Nuke Tools sidebar.
- `NukeCadToolsContribution` owns shortcuts for the selected CAD surface in the Nuke Tools Launcher.
  See `../nuke-core/docs/dev/tools-sidebar.md`.
- Geometry scripts must define a top-level `model` variable holding a
  build123d Part/Compound, CadQuery Workplane (when installed), or OCP TopoDS_Shape.
- Heavy Python imports must be guarded so modules stay importable in the
  minimal pytest profile.
- Compact icon buttons must reset Theia's `.theia-button` defaults via the
  grouped reset in `cad-viewport.css`.
- Vertically center icons with their labels on CAD action buttons. Use the shared alignment rules in `cad-viewport.css`.

## Verification

```bash
npx lerna run build --scope nuke-cad
npx vitest run extensions/nuke-cad/src/common/cad-feature-edit.test.ts \
  extensions/nuke-cad/src/common/festim-mesh-handoff.test.ts \
  extensions/nuke-cad/src/common/festim-mesh-quality.test.ts \
  extensions/nuke-cad/src/common/cad-topology-edit.test.ts \
  extensions/nuke-cad/src/common/topology-impact.test.ts \
  extensions/nuke-cad/src/common/cad-assembly-edit.test.ts \
  extensions/nuke-cad/src/common/assembly-bom.test.ts \
  extensions/nuke-cad/src/common/cad-drawing.test.ts \
  extensions/nuke-cad/src/common/cad-drawing-edit.test.ts \
  extensions/nuke-cad/src/common/openmc-region-references.test.ts \
  extensions/nuke-cad/src/browser/capabilities/openmc-region-reference-reader.test.ts \
  extensions/nuke-cad/src/browser/capabilities/import-source-policy.test.ts \
  extensions/nuke-cad/src/browser/capabilities/nuke-cad-authoring-capabilities.test.ts \
  extensions/nuke-cad/src/browser/capabilities/nuke-cad-proposal-service.test.ts \
  extensions/nuke-cad/src/browser/capabilities/nuke-cad-creation-capabilities.test.ts \
  extensions/nuke-cad/src/browser/capabilities/create-target-policy.test.ts \
  extensions/nuke-cad/src/common/component-templates.test.ts \
  extensions/nuke-cad/src/common/component-templates/mechanical.test.ts \
  extensions/nuke-cad/src/common/component-templates/nuclear.test.ts \
  extensions/nuke-cad/src/browser/document/gui-build-primitives.test.ts \
  extensions/nuke-cad/src/browser/document/gui-build-mechanical.test.ts \
  extensions/nuke-cad/src/browser/document/gui-build-nuclear.test.ts \
  extensions/nuke-cad/src/browser/document/cad-document-save-service.test.ts \
  extensions/nuke-cad/src/browser/document/cad-document-store.test.ts \
  extensions/nuke-cad/src/browser/document/cad-document-store-drawings.test.ts \
  extensions/nuke-cad/src/browser/widgets/drawing-sheet \
  extensions/nuke-cad/src/browser/sketch/sketch-session.test.ts \
  extensions/nuke-cad/src/browser/sketch/sketch-edit-service.test.ts \
  extensions/nuke-cad/src/browser/preview \
  extensions/nuke-cad/src/browser/widgets/review-panel
yarn test:python   # includes nuke-cad tests/python and tests/e2e (e2e skips without env gates)
yarn lint
```

Full-profile e2e needs `NUKE_TEST_PYTHON` (openmc + CAD toolchain) plus `OPENMC_CROSS_SECTIONS`;
W7X suites are opt-in via `NUKE_CAD_W7X_PERF=1` / `NUKE_CAD_W7X_GATE=1` with `*_COUNT` overrides;
`NUKE_E2E_W7X_STEP` gates the drift check and the W7-X generator e2e. See `docs/dev/testing-e2e.md`.

## Child NAD Index

- None
