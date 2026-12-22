// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
//
// Redistribution and use in source and binary forms, with or without
// modification, are permitted provided that the following conditions are met:
//
// 1. Redistributions of source code must retain the above copyright notice,
//    this list of conditions and the following disclaimer.
//
// 2. Redistributions in binary form must reproduce the above copyright notice,
//    this list of conditions and the following disclaimer in the documentation
//    and/or other materials provided with the distribution.
//
// THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
// AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
// IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
// ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE
// LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
// CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
// SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
// INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
// CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
// ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
// POSSIBILITY OF SUCH DAMAGE.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { DrawingBuildRequest, DrawingBuildResult } from './cad-drawing';

/**
 * JSON-RPC protocol shared between the nuke-cad frontend and backend.
 *
 * @module nuke-cad/common
 */

export const NukeCadBackendServicePath = '/services/nuke-cad';

export const NukeCadBackendService = Symbol('NukeCadBackendService');

/** Axis-aligned bounding box returned by the geometry service. */
export interface CadBoundingBox {
    readonly min: number[];
    readonly max: number[];
}

/** A single 3D curve in the viewport tessellation stream. */
export interface TessCurve {
    readonly id: string;
    readonly name: string;
    readonly points: number[][];
    readonly closed: boolean;
}

/** Mesh quality report returned by the meshing service. */
export interface MeshQualityReport {
    readonly elementCount: number;
    readonly nodeCount: number;
    readonly elementTypes: Record<string, number>;
    readonly blocks: { readonly name: string; readonly elementCount: number; readonly dimension: number }[];
    readonly sidesets?: { readonly name: string; readonly elementCount: number }[];
    /** XDMF volume tag map: block name to 1-based tag integer (subdomain id). */
    readonly volumeTags?: Record<string, number>;
    /** XDMF facet tag map: sideset name to 1-based tag integer (subdomain id). */
    readonly facetTags?: Record<string, number>;
    /** XDMF file details when volume/facet XDMF was written. */
    readonly xdmf?: {
        readonly meshName: string;
        readonly volumeTagName: string;
        readonly facetTagName: string;
        readonly volumeXdmf: string;
        readonly volumeH5: string;
        readonly facetXdmf: string;
        readonly facetH5: string;
    };
    readonly quality: {
        readonly minDihedralDeg: number;
        readonly maxDihedralDeg: number;
        readonly minAspectRatio: number;
        readonly maxAspectRatio: number;
        readonly meanAspectRatio: number;
    };
}

/** Built-in or custom material definition for a FEM analysis. */
export interface FemMaterial {
    readonly name: string;
    readonly youngsModulus?: number;
    readonly poissonsRatio?: number;
    readonly density?: number;
    readonly conductivity?: number;
    readonly expansion?: number;
}

/** Boundary condition applied to a named surface set. */
export interface FemBoundaryCondition {
    readonly id: string;
    readonly type: 'fixed' | 'displacement' | 'pressure' | 'temperature' | 'heatFlux';
    readonly surfaceName: string;
    readonly magnitude?: number;
    readonly vector?: number[];
    readonly temperature?: number;
}

/** Settings for the CalculiX analysis step. */
export interface FemStepSettings {
    readonly stepType: 'static' | 'heatTransfer' | 'frequency';
    readonly time?: number;
    readonly initialTimeIncrement?: number;
    readonly gravity?: {
        readonly magnitude: number;
        readonly vector: number[];
    };
}

/** Request to set up and optionally run a CalculiX FEM analysis. */
export interface FemRunRequest {
    /** Absolute path to the gmsh .msh file. */
    readonly mshPath: string;
    /** Material assignment for each mesh block name. */
    readonly materials: Record<string, string | FemMaterial>;
    /** Boundary conditions applied to named surface sets. */
    readonly boundaryConditions: FemBoundaryCondition[];
    /** Analysis step settings. */
    readonly step: FemStepSettings;
    /** Whether to run ccx after writing the input deck. */
    readonly run?: boolean;
    /** Optional explicit path to the ccx executable. */
    readonly ccxPath?: string;
    /**
     * Optional caller-chosen job id for cancellation via {@link NukeCadBackendService.cancelJob}.
     * The backend generates one when omitted and echoes it back on the result.
     */
    readonly jobId?: string;
    /** Optional backend process timeout in seconds (kills the ccx process tree); the backend default applies when omitted. */
    readonly processTimeoutSeconds?: number;
}

/** Result of a CalculiX FEM setup/run request. */
export interface FemRunResult {
    readonly success: boolean;
    readonly error?: string;
    /** Job id under which the backend ran (or is still running) this request; pass it to {@link NukeCadBackendService.cancelJob}. */
    readonly jobId?: string;
    readonly inpPath?: string;
    readonly frdPath?: string;
    readonly datPath?: string;
    readonly vtkPath?: string;
    readonly logPath?: string;
    readonly stdout?: string;
    readonly stderr?: string;
    readonly warnings?: string[];
}

