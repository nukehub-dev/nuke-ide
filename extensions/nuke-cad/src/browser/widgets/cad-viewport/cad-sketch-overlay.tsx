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
 * React overlay for interactive sketch mode inside the CAD viewport.
 *
 * In document mode it also hosts the document toolbar (new sketch, rebuild,
 * feature creation) and the feature creation dialog.
 *
 * @module nuke-cad/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { type MessageService } from '@theia/core/lib/common/message-service';
import { Tooltip, useTooltip } from 'nuke-essentials/lib/theme/browser/components/tooltip';
import {
    NukeAskAiMenu,
    NukeCheckbox,
    NukeDialog,
    NukeFormRow,
    NukePanel,
    NukeRibbon,
    NukeRibbonSection,
    NukeSection,
    NukeSelect,
    selectRibbonDensity,
    type NukeAskAiActionLike,
    type NukeRibbonDensity,
    type NukeRibbonItem
} from 'nuke-essentials/lib/theme/browser/components';
import type { NukeContextAction } from 'nuke-core/lib/common/nuke-context-action-protocol';
import { SketchModeController } from '../../sketch/sketch-mode-controller';
import {
    SKETCH_TOOL_SHORTCUTS,
    type SketchSession,
    type SketchTool,
    type ConstraintKind,
    type ConstraintToolKind,
    type SketchStatus
} from '../../sketch/sketch-session';
import { type DatumKind } from '../../sketch/sketch-math';
import {
    type SketchDimension,
    type DimensionKind,
    type DocumentUnits,
    type FeatureType,
    type FeatureParams,
    type FeatureDef,
    type CurvePoint,
    type FilletParams,
    type DraftParams,
    type ShellParams,
    type HoleParams,
    type BooleanParams,
    type LatticeParams,
    type TranslateParams,
    LATTICE_MAX_CELLS
} from '../../../common/cad-document';
import { type TopologyRef } from '../../../common/topology-refs';
import { CadDocumentStore } from '../../document/cad-document-store';
import {
    buildCadCommands,
    CAD_COMMAND_REASONS,
    CAD_RIBBON_GROUPS,
    cadCommandGroupLabel,
    type CadCommandContext,
    type CadCommandHandlers,
    type CadCommandSpec
} from '../../cad-command-registry';
import {
    type DragTargetFilter,
    type DraggablePanelApi,
    headerRegionTarget,
    useDraggablePanel,
    clampPanelPosition
} from './draggable-panel';
import { type DocumentTemplate } from '../../../common/document-templates';
import { type DressUpPickMode } from './dress-up-pick';
import { toggleBooleanToolBody } from './boolean-pick';
import { PadDialog } from './pad-dialog';
import { FeatureEditorHost, isMigratedFeatureEditorType } from './feature-editor-host';
import type { DimensionHandleDescriptor } from './dimension-handle';
import type { DimensionHandleViewAvailability, FilletPrePreviewSource } from './dimension-anchors';
import type { ParsedTessData } from './tess-reuse';
import type { FeatureEditorPrefill } from './selection-action-context';
import { sketchToolHint } from './sketch-tool-hint';
import { FirstSolidDrawing } from './first-solid-guide';
import { PlacementDimensionsOverlay } from './placement-dimensions-overlay';
import { CadCommandSearchLauncher, useRecentCadCommands } from './cad-command-search';
import { ShortcutReferencePanel } from './shortcut-reference-panel';
import { dispatchRepeatTarget, resolveRepeatTarget, type RepeatTarget, type RepeatTargetResolution } from '../../repeat-target';
import type { NavigationStyle } from './navigation-styles';
import { type CadCommandSearchAction } from './cad-command-search-model';
import { buildSketchConstraintSuggestions } from './sketch-constraint-suggestions';
import { sketchDiagnosticDetails, type SketchDiagnosticKind } from '../../sketch/sketch-diagnostic-details';
import {
    validateSweepPipeDraft,
    validateLoftDraft,
    validateHelicalSweepDraft,
    loftDraftFromParams,
    helicalSweepDraftFromParams,
    helixAxisUnit,
    moveLoftSection,
    validateExtrudeDraft,
    validateRevolveDraft,
    validatePrimitiveDraft,
    featurePreviewFailureText,
    subscribeFeaturePreviewResults,
    type FeaturePreviewRequest,
    type HelixAxis
} from './sweep-pipe';
import { coilSweepDraftFromParams, defaultCoilSweepDraft, validateCoilSweepDraft } from './coil-sweep-dialog';

/** Presses on the sketch toolbar's header pick it up; the collapsed toggle doubles as a handle. */
const TOOLBAR_DRAG_TARGET: DragTargetFilter = (target) => {
    const button = target.closest('button');
    if (target.closest('.cad-sketch-toolbar-toggle-anchor') !== null) {
        return button === null || button.classList.contains('cad-sketch-toolbar-toggle');
    }
    return target.closest('.cad-sketch-toolbar-header') !== null && button === null;
};

/** Double-click/right-click resets from the same regions, header buttons included. */
const TOOLBAR_RESET_TARGET: DragTargetFilter = (target) =>
    target.closest('.cad-sketch-toolbar-toggle-anchor') !== null || target.closest('.cad-sketch-toolbar-header') !== null;

const NUKE_PANEL_HEADER_TARGET = headerRegionTarget('.nuke-panel-header');

/** The feature dialog drags by its NukeDialog header; double-click/right-click there resets. */
const NUKE_DIALOG_HEADER_TARGET = headerRegionTarget('.nuke-dialog-header');

interface CadSketchOverlayProps {
    readonly controller: SketchModeController;
    readonly documentStore: CadDocumentStore;
    readonly messageService: MessageService;
    readonly setupVisible: boolean;
    readonly onStartGuide?: () => void;
    readonly onDismissGuide?: () => void;
    readonly featureCreationType?: FeatureType;
    readonly featureCreationBodyId?: string;
    /** One-shot selection-action prefill for a freshly opened Fillet/Chamfer editor. */
    readonly featureEditorPrefill?: FeatureEditorPrefill;
    readonly editFeature?: FeatureDef;
    readonly facePickMode?: 'sketchDatum' | 'externalGeometry';
    readonly dressUpPickMode?: DressUpPickMode;
    readonly holePickMode?: boolean;
    readonly shortcutBar?: { readonly mode: 'document' | 'sketch'; readonly anchor: { readonly x: number; readonly y: number } };
    /** Navigation style whose mouse gestures the shortcut reference lists. */
    readonly navigationStyle?: NavigationStyle;
    /** Window-local last successful creation target for Repeat (never persisted). */
    readonly repeatTarget?: RepeatTarget;
    /** Explicit command-history clear discards the repeat target. */
    readonly onClearCommandHistory?: () => void;
    readonly sketchAutoDimension: boolean;
    /** Display precision for live typed placement readouts and dimensions. */
    readonly lengthDecimals?: number;
    readonly angleDecimals?: number;
    /** Show text under ribbon action icons; false renders compact icon buttons. */
    readonly ribbonLabels: boolean;
    /** Command ids pinned inline in their ribbon section. */
    readonly ribbonPins: readonly string[];
    /** Toggle a command's inline pin state. */
    readonly onToggleRibbonPin: (commandId: string) => void;
    /** Command-backed context actions for the document toolbar menu. */
    readonly getNukeAiActions: () => readonly NukeContextAction[];
    /** Route a selected context action to the Theia command registry. */
    readonly onExecuteContextAction: (commandId: string) => void;
    /** Neutral CAD prompt actions resolved for the document toolbar. */
    readonly askAiActions: readonly NukeAskAiActionLike[];
    /** Open one prompt action through the neutral NukeAI command. */
    readonly onExecuteAskAi: (action: NukeAskAiActionLike) => void;
    readonly templates: ReadonlyArray<DocumentTemplate>;
    readonly onEnterSketch: (kind: DatumKind, offset: number) => void;
    /** Receives the full validated new-kind datum draft plus the picker offset. */
    readonly onEnterSketchDraft: (draft: DatumDraft, offset: number) => void;
    readonly onExitSketch: () => Promise<void>;
    readonly onStartFeatureCreation: (type: FeatureType) => void;
    readonly onAddFeature: (type: FeatureType, params: FeatureParams) => boolean | void | Promise<boolean | void>;
    readonly onEditFeature?: (id: string, params: FeatureParams) => boolean | void | Promise<boolean | void>;
    readonly onEditSketch: (sketchId: string) => void;
    readonly sketchEditing: boolean;
    readonly onStartSketchSetup: () => void;
    readonly onExportPython?: () => void;
    readonly onImportCad?: () => void;
    readonly onImportCadBody?: () => void;
    readonly onCreateW7xGenerator?: () => void;
    readonly onCreateW7xCoilStudy?: () => void;
    readonly onCreateW7xShapeStudy?: () => void;
    readonly onOpenFeatureTree?: () => void;
    readonly onOpenModelOutline?: () => void;
    readonly onNewDocument?: () => void;
    readonly onSaveDocument?: () => void;
    readonly onRebuildDocument?: () => void;
    readonly onCancelFeatureCreation: () => void;
    readonly onStartFacePick: (offset: number) => void;
    readonly onStartExternalGeometryPick: (featureId: string) => void;
    readonly onCancelFacePick: () => void;
    readonly onStartDressUpPick: (
        type: FeatureType,
        selecting: 'edge' | 'face',
        callback: (ref: TopologyRef) => void,
        tangentChain?: boolean
    ) => void;
    readonly onDressUpPickCancel: () => void;
    readonly onStartHolePick: (callback: (ref: TopologyRef, uv: [number, number]) => void) => void;
    readonly onHolePickCancel: () => void;
    readonly curvePickMode?: boolean;
    readonly onStartCurvePick: (callback: (curveId: string) => void) => void;
    readonly onCurvePickCancel: () => void;
    readonly booleanToolPickMode?: boolean;
    readonly onStartBooleanToolPick: (type: FeatureType, callback: (bodyId: string) => void) => void;
    readonly onBooleanToolPickCancel: () => void;
    readonly onPreviewChange?: (request: FeaturePreviewRequest | undefined) => void;
    /** Current viewport tessellation (never preview/ghost) for handle anchors. */
    readonly tessData?: ParsedTessData;
    /** Current viewport tessellation generation for handle descriptor provenance. */
    readonly meshGeneration?: number;
    /** Reject unsupported transformed assembly instances for handle anchors. */
    readonly transformedInstance?: boolean;
    /** Assembly occurrence scope for Fillet edge resolution. */
    readonly occurrenceId?: string;
    /** Verified fixed pre-feature edge source for edit-mode Fillet adjustment. */
    readonly filletPreFeatureSource?: FilletPrePreviewSource;
    /** Display-state restrictions for viewport dimension adjustment. */
    readonly dimensionHandleView?: DimensionHandleViewAvailability;
    /** Latest active handle descriptor; undefined when no editor is adjusting. */
    readonly onDimensionHandleChange?: (descriptor: DimensionHandleDescriptor | undefined) => void;
    /** Pointer-drag lifecycle mirror from the viewport handle surface. */
    readonly onDimensionHandleDraggingChange?: (dragging: boolean) => void;
    readonly measureActive?: boolean;
    readonly measureCount?: number;
    readonly measureListOpen?: boolean;
    readonly onToggleMeasure?: () => void;
    readonly onToggleMeasureList?: () => void;
    /** A modal import dialog owns the keyboard (the `/` search stays inert). */
    readonly importDialogOpen?: boolean;
    /** The W7-X coil-study dialog owns the keyboard (the `/` search stays inert). */
    readonly w7xStudyDialogOpen?: boolean;
    /** The W7-X coil shape-study dialog owns the keyboard (the `/` search stays inert). */
    readonly w7xShapeStudyDialogOpen?: boolean;
    readonly onCloseShortcutBar: () => void;
}

/**
 * Display key for a sketch tool, derived from the session module's shortcut
 * registry (single source of truth — never hardcoded per tool).
 */
function keyFor(tool: SketchTool): string {
    for (const [key, mapped] of Object.entries(SKETCH_TOOL_SHORTCUTS)) {
        if (mapped === tool) {
            return key.toUpperCase();
        }
    }
    return '';
}

const TOOLS: Array<{ tool: SketchTool; label: string; icon: string; key: string }> = [
    { tool: 'select', label: 'Select', icon: 'codicon-nuke-cad-select', key: keyFor('select') },
    { tool: 'point', label: 'Point', icon: 'codicon-nuke-cad-point', key: keyFor('point') },
    { tool: 'line', label: 'Line', icon: 'codicon-nuke-cad-line', key: keyFor('line') },
    { tool: 'circle', label: 'Circle', icon: 'codicon-nuke-cad-circle', key: keyFor('circle') },
    { tool: 'arc3', label: '3-Point Arc', icon: 'codicon-nuke-cad-arc', key: keyFor('arc3') },
    { tool: 'rectangle', label: 'Rectangle', icon: 'codicon-nuke-cad-rectangle', key: keyFor('rectangle') },
    { tool: 'slot', label: 'Slot', icon: 'codicon-nuke-cad-slot', key: keyFor('slot') },
    { tool: 'trim', label: 'Trim', icon: 'codicon-nuke-cad-trim', key: keyFor('trim') },
    { tool: 'extend', label: 'Extend', icon: 'codicon-nuke-cad-extend', key: keyFor('extend') },
    { tool: 'split', label: 'Split', icon: 'codicon-nuke-cad-split', key: keyFor('split') },
    { tool: 'sketchFillet', label: 'Sketch Fillet', icon: 'codicon-nuke-cad-sketch-fillet', key: keyFor('sketchFillet') },
    { tool: 'sketchChamfer', label: 'Sketch Chamfer', icon: 'codicon-nuke-cad-sketch-chamfer', key: keyFor('sketchChamfer') },
    { tool: 'polyline', label: 'Polyline', icon: 'codicon-nuke-cad-polyline', key: keyFor('polyline') },
    { tool: 'polygon', label: 'Polygon', icon: 'codicon-nuke-cad-polygon', key: keyFor('polygon') },
    { tool: 'arcSlot', label: 'Arc Slot', icon: 'codicon-nuke-cad-arc-slot', key: keyFor('arcSlot') },
    { tool: 'ellipse', label: 'Ellipse', icon: 'codicon-nuke-cad-ellipse', key: keyFor('ellipse') },
    { tool: 'bspline', label: 'B-Spline', icon: 'codicon-nuke-cad-bspline', key: keyFor('bspline') },
    // Sketch transform gesture tools (session contract): they route through
    // controller.setTool like every other gesture tool. The ids and their
    // shortcuts are owned by the session module — keyFor reuses exactly what
    // SKETCH_TOOL_SHORTCUTS registers ('' until the session side lands them).
    { tool: 'move', label: 'Move', icon: 'codicon-nuke-cad-move', key: keyFor('move') },
    { tool: 'copy', label: 'Copy', icon: 'codicon-nuke-cad-copy', key: keyFor('copy') },
    { tool: 'rotate', label: 'Rotate', icon: 'codicon-nuke-cad-rotate', key: keyFor('rotate') },
    { tool: 'mirrorTool', label: 'Mirror', icon: 'codicon-nuke-cad-mirror', key: keyFor('mirrorTool') }
];

/** Gesture tools that operate on the current selection and require one. */
const TRANSFORM_GESTURE_TOOLS: ReadonlySet<SketchTool> = new Set(['move', 'copy', 'rotate', 'mirrorTool']);

/** Snap-radius presets in screen pixels; M matches the session default. */
const SNAP_RADIUS_PRESETS: ReadonlyArray<{ label: string; px: number }> = [
    { label: 'S', px: 6 },
    { label: 'M', px: 12 },
    { label: 'L', px: 24 }
];

const SOLID_PRODUCERS: FeatureType[] = [
    'pad',
    'pocket',
    'revolve',
    'groove',
    'sweep',
    'pipe',
    'loft',
    'helicalSweep',
    'coilSweep',
    'primitive',
    'import'
];

/** Primary constraint chips: the icon-row affordance the sketch toolbar exposes first. */
const PRIMARY_CONSTRAINT_CHIPS: ReadonlyArray<{ kind: ConstraintKind; label: string; glyph: string }> = [
    { kind: 'coincident', label: 'Coincident', glyph: '•' },
    { kind: 'horizontal', label: 'Horizontal', glyph: 'H' },
    { kind: 'vertical', label: 'Vertical', glyph: 'V' },
    { kind: 'parallel', label: 'Parallel', glyph: '∥' },
    { kind: 'perpendicular', label: 'Perpendicular', glyph: '⊥' },
    { kind: 'tangent', label: 'Tangent', glyph: '⌒' },
    { kind: 'equal', label: 'Equal', glyph: '=' },
    { kind: 'distance', label: 'Distance', glyph: '↔' },
    { kind: 'radius', label: 'Radius', glyph: 'R' },
    { kind: 'angle', label: 'Angle', glyph: '∠' }
];

/**
 * Tail constraints behind the compact More select; every kind stays reachable.
 * The ten-chip primary row stays at ten (the capped bar wraps); Distance X/Y
 * (signed horizontal/vertical distance) and Block (freeze in place) join the
 * tail here.
 */
const MORE_CONSTRAINT_OPTIONS: ReadonlyArray<{ kind: ConstraintToolKind; label: string }> = [
    { kind: 'fix', label: 'Fix' },
    { kind: 'concentric', label: 'Concentric' },
    { kind: 'symmetry', label: 'Symmetry' },
    { kind: 'pointOnObject', label: 'Point on Object' },
    { kind: 'distanceX', label: 'Distance X' },
    { kind: 'distanceY', label: 'Distance Y' },
    { kind: 'block', label: 'Block' }
];

const VALUE_CONSTRAINTS: ReadonlySet<ConstraintToolKind> = new Set(['distance', 'distanceX', 'distanceY', 'radius', 'angle']);

