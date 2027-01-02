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

import { describe, expect, it, vi } from 'vitest';
import {
    SYNTHETIC_BINS_CALCULATION_CSV,
    SYNTHETIC_BINS_REFERENCE_CSV,
    SYNTHETIC_POINT_CALCULATION_CSV,
    SYNTHETIC_POINT_REFERENCE_CSV,
    referenceUtf8
} from './reference-fixtures.test-support';
import { REFERENCE_CSV_LIMITS } from './reference-types';
import type { Meaning, MeaningDraft, Metric, NotebookMapping, ResolveCalculation, SelectedRef } from './reference-types';
import { ResultPinStore } from '../notebook-results-pins';
import { computeDraftFingerprint, ReferenceSessionController } from './reference-session';
import type { ReferenceSessionControllerOptions } from './reference-session';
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
    readonly fail: () => void;
} {
    const bytes = typeof content === 'string' ? referenceUtf8(content) : content;
    const gate = deferred<ArrayBuffer>();
    return {
        file: {
            name,
            size: bytes.byteLength,
            arrayBuffer: () => gate.promise
        },
        release: () => gate.resolve(arrayBufferOf(bytes)),
        fail: () => gate.reject(new Error('denied'))
    };
}

const POINT_MEANING: Omit<MeaningDraft, 'uncertaintyMeaning'> = {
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
    score: ''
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
    particle: '',
    score: '',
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
        readonly analysis?: ReferenceSessionControllerOptions['analysis'];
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
        onNotice: (message, kind) => notices.push({ message, kind }),
        ...(options.analysis ? { analysis: options.analysis } : {})
    });
    return { controller, trust, workspace, notices };
}

function fillMeaning(controller: ReferenceSessionController, role: 'reference' | 'calculation', meaning: MeaningDraft): void {
    expect(controller.setMeaning(role, meaning)).toBe(true);
}

async function prepareCsvPair(controller: ReferenceSessionController): Promise<void> {
    expect(await controller.chooseCsv('reference', memoryFile('reference.csv', SYNTHETIC_POINT_REFERENCE_CSV))).toBe(true);
    expect(await controller.chooseCsv('calculation', memoryFile('calculation.csv', SYNTHETIC_POINT_CALCULATION_CSV))).toBe(true);
    expect(controller.setEvidence('reference', 'synthetic')).toBe(true);
    expect(controller.setEvidence('calculation', 'synthetic')).toBe(true);
    expect(controller.setMapping('reference', { kind: 'points', x: 0, y: 1, u: 2 })).toBe(true);
    expect(controller.setMapping('calculation', { kind: 'points', x: 0, y: 1 })).toBe(true);
    fillMeaning(controller, 'reference', {
        ...POINT_MEANING,
        uncertaintyMeaning: 'absolute-standard'
    });
    fillMeaning(controller, 'calculation', { ...POINT_MEANING, uncertaintyMeaning: '' });
    expect(controller.confirm('reference', true)).toBe(true);
    expect(controller.confirm('calculation', true)).toBe(true);
}

function pointOutputRef(payloadRevision = 'payload-1'): SelectedRef {
    return {
        kind: 'output',
        documentKey: 'doc-1',
        cellHandle: 4,
        outputId: 'out-1',
        identity: {
            documentKey: 'doc-1',
            cellHandle: 4,
            cellId: 'cell-4',
            outputId: 'out-1',
            runId: 'run-1',
            executionGeneration: 1,
            revision: 1,
            payloadRevision
        }
    };
}

describe('Reference source selection lifetime and races', () => {
    it('never publishes an older file when a newer choice resolves first', async () => {
        const { controller } = makeController();
        const first = pendingFile('a.csv', SYNTHETIC_POINT_REFERENCE_CSV);
        const second = pendingFile('b.csv', SYNTHETIC_POINT_CALCULATION_CSV);
        const epochs = controller.getState().epoch;
        const promiseA = controller.chooseCsv('reference', first.file);
        const promiseB = controller.chooseCsv('reference', second.file);
        expect(controller.getSnapshot().pending.reference).toBe(true);
        second.release();
        expect(await promiseB).toBe(true);
        expect(controller.getState().draft.reference.source.label).toBe('b.csv');
        expect(controller.getSnapshot().pending.reference).toBe(false);
        first.release();
        expect(await promiseA).toBe(false);
        const state = controller.getState();
        expect(state.epoch).toBe(epochs);
        expect(state.draft.reference.source.label).toBe('b.csv');
        expect(state.draft.reference.source.id).toBe('source-1');
        expect(state.pendingReadIds).toEqual([]);
    });

    it('ignores an older completion that finishes after a newer choice was requested', async () => {
        const { controller } = makeController();
        const first = pendingFile('a.csv', SYNTHETIC_POINT_REFERENCE_CSV);
        const second = pendingFile('b.csv', SYNTHETIC_POINT_CALCULATION_CSV);
        const promiseA = controller.chooseCsv('reference', first.file);
        const promiseB = controller.chooseCsv('reference', second.file);
        first.release();
        expect(await promiseA).toBe(false);
        expect(controller.getState().draft.reference.source.kind).toBe('');
        expect(controller.getSnapshot().pending.reference).toBe(true);
        second.release();
        expect(await promiseB).toBe(true);
        expect(controller.getState().draft.reference.source.label).toBe('b.csv');
    });

    it('drops pending reads on clear and keeps a non-reused epoch across same-file reselection', async () => {
        const { controller } = makeController();
        const first = pendingFile('same.csv', SYNTHETIC_POINT_REFERENCE_CSV);
        const promiseA = controller.chooseCsv('reference', first.file);
        const before = controller.getState().epoch;
        controller.clearReference();
        expect(controller.getState().epoch).toBe(before + 1);
        expect(controller.getState().draft.reference.source.kind).toBe('');
        first.release();
        expect(await promiseA).toBe(false);
        expect(controller.getState().draft.reference.source.kind).toBe('');

        const second = pendingFile('same.csv', SYNTHETIC_POINT_CALCULATION_CSV);
        const promiseB = controller.chooseCsv('reference', second.file);
        second.release();
        expect(await promiseB).toBe(true);
        expect(controller.getState().draft.reference.source.label).toBe('same.csv');
        expect(controller.getState().epoch).toBe(before + 1);
    });

    it('drops pending reads on trust loss and allows a fresh selection after trust returns', async () => {
        const { controller, trust } = makeController();
        const first = pendingFile('a.csv', SYNTHETIC_POINT_REFERENCE_CSV);
        const promiseA = controller.chooseCsv('reference', first.file);
        const before = controller.getState().epoch;
        trust.value = false;
        controller.invalidateTrust();
        expect(controller.getSnapshot().trusted).toBe(false);
        expect(controller.getState().epoch).toBe(before + 1);
        first.release();
        expect(await promiseA).toBe(false);
        expect(controller.getState().draft.reference.source.kind).toBe('');
        trust.value = true;
        expect(controller.getSnapshot().trusted).toBe(true);
        const second = pendingFile('a.csv', SYNTHETIC_POINT_REFERENCE_CSV);
        const promiseB = controller.chooseCsv('reference', second.file);
        second.release();
        expect(await promiseB).toBe(true);
        expect(controller.getState().draft.reference.source.label).toBe('a.csv');
    });

    it('detects trust loss from the getter and requires trust before reading', async () => {
        const { controller, trust } = makeController({ trusted: false });
        const onRead = vi.fn();
        const blocked: LocalFileLike = {
            name: 'a.csv',
            size: 5,
            arrayBuffer: async () => {
                onRead();
                return arrayBufferOf(referenceUtf8('a,b\n1,2\n'));
            }
        };
        expect(await controller.chooseCsv('reference', blocked)).toBe(false);
        expect(onRead).not.toHaveBeenCalled();
        const failedApply = controller.apply();
        expect(failedApply.ok).toBe(false);
        if (!failedApply.ok) {
            expect(failedApply.code).toBe('untrusted');
        }
        trust.value = true;
        await controller.chooseCsv('reference', memoryFile('ref.csv', SYNTHETIC_POINT_REFERENCE_CSV));
        trust.value = false;
        const snapshot = controller.getSnapshot();
        expect(snapshot.trusted).toBe(false);
        expect(snapshot.session.draft.reference.source.kind).toBe('');
        expect(snapshot.session.epoch).toBeGreaterThan(0);
        trust.value = true;
        expect(controller.getSnapshot().session.draft.reference.source.kind).toBe('');
    });

    it('drops pending reads on workspace change and increments the epoch', async () => {
        const { controller, workspace } = makeController();
        const first = pendingFile('a.csv', SYNTHETIC_POINT_REFERENCE_CSV);
        const promiseA = controller.chooseCsv('reference', first.file);
        const before = controller.getState().epoch;
        workspace.id = 'workspace-b';
        first.release();
        expect(await promiseA).toBe(false);
        expect(controller.getState().draft.reference.source.kind).toBe('');
        expect(controller.getState().epoch).toBe(before + 1);
        const beforeReset = controller.getState().epoch;
        controller.resetWorkspace();
        expect(controller.getState().epoch).toBe(beforeReset + 1);
        expect(controller.getState().draft.reference.source.kind).toBe('');
    });

    it('dispose increments the epoch, clears state and permanently disables future begins', async () => {
        const { controller } = makeController();
        const pending = pendingFile('a.csv', SYNTHETIC_POINT_REFERENCE_CSV);
        const promise = controller.chooseCsv('reference', pending.file);
        const before = controller.getState().epoch;
        controller.dispose();
        expect(controller.isDisposed()).toBe(true);
        expect(controller.getState().epoch).toBe(before + 1);
        pending.release();
        expect(await promise).toBe(false);
        const snapshot = controller.getSnapshot();
        expect(snapshot.disposed).toBe(true);
        expect(snapshot.session.draft.reference.source.kind).toBe('');
        const arrayBuffer = vi.fn(async () => arrayBufferOf(referenceUtf8(SYNTHETIC_POINT_REFERENCE_CSV)));
        expect(await controller.chooseCsv('reference', { name: 'x.csv', size: 5, arrayBuffer })).toBe(false);
        expect(arrayBuffer).not.toHaveBeenCalled();
        expect(controller.apply().ok).toBe(false);
        expect(controller.setMetric('ratio')).toBe(false);
    });
});