/** Declarative job request for the generic run-layer. */
export interface JobRunRequest {
    /** Absolute path to the working directory (created if missing). */
    readonly workingDirectory: string;
    /** Command and arguments to execute. */
    readonly command: string[];
    /** Optional extra environment variables. */
    readonly env?: Record<string, string>;
    /** Glob patterns for output files to report back. */
    readonly artifacts?: string[];
    /** Optional timeout in seconds (enforced inside the job runner). */
    readonly timeout?: number;
    /** Optional path to tee stdout/stderr into. */
    readonly logFile?: string;
    /**
     * Optional caller-chosen job id for cancellation via {@link NukeCadBackendService.cancelJob}.
     * The backend generates one when omitted and echoes it back on the result.
     */
    readonly jobId?: string;
    /** Optional backend process timeout in seconds (kills the job process tree); the backend default applies when omitted. */
    readonly processTimeoutSeconds?: number;
}

/** Result of a generic job run. */
export interface JobRunResult {
    readonly success: boolean;
    readonly error?: string;
    /** Job id under which the backend ran (or is still running) this request; pass it to {@link NukeCadBackendService.cancelJob}. */
    readonly jobId?: string;
    readonly exitCode?: number | null;
    readonly artifacts: string[];
    readonly logFile?: string;
    readonly stdout?: string;
    readonly stderr?: string;
}

/** OpenFOAM boundary condition entry. */
export interface FoamBoundaryCondition {
    readonly name: string;
    readonly type: 'inlet' | 'outlet' | 'wall' | 'symmetry' | 'patch' | string;
    readonly value?: string;
}

/** Request to scaffold an OpenFOAM case. */
export interface FoamCaseRequest {
    /** Absolute path to the case directory to create. */
    readonly caseDir: string;
    /** OpenFOAM solver application (icoFoam, simpleFoam, ...). */
    readonly solver: string;
    /** Optional controlDict overrides. */
    readonly settings?: Record<string, unknown>;
    /** Boundary conditions for the field files. */
    readonly boundaries?: FoamBoundaryCondition[];
    /** Fields to create (U, p, T). Defaults to [U, p]. */
    readonly writeFields?: string[];
    /** Optional path to a polyMesh directory to copy into constant/polyMesh. */
    readonly meshPath?: string;
}

/** Result of an OpenFOAM case scaffolding request. */
export interface FoamCaseResult {
    readonly success: boolean;
    readonly error?: string;
    readonly caseDir: string;
    readonly solver: string;
    readonly files: string[];
}

/** Request to export per-solid STL files from a STEP file. */
export interface FoamStlExportRequest {
    /** Absolute path to the source STEP file. */
    readonly stepPath: string;
    /** Absolute path to the output directory. */
    readonly outputDir: string;
    /** Optional 1-based solid index -> name map. */
    readonly names?: Record<string, string>;
    readonly linearDeflection?: number;
    readonly angularDeflection?: number;
}

/** Result of a per-solid STL export. */
export interface FoamStlExportResult {
    readonly success: boolean;
    readonly error?: string;
    readonly outputDir: string;
    readonly stlFiles: string[];
}

/** Status of a single feature in a document build result. */
export type FeatureResultStatus = 'built' | 'cached' | 'failed' | 'stale';

/** Per-feature result returned by a document build. */
export interface FeatureResult {
    /** Feature id from the document feature tree. */
    readonly featureId: string;
    /** Build status of the feature. */
    readonly status: FeatureResultStatus;
    /** Human-readable error message when ``status`` is ``failed``. */
    readonly error?: string;
}

/** Status of a single topological reference resolution. */
export type ReferenceResolutionStatus = 'matched' | 'ambiguous' | 'unmatched';

/** A candidate offered for an ambiguous or unmatched reference repair. */
export interface ReferenceResolutionCandidate {
    /**
     * Candidate id from the rebuilt B-rep (e.g. ``face_0003``). Ids are
     * re-sorted per rebuild and are NOT stable identity; display-only.
     */
    readonly candidateId: string;
    /** Similarity score in [0, 1]. */
    readonly score: number;
    /**
     * Geometric fingerprint of the candidate, mirroring the stored
     * {@link TopologyRef} fingerprint shape. This is the candidate's real
     * identity: the repair popover passes it to
     * ``CadDocumentStore.replaceTopologyRef`` to build the replacement
     * reference. Populated by the backend for every candidate.
     */
    readonly fingerprint?: import('./topology-refs').FaceFingerprint | import('./topology-refs').EdgeFingerprint;
}

