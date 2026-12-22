// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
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
 * Pure contextual selection-action model for the CAD viewport.
 *
 * Maps one validated transient selection detail plus current model/geometry
 * metadata to an ordered, immutable action list (up to three primary actions
 * plus an overflow descriptor), stable invocation context, and one-shot
 * creation context. No DOM, React, or three.js types are used here; the
 * viewport host creates anchors and dispatches the resulting IDs.
 *
 * @module nuke-cad/browser/widgets/cad-viewport
 */

import type { NukeCadDocument } from '../../../common/cad-document';
import { validateTopologyRef, type EdgeFingerprint, type FaceFingerprint, type TopologyRef } from '../../../common/topology-refs';
import type { CadCommandContext, CadCommandSpec } from '../../cad-command-registry';
import type { CadSelection } from '../../state/nuke-cad-state-manager';
import type { MeasureToolMode } from '../../viewer-core/measure-tool';
import { bodyTipFeature, selectionSolidIds } from '../outline-panel/outline-interactions';
import { selectionDetailKey, type SelectionDetail, type SelectionDetailKind } from './selection-filter';
import {
    normalizeSelectionCreationContext,
    selectionContextMatches,
    selectionStampsEqual,
    type SelectionActionCreationContext,
    type SelectionActionStamp
} from './selection-action-context';

export type { SelectionActionStamp } from './selection-action-context';

/** Ordered selection-action identities. */
export type SelectionActionId = 'sketchOnFace' | 'measure' | 'fit' | 'hide' | 'fillet' | 'chamfer' | 'fitSelected' | 'isolate';

/** Kind of selection row selected by the model. */
export type SelectionActionSelectionKind = 'planar-face' | 'face' | 'edge' | 'vertex' | 'solid' | 'imported' | 'none';

/** Deliberate trigger kinds that may show the bar. */
export type SelectionActionTrigger =
    'viewport-pick' | 'box-selection' | 'hover' | 'context-menu' | 'orbit' | 'programmatic-reveal' | 'external-selection';

export type SelectionActionPoint = readonly [number, number, number];

export interface SelectionActionFaceGeometry {
    /** Explicit planarity from the pick; falls back to a planar fingerprint. */
    readonly planar?: boolean;
    readonly fingerprint?: FaceFingerprint;
    readonly point?: SelectionActionPoint;
}

export interface SelectionActionEdgeGeometry {
    readonly fingerprint?: EdgeFingerprint;
    readonly point?: SelectionActionPoint;
}

export interface SelectionActionVertexGeometry {
    readonly point?: SelectionActionPoint;
}

/** Resolved geometry metadata for one solid/feature pick. */
export interface SelectionActionGeometryTarget {
    readonly solidId: number;
    readonly localId?: number;
    readonly occurrenceId?: string;
    readonly bodyId?: string;
    /** Optional attributed feature; must match the current non-suppressed body tip. */
    readonly featureId?: string;
    /** World-space representative hit point, used by the optional section predicate. */
    readonly point?: SelectionActionPoint;
    readonly face?: SelectionActionFaceGeometry;
    readonly edge?: SelectionActionEdgeGeometry;
    readonly vertex?: SelectionActionVertexGeometry;
}

/** Optional retained-hit predicate shared with the section picking layer. */
export interface SelectionActionSectionState {
    readonly active?: boolean;
    readonly selectionRetained?: boolean;
    readonly acceptsPoint?: (point: SelectionActionPoint) => boolean;
}

/** Active viewport surfaces/tools that hide the contextual bar. */
export interface SelectionActionInteractionState {
    readonly sketchActive?: boolean;
    readonly toolActive?: boolean;
    readonly measureActive?: boolean;
    readonly popupOpen?: boolean;
    readonly searchOpen?: boolean;
    readonly shortcutReferenceOpen?: boolean;
    readonly helpOpen?: boolean;
    readonly loading?: boolean;
    readonly featureEditorOpen?: boolean;
    readonly adjustmentActive?: boolean;
    readonly dragActive?: boolean;
    readonly contextMenuOpen?: boolean;
    readonly modalOpen?: boolean;
    readonly rebuildPending?: boolean;
    readonly buildStale?: boolean;
}

/** Resolved command metadata flattened from `cad-command-registry.ts`. */
export interface SelectionActionResolvedCommand {
    readonly id: string;
    readonly label: string;
    readonly shortLabel?: string;
    readonly icon: string;
    readonly enabled: boolean;
    readonly disabledReason?: string;
}

/** One immutable pointer anchor created in the viewport after a deliberate pick. */
export interface SelectionActionPointerAnchor {
    readonly kind: 'pointer';
    /** Pane-relative CSS pixels of the pointer hit. */
    readonly pointer: { readonly x: number; readonly y: number };
    /** World-space hit point. */
    readonly world: { readonly x: number; readonly y: number; readonly z: number };
    readonly solidId: number;
    readonly occurrenceId?: string;
}

/** One immutable box-selection anchor: pane-relative bounds plus release position. */
export interface SelectionActionBoxAnchor {
    readonly kind: 'box';
    readonly bounds: {
        readonly left: number;
        readonly top: number;
        readonly right: number;
        readonly bottom: number;
    };
    readonly release: { readonly x: number; readonly y: number };
}

export type SelectionActionAnchor = SelectionActionPointerAnchor | SelectionActionBoxAnchor;

/** Stable invocation context attached to every action descriptor. */
export interface SelectionActionInvocationContext {
    readonly actionId: SelectionActionId;
    readonly selectionKey: string;
    readonly stamp: SelectionActionStamp;
    readonly detail?: SelectionDetail;
    readonly selectionKind: SelectionActionSelectionKind;
    readonly selectedSolidIds: readonly number[];
    readonly targetSolidIds: readonly number[];
    readonly occurrenceId?: string;
    readonly bodyId?: string;
    /** Current body tip when the selection has an editable reference. */
    readonly tipFeatureId?: string;
    readonly faceRef?: TopologyRef;
    readonly edgeRef?: TopologyRef;
    readonly vertexPoint?: SelectionActionPoint;
}

/** One ordered selection action. */
export interface SelectionActionDescriptor {
    readonly id: SelectionActionId;
    /** Short action-bar label (up to three primary buttons). */
    readonly label: string;
    /** Existing-style context-menu caption for the overflow/More menu. */
    readonly menuLabel: string;
    readonly accessibleLabel: string;
    readonly tooltip: string;
    readonly icon: string;
    readonly enabled: boolean;
    readonly disabledReason?: string;
    readonly source: 'selection-action' | 'cad-command-registry' | 'viewport-context-menu';
    readonly commandId?: string;
    readonly selectionCount?: number;
    readonly startsFreshMode?: boolean;
    readonly measureHint?: string;
    readonly creationContext?: SelectionActionCreationContext;
    readonly context: SelectionActionInvocationContext;
}

/** Final overflow descriptor used to open the existing context menu. */
export interface SelectionActionMoreDescriptor {
    readonly id: 'more';
    readonly label: 'More';
    readonly menuLabel: 'More actions';
    readonly accessibleLabel: 'More selection and context actions';
    readonly tooltip: 'More actions';
    readonly icon: 'codicon-ellipsis';
    readonly enabled: true;
}

/** Result of {@link buildSelectionActions}. */
export interface SelectionActionBarModel {
    readonly visible: boolean;
    readonly reason?: string;
    readonly selectionKind: SelectionActionSelectionKind;
    /** Every ordered action for the current selection. */
    readonly actions: readonly SelectionActionDescriptor[];
    /** First up-to-three actions rendered as primary buttons. */
    readonly primaryActions: readonly SelectionActionDescriptor[];
    /** Remaining actions exposed through the More/context-menu affordance. */
    readonly overflowActions: readonly SelectionActionDescriptor[];
    readonly more?: SelectionActionMoreDescriptor;
    readonly selectionKey?: string;
    readonly stamp?: SelectionActionStamp;
    readonly anchor?: SelectionActionAnchor;
}

