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
// 3. Neither the name of the copyright holder nor the names of its
//    contributors may be used to endorse or promote products derived from
//    this software without specific prior written permission.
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
 * Pure multi-calculation group helpers for reference comparison.
 *
 * The session controller owns ordering, slot lifetime and fresh resolver
 * validation. This module keeps the identity/duplicate rules and the legacy
 * single-pair projection pure and independently testable.
 *
 * @module nuke-notebook/browser/results/reference
 */

import type { Applied, AppliedGroup, Candidate, Issue, Mapping, NotebookMapping, SelectedRef, SideDraft } from './reference-types';
import { normalizeReferenceText } from './reference-metadata';

/** Issue extended with optional slot/field context (kept backward compatible with Issue). */
export type GroupIssue = Issue &
    Readonly<{
        readonly slotId?: string;
        readonly field?: string;
        readonly relatedSlotId?: string;
    }>;

function freeze<T>(value: T): T {
    return Object.freeze(value);
}

function deepFreeze<T>(value: T): T {
    if (value === null || typeof value !== 'object' || Object.isFrozen(value)) {
        return value;
    }
    Object.freeze(value);
    if (Array.isArray(value)) {
        for (const item of value) {
            deepFreeze(item);
        }
        return value;
    }
    for (const entry of Object.values(value as Record<string, unknown>)) {
        deepFreeze(entry);
    }
    return value;
}

/** Normalize a typed column identifier for duplicate comparison (NFC + trim). */
export function normalizeColumnIdentifier(value: string): string {
    return normalizeReferenceText(value);
}

/** Stable key for full private selected output/pin identity. */
export function selectedRefIdentityKey(ref: SelectedRef): string {
    if (ref.kind === 'pin') {
        return `pin:${ref.pinId}`;
    }
    const identity = ref.identity;
    return [
        'output',
        ref.documentKey,
        String(ref.cellHandle),
        ref.outputId,
        identity.documentKey,
        String(identity.cellHandle),
        identity.outputId,
        identity.cellId ?? '',
        identity.runId ?? '',
        identity.executionGeneration ?? '',
        identity.revision ?? '',
        identity.payloadRevision ?? ''
    ].join('|');
}

/** Canonical mapping description for one CSV side (full digest + normalized mapping). */
export function normalizedCsvMappingKey(side: SideDraft): string | undefined {
    const source = side.source;
    const mapping = side.mapping;
    if (source.kind !== 'csv' || !source.digest || !mapping) {
        return undefined;
    }
    const headers = side.parsed?.headers ?? [];
    const column = (index: number): string => {
        const header = headers[index];
        return header !== undefined ? `${index}:${normalizeColumnIdentifier(header)}` : `${index}`;
    };
    if (mapping.kind === 'points') {
        return [
            'csv',
            source.digest,
            'points',
            `x=${column(mapping.x)}`,
            `y=${column(mapping.y)}`,
            ...(mapping.u !== undefined ? [`u=${column(mapping.u)}`] : [])
        ].join('|');
    }
    return [
        'csv',
        source.digest,
        'bins',
        `low=${column(mapping.low)}`,
        `high=${column(mapping.high)}`,
        `y=${column(mapping.y)}`,
        ...(mapping.u !== undefined ? [`u=${column(mapping.u)}`] : [])
    ].join('|');
}

/** Canonical mapping description for a notebook output/pin mapping. */
export function normalizedNotebookMappingKey(mapping: NotebookMapping | undefined): string | undefined {
    if (!mapping) {
        return undefined;
    }
    if (mapping.kind === 'single-chart') {
        return 'notebook|single-chart';
    }
    return [
        'notebook',
        'table',
        `x=${normalizeColumnIdentifier(mapping.xId)}`,
        `y=${normalizeColumnIdentifier(mapping.yId)}`,
        `u=${mapping.uId !== undefined ? normalizeColumnIdentifier(mapping.uId) : ''}`
    ].join('|');
}

/** User-facing calculation name: ordinal plus the source label when present. */
export function calculationDisplayName(index: number, side: Pick<SideDraft, 'source'>): string {
    const label = side.source.label.trim();
    return label.length > 0 ? `Calculation ${index + 1}: ${label}` : `Calculation ${index + 1}`;
}

