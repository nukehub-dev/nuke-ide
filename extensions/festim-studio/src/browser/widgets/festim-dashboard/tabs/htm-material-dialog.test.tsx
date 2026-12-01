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
import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { HtmMaterialCardResult, HtmPropertyEntry } from '../../../../common/festim-protocol';
import { HtmMaterialPanel, type HtmMaterialPanelProps } from './htm-material-dialog';

// The shared component barrel pulls in Theia widget styles that need a DOM.
// This static-render test only needs the structured content, so the shared
// components are replaced with structural stand-ins.
vi.mock('nuke-essentials/lib/theme/browser/components', async () => {
    const react = await import('react');
    const children = (props: { children?: React.ReactNode }) => react.createElement(react.Fragment, null, props.children);
    return {
        Tooltip: children,
        NukeDialog: (props: { title?: React.ReactNode; children?: React.ReactNode }) =>
            react.createElement('div', null, react.createElement('span', null, props.title), props.children),
        NukeEmptyState: (props: {
            title?: React.ReactNode;
            message?: React.ReactNode;
            hint?: React.ReactNode;
            children?: React.ReactNode;
        }) =>
            react.createElement(
                'div',
                null,
                react.createElement('span', null, props.title),
                react.createElement('span', null, props.message),
                react.createElement('span', null, props.hint),
                props.children
            ),
        NukeSearchInput: (props: { value?: string; ariaLabel?: string; placeholder?: string }) =>
            react.createElement('input', { value: props.value, 'aria-label': props.ariaLabel, placeholder: props.placeholder }),
        NukeFormRow: (props: { label?: React.ReactNode; hint?: React.ReactNode; children?: React.ReactNode }) =>
            react.createElement(
                'div',
                null,
                react.createElement('span', null, props.label),
                react.createElement('span', null, props.hint),
                props.children
            ),
        NukeSelect: (props: { ariaLabel?: string; options: ReadonlyArray<{ value: string; label: string }> }) =>
            react.createElement(
                'select',
                { 'aria-label': props.ariaLabel },
                props.options.map((option) => react.createElement('option', { key: option.value, value: option.value }, option.label))
            )
    };
});

const DIFFUSIVITY: HtmPropertyEntry = {
    id: 'diffusivity:115',
    property: 'diffusivity',
    material: 'tungsten',
    source: 'frauenfelder_solution_1969',
    author: 'frauenfelder',
    year: 1969,
    isotope: 'H',
    preExp: 4.1e-7,
    actEnergy: 0.3902769381762084,
    units: { preExp: 'm^2/s', actEnergy: 'eV' },
    upstreamUnits: { preExp: 'meter ** 2 / second', actEnergy: 'electron_volt / particle' },
    citation: 'Frauenfelder, R. (1969) Solution and Diffusion of Hydrogen in Tungsten. doi:10.1116/1.1492699',
    doi: '10.1116/1.1492699'
};

const SOLUBILITY: HtmPropertyEntry = {
    ...DIFFUSIVITY,
    id: 'solubility:84',
    property: 'solubility',
    law: 'sievert',
    preExp: 8.883898300093707e23,
    actEnergy: 1.0407385018032225,
    units: { preExp: 'm^-3 Pa^-0.5', actEnergy: 'eV' }
};

const CARD: HtmMaterialCardResult = {
    success: true,
    version: '0.18.4',
    card: {
        name: 'tungsten',
        d0: 4.1e-7,
        eD: 0.3902769381762084,
        kS0: 8.883898300093707e23,
        eKS: 1.0407385018032225,
        solubilityLaw: 'sievert',
        citations: [DIFFUSIVITY.citation],
        source: 'h_transport_materials 0.18.4',
        htmVersion: '0.18.4',
        warnings: ['Sievert law: K_S is in atoms m^-3 Pa^-0.5; FESTIM applies P = (c/K_S)^2.']
    }
};

function panelProps(overrides: Partial<HtmMaterialPanelProps> = {}): HtmMaterialPanelProps {
    return {
        query: '',
        list: {
            success: true,
            version: '0.18.4',
            total: 1,
            materials: [{ name: 'tungsten', diffusivities: 30, solubilities: 4, permeabilities: 18, cardable: true }]
        },
        selectedMaterial: 'tungsten',
        properties: {
            success: true,
            material: 'tungsten',
            diffusivities: [DIFFUSIVITY],
            solubilities: [SOLUBILITY],
            permeabilities: [],
            cardReady: true
        },
        diffusivityId: DIFFUSIVITY.id,
        solubilityId: SOLUBILITY.id,
        card: CARD,
        target: 'new',
        materials: [],
        onQueryChange: vi.fn(),
        onSelectMaterial: vi.fn(),
        onSelectDiffusivity: vi.fn(),
        onSelectSolubility: vi.fn(),
        onTargetChange: vi.fn(),
        ...overrides
    };
}

describe('HtmMaterialPanel', () => {
    it('renders the fake material list, property entries, citations, units, and card preview', () => {
        const html = renderToStaticMarkup(<HtmMaterialPanel {...panelProps()} />);

        expect(html).toContain('tungsten');
        expect(html).toContain('30 D · 4 K · 18 P');
        expect(html).toContain('frauenfelder · 1969 · isotope H');
        expect(html).toContain('m^2/s');
        expect(html).toContain('m^-3 Pa^-0.5');
        expect(html).toContain('doi:10.1116/1.1492699');
        expect(html).toContain('New material');
        expect(html).toContain('Sievert law');
    });

    it('shows the not-installed state with the pip install suggestion', () => {
        const html = renderToStaticMarkup(
            <HtmMaterialPanel
                {...panelProps({
                    list: {
                        success: false,
                        missingPackage: 'h_transport_materials',
                        installHint: 'python -m pip install "h-transport-materials>=0.18,<0.19"',
                        error: 'h_transport_materials is not installed.'
                    },
                    selectedMaterial: undefined,
                    properties: undefined,
                    diffusivityId: undefined,
                    solubilityId: undefined,
                    card: undefined
                })}
            />
        );

        expect(html).toContain('h_transport_materials is not installed');
        expect(html).toContain('python -m pip install');
        expect(html).toContain('h-transport-materials&gt;=0.18,&lt;0.19');
    });

    it('renders the ambiguity error without a preview when entries need a choice', () => {
        const html = renderToStaticMarkup(
            <HtmMaterialPanel
                {...panelProps({
                    diffusivityId: undefined,
                    solubilityId: undefined,
                    card: {
                        success: false,
                        code: 'ambiguous',
                        property: 'diffusivity',
                        error: '30 diffusivity entries exist for tungsten; select one before using the card.',
                        candidates: [DIFFUSIVITY]
                    }
                })}
            />
        );

        expect(html).toContain('30 diffusivity entries exist');
        expect(html).not.toContain('Use values');
    });
});
