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
 * Pure geometry mapping for transient repair previews.
 *
 * Maps a repair candidate fingerprint from a build result to current
 * tessellation rows by exact normalized fingerprint matching and build
 * provenance. Candidate ids are rebuild-local display labels and are never
 * parsed into mesh indexes; scores only order the repair list. Reversed edge
 * endpoints are normalized only as a complete endpoint swap, and duplicate
 * edge rows collapse only when occurrence, solid, fingerprint and sampled
 * polyline path agree within tolerance.
 *
 * @module nuke-cad/browser/geometry
 */

import type { ReferenceResolutionResult } from '../../common/nuke-cad-protocol';
import { validateEdgeFingerprint, validateFaceFingerprint, type EdgeFingerprint, type FaceFingerprint } from '../../common/topology-refs';

/** Type-specific numeric tolerances for normalized fingerprint matching. */
export interface NumericMatchTolerance {
    readonly absolute: number;
    readonly relative: number;
}

export interface RepairPreviewTolerances {
    readonly coordinate: NumericMatchTolerance;
    readonly length: NumericMatchTolerance;
    readonly area: NumericMatchTolerance;
    readonly radius: NumericMatchTolerance;
    readonly angleRadians: number;
    readonly path: NumericMatchTolerance;
}

/**
 * Tight finite tolerances used to normalize OCP fingerprint values and
 * duplicate edge sampled paths. Coordinate/length values are compared as
 * `abs(a-b) <= max(absolute, relative * max(|a|, |b|))`; directions use an
 * angular bound. Fingerprints are extracted from BRep doubles, so drift is
 * expected to be tiny; sampled paths live in float32 tessellation buffers and
 * use a slightly wider path tolerance.
 */
export const REPAIR_PREVIEW_TOLERANCES: RepairPreviewTolerances = {
    coordinate: { absolute: 1e-6, relative: 1e-6 },
    length: { absolute: 1e-6, relative: 1e-5 },
    area: { absolute: 1e-8, relative: 1e-5 },
    radius: { absolute: 1e-6, relative: 1e-5 },
    angleRadians: 1e-5,
    path: { absolute: 1e-5, relative: 1e-6 }
};

/**
 * Identity stamp tying reference results to the accepted build and displayed
 * mesh. Epoch/revision come from the document store; build/mesh generations
 * advance when a build is accepted and its tessellation installed.
 */
export interface RepairPreviewProvenance {
    readonly documentEpoch: number;
    readonly revision: number;
    readonly buildGeneration: number;
    readonly meshGeneration: number;
    readonly buildSucceeded: boolean;
    readonly buildStamp?: string;
}

/** Reference resolution result carrying optional runtime provenance metadata. */
export interface StampedReferenceResolutionResult extends ReferenceResolutionResult {
    readonly provenance?: RepairPreviewProvenance;
}

/** Minimal face row needed for repair preview mapping (structurally compatible with ParsedTessFace). */
export interface RepairPreviewFaceRow {
    readonly solidId: number;
    readonly faceId: number;
    readonly bodyId?: string;
    readonly instanceId?: string;
    readonly fingerprint?: FaceFingerprint;
}

/** Minimal edge row needed for repair preview mapping (structurally compatible with ParsedTessEdge). */
export interface RepairPreviewEdgeRow {
    readonly solidId: number;
    readonly edgeId: number;
    readonly bodyId?: string;
    readonly instanceId?: string;
    readonly fingerprint?: EdgeFingerprint;
    readonly positions: ArrayLike<number>;
    readonly pointCount?: number;
}

/** Minimal solid row for body/occurrence attribution. */
export interface RepairPreviewSolidRow {
    readonly solidId: number;
    readonly bodyId?: string;
    readonly instanceId?: string;
}

/** Structural subset of ParsedTessData consumed by the resolver. */
export interface RepairPreviewTessellation {
    readonly faces: readonly RepairPreviewFaceRow[];
    readonly edges: readonly RepairPreviewEdgeRow[];
    readonly solids?: readonly RepairPreviewSolidRow[];
}

