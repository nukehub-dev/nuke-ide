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
 * Standalone Pocket, Revolve/Groove, Fillet, and Chamfer editors modeled on
 * the Pad dialog. The components are props-only: the host owns the draft,
 * the target body, viewport picking, the debounced preview, and the commit.
 * `onDraftChange` accepts a complete draft or a reducer over the latest
 * draft, so deferred/multi-ref pick callbacks never overwrite concurrent
 * edits. `onConfirm` receives the validated schema params and returns `false`
 * (or a promise of `false`) to keep the draft open after a refused commit;
 * returning anything else means the host accepted and closes.
 *
 * Draft state, validation, serialization, and preview classification live in
 * `feature-editor-drafts.ts`; this file only lays out fields, schematic
 * diagrams, and the always-reachable footer (preview status and Create/Save
 * plus Cancel stay outside the scrollable body).
 *
 * @module nuke-cad/browser/widgets/cad-viewport
 */

import * as React from '@theia/core/shared/react';
import { NukeCheckbox, NukeDialog, NukeFormRow, NukeSelect } from 'nuke-essentials/lib/theme/browser/components';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components/tooltip';
import type { ExtrudeParams, FeatureType, FilletParams, NukeCadDocument, RevolveParams } from '../../../common/cad-document';
import { validateTopologyRef, type TopologyRef } from '../../../common/topology-refs';
import {
    dimensionHandleViewDisabledReason,
    type DimensionHandleCallbacks,
    type DimensionHandleDescriptor,
    type DimensionHandleScaling,
    type DimensionHandleUpdate
} from './dimension-handle';
import {
    dimensionHandleDescriptorFromAnchor,
    filletDraftWithHandleText,
    pocketDraftWithHandleText,
    resolveFilletAnchor,
    resolvePocketAnchor,
    type DimensionAnchorResolution,
    type DimensionHandleViewAvailability,
    type FilletPrePreviewSource,
    type ResolvedSketchPlane
} from './dimension-anchors';
import { headerRegionTarget, useDraggablePanel } from './draggable-panel';
import {
    chamferDraft,
    chamferPreviewForDraft,
    edgeListKeys,
    featurePreviewStatusText,
    filletDraft,
    filletPreviewForDraft,
    isFullRevolutionAngle,
    pocketPreviewForDraft,
    removeEdgeAt,
    revolvePreviewForDraft,
    validateChamfer,
    validateFillet,
    validatePocket,
    validateRevolveEditor,
    type ChamferDraft,
    type ChamferEditorMode,
    type DraftUpdate,
    type FilletDraft,
    type PocketDraft,
    type RevolveDraft
} from './feature-editor-drafts';
import type { FeatureEditorPrefill } from './selection-action-context';
import type { ParsedTessData } from './tess-reuse';

export const DIMENSION_ADJUSTMENT_NOT_CONNECTED_REASON = 'Viewport adjustment is not connected in this view.';
export const DIMENSION_ADJUSTMENT_PICKING_REASON = 'Finish or cancel the active viewport pick before adjusting in the viewport.';

const header = headerRegionTarget('.nuke-dialog-header');
// Matches the FeatureCreationDialog body selector's new-body sentinel.
const NEW_BODY_VALUE = '__new_body__';

interface BodyOption {
    readonly value: string;
    readonly label: string;
}

function bodyOptionsOf(options: readonly BodyOption[] | undefined, allowNewBody: boolean | undefined): BodyOption[] {
    return (options ?? []).filter((option) => allowNewBody === true || (option.value !== NEW_BODY_VALUE && option.value !== ''));
}

function hasExistingBody(bodyId: string | undefined): boolean {
    return bodyId !== undefined && bodyId !== '' && bodyId !== NEW_BODY_VALUE;
}

function editorDialogClassName(name: string, dragged: boolean, adjusting = false): string {
    const classes = `cad-pad-dialog cad-feature-editor-dialog cad-feature-editor-dialog-${name}${
        adjusting ? ' cad-dimension-adjusting' : ''
    }`;
    return dragged ? `${classes} nuke-dialog-dragged` : classes;
}

/** Host-owned shell props shared by all four editors. */
export interface FeatureEditorDialogProps {
    /** Present in edit mode: header reads Edit…, the body is shown as text, and the footer reads Save. */
    readonly editFeatureId?: string;
    /** Selected target body id (create mode). */
    readonly bodyId?: string;
    /** Target-body options for create mode, including any host new-body sentinel entry when allowed. */
    readonly bodyOptions?: readonly BodyOption[];
    /** Target body name shown instead of the selector in edit mode. */
    readonly targetBodyLabel?: string;
    readonly onBodyIdChange?: (bodyId: string) => void;
    /** Up-to-body limit options; falls back to `bodyOptions`. Always treated as real bodies (no sentinel). */
    readonly limitBodyOptions?: readonly BodyOption[];
    /** Feature/body label field; rendered only in create mode when `onLabelChange` is provided. */
    readonly label?: string;
    readonly onLabelChange?: (label: string) => void;
    /** Real document unit when the host declares one; otherwise values are honestly labelled model units. */
    readonly unitLabel?: string;
    /** Selected sketch id for Pocket/Revolve preview classification (and the Create guard in create mode). */
    readonly sketchId?: string;
    /** Resolved sketch display name; falls back to `sketchId` when omitted. */
    readonly sketchLabel?: string;
    /** A viewport pick owned by this editor is active: Escape goes to the pick, Create disables. */
    readonly isPicking?: boolean;
    /** Host refusal reason (no sketch, no bodies, …): shown as an alert and disables Create/Save. */
    readonly disabledReason?: string;
    /** Host commit-refusal message shown after `onConfirm` returned false. */
    readonly submitError?: string;
    readonly previewEnabled?: boolean;
    readonly onPreviewEnabledChange?: (enabled: boolean) => void;
    /** Host preview lifecycle text (`Building…`, `Ready`, a build failure). */
    readonly previewStatus?: string;
    /** Valid-but-unpreviewable reason (non-blind end, groove without a body, …). */
    readonly previewUnavailableReason?: string;
    readonly onCancel: () => void;
    /** Plain document snapshot for anchor resolution (host-owned; never a store reference). */
    readonly document?: NukeCadDocument;
    readonly documentEpoch?: number;
    readonly revision?: number;
    /** Current display tessellation generation, used as descriptor geometry provenance. */
    readonly meshGeneration?: number;
    /** Current viewport tessellation; used as pre-feature edge source for create-mode Fillet adjustment. */
    readonly tessData?: ParsedTessData;
    /** Verified fixed pre-feature edge source for edit-mode Fillet adjustment; final meshes are rejected. */
    readonly filletPreFeatureSource?: FilletPrePreviewSource;
    /** Reject unsupported transformed assembly instance poses. */
    readonly transformedInstance?: boolean;
    /** Assembly occurrence scope for Fillet edge resolution. */
    readonly occurrenceId?: string;
    /** Optional already-resolved sketch frame (otherwise resolved from document datums). */
    readonly resolvedSketchPlane?: ResolvedSketchPlane;
    /** Display-state restrictions supplied by the viewport coordinator. */
    readonly dimensionHandleView?: DimensionHandleViewAvailability;
    /** Display/draft decimal precision preference; defaults to the shared handle default. */
    readonly lengthDecimals?: number;
    /** Latest active handle descriptor; undefined on leave/cancel/close/unmount. */
    readonly onDimensionHandleChange?: (descriptor: DimensionHandleDescriptor | undefined) => void;
    /** Optional pointer-drag lifecycle notification for the coordinator. */
    readonly onDimensionHandleDraggingChange?: (dragging: boolean) => void;
    /** Internal host hook: immediately invalidate debounced preview tokens on drag updates. */
    readonly onInvalidatePreview?: () => void;
}

export interface PocketDialogProps extends FeatureEditorDialogProps {
    readonly draft: PocketDraft;
    readonly onDraftChange: (update: DraftUpdate<PocketDraft>) => void;
    readonly onConfirm: (params: ExtrudeParams) => boolean | Promise<boolean> | void;
    readonly onStartFacePick?: (callback: (ref: TopologyRef) => void) => void;
    readonly onCancelPick?: () => void;
}

export interface RevolveDialogProps extends FeatureEditorDialogProps {
    /** `groove` renders the subtractive variant on an existing body; `revolve` is additive. */
    readonly variant?: 'revolve' | 'groove';
    readonly draft: RevolveDraft;
    readonly onDraftChange: (update: DraftUpdate<RevolveDraft>) => void;
    readonly onConfirm: (params: RevolveParams) => boolean | Promise<boolean> | void;
    readonly onStartFacePick?: (callback: (ref: TopologyRef) => void) => void;
    readonly onCancelPick?: () => void;
}

export interface FilletDialogProps extends FeatureEditorDialogProps {
    readonly draft: FilletDraft;
    readonly onDraftChange: (update: DraftUpdate<FilletDraft>) => void;
    readonly onConfirm: (params: FilletParams) => boolean | Promise<boolean> | void;
    readonly onStartEdgePick?: (callback: (ref: TopologyRef) => void, tangentChain: boolean) => void;
    readonly onCancelPick?: () => void;
}

export interface ChamferDialogProps extends FeatureEditorDialogProps {
    readonly draft: ChamferDraft;
    readonly onDraftChange: (update: DraftUpdate<ChamferDraft>) => void;
    readonly onConfirm: (params: FilletParams) => boolean | Promise<boolean> | void;
    readonly onStartEdgePick?: (callback: (ref: TopologyRef) => void, tangentChain: boolean) => void;
    readonly onCancelPick?: () => void;
}

