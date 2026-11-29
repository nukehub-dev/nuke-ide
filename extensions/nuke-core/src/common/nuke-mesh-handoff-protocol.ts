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
 * Neutral CAD → FESTIM mesh handoff contract.
 *
 * nuke-cad writes a `<stem>.festim-mesh.json` manifest beside the XDMF pair and
 * asks nuke-core's command bus to open the payload in FESTIM Studio. Keeping the
 * shape here avoids a compile-time dependency between the two extensions and
 * makes the manifest readable by the FESTIM "Import CAD mesh" action later.
 *
 * @module nuke-core/common
 */

/** Manifest version written by the CAD mesher. */
export const NUKE_MESH_HANDOFF_VERSION = 1;

/** File suffix for the manifest written beside the XDMF volume pair. */
export const NUKE_MESH_HANDOFF_SUFFIX = '.festim-mesh.json';

/** Command FESTIM Studio registers to receive a CAD mesh payload. */
export const NUKE_FESTIM_MESH_HANDOFF_COMMAND = 'nuke.festim.importCadMesh';

/** Command nuke-cad registers to mesh the active CAD model for FESTIM. */
export const NUKE_CAD_MESH_FOR_FESTIM_COMMAND = 'nuke.cad.meshForFestim';

/** One tagged region from the CAD mesh report (block or sideset name to id). */
export type NukeMeshTagMap = Readonly<Record<string, number>>;

/** Advisory mesh-quality threshold: warn below this minimum dihedral angle (degrees). */
export const NUKE_MESH_QUALITY_MIN_DIHEDRAL_DEG = 10;

/** Advisory mesh-quality threshold: warn above this maximum edge-aspect ratio. */
export const NUKE_MESH_QUALITY_MAX_ASPECT_RATIO = 50;

/**
 * Summary of the CAD mesher's quality report.
 *
 * Counts let a receiver judge cost before running; the metrics are advisory.
 * A poor mesh is still handed off — the receiving solver decides whether it
 * converges.
 */
export interface NukeCadMeshQuality {
    readonly elementCount: number;
    readonly nodeCount: number;
    readonly minDihedralDeg: number;
    readonly maxDihedralDeg: number;
    readonly minAspectRatio: number;
    readonly maxAspectRatio: number;
    readonly meanAspectRatio: number;
}

/**
 * One internal interface surface joining two tagged volumes.
 *
 * `surface` is an emitted facet-tag name and `volumes` are emitted volume-tag
 * names, never CAD selectors. The receiving scaffold creates one interface
 * coupling the two volumes and skips the surface as a boundary surface.
 */
export interface NukeCadMeshInterface {
    /** Emitted facet-tag name. */
    readonly surface: string;
    /** Emitted volume-tag names joined by the surface. */
    readonly volumes: readonly [string, string];
}

/**
 * Payload handed from nuke-cad to FESTIM Studio after a FEM mesh build.
 *
 * Paths are absolute so the receiving project can run from any working
 * directory; tag ids are the 1-based integers written into the XDMF meshtags.
 * Each id is unique within its map and maps sorted by name, so a receiving
 * scaffold creates one deterministically ordered subdomain per tag.
 */
export interface NukeCadMeshHandoff {
    readonly version: typeof NUKE_MESH_HANDOFF_VERSION;
    /** CAD document, script, or STEP the mesh came from (display only). */
    readonly sourceDocument?: string;
    /** Absolute path to the volume XDMF file. */
    readonly volumeFile: string;
    /** Absolute path to the facet XDMF file. */
    readonly facetFile: string;
    /** Grid name in the volume XDMF (`Grid` for meshio output). */
    readonly meshName: string;
    /** Cell-tag dataset name in the volume XDMF. */
    readonly volumeMeshtagsName: string;
    /** Facet-tag dataset name in the facet XDMF. */
    readonly surfaceMeshtagsName: string;
    /** Volume block name → subdomain id. */
    readonly volumeTags?: NukeMeshTagMap;
    /** Facet sideset name → subdomain id. */
    readonly facetTags?: NukeMeshTagMap;
    /** Non-fatal caveats from the CAD mesher (for example a declared surface it did not emit). */
    readonly warnings?: readonly string[];
    /** Topological dimension of the volume mesh (2 or 3). */
    readonly meshDimension?: 2 | 3;
    /** Coordinate system declared by the mesher. */
    readonly coordinateSystem?: 'cartesian' | 'cylindrical' | 'spherical';
    /** Mesh quality summary from `<stem>.mesh.report.json` (advisory, never a gate). */
    readonly quality?: NukeCadMeshQuality;
    /** Absolute path to the `<stem>.mesh.report.json` quality report. */
    readonly qualityReportPath?: string;
    /** Volume tag name → CAD material tag (only tagged manifest volumes with an emitted block). */
    readonly regionMaterials?: Readonly<Record<string, string>>;
    /** Facet tag name → CAD surface role (only tagged manifest surfaces with an emitted sideset). */
    readonly surfaceRoles?: Readonly<Record<string, string>>;
    /**
     * Internal interfaces between two tagged volumes, sorted by surface name.
     *
     * Interface facet tags stay in {@link facetTags} with a `surfaceRoles`
     * value of `interface`; a receiver creates one interface per entry and
     * must not also treat those tags as boundary surfaces.
     */
    readonly interfaces?: readonly NukeCadMeshInterface[];
}

