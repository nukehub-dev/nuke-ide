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

import { describe, expect, it, vi } from 'vitest';
import {
    SYNTHETIC_BINS_REFERENCE_CSV,
    SYNTHETIC_POINT_CALCULATION_CSV,
    SYNTHETIC_POINT_REFERENCE_CSV,
    referenceUtf8
} from './reference-fixtures.test-support';
import type {
    Issue,
    Mapping,
    Meaning,
    MeaningDraft,
    NotebookMapping,
    PlotView,
    ResolveCalculation,
    SelectedRef,
    SideDraft
} from './reference-types';
import {
    ReferenceSessionController,
    computeComparisonDraftFingerprint,
    computeDraftFingerprint,
    mergeAppliedFigureView
} from './reference-session';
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
    content: string
): {
    readonly file: LocalFileLike;
    readonly release: () => void;
} {
    const bytes = referenceUtf8(content);
    const gate = deferred<ArrayBuffer>();
    return {
        file: { name, size: bytes.byteLength, arrayBuffer: () => gate.promise },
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
    uncertaintyMeaning: ''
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

const POINT_CALC_ALT_CSV = 'x_s,alt_V\n0,2.5\n1,0.5\n2,-3.5\n3,5e-7\n';

const BINS_CALC_A_CSV = 'lo_eV,hi_eV,calc\n1,2,9\n2,4,6\n4,8,0\n';
const BINS_CALC_B_CSV = 'lo_eV,hi_eV,calc\n1,2,11\n2,4,4\n4,8,1\n';

function makeController(
    options: {
        readonly resolver?: ResolveCalculation;
        readonly trusted?: boolean;
        readonly workspace?: { id: string };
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
        nextId: () => `source-${++idCounter}`,
        onNotice: (message, kind) => notices.push({ message, kind })
    });
    return { controller, trust, workspace, notices };
}

async function prepareReference(
    controller: ReferenceSessionController,
    csv = SYNTHETIC_POINT_REFERENCE_CSV,
    mapping: Mapping = { kind: 'points', x: 0, y: 1 },
    meaning: MeaningDraft = POINT_MEANING
): Promise<void> {
    expect(await controller.chooseCsv('reference', memoryFile('reference.csv', csv))).toBe(true);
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
    mapping: Mapping = { kind: 'points', x: 0, y: 1 },
    meaning: MeaningDraft = POINT_MEANING
): Promise<void> {
    expect(await controller.chooseCsv('calculation', memoryFile(label, csv), {}, slotId)).toBe(true);
    expect(controller.setEvidence('calculation', 'synthetic', slotId)).toBe(true);
    expect(controller.setMapping('calculation', mapping, slotId)).toBe(true);
    expect(controller.setMeaning('calculation', meaning, slotId)).toBe(true);
    expect(controller.confirm('calculation', true, slotId)).toBe(true);
}

function pointOutputRef(outputId = 'out-1', payloadRevision = 'payload-1', cellHandle = 4): SelectedRef {
    return {
        kind: 'output',
        documentKey: 'doc-1',
        cellHandle,
        outputId,
        identity: {
            documentKey: 'doc-1',
            cellHandle,
            cellId: `cell-${cellHandle}`,
            outputId,
            runId: `run-${outputId}`,
            executionGeneration: 1,
            revision: 1,
            payloadRevision
        }
    };
}

function pinRef(pinId: string): SelectedRef {
    return { kind: 'pin', pinId };
}

function baseResolver(byRef: (ref: SelectedRef, mapping: NotebookMapping) => readonly number[] | undefined): ResolveCalculation {
    return (ref, mapping) => {
        const y = byRef(ref, mapping);
        if (y === undefined) {
            return {
                ok: false,
                issues: [{ code: 'pin-missing', message: 'The selected pin is no longer available. Choose another pin.' }],
                omitted: 0
            };
        }
        return {
            ok: true,
            value: {
                label: ref.kind === 'pin' ? 'Frozen pin' : 'Live output',
                run: ref.kind === 'pin' ? 'Run pin' : 'Run output',
                x: [0, 1, 2, 3],
                y,
                hints: POINT_HINTS
            }
        };
    };
}

function issueSlot(issue: Issue): string | undefined {
    return (issue as Issue & { readonly slotId?: string }).slotId;
}

function issueField(issue: Issue): string | undefined {
    return (issue as Issue & { readonly field?: string }).field;
}

function assertFrozenTree(value: unknown, seen = new Set<unknown>()): void {
    if (value === null || typeof value !== 'object' || seen.has(value)) {
        return;
    }
    seen.add(value);
    expect(Object.isFrozen(value)).toBe(true);
    if (Array.isArray(value)) {
        for (const entry of value) {
            assertFrozenTree(entry, seen);
        }
    } else {
        for (const entry of Object.values(value as Record<string, unknown>)) {
            assertFrozenTree(entry, seen);
        }
    }
}

describe('Legacy single-member compatibility', () => {
    it('keeps one-member apply working through the group session shape and preserves the single-pair fingerprint', async () => {
        const { controller } = makeController();
        await prepareReference(controller);
        const slotId = controller.getState().activeSlotId as string;
        await prepareCsvSlot(controller, slotId, SYNTHETIC_POINT_CALCULATION_CSV);
        expect(controller.getState().comparisonDraft?.calculations).toHaveLength(1);
        expect(controller.getState().draft.calculation.source.label).toBe('calculation.csv');
        const result = controller.apply();
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.applied.revision).toBe(1);
        expect(result.group?.revision).toBe(1);
        expect(result.group?.members).toHaveLength(1);
        expect(result.applied.reference).toBe(result.group?.reference);
        expect(result.applied.calculation).toBe(result.group?.members[0].calculation);
        expect(result.applied.rows).toEqual(result.group?.members[0].rows);
        expect(result.applied.mappingSummary).toHaveLength(2);
        expect(result.applied.mappingSummary[0]).toContain('Reference:');
        expect(result.applied.mappingSummary[1]).toContain('Calculation:');
        const state = controller.getState();
        expect(state.applied).toBe(result.applied);
        expect(state.appliedGroup).toBe(result.group);
        expect(state.revision).toBe(1);
        expect(state.comparisonDraft?.calculations[0].slotId).toBe(slotId);
        expect(state.draft).toEqual({
            reference: state.comparisonDraft?.reference,
            calculation: state.comparisonDraft?.calculations[0].side
        });
        expect(computeDraftFingerprint(state.draft)).toBe(result.applied.draftFingerprint);
        expect(computeComparisonDraftFingerprint(state.comparisonDraft!)).toBe(result.group!.draftFingerprint);
        const pair = pairAt(result.group!, slotId);
        expect(pair).toBeDefined();
        expect(pair?.calculation).toBe(result.applied.calculation);
        expect(pair?.draftFingerprint).toBe(result.group!.draftFingerprint);
    });

    it('supports add up to three slots, exposes cap refusal at the fourth and fresh non-reused slot ids', async () => {
        const { controller } = makeController();
        const first = controller.getState().activeSlotId as string;
        const second = controller.addCalculation();
        const third = controller.addCalculation();
        expect(second.ok).toBe(true);
        expect(third.ok).toBe(true);
        expect(second.slotId).not.toBe(first);
        expect(third.slotId).not.toBe(second.slotId);
        expect(controller.getState().comparisonDraft?.calculations).toHaveLength(3);
        expect(controller.getState().activeSlotId).toBe(third.slotId);
        expect(controller.getState().draft.calculation.source.kind).toBe('');
        const fourth = controller.addCalculation();
        expect(fourth.ok).toBe(false);
        expect(fourth.slotId).toBeUndefined();
        expect(fourth.reason).toMatch(/3/);
        expect(controller.getState().comparisonDraft?.calculations).toHaveLength(3);
        expect(controller.getCalculationSlots().map((slot) => slot.slotId)).toEqual([first, second.slotId, third.slotId]);
        expect(controller.removeCalculation(second.slotId as string)).toBe(true);
        const recreated = controller.addCalculation();
        expect(recreated.ok).toBe(true);
        expect(recreated.slotId).not.toBe(second.slotId);
        expect(controller.removeCalculation(first)).toBe(true);
        expect(controller.removeCalculation(third.slotId as string)).toBe(true);
        const last = controller.getCalculationSlots()[0].slotId;
        expect(controller.removeCalculation(last)).toBe(false);
        expect(controller.getCalculationSlots()).toHaveLength(1);
    });
});