/** Candidate identity handed to the mapping resolver. */
export interface RepairReferenceCandidate {
    /** Owning feature of the failed reference result. */
    readonly featureId: string;
    /** Document path of the broken reference. */
    readonly path: string;
    /** Producing feature recorded on the original TopologyRef. */
    readonly sourceFeatureId?: string;
    /** Body owning the source feature, when derivable from the document. */
    readonly sourceBodyId?: string;
    /** Assembly instance scope, when the reference belongs to one occurrence. */
    readonly sourceOccurrenceId?: string;
    readonly kind: 'face' | 'edge';
    readonly fingerprint?: FaceFingerprint | EdgeFingerprint;
    /** Display-only candidate id; never used for geometry mapping. */
    readonly candidateId?: string;
    /** Display-only similarity score; never used for geometry mapping. */
    readonly score?: number;
    /** Provenance stamped on the reference result at build acceptance. */
    readonly provenance?: RepairPreviewProvenance;
}

export type RepairPreviewUnavailableReason =
    | 'missing-provenance'
    | 'stale-provenance'
    | 'failed-build'
    | 'missing-fingerprint'
    | 'invalid-fingerprint'
    | 'missing-tessellation'
    | 'legacy-tessellation'
    | 'missing-scope-metadata'
    | 'no-matching-row'
    | 'target-hidden'
    | 'target-section-clipped';

export type RepairPreviewAmbiguousReason =
    'multiple-solids' | 'multiple-occurrences' | 'coincident-components' | 'conflicting-edge-paths' | 'missing-edge-sampled-path';

/** One unique live tessellation row (or collapsed duplicate edge row group). */
export interface RepairPreviewTarget {
    readonly kind: 'face' | 'edge';
    readonly solidId: number;
    /** Generic row id: faceId for faces, primary edgeId for edges. */
    readonly rowId: number;
    readonly faceId?: number;
    readonly edgeId?: number;
    readonly bodyId?: string;
    readonly occurrenceId?: string;
    readonly fingerprint: FaceFingerprint | EdgeFingerprint;
    /** For edge targets: all collapsed edge row ids, primary (lowest) first. */
    readonly duplicateEdgeIds?: readonly number[];
}

export type RepairPreviewResolution =
    | {
          readonly status: 'unique';
          readonly target: RepairPreviewTarget;
          /** Number of matching rows collapsed into the target (edges may duplicate). */
          readonly matchingRowCount: number;
      }
    | {
          readonly status: 'unavailable';
          readonly reason: RepairPreviewUnavailableReason;
          readonly detail?: string;
      }
    | {
          readonly status: 'ambiguous';
          readonly reason: RepairPreviewAmbiguousReason;
          readonly targets: readonly RepairPreviewTarget[];
      };

/** Visibility hooks keep hidden and section-clipped geometry out of previews. */
export interface RepairPreviewVisibilityHooks {
    readonly isHidden?: (target: RepairPreviewTarget) => boolean;
    readonly isSectionClipped?: (target: RepairPreviewTarget) => boolean;
}

export interface RepairPreviewResolutionContext {
    readonly currentProvenance?: RepairPreviewProvenance;
    readonly tessellation?: RepairPreviewTessellation;
    readonly hiddenSolidIds?: ReadonlySet<number> | readonly number[];
    readonly visibility?: RepairPreviewVisibilityHooks;
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function isFiniteTriple(value: unknown): value is readonly [number, number, number] {
    return Array.isArray(value) && value.length === 3 && isFiniteNumber(value[0]) && isFiniteNumber(value[1]) && isFiniteNumber(value[2]);
}

function approximatelyEqual(a: unknown, b: unknown, tolerance: NumericMatchTolerance): boolean {
    if (!isFiniteNumber(a) || !isFiniteNumber(b)) {
        return false;
    }
    const bound = Math.max(tolerance.absolute, tolerance.relative * Math.max(Math.abs(a), Math.abs(b)));
    return Math.abs(a - b) <= bound;
}

function pointsApproximatelyEqual(a: readonly number[], b: readonly number[], tolerance: NumericMatchTolerance): boolean {
    return (
        approximatelyEqual(a[0], b[0], tolerance) && approximatelyEqual(a[1], b[1], tolerance) && approximatelyEqual(a[2], b[2], tolerance)
    );
}

function normalizeDirection(vector: readonly number[]): [number, number, number] | undefined {
    if (!isFiniteTriple(vector)) {
        return undefined;
    }
    const length = Math.hypot(vector[0], vector[1], vector[2]);
    if (!Number.isFinite(length) || length === 0) {
        return undefined;
    }
    return [vector[0] / length, vector[1] / length, vector[2] / length];
}

function directionsEquivalent(a: readonly number[], b: readonly number[], allowReversed: boolean, angleTolerance: number): boolean {
    const na = normalizeDirection(a);
    const nb = normalizeDirection(b);
    if (na === undefined || nb === undefined) {
        return false;
    }
    const dot = Math.max(-1, Math.min(1, na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2]));
    const angle = Math.acos(allowReversed ? Math.abs(dot) : dot);
    return Number.isFinite(angle) && angle <= angleTolerance;
}