/** Per-reference resolution status returned by a document build. */
export interface ReferenceResolutionResult {
    /** Feature id that owns the reference (datum, sketch, or feature). */
    readonly featureId: string;
    /** Document path of the reference (e.g. ``datum.d1.reference``). */
    readonly path: string;
    /** Topological kind being resolved. */
    readonly kind: 'face' | 'edge';
    /** Resolution status. */
    readonly status: ReferenceResolutionStatus;
    /** Matched candidate id when ``status`` is ``matched``. */
    readonly candidateId?: string;
    /** Best similarity score in [0, 1]. */
    readonly score?: number;
    /** Score of the next-best candidate; meaningful when ``status`` is ``ambiguous``. */
    readonly runnerUpScore?: number;
    /** Top candidates when ``status`` is ``ambiguous`` or ``unmatched`` (sorted by descending score). */
    readonly candidates?: ReferenceResolutionCandidate[];
}

/** Result of a geometry build request. */
export interface GeometryBuildResult {
    /** Whether the build succeeded. */
    readonly success: boolean;
    /** Human-readable error message when ``success`` is false. */
    readonly error?: string;
    /** Full traceback when available. */
    readonly traceback?: string;
    /** Absolute path to the source script. */
    readonly scriptPath?: string;
    /** Absolute path to the output directory. */
    readonly outputDirectory?: string;
    /** Absolute path to the generated STEP file. */
    readonly stepPath?: string;
    /** Absolute path to the generated tessellation stream. */
    readonly tessPath?: string;
    /** Number of solid volumes in the model. */
    readonly solidCount?: number;
    /** Total number of faces across all solids. */
    readonly faceCount?: number;
    /** Total number of triangles in the tessellation. */
    readonly triangleCount?: number;
    /** Model bounding box. */
    readonly boundingBox?: CadBoundingBox;
    /** Diagnostics and non-fatal issues (includes cross-body overlap warnings for document builds). */
    readonly warnings?: string[];
    /** Body ids consumed by boolean features in a document build (excluded from the final assembly). */
    readonly consumedBodies?: string[];
    /** Region manifest payload when one exists and is valid. */
    readonly regionManifest?: RegionManifestData;
    /** Mapping of selector -> 1-based solid indices. */
    readonly selectorMap?: Record<string, number[]>;
    /** Per-feature build status for document builds. */
    readonly featureResults?: FeatureResult[];
    /** Per-reference resolution status for document builds with TopologyRefs. */
    readonly referenceResults?: ReferenceResolutionResult[];
    /**
     * Projected construction primitives for sketches that declare externalRefs.
     * Keyed by sketch id; primitives carry ``construction: true`` and are already
     * expressed in the sketch's local coordinate system.
     */
    readonly projectedPrimitives?: Record<string, Record<string, unknown>[]>;
    /** Absolute path to the generated DAGMC .h5m file. */
    readonly dagmcPath?: string;
    /** Whether the DAGMC export succeeded (non-fatal if false). */
    readonly dagmcSuccess?: boolean;
    /** DAGMC export warnings. */
    readonly dagmcWarnings?: string[];
    /** DAGMC export error when dagmcSuccess is false. */
    readonly dagmcError?: string;
    /** Absolute path to the generated gmsh native mesh. */
    readonly meshPath?: string;
    /** Absolute path to the generated ExodusII mesh. */
    readonly exodusPath?: string;
    /** Absolute path to the generated CalculiX/Abaqus input. */
    readonly inpPath?: string;
    /** Absolute path to the generated VTK unstructured grid. */
    readonly vtkPath?: string;
    /** Absolute path to the generated XDMF volume grid. */
    readonly xdmfPath?: string;
    /** Absolute path to the HDF5 companion of the XDMF volume grid. */
    readonly xdmfH5Path?: string;
    /** Absolute path to the generated XDMF facet grid. */
    readonly facetXdmfPath?: string;
    /** Absolute path to the HDF5 companion of the XDMF facet grid. */
    readonly facetXdmfH5Path?: string;
    /** Absolute path to the generated mesh quality report. */
    readonly meshReportPath?: string;
    /** Whether the FEM mesh export succeeded (non-fatal if false). */
    readonly meshSuccess?: boolean;
    /** FEM mesh export warnings. */
    readonly meshWarnings?: string[];
    /** FEM mesh export error when meshSuccess is false. */
    readonly meshError?: string;
    /** FEM mesh quality report. */
    readonly meshReport?: MeshQualityReport;
    /** Captured stderr/stdout from the geometry service. */
    output?: string;
    /**
     * Bubblewrap sandbox metadata when the build ran through
     * {@link NukeCadBackendService.buildSandboxedScript}.
     */
    readonly sandbox?: SandboxedScriptBuildResult['sandbox'];
    /** Whether the build executed inside the bubblewrap script sandbox. */
    readonly sandboxed?: boolean;
}

/** Resource limits applied inside the bubblewrap script sandbox. */
export interface ScriptSandboxLimits {
    /** Script execution timeout in seconds. */
    readonly timeoutSeconds: number;
    /** Address-space limit in MiB (``prlimit --as``). */
    readonly memoryLimitMb: number;
    /** Process/thread limit (``prlimit --nproc``). */
    readonly processLimit: number;
    /** Maximum size of one artifact file in MiB (``prlimit --fsize``). */
    readonly fileSizeLimitMb: number;
    /** Open-file descriptor limit. */
    readonly nofile: number;
    /** Core-dump size limit (always 0). */
    readonly core: number;
}