describe('Group apply, compatibility and atomic failure', () => {
    it('publishes a mixed CSV, table and pin group atomically against one identical reference', async () => {
        const pins: Record<string, readonly number[]> = { 'pin-1': [3, 1, -3, 8e-7] };
        const resolver = baseResolver((ref) => {
            if (ref.kind === 'pin') {
                return pins[ref.pinId];
            }
            return ref.outputId === 'out-1' ? [2.5, 0.5, -3.5, 5e-7] : undefined;
        });
        const { controller } = makeController({ resolver });
        await prepareReference(controller);
        const slot1 = controller.getState().activeSlotId as string;
        await prepareCsvSlot(controller, slot1, SYNTHETIC_POINT_CALCULATION_CSV, 'csv-calc.csv');
        const slot2 = controller.addCalculation().slotId as string;
        expect(controller.selectCalculationRef(pointOutputRef('out-1'), { kind: 'table', xId: 'col-x', yId: 'col-y' }, slot2)).toBe(true);
        expect(controller.setEvidence('calculation', 'simulation', slot2)).toBe(true);
        expect(controller.confirm('calculation', true, slot2)).toBe(true);
        const slot3 = controller.addCalculation().slotId as string;
        expect(controller.selectCalculationRef(pinRef('pin-1'), { kind: 'single-chart' }, slot3)).toBe(true);
        expect(controller.setEvidence('calculation', 'synthetic', slot3)).toBe(true);
        expect(controller.confirm('calculation', true, slot3)).toBe(true);
        const result = controller.apply();
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        const group = result.group!;
        expect(group.members.map((member) => member.slotId)).toEqual([slot1, slot2, slot3]);
        expect(group.members).toHaveLength(3);
        for (const member of group.members) {
            expect(member.calculation.role).toBe('calculation');
            expect(member.rows).toHaveLength(4);
            expect(member.calculation.meaning.quantity).toBe('Signal');
        }
        expect(group.members[0].calculation.source.kind).toBe('csv');
        expect(group.members[1].calculation.source.kind).toBe('output');
        expect(group.members[2].calculation.source.kind).toBe('pin');
        expect(group.members[0].mapping[0]).toContain('calc_V');
        expect(group.members[1].mapping[0]).toContain('col-x');
        expect(group.members[2].mapping[0]).toContain('single numeric series');
        expect(group.reference.source.label).toBe('reference.csv');
        expect(group.referenceMapping).toHaveLength(1);
        expect(result.applied.calculation).toBe(group.members[2].calculation);
        expect(controller.getState().appliedGroup).toBe(group);
        assertFrozenTree(group);
    });

    it('runs the synthetic bins oracle with separate per-member masks and row arrays', async () => {
        const { controller } = makeController();
        await prepareReference(
            controller,
            SYNTHETIC_BINS_REFERENCE_CSV,
            { kind: 'bins', low: 0, high: 1, y: 2, u: 3 },
            { ...BINS_MEANING, uncertaintyMeaning: 'absolute-standard' }
        );
        const slotA = controller.getState().activeSlotId as string;
        await prepareCsvSlot(
            controller,
            slotA,
            BINS_CALC_A_CSV,
            'bins-a.csv',
            { kind: 'bins', low: 0, high: 1, y: 2 },
            { ...BINS_MEANING, particle: 'neutron', score: 'current' }
        );
        const slotB = controller.addCalculation().slotId as string;
        await prepareCsvSlot(
            controller,
            slotB,
            BINS_CALC_B_CSV,
            'bins-b.csv',
            { kind: 'bins', low: 0, high: 1, y: 2 },
            { ...BINS_MEANING, particle: 'neutron', score: 'current' }
        );
        const result = controller.apply();
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        const group = result.group!;
        expect(group.members).toHaveLength(2);
        const [a, b] = group.members;
        expect(a.rows).toHaveLength(3);
        expect(b.rows).toHaveLength(3);
        expect(group.members.reduce((total, member) => total + member.rows.length, 0)).toBe(6);
        expect(a.rows[0].ratio).toEqual({ value: 0.9 });
        expect(a.rows[1].ratio).toEqual({ value: 1.2 });
        expect(a.rows[2].ratio).toEqual({ value: null, reason: 'zero-reference' });
        expect(b.rows[0].ratio).toEqual({ value: 1.1 });
        expect(b.rows[1].ratio).toEqual({ value: 0.8 });
        expect(b.rows[2].delta).toEqual({ value: 1 });
        expect(b.rows[2].ratio).toEqual({ value: null, reason: 'zero-reference' });
        expect(a.rows).not.toBe(b.rows);
        expect(a.rows[0]).not.toBe(b.rows[0]);
        expect(a.rows[2].ratio).not.toBe(b.rows[2].ratio);
        expect(group.members[0].calculation.values).toEqual([9, 6, 0]);
        expect(group.members[1].calculation.values).toEqual([11, 4, 1]);
    });

    it('keeps nonfinite-result and zero-reference masks independent across members', async () => {
        const referenceCsv = 'x,ref\n0,5e-324\n1,0\n2,10\n';
        const calcA = 'x,calc\n0,1\n1,0\n2,9\n';
        const calcB = 'x,calc\n0,0\n1,0\n2,11\n';
        const { controller } = makeController();
        await prepareReference(controller, referenceCsv, { kind: 'points', x: 0, y: 1 });
        const slotA = controller.getState().activeSlotId as string;
        await prepareCsvSlot(controller, slotA, calcA, 'a.csv');
        const slotB = controller.addCalculation().slotId as string;
        await prepareCsvSlot(controller, slotB, calcB, 'b.csv');
        const result = controller.apply();
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        const [a, b] = result.group!.members;
        expect(a.rows[0].relative).toEqual({ value: null, reason: 'nonfinite-result' });
        expect(a.rows[0].ratio).toEqual({ value: null, reason: 'nonfinite-result' });
        expect(b.rows[0].ratio).toEqual({ value: 0 });
        expect(a.rows[1].ratio).toEqual({ value: null, reason: 'zero-reference' });
        expect(b.rows[1].ratio).toEqual({ value: null, reason: 'zero-reference' });
        expect(a.rows[2].ratio).toEqual({ value: 0.9 });
        expect(b.rows[2].ratio).toEqual({ value: 1.1 });
    });

    it('rejects duplicate source+mapping including reference duplicates and duplicate calculations, while allowing distinct attributions and columns', async () => {
        const pins: Record<string, readonly number[]> = { 'pin-a': [3, 1, -3, 8e-7], 'pin-b': [3, 1, -3, 8e-7] };
        const resolver = baseResolver((ref) => (ref.kind === 'pin' ? pins[ref.pinId] : [3, 1, -3, 8e-7]));
        const { controller } = makeController({ resolver });
        await prepareReference(controller);
        const slot1 = controller.getState().activeSlotId as string;
        await prepareCsvSlot(controller, slot1, SYNTHETIC_POINT_CALCULATION_CSV, 'same-then.csv');
        const slot2 = controller.addCalculation().slotId as string;
        await prepareCsvSlot(controller, slot2, SYNTHETIC_POINT_CALCULATION_CSV, 'same-then-again.csv');
        let snapshot = controller.getSnapshot();
        const duplicate = snapshot.validationIssues.find((entry) => entry.code === 'identical-source');
        expect(duplicate).toBeDefined();
        expect(issueSlot(duplicate!)).toBe(slot2);
        expect(duplicate!.message).toContain('Calculation 1: same-then.csv');
        expect(duplicate!.message).toContain('Calculation 2: same-then-again.csv');
        expect(duplicate!.message).not.toContain(slot1);
        expect(duplicate!.message).not.toContain(slot2);
        let failed = controller.apply();
        expect(failed.ok).toBe(false);
        if (!failed.ok) {
            expect(failed.issues.some((entry) => entry.code === 'identical-source')).toBe(true);
        }
        expect(controller.getState().appliedGroup).toBeUndefined();

        // Duplicate of the reference itself.
        expect(controller.removeCalculation(slot2)).toBe(true);
        expect(await controller.chooseCsv('calculation', memoryFile('same-as-ref.csv', SYNTHETIC_POINT_REFERENCE_CSV), {}, slot1)).toBe(
            true
        );
        expect(controller.setMapping('calculation', { kind: 'points', x: 0, y: 1 }, slot1)).toBe(true);
        expect(controller.setMeaning('calculation', POINT_MEANING, slot1)).toBe(true);
        expect(controller.confirm('calculation', true, slot1)).toBe(true);
        snapshot = controller.getSnapshot();
        expect(snapshot.validationIssues.some((entry) => entry.code === 'identical-source')).toBe(true);
        failed = controller.apply();
        expect(failed.ok).toBe(false);

        // Same CSV with a genuinely distinct selected column and matching declared meaning is allowed.
        expect(
            await controller.chooseCsv('calculation', memoryFile('same-as-ref-col2.csv', SYNTHETIC_POINT_REFERENCE_CSV), {}, slot1)
        ).toBe(true);
        expect(controller.setMapping('calculation', { kind: 'points', x: 0, y: 2 }, slot1)).toBe(true);
        expect(controller.setMeaning('calculation', POINT_MEANING, slot1)).toBe(true);
        expect(controller.confirm('calculation', true, slot1)).toBe(true);
        expect(controller.getSnapshot().validationIssues.some((entry) => entry.code === 'identical-source')).toBe(false);
        const distinctColumn = controller.apply();
        expect(distinctColumn.ok).toBe(true);
        if (distinctColumn.ok) {
            expect(controller.setMeaningField('calculation', 'unit', 'A', slot1)).toBe(true);
            expect(controller.confirm('calculation', true, slot1)).toBe(true);
            const mismatch = controller.apply();
            expect(mismatch.ok).toBe(false);
            if (!mismatch.ok) {
                expect(mismatch.code).toBe('analysis');
                const unitIssue = mismatch.issues.find((entry) => entry.code === 'compare-unit-mismatch');
                expect(unitIssue).toBeDefined();
                expect(issueSlot(unitIssue!)).toBe(slot1);
                expect(issueField(unitIssue!)).toBe('unit');
                expect(mismatch.message).toContain('Calculation 1: same-as-ref-col2.csv');
                expect(mismatch.message).not.toContain(slot1);
            }
            expect(controller.getState().appliedGroup).toBe(distinctColumn.group);
        }

        // Distinct attributed pins with equal numeric values stay valid.
        expect(controller.clearCalculationSource(slot1)).toBe(true);
        expect(controller.selectCalculationRef(pinRef('pin-a'), { kind: 'single-chart' }, slot1)).toBe(true);
        expect(controller.setEvidence('calculation', 'synthetic', slot1)).toBe(true);
        expect(controller.confirm('calculation', true, slot1)).toBe(true);
        const slot3 = controller.addCalculation().slotId as string;
        expect(controller.selectCalculationRef(pinRef('pin-b'), { kind: 'single-chart' }, slot3)).toBe(true);
        expect(controller.setEvidence('calculation', 'synthetic', slot3)).toBe(true);
        expect(controller.confirm('calculation', true, slot3)).toBe(true);
        expect(controller.getSnapshot().validationIssues.some((entry) => entry.code === 'identical-source')).toBe(false);
        const attributed = controller.apply();
        expect(attributed.ok).toBe(true);
        if (attributed.ok) {
            expect(attributed.group?.members).toHaveLength(2);
            expect(attributed.group?.members[0].calculation.values).toEqual(attributed.group?.members[1].calculation.values);
        }
    });

    it('normalizes typed notebook column ids when rejecting duplicate pin mappings', async () => {
        const resolver = baseResolver((ref) => (ref.kind === 'pin' ? [3, 1, -3, 8e-7] : undefined));
        const { controller } = makeController({ resolver });
        await prepareReference(controller);
        const slot1 = controller.getState().activeSlotId as string;
        expect(controller.selectCalculationRef(pinRef('pin-x'), { kind: 'table', xId: 'col-x', yId: 'col-y' }, slot1)).toBe(true);
        expect(controller.setEvidence('calculation', 'synthetic', slot1)).toBe(true);
        expect(controller.confirm('calculation', true, slot1)).toBe(true);
        const slot2 = controller.addCalculation().slotId as string;
        expect(controller.selectCalculationRef(pinRef('pin-x'), { kind: 'table', xId: ' col-x ', yId: 'col-y' }, slot2)).toBe(true);
        expect(controller.setEvidence('calculation', 'synthetic', slot2)).toBe(true);
        expect(controller.confirm('calculation', true, slot2)).toBe(true);
        const duplicate = controller.getSnapshot().validationIssues.find((entry) => entry.code === 'identical-source');
        expect(duplicate).toBeDefined();
        expect(duplicate?.message).toContain('Calculation 1: Frozen pin');
        expect(duplicate?.message).toContain('Calculation 2: Frozen pin');
        expect(duplicate?.message).not.toContain(slot1);
        expect(duplicate?.message).not.toContain(slot2);
        expect(controller.apply().ok).toBe(false);
    });

    it('refuses an invalid third member without publishing a partial group and names slot, field and row', async () => {
        const { controller } = makeController();
        await prepareReference(controller);
        const slot1 = controller.getState().activeSlotId as string;
        await prepareCsvSlot(controller, slot1, SYNTHETIC_POINT_CALCULATION_CSV, 'calc-one.csv');
        const slot2 = controller.addCalculation().slotId as string;
        await prepareCsvSlot(controller, slot2, POINT_CALC_ALT_CSV, 'calc-two.csv');
        const first = controller.apply();
        expect(first.ok).toBe(true);
        if (!first.ok) {
            return;
        }
        const firstGroup = controller.getState().appliedGroup!;
        const firstApplied = controller.getState().applied;
        const slot3 = controller.addCalculation().slotId as string;
        await prepareCsvSlot(controller, slot3, 'x_s,calc_V\n0,3\n1,1\n2,-3\n4,8e-7\n', 'calc-three.csv');
        const failed = controller.apply();
        expect(failed.ok).toBe(false);
        if (failed.ok) {
            return;
        }
        expect(failed.code).toBe('analysis');
        expect(failed.message).toContain('Calculation 3: calc-three.csv');
        expect(failed.message).toContain('x');
        expect(failed.message).toContain('row 4');
        expect(failed.message).not.toContain(slot3);
        const compareIssue = failed.issues.find((entry) => entry.code === 'compare-x-mismatch');
        expect(compareIssue).toBeDefined();
        expect(issueSlot(compareIssue!)).toBe(slot3);
        expect(issueField(compareIssue!)).toBe('x');
        expect(compareIssue?.row).toBe(4);
        expect(controller.getState().appliedGroup).toBe(firstGroup);
        expect(controller.getState().applied).toBe(firstApplied);
        expect(controller.getState().revision).toBe(1);
        expect(controller.getState().draft.calculation.source.label).toBe('calc-three.csv');
    });
});