function optionalNumberMatches(a: unknown, b: unknown, tolerance: NumericMatchTolerance): boolean {
    if (a === undefined && b === undefined) {
        return true;
    }
    if (a === undefined || b === undefined) {
        return false;
    }
    return approximatelyEqual(a, b, tolerance);
}

function optionalDirectionMatches(
    a: readonly number[] | undefined,
    b: readonly number[] | undefined,
    allowReversed: boolean,
    angleTolerance: number
): boolean {
    if (a === undefined && b === undefined) {
        return true;
    }
    if (a === undefined || b === undefined) {
        return false;
    }
    return directionsEquivalent(a, b, allowReversed, angleTolerance);
}

function optionalAxisMatches(a: FaceFingerprint['axis'], b: FaceFingerprint['axis'], tolerances: RepairPreviewTolerances): boolean {
    if (a === undefined && b === undefined) {
        return true;
    }
    if (a === undefined || b === undefined) {
        return false;
    }
    return (
        isFiniteTriple(a.origin) &&
        isFiniteTriple(b.origin) &&
        pointsApproximatelyEqual(a.origin, b.origin, tolerances.coordinate) &&
        directionsEquivalent(a.direction, b.direction, true, tolerances.angleRadians)
    );
}

/** True when a value is a structurally valid face fingerprint for repair mapping. */
export function isValidRepairFaceFingerprint(fingerprint: unknown): fingerprint is FaceFingerprint {
    if (typeof fingerprint !== 'object' || fingerprint === null) {
        return false;
    }
    return validateFaceFingerprint(fingerprint as FaceFingerprint).valid;
}

/** True when a value is a structurally valid edge fingerprint for repair mapping. */
export function isValidRepairEdgeFingerprint(fingerprint: unknown): fingerprint is EdgeFingerprint {
    if (typeof fingerprint !== 'object' || fingerprint === null) {
        return false;
    }
    return validateEdgeFingerprint(fingerprint as EdgeFingerprint).valid;
}

/**
 * Normalized face fingerprint equivalence with tight type-specific tolerances.
 *
 * Surface type must match. Planar normals are oriented (a reversed normal is
 * a different face); cylinder/cone/torus/revolve axis directions are
 * unoriented and accept a reversed axis direction. Optional fields must be
 * present on both sides and agree within tolerance.
 */
export function faceFingerprintsEquivalent(
    a: FaceFingerprint,
    b: FaceFingerprint,
    tolerances: RepairPreviewTolerances = REPAIR_PREVIEW_TOLERANCES
): boolean {
    if (!isValidRepairFaceFingerprint(a) || !isValidRepairFaceFingerprint(b)) {
        return false;
    }
    if (a.surfaceType !== b.surfaceType) {
        return false;
    }
    if (!approximatelyEqual(a.area, b.area, tolerances.area)) {
        return false;
    }
    if (!pointsApproximatelyEqual(a.center, b.center, tolerances.coordinate)) {
        return false;
    }
    if (!optionalDirectionMatches(a.normal, b.normal, false, tolerances.angleRadians)) {
        return false;
    }
    if (!optionalAxisMatches(a.axis, b.axis, tolerances)) {
        return false;
    }
    if (!optionalNumberMatches(a.radius, b.radius, tolerances.radius)) {
        return false;
    }
    if (!optionalNumberMatches(a.minorRadius, b.minorRadius, tolerances.radius)) {
        return false;
    }
    return true;
}

/**
 * Normalized edge fingerprint equivalence with tight type-specific tolerances.
 *
 * Endpoints compare in either original or fully reversed order (the same
 * unoriented curve traversal); partial swaps never match. Circle/ellipse
 * centers and lengths must agree.
 */
