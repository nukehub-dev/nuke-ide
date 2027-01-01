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

import { describe, expect, it } from 'vitest';
import {
    SYNTHETIC_BINS_CALCULATION_CSV,
    SYNTHETIC_BINS_REFERENCE_CSV,
    SYNTHETIC_POINT_CALCULATION_CSV,
    SYNTHETIC_POINT_REFERENCE_CSV,
    referenceUtf8
} from './reference-fixtures.test-support';
import type { AppliedGroup, Meaning, MeaningDraft, PlotView, ResolveCalculation, Row, SelectedRef } from './reference-types';
import { ReferenceSessionController } from './reference-session';
import { decodeComparisonSession, encodeComparisonSession, NUKE_COMPARISON_MAX_BYTES } from './reference-session-codec';
import { pairAt } from './reference-group';
import type { LocalFileLike } from './reference-source';

interface Deferred<T> {
    readonly promise: Promise<T>;
    readonly resolve: (value: T) => void;
    readonly reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function arrayBufferOf(bytes: Uint8Array): ArrayBuffer {
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function memoryFile(name: string, content: string | Uint8Array): LocalFileLike {
    const bytes = typeof content === 'string' ? referenceUtf8(content) : content;
    return {
        name,
        size: bytes.byteLength,
        arrayBuffer: async () => arrayBufferOf(bytes)
    };
}

function pendingFile(
    name: string,
    content: string | Uint8Array
): {
    readonly file: LocalFileLike;
    readonly release: () => void;
} {
    const bytes = typeof content === 'string' ? referenceUtf8(content) : content;
    const gate = deferred<ArrayBuffer>();
    return {
        file: {
            name,
            size: bytes.byteLength,
            arrayBuffer: () => gate.promise
        },
        release: () => gate.resolve(arrayBufferOf(bytes))
    };
}

const POINT_MEANING: MeaningDraft = {
    quantity: 'Signal',
    unit: 'V',
    coordinate: 'Time',
    coordinateUnit: 's',
    sampling: 'point',
    normalization: '1',
    region: 'whole domain',
    state: 'steady',
    spectral: 'non-spectral',
    particle: '',
    score: '',
    uncertaintyMeaning: ''
};

const POINT_MEANING_WITH_U: MeaningDraft = { ...POINT_MEANING, uncertaintyMeaning: 'absolute-standard' };

const BINS_MEANING: MeaningDraft = {
    quantity: 'Leakage spectrum',
    unit: '1/source particle',
    coordinate: 'Energy',
    coordinateUnit: 'eV',
    sampling: 'bin-integral',
    normalization: 'absolute total',
    region: 'whole domain',
    state: 'steady',
    spectral: 'spectral',
    particle: 'neutron',
    score: 'current',
    uncertaintyMeaning: 'absolute-standard'
};

const POINT_HINTS: Partial<Meaning> = {
    quantity: 'Signal',
    unit: 'V',
    coordinate: 'Time',
    coordinateUnit: 's',
    sampling: 'point',
    normalization: '1',
    region: 'whole domain',
    state: 'steady',
    spectral: 'non-spectral'
};

function makeController(
    options: {
        readonly resolver?: ResolveCalculation;
        readonly trusted?: boolean;
        readonly workspace?: { id: string };
        readonly nextId?: () => string;
    } = {}
) {
    const trust = { value: options.trusted ?? true };
    const workspace = options.workspace ?? { id: 'workspace-a' };
    const notices: Array<{ readonly message: string; readonly kind: string }> = [];
    let idCounter = 0;
    const controller = new ReferenceSessionController({
        isWorkspaceTrusted: () => trust.value,
        workspaceId: () => workspace.id,
        ...(options.resolver ? { resolveCalculation: options.resolver } : {}),
        now: () => 1_700_000_000_000,
        nextId: options.nextId ?? (() => `source-${++idCounter}`),
        onNotice: (message, kind) => notices.push({ message, kind })
    });
    return { controller, trust, workspace, notices };
}

async function prepareReference(
    controller: ReferenceSessionController,
    csv = SYNTHETIC_POINT_REFERENCE_CSV,
    mapping: { readonly kind: 'points'; readonly x: number; readonly y: number; readonly u?: number } = {
        kind: 'points',
        x: 0,
        y: 1
    },
    meaning: MeaningDraft = POINT_MEANING,
    label = 'reference.csv'
): Promise<void> {
    expect(await controller.chooseCsv('reference', memoryFile(label, csv))).toBe(true);
    expect(controller.setEvidence('reference', 'synthetic')).toBe(true);
    expect(controller.setMapping('reference', mapping)).toBe(true);
    expect(controller.setMeaning('reference', meaning)).toBe(true);
    expect(controller.confirm('reference', true)).toBe(true);
}

async function prepareCsvSlot(
    controller: ReferenceSessionController,
    slotId: string,
    csv: string,
    label = 'calculation.csv',
    mapping: { readonly kind: 'points'; readonly x: number; readonly y: number; readonly u?: number } = {
        kind: 'points',
        x: 0,
        y: 1
    },
    meaning: MeaningDraft = POINT_MEANING
): Promise<void> {
    expect(await controller.chooseCsv('calculation', memoryFile(label, csv), {}, slotId)).toBe(true);
    expect(controller.setEvidence('calculation', 'synthetic', slotId)).toBe(true);
    expect(controller.setMapping('calculation', mapping, slotId)).toBe(true);
    expect(controller.setMeaning('calculation', meaning, slotId)).toBe(true);
    expect(controller.confirm('calculation', true, slotId)).toBe(true);
}

const POSITIVE_REFERENCE_CSV = 'x_s,reference_V,u_V\n1,2,0.2\n2,4,0.1\n4,8,0.4\n';
const POSITIVE_CALCULATION_CSV = 'x_s,calc_V,u_calc\n1,3,0.3\n2,5,0.2\n4,9,0.5\n';
const CALC_WITH_U_CSV = 'x_s,calc_V,u_calc\n0,3,0.3\n1,0,0.1\n2,-3,0.3\n3,8e-7,1e-8\n';
const CALC_THREE_CSV = 'x_s,calc_V\n0,2.5\n1,0.5\n2,-3.5\n3,5e-7\n';

interface PreparedOneMember {
    readonly controller: ReferenceSessionController;
    readonly trust: { value: boolean };
    readonly workspace: { id: string };
    readonly notices: Array<{ readonly message: string; readonly kind: string }>;
    readonly slotId: string;
    readonly group: AppliedGroup;
}

async function prepareOneMemberApplied(
    options: { readonly trusted?: boolean; readonly workspace?: { id: string } } = {}
): Promise<PreparedOneMember> {
    const made = makeController(options);
    await prepareReference(made.controller, POSITIVE_REFERENCE_CSV, { kind: 'points', x: 0, y: 1, u: 2 }, POINT_MEANING_WITH_U);
    const slotId = made.controller.getState().activeSlotId as string;
    await prepareCsvSlot(
        made.controller,
        slotId,
        POSITIVE_CALCULATION_CSV,
        'calculation.csv',
        { kind: 'points', x: 0, y: 1, u: 2 },
        POINT_MEANING_WITH_U
    );
    const applied = made.controller.apply();
    expect(applied.ok).toBe(true);
    if (!applied.ok) {
        throw new Error(applied.message);
    }
    return { ...made, slotId, group: applied.group! };
}

const ONE_MEMBER_VIEW = (slotId: string): PlotView => ({
    metric: 'ratio',
    x: { kind: 'symlog', constant: 2 },
    overlay: { kind: 'symlog', constant: 0.5 },
    derived: { kind: 'log10' },
    activeId: slotId,
    visibleIds: [slotId],
    uncertaintyIds: ['reference', slotId]
});

async function encodeOneMember(options: { readonly view?: (slotId: string) => PlotView } = {}): Promise<{
    readonly prepared: PreparedOneMember;
    readonly view: PlotView;
    readonly text: string;
}> {
    const prepared = await prepareOneMemberApplied();
    const view = (options.view ?? ONE_MEMBER_VIEW)(prepared.slotId);
    expect(prepared.controller.setPlotView(view)).toEqual({ ok: true });
    const encoded = encodeComparisonSession(prepared.group, view);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) {
        throw new Error(encoded.issues.map((entry) => entry.message).join('; '));
    }
    return { prepared, view, text: encoded.value.text };
}

interface PreparedThreeMember {
    readonly controller: ReferenceSessionController;
    readonly group: AppliedGroup;
    readonly slots: readonly string[];
    readonly view: PlotView;
    readonly text: string;
}

async function prepareThreeMemberEncoded(): Promise<PreparedThreeMember> {
    const made = makeController();
    await prepareReference(made.controller, SYNTHETIC_POINT_REFERENCE_CSV, { kind: 'points', x: 0, y: 1, u: 2 }, POINT_MEANING_WITH_U);
    const slotA = made.controller.getState().activeSlotId as string;
    await prepareCsvSlot(
        made.controller,
        slotA,
        SYNTHETIC_POINT_CALCULATION_CSV,
        'same-name.csv',
        { kind: 'points', x: 0, y: 1 },
        POINT_MEANING
    );
    const slotB = made.controller.addCalculation().slotId as string;
    await prepareCsvSlot(
        made.controller,
        slotB,
        CALC_WITH_U_CSV,
        'same-name.csv',
        { kind: 'points', x: 0, y: 1, u: 2 },
        POINT_MEANING_WITH_U
    );
    const slotC = made.controller.addCalculation().slotId as string;
    await prepareCsvSlot(made.controller, slotC, CALC_THREE_CSV, 'calculation-three.csv', { kind: 'points', x: 0, y: 1 }, POINT_MEANING);
    const applied = made.controller.apply();
    expect(applied.ok).toBe(true);
    if (!applied.ok) {
        throw new Error(applied.message);
    }
    const group = applied.group!;
    const view: PlotView = {
        metric: 'ratio',
        x: { kind: 'symlog', constant: 1 },
        overlay: { kind: 'symlog', constant: 0.5 },
        derived: { kind: 'log10' },
        activeId: slotA,
        visibleIds: [slotA, slotC],
        uncertaintyIds: ['reference', slotB]
    };
    expect(made.controller.setPlotView(view)).toEqual({ ok: true });
    const encoded = encodeComparisonSession(group, view);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) {
        throw new Error(encoded.issues.map((entry) => entry.message).join('; '));
    }
    return { controller: made.controller, group, slots: [slotA, slotB, slotC], view, text: encoded.value.text };
}