describe('Slot lifecycle, pending reads and reorder', () => {
    it('suppresses a removed slot pending read even after a new slot occupies its position', async () => {
        const { controller } = makeController();
        const first = controller.getState().activeSlotId as string;
        const second = controller.addCalculation().slotId as string;
        const third = controller.addCalculation().slotId as string;
        const pending = pendingFile('late.csv', SYNTHETIC_POINT_CALCULATION_CSV);
        const read = controller.chooseCsv('calculation', pending.file, {}, second);
        expect(controller.getSnapshot().slotPending[second]).toBe(true);
        expect(controller.removeCalculation(second)).toBe(true);
        const recreated = controller.addCalculation();
        expect(recreated.ok).toBe(true);
        expect(recreated.slotId).not.toBe(second);
        expect(controller.getCalculationSlots().map((slot) => slot.slotId)).toEqual([first, third, recreated.slotId]);
        pending.release();
        expect(await read).toBe(false);
        expect(controller.getSnapshot().slotPending[second]).toBeUndefined();
        expect(controller.getSnapshot().slotPending[recreated.slotId as string]).toBe(false);
        const recreatedSlot = controller.getCalculationSlots().find((slot) => slot.slotId === recreated.slotId);
        expect(recreatedSlot?.draft.source.kind).toBe('');
        expect(recreatedSlot?.draft.parsed).toBeUndefined();
    });

    it('reorders calculations while preserving slot ids, drafts, pending tickets and the read result', async () => {
        const { controller } = makeController();
        const first = controller.getState().activeSlotId as string;
        await prepareReference(controller);
        const second = controller.addCalculation().slotId as string;
        const third = controller.addCalculation().slotId as string;
        await prepareCsvSlot(controller, first, SYNTHETIC_POINT_CALCULATION_CSV, 'calc-one.csv');
        const pending = pendingFile('pending-two.csv', POINT_CALC_ALT_CSV);
        const read = controller.chooseCsv('calculation', pending.file, {}, second);
        expect(controller.getSnapshot().slotPending[second]).toBe(true);
        expect(controller.reorderCalculations([second, third, first])).toBe(true);
        expect(controller.getCalculationSlots().map((slot) => slot.slotId)).toEqual([second, third, first]);
        expect(controller.getSnapshot().slotPending[second]).toBe(true);
        expect(controller.getSnapshot().slotPending[first]).toBe(false);
        expect(controller.getCalculationSlots().find((slot) => slot.slotId === first)?.draft.source.label).toBe('calc-one.csv');
        expect(controller.reorderCalculations([second, second])).toBe(false);
        expect(controller.reorderCalculations([second, first])).toBe(false);
        expect(controller.reorderCalculations([second, third, 'unknown'])).toBe(false);
        pending.release();
        expect(await read).toBe(true);
        expect(controller.getCalculationSlots().find((slot) => slot.slotId === second)?.draft.source.label).toBe('pending-two.csv');
        expect(controller.setActiveCalculation(first)).toBe(true);
        expect(controller.getState().activeSlotId).toBe(first);
        expect(controller.getState().draft.calculation.source.label).toBe('calc-one.csv');
        expect(controller.setActiveCalculation('missing')).toBe(false);
    });

    it('cancels all slot pending reads on clear, trust loss, workspace change and dispose', async () => {
        const boundaries = ['clear', 'trust', 'workspace', 'dispose'] as const;
        for (const boundary of boundaries) {
            const { controller, trust, workspace } = makeController();
            const first = controller.getState().activeSlotId as string;
            const second = controller.addCalculation().slotId as string;
            const p1 = pendingFile('slot1.csv', SYNTHETIC_POINT_CALCULATION_CSV);
            const p2 = pendingFile('slot2.csv', POINT_CALC_ALT_CSV);
            const r1 = controller.chooseCsv('calculation', p1.file, {}, first);
            const r2 = controller.chooseCsv('calculation', p2.file, {}, second);
            expect(controller.getSnapshot().pending.calculation).toBe(true);
            expect(controller.getSnapshot().slotPending[first]).toBe(true);
            expect(controller.getSnapshot().slotPending[second]).toBe(true);
            const epochBefore = controller.getState().epoch;
            if (boundary === 'clear') {
                controller.clearReference();
            } else if (boundary === 'trust') {
                trust.value = false;
                controller.invalidateTrust();
            } else if (boundary === 'workspace') {
                workspace.id = 'workspace-b';
                controller.getSnapshot();
            } else {
                controller.dispose();
            }
            expect(controller.getState().epoch).toBe(epochBefore + 1);
            expect(controller.getState().pendingReadIds).toEqual([]);
            expect(controller.getSnapshot().pending.calculation).toBe(false);
            expect(controller.getSnapshot().slotPending[first]).toBeUndefined();
            expect(controller.getSnapshot().slotPending[second]).toBeUndefined();
            expect(controller.getCalculationSlots()).toHaveLength(1);
            expect(controller.getCalculationSlots()[0].slotId).not.toBe(first);
            expect(controller.getState().comparisonDraft?.calculations[0].slotId).toBe(controller.getCalculationSlots()[0].slotId);
            expect(controller.getState().appliedGroup).toBeUndefined();
            p1.release();
            p2.release();
            expect(await r1).toBe(false);
            expect(await r2).toBe(false);
            const slotAfter = controller.getCalculationSlots()[0];
            expect(slotAfter.draft.source.kind).toBe('');
            expect(slotAfter.draft.parsed).toBeUndefined();
            expect(slotAfter.pending).toBe(false);
        }
    });
});

