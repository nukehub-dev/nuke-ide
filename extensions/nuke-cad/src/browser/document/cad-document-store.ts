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
 * Pure TypeScript document store for `.nuke-cad` models.
 *
 * Holds the active {@link NukeCadDocument}, its dirty state, the backing file
 * URI, and sketch/feature selection. All mutations produce immutable document
 * updates and validate the result with {@link validateNukeCadDocument} before
 * committing. User errors are returned as structured results; the store never
 * throws for routine validation failures.
 *
 * @module nuke-cad/browser/document
 */

import {
    type NukeCadDocument,
    type BodyDef,
    type BodyAppearance,
    type SketchDef,
    type FeatureDef,
    type FeatureParams,
    type DatumKind,
    type DatumPlane,
    type CurvePoint,
    type ValidationIssue,
    type CurveDef,
    type CurveSource,
    type DocumentUnits,
    type ParametricCurveSource,
    type NukeCadAssembly,
    type DrawingDimension,
    type DrawingSheet,
    type DrawingSheetSize,
    type DrawingView,
    type SavedMeasurement,
    type SavedMeasurementKind,
    type SavedNamedView,
    type NamedConfiguration,
    MAX_NAMED_CONFIGURATIONS,
    resolveNamedConfiguration,
    type ImportParams,
    type W7xCoilStudy,
    type W7xDesignStudy,
    IMPORT_SOURCE_HASH_PATTERN,
    NUKE_CAD_SCHEMA_VERSION,
    validateNukeCadDocument,
    validateW7xDesignStudy,
    migrateNukeCadDocument
} from '../../common/cad-document';
import {
    DRAWING_SHEET_SIZES,
    clampSheetPosition,
    lockProjectedViewPosition,
    sheetDimensions,
    sheetOrientationForSize,
    snapDrawingPosition
} from '../../common/cad-drawing';
import { applyDocumentTemplate, createEmptyNukeCadDocument } from '../../common/document-templates';
import { createSampleDocument as createSampleProjectDocument } from '../../common/sample-projects';
import {
    coerceToQuantity,
    convertQuantity,
    evaluateExpression,
    evaluateQuantity,
    isDimensionless,
    parseExpression,
    sampleFourier,
    sampleParametric,
    type Expr,
    type QuantityScope
} from '../../common/expression';
import { type FeatureResult, type ReferenceResolutionResult } from '../../common/nuke-cad-protocol';
import { type TopologyRef, type FaceFingerprint, type EdgeFingerprint, validateTopologyRef } from '../../common/topology-refs';
import { FeatureGraph } from '../../common/feature-graph';
import {
    MATE_TYPES,
    ASSEMBLY_SCHEMA_VERSION,
    orthonormalizeConnectorAxes,
    validateAssemblyDocument,
    type AssemblyInstance,
    type InstancePlacement,
    type Mat4,
    type MateType,
    type Vec3
} from '../../common/assembly-document';
import { countAssemblyDof } from '../../common/assembly-placement';
import { prepareAssemblyEdit, type AssemblyChangeInput } from '../../common/cad-assembly-edit';
import { prepareDrawingEdit, type DrawingChangeAction } from '../../common/cad-drawing-edit';
import { cadFeatureDisplayName, planFeatureDelete, type FeatureDeletePlanResult } from './feature-delete-plan';

/** Listener invoked after any mutation that changes the store state. */
export type DocumentStoreListener = () => void;

/** Result of a document-store mutation. */
export interface DocumentMutationResult<T = void> {
    /** Whether the mutation produced a valid document update. */
    readonly success: boolean;
    /** Human-readable error message when ``success`` is false. */
    readonly error?: string;
    /** Structured validation issues when the candidate document was invalid. */
    readonly issues?: ValidationIssue[];
    /** Optional payload produced by the mutation. */
    readonly value?: T;
}

/**
 * Immutable snapshot of the active document used to guard asynchronous save
 * commits and document replacements. `epoch` identifies the installed
 * document, `revision` identifies its edit state, `uri` records the backing
 * file intent, and `json` is the exact serialized payload.
 */
export interface DocumentSnapshot {
    readonly epoch: number;
    readonly revision: number;
    readonly uri?: string;
    readonly json: string;
}

/** Result of the atomic guarded URI + clean-state save transition. */
export type DocumentSaveCommitResult =
    { readonly success: true } | { readonly success: false; readonly reason: 'no-document' | 'stale'; readonly error: string };

/** Options for {@link CadDocumentStore.replaceDocument}. */
export interface DocumentReplaceOptions {
    /** Backing file URI of the accepted replacement document. */
    readonly uri?: string;
    /** Dirty flag of the accepted replacement document (default false). */
    readonly dirty?: boolean;
    /** Source document identity captured before asynchronous preparation. */
    readonly expected?: { readonly epoch: number; readonly revision: number };
}

/** Stable selection state tracked by the document store. */
export interface DocumentSelection {
    /** Id of the selected sketch, if any. */
    readonly selectedSketchId?: string;
    /** Id of the selected feature, if any. */
    readonly selectedFeatureId?: string;
    /** Id of the selected body, if any. */
    readonly selectedBodyId?: string;
    /** Id of the selected curve, if any. */
    readonly selectedCurveId?: string;
}

/** One atomic sketch-authoring transaction. */
export interface SketchAuthoringEdit {
    /**
     * Full replacement definitions for existing sketches. May be empty when
     * the edit only changes parameters (curve-only resample, unreferenced
     * parameter) or switches the active configuration.
     */
    readonly sketches: readonly SketchDef[];
    /** Document parameter values changed by the edit. */
    readonly parameters?: Readonly<Record<string, number>>;
    /**
     * When the property is present, switch the active configuration to this
     * name (resolved trimmed/case-insensitively, stored canonically) in the
     * same commit. Parameter values are then merged without dual-writing:
     * the target configuration already holds them, and the previously active
     * configuration must keep its own values untouched.
     */
    readonly activeConfiguration?: string;
}

/** One exact feature-parameter replacement for {@link CadDocumentStore.replaceFeatureParamsBatch}. */
export interface FeatureParamsReplacement {
    readonly id: string;
    readonly params: FeatureParams;
}

/** One body + import feature pair created by {@link CadDocumentStore.addImportBodies}. */
export interface ImportBodyDraft {
    /** Body name shown in the feature tree. */
    readonly name: string;
    /** Optional region-manifest label carried by the body. */
    readonly label?: string;
    /** Optional in-CAD material tag carried by the body. */
    readonly material?: string;
    /** Import feature parameters (source path/hash, solid selection, placement). */
    readonly params: ImportParams;
}

/** Atomic batch request for {@link CadDocumentStore.addImportBodies}. */
export interface ImportBodiesRequest {
    /** Bodies to create; each gets exactly one `import` feature. Must be non-empty. */
    readonly bodies: readonly ImportBodyDraft[];
    /** Optional shared feature-name prefix; defaults to each draft's body name. */
    readonly featureNamePrefix?: string;
}

/** One atomic assembly edit applied through {@link CadDocumentStore.applyAssemblyChanges}. */
export interface AssemblyChangeRequest {
    /** Add/remove/placement actions; the pure engine validates 1–16 actions. */
    readonly actions: readonly AssemblyChangeInput[];
}

/** One atomic drawing-sheet settings edit applied through {@link CadDocumentStore.applyDrawingChanges}. */
export interface DrawingChangeRequest {
    /** Sheet-size, view-display, and dimension-visibility actions; the pure planner validates 1–16 actions. */
    readonly actions: readonly DrawingChangeAction[];
}

/** Summary returned by {@link CadDocumentStore.applyDrawingChanges} after one drawing commit. */
export interface DrawingChangeResult {
    readonly sheetId: string;
    readonly viewCount: number;
    readonly dimensionCount: number;
    readonly drawingVersion: number;
}

/** One instance appended by {@link CadDocumentStore.addAssemblyInstances}. */
export interface AssemblyInstanceDraft {
    /**
     * Requested instance id. Stable readable ids (`coil_01_m0`) are preserved;
     * a unique `instance-<n>` id is generated when absent.
     */
    readonly id?: string;
    /** Path to the part document or embedded `body:<id>` reference. */
    readonly part: string;
    /** Placement in assembly space; defaults to the identity pose. */
    readonly placement?: InstancePlacement;
    /** Uniform or per-axis scale (defaults to 1 when omitted). */
    readonly scale?: number | Vec3;
}

/** Maximum number of pre-mutation snapshots kept for undo (oldest dropped). */
export const DOCUMENT_HISTORY_DEPTH = 100;

/** Maximum number of saved named views per document (display-only state). */
export const MAX_NAMED_VIEWS = 32;

/**
 * One undo/redo history entry: the pre-mutation document plus the derived
 * `drawingVersion` counter. Snapshots cover derived counters automatically —
 * undoing an `addSheet`-style mutation restores both the `drawings` block and
 * the counter, so the drawing widget never observes a document/counter skew.
 *
 * `description` names the action that produced the state this entry undoes
 * (captured at commit time, before any later rename): on the undo stack it
 * labels the next undo, transferred unchanged to the redo stack it labels
 * the matching redo. Metadata only — never part of document JSON or cache
 * keys, and carrying no paths or raw expression text.
 */
interface DocumentHistoryEntry {
    readonly document: NukeCadDocument;
    readonly drawingVersion: number;
    readonly description?: string;
}

/** Fallback history label for commits without an explicit action name. */
export const DEFAULT_HISTORY_DESCRIPTION = 'Edit document';