/** Host capability report for bubblewrap-backed script builds. */
export interface ScriptSandboxStatus {
    /** Whether sandboxed script builds can run on this host. */
    readonly available: boolean;
    /** Sandbox engine; only bubblewrap is supported. */
    readonly engine: 'bubblewrap';
    /** Absolute path to the ``bwrap`` executable. */
    readonly bwrapPath?: string;
    /** Reported bubblewrap version string. */
    readonly version?: string;
    /** Whether unprivileged user namespaces are available. */
    readonly userns?: boolean;
    /** Whether user namespaces can be disabled inside the sandbox. */
    readonly disableUserns?: boolean;
    /** Whether every sandboxed build loads a libseccomp BPF filter inside bwrap. */
    readonly seccomp?: boolean;
    /** Reported libseccomp version when the filter is available. */
    readonly seccompVersion?: string;
    /** Why sandboxed builds are unavailable. */
    readonly reason?: string;
}

/**
 * Build a user-authored ``.py`` model inside the bubblewrap sandbox.
 *
 * The script is bound read-only at ``/source/model.py``; the workspace itself
 * is never mounted. Only the private output directory is writable.
 */
export interface SandboxedScriptBuildRequest {
    /** Absolute path to the active or staging ``.py`` script. */
    readonly scriptPath: string;
    /** Absolute workspace root that must contain the script. */
    readonly workspaceRoot: string;
    /** Absolute output directory inside ``<workspace>/.nuke-ide/ai/cad-scripts``. */
    readonly outputDirectory: string;
    /** BRepMesh faceting tolerance. */
    readonly tolerance?: number;
    /** Script execution timeout in seconds (1..300, default 120). */
    readonly timeoutSeconds?: number;
    /** Address-space limit in MiB (256..8192, default 4096). */
    readonly memoryLimitMb?: number;
    /** Process/thread limit (16..512, default 128). */
    readonly processLimit?: number;
    /** Maximum artifact file size in MiB (16..1024, default 512). */
    readonly fileSizeLimitMb?: number;
    /** Optional caller-chosen job id for cancellation via {@link NukeCadBackendService.cancelJob}. */
    readonly jobId?: string;
}

/** Result of a sandboxed script build. */
export interface SandboxedScriptBuildResult {
    readonly success: boolean;
    readonly error?: string;
    readonly warnings?: readonly string[];
    readonly solidCount?: number;
    readonly faceCount?: number;
    readonly triangleCount?: number;
    readonly boundingBox?: CadBoundingBox;
    /** Absolute host path to the validated tessellation stream. */
    readonly tessPath?: string;
    /** Absolute host path to the validated STEP file. */
    readonly stepPath?: string;
    readonly durationMs?: number;
    readonly timedOut?: boolean;
    readonly exitCode?: number | null;
    readonly sandbox?: {
        readonly available: boolean;
        readonly engine: 'bubblewrap';
        readonly version?: string;
        readonly disableUserns?: boolean;
        /** Whether the build loaded the libseccomp denylist inside bwrap. */
        readonly seccomp?: boolean;
        /** Reported libseccomp version when the filter was loaded. */
        readonly seccompVersion?: string;
        /** Network isolation is always ``none``. */
        readonly network: 'none';
        /** The workspace root is never mounted; only the source file is bound. */
        readonly workspace: 'none';
        /** Sandbox paths writable by the user script. */
        readonly writable: readonly string[];
        readonly limits: ScriptSandboxLimits;
    };
}