export function CadSketchOverlay(props: CadSketchOverlayProps): React.ReactElement {
    const {
        controller,
        documentStore,
        messageService,
        setupVisible,
        featureCreationType,
        featureCreationBodyId,
        editFeature,
        facePickMode,
        dressUpPickMode,
        holePickMode,
        shortcutBar,
        navigationStyle,
        repeatTarget,
        onClearCommandHistory,
        sketchAutoDimension,
        lengthDecimals,
        angleDecimals,
        ribbonLabels,
        ribbonPins,
        onToggleRibbonPin,
        getNukeAiActions,
        onExecuteContextAction,
        askAiActions,
        onExecuteAskAi,
        onEnterSketch,
        onEnterSketchDraft,
        onExitSketch,
        onStartFeatureCreation,
        onAddFeature,
        onEditFeature,
        onEditSketch,
        sketchEditing,
        onStartSketchSetup,
        onExportPython,
        onImportCad,
        onImportCadBody,
        onCreateW7xGenerator,
        onCreateW7xCoilStudy,
        onCreateW7xShapeStudy,
        onOpenFeatureTree,
        onOpenModelOutline,
        onNewDocument,
        onSaveDocument,
        onRebuildDocument,
        onCancelFeatureCreation,
        onStartFacePick,
        onStartExternalGeometryPick,
        onCancelFacePick,
        onStartDressUpPick,
        onDressUpPickCancel,
        onStartHolePick,
        onHolePickCancel,
        curvePickMode,
        onStartCurvePick,
        onCurvePickCancel,
        booleanToolPickMode,
        onStartBooleanToolPick,
        onBooleanToolPickCancel,
        onPreviewChange,
        measureActive,
        measureCount,
        measureListOpen,
        onToggleMeasure,
        onToggleMeasureList,
        onCloseShortcutBar
    } = props;
    const [, forceUpdate] = React.useReducer((n) => n + 1, 0);
    /** Read-only shortcut reference; one panel shared by document and sketch modes. */
    const [shortcutsPanelOpen, setShortcutsPanelOpen] = React.useState(false);

    // One transient panel at a time: opening the Q bar closes the help panel,
    // and the document toolbar blocks `/` search while help is open.
    React.useEffect(() => {
        if (shortcutBar !== undefined) {
            setShortcutsPanelOpen(false);
        }
    }, [shortcutBar]);

    const toggleShortcutsPanel = React.useCallback((): void => {
        setShortcutsPanelOpen((open) => {
            const next = !open;
            if (next) {
                onCloseShortcutBar();
            }
            return next;
        });
    }, [onCloseShortcutBar]);

    React.useEffect(() => {
        const a = controller.onChange(forceUpdate);
        const b = documentStore.onChange(forceUpdate);
        return () => {
            a();
            b();
        };
    }, [controller, documentStore, forceUpdate]);

    React.useEffect(() => {
        controller.setAutoDimensionEnabled(sketchAutoDimension);
    }, [controller, sketchAutoDimension]);

    React.useEffect(() => {
        controller.setPlacementDisplayDecimals(lengthDecimals ?? 2, angleDecimals ?? 1);
    }, [controller, lengthDecimals, angleDecimals]);

    // Document undo/redo shortcuts (Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y), scoped
    // exactly like the other viewport keys: window CAPTURE phase (Theia's
    // KeybindingRegistry matches from a document-capture listener and would
    // otherwise eat the event), a viewport focus guard (events originating
    // outside `.cad-viewport` propagate to Theia untouched), and the
    // pick-mode/dialog/measure/text-field guards. Claimed only when the action
    // is enabled — a disabled Undo/Redo still propagates to Theia. Skipped
    // while a sketch session is active: sessions edit in memory and commit
    // through the store on save, so a store undo under an open session would
    // desync it (the Document toolbar itself is hidden while sketching).
    React.useEffect(() => {
        const onUndoRedoKey = (e: KeyboardEvent): void => {
            if (!(e.ctrlKey || e.metaKey) || e.altKey) {
                return;
            }
            const key = e.key.toLowerCase();
            const isUndo = key === 'z' && !e.shiftKey;
            const isRedo = (key === 'z' && e.shiftKey) || key === 'y';
            if (!isUndo && !isRedo) {
                return;
            }
            const target = e.target;
            if (!(target instanceof Element) || target.closest('.cad-viewport') === null) {
                return;
            }
            if (target.closest('.cad-shortcut-reference-panel') !== null) {
                return;
            }
            if (
                target instanceof HTMLInputElement ||
                target instanceof HTMLTextAreaElement ||
                target instanceof HTMLSelectElement ||
                (target instanceof HTMLElement && target.isContentEditable)
            ) {
                return;
            }
            if (
                controller.isActive ||
                setupVisible ||
                featureCreationType !== undefined ||
                editFeature !== undefined ||
                facePickMode !== undefined ||
                dressUpPickMode !== undefined ||
                holePickMode === true ||
                curvePickMode === true ||
                measureActive === true
            ) {
                return;
            }
            if ((isUndo && !documentStore.canUndo) || (isRedo && !documentStore.canRedo)) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            if (isUndo) {
                documentStore.undo();
            } else {
                documentStore.redo();
            }
        };
        window.addEventListener('keydown', onUndoRedoKey, true);
        return () => window.removeEventListener('keydown', onUndoRedoKey, true);
    }, [
        controller,
        setupVisible,
        featureCreationType,
        editFeature,
        facePickMode,
        dressUpPickMode,
        holePickMode,
        curvePickMode,
        measureActive,
        documentStore
    ]);

    // Sketch-local undo/redo (Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl+Y). This is a
    // window CAPTURE listener for the same reason as the document one above:
    // Theia's keybinding registry matches from a document-capture listener.
    // Text fields keep native undo; pick modes and dialogs keep the keyboard.
    // Claim and swallow the chord even when the stack is empty so the document
    // undo cannot run underneath an open sketch session.
    React.useEffect(() => {
        const onSketchUndoRedoKey = (e: KeyboardEvent): void => {
            if (!controller.isActive || !(e.ctrlKey || e.metaKey) || e.altKey) {
                return;
            }
            const key = e.key.toLowerCase();
            const isUndo = key === 'z' && !e.shiftKey;
            const isRedo = (key === 'z' && e.shiftKey) || key === 'y';
            if (!isUndo && !isRedo) {
                return;
            }
            const target = e.target;
            if (!(target instanceof Element) || target.closest('.cad-viewport') === null) {
                return;
            }
            if (
                target instanceof HTMLInputElement ||
                target instanceof HTMLTextAreaElement ||
                target instanceof HTMLSelectElement ||
                (target instanceof HTMLElement && target.isContentEditable)
            ) {
                return;
            }
            if (
                setupVisible ||
                featureCreationType !== undefined ||
                editFeature !== undefined ||
                facePickMode !== undefined ||
                dressUpPickMode !== undefined ||
                holePickMode === true ||
                curvePickMode === true ||
                measureActive === true
            ) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            if (isUndo) {
                void controller.undo();
            } else {
                void controller.redo();
            }
        };
        window.addEventListener('keydown', onSketchUndoRedoKey, true);
        return () => window.removeEventListener('keydown', onSketchUndoRedoKey, true);
    }, [
        controller,
        setupVisible,
        featureCreationType,
        editFeature,
        facePickMode,
        dressUpPickMode,
        holePickMode,
        curvePickMode,
        measureActive
    ]);

    const active = controller.isActive;
    const repeatActivationPendingRef = React.useRef(false);
    const overlayCommandInputs: OverlayCommandInputs = {
        documentStore,
        sketchSetupActive: setupVisible,
        sketchEditing,
        onNewDocument,
        onSaveDocument,
        onRebuildDocument,
        onExportPython,
        onImportCad,
        onImportCadBody,
        onCreateW7xGenerator,
        onCreateW7xCoilStudy,
        onCreateW7xShapeStudy,
        onOpenFeatureTree,
        onOpenModelOutline,
        onStartSketchSetup,
        onEditSketch,
        onStartFeatureCreation,
        onToggleMeasure,
        onToggleMeasureList,
        onOpenKeyboardShortcuts: () => setShortcutsPanelOpen(true),
        measureActive,
        measureListOpen,
        measureCount
    };
    const overlayRepeatResolution = resolveOverlayRepeat(overlayCommandInputs, repeatTarget);
    const activateRepeatFromQBar = (): void => {
        if (repeatActivationPendingRef.current) {
            return;
        }
        repeatActivationPendingRef.current = true;
        try {
            activateOverlayRepeat(overlayCommandInputs, repeatTarget);
        } finally {
            window.setTimeout(() => {
                repeatActivationPendingRef.current = false;
            }, 0);
        }
    };
    const tool = controller.getTool();
    const construction = controller.getConstruction();
    const status = controller.getStatus();
    const selectionCount = controller.getSelection().size;
    const constraintInput = controller.getConstraintInput();
    const dimensions = active ? controller.getDimensions() : [];
    const dimensionLabels = active ? controller.getDimensionLabels() : [];
    const docUnits = documentStore.document?.units;
    const session = controller.getSession();
    const externalRefs = session?.getExternalRefs() ?? [];
    const sketchId = session?.getId();
    const consumingFeature = sketchId !== undefined ? findConsumingFeature(documentStore.document, sketchId) : undefined;
    const referenceResults = documentStore.getReferenceResults();
    const relevantRefs = consumingFeature !== undefined ? referenceResults.filter((r) => r.featureId === consumingFeature.id) : [];
    const externalGeometryTarget =
        documentStore.document !== undefined ? findExternalGeometryTargetFeature(documentStore.document) : undefined;

    const [value, setValue] = React.useState('');
    const [useDiameter, setUseDiameter] = React.useState(false);
    const [datumKind, setDatumKind] = React.useState<DatumKind>('XY');
    const [offset, setOffset] = React.useState('0');
    const [paramsOpen, setParamsOpen] = React.useState(false);
    const [diagnosticsOpen, setDiagnosticsOpen] = React.useState(false);
    const [editingDimension, setEditingDimension] = React.useState<SketchDimension | undefined>();
    const [editDimValue, setEditDimValue] = React.useState('');
    const [editDimDriving, setEditDimDriving] = React.useState(true);
    const [paramErrors, setParamErrors] = React.useState<Record<string, string>>({});

    // Popover placements are session state: dragged offsets survive closing and
    // reopening a panel, reset when the sketch session ends, never hit storage.
    const paramsDrag = useDraggablePanel({ canDrag: NUKE_PANEL_HEADER_TARGET, canResetFrom: NUKE_PANEL_HEADER_TARGET });
    const diagnosticsDrag = useDraggablePanel({ canDrag: NUKE_PANEL_HEADER_TARGET, canResetFrom: NUKE_PANEL_HEADER_TARGET });
    const externalRefsDrag = useDraggablePanel({ canDrag: NUKE_PANEL_HEADER_TARGET, canResetFrom: NUKE_PANEL_HEADER_TARGET });
    const { resetPosition: resetParamsPosition } = paramsDrag;
    const { resetPosition: resetDiagnosticsPosition } = diagnosticsDrag;
    const { resetPosition: resetExternalRefsPosition } = externalRefsDrag;

    React.useEffect(() => {
        if (!active) {
            resetParamsPosition();
            resetDiagnosticsPosition();
            setDiagnosticsOpen(false);
            resetExternalRefsPosition();
        }
    }, [active, resetParamsPosition, resetDiagnosticsPosition, resetExternalRefsPosition]);

    const needsValue =
        constraintInput !== undefined &&
        VALUE_CONSTRAINTS.has(constraintInput.kind) &&
        constraintInput.targetIds.length === arityFor(constraintInput.kind);

    React.useEffect(() => {
        setValue('');
        setUseDiameter(false);
    }, [constraintInput?.kind, constraintInput?.targetIds.length]);

    React.useEffect(() => {
        if (editingDimension !== undefined) {
            setEditDimValue(editingDimension.parameter ?? String(editingDimension.value));
            setEditDimDriving(editingDimension.driving);
        }
    }, [editingDimension?.id, editingDimension?.parameter, editingDimension?.value, editingDimension?.driving]);

    const applyValue = (): void => {
        if (constraintInput === undefined) {
            return;
        }
        const num = Number(value);
        if (value.trim() !== '' && !Number.isFinite(num)) {
            return;
        }
        const effectiveValue = Number.isFinite(num) ? num : value;
        const options = constraintInput.kind === 'radius' && useDiameter ? { diameter: true } : undefined;
        void controller.applyConstraintValue(constraintInput.kind, effectiveValue, options);
    };

    const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
        if (e.key === 'Enter') {
            applyValue();
        } else if (e.key === 'Escape') {
            controller.cancel();
        }
    };

    const openDimensionEdit = (dimension: SketchDimension): void => {
        setEditingDimension(dimension);
        controller.selectDimension(dimension.id);
    };

    const closeDimensionEdit = (): void => {
        setEditingDimension(undefined);
    };

    const applyDimensionEdit = async (): Promise<void> => {
        if (editingDimension === undefined || session === undefined) {
            return;
        }
        const num = Number(editDimValue);
        const isLiteral = editDimValue.trim() !== '' && Number.isFinite(num);
        controller.checkpoint();
        const result = await session.editDimension(editingDimension.id, {
            value: isLiteral ? num : undefined,
            parameter: isLiteral ? '' : editDimValue.trim(),
            driving: editDimDriving
        });
        if (result.success) {
            setEditingDimension(undefined);
        }
    };

    const deleteDimension = async (): Promise<void> => {
        await controller.deleteSelectedDimension();
        setEditingDimension(undefined);
    };

    const addParameter = async (name: string, value: number): Promise<void> => {
        if (session === undefined) {
            return;
        }
        controller.checkpoint();
        const result = await session.addParameter(name, value);
        setParamErrors((prev) => ({ ...prev, [name]: result.success ? '' : (result.error ?? 'Invalid parameter') }));
    };

    const removeParameter = (name: string): void => {
        if (session === undefined) {
            return;
        }
        controller.checkpoint();
        const result = session.removeParameter(name);
        setParamErrors((prev) => ({ ...prev, [name]: result.success ? '' : (result.error ?? 'Invalid parameter') }));
    };

    const setParameter = async (name: string, value: number): Promise<void> => {
        if (session === undefined) {
            return;
        }
        controller.checkpoint();
        const result = await session.setParameter(name, value);
        setParamErrors((prev) => ({ ...prev, [name]: result.success ? '' : (result.error ?? 'Invalid parameter') }));
    };

    const refCounts = countReferenceResults(relevantRefs);
    const snapSummary = controller.isSnapEnabled() ? `Snap ${controller.getSnapRadiusPx()}px` : 'Snap off';
    const gridEnabled = controller.isGridEnabled();
    const showGuide =
        active && session !== undefined && !constraintInput && !facePickMode && !measureActive && !controller.getAutoDimensionInput();
    const selection =
        showGuide && tool === 'select' && selectionCount > 0 && !editingDimension
            ? buildSketchConstraintSuggestions(controller.getSelectedPrimitives(), session.getConstraints())
            : undefined;
    const suggested = selection?.suggestions.length ? selection : undefined;
    const guide = showGuide ? (selection?.guidance ?? sketchToolHint(session, selectionCount)) : undefined;
    const toolLabel = guide && TOOLS.find((entry) => entry.tool === tool)?.label;
    const hintParts = buildHintParts(status, refCounts, guide);
    const hintText = hintTextOf(hintParts);
    const hintIsWarning = hintParts.transient !== undefined && status.hintKind === 'warning';
    const hasDiagnostics =
        status.conflicting.length > 0 || status.redundant.length > 0 || refCounts.ambiguous > 0 || refCounts.unmatched > 0;

    const hintsTooltip = useTooltip(hintText, 'top');
    const diagnosticsButton = React.useRef<HTMLButtonElement>(null);
    React.useEffect(() => {
        if (diagnosticsOpen) {
            const panel = diagnosticsButton.current?.closest('.cad-sketch-overlay')?.querySelector('.cad-sketch-diagnostics-popover');
            const target =
                panel?.querySelector<HTMLButtonElement>('.cad-sketch-diagnostic:enabled') ??
                panel?.querySelector<HTMLButtonElement>('.nuke-panel-close');
            target?.focus();
        }
    }, [diagnosticsOpen]);
    const closeDiagnostics = (): void => {
        controller.clearDiagnosticHighlight();
        setDiagnosticsOpen(false);
        diagnosticsButton.current?.focus();
    };
    const toggleDiagnostics = (): void => {
        if (diagnosticsOpen) {
            closeDiagnostics();
        } else if (hasDiagnostics) {
            setDiagnosticsOpen(true);
        }
    };

    const removeRedundantConstraints = async (): Promise<void> => {
        const liveSession = controller.getSession();
        if (liveSession === undefined) {
            return;
        }
        try {
            controller.checkpoint();
            const removed = await liveSession.removeRedundantConstraints();
            if (removed === 0) {
                messageService?.warn('No redundant constraints to remove.');
            }
        } catch (error) {
            messageService?.warn(`Failed to remove redundant constraints: ${error instanceof Error ? error.message : String(error)}`);
        }
    };

    const FeatureEditor = featureCreationType === 'pad' ? PadDialog : FeatureCreationDialog;
    const editorKey = featureCreationType !== undefined ? `${featureCreationType}:${editFeature?.id ?? 'new'}` : undefined;
    const editorSketchId = editFeature?.sketchId ?? documentStore.selection.selectedSketchId;
    const closeAfterLegacyResult = (accepted: boolean | void | Promise<boolean | void>): void => {
        if (accepted instanceof Promise) {
            void accepted.then((result) => {
                if (result !== false) {
                    onCancelFeatureCreation();
                }
            });
            return;
        }
        if (accepted !== false) {
            onCancelFeatureCreation();
        }
    };
    return (
        <div
            className="cad-sketch-overlay"
            onKeyDown={(event) => {
                if (
                    diagnosticsOpen &&
                    event.key === 'Escape' &&
                    (event.target as Element).closest('.cad-sketch-diagnostics-popover, .cad-sketch-review')
                ) {
                    event.preventDefault();
                    event.stopPropagation();
                    closeDiagnostics();
                }
            }}
        >
            {setupVisible && !active && (
                <DatumPicker
                    onStartGuide={props.onStartGuide}
                    datumKind={datumKind}
                    offset={offset}
                    facePickMode={facePickMode}
                    holePickMode={holePickMode}
                    sketchEditing={sketchEditing}
                    onDatumKindChange={setDatumKind}
                    onOffsetChange={setOffset}
                    onEnter={() => onEnterSketch(datumKind, Number(offset))}
                    onEnterExtendedKind={(draft) => onEnterSketchDraft(draft, Number(offset))}
                    onCancel={() => void onExitSketch()}
                    onStartFacePick={() => onStartFacePick(Number(offset))}
                    onCancelFacePick={onCancelFacePick}
                    onStartHolePick={onStartHolePick}
                    onHolePickCancel={onHolePickCancel}
                />
            )}

            {!active && documentStore.hasDocument && (
                <DocumentModeToolbar
                    documentStore={documentStore}
                    sketchSetupActive={setupVisible}
                    sketchEditing={sketchEditing}
                    ribbonLabels={ribbonLabels}
                    ribbonPins={ribbonPins}
                    onToggleRibbonPin={onToggleRibbonPin}
                    getNukeAiActions={getNukeAiActions}
                    onExecuteContextAction={onExecuteContextAction}
                    askAiActions={askAiActions}
                    onExecuteAskAi={onExecuteAskAi}
                    onOpenKeyboardShortcuts={() => {
                        onCloseShortcutBar();
                        setShortcutsPanelOpen(true);
                    }}
                    repeatTarget={repeatTarget}
                    onClearCommandHistory={onClearCommandHistory}
                    searchShortcutBlocked={
                        shortcutsPanelOpen ||
                        setupVisible ||
                        featureCreationType !== undefined ||
                        editFeature !== undefined ||
                        facePickMode !== undefined ||
                        dressUpPickMode !== undefined ||
                        holePickMode === true ||
                        curvePickMode === true ||
                        measureActive === true ||
                        props.importDialogOpen === true ||
                        props.w7xStudyDialogOpen === true ||
                        props.w7xShapeStudyDialogOpen === true ||
                        shortcutBar !== undefined
                    }
                    onStartSketchSetup={onStartSketchSetup}
                    onExitSketch={() => void onExitSketch()}
                    onEditSketch={onEditSketch}
                    onStartFeatureCreation={onStartFeatureCreation}
                    onExportPython={onExportPython}
                    onImportCad={onImportCad}
                    onImportCadBody={onImportCadBody}
                    onCreateW7xGenerator={onCreateW7xGenerator}
                    onCreateW7xCoilStudy={onCreateW7xCoilStudy}
                    onCreateW7xShapeStudy={onCreateW7xShapeStudy}
                    onOpenFeatureTree={onOpenFeatureTree}
                    onOpenModelOutline={onOpenModelOutline}
                    onNewDocument={onNewDocument}
                    onSaveDocument={onSaveDocument}
                    onRebuildDocument={onRebuildDocument}
                    measureActive={measureActive}
                    measureCount={measureCount}
                    measureListOpen={measureListOpen}
                    onToggleMeasure={onToggleMeasure}
                    onToggleMeasureList={onToggleMeasureList}
                />
            )}

            {featureCreationType !== undefined && !active && isMigratedFeatureEditorType(featureCreationType) ? (
                <FeatureEditorHost
                    key={editorKey}
                    type={featureCreationType}
                    editFeature={editFeature}
                    initialBodyId={featureCreationBodyId}
                    prefill={props.featureEditorPrefill}
                    sketchId={editorSketchId}
                    documentStore={documentStore}
                    dressUpPickMode={dressUpPickMode}
                    onCancel={onCancelFeatureCreation}
                    onConfirm={(type, params) => onAddFeature(type, params)}
                    onEditFeature={onEditFeature === undefined ? undefined : (id, params) => onEditFeature(id, params)}
                    onStartDressUpPick={onStartDressUpPick}
                    onDressUpPickCancel={onDressUpPickCancel}
                    onPreviewChange={onPreviewChange}
                    meshGeneration={props.meshGeneration}
                    tessData={props.tessData}
                    filletPreFeatureSource={props.filletPreFeatureSource}
                    transformedInstance={props.transformedInstance}
                    occurrenceId={props.occurrenceId}
                    dimensionHandleView={props.dimensionHandleView}
                    lengthDecimals={props.lengthDecimals}
                    onDimensionHandleChange={props.onDimensionHandleChange}
                    onDimensionHandleDraggingChange={props.onDimensionHandleDraggingChange}
                />
            ) : (
                featureCreationType !== undefined &&
                !active && (
                    <FeatureEditor
                        key={editorKey}
                        type={featureCreationType}
                        editFeature={editFeature}
                        initialBodyId={featureCreationBodyId}
                        // Editing a sketch-based feature carries its own sketch;
                        // the selection may hold bodies (viewport/outline edit),
                        // which would otherwise block Save with "No sketch is
                        // selected."
                        sketchId={editorSketchId}
                        documentStore={documentStore}
                        dressUpPickMode={dressUpPickMode}
                        holePickMode={holePickMode}
                        onCancel={onCancelFeatureCreation}
                        onConfirm={(type, params) => {
                            closeAfterLegacyResult(onAddFeature(type, params));
                        }}
                        onEditFeature={(id, params) => {
                            closeAfterLegacyResult(onEditFeature?.(id, params));
                        }}
                        onStartDressUpPick={onStartDressUpPick}
                        onDressUpPickCancel={onDressUpPickCancel}
                        onStartHolePick={onStartHolePick}
                        onHolePickCancel={onHolePickCancel}
                        curvePickMode={curvePickMode}
                        onStartCurvePick={onStartCurvePick}
                        onCurvePickCancel={onCurvePickCancel}
                        booleanToolPickMode={booleanToolPickMode}
                        onStartBooleanToolPick={onStartBooleanToolPick}
                        onBooleanToolPickCancel={onBooleanToolPickCancel}
                        onPreviewChange={onPreviewChange}
                        tessData={props.tessData}
                        meshGeneration={props.meshGeneration}
                        transformedInstance={props.transformedInstance}
                        dimensionHandleView={props.dimensionHandleView}
                        lengthDecimals={props.lengthDecimals}
                        onDimensionHandleChange={props.onDimensionHandleChange}
                        onDimensionHandleDraggingChange={props.onDimensionHandleDraggingChange}
                    />
                )
            )}

            {curvePickMode === true && (
                <div className="cad-sketch-face-pick-banner">
                    <span className="codicon codicon-target" />
                    <span>Click a curve in the viewport to use it as the sweep path.</span>
                    <button className="theia-button secondary" onClick={onCurvePickCancel}>
                        Cancel
                    </button>
                </div>
            )}

            {booleanToolPickMode === true && (
                <div className="cad-sketch-face-pick-banner">
                    <span className="codicon codicon-target" />
                    <span>Click tool bodies in the viewport to toggle them (click again to remove).</span>
                    <button className="theia-button secondary" onClick={onBooleanToolPickCancel}>
                        Done
                    </button>
                </div>
            )}

            {shortcutsPanelOpen && (
                <ShortcutReferencePanel
                    currentMode={active ? 'sketch' : 'document'}
                    navigationStyle={navigationStyle}
                    onClose={() => setShortcutsPanelOpen(false)}
                />
            )}

            {shortcutBar !== undefined && (
                <ContextShortcutBar
                    mode={shortcutBar.mode}
                    anchor={shortcutBar.anchor}
                    documentStore={documentStore}
                    controller={controller}
                    onNewDocument={onNewDocument}
                    onNewSketch={() => onEnterSketch('XY', 0)}
                    onStartFeatureCreation={onStartFeatureCreation}
                    repeatResolution={overlayRepeatResolution}
                    onActivateRepeat={activateRepeatFromQBar}
                    onClose={onCloseShortcutBar}
                />
            )}

            {active && (
                <>
                    {props.onDismissGuide && showGuide && !paramsOpen && !diagnosticsOpen && (
                        <FirstSolidDrawing controller={controller} session={session} onDismiss={props.onDismissGuide} />
                    )}
                    <div className="cad-sketch-finish-anchor">
                        {documentStore.dirty && (
                            <Tooltip content="Unsaved changes" position="top">
                                <span className="cad-sketch-finish-dirty" />
                            </Tooltip>
                        )}
                        <Tooltip content="Exit sketch mode and merge the sketch into the document" position="bottom">
                            <button className="theia-button cad-sketch-finish-button" onClick={() => void onExitSketch()}>
                                <span className="codicon codicon-check" />
                                Finish Sketch
                            </button>
                        </Tooltip>
                    </div>

                    <SketchToolbar
                        controller={controller}
                        tool={tool}
                        construction={construction}
                        paramsOpen={paramsOpen}
                        setParamsOpen={setParamsOpen}
                        shortcutsOpen={shortcutsPanelOpen}
                        onToggleShortcuts={toggleShortcutsPanel}
                        externalGeometryTarget={externalGeometryTarget}
                        facePickMode={facePickMode}
                        onStartExternalGeometryPick={onStartExternalGeometryPick}
                        onCancelFacePick={onCancelFacePick}
                        measureActive={measureActive}
                        measureCount={measureCount}
                        measureListOpen={measureListOpen}
                        onToggleMeasure={onToggleMeasure}
                        onToggleMeasureList={onToggleMeasureList}
                        documentStore={documentStore}
                        messageService={messageService}
                    />

                    <PlacementDimensionsOverlay controller={controller} documentUnits={docUnits} />

                    <div className="cad-sketch-constraint-bar">
                        {suggested ? (
                            <>
                                <span className="cad-sketch-selection-label">{suggested.selectionLabel}</span>
                                <div className="cad-sketch-suggestions" role="group" aria-label="Suggested constraints">
                                    {suggested.suggestions.map(({ kind, label, targetIds, disabledReason }) => (
                                        <Tooltip key={kind} content={disabledReason ?? `${label} for this selection`} position="bottom">
                                            <button
                                                type="button"
                                                className="theia-button secondary cad-sketch-suggestion"
                                                aria-disabled={!!disabledReason}
                                                aria-description={disabledReason}
                                                onClick={() => {
                                                    if (!disabledReason) {
                                                        void controller.applyConstraintToTargets(kind, targetIds).catch((error) => {
                                                            messageService?.warn(
                                                                `Could not apply ${label}: ${error instanceof Error ? error.message : String(error)}`
                                                            );
                                                        });
                                                    }
                                                }}
                                            >
                                                {disabledReason && <span aria-hidden="true" className="codicon codicon-check" />}
                                                {label}
                                            </button>
                                        </Tooltip>
                                    ))}
                                </div>
                            </>
                        ) : (
                            <>
                                <span className="cad-sketch-constraint-label">Constrain</span>
                                <div className="cad-sketch-constraint-chips" role="group" aria-label="Sketch constraints">
                                    {PRIMARY_CONSTRAINT_CHIPS.map(({ kind, label, glyph }) => {
                                        const chipActive = constraintInput?.kind === kind;
                                        return (
                                            <Tooltip key={kind} content={label} position="bottom">
                                                <button
                                                    type="button"
                                                    className={`theia-button secondary cad-sketch-constraint-chip ${chipActive ? 'active' : ''}`}
                                                    aria-label={label}
                                                    aria-pressed={chipActive}
                                                    onClick={() => {
                                                        if (chipActive) {
                                                            controller.cancel();
                                                        } else {
                                                            controller.startConstraint(kind);
                                                        }
                                                    }}
                                                >
                                                    <span className="cad-sketch-constraint-glyph" aria-hidden="true">
                                                        {glyph}
                                                    </span>
                                                </button>
                                            </Tooltip>
                                        );
                                    })}
                                </div>
                            </>
                        )}
                        <NukeSelect
                            className="cad-sketch-constraint-more"
                            ariaLabel={suggested ? 'All constraints' : 'More constraints'}
                            placeholder={suggested ? 'All…' : 'More'}
                            value={
                                constraintInput !== undefined &&
                                MORE_CONSTRAINT_OPTIONS.some((option) => option.kind === constraintInput.kind)
                                    ? constraintInput.kind
                                    : 'more'
                            }
                            options={[
                                { value: '', label: 'None' },
                                ...(suggested ? PRIMARY_CONSTRAINT_CHIPS.map(({ kind, label }) => ({ value: kind, label })) : []),
                                ...MORE_CONSTRAINT_OPTIONS.map((option) => ({ value: option.kind, label: option.label }))
                            ]}
                            onChange={(value) => {
                                if (value !== '') {
                                    controller.startConstraint(value as ConstraintToolKind);
                                } else {
                                    controller.cancel();
                                }
                            }}
                        />
                        {constraintInput !== undefined && (
                            <span className="cad-sketch-constraint-hint">
                                {constraintInput.targetIds.length} / {arityFor(constraintInput.kind)} selected
                            </span>
                        )}
                    </div>

                    {needsValue && constraintInput !== undefined && (
                        <div className="cad-sketch-value-input">
                            <label>
                                {labelForValue(constraintInput.kind)}
                                <input
                                    type="text"
                                    value={value}
                                    placeholder="value or param"
                                    onChange={(e) => setValue(e.target.value)}
                                    onKeyDown={onKeyDown}
                                    autoFocus
                                />
                            </label>
                            {constraintInput.kind === 'radius' && (
                                <label className="cad-sketch-diameter-toggle">
                                    <input type="checkbox" checked={useDiameter} onChange={(e) => setUseDiameter(e.target.checked)} />
                                    Diameter
                                </label>
                            )}
                            <button className="theia-button secondary" onClick={applyValue}>
                                <span className="codicon codicon-check" />
                            </button>
                            <button className="theia-button secondary" onClick={() => controller.cancel()}>
                                <span className="codicon codicon-close" />
                            </button>
                        </div>
                    )}

                    {facePickMode === 'externalGeometry' && (
                        <div className="cad-sketch-face-pick-banner">
                            <span className="codicon codicon-target" />
                            <span>Click a face or edge in the viewport to add external geometry.</span>
                            <button className="theia-button secondary" onClick={onCancelFacePick}>
                                Cancel
                            </button>
                        </div>
                    )}

                    {dressUpPickMode !== undefined && (
                        <div className="cad-sketch-face-pick-banner">
                            <span className="codicon codicon-target" />
                            <span>
                                Click a{dressUpPickMode.selecting === 'edge' ? 'n edge' : ' face'} in the viewport for{' '}
                                {capitalize(dressUpPickMode.type)}.
                            </span>
                            <button className="theia-button secondary" onClick={onDressUpPickCancel}>
                                Cancel
                            </button>
                        </div>
                    )}

                    {holePickMode && (
                        <div className="cad-sketch-face-pick-banner">
                            <span className="codicon codicon-target" />
                            <span>Click a planar face in the viewport to place the hole center.</span>
                            <button className="theia-button secondary" onClick={onHolePickCancel}>
                                Cancel
                            </button>
                        </div>
                    )}

                    {externalRefs.length > 0 && (
                        <ExternalRefsPanel
                            drag={externalRefsDrag}
                            refs={externalRefs}
                            onRemove={(index) => {
                                if (sketchId === undefined) {
                                    return;
                                }
                                controller.checkpoint();
                                const result = documentStore.removeExternalRef(sketchId, index);
                                if (!result.success) {
                                    // eslint-disable-next-line no-console
                                    console.error('[CadSketchOverlay] Failed to remove external ref:', result.error);
                                    return;
                                }
                                session?.removeExternalRef(index);
                                controller.notifyExternalRefsChanged();
                            }}
                        />
                    )}

                    {constraintInput?.error !== undefined && (
                        <div className="cad-sketch-status cad-sketch-status-error">{constraintInput.error}</div>
                    )}

                    <AutoDimensionInput controller={controller} />

                    {dimensionLabels.map((label) => (
                        <div
                            key={label.id}
                            className={`cad-sketch-dimension-label ${label.selected ? 'selected' : ''} ${label.pinned ? 'pinned' : ''} ${label.highlighted ? 'highlighted' : ''}`}
                            style={{ left: label.x, top: label.y }}
                            onClick={(e) => {
                                e.stopPropagation();
                                const dimension = dimensions.find((d) => d.id === label.id);
                                if (dimension !== undefined) {
                                    openDimensionEdit(dimension);
                                }
                            }}
                        >
                            {formatDimensionWithUnits(label.text, docUnits)}
                        </div>
                    ))}

                    {editingDimension !== undefined && (
                        <DimensionEditPopover
                            dimension={editingDimension}
                            units={docUnits}
                            value={editDimValue}
                            driving={editDimDriving}
                            onValueChange={setEditDimValue}
                            onDrivingChange={setEditDimDriving}
                            onApply={applyDimensionEdit}
                            onDelete={deleteDimension}
                            onClose={closeDimensionEdit}
                        />
                    )}

                    {paramsOpen && session !== undefined && (
                        <ParametersPanel
                            drag={paramsDrag}
                            parameters={session.getParameters()}
                            dimensions={dimensions}
                            errors={paramErrors}
                            onAdd={addParameter}
                            onRename={() => {
                                // Rename is intentionally not supported yet.
                            }}
                            onSet={setParameter}
                            onRemove={removeParameter}
                            onClose={() => setParamsOpen(false)}
                        />
                    )}

                    {diagnosticsOpen && session && (
                        <DiagnosticsPopover
                            drag={diagnosticsDrag}
                            status={status}
                            session={session}
                            controller={controller}
                            referenceResults={relevantRefs}
                            onRemoveRedundant={() => void removeRedundantConstraints()}
                            onClose={closeDiagnostics}
                        />
                    )}
                </>
            )}

            {active && (
                <div className={`cad-sketch-status-line ${hasDiagnostics ? 'has-diagnostics' : ''}`} onClick={toggleDiagnostics}>
                    <span
                        className="cad-sketch-status-hints"
                        role="status"
                        onMouseEnter={hintsTooltip.onMouseEnter}
                        onMouseLeave={hintsTooltip.onMouseLeave}
                    >
                        {toolLabel && <strong className="cad-sketch-guide-tool">{toolLabel}</strong>}
                        {hintParts.context.length > 0 && hintParts.context.join(' · ')}
                        {hintParts.context.length > 0 && hintParts.transient !== undefined ? ' · ' : ''}
                        {hintParts.transient !== undefined && (
                            <span className={hintIsWarning ? 'cad-sketch-status-hint-warning' : undefined}>{hintParts.transient}</span>
                        )}
                    </span>
                    <span className="cad-sketch-status-badges">
                        {(hasDiagnostics || diagnosticsOpen) && (
                            <button
                                type="button"
                                ref={diagnosticsButton}
                                className="theia-button secondary cad-sketch-review"
                                aria-expanded={diagnosticsOpen}
                                aria-label="Solver diagnostics"
                                onClick={(event) => {
                                    event.stopPropagation();
                                    toggleDiagnostics();
                                }}
                            >
                                Diagnostics
                            </button>
                        )}
                        {status.conflicting.length > 0 && (
                            <Tooltip
                                content={`${status.conflicting.length} conflicting constraint${status.conflicting.length === 1 ? '' : 's'}`}
                                position="top"
                            >
                                <span className="cad-sketch-status-badge cad-sketch-status-badge-error">
                                    {status.conflicting.length} conflicting
                                </span>
                            </Tooltip>
                        )}
                        {status.redundant.length > 0 && (
                            <Tooltip
                                content={`${status.redundant.length} redundant constraint${status.redundant.length === 1 ? '' : 's'}`}
                                position="top"
                            >
                                <span className="cad-sketch-status-badge cad-sketch-status-badge-warning">
                                    {status.redundant.length} redundant
                                </span>
                            </Tooltip>
                        )}
                        {selectionCount > 0 && (
                            <Tooltip
                                content={`${selectionCount} selected sketch ${selectionCount === 1 ? 'entity' : 'entities'}`}
                                position="top"
                            >
                                <span className="cad-sketch-status-badge cad-sketch-status-badge-muted">{selectionCount} selected</span>
                            </Tooltip>
                        )}
                        {construction && (
                            <Tooltip content="New geometry is construction geometry" position="top">
                                <span className="cad-sketch-status-badge cad-sketch-status-badge-muted">Construction</span>
                            </Tooltip>
                        )}
                        <Tooltip
                            content={
                                status.fullyConstrained
                                    ? 'All degrees of freedom are constrained'
                                    : `${status.dof} unconstrained degree${status.dof === 1 ? '' : 's'} of freedom`
                            }
                            position="top"
                        >
                            <span
                                className={`cad-sketch-status-badge cad-sketch-status-dof ${
                                    status.fullyConstrained ? 'cad-sketch-status-badge-success' : 'cad-sketch-status-badge-warning'
                                }`}
                            >
                                {status.fullyConstrained ? 'Fully constrained' : `${status.dof} DOF`}
                            </span>
                        </Tooltip>
                        <Tooltip content="Snap state" position="top">
                            <span className="cad-sketch-status-badge cad-sketch-status-badge-muted">{snapSummary}</span>
                        </Tooltip>
                        <Tooltip content="Sketch grid state" position="top">
                            <span className="cad-sketch-status-badge cad-sketch-status-badge-muted">
                                {gridEnabled ? 'Grid' : 'Grid off'}
                            </span>
                        </Tooltip>
                    </span>
                    {hintsTooltip.tooltipElement}
                </div>
            )}
        </div>
    );
}

/** Datum kinds the datum-lite forms can author. */
export type DatumFormKind = DatumKind | 'threePoint' | 'midplane' | 'line2Point';

/** Validated three-point datum draft: a plane through three non-collinear points. */
export interface ThreePointDatumDraft {
    readonly kind: 'threePoint';
    readonly points: readonly [CurvePoint, CurvePoint, CurvePoint];
}

/** Validated midplane datum draft: the plane midway between two planar faces. */
export interface MidplaneDatumDraft {
    readonly kind: 'midplane';
    readonly faces: readonly [TopologyRef, TopologyRef];
}

/** Validated two-point line datum draft: an axis through two distinct points. */
export interface Line2PointDatumDraft {
    readonly kind: 'line2Point';
    readonly points: readonly [CurvePoint, CurvePoint];
}

/** Validated new-kind datum draft handed to the sketch-entry seam. */
export type DatumDraft = ThreePointDatumDraft | MidplaneDatumDraft | Line2PointDatumDraft;

/** Absolute floor for two datum points to count as distinct (model units). */
const MIN_DATUM_POINT_SEPARATION = 1e-9;

/** Absolute floor for three datum points to count as non-collinear (area in model units^2). */
const MIN_DATUM_TRIANGLE_AREA = 1e-9;

function parseDatumPoint(values: readonly [string, string, string]): CurvePoint | undefined {
    const nums = values.map((v) => Number(v));
    if (!nums.every((n) => Number.isFinite(n))) {
        return undefined;
    }
    return [nums[0], nums[1], nums[2]];
}

function datumTriangleArea(a: CurvePoint, b: CurvePoint, c: CurvePoint): number {
    const ab: CurvePoint = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const ac: CurvePoint = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const cross = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
    return 0.5 * Math.sqrt(cross[0] * cross[0] + cross[1] * cross[1] + cross[2] * cross[2]);
}

function datumPointDistance(a: CurvePoint, b: CurvePoint): number {
    return Math.sqrt((b[0] - a[0]) * (b[0] - a[0]) + (b[1] - a[1]) * (b[1] - a[1]) + (b[2] - a[2]) * (b[2] - a[2]));
}

interface DatumPickerProps {
    onStartGuide?: () => void;
    datumKind: DatumKind;
    offset: string;
    facePickMode?: 'sketchDatum' | 'externalGeometry';
    holePickMode?: boolean;
    sketchEditing: boolean;
    onDatumKindChange: (kind: DatumKind) => void;
    onOffsetChange: (value: string) => void;
    onEnter: () => void;
    /** Receives the validated new-kind draft; the overlay adapts it to the sketch-entry seam. */
    onEnterExtendedKind: (draft: DatumDraft) => void;
    onCancel: () => void;
    onStartFacePick: () => void;
    onCancelFacePick: () => void;
    onStartHolePick: (callback: (ref: TopologyRef, uv: [number, number]) => void) => void;
    onHolePickCancel: () => void;
}