describe('Reference source adapter integration and collisions', () => {
    it('treats same-file reselection with different contents as new and rejects invalid reads without replacing prior selection', async () => {
        const { controller } = makeController();
        expect(await controller.chooseCsv('reference', memoryFile('same.csv', SYNTHETIC_POINT_REFERENCE_CSV))).toBe(true);
        const firstSource = controller.getState().draft.reference.source;
        expect(await controller.chooseCsv('reference', memoryFile('same.csv', SYNTHETIC_POINT_CALCULATION_CSV))).toBe(true);
        const secondSource = controller.getState().draft.reference.source;
        expect(secondSource.id).not.toBe(firstSource.id);
        expect(secondSource.digest).not.toBe(firstSource.digest);
        expect(controller.getState().draft.reference.parsed?.headers).toEqual(['x_s', 'calc_V']);

        controller.setMapping('reference', { kind: 'points', x: 0, y: 1 });
        controller.setMeaning('reference', { ...POINT_MEANING, uncertaintyMeaning: '' });
        controller.confirm('reference', true);
        const before = controller.getState();
        const badFile: LocalFileLike = {
            name: 'bad.csv',
            size: 5,
            arrayBuffer: async () => {
                throw new Error('read failure');
            }
        };
        expect(await controller.chooseCsv('reference', badFile)).toBe(false);
        const after = controller.getState();
        expect(after.draft.reference.source).toEqual(before.draft.reference.source);
        expect(after.draft.reference.mapping).toEqual(before.draft.reference.mapping);
        expect(after.draft.reference.meaning).toEqual(before.draft.reference.meaning);
        expect(after.draft.reference.confirmed).toBe(true);
        expect(after.issues[0]?.code).toBe('read-failed');
        expect(after.notice).toMatch(/previous selection was kept/i);
    });

    it('rejects oversized files before reading and keeps duplicate basenames distinguishable by digest', async () => {
        const { controller } = makeController();
        expect(await controller.chooseCsv('reference', memoryFile('shared.csv', SYNTHETIC_POINT_REFERENCE_CSV))).toBe(true);
        expect(await controller.chooseCsv('calculation', memoryFile('shared.csv', SYNTHETIC_POINT_CALCULATION_CSV))).toBe(true);
        const refSource = controller.getState().draft.reference.source;
        const calcSource = controller.getState().draft.calculation.source;
        expect(refSource.label).toBe('shared.csv');
        expect(calcSource.label).toBe('shared.csv');
        expect(refSource.digest).toBeTruthy();
        expect(calcSource.digest).toBeTruthy();
        expect(refSource.digest).not.toBe(calcSource.digest);
        expect(refSource.id).not.toBe(calcSource.id);

        const before = controller.getState().draft.reference.source;
        const arrayBuffer = vi.fn(async () => arrayBufferOf(referenceUtf8(SYNTHETIC_POINT_REFERENCE_CSV)));
        const oversize: LocalFileLike = {
            name: 'shared.csv',
            size: REFERENCE_CSV_LIMITS.maxBytes + 1,
            arrayBuffer
        };
        expect(await controller.chooseCsv('reference', oversize)).toBe(false);
        expect(arrayBuffer).not.toHaveBeenCalled();
        expect(controller.getState().draft.reference.source).toEqual(before);
        expect(controller.getState().issues[0]?.code).toBe('oversize');
    });

    it('refuses the identical source and mapping on both sides without blocking distinct sources', async () => {
        const { controller } = makeController();
        expect(await controller.chooseCsv('reference', memoryFile('same.csv', SYNTHETIC_POINT_REFERENCE_CSV))).toBe(true);
        expect(await controller.chooseCsv('calculation', memoryFile('same.csv', SYNTHETIC_POINT_REFERENCE_CSV))).toBe(true);
        controller.setEvidence('reference', 'synthetic');
        controller.setEvidence('calculation', 'synthetic');
        controller.setMapping('reference', { kind: 'points', x: 0, y: 1, u: 2 });
        controller.setMapping('calculation', { kind: 'points', x: 0, y: 1, u: 2 });
        const meaning: MeaningDraft = {
            ...POINT_MEANING,
            uncertaintyMeaning: 'absolute-standard'
        };
        controller.setMeaning('reference', meaning);
        controller.setMeaning('calculation', meaning);
        controller.confirm('reference', true);
        controller.confirm('calculation', true);
        expect(controller.getSnapshot().validationIssues.some((entry) => entry.code === 'identical-source')).toBe(true);
        const refused = controller.apply();
        expect(refused.ok).toBe(false);
        if (!refused.ok) {
            expect(refused.issues.some((entry) => entry.code === 'identical-source')).toBe(true);
        }
        // Different mapping on the same file is permitted.
        expect(controller.setMapping('calculation', { kind: 'points', x: 0, y: 2 })).toBe(true);
        expect(controller.getSnapshot().validationIssues.some((entry) => entry.code === 'identical-source')).toBe(false);
    });

    it('fails closed with an explicit digest-unavailable state when SHA-256 is unavailable', async () => {
        const { controller } = makeController();
        const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
        try {
            Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true });
            expect(await controller.chooseCsv('reference', memoryFile('ref.csv', SYNTHETIC_POINT_REFERENCE_CSV))).toBe(true);
        } finally {
            if (original) {
                Object.defineProperty(globalThis, 'crypto', original);
            } else {
                delete (globalThis as { crypto?: unknown }).crypto;
            }
        }
        const source = controller.getState().draft.reference.source;
        expect(source.digestAvailable).toBe(false);
        expect(source.digest).toBeUndefined();
        const snapshot = controller.getSnapshot();
        expect(snapshot.validationIssues.some((entry) => entry.code === 'digest-unavailable' && entry.role === 'reference')).toBe(true);
        expect(snapshot.canApply).toBe(false);
        const result = controller.apply();
        expect(result.ok).toBe(false);
    });

    it('discloses leading comment counts and locks the option once a CSV file is selected', async () => {
        const { controller } = makeController();
        expect(controller.getState().draft.reference.leadingComments).toBe(false);
        expect(controller.setLeadingComments('reference', true)).toBe(true);
        const withComments = `# note one\n# note two\n${SYNTHETIC_POINT_REFERENCE_CSV}`;
        expect(await controller.chooseCsv('reference', memoryFile('commented.csv', withComments))).toBe(true);
        const side = controller.getState().draft.reference;
        expect(side.leadingComments).toBe(true);
        expect(side.parsed?.commentCount).toBe(2);
        expect(controller.setLeadingComments('reference', false)).toBe(false);
        expect(controller.getState().draft.reference.leadingComments).toBe(true);
        expect(controller.getState().issues[0]?.code).toBe('leading-comments-locked');
    });
});