/** Inputs for {@link buildSelectionActions} and activation rechecks. */
export interface SelectionActionModelInput {
    /** True when any CAD model (native, script, STEP) is active. */
    readonly hasModel?: boolean;
    readonly document?: NukeCadDocument;
    readonly stamp: SelectionActionStamp;
    readonly trigger?: SelectionActionTrigger;
    readonly detail?: SelectionDetail;
    readonly selection?: CadSelection;
    readonly visibleSolidIds?: readonly number[];
    readonly hiddenSolidIds?: readonly number[];
    readonly ghostSolidIds?: readonly number[];
    readonly target?: SelectionActionGeometryTarget;
    readonly selectedTargets?: readonly SelectionActionGeometryTarget[];
    readonly interactions?: SelectionActionInteractionState;
    readonly section?: SelectionActionSectionState;
    readonly measureTool?: MeasureToolMode;
    readonly measureSupported?: boolean;
    readonly measureAcceptsPoint?: boolean;
    readonly resolvedCommands?: readonly SelectionActionResolvedCommand[] | ReadonlyMap<string, SelectionActionResolvedCommand>;
    readonly anchor?: SelectionActionAnchor;
}

/** Verification summary for one validated selection target. */
export interface SelectionTargetVerification {
    readonly valid: boolean;
    readonly reason?: string;
    readonly detail?: SelectionDetail;
    readonly target?: SelectionActionGeometryTarget;
    readonly bodyId?: string;
    readonly tipFeatureId?: string;
    /** True when the body has a current non-suppressed native solid feature. */
    readonly bodyEditable: boolean;
    /** True when body + attributed feature/tip agree and are not suppressed/imported. */
    readonly editable: boolean;
    readonly facePlanar: boolean;
    readonly faceRef?: TopologyRef;
    readonly edgeRef?: TopologyRef;
    readonly vertexPoint?: SelectionActionPoint;
    readonly selectedSolidIds: readonly number[];
    readonly visibleSolidIds: readonly number[];
}

/** Verification result for a captured topology reference against fresh inputs. */
export interface SelectionReferenceVerification {
    readonly valid: boolean;
    readonly reason?: string;
    readonly tipFeatureId?: string;
    readonly reference?: TopologyRef;
}

/** Result of rechecking one rendered action before activation. */
export interface SelectionActionActivationResult {
    readonly available: boolean;
    readonly reason?: string;
    readonly action?: SelectionActionDescriptor;
}

/** Keyboard effects for the roving selection-action bar. */
export type SelectionActionBarKeyEffect =
    | { readonly kind: 'focus'; readonly index: number }
    | { readonly kind: 'activate'; readonly index: number }
    | { readonly kind: 'dismiss' }
    | { readonly kind: 'unhandled' };

/**
 * Resolve roving keyboard navigation for a bar with `count` focusable items
 * (primary actions plus optional More). Enter/Space activate the active item,
 * and Escape dismisses the bar without changing the selection.
 */
export function resolveSelectionActionBarKey(key: string, activeIndex: number, count: number): SelectionActionBarKeyEffect {
    if (key === 'Escape') {
        return { kind: 'dismiss' };
    }
    if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
        return Number.isInteger(activeIndex) && activeIndex >= 0 && activeIndex < count
            ? { kind: 'activate', index: activeIndex }
            : { kind: 'unhandled' };
    }
    if (count <= 0) {
        return { kind: 'unhandled' };
    }
    if (key === 'Home') {
        return { kind: 'focus', index: 0 };
    }
    if (key === 'End') {
        return { kind: 'focus', index: count - 1 };
    }
    if (key === 'ArrowRight' || key === 'ArrowLeft') {
        const base = Number.isInteger(activeIndex) && activeIndex >= 0 && activeIndex < count ? activeIndex : 0;
        if (key === 'ArrowRight') {
            return { kind: 'focus', index: (base + 1) % count };
        }
        return { kind: 'focus', index: activeIndex < 0 || activeIndex >= count ? count - 1 : (base - 1 + count) % count };
    }
    return { kind: 'unhandled' };
}

export const SELECTION_ACTION_REASONS = {
    noModel: 'No active CAD model.',
    noDetail: 'No current selection detail.',
    staleDetail: 'The selection is from an older model build.',
    rebuildPending: 'Rebuild the model before using selection actions.',
    interactionActive: 'Selection actions are hidden while another interaction is active.',
    triggerNotDeliberate: 'Selection actions open only after a deliberate viewport pick.',
    selectionMismatch: 'The selection no longer matches the picked geometry.',
    hiddenTarget: 'The selected geometry is not visible.',
    ghostTarget: 'The selected geometry is a preview ghost.',
    clippedTarget: 'The selected geometry is clipped by the section view.',
    wrongOccurrence: 'The selected occurrence no longer matches the model.',
    staleAction: 'The model changed since this selection action appeared.',
    selectionChanged: 'The selection changed.',
    notAvailable: 'This action is not available.',
    edgeReferenceUnavailable: 'Edge reference unavailable; rebuild the model first.',
    faceReferenceUnavailable: 'Face reference unavailable; rebuild the model first.',
    owningFeatureUnavailable: 'The owning feature is suppressed or no longer current.',
    measureUnavailable: 'Measure is not available in this view.',
    noVisibleSelected: 'No visible selected parts.',
    invalidAnchor: 'The selection anchor is invalid.'
} as const;

export const MEASURE_TOOL_HINTS: Readonly<Record<MeasureToolMode, string>> = {
    distance: 'Pick two points in the viewport to measure a distance.',
    angle: 'Pick three points (A, vertex B, C) in the viewport to measure an angle.',
    radius: 'Click a circular edge in the viewport to measure its radius.'
};

const MEASURE_VERTEX_HINT = 'Pick the next point to measure from this vertex.';

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function isFinitePoint(value: unknown): value is SelectionActionPoint {
    return Array.isArray(value) && value.length === 3 && value.every(isFiniteNumber);
}

function deepFreeze<T>(value: T): T {
    if (value !== null && typeof value === 'object') {
        for (const entry of Object.values(value as Record<string, unknown>)) {
            deepFreeze(entry);
        }
        Object.freeze(value);
    }
    return value;
}

function cloneDetail(detail: SelectionDetail): SelectionDetail {
    return Object.freeze({
        generation: detail.generation,
        ...(detail.occurrenceId !== undefined ? { occurrenceId: detail.occurrenceId } : {}),
        solidId: detail.solidId,
        kind: detail.kind,
        localId: detail.localId
    });
}

function cloneTopologyRef(ref: TopologyRef): TopologyRef {
    return deepFreeze(JSON.parse(JSON.stringify(ref)) as TopologyRef);
}

function validStamp(stamp: SelectionActionStamp | undefined): stamp is SelectionActionStamp {
    if (
        stamp === undefined ||
        !isFiniteNumber(stamp.documentEpoch) ||
        !isFiniteNumber(stamp.documentRevision) ||
        !isFiniteNumber(stamp.meshGeneration)
    ) {
        return false;
    }
    if (stamp.buildStamp !== undefined) {
        if (typeof stamp.buildStamp === 'number' && !isFiniteNumber(stamp.buildStamp)) {
            return false;
        }
        if (typeof stamp.buildStamp !== 'string' && typeof stamp.buildStamp !== 'number') {
            return false;
        }
    }
    return true;
}