function DatumPicker(props: DatumPickerProps): React.ReactElement {
    const [guided, setGuided] = React.useState(false);
    const startSketch = (): void => {
        if (guided) {
            props.onStartGuide?.();
        }
        props.onEnter();
    };
    const picking = props.facePickMode === 'sketchDatum';
    const title = props.sketchEditing ? 'Edit Sketch' : 'Create Sketch';
    const [formKind, setFormKind] = React.useState<DatumFormKind>(props.datumKind);
    const [pointInputs, setPointInputs] = React.useState<string[]>(['0', '0', '0', '0', '0', '0', '1', '0', '0']);
    const [midplaneFaces, setMidplaneFaces] = React.useState<TopologyRef[]>([]);
    const [midplaneSlot, setMidplaneSlot] = React.useState<0 | 1 | undefined>(undefined);
    const [datumError, setDatumError] = React.useState<string | undefined>();
    const midplanePicking = props.holePickMode === true && midplaneSlot !== undefined;

    // The hole channel is shared with the hole dialog; a pick that ends
    // anywhere (viewport pick or Escape-cancel) releases our slot.
    React.useEffect(() => {
        if (props.holePickMode !== true) {
            setMidplaneSlot(undefined);
        }
    }, [props.holePickMode]);

    const pickClassic = (kind: DatumKind): void => {
        setFormKind(kind);
        setDatumError(undefined);
        props.onDatumKindChange(kind);
    };

    const pickExtended = (kind: 'threePoint' | 'midplane' | 'line2Point'): void => {
        setFormKind(kind);
        setDatumError(undefined);
    };

    const setPointInput = (index: number, value: string): void => {
        setPointInputs((prev) => {
            const next = [...prev];
            next[index] = value;
            return next;
        });
    };

    const startMidplanePick = (slot: 0 | 1): void => {
        if (midplanePicking && midplaneSlot === slot) {
            setMidplaneSlot(undefined);
            props.onHolePickCancel();
            return;
        }
        setMidplaneSlot(slot);
        props.onStartHolePick((ref) => {
            // Hole-style face pick: keep the face ref, ignore the placement uv.
            setMidplaneFaces((prev) => {
                const next = [...prev];
                next[slot] = ref;
                return next;
            });
        });
    };

    const startExtended = (): void => {
        if (formKind === 'threePoint') {
            const parsed = [
                parseDatumPoint([pointInputs[0], pointInputs[1], pointInputs[2]]),
                parseDatumPoint([pointInputs[3], pointInputs[4], pointInputs[5]]),
                parseDatumPoint([pointInputs[6], pointInputs[7], pointInputs[8]])
            ];
            if (parsed.some((p) => p === undefined)) {
                setDatumError('Each point needs three finite numbers.');
                return;
            }
            const [a, b, c] = parsed as [CurvePoint, CurvePoint, CurvePoint];
            if (datumTriangleArea(a, b, c) < MIN_DATUM_TRIANGLE_AREA) {
                setDatumError('The three points must not be collinear.');
                return;
            }
            setDatumError(undefined);
            props.onEnterExtendedKind({ kind: 'threePoint', points: [a, b, c] });
            return;
        }
        if (formKind === 'line2Point') {
            const parsed = [
                parseDatumPoint([pointInputs[0], pointInputs[1], pointInputs[2]]),
                parseDatumPoint([pointInputs[3], pointInputs[4], pointInputs[5]])
            ];
            if (parsed.some((p) => p === undefined)) {
                setDatumError('Each point needs three finite numbers.');
                return;
            }
            const [a, b] = parsed as [CurvePoint, CurvePoint];
            if (datumPointDistance(a, b) < MIN_DATUM_POINT_SEPARATION) {
                setDatumError('The two points must be distinct.');
                return;
            }
            setDatumError(undefined);
            props.onEnterExtendedKind({ kind: 'line2Point', points: [a, b] });
            return;
        }
        if (midplaneFaces.length < 2 || midplaneFaces[0] === undefined || midplaneFaces[1] === undefined) {
            setDatumError('Pick two planar faces in the viewport for the midplane.');
            return;
        }
        setDatumError(undefined);
        props.onEnterExtendedKind({ kind: 'midplane', faces: [midplaneFaces[0], midplaneFaces[1]] });
    };

    const isExtended = formKind === 'threePoint' || formKind === 'midplane' || formKind === 'line2Point';
    const pointRowCount = formKind === 'line2Point' ? 2 : 3;
    return (
        <div className={`cad-sketch-datum-picker${picking ? ' picking' : ''}`} role="dialog" aria-label={title}>
            <div className="cad-sketch-datum-header">
                <span className="codicon codicon-nuke-cad-sketch cad-sketch-datum-icon" />
                <span className="cad-sketch-datum-title">{title}</span>
                <button className="theia-button secondary cad-sketch-datum-close" aria-label="Cancel sketch setup" onClick={props.onCancel}>
                    <span className="codicon codicon-close" />
                </button>
            </div>
            <div className="cad-sketch-datum-instruction">Pick a plane or planar face for the sketch.</div>
            {picking ? (
                <div className="cad-sketch-face-pick-banner">
                    <span className="codicon codicon-target" />
                    <span>Click a face in the viewport to place the sketch datum.</span>
                    <button className="theia-button secondary" onClick={props.onCancelFacePick}>
                        Cancel
                    </button>
                </div>
            ) : (
                <>
                    <div className="cad-sketch-datum-buttons">
                        {(['XY', 'YZ', 'XZ'] as DatumKind[]).map((kind) => (
                            <button
                                key={kind}
                                className={`theia-button secondary ${formKind === kind ? 'active' : ''}`}
                                onClick={() => pickClassic(kind)}
                            >
                                {kind}
                            </button>
                        ))}
                        <Tooltip content="Sketch on a selected face" position="bottom">
                            <button className="theia-button secondary" onClick={props.onStartFacePick}>
                                On Face…
                            </button>
                        </Tooltip>
                    </div>
                    <div className="cad-sketch-datum-buttons">
                        {(
                            [
                                { kind: 'threePoint', label: '3-Point' },
                                { kind: 'midplane', label: 'Midplane' },
                                { kind: 'line2Point', label: 'Line 2-Pt' }
                            ] as const
                        ).map(({ kind, label }) => (
                            <button
                                key={kind}
                                className={`theia-button secondary ${formKind === kind ? 'active' : ''}`}
                                onClick={() => pickExtended(kind)}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                    {formKind === 'midplane' ? (
                        <>
                            {[0, 1].map((slot) => (
                                <div key={slot} className="cad-sketch-datum-actions">
                                    <span className="cad-feature-dialog-label">
                                        Face {slot + 1}{' '}
                                        {midplaneFaces[slot] !== undefined ? `(${midplaneFaces[slot].featureId})` : '(none)'}
                                    </span>
                                    <button
                                        className={`theia-button secondary ${midplanePicking && midplaneSlot === slot ? 'active' : ''}`}
                                        onClick={() => startMidplanePick(slot as 0 | 1)}
                                    >
                                        <span className="codicon codicon-target" />{' '}
                                        {midplanePicking && midplaneSlot === slot ? 'Cancel pick' : 'Pick face'}
                                    </button>
                                    {midplaneFaces[slot] !== undefined && (
                                        <button
                                            className="theia-button secondary"
                                            onClick={() => setMidplaneFaces((prev) => prev.filter((_, i) => i !== slot))}
                                        >
                                            <span className="codicon codicon-close" />
                                        </button>
                                    )}
                                </div>
                            ))}
                        </>
                    ) : (
                        isExtended && (
                            <>
                                {Array.from({ length: pointRowCount }, (_, row) => (
                                    <label key={row} className="cad-sketch-datum-offset">
                                        P{row + 1}
                                        {(['x', 'y', 'z'] as const).map((axis, col) => (
                                            <input
                                                key={axis}
                                                type="number"
                                                placeholder={axis}
                                                value={pointInputs[row * 3 + col]}
                                                onChange={(e) => setPointInput(row * 3 + col, e.target.value)}
                                            />
                                        ))}
                                    </label>
                                ))}
                            </>
                        )
                    )}
                    {midplanePicking && (
                        <div className="cad-sketch-face-pick-banner">
                            <span className="codicon codicon-target" />
                            <span>Click a planar face in the viewport for midplane face {(midplaneSlot ?? 0) + 1} of 2.</span>
                            <button className="theia-button secondary" onClick={props.onHolePickCancel}>
                                Cancel
                            </button>
                        </div>
                    )}
                    <label className="cad-sketch-datum-offset">
                        Offset
                        <input
                            type="number"
                            value={props.offset}
                            onChange={(e) => props.onOffsetChange(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                    if (isExtended) {
                                        startExtended();
                                    } else {
                                        startSketch();
                                    }
                                } else if (e.key === 'Escape') {
                                    props.onCancel();
                                }
                            }}
                        />
                    </label>
                    {datumError !== undefined && <div className="cad-feature-dialog-error">{datumError}</div>}
                    {props.onStartGuide && !isExtended && (
                        <div className="cad-first-solid-option">
                            <NukeCheckbox checked={guided} onChange={setGuided}>
                                Guide me through my first solid
                            </NukeCheckbox>
                            {guided && (
                                <div role="status">
                                    1 of 4 · Choose a plane and click Start Sketch. You’ll draw a rectangle and turn it into a box.
                                </div>
                            )}
                        </div>
                    )}
                    <div className="cad-sketch-datum-actions">
                        <button className="theia-button secondary" onClick={props.onCancel}>
                            Cancel
                        </button>
                        <button
                            className="theia-button"
                            onClick={() => {
                                if (isExtended) {
                                    startExtended();
                                } else {
                                    startSketch();
                                }
                            }}
                        >
                            Start Sketch
                        </button>
                    </div>
                </>
            )}
        </div>
    );
}

interface DocumentModeToolbarProps {
    readonly documentStore: CadDocumentStore;
    readonly sketchSetupActive: boolean;
    readonly sketchEditing: boolean;
    /** Show text under ribbon action icons; false forces compact icon buttons. */
    readonly ribbonLabels: boolean;
    /** Command ids pinned inline in their ribbon section. */
    readonly ribbonPins: readonly string[];
    /** Toggle a command's inline pin state. */
    readonly onToggleRibbonPin: (commandId: string) => void;
    /** Command-backed context actions for the menu beside Search. */
    readonly getNukeAiActions: () => readonly NukeContextAction[];
    /** Route a selected context action to the Theia command registry. */
    readonly onExecuteContextAction: (commandId: string) => void;
    /** Neutral CAD prompt actions resolved for the menu beside Search. */
    readonly askAiActions: readonly NukeAskAiActionLike[];
    /** Open one prompt action through the neutral NukeAI command. */
    readonly onExecuteAskAi: (action: NukeAskAiActionLike) => void;
    /**
     * True while a task panel/dialog/pick/measure session owns the keyboard:
     * the `/` search shortcut stays inert then. The `/` handler itself only
     * mounts with this toolbar (document mode), so sketch sessions are already
     * excluded.
     */
    readonly searchShortcutBlocked: boolean;
    readonly onStartSketchSetup: () => void;
    readonly onExitSketch: () => void;
    readonly onEditSketch: (sketchId: string) => void;
    readonly onStartFeatureCreation: (type: FeatureType) => void;
    readonly onExportPython?: () => void;
    readonly onImportCad?: () => void;
    readonly onImportCadBody?: () => void;
    readonly onCreateW7xGenerator?: () => void;
    readonly onCreateW7xCoilStudy?: () => void;
    readonly onCreateW7xShapeStudy?: () => void;
    readonly onOpenFeatureTree?: () => void;
    readonly onOpenModelOutline?: () => void;
    readonly onNewDocument?: () => void;
    readonly onSaveDocument?: () => void;
    readonly onRebuildDocument?: () => void;
    readonly measureActive?: boolean;
    readonly measureCount?: number;
    readonly measureListOpen?: boolean;
    readonly onToggleMeasure?: () => void;
    readonly onToggleMeasureList?: () => void;
    /** Open the read-only keyboard shortcut reference (Inspect menu + search). */
    readonly onOpenKeyboardShortcuts?: () => void;
    /** Window-local last successful creation target for Repeat. */
    readonly repeatTarget?: RepeatTarget;
    /** Explicit command-history clear discards the repeat target. */
    readonly onClearCommandHistory?: () => void;
}

interface DraggableNukePanelProps {
    readonly drag: DraggablePanelApi;
    readonly className?: string;
    readonly title: React.ReactNode;
    readonly onClose?: () => void;
    /** Stop pointerdown propagation (outside-click closers) after the drag handler ran. */
    readonly haltPointerPropagation?: boolean;
    readonly children: React.ReactNode;
}

/** NukePanel wrapped in the shared draggable shell: the wrapper owns placement, the header drags. */
function DraggableNukePanel(props: DraggableNukePanelProps): React.ReactElement {
    const { drag } = props;
    return (
        <div
            ref={drag.panelRef}
            {...drag.handleProps}
            onPointerDown={
                props.haltPointerPropagation === true
                    ? (event) => {
                          drag.handleProps.onPointerDown(event);
                          event.stopPropagation();
                      }
                    : drag.handleProps.onPointerDown
            }
            className={props.className !== undefined ? `cad-sketch-draggable ${props.className}` : 'cad-sketch-draggable'}
            style={drag.style}
        >
            <NukePanel title={props.title} onClose={props.onClose}>
                {props.children}
            </NukePanel>
        </div>
    );
}

interface ExternalRefsPanelProps {
    readonly refs: readonly import('../../../common/topology-refs').TopologyRef[];
    readonly onRemove: (index: number) => void;
    readonly drag: DraggablePanelApi;
}

function ExternalRefsPanel(props: ExternalRefsPanelProps): React.ReactElement {
    return (
        <DraggableNukePanel drag={props.drag} className="cad-sketch-external-refs" title="External Geometry">
            {props.refs.map((ref, index) => (
                <div key={`${ref.featureId}-${index}`} className="cad-sketch-external-ref-row">
                    <span className="cad-sketch-external-ref-kind">{ref.kind}</span>
                    <span className="cad-sketch-external-ref-feature">{ref.featureId}</span>
                    <Tooltip content="Remove" position="left">
                        <button className="theia-button secondary" onClick={() => props.onRemove(index)}>
                            <span className="codicon codicon-close" />
                        </button>
                    </Tooltip>
                </div>
            ))}
        </DraggableNukePanel>
    );
}

/** Tooltip for the document-units dropdown (tags future inputs, never rescales). */
const SET_UNITS_TOOLTIP =
    'Document units for future numeric inputs. Changing units on a unitless document only tags future inputs and never rescales existing numbers.';

/** Inputs shared by the document toolbar and the Q bar command resolution. */
interface OverlayCommandInputs {
    readonly documentStore: CadDocumentStore;
    readonly sketchSetupActive: boolean;
    readonly sketchEditing: boolean;
    readonly onNewDocument?: () => void;
    readonly onSaveDocument?: () => void;
    readonly onRebuildDocument?: () => void;
    readonly onExportPython?: () => void;
    readonly onImportCad?: () => void;
    readonly onImportCadBody?: () => void;
    readonly onCreateW7xGenerator?: () => void;
    readonly onCreateW7xCoilStudy?: () => void;
    readonly onCreateW7xShapeStudy?: () => void;
    readonly onOpenFeatureTree?: () => void;
    readonly onOpenModelOutline?: () => void;
    readonly onStartSketchSetup: () => void;
    readonly onEditSketch: (sketchId: string) => void;
    readonly onStartFeatureCreation: (type: FeatureType) => void;
    readonly onToggleMeasure?: () => void;
    readonly onToggleMeasureList?: () => void;
    readonly onOpenKeyboardShortcuts?: () => void;
    readonly measureActive?: boolean;
    readonly measureListOpen?: boolean;
    readonly measureCount?: number;
}

/** Build the live command context, handlers, and raw specs for the document overlay. */
function buildOverlayCommandState(inputs: OverlayCommandInputs): {
    readonly commandContext: CadCommandContext;
    readonly commands: readonly CadCommandSpec[];
} {
    const doc = inputs.documentStore.document;
    const selectedSketchId = inputs.documentStore.selection.selectedSketchId;
    const hasBodies = doc !== undefined && doc.bodies.length > 0;
    const hasCurves = doc !== undefined && doc.curves.length > 0;
    const hasSolidProducers = doc !== undefined && doc.features.some((f) => SOLID_PRODUCERS.includes(f.type) && !f.suppressed);
    const hasMultiTransformSources = ((): boolean => {
        if (doc === undefined) {
            return false;
        }
        const perBody = new Map<string, number>();
        for (const feature of doc.features) {
            if (
                !feature.suppressed &&
                (feature.type === 'linearPattern' || feature.type === 'circularPattern' || feature.type === 'mirror')
            ) {
                perBody.set(feature.body, (perBody.get(feature.body) ?? 0) + 1);
            }
        }
        return [...perBody.values()].some((count) => count >= 2);
    })();
    const commandContext: CadCommandContext = {
        hasDocument: inputs.documentStore.hasDocument,
        selectedSketchId,
        hasBodies,
        hasCurves,
        hasSolidProducers,
        hasMultiTransformSources,
        sketchCount: doc?.sketches.length ?? 0,
        canUndo: inputs.documentStore.canUndo,
        canRedo: inputs.documentStore.canRedo,
        nextUndoDescription: inputs.documentStore.nextUndoDescription,
        nextRedoDescription: inputs.documentStore.nextRedoDescription,
        dirty: inputs.documentStore.dirty,
        measureActive: inputs.measureActive === true,
        measureListOpen: inputs.measureListOpen === true,
        measureCount: inputs.measureCount ?? 0
    };
    const commandHandlers: CadCommandHandlers = {
        onNewDocument: inputs.onNewDocument,
        onSaveDocument: inputs.onSaveDocument,
        onRebuildDocument: inputs.onRebuildDocument,
        onExportPython: inputs.onExportPython,
        onImportCad: inputs.onImportCad,
        onImportCadBody: inputs.onImportCadBody,
        onCreateW7xGenerator: inputs.onCreateW7xGenerator,
        onCreateW7xCoilStudy: inputs.onCreateW7xCoilStudy,
        onCreateW7xShapeStudy: inputs.onCreateW7xShapeStudy,
        onOpenFeatureTree: inputs.onOpenFeatureTree,
        onOpenModelOutline: inputs.onOpenModelOutline,
        onStartSketchSetup: inputs.onStartSketchSetup,
        onEditSketch: inputs.onEditSketch,
        onStartFeatureCreation: inputs.onStartFeatureCreation,
        onUndo: () => inputs.documentStore.undo(),
        onRedo: () => inputs.documentStore.redo(),
        onToggleMeasure: inputs.onToggleMeasure,
        onToggleMeasureList: inputs.onToggleMeasureList,
        onOpenKeyboardShortcuts: inputs.onOpenKeyboardShortcuts
    };
    return { commandContext, commands: buildCadCommands(commandContext, commandHandlers) };
}

/** Resolve Repeat against the live command table and current context. */
function resolveOverlayRepeat(inputs: OverlayCommandInputs, repeatTarget: RepeatTarget | undefined): RepeatTargetResolution {
    const state = buildOverlayCommandState(inputs);
    return resolveRepeatTarget(repeatTarget, inputs.documentStore.documentEpoch, state.commands, state.commandContext);
}

/** Run a repeat activation once against a freshly resolved command table. */
function activateOverlayRepeat(inputs: OverlayCommandInputs, repeatTarget: RepeatTarget | undefined): boolean {
    const state = buildOverlayCommandState(inputs);
    const resolution = resolveRepeatTarget(repeatTarget, inputs.documentStore.documentEpoch, state.commands, state.commandContext);
    return dispatchRepeatTarget(resolution);
}

function DocumentModeToolbar(props: DocumentModeToolbarProps): React.ReactElement {
    const doc = props.documentStore.document;
    const commandInputs: OverlayCommandInputs = {
        documentStore: props.documentStore,
        sketchSetupActive: props.sketchSetupActive,
        sketchEditing: props.sketchEditing,
        onNewDocument: props.onNewDocument,
        onSaveDocument: props.onSaveDocument,
        onRebuildDocument: props.onRebuildDocument,
        onExportPython: props.onExportPython,
        onImportCad: props.onImportCad,
        onImportCadBody: props.onImportCadBody,
        onCreateW7xGenerator: props.onCreateW7xGenerator,
        onCreateW7xCoilStudy: props.onCreateW7xCoilStudy,
        onCreateW7xShapeStudy: props.onCreateW7xShapeStudy,
        onOpenFeatureTree: props.onOpenFeatureTree,
        onOpenModelOutline: props.onOpenModelOutline,
        onStartSketchSetup: props.onStartSketchSetup,
        onEditSketch: props.onEditSketch,
        onStartFeatureCreation: props.onStartFeatureCreation,
        onToggleMeasure: props.onToggleMeasure,
        onToggleMeasureList: props.onToggleMeasureList,
        onOpenKeyboardShortcuts: props.onOpenKeyboardShortcuts,
        measureActive: props.measureActive,
        measureListOpen: props.measureListOpen,
        measureCount: props.measureCount
    };

    const toolbarRef = React.useRef<HTMLDivElement>(null);
    const [ribbonDensity, setRibbonDensity] = React.useState<NukeRibbonDensity>('tiles');

    const [compactCaptions, setCompactCaptions] = React.useState(false);
    // Re-evaluate the preferred density only on width or content changes.
    // A height change after falling back must not promote the row again.
    React.useLayoutEffect(() => {
        const toolbar = toolbarRef.current;
        if (toolbar === null) {
            return undefined;
        }
        let disposed = false;
        let previous: NukeRibbonDensity | undefined;
        let lastWidth: number | undefined;
        const applyWidth = (width: number): void => {
            if (disposed || width === lastWidth) {
                return;
            }
            lastWidth = width;
            previous = selectRibbonDensity(width, previous);
            setCompactCaptions(width < 630);
            setRibbonDensity(previous);
        };
        // Keep the shared viewer chrome (ViewCube/ViewBadge, CSS `top`) clear
        // of the bar as its density changes its height.
        const updateOverlayGap = (): void => {
            if (disposed) {
                return;
            }
            const host = toolbar.closest('.cad-viewport');
            if (host instanceof HTMLElement) {
                host.style.setProperty('--nuke-cad-toolbar-bottom', `${Math.ceil(toolbar.getBoundingClientRect().height + 16)}px`);
            }
        };
        applyWidth(toolbar.getBoundingClientRect().width);
        updateOverlayGap();
        const observer =
            typeof ResizeObserver === 'undefined'
                ? undefined
                : new ResizeObserver(() => {
                      applyWidth(toolbar.getBoundingClientRect().width);
                      updateOverlayGap();
                  });
        observer?.observe(toolbar);
        return () => {
            disposed = true;
            observer?.disconnect();
            const host = toolbar.closest('.cad-viewport');
            if (host instanceof HTMLElement) {
                host.style.removeProperty('--nuke-cad-toolbar-bottom');
            }
        };
    }, [doc?.name, props.ribbonPins, props.ribbonLabels]);

    const { commandContext, commands: rawCommands } = buildOverlayCommandState(commandInputs);
    const recent = useRecentCadCommands();
    const commands = rawCommands.map((command) => ({
        ...command,
        run: () => {
            if (command.isEnabled(commandContext)) {
                recent.remember(command.id);
                command.run();
            }
        }
    }));
    const repeatResolution = resolveOverlayRepeat(commandInputs, props.repeatTarget);
    const repeatActivationPendingRef = React.useRef(false);
    const isCommandEnabled = (command: CadCommandSpec): boolean => command.isEnabled(commandContext);
    const commandDisabledReason = (command: CadCommandSpec): string | undefined =>
        isCommandEnabled(command) ? undefined : command.disabledReason?.(commandContext);
    // Active states describe a transient mode, not availability, so the host
    // owns them and the pure registry only answers "can this run?".
    const isCommandActive = (id: string): boolean => {
        switch (id) {
            case 'newSketch':
                return props.sketchSetupActive && !props.sketchEditing;
            case 'editSketch':
                return props.sketchSetupActive && props.sketchEditing;
            case 'measure':
                return commandContext.measureActive;
            case 'measureList':
                return commandContext.measureListOpen;
            default:
                return false;
        }
    };

    const pinnedIds = new Set(props.ribbonPins);
    const groups: Array<{ label: string; shortLabel?: string; actions: NukeRibbonItem[]; promoted: number; promotedIds: string[] }> =
        CAD_RIBBON_GROUPS.map((group) => {
            const actions = commands.filter((command) => command.group === group.id);
            return {
                label: group.label,
                shortLabel: group.shortLabel,
                promoted: group.promoted,
                promotedIds: actions.filter((command) => pinnedIds.has(command.id)).map((command) => command.id),
                actions: actions.map((command) => ({
                    id: command.id,
                    label: command.label,
                    shortLabel: command.shortLabel,
                    icon: command.icon,
                    disabled: !isCommandEnabled(command),
                    disabledReason: commandDisabledReason(command),
                    // Sketch setup is a toggle: keep aria-pressed present (true/false),
                    // while other ribbon actions only expose it when active.
                    active:
                        command.id === 'newSketch' || command.id === 'editSketch'
                            ? isCommandActive(command.id)
                            : isCommandActive(command.id) || undefined,
                    pinned: pinnedIds.has(command.id),
                    onTogglePin: () => props.onToggleRibbonPin(command.id),
                    onClick: command.run
                }))
            };
        });

    // `ribbonLabels: false` swaps tile captions for the compact icon row; the
    // width-selected icons/menus densities are unchanged.
    const effectiveDensity: NukeRibbonDensity = ribbonDensity === 'tiles' && !props.ribbonLabels ? 'icons' : ribbonDensity;

    // Section captions and buttons keep their intrinsic widths. Measure inside
    // the action container because the toolbar itself can still fit on screen.
    React.useLayoutEffect(() => {
        const ribbon = toolbarRef.current?.querySelector('.cad-document-toolbar-ribbon');
        if (ribbon && effectiveDensity !== 'menus' && ribbon.scrollWidth > ribbon.clientWidth + 1) {
            setRibbonDensity(effectiveDensity === 'tiles' ? 'icons' : 'menus');
        }
    });

    // The search consumes exactly the same specs (promoted + caret-menu tails)
    // plus the transient Repeat action, which stays out of persisted pins.
    const searchActions: CadCommandSearchAction[] = commands.map((command) => ({
        id: command.id,
        label: command.label,
        shortLabel: command.shortLabel,
        icon: command.icon,
        disabled: !isCommandEnabled(command),
        disabledReason: commandDisabledReason(command),
        group: cadCommandGroupLabel(command.group),
        pinned: pinnedIds.has(command.id),
        onClick: command.run
    }));
    const repeatAction: CadCommandSearchAction = {
        id: 'repeatLastFeature',
        label: repeatResolution.label,
        shortLabel: 'Repeat',
        icon: 'codicon-refresh',
        disabled: repeatResolution.status !== 'ready',
        disabledReason: repeatResolution.reason,
        group: 'Repeat',
        transient: true,
        pinned: false,
        onClick: () => {
            if (repeatActivationPendingRef.current) {
                return;
            }
            repeatActivationPendingRef.current = true;
            try {
                activateOverlayRepeat(commandInputs, props.repeatTarget);
            } finally {
                window.setTimeout(() => {
                    repeatActivationPendingRef.current = false;
                }, 0);
            }
        }
    };
    searchActions.push(repeatAction);
    const contextActions = props.getNukeAiActions();
    const aiActions = [
        ...contextActions.map(({ id, label, description }, order) => ({ id, title: label, description, group: 'Context', order })),
        ...props.askAiActions
    ];

    return (
        <>
            <div className="cad-document-toolbar" ref={toolbarRef}>
                <div className="cad-document-toolbar-info">
                    <span className="codicon codicon-file cad-document-toolbar-icon" />
                    <div className="cad-document-toolbar-title">
                        <span className="cad-document-toolbar-name">{doc?.name ?? 'Untitled'}</span>
                        {props.documentStore.dirty && (
                            <Tooltip content="Unsaved changes" position="top">
                                <span className="cad-document-toolbar-dirty" />
                            </Tooltip>
                        )}
                    </div>
                    <Tooltip content={SET_UNITS_TOOLTIP} position="bottom">
                        <NukeSelect
                            className="theia-select cad-document-toolbar-units"
                            ariaLabel="Document units"
                            value={doc?.units ?? ''}
                            options={[
                                { value: '', label: 'Unitless' },
                                { value: 'mm', label: 'mm' },
                                { value: 'cm', label: 'cm' },
                                { value: 'm', label: 'm' }
                            ]}
                            onChange={(value) => {
                                const next = value === '' ? undefined : (value as DocumentUnits);
                                props.documentStore.setUnits(next);
                            }}
                        />
                    </Tooltip>
                </div>
                <div className="cad-document-toolbar-actions">
                    <NukeRibbon density={effectiveDensity} className="cad-document-toolbar-ribbon">
                        {groups.map((group) => (
                            <NukeRibbonSection
                                key={group.label}
                                label={group.label}
                                shortLabel={compactCaptions ? group.shortLabel : undefined}
                                items={group.actions}
                                promoted={group.promoted}
                                promotedIds={group.promotedIds}
                            />
                        ))}
                    </NukeRibbon>
                </div>
            </div>
            <CadCommandSearchLauncher
                actions={searchActions}
                recentIds={recent.ids}
                onClearRecent={() => {
                    recent.clear();
                    props.onClearCommandHistory?.();
                }}
                onTogglePin={props.onToggleRibbonPin}
                blocked={props.searchShortcutBlocked}
            >
                <NukeAskAiMenu
                    className="cad-command-search-nuke-ai-actions"
                    actions={aiActions}
                    onExecute={(action) => {
                        const contextAction = contextActions.find(({ id }) => id === action.id);
                        if (contextAction) {
                            props.onExecuteContextAction(contextAction.commandId);
                        } else {
                            props.onExecuteAskAi(action);
                        }
                    }}
                    label="NukeAI actions"
                    showLabel={false}
                    showChevron
                    placement="top"
                    align="start"
                />
            </CadCommandSearchLauncher>
        </>
    );
}

function GestureButtons({
    controller,
    tool,
    transforms
}: {
    controller: SketchModeController;
    tool: SketchTool;
    transforms: boolean;
}): React.ReactElement {
    const disabled = transforms && controller.getSelection().size === 0;
    return (
        <>
            {TOOLS.filter((entry) => TRANSFORM_GESTURE_TOOLS.has(entry.tool) === transforms).map(({ tool: t, label, icon, key }) => {
                return (
                    <Tooltip key={t} content={disabled ? `${label} — Select entities first` : `${label} (${key})`} position="bottom">
                        <button
                            className={`theia-button secondary cad-sketch-tool-button ${tool === t ? 'active' : ''}`}
                            disabled={disabled}
                            aria-label={label}
                            aria-pressed={tool === t}
                            onClick={() => controller.setTool(t)}
                        >
                            <span className={`codicon ${icon}`} aria-hidden="true" />
                            <span className="cad-sketch-tool-label">{label.replace(/^Sketch /, '')}</span>
                        </button>
                    </Tooltip>
                );
            })}
        </>
    );
}

interface SketchToolbarProps {
    readonly controller: SketchModeController;
    readonly tool: SketchTool;
    readonly construction: boolean;
    readonly paramsOpen: boolean;
    readonly setParamsOpen: (value: boolean) => void;
    readonly shortcutsOpen: boolean;
    readonly onToggleShortcuts: () => void;
    readonly externalGeometryTarget?: { readonly id: string };
    readonly facePickMode?: 'sketchDatum' | 'externalGeometry';
    readonly onStartExternalGeometryPick: (featureId: string) => void;
    readonly onCancelFacePick: () => void;
    readonly measureActive?: boolean;
    readonly measureCount?: number;
    readonly measureListOpen?: boolean;
    readonly onToggleMeasure?: () => void;
    readonly onToggleMeasureList?: () => void;
    /** Document store: the carbon-copy button reads the Feature-Tree-selected sketch from its selection. */
    readonly documentStore: CadDocumentStore;
    readonly messageService: MessageService;
}

function SketchToolbar(props: SketchToolbarProps): React.ReactElement {
    const [collapsed, setCollapsed] = React.useState(false);
    const [menuOpen, setMenuOpen] = React.useState(false);
    const {
        controller,
        tool,
        construction,
        paramsOpen,
        setParamsOpen,
        shortcutsOpen,
        onToggleShortcuts,
        externalGeometryTarget,
        facePickMode,
        onStartExternalGeometryPick,
        onCancelFacePick,
        measureActive,
        measureCount,
        measureListOpen,
        onToggleMeasure,
        onToggleMeasureList,
        documentStore,
        messageService
    } = props;
    const drag = useDraggablePanel({ canDrag: TOOLBAR_DRAG_TARGET, canResetFrom: TOOLBAR_RESET_TARGET, resetOnContextMenu: false });

    const snapEnabled = controller.isSnapEnabled();
    const gridEnabled = controller.isGridEnabled();
    const snapPresetIndex = SNAP_RADIUS_PRESETS.findIndex((p) => p.px === controller.getSnapRadiusPx());
    const snapPreset = SNAP_RADIUS_PRESETS[snapPresetIndex === -1 ? 1 : snapPresetIndex];
    const cycleSnapRadius = (): void => {
        const next = SNAP_RADIUS_PRESETS[(SNAP_RADIUS_PRESETS.indexOf(snapPreset) + 1) % SNAP_RADIUS_PRESETS.length];
        controller.setSnapRadius(next.px);
    };

    const selectedSketchId = documentStore.selection.selectedSketchId;
    const selectedSketch =
        selectedSketchId !== undefined ? documentStore.document?.sketches.find((sketch) => sketch.id === selectedSketchId) : undefined;
    const selectionCount = controller.getSelection().size;
    const carbonCopyTooltip =
        selectedSketch !== undefined ? `Carbon copy ${selectedSketch.name}…` : 'Carbon copy — Select a sketch in the Feature Tree first';
    const externalGeometryTooltip =
        externalGeometryTarget !== undefined
            ? `External geometry from ${externalGeometryTarget.id}`
            : 'No target feature selected for external geometry';

    const handleCarbonCopy = async (): Promise<void> => {
        const session = controller.getSession();
        if (session === undefined) {
            return;
        }
        if (selectedSketchId === undefined) {
            messageService?.warn('Select a sketch in the Feature Tree to carbon-copy it into this sketch.');
            return;
        }
        const source = documentStore.document?.sketches.find((sketch) => sketch.id === selectedSketchId);
        if (source === undefined) {
            messageService?.warn(`Selected sketch '${selectedSketchId}' no longer exists in the document.`);
            return;
        }
        controller.checkpoint();
        const result = await session.carbonCopyFrom(source);
        if (result.error !== undefined) {
            messageService?.warn(result.error);
        }
    };

    const resetPosition = (): void => {
        drag.resetPosition();
        setMenuOpen(false);
    };

    const openContextMenu = (e: React.MouseEvent): void => {
        e.preventDefault();
        setMenuOpen(true);
    };

    React.useEffect(() => {
        if (!menuOpen) {
            return undefined;
        }
        const close = (): void => setMenuOpen(false);
        window.addEventListener('pointerdown', close);
        return () => window.removeEventListener('pointerdown', close);
    }, [menuOpen]);

    if (collapsed) {
        return (
            <>
                <div
                    ref={drag.panelRef}
                    {...drag.handleProps}
                    className="cad-sketch-toolbar-toggle-anchor"
                    style={drag.style}
                    onContextMenu={openContextMenu}
                >
                    <Tooltip content="Show Sketch Tools" position="bottom">
                        <button
                            className="theia-button secondary cad-sketch-toolbar-toggle"
                            aria-label="Show Sketch Tools"
                            onClick={() => {
                                if (!drag.dragMovedRef.current) {
                                    setCollapsed(false);
                                }
                                drag.dragMovedRef.current = false;
                            }}
                        >
                            <span className="codicon codicon-menu" />
                        </button>
                    </Tooltip>
                </div>
                {menuOpen && (
                    <div className="cad-sketch-toolbar-context-menu" onPointerDown={(e) => e.stopPropagation()}>
                        <button className="cad-sketch-toolbar-context-item" onClick={resetPosition}>
                            <span className="codicon codicon-discard" /> Reset Position
                        </button>
                    </div>
                )}
            </>
        );
    }

    return (
        <>
            <div
                ref={drag.panelRef}
                {...drag.handleProps}
                className="cad-sketch-toolbar"
                style={drag.style}
                onContextMenu={openContextMenu}
            >
                <div className="cad-sketch-toolbar-header">
                    <span className="cad-sketch-toolbar-title">Sketch</span>
                    <div className="cad-sketch-toolbar-history">
                        {(() => {
                            const undoDescription = controller.nextUndoDescription;
                            const redoDescription = controller.nextRedoDescription;
                            const undoLabel = undoDescription !== undefined ? `Undo ${undoDescription}` : 'Undo';
                            const redoLabel = redoDescription !== undefined ? `Redo ${redoDescription}` : 'Redo';
                            return (
                                <>
                                    <Tooltip content={`${undoLabel} (Ctrl+Z)`} position="top">
                                        <button
                                            className="theia-button secondary cad-sketch-tool-button"
                                            aria-label={undoLabel}
                                            disabled={!controller.canUndo()}
                                            aria-disabled={!controller.canUndo()}
                                            onClick={() => void controller.undo()}
                                        >
                                            <span className="codicon codicon-nuke-cad-undo" />
                                        </button>
                                    </Tooltip>
                                    <Tooltip content={`${redoLabel} (Ctrl+Shift+Z)`} position="top">
                                        <button
                                            className="theia-button secondary cad-sketch-tool-button"
                                            aria-label={redoLabel}
                                            disabled={!controller.canRedo()}
                                            aria-disabled={!controller.canRedo()}
                                            onClick={() => void controller.redo()}
                                        >
                                            <span className="codicon codicon-nuke-cad-redo" />
                                        </button>
                                    </Tooltip>
                                </>
                            );
                        })()}
                    </div>
                    <Tooltip content="Keyboard Shortcuts" position="top">
                        <button
                            className={`theia-button secondary cad-sketch-tool-button ${shortcutsOpen ? 'active' : ''}`}
                            aria-label="Keyboard Shortcuts"
                            aria-pressed={shortcutsOpen}
                            onClick={onToggleShortcuts}
                        >
                            <span className="codicon codicon-nuke-cad-keyboard" />
                        </button>
                    </Tooltip>
                    <Tooltip content="Collapse Sketch Tools" position="top">
                        <button
                            className="theia-button secondary cad-sketch-toolbar-collapse"
                            aria-label="Collapse Sketch Tools"
                            onClick={() => setCollapsed(true)}
                        >
                            <span className="codicon codicon-chevron-left" />
                        </button>
                    </Tooltip>
                </div>
                <div className="cad-sketch-toolbar-body">
                    <div className="cad-sketch-toolbar-group">
                        <div className="cad-sketch-toolbar-group-label">Draw</div>
                        <GestureButtons controller={controller} tool={tool} transforms={false} />
                    </div>
                    <div className="cad-sketch-toolbar-separator" />
                    <div className="cad-sketch-toolbar-group">
                        <div className="cad-sketch-toolbar-group-label">Reference</div>
                        <Tooltip content="Construction Geometry" position="bottom">
                            <button
                                aria-label="Construction Geometry"
                                aria-pressed={construction}
                                className={`theia-button secondary cad-sketch-tool-button ${construction ? 'active' : ''}`}
                                onClick={() => controller.setConstruction(!construction)}
                            >
                                <span className="codicon codicon-nuke-cad-construction" />
                                <span className="cad-sketch-tool-label">Construction</span>
                            </button>
                        </Tooltip>
                        <Tooltip
                            content={
                                selectionCount ? 'Toggle Construction on Selection' : 'Select entities to change their construction state'
                            }
                            position="bottom"
                        >
                            <button
                                aria-label="Toggle Construction on Selection"
                                disabled={selectionCount === 0}
                                className="theia-button secondary cad-sketch-tool-button"
                                onClick={() => void controller.toggleConstructionForSelection()}
                            >
                                <span className="codicon codicon-edit" />
                                <span className="cad-sketch-tool-label">Convert</span>
                            </button>
                        </Tooltip>
                        <Tooltip content={externalGeometryTooltip} position="bottom">
                            <button
                                aria-label="External Geometry"
                                aria-pressed={facePickMode === 'externalGeometry'}
                                className={`theia-button secondary cad-sketch-tool-button ${facePickMode === 'externalGeometry' ? 'active' : ''}`}
                                disabled={externalGeometryTarget === undefined}
                                aria-disabled={externalGeometryTarget === undefined}
                                onClick={() => {
                                    if (facePickMode === 'externalGeometry') {
                                        onCancelFacePick();
                                    } else if (externalGeometryTarget !== undefined) {
                                        controller.checkpoint();
                                        onStartExternalGeometryPick(externalGeometryTarget.id);
                                    }
                                }}
                            >
                                <span className="codicon codicon-nuke-cad-external-ref" />
                                <span className="cad-sketch-tool-label">External</span>
                            </button>
                        </Tooltip>
                        <Tooltip content={carbonCopyTooltip} position="bottom">
                            <button
                                aria-label="Carbon Copy"
                                className="theia-button secondary cad-sketch-tool-button"
                                disabled={selectedSketch === undefined}
                                aria-disabled={selectedSketch === undefined}
                                onClick={() => void handleCarbonCopy()}
                            >
                                <span className="codicon codicon-copy" />
                                <span className="cad-sketch-tool-label">Carbon Copy</span>
                            </button>
                        </Tooltip>
                        <Tooltip content={snapEnabled ? 'Disable Snapping' : 'Enable Snapping'} position="bottom">
                            <button
                                aria-label="Snapping"
                                aria-pressed={snapEnabled}
                                className={`theia-button secondary cad-sketch-tool-button ${snapEnabled ? 'active' : ''}`}
                                onClick={() => controller.setSnapEnabled(!snapEnabled)}
                            >
                                <span className="codicon codicon-nuke-cad-snap" />
                                <span className="cad-sketch-tool-label">Snap</span>
                            </button>
                        </Tooltip>
                        <Tooltip content={`Snap Radius: ${snapPreset.px}px (click to change)`} position="bottom">
                            <button
                                className="theia-button secondary cad-sketch-tool-button"
                                aria-label={`Snap radius, ${snapPreset.px} pixels`}
                                onClick={cycleSnapRadius}
                            >
                                {snapPreset.label}
                                <span className="cad-sketch-tool-label">Radius</span>
                            </button>
                        </Tooltip>
                        <Tooltip content="Toggle Sketch Grid" position="bottom">
                            <button
                                className={`theia-button secondary cad-sketch-tool-button ${gridEnabled ? 'active' : ''}`}
                                aria-label="Toggle Sketch Grid"
                                aria-pressed={gridEnabled}
                                onClick={() => controller.setGridEnabled(!gridEnabled)}
                            >
                                <span className="cad-sketch-grid-glyph" aria-hidden="true">
                                    ▦
                                </span>
                                <span className="cad-sketch-tool-label">Grid</span>
                            </button>
                        </Tooltip>
                    </div>
                    <div className="cad-sketch-toolbar-separator" />
                    <div className="cad-sketch-toolbar-group">
                        <div className="cad-sketch-toolbar-group-label">Inspect</div>
                        <Tooltip content="Parameters" position="bottom">
                            <button
                                aria-label="Parameters"
                                aria-pressed={paramsOpen}
                                className={`theia-button secondary cad-sketch-tool-button ${paramsOpen ? 'active' : ''}`}
                                onClick={() => setParamsOpen(!paramsOpen)}
                            >
                                <span className="codicon codicon-symbol-variable" />
                                <span className="cad-sketch-tool-label">Parameters</span>
                            </button>
                        </Tooltip>
                        <Tooltip content="Measure (click two points)" position="bottom">
                            <button
                                aria-label="Measure"
                                aria-pressed={measureActive}
                                className={`theia-button secondary cad-sketch-tool-button ${measureActive ? 'active' : ''}`}
                                onClick={() => onToggleMeasure?.()}
                            >
                                <span className="codicon codicon-nuke-cad-measure" />
                                <span className="cad-sketch-tool-label">Measure</span>
                            </button>
                        </Tooltip>
                        <Tooltip content={`Measurements${measureCount ? ` (${measureCount})` : ''}`} position="bottom">
                            <button
                                aria-label="Measurements"
                                aria-pressed={measureListOpen}
                                className={`theia-button secondary cad-sketch-tool-button ${measureListOpen ? 'active' : ''}`}
                                onClick={() => onToggleMeasureList?.()}
                            >
                                <span className="codicon codicon-list-unordered" />
                                <span className="cad-sketch-tool-label">Measures</span>
                            </button>
                        </Tooltip>
                    </div>
                    <TransformActions controller={controller} tool={tool} messageService={messageService} />
                </div>
                {menuOpen && (
                    <div className="cad-sketch-toolbar-context-menu" onPointerDown={(e) => e.stopPropagation()}>
                        <button className="cad-sketch-toolbar-context-item" onClick={resetPosition}>
                            <span className="codicon codicon-discard" /> Reset Position
                        </button>
                    </div>
                )}
            </div>
        </>
    );
}

/** Warn (carbon-copy precedent) unless the selection is non-empty. */
function ensureSelection(controller: SketchModeController, messageService: MessageService): string[] | undefined {
    const ids = [...controller.getSelection()];
    if (ids.length === 0) {
        messageService?.warn('Select at least one sketch entity first.');
        return undefined;
    }
    return ids;
}

/**
 * Mirror axis guard: the selection must contain exactly one line. Warns and
 * returns undefined otherwise (never guesses an axis).
 */
function ensureMirrorAxis(session: SketchSession, ids: readonly string[], messageService: MessageService): string | undefined {
    const axes = ids.filter((id) => session.getPrimitive(id)?.type === 'line');
    if (axes.length !== 1) {
        messageService?.warn('Mirror needs exactly one selected line as the axis.');
        return undefined;
    }
    return axes[0];
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

interface SelectionBounds {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
}

/**
 * Bounding box of the selected primitives in sketch coordinates, resolved
 * through the session's solved geometry (lines via endpoints, circles/arcs
 * via center ± radius, ellipses via center/focus expanded by radmin,
 * B-splines via poles).
 */
function selectionBounds(session: SketchSession, ids: readonly string[]): SelectionBounds | undefined {
    let bounds: SelectionBounds | undefined;
    const extend = (x: number, y: number): void => {
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
            return;
        }
        if (bounds === undefined) {
            bounds = { minX: x, minY: y, maxX: x, maxY: y };
        } else {
            bounds.minX = Math.min(bounds.minX, x);
            bounds.minY = Math.min(bounds.minY, y);
            bounds.maxX = Math.max(bounds.maxX, x);
            bounds.maxY = Math.max(bounds.maxY, y);
        }
    };
    const extendPoint = (id: string): void => {
        const point = session.getPrimitive(id);
        if (point !== undefined && point.type === 'point') {
            extend(point.x, point.y);
        }
    };
    for (const id of ids) {
        const primitive = session.getPrimitive(id);
        if (primitive === undefined) {
            continue;
        }
        switch (primitive.type) {
            case 'point':
                extend(primitive.x, primitive.y);
                break;
            case 'line':
                extendPoint(primitive.p1Id);
                extendPoint(primitive.p2Id);
                break;
            case 'circle':
            case 'arc': {
                const center = session.getPrimitive(primitive.centerId);
                if (center !== undefined && center.type === 'point') {
                    extend(center.x - primitive.radius, center.y - primitive.radius);
                    extend(center.x + primitive.radius, center.y + primitive.radius);
                }
                break;
            }
            case 'ellipse': {
                const center = session.getPrimitive(primitive.centerId);
                const focus = session.getPrimitive(primitive.focus1Id);
                if (center !== undefined && center.type === 'point') {
                    extend(center.x - primitive.radmin, center.y - primitive.radmin);
                    extend(center.x + primitive.radmin, center.y + primitive.radmin);
                }
                if (focus !== undefined && focus.type === 'point') {
                    extend(focus.x - primitive.radmin, focus.y - primitive.radmin);
                    extend(focus.x + primitive.radmin, focus.y + primitive.radmin);
                }
                break;
            }
            case 'bspline':
                for (const poleId of primitive.poleIds) {
                    extendPoint(poleId);
                }
                break;
        }
    }
    return bounds;
}

/** Selection bbox center (the scale popover's center default). */
function selectionBBoxCenter(session: SketchSession, ids: readonly string[]): { x: number; y: number } | undefined {
    const bounds = selectionBounds(session, ids);
    if (bounds === undefined) {
        return undefined;
    }
    return { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
}

interface TransformPopoverProps {
    readonly controller: SketchModeController;
    readonly messageService: MessageService;
    readonly onClose: () => void;
}

/** Shared Apply/Cancel shell reusing the dimension-popover styling pattern. */
function TransformPopoverShell(props: {
    readonly title: string;
    readonly error: string | undefined;
    readonly onApply: () => void;
    readonly onClose: () => void;
    readonly children: React.ReactNode;
}): React.ReactElement {
    const { title, error, onApply, onClose, children } = props;
    const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
        if (e.key === 'Enter') {
            onApply();
        } else if (e.key === 'Escape') {
            onClose();
        }
    };
    return (
        <div className="cad-sketch-dimension-popover">
            <div className="cad-sketch-dimension-popover-title">{title}</div>
            {React.Children.map(children, (child) => {
                if (React.isValidElement<{ onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void }>(child)) {
                    return React.cloneElement(child, { onKeyDown });
                }
                return child;
            })}
            {error !== undefined && <div className="cad-feature-dialog-error">{error}</div>}
            <div className="cad-sketch-dimension-popover-actions">
                <button className="theia-button secondary" onClick={onApply}>
                    <span className="codicon codicon-check" /> Apply
                </button>
                <button className="theia-button secondary" onClick={onClose}>
                    <span className="codicon codicon-close" /> Cancel
                </button>
            </div>
        </div>
    );
}

function TransformTextRow(props: {
    readonly label: string;
    readonly value: string;
    readonly placeholder: string;
    readonly onValueChange: (value: string) => void;
    readonly onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}): React.ReactElement {
    return (
        <label className="cad-sketch-dimension-popover-row">
            {props.label}
            <input
                type="text"
                value={props.value}
                placeholder={props.placeholder}
                onChange={(e) => props.onValueChange(e.target.value)}
                onKeyDown={props.onKeyDown}
                autoFocus
            />
        </label>
    );
}

function ScalePopover(props: TransformPopoverProps): React.ReactElement {
    const { controller, messageService, onClose } = props;
    const session = controller.getSession();
    const defaultCenter = session !== undefined ? selectionBBoxCenter(session, [...controller.getSelection()]) : undefined;
    const [factorText, setFactorText] = React.useState('');
    const [cxText, setCxText] = React.useState(defaultCenter !== undefined ? String(defaultCenter.x) : '');
    const [cyText, setCyText] = React.useState(defaultCenter !== undefined ? String(defaultCenter.y) : '');
    const [error, setError] = React.useState<string | undefined>();

    const apply = async (): Promise<void> => {
        const live = controller.getSession();
        if (live === undefined) {
            messageService?.warn('No active sketch session.');
            return;
        }
        const ids = ensureSelection(controller, messageService);
        if (ids === undefined) {
            return;
        }
        const factor = Number(factorText);
        if (!Number.isFinite(factor) || factor === 0) {
            setError('Factor must be a finite, non-zero number.');
            return;
        }
        const cx = Number(cxText);
        const cy = Number(cyText);
        if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
            setError('Center X and Y must be finite numbers.');
            return;
        }
        setError(undefined);
        try {
            controller.checkpoint();
            const result = await live.scalePrimitives(ids, { x: cx, y: cy }, factor);
            if (!result.success) {
                setError(result.error ?? 'Scale failed.');
                return;
            }
            onClose();
        } catch (failure) {
            messageService?.warn(`Scale failed: ${errorMessage(failure)}`);
        }
    };

    return (
        <TransformPopoverShell title="Scale" error={error} onApply={apply} onClose={onClose}>
            <TransformTextRow label="Factor" value={factorText} placeholder="e.g. 2" onValueChange={setFactorText} />
            <TransformTextRow label="Center X" value={cxText} placeholder="selection center" onValueChange={setCxText} />
            <TransformTextRow label="Center Y" value={cyText} placeholder="selection center" onValueChange={setCyText} />
        </TransformPopoverShell>
    );
}

function ArrayPopover(props: TransformPopoverProps): React.ReactElement {
    const { controller, messageService, onClose } = props;
    const [rowsText, setRowsText] = React.useState('');
    const [colsText, setColsText] = React.useState('');
    const [dxText, setDxText] = React.useState('');
    const [dyText, setDyText] = React.useState('');
    const [error, setError] = React.useState<string | undefined>();

    const apply = async (): Promise<void> => {
        const live = controller.getSession();
        if (live === undefined) {
            messageService?.warn('No active sketch session.');
            return;
        }
        const ids = ensureSelection(controller, messageService);
        if (ids === undefined) {
            return;
        }
        const rows = Number(rowsText);
        const cols = Number(colsText);
        if (!Number.isInteger(rows) || rows < 1 || !Number.isInteger(cols) || cols < 1) {
            setError('Rows and columns must be integers of at least 1.');
            return;
        }
        const dx = Number(dxText);
        const dy = Number(dyText);
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
            setError('dX and dY must be finite numbers.');
            return;
        }
        setError(undefined);
        try {
            controller.checkpoint();
            const result = await live.rectangularArray(ids, dx, dy, rows, cols);
            if (!result.success) {
                setError(result.error ?? 'Rectangular array failed.');
                return;
            }
            onClose();
        } catch (failure) {
            messageService?.warn(`Rectangular array failed: ${errorMessage(failure)}`);
        }
    };

    return (
        <TransformPopoverShell title="Rectangular Array" error={error} onApply={apply} onClose={onClose}>
            <TransformTextRow label="Rows" value={rowsText} placeholder="e.g. 2" onValueChange={setRowsText} />
            <TransformTextRow label="Columns" value={colsText} placeholder="e.g. 3" onValueChange={setColsText} />
            <TransformTextRow label="dX" value={dxText} placeholder="e.g. 10" onValueChange={setDxText} />
            <TransformTextRow label="dY" value={dyText} placeholder="e.g. 0" onValueChange={setDyText} />
        </TransformPopoverShell>
    );
}