/** Request to build/update geometry from a script or STEP file. */
export interface GeometryBuildRequest {
    /** Absolute path to the build123d/CadQuery script or STEP file. */
    readonly scriptPath: string;
    /** Source type; defaults to ``script``. Use ``step`` for existing STEP files. */
    readonly sourceType?: 'script' | 'step';
    /** Optional output directory; defaults to the source file's directory. */
    readonly outputDirectory?: string;
    /** BRepMesh faceting tolerance. */
    readonly tolerance?: number;
    /**
     * Display-only triangle budget. When set on a viewport build without an
     * explicit tolerance, STEP imports adapt the tolerance from the loaded
     * shape's bounding box before the first tessellation.
     */
    readonly maxDisplayTriangles?: number;
    /** Whether to export DAGMC .h5m (default true for script builds; STEP imports default to false for fast viewport load). */
    readonly exportDagmc?: boolean;
    /** Whether to export FEM volume meshes (default true for script builds; STEP imports default to false). */
    readonly exportMesh?: boolean;
    /** Whether to export XDMF volume/facet grids alongside the FEM mesh (default true when mesh is on). */
    readonly exportXdmf?: boolean;
    /** Meshing engine: ``gmsh`` or ``netgen``. */
    readonly meshEngine?: string;
    /** Global target element size for the volume mesh. */
    readonly meshSize?: number;
    /** Minimum element size for the volume mesh. */
    readonly meshMinSize?: number;
    /** Maximum element size for the volume mesh. */
    readonly meshMaxSize?: number;
    /** Element order (1 = linear, 2 = quadratic). */
    readonly meshOrder?: number;
    /**
     * Per-region target element size overrides keyed by region-manifest volume
     * name (or selector when the entry has no name). Values are in model units;
     * an unmatched key is reported as a build warning, never applied globally.
     */
    readonly regionMeshSizes?: Readonly<Record<string, number>>;
    /**
     * Add an ``exterior`` side set over every boundary face when the region
     * manifest declares no surfaces. The FESTIM handoff passes true so the
     * facet XDMF always carries readable triangle cells.
     */
    readonly includeExteriorSideset?: boolean;
    /**
     * Length scale applied to exported mesh vertices.
     * Default 1.0 (model units are cm); use 0.01 to convert cm to m for
     * transport solvers that expect meters.
     */
    readonly lengthScale?: number;
}

/** Request to build geometry from a ``.nuke-cad`` document. */
export interface BuildDocumentRequest {
    /** Absolute path to the ``.nuke-cad`` document (carried in ``scriptPath`` for service dispatch). */
    readonly scriptPath: string;
    /** Optional output directory; defaults to the document file's directory. */
    readonly outputDirectory?: string;
    /**
     * Directory holding the ``<stem>.nuke-cache.zip`` sidecar. Defaults to the
     * document file's directory when omitted. Emitted as ``--cache-dir`` so a
     * full build primes the per-feature cache for the next partial rebuild.
     */
    readonly cacheDir?: string;
    /**
     * Whether the build may write the result-cache sidecar (default true).
     * Transient documents (ghosted feature previews in the temp directory) set
     * false so every keystroke cannot leave a multi-hundred-MB zip behind.
     */
    readonly useCache?: boolean;
    /** BRepMesh faceting tolerance. */
    readonly tolerance?: number;
    /** Whether to export DAGMC .h5m (default true). */
    readonly exportDagmc?: boolean;
    /** Whether to export FEM volume meshes (default true). */
    readonly exportMesh?: boolean;
    /** Whether to export XDMF volume/facet grids alongside the FEM mesh (default true when mesh is on). */
    readonly exportXdmf?: boolean;
    /** Meshing engine: ``gmsh`` or ``netgen``. */
    readonly meshEngine?: string;
    /** Global target element size for the volume mesh. */
    readonly meshSize?: number;
    /** Minimum element size for the volume mesh. */
    readonly meshMinSize?: number;
    /** Maximum element size for the volume mesh. */
    readonly meshMaxSize?: number;
    /** Element order (1 = linear, 2 = quadratic). */
    readonly meshOrder?: number;
    /**
     * Per-region target element size overrides keyed by region-manifest volume
     * name (or selector when the entry has no name). Values are in model units;
     * an unmatched key is reported as a build warning, never applied globally.
     */
    readonly regionMeshSizes?: Readonly<Record<string, number>>;
    /**
     * Add an ``exterior`` side set over every boundary face when the region
     * manifest declares no surfaces. The FESTIM handoff passes true so the
     * facet XDMF always carries readable triangle cells.
     */
    readonly includeExteriorSideset?: boolean;
    /**
     * Length scale applied to exported mesh vertices.
     * Default 1.0 (model units are cm); use 0.01 to convert cm to m for
     * transport solvers that expect meters.
     */
    readonly lengthScale?: number;
    /** Caller-chosen process id, so a long preview build can be cancelled before it returns. */
    readonly jobId?: string;
    /** Process timeout in seconds; the backend default applies when omitted. */
    readonly timeoutSeconds?: number;
}

/** Single volume entry in the region manifest. */
export interface RegionManifestVolume {
    readonly selector: string;
    readonly name?: string;
    readonly material?: string;
    readonly tags?: string[];
    /** Optional per-region target element size for meshing. */
    readonly meshSize?: number;
    /** Stable physical-model material UUID; never used for DAGMC naming. */
    readonly materialId?: string;
    /** Parent selector/UUID when this entry was copied from another region. */
    readonly parentId?: string;
    /** Per-body default entry inherited by selectors without an explicit entry. */
    readonly default?: boolean;
}

/** Single surface entry in the region manifest. */
export interface RegionManifestSurface {
    readonly selector: string;
    readonly name?: string;
    readonly role?: string;
    /**
     * Optional outer-side selector (`+x`, `-x`, `+y`, `-y`, `+z`, `-z`).
     * The selector then names a volume; the mesher binds that volume's outer
     * planar faces on the requested side as this surface.
     */
    readonly side?: string;
    /**
     * Optional pair of volumes sharing this internal surface.
     *
     * With `role: 'interface'`, the emitted facet tag is handed to FESTIM as an
     * `Interface` coupling the two volumes instead of a boundary surface. Each
     * entry names a region-manifest volume (its `name` or its `selector`).
     */
    readonly volumes?: readonly [string, string];
}