/** Source + mapping identity for one calculation side, or undefined when incomplete. */
export function calculationIdentityKey(side: SideDraft): string | undefined {
    if (side.source.kind === 'csv') {
        return normalizedCsvMappingKey(side);
    }
    if ((side.source.kind === 'pin' || side.source.kind === 'output') && side.sourceRef && side.notebookMapping) {
        return [
            side.source.kind,
            selectedRefIdentityKey(side.sourceRef),
            normalizedNotebookMappingKey(side.notebookMapping) ?? 'notebook|missing'
        ].join('|');
    }
    return undefined;
}

/** Source + mapping identity for the reference side, or undefined when incomplete. */
export function referenceIdentityKey(side: SideDraft): string | undefined {
    return side.source.kind === 'csv' ? normalizedCsvMappingKey(side) : undefined;
}

/**
 * Reject duplicate source+mapping pairs: calculations against the reference
 * and against each other. Equal numeric values with distinct attribution stay
 * valid because the identity key contains the full digest/ref identity.
 */
export function identicalGroupSourceIssues(reference: SideDraft, calculations: readonly Candidate[]): readonly GroupIssue[] {
    const issues: GroupIssue[] = [];
    const seen = new Map<string, { readonly slotId: string; readonly displayName?: string }>();
    const referenceKey = referenceIdentityKey(reference);
    if (referenceKey) {
        seen.set(referenceKey, { slotId: 'reference' });
    }
    const singleCalculation = calculations.length === 1;
    for (let index = 0; index < calculations.length; index += 1) {
        const candidate = calculations[index];
        const key = calculationIdentityKey(candidate.side);
        if (!key) {
            continue;
        }
        const currentName = calculationDisplayName(index, candidate.side);
        const prior = seen.get(key);
        if (prior !== undefined) {
            const isReference = prior.slotId === 'reference';
            if (isReference && singleCalculation) {
                issues.push(
                    freeze({
                        code: 'identical-source',
                        message:
                            'Reference and calculation use the same CSV source and mapping. Choose different columns or a different file.'
                    })
                );
            } else if (isReference) {
                issues.push(
                    freeze({
                        code: 'identical-source',
                        slotId: candidate.slotId,
                        field: 'source+mapping',
                        relatedSlotId: 'reference',
                        message:
                            `Reference and ${currentName} use the same source and mapping. ` +
                            'Choose different columns, a different file or a different attributed run.'
                    })
                );
            } else {
                const priorName = prior.displayName ?? 'another calculation';
                issues.push(
                    freeze({
                        code: 'identical-source',
                        slotId: candidate.slotId,
                        field: 'source+mapping',
                        relatedSlotId: prior.slotId,
                        message:
                            `${priorName} and ${currentName} use the same source and mapping. ` +
                            'Choose different columns, a different file or a different attributed run.'
                    })
                );
            }
            continue;
        }
        seen.set(key, { slotId: candidate.slotId, displayName: currentName });
    }
    return freeze(issues);
}

/**
 * Project one frozen applied group member into the legacy single-pair shape.
 * Mapping lines are combined in the historical two-line order.
 */
export function pairAt(group: AppliedGroup, slotId: string): Applied | undefined {
    const member = group.members.find((entry) => entry.slotId === slotId);
    if (member === undefined) {
        return undefined;
    }
    const applied: Applied = {
        reference: group.reference,
        calculation: member.calculation,
        rows: member.rows,
        revision: group.revision,
        mappingSummary: freeze([...group.referenceMapping, ...member.mapping]),
        transformations: freeze({
            reference: group.referenceTransformations,
            calculation: member.transformations
        }),
        draftFingerprint: group.draftFingerprint
    };
    return deepFreeze(applied);
}

/** Canonical mapping key helper re-exported for tests and session callers. */
export function mappingIdentityKey(side: SideDraft): string | undefined {
    return calculationIdentityKey(side);
}

/** True when a CSV mapping uses the same normalized mapped columns. */
export function normalizedMappingsEqual(left: Mapping | undefined, right: Mapping | undefined): boolean {
    if (!left || !right || left.kind !== right.kind) {
        return false;
    }
    if (left.kind === 'points' && right.kind === 'points') {
        return left.x === right.x && left.y === right.y && left.u === right.u;
    }
    return (
        left.kind === 'bins' &&
        right.kind === 'bins' &&
        left.low === right.low &&
        left.high === right.high &&
        left.y === right.y &&
        left.u === right.u
    );
}