function parseEncoded(text: string): Record<string, any> {
    return JSON.parse(text) as Record<string, any>;
}

function mutateEncoded(text: string, mutate: (record: Record<string, any>) => void): string {
    const record = parseEncoded(text);
    mutate(record);
    return `${JSON.stringify(record, null, 2)}\n`;
}

function assertRowsEqual(actual: readonly Row[], expected: readonly Row[]): void {
    expect(actual).toHaveLength(expected.length);
    for (let index = 0; index < actual.length; index += 1) {
        expect(actual[index].index).toBe(expected[index].index);
        for (const metric of ['delta', 'relative', 'ratio'] as const) {
            expect(actual[index][metric].value).toBe(expected[index][metric].value);
            expect(actual[index][metric].reason ?? null).toBe(expected[index][metric].reason ?? null);
        }
    }
}

function sourceAndSlotIds(group: AppliedGroup): string[] {
    return [
        group.reference.source.id,
        ...group.members.map((member) => member.calculation.source.id),
        ...group.members.map((member) => member.slotId)
    ];
}

function expectIssues(result: {
    readonly ok: boolean;
    readonly issues?: readonly { readonly message: string; readonly code: string }[];
}): void {
    expect(result.ok).toBe(false);
    expect(result.issues?.length ?? 0).toBeGreaterThan(0);
}

describe('Portable save capture and guards', () => {
    it('captures frozen applied group/view and invalidates only on applied/view/boundary changes', async () => {
        const { controller } = await prepareOneMemberApplied();
        expect(controller.getState().restoredSnapshot).toBeUndefined();
        expect(controller.getSnapshot().restoredSnapshot).toBe(false);
        expect(controller.capturePortableSave().ok).toBe(true);

        const fresh = makeController();
        expectIssues(fresh.controller.capturePortableSave());
        const freshImport = fresh.controller.beginPortableImport();
        expect(freshImport.ok).toBe(true);
        if (freshImport.ok) {
            fresh.controller.cancelPortableImport(freshImport.value.ticket);
        }
        const untrusted = makeController({ trusted: false });
        expectIssues(untrusted.controller.capturePortableSave());
        expectIssues(untrusted.controller.beginPortableImport());

        const applied = controller.capturePortableSave();
        expect(applied.ok).toBe(true);
        if (!applied.ok) {
            return;
        }
        expect(Object.isFrozen(applied.value.group)).toBe(true);
        expect(Object.isFrozen(applied.value.view)).toBe(true);
        expect(applied.value.group).toBe(controller.getState().appliedGroup);
        expect(applied.value.stillCurrent()).toBe(true);

        const encoded = controller.encodePortableSave();
        expect(encoded.ok).toBe(true);
        if (encoded.ok) {
            expect(encoded.value.text).toContain('nuke-comparison');
            expect(encoded.value.bytes).toBeGreaterThan(0);
            expect(encoded.value.filename.endsWith('.nuke-comparison.json')).toBe(true);
            expect(encoded.value.stillCurrent()).toBe(true);
        }

        // Draft-only edits keep the displayed applied snapshot save current.
        expect(controller.setTransformations('reference', 'draft-only note')).toBe(true);
        expect(applied.value.stillCurrent()).toBe(true);
        expect(controller.getSnapshot().diverged).toBe(true);
        if (encoded.ok) {
            expect(encoded.value.stillCurrent()).toBe(true);
        }

        expect(controller.setMetric('relative')).toBe(true);
        expect(applied.value.stillCurrent()).toBe(false);

        const metricGuard = controller.capturePortableSave();
        expect(metricGuard.ok).toBe(true);
        if (!metricGuard.ok) {
            return;
        }
        const changedView: PlotView = {
            ...controller.getPlotView(),
            overlay: { kind: 'symlog', constant: 1.5 }
        };
        expect(controller.setPlotView(changedView).ok).toBe(true);
        expect(metricGuard.value.stillCurrent()).toBe(false);

        const scaleGuard = controller.capturePortableSave();
        expect(scaleGuard.ok).toBe(true);
        if (!scaleGuard.ok) {
            return;
        }
        const activeMember = controller.getPlotView().activeId;
        const barsView: PlotView = { ...controller.getPlotView(), uncertaintyIds: ['reference', activeMember] };
        expect(controller.setPlotView(barsView).ok).toBe(true);
        expect(scaleGuard.value.stillCurrent()).toBe(false);

        const barsGuard = controller.capturePortableSave();
        expect(barsGuard.ok).toBe(true);
        if (!barsGuard.ok) {
            return;
        }
        const activeView: PlotView = { ...controller.getPlotView(), metric: 'ratio' };
        expect(controller.setPlotView(activeView).ok).toBe(true);
        expect(barsGuard.value.stillCurrent()).toBe(false);

        // A new apply replaces the displayed group and invalidates the prior guard.
        expect(controller.confirm('reference', true)).toBe(true);
        const applyGuard = controller.capturePortableSave();
        expect(applyGuard.ok).toBe(true);
        if (!applyGuard.ok) {
            return;
        }
        const reapplied = controller.apply();
        expect(reapplied.ok).toBe(true);
        expect(applyGuard.value.stillCurrent()).toBe(false);

        const clearGuard = controller.capturePortableSave();
        expect(clearGuard.ok).toBe(true);
        controller.clearReference();
        if (clearGuard.ok) {
            expect(clearGuard.value.stillCurrent()).toBe(false);
        }
        expect(controller.capturePortableSave().ok).toBe(false);

        // Trust loss and workspace switch invalidate even before a getter clears state.
        const second = await prepareOneMemberApplied();
        const trustGuard = second.controller.capturePortableSave();
        expect(trustGuard.ok).toBe(true);
        second.trust.value = false;
        if (trustGuard.ok) {
            expect(trustGuard.value.stillCurrent()).toBe(false);
        }
        expect(second.controller.capturePortableSave().ok).toBe(false);

        const third = await prepareOneMemberApplied();
        const workspaceGuard = third.controller.capturePortableSave();
        expect(workspaceGuard.ok).toBe(true);
        third.workspace.id = 'workspace-b';
        if (workspaceGuard.ok) {
            expect(workspaceGuard.value.stillCurrent()).toBe(false);
        }
        third.controller.getSnapshot();
        expect(third.controller.getState().appliedGroup).toBeUndefined();

        const fourth = await prepareOneMemberApplied();
        const disposeGuard = fourth.controller.capturePortableSave();
        expect(disposeGuard.ok).toBe(true);
        fourth.controller.dispose();
        if (disposeGuard.ok) {
            expect(disposeGuard.value.stillCurrent()).toBe(false);
        }
        expect(fourth.controller.capturePortableSave().ok).toBe(false);
    });

    it('invalidates a captured save when a member visibility or active selection changes', async () => {
        const prepared = await prepareThreeMemberEncoded();
        const controller = prepared.controller;
        const guard = controller.capturePortableSave();
        expect(guard.ok).toBe(true);
        if (!guard.ok) {
            return;
        }
        const visibleView: PlotView = {
            ...prepared.view,
            activeId: prepared.slots[0],
            visibleIds: [prepared.slots[0]]
        };
        expect(controller.setPlotView(visibleView)).toEqual({ ok: true });
        expect(guard.value.stillCurrent()).toBe(false);

        const nextGuard = controller.capturePortableSave();
        expect(nextGuard.ok).toBe(true);
        if (!nextGuard.ok) {
            return;
        }
        const activeView: PlotView = {
            ...visibleView,
            visibleIds: [prepared.slots[0], prepared.slots[1]],
            activeId: prepared.slots[1]
        };
        expect(controller.setPlotView(activeView)).toEqual({ ok: true });
        expect(nextGuard.value.stillCurrent()).toBe(false);
    });
});