function OffsetPopover(props: TransformPopoverProps): React.ReactElement {
    const { controller, messageService, onClose } = props;
    const [distanceText, setDistanceText] = React.useState('');
    // Auto-trim defaults on, mirroring the backend contract (`autoTrim` field).
    const [autoTrim, setAutoTrim] = React.useState(true);
    const [error, setError] = React.useState<string | undefined>();

    const apply = async (): Promise<void> => {
        const live = controller.getSession();
        if (live === undefined) {
            messageService?.warn('No active sketch session.');
            return;
        }
        const ids = ensureSelection(controller, messageService);
        if (ids === undefined) {
            return;
        }
        const distance = Number(distanceText);
        if (!Number.isFinite(distance) || distance === 0) {
            setError('Distance must be a finite, non-zero number.');
            return;
        }
        setError(undefined);
        try {
            controller.checkpoint();
            const result = await live.offsetWire(ids, distance, { autoTrim });
            if (!result.success) {
                setError(result.error ?? 'Offset failed.');
                return;
            }
            onClose();
        } catch (failure) {
            messageService?.warn(`Offset failed: ${errorMessage(failure)}`);
        }
    };

    return (
        <TransformPopoverShell title="Offset" error={error} onApply={apply} onClose={onClose}>
            <TransformTextRow label="Distance" value={distanceText} placeholder="e.g. 1" onValueChange={setDistanceText} />
            <label className="cad-sketch-dimension-popover-row">
                <input type="checkbox" checked={autoTrim} onChange={(e) => setAutoTrim(e.target.checked)} />
                Auto-trim overlaps
            </label>
        </TransformPopoverShell>
    );
}

interface TransformActionsProps {
    readonly controller: SketchModeController;
    readonly tool: SketchTool;
    readonly messageService: MessageService;
}

/** Transform op buttons (scale/array/offset popovers, immediate join). */
function TransformActions(props: TransformActionsProps): React.ReactElement {
    const { controller, tool, messageService } = props;
    const [open, setOpen] = React.useState<'scale' | 'array' | 'offset' | undefined>(undefined);
    const selectionCount = controller.getSelection().size;
    const selectionDisabled = selectionCount === 0;
    const selectionReason = 'Select entities first';
    const joinDisabled = (controller.getSession()?.findOpenVertices().length ?? 0) < 2;
    const joinReason = 'No open wire ends';

    // Mirror activation guard: the TOOLS button routes straight through
    // controller.setTool, so the axis check runs here on entry and only warns.
    const prevToolRef = React.useRef<string | undefined>(undefined);
    React.useEffect(() => {
        const current = tool as string;
        const prev = prevToolRef.current;
        prevToolRef.current = current;
        if (current !== 'mirrorTool' || prev === 'mirrorTool') {
            return;
        }
        const session = controller.getSession();
        if (session === undefined) {
            return;
        }
        ensureMirrorAxis(session, [...controller.getSelection()], messageService);
    }, [tool, controller, messageService]);

    const togglePopover = (which: 'scale' | 'array' | 'offset'): void => {
        if (open !== which && ensureSelection(controller, messageService) === undefined) {
            return;
        }
        setOpen(open === which ? undefined : which);
    };

    const runJoin = async (): Promise<void> => {
        const session = controller.getSession();
        if (session === undefined) {
            messageService?.warn('No active sketch session.');
            return;
        }
        try {
            controller.checkpoint();
            const result = await session.joinOpenEnds();
            if (!result.success) {
                messageService?.warn(result.error ?? 'Join open ends failed.');
            }
        } catch (failure) {
            messageService?.warn(`Join open ends failed: ${errorMessage(failure)}`);
        }
    };

    return (
        <>
            <div className="cad-sketch-toolbar-separator" />
            <div className="cad-sketch-toolbar-group">
                <div className="cad-sketch-toolbar-group-label">Transform</div>
                <GestureButtons controller={controller} tool={tool} transforms />
                <Tooltip content={selectionDisabled ? `Scale selection — ${selectionReason}` : 'Scale selection…'} position="bottom">
                    <button
                        aria-label="Scale selection"
                        className={`theia-button secondary cad-sketch-tool-button ${open === 'scale' ? 'active' : ''}`}
                        disabled={selectionDisabled}
                        aria-disabled={selectionDisabled}
                        onClick={() => togglePopover('scale')}
                    >
                        <span className="codicon codicon-nuke-cad-scale" />
                        <span className="cad-sketch-tool-label">Scale</span>
                    </button>
                </Tooltip>
                <Tooltip content={selectionDisabled ? `Rectangular array — ${selectionReason}` : 'Rectangular array…'} position="bottom">
                    <button
                        aria-label="Rectangular array"
                        className={`theia-button secondary cad-sketch-tool-button ${open === 'array' ? 'active' : ''}`}
                        disabled={selectionDisabled}
                        aria-disabled={selectionDisabled}
                        onClick={() => togglePopover('array')}
                    >
                        <span className="codicon codicon-nuke-cad-array" />
                        <span className="cad-sketch-tool-label">Array</span>
                    </button>
                </Tooltip>
                <Tooltip content={selectionDisabled ? `Offset wire — ${selectionReason}` : 'Offset wire…'} position="bottom">
                    <button
                        aria-label="Offset wire"
                        className={`theia-button secondary cad-sketch-tool-button ${open === 'offset' ? 'active' : ''}`}
                        disabled={selectionDisabled}
                        aria-disabled={selectionDisabled}
                        onClick={() => togglePopover('offset')}
                    >
                        <span className="codicon codicon-nuke-cad-offset" />
                        <span className="cad-sketch-tool-label">Offset</span>
                    </button>
                </Tooltip>
                <Tooltip content={joinDisabled ? `Join open ends — ${joinReason}` : 'Join open ends'} position="bottom">
                    <button
                        aria-label="Join open ends"
                        className="theia-button secondary cad-sketch-tool-button"
                        disabled={joinDisabled}
                        aria-disabled={joinDisabled}
                        onClick={runJoin}
                    >
                        <span className="codicon codicon-nuke-cad-join" />
                        <span className="cad-sketch-tool-label">Join</span>
                    </button>
                </Tooltip>
            </div>
            {open === 'scale' && (
                <ScalePopover controller={controller} messageService={messageService} onClose={() => setOpen(undefined)} />
            )}
            {open === 'array' && (
                <ArrayPopover controller={controller} messageService={messageService} onClose={() => setOpen(undefined)} />
            )}
            {open === 'offset' && (
                <OffsetPopover controller={controller} messageService={messageService} onClose={() => setOpen(undefined)} />
            )}
        </>
    );
}

export interface FeatureCreationDialogProps {
    readonly type: FeatureType;
    readonly editFeature?: FeatureDef;
    /** Body preselected as the dialog target (resolved from the viewport selection on open). */
    readonly initialBodyId?: string;
    readonly sketchId?: string;
    readonly documentStore: CadDocumentStore;
    readonly dressUpPickMode?: DressUpPickMode;
    readonly holePickMode?: boolean;
    readonly onCancel: () => void;
    readonly onConfirm: (type: FeatureType, params: FeatureParams) => void;
    readonly onEditFeature?: (id: string, params: FeatureParams) => void;
    readonly onStartDressUpPick: (
        type: FeatureType,
        selecting: 'edge' | 'face',
        callback: (ref: TopologyRef) => void,
        tangentChain?: boolean
    ) => void;
    readonly onDressUpPickCancel: () => void;
    readonly onStartHolePick: (callback: (ref: TopologyRef, uv: [number, number]) => void) => void;
    readonly onHolePickCancel: () => void;
    readonly curvePickMode?: boolean;
    readonly onStartCurvePick: (callback: (curveId: string) => void) => void;
    readonly onCurvePickCancel: () => void;
    readonly booleanToolPickMode?: boolean;
    readonly onStartBooleanToolPick: (type: FeatureType, callback: (bodyId: string) => void) => void;
    readonly onBooleanToolPickCancel: () => void;
    readonly onPreviewChange?: (request: FeaturePreviewRequest | undefined) => void;
    readonly tessData?: ParsedTessData;
    readonly meshGeneration?: number;
    readonly transformedInstance?: boolean;
    readonly dimensionHandleView?: DimensionHandleViewAvailability;
    readonly lengthDecimals?: number;
    readonly onDimensionHandleChange?: (descriptor: DimensionHandleDescriptor | undefined) => void;
    readonly onDimensionHandleDraggingChange?: (dragging: boolean) => void;
}

const NEW_BODY_SENTINEL = '__new_body__';

type ChamferMode = 'symmetric' | 'twoDistance' | 'distanceAngle';