describe('Applied snapshots, revert and slot invalidation', () => {
    it('deep-freezes the applied group, projects legacy pairs and reverts the full group draft', async () => {
        const { controller } = makeController();
        await prepareReference(controller);
        const slot1 = controller.getState().activeSlotId as string;
        await prepareCsvSlot(controller, slot1, SYNTHETIC_POINT_CALCULATION_CSV, 'calc-one.csv');
        const slot2 = controller.addCalculation().slotId as string;
        await prepareCsvSlot(controller, slot2, POINT_CALC_ALT_CSV, 'calc-two.csv');
        const result = controller.apply();
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        const group = result.group!;
        assertFrozenTree(group);
        expect(Object.isFrozen(group.members)).toBe(true);
        expect(Object.isFrozen(group.members[0].calculation)).toBe(true);
        expect(Object.isFrozen(group.members[0].rows)).toBe(true);
        expect(Object.isFrozen(group.members[0].rows[0])).toBe(true);
        expect(Object.isFrozen(group.referenceMapping)).toBe(true);
        const pair1 = pairAt(group, slot1);
        const pair2 = pairAt(group, slot2);
        expect(pair1).toBeDefined();
        expect(pair2).toBeDefined();
        expect(pair1?.calculation).toBe(group.members[0].calculation);
        expect(pair2?.calculation).toBe(group.members[1].calculation);
        expect(pair1?.mappingSummary).toEqual([...group.referenceMapping, ...group.members[0].mapping]);
        expect(pair1?.mappingSummary).toHaveLength(2);
        expect(pair1?.transformations).toEqual({
            reference: group.referenceTransformations,
            calculation: group.members[0].transformations
        });
        expect(pair1?.draftFingerprint).toBe(group.draftFingerprint);
        expect(pairAt(group, 'missing-slot')).toBeUndefined();
        const state = controller.getState();
        expect(state.applied?.calculation).toBe(group.members[1].calculation);
        expect(state.appliedGroup).toBe(group);
        expect(computeComparisonDraftFingerprint(state.comparisonDraft!)).toBe(group.draftFingerprint);
        expect(controller.getSnapshot().diverged).toBe(false);

        expect(controller.setTransformations('calculation', 'scaled ×2', slot1)).toBe(true);
        expect(controller.reorderCalculations([slot2, slot1])).toBe(true);
        expect(controller.getSnapshot().diverged).toBe(true);
        expect(computeComparisonDraftFingerprint(controller.getState().comparisonDraft!)).not.toBe(group.draftFingerprint);

        const pending = pendingFile('late-after-apply.csv', SYNTHETIC_POINT_CALCULATION_CSV);
        const read = controller.chooseCsv('calculation', pending.file, {}, slot1);
        expect(controller.getSnapshot().slotPending[slot1]).toBe(true);
        expect(controller.revert()).toBe(true);
        expect(controller.getSnapshot().diverged).toBe(false);
        const restored = controller.getState();
        expect(restored.appliedGroup).toBe(group);
        expect(restored.applied).toBe(result.applied);
        expect(restored.activeSlotId).toBe(slot2);
        expect(restored.comparisonDraft?.calculations.map((candidate) => candidate.slotId)).toEqual([slot1, slot2]);
        const restoredSide1 = restored.comparisonDraft?.calculations[0].side as SideDraft;
        expect(restoredSide1.transformations).toBe('');
        expect(restoredSide1.source.label).toBe('calc-one.csv');
        expect(computeComparisonDraftFingerprint(restored.comparisonDraft!)).toBe(group.draftFingerprint);
        expect(computeDraftFingerprint(restored.draft)).toBe(
            computeDraftFingerprint({ reference: restored.draft.reference, calculation: restored.draft.calculation })
        );
        expect(controller.getSnapshot().pending.calculation).toBe(false);
        pending.release();
        expect(await read).toBe(false);
        expect(controller.getState().comparisonDraft?.calculations.find((candidate) => candidate.slotId === slot2)?.side.source.label).toBe(
            'calc-two.csv'
        );
    });

    it('retains the frozen applied group while invalidating only a removed pin slot', async () => {
        const pins: Record<string, readonly number[]> = { 'pin-1': [3, 1, -3, 8e-7] };
        const resolver = baseResolver((ref) => (ref.kind === 'pin' ? pins[ref.pinId] : undefined));
        const { controller } = makeController({ resolver });
        await prepareReference(controller);
        const csvSlot = controller.getState().activeSlotId as string;
        await prepareCsvSlot(controller, csvSlot, SYNTHETIC_POINT_CALCULATION_CSV, 'csv-slot.csv');
        const pinSlot = controller.addCalculation().slotId as string;
        expect(controller.selectCalculationRef(pinRef('pin-1'), { kind: 'single-chart' }, pinSlot)).toBe(true);
        expect(controller.setEvidence('calculation', 'synthetic', pinSlot)).toBe(true);
        expect(controller.confirm('calculation', true, pinSlot)).toBe(true);
        const applied = controller.apply();
        expect(applied.ok).toBe(true);
        if (!applied.ok) {
            return;
        }
        const group = applied.group!;
        const appliedLegacy = applied.applied;
        const csvDraftBefore = controller.getCalculationSlots().find((slot) => slot.slotId === csvSlot)?.draft;
        delete pins['pin-1'];
        expect(controller.refreshAvailability()).toBe(false);
        const snapshot = controller.getSnapshot();
        expect(snapshot.session.appliedGroup).toBe(group);
        expect(snapshot.session.applied).toBe(appliedLegacy);
        expect(snapshot.session.appliedGroup?.members[1].calculation.values).toEqual([3, 1, -3, 8e-7]);
        expect(snapshot.diverged).toBe(true);
        expect(snapshot.session.notice).toMatch(/frozen snapshot/i);
        const slots = controller.getCalculationSlots();
        expect(slots[1].slotId).toBe(pinSlot);
        expect(slots[1].draft.source.kind).toBe('');
        expect(slots[1].draft.sourceRef).toBeUndefined();
        expect(slots[0].draft.source).toEqual(csvDraftBefore?.source);
        expect(slots[0].draft.source.label).toBe('csv-slot.csv');
        expect(slots[0].draft.confirmed).toBe(true);
        expect(snapshot.slotIssues[pinSlot]?.length).toBeGreaterThan(0);
        expect(issueSlot(snapshot.session.issues[0])).toBe(pinSlot);
        expect(controller.apply().ok).toBe(false);
        expect(controller.getState().appliedGroup).toBe(group);
    });

    it('invalidates only the changed output slot on refresh and preserves other output slots', async () => {
        let output1Y = [3, 1, -3, 8e-7];
        const resolver: ResolveCalculation = (ref) => {
            if (ref.kind !== 'output') {
                return { ok: false, issues: [{ code: 'unexpected', message: 'output only' }], omitted: 0 };
            }
            const y = ref.outputId === 'out-1' ? output1Y : [2.5, 0.5, -3.5, 5e-7];
            return {
                ok: true,
                value: {
                    label: ref.outputId === 'out-1' ? 'Output one' : 'Output two',
                    run: 'Run 1',
                    x: [0, 1, 2, 3],
                    y: [...y],
                    hints: POINT_HINTS
                }
            };
        };
        const { controller } = makeController({ resolver });
        await prepareReference(controller);
        const slot1 = controller.getState().activeSlotId as string;
        expect(controller.selectCalculationRef(pointOutputRef('out-1'), { kind: 'single-chart' }, slot1)).toBe(true);
        expect(controller.setEvidence('calculation', 'simulation', slot1)).toBe(true);
        expect(controller.confirm('calculation', true, slot1)).toBe(true);
        const slot2 = controller.addCalculation().slotId as string;
        expect(controller.selectCalculationRef(pointOutputRef('out-2', 'payload-2'), { kind: 'single-chart' }, slot2)).toBe(true);
        expect(controller.setEvidence('calculation', 'simulation', slot2)).toBe(true);
        expect(controller.confirm('calculation', true, slot2)).toBe(true);
        const applied = controller.apply();
        expect(applied.ok).toBe(true);
        if (!applied.ok) {
            return;
        }
        const group = applied.group!;
        const slot2Before = controller.getCalculationSlots().find((slot) => slot.slotId === slot2)?.draft;
        output1Y = [4, 1, -3, 8e-7];
        expect(controller.refreshAvailability()).toBe(false);
        const snapshot = controller.getSnapshot();
        expect(snapshot.session.appliedGroup).toBe(group);
        const slots = controller.getCalculationSlots();
        expect(slots[0].slotId).toBe(slot1);
        expect(slots[0].draft.source.kind).toBe('');
        expect(slots[0].draft.sourceRef).toBeUndefined();
        expect(slots[1].slotId).toBe(slot2);
        expect(slots[1].draft.source.kind).toBe('output');
        expect(slots[1].draft.sourceRef).toEqual(slot2Before?.sourceRef);
        expect(slots[1].draft.confirmed).toBe(true);
        expect(snapshot.session.issues).toHaveLength(1);
        expect(issueSlot(snapshot.session.issues[0])).toBe(slot1);
        expect(snapshot.session.issues[0].code).toBe('stale-output');
        expect(controller.getState().appliedGroup).toBe(group);
    });
});