/** Validate a tag map: non-empty names, positive integer ids, and unique ids. */
function isTagMap(value: unknown): value is NukeMeshTagMap {
    if (value === undefined) {
        return true;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    const ids = new Set<number>();
    for (const [name, id] of Object.entries(value as Record<string, unknown>)) {
        if (name.trim().length === 0 || !Number.isInteger(id) || (id as number) <= 0 || ids.has(id as number)) {
            return false;
        }
        ids.add(id as number);
    }
    return true;
}

/** Validate the optional handoff warnings: non-empty strings only. */
function isWarningList(value: unknown): value is readonly string[] {
    if (value === undefined) {
        return true;
    }
    if (!Array.isArray(value)) {
        return false;
    }
    return value.every((warning) => typeof warning === 'string' && warning.trim().length > 0);
}

/** Validate an optional flat map of non-empty string values. */
function isStringMap(value: unknown): value is Readonly<Record<string, string>> {
    if (value === undefined) {
        return true;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    return Object.entries(value as Record<string, unknown>).every(
        ([name, entry]) => name.trim().length > 0 && typeof entry === 'string' && entry.trim().length > 0
    );
}

/** Validate the optional interface list: emitted tag names, exactly two distinct volumes, unique surfaces. */
function isInterfaceList(value: unknown, facetTags: unknown, volumeTags: unknown): value is readonly NukeCadMeshInterface[] {
    if (value === undefined) {
        return true;
    }
    if (!Array.isArray(value)) {
        return false;
    }
    const facets = emittedTagNames(facetTags);
    const volumes = emittedTagNames(volumeTags);
    const surfaces = new Set<string>();
    for (const entry of value) {
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
            return false;
        }
        const candidate = entry as { readonly surface?: unknown; readonly volumes?: unknown };
        const surface = candidate.surface;
        if (typeof surface !== 'string' || surface.trim().length === 0 || surfaces.has(surface) || !facets.has(surface)) {
            return false;
        }
        const references = candidate.volumes;
        if (!Array.isArray(references) || references.length !== 2) {
            return false;
        }
        const [first, second] = references as readonly unknown[];
        if (
            typeof first !== 'string' ||
            first.trim().length === 0 ||
            typeof second !== 'string' ||
            second.trim().length === 0 ||
            first === second ||
            !volumes.has(first) ||
            !volumes.has(second)
        ) {
            return false;
        }
        surfaces.add(surface);
    }
    return true;
}

/** Emitted tag names of a tag map, or an empty set when the map is absent or malformed. */
function emittedTagNames(tags: unknown): ReadonlySet<string> {
    if (typeof tags !== 'object' || tags === null || Array.isArray(tags)) {
        return new Set<string>();
    }
    return new Set(Object.keys(tags as Record<string, unknown>));
}

/** Validate the optional quality summary: finite counts and metrics only. */
function isQualitySummary(value: unknown): value is NukeCadMeshQuality {
    if (value === undefined) {
        return true;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    const candidate = value as Record<string, unknown>;
    for (const key of ['elementCount', 'nodeCount'] as const) {
        const count = candidate[key];
        if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
            return false;
        }
    }
    for (const key of ['minDihedralDeg', 'maxDihedralDeg', 'minAspectRatio', 'maxAspectRatio', 'meanAspectRatio'] as const) {
        const metric = candidate[key];
        if (typeof metric !== 'number' || !Number.isFinite(metric)) {
            return false;
        }
    }
    return true;
}

/** Whether a parsed manifest is a supported CAD → FESTIM handoff payload. */
export function isNukeCadMeshHandoff(value: unknown): value is NukeCadMeshHandoff {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const candidate = value as Partial<Record<keyof NukeCadMeshHandoff, unknown>>;
    if (candidate.version !== NUKE_MESH_HANDOFF_VERSION) {
        return false;
    }
    for (const key of ['volumeFile', 'facetFile', 'meshName', 'volumeMeshtagsName', 'surfaceMeshtagsName'] as const) {
        if (typeof candidate[key] !== 'string' || (candidate[key] as string).trim().length === 0) {
            return false;
        }
    }
    if (candidate.sourceDocument !== undefined && typeof candidate.sourceDocument !== 'string') {
        return false;
    }
    if (
        candidate.qualityReportPath !== undefined &&
        (typeof candidate.qualityReportPath !== 'string' || candidate.qualityReportPath.trim().length === 0)
    ) {
        return false;
    }
    if (
        candidate.coordinateSystem !== undefined &&
        candidate.coordinateSystem !== 'cartesian' &&
        candidate.coordinateSystem !== 'cylindrical' &&
        candidate.coordinateSystem !== 'spherical'
    ) {
        return false;
    }
    if (candidate.meshDimension !== undefined && candidate.meshDimension !== 2 && candidate.meshDimension !== 3) {
        return false;
    }
    return (
        isTagMap(candidate.volumeTags) &&
        isTagMap(candidate.facetTags) &&
        isWarningList(candidate.warnings) &&
        isQualitySummary(candidate.quality) &&
        isStringMap(candidate.regionMaterials) &&
        isStringMap(candidate.surfaceRoles) &&
        isInterfaceList(candidate.interfaces, candidate.facetTags, candidate.volumeTags)
    );
}
