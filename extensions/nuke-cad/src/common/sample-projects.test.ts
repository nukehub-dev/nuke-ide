// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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

import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { validateNukeCadDocument } from './cad-document';
import { SAMPLE_PROJECTS, createSampleDocument, getSampleProject } from './sample-projects';

describe('example projects', () => {
    it('keeps generated sample JSON in sync with the canonical e2e fixtures', () => {
        for (const [fixtureName, sampleName] of [
            ['gui_pincell.nuke-cad', 'gui_pincell.json'],
            ['tokamak_with_divertor.nuke-cad', 'tokamak_with_divertor.json'],
            ['tokamak_full.nuke-cad', 'tokamak_full.json'],
            ['arc_sector.nuke-cad', 'arc_sector.json']
        ]) {
            const fixture = path.resolve(__dirname, '..', '..', 'tests', 'e2e', 'assets', fixtureName);
            const sample = path.resolve(__dirname, 'samples', sampleName);
            expect(fs.readFileSync(sample, 'utf8'), `${sampleName} is stale; run yarn build`).toBe(fs.readFileSync(fixture, 'utf8'));
        }
    });

    it('ships unique, described samples', () => {
        expect(SAMPLE_PROJECTS).toHaveLength(7);
        expect(new Set(SAMPLE_PROJECTS.map((sample) => sample.id)).size).toBe(SAMPLE_PROJECTS.length);
        for (const sample of SAMPLE_PROJECTS) {
            expect(sample.name.length).toBeGreaterThan(0);
            expect(sample.description.length).toBeGreaterThan(0);
        }
        expect(SAMPLE_PROJECTS.map((sample) => sample.badge)).toEqual([
            'Fast',
            'Large model',
            'Large model',
            'Large model',
            'External',
            'External',
            'Fast'
        ]);
    });

    it('validates every bundled sample against the current schema', () => {
        for (const sample of SAMPLE_PROJECTS) {
            if (sample.document === undefined) {
                continue;
            }
            const result = validateNukeCadDocument(sample.document);
            expect(result.valid, `${sample.id}: ${result.issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`).toBe(true);
        }
    });

    it('ships the five-body ARC blanket sector', () => {
        const sample = getSampleProject('arc-sector')!;
        expect(sample.name).toBe('ARC blanket sector (10°)');
        expect(sample.document!.bodies).toHaveLength(5);
        expect(sample.document!.features).toHaveLength(5);
        const revolve = sample.document!.features.find((feature) => feature.type === 'revolve');
        expect(revolve?.params).toMatchObject({ angle: 10, axis: 'z' });
        expect(sample.document!.bodies.map((body) => body.label)).toContain('FLiBe blanket');
        expect(sample.warning).toContain('Paramak');
    });

    it('ships the three-body pincell demo', () => {
        const document = getSampleProject('pincell-demo')!.document!;
        expect(document.bodies).toHaveLength(3);
        expect(document.features).toHaveLength(3);
        // Display-only: reveal and distinguish the fuel/clad cylinders.
        expect(document.bodies.find((body) => body.label === 'fuel')?.appearance?.color).toBe('#d62728');
        expect(document.bodies.find((body) => body.label === 'moderator')?.appearance?.opacity).toBeCloseTo(0.22);
    });

    it('ships the 23-body tokamak with a first-build warning', () => {
        const sample = getSampleProject('tokamak-divertor')!;
        expect(sample.name).toBe('Tokamak sector (180°)');
        expect(sample.badge).toBe('Large model');
        expect(sample.document!.bodies).toHaveLength(23);
        expect(sample.document!.displayTolerance).toBe(0.015);
        expect(sample.warning).toContain('first build');
    });

    it('ships the 22-body full 360-degree tokamak as a second card', () => {
        const sample = getSampleProject('tokamak-full')!;
        expect(sample.name).toBe('Tokamak (full 360°)');
        expect(sample.description).toContain('22 bodies');
        expect(sample.description).toContain('12 TF coils');
        expect(sample.description).toContain('torus');
        expect(sample.badge).toBe('Large model');
        expect(sample.warning).toContain('~1 min');
        expect(sample.warning).toContain('doubles');
        expect(sample.warning).toContain('0.04');
        expect(sample.displayTolerance).toBe(0.04);
        expect(sample.external).toBeUndefined();

        const document = sample.document!;
        expect(document.bodies).toHaveLength(22);
        expect(document.bodies.some((body) => body.name === 'cutting_wedge')).toBe(false);

        const params = (feature: { params: unknown }) => feature.params as Record<string, unknown>;
        const revolves = document.features.filter((feature) => feature.type === 'revolve');
        expect(revolves).toHaveLength(15);
        expect(revolves.every((feature) => params(feature).angle === 360)).toBe(true);

        const tfPattern = document.features.find((feature) => feature.id === 'tf-coil-pattern')!;
        expect(params(tfPattern)).toMatchObject({ count: 12, angle: 360, axis: 'z' });

        const innerLegPatterns = document.features.filter(
            (feature) => feature.type === 'circularPattern' && feature.id.startsWith('inner-leg-')
        );
        expect(innerLegPatterns).toHaveLength(6);
        expect(
            innerLegPatterns.every(
                (feature) =>
                    params(feature).source === feature.id.replace('-pattern', '') &&
                    params(feature).count === 2 &&
                    params(feature).angle === 360 &&
                    params(feature).axis === 'z'
            )
        ).toBe(true);

        expect(
            document.features.some(
                (feature) => feature.id === 'wedge-pad' || feature.id === 'tf-coil-clip' || feature.type === 'booleanCommon'
            )
        ).toBe(false);
        // Every inner leg is a tool so the full-coil pattern has no contacts.
        const tfTrim = document.features.find((feature) => feature.id === 'sample-trim-tf-inner-legs')!;
        expect(params(tfTrim).toolBodies).toEqual(['body-11', 'body-12', 'body-13', 'body-14', 'body-15', 'body-16']);
        expect(tfTrim.dependsOn).toEqual([
            'tf-coil-pattern',
            'inner-leg-1-pattern',
            'inner-leg-2-pattern',
            'inner-leg-3-pattern',
            'inner-leg-4-pattern',
            'inner-leg-5-pattern',
            'inner-leg-6-pattern'
        ]);
    });

    it('trims the tokamak sample contacts without changing the warning-policy fixture', () => {
        const sample = getSampleProject('tokamak-divertor')!;
        const features = sample.document!.features;
        const trims = features.filter((feature) => feature.id.startsWith('sample-trim-'));
        expect(trims.map((feature) => feature.type)).toEqual(['booleanCut', 'booleanCut', 'booleanCut', 'booleanCut']);
        expect(trims.every((feature) => (feature.params as Record<string, unknown>).keepTools === true)).toBe(true);
        expect(new Set(features.map((feature) => feature.id)).size).toBe(features.length);
    });

    it('offers the full W7-X as an external STEP import, not a bundled sector', () => {
        const sample = getSampleProject('w7x-full')!;
        expect(sample.badge).toBe('External');
        expect(sample.external).toBe(true);
        expect(sample.generator).toBeUndefined();
        expect(sample.document).toBeUndefined();
        expect(sample.name).toContain('Full W7-X');
        expect(sample.warning?.toLowerCase()).toContain('not bundled');
        expect(sample.displayTolerance).toBe(0.1);
        expect(sample.copySource).toBe(true);
        expect(sample.download?.license).toBe('MIT');
        expect(sample.download?.fileName).toBe('scaled_w7x_stellarator.step');
        expect(sample.download?.url).toContain('proximafusion/open_stellarator_models');
        expect(sample.download?.url).toContain('af86bcaee80301e02a099f9fcecaf5849b053231');
        expect(createSampleDocument('w7x-full', 'nope')).toBeUndefined();
    });

    it('offers the parametric W7-X generator with the pinned external source', () => {
        const reference = getSampleProject('w7x-full')!;
        const sample = getSampleProject('w7x-generator')!;
        expect(sample.name).toBe('W7-X generator (parametric)');
        expect(sample.badge).toBe('External');
        expect(sample.external).toBe(true);
        expect(sample.generator).toBe('w7x');
        expect(sample.document).toBeUndefined();
        expect(sample.description).toContain('10 exact coil bodies');
        expect(sample.description).toContain('5 modules');
        expect(sample.description).toContain('55 assembly instances');
        expect(sample.warning).toBe('Requires the ~47 MB STEP; validated 5-module layout only (50 coils)');
        expect(sample.displayTolerance).toBe(0.1);
        expect(sample.copySource).toBe(true);
        expect(sample.download).toEqual(reference.download);
        expect(sample.download?.url).toContain('af86bcaee80301e02a099f9fcecaf5849b053231');
        // The reference card keeps its existing identity and one-instance flow.
        expect(reference.name).toBe('Full W7-X stellarator');
        expect(SAMPLE_PROJECTS.filter((candidate) => candidate.external === true)).toHaveLength(2);
        expect(createSampleDocument('w7x-generator', 'nope')).toBeUndefined();
    });

    it('returns undefined for an unknown sample id', () => {
        expect(getSampleProject('missing')).toBeUndefined();
        expect(createSampleDocument('missing', 'Nope')).toBeUndefined();
    });

    it('offers the native W7-X coil shape study without a source STEP', () => {
        const sample = getSampleProject('w7x-coil-shape')!;
        expect(sample.name).toBe('W7-X coil shape study (native)');
        expect(sample.description).toBe(
            '10 editable native coil sweeps × 5 modules, no external STEP; adjust section, tilt, twist, and path.'
        );
        expect(sample.badge).toBe('Fast');
        expect(sample.warning).toBe('Approximate native sweeps, not the reference B-rep; simulation export disabled.');
        expect(sample.generator).toBe('w7x-shape');
        expect(sample.displayTolerance).toBe(0.1);
        expect(sample.external).toBeUndefined();
        expect(sample.document).toBeUndefined();
        expect(sample.download).toBeUndefined();
        expect(sample.copySource).toBeUndefined();
        expect(createSampleDocument('w7x-coil-shape', 'nope')).toBeUndefined();
    });

    it('clones a sample with the supplied name without mutating the shared sample', () => {
        const clone = createSampleDocument('pincell-demo', 'My pincell');
        expect(clone?.name).toBe('My pincell');
        clone!.bodies[0].name = 'mutated';
        clone!.parameters.fuelRadius = 99;

        const shared = getSampleProject('pincell-demo')!.document!;
        expect(shared.name).toBe('pincell');
        expect(shared.bodies[0].name).not.toBe('mutated');
        expect(shared.parameters.fuelRadius).toBe(0.4);

        const second = createSampleDocument('pincell-demo', 'Second copy');
        expect(second?.name).toBe('Second copy');
        expect(second?.bodies[0].name).toBe('clad');
        expect(second?.parameters.fuelRadius).toBe(0.4);
    });
});