/** Narrow validated create-mode prefill consumed by the migrated editors. */
export interface ResolvedFeatureEditorPrefill {
    readonly bodyId: string;
    readonly edges: readonly TopologyRef[];
    readonly tangentChain: false;
}

/**
 * Validate a host prefill against the target editor type and current document
 * bodies. Invalid/mismatched prefills are ignored so normal defaults remain.
 */
export function resolveFeatureEditorPrefill(
    type: FeatureType | undefined,
    prefill: FeatureEditorPrefill | undefined,
    availableBodyIds: readonly string[]
): ResolvedFeatureEditorPrefill | undefined {
    if (prefill === undefined || prefill === null || (type !== 'fillet' && type !== 'chamfer')) {
        return undefined;
    }
    if (
        prefill.type !== type ||
        prefill.tangentChain !== false ||
        typeof prefill.bodyId !== 'string' ||
        prefill.bodyId.length === 0 ||
        !availableBodyIds.includes(prefill.bodyId) ||
        !Array.isArray(prefill.edges) ||
        prefill.edges.length === 0
    ) {
        return undefined;
    }
    const edges: TopologyRef[] = [];
    for (const edge of prefill.edges) {
        if (edge === null || typeof edge !== 'object' || edge.kind !== 'edge' || !validateTopologyRef(edge).valid) {
            return undefined;
        }
        edges.push(JSON.parse(JSON.stringify(edge)) as TopologyRef);
    }
    return { bodyId: prefill.bodyId, edges, tangentChain: false };
}

/**
 * Seed a create-mode Fillet/Chamfer draft with the exact prefilled edges while
 * keeping the normal radius/distance/mode defaults and tangentChain false.
 */
export function prefilledEditorDraft(type: 'fillet' | 'chamfer', prefill: ResolvedFeatureEditorPrefill): FilletDraft | ChamferDraft {
    if (type === 'fillet') {
        return { ...filletDraft({ edges: [...prefill.edges] }), tangentChain: false };
    }
    return { ...chamferDraft({ edges: [...prefill.edges] }), tangentChain: false };
}

/** Minimal document-store surface needed by the editor-side descriptor lifecycle. */
export interface DimensionDocumentStoreSource {
    readonly document?: NukeCadDocument;
    readonly documentEpoch?: number;
    readonly revision?: number;
    readonly onChange?: (listener: () => void) => () => void;
}

export interface CadDocumentSnapshot {
    readonly document?: NukeCadDocument;
    readonly documentEpoch: number;
    readonly revision: number;
}

function nonNegativeInteger(value: number | undefined): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
}

/** Read a document snapshot and rerender the editor when the store emits a change. */
export function useCadDocumentSnapshot(documentStore: DimensionDocumentStoreSource | undefined): CadDocumentSnapshot {
    const [, setVersion] = React.useState(0);
    React.useEffect(() => {
        if (documentStore === undefined || typeof documentStore.onChange !== 'function') {
            return undefined;
        }
        return documentStore.onChange(() => setVersion((version) => version + 1));
    }, [documentStore]);
    return {
        document: documentStore?.document,
        documentEpoch: nonNegativeInteger(documentStore?.documentEpoch),
        revision: nonNegativeInteger(documentStore?.revision)
    };
}

export interface DimensionAdjustmentAvailability {
    readonly available: boolean;
    readonly reason?: string;
}

/** Decide whether the dimension handle can be opened or dragged from this editor state. */
export function resolveDimensionAdjustmentAvailability(input: {
    readonly resolution: DimensionAnchorResolution;
    readonly view?: DimensionHandleViewAvailability;
    readonly picking?: boolean;
    readonly connected: boolean;
}): DimensionAdjustmentAvailability {
    if (!input.resolution.ok) {
        return { available: false, reason: input.resolution.unavailableReason };
    }
    const viewReason = dimensionHandleViewDisabledReason(input.view ?? {});
    if (viewReason !== undefined) {
        return { available: false, reason: viewReason };
    }
    if (input.picking === true) {
        return { available: false, reason: DIMENSION_ADJUSTMENT_PICKING_REASON };
    }
    if (!input.connected) {
        return { available: false, reason: DIMENSION_ADJUSTMENT_NOT_CONNECTED_REASON };
    }
    return { available: true };
}

/** Escape ownership: active picks cancel first, drag defers, adjustment leaves, then the draft closes. */
export type EditorEscapeAction = 'cancel-pick' | 'defer-to-drag' | 'leave-adjustment' | 'cancel-dialog';

export function resolveEditorEscapeAction(input: {
    readonly isPicking?: boolean;
    readonly adjustmentActive?: boolean;
    readonly adjustmentDragging?: boolean;
}): EditorEscapeAction {
    if (input.isPicking === true) {
        return 'cancel-pick';
    }
    if (input.adjustmentActive === true) {
        return input.adjustmentDragging === true ? 'defer-to-drag' : 'leave-adjustment';
    }
    return 'cancel-dialog';
}

/** Stable descriptor content key used to avoid redundant emissions on parent rerenders. */
export function dimensionHandleDescriptorSignature(descriptor: DimensionHandleDescriptor): string {
    const parts: Array<string | number | boolean | null> = [
        descriptor.valid,
        descriptor.valid ? '' : descriptor.disabledReason,
        descriptor.editorToken,
        descriptor.documentEpoch,
        descriptor.revision,
        descriptor.geometryGeneration,
        descriptor.fieldKind,
        descriptor.scaling,
        descriptor.text,
        descriptor.label ?? '',
        descriptor.unitLabel ?? '',
        descriptor.decimals ?? '',
        descriptor.draftDecimals ?? '',
        descriptor.minimum ?? ''
    ];
    if (descriptor.valid) {
        parts.push(
            descriptor.anchor.x,
            descriptor.anchor.y,
            descriptor.anchor.z,
            descriptor.direction.x,
            descriptor.direction.y,
            descriptor.direction.z,
            descriptor.value
        );
    }
    return JSON.stringify(parts);
}

/** Build the plain editor descriptor from a resolved anchor using sanitized provenance. */
export function buildEditorDimensionHandleDescriptor(input: {
    readonly resolution: DimensionAnchorResolution;
    readonly editorToken: string;
    readonly documentEpoch: number;
    readonly revision: number;
    readonly geometryGeneration?: number;
    readonly text: string;
    readonly unitLabel?: string;
    readonly decimals?: number;
    readonly view?: DimensionHandleViewAvailability;
    readonly callbacks: DimensionHandleCallbacks;
}): DimensionHandleDescriptor {
    return dimensionHandleDescriptorFromAnchor(
        input.resolution,
        {
            editorToken: input.editorToken,
            documentEpoch: nonNegativeInteger(input.documentEpoch),
            revision: nonNegativeInteger(input.revision),
            geometryGeneration: nonNegativeInteger(input.geometryGeneration),
            text: input.text,
            callbacks: input.callbacks,
            ...(input.unitLabel !== undefined ? { unitLabel: input.unitLabel } : {}),
            ...(input.decimals !== undefined ? { decimals: input.decimals, draftDecimals: input.decimals } : {})
        },
        input.view ?? {}
    );
}

/**
 * Route a handle field update through the editor's normal draft updater and
 * invalidate any pending preview request before the draft changes.
 */
export function createDimensionHandleUpdateHandler<TDraft>(input: {
    readonly onDraftChange: (update: DraftUpdate<TDraft>) => void;
    readonly withHandleText: (draft: TDraft, text: string) => TDraft;
    readonly onInvalidatePreview?: () => void;
}): (update: DimensionHandleUpdate) => void {
    return (update) => {
        input.onInvalidatePreview?.();
        input.onDraftChange((previous) => input.withHandleText(previous, update.text));
    };
}

export interface UseDimensionAdjustmentOptions {
    readonly resolution: DimensionAnchorResolution;
    readonly editorToken: string;
    readonly documentEpoch: number;
    readonly revision: number;
    readonly geometryGeneration?: number;
    readonly text: string;
    readonly unitLabel?: string;
    readonly decimals?: number;
    readonly view?: DimensionHandleViewAvailability;
    readonly picking?: boolean;
    readonly connected: boolean;
    readonly onUpdateDraft: (update: DimensionHandleUpdate) => void;
    readonly onDimensionHandleChange?: (descriptor: DimensionHandleDescriptor | undefined) => void;
    readonly onDimensionHandleDraggingChange?: (dragging: boolean) => void;
}

export interface DimensionAdjustmentApi {
    readonly active: boolean;
    readonly dragging: boolean;
    readonly available: boolean;
    readonly unavailableReason?: string;
    readonly enter: () => void;
    readonly leave: () => void;
    readonly toggle: () => void;
}