/** Collapse a caller-supplied history label to one bounded line. */
export function normalizeHistoryDescription(description: string | undefined): string {
    const normalized = (description ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    return normalized.length > 0 ? normalized : DEFAULT_HISTORY_DESCRIPTION;
}

interface StoreState {
    document?: NukeCadDocument;
    uri?: string;
    dirty: boolean;
    selection: DocumentSelection;
    featureResults: Map<string, FeatureResult>;
    /** Projected construction primitives per sketch from the last document build. */
    projectedPrimitives: Map<string, Record<string, unknown>[]>;
    /** Per-reference resolution status from the last document build. */
    referenceResults: ReferenceResolutionResult[];
    /**
     * Monotonic counter bumped by every drawing-sheet mutation. The drawing
     * widget watches it to trigger `buildDrawing` — dirty drawing state must
     * never trigger a full geometry rebuild.
     */
    drawingVersion: number;
    /**
     * Monotonic edit revision: incremented by every successful commit,
     * document install, and undo/redo restore. Failed mutations leave it
     * unchanged. Unlike {@link CadDocumentStore.documentEpoch}, it changes on
     * edits as well as document identity changes.
     */
    revision: number;
}

let idCounter = 0;

function nextId(prefix: string): string {
    return `${prefix}-${++idCounter}`;
}

function isFinitePoint3(value: unknown): value is CurvePoint {
    return Array.isArray(value) && value.length === 3 && value.every((v) => typeof v === 'number' && Number.isFinite(v));
}

/** Document-level assembly section (assembly section, schema v3 additive). */
export type AssemblySection = NukeCadAssembly;

/**
 * Import contract: `.nuke-cad` stays v3 with one ADDITIVE optional
 * top-level `assembly` field (`assembly?: NukeCadAssembly`, absent — or
 * present with an empty `groundedInstanceId` — meaning a single-part
 * document that builds exactly as today). The assembly section references that typed field
 * directly; no optional-channel shim remains.
 */
export type DocumentWithAssembly = NukeCadDocument;

/** Read the assembly section (absent = single-part document). */
export function getAssemblySection(doc: NukeCadDocument): AssemblySection | undefined {
    return doc.assembly;
}

/** Remaining rigid-body DOFs of the document's assembly (0 when single-part). */
export function assemblyDof(doc: NukeCadDocument): number {
    const assembly = getAssemblySection(doc);
    if (assembly === undefined || assembly.groundedInstanceId === '') {
        return 0;
    }
    return countAssemblyDof(
        assembly.instances.length,
        assembly.mates.map((m) => m.type)
    );
}

function cloneAssemblySection(assembly: AssemblySection | undefined): AssemblySection | undefined {
    if (assembly === undefined) {
        return undefined;
    }
    return {
        instances: assembly.instances.map((i) => ({
            ...i,
            placement: cloneInstancePlacement(i.placement),
            scale: Array.isArray(i.scale) ? ([i.scale[0], i.scale[1], i.scale[2]] as Vec3) : i.scale
        })),
        connectors: assembly.connectors.map((c) => ({
            ...c,
            origin: [c.origin[0], c.origin[1], c.origin[2]],
            xAxis: [c.xAxis[0], c.xAxis[1], c.xAxis[2]],
            yAxis: [c.yAxis[0], c.yAxis[1], c.yAxis[2]]
        })),
        mates: assembly.mates.map((m) => ({ ...m })),
        groundedInstanceId: assembly.groundedInstanceId
    };
}

function cloneInstancePlacement(placement: InstancePlacement): InstancePlacement {
    if ('matrix' in placement) {
        return { matrix: [...placement.matrix] as Mat4 };
    }
    return {
        position: [placement.position[0], placement.position[1], placement.position[2]],
        orientation: [placement.orientation[0], placement.orientation[1], placement.orientation[2], placement.orientation[3]]
    };
}

function cloneCurve(curve: CurveDef): CurveDef {
    return {
        id: curve.id,
        name: curve.name,
        source: cloneCurveSource(curve.source),
        samples: curve.samples.map((p) => [p[0], p[1], p[2]])
    };
}

function cloneCurveSource(source: CurveSource): CurveSource {
    if (source.kind === 'points') {
        return { kind: 'points' };
    }
    if (source.kind === 'parametric') {
        return { ...source };
    }
    return {
        kind: 'fourier',
        nfp: source.nfp,
        order: source.order,
        cosX: [...source.cosX],
        sinX: [...source.sinX],
        cosY: [...source.cosY],
        sinY: [...source.sinY],
        cosZ: [...source.cosZ],
        sinZ: [...source.sinZ],
        sampleCount: source.sampleCount
    };
}

function cloneDrawingView(view: DrawingView): DrawingView {
    return {
        ...view,
        position: [view.position[0], view.position[1]],
        detailCenter: view.detailCenter !== undefined ? [view.detailCenter[0], view.detailCenter[1]] : undefined
    };
}

function cloneDrawingDimension(dimension: DrawingDimension): DrawingDimension {
    return {
        ...dimension,
        targets: dimension.targets.map((t) => cloneTopologyRef(t)),
        labelOffset: dimension.labelOffset !== undefined ? [dimension.labelOffset[0], dimension.labelOffset[1]] : undefined
    };
}

function cloneDrawingSheet(sheet: DrawingSheet): DrawingSheet {
    return {
        ...sheet,
        views: sheet.views.map((v) => cloneDrawingView(v)),
        dimensions: sheet.dimensions.map((d) => cloneDrawingDimension(d))
    };
}

function cloneSavedMeasurement(measurement: SavedMeasurement): SavedMeasurement {
    return {
        ...measurement,
        points: measurement.points.map((p) => [p[0], p[1], p[2]] as CurvePoint)
    };
}

function cloneSavedNamedView(view: SavedNamedView): SavedNamedView {
    return {
        ...view,
        position: [view.position[0], view.position[1], view.position[2]],
        target: [view.target[0], view.target[1], view.target[2]],
        up: [view.up[0], view.up[1], view.up[2]]
    };
}

function cloneW7xCoilStudy(study: W7xCoilStudy): W7xCoilStudy {
    return {
        kind: study.kind,
        report: {
            ...study.report,
            coilCoilOverlaps: study.report.coilCoilOverlaps.map((entry) => ({ ...entry })),
            coilShellOverlaps: study.report.coilShellOverlaps.map((entry) => ({ ...entry }))
        }
    };
}

function cloneNamedConfiguration(configuration: NamedConfiguration): NamedConfiguration {
    return { name: configuration.name, parameters: { ...configuration.parameters } };
}

/**
 * Dual-write changed effective values into the active configuration's map.
 *
 * While a configuration is active it is the live snapshot: parameter writes
 * update `doc.parameters` and the active map in the same commit, so the
 * configuration keeps tracking the effective values of the keys written
 * while active. Callers pass only values that actually changed; with no
 * active configuration this is a no-op. Mutates the (already cloned)
 * candidate document only.
 */
function dualWriteActiveConfiguration(doc: NukeCadDocument, changedValues: Readonly<Record<string, number>>): void {
    const active = doc.activeConfiguration;
    if (active === undefined || doc.configurations === undefined) {
        return;
    }
    const configuration = resolveNamedConfiguration(doc, active);
    if (configuration === undefined) {
        return;
    }
    for (const [name, value] of Object.entries(changedValues)) {
        configuration.parameters[name] = value;
    }
}

function cloneDesignStudy(study: W7xDesignStudy): W7xDesignStudy {
    if (study.kind === 'w7x-coil-shape-study') {
        return { kind: study.kind, report: { ...study.report } };
    }
    return cloneW7xCoilStudy(study);
}

function cloneDocument(doc: NukeCadDocument): NukeCadDocument {
    const assembly = cloneAssemblySection(getAssemblySection(doc));
    return {
        version: doc.version,
        name: doc.name,
        units: doc.units,
        displayTolerance: doc.displayTolerance,
        overlapCheck: doc.overlapCheck,
        parameters: { ...doc.parameters },
        datums: doc.datums.map((d) => ({
            ...d,
            reference: d.reference !== undefined ? cloneTopologyRef(d.reference) : undefined,
            points: d.points !== undefined ? d.points.map((p) => [p[0], p[1], p[2]] as CurvePoint) : undefined,
            faces: d.faces !== undefined ? d.faces.map((f) => cloneTopologyRef(f)) : undefined
        })),
        bodies: doc.bodies.map((b) => ({
            ...b,
            ...(b.appearance !== undefined ? { appearance: { ...b.appearance } } : {})
        })),
        sketches: doc.sketches.map((s) => ({
            ...s,
            primitives: s.primitives.map((p) => ({ ...p })),
            constraints: s.constraints.map((c) => ({ ...c })),
            parameters: s.parameters !== undefined ? { ...s.parameters } : undefined,
            dimensions: s.dimensions !== undefined ? s.dimensions.map((d) => ({ ...d })) : undefined,
            externalRefs: s.externalRefs !== undefined ? s.externalRefs.map((r) => cloneTopologyRef(r)) : undefined
        })),
        features: doc.features.map((f) => ({ ...f, params: { ...f.params }, dependsOn: [...f.dependsOn], body: f.body })),
        curves: doc.curves.map((c) => cloneCurve(c)),
        ...(doc.drawings !== undefined ? { drawings: doc.drawings.map((s) => cloneDrawingSheet(s)) } : {}),
        ...(doc.measurements !== undefined ? { measurements: doc.measurements.map((m) => cloneSavedMeasurement(m)) } : {}),
        ...(doc.views !== undefined ? { views: doc.views.map((v) => cloneSavedNamedView(v)) } : {}),
        ...(doc.designStudy !== undefined ? { designStudy: cloneDesignStudy(doc.designStudy) } : {}),
        ...(doc.configurations !== undefined
            ? { configurations: doc.configurations.map((configuration) => cloneNamedConfiguration(configuration)) }
            : {}),
        ...(doc.activeConfiguration !== undefined ? { activeConfiguration: doc.activeConfiguration } : {}),
        ...(assembly !== undefined ? { assembly } : {})
    };
}

function clonePoint3(p: import('../../common/topology-refs').Point3): import('../../common/topology-refs').Point3 {
    return [p[0], p[1], p[2]];
}

function cloneTopologyRef(ref: TopologyRef): TopologyRef {
    const fp = ref.fingerprint;
    const base = {
        featureId: ref.featureId,
        kind: ref.kind
    };
    if (ref.kind === 'edge') {
        const edge = fp as import('../../common/topology-refs').EdgeFingerprint;
        const cloned: import('../../common/topology-refs').EdgeFingerprint = {
            curveType: edge.curveType,
            length: edge.length,
            start: clonePoint3(edge.start),
            end: clonePoint3(edge.end)
        };
        if (edge.center !== undefined) {
            cloned.center = clonePoint3(edge.center);
        }
        return { ...base, fingerprint: cloned };
    }
    const face = fp as import('../../common/topology-refs').FaceFingerprint;
    const cloned: import('../../common/topology-refs').FaceFingerprint = {
        surfaceType: face.surfaceType,
        area: face.area,
        center: clonePoint3(face.center)
    };
    if (face.normal !== undefined) {
        cloned.normal = clonePoint3(face.normal);
    }
    if (face.axis !== undefined) {
        cloned.axis = {
            origin: clonePoint3(face.axis.origin),
            direction: clonePoint3(face.axis.direction)
        };
    }
    if (face.radius !== undefined) {
        cloned.radius = face.radius;
    }
    if (face.minorRadius !== undefined) {
        cloned.minorRadius = face.minorRadius;
    }
    return { ...base, fingerprint: cloned };
}

function formatIssues(issues: ValidationIssue[]): string {
    return issues.map((i) => `${i.path || 'document'}: ${i.message}`).join('; ');
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fingerprintsEqual(
    a: import('../../common/topology-refs').FaceFingerprint | import('../../common/topology-refs').EdgeFingerprint,
    b: import('../../common/topology-refs').FaceFingerprint | import('../../common/topology-refs').EdgeFingerprint
): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

/** Relative tolerance matching the unit-less sampler's endpoint-closure rule. */
const PARAMETRIC_CLOSURE_TOLERANCE = 1e-9;

function parametricEndpointsMeet(points: readonly (readonly [number, number, number])[]): boolean {
    let extent = 0;
    for (const point of points) {
        for (const coordinate of point) {
            extent = Math.max(extent, Math.abs(coordinate));
        }
    }
    const first = points[0];
    const last = points[points.length - 1];
    const gap = Math.hypot(first[0] - last[0], first[1] - last[1], first[2] - last[2]);
    return gap <= PARAMETRIC_CLOSURE_TOLERANCE * Math.max(1, extent);
}

/**
 * True when the expression holds a unit literal (``10mm``); the unit-less
 * evaluator rejects those, so only such coordinates take the quantity path.
 */
function containsQuantityNode(ast: Expr): boolean {
    switch (ast.type) {
        case 'quantity':
            return true;
        case 'unary':
            return containsQuantityNode(ast.operand);
        case 'binary':
            return containsQuantityNode(ast.left) || containsQuantityNode(ast.right);
        case 'call':
            return ast.args.some(containsQuantityNode);
        default:
            return false;
    }
}

/**
 * Sample a parametric source into the document's declared length unit.
 *
 * Coordinates holding unit literals are evaluated with the quantity scope
 * (document parameters and ``t`` are dimensionless) and expressed in
 * ``units``: dimensionless results are already in doc units, quantities
 * convert (``10mm`` to 10 in a ``mm`` document, ``1cm`` to 10). Dimension
 * mismatches (seconds in ``x(t)``) throw and surface through the caller's
 * error channel. Unit-free coordinates (``cos(t)``, ``t``) keep the exact
 * legacy evaluation so existing curves survive a unit declaration.
 */
export function sampleParametricWithUnits(
    source: ParametricCurveSource,
    parameters: Record<string, number>,
    units: DocumentUnits
): [number, number, number][] {
    const asts = [source.x, source.y, source.z].map((expr) => {
        const parsed = parseExpression(expr);
        if (!parsed.ok) {
            throw new Error(parsed.error);
        }
        return parsed.ast;
    });
    const labels = ['x(t)', 'y(t)', 'z(t)'];
    const count = Math.max(2, Math.floor(source.sampleCount));
    const points: [number, number, number][] = [];
    for (let i = 0; i < count; i++) {
        const t = source.tStart + ((source.tEnd - source.tStart) * i) / (count - 1);
        const scope: QuantityScope = { ...parameters, t };
        const coords = asts.map((ast, index) => {
            if (!containsQuantityNode(ast)) {
                return evaluateExpression(ast, { ...parameters, t });
            }
            const quantity = evaluateQuantity(ast, scope);
            if (isDimensionless(quantity.unit)) {
                return quantity.value;
            }
            return convertQuantity(quantity, units, labels[index]);
        });
        points.push([coords[0], coords[1], coords[2]]);
    }
    if (parametricEndpointsMeet(points)) {
        points.push([points[0][0], points[0][1], points[0][2]]);
    }
    return points;
}

export function buildCurveSamples(
    source: CurveSource,
    parameters: Record<string, number>,
    units?: DocumentUnits
): { samples: [number, number, number][]; error?: string } {
    try {
        if (source.kind === 'points') {
            return { samples: [] };
        }
        if (source.kind === 'parametric') {
            // Unitless documents keep the legacy sampler verbatim (unit syntax
            // rejected by its guard); declared units coerce per coordinate.
            const samples =
                units === undefined
                    ? (sampleParametric(source, parameters) as [number, number, number][])
                    : sampleParametricWithUnits(source, parameters, units);
            return { samples };
        }
        return { samples: sampleFourier(source) as [number, number, number][] };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { samples: [], error: message };
    }
}

function curveNameInUse(doc: NukeCadDocument, name: string, excludeId?: string): boolean {
    return doc.curves.some((c) => c.name === name && c.id !== excludeId);
}

function getPatternSourceIds(feature: FeatureDef): string[] {
    const params = feature.params as Record<string, unknown>;
    const ids: string[] = [];
    const source = params.source;
    if (typeof source === 'string' && source.length > 0) {
        ids.push(source);
    }
    // multiTransform names its two pattern/mirror inputs as `first`/`second`.
    for (const key of ['first', 'second'] as const) {
        const peer = params[key];
        if (typeof peer === 'string' && peer.length > 0 && !ids.includes(peer)) {
            ids.push(peer);
        }
    }
    return ids;
}

/**
 * Loft section sketch ids (`params.sectionSketchIds`), mirroring the backend's
 * `_feature_sketch_ids`: a feature consumes a sketch through `sketchId` or
 * through a loft's ordered section list.
 */
function getSectionSketchIds(feature: FeatureDef): string[] {
    const sectionSketchIds = (feature.params as Record<string, unknown>).sectionSketchIds;
    if (!Array.isArray(sectionSketchIds)) {
        return [];
    }
    return sectionSketchIds.filter((sid): sid is string => typeof sid === 'string' && sid.length > 0);
}

function featureConsumesSketch(feature: FeatureDef, sketchId: string): boolean {
    return feature.sketchId === sketchId || getSectionSketchIds(feature).includes(sketchId);
}

interface TopologyRefUpdateResult {
    success: boolean;
    error?: string;
}

function setTopologyRef(ref: TopologyRef, fingerprint: FaceFingerprint | EdgeFingerprint): TopologyRef {
    return { featureId: ref.featureId, kind: ref.kind, fingerprint: cloneTopologyRef({ ...ref, fingerprint }).fingerprint };
}

function updateTopologyRefByPath(
    doc: NukeCadDocument,
    path: string,
    fingerprint: FaceFingerprint | EdgeFingerprint
): TopologyRefUpdateResult {
    const datumMatch = path.match(/^datum\.([^.]+)\.reference$/);
    if (datumMatch !== null) {
        const datumId = datumMatch[1];
        const datum = doc.datums.find((d) => d.id === datumId);
        if (datum === undefined) {
            return { success: false, error: `Unknown datum '${datumId}'` };
        }
        if (datum.reference === undefined) {
            return { success: false, error: `Datum '${datumId}' has no topology reference` };
        }
        const updated = setTopologyRef(datum.reference, fingerprint);
        if (!validateTopologyRef(updated).valid) {
            return { success: false, error: `Invalid fingerprint for ${path}` };
        }
        datum.reference = updated;
        return { success: true };
    }

    const sketchExternalMatch = path.match(/^sketch\.([^.]+)\.externalRefs\[(\d+)\]$/);
    if (sketchExternalMatch !== null) {
        const sketchId = sketchExternalMatch[1];
        const index = Number(sketchExternalMatch[2]);
        const sketch = doc.sketches.find((s) => s.id === sketchId);
        if (sketch === undefined) {
            return { success: false, error: `Unknown sketch '${sketchId}'` };
        }
        const refs = sketch.externalRefs ?? [];
        if (index < 0 || index >= refs.length) {
            return { success: false, error: `Invalid external reference index ${index} on sketch '${sketchId}'` };
        }
        const updated = setTopologyRef(refs[index], fingerprint);
        if (!validateTopologyRef(updated).valid) {
            return { success: false, error: `Invalid fingerprint for ${path}` };
        }
        refs[index] = updated;
        sketch.externalRefs = refs;
        return { success: true };
    }

    const featureArrayMatch = path.match(/^feature\.([^.]+)\.params\.(edges|faces)\[(\d+)\]$/);
    if (featureArrayMatch !== null) {
        const featureId = featureArrayMatch[1];
        const arrayName = featureArrayMatch[2] as 'edges' | 'faces';
        const index = Number(featureArrayMatch[3]);
        const feature = doc.features.find((f) => f.id === featureId);
        if (feature === undefined) {
            return { success: false, error: `Unknown feature '${featureId}'` };
        }
        const params = feature.params as Record<string, unknown>;
        const refs = params[arrayName] as TopologyRef[] | undefined;
        if (!Array.isArray(refs) || index < 0 || index >= refs.length) {
            return { success: false, error: `Invalid ${arrayName}[${index}] on feature '${featureId}'` };
        }
        const updated = setTopologyRef(refs[index], fingerprint);
        if (!validateTopologyRef(updated).valid) {
            return { success: false, error: `Invalid fingerprint for ${path}` };
        }
        // Copy-on-write: the cloned feature's params share array values with the
        // live document, so replacing the element in place would corrupt the
        // live document if the surrounding commit validation fails.
        params[arrayName] = refs.map((ref, i) => (i === index ? updated : ref));
        return { success: true };
    }

    const featureFaceMatch = path.match(/^feature\.([^.]+)\.params\.(face|upToFace)$/);
    if (featureFaceMatch !== null) {
        const featureId = featureFaceMatch[1];
        const key = featureFaceMatch[2];
        const feature = doc.features.find((f) => f.id === featureId);
        if (feature === undefined) {
            return { success: false, error: `Unknown feature '${featureId}'` };
        }
        const params = feature.params as Record<string, unknown>;
        const existing = params[key] as TopologyRef | undefined;
        if (existing === undefined) {
            return { success: false, error: `Feature '${featureId}' has no ${key} reference` };
        }
        const updated = setTopologyRef(existing, fingerprint);
        if (!validateTopologyRef(updated).valid) {
            return { success: false, error: `Invalid fingerprint for ${path}` };
        }
        params[key] = updated;
        return { success: true };
    }

    return { success: false, error: `Unsupported or malformed reference path '${path}'` };
}

// *****************************************************************************
// Document-parameter spreadsheet helpers (parameter table + BOM export).
//
// Pure functions over the document JSON: name validation, expression-input
// evaluation through `src/common/expression.ts` (no new parser), and per-name
// used-by resolution. The Model Outline's Parameters section renders these;
// `removeParameter` reuses the usage resolver for its referenced-guard.
// No measurement state lives here (that belongs to a later workstream).
// *****************************************************************************

/** Human-readable reason when a document-parameter name is unusable, or undefined when valid. */
export function validateParameterName(name: string): string | undefined {
    if (typeof name !== 'string' || name.trim().length === 0) {
        return 'Parameter name must be a non-empty string';
    }
    return undefined;
}

/** One place a document parameter is referenced. */
export interface ParamReferrer {
    /** Direct sketch/curve reference, or a feature reached through one. */
    readonly kind: 'sketch' | 'curve' | 'feature';
    /** Referencing sketch/curve/feature id. */
    readonly id: string;
    /** Human label (sketch/curve/feature name). */
    readonly label: string;
    /**
     * What references it: `dimension '<id>'`, `constraint '<id>'`, `x(t)` /
     * `y(t)` / `z(t)`, `via sketch '<name>'`, `via curve '<name>'`, or
     * `dependent` for transitive feature-graph closure.
     */
    readonly detail: string;
}

/** One document-parameter row with its resolved referrers. */
export interface ParameterUsage {
    readonly name: string;
    readonly value: number;
    readonly usedBy: ParamReferrer[];
}

/**
 * Stored constraint fields that carry a scalar value which may be a parameter
 * name (see `SketchSession.constraintToPg`: distance/difference, radius,
 * diameter, angle). Other string fields hold ids or types, never values.
 */
const CONSTRAINT_PARAM_KEYS: readonly string[] = ['distance', 'radius', 'diameter', 'angle', 'difference'];

/** Identifier names that are never document-parameter references in curve expressions. */
const CURVE_EXPRESSION_RESERVED: ReadonlySet<string> = new Set(['t', 'pi', 'e']);

/** Identifier references in an expression string (parse failures yield none). */
function collectExpressionIdents(text: string): string[] {
    const parsed = parseExpression(text);
    if (!parsed.ok) {
        return [];
    }
    const names = new Set<string>();
    const visit = (node: Expr): void => {
        switch (node.type) {
            case 'ident':
                if (!CURVE_EXPRESSION_RESERVED.has(node.name)) {
                    names.add(node.name);
                }
                break;
            case 'unary':
                visit(node.operand);
                break;
            case 'binary':
                visit(node.left);
                visit(node.right);
                break;
            case 'call':
                for (const arg of node.args) {
                    visit(arg);
                }
                break;
            default:
                break;
        }
    };
    visit(parsed.ast);
    return [...names];
}

/**
 * Resolve every document parameter to the sketches/curves referencing it and
 * the features affected through them.
 *
 * Direct references: sketch `dimensions[].parameter` bindings, string-valued
 * scalar fields on stored (planegcs-verbatim) constraints, and identifiers in
 * parametric curve `x(t)`/`y(t)`/`z(t)` expressions. Features enter through
 * the existing store/graph path: direct consumers via `featuresConsumingSketch`
 * / `featuresConsumingCurve`, then the transitive closure via
 * `planDirtyRebuild` (`FeatureGraph.markDirty` + `recomputePlan`, in build
 * order). An inconsistent graph (dangling `dependsOn` on an unvalidated
 * document) falls back to direct consumers only — the panel must never crash.
 */
export function collectParameterUsages(doc: NukeCadDocument): ParameterUsage[] {
    const direct = new Map<string, ParamReferrer[]>();
    const pushDirect = (name: string, referrer: ParamReferrer): void => {
        const list = direct.get(name);
        if (list === undefined) {
            direct.set(name, [referrer]);
        } else {
            list.push(referrer);
        }
    };
    for (const sketch of doc.sketches) {
        for (const dimension of sketch.dimensions ?? []) {
            const parameter = (dimension as { parameter?: unknown }).parameter;
            if (typeof parameter === 'string' && parameter.length > 0) {
                const dimensionId = typeof dimension.id === 'string' ? dimension.id : '?';
                pushDirect(parameter, { kind: 'sketch', id: sketch.id, label: sketch.name, detail: `dimension '${dimensionId}'` });
            }
        }
        for (const constraint of sketch.constraints) {
            if (typeof constraint !== 'object' || constraint === null) {
                continue;
            }
            const record = constraint as Record<string, unknown>;
            const constraintId = typeof record.id === 'string' ? record.id : '?';
            for (const key of CONSTRAINT_PARAM_KEYS) {
                const value = record[key];
                if (typeof value === 'string' && value.length > 0) {
                    pushDirect(value, { kind: 'sketch', id: sketch.id, label: sketch.name, detail: `constraint '${constraintId}'` });
                }
            }
        }
    }
    for (const curve of doc.curves) {
        if (curve.source.kind !== 'parametric') {
            continue;
        }
        const expressions: ReadonlyArray<readonly [string, string]> = [
            ['x(t)', curve.source.x],
            ['y(t)', curve.source.y],
            ['z(t)', curve.source.z]
        ];
        for (const [detail, text] of expressions) {
            for (const name of collectExpressionIdents(text)) {
                pushDirect(name, { kind: 'curve', id: curve.id, label: curve.name, detail });
            }
        }
    }

    const sketchById = new Map(doc.sketches.map((s) => [s.id, s]));
    const curveById = new Map(doc.curves.map((c) => [c.id, c]));
    const featureById = new Map(doc.features.map((f) => [f.id, f]));
    return Object.entries(doc.parameters).map(([name, value]) => {
        const usedBy: ParamReferrer[] = [...(direct.get(name) ?? [])];
        const sketchIds = new Set<string>();
        const curveIds = new Set<string>();
        for (const referrer of usedBy) {
            if (referrer.kind === 'sketch') {
                sketchIds.add(referrer.id);
            } else if (referrer.kind === 'curve') {
                curveIds.add(referrer.id);
            }
        }
        const consumers = new Set<string>();
        for (const sketchId of sketchIds) {
            for (const featureId of featuresConsumingSketch(doc, sketchId)) {
                consumers.add(featureId);
            }
        }
        for (const curveId of curveIds) {
            for (const featureId of featuresConsumingCurve(doc, curveId)) {
                consumers.add(featureId);
            }
        }
        for (const featureId of consumers) {
            const feature = featureById.get(featureId);
            if (feature === undefined) {
                continue;
            }
            let detail = 'dependent';
            for (const sketchId of sketchIds) {
                if (featureConsumesSketch(feature, sketchId)) {
                    detail = `via sketch '${sketchById.get(sketchId)?.name ?? sketchId}'`;
                    break;
                }
            }
            if (detail === 'dependent') {
                for (const curveId of curveIds) {
                    if ((feature.params as Record<string, unknown>).pathCurveId === curveId) {
                        detail = `via curve '${curveById.get(curveId)?.name ?? curveId}'`;
                        break;
                    }
                }
            }
            usedBy.push({ kind: 'feature', id: featureId, label: feature.name, detail });
        }
        try {
            const plan = planDirtyRebuild(doc, [...consumers]);
            const ordered = [...plan.featureIds, ...plan.stale];
            for (const featureId of ordered) {
                if (consumers.has(featureId)) {
                    continue;
                }
                const feature = featureById.get(featureId);
                if (feature === undefined) {
                    continue;
                }
                consumers.add(featureId);
                usedBy.push({ kind: 'feature', id: featureId, label: feature.name, detail: 'dependent' });
            }
        } catch {
            // Inconsistent graph on an unvalidated document: direct set stands.
        }
        return { name, value, usedBy };
    });
}

/** Outcome of {@link evaluateParameterInput}: a committable number or an inline reason. */
export type ParameterInputResult = { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string };

/**
 * Evaluate spreadsheet input to a committable parameter value.
 *
 * Plain numbers and `expression.ts` expressions over the other document
 * parameters are accepted (`width * 2 + 1`); anything else returns the
 * validator reason and the caller must never commit. Unit syntax (`10mm`)
 * needs a declared document unit: on unit-less documents it is rejected
 * (the legacy sampler path rejects it too), and on declared units plain
 * numbers — including other parameters — read in that unit, FreeCAD-style.
 */
export function evaluateParameterInput(
    text: string,
    parameters: Record<string, number>,
    units?: NukeCadDocument['units']
): ParameterInputResult {
    const trimmed = text.trim();
    if (trimmed.length === 0) {
        return { ok: false, error: 'Enter a number or expression' };
    }
    const parsed = parseExpression(trimmed);
    if (!parsed.ok) {
        return { ok: false, error: parsed.error };
    }
    try {
        if (!containsQuantityNode(parsed.ast)) {
            return { ok: true, value: evaluateExpression(parsed.ast, { ...parameters }) };
        }
        if (units === undefined) {
            return {
                ok: false,
                error: 'Expression uses units but the document declares none (pick one in the document toolbar); unit-less values are plain numbers'
            };
        }
        const scope: QuantityScope = {};
        for (const [name, value] of Object.entries(parameters)) {
            scope[name] = coerceToQuantity(value, units, name);
        }
        const quantity = evaluateQuantity(parsed.ast, scope);
        return { ok: true, value: convertQuantity(quantity, units, 'parameter') };
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

/**
 * Framework-free store for the active `.nuke-cad` document.
 *
 * The store is intentionally decoupled from Theia and React so it can be unit
 * tested with vitest and reused by any UI layer.
 */
export class CadDocumentStore {
    private state: StoreState = {
        dirty: false,
        selection: {},
        featureResults: new Map<string, FeatureResult>(),
        projectedPrimitives: new Map<string, Record<string, unknown>[]>(),
        referenceResults: [],
        drawingVersion: 0,
        revision: 0
    };

    /** Monotonic identity bumped whenever a different document is installed. */
    private documentEpochCounter = 0;

    private readonly listeners = new Set<DocumentStoreListener>();

    /**
     * Snapshot-based undo/redo history.
     *
     * Every successful committed mutation pushes the pre-mutation document;
     * `undo()` swaps the live document for the newest entry (pushing the live
     * document onto the redo stack) and `redo()` reverses it. Depth is capped
     * at `DOCUMENT_HISTORY_DEPTH` (oldest dropped); any new committed mutation
     * clears the redo stack; `loadDocument`/`createDocument` reset both stacks.
     *
     * Granularity boundary: sketch sessions edit primitives in memory and only
     * reach the store through `upsertSketch` on save, so undo granularity is
     * committed store mutations — one undo step per saved sketch, never per
     * in-progress stroke. (No sketch-session.ts changes: the boundary falls
     * out of the commit path.)
     */
    private undoStack: DocumentHistoryEntry[] = [];
    private redoStack: DocumentHistoryEntry[] = [];

    /**
     * Sketch currently open in a live editing session (runtime only, never
     * persisted): parameter transactions refuse to re-solve it underneath the
     * session; the sketch controller sets/clears it on enter/exit.
     */
    private activeSketchSessionIdValue: string | undefined;

    /** Sketch id open in a live editing session, when any. */
    get activeSketchSessionId(): string | undefined {
        return this.activeSketchSessionIdValue;
    }

    /** Record (or clear, with undefined) the sketch open in a live session. */
    setActiveSketchSessionId(id: string | undefined): void {
        this.activeSketchSessionIdValue = id;
    }

    /** Subscribe to store change events. Returns an unsubscribe function. */
    onChange(listener: DocumentStoreListener): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    private emitChange(): void {
        for (const listener of this.listeners) {
            listener();
        }
    }

    /** The active document, if any. */
    get document(): NukeCadDocument | undefined {
        return this.state.document;
    }

    /** Absolute file URI backing the document, when one has been assigned. */
    get uri(): string | undefined {
        return this.state.uri;
    }

    /**
     * Monotonic identity for the installed document.
     *
     * Bumped by create/load/sample installs, never by edits. Panels use it to
     * drop per-document caches and late async results when the user switches
     * files without relying on sheet/view ids, which can repeat across docs.
     */
    get documentEpoch(): number {
        return this.documentEpochCounter;
    }

    /**
     * Monotonic edit revision.
     *
     * Incremented by every successful commit, document install, and
     * undo/redo restore; failed validations and read-only operations
     * (`markSaved`, selection changes) leave it unchanged. Consumers can use it
     * to detect any document change, including edits that `documentEpoch`
     * intentionally ignores.
     */
    get revision(): number {
        return this.state.revision;
    }

    /** Whether the document has unsaved changes. */
    get dirty(): boolean {
        return this.state.dirty;
    }

    /** True when at least one committed mutation can be undone. */
    get canUndo(): boolean {
        return this.state.document !== undefined && this.undoStack.length > 0;
    }

    /** True when at least one undone mutation can be redone. */
    get canRedo(): boolean {
        return this.state.document !== undefined && this.redoStack.length > 0;
    }

    /**
     * User-facing action the next undo would reverse, or undefined when
     * there is nothing to undo. Read-only stack top; never clones documents.
     */
    get nextUndoDescription(): string | undefined {
        if (!this.canUndo) {
            return undefined;
        }
        return this.undoStack[this.undoStack.length - 1].description;
    }

    /**
     * User-facing action the next redo would reapply, or undefined when
     * there is nothing to redo. Read-only stack top; never clones documents.
     */
    get nextRedoDescription(): string | undefined {
        if (!this.canRedo) {
            return undefined;
        }
        return this.redoStack[this.redoStack.length - 1].description;
    }

    /**
     * Monotonic counter bumped by every drawing-sheet mutation (`addSheet`,
     * `addView`, `addDimension`, `updateViewPosition`).
     *
     * The drawing-sheet widget watches this (via `onChange`) and triggers
     * `buildDrawing` on change. Dirty drawing state must never trigger a full
     * geometry rebuild — drawing output is derived linework, not model
     * geometry.
     */
    get drawingVersion(): number {
        return this.state.drawingVersion;
    }

    /** Current sketch/feature selection. */
    get selection(): DocumentSelection {
        return this.state.selection;
    }

    /** Per-feature results from the last document build. */
    get featureResults(): ReadonlyMap<string, FeatureResult> {
        return this.state.featureResults;
    }

    /** True when a document is loaded and it is not the initial empty state. */
    get hasDocument(): boolean {
        return this.state.document !== undefined;
    }

    /** Serialize the active document to JSON, or undefined when none is active. */
    toJson(): string | undefined {
        if (this.state.document === undefined) {
            return undefined;
        }
        return JSON.stringify(this.state.document, null, 2);
    }

    /**
     * Create a new empty document with the given name.
     *
     * The new document contains the three canonical datum planes (XY, YZ, XZ)
     * and no sketches, bodies, or features. It is not marked dirty. When
     * ``templateId`` is supplied the matching built-in template's parameters are
     * merged over the empty document.
     */
    createDocument(name: string, templateId?: string): DocumentMutationResult {
        const document = applyDocumentTemplate(createEmptyNukeCadDocument(name), templateId ?? 'empty');
        return this.installDocument(document, false);
    }

    /**
     * Create a new document from a built-in example project.
     *
     * The sample document is deep-cloned with the supplied name and installed
     * through the same validation/reset path as {@link createDocument}. The new
     * document has no backing URI and is marked dirty, so the caller can save
     * the copy to a file the user chooses.
     */
    createSampleDocument(name: string, sampleId: string): DocumentMutationResult {
        const document = createSampleProjectDocument(sampleId, name);
        if (document === undefined) {
            return { success: false, error: `Unknown example project '${sampleId}'` };
        }
        return this.installDocument(document, true);
    }

    /**
     * Install a supplied document body as the active document, marked dirty.
     * The body is deep-cloned, renamed, and validated through the same install path as samples.
     */
    createTemplateDocument(name: string, document: NukeCadDocument): DocumentMutationResult {
        const clone = JSON.parse(JSON.stringify(document)) as NukeCadDocument;
        clone.name = name;
        return this.installDocument(clone, true);
    }

    /**
     * Validate and install a fresh document, resetting per-document derived
     * state (history, selection, build outputs, drawing counter) and emitting
     * one change event.
     */
    private installDocument(
        document: NukeCadDocument,
        dirty: boolean,
        options?: { readonly uri?: string; readonly expected?: { readonly epoch: number; readonly revision: number } }
    ): DocumentMutationResult {
        if (
            options?.expected !== undefined &&
            (this.documentEpochCounter !== options.expected.epoch || this.state.revision !== options.expected.revision)
        ) {
            return { success: false, error: 'The active document changed before the replacement could be installed.' };
        }
        const validation = validateNukeCadDocument(document);
        if (!validation.valid) {
            return { success: false, error: formatIssues(validation.issues), issues: validation.issues };
        }
        this.undoStack = [];
        this.redoStack = [];
        this.activeSketchSessionIdValue = undefined;
        this.documentEpochCounter++;
        this.state = {
            document,
            uri: options?.uri,
            dirty,
            selection: {},
            featureResults: new Map<string, FeatureResult>(),
            projectedPrimitives: new Map<string, Record<string, unknown>[]>(),
            referenceResults: [],
            drawingVersion: 0,
            revision: this.state.revision + 1
        };
        this.emitChange();
        return { success: true };
    }

    /**
     * Close the active native document when entering another authoring mode
     * (for example a STEP or Python built model). Bumps the epoch, clears
     * history/derived state and emits one change event.
     */
    closeDocument(): void {
        if (this.state.document === undefined) {
            return;
        }
        this.undoStack = [];
        this.redoStack = [];
        this.activeSketchSessionIdValue = undefined;
        this.documentEpochCounter++;
        this.state = {
            dirty: false,
            selection: {},
            featureResults: new Map<string, FeatureResult>(),
            projectedPrimitives: new Map<string, Record<string, unknown>[]>(),
            referenceResults: [],
            drawingVersion: 0,
            revision: this.state.revision + 1
        };
        this.emitChange();
    }

    /**
     * Install a prepared candidate document, guarding against a source change.
     *
     * The candidate is deep-cloned, validated, and installed once with its URI
     * and clean state in a single change event. A stale `expected` identity or
     * an invalid candidate leaves the active document, history, selection,
     * URI, and revision untouched.
     */
    replaceDocument(document: NukeCadDocument, options: DocumentReplaceOptions = {}): DocumentMutationResult {
        let clone: NukeCadDocument;
        try {
            clone = JSON.parse(JSON.stringify(document)) as NukeCadDocument;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { success: false, error: `Invalid document candidate: ${message}`, issues: [{ path: '', message }] };
        }
        try {
            return this.installDocument(clone, options.dirty ?? false, { uri: options.uri, expected: options.expected });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { success: false, error: `Invalid document candidate: ${message}`, issues: [{ path: 'document', message }] };
        }
    }

    /**
     * Load a parsed `.nuke-cad` JSON object into the store.
     *
     * The object is migrated to the current schema version when needed and then
     * validated. Migration/validation failures are returned as structured
     * errors without changing the active document.
     */
    loadDocument(json: unknown): DocumentMutationResult {
        let document: NukeCadDocument;
        try {
            const migrated = migrateNukeCadDocument(json);
            document = migrated.document;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
                success: false,
                error: message,
                issues: [{ path: 'version', message }]
            };
        }
        return this.installDocument(document, false);
    }

    /**
     * Capture the active document identity and exact JSON payload for a
     * guarded asynchronous write or replacement decision.
     */
    captureDocumentSnapshot(): DocumentSnapshot | undefined {
        if (this.state.document === undefined) {
            return undefined;
        }
        return {
            epoch: this.documentEpochCounter,
            revision: this.state.revision,
            uri: this.state.uri,
            json: JSON.stringify(this.state.document, null, 2)
        };
    }

    /** Whether a captured snapshot still matches the active document state. */
    isDocumentSnapshotCurrent(snapshot: DocumentSnapshot): boolean {
        if (this.state.document === undefined) {
            return false;
        }
        return (
            this.documentEpochCounter === snapshot.epoch &&
            this.state.revision === snapshot.revision &&
            this.state.uri === snapshot.uri &&
            JSON.stringify(this.state.document, null, 2) === snapshot.json
        );
    }

    /**
     * Atomically assign the saved URI and clear the dirty flag when a write's
     * snapshot still matches the active document, revision, and URI intent.
     *
     * Emits one change event after the combined state transition so listeners
     * never observe an intermediate URI-only or clean-only state. A stale
     * snapshot changes nothing, preserving newer edits, selection, and history.
     */
    commitSavedSnapshot(snapshot: DocumentSnapshot, uri: string): DocumentSaveCommitResult {
        if (this.state.document === undefined) {
            return { success: false, reason: 'no-document', error: 'No active document' };
        }
        if (!this.isDocumentSnapshotCurrent(snapshot)) {
            return {
                success: false,
                reason: 'stale',
                error: 'The document changed while saving; the saved snapshot no longer matches the active document.'
            };
        }
        this.state = { ...this.state, uri, dirty: false };
        this.emitChange();
        return { success: true };
    }

    /**
     * Assign the backing file URI after a save or save-as operation.
     *
     * This does not write the file; callers use Theia's FileService for I/O.
     */
    setUri(uri: string): void {
        this.state = { ...this.state, uri };
        this.emitChange();
    }

    /** Mark the active document as saved (clears the dirty flag). */
    markSaved(): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        this.state = { ...this.state, dirty: false };
        this.emitChange();
        return { success: true };
    }

    /**
     * Restore the pre-mutation snapshot of the most recent committed mutation.
     *
     * The live document is pushed onto the redo stack first. Like a normal
     * mutation the restore marks the document dirty, re-validates the restored
     * document, and emits a change event — downstream rebuild scheduling
     * (`rebuildOnEdit`) observes the same store-change signal either way.
     * Selection and build outputs (`featureResults`, `projectedPrimitives`,
     * `referenceResults`) are viewport/build state and are left untouched.
     */
    undo(): DocumentMutationResult {
        if (this.state.document === undefined) {
            return { success: false, error: 'No active document' };
        }
        const previous = this.undoStack.pop();
        if (previous === undefined) {
            return { success: false, error: 'Nothing to undo' };
        }
        this.redoStack.push({
            document: cloneDocument(this.state.document),
            drawingVersion: this.state.drawingVersion,
            description: previous.description
        });
        if (this.redoStack.length > DOCUMENT_HISTORY_DEPTH) {
            this.redoStack.splice(0, this.redoStack.length - DOCUMENT_HISTORY_DEPTH);
        }
        return this.restoreHistory(previous);
    }

    /**
     * Re-apply the most recently undone mutation.
     *
     * The live document is pushed back onto the undo stack. Otherwise mirrors
     * `undo()`: dirty flag set, restored document validated, change emitted.
     */
    redo(): DocumentMutationResult {
        if (this.state.document === undefined) {
            return { success: false, error: 'No active document' };
        }
        const next = this.redoStack.pop();
        if (next === undefined) {
            return { success: false, error: 'Nothing to redo' };
        }
        this.undoStack.push({
            document: cloneDocument(this.state.document),
            drawingVersion: this.state.drawingVersion,
            description: next.description
        });
        if (this.undoStack.length > DOCUMENT_HISTORY_DEPTH) {
            this.undoStack.splice(0, this.undoStack.length - DOCUMENT_HISTORY_DEPTH);
        }
        return this.restoreHistory(next);
    }

    private restoreHistory(entry: DocumentHistoryEntry): DocumentMutationResult {
        const validation = validateNukeCadDocument(entry.document);
        if (!validation.valid) {
            return { success: false, error: formatIssues(validation.issues), issues: validation.issues };
        }
        this.state = {
            ...this.state,
            document: cloneDocument(entry.document),
            dirty: true,
            drawingVersion: entry.drawingVersion,
            revision: this.state.revision + 1
        };
        this.emitChange();
        return { success: true };
    }

    /**
     * Add or replace a sketch in the document.
     *
     * Sketch-local parameters are merged into document-level parameters so they
     * can be referenced by later features. For a new sketch, a name collision
     * with an existing document parameter that has a different value is returned
     * as a structured error; an exact-value match is allowed. Updating an
     * existing sketch re-merges its parameters so edits flow back into the
     * document-level parameter table.
     *
     * The stored sketch keeps its geometry, constraints, and dimensions but its
     * local parameter table is cleared after a successful merge.
     */
    upsertSketch(sketchDef: SketchDef): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);

        const index = doc.sketches.findIndex((s) => s.id === sketchDef.id);
        const isUpdate = index >= 0;

        // Merge sketch-local parameters into document parameters.
        // New sketches must not collide with existing document parameters.
        // Updating an existing sketch re-merges its parameters so edits flow
        // back into the document-level parameter table.
        const localParams = sketchDef.parameters ?? {};
        const changedLocalParams: Record<string, number> = {};
        for (const [name, value] of Object.entries(localParams)) {
            const existing = doc.parameters[name];
            if (!isUpdate && existing !== undefined && existing !== value) {
                return {
                    success: false,
                    error: `Parameter '${name}' from sketch '${sketchDef.id}' collides with document parameter (${existing} vs ${value})`
                };
            }
            doc.parameters[name] = value;
            if (existing !== value) {
                changedLocalParams[name] = value;
            }
        }
        dualWriteActiveConfiguration(doc, changedLocalParams);

        const sketchWithoutLocalParams: SketchDef = {
            ...sketchDef,
            parameters: undefined
        };

        if (isUpdate) {
            doc.sketches[index] = sketchWithoutLocalParams;
        } else {
            doc.sketches.push(sketchWithoutLocalParams);
        }

        return this.commit(doc, { description: `${isUpdate ? 'Edit' : 'Create'} sketch ${sketchDef.name}` });
    }

    /**
     * Apply a cross-sketch sketch-authoring edit atomically.
     *
     * Replaces existing sketches and updates document parameters in one
     * validated commit, so a parameter shared by several sketches produces one
     * undo entry, one revision bump, and one change event. Parametric curves
     * referencing a changed parameter are re-sampled against the candidate
     * parameter table. {@link upsertSketch} cannot express this transaction: it
     * replaces one sketch at a time and would commit each dependent sketch as a
     * separate history entry.
     *
     * An edit with no sketches is a parameter-only transaction (spreadsheet
     * value change, configuration switch already re-solved by the caller):
     * it still re-samples referencing curves here so value, primitives, and
     * samples always commit together. An edit carrying `activeConfiguration`
     * switches the active pointer in the same commit and skips dual-write
     * (see {@link SketchAuthoringEdit}); any other parameter change while a
     * configuration is active dual-writes the changed values into it.
     */
    applySketchAuthoringEdit(edit: SketchAuthoringEdit): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const hasActiveConfiguration = Object.prototype.hasOwnProperty.call(edit, 'activeConfiguration');
        const explicitParameters = edit.parameters ?? {};
        if (
            !Array.isArray(edit.sketches) ||
            (edit.sketches.length === 0 && Object.keys(explicitParameters).length === 0 && !hasActiveConfiguration)
        ) {
            return { success: false, error: 'Sketch authoring edit requires at least one sketch or parameter change' };
        }
        const original = check.value!;
        const targetConfiguration = hasActiveConfiguration
            ? resolveNamedConfiguration(original, edit.activeConfiguration ?? '')
            : undefined;
        if (hasActiveConfiguration && targetConfiguration === undefined) {
            return { success: false, error: `Configuration '${edit.activeConfiguration}' not found` };
        }

        for (const sketchDef of edit.sketches) {
            if (!original.sketches.some((s) => s.id === sketchDef.id)) {
                return { success: false, error: `Sketch '${sketchDef.id}' not found` };
            }
        }

        for (const [name, value] of Object.entries(explicitParameters)) {
            if (!Number.isFinite(value)) {
                return { success: false, error: `Parameter '${name}' must be a finite number` };
            }
        }

        const doc = cloneDocument(original);
        const changedParameterNames = new Set<string>();
        for (const sketchDef of edit.sketches) {
            const index = doc.sketches.findIndex((s) => s.id === sketchDef.id);
            const localParameters: Record<string, number> = sketchDef.parameters ?? {};
            for (const [name, value] of Object.entries(localParameters)) {
                doc.parameters[name] = value;
                changedParameterNames.add(name);
            }
            doc.sketches[index] = { ...sketchDef, parameters: undefined };
        }
        for (const [name, value] of Object.entries(explicitParameters)) {
            doc.parameters[name] = value;
            changedParameterNames.add(name);
        }

        if (targetConfiguration !== undefined) {
            doc.activeConfiguration = targetConfiguration.name;
        } else {
            const changedValues: Record<string, number> = {};
            for (const name of changedParameterNames) {
                const value = doc.parameters[name];
                if (value !== undefined && original.parameters[name] !== value) {
                    changedValues[name] = value;
                }
            }
            dualWriteActiveConfiguration(doc, changedValues);
        }

        if (changedParameterNames.size > 0) {
            const curveIds = new Set<string>();
            for (const usage of collectParameterUsages(original)) {
                if (!changedParameterNames.has(usage.name)) {
                    continue;
                }
                for (const referrer of usage.usedBy) {
                    if (referrer.kind === 'curve') {
                        curveIds.add(referrer.id);
                    }
                }
            }
            for (const curveId of curveIds) {
                const index = doc.curves.findIndex((c) => c.id === curveId);
                if (index < 0) {
                    continue;
                }
                const curve = doc.curves[index];
                if (curve.source.kind === 'points') {
                    continue;
                }
                const result = buildCurveSamples(curve.source, doc.parameters, doc.units);
                if (result.error !== undefined) {
                    return { success: false, error: `Could not resample curve '${curve.name}': ${result.error}` };
                }
                if (result.samples.length < 4) {
                    return { success: false, error: `Curve '${curve.name}' resampled to fewer than 4 points` };
                }
                doc.curves[index] = { ...curve, samples: result.samples };
            }
        }

        const description =
            edit.sketches.length > 0
                ? edit.sketches.length === 1
                    ? `Edit sketch ${edit.sketches[0].name}`
                    : `Edit ${edit.sketches.length} sketches`
                : hasActiveConfiguration
                  ? `Switch configuration to ${targetConfiguration!.name}`
                  : 'Change parameters';
        return this.commit(doc, { description });
    }

    /**
     * Delete a sketch from the document.
     *
     * Rejects when any feature references the sketch, listing the referencing
     * feature ids in the error.
     */
    deleteSketch(id: string): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const dependents = doc.features.filter((f) => featureConsumesSketch(f, id)).map((f) => f.id);
        if (dependents.length > 0) {
            return {
                success: false,
                error: `Cannot delete sketch '${id}' because features depend on it: ${dependents.join(', ')}`
            };
        }
        const sketchName = doc.sketches.find((s) => s.id === id)?.name ?? id;
        doc.sketches = doc.sketches.filter((s) => s.id !== id);
        return this.commit(doc, { clearSelection: { selectedSketchId: id }, description: `Delete sketch ${sketchName}` });
    }

    /** Add a feature to the end of the feature tree. */
    addFeature(feature: FeatureDef): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        doc.features.push(feature);
        return this.commit(doc, { selectFeature: feature.id, description: `Create ${cadFeatureDisplayName(feature)}` });
    }

    /**
     * Update the parameters of an existing feature.
     *
     * The supplied ``params`` are shallow-merged into the existing feature
     * parameters; omitted keys keep their previous values.
     */
    updateFeatureParams(id: string, params: FeatureParams): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const feature = doc.features.find((f) => f.id === id);
        if (feature === undefined) {
            return { success: false, error: `Feature '${id}' not found` };
        }
        feature.params = { ...feature.params, ...(params as Record<string, unknown>) };
        return this.commit(doc, { selectFeature: id, description: `Edit ${cadFeatureDisplayName(feature)}` });
    }

    /**
     * Apply parameter updates to multiple features atomically.
     *
     * Every edit is resolved before any mutation: an empty batch, a duplicate
     * id, or a missing feature rejects the whole batch with no document change,
     * no undo entry, and no change event. Supplied parameters are shallow-merged
     * into each feature's existing parameters exactly like
     * {@link updateFeatureParams}. The merged document is committed once, so the
     * batch produces one undo entry and one change event. Selection is left
     * unchanged (the batch never removes features).
     */
    updateFeatureParamsBatch(edits: readonly { id: string; params: FeatureParams }[]): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (edits.length === 0) {
            return { success: false, error: 'Select at least one feature edit' };
        }
        const seen = new Set<string>();
        for (const edit of edits) {
            if (seen.has(edit.id)) {
                return { success: false, error: `Duplicate feature id '${edit.id}' in batch` };
            }
            seen.add(edit.id);
        }
        const doc = cloneDocument(check.value!);
        const features = new Map(doc.features.map((f) => [f.id, f] as const));
        for (const edit of edits) {
            if (!features.has(edit.id)) {
                return { success: false, error: `Feature '${edit.id}' not found` };
            }
        }
        for (const edit of edits) {
            const feature = features.get(edit.id)!;
            feature.params = { ...feature.params, ...(edit.params as Record<string, unknown>) };
        }
        return this.commit(doc, {
            description: edits.length === 1 ? `Edit ${cadFeatureDisplayName(features.get(edits[0].id)!)}` : `Edit ${edits.length} features`
        });
    }

    /**
     * Replace feature parameters exactly in one atomic commit.
     *
     * A shallow merge cannot express a blind-to-through hole change: going
     * through requires the `depth` key to be deleted, and merging can only add
     * or overwrite keys. This method exists separately from
     * {@link updateFeatureParamsBatch} so the strict sketch/scalar paths keep
     * their merge semantics while topology edits can install an exact params
     * object (including dropping optional keys).
     *
     * The batch validates exactly like {@link updateFeatureParamsBatch} —
     * non-empty array, unique ids, existing features, object params — and
     * commits once, producing one undo entry, one revision bump, and one
     * change event. Every supplied params object is copied; the caller's
     * object is never retained.
     */
    replaceFeatureParamsBatch(replacements: readonly FeatureParamsReplacement[]): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (!Array.isArray(replacements) || replacements.length === 0) {
            return { success: false, error: 'Select at least one feature replacement' };
        }
        const seen = new Set<string>();
        for (const replacement of replacements) {
            if (seen.has(replacement.id)) {
                return { success: false, error: `Duplicate feature id '${replacement.id}' in batch` };
            }
            seen.add(replacement.id);
            if (!isRecord(replacement.params)) {
                return { success: false, error: `Feature '${replacement.id}' params must be an object` };
            }
        }
        const doc = cloneDocument(check.value!);
        const features = new Map(doc.features.map((f) => [f.id, f] as const));
        for (const replacement of replacements) {
            if (!features.has(replacement.id)) {
                return { success: false, error: `Feature '${replacement.id}' not found` };
            }
        }
        for (const replacement of replacements) {
            const feature = features.get(replacement.id)!;
            feature.params = { ...replacement.params };
        }
        return this.commit(doc, {
            description:
                replacements.length === 1
                    ? `Edit ${cadFeatureDisplayName(features.get(replacements[0].id)!)}`
                    : `Edit ${replacements.length} features`
        });
    }

    /** Rename an existing feature. */
    renameFeature(id: string, name: string): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (typeof name !== 'string' || name.length === 0) {
            return { success: false, error: 'Feature name must be a non-empty string' };
        }
        const doc = cloneDocument(check.value!);
        const feature = doc.features.find((f) => f.id === id);
        if (feature === undefined) {
            return { success: false, error: `Feature '${id}' not found` };
        }
        if (doc.features.some((f) => f.id !== id && f.name === name)) {
            return { success: false, error: `Feature name '${name}' is already in use` };
        }
        const previousName = feature.name;
        feature.name = name;
        return this.commit(doc, { description: `Rename ${cadFeatureDisplayName({ name: previousName, type: feature.type })}` });
    }

    /** Set the suppressed flag on a feature. */
    setFeatureSuppressed(id: string, suppressed: boolean): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const feature = doc.features.find((f) => f.id === id);
        if (feature === undefined) {
            return { success: false, error: `Feature '${id}' not found` };
        }
        feature.suppressed = suppressed;
        return this.commit(doc, { description: `${suppressed ? 'Suppress' : 'Unsuppress'} ${cadFeatureDisplayName(feature)}` });
    }

    /**
     * Plan the cascade removal set for a feature in the active document.
     *
     * The same pure planner {@link deleteFeature} commits from, so a
     * confirmation preview and the actual deletion always agree. A missing
     * root (or no active document) is an explicit failure.
     */
    planFeatureDelete(id: string): FeatureDeletePlanResult {
        if (this.state.document === undefined) {
            return { ok: false, error: 'No active document', rootId: id };
        }
        return planFeatureDelete(this.state.document, id);
    }

    /**
     * Delete a feature from the document.
     *
     * With the default ``error`` policy, deletion is rejected when other
     * features directly depend on the feature (through ``dependsOn`` or a
     * pattern/mirror/multi-transform input), preserving the direct-ID
     * error callers rely on.
     *
     * With the ``cascade`` policy, the feature plus its transitive
     * dependents are removed in one commit — exactly the
     * {@link planFeatureDelete} set — and any selection naming a removed
     * feature (root or indirect dependent) is cleared.
     */
    deleteFeature(id: string, policy: 'error' | 'cascade' = 'error'): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const planned = planFeatureDelete(check.value!, id);
        if (!planned.ok) {
            return { success: false, error: planned.error };
        }
        const plan = planned.plan;
        if (policy === 'error' && plan.directDependentIds.length > 0) {
            return {
                success: false,
                error: `Cannot delete feature '${id}' because features depend on it: ${plan.directDependentIds.join(', ')}`
            };
        }
        const removal = new Set(policy === 'cascade' ? plan.removalIds : [id]);
        const doc = cloneDocument(check.value!);
        doc.features = doc.features.filter((f) => !removal.has(f.id));
        const rootRow = plan.rows.find((row) => row.isRoot);
        const description =
            removal.size > 1
                ? `Delete ${rootRow?.displayName ?? id} and ${removal.size - 1} dependent${removal.size - 1 === 1 ? '' : 's'}`
                : `Delete ${rootRow?.displayName ?? id}`;
        const selectedFeatureId = this.state.selection.selectedFeatureId;
        return this.commit(doc, {
            description,
            clearSelection:
                selectedFeatureId !== undefined && removal.has(selectedFeatureId) ? { selectedFeatureId } : { selectedFeatureId: id }
        });
    }

    /**
     * Reorder the feature list.
     *
     * The supplied ids must be a permutation of the current feature ids.
     * Reordering is rejected when any feature's explicit ``dependsOn`` entries
     * or a pattern/mirror feature's implied ``source`` dependency would appear
     * after it in the new order.
     */
    reorderFeatures(orderedIds: string[]): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const currentIds = new Set(doc.features.map((f) => f.id));
        if (orderedIds.length !== currentIds.size || orderedIds.some((id) => !currentIds.has(id))) {
            return { success: false, error: 'Reordered ids must be a permutation of the current feature ids' };
        }
        const position = new Map<string, number>();
        for (let i = 0; i < orderedIds.length; i++) {
            position.set(orderedIds[i], i);
        }
        const violations: string[] = [];
        for (const id of orderedIds) {
            const feature = doc.features.find((f) => f.id === id)!;
            const dependencies = [...feature.dependsOn];
            for (const source of getPatternSourceIds(feature)) {
                if (!dependencies.includes(source)) {
                    dependencies.push(source);
                }
            }
            for (const dep of dependencies) {
                if ((position.get(dep) ?? -1) > (position.get(id) ?? -1)) {
                    violations.push(`${id} depends on ${dep}`);
                }
            }
        }
        if (violations.length > 0) {
            return {
                success: false,
                error: `Cannot reorder: dependencies must precede their dependents (${violations.join('; ')})`
            };
        }
        const featureMap = new Map(doc.features.map((f) => [f.id, f]));
        doc.features = orderedIds.map((id) => featureMap.get(id)!);
        return this.commit(doc, { description: 'Reorder features' });
    }

    /**
     * Replace the fingerprint of a topology reference identified by its
     * document path.
     *
     * Supported paths:
     *   - ``datum.<id>.reference``
     *   - ``sketch.<id>.externalRefs[<i>]``
     *   - ``feature.<id>.params.edges[<i>]``
     *   - ``feature.<id>.params.faces[<i>]``
     *   - ``feature.<id>.params.face``
     *   - ``feature.<id>.params.upToFace``
     *
     * The replacement fingerprint is validated before the document is updated.
     */
    replaceTopologyRef(path: string, fingerprint: FaceFingerprint | EdgeFingerprint): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const update = updateTopologyRefByPath(doc, path, fingerprint);
        if (!update.success) {
            return { success: false, error: update.error };
        }
        return this.commit(doc, { description: 'Repair topology reference' });
    }

    /**
     * Set a document-level parameter.
     *
     * The name must be non-empty and the new value must be finite. Validation
     * catches collisions with sketch-local parameters that use the same name.
     * This synchronous setter commits the value only (plus active-configuration
     * dual-write); the spreadsheet path re-solves dependent sketches and
     * re-samples curves through the sketch-edit transaction before committing,
     * so geometry never lags the value there.
     */
    setParameter(name: string, value: number): DocumentMutationResult {
        const nameError = validateParameterName(name);
        if (nameError !== undefined) {
            return { success: false, error: nameError };
        }
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            return { success: false, error: `Parameter '${name}' must be a finite number, got ${value}` };
        }
        const doc = cloneDocument(check.value!);
        const previous = doc.parameters[name];
        doc.parameters[name] = value;
        if (previous !== value) {
            dualWriteActiveConfiguration(doc, { [name]: value });
        }
        return this.commit(doc, { description: `Change parameter ${name}` });
    }

    /**
     * Add a new document-level parameter.
     *
     * Unlike {@link setParameter} (add-or-replace), this rejects when the name
     * is already in use so the spreadsheet add-row cannot silently overwrite
     * an existing parameter. Otherwise identical: finite-value check, schema
     * validation, undo, and dirty effects all ride the normal commit path.
     */
    addParameter(name: string, value: number): DocumentMutationResult {
        const nameError = validateParameterName(name);
        if (nameError !== undefined) {
            return { success: false, error: nameError };
        }
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (Object.prototype.hasOwnProperty.call(check.value!.parameters, name)) {
            return { success: false, error: `Parameter '${name}' already exists` };
        }
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            return { success: false, error: `Parameter '${name}' must be a finite number, got ${value}` };
        }
        const doc = cloneDocument(check.value!);
        doc.parameters[name] = value;
        dualWriteActiveConfiguration(doc, { [name]: value });
        return this.commit(doc, { description: `Add parameter ${name}` });
    }

    /**
     * Remove a document-level parameter.
     *
     * Rejects unknown names and — like `deleteSketch`/`deleteFeature` — names
     * still referenced by sketches, curves, or (transitively) features, listing
     * the referrers from {@link collectParameterUsages} in the error. A name
     * any configuration still snapshots is referenced too: delete (or edit)
     * those configurations first. Remove the usages first (unbind the
     * dimension, rewrite the curve expression), then delete.
     */
    removeParameter(name: string): DocumentMutationResult {
        const nameError = validateParameterName(name);
        if (nameError !== undefined) {
            return { success: false, error: nameError };
        }
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (!Object.prototype.hasOwnProperty.call(check.value!.parameters, name)) {
            return { success: false, error: `Unknown parameter '${name}'` };
        }
        const usage = collectParameterUsages(check.value!).find((entry) => entry.name === name);
        const referrers = (usage?.usedBy ?? []).map((ref) => `${ref.kind} '${ref.label}' (${ref.detail})`);
        for (const configuration of check.value!.configurations ?? []) {
            if (Object.prototype.hasOwnProperty.call(configuration.parameters, name)) {
                referrers.push(`configuration '${configuration.name}' (parameter set)`);
            }
        }
        if (referrers.length > 0) {
            const shown = referrers.slice(0, 5);
            const tail = referrers.length > 5 ? `, and ${referrers.length - 5} more` : '';
            return {
                success: false,
                error: `Cannot remove parameter '${name}' because it is used by: ${shown.join(', ')}${tail}`
            };
        }
        const doc = cloneDocument(check.value!);
        delete doc.parameters[name];
        return this.commit(doc, { description: `Remove parameter ${name}` });
    }

    /**
     * Snapshot the effective parameter values as a new named configuration.
     *
     * The name is trimmed and must be unique within the document (compared
     * case-insensitively, mirroring saved named views); the block is capped
     * at {@link MAX_NAMED_CONFIGURATIONS}. The new configuration becomes the
     * active one in the same commit: the snapshot equals the current
     * effective values, so activation changes no values — it only makes
     * later dual-written edits track the new set instead of a previously
     * active configuration. Rides the normal commit path (validation,
     * snapshot undo/redo, dirty flag); callers must not schedule a rebuild
     * for it, since no effective value changes.
     */
    saveConfigurationAs(name: string): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (typeof name !== 'string' || name.trim().length === 0) {
            return { success: false, error: 'Configuration name must be a non-empty string' };
        }
        const trimmed = name.trim();
        const doc = cloneDocument(check.value!);
        const configurations = doc.configurations ?? [];
        if (configurations.length >= MAX_NAMED_CONFIGURATIONS) {
            return { success: false, error: `Configurations are limited to ${MAX_NAMED_CONFIGURATIONS} per document` };
        }
        if (resolveNamedConfiguration(doc, trimmed) !== undefined) {
            return { success: false, error: `A configuration called '${trimmed}' already exists` };
        }
        doc.configurations = [...configurations, { name: trimmed, parameters: { ...doc.parameters } }];
        doc.activeConfiguration = trimmed;
        return this.commit(doc, { description: `Save configuration ${trimmed}` });
    }

    /**
     * Delete a named configuration by name (trimmed, case-insensitive).
     *
     * The active configuration is refused (switch first — deleting it would
     * orphan the pointer, and its values are the live effective set). Unknown
     * names are a structured error. Deleting the last configuration drops
     * both `configurations` and `activeConfiguration`, keeping the canonical
     * absent-means-none form. Undo-covered; never schedules a rebuild.
     */
    deleteConfiguration(name: string): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (typeof name !== 'string' || name.trim().length === 0) {
            return { success: false, error: 'Configuration name must be a non-empty string' };
        }
        const doc = cloneDocument(check.value!);
        const target = resolveNamedConfiguration(doc, name);
        if (target === undefined) {
            return { success: false, error: `Configuration '${name.trim()}' not found` };
        }
        const active = doc.activeConfiguration !== undefined ? resolveNamedConfiguration(doc, doc.activeConfiguration) : undefined;
        if (active !== undefined && active.name === target.name) {
            return {
                success: false,
                error: `Cannot delete the active configuration '${target.name}'; switch to another configuration first`
            };
        }
        const remaining = (doc.configurations ?? []).filter((configuration) => configuration.name !== target.name);
        if (remaining.length === 0) {
            delete doc.configurations;
            delete doc.activeConfiguration;
        } else {
            doc.configurations = remaining;
        }
        return this.commit(doc, { description: `Delete configuration ${target.name}` });
    }

    /**
     * Set the document's declared length unit (`mm`/`cm`/`m`; blank clears back
     * to legacy unitless).
     *
     * Tagging only: existing numbers (parameters, curve samples, sketch
     * coordinates) are never rescaled or rewritten. Declaring units on a
     * unitless document only affects future inputs (curve-expression coercion
     * and dimension display read `document.units` at entry time).
     */
    setUnits(units: DocumentUnits | undefined): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (units !== undefined && units !== 'mm' && units !== 'cm' && units !== 'm') {
            return { success: false, error: `Unknown document units '${units}' (expected 'mm', 'cm', 'm' or blank)` };
        }
        if ((check.value!.units ?? undefined) === units) {
            return { success: true };
        }
        const doc = cloneDocument(check.value!);
        if (units === undefined) {
            delete doc.units;
        } else {
            doc.units = units;
        }
        return this.commit(doc, { description: 'Change document units' });
    }

    /**
     * Set or clear the document's display-only faceting tolerance override.
     *
     * This is viewport-only presentation state: it never affects export or FEM
     * tolerances and callers must not schedule a rebuild solely for it.
     */
    setDisplayTolerance(tolerance: number | undefined): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (tolerance !== undefined && (!Number.isFinite(tolerance) || tolerance <= 0)) {
            return { success: false, error: 'Display tolerance must be a positive finite number' };
        }
        if ((check.value!.displayTolerance ?? undefined) === tolerance) {
            return { success: true };
        }
        const doc = cloneDocument(check.value!);
        if (tolerance === undefined) {
            delete doc.displayTolerance;
        } else {
            doc.displayTolerance = tolerance;
        }
        return this.commit(doc, { description: 'Change display tolerance' });
    }

    /**
     * Enable or disable the document's overlap-warning gate (one commit).
     *
     * `false` suppresses cross-body and assembly-instance overlap warnings for
     * a known-valid large assembly; enabling drops the field again so the
     * document keeps the canonical absent-means-default form. Like the display
     * tolerance this is an author setting, never a display preference: it
     * never changes geometry and callers must not schedule a rebuild for it.
     */
    setOverlapCheck(enabled: boolean): DocumentMutationResult {
        if (typeof enabled !== 'boolean') {
            return { success: false, error: 'Overlap check must be a boolean' };
        }
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const current = check.value!.overlapCheck !== false;
        if (current === enabled) {
            return { success: true };
        }
        const doc = cloneDocument(check.value!);
        if (enabled) {
            delete doc.overlapCheck;
        } else {
            doc.overlapCheck = false;
        }
        return this.commit(doc, { description: enabled ? 'Enable overlap check' : 'Disable overlap check' });
    }

    /**
     * Set or clear the document's design-study marker in one commit.
     *
     * Presence means the document is an explicitly experimental layout: the
     * geometry backend still serves display builds but rejects DAGMC/FEM mesh
     * export. One mutation = one undo entry and one change event; a study that
     * is semantically unchanged (canonical JSON comparison) commits nothing,
     * and `undefined` removes the field. Malformed studies are rejected with
     * structured validation issues before any candidate document is cloned.
     */
    setDesignStudy(study: W7xDesignStudy | undefined): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (study !== undefined) {
            const validation = validateW7xDesignStudy(study);
            if (!validation.valid) {
                return { success: false, error: formatIssues(validation.issues), issues: validation.issues };
            }
        }
        const current = check.value!.designStudy;
        if (study === undefined) {
            if (current === undefined) {
                return { success: true };
            }
        } else if (current !== undefined && canonicalJson(current) === canonicalJson(study)) {
            return { success: true };
        }
        const doc = cloneDocument(check.value!);
        if (study === undefined) {
            delete doc.designStudy;
        } else {
            doc.designStudy = cloneDesignStudy(study);
        }
        return this.commit(doc, { description: study === undefined ? 'Clear design study' : 'Set design study' });
    }

    /**
     * Add a body to the document.
     *
     * Generates a collision-free id. Returns the new body id on success.
     */
    addBody(name: string, label?: string): DocumentMutationResult<string> {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const id = uniqueBodyId(doc);
        const body: BodyDef = { id, name, label };
        doc.bodies.push(body);
        const result = this.commit(doc, { selectBody: id, description: `Create body ${name}` });
        if (!result.success) {
            return { success: false, error: result.error, issues: result.issues };
        }
        return { success: true, value: id };
    }

    /**
     * Add a new body together with its first feature in one atomic commit.
     *
     * The combined candidate document (body + feature) is built on a clone and
     * validated once by the commit path, so a refused creation leaves the
     * document, selection, dirty flag, revision, epoch, redo stack and undo
     * history untouched. On success the body and feature become one history
     * entry and one change event: listeners never observe the body without its
     * feature, and one Undo removes both while keeping any selected sketch.
     */
    addFeatureWithNewBody(
        bodyName: string,
        bodyLabel: string | undefined,
        featureDraft: Omit<FeatureDef, 'body'>
    ): DocumentMutationResult<{ bodyId: string; featureId: string }> {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const candidate = cloneDocument(check.value!);
        const bodyId = uniqueBodyId(candidate);
        candidate.bodies.push({ id: bodyId, name: bodyName, label: bodyLabel });
        const feature: FeatureDef = {
            ...featureDraft,
            body: bodyId,
            params: isRecord(featureDraft.params) ? ({ ...featureDraft.params } as FeatureParams) : featureDraft.params,
            dependsOn: Array.isArray(featureDraft.dependsOn) ? [...featureDraft.dependsOn] : featureDraft.dependsOn
        };
        candidate.features.push(feature);
        const result = this.commit(candidate, {
            selectBody: bodyId,
            selectFeature: feature.id,
            description: `Create ${cadFeatureDisplayName(feature)}`
        });
        if (!result.success) {
            return { success: false, error: result.error, issues: result.issues };
        }
        return { success: true, value: { bodyId, featureId: feature.id } };
    }

    /**
     * Add N imported bodies, each with one `import` feature, in a single commit.
     *
     * One atomic batch: body/feature ids are generated with the same rules as
     * {@link addBody}/{@link uniqueFeatureId}, and the whole candidate document
     * is validated once before commit — so a malformed draft rejects the batch
     * without creating any bodies or features, and the batch produces one undo
     * entry and one change event. Feature names use `featureNamePrefix` with a
     * 1-based suffix when supplied and the draft's body name otherwise. The
     * first new body is selected.
     */
    addImportBodies(request: ImportBodiesRequest): DocumentMutationResult<{ bodyIds: string[]; featureIds: string[] }> {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (request === undefined || !Array.isArray(request.bodies) || request.bodies.length === 0) {
            return { success: false, error: 'Select at least one import body' };
        }
        const prefix = request.featureNamePrefix;
        if (prefix !== undefined && (typeof prefix !== 'string' || prefix.length === 0)) {
            return { success: false, error: 'Feature name prefix must be a non-empty string when present' };
        }
        for (const [index, draft] of request.bodies.entries()) {
            if (draft === null || typeof draft !== 'object') {
                return { success: false, error: `Import body ${index + 1} must be an object` };
            }
            if (typeof draft.name !== 'string' || draft.name.length === 0) {
                return { success: false, error: `Import body ${index + 1} must have a non-empty name` };
            }
        }
        const doc = cloneDocument(check.value!);
        const bodyIds: string[] = [];
        const featureIds: string[] = [];
        for (const [index, draft] of request.bodies.entries()) {
            const bodyId = uniqueBodyId(doc);
            const body: BodyDef = { id: bodyId, name: draft.name, label: draft.label };
            if (draft.material !== undefined) {
                body.material = draft.material;
            }
            doc.bodies.push(body);
            const featureId = uniqueFeatureId(doc);
            doc.features.push({
                id: featureId,
                name: prefix !== undefined ? `${prefix} ${index + 1}` : draft.name,
                type: 'import',
                body: bodyId,
                params: { ...draft.params },
                suppressed: false,
                dependsOn: []
            });
            bodyIds.push(bodyId);
            featureIds.push(featureId);
        }
        const result = this.commit(doc, {
            selectBody: bodyIds[0],
            description: request.bodies.length === 1 ? `Import body ${request.bodies[0].name}` : `Import ${request.bodies.length} bodies`
        });
        if (!result.success) {
            return { success: false, error: result.error, issues: result.issues };
        }
        return { success: true, value: { bodyIds, featureIds } };
    }

    /**
     * Refresh the content hash/size of every import feature referencing a source.
     *
     * Manual freshness hook for Phase 1 (there is no source-file watcher):
     * every matching `import` feature is updated in one commit and its id is
     * returned so the caller can trigger a rebuild. Rejects unknown source
     * paths and malformed hash/size values. A batch already carrying the same
     * hash and size is a no-op (no undo entry, no change event).
     */
    refreshImportSource(sourcePath: string, sourceHash: string, sourceSize: number): DocumentMutationResult<{ featureIds: string[] }> {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (typeof sourcePath !== 'string' || sourcePath.length === 0) {
            return { success: false, error: 'Source path must be a non-empty string' };
        }
        if (typeof sourceHash !== 'string' || !IMPORT_SOURCE_HASH_PATTERN.test(sourceHash)) {
            return { success: false, error: 'Source hash must be a lowercase SHA-256 hex digest' };
        }
        if (!Number.isInteger(sourceSize) || sourceSize < 1) {
            return { success: false, error: 'Source size must be a positive integer' };
        }
        const doc = cloneDocument(check.value!);
        const matched = doc.features.filter(
            (feature) => feature.type === 'import' && (feature.params as { sourcePath?: unknown }).sourcePath === sourcePath
        );
        if (matched.length === 0) {
            return { success: false, error: `No import features reference source '${sourcePath}'` };
        }
        const featureIds = matched.map((feature) => feature.id);
        const unchanged = matched.every((feature) => {
            const params = feature.params as { sourceHash?: unknown; sourceSize?: unknown };
            return params.sourceHash === sourceHash && params.sourceSize === sourceSize;
        });
        if (unchanged) {
            return { success: true, value: { featureIds } };
        }
        for (const feature of matched) {
            feature.params = { ...(feature.params as Record<string, unknown>), sourceHash, sourceSize };
        }
        const result = this.commit(doc, { description: 'Refresh import source' });
        if (!result.success) {
            return { success: false, error: result.error, issues: result.issues };
        }
        return { success: true, value: { featureIds } };
    }

    /**
     * Rename an existing body.
     */
    renameBody(id: string, name: string): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (typeof name !== 'string' || name.length === 0) {
            return { success: false, error: 'Body name must be a non-empty string' };
        }
        const doc = cloneDocument(check.value!);
        const body = doc.bodies.find((b) => b.id === id);
        if (body === undefined) {
            return { success: false, error: `Body '${id}' not found` };
        }
        if (doc.bodies.some((b) => b.id !== id && b.name === name)) {
            return { success: false, error: `Body name '${name}' is already in use` };
        }
        const previousName = body.name;
        body.name = name;
        return this.commit(doc, { description: `Rename body ${previousName}` });
    }

    /**
     * Set or clear the label of an existing body.
     */
    setBodyLabel(id: string, label?: string): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const body = doc.bodies.find((b) => b.id === id);
        if (body === undefined) {
            return { success: false, error: `Body '${id}' not found` };
        }
        if (label === undefined) {
            delete body.label;
        } else {
            body.label = label;
        }
        return this.commit(doc, { description: `Change label for body ${body.name}` });
    }

    /**
     * Set or clear the in-CAD material tag of an existing body.
     *
     * Metadata only (like `setBodyLabel`): the tag rides the body's id, so a
     * later `setBodyLabel` re-keys its export selector automatically, and tag
     * edits never trigger a rebuild — export picks them up on the next DAGMC
     * build. Snapshot undo/redo rides free through the normal commit path.
     */
    setBodyMaterial(id: string, material?: string): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const body = doc.bodies.find((b) => b.id === id);
        if (body === undefined) {
            return { success: false, error: `Body '${id}' not found` };
        }
        if (material === undefined) {
            delete body.material;
        } else {
            body.material = material;
        }
        return this.commit(doc, { description: `Change material for body ${body.name}` });
    }

    /**
     * Set or clear the display-only appearance override of an existing body.
     *
     * Thin single-body wrapper over {@link setBodiesAppearance}.
     */
    setBodyAppearance(id: string, appearance: BodyAppearance | undefined): DocumentMutationResult {
        return this.setBodiesAppearance([id], appearance);
    }

    /**
     * Set or clear the display-only appearance override of several bodies in
     * one commit (a single undo entry / change event).
     *
     * Ids are deduped; every id must exist. Appearance state is viewport-only
     * (color + opacity): like `setBodyAppearance` it rides the normal commit
     * path — schema validation, snapshot undo/redo, dirty flag, change event —
     * but callers must never schedule a rebuild: the geometry backend never
     * reads it. `undefined` removes the override; the schema rejects `{}`.
     */
    setBodiesAppearance(bodyIds: readonly string[], appearance: BodyAppearance | undefined): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const ids = Array.from(new Set(bodyIds));
        if (ids.length === 0) {
            return { success: false, error: 'Select at least one body' };
        }
        const doc = cloneDocument(check.value!);
        const known = new Set(doc.bodies.map((body) => body.id));
        const unknown = ids.filter((id) => !known.has(id));
        if (unknown.length > 0) {
            return {
                success: false,
                error: `Body${unknown.length > 1 ? 's' : ''} '${unknown.join("', '")}' not found`
            };
        }
        const selected = new Set(ids);
        for (const body of doc.bodies) {
            if (!selected.has(body.id)) {
                continue;
            }
            if (appearance === undefined) {
                delete body.appearance;
            } else {
                body.appearance = { ...appearance };
            }
        }
        return this.commit(doc, { description: 'Change body appearance' });
    }

    /**
     * Remove a body from the document.
     *
     * Rejects when any feature references the body.
     */
    removeBody(id: string): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const dependents = doc.features.filter((f) => f.body === id).map((f) => f.id);
        if (dependents.length > 0) {
            return {
                success: false,
                error: `Cannot delete body '${id}' because features depend on it: ${dependents.join(', ')}`
            };
        }
        const bodyName = doc.bodies.find((b) => b.id === id)?.name ?? id;
        doc.bodies = doc.bodies.filter((b) => b.id !== id);
        return this.commit(doc, { clearSelection: { selectedBodyId: id }, description: `Delete body ${bodyName}` });
    }

    /**
     * Add a 3D curve to the document.
     *
     * For ``points`` sources the supplied samples are used directly. For
     * ``parametric`` and ``fourier`` sources the store resamples the source on
     * the current document parameters.
     */
    addCurve(def: CurveDef): DocumentMutationResult<string> {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (typeof def.name !== 'string' || def.name.length === 0) {
            return { success: false, error: 'Curve name must be a non-empty string' };
        }
        const doc = cloneDocument(check.value!);
        if (curveNameInUse(doc, def.name)) {
            return { success: false, error: `Curve name '${def.name}' is already in use` };
        }
        const id = typeof def.id === 'string' && def.id.length > 0 && !doc.curves.some((c) => c.id === def.id) ? def.id : createCurveId();
        let samples: [number, number, number][];
        if (def.source.kind === 'points') {
            samples = def.samples.map((p) => [p[0], p[1], p[2]]);
        } else {
            const result = buildCurveSamples(def.source, doc.parameters, doc.units);
            if (result.error !== undefined) {
                return { success: false, error: result.error };
            }
            samples = result.samples;
        }
        if (samples.length < 4) {
            return { success: false, error: `Curve '${def.name}' must have at least 4 samples` };
        }
        doc.curves = [...doc.curves, { ...def, id, samples }];
        const commitResult = this.commit(doc, { selectCurve: id, description: `Create curve ${def.name}` });
        if (!commitResult.success) {
            return { success: false, error: commitResult.error, issues: commitResult.issues };
        }
        return { success: true, value: id };
    }

    /**
     * Update an existing curve's source and resample it.
     *
     * The curve id is preserved even when the supplied definition carries a
     * different id.
     */
    updateCurve(id: string, def: CurveDef): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (typeof def.name !== 'string' || def.name.length === 0) {
            return { success: false, error: 'Curve name must be a non-empty string' };
        }
        const doc = cloneDocument(check.value!);
        const index = doc.curves.findIndex((c) => c.id === id);
        if (index < 0) {
            return { success: false, error: `Curve '${id}' not found` };
        }
        if (curveNameInUse(doc, def.name, id)) {
            return { success: false, error: `Curve name '${def.name}' is already in use` };
        }
        let samples: [number, number, number][];
        if (def.source.kind === 'points') {
            samples = def.samples.map((p) => [p[0], p[1], p[2]]);
        } else {
            const result = buildCurveSamples(def.source, doc.parameters, doc.units);
            if (result.error !== undefined) {
                return { success: false, error: result.error };
            }
            samples = result.samples;
        }
        if (samples.length < 4) {
            return { success: false, error: `Curve '${def.name}' must have at least 4 samples` };
        }
        doc.curves = doc.curves.map((c, i) => (i === index ? { ...def, id, samples } : c));
        return this.commit(doc, { selectCurve: id, description: `Edit curve ${def.name}` });
    }

    /** Rename an existing curve. */
    renameCurve(id: string, name: string): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (typeof name !== 'string' || name.length === 0) {
            return { success: false, error: 'Curve name must be a non-empty string' };
        }
        const doc = cloneDocument(check.value!);
        if (!doc.curves.some((c) => c.id === id)) {
            return { success: false, error: `Curve '${id}' not found` };
        }
        if (curveNameInUse(doc, name, id)) {
            return { success: false, error: `Curve name '${name}' is already in use` };
        }
        const previousName = doc.curves.find((c) => c.id === id)?.name ?? id;
        doc.curves = doc.curves.map((c) => (c.id === id ? { ...c, name } : c));
        return this.commit(doc, { description: `Rename curve ${previousName}` });
    }

    /** Delete a curve from the document. */
    deleteCurve(id: string): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        if (!doc.curves.some((c) => c.id === id)) {
            return { success: false, error: `Curve '${id}' not found` };
        }
        const curveName = doc.curves.find((c) => c.id === id)?.name ?? id;
        doc.curves = doc.curves.filter((c) => c.id !== id);
        return this.commit(doc, { clearSelection: { selectedCurveId: id }, description: `Delete curve ${curveName}` });
    }

    // *************************************************************************
    // Drawing-sheet mutations. Immutable + validated
    // through the normal commit path (v3 schema, additive `drawings` block).
    // Every success bumps `drawingVersion` so the drawing-sheet widget can
    // trigger `buildDrawing` — never a full geometry rebuild.
    // *************************************************************************

    /**
     * Add a drawing sheet with the given size (portrait codes included).
     *
     * Returns the new sheet id on success.
     */
    addSheet(size: DrawingSheetSize, name?: string): DocumentMutationResult<string> {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (!DRAWING_SHEET_SIZES.includes(size)) {
            return { success: false, error: `Unknown sheet size '${size}' (expected ${DRAWING_SHEET_SIZES.join(', ')})` };
        }
        const doc = cloneDocument(check.value!);
        const drawings = doc.drawings ?? [];
        const id = createSheetId();
        const sheet: DrawingSheet = {
            id,
            name: typeof name === 'string' && name.length > 0 ? name : `Sheet ${drawings.length + 1}`,
            size,
            orientation: sheetOrientationForSize(size),
            views: [],
            dimensions: []
        };
        doc.drawings = [...drawings, sheet];
        const result = this.commit(doc, { markDrawing: true, description: `Add drawing sheet ${sheet.name}` });
        if (!result.success) {
            return { success: false, error: result.error, issues: result.issues };
        }
        return { success: true, value: id };
    }

    /**
     * Add a view to a drawing sheet.
     *
     * Non-base views require `parentId` naming a view on the same sheet;
     * base views must not carry one. Returns the new view id on success.
     */
    addView(sheetId: string, view: Omit<DrawingView, 'id'> & { id?: string }): DocumentMutationResult<string> {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const sheet = (doc.drawings ?? []).find((s) => s.id === sheetId);
        if (sheet === undefined) {
            return { success: false, error: `Drawing sheet '${sheetId}' not found` };
        }
        if (view.kind !== 'base') {
            if (typeof view.parentId !== 'string' || view.parentId.length === 0) {
                return { success: false, error: `View kind '${view.kind}' requires a parentId on the same sheet` };
            }
            if (!sheet.views.some((v) => v.id === view.parentId)) {
                return { success: false, error: `Parent view '${view.parentId}' not found on sheet '${sheetId}'` };
            }
        } else if (view.parentId !== undefined) {
            return { success: false, error: 'Base views must not have a parentId' };
        }
        const id = typeof view.id === 'string' && view.id.length > 0 ? view.id : createViewId();
        if (sheet.views.some((v) => v.id === id)) {
            return { success: false, error: `View id '${id}' is already in use on sheet '${sheetId}'` };
        }
        sheet.views = [...sheet.views, { ...view, id }];
        const result = this.commit(doc, { markDrawing: true, description: 'Add drawing view' });
        if (!result.success) {
            return { success: false, error: result.error, issues: result.issues };
        }
        return { success: true, value: id };
    }

    /**
     * Add an associative dimension to a drawing sheet.
     *
     * The owning `viewId` must name a view on the same sheet; target
     * arity (1 for radius/diameter, 2 for distance) is validated here with
     * deep `TopologyRef` checks at commit time. Returns the new id.
     */
    addDimension(sheetId: string, dimension: Omit<DrawingDimension, 'id'> & { id?: string }): DocumentMutationResult<string> {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const sheet = (doc.drawings ?? []).find((s) => s.id === sheetId);
        if (sheet === undefined) {
            return { success: false, error: `Drawing sheet '${sheetId}' not found` };
        }
        if (!sheet.views.some((v) => v.id === dimension.viewId)) {
            return { success: false, error: `View '${dimension.viewId}' not found on sheet '${sheetId}'` };
        }
        const expectedTargets = dimension.kind === 'distance' ? 2 : 1;
        if (!Array.isArray(dimension.targets) || dimension.targets.length !== expectedTargets) {
            return {
                success: false,
                error: `Dimension kind '${dimension.kind}' requires exactly ${expectedTargets} target(s)`
            };
        }
        const id = typeof dimension.id === 'string' && dimension.id.length > 0 ? dimension.id : createDimensionId();
        if (sheet.dimensions.some((d) => d.id === id)) {
            return { success: false, error: `Dimension id '${id}' is already in use on sheet '${sheetId}'` };
        }
        sheet.dimensions = [...sheet.dimensions, { ...dimension, id }];
        const result = this.commit(doc, { markDrawing: true, description: 'Add drawing dimension' });
        if (!result.success) {
            return { success: false, error: result.error, issues: result.issues };
        }
        return { success: true, value: id };
    }

    /**
     * Move a view on its sheet (drag-to-place).
     *
     * The position snaps to the 5 mm grid, clamps inside the sheet bounds,
     * and — for projected/section/detail views — keeps the alignment axis
     * locked to the parent view.
     */
    updateViewPosition(sheetId: string, viewId: string, position: readonly [number, number]): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (!Array.isArray(position) || position.length !== 2 || !position.every((v) => typeof v === 'number' && Number.isFinite(v))) {
            return { success: false, error: 'View position must be a [x, y] tuple of finite numbers (sheet mm)' };
        }
        const doc = cloneDocument(check.value!);
        const sheet = (doc.drawings ?? []).find((s) => s.id === sheetId);
        if (sheet === undefined) {
            return { success: false, error: `Drawing sheet '${sheetId}' not found` };
        }
        const view = sheet.views.find((v) => v.id === viewId);
        if (view === undefined) {
            return { success: false, error: `View '${viewId}' not found on sheet '${sheetId}'` };
        }
        let next: [number, number] = [snapDrawingPosition(position[0]), snapDrawingPosition(position[1])];
        if (view.kind !== 'base' && view.parentId !== undefined) {
            const parent = sheet.views.find((v) => v.id === view.parentId);
            if (parent !== undefined) {
                next = lockProjectedViewPosition(view.orientation, parent.position, next);
            }
        }
        const { width, height } = sheetDimensions(sheet.size);
        view.position = clampSheetPosition(next, width, height);
        return this.commit(doc, { markDrawing: true, description: 'Move drawing view' });
    }

    /**
     * Update the display properties of one drawing view.
     *
     * Scale is a positive multiplier (1 = 1:1, 0.5 = 1:2, 2 = 2:1); hidden
     * lines are opt-in per view. Geometry, references, and parent links stay
     * untouched.
     */
    updateView(sheetId: string, viewId: string, patch: { scale?: number; showHidden?: boolean }): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (patch.scale !== undefined && (!Number.isFinite(patch.scale) || patch.scale <= 0)) {
            return { success: false, error: 'View scale must be a positive finite number' };
        }
        if (patch.showHidden !== undefined && typeof patch.showHidden !== 'boolean') {
            return { success: false, error: 'showHidden must be a boolean' };
        }
        const doc = cloneDocument(check.value!);
        const sheet = (doc.drawings ?? []).find((s) => s.id === sheetId);
        if (sheet === undefined) {
            return { success: false, error: `Drawing sheet '${sheetId}' not found` };
        }
        const index = sheet.views.findIndex((v) => v.id === viewId);
        if (index < 0) {
            return { success: false, error: `View '${viewId}' not found on sheet '${sheetId}'` };
        }
        const next = { ...sheet.views[index] };
        if (patch.scale !== undefined) {
            next.scale = patch.scale;
        }
        if (patch.showHidden !== undefined) {
            next.showHidden = patch.showHidden;
        }
        sheet.views = sheet.views.map((view, i) => (i === index ? next : view));
        return this.commit(doc, { markDrawing: true, description: 'Change drawing view' });
    }

    /**
     * Apply an atomic drawing-sheet settings edit.
     *
     * `prepareDrawingEdit` validates the complete request against the live
     * document and produces the candidate with only sheet size, view display,
     * and dimension visibility changed. Committing once keeps the batch as one
     * undo entry and one drawing refresh; a rejected plan leaves the document,
     * history, and `drawingVersion` untouched.
     */
    applyDrawingChanges(request: DrawingChangeRequest): DocumentMutationResult<DrawingChangeResult> {
        if (request === null || typeof request !== 'object' || !Array.isArray(request.actions)) {
            return { success: false, error: 'Drawing change request must carry an actions array' };
        }
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const prepared = prepareDrawingEdit(check.value!, request.actions);
        if (!prepared.ok) {
            return { success: false, error: prepared.message };
        }
        const sheet = (prepared.result.afterDocument.drawings ?? []).find((candidate) => candidate.id === prepared.result.sheetId);
        if (sheet === undefined) {
            return { success: false, error: `Drawing sheet '${prepared.result.sheetId}' disappeared while applying changes` };
        }
        const committed = this.commit(prepared.result.afterDocument, { markDrawing: true, description: 'Change drawing sheet' });
        if (!committed.success) {
            return { success: false, error: committed.error, issues: committed.issues };
        }
        return {
            success: true,
            value: {
                sheetId: sheet.id,
                viewCount: sheet.views.length,
                dimensionCount: sheet.dimensions.length,
                drawingVersion: this.state.drawingVersion
            }
        };
    }

    /**
     * Delete one view and every view/dimension that depends on it.
     *
     * Deleting a base view cascades through its projected, section, and
     * detail children and their dimensions, so the sheet never keeps a
     * dangling parent/view reference.
     */
    deleteView(sheetId: string, viewId: string): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const sheet = (doc.drawings ?? []).find((s) => s.id === sheetId);
        if (sheet === undefined) {
            return { success: false, error: `Drawing sheet '${sheetId}' not found` };
        }
        if (!sheet.views.some((v) => v.id === viewId)) {
            return { success: false, error: `View '${viewId}' not found on sheet '${sheetId}'` };
        }
        const removed = new Set<string>([viewId]);
        let changed = true;
        while (changed) {
            changed = false;
            for (const view of sheet.views) {
                if (view.parentId !== undefined && removed.has(view.parentId) && !removed.has(view.id)) {
                    removed.add(view.id);
                    changed = true;
                }
            }
        }
        sheet.views = sheet.views.filter((v) => !removed.has(v.id));
        sheet.dimensions = sheet.dimensions.filter((d) => !removed.has(d.viewId));
        return this.commit(doc, { markDrawing: true, description: 'Delete drawing view' });
    }

    /** Delete one dimension from a drawing sheet. */
    deleteDimension(sheetId: string, dimensionId: string): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const sheet = (doc.drawings ?? []).find((s) => s.id === sheetId);
        if (sheet === undefined) {
            return { success: false, error: `Drawing sheet '${sheetId}' not found` };
        }
        if (!sheet.dimensions.some((d) => d.id === dimensionId)) {
            return { success: false, error: `Dimension '${dimensionId}' not found on sheet '${sheetId}'` };
        }
        sheet.dimensions = sheet.dimensions.filter((d) => d.id !== dimensionId);
        return this.commit(doc, { markDrawing: true, description: 'Delete drawing dimension' });
    }

    /** Delete a drawing sheet and everything on it. */
    deleteSheet(sheetId: string): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const drawings = doc.drawings ?? [];
        if (!drawings.some((s) => s.id === sheetId)) {
            return { success: false, error: `Drawing sheet '${sheetId}' not found` };
        }
        const sheetName = drawings.find((s) => s.id === sheetId)?.name ?? sheetId;
        doc.drawings = drawings.filter((s) => s.id !== sheetId);
        return this.commit(doc, { markDrawing: true, description: `Delete drawing sheet ${sheetName}` });
    }

    // *************************************************************************
    // Saved-measurement mutations (pinned viewport annotations). Immutable +
    // validated through the normal commit path (v3 schema, additive
    // `measurements` block). Pinning never schedules a rebuild: measurements
    // are viewport annotations promoted to opt-in document state and must
    // never affect builds, exports, or codegen.
    // *************************************************************************

    /**
     * Pin a viewport measurement into the document's `measurements` block.
     *
     * The entry rides the normal commit path (schema validation, snapshot
     * undo/redo, dirty flag, change event) exactly like any other mutation —
     * but callers must not schedule a rebuild for it: measurements are
     * annotations, never build inputs. Returns the new measurement id.
     */
    addMeasurement(
        entry: Omit<SavedMeasurement, 'id' | 'createdAt'> & { id?: string; createdAt?: string }
    ): DocumentMutationResult<string> {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const kinds: SavedMeasurementKind[] = ['distance', 'angle', 'radius'];
        if (!kinds.includes(entry.kind)) {
            return { success: false, error: `Unknown measurement kind '${entry.kind}' (expected 'distance', 'angle' or 'radius')` };
        }
        const expectedPoints = MEASUREMENT_POINT_COUNTS[entry.kind];
        if (!Array.isArray(entry.points) || entry.points.length !== expectedPoints) {
            return {
                success: false,
                error: `Measurement kind '${entry.kind}' requires exactly ${expectedPoints} point(s) in model units`
            };
        }
        for (const point of entry.points) {
            if (!Array.isArray(point) || point.length !== 3 || !point.every((v) => typeof v === 'number' && Number.isFinite(v))) {
                return { success: false, error: 'Measurement points must be [x, y, z] tuples of finite numbers (model units)' };
            }
        }
        if (typeof entry.label !== 'string') {
            return { success: false, error: 'Measurement label must be a string' };
        }
        const doc = cloneDocument(check.value!);
        const measurements = doc.measurements ?? [];
        const id = typeof entry.id === 'string' && entry.id.length > 0 ? entry.id : createMeasurementId();
        if (measurements.some((m) => m.id === id)) {
            return { success: false, error: `Measurement id '${id}' is already in use` };
        }
        const saved: SavedMeasurement = {
            id,
            kind: entry.kind,
            points: entry.points.map((p) => [p[0], p[1], p[2]] as CurvePoint),
            label: entry.label,
            createdAt: typeof entry.createdAt === 'string' && entry.createdAt.length > 0 ? entry.createdAt : new Date().toISOString()
        };
        doc.measurements = [...measurements, saved];
        const result = this.commit(doc, { description: 'Pin measurement' });
        if (!result.success) {
            return { success: false, error: result.error, issues: result.issues };
        }
        return { success: true, value: id };
    }

    /**
     * Unpin a saved measurement by id.
     *
     * Unknown ids are a structured error (never a silent no-op). Like every
     * mutation this is undo-covered; the caller's ephemeral overlay copy is
     * viewport state and is left untouched.
     */
    removeMeasurement(id: string): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const measurements = doc.measurements ?? [];
        if (!measurements.some((m) => m.id === id)) {
            return { success: false, error: `Measurement '${id}' not found` };
        }
        doc.measurements = measurements.filter((m) => m.id !== id);
        return this.commit(doc, { description: 'Remove measurement' });
    }

    // *************************************************************************
    // Saved named-view mutations (display-only camera poses). Immutable +
    // validated through the normal commit path (v3 schema, additive `views`
    // block). Saving or deleting a view never schedules a rebuild: views are
    // display state and must never affect builds, exports, or codegen.
    // *************************************************************************

    /**
     * Save a viewport camera pose into the document's `views` block.
     *
     * The name is trimmed and must be unique within the document (compared
     * case-insensitively); the block is capped at {@link MAX_NAMED_VIEWS}.
     * The entry rides the normal commit path (schema validation, snapshot
     * undo/redo, dirty flag, change event) — but callers must not schedule a
     * rebuild for it: views are display-only. Returns the new view id.
     */
    addNamedView(input: { name: string; position: CurvePoint; target: CurvePoint; up: CurvePoint }): DocumentMutationResult<string> {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (typeof input.name !== 'string') {
            return { success: false, error: 'Named view name must be a non-empty string' };
        }
        const name = input.name.trim();
        if (name.length === 0) {
            return { success: false, error: 'Named view name must be a non-empty string' };
        }
        for (const field of ['position', 'target', 'up'] as const) {
            if (!isFinitePoint3(input[field])) {
                return { success: false, error: `Named view ${field} must be a [x, y, z] tuple of finite numbers` };
            }
        }
        const doc = cloneDocument(check.value!);
        const views = doc.views ?? [];
        if (views.length >= MAX_NAMED_VIEWS) {
            return { success: false, error: `Named views are limited to ${MAX_NAMED_VIEWS} per document` };
        }
        if (views.some((view) => view.name.trim().toLowerCase() === name.toLowerCase())) {
            return { success: false, error: `A named view called '${name}' already exists` };
        }
        const saved: SavedNamedView = {
            id: createNamedViewId(),
            name,
            position: [input.position[0], input.position[1], input.position[2]],
            target: [input.target[0], input.target[1], input.target[2]],
            up: [input.up[0], input.up[1], input.up[2]],
            createdAt: new Date().toISOString()
        };
        doc.views = [...views, saved];
        const result = this.commit(doc, { description: `Save named view ${saved.name}` });
        if (!result.success) {
            return { success: false, error: result.error, issues: result.issues };
        }
        return { success: true, value: saved.id };
    }

    /**
     * Delete a saved named view by id.
     *
     * Unknown ids are a structured error (never a silent no-op). Like every
     * mutation this is undo-covered, and it never schedules a rebuild.
     */
    removeNamedView(id: string): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const views = doc.views ?? [];
        if (!views.some((view) => view.id === id)) {
            return { success: false, error: `Named view '${id}' not found` };
        }
        const viewName = views.find((view) => view.id === id)?.name ?? id;
        doc.views = views.filter((view) => view.id !== id);
        return this.commit(doc, { description: `Delete named view ${viewName}` });
    }

    // *************************************************************************
    // Assembly mutations. Immutable + validated through the
    // optional `assembly` channel; `computeDependsOn` is untouched —
    // assembly adds no feature edges.
    // *************************************************************************

    /**
     * Validate a candidate assembly section against the frozen spec, mirroring
     * assembly schema rule: an absent section — or one with an empty
     * `groundedInstanceId` — is a single-part document and always valid;
     * anything else must satisfy `validateAssemblyDocument` on a synthesized
     * root (grounding explicit, never defaulted).
     */
    private validateAssemblyCandidate(docName: string, assembly: AssemblySection | undefined): DocumentMutationResult {
        if (assembly === undefined || assembly.groundedInstanceId === '') {
            return { success: true };
        }
        const result = validateAssemblyDocument({
            version: 1,
            name: docName,
            instances: assembly.instances,
            connectors: assembly.connectors,
            mates: assembly.mates,
            groundedInstanceId: assembly.groundedInstanceId
        });
        if (!result.valid) {
            return {
                success: false,
                error: result.issues.map((i) => `${i.path || 'assembly'}: ${i.message}`).join('; '),
                issues: result.issues.map((i) => ({ path: `assembly.${i.path}`, message: i.message }))
            };
        }
        return { success: true };
    }

    private commitAssembly(doc: NukeCadDocument, assembly: AssemblySection | undefined, description?: string): DocumentMutationResult {
        const check = this.validateAssemblyCandidate(doc.name, assembly);
        if (!check.success) {
            return check;
        }
        doc.assembly = assembly;
        return this.commit(doc, { description: description ?? 'Change assembly' });
    }

    private withAssemblyClone(): DocumentMutationResult<{ doc: NukeCadDocument; assembly: AssemblySection }> {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const existing = cloneAssemblySection(getAssemblySection(doc));
        const assembly: AssemblySection = existing ?? { instances: [], connectors: [], mates: [], groundedInstanceId: '' };
        return { success: true, value: { doc, assembly } };
    }

    /**
     * Add a part instance. Grounding stays explicit: the new instance is never
     * grounded automatically — call `setGrounded` for the grounding part.
     */
    addInstance(part: string, placement?: InstancePlacement): DocumentMutationResult<string> {
        if (typeof part !== 'string' || part.length === 0) {
            return { success: false, error: 'Instance part must be a non-empty path or embedded part id' };
        }
        const withClone = this.withAssemblyClone();
        if (!withClone.success) {
            return { success: false, error: withClone.error, issues: withClone.issues };
        }
        const { doc, assembly } = withClone.value!;
        const id = uniqueAssemblyId(
            assembly.instances.map((i) => i.id),
            'instance'
        );
        assembly.instances.push({
            id,
            part,
            placement: placement !== undefined ? cloneInstancePlacement(placement) : { position: [0, 0, 0], orientation: [0, 0, 0, 1] }
        });
        const result = this.commitAssembly(doc, assembly, 'Add assembly instance');
        if (!result.success) {
            return { success: false, error: result.error, issues: result.issues };
        }
        return { success: true, value: id };
    }

    /**
     * Append N assembly instances and optionally set grounding in one commit.
     *
     * One atomic batch: requested ids are kept when unique (stable readable
     * ids such as `coil_01_m0`), ids are generated with the same rule as
     * {@link addInstance} when absent, and every placement/scale is validated
     * against the frozen assembly spec even while the section is still
     * ungrounded. The candidate section commits once — one undo entry and one
     * change event — and the assembly section is created when the document has
     * none. `groundedInstanceId` omitted leaves existing grounding untouched;
     * `''` clears it. Returns the instance ids in draft order.
     */
    addAssemblyInstances(instances: readonly AssemblyInstanceDraft[], groundedInstanceId?: string): DocumentMutationResult<string[]> {
        if (!Array.isArray(instances) || instances.length === 0) {
            return { success: false, error: 'Add at least one assembly instance' };
        }
        const withClone = this.withAssemblyClone();
        if (!withClone.success) {
            return { success: false, error: withClone.error, issues: withClone.issues };
        }
        const { doc, assembly } = withClone.value!;
        const ids: string[] = [];
        const taken = new Set(assembly.instances.map((i) => i.id));
        for (const [index, draft] of instances.entries()) {
            if (draft === null || typeof draft !== 'object') {
                return { success: false, error: `Assembly instance ${index + 1} must be an object` };
            }
            if (typeof draft.part !== 'string' || draft.part.length === 0) {
                return { success: false, error: `Assembly instance ${index + 1} must have a non-empty part` };
            }
            let id: string;
            if (draft.id === undefined) {
                id = uniqueAssemblyId([...taken], 'instance');
            } else {
                if (typeof draft.id !== 'string' || draft.id.length === 0) {
                    return { success: false, error: `Assembly instance ${index + 1} id must be a non-empty string` };
                }
                if (taken.has(draft.id)) {
                    return { success: false, error: `Instance id '${draft.id}' is already in use` };
                }
                id = draft.id;
            }
            taken.add(id);
            ids.push(id);
            const instance: AssemblyInstance = {
                id,
                part: draft.part,
                placement:
                    draft.placement !== undefined
                        ? cloneInstancePlacement(draft.placement)
                        : { position: [0, 0, 0], orientation: [0, 0, 0, 1] }
            };
            if (draft.scale !== undefined) {
                instance.scale = Array.isArray(draft.scale) ? ([draft.scale[0], draft.scale[1], draft.scale[2]] as Vec3) : draft.scale;
            }
            assembly.instances.push(instance);
        }
        if (groundedInstanceId !== undefined) {
            const knownIds = new Set(assembly.instances.map((i) => i.id));
            if (groundedInstanceId !== '' && !knownIds.has(groundedInstanceId)) {
                return { success: false, error: `Instance '${groundedInstanceId}' not found` };
            }
            assembly.groundedInstanceId = groundedInstanceId;
        }
        // Validate the appended records even while the section is ungrounded:
        // commitAssembly's single-part shortcut would skip the frozen spec, so
        // check against a synthetic grounding (never written back).
        const check = validateAssemblyDocument({
            version: ASSEMBLY_SCHEMA_VERSION,
            name: doc.name,
            instances: assembly.instances,
            connectors: assembly.connectors,
            mates: assembly.mates,
            groundedInstanceId: assembly.groundedInstanceId || ids[0]
        });
        if (!check.valid) {
            return {
                success: false,
                error: check.issues.map((i) => `${i.path || 'assembly'}: ${i.message}`).join('; '),
                issues: check.issues.map((i) => ({ path: `assembly.${i.path}`, message: i.message }))
            };
        }
        const result = this.commitAssembly(
            doc,
            assembly,
            instances.length === 1 ? 'Add assembly instance' : `Add ${instances.length} assembly instances`
        );
        if (!result.success) {
            return { success: false, error: result.error, issues: result.issues };
        }
        return { success: true, value: ids };
    }

    /**
     * Apply an atomic add/remove/placement assembly edit.
     *
     * The pure `prepareAssemblyEdit` engine validates the complete request and
     * produces the candidate document; this method commits it once, so the
     * batch is one undo entry and one change event. A rejected request leaves
     * the live document and history untouched. Grounding never changes.
     */
    applyAssemblyChanges(request: AssemblyChangeRequest): DocumentMutationResult<{
        readonly instanceIds: readonly string[];
        readonly removedInstanceIds: readonly string[];
        readonly groundedInstanceId: string;
    }> {
        if (request === null || typeof request !== 'object' || !Array.isArray(request.actions)) {
            return { success: false, error: 'Assembly change request must carry an actions array' };
        }
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const prepared = prepareAssemblyEdit(check.value!, request.actions);
        if (!prepared.ok) {
            return { success: false, error: prepared.message };
        }
        const committed = this.commit(prepared.result.afterDocument, { description: 'Change assembly' });
        if (!committed.success) {
            return { success: false, error: committed.error, issues: committed.issues };
        }
        return {
            success: true,
            value: {
                instanceIds: prepared.result.addedInstanceIds,
                removedInstanceIds: prepared.result.removedInstanceIds,
                groundedInstanceId: prepared.result.afterSection.groundedInstanceId
            }
        };
    }

    /**
     * Delete an instance, cascading to its connectors and every mate touching
     * the instance or its connectors. Clears grounding when it named the
     * deleted instance (back to single-part when nothing remains).
     */
    deleteInstance(id: string): DocumentMutationResult {
        const withClone = this.withAssemblyClone();
        if (!withClone.success) {
            return { success: false, error: withClone.error, issues: withClone.issues };
        }
        const { doc, assembly } = withClone.value!;
        if (!assembly.instances.some((i) => i.id === id)) {
            return { success: false, error: `Instance '${id}' not found` };
        }
        const connectorIds = new Set(assembly.connectors.filter((c) => c.instanceId === id).map((c) => c.id));
        assembly.instances = assembly.instances.filter((i) => i.id !== id);
        assembly.connectors = assembly.connectors.filter((c) => c.instanceId !== id);
        assembly.mates = assembly.mates.filter(
            (m) => m.instanceA !== id && m.instanceB !== id && !connectorIds.has(m.connectorA) && !connectorIds.has(m.connectorB)
        );
        if (assembly.groundedInstanceId === id) {
            assembly.groundedInstanceId = '';
        }
        const pruned = assembly.instances.length === 0 ? undefined : assembly;
        return this.commitAssembly(doc, pruned, `Delete assembly instance ${id}`);
    }

    /** Rename an instance, rewriting connector/mate references to preserve them. */
    renameInstance(id: string, newId: string): DocumentMutationResult {
        if (typeof newId !== 'string' || newId.length === 0) {
            return { success: false, error: 'Instance id must be a non-empty string' };
        }
        const withClone = this.withAssemblyClone();
        if (!withClone.success) {
            return { success: false, error: withClone.error, issues: withClone.issues };
        }
        const { doc, assembly } = withClone.value!;
        if (!assembly.instances.some((i) => i.id === id)) {
            return { success: false, error: `Instance '${id}' not found` };
        }
        if (assembly.instances.some((i) => i.id === newId)) {
            return { success: false, error: `Instance id '${newId}' is already in use` };
        }
        for (const instance of assembly.instances) {
            if (instance.id === id) {
                instance.id = newId;
            }
        }
        for (const connector of assembly.connectors) {
            if (connector.instanceId === id) {
                connector.instanceId = newId;
            }
        }
        for (const mate of assembly.mates) {
            if (mate.instanceA === id) {
                mate.instanceA = newId;
            }
            if (mate.instanceB === id) {
                mate.instanceB = newId;
            }
        }
        if (assembly.groundedInstanceId === id) {
            assembly.groundedInstanceId = newId;
        }
        return this.commitAssembly(doc, assembly, `Rename assembly instance ${id}`);
    }

    /** Add a mate connector frame on an instance (axes orthonormalized-or-error). */
    addConnector(instanceId: string, origin: Vec3, xAxis: Vec3, yAxis: Vec3): DocumentMutationResult<string> {
        const withClone = this.withAssemblyClone();
        if (!withClone.success) {
            return { success: false, error: withClone.error, issues: withClone.issues };
        }
        const { doc, assembly } = withClone.value!;
        if (!assembly.instances.some((i) => i.id === instanceId)) {
            return { success: false, error: `Instance '${instanceId}' not found` };
        }
        try {
            orthonormalizeConnectorAxes({ xAxis, yAxis });
        } catch (error) {
            return { success: false, error: error instanceof Error ? error.message : 'Degenerate connector axes' };
        }
        const id = uniqueAssemblyId(
            assembly.connectors.map((c) => c.id),
            'connector'
        );
        assembly.connectors.push({
            id,
            instanceId,
            origin: [origin[0], origin[1], origin[2]],
            xAxis: [xAxis[0], xAxis[1], xAxis[2]],
            yAxis: [yAxis[0], yAxis[1], yAxis[2]]
        });
        const result = this.commitAssembly(doc, assembly, 'Add connector');
        if (!result.success) {
            return { success: false, error: result.error, issues: result.issues };
        }
        return { success: true, value: id };
    }

    /** Delete a connector, cascading to mates that use it. */
    deleteConnector(id: string): DocumentMutationResult {
        const withClone = this.withAssemblyClone();
        if (!withClone.success) {
            return { success: false, error: withClone.error, issues: withClone.issues };
        }
        const { doc, assembly } = withClone.value!;
        if (!assembly.connectors.some((c) => c.id === id)) {
            return { success: false, error: `Connector '${id}' not found` };
        }
        assembly.connectors = assembly.connectors.filter((c) => c.id !== id);
        assembly.mates = assembly.mates.filter((m) => m.connectorA !== id && m.connectorB !== id);
        return this.commitAssembly(doc, assembly, 'Delete connector');
    }

    /** Add a mate between exactly one pair of instances via their connectors. */
    addMate(type: MateType, instanceA: string, connectorA: string, instanceB: string, connectorB: string): DocumentMutationResult<string> {
        if (!MATE_TYPES.includes(type)) {
            return { success: false, error: `Mate type must be one of ${MATE_TYPES.join(', ')}` };
        }
        const withClone = this.withAssemblyClone();
        if (!withClone.success) {
            return { success: false, error: withClone.error, issues: withClone.issues };
        }
        const { doc, assembly } = withClone.value!;
        const id = uniqueAssemblyId(
            assembly.mates.map((m) => m.id),
            'mate'
        );
        assembly.mates.push({ id, type, instanceA, connectorA, instanceB, connectorB });
        const result = this.commitAssembly(doc, assembly, 'Add mate');
        if (!result.success) {
            return { success: false, error: result.error, issues: result.issues };
        }
        return { success: true, value: id };
    }

    /** Delete a mate by id. */
    deleteMate(id: string): DocumentMutationResult {
        const withClone = this.withAssemblyClone();
        if (!withClone.success) {
            return { success: false, error: withClone.error, issues: withClone.issues };
        }
        const { doc, assembly } = withClone.value!;
        if (!assembly.mates.some((m) => m.id === id)) {
            return { success: false, error: `Mate '${id}' not found` };
        }
        assembly.mates = assembly.mates.filter((m) => m.id !== id);
        return this.commitAssembly(doc, assembly, 'Delete mate');
    }

    /**
     * Name the single grounded instance (explicit only — never defaulted).
     * Pass `''` to clear grounding back to a single-part document.
     */
    setGrounded(instanceId: string): DocumentMutationResult {
        const withClone = this.withAssemblyClone();
        if (!withClone.success) {
            return { success: false, error: withClone.error, issues: withClone.issues };
        }
        const { doc, assembly } = withClone.value!;
        if (instanceId !== '' && !assembly.instances.some((i) => i.id === instanceId)) {
            return { success: false, error: `Instance '${instanceId}' not found` };
        }
        assembly.groundedInstanceId = instanceId;
        const pruned = assembly.instances.length === 0 && instanceId === '' ? undefined : assembly;
        return this.commitAssembly(doc, pruned, instanceId === '' ? 'Clear grounded instance' : `Ground assembly instance ${instanceId}`);
    }

    /** Set the selected curve id. */
    selectCurve(id: string | undefined): void {
        this.state = {
            ...this.state,
            selection: { ...this.state.selection, selectedCurveId: id }
        };
        this.emitChange();
    }

    /**
     * Add a datum plane to the document.
     *
     * Face datums that reference the same face fingerprint and offset are reused
     * so repeated sketch-on-face operations do not multiply datums. Other datum
     * kinds always create a new datum.
     *
     * New-kind datums carry their validated payload in ``extra``: `threePoint`
     * needs exactly 3 points, `midplane` exactly 2 faces, `line2Point` exactly
     * 2 points. Only presence is checked here; deep validation (collinearity,
     * distinctness, planarity) stays with commit-time schema validation.
     */
    addDatum(
        kind: DatumKind,
        offset?: number,
        reference?: TopologyRef,
        extra?: { points?: readonly CurvePoint[]; faces?: TopologyRef[] }
    ): DocumentMutationResult<string> {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        if (kind === 'face' && reference === undefined) {
            return { success: false, error: 'Face datum requires a topology reference' };
        }
        if (kind === 'threePoint' && (extra?.points === undefined || extra.points.length !== 3)) {
            return { success: false, error: 'threePoint datum requires exactly 3 points' };
        }
        if (kind === 'midplane' && (extra?.faces === undefined || extra.faces.length !== 2)) {
            return { success: false, error: 'midplane datum requires exactly 2 face references' };
        }
        if (kind === 'line2Point' && (extra?.points === undefined || extra.points.length !== 2)) {
            return { success: false, error: 'line2Point datum requires exactly 2 points' };
        }
        const doc = cloneDocument(check.value!);
        if (kind === 'face' && reference !== undefined) {
            const existing = doc.datums.find(
                (d) =>
                    d.kind === 'face' &&
                    d.reference !== undefined &&
                    d.reference.featureId === reference.featureId &&
                    d.reference.kind === reference.kind &&
                    fingerprintsEqual(d.reference.fingerprint, reference.fingerprint) &&
                    (d.offset ?? 0) === (offset ?? 0)
            );
            if (existing !== undefined) {
                return { success: true, value: existing.id };
            }
        }
        const id = createDatumId();
        doc.datums.push({
            id,
            kind,
            name: `${kind} Datum`,
            offset,
            reference,
            ...(extra?.points !== undefined ? { points: extra.points.map((p) => [p[0], p[1], p[2]] as CurvePoint) } : {}),
            ...(extra?.faces !== undefined ? { faces: extra.faces.map((f) => cloneTopologyRef(f)) } : {})
        });
        const result = this.commit(doc, { description: `Add ${kind} datum` });
        if (!result.success) {
            return { success: false, error: result.error, issues: result.issues };
        }
        return { success: true, value: id };
    }

    /** Set the selected sketch id. */
    selectSketch(id: string | undefined): void {
        this.state = {
            ...this.state,
            selection: { ...this.state.selection, selectedSketchId: id }
        };
        this.emitChange();
    }

    /** Set the selected feature id. */
    selectFeature(id: string | undefined): void {
        this.state = {
            ...this.state,
            selection: { ...this.state.selection, selectedFeatureId: id }
        };
        this.emitChange();
    }

    /** Set the selected body id. */
    selectBody(id: string | undefined): void {
        this.state = {
            ...this.state,
            selection: { ...this.state.selection, selectedBodyId: id }
        };
        this.emitChange();
    }

    /** Clear sketch, feature, and body selection. */
    clearSelection(): void {
        this.state = { ...this.state, selection: {} };
        this.emitChange();
    }

    /**
     * Update per-feature build results from a document rebuild.
     *
     * This is not a user mutation and does not affect the dirty flag.
     */
    setFeatureResults(results: FeatureResult[]): void {
        const map = new Map<string, FeatureResult>();
        for (const result of results) {
            map.set(result.featureId, result);
        }
        this.state = { ...this.state, featureResults: map };
        this.emitChange();
    }

    /**
     * Update projected construction primitives per sketch from a document rebuild.
     *
     * This is not a user mutation and does not affect the dirty flag.
     */
    setProjectedPrimitives(projected: Record<string, Record<string, unknown>[]> | undefined): void {
        const map = new Map<string, Record<string, unknown>[]>();
        if (projected !== undefined) {
            for (const [sketchId, primitives] of Object.entries(projected)) {
                map.set(
                    sketchId,
                    primitives.map((p) => ({ ...p }))
                );
            }
        }
        this.state = { ...this.state, projectedPrimitives: map };
        this.emitChange();
    }

    /** Projected construction primitives per sketch from the last document build. */
    getProjectedPrimitives(): ReadonlyMap<string, Record<string, unknown>[]> {
        return this.state.projectedPrimitives;
    }

    /**
     * Drop cached projections for one sketch after its external refs change.
     *
     * Projections are build output, not document state; keeping them after the
     * refs move would leave stale construction geometry on screen until the
     * next rebuild. Returns true when the map changed.
     */
    private dropSketchProjections(sketchId: string): boolean {
        if (!this.state.projectedPrimitives.has(sketchId)) {
            return false;
        }
        const projectedPrimitives = new Map(this.state.projectedPrimitives);
        projectedPrimitives.delete(sketchId);
        this.state = { ...this.state, projectedPrimitives };
        return true;
    }

    /**
     * Update per-reference resolution status from a document rebuild.
     *
     * This is not a user mutation and does not affect the dirty flag.
     */
    setReferenceResults(results: ReferenceResolutionResult[]): void {
        this.state = { ...this.state, referenceResults: results };
        this.emitChange();
    }

    /** Per-reference resolution status from the last document build. */
    getReferenceResults(): readonly ReferenceResolutionResult[] {
        return this.state.referenceResults;
    }

    /** Add an external reference to a sketch. */
    addExternalRef(sketchId: string, ref: TopologyRef): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const sketch = doc.sketches.find((s) => s.id === sketchId);
        if (sketch === undefined) {
            return { success: false, error: `Sketch '${sketchId}' not found` };
        }
        sketch.externalRefs = [...(sketch.externalRefs ?? []), cloneTopologyRef(ref)];
        const result = this.commit(doc, { description: `Add external reference to sketch ${sketch.name}` });
        if (result.success && this.dropSketchProjections(sketchId)) {
            this.emitChange();
        }
        return result;
    }

    /**
     * Mirror an in-progress sketch's restored external refs into the document.
     *
     * Session undo/redo owns the edit until Finish; this keeps the document's
     * copy (and therefore the next projection rebuild) in step without adding a
     * second document-history entry for a session-local action. The sketch's
     * external-ref add/remove already recorded the document mutation.
     */
    syncSketchExternalRefsForEdit(sketchId: string, refs: readonly TopologyRef[]): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const sketch = doc.sketches.find((s) => s.id === sketchId);
        if (sketch === undefined) {
            return { success: false, error: `Sketch '${sketchId}' not found` };
        }
        const next = refs.map((ref) => cloneTopologyRef(ref));
        if (JSON.stringify(sketch.externalRefs ?? []) === JSON.stringify(next)) {
            return { success: true };
        }
        if (next.length === 0) {
            delete sketch.externalRefs;
        } else {
            sketch.externalRefs = next;
        }
        this.state = { ...this.state, document: doc, dirty: true };
        this.dropSketchProjections(sketchId);
        this.emitChange();
        return { success: true };
    }

    /** Remove an external reference from a sketch by index. */
    removeExternalRef(sketchId: string, index: number): DocumentMutationResult {
        const check = this.requireDocument();
        if (!check.success) {
            return { success: false, error: check.error, issues: check.issues };
        }
        const doc = cloneDocument(check.value!);
        const sketch = doc.sketches.find((s) => s.id === sketchId);
        if (sketch === undefined) {
            return { success: false, error: `Sketch '${sketchId}' not found` };
        }
        const refs = sketch.externalRefs ?? [];
        if (index < 0 || index >= refs.length) {
            return { success: false, error: `Invalid external reference index ${index}` };
        }
        sketch.externalRefs = refs.filter((_, i) => i !== index);
        if (sketch.externalRefs.length === 0) {
            delete sketch.externalRefs;
        }
        const result = this.commit(doc, { description: `Remove external reference from sketch ${sketch.name}` });
        if (result.success && this.dropSketchProjections(sketchId)) {
            this.emitChange();
        }
        return result;
    }

    private requireDocument(): DocumentMutationResult<NukeCadDocument> {
        if (this.state.document === undefined) {
            return { success: false, error: 'No active document' };
        }
        return { success: true, value: this.state.document };
    }

    private commit(
        doc: NukeCadDocument,
        options?: {
            clearSelection?: { selectedSketchId?: string; selectedFeatureId?: string; selectedBodyId?: string; selectedCurveId?: string };
            selectFeature?: string;
            selectBody?: string;
            selectCurve?: string;
            /** Drawing-sheet mutation: bump `drawingVersion` so the widget triggers `buildDrawing`. */
            markDrawing?: boolean;
            /**
             * User-facing action name recorded for the next undo/redo
             * (e.g. `Create Pad`, `Delete Pad A and 2 dependents`). Captured
             * at the successful commit boundary from the operation's own
             * names — never derived from a document diff, and carrying no
             * paths or raw expression text. Falls back to
             * {@link DEFAULT_HISTORY_DESCRIPTION}.
             */
            description?: string;
        }
    ): DocumentMutationResult {
        const validation = validateNukeCadDocument(doc);
        if (!validation.valid) {
            return { success: false, error: formatIssues(validation.issues), issues: validation.issues };
        }
        // Record the pre-mutation snapshot for undo (failed validations above
        // never touch history) and drop any redo future: a new committed
        // mutation invalidates it. Depth capped at DOCUMENT_HISTORY_DEPTH.
        if (this.state.document !== undefined) {
            this.undoStack.push({
                document: cloneDocument(this.state.document),
                drawingVersion: this.state.drawingVersion,
                description: normalizeHistoryDescription(options?.description)
            });
            if (this.undoStack.length > DOCUMENT_HISTORY_DEPTH) {
                this.undoStack.splice(0, this.undoStack.length - DOCUMENT_HISTORY_DEPTH);
            }
        }
        this.redoStack = [];
        let selection = this.state.selection;
        if (
            options?.clearSelection?.selectedSketchId !== undefined &&
            selection.selectedSketchId === options.clearSelection.selectedSketchId
        ) {
            selection = { ...selection, selectedSketchId: undefined };
        }
        if (
            options?.clearSelection?.selectedFeatureId !== undefined &&
            selection.selectedFeatureId === options.clearSelection.selectedFeatureId
        ) {
            selection = { ...selection, selectedFeatureId: undefined };
        }
        if (options?.clearSelection?.selectedBodyId !== undefined && selection.selectedBodyId === options.clearSelection.selectedBodyId) {
            selection = { ...selection, selectedBodyId: undefined };
        }
        if (
            options?.clearSelection?.selectedCurveId !== undefined &&
            selection.selectedCurveId === options.clearSelection.selectedCurveId
        ) {
            selection = { ...selection, selectedCurveId: undefined };
        }
        if (options?.selectFeature !== undefined) {
            selection = { ...selection, selectedFeatureId: options.selectFeature };
        }
        if (options?.selectBody !== undefined) {
            selection = { ...selection, selectedBodyId: options.selectBody };
        }
        if (options?.selectCurve !== undefined) {
            selection = { ...selection, selectedCurveId: options.selectCurve };
        }
        const drawingVersion = this.state.drawingVersion + (options?.markDrawing === true ? 1 : 0);
        this.state = {
            ...this.state,
            document: doc,
            dirty: true,
            selection,
            drawingVersion,
            revision: this.state.revision + 1
        };
        this.emitChange();
        return { success: true };
    }
}

