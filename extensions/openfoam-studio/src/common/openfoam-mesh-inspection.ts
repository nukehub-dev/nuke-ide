// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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
 * Versioned, bounded mesh-inspection evidence.
 *
 * The Python bridge computes exact finite-cell counts and bounded histograms
 * from one checked mesh artifact per region. The browser receives identity,
 * aggregate counts, and small histogram bins only — never a per-cell metric
 * array. A selection names either an owned mesh set, a histogram bucket range,
 * or an explicit metric predicate with inclusive/exclusive bounds.
 *
 * @module openfoam-studio/common
 */

/** Current mesh-inspection evidence version. */
export const OPENFOAM_MESH_INSPECTION_VERSION = '1.0.0';

/** Closed set of metrics the checked mesh can expose in this contract. */
export const OPENFOAM_MESH_METRIC_IDS = ['nonOrthoAngle', 'skewness', 'cellVolume', 'cellVolumeRatio'] as const;

/** One metric id from {@link OPENFOAM_MESH_METRIC_IDS}. */
export type OpenFOAMMeshMetricId = (typeof OPENFOAM_MESH_METRIC_IDS)[number];

/** Hard cap on histogram bins per metric. */
export const OPENFOAM_MESH_MAX_HISTOGRAM_BINS = 32;

/** Hard cap on returned regions. */
export const OPENFOAM_MESH_MAX_REGIONS = 8;

/** Hard cap on named sets per region. */
export const OPENFOAM_MESH_MAX_SETS = 64;

/** Whether one check and its inspection completed. */
export type OpenFOAMMeshInspectionStatus = 'succeeded' | 'partial' | 'failed';

/** Finite bounds of one metric. */
export interface OpenFOAMMeshBounds {
    min: number;
    max: number;
}

/** One exact histogram bucket. The last bucket includes its upper bound. */
export interface OpenFOAMMeshHistogramBin {
    lower: number;
    upper: number;
    /** Exact number of finite metric samples in this bucket. */
    count: number;
}

/** Bounded histogram for one metric. */
export interface OpenFOAMMeshHistogram {
    bins: OpenFOAMMeshHistogramBin[];
    /** Exact number of finite samples represented by the bins. */
    total: number;
}

/** Explicit reason why a region, metric, or set is unavailable. */
export interface OpenFOAMMeshUnavailable {
    code: string;
    message: string;
}

/** Where a named cell set came from. */
export type OpenFOAMMeshSetSource = 'gmsh-zone' | 'checker';

/** One named cell set that maps to the exported mesh. */
export interface OpenFOAMMeshSet {
    id: string;
    label: string;
    arrayName: string;
    association: 'cell';
    /** Exact number of cells in the set. */
    count: number;
    /** Gmsh zone or checkMesh diagnostic cell set. */
    source: OpenFOAMMeshSetSource;
}

/** Region checkMesh outcome. */
export type OpenFOAMMeshCheckStatus = 'passed' | 'failed' | 'not-checked';

/** One aggregate error count from the structured checkMesh report. */
export interface OpenFOAMMeshCheckError {
    label: string;
    count: number;
}

/** Per-metric metadata and distribution. */
export interface OpenFOAMMeshMetric {
    id: OpenFOAMMeshMetricId;
    label: string;
    arrayName: string;
    association: 'cell';
    unit: string;
    /** Cell samples present in the exported mesh. */
    analyzedCount: number;
    /** Finite samples represented by bounds and histogram bins. */
    finiteCount: number;
    available: boolean;
    bounds?: OpenFOAMMeshBounds;
    histogram?: OpenFOAMMeshHistogram;
    unavailable?: OpenFOAMMeshUnavailable;
}

