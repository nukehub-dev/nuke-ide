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
 * Typed one-shot creation context for selection-action prefill.
 *
 * Contexts are plain frozen data captured by the selection-action bar; they
 * are consumed once by the viewport host when an editor or sketch setup opens
 * and are never registered with Repeat, command history, or persistence.
 * Callers clear the adapter on cancel, editor change, model replacement, or
 * disposal.
 *
 * @module nuke-cad/browser/widgets/cad-viewport
 */

import { validateTopologyRef, type TopologyRef } from '../../../common/topology-refs';
import type { MeasureToolMode } from '../../viewer-core/measure-tool';

/** Model identity captured with an action; activation requires an exact match. */
export interface SelectionActionStamp {
    readonly documentEpoch: number;
    readonly documentRevision: number;
    readonly meshGeneration: number;
    readonly buildStamp?: string | number;
}

interface CreationContextBase {
    readonly stamp: SelectionActionStamp;
    readonly selectionKey: string;
    readonly occurrenceId?: string;
}

/** Fillet/chamfer editor prefill seeded with exact picked edge references. */
export interface SelectionFeatureCreationContext extends CreationContextBase {
    readonly kind: 'feature';
    readonly actionId: 'fillet' | 'chamfer';
    readonly type: 'fillet' | 'chamfer';
    readonly bodyId: string;
    readonly edges: readonly TopologyRef[];
    /** Tangent expansion stays an explicit in-editor operation. */
    readonly tangentChain: false;
}

/** Sketch-on-face setup prefill with an editable datum offset. */
export interface SelectionSketchOnFaceCreationContext extends CreationContextBase {
    readonly kind: 'sketch-on-face';
    readonly actionId: 'sketchOnFace';
    readonly bodyId: string;
    readonly faceRef: TopologyRef;
    readonly datum: {
        readonly kind: 'face';
        readonly reference: TopologyRef;
        readonly offset: number;
    };
}

/** Measure mode start; `point` is present only when an exact vertex point is accepted. */
export interface SelectionMeasureCreationContext extends CreationContextBase {
    readonly kind: 'measure';
    readonly actionId: 'measure';
    readonly tool: MeasureToolMode;
    readonly startsFreshMode: boolean;
    readonly point?: readonly [number, number, number];
}

/** One-shot context accepted by the viewport host prefill seam. */
export type SelectionActionCreationContext =
    SelectionFeatureCreationContext | SelectionSketchOnFaceCreationContext | SelectionMeasureCreationContext;

/** Host-facing feature-editor seed derived from a creation context. */
export interface FeatureEditorPrefill {
    readonly type: 'fillet' | 'chamfer';
    readonly bodyId: string;
    readonly edges: readonly TopologyRef[];
    readonly tangentChain: false;
}

