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
import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createDefaultFestimState, type FestimCfdImport, type FestimState } from '../../../../common/festim-state-schema';
import type { CfdHandoffPreviewResult } from '../../../../common/festim-protocol';
import { CFD_DIFFUSIVITY_ACTION } from './cfd-handoff-model';
import { CfdHandoffDialog, CfdHandoffPreviewDetails, type CfdHandoffDialogProps } from './cfd-handoff-dialog';

// The shared component barrel pulls in Theia widget styles that need a DOM.
// This static-render test only needs the structured content, so the shared
// components are replaced with structural stand-ins.
vi.mock('nuke-essentials/lib/theme/browser/components', async () => {
    const react = await import('react');
    const children = (props: { children?: React.ReactNode }) => react.createElement(react.Fragment, null, props.children);
    return {
        Tooltip: children,
        NukeDialog: (props: { title?: React.ReactNode; children?: React.ReactNode; footer?: React.ReactNode; className?: string }) =>
            react.createElement(
                'div',
                { className: props.className },
                react.createElement('span', null, props.title),
                props.children,
                props.footer
            ),
        NukeSection: (props: { title?: React.ReactNode; children?: React.ReactNode }) =>
            react.createElement('section', null, react.createElement('span', null, props.title), props.children),
        NukeFormRow: (props: { label?: React.ReactNode; hint?: React.ReactNode; children?: React.ReactNode }) =>
            react.createElement(
                'div',
                null,
                react.createElement('span', null, props.label),
                react.createElement('span', null, props.hint),
                props.children
            ),
        NukeSelect: (props: {
            ariaLabel?: string;
            value?: string;
            options: ReadonlyArray<{ value: string; label: string }>;
            placeholder?: string;
        }) =>
            react.createElement(
                'select',
                { 'aria-label': props.ariaLabel, 'data-value': props.value, 'data-placeholder': props.placeholder },
                props.options.map((option) => react.createElement('option', { key: option.value, value: option.value }, option.label))
            ),
        NukeCheckbox: (props: { ariaLabel?: string; children?: React.ReactNode }) =>
            react.createElement(
                'label',
                null,
                react.createElement('input', { type: 'checkbox', 'aria-label': props.ariaLabel }),
                props.children
            )
    };
});

const CFD_CHECKPOINT = 'channel.cfd-fields.h5';
const CFD_MESH = 'channel.cfd-mesh.xdmf';

function eligibleState(): FestimState {
    const state = createDefaultFestimState();
    state.metadata.name = 'CFD channel';
    state.materials.push({ id: 1, name: 'FLiBe', d0: 1e-7, eD: 0.2, solubilityLaw: 'sievert' });
    state.species.push({ id: 1, name: 'H', mobile: true });
    state.subdomains.push({ id: 1, kind: 'volume', materialId: 1 });
    state.subdomains.push({ id: 1, kind: 'surface' });
    state.temperature.push({ id: 1, kind: 'constant', value: 500 });
    return state;
}

function cfdImport(): FestimCfdImport {
    return {
        id: 1,
        casePath: 'channel.foam',
        sourceTime: 2.5,
        region: 'default',
        cellType: 'hexahedron',
        cellCount: 512,
        meshFile: CFD_MESH,
        facetFile: CFD_MESH,
        checkpointFile: CFD_CHECKPOINT,
        fields: { velocity: 'U', temperature: 'T', turbulentViscosity: 'nut', source: 'tritProd', diffusivity: 'D_eff' },
        source: { kind: 'particle', name: 'tritProd', unit: '1/m^3/s', scale: 1, speciesId: 1, volumeId: 1 },
        diffusivity: { materialId: 1, speciesId: 1, turbulentSchmidtNumber: 0.5, stabilizationDelta: 0.1, includeStabilization: true },
        patches: [{ name: 'inlet', type: 'patch', tag: 1 }],
        importedAt: '2026-01-01T00:00:00.000Z'
    };
}

function importedState(): FestimState {
    const state = eligibleState();
    state.mesh = [{ id: 1, kind: 'xdmf', volumeFile: CFD_MESH, facetFile: CFD_MESH, coordinateSystem: 'cartesian', meshDimension: 3 }];
    state.cfd = [cfdImport()];
    return state;
}

function previewFixture(): CfdHandoffPreviewResult {
    return {
        success: true,
        inspection: {
            success: true,
            times: [0, 2.5],
            regions: ['default'],
            cellType: 'hexahedron',
            cellCount: 512,
            fields: ['U', 'T', 'nut', 'tritProd'],
            patches: [{ name: 'inlet', type: 'patch', tag: 1 }],
            warnings: []
        },
        fields: [
            { role: 'velocity', name: 'U', unit: 'm/s', min: 0, max: 1, mean: 0.5 },
            { role: 'diffusivity', name: 'D_eff', unit: 'm^2/s', min: 1e-7, max: 2e-7, mean: 1.5e-7 }
        ],
        patches: [{ name: 'inlet', type: 'patch', tag: 1 }],
        findings: [{ severity: 'warning', category: 'materials', code: 'cfd.multi-species', message: 'Check the diffusivity species.' }],
        changes: [{ path: 'mesh.0', description: 'Attach the CFD XDMF mesh' }]
    };
}