function freezeStamp(stamp: SelectionActionStamp): SelectionActionStamp {
    return Object.freeze({
        documentEpoch: stamp.documentEpoch,
        documentRevision: stamp.documentRevision,
        meshGeneration: stamp.meshGeneration,
        ...(stamp.buildStamp !== undefined ? { buildStamp: stamp.buildStamp } : {})
    });
}

/** Flatten resolved registry specs into the metadata consumed by the bar model. */
export function resolveSelectionActionCommands(
    commands: readonly CadCommandSpec[],
    context: CadCommandContext
): readonly SelectionActionResolvedCommand[] {
    return commands.map((spec) => {
        const enabled = spec.isEnabled(context);
        return Object.freeze({
            id: spec.id,
            label: spec.label,
            ...(spec.shortLabel !== undefined ? { shortLabel: spec.shortLabel } : {}),
            icon: spec.icon,
            enabled,
            ...(!enabled && spec.disabledReason !== undefined ? { disabledReason: spec.disabledReason(context) ?? undefined } : {})
        });
    });
}

function commandLookup(source: SelectionActionModelInput['resolvedCommands']): (id: string) => SelectionActionResolvedCommand | undefined {
    if (source === undefined) {
        return () => undefined;
    }
    if (source instanceof Map) {
        return (id) => source.get(id);
    }
    const array = source as readonly SelectionActionResolvedCommand[];
    return (id) => array.find((entry) => entry.id === id);
}

/** Validate and freeze a pointer anchor captured by the viewport. */
export function createPointerSelectionActionAnchor(
    input: Omit<SelectionActionPointerAnchor, 'kind'>
): SelectionActionPointerAnchor | undefined {
    if (
        !isFiniteNumber(input.pointer?.x) ||
        !isFiniteNumber(input.pointer?.y) ||
        !isFiniteNumber(input.world?.x) ||
        !isFiniteNumber(input.world?.y) ||
        !isFiniteNumber(input.world?.z) ||
        !Number.isInteger(input.solidId) ||
        input.solidId <= 0
    ) {
        return undefined;
    }
    if (input.occurrenceId !== undefined && typeof input.occurrenceId !== 'string') {
        return undefined;
    }
    return Object.freeze({
        kind: 'pointer',
        pointer: Object.freeze({ x: input.pointer.x, y: input.pointer.y }),
        world: Object.freeze({ x: input.world.x, y: input.world.y, z: input.world.z }),
        solidId: input.solidId,
        ...(input.occurrenceId !== undefined ? { occurrenceId: input.occurrenceId } : {})
    });
}

/** Validate and freeze a box-selection anchor captured by the viewport. */
export function createBoxSelectionActionAnchor(input: Omit<SelectionActionBoxAnchor, 'kind'>): SelectionActionBoxAnchor | undefined {
    const bounds = input.bounds;
    if (
        bounds === undefined ||
        !isFiniteNumber(bounds.left) ||
        !isFiniteNumber(bounds.top) ||
        !isFiniteNumber(bounds.right) ||
        !isFiniteNumber(bounds.bottom) ||
        bounds.right < bounds.left ||
        bounds.bottom < bounds.top ||
        !isFiniteNumber(input.release?.x) ||
        !isFiniteNumber(input.release?.y)
    ) {
        return undefined;
    }
    return Object.freeze({
        kind: 'box',
        bounds: Object.freeze({ left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom }),
        release: Object.freeze({ x: input.release.x, y: input.release.y })
    });
}

/** Validate and freeze any selection-action anchor. */
export function normalizeSelectionActionAnchor(anchor: SelectionActionAnchor | undefined): SelectionActionAnchor | undefined {
    if (anchor === undefined || anchor === null || typeof anchor !== 'object') {
        return undefined;
    }
    if (anchor.kind === 'pointer') {
        return createPointerSelectionActionAnchor(anchor);
    }
    if (anchor.kind === 'box') {
        return createBoxSelectionActionAnchor(anchor);
    }
    return undefined;
}

function sameRefFingerprint(a: TopologyRef, b: TopologyRef): boolean {
    return JSON.stringify(a.fingerprint) === JSON.stringify(b.fingerprint);
}

function resolveTargetForDetail(detail: SelectionDetail, input: SelectionActionModelInput): SelectionActionGeometryTarget {
    if (input.target !== undefined) {
        return input.target;
    }
    const candidates = input.selectedTargets ?? [];
    return (
        candidates.find(
            (target) =>
                target.solidId === detail.solidId &&
                (target.localId === undefined || target.localId === detail.localId) &&
                (target.occurrenceId ?? undefined) === (detail.occurrenceId ?? undefined)
        ) ??
        candidates.find((target) => target.solidId === detail.solidId) ?? {
            solidId: detail.solidId,
            occurrenceId: detail.occurrenceId
        }
    );
}

/** Check whether a geometry target carries a point retained by the optional section predicate. */
function sectionRetained(target: SelectionActionGeometryTarget, section: SelectionActionSectionState | undefined): boolean {
    if (section === undefined || section.active === false) {
        return true;
    }
    if (section.selectionRetained === false) {
        return false;
    }
    if (section.acceptsPoint === undefined) {
        return true;
    }
    const point = target.point ?? target.face?.point ?? target.edge?.point ?? target.vertex?.point;
    if (point === undefined) {
        return false;
    }
    return section.acceptsPoint(point);
}

/**
 * Verify the transient selection detail, visible/occurrence state, section
 * retention, and owning non-suppressed body tip against fresh inputs.
 */