/** Own one editor's adjustment mode and emit its descriptor lifecycle. */
export function useDimensionAdjustment(options: UseDimensionAdjustmentOptions): DimensionAdjustmentApi {
    const [active, setActive] = React.useState(false);
    const [dragging, setDraggingState] = React.useState(false);
    const draggingRef = React.useRef(false);
    const availability = resolveDimensionAdjustmentAvailability({
        resolution: options.resolution,
        view: options.view,
        picking: options.picking,
        connected: options.connected
    });
    const availabilityRef = React.useRef(availability);
    availabilityRef.current = availability;
    const updateDraftRef = React.useRef(options.onUpdateDraft);
    updateDraftRef.current = options.onUpdateDraft;
    const handleChangeRef = React.useRef(options.onDimensionHandleChange);
    handleChangeRef.current = options.onDimensionHandleChange;
    const draggingChangeRef = React.useRef(options.onDimensionHandleDraggingChange);
    draggingChangeRef.current = options.onDimensionHandleDraggingChange;

    const callbacks = React.useMemo<DimensionHandleCallbacks>(
        () => ({
            applyUpdate: (update) => updateDraftRef.current(update),
            setDragging: (value) => {
                if (draggingRef.current === value) {
                    return;
                }
                draggingRef.current = value;
                setDraggingState(value);
                draggingChangeRef.current?.(value);
            }
        }),
        []
    );

    const descriptor = React.useMemo<DimensionHandleDescriptor | undefined>(() => {
        if (!active || !availability.available) {
            return undefined;
        }
        return buildEditorDimensionHandleDescriptor({
            resolution: options.resolution,
            editorToken: options.editorToken,
            documentEpoch: options.documentEpoch,
            revision: options.revision,
            geometryGeneration: options.geometryGeneration,
            text: options.text,
            unitLabel: options.unitLabel,
            decimals: options.decimals,
            view: options.view,
            callbacks
        });
    }, [
        active,
        availability.available,
        options.resolution,
        options.editorToken,
        options.documentEpoch,
        options.revision,
        options.geometryGeneration,
        options.text,
        options.unitLabel,
        options.decimals,
        options.view,
        callbacks
    ]);
    const descriptorRef = React.useRef(descriptor);
    descriptorRef.current = descriptor;
    const signature = descriptor === undefined ? '' : dimensionHandleDescriptorSignature(descriptor);

    React.useEffect(() => {
        if (!active) {
            return undefined;
        }
        return () => {
            handleChangeRef.current?.(undefined);
            if (draggingRef.current) {
                draggingRef.current = false;
                setDraggingState(false);
                draggingChangeRef.current?.(false);
            }
        };
    }, [active]);

    React.useEffect(() => {
        if (!active || descriptorRef.current === undefined) {
            return;
        }
        handleChangeRef.current?.(descriptorRef.current);
    }, [active, signature]);

    React.useEffect(() => {
        if (active && !availability.available) {
            setActive(false);
        }
    }, [active, availability.available]);

    const enter = React.useCallback((): void => {
        if (availabilityRef.current.available) {
            setActive(true);
        }
    }, []);
    const leave = React.useCallback((): void => {
        setActive(false);
        setDraggingState(false);
        if (draggingRef.current) {
            draggingRef.current = false;
            draggingChangeRef.current?.(false);
        }
    }, []);
    const toggle = React.useCallback((): void => {
        if (active) {
            leave();
        } else {
            enter();
        }
    }, [active, leave, enter]);

    return {
        active,
        dragging,
        available: availability.available,
        ...(availability.reason !== undefined ? { unavailableReason: availability.reason } : {}),
        enter,
        leave,
        toggle
    };
}

export interface DimensionAdjustmentFocusApi {
    readonly adjustButtonRef: React.RefObject<HTMLButtonElement | null>;
    readonly dimensionInputRef: React.RefObject<HTMLInputElement | null>;
    readonly focusAdjustTarget: () => void;
}

/** Shared focus-return target for leaving viewport adjustment. */
export function useDimensionAdjustmentFocus(): DimensionAdjustmentFocusApi {
    const adjustButtonRef = React.useRef<HTMLButtonElement | null>(null);
    const dimensionInputRef = React.useRef<HTMLInputElement | null>(null);
    const focusAdjustTarget = React.useCallback((): void => {
        const focus = (): void => {
            const button = adjustButtonRef.current;
            if (button !== null && !button.disabled) {
                button.focus();
                return;
            }
            dimensionInputRef.current?.focus();
        };
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(focus);
        } else {
            focus();
        }
    }, []);
    return { adjustButtonRef, dimensionInputRef, focusAdjustTarget };
}

/** Keep a draft offset from the centered dialog when adjustment starts untouched. */
export function dimensionAdjustmentDialogStyle(
    adjustmentActive: boolean,
    draggedStyle: React.CSSProperties | undefined
): React.CSSProperties | undefined {
    if (draggedStyle !== undefined) {
        return draggedStyle;
    }
    if (!adjustmentActive) {
        return undefined;
    }
    return {
        position: 'absolute',
        left: '12px',
        bottom: '12px',
        top: 'auto',
        right: 'auto',
        maxWidth: 'calc(100% - 24px)',
        maxHeight: 'calc(100% - 24px)'
    };
}

export interface DimensionAdjustButtonProps {
    readonly adjustment: DimensionAdjustmentApi;
    readonly fieldLabel: string;
    readonly idPrefix: string;
    readonly onToggle: () => void;
    readonly buttonRef?: React.Ref<HTMLButtonElement>;
}

export function DimensionAdjustButton(props: DimensionAdjustButtonProps): React.ReactElement {
    const reasonId = `${props.idPrefix}-adjust-reason`;
    const disabled = !props.adjustment.available && !props.adjustment.active;
    return (
        <button
            ref={props.buttonRef}
            type="button"
            className="theia-button secondary cad-feature-editor-adjust"
            aria-label={`Adjust ${props.fieldLabel.toLowerCase()} in viewport`}
            aria-pressed={props.adjustment.active}
            aria-describedby={props.adjustment.unavailableReason !== undefined ? reasonId : undefined}
            disabled={disabled}
            onClick={props.onToggle}
        >
            <span aria-hidden="true" className="codicon codicon-target" />{' '}
            {props.adjustment.active ? 'Adjusting in viewport' : 'Adjust in viewport'}
        </button>
    );
}

export interface DimensionAdjustmentStatusProps {
    readonly adjustment: DimensionAdjustmentApi;
    readonly idPrefix: string;
    readonly dragged: boolean;
    readonly onLeave: () => void;
    readonly onResetPosition: () => void;
}

export function DimensionAdjustmentStatus(props: DimensionAdjustmentStatusProps): React.ReactElement | null {
    const reason = props.adjustment.unavailableReason;
    const showActions = props.adjustment.active || props.dragged;
    if (reason === undefined && !showActions) {
        return null;
    }
    return (
        <>
            {reason !== undefined && (
                <div id={`${props.idPrefix}-adjust-reason`} className="cad-pad-hint cad-feature-editor-adjust-reason" role="status">
                    {reason}
                </div>
            )}
            {showActions && (
                <div className="cad-pad-line cad-feature-editor-adjust-actions">
                    {props.adjustment.active && (
                        <span className="cad-pad-hint" role="status">
                            Adjusting in viewport. Drag the handle; Escape leaves adjustment.
                        </span>
                    )}
                    {props.adjustment.active && (
                        <button type="button" className="theia-button secondary cad-feature-editor-exit-adjust" onClick={props.onLeave}>
                            <span aria-hidden="true" className="codicon codicon-close" /> Exit adjustment
                        </button>
                    )}
                    {props.dragged && (
                        <button
                            type="button"
                            className="theia-button secondary cad-feature-editor-reset-position"
                            onClick={props.onResetPosition}
                        >
                            Reset Position
                        </button>
                    )}
                </div>
            )}
        </>
    );
}

function useFeatureEditorDrag() {
    return useDraggablePanel({ canDrag: header, canResetFrom: header });
}

function useEditorErrorFocus(): {
    readonly fields: React.RefObject<HTMLDivElement | null>;
    readonly focusError: () => void;
} {
    const fields = React.useRef<HTMLDivElement>(null);
    const focusError = React.useCallback((): void => {
        // The edge-list error only renders after the first submit attempt, so
        // fall back to the pick button (always in the DOM) on that first pass.
        const target =
            fields.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ??
            fields.current?.querySelector<HTMLElement>('.cad-feature-editor-pick');
        target?.focus();
    }, []);
    return { fields, focusError };
}

/**
 * Escape cancels an active pick or leaves viewport adjustment before closing
 * the draft. While a drag is active the coordinator's drag surface owns the
 * first Escape (it calls the descriptor's `setDragging` hook and stops the
 * event); this listener simply defers. The dialog keeps `closeOnEscape={false}`
 * so a state update can never hand the same Escape press to NukeDialog's close
 * path. An open select list consumes Escape itself first.
 */