function FeatureCreationDialog(props: FeatureCreationDialogProps): React.ReactElement {
    const type = props.type;
    const isPocket = type === 'pocket';
    const isRevolve = type === 'revolve' || type === 'groove';
    const isBoolean = type === 'booleanFuse' || type === 'booleanCut' || type === 'booleanCommon';
    const isDressUp = type === 'fillet' || type === 'chamfer' || type === 'draft' || type === 'shell';
    const isPattern = type === 'linearPattern' || type === 'circularPattern' || type === 'mirror';
    const isHole = type === 'hole';
    const isSweep = type === 'sweep';
    const isPipe = type === 'pipe';
    const isCurveSweep = isSweep || isPipe;
    const isLoft = type === 'loft';
    const isHelicalSweep = type === 'helicalSweep';
    // Newer feature types compare as strings; params flow as
    // Record<string, unknown> through the existing finish() path.
    const typeName = type as string;
    const isCoilSweep = typeName === 'coilSweep';
    const isPrimitive = typeName === 'primitive';
    const isMultiTransform = typeName === 'multiTransform';
    const isDefeature = typeName === 'defeature';
    const isTranslate = typeName === 'translate';
    const isLattice = typeName === 'lattice';
    const doc = props.documentStore.document;
    const bodies = doc?.bodies ?? [];
    const [length, setLength] = React.useState('1');
    const [axis, setAxis] = React.useState<'x' | 'y' | 'z'>('z');
    const [symmetric, setSymmetric] = React.useState(false);
    const [angle, setAngle] = React.useState('90');
    const [label, setLabel] = React.useState(`${type}_1`);
    const [bodyId, setBodyId] = React.useState<string>(bodies.length > 0 ? bodies[0].id : NEW_BODY_SENTINEL);
    const [targetBody, setTargetBody] = React.useState<string>(bodies.length > 0 ? bodies[0].id : '');
    const [toolBodies, setToolBodies] = React.useState<string[]>([]);
    // Live mirrors for the boolean pick callback: the viewport stores the
    // callback captured at pick start, so each toggle reads current state.
    const targetBodyRef = React.useRef(targetBody);
    const toolBodiesRef = React.useRef(toolBodies);
    React.useEffect(() => {
        targetBodyRef.current = targetBody;
    }, [targetBody]);
    React.useEffect(() => {
        toolBodiesRef.current = toolBodies;
    }, [toolBodies]);
    const addBooleanToolPick = React.useCallback((pickedBodyId: string): void => {
        const result = toggleBooleanToolBody(toolBodiesRef.current, pickedBodyId, targetBodyRef.current);
        if (!result.ok) {
            setError(result.error);
            return;
        }
        setError(undefined);
        const next = [...result.toolBodies];
        toolBodiesRef.current = next;
        setToolBodies(next);
    }, []);
    const [keepTools, setKeepTools] = React.useState(false);
    const [error, setError] = React.useState<string | undefined>();

    // Dress-up state.
    const [dressUpBodyId, setDressUpBodyId] = React.useState<string>(() => {
        const preferred = props.initialBodyId;
        if (preferred !== undefined && bodies.some((body) => body.id === preferred)) {
            return preferred;
        }
        return bodies.length > 0 ? bodies[0].id : '';
    });
    const [refs, setRefs] = React.useState<TopologyRef[]>([]);
    const [tangentChain, setTangentChain] = React.useState(false);
    const [filletRadius, setFilletRadius] = React.useState('1');
    const [chamferMode, setChamferMode] = React.useState<ChamferMode>('symmetric');
    const [chamferDistance, setChamferDistance] = React.useState('1');
    const [chamferDistance2, setChamferDistance2] = React.useState('1');
    const [chamferAngle, setChamferAngle] = React.useState('45');
    const [draftAngle, setDraftAngle] = React.useState('5');
    const [pullDirection, setPullDirection] = React.useState<[string, string, string]>(['0', '0', '1']);
    const [shellThickness, setShellThickness] = React.useState('1');
    const [shellAllFaces, setShellAllFaces] = React.useState(false);

    // Translate state: rigid [dx, dy, dz] move of the target body's
    // accumulated shape (modify-existing-body only, never a new body).
    const [translateVector, setTranslateVector] = React.useState<[string, string, string]>(['0', '0', '0']);

    // Pattern/mirror state.
    const sourceFeatures = doc?.features.filter((f) => SOLID_PRODUCERS.includes(f.type) && !f.suppressed) ?? [];
    const datumOptions = doc?.datums ?? [];
    const [patternSource, setPatternSource] = React.useState(sourceFeatures.length > 0 ? sourceFeatures[0].id : '');
    const [patternCount, setPatternCount] = React.useState('2');
    const [patternSpacing, setPatternSpacing] = React.useState('1');
    const [patternAngle, setPatternAngle] = React.useState('360');
    const [patternAxis, setPatternAxis] = React.useState<'x' | 'y' | 'z'>('z');
    const [patternAxisDatumId, setPatternAxisDatumId] = React.useState('');
    const [mirrorPlane, setMirrorPlane] = React.useState<'XY' | 'YZ' | 'XZ'>('XY');
    const [mirrorPlaneDatumId, setMirrorPlaneDatumId] = React.useState('');

    // Hole state.
    const [holeBodyId, setHoleBodyId] = React.useState<string>(bodies.length > 0 ? bodies[0].id : '');
    const [holeFaceRef, setHoleFaceRef] = React.useState<TopologyRef | undefined>();
    const [holeCenterUv, setHoleCenterUv] = React.useState<[number, number] | undefined>();
    const [holeDiameter, setHoleDiameter] = React.useState('1');
    const [holeDepth, setHoleDepth] = React.useState('');
    const [holeType, setHoleType] = React.useState<'simple' | 'counterbore' | 'countersink' | 'counterdrill'>('simple');
    const [holeCounterboreDiameter, setHoleCounterboreDiameter] = React.useState('1.5');
    const [holeCounterboreDepth, setHoleCounterboreDepth] = React.useState('0.5');
    const [holeCountersinkDiameter, setHoleCountersinkDiameter] = React.useState('1.5');
    const [holeCountersinkAngle, setHoleCountersinkAngle] = React.useState('82');
    // Hole expansion: stepped counterdrill seat, conical taper,
    // drill-point cone tip (blank = flat bottom, today's behavior), and a
    // thread preset (default 'none'; 'modeled' is gated to simple blind holes).
    const [holeCounterdrillDiameter, setHoleCounterdrillDiameter] = React.useState('1.5');
    const [holeCounterdrillDepth, setHoleCounterdrillDepth] = React.useState('0.5');
    const [holeTaperAngle, setHoleTaperAngle] = React.useState('');
    const [holeDrillPointAngle, setHoleDrillPointAngle] = React.useState('');
    const [holeThread, setHoleThread] = React.useState<'none' | 'cosmetic' | 'modeled'>('none');
    // Additional hole centers on the same placement face, as entered [u, v]
    // text pairs (the primary picked center stays in `center`).
    const [holeAdditionalCenters, setHoleAdditionalCenters] = React.useState<Array<[string, string]>>([]);

    // Sweep/pipe state.
    const curves = doc?.curves ?? [];
    const [pathCurveId, setPathCurveId] = React.useState('');
    const [sweepOrientation, setSweepOrientation] = React.useState<'frenet' | 'fixedBinormal'>('frenet');
    const [sweepBinormal, setSweepBinormal] = React.useState<[string, string, string]>(['0', '0', '1']);
    const [pipeRadius, setPipeRadius] = React.useState('1');
    // Sweep/pipe `subtractive` cuts the swept tool from the target body.
    const [sweepSubtractive, setSweepSubtractive] = React.useState(false);

    // Coil-sweep state: rectangular section swept along a document curve
    // (sketch-free; ghost preview builds standalone via the closure path).
    const coilDefaults = defaultCoilSweepDraft();
    const [coilWidth, setCoilWidth] = React.useState(coilDefaults.width);
    const [coilHeight, setCoilHeight] = React.useState(coilDefaults.height);
    const [coilTiltDeg, setCoilTiltDeg] = React.useState(coilDefaults.tiltDeg);
    const [coilTwistDeg, setCoilTwistDeg] = React.useState(coilDefaults.twistDeg);
    const [coilStations, setCoilStations] = React.useState(coilDefaults.stations);

    // Loft state: ordered section sketch ids picked in-dialog (the feature
    // does not consume the selected sketch).
    const sketches = doc?.sketches ?? [];
    const [loftSections, setLoftSections] = React.useState<string[]>([]);
    const [loftRuled, setLoftRuled] = React.useState(false);
    // Loft `subtractive` cuts the lofted tool from the target body.
    const [loftSubtractive, setLoftSubtractive] = React.useState(false);

    // Helical sweep state: the helix is derived from params (no document curve).
    const [helixAxis, setHelixAxis] = React.useState<HelixAxis>('Z');
    const [helixStartRadius, setHelixStartRadius] = React.useState('1');
    const [helixPitch, setHelixPitch] = React.useState('1');
    const [helixTurns, setHelixTurns] = React.useState('3');
    const [helixLeftHanded, setHelixLeftHanded] = React.useState(false);
    const [helixOrientation, setHelixOrientation] = React.useState<'frenet' | 'fixedBinormal'>('fixedBinormal');
    const [helixBinormal, setHelixBinormal] = React.useState<[string, string, string]>(['0', '0', '1']);
    const [previewEnabled, setPreviewEnabled] = React.useState(props.type === 'translate');
    // In-dialog preview failure reason: invalid draft, unsupported draft shape,
    // or a failed/timed-out preview build published by the viewport.
    const [previewFailure, setPreviewFailure] = React.useState<string | undefined>(undefined);

    // End conditions for pockets and revolutions. An empty upToBody means no body limit.
    const [extrudeEnd, setExtrudeEnd] = React.useState<'blind' | 'upToFirst' | 'upToLast' | 'upToFace' | 'throughAll'>('blind');
    const [twoSided, setTwoSided] = React.useState(false);
    const [upToFaceRef, setUpToFaceRef] = React.useState<TopologyRef | undefined>();
    const [upToBody, setUpToBody] = React.useState('');
    const [revolveEnd, setRevolveEnd] = React.useState<'blind' | 'upToFirst' | 'upToLast' | 'upToFace' | 'throughAll'>('blind');
    // Pad/pocket draft (taper) angle in degrees as entered; blank/0 = straight.
    const [extrudeDraftAngle, setExtrudeDraftAngle] = React.useState('');

    // Pattern scale (blank/1 = unscaled, exactly today's behavior).
    const [patternScale, setPatternScale] = React.useState('1');

    // Additive primitive (datum-xy default; datumId names a datum).
    // `subtractive` cuts the primitive from the target body instead.
    const [primitiveShape, setPrimitiveShape] = React.useState<'box' | 'cylinder' | 'sphere' | 'cone' | 'torus'>('box');
    const [primitiveDims, setPrimitiveDims] = React.useState<[string, string, string]>(['1', '1', '1']);
    const [primitiveDatumId, setPrimitiveDatumId] = React.useState('');
    const [primitiveSubtractive, setPrimitiveSubtractive] = React.useState(false);
    // Helical sweep `subtractive` cuts the swept tool from the target body.
    const [helixSubtractive, setHelixSubtractive] = React.useState(false);
    // Linear-pattern datum axis (blank = coordinate axis, like circular).
    const [linearAxisDatumId, setLinearAxisDatumId] = React.useState('');

    // Multi-transform: two pattern/mirror source features.
    const patternLikeSources =
        doc?.features.filter((f) => ['linearPattern', 'circularPattern', 'mirror'].includes(f.type as string) && !f.suppressed) ?? [];
    const [multiFirst, setMultiFirst] = React.useState('');
    const [multiSecond, setMultiSecond] = React.useState('');

    // Lattice: rectangular/hexagonal pin arrays over one eligible source
    // (the pattern source/scale state above is shared: same eligibility and
    // same per-instance scale semantics).
    const [latticeType, setLatticeType] = React.useState<'rectangular' | 'hexagonal'>('rectangular');
    const [latticePitch, setLatticePitch] = React.useState('10');
    const [latticePitchY, setLatticePitchY] = React.useState('');
    const [latticeExtents, setLatticeExtents] = React.useState<'grid' | 'rings'>('grid');
    const [latticeRows, setLatticeRows] = React.useState('2');
    const [latticeCols, setLatticeCols] = React.useState('2');
    const [latticeRings, setLatticeRings] = React.useState('1');
    const [latticeOrientation, setLatticeOrientation] = React.useState<'flatTop' | 'pointyTop'>('pointyTop');
    const [latticeDatumId, setLatticeDatumId] = React.useState('');
    const [latticeOriginX, setLatticeOriginX] = React.useState('0');
    const [latticeOriginY, setLatticeOriginY] = React.useState('0');
    const [latticeLabelPrefix, setLatticeLabelPrefix] = React.useState('');

    // Draft neutral plane (optional face ref; pull direction unchanged).
    const [neutralPlaneRef, setNeutralPlaneRef] = React.useState<TopologyRef | undefined>();
    const [neutralPlanePicking, setNeutralPlanePicking] = React.useState(false);

    // Prefill the dialog when editing an existing feature.
    React.useEffect(() => {
        const feature = props.editFeature;
        if (feature === undefined) {
            return;
        }
        const p = feature.params as Record<string, unknown>;
        const body = doc?.bodies.find((b) => b.id === feature.body);
        setLabel(body?.label ?? body?.name ?? `${type}_1`);
        setBodyId(feature.body);
        setDressUpBodyId(feature.body);
        setHoleBodyId(feature.body);
        if (isPocket) {
            setLength(p.length !== undefined ? String(p.length) : '1');
            setAxis((p.axis as 'x' | 'y' | 'z') ?? 'z');
            setSymmetric(Boolean(p.symmetric));
            const end = p.end as string | undefined;
            setExtrudeEnd(end === 'upToFirst' || end === 'upToLast' || end === 'upToFace' || end === 'throughAll' ? end : 'blind');
            setTwoSided(Boolean(p.twoSided));
            setUpToFaceRef(p.upToFace as TopologyRef | undefined);
            setUpToBody(typeof p.upToBody === 'string' ? p.upToBody : '');
            setExtrudeDraftAngle(p.angle !== undefined ? String(p.angle) : '');
        }
        if (isRevolve) {
            setAngle(p.angle !== undefined ? String(p.angle) : '90');
            setAxis((p.axis as 'x' | 'y' | 'z') ?? 'z');
            const revolveEditEnd = p.end as string | undefined;
            setRevolveEnd(
                revolveEditEnd === 'upToFirst' ||
                    revolveEditEnd === 'upToLast' ||
                    revolveEditEnd === 'upToFace' ||
                    revolveEditEnd === 'throughAll'
                    ? revolveEditEnd
                    : 'blind'
            );
            setUpToFaceRef(p.upToFace as TopologyRef | undefined);
            setUpToBody(typeof p.upToBody === 'string' ? p.upToBody : '');
        }
        if (isBoolean) {
            setTargetBody(typeof p.targetBody === 'string' ? p.targetBody : feature.body);
            setToolBodies(Array.isArray(p.toolBodies) ? (p.toolBodies as string[]) : []);
            setKeepTools(Boolean(p.keepTools));
        }
        if (isDressUp) {
            const pickedRefs = (p.edges as TopologyRef[] | undefined) ?? (p.faces as TopologyRef[] | undefined) ?? [];
            setRefs(pickedRefs);
            if (type === 'fillet') {
                setFilletRadius(p.radius !== undefined ? String(p.radius) : '1');
            }
            if (type === 'chamfer') {
                if (Array.isArray(p.distances)) {
                    setChamferMode('twoDistance');
                    setChamferDistance(String((p.distances as number[])[0] ?? 1));
                    setChamferDistance2(String((p.distances as number[])[1] ?? 1));
                } else if (p.angle !== undefined) {
                    setChamferMode('distanceAngle');
                    setChamferDistance(p.distance !== undefined ? String(p.distance) : '1');
                    setChamferAngle(String(p.angle));
                } else {
                    setChamferMode('symmetric');
                    setChamferDistance(p.distance !== undefined ? String(p.distance) : '1');
                }
            }
            if (type === 'draft') {
                setDraftAngle(p.angle !== undefined ? String(p.angle) : '5');
                const dir = p.pullDirection as [number, number, number] | undefined;
                setPullDirection(dir !== undefined ? [String(dir[0]), String(dir[1]), String(dir[2])] : ['0', '0', '1']);
                setNeutralPlaneRef(p.neutralPlane as TopologyRef | undefined);
                setNeutralPlanePicking(false);
            }
            if (type === 'shell') {
                const faces = (p.faces as TopologyRef[] | undefined) ?? [];
                setShellAllFaces(faces.length === 0);
                setShellThickness(p.thickness !== undefined ? String(p.thickness) : '1');
            }
        }
        if (isPattern || isHole) {
            if (isPattern) {
                setPatternSource(typeof p.source === 'string' ? p.source : '');
                setPatternScale(p.scale !== undefined ? String(p.scale) : '1');
            }
            if (type === 'linearPattern') {
                setPatternCount(p.count !== undefined ? String(p.count) : '2');
                setPatternSpacing(p.spacing !== undefined ? String(p.spacing) : '1');
                if (typeof p.axisDatumId === 'string') {
                    setLinearAxisDatumId(p.axisDatumId);
                } else {
                    setPatternAxis((p.axis as 'x' | 'y' | 'z') ?? 'z');
                    setLinearAxisDatumId('');
                }
            }
            if (type === 'circularPattern') {
                setPatternCount(p.count !== undefined ? String(p.count) : '2');
                setPatternAngle(p.angle !== undefined ? String(p.angle) : '360');
                if (typeof p.axisDatumId === 'string') {
                    setPatternAxisDatumId(p.axisDatumId);
                } else {
                    setPatternAxis((p.axis as 'x' | 'y' | 'z') ?? 'z');
                    setPatternAxisDatumId('');
                }
            }
            if (type === 'mirror') {
                if (typeof p.planeDatumId === 'string') {
                    setMirrorPlaneDatumId(p.planeDatumId);
                } else {
                    setMirrorPlane((p.plane as 'XY' | 'YZ' | 'XZ') ?? 'XY');
                    setMirrorPlaneDatumId('');
                }
            }
        }
        if (isLattice) {
            setPatternSource(typeof p.source === 'string' ? p.source : '');
            setPatternScale(p.scale !== undefined ? String(p.scale) : '1');
            setLatticeType(p.latticeType === 'hexagonal' ? 'hexagonal' : 'rectangular');
            setLatticePitch(p.pitch !== undefined ? String(p.pitch) : '10');
            setLatticePitchY(p.pitchY !== undefined ? String(p.pitchY) : '');
            if (typeof p.rings === 'number') {
                setLatticeExtents('rings');
                setLatticeRings(String(p.rings));
            } else {
                setLatticeExtents('grid');
                setLatticeRows(p.rows !== undefined ? String(p.rows) : '2');
                setLatticeCols(p.cols !== undefined ? String(p.cols) : '2');
            }
            setLatticeOrientation(p.orientation === 'flatTop' ? 'flatTop' : 'pointyTop');
            setLatticeDatumId(typeof p.datumId === 'string' ? p.datumId : '');
            const origin = p.origin as [number, number] | undefined;
            setLatticeOriginX(origin !== undefined ? String(origin[0]) : '0');
            setLatticeOriginY(origin !== undefined ? String(origin[1]) : '0');
            setLatticeLabelPrefix(typeof p.labelPrefix === 'string' ? p.labelPrefix : '');
        }
        if (isHole) {
            setHoleFaceRef(p.face as TopologyRef | undefined);
            setHoleCenterUv(p.center as [number, number] | undefined);
            setHoleDiameter(p.diameter !== undefined ? String(p.diameter) : '1');
            setHoleDepth(p.depth !== undefined ? String(p.depth) : '');
            if (p.counterboreDiameter !== undefined || p.counterboreDepth !== undefined) {
                setHoleType('counterbore');
                setHoleCounterboreDiameter(String(p.counterboreDiameter ?? 1.5));
                setHoleCounterboreDepth(String(p.counterboreDepth ?? 0.5));
            } else if (p.countersinkDiameter !== undefined || p.countersinkAngle !== undefined) {
                setHoleType('countersink');
                setHoleCountersinkDiameter(String(p.countersinkDiameter ?? 1.5));
                setHoleCountersinkAngle(String(p.countersinkAngle ?? 82));
            } else if (p.counterdrillDiameter !== undefined || p.counterdrillDepth !== undefined) {
                setHoleType('counterdrill');
                setHoleCounterdrillDiameter(String(p.counterdrillDiameter ?? 1.5));
                setHoleCounterdrillDepth(String(p.counterdrillDepth ?? 0.5));
            } else {
                setHoleType('simple');
            }
            setHoleTaperAngle(p.taperAngle !== undefined ? String(p.taperAngle) : '');
            setHoleDrillPointAngle(p.drillPointAngle !== undefined ? String(p.drillPointAngle) : '');
            setHoleThread(p.thread === 'modeled' ? 'modeled' : p.thread === 'cosmetic' ? 'cosmetic' : 'none');
            const additional = Array.isArray(p.additionalCenters) ? (p.additionalCenters as Array<[number, number]>) : [];
            setHoleAdditionalCenters(additional.map((uv) => [String(uv[0] ?? ''), String(uv[1] ?? '')] as [string, string]));
        }
        if (isCurveSweep) {
            setPathCurveId(typeof p.pathCurveId === 'string' ? p.pathCurveId : '');
            setSweepOrientation(p.orientation === 'fixedBinormal' ? 'fixedBinormal' : 'frenet');
            const binormal = p.binormal as [number, number, number] | undefined;
            setSweepBinormal(binormal !== undefined ? [String(binormal[0]), String(binormal[1]), String(binormal[2])] : ['0', '0', '1']);
            setPipeRadius(p.radius !== undefined ? String(p.radius) : '1');
            setSweepSubtractive(p.subtractive === true);
        }
        if (isCoilSweep) {
            const draft = coilSweepDraftFromParams(p);
            setPathCurveId(draft.pathCurveId);
            setCoilWidth(draft.width);
            setCoilHeight(draft.height);
            setCoilTiltDeg(draft.tiltDeg);
            setCoilTwistDeg(draft.twistDeg);
            setCoilStations(draft.stations);
        }
        if (isLoft) {
            const draft = loftDraftFromParams(p);
            setLoftSections([...draft.sectionSketchIds]);
            setLoftRuled(draft.ruled);
            setLoftSubtractive(p.subtractive === true);
        }
        if (isHelicalSweep) {
            const draft = helicalSweepDraftFromParams(p);
            setHelixAxis(draft.axis);
            setHelixStartRadius(draft.startRadius);
            setHelixPitch(draft.pitch);
            setHelixTurns(draft.turns);
            setHelixLeftHanded(draft.leftHanded);
            setHelixOrientation(draft.orientation);
            setHelixBinormal([draft.binormal[0], draft.binormal[1], draft.binormal[2]]);
            setHelixSubtractive(p.subtractive === true);
        }
        if (isPrimitive) {
            const shape = p.shape as string | undefined;
            setPrimitiveShape(shape === 'cylinder' || shape === 'sphere' || shape === 'cone' || shape === 'torus' ? shape : 'box');
            const dims = Array.isArray(p.dimensions) ? (p.dimensions as unknown[]) : [];
            setPrimitiveDims([
                dims[0] !== undefined ? String(dims[0]) : '1',
                dims[1] !== undefined ? String(dims[1]) : '1',
                dims[2] !== undefined ? String(dims[2]) : '1'
            ]);
            setPrimitiveDatumId(typeof p.datumId === 'string' ? p.datumId : '');
            setPrimitiveSubtractive(p.subtractive === true);
        }
        if (isMultiTransform) {
            setMultiFirst(typeof p.first === 'string' ? p.first : '');
            setMultiSecond(typeof p.second === 'string' ? p.second : '');
        }
        if (isDefeature) {
            setRefs(Array.isArray(p.faces) ? (p.faces as TopologyRef[]) : []);
        }
        if (isTranslate) {
            const vector = p.vector as [number, number, number] | undefined;
            setTranslateVector(vector !== undefined ? [String(vector[0]), String(vector[1]), String(vector[2])] : ['0', '0', '0']);
        }
        setError(undefined);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.editFeature]);

    // Hole wizard inputs shared by the submit path and the ghosted preview so
    // the two never drift apart (validation itself lives in the helper below).
    // Like `curves`/`sketches` above it is derived per render; the preview
    // effect lists the raw hole fields as deps.
    const holeInputs: HoleDialogInputs = {
        face: holeFaceRef,
        center: holeCenterUv,
        diameterText: holeDiameter,
        depthText: holeDepth,
        holeType,
        counterboreDiameterText: holeCounterboreDiameter,
        counterboreDepthText: holeCounterboreDepth,
        countersinkDiameterText: holeCountersinkDiameter,
        countersinkAngleText: holeCountersinkAngle,
        counterdrillDiameterText: holeCounterdrillDiameter,
        counterdrillDepthText: holeCounterdrillDepth,
        taperAngleText: holeTaperAngle,
        drillPointAngleText: holeDrillPointAngle,
        thread: holeThread,
        additionalCenterTexts: holeAdditionalCenters
    };

    // Ghosted preview: a valid draft is debounced into a preview request the
    // widget builds through the normal geometry-service path; any invalid or
    // disabled state clears the preview.
    // Surface the viewport's preview-build outcome in-dialog (timeout vs
    // build failure vs missing reference); the ghost still clears.
    React.useEffect(() => {
        return subscribeFeaturePreviewResults((result) => {
            setPreviewFailure(
                result.ok || result.kind === undefined || result.message === undefined
                    ? undefined
                    : featurePreviewFailureText(result.kind, result.message)
            );
        });
    }, []);

    React.useEffect(() => {
        if (!previewEnabled || props.onPreviewChange === undefined) {
            setPreviewFailure(undefined);
            props.onPreviewChange?.(undefined);
            return;
        }
        let request: FeaturePreviewRequest | undefined;
        let invalidReason: string | undefined;
        if (isCurveSweep) {
            // Subtractive sweep/pipe drafts need the live target body: no
            // preview, hint text in the dialog (same convention as helix).
            if (!sweepSubtractive) {
                const validation = validateSweepPipeDraft(
                    {
                        type: isPipe ? 'pipe' : 'sweep',
                        pathCurveId,
                        orientation: sweepOrientation,
                        binormal: sweepBinormal,
                        radius: pipeRadius
                    },
                    curves
                );
                if (validation.ok) {
                    request = { type: isPipe ? 'pipe' : 'sweep', sketchId: props.sketchId, params: validation.params };
                } else {
                    invalidReason = validation.error;
                }
            }
        } else if (isLoft) {
            // Subtractive loft drafts need the live target body: no preview,
            // hint text in the dialog (same convention as helix).
            if (!loftSubtractive) {
                const validation = validateLoftDraft({ sectionSketchIds: loftSections, ruled: loftRuled }, sketches);
                if (validation.ok) {
                    request = { type: 'loft', params: validation.params };
                } else {
                    invalidReason = validation.error;
                }
            }
        } else if (isCoilSweep) {
            // Coil sweeps preview standalone on the preview body through the
            // closure mini-document (path curve pulled in directly).
            const validation = validateCoilSweepDraft(
                {
                    pathCurveId,
                    width: coilWidth,
                    height: coilHeight,
                    tiltDeg: coilTiltDeg,
                    twistDeg: coilTwistDeg,
                    stations: coilStations
                },
                curves
            );
            if (validation.ok) {
                request = { type: 'coilSweep', params: validation.params };
            } else {
                invalidReason = validation.error;
            }
        } else if (isHelicalSweep) {
            // Subtractive helix drafts need the live target body: no preview,
            // hint text in the dialog (same convention as non-blind ends).
            if (!helixSubtractive) {
                const validation = validateHelicalSweepDraft({
                    axis: helixAxis,
                    startRadius: helixStartRadius,
                    pitch: helixPitch,
                    turns: helixTurns,
                    leftHanded: helixLeftHanded,
                    orientation: helixOrientation,
                    binormal: helixBinormal
                });
                if (validation.ok) {
                    request = { type: 'helicalSweep', sketchId: props.sketchId, params: validation.params };
                } else {
                    invalidReason = validation.error;
                }
            }
        } else if (isPocket) {
            // Non-blind ends and up-to-body drafts are intentionally
            // un-previewable: they need the live body state no mini-document
            // can resolve, so the dialog surfaces hint text instead.
            if (extrudeEnd === 'blind' && upToBody === '') {
                const validation = validateExtrudeDraft({
                    type: 'pocket',
                    length,
                    axis,
                    symmetric,
                    twoSided,
                    end: extrudeEnd
                });
                if (validation.ok) {
                    // The shared extrude validator carries no draft angle; a
                    // valid entered angle rides along on the preview params
                    // (the builder tapers the ghost identically).
                    const draftText = extrudeDraftAngle.trim();
                    const draftValue = draftText === '' ? 0 : Number(draftText);
                    if (!Number.isFinite(draftValue) || draftValue <= -90 || draftValue >= 90) {
                        invalidReason = 'Draft angle must be in (-90, 90) degrees.';
                    } else {
                        // Subtractive drafts preview against their target body (the
                        // builder retargets onto it); additive pads preview standalone.
                        const previewBodyId = bodyId !== NEW_BODY_SENTINEL ? bodyId : undefined;
                        request = {
                            type: 'pocket',
                            sketchId: props.sketchId,
                            params: draftValue !== 0 ? { ...validation.params, angle: draftValue } : validation.params,
                            ...(previewBodyId !== undefined ? { bodyId: previewBodyId } : {})
                        };
                    }
                }
            }
        } else if (isRevolve) {
            // Through-all ends need the live body state: no preview, hint
            // text in the dialog (same convention as non-blind extrude ends).
            if (revolveEnd === 'blind') {
                const validation = validateRevolveDraft({ angle, axis });
                if (validation.ok) {
                    const previewBodyId = type === 'groove' && bodyId !== NEW_BODY_SENTINEL ? bodyId : undefined;
                    request = {
                        type: type === 'groove' ? 'groove' : 'revolve',
                        sketchId: props.sketchId,
                        params: validation.params,
                        ...(previewBodyId !== undefined ? { bodyId: previewBodyId } : {})
                    };
                } else {
                    invalidReason = validation.error;
                }
            }
        } else if (isPrimitive) {
            // Subtractive primitives cut the live target body: no preview,
            // hint text in the dialog (same convention as non-blind ends).
            if (!primitiveSubtractive) {
                const validation = validatePrimitiveDraft(
                    { shape: primitiveShape, dimensions: primitiveDims, datumId: primitiveDatumId },
                    doc?.datums
                );
                if (validation.ok) {
                    request = { type: 'primitive', params: validation.params };
                } else {
                    invalidReason = validation.error;
                }
            }
        } else if (isDressUp) {
            // Dress-up refs resolve against the target body's history inside
            // the preview build; the refs themselves pass through opaquely.
            if (dressUpBodyId !== '') {
                if (type === 'fillet') {
                    const result = validateFilletDialogInputs(filletRadius, refs);
                    if (result.ok) {
                        request = { type: 'fillet', params: result.params, bodyId: dressUpBodyId };
                    } else {
                        invalidReason = result.error;
                    }
                } else if (type === 'chamfer') {
                    const result = validateChamferDialogInputs(chamferMode, chamferDistance, chamferDistance2, chamferAngle, refs);
                    if (result.ok) {
                        request = { type: 'chamfer', params: result.params, bodyId: dressUpBodyId };
                    } else {
                        invalidReason = result.error;
                    }
                } else if (type === 'draft') {
                    const result = validateDraftDialogInputs(draftAngle, pullDirection, refs, neutralPlaneRef);
                    if (result.ok) {
                        request = { type: 'draft', params: result.params, bodyId: dressUpBodyId };
                    } else {
                        invalidReason = result.error;
                    }
                } else if (type === 'shell') {
                    const result = validateShellDialogInputs(shellThickness, refs, shellAllFaces);
                    if (result.ok) {
                        request = { type: 'shell', params: result.params, bodyId: dressUpBodyId };
                    } else {
                        invalidReason = result.error;
                    }
                }
            }
        } else if (isHole) {
            if (holeBodyId !== '') {
                const result = validateHoleDialogInputs(holeInputs);
                if (result.ok) {
                    request = { type: 'hole', params: result.params, bodyId: holeBodyId };
                } else {
                    invalidReason = result.error;
                }
            }
        } else if (isBoolean) {
            const result = validateBooleanDialogInputs(targetBody, toolBodies);
            if (result.ok) {
                const booleanType = type === 'booleanCut' ? 'booleanCut' : type === 'booleanCommon' ? 'booleanCommon' : 'booleanFuse';
                request = { type: booleanType, params: { ...result.params, keepTools } };
            } else {
                invalidReason = result.error;
            }
        } else if (isTranslate) {
            // The ghost path reuses the target body's full feature chain via
            // the request body id; the same-body retarget for translate
            // drafts lives in buildFeaturePreviewDocument (sweep-pipe.ts).
            if (dressUpBodyId !== '') {
                const result = validateTranslateDialogInputs(translateVector, dressUpBodyId, doc?.bodies ?? []);
                if (result.ok) {
                    request = { type: 'translate', params: result.params, bodyId: dressUpBodyId };
                } else {
                    invalidReason = result.error;
                }
            }
        } else if (isLattice) {
            // The ghost path reuses the pattern-source closure: the target
            // body's full feature chain (including the lattice source) is
            // pulled into the mini-document via the request body id, and the
            // same-body retarget for lattice drafts lives in
            // buildFeaturePreviewDocument (sweep-pipe.ts).
            const validation = validateLatticeDialogInputs(
                {
                    source: patternSource,
                    latticeType,
                    extents: latticeExtents,
                    rowsText: latticeRows,
                    colsText: latticeCols,
                    ringsText: latticeRings,
                    pitchText: latticePitch,
                    pitchYText: latticePitchY,
                    orientation: latticeOrientation,
                    datumId: latticeDatumId,
                    originXText: latticeOriginX,
                    originYText: latticeOriginY,
                    labelPrefix: latticeLabelPrefix,
                    scaleText: patternScale
                },
                doc
            );
            if (validation.ok) {
                const previewBodyId = bodyId !== NEW_BODY_SENTINEL ? bodyId : undefined;
                request = {
                    type: 'lattice' as FeaturePreviewRequest['type'],
                    params: validation.params as FeaturePreviewRequest['params'],
                    ...(previewBodyId !== undefined ? { bodyId: previewBodyId } : {})
                };
            }
        }
        if (request === undefined) {
            // Invalid drafts name their reason in-dialog; intentionally
            // un-previewable shapes (non-blind ends, subtractive helix/…)
            // already carry hint text beside their Preview control.
            setPreviewFailure(invalidReason !== undefined ? `Preview unavailable: ${invalidReason}` : undefined);
            props.onPreviewChange?.(undefined);
            return;
        }
        setPreviewFailure(undefined);
        const timer = setTimeout(() => {
            props.onPreviewChange?.(request);
        }, 300);
        return () => clearTimeout(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        previewEnabled,
        pathCurveId,
        sweepOrientation,
        sweepBinormal,
        pipeRadius,
        sweepSubtractive,
        loftSections,
        loftRuled,
        loftSubtractive,
        helixAxis,
        helixStartRadius,
        helixPitch,
        helixTurns,
        helixLeftHanded,
        helixOrientation,
        helixBinormal,
        helixSubtractive,
        coilWidth,
        coilHeight,
        coilTiltDeg,
        coilTwistDeg,
        coilStations,
        length,
        axis,
        symmetric,
        twoSided,
        extrudeEnd,
        extrudeDraftAngle,
        upToBody,
        bodyId,
        angle,
        revolveEnd,
        primitiveShape,
        primitiveDims,
        primitiveDatumId,
        primitiveSubtractive,
        dressUpBodyId,
        refs,
        filletRadius,
        chamferMode,
        chamferDistance,
        chamferDistance2,
        chamferAngle,
        draftAngle,
        pullDirection,
        neutralPlaneRef,
        shellThickness,
        shellAllFaces,
        holeBodyId,
        holeFaceRef,
        holeCenterUv,
        holeDiameter,
        holeDepth,
        holeType,
        holeCounterboreDiameter,
        holeCounterboreDepth,
        holeCountersinkDiameter,
        holeCountersinkAngle,
        holeCounterdrillDiameter,
        holeCounterdrillDepth,
        holeTaperAngle,
        holeDrillPointAngle,
        holeThread,
        holeAdditionalCenters,
        targetBody,
        toolBodies,
        keepTools,
        translateVector,
        patternSource,
        patternScale,
        latticeType,
        latticePitch,
        latticePitchY,
        latticeExtents,
        latticeRows,
        latticeCols,
        latticeRings,
        latticeOrientation,
        latticeDatumId,
        latticeOriginX,
        latticeOriginY,
        latticeLabelPrefix,
        props.sketchId,
        type
    ]);

    React.useEffect(() => {
        return () => props.onPreviewChange?.(undefined);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const addRef = React.useCallback((ref: TopologyRef) => {
        setRefs((prev) => [...prev, ref]);
    }, []);

    const setPrimitiveDim = React.useCallback((index: number, value: string) => {
        setPrimitiveDims((prev) => {
            const next: [string, string, string] = [prev[0], prev[1], prev[2]];
            if (index === 0) {
                next[0] = value;
            } else if (index === 1) {
                next[1] = value;
            } else {
                next[2] = value;
            }
            return next;
        });
    }, []);

    const primitiveDimLabels =
        primitiveShape === 'box'
            ? ['dx', 'dy', 'dz']
            : primitiveShape === 'sphere'
              ? ['Radius']
              : primitiveShape === 'torus'
                ? ['Major radius R', 'Minor radius r']
                : ['Radius', 'Height'];

    const selecting = type === 'fillet' || type === 'chamfer' ? 'edge' : 'face';
    const isPicking =
        props.dressUpPickMode !== undefined && props.dressUpPickMode.type === type && props.dressUpPickMode.selecting === selecting;

    // The dress-up face channel is shared between the draft faces list and the
    // neutral-plane slot; a pick that ends anywhere (viewport pick or
    // Escape-cancel) releases the neutral-plane slot.
    React.useEffect(() => {
        if (!isPicking) {
            setNeutralPlanePicking(false);
        }
    }, [isPicking]);

    const finish = (params: Record<string, unknown>): void => {
        if (props.editFeature !== undefined && props.onEditFeature !== undefined) {
            const { bodyId: _bodyId, label: _label, ...featureParams } = params;
            void _bodyId;
            void _label;
            props.onEditFeature(props.editFeature.id, featureParams as FeatureParams);
        } else {
            props.onConfirm(type, params as FeatureParams);
        }
    };

    const submit = (): void => {
        // Primitives sit on a datum, multiTransforms on pattern sources,
        // defeatures on picked faces, translates on an existing body, and
        // lattices on a source feature — none of them consume the selected sketch.
        if (
            props.editFeature === undefined &&
            !isBoolean &&
            !isDressUp &&
            !isPipe &&
            !isLoft &&
            !isCoilSweep &&
            !isPrimitive &&
            !isMultiTransform &&
            !isDefeature &&
            !isTranslate &&
            !isLattice &&
            props.sketchId === undefined
        ) {
            setError('No sketch is selected.');
            return;
        }
        if (isBoolean) {
            const result = validateBooleanDialogInputs(targetBody, toolBodies);
            if (!result.ok) {
                setError(result.error);
                return;
            }
            finish({ targetBody: result.params.targetBody, toolBodies: result.params.toolBodies, keepTools });
            return;
        }
        if (isDressUp) {
            if (!dressUpBodyId) {
                setError('Select a target body.');
                return;
            }
            const params: Record<string, unknown> = { bodyId: dressUpBodyId, label };
            if (type === 'fillet') {
                const result = validateFilletDialogInputs(filletRadius, refs);
                if (!result.ok) {
                    setError(result.error);
                    return;
                }
                params.edges = result.params.edges;
                params.radius = result.params.radius;
            } else if (type === 'chamfer') {
                const result = validateChamferDialogInputs(chamferMode, chamferDistance, chamferDistance2, chamferAngle, refs);
                if (!result.ok) {
                    setError(result.error);
                    return;
                }
                params.edges = result.params.edges;
                if (result.params.distance !== undefined) {
                    params.distance = result.params.distance;
                }
                if (result.params.distances !== undefined) {
                    params.distances = result.params.distances;
                }
                if (result.params.angle !== undefined) {
                    params.angle = result.params.angle;
                }
            } else if (type === 'draft') {
                const result = validateDraftDialogInputs(draftAngle, pullDirection, refs, neutralPlaneRef);
                if (!result.ok) {
                    setError(result.error);
                    return;
                }
                params.faces = result.params.faces;
                params.angle = result.params.angle;
                params.pullDirection = result.params.pullDirection;
                // Optional neutral plane; omitted when unpicked.
                if (result.params.neutralPlane !== undefined) {
                    params.neutralPlane = result.params.neutralPlane;
                }
            } else if (type === 'shell') {
                const result = validateShellDialogInputs(shellThickness, refs, shellAllFaces);
                if (!result.ok) {
                    setError(result.error);
                    return;
                }
                params.faces = result.params.faces;
                params.thickness = result.params.thickness;
            }
            finish(params);
            return;
        }
        if (isPattern) {
            if (!patternSource) {
                setError('Select a source feature.');
                return;
            }
            const count = Number(patternCount);
            if (!Number.isInteger(count) || count < 1) {
                setError('Count must be a positive integer.');
                return;
            }
            const params: Record<string, unknown> = { source: patternSource, bodyId, label };
            // Per-instance scale about each instance's bbox center.
            const scaleText = patternScale.trim();
            if (scaleText !== '') {
                const scale = Number(scaleText);
                if (!Number.isFinite(scale) || scale <= 0) {
                    setError('Scale must be a positive finite number.');
                    return;
                }
                // 1 (the default) is today's behavior exactly — omit it.
                if (scale !== 1) {
                    params.scale = scale;
                }
            }
            if (type === 'linearPattern') {
                const spacing = Number(patternSpacing);
                if (!Number.isFinite(spacing) || spacing === 0) {
                    setError('Spacing must be a non-zero finite number.');
                    return;
                }
                params.count = count;
                params.spacing = spacing;
                // Datum axis mirrors the circular-pattern contract: the two
                // are mutually exclusive, blank means the coordinate axis.
                if (linearAxisDatumId) {
                    params.axisDatumId = linearAxisDatumId;
                } else {
                    params.axis = patternAxis;
                }
            } else if (type === 'circularPattern') {
                const angle = Number(patternAngle);
                if (!Number.isFinite(angle) || angle <= 0 || angle > 360) {
                    setError('Angle must be in (0, 360] degrees.');
                    return;
                }
                params.count = count;
                params.angle = angle;
                if (patternAxisDatumId) {
                    params.axisDatumId = patternAxisDatumId;
                } else {
                    params.axis = patternAxis;
                }
            } else {
                // mirror
                if (mirrorPlaneDatumId) {
                    params.planeDatumId = mirrorPlaneDatumId;
                } else {
                    params.plane = mirrorPlane;
                }
            }
            finish(params);
            return;
        }
        if (isLattice) {
            const result = validateLatticeDialogInputs(
                {
                    source: patternSource,
                    latticeType,
                    extents: latticeExtents,
                    rowsText: latticeRows,
                    colsText: latticeCols,
                    ringsText: latticeRings,
                    pitchText: latticePitch,
                    pitchYText: latticePitchY,
                    orientation: latticeOrientation,
                    datumId: latticeDatumId,
                    originXText: latticeOriginX,
                    originYText: latticeOriginY,
                    labelPrefix: latticeLabelPrefix,
                    scaleText: patternScale
                },
                doc
            );
            if (!result.ok) {
                setError(result.error);
                return;
            }
            finish({ ...result.params, bodyId, label });
            return;
        }
        if (isHole) {
            if (!holeBodyId) {
                setError('Select a target body.');
                return;
            }
            const holeResult = validateHoleDialogInputs(holeInputs);
            if (!holeResult.ok) {
                setError(holeResult.error);
                return;
            }
            // Omitted drill point = flat bottom = today's behavior exactly.
            // Thread presets are none/cosmetic/modeled (modeled gated to
            // simple blind holes in the shared validator above).
            finish({ ...holeResult.params, bodyId: holeBodyId, label });
            return;
        }
        if (isCoilSweep) {
            const result = validateCoilSweepDraft(
                {
                    pathCurveId,
                    width: coilWidth,
                    height: coilHeight,
                    tiltDeg: coilTiltDeg,
                    twistDeg: coilTwistDeg,
                    stations: coilStations
                },
                curves
            );
            if (!result.ok) {
                setError(result.error);
                return;
            }
            const effectiveBodyId = bodyId === NEW_BODY_SENTINEL ? undefined : bodyId;
            finish({ ...result.params, bodyId: effectiveBodyId, label });
            return;
        }
        if (isCurveSweep) {
            const result = validateSweepPipeDraft(
                {
                    type: isPipe ? 'pipe' : 'sweep',
                    pathCurveId,
                    orientation: sweepOrientation,
                    binormal: sweepBinormal,
                    radius: pipeRadius
                },
                curves
            );
            if (!result.ok) {
                setError(result.error);
                return;
            }
            const effectiveBodyId = bodyId === NEW_BODY_SENTINEL ? undefined : bodyId;
            // A subtractive sweep/pipe cuts the target body, so it needs one.
            if (sweepSubtractive && effectiveBodyId === undefined) {
                setError(`A subtractive ${isPipe ? 'pipe' : 'sweep'} needs an existing target body.`);
                return;
            }
            finish({
                ...result.params,
                ...(sweepSubtractive ? { subtractive: true } : {}),
                bodyId: effectiveBodyId,
                label
            });
            return;
        }
        if (isLoft) {
            const result = validateLoftDraft({ sectionSketchIds: loftSections, ruled: loftRuled }, sketches);
            if (!result.ok) {
                setError(result.error);
                return;
            }
            const effectiveBodyId = bodyId === NEW_BODY_SENTINEL ? undefined : bodyId;
            // A subtractive loft cuts the target body, so it needs one.
            if (loftSubtractive && effectiveBodyId === undefined) {
                setError('A subtractive loft needs an existing target body.');
                return;
            }
            finish({
                ...result.params,
                ...(loftSubtractive ? { subtractive: true } : {}),
                bodyId: effectiveBodyId,
                label
            });
            return;
        }
        if (isHelicalSweep) {
            const result = validateHelicalSweepDraft({
                axis: helixAxis,
                startRadius: helixStartRadius,
                pitch: helixPitch,
                turns: helixTurns,
                leftHanded: helixLeftHanded,
                orientation: helixOrientation,
                binormal: helixBinormal
            });
            if (!result.ok) {
                setError(result.error);
                return;
            }
            const effectiveBodyId = bodyId === NEW_BODY_SENTINEL ? undefined : bodyId;
            // A subtractive helix cuts the target body, so it needs one.
            if (helixSubtractive && effectiveBodyId === undefined) {
                setError('A subtractive helical sweep needs an existing target body.');
                return;
            }
            const helixParams: Record<string, unknown> = { ...result.params };
            if (helixSubtractive) {
                helixParams.subtractive = true;
            }
            finish({ ...helixParams, bodyId: effectiveBodyId, label });
            return;
        }
        if (isPrimitive) {
            const arity = primitiveShape === 'box' ? 3 : primitiveShape === 'sphere' ? 1 : 2;
            const dims = primitiveDims.slice(0, arity).map((d) => Number(d));
            if (dims.some((d) => !Number.isFinite(d) || d <= 0)) {
                setError('Dimensions must be positive finite numbers.');
                return;
            }
            const datumId = primitiveDatumId.trim();
            if (datumId !== '' && (doc?.datums ?? []).every((d) => d.id !== datumId)) {
                setError(`Unknown datum '${datumId}'.`);
                return;
            }
            const effectiveBodyId = bodyId === NEW_BODY_SENTINEL ? undefined : bodyId;
            const params: Record<string, unknown> = {
                shape: primitiveShape,
                dimensions: dims,
                bodyId: effectiveBodyId,
                label
            };
            // Omitted datumId = datum-xy default.
            if (datumId !== '') {
                params.datumId = datumId;
            }
            // A subtractive primitive cuts the target body, so it needs one.
            if (primitiveSubtractive) {
                if (effectiveBodyId === undefined) {
                    setError('A subtractive primitive needs an existing target body.');
                    return;
                }
                params.subtractive = true;
            }
            finish(params);
            return;
        }
        if (isMultiTransform) {
            if (multiFirst === '' || multiSecond === '') {
                setError('Select two source pattern features.');
                return;
            }
            if (multiFirst === multiSecond) {
                setError('The two multiTransform sources must be different features.');
                return;
            }
            const features = doc?.features ?? [];
            const first = features.find((f) => f.id === multiFirst);
            const second = features.find((f) => f.id === multiSecond);
            if (first === undefined || second === undefined) {
                setError('Select two source pattern features.');
                return;
            }
            if (first.body !== second.body) {
                setError('Both multiTransform sources must be on the same body.');
                return;
            }
            if (features.indexOf(first) > features.indexOf(second)) {
                setError('The first source must come earlier in document order than the second.');
                return;
            }
            const effectiveBodyId = bodyId === NEW_BODY_SENTINEL ? undefined : bodyId;
            if (effectiveBodyId !== undefined && effectiveBodyId !== first.body) {
                setError('The multiTransform body must match the body of its sources.');
                return;
            }
            finish({ first: multiFirst, second: multiSecond, bodyId: effectiveBodyId ?? first.body, label });
            return;
        }
        if (isDefeature) {
            if (!dressUpBodyId) {
                setError('Select a target body.');
                return;
            }
            if (refs.length === 0) {
                setError('Select at least one face for Defeature.');
                return;
            }
            finish({ faces: refs, bodyId: dressUpBodyId, label });
            return;
        }
        if (isTranslate) {
            const result = validateTranslateDialogInputs(translateVector, dressUpBodyId, doc?.bodies ?? []);
            if (!result.ok) {
                setError(result.error);
                return;
            }
            finish({ vector: result.params.vector, bodyId: dressUpBodyId, label });
            return;
        }
        if (isPocket) {
            // Length is required iff blind; symmetric/twoSided split
            // it equally both ways and are blind-only.
            if (extrudeEnd !== 'blind' && symmetric) {
                setError('Symmetric is only valid with a blind end.');
                return;
            }
            if (extrudeEnd !== 'blind' && twoSided) {
                setError('Two-sided is only valid with a blind end.');
                return;
            }
            const effectiveBodyId = bodyId === NEW_BODY_SENTINEL ? undefined : bodyId;
            const params: Record<string, unknown> = { axis, symmetric, bodyId: effectiveBodyId, label };
            if (extrudeEnd !== 'blind') {
                params.end = extrudeEnd;
            } else {
                const value = Number(length);
                if (!Number.isFinite(value) || value <= 0) {
                    setError('Length must be a positive number.');
                    return;
                }
                params.length = value;
            }
            if (twoSided) {
                params.twoSided = true;
            }
            // Optional up-to-body limit (blank = none); the backend resolves
            // the named body against the live document. Mutually exclusive
            // with the Up to Face end per the schema contract.
            if (upToBody !== '') {
                if (extrudeEnd === 'upToFace') {
                    setError('Up-to body and Up to Face are mutually exclusive.');
                    return;
                }
                params.upToBody = upToBody;
            }
            if (extrudeEnd === 'upToFace') {
                if (upToFaceRef === undefined) {
                    setError('Pick a face in the viewport for Up to Face.');
                    return;
                }
                params.upToFace = upToFaceRef;
            }
            // Draft (taper) angle: blank/0 = straight walls (omitted, today's
            // behavior exactly); positive shrinks, negative expands.
            const draftText = extrudeDraftAngle.trim();
            if (draftText !== '') {
                const draftValue = Number(draftText);
                if (!Number.isFinite(draftValue) || draftValue <= -90 || draftValue >= 90) {
                    setError('Draft angle must be in (-90, 90) degrees.');
                    return;
                }
                if (draftValue !== 0) {
                    params.angle = draftValue;
                }
            }
            finish(params);
        } else if (isRevolve) {
            const value = Number(angle);
            if (!Number.isFinite(value) || value <= 0 || value > 360) {
                setError('Angle must be in (0, 360].');
                return;
            }
            const effectiveBodyId = bodyId === NEW_BODY_SENTINEL ? undefined : bodyId;
            // Blind stays omitted (today's behavior exactly); throughAll
            // spans the body like the pad end of the same name, and the UpTo
            // ends measure the profile slab along the sketch-plane normal
            // against the named face/body (pad/pocket machinery).
            const revolveParams: Record<string, unknown> = { axis, angle: value, bodyId: effectiveBodyId, label };
            if (revolveEnd !== 'blind') {
                revolveParams.end = revolveEnd;
            }
            if (upToBody !== '') {
                if (revolveEnd === 'upToFace') {
                    setError('Up-to body and Up to Face are mutually exclusive.');
                    return;
                }
                if (revolveEnd !== 'upToFirst' && revolveEnd !== 'upToLast') {
                    setError("Up-to body requires an 'Up to first' or 'Up to last' end.");
                    return;
                }
                revolveParams.upToBody = upToBody;
            }
            if (revolveEnd === 'upToFace') {
                if (upToFaceRef === undefined) {
                    setError('Pick a face in the viewport for Up to Face.');
                    return;
                }
                revolveParams.upToFace = upToFaceRef;
            }
            finish(revolveParams);
        }
    };

    const bodySelector = (
        <NukeFormRow label="Body" className="cad-feature-dialog-row">
            <NukeSelect
                ariaLabel="Body"
                value={bodyId}
                options={[
                    ...(type === 'revolve' ||
                    type === 'sweep' ||
                    type === 'pipe' ||
                    type === 'loft' ||
                    type === 'helicalSweep' ||
                    isCoilSweep ||
                    isPrimitive
                        ? [{ value: NEW_BODY_SENTINEL, label: 'New body' }]
                        : []),
                    ...bodies.map((b) => ({ value: b.id, label: b.name }))
                ]}
                onChange={(value) => setBodyId(value)}
            />
        </NukeFormRow>
    );

    const dressUpBodySelector = (
        <div className="cad-feature-dialog-row">
            Body
            <NukeSelect
                ariaLabel="Body"
                value={dressUpBodyId}
                options={bodies.map((b) => ({ value: b.id, label: b.name }))}
                onChange={(value) => setDressUpBodyId(value)}
            />
        </div>
    );

    const labelInput = (
        <NukeFormRow label="Label" className="cad-feature-dialog-row">
            <input type="text" value={label} onChange={(e) => setLabel(e.target.value)} />
        </NukeFormRow>
    );

    const booleanBodySelectors = (
        <>
            <div className="cad-feature-dialog-row">
                Target body
                <NukeSelect
                    ariaLabel="Target body"
                    value={targetBody}
                    options={bodies.map((b) => ({ value: b.id, label: b.name }))}
                    onChange={(value) => {
                        setTargetBody(value);
                        setToolBodies((prev) => prev.filter((id) => id !== value));
                    }}
                />
            </div>
            <label className="cad-feature-dialog-row">
                Tool bodies
                <select
                    multiple
                    value={toolBodies}
                    onChange={(e) => {
                        const options = Array.from(e.target.selectedOptions).map((o) => o.value);
                        setToolBodies(options);
                    }}
                >
                    {bodies
                        .filter((b) => b.id !== targetBody)
                        .map((b) => (
                            <option key={b.id} value={b.id}>
                                {b.name}
                            </option>
                        ))}
                </select>
            </label>
            <div className="cad-feature-dialog-actions">
                <Tooltip content="Click tool bodies in the viewport to toggle them" position="bottom">
                    <button
                        className={`theia-button secondary ${props.booleanToolPickMode === true ? 'active' : ''}`}
                        disabled={bodies.length < 2}
                        onClick={() => {
                            if (props.booleanToolPickMode === true) {
                                props.onBooleanToolPickCancel();
                            } else {
                                props.onStartBooleanToolPick(type, addBooleanToolPick);
                            }
                        }}
                    >
                        <span className="codicon codicon-target" />{' '}
                        {props.booleanToolPickMode === true ? 'Done picking' : 'Pick in viewport'}
                    </button>
                </Tooltip>
            </div>
            <label className="cad-feature-dialog-row check">
                <input type="checkbox" checked={keepTools} onChange={(e) => setKeepTools(e.target.checked)} />
                Keep tool bodies
            </label>
        </>
    );

    const refList = (
        <div className="cad-feature-dialog-row vertical">
            <span className="cad-feature-dialog-label">
                {selecting === 'edge' ? 'Edges' : 'Faces'} ({refs.length})
            </span>
            <div className="cad-feature-dialog-refs">
                {refs.map((ref, index) => (
                    <div key={index} className="cad-feature-dialog-ref-row">
                        <span className="cad-feature-dialog-ref-kind">{ref.kind}</span>
                        <span className="cad-feature-dialog-ref-feature">{ref.featureId}</span>
                        <button className="theia-button secondary" onClick={() => setRefs((prev) => prev.filter((_, i) => i !== index))}>
                            <span className="codicon codicon-close" />
                        </button>
                    </div>
                ))}
            </div>
            {selecting === 'edge' && (
                <Tooltip content="Select every edge tangent to the picked edge">
                    <NukeCheckbox checked={tangentChain} onChange={setTangentChain} ariaLabel="Tangent chain">
                        Tangent chain
                    </NukeCheckbox>
                </Tooltip>
            )}
            <div className="cad-feature-dialog-actions">
                <button
                    className={`theia-button secondary ${isPicking ? 'active' : ''}`}
                    onClick={() => {
                        if (isPicking) {
                            props.onDressUpPickCancel();
                        } else {
                            props.onStartDressUpPick(type, selecting, addRef, selecting === 'edge' ? tangentChain : undefined);
                        }
                    }}
                >
                    <span className="codicon codicon-target" /> {isPicking ? 'Cancel pick' : `Pick ${selecting}`}
                </button>
            </div>
        </div>
    );

    // A viewport pick (dress-up edges/faces, hole placement face, sweep path
    // curve, boolean tool bodies) needs clicks and Escape to reach the viewport, so the dialog drops
    // its modal backdrop while a pick is active.
    const pickActive = isPicking || props.holePickMode === true || props.curvePickMode === true || props.booleanToolPickMode === true;

    // Extrude preview hint: the validator's reason when no preview builds
    // (non-blind ends, or blind ends with invalid numerics).
    const extrudePreviewValidation = isPocket
        ? validateExtrudeDraft({
              type: 'pocket',
              length,
              axis,
              symmetric,
              twoSided,
              end: extrudeEnd
          })
        : undefined;

    // Lattice label preview: the first cells' <prefix>_r<row>c<col> names
    // (odd-r), plus the validator's reason when the draft cannot preview.
    const latticeDraft: LatticeDialogDraft = {
        source: patternSource,
        latticeType,
        extents: latticeExtents,
        rowsText: latticeRows,
        colsText: latticeCols,
        ringsText: latticeRings,
        pitchText: latticePitch,
        pitchYText: latticePitchY,
        orientation: latticeOrientation,
        datumId: latticeDatumId,
        originXText: latticeOriginX,
        originYText: latticeOriginY,
        labelPrefix: latticeLabelPrefix,
        scaleText: patternScale
    };
    const latticePreviewValidation = isLattice ? validateLatticeDialogInputs(latticeDraft, doc) : undefined;
    const latticePreviewPrefix =
        latticeLabelPrefix.trim() !== ''
            ? latticeLabelPrefix.trim()
            : (doc?.bodies.find((b) => b.id === bodyId)?.label ?? sourceFeatures.find((f) => f.id === patternSource)?.name ?? 'cell');
    const latticeLabelPreview = isLattice
        ? latticePreviewCellNames(latticePreviewPrefix, latticeExtents, Number(latticeRows), Number(latticeCols), Number(latticeRings))
        : [];

    // The dialog floats like the sketch chrome: drag by the header, double-click
    // or right-click the header to reset; clamping to the viewport comes free
    // because the backdrop's positioned ancestor is the viewport root.
    const drag = useDraggablePanel({ canDrag: NUKE_DIALOG_HEADER_TARGET, canResetFrom: NUKE_DIALOG_HEADER_TARGET });
    const typeLabel = isCoilSweep ? 'Coil Sweep' : capitalize(type);

    return (
        <NukeDialog
            title={props.editFeature !== undefined ? `Edit ${typeLabel}` : typeLabel}
            onClose={props.onCancel}
            modal={!pickActive}
            closeOnEscape={!pickActive}
            className={drag.position !== undefined ? 'nuke-dialog-dragged' : undefined}
            style={drag.style}
            rootProps={{ ref: drag.panelRef, ...drag.handleProps }}
            footer={
                <>
                    {previewFailure !== undefined && previewEnabled && (
                        <span className="cad-feature-dialog-label" role="status">
                            {previewFailure}
                        </span>
                    )}
                    <button className="theia-button" onClick={submit}>
                        <span className="codicon codicon-check" /> {props.editFeature !== undefined ? 'Save' : 'Create'}
                    </button>
                    <button className="theia-button secondary" onClick={props.onCancel}>
                        <span className="codicon codicon-close" /> Cancel
                    </button>
                </>
            }
        >
            {error !== undefined && <div className="cad-feature-dialog-error">{error}</div>}
            {!isBoolean && !isDressUp && !isHole && !isTranslate && !isDefeature && bodySelector}
            {isDressUp && dressUpBodySelector}
            {isDressUp && type === 'fillet' && (
                <>
                    <label className="cad-feature-dialog-row">
                        Radius
                        <input type="number" value={filletRadius} onChange={(e) => setFilletRadius(e.target.value)} autoFocus />
                    </label>
                    {refList}
                    {props.onPreviewChange !== undefined && (
                        <label className="cad-feature-dialog-row check">
                            <input type="checkbox" checked={previewEnabled} onChange={(e) => setPreviewEnabled(e.target.checked)} />
                            Preview (ghosted build)
                        </label>
                    )}
                </>
            )}
            {isDressUp && type === 'chamfer' && (
                <>
                    <div className="cad-feature-dialog-row">
                        Mode
                        <NukeSelect
                            ariaLabel="Mode"
                            value={chamferMode}
                            options={[
                                { value: 'symmetric', label: 'Symmetric distance' },
                                { value: 'twoDistance', label: 'Two distances' },
                                { value: 'distanceAngle', label: 'Distance + angle' }
                            ]}
                            onChange={(value) => setChamferMode(value as ChamferMode)}
                        />
                    </div>
                    {chamferMode === 'symmetric' && (
                        <label className="cad-feature-dialog-row">
                            Distance
                            <input type="number" value={chamferDistance} onChange={(e) => setChamferDistance(e.target.value)} autoFocus />
                        </label>
                    )}
                    {chamferMode === 'twoDistance' && (
                        <>
                            <label className="cad-feature-dialog-row">
                                Distance 1
                                <input
                                    type="number"
                                    value={chamferDistance}
                                    onChange={(e) => setChamferDistance(e.target.value)}
                                    autoFocus
                                />
                            </label>
                            <label className="cad-feature-dialog-row">
                                Distance 2
                                <input type="number" value={chamferDistance2} onChange={(e) => setChamferDistance2(e.target.value)} />
                            </label>
                        </>
                    )}
                    {chamferMode === 'distanceAngle' && (
                        <>
                            <label className="cad-feature-dialog-row">
                                Distance
                                <input
                                    type="number"
                                    value={chamferDistance}
                                    onChange={(e) => setChamferDistance(e.target.value)}
                                    autoFocus
                                />
                            </label>
                            <label className="cad-feature-dialog-row">
                                Angle (°)
                                <input type="number" value={chamferAngle} onChange={(e) => setChamferAngle(e.target.value)} />
                            </label>
                        </>
                    )}
                    {refList}
                    {props.onPreviewChange !== undefined && (
                        <label className="cad-feature-dialog-row check">
                            <input type="checkbox" checked={previewEnabled} onChange={(e) => setPreviewEnabled(e.target.checked)} />
                            Preview (ghosted build)
                        </label>
                    )}
                </>
            )}
            {isDressUp && type === 'draft' && (
                <>
                    <label className="cad-feature-dialog-row">
                        Angle (°)
                        <input type="number" value={draftAngle} onChange={(e) => setDraftAngle(e.target.value)} autoFocus />
                    </label>
                    <label className="cad-feature-dialog-row">
                        Pull direction X
                        <input
                            type="number"
                            value={pullDirection[0]}
                            onChange={(e) => setPullDirection(([_, y, z]) => [e.target.value, y, z])}
                        />
                    </label>
                    <label className="cad-feature-dialog-row">
                        Pull direction Y
                        <input
                            type="number"
                            value={pullDirection[1]}
                            onChange={(e) => setPullDirection(([x, _, z]) => [x, e.target.value, z])}
                        />
                    </label>
                    <label className="cad-feature-dialog-row">
                        Pull direction Z
                        <input
                            type="number"
                            value={pullDirection[2]}
                            onChange={(e) => setPullDirection(([x, y, _]) => [x, y, e.target.value])}
                        />
                    </label>
                    <div className="cad-feature-dialog-row vertical">
                        <span className="cad-feature-dialog-label">
                            Neutral plane{' '}
                            {neutralPlaneRef !== undefined ? `(${neutralPlaneRef.featureId})` : '(none — pull direction only)'}
                        </span>
                        <div className="cad-feature-dialog-actions">
                            <button
                                className={`theia-button secondary ${isPicking && neutralPlanePicking ? 'active' : ''}`}
                                onClick={() => {
                                    if (isPicking && neutralPlanePicking) {
                                        props.onDressUpPickCancel();
                                    } else {
                                        setNeutralPlanePicking(true);
                                        props.onStartDressUpPick(type, 'face', (ref) => setNeutralPlaneRef(ref));
                                    }
                                }}
                            >
                                <span className="codicon codicon-target" />{' '}
                                {isPicking && neutralPlanePicking ? 'Cancel pick' : 'Pick neutral plane'}
                            </button>
                            {neutralPlaneRef !== undefined && (
                                <button className="theia-button secondary" onClick={() => setNeutralPlaneRef(undefined)}>
                                    <span className="codicon codicon-close" /> Clear
                                </button>
                            )}
                        </div>
                    </div>
                    {refList}
                    {props.onPreviewChange !== undefined && (
                        <label className="cad-feature-dialog-row check">
                            <input type="checkbox" checked={previewEnabled} onChange={(e) => setPreviewEnabled(e.target.checked)} />
                            Preview (ghosted build)
                        </label>
                    )}
                </>
            )}
            {isDressUp && type === 'shell' && (
                <>
                    <label className="cad-feature-dialog-row">
                        Thickness
                        <input type="number" value={shellThickness} onChange={(e) => setShellThickness(e.target.value)} autoFocus />
                    </label>
                    <label className="cad-feature-dialog-row check">
                        <input type="checkbox" checked={shellAllFaces} onChange={(e) => setShellAllFaces(e.target.checked)} />
                        Hollow all faces (closed shell)
                    </label>
                    {!shellAllFaces && refList}
                    {props.onPreviewChange !== undefined && (
                        <label className="cad-feature-dialog-row check">
                            <input type="checkbox" checked={previewEnabled} onChange={(e) => setPreviewEnabled(e.target.checked)} />
                            Preview (ghosted build)
                        </label>
                    )}
                </>
            )}
            {isPocket && (
                <>
                    <NukeSection title="Dimensions">
                        <NukeFormRow
                            label="Length"
                            hint={extrudeEnd === 'blind' ? 'Model units' : 'Blind ends only'}
                            className="cad-feature-dialog-row"
                        >
                            <input
                                type="number"
                                value={length}
                                disabled={extrudeEnd !== 'blind'}
                                onChange={(e) => setLength(e.target.value)}
                                autoFocus
                            />
                        </NukeFormRow>
                        <NukeFormRow label="Direction" className="cad-feature-dialog-row">
                            <NukeSelect
                                ariaLabel="Direction"
                                value={axis}
                                options={[
                                    { value: 'x', label: 'X' },
                                    { value: 'y', label: 'Y' },
                                    { value: 'z', label: 'Z' }
                                ]}
                                onChange={(value) => setAxis(value as 'x' | 'y' | 'z')}
                            />
                        </NukeFormRow>
                        <NukeFormRow
                            label="Draft angle (°)"
                            hint="Blank/0 = straight; positive shrinks, negative expands"
                            className="cad-feature-dialog-row"
                        >
                            <input
                                type="number"
                                step="any"
                                value={extrudeDraftAngle}
                                onChange={(e) => setExtrudeDraftAngle(e.target.value)}
                            />
                        </NukeFormRow>
                    </NukeSection>
                    <NukeSection title="End condition">
                        <NukeFormRow
                            label="End"
                            hint="First/Last span the body's intersections along the direction"
                            className="cad-feature-dialog-row"
                        >
                            <NukeSelect
                                ariaLabel="End"
                                value={extrudeEnd}
                                options={[
                                    { value: 'blind', label: 'Blind' },
                                    { value: 'upToFirst', label: 'Up to first' },
                                    { value: 'upToLast', label: 'Up to last' },
                                    { value: 'upToFace', label: 'Up to face' },
                                    { value: 'throughAll', label: 'Through all' }
                                ]}
                                onChange={(value) => setExtrudeEnd(value as 'blind' | 'upToFirst' | 'upToLast' | 'upToFace' | 'throughAll')}
                            />
                        </NukeFormRow>
                        {extrudeEnd === 'upToFace' && (
                            <div className="cad-feature-dialog-row vertical">
                                <span className="cad-feature-dialog-label">
                                    Limit face {upToFaceRef !== undefined ? `(${upToFaceRef.featureId})` : '(none)'}
                                </span>
                                <div className="cad-feature-dialog-actions">
                                    <button
                                        className={`theia-button secondary ${isPicking && isPocket ? 'active' : ''}`}
                                        onClick={() => {
                                            if (isPicking) {
                                                props.onDressUpPickCancel();
                                            } else {
                                                props.onStartDressUpPick(type, 'face', (ref) => setUpToFaceRef(ref));
                                            }
                                        }}
                                    >
                                        <span className="codicon codicon-target" /> {isPicking && isPocket ? 'Cancel pick' : 'Pick face'}
                                    </button>
                                    {upToFaceRef !== undefined && (
                                        <button className="theia-button secondary" onClick={() => setUpToFaceRef(undefined)}>
                                            <span className="codicon codicon-close" /> Clear
                                        </button>
                                    )}
                                </div>
                            </div>
                        )}
                    </NukeSection>
                    <NukeSection title="Options">
                        <NukeFormRow
                            label="Symmetric"
                            hint="Extends equally in both directions"
                            checkbox
                            className="cad-feature-dialog-row check"
                        >
                            <input type="checkbox" checked={symmetric} onChange={(e) => setSymmetric(e.target.checked)} />
                        </NukeFormRow>
                        <NukeFormRow
                            label="Two-sided"
                            hint="Splits a blind length equally both ways"
                            checkbox
                            className="cad-feature-dialog-row check"
                        >
                            <input type="checkbox" checked={twoSided} onChange={(e) => setTwoSided(e.target.checked)} />
                        </NukeFormRow>
                        <NukeFormRow label="Up-to body" hint="Blank = none" className="cad-feature-dialog-row">
                            <NukeSelect
                                ariaLabel="Up-to body"
                                value={upToBody}
                                options={[{ value: '', label: 'None' }, ...bodies.map((b) => ({ value: b.id, label: b.name }))]}
                                onChange={(value) => setUpToBody(value)}
                            />
                        </NukeFormRow>
                    </NukeSection>
                    {props.onPreviewChange !== undefined && (
                        <label className="cad-feature-dialog-row check">
                            <input
                                type="checkbox"
                                checked={previewEnabled}
                                disabled={extrudeEnd !== 'blind' || upToBody !== ''}
                                onChange={(e) => setPreviewEnabled(e.target.checked)}
                            />
                            Preview (ghosted build)
                        </label>
                    )}
                    {extrudePreviewValidation !== undefined && !extrudePreviewValidation.ok && (
                        <span className="cad-feature-dialog-label">{extrudePreviewValidation.error}</span>
                    )}
                    {extrudeEnd !== 'blind' && <span className="cad-feature-dialog-label">Preview is only available for blind ends.</span>}
                    {upToBody !== '' && (
                        <span className="cad-feature-dialog-label">
                            Up-to-body drafts need the live body state and cannot be previewed.
                        </span>
                    )}
                </>
            )}
            {isRevolve && (
                <>
                    <div className="cad-feature-dialog-row">
                        Axis
                        <NukeSelect
                            ariaLabel="Axis"
                            value={axis}
                            options={[
                                { value: 'x', label: 'X' },
                                { value: 'y', label: 'Y' },
                                { value: 'z', label: 'Z' }
                            ]}
                            onChange={(value) => setAxis(value as 'x' | 'y' | 'z')}
                        />
                    </div>
                    <label className="cad-feature-dialog-row">
                        Angle (°)
                        <input type="number" value={angle} onChange={(e) => setAngle(e.target.value)} autoFocus />
                    </label>
                    <div className="cad-feature-dialog-row">
                        End
                        <NukeSelect
                            ariaLabel="End"
                            value={revolveEnd}
                            options={[
                                { value: 'blind', label: 'Blind' },
                                { value: 'upToFirst', label: 'Up to first' },
                                { value: 'upToLast', label: 'Up to last' },
                                { value: 'upToFace', label: 'Up to face' },
                                { value: 'throughAll', label: 'Through all' }
                            ]}
                            onChange={(value) => setRevolveEnd(value as 'blind' | 'upToFirst' | 'upToLast' | 'upToFace' | 'throughAll')}
                        />
                    </div>
                    {revolveEnd === 'upToFace' && (
                        <div className="cad-feature-dialog-row vertical">
                            <span className="cad-feature-dialog-label">
                                Limit face {upToFaceRef !== undefined ? `(${upToFaceRef.featureId})` : '(none)'}
                            </span>
                            <div className="cad-feature-dialog-actions">
                                <button
                                    className={`theia-button secondary ${isPicking && isRevolve ? 'active' : ''}`}
                                    onClick={() => {
                                        if (isPicking) {
                                            props.onDressUpPickCancel();
                                        } else {
                                            props.onStartDressUpPick(type, 'face', (ref) => setUpToFaceRef(ref));
                                        }
                                    }}
                                >
                                    <span className="codicon codicon-target" /> {isPicking && isRevolve ? 'Cancel pick' : 'Pick face'}
                                </button>
                                {upToFaceRef !== undefined && (
                                    <button className="theia-button secondary" onClick={() => setUpToFaceRef(undefined)}>
                                        <span className="codicon codicon-close" /> Clear
                                    </button>
                                )}
                            </div>
                        </div>
                    )}
                    {(revolveEnd === 'upToFirst' || revolveEnd === 'upToLast') && (
                        <div className="cad-feature-dialog-row">
                            Up-to body (blank = this body)
                            <NukeSelect
                                ariaLabel="Up-to body"
                                value={upToBody}
                                options={[{ value: '', label: 'None' }, ...bodies.map((b) => ({ value: b.id, label: b.name }))]}
                                onChange={(value) => setUpToBody(value)}
                            />
                        </div>
                    )}
                    {props.onPreviewChange !== undefined && (
                        <label className="cad-feature-dialog-row check">
                            <input
                                type="checkbox"
                                checked={previewEnabled}
                                disabled={revolveEnd !== 'blind'}
                                onChange={(e) => setPreviewEnabled(e.target.checked)}
                            />
                            Preview (ghosted build)
                        </label>
                    )}
                    {revolveEnd !== 'blind' && (
                        <span className="cad-feature-dialog-label">Non-blind ends need the live body state and cannot be previewed.</span>
                    )}
                </>
            )}
            {isCurveSweep && (
                <>
                    <div className="cad-feature-dialog-row vertical">
                        {' '}
                        <span className="cad-feature-dialog-label">
                            Path curve{' '}
                            {pathCurveId !== '' ? `(${curves.find((c) => c.id === pathCurveId)?.name ?? pathCurveId})` : '(none)'}
                        </span>
                        <div className="cad-feature-dialog-actions">
                            <NukeSelect
                                ariaLabel="Path curve"
                                value={pathCurveId}
                                options={[{ value: '', label: 'Select a curve…' }, ...curves.map((c) => ({ value: c.id, label: c.name }))]}
                                onChange={(value) => setPathCurveId(value)}
                            />
                            <button
                                className={`theia-button secondary ${props.curvePickMode === true ? 'active' : ''}`}
                                onClick={() => {
                                    if (props.curvePickMode === true) {
                                        props.onCurvePickCancel();
                                    } else {
                                        props.onStartCurvePick((curveId) => setPathCurveId(curveId));
                                    }
                                }}
                            >
                                <span className="codicon codicon-target" />{' '}
                                {props.curvePickMode === true ? 'Cancel pick' : 'Pick in viewport'}
                            </button>
                        </div>
                    </div>
                    <div className="cad-feature-dialog-row">
                        Orientation
                        <NukeSelect
                            ariaLabel="Orientation"
                            value={sweepOrientation}
                            options={[
                                { value: 'frenet', label: 'Frenet (follow path)' },
                                { value: 'fixedBinormal', label: 'Fixed binormal' }
                            ]}
                            onChange={(value) => setSweepOrientation(value as 'frenet' | 'fixedBinormal')}
                        />
                    </div>
                    {sweepOrientation === 'fixedBinormal' && (
                        <>
                            <label className="cad-feature-dialog-row">
                                Binormal X
                                <input
                                    type="number"
                                    value={sweepBinormal[0]}
                                    onChange={(e) => setSweepBinormal(([_, y, z]) => [e.target.value, y, z])}
                                />
                            </label>
                            <label className="cad-feature-dialog-row">
                                Binormal Y
                                <input
                                    type="number"
                                    value={sweepBinormal[1]}
                                    onChange={(e) => setSweepBinormal(([x, _, z]) => [x, e.target.value, z])}
                                />
                            </label>
                            <label className="cad-feature-dialog-row">
                                Binormal Z
                                <input
                                    type="number"
                                    value={sweepBinormal[2]}
                                    onChange={(e) => setSweepBinormal(([x, y, _]) => [x, y, e.target.value])}
                                />
                            </label>
                        </>
                    )}
                    {isPipe && (
                        <label className="cad-feature-dialog-row">
                            Radius
                            <input type="number" value={pipeRadius} onChange={(e) => setPipeRadius(e.target.value)} autoFocus />
                        </label>
                    )}
                    <label className="cad-feature-dialog-row check">
                        <input type="checkbox" checked={sweepSubtractive} onChange={(e) => setSweepSubtractive(e.target.checked)} />
                        Subtractive (cut from the target body)
                    </label>
                    {props.onPreviewChange !== undefined && (
                        <label className="cad-feature-dialog-row check">
                            <input
                                type="checkbox"
                                checked={previewEnabled}
                                disabled={sweepSubtractive}
                                onChange={(e) => setPreviewEnabled(e.target.checked)}
                            />
                            Preview (ghosted build)
                        </label>
                    )}
                    {sweepSubtractive && (
                        <span className="cad-feature-dialog-label">
                            Subtractive sweep/pipe drafts need the live target body and cannot be previewed.
                        </span>
                    )}
                </>
            )}
            {isCoilSweep && (
                <>
                    <div className="cad-feature-dialog-row vertical">
                        <span className="cad-feature-dialog-label">
                            Path curve{' '}
                            {pathCurveId !== '' ? `(${curves.find((c) => c.id === pathCurveId)?.name ?? pathCurveId})` : '(none)'}
                        </span>
                        <div className="cad-feature-dialog-actions">
                            <NukeSelect
                                ariaLabel="Path curve"
                                value={pathCurveId}
                                options={[{ value: '', label: 'Select a curve…' }, ...curves.map((c) => ({ value: c.id, label: c.name }))]}
                                onChange={(value) => setPathCurveId(value)}
                            />
                            <button
                                className={`theia-button secondary ${props.curvePickMode === true ? 'active' : ''}`}
                                onClick={() => {
                                    if (props.curvePickMode === true) {
                                        props.onCurvePickCancel();
                                    } else {
                                        props.onStartCurvePick((curveId) => setPathCurveId(curveId));
                                    }
                                }}
                            >
                                <span className="codicon codicon-target" />{' '}
                                {props.curvePickMode === true ? 'Cancel pick' : 'Pick in viewport'}
                            </button>
                        </div>
                    </div>
                    <div className="cad-feature-dialog-row">
                        Section width
                        <input
                            type="number"
                            min={0}
                            step="any"
                            value={coilWidth}
                            onChange={(e) => setCoilWidth(e.target.value)}
                            autoFocus
                        />
                    </div>
                    <div className="cad-feature-dialog-row">
                        Section height
                        <input type="number" min={0} step="any" value={coilHeight} onChange={(e) => setCoilHeight(e.target.value)} />
                    </div>
                    <div className="cad-feature-dialog-row">
                        Tilt (°)
                        <input
                            type="number"
                            min={-89}
                            max={89}
                            step="any"
                            value={coilTiltDeg}
                            onChange={(e) => setCoilTiltDeg(e.target.value)}
                        />
                    </div>
                    <div className="cad-feature-dialog-row">
                        Twist (°)
                        <input type="number" step="any" value={coilTwistDeg} onChange={(e) => setCoilTwistDeg(e.target.value)} />
                    </div>
                    <div className="cad-feature-dialog-row">
                        Stations
                        <input
                            type="number"
                            min={8}
                            max={720}
                            step={1}
                            value={coilStations}
                            onChange={(e) => setCoilStations(e.target.value)}
                        />
                    </div>
                    {props.onPreviewChange !== undefined && (
                        <label className="cad-feature-dialog-row check">
                            <input type="checkbox" checked={previewEnabled} onChange={(e) => setPreviewEnabled(e.target.checked)} />
                            Preview (ghosted build)
                        </label>
                    )}
                </>
            )}
            {isLoft && (
                <>
                    <div className="cad-feature-dialog-row vertical">
                        <span className="cad-feature-dialog-label">Sections ({loftSections.length})</span>
                        <div className="cad-feature-dialog-refs">
                            {loftSections.map((sectionSketchId, index) => (
                                <div key={sectionSketchId} className="cad-feature-dialog-section-row">
                                    <span className="cad-feature-dialog-section-index">{index + 1}</span>
                                    <span className="cad-feature-dialog-ref-feature">
                                        {sketches.find((s) => s.id === sectionSketchId)?.name ?? sectionSketchId}
                                    </span>
                                    <Tooltip content="Move up" position="left">
                                        <button
                                            className="theia-button secondary"
                                            disabled={index === 0}
                                            onClick={() => setLoftSections((prev) => [...moveLoftSection(prev, index, 'up')])}
                                        >
                                            <span className="codicon codicon-arrow-up" />
                                        </button>
                                    </Tooltip>
                                    <Tooltip content="Move down" position="left">
                                        <button
                                            className="theia-button secondary"
                                            disabled={index === loftSections.length - 1}
                                            onClick={() => setLoftSections((prev) => [...moveLoftSection(prev, index, 'down')])}
                                        >
                                            <span className="codicon codicon-arrow-down" />
                                        </button>
                                    </Tooltip>
                                    <Tooltip content="Remove section" position="left">
                                        <button
                                            className="theia-button secondary"
                                            onClick={() => setLoftSections((prev) => prev.filter((sid) => sid !== sectionSketchId))}
                                        >
                                            <span className="codicon codicon-close" />
                                        </button>
                                    </Tooltip>
                                </div>
                            ))}
                            {loftSections.length === 0 && <span className="cad-feature-dialog-label">No sections yet.</span>}
                        </div>
                        <div className="cad-feature-dialog-actions">
                            <NukeSelect
                                ariaLabel="Add section"
                                value=""
                                options={[
                                    { value: '', label: 'Add section…' },
                                    ...sketches.filter((s) => !loftSections.includes(s.id)).map((s) => ({ value: s.id, label: s.name }))
                                ]}
                                onChange={(value) => {
                                    if (value.length > 0 && !loftSections.includes(value)) {
                                        setLoftSections((prev) => [...prev, value]);
                                    }
                                }}
                            />
                        </div>
                    </div>
                    <label className="cad-feature-dialog-row check">
                        <input type="checkbox" checked={loftRuled} onChange={(e) => setLoftRuled(e.target.checked)} />
                        Ruled (straight skin between sections; unchecked = smooth)
                    </label>
                    <label className="cad-feature-dialog-row check">
                        <input type="checkbox" checked={loftSubtractive} onChange={(e) => setLoftSubtractive(e.target.checked)} />
                        Subtractive (cut from the target body)
                    </label>
                    {props.onPreviewChange !== undefined && (
                        <label className="cad-feature-dialog-row check">
                            <input
                                type="checkbox"
                                checked={previewEnabled}
                                disabled={loftSubtractive}
                                onChange={(e) => setPreviewEnabled(e.target.checked)}
                            />
                            Preview (ghosted build)
                        </label>
                    )}
                    {loftSubtractive && (
                        <span className="cad-feature-dialog-label">
                            Subtractive loft drafts need the live target body and cannot be previewed.
                        </span>
                    )}
                </>
            )}
            {isHelicalSweep && (
                <>
                    <div className="cad-feature-dialog-row">
                        Axis
                        <NukeSelect
                            ariaLabel="Axis"
                            value={helixAxis}
                            options={[
                                { value: 'X', label: 'X' },
                                { value: 'Y', label: 'Y' },
                                { value: 'Z', label: 'Z' }
                            ]}
                            onChange={(value) => {
                                const axis = value as HelixAxis;
                                setHelixAxis(axis);
                                // Prefill the fixed-binormal vector with the new axis unit.
                                setHelixBinormal(helixAxisUnit(axis).map((v) => String(v)) as [string, string, string]);
                            }}
                        />
                    </div>
                    <label className="cad-feature-dialog-row">
                        Start radius
                        <input type="number" value={helixStartRadius} onChange={(e) => setHelixStartRadius(e.target.value)} autoFocus />
                    </label>
                    <label className="cad-feature-dialog-row">
                        Pitch
                        <input type="number" value={helixPitch} onChange={(e) => setHelixPitch(e.target.value)} />
                    </label>
                    <label className="cad-feature-dialog-row">
                        Turns
                        <input type="number" value={helixTurns} onChange={(e) => setHelixTurns(e.target.value)} />
                    </label>
                    <label className="cad-feature-dialog-row check">
                        <input type="checkbox" checked={helixLeftHanded} onChange={(e) => setHelixLeftHanded(e.target.checked)} />
                        Left-handed
                    </label>
                    <div className="cad-feature-dialog-row">
                        Orientation
                        <NukeSelect
                            ariaLabel="Orientation"
                            value={helixOrientation}
                            options={[
                                { value: 'fixedBinormal', label: 'Fixed binormal (no roll)' },
                                { value: 'frenet', label: 'Frenet (follow path)' }
                            ]}
                            onChange={(value) => setHelixOrientation(value as 'frenet' | 'fixedBinormal')}
                        />
                    </div>
                    {helixOrientation === 'fixedBinormal' && (
                        <>
                            <label className="cad-feature-dialog-row">
                                Binormal X
                                <input
                                    type="number"
                                    value={helixBinormal[0]}
                                    onChange={(e) => setHelixBinormal(([_, y, z]) => [e.target.value, y, z])}
                                />
                            </label>
                            <label className="cad-feature-dialog-row">
                                Binormal Y
                                <input
                                    type="number"
                                    value={helixBinormal[1]}
                                    onChange={(e) => setHelixBinormal(([x, _, z]) => [x, e.target.value, z])}
                                />
                            </label>
                            <label className="cad-feature-dialog-row">
                                Binormal Z
                                <input
                                    type="number"
                                    value={helixBinormal[2]}
                                    onChange={(e) => setHelixBinormal(([x, y, _]) => [x, y, e.target.value])}
                                />
                            </label>
                        </>
                    )}
                    <label className="cad-feature-dialog-row check">
                        <input type="checkbox" checked={helixSubtractive} onChange={(e) => setHelixSubtractive(e.target.checked)} />
                        Subtractive (cut from the target body)
                    </label>
                    {props.onPreviewChange !== undefined && (
                        <label className="cad-feature-dialog-row check">
                            <input
                                type="checkbox"
                                checked={previewEnabled}
                                disabled={helixSubtractive}
                                onChange={(e) => setPreviewEnabled(e.target.checked)}
                            />
                            Preview (ghosted build)
                        </label>
                    )}
                    {helixSubtractive && (
                        <span className="cad-feature-dialog-label">
                            Subtractive helix drafts need the live target body and cannot be previewed.
                        </span>
                    )}
                </>
            )}
            {isPattern && (
                <>
                    <div className="cad-feature-dialog-row">
                        Source feature
                        <NukeSelect
                            ariaLabel="Source feature"
                            value={patternSource}
                            options={sourceFeatures.map((f) => ({ value: f.id, label: f.name }))}
                            onChange={(value) => setPatternSource(value)}
                        />
                    </div>
                    <label className="cad-feature-dialog-row">
                        Scale (blank/1 = unscaled)
                        <input type="number" value={patternScale} onChange={(e) => setPatternScale(e.target.value)} />
                    </label>
                    {type !== 'mirror' && (
                        <label className="cad-feature-dialog-row">
                            Count
                            <input type="number" value={patternCount} onChange={(e) => setPatternCount(e.target.value)} autoFocus />
                        </label>
                    )}
                    {type === 'linearPattern' && (
                        <>
                            <label className="cad-feature-dialog-row">
                                Spacing
                                <input type="number" value={patternSpacing} onChange={(e) => setPatternSpacing(e.target.value)} />
                            </label>
                            <div className="cad-feature-dialog-row">
                                Axis
                                <NukeSelect
                                    ariaLabel="Axis"
                                    value={patternAxis}
                                    options={[
                                        { value: 'x', label: 'X' },
                                        { value: 'y', label: 'Y' },
                                        { value: 'z', label: 'Z' }
                                    ]}
                                    onChange={(value) => setPatternAxis(value as 'x' | 'y' | 'z')}
                                />
                            </div>
                            <div className="cad-feature-dialog-row">
                                Axis datum (optional)
                                <NukeSelect
                                    ariaLabel="Axis datum (optional)"
                                    value={linearAxisDatumId}
                                    options={[
                                        { value: '', label: 'Coordinate axis' },
                                        ...datumOptions.map((d) => ({ value: d.id, label: d.name }))
                                    ]}
                                    onChange={(value) => setLinearAxisDatumId(value)}
                                />
                            </div>
                        </>
                    )}
                    {type === 'circularPattern' && (
                        <>
                            <label className="cad-feature-dialog-row">
                                Angle (°)
                                <input type="number" value={patternAngle} onChange={(e) => setPatternAngle(e.target.value)} />
                            </label>
                            <div className="cad-feature-dialog-row">
                                Axis
                                <NukeSelect
                                    ariaLabel="Axis"
                                    value={patternAxis}
                                    options={[
                                        { value: 'x', label: 'X' },
                                        { value: 'y', label: 'Y' },
                                        { value: 'z', label: 'Z' }
                                    ]}
                                    onChange={(value) => setPatternAxis(value as 'x' | 'y' | 'z')}
                                />
                            </div>
                            <div className="cad-feature-dialog-row">
                                Axis datum (optional)
                                <NukeSelect
                                    ariaLabel="Axis datum (optional)"
                                    value={patternAxisDatumId}
                                    options={[
                                        { value: '', label: 'Coordinate axis' },
                                        ...datumOptions.map((d) => ({ value: d.id, label: d.name }))
                                    ]}
                                    onChange={(value) => setPatternAxisDatumId(value)}
                                />
                            </div>
                        </>
                    )}
                    {type === 'mirror' && (
                        <>
                            <div className="cad-feature-dialog-row">
                                Plane
                                <NukeSelect
                                    ariaLabel="Plane"
                                    value={mirrorPlane}
                                    options={[
                                        { value: 'XY', label: 'XY' },
                                        { value: 'YZ', label: 'YZ' },
                                        { value: 'XZ', label: 'XZ' }
                                    ]}
                                    onChange={(value) => setMirrorPlane(value as 'XY' | 'YZ' | 'XZ')}
                                />
                            </div>
                            <div className="cad-feature-dialog-row">
                                Plane datum (optional)
                                <NukeSelect
                                    ariaLabel="Plane datum (optional)"
                                    value={mirrorPlaneDatumId}
                                    options={[
                                        { value: '', label: 'Coordinate plane' },
                                        ...datumOptions.map((d) => ({ value: d.id, label: d.name }))
                                    ]}
                                    onChange={(value) => setMirrorPlaneDatumId(value)}
                                />
                            </div>
                        </>
                    )}
                </>
            )}
            {isLattice && (
                <>
                    <div className="cad-feature-dialog-row">
                        Source feature
                        <NukeSelect
                            ariaLabel="Source feature"
                            value={patternSource}
                            options={sourceFeatures.map((f) => ({ value: f.id, label: f.name }))}
                            onChange={(value) => setPatternSource(value)}
                        />
                    </div>
                    <div className="cad-feature-dialog-row">
                        Lattice type
                        <NukeSelect
                            ariaLabel="Lattice type"
                            value={latticeType}
                            options={[
                                { value: 'rectangular', label: 'Rectangular' },
                                { value: 'hexagonal', label: 'Hexagonal' }
                            ]}
                            onChange={(value) => setLatticeType(value as 'rectangular' | 'hexagonal')}
                        />
                    </div>
                    <label className="cad-feature-dialog-row">
                        Pitch
                        <input type="number" value={latticePitch} onChange={(e) => setLatticePitch(e.target.value)} autoFocus />
                    </label>
                    {latticeType === 'rectangular' && (
                        <label className="cad-feature-dialog-row">
                            Pitch Y (blank = pitch)
                            <input type="number" value={latticePitchY} onChange={(e) => setLatticePitchY(e.target.value)} />
                        </label>
                    )}
                    <div className="cad-feature-dialog-row">
                        Extents
                        <NukeSelect
                            ariaLabel="Extents"
                            value={latticeExtents}
                            options={[
                                { value: 'grid', label: 'Rows × columns' },
                                { value: 'rings', label: 'Hex rings' }
                            ]}
                            onChange={(value) => setLatticeExtents(value as 'grid' | 'rings')}
                        />
                    </div>
                    {latticeExtents === 'grid' ? (
                        <>
                            <label className="cad-feature-dialog-row">
                                Rows
                                <input type="number" value={latticeRows} onChange={(e) => setLatticeRows(e.target.value)} />
                            </label>
                            <label className="cad-feature-dialog-row">
                                Columns
                                <input type="number" value={latticeCols} onChange={(e) => setLatticeCols(e.target.value)} />
                            </label>
                        </>
                    ) : (
                        <label className="cad-feature-dialog-row">
                            Rings
                            <input type="number" value={latticeRings} onChange={(e) => setLatticeRings(e.target.value)} />
                        </label>
                    )}
                    {latticeType === 'hexagonal' && (
                        <div className="cad-feature-dialog-row">
                            Orientation
                            <NukeSelect
                                ariaLabel="Orientation"
                                value={latticeOrientation}
                                options={[
                                    { value: 'pointyTop', label: 'Pointy top' },
                                    { value: 'flatTop', label: 'Flat top' }
                                ]}
                                onChange={(value) => setLatticeOrientation(value as 'flatTop' | 'pointyTop')}
                            />
                        </div>
                    )}
                    <div className="cad-feature-dialog-row">
                        Lattice plane datum (optional)
                        <NukeSelect
                            ariaLabel="Lattice plane datum (optional)"
                            value={latticeDatumId}
                            options={[{ value: '', label: 'Default (XY)' }, ...datumOptions.map((d) => ({ value: d.id, label: d.name }))]}
                            onChange={(value) => setLatticeDatumId(value)}
                        />
                    </div>
                    <label className="cad-feature-dialog-row">
                        Origin X
                        <input type="number" value={latticeOriginX} onChange={(e) => setLatticeOriginX(e.target.value)} />
                    </label>
                    <label className="cad-feature-dialog-row">
                        Origin Y
                        <input type="number" value={latticeOriginY} onChange={(e) => setLatticeOriginY(e.target.value)} />
                    </label>
                    <label className="cad-feature-dialog-row">
                        Label prefix (blank = body/source)
                        <input type="text" value={latticeLabelPrefix} onChange={(e) => setLatticeLabelPrefix(e.target.value)} />
                    </label>
                    {latticeLabelPreview.length > 0 && (
                        <span className="cad-feature-dialog-label">Cells: {latticeLabelPreview.join(', ')}</span>
                    )}
                    <label className="cad-feature-dialog-row">
                        Scale (blank/1 = unscaled)
                        <input type="number" value={patternScale} onChange={(e) => setPatternScale(e.target.value)} />
                    </label>
                    {props.onPreviewChange !== undefined && (
                        <label className="cad-feature-dialog-row check">
                            <input type="checkbox" checked={previewEnabled} onChange={(e) => setPreviewEnabled(e.target.checked)} />
                            Preview (ghosted build)
                        </label>
                    )}
                    {latticePreviewValidation !== undefined && !latticePreviewValidation.ok && (
                        <span className="cad-feature-dialog-label">{latticePreviewValidation.error}</span>
                    )}
                </>
            )}
            {isHole && (
                <>
                    <div className="cad-feature-dialog-row">
                        Body
                        <NukeSelect
                            ariaLabel="Body"
                            value={holeBodyId}
                            options={bodies.map((b) => ({ value: b.id, label: b.name }))}
                            onChange={(value) => setHoleBodyId(value)}
                        />
                    </div>
                    <div className="cad-feature-dialog-row vertical">
                        <span className="cad-feature-dialog-label">
                            Placement face {holeFaceRef !== undefined ? `(${holeFaceRef.featureId})` : '(none)'}
                        </span>
                        <div className="cad-feature-dialog-actions">
                            <button
                                className={`theia-button secondary ${props.holePickMode ? 'active' : ''}`}
                                onClick={() => {
                                    if (props.holePickMode) {
                                        props.onHolePickCancel();
                                    } else {
                                        props.onStartHolePick((ref, uv) => {
                                            setHoleFaceRef(ref);
                                            setHoleCenterUv(uv);
                                            // A new primary placement invalidates
                                            // centers listed for the old face.
                                            setHoleAdditionalCenters([]);
                                        });
                                    }
                                }}
                            >
                                <span className="codicon codicon-target" /> {props.holePickMode ? 'Cancel pick' : 'Pick face'}
                            </button>
                        </div>
                    </div>
                    <div className="cad-feature-dialog-row vertical">
                        <span className="cad-feature-dialog-label">Additional centers ({holeAdditionalCenters.length})</span>
                        <div className="cad-feature-dialog-refs">
                            {holeAdditionalCenters.map((centerText, index) => (
                                <div key={`hole-center-${index}`} className="cad-feature-dialog-row">
                                    <span className="cad-feature-dialog-label">U</span>
                                    <input
                                        type="number"
                                        step="any"
                                        value={centerText[0]}
                                        onChange={(e) =>
                                            setHoleAdditionalCenters((prev) =>
                                                prev.map((pair, i) => (i === index ? [e.target.value, pair[1]] : pair))
                                            )
                                        }
                                    />
                                    <span className="cad-feature-dialog-label">V</span>
                                    <input
                                        type="number"
                                        step="any"
                                        value={centerText[1]}
                                        onChange={(e) =>
                                            setHoleAdditionalCenters((prev) =>
                                                prev.map((pair, i) => (i === index ? [pair[0], e.target.value] : pair))
                                            )
                                        }
                                    />
                                    <Tooltip content="Remove center" position="left">
                                        <button
                                            className="theia-button secondary"
                                            onClick={() => setHoleAdditionalCenters((prev) => prev.filter((_, i) => i !== index))}
                                        >
                                            <span className="codicon codicon-close" />
                                        </button>
                                    </Tooltip>
                                </div>
                            ))}
                            {holeAdditionalCenters.length === 0 && (
                                <span className="cad-feature-dialog-label">None — one hole at the picked center.</span>
                            )}
                        </div>
                        <div className="cad-feature-dialog-actions">
                            <button
                                className="theia-button secondary"
                                onClick={() =>
                                    setHoleAdditionalCenters((prev) => [
                                        ...prev,
                                        holeCenterUv !== undefined ? [String(holeCenterUv[0]), String(holeCenterUv[1])] : ['0', '0']
                                    ])
                                }
                            >
                                <span className="codicon codicon-add" /> Add center
                            </button>
                            <button
                                className={`theia-button secondary ${props.holePickMode ? 'active' : ''}`}
                                onClick={() => {
                                    if (props.holePickMode) {
                                        props.onHolePickCancel();
                                    } else {
                                        props.onStartHolePick((ref, uv) => {
                                            const sameFace =
                                                holeFaceRef !== undefined &&
                                                ref.featureId === holeFaceRef.featureId &&
                                                JSON.stringify(ref.fingerprint) === JSON.stringify(holeFaceRef.fingerprint);
                                            if (!sameFace) {
                                                // A different face restarts placement:
                                                // the pick becomes the primary center.
                                                setHoleFaceRef(ref);
                                                setHoleCenterUv(uv);
                                                setHoleAdditionalCenters([]);
                                            } else {
                                                setHoleAdditionalCenters((prev) => [...prev, [String(uv[0]), String(uv[1])]]);
                                            }
                                        });
                                    }
                                }}
                            >
                                <span className="codicon codicon-target" /> {props.holePickMode ? 'Cancel pick' : 'Pick additional point'}
                            </button>
                        </div>
                    </div>
                    <label className="cad-feature-dialog-row">
                        Diameter
                        <input type="number" value={holeDiameter} onChange={(e) => setHoleDiameter(e.target.value)} autoFocus />
                    </label>
                    <div className="cad-feature-dialog-row">
                        Type
                        <NukeSelect
                            ariaLabel="Type"
                            value={holeType}
                            options={[
                                { value: 'simple', label: 'Simple / through' },
                                { value: 'counterbore', label: 'Counterbore' },
                                { value: 'countersink', label: 'Countersink' },
                                { value: 'counterdrill', label: 'Counterdrill (stepped)' }
                            ]}
                            onChange={(value) => setHoleType(value as 'simple' | 'counterbore' | 'countersink' | 'counterdrill')}
                        />
                    </div>
                    {holeType === 'simple' && (
                        <label className="cad-feature-dialog-row">
                            Depth (blank = through)
                            <input type="number" value={holeDepth} onChange={(e) => setHoleDepth(e.target.value)} />
                        </label>
                    )}
                    {holeType === 'counterbore' && (
                        <>
                            <label className="cad-feature-dialog-row">
                                Counterbore diameter
                                <input
                                    type="number"
                                    value={holeCounterboreDiameter}
                                    onChange={(e) => setHoleCounterboreDiameter(e.target.value)}
                                />
                            </label>
                            <label className="cad-feature-dialog-row">
                                Counterbore depth
                                <input
                                    type="number"
                                    value={holeCounterboreDepth}
                                    onChange={(e) => setHoleCounterboreDepth(e.target.value)}
                                />
                            </label>
                        </>
                    )}
                    {holeType === 'countersink' && (
                        <>
                            <label className="cad-feature-dialog-row">
                                Countersink diameter
                                <input
                                    type="number"
                                    value={holeCountersinkDiameter}
                                    onChange={(e) => setHoleCountersinkDiameter(e.target.value)}
                                />
                            </label>
                            <label className="cad-feature-dialog-row">
                                Countersink angle (°)
                                <input
                                    type="number"
                                    value={holeCountersinkAngle}
                                    onChange={(e) => setHoleCountersinkAngle(e.target.value)}
                                />
                            </label>
                        </>
                    )}
                    {holeType === 'counterdrill' && (
                        <>
                            <label className="cad-feature-dialog-row">
                                Counterdrill diameter
                                <input
                                    type="number"
                                    value={holeCounterdrillDiameter}
                                    onChange={(e) => setHoleCounterdrillDiameter(e.target.value)}
                                />
                            </label>
                            <label className="cad-feature-dialog-row">
                                Counterdrill depth
                                <input
                                    type="number"
                                    value={holeCounterdrillDepth}
                                    onChange={(e) => setHoleCounterdrillDepth(e.target.value)}
                                />
                            </label>
                        </>
                    )}
                    <label className="cad-feature-dialog-row">
                        Taper angle ° (blank = straight)
                        <input type="number" value={holeTaperAngle} onChange={(e) => setHoleTaperAngle(e.target.value)} />
                    </label>
                    <label className="cad-feature-dialog-row">
                        Drill point ° (blank = flat)
                        <input type="number" value={holeDrillPointAngle} onChange={(e) => setHoleDrillPointAngle(e.target.value)} />
                    </label>
                    <div className="cad-feature-dialog-row">
                        Thread
                        <NukeSelect
                            ariaLabel="Thread"
                            value={holeThread}
                            options={[
                                { value: 'none', label: 'None' },
                                { value: 'cosmetic', label: 'Cosmetic' },
                                { value: 'modeled', label: 'Modeled' }
                            ]}
                            onChange={(value) => setHoleThread(value as 'none' | 'cosmetic' | 'modeled')}
                        />
                    </div>
                    {holeThread === 'modeled' && (holeType !== 'simple' || holeDepth.trim() === '' || holeTaperAngle.trim() !== '') && (
                        <span className="cad-feature-dialog-label">
                            Modeled threads require a simple blind hole (set a depth, no taper).
                        </span>
                    )}
                    {props.onPreviewChange !== undefined && (
                        <label className="cad-feature-dialog-row check">
                            <input type="checkbox" checked={previewEnabled} onChange={(e) => setPreviewEnabled(e.target.checked)} />
                            Preview (ghosted build)
                        </label>
                    )}
                </>
            )}
            {isDefeature && dressUpBodySelector}
            {isDefeature && refList}
            {isTranslate && (
                <>
                    {dressUpBodySelector}
                    <div className="nuke-viewer-status-line" style={{ margin: '2px 0 4px' }}>
                        Offsets in {doc?.units ?? 'document units'} — at least one must be non-zero.
                    </div>
                    <label className="cad-feature-dialog-row">
                        DX
                        <input
                            type="number"
                            value={translateVector[0]}
                            onChange={(e) => setTranslateVector(([_, y, z]) => [e.target.value, y, z])}
                            autoFocus
                        />
                    </label>
                    <label className="cad-feature-dialog-row">
                        DY
                        <input
                            type="number"
                            value={translateVector[1]}
                            onChange={(e) => setTranslateVector(([x, _, z]) => [x, e.target.value, z])}
                        />
                    </label>
                    <label className="cad-feature-dialog-row">
                        DZ
                        <input
                            type="number"
                            value={translateVector[2]}
                            onChange={(e) => setTranslateVector(([x, y, _]) => [x, y, e.target.value])}
                        />
                    </label>
                    {props.onPreviewChange !== undefined && (
                        <label className="cad-feature-dialog-row check">
                            <input type="checkbox" checked={previewEnabled} onChange={(e) => setPreviewEnabled(e.target.checked)} />
                            Preview (ghosted build)
                        </label>
                    )}
                </>
            )}
            {isPrimitive && (
                <>
                    <NukeFormRow label="Shape" className="cad-feature-dialog-row">
                        <NukeSelect
                            ariaLabel="Shape"
                            value={primitiveShape}
                            options={[
                                { value: 'box', label: 'Box (dx, dy, dz about datum origin)' },
                                { value: 'cylinder', label: 'Cylinder (radius, height along normal)' },
                                { value: 'sphere', label: 'Sphere (radius at origin)' },
                                { value: 'cone', label: 'Cone (radius, height along normal)' },
                                { value: 'torus', label: 'Torus (major R, minor r in plane)' }
                            ]}
                            onChange={(value) => setPrimitiveShape(value as 'box' | 'cylinder' | 'sphere' | 'cone' | 'torus')}
                        />
                    </NukeFormRow>
                    {primitiveDimLabels.map((dimLabel, index) => (
                        <NukeFormRow key={dimLabel} label={dimLabel} hint="Model units" className="cad-feature-dialog-row">
                            <input type="number" value={primitiveDims[index]} onChange={(e) => setPrimitiveDim(index, e.target.value)} />
                        </NukeFormRow>
                    ))}
                    <NukeFormRow label="Datum" hint="Blank = datum-xy" className="cad-feature-dialog-row">
                        <NukeSelect
                            ariaLabel="Datum"
                            value={primitiveDatumId}
                            options={[
                                { value: '', label: 'datum-xy (default)' },
                                ...datumOptions.map((d) => ({ value: d.id, label: d.name }))
                            ]}
                            onChange={(value) => setPrimitiveDatumId(value)}
                        />
                    </NukeFormRow>
                    <label className="cad-feature-dialog-row check">
                        <input type="checkbox" checked={primitiveSubtractive} onChange={(e) => setPrimitiveSubtractive(e.target.checked)} />
                        Subtractive (cut from the target body)
                    </label>
                    {props.onPreviewChange !== undefined && (
                        <label className="cad-feature-dialog-row check">
                            <input
                                type="checkbox"
                                checked={previewEnabled}
                                disabled={primitiveSubtractive}
                                onChange={(e) => setPreviewEnabled(e.target.checked)}
                            />
                            Preview (ghosted build)
                        </label>
                    )}
                    {primitiveSubtractive && (
                        <span className="cad-feature-dialog-label">
                            Subtractive primitives need the live target body and cannot be previewed.
                        </span>
                    )}
                </>
            )}
            {isMultiTransform && (
                <>
                    <div className="cad-feature-dialog-row">
                        First source (earlier)
                        <NukeSelect
                            ariaLabel="First source (earlier)"
                            value={multiFirst}
                            options={[
                                { value: '', label: 'Select a pattern…' },
                                ...patternLikeSources.map((f) => ({ value: f.id, label: f.name }))
                            ]}
                            onChange={(value) => setMultiFirst(value)}
                        />
                    </div>
                    <div className="cad-feature-dialog-row">
                        Second source (later)
                        <NukeSelect
                            ariaLabel="Second source (later)"
                            value={multiSecond}
                            options={[
                                { value: '', label: 'Select a pattern…' },
                                ...patternLikeSources.map((f) => ({ value: f.id, label: f.name }))
                            ]}
                            onChange={(value) => setMultiSecond(value)}
                        />
                    </div>
                </>
            )}
            {isBoolean && booleanBodySelectors}
            {isBoolean && props.onPreviewChange !== undefined && (
                <label className="cad-feature-dialog-row check">
                    <input type="checkbox" checked={previewEnabled} onChange={(e) => setPreviewEnabled(e.target.checked)} />
                    Preview (ghosted build)
                </label>
            )}
            {!isBoolean && (!props.editFeature && bodyId !== NEW_BODY_SENTINEL ? null : labelInput)}
        </NukeDialog>
    );
}

function capitalize(value: string): string {
    return value.charAt(0).toUpperCase() + value.slice(1);
}

/** Validated dialog inputs shared by a submit path and its ghosted preview. */
type DialogValidation<T> = { readonly ok: true; readonly params: T } | { readonly ok: false; readonly error: string };

/** Fillet numerics plus the picked edges (refs pass through opaquely). */
function validateFilletDialogInputs(radiusText: string, refs: TopologyRef[]): DialogValidation<FilletParams> {
    if (refs.length === 0) {
        return { ok: false, error: 'Select at least one edge for Fillet.' };
    }
    const radius = Number(radiusText);
    if (!Number.isFinite(radius) || radius <= 0) {
        return { ok: false, error: 'Radius must be a positive number.' };
    }
    return { ok: true, params: { edges: refs, radius } };
}

/** Chamfer numerics plus the picked edges (refs pass through opaquely). */
function validateChamferDialogInputs(
    mode: ChamferMode,
    distanceText: string,
    distance2Text: string,
    angleText: string,
    refs: TopologyRef[]
): DialogValidation<FilletParams> {
    if (refs.length === 0) {
        return { ok: false, error: 'Select at least one edge for Chamfer.' };
    }
    if (mode === 'symmetric') {
        const distance = Number(distanceText);
        if (!Number.isFinite(distance) || distance <= 0) {
            return { ok: false, error: 'Distance must be a positive number.' };
        }
        return { ok: true, params: { edges: refs, distance } };
    }
    if (mode === 'twoDistance') {
        const d1 = Number(distanceText);
        const d2 = Number(distance2Text);
        if (!Number.isFinite(d1) || d1 <= 0 || !Number.isFinite(d2) || d2 <= 0) {
            return { ok: false, error: 'Both distances must be positive numbers.' };
        }
        return { ok: true, params: { edges: refs, distances: [d1, d2] } };
    }
    const distance = Number(distanceText);
    const angle = Number(angleText);
    if (!Number.isFinite(distance) || distance <= 0) {
        return { ok: false, error: 'Distance must be a positive number.' };
    }
    if (!Number.isFinite(angle) || angle <= 0 || angle >= 90) {
        return { ok: false, error: 'Angle must be in (0, 90) degrees.' };
    }
    return { ok: true, params: { edges: refs, distance, angle } };
}

/** Draft numerics plus the picked faces (refs pass through opaquely). */
function validateDraftDialogInputs(
    angleText: string,
    pullDirection: readonly [string, string, string],
    refs: TopologyRef[],
    neutralPlaneRef: TopologyRef | undefined
): DialogValidation<DraftParams> {
    if (refs.length === 0) {
        return { ok: false, error: 'Select at least one face for Draft.' };
    }
    const angle = Number(angleText);
    if (!Number.isFinite(angle) || angle <= -90 || angle >= 90) {
        return { ok: false, error: 'Draft angle must be in (-90, 90) degrees.' };
    }
    const dir: [number, number, number] = [Number(pullDirection[0]), Number(pullDirection[1]), Number(pullDirection[2])];
    if (!dir.every((v) => Number.isFinite(v)) || (dir[0] === 0 && dir[1] === 0 && dir[2] === 0)) {
        return { ok: false, error: 'Pull direction must be a non-zero [x, y, z] vector.' };
    }
    return {
        ok: true,
        params: { faces: refs, angle, pullDirection: dir, ...(neutralPlaneRef !== undefined ? { neutralPlane: neutralPlaneRef } : {}) }
    };
}

/** Shell numerics plus the picked faces (refs pass through opaquely). */
function validateShellDialogInputs(thicknessText: string, refs: TopologyRef[], allFaces: boolean): DialogValidation<ShellParams> {
    const thickness = Number(thicknessText);
    if (!Number.isFinite(thickness) || thickness <= 0) {
        return { ok: false, error: 'Thickness must be a positive number.' };
    }
    return { ok: true, params: { faces: allFaces ? [] : refs, thickness } };
}

/** Translate vector plus the target body (a rigid move of existing geometry — never a new body). */
function validateTranslateDialogInputs(
    vector: readonly [string, string, string],
    bodyId: string,
    bodies: readonly { readonly id: string }[]
): DialogValidation<TranslateParams> {
    if (bodyId === '' || bodies.every((b) => b.id !== bodyId)) {
        return { ok: false, error: 'Select a target body.' };
    }
    const nums: [number, number, number] = [Number(vector[0]), Number(vector[1]), Number(vector[2])];
    if (!nums.every((v) => Number.isFinite(v))) {
        return { ok: false, error: 'Translation vector must be three finite numbers.' };
    }
    if (nums[0] === 0 && nums[1] === 0 && nums[2] === 0) {
        return { ok: false, error: 'Translation vector must be non-zero.' };
    }
    return { ok: true, params: { vector: nums } };
}

/** String-state draft of the lattice dialog (rows/cols XOR rings). */
interface LatticeDialogDraft {
    readonly source: string;
    readonly latticeType: 'rectangular' | 'hexagonal';
    readonly extents: 'grid' | 'rings';
    readonly rowsText: string;
    readonly colsText: string;
    readonly ringsText: string;
    readonly pitchText: string;
    readonly pitchYText: string;
    readonly orientation: 'flatTop' | 'pointyTop';
    readonly datumId: string;
    readonly originXText: string;
    readonly originYText: string;
    readonly labelPrefix: string;
    readonly scaleText: string;
}

/**
 * Lattice dialog validation shared by the submit path and the ghosted preview.
 *
 * Mirrors the schema rules: an eligible solid-producing source (never a
 * pattern/mirror/lattice — no nesting), rows/cols XOR rings, gated
 * pitchY/orientation, a planar lattice datum, and the cell cap.
 */
function validateLatticeDialogInputs(
    draft: LatticeDialogDraft,
    doc: import('../../../common/cad-document').NukeCadDocument | undefined
): DialogValidation<LatticeParams> {
    if (draft.source === '') {
        return { ok: false, error: 'Select a source feature.' };
    }
    const sourceFeature = doc?.features.find((f) => f.id === draft.source);
    // SOLID_PRODUCERS is the patterns' source set: pattern/mirror/lattice
    // sources fail this check, so nesting is rejected here (the backend
    // re-checks with its own clear error).
    if (sourceFeature === undefined || sourceFeature.suppressed || !SOLID_PRODUCERS.includes(sourceFeature.type)) {
        return {
            ok: false,
            error: 'Lattice source must be a solid-producing feature (pad/pocket/revolve/groove/sweep/pipe/loft/helicalSweep/primitive/import).'
        };
    }
    let rows = 0;
    let cols = 0;
    let rings = -1;
    if (draft.extents === 'grid') {
        rows = Number(draft.rowsText);
        cols = Number(draft.colsText);
        if (!Number.isInteger(rows) || rows < 1 || !Number.isInteger(cols) || cols < 1) {
            return { ok: false, error: 'Rows and columns must be positive integers.' };
        }
    } else {
        rings = Number(draft.ringsText);
        if (!Number.isInteger(rings) || rings < 0) {
            return { ok: false, error: 'Rings must be an integer >= 0.' };
        }
    }
    const cellCount = draft.extents === 'grid' ? rows * cols : 1 + 3 * rings * (rings + 1);
    if (cellCount > LATTICE_MAX_CELLS) {
        return {
            ok: false,
            error: `Lattice has ${cellCount} cells, above the ${LATTICE_MAX_CELLS}-cell limit; build it stepwise (multiple lattice features) instead.`
        };
    }
    const pitch = Number(draft.pitchText);
    if (!Number.isFinite(pitch) || pitch <= 0) {
        return { ok: false, error: 'Pitch must be a positive number.' };
    }
    const params: LatticeParams = { source: draft.source, latticeType: draft.latticeType, pitch };
    if (draft.extents === 'grid') {
        params.rows = rows;
        params.cols = cols;
    } else {
        params.rings = rings;
    }
    const pitchYText = draft.pitchYText.trim();
    if (pitchYText !== '') {
        if (draft.latticeType !== 'rectangular') {
            return { ok: false, error: 'Pitch Y is only valid for rectangular lattices.' };
        }
        const pitchY = Number(pitchYText);
        if (!Number.isFinite(pitchY) || pitchY <= 0) {
            return { ok: false, error: 'Pitch Y must be a positive number.' };
        }
        params.pitchY = pitchY;
    }
    if (draft.latticeType === 'hexagonal') {
        params.orientation = draft.orientation;
    }
    if (draft.datumId !== '') {
        const datum = doc?.datums.find((d) => d.id === draft.datumId);
        if (datum === undefined) {
            return { ok: false, error: `Unknown datum '${draft.datumId}'.` };
        }
        if (datum.kind === 'line2Point') {
            return { ok: false, error: `Datum '${draft.datumId}' is a line datum and cannot place a lattice.` };
        }
        params.datumId = draft.datumId;
    }
    const originXText = draft.originXText.trim();
    const originYText = draft.originYText.trim();
    const originX = originXText === '' ? 0 : Number(originXText);
    const originY = originYText === '' ? 0 : Number(originYText);
    if (!Number.isFinite(originX) || !Number.isFinite(originY)) {
        return { ok: false, error: 'Origin must be a [x, y] pair of finite numbers.' };
    }
    if (originX !== 0 || originY !== 0) {
        params.origin = [originX, originY] as [number, number];
    }
    const labelPrefix = draft.labelPrefix.trim();
    if (labelPrefix !== '') {
        params.labelPrefix = labelPrefix;
    }
    const scaleText = draft.scaleText.trim();
    if (scaleText !== '') {
        const scale = Number(scaleText);
        if (!Number.isFinite(scale) || scale <= 0) {
            return { ok: false, error: 'Scale must be a positive finite number.' };
        }
        // 1 (the default) is today's behavior exactly — omit it.
        if (scale !== 1) {
            params.scale = scale;
        }
    }
    return { ok: true, params };
}

/**
 * First cell names (`<prefix>_r<row>c<col>`, odd-r) for the lattice dialog's
 * live label preview: row-major for grids, axial enumeration (converted
 * axial→odd-r, sorted by row/col) for rings. Returns [] when the extents do
 * not parse so the preview simply hides.
 */
function latticePreviewCellNames(
    prefix: string,
    extents: 'grid' | 'rings',
    rows: number,
    cols: number,
    rings: number,
    limit = 8
): string[] {
    const cells: [number, number][] = [];
    if (extents === 'grid') {
        if (!Number.isInteger(rows) || rows < 1 || !Number.isInteger(cols) || cols < 1) {
            return [];
        }
        for (let row = 0; row < rows && cells.length < limit; row++) {
            for (let col = 0; col < cols && cells.length < limit; col++) {
                cells.push([row, col]);
            }
        }
    } else {
        if (!Number.isInteger(rings) || rings < 0) {
            return [];
        }
        const axial: [number, number][] = [];
        for (let q = -rings; q <= rings; q++) {
            for (let r = Math.max(-rings, -q - rings); r <= Math.min(rings, -q + rings); r++) {
                const col = q + Math.floor((r - (r & 1)) / 2);
                axial.push([r, col]);
            }
        }
        axial.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        for (const cell of axial.slice(0, limit)) {
            cells.push(cell);
        }
    }
    return cells.map(([row, col]) => `${prefix}_r${row}c${col}`);
}

/** String-state inputs of the hole wizard dialog. */
export interface HoleDialogInputs {
    readonly face: TopologyRef | undefined;
    readonly center: [number, number] | undefined;
    /** Additional centers on the same face as entered [u, v] text pairs. */
    readonly additionalCenterTexts: readonly (readonly [string, string])[];
    readonly diameterText: string;
    readonly depthText: string;
    readonly holeType: 'simple' | 'counterbore' | 'countersink' | 'counterdrill';
    readonly counterboreDiameterText: string;
    readonly counterboreDepthText: string;
    readonly countersinkDiameterText: string;
    readonly countersinkAngleText: string;
    readonly counterdrillDiameterText: string;
    readonly counterdrillDepthText: string;
    readonly taperAngleText: string;
    readonly drillPointAngleText: string;
    readonly thread: 'none' | 'cosmetic' | 'modeled';
}

/**
 * Hole wizard validation shared by the submit path and the ghosted preview.
 *
 * Returns the feature params without `bodyId`/`label` (the submit path adds
 * those); the preview carries the target body's history instead.
 */
export function validateHoleDialogInputs(inputs: HoleDialogInputs): DialogValidation<HoleParams> {
    if (inputs.face === undefined || inputs.center === undefined) {
        return { ok: false, error: 'Pick a planar face in the viewport to place the hole.' };
    }
    const additionalCenters: [number, number][] = [];
    for (const [index, pair] of inputs.additionalCenterTexts.entries()) {
        const uText = pair[0].trim();
        const vText = pair[1].trim();
        const u = Number(uText);
        const v = Number(vText);
        if (uText === '' || vText === '' || !Number.isFinite(u) || !Number.isFinite(v)) {
            return {
                ok: false,
                error: `Additional center ${index + 2} (index ${index + 1}): U and V must be finite numbers.`
            };
        }
        additionalCenters.push([u, v]);
    }
    const diameter = Number(inputs.diameterText);
    if (!Number.isFinite(diameter) || diameter <= 0) {
        return { ok: false, error: 'Diameter must be a positive number.' };
    }
    const params: HoleParams = { face: inputs.face, center: inputs.center, diameter };
    if (additionalCenters.length > 0) {
        params.additionalCenters = additionalCenters;
    }
    const depth = inputs.depthText.trim() === '' ? undefined : Number(inputs.depthText);
    if (depth !== undefined && (!Number.isFinite(depth) || depth <= 0)) {
        return { ok: false, error: 'Depth must be a positive number when provided.' };
    }
    if (inputs.holeType === 'simple' && depth !== undefined) {
        params.depth = depth;
    }
    if (inputs.holeType === 'counterbore') {
        const cbDiameter = Number(inputs.counterboreDiameterText);
        const cbDepth = Number(inputs.counterboreDepthText);
        if (!Number.isFinite(cbDiameter) || cbDiameter <= 0 || !Number.isFinite(cbDepth) || cbDepth <= 0) {
            return { ok: false, error: 'Counterbore diameter and depth must be positive numbers.' };
        }
        params.counterboreDiameter = cbDiameter;
        params.counterboreDepth = cbDepth;
    }
    if (inputs.holeType === 'countersink') {
        const csDiameter = Number(inputs.countersinkDiameterText);
        const csAngle = Number(inputs.countersinkAngleText);
        if (!Number.isFinite(csDiameter) || csDiameter <= 0) {
            return { ok: false, error: 'Countersink diameter must be a positive number.' };
        }
        if (!Number.isFinite(csAngle) || csAngle <= 0 || csAngle >= 90) {
            return { ok: false, error: 'Countersink angle must be in (0, 90) degrees.' };
        }
        params.countersinkDiameter = csDiameter;
        params.countersinkAngle = csAngle;
    }
    if (inputs.holeType === 'counterdrill') {
        const cdDiameter = Number(inputs.counterdrillDiameterText);
        const cdDepth = Number(inputs.counterdrillDepthText);
        if (!Number.isFinite(cdDiameter) || cdDiameter <= 0 || !Number.isFinite(cdDepth) || cdDepth <= 0) {
            return { ok: false, error: 'Counterdrill diameter and depth must be positive numbers.' };
        }
        params.counterdrillDiameter = cdDiameter;
        params.counterdrillDepth = cdDepth;
    }
    const taperText = inputs.taperAngleText.trim();
    if (taperText !== '') {
        const taper = Number(taperText);
        if (!Number.isFinite(taper) || taper <= 0 || taper > 45) {
            return { ok: false, error: 'Taper angle must be in (0, 45] degrees.' };
        }
        params.taperAngle = taper;
    }
    const drillPointText = inputs.drillPointAngleText.trim();
    if (drillPointText !== '') {
        const drillPoint = Number(drillPointText);
        if (!Number.isFinite(drillPoint) || drillPoint <= 0 || drillPoint >= 180) {
            return { ok: false, error: 'Drill point angle must be in (0, 180) degrees.' };
        }
        params.drillPointAngle = drillPoint;
    }
    if (inputs.thread === 'modeled') {
        // Modeled threads sweep the ISO profile as a helical cut: simple
        // blind holes only (a set depth, no taper/counterbore family).
        const modeledEligible = inputs.holeType === 'simple' && inputs.depthText.trim() !== '' && inputs.taperAngleText.trim() === '';
        if (!modeledEligible) {
            return { ok: false, error: 'Modeled threads require a simple blind hole (set a depth, no taper).' };
        }
    }
    if (inputs.thread !== 'none') {
        // 'modeled' lands with the schema wave (agent A2); the field name is
        // already contractual, so emit it through the untyped channel.
        (params as unknown as Record<string, unknown>).thread = inputs.thread;
    }
    return { ok: true, params };
}

/** Boolean body selection shared by the submit path and the ghosted preview. */
function validateBooleanDialogInputs(
    targetBody: string,
    toolBodies: readonly string[]
): DialogValidation<Pick<BooleanParams, 'targetBody' | 'toolBodies'>> {
    if (!targetBody) {
        return { ok: false, error: 'Select a target body.' };
    }
    if (toolBodies.length === 0) {
        return { ok: false, error: 'Select at least one tool body.' };
    }
    return { ok: true, params: { targetBody, toolBodies: [...toolBodies] } };
}

interface DimensionEditPopoverProps {
    dimension: SketchDimension;
    units: DocumentUnits | undefined;
    value: string;
    driving: boolean;
    onValueChange: (value: string) => void;
    onDrivingChange: (driving: boolean) => void;
    onApply: () => void;
    onDelete: () => void;
    onClose: () => void;
}

function DimensionEditPopover(props: DimensionEditPopoverProps): React.ReactElement {
    const { dimension, units, value, driving, onValueChange, onDrivingChange, onApply, onDelete, onClose } = props;
    return (
        <div className="cad-sketch-dimension-popover">
            <div className="cad-sketch-dimension-popover-title">{formatDimensionWithUnits(dimensionLabel(dimension.kind), units)}</div>
            <label className="cad-sketch-dimension-popover-row">
                Value
                <input
                    type="text"
                    value={value}
                    placeholder="value or param"
                    onChange={(e) => onValueChange(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                            onApply();
                        } else if (e.key === 'Escape') {
                            onClose();
                        }
                    }}
                    autoFocus
                />
            </label>
            <label className="cad-sketch-dimension-popover-row">
                <input type="checkbox" checked={driving} onChange={(e) => onDrivingChange(e.target.checked)} />
                Driving
            </label>
            <div className="cad-sketch-dimension-popover-actions">
                <button className="theia-button secondary" onClick={onApply}>
                    <span className="codicon codicon-check" /> Apply
                </button>
                <button className="theia-button secondary" onClick={onDelete}>
                    <span className="codicon codicon-trash" /> Delete
                </button>
                <button className="theia-button secondary" onClick={onClose}>
                    <span className="codicon codicon-close" /> Cancel
                </button>
            </div>
        </div>
    );
}

interface ParametersPanelProps {
    drag: DraggablePanelApi;
    parameters: Record<string, number>;
    dimensions: SketchDimension[];
    errors: Record<string, string>;
    onAdd: (name: string, value: number) => void;
    onRename: (oldName: string, newName: string) => void;
    onSet: (name: string, value: number) => void;
    onRemove: (name: string) => void;
    onClose: () => void;
}

function ParametersPanel(props: ParametersPanelProps): React.ReactElement {
    const { parameters, dimensions, errors, onAdd, onSet, onRemove, onClose } = props;
    const [newName, setNewName] = React.useState('');
    const [newValue, setNewValue] = React.useState('');
    const [editingName, setEditingName] = React.useState<string | undefined>();
    const [editValue, setEditValue] = React.useState('');

    const boundCount = (name: string): number => dimensions.filter((d) => d.parameter === name).length;

    const submitNew = (): void => {
        const name = newName.trim();
        const value = Number(newValue);
        if (name.length > 0 && Number.isFinite(value)) {
            onAdd(name, value);
            setNewName('');
            setNewValue('');
        }
    };

    const startEdit = (name: string): void => {
        setEditingName(name);
        setEditValue(String(parameters[name]));
    };

    const submitEdit = (): void => {
        if (editingName === undefined) {
            return;
        }
        const value = Number(editValue);
        if (Number.isFinite(value)) {
            onSet(editingName, value);
            setEditingName(undefined);
        }
    };

    return (
        <DraggableNukePanel drag={props.drag} className="cad-sketch-parameters-panel" title="Parameters" onClose={onClose}>
            <div className="cad-sketch-parameters-subtitle">Sketch values merge into the document parameter table on finish.</div>
            <div className="cad-sketch-parameters-list">
                {Object.entries(parameters).map(([name, value]) => (
                    <div key={name} className="cad-sketch-parameter-row">
                        {editingName === name ? (
                            <>
                                <span className="cad-sketch-parameter-name">{name}</span>
                                <input
                                    type="number"
                                    value={editValue}
                                    onChange={(e) => setEditValue(e.target.value)}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                            submitEdit();
                                        } else if (e.key === 'Escape') {
                                            setEditingName(undefined);
                                        }
                                    }}
                                    autoFocus
                                />
                            </>
                        ) : (
                            <>
                                <span className="cad-sketch-parameter-name">{name}</span>
                                <span className="cad-sketch-parameter-value">{value}</span>
                            </>
                        )}
                        <span className="cad-sketch-parameter-hint">{boundCount(name)} bound</span>
                        <div className="cad-sketch-parameter-actions">
                            <Tooltip content="Edit value" position="left">
                                <button className="theia-button secondary" onClick={() => startEdit(name)}>
                                    <span className="codicon codicon-edit" />
                                </button>
                            </Tooltip>
                            <Tooltip content="Delete" position="left">
                                <button className="theia-button secondary" onClick={() => onRemove(name)}>
                                    <span className="codicon codicon-trash" />
                                </button>
                            </Tooltip>
                        </div>
                        {errors[name] !== undefined && errors[name].length > 0 && (
                            <div className="cad-sketch-parameter-error">{errors[name]}</div>
                        )}
                    </div>
                ))}
            </div>
            <div className="cad-sketch-parameters-new">
                <input
                    type="text"
                    placeholder="name"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                            submitNew();
                        }
                    }}
                />
                <input
                    type="number"
                    placeholder="value"
                    value={newValue}
                    onChange={(e) => setNewValue(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                            submitNew();
                        }
                    }}
                />
                <button className="theia-button secondary" onClick={submitNew}>
                    <span className="codicon codicon-add" /> Add
                </button>
            </div>
        </DraggableNukePanel>
    );
}

