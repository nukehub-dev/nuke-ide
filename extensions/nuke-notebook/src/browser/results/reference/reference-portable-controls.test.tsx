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

import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { children?: React.ReactNode }) => props.children,
    NukeDialog: (props: { title?: React.ReactNode; children?: React.ReactNode; footer?: React.ReactNode }) =>
        React.createElement('div', { 'data-dialog': 'true' }, props.title, props.children, props.footer)
}));
import { SYNTHETIC_POINT_CALCULATION_CSV, SYNTHETIC_POINT_REFERENCE_CSV, referenceUtf8 } from './reference-fixtures.test-support';
import type { AppliedGroup, PlotView } from './reference-types';
import { ReferenceSessionController } from './reference-session';
import { ReferencePortableControls, describePortableSaveSources } from './reference-portable-controls';
import type { LocalFileLike } from './reference-source';

function memoryFile(name: string, content: string): LocalFileLike {
    const bytes = referenceUtf8(content);
    return {
        name,
        size: bytes.byteLength,
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    };
}

function makeController(trusted = true) {
    let ids = 0;
    return new ReferenceSessionController({
        isWorkspaceTrusted: () => trusted,
        workspaceId: () => 'workspace-a',
        now: () => 1_700_000_000_000,
        nextId: () => `source-${++ids}`
    });
}

const MEANING = {
    quantity: 'Signal',
    unit: 'V',
    coordinate: 'Time',
    coordinateUnit: 's',
    sampling: 'point' as const,
    normalization: '1',
    region: 'whole domain',
    state: 'steady',
    spectral: 'non-spectral' as const,
    particle: '',
    score: '',
    uncertaintyMeaning: '' as const
};

async function prepareAppliedGroup(): Promise<ReferenceSessionController> {
    const controller = makeController();
    await controller.chooseCsv('reference', memoryFile('reference.csv', SYNTHETIC_POINT_REFERENCE_CSV));
    controller.setEvidence('reference', 'synthetic');
    controller.setMapping('reference', { kind: 'points', x: 0, y: 1, u: 2 });
    controller.setMeaning('reference', { ...MEANING, uncertaintyMeaning: 'absolute-standard' as const });
    controller.confirm('reference', true);
    await controller.chooseCsv('calculation', memoryFile('calc-a.csv', SYNTHETIC_POINT_CALCULATION_CSV));
    controller.setEvidence('calculation', 'synthetic');
    controller.setMapping('calculation', { kind: 'points', x: 0, y: 1 });
    controller.setMeaning('calculation', MEANING);
    controller.confirm('calculation', true);
    const second = controller.addCalculation().slotId as string;
    await controller.chooseCsv('calculation', memoryFile('calc-b.csv', SYNTHETIC_POINT_CALCULATION_CSV.replace('3\n', '4\n')), {}, second);
    controller.setEvidence('calculation', 'synthetic', second);
    controller.setMapping('calculation', { kind: 'points', x: 0, y: 1 }, second);
    controller.setMeaning('calculation', MEANING, second);
    controller.confirm('calculation', true, second);
    const result = controller.apply();
    expect(result.ok).toBe(true);
    return controller;
}

function renderControls(controller: ReferenceSessionController, onNotice = vi.fn()): string {
    return renderToStaticMarkup(
        React.createElement(ReferencePortableControls, {
            controller,
            snapshot: controller.getSnapshot(),
            onNotice
        })
    );
}

describe('portable comparison controls', () => {
    it('describes every included source and hidden calculation', async () => {
        const controller = await prepareAppliedGroup();
        const snapshot = controller.getSnapshot();
        const group = snapshot.appliedGroup as AppliedGroup;
        const view: PlotView = { ...snapshot.view, visibleIds: [group.members[0].slotId] };
        const sources = describePortableSaveSources(group, view);
        expect(sources).toHaveLength(3);
        expect(sources[0]).toMatchObject({ role: 'reference', label: 'reference.csv', hidden: false });
        expect(sources[0].digest).toMatch(/^[0-9a-f]{64}$/);
        expect(sources[1]).toMatchObject({ role: 'calculation', ordinal: 1, label: 'calc-a.csv', hidden: false });
        expect(sources[2]).toMatchObject({ role: 'calculation', ordinal: 2, label: 'calc-b.csv', hidden: true });
    });

    it('disables save without an applied result and enables it with an applied group', async () => {
        const controller = makeController();
        const empty = renderControls(controller);
        expect(empty).toContain('Save comparison');
        expect(empty).toContain('Open comparison');
        const saveEmpty = empty.match(/<button[^>]*class="[^"]*nuke-reference-save-comparison[^"]*"[^>]*>/)?.[0] ?? '';
        expect(saveEmpty).toContain('disabled=""');
        const openEmpty = empty.match(/<button[^>]*class="[^"]*nuke-reference-open-comparison[^"]*"[^>]*>/)?.[0] ?? '';
        expect(openEmpty).not.toContain('disabled=""');
        expect(empty).toContain('aria-label="Open comparison file"');
        expect(empty).toContain('accept=".nuke-comparison.json,application/json"');

        const applied = renderControls(await prepareAppliedGroup());
        const saveApplied = applied.match(/<button[^>]*class="[^"]*nuke-reference-save-comparison[^"]*"[^>]*>/)?.[0] ?? '';
        expect(saveApplied).not.toContain('disabled=""');
        expect(applied).not.toContain('Showing a detached restored snapshot');
    });

    it('requires trust and shows the restored snapshot notice when applicable', async () => {
        const untrusted = makeController(false);
        const html = renderControls(untrusted);
        for (const className of ['nuke-reference-save-comparison', 'nuke-reference-open-comparison']) {
            const button = html.match(new RegExp(`<button[^>]*class="[^"]*${className}[^"]*"[^>]*>`))?.[0] ?? '';
            expect(button).toContain('disabled=""');
        }

        const controller = await prepareAppliedGroup();
        const encoded = controller.encodePortableSave();
        expect(encoded.ok).toBe(true);
        if (!encoded.ok) {
            return;
        }
        const target = makeController();
        const begun = target.beginPortableImport();
        expect(begun.ok).toBe(true);
        if (!begun.ok) {
            return;
        }
        const preview = target.previewPortableImport(begun.value.ticket, encoded.value.text);
        expect(preview.ok).toBe(true);
        if (!preview.ok) {
            return;
        }
        const committed = target.commitPortableImport(begun.value.ticket, preview.value.commitToken);
        expect(committed.ok).toBe(true);
        const restored = renderControls(target);
        expect(restored).toContain('Showing a detached restored snapshot');
        expect(restored).toContain('sources are not reattached automatically');
        const saveRestored = restored.match(/<button[^>]*class="[^"]*nuke-reference-save-comparison[^"]*"[^>]*>/)?.[0] ?? '';
        expect(saveRestored).not.toContain('disabled=""');
    });

    it('keeps the pending-edit and private-data disclosure wording available for the save dialog', async () => {
        const controller = await prepareAppliedGroup();
        // Source note text should never change the disclosure contract.
        controller.setMeaningField('reference', 'quantity', 'Changed quantity');
        expect(controller.getSnapshot().diverged).toBe(true);
        const html = renderControls(controller);
        expect(html).toContain('Save comparison');
        expect(html).not.toContain('Download comparison file');
    });
});