export function useEditorEscape(
    isPicking: boolean | undefined,
    onCancelPick: (() => void) | undefined,
    onCancel: () => void,
    adjustment?: {
        readonly active: boolean;
        readonly dragging: boolean;
        readonly onLeave: () => void;
    }
): void {
    const adjustmentActive = adjustment?.active === true;
    const adjustmentDragging = adjustment?.dragging === true;
    const onLeaveAdjustment = adjustment?.onLeave;
    React.useEffect(() => {
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape' && event.key !== 'Esc') {
                return;
            }
            if (event.defaultPrevented) {
                return;
            }
            if (document.querySelector('.nuke-select-list') !== null) {
                return;
            }
            const action = resolveEditorEscapeAction({
                isPicking,
                adjustmentActive,
                adjustmentDragging
            });
            if (action === 'defer-to-drag') {
                // The viewport drag surface handles Escape while a pointer drag is
                // active (stopping immediate propagation and restoring the drag).
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            if (action === 'cancel-pick') {
                onCancelPick?.();
            } else if (action === 'leave-adjustment') {
                onLeaveAdjustment?.();
            } else {
                onCancel();
            }
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [isPicking, onCancelPick, onCancel, adjustmentActive, adjustmentDragging, onLeaveAdjustment]);
}

function usePreviewEnabled(props: FeatureEditorDialogProps): {
    readonly enabled: boolean;
    readonly setEnabled: (enabled: boolean) => void;
    readonly canToggle: boolean;
    readonly showPreview: boolean;
} {
    const [internal, setInternal] = React.useState(false);
    const controlled = props.previewEnabled !== undefined || props.onPreviewEnabledChange !== undefined;
    const setEnabled = props.onPreviewEnabledChange ?? (controlled ? undefined : setInternal);
    return {
        enabled: controlled ? props.previewEnabled === true : internal,
        setEnabled: setEnabled ?? (() => undefined),
        canToggle: setEnabled !== undefined,
        showPreview:
            props.previewEnabled !== undefined ||
            props.onPreviewEnabledChange !== undefined ||
            props.previewStatus !== undefined ||
            props.previewUnavailableReason !== undefined
    };
}

interface BodyRowProps extends FeatureEditorDialogProps {
    readonly allowNewBody?: boolean;
}

function BodyRow(props: BodyRowProps): React.ReactElement | null {
    if (props.editFeatureId !== undefined || props.targetBodyLabel !== undefined) {
        return (
            <NukeFormRow label="Body" className="cad-feature-dialog-row">
                <strong>{props.targetBodyLabel ?? props.bodyId ?? 'No target body'}</strong>
            </NukeFormRow>
        );
    }
    if (props.bodyOptions === undefined || props.onBodyIdChange === undefined) {
        return null;
    }
    return (
        <NukeFormRow label="Body" className="cad-feature-dialog-row">
            <NukeSelect
                ariaLabel="Body"
                value={props.bodyId ?? ''}
                options={bodyOptionsOf(props.bodyOptions, props.allowNewBody)}
                disabled={props.isPicking === true}
                onChange={props.onBodyIdChange}
            />
        </NukeFormRow>
    );
}

function SketchRow(props: { readonly sketchId?: string; readonly sketchLabel?: string }): React.ReactElement {
    const label = props.sketchLabel ?? props.sketchId;
    return (
        <NukeFormRow label="Sketch" className="cad-feature-dialog-row">
            {label !== undefined && label !== '' ? (
                <strong>{label}</strong>
            ) : (
                <span className="cad-feature-dialog-label">No sketch selected</span>
            )}
        </NukeFormRow>
    );
}

function LabelRow(props: FeatureEditorDialogProps): React.ReactElement | null {
    if (props.editFeatureId !== undefined || props.onLabelChange === undefined) {
        return null;
    }
    return (
        <NukeFormRow label="Label" className="cad-feature-dialog-row">
            <input type="text" aria-label="Label" value={props.label ?? ''} onChange={(e) => props.onLabelChange?.(e.target.value)} />
        </NukeFormRow>
    );
}

function PreviewToggle(props: {
    readonly enabled: boolean;
    readonly canPreview: boolean;
    readonly canToggle: boolean;
    readonly onEnabledChange: (enabled: boolean) => void;
}): React.ReactElement {
    return (
        <div className="cad-pad-preview cad-feature-editor-preview">
            <NukeCheckbox
                checked={props.enabled && props.canPreview}
                disabled={!props.canPreview || !props.canToggle}
                onChange={props.onEnabledChange}
            >
                Preview
            </NukeCheckbox>
        </div>
    );
}

function EditorFooter(props: {
    readonly edit: boolean;
    readonly canSubmit: boolean;
    readonly showStatus: boolean;
    readonly status: string;
    readonly onSubmit: () => void;
    readonly onCancel: () => void;
}): React.ReactElement {
    return (
        <>
            {props.showStatus && (
                <span className="cad-feature-dialog-label cad-feature-editor-footer-status" role="status">
                    {props.status}
                </span>
            )}
            <button type="button" className="theia-button" disabled={!props.canSubmit} onClick={props.onSubmit}>
                <span aria-hidden="true" className="codicon codicon-check" /> {props.edit ? 'Save' : 'Create'}
            </button>
            <button type="button" className="theia-button secondary" onClick={props.onCancel}>
                <span aria-hidden="true" className="codicon codicon-close" /> Cancel
            </button>
        </>
    );
}

interface EdgeControlsProps {
    readonly edges: readonly TopologyRef[];
    readonly tangentChain: boolean;
    readonly onTangentChainChange: (tangentChain: boolean) => void;
    readonly isPicking: boolean;
    readonly edgesInvalid: boolean;
    readonly canStartPick: boolean;
    readonly errorId?: string;
    readonly onTogglePick: () => void;
    readonly onRemoveEdge: (index: number) => void;
}

function EdgeControls(props: EdgeControlsProps): React.ReactElement {
    const keys = edgeListKeys(props.edges);
    return (
        <div className="cad-feature-dialog-row vertical cad-feature-editor-edge-list">
            <span className="cad-feature-dialog-label" aria-invalid={props.edgesInvalid || undefined}>
                Edges ({props.edges.length}){props.edges.length === 0 ? ' — pick at least one edge in the viewport' : ''}
            </span>
            <div className="cad-feature-dialog-refs" role="list" aria-label="Picked edges">
                {props.edges.map((ref, index) => (
                    <div
                        key={keys[index] ?? `${ref.featureId}-${index}`}
                        role="listitem"
                        className="cad-feature-dialog-ref-row cad-feature-editor-edge-row"
                    >
                        <span className="cad-feature-dialog-ref-kind">{ref.kind}</span>
                        <span className="cad-feature-dialog-ref-feature">{ref.featureId}</span>
                        <Tooltip content="Remove edge" position="left">
                            <button
                                type="button"
                                className="theia-button secondary cad-feature-editor-edge-remove"
                                aria-label={`Remove edge ${index + 1} from ${ref.featureId}`}
                                onClick={() => props.onRemoveEdge(index)}
                            >
                                <span aria-hidden="true" className="codicon codicon-close" />
                            </button>
                        </Tooltip>
                    </div>
                ))}
            </div>
            <Tooltip content="Select every edge tangent to the picked edge">
                <NukeCheckbox
                    checked={props.tangentChain}
                    disabled={props.isPicking}
                    onChange={props.onTangentChainChange}
                    ariaLabel="Tangent chain"
                >
                    Tangent chain
                </NukeCheckbox>
            </Tooltip>
            <div className="cad-feature-dialog-actions">
                <button
                    type="button"
                    className={`theia-button secondary cad-feature-editor-pick${props.isPicking ? ' active' : ''}`}
                    aria-invalid={props.edgesInvalid || undefined}
                    aria-describedby={props.edgesInvalid ? props.errorId : undefined}
                    disabled={!props.isPicking && !props.canStartPick}
                    onClick={props.onTogglePick}
                >
                    <span aria-hidden="true" className="codicon codicon-target" /> {props.isPicking ? 'Cancel pick' : 'Pick edges'}
                </button>
            </div>
        </div>
    );
}

interface LimitControlsProps {
    readonly end: string;
    readonly upToBody: string;
    readonly limitBodyOptions?: readonly BodyOption[];
    readonly bodyOptions?: readonly BodyOption[];
    readonly upToFace?: TopologyRef;
    readonly faceInvalid: boolean;
    readonly isPicking: boolean;
    readonly canPickFace: boolean;
    readonly errorId?: string;
    readonly onUpToBodyChange: (bodyId: string) => void;
    readonly onFaceChange: (ref: TopologyRef | undefined) => void;
    readonly onToggleFacePick: () => void;
    readonly error: React.ReactNode;
}

/** Up-to body/face limit rows shared by Pocket and Revolve, shown only for the matching ends. */
function LimitControls(props: LimitControlsProps): React.ReactElement | null {
    if (props.end === 'upToFace') {
        return (
            <>
                <div className="cad-pad-line cad-feature-editor-limit">
                    <span>Limit face {props.upToFace !== undefined ? `(${props.upToFace.featureId})` : '(none)'}</span>
                    <button
                        type="button"
                        className="theia-button secondary"
                        aria-invalid={props.faceInvalid || undefined}
                        aria-describedby={props.faceInvalid ? props.errorId : undefined}
                        disabled={!props.isPicking && !props.canPickFace}
                        onClick={props.onToggleFacePick}
                    >
                        {props.isPicking ? 'Cancel pick' : 'Pick face'}
                    </button>
                    {props.upToFace !== undefined && (
                        <button type="button" className="theia-button secondary" onClick={() => props.onFaceChange(undefined)}>
                            Clear
                        </button>
                    )}
                </div>
                {props.faceInvalid && props.error}
            </>
        );
    }
    if (props.end === 'upToFirst' || props.end === 'upToLast') {
        return (
            <NukeFormRow label="Up-to body" className="cad-feature-dialog-row">
                <NukeSelect
                    ariaLabel="Up-to body"
                    value={props.upToBody}
                    options={[{ value: '', label: 'Target body' }, ...bodyOptionsOf(props.limitBodyOptions ?? props.bodyOptions, false)]}
                    onChange={props.onUpToBodyChange}
                />
            </NukeFormRow>
        );
    }
    return null;
}

function PocketDiagram(props: { readonly draft: PocketDraft; readonly unitLabel: string }): React.ReactElement {
    const { draft, unitLabel } = props;
    const split = draft.end === 'blind' && (draft.symmetric || draft.twoSided);
    const throughAll = draft.end === 'throughAll';
    const axisLabel = `+${draft.axis.toUpperCase()}`;
    const lengthText = draft.length.trim() !== '' ? draft.length.trim() : '…';
    const numericLength = Number(lengthText);
    const splitText = Number.isFinite(numericLength) ? String(numericLength / 2) : lengthText;
    const text = throughAll
        ? `Through all cuts through the body along ${axisLabel}.`
        : draft.end === 'upToFace'
          ? `Cut up to the picked face along ${axisLabel}.`
          : draft.end === 'upToFirst'
            ? `Cut up to the first body intersection along ${axisLabel}.`
            : draft.end === 'upToLast'
              ? `Cut up to the last body intersection along ${axisLabel}.`
              : split
                ? `Cut ${splitText} ${unitLabel} on each side of the sketch; the shaded area is removed.`
                : `Cut ${lengthText} ${unitLabel} along ${axisLabel}; the shaded area is removed.`;
    const shadedX = split || throughAll ? 6 : 38;
    const shadedWidth = split || throughAll ? 64 : 34;
    const arrowPath = split
        ? 'M6 11H70 M11 6L6 11L11 16 M65 6L70 11L65 16'
        : throughAll
          ? 'M6 11H70 M65 6L70 11L65 16'
          : 'M38 11H70 M65 6L70 11L65 16';
    return (
        <div className="cad-pad-extent cad-feature-editor-diagram">
            <svg width="76" height="22" viewBox="0 0 76 22" aria-hidden="true">
                <rect x="4" y="4" width="68" height="14" fill="none" stroke="currentColor" opacity="0.5" />
                <rect x={shadedX} y="4" width={shadedWidth} height="14" fill="currentColor" opacity="0.18" />
                <path d="M38 1V21" stroke="currentColor" strokeDasharray="2 1" />
                <path d={arrowPath} fill="none" stroke="currentColor" strokeWidth="1.5" />
                {draft.end === 'upToFace' && <path d="M68 3V19" stroke="currentColor" strokeDasharray="2 1" />}
            </svg>
            <span>{text}</span>
        </div>
    );
}

function RevolveDiagram(props: { readonly draft: RevolveDraft; readonly variant: 'revolve' | 'groove' }): React.ReactElement {
    const angleText = props.draft.angle.trim();
    const full = isFullRevolutionAngle(angleText);
    const text = full
        ? props.variant === 'groove'
            ? `Cut a full revolution (360°) about the ${props.draft.axis.toUpperCase()} axis.`
            : `Full revolution (360°) about the ${props.draft.axis.toUpperCase()} axis.`
        : `${props.variant === 'groove' ? 'Cut' : 'Revolve'} ${angleText !== '' ? angleText : '…'}° about the ${props.draft.axis.toUpperCase()} axis; the arc shows the swept angle.`;
    return (
        <div className="cad-pad-extent cad-feature-editor-diagram">
            <svg width="76" height="22" viewBox="0 0 76 22" aria-hidden="true">
                <path d="M14 1V21" stroke="currentColor" strokeDasharray="2 1" />
                <rect x="30" y="5" width="20" height="12" fill="none" stroke="currentColor" opacity="0.6" />
                {full ? (
                    <circle cx="14" cy="11" r="8" fill="none" stroke="currentColor" strokeWidth="1.5" />
                ) : (
                    <path d="M22 11A8 8 0 0 1 14 3" fill="none" stroke="currentColor" strokeWidth="1.5" />
                )}
                {props.variant === 'groove' && <rect x="30" y="5" width="20" height="12" fill="currentColor" opacity="0.18" />}
            </svg>
            <span>{text}</span>
        </div>
    );
}

function FilletDiagram(): React.ReactElement {
    return (
        <div className="cad-pad-extent cad-feature-editor-diagram">
            <svg width="76" height="22" viewBox="0 0 76 22" aria-hidden="true">
                <path d="M10 2V12M10 12H34" fill="none" stroke="currentColor" opacity="0.35" />
                <path d="M10 2V8Q10 18 20 18H34" fill="none" stroke="currentColor" strokeWidth="2.5" />
            </svg>
            <span>The highlighted corner is rounded with the fillet radius.</span>
        </div>
    );
}

function ChamferDiagram(props: { readonly mode: ChamferEditorMode }): React.ReactElement {
    const text =
        props.mode === 'twoDistance'
            ? 'The cut uses the two set-back distances along each adjoining face.'
            : props.mode === 'distanceAngle'
              ? 'The cut starts at the set-back distance and meets the face at the angle.'
              : 'The highlighted corner is cut at equal set-backs along each face.';
    return (
        <div className="cad-pad-extent cad-feature-editor-diagram">
            <svg width="76" height="22" viewBox="0 0 76 22" aria-hidden="true">
                <path d="M10 2V18M10 18H34" fill="none" stroke="currentColor" opacity="0.35" />
                <path
                    d={props.mode === 'twoDistance' ? 'M10 6L24 18' : props.mode === 'distanceAngle' ? 'M10 10L26 18' : 'M10 8L20 18'}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                />
            </svg>
            <span>{text}</span>
        </div>
    );
}

const END_OPTIONS = [
    { value: 'blind', label: 'Blind' },
    { value: 'upToFirst', label: 'Up to first' },
    { value: 'upToLast', label: 'Up to last' },
    { value: 'upToFace', label: 'Up to face' },
    { value: 'throughAll', label: 'Through all' }
];

const AXIS_OPTIONS = ['x', 'y', 'z'].map((value) => ({ value, label: value.toUpperCase() }));

export function PocketDialog(props: PocketDialogProps): React.ReactElement {
    const { draft, onDraftChange } = props;
    const drag = useFeatureEditorDrag();
    const { fields, focusError } = useEditorErrorFocus();
    const { adjustButtonRef, dimensionInputRef, focusAdjustTarget } = useDimensionAdjustmentFocus();
    const id = React.useId();
    const preview = usePreviewEnabled(props);
    const [notice, setNotice] = React.useState<string | undefined>(undefined);
    const change = (fieldsToChange: Partial<PocketDraft>): void => onDraftChange({ ...draft, ...fieldsToChange });
    const blind = draft.end === 'blind';
    const [showOptions, setShowOptions] = React.useState(draft.symmetric || draft.twoSided || Number(draft.angle) !== 0);
    const result = React.useMemo(() => validatePocket(draft), [draft]);
    const invalid = result.ok ? undefined : result.field;
    const messageId = id + '-error';
    const errorFor = (field: string): React.ReactNode =>
        invalid === field && !result.ok ? (
            <div id={messageId} role="alert" className="cad-feature-dialog-error">
                {result.message}
            </div>
        ) : null;
    const optionsOpen = showOptions || invalid === 'angle';
    const previewClassification = React.useMemo(
        () => pocketPreviewForDraft(draft, props.sketchId, props.bodyId),
        [draft, props.sketchId, props.bodyId]
    );
    const canPreview = previewClassification.kind === 'preview';
    const unavailableReason =
        props.previewUnavailableReason ?? (previewClassification.kind === 'valid-no-preview' ? previewClassification.reason : undefined);
    const previewStatus = featurePreviewStatusText({
        enabled: preview.enabled,
        canPreview,
        unavailableReason,
        status: props.previewStatus
    });
    const fallbackBlocker =
        props.editFeatureId === undefined && props.sketchId === undefined
            ? 'Select a sketch before creating a Pocket.'
            : props.editFeatureId === undefined && !hasExistingBody(props.bodyId)
              ? 'Pocket needs an existing target body.'
              : undefined;
    const blocker = props.disabledReason ?? fallbackBlocker;
    const canSubmit = blocker === undefined && props.isPicking !== true;
    const unitLabel = props.unitLabel ?? 'model units';
    const resolution = React.useMemo<DimensionAnchorResolution>(() => {
        const scaling: DimensionHandleScaling = draft.symmetric ? 'symmetric' : draft.twoSided ? 'two-sided' : 'total';
        if (props.document === undefined) {
            return {
                ok: false,
                fieldKind: 'pocketDepth',
                scaling,
                unavailableReason: 'Open a CAD document before adjusting Pocket depth in the viewport.'
            };
        }
        return resolvePocketAnchor({
            document: props.document,
            sketchId: props.sketchId,
            draft,
            instance: props.transformedInstance === true ? { transformed: true } : undefined,
            resolvedPlane: props.resolvedSketchPlane
        });
    }, [props.document, props.sketchId, draft, props.transformedInstance, props.resolvedSketchPlane]);
    const applyDimensionUpdate = createDimensionHandleUpdateHandler<PocketDraft>({
        onDraftChange,
        withHandleText: pocketDraftWithHandleText,
        onInvalidatePreview: props.onInvalidatePreview
    });
    const adjustment = useDimensionAdjustment({
        resolution,
        editorToken: `pocket-editor:${id}`,
        documentEpoch: props.documentEpoch ?? 0,
        revision: props.revision ?? 0,
        geometryGeneration: props.meshGeneration,
        text: draft.length,
        unitLabel,
        decimals: props.lengthDecimals,
        view: props.dimensionHandleView,
        picking: props.isPicking === true,
        connected: props.onDimensionHandleChange !== undefined,
        onUpdateDraft: applyDimensionUpdate,
        onDimensionHandleChange: props.onDimensionHandleChange,
        onDimensionHandleDraggingChange: props.onDimensionHandleDraggingChange
    });
    const leaveAdjustment = React.useCallback((): void => {
        adjustment.leave();
        focusAdjustTarget();
    }, [adjustment.leave, focusAdjustTarget]);
    const requestCancel = (): void => {
        adjustment.leave();
        props.onCancel();
    };
    const changeBody = (nextBodyId: string): void => {
        if (props.editFeatureId === undefined && nextBodyId !== props.bodyId) {
            if (draft.upToFace !== undefined) {
                onDraftChange((previous) => ({ ...previous, upToFace: undefined }));
                setNotice('Target body changed. Pick the limit face again.');
            } else {
                setNotice(undefined);
            }
        }
        props.onBodyIdChange?.(nextBodyId);
    };
    useEditorEscape(props.isPicking, props.onCancelPick, requestCancel, {
        active: adjustment.active,
        dragging: adjustment.dragging,
        onLeave: leaveAdjustment
    });
    const submit = (): void => {
        if (!result.ok) {
            focusError();
            return;
        }
        if (!canSubmit) {
            return;
        }
        // The host accepts (and closes) or returns false to keep the draft open.
        void props.onConfirm(result.params);
    };
    return (
        <NukeDialog
            title={props.editFeatureId !== undefined ? 'Edit Pocket' : 'Pocket'}
            onClose={requestCancel}
            modal={props.isPicking !== true && !adjustment.active}
            closeOnEscape={false}
            className={editorDialogClassName('pocket', drag.position !== undefined, adjustment.active)}
            style={dimensionAdjustmentDialogStyle(adjustment.active, drag.style)}
            rootProps={{ ref: drag.panelRef, ...drag.handleProps }}
            footer={
                <EditorFooter
                    edit={props.editFeatureId !== undefined}
                    canSubmit={canSubmit}
                    showStatus={preview.showPreview}
                    status={previewStatus}
                    onSubmit={submit}
                    onCancel={requestCancel}
                />
            }
        >
            <div ref={fields} className="cad-pad-fields cad-feature-editor-fields">
                {blocker !== undefined && (
                    <div role="alert" className="cad-feature-dialog-error">
                        {blocker}
                    </div>
                )}
                {props.submitError !== undefined && (
                    <div role="alert" className="cad-feature-dialog-error">
                        {props.submitError}
                    </div>
                )}
                {notice !== undefined && (
                    <div role="status" className="cad-feature-dialog-label cad-feature-editor-notice">
                        {notice}
                    </div>
                )}
                <BodyRow {...props} allowNewBody={false} onBodyIdChange={changeBody} />
                <SketchRow sketchId={props.sketchId} sketchLabel={props.sketchLabel} />
                <NukeFormRow label="Length" className="cad-feature-dialog-row">
                    <input
                        ref={dimensionInputRef}
                        type="text"
                        inputMode="decimal"
                        data-nuke-dialog-initial-focus={blind ? true : undefined}
                        aria-label="Length"
                        aria-describedby={invalid === 'length' ? messageId : id + '-units'}
                        aria-invalid={invalid === 'length'}
                        value={blind ? draft.length : ''}
                        disabled={!blind}
                        placeholder="Set by end condition"
                        onChange={(e) => change({ length: e.target.value })}
                    />
                    <span id={id + '-units'}>{unitLabel}</span>
                    <DimensionAdjustButton
                        adjustment={adjustment}
                        fieldLabel="Length"
                        idPrefix={id}
                        onToggle={adjustment.active ? leaveAdjustment : adjustment.enter}
                        buttonRef={adjustButtonRef}
                    />
                </NukeFormRow>
                {errorFor('length')}
                <DimensionAdjustmentStatus
                    adjustment={adjustment}
                    idPrefix={id}
                    dragged={drag.position !== undefined}
                    onLeave={leaveAdjustment}
                    onResetPosition={drag.resetPosition}
                />
                <NukeFormRow label="Direction" className="cad-feature-dialog-row">
                    <NukeSelect
                        ariaLabel="Direction"
                        value={draft.axis}
                        options={AXIS_OPTIONS}
                        onChange={(axis) => change({ axis: axis as PocketDraft['axis'] })}
                    />
                </NukeFormRow>
                <NukeFormRow label="End" className="cad-feature-dialog-row">
                    <NukeSelect
                        ariaLabel="End"
                        value={draft.end}
                        disabled={props.isPicking === true}
                        options={END_OPTIONS}
                        onChange={(end) => change({ end: end as PocketDraft['end'] })}
                    />
                </NukeFormRow>
                <PocketDiagram draft={draft} unitLabel={unitLabel} />
                <LimitControls
                    end={draft.end}
                    upToBody={draft.upToBody}
                    limitBodyOptions={props.limitBodyOptions}
                    bodyOptions={props.bodyOptions}
                    upToFace={draft.upToFace}
                    faceInvalid={invalid === 'face'}
                    isPicking={props.isPicking === true}
                    canPickFace={props.onStartFacePick !== undefined && blocker === undefined}
                    errorId={messageId}
                    onUpToBodyChange={(upToBody) => change({ upToBody })}
                    onFaceChange={(upToFace) => change({ upToFace })}
                    onToggleFacePick={() => {
                        if (props.isPicking === true) {
                            props.onCancelPick?.();
                            return;
                        }
                        if (adjustment.active) {
                            adjustment.leave();
                        }
                        props.onStartFacePick?.((upToFace) => onDraftChange((previous) => ({ ...previous, upToFace })));
                    }}
                    error={errorFor('face')}
                />
                <button
                    type="button"
                    className="cad-pad-disclosure cad-feature-editor-disclosure"
                    aria-expanded={optionsOpen}
                    aria-controls={id + '-options'}
                    onClick={() => (invalid === 'angle' ? focusError() : setShowOptions(!optionsOpen))}
                >
                    <span aria-hidden="true" className={`codicon codicon-chevron-${optionsOpen ? 'down' : 'right'}`} />
                    {blind ? 'Extent and draft' : 'Draft angle'}
                </button>
                <div id={id + '-options'} hidden={!optionsOpen}>
                    {blind && (
                        <div className="cad-pad-line">
                            <NukeCheckbox checked={draft.symmetric} onChange={(symmetric) => change({ symmetric })}>
                                Symmetric
                            </NukeCheckbox>
                            <NukeCheckbox checked={draft.twoSided} onChange={(twoSided) => change({ twoSided })}>
                                Two-sided
                            </NukeCheckbox>
                        </div>
                    )}
                    <NukeFormRow label="Draft angle (°)" className="cad-feature-dialog-row">
                        <input
                            type="text"
                            inputMode="decimal"
                            aria-label="Draft angle (°)"
                            placeholder="0"
                            value={draft.angle}
                            onChange={(e) => change({ angle: e.target.value })}
                            aria-invalid={invalid === 'angle'}
                            aria-describedby={invalid === 'angle' ? messageId : id + '-taper'}
                        />
                    </NukeFormRow>
                    {errorFor('angle')}
                    <span className="cad-pad-hint cad-feature-editor-hint" id={id + '-taper'}>
                        Blank or 0 is straight. Positive angles narrow the pocket. Negative angles widen it.
                    </span>
                </div>
                <LabelRow {...props} />
                {preview.showPreview && (
                    <PreviewToggle
                        enabled={preview.enabled}
                        canPreview={canPreview}
                        canToggle={preview.canToggle}
                        onEnabledChange={preview.setEnabled}
                    />
                )}
            </div>
        </NukeDialog>
    );
}

export function RevolveDialog(props: RevolveDialogProps): React.ReactElement {
    const { draft, onDraftChange } = props;
    const variant = props.variant ?? 'revolve';
    const drag = useFeatureEditorDrag();
    const { fields, focusError } = useEditorErrorFocus();
    const id = React.useId();
    const preview = usePreviewEnabled(props);
    const [notice, setNotice] = React.useState<string | undefined>(undefined);
    const change = (fieldsToChange: Partial<RevolveDraft>): void => onDraftChange({ ...draft, ...fieldsToChange });
    const result = React.useMemo(() => validateRevolveEditor(draft), [draft]);
    const invalid = result.ok ? undefined : result.field;
    const messageId = id + '-error';
    const errorFor = (field: string): React.ReactNode =>
        invalid === field && !result.ok ? (
            <div id={messageId} role="alert" className="cad-feature-dialog-error">
                {result.message}
            </div>
        ) : null;
    const previewClassification = React.useMemo(
        () => revolvePreviewForDraft(draft, variant, props.sketchId, props.bodyId),
        [draft, variant, props.sketchId, props.bodyId]
    );
    const canPreview = previewClassification.kind === 'preview';
    const unavailableReason =
        props.previewUnavailableReason ?? (previewClassification.kind === 'valid-no-preview' ? previewClassification.reason : undefined);
    const previewStatus = featurePreviewStatusText({
        enabled: preview.enabled,
        canPreview,
        unavailableReason,
        status: props.previewStatus
    });
    const fallbackBlocker =
        props.editFeatureId === undefined && props.sketchId === undefined
            ? `Select a sketch before creating a ${variant === 'groove' ? 'groove' : 'revolve'}.`
            : props.editFeatureId === undefined && variant === 'groove' && !hasExistingBody(props.bodyId)
              ? 'Groove needs an existing target body.'
              : undefined;
    const blocker = props.disabledReason ?? fallbackBlocker;
    const canSubmit = blocker === undefined && props.isPicking !== true;
    const changeBody = (nextBodyId: string): void => {
        if (props.editFeatureId === undefined && nextBodyId !== props.bodyId) {
            if (draft.upToFace !== undefined) {
                onDraftChange((previous) => ({ ...previous, upToFace: undefined }));
                setNotice('Target body changed. Pick the limit face again.');
            } else {
                setNotice(undefined);
            }
        }
        props.onBodyIdChange?.(nextBodyId);
    };
    useEditorEscape(props.isPicking, props.onCancelPick, props.onCancel);
    const submit = (): void => {
        if (!result.ok) {
            focusError();
            return;
        }
        if (!canSubmit) {
            return;
        }
        void props.onConfirm(result.params);
    };
    const title =
        variant === 'groove'
            ? props.editFeatureId !== undefined
                ? 'Edit Groove'
                : 'Groove'
            : props.editFeatureId !== undefined
              ? 'Edit Revolve'
              : 'Revolve';
    return (
        <NukeDialog
            title={title}
            onClose={props.onCancel}
            modal={props.isPicking !== true}
            closeOnEscape={false}
            className={editorDialogClassName('revolve', drag.position !== undefined)}
            style={drag.style}
            rootProps={{ ref: drag.panelRef, ...drag.handleProps }}
            footer={
                <EditorFooter
                    edit={props.editFeatureId !== undefined}
                    canSubmit={canSubmit}
                    showStatus={preview.showPreview}
                    status={previewStatus}
                    onSubmit={submit}
                    onCancel={props.onCancel}
                />
            }
        >
            <div ref={fields} className="cad-pad-fields cad-feature-editor-fields">
                {blocker !== undefined && (
                    <div role="alert" className="cad-feature-dialog-error">
                        {blocker}
                    </div>
                )}
                {props.submitError !== undefined && (
                    <div role="alert" className="cad-feature-dialog-error">
                        {props.submitError}
                    </div>
                )}
                {notice !== undefined && (
                    <div role="status" className="cad-feature-dialog-label cad-feature-editor-notice">
                        {notice}
                    </div>
                )}
                <BodyRow {...props} allowNewBody={variant === 'revolve' && props.editFeatureId === undefined} onBodyIdChange={changeBody} />
                <SketchRow sketchId={props.sketchId} sketchLabel={props.sketchLabel} />
                {variant === 'groove' && (
                    <span className="cad-pad-hint cad-feature-editor-hint">Groove cuts the revolved profile from the target body.</span>
                )}
                <NukeFormRow label="Axis" className="cad-feature-dialog-row">
                    <NukeSelect
                        ariaLabel="Axis"
                        value={draft.axis}
                        options={AXIS_OPTIONS}
                        onChange={(axis) => change({ axis: axis as RevolveDraft['axis'] })}
                    />
                </NukeFormRow>
                {errorFor('axis')}
                <NukeFormRow label="Angle (°)" className="cad-feature-dialog-row">
                    <input
                        type="text"
                        inputMode="decimal"
                        data-nuke-dialog-initial-focus={true}
                        aria-label="Angle (°)"
                        aria-invalid={invalid === 'angle'}
                        aria-describedby={invalid === 'angle' ? messageId : undefined}
                        value={draft.angle}
                        onChange={(e) => change({ angle: e.target.value })}
                    />
                </NukeFormRow>
                {errorFor('angle')}
                <RevolveDiagram draft={draft} variant={variant} />
                <NukeFormRow label="End" className="cad-feature-dialog-row">
                    <NukeSelect
                        ariaLabel="End"
                        value={draft.end}
                        disabled={props.isPicking === true}
                        options={END_OPTIONS}
                        onChange={(end) => change({ end: end as RevolveDraft['end'] })}
                    />
                </NukeFormRow>
                <LimitControls
                    end={draft.end}
                    upToBody={draft.upToBody}
                    limitBodyOptions={props.limitBodyOptions}
                    bodyOptions={props.bodyOptions}
                    upToFace={draft.upToFace}
                    faceInvalid={invalid === 'face'}
                    isPicking={props.isPicking === true}
                    canPickFace={props.onStartFacePick !== undefined && blocker === undefined}
                    errorId={messageId}
                    onUpToBodyChange={(upToBody) => change({ upToBody })}
                    onFaceChange={(upToFace) => change({ upToFace })}
                    onToggleFacePick={() =>
                        props.isPicking === true
                            ? props.onCancelPick?.()
                            : props.onStartFacePick?.((upToFace) => onDraftChange((previous) => ({ ...previous, upToFace })))
                    }
                    error={errorFor('face')}
                />
                <LabelRow {...props} />
                {preview.showPreview && (
                    <PreviewToggle
                        enabled={preview.enabled}
                        canPreview={canPreview}
                        canToggle={preview.canToggle}
                        onEnabledChange={preview.setEnabled}
                    />
                )}
            </div>
        </NukeDialog>
    );
}

export function FilletDialog(props: FilletDialogProps): React.ReactElement {
    const { draft, onDraftChange } = props;
    const drag = useFeatureEditorDrag();
    const { fields, focusError } = useEditorErrorFocus();
    const { adjustButtonRef, dimensionInputRef, focusAdjustTarget } = useDimensionAdjustmentFocus();
    const id = React.useId();
    const preview = usePreviewEnabled(props);
    const [attempted, setAttempted] = React.useState(false);
    const [notice, setNotice] = React.useState<string | undefined>(undefined);
    const result = React.useMemo(() => validateFillet(draft), [draft]);
    const invalid = result.ok ? undefined : result.field;
    const edgesInvalid = attempted && invalid === 'edges';
    const messageId = id + '-error';
    const previewClassification = React.useMemo(() => filletPreviewForDraft(draft, props.bodyId), [draft, props.bodyId]);
    const canPreview = previewClassification.kind === 'preview';
    const unavailableReason =
        props.previewUnavailableReason ?? (previewClassification.kind === 'valid-no-preview' ? previewClassification.reason : undefined);
    const previewStatus = featurePreviewStatusText({
        enabled: preview.enabled,
        canPreview,
        unavailableReason,
        status: props.previewStatus
    });
    const fallbackBlocker =
        props.editFeatureId === undefined && !hasExistingBody(props.bodyId) ? 'Fillet needs an existing target body.' : undefined;
    const blocker = props.disabledReason ?? fallbackBlocker;
    const canSubmit = blocker === undefined && props.isPicking !== true;
    const unitLabel = props.unitLabel ?? 'model units';
    const filletSource = React.useMemo<FilletPrePreviewSource>(() => {
        if (props.filletPreFeatureSource !== undefined) {
            return props.filletPreFeatureSource;
        }
        if (props.editFeatureId !== undefined) {
            // Current displayed tessellation may already include this fillet;
            // only a verified fixed pre-feature source is accepted for edits.
            return { kind: 'unavailable' };
        }
        if (props.tessData !== undefined) {
            return { kind: 'pre-feature', edges: props.tessData.edges };
        }
        return {
            kind: 'unavailable',
            reason: 'Current model edge geometry is unavailable; wait for the build to finish or type the radius.'
        };
    }, [props.filletPreFeatureSource, props.editFeatureId, props.tessData]);
    const resolution = React.useMemo<DimensionAnchorResolution>(
        () =>
            resolveFilletAnchor({
                draft,
                bodyId: props.bodyId,
                occurrenceId: props.occurrenceId,
                instance: props.transformedInstance === true ? { transformed: true } : undefined,
                source: filletSource,
                isEdit: props.editFeatureId !== undefined
            }),
        [draft, props.bodyId, props.occurrenceId, props.transformedInstance, filletSource, props.editFeatureId]
    );
    const applyDimensionUpdate = createDimensionHandleUpdateHandler<FilletDraft>({
        onDraftChange,
        withHandleText: filletDraftWithHandleText,
        onInvalidatePreview: props.onInvalidatePreview
    });
    const adjustment = useDimensionAdjustment({
        resolution,
        editorToken: `fillet-editor:${id}`,
        documentEpoch: props.documentEpoch ?? 0,
        revision: props.revision ?? 0,
        geometryGeneration: props.meshGeneration,
        text: draft.radius,
        unitLabel,
        decimals: props.lengthDecimals,
        view: props.dimensionHandleView,
        picking: props.isPicking === true,
        connected: props.onDimensionHandleChange !== undefined,
        onUpdateDraft: applyDimensionUpdate,
        onDimensionHandleChange: props.onDimensionHandleChange,
        onDimensionHandleDraggingChange: props.onDimensionHandleDraggingChange
    });
    const leaveAdjustment = React.useCallback((): void => {
        adjustment.leave();
        focusAdjustTarget();
    }, [adjustment.leave, focusAdjustTarget]);
    const requestCancel = (): void => {
        adjustment.leave();
        props.onCancel();
    };
    const changeBody = (nextBodyId: string): void => {
        if (props.editFeatureId === undefined && nextBodyId !== props.bodyId && draft.edges.length > 0) {
            const count = draft.edges.length;
            onDraftChange((previous) => ({ ...previous, edges: [] }));
            setAttempted(false);
            setNotice(`Target body changed. Removed ${count} picked edge${count === 1 ? '' : 's'} from the previous body.`);
        } else if (props.editFeatureId === undefined && nextBodyId !== props.bodyId) {
            setNotice(undefined);
        }
        props.onBodyIdChange?.(nextBodyId);
    };
    useEditorEscape(props.isPicking, props.onCancelPick, requestCancel, {
        active: adjustment.active,
        dragging: adjustment.dragging,
        onLeave: leaveAdjustment
    });
    const submit = (): void => {
        setAttempted(true);
        if (!result.ok) {
            focusError();
            return;
        }
        if (!canSubmit) {
            return;
        }
        void props.onConfirm(result.params);
    };
    return (
        <NukeDialog
            title={props.editFeatureId !== undefined ? 'Edit Fillet' : 'Fillet'}
            onClose={requestCancel}
            modal={props.isPicking !== true && !adjustment.active}
            closeOnEscape={false}
            className={editorDialogClassName('fillet', drag.position !== undefined, adjustment.active)}
            style={dimensionAdjustmentDialogStyle(adjustment.active, drag.style)}
            rootProps={{ ref: drag.panelRef, ...drag.handleProps }}
            footer={
                <EditorFooter
                    edit={props.editFeatureId !== undefined}
                    canSubmit={canSubmit}
                    showStatus={preview.showPreview}
                    status={previewStatus}
                    onSubmit={submit}
                    onCancel={requestCancel}
                />
            }
        >
            <div ref={fields} className="cad-pad-fields cad-feature-editor-fields">
                {blocker !== undefined && (
                    <div role="alert" className="cad-feature-dialog-error">
                        {blocker}
                    </div>
                )}
                {props.submitError !== undefined && (
                    <div role="alert" className="cad-feature-dialog-error">
                        {props.submitError}
                    </div>
                )}
                {notice !== undefined && (
                    <div role="status" className="cad-feature-dialog-label cad-feature-editor-notice">
                        {notice}
                    </div>
                )}
                <BodyRow {...props} allowNewBody={false} onBodyIdChange={changeBody} />
                <NukeFormRow label="Radius" className="cad-feature-dialog-row">
                    <input
                        ref={dimensionInputRef}
                        type="text"
                        inputMode="decimal"
                        data-nuke-dialog-initial-focus={true}
                        aria-label="Radius"
                        aria-invalid={invalid === 'radius'}
                        aria-describedby={invalid === 'radius' ? messageId : id + '-units'}
                        value={draft.radius}
                        onChange={(e) => onDraftChange({ ...draft, radius: e.target.value })}
                    />
                    <span id={id + '-units'}>{unitLabel}</span>
                    <DimensionAdjustButton
                        adjustment={adjustment}
                        fieldLabel="Radius"
                        idPrefix={id}
                        onToggle={adjustment.active ? leaveAdjustment : adjustment.enter}
                        buttonRef={adjustButtonRef}
                    />
                </NukeFormRow>
                {invalid === 'radius' && !result.ok && (
                    <div id={messageId} role="alert" className="cad-feature-dialog-error">
                        {result.message}
                    </div>
                )}
                <DimensionAdjustmentStatus
                    adjustment={adjustment}
                    idPrefix={id}
                    dragged={drag.position !== undefined}
                    onLeave={leaveAdjustment}
                    onResetPosition={drag.resetPosition}
                />
                <FilletDiagram />
                <EdgeControls
                    edges={draft.edges}
                    tangentChain={draft.tangentChain}
                    onTangentChainChange={(tangentChain) => onDraftChange((previous) => ({ ...previous, tangentChain }))}
                    isPicking={props.isPicking === true}
                    edgesInvalid={edgesInvalid}
                    canStartPick={props.onStartEdgePick !== undefined && blocker === undefined}
                    errorId={messageId}
                    onTogglePick={() => {
                        if (props.isPicking === true) {
                            props.onCancelPick?.();
                            return;
                        }
                        if (adjustment.active) {
                            adjustment.leave();
                        }
                        props.onStartEdgePick?.(
                            (ref) => onDraftChange((previous) => ({ ...previous, edges: [...previous.edges, ref] })),
                            draft.tangentChain
                        );
                    }}
                    onRemoveEdge={(index) => onDraftChange((previous) => ({ ...previous, edges: removeEdgeAt(previous.edges, index) }))}
                />
                {edgesInvalid && !result.ok && (
                    <div id={messageId} role="alert" className="cad-feature-dialog-error">
                        {result.message}
                    </div>
                )}
                <LabelRow {...props} />
                {preview.showPreview && (
                    <PreviewToggle
                        enabled={preview.enabled}
                        canPreview={canPreview}
                        canToggle={preview.canToggle}
                        onEnabledChange={preview.setEnabled}
                    />
                )}
            </div>
        </NukeDialog>
    );
}

export function ChamferDialog(props: ChamferDialogProps): React.ReactElement {
    const { draft, onDraftChange } = props;
    const drag = useFeatureEditorDrag();
    const { fields, focusError } = useEditorErrorFocus();
    const id = React.useId();
    const preview = usePreviewEnabled(props);
    const [attempted, setAttempted] = React.useState(false);
    const [notice, setNotice] = React.useState<string | undefined>(undefined);
    const change = (fieldsToChange: Partial<ChamferDraft>): void => onDraftChange({ ...draft, ...fieldsToChange });
    const result = React.useMemo(() => validateChamfer(draft), [draft]);
    const invalid = result.ok ? undefined : result.field;
    const edgesInvalid = attempted && invalid === 'edges';
    const messageId = id + '-error';
    const previewClassification = React.useMemo(() => chamferPreviewForDraft(draft, props.bodyId), [draft, props.bodyId]);
    const canPreview = previewClassification.kind === 'preview';
    const unavailableReason =
        props.previewUnavailableReason ?? (previewClassification.kind === 'valid-no-preview' ? previewClassification.reason : undefined);
    const previewStatus = featurePreviewStatusText({
        enabled: preview.enabled,
        canPreview,
        unavailableReason,
        status: props.previewStatus
    });
    const fallbackBlocker =
        props.editFeatureId === undefined && !hasExistingBody(props.bodyId) ? 'Chamfer needs an existing target body.' : undefined;
    const blocker = props.disabledReason ?? fallbackBlocker;
    const canSubmit = blocker === undefined && props.isPicking !== true;
    const changeBody = (nextBodyId: string): void => {
        if (props.editFeatureId === undefined && nextBodyId !== props.bodyId && draft.edges.length > 0) {
            const count = draft.edges.length;
            onDraftChange((previous) => ({ ...previous, edges: [] }));
            setAttempted(false);
            setNotice(`Target body changed. Removed ${count} picked edge${count === 1 ? '' : 's'} from the previous body.`);
        } else if (props.editFeatureId === undefined && nextBodyId !== props.bodyId) {
            setNotice(undefined);
        }
        props.onBodyIdChange?.(nextBodyId);
    };
    useEditorEscape(props.isPicking, props.onCancelPick, props.onCancel);
    const submit = (): void => {
        setAttempted(true);
        if (!result.ok) {
            focusError();
            return;
        }
        if (!canSubmit) {
            return;
        }
        void props.onConfirm(result.params);
    };
    const unitLabel = props.unitLabel ?? 'model units';
    const numericField = (
        field: 'distance' | 'distance2' | 'angle',
        labelText: string,
        value: string,
        onChange: (value: string) => void,
        initialFocus?: boolean
    ): React.ReactElement => (
        <>
            <NukeFormRow label={labelText} className="cad-feature-dialog-row">
                <input
                    type="text"
                    inputMode="decimal"
                    data-nuke-dialog-initial-focus={initialFocus === true ? true : undefined}
                    aria-label={labelText}
                    aria-invalid={invalid === field}
                    aria-describedby={invalid === field ? messageId : field === 'angle' ? undefined : `${id}-units-${field}`}
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                />
                {field !== 'angle' && <span id={`${id}-units-${field}`}>{unitLabel}</span>}
            </NukeFormRow>
            {invalid === field && !result.ok && (
                <div id={messageId} role="alert" className="cad-feature-dialog-error">
                    {result.message}
                </div>
            )}
        </>
    );
    return (
        <NukeDialog
            title={props.editFeatureId !== undefined ? 'Edit Chamfer' : 'Chamfer'}
            onClose={props.onCancel}
            modal={props.isPicking !== true}
            closeOnEscape={false}
            className={editorDialogClassName('chamfer', drag.position !== undefined)}
            style={drag.style}
            rootProps={{ ref: drag.panelRef, ...drag.handleProps }}
            footer={
                <EditorFooter
                    edit={props.editFeatureId !== undefined}
                    canSubmit={canSubmit}
                    showStatus={preview.showPreview}
                    status={previewStatus}
                    onSubmit={submit}
                    onCancel={props.onCancel}
                />
            }
        >
            <div ref={fields} className="cad-pad-fields cad-feature-editor-fields">
                {blocker !== undefined && (
                    <div role="alert" className="cad-feature-dialog-error">
                        {blocker}
                    </div>
                )}
                {props.submitError !== undefined && (
                    <div role="alert" className="cad-feature-dialog-error">
                        {props.submitError}
                    </div>
                )}
                {notice !== undefined && (
                    <div role="status" className="cad-feature-dialog-label cad-feature-editor-notice">
                        {notice}
                    </div>
                )}
                <BodyRow {...props} allowNewBody={false} onBodyIdChange={changeBody} />
                <NukeFormRow label="Mode" className="cad-feature-dialog-row">
                    <NukeSelect
                        ariaLabel="Mode"
                        value={draft.mode}
                        options={[
                            { value: 'symmetric', label: 'Symmetric distance' },
                            { value: 'twoDistance', label: 'Two distances' },
                            { value: 'distanceAngle', label: 'Distance + angle' }
                        ]}
                        onChange={(mode) => change({ mode: mode as ChamferEditorMode })}
                    />
                </NukeFormRow>
                {draft.mode === 'symmetric' &&
                    numericField('distance', 'Distance', draft.distance, (distance) => change({ distance }), true)}
                {draft.mode === 'twoDistance' && (
                    <>
                        {numericField('distance', 'Distance 1', draft.distance, (distance) => change({ distance }), true)}
                        {numericField('distance2', 'Distance 2', draft.distance2, (distance2) => change({ distance2 }))}
                    </>
                )}
                {draft.mode === 'distanceAngle' && (
                    <>
                        {numericField('distance', 'Distance', draft.distance, (distance) => change({ distance }), true)}
                        {numericField('angle', 'Angle (°)', draft.angle, (angle) => change({ angle }))}
                    </>
                )}
                <ChamferDiagram mode={draft.mode} />
                <EdgeControls
                    edges={draft.edges}
                    tangentChain={draft.tangentChain}
                    onTangentChainChange={(tangentChain) => onDraftChange((previous) => ({ ...previous, tangentChain }))}
                    isPicking={props.isPicking === true}
                    edgesInvalid={edgesInvalid}
                    canStartPick={props.onStartEdgePick !== undefined && blocker === undefined}
                    errorId={messageId}
                    onTogglePick={() =>
                        props.isPicking === true
                            ? props.onCancelPick?.()
                            : props.onStartEdgePick?.(
                                  (ref) => onDraftChange((previous) => ({ ...previous, edges: [...previous.edges, ref] })),
                                  draft.tangentChain
                              )
                    }
                    onRemoveEdge={(index) => onDraftChange((previous) => ({ ...previous, edges: removeEdgeAt(previous.edges, index) }))}
                />
                {edgesInvalid && !result.ok && (
                    <div id={messageId} role="alert" className="cad-feature-dialog-error">
                        {result.message}
                    </div>
                )}
                <LabelRow {...props} />
                {preview.showPreview && (
                    <PreviewToggle
                        enabled={preview.enabled}
                        canPreview={canPreview}
                        canToggle={preview.canToggle}
                        onEnabledChange={preview.setEnabled}
                    />
                )}
            </div>
        </NukeDialog>
    );
}
