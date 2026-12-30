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

/**
 * CAD viewport widget.
 *
 * Renders the tessellated B-rep using three.js. Face/solid picking updates the
 * shared selection state; selecting a manifest row will highlight the matching
 * geometry. The scene is rebuilt only when the tessellation changes and is
 * rendered on demand (orbit, selection, resize, theme change), never in a
 * perpetual animation loop.
 *
 * Sketch mode is integrated as an overlay on top of the viewport. Entering
 * sketch mode switches to an orthographic camera on the selected datum plane,
 * hides the 3D model, and routes pointer events to the sketch controller.
 *
 * @module nuke-cad/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { injectable, inject, postConstruct } from '@theia/core/shared/inversify';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { ApplicationShell, Message, WidgetManager } from '@theia/core/lib/browser';
import { MessageService } from '@theia/core/lib/common/message-service';
import { CommandRegistry, CommandService } from '@theia/core/lib/common/command';
import { Disposable } from '@theia/core/lib/common/disposable';
import { ThemeService } from '@theia/core/lib/browser/theming';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { FileDialogService } from '@theia/filesystem/lib/browser/file-dialog';
import { URI } from '@theia/core/lib/common/uri';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { MonacoWorkspace } from '@theia/monaco/lib/browser/monaco-workspace';
import { MonacoEditorModel } from '@theia/monaco/lib/browser/monaco-editor-model';
import * as path from 'path';
import * as THREE from 'three';

import {
    NukeCadBackendService,
    GeometryBuildResult,
    type InspectImportSourceRequest,
    type InspectImportSourceResult,
    type RegionManifestVolume
} from '../../../common/nuke-cad-protocol';
import type { FestimMeshQualityAssessment } from '../../../common/festim-mesh-quality';
import { NUKE_FESTIM_MESH_HANDOFF_COMMAND, type NukeCadMeshHandoff } from 'nuke-core/lib/common';
import { NukeCadStateManager, CadModel, CadSelection, sandboxedGeometryResult } from '../../state/nuke-cad-state-manager';
import { resolveIsolationTargetIds, type IsolationStatusDescriptor, type IsolationTargetSolid } from '../../state/solid-isolation';
import { CadFeatureTreeWidget } from '../feature-tree/feature-tree-widget';
import { SelectionActionBar } from './selection-action-bar';
import {
    buildSelectionActions,
    createBoxSelectionActionAnchor,
    createPointerSelectionActionAnchor,
    recheckSelectionActionAvailability,
    type SelectionActionAnchor,
    type SelectionActionDescriptor,
    type SelectionActionGeometryTarget,
    type SelectionActionModelInput,
    type SelectionActionSectionState
} from './selection-actions-model';
import {
    featureEditorPrefillFromContext,
    sketchOnFacePrefillFromContext,
    type FeatureEditorPrefill,
    type SketchOnFacePrefill
} from './selection-action-context';
import { stampReferenceResults, type RepairPreviewProvenance } from '../../geometry/repair-preview';
import type { RepairPreviewRequest } from '../feature-tree/repair-preview-model';
import { RecoveryService, type RecoveryServiceStatus, type RecoveryWorkspace } from '../../document/recovery-service';
import type { RecoveryDraftDescriptor } from '../../document/recovery-model';
import { RecoveryDraftList, RecoveryPurgeDialog } from './recovery-drafts-ui';
import { FestimMeshExportService, type FestimMeshExportOptions } from '../../mesh/festim-mesh-export-service';
import { buildSolidSummaries } from '../outline-panel/solid-summaries';
import { addSolidsToSelection, selectionSolidIds, toggleSolidSelection } from '../outline-panel/outline-interactions';
import { NukeCadCommands } from '../../commands';
import { LoadingAnimations } from 'nuke-essentials/lib/theme/browser/components/loading-spinner';
import { NukeDialog, NukeLoadingOverlay, type NukeAskAiActionLike } from 'nuke-essentials/lib/theme/browser/components';
import { ViewBadge, ViewerNavBar, ViewCube } from 'nuke-essentials/lib/theme/browser/components';
import type { ViewCubeHandle, ViewerNavAction } from 'nuke-essentials/lib/theme/browser/components';
import { NukeCadAskAiService } from '../../capabilities/nuke-cad-ask-ai-service';
import { NukeCadUiContextService } from '../../capabilities/nuke-cad-ui-context-service';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components/tooltip';
import { SketchModeController } from '../../sketch/sketch-mode-controller';
import { SKETCH_TOOL_SHORTCUTS } from '../../sketch/sketch-session';
import {
    defaultSketchViewSize,
    intersectRayPlane,
    pixelRadiusToModelUnits,
    sketchToWorld,
    worldToSketch,
    type DatumKind
} from '../../sketch/sketch-math';
import { createSnapConfig, snap } from '../../sketch/snap';
import { ensureNukeCadExtension } from './cad-save-path';
import { documentRelativeAssemblyPart, importedPartStorage, projectPartPath } from './cad-import-path';
import { CadSketchOverlay, type DatumDraft } from './cad-sketch-overlay';
import { DocumentTemplatePicker } from './document-template-picker';
import { DocumentReplaceDialog, hasLiveModelingSession, type DocumentReplacePromptState } from './document-replace-dialog';
import { FirstSolidDocument, firstSolidStep } from './first-solid-guide';
import { CadDocumentStore, createSketchId, computeDependsOn, getAssemblySection, uniqueFeatureId } from '../../document/cad-document-store';
import type { DocumentMutationResult } from '../../document/cad-document-store';
import { CadDocumentSaveService, type CadDocumentSaveResult } from '../../document/cad-document-save-service';
import { CadDocumentReplacementCoordinator, decideSameFileOpen, prepareNativeDocument } from '../../document/document-replacement';
import { RecentModelsService } from '../../document/recent-models-service';
import { RepeatTargetState, type RepeatTarget } from '../../repeat-target';
import {
    canonicalRecentModelUri,
    recentModelFileName,
    recentModelFormat,
    recentModelFormatLabel,
    recentModelParentPath,
    type RecentModelEntry
} from '../../document/recent-models';
import {
    MemoryResultCache,
    PartialRebuildTracker,
    RESULT_CACHE_BUILDER_VERSION,
    RESULT_CACHE_OCP_UNKNOWN,
    allFeatureIds,
    cacheKeyForDocument,
    checkOpenFastPath,
    computeResultCacheKeys,
    featuresConsumingSketch,
    partialCacheDirForDocument,
    planDirtyRebuild,
    shouldUsePartialPlan
} from '../../document/cad-document-store';
import { NukeCadPreferences } from '../../nuke-cad-preferences';
import { CAD_COMMAND_IDS, featureCreationRequiresSketch } from '../../cad-command-registry';
import { PreferenceScope, PreferenceService } from '@theia/core/lib/common/preferences';
import { QuickInputService } from '@theia/core/lib/browser/quick-input';
import { DOCUMENT_TEMPLATES } from '../../../common/document-templates';
import {
    COMPONENT_TEMPLATES,
    getComponentTemplate,
    instantiateComponentTemplate,
    type ComponentTemplate
} from '../../../common/component-templates';
import { SAMPLE_PROJECTS, createSampleDocument, getSampleProject, type SampleProject } from '../../../common/sample-projects';
import {
    W7X_GEOMETRY_ASSET,
    W7X_IMPORT_MAX_SOLIDS,
    mapW7xBodyIds,
    mapW7xPlanToImports,
    mapW7xPlanToInstances,
    planW7xGenerator,
    validateW7xInspection
} from '../../../common/w7x-generator';
import {
    W7X_STUDY_MODULE_COUNTS,
    planW7xCoilStudy,
    type W7xCoilStudy,
    type W7xCoilStudyReport,
    type W7xStudyModuleCount
} from '../../../common/w7x-study';
import {
    W7X_SHAPE_BODY_COUNT,
    W7X_SHAPE_DEFAULT_NAME,
    W7X_SHAPE_INSTANCE_COUNT,
    createW7xShapeStudyDocument,
    type W7xShapeStudyConfig
} from '../../../common/w7x-shape-study';
import {
    validateNukeCadDocument,
    type SketchDef,
    type FeatureDef,
    type FeatureType,
    type FeatureParams,
    type CurvePoint,
    type NukeCadDocument,
    type BodyAppearance,
    type DocumentUnits,
    type ImportSourceFormat
} from '../../../common/cad-document';
import { type EdgeFingerprint, type FaceFingerprint, type TopologyRef } from '../../../common/topology-refs';
import {
    FaceHighlighter,
    type FacePickCandidate,
    type FacePickHit,
    buildTopologyRef,
    pointerToNdc,
    projectHitToFaceUv,
    raycastFace,
    raycastFaceCandidates
} from './face-picker';
import { cadViewportColors, resolveViewportBackground, type ViewportBackgroundStyle } from './viewport-colors';
import { applyNavigationStyle, type NavigationStyle } from './navigation-styles';
import { frameBoundsForCamera } from '../../viewer-core/camera-framing';
import { CameraHistory, type CameraPose } from '../../viewer-core/camera-history';
import {
    EdgeHighlighter,
    type EdgePickHit,
    buildEdgeLine,
    buildEdgeTopologyRef,
    raycastEdge,
    raycastLine,
    cancelDrawingDimensionPick,
    drawingDimensionTargetsNeeded,
    getDrawingDimensionPickRequest,
    onDrawingDimensionPickRequest,
    publishDrawingDimensionEdgeHit,
    type DrawingDimensionPickRequest
} from './edge-picker';
import { type DressUpPickMode, dressUpPickRequest } from './dress-up-pick';
import { type BooleanToolPickMode, booleanToolPickRequest, resolveBooleanToolPick } from './boolean-pick';
import { expandTangentEdgeChain } from './tangent-edge-chain';
import {
    DEFAULT_GHOST_OPACITY,
    GHOST_OPACITY_MAX,
    GHOST_OPACITY_MIN,
    GHOST_OPACITY_STEP,
    SHADING_MODES,
    clampGhostOpacity,
    meshShadingFlags,
    type ShadingMode
} from './shading-modes';
import {
    DEFAULT_SECTION_FRACTION,
    SECTION_AXES,
    clampSectionFraction,
    sectionStatusLabel,
    type SectionAxis,
    type SectionState
} from './section-plane';
import {
    RetainedBoundsCache,
    classifySectionBounds,
    retainedPolylineBounds,
    clipSectionSegment,
    createRetainedSegment,
    createSectionHitFilter,
    isPointRetained,
    retainedMeshBounds,
    sectionClipFromState,
    sectionClipKey,
    type SectionClip,
    type SectionHitFilter
} from './section-geometry';
import {
    DimensionHandleSession,
    dimensionHandleGeometry,
    dimensionHandleIdentityOf,
    dimensionHandleViewDisabledReason,
    isDimensionHandleIdentityCurrent,
    projectDimensionWorldPoint,
    type DimensionHandleCamera,
    type DimensionHandleDescriptor,
    type DimensionHandleIdentity,
    type DimensionHandlePointer,
    type ValidDimensionHandleDescriptor
} from './dimension-handle';
import {
    MEASURE_CLEAR_NOTE,
    createMeasureAngle,
    createMeasureRadius,
    createMeasureSegment,
    formatMeasureAngle,
    formatMeasureDistance,
    formatMeasureRadius,
    formatMeasurementValue,
    isMeasureAngle,
    isMeasureRadius,
    isMeasureSegment,
    layoutMeasureLabels,
    clampMeasureLabel,
    measureAngle,
    measureDistance,
    nextMeasureId,
    projectMeasurePoint,
    restoreSavedMeasurements,
    toSavedMeasurement,
    type Measurement,
    type MeasurementDecimals,
    type MeasureAngle,
    type MeasureKind,
    type MeasureLabelCandidate,
    type MeasurePoint3D,
    type MeasureRadius,
    type MeasureSegment,
    type MeasureToolMode,
    type MeasureViewState
} from './measure-tool';
import { edgeRadius } from './radius-fit';
import {
    clampExplodeFactor,
    planGroupedExplodeOffsets,
    collectExplodeGroups,
    explodeDirectionLabel,
    normalizeExplodeDirection,
    sameExplodeDirection,
    type ExplodeDirection,
    type ExplodePoint3D
} from './explode-view';
import {
    EXPLODE_MEASURE_PIN_DISABLED_REASON,
    EXPLODE_MEASURE_WARNING,
    EXPLODE_MEASURE_VIEW_CHANGED_TEXT,
    canPinMeasurement,
    classifyMeasurementExplode,
    explodeMeasureTransition,
    explodeMeasureWarningVisible,
    isExplodedFactor,
    isMeasurementAnnotationVisible,
    normalizeExplodeFactor,
    withAssembledCaptures,
    withExplodeCapture,
    withoutExplodeCapture,
    type ExplodeCaptureFactors
} from './explode-measure';
import {
    SELECTION_FILTER_MODES,
    allowsBoxSelection,
    createSelectionDetail,
    decideSelectionClick,
    decideSelectionEscape,
    groupBodySelectionSolidIds,
    hasTessellationVertexData,
    pickBestSelectionCandidate,
    selectionCandidateTieBreakId,
    selectionDetailStatusLabel,
    selectionModeAvailability,
    type SelectionClickHit,
    type SelectionDetail,
    type SelectionFilterMode
} from './selection-filter';
import { visibleCurveIds, type CurvePathUser } from './curve-visibility';
import { computeClipPlanes } from './clip-planes';
import { headerRegionTarget, useDraggablePanel } from './draggable-panel';
import {
    buildFeaturePreviewDocument,
    classifyFeaturePreviewError,
    publishFeaturePreviewResult,
    resolveCurvePick,
    type FeaturePreviewRequest
} from './sweep-pipe';
import {
    assemblyConnectorTriads,
    connectorFrameInAssembly,
    instanceSolidIds,
    resolveConnectorPick,
    solveAssemblyTransforms,
    type ConnectorTriad
} from './assembly-view';
import { MateDialog, type MateDraft } from './mate-dialog';
import { BodyAppearanceDialog, type BodyAppearanceTarget } from './body-appearance-dialog';
import { ImportBodyDialog } from './import-body-dialog';
import {
    DEFAULT_FESTIM_MESH_OPTIONS,
    FestimMeshOptionsDialog,
    FestimMeshQualityDialog,
    type FestimMeshOptions
} from './mesh-for-festim-dialog';
import { W7xDesignStudyBanner, W7xStudyDialog } from './w7x-study-dialog';
import { W7xShapeStudyDialog } from './w7x-shape-study-dialog';
import { type W7xStudyReportSet } from './w7x-study-model';
import {
    defaultImportBodyLabel,
    importSourceBaseName,
    inferImportSourceFormat,
    planImportBodies,
    type ImportBodyChoice
} from './import-body';
import {
    BODY_APPEARANCE_DEFAULT_COLOR,
    BODY_APPEARANCE_DEFAULT_OPACITY,
    normalizeAppearancePresets,
    resolveBodyDisplayAppearance,
    type AppearancePreset
} from './body-appearance';
import { AssemblyInstanceList } from './assembly-instance-list';
import { NukeCadGhostPreviewService, type NukeCadGhostPreviewState } from '../../preview/nuke-cad-ghost-preview-service';
import { faceReuseKey, planFaceReuse, type ParsedTessCurve, type ParsedTessData } from './tess-reuse';
import { parseTessellationAsync } from './tess-parse-client';
import { NukeContextAction, NukeContextActionRegistry } from 'nuke-core/lib/common/nuke-context-action-protocol';
import { attributeBodyToFeature, buildViewportContextMenu, openContextMenu, openViewportContextMenu } from './viewport-context-menu';
import { buildSketchContextMenu, type SketchContextMenuAction } from './sketch-context-menu';
import { sketchContextTargets } from './sketch-constraint-suggestions';
import { buildFailures, type BuildFailure } from './build-failures';
import { buildSelectOtherRows, openSelectOtherMenu } from './select-other-menu';
import './cad-viewport.css';
import './cad-icons.css';

/** Tessellation payload in its transfer-friendly parsed form (typed arrays). */
type TessData = ParsedTessData;

/** Camera pose captured by a saved named view (world-space `[x, y, z]` tuples). */
export interface CadCameraState {
    readonly position: CurvePoint;
    readonly target: CurvePoint;
    readonly up: CurvePoint;
}

/** Imperative camera access the mounted scene hands back to the widget. */
export interface CadCameraApi {
    readonly getCameraState: () => CadCameraState;
    readonly setCameraState: (state: CadCameraState) => void;
    /** Recall a saved named view while pushing the current pose onto Previous View history. */
    readonly recallCameraState?: (state: CadCameraState) => void;
}

function isFiniteCameraVector(value: unknown): value is CurvePoint {
    return Array.isArray(value) && value.length === 3 && value.every((v) => typeof v === 'number' && Number.isFinite(v));
}

/**
 * Pending “Import CAD as Body…” dialog state. The source was already copied
 * and inspected; the dialog choice is committed on confirm so cancelling never
 * mutates the document.
 */
interface ImportBodyDialogState {
    readonly inspection: InspectImportSourceResult;
    /** Absolute path that inspection and confirm-time re-inspection read. */
    readonly sourcePath: string;
    /** Document-relative path stored on the import feature. */
    readonly relativeSourcePath: string;
    /** Default body label (source file stem). */
    readonly sourceLabel: string;
    /** Document units at flow start; undefined for a unitless document. */
    readonly documentUnits?: DocumentUnits;
    /** Confirmed save path backing the document. */
    readonly targetUri: URI;
    /** True when no document existed and one must be created on confirm. */
    readonly createDocument: boolean;
}

/**
 * Pending “Mesh for FESTIM” options dialog: the manifest volumes offered for
 * per-volume refinement plus the document unit shown in every size field.
 */
interface FestimMeshOptionsDialogState {
    readonly volumes: readonly RegionManifestVolume[];
    readonly documentUnits?: DocumentUnits;
    /** Session defaults from the previous mesh run. */
    readonly initial: FestimMeshOptions;
}

/**
 * Pending mesh-quality review after a successful FESTIM export build.
 *
 * `handoff` is absent for a zero-element mesh: the dialog still shows the
 * counts so the failure is diagnosable, but no action hands it to FESTIM.
 */
interface FestimMeshQualityDialogState {
    readonly assessment: FestimMeshQualityAssessment;
    readonly documentUnits?: DocumentUnits;
    readonly handoff?: NukeCadMeshHandoff;
    readonly result?: GeometryBuildResult;
    readonly sourcePath?: string;
    /** Non-fatal build warnings, including unmatched per-region refinement. */
    readonly warnings?: readonly string[];
}

/** Save-dialog defaults for the valid-only W7-X generator. */
const W7X_GENERATOR_DIALOG_TITLE = 'Save W7-X Generator';
const W7X_GENERATOR_DEFAULT_NAME = 'w7x-generator.nuke-cad';
/** Loading text kept stable while the 15-body / 55-instance project builds. */
const W7X_GENERATOR_LOADING_MESSAGE = 'Building W7-X generator (55 instances)…';
/** Expected imported-body count for the committed reference asset. */
const W7X_GENERATOR_BODY_COUNT = W7X_GEOMETRY_ASSET.coilShapes.length + W7X_GEOMETRY_ASSET.shells.length;
/** Expected placed-instance count for the committed reference asset. */
const W7X_GENERATOR_INSTANCE_COUNT =
    W7X_GEOMETRY_ASSET.coilShapes.length * W7X_GEOMETRY_ASSET.moduleCount + W7X_GEOMETRY_ASSET.shells.length;

/** Save-dialog defaults for the experimental W7-X coil-count study. */
const W7X_STUDY_DIALOG_TITLE = 'Save W7-X Coil Study';
const W7X_STUDY_DEFAULT_NAME = 'w7x-coil-study.nuke-cad';
/** The study reuses the generator's fifteen imported source bodies. */
const W7X_STUDY_BODY_COUNT = W7X_GENERATOR_BODY_COUNT;
/** Loading text for the study inspection pass. */
const W7X_STUDY_INSPECTING_MESSAGE = 'Inspecting W7-X coil-study source…';

/** Save-dialog defaults for the self-contained native coil shape study. */
const W7X_SHAPE_STUDY_DIALOG_TITLE = 'Save W7-X Coil Shape Study';
const W7X_SHAPE_STUDY_DEFAULT_NAME = 'w7x-coil-shape-study.nuke-cad';
const W7X_SHAPE_STUDY_LOADING_MESSAGE = 'Building W7-X coil shape study (50 native coils)…';

/**
 * Pending “Create W7-X Coil Study” dialog state. The STEP has already been
 * copied and validated against the pinned reference; the study is committed
 * only after the user confirms a module count.
 */
interface W7xStudyDialogState {
    /** Confirmed save path backing the study document. */
    readonly targetUri: URI;
    /** Absolute copied source path; confirmation re-inspects are not needed. */
    readonly sourcePath: string;
    /** Document-relative path stored on every import feature. */
    readonly relativeSourcePath: string;
    readonly sourceHash: string;
    readonly sourceSize: number;
    readonly sourceFormat?: ImportSourceFormat;
    /** Copied source basename shown in the dialog subtitle. */
    readonly sourceLabel: string;
    /** Committed measured reports for 4/5/6 modules. */
    readonly reports: W7xStudyReportSet;
}

/**
 * Pending “Create W7-X Coil Shape Study” dialog state: only the confirmed
 * destination exists, because the shape-study document is planned entirely
 * from committed metadata after the user confirms the section parameters.
 */
interface W7xShapeStudyDialogState {
    readonly targetUri: URI;
}

/**
 * Lightweight stage timings behind a localStorage flag: set
 * `localStorage['nuke-cad-profile'] = '1'` to log file-read/parse/buildModel
 * splits for the tessellation load path. Off by default — no committed noise.
 */
const PROFILE_TESSELLATION_LOAD = typeof localStorage !== 'undefined' && localStorage.getItem('nuke-cad-profile') === '1';

/**
 * One shared lazy chunk for the viewport controller. Warming it at module load
 * makes reopening the viewport and immediately asking for a sketch setup much
 * faster than paying the cold dynamic import then.
 */
const orbitControlsPromise: Promise<{ OrbitControls: new (...args: any[]) => any }> =
    import('three/examples/jsm/controls/OrbitControls.js').catch((error) => {
        console.warn('[CAD] OrbitControls preload failed:', error);
        throw error;
    });
function loadOrbitControls(): Promise<{ OrbitControls: new (...args: any[]) => any }> {
    return orbitControlsPromise;
}

@injectable()
export class CadViewportWidget extends ReactWidget {
    static readonly ID = 'nuke-cad-viewport-widget';
    static readonly LABEL = 'CAD Viewport';

    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(CommandService)
    protected readonly commandService: CommandService;

    @inject(CommandRegistry)
    protected readonly commandRegistry: CommandRegistry;

    @inject(NukeCadStateManager)
    protected readonly stateManager: NukeCadStateManager;

    @inject(ThemeService)
    protected readonly themeService: ThemeService;

    @inject(FileService)
    protected readonly fileService: FileService;

    @inject(FileDialogService)
    protected readonly fileDialogService: FileDialogService;

    /**
     * Theia's file dialogs resolve their root through the workspace. Waiting
     * for it prevents an early sample/import click from silently returning
     * `undefined` while the workspace is still initializing.
     */
    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(NukeCadBackendService)
    protected readonly backendService: NukeCadBackendService;

    @inject(CadDocumentStore)
    protected readonly documentStore: CadDocumentStore;

    @inject(CadDocumentSaveService)
    protected readonly documentSaveService: CadDocumentSaveService;

    @inject(RecoveryService)
    protected readonly recoveryService: RecoveryService;

    @inject(RecentModelsService)
    protected readonly recentModelsService: RecentModelsService;

    @inject(FestimMeshExportService)
    protected readonly festimMeshExportService: FestimMeshExportService;

    @inject(NukeCadGhostPreviewService)
    protected readonly ghostPreviewService: NukeCadGhostPreviewService;

    @inject(MonacoWorkspace)
    protected readonly monacoWorkspace: MonacoWorkspace;

    @inject(WidgetManager)
    protected readonly widgetManager: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(NukeCadPreferences)
    protected readonly preferences: NukeCadPreferences;

    @inject(PreferenceService)
    protected readonly preferenceService: PreferenceService;

    @inject(QuickInputService)
    protected readonly quickInput: QuickInputService;

    @inject(NukeContextActionRegistry)
    protected readonly contextActions: NukeContextActionRegistry;

    @inject(NukeCadUiContextService)
    protected readonly uiContext: NukeCadUiContextService;

    @inject(NukeCadAskAiService)
    protected readonly askAiService: NukeCadAskAiService;

    private tessData?: TessData;
    private loading = false;
    private loadingMessage = 'Loading CAD model...';
    private buildError?: string;
    private failedFeatures?: FailedFeatures;
    /** Neutral prompt actions resolved for the document toolbar. */
    private askAiActions: readonly NukeAskAiActionLike[] = [];
    /** Drops late prompt-action resolutions after a newer context change. */
    private askAiGeneration = 0;
    /** Non-fatal warnings from the last build (e.g. cross-body overlap). */
    private buildWarnings: string[] = [];
    /** Monotonically increasing token; stale tessellation loads are dropped. */
    private tessLoadToken = 0;
    /** True between starting a tessellation load and its token-guarded completion. */
    private tessLoadInFlight = false;
    /** Path of the tessellation currently rendered; used to skip redundant reloads. */
    private loadedTessPath?: string;
    private saveRebuildTimer?: ReturnType<typeof setTimeout>;
    /** In-flight rebuild promise; new edits queue exactly one follow-up rebuild. */
    private rebuildPromise?: Promise<void>;
    /** True when an edit arrived while a rebuild was in-flight. */
    private rebuildPending = false;
    /**
     * True when document edits arrived while manual-rebuild mode skipped the
     * automatic rebuild. Cleared on a successful rebuild and on fresh
     * document open; never set in auto mode.
     */
    private buildStale = false;
    /**
     * True while the “sketch saved in memory” prompt asks whether to save an
     * unsaved document before building. The prompt is hidden while the native
     * save dialog is open and reopened when that dialog is cancelled.
     */
    private sketchSavePromptOpen = false;
    /** Feature ids to rebuild after the prompt's save succeeds. */
    private pendingSketchRebuildIds?: readonly string[];
    /** Invalidates a pending prompt save when the document is replaced or closed. */
    private sketchSavePromptGeneration = 0;
    /** One warning per unsaved document when the user defers the rebuild. */
    private unsavedSketchWarningShown = false;
    /** In-session result cache (memory-backed; untitled docs never touch the zip). */
    private readonly resultCache = new MemoryResultCache();
    /** Edit → plan → partial-RPC lifecycle tracker (progress/cancel/error states). */
    private readonly rebuildTracker = new PartialRebuildTracker();
    /** Monotonically increasing token; superseded/cancelled rebuilds drop their results. */
    private rebuildToken = 0;
    /** Invalidates the attach-time restore when a new document is created. */
    private viewportGeneration = 0;
    /** Supersedes in-flight document opens so a slower read cannot win. */
    private documentOpenGeneration = 0;
    /** Job id of the in-flight partial rebuild, for cancellation. */
    private pendingPartialJobId?: string;
    private partialJobCounter = 0;
    /** One fallback warning per viewport instance, not per rebuild. */
    private partialFallbackWarned = false;
    /** Inline failure for the last recent-model activation (missing/inaccessible file). */
    private recentOpenError?: { readonly uri: string; readonly message: string };
    /** The welcome row that owns the current open, from resolution through installation. */
    private openingRecentUri?: string;
    /** Window-local last successful creation target (never persisted, no arguments). */
    private readonly repeatTargetState = new RepeatTargetState();
    /** Guarded replacement coordinator for prepares/installs and lifecycle events. */
    private replacementCoordinatorValue: CadDocumentReplacementCoordinator | undefined;
    /** Feature Tree companion panel for repair preview host/invalidation. */
    private featureTreePanel?: CadFeatureTreeWidget;
    /** Accepted build provenance for reference repair preview mapping. */
    private repairPreviewProvenance?: RepairPreviewProvenance;
    private pendingRepairProvenance?: RepairPreviewProvenance;
    private repairPreviewBuildCounter = 0;
    private repairPreviewMeshCounter = 0;
    /** Transient repair candidate highlight passed to the scene overlay. */
    private repairPreviewRequest?: RepairPreviewRequest;
    /** Current viewport section state mirrored for repair visibility checks. */
    private currentSectionState?: SectionState;
    /** One-shot selection-action prefill for the next Fillet/Chamfer editor. */
    private featureEditorPrefill?: FeatureEditorPrefill;
    private recoveryDrafts: readonly RecoveryDraftDescriptor[] = [];
    private recoveryInvalidCount = 0;
    private recoveryStatus?: RecoveryServiceStatus;
    private recoveryBusy = false;
    private recoveryDialogOpen = false;
    private recoveryPurgePrompt?: { readonly storedDraftCount: number };
    private recoveryPurgeBusy = false;
    private recoveryConfirmDiscard?: RecoveryDraftDescriptor;
    private recoveryConfirmClear = false;
    private recoveryNotifiedKey?: string;
    private recoveryWelcomeHidden = false;
    private recoveryWelcomeHiddenKey?: string;
    private unregisterRecoverySketch?: () => void;
    private restoredRecoveryDraft?: { readonly descriptor: RecoveryDraftDescriptor; readonly documentJson: string };
    /** Active save/live-session confirmation shown before a model switch. */
    private replacePrompt?: DocumentReplacePromptState;
    private replacePromptResolve?: (proceed: boolean) => void;
    private replacePromptPreviousFocus?: HTMLElement;

    /** True while the datum picker is waiting for the user to choose a plane. */
    sketchSetupVisible = false;
    /** True while the sketch solver is loading (Start Sketch clicked, session not active yet). */
    sketchEntering = false;
    /** True while a feature creation dialog is open. */
    featureCreationType?: FeatureType;
    /** Body preselected as the dialog target, resolved from the viewport selection on open. */
    featureCreationBodyId?: string;
    /** Id of the feature being edited, when the dialog is in edit mode. */
    editingFeatureId?: string;
    private sketchController?: SketchModeController;
    private sketchCamera?: THREE.PerspectiveCamera;
    /** Camera get/set pair published by the mounted scene (named views). */
    private cameraApi?: CadCameraApi;
    /** Id of the sketch being edited, or undefined for a new sketch. */
    private editingSketchId?: string;
    /** Active face-pick mode, if any. */
    private facePickMode?: 'sketchDatum' | 'externalGeometry';
    /** Offset to apply when creating a face datum. */
    private facePickOffset = 0;
    /** Feature id used for external-geometry references (the producing feature). */
    private facePickFeatureId?: string;
    /** Active dress-up pick mode and the callback that receives the next pick. */
    private dressUpPickMode?: DressUpPickMode;
    private dressUpPickCallback?: (ref: TopologyRef) => void;
    /** Active hole face-pick mode and the callback that receives the picked face. */
    private holePickMode?: { callback: (ref: TopologyRef, uv: [number, number]) => void };
    /** Active curve-pick mode and the callback that receives the picked curve id. */
    private curvePickMode?: { callback: (curveId: string) => void };
    /**
     * Active boolean tool-body pick mode and the callback that receives each
     * picked body id. Unlike single-pick modes it stays active across clicks
     * (each click toggles one tool body) until cancel; the dialog owns the
     * resulting list.
     */
    private booleanToolPickMode?: BooleanToolPickMode;
    private booleanToolPickCallback?: (bodyId: string) => void;
    /**
     * Active drawing-dimension edge-pick mode, driven by the Drawing Sheet
     * widget through the `edge-picker` broker (not by a local dialog):
     * `kind` selects the banner text and target count, `picked` feeds the
     * banner progress. The mode stays active across picks (distance needs
     * two) until the sheet commits the dimension or either side cancels.
     */
    private drawingDimensionPickMode?: { kind: DrawingDimensionPickRequest['kind']; picked: number };
    /**
     * Active connector-pick mode for the mate dialog: which side (A/B) the
     * next viewport click feeds. Mirrors the dress-up pick pattern (banner +
     * Cancel, hover triad highlight, right-click/Escape cancel, guarded by
     * `resolveConnectorPick` against deleted instances).
     */
    private connectorPickMode?: { side: 'A' | 'B' };
    /** Connector ids picked in the viewport for the open mate dialog. */
    private mateConnectorA?: string;
    private mateConnectorB?: string;
    /** True while the mate creation dialog is open. */
    private mateDialogOpen = false;
    /** Ghosted mate preview (both connectors at solved poses in `cad-preview`). */
    private matePreviewEnabled = false;
    /** Tessellation of the pending sweep/pipe draft (ghosted preview), if any. */
    private previewTessData?: TessData;
    /** Candidate geometry from the current CAD authoring proposal, if any. */
    private ghostPreview?: NukeCadGhostPreviewState;
    /** Monotonically increasing token; stale preview builds are dropped. */
    private featurePreviewToken = 0;
    /** True while the viewport section plane is engaged. */
    private sectionActive = false;
    /** Body targeted by the Appearance dialog (display-only color/opacity override). */
    private appearanceTarget?: BodyAppearanceTarget;
    /** Theme-adaptive body color shown by the Appearance dialog when no color override exists. */
    private appearanceThemeColor = BODY_APPEARANCE_DEFAULT_COLOR;
    /** Distinct body ids owning the viewport selection when the Appearance dialog opened. */
    private appearanceSelectionBodyIds: readonly string[] = [];
    /** Pending “Import CAD as Body…” dialog; undefined when closed. */
    private importBodyDialog?: ImportBodyDialogState;
    /** True while the import confirmation re-inspects or commits a batch. */
    private importBodyBusy = false;
    /** Pending “Mesh for FESTIM” options dialog; undefined when closed. */
    private festimMeshDialog?: FestimMeshOptionsDialogState;
    /** Pending mesh-quality review; undefined when closed. */
    private festimMeshQualityDialog?: FestimMeshQualityDialogState;
    /** Last mesh options authored this viewport session (never document state). */
    private festimMeshOptions: FestimMeshOptions = DEFAULT_FESTIM_MESH_OPTIONS;
    /** True while the FESTIM mesh build or handoff runs. */
    private festimMeshBusy = false;
    /** Invalidates late FESTIM mesh results after a document switch. */
    private festimMeshGeneration = 0;
    /** Pending “Create W7-X Coil Study” dialog; undefined when closed. */
    private w7xStudyDialog?: W7xStudyDialogState;
    /** True while the study confirmation creates and saves the document. */
    private w7xStudyBusy = false;
    /** Pending “Create W7-X Coil Shape Study” dialog; undefined when closed. */
    private w7xShapeStudyDialog?: W7xShapeStudyDialogState;
    /** True while the shape-study confirmation plans, installs, saves, and rebuilds. */
    private w7xShapeStudyBusy = false;

    private get replacementCoordinator(): CadDocumentReplacementCoordinator {
        if (this.replacementCoordinatorValue === undefined) {
            this.replacementCoordinatorValue = new CadDocumentReplacementCoordinator(this.documentStore);
        }
        return this.replacementCoordinatorValue;
    }

    private currentDocumentDisplayName(): string {
        return this.documentStore.document?.name ?? 'Untitled';
    }

    private liveModelingSessionActive(): boolean {
        return hasLiveModelingSession({
            sketchActive: this.sketchController?.isActive === true,
            sketchSetupVisible: this.sketchSetupVisible,
            sketchEntering: this.sketchEntering,
            featureDialogOpen: this.featureCreationType !== undefined || this.editingFeatureId !== undefined
        });
    }

    private promptDocumentReplacement(kind: 'dirty' | 'live', targetLabel: string): Promise<boolean> {
        if (this.replacePrompt !== undefined) {
            return Promise.resolve(false);
        }
        return new Promise<boolean>((resolve) => {
            this.replacePromptPreviousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
            this.replacePrompt = {
                kind,
                documentName: this.currentDocumentDisplayName(),
                targetLabel
            };
            this.replacePromptResolve = resolve;
            this.update();
        });
    }

    private clearReplacePrompt(proceed: boolean): void {
        const resolve = this.replacePromptResolve;
        const previousFocus = this.replacePromptPreviousFocus;
        this.replacePrompt = undefined;
        this.replacePromptResolve = undefined;
        this.replacePromptPreviousFocus = undefined;
        this.update();
        resolve?.(proceed);
        if (!proceed && previousFocus !== undefined) {
            window.setTimeout(() => {
                if (previousFocus.isConnected) {
                    previousFocus.focus({ preventScroll: true });
                }
            }, 0);
        }
    }

    /**
     * Confirm replacing the active model. A live sketch/editor must be returned
     * to or explicitly discarded first; a dirty document then offers Save and
     * continue, Discard changes, or Cancel. Cancel/Escape/backdrop never discard.
     */
    private async confirmDocumentReplacement(targetLabel: string): Promise<boolean> {
        if (this.liveModelingSessionActive()) {
            const proceed = await this.promptDocumentReplacement('live', targetLabel);
            if (!proceed) {
                return false;
            }
        }
        if (this.documentStore.dirty) {
            return this.promptDocumentReplacement('dirty', targetLabel);
        }
        return true;
    }

    private async discardLiveSession(): Promise<void> {
        if (this.sketchController?.isActive === true) {
            await this.sketchController.exitSketch();
            this.editingSketchId = undefined;
            this.facePickMode = undefined;
        }
        this.sketchSetupVisible = false;
        this.sketchEntering = false;
        if (this.featureCreationType !== undefined || this.editingFeatureId !== undefined) {
            this.handleCancelFeatureCreation();
        }
        this.update();
    }

    protected readonly handleReplacePromptCancel = (): void => {
        if (this.replacePrompt?.busy === true) {
            return;
        }
        this.clearReplacePrompt(false);
    };

    protected readonly handleReplacePromptDiscard = (): void => {
        const prompt = this.replacePrompt;
        if (prompt === undefined || prompt.busy === true) {
            return;
        }
        if (prompt.kind === 'live') {
            this.replacePrompt = { ...prompt, busy: true, error: undefined };
            this.update();
            void this.discardLiveSession()
                .catch((error) => {
                    const message = error instanceof Error ? error.message : String(error);
                    if (this.replacePrompt !== undefined) {
                        this.replacePrompt = { ...prompt, busy: false, error: message };
                        this.update();
                    }
                })
                .finally(() => {
                    if (this.replacePrompt?.kind === 'live') {
                        this.clearReplacePrompt(true);
                    }
                });
            return;
        }
        this.clearReplacePrompt(true);
    };

    protected readonly handleReplacePromptSave = async (): Promise<void> => {
        const prompt = this.replacePrompt;
        if (prompt === undefined || prompt.kind !== 'dirty' || prompt.busy === true) {
            return;
        }
        const needsDialog = this.documentStore.uri === undefined;
        if (needsDialog) {
            // Unmount the modal prompt before Theia's native Save As dialog so
            // the picker cannot be blocked behind the dialog backdrop.
            this.replacePrompt = undefined;
        } else {
            this.replacePrompt = { ...prompt, busy: true, error: undefined };
        }
        this.update();
        if (needsDialog) {
            await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        }
        let result: CadDocumentSaveResult;
        try {
            result = await this.documentSaveService.save({ forceDialog: needsDialog });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (this.replacePromptResolve !== undefined) {
                this.replacePrompt = { ...prompt, busy: false, error: message };
                this.update();
            }
            return;
        }
        if (this.replacePromptResolve === undefined) {
            return;
        }
        if (result.ok) {
            this.unsavedSketchWarningShown = false;
            this.recordRecentModel(result.uri);
            this.consumeRestoredRecoveryDraftOnSave();
            this.clearReplacePrompt(true);
            return;
        }
        if (result.reason === 'cancelled') {
            this.replacePrompt = undefined;
            this.clearReplacePrompt(false);
            return;
        }
        const message =
            result.reason === 'no-document'
                ? 'No CAD document is active.'
                : result.reason === 'error'
                  ? (result.message ?? 'Failed to save the CAD document.')
                  : result.message;
        this.replacePrompt = { ...prompt, busy: false, error: message };
        this.update();
    };

    /** Toggle viewport section mode (nav-cluster button). */
    protected readonly handleSetSectionActive = (active: boolean): void => {
        this.sectionActive = active;
        this.update();
    };

    /** Escape inside the viewport exited section mode; sync the chrome. */
    protected readonly handleExitSection = (): void => {
        this.sectionActive = false;
        this.update();
    };

    private isolationTargets(): IsolationTargetSolid[] {
        const occurrenceBySolid = new Map<number, string>();
        for (const face of this.tessData?.faces ?? []) {
            if (face.instanceId !== undefined && !occurrenceBySolid.has(face.solidId)) {
                occurrenceBySolid.set(face.solidId, face.instanceId);
            }
        }
        return (this.tessData?.solids ?? []).map((solid) => ({
            solidId: solid.solidId,
            bodyId: solid.bodyId,
            occurrenceId: occurrenceBySolid.get(solid.solidId)
        }));
    }

    private reportVisibilityResult(result: { readonly success: boolean; readonly error?: string }): void {
        if (!result.success && result.error !== undefined) {
            this.messageService.warn(result.error);
        }
    }

    /** Context-menu entry: hide one solid (viewport state, never document state). */
    protected readonly handleHideSolid = (solidId: number): void => {
        this.reportVisibilityResult(this.stateManager.hideSolids([solidId]));
    };

    /**
     * Context-menu entry: isolate the occurrence-aware body owning the solid
     * (falling back to the solid alone for unlabelled STEP/script geometry).
     */
    protected readonly handleIsolateSolid = (solidId: number): void => {
        const targets = resolveIsolationTargetIds([solidId], this.isolationTargets());
        this.reportVisibilityResult(this.stateManager.isolateSolids(targets));
    };

    /** Context-menu entry: reveal every hidden solid and end isolation. */
    protected readonly handleShowAllSolids = (): void => {
        this.stateManager.showAllSolids();
    };

    /** Context-menu/status entry: restore the pre-isolation hidden set. */
    protected readonly handleExitIsolation = (): void => {
        this.reportVisibilityResult(this.stateManager.exitIsolation());
    };

    /** Context-menu entry: hide every solid in a multi-selection (viewport state, never document state). */
    protected readonly handleHideSolids = (solidIds: readonly number[]): void => {
        this.reportVisibilityResult(this.stateManager.hideSolids(solidIds));
    };

    /** Context-menu entry: isolate the occurrence-aware bodies owning a multi-selection. */
    protected readonly handleIsolateSolids = (solidIds: readonly number[]): void => {
        const targets = resolveIsolationTargetIds(solidIds, this.isolationTargets());
        this.reportVisibilityResult(this.stateManager.isolateSolids(targets));
    };

    protected readonly getIsolationActive = (): boolean => this.stateManager.isIsolated;

    private recoveryWorkspace(): RecoveryWorkspace | undefined {
        const roots = this.workspaceService.tryGetRoots?.() ?? [];
        const root = roots[0]?.resource;
        const id = root?.toString();
        if (id === undefined || id.length === 0) {
            return undefined;
        }
        const rootPath = root?.path?.toString();
        const label = root?.path?.name ?? rootPath?.split('/').pop();
        return {
            id,
            ...(label !== undefined && label.length > 0 ? { label } : {}),
            ...(rootPath !== undefined && rootPath.length > 0 ? { rootPath } : {})
        };
    }

    private async syncRecoveryWorkspace(): Promise<void> {
        try {
            await this.recoveryService.setWorkspace(this.recoveryWorkspace());
        } catch (error) {
            console.warn('[CadViewport] Recovery workspace unavailable:', error);
        }
        await this.refreshRecoveryDrafts();
    }

    private async rememberRecoverySourceVersion(uriString: string | undefined): Promise<boolean> {
        if (uriString === undefined || uriString.length === 0) {
            return false;
        }
        try {
            const stat = await this.fileService.resolve(new URI(uriString));
            if (stat.isDirectory) {
                return false;
            }
            const version = `${stat.mtime ?? 0}:${stat.size ?? 0}`;
            this.recoveryService.rememberSourceVersion(uriString, version);
            return true;
        } catch {
            return false;
        }
    }

    private async refreshRecoveryDrafts(): Promise<void> {
        try {
            const listed = await this.recoveryService.listDrafts();
            const sourceUris = [
                ...new Set(listed.drafts.map((draft) => draft.sourceUri).filter((uri): uri is string => uri !== undefined))
            ];
            let refreshed = false;
            for (const sourceUri of sourceUris) {
                if (await this.rememberRecoverySourceVersion(sourceUri)) {
                    refreshed = true;
                }
            }
            if (refreshed && sourceUris.length > 0) {
                const updated = await this.recoveryService.listDrafts();
                this.recoveryDrafts = updated.drafts;
                this.recoveryInvalidCount = updated.invalid.length;
            } else {
                this.recoveryDrafts = listed.drafts;
                this.recoveryInvalidCount = listed.invalid.length;
            }
        } catch (error) {
            console.warn('[CadViewport] Failed to list recovery drafts:', error);
        }
        this.applyRecoveryServiceSnapshot();
    }

    /** Mirror service cache/status after onChange without re-entering listDrafts. */
    private applyRecoveryServiceSnapshot(): void {
        this.recoveryDrafts = this.recoveryService.getCachedDrafts();
        const status = this.recoveryService.getStatus();
        this.recoveryInvalidCount = status.invalidCount;
        this.recoveryStatus = status;
        const hasRecoverable = this.recoveryDrafts.length > 0 || this.recoveryInvalidCount > 0;
        const newestDraft = this.recoveryDrafts[0];
        const latestKey = `${newestDraft?.draftId ?? 'invalid'}:${newestDraft?.writerId ?? ''}:${newestDraft?.sequence ?? 0}:${this.recoveryInvalidCount}`;
        if (this.recoveryWelcomeHiddenKey !== latestKey) {
            this.recoveryWelcomeHiddenKey = latestKey;
            this.recoveryWelcomeHidden = false;
        }
        const activeModel = this.documentStore.hasDocument || this.stateManager.model !== undefined;
        if (hasRecoverable && activeModel) {
            // Notify once per workspace/draft set; routine checkpoints advance
            // sequence/updatedAt without creating a repeated notification.
            const draftSetKey = this.recoveryDrafts
                .map((draft) => `${draft.draftId}:${draft.writerId}`)
                .sort()
                .join(',');
            const key = `${status.workspaceId ?? ''}|${draftSetKey}|${this.recoveryInvalidCount}`;
            if (this.recoveryNotifiedKey !== key) {
                this.recoveryNotifiedKey = key;
                this.messageService.info(
                    'Local CAD recovery copies are available for this workspace. Run Recover CAD Drafts to review them; source files are unchanged.',
                    { timeout: 6000 }
                );
            }
        } else if (!hasRecoverable) {
            this.recoveryNotifiedKey = undefined;
        }
        this.update();
    }

    private async handleRecoveryPreferenceChange(): Promise<void> {
        const enabled = this.preferences['nukeCad.keepLocalRecovery'] === true;
        const change = await this.recoveryService.setEnabled(enabled);
        if (change.requiresPurgeDecision) {
            this.recoveryPurgePrompt = { storedDraftCount: change.storedDraftCount };
        } else if (enabled) {
            this.recoveryPurgePrompt = undefined;
        }
        await this.refreshRecoveryDrafts();
    }

    protected readonly handleRecoveryPurgeDelete = async (): Promise<void> => {
        if (this.recoveryPurgeBusy) {
            return;
        }
        this.recoveryPurgeBusy = true;
        this.update();
        try {
            const result = await this.recoveryService.setEnabled(false, { purgeExisting: true });
            if (!result.enabled) {
                this.recoveryPurgePrompt = undefined;
            }
        } finally {
            this.recoveryPurgeBusy = false;
            await this.refreshRecoveryDrafts();
        }
    };

    protected readonly handleRecoveryPurgeKeep = async (): Promise<void> => {
        if (this.recoveryPurgeBusy) {
            return;
        }
        this.recoveryPurgeBusy = true;
        this.update();
        try {
            await this.recoveryService.setEnabled(false, { purgeExisting: false });
            this.recoveryPurgePrompt = undefined;
        } finally {
            this.recoveryPurgeBusy = false;
            await this.refreshRecoveryDrafts();
        }
    };

    private consumeRestoredRecoveryDraftOnSave(): void {
        const restored = this.restoredRecoveryDraft;
        const document = this.documentStore.document;
        if (restored === undefined || document === undefined) {
            return;
        }
        try {
            if (JSON.stringify(document) !== JSON.stringify(JSON.parse(restored.documentJson) as unknown)) {
                return;
            }
        } catch {
            return;
        }
        const descriptor = restored.descriptor;
        this.restoredRecoveryDraft = undefined;
        // Delete only the exact record revision that was restored. Looking up
        // the latest token here would let a save of an older recovered copy
        // erase newer work written by another window for the same draft.
        void this.recoveryService
            .discardDraft(
                {
                    draftId: descriptor.draftId,
                    writerId: descriptor.writerId,
                    sequence: descriptor.sequence,
                    updatedAt: descriptor.updatedAt
                },
                { expected: descriptor.token }
            )
            .finally(() => void this.refreshRecoveryDrafts());
    }

    /** Command-palette entry: ask to clear this workspace's recovery copies. */
    public requestClearRecoveryCopies(): void {
        this.recoveryDialogOpen = true;
        this.recoveryConfirmClear = true;
        this.update();
        void this.refreshRecoveryDrafts();
    }

    protected readonly handleOpenRecoveryDraft = async (descriptor: RecoveryDraftDescriptor): Promise<void> => {
        if (this.recoveryBusy) {
            return;
        }
        this.recoveryBusy = true;
        this.update();
        try {
            const result = await this.recoveryService.restoreDraft(
                {
                    draftId: descriptor.draftId,
                    writerId: descriptor.writerId,
                    sequence: descriptor.sequence,
                    updatedAt: descriptor.updatedAt
                },
                { expected: descriptor.token }
            );
            if (!result.ok) {
                this.messageService.warn(result.error);
                return;
            }
            const proceed = await this.confirmDocumentReplacement(`restore ${descriptor.draftName}`);
            if (!proceed) {
                return;
            }
            const warnings = result.warnings.filter((warning) => warning !== result.sourceWarning);
            const restoredDocument = JSON.parse(JSON.stringify(result.document)) as NukeCadDocument;
            restoredDocument.name = result.suggestedCopyName.replace(/\.nuke-cad$/i, '') || restoredDocument.name;
            let restoreSketchId: string | undefined;
            if (result.sketchHint !== undefined) {
                const hint = result.sketchHint;
                const datumExists =
                    restoredDocument.datums.some((datum) => datum.id === hint.datumId) ||
                    ['datum-xy', 'datum-yz', 'datum-xz'].includes(hint.datumId);
                if (datumExists) {
                    const existingIndex = restoredDocument.sketches.findIndex((sketch) => sketch.id === hint.sketchId);
                    const mergedSketch = JSON.parse(JSON.stringify(hint.sketch)) as SketchDef;
                    if (existingIndex >= 0) {
                        restoredDocument.sketches[existingIndex] = mergedSketch;
                    } else {
                        restoredDocument.sketches.push(mergedSketch);
                    }
                    restoreSketchId = hint.sketchId;
                } else {
                    warnings.push('The unfinished sketch datum could not be resumed; the recovered document was kept without it.');
                }
            }
            const prepared = prepareNativeDocument(restoredDocument);
            if (!prepared.ok) {
                this.messageService.warn(prepared.error || 'The recovered CAD document could not be validated.');
                return;
            }
            const coordinator = this.replacementCoordinator;
            const request = coordinator.beginRequest();
            if (!coordinator.claimRequest(request)) {
                return;
            }
            const commit = coordinator.commitPreparedDocument(request, prepared.candidate, { dirty: true });
            if (!commit.ok) {
                this.messageService.error(commit.error);
                return;
            }
            this.resetViewportModel();
            this.resetSketchSavePromptState();
            if (typeof this.handleCancelFeatureCreation === 'function') {
                this.handleCancelFeatureCreation();
            }
            this.editingSketchId = undefined;
            this.sketchSetupVisible = false;
            this.sketchEntering = false;
            this.facePickMode = undefined;
            this.recoveryService.adoptRestoredDraft(descriptor.draftId, descriptor.sequence, descriptor.createdAt);
            this.restoredRecoveryDraft = { descriptor, documentJson: prepared.candidate.json };
            this.recoveryDialogOpen = false;
            this.update();
            this.messageService.info(
                `Recovered “${result.displayName}” as an unsaved copy. Use Save CAD Document As to choose a destination (for example ${result.suggestedCopyName}).`
            );
            if (result.sourceWarning !== undefined) {
                this.messageService.warn(result.sourceWarning);
            }
            if (warnings.length > 0) {
                this.messageService.warn(warnings.join(' '));
            }
            if (restoreSketchId !== undefined) {
                this.handleEditSketch(restoreSketchId);
            }
        } finally {
            this.recoveryBusy = false;
            await this.refreshRecoveryDrafts();
        }
    };

    protected readonly handleDiscardRecoveryDraft = (descriptor: RecoveryDraftDescriptor): void => {
        this.recoveryConfirmDiscard = descriptor;
        this.update();
    };

    protected readonly handleConfirmDiscardRecoveryDraft = async (): Promise<void> => {
        const descriptor = this.recoveryConfirmDiscard;
        if (descriptor === undefined || this.recoveryBusy) {
            return;
        }
        this.recoveryBusy = true;
        this.recoveryConfirmDiscard = undefined;
        this.update();
        try {
            const result = await this.recoveryService.discardDraft(
                {
                    draftId: descriptor.draftId,
                    writerId: descriptor.writerId,
                    sequence: descriptor.sequence,
                    updatedAt: descriptor.updatedAt
                },
                { expected: descriptor.token }
            );
            if (!result.ok) {
                this.messageService.warn(result.error);
            }
        } finally {
            this.recoveryBusy = false;
            await this.refreshRecoveryDrafts();
        }
    };

    protected readonly handleRequestClearRecoveryDrafts = (): void => {
        this.recoveryConfirmClear = true;
        this.update();
    };

    protected readonly handleConfirmClearRecoveryDrafts = async (): Promise<void> => {
        if (this.recoveryBusy) {
            return;
        }
        this.recoveryBusy = true;
        this.recoveryConfirmClear = false;
        this.update();
        try {
            const result = await this.recoveryService.clearWorkspaceDrafts();
            if (!result.ok) {
                this.messageService.warn(result.error);
            }
        } finally {
            this.recoveryBusy = false;
            await this.refreshRecoveryDrafts();
        }
    };

    protected readonly handleCancelRecoveryConfirmation = (): void => {
        this.recoveryConfirmDiscard = undefined;
        this.recoveryConfirmClear = false;
        this.update();
    };

    /** Open the recovery draft manager from the command palette. */
    public openRecoveryDrafts(): void {
        this.recoveryDialogOpen = true;
        this.update();
        void this.refreshRecoveryDrafts();
    }

    protected readonly handleCloseRecoveryDrafts = (): void => {
        this.recoveryDialogOpen = false;
        this.update();
    };

    protected readonly handleLaterRecoveryDraft = (): void => {
        this.recoveryWelcomeHidden = true;
        this.recoveryDialogOpen = false;
        this.update();
    };

    protected readonly handleApplyFeaturePrefill = (prefill: FeatureEditorPrefill): void => {
        if (this.featureCreationType !== undefined) {
            return;
        }
        this.featureEditorPrefill = prefill;
        this.editingFeatureId = undefined;
        this.featureCreationType = prefill.type;
        this.featureCreationBodyId = prefill.bodyId;
        this.featurePreviewToken++;
        this.previewTessData = undefined;
        this.update();
    };

    protected readonly handleApplySketchPrefill = (prefill: SketchOnFacePrefill): void => {
        this.editingSketchId = undefined;
        this.sketchSetupVisible = false;
        this.facePickMode = undefined;
        this.sketchEntering = true;
        this.update();
        void this.doEnterSketch('face', prefill.offset, prefill.reference);
    };

    private finalizeRepairPreviewProvenance(): void {
        this.repairPreviewMeshCounter += 1;
        const pending = this.pendingRepairProvenance;
        this.pendingRepairProvenance = undefined;
        if (
            pending === undefined ||
            pending.documentEpoch !== this.documentStore.documentEpoch ||
            pending.revision !== this.documentStore.revision
        ) {
            this.repairPreviewProvenance = undefined;
            return;
        }
        const provenance: RepairPreviewProvenance = { ...pending, meshGeneration: this.repairPreviewMeshCounter };
        this.repairPreviewProvenance = provenance;
        const current = this.documentStore.getReferenceResults();
        if (current.length > 0) {
            this.documentStore.setReferenceResults(stampReferenceResults(current, provenance));
        }
    }

    private configureRepairPreviewHost(): void {
        const tree = this.featureTreePanel;
        if (tree === undefined) {
            return;
        }
        tree.setRepairPreviewHost({
            getCurrentProvenance: () => this.repairPreviewProvenance,
            getTessellation: () => this.tessData,
            isHidden: (target) => this.stateManager.isSolidHidden(target.solidId),
            isSectionClipped: (target) => this.isRepairTargetSectionClipped(target),
            onRepairPreviewChange: (request) => this.handleRepairPreviewChange(request)
        });
    }

    private isRepairTargetSectionClipped(target: {
        readonly kind: 'face' | 'edge';
        readonly solidId: number;
        readonly faceId?: number;
        readonly edgeId?: number;
        readonly duplicateEdgeIds?: readonly number[];
    }): boolean {
        const section = this.currentSectionState;
        const tess = this.tessData;
        if (section === undefined || tess === undefined) {
            return false;
        }
        const clip = sectionClipFromState(section, tess.boundingBox);
        if (clip === undefined) {
            return false;
        }
        if (target.kind === 'face' && target.faceId !== undefined) {
            const face = tess.faces.find((row) => row.solidId === target.solidId && row.faceId === target.faceId);
            if (face === undefined) {
                return true;
            }
            return retainedMeshBounds(clip, face.positions, face.indices) === undefined;
        }
        if (target.kind === 'edge') {
            const ids = new Set<number>(target.duplicateEdgeIds ?? (target.edgeId !== undefined ? [target.edgeId] : []));
            if (target.edgeId !== undefined) {
                ids.add(target.edgeId);
            }
            const rows = tess.edges.filter((row) => row.solidId === target.solidId && ids.has(row.edgeId));
            if (rows.length === 0) {
                return true;
            }
            return rows.every((row) => retainedPolylineBounds(clip, row.positions) === undefined);
        }
        return false;
    }

    private handleRepairPreviewChange(request: RepairPreviewRequest | undefined): void {
        if (request === undefined || request.resolution.status !== 'unique') {
            if (this.repairPreviewRequest !== undefined) {
                this.repairPreviewRequest = undefined;
                this.update();
            }
            return;
        }
        const provenance = this.repairPreviewProvenance;
        const current =
            provenance !== undefined &&
            provenance.buildSucceeded &&
            request.documentEpoch === provenance.documentEpoch &&
            request.revision === provenance.revision &&
            request.buildGeneration === provenance.buildGeneration &&
            request.meshGeneration === provenance.meshGeneration &&
            request.documentEpoch === this.documentStore.documentEpoch &&
            request.revision === this.documentStore.revision;
        this.repairPreviewRequest = current ? request : undefined;
        this.update();
    }

    private invalidateRepairPreview(): void {
        if (this.repairPreviewRequest !== undefined) {
            this.repairPreviewRequest = undefined;
            this.update();
        }
        this.featureTreePanel?.invalidateRepairPreview();
    }

    protected readonly handleSectionStateChange = (section: SectionState | undefined): void => {
        const previous = this.currentSectionState;
        const changed =
            (previous === undefined) !== (section === undefined) ||
            (previous !== undefined &&
                section !== undefined &&
                (previous.axis !== section.axis || previous.flip !== section.flip || previous.fraction !== section.fraction));
        this.currentSectionState = section;
        if (changed) {
            this.invalidateRepairPreview();
        }
    };

    /**
     * Stable callbacks handed to the React component so the three.js scene is
     * only rebuilt when the tessellation itself changes.
     */
    protected readonly handleViewportSelect = (selection: CadSelection): void => {
        this.stateManager.setSelection(selection);
    };

    protected readonly subscribeSelection = (listener: (selection: CadSelection) => void): Disposable => {
        listener(this.stateManager.selection);
        return this.stateManager.onSelectionChange(listener);
    };

    /**
     * Context-menu/Escape Clear Selection: reset both sides of the selection.
     * The document store owns the tree selection (feature/body/sketch/curve);
     * the state manager owns the viewport solids and their highlight. Clearing
     * only one leaves the other visibly active.
     */
    protected readonly handleClearSelection = (): void => {
        this.documentStore.clearSelection();
        this.stateManager.setSelection({});
    };

    /** Context-menu Find in Feature Tree: select the feature, then reveal its panel. */
    protected readonly handleRevealFeature = (featureId: string): void => {
        this.documentStore.selectFeature(featureId);
        void this.commandService.executeCommand(NukeCadCommands.OPEN_FEATURE_TREE.id, featureId);
    };

    /** Ribbon/search shortcut for the Feature Tree panel. */
    protected readonly handleOpenFeatureTree = (): void => {
        void this.commandService.executeCommand(NukeCadCommands.OPEN_FEATURE_TREE.id);
    };

    /** Ribbon/search shortcut for the Model Outline panel. */
    protected readonly handleOpenModelOutline = (): void => {
        void this.commandService.executeCommand(NukeCadCommands.OPEN_OUTLINE_PANEL.id);
    };

    /**
     * Distinct body ids owning the current viewport selection, in selection
     * order. Solids without a body mapping (script/STEP models) and stale
     * body ids are skipped; the result drives the dialog's
     * "Apply to all selected bodies" action.
     */
    protected selectedBodyIdsForAppearance(): readonly string[] {
        const document = this.documentStore.document;
        if (document === undefined) {
            return [];
        }
        const knownBodies = new Set(document.bodies.map((body) => body.id));
        const bodyIds = new Set<string>();
        for (const solidId of selectionSolidIds(this.stateManager.selection)) {
            const bodyId = this.stateManager.solidSummaries.find((summary) => summary.solidId === solidId)?.bodyId;
            if (bodyId !== undefined && knownBodies.has(bodyId)) {
                bodyIds.add(bodyId);
            }
        }
        return Array.from(bodyIds);
    }

    /** Normalized user appearance presets from the preference store. */
    protected appearancePresets(): readonly AppearancePreset[] {
        return normalizeAppearancePresets(this.preferences['nukeCad.appearancePresets']);
    }

    /** Context-menu Appearance…: open the per-body color/opacity dialog. */
    protected readonly handleOpenAppearance = (bodyId: string): void => {
        const body = this.documentStore.document?.bodies.find((b) => b.id === bodyId);
        if (body === undefined) {
            return;
        }
        const label = body.label !== undefined && body.label.length > 0 ? `${body.name} · ${body.label}` : body.name;
        this.appearanceTarget = { bodyId, label };
        this.appearanceThemeColor = this.resolveAppearanceThemeColor();
        this.appearanceSelectionBodyIds = this.selectedBodyIdsForAppearance();
        this.update();
    };

    /** Read the same theme-adaptive body color the viewport material uses. */
    protected resolveAppearanceThemeColor(): string {
        const background = readThemeColor(this.node, '--theia-editor-background', '#1e1e1e');
        const foreground = readThemeColor(this.node, '--theia-foreground', '#cccccc');
        return cadViewportColors(background, foreground).body;
    }

    protected readonly handleCloseAppearance = (): void => {
        this.appearanceTarget = undefined;
        this.appearanceSelectionBodyIds = [];
        this.update();
    };

    /**
     * Appearance dialog OK: commit through the store (validation, undo, dirty
     * flag) and close on success. A failed commit keeps the dialog open so the
     * user can correct the values; the store never schedules a rebuild.
     */
    protected readonly handleApplyAppearance = (bodyId: string, appearance: BodyAppearance): void => {
        const result = this.documentStore.setBodyAppearance(bodyId, appearance);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to set the body appearance.');
            return;
        }
        this.appearanceTarget = undefined;
        this.appearanceSelectionBodyIds = [];
        this.update();
    };

    /** Appearance dialog OK with "Apply to all selected bodies": one store commit. */
    protected readonly handleApplyAppearanceToBodies = (bodyIds: readonly string[], appearance: BodyAppearance): void => {
        const result = this.documentStore.setBodiesAppearance(bodyIds, appearance);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to set the body appearance.');
            return;
        }
        this.appearanceTarget = undefined;
        this.appearanceSelectionBodyIds = [];
        this.update();
    };

    protected readonly handleRemoveAppearance = (bodyId: string): void => {
        const result = this.documentStore.setBodyAppearance(bodyId, undefined);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to remove the body appearance.');
            return;
        }
        this.appearanceTarget = undefined;
        this.appearanceSelectionBodyIds = [];
        this.update();
    };

    /** Remove override with "Apply to all selected bodies": one store commit. */
    protected readonly handleRemoveAppearanceFromBodies = (bodyIds: readonly string[]): void => {
        const result = this.documentStore.setBodiesAppearance(bodyIds, undefined);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to remove the body appearance.');
            return;
        }
        this.appearanceTarget = undefined;
        this.appearanceSelectionBodyIds = [];
        this.update();
    };

    /**
     * "Save preset…": prompt for a name and write the draft appearance to the
     * user-scoped preset library. Same trimmed name replaces the existing
     * entry; the resolved name feeds the dialog's preset selection.
     */
    protected readonly handleSaveAppearancePreset = async (appearance: BodyAppearance): Promise<string | undefined> => {
        const name = await this.quickInput.input({
            title: 'Save Appearance Preset',
            prompt: 'Name this appearance preset',
            placeHolder: 'Preset name'
        });
        if (name === undefined) {
            return undefined;
        }
        const trimmed = name.trim();
        if (trimmed.length === 0) {
            return undefined;
        }
        const presets = this.appearancePresets().filter((preset) => preset.name !== trimmed);
        const next = normalizeAppearancePresets([
            ...presets,
            {
                name: trimmed,
                color: appearance.color ?? BODY_APPEARANCE_DEFAULT_COLOR,
                opacity: appearance.opacity ?? BODY_APPEARANCE_DEFAULT_OPACITY
            }
        ]);
        try {
            await this.preferenceService.set('nukeCad.appearancePresets', next, PreferenceScope.User);
        } catch (error) {
            this.messageService.error(`Failed to save the appearance preset: ${error}`);
            return undefined;
        }
        return trimmed;
    };

    /** Delete one user appearance preset by name. */
    protected readonly handleDeleteAppearancePreset = async (name: string): Promise<void> => {
        const next = this.appearancePresets().filter((preset) => preset.name !== name);
        try {
            await this.preferenceService.set('nukeCad.appearancePresets', next, PreferenceScope.User);
        } catch (error) {
            this.messageService.error(`Failed to delete the appearance preset: ${error}`);
        }
    };

    protected readonly subscribeHiddenSolids = (listener: (ids: readonly number[]) => void): Disposable => {
        listener(this.stateManager.hiddenSolidIds);
        return this.stateManager.onHiddenSolidsChange(listener);
    };

    protected readonly subscribeThemeChange = (listener: () => void): Disposable => this.themeService.onDidColorThemeChange(listener);

    protected readonly dismissBuildError = (): void => {
        this.buildError = undefined;
        this.failedFeatures = undefined;
        this.update();
    };

    protected readonly dismissBuildWarnings = (): void => {
        this.buildWarnings = [];
        this.update();
    };

    protected readonly handleControllerReady = (controller: SketchModeController, camera: THREE.PerspectiveCamera): void => {
        this.sketchController = controller;
        this.sketchCamera = camera;
        // External refs can change inside a sketch session (add/remove, or an
        // undo/redo restoring the session snapshot). The store mirror is
        // updated by the controller/overlay; the projection itself only comes
        // from a document build, so refresh it here.
        controller.setExternalRefsChangedHandler(() => this.handleSketchExternalRefsChanged());
    };

    private handleSketchExternalRefsChanged(): void {
        if (!this.documentStore.hasDocument || this.documentStore.uri === undefined) {
            // Untitled documents have no build artifacts to refresh; the first
            // saved build will project the current refs.
            return;
        }
        this.scheduleDocumentRebuild();
    }

    /**
     * Camera access for named views: the mounted scene publishes its
     * get/set camera-state pair and clears it on unmount.
     */
    protected readonly handleCameraApiReady = (api: CadCameraApi | undefined): void => {
        this.cameraApi = api;
    };

    protected readonly handleEnterSketch = (kind: DatumKind, offset: number): void => {
        this.sketchSetupVisible = false;
        this.sketchEntering = true;
        this.update();
        void this.doEnterSketch(kind, offset);
    };

    protected readonly handleEnterSketchDraft = (draft: DatumDraft, offset: number): void => {
        this.sketchSetupVisible = false;
        this.sketchEntering = true;
        this.update();
        const extra = draft.kind === 'midplane' ? { faces: [...draft.faces] } : { points: [...draft.points] };
        void this.doEnterSketch(draft.kind, offset, undefined, extra);
    };

    protected readonly handleExitSketch = (): Promise<void> => this.doExitSketch();

    /** Tab toggles sketch mode. */
    protected readonly handleToggleSketchMode = (): void => {
        if (this.sketchEntering) {
            return;
        }
        if (this.sketchController?.isActive) {
            void this.handleExitSketch();
        } else if (this.documentStore.hasDocument && !this.loading && !this.sketchSetupVisible) {
            this.startSketchSetup();
        }
    };

    /** True while the document template picker is open. */
    templatePickerOpen = false;

    protected readonly handleNewDocument = (): void => {
        this.resetSketchSavePromptState();
        this.templatePickerOpen = true;
        this.update();
    };

    protected readonly handleCreateDocument = async (templateId: string): Promise<void> => {
        this.templatePickerOpen = false;
        this.update();
        const proceed = await this.confirmDocumentReplacement('create a new document');
        if (!proceed) {
            return;
        }
        // The document store survives closing the viewport, so this flow can
        // arrive with the previous model still on screen and a restore/build
        // in flight. Drop that model and its late result before installing the
        // new document; otherwise the old geometry/lists flash over the new
        // empty document.
        this.clearViewportModel();
        this.documentStore.createDocument('Untitled', templateId);
        this.editingSketchId = undefined;
        // A fresh document has no build to be stale against.
        this.buildStale = false;
        this.update();
        // A blank document has no geometry to inspect, so choosing the empty
        // template goes straight to the Create Sketch plane picker. The
        // launcher still backs this panel and reappears when it is cancelled
        // or when an empty document is reopened.
        if (templateId === 'empty') {
            this.startSketchSetup();
        }
    };

    /**
     * Create a new document from a parametric component template.
     *
     * The picker only supplies the template id; the user first chooses where
     * the editable copy should live, so cancelling the save dialog leaves the
     * current document untouched. A confirmed path installs the template body
     * with its shipped defaults, writes it as JSON, and rebuilds it so the
     * component renders immediately.
     */
    protected async handleCreateComponentTemplate(templateId: string): Promise<void> {
        const template = getComponentTemplate(templateId);
        if (template === undefined) {
            this.messageService.error(`Unknown component template '${templateId}'.`);
            return;
        }
        // The picker is a modal NukeDialog; close it before opening Theia's
        // file dialog, otherwise the save dialog is blocked behind the modal.
        this.templatePickerOpen = false;
        this.update();
        await this.workspaceService.ready;
        const requested = await this.fileDialogService.showSaveDialog({
            title: 'Save New CAD Document',
            inputValue: `${template.name}.nuke-cad`,
            filters: { 'CAD Document': ['nuke-cad'] }
        });
        if (requested === undefined) {
            return;
        }
        const uri = requested.withPath(ensureNukeCadExtension(requested.path.toString()));
        const documentName = uri.path.name.length > 0 ? uri.path.name : template.name;
        const proceed = await this.confirmDocumentReplacement(`create ${documentName}`);
        if (!proceed) {
            return;
        }
        await this.writeAndInstallPreparedDocument(
            uri,
            instantiateComponentTemplate(template, documentName),
            () => `Failed to create the ${template.name} component.`,
            `Failed to save the component template`
        );
    }

    /**
     * Write a freshly prepared document to its target first, then install it
     * only if the active document was not edited while the asynchronous write
     * was pending. A failed or stale write leaves the current model intact.
     */
    private async writeAndInstallPreparedDocument(
        uri: URI,
        candidate: NukeCadDocument,
        invalidMessage: () => string,
        failurePrefix: string
    ): Promise<void> {
        const validation = validateNukeCadDocument(candidate);
        if (!validation.valid) {
            const detail = validation.issues
                .slice(0, 3)
                .map((issue) => `${issue.path || 'document'}: ${issue.message}`)
                .join('; ');
            this.messageService.error(detail.length > 0 ? detail : invalidMessage());
            return;
        }
        const sourceEpoch = this.documentStore.documentEpoch ?? 0;
        const sourceRevision = this.documentStore.revision ?? 0;
        try {
            await this.fileService.write(uri, JSON.stringify(candidate, null, 2));
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`${failurePrefix}: ${message}`);
            return;
        }
        if ((this.documentStore.documentEpoch ?? 0) !== sourceEpoch || (this.documentStore.revision ?? 0) !== sourceRevision) {
            this.messageService.error(
                `${failurePrefix}: wrote ${uri.path.base}, but the active CAD document changed while writing; it was left untouched.`
            );
            return;
        }
        this.clearViewportModel();
        const result = this.documentStore.replaceDocument(candidate, {
            uri: uri.toString(),
            dirty: false,
            expected: { epoch: sourceEpoch, revision: sourceRevision }
        });
        if (!result.success) {
            this.messageService.error(result.error || invalidMessage());
            return;
        }
        this.clearSaveRebuildTimer();
        this.editingSketchId = undefined;
        this.sketchSetupVisible = false;
        this.buildStale = false;
        this.rebuildTracker?.reset?.();
        this.recordRecentModel(uri.toString());
        void this.rememberRecoverySourceVersion(uri.toString());
        this.update();
        try {
            await this.rebuildDocument();
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`${failurePrefix}: ${message}`);
        }
    }

    /**
     * Create a new document from an example project.
     *
     * The picker only supplies the sample id; the user first chooses where the
     * editable copy should live, so cancelling the save dialog leaves the
     * current document untouched. A confirmed path installs the cloned sample,
     * writes it as JSON, and rebuilds it in both rebuild modes so the sample
     * renders immediately.
     */
    protected async handleCreateSample(sampleId: string): Promise<void> {
        const sample = getSampleProject(sampleId);
        if (sample === undefined) {
            this.messageService.error(`Unknown example project '${sampleId}'.`);
            return;
        }
        // The picker is a modal NukeDialog; close it before opening Theia's
        // file dialog, otherwise the save dialog is blocked behind the modal.
        this.templatePickerOpen = false;
        this.update();
        if (sample.external === true) {
            // The full W7-X STEP is far too large to bundle; reuse the CAD
            // import flow and let the user select their local copy. Its
            // 55-solid display mesh needs the coarser sample tolerance.
            await this.importCadAsAssembly({
                displayTolerance: sample.displayTolerance,
                forceNewDocument: true,
                copySource: sample.copySource === true,
                clearStaleRegionManifest: true,
                ...(sample.generator === 'w7x' ? { generator: sample.generator } : {})
            });
            return;
        }
        if (sample.generator === 'w7x-shape') {
            // Committed centerlines, no external source: the shape-study flow
            // owns its save target and config dialog.
            await this.createW7xShapeStudy();
            return;
        }
        await this.workspaceService.ready;
        const requested = await this.fileDialogService.showSaveDialog({
            title: 'Save Example Project',
            inputValue: `${sample.name}.nuke-cad`,
            filters: { 'CAD Document': ['nuke-cad'] }
        });
        if (requested === undefined) {
            return;
        }
        const uri = requested.withPath(ensureNukeCadExtension(requested.path.toString()));
        const documentName = uri.path.name.length > 0 ? uri.path.name : sample.name;
        const proceed = await this.confirmDocumentReplacement(`create ${documentName}`);
        if (!proceed) {
            return;
        }
        const candidate = createSampleDocument(sampleId, documentName);
        if (candidate === undefined) {
            this.messageService.error('Failed to create the example project.');
            return;
        }
        await this.writeAndInstallPreparedDocument(
            uri,
            candidate,
            () => 'Failed to create the example project.',
            'Failed to save the example project'
        );
    }

    protected readonly handleCancelTemplatePicker = (): void => {
        this.templatePickerOpen = false;
        this.update();
    };

    protected readonly handleSaveDocument = async (): Promise<void> => {
        if ((await this.saveDocument(false)) === false) {
            return;
        }
    };

    protected readonly handleSaveDocumentAs = async (): Promise<void> => {
        await this.saveDocument(true);
    };

    protected readonly handleSketchSavePromptSave = (): void => {
        void this.saveSketchFromPrompt();
    };

    /**
     * Defer the rebuild: keep the sketch in the in-memory document, mark the
     * model stale, and explain once that saving enables a later rebuild.
     */
    protected readonly handleSketchSavePromptNotNow = (): void => {
        if (!this.sketchSavePromptOpen) {
            return;
        }
        this.buildStale = true;
        this.dismissSketchSavePrompt();
        if (!this.unsavedSketchWarningShown) {
            this.unsavedSketchWarningShown = true;
            this.messageService.warn('Save the document to rebuild the model.');
        }
    };

    protected readonly handleImportCad = (): Promise<void> => this.importCadAsAssembly();

    protected readonly handleImportCadBody = (): Promise<void> => this.importCadAsBody();

    /**
     * Download an external example source from its public URL into the saved
     * project's `<document-stem>.parts/` folder, then import it as a grounded
     * assembly or build the parametric W7-X generator from it. The W7-X STEP
     * is MIT-licensed and too large to bundle.
     */
    async handleDownloadSample(sampleId: string): Promise<void> {
        const sample = getSampleProject(sampleId);
        if (sample?.download === undefined) {
            this.messageService.error(`Example project '${sampleId}' has no downloadable source.`);
            return;
        }
        const download = sample.download;
        const generator = sample.generator === 'w7x';
        // The picker is a modal NukeDialog; close it before any Theia dialog.
        this.templatePickerOpen = false;
        this.update();
        await this.workspaceService.ready;
        const targetUri = await this.chooseImportTarget(download.fileName, true, {
            title: generator ? W7X_GENERATOR_DIALOG_TITLE : 'Save W7-X Project',
            inputValue: generator ? W7X_GENERATOR_DEFAULT_NAME : 'w7x-stellarator.nuke-cad'
        });
        if (targetUri === undefined) {
            return;
        }
        const destination = targetUri.withPath(projectPartPath(targetUri.path.toString(), download.fileName));
        this.setLoading(true, `Downloading ${download.fileName} (${download.sizeLabel})...`);
        try {
            // Use the Node backend instead of renderer `fetch`: browser CORS,
            // proxy, and content-blocker policies can reject the 47 MB source
            // even when the host itself can reach it.
            const result = await this.backendService.downloadFile({
                url: download.url,
                targetPath: destination.path.toString(),
                timeoutSeconds: 300
            });
            if (!result.success) {
                throw new Error(result.error ?? 'download failed');
            }
        } catch (error) {
            this.setLoading(false);
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Failed to download '${download.fileName}': ${message}. Choose a local copy instead.`);
            return;
        }
        if (generator) {
            // Keep the spinner up: the generator re-inspects, validates, and
            // creates the 15-body / 55-instance project next.
            await this.completeW7xGenerator(targetUri, destination, {
                displayTolerance: sample.displayTolerance,
                forceNewDocument: true,
                clearStaleRegionManifest: true
            });
            return;
        }
        this.setLoading(false);
        await this.completeImportedDocument(targetUri, destination, {
            displayTolerance: sample.displayTolerance,
            forceNewDocument: true,
            clearStaleRegionManifest: true
        });
    }

    /**
     * One-click exchange-file import: wrap a STEP/STP/IGES/IGS/BREP file as a
     * grounded assembly instance inside a real `.nuke-cad` document.
     *
     * The file is referenced, never converted into an editable feature tree.
     * The target document is the active one when it has a URI; otherwise the
     * user first chooses where to save it (a fresh document is created only
     * after that save prompt is confirmed). Cancelling either dialog leaves
     * the current document untouched. The first instance is grounded so the
     * assembly builder engages and the import renders immediately.
     *
     * With `copySource`, a file from outside the document folder is copied
     * into `<document-stem>.parts/` first, so the saved project is portable.
     */
    async importCadAsAssembly(options?: {
        displayTolerance?: number;
        forceNewDocument?: boolean;
        copySource?: boolean;
        clearStaleRegionManifest?: boolean;
        /** Build the valid-only W7-X generator instead of a single imported instance. */
        generator?: 'w7x';
    }): Promise<void> {
        // The template/sample picker is a modal NukeDialog; Theia's file
        // dialogs would open behind it. Close it before asking for any file.
        this.templatePickerOpen = false;
        this.update();
        await this.workspaceService.ready;
        let imported: URI | undefined;
        try {
            imported = await this.fileDialogService.showOpenDialog({
                title: 'Import CAD as Assembly',
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                filters: {
                    'CAD Exchange Files': ['step', 'stp', 'iges', 'igs', 'brep']
                }
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Failed to open the CAD file picker: ${message}`);
            return;
        }
        if (imported === undefined) {
            return;
        }
        const generator = options?.generator === 'w7x';
        // A generator always owns a fresh document, so reusing the active
        // document path is not offered even when forceNewDocument is unset.
        const targetUri = await this.chooseImportTarget(
            imported.path.name,
            options?.forceNewDocument === true || generator,
            generator ? { title: W7X_GENERATOR_DIALOG_TITLE, inputValue: W7X_GENERATOR_DEFAULT_NAME } : undefined
        );
        if (targetUri === undefined) {
            return;
        }
        if (generator) {
            await this.completeW7xGenerator(targetUri, imported, options);
            return;
        }
        await this.completeImportedDocument(targetUri, imported, options);
    }

    /**
     * Import an exchange file as editable body feature(s) instead of a frozen
     * assembly instance.
     *
     * The flow is copy → inspect → dialog → atomic commit: the source is
     * copied into `<document-stem>.parts/` (when it lives outside the document
     * folder), inspected without writing geometry artifacts, and only a
     * confirmed dialog calls `addImportBodies` (one undo entry), saves, and
     * rebuilds. Cancelling the picker, save prompt, dialog, or any failed step
     * leaves the document untouched. A document is created only after the save
     * path is confirmed and the import dialog is accepted; a unitless document
     * omits `targetUnits` so the source keeps its native numbers.
     */
    async importCadAsBody(): Promise<void> {
        this.templatePickerOpen = false;
        this.update();
        await this.workspaceService.ready;
        let imported: URI | undefined;
        try {
            imported = await this.fileDialogService.showOpenDialog({
                title: 'Import CAD as Body',
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                filters: {
                    'CAD Exchange Files': ['step', 'stp', 'iges', 'igs', 'brep']
                }
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Failed to open the CAD file picker: ${message}`);
            return;
        }
        if (imported === undefined) {
            return;
        }

        // Reuse the assembly save-path decision: keep an active document's URI
        // or ask where the document should live. No document is created yet, so
        // cancelling the prompt leaves the current document untouched.
        const targetUri = await this.chooseImportTarget(imported.path.name, false);
        if (targetUri === undefined) {
            return;
        }
        const hadDocument = this.documentStore.document !== undefined;
        const documentUnits = this.documentStore.document?.units;

        this.setLoading(true, `Inspecting ${imported.path.base}...`);
        let sourceUri: URI;
        let inspection: InspectImportSourceResult;
        try {
            sourceUri = await this.prepareImportBodySource(targetUri, imported);
            inspection = await this.inspectImportSourceForDialog(sourceUri.path.toString(), undefined, documentUnits);
        } catch (error) {
            this.setLoading(false);
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Failed to prepare '${imported.path.base}' for import: ${message}`);
            return;
        }
        this.setLoading(false);
        if (!inspection.success) {
            this.messageService.error(inspection.error || `Failed to inspect '${imported.path.base}'.`);
            return;
        }
        if (inspection.solids === undefined || inspection.solids.length === 0) {
            this.messageService.error(`'${imported.path.base}' contains no solids to import.`);
            return;
        }
        if (inspection.sourceHash === undefined) {
            this.messageService.error(`The inspection of '${imported.path.base}' did not return a source hash.`);
            return;
        }
        this.importBodyDialog = {
            inspection,
            sourcePath: sourceUri.path.toString(),
            relativeSourcePath: documentRelativeAssemblyPart(targetUri.path.toString(), sourceUri.path.toString()),
            sourceLabel: defaultImportBodyLabel(imported.path.base),
            documentUnits,
            targetUri,
            createDocument: !hadDocument
        };
        this.update();
    }

    /**
     * Build the valid-only, five-module W7-X generator project.
     *
     * Discoverability entry point for the command palette and CAD menu; the
     * example-project card is the primary route. Reuses the assembly picker
     * and forces a fresh document because the generator owns its complete
     * fifteen-body / fifty-five-instance project.
     */
    async createW7xGenerator(): Promise<void> {
        await this.importCadAsAssembly({ generator: 'w7x', forceNewDocument: true, copySource: true });
    }

    /**
     * Experimental W7-X coil-count study entry point.
     *
     * Reuses the generator's local-STEP source flow but never downloads: the
     * user chooses a local reference STEP, the study owns a fresh document,
     * and a modal report dialog decides the module count. Nothing is committed
     * until the dialog is confirmed.
     */
    async createW7xCoilStudy(): Promise<void> {
        this.templatePickerOpen = false;
        this.update();
        await this.workspaceService.ready;
        let imported: URI | undefined;
        try {
            imported = await this.fileDialogService.showOpenDialog({
                title: 'Create W7-X Coil Study',
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                filters: {
                    'CAD Exchange Files': ['step', 'stp']
                }
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Failed to open the CAD file picker: ${message}`);
            return;
        }
        if (imported === undefined) {
            return;
        }
        const targetUri = await this.chooseImportTarget(imported.path.name, true, {
            title: W7X_STUDY_DIALOG_TITLE,
            inputValue: W7X_STUDY_DEFAULT_NAME
        });
        if (targetUri === undefined) {
            return;
        }
        await this.prepareW7xCoilStudy(targetUri, imported);
    }

    /** Copy, inspect, and validate a source, then show the study report dialog. */
    private async prepareW7xCoilStudy(targetUri: URI, imported: URI): Promise<void> {
        this.setLoading(true, W7X_STUDY_INSPECTING_MESSAGE);
        let partSource: URI;
        let inspection: InspectImportSourceResult;
        try {
            partSource = await this.prepareImportBodySource(targetUri, imported);
            inspection = await this.backendService.inspectImportSource({
                sourcePath: partSource.path.toString(),
                sourceUnit: 'm',
                targetUnits: 'm',
                maxSolids: W7X_IMPORT_MAX_SOLIDS
            });
        } catch (error) {
            this.setLoading(false);
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Failed to prepare '${imported.path.base}' for the W7-X coil study: ${message}`);
            return;
        }

        if (inspection.success === false) {
            this.setLoading(false);
            this.messageService.error(
                inspection.error || `Failed to inspect '${imported.path.base}' for the W7-X coil study. No document was created.`
            );
            return;
        }
        const validation = validateW7xInspection(inspection, W7X_GEOMETRY_ASSET);
        if (!validation.valid) {
            this.setLoading(false);
            const details = validation.mismatches
                .slice(0, 8)
                .map((mismatch) => mismatch.message)
                .join(' ');
            const remaining = validation.mismatches.length - 8;
            const suffix = remaining > 0 ? ` (+${remaining} more mismatch${remaining === 1 ? '' : 'es'})` : '';
            this.messageService.error(
                `This STEP does not match the validated W7-X reference inventory; no document was created. ${details}${suffix}`
            );
            return;
        }
        if (inspection.sourceHash === undefined || inspection.sourceSize === undefined) {
            this.setLoading(false);
            this.messageService.error(
                `The W7-X inspection of '${imported.path.base}' did not return a source hash and size. No document was created.`
            );
            return;
        }
        if (
            inspection.sourceHash !== W7X_GEOMETRY_ASSET.source.sourceHash ||
            inspection.sourceSize !== W7X_GEOMETRY_ASSET.source.sourceSize
        ) {
            this.setLoading(false);
            this.messageService.error(
                `The W7-X coil study requires the pinned reference STEP ` +
                    `(SHA-256 ${W7X_GEOMETRY_ASSET.source.sourceHash}, ${W7X_GEOMETRY_ASSET.source.sourceSize} bytes); ` +
                    `this source has SHA-256 ${inspection.sourceHash}, ${inspection.sourceSize} bytes. No document was created.`
            );
            return;
        }

        const source = {
            sourcePath: documentRelativeAssemblyPart(targetUri.path.toString(), partSource.path.toString()),
            sourceHash: inspection.sourceHash,
            sourceSize: inspection.sourceSize,
            sourceFormat: inspection.sourceFormat ?? inferImportSourceFormat(partSource.path.toString()),
            sourceUnit: 'm' as const
        };
        const reports = {} as Record<W7xStudyModuleCount, W7xCoilStudyReport>;
        try {
            for (const moduleCount of W7X_STUDY_MODULE_COUNTS) {
                const plan = planW7xCoilStudy(source, moduleCount);
                const planError = this.w7xStudyPlanError(plan, moduleCount);
                if (planError !== undefined) {
                    throw new Error(planError);
                }
                reports[moduleCount] = plan.designStudy.report;
            }
        } catch (error) {
            this.setLoading(false);
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`The committed W7-X coil-study report is inconsistent: ${message}. No document was created.`);
            return;
        }

        this.w7xStudyDialog = {
            targetUri,
            sourcePath: partSource.path.toString(),
            relativeSourcePath: source.sourcePath,
            sourceHash: source.sourceHash,
            sourceSize: source.sourceSize,
            sourceFormat: source.sourceFormat,
            sourceLabel: imported.path.base,
            reports
        };
        this.setLoading(false);
        this.update();
    }

    /** Validate one study plan's inventory before any store mutation. */
    private w7xStudyPlanError(plan: ReturnType<typeof planW7xCoilStudy>, moduleCount: W7xStudyModuleCount): string | undefined {
        const expectedCoils = W7X_GEOMETRY_ASSET.coilShapes.length * moduleCount;
        const expectedShells = W7X_GEOMETRY_ASSET.shells.length;
        const coilInstances = plan.instances.filter((instance) => instance.kind === 'coil').length;
        const shellInstances = plan.instances.length - coilInstances;
        const bodyLabels = new Set(plan.bodies.map((body) => body.label));
        const instanceIds = new Set(plan.instances.map((instance) => instance.id));
        if (plan.bodies.length !== W7X_STUDY_BODY_COUNT) {
            return `expected ${W7X_STUDY_BODY_COUNT} bodies, planned ${plan.bodies.length}`;
        }
        if (bodyLabels.size !== plan.bodies.length) {
            return 'planned bodies contain duplicate labels';
        }
        if (coilInstances !== expectedCoils || shellInstances !== expectedShells) {
            return `expected ${expectedCoils} coil + ${expectedShells} shell instances, planned ${coilInstances} + ${shellInstances}`;
        }
        if (instanceIds.size !== plan.instances.length) {
            return 'planned instances contain duplicate ids';
        }
        if (plan.designStudy.report.moduleCount !== moduleCount) {
            return `report is for ${plan.designStudy.report.moduleCount} modules, expected ${moduleCount}`;
        }
        return undefined;
    }

    /** Close the study dialog without touching the document. */
    protected readonly handleCancelW7xStudy = (): void => {
        if (this.w7xStudyBusy) {
            return;
        }
        this.w7xStudyDialog = undefined;
        this.update();
    };

    /**
     * Commit a confirmed study: create the document, mark it as a design study,
     * add the fifteen bodies and 40/50/60 coil + 5 shell instances, then save
     * and rebuild once. Every validation failure returns before the document is
     * created; dialog state survives a failed commit so the user can retry.
     */
    protected async handleW7xStudyConfirm(moduleCount: W7xStudyModuleCount): Promise<void> {
        const dialog = this.w7xStudyDialog;
        if (dialog === undefined || this.w7xStudyBusy) {
            return;
        }
        this.w7xStudyBusy = true;
        this.update();
        const loadingMessage = `Building W7-X coil study (${moduleCount} modules)…`;
        this.setLoading(true, loadingMessage);
        try {
            const plan = planW7xCoilStudy(
                {
                    sourcePath: dialog.relativeSourcePath,
                    sourceHash: dialog.sourceHash,
                    sourceSize: dialog.sourceSize,
                    ...(dialog.sourceFormat !== undefined ? { sourceFormat: dialog.sourceFormat } : {}),
                    sourceUnit: 'm'
                },
                moduleCount
            );
            const planError = this.w7xStudyPlanError(plan, moduleCount);
            if (planError !== undefined) {
                this.messageService.error(`The W7-X coil-study plan is inconsistent: ${planError}. No document was created.`);
                return;
            }

            const documentName = dialog.targetUri.path.name.length > 0 ? dialog.targetUri.path.name : W7X_STUDY_DEFAULT_NAME;
            this.w7xStudyDialog = undefined;
            this.update();
            const proceed = await this.confirmDocumentReplacement(`create ${documentName}`);
            if (!proceed) {
                this.w7xStudyDialog = dialog;
                this.update();
                return;
            }
            // A study can reuse the name of an older document; its material
            // sidecar would reference selectors the new assembly does not have.
            await this.removeStaleRegionManifest(dialog.targetUri);
            this.clearViewportModel();
            const created = this.documentStore.createDocument(documentName);
            if (!created.success) {
                this.messageService.error(created.error || 'Failed to create the W7-X coil-study document.');
                return;
            }
            const units = this.documentStore.setUnits('m');
            if (!units.success) {
                this.messageService.error(`Failed to set the W7-X coil-study units: ${units.error || 'unknown error'}`);
                return;
            }
            const tolerance = this.documentStore.setDisplayTolerance(W7X_GEOMETRY_ASSET.source.displayTolerance);
            if (!tolerance.success) {
                this.messageService.error(`Failed to set the W7-X coil-study display tolerance: ${tolerance.error || 'unknown error'}`);
                return;
            }
            const overlap = this.documentStore.setOverlapCheck(false);
            if (!overlap.success) {
                this.messageService.error(`Failed to configure the W7-X coil-study overlap gate: ${overlap.error || 'unknown error'}`);
                return;
            }
            const designStudy: W7xCoilStudy = plan.designStudy;
            const study = this.documentStore.setDesignStudy(designStudy);
            if (!study.success) {
                this.messageService.error(`Failed to mark the W7-X coil-study document: ${study.error || 'unknown error'}`);
                return;
            }

            const added = this.documentStore.addImportBodies({ bodies: mapW7xPlanToImports(plan) });
            if (!added.success) {
                this.messageService.error(`Failed to add the W7-X coil-study bodies: ${added.error || 'unknown error'}`);
                return;
            }
            let instanceDrafts;
            try {
                const bodyIdsByLabel = mapW7xBodyIds(plan, added.value?.bodyIds ?? []);
                instanceDrafts = mapW7xPlanToInstances(plan, bodyIdsByLabel);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                this.messageService.error(`Failed to map the W7-X coil-study instances: ${message}`);
                return;
            }
            const instances = this.documentStore.addAssemblyInstances(instanceDrafts, plan.groundedInstanceId);
            if (!instances.success) {
                this.messageService.error(`Failed to add the W7-X coil-study instances: ${instances.error || 'unknown error'}`);
                return;
            }

            this.documentStore.setUri(dialog.targetUri.toString());
            this.w7xStudyDialog = undefined;
            this.clearSaveRebuildTimer();
            this.buildStale = false;
            this.rebuildTracker.reset();
            this.update();

            try {
                if ((await this.saveDocument(false)) === false) {
                    return;
                }
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                this.messageService.error(`Failed to save the W7-X coil-study document: ${message}`);
                return;
            }
            try {
                await this.rebuildDocument(false, loadingMessage);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                this.messageService.error(`Failed to build the W7-X coil study: ${message}`);
                return;
            }
            if (this.buildError === undefined) {
                const coilCount = plan.instances.filter((instance) => instance.kind === 'coil').length;
                const shellCount = plan.instances.length - coilCount;
                this.messageService.info(
                    `W7-X coil study ready: ${plan.bodies.length} imported bodies and ${plan.instances.length} instances ` +
                        `(${coilCount} coils + ${shellCount} shells) across ${moduleCount} modules. ` +
                        'Design study: simulation export is disabled.'
                );
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Failed to create the W7-X coil study: ${message}`);
        } finally {
            this.w7xStudyBusy = false;
            this.setLoading(false);
            this.update();
        }
    }

    /**
     * Create the self-contained W7-X native coil shape study.
     *
     * No source file is read: ten committed reference centerlines become ten
     * editable `coilSweep` bodies, replicated across the five locked modules.
     * The user first chooses where the `.nuke-cad` lives, then confirms the
     * section parameters; cancelling either step changes nothing.
     */
    async createW7xShapeStudy(): Promise<void> {
        this.templatePickerOpen = false;
        this.update();
        await this.workspaceService.ready;
        const targetUri = await this.chooseImportTarget(W7X_SHAPE_STUDY_DEFAULT_NAME, true, {
            title: W7X_SHAPE_STUDY_DIALOG_TITLE,
            inputValue: W7X_SHAPE_STUDY_DEFAULT_NAME
        });
        if (targetUri === undefined) {
            return;
        }
        this.w7xShapeStudyDialog = { targetUri };
        this.update();
    }

    /** Close the shape-study dialog without touching the document. */
    protected readonly handleCancelW7xShapeStudy = (): void => {
        if (this.w7xShapeStudyBusy) {
            return;
        }
        this.w7xShapeStudyDialog = undefined;
        this.update();
    };

    /**
     * Commit a confirmed shape study: plan the complete document from the
     * committed asset (nothing is mutated yet), install it atomically with
     * `loadDocument`, point it at the chosen save target, then save and rebuild
     * once. A planning/validation failure returns before the active document is
     * touched.
     */
    protected async handleW7xShapeStudyConfirm(config: W7xShapeStudyConfig): Promise<void> {
        const dialog = this.w7xShapeStudyDialog;
        if (dialog === undefined || this.w7xShapeStudyBusy) {
            return;
        }
        this.w7xShapeStudyBusy = true;
        this.update();
        this.setLoading(true, W7X_SHAPE_STUDY_LOADING_MESSAGE);
        try {
            const documentName = dialog.targetUri.path.name.length > 0 ? dialog.targetUri.path.name : W7X_SHAPE_DEFAULT_NAME;
            const document = createW7xShapeStudyDocument(documentName, config);
            const planError = this.w7xShapeStudyPlanError(document);
            if (planError !== undefined) {
                this.messageService.error(`The W7-X coil shape-study plan is inconsistent: ${planError}. No document was created.`);
                return;
            }

            this.w7xShapeStudyDialog = undefined;
            this.update();
            const proceed = await this.confirmDocumentReplacement(`create ${documentName}`);
            if (!proceed) {
                this.w7xShapeStudyDialog = dialog;
                this.update();
                return;
            }
            this.clearViewportModel();
            const loaded = this.documentStore.loadDocument(document);
            if (!loaded.success) {
                this.messageService.error(
                    `Failed to install the W7-X coil shape-study document: ${loaded.error || 'validation failed'}. No document was created.`
                );
                return;
            }
            this.documentStore.setUri(dialog.targetUri.toString());
            this.w7xShapeStudyDialog = undefined;
            this.clearSaveRebuildTimer();
            this.buildStale = false;
            this.rebuildTracker.reset();
            this.update();

            try {
                if ((await this.saveDocument(false)) === false) {
                    return;
                }
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                this.messageService.error(`Failed to save the W7-X coil shape-study document: ${message}`);
                return;
            }
            try {
                await this.rebuildDocument(false, W7X_SHAPE_STUDY_LOADING_MESSAGE);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                this.messageService.error(`Failed to build the W7-X coil shape study: ${message}`);
                return;
            }
            if (this.buildError === undefined) {
                this.messageService.info(
                    `W7-X coil shape study ready: ${W7X_SHAPE_BODY_COUNT} native coil bodies and ${W7X_SHAPE_INSTANCE_COUNT} ` +
                        'instances across 5 modules. Native sweeps approximate the reference B-rep; simulation export is disabled.'
                );
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Failed to create the W7-X coil shape study: ${message}. No document was created.`);
        } finally {
            this.w7xShapeStudyBusy = false;
            this.setLoading(false);
            this.update();
        }
    }

    /** Validate the planned shape-study inventory before installing it. */
    private w7xShapeStudyPlanError(document: NukeCadDocument): string | undefined {
        if (document.designStudy?.kind !== 'w7x-coil-shape-study') {
            return 'missing the w7x-coil-shape-study design marker';
        }
        if (document.bodies.length !== W7X_SHAPE_BODY_COUNT) {
            return `expected ${W7X_SHAPE_BODY_COUNT} bodies, planned ${document.bodies.length}`;
        }
        if (document.curves.length !== W7X_SHAPE_BODY_COUNT) {
            return `expected ${W7X_SHAPE_BODY_COUNT} centerline curves, planned ${document.curves.length}`;
        }
        if (document.features.length !== W7X_SHAPE_BODY_COUNT) {
            return `expected ${W7X_SHAPE_BODY_COUNT} coil sweeps, planned ${document.features.length}`;
        }
        if (document.features.some((feature) => feature.type !== 'coilSweep')) {
            return 'planned features must all be coilSweep';
        }
        const instances = document.assembly?.instances ?? [];
        if (instances.length !== W7X_SHAPE_INSTANCE_COUNT) {
            return `expected ${W7X_SHAPE_INSTANCE_COUNT} coil instances, planned ${instances.length}`;
        }
        if (new Set(instances.map((instance) => instance.id)).size !== instances.length) {
            return 'planned instances contain duplicate ids';
        }
        return undefined;
    }

    /**
     * Copy an imported exchange source into `<document-stem>.parts/` when it
     * lives outside the document folder. Path planning is shared with the
     * assembly importer (`importedPartStorage`/`projectPartPath`); a source
     * already inside the document folder is referenced in place.
     */
    private async prepareImportBodySource(targetUri: URI, imported: URI): Promise<URI> {
        const storage = importedPartStorage(targetUri.path.toString(), imported.path.toString());
        if (!storage.copy || storage.folder === undefined) {
            return imported;
        }
        const folder = targetUri.withPath(storage.folder);
        const destination = targetUri.withPath(storage.target);
        if (!(await this.fileService.exists(folder))) {
            await this.fileService.createFolder(folder);
        }
        await this.fileService.copy(imported, destination, { overwrite: true });
        return destination;
    }

    /** Inspect a source with the body-import caps; unit fields are omitted when absent. */
    private inspectImportSourceForDialog(
        sourcePath: string,
        sourceUnit: 'mm' | 'cm' | 'm' | undefined,
        targetUnits: DocumentUnits | undefined
    ): Promise<InspectImportSourceResult> {
        const request: InspectImportSourceRequest = {
            sourcePath,
            maxSolids: 500,
            ...(sourceUnit !== undefined ? { sourceUnit } : {}),
            ...(targetUnits !== undefined ? { targetUnits } : {})
        };
        return this.backendService.inspectImportSource(request);
    }

    /** Close the import-body dialog without touching the document. */
    protected readonly handleCancelImportBody = (): void => {
        if (this.importBodyBusy) {
            return;
        }
        this.importBodyDialog = undefined;
        this.update();
    };

    /**
     * Commit the import-body dialog choice: re-inspect on a source-unit
     * override (so signatures match the builder's effective unit), build the
     * atomic draft batch, create the document only when needed, and save /
     * rebuild once. A failed step leaves the document unmutated.
     */
    protected async handleImportBodyConfirm(choice: ImportBodyChoice): Promise<void> {
        const dialog = this.importBodyDialog;
        if (dialog === undefined || this.importBodyBusy) {
            return;
        }
        this.importBodyBusy = true;
        this.update();
        try {
            let inspection = dialog.inspection;
            if (choice.sourceUnit !== undefined) {
                inspection = await this.inspectImportSourceForDialog(dialog.sourcePath, choice.sourceUnit, dialog.documentUnits);
                if (!inspection.success) {
                    this.messageService.error(inspection.error || 'Failed to re-inspect the import source with the selected source unit.');
                    return;
                }
            }
            const sourceFormat = inspection.sourceFormat ?? inferImportSourceFormat(dialog.sourcePath);
            const plan = planImportBodies(
                {
                    sourcePath: dialog.relativeSourcePath,
                    sourceHash: inspection.sourceHash ?? '',
                    sourceSize: inspection.sourceSize,
                    sourceFormat,
                    maxSolids: 500
                },
                choice,
                inspection.solids ?? [],
                this.documentStore.document?.bodies.map((body) => body.name) ?? []
            );
            if (!plan.ok) {
                this.messageService.error(plan.error);
                return;
            }
            if (dialog.createDocument) {
                const name = dialog.targetUri.path.name.length > 0 ? dialog.targetUri.path.name : dialog.sourceLabel;
                if (this.documentStore.hasDocument) {
                    this.importBodyDialog = undefined;
                    this.update();
                    const proceed = await this.confirmDocumentReplacement(`create ${name}`);
                    if (!proceed) {
                        this.importBodyDialog = dialog;
                        this.update();
                        return;
                    }
                }
                this.clearViewportModel();
                const created = this.documentStore.createDocument(name);
                if (!created.success) {
                    this.messageService.error(created.error || 'Failed to create the CAD document.');
                    return;
                }
            }
            const added = this.documentStore.addImportBodies({ bodies: plan.drafts });
            if (!added.success) {
                this.messageService.error(added.error || 'Failed to add the imported bodies.');
                return;
            }
            if (this.documentStore.uri !== dialog.targetUri.toString()) {
                this.documentStore.setUri(dialog.targetUri.toString());
            }
            const bodyCount = added.value?.bodyIds.length ?? plan.drafts.length;

            this.importBodyDialog = undefined;
            this.clearSaveRebuildTimer();
            this.buildStale = false;
            this.rebuildTracker.reset();
            this.update();

            try {
                if ((await this.saveDocument(false)) === false) {
                    return;
                }
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                this.messageService.error(`Failed to save the CAD document: ${message}`);
                return;
            }
            try {
                await this.rebuildDocument();
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                this.messageService.error(`Failed to build the imported body: ${message}`);
                return;
            }
            this.messageService.info(`Imported ${bodyCount} bod${bodyCount === 1 ? 'y' : 'ies'} from ${dialog.sourceLabel}.`);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Failed to import the CAD body: ${message}`);
        } finally {
            this.importBodyBusy = false;
            this.update();
        }
    }

    /**
     * Manual freshness pass for imported sources (Phase 1 has no watcher).
     *
     * Every unique `sourcePath` is re-inspected; a changed SHA-256/size calls
     * `refreshImportSource` (which updates all features sharing that source in
     * one commit), then the document saves and rebuilds once. Multiple unique
     * sources produce one store commit per source because the store's refresh
     * mutation is per-source; unchanged sources stay untouched.
     */
    async refreshImportSources(): Promise<void> {
        const doc = this.documentStore.document;
        if (doc === undefined) {
            this.messageService.warn('Open a CAD document before refreshing imported sources.');
            return;
        }
        if (this.documentStore.uri === undefined) {
            this.messageService.warn('Save the CAD document before refreshing imported sources.');
            return;
        }
        const sources = new Map<string, { sourcePath: string; hash?: string; size?: number }>();
        for (const feature of doc.features) {
            if (feature.type !== 'import') {
                continue;
            }
            const params = feature.params as { sourcePath?: unknown; sourceHash?: unknown; sourceSize?: unknown };
            if (typeof params.sourcePath !== 'string' || params.sourcePath.length === 0) {
                continue;
            }
            const hash = typeof params.sourceHash === 'string' ? params.sourceHash : undefined;
            const size = typeof params.sourceSize === 'number' ? params.sourceSize : undefined;
            const existing = sources.get(params.sourcePath);
            if (existing === undefined) {
                sources.set(params.sourcePath, { sourcePath: params.sourcePath, hash, size });
            } else if (existing.hash !== hash || existing.size !== size) {
                // Same source recorded with different identities: always refresh.
                sources.set(params.sourcePath, { sourcePath: params.sourcePath });
            }
        }
        if (sources.size === 0) {
            this.messageService.warn('This document has no imported CAD sources to refresh.');
            return;
        }
        const documentUri = new URI(this.documentStore.uri);
        const failures: string[] = [];
        let changedSources = 0;
        let changedFeatures = 0;
        for (const source of sources.values()) {
            const base = importSourceBaseName(source.sourcePath);
            const absolute = this.resolveImportSourcePath(documentUri, source.sourcePath);
            if (absolute === undefined) {
                failures.push(`${base}: relative source without a document path`);
                continue;
            }
            try {
                const inspection = await this.backendService.inspectImportSource({ sourcePath: absolute, maxSolids: 500 });
                if (!inspection.success || inspection.sourceHash === undefined || inspection.sourceSize === undefined) {
                    failures.push(`${base}: ${inspection.error ?? 'inspection returned no hash/size'}`);
                    continue;
                }
                if (inspection.sourceHash === source.hash && inspection.sourceSize === source.size) {
                    continue;
                }
                const refreshed = this.documentStore.refreshImportSource(source.sourcePath, inspection.sourceHash, inspection.sourceSize);
                if (!refreshed.success) {
                    failures.push(`${base}: ${refreshed.error ?? 'refresh failed'}`);
                    continue;
                }
                changedSources += 1;
                changedFeatures += refreshed.value?.featureIds.length ?? 0;
            } catch (error) {
                failures.push(`${base}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        if (changedSources > 0) {
            try {
                if ((await this.saveDocument(false)) === false) {
                    return;
                }
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                this.messageService.error(`Failed to save the refreshed CAD document: ${message}`);
                return;
            }
            try {
                await this.rebuildDocument();
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                this.messageService.error(`Failed to rebuild the refreshed CAD document: ${message}`);
                return;
            }
            this.messageService.info(
                `Refreshed ${changedSources} import source${changedSources === 1 ? '' : 's'} (${changedFeatures} feature${
                    changedFeatures === 1 ? '' : 's'
                }).`
            );
        } else if (failures.length === 0) {
            this.messageService.info('Import sources are up to date.');
        }
        if (failures.length > 0) {
            this.messageService.warn(
                `Could not refresh ${failures.length} import source${failures.length === 1 ? '' : 's'}: ${failures.join('; ')}`
            );
        }
    }

    /** Resolve a stored source path against the saved document directory. */
    private resolveImportSourcePath(documentUri: URI, sourcePath: string): string | undefined {
        if (sourcePath.startsWith('./') || sourcePath.startsWith('../')) {
            return documentUri.parent.resolve(sourcePath).normalizePath().path.toString();
        }
        return documentUri.withPath(sourcePath).normalizePath().path.toString();
    }

    /** Ask where a new imported document should live, or reuse the active one. */
    private async chooseImportTarget(
        fileName: string,
        forceNewDocument: boolean,
        save?: { title: string; inputValue: string }
    ): Promise<URI | undefined> {
        if (!forceNewDocument && this.documentStore.uri !== undefined) {
            return new URI(this.documentStore.uri);
        }
        const stem = fileName.replace(/\.(step|stp|iges|igs|brep)$/i, '') || 'assembly';
        try {
            const requested = await this.fileDialogService.showSaveDialog({
                title: save?.title ?? 'Save CAD Document',
                inputValue: save?.inputValue ?? `${stem}.nuke-cad`,
                filters: { 'CAD Document': ['nuke-cad'] }
            });
            return requested?.withPath(ensureNukeCadExtension(requested.path.toString()));
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Failed to open the CAD save dialog: ${message}`);
            return undefined;
        }
    }

    /**
     * Build the valid-only W7-X generator document from a reference STEP.
     *
     * Copy → inspect on the metre source unit → validate every index, face
     * count, and volume against the committed inventory → only then
     * create a fresh document. A mismatched source (or a failed inspection)
     * returns before any document is created or mutated, so there is never
     * partial geometry. The fifteen imported bodies and fifty-five assembly
     * instances commit in two store batches, then the project saves and
     * rebuilds once. The module count is locked to the validated five-module
     * asset; `options` mirrors {@link completeImportedDocument} for the sample
     * routes but the generator always owns units, display tolerance, and the
     * overlap gate.
     */
    private async completeW7xGenerator(
        targetUri: URI,
        imported: URI,
        options?: {
            displayTolerance?: number;
            forceNewDocument?: boolean;
            copySource?: boolean;
            clearStaleRegionManifest?: boolean;
        }
    ): Promise<void> {
        this.setLoading(true, W7X_GENERATOR_LOADING_MESSAGE);
        let partSource: URI;
        let inspection: InspectImportSourceResult;
        try {
            partSource = await this.prepareImportBodySource(targetUri, imported);
            inspection = await this.backendService.inspectImportSource({
                sourcePath: partSource.path.toString(),
                sourceUnit: 'm',
                targetUnits: 'm',
                maxSolids: W7X_IMPORT_MAX_SOLIDS
            });
        } catch (error) {
            this.setLoading(false);
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Failed to prepare '${imported.path.base}' for the W7-X generator: ${message}`);
            return;
        }

        if (inspection.success === false) {
            this.setLoading(false);
            this.messageService.error(
                inspection.error || `Failed to inspect '${imported.path.base}' for the W7-X generator. No document was created.`
            );
            return;
        }
        const validation = validateW7xInspection(inspection, W7X_GEOMETRY_ASSET);
        if (!validation.valid) {
            this.setLoading(false);
            const details = validation.mismatches
                .slice(0, 8)
                .map((mismatch) => mismatch.message)
                .join(' ');
            const remaining = validation.mismatches.length - 8;
            const suffix = remaining > 0 ? ` (+${remaining} more mismatch${remaining === 1 ? '' : 'es'})` : '';
            this.messageService.error(
                `This STEP does not match the validated W7-X reference inventory; no document was created. ${details}${suffix}`
            );
            return;
        }
        if (inspection.sourceHash === undefined || inspection.sourceSize === undefined) {
            this.setLoading(false);
            this.messageService.error(
                `The W7-X inspection of '${imported.path.base}' did not return a source hash and size. No document was created.`
            );
            return;
        }

        const plan = planW7xGenerator({
            sourcePath: documentRelativeAssemblyPart(targetUri.path.toString(), partSource.path.toString()),
            sourceHash: inspection.sourceHash,
            sourceSize: inspection.sourceSize,
            sourceFormat: inspection.sourceFormat ?? inferImportSourceFormat(partSource.path.toString()),
            sourceUnit: 'm'
        });
        const bodyLabels = new Set(plan.bodies.map((body) => body.label));
        const instanceIds = new Set(plan.instances.map((instance) => instance.id));
        if (
            plan.bodies.length !== W7X_GENERATOR_BODY_COUNT ||
            plan.instances.length !== W7X_GENERATOR_INSTANCE_COUNT ||
            bodyLabels.size !== plan.bodies.length ||
            instanceIds.size !== plan.instances.length
        ) {
            this.setLoading(false);
            this.messageService.error(
                `The committed W7-X inventory produced ${plan.bodies.length} bodies and ${plan.instances.length} instances ` +
                    `(expected ${W7X_GENERATOR_BODY_COUNT} and ${W7X_GENERATOR_INSTANCE_COUNT} with unique ids). No document was created.`
            );
            return;
        }

        // A new generator can reuse the name of an older document. Its
        // material sidecar would reference selectors that the new assembly
        // does not have, so clear it before writing the replacement.
        await this.removeStaleRegionManifest(targetUri);

        const documentName = targetUri.path.name.length > 0 ? targetUri.path.name : W7X_GENERATOR_DEFAULT_NAME;
        this.clearViewportModel();
        const created = this.documentStore.createDocument(documentName);
        if (!created.success) {
            this.setLoading(false);
            this.messageService.error(created.error || 'Failed to create the W7-X generator document.');
            return;
        }
        const units = this.documentStore.setUnits('m');
        if (!units.success) {
            this.setLoading(false);
            this.messageService.error(`Failed to set the W7-X generator units: ${units.error || 'unknown error'}`);
            return;
        }
        const tolerance = this.documentStore.setDisplayTolerance(W7X_GEOMETRY_ASSET.source.displayTolerance);
        if (!tolerance.success) {
            this.setLoading(false);
            this.messageService.error(`Failed to set the W7-X generator display tolerance: ${tolerance.error || 'unknown error'}`);
            return;
        }
        const overlap = this.documentStore.setOverlapCheck(false);
        if (!overlap.success) {
            this.setLoading(false);
            this.messageService.error(`Failed to configure the W7-X generator overlap gate: ${overlap.error || 'unknown error'}`);
            return;
        }

        const added = this.documentStore.addImportBodies({ bodies: mapW7xPlanToImports(plan) });
        if (!added.success) {
            this.setLoading(false);
            this.messageService.error(`Failed to add the W7-X generator bodies: ${added.error || 'unknown error'}`);
            return;
        }
        let instanceDrafts;
        try {
            const bodyIdsByLabel = mapW7xBodyIds(plan, added.value?.bodyIds ?? []);
            instanceDrafts = mapW7xPlanToInstances(plan, bodyIdsByLabel);
        } catch (error) {
            this.setLoading(false);
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Failed to map the W7-X generator instances: ${message}`);
            return;
        }
        const instances = this.documentStore.addAssemblyInstances(instanceDrafts, plan.groundedInstanceId);
        if (!instances.success) {
            this.setLoading(false);
            this.messageService.error(`Failed to add the W7-X generator instances: ${instances.error || 'unknown error'}`);
            return;
        }

        this.documentStore.setUri(targetUri.toString());
        this.clearSaveRebuildTimer();
        this.buildStale = false;
        this.rebuildTracker.reset();
        this.update();

        try {
            if ((await this.saveDocument(false)) === false) {
                return;
            }
        } catch (error) {
            this.setLoading(false);
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Failed to save the W7-X generator document: ${message}`);
            return;
        }
        try {
            await this.rebuildDocument(false, W7X_GENERATOR_LOADING_MESSAGE);
        } catch (error) {
            this.setLoading(false);
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Failed to build the W7-X generator: ${message}`);
            return;
        }
        if (this.buildError === undefined) {
            const coilCount = plan.instances.filter((instance) => instance.kind === 'coil').length;
            const shellCount = plan.instances.length - coilCount;
            this.messageService.info(
                `W7-X generator ready: ${plan.bodies.length} imported bodies and ${plan.instances.length} instances ` +
                    `(${coilCount} coils + ${shellCount} shells) across ${plan.moduleCount} modules. ` +
                    'Module count is fixed to the validated 5-module layout.'
            );
        }
    }

    /**
     * Remove a material sidecar left by an older document at the same path.
     *
     * Used before a fresh external sample replaces a document with the same
     * stem; the old selectors would otherwise produce a misleading build
     * warning. Failures are warnings because the new geometry still builds.
     */
    private async removeStaleRegionManifest(targetUri: URI): Promise<void> {
        const manifestPath = `${targetUri.path.toString().replace(/\.[^/.]*$/, '')}.regions.json`;
        const manifestUri = targetUri.withPath(manifestPath);
        try {
            if (await this.fileService.exists(manifestUri)) {
                await this.fileService.delete(manifestUri, { useTrash: true });
                this.messageService.warn(`Removed stale region manifest ${manifestUri.path.base} from the previous document.`);
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.warn(`Could not remove stale region manifest ${manifestUri.path.base}: ${message}`);
        }
    }

    /**
     * Install one exchange-file source into a document: optionally copy it
     * into the project folder, create the document, ground the instance, set
     * the display tolerance, save, and rebuild. Shared by the file-picker and
     * download paths so both produce identical documents.
     */
    private async completeImportedDocument(
        targetUri: URI,
        imported: URI,
        options?: {
            displayTolerance?: number;
            forceNewDocument?: boolean;
            copySource?: boolean;
            clearStaleRegionManifest?: boolean;
        }
    ): Promise<void> {
        if (options?.forceNewDocument === true && this.documentStore.hasDocument) {
            const proceed = await this.confirmDocumentReplacement(`import ${imported.path.base}`);
            if (!proceed) {
                return;
            }
        }
        let partSource = imported;
        if (options?.copySource === true) {
            const storage = importedPartStorage(targetUri.path.toString(), imported.path.toString());
            if (storage.copy && storage.folder !== undefined) {
                const folder = targetUri.withPath(storage.folder);
                const destination = targetUri.withPath(storage.target);
                try {
                    if (!(await this.fileService.exists(folder))) {
                        await this.fileService.createFolder(folder);
                    }
                    await this.fileService.copy(imported, destination, { overwrite: true });
                    partSource = destination;
                    this.messageService.info(
                        `Stored ${imported.path.base} in ${folder.path.toString()} so the project folder is self-contained.`
                    );
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    this.messageService.error(`Failed to copy '${imported.path.base}' into the project folder: ${message}`);
                    return;
                }
            }
        }

        if (options?.clearStaleRegionManifest === true) {
            await this.removeStaleRegionManifest(targetUri);
        }

        if (options?.forceNewDocument === true || this.documentStore.document === undefined) {
            const name = targetUri.path.name.length > 0 ? targetUri.path.name : imported.path.name;
            this.clearViewportModel();
            const created = this.documentStore.createDocument(name);
            if (!created.success) {
                this.messageService.error(created.error || 'Failed to create the CAD document.');
                return;
            }
        }

        const part = documentRelativeAssemblyPart(targetUri.path.toString(), partSource.path.toString());
        const added = this.documentStore.addInstance(part);
        if (!added.success) {
            this.messageService.error(`Failed to add '${imported.path.base}' as an assembly instance: ${added.error || 'unknown error'}`);
            return;
        }
        const instanceId = added.value!;
        const assembly = this.documentStore.document !== undefined ? getAssemblySection(this.documentStore.document) : undefined;
        if (assembly !== undefined && assembly.groundedInstanceId === '') {
            const grounded = this.documentStore.setGrounded(instanceId);
            if (!grounded.success) {
                this.messageService.error(`Failed to ground the imported assembly instance: ${grounded.error || 'unknown error'}`);
                return;
            }
        }
        if (options?.displayTolerance !== undefined) {
            const tolerance = this.documentStore.setDisplayTolerance(options.displayTolerance);
            if (!tolerance.success) {
                this.messageService.error(`Failed to set the import display tolerance: ${tolerance.error || 'unknown error'}`);
                return;
            }
        }
        this.documentStore.setUri(targetUri.toString());
        try {
            if ((await this.saveDocument(false)) === false) {
                return;
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Failed to save the CAD document: ${message}`);
            return;
        }
        this.clearSaveRebuildTimer();
        this.buildStale = false;
        this.rebuildTracker.reset();
        this.update();
        try {
            await this.rebuildDocument();
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Failed to build the imported assembly: ${message}`);
        }
    }

    protected readonly handleEditFeature = (id: string, params: FeatureParams): boolean => {
        // Pad (and the standalone Pocket/Revolve/Groove/Fillet/Chamfer
        // editors) submit a complete draft: returning to Sketch normal or a
        // blind end removes optional keys instead of shallow-merging stale ones.
        const type = this.featureCreationType;
        const exact =
            type === 'pad' || type === 'pocket' || type === 'revolve' || type === 'groove' || type === 'fillet' || type === 'chamfer';
        const result = exact
            ? this.documentStore.replaceFeatureParamsBatch([{ id, params }])
            : this.documentStore.updateFeatureParams(id, params);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to update feature.');
            return false;
        }
        if (type === 'pad' && this.documentStore.selection.selectedFeatureId !== id) {
            this.documentStore.selectFeature(id);
        }
        this.scheduleDocumentRebuild([id]);
        return true;
    };

    protected readonly handleAddFeature = (type: FeatureType, params: FeatureParams): boolean => {
        const doc = this.documentStore.document;
        if (doc === undefined) {
            return false;
        }
        const paramsRecord = params as Record<string, unknown>;

        // Sketch-free types (booleans, dress-ups, patterns, primitive, …) are
        // classified in the command registry so the start guard and this
        // submit guard cannot drift.
        const isBoolean = type === 'booleanFuse' || type === 'booleanCut' || type === 'booleanCommon';
        const isPatternOrMirrorOrHole = type === 'linearPattern' || type === 'circularPattern' || type === 'mirror' || type === 'hole';
        const sketchFree = !featureCreationRequiresSketch(type);
        const sketchId = sketchFree ? undefined : this.documentStore.selection.selectedSketchId;
        if (!sketchFree && sketchId === undefined) {
            this.messageService.warn('Select a closed sketch before adding a solid feature.');
            return false;
        }

        let bodyId: string | undefined;
        if (isBoolean) {
            bodyId = typeof paramsRecord.targetBody === 'string' ? paramsRecord.targetBody : undefined;
        } else {
            bodyId = typeof paramsRecord.bodyId === 'string' ? paramsRecord.bodyId : undefined;
        }

        const isAdditive =
            type === 'pad' ||
            type === 'revolve' ||
            type === 'sweep' ||
            type === 'pipe' ||
            type === 'loft' ||
            type === 'helicalSweep' ||
            type === 'coilSweep' ||
            type === 'primitive';
        // A subtractive primitive cuts its target body, so it cannot start one.
        if (type === 'primitive' && paramsRecord.subtractive === true && bodyId === undefined) {
            this.messageService.warn('A subtractive primitive needs an existing target body.');
            return false;
        }
        // Defer body creation until the feature draft is ready: the store
        // validates body + feature together before committing anything, so a
        // refused creation never leaves a stray body or undo entry behind.
        let newBody: { readonly name: string; readonly label?: string } | undefined;
        if (bodyId === undefined && isAdditive) {
            newBody = {
                name: `${type} ${doc.bodies.length + 1}`,
                label: typeof paramsRecord.label === 'string' ? paramsRecord.label : undefined
            };
        } else if (bodyId === undefined && (type === 'pocket' || type === 'groove' || type === 'translate')) {
            this.messageService.warn(`${type} requires an existing body.`);
            return false;
        } else if (bodyId === undefined && isPatternOrMirrorOrHole) {
            this.messageService.warn(`${type} requires an existing body.`);
            return false;
        }

        if (bodyId === undefined && newBody === undefined) {
            this.messageService.error('No target body selected for the feature.');
            return false;
        }

        // Never overwrite an existing body's saved label from feature creation;
        // a new body receives its label from addFeatureWithNewBody/addBody.
        const dependencyBodyId = bodyId ?? '';
        let dependsOn: string[] = [];
        if (isBoolean && bodyId !== undefined) {
            const toolBodies = Array.isArray(paramsRecord.toolBodies) ? (paramsRecord.toolBodies as string[]) : [];
            const deps = new Set<string>();
            const targetTip = this.resolveBodyTipFeature(bodyId);
            if (targetTip !== undefined) {
                deps.add(targetTip);
            }
            for (const toolBody of toolBodies) {
                const tip = this.resolveBodyTipFeature(toolBody);
                if (tip !== undefined) {
                    deps.add(tip);
                }
            }
            dependsOn = [...deps];
        } else {
            const deps = new Set<string>();
            const implied = newBody === undefined ? computeDependsOn(type, dependencyBodyId, doc.features) : undefined;
            if (implied !== undefined) {
                deps.add(implied);
            }
            if ((type === 'pocket' || type === 'groove' || isPatternOrMirrorOrHole) && deps.size === 0) {
                this.messageService.warn(`${type} requires a prior solid feature on the selected body.`);
                return false;
            }
            if (isPatternOrMirrorOrHole && typeof paramsRecord.source === 'string' && paramsRecord.source.length > 0) {
                deps.add(paramsRecord.source);
            }
            if (type === 'multiTransform') {
                for (const key of ['first', 'second'] as const) {
                    const sourceId = paramsRecord[key];
                    if (typeof sourceId === 'string' && sourceId.length > 0) {
                        deps.add(sourceId);
                    }
                }
            }
            if (type === 'defeature' && bodyId !== undefined) {
                // computeDependsOn does not chain defeatures; depend on the tip.
                const tip = this.resolveBodyTipFeature(bodyId);
                if (tip !== undefined) {
                    deps.add(tip);
                }
            }
            dependsOn = [...deps];
        }

        const featureParams: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(paramsRecord)) {
            if (key !== 'bodyId' && key !== 'label') {
                featureParams[key] = value;
            }
        }

        const featureDraft: Omit<FeatureDef, 'body'> = {
            id: uniqueFeatureId(doc),
            name: `${type} ${doc.features.length + 1}`,
            type,
            sketchId,
            params: featureParams as FeatureParams,
            suppressed: false,
            dependsOn
        };
        let feature: FeatureDef;
        if (newBody !== undefined) {
            const created = this.documentStore.addFeatureWithNewBody(newBody.name, newBody.label, featureDraft);
            if (!created.success || created.value === undefined) {
                this.messageService.error(created.error || 'Failed to add feature.');
                return false;
            }
            feature = { ...featureDraft, body: created.value.bodyId };
        } else {
            feature = { ...featureDraft, body: bodyId as string };
            const result = this.documentStore.addFeature(feature);
            if (!result.success) {
                this.messageService.error(result.error || 'Failed to add feature.');
                return false;
            }
        }
        // Only an accepted creation updates the repeat target, named by the
        // actual feature type-to-command mapping; cancelled/failed dialogs,
        // saves, imports and edits never replace the previous target.
        this.repeatTargetState.recordFeature(type, this.documentStore.documentEpoch);
        this.update();
        this.scheduleDocumentRebuild([feature.id]);
        return true;
    };

    protected readonly handleEditSketch = (sketchId: string): void => {
        const doc = this.documentStore.document;
        const sketch = doc?.sketches.find((s) => s.id === sketchId);
        if (sketch === undefined || doc === undefined) {
            return;
        }
        const datum = doc.datums.find((entry) => entry.id === sketch.datumId);
        this.editingSketchId = sketchId;
        if (datum === undefined) {
            // Unknown/legacy datum: keep the plane picker as a fallback.
            this.sketchSetupVisible = true;
            this.update();
            return;
        }
        // Edit the sketch on its own datum. Showing the plane picker here was
        // misleading: the chosen plane was ignored for the datum id but still
        // oriented the session, so a YZ/XZ sketch could open on XY geometry.
        this.sketchSetupVisible = false;
        this.facePickMode = undefined;
        this.sketchEntering = true;
        this.update();
        // Legacy `offset` datums are XY planes displaced along Z.
        const kind = datum.kind === 'offset' ? 'XY' : datum.kind;
        void this.doEnterSketch(kind, datum.offset ?? 0, datum.reference);
    };

    protected readonly handleStartFacePick = (offset: number): void => {
        this.facePickMode = 'sketchDatum';
        this.facePickOffset = offset;
        this.facePickFeatureId = undefined;
        this.update();
    };

    protected readonly handleStartExternalGeometryPick = (featureId: string): void => {
        this.facePickMode = 'externalGeometry';
        this.facePickFeatureId = featureId;
        this.update();
    };

    protected readonly handleCancelFacePick = (): void => {
        this.facePickMode = undefined;
        this.facePickFeatureId = undefined;
        this.update();
    };

    private resolveBodyTipFeature(bodyId: string): string | undefined {
        const doc = this.documentStore.document;
        if (doc === undefined) {
            return undefined;
        }
        const solidFeatures: FeatureDef['type'][] = [
            'pad',
            'pocket',
            'revolve',
            'groove',
            'sweep',
            'pipe',
            'coilSweep',
            'fillet',
            'chamfer',
            'draft',
            'shell',
            'mirror',
            'linearPattern',
            'circularPattern',
            'hole',
            'primitive',
            'multiTransform',
            'defeature',
            'translate',
            'booleanFuse',
            'booleanCut',
            'booleanCommon',
            'import'
        ];
        for (let i = doc.features.length - 1; i >= 0; i--) {
            const feature = doc.features[i];
            if (!feature.suppressed && solidFeatures.includes(feature.type) && feature.body === bodyId) {
                return feature.id;
            }
        }
        return undefined;
    }

    protected readonly handleFacePick = (hit: FacePickHit): void => {
        if (this.facePickMode === 'sketchDatum') {
            const ref = buildTopologyRef(String(hit.solidId), hit, (bodyId) => this.resolveBodyTipFeature(bodyId));
            if (ref === undefined) {
                this.messageService.error('Selected face has no geometric fingerprint; rebuild the model first.');
                this.facePickMode = undefined;
                this.update();
                return;
            }
            this.facePickMode = undefined;
            void this.doEnterSketch('face', this.facePickOffset, ref);
            return;
        }
        if (this.facePickMode === 'externalGeometry') {
            const featureId = this.facePickFeatureId;
            if (featureId === undefined) {
                this.messageService.error('No target feature selected for external geometry.');
                this.facePickMode = undefined;
                this.update();
                return;
            }
            const ref = buildTopologyRef(featureId, hit, (bodyId) => this.resolveBodyTipFeature(bodyId));
            if (ref === undefined) {
                this.messageService.error('Selected face has no geometric fingerprint; rebuild the model first.');
                return;
            }
            const sketchId = this.editingSketchId;
            if (sketchId === undefined) {
                this.messageService.error('No active sketch for external geometry.');
                this.facePickMode = undefined;
                this.update();
                return;
            }
            const result = this.documentStore.addExternalRef(sketchId, ref);
            if (!result.success) {
                this.messageService.error(result.error || 'Failed to add external geometry reference.');
                return;
            }
            const session = this.sketchController?.getSession();
            session?.addExternalRef(ref);
            this.facePickMode = undefined;
            this.facePickFeatureId = undefined;
            this.scheduleDocumentRebuild();
            this.update();
        }
    };

    protected readonly handleFacePickCancel = (): void => {
        this.handleCancelFacePick();
    };

    protected readonly handleStartDressUpPick = (
        type: FeatureType,
        selecting: 'edge' | 'face',
        callback: (ref: TopologyRef) => void,
        tangentChain?: boolean
    ): void => {
        this.dressUpPickMode = dressUpPickRequest(type, selecting, tangentChain);
        this.dressUpPickCallback = callback;
        this.update();
    };

    protected readonly handleDressUpPickCancel = (): void => {
        this.dressUpPickMode = undefined;
        this.dressUpPickCallback = undefined;
        this.update();
    };

    protected readonly handleEdgePick = (hit: EdgePickHit, edgeLines?: readonly THREE.Line[]): void => {
        if (this.dressUpPickMode?.selecting === 'edge' && this.dressUpPickMode.tangentChain === true) {
            this.handleTangentChainEdgePick(hit, edgeLines);
            return;
        }
        const ref = buildEdgeTopologyRef(String(hit.solidId), hit, (bodyId) => this.resolveBodyTipFeature(bodyId));
        if (ref === undefined) {
            this.messageService.error('Selected edge has no geometric fingerprint; rebuild the model first.');
            return;
        }
        this.dressUpPickCallback?.(ref);
        this.dressUpPickMode = undefined;
        this.dressUpPickCallback = undefined;
        this.update();
    };

    /**
     * Expand one picked edge to its tangent-connected run on the same solid.
     *
     * Each chained line becomes its own fingerprint-backed ref and the dialog
     * callback fires once per ref (its list appends). Refs are deduped by
     * producing feature + fingerprint so a chain cannot add the same geometry
     * twice; edges without a fingerprint are skipped with one warning.
     */
    private handleTangentChainEdgePick(hit: EdgePickHit, edgeLines: readonly THREE.Line[] | undefined): void {
        const hits = edgeLines === undefined ? [hit] : expandTangentEdgeChain(hit, edgeLines);
        const refs: TopologyRef[] = [];
        const seen = new Set<string>();
        let missingFingerprints = 0;
        for (const candidate of hits) {
            const ref = buildEdgeTopologyRef(String(candidate.solidId), candidate, (bodyId) => this.resolveBodyTipFeature(bodyId));
            if (ref === undefined) {
                missingFingerprints++;
                continue;
            }
            const key = `${ref.featureId}\u0000${JSON.stringify(ref.fingerprint)}`;
            if (seen.has(key)) {
                continue;
            }
            seen.add(key);
            refs.push(ref);
        }
        if (refs.length === 0) {
            this.messageService.error('Selected edge has no geometric fingerprint; rebuild the model first.');
            return;
        }
        if (missingFingerprints > 0) {
            this.messageService.warn(
                `${missingFingerprints} tangent-chain edge(s) have no geometric fingerprint and were skipped; rebuild the model first.`
            );
        }
        for (const ref of refs) {
            this.dressUpPickCallback?.(ref);
        }
        this.dressUpPickMode = undefined;
        this.dressUpPickCallback = undefined;
        this.update();
    }

    protected readonly handleFacePickDressUp = (hit: FacePickHit): void => {
        const ref = buildTopologyRef(String(hit.solidId), hit, (bodyId) => this.resolveBodyTipFeature(bodyId));
        if (ref === undefined) {
            this.messageService.error('Selected face has no geometric fingerprint; rebuild the model first.');
            return;
        }
        this.dressUpPickCallback?.(ref);
        this.dressUpPickMode = undefined;
        this.dressUpPickCallback = undefined;
        this.update();
    };

    protected readonly handleStartHolePick = (callback: (ref: TopologyRef, uv: [number, number]) => void): void => {
        this.holePickMode = { callback };
        this.update();
    };

    protected readonly handleHolePickCancel = (): void => {
        this.holePickMode = undefined;
        this.update();
    };

    protected readonly handleHolePick = (hit: FacePickHit): void => {
        const ref = buildTopologyRef(String(hit.solidId), hit, (bodyId) => this.resolveBodyTipFeature(bodyId));
        if (ref === undefined) {
            this.messageService.error('Selected face has no geometric fingerprint; rebuild the model first.');
            return;
        }
        const uv = projectHitToFaceUv(hit);
        if (uv === undefined) {
            this.messageService.error('Selected face has no usable workplane; pick a planar face.');
            return;
        }
        this.holePickMode?.callback(ref, uv);
        this.holePickMode = undefined;
        this.update();
    };

    protected readonly handleStartCurvePick = (callback: (curveId: string) => void): void => {
        this.curvePickMode = { callback };
        this.update();
    };

    protected readonly handleCurvePickCancel = (): void => {
        this.curvePickMode = undefined;
        this.update();
    };

    protected readonly handleCurvePick = (curveId: string): void => {
        const doc = this.documentStore.document;
        const resolved = doc !== undefined ? resolveCurvePick(doc.curves, curveId) : undefined;
        if (resolved === undefined) {
            this.messageService.warn('The picked curve no longer exists in this document.');
            this.curvePickMode = undefined;
            this.update();
            return;
        }
        this.curvePickMode?.callback(resolved);
        this.curvePickMode = undefined;
        this.update();
    };

    protected readonly handleStartBooleanToolPick = (type: FeatureType, callback: (bodyId: string) => void): void => {
        this.booleanToolPickMode = booleanToolPickRequest(type);
        this.booleanToolPickCallback = callback;
        this.update();
    };

    protected readonly handleBooleanToolPickCancel = (): void => {
        this.booleanToolPickMode = undefined;
        this.booleanToolPickCallback = undefined;
        this.update();
    };

    /**
     * Viewport click in boolean tool-body pick mode: the clicked face's body
     * toggles in the dialog's tool list through the callback. The mode stays
     * active for further toggles (booleans take a body list); a solid with no
     * document body warns and the mode stays active for the next click.
     */
    protected readonly handleBooleanToolPick = (hit: FacePickHit): void => {
        const doc = this.documentStore.document;
        const candidate = hit.bodyId ?? this.stateManager.solidSummaries.find((summary) => summary.solidId === hit.solidId)?.bodyId;
        const resolved = doc !== undefined ? resolveBooleanToolPick(doc.bodies, candidate) : undefined;
        if (resolved === undefined) {
            this.messageService.warn('The picked solid does not belong to a body in this document; click a tool body or cancel the pick.');
            return;
        }
        this.booleanToolPickCallback?.(resolved);
        this.update();
    };

    /**
     * Broker callback: the Drawing Sheet dimension tool entered or left
     * viewport edge-pick mode. Entering resets the banner progress; leaving
     * (commit or Cancel) drops the mode.
     */
    protected readonly handleDrawingDimensionPickRequest = (request: DrawingDimensionPickRequest | undefined): void => {
        this.drawingDimensionPickMode = request !== undefined ? { kind: request.kind, picked: 0 } : undefined;
        this.update();
    };

    /**
     * Viewport click in drawing-dimension pick mode: the edge fingerprint
     * becomes a `TopologyRef` published to the sheet, which accumulates and
     * commits via `addDimension`. Guarded against fingerprint-less geometry
     * like the dress-up path; the mode stays active for the next pick.
     */
    protected readonly handleDrawingDimensionEdgePick = (hit: EdgePickHit): void => {
        if (this.drawingDimensionPickMode === undefined || getDrawingDimensionPickRequest() === undefined) {
            return;
        }
        const ref = buildEdgeTopologyRef(String(hit.solidId), hit, (bodyId) => this.resolveBodyTipFeature(bodyId));
        if (ref === undefined) {
            this.messageService.error('Selected edge has no geometric fingerprint; rebuild the model first.');
            return;
        }
        this.drawingDimensionPickMode = { ...this.drawingDimensionPickMode, picked: this.drawingDimensionPickMode.picked + 1 };
        publishDrawingDimensionEdgeHit(ref);
        this.update();
    };

    /** Viewport Cancel (banner button, right-click, Escape) for drawing-dimension picking. */
    protected readonly handleDrawingDimensionEdgePickCancel = (): void => {
        this.drawingDimensionPickMode = undefined;
        cancelDrawingDimensionPick();
        this.update();
    };

    /** Enter viewport connector-pick mode for one side of the mate dialog. */
    protected readonly handleStartConnectorPick = (side: 'A' | 'B'): void => {
        this.connectorPickMode = { side };
        this.update();
    };

    protected readonly handleConnectorPickCancel = (): void => {
        this.connectorPickMode = undefined;
        this.update();
    };

    /** Viewport click in connector-pick mode: guarded, then fed to the dialog. */
    protected readonly handleConnectorPick = (connectorId: string): void => {
        const assembly = this.documentStore.document !== undefined ? getAssemblySection(this.documentStore.document) : undefined;
        const resolved = assembly !== undefined ? resolveConnectorPick(assembly.connectors, assembly.instances, connectorId) : undefined;
        if (resolved === undefined) {
            this.messageService.warn('The picked connector no longer exists in this document.');
            this.connectorPickMode = undefined;
            this.update();
            return;
        }
        if (this.connectorPickMode?.side === 'B') {
            this.mateConnectorB = resolved.id;
        } else {
            this.mateConnectorA = resolved.id;
        }
        this.connectorPickMode = undefined;
        this.refreshMatePreview();
        this.update();
    };

    /** Recompute the ghosted mate preview (both connectors at solved poses). */
    private refreshMatePreview(): void {
        // The preview renders through `updateModel`'s connector-triad path in
        // the scene closure; here we only drop it when the dialog closes or
        // the toggle clears (failures clear silently per the preview contract).
        if (!this.matePreviewEnabled) {
            return;
        }
        this.update();
    }

    protected readonly handleMatePreviewChange = (enabled: boolean): void => {
        this.matePreviewEnabled = enabled;
        this.update();
    };

    protected readonly handleOpenMateDialog = (): void => {
        this.mateDialogOpen = true;
        this.mateConnectorA = undefined;
        this.mateConnectorB = undefined;
        this.update();
    };

    protected readonly handleCloseMateDialog = (): void => {
        this.mateDialogOpen = false;
        this.connectorPickMode = undefined;
        this.matePreviewEnabled = false;
        this.update();
    };

    protected readonly handleMateSubmit = (draft: MateDraft): void => {
        const result = this.documentStore.addMate(draft.type, draft.instanceA, draft.connectorA, draft.instanceB, draft.connectorB);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to add mate.');
            return;
        }
        this.mateDialogOpen = false;
        this.connectorPickMode = undefined;
        this.matePreviewEnabled = false;
        this.update();
    };

    /** Instance list: add a part instance (grounding stays explicit). */
    protected readonly handleAddInstance = (part: string): void => {
        const result = this.documentStore.addInstance(part);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to add instance.');
        }
    };

    /** Instance list: Ground-here action writing `groundedInstanceId`. */
    protected readonly handleGroundInstance = (instanceId: string): void => {
        const result = this.documentStore.setGrounded(instanceId);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to ground instance.');
        }
    };

    protected readonly handleDeleteInstance = (instanceId: string): void => {
        const result = this.documentStore.deleteInstance(instanceId);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to delete instance.');
        }
    };

    protected readonly handleRenameInstance = (instanceId: string, newId: string): void => {
        if (newId === '' || newId === instanceId) {
            return;
        }
        const result = this.documentStore.renameInstance(instanceId, newId);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to rename instance.');
        }
    };

    /**
     * Instance list / outline row click: select the instance's solids in the
     * viewport via the state manager (assembly `<instanceId>/…` selector keys; a
     * no-op until those land).
     */
    protected readonly handleSelectInstance = (instanceId: string): void => {
        const solids = instanceSolidIds(this.stateManager.model?.result.selectorMap, instanceId);
        if (solids.length === 0) {
            return;
        }
        this.stateManager.setSelection({ solidId: solids[0], solidIds: solids });
    };

    /**
     * Dialog-driven ghosted preview: the request replaces any previous one;
     * undefined clears the preview. Stale build results are dropped by token.
     */
    protected readonly handleFeaturePreviewChange = (request: FeaturePreviewRequest | undefined): void => {
        const token = ++this.featurePreviewToken;
        if (request === undefined) {
            if (this.previewTessData !== undefined) {
                this.previewTessData = undefined;
                this.update();
            }
            return;
        }
        void this.buildFeaturePreview(request, token);
    };

    /**
     * Build the ghosted preview through the normal geometry-service document
     * path: a tentative mini-document holding only what the draft feature
     * references is written to a temp file, built, and its tessellation
     * rendered in the preview group with the ghost material. Failures clear
     * the preview and publish the classified reason for the dialog status line.
     */
    private async buildFeaturePreview(request: FeaturePreviewRequest, token: number): Promise<void> {
        const doc = this.documentStore.document;
        const previewDoc = doc !== undefined ? buildFeaturePreviewDocument(doc, request) : undefined;
        if (previewDoc === undefined) {
            if (request.type === 'pad' && token === this.featurePreviewToken) {
                publishFeaturePreviewResult({ ok: false, kind: 'missing-reference', message: 'The Pad sketch is unavailable.' });
            }
            if (token === this.featurePreviewToken && this.previewTessData !== undefined) {
                this.previewTessData = undefined;
                this.update();
            }
            return;
        }
        const uri = new URI(`file:///tmp/nuke-cad-preview-${token}-${Date.now()}.nuke-cad`);
        try {
            await this.fileService.write(uri, JSON.stringify(previewDoc));
            // Preview documents are transient: never write a cache sidecar.
            const result = await this.backendService.buildDocument({
                scriptPath: uri.path.toString(),
                useCache: false,
                tolerance: previewDoc.displayTolerance
            });
            if (!result.success || result.tessPath === undefined) {
                throw new Error(result.error ?? 'Preview build produced no tessellation.');
            }
            const content = await this.fileService.readFile(new URI(result.tessPath));
            if (token !== this.featurePreviewToken) {
                return;
            }
            const tessellation = await parseTessellationAsync(content.value.toString());
            if (token !== this.featurePreviewToken) {
                return;
            }
            this.previewTessData = tessellation;
            this.update();
            publishFeaturePreviewResult({ ok: true });
        } catch (error) {
            console.warn('[CadViewport] Feature preview build failed:', error);
            if (token === this.featurePreviewToken) {
                publishFeaturePreviewResult({ ok: false, ...classifyFeaturePreviewError(error) });
            }
            if (token === this.featurePreviewToken && this.previewTessData !== undefined) {
                this.previewTessData = undefined;
                this.update();
            }
        } finally {
            this.fileService.delete(uri).catch(() => undefined);
        }
    }

    /** Dialog closed or committed: drop pick modes and the ghosted preview. */
    protected readonly handleCancelFeatureCreation = (): void => {
        this.featureCreationType = undefined;
        this.featureCreationBodyId = undefined;
        this.editingFeatureId = undefined;
        this.featureEditorPrefill = undefined;
        this.dressUpPickMode = undefined;
        this.dressUpPickCallback = undefined;
        this.holePickMode = undefined;
        this.curvePickMode = undefined;
        this.booleanToolPickMode = undefined;
        this.booleanToolPickCallback = undefined;
        this.connectorPickMode = undefined;
        this.featurePreviewToken++;
        this.previewTessData = undefined;
        this.update();
    };

    protected readonly handleRebuildDocument = (): Promise<void> => this.rebuildDocument();

    /**
     * Pin/unpin a ribbon command inline. Writes the whole user-scoped array
     * with known ids only; unknown pins and duplicates never persist.
     */
    protected readonly handleToggleRibbonPin = (commandId: string): void => {
        if (!CAD_COMMAND_IDS.has(commandId)) {
            return;
        }
        const current = this.preferences['nukeCad.ribbonPins'] ?? [];
        const next = new Set(current.filter((id) => CAD_COMMAND_IDS.has(id)));
        if (next.has(commandId)) {
            next.delete(commandId);
        } else {
            next.add(commandId);
        }
        void this.preferenceService.set('nukeCad.ribbonPins', Array.from(next), PreferenceScope.User);
    };

    @postConstruct()
    protected init(): void {
        this.id = CadViewportWidget.ID;
        this.title.label = CadViewportWidget.LABEL;
        this.title.closable = true;
        this.title.iconClass = 'codicon codicon-nuke-cad-cube';

        this.toDispose.push(this.stateManager.onModelChange((model) => this.handleModelChange(model)));
        this.toDispose.push(this.stateManager.onVisibilityChange(() => this.update()));
        this.toDispose.push(this.monacoWorkspace.onDidSaveTextDocument((document) => this.onModelScriptSaved(document)));
        this.toDispose.push(Disposable.create(() => this.clearSaveRebuildTimer()));
        this.activeDocumentEpoch = this.documentStore.documentEpoch;
        this.toDispose.push(Disposable.create(this.documentStore.onChange(() => this.onDocumentChange())));
        this.toDispose.push(
            this.ghostPreviewService.onDidChange((state) => {
                this.ghostPreview = state;
                this.update();
            })
        );
        this.toDispose.push(Disposable.create(() => this.repeatTargetState.clear()));
        this.toDispose.push(Disposable.create(this.recoveryService.onChange(() => this.applyRecoveryServiceSnapshot())));
        this.toDispose.push(Disposable.create(() => this.unregisterRecoverySketch?.()));
        const workspaceScope = this.workspaceService as unknown as {
            readonly onWorkspaceLocationChanged?: (listener: () => void) => { dispose(): void } | (() => void);
        };
        if (typeof workspaceScope.onWorkspaceLocationChanged === 'function') {
            const disposable = workspaceScope.onWorkspaceLocationChanged(() => void this.syncRecoveryWorkspace());
            this.toDispose.push(
                Disposable.create(() => {
                    if (typeof disposable === 'function') {
                        disposable();
                    } else {
                        disposable.dispose();
                    }
                })
            );
        }
        void this.workspaceService.ready.then(() => this.syncRecoveryWorkspace());
        this.toDispose.push(this.contextActions.onDidChange(() => this.update()));
        this.toDispose.push(
            Disposable.create(
                this.recentModelsService?.onChange(() => {
                    // A workspace switch also removes the old rows.
                    const entries = this.recentModelsService.entries;
                    if (this.openingRecentUri && !entries.some((entry) => entry.uri === this.openingRecentUri)) {
                        this.cancelRecentOpen();
                    }
                    if (this.recentOpenError && !entries.some((entry) => entry.uri === this.recentOpenError?.uri)) {
                        this.recentOpenError = undefined;
                    }
                    this.update();
                })
            )
        );
        this.toDispose.push(this.askAiService.onDidChange(() => void this.refreshAskAiActions()));
        void this.refreshAskAiActions();
        // Display precision is a rendering-only preference: re-render the React
        // chrome (measure popover props) and let the mounted scene refresh its
        // overlay labels through `setMeasurementDecimals`. Ribbon labels/pins,
        // world-origin axis visibility, and material coloring are pure
        // React/scene chrome, so the same subscription re-renders them.
        this.toDispose.push(
            this.preferences.onPreferenceChanged((event) => {
                if (event.preferenceName === 'nukeCad.keepLocalRecovery') {
                    void this.handleRecoveryPreferenceChange();
                    return;
                }
                if (
                    event.preferenceName === 'nukeCad.lengthDecimals' ||
                    event.preferenceName === 'nukeCad.angleDecimals' ||
                    event.preferenceName === 'nukeCad.ribbonLabels' ||
                    event.preferenceName === 'nukeCad.ribbonPins' ||
                    event.preferenceName === 'nukeCad.appearancePresets' ||
                    event.preferenceName === 'nukeCad.colorByMaterial' ||
                    event.preferenceName === 'nukeCad.showOriginAxes' ||
                    event.preferenceName === 'nukeCad.showOriginX' ||
                    event.preferenceName === 'nukeCad.showOriginY' ||
                    event.preferenceName === 'nukeCad.showOriginZ' ||
                    event.preferenceName === 'nukeCad.aiAuthoringEnabled' ||
                    event.preferenceName === 'nukeCad.scriptAuthoringEnabled'
                ) {
                    this.update();
                }
            })
        );
        // Drawing-dimension edge picks arrive from the Drawing Sheet widget
        // through the `edge-picker` broker (no shared service to dispose).
        this.toDispose.push(Disposable.create(onDrawingDimensionPickRequest((request) => this.handleDrawingDimensionPickRequest(request))));
        this.update();
    }

    /**
     * Restore the current model when this widget is re-attached.
     *
     * Closing the CAD viewport disposes its scene, but the document store and
     * state manager survive. A newly created viewport therefore starts with no
     * `tessData`; without this hook it renders the empty-document card over a
     * still-open document. Prefer the existing model's tessellation (no
     * backend spawn), then fall back to a cached document rebuild.
     */
    protected override onAfterAttach(msg: Message): void {
        super.onAfterAttach(msg);
        // Hydrate recent models lazily; a failed or slow read never blocks the welcome card.
        void this.recentModelsService?.hydrate();
        // The New Document command creates and attaches this widget, then
        // immediately opens the template picker. Defer one turn so that flow
        // can set `templatePickerOpen` and skip restoring the previous model
        // in the background.
        window.setTimeout(() => {
            if (!this.templatePickerOpen) {
                void this.restoreViewportModel();
            }
        }, 0);
        void this.revealCompanionPanels();
    }

    /** Re-open the Feature Tree and Model Outline beside the viewport. */
    private async revealCompanionPanels(): Promise<void> {
        for (const id of ['nuke-cad-outline-panel-widget', 'nuke-cad-feature-tree-widget']) {
            try {
                const panel = await this.widgetManager.getOrCreateWidget(id);
                if (panel instanceof CadFeatureTreeWidget) {
                    this.featureTreePanel = panel;
                }
                if (!panel.isAttached) {
                    await this.shell.addWidget(panel, { area: 'right' });
                } else {
                    this.shell.revealWidget(panel.id);
                }
            } catch (error) {
                console.warn(`[CadViewport] Failed to reveal companion panel '${id}':`, error);
            }
        }
        this.configureRepairPreviewHost();
        // Adding/revealing a widget does not expand a collapsed side panel or
        // select its tab. Expand, select the Feature Tree, then return focus to
        // the viewport so its keyboard shortcuts stay live.
        this.shell.expandPanel('right');
        await this.shell.activateWidget('nuke-cad-feature-tree-widget');
        await this.shell.activateWidget(this.id);
    }

    /**
     * Drop the rendered model and any pending restore/build when a new
     * document replaces the current one. The document store is session-wide,
     * so without this the previous geometry and its late build result can
     * flash over the new empty document.
     */
    private clearViewportModel(): void {
        this.beginModelOpen();
        this.resetViewportModel();
    }

    private resetViewportModel(): void {
        this.resetSketchSavePromptState();
        this.viewportGeneration++;
        this.rebuildToken++;
        this.rebuildPending = false;
        this.rebuildPromise = undefined;
        this.pendingPartialJobId = undefined;
        this.clearSaveRebuildTimer();
        this.ghostPreview = undefined;
        this.ghostPreviewService?.clear();
        // A FESTIM mesh build belongs to the document that started it.
        this.festimMeshGeneration++;
        this.festimMeshDialog = undefined;
        this.festimMeshQualityDialog = undefined;
        this.festimMeshBusy = false;
        // Partial test doubles may omit the state manager entirely; the real
        // singleton always provides both methods.
        this.stateManager?.setModel?.(undefined);
        this.stateManager?.setSolidSummaries?.([]);
        this.repairPreviewProvenance = undefined;
        this.pendingRepairProvenance = undefined;
        this.repairPreviewRequest = undefined;
        this.featureEditorPrefill = undefined;
        this.unregisterRecoverySketch?.();
        this.unregisterRecoverySketch = undefined;
        this.featureTreePanel?.invalidateRepairPreview();
        this.tessData = undefined;
        this.loadedTessPath = undefined;
        this.loading = false;
        this.tessLoadInFlight = false;
        this.buildError = undefined;
        this.failedFeatures = undefined;
        this.buildWarnings = [];
        this.rebuildTracker.reset();
        this.update();
    }

    /** Re-render the active model/document after a viewport close/reopen. */
    async restoreViewportModel(): Promise<void> {
        if (
            this.templatePickerOpen ||
            this.tessData !== undefined ||
            this.loading ||
            this.rebuildPromise !== undefined ||
            this.tessLoadInFlight
        ) {
            return;
        }
        const generation = this.viewportGeneration;
        const model = this.stateManager.model;
        const activeUri = this.documentStore.uri;
        const modelMatches = model !== undefined && (activeUri === undefined || model.scriptPath === activeUri);
        const tessPath = modelMatches ? model?.result.tessPath : undefined;
        if (tessPath !== undefined) {
            this.loading = true;
            this.loadingMessage = 'Restoring CAD viewport…';
            this.update();
            const token = ++this.tessLoadToken;
            try {
                await this.loadTessellation(tessPath, token);
            } catch (error) {
                // The tessellation may have been deleted between sessions; fall
                // through to the document rebuild below instead of stranding
                // the viewport on an error.
                if (token === this.tessLoadToken) {
                    this.tessLoadInFlight = false;
                    this.loading = false;
                    this.buildError = undefined;
                    this.update();
                }
            }
            if (this.tessData !== undefined) {
                return;
            }
        }
        if (generation !== this.viewportGeneration) {
            return;
        }
        if (this.documentStore.document === undefined || this.documentStore.uri === undefined) {
            return;
        }
        this.setLoading(true, 'Restoring CAD viewport…');
        try {
            await this.rebuildDocument(true);
        } finally {
            if (generation === this.viewportGeneration) {
                this.setLoading(false);
            }
        }
    }

    /** Show the datum-plane picker and prepare to enter sketch mode. */
    readonly startSketchSetup = (): void => {
        if (!this.documentStore.hasDocument) {
            this.documentStore.createDocument('Untitled');
        }
        this.editingSketchId = undefined;
        this.sketchSetupVisible = true;
        this.update();
    };

    /** Enter sketch mode on the chosen datum plane. */
    enterSketch(kind: DatumKind, offset: number): void {
        this.handleEnterSketch(kind, offset);
    }

    /** Exit the active sketch mode. */
    exitSketch(): void {
        void this.handleExitSketch();
    }

    /** Open an existing sketch for editing. */
    editSketch(sketchId: string): void {
        this.handleEditSketch(sketchId);
    }

    /**
     * Save the current camera pose as a named view.
     *
     * Capture goes through the mounted scene's camera API; the store owns
     * name/vector validation and undo. Display-only: never triggers a build.
     */
    saveNamedView(name: string): DocumentMutationResult<string> {
        if (this.cameraApi === undefined) {
            const error = 'Open the CAD viewport before saving a named view.';
            this.messageService.error(error);
            return { success: false, error };
        }
        const result = this.documentStore.addNamedView({ name, ...this.cameraApi.getCameraState() });
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to save the named view.');
        }
        return result;
    }

    /**
     * Restore a saved named view by id.
     *
     * Missing ids and an unmounted scene warn instead of throwing; the stored
     * pose is copied verbatim (no distance clamping).
     */
    restoreNamedView(id: string): void {
        const view = this.documentStore.document?.views?.find((entry) => entry.id === id);
        if (view === undefined) {
            this.messageService.warn(`Named view '${id}' not found.`);
            return;
        }
        if (this.cameraApi === undefined) {
            this.messageService.warn('Open the CAD viewport before restoring a named view.');
            return;
        }
        const state = { position: view.position, target: view.target, up: view.up };
        if (this.cameraApi.recallCameraState !== undefined) {
            this.cameraApi.recallCameraState(state);
        } else {
            this.cameraApi.setCameraState(state);
        }
    }

    /**
     * Mark the next viewport attachment as a New Document flow.
     *
     * The `NEW_DOCUMENT` command creates and attaches this widget before
     * calling {@link newDocument}; setting the picker flag first prevents the
     * attach hook from restoring the previous session document in the
     * background while the template picker is open.
     */
    prepareForNewDocument(): void {
        this.resetSketchSavePromptState();
        this.templatePickerOpen = true;
        this.update();
    }

    /** Create a new document and open the viewport. */
    newDocument(): void {
        this.handleNewDocument();
    }

    /** Save the active document, prompting for a path when needed. */
    async saveDocument(forceDialog = false): Promise<boolean> {
        const result = await this.documentSaveService.save({ forceDialog });
        if (result.ok) {
            this.unsavedSketchWarningShown = false;
            this.recordRecentModel(result.uri);
            this.consumeRestoredRecoveryDraftOnSave();
            void this.rememberRecoverySourceVersion(result.uri);
            this.messageService.info(`Saved ${new URI(result.uri).path.base}`);
            return true;
        }
        if (result.reason === 'no-document') {
            this.messageService.warn('No CAD document is active.');
        } else if (result.reason === 'error') {
            this.messageService.error(result.message ?? 'Failed to save the CAD document.');
        } else if (result.reason === 'stale') {
            this.messageService.warn(result.message);
        }
        return false;
    }

    /** Open the feature creation dialog for the given feature type. */
    startFeatureCreation(type: FeatureType): void {
        const doc = this.documentStore.document;
        if (doc === undefined) {
            this.messageService.warn('Open or create a document before adding features.');
            return;
        }

        // Sketch-free types (primitive on a datum, defeature/multiTransform on
        // bodies and sources, booleans, dress-ups, …) open their dialog with
        // no sketch selected; the dialog owns their target/source checks.
        if (featureCreationRequiresSketch(type) && this.documentStore.selection.selectedSketchId === undefined) {
            this.messageService.warn('Select a closed sketch in the feature tree before adding a solid feature.');
            return;
        }
        this.editingFeatureId = undefined;
        this.featureCreationType = type;
        // Preselect the dialog target body from the viewport selection so a
        // selected solid opens Move/dress-up on its own body (the dialog
        // still offers every body; stale ids fall back to the first body).
        const selectedSolidId = this.stateManager.selection.solidId;
        const selectedBodyId =
            selectedSolidId !== undefined
                ? this.stateManager.solidSummaries.find((summary) => summary.solidId === selectedSolidId)?.bodyId
                : undefined;
        this.featureCreationBodyId =
            selectedBodyId !== undefined && doc.bodies.some((body) => body.id === selectedBodyId) ? selectedBodyId : undefined;
        this.update();
    }

    /** Open the feature dialog in edit mode for an existing feature. */
    startFeatureEdit(id: string): void {
        const doc = this.documentStore.document;
        if (doc === undefined) {
            return;
        }
        const feature = doc.features.find((f) => f.id === id);
        if (feature === undefined) {
            this.messageService.warn('Feature not found.');
            return;
        }
        if (feature.type === 'import') {
            this.messageService.warn('Imported bodies are edited by refreshing or re-importing the source, not in the feature dialog.');
            return;
        }
        this.editingFeatureId = id;
        this.featureCreationBodyId = undefined;
        this.featureCreationType = feature.type;
        this.update();
    }

    /**
     * Palette entry point for EDIT_FEATURE: the command palette cannot supply
     * a feature id, so edit the feature currently selected in the document
     * (e.g. clicked in the Feature Tree), or explain why nothing happens.
     */
    startFeatureEditForSelection(): void {
        const selectedId = this.documentStore.selection.selectedFeatureId;
        if (selectedId === undefined) {
            this.messageService.warn('Select a feature in the Feature Tree first.');
            return;
        }
        this.startFeatureEdit(selectedId);
    }

    /** Export the active document as a one-way build123d Python script. */
    async exportPython(): Promise<void> {
        const doc = this.documentStore.document;
        if (doc === undefined) {
            this.messageService.warn('No CAD document is active.');
            return;
        }
        const { generatePythonScript } = await import('../../../common/python-codegen.js');
        const script = generatePythonScript(doc);
        const uri = await this.fileDialogService.showSaveDialog({
            title: 'Export CAD Document as Python',
            filters: { 'Python Script': ['py'] }
        });
        if (uri === undefined) {
            return;
        }
        await this.fileService.write(uri, script);
        this.messageService.info(`Exported Python script to ${uri.path.base}`);
    }

    /**
     * Open the **Mesh for FESTIM** options dialog for the active model.
     *
     * The command path only preflights and opens the dialog; the build runs
     * after the user confirms size/order/per-volume refinement so cancelling
     * never saves or meshes anything. Quality is reviewed before the payload
     * is written and handed to FESTIM Studio.
     */
    async exportFestimMesh(): Promise<void> {
        if (this.festimMeshBusy) {
            return;
        }
        if (this.stateManager.model?.sandboxed === true) {
            this.messageService.warn('Sandboxed AI models cannot be meshed for export; open the model as a normal CAD document first.');
            return;
        }
        const doc = this.documentStore.document;
        if (doc?.designStudy !== undefined) {
            this.messageService.warn(
                'Design studies describe coils and support structure, not a FESTIM transport volume. Mesh a component model instead.'
            );
            return;
        }
        if (doc === undefined && this.stateManager.scriptPath === undefined) {
            this.messageService.warn('No CAD model is active.');
            return;
        }
        await this.openFestimMeshOptionsDialog();
    }

    /** Volumes for per-region refinement: last build manifest, else the sidecar. */
    private async festimMeshVolumes(): Promise<RegionManifestVolume[]> {
        const built = this.stateManager.model?.manifest?.volumes;
        if (built !== undefined && built.length > 0) {
            return built;
        }
        const sourcePath = this.documentStore.uri ?? this.stateManager.scriptPath;
        if (sourcePath === undefined) {
            return [];
        }
        const manifestPath = sourcePath.replace(/\.[^/.]*$/, '') + '.regions.json';
        try {
            const uri = new URI(manifestPath);
            if (!(await this.fileService.exists(uri))) {
                return [];
            }
            const content = await this.fileService.read(uri);
            const parsed = JSON.parse(content.value.toString()) as { volumes?: unknown };
            return Array.isArray(parsed.volumes) ? (parsed.volumes as RegionManifestVolume[]) : [];
        } catch {
            return [];
        }
    }

    /** Open the Mesh for FESTIM options dialog with the current document's volumes. */
    private async openFestimMeshOptionsDialog(): Promise<void> {
        const doc = this.documentStore.document;
        this.festimMeshDialog = {
            volumes: await this.festimMeshVolumes(),
            ...(doc?.units !== undefined ? { documentUnits: doc.units } : {}),
            initial: this.festimMeshOptions
        };
        this.update();
    }

    /** Options dialog confirmed: remember the session values and build. */
    protected readonly handleFestimMeshOptions = (options: FestimMeshOptions): void => {
        if (this.festimMeshBusy) {
            return;
        }
        this.festimMeshOptions = options;
        this.festimMeshDialog = undefined;
        this.update();
        void this.runFestimMeshBuild(options);
    };

    /** Close the options dialog without saving or meshing. */
    protected readonly handleCancelFestimMeshOptions = (): void => {
        if (this.festimMeshBusy) {
            return;
        }
        this.festimMeshDialog = undefined;
        this.update();
    };

    /** Quality review “Back”: reopen the options dialog with the session values. */
    protected readonly handleFestimMeshQualityBack = (): void => {
        if (this.festimMeshBusy) {
            return;
        }
        this.festimMeshQualityDialog = undefined;
        void this.openFestimMeshOptionsDialog();
    };

    /** Quality review cancelled: discard the build without writing a manifest. */
    protected readonly handleCancelFestimMeshQuality = (): void => {
        if (this.festimMeshBusy) {
            return;
        }
        this.festimMeshQualityDialog = undefined;
        this.update();
    };

    /**
     * Run the full export build with the authored mesh options.
     *
     * A failed build or a missing XDMF pair is an error; a completed build
     * always opens the quality review. Only a zero-element mesh has no
     * handoff action.
     */
    private async runFestimMeshBuild(options: FestimMeshOptions): Promise<void> {
        if (this.festimMeshBusy) {
            return;
        }
        this.festimMeshBusy = true;
        const generation = ++this.festimMeshGeneration;
        this.update();
        try {
            const doc = this.documentStore.document;
            if (doc !== undefined && (this.documentStore.dirty || this.documentStore.uri === undefined)) {
                if ((await this.saveDocument(false)) === false) {
                    return;
                }
                if (this.documentStore.uri === undefined || generation !== this.festimMeshGeneration) {
                    return;
                }
            }

            this.setLoading(true, 'Meshing CAD for FESTIM (FEM + XDMF)...');
            const outcome = await this.festimMeshExportService.build({
                options: options satisfies FestimMeshExportOptions,
                saveDirty: true
            });
            if (generation !== this.festimMeshGeneration) {
                return;
            }
            if (!outcome.success) {
                if (outcome.assessment?.empty === true) {
                    this.festimMeshQualityDialog = {
                        assessment: outcome.assessment,
                        ...(doc?.units !== undefined ? { documentUnits: doc.units } : {}),
                        ...(outcome.warnings !== undefined && outcome.warnings.length > 0 ? { warnings: outcome.warnings } : {})
                    };
                    return;
                }
                this.showBuildError(outcome.error ?? 'The FEM mesh export did not produce an XDMF pair.');
                return;
            }
            if (outcome.assessment === undefined || outcome.handoff === undefined || outcome.sourcePath === undefined) {
                this.showBuildError('The FEM mesh export did not produce a complete handoff.');
                return;
            }
            this.festimMeshQualityDialog = {
                assessment: outcome.assessment,
                ...(doc?.units !== undefined ? { documentUnits: doc.units } : {}),
                ...(outcome.warnings !== undefined && outcome.warnings.length > 0 ? { warnings: outcome.warnings } : {}),
                handoff: outcome.handoff,
                ...(outcome.buildResult !== undefined ? { result: outcome.buildResult } : {}),
                sourcePath: outcome.sourcePath
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Failed to mesh for FESTIM: ${message}`);
        } finally {
            if (generation === this.festimMeshGeneration) {
                this.setLoading(false);
            }
            this.festimMeshBusy = false;
            this.update();
        }
    }

    /**
     * Quality review confirmed: write `<stem>.festim-mesh.json` beside the
     * volume XDMF, merge the export artifacts into the CAD state, and invoke
     * FESTIM Studio's neutral handoff command.
     */
    protected readonly handleFestimMeshHandoff = async (): Promise<void> => {
        const dialog = this.festimMeshQualityDialog;
        if (dialog?.handoff === undefined || dialog.sourcePath === undefined || this.festimMeshBusy) {
            return;
        }
        this.festimMeshBusy = true;
        this.update();
        try {
            const written = await this.festimMeshExportService.writeManifest(dialog.handoff, dialog.result);
            if (!written.ok) {
                this.messageService.error(written.error);
                return;
            }
            const volumeName = path.basename(dialog.handoff.volumeFile);
            this.festimMeshQualityDialog = undefined;
            this.messageService.info(`FEM mesh ready: ${volumeName}. Opening FESTIM Studio...`, { timeout: 4000 });
            try {
                await this.commandRegistry.executeCommand(NUKE_FESTIM_MESH_HANDOFF_COMMAND, dialog.handoff);
            } catch {
                this.messageService.info(
                    `FESTIM Studio is not available; import ${path.basename(written.manifestPath)} from the FESTIM Mesh tab.`,
                    { timeout: 6000 }
                );
            }
        } finally {
            this.festimMeshBusy = false;
            this.update();
        }
    };

    /**
     * Rebuild the active document through the backend.
     *
     * With `restoreFromCache` (document open after a memory-cache miss), an
     * otherwise-full build goes through the partial RPC with an empty dirty
     * set instead: clean features restore from the zip sidecar and only
     * tessellation runs, with per-feature fallback to execution on any miss.
     * `loadingMessage` overrides the generic spinner text for a long, known
     * build (e.g. the W7-X generator).
     */
    async rebuildDocument(restoreFromCache = false, loadingMessage?: string): Promise<void> {
        if (this.rebuildPromise !== undefined) {
            this.rebuildPending = true;
            return;
        }
        const promise = this.doRebuildDocument(restoreFromCache, loadingMessage);
        this.rebuildPromise = promise;
        try {
            await promise;
        } finally {
            // A new document can invalidate this build and start another one
            // while the old RPC is still winding down; never clear the newer
            // promise or its queued follow-up from this older call.
            if (this.rebuildPromise === promise) {
                this.rebuildPromise = undefined;
                if (this.rebuildPending) {
                    this.rebuildPending = false;
                    this.scheduleDocumentRebuild();
                }
            }
        }
    }

    private async doRebuildDocument(restoreFromCache = false, loadingMessage?: string): Promise<void> {
        // A real rebuild supersedes any candidate preview for the old model.
        this.ghostPreviewService?.clear();
        const doc = this.documentStore.document;
        const revision = this.documentStore.revision;
        if (doc === undefined) {
            this.messageService.warn('No CAD document is active.');
            return;
        }
        if (this.documentStore.dirty || this.documentStore.uri === undefined) {
            const saved = await this.saveDocument();
            if (saved === false || this.documentStore.uri === undefined) {
                return; // Cancelled, failed or stale save: do not build another revision.
            }
        }
        const filePath = new URI(this.documentStore.uri).path.toString();
        const displayTolerance = doc.displayTolerance;
        const assembly = getAssemblySection(doc);
        const hasGroundedAssembly = assembly !== undefined && assembly.groundedInstanceId !== '';
        if (doc.features.length === 0 && doc.curves.length === 0 && !hasGroundedAssembly) {
            // Nothing to build yet (e.g. a fresh document with only sketches):
            // skip the backend round-trip — it reports "produced no solids" —
            // and present the empty state instead of a failure. A grounded
            // assembly is buildable even when it has no features or curves.
            this.buildWarnings = [];
            this.dismissBuildError();
            this.documentStore.setFeatureResults([]);
            this.rebuildTracker.succeed();
            this.buildStale = false;
            this.messageService.info('Nothing to build yet — add a solid feature first.');
            return;
        }
        // Drain the accumulated dirty set into this build; unknown scope (or a
        // fresh open) yields an empty list → full build below.
        const attempted = this.rebuildTracker.beginBuild() ?? [];
        let plan: string[] | undefined;
        try {
            plan = planDirtyRebuild(doc, attempted).featureIds;
        } catch (error) {
            console.warn('[CadViewport] Dirty-plan unavailable, falling back to full build:', error);
            plan = undefined;
        }
        const usePartial = plan !== undefined && shouldUsePartialPlan(plan, doc.features.length);
        // Cross-session open fast path: with a fresh tracker the plan is empty
        // (would-be-full), so restore everything from the zip sidecar instead —
        // clean features deserialize with zero booleans and only tessellation
        // runs. Any miss executes that feature; without partial support the
        // transport fallback runs the full build.
        const restoreAll = restoreFromCache && !usePartial;
        const generation = this.documentOpenGeneration;
        const token = ++this.rebuildToken;
        this.setLoading(
            true,
            loadingMessage ??
                (usePartial
                    ? `Rebuilding ${plan!.length} of ${doc.features.length} features...`
                    : restoreAll
                      ? 'Restoring cached geometry...'
                      : 'Rebuilding CAD geometry...')
        );
        // The backend rewrites <stem>.tess.json at the same path, so a rebuild
        // must not trust the path-equality check in handleModelChange. Keep
        // tessData on screen (the old model) until the new tessellation lands.
        this.invalidateTessellation();
        try {
            const result = usePartial
                ? await this.buildPartialWithFallback(filePath, plan!, displayTolerance)
                : restoreAll
                  ? await this.buildPartialWithFallback(filePath, [], displayTolerance)
                  : await this.backendService.buildDocument({ scriptPath: filePath, tolerance: displayTolerance });
            if (token !== this.rebuildToken || generation !== this.documentOpenGeneration) {
                // Cancelled or superseded while in flight: keep the attempted
                // ids dirty so the next rebuild retries them. A superseded
                // document must not dirty the newer document's tracker.
                if (generation === this.documentOpenGeneration) {
                    this.rebuildTracker.noteEdit(attempted);
                }
                return;
            }
            this.pendingPartialJobId = undefined;
            this.documentStore.setFeatureResults(result.featureResults ?? []);
            this.documentStore.setProjectedPrimitives(result.projectedPrimitives);
            if (result.success) {
                this.repairPreviewBuildCounter += 1;
                const provenance: RepairPreviewProvenance = {
                    documentEpoch: this.documentStore.documentEpoch,
                    revision,
                    buildGeneration: this.repairPreviewBuildCounter,
                    meshGeneration: this.repairPreviewMeshCounter,
                    buildSucceeded: true
                };
                this.pendingRepairProvenance = provenance;
                this.documentStore.setReferenceResults(stampReferenceResults(result.referenceResults ?? [], provenance));
            } else {
                this.pendingRepairProvenance = undefined;
                this.repairPreviewProvenance = undefined;
                this.documentStore.setReferenceResults([]);
            }
            this.buildWarnings = result.warnings ?? [];
            const rows = buildFailures(doc.features, result.featureResults ?? []);
            const failures = rows.length > 0 && revision === this.documentStore.revision ? { revision, rows } : undefined;
            if (rows.length > 0) {
                // The in-memory tessellation alone cannot restore failed feature diagnostics.
                this.resultCache.delete(cacheKeyForDocument(this.documentStore.uri, doc.name));
            }
            if (result.success) {
                this.failedFeatures = failures;
                this.rebuildTracker.succeed();
                this.buildStale = false;
                this.stateManager.setModel({ scriptPath: filePath, result, manifest: result.regionManifest });
                const solids = result.solidCount ?? 0;
                const triangles = result.triangleCount ?? 0;
                this.messageService.info(
                    `CAD rebuild: ${solids} solid${solids === 1 ? '' : 's'}, ${triangles} triangle${triangles === 1 ? '' : 's'}`
                );
                if (rows.length === 0) {
                    await this.cacheSuccessfulBuild(doc, result);
                }
            } else {
                const message = result.error || 'Document rebuild failed.';
                this.rebuildTracker.fail(message, attempted);
                this.showBuildError(message, failures);
                this.messageService.error(message);
            }
        } catch (error) {
            if (token !== this.rebuildToken || generation !== this.documentOpenGeneration) {
                if (generation === this.documentOpenGeneration) {
                    this.rebuildTracker.noteEdit(attempted);
                }
                return;
            }
            this.pendingPartialJobId = undefined;
            const message = error instanceof Error ? error.message : String(error);
            this.rebuildTracker.fail(message, attempted);
            this.showBuildError(message);
            this.messageService.error(message);
        }
    }

    /**
     * Partial rebuild with a one-time fallback: when the backend does not
     * (yet) implement ``buildFeaturesPartial`` the transport throws and the
     * existing full-build path runs instead. A reached backend returning
     * ``success: false`` is a real build error and is NOT retried as full.
     *
     * The spinner claim is corrected in place before the full build: the
     * caller set a "N of M" message optimistically, so a fallback must say
     * that every feature is rebuilding (once per viewport instance warned).
     */
    private async buildPartialWithFallback(
        filePath: string,
        featureIds: string[],
        displayTolerance?: number
    ): Promise<GeometryBuildResult> {
        const jobId = `cad-partial-${Date.now()}-${this.partialJobCounter++}`;
        this.pendingPartialJobId = jobId;
        try {
            // Defensive: a third-party service may still omit the optional RPC.
            const partial = (this.backendService as Partial<NukeCadBackendService>).buildFeaturesPartial;
            if (typeof partial !== 'function') {
                throw new Error('buildFeaturesPartial is not implemented by the backend service.');
            }
            return await partial.call(this.backendService, {
                scriptPath: filePath,
                featureIds,
                cacheDir: partialCacheDirForDocument(filePath),
                sizeCapMB: this.preferences['nukeCad.resultCacheSizeMB'],
                jobId,
                tolerance: displayTolerance
            });
        } catch (error) {
            const doc = this.documentStore?.document;
            const featureCount = doc?.features.length ?? 0;
            if (!this.partialFallbackWarned) {
                this.partialFallbackWarned = true;
                console.warn(`[CadViewport] Partial rebuild unavailable for ${featureCount} features, falling back to full build:`, error);
            }
            if (doc !== undefined) {
                // Replace the caller's optimistic "N of M" claim before the
                // full build starts so the spinner never overstates the work.
                this.setLoading(true, `Rebuilding all ${featureCount} features (cache unavailable)`);
            }
            this.pendingPartialJobId = undefined;
            return this.backendService.buildDocument({ scriptPath: filePath, tolerance: displayTolerance });
        }
    }

    /**
     * Cancel the in-flight document rebuild, if any.
     *
     * Signals the backend job, drops the late result by token, and returns
     * the tracker to stale (queued edits preserved) or cancelled. Existing
     * geometry stays on screen; no error banner — cancellation is not a
     * failure. In auto mode a still-stale tracker schedules a follow-up.
     */
    async cancelDocumentRebuild(): Promise<void> {
        this.rebuildToken++;
        const jobId = this.pendingPartialJobId;
        this.pendingPartialJobId = undefined;
        if (jobId !== undefined) {
            try {
                await this.backendService.cancelJob(jobId);
            } catch (error) {
                console.warn('[CadViewport] Partial-rebuild cancel failed:', error);
            }
        }
        this.rebuildTracker.cancel();
        this.setLoading(false);
        if (this.rebuildTracker.getState().status === 'stale' && this.preferences['nukeCad.rebuildOnEdit'] !== 'manual') {
            this.scheduleDocumentRebuild([]);
        }
    }

    /**
     * Record a successful build's tessellation + content keys in the
     * in-session memory cache for the open fast path. Best-effort: failures
     * only skip the fast path, never the build.
     */
    private async cacheSuccessfulBuild(doc: NukeCadDocument, result: GeometryBuildResult): Promise<void> {
        if (!result.success || result.tessPath === undefined) {
            return;
        }
        try {
            const content = await this.fileService.readFile(new URI(result.tessPath));
            const table = computeResultCacheKeys(doc, {
                builderVersion: RESULT_CACHE_BUILDER_VERSION,
                ocpVersion: RESULT_CACHE_OCP_UNKNOWN
            });
            this.resultCache.set(cacheKeyForDocument(this.documentStore.uri, doc.name), {
                keys: table.keys,
                builderVersion: RESULT_CACHE_BUILDER_VERSION,
                ocpVersion: RESULT_CACHE_OCP_UNKNOWN,
                schemaVersion: doc.version,
                tessText: content.value.toString()
            });
        } catch (error) {
            console.warn('[CadViewport] Result-cache store skipped:', error);
        }
    }

    private async doEnterSketch(
        kind: DatumKind,
        offset: number,
        reference?: TopologyRef,
        extra?: { points?: readonly CurvePoint[]; faces?: TopologyRef[] }
    ): Promise<void> {
        const doc = this.documentStore.document;
        if (doc === undefined) {
            return;
        }
        const existingSketch = this.editingSketchId !== undefined ? doc.sketches.find((s) => s.id === this.editingSketchId) : undefined;
        let datumId: string | undefined;
        if (existingSketch !== undefined) {
            datumId = existingSketch.datumId;
        } else {
            // New sketch: find or create a datum matching the picker choice.
            const builtInId = kind !== 'face' ? this.datumIdForKind(kind) : undefined;
            if (kind !== 'face' && offset === 0 && builtInId !== undefined) {
                datumId = builtInId;
            } else {
                const datumResult = this.documentStore.addDatum(kind, offset, reference, extra);
                if (!datumResult.success) {
                    this.showBuildError(datumResult.error || 'Failed to create datum.');
                    this.messageService.error(datumResult.error || 'Failed to create datum.');
                    this.sketchSetupVisible = false;
                    this.sketchEntering = false;
                    this.facePickMode = undefined;
                    this.update();
                    return;
                }
                datumId = datumResult.value;
            }
        }
        if (datumId === undefined) {
            this.showBuildError(`Could not resolve datum for ${kind} offset ${offset}`);
            this.messageService.error(`Could not resolve datum for ${kind} offset ${offset}`);
            this.sketchEntering = false;
            this.sketchSetupVisible = false;
            this.facePickMode = undefined;
            this.update();
            return;
        }
        const sketchDef: SketchDef | undefined =
            existingSketch !== undefined
                ? { ...existingSketch, primitives: [...existingSketch.primitives], constraints: [...existingSketch.constraints] }
                : {
                      id: createSketchId(),
                      name: `Sketch ${doc.sketches.length + 1}`,
                      datumId,
                      primitives: [],
                      constraints: [],
                      dimensions: []
                  };
        if (existingSketch === undefined) {
            // Pre-register the new sketch so it can be referenced by features
            // even before the user exits sketch mode.
            const result = this.documentStore.upsertSketch(sketchDef);
            if (!result.success) {
                this.showBuildError(result.error || 'Failed to register new sketch.');
                this.sketchEntering = false;
                this.messageService.error(result.error || 'Failed to register new sketch.');
                this.sketchSetupVisible = false;
                this.facePickMode = undefined;
                this.update();
                return;
            }
        }
        this.editingSketchId = sketchDef.id;
        const inheritedParameters = { ...doc.parameters };
        try {
            await this.sketchController?.enterSketch(
                kind,
                offset,
                this.sketchCamera,
                // Always restore from the def (even for brand-new sketches): the
                // session must round-trip the pre-registered id and datumId, or
                // the exit-time upsert fails validation and traps the user in
                // sketch mode.
                sketchDef,
                inheritedParameters,
                reference
            );
            this.unregisterRecoverySketch?.();
            const controller = this.sketchController;
            if (controller !== undefined) {
                this.unregisterRecoverySketch = this.recoveryService.registerSketchSource({
                    mode: existingSketch !== undefined ? 'edit' : 'new',
                    sketchId: sketchDef.id,
                    datumId: sketchDef.datumId,
                    baselineRevision: this.documentStore.revision,
                    baselineSequence: controller.getStableSketchSequence(),
                    source: {
                        getStableSketch: () => controller.getStableSketchSnapshot(),
                        getStableSketchSequence: () => controller.getStableSketchSequence(),
                        onStableSketch: (listener) => controller.onStableSketch(({ sequence, sketch }) => listener({ sequence, sketch }))
                    }
                });
            }
            // The sketch toolbar replaces the document ribbon, so the button
            // that started the session is gone. Put focus back on the viewport
            // or the single-key tool shortcuts stay inert until the first click.
            const container = this.node.querySelector<HTMLElement>('.cad-viewport') ?? (this.node as HTMLElement);
            container.focus?.({ preventScroll: true });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.showBuildError(`Failed to start sketch solver: ${message}`);
            this.messageService.error(`Failed to start sketch solver: ${message}`);
            this.sketchSetupVisible = false;
            this.sketchEntering = false;
            this.facePickMode = undefined;
            this.editingSketchId = undefined;
            this.unregisterRecoverySketch?.();
            this.unregisterRecoverySketch = undefined;
            this.update();
        } finally {
            if (this.sketchEntering) {
                this.sketchEntering = false;
                this.update();
            }
        }
    }

    private datumIdForKind(kind: DatumKind): string | undefined {
        const map: Record<string, string> = { XY: 'datum-xy', YZ: 'datum-yz', XZ: 'datum-xz' };
        return map[kind];
    }

    private async doExitSketch(): Promise<void> {
        const session = this.sketchController?.getSession();
        if (session === undefined) {
            this.sketchSetupVisible = false;
            this.update();
            return;
        }
        const def = session.toSketchDef();
        const result = this.documentStore.upsertSketch(def);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to save sketch to document.');
            // Stay in sketch mode so the user can fix the issue.
            return;
        }
        this.editingSketchId = undefined;
        await this.sketchController?.exitSketch();
        this.unregisterRecoverySketch?.();
        this.unregisterRecoverySketch = undefined;
        this.sketchSetupVisible = false;
        this.facePickMode = undefined;
        const doc = this.documentStore.document;
        const dirtyIds = doc !== undefined ? featuresConsumingSketch(doc, def.id) : undefined;
        if (this.documentStore.uri === undefined) {
            // The sketch is already in the in-memory document. Do not run the
            // rebuild here: its save path would silently open the generic file
            // dialog. Ask explicitly whether to save and build instead.
            this.showSketchSavePrompt(dirtyIds);
            return;
        }
        this.scheduleDocumentRebuild(dirtyIds);
    }

    /** Show the explicit save-to-build prompt for an unsaved document. */
    private showSketchSavePrompt(dirtyIds?: readonly string[]): void {
        // A queued auto-rebuild would run the silent save path first and open
        // the generic file dialog behind this prompt.
        this.clearSaveRebuildTimer();
        this.sketchSavePromptGeneration++;
        this.sketchSavePromptOpen = true;
        this.pendingSketchRebuildIds = dirtyIds;
        this.update();
    }

    /** Close the prompt without scheduling a build. */
    private dismissSketchSavePrompt(): void {
        this.sketchSavePromptGeneration++;
        this.sketchSavePromptOpen = false;
        this.pendingSketchRebuildIds = undefined;
        this.update();
    }

    /** Drop the prompt and its warning state when the document is replaced or closed. */
    private resetSketchSavePromptState(): void {
        this.sketchSavePromptGeneration++;
        this.sketchSavePromptOpen = false;
        this.pendingSketchRebuildIds = undefined;
        this.unsavedSketchWarningShown = false;
    }

    /**
     * Save an unsaved document from the prompt, then build.
     *
     * The prompt is unmounted before the native save dialog opens so the modal
     * cannot cover it. A cancelled dialog reopens the prompt with the sketch
     * still in the in-memory document; a successful save schedules the rebuild.
     */
    private async saveSketchFromPrompt(): Promise<void> {
        if (!this.sketchSavePromptOpen) {
            return;
        }
        const generation = this.sketchSavePromptGeneration;
        const dirtyIds = this.pendingSketchRebuildIds;
        this.sketchSavePromptOpen = false;
        this.update();
        // Let Lumino flush the update turn before Theia opens its file dialog.
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        if (generation !== this.sketchSavePromptGeneration) {
            return;
        }
        try {
            const saved = await this.saveDocument(false);
            if (!saved) {
                if (generation === this.sketchSavePromptGeneration && this.documentStore.hasDocument) {
                    this.showSketchSavePrompt(dirtyIds);
                }
                return;
            }
        } catch (error) {
            if (generation !== this.sketchSavePromptGeneration) {
                return;
            }
            this.showSketchSavePrompt(dirtyIds);
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Failed to save the CAD document: ${message}`);
            return;
        }
        if (generation !== this.sketchSavePromptGeneration) {
            return;
        }
        if (!this.documentStore.hasDocument) {
            return;
        }
        if (this.documentStore.uri === undefined) {
            // User cancelled the native save dialog: keep the sketch and ask again.
            this.showSketchSavePrompt(dirtyIds);
            return;
        }
        this.dismissSketchSavePrompt();
        this.scheduleDocumentRebuild(dirtyIds);
    }

    private scheduleDocumentRebuild(dirtyIds?: readonly string[]): void {
        if (!this.documentStore.hasDocument) {
            return;
        }
        // Every edit feeds the dirty plan; unknown scope conservatively marks
        // the whole tree (the next rebuild then takes the full path).
        const doc = this.documentStore.document;
        this.rebuildTracker.noteEdit(dirtyIds ?? (doc !== undefined ? allFeatureIds(doc) : []));
        if (this.preferences['nukeCad.rebuildOnEdit'] === 'manual') {
            // Manual mode never starts a timer or rebuild from an edit; the
            // stale banner offers the on-demand rebuild instead.
            this.buildStale = true;
            this.update();
            return;
        }
        if (this.rebuildPromise !== undefined) {
            this.rebuildPending = true;
            return;
        }
        this.clearSaveRebuildTimer();
        this.saveRebuildTimer = setTimeout(() => {
            this.saveRebuildTimer = undefined;
            void this.commandService.executeCommand(NukeCadCommands.REBUILD_GEOMETRY.id);
        }, 500);
    }

    private activeDocumentEpoch?: number;

    private onDocumentChange(): void {
        // Model replacement clears the repeat target; undo within the same
        // document keeps it.
        this.repeatTargetState.syncDocumentEpoch(this.documentStore.documentEpoch);
        if (this.failedFeatures && this.failedFeatures.revision !== this.documentStore.revision) {
            this.failedFeatures = undefined;
        }
        if (this.activeDocumentEpoch !== this.documentStore.documentEpoch || !this.documentStore.hasDocument) {
            this.activeDocumentEpoch = this.documentStore.documentEpoch;
            this.repairPreviewProvenance = undefined;
            this.repairPreviewRequest = undefined;
            this.featureTreePanel?.invalidateRepairPreview();
            if (this.featureCreationType !== undefined || this.previewTessData !== undefined) {
                this.handleCancelFeatureCreation();
            }
        } else if (
            this.repairPreviewRequest !== undefined &&
            (this.repairPreviewRequest.revision !== this.documentStore.revision ||
                this.repairPreviewRequest.documentEpoch !== this.documentStore.documentEpoch)
        ) {
            this.repairPreviewRequest = undefined;
            this.featureTreePanel?.invalidateRepairPreview();
        }
        if (!this.documentStore.hasDocument) {
            // A closed document must not leave the save prompt mounted.
            this.resetSketchSavePromptState();
        }
        const doc = this.documentStore.document;
        if (doc !== undefined && this.documentStore.uri === undefined) {
            // Untitled document: update the widget title but do not rebuild automatically.
            this.title.label = `CAD Viewport · ${doc.name}`;
            this.update();
            return;
        }
        // A saved/opened document or no document at all resets the untitled marker.
        if (this.title.label !== CadViewportWidget.LABEL) {
            this.title.label = CadViewportWidget.LABEL;
        }
        this.update();
    }

    /** Refresh the toolbar's neutral prompt actions without blocking rendering. */
    private async refreshAskAiActions(): Promise<void> {
        const generation = ++this.askAiGeneration;
        const actions = await this.askAiService.getAskAiActions();
        if (generation !== this.askAiGeneration) {
            return;
        }
        const changed = JSON.stringify(actions) !== JSON.stringify(this.askAiActions);
        this.askAiActions = actions;
        if (changed) {
            this.update();
        }
    }

    /** Open one resolved prompt action through the neutral NukeAI command. */
    private async executeAskAiAction(action: NukeAskAiActionLike): Promise<void> {
        const result = await this.askAiService.executeAskAiAction(action.id);
        if (!result.ok) {
            this.messageService.warn(result.message ?? `NukeAI could not open ${action.title}.`);
        }
    }

    /** Publish the viewport build lifecycle to the bounded CAD UI context. */
    private publishBuildStatus(): void {
        const result = this.stateManager.model?.result;
        const status = this.buildError !== undefined ? 'failed' : result === undefined ? 'idle' : result.success ? 'succeeded' : 'failed';
        this.uiContext?.setBuildStatus(status);
    }

    /** Show a loading indicator over the current geometry while a rebuild runs. */
    setLoading(loading: boolean, message = 'Rebuilding CAD geometry...'): void {
        if (loading) {
            this.uiContext?.setBuildStatus('building');
            // Invalidate any in-flight tessellation load; a rebuild supersedes it.
            this.tessLoadToken++;
            this.tessLoadInFlight = false;
            this.loadingMessage = message;
            this.buildError = undefined;
            this.failedFeatures = undefined;
            this.buildWarnings = [];
        }
        // Callers clear their own spinner when the build resolves, but the
        // viewport stays in the loading state until the requested
        // tessellation is parsed and on screen.
        this.loading = loading || this.tessLoadInFlight;
        if (!loading) {
            this.publishBuildStatus();
        }
        this.update();
    }

    /** Surface a build failure as a dismissible banner inside the viewport. */
    showBuildError(message: string, failures?: FailedFeatures): void {
        this.tessLoadInFlight = false;
        this.loading = false;
        this.buildError = message;
        this.failedFeatures = failures;
        this.uiContext?.setBuildStatus('failed');
        this.update();
    }

    /**
     * Forget which tessellation is on screen so the next model change reloads
     * it. The backend rewrites `<stem>.tess.json` at the same path on every
     * build, so path equality alone cannot detect a rebuild. `tessData` stays
     * untouched: the previous model remains visible during the build.
     */
    private invalidateTessellation(): void {
        this.loadedTessPath = undefined;
        this.repairPreviewProvenance = undefined;
        this.pendingRepairProvenance = undefined;
        if (this.repairPreviewRequest !== undefined) {
            this.repairPreviewRequest = undefined;
            this.update();
        }
    }

    private handleModelChange(model: CadModel | undefined): void {
        const tessPath = model?.result.tessPath;
        const token = ++this.tessLoadToken;
        this.tessLoadInFlight = false;
        if (!tessPath) {
            this.tessData = undefined;
            this.loadedTessPath = undefined;
            this.loading = false;
            this.stateManager.setSolidSummaries([]);
            this.update();
            return;
        }
        if (tessPath === this.loadedTessPath && this.tessData !== undefined) {
            // Same tessellation already on screen; avoid a loading flash.
            this.loading = false;
            this.update();
            return;
        }
        // Keep the previous geometry on screen (with a loading indicator) until
        // the new tessellation arrives to avoid flashing the empty state.
        this.loading = true;
        this.loadingMessage = 'Loading CAD model...';
        this.buildError = undefined;
        this.stateManager.setSolidSummaries([]);
        this.update();
        this.tessLoadInFlight = true;
        this.loadTessellation(tessPath, token).catch((err) => {
            console.error('[CadViewport] Failed to load tessellation:', err);
            if (token === this.tessLoadToken) {
                this.tessLoadInFlight = false;
                this.loading = false;
                this.buildError = err instanceof Error ? err.message : String(err);
                this.failedFeatures = undefined;
                this.update();
            }
        });
    }

    private async loadTessellation(path: string, token: number): Promise<void> {
        const t0 = PROFILE_TESSELLATION_LOAD ? performance.now() : 0;
        const content = await this.fileService.readFile(new URI(path));
        const tRead = PROFILE_TESSELLATION_LOAD ? performance.now() : 0;
        if (token !== this.tessLoadToken) {
            return; // A newer model or rebuild superseded this load.
        }
        this.tessData = await parseTessellationAsync(content.value.toString());
        if (token !== this.tessLoadToken) {
            return; // A newer model or rebuild superseded this parse.
        }
        if (PROFILE_TESSELLATION_LOAD) {
            const tParse = performance.now();
            console.log(
                `[CadViewport] profile: read ${(tRead - t0).toFixed(0)} ms, parse ${(tParse - tRead).toFixed(0)} ms, ${(content.value.toString().length / 1e6).toFixed(1)} MB`
            );
        }
        this.loadedTessPath = path;
        this.finalizeRepairPreviewProvenance();
        this.stateManager.setSolidSummaries(buildSolidSummaries(this.tessData.solids));
        this.tessLoadInFlight = false;
        this.loading = false;
        this.update();
    }

    /** Debounce saves of the active script-source model into a geometry rebuild. */
    private onModelScriptSaved(document: MonacoEditorModel): void {
        const scriptPath = this.stateManager.scriptPath;
        if (!scriptPath) {
            return;
        }
        if (scriptPath.toLowerCase().endsWith('.nuke-cad')) {
            // Document-mode models are not text-edited; rebuild is triggered
            // explicitly or after sketch/feature mutations.
            return;
        }
        if (!scriptPath.toLowerCase().endsWith('.py')) {
            return; // Only script-source models rebuild on save (STEP imports are read-only).
        }
        if (new URI(document.uri).path.toString() !== scriptPath) {
            return;
        }
        this.clearSaveRebuildTimer();
        this.saveRebuildTimer = setTimeout(() => {
            this.saveRebuildTimer = undefined;
            this.commandService.executeCommand(NukeCadCommands.REBUILD_GEOMETRY.id).catch((err) => {
                console.error('[CadViewport] Save-triggered rebuild failed:', err);
            });
        }, 500);
    }

    private clearSaveRebuildTimer(): void {
        if (this.saveRebuildTimer !== undefined) {
            clearTimeout(this.saveRebuildTimer);
            this.saveRebuildTimer = undefined;
        }
    }

    /**
     * Open a `.nuke-cad` document by URI (public entry point for the open handler).
     *
     * Delegates to the document load path, which reloads the tessellation
     * after the build.
     */
    public async openModel(uri: URI, options: { readonly replacementConfirmed?: boolean } = {}): Promise<void> {
        await this.openDocumentModel(uri, uri.path.toString(), this.beginModelOpen(), options.replacementConfirmed === true);
    }

    /** Confirmation hook for other open routes (explorer open handler). */
    public confirmModelReplacement(targetLabel: string): Promise<boolean> {
        return this.confirmDocumentReplacement(targetLabel);
    }

    /**
     * Whether opening another model would need a user decision. Programmatic
     * callers must reject with a structured error instead of opening dialogs.
     */
    public requiresInteractiveReplacement(): boolean {
        return this.documentStore.dirty === true || this.liveModelingSessionActive();
    }

    /** Capture the active document/model identity before an async built-model load. */
    private captureModelOpenSource(): {
        readonly hasDocument: boolean;
        readonly hasModel: boolean;
        readonly epoch: number;
        readonly revision: number;
    } {
        return {
            hasDocument: this.documentStore.hasDocument === true,
            hasModel: this.stateManager.model !== undefined,
            epoch: this.documentStore.documentEpoch ?? 0,
            revision: this.documentStore.revision ?? 0
        };
    }

    /**
     * True when the open generation still owns the load and the active native
     * document has not been edited/replaced/rebuilt-model state changed while
     * geometry was loading. Prevents a late STEP/Python result discarding edits.
     */
    private isModelOpenCurrentWithSource(
        generation: number,
        source: { readonly hasDocument: boolean; readonly hasModel: boolean; readonly epoch: number; readonly revision: number }
    ): boolean {
        if (generation !== this.documentOpenGeneration) {
            return false;
        }
        const current = this.captureModelOpenSource();
        return (
            current.hasDocument === source.hasDocument &&
            current.hasModel === source.hasModel &&
            current.epoch === source.epoch &&
            current.revision === source.revision
        );
    }

    /**
     * Start a top-level model open and return its arbitration token. Every
     * subsequent open (recent model, dialog, open handler) bumps the same
     * generation; a delayed load checks {@link isModelOpenCurrent} before
     * installing its model or surfacing an error.
     */
    public beginModelOpen(): number {
        this.openingRecentUri = undefined;
        this.recentOpenError = undefined;
        return ++this.documentOpenGeneration;
    }

    /** Whether an open token still owns the current model selection. */
    public isModelOpenCurrent(token: number): boolean {
        return token === this.documentOpenGeneration;
    }

    /**
     * Record one canonical model URI in the workspace-scoped recent list.
     * Ordinary automatic saves during a rebuild must not reorder history:
     * recording an entry already at the front is a no-op.
     */
    public recordRecentModel(uri: string): void {
        const canonical = canonicalRecentModelUri(uri);
        if (canonical === undefined || this.recentModelsService === undefined) {
            return;
        }
        if (this.recentModelsService.entries[0]?.uri === canonical) {
            return;
        }
        void this.recentModelsService.record(canonical);
    }

    /**
     * Open a CAD model script, STEP file, or `.nuke-cad` document chosen from
     * the Open dialog.
     */
    protected async openModelFromDialog(): Promise<void> {
        // Only a confirmed choice takes ownership. Cancel leaves the in-flight open intact.
        const generation = this.documentOpenGeneration;
        const uri = await this.fileDialogService.showOpenDialog({
            title: 'Open CAD Model',
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false,
            filters: {
                'CAD Models': ['py', 'step', 'stp', 'brep', 'nuke-cad']
            }
        });
        if (uri && this.isModelOpenCurrent(generation)) {
            await this.openResolvedModelUri(uri);
        }
    }

    /**
     * Shared open path for one already-resolved model URI (dialog, recent
     * models). Native documents go through the generation-guarded document
     * open; STEP/BREP/script follow the explicit CAD open behavior, honoring
     * the script sandbox preference with no unsandboxed fallback on sandbox
     * failure. Returns true when a model was accepted/installed.
     */
    public async openResolvedModelUri(uri: URI, generation = this.beginModelOpen()): Promise<boolean> {
        if (!this.isModelOpenCurrent(generation)) {
            return false;
        }
        const filePath = uri.path.toString();
        const ext = uri.path.ext.toLowerCase();

        if (ext === '.nuke-cad') {
            return this.openDocumentModel(uri, filePath, generation);
        }

        // Replacing a native document or another built model requires the same
        // deliberate decision before any script/sandbox work starts.
        if (this.documentStore.hasDocument || this.stateManager.model !== undefined) {
            const proceed = await this.confirmDocumentReplacement(`open ${uri.path.base}`);
            if (!proceed) {
                return false;
            }
            if (!this.isModelOpenCurrent(generation)) {
                return false;
            }
        }

        const sourceIntent = this.captureModelOpenSource();
        if (ext === '.py' && this.preferences['nukeCad.scriptAuthoringEnabled'] === true) {
            this.setLoading(true, 'Building CAD geometry in the sandbox...');
            try {
                return await this.openSandboxedScriptFromDialog(filePath, uri, generation, sourceIntent);
            } finally {
                if (generation === this.documentOpenGeneration) {
                    this.setLoading(false);
                }
            }
        }

        const sourceType: 'script' | 'step' = ext === '.py' ? 'script' : 'step';

        this.setLoading(true, sourceType === 'step' ? 'Importing STEP file...' : 'Building CAD geometry...');

        this.messageService.info(`Loading CAD model: ${filePath}`);
        try {
            const result: GeometryBuildResult = await this.backendService.buildGeometry({
                scriptPath: filePath,
                sourceType,
                exportDagmc: sourceType === 'script' ? undefined : false,
                exportMesh: sourceType === 'script' ? undefined : false
            });
            if (!this.isModelOpenCurrentWithSource(generation, sourceIntent)) {
                if (generation === this.documentOpenGeneration) {
                    this.messageService.warn('The active CAD document changed while the model was loading; the new model was not opened.');
                }
                return false;
            }
            if (result.success) {
                if (this.documentStore.hasDocument) {
                    this.documentStore.closeDocument();
                }
                if (this.tessData !== undefined || this.stateManager.model !== undefined) {
                    this.resetViewportModel();
                    if (typeof this.handleCancelFeatureCreation === 'function') {
                        this.handleCancelFeatureCreation();
                    }
                    this.editingSketchId = undefined;
                    this.sketchSetupVisible = false;
                    this.sketchEntering = false;
                }
                this.stateManager.setModel({
                    scriptPath: filePath,
                    result,
                    manifest: result.regionManifest
                });
                this.buildWarnings = result.warnings ?? [];
                this.recordRecentModel(uri.toString());
                this.messageService.info(`Loaded ${result.solidCount ?? 0} solids, ${result.triangleCount ?? 0} triangles`);
                return true;
            }
            const message = result.error || 'Failed to load CAD model.';
            this.buildError = message;
            this.messageService.error(message);
            return false;
        } catch (error) {
            if (!this.isModelOpenCurrentWithSource(generation, sourceIntent)) {
                return false;
            }
            const message = error instanceof Error ? error.message : String(error);
            this.buildError = message;
            this.messageService.error(message);
            return false;
        } finally {
            if (generation === this.documentOpenGeneration) {
                this.setLoading(false);
            }
        }
    }

    /**
     * Explicit activation of a recent model row: only from the no-document
     * welcome, resolves the file once, then routes through the shared CAD open.
     * A missing/inaccessible file shows an inline status with Retry and Remove
     * while keeping the entry; a model opened elsewhere during the request wins.
     */
    protected async handleOpenRecentModel(uriString: string): Promise<void> {
        if (this.documentStore.hasDocument || this.stateManager.model !== undefined || (this.loading && !this.openingRecentUri)) {
            return;
        }
        // Claim the selection before resolving. A previous build may finish while
        // the new file is still being checked, even if that check ultimately fails.
        const generation = this.beginModelOpen();
        this.openingRecentUri = uriString;
        this.setLoading(true, 'Checking model file…');
        try {
            const uri = new URI(uriString);
            const stat = await this.fileService.resolve(uri);
            if (!this.isModelOpenCurrent(generation) || this.documentStore.hasDocument || this.stateManager.model !== undefined) {
                return;
            }
            if (stat.isDirectory) {
                throw new Error('Choose a model file, not a folder.');
            }
            const accepted = await this.openResolvedModelUri(uri, generation);
            if (!accepted && this.isModelOpenCurrent(generation)) {
                this.recentOpenError = { uri: uriString, message: this.buildError ?? 'Could not open this model.' };
            }
        } catch (error) {
            if (this.isModelOpenCurrent(generation) && !this.documentStore.hasDocument && this.stateManager.model === undefined) {
                const message = error instanceof Error && error.message.length > 0 ? error.message : 'The file is missing or inaccessible.';
                this.recentOpenError = { uri: uriString, message };
            }
        } finally {
            if (this.isModelOpenCurrent(generation)) {
                this.openingRecentUri = undefined;
                this.setLoading(false);
            }
        }
    }

    private cancelRecentOpen(): void {
        if (this.openingRecentUri && !this.documentStore.hasDocument && this.stateManager.model === undefined) {
            this.beginModelOpen();
            this.setLoading(false);
        }
    }

    protected readonly handleRemoveRecentModel = (uri: string): void => {
        if (this.openingRecentUri === uri) {
            this.cancelRecentOpen();
        }
        if (this.recentOpenError?.uri === uri) {
            this.recentOpenError = undefined;
        }
        void this.recentModelsService?.remove(uri);
    };

    protected readonly handleClearRecentModels = (): void => {
        this.cancelRecentOpen();
        this.recentOpenError = undefined;
        void this.recentModelsService?.clear();
    };

    private async openSandboxedScriptFromDialog(
        filePath: string,
        uri: URI,
        generation: number,
        sourceIntent: { readonly hasDocument: boolean; readonly hasModel: boolean; readonly epoch: number; readonly revision: number }
    ): Promise<boolean> {
        let status: Awaited<ReturnType<NukeCadBackendService['getScriptSandboxStatus']>>;
        try {
            status = await this.backendService.getScriptSandboxStatus();
        } catch (error) {
            if (!this.isModelOpenCurrentWithSource(generation, sourceIntent)) {
                return false;
            }
            const message = `The bubblewrap script sandbox could not be probed: ${error instanceof Error ? error.message : String(error)}`;
            this.buildError = message;
            this.messageService.error(message);
            return false;
        }
        if (!this.isModelOpenCurrentWithSource(generation, sourceIntent)) {
            return false;
        }
        if (!status.available) {
            const reason = status.reason !== undefined && status.reason.length > 0 ? ` ${status.reason}` : '';
            const message = `Script authoring is enabled, but the bubblewrap sandbox is unavailable; this script cannot be opened unsandboxed.${reason}`;
            this.buildError = message;
            this.messageService.error(message);
            return false;
        }
        const roots = this.workspaceService.tryGetRoots().map((root) => root.resource.path.toString());
        const workspaceRoot = roots
            .filter((root) => path.isAbsolute(root) && (filePath === root || filePath.startsWith(`${root}${path.sep}`)))
            .map((root) => path.resolve(root))
            .sort((left, right) => right.length - left.length)[0];
        if (workspaceRoot === undefined) {
            const message = 'The CAD script is outside every workspace root.';
            this.buildError = message;
            this.messageService.error(message);
            return false;
        }
        const outputDirectory = path.join(workspaceRoot, '.nuke-ide', 'ai', 'cad-scripts', `open-${globalThis.crypto.randomUUID()}`, 'out');
        try {
            await this.fileService.createFolder(new URI(outputDirectory), { fromUserGesture: false }).catch(() => undefined);
            if (!this.isModelOpenCurrentWithSource(generation, sourceIntent)) {
                return false;
            }
            const result = await this.backendService.buildSandboxedScript({
                scriptPath: filePath,
                workspaceRoot,
                outputDirectory,
                tolerance: 0.1,
                timeoutSeconds: 120,
                memoryLimitMb: 4096,
                processLimit: 128,
                fileSizeLimitMb: 512,
                jobId: `cad-ai-script-open-${globalThis.crypto.randomUUID()}`
            });
            if (!this.isModelOpenCurrentWithSource(generation, sourceIntent)) {
                return false;
            }
            if (!result.success) {
                const message = result.error || 'The sandboxed CAD script build failed.';
                this.buildError = message;
                this.messageService.error(message);
                return false;
            }
            const geometry = sandboxedGeometryResult(result);
            if (this.documentStore.hasDocument) {
                this.documentStore.closeDocument();
            }
            if (this.tessData !== undefined || this.stateManager.model !== undefined) {
                this.resetViewportModel();
                this.handleCancelFeatureCreation();
                this.editingSketchId = undefined;
                this.sketchSetupVisible = false;
                this.sketchEntering = false;
            }
            this.stateManager.setModel({
                scriptPath: filePath,
                result: geometry,
                manifest: geometry.regionManifest,
                sandboxed: true
            });
            this.buildWarnings = geometry.warnings ?? [];
            this.recordRecentModel(uri.toString());
            this.messageService.info(`Loaded ${geometry.solidCount ?? 0} solids, ${geometry.triangleCount ?? 0} triangles`);
            return true;
        } catch (error) {
            if (!this.isModelOpenCurrentWithSource(generation, sourceIntent)) {
                return false;
            }
            const message = error instanceof Error ? error.message : String(error);
            this.buildError = message;
            this.messageService.error(message);
            return false;
        }
    }

    private async openDocumentModel(
        uri: URI,
        filePath: string,
        generation = this.beginModelOpen(),
        replacementConfirmed = false
    ): Promise<boolean> {
        // Read and validate the candidate before touching the current model or
        // viewport. A malformed file, cancelled choice or failed replacement
        // leaves the active document, camera, selection and history intact.
        if (!this.isModelOpenCurrent(generation)) {
            return false;
        }
        const targetUri = uri.toString();
        const sourceBeforeRead = this.captureModelOpenSource();
        this.setLoading(true, 'Loading CAD document...');
        try {
            const content = await this.fileService.read(uri);
            if (generation !== this.documentOpenGeneration) {
                return false;
            }
            if (replacementConfirmed && !this.isModelOpenCurrentWithSource(generation, sourceBeforeRead)) {
                this.messageService.warn('The active CAD document changed while the model was loading; the new model was not opened.');
                return false;
            }
            let json: unknown;
            try {
                json = JSON.parse(content.value.toString()) as unknown;
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                this.buildError = `Failed to load .nuke-cad document: ${message}`;
                this.messageService.error(this.buildError);
                return false;
            }
            const prepared = prepareNativeDocument(json);
            if (!prepared.ok) {
                this.buildError = prepared.error || 'Failed to load .nuke-cad document.';
                this.messageService.error(this.buildError);
                return false;
            }
            const activeJson = this.documentStore.document !== undefined ? JSON.stringify(this.documentStore.document, null, 2) : undefined;
            const same = decideSameFileOpen({
                activeUri: this.documentStore.uri,
                targetUri,
                activeJson,
                candidateJson: prepared.candidate.json,
                dirty: this.documentStore.dirty
            });
            if (same.action === 'no-op') {
                if (same.reason === 'dirty-document-preserved') {
                    this.messageService.info('The document is already open with unsaved changes; save a copy or discard them first.');
                }
                return true;
            }
            const wasDirty = this.documentStore.dirty;
            const sourceUriBefore = this.documentStore.uri;
            let proceed = replacementConfirmed;
            if (!proceed) {
                const sourceBeforeConfirm = this.captureModelOpenSource();
                proceed = await this.confirmDocumentReplacement(`open ${uri.path.base}`);
                if (!proceed) {
                    return false;
                }
                if (!this.isModelOpenCurrentWithSource(generation, sourceBeforeConfirm)) {
                    this.messageService.warn('The active CAD document changed while the model was loading; the new model was not opened.');
                    return false;
                }
            }
            if (generation !== this.documentOpenGeneration) {
                return false;
            }
            // Save and continue may have just written the very file being opened:
            // the active document now matches it, so reloading would lose nothing
            // and could only reintroduce a pre-save snapshot.
            const savedDuringGuard = wasDirty && !this.documentStore.dirty;
            if (savedDuringGuard && this.documentStore.uri === targetUri) {
                return true;
            }
            if (savedDuringGuard && sourceUriBefore === targetUri) {
                return true;
            }
            const coordinator = this.replacementCoordinator;
            const request = coordinator.beginRequest();
            if (!coordinator.claimRequest(request)) {
                return false;
            }
            if (!this.isModelOpenCurrent(generation)) {
                coordinator.cancelRequest(request);
                return false;
            }
            const commit = coordinator.commitPreparedDocument(request, prepared.candidate, { uri: targetUri, dirty: false });
            if (!commit.ok) {
                this.buildError = commit.error;
                this.messageService.error(commit.error);
                return false;
            }
            this.resetViewportModel();
            this.resetSketchSavePromptState();
            if (typeof this.handleCancelFeatureCreation === 'function') {
                this.handleCancelFeatureCreation();
            }
            this.editingSketchId = undefined;
            this.sketchSetupVisible = false;
            this.sketchEntering = false;
            this.facePickMode = undefined;
            // The load is accepted: record the recent entry once (before the
            // build, so a later feature build error does not hide the file).
            this.recordRecentModel(targetUri);
            void this.rememberRecoverySourceVersion(targetUri);
            // Opening a document always builds, in both rebuild modes.
            this.buildStale = false;
            this.rebuildTracker.reset();
            // A fresh open must not trust any tessellation left on screen:
            // the build rewrites the same `<stem>.tess.json` path.
            this.invalidateTessellation();
            this.setLoading(true, 'Loading CAD document...');
            const doc = this.documentStore.document;
            if (doc !== undefined && (await this.tryOpenFastPath(uri, filePath, doc, generation))) {
                return true;
            }
            if (generation !== this.documentOpenGeneration) {
                return false;
            }
            await this.rebuildDocument(true);
            return true;
        } catch (error) {
            if (generation !== this.documentOpenGeneration) {
                return false;
            }
            const message = error instanceof Error ? error.message : String(error);
            this.buildError = message;
            this.messageService.error(message);
            return false;
        } finally {
            if (generation === this.documentOpenGeneration) {
                this.setLoading(false);
            }
        }
    }

    /**
     * Open fast path: hash-check the document against the in-session memory
     * cache purely from the doc JSON (no OCP, no backend call). Full hit →
     * render the cached tessellation immediately with zero backend spawn;
     * miss → false and the caller restores from the zip sidecar (per-feature
     * fallback to execution), which populates the sidecar on the way.
     */
    private async tryOpenFastPath(uri: URI, filePath: string, doc: NukeCadDocument, generation: number): Promise<boolean> {
        const cached = this.resultCache.get(cacheKeyForDocument(uri.toString(), doc.name));
        const check = checkOpenFastPath(doc, cached);
        if (!check.hit || cached === undefined) {
            return false;
        }
        try {
            // Parse before publishing anything: a newer open can replace the
            // document while the cached tessellation is being parsed.
            const tessData = await parseTessellationAsync(cached.tessText);
            if (generation !== this.documentOpenGeneration) {
                return true;
            }
            // Publish the model without a tessellation path (clears prior
            // state), then attach the already-parsed cached tessellation; the
            // backend never runs on this path.
            this.stateManager.setModel({ scriptPath: filePath, result: { success: true, scriptPath: filePath }, manifest: undefined });
            this.tessData = tessData;
            this.loadedTessPath = undefined;
            this.finalizeRepairPreviewProvenance();
            this.stateManager.setSolidSummaries(buildSolidSummaries(this.tessData.solids));
            this.tessLoadInFlight = false;
            this.loading = false;
            this.buildError = undefined;
            this.messageService.info(
                `CAD fast open: rendered cached tessellation (${this.tessData.solids.length} solids, zero backend spawn)`
            );
            this.update();
            return true;
        } catch (error) {
            console.warn('[CadViewport] Cached tessellation parse failed, falling back to full build:', error);
            return false;
        }
    }

    private closeConfirmedAfterPrompt = false;

    /**
     * Closing the viewport preserves the singleton document, but an unfinished
     * sketch or feature editor cannot be restored after disposal: require an
     * explicit return or discard decision first.
     */
    protected override onCloseRequest(msg: Message): void {
        if (!this.closeConfirmedAfterPrompt && this.liveModelingSessionActive()) {
            void this.confirmCloseWithLiveSession();
            return;
        }
        this.closeConfirmedAfterPrompt = false;
        this.resetSketchSavePromptState();
        super.onCloseRequest(msg);
        for (const id of ['nuke-cad-outline-panel-widget', 'nuke-cad-feature-tree-widget']) {
            this.widgetManager.getWidgets(id).forEach((w) => w.close());
        }
    }

    private async confirmCloseWithLiveSession(): Promise<void> {
        if (this.replacePrompt !== undefined) {
            return;
        }
        const proceed = await this.promptDocumentReplacement('live', 'close the CAD viewport');
        if (!proceed) {
            return;
        }
        this.closeConfirmedAfterPrompt = true;
        this.close();
    }

    protected render(): React.ReactNode {
        return (
            <CadViewportComponent
                loading={this.loading}
                loadingMessage={this.loadingMessage}
                tessData={this.tessData}
                error={this.buildError}
                failedFeatures={this.failedFeatures}
                warnings={this.buildWarnings}
                sketchSetupVisible={this.sketchSetupVisible}
                sketchEditing={this.editingSketchId !== undefined}
                sketchEntering={this.sketchEntering}
                featureCreationType={this.featureCreationType}
                featureCreationBodyId={this.featureCreationBodyId}
                editingFeatureId={this.editingFeatureId}
                facePickMode={this.facePickMode}
                dressUpPickMode={this.dressUpPickMode}
                selectedCurveId={this.documentStore.selection.selectedCurveId}
                documentStore={this.documentStore}
                getNukeAiActions={() =>
                    this.contextActions
                        .getActions('cad.viewport')
                        .filter((action) => this.commandRegistry.getCommand(action.commandId) !== undefined)
                }
                onExecuteContextAction={(commandId) => void this.commandService.executeCommand(commandId)}
                askAiActions={this.askAiActions}
                onExecuteAskAi={(action) => void this.executeAskAiAction(action)}
                templatePickerOpen={this.templatePickerOpen}
                sketchAutoDimension={this.preferences['nukeCad.sketchAutoDimension']}
                ribbonLabels={this.preferences['nukeCad.ribbonLabels']}
                ribbonPins={this.preferences['nukeCad.ribbonPins'] ?? []}
                onToggleRibbonPin={this.handleToggleRibbonPin}
                viewportBackground={this.preferences['nukeCad.viewportBackground'] as ViewportBackgroundStyle}
                navigationStyle={this.preferences['nukeCad.navigationStyle'] as NavigationStyle}
                colorByMaterial={this.preferences['nukeCad.colorByMaterial']}
                lengthDecimals={this.preferences['nukeCad.lengthDecimals']}
                angleDecimals={this.preferences['nukeCad.angleDecimals']}
                showOriginAxes={this.preferences['nukeCad.showOriginAxes']}
                showOriginX={this.preferences['nukeCad.showOriginX']}
                showOriginY={this.preferences['nukeCad.showOriginY']}
                showOriginZ={this.preferences['nukeCad.showOriginZ']}
                rebuildOnEdit={this.preferences['nukeCad.rebuildOnEdit']}
                buildStale={this.buildStale}
                aiScriptAuthoringEnabled={
                    this.preferences['nukeCad.aiAuthoringEnabled'] === true && this.preferences['nukeCad.scriptAuthoringEnabled'] === true
                }
                activeModelPath={this.stateManager.scriptPath}
                sketchSavePromptOpen={this.sketchSavePromptOpen}
                onSketchSavePromptSave={this.handleSketchSavePromptSave}
                onSketchSavePromptNotNow={this.handleSketchSavePromptNotNow}
                templates={DOCUMENT_TEMPLATES}
                componentTemplates={COMPONENT_TEMPLATES}
                samples={SAMPLE_PROJECTS}
                onDismissError={this.dismissBuildError}
                onDismissWarnings={this.dismissBuildWarnings}
                onSelect={this.handleViewportSelect}
                subscribeSelection={this.subscribeSelection}
                subscribeHiddenSolids={this.subscribeHiddenSolids}
                subscribeThemeChange={this.subscribeThemeChange}
                onOpenModel={() => this.openModelFromDialog()}
                recentModels={this.recentModelsService?.entries ?? []}
                openingRecentUri={this.stateManager.model === undefined ? this.openingRecentUri : undefined}
                recentOpenError={this.recentOpenError}
                onOpenRecentModel={(uri) => void this.handleOpenRecentModel(uri)}
                onRemoveRecentModel={this.handleRemoveRecentModel}
                onClearRecentModels={this.handleClearRecentModels}
                onImportCad={() => void this.handleImportCad()}
                onImportCadBody={() => void this.handleImportCadBody()}
                onCreateW7xGenerator={() => void this.createW7xGenerator()}
                onCreateW7xCoilStudy={() => void this.createW7xCoilStudy()}
                onCreateW7xShapeStudy={() => void this.createW7xShapeStudy()}
                onOpenFeatureTree={this.handleOpenFeatureTree}
                onOpenModelOutline={this.handleOpenModelOutline}
                importBodyDialog={this.importBodyDialog}
                importBodyBusy={this.importBodyBusy}
                onImportBodyConfirm={(choice) => void this.handleImportBodyConfirm(choice)}
                onCancelImportBody={this.handleCancelImportBody}
                festimMeshDialog={this.festimMeshDialog}
                festimMeshQualityDialog={this.festimMeshQualityDialog}
                festimMeshBusy={this.festimMeshBusy}
                onFestimMeshOptions={this.handleFestimMeshOptions}
                onCancelFestimMeshOptions={this.handleCancelFestimMeshOptions}
                onFestimMeshHandoff={() => void this.handleFestimMeshHandoff()}
                onFestimMeshQualityBack={this.handleFestimMeshQualityBack}
                onCancelFestimMeshQuality={this.handleCancelFestimMeshQuality}
                w7xStudyDialog={this.w7xStudyDialog}
                w7xStudyBusy={this.w7xStudyBusy}
                onW7xStudyConfirm={(moduleCount) => void this.handleW7xStudyConfirm(moduleCount)}
                onCancelW7xStudy={this.handleCancelW7xStudy}
                w7xShapeStudyDialog={this.w7xShapeStudyDialog}
                w7xShapeStudyBusy={this.w7xShapeStudyBusy}
                onW7xShapeStudyConfirm={(config) => void this.handleW7xShapeStudyConfirm(config)}
                onCancelW7xShapeStudy={this.handleCancelW7xShapeStudy}
                onNewDocument={this.handleNewDocument}
                onCreateDocument={this.handleCreateDocument}
                onCreateComponentTemplate={(id) => void this.handleCreateComponentTemplate(id)}
                onSelectSample={(id) => void this.handleCreateSample(id)}
                onDownloadSample={(id) => void this.handleDownloadSample(id)}
                onCancelTemplatePicker={this.handleCancelTemplatePicker}
                onSaveDocument={this.handleSaveDocument}
                onRebuildDocument={this.handleRebuildDocument}
                repeatTarget={this.repeatTargetState.target}
                onClearCommandHistory={() => {
                    this.repeatTargetState.clear();
                    this.update();
                }}
                onControllerReady={this.handleControllerReady}
                onCameraApiReady={this.handleCameraApiReady}
                onStartSketchSetup={this.startSketchSetup}
                onEnterSketch={this.handleEnterSketch}
                onEnterSketchDraft={this.handleEnterSketchDraft}
                onExitSketch={this.handleExitSketch}
                onToggleSketchMode={this.handleToggleSketchMode}
                onStartFeatureCreation={(type) => this.startFeatureCreation(type)}
                onAddFeature={this.handleAddFeature}
                onEditFeature={this.handleEditFeature}
                onEditSketch={this.handleEditSketch}
                onExportPython={() => void this.exportPython()}
                onCancelFeatureCreation={this.handleCancelFeatureCreation}
                onStartFacePick={this.handleStartFacePick}
                onStartExternalGeometryPick={this.handleStartExternalGeometryPick}
                onFacePick={this.handleFacePick}
                onFacePickCancel={this.handleFacePickCancel}
                onStartDressUpPick={this.handleStartDressUpPick}
                onDressUpPickCancel={this.handleDressUpPickCancel}
                onEdgePick={this.handleEdgePick}
                onFacePickDressUp={this.handleFacePickDressUp}
                onStartHolePick={this.handleStartHolePick}
                onHolePick={this.handleHolePick}
                onHolePickCancel={this.handleHolePickCancel}
                holePickMode={this.holePickMode !== undefined}
                onStartCurvePick={this.handleStartCurvePick}
                onCurvePick={this.handleCurvePick}
                onCurvePickCancel={this.handleCurvePickCancel}
                curvePickMode={this.curvePickMode !== undefined}
                onStartBooleanToolPick={this.handleStartBooleanToolPick}
                onBooleanToolPick={this.handleBooleanToolPick}
                onBooleanToolPickCancel={this.handleBooleanToolPickCancel}
                booleanToolPickMode={this.booleanToolPickMode !== undefined}
                onDrawingDimensionEdgePick={this.handleDrawingDimensionEdgePick}
                onDrawingDimensionEdgePickCancel={this.handleDrawingDimensionEdgePickCancel}
                drawingDimensionPickMode={this.drawingDimensionPickMode}
                connectorPickMode={this.connectorPickMode?.side}
                onStartConnectorPick={this.handleStartConnectorPick}
                onConnectorPickCancel={this.handleConnectorPickCancel}
                onConnectorPick={this.handleConnectorPick}
                mateDialogOpen={this.mateDialogOpen}
                mateConnectorA={this.mateConnectorA}
                mateConnectorB={this.mateConnectorB}
                matePreviewEnabled={this.matePreviewEnabled}
                onOpenMateDialog={this.handleOpenMateDialog}
                onCloseMateDialog={this.handleCloseMateDialog}
                onMateSubmit={this.handleMateSubmit}
                onMatePreviewChange={this.handleMatePreviewChange}
                onAddInstance={this.handleAddInstance}
                onGroundInstance={this.handleGroundInstance}
                onDeleteInstance={this.handleDeleteInstance}
                onRenameInstance={this.handleRenameInstance}
                onSelectInstance={this.handleSelectInstance}
                previewTessData={this.previewTessData}
                meshGeneration={this.repairPreviewMeshCounter}
                ghostPreview={this.ghostPreview}
                onPreviewChange={this.handleFeaturePreviewChange}
                sectionActive={this.sectionActive}
                onSetSectionActive={this.handleSetSectionActive}
                onExitSection={this.handleExitSection}
                onEditFeatureRequest={this.handleEditFeatureRequest}
                onHideSolid={this.handleHideSolid}
                onIsolateSolid={this.handleIsolateSolid}
                onHideSolids={this.handleHideSolids}
                onIsolateSolids={this.handleIsolateSolids}
                onShowAllSolids={this.handleShowAllSolids}
                onExitIsolation={this.handleExitIsolation}
                getIsolationActive={this.getIsolationActive}
                isolationStatus={this.stateManager.isolationStatus}
                hiddenSolidIds={this.stateManager.hiddenSolidIds}
                featureEditorPrefill={this.featureEditorPrefill}
                onApplyFeaturePrefill={this.handleApplyFeaturePrefill}
                onApplySketchPrefill={this.handleApplySketchPrefill}
                recoveryDrafts={this.recoveryDrafts}
                recoveryInvalidCount={this.recoveryInvalidCount}
                recoveryStatus={this.recoveryStatus}
                recoveryDialogOpen={this.recoveryDialogOpen}
                recoveryBusy={this.recoveryBusy}
                recoveryPurgePrompt={this.recoveryPurgePrompt}
                recoveryPurgeBusy={this.recoveryPurgeBusy}
                recoveryConfirmDiscard={this.recoveryConfirmDiscard}
                recoveryConfirmClear={this.recoveryConfirmClear}
                recoveryWelcomeHidden={this.recoveryWelcomeHidden}
                onLaterRecoveryDraft={this.handleLaterRecoveryDraft}
                onOpenRecoveryDraft={(draft) => void this.handleOpenRecoveryDraft(draft)}
                onDiscardRecoveryDraft={this.handleDiscardRecoveryDraft}
                onConfirmDiscardRecoveryDraft={() => void this.handleConfirmDiscardRecoveryDraft()}
                onRequestClearRecoveryDrafts={this.handleRequestClearRecoveryDrafts}
                onConfirmClearRecoveryDrafts={() => void this.handleConfirmClearRecoveryDrafts()}
                onCancelRecoveryConfirmation={this.handleCancelRecoveryConfirmation}
                onCloseRecoveryDrafts={this.handleCloseRecoveryDrafts}
                onRecoveryPurgeDelete={() => void this.handleRecoveryPurgeDelete()}
                onRecoveryPurgeKeep={() => void this.handleRecoveryPurgeKeep()}
                repairPreviewRequest={this.repairPreviewRequest}
                onSectionStateChange={this.handleSectionStateChange}
                onClearSelection={this.handleClearSelection}
                onRevealFeature={this.handleRevealFeature}
                appearanceTarget={this.appearanceTarget}
                appearanceThemeColor={this.appearanceThemeColor}
                appearancePresets={this.appearancePresets()}
                appearanceSelectionBodyIds={this.appearanceSelectionBodyIds}
                onOpenAppearance={this.handleOpenAppearance}
                onCloseAppearance={this.handleCloseAppearance}
                onApplyAppearance={this.handleApplyAppearance}
                onApplyAppearanceToBodies={this.handleApplyAppearanceToBodies}
                onRemoveAppearance={this.handleRemoveAppearance}
                onRemoveAppearanceFromBodies={this.handleRemoveAppearanceFromBodies}
                onSaveAppearancePreset={this.handleSaveAppearancePreset}
                onDeleteAppearancePreset={this.handleDeleteAppearancePreset}
                replacePrompt={this.replacePrompt}
                onReplacePromptCancel={this.handleReplacePromptCancel}
                onReplacePromptDiscard={this.handleReplacePromptDiscard}
                onReplacePromptSave={() => void this.handleReplacePromptSave()}
                messageService={this.messageService}
            />
        );
    }

    /** Context-menu Edit Feature: reopen the dialog for the attributed feature. */
    protected readonly handleEditFeatureRequest = (featureId: string): void => {
        this.startFeatureEdit(featureId);
    };
}

interface FailedFeatures {
    readonly revision: number;
    readonly rows: readonly BuildFailure[];
}

interface SelectionActionCapture {
    readonly trigger: 'viewport-pick' | 'box-selection';
    readonly detail?: SelectionDetail;
    readonly anchor?: SelectionActionAnchor;
    readonly target?: SelectionActionGeometryTarget;
}

interface CadViewportComponentProps {
    readonly loading: boolean;
    readonly loadingMessage: string;
    readonly tessData?: TessData;
    /** Accepted viewport tessellation generation for descriptor provenance. */
    readonly meshGeneration?: number;
    readonly error?: string;
    readonly failedFeatures?: FailedFeatures;
    readonly warnings: readonly string[];
    readonly sketchSetupVisible: boolean;
    readonly sketchEditing: boolean;
    readonly sketchEntering: boolean;
    readonly featureCreationType?: FeatureType;
    readonly featureCreationBodyId?: string;
    readonly editingFeatureId?: string;
    readonly facePickMode?: 'sketchDatum' | 'externalGeometry';
    readonly dressUpPickMode?: DressUpPickMode;
    readonly holePickMode?: boolean;
    readonly selectedCurveId?: string;
    readonly sectionActive: boolean;
    readonly documentStore: CadDocumentStore;
    /** Enabled `cad.viewport` context actions from the neutral nuke-core registry, read at menu time. */
    readonly getNukeAiActions: () => readonly NukeContextAction[];
    /** Execute one context action's Theia command. */
    readonly onExecuteContextAction: (commandId: string) => void;
    /** Neutral CAD prompt actions resolved for the document toolbar. */
    readonly askAiActions: readonly NukeAskAiActionLike[];
    /** Open one prompt action through the neutral NukeAI command. */
    readonly onExecuteAskAi: (action: NukeAskAiActionLike) => void;
    readonly messageService: MessageService;
    /** Active confirmation before replacing the current model, if any. */
    readonly replacePrompt?: DocumentReplacePromptState;
    readonly onReplacePromptCancel: () => void;
    readonly onReplacePromptDiscard: () => void;
    readonly onReplacePromptSave: () => void;
    readonly templatePickerOpen: boolean;
    readonly sketchAutoDimension: boolean;
    /** Show text under ribbon action icons; false renders compact icon buttons. */
    readonly ribbonLabels: boolean;
    /** Command ids pinned inline in their ribbon section. */
    readonly ribbonPins: readonly string[];
    /** Toggle a command's inline pin state. */
    readonly onToggleRibbonPin: (commandId: string) => void;
    readonly viewportBackground: ViewportBackgroundStyle;
    readonly navigationStyle: NavigationStyle;
    /** Color bodies from their material tags (explicit appearance colors still win). */
    readonly colorByMaterial: boolean;
    /** Maximum decimal places for length readouts (measure labels + popover rows). */
    readonly lengthDecimals: number;
    /** Maximum decimal places for angle readouts (measure labels + popover rows). */
    readonly angleDecimals: number;
    /** World-origin triad and per-axis visibility preferences (display-only). */
    readonly showOriginAxes: boolean;
    readonly showOriginX: boolean;
    readonly showOriginY: boolean;
    readonly showOriginZ: boolean;
    readonly rebuildOnEdit: 'auto' | 'manual';
    readonly buildStale: boolean;
    /** Both AI authoring switches are on; shows the persistent script-authoring boundary banner. */
    readonly aiScriptAuthoringEnabled: boolean;
    /** Active model path; the script banner only applies to `.py` models. */
    readonly activeModelPath?: string;
    /** True while the unsaved-document “sketch saved in memory” prompt is open. */
    readonly sketchSavePromptOpen: boolean;
    readonly onSketchSavePromptSave: () => void;
    readonly onSketchSavePromptNotNow: () => void;
    readonly templates: ReadonlyArray<import('../../../common/document-templates').DocumentTemplate>;
    /** Complete parametric component bodies offered under the blank presets. */
    readonly componentTemplates: ReadonlyArray<ComponentTemplate>;
    /** Complete example-project documents offered under the blank presets. */
    readonly samples: ReadonlyArray<SampleProject>;
    readonly onDismissError: () => void;
    readonly onDismissWarnings: () => void;
    readonly onSelect: (selection: CadSelection) => void;
    readonly subscribeSelection: (listener: (selection: CadSelection) => void) => Disposable;
    readonly subscribeHiddenSolids: (listener: (ids: readonly number[]) => void) => Disposable;
    readonly subscribeThemeChange: (listener: () => void) => Disposable;
    readonly onOpenModel: () => void;
    /** Workspace-scoped recent models (newest first) for the no-document welcome card. */
    readonly repeatTarget?: RepeatTarget;
    readonly onClearCommandHistory: () => void;
    readonly recentModels: readonly RecentModelEntry[];
    readonly openingRecentUri?: string;
    readonly recentOpenError?: { readonly uri: string; readonly message: string };
    readonly onOpenRecentModel: (uri: string) => void;
    readonly onRemoveRecentModel: (uri: string) => void;
    readonly onClearRecentModels: () => void;
    /** Import a STEP/STP/IGES/IGS/BREP file as an assembly instance in a saved document. */
    readonly onImportCad: () => void;
    /** Import a STEP/STP/IGES/IGS/BREP file as editable body feature(s). */
    readonly onImportCadBody: () => void;
    /** Create the valid-only, five-module W7-X generator project. */
    readonly onCreateW7xGenerator: () => void;
    /** Create the experimental W7-X coil-count study project. */
    readonly onCreateW7xCoilStudy: () => void;
    /** Create the self-contained W7-X native coil shape study. */
    readonly onCreateW7xShapeStudy: () => void;
    /** Reveal the Feature Tree panel. */
    readonly onOpenFeatureTree: () => void;
    /** Reveal the Model Outline panel. */
    readonly onOpenModelOutline: () => void;
    /** Pending import-body dialog state, or undefined when closed. */
    readonly importBodyDialog?: ImportBodyDialogState;
    /** True while the import-body confirmation is busy. */
    readonly importBodyBusy: boolean;
    readonly onImportBodyConfirm: (choice: ImportBodyChoice) => void;
    readonly onCancelImportBody: () => void;
    /** Pending “Mesh for FESTIM” options dialog, or undefined when closed. */
    readonly festimMeshDialog?: FestimMeshOptionsDialogState;
    /** Pending FESTIM mesh-quality review, or undefined when closed. */
    readonly festimMeshQualityDialog?: FestimMeshQualityDialogState;
    /** True while the FESTIM mesh build or handoff runs. */
    readonly festimMeshBusy: boolean;
    readonly onFestimMeshOptions: (options: FestimMeshOptions) => void;
    readonly onCancelFestimMeshOptions: () => void;
    readonly onFestimMeshHandoff: () => void;
    readonly onFestimMeshQualityBack: () => void;
    readonly onCancelFestimMeshQuality: () => void;
    /** Pending W7-X coil-study report dialog, or undefined when closed. */
    readonly w7xStudyDialog?: W7xStudyDialogState;
    /** True while the study confirmation creates/saves the document. */
    readonly w7xStudyBusy: boolean;
    readonly onW7xStudyConfirm: (moduleCount: W7xStudyModuleCount) => void;
    readonly onCancelW7xStudy: () => void;
    /** Pending W7-X native coil shape-study configuration dialog, or undefined when closed. */
    readonly w7xShapeStudyDialog?: W7xShapeStudyDialogState;
    /** True while the shape-study confirmation installs/saves the document. */
    readonly w7xShapeStudyBusy: boolean;
    readonly onW7xShapeStudyConfirm: (config: W7xShapeStudyConfig) => void;
    readonly onCancelW7xShapeStudy: () => void;
    readonly onNewDocument: () => void;
    readonly onCreateDocument: (templateId: string) => void;
    /** Create and save a document from a parametric component template. */
    readonly onCreateComponentTemplate: (templateId: string) => void;
    /** Create and save an editable copy of a built-in example project. */
    readonly onSelectSample: (sampleId: string) => void;
    /** Download an external example source into the project folder. */
    readonly onDownloadSample: (sampleId: string) => void;
    readonly onCancelTemplatePicker: () => void;
    readonly onSaveDocument: () => void;
    readonly onRebuildDocument: () => void;
    readonly onControllerReady: (controller: SketchModeController, camera: THREE.PerspectiveCamera) => void;
    /** Publish/clear camera access for named-view capture and restore. */
    readonly onCameraApiReady: (api: CadCameraApi | undefined) => void;
    readonly onStartSketchSetup: () => void;
    readonly onEnterSketch: (kind: DatumKind, offset: number) => void;
    readonly onEnterSketchDraft: (draft: DatumDraft, offset: number) => void;
    readonly onExitSketch: () => Promise<void>;
    readonly onToggleSketchMode: () => void;
    readonly onStartFeatureCreation: (type: FeatureType) => void;
    readonly onAddFeature: (type: FeatureType, params: FeatureParams) => void;
    readonly onEditFeature: (id: string, params: FeatureParams) => void;
    readonly onEditSketch: (sketchId: string) => void;
    readonly onExportPython: () => void;
    readonly onCancelFeatureCreation: () => void;
    readonly onStartFacePick: (offset: number) => void;
    readonly onStartExternalGeometryPick: (featureId: string) => void;
    readonly onFacePick: (hit: FacePickHit) => void;
    readonly onFacePickCancel: () => void;
    readonly onStartDressUpPick: (
        type: FeatureType,
        selecting: 'edge' | 'face',
        callback: (ref: TopologyRef) => void,
        tangentChain?: boolean
    ) => void;
    readonly onDressUpPickCancel: () => void;
    readonly onEdgePick: (hit: EdgePickHit, edgeLines?: readonly THREE.Line[]) => void;
    readonly onFacePickDressUp: (hit: FacePickHit) => void;
    readonly onStartHolePick: (callback: (ref: TopologyRef, uv: [number, number]) => void) => void;
    readonly onHolePick: (hit: FacePickHit) => void;
    readonly onHolePickCancel: () => void;
    readonly onStartCurvePick: (callback: (curveId: string) => void) => void;
    readonly onCurvePick: (curveId: string) => void;
    readonly onCurvePickCancel: () => void;
    readonly curvePickMode?: boolean;
    /** Boolean tool-body pick: viewport face clicks toggle bodies in the dialog list. */
    readonly onStartBooleanToolPick: (type: FeatureType, callback: (bodyId: string) => void) => void;
    readonly onBooleanToolPick: (hit: FacePickHit) => void;
    readonly onBooleanToolPickCancel: () => void;
    readonly booleanToolPickMode?: boolean;
    /** Drawing-dimension edge pick: viewport clicks feed the Drawing Sheet dimension tool. */
    readonly onDrawingDimensionEdgePick: (hit: EdgePickHit) => void;
    readonly onDrawingDimensionEdgePickCancel: () => void;
    readonly drawingDimensionPickMode?: { readonly kind: DrawingDimensionPickRequest['kind']; readonly picked: number };
    /** Mate-dialog connector pick: which side the next viewport click feeds. */
    readonly connectorPickMode?: 'A' | 'B';
    readonly onStartConnectorPick: (side: 'A' | 'B') => void;
    readonly onConnectorPickCancel: () => void;
    readonly onConnectorPick: (connectorId: string) => void;
    readonly mateDialogOpen: boolean;
    readonly mateConnectorA?: string;
    readonly mateConnectorB?: string;
    readonly matePreviewEnabled: boolean;
    readonly onOpenMateDialog: () => void;
    readonly onCloseMateDialog: () => void;
    readonly onMateSubmit: (draft: MateDraft) => void;
    readonly onMatePreviewChange: (enabled: boolean) => void;
    readonly onAddInstance: (part: string) => void;
    readonly onGroundInstance: (instanceId: string) => void;
    readonly onDeleteInstance: (instanceId: string) => void;
    readonly onRenameInstance: (instanceId: string, newId: string) => void;
    readonly onSelectInstance: (instanceId: string) => void;
    readonly previewTessData?: TessData;
    readonly ghostPreview?: NukeCadGhostPreviewState;
    readonly onPreviewChange: (request: FeaturePreviewRequest | undefined) => void;
    readonly onSetSectionActive: (active: boolean) => void;
    readonly onExitSection: () => void;
    /** Viewport context menu: open the feature dialog for an attributed feature. */
    readonly onEditFeatureRequest: (featureId: string) => void;
    /** Viewport context menu: hide/isolate/reveal solids via the state manager. */
    readonly onHideSolid: (solidId: number) => void;
    readonly onIsolateSolid: (solidId: number) => void;
    readonly onHideSolids: (solidIds: readonly number[]) => void;
    readonly onIsolateSolids: (solidIds: readonly number[]) => void;
    readonly onShowAllSolids: () => void;
    readonly onExitIsolation: () => void;
    readonly getIsolationActive: () => boolean;
    readonly isolationStatus: IsolationStatusDescriptor;
    readonly repairPreviewRequest?: RepairPreviewRequest;
    readonly onSectionStateChange?: (section: SectionState | undefined) => void;
    readonly hiddenSolidIds: readonly number[];
    readonly featureEditorPrefill?: FeatureEditorPrefill;
    readonly onApplyFeaturePrefill: (prefill: FeatureEditorPrefill) => void;
    readonly onApplySketchPrefill: (prefill: SketchOnFacePrefill) => void;
    readonly recoveryDrafts: readonly RecoveryDraftDescriptor[];
    readonly recoveryInvalidCount: number;
    readonly recoveryStatus?: RecoveryServiceStatus;
    readonly recoveryDialogOpen: boolean;
    readonly recoveryBusy: boolean;
    readonly recoveryPurgePrompt?: { readonly storedDraftCount: number };
    readonly recoveryPurgeBusy: boolean;
    readonly recoveryConfirmDiscard?: RecoveryDraftDescriptor;
    readonly recoveryConfirmClear: boolean;
    readonly recoveryWelcomeHidden: boolean;
    readonly onLaterRecoveryDraft: () => void;
    readonly onOpenRecoveryDraft: (draft: RecoveryDraftDescriptor) => void;
    readonly onDiscardRecoveryDraft: (draft: RecoveryDraftDescriptor) => void;
    readonly onConfirmDiscardRecoveryDraft: () => void;
    readonly onRequestClearRecoveryDrafts: () => void;
    readonly onConfirmClearRecoveryDrafts: () => void;
    readonly onCancelRecoveryConfirmation: () => void;
    readonly onCloseRecoveryDrafts: () => void;
    readonly onRecoveryPurgeDelete: () => void;
    readonly onRecoveryPurgeKeep: () => void;
    /** Viewport context menu/Escape: clear the document and viewport selection. */
    readonly onClearSelection: () => void;
    /** Viewport context menu: select a feature and reveal the Feature Tree. */
    readonly onRevealFeature: (featureId: string) => void;
    /** Per-body Appearance dialog target; undefined when the dialog is closed. */
    readonly appearanceTarget?: BodyAppearanceTarget;
    /** Theme-adaptive body color shown when a body has no color override. */
    readonly appearanceThemeColor: string;
    /** Normalized user appearance presets (preference-scoped). */
    readonly appearancePresets: readonly AppearancePreset[];
    /** Distinct body ids owning the viewport selection when the dialog opened. */
    readonly appearanceSelectionBodyIds: readonly string[];
    /** Viewport context menu Appearance…: open the dialog for a body. */
    readonly onOpenAppearance: (bodyId: string) => void;
    readonly onCloseAppearance: () => void;
    readonly onApplyAppearance: (bodyId: string, appearance: BodyAppearance) => void;
    readonly onApplyAppearanceToBodies: (bodyIds: readonly string[], appearance: BodyAppearance) => void;
    readonly onRemoveAppearance: (bodyId: string) => void;
    readonly onRemoveAppearanceFromBodies: (bodyIds: readonly string[]) => void;
    readonly onSaveAppearancePreset: (appearance: BodyAppearance) => Promise<string | undefined>;
    readonly onDeleteAppearancePreset: (name: string) => Promise<void>;
}

interface StartModelLauncherProps {
    /** Extra root class for the welcome/document flavor. */
    readonly variant: string;
    readonly eyebrow: string;
    readonly message: string;
    readonly hint: string;
    readonly primaryLabel: string;
    readonly primaryDescription: string;
    readonly primaryIcon: string;
    readonly onPrimary: () => void;
    readonly onOpenModel: () => void;
    readonly onImportCad: () => void;
    readonly onImportCadBody: () => void;
    /** Recent models (no-document welcome only; newest first). */
    readonly recentModels?: readonly RecentModelEntry[];
    readonly openingRecentUri?: string;
    readonly recentOpenError?: { readonly uri: string; readonly message: string };
    readonly onOpenRecentModel?: (uri: string) => void;
    readonly onRemoveRecentModel?: (uri: string) => void;
    readonly onClearRecentModels?: () => void;
    readonly recoveryDrafts?: readonly RecoveryDraftDescriptor[];
    readonly recoveryInvalidCount?: number;
    readonly recoveryStatus?: RecoveryServiceStatus;
    readonly recoveryBusy?: boolean;
    readonly recoveryHidden?: boolean;
    readonly onLaterRecoveryDraft?: () => void;
    readonly onOpenRecoveryDraft?: (draft: RecoveryDraftDescriptor) => void;
    readonly onDiscardRecoveryDraft?: (draft: RecoveryDraftDescriptor) => void;
    readonly onClearRecoveryDrafts?: () => void;
}

interface SketchSavePromptProps {
    readonly guided: boolean;
    readonly onSave: () => void;
    readonly onNotNow: () => void;
}

/**
 * Explicit save-to-build prompt shown after finishing a sketch on an unsaved
 * document. The sketch is already committed to the in-memory document; saving
 * only supplies the path the backend needs to build it.
 */
function SketchSavePrompt(props: SketchSavePromptProps): React.ReactElement {
    return (
        <NukeDialog
            title="Sketch saved in memory"
            onClose={props.onNotNow}
            className="cad-sketch-save-prompt"
            footer={
                <>
                    <button className="theia-button secondary" onClick={props.onNotNow}>
                        Not now
                    </button>
                    <button className="theia-button" onClick={props.onSave}>
                        Save…
                    </button>
                </>
            }
        >
            {props.guided ? (
                <div>First solid · 3 of 4. Choose Save… to name your document. Next, use Pad to give the sketch depth.</div>
            ) : (
                <div>Save the document to build the model. The sketch is already in the document.</div>
            )}
        </NukeDialog>
    );
}

/** Shared launcher for the no-document welcome and the empty-document state. */
function StartModelLauncher(props: StartModelLauncherProps): React.ReactElement {
    const recents = props.recentModels ?? [];
    const [confirmScriptUri, setConfirmScriptUri] = React.useState<string | undefined>(undefined);
    const openRecent = (uri: string): void => {
        if (recentModelFormat(uri) === 'script') {
            setConfirmScriptUri(uri);
        } else {
            setConfirmScriptUri(undefined);
            props.onOpenRecentModel?.(uri);
        }
    };
    React.useEffect(() => {
        if (confirmScriptUri && !recents.some((entry) => entry.uri === confirmScriptUri)) {
            setConfirmScriptUri(undefined);
        }
    }, [recents, confirmScriptUri]);
    const listRef = React.useRef<HTMLDivElement>(null);
    const openButtonRef = React.useRef<HTMLButtonElement>(null);
    const pendingFocusIndexRef = React.useRef<number | undefined>(undefined);

    React.useEffect(() => {
        if (pendingFocusIndexRef.current === undefined) {
            return;
        }
        const index = pendingFocusIndexRef.current;
        pendingFocusIndexRef.current = undefined;
        const rows = listRef.current?.querySelectorAll<HTMLButtonElement>('.cad-viewport-recent-open');
        if (rows !== undefined && rows.length > 0) {
            rows[Math.min(index, rows.length - 1)].focus();
        } else {
            openButtonRef.current?.focus();
        }
    }, [recents.length]);

    const decodedPath = (uri: string): string => {
        const parent = recentModelParentPath(uri);
        const file = recentModelFileName(uri);
        return parent.length > 0 ? `${parent}/${file}` : file;
    };

    return (
        <div className={`cad-viewport-start-model ${props.variant}`}>
            <div className="cad-viewport-document-empty-header">
                <span className="cad-viewport-document-empty-icon-tile" aria-hidden="true">
                    <span className="codicon codicon-nuke-cad-cube cad-viewport-document-empty-icon" />
                </span>
                <div className="cad-viewport-document-empty-heading">
                    <div className="cad-viewport-document-empty-eyebrow">{props.eyebrow}</div>
                    <div className="cad-viewport-document-empty-title">Start a model</div>
                    <div className="cad-viewport-document-empty-message">{props.message}</div>
                </div>
            </div>
            <div className="cad-viewport-document-empty-actions">
                <button className="cad-viewport-document-empty-primary" disabled={!!props.openingRecentUri} onClick={props.onPrimary}>
                    <span className="cad-viewport-document-empty-primary-icon" aria-hidden="true">
                        <span className={`codicon codicon-${props.primaryIcon}`} />
                    </span>
                    <span className="cad-viewport-document-empty-action-copy">
                        <span className="cad-viewport-document-empty-action-label">{props.primaryLabel}</span>
                        <span className="cad-viewport-document-empty-action-desc">{props.primaryDescription}</span>
                    </span>
                    <span className="codicon codicon-chevron-right cad-viewport-document-empty-chevron" aria-hidden="true" />
                </button>
                <div className="cad-viewport-document-empty-secondary">
                    <button
                        ref={openButtonRef}
                        className="cad-viewport-document-empty-action open-cad-model-button"
                        onClick={props.onOpenModel}
                    >
                        <span className="codicon codicon-folder-opened cad-viewport-document-empty-action-icon" aria-hidden="true" />
                        <span className="cad-viewport-document-empty-action-copy">
                            <span className="cad-viewport-document-empty-action-label">Open CAD Model…</span>
                            <span className="cad-viewport-document-empty-action-desc">.nuke-cad, .py, .step, .brep</span>
                        </span>
                    </button>
                    <button
                        className="cad-viewport-document-empty-action import-cad-assembly-button"
                        disabled={!!props.openingRecentUri}
                        onClick={props.onImportCad}
                    >
                        <span className="codicon codicon-cloud-upload cad-viewport-document-empty-action-icon" aria-hidden="true" />
                        <span className="cad-viewport-document-empty-action-copy">
                            <span className="cad-viewport-document-empty-action-label">Import CAD…</span>
                            <span className="cad-viewport-document-empty-action-desc">Place a STEP/IGES/BREP as an assembly</span>
                        </span>
                    </button>
                    <button
                        className="cad-viewport-document-empty-action import-cad-body-button"
                        disabled={!!props.openingRecentUri}
                        onClick={props.onImportCadBody}
                    >
                        <span className="codicon codicon-file-symlink-file cad-viewport-document-empty-action-icon" aria-hidden="true" />
                        <span className="cad-viewport-document-empty-action-copy">
                            <span className="cad-viewport-document-empty-action-label">Import CAD as Body…</span>
                            <span className="cad-viewport-document-empty-action-desc">Edit imported solids as bodies</span>
                        </span>
                    </button>
                </div>
            </div>
            {props.recoveryHidden !== true &&
                ((props.recoveryDrafts?.length ?? 0) > 0 ||
                    (props.recoveryInvalidCount ?? 0) > 0 ||
                    props.recoveryStatus?.storage.available === false) && (
                    <RecoveryDraftList
                        drafts={props.recoveryDrafts ?? []}
                        invalidCount={props.recoveryInvalidCount ?? 0}
                        status={props.recoveryStatus}
                        compact
                        busy={props.recoveryBusy === true}
                        onOpen={(draft) => props.onOpenRecoveryDraft?.(draft)}
                        onDiscard={(draft) => props.onDiscardRecoveryDraft?.(draft)}
                        onLater={() => props.onLaterRecoveryDraft?.()}
                        onClear={() => props.onClearRecoveryDrafts?.()}
                    />
                )}
            {recents.length > 0 && (
                <div className="cad-viewport-recent-models" role="region" aria-label="Recent models">
                    <div className="cad-viewport-recent-header">
                        <span className="cad-viewport-recent-title">Recent models</span>
                        <button
                            type="button"
                            className="theia-button secondary cad-viewport-recent-clear"
                            onClick={() => props.onClearRecentModels?.()}
                        >
                            Clear recent models
                        </button>
                    </div>
                    <div className="cad-viewport-recent-list" ref={listRef}>
                        {recents.map((entry, index) => {
                            const fileName = recentModelFileName(entry.uri);
                            const parent = recentModelParentPath(entry.uri);
                            const formatLabel = recentModelFormatLabel(entry.uri) ?? 'Model';
                            const fullPath = decodedPath(entry.uri);
                            const opening = entry.uri === props.openingRecentUri;
                            return (
                                <div key={entry.uri} className="cad-viewport-recent-row">
                                    <Tooltip content={fullPath} stretch>
                                        <button
                                            type="button"
                                            className="cad-viewport-recent-open"
                                            aria-label={`Open ${fileName} — ${fullPath} (${formatLabel})`}
                                            disabled={opening}
                                            onClick={() => openRecent(entry.uri)}
                                        >
                                            <span className="cad-viewport-recent-name">{fileName}</span>
                                            <span className="cad-viewport-recent-parent">{parent}</span>
                                            <span className="cad-viewport-recent-format">
                                                {opening ? <span role="status">Opening…</span> : formatLabel}
                                            </span>
                                        </button>
                                    </Tooltip>
                                    <Tooltip content="Remove from recent" position="left">
                                        <button
                                            type="button"
                                            className="theia-button secondary cad-viewport-recent-remove"
                                            aria-label={`Remove ${fileName} from recent`}
                                            onClick={() => {
                                                pendingFocusIndexRef.current = index;
                                                props.onRemoveRecentModel?.(entry.uri);
                                            }}
                                        >
                                            <span className="codicon codicon-close" />
                                        </button>
                                    </Tooltip>
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}
            {confirmScriptUri !== undefined && recents.some((entry) => entry.uri === confirmScriptUri) && (
                <div className="cad-viewport-recent-confirm" role="alertdialog" aria-label="Open Python CAD model">
                    <span>Opening {decodedPath(confirmScriptUri)} runs its Python script. Only continue if you trust this file.</span>
                    <div className="cad-viewport-recent-confirm-actions">
                        <button type="button" className="theia-button secondary" onClick={() => setConfirmScriptUri(undefined)}>
                            Cancel
                        </button>
                        <button
                            type="button"
                            className="theia-button"
                            onClick={() => {
                                const uri = confirmScriptUri;
                                setConfirmScriptUri(undefined);
                                props.onOpenRecentModel?.(uri);
                            }}
                        >
                            Open and Run Script
                        </button>
                    </div>
                </div>
            )}
            {props.recentOpenError !== undefined && !confirmScriptUri && (
                <div className="cad-viewport-recent-error" role="alert">
                    <span className="cad-viewport-recent-error-text">
                        {recentModelFileName(props.recentOpenError.uri)}: {props.recentOpenError.message}
                    </span>
                    <div className="cad-viewport-recent-error-actions">
                        <button
                            type="button"
                            className="theia-button secondary"
                            onClick={() => props.recentOpenError && openRecent(props.recentOpenError.uri)}
                        >
                            Retry
                        </button>
                        <button
                            type="button"
                            className="theia-button secondary"
                            onClick={() => props.onRemoveRecentModel?.(props.recentOpenError?.uri ?? '')}
                        >
                            Remove from recent
                        </button>
                    </div>
                </div>
            )}
            <div className="cad-viewport-document-empty-hint">
                <span className="codicon codicon-info" aria-hidden="true" />
                <span>{props.hint}</span>
            </div>
        </div>
    );
}

function CadViewportComponent(props: CadViewportComponentProps): React.ReactElement {
    const containerRef = React.useRef<HTMLDivElement>(null);
    const [controller, setController] = React.useState<SketchModeController | undefined>();
    const [shadingMode, setShadingMode] = React.useState<ShadingMode>('shaded');
    const [ghostOpacity, setGhostOpacity] = React.useState(DEFAULT_GHOST_OPACITY);
    /** Single bottom-bar popover: the shading, section, explode and select cards share one anchor slot. */
    const [openPopover, setOpenPopover] = React.useState<'shading' | 'section' | 'select' | 'explode' | undefined>(undefined);
    const [sectionAxis, setSectionAxis] = React.useState<SectionAxis>('z');
    const [sectionFlip, setSectionFlip] = React.useState(false);
    const [sectionFraction, setSectionFraction] = React.useState(DEFAULT_SECTION_FRACTION);
    const [warningsOpen, setWarningsOpen] = React.useState(false);
    const warningStripRef = React.useRef<HTMLDivElement>(null);
    const [measureActive, setMeasureActive] = React.useState(false);
    const [measureTool, setMeasureTool] = React.useState<MeasureToolMode>('distance');
    const [measurements, setMeasurements] = React.useState<Measurement[]>([]);
    const [measurePending, setMeasurePending] = React.useState<MeasurePoint3D | undefined>();
    const [measureVertex, setMeasureVertex] = React.useState<MeasurePoint3D | undefined>();
    const [measureListOpen, setMeasureListOpen] = React.useState(false);
    const [explodeFactor, setExplodeFactor] = React.useState(0);
    const [explodeDirection, setExplodeDirection] = React.useState<ExplodeDirection>();
    const explodeDirectionRef = React.useRef<ExplodeDirection>(undefined);
    explodeDirectionRef.current = explodeDirection;
    /** Viewport-only capture factors (measurement id → explode factor at capture); never serialized. */
    const [measureCaptures, setMeasureCaptures] = React.useState<ExplodeCaptureFactors>(() => new Map());
    const measureCapturesRef = React.useRef<ExplodeCaptureFactors>(measureCaptures);
    measureCapturesRef.current = measureCaptures;
    const explodeFactorRef = React.useRef(0);
    explodeFactorRef.current = explodeFactor;
    /** One-shot notice after an explode change cleared pending picks. */
    const [measureViewNotice, setMeasureViewNotice] = React.useState<string | undefined>(undefined);
    /** Ordinary-selection filter: model-local view state, never persisted to the document. */
    const [selectionFilter, setSelectionFilter] = React.useState<SelectionFilterMode>('auto');
    const selectionFilterRef = React.useRef<SelectionFilterMode>('auto');
    selectionFilterRef.current = selectionFilter;
    /** Transient picked-item detail from the viewport (one geometry generation). */
    const [selectionDetail, setSelectionDetail] = React.useState<SelectionDetail | undefined>(undefined);
    const [selectionNotice, setSelectionNotice] = React.useState<string | undefined>(undefined);
    const [currentModelSelection, setCurrentModelSelection] = React.useState<CadSelection>({});
    const [selectionActionCapture, setSelectionActionCapture] = React.useState<SelectionActionCapture | undefined>();
    const [selectionBarDismissed, setSelectionBarDismissed] = React.useState(false);
    const [dimensionHandleDescriptor, setDimensionHandleDescriptor] = React.useState<DimensionHandleDescriptor | undefined>();
    const [dimensionHandleDragging, setDimensionHandleDragging] = React.useState(false);
    const handleDimensionHandleChange = React.useCallback((descriptor: DimensionHandleDescriptor | undefined): void => {
        setDimensionHandleDescriptor(descriptor);
        if (descriptor === undefined) {
            setDimensionHandleDragging(false);
        }
    }, []);
    const handleDimensionHandleDraggingChange = React.useCallback((dragging: boolean): void => {
        setDimensionHandleDragging(dragging);
    }, []);
    const selectionBarEscapeRef = React.useRef<() => boolean>(() => false);
    const hasVertexSelectionData = React.useMemo(
        () => props.tessData !== undefined && hasTessellationVertexData(props.tessData.solids),
        [props.tessData]
    );
    const handleSelectionDetailChange = React.useCallback((detail: SelectionDetail | undefined, notice?: string): void => {
        setSelectionDetail(detail);
        setSelectionNotice(notice);
        if (detail === undefined) {
            setSelectionActionCapture(undefined);
        }
    }, []);
    const captureSelectionAction = React.useCallback((capture: SelectionActionCapture | undefined): void => {
        setSelectionActionCapture(capture);
        if (capture !== undefined) {
            setSelectionBarDismissed(false);
        }
    }, []);
    const changeSelectionFilter = React.useCallback((mode: SelectionFilterMode): void => {
        setSelectionFilter(mode);
        setSelectionDetail(undefined);
        setSelectionNotice(undefined);
        setSelectionActionCapture(undefined);
        setSelectionBarDismissed(false);
    }, []);
    React.useEffect(() => {
        const disposable = props.subscribeSelection((selection) => setCurrentModelSelection(selection));
        return () => disposable.dispose();
    }, [props.subscribeSelection]);
    // The sketch view temporarily unmounts the assembly panel. Keep the user's choice for this document.
    const [assemblyPanel, setAssemblyPanel] = React.useState<{ epoch: number; collapsed: boolean }>();
    const documentEpoch = props.documentStore.documentEpoch;
    const [guideEpoch, setGuideEpoch] = React.useState<number>();
    const guideStep = firstSolidStep(props.documentStore, guideEpoch, props.buildStale, !!props.tessData?.solids.length);
    const guided = guideStep !== undefined && guideStep !== 'offer';
    const dismissGuide = (): void => setGuideEpoch(undefined);
    const [shortcutBar, setShortcutBar] = React.useState<
        { readonly mode: 'document' | 'sketch'; readonly anchor: { readonly x: number; readonly y: number } } | undefined
    >(undefined);
    const measurePendingRef = React.useRef<MeasurePoint3D | undefined>(undefined);
    const measureVertexRef = React.useRef<MeasurePoint3D | undefined>(undefined);
    const prevMeasureSketchRef = React.useRef(false);
    /** Read at pin time without becoming a dependency of the pin handler. */
    const measurementsRef = React.useRef<Measurement[]>([]);
    measurementsRef.current = measurements;
    /** Read at menu-dispatch time so initViewport never depends on render props. */
    const sectionActiveRef = React.useRef(props.sectionActive);
    sectionActiveRef.current = props.sectionActive;
    const handleClosePopover = React.useCallback((): void => setOpenPopover(undefined), []);
    /** Section toggle (nav button and context menu): chrome and popover stay in sync. */
    const handleToggleSection = React.useCallback((): void => {
        const next = !sectionActiveRef.current;
        props.onSetSectionActive(next);
        setOpenPopover(next ? 'section' : undefined);
    }, [props.onSetSectionActive]);
    const editFeature = React.useMemo(() => {
        if (props.editingFeatureId === undefined) {
            return undefined;
        }
        return props.documentStore.document?.features.find((f) => f.id === props.editingFeatureId);
    }, [props.editingFeatureId, props.documentStore.document?.features]);
    const closeShortcutBar = React.useCallback((): void => setShortcutBar(undefined), []);
    const navRef = React.useRef<HTMLDivElement>(null);
    /**
     * Measured width of the bottom-right navigation cluster. The bottom-center
     * status pill caps its own width clear of it; without the measurement the
     * pill slides underneath the cluster on wide nav layouts (explode slider).
     */
    const [navWidth, setNavWidth] = React.useState(0);

    const viewportApi = React.useRef<{
        updateModel?: (tessData?: TessData) => void;
        updateSelectedCurve?: (curveId: string | undefined) => void;
        setFacePickMode?: (mode?: 'sketchDatum' | 'externalGeometry') => void;
        setDressUpPickMode?: (mode?: DressUpPickMode) => void;
        setHolePickMode?: (active: boolean) => void;
        setCurvePickMode?: (active: boolean) => void;
        setBooleanToolPickMode?: (active: boolean) => void;
        setDrawingDimensionPickMode?: (active: boolean) => void;
        setConnectorPickMode?: (active: boolean) => void;
        setConnectorTriads?: (triads: readonly ConnectorTriad[]) => void;
        setPreviewTessellation?: (tessData?: TessData) => void;
        setGhostTessellation?: (tessData?: TessData, changedSolidIds?: readonly number[]) => void;
        setRepairPreviewRequest?: (request?: RepairPreviewRequest) => void;
        fitView?: () => void;
        fitSelectedSolids?: (solidIds: readonly number[]) => boolean;
        zoomView?: (factor: number) => void;
        setStandardView?: (view: 'iso' | 'top' | 'front' | 'right') => void;
        snapView?: (direction: readonly [number, number, number]) => void;
        setShading?: (mode: ShadingMode) => void;
        setGhostOpacity?: (value: number) => void;
        setColorByMaterial?: (enabled: boolean) => void;
        setViewportBackground?: (style: ViewportBackgroundStyle) => void;
        setNavigationStyle?: (style: NavigationStyle) => void;
        setSection?: (section?: SectionState) => void;
        setExplodeFactor?: (factor: number, direction: ExplodeDirection) => void;
        setOriginAxes?: (axes: OriginAxesVisibility, suppressed?: boolean) => void;
        updateMeasureState?: (state: MeasureViewState) => void;
        setMeasurementDecimals?: (decimals: MeasurementDecimals) => void;
        setAutoDimensionEnabled?: (enabled: boolean) => void;
        setSelectionFilterMode?: (mode: SelectionFilterMode) => void;
        setDimensionHandle?: (descriptor: DimensionHandleDescriptor | undefined) => void;
    }>({});

    /** Active standard view name for the shared badge (`User` after orbiting, `Top` after snapping). */
    const [viewName, setViewName] = React.useState('User');
    /** Shared orientation cube handle: the scene pushes camera quaternions imperatively (no React state). */
    const viewCubeRef = React.useRef<ViewCubeHandle | null>(null);
    /** Scene callback: a snap or orbit gesture renamed the view. */
    const handleViewNameChange = React.useCallback((name: string): void => {
        setViewName(name);
    }, []);
    /** Scene callback: mirror the camera orientation on the shared cube (direct DOM writes, no re-render). */
    const handleViewCubeUpdate = React.useCallback((quaternion: readonly [number, number, number, number]): void => {
        viewCubeRef.current?.update({ quaternion });
    }, []);
    /** Shared bottom-bar router: standard views, fit, and zoom on the viewport API. */
    const handleViewerNavAction = React.useCallback((action: ViewerNavAction): void => {
        if (action === 'fit') {
            viewportApi.current.fitView?.();
            return;
        }
        if (action === 'zoom-in') {
            viewportApi.current.zoomView?.(0.8);
            return;
        }
        if (action === 'zoom-out') {
            viewportApi.current.zoomView?.(1.25);
            return;
        }
        viewportApi.current.setStandardView?.(action);
    }, []);

    const measureMode: MeasureKind =
        (controller?.isActive ?? false) || props.sketchSetupVisible || props.sketchEntering ? 'sketch' : 'model3d';

    // Sketch mode has no angle/radius capture; the tool selector only applies
    // to the 3D surface.
    const activeMeasureTool: MeasureToolMode = measureMode === 'sketch' ? 'distance' : measureTool;

    const clearMeasurePendings = React.useCallback((): void => {
        measurePendingRef.current = undefined;
        measureVertexRef.current = undefined;
        setMeasurePending(undefined);
        setMeasureVertex(undefined);
    }, []);

    // A changed section can clip an in-progress measurement anchor; drop the
    // pending points while keeping completed and pinned measurements.
    React.useEffect(() => {
        if (!props.sectionActive || props.tessData === undefined) {
            return;
        }
        const clip = sectionClipFromState({ axis: sectionAxis, flip: sectionFlip, fraction: sectionFraction }, props.tessData.boundingBox);
        if (clip === undefined) {
            return;
        }
        const pending = measurePendingRef.current;
        const vertex = measureVertexRef.current;
        const pendingClipped = pending !== undefined && !isPointRetained(clip, pending[0], pending[1], pending[2]);
        const vertexClipped = vertex !== undefined && !isPointRetained(clip, vertex[0], vertex[1], vertex[2]);
        if (pendingClipped || vertexClipped) {
            clearMeasurePendings();
        }
    }, [props.sectionActive, sectionAxis, sectionFlip, sectionFraction, props.tessData, clearMeasurePendings]);

    const handleMeasureDeactivate = React.useCallback((): void => {
        clearMeasurePendings();
        setMeasureActive(false);
        setMeasureListOpen(false);
        setMeasureViewNotice(undefined);
    }, [clearMeasurePendings]);

    /**
     * Common exploded-view transition for the slider, context-menu reset and
     * warning-strip reset. Actual factor changes invalidate partially picked
     * points (never combining points from two transforms) and clear hover
     * feedback in the scene; a reset leaves the active tool ready to measure.
     */
    const changeExplodeFactor = React.useCallback(
        (next: number): void => {
            const clamped = normalizeExplodeFactor(next);
            const previous = explodeFactorRef.current;
            const hasPending = measurePendingRef.current !== undefined || measureVertexRef.current !== undefined;
            const transition = explodeMeasureTransition(previous, clamped, hasPending);
            if (transition.clearPendingPoints) {
                clearMeasurePendings();
            }
            if (transition.announcement !== undefined) {
                setMeasureViewNotice(transition.announcement);
            }
            if (transition.factorChanged) {
                explodeFactorRef.current = clamped;
                setExplodeFactor(clamped);
            }
        },
        [clearMeasurePendings]
    );

    const changeExplodeDirection = (next: ExplodeDirection): void => {
        setOpenPopover(undefined);
        if (sameExplodeDirection(next, explodeDirection)) return;
        if (explodeFactor > 0 && (measurePendingRef.current || measureVertexRef.current)) {
            clearMeasurePendings();
            setMeasureViewNotice(EXPLODE_MEASURE_VIEW_CHANGED_TEXT);
        }
        setExplodeDirection(next);
    };

    // Read at click time without becoming a dependency of handleMeasurePoint:
    // the capture mode decides which lifecycle bucket a segment lands in.
    const sketchModeRef = React.useRef<MeasureKind>('model3d');
    sketchModeRef.current = measureMode;
    const measureToolRef = React.useRef<MeasureToolMode>('distance');
    measureToolRef.current = activeMeasureTool;

    const handleMeasurePoint = React.useCallback(
        (point: MeasurePoint3D): void => {
            setMeasureViewNotice(undefined);
            const tool = sketchModeRef.current === 'sketch' ? 'distance' : measureToolRef.current;
            if (tool === 'angle') {
                if (measurePendingRef.current === undefined) {
                    measurePendingRef.current = point;
                    setMeasurePending(point);
                    return;
                }
                if (measureVertexRef.current === undefined) {
                    measureVertexRef.current = point;
                    setMeasureVertex(point);
                    return;
                }
                const a = measurePendingRef.current;
                const b = measureVertexRef.current;
                clearMeasurePendings();
                // A degenerate (zero-length) leg yields NaN; never commit a bogus angle.
                if (Number.isFinite(measureAngle(a, b, point))) {
                    const angle = createMeasureAngle(nextMeasureId(), 'model3d', a, b, point);
                    setMeasurements((prev) => [...prev, angle]);
                    setMeasureCaptures((prev) => withExplodeCapture(prev, angle.id, explodeFactorRef.current, explodeDirectionRef.current));
                }
                return;
            }
            const pending = measurePendingRef.current;
            if (pending === undefined) {
                measurePendingRef.current = point;
                setMeasurePending(point);
                return;
            }
            clearMeasurePendings();
            const segment = createMeasureSegment(nextMeasureId(), sketchModeRef.current, pending, point);
            setMeasurements((prev) => [...prev, segment]);
            if (segment.kind === 'model3d') {
                setMeasureCaptures((prev) => withExplodeCapture(prev, segment.id, explodeFactorRef.current, explodeDirectionRef.current));
            }
        },
        [clearMeasurePendings]
    );

    const handleMeasureRadius = React.useCallback((center: MeasurePoint3D, radius: number): void => {
        setMeasureViewNotice(undefined);
        const measurement = createMeasureRadius(nextMeasureId(), center, radius);
        setMeasurements((prev) => [...prev, measurement]);
        setMeasureCaptures((prev) => withExplodeCapture(prev, measurement.id, explodeFactorRef.current, explodeDirectionRef.current));
    }, []);

    const handleMeasureToolChange = React.useCallback(
        (tool: MeasureToolMode): void => {
            clearMeasurePendings();
            setMeasureViewNotice(undefined);
            setMeasureTool(tool);
        },
        [clearMeasurePendings]
    );

    const handleToggleMeasure = React.useCallback((): void => {
        measurePendingRef.current = undefined;
        setMeasurePending(undefined);
        setMeasureViewNotice(undefined);
        setMeasureActive((prev) => !prev);
    }, []);

    /** Context-menu entry: activate the tool in the chosen mode. */
    const handleStartMeasureTool = React.useCallback(
        (tool: MeasureToolMode): void => {
            clearMeasurePendings();
            setMeasureViewNotice(undefined);
            setMeasureTool(tool);
            setMeasureActive(true);
        },
        [clearMeasurePendings]
    );

    /** Context-menu, warning-strip and popover reset: reassemble an exploded model. */
    const handleResetExplode = React.useCallback((): void => changeExplodeFactor(0), [changeExplodeFactor]);

    const handleToggleMeasureList = React.useCallback((): void => {
        setMeasureListOpen((prev) => !prev);
    }, []);

    const handleMeasureDelete = React.useCallback(
        (id: string): void => {
            setMeasurements((prev) => prev.filter((segment) => segment.id !== id));
            setMeasureCaptures((prev) => withoutExplodeCapture(prev, id));
            // Deleting a pinned row unpins it too, or it would re-render on
            // the next rebuild. Unpinned ids simply miss in the store.
            props.documentStore.removeMeasurement(id);
        },
        [props.documentStore]
    );

    const handleMeasureClear = React.useCallback((): void => {
        setMeasurements([]);
        setMeasureCaptures(new Map());
        setMeasureViewNotice(undefined);
        // Clear All removes the saved block entries as well, or pinned rows
        // would re-render on the next rebuild.
        for (const saved of props.documentStore.document?.measurements ?? []) {
            props.documentStore.removeMeasurement(saved.id);
        }
    }, [props.documentStore]);

    /**
     * Pin a viewport measurement into the document's `measurements` block.
     *
     * Only `model3d` entries are pinnable (sketch entries die with the
     * session). The store mints the saved id and the ephemeral copy is
     * retagged to it, so pin state tracks by one id across rebuilds. Pinning
     * rides the normal commit path (undo-covered) but never schedules a
     * rebuild — measurements are annotations, never build inputs.
     */
    const handleMeasurePin = React.useCallback(
        (id: string): void => {
            const measurement = measurementsRef.current.find((entry) => entry.id === id);
            if (measurement === undefined || measurement.kind !== 'model3d') {
                return;
            }
            // Exploded-view readings are temporary: never save them as model dimensions.
            if (!canPinMeasurement(measureCapturesRef.current, id)) {
                return;
            }
            const draft = toSavedMeasurement(measurement);
            const points = draft.points.map((p) => [p[0], p[1], p[2]] as MeasurePoint3D);
            const result = props.documentStore.addMeasurement({ kind: draft.kind, points, label: draft.label });
            if (!result.success || result.value === undefined) {
                return;
            }
            const savedId = result.value;
            setMeasurements((prev) => prev.map((entry) => (entry.id === id ? retagMeasurement(entry, savedId) : entry)));
        },
        [props.documentStore]
    );

    /** Unpin a saved measurement; its ephemeral copy stays on screen, unpinned. */
    const handleMeasureUnpin = React.useCallback(
        (id: string): void => {
            props.documentStore.removeMeasurement(id);
        },
        [props.documentStore]
    );

    React.useEffect(() => {
        // Canvas annotations track the positions they were measured at: a
        // reading captured at a different explode factor stays in the list
        // (with its caption) but its misleading annotation is suppressed.
        const visibleMeasurements = measurements.filter(
            (entry) =>
                entry.kind !== 'model3d' || isMeasurementAnnotationVisible(measureCaptures, entry.id, explodeFactor, explodeDirection)
        );
        viewportApi.current.updateMeasureState?.({
            active: measureActive,
            mode: measureMode,
            tool: activeMeasureTool,
            measurements: visibleMeasurements,
            pending: measurePending,
            pendingVertex: measureVertex
        });
    }, [
        measureActive,
        measureMode,
        activeMeasureTool,
        measurements,
        measureCaptures,
        explodeFactor,
        explodeDirection,
        measurePending,
        measureVertex,
        controller
    ]);

    React.useEffect(() => {
        if (shadingMode === 'edgesOnly') {
            handleMeasureDeactivate();
        }
    }, [shadingMode, handleMeasureDeactivate]);

    React.useEffect(() => {
        if (props.featureCreationType !== undefined) {
            handleMeasureDeactivate();
        }
    }, [props.featureCreationType, handleMeasureDeactivate]);

    React.useEffect(() => {
        const sketchNow = measureMode === 'sketch';
        if (sketchNow && !prevMeasureSketchRef.current) {
            handleMeasureDeactivate();
        }
        if (!sketchNow && prevMeasureSketchRef.current) {
            setMeasurements((prev) => prev.filter((segment) => segment.kind !== 'sketch'));
        }
        prevMeasureSketchRef.current = sketchNow;
    }, [measureMode, handleMeasureDeactivate]);

    React.useEffect(() => {
        // A rebuild replaces the tessellation: unpinned measurements
        // reference the old surface and are session state only, so they never
        // survive it. Pinned measurements restore from the document block and
        // re-render with their saved ids. The explode factor moves with the
        // same rebuild, so it resets too.
        clearMeasurePendings();
        const restored = restoreSavedMeasurements(props.documentStore.document?.measurements);
        setMeasurements(restored);
        setMeasureCaptures(
            withAssembledCaptures(
                new Map(),
                restored.filter((entry) => entry.kind === 'model3d').map((entry) => entry.id)
            )
        );
        setMeasureViewNotice(undefined);
        changeExplodeFactor(0);
        setExplodeDirection(undefined);
        // The document is read (not subscribed) here: a pin/unpin commit must
        // not re-run this effect, or it would wipe the unpinned session list.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.tessData, clearMeasurePendings]);

    // Selection filter is local to the current model: a document switch resets
    // to Auto; a rebuild clears the transient picked detail but keeps the mode.
    React.useEffect(() => {
        setSelectionFilter('auto');
        setSelectionDetail(undefined);
        setSelectionNotice(undefined);
    }, [documentEpoch]);

    React.useEffect(() => {
        setSelectionDetail(undefined);
        setSelectionNotice(undefined);
    }, [props.tessData]);

    React.useEffect(() => {
        if (selectionFilter === 'vertex' && !hasVertexSelectionData) {
            setSelectionFilter('auto');
            setSelectionNotice('Vertex data unavailable');
        }
    }, [selectionFilter, hasVertexSelectionData]);

    React.useEffect(() => {
        viewportApi.current.setSelectionFilterMode?.(selectionFilter);
    }, [selectionFilter, controller]);

    const modeMeasurements = measurements.filter((measurement) => measurement.kind === measureMode);

    React.useEffect(() => {
        const container = containerRef.current;
        if (!container) {
            return undefined;
        }

        let disposed = false;
        let cleanup: (() => void) | undefined;

        (async () => {
            const { OrbitControls } = await loadOrbitControls();
            if (disposed) {
                return;
            }
            const api = initViewport(
                container,
                props.tessData,
                props.documentStore,
                props.onSelect,
                props.subscribeSelection,
                props.subscribeHiddenSolids,
                props.subscribeThemeChange,
                props.onControllerReady,
                props.onFacePick,
                props.onFacePickCancel,
                props.onEdgePick,
                props.onFacePickDressUp,
                props.onDressUpPickCancel,
                props.onStartHolePick,
                props.onHolePick,
                props.onHolePickCancel,
                props.holePickMode ?? false,
                props.onCurvePick,
                props.onCurvePickCancel,
                props.curvePickMode ?? false,
                props.onBooleanToolPick,
                props.onBooleanToolPickCancel,
                props.booleanToolPickMode ?? false,
                props.onDrawingDimensionEdgePick,
                props.onDrawingDimensionEdgePickCancel,
                props.drawingDimensionPickMode !== undefined,
                props.onConnectorPick,
                props.onConnectorPickCancel,
                props.connectorPickMode !== undefined,
                props.messageService,
                props.onToggleSketchMode,
                props.onExitSketch,
                props.onExitSection,
                handleMeasurePoint,
                handleMeasureRadius,
                handleMeasureDeactivate,
                (mode, anchor) => setShortcutBar({ mode, anchor }),
                props.onEditFeatureRequest,
                handleStartMeasureTool,
                handleResetExplode,
                OrbitControls,
                props.viewportBackground,
                props.navigationStyle,
                props.colorByMaterial,
                { length: props.lengthDecimals, angle: props.angleDecimals },
                { enabled: props.showOriginAxes, x: props.showOriginX, y: props.showOriginY, z: props.showOriginZ },
                () => sectionActiveRef.current,
                handleClosePopover,
                handleToggleSection,
                props.onHideSolid,
                props.onIsolateSolid,
                props.onHideSolids,
                props.onIsolateSolids,
                props.onShowAllSolids,
                props.onExitIsolation,
                props.getIsolationActive,
                props.onClearSelection,
                props.onRevealFeature,
                props.onOpenAppearance,
                props.getNukeAiActions,
                props.onExecuteContextAction,
                handleViewCubeUpdate,
                handleViewNameChange,
                selectionFilterRef.current,
                handleSelectionDetailChange,
                captureSelectionAction,
                () => selectionBarEscapeRef.current()
            );
            if (disposed) {
                api.cleanup();
                return;
            }
            cleanup = api.cleanup;
            viewportApi.current.updateModel = api.updateModel;
            viewportApi.current.updateSelectedCurve = api.updateSelectedCurve;
            viewportApi.current.setFacePickMode = api.setFacePickMode;
            viewportApi.current.setDressUpPickMode = api.setDressUpPickMode;
            viewportApi.current.setHolePickMode = api.setHolePickMode;
            viewportApi.current.setCurvePickMode = api.setCurvePickMode;
            viewportApi.current.setBooleanToolPickMode = api.setBooleanToolPickMode;
            viewportApi.current.setDrawingDimensionPickMode = api.setDrawingDimensionPickMode;
            viewportApi.current.setConnectorPickMode = api.setConnectorPickMode;
            viewportApi.current.setConnectorTriads = api.setConnectorTriads;
            viewportApi.current.setPreviewTessellation = api.setPreviewTessellation;
            viewportApi.current.setGhostTessellation = api.setGhostTessellation;
            viewportApi.current.setRepairPreviewRequest = api.setRepairPreviewRequest;
            viewportApi.current.fitView = api.fitView;
            viewportApi.current.fitSelectedSolids = api.fitSelectedSolids;
            viewportApi.current.zoomView = api.zoomView;
            viewportApi.current.setStandardView = api.setStandardView;
            viewportApi.current.snapView = api.snapView;
            viewportApi.current.setShading = api.setShading;
            viewportApi.current.setGhostOpacity = api.setGhostOpacity;
            viewportApi.current.setColorByMaterial = api.setColorByMaterial;
            viewportApi.current.setViewportBackground = api.setViewportBackground;
            viewportApi.current.setNavigationStyle = api.setNavigationStyle;
            viewportApi.current.setSection = api.setSection;
            viewportApi.current.setExplodeFactor = api.setExplodeFactor;
            viewportApi.current.setOriginAxes = api.setOriginAxes;
            viewportApi.current.updateMeasureState = api.updateMeasureState;
            viewportApi.current.setMeasurementDecimals = api.setMeasurementDecimals;
            viewportApi.current.setAutoDimensionEnabled = api.setAutoDimensionEnabled;
            viewportApi.current.setSelectionFilterMode = api.setSelectionFilterMode;
            viewportApi.current.setDimensionHandle = api.setDimensionHandle;
            props.onCameraApiReady({
                getCameraState: api.getCameraState,
                setCameraState: api.setCameraState,
                recallCameraState: api.recallCameraState
            });
            api.setFacePickMode(props.facePickMode);
            api.setDressUpPickMode(props.dressUpPickMode);
            api.setHolePickMode(props.holePickMode ?? false);
            api.setCurvePickMode(props.curvePickMode ?? false);
            api.setBooleanToolPickMode(props.booleanToolPickMode ?? false);
            api.setConnectorPickMode(props.connectorPickMode !== undefined);
            api.setPreviewTessellation(props.previewTessData);
            api.setGhostTessellation(props.ghostPreview?.tessData, props.ghostPreview?.changedSolidIds);
            setController(api.controller);
        })().catch((err) => {
            console.error('[CadViewport] Failed to initialize viewport:', err);
        });

        return () => {
            disposed = true;
            viewportApi.current.updateModel = undefined;
            viewportApi.current.updateSelectedCurve = undefined;
            viewportApi.current.setFacePickMode = undefined;
            viewportApi.current.setDressUpPickMode = undefined;
            viewportApi.current.setHolePickMode = undefined;
            viewportApi.current.setCurvePickMode = undefined;
            viewportApi.current.setBooleanToolPickMode = undefined;
            viewportApi.current.setDrawingDimensionPickMode = undefined;
            viewportApi.current.setConnectorPickMode = undefined;
            viewportApi.current.setConnectorTriads = undefined;
            viewportApi.current.setPreviewTessellation = undefined;
            viewportApi.current.setGhostTessellation = undefined;
            viewportApi.current.setRepairPreviewRequest = undefined;
            viewportApi.current.fitView = undefined;
            viewportApi.current.fitSelectedSolids = undefined;
            viewportApi.current.zoomView = undefined;
            viewportApi.current.setStandardView = undefined;
            viewportApi.current.snapView = undefined;
            viewportApi.current.setShading = undefined;
            viewportApi.current.setGhostOpacity = undefined;
            viewportApi.current.setColorByMaterial = undefined;
            viewportApi.current.setViewportBackground = undefined;
            viewportApi.current.setNavigationStyle = undefined;
            viewportApi.current.setSection = undefined;
            viewportApi.current.setExplodeFactor = undefined;
            viewportApi.current.setOriginAxes = undefined;
            viewportApi.current.updateMeasureState = undefined;
            viewportApi.current.setMeasurementDecimals = undefined;
            viewportApi.current.setAutoDimensionEnabled = undefined;
            viewportApi.current.setSelectionFilterMode = undefined;
            viewportApi.current.setDimensionHandle = undefined;
            props.onCameraApiReady(undefined);
            cleanup?.();
        };
        // All non-tessData props are stable widget-bound callbacks; the scene is
        // rebuilt only when a new tessellation arrives.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    React.useEffect(() => {
        viewportApi.current.updateModel?.(props.tessData);
    }, [props.tessData, controller]);

    React.useEffect(() => {
        viewportApi.current.setFacePickMode?.(props.facePickMode);
    }, [props.facePickMode]);

    React.useEffect(() => {
        viewportApi.current.setDressUpPickMode?.(props.dressUpPickMode);
    }, [props.dressUpPickMode]);

    React.useEffect(() => {
        viewportApi.current.setHolePickMode?.(props.holePickMode ?? false);
    }, [props.holePickMode]);

    React.useEffect(() => {
        viewportApi.current.setCurvePickMode?.(props.curvePickMode ?? false);
    }, [props.curvePickMode]);

    React.useEffect(() => {
        viewportApi.current.setBooleanToolPickMode?.(props.booleanToolPickMode ?? false);
    }, [props.booleanToolPickMode]);

    React.useEffect(() => {
        viewportApi.current.setDrawingDimensionPickMode?.(props.drawingDimensionPickMode !== undefined);
    }, [props.drawingDimensionPickMode]);

    React.useEffect(() => {
        viewportApi.current.setConnectorPickMode?.(props.connectorPickMode !== undefined);
    }, [props.connectorPickMode]);

    // Connector triads: every connector frame at its solved assembly pose.
    // Shown during connector-pick mode (hover triad highlight) and the
    // ghosted mate preview (both connectors at solved poses in `cad-preview`);
    // failures clear silently per the preview contract.
    React.useEffect(() => {
        if (props.connectorPickMode === undefined && !props.matePreviewEnabled) {
            viewportApi.current.setConnectorTriads?.([]);
            return;
        }
        try {
            const doc = props.documentStore.document;
            const assembly = doc !== undefined ? getAssemblySection(doc) : undefined;
            viewportApi.current.setConnectorTriads?.(assembly !== undefined ? assemblyConnectorTriads(assembly) : []);
        } catch {
            viewportApi.current.setConnectorTriads?.([]);
        }
    }, [
        props.connectorPickMode,
        props.matePreviewEnabled,
        props.mateDialogOpen,
        props.mateConnectorA,
        props.mateConnectorB,
        props.documentStore.document
    ]);

    React.useEffect(() => {
        viewportApi.current.setPreviewTessellation?.(props.previewTessData);
    }, [props.previewTessData, controller]);

    React.useEffect(() => {
        viewportApi.current.setGhostTessellation?.(props.ghostPreview?.tessData, props.ghostPreview?.changedSolidIds);
    }, [props.ghostPreview, controller]);

    React.useEffect(() => {
        viewportApi.current.setRepairPreviewRequest?.(props.repairPreviewRequest);
    }, [props.repairPreviewRequest, controller]);

    React.useEffect(() => {
        props.onSectionStateChange?.(props.sectionActive ? { axis: sectionAxis, flip: sectionFlip, fraction: sectionFraction } : undefined);
    }, [props.sectionActive, sectionAxis, sectionFlip, sectionFraction, props.onSectionStateChange]);

    React.useEffect(() => {
        viewportApi.current.updateSelectedCurve?.(props.selectedCurveId);
    }, [props.selectedCurveId, controller]);

    React.useEffect(() => {
        viewportApi.current.setSection?.(
            props.sectionActive ? { axis: sectionAxis, flip: sectionFlip, fraction: sectionFraction } : undefined
        );
    }, [props.sectionActive, sectionAxis, sectionFlip, sectionFraction, controller]);

    React.useEffect(() => {
        viewportApi.current.setExplodeFactor?.(explodeFactor, explodeDirection);
    }, [explodeFactor, explodeDirection, controller]);

    React.useEffect(() => {
        viewportApi.current.setDimensionHandle?.(dimensionHandleDescriptor);
    }, [dimensionHandleDescriptor, controller]);

    React.useEffect(() => {
        if (props.featureCreationType === undefined && props.editingFeatureId === undefined) {
            setDimensionHandleDescriptor(undefined);
            setDimensionHandleDragging(false);
        }
    }, [props.featureCreationType, props.editingFeatureId]);

    React.useEffect(() => {
        viewportApi.current.setAutoDimensionEnabled?.(props.sketchAutoDimension);
    }, [props.sketchAutoDimension, controller]);

    React.useEffect(() => {
        viewportApi.current.setViewportBackground?.(props.viewportBackground);
    }, [props.viewportBackground, controller]);

    // Material coloring is purely a display preference: the body override map
    // re-derives in place, never rebuilding the scene.
    React.useEffect(() => {
        viewportApi.current.setColorByMaterial?.(props.colorByMaterial);
    }, [props.colorByMaterial, controller]);

    React.useEffect(() => {
        viewportApi.current.setNavigationStyle?.(props.navigationStyle);
    }, [props.navigationStyle, controller]);

    React.useEffect(() => {
        viewportApi.current.setMeasurementDecimals?.({ length: props.lengthDecimals, angle: props.angleDecimals });
    }, [props.lengthDecimals, props.angleDecimals, controller]);

    // Origin axes are display-only: preference changes update line visibility
    // in place, never re-initialize the scene. Sketch setup/entering suppresses
    // the whole group with the rest of the document chrome; an active sketch
    // session is hidden inside the scene itself, and the scene also hides the
    // group whenever no tessellation is loaded.
    React.useEffect(() => {
        viewportApi.current.setOriginAxes?.(
            { enabled: props.showOriginAxes, x: props.showOriginX, y: props.showOriginY, z: props.showOriginZ },
            props.sketchSetupVisible || props.sketchEntering
        );
    }, [
        props.showOriginAxes,
        props.showOriginX,
        props.showOriginY,
        props.showOriginZ,
        props.sketchSetupVisible,
        props.sketchEntering,
        controller
    ]);

    React.useEffect(() => {
        if (props.warnings.length > 0) {
            setWarningsOpen(false);
        }
    }, [props.warnings.length]);

    // The warning list is a transient popover: besides the toggle, a pointer
    // press anywhere outside the strip and Escape close it. Listeners exist
    // only while it is open and are removed on close/unmount.
    React.useEffect(() => {
        if (!warningsOpen) {
            return undefined;
        }
        const closeOnOutsidePointer = (event: PointerEvent): void => {
            const strip = warningStripRef.current;
            if (strip !== null && event.target instanceof Node && strip.contains(event.target)) {
                return;
            }
            setWarningsOpen(false);
        };
        const closeOnEscape = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') {
                setWarningsOpen(false);
            }
        };
        window.addEventListener('pointerdown', closeOnOutsidePointer, true);
        window.addEventListener('keydown', closeOnEscape, true);
        return () => {
            window.removeEventListener('pointerdown', closeOnOutsidePointer, true);
            window.removeEventListener('keydown', closeOnEscape, true);
        };
    }, [warningsOpen]);

    // All hooks must run on every render: the loading branch below returns
    // early, so nothing that calls a hook may sit after it.
    const sketchActive = (controller?.isActive ?? false) || props.sketchSetupVisible || props.sketchEntering;

    // Keep the status pill clear of the navigation cluster: re-measure the
    // cluster whenever it (re)mounts or resizes. The pill falls back to its
    // CSS `max-width` until the first measurement lands.
    React.useEffect(() => {
        const nav = navRef.current;
        if (nav === null) {
            return undefined;
        }
        const measure = (): void => setNavWidth(nav.offsetWidth);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(nav);
        return () => observer.disconnect();
    }, [props.tessData, sketchActive, props.loading]);

    const failures = sketchActive ? undefined : props.failedFeatures?.rows;
    const actOnFailure = (id: string, action: (featureId: string) => void): void => {
        if (props.failedFeatures?.revision === props.documentStore.revision) {
            action(id);
        }
    };
    const errorBanner =
        props.error || failures ? (
            <div className={`cad-viewport-error-banner${failures ? ' cad-build-failures' : ''}`}>
                <span className="codicon codicon-error" aria-hidden="true" />
                <div className="cad-viewport-error-message">
                    <div role="alert">
                        {props.error ?? `${failures?.length} feature${failures?.length === 1 ? '' : 's'} failed to build`}
                    </div>
                    {failures?.map(({ label, message, target }, index) => (
                        <div className="cad-build-failure" key={index}>
                            <strong>{label}</strong>
                            <div>{message}</div>
                            {target && (
                                <div className="cad-build-failure-actions" role="group" aria-label={label}>
                                    <button
                                        className="theia-button secondary"
                                        onClick={() => actOnFailure(target.id, props.onRevealFeature)}
                                    >
                                        <span className="codicon codicon-list-tree" aria-hidden="true" />
                                        Find in Feature Tree
                                    </button>
                                    {target.editable && (
                                        <button
                                            className="theia-button"
                                            onClick={() => actOnFailure(target.id, props.onEditFeatureRequest)}
                                        >
                                            <span className="codicon codicon-edit" aria-hidden="true" />
                                            Edit
                                        </button>
                                    )}
                                </div>
                            )}
                        </div>
                    ))}
                </div>
                <Tooltip content="Dismiss" position="left">
                    <button
                        className="theia-button secondary cad-viewport-error-dismiss"
                        aria-label="Dismiss build error"
                        onClick={props.onDismissError}
                    >
                        <span className="codicon codicon-close" />
                    </button>
                </Tooltip>
            </div>
        ) : undefined;

    const warningStrip =
        props.warnings.length > 0 ? (
            <div className="cad-viewport-warning-strip" ref={warningStripRef}>
                <div className="cad-viewport-warning-header">
                    <span className="codicon codicon-warning" />
                    <button
                        className="theia-button secondary cad-viewport-warning-toggle"
                        aria-expanded={warningsOpen}
                        onClick={() => setWarningsOpen(!warningsOpen)}
                    >
                        {`${props.warnings.length} build warning${props.warnings.length === 1 ? '' : 's'}`}
                        <span className={`codicon ${warningsOpen ? 'codicon-chevron-down' : 'codicon-chevron-right'}`} />
                    </button>
                    <Tooltip content="Dismiss" position="left">
                        <button className="theia-button secondary cad-viewport-error-dismiss" onClick={props.onDismissWarnings}>
                            <span className="codicon codicon-close" />
                        </button>
                    </Tooltip>
                </div>
                {warningsOpen && (
                    <div className="cad-viewport-warning-popover">
                        <div className="cad-viewport-warning-list">
                            {props.warnings.map((warning, index) => (
                                <div key={index} className="cad-viewport-warning-item">
                                    {warning}
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        ) : undefined;

    const staleBanner =
        props.rebuildOnEdit === 'manual' && props.buildStale ? (
            <div className="cad-viewport-warning-strip">
                <div className="cad-viewport-warning-header">
                    <span className="codicon codicon-warning" />
                    <span className="cad-viewport-error-message">Model stale — parameters changed since last build</span>
                    <Tooltip content="Rebuild now" position="left">
                        <button className="theia-button secondary cad-viewport-error-dismiss" onClick={props.onRebuildDocument}>
                            <span className="codicon codicon-refresh" /> Rebuild
                        </button>
                    </Tooltip>
                </div>
            </div>
        ) : undefined;

    // Exploded-view measurement warning: shown while Explode is above zero and
    // 3D readings exist or the tool is open. Never resets or removes anything
    // without an explicit click; the reset returns the model to assembled.
    const model3dMeasurementCount = measurements.filter((entry) => entry.kind === 'model3d').length;
    const showExplodeMeasureWarning = explodeMeasureWarningVisible(explodeFactor, {
        measurementCount: model3dMeasurementCount,
        measureActive: measureActive && measureMode === 'model3d'
    });
    const explodeMeasureBanner = showExplodeMeasureWarning ? (
        <div className="cad-viewport-warning-strip cad-viewport-explode-measure-warning" role="status">
            <div className="cad-viewport-warning-header">
                <span className="codicon codicon-warning" />
                <span className="cad-viewport-explode-measure-message">{EXPLODE_MEASURE_WARNING}</span>
                <Tooltip content="Return the model to its assembled position" position="left">
                    <button className="theia-button secondary cad-viewport-explode-reset" onClick={handleResetExplode}>
                        Reset Explode
                    </button>
                </Tooltip>
            </div>
        </div>
    ) : undefined;

    const designStudy = props.documentStore.document?.designStudy;
    const designStudyBanner = designStudy !== undefined ? <W7xDesignStudyBanner study={designStudy} /> : undefined;
    const scriptAuthoringBanner =
        props.aiScriptAuthoringEnabled && props.activeModelPath?.toLowerCase().endsWith('.py') === true ? (
            <div className="cad-viewport-warning-strip cad-viewport-script-authoring-banner">
                <div className="cad-viewport-warning-header">
                    <span className="codicon codicon-shield" />
                    <span className="cad-viewport-error-message">
                        AI script authoring is on: sandbox preview, no network/workspace; Apply overwrites the script with a backup.
                    </span>
                </div>
            </div>
        ) : undefined;

    const banners =
        designStudyBanner !== undefined ||
        scriptAuthoringBanner !== undefined ||
        errorBanner !== undefined ||
        warningStrip !== undefined ||
        staleBanner !== undefined ||
        explodeMeasureBanner !== undefined ? (
            <div className="cad-viewport-banners">
                {designStudyBanner}
                {scriptAuthoringBanner}
                {errorBanner}
                {warningStrip}
                {staleBanner}
                {explodeMeasureBanner}
            </div>
        ) : undefined;

    const replaceDialog =
        props.replacePrompt !== undefined ? (
            <DocumentReplaceDialog
                prompt={props.replacePrompt}
                onCancel={props.onReplacePromptCancel}
                onDiscard={props.onReplacePromptDiscard}
                onSaveAndContinue={props.onReplacePromptSave}
            />
        ) : undefined;

    const selectionStamp = {
        documentEpoch: props.documentStore.documentEpoch,
        documentRevision: props.documentStore.revision,
        meshGeneration: selectionDetail?.generation ?? 0
    };
    const dimensionHandleView = React.useMemo(() => (explodeFactor > 0 ? { exploded: true } : undefined), [explodeFactor]);
    const editorOccurrenceId = selectionDetail?.occurrenceId;
    const editorTransformedInstance = editorOccurrenceId !== undefined;
    const makeSelectionActionInput = (trigger?: SelectionActionCapture['trigger']): SelectionActionModelInput => {
        const clip =
            props.sectionActive && props.tessData !== undefined
                ? sectionClipFromState({ axis: sectionAxis, flip: sectionFlip, fraction: sectionFraction }, props.tessData.boundingBox)
                : undefined;
        const section: SelectionActionSectionState | undefined = props.sectionActive
            ? {
                  active: true,
                  ...(clip !== undefined
                      ? { acceptsPoint: (point) => isPointRetained(clip, point[0], point[1], point[2]) }
                      : { selectionRetained: false })
              }
            : undefined;
        const modalOpen =
            props.replacePrompt !== undefined ||
            props.sketchSavePromptOpen ||
            props.importBodyDialog !== undefined ||
            props.festimMeshDialog !== undefined ||
            props.festimMeshQualityDialog !== undefined ||
            props.w7xStudyDialog !== undefined ||
            props.w7xShapeStudyDialog !== undefined;
        return {
            hasModel: props.tessData !== undefined || props.documentStore.hasDocument,
            document: props.documentStore.document,
            stamp: selectionStamp,
            trigger: trigger ?? selectionActionCapture?.trigger,
            detail: selectionDetail,
            selection: currentModelSelection,
            visibleSolidIds: props.tessData?.solids.map((solid) => solid.solidId) ?? [],
            hiddenSolidIds: props.hiddenSolidIds,
            ghostSolidIds: props.ghostPreview?.tessData?.solids.map((solid) => solid.solidId) ?? [],
            target: selectionActionCapture?.target,
            anchor: selectionActionCapture?.anchor,
            interactions: {
                sketchActive,
                toolActive:
                    props.featureCreationType !== undefined ||
                    props.dressUpPickMode !== undefined ||
                    props.facePickMode !== undefined ||
                    props.holePickMode === true ||
                    props.curvePickMode === true ||
                    props.booleanToolPickMode === true ||
                    props.connectorPickMode !== undefined ||
                    props.drawingDimensionPickMode !== undefined,
                measureActive,
                popupOpen: openPopover !== undefined || shortcutBar !== undefined,
                shortcutReferenceOpen: false,
                helpOpen: false,
                loading: props.loading,
                featureEditorOpen: props.featureCreationType !== undefined,
                adjustmentActive: dimensionHandleDescriptor !== undefined,
                dragActive: dimensionHandleDragging,
                contextMenuOpen: false,
                modalOpen,
                rebuildPending: false,
                buildStale: props.buildStale
            },
            ...(section !== undefined ? { section } : {}),
            measureTool: activeMeasureTool,
            measureSupported: props.tessData !== undefined,
            measureAcceptsPoint: activeMeasureTool !== 'radius'
        };
    };
    const selectionActionModel =
        selectionActionCapture !== undefined && !selectionBarDismissed
            ? buildSelectionActions(makeSelectionActionInput())
            : {
                  visible: false,
                  selectionKind: 'none' as const,
                  actions: [],
                  primaryActions: [],
                  overflowActions: []
              };
    selectionBarEscapeRef.current = (): boolean => {
        if (!selectionActionModel.visible) {
            return false;
        }
        setSelectionBarDismissed(true);
        return true;
    };
    const dismissSelectionActionBar = (): void => {
        setSelectionBarDismissed(true);
    };
    const activateSelectionAction = (action: SelectionActionDescriptor): void => {
        const freshInput = makeSelectionActionInput(selectionActionCapture?.trigger);
        const recheck = recheckSelectionActionAvailability(action, freshInput);
        if (!recheck.available) {
            if (recheck.reason !== undefined) {
                setSelectionNotice(recheck.reason);
            }
            setSelectionBarDismissed(true);
            return;
        }
        const freshAction = recheck.action ?? action;
        const context = freshAction.creationContext;
        if (freshAction.id === 'fillet' || freshAction.id === 'chamfer') {
            const prefill = featureEditorPrefillFromContext(context);
            if (prefill !== undefined) {
                props.onApplyFeaturePrefill(prefill);
            }
        } else if (freshAction.id === 'sketchOnFace') {
            const prefill = sketchOnFacePrefillFromContext(context);
            if (prefill !== undefined) {
                props.onApplySketchPrefill(prefill);
            }
        } else if (freshAction.id === 'measure') {
            const measureContext = context?.kind === 'measure' ? context : undefined;
            const tool = measureContext?.tool ?? 'distance';
            clearMeasurePendings();
            setMeasureViewNotice(undefined);
            measureToolRef.current = tool;
            setMeasureTool(tool);
            if (measureContext?.point !== undefined && tool !== 'radius') {
                const point: MeasurePoint3D = [measureContext.point[0], measureContext.point[1], measureContext.point[2]];
                measurePendingRef.current = point;
                setMeasurePending(point);
            }
            setMeasureActive(true);
        } else if (freshAction.id === 'fit' || freshAction.id === 'fitSelected') {
            const ids = freshAction.context.targetSolidIds;
            if (ids.length > 0) {
                viewportApi.current.fitSelectedSolids?.(ids);
            } else {
                viewportApi.current.fitView?.();
            }
        } else if (freshAction.id === 'hide') {
            props.onHideSolids(freshAction.context.targetSolidIds);
        } else if (freshAction.id === 'isolate') {
            props.onIsolateSolids(freshAction.context.targetSolidIds);
        }
        setSelectionBarDismissed(true);
    };
    const selectionBarStyle: React.CSSProperties | undefined = (() => {
        const anchor = selectionActionModel.anchor;
        if (anchor === undefined) {
            return undefined;
        }
        const width = containerRef.current?.clientWidth ?? 800;
        const height = Math.max(containerRef.current?.clientHeight ?? 600, 1);
        let x = anchor.kind === 'pointer' ? anchor.pointer.x + 14 : anchor.bounds.right + 8;
        let y = anchor.kind === 'pointer' ? anchor.pointer.y + 14 : anchor.release.y + 8;
        if (x + 300 > width) {
            x = Math.max(8, x - 320);
        }
        if (y + 48 > height) {
            y = Math.max(8, y - 60);
        }
        return { left: `${Math.max(8, x)}px`, top: `${Math.max(8, y)}px` };
    })();
    const renderSelectionMoreMenu = (request: {
        readonly overflowActions: readonly SelectionActionDescriptor[];
        readonly close: () => void;
    }): React.ReactNode =>
        request.overflowActions.map((action) => (
            <button
                key={action.id}
                type="button"
                role="menuitem"
                className="cad-selection-action-overflow-item"
                aria-label={
                    action.enabled ? action.accessibleLabel : `${action.accessibleLabel} — ${action.disabledReason ?? action.tooltip}`
                }
                aria-disabled={action.enabled ? undefined : true}
                disabled={!action.enabled}
                onClick={() => {
                    request.close();
                    activateSelectionAction(action);
                }}
            >
                <span className={`codicon ${action.icon}`} aria-hidden="true" />
                <span>{action.label}</span>
            </button>
        ));
    const selectionActionBar =
        selectionActionModel.visible && selectionActionCapture !== undefined ? (
            <SelectionActionBar
                model={selectionActionModel}
                onActivate={activateSelectionAction}
                onDismiss={dismissSelectionActionBar}
                renderMoreMenu={renderSelectionMoreMenu}
                compact={(containerRef.current?.clientWidth ?? 800) < 520}
                style={selectionBarStyle}
            />
        ) : undefined;

    const recoveryDraftList = (
        <RecoveryDraftList
            drafts={props.recoveryDrafts}
            invalidCount={props.recoveryInvalidCount}
            status={props.recoveryStatus}
            busy={props.recoveryBusy}
            onOpen={props.onOpenRecoveryDraft}
            onDiscard={props.onDiscardRecoveryDraft}
            onLater={props.onLaterRecoveryDraft}
            onClear={props.onRequestClearRecoveryDrafts}
        />
    );
    const recoveryDialog = props.recoveryDialogOpen ? (
        <NukeDialog
            title="Recover CAD drafts"
            className="cad-recovery-drafts-dialog"
            onClose={props.onCloseRecoveryDrafts}
            footer={
                <button type="button" className="theia-button secondary" onClick={props.onCloseRecoveryDrafts}>
                    Close
                </button>
            }
        >
            {props.recoveryDrafts.length > 0 || props.recoveryInvalidCount > 0 ? (
                recoveryDraftList
            ) : (
                <p>No local recovery copies are available for this workspace.</p>
            )}
            <p className="cad-recovery-scope-note">
                Recovery copies stay on this device/browser profile for this workspace. Source files are never changed automatically.
            </p>
        </NukeDialog>
    ) : undefined;
    const recoveryPurgeDialog =
        props.recoveryPurgePrompt !== undefined ? (
            <RecoveryPurgeDialog
                storedDraftCount={props.recoveryPurgePrompt.storedDraftCount}
                busy={props.recoveryPurgeBusy}
                onDelete={props.onRecoveryPurgeDelete}
                onKeep={props.onRecoveryPurgeKeep}
            />
        ) : undefined;
    const recoveryDiscardDialog =
        props.recoveryConfirmDiscard !== undefined ? (
            <NukeDialog
                title="Discard recovery copy?"
                className="cad-recovery-confirm-dialog"
                onClose={props.onCancelRecoveryConfirmation}
                footer={
                    <>
                        <button
                            type="button"
                            className="theia-button secondary"
                            disabled={props.recoveryBusy}
                            onClick={props.onConfirmDiscardRecoveryDraft}
                        >
                            Discard copy
                        </button>
                        <button
                            type="button"
                            className="theia-button"
                            data-nuke-dialog-initial-focus
                            disabled={props.recoveryBusy}
                            onClick={props.onCancelRecoveryConfirmation}
                        >
                            Cancel
                        </button>
                    </>
                }
            >
                <p>
                    Permanently delete the local recovery copy “{props.recoveryConfirmDiscard.draftName}” for this workspace? The source
                    file is not deleted.
                </p>
            </NukeDialog>
        ) : undefined;
    const recoveryClearDialog = props.recoveryConfirmClear ? (
        <NukeDialog
            title="Clear recovery copies?"
            className="cad-recovery-confirm-dialog"
            onClose={props.onCancelRecoveryConfirmation}
            footer={
                <>
                    <button
                        type="button"
                        className="theia-button secondary"
                        disabled={props.recoveryBusy}
                        onClick={props.onConfirmClearRecoveryDrafts}
                    >
                        Clear copies
                    </button>
                    <button
                        type="button"
                        className="theia-button"
                        data-nuke-dialog-initial-focus
                        disabled={props.recoveryBusy}
                        onClick={props.onCancelRecoveryConfirmation}
                    >
                        Cancel
                    </button>
                </>
            }
        >
            <p>Permanently delete all local recovery copies for this workspace? Source files are not deleted.</p>
        </NukeDialog>
    ) : undefined;
    const recoveryDialogs = (
        <>
            {recoveryDialog}
            {recoveryPurgeDialog}
            {recoveryDiscardDialog}
            {recoveryClearDialog}
        </>
    );

    // Keep recent rows reachable until a model is accepted. Other loads retain the full overlay.
    const openingRecent = props.openingRecentUri !== undefined && !props.documentStore.hasDocument;
    if (props.loading && props.tessData === undefined && !openingRecent) {
        return (
            <div ref={containerRef} tabIndex={-1} className="cad-viewport loading">
                {banners}
                <NukeLoadingOverlay message={props.loadingMessage} subMessage="This may take a moment for large models" />
                {replaceDialog}
                {recoveryDialogs}
            </div>
        );
    }

    const documentEmpty = props.tessData === undefined && props.documentStore.hasDocument && !props.loading && !sketchActive;
    const noDocument = props.tessData === undefined && !props.documentStore.hasDocument;
    // New Sketch can create the document before the viewport controller's lazy
    // chunk has loaded. Show progress instead of a dead-looking empty document;
    // the datum picker mounts as soon as the controller publishes.
    const setupPending = props.sketchSetupVisible && controller === undefined;
    const setupPendingOverlay = setupPending ? (
        <NukeLoadingOverlay message="Preparing sketch tools..." subMessage="Loading the sketch editor" />
    ) : undefined;

    const sketchOverlay = controller !== undefined && (
        <CadSketchOverlay
            controller={controller}
            documentStore={props.documentStore}
            onStartGuide={guideStep === 'offer' ? () => setGuideEpoch(documentEpoch) : undefined}
            onDismissGuide={guided ? dismissGuide : undefined}
            messageService={props.messageService}
            setupVisible={props.sketchSetupVisible}
            featureCreationType={props.featureCreationType}
            featureCreationBodyId={props.featureCreationBodyId}
            featureEditorPrefill={props.featureEditorPrefill}
            editFeature={editFeature}
            facePickMode={props.facePickMode}
            dressUpPickMode={props.dressUpPickMode}
            holePickMode={props.holePickMode}
            shortcutBar={shortcutBar}
            navigationStyle={props.navigationStyle}
            repeatTarget={props.repeatTarget}
            onClearCommandHistory={props.onClearCommandHistory}
            sketchAutoDimension={props.sketchAutoDimension}
            lengthDecimals={props.lengthDecimals}
            angleDecimals={props.angleDecimals}
            ribbonLabels={props.ribbonLabels}
            ribbonPins={props.ribbonPins}
            onToggleRibbonPin={props.onToggleRibbonPin}
            getNukeAiActions={props.getNukeAiActions}
            onExecuteContextAction={props.onExecuteContextAction}
            askAiActions={props.askAiActions}
            onExecuteAskAi={props.onExecuteAskAi}
            templates={props.templates}
            onEnterSketch={props.onEnterSketch}
            onEnterSketchDraft={props.onEnterSketchDraft}
            onExitSketch={props.onExitSketch}
            onStartFeatureCreation={props.onStartFeatureCreation}
            onAddFeature={props.onAddFeature}
            onEditFeature={props.onEditFeature}
            onEditSketch={props.onEditSketch}
            sketchEditing={props.sketchEditing}
            onStartSketchSetup={props.onStartSketchSetup}
            onExportPython={props.onExportPython}
            onImportCad={props.onImportCad}
            onImportCadBody={props.onImportCadBody}
            onCreateW7xGenerator={props.onCreateW7xGenerator}
            onCreateW7xCoilStudy={props.onCreateW7xCoilStudy}
            onCreateW7xShapeStudy={props.onCreateW7xShapeStudy}
            onOpenFeatureTree={props.onOpenFeatureTree}
            onOpenModelOutline={props.onOpenModelOutline}
            onNewDocument={props.onNewDocument}
            onSaveDocument={props.onSaveDocument}
            onRebuildDocument={props.onRebuildDocument}
            onCancelFeatureCreation={props.onCancelFeatureCreation}
            onStartFacePick={props.onStartFacePick}
            onStartExternalGeometryPick={props.onStartExternalGeometryPick}
            onCancelFacePick={props.onFacePickCancel}
            onStartDressUpPick={props.onStartDressUpPick}
            onDressUpPickCancel={props.onDressUpPickCancel}
            onStartHolePick={props.onStartHolePick}
            onHolePickCancel={props.onHolePickCancel}
            curvePickMode={props.curvePickMode}
            onStartCurvePick={props.onStartCurvePick}
            onCurvePickCancel={props.onCurvePickCancel}
            booleanToolPickMode={props.booleanToolPickMode}
            onStartBooleanToolPick={props.onStartBooleanToolPick}
            onBooleanToolPickCancel={props.onBooleanToolPickCancel}
            onPreviewChange={props.onPreviewChange}
            tessData={props.tessData}
            meshGeneration={props.meshGeneration}
            transformedInstance={editorTransformedInstance}
            occurrenceId={editorOccurrenceId}
            dimensionHandleView={dimensionHandleView}
            onDimensionHandleChange={handleDimensionHandleChange}
            onDimensionHandleDraggingChange={handleDimensionHandleDraggingChange}
            measureActive={measureActive}
            measureCount={modeMeasurements.length}
            measureListOpen={measureListOpen}
            onToggleMeasure={handleToggleMeasure}
            onToggleMeasureList={handleToggleMeasureList}
            importDialogOpen={props.importBodyDialog !== undefined}
            w7xStudyDialogOpen={props.w7xStudyDialog !== undefined}
            w7xShapeStudyDialogOpen={props.w7xShapeStudyDialog !== undefined}
            onCloseShortcutBar={closeShortcutBar}
        />
    );

    const templatePicker = props.templatePickerOpen ? (
        <DocumentTemplatePicker
            templates={props.templates}
            componentTemplates={props.componentTemplates}
            samples={props.samples}
            onSelect={(id) => {
                props.onCreateDocument(id);
                setShortcutBar(undefined);
            }}
            onCreateComponentTemplate={(id) => {
                props.onCreateComponentTemplate(id);
                setShortcutBar(undefined);
            }}
            onSelectSample={(id) => {
                props.onSelectSample(id);
                setShortcutBar(undefined);
            }}
            onDownloadSample={(id) => {
                props.onDownloadSample(id);
                setShortcutBar(undefined);
            }}
            onCancel={props.onCancelTemplatePicker}
        />
    ) : undefined;

    const sketchSavePrompt =
        props.sketchSavePromptOpen && props.documentStore.hasDocument ? (
            <SketchSavePrompt
                guided={guideStep === 'save'}
                onSave={props.onSketchSavePromptSave}
                onNotNow={props.onSketchSavePromptNotNow}
            />
        ) : undefined;

    const guideCard =
        guided && !sketchActive && !sketchSavePrompt && !props.featureCreationType && !props.loading && !errorBanner ? (
            <FirstSolidDocument
                step={guideStep}
                store={props.documentStore}
                onDismiss={dismissGuide}
                onSave={props.onSaveDocument}
                onRebuild={props.onRebuildDocument}
                onEditSketch={props.onEditSketch}
                onPad={() => props.onStartFeatureCreation('pad')}
            />
        ) : undefined;

    const importBodyDialog =
        props.importBodyDialog !== undefined ? (
            <ImportBodyDialog
                key={`${props.importBodyDialog.sourcePath}:${props.importBodyDialog.inspection.sourceHash ?? ''}`}
                inspection={props.importBodyDialog.inspection}
                sourceLabel={props.importBodyDialog.sourceLabel}
                documentUnits={props.importBodyDialog.documentUnits}
                busy={props.importBodyBusy}
                onConfirm={props.onImportBodyConfirm}
                onCancel={props.onCancelImportBody}
            />
        ) : undefined;

    const festimMeshOptionsDialog =
        props.festimMeshDialog !== undefined ? (
            <FestimMeshOptionsDialog
                key={`${props.festimMeshDialog.volumes.map((volume) => volume.selector).join('|')}:${props.festimMeshDialog.documentUnits ?? ''}`}
                volumes={props.festimMeshDialog.volumes}
                documentUnits={props.festimMeshDialog.documentUnits}
                initial={props.festimMeshDialog.initial}
                busy={props.festimMeshBusy}
                onMesh={props.onFestimMeshOptions}
                onCancel={props.onCancelFestimMeshOptions}
            />
        ) : undefined;

    const festimMeshQualityDialog =
        props.festimMeshQualityDialog !== undefined ? (
            <FestimMeshQualityDialog
                assessment={props.festimMeshQualityDialog.assessment}
                warnings={props.festimMeshQualityDialog.warnings}
                documentUnits={props.festimMeshQualityDialog.documentUnits}
                busy={props.festimMeshBusy}
                onHandoff={props.onFestimMeshHandoff}
                onBack={props.onFestimMeshQualityBack}
                onCancel={props.onCancelFestimMeshQuality}
            />
        ) : undefined;

    const w7xStudyDialog =
        props.w7xStudyDialog !== undefined ? (
            <W7xStudyDialog
                key={`${props.w7xStudyDialog.sourcePath}:${props.w7xStudyDialog.sourceHash}`}
                sourceLabel={props.w7xStudyDialog.sourceLabel}
                reports={props.w7xStudyDialog.reports}
                busy={props.w7xStudyBusy}
                onConfirm={props.onW7xStudyConfirm}
                onCancel={props.onCancelW7xStudy}
            />
        ) : undefined;

    const w7xShapeStudyDialog =
        props.w7xShapeStudyDialog !== undefined ? (
            <W7xShapeStudyDialog
                key={props.w7xShapeStudyDialog.targetUri.toString()}
                busy={props.w7xShapeStudyBusy}
                onConfirm={props.onW7xShapeStudyConfirm}
                onCancel={props.onCancelW7xShapeStudy}
            />
        ) : undefined;

    const activeShading = SHADING_MODES.find((mode) => mode.id === shadingMode) ?? SHADING_MODES[0];
    const sectionLabel = sectionStatusLabel({ axis: sectionAxis, flip: sectionFlip, fraction: sectionFraction });
    const measureHint = !measureActive
        ? undefined
        : activeMeasureTool === 'radius'
          ? 'Measure: click a circular edge (Enter/Esc ends the tool)'
          : activeMeasureTool === 'angle'
            ? measurePending === undefined
                ? 'Measure: click the first point'
                : measureVertex === undefined
                  ? 'Measure: click the vertex (point B)'
                  : 'Measure: click the third point (Enter/Esc ends the tool)'
            : measurePending === undefined
              ? 'Measure: click the first point'
              : 'Measure: click the second point (Enter/Esc ends the tool)';
    const selectionOwnerBodyId =
        selectionDetail !== undefined
            ? props.tessData?.solids.find((solid) => solid.solidId === selectionDetail.solidId)?.bodyId
            : undefined;
    const selectionOwnerBody =
        selectionOwnerBodyId !== undefined
            ? props.documentStore.document?.bodies.find((body) => body.id === selectionOwnerBodyId)
            : undefined;
    const selectionDetailText =
        selectionDetail !== undefined
            ? selectionDetailStatusLabel(selectionDetail, selectionOwnerBody?.name ?? selectionOwnerBodyId)
            : undefined;
    const selectionModeHint =
        selectionFilter === 'auto'
            ? undefined
            : selectionFilter === 'body'
              ? 'Body select: click a body · Ctrl/Cmd adds · box selects'
              : `${selectionFilter[0].toUpperCase()}${selectionFilter.slice(1)} select: single pick · box selection off`;
    const statusHints = [
        measureViewNotice,
        selectionFilter === 'auto' ? undefined : selectionDetailText,
        selectionModeHint,
        selectionNotice,
        shadingMode === 'edgesOnly' ? 'Edges-only: face/solid picking disabled' : undefined,
        props.sectionActive ? `Section: ${sectionLabel} — Esc to exit` : undefined,
        props.ghostPreview ? `Candidate preview: ${props.ghostPreview.changedSolidIds.length} changed solid(s)` : undefined,
        explodeFactor > 0 ? `Explode ${Math.round(explodeFactor * 100)}% — F to refit` : undefined,
        measureActive && activeMeasureTool !== 'radius' && shadingMode === 'edgesOnly' && measureMode === 'model3d'
            ? 'Measure: point picking disabled by edges-only shading'
            : undefined,
        measureHint
    ].filter((hint): hint is string => hint !== undefined);

    const navCluster =
        props.tessData !== undefined && !sketchActive && !props.loading ? (
            <>
                <ViewerNavBar ref={navRef} onAction={handleViewerNavAction}>
                    <Tooltip
                        content={`Selection filter: ${selectionFilter[0].toUpperCase()}${selectionFilter.slice(1)} — choose what clicks pick`}
                        position="left"
                    >
                        <button
                            className={`theia-button secondary cad-viewport-nav-button cad-viewport-select-trigger ${selectionFilter !== 'auto' ? 'active' : ''}`}
                            aria-label={`Selection filter: ${selectionFilter[0].toUpperCase()}${selectionFilter.slice(1)}`}
                            aria-haspopup="menu"
                            aria-expanded={openPopover === 'select'}
                            onClick={() => setOpenPopover(openPopover === 'select' ? undefined : 'select')}
                        >
                            <span className="codicon codicon-target" aria-hidden="true" />
                            <span className="cad-viewport-select-label">
                                {selectionFilter[0].toUpperCase()}
                                {selectionFilter.slice(1)}
                            </span>
                        </button>
                    </Tooltip>
                    <span className="cad-viewport-nav-divider" />
                    <Tooltip content={`Shading: ${activeShading.label}`} position="left">
                        <button
                            className={`theia-button secondary cad-viewport-nav-button ${shadingMode !== 'shaded' ? 'active' : ''}`}
                            onClick={() => setOpenPopover(openPopover === 'shading' ? undefined : 'shading')}
                        >
                            <span className={`codicon ${activeShading.icon}`} />
                        </button>
                    </Tooltip>
                    <span className="cad-viewport-nav-divider" />
                    <Tooltip content="Section view" position="left">
                        <button
                            className={`theia-button secondary cad-viewport-nav-button ${props.sectionActive ? 'active' : ''}`}
                            onClick={handleToggleSection}
                        >
                            <span className="codicon codicon-nuke-cad-section" />
                        </button>
                    </Tooltip>
                    <span className="cad-viewport-nav-divider" />
                    <div className="cad-viewport-explode">
                        <Tooltip content="Choose explode direction" position="left">
                            <button
                                className="theia-button secondary cad-viewport-nav-button cad-viewport-explode-label"
                                aria-label={`Explode direction: ${explodeDirectionLabel(explodeDirection)}`}
                                aria-expanded={openPopover === 'explode'}
                                onClick={() => setOpenPopover(openPopover === 'explode' ? undefined : 'explode')}
                            >
                                Explode{explodeDirection ? ' ' + explodeDirectionLabel(explodeDirection) : ''}
                                <span className="codicon codicon-chevron-down" aria-hidden="true" />
                            </button>
                        </Tooltip>
                        <Tooltip content="Spread bodies apart in the viewport. Press F to refit." position="left">
                            <input
                                type="range"
                                min={0}
                                max={100}
                                step={1}
                                aria-label="Explode"
                                value={Math.round(explodeFactor * 100)}
                                onChange={(event) => changeExplodeFactor(Number(event.target.value) / 100)}
                            />
                        </Tooltip>
                        <span className="cad-viewport-explode-value">{Math.round(explodeFactor * 100)}%</span>
                    </div>
                </ViewerNavBar>
                {openPopover === 'explode' && (
                    <ExplodeDirectionPicker direction={explodeDirection} onChoose={changeExplodeDirection} onClose={handleClosePopover} />
                )}
                {openPopover === 'select' && (
                    <div
                        className="cad-viewport-popover cad-viewport-nav-popover cad-viewport-select-popover"
                        role="menu"
                        aria-label="Selection filter"
                    >
                        {SELECTION_FILTER_MODES.map((mode) => {
                            const availability = selectionModeAvailability(mode, { hasVertexData: hasVertexSelectionData });
                            const label = `${mode[0].toUpperCase()}${mode.slice(1)}`;
                            const active = mode === selectionFilter;
                            const reason = availability.available ? undefined : (availability.reason ?? 'Unavailable');
                            return (
                                <Tooltip key={mode} content={reason ?? `${label} selection`} position="left">
                                    <button
                                        className={`cad-viewport-shading-item cad-viewport-select-item${active ? ' active' : ''}`}
                                        role="menuitemradio"
                                        aria-checked={active}
                                        aria-label={reason !== undefined ? `${label} — ${reason}` : `Select ${label}`}
                                        disabled={!availability.available}
                                        aria-disabled={!availability.available}
                                        onClick={() => {
                                            if (!availability.available) {
                                                return;
                                            }
                                            changeSelectionFilter(mode);
                                            setOpenPopover(undefined);
                                        }}
                                    >
                                        <span
                                            className={`codicon codicon-check cad-viewport-select-check${active ? '' : ' hidden'}`}
                                            aria-hidden="true"
                                        />
                                        <span className="cad-viewport-shading-label">{label}</span>
                                        {reason !== undefined && <span className="cad-viewport-select-reason">{reason}</span>}
                                    </button>
                                </Tooltip>
                            );
                        })}
                        {selectionFilter !== 'auto' && (
                            <div className="cad-viewport-select-reset">
                                <button
                                    className="theia-button secondary cad-viewport-select-reset-button"
                                    onClick={() => {
                                        changeSelectionFilter('auto');
                                        setOpenPopover(undefined);
                                    }}
                                >
                                    Reset to Auto
                                </button>
                            </div>
                        )}
                    </div>
                )}
                {openPopover === 'shading' && (
                    <div className="cad-viewport-popover cad-viewport-nav-popover">
                        {SHADING_MODES.map((mode) => (
                            <Tooltip
                                key={mode.id}
                                content={mode.id === 'edgesOnly' ? `${mode.label} (face picking disabled)` : mode.label}
                                position="left"
                            >
                                <button
                                    className={`cad-viewport-shading-item${mode.id === shadingMode ? ' active' : ''}`}
                                    onClick={() => {
                                        setShadingMode(mode.id);
                                        viewportApi.current.setShading?.(mode.id);
                                        setOpenPopover(undefined);
                                    }}
                                >
                                    <span className={`codicon ${mode.icon}`} />
                                    <span className="cad-viewport-shading-label">{mode.label}</span>
                                    {mode.id === shadingMode && <span className="codicon codicon-check" />}
                                </button>
                            </Tooltip>
                        ))}
                        {shadingMode === 'xray' && (
                            <label className="cad-viewport-ghost-row">
                                Ghost
                                <input
                                    type="range"
                                    min={GHOST_OPACITY_MIN}
                                    max={GHOST_OPACITY_MAX}
                                    step={GHOST_OPACITY_STEP}
                                    value={ghostOpacity}
                                    onChange={(event) => {
                                        const value = Number(event.target.value);
                                        setGhostOpacity(value);
                                        viewportApi.current.setGhostOpacity?.(value);
                                    }}
                                />
                                <span>{Math.round(ghostOpacity * 100)}%</span>
                            </label>
                        )}
                    </div>
                )}
                {openPopover === 'section' && (
                    <div className="cad-viewport-popover cad-viewport-section-popover">
                        <div className="cad-viewport-section-row">
                            {SECTION_AXES.map((axis) => (
                                <Tooltip key={axis.id} content={`${axis.label} axis`} position="left">
                                    <button
                                        className={`cad-viewport-section-axis${axis.id === sectionAxis ? ' active' : ''}`}
                                        onClick={() => setSectionAxis(axis.id)}
                                    >
                                        {axis.label}
                                    </button>
                                </Tooltip>
                            ))}
                            <Tooltip content="Keep the other half" position="top">
                                <button
                                    className={`cad-viewport-section-flip${sectionFlip ? ' active' : ''}`}
                                    onClick={() => setSectionFlip(!sectionFlip)}
                                >
                                    Flip
                                </button>
                            </Tooltip>
                        </div>
                        <label className="cad-viewport-section-slider-row">
                            Offset
                            <input
                                type="range"
                                min={0}
                                max={100}
                                step={1}
                                value={Math.round(sectionFraction * 100)}
                                onChange={(event) => setSectionFraction(clampSectionFraction(Number(event.target.value) / 100))}
                            />
                            <span>{Math.round(sectionFraction * 100)}%</span>
                        </label>
                    </div>
                )}
                {statusHints.length > 0 && (
                    <div
                        className="cad-viewport-shading-hint nuke-viewer-status-line"
                        style={navWidth > 0 ? { maxWidth: `calc(100% - ${navWidth + 40}px)` } : undefined}
                    >
                        <span className="codicon codicon-info" />
                        <span className="cad-viewport-shading-hint-text">{statusHints.join(' · ')}</span>
                    </div>
                )}
            </>
        ) : undefined;

    const chromeVisible = props.tessData !== undefined && !sketchActive && !props.loading;

    const viewCube = chromeVisible ? (
        <ViewCube
            ref={(handle) => {
                viewCubeRef.current = handle;
            }}
            onSnap={(direction) => viewportApi.current.snapView?.(direction)}
        />
    ) : undefined;

    const viewBadge = chromeVisible ? <ViewBadge text={`${viewName} view`} /> : undefined;

    const measureListPopover = measureListOpen ? (
        <MeasureListPopover
            className={measureMode === 'sketch' ? 'cad-sketch-measure-popover' : 'cad-viewport-measure-popover'}
            measurements={modeMeasurements}
            tool={activeMeasureTool}
            showToolSelector={measureMode === 'model3d'}
            lengthDecimals={props.lengthDecimals}
            angleDecimals={props.angleDecimals}
            pinnedIds={new Set((props.documentStore.document?.measurements ?? []).map((saved) => saved.id))}
            canPin={measureMode === 'model3d' && props.documentStore.hasDocument}
            explodeDirection={explodeDirection}
            captures={measureCaptures}
            explodeFactor={explodeFactor}
            showExplodeWarning={isExplodedFactor(explodeFactor)}
            onResetExplode={handleResetExplode}
            onToolChange={handleMeasureToolChange}
            onPin={handleMeasurePin}
            onUnpin={handleMeasureUnpin}
            onDelete={handleMeasureDelete}
            onClear={handleMeasureClear}
            onClose={() => setMeasureListOpen(false)}
        />
    ) : undefined;

    if (sketchActive) {
        return (
            <div ref={containerRef} tabIndex={-1} className="cad-viewport empty">
                {banners}
                {props.sketchEntering && <NukeLoadingOverlay message="Starting sketch solver..." />}
                {sketchOverlay}
                {templatePicker}
                {sketchSavePrompt}
                {replaceDialog}
                {recoveryDialogs}
                {importBodyDialog}
                {festimMeshOptionsDialog}
                {festimMeshQualityDialog}
                {w7xStudyDialog}
                {w7xShapeStudyDialog}
                {measureListPopover}
            </div>
        );
    }

    if (noDocument) {
        return (
            <div ref={containerRef} tabIndex={-1} className="cad-viewport empty">
                {banners}
                {setupPendingOverlay}
                <LoadingAnimations />
                <div className="cad-viewport-empty-wrapper">
                    <StartModelLauncher
                        variant="cad-viewport-welcome"
                        eyebrow="CAD viewport"
                        message="Create a new document, open an existing model, or import CAD geometry."
                        hint="Supported formats: .py, .step, .stp, .brep, .nuke-cad"
                        primaryLabel="New Document"
                        primaryDescription="Start blank, choose a component, or explore an example"
                        primaryIcon="new-file"
                        onPrimary={props.onNewDocument}
                        onOpenModel={props.onOpenModel}
                        onImportCad={props.onImportCad}
                        onImportCadBody={props.onImportCadBody}
                        recentModels={props.recentModels}
                        openingRecentUri={props.openingRecentUri}
                        recentOpenError={props.recentOpenError}
                        onOpenRecentModel={props.onOpenRecentModel}
                        onRemoveRecentModel={props.onRemoveRecentModel}
                        onClearRecentModels={props.onClearRecentModels}
                        recoveryDrafts={props.recoveryDrafts}
                        recoveryInvalidCount={props.recoveryInvalidCount}
                        recoveryStatus={props.recoveryStatus}
                        recoveryBusy={props.recoveryBusy}
                        recoveryHidden={props.recoveryWelcomeHidden}
                        onLaterRecoveryDraft={props.onLaterRecoveryDraft}
                        onOpenRecoveryDraft={props.onOpenRecoveryDraft}
                        onDiscardRecoveryDraft={props.onDiscardRecoveryDraft}
                        onClearRecoveryDrafts={props.onRequestClearRecoveryDrafts}
                    />
                </div>
                {sketchOverlay}
                {templatePicker}
                {sketchSavePrompt}
                {replaceDialog}
                {recoveryDialogs}
                {importBodyDialog}
                {festimMeshOptionsDialog}
                {festimMeshQualityDialog}
                {w7xStudyDialog}
                {w7xShapeStudyDialog}
            </div>
        );
    }

    if (documentEmpty) {
        return (
            <div ref={containerRef} tabIndex={-1} className="cad-viewport empty">
                {banners}
                {setupPendingOverlay}
                {props.loading && <NukeLoadingOverlay message={props.loadingMessage} />}
                {guideCard}
                {!failures && (!guided || guideStep === 'pending') && (
                    <div className="cad-viewport-empty-wrapper">
                        <StartModelLauncher
                            variant="cad-viewport-document-empty"
                            eyebrow="New document"
                            message="Sketch a profile, open an existing model, or import CAD geometry."
                            hint="Sketches start on a datum plane or a planar face."
                            primaryLabel="Create Sketch"
                            primaryDescription="Start on a datum plane or a planar face"
                            primaryIcon="nuke-cad-sketch"
                            onPrimary={props.onStartSketchSetup}
                            onOpenModel={props.onOpenModel}
                            onImportCad={props.onImportCad}
                            onImportCadBody={props.onImportCadBody}
                            recoveryDrafts={props.recoveryDrafts}
                            recoveryInvalidCount={props.recoveryInvalidCount}
                            recoveryStatus={props.recoveryStatus}
                            recoveryBusy={props.recoveryBusy}
                            recoveryHidden={props.recoveryWelcomeHidden}
                            onLaterRecoveryDraft={props.onLaterRecoveryDraft}
                            onOpenRecoveryDraft={props.onOpenRecoveryDraft}
                            onDiscardRecoveryDraft={props.onDiscardRecoveryDraft}
                            onClearRecoveryDrafts={props.onRequestClearRecoveryDrafts}
                        />
                    </div>
                )}
                {sketchOverlay}
                {templatePicker}
                {sketchSavePrompt}
                {replaceDialog}
                {recoveryDialogs}
                {importBodyDialog}
                {festimMeshOptionsDialog}
                {festimMeshQualityDialog}
                {w7xStudyDialog}
                {w7xShapeStudyDialog}
            </div>
        );
    }

    return (
        <div ref={containerRef} tabIndex={-1} className="cad-viewport">
            {banners}
            {props.loading && <NukeLoadingOverlay message={props.loadingMessage} />}
            {setupPendingOverlay}
            {navCluster}
            {selectionActionBar}
            {props.isolationStatus.active && (
                <Tooltip content="Restore the hidden set from before isolation" position="left">
                    <button
                        type="button"
                        className="theia-button secondary cad-viewport-isolation-status"
                        aria-label={props.isolationStatus.actionLabel}
                        onClick={props.onExitIsolation}
                    >
                        <span className="codicon codicon-filter" aria-hidden="true" />
                        <span>{props.isolationStatus.statusText}</span>
                    </button>
                </Tooltip>
            )}
            {guideCard}
            {viewCube}
            {viewBadge}
            {measureListPopover}
            {sketchOverlay}
            {templatePicker}
            {sketchSavePrompt}
            {replaceDialog}
            {recoveryDialogs}
            {importBodyDialog}
            {festimMeshOptionsDialog}
            {festimMeshQualityDialog}
            {w7xStudyDialog}
            {w7xShapeStudyDialog}
            {props.connectorPickMode !== undefined && (
                <div className="cad-sketch-face-pick-banner">
                    <span>
                        Connector pick (mate side {props.connectorPickMode}): click a part face to pick its nearest connector — right-click
                        or Escape cancels
                    </span>
                    <button className="theia-button secondary" onClick={props.onConnectorPickCancel}>
                        Cancel
                    </button>
                </div>
            )}
            {props.drawingDimensionPickMode !== undefined && (
                <div className="cad-sketch-face-pick-banner">
                    <span className="codicon codicon-target" />
                    <span>
                        Dimension {props.drawingDimensionPickMode.kind}: click{' '}
                        {drawingDimensionTargetsNeeded(props.drawingDimensionPickMode.kind) === 2 ? 'two edges' : 'an edge'} (
                        {props.drawingDimensionPickMode.picked}/{drawingDimensionTargetsNeeded(props.drawingDimensionPickMode.kind)}) —
                        right-click or Escape cancels
                    </span>
                    <button className="theia-button secondary" onClick={props.onDrawingDimensionEdgePickCancel}>
                        Cancel
                    </button>
                </div>
            )}
            {props.documentStore.hasDocument && !sketchActive && (
                <AssemblyInstanceList
                    key={documentEpoch}
                    collapsed={assemblyPanel?.epoch === documentEpoch ? assemblyPanel.collapsed : undefined}
                    onCollapseChange={(collapsed) => setAssemblyPanel({ epoch: documentEpoch, collapsed })}
                    assembly={props.documentStore.document !== undefined ? getAssemblySection(props.documentStore.document) : undefined}
                    onGround={props.onGroundInstance}
                    onSelect={props.onSelectInstance}
                    onDelete={props.onDeleteInstance}
                    onRename={props.onRenameInstance}
                    onAddInstance={props.onAddInstance}
                    onAddMate={props.onOpenMateDialog}
                />
            )}
            {props.mateDialogOpen && <AssemblyMateDialog {...props} />}
            {props.appearanceTarget !== undefined && <BodyAppearanceDialogHost {...props} />}
        </div>
    );
}

/** Adapter: feed the per-body Appearance dialog from the document store. */
function BodyAppearanceDialogHost(props: CadViewportComponentProps): React.ReactElement | null {
    const target = props.appearanceTarget;
    if (target === undefined) {
        return null;
    }
    const appearance = props.documentStore.document?.bodies.find((body) => body.id === target.bodyId)?.appearance;
    return (
        <BodyAppearanceDialog
            key={target.bodyId}
            target={target}
            appearance={appearance}
            defaultColor={props.appearanceThemeColor}
            presets={props.appearancePresets}
            selectionBodyIds={props.appearanceSelectionBodyIds}
            onApply={(next) => props.onApplyAppearance(target.bodyId, next)}
            onApplyToBodies={props.onApplyAppearanceToBodies}
            onRemove={() => props.onRemoveAppearance(target.bodyId)}
            onRemoveFromBodies={props.onRemoveAppearanceFromBodies}
            onSavePreset={props.onSaveAppearancePreset}
            onDeletePreset={props.onDeleteAppearancePreset}
            onClose={props.onCloseAppearance}
        />
    );
}

/** Adapter: feed the mate dialog from the document store's assembly section. */
function AssemblyMateDialog(props: CadViewportComponentProps): React.ReactElement | null {
    const assembly = props.documentStore.document !== undefined ? getAssemblySection(props.documentStore.document) : undefined;
    if (assembly === undefined) {
        return null;
    }
    return (
        <MateDialog
            instances={assembly.instances}
            connectors={assembly.connectors}
            pickedConnectorA={props.mateConnectorA}
            pickedConnectorB={props.mateConnectorB}
            onPickConnector={props.onStartConnectorPick}
            previewEnabled={props.matePreviewEnabled}
            onPreviewChange={props.onMatePreviewChange}
            onSubmit={props.onMateSubmit}
            onClose={props.onCloseMateDialog}
        />
    );
}

interface MeasureListPopoverProps {
    readonly className: string;
    readonly measurements: readonly Measurement[];
    /** Active capture tool (distance/angle/radius); sketch mode is distance. */
    readonly tool: MeasureToolMode;
    /** Show the mode selector row (model3d popover only). */
    readonly showToolSelector: boolean;
    /** Display precision for distance/radius rows. */
    readonly lengthDecimals: number;
    /** Display precision for angle rows. */
    readonly angleDecimals: number;
    /** Saved-measurement ids from the document block; rows in this set render pinned. */
    readonly pinnedIds: ReadonlySet<string>;
    /** Pin buttons render only for pinnable rows (model3d documents only). */
    readonly canPin: boolean;
    /** Viewport-only capture factors (measurement id → explode factor at capture). */
    readonly captures: ExplodeCaptureFactors;
    readonly explodeDirection: ExplodeDirection;
    /** Current normalized explode factor. */
    readonly explodeFactor: number;
    /** Show the exploded-position warning and its reset action in the panel. */
    readonly showExplodeWarning: boolean;
    readonly onResetExplode: () => void;
    readonly onToolChange: (tool: MeasureToolMode) => void;
    readonly onPin: (id: string) => void;
    readonly onUnpin: (id: string) => void;
    readonly onDelete: (id: string) => void;
    readonly onClear: () => void;
    readonly onClose: () => void;
}

/**
 * Retag an overlay measurement to a new id, preserving its derived fields.
 *
 * Pinning mints a store id for the saved entry; the ephemeral copy takes it
 * so pin state tracks by one id across rebuilds.
 */
function retagMeasurement(measurement: Measurement, id: string): Measurement {
    if (isMeasureAngle(measurement)) {
        return createMeasureAngle(id, measurement.kind, measurement.a, measurement.b, measurement.c);
    }
    if (isMeasureRadius(measurement)) {
        return createMeasureRadius(id, measurement.center, measurement.radius);
    }
    return createMeasureSegment(id, measurement.kind, measurement.a, measurement.b);
}

const MEASURE_HEADER_TARGET = headerRegionTarget('.cad-measure-header');

const MEASURE_MODE_LABELS: readonly { id: MeasureToolMode; label: string }[] = [
    { id: 'distance', label: 'Distance' },
    { id: 'angle', label: 'Angle' },
    { id: 'radius', label: 'Radius' }
];

function MeasureListPopover(props: MeasureListPopoverProps): React.ReactElement {
    const drag = useDraggablePanel({ canDrag: MEASURE_HEADER_TARGET, canResetFrom: MEASURE_HEADER_TARGET });
    const modeHint =
        props.tool === 'radius'
            ? 'Click a circular edge in the viewport to measure its radius.'
            : props.tool === 'angle'
              ? 'Click three points (A, vertex B, C) in the viewport to measure the angle at B.'
              : 'Click two points to measure a distance.';
    return (
        <div className={props.className} ref={drag.panelRef} style={drag.style}>
            <div className="cad-measure-header" {...drag.handleProps}>
                <span className="cad-measure-title">Measurements</span>
                <span className="cad-measure-badge">{props.measurements.length}</span>
                <Tooltip content="Close" position="left">
                    <button className="theia-button secondary cad-measure-row-remove" onClick={props.onClose}>
                        <span className="codicon codicon-close" />
                    </button>
                </Tooltip>
            </div>
            {props.showToolSelector && (
                <div className="cad-measure-modes">
                    {MEASURE_MODE_LABELS.map((mode) => (
                        <button
                            key={mode.id}
                            className={`theia-button secondary cad-measure-mode${mode.id === props.tool ? ' active' : ''}`}
                            onClick={() => props.onToolChange(mode.id)}
                        >
                            {mode.label}
                        </button>
                    ))}
                </div>
            )}
            {props.showExplodeWarning && (
                <div className="cad-measure-explode-warning" role="status">
                    <span className="cad-measure-explode-warning-text">{EXPLODE_MEASURE_WARNING}</span>
                    <button className="theia-button secondary cad-measure-explode-reset" onClick={props.onResetExplode}>
                        Reset Explode
                    </button>
                </div>
            )}
            {props.measurements.length === 0 ? (
                <div className="cad-measure-empty">{modeHint}</div>
            ) : (
                <div className="cad-measure-list">
                    {props.measurements.map((measurement) => {
                        const classification = classifyMeasurementExplode(
                            props.captures,
                            measurement.id,
                            props.explodeFactor,
                            props.explodeDirection
                        );
                        const showMeta = classification.state === 'exploded' || !classification.matchesCurrentFactor;
                        return (
                            <div key={measurement.id} className="cad-measure-row">
                                <span className="cad-measure-value">
                                    {formatMeasurementValue(measurement, {
                                        length: props.lengthDecimals,
                                        angle: props.angleDecimals
                                    })}
                                    {showMeta && (
                                        <span className={`cad-measure-row-meta${classification.state === 'exploded' ? ' exploded' : ''}`}>
                                            {classification.detailText}
                                        </span>
                                    )}
                                </span>
                                {props.canPin &&
                                    (props.pinnedIds.has(measurement.id) ? (
                                        <Tooltip content="Unpin measurement (stop saving it in the document)" position="left">
                                            <button
                                                className="theia-button secondary cad-measure-row-remove"
                                                onClick={() => props.onUnpin(measurement.id)}
                                            >
                                                <span className="codicon codicon-pinned" />
                                            </button>
                                        </Tooltip>
                                    ) : classification.canPin ? (
                                        <Tooltip content="Pin measurement (save it in the document)" position="left">
                                            <button
                                                className="theia-button secondary cad-measure-row-remove"
                                                onClick={() => props.onPin(measurement.id)}
                                            >
                                                <span className="codicon codicon-pin" />
                                            </button>
                                        </Tooltip>
                                    ) : (
                                        <Tooltip content={EXPLODE_MEASURE_PIN_DISABLED_REASON} position="left">
                                            <button
                                                className="theia-button secondary cad-measure-row-remove disabled"
                                                aria-disabled="true"
                                                aria-label={EXPLODE_MEASURE_PIN_DISABLED_REASON}
                                                onClick={() => props.onPin(measurement.id)}
                                            >
                                                <span className="codicon codicon-pin" />
                                            </button>
                                        </Tooltip>
                                    ))}
                                <Tooltip content="Delete measurement" position="left">
                                    <button
                                        className="theia-button secondary cad-measure-row-remove"
                                        onClick={() => props.onDelete(measurement.id)}
                                    >
                                        <span className="codicon codicon-close" />
                                    </button>
                                </Tooltip>
                            </div>
                        );
                    })}
                </div>
            )}
            <div className="cad-measure-footer">
                <button
                    className="theia-button secondary cad-measure-clear"
                    disabled={props.measurements.length === 0}
                    onClick={props.onClear}
                >
                    Clear All
                </button>
                <span className="cad-measure-note">{MEASURE_CLEAR_NOTE}</span>
            </div>
        </div>
    );
}

interface OriginAxesVisibility {
    readonly enabled: boolean;
    readonly x: boolean;
    readonly y: boolean;
    readonly z: boolean;
}

interface ViewportApi {
    readonly controller: SketchModeController;
    readonly cleanup: () => void;
    readonly updateModel: (tessData?: TessData) => void;
    readonly updateSelectedCurve: (curveId: string | undefined) => void;
    readonly setFacePickMode: (mode?: 'sketchDatum' | 'externalGeometry') => void;
    readonly setDressUpPickMode: (mode?: DressUpPickMode) => void;
    readonly setHolePickMode: (active: boolean) => void;
    readonly setCurvePickMode: (active: boolean) => void;
    readonly setBooleanToolPickMode: (active: boolean) => void;
    readonly setDrawingDimensionPickMode: (active: boolean) => void;
    readonly setConnectorPickMode: (active: boolean) => void;
    readonly setConnectorTriads: (triads: readonly ConnectorTriad[]) => void;
    readonly setPreviewTessellation: (tessData?: TessData) => void;
    readonly setGhostTessellation: (tessData?: TessData, changedSolidIds?: readonly number[]) => void;
    readonly setRepairPreviewRequest: (request?: RepairPreviewRequest) => void;
    readonly setOriginAxes: (axes: OriginAxesVisibility, suppressed?: boolean) => void;
    readonly fitView: () => void;
    readonly fitSelectedSolids: (solidIds: readonly number[]) => boolean;
    readonly zoomView: (factor: number) => void;
    readonly setStandardView: (view: 'iso' | 'top' | 'front' | 'right') => void;
    readonly getCameraState: () => CadCameraState;
    readonly setCameraState: (state: CadCameraState) => void;
    readonly recallCameraState: (state: CadCameraState) => void;
    readonly setShading: (mode: ShadingMode) => void;
    readonly setGhostOpacity: (value: number) => void;
    readonly setViewportBackground: (style: ViewportBackgroundStyle) => void;
    readonly setNavigationStyle: (style: NavigationStyle) => void;
    readonly setColorByMaterial: (enabled: boolean) => void;
    readonly setSection: (section?: SectionState) => void;
    readonly setExplodeFactor: (factor: number, direction: ExplodeDirection) => void;
    readonly snapView: (direction: readonly [number, number, number]) => void;
    readonly updateMeasureState: (state: MeasureViewState) => void;
    readonly setMeasurementDecimals: (decimals: MeasurementDecimals) => void;
    readonly setAutoDimensionEnabled: (enabled: boolean) => void;
    readonly setSelectionFilterMode: (mode: SelectionFilterMode) => void;
    readonly setDimensionHandle: (descriptor: DimensionHandleDescriptor | undefined) => void;
}

function initViewport(
    container: HTMLDivElement,
    tessData: TessData | undefined,
    documentStore: CadDocumentStore,
    onSelect: (selection: CadSelection) => void,
    subscribeSelection: (listener: (selection: CadSelection) => void) => Disposable,
    subscribeHiddenSolids: (listener: (ids: readonly number[]) => void) => Disposable,
    subscribeThemeChange: (listener: () => void) => Disposable,
    onControllerReady: (controller: SketchModeController, camera: THREE.PerspectiveCamera) => void,
    onFacePick: (hit: FacePickHit) => void,
    onFacePickCancel: () => void,
    onEdgePick: (hit: EdgePickHit, edgeLines?: readonly THREE.Line[]) => void,
    onFacePickDressUp: (hit: FacePickHit) => void,
    onDressUpPickCancel: () => void,
    onStartHolePick: (callback: (ref: TopologyRef, uv: [number, number]) => void) => void,
    onHolePick: (hit: FacePickHit) => void,
    onHolePickCancel: () => void,
    initialHolePickMode: boolean,
    onCurvePick: (curveId: string) => void,
    onCurvePickCancel: () => void,
    initialCurvePickMode: boolean,
    onBooleanToolPick: (hit: FacePickHit) => void,
    onBooleanToolPickCancel: () => void,
    initialBooleanToolPickMode: boolean,
    onDrawingDimensionEdgePick: (hit: EdgePickHit) => void,
    onDrawingDimensionEdgePickCancel: () => void,
    initialDrawingDimensionPickMode: boolean,
    onConnectorPick: (connectorId: string) => void,
    onConnectorPickCancel: () => void,
    initialConnectorPickMode: boolean,
    messageService: MessageService,
    onToggleSketchMode: () => void,
    onExitSketch: () => Promise<void>,
    onExitSection: () => void,
    onMeasurePoint: (point: MeasurePoint3D) => void,
    onMeasureRadius: (center: MeasurePoint3D, radius: number) => void,
    onMeasureDeactivate: () => void,
    onShortcutBarRequest: (mode: 'document' | 'sketch', anchor: { x: number; y: number }) => void,
    onEditFeatureRequest: (featureId: string) => void,
    onStartMeasureTool: (tool: MeasureToolMode) => void,
    onResetExplode: () => void,
    OrbitControlsCtor: new (
        camera: THREE.Camera,
        domElement: HTMLElement
    ) => {
        enabled: boolean;
        target: THREE.Vector3;
        mouseButtons: { LEFT?: number | null; MIDDLE?: number | null; RIGHT?: number | null };
        touches: { ONE?: number | null; TWO?: number | null };
        update: () => void;
        addEventListener(type: string, listener: () => void): void;
        removeEventListener(type: string, listener: () => void): void;
        dispose(): void;
    },
    initialViewportBackground: ViewportBackgroundStyle,
    initialNavigationStyle: NavigationStyle,
    initialColorByMaterial: boolean,
    initialMeasurementDecimals: MeasurementDecimals,
    initialOriginAxes: OriginAxesVisibility,
    isSectionActive: () => boolean,
    onClosePopover: () => void,
    onToggleSection: () => void,
    onHideSolid: (solidId: number) => void,
    onIsolateSolid: (solidId: number) => void,
    onHideSolids: (solidIds: readonly number[]) => void,
    onIsolateSolids: (solidIds: readonly number[]) => void,
    onShowAllSolids: () => void,
    onExitIsolation: () => void,
    getIsolationActive: () => boolean,
    onClearSelection: () => void,
    onRevealFeature: (featureId: string) => void,
    onOpenBodyAppearance: (bodyId: string) => void,
    getNukeAiActions: () => readonly NukeContextAction[],
    onExecuteContextAction: (commandId: string) => void,
    onViewCubeUpdate: (quaternion: readonly [number, number, number, number]) => void,
    onViewNameChange: (name: string) => void,
    initialSelectionFilter: SelectionFilterMode,
    onSelectionDetailChange: (detail: SelectionDetail | undefined, notice?: string) => void,
    onSelectionActionCapture?: (capture: SelectionActionCapture | undefined) => void,
    onSelectionActionEscape?: () => boolean
): ViewportApi {
    const width = container.clientWidth || 400;
    const height = container.clientHeight || 300;

    const scene = new THREE.Scene();
    // Viewport background style (theme/dark/light/gradient pref): gradient
    // leaves the scene transparent so the container's CSS backdrop shows
    // through; every other style resolves to a solid scene color.
    let backgroundStyle = initialViewportBackground;
    const applyBackground = (): string => {
        const themeBackground = readThemeColor(container, '--theia-editor-background', '#1e1e1e');
        const resolved = resolveViewportBackground(backgroundStyle, themeBackground);
        container.classList.toggle('cad-viewport-gradient', backgroundStyle === 'gradient');
        scene.background = resolved === undefined ? null : new THREE.Color(resolved);
        return themeBackground;
    };
    const background = applyBackground();
    const viewportColors = cadViewportColors(background, readThemeColor(container, '--theia-foreground', '#cccccc'));

    // Near/far are recomputed from the scene scale before every render (see
    // renderScene); these values only cover the pre-fit placeholder camera.
    const initialClip = computeClipPlanes(Math.sqrt(300), 5);
    const camera = new THREE.PerspectiveCamera(45, width / height, initialClip.near, initialClip.far);
    camera.name = 'cad-perspective-camera';
    camera.position.set(10, 10, 10);
    // Z-up world: OrbitControls freezes its orbit pole from camera.up at
    // construction, so this must precede controls creation.
    camera.up.set(0, 0, 1);
    camera.lookAt(0, 0, 0);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.localClippingEnabled = true;
    container.appendChild(renderer.domElement);

    let controls = new OrbitControlsCtor(camera, renderer.domElement);
    let navigationStyle = initialNavigationStyle;
    applyNavigationStyle(controls, navigationStyle);
    controls.target.set(0, 0, 0);
    controls.update();

    // Measurement labels and popover rows share this mutable precision; the
    // React effect pushes preference changes through `setMeasurementDecimals`.
    const measurementDecimals: { length: number; angle: number } = {
        length: initialMeasurementDecimals.length,
        angle: initialMeasurementDecimals.angle
    };

    // Material coloring is display-only: the preference effect pushes changes
    // through `setColorByMaterial`, which re-derives the per-body materials.
    let colorByMaterial = initialColorByMaterial;

    // Additive selection holds navigation still: three.js maps Left+Ctrl/Meta
    // to pan, which fights Ctrl+click multi-pick (any drag while the modifier
    // is down moves the camera). While Ctrl/Cmd is held the orbit controls
    // stay disabled, so hover+click accumulates the selection without moving
    // the view; plain gestures are untouched.
    let additiveModifierHeld = false;
    let dimensionHandleDragging = false;
    const applyControlsEnabled = (): void => {
        controls.enabled = !additiveModifierHeld && !dimensionHandleDragging;
    };

    const modelGroup = new THREE.Group();
    modelGroup.name = 'cad-model';
    scene.add(modelGroup);

    // Ghosted feature-preview solids live in their own group so model rebuilds
    // never dispose them; the dialog's preview toggle owns their lifetime.
    const previewGroup = new THREE.Group();
    previewGroup.name = 'cad-preview';
    scene.add(previewGroup);
    let previewMeshes: THREE.Mesh[] = [];

    // Candidate geometry from the CAD authoring proposal. This group is
    // scene-level like `cad-preview`, so a real model rebuild never disposes
    // it; the ghost preview service owns its lifetime.
    const ghostGroup = new THREE.Group();
    ghostGroup.name = 'cad-ghost';
    scene.add(ghostGroup);
    let ghostMeshes: THREE.Mesh[] = [];

    // Transient reference-repair candidate highlight. Owns only its overlay
    // objects/materials; source mesh/line geometry is borrowed read-only.
    const repairPreviewGroup = new THREE.Group();
    repairPreviewGroup.name = 'cad-repair-preview';
    scene.add(repairPreviewGroup);
    let repairPreviewMaterials: THREE.Material[] = [];

    // Connector-frame triads for mate authoring: one RGB triad per connector
    // at its solved assembly pose. Shown during connector-pick mode (hover
    // triad highlight of connector frames) and the ghosted mate preview
    // (both connectors at solved poses in `cad-preview`); failures clear
    // silently per the preview contract.
    const connectorGroup = new THREE.Group();
    connectorGroup.name = 'cad-connectors';
    scene.add(connectorGroup);
    let connectorTriadLines: THREE.LineSegments[] = [];
    const CONNECTOR_TRIAD_SIZE = 2.5;
    const setConnectorTriads = (triads: readonly ConnectorTriad[]): void => {
        for (const lines of connectorTriadLines) {
            connectorGroup.remove(lines);
            lines.geometry.dispose();
        }
        connectorTriadLines = [];
        if (triads.length === 0) {
            renderScene();
            return;
        }
        const scale = Math.max(lastDiag * 0.02, 1e-3);
        for (const triad of triads) {
            const origin = new THREE.Vector3(triad.origin[0], triad.origin[1], triad.origin[2]);
            const axes: Array<{ dir: [number, number, number]; color: [number, number, number] }> = [
                { dir: [triad.xAxis[0], triad.xAxis[1], triad.xAxis[2]], color: [1, 0.25, 0.25] },
                { dir: [triad.yAxis[0], triad.yAxis[1], triad.yAxis[2]], color: [0.25, 1, 0.25] },
                { dir: [triad.zAxis[0], triad.zAxis[1], triad.zAxis[2]], color: [0.3, 0.5, 1] }
            ];
            const positions = new Float32Array(18);
            const colors = new Float32Array(18);
            axes.forEach((axis, i) => {
                const length = Math.hypot(...axis.dir) || 1;
                const end = origin
                    .clone()
                    .add(
                        new THREE.Vector3(axis.dir[0] / length, axis.dir[1] / length, axis.dir[2] / length).multiplyScalar(
                            scale * CONNECTOR_TRIAD_SIZE
                        )
                    );
                positions.set([origin.x, origin.y, origin.z, end.x, end.y, end.z], i * 6);
                colors.set([...axis.color, ...axis.color], i * 6);
            });
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
            geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
            const lines = new THREE.LineSegments(
                geometry,
                new THREE.LineBasicMaterial({ vertexColors: true, linewidth: 2, depthTest: false, transparent: true, opacity: 0.95 })
            );
            lines.renderOrder = 10;
            connectorGroup.add(lines);
            connectorTriadLines.push(lines);
        }
        renderScene();
    };

    const baseColor = new THREE.Color(viewportColors.body);
    const edgeColor = new THREE.Color(viewportColors.edges);
    const selectedColor = new THREE.Color(readThemeColor(container, '--theia-focusBorder', '#007fd4'));

    let meshes: THREE.Mesh[] = [];
    let edgeLines: THREE.Line[] = [];
    let curveLines: THREE.Line[] = [];
    let selectedCurveId: string | undefined;
    let currentSelection: CadSelection = {};
    /** A selected solid drives Clear Selection (and makes F fit-to-selection). */
    const hasViewportSelection = (): boolean => currentSelection.solidId !== undefined || (currentSelection.solidIds?.length ?? 0) > 0;
    // Solids hidden through the Model Outline hide/isolate actions; cleared on
    // every new model (solid indices are positional and can shuffle).
    let hiddenSolidIds = new Set<number>();
    let activeFacePickMode: 'sketchDatum' | 'externalGeometry' | undefined;
    let activeDressUpPickMode: DressUpPickMode | undefined;
    let activeHolePickMode = initialHolePickMode;
    let activeCurvePickMode = initialCurvePickMode;
    let activeBooleanToolPickMode = initialBooleanToolPickMode;
    let activeDrawingDimensionPickMode = initialDrawingDimensionPickMode;
    let activeConnectorPickMode = initialConnectorPickMode;
    /** Curve hovered during curve-pick mode; highlighted like a selection. */
    let curvePickHoverId: string | undefined;
    let lastCenter = new THREE.Vector3();
    let lastDiag = 10;
    /** Candidate ghost diagonal, used to keep clip planes from cutting a larger preview. */
    let ghostDiag = 0;
    // Display-only world-origin triad: three RGB lines at the scene origin,
    // each parented to `origin-axes` so per-axis visibility is one flag per
    // line. Scale follows the model diagonal so it stays legible at tokamak
    // scale; never document state, never a build/export input. The master
    // preference and the presence of a loaded tessellation gate the group.
    const ORIGIN_AXIS_COLORS = ['#e05252', '#4caf50', '#3b82f6'] as const;
    const ORIGIN_AXIS_NAMES = ['x', 'y', 'z'] as const;
    const originAxesGroup = new THREE.Group();
    originAxesGroup.name = 'origin-axes';
    scene.add(originAxesGroup);
    /** Master Show axes preference; per-axis flags only matter while on. */
    let originAxesEnabled = initialOriginAxes.enabled;
    /** Sketch setup/entering hides the whole group on top of the controller check. */
    let originAxesSuppressed = false;
    const originAxisLines = ORIGIN_AXIS_NAMES.map((axis, index) => {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
        const material = new THREE.LineBasicMaterial({
            color: ORIGIN_AXIS_COLORS[index],
            depthTest: false,
            transparent: true,
            opacity: 0.9,
            toneMapped: false
        });
        const line = new THREE.Line(geometry, material);
        line.name = `origin-axis-${axis}`;
        line.renderOrder = 990;
        // Axes stay visible over geometry; skip frustum culling because the
        // geometry grows with the model without a recomputed bounding sphere.
        line.frustumCulled = false;
        originAxesGroup.add(line);
        return line;
    });
    const applyOriginAxesLength = (length: number): void => {
        ORIGIN_AXIS_NAMES.forEach((axis, index) => {
            const position = originAxisLines[index].geometry.getAttribute('position') as THREE.BufferAttribute;
            position.setXYZ(0, 0, 0, 0);
            position.setXYZ(1, axis === 'x' ? length : 0, axis === 'y' ? length : 0, axis === 'z' ? length : 0);
            position.needsUpdate = true;
        });
    };
    applyOriginAxesLength(5);
    // Declared before buildModel runs: applyShading reads both immediately.
    let shading: ShadingMode = 'shaded';
    let ghostOpacity = DEFAULT_GHOST_OPACITY;
    // Section mode: plane recomputed from this tessellation's bounding box.
    let currentTessData: TessData | undefined = tessData;
    let activeSection: SectionState | undefined;
    const cameraHistory = new CameraHistory();
    let cameraHistoryEpoch = documentStore.documentEpoch;
    const currentCameraPose = (): CameraPose => ({
        position: [camera.position.x, camera.position.y, camera.position.z],
        target: [controls.target.x, controls.target.y, controls.target.z],
        up: [camera.up.x, camera.up.y, camera.up.z]
    });
    const captureCameraBefore = (nextPose?: CameraPose): void => {
        cameraHistory.captureBeforeDiscontinuousMove(currentCameraPose(), nextPose);
    };
    let sectionClip: SectionClip | undefined;
    let sectionFilter: SectionHitFilter | undefined;
    let sectionKey = 'off';
    let poseRevision = 0;
    const retainedBoundsCache = new RetainedBoundsCache();
    // Explode view: grouped, transform-only viewport state. Offsets are
    // re-planned from the new payload after every buildModel; never document
    // state, never geometry edits (the reuse pool is untouched).
    let explodeFactor = 0;
    let explodeDirection: ExplodeDirection;
    let explodeOffsets: Map<string, ExplodePoint3D> | undefined;
    let explodeGroups: ReturnType<typeof collectExplodeGroups>['groups'] | undefined;
    let explodeSolidGroup: Map<number, string> | undefined;
    /** Last pointer position inside the container, used to anchor the Q shortcut bar. */
    let lastPointerPosition = { x: container.clientWidth / 2, y: container.clientHeight / 2 };

    const highlightColor = new THREE.Color(readThemeColor(container, '--theia-focusBorder', '#007fd4'));
    const faceHighlighter = new FaceHighlighter(highlightColor);
    faceHighlighter.attach(modelGroup);
    const edgeHighlighter = new EdgeHighlighter(highlightColor);
    edgeHighlighter.attach(modelGroup);

    // ---------------------------------------------------------------------
    // Ordinary-selection filters (transient viewport state, one generation).
    // Auto keeps the baseline click/Alt/Select Other/toggle/box behavior;
    // explicit modes pick one kind only and never write document state.
    // Tool pick modes always outrank ordinary filters.
    // ---------------------------------------------------------------------
    const EDGE_PICK_TOLERANCE_PX = 8;
    const VERTEX_PICK_TOLERANCE_PX = 10;
    let selectionFilterMode: SelectionFilterMode = initialSelectionFilter;
    let selectionGeneration = 0;
    let activeSelectionDetail: SelectionDetail | undefined;
    let selectionHoverEdge: THREE.Line | undefined;
    let selectionHoverVertex: MeasurePoint3D | undefined;
    let selectionSelectedVertex: MeasurePoint3D | undefined;
    let selectionExpectedSelection: CadSelection | undefined;
    const vertexSelectionGeometry = new THREE.SphereGeometry(1, 16, 12);
    const vertexSelectionMaterial = new THREE.MeshBasicMaterial({
        color: highlightColor,
        depthTest: false,
        transparent: true,
        opacity: 0.95
    });
    const vertexSelectionMarker = new THREE.Mesh(vertexSelectionGeometry, vertexSelectionMaterial);
    vertexSelectionMarker.name = 'cad-selection-vertex-marker';
    vertexSelectionMarker.renderOrder = 1002;
    vertexSelectionMarker.visible = false;
    scene.add(vertexSelectionMarker);

    /** Any tool pick mode is active; ordinary selection filters are suspended. */
    const selectionToolActive = (): boolean =>
        controller?.isActive === true ||
        activeFacePickMode !== undefined ||
        activeDressUpPickMode !== undefined ||
        activeHolePickMode ||
        activeCurvePickMode ||
        activeBooleanToolPickMode ||
        activeDrawingDimensionPickMode ||
        activeConnectorPickMode ||
        measureState.active;

    const instanceIdForSolid = (solidId: number): string | undefined =>
        currentTessData?.faces.find((face) => face.solidId === solidId && face.instanceId !== undefined)?.instanceId;

    const bodySelectionSolids = () =>
        (currentTessData?.solids ?? []).map((solid) => ({
            solidId: solid.solidId,
            occurrenceId: instanceIdForSolid(solid.solidId),
            bodyId: solid.bodyId
        }));

    const worldPerPixelAt = (point: THREE.Vector3, height: number): number => {
        const cam = controller.getActiveCamera();
        const ortho = cam as unknown as { isOrthographicCamera?: boolean };
        if (ortho.isOrthographicCamera === true) {
            const orthoCam = cam as THREE.OrthographicCamera;
            return (orthoCam.top - orthoCam.bottom) / Math.max(height, 1);
        }
        const perspective = cam as THREE.PerspectiveCamera;
        const distance = Math.max(cam.position.distanceTo(point), 1e-6);
        return (2 * Math.tan(((perspective.fov ?? 45) * Math.PI) / 360) * distance) / Math.max(height, 1);
    };

    const tmpProjected = new THREE.Vector3();
    const tmpCameraSpace = new THREE.Vector3();
    const projectWorldPoint = (
        world: THREE.Vector3,
        viewProjection: THREE.Matrix4,
        cam: THREE.Camera,
        width: number,
        height: number
    ): { x: number; y: number } | undefined => {
        tmpCameraSpace.copy(world).applyMatrix4(cam.matrixWorldInverse);
        // Behind the camera the projection flips; drop such points.
        if (tmpCameraSpace.z >= 0) {
            return undefined;
        }
        tmpProjected.copy(world).applyMatrix4(viewProjection);
        return { x: ((tmpProjected.x + 1) / 2) * width, y: ((1 - tmpProjected.y) / 2) * height };
    };

    /** Nearest visible face ray distance at the pointer, for depth occlusion of edges/vertices. */
    const nearestFaceDistanceAt = (ndc: { x: number; y: number }): number => {
        if (shading === 'edgesOnly') {
            return Number.POSITIVE_INFINITY;
        }
        const cam = controller.getActiveCamera();
        const candidates = raycastFaceCandidates(pickableMeshes(), raycaster, ndc, cam, 1, sectionFilter);
        return candidates.length > 0 ? candidates[0].distance : Number.POSITIVE_INFINITY;
    };

    interface PickedEdgeCandidate {
        readonly hit: SelectionClickHit;
        readonly line: THREE.Line;
        readonly point: THREE.Vector3;
    }

    const pickEdgeAtPointer = (clientX: number, clientY: number): PickedEdgeCandidate | undefined => {
        if (selectionToolActive() || currentTessData === undefined) {
            return undefined;
        }
        const rect = renderer.domElement.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) {
            return undefined;
        }
        const cam = controller.getActiveCamera();
        const ndc = pointerToNdc(clientX, clientY, rect);
        raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), cam);
        cam.updateMatrixWorld();
        cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
        const viewProjection = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
        const px = clientX - rect.left;
        const py = clientY - rect.top;
        const faceDistance = nearestFaceDistanceAt(ndc);
        type EdgeCandidate = PickedEdgeCandidate & { readonly distancePx: number; readonly depth: number; readonly tieBreakId: string };
        const candidates: EdgeCandidate[] = [];
        const clipped = createRetainedSegment();
        for (const line of pickableEdgeLines()) {
            const attribute = line.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
            if (attribute === undefined || attribute.count < 2) {
                continue;
            }
            line.updateWorldMatrix(true, false);
            let prevWorld: THREE.Vector3 | undefined;
            for (let i = 0; i < attribute.count; i++) {
                const world = new THREE.Vector3().fromBufferAttribute(attribute, i).applyMatrix4(line.matrixWorld);
                if (prevWorld !== undefined) {
                    let start = prevWorld;
                    let end = world;
                    if (sectionClip !== undefined) {
                        const retained = clipSectionSegment(
                            sectionClip,
                            prevWorld.x,
                            prevWorld.y,
                            prevWorld.z,
                            world.x,
                            world.y,
                            world.z,
                            clipped
                        );
                        if (retained === undefined) {
                            prevWorld = world;
                            continue;
                        }
                        start = new THREE.Vector3(...retained.start);
                        end = new THREE.Vector3(...retained.end);
                    }
                    const prevScreen = projectWorldPoint(start, viewProjection, cam, rect.width, rect.height);
                    const screen = projectWorldPoint(end, viewProjection, cam, rect.width, rect.height);
                    if (screen !== undefined && prevScreen !== undefined) {
                        const dx = screen.x - prevScreen.x;
                        const dy = screen.y - prevScreen.y;
                        const lengthSq = dx * dx + dy * dy;
                        const t =
                            lengthSq > 0 ? Math.max(0, Math.min(1, ((px - prevScreen.x) * dx + (py - prevScreen.y) * dy) / lengthSq)) : 0;
                        const distancePx = Math.hypot(px - (prevScreen.x + t * dx), py - (prevScreen.y + t * dy));
                        if (distancePx <= EDGE_PICK_TOLERANCE_PX) {
                            const closest = start.clone().lerp(end, t);
                            const depth = raycaster.ray.origin.distanceTo(closest);
                            const occlusionTolerance = worldPerPixelAt(closest, rect.height) * 2;
                            if (depth <= faceDistance + occlusionTolerance) {
                                const solidId = line.userData.solidId as number;
                                const edgeId = line.userData.edgeId as number;
                                const occurrenceId = instanceIdForSolid(solidId);
                                candidates.push({
                                    hit: { solidId, kind: 'edge', localId: edgeId, occurrenceId },
                                    line,
                                    point: closest,
                                    distancePx,
                                    depth,
                                    tieBreakId: selectionCandidateTieBreakId(solidId, 'edge', edgeId, occurrenceId)
                                });
                            }
                        }
                    }
                }
                prevWorld = world;
            }
        }
        return pickBestSelectionCandidate(candidates);
    };

    interface PickedVertexCandidate {
        readonly hit: SelectionClickHit;
        readonly point: THREE.Vector3;
    }

    const pickVertexAtPointer = (clientX: number, clientY: number): PickedVertexCandidate | undefined => {
        if (selectionToolActive() || currentTessData === undefined || !hasTessellationVertexData(currentTessData.solids)) {
            return undefined;
        }
        const rect = renderer.domElement.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) {
            return undefined;
        }
        const cam = controller.getActiveCamera();
        const ndc = pointerToNdc(clientX, clientY, rect);
        raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), cam);
        cam.updateMatrixWorld();
        cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
        const viewProjection = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
        const px = clientX - rect.left;
        const py = clientY - rect.top;
        const faceDistance = nearestFaceDistanceAt(ndc);
        type VertexCandidate = PickedVertexCandidate & { readonly distancePx: number; readonly depth: number; readonly tieBreakId: string };
        const candidates: VertexCandidate[] = [];
        for (const solid of currentTessData.solids) {
            if (hiddenSolidIds.has(solid.solidId)) {
                continue;
            }
            const vertices = solid.vertices;
            if (vertices === undefined || vertices.length < 3) {
                continue;
            }
            const mesh = meshes.find((candidate) => candidate.userData.solidId === solid.solidId);
            if (mesh === undefined) {
                continue;
            }
            mesh.updateWorldMatrix(true, false);
            const occurrenceId = instanceIdForSolid(solid.solidId);
            for (let i = 0; i + 2 < vertices.length; i += 3) {
                const world = new THREE.Vector3(vertices[i], vertices[i + 1], vertices[i + 2]).applyMatrix4(mesh.matrixWorld);
                if (sectionClip !== undefined && !isPointRetained(sectionClip, world.x, world.y, world.z)) {
                    continue;
                }
                const screen = projectWorldPoint(world, viewProjection, cam, rect.width, rect.height);
                if (screen === undefined) {
                    continue;
                }
                const distancePx = Math.hypot(px - screen.x, py - screen.y);
                if (distancePx > VERTEX_PICK_TOLERANCE_PX) {
                    continue;
                }
                const depth = raycaster.ray.origin.distanceTo(world);
                const occlusionTolerance = worldPerPixelAt(world, rect.height) * 2;
                if (depth > faceDistance + occlusionTolerance) {
                    continue;
                }
                const vertexId = i / 3 + 1;
                candidates.push({
                    hit: { solidId: solid.solidId, kind: 'vertex', localId: vertexId, occurrenceId },
                    point: world,
                    distancePx,
                    depth,
                    tieBreakId: selectionCandidateTieBreakId(solid.solidId, 'vertex', vertexId, occurrenceId)
                });
            }
        }
        return pickBestSelectionCandidate(candidates);
    };

    const updateVertexSelectionMarker = (): void => {
        const point = selectionHoverVertex ?? selectionSelectedVertex;
        if (selectionFilterMode !== 'vertex' || selectionToolActive() || point === undefined) {
            vertexSelectionMarker.visible = false;
            return;
        }
        const rect = renderer.domElement.getBoundingClientRect();
        const world = new THREE.Vector3(point[0], point[1], point[2]);
        vertexSelectionMarker.position.copy(world);
        const scale = worldPerPixelAt(world, rect.height) * 6;
        vertexSelectionMarker.scale.setScalar(Math.max(scale, 1e-5));
        vertexSelectionMarker.visible = true;
    };

    const selectedEdgeLine = (): THREE.Line | undefined => {
        if (activeSelectionDetail?.kind !== 'edge') {
            return undefined;
        }
        return edgeLines.find(
            (line) => line.userData.solidId === activeSelectionDetail?.solidId && line.userData.edgeId === activeSelectionDetail?.localId
        );
    };

    const solidBodyId = (solidId: number): string | undefined => {
        const solid = currentTessData?.solids.find((entry) => entry.solidId === solidId);
        if (solid?.bodyId !== undefined) {
            return solid.bodyId;
        }
        return currentTessData?.faces.find((entry) => entry.solidId === solidId)?.bodyId;
    };

    const pointObject = (point: THREE.Vector3 | undefined): { x: number; y: number; z: number } | undefined =>
        point !== undefined && Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z)
            ? { x: point.x, y: point.y, z: point.z }
            : undefined;

    const pointerActionAnchor = (
        event: MouseEvent,
        point: THREE.Vector3,
        solidId: number,
        occurrenceId?: string
    ): SelectionActionAnchor | undefined => {
        const rect = renderer.domElement.getBoundingClientRect();
        return createPointerSelectionActionAnchor({
            pointer: { x: event.clientX - rect.left, y: event.clientY - rect.top },
            world: { x: point.x, y: point.y, z: point.z },
            solidId,
            ...(occurrenceId !== undefined ? { occurrenceId } : {})
        });
    };

    const faceActionTarget = (
        solidId: number,
        faceId: number,
        occurrenceId: string | undefined,
        fingerprint: FaceFingerprint | undefined,
        point: THREE.Vector3 | undefined,
        bodyId?: string
    ): SelectionActionGeometryTarget => {
        const world = pointObject(point);
        return {
            solidId,
            localId: faceId,
            ...(occurrenceId !== undefined ? { occurrenceId } : {}),
            ...((bodyId ?? solidBodyId(solidId) !== undefined) ? { bodyId: bodyId ?? solidBodyId(solidId) } : {}),
            ...(world !== undefined ? { point: [world.x, world.y, world.z] } : {}),
            face: {
                planar: fingerprint?.surfaceType === 'plane',
                ...(fingerprint !== undefined ? { fingerprint } : {}),
                ...(world !== undefined ? { point: [world.x, world.y, world.z] } : {})
            }
        };
    };

    const applySelectionDetailHighlight = (): void => {
        if (!selectionToolActive()) {
            if (selectionFilterMode === 'edge') {
                const next = selectionHoverEdge ?? selectedEdgeLine();
                if (next !== undefined) {
                    edgeHighlighter.highlight(next);
                } else {
                    edgeHighlighter.clear();
                }
            } else {
                edgeHighlighter.clear();
            }
        }
        updateVertexSelectionMarker();
    };

    const clearActiveSelectionDetail = (notify = true): void => {
        activeSelectionDetail = undefined;
        selectionHoverEdge = undefined;
        selectionHoverVertex = undefined;
        selectionSelectedVertex = undefined;
        vertexSelectionMarker.visible = false;
        if (!selectionToolActive()) {
            edgeHighlighter.clear();
        }
        if (notify) {
            onSelectionDetailChange(undefined);
        }
    };

    const applyPickedDetail = (
        detail: SelectionDetail,
        options: {
            readonly line?: THREE.Line;
            readonly vertexPoint?: MeasurePoint3D;
            readonly additive?: boolean;
            readonly target?: SelectionActionGeometryTarget;
            readonly anchor?: SelectionActionAnchor;
        }
    ): void => {
        activeSelectionDetail = detail;
        selectionHoverEdge = undefined;
        selectionHoverVertex = undefined;
        selectionSelectedVertex = options.vertexPoint;
        documentStore.selectCurve(undefined);
        let nextSelection: CadSelection;
        if (detail.kind === 'solid') {
            const grouped = groupBodySelectionSolidIds(detail.solidId, bodySelectionSolids(), hiddenSolidIds);
            const group = grouped.length > 0 ? grouped : [detail.solidId];
            if (options.additive === true) {
                const currentIds = currentSelection.solidIds ?? (currentSelection.solidId !== undefined ? [currentSelection.solidId] : []);
                const allPresent = group.every((id) => currentIds.includes(id));
                const nextIds = allPresent ? currentIds.filter((id) => !group.includes(id)) : [...new Set([...currentIds, ...group])];
                nextSelection = nextIds.length === 0 ? {} : { solidId: nextIds[0], solidIds: nextIds };
            } else {
                nextSelection = { solidId: group[0], solidIds: group };
            }
        } else if (detail.kind === 'face') {
            nextSelection = { solidId: detail.solidId, faceId: detail.localId };
        } else {
            // Edge/vertex detail keeps the owning solid without a face id so
            // stale face selections never linger across kinds.
            nextSelection = { solidId: detail.solidId };
        }
        selectionExpectedSelection = nextSelection;
        onSelect(nextSelection);
        selectionHoverEdge = options.line;
        applySelectionDetailHighlight();
        onSelectionDetailChange(detail);
        onSelectionActionCapture?.({
            trigger: 'viewport-pick',
            detail,
            ...(options.target !== undefined ? { target: options.target } : {}),
            ...(options.anchor !== undefined ? { anchor: options.anchor } : {})
        });
        renderScene();
    };

    // Shared materials: one instance per shading role instead of one per face
    // mesh (hundreds at tokamak scale). Selection highlight is a material swap
    // between the body and highlight roles; shading flags are applied to both
    // roles at once. Theme changes re-color these in place.
    const bodyMaterial = new THREE.MeshStandardMaterial({ color: baseColor, roughness: 0.6, metalness: 0.1, side: THREE.DoubleSide });
    const highlightMaterial = new THREE.MeshStandardMaterial({
        color: highlightColor,
        roughness: 0.6,
        metalness: 0.1,
        side: THREE.DoubleSide
    });
    const edgeLineMaterial = new THREE.LineBasicMaterial({ color: edgeColor, transparent: true, opacity: 0.85 });
    const curveLineMaterial = new THREE.LineBasicMaterial({ color: edgeColor, transparent: true, opacity: 0.95, linewidth: 2 });
    const curveLineHighlightMaterial = new THREE.LineBasicMaterial({
        color: highlightColor,
        transparent: true,
        opacity: 0.95,
        linewidth: 2
    });
    const previewGhostMaterial = new THREE.MeshStandardMaterial({
        color: baseColor,
        roughness: 0.6,
        metalness: 0.1,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: DEFAULT_GHOST_OPACITY,
        depthWrite: false
    });
    const ghostCandidateMaterial = new THREE.MeshStandardMaterial({
        color: new THREE.Color('#5ea0ff'),
        roughness: 0.6,
        metalness: 0.1,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.18,
        depthWrite: false
    });
    const ghostChangedMaterial = new THREE.MeshStandardMaterial({
        color: new THREE.Color('#ffa94d'),
        roughness: 0.6,
        metalness: 0.1,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.34,
        depthWrite: false
    });

    /**
     * Per-body display overrides. Bodies without an override keep the shared
     * body/highlight materials above; every overridden body gets a private
     * clone, so color and opacity never leak to other bodies. `color` is the
     * effective fixed color (explicit appearance color, else the material
     * palette color when `nukeCad.colorByMaterial` is on) and stays fixed
     * through theme changes; `opacity` is the explicit alpha (shaded mode
     * only). The map is rebuilt from the document on store changes and
     * preference toggles; replaced/removed entries are disposed.
     */
    interface BodyAppearanceMaterial {
        readonly material: THREE.MeshStandardMaterial;
        readonly color?: string;
        readonly opacity?: number;
    }
    let bodyAppearanceMaterials = new Map<string, BodyAppearanceMaterial>();

    const disposeBodyAppearanceMaterials = (): void => {
        for (const entry of bodyAppearanceMaterials.values()) {
            entry.material.dispose();
        }
        bodyAppearanceMaterials = new Map();
    };

    const syncBodyAppearances = (): void => {
        const doc = documentStore.document;
        const next = new Map<string, BodyAppearanceMaterial>();
        for (const body of doc?.bodies ?? []) {
            const appearance = resolveBodyDisplayAppearance(doc, body.id, colorByMaterial);
            if (appearance === undefined) {
                continue;
            }
            const previous = bodyAppearanceMaterials.get(body.id);
            // Unchanged overrides keep their material object: live meshes stay
            // assigned across unrelated document edits (no shader churn).
            if (previous !== undefined && previous.color === appearance.color && previous.opacity === appearance.opacity) {
                next.set(body.id, previous);
                continue;
            }
            const material = bodyMaterial.clone();
            material.color.set(appearance.color ?? baseColor);
            material.opacity = appearance.opacity ?? 1;
            next.set(body.id, { material, color: appearance.color, opacity: appearance.opacity });
        }
        for (const [bodyId, entry] of bodyAppearanceMaterials) {
            if (next.get(bodyId) !== entry) {
                entry.material.dispose();
            }
        }
        bodyAppearanceMaterials = next;
    };

    const appearanceMaterial = (bodyId: unknown): THREE.MeshStandardMaterial | undefined =>
        typeof bodyId === 'string' ? bodyAppearanceMaterials.get(bodyId)?.material : undefined;

    /**
     * Fixed colors (explicit appearance or material palette) stay through
     * theme changes; opacity-only overrides take the freshly resolved theme
     * body color.
     */
    const recolorBodyAppearanceMaterials = (): void => {
        for (const entry of bodyAppearanceMaterials.values()) {
            if (entry.color !== undefined) {
                entry.material.color.set(entry.color);
            } else {
                entry.material.color.copy(baseColor);
            }
        }
    };

    // Shared orientation cube: the scene pushes the live camera orientation
    // to the React chrome on every renderScene — never React state, so
    // orbiting causes no re-renders. The cube itself is hidden with no model
    // by conditional rendering (chromeVisible), not from in here.
    const updateViewCube = (): void => {
        const quaternion = camera.quaternion;
        onViewCubeUpdate([quaternion.x, quaternion.y, quaternion.z, quaternion.w]);
    };
    // Maps a normalized camera direction to its standard-view name.
    const viewNameForDirection = (dir: readonly [number, number, number]): string => {
        const v = new THREE.Vector3(...dir).normalize();
        const tol = 0.001;
        if (v.x > 1 - tol) {
            return 'Right';
        }
        if (v.x < -(1 - tol)) {
            return 'Left';
        }
        if (v.y > 1 - tol) {
            return 'Back';
        }
        if (v.y < -(1 - tol)) {
            return 'Front';
        }
        if (v.z > 1 - tol) {
            return 'Top';
        }
        if (v.z < -(1 - tol)) {
            return 'Bottom';
        }
        return 'Iso';
    };

    // Measure tool overlays: measurement lines and endpoint spheres live in a
    // scene-level group (never the model group, so rebuilds don't dispose them
    // implicitly), and their distance labels are imperative DOM positioned on
    // every renderScene exactly like the shared cube — no React state,
    // no animation loop.
    const MEASURE_MARKER_PX = 6;
    const measureGroup = new THREE.Group();
    measureGroup.name = 'cad-measure-layer';
    measureGroup.visible = false;
    scene.add(measureGroup);
    const measureLabelLayer = document.createElement('div');
    measureLabelLayer.className = 'cad-measure-label-layer';
    container.appendChild(measureLabelLayer);

    const measureLineMaterial = new THREE.LineBasicMaterial({ depthTest: false, transparent: true, opacity: 0.95 });
    measureLineMaterial.color = highlightColor;
    const measureSphereMaterial = new THREE.MeshBasicMaterial({ depthTest: false, transparent: true, opacity: 0.9 });
    measureSphereMaterial.color = highlightColor;
    const measureSphereGeometry = new THREE.SphereGeometry(1, 12, 8);

    interface SegmentVisual {
        readonly type: 'segment';
        measurement: MeasureSegment;
        line: THREE.Line;
        sphereA: THREE.Mesh;
        sphereB: THREE.Mesh;
        label: HTMLDivElement;
    }
    interface AngleVisual {
        readonly type: 'angle';
        measurement: MeasureAngle;
        lineBA: THREE.Line;
        lineBC: THREE.Line;
        sphereA: THREE.Mesh;
        sphereB: THREE.Mesh;
        sphereC: THREE.Mesh;
        label: HTMLDivElement;
    }
    interface RadiusVisual {
        readonly type: 'radius';
        measurement: MeasureRadius;
        sphereCenter: THREE.Mesh;
        label: HTMLDivElement;
    }
    type MeasureVisual = SegmentVisual | AngleVisual | RadiusVisual;
    const measureVisuals = new Map<string, MeasureVisual>();
    let measureState: MeasureViewState = { active: false, mode: 'model3d', tool: 'distance', measurements: [] };
    let measureHover: MeasurePoint3D | undefined;

    const pendingLineGeometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
    const pendingLine = new THREE.Line(pendingLineGeometry, measureLineMaterial);
    pendingLine.name = 'cad-measure-pending-line';
    pendingLine.renderOrder = 999;
    pendingLine.visible = false;
    measureGroup.add(pendingLine);
    const pendingMarker = new THREE.Mesh(measureSphereGeometry, measureSphereMaterial);
    pendingMarker.name = 'cad-measure-pending-marker';
    pendingMarker.renderOrder = 1000;
    pendingMarker.visible = false;
    measureGroup.add(pendingMarker);
    // Angle mode: second pending point (the vertex B pick).
    const pendingVertexMarker = new THREE.Mesh(measureSphereGeometry, measureSphereMaterial);
    pendingVertexMarker.name = 'cad-measure-pending-vertex-marker';
    pendingVertexMarker.renderOrder = 1000;
    pendingVertexMarker.visible = false;
    measureGroup.add(pendingVertexMarker);
    const pendingLabel = document.createElement('div');
    pendingLabel.className = 'cad-measure-label cad-measure-label-pending';
    pendingLabel.style.display = 'none';
    measureLabelLayer.appendChild(pendingLabel);

    const setMeasureLinePoints = (line: THREE.Line, a: MeasurePoint3D, b: MeasurePoint3D): void => {
        const attribute = line.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
        if (attribute === undefined || attribute.count !== 2) {
            line.geometry.dispose();
            line.geometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...a), new THREE.Vector3(...b)]);
            return;
        }
        attribute.setXYZ(0, a[0], a[1], a[2]);
        attribute.setXYZ(1, b[0], b[1], b[2]);
        attribute.needsUpdate = true;
    };
    setMeasureLinePoints(pendingLine, [0, 0, 0], [0, 0, 0]);

    const makeMeasureSphere = (): THREE.Mesh => {
        const sphere = new THREE.Mesh(measureSphereGeometry, measureSphereMaterial);
        sphere.renderOrder = 1000;
        return sphere;
    };

    const createMeasureVisual = (measurement: Measurement): MeasureVisual => {
        const label = document.createElement('div');
        label.className = 'cad-measure-label';
        measureLabelLayer.appendChild(label);
        if (isMeasureSegment(measurement)) {
            const line = new THREE.Line(new THREE.BufferGeometry(), measureLineMaterial);
            setMeasureLinePoints(line, measurement.a, measurement.b);
            line.renderOrder = 999;
            const sphereA = makeMeasureSphere();
            sphereA.position.set(measurement.a[0], measurement.a[1], measurement.a[2]);
            const sphereB = makeMeasureSphere();
            sphereB.position.set(measurement.b[0], measurement.b[1], measurement.b[2]);
            label.textContent = formatMeasureDistance(measurement.distance, measurementDecimals.length);
            measureGroup.add(line, sphereA, sphereB);
            return { type: 'segment', measurement, line, sphereA, sphereB, label };
        }
        if (isMeasureAngle(measurement)) {
            // Segments BA and BC meeting at the vertex B.
            const lineBA = new THREE.Line(new THREE.BufferGeometry(), measureLineMaterial);
            setMeasureLinePoints(lineBA, measurement.b, measurement.a);
            lineBA.renderOrder = 999;
            const lineBC = new THREE.Line(new THREE.BufferGeometry(), measureLineMaterial);
            setMeasureLinePoints(lineBC, measurement.b, measurement.c);
            lineBC.renderOrder = 999;
            const sphereA = makeMeasureSphere();
            sphereA.position.set(measurement.a[0], measurement.a[1], measurement.a[2]);
            const sphereB = makeMeasureSphere();
            sphereB.position.set(measurement.b[0], measurement.b[1], measurement.b[2]);
            const sphereC = makeMeasureSphere();
            sphereC.position.set(measurement.c[0], measurement.c[1], measurement.c[2]);
            label.textContent = formatMeasureAngle(measurement.angle, measurementDecimals.angle);
            measureGroup.add(lineBA, lineBC, sphereA, sphereB, sphereC);
            return { type: 'angle', measurement, lineBA, lineBC, sphereA, sphereB, sphereC, label };
        }
        const sphereCenter = makeMeasureSphere();
        sphereCenter.position.set(measurement.center[0], measurement.center[1], measurement.center[2]);
        label.textContent = formatMeasureRadius(measurement.radius, measurementDecimals.length);
        measureGroup.add(sphereCenter);
        return { type: 'radius', measurement, sphereCenter, label };
    };

    const disposeMeasureVisual = (visual: MeasureVisual): void => {
        if (visual.type === 'segment') {
            visual.line.removeFromParent();
            visual.line.geometry.dispose();
            visual.sphereA.removeFromParent();
            visual.sphereB.removeFromParent();
        } else if (visual.type === 'angle') {
            visual.lineBA.removeFromParent();
            visual.lineBA.geometry.dispose();
            visual.lineBC.removeFromParent();
            visual.lineBC.geometry.dispose();
            visual.sphereA.removeFromParent();
            visual.sphereB.removeFromParent();
            visual.sphereC.removeFromParent();
        } else {
            visual.sphereCenter.removeFromParent();
        }
        visual.label.remove();
    };

    /** Refresh a reused visual's transforms and label after its state object changed. */
    const updateMeasureVisual = (visual: MeasureVisual, measurement: Measurement): void => {
        if (visual.type === 'segment' && isMeasureSegment(measurement)) {
            visual.measurement = measurement;
            setMeasureLinePoints(visual.line, measurement.a, measurement.b);
            visual.sphereA.position.set(measurement.a[0], measurement.a[1], measurement.a[2]);
            visual.sphereB.position.set(measurement.b[0], measurement.b[1], measurement.b[2]);
            visual.label.textContent = formatMeasureDistance(measurement.distance, measurementDecimals.length);
            return;
        }
        if (visual.type === 'angle' && isMeasureAngle(measurement)) {
            visual.measurement = measurement;
            setMeasureLinePoints(visual.lineBA, measurement.b, measurement.a);
            setMeasureLinePoints(visual.lineBC, measurement.b, measurement.c);
            visual.sphereA.position.set(measurement.a[0], measurement.a[1], measurement.a[2]);
            visual.sphereB.position.set(measurement.b[0], measurement.b[1], measurement.b[2]);
            visual.sphereC.position.set(measurement.c[0], measurement.c[1], measurement.c[2]);
            visual.label.textContent = formatMeasureAngle(measurement.angle, measurementDecimals.angle);
            return;
        }
        if (visual.type === 'radius' && isMeasureRadius(measurement)) {
            visual.measurement = measurement;
            visual.sphereCenter.position.set(measurement.center[0], measurement.center[1], measurement.center[2]);
            visual.label.textContent = formatMeasureRadius(measurement.radius, measurementDecimals.length);
        }
    };

    /** Reconcile the overlay objects with the pushed state (called per state change, not per frame). */
    const syncMeasureObjects = (): void => {
        const modeMeasurements = measureState.measurements.filter((measurement) => measurement.kind === measureState.mode);
        const presentIds = new Set(modeMeasurements.map((measurement) => measurement.id));
        for (const [id, visual] of [...measureVisuals]) {
            if (!presentIds.has(id)) {
                disposeMeasureVisual(visual);
                measureVisuals.delete(id);
            }
        }
        for (const measurement of modeMeasurements) {
            const existing = measureVisuals.get(measurement.id);
            if (existing === undefined) {
                measureVisuals.set(measurement.id, createMeasureVisual(measurement));
            } else if (existing.measurement !== measurement) {
                updateMeasureVisual(existing, measurement);
            }
        }
        const hasPending = measureState.active && measureState.pending !== undefined;
        const hasVertex = measureState.active && measureState.pendingVertex !== undefined;
        pendingLine.visible = false;
        pendingMarker.visible = false;
        pendingVertexMarker.visible = false;
        pendingLabel.style.display = 'none';
        if (hasPending) {
            const pendingPoint = measureState.pending as MeasurePoint3D;
            pendingMarker.position.set(pendingPoint[0], pendingPoint[1], pendingPoint[2]);
            pendingMarker.visible = true;
            if (hasVertex) {
                const vertexPoint = measureState.pendingVertex as MeasurePoint3D;
                pendingVertexMarker.position.set(vertexPoint[0], vertexPoint[1], vertexPoint[2]);
                pendingVertexMarker.visible = true;
            }
            if (measureHover !== undefined) {
                // Preview from the most recent pick: B→hover once the vertex is
                // set, otherwise A→hover.
                const anchor = hasVertex ? (measureState.pendingVertex as MeasurePoint3D) : pendingPoint;
                setMeasureLinePoints(pendingLine, anchor, measureHover);
                pendingLine.visible = true;
            }
        }
        measureGroup.visible = measureState.active || modeMeasurements.length > 0;
        measureLabelLayer.style.display = measureGroup.visible ? '' : 'none';
    };

    const measureViewProjection = new THREE.Matrix4();
    const updateMeasureOverlays = (): void => {
        if (!measureGroup.visible) {
            return;
        }
        const cam = controller.getActiveCamera();
        const rectWidth = container.clientWidth || 1;
        const rectHeight = container.clientHeight || 1;
        const viewProjection = measureViewProjection.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).elements;
        const isOrtho = (cam as unknown as { isOrthographicCamera?: boolean }).isOrthographicCamera === true;
        const markerScaleFor = (anchor: MeasurePoint3D): number => {
            if (isOrtho) {
                const ortho = cam as THREE.OrthographicCamera;
                return MEASURE_MARKER_PX / Math.max(rectHeight / Math.max(ortho.top - ortho.bottom, 1e-9), 1e-9);
            }
            const perspective = cam as THREE.PerspectiveCamera;
            const distance = Math.max(camera.position.distanceTo(new THREE.Vector3(anchor[0], anchor[1], anchor[2])), 1e-6);
            const pxPerUnit = rectHeight / (2 * Math.tan(((perspective.fov ?? 45) * Math.PI) / 360) * distance);
            return MEASURE_MARKER_PX / Math.max(pxPerUnit, 1e-9);
        };
        const positionLabel = (label: HTMLDivElement, anchor: MeasurePoint3D, text: string): { x: number; y: number } | undefined => {
            const screen = projectMeasurePoint(anchor, viewProjection, rectWidth, rectHeight);
            label.textContent = text;
            label.style.display = screen.visible ? '' : 'none';
            if (!screen.visible) {
                return undefined;
            }
            return { x: screen.x, y: screen.y };
        };
        const scaleSphere = (sphere: THREE.Mesh, point: MeasurePoint3D): void => {
            const screen = projectMeasurePoint(point, viewProjection, rectWidth, rectHeight);
            sphere.visible = screen.visible;
            const scale = markerScaleFor(point);
            sphere.scale.set(scale, scale, scale);
        };
        // Pass 1: set text, project anchors, hide labels behind the camera, and
        // collect visible candidates with their measured box sizes.
        const labelCandidates: MeasureLabelCandidate[] = [];
        for (const visual of measureVisuals.values()) {
            let anchor: MeasurePoint3D;
            let text: string;
            if (visual.type === 'segment') {
                anchor = visual.measurement.midpoint;
                text = formatMeasureDistance(visual.measurement.distance, measurementDecimals.length);
            } else if (visual.type === 'angle') {
                anchor = visual.measurement.b;
                text = formatMeasureAngle(visual.measurement.angle, measurementDecimals.angle);
            } else {
                anchor = visual.measurement.center;
                text = formatMeasureRadius(visual.measurement.radius, measurementDecimals.length);
            }
            const screen = positionLabel(visual.label, anchor, text);
            if (screen !== undefined) {
                labelCandidates.push({
                    id: visual.measurement.id,
                    x: screen.x,
                    y: screen.y,
                    width: visual.label.offsetWidth || 64,
                    height: visual.label.offsetHeight || 18
                });
            }
        }
        // Pass 2: clamp to the viewport and stack colliding labels apart,
        // deterministic in measurement order.
        const labelPlacements = layoutMeasureLabels(labelCandidates, rectWidth, rectHeight);
        for (const visual of measureVisuals.values()) {
            const placement = labelPlacements.get(visual.measurement.id);
            if (placement !== undefined) {
                visual.label.style.left = `${placement.x}px`;
                visual.label.style.top = `${placement.y}px`;
            }
        }
        for (const visual of measureVisuals.values()) {
            if (visual.type === 'segment') {
                scaleSphere(visual.sphereA, visual.measurement.a);
                scaleSphere(visual.sphereB, visual.measurement.b);
            } else if (visual.type === 'angle') {
                scaleSphere(visual.sphereA, visual.measurement.a);
                scaleSphere(visual.sphereB, visual.measurement.b);
                scaleSphere(visual.sphereC, visual.measurement.c);
            } else {
                scaleSphere(visual.sphereCenter, visual.measurement.center);
            }
        }
        if (measureState.active && measureState.pending !== undefined) {
            const pendingPoint = measureState.pending as MeasurePoint3D;
            const vertex = measureState.pendingVertex;
            const pendingScreen =
                measureState.tool === 'angle' && vertex !== undefined && measureHover !== undefined
                    ? // Live angle preview at the vertex while the third point hovers.
                      positionLabel(
                          pendingLabel,
                          vertex,
                          formatMeasureAngle(measureAngle(pendingPoint, vertex, measureHover), measurementDecimals.angle)
                      )
                    : positionLabel(
                          pendingLabel,
                          measureHover ?? pendingPoint,
                          measureHover !== undefined && measureState.tool === 'distance'
                              ? formatMeasureDistance(measureDistance(pendingPoint, measureHover), measurementDecimals.length)
                              : measureState.tool === 'radius'
                                ? 'Pick a circular edge'
                                : vertex !== undefined
                                  ? 'Pick third point'
                                  : measureState.tool === 'angle'
                                    ? 'Pick vertex (point B)'
                                    : 'Pick second point'
                      );
            if (pendingScreen !== undefined) {
                // Transient hint: clamp inside the viewport (no collision pass).
                const clamped = clampMeasureLabel(
                    pendingScreen.x,
                    pendingScreen.y,
                    pendingLabel.offsetWidth || 64,
                    pendingLabel.offsetHeight || 18,
                    rectWidth,
                    rectHeight
                );
                pendingLabel.style.left = `${clamped.x}px`;
                pendingLabel.style.top = `${clamped.y}px`;
            }
            const scale = markerScaleFor(pendingPoint);
            pendingMarker.scale.set(scale, scale, scale);
            if (vertex !== undefined) {
                const vertexScale = markerScaleFor(vertex);
                pendingVertexMarker.scale.set(vertexScale, vertexScale, vertexScale);
            }
        }
    };

    let controller: SketchModeController;

    // Dedicated viewport dimension-handle surface. The editor owns the draft
    // and descriptor; this layer only projects/draws the guide and owns one
    // captured pointer while dragging. All coordinates are container-relative
    // CSS pixels, and the camera/pointer/start value are frozen at pointerdown.
    const dimensionHandleLayer = document.createElement('div');
    dimensionHandleLayer.className = 'cad-dimension-handle-layer';
    dimensionHandleLayer.style.display = 'none';
    container.appendChild(dimensionHandleLayer);
    const dimensionHandleWitness = document.createElement('div');
    dimensionHandleWitness.className = 'cad-dimension-handle-witness';
    const dimensionHandleMirroredWitness = document.createElement('div');
    dimensionHandleMirroredWitness.className = 'cad-dimension-handle-witness cad-dimension-handle-witness-mirrored';
    const dimensionHandleMirroredGrip = document.createElement('div');
    dimensionHandleMirroredGrip.className = 'cad-dimension-handle-grip cad-dimension-handle-grip-mirrored';
    const dimensionHandleGrip = document.createElement('button');
    dimensionHandleGrip.type = 'button';
    dimensionHandleGrip.className = 'cad-dimension-handle-grip';
    const dimensionHandleReadout = document.createElement('div');
    dimensionHandleReadout.className = 'cad-dimension-handle-readout';
    const dimensionHandleAnchorDot = document.createElement('div');
    dimensionHandleAnchorDot.className = 'cad-dimension-handle-anchor';
    const dimensionHandleDisabled = document.createElement('div');
    dimensionHandleDisabled.className = 'cad-dimension-handle-unavailable';
    dimensionHandleDisabled.setAttribute('role', 'status');
    dimensionHandleDisabled.style.display = 'none';
    dimensionHandleLayer.append(
        dimensionHandleWitness,
        dimensionHandleMirroredWitness,
        dimensionHandleAnchorDot,
        dimensionHandleMirroredGrip,
        dimensionHandleGrip,
        dimensionHandleReadout,
        dimensionHandleDisabled
    );

    const dimensionHandleSession = new DimensionHandleSession();
    let activeDimensionHandle: DimensionHandleDescriptor | undefined;
    let dimensionHandleLastDragValue: number | undefined;
    let dimensionHandleCapturedPointerId: number | undefined;
    let dimensionHandleRaf: number | undefined;
    let dimensionHandlePendingPointer:
        | {
              readonly pointerId: number;
              readonly clientX: number;
              readonly clientY: number;
              readonly rawClientX: number;
              readonly rawClientY: number;
              readonly rect: DOMRect;
          }
        | undefined;
    let dimensionHandleFrozenCamera: THREE.Camera | undefined;
    let dimensionHandleFrozenRect: DOMRect | undefined;
    let dimensionHandleDragIdentity: DimensionHandleIdentity | undefined;
    let dimensionHandleAnnouncedDisabledReason: string | undefined;
    const dimensionHandleMatrix = new THREE.Matrix4();
    const dimensionHandleCameraPosition = new THREE.Vector3();
    const dimensionHandleRaycaster = new THREE.Raycaster();

    const dimensionHandleCameraFor = (cam: THREE.Camera): DimensionHandleCamera => {
        const width = Math.max(container.clientWidth || 1, 1);
        const height = Math.max(container.clientHeight || 1, 1);
        cam.updateMatrixWorld();
        cam.getWorldPosition(dimensionHandleCameraPosition);
        const viewProjection = dimensionHandleMatrix.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).elements;
        const isOrtho = (cam as unknown as { isOrthographicCamera?: boolean }).isOrthographicCamera === true;
        if (isOrtho) {
            const ortho = cam as THREE.OrthographicCamera;
            return {
                position: {
                    x: dimensionHandleCameraPosition.x,
                    y: dimensionHandleCameraPosition.y,
                    z: dimensionHandleCameraPosition.z
                },
                projection: 'orthographic',
                orthoWorldHeight: Math.max((ortho.top - ortho.bottom) / Math.max(ortho.zoom, 1e-9), 1e-9),
                viewportWidth: width,
                viewportHeight: height,
                viewProjection: Array.from(viewProjection)
            };
        }
        const perspective = cam as THREE.PerspectiveCamera;
        return {
            position: {
                x: dimensionHandleCameraPosition.x,
                y: dimensionHandleCameraPosition.y,
                z: dimensionHandleCameraPosition.z
            },
            projection: 'perspective',
            fovYDegrees: perspective.fov,
            viewportWidth: width,
            viewportHeight: height,
            viewProjection: Array.from(viewProjection)
        };
    };

    const dimensionPointerRay = (
        clientX: number,
        clientY: number,
        rect: DOMRect,
        frozenCamera: THREE.Camera
    ): { readonly origin: { x: number; y: number; z: number }; readonly direction: { x: number; y: number; z: number } } | undefined => {
        if (rect.width <= 0 || rect.height <= 0) {
            return undefined;
        }
        const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
        try {
            dimensionHandleRaycaster.setFromCamera(ndc, frozenCamera);
        } catch {
            return undefined;
        }
        const origin = dimensionHandleRaycaster.ray.origin;
        const direction = dimensionHandleRaycaster.ray.direction;
        if (
            !Number.isFinite(origin.x) ||
            !Number.isFinite(origin.y) ||
            !Number.isFinite(origin.z) ||
            !Number.isFinite(direction.x) ||
            !Number.isFinite(direction.y) ||
            !Number.isFinite(direction.z)
        ) {
            return undefined;
        }
        return {
            origin: { x: origin.x, y: origin.y, z: origin.z },
            direction: { x: direction.x, y: direction.y, z: direction.z }
        };
    };

    const dimensionHandleIsViewDisabled = (
        descriptor: ValidDimensionHandleDescriptor,
        cameraInfo: DimensionHandleCamera
    ): { readonly reason?: string; readonly anchorVisible: boolean } => {
        const exploded = explodeFactor > 0;
        const clipped =
            sectionClip !== undefined && !isPointRetained(sectionClip, descriptor.anchor.x, descriptor.anchor.y, descriptor.anchor.z);
        const projected = projectDimensionWorldPoint(descriptor.anchor, cameraInfo);
        const behindCamera = !projected.visible;
        const reason = dimensionHandleViewDisabledReason({
            exploded,
            anchorClippedBySection: clipped,
            anchorBehindCamera: behindCamera
        });
        return { reason, anchorVisible: projected.visible };
    };

    const positionDimensionHandleLine = (
        element: HTMLDivElement,
        from: { readonly x: number; readonly y: number },
        to: { readonly x: number; readonly y: number }
    ): void => {
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const length = Math.hypot(dx, dy);
        element.style.display = length > 0.5 ? '' : 'none';
        element.style.left = `${from.x}px`;
        element.style.top = `${from.y}px`;
        element.style.width = `${Math.max(length, 0)}px`;
        element.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
    };

    const updateDimensionHandleOverlay = (): void => {
        const descriptor = activeDimensionHandle;
        if (descriptor === undefined) {
            dimensionHandleLayer.style.display = 'none';
            dimensionHandleAnnouncedDisabledReason = undefined;
            return;
        }
        dimensionHandleLayer.style.display = 'block';
        const cam = controller?.getActiveCamera?.() ?? camera;
        const cameraInfo = dimensionHandleCameraFor(cam);
        if (!descriptor.valid) {
            dimensionHandleGrip.style.display = 'none';
            dimensionHandleMirroredGrip.style.display = 'none';
            dimensionHandleWitness.style.display = 'none';
            dimensionHandleMirroredWitness.style.display = 'none';
            dimensionHandleAnchorDot.style.display = 'none';
            dimensionHandleReadout.style.display = 'none';
            dimensionHandleDisabled.style.display = '';
            dimensionHandleDisabled.textContent = descriptor.disabledReason;
            dimensionHandleDisabled.style.left = `${Math.round(cameraInfo.viewportWidth / 2)}px`;
            dimensionHandleDisabled.style.top = `12px`;
            return;
        }
        const viewCheck = dimensionHandleIsViewDisabled(descriptor, cameraInfo);
        if (viewCheck.reason !== undefined) {
            dimensionHandleGrip.style.display = 'none';
            dimensionHandleMirroredGrip.style.display = 'none';
            dimensionHandleWitness.style.display = 'none';
            dimensionHandleMirroredWitness.style.display = 'none';
            dimensionHandleAnchorDot.style.display = 'none';
            dimensionHandleReadout.style.display = 'none';
            dimensionHandleDisabled.style.display = '';
            dimensionHandleDisabled.textContent = viewCheck.reason;
            dimensionHandleDisabled.style.left = `${Math.round(cameraInfo.viewportWidth / 2)}px`;
            dimensionHandleDisabled.style.top = `12px`;
            if (dimensionHandleAnnouncedDisabledReason !== viewCheck.reason) {
                dimensionHandleAnnouncedDisabledReason = viewCheck.reason;
                descriptor.callbacks.announce?.(viewCheck.reason);
            }
            return;
        }
        dimensionHandleAnnouncedDisabledReason = undefined;
        dimensionHandleDisabled.style.display = 'none';
        const value =
            dimensionHandleLastDragValue !== undefined && dimensionHandleSession.isDragging
                ? dimensionHandleLastDragValue
                : descriptor.value;
        let geometry;
        try {
            geometry = dimensionHandleGeometry(descriptor, value);
        } catch {
            dimensionHandleGrip.style.display = 'none';
            dimensionHandleMirroredGrip.style.display = 'none';
            dimensionHandleWitness.style.display = 'none';
            dimensionHandleMirroredWitness.style.display = 'none';
            dimensionHandleAnchorDot.style.display = 'none';
            dimensionHandleReadout.style.display = 'none';
            dimensionHandleDisabled.style.display = '';
            dimensionHandleDisabled.textContent = 'The dimension handle could not be projected.';
            dimensionHandleDisabled.style.left = `${Math.round(cameraInfo.viewportWidth / 2)}px`;
            dimensionHandleDisabled.style.top = '12px';
            return;
        }
        const anchorScreen = projectDimensionWorldPoint(geometry.anchor, cameraInfo);
        const handleScreen = projectDimensionWorldPoint(geometry.handle, cameraInfo);
        if (!anchorScreen.visible || !handleScreen.visible) {
            dimensionHandleGrip.style.display = 'none';
            dimensionHandleMirroredGrip.style.display = 'none';
            dimensionHandleWitness.style.display = 'none';
            dimensionHandleMirroredWitness.style.display = 'none';
            dimensionHandleAnchorDot.style.display = 'none';
            dimensionHandleReadout.style.display = 'none';
            dimensionHandleDisabled.style.display = '';
            dimensionHandleDisabled.textContent = 'The dimension handle anchor is behind the camera.';
            dimensionHandleDisabled.style.left = `${Math.round(cameraInfo.viewportWidth / 2)}px`;
            dimensionHandleDisabled.style.top = '12px';
            return;
        }
        const clampX = (x: number): number => Math.min(Math.max(x, 8), cameraInfo.viewportWidth - 8);
        const clampY = (y: number): number => Math.min(Math.max(y, 8), cameraInfo.viewportHeight - 8);
        const handlePos = { x: clampX(handleScreen.x), y: clampY(handleScreen.y) };
        const anchorPos = { x: anchorScreen.x, y: anchorScreen.y };
        dimensionHandleAnchorDot.style.display = '';
        dimensionHandleAnchorDot.style.left = `${anchorPos.x}px`;
        dimensionHandleAnchorDot.style.top = `${anchorPos.y}px`;
        positionDimensionHandleLine(dimensionHandleWitness, anchorPos, handlePos);
        dimensionHandleGrip.style.display = '';
        dimensionHandleGrip.style.left = `${handlePos.x}px`;
        dimensionHandleGrip.style.top = `${handlePos.y}px`;
        dimensionHandleGrip.disabled = false;
        dimensionHandleGrip.setAttribute('aria-label', `${geometry.label}. Drag to adjust.`);
        dimensionHandleGrip.dataset.fieldKind = descriptor.fieldKind;
        dimensionHandleGrip.dataset.editorToken = descriptor.editorToken;
        const axisDx = handlePos.x - anchorPos.x;
        const axisDy = handlePos.y - anchorPos.y;
        dimensionHandleGrip.style.cursor = Math.abs(axisDy) > Math.abs(axisDx) ? 'ns-resize' : 'ew-resize';
        if (geometry.mirroredHandle !== undefined) {
            const mirroredScreen = projectDimensionWorldPoint(geometry.mirroredHandle, cameraInfo);
            if (mirroredScreen.visible) {
                const mirroredPos = { x: clampX(mirroredScreen.x), y: clampY(mirroredScreen.y) };
                positionDimensionHandleLine(dimensionHandleMirroredWitness, anchorPos, mirroredPos);
                dimensionHandleMirroredGrip.style.display = '';
                dimensionHandleMirroredGrip.style.left = `${mirroredPos.x}px`;
                dimensionHandleMirroredGrip.style.top = `${mirroredPos.y}px`;
            } else {
                dimensionHandleMirroredGrip.style.display = 'none';
                dimensionHandleMirroredWitness.style.display = 'none';
            }
        } else {
            dimensionHandleMirroredGrip.style.display = 'none';
            dimensionHandleMirroredWitness.style.display = 'none';
        }
        dimensionHandleReadout.style.display = '';
        dimensionHandleReadout.textContent = geometry.readout;
        dimensionHandleReadout.style.left = `${clampX(handlePos.x + 16)}px`;
        dimensionHandleReadout.style.top = `${clampY(handlePos.y - 28)}px`;
    };

    const clearDimensionHandleDragState = (): void => {
        if (dimensionHandleRaf !== undefined) {
            cancelAnimationFrame(dimensionHandleRaf);
            dimensionHandleRaf = undefined;
        }
        dimensionHandlePendingPointer = undefined;
        if (dimensionHandleCapturedPointerId !== undefined) {
            const pointerId = dimensionHandleCapturedPointerId;
            dimensionHandleCapturedPointerId = undefined;
            try {
                if (dimensionHandleGrip.hasPointerCapture(pointerId)) {
                    dimensionHandleGrip.releasePointerCapture(pointerId);
                }
            } catch {
                // Capture may already be gone.
            }
        }
        dimensionHandleFrozenCamera = undefined;
        dimensionHandleFrozenRect = undefined;
        dimensionHandleDragIdentity = undefined;
        dimensionHandleLastDragValue = undefined;
        if (dimensionHandleDragging) {
            dimensionHandleDragging = false;
            applyControlsEnabled();
        }
        updateDimensionHandleOverlay();
    };

    const processDimensionHandlePendingMove = (): void => {
        const pending = dimensionHandlePendingPointer;
        dimensionHandlePendingPointer = undefined;
        if (pending === undefined || !dimensionHandleSession.isDragging) {
            return;
        }
        const frozenCamera = dimensionHandleFrozenCamera;
        if (frozenCamera === undefined) {
            return;
        }
        const ray = dimensionPointerRay(pending.rawClientX, pending.rawClientY, pending.rect, frozenCamera);
        const pointer: DimensionHandlePointer = {
            pointerId: pending.pointerId,
            clientX: pending.clientX,
            clientY: pending.clientY,
            ...(ray !== undefined ? { ray } : {})
        };
        const result = dimensionHandleSession.move(pointer, dimensionHandleDragIdentity);
        if (result.kind === 'update') {
            dimensionHandleLastDragValue = result.update.value;
            if (result.update.changed) {
                dimensionHandleReadout.textContent = result.update.readout;
            }
            updateDimensionHandleOverlay();
        } else if (result.kind === 'stale') {
            clearDimensionHandleDragState();
        }
    };

    const onDimensionHandlePointerDown = (event: PointerEvent): void => {
        if (event.button !== 0 || event.pointerId === undefined || dimensionHandleSession.isDragging) {
            return;
        }
        const descriptor = activeDimensionHandle;
        if (descriptor === undefined || !descriptor.valid) {
            return;
        }
        const cam = controller.getActiveCamera();
        const cameraInfo = dimensionHandleCameraFor(cam);
        const viewCheck = dimensionHandleIsViewDisabled(descriptor, cameraInfo);
        if (viewCheck.reason !== undefined) {
            descriptor.callbacks.announce?.(viewCheck.reason);
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        const rect = container.getBoundingClientRect();
        const frozen = cam.clone() as THREE.Camera;
        frozen.position.copy(cam.position);
        frozen.quaternion.copy(cam.quaternion);
        frozen.scale.copy(cam.scale);
        frozen.matrixWorld.copy(cam.matrixWorld);
        frozen.matrixWorldInverse.copy(cam.matrixWorldInverse);
        frozen.projectionMatrix.copy(cam.projectionMatrix);
        frozen.projectionMatrixInverse.copy(cam.projectionMatrixInverse);
        const ray = dimensionPointerRay(event.clientX, event.clientY, rect, frozen);
        const pointer: DimensionHandlePointer = {
            pointerId: event.pointerId,
            clientX: event.clientX - rect.left,
            clientY: event.clientY - rect.top,
            ...(ray !== undefined ? { ray } : {})
        };
        const identity = dimensionHandleIdentityOf(descriptor);
        const started = dimensionHandleSession.begin(descriptor, cameraInfo, pointer, { screenRulerDirection: { x: 0, y: -1 } }, identity);
        if (started.kind !== 'started') {
            if (started.kind === 'unavailable') {
                descriptor.callbacks.announce?.(started.reason);
            }
            return;
        }
        dimensionHandleDragging = true;
        dimensionHandleFrozenCamera = frozen;
        dimensionHandleFrozenRect = rect;
        dimensionHandleDragIdentity = identity;
        dimensionHandleLastDragValue = descriptor.value;
        dimensionHandleCapturedPointerId = event.pointerId;
        try {
            dimensionHandleGrip.setPointerCapture(event.pointerId);
        } catch {
            // Pointer capture is best-effort; window blur/up still clean up.
        }
        applyControlsEnabled();
        dimensionHandleGrip.classList.add('dragging');
        descriptor.callbacks.announce?.(`Adjusting ${descriptor.label ?? descriptor.fieldKind}.`);
        updateDimensionHandleOverlay();
    };

    const onDimensionHandlePointerMove = (event: PointerEvent): void => {
        if (!dimensionHandleSession.isDragging || event.pointerId !== dimensionHandleSession.activePointerId) {
            return;
        }
        const rect = dimensionHandleFrozenRect ?? container.getBoundingClientRect();
        dimensionHandlePendingPointer = {
            pointerId: event.pointerId,
            clientX: event.clientX - rect.left,
            clientY: event.clientY - rect.top,
            rawClientX: event.clientX,
            rawClientY: event.clientY,
            rect
        };
        event.preventDefault();
        if (dimensionHandleRaf === undefined) {
            dimensionHandleRaf = requestAnimationFrame(() => {
                dimensionHandleRaf = undefined;
                processDimensionHandlePendingMove();
            });
        }
    };

    const onDimensionHandlePointerUp = (event: PointerEvent): void => {
        if (!dimensionHandleSession.isDragging || event.pointerId !== dimensionHandleSession.activePointerId) {
            return;
        }
        event.preventDefault();
        processDimensionHandlePendingMove();
        dimensionHandleSession.end(event.pointerId, dimensionHandleDragIdentity);
        dimensionHandleGrip.classList.remove('dragging');
        clearDimensionHandleDragState();
    };

    const onDimensionHandleLostCapture = (event: PointerEvent): void => {
        if (!dimensionHandleSession.isDragging || event.pointerId !== dimensionHandleSession.activePointerId) {
            return;
        }
        processDimensionHandlePendingMove();
        dimensionHandleSession.lostCapture(event.pointerId);
        dimensionHandleGrip.classList.remove('dragging');
        clearDimensionHandleDragState();
    };

    const onDimensionHandleWindowBlur = (): void => {
        if (!dimensionHandleSession.isDragging) {
            return;
        }
        dimensionHandleSession.blur();
        dimensionHandleGrip.classList.remove('dragging');
        clearDimensionHandleDragState();
    };

    dimensionHandleGrip.addEventListener('pointerdown', onDimensionHandlePointerDown);
    dimensionHandleGrip.addEventListener('pointermove', onDimensionHandlePointerMove);
    dimensionHandleGrip.addEventListener('pointerup', onDimensionHandlePointerUp);
    dimensionHandleGrip.addEventListener('pointercancel', onDimensionHandleLostCapture);
    dimensionHandleGrip.addEventListener('lostpointercapture', onDimensionHandleLostCapture);
    window.addEventListener('blur', onDimensionHandleWindowBlur);

    const setDimensionHandle = (descriptor: DimensionHandleDescriptor | undefined): void => {
        if (descriptor === undefined) {
            if (dimensionHandleSession.isDragging) {
                dimensionHandleSession.editorClose();
                dimensionHandleGrip.classList.remove('dragging');
                clearDimensionHandleDragState();
            }
            activeDimensionHandle = undefined;
            updateDimensionHandleOverlay();
            return;
        }
        if (dimensionHandleSession.isDragging) {
            const activeIdentity = dimensionHandleSession.activeIdentity;
            const nextIdentity = dimensionHandleIdentityOf(descriptor);
            if (!descriptor.valid || (activeIdentity !== undefined && !isDimensionHandleIdentityCurrent(activeIdentity, nextIdentity))) {
                dimensionHandleSession.finish('geometry-change');
                dimensionHandleGrip.classList.remove('dragging');
                clearDimensionHandleDragState();
            }
        }
        activeDimensionHandle = descriptor;
        dimensionHandleLastDragValue = undefined;
        updateDimensionHandleOverlay();
    };

    const renderScene = (): void => {
        const cam = controller.getActiveCamera();
        // World-origin axes are document-mode chrome that need a loaded model:
        // a sketch session hides the group, and an empty viewport (no document
        // or an empty/reset document with no tessellation) never shows it.
        const hasLoadedModel = currentTessData !== undefined && meshes.length > 0;
        originAxesGroup.visible = originAxesEnabled && hasLoadedModel && !controller.isActive && !originAxesSuppressed;
        ghostGroup.visible = ghostMeshes.length > 0 && !controller.isActive;
        // Clip planes follow the scene scale on every render (build, fit,
        // dolly, orbit, zoom): a fixed far plane clips any model larger than
        // ~5.8 km (the tokamak's 6.4 km diagonal) and a fixed 1e6 near/far
        // ratio z-fights concentric shells. Sketch mode keeps its own ortho
        // frustum, so only the perspective model camera is re-fit.
        if (cam === camera) {
            const clip = computeClipPlanes(camera.position.distanceTo(controls.target), Math.max(lastDiag, ghostDiag) / 2);
            if (camera.near !== clip.near || camera.far !== clip.far) {
                camera.near = clip.near;
                camera.far = clip.far;
                camera.updateProjectionMatrix();
            }
        }
        // Camera matrices must be fresh before the overlay projection math, and
        // the overlays must be updated BEFORE the paint: with render-on-demand
        // there is no next frame to correct a stale one, so painting first would
        // flash newly created measure markers at their initial unit scale.
        cam.updateMatrixWorld();
        updateMeasureOverlays();
        updateDimensionHandleOverlay();
        renderer.render(scene, cam);
        updateViewCube();
    };
    controller = new SketchModeController(container, scene, renderer, controls, renderScene, {
        modelGroup,
        messageService,
        documentStore,
        mainCamera: camera
    });
    onControllerReady(controller, camera);

    const setOriginAxes = (axes: OriginAxesVisibility, suppressed = false): void => {
        originAxesEnabled = axes.enabled;
        originAxesSuppressed = suppressed;
        originAxisLines[0].visible = axes.x;
        originAxisLines[1].visible = axes.y;
        originAxisLines[2].visible = axes.z;
        renderScene();
    };
    setOriginAxes(initialOriginAxes);

    const applyCurveHighlight = (): void => {
        for (const line of curveLines) {
            const id = line.userData.curveId;
            const highlighted = id === selectedCurveId || id === curvePickHoverId;
            const material = highlighted ? curveLineHighlightMaterial : curveLineMaterial;
            if (line.material !== material) {
                line.material = material;
            }
        }
    };

    const applyHighlight = (): void => {
        bodyMaterial.color.copy(baseColor);
        highlightMaterial.color.copy(selectedColor);
        const highlightIds = currentSelection.solidIds ?? (currentSelection.solidId !== undefined ? [currentSelection.solidId] : []);
        for (const mesh of meshes) {
            const data = mesh.userData;
            // A selection with only a solidId (outline-panel row click) highlights
            // every face of the solid; a viewport pick stays face-precise.
            const isSelected =
                highlightIds.includes(data.solidId as number) &&
                (currentSelection.faceId === undefined || data.faceId === currentSelection.faceId);
            // Selection always uses the shared highlight material; otherwise an
            // overridden body renders with its private appearance material.
            const material = isSelected ? highlightMaterial : (appearanceMaterial(data.bodyId) ?? bodyMaterial);
            if (mesh.material !== material) {
                mesh.material = material;
            }
        }
        applyCurveHighlight();
        renderScene();
    };

    // Single source of truth for all material fiddling: shading-mode changes,
    // ghost-opacity changes, section changes, and fresh rebuilds funnel through
    // here so the active mode, opacity, and clipping plane survive model rebuilds.
    const clearRepairPreviewOverlay = (): void => {
        while (repairPreviewGroup.children.length > 0) {
            repairPreviewGroup.remove(repairPreviewGroup.children[0]);
        }
        for (const material of repairPreviewMaterials) {
            material.dispose();
        }
        repairPreviewMaterials = [];
    };

    const computeSectionPlanes = (): THREE.Plane[] | null => {
        const previousKey = sectionKey;
        const nextClip =
            activeSection !== undefined && currentTessData !== undefined
                ? sectionClipFromState(activeSection, currentTessData.boundingBox)
                : undefined;
        const nextKey = sectionClipKey(activeSection, currentTessData?.boundingBox);
        sectionClip = nextClip;
        sectionFilter = nextClip === undefined ? undefined : createSectionHitFilter(nextClip);
        if (nextKey !== previousKey) {
            sectionKey = nextKey;
            retainedBoundsCache.clear();
            closeViewportOverlays();
            faceHighlighter.clear();
            edgeHighlighter.clear();
            selectionHoverEdge = undefined;
            selectionHoverVertex = undefined;
            curvePickHoverId = undefined;
            measureHover = undefined;
            if (activeSelectionDetail !== undefined) {
                clearActiveSelectionDetail(true);
            }
        }
        if (nextClip === undefined) {
            return null;
        }
        return [new THREE.Plane(new THREE.Vector3(...nextClip.plane.normal), nextClip.plane.constant)];
    };
    const applyShading = (): void => {
        const clippingPlanes = computeSectionPlanes();
        faceHighlighter.setClippingPlanes(clippingPlanes);
        edgeHighlighter.setClippingPlanes(clippingPlanes);
        const flags = meshShadingFlags(shading, ghostOpacity);
        // Flags are role-wide: bodies without overrides share the two core
        // materials, so the shading mode lands on the materials directly;
        // per-mesh state is visibility only (plus hidden solids).
        for (const material of [bodyMaterial, highlightMaterial]) {
            material.wireframe = flags.wireframe;
            material.transparent = flags.transparent;
            material.opacity = flags.opacity;
            material.depthWrite = flags.depthWrite;
            material.clippingPlanes = clippingPlanes;
            material.needsUpdate = true;
        }
        ghostCandidateMaterial.clippingPlanes = clippingPlanes;
        ghostChangedMaterial.clippingPlanes = clippingPlanes;
        ghostCandidateMaterial.needsUpdate = true;
        ghostChangedMaterial.needsUpdate = true;
        // Per-body appearance materials follow the same flags, except that a
        // body opacity applies in `shaded` mode only: x-ray/ghost opacity wins,
        // and shaded-wireframe/edges-only keep full opacity (edges stay
        // readable over a translucent solid).
        for (const entry of bodyAppearanceMaterials.values()) {
            const material = entry.material;
            const appearanceOpacity = shading === 'shaded' ? entry.opacity : undefined;
            material.wireframe = flags.wireframe;
            material.transparent = appearanceOpacity !== undefined ? appearanceOpacity < 1 : flags.transparent;
            material.opacity = appearanceOpacity ?? flags.opacity;
            material.depthWrite = appearanceOpacity !== undefined && appearanceOpacity < 1 ? false : flags.depthWrite;
            material.clippingPlanes = clippingPlanes;
            material.needsUpdate = true;
        }
        for (const mesh of meshes) {
            mesh.visible = flags.faceVisible && !hiddenSolidIds.has(mesh.userData.solidId as number);
        }
        for (const line of edgeLines) {
            line.visible = !hiddenSolidIds.has(line.userData.solidId as number);
        }
        applyCurveVisibility();
        edgeLineMaterial.clippingPlanes = clippingPlanes;
        edgeLineMaterial.needsUpdate = true;
        curveLineMaterial.clippingPlanes = clippingPlanes;
        curveLineMaterial.needsUpdate = true;
        curveLineHighlightMaterial.clippingPlanes = clippingPlanes;
        curveLineHighlightMaterial.needsUpdate = true;
        applyHighlight();
    };

    const setRepairPreviewRequest = (request?: RepairPreviewRequest): void => {
        clearRepairPreviewOverlay();
        if (request === undefined || request.resolution.status !== 'unique') {
            renderScene();
            return;
        }
        const target = request.resolution.target;
        modelGroup.updateMatrixWorld(true);
        const planes = computeSectionPlanes();
        if (target.kind === 'face') {
            const source = meshes.find(
                (mesh) =>
                    mesh.userData.solidId === target.solidId &&
                    mesh.userData.faceId === target.faceId &&
                    (target.occurrenceId === undefined || (mesh.userData.instanceId as string | undefined) === target.occurrenceId)
            );
            if (source !== undefined) {
                const material = new THREE.MeshBasicMaterial({
                    color: new THREE.Color('#ffb74d'),
                    transparent: true,
                    opacity: 0.5,
                    depthTest: true,
                    depthWrite: false,
                    side: THREE.DoubleSide,
                    polygonOffset: true,
                    polygonOffsetFactor: -1,
                    polygonOffsetUnits: -1
                });
                material.clippingPlanes = planes;
                material.needsUpdate = true;
                repairPreviewMaterials.push(material);
                const overlay = new THREE.Mesh(source.geometry, material);
                overlay.name = 'cad-repair-preview-face';
                overlay.matrixAutoUpdate = false;
                overlay.matrix.copy(source.matrixWorld);
                overlay.renderOrder = 1001;
                repairPreviewGroup.add(overlay);
            }
        } else {
            const ids = new Set<number>(target.duplicateEdgeIds ?? (target.edgeId !== undefined ? [target.edgeId] : [target.rowId]));
            if (target.edgeId !== undefined) {
                ids.add(target.edgeId);
            }
            const sources = edgeLines.filter((line) => line.userData.solidId === target.solidId && ids.has(line.userData.edgeId as number));
            for (const source of sources) {
                const material = new THREE.LineBasicMaterial({
                    color: new THREE.Color('#ffb74d'),
                    transparent: true,
                    opacity: 0.95,
                    depthTest: true
                });
                material.clippingPlanes = planes;
                material.needsUpdate = true;
                repairPreviewMaterials.push(material);
                const overlay = new THREE.Line(source.geometry, material);
                overlay.name = 'cad-repair-preview-edge';
                overlay.matrixAutoUpdate = false;
                overlay.matrix.copy(source.matrixWorld);
                overlay.renderOrder = 1002;
                repairPreviewGroup.add(overlay);
            }
        }
        renderScene();
    };

    /**
     * Sweep/pipe path consumptions behind the current document: which body
     * each curve builds. Suppressed features build nothing, so they never
     * keep a curve visible.
     */
    const collectCurvePathUsers = (): CurvePathUser[] => {
        const users: CurvePathUser[] = [];
        for (const feature of documentStore.document?.features ?? []) {
            if ((feature.type === 'sweep' || feature.type === 'pipe') && !feature.suppressed) {
                const pathCurveId = (feature.params as Record<string, unknown>).pathCurveId;
                if (typeof pathCurveId === 'string' && pathCurveId.length > 0) {
                    users.push({ curveId: pathCurveId, bodyId: feature.body });
                }
            }
        }
        return users;
    };

    /**
     * Curves are construction geometry with no solid of their own: a curve
     * hides exactly when every body consuming it as a sweep/pipe path is
     * fully hidden (hiding copper must not leave its centerline floating in
     * an empty viewport). Runs inside `applyShading`, so every visibility
     * funnel — rebuilds, hidden-set changes, shading/section switches —
     * keeps curves in sync.
     */
    const applyCurveVisibility = (): void => {
        const solidToBody = new Map<number, string>();
        for (const mesh of meshes) {
            if (typeof mesh.userData.bodyId === 'string') {
                solidToBody.set(mesh.userData.solidId as number, mesh.userData.bodyId);
            }
        }
        const visible = visibleCurveIds(
            curveLines.map((line) => line.userData.curveId as string),
            collectCurvePathUsers(),
            solidToBody,
            hiddenSolidIds
        );
        for (const line of curveLines) {
            line.visible = visible.has(line.userData.curveId as string);
        }
    };

    /**
     * Raycast targets that respect the current shading mode and the hidden
     * solids set: three.js renders invisible objects never, but its raycaster
     * still hits them, so picking must filter explicitly.
     */
    const pickableMeshes = (): THREE.Mesh[] =>
        shading === 'edgesOnly' ? [] : meshes.filter((mesh) => !hiddenSolidIds.has(mesh.userData.solidId as number));
    const pickableEdgeLines = (): THREE.Line[] => edgeLines.filter((line) => !hiddenSolidIds.has(line.userData.solidId as number));
    /** Hidden curves are invisible but still raycastable — filter explicitly. */
    const pickableCurveLines = (): THREE.Line[] => curveLines.filter((line) => line.visible);

    /**
     * Face meshes pooled by content-based reuse key across rebuilds. Unchanged
     * faces keep their BufferGeometry between rebuilds; only added faces pay
     * geometry construction. The pool always mirrors `previousTessData` exactly
     * (one mesh per face entry), which is what {@link planFaceReuse} plans
     * against.
     */
    let meshPool = new Map<string, THREE.Mesh[]>();
    let previousTessData: TessData | undefined;

    const disposePooledMeshes = (): void => {
        for (const bucket of meshPool.values()) {
            for (const mesh of bucket) {
                modelGroup.remove(mesh);
                for (const group of instanceGroups) {
                    group.remove(mesh);
                }
                mesh.geometry.dispose();
            }
        }
        meshPool = new Map();
        meshes = [];
        for (const group of instanceGroups) {
            modelGroup.remove(group);
        }
        instanceGroups = [];
    };

    /**
     * Per-instance scene groups. Each assembly instance gets a
     * `THREE.Group` carrying its solved Mat4; meshes keep shared
     * BufferGeometry (see `shareAssemblyGeometries`) and per-instance
     * `userData = { instanceId, solidId, faceId }`. Single-part payloads
     * (no `instanceId` on any face) render exactly as before, with meshes
     * parented directly to the model group.
     */
    let instanceGroups: THREE.Group[] = [];

    const applyInstanceGroups = (): void => {
        poseRevision++;
        retainedBoundsCache.clear();
        for (const group of instanceGroups) {
            modelGroup.remove(group);
        }
        instanceGroups = [];
        for (const mesh of meshes) {
            modelGroup.remove(mesh);
        }
        const assembly = documentStore.document !== undefined ? getAssemblySection(documentStore.document) : undefined;
        let transforms: Map<string, import('../../../common/assembly-document').Mat4> | undefined;
        if (assembly !== undefined) {
            try {
                transforms = solveAssemblyTransforms(assembly);
            } catch {
                transforms = undefined;
            }
        }
        const groups = new Map<string, THREE.Group>();
        for (const mesh of meshes) {
            const instanceId = mesh.userData.instanceId as string | undefined;
            if (typeof instanceId !== 'string' || instanceId === '' || transforms === undefined) {
                modelGroup.add(mesh);
                continue;
            }
            let group = groups.get(instanceId);
            if (group === undefined) {
                group = new THREE.Group();
                group.name = `cad-instance-${instanceId}`;
                const matrix = transforms.get(instanceId);
                if (matrix !== undefined) {
                    // Row-major Mat4 → three.js column-major Matrix4.
                    group.matrixAutoUpdate = false;
                    group.matrix.set(
                        matrix[0],
                        matrix[1],
                        matrix[2],
                        matrix[3],
                        matrix[4],
                        matrix[5],
                        matrix[6],
                        matrix[7],
                        matrix[8],
                        matrix[9],
                        matrix[10],
                        matrix[11],
                        matrix[12],
                        matrix[13],
                        matrix[14],
                        matrix[15]
                    );
                }
                modelGroup.add(group);
                groups.set(instanceId, group);
                instanceGroups.push(group);
            }
            group.add(mesh);
        }
    };

    /**
     * Share one BufferGeometry per source face across instances: meshes whose
     * `<sourcePart>#<bodyId>::<faceFingerprint>` key matches reuse the first
     * mesh's geometry (the reuse pool already shares across rebuilds; this
     * shares within a build across instance groups).
     */
    const shareAssemblyGeometries = (liveMeshes: THREE.Mesh[]): void => {
        const assembly = documentStore.document !== undefined ? getAssemblySection(documentStore.document) : undefined;
        if (assembly === undefined) {
            return;
        }
        const partByInstance = new Map(assembly.instances.map((i) => [i.id, i.part]));
        const shared = new Map<string, THREE.BufferGeometry>();
        for (const mesh of liveMeshes) {
            const instanceId = mesh.userData.instanceId as string | undefined;
            if (typeof instanceId !== 'string' || instanceId === '') {
                continue;
            }
            const part = partByInstance.get(instanceId) ?? instanceId;
            const key = `${part}#${(mesh.userData.bodyId as string | undefined) ?? ''}::${mesh.userData.reuseKey as string}`;
            const existing = shared.get(key);
            if (existing !== undefined && existing !== mesh.geometry) {
                mesh.geometry.dispose();
                mesh.geometry = existing;
            } else {
                shared.set(key, mesh.geometry);
            }
        }
    };

    /**
     * Apply the explode offsets as object positions (faces AND the edge lines
     * of the same solid move together; document-level curve lines carry no
     * solid id and stay pinned at the origin so reused pooled state can never
     * strand them). Raycast picking uses world matrices, so it keeps working
     * on exploded geometry. Factor 0 resets every transform to the origin —
     * reused pooled meshes may carry a stale position from a previous explode,
     * so the zero write is unconditional.
     */
    const applyExplode = (): void => {
        poseRevision++;
        retainedBoundsCache.clear();
        if (explodeFactor <= 0 || currentTessData === undefined) {
            for (const mesh of meshes) {
                mesh.position.set(0, 0, 0);
            }
            for (const line of edgeLines) {
                line.position.set(0, 0, 0);
            }
            for (const line of curveLines) {
                line.position.set(0, 0, 0);
            }
            return;
        }
        if (explodeGroups === undefined || explodeSolidGroup === undefined) {
            const order = new Map<string, number>();
            const document = documentStore.document;
            document?.assembly?.instances.forEach((instance, index) => order.set(instance.id, index));
            document?.bodies.forEach((body, index) => order.set(body.id, index));
            const computed = collectExplodeGroups(currentTessData.faces, order);
            explodeGroups = computed.groups;
            explodeSolidGroup = computed.solidGroup;
        }
        explodeOffsets ??= planGroupedExplodeOffsets(explodeGroups, currentTessData.boundingBox, 1, explodeDirection);
        const offsets = explodeOffsets;
        for (const mesh of meshes) {
            const key = mesh.userData.instanceId ?? mesh.userData.bodyId ?? `solid:${mesh.userData.solidId}`;
            const offset = offsets.get(key);
            mesh.position.set(offset?.[0] ?? 0, offset?.[1] ?? 0, offset?.[2] ?? 0).multiplyScalar(explodeFactor);
        }
        for (const line of edgeLines) {
            const key = explodeSolidGroup.get(line.userData.solidId as number);
            const offset = key !== undefined ? offsets.get(key) : undefined;
            line.position.set(offset?.[0] ?? 0, offset?.[1] ?? 0, offset?.[2] ?? 0).multiplyScalar(explodeFactor);
        }
        for (const line of curveLines) {
            line.position.set(0, 0, 0);
        }
    };

    // Right-click overlays anchored over the canvas. Their contents reference
    // scene meshes, so a model change (or unmount) must dismiss them. The
    // candidate list is captured from the last context-menu raycast for the
    // Select Other action and cleared whenever the menu is dismissed.
    let closeContextMenu: (() => void) | undefined;
    let closeSelectOtherMenu: (() => void) | undefined;
    let contextMenuCandidates: readonly FacePickCandidate[] = [];
    const closeViewportOverlays = (): void => {
        closeContextMenu?.();
        closeContextMenu = undefined;
        closeSelectOtherMenu?.();
        closeSelectOtherMenu = undefined;
        contextMenuCandidates = [];
    };

    const buildModel = (data?: TessData): void => {
        clearRepairPreviewOverlay();
        if (data === undefined || documentStore.documentEpoch !== cameraHistoryEpoch) {
            cameraHistory.clear();
            cameraHistoryEpoch = documentStore.documentEpoch;
        }
        // A rebuild is a new geometry generation: transient picked details
        // never survive it (their ids are positional).
        selectionGeneration += 1;
        selectionExpectedSelection = undefined;
        clearActiveSelectionDetail(true);
        closeViewportOverlays();
        const t0 = PROFILE_TESSELLATION_LOAD ? performance.now() : 0;
        currentTessData = data;
        // Edge lines and curves are small (profiled ~50 ms at tokamak scale
        // vs ~830 ms parse) — they keep the full teardown-rebuild discipline.
        for (const line of edgeLines) {
            modelGroup.remove(line);
            line.geometry.dispose();
        }
        edgeLines = [];
        for (const line of curveLines) {
            modelGroup.remove(line);
            line.geometry.dispose();
        }
        curveLines = [];
        faceHighlighter.clear();
        edgeHighlighter.clear();

        if (data === undefined) {
            previousTessData = undefined;
            disposePooledMeshes();
            disposeBodyAppearanceMaterials();
            explodeOffsets = undefined;
            explodeGroups = undefined;
            explodeSolidGroup = undefined;
            applyOriginAxesLength(5);
            applyExplode();
            applyShading();
            return;
        }

        const bbox = data.boundingBox;
        const center = new THREE.Vector3((bbox.min[0] + bbox.max[0]) / 2, (bbox.min[1] + bbox.max[1]) / 2, (bbox.min[2] + bbox.max[2]) / 2);
        const diag = new THREE.Vector3(bbox.max[0] - bbox.min[0], bbox.max[1] - bbox.min[1], bbox.max[2] - bbox.min[2]).length();
        lastCenter.copy(center);
        lastDiag = diag;
        applyOriginAxesLength(Math.max(lastDiag * 0.08, 1));
        camera.position.copy(center.clone().add(new THREE.Vector3(diag, diag, diag)));
        camera.lookAt(center);
        controls.target.copy(center);
        controls.update();

        const plan = planFaceReuse(previousTessData, data);
        previousTessData = data;
        const nextMeshes: THREE.Mesh[] = [];
        const nextPool = new Map<string, THREE.Mesh[]>();
        const adopt = (mesh: THREE.Mesh, key: string): void => {
            modelGroup.add(mesh);
            nextMeshes.push(mesh);
            const bucket = nextPool.get(key);
            if (bucket === undefined) {
                nextPool.set(key, [mesh]);
            } else {
                bucket.push(mesh);
            }
        };
        for (const { key, face } of plan.reused) {
            // The plan guarantees a pooled mesh exists for every reused key.
            const mesh = meshPool.get(key)?.pop() as THREE.Mesh;
            // Solid identity is positional and can shuffle between builds, so
            // userData is re-derived from the new payload even for reused
            // geometry (picking/outline maps read these fields).
            mesh.userData = {
                reuseKey: key,
                solidId: face.solidId,
                faceId: face.faceId,
                bodyId: face.bodyId,
                instanceId: face.instanceId,
                fingerprint: face.fingerprint
            };
            adopt(mesh, key);
        }
        for (const face of plan.added) {
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.BufferAttribute(face.positions, 3));
            geometry.setIndex(new THREE.BufferAttribute(face.indices, 1));
            geometry.computeVertexNormals();
            const mesh = new THREE.Mesh(geometry, bodyMaterial);
            const key = faceReuseKey(face);
            mesh.userData = {
                reuseKey: key,
                solidId: face.solidId,
                faceId: face.faceId,
                bodyId: face.bodyId,
                instanceId: face.instanceId,
                fingerprint: face.fingerprint
            };
            adopt(mesh, key);
        }
        // Shared BufferGeometry across instances: faces of one source face
        // (same `<sourcePart>#<bodyId>::<faceFingerprint>` key) reference a
        // single geometry even when rendered in different instance groups.
        shareAssemblyGeometries(nextMeshes);
        // Leftover pooled meshes served faces that vanished from the payload.
        // Their geometries may now be shared with live meshes — only dispose
        // unreferenced ones.
        const liveGeometries = new Set<THREE.BufferGeometry>(nextMeshes.map((mesh) => mesh.geometry));
        for (const bucket of meshPool.values()) {
            for (const mesh of bucket) {
                modelGroup.remove(mesh);
                for (const group of instanceGroups) {
                    group.remove(mesh);
                }
                if (!liveGeometries.has(mesh.geometry)) {
                    mesh.geometry.dispose();
                }
            }
        }
        meshPool = nextPool;
        meshes = nextMeshes;
        applyInstanceGroups();
        // Appearance overrides are document state; re-derive them for every
        // build (materials survive across rebuilds when overrides are equal).
        syncBodyAppearances();

        for (const edge of data.edges) {
            const line = buildEdgeLine(edge.solidId, edge, edgeLineMaterial);
            modelGroup.add(line);
            edgeLines.push(line);
        }
        for (const curve of data.curves) {
            const line = buildCurveLine(curve, curveLineMaterial);
            modelGroup.add(line);
            curveLines.push(line);
        }
        explodeOffsets = undefined;
        explodeGroups = undefined;
        explodeSolidGroup = undefined;
        applyExplode();
        applyShading();
        applyCurveHighlight();
        if (PROFILE_TESSELLATION_LOAD) {
            console.log(
                `[CadViewport] profile: buildModel ${(performance.now() - t0).toFixed(0)} ms (reused ${plan.reused.length}, added ${plan.added.length}, disposed ${plan.removedKeys.length})`
            );
        }
    };

    buildModel(tessData);

    /**
     * Replace the ghosted preview solids. Faces only (no edge lines) — the
     * preview is a shape hint on top of the live model, rendered at the ghost
     * (x-ray) opacity in a dedicated group the model rebuild never touches.
     */
    const setPreviewTessellation = (data?: TessData): void => {
        for (const mesh of previewMeshes) {
            previewGroup.remove(mesh);
            mesh.geometry.dispose();
        }
        previewMeshes = [];
        if (data === undefined) {
            renderScene();
            return;
        }
        for (const face of data.faces) {
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.BufferAttribute(face.positions, 3));
            geometry.setIndex(new THREE.BufferAttribute(face.indices, 1));
            geometry.computeVertexNormals();
            const mesh = new THREE.Mesh(geometry, previewGhostMaterial);
            previewGroup.add(mesh);
            previewMeshes.push(mesh);
        }
        renderScene();
    };

    /**
     * Replace the candidate geometry overlay. Unchanged solids use the cool
     * translucent material; changed solids use the warmer accent. Geometry is
     * owned exclusively by this group and disposed on replacement/cleanup.
     */
    const setGhostTessellation = (data?: TessData, changedSolidIds: readonly number[] = []): void => {
        for (const mesh of ghostMeshes) {
            ghostGroup.remove(mesh);
            mesh.geometry.dispose();
        }
        ghostMeshes = [];
        if (data === undefined) {
            ghostDiag = 0;
            renderScene();
            return;
        }
        const box = data.boundingBox;
        ghostDiag = new THREE.Vector3(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]).length();
        const changed = new Set(changedSolidIds);
        for (const face of data.faces) {
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.BufferAttribute(face.positions, 3));
            geometry.setIndex(new THREE.BufferAttribute(face.indices, 1));
            geometry.computeVertexNormals();
            const mesh = new THREE.Mesh(geometry, changed.has(face.solidId) ? ghostChangedMaterial : ghostCandidateMaterial);
            mesh.userData = { ghost: true, solidId: face.solidId, bodyId: face.bodyId };
            ghostGroup.add(mesh);
            ghostMeshes.push(mesh);
        }
        renderScene();
    };

    /** Fit the camera to one solid's bounding box along the current view direction. */
    /** World-space bounds of visible solids (or selected visible ones), clipped to the section. */
    const collectFramingBounds = (solidIds?: ReadonlySet<number>): THREE.Box3 | undefined => {
        if (currentTessData === undefined || meshes.length === 0) {
            return undefined;
        }
        modelGroup.updateMatrixWorld(true);
        const bounds = new THREE.Box3();
        const meshBox = new THREE.Box3();
        const min = new THREE.Vector3();
        const max = new THREE.Vector3();
        const boxSectionKey = sectionClipKey(activeSection, currentTessData.boundingBox);
        let found = false;
        for (const mesh of meshes) {
            const solidId = mesh.userData.solidId as number;
            if (hiddenSolidIds.has(solidId)) {
                continue;
            }
            if (solidIds !== undefined && !solidIds.has(solidId)) {
                continue;
            }
            if (mesh.geometry.boundingBox === null) {
                mesh.geometry.computeBoundingBox();
            }
            meshBox.setFromObject(mesh);
            if (meshBox.isEmpty()) {
                continue;
            }
            const clip = sectionClip;
            if (clip !== undefined) {
                const relation = classifySectionBounds(
                    clip,
                    [meshBox.min.x, meshBox.min.y, meshBox.min.z],
                    [meshBox.max.x, meshBox.max.y, meshBox.max.z]
                );
                if (relation === 'clipped') {
                    continue;
                }
                if (relation === 'straddling') {
                    const position = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
                    if (position === undefined) {
                        continue;
                    }
                    const retained = retainedBoundsCache.getOrCompute(mesh, mesh.geometry, boxSectionKey, String(poseRevision), () =>
                        retainedMeshBounds(
                            clip,
                            position.array as ArrayLike<number>,
                            (mesh.geometry.index?.array as ArrayLike<number> | undefined) ?? undefined,
                            mesh.matrixWorld.elements
                        )
                    );
                    if (retained === undefined) {
                        continue;
                    }
                    min.set(retained.min[0], retained.min[1], retained.min[2]);
                    max.set(retained.max[0], retained.max[1], retained.max[2]);
                    bounds.expandByPoint(min);
                    bounds.expandByPoint(max);
                    found = true;
                    continue;
                }
            }
            bounds.union(meshBox);
            found = true;
        }
        return found && !bounds.isEmpty() ? bounds : undefined;
    };

    const frameCameraToBounds = (bounds: THREE.Box3): boolean => {
        const direction = camera.position.clone().sub(controls.target);
        if (direction.length() < 1e-6) {
            direction.set(1, -1, 1);
        }
        const result = frameBoundsForCamera({
            bounds: {
                min: [bounds.min.x, bounds.min.y, bounds.min.z],
                max: [bounds.max.x, bounds.max.y, bounds.max.z]
            },
            target: [controls.target.x, controls.target.y, controls.target.z],
            direction: [direction.x, direction.y, direction.z],
            up: [camera.up.x, camera.up.y, camera.up.z],
            verticalFovDegrees: camera.fov,
            zoom: camera.zoom,
            aspect: (container.clientWidth || 400) / Math.max(container.clientHeight || 300, 1)
        });
        if (!result.ok) {
            return false;
        }
        captureCameraBefore({ position: result.position, target: result.target, up: result.up });
        camera.position.set(...result.position);
        controls.target.set(...result.target);
        camera.lookAt(controls.target);
        controls.update();
        renderScene();
        return true;
    };

    const fitToSolid = (solidId: number): boolean => {
        const bounds = collectFramingBounds(new Set([solidId]));
        return bounds !== undefined && frameCameraToBounds(bounds);
    };

    const fitSelectedSolids = (solidIds: readonly number[]): boolean => {
        const unique = new Set(solidIds.filter((id) => Number.isInteger(id) && id > 0));
        if (unique.size === 0) {
            messageService.warn('No visible selected parts to fit');
            return false;
        }
        const bounds = collectFramingBounds(unique);
        if (bounds === undefined) {
            messageService.warn('No visible selected parts to fit');
            return false;
        }
        return frameCameraToBounds(bounds);
    };

    /** Fit the whole model along the current view direction, ignoring selection. */
    const fitAllView = (): boolean => {
        const bounds = collectFramingBounds();
        if (bounds !== undefined) {
            return frameCameraToBounds(bounds);
        }
        return false;
    };

    const fitView = (): void => {
        const selected = [
            ...(currentSelection.solidIds ?? []),
            ...(currentSelection.solidId !== undefined ? [currentSelection.solidId] : [])
        ];
        const unique = [...new Set(selected)];
        if (unique.length > 0) {
            fitSelectedSolids(unique);
            return;
        }
        fitAllView();
    };

    const zoomView = (factor: number): void => {
        const offset = camera.position.clone().sub(controls.target).multiplyScalar(factor);
        camera.position.copy(controls.target).add(offset);
        controls.update();
        renderScene();
    };

    const VIEW_UP_Z = new THREE.Vector3(0, 0, 1);
    const VIEW_UP_Y = new THREE.Vector3(0, 1, 0);
    let controlsUp = VIEW_UP_Z.clone();
    // OrbitControls freezes its orbit pole from camera.up at construction, so
    // a view snap that needs a different up re-creates the controls instead of
    // leaving the camera stranded on the old pole with dead orbit directions.
    const recreateControls = (up: THREE.Vector3): void => {
        controls.dispose();
        camera.up.copy(up);
        controlsUp = up.clone();
        controls = new OrbitControlsCtor(camera, renderer.domElement);
        applyNavigationStyle(controls, navigationStyle);
        controls.target.copy(lastCenter);
        controls.addEventListener('change', renderScene);
        controls.addEventListener('start', onViewInteractionStart);
        applyControlsEnabled();
        controls.update();
    };

    const setViewDirection = (dir: readonly [number, number, number]): void => {
        const viewDir = new THREE.Vector3(...dir).normalize();
        const nextPosition = viewDir
            .clone()
            .multiplyScalar(lastDiag * 1.75)
            .add(lastCenter);
        // Top/bottom views look straight down the Z orbit pole; they re-pole
        // the controls around Y (map-style) so mouse orbiting stays live.
        const desiredUp = Math.abs(viewDir.z) > 0.999 ? VIEW_UP_Y : VIEW_UP_Z;
        captureCameraBefore({
            position: [nextPosition.x, nextPosition.y, nextPosition.z],
            target: [lastCenter.x, lastCenter.y, lastCenter.z],
            up: [desiredUp.x, desiredUp.y, desiredUp.z]
        });
        onViewNameChange(viewNameForDirection(dir));
        camera.position.copy(nextPosition);
        if (!controlsUp.equals(desiredUp)) {
            recreateControls(desiredUp);
        }
        camera.up.copy(desiredUp);
        controls.target.copy(lastCenter);
        camera.lookAt(lastCenter);
        controls.update();
        renderScene();
    };

    const setStandardView = (view: 'iso' | 'top' | 'front' | 'right'): void => {
        const directions: Record<'iso' | 'top' | 'front' | 'right', [number, number, number]> = {
            iso: [1, -1, 1],
            top: [0, 0, 1],
            front: [0, -1, 0],
            right: [1, 0, 0]
        };
        setViewDirection(directions[view]);
    };

    /** Snapshot the live camera pose for a saved named view. */
    const getCameraState = (): CadCameraState => ({
        position: [camera.position.x, camera.position.y, camera.position.z],
        target: [controls.target.x, controls.target.y, controls.target.z],
        up: [camera.up.x, camera.up.y, camera.up.z]
    });

    /**
     * Restore a saved camera pose (no distance clamping).
     *
     * Position and target are copied verbatim and `up` is normalized.
     * Non-finite vectors are ignored; a zero up vector is ignored too because
     * `lookAt`/OrbitControls would turn it into NaNs. A different up re-creates
     * the controls for the same reason the standard-view snap does
     * (OrbitControls freezes its orbit pole at construction).
     */
    const setCameraState = (state: CadCameraState): void => {
        const candidate = state as CadCameraState | undefined;
        if (
            candidate === undefined ||
            !isFiniteCameraVector(candidate.position) ||
            !isFiniteCameraVector(candidate.target) ||
            !isFiniteCameraVector(candidate.up)
        ) {
            return;
        }
        const desiredUp = new THREE.Vector3(...candidate.up);
        if (desiredUp.lengthSq() === 0) {
            return;
        }
        desiredUp.normalize();
        if (!controlsUp.equals(desiredUp)) {
            recreateControls(desiredUp);
        }
        const target = new THREE.Vector3(...candidate.target);
        camera.up.copy(desiredUp);
        camera.position.set(...candidate.position);
        controls.target.copy(target);
        camera.lookAt(target);
        // The restored pose is arbitrary, never one of the labeled standards.
        onViewNameChange('User');
        controls.update();
        renderScene();
    };

    const recallCameraState = (state: CadCameraState): void => {
        const next: CameraPose = { position: [...state.position], target: [...state.target], up: [...state.up] };
        captureCameraBefore(next);
        setCameraState(state);
    };

    const restorePreviousView = (): boolean => {
        const pose = cameraHistory.previous();
        if (pose === undefined) {
            return false;
        }
        setCameraState({ position: [...pose.position], target: [...pose.target], up: [...pose.up] });
        return true;
    };

    const setShading = (mode: ShadingMode): void => {
        shading = mode;
        applyShading();
    };
    /**
     * Preference change: re-derive the per-body overrides (material colors
     * appear or disappear; explicit appearance colors and opacity carry over
     * unchanged) and re-apply shading so live meshes swap assignments. No
     * document mutation, no rebuild.
     */
    const setColorByMaterial = (enabled: boolean): void => {
        colorByMaterial = enabled;
        syncBodyAppearances();
        applyShading();
    };
    const setGhostOpacity = (value: number): void => {
        ghostOpacity = clampGhostOpacity(value);
        previewGhostMaterial.opacity = ghostOpacity;
        applyShading();
    };
    const setSection = (section?: SectionState): void => {
        activeSection = section ?? undefined;
        applyShading();
    };
    /** Preference change: swap the backdrop without rebuilding the scene. */
    const setViewportBackground = (style: ViewportBackgroundStyle): void => {
        backgroundStyle = style;
        applyBackground();
        renderScene();
    };
    /** Preference change: swap the mouse/touch bindings on the live controls. */
    const setNavigationStyle = (style: NavigationStyle): void => {
        navigationStyle = style;
        applyNavigationStyle(controls, navigationStyle);
        renderScene();
    };

    const ambient = new THREE.AmbientLight(0xffffff, 0.6);
    scene.add(ambient);
    const directional = new THREE.DirectionalLight(0xffffff, 0.8);
    directional.position.set(10, 10, 10);
    scene.add(directional);

    // Render on demand: the scene is static unless the user orbits, the
    // selection changes, the theme changes, or the container resizes. No
    // animation loop runs while the widget is idle, hidden, or detached.
    controls.addEventListener('change', renderScene);
    // Any manual orbit/zoom/pan leaves the standard views; the badge picks the
    // change up on the next render (OrbitControls fires 'change' throughout).
    const onViewInteractionStart = (): void => {
        onSelectionActionCapture?.(undefined);
        onViewNameChange('User');
    };
    controls.addEventListener('start', onViewInteractionStart);

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();

    /** Extract an edge line's polyline as model-unit points for the radius fit. */
    const lineGeometryPoints = (line: THREE.Line): MeasurePoint3D[] => {
        const attribute = line.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
        if (attribute === undefined) {
            return [];
        }
        const points: MeasurePoint3D[] = [];
        for (let i = 0; i < attribute.count; i++) {
            points.push([attribute.getX(i), attribute.getY(i), attribute.getZ(i)]);
        }
        return points;
    };

    /**
     * Map a pointer position to a point on the sketch plane for measurement,
     * mirroring SketchModeController's pointer mapping and reusing the active
     * session's snap settings through its public accessors.
     */
    const measureSketchPoint = (clientX: number, clientY: number): MeasurePoint3D | undefined => {
        const plane = controller.getDatumPlane();
        const cam = controller.getActiveCamera();
        const rect = renderer.domElement.getBoundingClientRect();
        const ndc = pointerToNdc(clientX, clientY, rect);
        const origin = new THREE.Vector3(ndc.x, ndc.y, -1).unproject(cam);
        const target = new THREE.Vector3(ndc.x, ndc.y, 1).unproject(cam);
        const direction = target.sub(origin).normalize();
        const hit = intersectRayPlane(
            { origin: { x: origin.x, y: origin.y, z: origin.z }, direction: { x: direction.x, y: direction.y, z: direction.z } },
            plane
        );
        if (hit === undefined) {
            return undefined;
        }
        const raw = worldToSketch(hit, plane);
        const ortho = cam as THREE.OrthographicCamera;
        const isOrtho = (ortho as unknown as { isOrthographicCamera?: boolean }).isOrthographicCamera === true;
        const orthoHeight = isOrtho ? ortho.top - ortho.bottom : defaultSketchViewSize();
        const radius = pixelRadiusToModelUnits(controller.getSnapRadiusPx(), orthoHeight, rect.height || 1);
        const snapped = snap(
            raw,
            controller.getSession()?.getPrimitives() ?? [],
            createSnapConfig({ enabled: controller.isSnapEnabled(), radius, gridPitch: 1 })
        );
        const world = sketchToWorld(snapped.point, plane);
        return [world.x, world.y, world.z];
    };

    /**
     * Nearest assembly connector of the picked face's instance to the hit
     * point (frames at solved poses). Returns undefined when the face carries
     * no instance attribution or the instance has no connectors — the caller
     * keeps the pick mode open so the user can click a part face.
     */
    const nearestConnectorToHit = (hit: FacePickHit): string | undefined => {
        const instanceId = (hit.mesh.userData as { instanceId?: unknown }).instanceId;
        if (typeof instanceId !== 'string' || hit.point === undefined) {
            return undefined;
        }
        const assembly = documentStore.document !== undefined ? getAssemblySection(documentStore.document) : undefined;
        if (assembly === undefined) {
            return undefined;
        }
        const candidates = assembly.connectors.filter((c) => c.instanceId === instanceId);
        if (candidates.length === 0) {
            return undefined;
        }
        let transforms: Map<string, import('../../../common/assembly-document').Mat4>;
        try {
            transforms = solveAssemblyTransforms(assembly);
        } catch {
            return undefined;
        }
        let best: string | undefined;
        let bestDistance = Infinity;
        for (const candidate of candidates) {
            const matrix = transforms.get(instanceId);
            if (matrix === undefined) {
                continue;
            }
            let frame: import('../../../common/assembly-placement').ConnectorFrame | undefined;
            try {
                frame = connectorFrameInAssembly(candidate, matrix);
            } catch {
                continue;
            }
            if (frame === undefined) {
                continue;
            }
            const distance = Math.hypot(frame.origin[0] - hit.point.x, frame.origin[1] - hit.point.y, frame.origin[2] - hit.point.z);
            if (distance < bestDistance) {
                bestDistance = distance;
                best = candidate.id;
            }
        }
        return best;
    };

    // Rubber-band box select: Ctrl/Cmd+drag draws a rectangle over the canvas
    // and adds every solid with a face-box center inside it to the selection.
    // Navigation is frozen while the modifier is held, so the drag never moves
    // the camera; a press-release without a drag falls through to the normal
    // click pick below. Inactive in sketch mode and every pick mode (those own
    // Ctrl+click), and while the measure tool captures clicks.
    const BOX_SELECT_MIN_PX = 5;
    const boxSelectBand = document.createElement('div');
    boxSelectBand.className = 'cad-box-select-band';
    boxSelectBand.style.display = 'none';
    container.appendChild(boxSelectBand);
    let boxSelectStart: { x: number; y: number } | undefined;
    let boxSelectDrawn = false;
    let suppressClickAfterBox = false;
    const boxSelectPickModesActive = (): boolean =>
        controller.isActive ||
        activeFacePickMode !== undefined ||
        activeDressUpPickMode !== undefined ||
        activeHolePickMode ||
        activeCurvePickMode ||
        activeBooleanToolPickMode ||
        activeDrawingDimensionPickMode ||
        activeConnectorPickMode ||
        measureState.active;
    const onBoxSelectPointerDown = (event: PointerEvent): void => {
        // Precise modes (face/edge/vertex) suppress the ordinary box gesture;
        // Body and Auto keep it. A modifier never silently selects whole solids.
        if (
            event.button !== 0 ||
            (!event.ctrlKey && !event.metaKey) ||
            boxSelectPickModesActive() ||
            !allowsBoxSelection(selectionFilterMode)
        ) {
            return;
        }
        const rect = renderer.domElement.getBoundingClientRect();
        boxSelectStart = { x: event.clientX - rect.left, y: event.clientY - rect.top };
        boxSelectDrawn = false;
    };
    const onBoxSelectPointerMove = (event: PointerEvent): void => {
        if (boxSelectStart === undefined) {
            return;
        }
        const rect = renderer.domElement.getBoundingClientRect();
        const x = event.clientX - rect.left;
        const y = event.clientY - rect.top;
        if (!boxSelectDrawn) {
            if (Math.hypot(x - boxSelectStart.x, y - boxSelectStart.y) < BOX_SELECT_MIN_PX) {
                return;
            }
            boxSelectDrawn = true;
            boxSelectBand.style.display = '';
        }
        const containerRect = container.getBoundingClientRect();
        const offsetX = rect.left - containerRect.left;
        const offsetY = rect.top - containerRect.top;
        boxSelectBand.style.left = `${Math.min(boxSelectStart.x, x) + offsetX}px`;
        boxSelectBand.style.top = `${Math.min(boxSelectStart.y, y) + offsetY}px`;
        boxSelectBand.style.width = `${Math.abs(x - boxSelectStart.x)}px`;
        boxSelectBand.style.height = `${Math.abs(y - boxSelectStart.y)}px`;
    };
    const onBoxSelectPointerUp = (event: PointerEvent): void => {
        if (boxSelectStart === undefined) {
            return;
        }
        const start = boxSelectStart;
        boxSelectStart = undefined;
        if (!boxSelectDrawn) {
            return;
        }
        boxSelectDrawn = false;
        boxSelectBand.style.display = 'none';
        suppressClickAfterBox = true;
        const rect = renderer.domElement.getBoundingClientRect();
        const x = event.clientX - rect.left;
        const y = event.clientY - rect.top;
        const minX = Math.min(start.x, x);
        const maxX = Math.max(start.x, x);
        const minY = Math.min(start.y, y);
        const maxY = Math.max(start.y, y);
        const boxed = new Set<number>();
        const box = new THREE.Box3();
        const center = new THREE.Vector3();
        modelGroup.updateMatrixWorld(true);
        const boxSectionKey = sectionClipKey(activeSection, currentTessData?.boundingBox);
        for (const mesh of pickableMeshes()) {
            box.setFromObject(mesh);
            let useBoxCenter = true;
            if (sectionClip !== undefined) {
                const relation = classifySectionBounds(sectionClip, [box.min.x, box.min.y, box.min.z], [box.max.x, box.max.y, box.max.z]);
                if (relation === 'clipped') {
                    continue;
                }
                if (relation === 'straddling') {
                    const position = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
                    if (position === undefined) {
                        continue;
                    }
                    const retained = retainedBoundsCache.getOrCompute(mesh, mesh.geometry, boxSectionKey, String(poseRevision), () =>
                        retainedMeshBounds(
                            sectionClip as SectionClip,
                            position.array as ArrayLike<number>,
                            (mesh.geometry.index?.array as ArrayLike<number> | undefined) ?? undefined,
                            mesh.matrixWorld.elements
                        )
                    );
                    if (retained === undefined) {
                        continue;
                    }
                    center.set(
                        (retained.min[0] + retained.max[0]) / 2,
                        (retained.min[1] + retained.max[1]) / 2,
                        (retained.min[2] + retained.max[2]) / 2
                    );
                    useBoxCenter = false;
                }
            }
            if (useBoxCenter) {
                box.getCenter(center);
            }
            // Behind the camera the projection flips; drop those faces.
            const inCamera = center.clone().applyMatrix4(camera.matrixWorldInverse);
            if (inCamera.z >= 0) {
                continue;
            }
            const projected = center.project(camera);
            const sx = ((projected.x + 1) / 2) * rect.width;
            const sy = ((1 - projected.y) / 2) * rect.height;
            if (sx >= minX && sx <= maxX && sy >= minY && sy <= maxY) {
                boxed.add(mesh.userData.solidId as number);
            }
        }
        if (boxed.size === 0) {
            return;
        }
        onSelect(addSolidsToSelection(currentSelection, [...boxed]));
        const anchor = createBoxSelectionActionAnchor({
            bounds: { left: minX, top: minY, right: maxX, bottom: maxY },
            release: { x, y }
        });
        if (anchor !== undefined) {
            onSelectionActionCapture?.({ trigger: 'box-selection', anchor });
        }
    };
    renderer.domElement.addEventListener('pointerdown', onBoxSelectPointerDown);
    window.addEventListener('pointermove', onBoxSelectPointerMove);
    window.addEventListener('pointerup', onBoxSelectPointerUp);
    const onBoxSelectPointerCancel = (): void => {
        boxSelectStart = undefined;
        boxSelectDrawn = false;
        boxSelectBand.style.display = 'none';
    };
    window.addEventListener('pointercancel', onBoxSelectPointerCancel);

    const onClick = (event: MouseEvent) => {
        if (dimensionHandleSession.isDragging) {
            return;
        }
        // A rubber-band drag ends with a click event too; the box already
        // applied the selection, so there is nothing left to pick.
        if (suppressClickAfterBox) {
            suppressClickAfterBox = false;
            return;
        }
        onSelectionActionCapture?.(undefined);
        // Canvas clicks never need a bottom-bar popover open; the popover
        // buttons live outside the canvas so this cannot eat their presses.
        onClosePopover();
        // Face-pick (external geometry) runs inside sketch mode; only the
        // ordinary canvas click/shortcut path is owned by the sketch controller.
        if (controller.isActive && activeFacePickMode === undefined) {
            return;
        }
        if (measureState.active && measureState.mode === 'model3d') {
            const rect = renderer.domElement.getBoundingClientRect();
            const ndc = pointerToNdc(event.clientX, event.clientY, rect);
            if (measureState.tool === 'radius') {
                // Radius picks edges, which stay visible and pickable under
                // edges-only shading. Non-circular picks warn instead of
                // committing a bogus number.
                const hit = raycastEdge(pickableEdgeLines(), raycaster, ndc, camera, undefined, sectionFilter);
                if (hit !== undefined) {
                    const result = edgeRadius({
                        curveType: hit.fingerprint?.curveType,
                        fingerprintCenter: hit.fingerprint?.center,
                        points: lineGeometryPoints(hit.line)
                    });
                    if (result.ok) {
                        edgeHighlighter.clear();
                        measureHover = undefined;
                        onMeasureRadius(result.center, result.radius);
                        renderScene();
                    } else {
                        messageService.warn(result.reason);
                    }
                }
                return;
            }
            if (shading === 'edgesOnly') {
                // Faces are hidden under edges-only shading; the hint pill explains why clicks no-op.
                return;
            }
            const hit = raycastFace(pickableMeshes(), raycaster, ndc, camera, sectionFilter);
            if (hit !== undefined && hit.point !== undefined) {
                measureHover = undefined;
                onMeasurePoint([hit.point.x, hit.point.y, hit.point.z]);
                renderScene();
            }
            return;
        }
        const rect = renderer.domElement.getBoundingClientRect();
        const ndc = pointerToNdc(event.clientX, event.clientY, rect);
        if (activeDressUpPickMode !== undefined) {
            if (activeDressUpPickMode.selecting === 'edge') {
                const hit = raycastEdge(pickableEdgeLines(), raycaster, ndc, camera, undefined, sectionFilter);
                if (hit !== undefined) {
                    edgeHighlighter.clear();
                    onEdgePick(hit, activeDressUpPickMode.tangentChain === true ? edgeLines : undefined);
                }
            } else {
                // Faces are hidden under edges-only shading; face picking no-ops.
                const hit = raycastFace(pickableMeshes(), raycaster, ndc, camera, sectionFilter);
                if (hit !== undefined) {
                    faceHighlighter.clear();
                    onFacePickDressUp(hit);
                }
            }
            return;
        }
        if (activeHolePickMode) {
            const hit = raycastFace(pickableMeshes(), raycaster, ndc, camera, sectionFilter);
            if (hit !== undefined) {
                faceHighlighter.clear();
                onHolePick(hit);
            }
            return;
        }
        if (activeCurvePickMode) {
            const hit = raycastLine(pickableCurveLines(), raycaster, ndc, camera, Math.max(lastDiag * 0.01, 1e-3), sectionFilter);
            if (hit !== undefined) {
                const picked = hit.line.userData.curveId;
                curvePickHoverId = undefined;
                applyCurveHighlight();
                onCurvePick(typeof picked === 'string' ? picked : '');
            }
            return;
        }
        if (activeBooleanToolPickMode) {
            // Boolean tool pick mirrors dress-up face picking, but stays
            // active across clicks: each body toggles in the tool list.
            const hit = raycastFace(pickableMeshes(), raycaster, ndc, camera, sectionFilter);
            if (hit !== undefined) {
                faceHighlighter.clear();
                onBooleanToolPick(hit);
            }
            return;
        }
        if (activeDrawingDimensionPickMode) {
            // Drawing-dimension pick mirrors dress-up edge picking, but stays
            // active across picks (distance needs two edges): the sheet
            // commits the dimension and cancels the broker request.
            const hit = raycastEdge(pickableEdgeLines(), raycaster, ndc, camera, undefined, sectionFilter);
            if (hit !== undefined) {
                edgeHighlighter.clear();
                onDrawingDimensionEdgePick(hit);
            }
            return;
        }
        if (activeConnectorPickMode) {
            // Connector pick mirrors dress-up: click a part face to pick its
            // nearest connector (guarded by `resolveConnectorPick` against
            // deleted instances); right-click/Escape cancels.
            const hit = raycastFace(pickableMeshes(), raycaster, ndc, camera, sectionFilter);
            if (hit !== undefined && hit.point !== undefined) {
                const connectorId = nearestConnectorToHit(hit);
                faceHighlighter.clear();
                if (connectorId !== undefined) {
                    onConnectorPick(connectorId);
                }
            }
            return;
        }
        if (activeFacePickMode !== undefined) {
            const hit = raycastFace(pickableMeshes(), raycaster, ndc, camera, sectionFilter);
            if (hit !== undefined) {
                faceHighlighter.clear();
                onFacePick(hit);
            }
            return;
        }
        if (selectionFilterMode !== 'auto') {
            // Explicit selection filter: one precise kind only. Tool pick modes
            // returned above, so ordinary selection owns this click.
            documentStore.selectCurve(undefined);
            const hasVertexData = currentTessData !== undefined && hasTessellationVertexData(currentTessData.solids);
            const additive = selectionFilterMode === 'body' && (event.ctrlKey || event.metaKey);
            let hit: SelectionClickHit | undefined;
            let pickedLine: THREE.Line | undefined;
            let pickedVertex: MeasurePoint3D | undefined;
            let actionTarget: SelectionActionGeometryTarget | undefined;
            let actionAnchor: SelectionActionAnchor | undefined;
            if (selectionFilterMode === 'body') {
                const faceHit = raycastFace(pickableMeshes(), raycaster, ndc, camera, sectionFilter);
                if (faceHit !== undefined) {
                    const occurrenceId = instanceIdForSolid(faceHit.solidId);
                    hit = { solidId: faceHit.solidId, kind: 'solid', localId: faceHit.solidId, occurrenceId };
                    const world = pointObject(faceHit.point);
                    actionTarget = {
                        solidId: faceHit.solidId,
                        localId: faceHit.solidId,
                        ...(occurrenceId !== undefined ? { occurrenceId } : {}),
                        ...((faceHit.bodyId ?? solidBodyId(faceHit.solidId) !== undefined)
                            ? { bodyId: faceHit.bodyId ?? solidBodyId(faceHit.solidId) }
                            : {}),
                        ...(world !== undefined ? { point: [world.x, world.y, world.z] } : {})
                    };
                    if (faceHit.point !== undefined) {
                        actionAnchor = pointerActionAnchor(event, faceHit.point, faceHit.solidId, occurrenceId);
                    }
                }
            } else if (selectionFilterMode === 'face') {
                if (event.altKey) {
                    const candidates = raycastFaceCandidates(pickableMeshes(), raycaster, ndc, camera, 16, sectionFilter);
                    if (candidates.length > 1) {
                        const currentIndex = candidates.findIndex(
                            (candidate) =>
                                candidate.solidId === activeSelectionDetail?.solidId && candidate.faceId === activeSelectionDetail?.localId
                        );
                        const next = candidates[(currentIndex + 1) % candidates.length];
                        const occurrenceId = instanceIdForSolid(next.solidId);
                        hit = {
                            solidId: next.solidId,
                            kind: 'face',
                            localId: next.faceId,
                            occurrenceId
                        };
                        const fingerprint = next.mesh.userData.fingerprint as FaceFingerprint | undefined;
                        actionTarget = faceActionTarget(next.solidId, next.faceId, occurrenceId, fingerprint, next.point, next.bodyId);
                        if (next.point !== undefined) {
                            actionAnchor = pointerActionAnchor(event, next.point, next.solidId, occurrenceId);
                        }
                    }
                }
                if (hit === undefined) {
                    const faceHit = raycastFace(pickableMeshes(), raycaster, ndc, camera, sectionFilter);
                    if (faceHit !== undefined) {
                        const occurrenceId = instanceIdForSolid(faceHit.solidId);
                        hit = {
                            solidId: faceHit.solidId,
                            kind: 'face',
                            localId: faceHit.faceId,
                            occurrenceId
                        };
                        actionTarget = faceActionTarget(
                            faceHit.solidId,
                            faceHit.faceId,
                            occurrenceId,
                            faceHit.fingerprint,
                            faceHit.point,
                            faceHit.bodyId
                        );
                        if (faceHit.point !== undefined) {
                            actionAnchor = pointerActionAnchor(event, faceHit.point, faceHit.solidId, occurrenceId);
                        }
                    }
                }
            } else if (selectionFilterMode === 'edge') {
                const picked = pickEdgeAtPointer(event.clientX, event.clientY);
                if (picked !== undefined) {
                    hit = picked.hit;
                    pickedLine = picked.line;
                    pickedVertex = undefined;
                    const occurrenceId = picked.hit.occurrenceId;
                    const world = pointObject(picked.point);
                    const fingerprint = picked.line.userData.fingerprint as EdgeFingerprint | undefined;
                    actionTarget = {
                        solidId: picked.hit.solidId,
                        localId: picked.hit.localId,
                        ...(occurrenceId !== undefined ? { occurrenceId } : {}),
                        ...((picked.line.userData.bodyId as string | undefined) !== undefined
                            ? { bodyId: picked.line.userData.bodyId as string }
                            : solidBodyId(picked.hit.solidId) !== undefined
                              ? { bodyId: solidBodyId(picked.hit.solidId) }
                              : {}),
                        ...(world !== undefined ? { point: [world.x, world.y, world.z] } : {}),
                        edge: {
                            ...(fingerprint !== undefined ? { fingerprint } : {}),
                            ...(world !== undefined ? { point: [world.x, world.y, world.z] } : {})
                        }
                    };
                    actionAnchor = pointerActionAnchor(event, picked.point, picked.hit.solidId, occurrenceId);
                }
            } else if (selectionFilterMode === 'vertex') {
                const picked = pickVertexAtPointer(event.clientX, event.clientY);
                if (picked !== undefined) {
                    hit = picked.hit;
                    pickedVertex = [picked.point.x, picked.point.y, picked.point.z];
                    const occurrenceId = picked.hit.occurrenceId;
                    actionTarget = {
                        solidId: picked.hit.solidId,
                        localId: picked.hit.localId,
                        ...(occurrenceId !== undefined ? { occurrenceId } : {}),
                        ...(solidBodyId(picked.hit.solidId) !== undefined ? { bodyId: solidBodyId(picked.hit.solidId) } : {}),
                        point: pickedVertex,
                        vertex: { point: pickedVertex }
                    };
                    actionAnchor = pointerActionAnchor(event, picked.point, picked.hit.solidId, occurrenceId);
                }
            }
            const decision = decideSelectionClick({
                mode: selectionFilterMode,
                generation: selectionGeneration,
                additive,
                toolActive: false,
                hit,
                hasVertexData
            });
            if (decision.action === 'select-detail') {
                applyPickedDetail(decision.detail, {
                    line: pickedLine,
                    vertexPoint: pickedVertex,
                    additive,
                    ...(actionTarget !== undefined ? { target: actionTarget } : {}),
                    ...(actionAnchor !== undefined ? { anchor: actionAnchor } : {})
                });
            } else if (decision.action === 'clear-selection') {
                clearActiveSelectionDetail(false);
                selectionExpectedSelection = {};
                onSelect({});
                onSelectionDetailChange(undefined);
                onSelectionActionCapture?.(undefined);
                renderScene();
            } else if (decision.action === 'unavailable') {
                onSelectionDetailChange(undefined, decision.reason);
                onSelectionActionCapture?.(undefined);
            }
            return;
        }
        // Alt+click cycles overlapping faces without any pick, measure, or
        // sketch mode active (all of those returned above). One or zero
        // candidates fall through to the normal click path. Ctrl/Cmd additive
        // picks are untouched whenever Alt is not held.
        if (event.altKey) {
            const candidates = raycastFaceCandidates(pickableMeshes(), raycaster, ndc, camera, 16, sectionFilter);
            if (candidates.length > 1) {
                documentStore.selectCurve(undefined);
                const currentIndex = candidates.findIndex(
                    (candidate) => candidate.solidId === currentSelection.solidId && candidate.faceId === currentSelection.faceId
                );
                const next = candidates[(currentIndex + 1) % candidates.length];
                onSelect({ solidId: next.solidId, faceId: next.faceId });
                return;
            }
        }
        pointer.x = ndc.x;
        pointer.y = ndc.y;
        raycaster.setFromCamera(pointer, camera);
        // Clicking a solid (or empty space) clears any curve selection so the
        // viewport does not show two active selections.
        documentStore.selectCurve(undefined);
        // Hidden solids and edges-only shading remove their meshes from the
        // pick pool; a click on them degrades to an empty-space click.
        const hit = raycastFace(pickableMeshes(), raycaster, ndc, camera, sectionFilter);
        if (hit !== undefined) {
            const solidId = hit.solidId;
            const occurrenceId = instanceIdForSolid(solidId);
            const world = pointObject(hit.point);
            if (event.ctrlKey || event.metaKey) {
                // Additive pick: toggle the solid inside the multi-selection
                // (same bookkeeping as outline Ctrl+click); empty space never
                // clears an additive click.
                const nextSelection = toggleSolidSelection(currentSelection, solidId, true);
                const nextIds = selectionSolidIds(nextSelection);
                if (nextIds.length === 0) {
                    clearActiveSelectionDetail(true);
                    selectionExpectedSelection = {};
                    onSelect({});
                    onSelectionActionCapture?.(undefined);
                    renderScene();
                    return;
                }
                const solidDetail = createSelectionDetail('auto', selectionGeneration, solidId, 'solid', solidId, occurrenceId);
                if (solidDetail === undefined) {
                    onSelect(nextSelection);
                    return;
                }
                activeSelectionDetail = solidDetail;
                selectionHoverEdge = undefined;
                selectionHoverVertex = undefined;
                selectionSelectedVertex = undefined;
                documentStore.selectCurve(undefined);
                selectionExpectedSelection = nextSelection;
                onSelect(nextSelection);
                applySelectionDetailHighlight();
                onSelectionDetailChange(solidDetail);
                const target: SelectionActionGeometryTarget = {
                    solidId,
                    localId: solidId,
                    ...(occurrenceId !== undefined ? { occurrenceId } : {}),
                    ...((hit.bodyId ?? solidBodyId(solidId)) !== undefined ? { bodyId: hit.bodyId ?? solidBodyId(solidId) } : {}),
                    ...(world !== undefined ? { point: [world.x, world.y, world.z] } : {})
                };
                const anchor = hit.point !== undefined ? pointerActionAnchor(event, hit.point, solidId, occurrenceId) : undefined;
                onSelectionActionCapture?.({
                    trigger: 'viewport-pick',
                    detail: solidDetail,
                    target,
                    ...(anchor !== undefined ? { anchor } : {})
                });
                renderScene();
                return;
            }
            const detail = createSelectionDetail('auto', selectionGeneration, solidId, 'face', hit.faceId, occurrenceId);
            if (detail !== undefined) {
                applyPickedDetail(detail, {
                    target: faceActionTarget(solidId, hit.faceId, occurrenceId, hit.fingerprint, hit.point, hit.bodyId),
                    ...(hit.point !== undefined ? { anchor: pointerActionAnchor(event, hit.point, solidId, occurrenceId) } : {})
                });
            } else {
                onSelect({ solidId, faceId: hit.faceId });
            }
        } else if (!event.ctrlKey && !event.metaKey) {
            clearActiveSelectionDetail(true);
            onSelect({});
            onSelectionActionCapture?.(undefined);
            renderScene();
        }
    };
    renderer.domElement.addEventListener('click', onClick);

    // Double-click a solid to select it and frame it. In sketch mode a
    // double-click finishes the in-progress entity (B-spline pole gesture).
    const onDblClick = (event: MouseEvent): void => {
        if (dimensionHandleSession.isDragging) {
            return;
        }
        if (controller.isActive) {
            controller.finishInProgress().catch((err) => {
                console.error('[CAD] finish in-progress failed:', err);
            });
            return;
        }
        if (
            activeFacePickMode !== undefined ||
            activeDressUpPickMode !== undefined ||
            activeHolePickMode ||
            activeCurvePickMode ||
            activeBooleanToolPickMode ||
            activeDrawingDimensionPickMode ||
            activeConnectorPickMode
        ) {
            return;
        }
        const rect = renderer.domElement.getBoundingClientRect();
        const ndc = pointerToNdc(event.clientX, event.clientY, rect);
        const hit = raycastFace(pickableMeshes(), raycaster, ndc, camera, sectionFilter);
        if (hit !== undefined) {
            onSelect({ solidId: hit.solidId, faceId: hit.faceId });
            fitToSolid(hit.solidId);
        }
    };
    renderer.domElement.addEventListener('dblclick', onDblClick);

    const onPickPointerMove = (event: PointerEvent): void => {
        if (controller.isActive) {
            return;
        }
        if (measureState.active && measureState.mode === 'model3d') {
            const rect = renderer.domElement.getBoundingClientRect();
            const ndc = pointerToNdc(event.clientX, event.clientY, rect);
            if (measureState.tool === 'radius') {
                const hit = raycastEdge(pickableEdgeLines(), raycaster, ndc, camera, undefined, sectionFilter);
                if (hit !== undefined) {
                    edgeHighlighter.highlight(hit.line);
                } else {
                    edgeHighlighter.clear();
                }
                renderScene();
                return;
            }
            if (shading === 'edgesOnly') {
                measureHover = undefined;
            } else {
                const hit = raycastFace(pickableMeshes(), raycaster, ndc, camera, sectionFilter);
                measureHover = hit?.point !== undefined ? [hit.point.x, hit.point.y, hit.point.z] : undefined;
            }
            renderScene();
            return;
        }
        const rect = renderer.domElement.getBoundingClientRect();
        const ndc = pointerToNdc(event.clientX, event.clientY, rect);
        if (activeDressUpPickMode?.selecting === 'edge') {
            const hit = raycastEdge(pickableEdgeLines(), raycaster, ndc, camera, undefined, sectionFilter);
            if (hit !== undefined) {
                edgeHighlighter.highlight(hit.line);
            } else {
                edgeHighlighter.clear();
            }
            renderScene();
            return;
        }
        if (activeDressUpPickMode?.selecting === 'face') {
            const hit = raycastFace(pickableMeshes(), raycaster, ndc, camera, sectionFilter);
            if (hit !== undefined) {
                faceHighlighter.highlight(hit.mesh);
            } else {
                faceHighlighter.clear();
            }
            renderScene();
            return;
        }
        if (activeHolePickMode) {
            const hit = raycastFace(pickableMeshes(), raycaster, ndc, camera, sectionFilter);
            if (hit !== undefined) {
                faceHighlighter.highlight(hit.mesh);
            } else {
                faceHighlighter.clear();
            }
            renderScene();
            return;
        }
        if (activeCurvePickMode) {
            const hit = raycastLine(pickableCurveLines(), raycaster, ndc, camera, Math.max(lastDiag * 0.01, 1e-3), sectionFilter);
            const hoverId = hit !== undefined ? (hit.line.userData.curveId as string | undefined) : undefined;
            if (hoverId !== curvePickHoverId) {
                curvePickHoverId = hoverId;
                applyCurveHighlight();
            }
            renderScene();
            return;
        }
        if (activeBooleanToolPickMode) {
            const hit = raycastFace(pickableMeshes(), raycaster, ndc, camera, sectionFilter);
            if (hit !== undefined) {
                faceHighlighter.highlight(hit.mesh);
            } else {
                faceHighlighter.clear();
            }
            renderScene();
            return;
        }
        if (activeDrawingDimensionPickMode) {
            const hit = raycastEdge(pickableEdgeLines(), raycaster, ndc, camera, undefined, sectionFilter);
            if (hit !== undefined) {
                edgeHighlighter.highlight(hit.line);
            } else {
                edgeHighlighter.clear();
            }
            renderScene();
            return;
        }
        if (activeConnectorPickMode) {
            const hit = raycastFace(pickableMeshes(), raycaster, ndc, camera, sectionFilter);
            if (hit !== undefined) {
                faceHighlighter.highlight(hit.mesh);
            } else {
                faceHighlighter.clear();
            }
            renderScene();
            return;
        }
        if (activeFacePickMode !== undefined) {
            const hit = raycastFace(pickableMeshes(), raycaster, ndc, camera, sectionFilter);
            if (hit !== undefined) {
                faceHighlighter.highlight(hit.mesh);
            } else {
                faceHighlighter.clear();
            }
            renderScene();
            return;
        }
        // Explicit Edge/Vertex filters: hover highlight/marker only for the
        // active candidate; Back edges behind visible faces are rejected by
        // the depth check inside the picker.
        if (selectionFilterMode === 'edge') {
            const nextLine = pickEdgeAtPointer(event.clientX, event.clientY)?.line;
            if (nextLine !== selectionHoverEdge) {
                selectionHoverEdge = nextLine;
                applySelectionDetailHighlight();
                renderScene();
            }
            return;
        }
        if (selectionFilterMode === 'vertex') {
            const picked = pickVertexAtPointer(event.clientX, event.clientY);
            const next: MeasurePoint3D | undefined = picked !== undefined ? [picked.point.x, picked.point.y, picked.point.z] : undefined;
            const changed =
                next === undefined
                    ? selectionHoverVertex !== undefined
                    : selectionHoverVertex === undefined ||
                      selectionHoverVertex[0] !== next[0] ||
                      selectionHoverVertex[1] !== next[1] ||
                      selectionHoverVertex[2] !== next[2];
            if (changed) {
                selectionHoverVertex = next;
                applySelectionDetailHighlight();
                renderScene();
            }
        }
    };
    renderer.domElement.addEventListener('pointermove', onPickPointerMove);

    const dispatchSketchMenuAction = (action: SketchContextMenuAction): void => {
        switch (action.kind) {
            case 'constraint':
            case 'valueConstraint':
                controller.applyConstraintToTargets(action.constraint, action.targetIds).catch((err) => {
                    console.error('[CAD] sketch context constraint failed:', err);
                });
                break;
            case 'setConstruction':
                controller.setPrimitivesConstruction(action.ids, action.construction).catch((err) => {
                    console.error('[CAD] sketch context construction failed:', err);
                });
                break;
            case 'delete':
                controller.deletePrimitives(action.ids).catch((err) => {
                    console.error('[CAD] sketch context delete failed:', err);
                });
                break;
            case 'clearSelection':
                controller.clearSelection();
                break;
            case 'fitSketch':
                controller.fitView();
                break;
            case 'toggleGrid':
                controller.setGridEnabled(action.enabled);
                break;
            case 'finishSketch':
                onExitSketch().catch((err) => {
                    console.error('[CAD] finish sketch from context menu failed:', err);
                });
                break;
        }
    };

    const openSketchMenu = (event: MouseEvent): void => {
        const targetId = controller.getContextTargetIdAt(event.clientX, event.clientY);
        controller.selectPrimitiveForContextMenu(targetId);
        const selection = sketchContextTargets(controller.getSelectedPrimitives());
        const rect = container.getBoundingClientRect();
        const menu = openContextMenu(
            container,
            buildSketchContextMenu({
                selection,
                gridEnabled: controller.isGridEnabled(),
                canvas: targetId === undefined
            }),
            { x: event.clientX - rect.left, y: event.clientY - rect.top },
            dispatchSketchMenuAction,
            { className: 'cad-sketch-context-menu' }
        );
        closeContextMenu = menu;
    };

    const onContextMenu = (event: MouseEvent): void => {
        if (dimensionHandleSession.isDragging) {
            event.preventDefault();
            return;
        }
        if (
            activeFacePickMode === undefined &&
            activeDressUpPickMode === undefined &&
            !activeHolePickMode &&
            !activeCurvePickMode &&
            !activeBooleanToolPickMode &&
            !activeDrawingDimensionPickMode &&
            !activeConnectorPickMode
        ) {
            // No pick mode: the viewport's own menu replaces the browser
            // default. An empty document has nothing to act on.
            if (controller.isActive) {
                event.preventDefault();
                // A right-click during a drawing/constraint gesture cancels it,
                // matching the Escape gesture, instead of stacking a menu over
                // the in-progress preview.
                if (
                    controller.getTool() !== 'select' ||
                    controller.getSession()?.isInProgress() === true ||
                    controller.getConstraintInput() !== undefined
                ) {
                    controller.cancel();
                    if (controller.getTool() !== 'select') {
                        controller.setTool('select');
                    }
                    return;
                }
                controller.cancelAutoDimension();
                openSketchMenu(event);
                return;
            }
            if (meshes.length === 0) {
                return;
            }
            event.preventDefault();
            onSelectionActionCapture?.(undefined);
            closeViewportOverlays();
            const rect = renderer.domElement.getBoundingClientRect();
            const ndc = pointerToNdc(event.clientX, event.clientY, rect);
            const pickable = pickableMeshes();
            const hit = raycastFace(pickable, raycaster, ndc, camera, sectionFilter);
            // Every distinct face under the pointer feeds Select Other; the
            // nearest one is the normal menu's solid/feature target. Select
            // Other is a face picker: it belongs to Auto and Face modes only.
            const candidates =
                selectionFilterMode === 'auto' || selectionFilterMode === 'face'
                    ? raycastFaceCandidates(pickable, raycaster, ndc, camera, 16, sectionFilter)
                    : [];
            contextMenuCandidates = candidates;
            // Attribution: instance → feature via the source body id
            // (`body:<bodyId>` same-document parts); plain faces use bodyId.
            const instanceId = (hit?.mesh.userData as { instanceId?: unknown } | undefined)?.instanceId;
            let bodyId = hit?.bodyId;
            if (bodyId === undefined && typeof instanceId === 'string') {
                const assembly = documentStore.document !== undefined ? getAssemblySection(documentStore.document) : undefined;
                const part = assembly?.instances.find((i) => i.id === instanceId)?.part;
                if (part !== undefined && part.startsWith('body:')) {
                    bodyId = part.slice('body:'.length);
                }
            }
            const featureId = attributeBodyToFeature(bodyId, documentStore.document?.features);
            const containerRect = container.getBoundingClientRect();
            const anchor = { x: event.clientX - containerRect.left, y: event.clientY - containerRect.top };
            const menu = openViewportContextMenu(
                container,
                buildViewportContextMenu({
                    solid: hit !== undefined ? { solidId: hit.solidId, featureId, bodyId } : undefined,
                    explodeFactor,
                    hiddenCount: hiddenSolidIds.size,
                    isolationActive: getIsolationActive(),
                    previousViewCount: cameraHistory.size,
                    sectionActive: isSectionActive(),
                    selectedIds: currentSelection.solidIds ?? (currentSelection.solidId !== undefined ? [currentSelection.solidId] : []),
                    hasSelection: hasViewportSelection(),
                    selectOtherCount: candidates.length,
                    nukeAiActions: getNukeAiActions()
                }),
                anchor,
                (action) => {
                    if (action.kind !== 'selectOther') {
                        contextMenuCandidates = [];
                    }
                    switch (action.kind) {
                        case 'editFeature':
                            onEditFeatureRequest(action.featureId);
                            break;
                        case 'measure':
                            onStartMeasureTool(action.tool);
                            break;
                        case 'fitSolid':
                            fitToSolid(action.solidId);
                            break;
                        case 'hideSolid':
                            onHideSolid(action.solidId);
                            break;
                        case 'isolateSolid':
                            onIsolateSolid(action.solidId);
                            break;
                        case 'hideSolids':
                            onHideSolids(action.solidIds);
                            break;
                        case 'isolateSolids':
                            onIsolateSolids(action.solidIds);
                            break;
                        case 'exitIsolation':
                            onExitIsolation();
                            break;
                        case 'fitSelected':
                            fitSelectedSolids(action.solidIds);
                            break;
                        case 'previousView':
                            restorePreviousView();
                            break;
                        case 'fitAll':
                            fitAllView();
                            break;
                        case 'resetExplode':
                            onResetExplode();
                            break;
                        case 'showAll':
                            onShowAllSolids();
                            break;
                        case 'toggleSection':
                            onToggleSection();
                            break;
                        case 'clearSelection':
                            onClearSelection();
                            break;
                        case 'revealFeature':
                            onRevealFeature(action.featureId);
                            break;
                        case 'selectOther': {
                            const rows = buildSelectOtherRows(contextMenuCandidates, documentStore.document, measurementDecimals.length);
                            contextMenuCandidates = [];
                            closeSelectOtherMenu?.();
                            closeSelectOtherMenu = openSelectOtherMenu(container, rows, anchor, (pick) => {
                                // Mirror the normal click path: a viewport pick
                                // clears any curve selection.
                                documentStore.selectCurve(undefined);
                                onSelect({ solidId: pick.solidId, faceId: pick.faceId });
                            });
                            break;
                        }
                        case 'appearance':
                            onOpenBodyAppearance(action.bodyId);
                            break;
                        case 'contextAction':
                            onExecuteContextAction(action.commandId);
                            break;
                        case 'noop':
                            break;
                    }
                },
                () => {
                    // Outside/Escape/cleanup dismissals end the candidate
                    // session; an item dispatch clears it after use.
                    contextMenuCandidates = [];
                }
            );
            closeContextMenu = menu;
            return;
        }
        event.preventDefault();
        closeViewportOverlays();
        faceHighlighter.clear();
        edgeHighlighter.clear();
        if (activeDressUpPickMode !== undefined) {
            onDressUpPickCancel();
        } else if (activeHolePickMode) {
            onHolePickCancel();
        } else if (activeCurvePickMode) {
            curvePickHoverId = undefined;
            applyCurveHighlight();
            onCurvePickCancel();
        } else if (activeBooleanToolPickMode) {
            faceHighlighter.clear();
            onBooleanToolPickCancel();
        } else if (activeDrawingDimensionPickMode) {
            edgeHighlighter.clear();
            onDrawingDimensionEdgePickCancel();
        } else if (activeConnectorPickMode) {
            faceHighlighter.clear();
            onConnectorPickCancel();
        } else {
            onFacePickCancel();
        }
    };
    renderer.domElement.addEventListener('contextmenu', onContextMenu);

    const updateLastPointerPosition = (event: PointerEvent | MouseEvent): void => {
        const rect = container.getBoundingClientRect();
        lastPointerPosition = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    };

    const onPointerDown = (event: PointerEvent): void => {
        updateLastPointerPosition(event);
        if (!controller.isActive || activeFacePickMode !== undefined) {
            return;
        }
        if (measureState.active && measureState.mode === 'sketch') {
            // Left clicks feed the measure tool; pan gestures still reach the sketch controller.
            if (event.button === 0 && !event.shiftKey) {
                const point = measureSketchPoint(event.clientX, event.clientY);
                if (point !== undefined) {
                    measureHover = undefined;
                    onMeasurePoint(point);
                    renderScene();
                }
                return;
            }
            controller.onPointerDown(event.clientX, event.clientY, event.ctrlKey || event.metaKey, event.shiftKey, event.button);
            return;
        }
        controller.onPointerDown(event.clientX, event.clientY, event.ctrlKey || event.metaKey, event.shiftKey, event.button);
    };
    const onSketchPointerMove = (event: PointerEvent): void => {
        updateLastPointerPosition(event);
        if (!controller.isActive || activeFacePickMode !== undefined) {
            return;
        }
        if (measureState.active && measureState.mode === 'sketch') {
            measureHover = measureSketchPoint(event.clientX, event.clientY);
            renderScene();
            return;
        }
        controller.onPointerMove(event.clientX, event.clientY);
    };
    const onPointerUp = (event: PointerEvent): void => {
        // A right pointerup precedes `contextmenu` on Windows; letting it reach
        // the session would commit the point the new right-click contract is
        // about to cancel. Middle is still needed to end a pan.
        if (!controller.isActive || activeFacePickMode !== undefined || (event.button !== 0 && event.button !== 1)) {
            return;
        }
        void controller.onPointerUp(event.clientX, event.clientY);
    };
    const onWheel = (event: WheelEvent): void => {
        if (!controller.isActive) {
            return;
        }
        event.preventDefault();
        controller.onWheel(event.clientX, event.clientY, event.deltaY);
    };
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onSketchPointerMove);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('wheel', onWheel, { passive: false });

    // Viewport-scoped keyboard handling: the window keydown handlers below only
    // fire while focus sits inside the viewport container (the canvas and every
    // overlay control live inside it), so Theia's own shortcuts keep working
    // when an editor or another widget holds focus. Clicking a blank spot of
    // the viewport pulls focus onto the container; clicking an interactive
    // control lets the browser focus that control, which stays in the container.
    // The tool-key handlers (onKeyDown, section Escape) listen in the CAPTURE
    // phase: Theia's KeybindingRegistry dispatches matched keybindings from a
    // document-capture listener and stopPropagation()s them, so a bubble-phase
    // listener would never see Escape/Enter while e.g. a notification toast is
    // visible. Capture on window runs before document capture; the handlers
    // keep their focus and text-field guards, and keys they don't claim still
    // propagate to Theia.
    // Search owns its keys even when focus moves from the input to a pin or Clear recent.
    const viewportHasFocus = (): boolean =>
        container.contains(document.activeElement) &&
        !document.activeElement?.closest('.cad-command-search-popover') &&
        !document.activeElement?.closest('.cad-shortcut-reference-panel');
    const onContainerPointerDown = (event: PointerEvent): void => {
        const target = event.target;
        if (target instanceof Element && target.closest('button, input, select, textarea, a[href], [tabindex]')) {
            return;
        }
        container.focus({ preventScroll: true });
    };
    container.addEventListener('pointerdown', onContainerPointerDown);

    const onKeyDown = (event: KeyboardEvent): void => {
        if (dimensionHandleSession.isDragging) {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopImmediatePropagation();
                dimensionHandleSession.cancel(dimensionHandleSession.activePointerId, dimensionHandleDragIdentity);
                dimensionHandleGrip.classList.remove('dragging');
                clearDimensionHandleDragState();
            }
            return;
        }
        if (!viewportHasFocus()) {
            return;
        }
        // The shortcut reference panel owns its keys: typed keys must never
        // dispatch CAD actions and Escape closes the panel first.
        if (event.target instanceof Element && event.target.closest('.cad-shortcut-reference-panel') !== null) {
            return;
        }
        if (activeDressUpPickMode !== undefined) {
            if (event.key === 'Escape') {
                event.preventDefault();
                faceHighlighter.clear();
                edgeHighlighter.clear();
                onDressUpPickCancel();
            }
            return;
        }
        if (activeHolePickMode) {
            if (event.key === 'Escape') {
                event.preventDefault();
                faceHighlighter.clear();
                onHolePickCancel();
            }
            return;
        }
        if (activeCurvePickMode) {
            if (event.key === 'Escape') {
                event.preventDefault();
                curvePickHoverId = undefined;
                applyCurveHighlight();
                onCurvePickCancel();
            }
            return;
        }
        if (activeBooleanToolPickMode) {
            if (event.key === 'Escape') {
                event.preventDefault();
                faceHighlighter.clear();
                onBooleanToolPickCancel();
            }
            return;
        }
        if (activeDrawingDimensionPickMode) {
            if (event.key === 'Escape') {
                event.preventDefault();
                edgeHighlighter.clear();
                onDrawingDimensionEdgePickCancel();
            }
            return;
        }
        if (activeConnectorPickMode) {
            if (event.key === 'Escape') {
                event.preventDefault();
                faceHighlighter.clear();
                onConnectorPickCancel();
            }
            return;
        }
        if (activeFacePickMode !== undefined) {
            if (event.key === 'Escape') {
                event.preventDefault();
                faceHighlighter.clear();
                onFacePickCancel();
            }
            return;
        }
        // Measure sits below the pick modes in the escape chain but above the
        // sketch session: while measuring, Enter/Escape end the tool instead of
        // cancelling a sketch operation. Text fields keep their keys.
        if (measureState.active) {
            if (event.key === 'Escape' || event.key === 'Enter') {
                const target = event.target;
                const isTextField =
                    target instanceof HTMLInputElement ||
                    target instanceof HTMLTextAreaElement ||
                    target instanceof HTMLSelectElement ||
                    (target instanceof HTMLElement && target.isContentEditable);
                if (!isTextField) {
                    event.preventDefault();
                    onMeasureDeactivate();
                }
            }
            return;
        }
        if (event.key === 'Escape' && !controller.isActive && onSelectionActionEscape?.() === true) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        // A picked selection-filter detail (edge/vertex/body/face) is cleared
        // before any lower-priority Escape handler: overlays still own their
        // own Escape through the guard below.
        if (
            event.key === 'Escape' &&
            !controller.isActive &&
            !measureState.active &&
            decideSelectionEscape(activeSelectionDetail) === 'clear-detail' &&
            container.querySelector(
                '.cad-viewport-context-menu, .cad-select-other-menu, .cad-shortcut-bar, .cad-command-search-popover, [role="dialog"]'
            ) === null
        ) {
            const target = event.target;
            const isTextField =
                target instanceof HTMLInputElement ||
                target instanceof HTMLTextAreaElement ||
                target instanceof HTMLSelectElement ||
                (target instanceof HTMLElement && target.isContentEditable);
            if (!isTextField) {
                event.preventDefault();
                event.stopPropagation();
                clearActiveSelectionDetail(true);
                selectionExpectedSelection = {};
                onClearSelection();
                renderScene();
                return;
            }
        }
        // Document-mode Escape clears the selection. It sits after the pick and
        // measure branches (they return above) but before the sketch-session
        // block below, so it never takes Escape from an active tool. Section
        // view, transient overlays, and dialogs own Escape through their own
        // handlers and leave selection clearing to a later press.
        if (
            event.key === 'Escape' &&
            !controller.isActive &&
            !measureState.active &&
            !isSectionActive() &&
            activeFacePickMode === undefined &&
            activeDressUpPickMode === undefined &&
            !activeHolePickMode &&
            !activeCurvePickMode &&
            !activeBooleanToolPickMode &&
            !activeDrawingDimensionPickMode &&
            !activeConnectorPickMode &&
            hasViewportSelection() &&
            // Transient overlays own Escape: the menu, shortcut bar, and command
            // search run their own window-capture handlers, and NukeDialog
            // listens on document capture, which this handler's
            // stopPropagation() would swallow.
            container.querySelector(
                '.cad-viewport-context-menu, .cad-select-other-menu, .cad-shortcut-bar, .cad-command-search-popover, [role="dialog"]'
            ) === null
        ) {
            const target = event.target;
            const isTextField =
                target instanceof HTMLInputElement ||
                target instanceof HTMLTextAreaElement ||
                target instanceof HTMLSelectElement ||
                (target instanceof HTMLElement && target.isContentEditable);
            if (!isTextField) {
                event.preventDefault();
                event.stopPropagation();
                onClearSelection();
            }
        }
        // An open picker or diagnostics panel owns Escape and must not edit the sketch behind it.
        if (
            event.target instanceof Element &&
            event.target.closest(
                '.cad-sketch-diagnostics-popover, .cad-sketch-review[aria-expanded="true"], .cad-sketch-constraint-bar [role="combobox"][aria-expanded="true"]'
            )
        ) {
            return;
        }
        // Q shortcut bar: available in both document and sketch mode when no
        // transient tool or text field is active and no modifier is held.
        if (event.key === 'q' || event.key === 'Q') {
            const target = event.target;
            const isTextField =
                target instanceof HTMLInputElement ||
                target instanceof HTMLTextAreaElement ||
                target instanceof HTMLSelectElement ||
                (target instanceof HTMLElement && target.isContentEditable);
            if (
                !isTextField &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.altKey &&
                !event.shiftKey &&
                !controller.isPlacementEntryActive() &&
                container.querySelector('.cad-shortcut-reference-panel, .cad-command-search-popover') === null
            ) {
                event.preventDefault();
                const mode = controller.isActive ? 'sketch' : 'document';
                onShortcutBarRequest(mode, { ...lastPointerPosition });
            }
            return;
        }

        if (!controller.isActive) {
            return;
        }
        // The right-click menu owns its own Escape dismissal; do not also clear
        // the sketch selection or delete geometry behind it.
        if (container.querySelector('.cad-viewport-context-menu') !== null) {
            return;
        }
        // Give focused sketch buttons their native keyboard activation.
        if (event.key === 'Enter' && event.target instanceof Element && event.target.closest('button')) {
            return;
        }
        // Text fields (constraint value box, dimension editor, parameters panel)
        // consume Delete/Backspace/Escape; never route them to the sketch session.
        const target = event.target;
        if (
            target instanceof HTMLInputElement ||
            target instanceof HTMLTextAreaElement ||
            target instanceof HTMLSelectElement ||
            (target instanceof HTMLElement && target.isContentEditable)
        ) {
            return;
        }
        if (controller.isPlacementEntryActive()) {
            if (event.key === 'Escape') {
                event.preventDefault();
                controller.cancelPlacementEntry();
            } else if (event.key === 'Enter') {
                event.preventDefault();
                controller.finishInProgress().catch((err) => {
                    console.error('[CAD] apply placement failed:', err);
                });
            }
            return;
        }
        const placementState = controller.getPlacementState();
        if (
            placementState?.available === true &&
            !placementState.active &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            !event.shiftKey &&
            !event.isComposing &&
            (event.key === '.' || /^[0-9]$/.test(event.key))
        ) {
            event.preventDefault();
            const started = controller.startPlacementEntry(event.key);
            if (started.started) {
                const target = started.focusField ?? placementState.fields[0]?.key;
                window.requestAnimationFrame(() => {
                    const input =
                        target !== undefined ? container.querySelector<HTMLInputElement>(`[data-placement-field="${target}"]`) : null;
                    (input ?? container.querySelector<HTMLElement>('.cad-sketch-placement-entry input'))?.focus({ preventScroll: true });
                });
            }
            return;
        }
        if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault();
            controller.onDeleteKey();
        } else if (event.key === 'Escape') {
            event.preventDefault();
            controller.onEscape();
        } else if (event.key === 'Enter') {
            // Enter finishes the in-progress entity (B-spline pole gesture).
            event.preventDefault();
            controller.finishInProgress().catch((err) => {
                console.error('[CAD] finish in-progress failed:', err);
            });
        } else if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
            if (event.key === 'm' || event.key === 'M') {
                // Mode key for polyline/rectangle/polygon variants (not a tool shortcut).
                event.preventDefault();
                controller.cycleToolMode();
                return;
            }
            const tool = SKETCH_TOOL_SHORTCUTS[event.key.toLowerCase()];
            if (tool !== undefined) {
                event.preventDefault();
                controller.setTool(tool);
            }
        }
    };
    window.addEventListener('keydown', onKeyDown, true);

    // Freeze navigation while an additive-select modifier is held (see
    // applyControlsEnabled). Keyup outside the window loses the release, so
    // blur also resets; typing in inputs is unaffected (orbit only acts on
    // canvas gestures, and pick handlers already read the same modifiers).
    const onAdditiveModifierDown = (event: KeyboardEvent): void => {
        if (event.key !== 'Control' && event.key !== 'Meta') {
            return;
        }
        if (!additiveModifierHeld) {
            additiveModifierHeld = true;
            applyControlsEnabled();
            // Crosshair signals pick mode; cleared on release/blur/cleanup.
            renderer.domElement.style.cursor = 'crosshair';
        }
    };
    const onAdditiveModifierUp = (event: KeyboardEvent): void => {
        if (event.key !== 'Control' && event.key !== 'Meta') {
            return;
        }
        if (!event.ctrlKey && !event.metaKey) {
            additiveModifierHeld = false;
            applyControlsEnabled();
            renderer.domElement.style.cursor = '';
        }
    };
    const onAdditiveModifierBlur = (): void => {
        if (additiveModifierHeld) {
            additiveModifierHeld = false;
            applyControlsEnabled();
            renderer.domElement.style.cursor = '';
        }
    };
    window.addEventListener('keydown', onAdditiveModifierDown);
    window.addEventListener('keyup', onAdditiveModifierUp);
    window.addEventListener('blur', onAdditiveModifierBlur);

    const onFitKey = (event: KeyboardEvent): void => {
        if (dimensionHandleSession.isDragging || !viewportHasFocus()) {
            return;
        }
        if (event.key !== 'f' && event.key !== 'F' && event.key !== '.') {
            return;
        }
        const target = event.target;
        if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
            return;
        }
        if (target instanceof HTMLElement && target.isContentEditable) {
            return;
        }
        if (target instanceof HTMLElement && target.closest('.cad-viewport-context-menu') !== null) {
            return;
        }
        if (target instanceof HTMLElement && target.closest('.cad-shortcut-reference-panel') !== null) {
            return;
        }
        if (controller.isActive) {
            // The sketch context menu advertises F for Fit Sketch; the
            // document-only guard must not swallow it in sketch mode.
            event.preventDefault();
            controller.fitView();
            return;
        }
        if (
            activeFacePickMode !== undefined ||
            activeDressUpPickMode !== undefined ||
            activeHolePickMode ||
            activeCurvePickMode ||
            activeBooleanToolPickMode ||
            activeDrawingDimensionPickMode
        ) {
            return;
        }
        fitView();
    };
    window.addEventListener('keydown', onFitKey);

    // Tab toggles sketch mode (enter when idle, exit while sketching).
    const onTabKey = (event: KeyboardEvent): void => {
        if (dimensionHandleSession.isDragging || !viewportHasFocus()) {
            return;
        }
        if (
            event.key !== 'Tab' ||
            (event.target instanceof Element &&
                event.target.closest(
                    '.cad-viewport-error-banner, .cad-first-solid-guide, .cad-sketch-datum-picker, .cad-shortcut-reference-panel'
                ))
        ) {
            return;
        }
        if (
            activeFacePickMode !== undefined ||
            activeDressUpPickMode !== undefined ||
            activeHolePickMode ||
            activeCurvePickMode ||
            activeBooleanToolPickMode ||
            activeDrawingDimensionPickMode
        ) {
            return;
        }
        const target = event.target;
        if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
            return;
        }
        if (target instanceof HTMLElement && target.isContentEditable) {
            return;
        }
        if (controller.isActive && (controller.isPlacementEntryActive() || controller.getPlacementState()?.active === true)) {
            return;
        }
        event.preventDefault();
        // A context menu is an unmanaged DOM child of the persistent container;
        // dismiss it before React swaps the document/sketch branches.
        closeViewportOverlays();
        onToggleSketchMode();
    };
    window.addEventListener('keydown', onTabKey);

    // Escape exits section mode unless a pick mode, sketch session, dialog,
    // command search, or text field consumes the key first (same guards as the
    // fit/tab keys), and always closes an open bottom-bar popover.
    // Capture phase, for the same Theia keybinding race as onKeyDown.
    const onSectionEscapeKey = (event: KeyboardEvent): void => {
        if (dimensionHandleSession.isDragging || !viewportHasFocus()) {
            return;
        }
        if (event.key !== 'Escape') {
            return;
        }
        if (event.defaultPrevented) {
            return;
        }
        if (container.querySelector('.cad-command-search-popover, .cad-shortcut-reference-panel') !== null) {
            // The overlay's own capture handler closes it and stops the event;
            // never exit section mode on the same press.
            return;
        }
        if (container.querySelector('[role="dialog"]') !== null) {
            // A modal/non-modal editor or confirmation owns Escape (including
            // leaving viewport adjustment); never consume it here.
            return;
        }
        if (
            controller.isActive ||
            activeFacePickMode !== undefined ||
            activeDressUpPickMode !== undefined ||
            activeHolePickMode ||
            activeCurvePickMode ||
            activeBooleanToolPickMode ||
            activeDrawingDimensionPickMode
        ) {
            return;
        }
        const target = event.target;
        if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
            return;
        }
        if (target instanceof HTMLElement && target.isContentEditable) {
            return;
        }
        const hasPopover = container.querySelector('.cad-viewport-popover') !== null;
        if (!hasPopover && activeSection === undefined) {
            return;
        }
        event.preventDefault();
        onClosePopover();
        if (activeSection === undefined) {
            return;
        }
        activeSection = undefined;
        applyShading();
        onExitSection();
    };
    window.addEventListener('keydown', onSectionEscapeKey, true);

    // Fires immediately with the current selection, then on every change.
    // Any external writer (outline, Feature Tree, BOM, selectRegions) clears
    // transient picked detail; only the viewport's own just-issued selection
    // keeps its detail alive.
    const selectionDisposable = subscribeSelection((selection) => {
        if (activeSelectionDetail !== undefined) {
            const expected = selectionExpectedSelection;
            selectionExpectedSelection = undefined;
            const same =
                expected !== undefined &&
                expected.solidId === selection.solidId &&
                expected.faceId === selection.faceId &&
                JSON.stringify(expected.solidIds ?? []) === JSON.stringify(selection.solidIds ?? []);
            if (!same) {
                clearActiveSelectionDetail(true);
            }
        }
        currentSelection = selection;
        applyHighlight();
    });

    // Per-body appearance overrides are document state but display-only: every
    // store change re-derives the material map and re-applies shading (which
    // re-renders). Rebuild scheduling belongs to the widget, never this sync.
    const unsubscribeBodyAppearances = documentStore.onChange(() => {
        syncBodyAppearances();
        applyShading();
    });
    // Fires immediately with the current hidden set, then on every change;
    // applyShading re-applies visibility and re-renders.
    const hiddenSolidsDisposable = subscribeHiddenSolids((ids) => {
        hiddenSolidIds = new Set(ids);
        faceHighlighter.clear();
        edgeHighlighter.clear();
        selectionHoverEdge = undefined;
        selectionHoverVertex = undefined;
        curvePickHoverId = undefined;
        measureHover = undefined;
        if (activeSelectionDetail !== undefined && hiddenSolidIds.has(activeSelectionDetail.solidId)) {
            clearActiveSelectionDetail(true);
        } else {
            applySelectionDetailHighlight();
        }
        applyShading();
    });

    // Re-reads the theme CSS vars and re-colors scene + shared materials. A
    // no-op re-read when the vars are unchanged. Theme and gradient styles
    // re-resolve here; dark/light stay fixed to their constants.
    const applyThemeColors = (): void => {
        const nextBackground = applyBackground();
        const nextColors = cadViewportColors(nextBackground, readThemeColor(container, '--theia-foreground', '#cccccc'));
        baseColor.set(nextColors.body);
        edgeColor.set(nextColors.edges);
        // Shared materials re-color in place; per-mesh state is untouched.
        bodyMaterial.color.copy(baseColor);
        syncBodyAppearances();
        recolorBodyAppearanceMaterials();
        edgeLineMaterial.color.set(edgeColor);
        curveLineMaterial.color.set(edgeColor);
        previewGhostMaterial.color.copy(baseColor);
        selectedColor.set(readThemeColor(container, '--theia-focusBorder', '#007fd4'));
        applyHighlight();
        controller.refreshThemeColors();
        renderScene();
    };

    let themeColorsDisposed = false;
    const themeDisposable = subscribeThemeChange(applyThemeColors);
    // The initial scene background was read synchronously above; at startup
    // the theme stylesheet can still be injecting, so the first read may fall
    // back to the dark default under a light theme. Re-read once after first
    // paint — a no-op when the vars already resolved.
    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            if (!themeColorsDisposed) {
                applyThemeColors();
            }
        });
    });

    const resizeObserver = new ResizeObserver(() => {
        const w = container.clientWidth;
        const h = container.clientHeight;
        if (w > 0 && h > 0) {
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
            renderer.setSize(w, h);
            controller.onResize();
            renderScene();
        }
    });
    resizeObserver.observe(container);

    renderScene();

    return {
        controller,
        updateModel: buildModel,
        updateSelectedCurve: (curveId) => {
            selectedCurveId = curveId;
            applyCurveHighlight();
            renderScene();
        },
        setFacePickMode: (mode) => {
            activeFacePickMode = mode;
            if (mode === undefined) {
                faceHighlighter.clear();
            }
            // Tool pick ended: the ordinary filter's hover/selection highlight
            // returns if the prior mode is still valid; while a tool is active
            // the marker hides.
            applySelectionDetailHighlight();
            renderScene();
        },
        setDressUpPickMode: (mode) => {
            activeDressUpPickMode = mode;
            if (mode === undefined) {
                faceHighlighter.clear();
                edgeHighlighter.clear();
            }
            applySelectionDetailHighlight();
            renderScene();
        },
        setHolePickMode: (active) => {
            activeHolePickMode = active;
            if (!active) {
                faceHighlighter.clear();
            }
            applySelectionDetailHighlight();
            renderScene();
        },
        setCurvePickMode: (active) => {
            activeCurvePickMode = active;
            if (!active) {
                curvePickHoverId = undefined;
                applyCurveHighlight();
            }
            applySelectionDetailHighlight();
            renderScene();
        },
        setBooleanToolPickMode: (active) => {
            activeBooleanToolPickMode = active;
            if (!active) {
                faceHighlighter.clear();
            }
            applySelectionDetailHighlight();
            renderScene();
        },
        setDrawingDimensionPickMode: (active) => {
            activeDrawingDimensionPickMode = active;
            if (!active) {
                edgeHighlighter.clear();
            }
            applySelectionDetailHighlight();
            renderScene();
        },
        setConnectorPickMode: (active) => {
            activeConnectorPickMode = active;
            if (!active) {
                faceHighlighter.clear();
            }
            applySelectionDetailHighlight();
            renderScene();
        },
        setSelectionFilterMode: (mode) => {
            if (selectionFilterMode === mode) {
                return;
            }
            selectionFilterMode = mode;
            selectionExpectedSelection = undefined;
            clearActiveSelectionDetail(true);
            applySelectionDetailHighlight();
            renderScene();
        },
        setConnectorTriads,
        setPreviewTessellation,
        setGhostTessellation,
        setRepairPreviewRequest,
        setOriginAxes,
        fitView,
        fitSelectedSolids,
        zoomView,
        setStandardView,
        getCameraState,
        setCameraState,
        recallCameraState,
        setShading,
        setGhostOpacity,
        setColorByMaterial,
        setViewportBackground,
        setNavigationStyle,
        setSection,
        setExplodeFactor: (factor, direction) => {
            const next = clampExplodeFactor(factor);
            if (direction !== explodeDirection) {
                explodeDirection = direction;
                explodeOffsets = undefined;
                if (explodeFactor > 0) measureHover = undefined;
            }
            if (next !== explodeFactor) {
                // A view transform change invalidates hover feedback over the
                // old positions; pending picks are cleared by the React host.
                measureHover = undefined;
            }
            explodeFactor = next;
            applyExplode();
            renderScene();
        },
        snapView: (direction) => {
            setViewDirection(direction);
        },
        setAutoDimensionEnabled: (enabled) => {
            controller.setAutoDimensionEnabled(enabled);
        },
        setDimensionHandle,
        updateMeasureState: (state) => {
            measureState = state;
            if (!state.active) {
                measureHover = undefined;
                edgeHighlighter.clear();
                applySelectionDetailHighlight();
            } else {
                updateVertexSelectionMarker();
            }
            syncMeasureObjects();
            renderScene();
        },
        setMeasurementDecimals: (decimals) => {
            measurementDecimals.length = decimals.length;
            measurementDecimals.angle = decimals.angle;
            // Committed labels cache their text; refresh them on the next paint.
            renderScene();
        },
        cleanup: () => {
            if (dimensionHandleSession.isDragging) {
                dimensionHandleSession.finish('dispose');
            }
            dimensionHandleDragging = false;
            clearDimensionHandleDragState();
            dimensionHandleGrip.removeEventListener('pointerdown', onDimensionHandlePointerDown);
            dimensionHandleGrip.removeEventListener('pointermove', onDimensionHandlePointerMove);
            dimensionHandleGrip.removeEventListener('pointerup', onDimensionHandlePointerUp);
            dimensionHandleGrip.removeEventListener('pointercancel', onDimensionHandleLostCapture);
            dimensionHandleGrip.removeEventListener('lostpointercapture', onDimensionHandleLostCapture);
            window.removeEventListener('blur', onDimensionHandleWindowBlur);
            dimensionHandleLayer.remove();
            closeViewportOverlays();
            cameraHistory.clear();
            clearRepairPreviewOverlay();
            scene.remove(repairPreviewGroup);
            container.classList.remove('cad-viewport-gradient');
            measureLabelLayer.remove();
            scene.remove(measureGroup);
            scene.remove(vertexSelectionMarker);
            vertexSelectionGeometry.dispose();
            vertexSelectionMaterial.dispose();
            for (const visual of measureVisuals.values()) {
                if (visual.type === 'segment') {
                    visual.line.geometry.dispose();
                } else if (visual.type === 'angle') {
                    visual.lineBA.geometry.dispose();
                    visual.lineBC.geometry.dispose();
                }
            }
            measureVisuals.clear();
            pendingLine.geometry.dispose();
            measureSphereGeometry.dispose();
            measureLineMaterial.dispose();
            measureSphereMaterial.dispose();
            selectionDisposable.dispose();
            hiddenSolidsDisposable.dispose();
            unsubscribeBodyAppearances();
            disposeBodyAppearanceMaterials();
            themeColorsDisposed = true;
            themeDisposable.dispose();
            resizeObserver.disconnect();
            renderer.domElement.removeEventListener('click', onClick);
            renderer.domElement.removeEventListener('dblclick', onDblClick);
            renderer.domElement.removeEventListener('pointermove', onPickPointerMove);
            renderer.domElement.removeEventListener('contextmenu', onContextMenu);
            renderer.domElement.removeEventListener('pointerdown', onPointerDown);
            renderer.domElement.removeEventListener('pointerdown', onBoxSelectPointerDown);
            window.removeEventListener('pointermove', onBoxSelectPointerMove);
            window.removeEventListener('pointerup', onBoxSelectPointerUp);
            window.removeEventListener('pointercancel', onBoxSelectPointerCancel);
            boxSelectBand.remove();
            renderer.domElement.style.cursor = '';
            renderer.domElement.removeEventListener('pointermove', onSketchPointerMove);
            renderer.domElement.removeEventListener('pointerup', onPointerUp);
            renderer.domElement.removeEventListener('wheel', onWheel);
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('keydown', onAdditiveModifierDown);
            window.removeEventListener('keyup', onAdditiveModifierUp);
            window.removeEventListener('blur', onAdditiveModifierBlur);
            window.removeEventListener('keydown', onFitKey);
            window.removeEventListener('keydown', onTabKey);
            window.removeEventListener('keydown', onSectionEscapeKey, true);
            container.removeEventListener('pointerdown', onContainerPointerDown);
            controls.removeEventListener('start', onViewInteractionStart);
            controls.removeEventListener('change', renderScene);
            controls.dispose();
            controller.dispose();
            renderer.dispose();
            faceHighlighter.dispose();
            edgeHighlighter.dispose();
            if (renderer.domElement.parentElement === container) {
                container.removeChild(renderer.domElement);
            }
            // Instance groups share one BufferGeometry per source face —
            // dispose each geometry once.
            for (const geometry of new Set(meshes.map((mesh) => mesh.geometry))) {
                geometry.dispose();
            }
            for (const lines of connectorTriadLines) {
                lines.geometry.dispose();
                (lines.material as THREE.Material).dispose();
            }
            for (const line of edgeLines) {
                line.geometry.dispose();
            }
            for (const line of curveLines) {
                line.geometry.dispose();
            }
            for (const mesh of previewMeshes) {
                mesh.geometry.dispose();
            }
            for (const mesh of ghostMeshes) {
                mesh.geometry.dispose();
            }
            bodyMaterial.dispose();
            highlightMaterial.dispose();
            edgeLineMaterial.dispose();
            curveLineMaterial.dispose();
            curveLineHighlightMaterial.dispose();
            previewGhostMaterial.dispose();
            ghostCandidateMaterial.dispose();
            ghostChangedMaterial.dispose();
            previewMeshes = [];
            ghostMeshes = [];
            scene.remove(previewGroup);
            scene.remove(ghostGroup);
            for (const line of originAxisLines) {
                line.geometry.dispose();
                (line.material as THREE.Material).dispose();
            }
            scene.remove(originAxesGroup);
        }
    };
}

function buildCurveLine(curve: ParsedTessCurve, material: THREE.LineBasicMaterial): THREE.Line {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(curve.positions, 3));
    const line = new THREE.Line(geometry, material);
    line.userData = { curveId: curve.id, name: curve.name, closed: curve.closed };
    return line;
}

function readThemeColor(element: HTMLElement, variable: string, fallback: string): string {
    const value = getComputedStyle(element).getPropertyValue(variable).trim();
    return value || fallback;
}

function ExplodeDirectionPicker({
    direction,
    onChoose,
    onClose
}: {
    direction: ExplodeDirection;
    onChoose: (direction: ExplodeDirection) => void;
    onClose: () => void;
}): React.ReactElement {
    const [values, setValues] = React.useState(() => (direction ?? [1, 0, 0]).map((v) => String(v)));
    const custom = values.every((v) => v.trim() !== '')
        ? normalizeExplodeDirection([Number(values[0]), Number(values[1]), Number(values[2])])
        : undefined;
    const choices: ExplodeDirection[] = [undefined, [1, 0, 0], [0, 1, 0], [0, 0, 1]];
    return (
        <form
            className="cad-viewport-popover cad-viewport-explode-picker"
            aria-label="Explode direction"
            onKeyDown={(event) => {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    onClose();
                }
            }}
            onSubmit={(event) => {
                event.preventDefault();
                if (custom) onChoose(custom);
            }}
        >
            <strong>Explode direction</strong>
            <div className="cad-viewport-section-row">
                {choices.map((axis) => {
                    const label = explodeDirectionLabel(axis);
                    const active = explodeDirectionLabel(direction) === label;
                    return (
                        <button
                            type="button"
                            key={label}
                            aria-pressed={active}
                            className={`cad-viewport-section-axis${active ? ' active' : ''}`}
                            onClick={() => onChoose(axis)}
                        >
                            {label}
                        </button>
                    );
                })}
            </div>
            <span>Custom vector</span>
            <div className="cad-viewport-section-row">
                {values.map((value, i) => (
                    <label key={i}>
                        {'XYZ'[i]}
                        <input
                            type="number"
                            step="any"
                            value={value}
                            onChange={(event) => setValues(values.map((v, j) => (j === i ? event.target.value : v)))}
                        />
                    </label>
                ))}
            </div>
            {!custom && <span role="status">Enter a nonzero direction.</span>}
            <button type="submit" className="theia-button" disabled={!custom}>
                Apply vector
            </button>
        </form>
    );
}