/** Point counts per saved-measurement kind, mirrored from the schema validator for early errors. */
const MEASUREMENT_POINT_COUNTS: Record<SavedMeasurementKind, number> = {
    distance: 2,
    angle: 3,
    radius: 2
};

function uniqueAssemblyId(existing: readonly string[], prefix: string): string {
    const taken = new Set(existing);
    let index = existing.length + 1;
    let id = `${prefix}-${index}`;
    while (taken.has(id)) {
        index++;
        id = `${prefix}-${index}`;
    }
    return id;
}

function uniqueBodyId(doc: NukeCadDocument): string {
    let index = doc.bodies.length + 1;
    let id: string;
    const existing = new Set(doc.bodies.map((b) => b.id));
    do {
        id = `body-${index++}`;
    } while (existing.has(id));
    return id;
}

/**
 * Return a new feature id unique within the document.
 *
 * The session counter behind {@link createFeatureId} restarts every IDE
 * session, so ids it mints collide with features saved by earlier sessions.
 * Always prefer this for document features.
 */
export function uniqueFeatureId(doc: NukeCadDocument): string {
    let index = doc.features.length + 1;
    let id: string;
    const existing = new Set(doc.features.map((f) => f.id));
    do {
        id = `feature-${index++}`;
    } while (existing.has(id));
    return id;
}