/** One inspectable region of the checked mesh artifact. */
export interface OpenFOAMMeshRegion {
    id: string;
    label: string;
    available: boolean;
    /** Cells present in this region's exported mesh. */
    analyzedCells: number;
    metrics: OpenFOAMMeshMetric[];
    /** Named Gmsh cell zones carried by the exported mesh. */
    sets?: OpenFOAMMeshSet[];
    /** Bounded checkMesh diagnostic cell sets with verified membership. */
    checkerSets?: OpenFOAMMeshSet[];
    /** Explicit reason why checker membership is unavailable for this region. */
    checkerSetsUnavailable?: OpenFOAMMeshUnavailable;
    unavailable?: OpenFOAMMeshUnavailable;
    /** This region's owned VTK artifact. */
    artifact?: string;
    artifactBytes?: number;
    /** Hash of the exact region artifact. */
    meshFingerprint?: string;
    /** checkMesh outcome retained for this region. */
    checkStatus?: OpenFOAMMeshCheckStatus;
    /** This region's owned checkMesh log. */
    logFile?: string;
    /** Structured aggregate errors from the retained checkMesh report. */
    checkErrors?: OpenFOAMMeshCheckError[];
    /** Structured check failure retained beside readable evidence. */
    checkFailure?: OpenFOAMMeshInspectionFailure;
}

/** Structured build/check failure retained beside readable evidence. */
export interface OpenFOAMMeshInspectionFailure {
    code: string;
    message: string;
    stage?: 'build' | 'check' | 'inspection';
}

/** One build's bounded mesh-inspection evidence. */
export interface OpenFOAMMeshInspection {
    version: typeof OPENFOAM_MESH_INSPECTION_VERSION;
    status: OpenFOAMMeshInspectionStatus;
    /** Stable build identity, normally the owned case directory name. */
    buildId: string;
    /** Hash of the build inputs that produced this mesh. */
    inputRevision: string;
    /** Hash of the exact exported mesh artifact the counts describe. */
    meshFingerprint: string;
    /** Absolute path of the owned mesh artifact, when one was exported. */
    artifact?: string;
    artifactBytes?: number;
    regions: OpenFOAMMeshRegion[];
    failure?: OpenFOAMMeshInspectionFailure;
}

/** A named owned cell set with an exact count. */
export interface OpenFOAMMeshSetSelection {
    kind: 'set';
    region: string;
    setId: string;
}

/** Explicit metric predicate over finite cell values. */
export interface OpenFOAMMeshPredicate {
    metric: OpenFOAMMeshMetricId;
    lower: number;
    upper: number;
    lowerInclusive: boolean;
    upperInclusive: boolean;
}

/** A predicate selection with exact bounds and inclusivity. */
export interface OpenFOAMMeshPredicateSelection {
    kind: 'predicate';
    region: string;
    predicate: OpenFOAMMeshPredicate;
}

/** A selection of complete histogram buckets, inclusive of both indexes. */
export interface OpenFOAMMeshBucketSelection {
    kind: 'buckets';
    region: string;
    metric: OpenFOAMMeshMetricId;
    from: number;
    to: number;
}

/** One mesh-cell selection. */
export type OpenFOAMMeshSelection = OpenFOAMMeshSetSelection | OpenFOAMMeshPredicateSelection | OpenFOAMMeshBucketSelection;

/** Viewer-ready projection of one selection onto the exported VTK arrays. */
export interface OpenFOAMMeshSelectionView {
    arrayName: string;
    range: readonly [number, number];
    /** True when the array is a 0/1 set marker rather than a metric. */
    set: boolean;
}

/** Exact count derived from histogram buckets, a set, or a backend predicate. */
export interface OpenFOAMMeshSelectionCount {
    count: number;
    /** False when only complete buckets could be counted. */
    exact: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function boundedInteger(value: unknown, maximum: number): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= maximum;
}

function shortString(value: unknown, maximum: number): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= maximum;
}

function metricId(value: unknown): value is OpenFOAMMeshMetricId {
    return typeof value === 'string' && (OPENFOAM_MESH_METRIC_IDS as readonly string[]).includes(value);
}

function parseBounds(value: unknown): OpenFOAMMeshBounds | undefined {
    if (!isRecord(value) || !finiteNumber(value.min) || !finiteNumber(value.max) || value.min > value.max) {
        return undefined;
    }
    return { min: value.min, max: value.max };
}