describe('Reference scientific source, metadata and mapping workflow', () => {
    it('compares two local CSV files with no notebook outputs and publishes an immutable applied snapshot', async () => {
        const { controller } = makeController();
        await prepareCsvPair(controller);
        const snapshot = controller.getSnapshot();
        expect(snapshot.canApply).toBe(true);
        expect(snapshot.validationIssues).toEqual([]);
        const result = controller.apply();
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        const { applied } = result;
        expect(applied.revision).toBe(1);
        expect(applied.reference.role).toBe('reference');
        expect(applied.calculation.role).toBe('calculation');
        expect(applied.reference.source.kind).toBe('csv');
        expect(applied.calculation.source.kind).toBe('csv');
        expect(applied.reference.source.evidence).toBe('synthetic');
        expect(applied.calculation.source.evidence).toBe('synthetic');
        expect(applied.reference.meaning.quantity).toBe('Signal');
        expect(applied.reference.grid.kind).toBe('points');
        expect(applied.reference.absoluteStandardUncertainty).toEqual([0.2, 0.1, 0, 1e-8]);
        expect(applied.rows).toHaveLength(4);
        expect(applied.rows[0].delta).toEqual({ value: 1 });
        expect(applied.rows[1].relative).toEqual({ value: null, reason: 'zero-reference' });
        expect(applied.rows[1].ratio).toEqual({ value: null, reason: 'zero-reference' });
        expect(applied.mappingSummary).toHaveLength(2);
        expect(applied.mappingSummary[0]).toContain('x_s → x');
        expect(applied.mappingSummary[0]).toContain('u_V → absolute standard uncertainty');
        expect(applied.mappingSummary[1]).toContain('calc_V → y');
        expect(applied.transformations).toEqual({ reference: 'None', calculation: 'None' });
        expect(applied.draftFingerprint).toBe(computeDraftFingerprint(controller.getState().draft));
        expect(Object.isFrozen(applied)).toBe(true);
        expect(Object.isFrozen(applied.reference)).toBe(true);
        expect(Object.isFrozen(applied.reference.values)).toBe(true);
        expect(Object.isFrozen(applied.rows)).toBe(true);
        expect(Object.isFrozen(applied.rows[0])).toBe(true);
        expect(Object.isFrozen(applied.mappingSummary)).toBe(true);
        expect(Object.isFrozen(applied.transformations)).toBe(true);
        const state = controller.getState();
        expect(state.revision).toBe(1);
        expect(state.applied).toBe(applied);
        expect(controller.getSnapshot().diverged).toBe(false);
        expect(Object.isFrozen(controller.getSnapshot().appliedDraft)).toBe(true);
    });

    it('supports bin grids with low/high bounds, y and optional uncertainty', async () => {
        const { controller } = makeController();
        await controller.chooseCsv('reference', memoryFile('bins-ref.csv', SYNTHETIC_BINS_REFERENCE_CSV));
        await controller.chooseCsv('calculation', memoryFile('bins-calc.csv', SYNTHETIC_BINS_CALCULATION_CSV));
        controller.setEvidence('reference', 'synthetic');
        controller.setEvidence('calculation', 'synthetic');
        controller.setMapping('reference', { kind: 'bins', low: 0, high: 1, y: 2, u: 3 });
        controller.setMapping('calculation', { kind: 'bins', low: 0, high: 1, y: 2 });
        controller.setMeaning('reference', { ...BINS_MEANING, particle: 'neutron', score: 'current' });
        controller.setMeaning('calculation', {
            ...BINS_MEANING,
            particle: 'neutron',
            score: 'current',
            uncertaintyMeaning: ''
        });
        controller.confirm('reference', true);
        controller.confirm('calculation', true);
        expect(controller.getSnapshot().validationIssues).toEqual([]);
        const result = controller.apply();
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.applied.reference.grid.kind).toBe('bins');
            expect(result.applied.rows).toHaveLength(3);
            expect(result.applied.mappingSummary[0]).toContain('lo_eV → low');
        }
    });

    it('requires separate evidence, confirmation, uncertainty type and citations without guessing', async () => {
        const { controller } = makeController();
        expect(controller.getSnapshot().validationIssues.some((entry) => entry.code === 'missing-evidence')).toBe(true);
        expect(controller.getSnapshot().validationIssues.some((entry) => entry.code === 'missing-source')).toBe(true);

        await controller.chooseCsv('reference', memoryFile('reference.csv', SYNTHETIC_POINT_REFERENCE_CSV));
        await controller.chooseCsv('calculation', memoryFile('calculation.csv', SYNTHETIC_POINT_CALCULATION_CSV));
        controller.setMapping('reference', { kind: 'points', x: 0, y: 1, u: 2 });
        controller.setMapping('calculation', { kind: 'points', x: 0, y: 1 });
        // Reference metadata must not leak into calculation.
        controller.setMeaning('reference', {
            ...POINT_MEANING,
            quantity: 'Reference-only quantity',
            uncertaintyMeaning: 'absolute-standard'
        });
        expect(controller.getState().draft.calculation.meaning.quantity).toBe('');
        controller.setMeaning('calculation', { ...POINT_MEANING, uncertaintyMeaning: '' });

        let result = controller.apply();
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.issues.some((entry) => entry.code === 'missing-evidence' && entry.role === 'reference')).toBe(true);
            expect(result.issues.some((entry) => entry.code === 'missing-evidence' && entry.role === 'calculation')).toBe(true);
            expect(result.issues.some((entry) => entry.code === 'confirmation-required')).toBe(true);
        }
        expect(controller.getState().draft.reference.meaning.quantity).toBe('Reference-only quantity');

        controller.setEvidence('reference', 'experiment');
        controller.setEvidence('calculation', 'synthetic');
        result = controller.apply();
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.issues.some((entry) => entry.code === 'citation-required' && entry.role === 'reference')).toBe(true);
        }
        controller.setCitation('reference', 'Synthetic test citation, table 1');
        controller.setMeaning('reference', { ...POINT_MEANING, quantity: 'Signal', uncertaintyMeaning: '' });
        controller.confirm('reference', true);
        controller.confirm('calculation', true);
        result = controller.apply();
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.issues.some((entry) => entry.code === 'uncertainty-meaning-required' && entry.role === 'reference')).toBe(true);
        }
        controller.setMeaningField('reference', 'uncertaintyMeaning', 'absolute-standard');
        controller.confirm('reference', true);
        result = controller.apply();
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.applied.reference.source.citation).toBe('Synthetic test citation, table 1');
            expect(result.applied.reference.source.evidence).toBe('experiment');
        }
    });

    it('rejects unknown placeholders and requires particle/score for spectra through shared validation', async () => {
        const { controller } = makeController();
        await controller.chooseCsv('reference', memoryFile('bins-ref.csv', SYNTHETIC_BINS_REFERENCE_CSV));
        await controller.chooseCsv('calculation', memoryFile('bins-calc.csv', SYNTHETIC_BINS_CALCULATION_CSV));
        controller.setEvidence('reference', 'synthetic');
        controller.setEvidence('calculation', 'synthetic');
        controller.setMapping('reference', { kind: 'bins', low: 0, high: 1, y: 2, u: 3 });
        controller.setMapping('calculation', { kind: 'bins', low: 0, high: 1, y: 2 });
        controller.setMeaning('reference', BINS_MEANING);
        controller.setMeaning('calculation', { ...BINS_MEANING, uncertaintyMeaning: '' });
        controller.confirm('reference', true);
        controller.confirm('calculation', true);
        let result = controller.apply();
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.issues.some((entry) => entry.code === 'meaning-particle-required')).toBe(true);
            expect(result.issues.some((entry) => entry.code === 'meaning-score-required')).toBe(true);
        }
        controller.setMeaningField('reference', 'particle', 'neutron');
        controller.setMeaningField('reference', 'score', 'current');
        controller.setMeaningField('calculation', 'particle', 'neutron');
        controller.setMeaningField('calculation', 'score', 'current');
        controller.confirm('reference', true);
        controller.confirm('calculation', true);
        controller.setMeaningField('reference', 'quantity', 'unknown');
        controller.confirm('reference', true);
        result = controller.apply();
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.issues.some((entry) => /placeholder/i.test(entry.message))).toBe(true);
        }
        controller.setMeaningField('reference', 'quantity', 'Leakage spectrum');
        controller.confirm('reference', true);
        controller.confirm('calculation', true);
        result = controller.apply();
        expect(result.ok).toBe(true);
    });

    it('validates mapping, text bounds and unsafe text with inline-addressable issue codes', async () => {
        const { controller } = makeController();
        await controller.chooseCsv('reference', memoryFile('reference.csv', SYNTHETIC_POINT_REFERENCE_CSV));
        expect(controller.setEvidence('reference', 'simulation' as unknown as never)).toBe(false);
        expect(controller.setEvidence('calculation', 'experiment' as unknown as never)).toBe(false);
        controller.setGridKind('reference', 'bins');
        expect(controller.setMappingField('reference', 'low', 0)).toBe(true);
        expect(controller.setMappingField('reference', 'high', 1)).toBe(true);
        expect(controller.setMappingField('reference', 'y', 2)).toBe(true);
        expect(controller.getState().draft.reference.mapping).toEqual({ kind: 'bins', low: 0, high: 1, y: 2 });
        expect(controller.setMappingField('reference', 'y', undefined)).toBe(true);
        expect(controller.getSnapshot().validationIssues.some((entry) => entry.code === 'mapping-missing')).toBe(true);
        expect(controller.setMappingField('reference', 'y', 2)).toBe(true);
        expect(controller.setMappingField('reference', 'u', 1)).toBe(true);
        expect(controller.setGridKind('reference', 'points')).toBe(true);
        expect(controller.setMapping('reference', { kind: 'points', x: 0, y: 0 })).toBe(true);
        expect(controller.getSnapshot().validationIssues.some((entry) => entry.code === 'duplicate-columns')).toBe(true);
        expect(controller.setMapping('reference', { kind: 'points', x: 0, y: 1 })).toBe(true);

        controller.setSourceLabel('reference', '/private/absolute/ref.csv');
        expect(controller.getSnapshot().validationIssues.some((entry) => entry.code === 'label-invalid')).toBe(true);
        controller.setSourceLabel('reference', 'Reference label');
        controller.setCitation('reference', 'x'.repeat(300));
        expect(controller.getSnapshot().validationIssues.some((entry) => entry.code === 'citation-too-long')).toBe(true);
        controller.setCitation('reference', '');
        controller.setNote('reference', 'bad\u202etext');
        expect(controller.getSnapshot().validationIssues.some((entry) => entry.code === 'note-invalid')).toBe(true);
        controller.setNote('reference', '');
        controller.setTransformations('calculation', 'y'.repeat(300));
        expect(controller.getSnapshot().validationIssues.some((entry) => entry.code === 'transformations-too-long')).toBe(true);
        controller.setTransformations('calculation', 'None');
    });
});