/**
 * Return a new unique id for a datum plane.
 *
 * The prefix is chosen so the id is stable enough for tests while remaining
 * unique across the application session.
 */
export function createDatumId(): string {
    return nextId('datum');
}

/**
 * Return a new unique id for a sketch.
 *
 * Callers may override the generated id; this helper is provided for
 * convenience in UI code.
 */
export function createSketchId(): string {
    return nextId('sketch');
}

/**
 * Return a new unique id for a feature.
 *
 * Callers may override the generated id; this helper is provided for
 * convenience in UI code.
 */
export function createFeatureId(): string {
    return nextId('feature');
}

/**
 * Return a new unique id for a body.
 *
 * Callers may override the generated id; this helper is provided for
 * convenience in UI code.
 */
export function createBodyId(): string {
    return nextId('body');
}

/**
 * Return a new unique id for a curve.
 *
 * Callers may override the generated id; this helper is provided for
 * convenience in UI code.
 */
export function createCurveId(): string {
    return nextId('curve');
}

/**
 * Return a new unique id for a drawing sheet.
 *
 * Callers may override the generated id; this helper is provided for
 * convenience in UI code.
 */
export function createSheetId(): string {
    return nextId('sheet');
}

/**
 * Return a new unique id for a drawing view.
 *
 * Callers may override the generated id; this helper is provided for
 * convenience in UI code.
 */
