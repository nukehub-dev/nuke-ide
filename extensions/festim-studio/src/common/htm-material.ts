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

/**
 * Pure mapping/validation for h_transport_materials cards.
 *
 * The optional backend service returns a complete Arrhenius card; this module
 * validates it against the app's material contract and applies it to a
 * `FestimMaterial` without touching unrelated fields. Citation and library
 * traceability stay on the material, and no value is averaged or derived.
 *
 * @module festim-studio/common
 */

import type { FestimMaterial } from './festim-state-schema';
import type { HtmMaterialCard } from './festim-protocol';

/** Material `library` marker prefix for h_transport_materials imports. */
export const HTM_LIBRARY_ID = 'h_transport_materials';

/** Library marker for one upstream material (`h_transport_materials/<name>`). */
export function htmLibraryMarker(card: HtmMaterialCard): string {
    return `${HTM_LIBRARY_ID}/${card.name}`;
}

/** Maximum citations stored on one material (bounded display text). */
const MAX_CITATIONS = 4;

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Validate a card before it can be applied to a material.
 *
 * Returns human-readable issues; an empty list means the card is safe to
 * apply. Values are never corrected or clamped.
 */
export function validateHtmMaterialCard(card: HtmMaterialCard | undefined): string[] {
    if (card === undefined) {
        return ['No material card was selected.'];
    }
    const issues: string[] = [];
    if (typeof card.name !== 'string' || card.name.trim().length === 0) {
        issues.push('The upstream card has no material name.');
    }
    if (!isFiniteNumber(card.d0) || card.d0 <= 0) {
        issues.push('D_0 must be a positive finite number.');
    }
    if (!isFiniteNumber(card.eD) || card.eD < 0) {
        issues.push('E_D must be a non-negative finite number.');
    }
    if (!isFiniteNumber(card.kS0) || card.kS0 <= 0) {
        issues.push('K_S_0 must be a positive finite number.');
    }
    if (!isFiniteNumber(card.eKS) || card.eKS < 0) {
        issues.push('E_K_S must be a non-negative finite number.');
    }
    if (card.solubilityLaw !== 'sievert' && card.solubilityLaw !== 'henry') {
        issues.push('The solubility law must be Sievert or Henry.');
    }
    if (card.thermalConductivity !== undefined && (!isFiniteNumber(card.thermalConductivity) || card.thermalConductivity <= 0)) {
        issues.push('Thermal conductivity must be a positive finite number when present.');
    }
    if (!Array.isArray(card.citations) || card.citations.length === 0) {
        issues.push('The upstream card carries no citation.');
    }
    return issues;
}

/** Join the card citations into the material's display citation. */
export function formatHtmCardCitation(card: HtmMaterialCard): string {
    return card.citations.slice(0, MAX_CITATIONS).join('; ');
}

/** Build a new material from an upstream card (physics values plus traceability). */
export function buildHtmMaterial(card: HtmMaterialCard, id: number): FestimMaterial {
    const material: FestimMaterial = {
        id,
        name: card.name,
        d0: card.d0,
        eD: card.eD,
        kS0: card.kS0,
        eKS: card.eKS,
        solubilityLaw: card.solubilityLaw,
        library: htmLibraryMarker(card),
        citation: formatHtmCardCitation(card)
    };
    if (card.thermalConductivity !== undefined) {
        material.thermalConductivity = card.thermalConductivity;
    }
    return material;
}

/**
 * Apply a card to an existing material.
 *
 * The material id and authored name are preserved; the Arrhenius values,
 * solubility law, optional thermal conductivity, and citation traceability are
 * replaced. Density, heat capacity, and an existing thermal conductivity stay
 * user-owned when the card does not carry one.
 */
export function applyHtmCardToMaterial(material: FestimMaterial, card: HtmMaterialCard): FestimMaterial {
    const next: FestimMaterial = {
        ...material,
        d0: card.d0,
        eD: card.eD,
        kS0: card.kS0,
        eKS: card.eKS,
        solubilityLaw: card.solubilityLaw,
        library: htmLibraryMarker(card),
        citation: formatHtmCardCitation(card)
    };
    if (card.thermalConductivity !== undefined) {
        next.thermalConductivity = card.thermalConductivity;
    }
    return next;
}