function parseHistogram(value: unknown, finiteCount: number): OpenFOAMMeshHistogram | undefined {
    if (!isRecord(value) || !Array.isArray(value.bins) || !boundedInteger(value.total, Number.MAX_SAFE_INTEGER)) {
        return undefined;
    }
    if (value.bins.length === 0 || value.bins.length > OPENFOAM_MESH_MAX_HISTOGRAM_BINS || value.total !== finiteCount) {
        return undefined;
    }
    const bins: OpenFOAMMeshHistogramBin[] = [];
    let previousUpper = Number.NEGATIVE_INFINITY;
    let counted = 0;
    for (const entry of value.bins) {
        if (!isRecord(entry) || !finiteNumber(entry.lower) || !finiteNumber(entry.upper)) {
            return undefined;
        }
        if (entry.lower > entry.upper || entry.lower < previousUpper || !boundedInteger(entry.count, finiteCount)) {
            return undefined;
        }
        previousUpper = entry.upper;
        counted += entry.count;
        bins.push({ lower: entry.lower, upper: entry.upper, count: entry.count });
    }
    if (counted !== finiteCount) {
        return undefined;
    }
    return { bins, total: value.total };
}

function parseUnavailable(value: unknown): OpenFOAMMeshUnavailable | undefined {
    if (!isRecord(value) || !shortString(value.code, 200) || !shortString(value.message, 2000)) {
        return undefined;
    }
    return { code: value.code, message: value.message };
}

function parseMetric(value: unknown): OpenFOAMMeshMetric | undefined {
    if (!isRecord(value) || !metricId(value.id) || !shortString(value.label, 200) || !shortString(value.arrayName, 200)) {
        return undefined;
    }
    if (value.association !== 'cell' || !shortString(value.unit, 40)) {
        return undefined;
    }
    if (!boundedInteger(value.analyzedCount, Number.MAX_SAFE_INTEGER) || !boundedInteger(value.finiteCount, Number.MAX_SAFE_INTEGER)) {
        return undefined;
    }
    if (value.finiteCount > value.analyzedCount || typeof value.available !== 'boolean') {
        return undefined;
    }
    const base = {
        id: value.id,
        label: value.label,
        arrayName: value.arrayName,
        association: 'cell' as const,
        unit: value.unit,
        analyzedCount: value.analyzedCount,
        finiteCount: value.finiteCount,
        available: value.available
    };
    if (!value.available) {
        const unavailable = parseUnavailable(value.unavailable);
        return unavailable === undefined ? undefined : { ...base, available: false, unavailable };
    }
    const bounds = parseBounds(value.bounds);
    const histogram = parseHistogram(value.histogram, value.finiteCount);
    if (bounds === undefined || histogram === undefined) {
        return undefined;
    }
    return { ...base, available: true, bounds, histogram };
}

function parseSet(value: unknown, analyzedCells: number, source: OpenFOAMMeshSetSource): OpenFOAMMeshSet | undefined {
    if (!isRecord(value) || !shortString(value.id, 200) || !shortString(value.label, 200) || !shortString(value.arrayName, 200)) {
        return undefined;
    }
    if (value.association !== 'cell' || !boundedInteger(value.count, analyzedCells)) {
        return undefined;
    }
    if (value.source !== undefined && value.source !== source) {
        return undefined;
    }
    return {
        id: value.id,
        label: value.label,
        arrayName: value.arrayName,
        association: 'cell',
        count: value.count,
        source
    };
}

function parseSetList(value: unknown, analyzedCells: number, source: OpenFOAMMeshSetSource): OpenFOAMMeshSet[] | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (!Array.isArray(value) || value.length > OPENFOAM_MESH_MAX_SETS) {
        return undefined;
    }
    const parsed = value.map((entry) => parseSet(entry, analyzedCells, source));
    if (parsed.some((entry) => entry === undefined)) {
        return undefined;
    }
    return parsed as OpenFOAMMeshSet[];
}

function parseCheckErrors(value: unknown): OpenFOAMMeshCheckError[] | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (!Array.isArray(value) || value.length > 32) {
        return undefined;
    }
    const errors: OpenFOAMMeshCheckError[] = [];
    for (const entry of value) {
        if (!isRecord(entry) || !shortString(entry.label, 200) || !boundedInteger(entry.count, Number.MAX_SAFE_INTEGER)) {
            return undefined;
        }
        errors.push({ label: entry.label, count: entry.count });
    }
    return errors;
}

