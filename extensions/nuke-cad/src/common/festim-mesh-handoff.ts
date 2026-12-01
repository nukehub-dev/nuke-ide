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
 * Build a neutral FESTIM mesh handoff from a completed CAD export build.
 *
 * @module nuke-cad/common
 */

import {
    NUKE_MESH_HANDOFF_VERSION,
    type NukeCadMeshHandoff,
    type NukeCadMeshInterface,
    type NukeCadMeshQuality
} from 'nuke-core/lib/common';
import type { DocumentUnits } from './cad-document';
import type { GeometryBuildResult, RegionManifestData, RegionManifestSurface, RegionManifestVolume } from './nuke-cad-protocol';

/** Result of converting a CAD build result into a handoff payload. */
export interface FestimMeshHandoffResult {
    readonly handoff?: NukeCadMeshHandoff;
    readonly error?: string;
    /** Non-fatal caveats carried into the payload (declared surfaces the mesher did not emit). */
    readonly warnings?: readonly string[];
}

/** Sorted, validated tag map plus the first validation failure. */
interface TagMapResult {
    readonly tags?: Record<string, number>;
    readonly error?: string;
}

/** Resolve one manifest volume by display name, then by selector. */
function resolveVolume(manifest: RegionManifestData | undefined, name: string): RegionManifestVolume | undefined {
    const volumes = manifest?.volumes ?? [];
    return volumes.find((volume) => volume.name?.trim() === name) ?? volumes.find((volume) => volume.selector === name);
}

/** Resolve one manifest surface by display name, then by selector. */
function resolveSurface(manifest: RegionManifestData | undefined, name: string): RegionManifestSurface | undefined {
    const surfaces = manifest?.surfaces ?? [];
    return surfaces.find((surface) => surface.name?.trim() === name) ?? surfaces.find((surface) => surface.selector === name);
}

/** Whether a manifest surface declares an internal interface instead of a boundary. */
function isInterfaceSurface(surface: RegionManifestSurface): boolean {
    return surface.role?.trim() === 'interface';
}

/** Whether an emitted tag map contains exactly this tag name. */
function hasEmittedTag(tags: Readonly<Record<string, number>> | undefined, name: string): boolean {
    return tags !== undefined && Object.prototype.hasOwnProperty.call(tags, name);
}

/** Resolve a manifest surface to its emitted facet tag (display name first, then selector). */
function emittedFacetName(facetTags: Readonly<Record<string, number>> | undefined, surface: RegionManifestSurface): string | undefined {
    return [surface.name?.trim(), surface.selector.trim()].find(
        (name) => name !== undefined && name.length > 0 && hasEmittedTag(facetTags, name)
    );
}

/** Resolve a manifest volume reference (its name or selector) to its emitted volume tag. */
function emittedVolumeName(
    manifest: RegionManifestData | undefined,
    volumeTags: Readonly<Record<string, number>> | undefined,
    reference: string
): string | undefined {
    const trimmed = reference.trim();
    if (trimmed.length === 0) {
        return undefined;
    }
    const volume = resolveVolume(manifest, trimmed);
    if (volume === undefined) {
        return undefined;
    }
    return [volume.name?.trim(), volume.selector.trim()].find(
        (name) => name !== undefined && name.length > 0 && hasEmittedTag(volumeTags, name)
    );
}

/**
 * Map emitted tag names to a manifest annotation, sorted by tag name.
 *
 * Only emitted tags appear, so a map never names a region the mesh lacks.
 * Empty annotations (untagged bodies/surfaces) and unresolved names are
 * omitted rather than written as blanks.
 */