export function verifySelectionTarget(input: SelectionActionModelInput): SelectionTargetVerification {
    const empty: SelectionTargetVerification = {
        valid: false,
        bodyEditable: false,
        editable: false,
        facePlanar: false,
        selectedSolidIds: [],
        visibleSolidIds: []
    };
    if (input === undefined || input === null) {
        return { ...empty, reason: SELECTION_ACTION_REASONS.noModel };
    }
    if (!validStamp(input.stamp)) {
        return { ...empty, reason: SELECTION_ACTION_REASONS.staleAction };
    }
    const hasModel = input.hasModel ?? (input.document !== undefined || input.detail !== undefined || input.selection !== undefined);
    if (!hasModel) {
        return { ...empty, reason: SELECTION_ACTION_REASONS.noModel };
    }
    if (input.interactions?.rebuildPending === true || input.interactions?.buildStale === true) {
        return { ...empty, reason: SELECTION_ACTION_REASONS.rebuildPending };
    }
    const detail = input.detail;
    if (detail === undefined) {
        return { ...empty, reason: SELECTION_ACTION_REASONS.noDetail };
    }
    if (detail.generation !== input.stamp.meshGeneration) {
        return { ...empty, detail, reason: SELECTION_ACTION_REASONS.staleDetail };
    }
    const selection = input.selection ?? { solidId: detail.solidId };
    const selectedSolidIds = selectionSolidIds(selection);
    if (selectedSolidIds.length === 0 || !selectedSolidIds.includes(detail.solidId)) {
        return {
            ...empty,
            detail,
            selectedSolidIds,
            visibleSolidIds: input.visibleSolidIds ? [...input.visibleSolidIds] : [],
            reason: SELECTION_ACTION_REASONS.selectionMismatch
        };
    }
    const hidden = new Set(input.hiddenSolidIds ?? []);
    const ghost = new Set(input.ghostSolidIds ?? []);
    const visible = input.visibleSolidIds !== undefined ? new Set(input.visibleSolidIds) : new Set([...selectedSolidIds, detail.solidId]);
    const visibleSolidIds = [...visible];
    if (hidden.has(detail.solidId) || !visible.has(detail.solidId)) {
        return {
            ...empty,
            detail,
            selectedSolidIds,
            visibleSolidIds,
            reason: SELECTION_ACTION_REASONS.hiddenTarget
        };
    }
    if (ghost.has(detail.solidId)) {
        return {
            ...empty,
            detail,
            selectedSolidIds,
            visibleSolidIds,
            reason: SELECTION_ACTION_REASONS.ghostTarget
        };
    }
    const target = resolveTargetForDetail(detail, input);
    if (
        target.solidId !== detail.solidId ||
        (target.localId !== undefined && target.localId !== detail.localId) ||
        (target.occurrenceId ?? undefined) !== (detail.occurrenceId ?? undefined)
    ) {
        const reason =
            (target.occurrenceId ?? undefined) !== (detail.occurrenceId ?? undefined)
                ? SELECTION_ACTION_REASONS.wrongOccurrence
                : SELECTION_ACTION_REASONS.selectionMismatch;
        return {
            ...empty,
            detail,
            selectedSolidIds,
            visibleSolidIds,
            reason
        };
    }
    if (!sectionRetained(target, input.section)) {
        return {
            ...empty,
            detail,
            target,
            selectedSolidIds,
            visibleSolidIds,
            reason: SELECTION_ACTION_REASONS.clippedTarget
        };
    }

    const bodyId = target.bodyId;
    const document = input.document;
    const body = document !== undefined && bodyId !== undefined ? document.bodies.find((entry) => entry.id === bodyId) : undefined;
    const tipFeatureId =
        document !== undefined && body !== undefined && bodyId !== undefined ? bodyTipFeature(document, bodyId) : undefined;
    const tip =
        tipFeatureId !== undefined && document !== undefined ? document.features.find((feature) => feature.id === tipFeatureId) : undefined;
    let attributedFeatureValid = true;
    if (target.featureId !== undefined && document !== undefined) {
        const attributed = document.features.find((feature) => feature.id === target.featureId);
        attributedFeatureValid =
            attributed !== undefined && !attributed.suppressed && attributed.body === bodyId && attributed.id === tipFeatureId;
    }
    const bodyEditable = body !== undefined && tip !== undefined && tip.type !== 'import';
    const editable = bodyEditable && attributedFeatureValid;

    const faceFingerprint = target.face?.fingerprint;
    const facePlanar = target.face?.planar ?? faceFingerprint?.surfaceType === 'plane';
    let faceRef: TopologyRef | undefined;
    if (editable && tip !== undefined && facePlanar && faceFingerprint !== undefined) {
        const candidate: TopologyRef = { featureId: tip.id, kind: 'face', fingerprint: faceFingerprint };
        if (validateTopologyRef(candidate).valid) {
            faceRef = candidate;
        }
    }
    let edgeRef: TopologyRef | undefined;
    if (editable && tip !== undefined && target.edge?.fingerprint !== undefined) {
        const candidate: TopologyRef = { featureId: tip.id, kind: 'edge', fingerprint: target.edge.fingerprint };
        if (validateTopologyRef(candidate).valid) {
            edgeRef = candidate;
        }
    }
    const vertexPoint =
        target.vertex?.point !== undefined && isFinitePoint(target.vertex.point)
            ? ([target.vertex.point[0], target.vertex.point[1], target.vertex.point[2]] as const)
            : undefined;

    return {
        valid: true,
        detail,
        target,
        ...(bodyId !== undefined ? { bodyId } : {}),
        ...(tipFeatureId !== undefined ? { tipFeatureId } : {}),
        bodyEditable,
        editable,
        facePlanar,
        ...(faceRef !== undefined ? { faceRef } : {}),
        ...(edgeRef !== undefined ? { edgeRef } : {}),
        ...(vertexPoint !== undefined ? { vertexPoint } : {}),
        selectedSolidIds,
        visibleSolidIds
    };
}

/** Verify one topology reference against fresh selection/geometry/occurrence/section/tip inputs. */
export function verifyTopologyReference(reference: TopologyRef, input: SelectionActionModelInput): SelectionReferenceVerification {
    const verification = verifySelectionTarget(input);
    if (!verification.valid || verification.detail === undefined || verification.target === undefined) {
        return { valid: false, reason: verification.reason ?? SELECTION_ACTION_REASONS.noDetail };
    }
    if (!verification.editable || verification.tipFeatureId === undefined) {
        return { valid: false, reason: SELECTION_ACTION_REASONS.faceReferenceUnavailable };
    }
    if (!validateTopologyRef(reference).valid) {
        return { valid: false, reason: 'The topology reference is invalid.' };
    }
    if (reference.featureId !== verification.tipFeatureId) {
        return { valid: false, reason: 'The owning feature is no longer the current body tip.', tipFeatureId: verification.tipFeatureId };
    }
    const kind = verification.detail.kind;
    if (reference.kind === 'face' && kind === 'face' && verification.target.face?.fingerprint !== undefined) {
        const current: TopologyRef = {
            featureId: verification.tipFeatureId,
            kind: 'face',
            fingerprint: verification.target.face.fingerprint
        };
        if (!sameRefFingerprint(reference, current)) {
            return { valid: false, reason: SELECTION_ACTION_REASONS.selectionChanged };
        }
        return { valid: true, tipFeatureId: verification.tipFeatureId, reference: cloneTopologyRef(reference) };
    }
    if (reference.kind === 'edge' && kind === 'edge' && verification.target.edge?.fingerprint !== undefined) {
        const current: TopologyRef = {
            featureId: verification.tipFeatureId,
            kind: 'edge',
            fingerprint: verification.target.edge.fingerprint
        };
        if (!sameRefFingerprint(reference, current)) {
            return { valid: false, reason: SELECTION_ACTION_REASONS.selectionChanged };
        }
        return { valid: true, tipFeatureId: verification.tipFeatureId, reference: cloneTopologyRef(reference) };
    }
    return { valid: false, reason: SELECTION_ACTION_REASONS.selectionChanged };
}

function blockedByInteraction(interactions: SelectionActionInteractionState | undefined): string | undefined {
    if (interactions === undefined) {
        return undefined;
    }
    const flags = Object.values(interactions);
    if (flags.some((flag) => flag === true)) {
        return SELECTION_ACTION_REASONS.interactionActive;
    }
    return undefined;
}

function hiddenModel(reason: string, anchor?: SelectionActionAnchor): SelectionActionBarModel {
    const frozenAnchor = normalizeSelectionActionAnchor(anchor);
    return Object.freeze({
        visible: false,
        reason,
        selectionKind: 'none',
        actions: Object.freeze([]),
        primaryActions: Object.freeze([]),
        overflowActions: Object.freeze([]),
        ...(frozenAnchor !== undefined ? { anchor: frozenAnchor } : {})
    });
}

function makeCurrentSelectionIds(
    selection: CadSelection,
    detail: SelectionDetail | undefined,
    visibleSolidIds?: readonly number[]
): number[] {
    const combined = selectionSolidIds(selection);
    if (combined.length === 0 && detail !== undefined) {
        combined.push(detail.solidId);
    }
    const visible = visibleSolidIds !== undefined ? new Set(visibleSolidIds) : undefined;
    return [...new Set(combined)].filter((id) => visible === undefined || visible.has(id));
}

function commandMeta(
    lookup: (id: string) => SelectionActionResolvedCommand | undefined,
    id: string,
    fallback: { readonly label: string; readonly icon: string }
): {
    readonly label: string;
    readonly icon: string;
    readonly enabled: boolean;
    readonly disabledReason?: string;
    readonly commandId?: string;
} {
    const metadata = lookup(id);
    if (metadata === undefined) {
        return { label: fallback.label, icon: fallback.icon, enabled: true };
    }
    return {
        label: metadata.shortLabel ?? metadata.label,
        icon: metadata.icon,
        enabled: metadata.enabled,
        commandId: metadata.id,
        ...(!metadata.enabled ? { disabledReason: metadata.disabledReason ?? SELECTION_ACTION_REASONS.notAvailable } : {})
    };
}

