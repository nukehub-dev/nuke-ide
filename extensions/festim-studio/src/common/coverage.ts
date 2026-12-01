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

/**
 * Coverage summary for a FESTIM case.
 *
 * This model is advisory UI only: it turns the authored subdomains, region
 * links, boundary conditions, materials, sources, and initial conditions into
 * surfaces with a boundary-condition status and volumes with a material
 * status. It never adds validation errors or redefines physics; FESTIM treats
 * an untagged (or unconditioned) boundary as natural no-flux.
 *
 * @module festim-studio/common
 */

import type { FestimBoundaryCondition, FestimRegionLink, FestimState, FestimSubdomain } from './festim-state-schema';

/** Coverage status for one surface subdomain. */
export interface FestimSurfaceCoverage {
    /** Surface subdomain id. */
    id: number;
    /** Authored surface name. */
    name?: string;
    /** CAD selector from the linked region link. */
    selector?: string;
    /** CAD surface role from the linked region link. */
    role?: string;
    /** Boundary conditions targeting the surface, in id order. */
    bcIds: number[];
    /** Covered by at least one BC, intentional symmetry no-flux, or missing. */
    status: 'covered' | 'no-flux' | 'unassigned';
    /** Human-readable status detail for the coverage row. */
    detail: string;
}

/** Coverage status for one volume subdomain. */
export interface FestimVolumeCoverage {
    /** Volume subdomain id. */
    id: number;
    /** Authored volume name. */
    name?: string;
    /** CAD selector from the linked region link. */
    selector?: string;
    /** Bound material id (authored or resolved by name). */
    materialId?: number;
    /** Bound material name. */
    materialName?: string;
    /** Particle/heat sources targeting the volume, in id order. */
    sourceIds: number[];
    /** Initial conditions targeting the volume, in id order. */
    initialConditionIds: number[];
    /** Material bound, or missing. */
    status: 'covered' | 'missing-material';
    /** Human-readable status detail for the coverage row. */
    detail: string;
}

/** Coverage counts shown in the Mesh tab summary lines. */
export interface FestimCoverageCounts {
    /** Surface subdomain count. */
    surfaces: number;
    /** Surfaces with at least one BC. */
    covered: number;
    /** Surfaces with a symmetry role and no BC. */
    noFlux: number;
    /** Surfaces with no BC and no no-flux role. */
    unassigned: number;
    /** Volume subdomain count. */
    volumes: number;
    /** Volumes without a bound material. */
    missingMaterials: number;
}

/** Aggregated coverage report for one state. */
export interface FestimCoverageReport {
    /** Surface coverage rows sorted by id. */
    surfaces: FestimSurfaceCoverage[];
    /** Volume coverage rows sorted by id. */
    volumes: FestimVolumeCoverage[];
    /** Advisory region-link warnings (never validation errors). */
    linkIssues: string[];
    /** Summary counts. */
    counts: FestimCoverageCounts;
}

/** Dashboard tab id subset used by coverage navigation. */
export type FestimCoverageTabId = 'mesh' | 'materials' | 'boundary-conditions';

/** Focus target for a coverage row; structurally compatible with `FestimFindingTarget`. */
export interface FestimCoverageTarget {
    /** Dashboard tab that owns the card. */
    tabId: FestimCoverageTabId;
    /** Card anchor carrying `data-festim-path`. */
    focusPath?: string;
}

/** Normalize a CAD role the same way the boundary-condition suggestions do. */
function normalizeRole(role: string | undefined): string | undefined {
    if (typeof role !== 'string') {
        return undefined;
    }
    const normalized = role
        .trim()
        .toLowerCase()
        .replace(/[\s_]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '');
    return normalized.length > 0 ? normalized : undefined;
}

/** Case-insensitive material-name key. */
function materialKey(name: string): string {
    return name.trim().toLowerCase();
}

/** Stable id ordering. */
function compareIds(left: { id: number; name?: string }, right: { id: number; name?: string }): number {
    return left.id - right.id || (left.name ?? '').localeCompare(right.name ?? '');
}

/** Region links in a namespace (a missing `kind` means volume, matching the schema). */
function linksOfKind(state: FestimState, kind: 'volume' | 'surface'): FestimRegionLink[] {
    return (state.regionLinks ?? []).filter((link) => (link.kind ?? 'volume') === kind);
}

/** Match a subdomain to its persisted region link by id, then by authored name. */
function regionLinkFor(state: FestimState, subdomain: FestimSubdomain): FestimRegionLink | undefined {
    const links = linksOfKind(state, subdomain.kind);
    const byId = links.find((link) => link.id === subdomain.id);
    if (byId !== undefined) {
        return byId;
    }
    const name = subdomain.name?.trim();
    return name !== undefined && name.length > 0 ? links.find((link) => link.selector === name) : undefined;
}