export function createViewId(): string {
    return nextId('view');
}

/**
 * Return a new unique id for a drawing dimension.
 *
 * Callers may override the generated id; this helper is provided for
 * convenience in UI code.
 */
export function createDimensionId(): string {
    return nextId('dimension');
}

/**
 * Return a new unique id for a saved (pinned) measurement.
 *
 * Callers may override the generated id; this helper is provided for
 * convenience in UI code.
 */
export function createMeasurementId(): string {
    return nextId('measurement');
}

/**
 * Return a new unique id for a saved named view.
 *
 * Callers may override the generated id; this helper is provided for
 * convenience in UI code. The `named-view` prefix keeps ids distinct from
 * drawing view ids (`createViewId`, prefix `view`).
 */
export function createNamedViewId(): string {
    return nextId('named-view');
}

/**
 * Compute the implicit dependency for a new feature.
 *
 * In v2 each body has its own accumulator. This helper finds the most recent
 * non-suppressed solid-producing feature in the existing tree that targets the
 * same body, or undefined when the body has no prior solid features.
 */
export function computeDependsOn(type: FeatureDef['type'], bodyId: string, features: readonly FeatureDef[]): string | undefined {
    const solidFeatures: FeatureDef['type'][] = [
        'pad',
        'pocket',
        'revolve',
        'groove',
        'sweep',
        'pipe',
        'loft',
        'helicalSweep',
        'coilSweep',
        'fillet',
        'chamfer',
        'draft',
        'shell',
        'mirror',
        'linearPattern',
        'circularPattern',
        'lattice',
        'hole',
        'primitive',
        'multiTransform',
        'translate',
        'booleanFuse',
        'booleanCut',
        'booleanCommon',
        'import'
    ];
    if (!solidFeatures.includes(type)) {
        return undefined;
    }
    for (let i = features.length - 1; i >= 0; i--) {
        const feature = features[i];
        if (!feature.suppressed && solidFeatures.includes(feature.type) && feature.body === bodyId) {
            return feature.id;
        }
    }
    return undefined;
}