interface DiagnosticsPopoverProps {
    drag: DraggablePanelApi;
    status: SketchStatus;
    session: SketchSession;
    controller: SketchModeController;
    referenceResults: import('../../../common/nuke-cad-protocol').ReferenceResolutionResult[];
    onRemoveRedundant: () => void;
    onClose: () => void;
}

function DiagnosticsPopover(props: DiagnosticsPopoverProps): React.ReactElement {
    const { status, controller, session, referenceResults, onRemoveRedundant, onClose } = props;
    const constraints = session.getConstraints();
    const primitives = session.getPrimitives();
    const active = controller.getDiagnosticHighlight();
    const isHighlighted = (kind: SketchDiagnosticKind, id?: string) => active?.kind === kind && active.id === id;
    const highlight = (kind: SketchDiagnosticKind, id?: string): void => {
        if (isHighlighted(kind, id)) {
            controller.clearDiagnosticHighlight();
        } else {
            controller.highlightDiagnostics(kind, id);
        }
    };
    const refCounts = countReferenceResults(referenceResults);

    return (
        <DraggableNukePanel drag={props.drag} className="cad-sketch-diagnostics-popover" title="Solver Diagnostics" onClose={onClose}>
            {(refCounts.matched > 0 || refCounts.ambiguous > 0 || refCounts.unmatched > 0) && (
                <div className="cad-sketch-diagnostics-section">
                    <div className="cad-sketch-diagnostics-title">References</div>
                    {refCounts.matched > 0 && (
                        <div className="cad-sketch-diagnostics-row">
                            <span className="cad-sketch-diagnostics-id">matched</span>
                            <span className="cad-sketch-diagnostics-kind">{refCounts.matched}</span>
                        </div>
                    )}
                    {refCounts.ambiguous > 0 && (
                        <div className="cad-sketch-diagnostics-row">
                            <span className="cad-sketch-diagnostics-id">ambiguous</span>
                            <span className="cad-sketch-diagnostics-kind">{refCounts.ambiguous}</span>
                        </div>
                    )}
                    {refCounts.unmatched > 0 && (
                        <div className="cad-sketch-diagnostics-row">
                            <span className="cad-sketch-diagnostics-id">unmatched</span>
                            <span className="cad-sketch-diagnostics-kind">{refCounts.unmatched}</span>
                        </div>
                    )}
                    {referenceResults
                        .filter((r) => r.status !== 'matched')
                        .map((r) => (
                            <div key={r.path} className="cad-sketch-diagnostics-row">
                                <span className="cad-sketch-diagnostics-id">{r.path}</span>
                                <span className="cad-sketch-diagnostics-kind">{r.status}</span>
                                <span className="cad-sketch-diagnostics-targets">
                                    {r.score !== undefined ? `score ${r.score.toFixed(3)}` : ''}
                                </span>
                            </div>
                        ))}
                </div>
            )}
            {(['conflicting', 'redundant'] as const).map((kind) => {
                const ids = status[kind];
                if (!ids.length) return null;
                const entries = ids.map((id) => ({ id, ...sketchDiagnosticDetails(id, kind, constraints, primitives) }));
                return (
                    <div key={kind} className="cad-sketch-diagnostics-section">
                        <div className="cad-sketch-diagnostics-title">
                            {kind === 'conflicting' ? 'Conflicting' : 'Redundant'} ({ids.length})
                            <button
                                type="button"
                                className="theia-button secondary"
                                aria-label={`Highlight all ${kind} constraints`}
                                aria-pressed={isHighlighted(kind)}
                                disabled={!entries.some((entry) => entry.canHighlight)}
                                onClick={() => highlight(kind)}
                            >
                                Highlight all
                            </button>
                        </div>
                        {entries.map(({ id, label, targets, explanation, canHighlight }) => (
                            <button
                                type="button"
                                key={id}
                                className="cad-sketch-diagnostic"
                                aria-pressed={isHighlighted(kind, id)}
                                disabled={!canHighlight}
                                onClick={() => highlight(kind, id)}
                            >
                                <span className="cad-sketch-diagnostic-title">
                                    <strong>{label}</strong>
                                    <span>{id}</span>
                                </span>
                                <span>{targets}</span>
                                <span className="cad-sketch-diagnostic-hint">{explanation}</span>
                                {canHighlight && (
                                    <span className="cad-sketch-diagnostic-action">
                                        {isHighlighted(kind, id) ? 'Clear highlight' : 'Highlight geometry'}
                                    </span>
                                )}
                            </button>
                        ))}
                    </div>
                );
            })}
            {status.conflicting.length === 0 &&
                status.redundant.length === 0 &&
                refCounts.matched === 0 &&
                refCounts.ambiguous === 0 &&
                refCounts.unmatched === 0 && <div className="cad-sketch-diagnostics-empty">No diagnostics to report.</div>}
            {status.redundant.length > 0 && (
                <div className="cad-sketch-diagnostics-section">
                    <Tooltip content="Delete every redundant constraint from the sketch" position="top">
                        <button className="theia-button secondary" onClick={onRemoveRedundant}>
                            Remove redundants ({status.redundant.length})
                        </button>
                    </Tooltip>
                </div>
            )}
        </DraggableNukePanel>
    );
}

