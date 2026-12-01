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
    VIZ_RECIPE_MAX_COMPARE_FILES,
    VIZ_RECIPE_MAX_STEPS,
    formatVizRecipePreview,
    isVizRecipeWriteStep,
    previewVizRecipe,
    validateVizRecipe,
    vizRecipeStepRisk,
    type VizRecipeStep
} from './visualizer-recipes';

const roots = ['/workspace'];

function validate(steps: unknown) {
    return validateVizRecipe({ steps }, { workspaceRoots: roots });
}

describe('visualizer recipe validation', () => {
    it('accepts every supported step shape', () => {
        const steps: VizRecipeStep[] = [
            { kind: 'open', filePath: '/workspace/statepoint.100.h5' },
            { kind: 'colorBy', field: 'flux-mean', palette: 'viridis' },
            { kind: 'camera', preset: 'iso', fit: true },
            { kind: 'clip', axis: 'x', position: 0.5, invert: true },
            { kind: 'probe' },
            {
                kind: 'compare',
                files: ['/workspace/a.vtk', '/workspace/b.vtk', '/workspace/c.vtk', '/workspace/d.vtk'],
                layout: '2x2'
            },
            { kind: 'capture', format: 'webp', caption: 'Cutaway' },
            { kind: 'analyze', mode: 'statepoint', metric: 'k-eff' }
        ];

        const validation = validateVizRecipe({ steps }, { workspaceRoots: roots });
        const preview = previewVizRecipe({ steps }, { workspaceRoots: roots });

        expect(validation).toEqual({
            ok: true,
            errors: [],
            warnings: ['steps[4]: a probe without a point opens the probe tool instead of sampling a value.']
        });
        expect(preview.ok).toBe(true);
        expect(preview.steps).toHaveLength(steps.length);
        expect(preview.readStepCount).toBe(5);
        expect(preview.writeStepCount).toBe(3);
        expect(preview.hasWrites).toBe(true);
        expect(preview.recipe?.steps[3]).toEqual({ kind: 'clip', axis: 'x', position: 0.5, invert: true });
    });

    it('rejects an empty recipe', () => {
        const validation = validate([]);

        expect(validation.ok).toBe(false);
        expect(validation.errors).toEqual(['steps must contain at least one step.']);
    });

    it('rejects a missing steps array', () => {
        expect(validateVizRecipe({}, { workspaceRoots: roots }).errors).toEqual(['steps must be an array.']);
        expect(validateVizRecipe(null, { workspaceRoots: roots }).errors).toEqual(['steps must be an array.']);
    });

    it('caps the step count', () => {
        const steps = Array.from({ length: VIZ_RECIPE_MAX_STEPS + 1 }, () => ({ kind: 'camera', fit: true }));

        const validation = validate(steps);

        expect(validation.ok).toBe(false);
        expect(validation.errors).toContain(`steps must contain at most ${VIZ_RECIPE_MAX_STEPS} steps.`);
    });

    it('rejects relative, outside-workspace, and rootless file paths', () => {
        expect(validate([{ kind: 'open', filePath: 'statepoint.100.h5' }]).errors).toEqual(['steps[0].filePath must be an absolute path.']);
        expect(validate([{ kind: 'open', filePath: '/elsewhere/statepoint.100.h5' }]).errors).toEqual([
            'steps[0].filePath must be inside the workspace.'
        ]);
        expect(validateVizRecipe({ steps: [{ kind: 'open', filePath: '/workspace/statepoint.100.h5' }] }).errors).toEqual([
            'steps[0].filePath requires an open workspace.'
        ]);
        expect(validate([{ kind: 'open', filePath: '/workspace/../etc/passwd' }]).errors).toEqual([
            'steps[0].filePath must be inside the workspace.'
        ]);
    });

    it('rejects duplicate and out-of-bounds comparison files', () => {
        expect(validate([{ kind: 'compare', files: ['/workspace/a.vtk', '/workspace/a.vtk'] }]).errors).toContain(
            'steps[0].files must be distinct paths.'
        );
        expect(validate([{ kind: 'compare', files: ['/workspace/a.vtk'] }]).errors).toContain(
            'steps[0].files must contain between 2 and 4 paths.'
        );
        expect(
            validate([
                {
                    kind: 'compare',
                    files: Array.from({ length: VIZ_RECIPE_MAX_COMPARE_FILES + 1 }, (_, index) => `/workspace/${index}.vtk`)
                }
            ]).errors
        ).toContain('steps[0].files must contain between 2 and 4 paths.');
    });

    it('rejects comparison layouts that do not fit the file count', () => {
        expect(validate([{ kind: 'compare', files: ['/workspace/a.vtk', '/workspace/b.vtk'], layout: '2x2' }]).errors).toContain(
            'steps[0].layout 2x2 needs exactly four files.'
        );
        expect(
            validate([
                {
                    kind: 'compare',
                    files: ['/workspace/a.vtk', '/workspace/b.vtk', '/workspace/c.vtk', '/workspace/d.vtk'],
                    layout: 'side-by-side'
                }
            ]).errors
        ).toContain('steps[0].layout side-by-side supports two or three files; four panes use 2x2.');
    });

    it('rejects invalid clip axes and positions', () => {
        expect(validate([{ kind: 'clip', axis: 'w', position: 0.5 }]).errors).toContain('steps[0].axis must be one of x, y, z.');
        for (const position of [-0.1, 1.1, Number.NaN, Number.POSITIVE_INFINITY]) {
            expect(validate([{ kind: 'clip', axis: 'x', position }]).errors).toContain(
                'steps[0].position must be a finite fraction between 0 and 1 across the dataset bounds.'
            );
        }
    });

    it('rejects a camera step with neither a preset nor fit', () => {
        expect(validate([{ kind: 'camera' }]).errors).toEqual(['steps[0] needs a preset or fit: true.']);
        expect(validate([{ kind: 'camera', preset: 'back' }]).errors).toContain('steps[0].preset must be one of iso, top, front, right.');
    });

    it('rejects malformed probe points', () => {
        expect(validate([{ kind: 'probe', point: [1, 2] }]).errors).toEqual(['steps[0].point must be three finite numbers.']);
        expect(validate([{ kind: 'probe', mode: 'volume' }]).errors).toContain('steps[0].mode must be one of point, line.');
    });

    it('rejects unknown capture formats and oversized captions', () => {
        expect(validate([{ kind: 'capture', format: 'jpg' }]).errors).toContain('steps[0].format must be one of png, webp.');
        expect(validate([{ kind: 'capture', caption: 'x'.repeat(281) }]).errors).toContain(
            'steps[0].caption must be at most 280 characters.'
        );
    });

    it('rejects unknown analysis modes and oversized metrics', () => {
        expect(validate([{ kind: 'analyze', mode: 'burnup' }]).errors).toContain('steps[0].mode must be one of series, statepoint.');
        expect(validate([{ kind: 'analyze', mode: 'series', metric: 'x'.repeat(201) }]).errors).toContain(
            'steps[0].metric must be at most 200 characters.'
        );
    });

    it('rejects control characters and unknown kinds', () => {
        expect(validate([{ kind: 'colorBy', field: 'flux\nsettings' }]).errors).toContain(
            'steps[0].field must not contain control characters.'
        );
        expect(validate([{ kind: 'launch' }]).errors).toEqual([
            'steps[0].kind must be one of open, colorBy, camera, clip, probe, compare, capture, or analyze.'
        ]);
    });

    it('sanitizes strings and lowercases clip axes', () => {
        const preview = previewVizRecipe(
            {
                steps: [
                    { kind: 'colorBy', field: '  flux-mean  ', extra: 'dropped' },
                    { kind: 'clip', axis: 'Z', position: 0.25 },
                    { kind: 'capture', format: 'png', caption: '  View  ' }
                ]
            },
            { workspaceRoots: roots }
        );

        expect(preview.recipe?.steps).toEqual([
            { kind: 'colorBy', field: 'flux-mean' },
            { kind: 'clip', axis: 'z', position: 0.25 },
            { kind: 'capture', format: 'png', caption: 'View' }
        ]);
    });
});