// *****************************************************************************
// Result-cache orchestration (TS side).
//
// Two self-consistent key systems, never compared across the language
// boundary (their number grammars differ): this region's keys back the
// in-session memory cache only, while ``python/doc_cache.py`` keys the zip
// sidecar. This region owns the TS-side pure logic: content-key computation
// for the open fast path, dirty-plan computation for partial rebuilds, the
// untitled memory-backed cache, and the rebuild lifecycle tracker. The
// widget (``cad-viewport-widget.tsx``) orchestrates these against the
// ``buildFeaturesPartial`` RPC; it never touches blobs.
// *****************************************************************************

/**
 * Builder-semantics version baked into every content key.
 *
 * MUST match ``BUILDER_VERSION`` in ``python/doc_cache.py``: any change
 * to builder semantics — or to the canonicalization below — bumps both, which
 * loudly invalidates every stored key (hash mismatch → full rebuild).
 */
export const RESULT_CACHE_BUILDER_VERSION = 2;

/** Version input used when the OCP version is not known (pure key checks). */
export const RESULT_CACHE_OCP_UNKNOWN = 'unknown';

/** Versions folded into every content key. */
export interface ResultCacheVersions {
    readonly builderVersion: number;
    readonly ocpVersion: string;
}

/**
 * Format a finite number for canonical JSON.
 *
 * Self-consistent by design (see the key-system split below): these keys
 * back the in-session memory cache only and are never compared against the
 * Python sidecar keys, so no cross-language grammar audit is required —
 * stability across sessions of the same frontend is what matters.
 * - non-finite (NaN/Infinity) throws — such values never enter a key;
 * - ``-0`` normalizes to ``0.0``;
 * - integral values with ``abs < 1e21`` serialize as ``<int>.0`` regardless of
 *   JSON int/float origin (Python MUST normalize ints the same way, since TS
 *   cannot distinguish ``10`` from ``10.0`` after parsing);
 * - everything else serializes in exponential form with exactly 17 significant
 *   digits (``toExponential(16)``, injective over doubles), mantissa trailing
 *   zeros stripped, exponent sign always present with no leading zeros
 *   (``2.5``, ``5e-1``, ``1e+21`` — the exponent is omitted when zero).
 *   Python mirror: ``format(v, '.16e')`` + the same trims.
 */