export function edgeFingerprintsEquivalent(
    a: EdgeFingerprint,
    b: EdgeFingerprint,
    tolerances: RepairPreviewTolerances = REPAIR_PREVIEW_TOLERANCES
): boolean {
    if (!isValidRepairEdgeFingerprint(a) || !isValidRepairEdgeFingerprint(b)) {
        return false;
    }
    if (a.curveType !== b.curveType) {
        return false;
    }
    if (!approximatelyEqual(a.length, b.length, tolerances.length)) {
        return false;
    }
    if (!optionalNumberMatches(a.center?.[0], b.center?.[0], tolerances.coordinate)) {
        return false;
    }
    if (!optionalNumberMatches(a.center?.[1], b.center?.[1], tolerances.coordinate)) {
        return false;
    }
    if (!optionalNumberMatches(a.center?.[2], b.center?.[2], tolerances.coordinate)) {
        return false;
    }
    const direct =
        pointsApproximatelyEqual(a.start, b.start, tolerances.coordinate) && pointsApproximatelyEqual(a.end, b.end, tolerances.coordinate);
    const reversed =
        pointsApproximatelyEqual(a.start, b.end, tolerances.coordinate) && pointsApproximatelyEqual(a.end, b.start, tolerances.coordinate);
    return direct || reversed;
}

function readPoint(positions: ArrayLike<number>, index: number): [number, number, number] | undefined {
    const offset = index * 3;
    const x = positions[offset];
    const y = positions[offset + 1];
    const z = positions[offset + 2];
    if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) {
        return undefined;
    }
    return [x, y, z];
}

/** True when a sampled polyline has at least two finite points. */
export function isReadableSampledPath(positions: ArrayLike<number> | undefined): boolean {
    if (positions === undefined) {
        return false;
    }
    const count = Math.floor(positions.length / 3);
    if (count < 2) {
        return false;
    }
    for (let index = 0; index < count; index++) {
        if (readPoint(positions, index) === undefined) {
            return false;
        }
    }
    return true;
}

/**
 * Compare two sampled edge paths point-for-point within tolerance, allowing
 * the whole traversal to be reversed. Different point counts never match.
 */
export function sampledPolylinesEquivalent(
    a: ArrayLike<number> | undefined,
    b: ArrayLike<number> | undefined,
    tolerances: RepairPreviewTolerances = REPAIR_PREVIEW_TOLERANCES
): boolean {
    if (a === undefined || b === undefined) {
        return false;
    }
    const countA = Math.floor(a.length / 3);
    const countB = Math.floor(b.length / 3);
    if (countA < 2 || countA !== countB) {
        return false;
    }
    let direct = true;
    let reversed = true;
    for (let index = 0; index < countA; index++) {
        const pointA = readPoint(a, index);
        const pointB = readPoint(b, index);
        const pointBReversed = readPoint(b, countB - 1 - index);
        if (pointA === undefined || pointB === undefined || pointBReversed === undefined) {
            return false;
        }
        if (!pointsApproximatelyEqual(pointA, pointB, tolerances.path)) {
            direct = false;
        }
        if (!pointsApproximatelyEqual(pointA, pointBReversed, tolerances.path)) {
            reversed = false;
        }
        if (!direct && !reversed) {
            return false;
        }
    }
    return direct || reversed;
}

/** Validate a provenance stamp shape. */
export function isRepairPreviewProvenance(value: unknown): value is RepairPreviewProvenance {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const candidate = value as Record<string, unknown>;
    return (
        Number.isInteger(candidate.documentEpoch) &&
        (candidate.documentEpoch as number) >= 0 &&
        Number.isInteger(candidate.revision) &&
        (candidate.revision as number) >= 0 &&
        Number.isInteger(candidate.buildGeneration) &&
        (candidate.buildGeneration as number) >= 0 &&
        Number.isInteger(candidate.meshGeneration) &&
        (candidate.meshGeneration as number) >= 0 &&
        typeof candidate.buildSucceeded === 'boolean' &&
        (candidate.buildStamp === undefined || typeof candidate.buildStamp === 'string')
    );
}