function annotationByTag(
    tags: Readonly<Record<string, number>> | undefined,
    read: (name: string) => string | undefined
): Readonly<Record<string, string>> | undefined {
    const entries: Array<[string, string]> = [];
    for (const name of Object.keys(tags ?? {}).sort((left, right) => left.localeCompare(right))) {
        const value = read(name)?.trim();
        if (value !== undefined && value.length > 0) {
            entries.push([name, value]);
        }
    }
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** Quality summary from the mesh report, when the backend produced one. */
function qualitySummary(result: GeometryBuildResult): NukeCadMeshQuality | undefined {
    const report = result.meshReport;
    const quality = report?.quality;
    if (report?.elementCount === undefined || report.nodeCount === undefined || quality === undefined) {
        return undefined;
    }
    const metrics = [
        quality.minDihedralDeg,
        quality.maxDihedralDeg,
        quality.minAspectRatio,
        quality.maxAspectRatio,
        quality.meanAspectRatio
    ];
    if (!metrics.every((metric) => Number.isFinite(metric))) {
        return undefined;
    }
    return {
        elementCount: report.elementCount,
        nodeCount: report.nodeCount,
        minDihedralDeg: quality.minDihedralDeg,
        maxDihedralDeg: quality.maxDihedralDeg,
        minAspectRatio: quality.minAspectRatio,
        maxAspectRatio: quality.maxAspectRatio,
        meanAspectRatio: quality.meanAspectRatio
    };
}

/**
 * Sort a report tag map by name and refuse invalid ids.
 *
 * The CAD mesher writes 1-based tag ids that must survive verbatim: this only
 * orders the keys and validates them, it never renumbers. Zero, negative,
 * fractional, empty-name, and duplicate-id entries are refused so a receiving
 * scaffold cannot silently lose or mis-target a boundary condition.
 */
function sortedTagMap(tags: Readonly<Record<string, number>> | undefined, kind: 'volume' | 'facet'): TagMapResult {
    if (tags === undefined) {
        return {};
    }
    const ids = new Set<number>();
    const entries: Array<[string, number]> = [];
    for (const [name, id] of Object.entries(tags).sort(([left], [right]) => left.localeCompare(right))) {
        if (name.trim().length === 0) {
            return { error: `The ${kind} tag map contains an empty name.` };
        }
        if (!Number.isInteger(id) || id <= 0) {
            return { error: `The ${kind} tag '${name}' has id ${String(id)}; tag ids must be positive integers.` };
        }
        if (ids.has(id)) {
            return { error: `The ${kind} tag '${name}' repeats id ${id}; tag ids must be unique.` };
        }
        ids.add(id);
        entries.push([name, id]);
    }
    return { tags: Object.fromEntries(entries) };
}

/**
 * Convert CAD document units to the metre scale FESTIM expects.
 *
 * nuke-cad model units are centimetres unless a document declares otherwise;
 * the parameterless script path therefore defaults to 0.01. A unitless
 * document is the legacy centimetre convention.
 */
export function festimLengthScale(units: DocumentUnits | undefined): number {
    switch (units) {
        case 'mm':
            return 0.001;
        case 'm':
            return 1;
        case 'cm':
        default:
            return 0.01;
    }
}

/**
 * Convert a CAD build result into a FESTIM handoff, or explain what is missing.
 *
 * The export build must have written the XDMF volume/facet pair and its mesh
 * report must carry the renamed grid/tag datasets; otherwise FESTIM's
 * `MeshFromXDMF` cannot read the files.
 *
 * @param sourceDocument - CAD document, script, or STEP the mesh came from.
 * @param result - Completed CAD export build.
 */
export function buildFestimMeshHandoff(sourceDocument: string | undefined, result: GeometryBuildResult): FestimMeshHandoffResult {
    if (result.success !== true) {
        return { error: result.error ?? 'The CAD build failed.' };
    }
    if (result.meshSuccess === false) {
        return { error: result.meshError ?? 'The FEM mesh export failed.' };
    }
    const xdmf = result.meshReport?.xdmf;
    if (result.xdmfPath === undefined || result.facetXdmfPath === undefined || xdmf === undefined) {
        return { error: 'The build did not write an XDMF volume/facet pair.' };
    }
    const volumes = sortedTagMap(result.meshReport?.volumeTags, 'volume');
    if (volumes.error !== undefined) {
        return { error: volumes.error };
    }
    const facets = sortedTagMap(result.meshReport?.facetTags, 'facet');
    if (facets.error !== undefined) {
        return { error: facets.error };
    }
    const warnings: string[] = [];
    // `exterior` is the mesher's fallback for a surface-less component. It must
    // never share a facet map with named surfaces: a scaffold would then carry a
    // boundary condition target covering faces the author already named.
    let facetTags = facets.tags;
    if (facetTags !== undefined) {
        const named = Object.fromEntries(Object.entries(facetTags).filter(([name]) => name !== 'exterior'));
        if (Object.keys(named).length > 0) {
            if (Object.keys(named).length !== Object.keys(facetTags).length) {
                warnings.push('The mesh report mixed the exterior fallback with named surfaces; the exterior tag was ignored.');
            }
            facetTags = named;
        }
    }
    const manifest = result.regionManifest;
    const declaredNames = (manifest?.surfaces ?? [])
        .filter((surface) => !isInterfaceSurface(surface))
        .map((surface) => (surface.name !== undefined && surface.name.trim().length > 0 ? surface.name.trim() : surface.selector.trim()))
        .filter((name) => name.length > 0);
    const emittedNames = new Set(Object.keys(facetTags ?? {}));
    for (const name of declaredNames) {
        if (!emittedNames.has(name)) {
            warnings.push(
                `The CAD region manifest declares surface '${name}', but the mesher did not emit it; no boundary condition can target it.`
            );
        }
    }
    const interfaces: NukeCadMeshInterface[] = [];
    const interfaceSurfaces = new Set<string>();
    for (const surface of manifest?.surfaces ?? []) {
        if (!isInterfaceSurface(surface)) {
            continue;
        }
        const label = surface.name?.trim() || surface.selector.trim() || '(unnamed surface)';
        const references = surface.volumes;
        if (!Array.isArray(references) || references.length !== 2 || !references.every((reference) => typeof reference === 'string')) {
            warnings.push(
                `The CAD region manifest declares interface surface '${label}' without two volume references; the interface was ignored.`
            );
            continue;
        }
        const emittedSurface = emittedFacetName(facetTags, surface);
        if (emittedSurface === undefined) {
            warnings.push(
                `The CAD region manifest declares interface surface '${label}', but the mesher did not emit it; the interface was ignored.`
            );
            continue;
        }
        if (interfaceSurfaces.has(emittedSurface)) {
            warnings.push(
                `The CAD region manifest maps more than one interface to facet tag '${emittedSurface}'; the duplicate was ignored.`
            );
            continue;
        }
        const [firstReference, secondReference] = references;
        const first = emittedVolumeName(manifest, volumes.tags, firstReference);
        const second = emittedVolumeName(manifest, volumes.tags, secondReference);
        if (first === undefined || second === undefined) {
            const missing = [firstReference, secondReference].filter(
                (reference) => emittedVolumeName(manifest, volumes.tags, reference) === undefined
            );
            const names = missing.map((reference) => `'${reference}'`).join(' and ');
            warnings.push(
                `The CAD region manifest declares interface surface '${label}' between '${firstReference}' and '${secondReference}', but ${names} ${
                    missing.length > 1 ? 'do' : 'does'
                } not resolve to an emitted volume tag; the interface was ignored.`
            );
            continue;
        }
        if (first === second) {
            warnings.push(
                `The CAD region manifest declares interface surface '${label}' between '${firstReference}' and '${secondReference}', but both resolve to volume '${first}'; an interface needs two distinct volumes.`
            );
            continue;
        }
        interfaceSurfaces.add(emittedSurface);
        interfaces.push({ surface: emittedSurface, volumes: [first, second] });
    }
    interfaces.sort((left, right) => left.surface.localeCompare(right.surface));
    const blockDimension = result.meshReport?.blocks.find((block) => block.dimension === 2 || block.dimension === 3)?.dimension;
    const meshDimension = blockDimension === 2 || blockDimension === 3 ? blockDimension : undefined;
    const regionMaterials = annotationByTag(volumes.tags, (name) => resolveVolume(manifest, name)?.material);
    const surfaceRoles = annotationByTag(facetTags, (name) => resolveSurface(manifest, name)?.role);
    const quality = qualitySummary(result);
    const qualityReportPath = result.meshReportPath?.trim();
    return {
        handoff: {
            version: NUKE_MESH_HANDOFF_VERSION,
            ...(sourceDocument !== undefined ? { sourceDocument } : {}),
            volumeFile: result.xdmfPath,
            facetFile: result.facetXdmfPath,
            meshName: xdmf.meshName,
            volumeMeshtagsName: xdmf.volumeTagName,
            surfaceMeshtagsName: xdmf.facetTagName,
            ...(volumes.tags !== undefined ? { volumeTags: volumes.tags } : {}),
            ...(facetTags !== undefined && Object.keys(facetTags).length > 0 ? { facetTags } : {}),
            ...(warnings.length > 0 ? { warnings } : {}),
            ...(meshDimension !== undefined ? { meshDimension } : {}),
            ...(quality !== undefined ? { quality } : {}),
            ...(qualityReportPath !== undefined && qualityReportPath.length > 0 ? { qualityReportPath } : {}),
            ...(regionMaterials !== undefined ? { regionMaterials } : {}),
            ...(surfaceRoles !== undefined ? { surfaceRoles } : {}),
            ...(interfaces.length > 0 ? { interfaces } : {}),
            coordinateSystem: 'cartesian'
        },
        ...(warnings.length > 0 ? { warnings } : {})
    };
}