/** Region manifest payload. */
export interface RegionManifestData {
    readonly version: number;
    readonly volumes: RegionManifestVolume[];
    readonly surfaces: RegionManifestSurface[];
}

/** Request to rebuild only the dirty closure of a ``.nuke-cad`` document. */
export interface BuildFeaturesPartialRequest {
    /** Absolute path to the ``.nuke-cad`` document (carried in ``scriptPath`` for service dispatch). */
    readonly scriptPath: string;
    /** Feature ids to rebuild, in topological build order (see ``FeatureGraph.recomputePlan``). */
    readonly featureIds: string[];
    /** BRepMesh faceting tolerance (display tolerance when omitted). */
    readonly tolerance?: number;
    /**
     * Directory holding the ``<stem>.nuke-cache.zip`` sidecar. Defaults to the
     * document file's directory when omitted. TS owns this policy; the backend
     * only resolves the zip inside it.
     */
    readonly cacheDir?: string;
    /**
     * Maximum zip sidecar size in MB before LRU eviction. Mirrors the
     * ``nukeCad.resultCacheSizeMB`` preference; TS only threads the value
     * through — enforcement stays backend-side.
     */
    readonly sizeCapMB?: number;
    /** Whether to export XDMF volume/facet grids alongside the FEM mesh (default true when mesh is on). */
    readonly exportXdmf?: boolean;
    /**
     * Optional caller-chosen job id for cancellation via
     * {@link NukeCadBackendService.cancelJob}. The backend generates one when
     * omitted and echoes it back on the result.
     */
    readonly jobId?: string;
}

/**
 * Request a backend-side download of a sample or external source file.
 *
 * Browser-side `fetch` is subject to CORS, proxy, and content-blocker policy;
 * the Node backend uses the host network instead and writes the file directly.
 */
export interface DownloadFileRequest {
    /** HTTPS source URL (HTTP is accepted only for loopback test servers). */
    readonly url: string;
    /** Absolute destination path on the host filesystem. */
    readonly targetPath: string;
    /** Download timeout in seconds; defaults to 300. */
    readonly timeoutSeconds?: number;
}

/** Result of a backend-side download. */
export interface DownloadFileResult {
    readonly success: boolean;
    /** Absolute path written on success. */
    readonly path?: string;
    /** Number of bytes written on success. */
    readonly bytes?: number;
    readonly error?: string;
}

/** External CAD source formats accepted by import-source inspection. */
export type ImportSourceFormat = 'step' | 'iges' | 'brep';

/** Length unit an imported CAD source may declare or be overridden with. */
export type ImportSourceUnit = 'mm' | 'cm' | 'm';

/** Per-solid metadata reported by import-source inspection. */
export interface ImportSolidInfo {
    /** 1-based explorer-order index in the source file (a hint, not identity). */
    readonly index: number;
    /** STEP/IGES product name when the reader could resolve one (best effort). */
    readonly name?: string;
    /** Number of faces in the source solid. */
    readonly faceCount: number;
    /** Volume in the effective source unit (see {@link InspectImportSourceResult.effectiveUnit}). */
    readonly volume: number;
    /** Bounding-box minimum in the effective source unit. */
    readonly bboxMin: readonly number[];
    /** Bounding-box maximum in the effective source unit. */
    readonly bboxMax: readonly number[];
    /** Center of mass in the effective source unit. */
    readonly center: readonly number[];
}

/**
 * Request metadata for an external STEP/IGES/BREP source without building or
 * writing geometry artifacts.
 */
export interface InspectImportSourceRequest {
    /** Absolute path to the source file (the UI copies it into `<doc>.parts/` first). */
    readonly sourcePath: string;
    /** Override the file's declared unit (e.g. a STEP that declares mm with metre-scale numbers). */
    readonly sourceUnit?: ImportSourceUnit;
    /** Document length unit to scale to; native source numbers are kept when omitted. */
    readonly targetUnits?: ImportSourceUnit;
    /** Safety cap; the inspection fails when the source has more solids. Default 500. */
    readonly maxSolids?: number;
}

/** Result of an import-source inspection. Read-only; no artifacts are written. */
export interface InspectImportSourceResult {
    readonly success: boolean;
    readonly error?: string;
    /** Absolute path that was inspected (echoed when the backend omits it). */
    readonly sourcePath?: string;
    readonly sourceFormat?: ImportSourceFormat;
    /** Lowercase SHA-256 hex of the source bytes. */
    readonly sourceHash?: string;
    /** Source byte size; advisory freshness probe. */
    readonly sourceSize?: number;
    /** Unit declared by the source file, when it could be detected. */
    readonly fileUnit?: string;
    /** Unit the reported numbers are expressed in (override or detected unit). */
    readonly effectiveUnit?: string;
    /** Multiplier applied to native source numbers to reach the target unit. */
    readonly unitScaleFactor?: number;
    /** Human-readable note about unit detection/override, shown in the import dialog. */
    readonly unitsMessage?: string;
    readonly solidCount?: number;
    readonly solids?: readonly ImportSolidInfo[];
    readonly warnings?: readonly string[];
}