export function formatCanonicalNumber(value: number): string {
    if (!Number.isFinite(value)) {
        throw new Error(`Cannot canonicalize non-finite number ${value}`);
    }
    if (value === 0) {
        return '0.0';
    }
    if (Number.isInteger(value) && Math.abs(value) < 1e21) {
        return `${value}.0`;
    }
    const text = value.toExponential(16);
    const match = /^([+-]?)(\d)\.(\d+)e([+-]?\d+)$/.exec(text);
    if (match === null) {
        throw new Error(`Cannot canonicalize number ${value}`);
    }
    const [, sign, digit, fraction, exponent] = match;
    const trimmedFraction = fraction.replace(/0+$/, '');
    const mantissa = trimmedFraction.length > 0 ? `${sign}${digit}.${trimmedFraction}` : `${sign}${digit}`;
    const exponentNumber = parseInt(exponent, 10);
    if (exponentNumber === 0) {
        return mantissa;
    }
    return `${mantissa}e${exponentNumber < 0 ? '-' : '+'}${Math.abs(exponentNumber)}`;
}

/**
 * Deterministic JSON serialization for content keys.
 *
 * Grammar: objects emit keys sorted by UTF-16 code-unit order with no
 * whitespace; arrays keep document order; strings use ``JSON.stringify``
 * quoting; booleans/null are literal; numbers use
 * {@link formatCanonicalNumber}; ``undefined`` object properties are omitted
 * and ``undefined`` array items become ``null`` (JSON semantics).
 */