describe('Plot view validation and events', () => {
    it('defaults to linear/all-visible, validates shapes and sources, keeps invalid views and emits on valid change', async () => {
        const { controller } = makeController();
        const localSlot = controller.getState().activeSlotId as string;
        const defaultView = controller.getPlotView();
        expect(defaultView).toEqual({
            metric: 'delta',
            x: { kind: 'linear' },
            overlay: { kind: 'linear' },
            derived: { kind: 'linear' },
            activeId: localSlot,
            visibleIds: [localSlot],
            uncertaintyIds: []
        });
        expect(controller.getState().view).toEqual(defaultView);
        const listener = vi.fn();
        controller.subscribe(listener);
        const validFirst: PlotView = {
            ...defaultView,
            metric: 'ratio',
            x: { kind: 'symlog', constant: 1e-3 },
            overlay: { kind: 'log10' },
            derived: { kind: 'linear' }
        };
        expect(controller.setPlotView(validFirst)).toEqual({ ok: true });
        expect(controller.getPlotView()).toEqual(validFirst);
        expect(controller.getState().activeMetric).toBe('ratio');
        expect(listener).toHaveBeenCalledTimes(1);
        const validViewRef = controller.getState().view;
        expect(controller.getState().view).toBe(validViewRef);

        const invalidViews: Array<{ readonly view: PlotView; readonly pattern: RegExp }> = [
            { view: { ...validFirst, metric: 'bad' as never }, pattern: /metric/i },
            { view: { ...validFirst, activeId: 'unknown' }, pattern: /active/i },
            { view: { ...validFirst, visibleIds: [] }, pattern: /at least one/i },
            { view: { ...validFirst, visibleIds: ['unknown'] }, pattern: /visible/i },
            { view: { ...validFirst, x: { kind: 'symlog', constant: 0 } }, pattern: /positive finite/i },
            { view: { ...validFirst, overlay: { kind: 'symlog', constant: Number.NaN } }, pattern: /positive finite/i },
            { view: { ...validFirst, derived: { kind: 'log' as never } }, pattern: /linear, log10 or symlog/i },
            { view: { ...validFirst, uncertaintyIds: ['reference'] }, pattern: /absolute standard uncertainty/i }
        ];
        for (const entry of invalidViews) {
            const result = controller.setPlotView(entry.view);
            expect(result.ok, entry.pattern.source).toBe(false);
            expect(result.message, entry.pattern.source).toMatch(entry.pattern);
            expect(controller.getState().view).toBe(validViewRef);
        }
        expect(listener).toHaveBeenCalledTimes(1);

        await prepareReference(
            controller,
            SYNTHETIC_POINT_REFERENCE_CSV,
            { kind: 'points', x: 0, y: 1, u: 2 },
            { ...POINT_MEANING, uncertaintyMeaning: 'absolute-standard' }
        );
        const slot1 = controller.getState().activeSlotId as string;
        await prepareCsvSlot(
            controller,
            slot1,
            'x_s,calc_V,u_calc\n0,3,0.1\n1,1,0.1\n2,-3,0.1\n3,8e-7,1e-8\n',
            'calc-with-u.csv',
            { kind: 'points', x: 0, y: 1 },
            { ...POINT_MEANING, uncertaintyMeaning: '' }
        );
        // Reference now has a supplied uncertainty column; calculation does not until mapped.
        expect(controller.setPlotView({ ...controller.getPlotView(), uncertaintyIds: ['reference'] }).ok).toBe(true);
        expect(controller.setPlotView({ ...controller.getPlotView(), uncertaintyIds: [slot1] }).ok).toBe(false);
        expect(controller.setMappingField('calculation', 'u', 2, slot1)).toBe(true);
        expect(controller.setMeaningField('calculation', 'uncertaintyMeaning', 'absolute-standard', slot1)).toBe(true);
        expect(controller.confirm('calculation', true, slot1)).toBe(true);
        expect(controller.setPlotView({ ...controller.getPlotView(), uncertaintyIds: [slot1, 'reference'] }).ok).toBe(true);
        const slot2 = controller.addCalculation().slotId as string;
        const secondSlot = slot2;
        const viewWithSlot2: PlotView = {
            ...controller.getPlotView(),
            activeId: secondSlot,
            visibleIds: [slot1, secondSlot],
            uncertaintyIds: ['reference']
        };
        const emitBefore = listener.mock.calls.length;
        expect(controller.setPlotView(viewWithSlot2)).toEqual({ ok: true });
        expect(listener.mock.calls.length).toBe(emitBefore + 1);
        expect(controller.getState().activeSlotId).toBe(secondSlot);
        expect(controller.getState().view?.activeId).toBe(secondSlot);
        expect(controller.setPlotView({ ...viewWithSlot2, visibleIds: [secondSlot] }).ok).toBe(true);
        expect(controller.setPlotView({ ...viewWithSlot2, visibleIds: [] }).ok).toBe(false);
        expect(controller.setPlotView({ ...viewWithSlot2, activeId: 'unknown' }).ok).toBe(false);
    });
});