/** Compare provenance identities exactly; build success is checked separately. */
export function repairPreviewProvenanceMatches(
    resultProvenance: RepairPreviewProvenance | undefined,
    currentProvenance: RepairPreviewProvenance | undefined
): boolean {
    if (!isRepairPreviewProvenance(resultProvenance) || !isRepairPreviewProvenance(currentProvenance)) {
        return false;
    }
    return (
        resultProvenance.documentEpoch === currentProvenance.documentEpoch &&
        resultProvenance.revision === currentProvenance.revision &&
        resultProvenance.buildGeneration === currentProvenance.buildGeneration &&
        resultProvenance.meshGeneration === currentProvenance.meshGeneration &&
        (resultProvenance.buildStamp ?? '') === (currentProvenance.buildStamp ?? '')
    );
}

/** Stable string key for React effects/caches keyed by provenance. */
export function repairPreviewProvenanceKey(provenance: RepairPreviewProvenance | undefined): string {
    if (!isRepairPreviewProvenance(provenance)) {
        return 'none';
    }
    return [
        provenance.documentEpoch,
        provenance.revision,
        provenance.buildGeneration,
        provenance.meshGeneration,
        provenance.buildSucceeded ? 'ok' : 'failed',
        provenance.buildStamp ?? ''
    ].join(':');
}

/** Read optional provenance stamped on a reference result payload. */
export function readRepairPreviewProvenance(result: unknown): RepairPreviewProvenance | undefined {
    if (typeof result !== 'object' || result === null) {
        return undefined;
    }
    const provenance = (result as { readonly provenance?: unknown }).provenance;
    return isRepairPreviewProvenance(provenance) ? provenance : undefined;
}

/**
 * Attach one accepted-build provenance stamp to a reference result array.
 * Inputs are not mutated; old payloads without provenance keep working.
 */
export function stampReferenceResults(
    results: readonly ReferenceResolutionResult[],
    provenance: RepairPreviewProvenance
): StampedReferenceResolutionResult[] {
    const stamp: RepairPreviewProvenance = { ...provenance };
    return results.map((result) => ({ ...result, provenance: stamp }));
}

interface RowScope {
    readonly bodyId?: string;
    readonly occurrenceId: string;
    readonly occurrenceAttributed: boolean;
}

interface ScopedFaceRow extends RowScope {
    readonly row: RepairPreviewFaceRow;
    readonly fingerprint: FaceFingerprint;
}

interface ScopedEdgeRow extends RowScope {
    readonly row: RepairPreviewEdgeRow;
    readonly fingerprint: EdgeFingerprint;
}

function normalizeOccurrence(value: string | undefined): string {
    return value ?? '';
}

function buildSolidOccurrenceMap(tessellation: RepairPreviewTessellation): Map<number, string> {
    const occurrences = new Map<number, string>();
    for (const solid of tessellation.solids ?? []) {
        if (solid.instanceId !== undefined && solid.instanceId !== '') {
            occurrences.set(solid.solidId, solid.instanceId);
        }
    }
    for (const face of tessellation.faces) {
        if (face.instanceId !== undefined && face.instanceId !== '' && !occurrences.has(face.solidId)) {
            occurrences.set(face.solidId, face.instanceId);
        }
    }
    for (const edge of tessellation.edges) {
        if (edge.instanceId !== undefined && edge.instanceId !== '' && !occurrences.has(edge.solidId)) {
            occurrences.set(edge.solidId, edge.instanceId);
        }
    }
    return occurrences;
}

function buildSolidBodyMap(tessellation: RepairPreviewTessellation): Map<number, string> {
    const bodies = new Map<number, string>();
    for (const solid of tessellation.solids ?? []) {
        if (solid.bodyId !== undefined) {
            bodies.set(solid.solidId, solid.bodyId);
        }
    }
    return bodies;
}

function resolveOccurrence(
    row: { readonly instanceId?: string },
    solidId: number,
    solidOccurrences: ReadonlyMap<number, string>
): { occurrenceId: string; attributed: boolean } {
    const direct = row.instanceId !== undefined && row.instanceId !== '' ? row.instanceId : undefined;
    const derived = solidOccurrences.get(solidId);
    const occurrence = direct ?? derived;
    return {
        occurrenceId: normalizeOccurrence(occurrence),
        attributed: occurrence !== undefined
    };
}