function dialogProps(overrides: Partial<CfdHandoffDialogProps> = {}): CfdHandoffDialogProps {
    return {
        state: eligibleState(),
        workingDirectory: '/workspace/case',
        projectPath: '/workspace/case.nuke-festim',
        onCancel: () => undefined,
        onApplied: () => undefined,
        preview: async () => previewFixture(),
        apply: async () => ({ success: false, fields: [], findings: [], changedPaths: [] }),
        ...overrides
    };
}

function renderDialog(overrides: Partial<CfdHandoffDialogProps> = {}): string {
    return renderToStaticMarkup(<CfdHandoffDialog {...dialogProps(overrides)} />);
}

/** The opening tag of the button with the given visible label. */
function buttonTag(markup: string, label: string): string {
    const end = markup.indexOf(`>${label}</button>`);
    expect(end).toBeGreaterThanOrEqual(0);
    const start = markup.lastIndexOf('<button', end);
    return markup.slice(start, end);
}

describe('CFD handoff dialog', () => {
    it('renders the title, subtitle, and every body section', () => {
        const markup = renderDialog();

        expect(markup).toContain('Import OpenFOAM fields');
        expect(markup).toContain('Same-mesh velocity, temperature, turbulent viscosity, and source fields');
        expect(markup).toContain('festim-cfd-handoff-dialog');
        for (const section of ['Case', 'Mesh', 'Fields', 'Diffusivity', 'Patches', 'Preview']) {
            expect(markup).toContain(`>${section}</span>`);
        }
        expect(markup).toContain('role="status"');
        expect(markup).toContain('No case selected');
    });

    it('disables Preview without a case and keeps Apply disabled until a confirmed preview', () => {
        const markup = renderDialog({ workingDirectory: undefined });

        expect(buttonTag(markup, 'Preview')).toContain('disabled');
        expect(buttonTag(markup, 'Apply')).toContain('disabled');
        expect(markup).toContain('Save the FESTIM project before applying');
    });

    it('enables Preview for a re-import case and keeps Apply disabled without a preview', () => {
        const markup = renderDialog({ state: importedState() });

        expect(buttonTag(markup, 'Preview')).not.toContain('disabled');
        expect(buttonTag(markup, 'Apply')).toContain('disabled');
        expect(markup).toContain('The existing CFD mesh is reused; only fields are updated.');
    });

    it('shows the source mapping controls for an imported case', () => {
        const markup = renderDialog({ state: importedState() });

        expect(markup).toContain('Source kind');
        expect(markup).toContain('Source name');
        expect(markup).toContain('Target species');
        expect(markup).toContain('Target volume');
        expect(markup).toContain('aria-label="CFD source field"');
        expect(markup).toContain('tritProd');
    });

    it('offers the material and species selectors for the CFD diffusivity', () => {
        const markup = renderDialog();

        expect(markup).toContain('aria-label="CFD diffusivity material"');
        expect(markup).toContain('aria-label="CFD diffusivity species"');
        expect(markup).toContain('FLiBe (#1)');
        expect(markup).toContain('D_eff = D_fickian(T) + nut/Sc_t + delta');
    });

    it('shows the exact recovery action and keeps Apply disabled without an eligible pair', () => {
        const state = eligibleState();
        state.materials = [{ id: 1, name: 'No pair' }];
        const markup = renderDialog({ state });

        expect(markup).toContain(CFD_DIFFUSIVITY_ACTION);
        expect(buttonTag(markup, 'Apply')).toContain('disabled');
    });

    it('shows the different-mesh error without offering a mesh replacement', () => {
        const state = eligibleState();
        state.mesh = [{ id: 4, kind: 'mesh1d', vertices: [0, 1] }];
        const markup = renderDialog({ state });

        expect(markup).toContain('A different existing mesh blocks the import');
        expect(markup).toContain('Create a new FESTIM project for this CFD case');
        expect(markup).not.toContain('Replace mesh');
        expect(buttonTag(markup, 'Apply')).toContain('disabled');
    });

    it('renders preview findings, field ranges, patches, and planned changes', () => {
        const markup = renderToStaticMarkup(<CfdHandoffPreviewDetails preview={previewFixture()} />);

        expect(markup).toContain('warning (1)');
        expect(markup).toContain('Check the diffusivity species.');
        expect(markup).toContain('Velocity (m/s)');
        expect(markup).toContain('D_eff (m^2/s)');
        expect(markup).toContain('1.000e-7');
        expect(markup).toContain('inlet');
        expect(markup).toContain('mesh.0');
        expect(markup).toContain('Attach the CFD XDMF mesh');
        expect(markup).toContain('ready');
    });
});