function parseRegion(value: unknown): OpenFOAMMeshRegion | undefined {
    if (!isRecord(value) || !shortString(value.id, 200) || !shortString(value.label, 200)) {
        return undefined;
    }
    if (typeof value.available !== 'boolean' || !boundedInteger(value.analyzedCells, Number.MAX_SAFE_INTEGER)) {
        return undefined;
    }
    if (!Array.isArray(value.metrics) || value.metrics.length > OPENFOAM_MESH_METRIC_IDS.length * 2) {
        return undefined;
    }
    const metrics = value.metrics.map(parseMetric);
    if (metrics.some((metric) => metric === undefined)) {
        return undefined;
    }
    const sets = parseSetList(value.sets, value.analyzedCells, 'gmsh-zone');
    if (value.sets !== undefined && sets === undefined) {
        return undefined;
    }
    const checkerSets = parseSetList(value.checkerSets, value.analyzedCells, 'checker');
    if (value.checkerSets !== undefined && checkerSets === undefined) {
        return undefined;
    }
    let artifact: string | undefined;
    let artifactBytes: number | undefined;
    let meshFingerprint: string | undefined;
    const hasArtifact = value.artifact !== undefined || value.artifactBytes !== undefined || value.meshFingerprint !== undefined;
    if (hasArtifact) {
        if (
            !shortString(value.artifact, 4096) ||
            !boundedInteger(value.artifactBytes, Number.MAX_SAFE_INTEGER) ||
            !shortString(value.meshFingerprint, 200)
        ) {
            return undefined;
        }
        artifact = value.artifact;
        artifactBytes = value.artifactBytes;
        meshFingerprint = value.meshFingerprint;
    }
    let checkStatus: OpenFOAMMeshCheckStatus | undefined;
    if (value.checkStatus !== undefined) {
        if (value.checkStatus !== 'passed' && value.checkStatus !== 'failed' && value.checkStatus !== 'not-checked') {
            return undefined;
        }
        checkStatus = value.checkStatus;
    }
    let logFile: string | undefined;
    if (value.logFile !== undefined) {
        if (!shortString(value.logFile, 4096)) {
            return undefined;
        }
        logFile = value.logFile;
    }
    const checkErrors = parseCheckErrors(value.checkErrors);
    if (value.checkErrors !== undefined && checkErrors === undefined) {
        return undefined;
    }
    const checkFailure = value.checkFailure === undefined ? undefined : parseFailure(value.checkFailure);
    if (value.checkFailure !== undefined && checkFailure === undefined) {
        return undefined;
    }
    const checkerSetsUnavailable = value.checkerSetsUnavailable === undefined ? undefined : parseUnavailable(value.checkerSetsUnavailable);
    if (value.checkerSetsUnavailable !== undefined && checkerSetsUnavailable === undefined) {
        return undefined;
    }
    const unavailable = value.unavailable === undefined ? undefined : parseUnavailable(value.unavailable);
    if (value.unavailable !== undefined && unavailable === undefined) {
        return undefined;
    }
    if (!value.available && unavailable === undefined) {
        return undefined;
    }
    return {
        id: value.id,
        label: value.label,
        available: value.available,
        analyzedCells: value.analyzedCells,
        metrics: metrics as OpenFOAMMeshMetric[],
        ...(sets === undefined ? {} : { sets }),
        ...(checkerSets === undefined ? {} : { checkerSets }),
        ...(checkerSetsUnavailable === undefined ? {} : { checkerSetsUnavailable }),
        ...(unavailable === undefined ? {} : { unavailable }),
        ...(artifact === undefined ? {} : { artifact }),
        ...(artifactBytes === undefined ? {} : { artifactBytes }),
        ...(meshFingerprint === undefined ? {} : { meshFingerprint }),
        ...(checkStatus === undefined ? {} : { checkStatus }),
        ...(logFile === undefined ? {} : { logFile }),
        ...(checkErrors === undefined ? {} : { checkErrors }),
        ...(checkFailure === undefined ? {} : { checkFailure })
    };
}

function parseFailure(value: unknown): OpenFOAMMeshInspectionFailure | undefined {
    if (!isRecord(value) || !shortString(value.code, 200) || !shortString(value.message, 4000)) {
        return undefined;
    }
    const stage = value.stage;
    if (stage !== undefined && stage !== 'build' && stage !== 'check' && stage !== 'inspection') {
        return undefined;
    }
    return { code: value.code, message: value.message, ...(stage === undefined ? {} : { stage }) };
}

/**
 * Validate one backend mesh-inspection payload.
 *
 * Returns the normalized evidence or `undefined` when the version, identity,
 * counts, or bounded histogram invariants do not hold. Callers must treat an
 * invalid payload as unavailable evidence rather than rendering partial data.
 */