function unavailable(reason: RepairPreviewUnavailableReason, detail?: string): RepairPreviewResolution {
    return detail === undefined ? { status: 'unavailable', reason } : { status: 'unavailable', reason, detail };
}

function compareTargets(a: RepairPreviewTarget, b: RepairPreviewTarget): number {
    const occurrenceA = a.occurrenceId ?? '';
    const occurrenceB = b.occurrenceId ?? '';
    if (occurrenceA !== occurrenceB) {
        return occurrenceA < occurrenceB ? -1 : 1;
    }
    if (a.solidId !== b.solidId) {
        return a.solidId - b.solidId;
    }
    return a.rowId - b.rowId;
}

function makeTarget(kind: 'face' | 'edge', row: ScopedFaceRow | ScopedEdgeRow): RepairPreviewTarget {
    if (kind === 'face') {
        const faceRow = row as ScopedFaceRow;
        return {
            kind: 'face',
            solidId: faceRow.row.solidId,
            rowId: faceRow.row.faceId,
            faceId: faceRow.row.faceId,
            bodyId: faceRow.bodyId,
            occurrenceId: faceRow.occurrenceId === '' ? undefined : faceRow.occurrenceId,
            fingerprint: faceRow.fingerprint
        };
    }
    const edgeRow = row as ScopedEdgeRow;
    return {
        kind: 'edge',
        solidId: edgeRow.row.solidId,
        rowId: edgeRow.row.edgeId,
        edgeId: edgeRow.row.edgeId,
        bodyId: edgeRow.bodyId,
        occurrenceId: edgeRow.occurrenceId === '' ? undefined : edgeRow.occurrenceId,
        fingerprint: edgeRow.fingerprint
    };
}

function isHiddenTarget(
    target: RepairPreviewTarget,
    hiddenSolidIds: RepairPreviewResolutionContext['hiddenSolidIds'],
    visibility: RepairPreviewVisibilityHooks | undefined
): boolean {
    if (visibility?.isHidden?.(target) === true) {
        return true;
    }
    if (hiddenSolidIds === undefined) {
        return false;
    }
    if (Array.isArray(hiddenSolidIds)) {
        return hiddenSolidIds.includes(target.solidId);
    }
    return (hiddenSolidIds as ReadonlySet<number>).has(target.solidId);
}

function checkTargetVisibility(target: RepairPreviewTarget, context: RepairPreviewResolutionContext): RepairPreviewResolution | undefined {
    if (isHiddenTarget(target, context.hiddenSolidIds, context.visibility)) {
        return unavailable('target-hidden');
    }
    if (context.visibility?.isSectionClipped?.(target) === true) {
        return unavailable('target-section-clipped');
    }
    return undefined;
}

/**
 * Map one repair candidate fingerprint to current tessellation rows.
 *
 * Requires matching build provenance; returns a unique target, an ambiguous
 * set of targets, or an explicit unavailable reason. Never guesses by ordinal,
 * score, nearest center, first solid, or hidden geometry.
 */