function buildContext(
    actionId: SelectionActionId,
    selectionKey: string,
    stamp: SelectionActionStamp,
    detail: SelectionDetail | undefined,
    selectionKind: SelectionActionSelectionKind,
    selectedSolidIds: readonly number[],
    targetSolidIds: readonly number[],
    extra: {
        readonly occurrenceId?: string;
        readonly bodyId?: string;
        readonly tipFeatureId?: string;
        readonly faceRef?: TopologyRef;
        readonly edgeRef?: TopologyRef;
        readonly vertexPoint?: SelectionActionPoint;
    }
): SelectionActionInvocationContext {
    return deepFreeze({
        actionId,
        selectionKey,
        stamp,
        ...(detail !== undefined ? { detail: cloneDetail(detail) } : {}),
        selectionKind,
        selectedSolidIds: [...selectedSolidIds],
        targetSolidIds: [...targetSolidIds],
        ...(extra.occurrenceId !== undefined ? { occurrenceId: extra.occurrenceId } : {}),
        ...(extra.bodyId !== undefined ? { bodyId: extra.bodyId } : {}),
        ...(extra.tipFeatureId !== undefined ? { tipFeatureId: extra.tipFeatureId } : {}),
        ...(extra.faceRef !== undefined ? { faceRef: extra.faceRef } : {}),
        ...(extra.edgeRef !== undefined ? { edgeRef: extra.edgeRef } : {}),
        ...(extra.vertexPoint !== undefined ? { vertexPoint: [...extra.vertexPoint] } : {})
    });
}

/**
 * Build the ordered contextual action list for the current validated pick.
 * Returns a hidden, empty model for stale/invalid selections and active
 * competing interactions.
 */
