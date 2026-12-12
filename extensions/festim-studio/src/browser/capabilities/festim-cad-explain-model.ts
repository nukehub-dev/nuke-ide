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
 * Bounded, redacted evidence for explaining one CAD mesh import.
 *
 * The dashboard builds the snapshot at import time from the handoff payload
 * and the scaffold `buildFestimCadMeshProject` produced from it (the Mesh tab
 * → From CAD → Explain button publishes it for the read-only
 * `nuke.festim.explainCadImport` capability), because the quality summary and
 * the skipped-surface warnings are not retained in the project state. Every
 * array is capped and absolute paths survive only as basenames, so the
 * snapshot is safe to hand to a model call.
 *
 * @module festim-studio/browser/capabilities
 */

import { NUKE_MESH_QUALITY_MAX_ASPECT_RATIO, NUKE_MESH_QUALITY_MIN_DIHEDRAL_DEG, type NukeCadMeshHandoff } from 'nuke-core/lib/common';
import type { FestimCadMeshProject } from '../../common/cad-mesh-import';

/** Maximum entries kept in any evidence array. */
const MAX_CAD_EXPLAIN_ENTRIES = 20;

/** One handoff volume tag with its CAD material annotation. */
export interface FestimCadRegionEvidence {
    readonly tag: string;
    readonly id: number;
    readonly material?: string;
}

/** One handoff facet tag with its CAD surface role and interface marker. */
export interface FestimCadSurfaceEvidence {
    readonly tag: string;
    readonly id: number;
    readonly role?: string;
    readonly interface: boolean;
}

/** Mesh quality summary from the handoff, with threshold verdicts. */
export interface FestimCadQualityEvidence {
    readonly elementCount: number;
    readonly nodeCount: number;
    readonly minDihedralDeg: number | null;
    readonly maxDihedralDeg: number | null;
    readonly minAspectRatio: number | null;
    readonly maxAspectRatio: number | null;
    readonly meanAspectRatio: number | null;
    readonly belowMinDihedralThreshold: boolean;
    readonly aboveMaxAspectThreshold: boolean;
}

/**
 * Bounded, redacted evidence for explaining one CAD mesh import: the source
 * document name only, the region/volume and surface tags with materials and
 * roles from the handoff manifest, the mesh quality review summary, the
 * planned FESTIM scaffold effect, and the import warnings (including any
 * skipped surfaces).
 */
export interface FestimCadExplainEvidence {
    /** Source CAD document basename, or the volume file basename when the handoff names none. */
    readonly sourceDocument: string;
    readonly volumeFile: string;
    readonly facetFile: string;
    readonly meshDimension: number;
    readonly coordinateSystem: string;
    readonly quality?: FestimCadQualityEvidence;
    readonly regions: readonly FestimCadRegionEvidence[];
    readonly regionCount: number;
    readonly regionsTruncated: boolean;
    readonly surfaces: readonly FestimCadSurfaceEvidence[];
    readonly surfaceCount: number;
    readonly surfacesTruncated: boolean;
    readonly materials: readonly {
        readonly id: number;
        readonly name: string;
        readonly library?: string;
        readonly citation?: string;
    }[];
    readonly scaffold: {
        readonly problemKind: string;
        readonly volumeSubdomainCount: number;
        readonly surfaceSubdomainCount: number;
        readonly species: readonly { readonly id: number; readonly name: string; readonly mobile: boolean }[];
        readonly temperatureKinds: readonly string[];
        readonly interfaces: readonly {
            readonly id: number;
            readonly name: string;
            readonly subdomains: readonly number[];
            readonly method?: string;
            readonly mode?: string;
        }[];
        readonly exports: readonly { readonly kind: string; readonly filename: string }[];
        readonly boundaryConditionHints: readonly { readonly surface: string; readonly subdomainId: number; readonly role: string }[];
        readonly notes: readonly string[];
    };
    readonly warnings: readonly { readonly severity: 'warning'; readonly message: string }[];
    readonly warningCount: number;
    readonly warningsTruncated: boolean;
    /**
     * `metadata.created` of the scaffold state the evidence was built from.
     * The dashboard clears the snapshot when a reload carries a different
     * case identity, so evidence never outlives the imported project.
     */
    readonly caseCreated?: string;
}