export function canonicalJson(value: unknown): string {
    if (value === null) {
        return 'null';
    }
    if (value === undefined) {
        throw new Error('Cannot canonicalize undefined');
    }
    if (typeof value === 'number') {
        return formatCanonicalNumber(value);
    }
    if (typeof value === 'string') {
        return JSON.stringify(value);
    }
    if (typeof value === 'boolean') {
        return value ? 'true' : 'false';
    }
    if (Array.isArray(value)) {
        return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
    }
    if (typeof value === 'object') {
        const entries = Object.entries(value as Record<string, unknown>)
            .filter(([, item]) => item !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
    }
    throw new Error(`Cannot canonicalize value of type ${typeof value}`);
}

const SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be,
    0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa,
    0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85,
    0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
    0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f,
    0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];

function sha256Rotr(value: number, bits: number): number {
    return (value >>> bits) | (value << (32 - bits));
}

/**
 * SHA-256 hex digest over the UTF-8 encoding of ``text``.
 *
 * Pure TypeScript (no Node/browser crypto dependency) so the open fast path
 * runs identically in every host; byte-identical to
 * ``hashlib.sha256(text.encode('utf-8')).hexdigest()`` (cross-checked in
 * tests against ``node:crypto``).
 */
export function sha256Hex(text: string): string {
    const data = new TextEncoder().encode(text);
    let paddedLength = data.length + 1 + 8;
    while (paddedLength % 64 !== 0) {
        paddedLength++;
    }
    const padded = new Uint8Array(paddedLength);
    padded.set(data);
    padded[data.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(paddedLength - 8, Math.floor(data.length / 0x20000000));
    view.setUint32(paddedLength - 4, (data.length << 3) >>> 0);

    const state = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const schedule = new Array<number>(64);
    for (let offset = 0; offset < paddedLength; offset += 64) {
        for (let t = 0; t < 16; t++) {
            schedule[t] = view.getUint32(offset + t * 4);
        }
        for (let t = 16; t < 64; t++) {
            const s0 = sha256Rotr(schedule[t - 15], 7) ^ sha256Rotr(schedule[t - 15], 18) ^ (schedule[t - 15] >>> 3);
            const s1 = sha256Rotr(schedule[t - 2], 17) ^ sha256Rotr(schedule[t - 2], 19) ^ (schedule[t - 2] >>> 10);
            schedule[t] = (schedule[t - 16] + s0 + schedule[t - 7] + s1) | 0;
        }
        let [a, b, c, d, e, f, g, h] = state;
        for (let t = 0; t < 64; t++) {
            const s1 = sha256Rotr(e, 6) ^ sha256Rotr(e, 11) ^ sha256Rotr(e, 25);
            const ch = (e & f) ^ (~e & g);
            const t1 = (h + s1 + ch + SHA256_K[t] + schedule[t]) | 0;
            const s0 = sha256Rotr(a, 2) ^ sha256Rotr(a, 13) ^ sha256Rotr(a, 22);
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const t2 = (s0 + maj) | 0;
            h = g;
            g = f;
            f = e;
            e = (d + t1) | 0;
            d = c;
            c = b;
            b = a;
            a = (t1 + t2) | 0;
        }
        state[0] = (state[0] + a) | 0;
        state[1] = (state[1] + b) | 0;
        state[2] = (state[2] + c) | 0;
        state[3] = (state[3] + d) | 0;
        state[4] = (state[4] + e) | 0;
        state[5] = (state[5] + f) | 0;
        state[6] = (state[6] + g) | 0;
        state[7] = (state[7] + h) | 0;
    }
    return state.map((word) => `00000000${(word >>> 0).toString(16)}`.slice(-8)).join('');
}

/** Node id prefixes for the key table (sketches and curves are cache nodes too). */
export type ResultCacheNodeKind = 'sketch' | 'curve' | 'feature';

function cacheNodeId(kind: ResultCacheNodeKind, id: string): string {
    return `${kind}:${id}`;
}

/** Per-node content keys for a document, keyed by ``<kind>:<id>``. */
export interface ResultCacheKeyTable {
    readonly keys: Record<string, string>;
}

function sortByStringId(items: readonly Record<string, unknown>[]): Record<string, unknown>[] {
    return [...items].sort((a, b) => {
        const aId = typeof a.id === 'string' ? a.id : '';
        const bId = typeof b.id === 'string' ? b.id : '';
        return aId < bId ? -1 : aId > bId ? 1 : 0;
    });
}

function datumSnapshot(doc: NukeCadDocument, datumId: string): Record<string, unknown> {
    const datum: DatumPlane | undefined = doc.datums.find((d) => d.id === datumId);
    if (datum === undefined) {
        throw new Error(`Cannot key sketch: unknown datum '${datumId}'`);
    }
    return {
        kind: datum.kind,
        offset: datum.offset,
        reference: datum.reference,
        points: datum.points,
        faces: datum.faces
    };
}

/**
 * Compute per-node content keys for a document, purely from the doc JSON (no
 * OCP, no backend call).
 *
 * Recipe: ``sketch:<id>`` keys hash the
 * sketch primitive snapshot + datum snapshot + external refs; ``curve:<id>``
 * keys hash source + samples; ``feature:<id>`` keys hash canonical params
 * JSON + consumed-sketch keys + referenced-curve keys + upstream feature keys
 * + versions. Upstream edges are explicit ``dependsOn`` plus pattern/mirror
 * ``source``/``first``/``second`` refs (resolved recursively in any document
 * order, cycles rejected). Document-level ``parameters`` are intentionally
 * NOT key inputs: the backend builds from solved primitives and stored curve
 * samples and never reads the parameter table at build time, so parameters
 * cannot stale a key (verified: no ``parameters`` read in
 * ``feature_builder.py``/``sketch_builder.py``/``curve_builder.py``).
 *
 * Throws on structural problems (unknown datum/sketch/curve/dependency,
 * dependency cycle); callers treat that as a cache miss → full build.
 */
export function computeResultCacheKeys(doc: NukeCadDocument, versions: ResultCacheVersions): ResultCacheKeyTable {
    const sketches = new Map(doc.sketches.map((s) => [s.id, s]));
    const curves = new Map(doc.curves.map((c) => [c.id, c]));
    const features = new Map(doc.features.map((f) => [f.id, f]));
    // Document order affects accumulation and boolean tips, so a pure
    // reorder must miss rather than serve pre-reorder geometry.
    const order = new Map(doc.features.map((f, index) => [f.id, index] as const));
    const keys: Record<string, string> = {};

    for (const sketch of doc.sketches) {
        // `parameters` rides along even though solved coordinates usually
        // embed value edits already: a value-only change with no re-solve
        // must still miss rather than serve a stale tessellation.
        const input = {
            primitives: sortByStringId(sketch.primitives),
            constraints: sortByStringId(sketch.constraints),
            datum: datumSnapshot(doc, sketch.datumId),
            externalRefs: sketch.externalRefs ?? [],
            parameters: sketch.parameters ?? {},
            versions
        };
        keys[cacheNodeId('sketch', sketch.id)] = sha256Hex(canonicalJson(input));
    }

    for (const curve of doc.curves) {
        const input = { source: curve.source, samples: curve.samples, versions };
        keys[cacheNodeId('curve', curve.id)] = sha256Hex(canonicalJson(input));
    }

    const visiting = new Set<string>();
    const featureKey = (id: string): string => {
        const cached = keys[cacheNodeId('feature', id)];
        if (cached !== undefined) {
            return cached;
        }
        const feature = features.get(id);
        if (feature === undefined) {
            throw new Error(`Cannot key feature: unknown dependency '${id}'`);
        }
        if (visiting.has(id)) {
            throw new Error(`Cannot key feature: dependency cycle at '${id}'`);
        }
        visiting.add(id);
        try {
            const sketchIds = new Set<string>();
            if (feature.sketchId !== undefined) {
                sketchIds.add(feature.sketchId);
            }
            for (const sectionId of getSectionSketchIds(feature)) {
                sketchIds.add(sectionId);
            }
            const sketchEntries: [string, string][] = [...sketchIds].sort().map((sketchId) => {
                if (!sketches.has(sketchId)) {
                    throw new Error(`Cannot key feature '${id}': unknown sketch '${sketchId}'`);
                }
                return [sketchId, keys[cacheNodeId('sketch', sketchId)]];
            });
            const curveEntries: [string, string][] = [];
            const pathCurveId = (feature.params as Record<string, unknown>).pathCurveId;
            if (typeof pathCurveId === 'string' && pathCurveId.length > 0) {
                if (!curves.has(pathCurveId)) {
                    throw new Error(`Cannot key feature '${id}': unknown curve '${pathCurveId}'`);
                }
                curveEntries.push([pathCurveId, keys[cacheNodeId('curve', pathCurveId)]]);
            }
            const upstreamIds = new Set<string>(feature.dependsOn);
            for (const source of getPatternSourceIds(feature)) {
                upstreamIds.add(source);
            }
            const upstreamEntries: [string, string][] = [...upstreamIds].sort().map((depId) => [depId, featureKey(depId)]);
            const input = {
                type: feature.type,
                body: feature.body,
                order: order.get(id),
                params: feature.params,
                sketches: sketchEntries,
                curves: curveEntries,
                upstream: upstreamEntries,
                versions
            };
            const key = sha256Hex(canonicalJson(input));
            keys[cacheNodeId('feature', id)] = key;
            return key;
        } finally {
            visiting.delete(id);
        }
    };
    for (const feature of doc.features) {
        featureKey(feature.id);
    }
    return { keys };
}

/** Cached tessellation + key record backing one open document. */
export interface CachedDocumentResult {
    /** Per-node content keys at the time the tessellation was produced. */
    readonly keys: Record<string, string>;
    /** Builder version the keys were computed with. */
    readonly builderVersion: number;
    /** OCP version the keys were computed with. */
    readonly ocpVersion: string;
    /** Document schema version the keys were computed with. */
    readonly schemaVersion: number;
    /** Raw ``.tess.json`` text for immediate render on a fast-path hit. */
    readonly tessText: string;
}

/**
 * Memory-backed result cache with the zip-manifest interface (no zip).
 *
 * Untitled documents (no URI, no sidecar) use this directly; saved documents
 * use it as the in-session fast path in front of the Python-managed zip. Key
 * with {@link cacheKeyForDocument}.
 */
export class MemoryResultCache {
    private readonly entries = new Map<string, CachedDocumentResult>();

    get(key: string): CachedDocumentResult | undefined {
        return this.entries.get(key);
    }

    set(key: string, record: CachedDocumentResult): void {
        this.entries.set(key, record);
    }

    delete(key: string): boolean {
        return this.entries.delete(key);
    }

    clear(): void {
        this.entries.clear();
    }

    get size(): number {
        return this.entries.size;
    }
}

/**
 * Cache key for one open document: the backing URI when saved, otherwise a
 * name-scoped untitled slot (the store holds a single active document, so one
 * slot per name is unambiguous within a session).
 */
export function cacheKeyForDocument(uri: string | undefined, docName: string): string {
    return uri ?? `untitled:${docName}`;
}

/** Outcome of the open fast-path hash check. */
export interface OpenFastPathCheck {
    readonly hit: boolean;
    readonly reason: string;
}

/**
 * Open fast-path hash check, purely from the doc JSON (no OCP, no backend).
 *
 * Recomputes content keys with the record's own OCP version and compares them
 * against the stored keys: full hit → the caller renders ``record.tessText``
 * with zero backend spawn; any mismatch → full build (the safe default).
 * Version gates: schema or builder mismatch is an immediate miss. OCP-upgrade
 * staleness cannot be detected here (the current OCP version is only known to
 * the backend); the backend re-verifies keys with the true OCP version on the
 * next build and misses to a full rebuild there.
 */
export function checkOpenFastPath(doc: NukeCadDocument, record: CachedDocumentResult | undefined): OpenFastPathCheck {
    if (record === undefined) {
        return { hit: false, reason: 'no-cache-entry' };
    }
    if (record.schemaVersion !== NUKE_CAD_SCHEMA_VERSION) {
        return { hit: false, reason: 'schema-mismatch' };
    }
    if (record.builderVersion !== RESULT_CACHE_BUILDER_VERSION) {
        return { hit: false, reason: 'builder-mismatch' };
    }
    let current: ResultCacheKeyTable;
    try {
        current = computeResultCacheKeys(doc, { builderVersion: record.builderVersion, ocpVersion: record.ocpVersion });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { hit: false, reason: `key-error: ${message}` };
    }
    const currentIds = Object.keys(current.keys).sort();
    const storedIds = Object.keys(record.keys).sort();
    if (currentIds.length !== storedIds.length || currentIds.some((id, index) => id !== storedIds[index])) {
        return { hit: false, reason: 'node-set-mismatch' };
    }
    for (const id of currentIds) {
        if (current.keys[id] !== record.keys[id]) {
            return { hit: false, reason: `key-mismatch: ${id}` };
        }
    }
    return { hit: true, reason: 'hit' };
}

/** Minimal dirty-closure plan: ordered feature ids plus stale dependents. */
export interface DirtyRebuildPlan {
    /** Feature ids in topological build order (the partial-RPC payload). */
    readonly featureIds: string[];
    /** Non-suppressed features depending on suppressed ones (kept last-good). */
    readonly stale: string[];
}

/**
 * Compute the minimal rebuild plan for edited features via the existing
 * ``FeatureGraph.markDirty`` + ``recomputePlan`` (dependents included,
 * suppressed features omitted with dependents marked stale).
 *
 * Throws on unknown dirty ids or an inconsistent graph; callers treat that as
 * "plan unavailable" → full build.
 */
export function planDirtyRebuild(doc: NukeCadDocument, dirtyFeatureIds: readonly string[]): DirtyRebuildPlan {
    const graph = new FeatureGraph(doc.features);
    graph.markDirty([...dirtyFeatureIds]);
    const plan = graph.recomputePlan();
    return { featureIds: plan.order, stale: plan.stale };
}

/** Ids of features consuming a sketch (``sketchId`` or loft ``sectionSketchIds``). */
export function featuresConsumingSketch(doc: NukeCadDocument, sketchId: string): string[] {
    return doc.features.filter((f) => featureConsumesSketch(f, sketchId)).map((f) => f.id);
}

/** Ids of features sweeping along a curve (``params.pathCurveId``). */
export function featuresConsumingCurve(doc: NukeCadDocument, curveId: string): string[] {
    return doc.features.filter((f) => (f.params as Record<string, unknown>).pathCurveId === curveId).map((f) => f.id);
}

/** Ids of features consuming sketches placed on a datum. */
export function featuresOnDatum(doc: NukeCadDocument, datumId: string): string[] {
    const sketchIds = new Set(doc.sketches.filter((s) => s.datumId === datumId).map((s) => s.id));
    return doc.features.filter((f) => featureConsumesSketchIds(f, sketchIds)).map((f) => f.id);
}

function featureConsumesSketchIds(feature: FeatureDef, sketchIds: ReadonlySet<string>): boolean {
    if (feature.sketchId !== undefined && sketchIds.has(feature.sketchId)) {
        return true;
    }
    return getSectionSketchIds(feature).some((id) => sketchIds.has(id));
}

/** Every feature id in document order (conservative dirty set for unknown-scope edits). */
export function allFeatureIds(doc: NukeCadDocument): string[] {
    return doc.features.map((f) => f.id);
}

/**
 * Directory owning the ``<stem>.nuke-cache.zip`` sidecar for a document path
 * (TS-owned cache policy; the backend only resolves the zip inside it).
 */
export function partialCacheDirForDocument(filePath: string): string {
    const index = filePath.lastIndexOf('/');
    if (index < 0) {
        return '.';
    }
    return filePath.slice(0, index) || '/';
}

/**
 * Decide between the partial RPC and a full build: a non-empty plan smaller
 * than the whole tree goes through ``buildFeaturesPartial``; an empty plan
 * (unknown scope or nothing dirty) and a full-tree plan use ``buildDocument``.
 */
export function shouldUsePartialPlan(planIds: readonly string[], totalFeatures: number): boolean {
    return planIds.length > 0 && planIds.length < totalFeatures;
}

/** Lifecycle of one document's rebuild flow (existing chrome: overlay/banner/error). */
export type PartialRebuildStatus = 'fresh' | 'stale' | 'building' | 'error' | 'cancelled';

/** Snapshot of {@link PartialRebuildTracker}. */
export interface PartialRebuildState {
    readonly status: PartialRebuildStatus;
    /** Dirty feature ids accumulated since the last successful build. Empty while stale means unknown scope (full build). */
    readonly dirtyIds: string[];
    readonly error?: string;
}

/**
 * Pure tracker for the edit → plan → partial-RPC lifecycle.
 *
 * ``noteEdit`` marks stale (queueing while a build is in flight);
 * ``beginBuild`` drains the dirty set into one ``buildFeaturesPartial`` call
 * (``undefined`` while a build is already running — the caller coalesces);
 * ``succeed``/``fail``/``cancel`` close the build, carrying queued edits into
 * the next round. ``reset`` clears everything on document open.
 */
export class PartialRebuildTracker {
    private status: PartialRebuildStatus = 'fresh';
    private dirtyIds = new Set<string>();
    private pendingWhileBuilding = new Set<string>();
    private lastError?: string;

    getState(): PartialRebuildState {
        const state: PartialRebuildState = { status: this.status, dirtyIds: [...this.dirtyIds] };
        return this.lastError === undefined ? state : { ...state, error: this.lastError };
    }

    noteEdit(ids: readonly string[]): void {
        const target = this.status === 'building' ? this.pendingWhileBuilding : this.dirtyIds;
        for (const id of ids) {
            target.add(id);
        }
        if (this.status !== 'building') {
            this.status = 'stale';
            this.lastError = undefined;
        }
    }

    beginBuild(): string[] | undefined {
        if (this.status === 'building') {
            return undefined;
        }
        this.status = 'building';
        this.lastError = undefined;
        const ids = [...this.dirtyIds];
        this.dirtyIds.clear();
        return ids;
    }

    succeed(): void {
        if (this.status !== 'building') {
            return;
        }
        if (this.pendingWhileBuilding.size > 0) {
            this.dirtyIds = this.pendingWhileBuilding;
            this.pendingWhileBuilding = new Set<string>();
            this.status = 'stale';
        } else {
            this.status = 'fresh';
        }
    }

    fail(error: string, retryIds: readonly string[] = []): void {
        if (this.status !== 'building') {
            return;
        }
        for (const id of this.pendingWhileBuilding) {
            this.dirtyIds.add(id);
        }
        this.pendingWhileBuilding.clear();
        for (const id of retryIds) {
            this.dirtyIds.add(id);
        }
        this.status = 'error';
        this.lastError = error;
    }

    cancel(retryIds: readonly string[] = []): void {
        if (this.status !== 'building') {
            return;
        }
        for (const id of this.pendingWhileBuilding) {
            this.dirtyIds.add(id);
        }
        this.pendingWhileBuilding.clear();
        for (const id of retryIds) {
            this.dirtyIds.add(id);
        }
        this.status = this.dirtyIds.size > 0 ? 'stale' : 'cancelled';
        this.lastError = undefined;
    }

    reset(): void {
        this.status = 'fresh';
        this.dirtyIds.clear();
        this.pendingWhileBuilding.clear();
        this.lastError = undefined;
    }
}