/** Boundary-condition surface target (`surfaceId` wins over the `subdomainId` alias). */
function boundaryTarget(bc: FestimBoundaryCondition): number | undefined {
    return bc.surfaceId ?? bc.subdomainId;
}

/** English plural for a count. */
function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
    return `${count} ${count === 1 ? singular : pluralForm}`;
}

/** Source/IC count suffix shared by every volume detail. */
function volumeContext(sourceIds: number[], initialConditionIds: number[]): string {
    return `${plural(sourceIds.length, 'source')} · ${plural(initialConditionIds.length, 'initial condition')}`;
}

/**
 * Compute the surface/volume coverage report.
 *
 * Surface rules: a BC targeting the surface id marks it covered; without a BC,
 * a region-link role normalizing to `symmetry` is the intentional no-flux
 * case, and every other surface is unassigned (FESTIM still applies natural
 * no-flux, so this is an advisory warning, not a validation error).
 *
 * Volume rules: a volume is covered when its material id or authored material
 * name resolves to a material; otherwise it is missing-material.
 *
 * @param state - Authored FESTIM state.
 * @returns Deterministic coverage rows, link advisories, and counts.
 */
export function computeFestimCoverage(state: FestimState): FestimCoverageReport {
    const subdomains = [...(state.subdomains ?? [])];
    const boundaryConditions = state.boundaryConditions ?? [];
    const sources = state.sources ?? [];
    const initialConditions = state.initialConditions ?? [];

    const surfaceSubdomains = subdomains.filter((entry) => entry.kind === 'surface').sort(compareIds);
    const volumeSubdomains = subdomains.filter((entry) => entry.kind === 'volume').sort(compareIds);

    const bcIdsBySurface = new Map<number, number[]>();
    for (const bc of boundaryConditions) {
        const target = boundaryTarget(bc);
        if (target === undefined) {
            continue;
        }
        const ids = bcIdsBySurface.get(target) ?? [];
        ids.push(bc.id);
        bcIdsBySurface.set(target, ids);
    }
    for (const ids of bcIdsBySurface.values()) {
        ids.sort((left, right) => left - right);
    }

    const surfaces: FestimSurfaceCoverage[] = surfaceSubdomains.map((surface) => {
        const link = regionLinkFor(state, surface);
        const bcIds = [...(bcIdsBySurface.get(surface.id) ?? [])];
        const role = link?.role;
        const status: FestimSurfaceCoverage['status'] =
            bcIds.length > 0 ? 'covered' : normalizeRole(role) === 'symmetry' ? 'no-flux' : 'unassigned';
        const detail =
            status === 'covered'
                ? `Covered by ${plural(bcIds.length, 'boundary condition')}.`
                : status === 'no-flux'
                  ? 'Symmetry surface; the natural no-flux boundary needs no condition.'
                  : 'No boundary condition; FESTIM applies natural no-flux. Add one if this surface is not intentional.';
        return {
            id: surface.id,
            ...(surface.name !== undefined ? { name: surface.name } : {}),
            ...(link?.selector !== undefined ? { selector: link.selector } : {}),
            ...(role !== undefined ? { role } : {}),
            bcIds,
            status,
            detail
        };
    });

    const materialById = new Map((state.materials ?? []).map((material) => [material.id, material] as const));
    const materialByName = new Map((state.materials ?? []).map((material) => [materialKey(material.name), material] as const));
    const volumes: FestimVolumeCoverage[] = volumeSubdomains.map((volume) => {
        const link = regionLinkFor(state, volume);
        const byId = volume.materialId !== undefined ? materialById.get(volume.materialId) : undefined;
        const authoredName = volume.material?.trim();
        const byName = authoredName !== undefined && authoredName.length > 0 ? materialByName.get(materialKey(authoredName)) : undefined;
        const material = byId ?? byName;
        const materialId = material?.id ?? volume.materialId;
        const materialName = material?.name ?? (authoredName !== undefined && authoredName.length > 0 ? authoredName : undefined);
        const sourceIds = sources
            .filter((source) => source.volumeId === volume.id)
            .map((source) => source.id)
            .sort((left, right) => left - right);
        const initialConditionIds = initialConditions
            .filter((condition) => condition.volumeId === volume.id)
            .map((condition) => condition.id)
            .sort((left, right) => left - right);
        const status: FestimVolumeCoverage['status'] = material !== undefined ? 'covered' : 'missing-material';
        const detail =
            status === 'covered'
                ? `${materialName ?? 'Material'} · ${volumeContext(sourceIds, initialConditionIds)}`
                : `No material bound · ${volumeContext(sourceIds, initialConditionIds)}`;
        return {
            id: volume.id,
            ...(volume.name !== undefined ? { name: volume.name } : {}),
            ...(link?.selector !== undefined ? { selector: link.selector } : {}),
            ...(materialId !== undefined ? { materialId } : {}),
            ...(materialName !== undefined ? { materialName } : {}),
            sourceIds,
            initialConditionIds,
            status,
            detail
        };
    });

    return {
        surfaces,
        volumes,
        linkIssues: collectLinkIssues(state, surfaces),
        counts: {
            surfaces: surfaces.length,
            covered: surfaces.filter((surface) => surface.status === 'covered').length,
            noFlux: surfaces.filter((surface) => surface.status === 'no-flux').length,
            unassigned: surfaces.filter((surface) => surface.status === 'unassigned').length,
            volumes: volumes.length,
            missingMaterials: volumes.filter((volume) => volume.status === 'missing-material').length
        }
    };
}