/** A grain skipped by the microstructure generator with its reason. */
export interface MicrostructureSkippedGrain {
    /** Original 0-based Voronoi seed index. */
    readonly index: number;
    /** Stable grain id (`grain_<index>`). */
    readonly id: string;
    /** Why the grain was filtered (empty, invalid, or below the area threshold). */
    readonly reason: string;
}

/** Mesh counts reported by the microstructure generator. */
export interface MicrostructureMeshSummary {
    readonly elementType: string;
    readonly facetElementType: string;
    readonly triangleCount: number;
    readonly facetCount: number;
    readonly nodeCount: number;
    readonly meshSize: number;
}

/** STEP export units for the planar microstructure geometry. */
export interface MicrostructureStepSummary {
    readonly units: string;
    readonly lengthScaleFromModel: number;
    readonly modelUnits: string;
}

/**
 * Request to generate a deterministic 2D Voronoi grain / grain-boundary
 * microstructure. All lengths are metres; omitted fields use the shared
 * defaults in `common/microstructure.ts`.
 */
export interface MicrostructureGenerateRequest {
    /** Absolute output directory (created when missing). */
    readonly outputDirectory: string;
    /** Artifact stem; defaults to `microstructure-<grainCount>g-seed<seed>`. */
    readonly name?: string;
    /** Square-domain side length in metres (default 1). */
    readonly domainSize?: number;
    /** Number of Voronoi seeds (default 12, range 2-500). */
    readonly grainCount?: number;
    /** Grain-boundary thickness in metres (default 1% of the domain). */
    readonly grainBoundaryThickness?: number;
    /** Target triangle size in metres (default min(size/100, gap)). */
    readonly meshSize?: number;
    /** Deterministic random seed (default 1). */
    readonly seed?: number;
    /** Tag the top/bottom boundaries too (default false, leaving natural zero flux). */
    readonly includeTopBottom?: boolean;
}

/** Result of a microstructure generation request. */
export interface MicrostructureGenerateResult {
    readonly success: boolean;
    readonly error?: string;
    /** Missing Python packages when the generation could not start. */
    readonly missingDependencies?: readonly string[];
    readonly warnings?: readonly string[];
    readonly name?: string;
    readonly outputDirectory?: string;
    /** Planar STEP file (millimetre header, 1000x the metre-scale model). */
    readonly stepPath?: string;
    /** gmsh mesh with the grain/grain-boundary surfaces and boundary lines. */
    readonly mshPath?: string;
    /** nuke-cad display tessellation stream. */
    readonly tessPath?: string;
    /** Volume XDMF (triangle cells tagged `grain` / `grain_boundary`). */
    readonly volumeXdmfPath?: string;
    readonly volumeH5Path?: string;
    /** Facet XDMF (line cells tagged `left` / `right`). */
    readonly facetXdmfPath?: string;
    readonly facetH5Path?: string;
    /** Version-1 region manifest (two volumes, named boundary surfaces). */
    readonly regionsPath?: string;
    /** Full report with parameters, seed, areas, tags, and per-grain selectors. */
    readonly reportPath?: string;
    /** Neutral CAD -> FESTIM mesh handoff manifest. */
    readonly handoffPath?: string;
    /** Emitted grain count after degenerate filtering. */
    readonly grainCount?: number;
    readonly requestedGrainCount?: number;
    /** Number of grain-boundary polygon parts. */
    readonly grainBoundaryCount?: number;
    readonly grainArea?: number;
    readonly grainBoundaryArea?: number;
    readonly skippedGrains?: readonly MicrostructureSkippedGrain[];
    /** Volume tag name -> 1-based id (`grain`, `grain_boundary`). */
    readonly volumeTags?: Readonly<Record<string, number>>;
    /** Facet tag name -> 1-based id (`left`, `right`, optional top/bottom). */
    readonly facetTags?: Readonly<Record<string, number>>;
    readonly mesh?: MicrostructureMeshSummary;
    readonly step?: MicrostructureStepSummary;
}

/** Backend service exposed via JSON-RPC. */
export interface NukeCadBackendService {
    /**
     * Build/update geometry from a script and return artifact paths + metadata.
     */
    buildGeometry(request: GeometryBuildRequest): Promise<GeometryBuildResult>;