describe('Calculation outputs, pins and revalidation', () => {
    it('requires full output identity, preserves constraints and keeps hints editable without copying reference meaning', async () => {
        const calls: Array<{ readonly ref: SelectedRef; readonly mapping: NotebookMapping }> = [];
        const resolver: ResolveCalculation = (ref, mapping) => {
            calls.push({ ref, mapping });
            return {
                ok: true,
                value: {
                    label: 'Live output',
                    run: 'Run 3',
                    x: [0, 1, 2, 3],
                    y: [3, 1, -3, 8e-7],
                    hints: { ...POINT_HINTS, quantity: 'Suggested quantity' },
                    constraints: { quantity: 'Signal', unit: 'V', sampling: 'point' }
                }
            };
        };
        const { controller } = makeController({ resolver });
        const missingIdentity = {
            kind: 'output' as const,
            documentKey: 'doc-1',
            cellHandle: 4,
            outputId: 'out-1'
        } as unknown as SelectedRef;
        expect(controller.selectCalculationRef(missingIdentity, { kind: 'single-chart' })).toBe(false);
        expect(calls).toHaveLength(0);
        expect(controller.getState().issues[0]?.code).toBe('missing-identity');

        expect(controller.selectCalculationRef(pointOutputRef(), { kind: 'single-chart' })).toBe(true);
        const side = controller.getState().draft.calculation;
        expect(side.source.kind).toBe('output');
        expect(side.source.label).toBe('Live output');
        expect(side.source.run).toBe('Run 3');
        expect(side.meaning.quantity).toBe('Signal');
        expect(side.meaning.unit).toBe('V');
        expect(side.meaning.sampling).toBe('point');
        expect(side.meaning.coordinate).toBe('Time');
        expect(side.confirmed).toBe(false);
        expect(controller.getSnapshot().hintsConflicts).toContain('quantity');
        expect(controller.getSnapshot().calculationPreview?.x).toEqual([0, 1, 2, 3]);
        expect(controller.getSnapshot().calculationPreview?.constraints).toMatchObject({ quantity: 'Signal' });
        expect(controller.setMeaningField('calculation', 'quantity', 'Other')).toBe(false);
        expect(controller.setMeaningField('calculation', 'coordinate', 'Time (edited)')).toBe(true);
        expect(controller.getState().draft.calculation.meaning.coordinate).toBe('Time (edited)');
        expect(side.sourceRef).toEqual(pointOutputRef());
        expect(calls[0].ref).toEqual(pointOutputRef());
        expect(calls[0].mapping).toEqual({ kind: 'single-chart' });
    });

    it('refuses conflicting or invalid constraints and preserves the prior calculation selection on refusal', async () => {
        let mode: 'valid' | 'bad-constraints' | 'failure' = 'valid';
        const resolver: ResolveCalculation = () => {
            if (mode === 'bad-constraints') {
                return {
                    ok: true,
                    value: {
                        label: 'Bad output',
                        run: 'Run 1',
                        x: [0, 1],
                        y: [1, 2],
                        hints: {},
                        constraints: { sampling: 'not-a-sampling' as Meaning['sampling'] }
                    }
                };
            }
            if (mode === 'failure') {
                return {
                    ok: false,
                    issues: [{ code: 'ambiguous-traces', message: 'The output has two traces. Choose a table or local CSV.' }],
                    omitted: 0
                };
            }
            return {
                ok: true,
                value: {
                    label: 'Live output',
                    run: 'Run 3',
                    x: [0, 1, 2, 3],
                    y: [3, 1, -3, 8e-7],
                    hints: POINT_HINTS
                }
            };
        };
        const { controller } = makeController({ resolver });
        expect(controller.selectCalculationRef(pointOutputRef(), { kind: 'single-chart' })).toBe(true);
        const before = controller.getState().draft.calculation;
        mode = 'bad-constraints';
        expect(controller.selectCalculationRef(pointOutputRef('payload-2'), { kind: 'single-chart' })).toBe(false);
        expect(controller.getState().draft.calculation.source).toEqual(before.source);
        expect(controller.getState().issues[0]?.code).toBe('invalid-constraints');
        mode = 'failure';
        expect(controller.selectCalculationRef(pointOutputRef('payload-3'), { kind: 'single-chart' })).toBe(false);
        expect(controller.getState().draft.calculation.source).toEqual(before.source);
        expect(controller.getState().issues[0]?.message).toContain('two traces');
    });

    it('re-resolves immediately before publication and rejects same-ID changed contents while keeping prior applied state', async () => {
        let calcY = [3, 1, -3, 8e-7];
        let failResolver = false;
        const resolver = vi.fn<ResolveCalculation>((ref, mapping) => {
            if (failResolver) {
                return {
                    ok: false,
                    issues: [{ code: 'stale-identity', message: 'This output changed. Choose it again.' }],
                    omitted: 0
                };
            }
            return {
                ok: true,
                value: {
                    label: 'Live output',
                    run: 'Run 3',
                    x: [0, 1, 2, 3],
                    y: [...calcY],
                    hints: POINT_HINTS
                }
            };
        });
        const { controller } = makeController({ resolver });
        await prepareCsvPair(controller);
        const firstApply = controller.apply();
        expect(firstApply.ok).toBe(true);
        if (!firstApply.ok) {
            return;
        }
        const firstApplied = firstApply.applied;
        expect(resolver).not.toHaveBeenCalled();

        controller.clearCalculationSource();
        expect(controller.selectCalculationRef(pointOutputRef(), { kind: 'single-chart' })).toBe(true);
        expect(controller.confirm('calculation', true)).toBe(true);
        expect(resolver).toHaveBeenCalledTimes(1);
        const reference = controller.getState().draft.reference;
        expect(reference.mapping).toEqual({ kind: 'points', x: 0, y: 1, u: 2 });
        calcY = [4, 1, -3, 8e-7];
        const stale = controller.apply();
        expect(stale.ok).toBe(false);
        if (!stale.ok) {
            expect(stale.code).toBe('stale-source');
            expect(stale.issues.some((entry) => entry.code === 'stale-output')).toBe(true);
        }
        expect(resolver).toHaveBeenCalledTimes(2);
        expect(controller.getState().applied).toBe(firstApplied);
        expect(controller.getState().revision).toBe(1);

        calcY = [3, 1, -3, 8e-7];
        const retry = controller.apply();
        expect(retry.ok).toBe(true);
        if (retry.ok) {
            expect(retry.applied.revision).toBe(2);
            const source = retry.applied.calculation.source;
            expect(source.kind).toBe('output');
            expect(source.label).toBe('Live output');
            if (source.kind === 'output') {
                expect(source.run).toBe('Run 3');
            }
        }
        failResolver = true;
        const identityFailure = controller.apply();
        expect(identityFailure.ok).toBe(false);
        if (!identityFailure.ok) {
            expect(identityFailure.issues.some((entry) => entry.message.includes('This output changed'))).toBe(true);
        }
        expect(controller.getState().revision).toBe(2);
    });

    it('keeps a frozen pin usable after notebook closure, invalidates the draft on unpin and retains the applied snapshot', async () => {
        const pins = new Map<string, { readonly y: readonly number[] }>([['pin-1', { y: [3, 1, -3, 8e-7] }]]);
        const resolver: ResolveCalculation = (ref) => {
            if (ref.kind !== 'pin') {
                return {
                    ok: false,
                    issues: [{ code: 'unexpected-output', message: 'Only the frozen pin is expected.' }],
                    omitted: 0
                };
            }
            const pin = pins.get(ref.pinId);
            if (!pin) {
                return {
                    ok: false,
                    issues: [{ code: 'pin-missing', message: 'The selected pin is no longer available. Choose another pin.' }],
                    omitted: 0
                };
            }
            return {
                ok: true,
                value: {
                    label: 'Frozen run',
                    run: 'Run 4',
                    x: [0, 1, 2, 3],
                    y: pin.y,
                    hints: POINT_HINTS
                }
            };
        };
        const { controller, notices } = makeController({ resolver });
        expect(await controller.chooseCsv('reference', memoryFile('reference.csv', SYNTHETIC_POINT_REFERENCE_CSV))).toBe(true);
        controller.setEvidence('reference', 'synthetic');
        controller.setMapping('reference', { kind: 'points', x: 0, y: 1, u: 2 });
        controller.setMeaning('reference', {
            ...POINT_MEANING,
            uncertaintyMeaning: 'absolute-standard'
        });
        controller.confirm('reference', true);

        expect(controller.selectCalculationRef({ kind: 'pin', pinId: 'pin-1' }, { kind: 'single-chart' })).toBe(true);
        controller.setEvidence('calculation', 'synthetic');
        expect(controller.confirm('calculation', true)).toBe(true);
        // Simulate notebook closure: pin data remains and revalidates.
        expect(controller.refreshAvailability()).toBe(true);
        const appliedResult = controller.apply();
        expect(appliedResult.ok).toBe(true);
        if (!appliedResult.ok) {
            return;
        }
        const applied = appliedResult.applied;
        expect(applied.calculation.source.kind).toBe('pin');
        expect(applied.calculation.source.label).toBe('Frozen run');
        if (applied.calculation.source.kind === 'pin') {
            expect(applied.calculation.source.run).toBe('Run 4');
        }

        pins.delete('pin-1');
        expect(controller.refreshAvailability()).toBe(false);
        const afterUnpin = controller.getSnapshot();
        expect(afterUnpin.session.applied).toBe(applied);
        expect(afterUnpin.session.applied?.calculation.source.label).toBe('Frozen run');
        expect(afterUnpin.session.draft.calculation.source.kind).toBe('');
        expect(afterUnpin.diverged).toBe(true);
        expect(afterUnpin.session.notice).toMatch(/frozen snapshot/i);
        expect(notices.some((entry) => /frozen snapshot/i.test(entry.message))).toBe(true);
        expect(controller.apply().ok).toBe(false);
        expect(controller.getState().applied).toBe(applied);

        expect(controller.revert()).toBe(true);
        const reverted = controller.getSnapshot();
        expect(reverted.diverged).toBe(true);
        expect(reverted.canApply).toBe(false);
        expect(controller.getState().draft.calculation.source.kind).toBe('');
        expect(controller.getState().draft.calculation.sourceRef).toBeUndefined();
        expect(controller.getState().applied).toBe(applied);
        expect(reverted.session.applied).toBe(applied);
        const staleIssue = reverted.session.issues.find((entry) => entry.code === 'pin-missing');
        expect(staleIssue).toBeDefined();
        expect(staleIssue?.message).toMatch(/no longer available/i);
        expect(staleIssue?.message).not.toMatch(/calc-\d|slot-\d|source-\d/);
        expect((staleIssue as { readonly field?: string }).field).toBe('source');
        expect((staleIssue as { readonly slotId?: string }).slotId).toBeDefined();
        expect(reverted.session.issues.every((entry) => !/calc-\d|slot-\d/.test(entry.message))).toBe(true);
        expect(reverted.session.notice).toMatch(/no longer available/i);
        expect(reverted.validationIssues.length).toBeGreaterThan(0);
        const replay = controller.apply();
        expect(replay.ok).toBe(false);
        if (!replay.ok) {
            expect(replay.message).not.toMatch(/calc-\d|slot-\d/);
        }
        expect(controller.getState().applied).toBe(applied);
    });
});