export function parseOpenFOAMMeshInspection(value: unknown): OpenFOAMMeshInspection | undefined {
    if (!isRecord(value) || value.version !== OPENFOAM_MESH_INSPECTION_VERSION) {
        return undefined;
    }
    if (!['succeeded', 'partial', 'failed'].includes(value.status as string)) {
        return undefined;
    }
    if (!shortString(value.buildId, 200) || !shortString(value.inputRevision, 200) || !shortString(value.meshFingerprint, 200)) {
        return undefined;
    }
    if (!Array.isArray(value.regions) || value.regions.length === 0 || value.regions.length > OPENFOAM_MESH_MAX_REGIONS) {
        return undefined;
    }
    const regions = value.regions.map(parseRegion);
    if (regions.some((region) => region === undefined)) {
        return undefined;
    }
    if (new Set(regions.map((region) => region!.id)).size !== regions.length) {
        return undefined;
    }
    if (!regions.some((region) => region!.available) && value.status === 'succeeded') {
        return undefined;
    }
    let artifact: string | undefined;
    if (value.artifact !== undefined) {
        if (!shortString(value.artifact, 4096)) {
            return undefined;
        }
        artifact = value.artifact;
    }
    let artifactBytes: number | undefined;
    if (value.artifactBytes !== undefined) {
        if (!boundedInteger(value.artifactBytes, Number.MAX_SAFE_INTEGER)) {
            return undefined;
        }
        artifactBytes = value.artifactBytes;
    }
    const failure = value.failure === undefined ? undefined : parseFailure(value.failure);
    if (value.failure !== undefined && failure === undefined) {
        return undefined;
    }
    if (value.status === 'failed' && failure === undefined) {
        return undefined;
    }
    return {
        version: OPENFOAM_MESH_INSPECTION_VERSION,
        status: value.status as OpenFOAMMeshInspectionStatus,
        buildId: value.buildId,
        inputRevision: value.inputRevision,
        meshFingerprint: value.meshFingerprint,
        ...(artifact === undefined ? {} : { artifact }),
        ...(artifactBytes === undefined ? {} : { artifactBytes }),
        regions: regions as OpenFOAMMeshRegion[],
        ...(failure === undefined ? {} : { failure })
    };
}

/** True when the value is normalized mesh-inspection evidence. */
export function isOpenFOAMMeshInspection(value: unknown): value is OpenFOAMMeshInspection {
    return parseOpenFOAMMeshInspection(value) !== undefined;
}

/** Find one region by id. */
export function meshInspectionRegion(evidence: OpenFOAMMeshInspection, regionId: string): OpenFOAMMeshRegion | undefined {
    return evidence.regions.find((region) => region.id === regionId);
}

/** Find one metric by id. */
export function meshInspectionMetric(region: OpenFOAMMeshRegion, metricId: string): OpenFOAMMeshMetric | undefined {
    return region.metrics.find((metric) => metric.id === metricId);
}

/** Find one named Gmsh zone or checker cell set by id. */
export function meshInspectionSet(region: OpenFOAMMeshRegion, setId: string): OpenFOAMMeshSet | undefined {
    return region.sets?.find((set) => set.id === setId) ?? region.checkerSets?.find((set) => set.id === setId);
}

/** Stable identity of one evidence payload for stale-response checks. */
export function meshInspectionKey(evidence: OpenFOAMMeshInspection): string {
    return `${evidence.version}|${evidence.buildId}|${evidence.meshFingerprint}`;
}

/** Stable identity of one region artifact for stale-response and handoff checks. */
export function meshInspectionRegionKey(evidence: OpenFOAMMeshInspection, regionId: string): string {
    return `${meshInspectionKey(evidence)}|${regionId}|${meshInspectionRegionFingerprint(evidence, regionId) ?? ''}`;
}

/** Owned artifact for the selected region; older single-artifact records keep the top-level artifact. */
export function meshInspectionRegionArtifact(evidence: OpenFOAMMeshInspection, regionId: string): string | undefined {
    const region = meshInspectionRegion(evidence, regionId);
    if (region?.artifact !== undefined) {
        return region.artifact;
    }
    const hasRegionArtifacts = evidence.regions.some((entry) => entry.artifact !== undefined);
    return !hasRegionArtifacts && (regionId === 'default' || regionId === 'fluid') ? evidence.artifact : undefined;
}