export function buildSelectionActions(input: SelectionActionModelInput): SelectionActionBarModel {
    if (input === undefined || input === null) {
        return hiddenModel(SELECTION_ACTION_REASONS.noModel);
    }
    if (!validStamp(input.stamp)) {
        return hiddenModel(SELECTION_ACTION_REASONS.staleAction, input.anchor);
    }
    const hasModel = input.hasModel ?? (input.document !== undefined || input.detail !== undefined || input.selection !== undefined);
    if (!hasModel) {
        return hiddenModel(SELECTION_ACTION_REASONS.noModel);
    }
    const trigger = input.trigger ?? 'viewport-pick';
    if (trigger !== 'viewport-pick' && trigger !== 'box-selection') {
        return hiddenModel(SELECTION_ACTION_REASONS.triggerNotDeliberate);
    }
    if (input.interactions?.rebuildPending === true || input.interactions?.buildStale === true) {
        return hiddenModel(SELECTION_ACTION_REASONS.rebuildPending);
    }
    const interactionReason = blockedByInteraction(input.interactions);
    if (interactionReason !== undefined) {
        return hiddenModel(interactionReason);
    }
    const stamp = freezeStamp(input.stamp);
    const anchor = normalizeSelectionActionAnchor(input.anchor);
    if (input.anchor !== undefined && anchor === undefined) {
        return hiddenModel(SELECTION_ACTION_REASONS.invalidAnchor);
    }

    const detail = input.detail;
    if (detail === undefined) {
        if (trigger !== 'box-selection') {
            return hiddenModel(SELECTION_ACTION_REASONS.noDetail);
        }
        const selection = input.selection ?? {};
        const visibleIds = makeCurrentSelectionIds(selection, undefined, input.visibleSolidIds);
        if (visibleIds.length === 0) {
            return hiddenModel(SELECTION_ACTION_REASONS.noVisibleSelected);
        }
        const selectionKey = `box:${visibleIds.join(',')}`;
        const lookup = commandLookup(input.resolvedCommands);
        const actions = buildSolidActions({
            stamp,
            selectionKey,
            detail: undefined,
            selectionKind: 'solid',
            selectedSolidIds: visibleIds,
            targetSolidIds: visibleIds,
            occurrenceId: undefined,
            bodyId: undefined,
            lookup
        });
        return finalizeBar('solid', selectionKey, stamp, actions, anchor);
    }

    const verification = verifySelectionTarget(input);
    if (!verification.valid) {
        return hiddenModel(verification.reason ?? SELECTION_ACTION_REASONS.selectionMismatch);
    }
    const resolvedDetail = verification.detail!;
    const selectedSolidIds = verification.selectedSolidIds;
    const visibleSelectedIds = makeCurrentSelectionIds(
        input.selection ?? { solidId: resolvedDetail.solidId },
        resolvedDetail,
        input.visibleSolidIds
    );
    if (visibleSelectedIds.length === 0) {
        return hiddenModel(SELECTION_ACTION_REASONS.noVisibleSelected);
    }
    const selectionKey = `${selectionDetailKey(resolvedDetail)}|${selectedSolidIds.join(',')}|${visibleSelectedIds.join(',')}`;
    const lookup = commandLookup(input.resolvedCommands);
    const baseExtra = {
        occurrenceId: resolvedDetail.occurrenceId,
        bodyId: verification.bodyId,
        tipFeatureId: verification.tipFeatureId
    };

    const multiSelection = selectedSolidIds.length > 1;
    if (resolvedDetail.kind === 'solid' || multiSelection) {
        const selectionKind: SelectionActionSelectionKind = 'solid';
        const actions = buildSolidActions({
            stamp,
            selectionKey,
            detail: resolvedDetail,
            selectionKind,
            selectedSolidIds,
            targetSolidIds: visibleSelectedIds,
            ...baseExtra,
            lookup
        });
        return finalizeBar(selectionKind, selectionKey, stamp, actions, anchor);
    }

    const kind: SelectionDetailKind = resolvedDetail.kind;
    if (kind === 'face') {
        const planarEditable = verification.editable && verification.facePlanar && verification.faceRef !== undefined;
        if (planarEditable) {
            const faceRef = cloneTopologyRef(verification.faceRef!);
            const creationContext = normalizeSelectionCreationContext({
                kind: 'sketch-on-face',
                actionId: 'sketchOnFace',
                bodyId: verification.bodyId!,
                faceRef,
                datum: { kind: 'face', reference: faceRef, offset: 0 },
                stamp,
                selectionKey,
                ...(resolvedDetail.occurrenceId !== undefined ? { occurrenceId: resolvedDetail.occurrenceId } : {})
            });
            const actions = [
                makeDescriptor({
                    id: 'sketchOnFace',
                    label: 'Sketch on Face',
                    menuLabel: 'Sketch on Face',
                    accessibleLabel: 'Sketch on Face',
                    tooltip: 'Start a sketch on this planar face',
                    icon: 'codicon-nuke-cad-sketch',
                    enabled: creationContext !== undefined,
                    ...(creationContext === undefined ? { disabledReason: SELECTION_ACTION_REASONS.faceReferenceUnavailable } : {}),
                    source: 'selection-action',
                    ...(creationContext !== undefined ? { creationContext } : {}),
                    context: buildContext(
                        'sketchOnFace',
                        selectionKey,
                        stamp,
                        resolvedDetail,
                        'planar-face',
                        selectedSolidIds,
                        [resolvedDetail.solidId],
                        { ...baseExtra, faceRef }
                    )
                }),
                makeMeasureAction({
                    input,
                    stamp,
                    selectionKey,
                    detail: resolvedDetail,
                    selectionKind: 'planar-face',
                    selectedSolidIds,
                    targetSolidIds: [resolvedDetail.solidId],
                    extra: baseExtra,
                    lookup,
                    startsFresh: true
                }),
                makeViewAction({
                    id: 'fit',
                    label: 'Fit',
                    menuLabel: 'Fit to Solid',
                    accessibleLabel: 'Fit selected face',
                    tooltip: 'Fit this face in the view',
                    icon: 'codicon-zoom-in',
                    selectionCount: 1,
                    stamp,
                    selectionKey,
                    detail: resolvedDetail,
                    selectionKind: 'planar-face',
                    selectedSolidIds,
                    targetSolidIds: [resolvedDetail.solidId],
                    extra: baseExtra
                })
            ];
            return finalizeBar('planar-face', selectionKey, stamp, actions, anchor);
        }
        if (verification.bodyEditable) {
            const actions = [
                makeMeasureAction({
                    input,
                    stamp,
                    selectionKey,
                    detail: resolvedDetail,
                    selectionKind: 'face',
                    selectedSolidIds,
                    targetSolidIds: [resolvedDetail.solidId],
                    extra: baseExtra,
                    lookup,
                    startsFresh: true
                }),
                makeViewAction({
                    id: 'fit',
                    label: 'Fit',
                    menuLabel: 'Fit to Solid',
                    accessibleLabel: 'Fit selected face',
                    tooltip: 'Fit this face in the view',
                    icon: 'codicon-zoom-in',
                    selectionCount: 1,
                    stamp,
                    selectionKey,
                    detail: resolvedDetail,
                    selectionKind: 'face',
                    selectedSolidIds,
                    targetSolidIds: [resolvedDetail.solidId],
                    extra: baseExtra
                }),
                makeViewAction({
                    id: 'hide',
                    label: 'Hide',
                    menuLabel: 'Hide Solid',
                    accessibleLabel: 'Hide selected solid',
                    tooltip: 'Hide the owning solid',
                    icon: 'codicon-eye-closed',
                    selectionCount: 1,
                    stamp,
                    selectionKey,
                    detail: resolvedDetail,
                    selectionKind: 'face',
                    selectedSolidIds,
                    targetSolidIds: [resolvedDetail.solidId],
                    extra: baseExtra
                })
            ];
            return finalizeBar('face', selectionKey, stamp, actions, anchor);
        }
        const actions = buildImportedActions({
            input,
            stamp,
            selectionKey,
            detail: resolvedDetail,
            selectedSolidIds,
            targetSolidIds: [resolvedDetail.solidId],
            extra: baseExtra,
            lookup
        });
        return finalizeBar('imported', selectionKey, stamp, actions, anchor);
    }

    if (kind === 'edge') {
        if (verification.bodyEditable) {
            const edgeRef = verification.edgeRef !== undefined ? cloneTopologyRef(verification.edgeRef) : undefined;
            const makeFeatureAction = (type: 'fillet' | 'chamfer'): SelectionActionDescriptor => {
                const meta = commandMeta(lookup, type, {
                    label: type === 'fillet' ? 'Fillet' : 'Chamfer',
                    icon: type === 'fillet' ? 'codicon-nuke-cad-fillet' : 'codicon-nuke-cad-chamfer'
                });
                const creationContext =
                    edgeRef !== undefined && meta.enabled && verification.bodyId !== undefined
                        ? normalizeSelectionCreationContext({
                              kind: 'feature',
                              actionId: type,
                              type,
                              bodyId: verification.bodyId,
                              edges: [edgeRef],
                              tangentChain: false,
                              stamp,
                              selectionKey,
                              ...(resolvedDetail.occurrenceId !== undefined ? { occurrenceId: resolvedDetail.occurrenceId } : {})
                          })
                        : undefined;
                const enabled = meta.enabled && edgeRef !== undefined && creationContext !== undefined;
                const reason = !meta.enabled
                    ? meta.disabledReason
                    : !verification.editable
                      ? SELECTION_ACTION_REASONS.owningFeatureUnavailable
                      : edgeRef === undefined
                        ? SELECTION_ACTION_REASONS.edgeReferenceUnavailable
                        : creationContext === undefined
                          ? SELECTION_ACTION_REASONS.notAvailable
                          : undefined;
                return makeDescriptor({
                    id: type,
                    label: meta.label,
                    menuLabel: meta.label,
                    accessibleLabel: meta.label,
                    tooltip: enabled ? `${meta.label} this edge` : (reason ?? `${meta.label} is unavailable`),
                    icon: meta.icon,
                    enabled,
                    ...(reason !== undefined ? { disabledReason: reason } : {}),
                    source: meta.commandId !== undefined ? 'cad-command-registry' : 'selection-action',
                    ...(meta.commandId !== undefined ? { commandId: meta.commandId } : {}),
                    ...(creationContext !== undefined ? { creationContext } : {}),
                    context: buildContext(type, selectionKey, stamp, resolvedDetail, 'edge', selectedSolidIds, [resolvedDetail.solidId], {
                        ...baseExtra,
                        ...(edgeRef !== undefined ? { edgeRef } : {})
                    })
                });
            };
            const actions = [
                makeFeatureAction('fillet'),
                makeFeatureAction('chamfer'),
                makeMeasureAction({
                    input,
                    stamp,
                    selectionKey,
                    detail: resolvedDetail,
                    selectionKind: 'edge',
                    selectedSolidIds,
                    targetSolidIds: [resolvedDetail.solidId],
                    extra: { ...baseExtra, ...(edgeRef !== undefined ? { edgeRef } : {}) },
                    lookup,
                    startsFresh: true
                })
            ];
            return finalizeBar('edge', selectionKey, stamp, actions, anchor);
        }
        const actions = buildImportedActions({
            input,
            stamp,
            selectionKey,
            detail: resolvedDetail,
            selectedSolidIds,
            targetSolidIds: [resolvedDetail.solidId],
            extra: baseExtra,
            lookup
        });
        return finalizeBar('imported', selectionKey, stamp, actions, anchor);
    }

    if (kind === 'vertex') {
        if (verification.bodyEditable) {
            const tool = input.measureTool ?? 'distance';
            const acceptsPoint = input.measureAcceptsPoint ?? tool !== 'radius';
            const seedPoint = verification.vertexPoint !== undefined && acceptsPoint ? verification.vertexPoint : undefined;
            const actions = [
                makeMeasureAction({
                    input,
                    stamp,
                    selectionKey,
                    detail: resolvedDetail,
                    selectionKind: 'vertex',
                    selectedSolidIds,
                    targetSolidIds: [resolvedDetail.solidId],
                    extra: { ...baseExtra, ...(seedPoint !== undefined ? { vertexPoint: seedPoint } : {}) },
                    lookup,
                    startsFresh: seedPoint === undefined,
                    ...(seedPoint !== undefined ? { vertexPoint: seedPoint } : {})
                }),
                makeViewAction({
                    id: 'fit',
                    label: 'Fit',
                    menuLabel: 'Fit to Solid',
                    accessibleLabel: 'Fit selected vertex',
                    tooltip: 'Fit the owning solid in the view',
                    icon: 'codicon-zoom-in',
                    selectionCount: 1,
                    stamp,
                    selectionKey,
                    detail: resolvedDetail,
                    selectionKind: 'vertex',
                    selectedSolidIds,
                    targetSolidIds: [resolvedDetail.solidId],
                    extra: { ...baseExtra, ...(verification.vertexPoint !== undefined ? { vertexPoint: verification.vertexPoint } : {}) }
                })
            ];
            return finalizeBar('vertex', selectionKey, stamp, actions, anchor);
        }
        const actions = buildImportedActions({
            input,
            stamp,
            selectionKey,
            detail: resolvedDetail,
            selectedSolidIds,
            targetSolidIds: [resolvedDetail.solidId],
            extra: baseExtra,
            lookup
        });
        return finalizeBar('imported', selectionKey, stamp, actions, anchor);
    }

    const actions = buildImportedActions({
        input,
        stamp,
        selectionKey,
        detail: resolvedDetail,
        selectedSolidIds,
        targetSolidIds: [resolvedDetail.solidId],
        extra: baseExtra,
        lookup
    });
    return finalizeBar('imported', selectionKey, stamp, actions, anchor);
}