describe('visualizer recipe classification and preview', () => {
    it('classifies view steps as read and load/compare/capture as writes', () => {
        expect(vizRecipeStepRisk({ kind: 'colorBy', field: 'flux' })).toBe('read');
        expect(vizRecipeStepRisk({ kind: 'camera', fit: true })).toBe('read');
        expect(vizRecipeStepRisk({ kind: 'clip', axis: 'x', position: 0.5 })).toBe('read');
        expect(vizRecipeStepRisk({ kind: 'probe' })).toBe('read');
        expect(vizRecipeStepRisk({ kind: 'analyze', mode: 'statepoint' })).toBe('read');
        expect(vizRecipeStepRisk({ kind: 'open', filePath: '/workspace/a.h5' })).toBe('confirmed-write');
        expect(vizRecipeStepRisk({ kind: 'compare', files: ['/workspace/a.vtk', '/workspace/b.vtk'] })).toBe('confirmed-write');
        expect(vizRecipeStepRisk({ kind: 'capture' })).toBe('confirmed-write');
        expect(isVizRecipeWriteStep({ kind: 'capture' })).toBe(true);
        expect(isVizRecipeWriteStep({ kind: 'colorBy', field: 'flux' })).toBe(false);
    });

    it('summarizes target files, fields, and truthful limitations', () => {
        const preview = previewVizRecipe(
            {
                steps: [
                    { kind: 'open', filePath: '/workspace/statepoint.100.h5' },
                    { kind: 'colorBy', field: 'flux-mean' },
                    { kind: 'compare', files: ['/workspace/a.h5', '/workspace/b.h5'] },
                    { kind: 'capture', format: 'png' }
                ]
            },
            { workspaceRoots: roots }
        );

        expect(preview.steps[0]).toMatchObject({
            label: 'Open statepoint statepoint.100.h5',
            files: ['/workspace/statepoint.100.h5'],
            risk: 'confirmed-write'
        });
        expect(preview.steps[1]).toMatchObject({ fields: ['flux-mean'], risk: 'read' });
        expect(preview.steps[2].limitations?.join(' ')).toContain('statepoints use nuke.viz.compareStatepoints');
        expect(preview.steps[3].limitations).toContain('Returns the visible viewport preview; no file is written by the recipe executor.');
        expect(preview.warnings.join(' ')).toContain('comparison panes need renderable 3D files');
    });

    it('formats a bounded step list with risk labels and warnings', () => {
        const preview = previewVizRecipe(
            {
                steps: [
                    { kind: 'open', filePath: '/workspace/statepoint.100.h5' },
                    { kind: 'colorBy', field: 'flux-mean' }
                ]
            },
            { workspaceRoots: roots }
        );

        const text = formatVizRecipePreview(preview);

        expect(text).toContain('Visualizer recipe: 2 steps (1 read, 1 confirmed write).');
        expect(text).toContain('1. [write] Open statepoint statepoint.100.h5');
        expect(text).toContain('2. [read] Color by flux-mean');
        expect(text).toContain('files: /workspace/statepoint.100.h5');
    });

    it('never claims a step ran in the preview', () => {
        const preview = previewVizRecipe(
            { steps: [{ kind: 'open', filePath: '/workspace/statepoint.100.h5' }, { kind: 'capture' }] },
            { workspaceRoots: roots }
        );

        expect(JSON.stringify(preview.steps)).not.toContain('applied');
        expect(JSON.stringify(preview.steps)).not.toContain('captured');
    });

    it('warns that programmatic probe points and bare series analysis are unsupported', () => {
        const preview = previewVizRecipe(
            {
                steps: [
                    { kind: 'probe', point: [1, 2, 3] },
                    { kind: 'probe', mode: 'line' },
                    { kind: 'analyze', mode: 'series' }
                ]
            },
            { workspaceRoots: roots }
        );

        expect(preview.warnings[0]).toContain('programmatic point probes are not supported');
        expect(preview.warnings[1]).toContain('programmatic line profiles are not supported');
        expect(preview.warnings[2]).toContain('tally-series analysis uses the loaded statepoint and selected tally');
    });
});