/** Verified region fingerprint; older single-artifact records keep the top-level fingerprint. */
export function meshInspectionRegionFingerprint(evidence: OpenFOAMMeshInspection, regionId: string): string | undefined {
    const region = meshInspectionRegion(evidence, regionId);
    if (region?.meshFingerprint !== undefined) {
        return region.meshFingerprint;
    }
    const hasRegionFingerprints = evidence.regions.some((entry) => entry.meshFingerprint !== undefined);
    return !hasRegionFingerprints && (regionId === 'default' || regionId === 'fluid') ? evidence.meshFingerprint : undefined;
}

/** Readable source label for one named cell set. */
export function meshInspectionSetSourceLabel(set: OpenFOAMMeshSet): string {
    return set.source === 'checker' ? 'Checker cell set' : 'Gmsh zone';
}

/** True when a selection is structurally valid. */
export function isOpenFOAMMeshSelection(value: unknown): value is OpenFOAMMeshSelection {
    if (!isRecord(value) || !shortString(value.region, 200)) {
        return false;
    }
    if (value.kind === 'set') {
        return shortString(value.setId, 200);
    }
    if (value.kind === 'buckets') {
        return (
            metricId(value.metric) &&
            boundedInteger(value.from, OPENFOAM_MESH_MAX_HISTOGRAM_BINS) &&
            boundedInteger(value.to, OPENFOAM_MESH_MAX_HISTOGRAM_BINS) &&
            value.from <= value.to
        );
    }
    if (value.kind === 'predicate') {
        const predicate = value.predicate;
        return (
            isRecord(predicate) &&
            metricId(predicate.metric) &&
            finiteNumber(predicate.lower) &&
            finiteNumber(predicate.upper) &&
            predicate.lower <= predicate.upper &&
            typeof predicate.lowerInclusive === 'boolean' &&
            typeof predicate.upperInclusive === 'boolean'
        );
    }
    return false;
}

/**
 * Count the cells matched by a selection using bounded evidence.
 *
 * Set and complete-bucket selections are exact. A predicate is exact only when
 * every bucket lies wholly inside or outside its bounds; otherwise the caller
 * must ask the backend for the exact count.
 */
export function meshSelectionCount(region: OpenFOAMMeshRegion, selection: OpenFOAMMeshSelection): OpenFOAMMeshSelectionCount | undefined {
    if (selection.region !== region.id) {
        return undefined;
    }
    if (selection.kind === 'set') {
        const set = meshInspectionSet(region, selection.setId);
        return set === undefined ? undefined : { count: set.count, exact: true };
    }
    const metric = meshInspectionMetric(region, selection.kind === 'buckets' ? selection.metric : selection.predicate.metric);
    if (metric?.available !== true || metric.histogram === undefined) {
        return undefined;
    }
    if (selection.kind === 'buckets') {
        if (selection.from > selection.to || selection.to >= metric.histogram.bins.length) {
            return undefined;
        }
        let count = 0;
        for (let index = selection.from; index <= selection.to; index++) {
            count += metric.histogram.bins[index].count;
        }
        return { count, exact: true };
    }
    const { lower, upper, lowerInclusive, upperInclusive } = selection.predicate;
    if (lower > upper) {
        return undefined;
    }
    let count = 0;
    for (const bin of metric.histogram.bins) {
        const insideLower = lowerInclusive ? bin.lower >= lower : bin.lower > lower;
        const insideUpper = upperInclusive ? bin.upper <= upper : bin.upper < upper;
        const outsideLower = lowerInclusive ? bin.upper < lower : bin.upper <= lower;
        const outsideUpper = upperInclusive ? bin.lower > upper : bin.lower >= upper;
        if (insideLower && insideUpper) {
            count += bin.count;
        } else if (!outsideLower && !outsideUpper) {
            return undefined;
        }
    }
    return { count, exact: true };
}

/** Move one representable double so an inclusive native threshold can express an open edge. */
function nextThresholdValue(value: number, direction: 1 | -1): number {
    if (value === 0) {
        return direction * Number.MIN_VALUE;
    }
    const bits = new DataView(new ArrayBuffer(8));
    bits.setFloat64(0, value);
    bits.setBigUint64(0, bits.getBigUint64(0) + BigInt(value > 0 === direction > 0 ? 1 : -1));
    return bits.getFloat64(0);
}

