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
import { createDefaultFestimState, type FestimState, type FestimVelocityField } from '../../../../common/festim-state-schema';
import { DriftTab } from './drift-tab';

// The shared component barrel pulls in Theia widget styles that need a DOM.
// This static-render test only needs the labelled controls, so the shared
// components are replaced with structural stand-ins.
vi.mock('nuke-essentials/lib/theme/browser/components', async () => {
    const react = await import('react');
    const children = (props: { children?: React.ReactNode }) => react.createElement(react.Fragment, null, props.children);
    const withChildren = (tag: string) => (props: { children?: React.ReactNode }) => react.createElement(tag, null, props.children);
    return {
        Tooltip: children,
        NukeCheckbox: children,
        NukeDialog: (props: { title?: React.ReactNode; children?: React.ReactNode }) =>
            react.createElement('div', null, react.createElement('span', null, props.title), props.children),
        NukeEmptyState: (props: { title?: React.ReactNode; message?: React.ReactNode }) =>
            react.createElement(
                'div',
                null,
                react.createElement('span', null, props.title),
                react.createElement('span', null, props.message)
            ),
        NukeFormRow: (props: { label?: React.ReactNode; hint?: React.ReactNode; children?: React.ReactNode }) =>
            react.createElement(
                'div',
                null,
                react.createElement('span', null, props.label),
                react.createElement('span', null, props.hint),
                props.children
            ),
        NukePanel: withChildren('section'),
        NukeSection: (props: { title?: React.ReactNode; children?: React.ReactNode }) =>
            react.createElement('section', null, react.createElement('span', null, props.title), props.children),
        NukeSelect: (props: { ariaLabel?: string; options: ReadonlyArray<{ value: string; label: string }> }) =>
            react.createElement(
                'select',
                { 'aria-label': props.ariaLabel },
                props.options.map((option) => react.createElement('option', { key: option.value, value: option.value }, option.label))
            )
    };
});

function driftState(velocity: FestimVelocityField, meshDimension: number): FestimState {
    const state = createDefaultFestimState();
    state.mesh.push({
        id: 1,
        kind: 'xdmf',
        volumeFile: 'volume.xdmf',
        facetFile: 'facet.xdmf',
        coordinateSystem: 'cartesian',
        meshDimension
    });
    state.materials.push({ id: 1, name: 'Diffusion medium', d0: 1, eD: 0 });
    state.subdomains.push({ id: 1, kind: 'volume', materialId: 1 });
    state.subdomains.push({ id: 1, kind: 'surface' });
    state.species.push({ id: 1, name: 'H', mobile: true });
    state.temperature.push({ id: 1, kind: 'constant', value: 500 });
    state.driftTerms.push({
        id: 1,
        kind: 'advection',
        speciesId: 1,
        subdomainId: 1,
        velocity,
        velocityMagnitude: 0.001
    });
    return state;
}

function renderDrift(state: FestimState): string {
    return renderToStaticMarkup(<DriftTab state={state} onChange={() => undefined} />);
}

describe('Drift tab velocity modes', () => {
    it('renders the mode picker and one expression input per 2D ambient dimension', () => {
        const markup = renderDrift(
            driftState(
                {
                    kind: 'expression',
                    args: ['x'],
                    components: ['-4 * 0.001 * x[1] * (x[1] - 1)', '0.0']
                },
                2
            )
        );
        expect(markup).toContain('Time callable');
        expect(markup).toContain('Spatial expression');
        expect(markup).toContain('Uploaded function');
        expect(markup).toContain('Velocity x (m/s)');
        expect(markup).toContain('Velocity y (m/s)');
        expect(markup).not.toContain('Velocity z (m/s)');
        expect(markup).toContain('x[0]');
        expect(markup).toContain('x[1]');
        expect(markup).toContain('Velocity expression for AdvectionTerm 1 component 0');
        expect(markup).toContain('Velocity expression for AdvectionTerm 1 component 1');
        expect(markup).toContain('-4 * 0.001 * x[1] * (x[1] - 1)');
    });

    it('renders three component inputs on a 3D mesh', () => {
        const markup = renderDrift(driftState({ kind: 'expression', args: ['x'], components: ['0.0', '0.0', '0.0'] }, 3));
        expect(markup).toContain('Velocity x (m/s)');
        expect(markup).toContain('Velocity y (m/s)');
        expect(markup).toContain('Velocity z (m/s)');
        expect(markup).toContain('x[2]');
        expect(markup).toContain('Velocity expression for AdvectionTerm 1 component 2');
    });

    it('keeps the time-callable and uploaded-function editors', () => {
        const callable = renderDrift(driftState({ kind: 'callable-t', expr: 'field', args: ['t'] }, 2));
        expect(callable).toContain('callable(t) body');
        expect(callable).toContain('Velocity callable for AdvectionTerm 1');
        expect(callable).not.toContain('Velocity x (m/s)');

        const uploaded = renderDrift(driftState({ kind: 'fem-function', filename: 'fields/velocity.bp' }, 2));
        expect(uploaded).toContain('Checkpoint file');
        expect(uploaded).toContain('fields/velocity.bp');
        expect(uploaded).toContain('Advection 1 velocity checkpoint');
        expect(uploaded).not.toContain('Velocity x (m/s)');
    });
});
