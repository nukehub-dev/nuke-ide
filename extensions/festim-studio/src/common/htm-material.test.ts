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

import { describe, expect, it } from 'vitest';
import type { FestimMaterial } from './festim-state-schema';
import { createDefaultFestimState, validateFestimState } from './festim-state-schema';
import type { HtmMaterialCard } from './festim-protocol';
import { HTM_LIBRARY_ID, applyHtmCardToMaterial, buildHtmMaterial, validateHtmMaterialCard } from './htm-material';

const CARD: HtmMaterialCard = {
    name: 'tungsten',
    d0: 4.1e-7,
    eD: 0.3902769381762084,
    kS0: 8.883898300093707e23,
    eKS: 1.0407385018032225,
    solubilityLaw: 'sievert',
    citations: ['Frauenfelder, R. (1969) Solution and Diffusion of Hydrogen in Tungsten. doi:10.1116/1.1492699'],
    source: 'h_transport_materials 0.18.4',
    htmVersion: '0.18.4'
};

describe('validateHtmMaterialCard', () => {
    it('accepts a complete upstream card', () => {
        expect(validateHtmMaterialCard(CARD)).toEqual([]);
    });

    it('rejects non-positive or non-finite Arrhenius values without clamping', () => {
        expect(validateHtmMaterialCard({ ...CARD, d0: 0 })).toContain('D_0 must be a positive finite number.');
        expect(validateHtmMaterialCard({ ...CARD, eD: -0.1 })).toContain('E_D must be a non-negative finite number.');
        expect(validateHtmMaterialCard({ ...CARD, kS0: Number.NaN })).toContain('K_S_0 must be a positive finite number.');
        expect(validateHtmMaterialCard({ ...CARD, eKS: Number.POSITIVE_INFINITY })).toContain(
            'E_K_S must be a non-negative finite number.'
        );
    });

    it('rejects missing law/citations and invalid optional conductivity', () => {
        expect(validateHtmMaterialCard({ ...CARD, solubilityLaw: 'none' as never })).toContain(
            'The solubility law must be Sievert or Henry.'
        );
        expect(validateHtmMaterialCard({ ...CARD, citations: [] })).toContain('The upstream card carries no citation.');
        expect(validateHtmMaterialCard({ ...CARD, thermalConductivity: 0 })).toContain(
            'Thermal conductivity must be a positive finite number when present.'
        );
        expect(validateHtmMaterialCard(undefined)).toEqual(['No material card was selected.']);
    });
});

describe('buildHtmMaterial', () => {
    it('maps the card into a new material with library and citation traceability', () => {
        const material = buildHtmMaterial(CARD, 3);
        expect(material).toEqual({
            id: 3,
            name: 'tungsten',
            d0: 4.1e-7,
            eD: 0.3902769381762084,
            kS0: 8.883898300093707e23,
            eKS: 1.0407385018032225,
            solubilityLaw: 'sievert',
            library: `${HTM_LIBRARY_ID}/tungsten`,
            citation: CARD.citations[0]
        });
    });

    it('carries a scalar thermal conductivity when the upstream card has one', () => {
        expect(buildHtmMaterial({ ...CARD, thermalConductivity: 173 }, 1).thermalConductivity).toBe(173);
    });

    it('produces a material that passes the schema material checks', () => {
        const state = createDefaultFestimState();
        state.materials.push(buildHtmMaterial(CARD, 1));
        const materialIssues = validateFestimState(state).issues.filter((issue) => issue.category === 'materials');
        expect(materialIssues).toEqual([]);
    });
});

describe('applyHtmCardToMaterial', () => {
    it('replaces physics and citations while keeping id, name, density, and heat capacity', () => {
        const existing: FestimMaterial = {
            id: 7,
            name: 'My tungsten',
            d0: 1e-8,
            eD: 0.2,
            kS0: 1e22,
            eKS: 0.3,
            solubilityLaw: 'henry',
            density: 19300,
            heatCapacity: 134,
            thermalConductivity: 150,
            library: 'tungsten',
            citation: 'old'
        };
        const applied = applyHtmCardToMaterial(existing, CARD);
        expect(applied.id).toBe(7);
        expect(applied.name).toBe('My tungsten');
        expect(applied.d0).toBe(CARD.d0);
        expect(applied.eD).toBe(CARD.eD);
        expect(applied.kS0).toBe(CARD.kS0);
        expect(applied.eKS).toBe(CARD.eKS);
        expect(applied.solubilityLaw).toBe('sievert');
        expect(applied.library).toBe(`${HTM_LIBRARY_ID}/tungsten`);
        expect(applied.citation).toBe(CARD.citations[0]);
        expect(applied.density).toBe(19300);
        expect(applied.heatCapacity).toBe(134);
        // The card has no conductivity, so the authored value stays user-owned.
        expect(applied.thermalConductivity).toBe(150);
    });

    it('applies a card conductivity when present', () => {
        const existing: FestimMaterial = { id: 1, name: 'W', thermalConductivity: 10 };
        expect(applyHtmCardToMaterial(existing, { ...CARD, thermalConductivity: 173 }).thermalConductivity).toBe(173);
    });
});