it('validates log10 against displayed uncertainty endpoints only and keeps hidden bars through save/restore', async () => {
    const made = makeController();
    const referenceCsv = 'x_s,reference_V,u_V\n1,2,4\n2,4,0.5\n';
    const calculationCsv = 'x_s,calc_V\n1,3\n2,5\n';
    await prepareReference(
        made.controller,
        referenceCsv,
        { kind: 'points', x: 0, y: 1, u: 2 },
        POINT_MEANING_WITH_U,
        'endpoint-reference.csv'
    );
    const slotId = made.controller.getState().activeSlotId as string;
    await prepareCsvSlot(made.controller, slotId, calculationCsv, 'positive-calculation.csv', { kind: 'points', x: 0, y: 1 });
    const applied = made.controller.apply();
    expect(applied.ok).toBe(true);
    if (!applied.ok) {
        return;
    }
    const hiddenLogView: PlotView = {
        ...made.controller.getPlotView(),
        overlay: { kind: 'log10' },
        uncertaintyIds: []
    };
    expect(made.controller.setPlotView(hiddenLogView)).toEqual({ ok: true });
    expect(made.controller.getPlotView().overlay).toEqual({ kind: 'log10' });
    expect(made.controller.getPlotView().uncertaintyIds).toEqual([]);
    const captured = made.controller.capturePortableSave();
    expect(captured.ok).toBe(true);
    if (captured.ok) {
        expect(captured.value.view.overlay).toEqual({ kind: 'log10' });
        expect(captured.value.view.uncertaintyIds).toEqual([]);
    }
    const encoded = made.controller.encodePortableSave();
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) {
        return;
    }
    const portable = JSON.parse(encoded.value.text) as { reference: { uncertainty?: string[] } };
    expect(portable.reference.uncertainty).toEqual(['4', '0.5']);
    const decoded = decodeComparisonSession(encoded.value.text);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
        expect(decoded.value.view.overlay).toEqual({ kind: 'log10' });
        expect(decoded.value.view.uncertaintyIds).toEqual([]);
        expect(decoded.value.group.reference.absoluteStandardUncertainty).toEqual([4, 0.5]);
    }

    const enabledView: PlotView = { ...hiddenLogView, uncertaintyIds: ['reference'] };
    const refused = made.controller.setPlotView(enabledView);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
        expect(refused.message).toMatch(/log10|positive|row 1/i);
    }
    expect(made.controller.getPlotView()).toEqual(hiddenLogView);

    const target = makeController();
    const begun = target.controller.beginPortableImport();
    expect(begun.ok).toBe(true);
    if (!begun.ok) {
        return;
    }
    const preview = target.controller.previewPortableImport(begun.value.ticket, encoded.value.text);
    expect(preview.ok).toBe(true);
    if (!preview.ok) {
        return;
    }
    const committed = target.controller.commitPortableImport(begun.value.ticket, preview.value.commitToken);
    expect(committed.ok).toBe(true);
    if (!committed.ok) {
        return;
    }
    expect(committed.value.view.overlay).toEqual({ kind: 'log10' });
    expect(committed.value.view.uncertaintyIds).toEqual([]);
    const restoredHidden: PlotView = {
        ...committed.value.view,
        metric: 'ratio',
        overlay: { kind: 'log10' },
        uncertaintyIds: []
    };
    expect(target.controller.setPlotView(restoredHidden)).toEqual({ ok: true });
    expect(target.controller.getPlotView().overlay).toEqual({ kind: 'log10' });
    expect(target.controller.getPlotView().uncertaintyIds).toEqual([]);
    const restoredRefused = target.controller.setPlotView({ ...restoredHidden, uncertaintyIds: ['reference'] });
    expect(restoredRefused.ok).toBe(false);
    if (!restoredRefused.ok) {
        expect(restoredRefused.message).toMatch(/log10|positive|row 1/i);
    }
    expect(target.controller.getPlotView().overlay).toEqual({ kind: 'log10' });
    expect(target.controller.getPlotView().uncertaintyIds).toEqual([]);

    // Applying a new comparison after restore keeps the hidden-bar log10 scale instead of resetting it.
    await prepareReference(
        target.controller,
        'x_s,next_ref\n1,2\n2,4\n',
        { kind: 'points', x: 0, y: 1 },
        POINT_MEANING,
        'next-reference.csv'
    );
    const draftSlot = target.controller.getState().activeSlotId as string;
    await prepareCsvSlot(
        target.controller,
        draftSlot,
        'x_s,next_calc\n1,3\n2,5\n',
        'next-calculation.csv',
        { kind: 'points', x: 0, y: 1 },
        POINT_MEANING
    );
    const reapplied = target.controller.apply();
    expect(reapplied.ok).toBe(true);
    if (reapplied.ok) {
        const state = target.controller.getState();
        expect(state.view?.overlay).toEqual({ kind: 'log10' });
        expect(state.view?.uncertaintyIds).toEqual([]);
        expect(state.notice ?? '').not.toMatch(/Reset .*axis to linear/i);
    }
});

it('rejects portable save/encode when a cross-zero log10 endpoint is enabled in the displayed view', async () => {
    const made = makeController();
    const referenceCsv = 'x_s,reference_V,u_V\n1,2,4\n2,4,0.5\n';
    const calculationCsv = 'x_s,calc_V\n1,3\n2,5\n';
    await prepareReference(
        made.controller,
        referenceCsv,
        { kind: 'points', x: 0, y: 1, u: 2 },
        POINT_MEANING_WITH_U,
        'endpoint-reference.csv'
    );
    const slotId = made.controller.getState().activeSlotId as string;
    await prepareCsvSlot(made.controller, slotId, calculationCsv, 'positive-calculation.csv', { kind: 'points', x: 0, y: 1 });
    const enabledLogView: PlotView = {
        ...made.controller.getPlotView(),
        overlay: { kind: 'log10' },
        uncertaintyIds: ['reference']
    };
    expect(made.controller.setPlotView(enabledLogView)).toEqual({ ok: true });
    const applied = made.controller.apply();
    expect(applied.ok).toBe(true);
    if (!applied.ok) {
        return;
    }
    const captured = made.controller.capturePortableSave();
    expect(captured.ok).toBe(false);
    if (!captured.ok) {
        expect(captured.issues[0]?.message ?? '').toMatch(/log10|positive|row 1/i);
        expect(captured.issues[0]?.message ?? '').not.toMatch(/calc-\d|slot-\d/);
    }
    const encoded = made.controller.encodePortableSave();
    expect(encoded.ok).toBe(false);
    if (!encoded.ok) {
        expect(encoded.issues[0]?.message ?? '').toMatch(/log10|positive|row 1/i);
    }
});