describe('View invariants, frozen applied controls and slot details', () => {
    it('keeps the view active in visible after removing the active calculation and when applying edited drafts', async () => {
        const { controller } = makeController();
        await prepareReference(controller);
        const slot1 = controller.getState().activeSlotId as string;
        await prepareCsvSlot(controller, slot1, SYNTHETIC_POINT_CALCULATION_CSV, 'calc-one.csv');
        const slot2 = controller.addCalculation().slotId as string;
        await prepareCsvSlot(controller, slot2, POINT_CALC_ALT_CSV, 'calc-two.csv');
        const slot3 = controller.addCalculation().slotId as string;
        await prepareCsvSlot(controller, slot3, 'x_s,calc_V\n0,4\n1,2\n2,-2\n3,6e-7\n', 'calc-three.csv');
        expect(controller.setPlotView({ ...controller.getPlotView(), activeId: slot2, visibleIds: [slot1, slot2] })).toEqual({
            ok: true
        });
        expect(controller.removeCalculation(slot2)).toBe(true);
        let snapshot = controller.getSnapshot();
        expect(snapshot.slotIds).toEqual([slot1, slot3]);
        expect(snapshot.activeSlotId).toBe(slot3);
        expect(snapshot.view.activeId).toBe(snapshot.activeSlotId);
        expect(snapshot.view.visibleIds).toEqual([slot1, slot3]);
        expect(snapshot.view.visibleIds).toContain(snapshot.view.activeId);
        expect(snapshot.view.visibleIds.every((id) => snapshot.slotIds.includes(id))).toBe(true);

        // Removing the active calculation when other visible slots remain also stays valid.
        expect(controller.setActiveCalculation(slot1)).toBe(true);
        expect(controller.removeCalculation(slot1)).toBe(true);
        snapshot = controller.getSnapshot();
        expect(snapshot.slotIds).toEqual([slot3]);
        expect(snapshot.activeSlotId).toBe(slot3);
        expect(snapshot.view.activeId).toBe(slot3);
        expect(snapshot.view.visibleIds).toEqual([slot3]);

        // Applying after editing the applied group drops removed IDs and keeps a valid active/visible set.
        await prepareCsvSlot(controller, slot3, 'x_s,calc_V\n0,4\n1,2\n2,-2\n3,6e-7\n', 'calc-three.csv');
        const applied = controller.apply();
        expect(applied.ok).toBe(true);
        if (!applied.ok) {
            return;
        }
        expect(applied.group?.members.map((member) => member.slotId)).toEqual([slot3]);
        snapshot = controller.getSnapshot();
        expect(snapshot.appliedGroup?.members.map((member) => member.slotId)).toEqual([slot3]);
        expect(snapshot.view.activeId).toBe(slot3);
        expect(snapshot.view.visibleIds).toEqual([slot3]);
        expect(snapshot.view.activeId).toBe(snapshot.activeSlotId);
    });

    it('adds new calculation members active and visible by default and preserves applied view controls after draft removal', async () => {
        const { controller } = makeController();
        await prepareReference(controller);
        const slot1 = controller.getState().activeSlotId as string;
        await prepareCsvSlot(controller, slot1, SYNTHETIC_POINT_CALCULATION_CSV, 'calc-one.csv');
        const firstApply = controller.apply();
        expect(firstApply.ok).toBe(true);
        if (!firstApply.ok) {
            return;
        }
        const slot2 = controller.addCalculation().slotId as string;
        expect(controller.getSnapshot().activeSlotId).toBe(slot2);
        expect(controller.getSnapshot().view.activeId).toBe(slot2);
        expect(controller.getSnapshot().view.visibleIds).toContain(slot2);
        const slot2Csv = 'x_s,calc_V,calc_u\n0,2.5,0.1\n1,0.5,0.2\n2,-3.5,0.3\n3,5e-7,1e-8\n';
        await prepareCsvSlot(
            controller,
            slot2,
            slot2Csv,
            'calc-two.csv',
            { kind: 'points', x: 0, y: 1, u: 2 },
            { ...POINT_MEANING, uncertaintyMeaning: 'absolute-standard' }
        );
        expect(controller.getSnapshot().activeSlotId).toBe(slot2);
        expect(controller.getSnapshot().view.activeId).toBe(slot2);
        expect(controller.getSnapshot().view.visibleIds).toContain(slot2);
        const secondApply = controller.apply();
        expect(secondApply.ok).toBe(true);
        if (!secondApply.ok) {
            return;
        }
        let snapshot = controller.getSnapshot();
        expect(secondApply.group?.members.map((member) => member.slotId)).toEqual([slot1, slot2]);
        expect(snapshot.activeSlotId).toBe(slot2);
        expect(snapshot.view.activeId).toBe(slot2);
        expect(snapshot.view.visibleIds).toContain(slot2);
        expect(snapshot.view.visibleIds.every((id) => snapshot.slotIds.includes(id))).toBe(true);

        // Draft removal keeps the frozen applied view intact while applied-only controls remain valid.
        expect(controller.removeCalculation(slot2)).toBe(true);
        snapshot = controller.getSnapshot();
        expect(snapshot.slotIds).toEqual([slot1]);
        expect(snapshot.activeSlotId).toBe(slot1);
        expect(snapshot.view.activeId).toBe(slot2);
        expect(snapshot.view.visibleIds).toEqual([slot1, slot2]);
        expect(snapshot.session.appliedGroup?.members.map((member) => member.slotId)).toEqual([slot1, slot2]);
        const hiddenView: PlotView = { ...snapshot.view, activeId: slot1, visibleIds: [slot1], uncertaintyIds: [] };
        expect(controller.setPlotView(hiddenView)).toEqual({ ok: true });
        const shownView: PlotView = { ...hiddenView, activeId: slot2, visibleIds: [slot1, slot2] };
        expect(controller.setPlotView(shownView)).toEqual({ ok: true });
        snapshot = controller.getSnapshot();
        expect(snapshot.activeSlotId).toBe(slot1);
        expect(snapshot.view.activeId).toBe(slot2);
        expect(snapshot.view.visibleIds).toEqual([slot1, slot2]);
        const withBars: PlotView = { ...shownView, uncertaintyIds: [slot2] };
        expect(controller.setPlotView(withBars)).toEqual({ ok: true });
        snapshot = controller.getSnapshot();
        expect(snapshot.activeSlotId).toBe(slot1);
        expect(snapshot.view.uncertaintyIds).toEqual([slot2]);
        expect(snapshot.view.activeId).toBe(slot2);
        const narrowed = controller.apply();
        expect(narrowed.ok).toBe(true);
        if (narrowed.ok) {
            expect(narrowed.group?.members.map((member) => member.slotId)).toEqual([slot1]);
            snapshot = controller.getSnapshot();
            expect(snapshot.view.activeId).toBe(slot1);
            expect(snapshot.view.visibleIds).toEqual([slot1]);
            expect(snapshot.view.uncertaintyIds).toEqual([]);
            expect(snapshot.view.visibleIds).not.toContain(slot2);
        }
    });

    it('preserves draft-only active card, visibility and uncertainty across applied-figure view updates', async () => {
        const { controller } = makeController();
        await prepareReference(controller);
        const slot1 = controller.getState().activeSlotId as string;
        await prepareCsvSlot(controller, slot1, SYNTHETIC_POINT_CALCULATION_CSV, 'calc-one.csv');
        const firstApply = controller.apply();
        expect(firstApply.ok).toBe(true);
        if (!firstApply.ok || !firstApply.group) {
            return;
        }
        const slot2 = controller.addCalculation().slotId as string;
        await prepareCsvSlot(
            controller,
            slot2,
            'x_s,calc_V,u_V\n0,2.5,0.1\n1,0.5,0.2\n2,-3.5,0.3\n3,5e-7,1e-8\n',
            'calc-two.csv',
            { kind: 'points', x: 0, y: 1, u: 2 },
            { ...POINT_MEANING, uncertaintyMeaning: 'absolute-standard' }
        );
        const withDraftBar: PlotView = {
            ...controller.getPlotView(),
            activeId: slot2,
            visibleIds: [slot1, slot2],
            uncertaintyIds: [slot2]
        };
        expect(controller.setPlotView(withDraftBar)).toEqual({ ok: true });
        const before = controller.getPlotView();
        const display: PlotView = { ...before, activeId: slot1, visibleIds: [slot1], uncertaintyIds: [] };
        const scaleUpdate: PlotView = { ...display, x: { kind: 'symlog', constant: 2 } };
        const merged = mergeAppliedFigureView(before, scaleUpdate, display, slot2, [slot1, slot2], firstApply.group);
        expect(merged.activeId).toBe(slot2);
        expect(merged.visibleIds).toEqual([slot1, slot2]);
        expect(merged.uncertaintyIds).toEqual([slot2]);
        expect(merged.x).toEqual({ kind: 'symlog', constant: 2 });

        expect(controller.setPlotView(scaleUpdate)).toEqual({ ok: true });
        const snapshot = controller.getSnapshot();
        expect(snapshot.activeSlotId).toBe(slot2);
        expect(snapshot.view.activeId).toBe(slot1);
        expect(snapshot.view.visibleIds).toEqual([slot1, slot2]);
        expect(snapshot.view.uncertaintyIds).toEqual([slot2]);
        expect(snapshot.view.x).toEqual({ kind: 'symlog', constant: 2 });
        expect(snapshot.slotDetails[slot2].mappingInputs).toEqual({ kind: 'points', x: 0, y: 1, u: 2 });
    });

    it('exposes isolated per-slot preview, constraints, hints and partial mapping inputs', async () => {
        const resolver: ResolveCalculation = (ref) => {
            if (ref.kind !== 'pin') {
                return {
                    ok: false,
                    issues: [{ code: 'pin-expected', message: 'Only pins expected.' }],
                    omitted: 0
                };
            }
            if (ref.pinId === 'pin-2') {
                return {
                    ok: true,
                    value: {
                        label: 'Second pin',
                        run: 'Run 2',
                        x: [0, 1, 2, 3],
                        y: [3, 1, -3, 8e-7],
                        u: [0.3, 0.1, 0.3, 1e-8],
                        hints: {
                            ...POINT_HINTS,
                            quantity: 'Leakage spectrum',
                            unit: 'A',
                            uncertaintyMeaning: 'absolute-standard'
                        },
                        constraints: {
                            quantity: 'Leakage spectrum',
                            unit: 'A',
                            sampling: 'point',
                            uncertaintyMeaning: 'absolute-standard'
                        }
                    }
                };
            }
            return {
                ok: true,
                value: {
                    label: 'First pin',
                    run: 'Run 1',
                    x: [0, 1, 2, 3],
                    y: [3, 1, -3, 8e-7],
                    hints: { ...POINT_HINTS, quantity: 'Suggested quantity' },
                    constraints: { quantity: 'Signal', unit: 'V', sampling: 'point' }
                }
            };
        };
        const { controller } = makeController({ resolver });
        await prepareReference(controller);
        const slot1 = controller.getState().activeSlotId as string;
        expect(controller.selectCalculationRef(pinRef('pin-1'), { kind: 'single-chart' }, slot1)).toBe(true);
        expect(controller.setEvidence('calculation', 'synthetic', slot1)).toBe(true);
        expect(controller.confirm('calculation', true, slot1)).toBe(true);
        const slot2 = controller.addCalculation().slotId as string;
        expect(controller.selectCalculationRef(pinRef('pin-2'), { kind: 'single-chart' }, slot2)).toBe(true);
        expect(controller.setEvidence('calculation', 'synthetic', slot2)).toBe(true);
        expect(controller.confirm('calculation', true, slot2)).toBe(true);
        expect(controller.setActiveCalculation(slot1)).toBe(true);
        let snapshot = controller.getSnapshot();
        expect(Object.isFrozen(snapshot.slotDetails)).toBe(true);
        const detail1 = snapshot.slotDetails[slot1];
        const detail2 = snapshot.slotDetails[slot2];
        expect(detail1).toBeDefined();
        expect(detail2).toBeDefined();
        expect(Object.isFrozen(detail1)).toBe(true);
        expect(Object.isFrozen(detail1.constraints)).toBe(true);
        expect(Object.isFrozen(detail1.hintsConflicts)).toBe(true);
        expect(Object.isFrozen(detail1.mappingInputs)).toBe(true);
        expect(Object.isFrozen(detail1.preview)).toBe(true);
        expect(detail1.preview?.label).toBe('First pin');
        expect(detail1.preview?.u).toBeUndefined();
        expect(detail1.preview?.hints).toMatchObject({ quantity: 'Suggested quantity' });
        expect(detail1.constraints).toMatchObject({ quantity: 'Signal', unit: 'V', sampling: 'point' });
        expect(detail1.hintsConflicts).toContain('quantity');
        expect(detail1.mappingInputs).toEqual({ kind: 'points' });
        expect(detail2.preview?.label).toBe('Second pin');
        expect(detail2.preview?.u).toEqual([0.3, 0.1, 0.3, 1e-8]);
        expect(detail2.constraints).toMatchObject({ quantity: 'Leakage spectrum', unit: 'A', uncertaintyMeaning: 'absolute-standard' });
        expect(detail2.hintsConflicts).toEqual([]);
        expect(detail2.mappingInputs).toEqual({ kind: 'points' });
        // Legacy active projection still follows the active card while slotDetails stays per slot.
        expect(snapshot.calculationPreview?.label).toBe('First pin');
        expect(snapshot.calculationConstraints).toMatchObject({ quantity: 'Signal' });
        expect(snapshot.hintsConflicts).toContain('quantity');
        expect(controller.setActiveCalculation(slot2)).toBe(true);
        snapshot = controller.getSnapshot();
        expect(snapshot.calculationPreview?.label).toBe('Second pin');
        expect(snapshot.calculationConstraints).toMatchObject({ quantity: 'Leakage spectrum' });
        expect(snapshot.hintsConflicts).toEqual([]);
        expect(snapshot.slotDetails[slot1].preview?.label).toBe('First pin');
        expect(snapshot.slotDetails[slot1].constraints).toMatchObject({ quantity: 'Signal' });
        expect(snapshot.slotDetails[slot1].hintsConflicts).toContain('quantity');
        expect(snapshot.slotDetails[slot2].preview?.u).toEqual([0.3, 0.1, 0.3, 1e-8]);

        // Partial bins mapping state stays with its own card across focus switches.
        const slot3 = controller.addCalculation().slotId as string;
        expect(await controller.chooseCsv('calculation', memoryFile('partial-bins.csv', SYNTHETIC_BINS_REFERENCE_CSV), {}, slot3)).toBe(
            true
        );
        expect(controller.setGridKind('calculation', 'bins', slot3)).toBe(true);
        expect(controller.setMappingField('calculation', 'low', 0, slot3)).toBe(true);
        expect(controller.setMappingField('calculation', 'high', 1, slot3)).toBe(true);
        expect(controller.setActiveCalculation(slot1)).toBe(true);
        snapshot = controller.getSnapshot();
        expect(snapshot.slotDetails[slot3].mappingInputs).toEqual({ kind: 'bins', low: 0, high: 1 });
        expect(snapshot.slotDetails[slot3].preview).toBeUndefined();
        expect(snapshot.slotDetails[slot3].constraints).toEqual({});
        expect(snapshot.slotDetails[slot3].hintsConflicts).toEqual([]);
        expect(snapshot.mappingInputs.calculation).toEqual({ kind: 'points' });
        expect(controller.setActiveCalculation(slot3)).toBe(true);
        snapshot = controller.getSnapshot();
        expect(snapshot.mappingInputs.calculation).toEqual({ kind: 'bins', low: 0, high: 1 });
        expect(snapshot.slotDetails[slot1].mappingInputs).toEqual({ kind: 'points' });
        expect(snapshot.slotDetails[slot3].mappingInputs).toEqual({ kind: 'bins', low: 0, high: 1 });
    });

    it('uses user-facing calculation labels and no raw internal IDs in duplicate and apply notices', async () => {
        const { controller, notices } = makeController();
        await prepareReference(controller);
        const slot1 = controller.getState().activeSlotId as string;
        expect(await controller.chooseCsv('calculation', memoryFile('bad-calc.csv', SYNTHETIC_POINT_CALCULATION_CSV))).toBe(true);
        const failed = controller.apply();
        expect(failed.ok).toBe(false);
        if (!failed.ok) {
            expect(failed.message).toContain('Calculation 1: bad-calc.csv');
            expect(failed.message).toContain('evidence');
            expect(failed.message).not.toMatch(/calc-\d|slot-\d|source-\d/);
            expect(failed.issues.every((entry) => !/calc-\d|slot-\d|source-\d/.test(entry.message))).toBe(true);
        }
        const snapshot = controller.getSnapshot();
        expect(snapshot.session.notice).toContain('Calculation 1: bad-calc.csv');
        expect(snapshot.session.notice).not.toMatch(/calc-\d|slot-\d|source-\d/);
        expect(notices[notices.length - 1]?.message).toBe(snapshot.session.notice);
        expect(snapshot.session.issues.every((entry) => !/calc-\d|slot-\d|source-\d/.test(entry.message))).toBe(true);

        // Duplicate of the reference in a multi-calculation draft names the ordinal/label, not slot IDs.
        expect(await controller.chooseCsv('calculation', memoryFile('same-as-ref.csv', SYNTHETIC_POINT_REFERENCE_CSV))).toBe(true);
        controller.setEvidence('calculation', 'synthetic');
        controller.setMapping('calculation', { kind: 'points', x: 0, y: 1 });
        controller.setMeaning('calculation', POINT_MEANING);
        controller.confirm('calculation', true);
        controller.addCalculation();
        const duplicate = controller.getSnapshot().validationIssues.find((entry) => entry.code === 'identical-source');
        expect(duplicate).toBeDefined();
        expect(duplicate?.message).toContain('Reference and Calculation 1: same-as-ref.csv');
        expect(duplicate?.message).not.toMatch(/calc-\d|slot-\d|source-\d/);
        expect(duplicate?.message).not.toContain(slot1);
        const duplicateApply = controller.apply();
        expect(duplicateApply.ok).toBe(false);
        if (!duplicateApply.ok) {
            expect(duplicateApply.message).not.toMatch(/calc-\d|slot-\d|source-\d|restored-\d/);
            expect(duplicateApply.issues.every((entry) => !/calc-\d|slot-\d|source-\d/.test(entry.message))).toBe(true);
        }
    });
});