describe('Divergence, revert, pending apply and session reset', () => {
    it('keeps applied intact on edits, exposes exact divergence copy state, and reverts to the exact applied draft', async () => {
        const { controller } = makeController();
        await prepareCsvPair(controller);
        const result = controller.apply();
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        const applied = result.applied;
        expect(controller.getSnapshot().diverged).toBe(false);

        expect(controller.setMeaningField('reference', 'quantity', 'Changed quantity')).toBe(true);
        controller.setCitation('reference', 'Changed citation');
        controller.setTransformations('calculation', 'scaled by 2');
        let snapshot = controller.getSnapshot();
        expect(snapshot.diverged).toBe(true);
        expect(snapshot.session.applied).toBe(applied);
        expect(snapshot.session.applied?.reference.meaning.quantity).toBe('Signal');
        expect(snapshot.canApply).toBe(false);
        expect(controller.apply().ok).toBe(false); // no confirmation after edit
        expect(controller.getState().applied).toBe(applied);

        expect(controller.revert()).toBe(true);
        snapshot = controller.getSnapshot();
        expect(snapshot.diverged).toBe(false);
        const restored = controller.getState().draft;
        expect(restored.reference.meaning.quantity).toBe('Signal');
        expect(restored.reference.source.citation).toBe('');
        expect(restored.calculation.transformations).toBe('');
        expect(restored.reference.confirmed).toBe(true);
        expect(restored.calculation.confirmed).toBe(true);
        expect(computeDraftFingerprint(restored)).toBe(applied.draftFingerprint);
        expect(controller.getState().applied).toBe(applied);

        // Mapping edits also diverge and revert.
        expect(controller.setMappingField('calculation', 'y', 1)).toBe(true);
        expect(controller.setMapping('calculation', { kind: 'points', x: 0, y: 1 })).toBe(true);
        expect(controller.setTransformations('calculation', 'note')).toBe(true);
        expect(controller.getSnapshot().diverged).toBe(true);
        expect(controller.revert()).toBe(true);
        expect(controller.getSnapshot().diverged).toBe(false);
        expect(controller.getState().draft.calculation.transformations).toBe('');
    });

    it('revert clears pending file reads so a late completion cannot overwrite the restored selection', async () => {
        const { controller } = makeController();
        await prepareCsvPair(controller);
        const appliedResult = controller.apply();
        expect(appliedResult.ok).toBe(true);
        const pending = pendingFile('replacement.csv', SYNTHETIC_POINT_CALCULATION_CSV);
        const read = controller.chooseCsv('reference', pending.file);
        expect(controller.getSnapshot().pending.reference).toBe(true);
        expect(controller.revert()).toBe(true);
        expect(controller.getSnapshot().pending.reference).toBe(false);
        pending.release();
        expect(await read).toBe(false);
        expect(controller.getState().draft.reference.source.label).toBe('reference.csv');
        expect(controller.getSnapshot().diverged).toBe(false);
    });

    it('disables apply while reads are pending and preserves prior applied state', async () => {
        const { controller } = makeController();
        await prepareCsvPair(controller);
        const first = controller.apply();
        expect(first.ok).toBe(true);
        if (!first.ok) {
            return;
        }
        const pending = pendingFile('replacement.csv', SYNTHETIC_POINT_CALCULATION_CSV);
        const read = controller.chooseCsv('reference', pending.file);
        const snapshot = controller.getSnapshot();
        expect(snapshot.pending.reference).toBe(true);
        expect(snapshot.canApply).toBe(false);
        const blocked = controller.apply();
        expect(blocked.ok).toBe(false);
        if (!blocked.ok) {
            expect(blocked.code).toBe('pending');
        }
        expect(controller.getState().applied).toBe(first.applied);
        pending.release();
        expect(await read).toBe(true);
        expect(controller.getSnapshot().pending.reference).toBe(false);
        expect(controller.getState().draft.reference.source.label).toBe('replacement.csv');
        expect(controller.getState().applied).toBe(first.applied);
    });

    it('switches metric as a view-only operation and clears both draft and applied on clear reference', async () => {
        const { controller } = makeController();
        await prepareCsvPair(controller);
        const result = controller.apply();
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        const applied = result.applied;
        expect(controller.setMetric('ratio')).toBe(true);
        expect(controller.getState().activeMetric).toBe('ratio');
        expect(controller.getState().applied).toBe(applied);
        expect(controller.getSnapshot().diverged).toBe(false);
        expect(controller.setMetric('not-a-metric' as Metric)).toBe(false);
        const epoch = controller.getState().epoch;
        controller.clearReference();
        const state = controller.getState();
        expect(state.applied).toBeUndefined();
        expect(state.draft.reference.source.kind).toBe('');
        expect(state.draft.calculation.source.kind).toBe('');
        expect(state.epoch).toBe(epoch + 1);
        expect(controller.getSnapshot().diverged).toBe(false);
        expect(controller.getSnapshot().canApply).toBe(false);
    });

    it('does not mutate ordinary Results pins or comparison state', async () => {
        const pinStore = new ResultPinStore();
        const pin = pinStore.pin({
            pinId: 'ordinary-pin',
            label: 'Ordinary pinned output',
            pinnedAt: 1_700_000_000_000,
            source: { documentKey: 'doc-x', cellHandle: 1, outputId: 'out-x' },
            outputId: 'out-x',
            mime: 'application/vnd.dataresource+json',
            data: { schema: { fields: [{ name: 'x' }, { name: 'y' }] }, data: [{ x: 0, y: 1 }] }
        });
        expect(pin.ok).toBe(true);
        const before = JSON.stringify(pinStore.list());
        const { controller } = makeController();
        await prepareCsvPair(controller);
        controller.apply();
        controller.setMetric('relative');
        controller.clearReference();
        controller.dispose();
        expect(JSON.stringify(pinStore.list())).toBe(before);
        expect(pinStore.list()).toHaveLength(1);
    });

    it('fails closed when a stale retry is invalid and never replaces the prior applied snapshot', async () => {
        const { controller } = makeController();
        await prepareCsvPair(controller);
        const first = controller.apply();
        expect(first.ok).toBe(true);
        if (!first.ok) {
            return;
        }
        controller.setMeaningField('calculation', 'unit', 'A');
        controller.confirm('reference', true);
        controller.confirm('calculation', true);
        expect(controller.getSnapshot().diverged).toBe(true);
        const retry = controller.apply();
        expect(retry.ok).toBe(false);
        if (!retry.ok) {
            expect(retry.code).toBe('analysis');
            expect(retry.issues.some((entry) => entry.code === 'compare-unit-mismatch')).toBe(true);
        }
        expect(controller.getState().applied).toBe(first.applied);
        expect(controller.getState().revision).toBe(1);
        expect(controller.getSnapshot().diverged).toBe(true);
    });

    it('notifies subscribers on changes and stops after unsubscribe or dispose', async () => {
        const { controller } = makeController();
        const listener = vi.fn();
        const unsubscribe = controller.subscribe(listener);
        await prepareCsvPair(controller);
        expect(listener).toHaveBeenCalled();
        const count = listener.mock.calls.length;
        unsubscribe();
        controller.setMetric('ratio');
        expect(listener.mock.calls.length).toBe(count);
    });
});