describe('Portable import, restore and draft separation', () => {
    it('roundtrips one member with fresh IDs, detached empty draft and clean restored view', async () => {
        const { prepared, view, text } = await encodeOneMember();
        const originalIds = sourceAndSlotIds(prepared.group);
        const originalSession = prepared.controller.getState();

        const target = makeController();
        const targetSlot = target.controller.getState().activeSlotId as string;
        const targetRevisionBefore = target.controller.getState().revision;
        const begun = target.controller.beginPortableImport();
        expect(begun.ok).toBe(true);
        if (!begun.ok) {
            return;
        }
        const before = target.controller.getState();
        const preview = target.controller.previewPortableImport(begun.value.ticket, text);
        expect(preview.ok).toBe(true);
        if (!preview.ok) {
            return;
        }
        expect(target.controller.getState()).toBe(before);
        expect(preview.value.preview.referenceLabel).toBe('reference.csv');
        expect(preview.value.preview.calculationLabels).toEqual(['calculation.csv']);
        expect(preview.value.preview.rowCount).toBe(3);
        expect(preview.value.preview.evidence).toEqual(['synthetic', 'synthetic']);
        expect(preview.value.decoded.group.revision).toBe(1);

        const committed = target.controller.commitPortableImport(begun.value.ticket, preview.value.commitToken);
        expect(committed.ok).toBe(true);
        if (!committed.ok) {
            return;
        }
        const restoredGroup = committed.value.group;
        const restoredIds = sourceAndSlotIds(restoredGroup);
        expect(new Set(restoredIds).size).toBe(restoredIds.length);
        for (const id of restoredIds) {
            expect(originalIds).not.toContain(id);
            expect(id).not.toBe(targetSlot);
        }
        expect(committed.value.revision).toBe(1);
        expect(restoredGroup.revision).toBe(1);
        expect(restoredGroup.reference.source.label).toBe('reference.csv');
        expect(restoredGroup.reference.source.kind).toBe('csv');
        expect(restoredGroup.reference.source.kind === 'csv' ? restoredGroup.reference.source.digest : undefined).toBe(
            prepared.group.reference.source.kind === 'csv' ? prepared.group.reference.source.digest : undefined
        );
        expect(restoredGroup.members[0].calculation.source.label).toBe('calculation.csv');
        expect(
            restoredGroup.members[0].calculation.source.kind === 'csv' ? restoredGroup.members[0].calculation.source.digest : undefined
        ).toBe(
            prepared.group.members[0].calculation.source.kind === 'csv' ? prepared.group.members[0].calculation.source.digest : undefined
        );
        expect(restoredGroup.reference.values).toEqual(prepared.group.reference.values);
        expect(restoredGroup.reference.absoluteStandardUncertainty).toEqual(prepared.group.reference.absoluteStandardUncertainty);
        expect(restoredGroup.members[0].calculation.values).toEqual(prepared.group.members[0].calculation.values);
        expect(restoredGroup.members[0].calculation.absoluteStandardUncertainty).toEqual(
            prepared.group.members[0].calculation.absoluteStandardUncertainty
        );
        assertRowsEqual(restoredGroup.members[0].rows, prepared.group.members[0].rows);
        expect(restoredGroup.referenceMapping).toEqual(prepared.group.referenceMapping);
        expect(restoredGroup.members[0].mapping).toEqual(prepared.group.members[0].mapping);

        const restoredView = committed.value.view;
        expect(restoredView.metric).toBe(view.metric);
        expect(restoredView.x).toEqual(view.x);
        expect(restoredView.overlay).toEqual(view.overlay);
        expect(restoredView.derived).toEqual(view.derived);
        expect(restoredView.activeId).toBe(restoredGroup.members[0].slotId);
        expect(restoredView.visibleIds).toEqual([restoredGroup.members[0].slotId]);
        expect(restoredView.uncertaintyIds).toEqual(['reference', restoredGroup.members[0].slotId]);

        const state = target.controller.getState();
        const snapshot = target.controller.getSnapshot();
        expect(state.appliedGroup).toBe(restoredGroup);
        expect(state.applied).toBeDefined();
        expect(state.applied?.calculation).toBe(restoredGroup.members[0].calculation);
        expect(state.applied).toEqual(pairAt(restoredGroup, restoredGroup.members[0].slotId));
        expect(state.view).toEqual(restoredView);
        expect(state.activeMetric).toBe(view.metric);
        expect(state.restoredSnapshot).toBe(true);
        expect(snapshot.restoredSnapshot).toBe(true);
        expect(snapshot.diverged).toBe(false);
        expect(state.issues).toEqual([]);
        expect(state.pendingReadIds).toEqual([]);
        expect(state.revision).toBe(targetRevisionBefore + 1);
        expect(originalSession.revision).toBe(1);
        expect(state.notice).toMatch(/Opened restored snapshot \(revision 1\).*detached/i);
        expect(state.notice).toMatch(/start a new comparison/i);

        const draftSlot = state.activeSlotId as string;
        expect(draftSlot).not.toBe(targetSlot);
        expect(restoredIds).not.toContain(draftSlot);
        expect(state.comparisonDraft?.calculations).toHaveLength(1);
        expect(state.comparisonDraft?.calculations[0].slotId).toBe(draftSlot);
        expect(state.comparisonDraft?.reference.source.kind).toBe('');
        expect(state.comparisonDraft?.calculations[0].side.source.kind).toBe('');
        expect(state.draft.reference.source.kind).toBe('');
        expect(state.draft.calculation.source.kind).toBe('');
        expect(snapshot.slotIds).toEqual([draftSlot]);
        expect(target.controller.getCalculationSlots()).toHaveLength(1);
        expect(target.controller.getCalculationSlots()[0].slotId).toBe(draftSlot);
        expect(target.controller.getCalculationSlots()[0].draft.source.kind).toBe('');
        expect(snapshot.canApply).toBe(false);
    });

    it('roundtrips three members with hidden series, same labels, missing uncertainty and equal masks/rows', async () => {
        const prepared = await prepareThreeMemberEncoded();
        const originalIds = sourceAndSlotIds(prepared.group);
        const target = makeController();
        const targetSlot = target.controller.getState().activeSlotId as string;
        const begun = target.controller.beginPortableImport();
        expect(begun.ok).toBe(true);
        if (!begun.ok) {
            return;
        }
        const preview = target.controller.previewPortableImport(begun.value.ticket, prepared.text);
        expect(preview.ok).toBe(true);
        if (!preview.ok) {
            return;
        }
        expect(preview.value.preview.calculationLabels).toEqual(['same-name.csv', 'same-name.csv', 'calculation-three.csv']);
        expect(preview.value.preview.rowCount).toBe(4);
        const committed = target.controller.commitPortableImport(begun.value.ticket, preview.value.commitToken);
        expect(committed.ok).toBe(true);
        if (!committed.ok) {
            return;
        }
        const group = committed.value.group;
        const restoredIds = sourceAndSlotIds(group);
        expect(new Set(restoredIds).size).toBe(7);
        for (const id of restoredIds) {
            expect(originalIds).not.toContain(id);
            expect(id).not.toBe(targetSlot);
        }
        expect(group.members).toHaveLength(3);
        expect(group.members[0].calculation.meaning.uncertaintyMeaning).toBeUndefined();
        expect(group.members[1].calculation.meaning.uncertaintyMeaning).toBe('absolute-standard');
        expect(group.members[2].calculation.meaning.uncertaintyMeaning).toBeUndefined();
        expect(group.members[1].calculation.absoluteStandardUncertainty).toEqual(
            prepared.group.members[1].calculation.absoluteStandardUncertainty
        );
        expect(group.members[0].calculation.absoluteStandardUncertainty).toBeUndefined();
        const firstCalcSource = group.members[0].calculation.source;
        const secondCalcSource = group.members[1].calculation.source;
        expect(firstCalcSource.kind === 'csv' ? firstCalcSource.digest : undefined).not.toBe(
            secondCalcSource.kind === 'csv' ? secondCalcSource.digest : undefined
        );
        expect(firstCalcSource.label).toBe(secondCalcSource.label);
        for (let index = 0; index < 3; index += 1) {
            expect(group.members[index].calculation.source.label).toBe(prepared.group.members[index].calculation.source.label);
            expect(group.members[index].calculation.values).toEqual(prepared.group.members[index].calculation.values);
            expect(group.members[index].calculation.meaning).toEqual(prepared.group.members[index].calculation.meaning);
            assertRowsEqual(group.members[index].rows, prepared.group.members[index].rows);
        }
        expect(group.reference.values).toEqual(prepared.group.reference.values);
        expect(group.reference.absoluteStandardUncertainty).toEqual(prepared.group.reference.absoluteStandardUncertainty);
        assertRowsEqual(group.members[0].rows, prepared.group.members[0].rows);

        const restoredView = committed.value.view;
        expect(restoredView.metric).toBe('ratio');
        expect(restoredView.x).toEqual({ kind: 'symlog', constant: 1 });
        expect(restoredView.overlay).toEqual({ kind: 'symlog', constant: 0.5 });
        expect(restoredView.derived).toEqual({ kind: 'log10' });
        expect(restoredView.activeId).toBe(group.members[0].slotId);
        expect(restoredView.visibleIds).toEqual([group.members[0].slotId, group.members[2].slotId]);
        expect(restoredView.uncertaintyIds).toEqual(['reference', group.members[1].slotId]);

        const state = target.controller.getState();
        expect(state.activeSlotId).not.toBe(restoredView.activeId);
        expect(state.restoredSnapshot).toBe(true);
        expect(target.controller.getSnapshot().diverged).toBe(false);
        expect(target.controller.getSnapshot().restoredSnapshot).toBe(true);
        expect(state.notice).toMatch(new RegExp(`Opened restored snapshot \\(revision ${committed.value.revision}\\)`, 'i'));
    });

    it('roundtrips bins with zero-reference masks and separate member rows', async () => {
        const made = makeController();
        await prepareReference(
            made.controller,
            SYNTHETIC_BINS_REFERENCE_CSV,
            { kind: 'points', x: 0, y: 1, u: 2 },
            BINS_MEANING,
            'bins-reference.csv'
        );
        // Use the bins grid explicitly after selecting the CSV.
        expect(made.controller.setGridKind('reference', 'bins')).toBe(true);
        expect(made.controller.setMapping('reference', { kind: 'bins', low: 0, high: 1, y: 2, u: 3 })).toBe(true);
        expect(made.controller.confirm('reference', true)).toBe(true);
        const slotA = made.controller.getState().activeSlotId as string;
        expect(await made.controller.chooseCsv('calculation', memoryFile('bins-a.csv', SYNTHETIC_BINS_CALCULATION_CSV), {}, slotA)).toBe(
            true
        );
        expect(made.controller.setEvidence('calculation', 'synthetic', slotA)).toBe(true);
        expect(made.controller.setGridKind('calculation', 'bins', slotA)).toBe(true);
        expect(made.controller.setMapping('calculation', { kind: 'bins', low: 0, high: 1, y: 2 }, slotA)).toBe(true);
        expect(
            made.controller.setMeaning(
                'calculation',
                {
                    ...BINS_MEANING,
                    uncertaintyMeaning: ''
                },
                slotA
            )
        ).toBe(true);
        expect(made.controller.confirm('calculation', true, slotA)).toBe(true);
        const slotB = made.controller.addCalculation().slotId as string;
        expect(
            await made.controller.chooseCsv('calculation', memoryFile('bins-b.csv', 'lo_eV,hi_eV,calc\n1,2,11\n2,4,4\n4,8,1\n'), {}, slotB)
        ).toBe(true);
        expect(made.controller.setEvidence('calculation', 'synthetic', slotB)).toBe(true);
        expect(made.controller.setGridKind('calculation', 'bins', slotB)).toBe(true);
        expect(made.controller.setMapping('calculation', { kind: 'bins', low: 0, high: 1, y: 2 }, slotB)).toBe(true);
        expect(made.controller.setMeaning('calculation', { ...BINS_MEANING, uncertaintyMeaning: '' }, slotB)).toBe(true);
        expect(made.controller.confirm('calculation', true, slotB)).toBe(true);
        const applied = made.controller.apply();
        expect(applied.ok).toBe(true);
        if (!applied.ok) {
            return;
        }
        const group = applied.group!;
        const view: PlotView = {
            metric: 'ratio',
            x: { kind: 'log10' },
            overlay: { kind: 'symlog', constant: 1 },
            derived: { kind: 'linear' },
            activeId: slotA,
            visibleIds: [slotA, slotB],
            uncertaintyIds: ['reference']
        };
        expect(made.controller.setPlotView(view)).toEqual({ ok: true });
        // Bins start at 1..8, all positive; overlay symlog accepts zero reference value.
        const encoded = encodeComparisonSession(group, view);
        expect(encoded.ok).toBe(true);
        if (!encoded.ok) {
            return;
        }
        const target = makeController();
        const begun = target.controller.beginPortableImport();
        expect(begun.ok).toBe(true);
        if (!begun.ok) {
            return;
        }
        const preview = target.controller.previewPortableImport(begun.value.ticket, encoded.value.text);
        expect(preview.ok).toBe(true);
        if (!preview.ok) {
            return;
        }
        const committed = target.controller.commitPortableImport(begun.value.ticket, preview.value.commitToken);
        expect(committed.ok).toBe(true);
        if (!committed.ok) {
            return;
        }
        const restored = committed.value.group;
        expect(restored.reference.grid).toEqual(group.reference.grid);
        expect(restored.members[0].calculation.grid).toEqual(group.members[0].calculation.grid);
        expect(restored.members[1].calculation.grid).toEqual(group.members[1].calculation.grid);
        expect(restored.members[0].rows[2].ratio).toEqual({ value: null, reason: 'zero-reference' });
        expect(restored.members[1].rows[2].delta).toEqual({ value: 1 });
        expect(restored.members[1].rows[2].ratio).toEqual({ value: null, reason: 'zero-reference' });
        assertRowsEqual(restored.members[0].rows, group.members[0].rows);
        assertRowsEqual(restored.members[1].rows, group.members[1].rows);
    });

    it('edits the detached draft, reverts it, and replaces the restored display on a new apply', async () => {
        const { text, view } = await encodeOneMember();
        const target = makeController();
        const begun = target.controller.beginPortableImport();
        expect(begun.ok).toBe(true);
        if (!begun.ok) {
            return;
        }
        const preview = target.controller.previewPortableImport(begun.value.ticket, text);
        expect(preview.ok).toBe(true);
        if (!preview.ok) {
            return;
        }
        const committed = target.controller.commitPortableImport(begun.value.ticket, preview.value.commitToken);
        expect(committed.ok).toBe(true);
        if (!committed.ok) {
            return;
        }
        const restoredGroup = committed.value.group;
        const restoredView = committed.value.view;
        const draftSlot = target.controller.getState().activeSlotId as string;
        expect(target.controller.getSnapshot().diverged).toBe(false);
        expect(target.controller.revert()).toBe(false);

        expect(target.controller.setMeaningField('reference', 'quantity', 'Edited draft')).toBe(true);
        expect(target.controller.getSnapshot().diverged).toBe(true);
        expect(target.controller.getState().restoredSnapshot).toBe(true);
        expect(target.controller.getState().appliedGroup).toBe(restoredGroup);
        expect(target.controller.getState().view).toEqual(restoredView);
        expect(target.controller.getState().activeSlotId).toBe(draftSlot);

        expect(target.controller.revert()).toBe(true);
        let state = target.controller.getState();
        expect(target.controller.getSnapshot().diverged).toBe(false);
        expect(state.restoredSnapshot).toBe(true);
        expect(state.appliedGroup).toBe(restoredGroup);
        expect(state.view).toEqual(restoredView);
        expect(state.activeSlotId).toBe(draftSlot);
        expect(state.comparisonDraft?.reference.source.kind).toBe('');
        expect(state.comparisonDraft?.calculations[0].side.source.kind).toBe('');
        expect(state.notice).toMatch(/Reverted to the empty restored draft/);

        // Build and apply a new comparison in the detached draft.
        await prepareReference(
            target.controller,
            POSITIVE_REFERENCE_CSV,
            { kind: 'points', x: 0, y: 1 },
            POINT_MEANING,
            'new-reference.csv'
        );
        await prepareCsvSlot(
            target.controller,
            draftSlot,
            POSITIVE_CALCULATION_CSV,
            'new-calculation.csv',
            { kind: 'points', x: 0, y: 1 },
            POINT_MEANING
        );
        expect(target.controller.getSnapshot().canApply).toBe(true);
        const applied = target.controller.apply();
        expect(applied.ok).toBe(true);
        if (!applied.ok) {
            return;
        }
        state = target.controller.getState();
        expect(state.restoredSnapshot).toBeUndefined();
        expect(target.controller.getSnapshot().restoredSnapshot).toBe(false);
        expect(state.appliedGroup).toBe(applied.group);
        expect(applied.group?.revision).toBe(restoredGroup.revision + 1);
        expect(state.view?.metric).toBe(view.metric);
        expect(state.view?.x).toEqual(view.x);
        expect(state.view?.overlay).toEqual(view.overlay);
        expect(state.view?.derived).toEqual(view.derived);
        expect(state.view?.activeId).toBe(draftSlot);
        expect(state.view?.visibleIds).toEqual([draftSlot]);
        expect(state.view?.uncertaintyIds).toEqual([]);
        expect(state.activeSlotId).toBe(draftSlot);
        expect(target.controller.getSnapshot().diverged).toBe(false);
    });

    it('resets an invalid restored scale to linear with notice on a new apply', async () => {
        const { text } = await encodeOneMember({
            view: (slotId) => ({
                metric: 'delta',
                x: { kind: 'linear' },
                overlay: { kind: 'linear' },
                derived: { kind: 'log10' },
                activeId: slotId,
                visibleIds: [slotId],
                uncertaintyIds: []
            })
        });
        const target = makeController();
        const begun = target.controller.beginPortableImport();
        expect(begun.ok).toBe(true);
        if (!begun.ok) {
            return;
        }
        const preview = target.controller.previewPortableImport(begun.value.ticket, text);
        expect(preview.ok).toBe(true);
        if (!preview.ok) {
            return;
        }
        const committed = target.controller.commitPortableImport(begun.value.ticket, preview.value.commitToken);
        expect(committed.ok).toBe(true);
        if (!committed.ok) {
            return;
        }
        expect(committed.value.view.derived).toEqual({ kind: 'log10' });
        const draftSlot = target.controller.getState().activeSlotId as string;
        await prepareReference(
            target.controller,
            'x_s,reference_V\n1,5\n2,6\n3,7\n',
            { kind: 'points', x: 0, y: 1 },
            POINT_MEANING,
            'negative-delta-reference.csv'
        );
        await prepareCsvSlot(
            target.controller,
            draftSlot,
            'x_s,calc_V\n1,1\n2,2\n3,3\n',
            'negative-delta-calculation.csv',
            { kind: 'points', x: 0, y: 1 },
            POINT_MEANING
        );
        const applied = target.controller.apply();
        expect(applied.ok).toBe(true);
        if (!applied.ok) {
            return;
        }
        const state = target.controller.getState();
        expect(state.restoredSnapshot).toBeUndefined();
        expect(state.view?.derived).toEqual({ kind: 'linear' });
        expect(state.notice).toMatch(/Reset metric Y axis to linear/i);
    });

    it('allows restored view edits with group member IDs without clobbering the draft active slot', async () => {
        const prepared = await prepareThreeMemberEncoded();
        const target = makeController();
        const begun = target.controller.beginPortableImport();
        expect(begun.ok).toBe(true);
        if (!begun.ok) {
            return;
        }
        const preview = target.controller.previewPortableImport(begun.value.ticket, prepared.text);
        expect(preview.ok).toBe(true);
        if (!preview.ok) {
            return;
        }
        const committed = target.controller.commitPortableImport(begun.value.ticket, preview.value.commitToken);
        expect(committed.ok).toBe(true);
        if (!committed.ok) {
            return;
        }
        const group = committed.value.group;
        const draftSlot = target.controller.getState().activeSlotId as string;
        const slotA = group.members[0].slotId;
        const slotB = group.members[1].slotId;
        const nextView: PlotView = {
            metric: 'relative',
            x: { kind: 'symlog', constant: 3 },
            overlay: { kind: 'symlog', constant: 0.25 },
            derived: { kind: 'linear' },
            activeId: slotB,
            visibleIds: [slotA, slotB],
            uncertaintyIds: ['reference', slotB]
        };
        expect(target.controller.setPlotView(nextView)).toEqual({ ok: true });
        let state = target.controller.getState();
        expect(state.activeSlotId).toBe(draftSlot);
        expect(state.activeMetric).toBe('relative');
        expect(state.view).toEqual(nextView);
        expect(state.applied).toEqual(pairAt(group, slotB));
        expect(state.restoredSnapshot).toBe(true);
        expect(target.controller.getSnapshot().activeSlotId).toBe(draftSlot);
        expect(target.controller.getCalculationSlots().map((slot) => slot.slotId)).toEqual([draftSlot]);

        expect(target.controller.setMetric('ratio')).toBe(true);
        state = target.controller.getState();
        expect(state.activeMetric).toBe('ratio');
        expect(state.view?.metric).toBe('ratio');
        expect(state.activeSlotId).toBe(draftSlot);
        expect(state.view?.activeId).toBe(slotB);

        const beforeInvalid = target.controller.getState().view;
        const invalidView = target.controller.getPlotView();
        const invalidCases: Array<{ readonly view: unknown; readonly pattern: RegExp }> = [
            { view: { ...invalidView, activeId: draftSlot, visibleIds: [draftSlot] }, pattern: /activeId|visible/i },
            { view: { ...invalidView, visibleIds: [] }, pattern: /visible/i },
            { view: { ...invalidView, visibleIds: [slotA, draftSlot] }, pattern: /visible/i },
            { view: { ...invalidView, activeId: slotA, visibleIds: [slotB] }, pattern: /activeId/i },
            { view: { ...invalidView, visibleIds: [slotA, slotA] }, pattern: /visible/i },
            { view: { ...invalidView, uncertaintyIds: [slotA] }, pattern: /uncertainty/i },
            { view: { ...invalidView, uncertaintyIds: [slotB, slotB] }, pattern: /uncertainty/i },
            { view: { ...invalidView, overlay: { kind: 'symlog', constant: 0 } }, pattern: /symlog/i },
            { view: { ...invalidView, overlay: { kind: 'log10' } }, pattern: /log|positive/i }
        ];
        for (const entry of invalidCases) {
            const result = target.controller.setPlotView(entry.view as PlotView);
            expect(result.ok, entry.pattern.source).toBe(false);
            if (!result.ok) {
                expect(result.message ?? '').toMatch(entry.pattern);
            }
            expect(target.controller.getState().view).toEqual(beforeInvalid);
            expect(target.controller.getState().activeSlotId).toBe(draftSlot);
        }

        // Re-encode the edited restored view and decode it into fresh IDs.
        const saved = target.controller.encodePortableSave();
        expect(saved.ok).toBe(true);
        if (!saved.ok) {
            return;
        }
        expect(saved.value.stillCurrent()).toBe(true);
        const decoded = decodeComparisonSession(saved.value.text);
        expect(decoded.ok).toBe(true);
        if (!decoded.ok) {
            return;
        }
        expect(decoded.value.view.metric).toBe('ratio');
        expect(decoded.value.view.x).toEqual({ kind: 'symlog', constant: 3 });
        expect(decoded.value.view.overlay).toEqual({ kind: 'symlog', constant: 0.25 });
        expect(decoded.value.view.derived).toEqual({ kind: 'linear' });
        expect(decoded.value.view.visibleIds).toEqual([decoded.value.group.members[0].slotId, decoded.value.group.members[1].slotId]);
        expect(decoded.value.view.activeId).toBe(decoded.value.group.members[1].slotId);
        expect(decoded.value.view.uncertaintyIds).toEqual(['reference', decoded.value.group.members[1].slotId]);
    });

    it('keeps the restored applied snapshot detached when live pins disappear or refresh runs', async () => {
        const pins = new Map<string, readonly number[]>([['pin-1', [3, 1, -3, 8e-7]]]);
        const resolverCalls: SelectedRef[] = [];
        const resolver: ResolveCalculation = (ref) => {
            resolverCalls.push(ref);
            if (ref.kind === 'pin' && pins.has(ref.pinId)) {
                return {
                    ok: true,
                    value: {
                        label: 'Frozen pin calculation',
                        run: 'Run pin',
                        x: [0, 1, 2, 3],
                        y: pins.get(ref.pinId) as readonly number[],
                        hints: POINT_HINTS
                    }
                };
            }
            return {
                ok: false,
                issues: [{ code: 'pin-missing', message: 'The pin is gone.' }],
                omitted: 0
            };
        };
        const source = makeController({ resolver });
        await prepareReference(
            source.controller,
            SYNTHETIC_POINT_REFERENCE_CSV,
            { kind: 'points', x: 0, y: 1, u: 2 },
            POINT_MEANING_WITH_U
        );
        const slotId = source.controller.getState().activeSlotId as string;
        expect(source.controller.selectCalculationRef({ kind: 'pin', pinId: 'pin-1' }, { kind: 'single-chart' }, slotId)).toBe(true);
        expect(source.controller.setEvidence('calculation', 'synthetic', slotId)).toBe(true);
        expect(source.controller.confirm('calculation', true, slotId)).toBe(true);
        const applied = source.controller.apply();
        expect(applied.ok).toBe(true);
        if (!applied.ok) {
            return;
        }
        const group = applied.group!;
        expect(group.members[0].calculation.source.kind).toBe('pin');
        const encoded = encodeComparisonSession(group, source.controller.getPlotView());
        expect(encoded.ok).toBe(true);
        if (!encoded.ok) {
            return;
        }

        let restoredResolverCalls = 0;
        const restored = makeController({
            resolver: () => {
                restoredResolverCalls += 1;
                return {
                    ok: false,
                    issues: [{ code: 'pin-missing', message: 'Must not resolve restored snapshot.' }],
                    omitted: 0
                };
            }
        });
        const begun = restored.controller.beginPortableImport();
        expect(begun.ok).toBe(true);
        if (!begun.ok) {
            return;
        }
        const preview = restored.controller.previewPortableImport(begun.value.ticket, encoded.value.text);
        expect(preview.ok).toBe(true);
        if (!preview.ok) {
            return;
        }
        const committed = restored.controller.commitPortableImport(begun.value.ticket, preview.value.commitToken);
        expect(committed.ok).toBe(true);
        if (!committed.ok) {
            return;
        }
        expect(restoredResolverCalls).toBe(0);
        const restoredGroup = committed.value.group;
        expect(restoredGroup.members[0].calculation.source.kind).toBe('pin');
        if (restoredGroup.members[0].calculation.source.kind === 'pin') {
            expect(restoredGroup.members[0].calculation.source.run).toBe('Run pin');
        }
        expect(restoredGroup.members[0].calculation.source.label).toBe('Frozen pin calculation');

        // Removing the live pin or changing the resolver cannot invalidate the restored snapshot.
        pins.clear();
        resolverCalls.length = 0;
        const callsBeforeRefresh = restoredResolverCalls;
        expect(restored.controller.refreshAvailability()).toBe(true);
        expect(restoredResolverCalls).toBe(callsBeforeRefresh);
        expect(restored.controller.getState().appliedGroup).toBe(restoredGroup);
        expect(restored.controller.getState().applied).toEqual(pairAt(restoredGroup, restoredGroup.members[0].slotId));
        expect(restored.controller.getState().restoredSnapshot).toBe(true);
        expect(restored.controller.getSnapshot().diverged).toBe(false);

        // Boundary clearing removes the restored snapshot and pending import tickets.
        const pendingTicket = restored.controller.beginPortableImport();
        expect(pendingTicket.ok).toBe(true);
        restored.controller.clearReference();
        expect(restored.controller.getState().appliedGroup).toBeUndefined();
        expect(restored.controller.getState().restoredSnapshot).toBeUndefined();
        expect(restored.controller.getSnapshot().restoredSnapshot).toBe(false);
        if (pendingTicket.ok) {
            expect(restored.controller.previewPortableImport(pendingTicket.value.ticket, encoded.value.text).ok).toBe(false);
        }

        // Trust loss and workspace switch clear restored state as well.
        for (const boundary of ['trust', 'workspace'] as const) {
            const target = makeController();
            const b = target.controller.beginPortableImport();
            expect(b.ok).toBe(true);
            if (!b.ok) {
                continue;
            }
            const p = target.controller.previewPortableImport(b.value.ticket, encoded.value.text);
            expect(p.ok).toBe(true);
            if (!p.ok) {
                continue;
            }
            expect(target.controller.commitPortableImport(b.value.ticket, p.value.commitToken).ok).toBe(true);
            if (boundary === 'trust') {
                target.trust.value = false;
            } else {
                target.workspace.id = 'workspace-b';
            }
            const snapshot = target.controller.getSnapshot();
            expect(snapshot.disposed).toBe(false);
            expect(snapshot.session.appliedGroup).toBeUndefined();
            expect(snapshot.restoredSnapshot).toBe(false);
            if (boundary === 'trust') {
                expect(snapshot.trusted).toBe(false);
            }
            expect(target.controller.commitPortableImport(b.value.ticket, p.value.commitToken).ok).toBe(false);
        }
        const disposedTarget = makeController();
        const disposedBegin = disposedTarget.controller.beginPortableImport();
        expect(disposedBegin.ok).toBe(true);
        if (disposedBegin.ok) {
            const disposedPreview = disposedTarget.controller.previewPortableImport(disposedBegin.value.ticket, encoded.value.text);
            expect(disposedPreview.ok).toBe(true);
            if (disposedPreview.ok) {
                expect(
                    disposedTarget.controller.commitPortableImport(disposedBegin.value.ticket, disposedPreview.value.commitToken).ok
                ).toBe(true);
            }
            const lateBegin = disposedTarget.controller.beginPortableImport();
            disposedTarget.controller.cancelPortableImport();
            if (lateBegin.ok) {
                expect(disposedTarget.controller.previewPortableImport(lateBegin.value.ticket, encoded.value.text).ok).toBe(false);
            }
            disposedTarget.controller.dispose();
            expect(disposedTarget.controller.getState().appliedGroup).toBeUndefined();
            expect(disposedTarget.controller.getSnapshot().disposed).toBe(true);
            expect(disposedTarget.controller.getSnapshot().restoredSnapshot).toBe(false);
            expect(disposedTarget.controller.commitPortableImport(disposedBegin.value.ticket, 1).ok).toBe(false);
        }
    });
});