/**
 * Project a selection onto the exported VTK arrays used by the native viewer.
 *
 * Metric selections threshold the metric array; a set selection thresholds its
 * 0/1 marker array. Returning `undefined` means no viewer change is applicable.
 */
export function meshSelectionView(region: OpenFOAMMeshRegion, selection: OpenFOAMMeshSelection): OpenFOAMMeshSelectionView | undefined {
    if (selection.region !== region.id) {
        return undefined;
    }
    if (selection.kind === 'set') {
        const set = meshInspectionSet(region, selection.setId);
        return set === undefined ? undefined : { arrayName: set.arrayName, range: [0.5, 1.5], set: true };
    }
    const metric = meshInspectionMetric(region, selection.kind === 'buckets' ? selection.metric : selection.predicate.metric);
    if (metric?.available !== true || metric.bounds === undefined) {
        return undefined;
    }
    if (selection.kind === 'buckets') {
        const bins = metric.histogram?.bins;
        if (bins === undefined || selection.to >= bins.length || selection.from > selection.to) {
            return undefined;
        }
        const upper = bins[selection.to].upper;
        const inclusiveUpper = selection.to === bins.length - 1 ? upper : nextThresholdValue(upper, -1);
        const lower = bins[selection.from].lower;
        return lower <= inclusiveUpper ? { arrayName: metric.arrayName, range: [lower, inclusiveUpper], set: false } : undefined;
    }
    const { lower, upper, lowerInclusive, upperInclusive } = selection.predicate;
    const start = lowerInclusive ? lower : nextThresholdValue(lower, 1);
    const end = upperInclusive ? upper : nextThresholdValue(upper, -1);
    return start <= end ? { arrayName: metric.arrayName, range: [start, end], set: false } : undefined;
}

/** Build a bucket selection from two inclusive bucket indexes. */
export function meshBucketSelection(
    region: string,
    metric: OpenFOAMMeshMetricId,
    from: number,
    to: number
): OpenFOAMMeshBucketSelection | undefined {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to >= OPENFOAM_MESH_MAX_HISTOGRAM_BINS) {
        return undefined;
    }
    return { kind: 'buckets', region, metric, from, to };
}

/** Build a predicate selection with explicit bounds and inclusivity. */
export function meshPredicateSelection(
    region: string,
    metric: OpenFOAMMeshMetricId,
    lower: number,
    upper: number,
    lowerInclusive = true,
    upperInclusive = true
): OpenFOAMMeshPredicateSelection | undefined {
    if (!Number.isFinite(lower) || !Number.isFinite(upper) || lower > upper) {
        return undefined;
    }
    return { kind: 'predicate', region, predicate: { metric, lower, upper, lowerInclusive, upperInclusive } };
}

/** Deterministic identity for one selection. */
export function meshSelectionKey(selection: OpenFOAMMeshSelection | undefined): string {
    if (selection === undefined) {
        return '';
    }
    if (selection.kind === 'set') {
        return `set|${selection.region}|${selection.setId}`;
    }
    if (selection.kind === 'buckets') {
        return `buckets|${selection.region}|${selection.metric}|${selection.from}|${selection.to}`;
    }
    const predicate = selection.predicate;
    return `predicate|${selection.region}|${predicate.metric}|${predicate.lower}|${predicate.upper}|${predicate.lowerInclusive}|${predicate.upperInclusive}`;
}

/** Metric unit with the dimensionless marker omitted. */
export function meshMetricUnit(unit: string): string {
    return unit === '-' ? '' : unit;
}

/** Format a metric value with four significant digits and its unit. */
export function formatMeshMetricValue(value: number, metric: Pick<OpenFOAMMeshMetric, 'unit'>): string {
    if (!Number.isFinite(value)) {
        return '—';
    }
    const text = Number(value.toPrecision(4)).toString();
    const unit = meshMetricUnit(metric.unit);
    return unit.length === 0 ? text : `${text} ${unit}`;
}

/** Format a cell count with deterministic thousands separators. */
export function formatMeshCount(value: number): string {
    if (!Number.isInteger(value) || value < 0) {
        return '—';
    }
    return value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