describe('Reference calculation selection validation and supersession', () => {
    it('sanitizes path-like resolver labels and validates point grids before selection', async () => {
        const label = 'folder/demo.ipynb · Cell 1';
        let x = [0, 1, 2, 3];
        const resolver: ResolveCalculation = () => ({
            ok: true,
            value: {
                label,
                run: 'Run 1',
                x: [...x],
                y: [3, 1, -3, 8e-7],
                hints: POINT_HINTS
            }
        });
        const { controller } = makeController({ resolver });
        expect(await controller.chooseCsv('reference', memoryFile('reference.csv', SYNTHETIC_POINT_REFERENCE_CSV))).toBe(true);
        controller.setEvidence('reference', 'synthetic');
        controller.setMapping('reference', { kind: 'points', x: 0, y: 1, u: 2 });
        controller.setMeaning('reference', {
            ...POINT_MEANING,
            uncertaintyMeaning: 'absolute-standard'
        });
        controller.confirm('reference', true);
        expect(controller.selectCalculationRef(pointOutputRef(), { kind: 'single-chart' })).toBe(true);
        expect(controller.getState().draft.calculation.source.label).toBe('demo.ipynb · Cell 1');
        expect(controller.getState().draft.calculation.source.label).not.toContain('/');
        controller.setEvidence('calculation', 'synthetic');
        controller.confirm('calculation', true);
        const applied = controller.apply();
        expect(applied.ok).toBe(true);
        if (applied.ok) {
            expect(applied.applied.calculation.source.label).toBe('demo.ipynb · Cell 1');
        }

        x = [0, 0, 2, 3];
        expect(controller.selectCalculationRef(pointOutputRef('payload-2'), { kind: 'single-chart' })).toBe(false);
        expect(controller.getState().issues[0]?.code).toBe('invalid-projection');
        expect(controller.getState().issues[0]?.message).toMatch(/strictly increasing/i);
        x = Array.from({ length: 201 }, (_value, index) => index);
        const tooManyY = Array.from({ length: 201 }, () => 1);
        const tooManyResolver: ResolveCalculation = () => ({
            ok: true,
            value: { label: 'Too many', run: 'Run 2', x, y: tooManyY, hints: POINT_HINTS }
        });
        const second = makeController({ resolver: tooManyResolver });
        expect(second.controller.selectCalculationRef(pointOutputRef('payload-3'), { kind: 'single-chart' })).toBe(false);
        expect(second.controller.getState().issues[0]?.message).toMatch(/more than 200 rows/i);
    });

    it('supersedes a pending calculation CSV read when a notebook calculation is selected', async () => {
        const resolver: ResolveCalculation = () => ({
            ok: true,
            value: {
                label: 'Live output',
                run: 'Run 3',
                x: [0, 1, 2, 3],
                y: [3, 1, -3, 8e-7],
                hints: POINT_HINTS
            }
        });
        const { controller } = makeController({ resolver });
        const pending = pendingFile('calc.csv', SYNTHETIC_POINT_CALCULATION_CSV);
        const read = controller.chooseCsv('calculation', pending.file);
        expect(controller.getSnapshot().pending.calculation).toBe(true);
        expect(controller.selectCalculationRef(pointOutputRef(), { kind: 'single-chart' })).toBe(true);
        expect(controller.getSnapshot().pending.calculation).toBe(false);
        expect(controller.getState().draft.calculation.source.kind).toBe('output');
        pending.release();
        expect(await read).toBe(false);
        expect(controller.getState().draft.calculation.source.kind).toBe('output');
        expect(controller.getState().draft.calculation.source.label).toBe('Live output');
    });

    it('invalidates a stale output draft on refresh while keeping the applied snapshot frozen', async () => {
        let y = [3, 1, -3, 8e-7];
        const resolver: ResolveCalculation = () => ({
            ok: true,
            value: {
                label: 'Live output',
                run: 'Run 3',
                x: [0, 1, 2, 3],
                y: [...y],
                hints: POINT_HINTS
            }
        });
        const { controller } = makeController({ resolver });
        expect(await controller.chooseCsv('reference', memoryFile('reference.csv', SYNTHETIC_POINT_REFERENCE_CSV))).toBe(true);
        controller.setEvidence('reference', 'synthetic');
        controller.setMapping('reference', { kind: 'points', x: 0, y: 1, u: 2 });
        controller.setMeaning('reference', {
            ...POINT_MEANING,
            uncertaintyMeaning: 'absolute-standard'
        });
        controller.confirm('reference', true);
        expect(controller.selectCalculationRef(pointOutputRef(), { kind: 'single-chart' })).toBe(true);
        controller.setEvidence('calculation', 'synthetic');
        controller.confirm('calculation', true);
        const applied = controller.apply();
        expect(applied.ok).toBe(true);
        if (!applied.ok) {
            return;
        }
        y = [4, 1, -3, 8e-7];
        expect(controller.refreshAvailability()).toBe(false);
        const snapshot = controller.getSnapshot();
        expect(snapshot.session.applied).toBe(applied.applied);
        expect(snapshot.session.applied?.calculation.values).toEqual([3, 1, -3, 8e-7]);
        expect(snapshot.session.draft.calculation.source.kind).toBe('');
        expect(snapshot.diverged).toBe(true);
        expect(snapshot.session.notice).toMatch(/frozen snapshot/i);
    });
});