function makeDescriptor(
    descriptor: Omit<SelectionActionDescriptor, 'context'> & { readonly context: SelectionActionInvocationContext }
): SelectionActionDescriptor {
    return deepFreeze({
        ...descriptor,
        context: deepFreeze(descriptor.context)
    });
}

function makeViewAction(options: {
    readonly id: 'fit' | 'hide' | 'fitSelected' | 'isolate';
    readonly label: string;
    readonly menuLabel: string;
    readonly accessibleLabel: string;
    readonly tooltip: string;
    readonly icon: string;
    readonly selectionCount: number;
    readonly stamp: SelectionActionStamp;
    readonly selectionKey: string;
    readonly detail: SelectionDetail | undefined;
    readonly selectionKind: SelectionActionSelectionKind;
    readonly selectedSolidIds: readonly number[];
    readonly targetSolidIds: readonly number[];
    readonly extra: {
        readonly occurrenceId?: string;
        readonly bodyId?: string;
        readonly tipFeatureId?: string;
        readonly faceRef?: TopologyRef;
        readonly edgeRef?: TopologyRef;
        readonly vertexPoint?: SelectionActionPoint;
    };
}): SelectionActionDescriptor {
    const enabled = options.targetSolidIds.length > 0;
    return makeDescriptor({
        id: options.id,
        label: options.label,
        menuLabel: options.menuLabel,
        accessibleLabel: options.accessibleLabel,
        tooltip: enabled ? options.tooltip : SELECTION_ACTION_REASONS.noVisibleSelected,
        icon: options.icon,
        enabled,
        ...(!enabled ? { disabledReason: SELECTION_ACTION_REASONS.noVisibleSelected } : {}),
        source: 'viewport-context-menu',
        selectionCount: options.selectionCount,
        context: buildContext(
            options.id,
            options.selectionKey,
            options.stamp,
            options.detail,
            options.selectionKind,
            options.selectedSolidIds,
            options.targetSolidIds,
            options.extra
        )
    });
}

function makeMeasureAction(options: {
    readonly input: SelectionActionModelInput;
    readonly stamp: SelectionActionStamp;
    readonly selectionKey: string;
    readonly detail: SelectionDetail;
    readonly selectionKind: SelectionActionSelectionKind;
    readonly selectedSolidIds: readonly number[];
    readonly targetSolidIds: readonly number[];
    readonly extra: {
        readonly occurrenceId?: string;
        readonly bodyId?: string;
        readonly tipFeatureId?: string;
        readonly faceRef?: TopologyRef;
        readonly edgeRef?: TopologyRef;
        readonly vertexPoint?: SelectionActionPoint;
    };
    readonly lookup: (id: string) => SelectionActionResolvedCommand | undefined;
    readonly startsFresh: boolean;
    readonly vertexPoint?: SelectionActionPoint;
}): SelectionActionDescriptor {
    const meta = commandMeta(options.lookup, 'measure', { label: 'Measure', icon: 'codicon-nuke-cad-measure' });
    const tool = options.input.measureTool ?? 'distance';
    const supported = options.input.measureSupported !== false;
    const enabled = meta.enabled && supported;
    const disabledReason = !meta.enabled ? meta.disabledReason : !supported ? SELECTION_ACTION_REASONS.measureUnavailable : undefined;
    const seededPoint = options.vertexPoint;
    const creationContext = enabled
        ? normalizeSelectionCreationContext({
              kind: 'measure',
              actionId: 'measure',
              tool,
              startsFreshMode: options.startsFresh,
              ...(seededPoint !== undefined ? { point: seededPoint } : {}),
              stamp: options.stamp,
              selectionKey: options.selectionKey,
              ...(options.detail.occurrenceId !== undefined ? { occurrenceId: options.detail.occurrenceId } : {})
          })
        : undefined;
    const hint = seededPoint !== undefined && !options.startsFresh ? MEASURE_VERTEX_HINT : MEASURE_TOOL_HINTS[tool];
    return makeDescriptor({
        id: 'measure',
        label: meta.label,
        menuLabel: meta.label,
        accessibleLabel: meta.label,
        tooltip: enabled ? `${meta.label}: ${hint}` : (disabledReason ?? SELECTION_ACTION_REASONS.measureUnavailable),
        icon: meta.icon,
        enabled,
        ...(disabledReason !== undefined ? { disabledReason } : {}),
        source: meta.commandId !== undefined ? 'cad-command-registry' : 'selection-action',
        ...(meta.commandId !== undefined ? { commandId: meta.commandId } : {}),
        startsFreshMode: options.startsFresh,
        measureHint: hint,
        ...(creationContext !== undefined ? { creationContext } : {}),
        context: buildContext(
            'measure',
            options.selectionKey,
            options.stamp,
            options.detail,
            options.selectionKind,
            options.selectedSolidIds,
            options.targetSolidIds,
            {
                ...options.extra,
                ...(seededPoint !== undefined ? { vertexPoint: seededPoint } : {})
            }
        )
    });
}

function buildSolidActions(options: {
    readonly stamp: SelectionActionStamp;
    readonly selectionKey: string;
    readonly detail: SelectionDetail | undefined;
    readonly selectionKind: SelectionActionSelectionKind;
    readonly selectedSolidIds: readonly number[];
    readonly targetSolidIds: readonly number[];
    readonly occurrenceId?: string;
    readonly bodyId?: string;
    readonly tipFeatureId?: string;
    readonly lookup: (id: string) => SelectionActionResolvedCommand | undefined;
}): SelectionActionDescriptor[] {
    const count = options.targetSolidIds.length;
    const extra = {
        ...(options.occurrenceId !== undefined ? { occurrenceId: options.occurrenceId } : {}),
        ...(options.bodyId !== undefined ? { bodyId: options.bodyId } : {}),
        ...(options.tipFeatureId !== undefined ? { tipFeatureId: options.tipFeatureId } : {})
    };
    const suffix = count > 1 ? ` (${count})` : '';
    return [
        makeViewAction({
            id: 'fitSelected',
            label: 'Fit Selected',
            menuLabel: `Fit Selected${suffix}`,
            accessibleLabel: count > 1 ? `Fit ${count} selected solids` : 'Fit selected solid',
            tooltip: count > 1 ? `Fit ${count} selected solids in the view` : 'Fit the selected solid in the view',
            icon: 'codicon-zoom-in',
            selectionCount: count,
            stamp: options.stamp,
            selectionKey: options.selectionKey,
            detail: options.detail,
            selectionKind: options.selectionKind,
            selectedSolidIds: options.selectedSolidIds,
            targetSolidIds: options.targetSolidIds,
            extra
        }),
        makeViewAction({
            id: 'isolate',
            label: 'Isolate',
            menuLabel: `${count > 1 ? `Isolate Selected${suffix}` : 'Isolate Solid'}`,
            accessibleLabel: count > 1 ? `Isolate ${count} selected solids` : 'Isolate selected solid',
            tooltip: count > 1 ? `Isolate ${count} selected solids` : 'Isolate the selected solid',
            icon: 'codicon-filter',
            selectionCount: count,
            stamp: options.stamp,
            selectionKey: options.selectionKey,
            detail: options.detail,
            selectionKind: options.selectionKind,
            selectedSolidIds: options.selectedSolidIds,
            targetSolidIds: options.targetSolidIds,
            extra
        }),
        makeViewAction({
            id: 'hide',
            label: 'Hide',
            menuLabel: count > 1 ? `Hide Selected${suffix}` : 'Hide Solid',
            accessibleLabel: count > 1 ? `Hide ${count} selected solids` : 'Hide selected solid',
            tooltip: count > 1 ? `Hide ${count} selected solids` : 'Hide the selected solid',
            icon: 'codicon-eye-closed',
            selectionCount: count,
            stamp: options.stamp,
            selectionKey: options.selectionKey,
            detail: options.detail,
            selectionKind: options.selectionKind,
            selectedSolidIds: options.selectedSolidIds,
            targetSolidIds: options.targetSolidIds,
            extra
        })
    ];
}

