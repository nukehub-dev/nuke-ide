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
 * Build a FESTIM project scaffold from a CAD → FESTIM mesh handoff.
 *
 * The handoff carries geometry only, so the result is intentionally a scaffold:
 * the mesh, tagged volume/surface subdomains, one mobile species, a constant
 * temperature, zero initial concentration per volume, and a VTKHDF species
 * export. Materials, boundary conditions, and sources stay for the user; the
 * setup checklist names each missing section.
 *
 * @module festim-studio/common
 */

import type { NukeCadMeshHandoff } from 'nuke-core/lib/common';
import { createDefaultFestimState, type FestimRegionLink, type FestimState, type FestimSubdomain } from './festim-state-schema';

/** Result of turning a CAD mesh handoff into a FESTIM project state. */
export interface FestimCadMeshProject {
    readonly state: FestimState;
    /** Non-fatal caveats (assumed ids, skipped duplicate tags, ...). */
    readonly warnings: readonly string[];
}

/** Derive a readable project name from the source document or volume file. */
function projectName(handoff: NukeCadMeshHandoff): string {
    const source = handoff.sourceDocument ?? handoff.volumeFile;
    const base = source.split(/[\\/]/).pop() ?? source;
    const stem = base.replace(/\.(nuke-cad|py|step|stp|brep|xdmf|xmf)$/i, '');
    return stem.length > 0 ? stem : 'CAD component';
}

/** Sorted tag entries with invalid or duplicate ids removed, plus the skipped names. */
function uniqueTags(tags: Readonly<Record<string, number>> | undefined): {
    entries: Array<{ name: string; id: number }>;
    duplicates: string[];
    invalid: string[];
} {
    const entries: Array<{ name: string; id: number }> = [];
    const duplicates: string[] = [];
    const invalid: string[] = [];
    const seen = new Set<number>();
    for (const [name, id] of Object.entries(tags ?? {}).sort(([left], [right]) => left.localeCompare(right))) {
        if (!Number.isInteger(id) || id <= 0) {
            invalid.push(name);
            continue;
        }
        if (seen.has(id)) {
            duplicates.push(name);
            continue;
        }
        seen.add(id);
        entries.push({ name, id });
    }
    return { entries, duplicates, invalid };
}

/**
 * Build the FESTIM scaffold for an imported CAD mesh.
 *
 * @param handoff - Validated CAD mesh handoff payload.
 */
export function buildFestimCadMeshProject(handoff: NukeCadMeshHandoff): FestimCadMeshProject {
    const state = createDefaultFestimState();
    const warnings: string[] = [...(handoff.warnings ?? [])];
    const meshDimension = handoff.meshDimension ?? 3;
    state.metadata.name = projectName(handoff);
    state.metadata.description = handoff.sourceDocument
        ? `Imported from ${handoff.sourceDocument.split(/[\\/]/).pop()}. Assign materials and boundary conditions, then run.`
        : 'Imported CAD mesh. Assign materials and boundary conditions, then run.';
    state.mesh = [
        {
            id: 1,
            kind: 'xdmf',
            name: state.metadata.name,
            coordinateSystem: handoff.coordinateSystem ?? 'cartesian',
            meshDimension,
            volumeFile: handoff.volumeFile,
            facetFile: handoff.facetFile,
            meshName: handoff.meshName,
            volumeMeshtagsName: handoff.volumeMeshtagsName,
            surfaceMeshtagsName: handoff.surfaceMeshtagsName
        }
    ];

    const volumeTags = uniqueTags(handoff.volumeTags);
    const reportedFacetTags = uniqueTags(handoff.facetTags);
    const hasReportedVolumes = volumeTags.entries.length > 0;
    if (!hasReportedVolumes) {
        warnings.push('The mesh report carries no volume tags; a single volume subdomain with id 1 was assumed.');
        volumeTags.entries.push({ name: 'volume', id: 1 });
    }
    if (volumeTags.duplicates.length > 0) {
        warnings.push(`Skipped duplicate volume tags: ${volumeTags.duplicates.join(', ')}.`);
    }
    if (volumeTags.invalid.length > 0) {
        warnings.push(`Skipped invalid volume tags: ${volumeTags.invalid.join(', ')}.`);
    }
    let hasReportedSurfaces = reportedFacetTags.entries.length > 0;
    let facetEntries = reportedFacetTags.entries;
    // The mesher emits `exterior` only for a surface-less component. Keep the
    // two cases mutually exclusive so an authored surface is never widened to
    // the whole boundary.
    if (hasReportedSurfaces && facetEntries.some((entry) => entry.name === 'exterior')) {
        const named = facetEntries.filter((entry) => entry.name !== 'exterior');
        if (named.length > 0) {
            warnings.push('Ignored the exterior fallback because the mesh carries named surfaces.');
            facetEntries = named;
            hasReportedSurfaces = true;
        }
    }
    if (!hasReportedSurfaces) {
        warnings.push(
            'The CAD mesh report has no named surfaces; the exterior fallback (surface id 1) was assumed. Name surfaces in the CAD region manifest and mesh again to target boundaries individually.'
        );
        facetEntries = [{ name: 'exterior', id: 1 }];
    }
    if (reportedFacetTags.duplicates.length > 0) {
        warnings.push(`Skipped duplicate facet tags: ${reportedFacetTags.duplicates.join(', ')}.`);
    }
    if (reportedFacetTags.invalid.length > 0) {
        warnings.push(`Skipped invalid facet tags: ${reportedFacetTags.invalid.join(', ')}.`);
    }

    const subdomains: FestimSubdomain[] = [
        ...volumeTags.entries.map(({ name, id }) => ({ id, kind: 'volume' as const, name })),
        ...facetEntries.map(({ name, id }) => ({ id, kind: 'surface' as const, name }))
    ];
    state.subdomains = subdomains;

    const regionLinks: FestimRegionLink[] = [
        ...(hasReportedVolumes ? volumeTags.entries.map(({ name, id }) => ({ selector: name, id, kind: 'volume' as const })) : []),
        ...(hasReportedSurfaces ? facetEntries.map(({ name, id }) => ({ selector: name, id, kind: 'surface' as const })) : [])
    ].sort((left, right) => left.selector.localeCompare(right.selector));
    if (regionLinks.length > 0) {
        state.regionLinks = regionLinks;
    }

    state.species = [{ id: 1, name: 'H', mobile: true }];
    state.temperature = [{ id: 1, kind: 'constant', value: 573 }];
    state.initialConditions = volumeTags.entries.map(({ id }, index) => ({
        id: index + 1,
        kind: 'concentration' as const,
        volumeId: id,
        speciesId: 1,
        value: 0
    }));
    state.settings.transient = true;
    state.settings.finalTime = 3600;
    state.settings.stepsize = { initialValue: 1 };
    state.exports = [
        { id: 1, kind: 'SpeciesExport', speciesId: 1, filename: 'hydrogen.vtkhdf', format: 'vtkhdf' },
        {
            id: 2,
            kind: 'TotalVolume',
            speciesId: 1,
            volumeId: volumeTags.entries[0].id,
            filename: 'hydrogen_inventory.csv'
        }
    ];
    return { state, warnings };
}