describe('B review fixes: shared validation, unsafe values, refresh and analysis metadata', () => {
    it('uses shared metadata validation for draft completeness, placeholders, spectra and controls', async () => {
        const { controller } = makeController();
        await prepareCsvPair(controller);
        expect(controller.getSnapshot().canApply).toBe(true);
        expect(controller.setMeaningField('reference', 'quantity', 'unknown')).toBe(true);
        expect(controller.confirm('reference', true)).toBe(true);
        let snapshot = controller.getSnapshot();
        expect(snapshot.canApply).toBe(false);
        expect(
            snapshot.validationIssues.some(
                (entry) => entry.role === 'reference' && entry.code === 'meaning-quantity-required' && /placeholder/i.test(entry.message)
            )
        ).toBe(true);
        expect(controller.apply().ok).toBe(false);
        expect(controller.getState().applied).toBeUndefined();

        controller.setMeaningField('reference', 'quantity', 'Signal');
        controller.confirm('reference', true);
        expect(controller.setMeaningField('reference', 'particle', 'unknown')).toBe(true);
        snapshot = controller.getSnapshot();
        expect(snapshot.validationIssues.some((entry) => entry.role === 'reference' && entry.code === 'meaning-particle-invalid')).toBe(
            true
        );
        expect(snapshot.canApply).toBe(false);

        controller.setMeaningField('reference', 'particle', '');
        controller.setMeaningField('reference', 'spectral', 'spectral');
        controller.setMeaningField('reference', 'quantity', 'Leakage spectrum');
        controller.confirm('reference', true);
        controller.setMeaningField('calculation', 'spectral', 'spectral');
        controller.setMeaningField('calculation', 'quantity', 'Leakage spectrum');
        controller.confirm('calculation', true);
        snapshot = controller.getSnapshot();
        expect(snapshot.canApply).toBe(false);
        expect(snapshot.validationIssues.some((entry) => entry.role === 'reference' && entry.code === 'meaning-particle-required')).toBe(
            true
        );
        expect(snapshot.validationIssues.some((entry) => entry.role === 'reference' && entry.code === 'meaning-score-required')).toBe(true);
        expect(snapshot.validationIssues.some((entry) => entry.role === 'calculation' && entry.code === 'meaning-particle-required')).toBe(
            true
        );

        controller.setMeaningField('reference', 'quantity', 'Signal');
        controller.setMeaningField('calculation', 'quantity', 'Signal');
        controller.setMeaningField('reference', 'spectral', 'non-spectral');
        controller.setMeaningField('calculation', 'spectral', 'non-spectral');
        controller.setMeaningField('reference', 'unit', 'V\u202e');
        controller.confirm('reference', true);
        controller.confirm('calculation', true);
        snapshot = controller.getSnapshot();
        expect(snapshot.validationIssues.some((entry) => entry.role === 'reference' && entry.code === 'meaning-invalid-unit')).toBe(true);
        expect(snapshot.canApply).toBe(false);
    });

    it('reports shared source validation issues for invalid source identifiers in the draft', async () => {
        const { controller } = makeController({ nextId: () => 'bad\u0001source-id' });
        expect(await controller.chooseCsv('reference', memoryFile('ref.csv', SYNTHETIC_POINT_REFERENCE_CSV))).toBe(true);
        const snapshot = controller.getSnapshot();
        expect(snapshot.validationIssues.some((entry) => entry.role === 'reference' && entry.code === 'source-id-control')).toBe(true);
        expect(snapshot.canApply).toBe(false);
    });

    it('refuses unsafe integer magnitudes in calculation x, y and optional u before selection', () => {
        const unsafe = 2 ** 54;
        const cases: Array<{
            readonly name: string;
            readonly x: readonly number[];
            readonly y: readonly number[];
            readonly u?: readonly number[];
            readonly mapping: NotebookMapping;
        }> = [
            { name: 'x', x: [0, unsafe], y: [1, 2], mapping: { kind: 'single-chart' } },
            { name: 'y', x: [0, 1], y: [1, unsafe], mapping: { kind: 'single-chart' } },
            { name: 'u', x: [0, 1], y: [1, 2], u: [0.1, unsafe], mapping: { kind: 'single-chart' } },
            {
                name: 'table y',
                x: [0, 1],
                y: [1, unsafe],
                mapping: { kind: 'table', xId: 'col-x', yId: 'col-y' }
            }
        ];
        for (const entry of cases) {
            const resolver: ResolveCalculation = () => ({
                ok: true,
                value: {
                    label: 'Unsafe output',
                    run: 'Run 1',
                    x: entry.x,
                    y: entry.y,
                    ...(entry.u ? { u: entry.u } : {}),
                    hints: POINT_HINTS
                }
            });
            const { controller } = makeController({ resolver });
            expect(controller.selectCalculationRef(pointOutputRef(`unsafe-${entry.name}`), entry.mapping), entry.name).toBe(false);
            const issues = controller.getState().issues;
            expect(
                issues.some((issue) => issue.code === 'invalid-projection'),
                entry.name
            ).toBe(true);
            expect(
                issues.some((issue) => /safe integer/i.test(issue.message)),
                entry.name
            ).toBe(true);
            expect(controller.getState().draft.calculation.source.kind, entry.name).toBe('');
        }
    });

    it('invalidates on refreshAvailability when resolver constraints become invalid', async () => {
        let invalidConstraints = false;
        const resolver: ResolveCalculation = () => ({
            ok: true,
            value: {
                label: 'Live output',
                run: 'Run 3',
                x: [0, 1, 2, 3],
                y: [3, 1, -3, 8e-7],
                hints: POINT_HINTS,
                ...(invalidConstraints ? { constraints: { sampling: 'invalid-sampling' as Meaning['sampling'] } } : {})
            }
        });
        const { controller, notices } = makeController({ resolver });
        expect(await controller.chooseCsv('reference', memoryFile('reference.csv', SYNTHETIC_POINT_REFERENCE_CSV))).toBe(true);
        controller.setEvidence('reference', 'synthetic');
        controller.setMapping('reference', { kind: 'points', x: 0, y: 1, u: 2 });
        controller.setMeaning('reference', {
            ...POINT_MEANING,
            uncertaintyMeaning: 'absolute-standard'
        });
        controller.confirm('reference', true);
        expect(controller.selectCalculationRef(pointOutputRef(), { kind: 'single-chart' })).toBe(true);
        controller.setEvidence('calculation', 'synthetic');
        controller.confirm('calculation', true);
        const applied = controller.apply();
        expect(applied.ok).toBe(true);
        if (!applied.ok) {
            return;
        }
        invalidConstraints = true;
        expect(controller.refreshAvailability()).toBe(false);
        const snapshot = controller.getSnapshot();
        expect(snapshot.session.applied).toBe(applied.applied);
        expect(snapshot.session.draft.calculation.source.kind).toBe('');
        expect(snapshot.diverged).toBe(true);
        expect(snapshot.session.issues.some((entry) => entry.code === 'invalid-constraints')).toBe(true);
        expect(snapshot.session.notice).toMatch(/Unsupported sampling/i);
        expect(snapshot.session.notice).toMatch(/frozen snapshot/i);
        expect(notices.some((entry) => /Unsupported sampling/i.test(entry.message))).toBe(true);
    });

    it('preserves row and column metadata on analysis issues from apply', async () => {
        const { controller } = makeController({
            analysis: {
                analyse: () => ({
                    ok: false,
                    issues: [
                        {
                            code: 'compare-x-mismatch',
                            message: 'Row 2: the reference x and calculation x differ exactly.',
                            row: 2,
                            column: 3
                        }
                    ],
                    omitted: 0
                })
            }
        });
        await prepareCsvPair(controller);
        const result = controller.apply();
        expect(result.ok).toBe(false);
        if (result.ok) {
            return;
        }
        expect(result.code).toBe('analysis');
        expect(result.issues[0]).toMatchObject({
            code: 'compare-x-mismatch',
            row: 2,
            column: 3
        });
        expect(controller.getState().issues[0]).toMatchObject({
            code: 'compare-x-mismatch',
            row: 2,
            column: 3
        });
    });
});