function buildImportedActions(options: {
    readonly input: SelectionActionModelInput;
    readonly stamp: SelectionActionStamp;
    readonly selectionKey: string;
    readonly detail: SelectionDetail;
    readonly selectedSolidIds: readonly number[];
    readonly targetSolidIds: readonly number[];
    readonly extra: {
        readonly occurrenceId?: string;
        readonly bodyId?: string;
        readonly tipFeatureId?: string;
    };
    readonly lookup: (id: string) => SelectionActionResolvedCommand | undefined;
}): SelectionActionDescriptor[] {
    const count = options.targetSolidIds.length;
    const meta = commandMeta(options.lookup, 'measure', { label: 'Measure', icon: 'codicon-nuke-cad-measure' });
    const includeMeasure = meta.enabled && options.input.measureSupported !== false;
    const actions: SelectionActionDescriptor[] = [
        makeViewAction({
            id: 'fit',
            label: 'Fit',
            menuLabel: count > 1 ? `Fit Selected (${count})` : 'Fit to Solid',
            accessibleLabel: count > 1 ? `Fit ${count} selected solids` : 'Fit selected selection',
            tooltip: count > 1 ? `Fit ${count} selected solids in the view` : 'Fit the selected geometry in the view',
            icon: 'codicon-zoom-in',
            selectionCount: count,
            stamp: options.stamp,
            selectionKey: options.selectionKey,
            detail: options.detail,
            selectionKind: 'imported',
            selectedSolidIds: options.selectedSolidIds,
            targetSolidIds: options.targetSolidIds,
            extra: options.extra
        }),
        makeViewAction({
            id: 'isolate',
            label: 'Isolate',
            menuLabel: count > 1 ? `Isolate Selected (${count})` : 'Isolate Solid',
            accessibleLabel: count > 1 ? `Isolate ${count} selected solids` : 'Isolate selected solid',
            tooltip: count > 1 ? `Isolate ${count} selected solids` : 'Isolate the selected solid',
            icon: 'codicon-filter',
            selectionCount: count,
            stamp: options.stamp,
            selectionKey: options.selectionKey,
            detail: options.detail,
            selectionKind: 'imported',
            selectedSolidIds: options.selectedSolidIds,
            targetSolidIds: options.targetSolidIds,
            extra: options.extra
        }),
        makeViewAction({
            id: 'hide',
            label: 'Hide',
            menuLabel: count > 1 ? `Hide Selected (${count})` : 'Hide Solid',
            accessibleLabel: count > 1 ? `Hide ${count} selected solids` : 'Hide selected solid',
            tooltip: count > 1 ? `Hide ${count} selected solids` : 'Hide the selected solid',
            icon: 'codicon-eye-closed',
            selectionCount: count,
            stamp: options.stamp,
            selectionKey: options.selectionKey,
            detail: options.detail,
            selectionKind: 'imported',
            selectedSolidIds: options.selectedSolidIds,
            targetSolidIds: options.targetSolidIds,
            extra: options.extra
        })
    ];
    if (includeMeasure) {
        actions.push(
            makeMeasureAction({
                input: options.input,
                stamp: options.stamp,
                selectionKey: options.selectionKey,
                detail: options.detail,
                selectionKind: 'imported',
                selectedSolidIds: options.selectedSolidIds,
                targetSolidIds: options.targetSolidIds,
                extra: options.extra,
                lookup: options.lookup,
                startsFresh: true
            })
        );
    }
    return actions;
}

function finalizeBar(
    selectionKind: SelectionActionSelectionKind,
    selectionKey: string,
    stamp: SelectionActionStamp,
    actions: readonly SelectionActionDescriptor[],
    anchor: SelectionActionAnchor | undefined
): SelectionActionBarModel {
    const frozenActions = Object.freeze([...actions]);
    const primaryActions = Object.freeze(frozenActions.slice(0, 3));
    const overflowActions = Object.freeze(frozenActions.slice(3));
    const more: SelectionActionMoreDescriptor | undefined =
        overflowActions.length > 0
            ? Object.freeze({
                  id: 'more',
                  label: 'More',
                  menuLabel: 'More actions',
                  accessibleLabel: 'More selection and context actions',
                  tooltip: 'More actions',
                  icon: 'codicon-ellipsis',
                  enabled: true
              })
            : undefined;
    return Object.freeze({
        visible: true,
        selectionKind,
        actions: frozenActions,
        primaryActions,
        overflowActions,
        ...(more !== undefined ? { more } : {}),
        selectionKey,
        stamp,
        ...(anchor !== undefined ? { anchor } : {})
    });
}

/**
 * Recheck one rendered action against fresh model/selection state and return
 * the freshly verified descriptor (with fresh creation context) or a reason.
 */
export function recheckSelectionActionAvailability(
    action: SelectionActionDescriptor,
    input: SelectionActionModelInput
): SelectionActionActivationResult {
    if (!validStamp(input?.stamp) || !selectionStampsEqual(action.context.stamp, input.stamp)) {
        return { available: false, reason: SELECTION_ACTION_REASONS.staleAction };
    }
    const fresh = buildSelectionActions(input);
    if (!fresh.visible) {
        return { available: false, reason: fresh.reason ?? SELECTION_ACTION_REASONS.notAvailable };
    }
    if (fresh.selectionKey !== action.context.selectionKey) {
        return { available: false, reason: SELECTION_ACTION_REASONS.selectionChanged };
    }
    const freshAction = fresh.actions.find((candidate) => candidate.id === action.id);
    if (freshAction === undefined) {
        return { available: false, reason: SELECTION_ACTION_REASONS.notAvailable };
    }
    if (!freshAction.enabled) {
        return { available: false, reason: freshAction.disabledReason ?? SELECTION_ACTION_REASONS.notAvailable };
    }
    if (
        freshAction.creationContext !== undefined &&
        action.creationContext !== undefined &&
        !selectionContextMatches(action.creationContext, {
            stamp: freshAction.creationContext.stamp,
            selectionKey: freshAction.creationContext.selectionKey,
            actionId: freshAction.creationContext.actionId
        })
    ) {
        return { available: false, reason: SELECTION_ACTION_REASONS.staleAction };
    }
    return { available: true, action: freshAction };
}

/** Verify a topology reference against fresh selection inputs and return its refreshed copy. */
export function verifySelectionReferenceForAction(
    reference: TopologyRef,
    input: SelectionActionModelInput
): SelectionReferenceVerification {
    return verifyTopologyReference(reference, input);
}

// Keep the constraint helper referenced in type declarations for callers.
export type { SelectionActionCreationContext } from './selection-action-context';
