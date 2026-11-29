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

import {
    NUKE_MESH_QUALITY_MAX_ASPECT_RATIO,
    NUKE_MESH_QUALITY_MIN_DIHEDRAL_DEG,
    type NukeCadMeshHandoff,
    type NukeCadMeshQuality
} from 'nuke-core/lib/common';
import {
    createDefaultFestimState,
    type FestimInterface,
    type FestimMaterial,
    type FestimRegionLink,
    type FestimState,
    type FestimSubdomain
} from './festim-state-schema';
import { FUSION_LIBRARY } from './fusion-library';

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

/** Deterministic case-insensitive name order (code-point tie-break for case variants). */
function compareMaterialNames(left: string, right: string): number {
    const a = left.toLowerCase();
    const b = right.toLowerCase();
    if (a !== b) {
        return a < b ? -1 : 1;
    }
    return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Unique non-empty CAD material names, deduplicated case-insensitively.
 *
 * A case variant maps to one material rather than creating a second card: the
 * codepoint-smallest spelling wins so the result is stable across runs.
 */
function uniqueRegionMaterialNames(regionMaterials: Readonly<Record<string, string>> | undefined): string[] {
    const byKey = new Map<string, string>();
    for (const value of Object.values(regionMaterials ?? {})) {
        if (typeof value !== 'string') {
            continue;
        }
        const name = value.trim();
        if (name.length === 0) {
            continue;
        }
        const key = name.toLowerCase();
        const existing = byKey.get(key);
        if (existing === undefined || name < existing) {
            byKey.set(key, name);
        }
    }
    return [...byKey.values()].sort(compareMaterialNames);
}

/** Trimmed non-empty CAD material names keyed by emitted volume tag name. */
function regionMaterialByVolumeTag(regionMaterials: Readonly<Record<string, string>> | undefined): Map<string, string> {
    const byTag = new Map<string, string>();
    for (const [tag, value] of Object.entries(regionMaterials ?? {})) {
        if (typeof value !== 'string') {
            continue;
        }
        const name = value.trim();
        if (name.length > 0) {
            byTag.set(tag, name);
        }
    }
    return byTag;
}

/** Trimmed non-empty CAD surface roles keyed by emitted facet tag name. */
function surfaceRoleByTag(surfaceRoles: Readonly<Record<string, string>> | undefined): Map<string, string> {
    const byTag = new Map<string, string>();
    for (const [tag, value] of Object.entries(surfaceRoles ?? {})) {
        if (typeof value !== 'string') {
            continue;
        }
        const role = value.trim();
        if (role.length > 0) {
            byTag.set(tag.trim(), role);
        }
    }
    return byTag;
}

/** One CAD interface: an emitted facet tag couples two emitted volume tags. */
interface CadMeshInterfaceLink {
    readonly surface: string;
    readonly volumes: readonly [string, string];
}

/** Handoff view with the optional CAD interface links. */
type HandoffWithInterfaces = NukeCadMeshHandoff & {
    readonly interfaces?: readonly CadMeshInterfaceLink[];
};

/** Interface links from the handoff, tolerating payloads without the optional field. */
function cadInterfaceLinks(handoff: NukeCadMeshHandoff): readonly CadMeshInterfaceLink[] {
    const links = (handoff as HandoffWithInterfaces).interfaces;
    return Array.isArray(links) ? links : [];
}

/**
 * Resolve CAD interface links to FESTIM interfaces.
 *
 * An interface couples two emitted volume tags across one emitted facet tag.
 * Anything stale or inconsistent is skipped with an actionable warning so a
 * manifest edit can never create a half-bound interface.
 */
function resolveCadInterfaces(
    links: readonly CadMeshInterfaceLink[],
    volumeIdByTag: ReadonlyMap<string, number>,
    facetIdByTag: ReadonlyMap<string, number>,
    warnings: string[]
): { interfaces: FestimInterface[]; surfaceNames: Set<string> } {
    const interfaces: FestimInterface[] = [];
    const surfaceNames = new Set<string>();
    const seenSurfaces = new Set<string>();
    const seenIds = new Set<number>();
    for (const link of links) {
        if (typeof link !== 'object' || link === null) {
            warnings.push('Skipped a malformed CAD interface entry.');
            continue;
        }
        const surface = typeof link.surface === 'string' ? link.surface.trim() : '';
        if (surface.length === 0) {
            warnings.push('Skipped a CAD interface entry without a surface name.');
            continue;
        }
        if (seenSurfaces.has(surface)) {
            warnings.push(`Skipped duplicate CAD interface surface '${surface}'.`);
            continue;
        }
        seenSurfaces.add(surface);
        const volumes: readonly unknown[] = Array.isArray(link.volumes) ? link.volumes : [];
        const first = typeof volumes[0] === 'string' ? volumes[0].trim() : '';
        const second = typeof volumes[1] === 'string' ? volumes[1].trim() : '';
        if (volumes.length !== 2 || first.length === 0 || second.length === 0 || first === second) {
            warnings.push(`CAD interface surface '${surface}' must couple two distinct volume tags; the interface was skipped.`);
            continue;
        }
        const facetId = facetIdByTag.get(surface);
        if (facetId === undefined) {
            warnings.push(`CAD interface surface '${surface}' has no emitted facet tag; the interface was skipped.`);
            continue;
        }
        const firstId = volumeIdByTag.get(first);
        const secondId = volumeIdByTag.get(second);
        if (firstId === undefined || secondId === undefined) {
            const missing = firstId === undefined ? first : second;
            warnings.push(
                `CAD interface surface '${surface}' names volume '${missing}', which has no emitted volume tag; the interface was skipped.`
            );
            continue;
        }
        if (seenIds.has(facetId)) {
            warnings.push(`Skipped CAD interface surface '${surface}' because facet id ${facetId} is already used by another interface.`);
            continue;
        }
        seenIds.add(facetId);
        interfaces.push({
            id: facetId,
            name: surface,
            subdomains: [firstId, secondId],
            mode: 'lte',
            method: 'penalty',
            penaltyTerm: 10
        });
        surfaceNames.add(surface);
    }
    interfaces.sort((left, right) => left.id - right.id);
    return { interfaces, surfaceNames };
}

/**
 * Short advisory when the CAD mesh has poor elements.
 *
 * Quality never blocks importing the scaffold: FESTIM may still converge, and
 * the user can remesh with a smaller target size. The message names the
 * crossed threshold so the reminder is actionable.
 */
export function cadMeshQualityWarning(quality: NukeCadMeshQuality | undefined): string | undefined {
    if (quality === undefined) {
        return undefined;
    }
    const issues: string[] = [];
    if (quality.minDihedralDeg < NUKE_MESH_QUALITY_MIN_DIHEDRAL_DEG) {
        issues.push(`minimum dihedral angle ${quality.minDihedralDeg.toFixed(1)}° (below ${NUKE_MESH_QUALITY_MIN_DIHEDRAL_DEG}°)`);
    }
    if (quality.maxAspectRatio > NUKE_MESH_QUALITY_MAX_ASPECT_RATIO) {
        issues.push(`maximum aspect ratio ${quality.maxAspectRatio.toFixed(1)} (above ${NUKE_MESH_QUALITY_MAX_ASPECT_RATIO})`);
    }
    if (issues.length === 0) {
        return undefined;
    }
    return `The CAD mesh is low quality (${issues.join('; ')}); thin or distorted elements can slow or prevent solver convergence. Remesh with a smaller target size or check the CAD geometry.`;
}

/**
 * Build the FESTIM scaffold for an imported CAD mesh.
 *
 * @param handoff - Validated CAD mesh handoff payload.
 */
export function buildFestimCadMeshProject(handoff: NukeCadMeshHandoff): FestimCadMeshProject {
    const state = createDefaultFestimState();
    const warnings: string[] = [...(handoff.warnings ?? [])];
    const qualityWarning = cadMeshQualityWarning(handoff.quality);
    if (qualityWarning !== undefined) {
        warnings.push(qualityWarning);
    }
    const materialNames = uniqueRegionMaterialNames(handoff.regionMaterials);
    const materials: FestimMaterial[] = materialNames.map((name, index) => {
        // A fusion-library name is a traceability marker only: the scaffold must
        // never claim library values the user has not confirmed.
        const libraryEntry = FUSION_LIBRARY.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
        return {
            id: index + 1,
            name,
            ...(libraryEntry !== undefined ? { library: libraryEntry.id, citation: libraryEntry.citation } : {})
        };
    });
    state.materials = materials;
    const materialIdByName = new Map(materials.map((material) => [material.name.toLowerCase(), material.id] as const));
    const materialNameById = new Map(materials.map((material) => [material.id, material.name] as const));
    const materialByVolumeTag = regionMaterialByVolumeTag(handoff.regionMaterials);
    const materialIdForVolume = (tag: string): number | undefined => {
        const name = materialByVolumeTag.get(tag);
        return name !== undefined ? materialIdByName.get(name.toLowerCase()) : undefined;
    };
    if (materials.length > 0) {
        warnings.push(
            `Imported material names from CAD: ${materials.map((material) => material.name).join(', ')}. Assign D0/ED or pick a fusion-library entry before running.`
        );
    }
    const meshDimension = handoff.meshDimension ?? 3;
    state.metadata.name = projectName(handoff);
    state.metadata.description = handoff.sourceDocument
        ? `Imported from ${handoff.sourceDocument.split(/[\\/]/).pop()}. Review the imported materials and assign boundary conditions, then run.`
        : 'Imported CAD mesh. Review the imported materials and assign boundary conditions, then run.';
    if (handoff.sourceDocument !== undefined) {
        state.cadSource = handoff.sourceDocument;
    }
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
    const rolesByTag = surfaceRoleByTag(handoff.surfaceRoles);
    const emittedFacetNames = new Set(facetEntries.map((entry) => entry.name));
    for (const tag of rolesByTag.keys()) {
        if (!emittedFacetNames.has(tag)) {
            warnings.push(
                `Surface role for CAD selector '${tag}' was not attached because the mesh has no emitted surface tag with that selector.`
            );
        }
    }

    const reportedVolumeIdByTag = hasReportedVolumes
        ? new Map(volumeTags.entries.map(({ name, id }) => [name, id] as const))
        : new Map<string, number>();
    const reportedFacetIdByTag = new Map(reportedFacetTags.entries.map(({ name, id }) => [name, id] as const));
    const { interfaces, surfaceNames: interfaceSurfaceNames } = resolveCadInterfaces(
        cadInterfaceLinks(handoff),
        reportedVolumeIdByTag,
        reportedFacetIdByTag,
        warnings
    );
    const hasInterfaces = interfaces.length > 0;
    // Interface facets share the CAD facet namespace with boundary surfaces but
    // never become surface subdomains: a discontinuous interface is not a
    // boundary the user can apply a boundary condition to.
    let boundaryFacetEntries = facetEntries.filter((entry) => !interfaceSurfaceNames.has(entry.name));
    if (hasInterfaces) {
        const fallbackOnly = boundaryFacetEntries.length === 1 && boundaryFacetEntries[0]?.name === 'exterior';
        const spansVolumes = volumeTags.entries.length > 1;
        if ((fallbackOnly || spansVolumes) && boundaryFacetEntries.some((entry) => entry.name === 'exterior')) {
            boundaryFacetEntries = boundaryFacetEntries.filter((entry) => entry.name !== 'exterior');
            warnings.push(
                'Ignored the exterior fallback because a discontinuous interface scaffold needs per-volume boundary surfaces for boundary conditions.'
            );
        }
        if (boundaryFacetEntries.length === 0) {
            warnings.push(
                'CAD interface surfaces switch this scaffold to the discontinuous family, but the mesh has no per-volume boundary surface tags. Name boundary surfaces (for example front/back) in the CAD region manifest and mesh again to apply boundary conditions.'
            );
        }
    }

    const subdomains: FestimSubdomain[] = [
        ...volumeTags.entries.map(({ name, id }) => {
            const materialId = materialIdForVolume(name);
            const material = materialId !== undefined ? materialNameById.get(materialId) : undefined;
            return {
                id,
                kind: 'volume' as const,
                name,
                ...(materialId !== undefined && material !== undefined ? { materialId, material } : {})
            };
        }),
        ...boundaryFacetEntries.map(({ name, id }) => ({ id, kind: 'surface' as const, name }))
    ];
    state.subdomains = subdomains;

    const regionLinks: FestimRegionLink[] = [
        ...(hasReportedVolumes
            ? volumeTags.entries.map(({ name, id }) => {
                  const materialId = materialIdForVolume(name);
                  return { selector: name, id, kind: 'volume' as const, ...(materialId !== undefined ? { materialId } : {}) };
              })
            : []),
        ...(hasReportedSurfaces
            ? boundaryFacetEntries.map(({ name, id }) => {
                  const role = rolesByTag.get(name);
                  return { selector: name, id, kind: 'surface' as const, ...(role !== undefined ? { role } : {}) };
              })
            : [])
    ].sort((left, right) => left.selector.localeCompare(right.selector));
    if (regionLinks.length > 0) {
        state.regionLinks = regionLinks;
    }

    if (hasInterfaces) {
        state.problemKind = 'discontinuous';
        state.discontinuousProblem = [{ id: 1, name: 'CAD interfaces' }];
        state.interfaces = interfaces;
    }

    state.species = [
        hasInterfaces
            ? { id: 1, name: 'H', mobile: true, subdomains: volumeTags.entries.map(({ id }) => id).sort((left, right) => left - right) }
            : { id: 1, name: 'H', mobile: true }
    ];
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
    // Discontinuous field exports are per volume: FESTIM's SpeciesExport
    // requires a subdomain, and a single file cannot merge the per-volume
    // function spaces. Inventory exports follow the same volume split.
    state.exports = hasInterfaces
        ? [
              ...volumeTags.entries.map(({ name, id }, index) => ({
                  id: index + 1,
                  kind: 'SpeciesExport',
                  speciesId: 1,
                  subdomainId: id,
                  filename: `hydrogen_${name}.vtkhdf`,
                  format: 'vtkhdf'
              })),
              ...volumeTags.entries.map(({ name, id }, index) => ({
                  id: volumeTags.entries.length + index + 1,
                  kind: 'TotalVolume',
                  speciesId: 1,
                  volumeId: id,
                  filename: `hydrogen_${name}_inventory.csv`
              }))
          ]
        : [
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