describe('Portable import tickets, stale state and malformed input', () => {
    it('requires saved-state identity for tickets across edits, views, apply, clear, boundaries and newer begins', async () => {
        const { text } = await encodeOneMember();
        const scenarios: Array<{
            readonly name: string;
            readonly mutate: (controller: ReferenceSessionController, trust: { value: boolean }, workspace: { id: string }) => void;
            readonly issuePattern?: RegExp;
        }> = [
            { name: 'draft edit', mutate: (controller) => void controller.setTransformations('reference', 'changed') },
            {
                name: 'view change',
                mutate: (controller) => void controller.setPlotView({ ...controller.getPlotView(), metric: 'relative' })
            },
            { name: 'apply', mutate: (controller) => void controller.apply() },
            { name: 'clear', mutate: (controller) => controller.clearReference() },
            {
                name: 'trust loss',
                mutate: (controller, trust) => {
                    trust.value = false;
                },
                issuePattern: /trust|stale/i
            },
            {
                name: 'workspace switch',
                mutate: (controller, _trust, workspace) => {
                    workspace.id = 'workspace-b';
                },
                issuePattern: /stale|workspace/i
            },
            { name: 'dispose', mutate: (controller) => controller.dispose(), issuePattern: /closed|disposed/i }
        ];
        for (const scenario of scenarios) {
            const prepared = await prepareOneMemberApplied();
            const begun = prepared.controller.beginPortableImport();
            expect(begun.ok, scenario.name).toBe(true);
            if (!begun.ok) {
                continue;
            }
            scenario.mutate(prepared.controller, prepared.trust, prepared.workspace);
            const preview = prepared.controller.previewPortableImport(begun.value.ticket, text);
            expect(preview.ok, scenario.name).toBe(false);
            if (!preview.ok) {
                expect(preview.issues.length).toBeGreaterThan(0);
                if (scenario.issuePattern) {
                    expect(preview.issues.map((entry) => entry.message).join(' ')).toMatch(scenario.issuePattern);
                }
            }
            expect(prepared.controller.commitPortableImport(begun.value.ticket, 1).ok, scenario.name).toBe(false);
        }

        // A newer begin invalidates the older ticket.
        const prepared = await prepareOneMemberApplied();
        const first = prepared.controller.beginPortableImport();
        const second = prepared.controller.beginPortableImport();
        expect(first.ok && second.ok).toBe(true);
        if (!first.ok || !second.ok) {
            return;
        }
        expect(second.value.ticket).toBeGreaterThan(first.value.ticket);
        expect(prepared.controller.previewPortableImport(first.value.ticket, text).ok).toBe(false);
        const previewSecond = prepared.controller.previewPortableImport(second.value.ticket, text);
        expect(previewSecond.ok).toBe(true);
        expect(prepared.controller.previewPortableImport(first.value.ticket, text).ok).toBe(false);

        // Cancel clears the candidate/ticket and preserves the original state.
        prepared.controller.cancelPortableImport(first.value.ticket);
        expect(prepared.controller.commitPortableImport(first.value.ticket, 1).ok).toBe(false);
        if (previewSecond.ok) {
            prepared.controller.cancelPortableImport(second.value.ticket);
            expect(prepared.controller.commitPortableImport(second.value.ticket, previewSecond.value.commitToken).ok).toBe(false);
        }
        expect(prepared.controller.getState().appliedGroup).toBe(prepared.group);
        expect(prepared.controller.getSnapshot().diverged).toBe(false);
    });

    it('replaces repeated preview candidates and allocates fresh IDs for every preview and restore', async () => {
        const { text } = await encodeOneMember();
        const original = await prepareOneMemberApplied();
        const originalIds = sourceAndSlotIds(original.group);
        const secondText = mutateEncoded(text, (record) => {
            record.reference.label = 'Second snapshot';
        });
        const target = makeController();
        const begun = target.controller.beginPortableImport();
        expect(begun.ok).toBe(true);
        if (!begun.ok) {
            return;
        }
        const previewA = target.controller.previewPortableImport(begun.value.ticket, text);
        expect(previewA.ok).toBe(true);
        if (!previewA.ok) {
            return;
        }
        const previewB = target.controller.previewPortableImport(begun.value.ticket, secondText);
        expect(previewB.ok).toBe(true);
        if (!previewB.ok) {
            return;
        }
        expect(previewB.value.commitToken).not.toBe(previewA.value.commitToken);
        expect(previewB.value.decoded.group.reference.source.label).toBe('Second snapshot');
        expect(previewB.value.decoded.preview.referenceLabel).toBe('Second snapshot');
        for (const id of sourceAndSlotIds(previewA.value.decoded.group)) {
            expect(originalIds).not.toContain(id);
        }
        for (const id of sourceAndSlotIds(previewB.value.decoded.group)) {
            expect(sourceAndSlotIds(previewA.value.decoded.group)).not.toContain(id);
        }
        expect(target.controller.getState().appliedGroup).toBeUndefined();
        expect(target.controller.commitPortableImport(begun.value.ticket, previewA.value.commitToken).ok).toBe(false);
        expect(target.controller.getState().appliedGroup).toBeUndefined();
        const firstCommit = target.controller.commitPortableImport(begun.value.ticket, previewB.value.commitToken);
        expect(firstCommit.ok).toBe(true);
        if (!firstCommit.ok) {
            return;
        }
        expect(firstCommit.value.group.reference.source.label).toBe('Second snapshot');
        const firstGroup = firstCommit.value.group;
        const firstDraftSlot = target.controller.getState().activeSlotId as string;

        // Import the same file again into the restored controller; all IDs are fresh.
        const again = target.controller.beginPortableImport();
        expect(again.ok).toBe(true);
        if (!again.ok) {
            return;
        }
        const previewAgain = target.controller.previewPortableImport(again.value.ticket, text);
        expect(previewAgain.ok).toBe(true);
        if (!previewAgain.ok) {
            return;
        }
        const secondCommit = target.controller.commitPortableImport(again.value.ticket, previewAgain.value.commitToken);
        expect(secondCommit.ok).toBe(true);
        if (!secondCommit.ok) {
            return;
        }
        expect(secondCommit.value.group.revision).toBe(firstGroup.revision + 1);
        const firstIds = sourceAndSlotIds(firstGroup);
        for (const id of sourceAndSlotIds(secondCommit.value.group)) {
            expect(firstIds).not.toContain(id);
            expect(originalIds).not.toContain(id);
            expect(id).not.toBe(firstDraftSlot);
        }
        expect(target.controller.getState().activeSlotId).not.toBe(firstDraftSlot);
        expect(target.controller.getState().restoredSnapshot).toBe(true);
        expect(target.controller.getState().notice).toMatch(
            new RegExp(`Opened restored snapshot \\(revision ${secondCommit.value.revision}\\)`, 'i')
        );
    });

    it('rejects malformed, oversized, underflow, duplicate-key, invalid-log, hidden-invalid and 201-row inputs atomically', async () => {
        const { text } = await encodeOneMember();
        const three = await prepareThreeMemberEncoded();
        const prepared = await prepareOneMemberApplied();
        const originalSession = prepared.controller.getState();
        const originalGroup = prepared.controller.getState().appliedGroup;
        const beforePreviewState = originalSession;
        const begun = prepared.controller.beginPortableImport();
        expect(begun.ok).toBe(true);
        if (!begun.ok) {
            return;
        }

        const duplicateKey = text.replace('"format": "nuke-comparison",', '"format": "nuke-comparison", "format": "nuke-comparison",');
        const malformedInputs: Array<{ readonly name: string; readonly input: string | Uint8Array; readonly pattern: RegExp }> = [
            { name: 'malformed json', input: '{', pattern: /json|syntax/i },
            { name: 'duplicate key', input: duplicateKey, pattern: /duplicate/i },
            { name: 'oversized bytes', input: new Uint8Array(NUKE_COMPARISON_MAX_BYTES + 1), pattern: /large|limit/i },
            {
                name: 'unsupported v2',
                input: mutateEncoded(text, (record) => {
                    record.version = 2;
                }),
                pattern: /version/i
            },
            {
                name: 'unknown evidence',
                input: mutateEncoded(text, (record) => {
                    record.calculations[0].evidence = 'unknown';
                }),
                pattern: /evidence/i
            },
            {
                name: 'exponent underflow',
                input: mutateEncoded(text, (record) => {
                    record.reference.values[0] = '1e-400';
                }),
                pattern: /decimal|number|underflow/i
            },
            {
                name: 'giant label',
                input: mutateEncoded(text, (record) => {
                    record.reference.label = 'x'.repeat(5000);
                }),
                pattern: /long|text|string|limit/i
            },
            {
                name: 'invalid log scale',
                input: mutateEncoded(text, (record) => {
                    record.reference.values[1] = '0';
                    record.view.overlay = { kind: 'log10' };
                }),
                pattern: /log|positive/i
            },
            {
                name: '201 rows',
                input: mutateEncoded(text, (record) => {
                    const xs = Array.from({ length: 201 }, (_, index) => String(index));
                    const values = Array.from({ length: 201 }, () => '1');
                    record.reference.grid = { kind: 'points', x: xs };
                    record.reference.values = values;
                    record.reference.uncertainty = null;
                    delete record.reference.meaning.uncertaintyMeaning;
                    record.calculations[0].grid = { kind: 'points', x: xs };
                    record.calculations[0].values = values;
                    record.calculations[0].uncertainty = null;
                    delete record.calculations[0].meaning.uncertaintyMeaning;
                    record.view.bars = { reference: false, calculations: [] };
                }),
                pattern: /row|200/i
            },
            {
                name: 'hidden invalid member',
                input: mutateEncoded(three.text, (record) => {
                    record.calculations[1].values[0] = '-1';
                    record.view.overlay = { kind: 'log10' };
                }),
                pattern: /log|positive|calculation-2/i
            }
        ];
        for (const entry of malformedInputs) {
            const result = prepared.controller.previewPortableImport(begun.value.ticket, entry.input);
            expect(result.ok, entry.name).toBe(false);
            if (!result.ok) {
                expect(result.issues.length, entry.name).toBeGreaterThan(0);
                expect(result.issues.map((issue) => `${issue.code} ${issue.message}`).join(' '), entry.name).toMatch(entry.pattern);
            }
            expect(prepared.controller.getState(), entry.name).toBe(beforePreviewState);
            expect(prepared.controller.getState().appliedGroup, entry.name).toBe(originalGroup);
        }
        expect(prepared.controller.getSnapshot().diverged).toBe(false);

        // The same ticket still accepts a valid preview and commit after rejected attempts.
        const valid = prepared.controller.previewPortableImport(begun.value.ticket, text);
        expect(valid.ok).toBe(true);
        if (!valid.ok) {
            return;
        }
        const committed = prepared.controller.commitPortableImport(begun.value.ticket, valid.value.commitToken);
        expect(committed.ok).toBe(true);
        if (committed.ok) {
            expect(committed.value.group.reference.source.label).toBe('reference.csv');
            expect(prepared.controller.getState().appliedGroup).toBe(committed.value.group);
        }
    });

    it('cancels pending CSV reads and clears pending tickets/state when a restored snapshot commits', async () => {
        const { text } = await encodeOneMember();
        const prepared = await prepareOneMemberApplied();
        const pending = pendingFile('late.csv', SYNTHETIC_POINT_CALCULATION_CSV);
        const read = prepared.controller.chooseCsv('calculation', pending.file, {}, prepared.slotId);
        expect(prepared.controller.getSnapshot().pending.calculation).toBe(true);
        expect(prepared.controller.getState().pendingReadIds.length).toBeGreaterThan(0);
        const begun = prepared.controller.beginPortableImport();
        expect(begun.ok).toBe(true);
        if (!begun.ok) {
            return;
        }
        const preview = prepared.controller.previewPortableImport(begun.value.ticket, text);
        expect(preview.ok).toBe(true);
        if (!preview.ok) {
            return;
        }
        const committed = prepared.controller.commitPortableImport(begun.value.ticket, preview.value.commitToken);
        expect(committed.ok).toBe(true);
        if (!committed.ok) {
            return;
        }
        const state = prepared.controller.getState();
        const snapshot = prepared.controller.getSnapshot();
        expect(state.appliedGroup).toBe(committed.value.group);
        expect(state.restoredSnapshot).toBe(true);
        expect(state.pendingReadIds).toEqual([]);
        expect(snapshot.pending).toEqual({ reference: false, calculation: false });
        expect(snapshot.slotPending[state.activeSlotId as string]).toBe(false);
        expect(state.notice).toMatch(/restored snapshot.*detached/i);
        pending.release();
        expect(await read).toBe(false);
        expect(prepared.controller.getState().appliedGroup).toBe(committed.value.group);
        expect(prepared.controller.getState().restoredSnapshot).toBe(true);
        expect(prepared.controller.getState().pendingReadIds).toEqual([]);
        expect(prepared.controller.getState().comparisonDraft?.reference.source.kind).toBe('');
    });
});