    /**
     * Build/update geometry from a ``.nuke-cad`` document.
     *
     * The request's ``scriptPath`` carries the absolute path to the document;
     * this keeps the service dispatch identical to ``buildGeometry`` while the
     * backend passes ``--from-document`` to the geometry service.
     */
    buildDocument(request: BuildDocumentRequest): Promise<GeometryBuildResult>;

    /**
     * Report whether host bubblewrap/user-namespace support allows sandboxed
     * script builds. Never falls back to an unsandboxed execution path.
     */
    getScriptSandboxStatus(): Promise<ScriptSandboxStatus>;

    /**
     * Build a user-authored ``.py`` script inside bubblewrap.
     *
     * The script file is bound read-only; the workspace root is not mounted and
     * no host environment variables are forwarded. Only the private output
     * directory is writable. DAGMC and FEM mesh export are unavailable.
     */
    buildSandboxedScript(request: SandboxedScriptBuildRequest): Promise<SandboxedScriptBuildResult>;

    /**
     * Rebuild only ``featureIds`` of a ``.nuke-cad`` document against the
     * result-cache sidecar in ``cacheDir``.
     *
     * The backend loads cached input shapes for clean predecessors from the
     * zip, executes only the dirty features, writes back fresh blobs, and
     * returns the unified tessellation as a {@link GeometryBuildResult}.
     * Callers compute the id list with ``FeatureGraph.markDirty`` +
     * ``recomputePlan``; the backend owns topo order within the closure.
     */
    buildFeaturesPartial(request: BuildFeaturesPartialRequest): Promise<GeometryBuildResult>;

    /**
     * Build a drawing sheet of a ``.nuke-cad`` document (exact HLR linework,
     * section/detail views, associative dimensions, SVG + DXF).
     *
     * Dirty drawing state triggers this RPC, never a full geometry rebuild.
     * The request's ``scriptPath`` carries the absolute document path and
     * ``sheetId`` selects the sheet; the backend runs ``geometry_service.py
     * --from-drawing``.
     */
    buildDrawing(request: DrawingBuildRequest): Promise<DrawingBuildResult>;

    /**
     * Inspect an external STEP/IGES/BREP source without building it.
     *
     * Returns the source hash/size/units plus the explorer-order solids (index,
     * name, face count, volume, bbox, center) for the import dialog. The
     * backend runs ``geometry_service.py <source> --inspect-import`` and writes
     * no STEP/tessellation/DAGMC artifacts.
     */
    inspectImportSource(request: InspectImportSourceRequest): Promise<InspectImportSourceResult>;

    /**
     * Set up and optionally run a CalculiX FEM analysis from a gmsh mesh.
     */
    runFem(request: FemRunRequest): Promise<FemRunResult>;

    /**
     * Return the built-in FEM material database.
     */
    listFemMaterials(): Promise<FemMaterial[]>;

    /**
     * Run a generic declarative job through the nuke-cad run-layer.
     */
    runJob(request: JobRunRequest): Promise<JobRunResult>;

    /**
     * Cancel a running job started via {@link runFem} or {@link runJob}.
     *
     * Stop contract for the panels: pass a `jobId` on the request (or read the
     * one echoed back on the result) and call this RPC with it. The backend
     * kills the job's whole process tree (ccx, gmsh, ...) and the pending call
     * resolves with `success: false` and a cancellation error.
     *
     * @param jobId - The job id from the request/result
     * @returns Whether a running job with that id was found and signalled
     */
    cancelJob(jobId: string): Promise<boolean>;

    /**
     * Scaffold a new OpenFOAM case directory.
     */
    buildFoamCase(request: FoamCaseRequest): Promise<FoamCaseResult>;

    /**
     * Export per-solid STL files from a STEP file for OpenFOAM patch geometry.
     */
    exportFoamStl(request: FoamStlExportRequest): Promise<FoamStlExportResult>;

    /**
     * Return the built-in set of OpenFOAM solver templates.
     */
    listFoamSolvers(): Promise<string[]>;

    /**
     * Download a remote sample/source file through the backend network and
     * write it to `targetPath`. The backend creates parent directories and
     * writes via a temporary file so a failed transfer never leaves a partial
     * destination.
     */
    downloadFile(request: DownloadFileRequest): Promise<DownloadFileResult>;

    /**
     * Generate a deterministic 2D Voronoi grain / grain-boundary microstructure.
     *
     * The backend runs `python/microstructure_service.py --request` in the
     * selected Python environment. Missing scipy/shapely/gmsh/meshio/h5py
     * dependencies return a structured error; no partial artifacts are
     * reported as success.
     */
    generateMicrostructure(request: MicrostructureGenerateRequest): Promise<MicrostructureGenerateResult>;

    /**
     * Check whether the active Python environment has the CAD toolchain.
     * `missing` lists absent required packages; `missingOptional` lists absent
     * optional packages (missing optionals never block `ready`).
     */
    checkCadEnvironment(): Promise<{ readonly ready: boolean; readonly missing: string[]; readonly missingOptional: string[] }>;
}