function arityFor(kind: ConstraintToolKind): number {
    const map: Record<ConstraintToolKind, number> = {
        coincident: 2,
        fix: 1,
        horizontal: 1,
        vertical: 1,
        parallel: 2,
        perpendicular: 2,
        tangent: 2,
        equal: 2,
        concentric: 2,
        distance: 2,
        distanceX: 2,
        distanceY: 2,
        angle: 2,
        radius: 1,
        symmetry: 3,
        pointOnObject: 2,
        block: 1
    };
    return map[kind];
}

function labelForValue(kind: ConstraintToolKind): string {
    switch (kind) {
        case 'distance':
            return 'Distance';
        case 'distanceX':
            return 'Distance X';
        case 'distanceY':
            return 'Distance Y';
        case 'radius':
            return 'Radius / Diameter';
        case 'angle':
            return 'Angle (rad)';
        default:
            return 'Value';
    }
}

function dimensionLabel(kind: DimensionKind): string {
    switch (kind) {
        case 'distance':
            return 'Distance';
        case 'distanceH':
            return 'Horizontal Distance';
        case 'distanceV':
            return 'Vertical Distance';
        case 'angle':
            return 'Angle';
        case 'radius':
            return 'Radius';
        case 'diameter':
            return 'Diameter';
    }
}