/** Advisory region-link checks driven by the authored subdomain namespaces. */
function collectLinkIssues(state: FestimState, surfaces: readonly FestimSurfaceCoverage[]): string[] {
    const issues: string[] = [];
    const links = state.regionLinks ?? [];
    const volumeIds = new Set((state.subdomains ?? []).filter((entry) => entry.kind === 'volume').map((entry) => entry.id));
    const surfaceIds = new Set((state.subdomains ?? []).filter((entry) => entry.kind === 'surface').map((entry) => entry.id));
    const seenSelectors = new Set<string>();
    const seenIds = new Set<string>();

    links.forEach((link, index) => {
        const selector = typeof link.selector === 'string' ? link.selector.trim() : '';
        if (selector.length === 0) {
            issues.push(`Region link ${index + 1} has no selector; the CAD binding is missing.`);
            return;
        }
        if (seenSelectors.has(selector)) {
            issues.push(`Region link selector '${selector}' is duplicated.`);
        } else {
            seenSelectors.add(selector);
        }
        const namespace = link.kind ?? 'volume';
        const idKey = `${namespace}.${link.id}`;
        if (seenIds.has(idKey)) {
            issues.push(`Region link id ${link.id} is duplicated in the ${namespace} namespace.`);
        } else {
            seenIds.add(idKey);
        }
        const known = namespace === 'volume' ? volumeIds : surfaceIds;
        if (!known.has(link.id)) {
            issues.push(`Region link '${selector}' points at unknown ${namespace} subdomain ${link.id}.`);
        }
    });

    const exteriorSurfaces = surfaces.filter(
        (surface) => normalizeRole(surface.name) === 'exterior' || normalizeRole(surface.selector) === 'exterior'
    );
    for (const surface of exteriorSurfaces) {
        if (surface.bcIds.length === 0) {
            issues.push(
                `The exterior fallback surface has no boundary condition; it stays no-flux. Name the CAD surfaces and mesh again for per-surface control.`
            );
        }
    }

    const hasXdmfMesh = (state.mesh ?? []).some((mesh) => mesh.kind === 'xdmf');
    if (hasXdmfMesh) {
        for (const surface of surfaces) {
            const name = surface.name?.trim();
            if (name === undefined || name.length === 0 || normalizeRole(name) === 'exterior') {
                continue;
            }
            if (surface.selector === undefined) {
                issues.push(`Surface '${name}' has no region link; Show in CAD cannot resolve its selector.`);
            }
        }
    }

    return issues;
}

/**
 * Focus target for a surface coverage row: a covered surface opens its first
 * boundary-condition card; an unassigned/no-flux surface opens its Mesh card.
 * @param surface - Surface coverage row.
 * @returns Dashboard tab and card anchor.
 */
export function coverageSurfaceTarget(surface: FestimSurfaceCoverage): FestimCoverageTarget {
    if (surface.status === 'covered' && surface.bcIds.length > 0) {
        return { tabId: 'boundary-conditions', focusPath: `boundaryConditions.${surface.bcIds[0]}` };
    }
    return { tabId: 'mesh', focusPath: `subdomains.${surface.id}` };
}

/**
 * Focus target for a volume coverage row: a material-bound volume opens its
 * material card; a missing-material volume opens its Mesh card.
 * @param volume - Volume coverage row.
 * @returns Dashboard tab and card anchor.
 */
export function coverageVolumeTarget(volume: FestimVolumeCoverage): FestimCoverageTarget {
    if (volume.status === 'covered' && volume.materialId !== undefined) {
        return { tabId: 'materials', focusPath: `materials.${volume.materialId}` };
    }
    return { tabId: 'mesh', focusPath: `subdomains.${volume.id}` };
}