describe('Scientific reference setup fixes: spectral, uncertainty type and grid compatibility', () => {
    it('requires explicit spectral declarations, rejects unsupported uncertainty types and allows non-spectral heat flux', async () => {
        const { controller } = makeController();
        await prepareCsvPair(controller);

        expect(controller.setMeaningField('reference', 'spectral', '')).toBe(true);
        expect(controller.confirm('reference', true)).toBe(true);
        let snapshot = controller.getSnapshot();
        expect(snapshot.canApply).toBe(false);
        expect(snapshot.validationIssues.some((entry) => entry.role === 'reference' && entry.code === 'missing-meaning-spectral')).toBe(
            true
        );
        expect(snapshot.validationIssues.some((entry) => entry.role === 'reference' && entry.code === 'meaning-spectral-required')).toBe(
            false
        );
        let result = controller.apply();
        expect(result.ok).toBe(false);
        expect(controller.getState().applied).toBeUndefined();

        expect(controller.setMeaningField('reference', 'spectral', 'not-a-declaration' as unknown as Meaning['spectral'])).toBe(true);
        expect(controller.confirm('reference', true)).toBe(true);
        snapshot = controller.getSnapshot();
        expect(snapshot.validationIssues.some((entry) => entry.role === 'reference' && entry.code === 'meaning-spectral-invalid')).toBe(
            true
        );
        expect(snapshot.canApply).toBe(false);

        expect(controller.setMeaningField('reference', 'spectral', 'non-spectral')).toBe(true);
        expect(controller.setMeaningField('reference', 'uncertaintyMeaning', 'relative-percent')).toBe(true);
        expect(controller.confirm('reference', true)).toBe(true);
        snapshot = controller.getSnapshot();
        const invalidUncertainty = snapshot.validationIssues.filter(
            (entry) => entry.role === 'reference' && entry.code === 'meaning-uncertainty-meaning-invalid'
        );
        expect(invalidUncertainty).toHaveLength(1);
        expect(invalidUncertainty[0].message).toMatch(/absolute standard/i);
        expect(invalidUncertainty[0].message).toMatch(/relative, percent/i);
        expect(snapshot.canApply).toBe(false);
        result = controller.apply();
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.issues.some((entry) => entry.code === 'meaning-uncertainty-meaning-invalid')).toBe(true);
        }
        expect(controller.getState().applied).toBeUndefined();

        expect(controller.setMeaningField('reference', 'uncertaintyMeaning', 'absolute-standard')).toBe(true);
        expect(controller.setMeaningField('reference', 'quantity', 'Heat flux')).toBe(true);
        expect(controller.setMeaningField('calculation', 'quantity', 'Heat flux')).toBe(true);
        expect(controller.confirm('reference', true)).toBe(true);
        expect(controller.confirm('calculation', true)).toBe(true);
        snapshot = controller.getSnapshot();
        expect(snapshot.validationIssues).toEqual([]);
        expect(snapshot.canApply).toBe(true);
        result = controller.apply();
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.applied.reference.meaning.spectral).toBe('non-spectral');
            expect(result.applied.reference.meaning.particle).toBeUndefined();
            expect(result.applied.reference.meaning.score).toBeUndefined();
            expect(result.applied.reference.meaning.uncertaintyMeaning).toBe('absolute-standard');
        }
    });

    it('rejects incompatible CSV grid/sampling in draft validation and apply while allowing cell-average points', async () => {
        const { controller } = makeController();
        await prepareCsvPair(controller);

        controller.setMeaning('reference', { ...POINT_MEANING, uncertaintyMeaning: 'absolute-standard', sampling: 'bin-integral' });
        controller.setMeaning('calculation', { ...POINT_MEANING, uncertaintyMeaning: '', sampling: 'bin-integral' });
        expect(controller.confirm('reference', true)).toBe(true);
        expect(controller.confirm('calculation', true)).toBe(true);
        let snapshot = controller.getSnapshot();
        expect(snapshot.canApply).toBe(false);
        const incompatible = snapshot.validationIssues.filter(
            (entry) => entry.role === 'reference' && entry.code === 'grid-sampling-incompatible'
        );
        expect(incompatible).toHaveLength(1);
        expect(incompatible[0].message).toMatch(/bin-integral/i);
        expect(incompatible[0].message).toMatch(/points grid/i);
        let result = controller.apply();
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.issues.some((entry) => entry.code === 'grid-sampling-incompatible')).toBe(true);
        }
        expect(controller.getState().applied).toBeUndefined();

        controller.setMeaning('reference', { ...POINT_MEANING, uncertaintyMeaning: 'absolute-standard', sampling: 'cell-average' });
        controller.setMeaning('calculation', { ...POINT_MEANING, uncertaintyMeaning: '', sampling: 'cell-average' });
        expect(controller.confirm('reference', true)).toBe(true);
        expect(controller.confirm('calculation', true)).toBe(true);
        snapshot = controller.getSnapshot();
        expect(snapshot.validationIssues).toEqual([]);
        expect(snapshot.canApply).toBe(true);
        result = controller.apply();
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.applied.reference.grid.kind).toBe('points');
            expect(result.applied.reference.meaning.sampling).toBe('cell-average');
        }
    });

    it('accepts only supported spectral and uncertainty enums in constraints and ignores unsupported hints', () => {
        let revision = 0;
        const selectWith = (
            constraints: Partial<Meaning> | undefined,
            hints: Partial<Meaning>
        ): { readonly controller: ReturnType<typeof makeController>['controller']; readonly selected: boolean } => {
            const resolver: ResolveCalculation = () => ({
                ok: true,
                value: {
                    label: 'Live output',
                    run: 'Run 3',
                    x: [0, 1, 2, 3],
                    y: [3, 1, -3, 8e-7],
                    hints,
                    ...(constraints ? { constraints } : {})
                }
            });
            const { controller } = makeController({ resolver });
            controller.selectCalculationRef(pointOutputRef(`enum-${++revision}`), { kind: 'single-chart' });
            return { controller, selected: controller.getState().draft.calculation.source.kind !== '' };
        };

        const valid = selectWith({ sampling: 'point', spectral: 'non-spectral', uncertaintyMeaning: 'absolute-standard' }, POINT_HINTS);
        expect(valid.selected).toBe(true);
        expect(valid.controller.getState().issues).toEqual([]);
        expect(valid.controller.getState().draft.calculation.meaning.spectral).toBe('non-spectral');
        expect(valid.controller.getState().draft.calculation.meaning.uncertaintyMeaning).toBe('absolute-standard');
        expect(valid.controller.setMeaningField('calculation', 'spectral', 'spectral')).toBe(false);
        expect(valid.controller.setMeaningField('calculation', 'uncertaintyMeaning', '')).toBe(false);

        const badSpectral = selectWith({ spectral: 'not-a-type' as unknown as Meaning['spectral'] }, POINT_HINTS);
        expect(badSpectral.selected).toBe(false);
        expect(badSpectral.controller.getState().draft.calculation.source.kind).toBe('');
        expect(badSpectral.controller.getState().issues[0]?.code).toBe('invalid-constraints');
        expect(badSpectral.controller.getState().issues[0]?.message).toMatch(/Unsupported data type in source metadata/i);

        const badUncertainty = selectWith(
            { uncertaintyMeaning: 'relative-percent' as unknown as Meaning['uncertaintyMeaning'] },
            POINT_HINTS
        );
        expect(badUncertainty.selected).toBe(false);
        expect(badUncertainty.controller.getState().draft.calculation.source.kind).toBe('');
        expect(badUncertainty.controller.getState().issues[0]?.code).toBe('invalid-constraints');
        expect(badUncertainty.controller.getState().issues[0]?.message).toMatch(/Unsupported uncertainty type in source metadata/i);

        const ignoredHints = selectWith(undefined, {
            ...POINT_HINTS,
            spectral: 'mystery' as unknown as Meaning['spectral'],
            uncertaintyMeaning: 'relative-percent' as unknown as Meaning['uncertaintyMeaning']
        });
        expect(ignoredHints.selected).toBe(true);
        expect(ignoredHints.controller.getState().issues).toEqual([]);
        expect(ignoredHints.controller.getState().draft.calculation.meaning.spectral).toBe('');
        expect(ignoredHints.controller.getState().draft.calculation.meaning.uncertaintyMeaning).toBe('');
        expect(ignoredHints.controller.getSnapshot().calculationPreview?.hints).not.toHaveProperty('spectral');
        expect(ignoredHints.controller.getSnapshot().calculationPreview?.hints).not.toHaveProperty('uncertaintyMeaning');
    });

    it('invalidates refreshAvailability when resolver constraints use unsupported spectral or uncertainty enums', async () => {
        const cases = [
            { field: 'spectral', value: 'not-a-type', notice: /Unsupported data type/i },
            { field: 'uncertaintyMeaning', value: 'relative-percent', notice: /Unsupported uncertainty type/i }
        ] as const;
        for (const entry of cases) {
            let invalid = false;
            const resolver: ResolveCalculation = () => ({
                ok: true,
                value: {
                    label: 'Live output',
                    run: 'Run 3',
                    x: [0, 1, 2, 3],
                    y: [3, 1, -3, 8e-7],
                    hints: POINT_HINTS,
                    ...(invalid ? { constraints: { [entry.field]: entry.value } as unknown as Partial<Meaning> } : {})
                }
            });
            const { controller, notices } = makeController({ resolver });
            expect(await controller.chooseCsv('reference', memoryFile('reference.csv', SYNTHETIC_POINT_REFERENCE_CSV))).toBe(true);
            controller.setEvidence('reference', 'synthetic');
            controller.setMapping('reference', { kind: 'points', x: 0, y: 1, u: 2 });
            controller.setMeaning('reference', { ...POINT_MEANING, uncertaintyMeaning: 'absolute-standard' });
            controller.confirm('reference', true);
            expect(controller.selectCalculationRef(pointOutputRef(`refresh-enum-${entry.field}`), { kind: 'single-chart' })).toBe(true);
            controller.setEvidence('calculation', 'synthetic');
            controller.confirm('calculation', true);
            const applied = controller.apply();
            expect(applied.ok).toBe(true);
            if (!applied.ok) {
                continue;
            }
            invalid = true;
            expect(controller.refreshAvailability()).toBe(false);
            const snapshot = controller.getSnapshot();
            expect(snapshot.session.applied).toBe(applied.applied);
            expect(snapshot.session.draft.calculation.source.kind).toBe('');
            expect(snapshot.diverged).toBe(true);
            expect(snapshot.session.issues.some((issue) => issue.code === 'invalid-constraints')).toBe(true);
            expect(snapshot.session.notice).toMatch(entry.notice);
            expect(snapshot.session.notice).toMatch(/frozen snapshot/i);
            expect(notices.some((notice) => entry.notice.test(notice.message))).toBe(true);
        }
    });
});