/** Basename of a path (directory components never reach the evidence). */
function cadEvidenceBasename(filePath: string): string {
    const parts = filePath.split(/[\\/]/).filter((part) => part.length > 0);
    return parts[parts.length - 1] ?? filePath;
}

/** Replace absolute path runs in free text with their basename and cap the length. */
function redactCadEvidenceText(text: string, maxLength = 512): string {
    const redacted = text
        .replace(/(^|[\s('":])(?:[A-Za-z]:)?(?:[\\/][^\s:'"\\/]+)+[\\/]?/g, (_match, prefix: string) => {
            return `${prefix}${cadEvidenceBasename(_match.trim())}`;
        })
        .replace(/\s+/g, ' ')
        .trim();
    return redacted.length > maxLength ? redacted.slice(0, maxLength) : redacted;
}

/** Trimmed non-empty annotation, or `undefined` when absent or blank. */
function cadAnnotation(value: string | undefined): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const text = redactCadEvidenceText(value, 128);
    return text.length > 0 ? text : undefined;
}

/** Keep a finite number, or `null` when the value is unavailable. */
function cadEvidenceNumber(value: number | undefined): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Sorted `[tag, id]` entries of a handoff tag map (manifest order is by name). */
function sortedTags(tags: Readonly<Record<string, number>> | undefined): Array<{ tag: string; id: number }> {
    return Object.entries(tags ?? {})
        .filter(([tag, id]) => tag.trim().length > 0 && Number.isInteger(id) && id > 0)
        .map(([tag, id]) => ({ tag, id }))
        .sort((left, right) => left.tag.localeCompare(right.tag));
}

/**
 * Build the bounded, redacted evidence snapshot the read-only
 * `nuke.festim.explainCadImport` capability returns for the last CAD mesh
 * import. Pure over the handoff payload and the scaffold built from it;
 * every array is capped and absolute paths survive only as basenames.
 */
export function buildCadExplainEvidence(handoff: NukeCadMeshHandoff, scaffold: FestimCadMeshProject): FestimCadExplainEvidence {
    const state = scaffold.state;
    const interfaceSurfaces = new Set((handoff.interfaces ?? []).map((entry) => entry.surface.trim()));
    const regionEntries = sortedTags(handoff.volumeTags);
    const surfaceEntries = sortedTags(handoff.facetTags);
    const quality = handoff.quality;
    const boundaryConditionHints = (state.regionLinks ?? [])
        .filter((link) => link.kind === 'surface' && link.role !== undefined)
        .map((link) => ({
            surface: redactCadEvidenceText(link.selector, 128),
            subdomainId: link.id,
            role: redactCadEvidenceText(link.role ?? '', 128)
        }))
        .sort((left, right) => left.surface.localeCompare(right.surface));
    const notes: string[] = [];
    if (state.materials.some((material) => material.d0 === undefined && material.diffusivity === undefined)) {
        notes.push('Materials are name-only: assign D0/ED or pick a fusion-library entry before running.');
    }
    notes.push('No boundary conditions are created; assign them per surface subdomain (surface roles are hints, not boundary conditions).');
    if ((state.interfaces ?? []).length > 0) {
        notes.push('Interfaces switch the scaffold to the discontinuous family with per-volume field and inventory exports.');
    }
    return {
        sourceDocument: cadAnnotation(handoff.sourceDocument) ?? cadEvidenceBasename(handoff.volumeFile) ?? 'CAD document',
        volumeFile: cadEvidenceBasename(handoff.volumeFile),
        facetFile: cadEvidenceBasename(handoff.facetFile),
        meshDimension: handoff.meshDimension ?? state.mesh[0]?.meshDimension ?? 3,
        coordinateSystem: handoff.coordinateSystem ?? state.mesh[0]?.coordinateSystem ?? 'cartesian',
        ...(quality !== undefined
            ? {
                  quality: {
                      elementCount: cadEvidenceNumber(quality.elementCount) ?? 0,
                      nodeCount: cadEvidenceNumber(quality.nodeCount) ?? 0,
                      minDihedralDeg: cadEvidenceNumber(quality.minDihedralDeg),
                      maxDihedralDeg: cadEvidenceNumber(quality.maxDihedralDeg),
                      minAspectRatio: cadEvidenceNumber(quality.minAspectRatio),
                      maxAspectRatio: cadEvidenceNumber(quality.maxAspectRatio),
                      meanAspectRatio: cadEvidenceNumber(quality.meanAspectRatio),
                      belowMinDihedralThreshold:
                          typeof quality.minDihedralDeg === 'number' && quality.minDihedralDeg < NUKE_MESH_QUALITY_MIN_DIHEDRAL_DEG,
                      aboveMaxAspectThreshold:
                          typeof quality.maxAspectRatio === 'number' && quality.maxAspectRatio > NUKE_MESH_QUALITY_MAX_ASPECT_RATIO
                  }
              }
            : {}),
        regions: regionEntries.slice(0, MAX_CAD_EXPLAIN_ENTRIES).map((entry) => {
            const material = cadAnnotation(handoff.regionMaterials?.[entry.tag]);
            return {
                tag: redactCadEvidenceText(entry.tag, 128),
                id: entry.id,
                ...(material !== undefined ? { material } : {})
            };
        }),
        regionCount: regionEntries.length,
        regionsTruncated: regionEntries.length > MAX_CAD_EXPLAIN_ENTRIES,
        surfaces: surfaceEntries.slice(0, MAX_CAD_EXPLAIN_ENTRIES).map((entry) => {
            const role = cadAnnotation(handoff.surfaceRoles?.[entry.tag]);
            return {
                tag: redactCadEvidenceText(entry.tag, 128),
                id: entry.id,
                ...(role !== undefined ? { role } : {}),
                interface: interfaceSurfaces.has(entry.tag)
            };
        }),
        surfaceCount: surfaceEntries.length,
        surfacesTruncated: surfaceEntries.length > MAX_CAD_EXPLAIN_ENTRIES,
        materials: state.materials.slice(0, MAX_CAD_EXPLAIN_ENTRIES).map((material) => ({
            id: material.id,
            name: redactCadEvidenceText(material.name, 128),
            ...(material.library !== undefined ? { library: redactCadEvidenceText(material.library, 128) } : {}),
            ...(material.citation !== undefined ? { citation: redactCadEvidenceText(material.citation, 256) } : {})
        })),
        scaffold: {
            problemKind: state.problemKind ?? 'continuous',
            volumeSubdomainCount: state.subdomains.filter((entry) => entry.kind === 'volume').length,
            surfaceSubdomainCount: state.subdomains.filter((entry) => entry.kind === 'surface').length,
            species: state.species.slice(0, MAX_CAD_EXPLAIN_ENTRIES).map((species) => ({
                id: species.id,
                name: redactCadEvidenceText(species.name, 128),
                mobile: species.mobile
            })),
            temperatureKinds: (state.temperature ?? []).slice(0, MAX_CAD_EXPLAIN_ENTRIES).map((entry) => entry.kind),
            interfaces: (state.interfaces ?? []).slice(0, MAX_CAD_EXPLAIN_ENTRIES).map((entry) => ({
                id: entry.id,
                name: redactCadEvidenceText(entry.name ?? '', 128),
                subdomains: [...(entry.subdomains ?? [])],
                ...(entry.method !== undefined ? { method: entry.method } : {}),
                ...(entry.mode !== undefined ? { mode: entry.mode } : {})
            })),
            exports: state.exports.slice(0, MAX_CAD_EXPLAIN_ENTRIES).map((entry) => ({
                kind: entry.kind,
                filename: redactCadEvidenceText(entry.filename ?? '', 128)
            })),
            boundaryConditionHints: boundaryConditionHints.slice(0, MAX_CAD_EXPLAIN_ENTRIES),
            notes: notes.slice(0, MAX_CAD_EXPLAIN_ENTRIES)
        },
        warnings: scaffold.warnings.slice(0, MAX_CAD_EXPLAIN_ENTRIES).map((warning) => ({
            severity: 'warning' as const,
            message: redactCadEvidenceText(warning, 512)
        })),
        warningCount: scaffold.warnings.length,
        warningsTruncated: scaffold.warnings.length > MAX_CAD_EXPLAIN_ENTRIES,
        ...(state.metadata.created !== undefined ? { caseCreated: state.metadata.created } : {})
    };
}