export function resolveRepairPreviewCandidate(
    candidate: RepairReferenceCandidate,
    context: RepairPreviewResolutionContext
): RepairPreviewResolution {
    if (!isRepairPreviewProvenance(candidate.provenance) || !isRepairPreviewProvenance(context.currentProvenance)) {
        return unavailable('missing-provenance', 'Reference results and displayed geometry both need a build stamp.');
    }
    if (!candidate.provenance.buildSucceeded || !context.currentProvenance.buildSucceeded) {
        return unavailable('failed-build', 'A retained previous model after a failed build cannot preview references.');
    }
    if (!repairPreviewProvenanceMatches(candidate.provenance, context.currentProvenance)) {
        return unavailable('stale-provenance', 'Reference results do not belong to the displayed build and mesh.');
    }
    if (candidate.fingerprint === undefined) {
        return unavailable('missing-fingerprint');
    }
    if (candidate.kind === 'face') {
        if (!isValidRepairFaceFingerprint(candidate.fingerprint)) {
            return unavailable('invalid-fingerprint');
        }
    } else if (!isValidRepairEdgeFingerprint(candidate.fingerprint)) {
        return unavailable('invalid-fingerprint');
    }
    const tessellation = context.tessellation;
    if (tessellation === undefined) {
        return unavailable('missing-tessellation');
    }

    const solidBodyMap = buildSolidBodyMap(tessellation);
    const solidOccurrences = buildSolidOccurrenceMap(tessellation);
    const sourceBodyId = candidate.sourceBodyId;
    const sourceOccurrenceId =
        candidate.sourceOccurrenceId !== undefined && candidate.sourceOccurrenceId !== '' ? candidate.sourceOccurrenceId : undefined;

    const filterScope = <T extends ScopedFaceRow | ScopedEdgeRow>(
        rows: readonly T[]
    ): {
        readonly scoped: T[];
        readonly anyBodyAttributed: boolean;
        readonly anyOccurrenceAttributed: boolean;
    } => {
        const anyBodyAttributed = rows.some((row) => row.bodyId !== undefined);
        const anyOccurrenceAttributed = rows.some((row) => row.occurrenceAttributed);
        const scoped = rows.filter((row) => {
            if (sourceBodyId !== undefined && row.bodyId !== sourceBodyId) {
                return false;
            }
            if (sourceOccurrenceId !== undefined && row.occurrenceId !== sourceOccurrenceId) {
                return false;
            }
            return true;
        });
        return { scoped, anyBodyAttributed, anyOccurrenceAttributed };
    };

    if (candidate.kind === 'face') {
        const allRows = tessellation.faces;
        if (allRows.length === 0) {
            return unavailable('no-matching-row', 'The displayed tessellation has no face rows.');
        }
        if (allRows.every((row) => row.fingerprint === undefined)) {
            return unavailable('legacy-tessellation', 'Tessellation face rows carry no fingerprints.');
        }
        const mapped: ScopedFaceRow[] = [];
        for (const row of allRows) {
            if (!isValidRepairFaceFingerprint(row.fingerprint)) {
                continue;
            }
            const occurrence = resolveOccurrence(row, row.solidId, solidOccurrences);
            mapped.push({
                row,
                fingerprint: row.fingerprint,
                bodyId: row.bodyId ?? solidBodyMap.get(row.solidId),
                occurrenceId: occurrence.occurrenceId,
                occurrenceAttributed: occurrence.attributed
            });
        }
        if (mapped.length === 0) {
            return unavailable('legacy-tessellation', 'Tessellation face rows carry no valid fingerprints.');
        }
        const scope = filterScope(mapped);
        if (scope.scoped.length === 0) {
            if (sourceBodyId !== undefined && !scope.anyBodyAttributed) {
                return unavailable('missing-scope-metadata', 'Tessellation face rows carry no body attribution.');
            }
            if (sourceOccurrenceId !== undefined && !scope.anyOccurrenceAttributed) {
                return unavailable('missing-scope-metadata', 'Tessellation face rows carry no occurrence attribution.');
            }
            return unavailable('no-matching-row', 'No face rows exist in the referenced source body/occurrence scope.');
        }
        const candidateFingerprint = candidate.fingerprint as FaceFingerprint;
        const matches = scope.scoped
            .filter((row) => faceFingerprintsEquivalent(candidateFingerprint, row.fingerprint))
            .sort((a, b) => compareTargets(makeTarget('face', a), makeTarget('face', b)));
        if (matches.length === 0) {
            return unavailable('no-matching-row', 'No current face row matches this candidate fingerprint.');
        }
        const targets = matches.map((row) => makeTarget('face', row));
        if (targets.length > 1) {
            const occurrences = new Set(targets.map((target) => target.occurrenceId ?? ''));
            if (occurrences.size > 1) {
                return { status: 'ambiguous', reason: 'multiple-occurrences', targets };
            }
            const solids = new Set(targets.map((target) => target.solidId));
            if (solids.size > 1) {
                return { status: 'ambiguous', reason: 'multiple-solids', targets };
            }
            return { status: 'ambiguous', reason: 'coincident-components', targets };
        }
        const target = targets[0];
        const visibilityFailure = checkTargetVisibility(target, context);
        if (visibilityFailure !== undefined) {
            return visibilityFailure;
        }
        return { status: 'unique', target, matchingRowCount: 1 };
    }

    const allRows = tessellation.edges;
    if (allRows.length === 0) {
        return unavailable('no-matching-row', 'The displayed tessellation has no edge rows.');
    }
    if (allRows.every((row) => row.fingerprint === undefined)) {
        return unavailable('legacy-tessellation', 'Tessellation edge rows carry no fingerprints.');
    }
    const mapped: ScopedEdgeRow[] = [];
    for (const row of allRows) {
        if (!isValidRepairEdgeFingerprint(row.fingerprint)) {
            continue;
        }
        const occurrence = resolveOccurrence(row, row.solidId, solidOccurrences);
        mapped.push({
            row,
            fingerprint: row.fingerprint,
            bodyId: row.bodyId ?? solidBodyMap.get(row.solidId),
            occurrenceId: occurrence.occurrenceId,
            occurrenceAttributed: occurrence.attributed
        });
    }
    if (mapped.length === 0) {
        return unavailable('legacy-tessellation', 'Tessellation edge rows carry no valid fingerprints.');
    }
    const scope = filterScope(mapped);
    if (scope.scoped.length === 0) {
        if (sourceBodyId !== undefined && !scope.anyBodyAttributed) {
            return unavailable('missing-scope-metadata', 'Tessellation edge rows carry no body attribution.');
        }
        if (sourceOccurrenceId !== undefined && !scope.anyOccurrenceAttributed) {
            return unavailable('missing-scope-metadata', 'Tessellation edge rows carry no occurrence attribution.');
        }
        return unavailable('no-matching-row', 'No edge rows exist in the referenced source body/occurrence scope.');
    }
    const candidateFingerprint = candidate.fingerprint as EdgeFingerprint;
    const matches = scope.scoped.filter((row) => edgeFingerprintsEquivalent(candidateFingerprint, row.fingerprint));
    if (matches.length === 0) {
        return unavailable('no-matching-row', 'No current edge row matches this candidate fingerprint.');
    }

    const groups = new Map<string, ScopedEdgeRow[]>();
    for (const row of matches) {
        const key = `${row.occurrenceId}|${row.row.solidId}`;
        const group = groups.get(key);
        if (group === undefined) {
            groups.set(key, [row]);
        } else {
            group.push(row);
        }
    }

    const collapsed: { readonly target: RepairPreviewTarget; readonly rowCount: number }[] = [];
    let sawMissingPath = false;
    let sawConflictingPath = false;
    for (const group of groups.values()) {
        group.sort((a, b) => a.row.edgeId - b.row.edgeId);
        if (group.length === 1) {
            collapsed.push({ target: makeTarget('edge', group[0]), rowCount: 1 });
            continue;
        }
        const primary = group[0];
        let pathsMatch = isReadableSampledPath(primary.row.positions);
        if (!pathsMatch) {
            sawMissingPath = true;
        }
        for (let index = 1; index < group.length; index++) {
            const other = group[index];
            if (!isReadableSampledPath(other.row.positions)) {
                sawMissingPath = true;
                pathsMatch = false;
                break;
            }
            if (!sampledPolylinesEquivalent(primary.row.positions, other.row.positions)) {
                sawConflictingPath = true;
                pathsMatch = false;
                break;
            }
        }
        if (pathsMatch) {
            const target = makeTarget('edge', primary);
            collapsed.push({
                target: { ...target, duplicateEdgeIds: group.map((row) => row.row.edgeId) },
                rowCount: group.length
            });
        }
    }

    if (sawMissingPath || sawConflictingPath) {
        const targets = matches.map((row) => makeTarget('edge', row)).sort(compareTargets);
        return {
            status: 'ambiguous',
            reason: sawMissingPath ? 'missing-edge-sampled-path' : 'conflicting-edge-paths',
            targets
        };
    }
    if (collapsed.length > 1) {
        const targets = collapsed.map((entry) => entry.target).sort(compareTargets);
        const occurrences = new Set(targets.map((target) => target.occurrenceId ?? ''));
        if (occurrences.size > 1) {
            return { status: 'ambiguous', reason: 'multiple-occurrences', targets };
        }
        const solids = new Set(targets.map((target) => target.solidId));
        if (solids.size > 1) {
            return { status: 'ambiguous', reason: 'multiple-solids', targets };
        }
        return { status: 'ambiguous', reason: 'coincident-components', targets };
    }
    const only = collapsed[0];
    const visibilityFailure = checkTargetVisibility(only.target, context);
    if (visibilityFailure !== undefined) {
        return visibilityFailure;
    }
    return { status: 'unique', target: only.target, matchingRowCount: only.rowCount };
}