/**
 * Append the document-unit suffix to a dimension text when the document
 * declares units; unitless documents render the text unchanged.
 */
export function formatDimensionWithUnits(text: string, units: DocumentUnits | undefined): string {
    return units === undefined ? text : `${text} ${units}`;
}

interface HintParts {
    /** Placement, auto-constraint, and reference counts (always info). */
    context: string[];
    /** Transient gesture feedback, rendered with its own severity. */
    transient?: string;
}

/**
 * Show tool guidance and transient hints on the left. Solver state
 * (conflicts/redundancy/DOF) belongs to the adjacent badges, not this text.
 */
function buildHintParts(status: SketchStatus, referenceCounts?: ReferenceCounts, guide?: string): HintParts {
    const context: string[] = [];
    // A failed gesture takes precedence over the normal placement instruction.
    if (guide !== undefined && status.hintKind !== 'warning') {
        context.push(guide);
    }
    if (referenceCounts !== undefined) {
        if (referenceCounts.ambiguous > 0) {
            context.push(`${referenceCounts.ambiguous} ambiguous ref${referenceCounts.ambiguous === 1 ? '' : 's'}`);
        }
        if (referenceCounts.unmatched > 0) {
            context.push(`${referenceCounts.unmatched} unmatched ref${referenceCounts.unmatched === 1 ? '' : 's'}`);
        }
    }
    if (status.lastAutoConstraints.length > 0) {
        const kinds = status.lastAutoConstraints.map((a) => a.kind).join(', ');
        context.push(`Auto: ${kinds}`);
    }
    return { context, transient: status.hint };
}

function hintTextOf(parts: HintParts): string {
    return [...parts.context, ...(parts.transient !== undefined ? [parts.transient] : [])].join(' · ');
}

interface ReferenceCounts {
    matched: number;
    ambiguous: number;
    unmatched: number;
}

function countReferenceResults(results: import('../../../common/nuke-cad-protocol').ReferenceResolutionResult[]): ReferenceCounts {
    return results.reduce(
        (acc, r) => {
            acc[r.status]++;
            return acc;
        },
        { matched: 0, ambiguous: 0, unmatched: 0 }
    );
}

function findConsumingFeature(
    document: import('../../../common/cad-document').NukeCadDocument | undefined,
    sketchId: string
): import('../../../common/cad-document').FeatureDef | undefined {
    // A feature consumes a sketch through sketchId or a loft's ordered
    // section list — mirror the backend's `_feature_sketch_ids`.
    return document?.features.find(
        (f) =>
            f.sketchId === sketchId ||
            (Array.isArray((f.params as Record<string, unknown>).sectionSketchIds) &&
                ((f.params as Record<string, unknown>).sectionSketchIds as unknown[]).includes(sketchId))
    );
}

function findExternalGeometryTargetFeature(
    document: import('../../../common/cad-document').NukeCadDocument
): import('../../../common/cad-document').FeatureDef | undefined {
    const solidFeatures: FeatureType[] = [
        ...SOLID_PRODUCERS,
        'fillet',
        'chamfer',
        'draft',
        'shell',
        'booleanFuse',
        'booleanCut',
        'booleanCommon'
    ];
    for (let i = document.features.length - 1; i >= 0; i--) {
        const feature = document.features[i];
        if (!feature.suppressed && solidFeatures.includes(feature.type)) {
            return feature;
        }
    }
    return undefined;
}

interface AutoDimensionInputProps {
    readonly controller: SketchModeController;
}

function AutoDimensionInput(props: AutoDimensionInputProps): React.ReactElement | null {
    const { controller } = props;
    const [value, setValue] = React.useState('');
    const inputRef = React.useRef<HTMLInputElement>(null);
    const inputState = controller.getAutoDimensionInput();

    React.useEffect(() => {
        setValue('');
    }, [inputState?.primitiveId]);

    React.useEffect(() => {
        if (inputState !== undefined) {
            inputRef.current?.focus();
            inputRef.current?.select();
        }
    }, [inputState]);

    if (inputState === undefined) {
        return null;
    }

    const label = inputState.kind === 'line' ? 'Length' : 'Radius';
    const apply = (): void => {
        const trimmed = value.trim();
        if (trimmed === '') {
            return;
        }
        const num = Number(trimmed);
        const effective = Number.isFinite(num) ? num : trimmed;
        void controller.applyAutoDimension(effective);
    };
    const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
        if (e.key === 'Enter') {
            apply();
        } else if (e.key === 'Escape') {
            controller.cancelAutoDimension();
        }
    };

    return (
        <div
            className="cad-sketch-auto-dimension"
            style={{ left: inputState.screenX, top: inputState.screenY }}
            onPointerDown={(e) => e.stopPropagation()}
        >
            <label>
                {label}
                <input
                    ref={inputRef}
                    type="text"
                    value={value}
                    placeholder="value or param"
                    onChange={(e) => setValue(e.target.value)}
                    onKeyDown={onKeyDown}
                    autoFocus
                />
            </label>
            <button className="theia-button secondary" onClick={apply}>
                <span className="codicon codicon-check" />
            </button>
            <button className="theia-button secondary" onClick={() => controller.cancelAutoDimension()}>
                <span className="codicon codicon-close" />
            </button>
        </div>
    );
}

interface ContextShortcutBarProps {
    readonly mode: 'document' | 'sketch';
    readonly anchor: { readonly x: number; readonly y: number };
    readonly documentStore: CadDocumentStore;
    readonly controller: SketchModeController;
    readonly onNewDocument?: () => void;
    readonly onNewSketch: () => void;
    readonly onStartFeatureCreation: (type: FeatureType) => void;
    readonly repeatResolution?: RepeatTargetResolution;
    readonly onActivateRepeat?: () => void;
    readonly onClose: () => void;
}

function ContextShortcutBar(props: ContextShortcutBarProps): React.ReactElement {
    const {
        mode,
        anchor,
        documentStore,
        controller,
        onNewDocument,
        onNewSketch,
        onStartFeatureCreation,
        repeatResolution,
        onActivateRepeat,
        onClose
    } = props;
    const barRef = React.useRef<HTMLDivElement>(null);
    const [position, setPosition] = React.useState<{ x: number; y: number }>(anchor);

    React.useEffect(() => {
        const bar = barRef.current;
        if (bar === null) {
            setPosition({ x: anchor.x, y: anchor.y });
            return;
        }
        const rect = bar.getBoundingClientRect();
        const parent =
            bar.offsetParent instanceof HTMLElement ? bar.offsetParent.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
        const parentWidth = parent.width > 0 ? parent.width : window.innerWidth;
        const parentHeight = parent.height > 0 ? parent.height : window.innerHeight;
        const clamped = clampPanelPosition(anchor.x, anchor.y, rect.width, rect.height, parentWidth, parentHeight, 24);
        setPosition({ x: clamped.left, y: clamped.top });
    }, [anchor]);

    React.useEffect(() => {
        const close = (): void => onClose();
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                close();
            }
        };
        window.addEventListener('pointerdown', close);
        window.addEventListener('keydown', onKey, true);
        return () => {
            window.removeEventListener('pointerdown', close);
            window.removeEventListener('keydown', onKey, true);
        };
    }, [onClose]);

    const active = controller.isActive;

    const execute = (action: () => void): void => {
        action();
        onClose();
    };

    const doc = documentStore.document;
    const selectedSketchId = documentStore.selection.selectedSketchId;
    const sketchSelected = selectedSketchId !== undefined;
    const hasBodies = doc !== undefined && doc.bodies.length > 0;
    const hasCurves = doc !== undefined && doc.curves.length > 0;
    const hasMultiTransformSources = ((): boolean => {
        if (doc === undefined) {
            return false;
        }
        const perBody = new Map<string, number>();
        for (const feature of doc.features) {
            if (
                !feature.suppressed &&
                (feature.type === 'linearPattern' || feature.type === 'circularPattern' || feature.type === 'mirror')
            ) {
                perBody.set(feature.body, (perBody.get(feature.body) ?? 0) + 1);
            }
        }
        return [...perBody.values()].some((count) => count >= 2);
    })();

    const sketchEntries = (
        <>
            {TOOLS.map((t) => (
                <Tooltip key={t.tool} content={`${t.label} (${t.key})`} position="bottom">
                    <button
                        className={`theia-button secondary cad-shortcut-bar-button ${controller.getTool() === t.tool ? 'active' : ''}`}
                        onClick={() => execute(() => controller.setTool(t.tool))}
                    >
                        <span className={`codicon ${t.icon}`} />
                    </button>
                </Tooltip>
            ))}
            <span className="cad-shortcut-bar-divider" />
            <Tooltip content={`Construction geometry (${controller.getConstruction() ? 'on' : 'off'})`} position="bottom">
                <button
                    className={`theia-button secondary cad-shortcut-bar-button ${controller.getConstruction() ? 'active' : ''}`}
                    onClick={() => execute(() => controller.setConstruction(!controller.getConstruction()))}
                >
                    <span className="codicon codicon-nuke-cad-construction" />
                </button>
            </Tooltip>
        </>
    );

    const documentEntries = (
        <>
            {repeatResolution !== undefined && (
                <Tooltip
                    content={
                        repeatResolution.status === 'ready'
                            ? repeatResolution.label
                            : `${repeatResolution.label}: ${repeatResolution.reason ?? CAD_COMMAND_REASONS.unavailable}`
                    }
                    position="bottom"
                >
                    <button
                        className="theia-button secondary cad-shortcut-bar-button cad-shortcut-bar-repeat"
                        aria-label={
                            repeatResolution.status === 'ready'
                                ? repeatResolution.label
                                : `${repeatResolution.label} — ${repeatResolution.reason ?? CAD_COMMAND_REASONS.unavailable}`
                        }
                        disabled={repeatResolution.status !== 'ready'}
                        aria-disabled={repeatResolution.status !== 'ready'}
                        onClick={() => {
                            // Q must close before a new dialog opens.
                            onClose();
                            onActivateRepeat?.();
                        }}
                    >
                        <span className="codicon codicon-refresh" />
                    </button>
                </Tooltip>
            )}
            <Tooltip
                content={documentStore.hasDocument ? `New Document: ${CAD_COMMAND_REASONS.documentOpen}` : 'New Document'}
                position="bottom"
            >
                <button
                    className="theia-button secondary cad-shortcut-bar-button"
                    disabled={onNewDocument === undefined || documentStore.hasDocument}
                    onClick={() => execute(() => onNewDocument?.())}
                >
                    <span className="codicon codicon-new-file" />
                </button>
            </Tooltip>
            <Tooltip content="New Sketch" position="bottom">
                <button className="theia-button secondary cad-shortcut-bar-button" onClick={() => execute(onNewSketch)}>
                    <span className="codicon codicon-nuke-cad-sketch" />
                </button>
            </Tooltip>
            <span className="cad-shortcut-bar-divider" />
            {(['pad', 'pocket', 'revolve', 'groove'] as FeatureType[]).map((type) => {
                const reason =
                    type === 'pocket' || type === 'groove'
                        ? sketchSelected && hasBodies
                            ? undefined
                            : CAD_COMMAND_REASONS.selectSketchAndBody
                        : sketchSelected
                          ? undefined
                          : CAD_COMMAND_REASONS.selectSketch;
                return (
                    <Tooltip key={type} content={reason ? `${capitalize(type)}: ${reason}` : capitalize(type)} position="bottom">
                        <button
                            className="theia-button secondary cad-shortcut-bar-button"
                            disabled={!sketchSelected || ((type === 'pocket' || type === 'groove') && !hasBodies)}
                            onClick={() => execute(() => onStartFeatureCreation(type))}
                        >
                            <span className={`codicon codicon-nuke-cad-${type}`} />
                        </button>
                    </Tooltip>
                );
            })}
            {(['sweep', 'pipe'] as FeatureType[]).map((type) => {
                const disabled = !hasCurves || (type === 'sweep' && !sketchSelected);
                const reason = disabled ? CAD_COMMAND_REASONS.sketchCurves : undefined;
                return (
                    <Tooltip key={type} content={reason ? `${capitalize(type)}: ${reason}` : capitalize(type)} position="bottom">
                        <button
                            className="theia-button secondary cad-shortcut-bar-button"
                            disabled={disabled}
                            onClick={() => execute(() => onStartFeatureCreation(type))}
                        >
                            <span className={`codicon codicon-nuke-cad-${type}`} />
                        </button>
                    </Tooltip>
                );
            })}
            <Tooltip content={(doc?.sketches.length ?? 0) < 2 ? `Loft: ${CAD_COMMAND_REASONS.twoSketches}` : 'Loft'} position="bottom">
                <button
                    className="theia-button secondary cad-shortcut-bar-button"
                    disabled={(doc?.sketches.length ?? 0) < 2}
                    onClick={() => execute(() => onStartFeatureCreation('loft'))}
                >
                    <span className="codicon codicon-nuke-cad-loft" />
                </button>
            </Tooltip>
            <Tooltip content={!sketchSelected ? `Helical Sweep: ${CAD_COMMAND_REASONS.selectSketch}` : 'Helical Sweep'} position="bottom">
                <button
                    className="theia-button secondary cad-shortcut-bar-button"
                    disabled={!sketchSelected}
                    onClick={() => execute(() => onStartFeatureCreation('helicalSweep'))}
                >
                    <span className="codicon codicon-nuke-cad-helix" />
                </button>
            </Tooltip>
            <Tooltip content="Primitive" position="bottom">
                <button
                    className="theia-button secondary cad-shortcut-bar-button"
                    onClick={() => execute(() => onStartFeatureCreation('primitive'))}
                >
                    <span className="codicon codicon-nuke-cad-primitive" />
                </button>
            </Tooltip>
            <span className="cad-shortcut-bar-divider" />
            {(['fillet', 'chamfer', 'draft', 'shell', 'defeature'] as FeatureType[]).map((type) => (
                <Tooltip
                    key={type}
                    content={!hasBodies ? `${capitalize(type)}: ${CAD_COMMAND_REASONS.bodyFirst}` : capitalize(type)}
                    position="bottom"
                >
                    <button
                        className="theia-button secondary cad-shortcut-bar-button"
                        disabled={!hasBodies}
                        onClick={() => execute(() => onStartFeatureCreation(type))}
                    >
                        <span className={`codicon codicon-nuke-cad-${type}`} />
                    </button>
                </Tooltip>
            ))}
            <Tooltip content={!hasBodies ? `Translate: ${CAD_COMMAND_REASONS.bodyFirst}` : 'Translate'} position="bottom">
                <button
                    className="theia-button secondary cad-shortcut-bar-button"
                    disabled={!hasBodies}
                    onClick={() => execute(() => onStartFeatureCreation('translate'))}
                >
                    <span className="codicon codicon-nuke-cad-move" />
                </button>
            </Tooltip>
            <span className="cad-shortcut-bar-divider" />
            {(['linearPattern', 'circularPattern', 'mirror', 'multiTransform', 'lattice', 'hole'] as FeatureType[]).map((type) => (
                <Tooltip
                    key={type}
                    content={
                        type === 'multiTransform'
                            ? hasMultiTransformSources
                                ? capitalize(type)
                                : `${capitalize(type)}: ${CAD_COMMAND_REASONS.twoTransformSources}`
                            : !hasBodies
                              ? `${capitalize(type)}: ${CAD_COMMAND_REASONS.bodyFirst}`
                              : capitalize(type)
                    }
                    position="bottom"
                >
                    <button
                        className="theia-button secondary cad-shortcut-bar-button"
                        disabled={type === 'multiTransform' ? !hasMultiTransformSources : !hasBodies}
                        onClick={() => execute(() => onStartFeatureCreation(type))}
                    >
                        <span
                            className={`codicon codicon-nuke-cad-${type === 'hole' ? 'hole' : type.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}`}
                        />
                    </button>
                </Tooltip>
            ))}
        </>
    );

    return (
        <div
            ref={barRef}
            className="cad-shortcut-bar"
            style={{ left: position.x, top: position.y }}
            onPointerDown={(e) => e.stopPropagation()}
        >
            {active && mode === 'sketch' ? sketchEntries : documentEntries}
        </div>
    );
}