/** Host-facing sketch setup seed derived from a creation context. */
export interface SketchOnFacePrefill {
    readonly datumKind: 'face';
    readonly bodyId: string;
    readonly reference: TopologyRef;
    readonly offset: number;
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function isPoint3(value: unknown): value is readonly [number, number, number] {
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

function cloneTopologyRef(ref: TopologyRef): TopologyRef {
    return deepFreeze(JSON.parse(JSON.stringify(ref)) as TopologyRef);
}

function validStamp(stamp: unknown): stamp is SelectionActionStamp {
    if (stamp === null || typeof stamp !== 'object') {
        return false;
    }
    const candidate = stamp as Partial<SelectionActionStamp>;
    if (
        !isFiniteNumber(candidate.documentEpoch) ||
        !isFiniteNumber(candidate.documentRevision) ||
        !isFiniteNumber(candidate.meshGeneration)
    ) {
        return false;
    }
    if (candidate.buildStamp !== undefined) {
        if (typeof candidate.buildStamp === 'number') {
            if (!isFiniteNumber(candidate.buildStamp)) {
                return false;
            }
        } else if (typeof candidate.buildStamp !== 'string') {
            return false;
        }
    }
    return true;
}

function validBase(context: { readonly stamp?: unknown; readonly selectionKey?: unknown; readonly occurrenceId?: unknown }): boolean {
    if (!validStamp(context.stamp)) {
        return false;
    }
    if (typeof context.selectionKey !== 'string' || context.selectionKey.length === 0) {
        return false;
    }
    if (context.occurrenceId !== undefined && typeof context.occurrenceId !== 'string') {
        return false;
    }
    return true;
}

/** Validate and deep-freeze a creation context; returns undefined for malformed data. */
export function normalizeSelectionCreationContext(context: unknown): SelectionActionCreationContext | undefined {
    if (context === null || typeof context !== 'object') {
        return undefined;
    }
    const candidate = context as Partial<SelectionActionCreationContext> & Record<string, unknown>;
    if (!validBase(candidate)) {
        return undefined;
    }
    const base = {
        stamp: deepFreeze({
            documentEpoch: candidate.stamp!.documentEpoch,
            documentRevision: candidate.stamp!.documentRevision,
            meshGeneration: candidate.stamp!.meshGeneration,
            ...(candidate.stamp!.buildStamp !== undefined ? { buildStamp: candidate.stamp!.buildStamp } : {})
        }),
        selectionKey: candidate.selectionKey!,
        ...(candidate.occurrenceId !== undefined ? { occurrenceId: candidate.occurrenceId } : {})
    };
    if (candidate.kind === 'feature') {
        const type = candidate.type;
        if (type !== 'fillet' && type !== 'chamfer') {
            return undefined;
        }
        if (candidate.actionId !== type) {
            return undefined;
        }
        const bodyId = candidate.bodyId;
        if (typeof bodyId !== 'string' || bodyId.length === 0) {
            return undefined;
        }
        const edges = candidate.edges;
        if (!Array.isArray(edges) || edges.length === 0) {
            return undefined;
        }
        const frozenEdges: TopologyRef[] = [];
        for (const edge of edges) {
            if (edge === null || typeof edge !== 'object' || edge.kind !== 'edge' || !validateTopologyRef(edge).valid) {
                return undefined;
            }
            frozenEdges.push(cloneTopologyRef(edge));
        }
        return deepFreeze({
            ...base,
            kind: 'feature',
            actionId: type,
            type,
            bodyId,
            edges: frozenEdges,
            tangentChain: false
        });
    }
    if (candidate.kind === 'sketch-on-face') {
        if (candidate.actionId !== 'sketchOnFace') {
            return undefined;
        }
        const bodyId = candidate.bodyId;
        if (typeof bodyId !== 'string' || bodyId.length === 0) {
            return undefined;
        }
        const faceRef = candidate.faceRef;
        if (faceRef === null || typeof faceRef !== 'object' || faceRef.kind !== 'face' || !validateTopologyRef(faceRef).valid) {
            return undefined;
        }
        const datum = candidate.datum as
            { readonly kind?: unknown; readonly reference?: TopologyRef; readonly offset?: unknown } | undefined;
        if (datum === undefined || datum.kind !== 'face' || !isFiniteNumber(datum.offset)) {
            return undefined;
        }
        if (
            datum.reference === undefined ||
            datum.reference.kind !== 'face' ||
            !validateTopologyRef(datum.reference).valid ||
            JSON.stringify(datum.reference) !== JSON.stringify(faceRef)
        ) {
            return undefined;
        }
        return deepFreeze({
            ...base,
            kind: 'sketch-on-face',
            actionId: 'sketchOnFace',
            bodyId,
            faceRef: cloneTopologyRef(faceRef),
            datum: {
                kind: 'face',
                reference: cloneTopologyRef(faceRef),
                offset: datum.offset
            }
        });
    }
    if (candidate.kind === 'measure') {
        if (candidate.actionId !== 'measure') {
            return undefined;
        }
        const tool = candidate.tool;
        if (tool !== 'distance' && tool !== 'angle' && tool !== 'radius') {
            return undefined;
        }
        if (typeof candidate.startsFreshMode !== 'boolean') {
            return undefined;
        }
        const point = candidate.point;
        if (point !== undefined && !isPoint3(point)) {
            return undefined;
        }
        return deepFreeze({
            ...base,
            kind: 'measure',
            actionId: 'measure',
            tool,
            startsFreshMode: candidate.startsFreshMode,
            ...(point !== undefined ? { point: [point[0], point[1], point[2]] as const } : {})
        });
    }
    return undefined;
}

/** Exact stamp comparison used before consuming or activating a context. */
export function selectionStampsEqual(a: SelectionActionStamp, b: SelectionActionStamp): boolean {
    return (
        a.documentEpoch === b.documentEpoch &&
        a.documentRevision === b.documentRevision &&
        a.meshGeneration === b.meshGeneration &&
        (a.buildStamp ?? undefined) === (b.buildStamp ?? undefined)
    );
}

/** Whether a one-shot context is still valid for the given stamp/selection/action. */
export function selectionContextMatches(
    context: SelectionActionCreationContext,
    expected: {
        readonly stamp: SelectionActionStamp;
        readonly selectionKey: string;
        readonly actionId?: string;
    }
): boolean {
    return (
        selectionStampsEqual(context.stamp, expected.stamp) &&
        context.selectionKey === expected.selectionKey &&
        (expected.actionId === undefined || context.actionId === expected.actionId)
    );
}

/** Map a feature creation context to the host editor seed. */
export function featureEditorPrefillFromContext(context: SelectionActionCreationContext | undefined): FeatureEditorPrefill | undefined {
    if (context?.kind !== 'feature') {
        return undefined;
    }
    return {
        type: context.type,
        bodyId: context.bodyId,
        edges: context.edges,
        tangentChain: false
    };
}

/** Map a sketch-on-face context to the sketch setup seed. */
export function sketchOnFacePrefillFromContext(context: SelectionActionCreationContext | undefined): SketchOnFacePrefill | undefined {
    if (context?.kind !== 'sketch-on-face') {
        return undefined;
    }
    return {
        datumKind: 'face',
        bodyId: context.bodyId,
        reference: context.faceRef,
        offset: context.datum.offset
    };
}

/**
 * One-shot prefill adapter. `arm` stores a frozen context; `consume` returns it
 * once only when the current stamp/selection/action still matches. Cancel,
 * editor change, model replacement, and disposal clear any pending context.
 */
export class SelectionActionPrefillAdapter {
    private pendingContext: SelectionActionCreationContext | undefined;

    get hasPending(): boolean {
        return this.pendingContext !== undefined;
    }

    /** Read-only inspection for rendering/tests; consuming still clears it. */
    get pending(): SelectionActionCreationContext | undefined {
        return this.pendingContext;
    }

    /** Arm (replace) the pending one-shot context; invalid contexts clear it. */
    arm(context: SelectionActionCreationContext): boolean {
        const normalized = normalizeSelectionCreationContext(context);
        this.pendingContext = normalized;
        return normalized !== undefined;
    }

    /**
     * Consume the pending context once. A stale or mismatched context is
     * discarded without being returned; every call clears the pending slot.
     */
    consume(expected: {
        readonly stamp: SelectionActionStamp;
        readonly selectionKey: string;
        readonly actionId?: string;
    }): SelectionActionCreationContext | undefined {
        const context = this.pendingContext;
        this.pendingContext = undefined;
        if (context === undefined) {
            return undefined;
        }
        return selectionContextMatches(context, expected) ? context : undefined;
    }

    /** Clear on editor cancel or dismissal. */
    cancel(): void {
        this.pendingContext = undefined;
    }

    /** Clear when the active editor changes. */
    editorChanged(): void {
        this.pendingContext = undefined;
    }

    /** Clear on document/model replacement. */
    modelReplaced(): void {
        this.pendingContext = undefined;
    }

    /** Clear on viewport disposal. */
    dispose(): void {
        this.pendingContext = undefined;
    }
}
