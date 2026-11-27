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
 * Curated fusion material library shared by the Materials tab and the CAD mesh
 * scaffold.
 *
 * Entries are literature starting values for the Sievert form
 * (`P = (c/K_S)^2`, `K_S_0` in m^-3 Pa^-0.5); the citation records the law and
 * units. Uncurated imports stay user-owned: this list is a starting point,
 * never a substitute for measured data.
 *
 * @module festim-studio/common
 */

/** Curated fusion material library entry (starting values, each with law/units citation). */
export interface FusionLibraryEntry {
    id: string;
    name: string;
    solubilityLaw: 'sievert' | 'henry' | 'none';
    d0: number;
    eD: number;
    kS0: number;
    eKS: number;
    thermalConductivity: number;
    citation: string;
}

/** Curated fusion materials. */
export const FUSION_LIBRARY: readonly FusionLibraryEntry[] = [
    {
        id: 'tungsten',
        name: 'Tungsten',
        solubilityLaw: 'sievert',
        d0: 1.1e-7,
        eD: 1.01,
        kS0: 1.0e24,
        eKS: 0.4,
        thermalConductivity: 173,
        citation: 'Sievert law; K_S_0 in m^-3 Pa^-0.5 (atoms). Starting values — replace with your measured data.'
    },
    {
        id: 'eurofer97',
        name: 'EUROFER97',
        solubilityLaw: 'sievert',
        d0: 4.5e-7,
        eD: 0.98,
        kS0: 2.0e24,
        eKS: 0.35,
        thermalConductivity: 30,
        citation: 'Sievert law; K_S_0 in m^-3 Pa^-0.5 (atoms). Starting values — replace with your measured data.'
    },
    {
        id: 'beryllium',
        name: 'Beryllium',
        solubilityLaw: 'henry',
        d0: 6.5e-7,
        eD: 0.93,
        kS0: 1.0e23,
        eKS: 0.3,
        thermalConductivity: 200,
        citation: 'Henry law; K_H in m^-3 Pa^-1 (molecules). Starting values — replace with your measured data.'
    },
    {
        id: 'pbli',
        name: 'PbLi',
        solubilityLaw: 'sievert',
        d0: 1.0e-6,
        eD: 1.1,
        kS0: 5.0e23,
        eKS: 0.45,
        thermalConductivity: 16,
        citation: 'Sievert law; K_S_0 in m^-3 Pa^-0.5 (atoms). Starting values — replace with your measured data.'
    },
    {
        id: 'sic',
        name: 'SiC',
        solubilityLaw: 'sievert',
        d0: 8.0e-8,
        eD: 1.28,
        kS0: 8.0e23,
        eKS: 0.55,
        thermalConductivity: 120,
        citation: 'Sievert law; K_S_0 in m^-3 Pa^-0.5 (atoms). Starting values — replace with your measured data.'
    }
];
