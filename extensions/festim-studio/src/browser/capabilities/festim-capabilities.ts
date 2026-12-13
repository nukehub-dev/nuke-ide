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
 * FESTIM capabilities
 *
 * AI surface for the active FESTIM case, following the
 * domain-extension integration contract: handlers never throw, path inputs
 * are validated against the workspace roots, and payloads stay small. The
 * base reads (summarize, validate, run status, run diagnosis), finding
 * explanation, CFD and CAD import explanation, and run insight (summary, comparison) operate
 * over the loaded state when the state manager is wired in, and return
 * `ok: false` when no case is loaded or no state manager is available so
 * callers and the drift catalog rely on a stable fixture. Authoring pairs
 * (preview `risk: 'read'` with a `changeSet`, apply `risk: 'write'` with
 * confirmation and scoped undo) edit the `.nuke-festim` schema only; finding
 * fixes map the validation category to one authoring scope, and no flow
 * authors raw `model.py`, shell commands, or solver files.
 *
 * @module festim-studio/browser/capabilities
 */

import * as path from 'path';
import { injectable, inject, optional } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import type {
    NukeCapabilityContext,
    NukeCapabilityContribution,
    NukeCapabilityRegistry,
    NukeCapabilityResult,
    NukeChange,
    NukeJsonSchema,
    NukeJsonSchemaProperty
} from 'nuke-core/lib/common/nuke-capability-protocol';
import { deriveAnnotations, isWithinWorkspace } from 'nuke-core/lib/browser/capabilities/nuke-capability-registry';
import { NukeUndoService } from 'nuke-core/lib/browser/capabilities/nuke-undo-service';
import { FestimStateManager } from '../festim-state-manager';
import {
    FestimRunHistoryEntry,
    FestimState,
    FestimValidationIssue,
    FestimValidationResult,
    FestimValidationSeverity,
    isTimeOnlyFestimExpression,
    validateFestimState,
    volumeSubdomainIds
} from '../../common/festim-state-schema';
import {
    FESTIM_SCOPED_CHANGE_SCOPES,
    FestimChangeProposalService,
    clone as cloneProposalValue,
    festimScopeLabel,
    isFestimScopedChangeScope,
    scopeError
} from './festim-change-proposal-service';
import type {
    FestimChangeProposal,
    FestimChangeScope,
    FestimFindingFixProvenance,
    FestimFindingSnapshot
} from './festim-change-proposal-service';
import { buildFestimScopePreview, festimScopeAdapter, writeFestimScopeSlice } from './festim-scope-adapters';
import { FestimAiChangeHistory } from './festim-ai-change-history';
import { FestimCfdExplainContextService } from './festim-cfd-explain-context';
import { FestimCadExplainContextService } from './festim-cad-explain-context';
import { buildFestimExportSummary, FestimExportSummaryRow, FestimSummaryCsvSource } from '../widgets/festim-dashboard/tabs/results-summary';
import {
    compareRuns,
    FestimRunComparisonRow,
    runHistoryEntryLabel,
    RUN_COMPARISON_THRESHOLD_PERCENT
} from '../widgets/festim-dashboard/tabs/run-comparison';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { URI } from '@theia/core/lib/common/uri';

const SUMMARIZE_CASE = 'nuke.festim.summarizeCase';
const VALIDATE_CASE = 'nuke.festim.validateCase';
const GET_RUN_STATUS = 'nuke.festim.getRunStatus';
const DIAGNOSE_RUN = 'nuke.festim.diagnoseRun';
const PREVIEW_FESTIM = 'nuke.festim.previewFestimChange';
const APPLY_FESTIM = 'nuke.festim.applyFestimChange';
const PREVIEW_SCOPED_CHANGE = 'nuke.festim.previewScopedChange';
const APPLY_SCOPED_CHANGE = 'nuke.festim.applyScopedChange';
const PREVIEW_MATERIAL = 'nuke.festim.previewMaterialChange';
const APPLY_MATERIAL = 'nuke.festim.applyMaterialChange';
const PREVIEW_SPECIES = 'nuke.festim.previewSpeciesChange';
const APPLY_SPECIES = 'nuke.festim.applySpeciesChange';
const PREVIEW_BC = 'nuke.festim.previewBcChange';
const APPLY_BC = 'nuke.festim.applyBcChange';
const PREVIEW_SETTINGS = 'nuke.festim.previewSettingsChange';
const APPLY_SETTINGS = 'nuke.festim.applySettingsChange';
const PREVIEW_MESH = 'nuke.festim.previewMeshChange';
const APPLY_MESH = 'nuke.festim.applyMeshChange';
const PREVIEW_ENCLOSURE = 'nuke.festim.previewEnclosureChange';
const APPLY_ENCLOSURE = 'nuke.festim.applyEnclosureChange';
const EXPLAIN_FINDING = 'nuke.festim.explainFinding';
const SUGGEST_FINDING_FIX = 'nuke.festim.suggestFindingFix';
const APPLY_FINDING_FIX = 'nuke.festim.applyFindingFix';
const SUMMARIZE_RUN = 'nuke.festim.summarizeRun';
const COMPARE_RUNS = 'nuke.festim.compareRuns';
const EXPLAIN_CFD_IMPORT = 'nuke.festim.explainCfdImport';
const EXPLAIN_CAD_IMPORT = 'nuke.festim.explainCadImport';

const NO_CASE_MESSAGE = 'No FESTIM case loaded';

const GENERIC_PREVIEW_MISSING = 'This FESTIM preview is missing or has expired. Preview again.';
const MATERIAL_PREVIEW_MISSING = 'This materials preview is missing or has expired. Preview again.';
const SPECIES_PREVIEW_MISSING = 'This species preview is missing or has expired. Preview again.';
const BC_PREVIEW_MISSING = 'This boundary conditions preview is missing or has expired. Preview again.';
const SETTINGS_PREVIEW_MISSING = 'This settings preview is missing or has expired. Preview again.';
const MESH_PREVIEW_MISSING = 'This mesh preview is missing or has expired. Preview again.';
const ENCLOSURE_PREVIEW_MISSING = 'This enclosure preview is missing or has expired. Preview again.';
const SCOPED_CHANGE_PREVIEW_MISSING = 'This scoped-change preview is missing or has expired. Preview again.';
const FESTIM_UNDO_STALE = 'FESTIM case changed since the edit; the change can no longer be undone.';
const FINDING_FIX_PREVIEW_MISSING = 'This finding-fix preview is missing or has expired. Preview the fix again.';
const MAX_AUTHORING_ACTIONS = 20;
const RAW_FILE_MESSAGE = 'Raw model.py and shell commands cannot be authored; edit the case schema instead.';
const MAX_RUN_SUMMARY_CSV_FILES = 20;
const MAX_RUN_SUMMARY_CSV_BYTES = 2 * 1024 * 1024;

/** Supported FESTIM settings paths for AI authoring (petscOptions stays dashboard-owned). */
export const FESTIM_SETTINGS_PATHS = [
    'atol',
    'rtol',
    'maxIterations',
    'transient',
    'finalTime',
    'elementDegree',
    'elementImmobile',
    'convergenceCriterion',
    'stepsize.initialValue',
    'stepsize.growthFactor',
    'stepsize.cutbackFactor',
    'stepsize.targetNbIterations',
    'stepsize.maxStepsize',
    'stepsize.milestones',
    'stepsize.milestoneTolerance',
    'showProgressBar',
    'logLevel'
] as const;

export type FestimSettingsPath = (typeof FESTIM_SETTINGS_PATHS)[number];

const SETTINGS_LABELS: Record<FestimSettingsPath, string> = {
    atol: 'Absolute tolerance (atol)',
    rtol: 'Relative tolerance (rtol)',
    maxIterations: 'Max iterations',
    transient: 'Transient',
    finalTime: 'Final time (s)',
    elementDegree: 'Element degree',
    elementImmobile: 'Immobile element',
    convergenceCriterion: 'Convergence criterion',
    'stepsize.initialValue': 'Stepsize initial value (s)',
    'stepsize.growthFactor': 'Stepsize growth factor',
    'stepsize.cutbackFactor': 'Stepsize cutback factor',
    'stepsize.targetNbIterations': 'Target Newton iterations',
    'stepsize.maxStepsize': 'Maximum stepsize (s)',
    'stepsize.milestones': 'Stepsize milestones (s)',
    'stepsize.milestoneTolerance': 'Milestone tolerance',
    showProgressBar: 'Show progress bar',
    logLevel: 'Log level'
};

const MATERIAL_EDITABLE = ['name', 'd0', 'eD', 'kS0', 'eKS', 'solubilityLaw', 'thermalConductivity', 'density', 'heatCapacity'] as const;
const SPECIES_EDITABLE = ['name', 'mobile', 'subdomains'] as const;
const BC_EDITABLE = [
    'name',
    'subdomainId',
    'speciesId',
    'value',
    'enforceWeakly',
    'penalty',
    'pressure',
    'h0',
    'eH',
    's0',
    'eS',
    'gasPressure',
    'kR0',
    'eKr',
    'kD0',
    'eKd'
] as const;
const BC_KINDS = [
    'fixed-concentration',
    'fixed-temperature',
    'particle-flux',
    'heat-flux',
    'henry',
    'sievert',
    'outflow',
    'surface-reaction'
] as const;

const MESH_EDITABLE = [
    'kind',
    'name',
    'coordinateSystem',
    'meshDimension',
    'gradedRefinement',
    'vertices',
    'blocks',
    'volumeFile',
    'facetFile',
    'meshName',
    'volumeMeshtagsName',
    'surfaceMeshtagsName',
    'dolfinxMesh'
] as const;

const MESH_KINDS = ['mesh1d', 'xdmf', 'dolfinx'] as const;

const COORDINATE_SYSTEMS = ['cartesian', 'cylindrical', 'spherical'] as const;

const ENCLOSURE_EDITABLE = [
    'name',
    'volume',
    'temperature',
    'gasConstant',
    'species',
    'surfaces',
    'surfaceIds',
    'surfaceAreas',
    'openings',
    'volumeId',
    'speciesIds'
] as const;

const ENCLOSURE_OPENING_KINDS = ['pump', 'reservoir', 'prescribed-flow-rate', 'enclosure-connection'] as const;

const GAS_CONSTANTS = ['k_B_SI', 'R'] as const;

/** Array scopes edited through update/add/remove actions. */
type FestimArrayScope = 'materials' | 'species' | 'boundaryConditions' | 'mesh' | 'enclosures';

const GENERIC_ACTION_ITEMS_SCHEMA: NukeJsonSchemaProperty = {
    type: 'object',
    properties: {
        action: { type: 'string', enum: ['update', 'add', 'remove'] },
        materialId: { type: 'integer', description: 'Existing material id (update/remove).' },
        speciesId: { type: 'integer', description: 'Existing species id (update/remove).' },
        boundaryConditionId: { type: 'integer', description: 'Existing boundary-condition id (update/remove).' },
        meshId: { type: 'integer', description: 'Existing mesh id (update/remove).' },
        enclosureId: { type: 'integer', description: 'Existing enclosure id (update/remove).' },
        updates: { type: 'object', description: 'Editable fields to change.' },
        material: { type: 'object', description: 'New material for an add action.' },
        species: { type: 'object', description: 'New species for an add action.' },
        boundaryCondition: { type: 'object', description: 'New boundary condition for an add action.' },
        mesh: { type: 'object', description: 'New mesh for an add action.' },
        enclosure: { type: 'object', description: 'New enclosure for an add action.' }
    },
    additionalProperties: true
};

const GENERIC_CHANGE_ITEMS_SCHEMA: NukeJsonSchemaProperty = {
    type: 'object',
    properties: { path: { type: 'string' }, value: {} },
    required: ['path', 'value'],
    additionalProperties: false
};

const FESTIM_PREVIEW_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        scope: {
            type: 'string',
            enum: ['materials', 'species', 'boundaryConditions', 'settings', 'mesh', 'enclosures'],
            description: 'Authoring scope. The scoped previews fix this automatically.'
        },
        actions: {
            type: 'array',
            description: 'One to twenty update/add/remove actions (materials, species, boundary conditions, mesh, enclosures).',
            minItems: 1,
            maxItems: MAX_AUTHORING_ACTIONS,
            items: GENERIC_ACTION_ITEMS_SCHEMA
        },
        changes: {
            type: 'array',
            description: 'One to twenty settings path/value edits (settings scope).',
            minItems: 1,
            maxItems: MAX_AUTHORING_ACTIONS,
            items: GENERIC_CHANGE_ITEMS_SCHEMA
        },
        casePath: { type: 'string', description: 'Absolute .nuke-festim path. Defaults to the loaded case.' },
        summary: { type: 'string', description: 'Optional short description of the whole change.' }
    },
    additionalProperties: false
};

const FESTIM_APPLY_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        proposalId: { type: 'string', description: 'Proposal id returned by the matching preview capability.' },
        casePath: { type: 'string', description: 'Absolute .nuke-festim path. Defaults to the loaded case.' }
    },
    required: ['proposalId'],
    additionalProperties: false
};

const SCOPED_CHANGE_PREVIEW_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        scope: {
            type: 'string',
            enum: [...FESTIM_SCOPED_CHANGE_SCOPES],
            description:
                'Authoring scope: sources, initialConditions, temperature, heatProblem, coupledProblem, driftTerms, interfaces, manifolds, or exports.'
        },
        actions: {
            type: 'array',
            description: 'One to twenty update/add/remove actions for the scope collection.',
            minItems: 1,
            maxItems: MAX_AUTHORING_ACTIONS,
            items: {
                type: 'object',
                properties: {
                    action: { type: 'string', enum: ['update', 'add', 'remove'] },
                    sourceId: { type: 'integer', description: 'Existing source id (sources).' },
                    initialConditionId: { type: 'integer', description: 'Existing initial-condition id (initialConditions).' },
                    temperatureId: { type: 'integer', description: 'Existing temperature id (temperature).' },
                    heatProblemId: { type: 'integer', description: 'Existing heat-problem id (heatProblem).' },
                    coupledProblemId: { type: 'integer', description: 'Existing coupled-problem id (coupledProblem).' },
                    driftTermId: { type: 'integer', description: 'Existing drift-term id (driftTerms).' },
                    interfaceId: { type: 'integer', description: 'Existing interface id (interfaces).' },
                    manifoldId: { type: 'integer', description: 'Existing dim-set subdomain id (manifolds).' },
                    exportId: { type: 'integer', description: 'Existing export id (exports).' },
                    updates: { type: 'object', description: 'Editable fields to change.' },
                    source: { type: 'object', description: 'New source for an add action.' },
                    initialCondition: { type: 'object', description: 'New initial condition for an add action.' },
                    temperature: { type: 'object', description: 'New temperature definition for an add action.' },
                    heatProblem: { type: 'object', description: 'New heat problem for an add action.' },
                    coupledProblem: { type: 'object', description: 'New coupled problem for an add action.' },
                    driftTerm: { type: 'object', description: 'New drift term for an add action.' },
                    interface: { type: 'object', description: 'New interface for an add action.' },
                    export: { type: 'object', description: 'New export for an add action.' }
                },
                additionalProperties: true
            }
        },
        changes: {
            type: 'array',
            description: 'Settings path/value edits; scoped-change scopes take actions instead, so this field is rejected when set.',
            maxItems: MAX_AUTHORING_ACTIONS,
            items: GENERIC_CHANGE_ITEMS_SCHEMA
        },
        summary: { type: 'string', description: 'Optional short description of the whole change.' },
        casePath: { type: 'string', description: 'Absolute .nuke-festim path. Defaults to the loaded case.' }
    },
    required: ['scope'],
    additionalProperties: false
};

const FINDING_INPUT_SCHEMA: NukeJsonSchemaProperty = {
    type: 'object',
    properties: {
        code: { type: 'string', description: 'Stable finding code from validateCase or diagnoseRun, for example missing-diffusion.' },
        path: { type: 'string', description: 'State path the finding points at, for example materials.2 or settings.atol.' },
        message: { type: 'string', description: 'Finding message exactly as the read tool returned it.' },
        category: {
            type: 'string',
            description:
                'Finding category. Finding fixes are scoped to materials, species, boundaryConditions, settings, mesh, enclosures, sources, initialConditions, temperature, heatProblem, coupledProblem, driftTerms, interfaces, or exports.'
        },
        suggestion: { type: 'string', description: 'Suggested fix from the finding, when the read tool returned one.' },
        severity: { type: 'string', enum: ['error', 'warning', 'info'], description: 'Finding severity.' }
    },
    required: ['category'],
    additionalProperties: false
};

const EXPLAIN_FINDING_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        finding: FINDING_INPUT_SCHEMA,
        casePath: { type: 'string', description: 'Absolute .nuke-festim path. Defaults to the loaded case.' },
        workingDirectory: { type: 'string', description: 'Absolute run directory to search for a matching run-log finding.' },
        logLines: { type: 'integer', minimum: 1, maximum: 200, default: 80 }
    },
    required: ['finding'],
    additionalProperties: false
};

const SUGGEST_FINDING_FIX_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        finding: FINDING_INPUT_SCHEMA,
        actions: {
            type: 'array',
            description: 'One to twenty update/add/remove actions for the finding category (not valid for settings findings).',
            minItems: 1,
            maxItems: MAX_AUTHORING_ACTIONS,
            items: GENERIC_ACTION_ITEMS_SCHEMA
        },
        changes: {
            type: 'array',
            description: 'One to twenty settings path/value edits (settings findings only).',
            minItems: 1,
            maxItems: MAX_AUTHORING_ACTIONS,
            items: GENERIC_CHANGE_ITEMS_SCHEMA
        },
        proposalId: {
            type: 'string',
            description: 'Existing preview proposal in the finding category to reuse instead of new actions/changes.'
        },
        summary: { type: 'string', description: 'Optional short description of the fix.' },
        casePath: { type: 'string', description: 'Absolute .nuke-festim path. Defaults to the loaded case.' }
    },
    required: ['finding'],
    additionalProperties: false
};

const SUMMARIZE_RUN_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        workingDirectory: { type: 'string', description: 'Absolute run directory. Defaults to the case directory.' },
        runId: { type: 'integer', minimum: 1, description: 'Recorded run-history id. Defaults to the latest recorded run.' },
        logLines: { type: 'integer', minimum: 1, maximum: 200, default: 80 }
    },
    additionalProperties: false
};

const COMPARE_RUNS_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        baselineRunId: { type: 'integer', minimum: 1, description: 'Recorded baseline run id. Defaults to the run before the candidate.' },
        candidateRunId: { type: 'integer', minimum: 1, description: 'Recorded candidate run id. Defaults to the latest run.' }
    },
    additionalProperties: false
};

/** Finding reference accepted by the explain and finding-fix capabilities. */
export interface FestimFindingReference {
    readonly code?: string;
    readonly path?: string;
    readonly message?: string;
    readonly category: string;
    readonly suggestion?: string;
    readonly severity?: FestimValidationSeverity;
}

/** Log filenames the run status reader probes in the working directory (first hit wins). */
const RUN_LOG_CANDIDATES = ['log.txt', 'festim.log', 'stdout.txt', 'model.log', 'run.log'] as const;

function asRecord(input: unknown): Record<string, unknown> {
    return input !== null && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
}

function readNonEmptyString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function readLogLines(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? Math.min(200, Math.max(1, Math.floor(value))) : fallback;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Validate an optional absolute path against the workspace roots.
 * @returns An error message, or `undefined` when the path is usable or absent.
 */
function validateCasePath(field: string, value: string | undefined, context: NukeCapabilityContext): string | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (!path.isAbsolute(value)) {
        return `${field} must be absolute.`;
    }
    if (!isWithinWorkspace(value, context.workspaceRoots)) {
        return `${field} must be inside the workspace.`;
    }
    return undefined;
}

/** Read a structured capability input as a plain object. */
function readRecord(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Read an optional string field from a capability input object. */
function readString(record: Record<string, unknown>, key: string): string | undefined {
    const value = record[key];
    return typeof value === 'string' ? value : undefined;
}

/** True for a positive integer id. */
function isPositiveInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/** True for a finite number. */
function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

/** Deep-clone a JSON-compatible value via the proposal clone helper (undefined passes through). */
function deepClone<T>(value: T): T {
    return cloneProposalValue(value);
}

/** Finding categories that map onto one AI-authoring scope. */
const FINDING_SCOPE_BY_CATEGORY: Readonly<Partial<Record<FestimValidationIssue['category'], FestimChangeScope>>> = {
    materials: 'materials',
    species: 'species',
    boundaryConditions: 'boundaryConditions',
    settings: 'settings',
    mesh: 'mesh',
    enclosures: 'enclosures',
    sources: 'sources',
    initialConditions: 'initialConditions',
    temperature: 'temperature',
    heatProblem: 'heatProblem',
    coupledProblem: 'coupledProblem',
    driftTerms: 'driftTerms',
    interfaces: 'interfaces',
    exports: 'exports'
};

/** State collection that owns each authoring scope. */
const SCOPE_COLLECTION: Readonly<Record<FestimChangeScope, string>> = {
    materials: 'materials',
    species: 'species',
    boundaryConditions: 'boundaryConditions',
    settings: 'settings',
    mesh: 'mesh',
    enclosures: 'enclosures',
    sources: 'sources',
    initialConditions: 'initialConditions',
    temperature: 'temperature',
    heatProblem: 'heatProblem',
    coupledProblem: 'coupledProblem',
    driftTerms: 'driftTerms',
    interfaces: 'interfaces',
    manifolds: 'subdomains',
    exports: 'exports'
};

/** Resolve the only authoring scope a finding category may fix, or `undefined` when it is not authorable. */
export function findingScopeForCategory(category: string): FestimChangeScope | undefined {
    return FINDING_SCOPE_BY_CATEGORY[category as FestimValidationIssue['category']];
}

/** Read one finding reference from capability input. */
export function readFestimFinding(value: unknown): FestimFindingReference {
    const record = readRecord(value);
    const category = readString(record, 'category')?.trim();
    if (!category) {
        throw new Error('finding.category is required.');
    }
    const code = readString(record, 'code')?.trim();
    const pathString = readString(record, 'path')?.trim();
    const message = readString(record, 'message')?.trim();
    if (!code && !pathString && !message) {
        throw new Error('finding needs at least one of code, path, or message.');
    }
    const suggestion = readString(record, 'suggestion')?.trim();
    const severity = record['severity'];
    if (severity !== undefined && severity !== 'error' && severity !== 'warning' && severity !== 'info') {
        throw new Error('finding.severity must be error, warning, or info.');
    }
    return {
        ...(code ? { code } : {}),
        ...(pathString ? { path: pathString } : {}),
        ...(message ? { message } : {}),
        category,
        ...(suggestion ? { suggestion } : {}),
        ...(severity !== undefined ? { severity: severity as FestimValidationSeverity } : {})
    };
}

/** Whether two finding texts refer to the same message (exact or a long substring). */
function findingTextMatches(left: string | undefined, right: string | undefined): boolean {
    if (left === undefined || right === undefined) {
        return false;
    }
    const a = left.trim().toLowerCase();
    const b = right.trim().toLowerCase();
    if (a.length === 0 || b.length === 0) {
        return false;
    }
    return a === b || (a.length >= 20 && b.length >= 20 && (a.includes(b) || b.includes(a)));
}

/** Match one finding reference against a validation issue. Code and path take precedence over message. */
export function findingMatchesIssue(finding: FestimFindingReference, issue: FestimValidationIssue): boolean {
    if (issue.category !== finding.category) {
        return false;
    }
    if (finding.code !== undefined) {
        return issue.code !== undefined && issue.code === finding.code;
    }
    if (finding.path !== undefined) {
        return issue.path !== undefined && issue.path === finding.path;
    }
    return findingTextMatches(finding.message, issue.message);
}

/** Match one finding reference against a run-log triage finding. */
function findingMatchesLogFinding(finding: FestimFindingReference, entry: FestimLogFinding): boolean {
    if (finding.code !== undefined) {
        return entry.code === finding.code;
    }
    return findingTextMatches(finding.message, entry.message) || findingTextMatches(finding.message, entry.evidence);
}

/** Compact validation summary carried in read results and provenance. */
export function summarizeValidationResult(result: FestimValidationResult): {
    valid: boolean;
    errors: number;
    warnings: number;
    info: number;
} {
    return {
        valid: result.valid,
        errors: result.summary.errors,
        warnings: result.summary.warnings,
        info: result.summary.info
    };
}

/**
 * Read a small state slice by dotted path. Numeric segments address entries by
 * `id` inside an array, so `materials.2.d0` returns the D0 value of material 2.
 */
export function readFestimStateSlice(state: FestimState, dottedPath: string | undefined): { path: string; value: unknown } | undefined {
    if (dottedPath === undefined || dottedPath.trim().length === 0) {
        return undefined;
    }
    const pathString = dottedPath.trim();
    const parts = pathString.split('.').filter((part) => part.length > 0);
    let current: unknown = state;
    for (const part of parts) {
        if (current === null || typeof current !== 'object') {
            return undefined;
        }
        if (Array.isArray(current)) {
            const id = Number(part);
            if (!Number.isInteger(id)) {
                return undefined;
            }
            current = current.find((entry) => entry !== null && typeof entry === 'object' && Number((entry as { id?: unknown }).id) === id);
        } else {
            current = (current as Record<string, unknown>)[part];
        }
        if (current === undefined) {
            return undefined;
        }
    }
    return { path: pathString, value: deepClone(current) };
}

/** One recorded run-history entry reduced for a read result (no artifact paths). */
export interface FestimRunHistorySummary {
    readonly id: number;
    readonly label: string;
    readonly recordedAt: string;
    readonly finalTime?: number;
    readonly processes?: number;
    readonly rowCount: number;
    readonly rows: ReadonlyArray<{
        readonly exportId: number;
        readonly kind: string;
        readonly label: string;
        readonly unit?: string;
        readonly latest?: number;
        readonly target?: string;
    }>;
}

/** Summarize one recorded run without paths or raw field data. */
export function summarizeRunHistoryEntry(entry: FestimRunHistoryEntry): FestimRunHistorySummary {
    return {
        id: entry.id,
        label: runHistoryEntryLabel(entry),
        recordedAt: entry.recordedAt,
        ...(entry.finalTime !== undefined ? { finalTime: entry.finalTime } : {}),
        ...(entry.processes !== undefined ? { processes: entry.processes } : {}),
        rowCount: entry.rows.length,
        rows: entry.rows.map((row) => ({
            exportId: row.exportId,
            kind: row.kind,
            label: row.label,
            ...(row.unit !== undefined ? { unit: row.unit } : {}),
            ...(row.latest !== undefined ? { latest: row.latest } : {}),
            ...(row.target !== undefined ? { target: row.target } : {})
        }))
    };
}

/** One export summary row without its absolute artifact path. */
export interface FestimExportSummaryView {
    readonly exportId: number;
    readonly kind: string;
    readonly label: string;
    readonly unit?: string;
    readonly filename?: string;
    readonly latest?: number;
    readonly min?: number;
    readonly max?: number;
    readonly rows: number;
    readonly target?: string;
}

/** Strip the artifact path from a summary row before it reaches the model. */
export function summarizeExportRow(row: FestimExportSummaryRow): FestimExportSummaryView {
    return {
        exportId: row.exportId,
        kind: row.kind,
        label: row.label,
        ...(row.unit !== undefined ? { unit: row.unit } : {}),
        ...(row.filename !== undefined ? { filename: row.filename } : {}),
        ...(row.latest !== undefined ? { latest: row.latest } : {}),
        ...(row.min !== undefined ? { min: row.min } : {}),
        ...(row.max !== undefined ? { max: row.max } : {}),
        rows: row.rows,
        ...(row.target !== undefined ? { target: row.target } : {})
    };
}

/** One comparison row reduced for a read result. */
export type FestimRunComparisonView = FestimRunComparisonRow;

/** Deep equality for stale checks (undefined object keys compare equal to missing keys). */
export function festimValuesEqual(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) {
        return true;
    }
    if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
        return false;
    }
    if (Array.isArray(left) || Array.isArray(right)) {
        if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
            return false;
        }
        return left.every((value, index) => festimValuesEqual(value, right[index]));
    }
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const leftKeys = Object.keys(leftRecord).filter((key) => leftRecord[key] !== undefined);
    const rightKeys = Object.keys(rightRecord).filter((key) => rightRecord[key] !== undefined);
    if (leftKeys.length !== rightKeys.length) {
        return false;
    }
    return leftKeys.every(
        (key) => Object.prototype.hasOwnProperty.call(rightRecord, key) && festimValuesEqual(leftRecord[key], rightRecord[key])
    );
}

/** Next positive integer id for a collection. */
function nextId(entries: ReadonlyArray<{ id: number }>): number {
    const ids = entries.map((entry) => entry.id).filter((id) => Number.isInteger(id) && id >= 1);
    return ids.length > 0 ? Math.max(...ids) + 1 : 1;
}

/** Read the scoped slice for a proposal scope. */
function readScopeSlice(state: FestimState, scope: FestimChangeScope): unknown {
    const adapter = festimScopeAdapter(scope);
    if (adapter !== undefined) {
        return adapter.read(state);
    }
    switch (scope) {
        case 'materials':
            return state.materials;
        case 'species':
            return state.species;
        case 'boundaryConditions':
            return state.boundaryConditions;
        case 'settings':
            return state.settings;
        case 'mesh':
            return state.mesh;
        case 'enclosures':
            return state.enclosures;
        default:
            return undefined;
    }
}

/** Write a scoped slice into a state copy. */
function writeScopeSlice(state: FestimState, scope: FestimChangeScope, value: unknown): void {
    if (festimScopeAdapter(scope) !== undefined) {
        writeFestimScopeSlice(state, scope, value);
        return;
    }
    switch (scope) {
        case 'materials':
            state.materials = deepClone(value) as FestimState['materials'];
            break;
        case 'species':
            state.species = deepClone(value) as FestimState['species'];
            break;
        case 'boundaryConditions':
            state.boundaryConditions = deepClone(value) as FestimState['boundaryConditions'];
            break;
        case 'settings':
            state.settings = deepClone(value) as FestimState['settings'];
            break;
        case 'mesh':
            state.mesh = deepClone(value) as FestimState['mesh'];
            break;
        case 'enclosures':
            state.enclosures = deepClone(value) as FestimState['enclosures'];
            break;
        default:
            break;
    }
}

/** Read a nested settings value by dotted path. */
function readSettingsPath(settings: unknown, pathString: string): unknown {
    let current: unknown = settings;
    for (const part of pathString.split('.')) {
        if (current === null || typeof current !== 'object') {
            return undefined;
        }
        current = (current as Record<string, unknown>)[part];
    }
    return current;
}

/** Write one dotted path into a settings record, creating nested objects as needed. */
function writeSettingsPath(target: Record<string, unknown>, dotted: string, value: unknown): void {
    const parts = dotted.split('.');
    let current = target;
    for (const part of parts.slice(0, -1)) {
        const child = current[part];
        if (child === null || typeof child !== 'object' || Array.isArray(child)) {
            current[part] = {};
        }
        current = current[part] as Record<string, unknown>;
    }
    current[parts[parts.length - 1]] = value;
}

/** True when a settings path is AI-editable. */
function isSettingsPath(pathString: string): pathString is FestimSettingsPath {
    return (FESTIM_SETTINGS_PATHS as readonly string[]).includes(pathString);
}

/** Validate one settings value for its path. */
function validateSettingsValue(pathString: FestimSettingsPath, value: unknown): string | undefined {
    switch (pathString) {
        case 'atol':
        case 'rtol':
            if (isFiniteNumber(value) && value > 0) {
                return undefined;
            }
            if (isTimeOnlyDescriptor(value)) {
                return undefined;
            }
            return `${pathString} must be a positive number or a t-only callable descriptor ({ kind: "tCallable", expr }).`;
        case 'finalTime':
        case 'stepsize.initialValue':
        case 'stepsize.maxStepsize':
            if (isFiniteNumber(value) && value > 0) {
                return undefined;
            }
            if (pathString === 'stepsize.maxStepsize' && isTimeOnlyDescriptor(value)) {
                return undefined;
            }
            return `${pathString} must be a finite number greater than 0${pathString === 'stepsize.maxStepsize' ? ' or a t-only callable descriptor' : ''}.`;
        case 'maxIterations':
        case 'elementDegree':
        case 'stepsize.targetNbIterations':
            return isPositiveInteger(value) ? undefined : `${pathString} must be an integer greater than or equal to 1.`;
        case 'transient':
        case 'showProgressBar':
            return typeof value === 'boolean' ? undefined : `${pathString} must be a boolean.`;
        case 'elementImmobile':
            return value === 'DG' || value === 'CG' || value === 'P→CG' ? undefined : `${pathString} must be DG, CG, or P→CG.`;
        case 'convergenceCriterion':
            return value === 'residual' || value === 'incremental' ? undefined : `${pathString} must be residual or incremental.`;
        case 'logLevel':
            return value === 'INFO' || value === 'DEBUG' ? undefined : `${pathString} must be INFO or DEBUG.`;
        case 'stepsize.growthFactor':
            return isFiniteNumber(value) && value > 1 ? undefined : `${pathString} must be a finite number greater than 1.`;
        case 'stepsize.cutbackFactor':
            return isFiniteNumber(value) && value > 0 && value < 1 ? undefined : `${pathString} must satisfy 0 < value < 1.`;
        case 'stepsize.milestones':
            if (!Array.isArray(value)) {
                return `${pathString} must be a list of positive times in seconds.`;
            }
            return value.every((entry) => isFiniteNumber(entry) && entry > 0)
                ? undefined
                : `${pathString} must contain only finite positive times in seconds.`;
        case 'stepsize.milestoneTolerance':
            return isFiniteNumber(value) && value > 0 ? undefined : `${pathString} must be a finite number greater than 0.`;
        default:
            return `${pathString} is not a supported FESTIM settings path.`;
    }
}

/** Whether a value is a non-empty, t-only callable descriptor. */
function isTimeOnlyDescriptor(value: unknown): boolean {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    const record = value as Record<string, unknown>;
    return record['kind'] === 'tCallable' && typeof record['expr'] === 'string' && isTimeOnlyFestimExpression(record['expr']);
}

/** Validate one material field value (structure only; full physics validation runs via validateFestimState). */
function validateMaterialField(field: string, value: unknown): string | undefined {
    switch (field) {
        case 'name':
            return typeof value === 'string' && value.trim().length > 0 ? undefined : 'Material name must be a non-empty string.';
        case 'd0':
        case 'kS0':
            if (isFiniteNumber(value)) {
                return value > 0 ? undefined : `${field} must be a finite number greater than 0.`;
            }
            if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
                return undefined;
            }
            return `${field} must be a positive number or a per-species map.`;
        case 'eD':
        case 'eKS':
            if (isFiniteNumber(value)) {
                return value >= 0 ? undefined : `${field} must be a finite number greater than or equal to 0.`;
            }
            if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
                return undefined;
            }
            return `${field} must be a non-negative number or a per-species map.`;
        case 'solubilityLaw':
            return value === 'sievert' || value === 'henry' || value === 'none'
                ? undefined
                : 'solubilityLaw must be sievert, henry, or none.';
        case 'thermalConductivity':
        case 'density':
        case 'heatCapacity':
            if (isFiniteNumber(value)) {
                return value > 0 ? undefined : `${field} must be a finite number greater than 0.`;
            }
            if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
                const expr = (value as Record<string, unknown>).expr;
                return typeof expr === 'string' && expr.trim().length > 0 ? undefined : `${field} callable needs a non-empty expr.`;
            }
            return `${field} must be a positive number or a callable of T.`;
        default:
            return `${field} is not an editable material field.`;
    }
}

/** Validate one species field value. */
function validateSpeciesField(field: string, value: unknown): string | undefined {
    if (field === 'name') {
        return typeof value === 'string' && value.trim().length > 0 ? undefined : 'Species name must be a non-empty string.';
    }
    if (field === 'mobile') {
        return typeof value === 'boolean' ? undefined : 'mobile must be a boolean.';
    }
    if (field === 'subdomains') {
        if (!Array.isArray(value) || value.length === 0) {
            return 'subdomains must be a non-empty list of volume subdomain ids.';
        }
        if (!value.every((entry) => isPositiveInteger(entry))) {
            return 'subdomains must contain positive integer volume subdomain ids.';
        }
        if (new Set(value).size !== value.length) {
            return 'subdomains must not repeat a volume subdomain id.';
        }
        return undefined;
    }
    return `${field} is not an editable species field.`;
}

/** True for a list of at least two finite, strictly increasing numbers. */
function isStrictlyIncreasingList(value: unknown): value is number[] {
    if (!Array.isArray(value) || value.length < 2) {
        return false;
    }
    for (let index = 0; index < value.length; index += 1) {
        if (!isFiniteNumber(value[index])) {
            return false;
        }
        if (index > 0 && !(value[index] > value[index - 1])) {
            return false;
        }
    }
    return true;
}

/** Validate one mesh field value (structure only; full physics validation runs via validateFestimState). */
function validateMeshField(field: string, value: unknown): string | undefined {
    switch (field) {
        case 'kind':
            return typeof value === 'string' && (MESH_KINDS as readonly string[]).includes(value)
                ? undefined
                : 'Mesh kind must be mesh1d, xdmf, or dolfinx.';
        case 'name':
            return typeof value === 'string' && value.trim().length > 0 ? undefined : 'Mesh name must be a non-empty string.';
        case 'coordinateSystem':
            return typeof value === 'string' && (COORDINATE_SYSTEMS as readonly string[]).includes(value)
                ? undefined
                : 'Coordinate system must be cartesian, cylindrical, or spherical.';
        case 'meshDimension':
            return value === 1 || value === 2 || value === 3 ? undefined : 'Mesh dimension must be 1, 2, or 3.';
        case 'vertices':
            return isStrictlyIncreasingList(value) ? undefined : 'Vertices must be at least two finite, strictly increasing numbers.';
        case 'blocks':
            if (!Array.isArray(value) || value.length === 0) {
                return 'Blocks must be a non-empty list of vertex blocks.';
            }
            return value.every((block) => isStrictlyIncreasingList(block))
                ? undefined
                : 'Each block must be at least two finite, strictly increasing vertices.';
        case 'volumeFile':
        case 'facetFile':
        case 'meshName':
        case 'volumeMeshtagsName':
        case 'surfaceMeshtagsName':
        case 'dolfinxMesh':
            return typeof value === 'string' && value.trim().length > 0 ? undefined : `${field} must be a non-empty string.`;
        case 'gradedRefinement':
            if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
                const type = (value as Record<string, unknown>).type;
                return type === 'uniform' || type === 'linear' ? undefined : 'Graded refinement type must be uniform or linear.';
            }
            return 'gradedRefinement must be an object with a uniform or linear type.';
        default:
            return `${field} is not an editable mesh field.`;
    }
}

/** Validate one enclosure field value (structure only; full physics validation runs via validateFestimState). */
function validateEnclosureField(field: string, value: unknown): string | undefined {
    switch (field) {
        case 'name':
            return typeof value === 'string' && value.trim().length > 0 ? undefined : 'Enclosure name must be a non-empty string.';
        case 'volume':
            return isFiniteNumber(value) && value > 0 ? undefined : 'Enclosure volume must be a finite number greater than 0.';
        case 'temperature':
            if (isFiniteNumber(value)) {
                return value > 0 ? undefined : 'Enclosure temperature must be a finite number greater than 0.';
            }
            if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
                const expr = (value as Record<string, unknown>).expr;
                return typeof expr === 'string' && expr.trim().length > 0
                    ? undefined
                    : 'Enclosure temperature callable needs a non-empty expr.';
            }
            return 'Enclosure temperature must be a positive number or a time-only callable.';
        case 'gasConstant':
            return typeof value === 'string' && (GAS_CONSTANTS as readonly string[]).includes(value)
                ? undefined
                : 'gasConstant must be k_B_SI or R.';
        case 'species':
            if (!Array.isArray(value) || value.length === 0) {
                return 'An enclosure needs at least one gas species.';
            }
            for (const entry of value) {
                if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
                    return 'Every gas species must be an object with a name.';
                }
                const record = entry as Record<string, unknown>;
                if (typeof record.name !== 'string' || record.name.trim().length === 0) {
                    return 'Every gas species needs a name.';
                }
                if (record.initialPressure !== undefined && (!isFiniteNumber(record.initialPressure) || record.initialPressure < 0)) {
                    return 'Gas species initialPressure must be a non-negative number.';
                }
            }
            return undefined;
        case 'surfaces':
            if (!Array.isArray(value)) {
                return 'Enclosure surfaces must be a list of { surfaceId, area } entries.';
            }
            for (const entry of value) {
                if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
                    return 'Enclosure surfaces must be { surfaceId, area } entries with a positive integer id and a positive area.';
                }
                const record = entry as Record<string, unknown>;
                if (!isPositiveInteger(record.surfaceId) || !isFiniteNumber(record.area) || record.area <= 0) {
                    return 'Enclosure surfaces must be { surfaceId, area } entries with a positive integer id and a positive area.';
                }
            }
            return undefined;
        case 'surfaceIds':
            return Array.isArray(value) && value.every((entry) => isPositiveInteger(entry))
                ? undefined
                : 'surfaceIds must be positive integer surface ids.';
        case 'surfaceAreas':
            if (value === null || typeof value !== 'object' || Array.isArray(value)) {
                return 'surfaceAreas must map surface ids to positive areas.';
            }
            for (const area of Object.values(value as Record<string, unknown>)) {
                if (!isFiniteNumber(area) || area <= 0) {
                    return 'surfaceAreas must map surface ids to positive areas.';
                }
            }
            return undefined;
        case 'openings':
            if (!Array.isArray(value)) {
                return 'Enclosure openings must be a list of pump, reservoir, flow-rate, or connection openings.';
            }
            for (const entry of value) {
                if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
                    return 'Every enclosure opening must be an object with a supported kind.';
                }
                const record = entry as Record<string, unknown>;
                if (typeof record.kind !== 'string' || !(ENCLOSURE_OPENING_KINDS as readonly string[]).includes(record.kind)) {
                    return 'Unsupported enclosure opening kind; use pump, reservoir, prescribed-flow-rate, or enclosure-connection.';
                }
                if (record.kind === 'enclosure-connection') {
                    const ids = record.speciesIds;
                    if (!Array.isArray(ids) || ids.length !== 2 || !ids.every((entry) => isPositiveInteger(entry))) {
                        return 'EnclosureConnection needs exactly two gas species.';
                    }
                }
            }
            return undefined;
        case 'volumeId':
            return isPositiveInteger(value) ? undefined : 'volumeId must be a positive integer.';
        case 'speciesIds':
            return Array.isArray(value) && value.every((entry) => isPositiveInteger(entry))
                ? undefined
                : 'speciesIds must be positive integer gas-species ids.';
        default:
            return `${field} is not an editable enclosure field.`;
    }
}

/** Reject raw-file and shell inputs on any authoring request. */
function rawFileError(record: Record<string, unknown>): string | undefined {
    const forbidden = ['modelPy', 'model_py', 'script', 'shell', 'command', 'exec'];
    for (const key of forbidden) {
        if (record[key] !== undefined) {
            return RAW_FILE_MESSAGE;
        }
    }
    return undefined;
}

/** Keep the log tail bounded (last `lines` non-empty lines, capped length). */
export function tailLogText(text: string, lines: number): string {
    const rows = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
    const slice = rows.slice(-lines);
    const joined = slice.join('\n');
    return joined.length > 4000 ? joined.slice(-4000) : joined;
}

/** One SNES/run log triage finding. */
export interface FestimLogFinding {
    severity: 'error' | 'warning' | 'info';
    code: string;
    message: string;
    evidence: string;
    suggestion: string;
}

/**
 * Triage a FESTIM run log tail into severity-coded findings.
 *
 * Thresholds follow the solver troubleshooting guidance: SNES divergence
 * points at timestep/mesh refinement, a zero solution points at the absolute
 * tolerance (with `1e10`/`1e-10` as the common starting point for tritium
 * concentrations), and environment failures point at the selected Python
 * environment. Pure and bounded; never throws.
 */
export function triageFestimLog(logTail: string, state?: FestimState): FestimLogFinding[] {
    const findings: FestimLogFinding[] = [];
    if (logTail.trim().length === 0) {
        return findings;
    }
    const lower = logTail.toLowerCase();
    const firstMatching = (patterns: string[]): string | undefined =>
        logTail.split(/\r?\n/).find((line) => patterns.some((pattern) => line.toLowerCase().includes(pattern)));

    const divergeEvidence = firstMatching(['snes', 'diverged', 'diverge', 'nonlinear', 'not converged', 'convergence']);
    if (divergeEvidence !== undefined || lower.includes('snes')) {
        findings.push({
            severity: 'error',
            code: 'snes-diverge',
            message: 'The nonlinear solver diverged or failed to converge.',
            evidence: divergeEvidence ?? 'SNES failure',
            suggestion:
                'Reduce the initial stepsize and refine the mesh where the residual grows; then confirm the boundary values and temperature are finite.'
        });
    }

    const zeroEvidence = firstMatching(['all zero', 'zero solution', 'all zeros', 'solution is zero']);
    if (zeroEvidence !== undefined) {
        findings.push({
            severity: 'warning',
            code: 'zero-solution',
            message: 'The run produced a zero solution.',
            evidence: zeroEvidence,
            suggestion:
                'Check the absolute tolerance for the concentration magnitude; `atol=1e10` with `rtol=1e-10` is a common starting point for tritium concentrations.'
        });
    }

    const importEvidence = firstMatching(['modulenotfounderror', 'importerror', 'no module named']);
    if (importEvidence !== undefined) {
        findings.push({
            severity: 'error',
            code: 'missing-environment',
            message: 'The run environment is missing a package.',
            evidence: importEvidence,
            suggestion: 'Select a Python environment with FESTIM and DOLFINx installed, then run again.'
        });
    }

    const eigenEvidence = firstMatching(['nan', 'inf']);
    if (eigenEvidence !== undefined && findings.length === 0) {
        findings.push({
            severity: 'error',
            code: 'non-finite-values',
            message: 'The log reports non-finite values.',
            evidence: eigenEvidence,
            suggestion: 'Check boundary values, sources, and the temperature for overflow or invalid inputs.'
        });
    }

    const stepsize = state?.settings?.stepsize?.initialValue;
    if (findings.length === 0 && stepsize !== undefined) {
        findings.push({
            severity: 'info',
            code: 'log-tail-ok',
            message: 'No solver failure patterns matched the log tail.',
            evidence: tailLogText(logTail, 1) || 'log tail',
            suggestion: `Stepsize starts at ${stepsize} s; tighten tolerances only when concentrations are far from zero.`
        });
    }

    return findings.slice(0, 8);
}

/** Count entries by kind for a small inventory. */
function countByKind(entries: ReadonlyArray<{ kind: string }>): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const entry of entries) {
        counts[entry.kind] = (counts[entry.kind] ?? 0) + 1;
    }
    return counts;
}

/** Loose enclosure shape (the extended authoring fields are schema-owned; reads stay structural). */
interface CapabilityEnclosure {
    id?: number;
    name?: string;
    volume?: number;
    species?: Array<{ name?: string }>;
    openings?: Array<{ kind?: string }>;
}

/** Loose interface shape (the extended authoring fields are schema-owned; reads stay structural). */
interface CapabilityInterface {
    id?: number;
    name?: string;
    subdomains?: number[];
    method?: string;
    mode?: string;
    kPlus?: number;
    kMinus?: number;
}

/**
 * In-memory active-case holder shared with the context contribution.
 *
 * The shell keeps the active `.nuke-festim` path in memory; the dashboard
 * state manager carries the same path, and the context contribution prefers
 * the state manager's project path.
 */
@injectable()
export class FestimActiveCase {
    private readonly changeEmitter = new Emitter<void>();

    readonly onDidChange: Event<void> = this.changeEmitter.event;

    private activePath?: string;

    /** Currently active project path, if any. */
    get activeCasePath(): string | undefined {
        return this.activePath;
    }

    /** Set the active project path, firing when the value changes. */
    setActiveCasePath(value: string | undefined): void {
        if (this.activePath === value) {
            return;
        }
        this.activePath = value;
        this.changeEmitter.fire();
    }

    /** Clear the active project path. */
    clear(): void {
        this.setActiveCasePath(undefined);
    }
}

/**
 * Register the FESTIM capabilities with the nuke-core registry.
 *
 * The contribution is injectable through the frontend module and keeps its
 * dependencies explicit so it stays testable with a fake registry and no
 * Theia boot. When the state manager is present, handlers summarize,
 * validate, triage, preview, and apply the loaded case; without it every
 * handler resolves `ok: false` so the pre-case fixture stays stable.
 */
@injectable()
export class FestimCapabilities implements NukeCapabilityContribution {
    private readonly proposals: FestimChangeProposalService;

    constructor(
        @inject(FestimActiveCase) protected readonly activeCase: FestimActiveCase,
        @inject(FestimStateManager) @optional() protected readonly stateManager?: FestimStateManager,
        @inject(FileService) @optional() protected readonly fileService?: FileService,
        @inject(FestimChangeProposalService) @optional() proposalService?: FestimChangeProposalService,
        @inject(NukeUndoService) @optional() protected readonly undoService?: NukeUndoService,
        @inject(FestimAiChangeHistory) @optional() protected readonly changeHistory?: FestimAiChangeHistory,
        @inject(FestimCfdExplainContextService) @optional() cfdExplainContext?: FestimCfdExplainContextService,
        @inject(FestimCadExplainContextService) @optional() cadExplainContext?: FestimCadExplainContextService
    ) {
        this.proposals = proposalService ?? new FestimChangeProposalService();
        this.cfdExplainContext = cfdExplainContext ?? new FestimCfdExplainContextService();
        this.cadExplainContext = cadExplainContext ?? new FestimCadExplainContextService();
    }

    private readonly cfdExplainContext: FestimCfdExplainContextService;
    private readonly cadExplainContext: FestimCadExplainContextService;

    registerCapabilities(registry: NukeCapabilityRegistry): void {
        registry.register({
            id: SUMMARIZE_CASE,
            title: 'Summarize FESTIM case',
            description:
                'Summarize the active FESTIM case: project path, input counts, and mesh and solver settings. Uses the loaded case unless an absolute workspace path is supplied.',
            category: ['FESTIM', 'Project'],
            inputSchema: {
                type: 'object',
                properties: {
                    casePath: {
                        type: 'string',
                        description: 'Absolute .nuke-festim path. Defaults to the loaded case.'
                    }
                },
                additionalProperties: false
            },
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.summarizeCase(input, context)
        });

        registry.register({
            id: VALIDATE_CASE,
            title: 'Validate FESTIM case',
            description: 'Validate the active FESTIM case and return schema and semantic findings with severity codes and fixes.',
            category: ['FESTIM', 'Project'],
            inputSchema: {
                type: 'object',
                properties: {
                    casePath: {
                        type: 'string',
                        description: 'Absolute .nuke-festim path. Defaults to the loaded case.'
                    },
                    level: {
                        type: 'string',
                        enum: ['basic', 'standard', 'strict'],
                        default: 'standard'
                    }
                },
                additionalProperties: false
            },
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.validateCase(input, context)
        });

        registry.register({
            id: GET_RUN_STATUS,
            title: 'Get FESTIM run status',
            description:
                'Report the FESTIM run state for the active case directory and return a bounded log tail. Never starts, cancels, or restarts a run.',
            category: ['FESTIM', 'Project'],
            inputSchema: {
                type: 'object',
                properties: {
                    workingDirectory: {
                        type: 'string',
                        description: 'Absolute run directory. Defaults to the case directory.'
                    },
                    logLines: {
                        type: 'integer',
                        minimum: 1,
                        maximum: 200,
                        default: 40
                    }
                },
                additionalProperties: false
            },
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.getRunStatus(input, context)
        });

        registry.register({
            id: DIAGNOSE_RUN,
            title: 'Diagnose FESTIM run',
            description: 'Triage the active FESTIM run from its log tail into read-only, severity-coded findings with evidence.',
            category: ['FESTIM', 'Project'],
            inputSchema: {
                type: 'object',
                properties: {
                    workingDirectory: {
                        type: 'string',
                        description: 'Absolute run directory. Defaults to the case directory.'
                    },
                    logLines: {
                        type: 'integer',
                        minimum: 1,
                        maximum: 200,
                        default: 80
                    }
                },
                additionalProperties: false
            },
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.diagnoseRun(input, context)
        });

        registry.register({
            id: EXPLAIN_FINDING,
            title: 'Explain FESTIM finding',
            description:
                'Return the matching validation or run-log finding with its cause, suggested fix, and relevant state slice. Never changes the case or the run.',
            category: ['FESTIM', 'Project'],
            inputSchema: EXPLAIN_FINDING_INPUT_SCHEMA,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.explainFinding(input, context)
        });

        registry.register({
            id: SUMMARIZE_RUN,
            title: 'Summarize FESTIM run',
            description:
                'Summarize recorded run history, the latest CSV export summary, and a bounded log tail with read-only triage findings. Never starts, cancels, or changes a run.',
            category: ['FESTIM', 'Project'],
            inputSchema: SUMMARIZE_RUN_INPUT_SCHEMA,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.summarizeRun(input, context)
        });

        registry.register({
            id: COMPARE_RUNS,
            title: 'Compare FESTIM runs',
            description:
                'Compare two recorded runs per export with latest values, deltas, relative change, missing rows, and the 5% tolerance flag. Never changes the case or the history.',
            category: ['FESTIM', 'Project'],
            inputSchema: COMPARE_RUNS_INPUT_SCHEMA,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.compareRecordedRuns(input, context)
        });

        registry.register({
            id: EXPLAIN_CFD_IMPORT,
            title: 'Explain CFD import',
            description:
                'Return bounded, redacted evidence for the active OpenFOAM CFD handoff preview — case file name, field ranges and units, the D_eff derivation inputs, the patch-to-surface mapping, the same-mesh verdict, and preview findings — so the import can be explained without re-reading the case. Read-only; never writes the mesh, checkpoint, or case.',
            category: ['FESTIM', 'Mesh'],
            inputSchema: {
                type: 'object',
                properties: {},
                additionalProperties: false
            },
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.explainCfdImport(input, context)
        });

        registry.register({
            id: EXPLAIN_CAD_IMPORT,
            title: 'Explain CAD import',
            description:
                'Return bounded, redacted evidence for the last CAD mesh import — source CAD document name, region/volume and surface tags with materials and surface roles, the mesh quality summary, the planned FESTIM scaffold, and import warnings — so the import can be explained without re-reading the CAD document or handoff. Read-only; never meshes or writes the case.',
            category: ['FESTIM', 'Mesh'],
            inputSchema: {
                type: 'object',
                properties: {},
                additionalProperties: false
            },
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.explainCadImport(input, context)
        });

        registry.register({
            id: PREVIEW_FESTIM,
            title: 'Preview FESTIM change',
            description:
                'Validate proposed materials, species, boundary-condition, or settings edits against the loaded case, return a before/after diff, and store an in-memory proposal without changing state. Never authors raw model.py or shell commands.',
            category: ['FESTIM', 'Project'],
            inputSchema: FESTIM_PREVIEW_INPUT_SCHEMA,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.previewFestimChange(input, context)
        });

        registry.register({
            id: APPLY_FESTIM,
            title: 'Apply FESTIM change',
            description:
                'Apply a previously previewed FESTIM change by proposal id, reject stale or cross-domain previews, and register a scoped in-memory undo. Requires explicit confirmation.',
            category: ['FESTIM', 'Project'],
            inputSchema: FESTIM_APPLY_INPUT_SCHEMA,
            risk: 'write',
            annotations: deriveAnnotations('write'),
            requiresConfirmation: true,
            undoable: true,
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.applyFestimChange(input, context)
        });

        registry.register({
            id: PREVIEW_MATERIAL,
            title: 'Preview FESTIM material change',
            description:
                'Validate proposed FESTIM material additions, updates, and removals, return a before/after diff, and store an in-memory proposal without changing state.',
            category: ['FESTIM', 'Materials'],
            inputSchema: FESTIM_PREVIEW_INPUT_SCHEMA,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.previewMaterialChange(input, context)
        });

        registry.register({
            id: APPLY_MATERIAL,
            title: 'Apply FESTIM material change',
            description:
                'Apply a previously previewed FESTIM material change, reject stale or cross-domain previews, and register a scoped in-memory undo. Requires explicit confirmation.',
            category: ['FESTIM', 'Materials'],
            inputSchema: FESTIM_APPLY_INPUT_SCHEMA,
            risk: 'write',
            annotations: deriveAnnotations('write'),
            requiresConfirmation: true,
            undoable: true,
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.applyMaterialChange(input, context)
        });

        registry.register({
            id: PREVIEW_SPECIES,
            title: 'Preview FESTIM species change',
            description:
                'Validate proposed FESTIM species additions, updates, and removals, return a before/after diff, and store an in-memory proposal without changing state.',
            category: ['FESTIM', 'Species'],
            inputSchema: FESTIM_PREVIEW_INPUT_SCHEMA,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.previewSpeciesChange(input, context)
        });

        registry.register({
            id: APPLY_SPECIES,
            title: 'Apply FESTIM species change',
            description:
                'Apply a previously previewed FESTIM species change, reject stale or cross-domain previews, and register a scoped in-memory undo. Requires explicit confirmation.',
            category: ['FESTIM', 'Species'],
            inputSchema: FESTIM_APPLY_INPUT_SCHEMA,
            risk: 'write',
            annotations: deriveAnnotations('write'),
            requiresConfirmation: true,
            undoable: true,
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.applySpeciesChange(input, context)
        });

        registry.register({
            id: PREVIEW_BC,
            title: 'Preview FESTIM boundary-condition change',
            description:
                'Validate proposed FESTIM boundary-condition additions, updates, and removals, return a before/after diff, and store an in-memory proposal without changing state.',
            category: ['FESTIM', 'Boundary Conditions'],
            inputSchema: FESTIM_PREVIEW_INPUT_SCHEMA,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.previewBcChange(input, context)
        });

        registry.register({
            id: APPLY_BC,
            title: 'Apply FESTIM boundary-condition change',
            description:
                'Apply a previously previewed FESTIM boundary-condition change, reject stale or cross-domain previews, and register a scoped in-memory undo. Requires explicit confirmation.',
            category: ['FESTIM', 'Boundary Conditions'],
            inputSchema: FESTIM_APPLY_INPUT_SCHEMA,
            risk: 'write',
            annotations: deriveAnnotations('write'),
            requiresConfirmation: true,
            undoable: true,
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.applyBcChange(input, context)
        });

        registry.register({
            id: PREVIEW_SETTINGS,
            title: 'Preview FESTIM settings change',
            description:
                'Validate proposed FESTIM solver settings edits, return a before/after diff, and store an in-memory proposal without changing state.',
            category: ['FESTIM', 'Settings'],
            inputSchema: FESTIM_PREVIEW_INPUT_SCHEMA,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.previewSettingsChange(input, context)
        });

        registry.register({
            id: APPLY_SETTINGS,
            title: 'Apply FESTIM settings change',
            description:
                'Apply a previously previewed FESTIM settings change, reject stale previews, and register a scoped in-memory undo. Requires explicit confirmation.',
            category: ['FESTIM', 'Settings'],
            inputSchema: FESTIM_APPLY_INPUT_SCHEMA,
            risk: 'write',
            annotations: deriveAnnotations('write'),
            requiresConfirmation: true,
            undoable: true,
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.applySettingsChange(input, context)
        });

        registry.register({
            id: PREVIEW_MESH,
            title: 'Preview FESTIM mesh change',
            description:
                'Validate proposed FESTIM mesh kind, XDMF volume/facet files, tag names, vertices, graded refinement, and coordinate-system edits, return a before/after diff, and store an in-memory proposal without changing state.',
            category: ['FESTIM', 'Mesh'],
            inputSchema: FESTIM_PREVIEW_INPUT_SCHEMA,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.previewMeshChange(input, context)
        });

        registry.register({
            id: APPLY_MESH,
            title: 'Apply FESTIM mesh change',
            description:
                'Apply a previously previewed FESTIM mesh change, reject stale or cross-domain previews, and register a scoped in-memory undo. Requires explicit confirmation.',
            category: ['FESTIM', 'Mesh'],
            inputSchema: FESTIM_APPLY_INPUT_SCHEMA,
            risk: 'write',
            annotations: deriveAnnotations('write'),
            requiresConfirmation: true,
            undoable: true,
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.applyMeshChange(input, context)
        });

        registry.register({
            id: PREVIEW_ENCLOSURE,
            title: 'Preview FESTIM enclosure change',
            description:
                'Validate proposed FESTIM enclosure entries (volume, gas species, temperature, surfaces, openings, gas constant), return a before/after diff, and store an in-memory proposal without changing state.',
            category: ['FESTIM', 'Enclosures'],
            inputSchema: FESTIM_PREVIEW_INPUT_SCHEMA,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.previewEnclosureChange(input, context)
        });

        registry.register({
            id: APPLY_ENCLOSURE,
            title: 'Apply FESTIM enclosure change',
            description:
                'Apply a previously previewed FESTIM enclosure change, reject stale or cross-domain previews, and register a scoped in-memory undo. Requires explicit confirmation.',
            category: ['FESTIM', 'Enclosures'],
            inputSchema: FESTIM_APPLY_INPUT_SCHEMA,
            risk: 'write',
            annotations: deriveAnnotations('write'),
            requiresConfirmation: true,
            undoable: true,
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.applyEnclosureChange(input, context)
        });

        registry.register({
            id: SUGGEST_FINDING_FIX,
            title: 'Preview FESTIM finding fix',
            description:
                'Validate model-proposed schema edits for one validation finding, scoped to the finding category (materials, species, boundary conditions, settings, mesh, enclosures, sources, initial conditions, temperature, heat/coupled problems, drift terms, interfaces, or exports), return a before/after changeSet, and store an in-memory proposal without changing state. Never authors raw model.py or shell commands.',
            category: ['FESTIM', 'Project'],
            inputSchema: SUGGEST_FINDING_FIX_INPUT_SCHEMA,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.suggestFindingFix(input, context)
        });

        registry.register({
            id: APPLY_FINDING_FIX,
            title: 'Apply FESTIM finding fix',
            description:
                'Apply a previously previewed finding fix by proposal id, reject stale or cross-domain proposals, and register a scoped in-memory undo. Requires explicit confirmation.',
            category: ['FESTIM', 'Project'],
            inputSchema: FESTIM_APPLY_INPUT_SCHEMA,
            risk: 'write',
            annotations: deriveAnnotations('write'),
            requiresConfirmation: true,
            undoable: true,
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.applyFindingFix(input, context)
        });

        registry.register({
            id: PREVIEW_SCOPED_CHANGE,
            title: 'Preview FESTIM scoped change',
            description:
                'Validate proposed source, initial-condition, temperature, heat/coupled-problem, drift, interface, manifold, or export edits, return a before/after diff, and store an in-memory proposal without changing state. Never authors raw model.py or shell commands.',
            category: ['FESTIM', 'Project'],
            inputSchema: SCOPED_CHANGE_PREVIEW_INPUT_SCHEMA,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.previewGenericScopedChange(input, context)
        });

        registry.register({
            id: APPLY_SCOPED_CHANGE,
            title: 'Apply FESTIM scoped change',
            description:
                'Apply a previously previewed source, initial-condition, temperature, heat/coupled-problem, drift, interface, manifold, or export change by proposal id, reject stale or cross-domain previews, and register a scoped in-memory undo. Requires explicit confirmation.',
            category: ['FESTIM', 'Project'],
            inputSchema: FESTIM_APPLY_INPUT_SCHEMA,
            risk: 'write',
            annotations: deriveAnnotations('write'),
            requiresConfirmation: true,
            undoable: true,
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.applyGenericScopedChange(input, context)
        });
    }

    /** Resolve the active project path (explicit path wins over the loaded case). */
    protected resolveActivePath(casePath: string | undefined): string | undefined {
        return casePath ?? this.stateManager?.projectPath ?? this.activeCase.activeCasePath;
    }

    protected async readRunLogTail(
        workingDirectory: string,
        lines: number
    ): Promise<{ logTail: string; logFile?: string; artifacts: string[] }> {
        const artifacts: string[] = [];
        let logTail = '';
        let logFile: string | undefined;
        if (this.fileService === undefined) {
            return { logTail, artifacts };
        }
        try {
            const entries = await this.fileService.resolve(new URI(workingDirectory));
            if (entries.children !== undefined) {
                for (const child of entries.children) {
                    const name = child.resource.path.base;
                    artifacts.push(name);
                }
            }
        } catch {
            return { logTail, logFile, artifacts };
        }
        for (const candidate of RUN_LOG_CANDIDATES) {
            try {
                const content = await this.fileService.readFile(new URI(path.join(workingDirectory, candidate)));
                logTail = tailLogText(content.value.toString(), lines);
                logFile = candidate;
                break;
            } catch {
                continue;
            }
        }
        return { logTail, logFile, artifacts: artifacts.slice(0, 20) };
    }

    /** Read bounded CSV artifacts for the export summary; unreadable or oversized files are skipped. */
    protected async readRunCsvSources(workingDirectory: string): Promise<FestimSummaryCsvSource[]> {
        if (this.fileService === undefined) {
            return [];
        }
        let children: Array<{ name: string; size?: number }> = [];
        try {
            const entries = await this.fileService.resolve(new URI(workingDirectory));
            children = (entries.children ?? []).map((child) => ({
                name: child.resource.path.base,
                size: (child as { size?: number }).size
            }));
        } catch {
            return [];
        }
        const sources: FestimSummaryCsvSource[] = [];
        for (const child of children) {
            if (sources.length >= MAX_RUN_SUMMARY_CSV_FILES) {
                break;
            }
            if (!child.name.toLowerCase().endsWith('.csv')) {
                continue;
            }
            if (child.size !== undefined && child.size > MAX_RUN_SUMMARY_CSV_BYTES) {
                continue;
            }
            const sourcePath = path.join(workingDirectory, child.name);
            try {
                const content = await this.fileService.readFile(new URI(sourcePath));
                const text = content.value.toString();
                if (text.length > MAX_RUN_SUMMARY_CSV_BYTES) {
                    continue;
                }
                sources.push({ path: sourcePath, csv: text });
            } catch {
                continue;
            }
        }
        return sources;
    }

    protected summarizeCase(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        try {
            const casePath = readNonEmptyString(asRecord(input).casePath);
            const pathError = validateCasePath('casePath', casePath, context);
            if (pathError) {
                return Promise.resolve({ ok: false, message: pathError });
            }
            if (this.stateManager === undefined) {
                return Promise.resolve({ ok: false, message: NO_CASE_MESSAGE });
            }
            const active = this.resolveActivePath(casePath);
            if (!active) {
                return Promise.resolve({ ok: false, message: NO_CASE_MESSAGE });
            }
            if (casePath !== undefined && this.stateManager.projectPath !== undefined && casePath !== this.stateManager.projectPath) {
                return Promise.resolve({
                    ok: false,
                    message: 'casePath is not the loaded case; open the file to inspect it.',
                    data: { activeCase: this.stateManager.projectPath }
                });
            }
            const state = this.stateManager.getState();
            const mesh = state.mesh[0];
            const vertices = mesh?.vertices ?? [];
            const dictMaterials = state.materials.filter(
                (material) =>
                    (typeof material.d0 === 'object' && material.d0 !== null) ||
                    (typeof material.eD === 'object' && material.eD !== null) ||
                    (typeof material.kS0 === 'object' && material.kS0 !== null) ||
                    (typeof material.eKS === 'object' && material.eKS !== null)
            ).length;
            const mobileSpecies = state.species.filter((species) => species.mobile).length;
            const immobileSpecies = state.species.length - mobileSpecies;
            const enclosures = Array.isArray(state.enclosures) ? (state.enclosures as unknown as CapabilityEnclosure[]) : [];
            const interfaces = Array.isArray(state.interfaces) ? (state.interfaces as unknown as CapabilityInterface[]) : [];
            const manifolds = Array.isArray(state.subdomains) ? state.subdomains.filter((entry) => entry.dim !== undefined) : [];
            const data = {
                activeCase: this.stateManager.projectPath ?? active,
                projectName: state.metadata.name,
                counts: {
                    mesh: state.mesh.length,
                    materials: state.materials.length,
                    species: state.species.length,
                    reactions: state.reactions.length,
                    sources: state.sources.length,
                    initialConditions: state.initialConditions.length,
                    boundaryConditions: state.boundaryConditions.length,
                    driftTerms: (state.driftTerms ?? []).length,
                    heatProblems: state.heatProblem.length,
                    coupledProblems: state.coupledProblem.length,
                    exports: state.exports.length,
                    enclosures: enclosures.length,
                    interfaces: interfaces.length,
                    manifolds: manifolds.length
                },
                mesh: {
                    kind: mesh?.kind ?? 'none',
                    coordinateSystem: mesh?.coordinateSystem ?? 'cartesian',
                    vertexCount: vertices.length,
                    cellCount: Math.max(0, vertices.length - 1)
                },
                materials: state.materials.map((material) => ({
                    id: material.id,
                    name: material.name,
                    solubilityLaw: material.solubilityLaw ?? 'none',
                    d0: typeof material.d0 === 'number' ? material.d0 : undefined,
                    eD: typeof material.eD === 'number' ? material.eD : undefined,
                    dictForm:
                        (typeof material.d0 === 'object' && material.d0 !== null) ||
                        (typeof material.eD === 'object' && material.eD !== null) ||
                        (typeof material.kS0 === 'object' && material.kS0 !== null) ||
                        (typeof material.eKS === 'object' && material.eKS !== null)
                            ? true
                            : undefined,
                    thermalConductivity: material.thermalConductivity
                })),
                species: state.species.map((species) => ({ id: species.id, name: species.name, mobile: species.mobile })),
                speciesKinds: { mobile: mobileSpecies, immobile: immobileSpecies },
                materialsDict: dictMaterials,
                reactions: state.reactions.map((reaction) => ({ kind: reaction.kind })),
                reactionsByKind: countByKind(state.reactions),
                sources: countByKind(state.sources),
                sourceEntries: state.sources.map((entry) => ({
                    id: entry.id,
                    kind: entry.kind,
                    ...(entry.name !== undefined ? { name: entry.name } : {}),
                    ...(entry.volumeId !== undefined ? { volumeId: entry.volumeId } : {}),
                    ...(entry.speciesId !== undefined ? { speciesId: entry.speciesId } : {})
                })),
                initialConditionEntries: state.initialConditions.map((entry) => ({
                    id: entry.id,
                    kind: entry.kind,
                    ...(entry.name !== undefined ? { name: entry.name } : {}),
                    ...(entry.volumeId !== undefined ? { volumeId: entry.volumeId } : {}),
                    ...(entry.speciesId !== undefined ? { speciesId: entry.speciesId } : {})
                })),
                temperature: state.temperature.length === 0 ? 'none' : state.temperature[0].kind,
                temperatureEntries: state.temperature.map((entry) => ({
                    id: entry.id,
                    kind: entry.kind,
                    value: entry.kind === 'constant' ? entry.value : undefined
                })),
                heatProblem: state.heatProblem.length > 0,
                heatProblems: state.heatProblem.map((entry) => ({
                    id: entry.id,
                    ...(entry.name !== undefined ? { name: entry.name } : {}),
                    transient: entry.transient
                })),
                coupledProblem: state.coupledProblem.length > 0,
                coupledProblems: state.coupledProblem.map((entry) => ({
                    id: entry.id,
                    ...(entry.name !== undefined ? { name: entry.name } : {}),
                    ...(entry.nonMatchingMeshes !== undefined ? { nonMatchingMeshes: entry.nonMatchingMeshes } : {})
                })),
                driftTerms: (state.driftTerms ?? []).map((entry) => ({
                    id: entry.id,
                    kind: entry.kind,
                    ...(entry.name !== undefined ? { name: entry.name } : {}),
                    ...(entry.speciesId !== undefined ? { speciesId: entry.speciesId } : {}),
                    ...(entry.subdomainId !== undefined ? { subdomainId: entry.subdomainId } : {})
                })),
                boundaryConditions: countByKind(state.boundaryConditions),
                boundaryConditionEntries: state.boundaryConditions.map((entry) => ({
                    id: entry.id,
                    kind: entry.kind,
                    ...(entry.name !== undefined ? { name: entry.name } : {}),
                    ...(entry.subdomainId !== undefined ? { subdomainId: entry.subdomainId } : {}),
                    ...(entry.speciesId !== undefined ? { speciesId: entry.speciesId } : {})
                })),
                settings: {
                    atol: state.settings.atol,
                    rtol: state.settings.rtol,
                    maxIterations: state.settings.maxIterations,
                    transient: state.settings.transient,
                    elementDegree: state.settings.elementDegree,
                    elementImmobile: state.settings.elementImmobile ?? 'CG',
                    convergenceCriterion: state.settings.convergenceCriterion,
                    stepsizeInitialValue: state.settings.stepsize?.initialValue,
                    showProgressBar: state.settings.showProgressBar
                },
                exports: state.exports.map((entry) => ({ id: entry.id, kind: entry.kind, filename: entry.filename })),
                exportsByKind: countByKind(state.exports),
                enclosures: enclosures.map((enclosure) => ({
                    id: enclosure.id,
                    name: enclosure.name,
                    volume: enclosure.volume,
                    gasSpecies: (enclosure.species ?? []).map((entry) => entry.name),
                    openings: countByKind((enclosure.openings ?? []).map((opening) => ({ kind: opening.kind ?? 'unknown' })))
                })),
                interfaces: interfaces.map((entry) => ({
                    id: entry.id,
                    name: entry.name,
                    mode: entry.mode ?? 'lte',
                    method: entry.method,
                    subdomains: entry.subdomains ?? [],
                    kPlus: entry.kPlus,
                    kMinus: entry.kMinus
                })),
                manifolds: manifolds.map((entry) => ({ id: entry.id, kind: entry.kind, dim: entry.dim }))
            };
            return Promise.resolve({
                ok: true,
                data,
                message: `FESTIM case ${state.metadata.name}: ${state.mesh.length} mesh, ${state.materials.length} material(s), ${state.species.length} species, ${state.reactions.length} reaction(s), ${state.boundaryConditions.length} boundary condition(s), ${state.exports.length} export(s), ${enclosures.length} enclosure(s), ${interfaces.length} interface(s), ${manifolds.length} manifold(s).`
            });
        } catch (error) {
            return Promise.resolve({ ok: false, message: errorMessage(error) });
        }
    }

    protected validateCase(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        try {
            const casePath = readNonEmptyString(asRecord(input).casePath);
            const pathError = validateCasePath('casePath', casePath, context);
            if (pathError) {
                return Promise.resolve({ ok: false, message: pathError });
            }
            if (this.stateManager === undefined) {
                return Promise.resolve({ ok: false, message: NO_CASE_MESSAGE });
            }
            const active = this.resolveActivePath(casePath);
            if (!active) {
                return Promise.resolve({ ok: false, message: NO_CASE_MESSAGE });
            }
            if (casePath !== undefined && this.stateManager.projectPath !== undefined && casePath !== this.stateManager.projectPath) {
                return Promise.resolve({
                    ok: false,
                    message: 'casePath is not the loaded case; open the file to inspect it.',
                    data: { activeCase: this.stateManager.projectPath }
                });
            }
            const state = this.stateManager.getState();
            const result = validateFestimState(state);
            const { errors, warnings } = result.summary;
            if (result.valid) {
                return Promise.resolve({
                    ok: true,
                    data: result,
                    message: `Validation passed with ${warnings} warning(s).`
                });
            }
            return Promise.resolve({
                ok: false,
                data: result,
                message: `Validation failed with ${errors} error(s) and ${warnings} warning(s).`
            });
        } catch (error) {
            return Promise.resolve({ ok: false, message: errorMessage(error) });
        }
    }

    protected async getRunStatus(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        try {
            const record = asRecord(input);
            const workingDirectory = readNonEmptyString(record.workingDirectory);
            const pathError = validateCasePath('workingDirectory', workingDirectory, context);
            if (pathError) {
                return { ok: false, message: pathError };
            }
            if (this.stateManager === undefined) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            const active = this.stateManager.projectPath ?? this.activeCase.activeCasePath;
            if (!active && workingDirectory === undefined) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            const resolvedDirectory = workingDirectory ?? (active !== undefined ? path.dirname(active) : undefined);
            if (resolvedDirectory === undefined) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            const lines = readLogLines(record.logLines, 40);
            const { logTail, logFile, artifacts } = await this.readRunLogTail(resolvedDirectory, lines);
            return {
                ok: true,
                data: {
                    running: false,
                    workingDirectory: resolvedDirectory,
                    logFile,
                    logTail,
                    artifacts,
                    exports: this.stateManager.getState().exports.map((entry) => entry.kind)
                },
                message: logTail.length > 0 ? `Log tail from ${logFile ?? 'run log'}.` : 'No run log found in the working directory.'
            };
        } catch (error) {
            return { ok: false, message: errorMessage(error) };
        }
    }

    protected async diagnoseRun(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        try {
            const record = asRecord(input);
            const workingDirectory = readNonEmptyString(record.workingDirectory);
            const pathError = validateCasePath('workingDirectory', workingDirectory, context);
            if (pathError) {
                return { ok: false, message: pathError };
            }
            if (this.stateManager === undefined) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            const active = this.stateManager.projectPath ?? this.activeCase.activeCasePath;
            if (!active && workingDirectory === undefined) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            const resolvedDirectory = workingDirectory ?? (active !== undefined ? path.dirname(active) : undefined);
            if (resolvedDirectory === undefined) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            const lines = readLogLines(record.logLines, 80);
            const { logTail, logFile } = await this.readRunLogTail(resolvedDirectory, lines);
            const state = this.stateManager.getState();
            const findings = triageFestimLog(logTail, state);
            return {
                ok: true,
                data: {
                    running: false,
                    workingDirectory: resolvedDirectory,
                    logFile,
                    logTail,
                    errorCount: findings.filter((finding) => finding.severity === 'error').length,
                    warningCount: findings.filter((finding) => finding.severity === 'warning').length,
                    findings
                },
                message:
                    findings.length > 0
                        ? `Triaged ${findings.length} finding(s) from the run log tail.`
                        : 'No run log found; no findings to report. Check the working directory or run the case.'
            };
        } catch (error) {
            return { ok: false, message: errorMessage(error) };
        }
    }

    /**
     * Explain one validation or run-log finding: cause, suggested fix, and the
     * state slice the finding names. Read-only; never mutates the case.
     */
    protected async explainFinding(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        try {
            const record = readRecord(input);
            const finding = readFestimFinding(record['finding'] ?? record);
            const casePath = readNonEmptyString(record['casePath']);
            const workingDirectory = readNonEmptyString(record['workingDirectory']);
            for (const [field, value] of [
                ['casePath', casePath],
                ['workingDirectory', workingDirectory]
            ] as const) {
                const pathError = validateCasePath(field, value, context);
                if (pathError) {
                    return { ok: false, message: pathError };
                }
            }
            if (this.stateManager === undefined) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            const active = this.resolveActivePath(casePath);
            if (!active) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            if (casePath !== undefined && this.stateManager.projectPath !== undefined && casePath !== this.stateManager.projectPath) {
                return { ok: false, message: 'casePath is not the loaded case; open the file to inspect it.' };
            }
            const state = this.stateManager.getState();
            const validation = validateFestimState(state);
            const issue = validation.issues.find((candidate) => findingMatchesIssue(finding, candidate));
            if (issue !== undefined) {
                const stateSlice = readFestimStateSlice(state, issue.path);
                return {
                    ok: true,
                    data: {
                        source: 'validation',
                        finding: issue,
                        cause: issue.message,
                        suggestion: issue.suggestion,
                        stateSlice,
                        validation: summarizeValidationResult(validation),
                        provenance: {
                            casePath: active,
                            source: 'validation',
                            matchedBy: finding.code !== undefined ? 'code' : finding.path !== undefined ? 'path' : 'message'
                        }
                    },
                    message: `Explained ${issue.code ?? issue.category}: ${issue.message}`
                };
            }
            const resolvedDirectory = workingDirectory ?? path.dirname(active);
            const lines = readLogLines(record['logLines'], 80);
            const { logTail, logFile } = await this.readRunLogTail(resolvedDirectory, lines);
            const runFinding = triageFestimLog(logTail, state).find((candidate) => findingMatchesLogFinding(finding, candidate));
            if (runFinding !== undefined) {
                const slicePath =
                    runFinding.code === 'snes-diverge' || runFinding.code === 'zero-solution' || runFinding.code === 'log-tail-ok'
                        ? 'settings'
                        : runFinding.code === 'non-finite-values'
                          ? 'boundaryConditions'
                          : undefined;
                return {
                    ok: true,
                    data: {
                        source: 'run',
                        finding: runFinding,
                        cause: runFinding.message,
                        suggestion: runFinding.suggestion,
                        stateSlice: readFestimStateSlice(state, slicePath),
                        logFile,
                        logTail,
                        workingDirectory: resolvedDirectory,
                        provenance: {
                            casePath: active,
                            source: 'run',
                            matchedBy: finding.code !== undefined ? 'code' : 'message'
                        }
                    },
                    message: `Explained run finding ${runFinding.code}: ${runFinding.message}`
                };
            }
            return {
                ok: false,
                data: {
                    validation: summarizeValidationResult(validation),
                    codes: validation.issues
                        .map((entry) => entry.code)
                        .filter((code): code is string => code !== undefined)
                        .slice(0, 20)
                },
                message: 'No matching finding on the active case. Run validateCase or diagnoseRun first, then explain the returned finding.'
            };
        } catch (error) {
            return { ok: false, message: errorMessage(error) };
        }
    }

    /**
     * Summarize recorded runs, the latest export summary, and a bounded log
     * tail. Read-only; never starts, cancels, or changes a run.
     */
    protected async summarizeRun(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        try {
            const record = readRecord(input);
            const workingDirectory = readNonEmptyString(record['workingDirectory']);
            const pathError = validateCasePath('workingDirectory', workingDirectory, context);
            if (pathError) {
                return { ok: false, message: pathError };
            }
            if (this.stateManager === undefined || !this.stateManager.hasProject) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            const rawRunId = record['runId'];
            if (rawRunId !== undefined && !isPositiveInteger(rawRunId)) {
                return { ok: false, message: 'runId must be a positive integer.' };
            }
            const state = this.stateManager.getState();
            const history = state.runHistory ?? [];
            let selected: FestimRunHistoryEntry | undefined;
            if (isPositiveInteger(rawRunId)) {
                selected = history.find((entry) => entry.id === rawRunId);
                if (selected === undefined) {
                    return { ok: false, message: `Run ${rawRunId} is not in the recorded run history.` };
                }
            } else {
                selected = history[history.length - 1];
            }
            const active = this.stateManager.projectPath ?? this.activeCase.activeCasePath;
            const resolvedDirectory = workingDirectory ?? (active !== undefined ? path.dirname(active) : undefined);
            const lines = readLogLines(record['logLines'], 80);
            const [{ logTail, logFile, artifacts }, csvSources] =
                resolvedDirectory !== undefined
                    ? await Promise.all([this.readRunLogTail(resolvedDirectory, lines), this.readRunCsvSources(resolvedDirectory)])
                    : [{ logTail: '', logFile: undefined, artifacts: [] as string[] }, [] as FestimSummaryCsvSource[]];
            const exportSummary = buildFestimExportSummary(state, csvSources).map(summarizeExportRow);
            const findings = triageFestimLog(logTail, state);
            if (selected === undefined && exportSummary.length === 0 && logTail.length === 0 && artifacts.length === 0) {
                return {
                    ok: false,
                    message: 'No recorded runs or run artifacts found. Run the case first or pass an absolute workspace workingDirectory.'
                };
            }
            const selectedRun = selected !== undefined ? summarizeRunHistoryEntry(selected) : undefined;
            const label = selected !== undefined ? runHistoryEntryLabel(selected) : 'the latest run';
            return {
                ok: true,
                data: {
                    activeCase: active,
                    workingDirectory: resolvedDirectory,
                    logFile,
                    logTail,
                    findings,
                    exportSummary,
                    runHistory: history.map(summarizeRunHistoryEntry),
                    runCount: history.length,
                    selectedRun
                },
                message:
                    exportSummary.length > 0
                        ? `Summarized ${label}: ${exportSummary.length} export(s), ${history.length} recorded run(s), ${logTail.length > 0 ? 'log tail included' : 'no run log found'}.`
                        : `Summarized ${label}: ${history.length} recorded run(s)${logTail.length > 0 ? ' with a log tail' : ''}. No export CSV was found in the working directory.`
            };
        } catch (error) {
            return { ok: false, message: errorMessage(error) };
        }
    }

    /** Compare two recorded runs per export. Read-only; never changes history. */
    protected compareRecordedRuns(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        try {
            const record = readRecord(input);
            for (const field of ['baselineRunId', 'candidateRunId'] as const) {
                if (record[field] !== undefined && !isPositiveInteger(record[field])) {
                    return Promise.resolve({ ok: false, message: `${field} must be a positive integer.` });
                }
            }
            if (this.stateManager === undefined || !this.stateManager.hasProject) {
                return Promise.resolve({ ok: false, message: NO_CASE_MESSAGE });
            }
            const state = this.stateManager.getState();
            const history = state.runHistory ?? [];
            if (history.length < 2) {
                return Promise.resolve({
                    ok: false,
                    message: 'Two recorded runs are needed for a comparison. Run the case at least twice and record both runs.'
                });
            }
            const requestedBaseline = isPositiveInteger(record['baselineRunId']) ? record['baselineRunId'] : undefined;
            const requestedCandidate = isPositiveInteger(record['candidateRunId']) ? record['candidateRunId'] : undefined;
            let baseline: FestimRunHistoryEntry | undefined;
            let candidate: FestimRunHistoryEntry | undefined;
            if (requestedBaseline !== undefined) {
                baseline = history.find((entry) => entry.id === requestedBaseline);
                if (baseline === undefined) {
                    return Promise.resolve({ ok: false, message: `Baseline run ${requestedBaseline} is not in the recorded run history.` });
                }
            }
            if (requestedCandidate !== undefined) {
                candidate = history.find((entry) => entry.id === requestedCandidate);
                if (candidate === undefined) {
                    return Promise.resolve({
                        ok: false,
                        message: `Candidate run ${requestedCandidate} is not in the recorded run history.`
                    });
                }
            }
            if (baseline === undefined || candidate === undefined) {
                if (baseline !== undefined) {
                    const index = history.indexOf(baseline);
                    candidate = history[index + 1];
                    if (candidate === undefined) {
                        return Promise.resolve({ ok: false, message: `No recorded run follows baseline run ${baseline.id}.` });
                    }
                } else if (candidate !== undefined) {
                    const index = history.indexOf(candidate);
                    baseline = index > 0 ? history[index - 1] : undefined;
                    if (baseline === undefined) {
                        return Promise.resolve({ ok: false, message: `No recorded run precedes candidate run ${candidate.id}.` });
                    }
                } else {
                    baseline = history[history.length - 2];
                    candidate = history[history.length - 1];
                }
            }
            if (baseline.id === candidate.id) {
                return Promise.resolve({ ok: false, message: 'Choose two different recorded runs to compare.' });
            }
            const rows: FestimRunComparisonView[] = compareRuns(baseline, candidate);
            const flaggedCount = rows.filter((row) => row.exceedsTolerance).length;
            const missingCount = rows.filter((row) => row.missing !== undefined).length;
            return Promise.resolve({
                ok: true,
                data: {
                    baseline: summarizeRunHistoryEntry(baseline),
                    candidate: summarizeRunHistoryEntry(candidate),
                    rows,
                    flaggedCount,
                    missingCount,
                    thresholdPercent: RUN_COMPARISON_THRESHOLD_PERCENT
                },
                message: `Compared ${runHistoryEntryLabel(baseline)} to ${runHistoryEntryLabel(candidate)}: ${rows.length} row(s), ${flaggedCount} above ${RUN_COMPARISON_THRESHOLD_PERCENT}%, ${missingCount} row(s) present in only one run.`
            });
        } catch (error) {
            return Promise.resolve({ ok: false, message: errorMessage(error) });
        }
    }

    /**
     * Explain the active CFD handoff preview from the bounded evidence the
     * dialog published in {@link FestimCfdExplainContextService}. Read-only:
     * returns the snapshot unchanged and never re-reads the CFD case or
     * writes the mesh, checkpoint, or case state.
     */
    protected async explainCfdImport(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        try {
            const record = readRecord(input);
            if (Object.keys(record).length > 0) {
                return { ok: false, message: 'explainCfdImport takes no inputs; it explains the active CFD handoff preview.' };
            }
            if (context.workspaceRoots.length === 0) {
                return { ok: false, message: 'No workspace is open.' };
            }
            if (this.stateManager === undefined || !this.stateManager.hasProject) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            const evidence = this.cfdExplainContext.getEvidence();
            if (evidence === undefined) {
                return {
                    ok: false,
                    message: 'No CFD handoff preview is active. Open Mesh → From CFD, read the case, and preview the import first.',
                    data: { previewActive: false }
                };
            }
            const counts = evidence.findingCounts;
            return {
                ok: true,
                data: { previewActive: true, evidence },
                message:
                    `Explained CFD import of ${evidence.caseFile}: ${evidence.fields.length} field(s), ` +
                    `${evidence.patchCount} patch(es), same-mesh ${evidence.sameMesh.verified ? 'verified' : 'not verified'}; ` +
                    `${counts.error} error(s), ${counts.warning} warning(s), ${counts.info} info finding(s).`
            };
        } catch (error) {
            return { ok: false, message: errorMessage(error) };
        }
    }

    /**
     * Explain the last CAD mesh import from the bounded evidence the
     * dashboard published in {@link FestimCadExplainContextService} when it
     * adopted the handoff scaffold. Read-only: returns the snapshot unchanged
     * and never re-reads the CAD document or handoff, meshes, or writes the
     * case state.
     */
    protected async explainCadImport(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        try {
            const record = readRecord(input);
            if (Object.keys(record).length > 0) {
                return { ok: false, message: 'explainCadImport takes no inputs; it explains the last CAD mesh import.' };
            }
            if (context.workspaceRoots.length === 0) {
                return { ok: false, message: 'No workspace is open.' };
            }
            if (this.stateManager === undefined || !this.stateManager.hasProject) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            const evidence = this.cadExplainContext.getEvidence();
            if (evidence === undefined) {
                return {
                    ok: false,
                    message:
                        'No CAD mesh import is active. Mesh the active CAD document or import a .festim-mesh.json handoff from Mesh → From CAD first.',
                    data: { previewActive: false }
                };
            }
            return {
                ok: true,
                data: { previewActive: true, evidence },
                message:
                    `Explained CAD import of ${evidence.sourceDocument}: ${evidence.regionCount} region(s), ` +
                    `${evidence.surfaceCount} surface(s), ${evidence.materials.length} material(s), ` +
                    `${evidence.scaffold.interfaces.length} interface(s); ${evidence.warningCount} warning(s).`
            };
        } catch (error) {
            return { ok: false, message: errorMessage(error) };
        }
    }

    /**
     * Preview a scoped fix for one validation finding. The finding category
     * fixes the authoring scope; unsupported or cross-domain edits are
     * rejected before a proposal is stored.
     */
    protected async suggestFindingFix(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        try {
            const record = readRecord(input);
            const rawError = rawFileError(record);
            if (rawError) {
                return { ok: false, message: rawError };
            }
            if (record['state'] !== undefined) {
                return { ok: false, message: 'The active case is the fix state; do not pass a state object.' };
            }
            const finding = readFestimFinding(record['finding'] ?? record);
            const casePath = readNonEmptyString(record['casePath']);
            const pathError = validateCasePath('casePath', casePath, context);
            if (pathError) {
                return { ok: false, message: pathError };
            }
            if (this.stateManager === undefined) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            const active = this.resolveActivePath(casePath);
            if (!active) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            if (casePath !== undefined && this.stateManager.projectPath !== undefined && casePath !== this.stateManager.projectPath) {
                return { ok: false, message: 'casePath is not the loaded case; open the file to inspect it.' };
            }
            const scope = findingScopeForCategory(finding.category);
            if (scope === undefined) {
                return {
                    ok: false,
                    message: `Finding category '${finding.category}' is not AI-authorable. Fixes are scoped to materials, species, boundaryConditions, settings, mesh, enclosures, sources, initialConditions, temperature, heatProblem, coupledProblem, driftTerms, interfaces, or exports.`
                };
            }
            if (finding.path !== undefined && finding.path.split('.')[0] !== SCOPE_COLLECTION[scope]) {
                return {
                    ok: false,
                    message: `Finding path '${finding.path}' is outside the ${scope} scope; cross-domain fixes are rejected.`
                };
            }
            const state = this.stateManager.getState();
            const validationBefore = validateFestimState(state);
            const matchedIssue = validationBefore.issues.find((issue) => findingMatchesIssue(finding, issue));
            const proposalId = readString(record, 'proposalId')?.trim();
            if (proposalId) {
                if (record['actions'] !== undefined || record['changes'] !== undefined) {
                    return { ok: false, message: 'Pass either proposalId or new actions/changes, not both.' };
                }
                const proposal = this.proposals.get(proposalId);
                if (!proposal) {
                    return { ok: false, message: 'This preview is missing or has expired. Preview the fix again.' };
                }
                const wrongScope = scopeError(proposal, scope);
                if (wrongScope) {
                    return { ok: false, message: wrongScope };
                }
                if (proposal.changes.length === 0) {
                    return { ok: false, message: 'This preview has no changes. Preview the fix again.' };
                }
                const current = readScopeSlice(state, scope);
                if (!festimValuesEqual(current, proposal.before)) {
                    return { ok: false, message: this.staleMessage(scope) };
                }
                const candidate = deepClone(state);
                writeScopeSlice(candidate, scope, proposal.after);
                const validationAfter = validateFestimState(candidate);
                if (!validationAfter.valid) {
                    const firstError = validationAfter.issues.find((issue) => issue.severity === 'error');
                    return {
                        ok: false,
                        message: firstError
                            ? `This preview no longer validates against the active case: ${firstError.message}. Preview the fix again.`
                            : 'This preview no longer validates against the active case. Preview the fix again.'
                    };
                }
                const summaryInput = readString(record, 'summary')?.trim();
                const linked = this.createFindingFixProposal({
                    scope,
                    summary: summaryInput && summaryInput.length > 0 ? summaryInput : proposal.summary,
                    changes: proposal.changes,
                    before: proposal.before,
                    after: proposal.after,
                    finding,
                    matchedIssue,
                    validationBefore,
                    validationAfter,
                    activeCase: active,
                    candidate: 'existing-preview'
                });
                return this.findingFixPreviewResult(linked);
            }
            if (scope === 'settings') {
                if (record['actions'] !== undefined) {
                    return { ok: false, message: 'Settings findings take changes ({ path, value }), not actions.' };
                }
                if (!Array.isArray(record['changes'])) {
                    return {
                        ok: false,
                        message: `Provide 1 to ${MAX_AUTHORING_ACTIONS} settings changes for the finding, or a proposalId.`
                    };
                }
            } else {
                if (record['changes'] !== undefined) {
                    return { ok: false, message: `${scope} findings take actions, not settings changes.` };
                }
                if (!Array.isArray(record['actions'])) {
                    return {
                        ok: false,
                        message: `Provide 1 to ${MAX_AUTHORING_ACTIONS} ${scope} actions for the finding, or a proposalId.`
                    };
                }
            }
            const built = this.buildScopedPreview(state, scope, record);
            if (built.changes.length === 0) {
                return { ok: false, message: 'The requested fix would not change the case. Preview a different edit.' };
            }
            const candidate = deepClone(state);
            writeScopeSlice(candidate, scope, built.after);
            const validationAfter = validateFestimState(candidate);
            if (!validationAfter.valid) {
                const firstError = validationAfter.issues.find((issue) => issue.severity === 'error');
                return {
                    ok: false,
                    message: firstError
                        ? `Validation failed: ${firstError.message}${firstError.suggestion ? ` ${firstError.suggestion}` : ''}`
                        : 'Validation failed.'
                };
            }
            const summaryInput = readString(record, 'summary')?.trim();
            const summary = summaryInput && summaryInput.length > 0 ? summaryInput : this.defaultFindingFixSummary(finding, built.changes);
            const proposal = this.createFindingFixProposal({
                scope,
                summary,
                changes: built.changes,
                before: built.before,
                after: built.after,
                finding,
                matchedIssue,
                validationBefore,
                validationAfter,
                activeCase: active,
                candidate: 'model-edits'
            });
            return this.findingFixPreviewResult(proposal);
        } catch (error) {
            return { ok: false, message: errorMessage(error) };
        }
    }

    /**
     * Apply a finding-fix proposal with the existing stale-snapshot, scoped
     * state write, and undo semantics. Only proposals of kind `finding-fix`
     * are accepted.
     */
    protected async applyFindingFix(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        try {
            const record = readRecord(input);
            const casePath = readNonEmptyString(record['casePath']);
            const pathError = validateCasePath('casePath', casePath, context);
            if (pathError) {
                return { ok: false, message: pathError };
            }
            if (context.workspaceRoots.length === 0) {
                return { ok: false, message: 'No workspace is open.' };
            }
            if (this.stateManager === undefined) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            const active = this.resolveActivePath(casePath);
            if (!active) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            if (casePath !== undefined && this.stateManager.projectPath !== undefined && casePath !== this.stateManager.projectPath) {
                return { ok: false, message: 'casePath is not the loaded case; open the file to inspect it.' };
            }
            const proposalId = readString(record, 'proposalId')?.trim();
            if (!proposalId) {
                return { ok: false, message: 'proposalId is required.' };
            }
            const proposal = this.proposals.get(proposalId);
            if (!proposal) {
                return { ok: false, message: FINDING_FIX_PREVIEW_MISSING };
            }
            if (proposal.kind !== 'finding-fix') {
                return {
                    ok: false,
                    message: 'This proposal is not a finding-fix preview. Preview the fix with nuke.festim.suggestFindingFix first.'
                };
            }
            if (proposal.changes.length === 0) {
                return { ok: false, message: 'This finding fix has no changes. Preview again.' };
            }
            const result = this.commitScopedProposal(proposal, 'FESTIM finding fix');
            if (result.ok && result.undoToken !== undefined) {
                this.changeHistory?.record({
                    token: result.undoToken,
                    title: proposal.summary,
                    proposalId: proposal.id
                });
            }
            return result;
        } catch (error) {
            return { ok: false, message: errorMessage(error) };
        }
    }

    /** Create one finding-fix proposal with its display snapshot and provenance. */
    protected createFindingFixProposal(input: {
        scope: FestimChangeScope;
        summary: string;
        changes: readonly NukeChange[];
        before: unknown;
        after: unknown;
        finding: FestimFindingReference;
        matchedIssue: FestimValidationIssue | undefined;
        validationBefore: FestimValidationResult;
        validationAfter: FestimValidationResult;
        activeCase: string;
        candidate: 'model-edits' | 'existing-preview';
    }): FestimChangeProposal {
        const findingEcho: FestimFindingSnapshot = {
            ...input.finding,
            ...(input.finding.severity === undefined && input.matchedIssue?.severity !== undefined
                ? { severity: input.matchedIssue.severity }
                : {}),
            ...(input.finding.suggestion === undefined && input.matchedIssue?.suggestion !== undefined
                ? { suggestion: input.matchedIssue.suggestion }
                : {})
        };
        const provenance: FestimFindingFixProvenance = {
            source: 'active-case',
            casePath: input.activeCase,
            candidate: input.candidate,
            scope: input.scope,
            finding: findingEcho,
            matchedValidationIssue: input.matchedIssue !== undefined,
            validationBefore: summarizeValidationResult(input.validationBefore),
            validationAfter: summarizeValidationResult(input.validationAfter)
        };
        return this.proposals.create({
            kind: 'finding-fix',
            scope: input.scope,
            summary: input.summary,
            changes: input.changes,
            before: input.before,
            after: input.after,
            finding: findingEcho,
            provenance
        });
    }

    /** Default summary for a finding fix. */
    protected defaultFindingFixSummary(finding: FestimFindingReference, changes: readonly NukeChange[]): string {
        const label = finding.code ?? finding.category;
        return changes.length === 1 ? `Fix ${label}: one scoped change.` : `Fix ${label}: ${changes.length} scoped changes.`;
    }

    /** Build the preview result for a stored finding fix. */
    protected findingFixPreviewResult(proposal: FestimChangeProposal): NukeCapabilityResult {
        const findingEcho = proposal.finding;
        const provenance = proposal.provenance;
        const matched = provenance?.matchedValidationIssue !== false;
        const warnings = matched ? [] : ['The finding does not match the active validation result; review the diff before applying.'];
        const label = findingEcho?.code ?? findingEcho?.category ?? proposal.scope;
        return {
            ok: true,
            message: `Previewed a ${proposal.scope} fix for ${label}: ${proposal.changes.length} change(s).`,
            data: {
                proposalId: proposal.id,
                scope: proposal.scope,
                summary: proposal.summary,
                changes: proposal.changes,
                finding: findingEcho,
                provenance
            },
            warnings,
            changeSet: {
                id: proposal.id,
                title: 'FESTIM finding fix',
                summary: proposal.summary,
                changes: proposal.changes,
                applyCapability: APPLY_FINDING_FIX
            },
            nextActions: [
                { capability: APPLY_FINDING_FIX, reason: 'Apply the previewed finding fix after explicit confirmation.' },
                { capability: VALIDATE_CASE, reason: 'Check the case after applying the fix.' }
            ]
        };
    }

    protected async previewFestimChange(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        return this.previewScopedChange(input, context, undefined, APPLY_FESTIM, 'FESTIM change');
    }
    protected async applyFestimChange(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        return this.applyScopedChange(input, context, undefined, GENERIC_PREVIEW_MISSING);
    }

    protected async previewMaterialChange(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        return this.previewScopedChange(input, context, 'materials', APPLY_MATERIAL, 'FESTIM material change');
    }

    protected async applyMaterialChange(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        return this.applyScopedChange(input, context, 'materials', MATERIAL_PREVIEW_MISSING);
    }

    protected async previewSpeciesChange(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        return this.previewScopedChange(input, context, 'species', APPLY_SPECIES, 'FESTIM species change');
    }

    protected async applySpeciesChange(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        return this.applyScopedChange(input, context, 'species', SPECIES_PREVIEW_MISSING);
    }

    protected async previewBcChange(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        return this.previewScopedChange(input, context, 'boundaryConditions', APPLY_BC, 'FESTIM boundary-condition change');
    }

    protected async applyBcChange(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        return this.applyScopedChange(input, context, 'boundaryConditions', BC_PREVIEW_MISSING);
    }

    protected async previewSettingsChange(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        return this.previewScopedChange(input, context, 'settings', APPLY_SETTINGS, 'FESTIM settings change');
    }

    protected async applySettingsChange(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        return this.applyScopedChange(input, context, 'settings', SETTINGS_PREVIEW_MISSING);
    }

    protected async previewMeshChange(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        return this.previewScopedChange(input, context, 'mesh', APPLY_MESH, 'FESTIM mesh change');
    }

    protected async applyMeshChange(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        return this.applyScopedChange(input, context, 'mesh', MESH_PREVIEW_MISSING);
    }

    protected async previewEnclosureChange(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        return this.previewScopedChange(input, context, 'enclosures', APPLY_ENCLOSURE, 'FESTIM enclosure change');
    }

    protected async applyEnclosureChange(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        return this.applyScopedChange(input, context, 'enclosures', ENCLOSURE_PREVIEW_MISSING);
    }

    /**
     * Preview a source, initial-condition, temperature, heat/coupled-problem,
     * drift, interface, manifold, or export edit. The adapter registry builds
     * the slice; validation runs over the full candidate and the proposal is
     * stored without writing the case.
     */
    protected async previewGenericScopedChange(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        try {
            const record = readRecord(input);
            const rawError = rawFileError(record);
            if (rawError) {
                return { ok: false, message: rawError };
            }
            const casePath = readNonEmptyString(record['casePath']);
            const pathError = validateCasePath('casePath', casePath, context);
            if (pathError) {
                return { ok: false, message: pathError };
            }
            if (this.stateManager === undefined) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            const active = this.resolveActivePath(casePath);
            if (!active) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            if (casePath !== undefined && this.stateManager.projectPath !== undefined && casePath !== this.stateManager.projectPath) {
                return {
                    ok: false,
                    message: 'casePath is not the loaded case; open the file to inspect it.',
                    data: { activeCase: this.stateManager.projectPath }
                };
            }
            const rawScope = readString(record, 'scope');
            if (!isFestimScopedChangeScope(rawScope)) {
                return {
                    ok: false,
                    message: `Provide a scoped-change scope: ${FESTIM_SCOPED_CHANGE_SCOPES.join(', ')}.`
                };
            }
            if (record['changes'] !== undefined) {
                return { ok: false, message: 'Scoped-change scopes take actions, not settings changes.' };
            }
            if (record['actions'] === undefined) {
                return {
                    ok: false,
                    message: `Provide 1 to ${MAX_AUTHORING_ACTIONS} ${rawScope} actions for the preview.`
                };
            }
            const state = this.stateManager.getState();
            let built: { before: unknown; after: unknown; changes: NukeChange[] };
            try {
                built = this.buildScopedPreview(state, rawScope, record);
            } catch (error) {
                return { ok: false, message: errorMessage(error) };
            }
            if (built.changes.length === 0) {
                return { ok: false, message: 'The requested edits would not change the case. Preview a different edit.' };
            }
            const candidate = deepClone(state);
            writeScopeSlice(candidate, rawScope, built.after);
            const validation = validateFestimState(candidate);
            if (!validation.valid) {
                const firstError = validation.issues.find((issue) => issue.severity === 'error');
                return {
                    ok: false,
                    message: firstError
                        ? `Validation failed: ${firstError.message}${firstError.suggestion ? ` ${firstError.suggestion}` : ''}`
                        : 'Validation failed.'
                };
            }
            const summaryInput = readString(record, 'summary')?.trim();
            const summary =
                summaryInput && summaryInput.length > 0
                    ? summaryInput
                    : `Apply ${built.changes.length} FESTIM ${festimScopeLabel(rawScope)} change${built.changes.length === 1 ? '' : 's'}.`;
            const proposal = this.proposals.create({
                scope: rawScope,
                summary,
                changes: built.changes,
                before: built.before,
                after: built.after
            });
            const warnings = this.scopeWarnings(validation, rawScope);
            return {
                ok: true,
                message: `Previewed a ${festimScopeLabel(rawScope)} change: ${built.changes.length} change(s).`,
                data: { proposalId: proposal.id, scope: rawScope, summary, changes: proposal.changes },
                ...(warnings.length > 0 ? { warnings } : {}),
                changeSet: {
                    id: proposal.id,
                    title: 'FESTIM scoped change',
                    summary,
                    changes: proposal.changes,
                    applyCapability: APPLY_SCOPED_CHANGE
                },
                nextActions: [
                    { capability: APPLY_SCOPED_CHANGE, reason: 'Apply the previewed change after explicit confirmation.' },
                    { capability: VALIDATE_CASE, reason: 'Check the case after applying the change.' }
                ]
            };
        } catch (error) {
            return { ok: false, message: errorMessage(error) };
        }
    }

    /**
     * Apply a generic scoped-change proposal. Accepts only `scoped-change`
     * proposals for the adapter-owned scopes, re-checks the stale snapshot and
     * the full candidate, writes only the slice, and registers scoped undo.
     */
    protected async applyGenericScopedChange(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        try {
            const record = readRecord(input);
            const casePath = readNonEmptyString(record['casePath']);
            const pathError = validateCasePath('casePath', casePath, context);
            if (pathError) {
                return { ok: false, message: pathError };
            }
            if (context.workspaceRoots.length === 0) {
                return { ok: false, message: 'No workspace is open.' };
            }
            if (this.stateManager === undefined) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            const active = this.resolveActivePath(casePath);
            if (!active) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            if (casePath !== undefined && this.stateManager.projectPath !== undefined && casePath !== this.stateManager.projectPath) {
                return { ok: false, message: 'casePath is not the loaded case; open the file to inspect it.' };
            }
            const proposalId = readString(record, 'proposalId')?.trim();
            if (!proposalId) {
                return { ok: false, message: 'proposalId is required.' };
            }
            const proposal = this.proposals.get(proposalId);
            if (!proposal) {
                return { ok: false, message: SCOPED_CHANGE_PREVIEW_MISSING };
            }
            if (proposal.kind !== 'scoped-change') {
                return {
                    ok: false,
                    message: 'This proposal is not a scoped-change preview. Preview it with nuke.festim.previewScopedChange first.'
                };
            }
            if (!isFestimScopedChangeScope(proposal.scope)) {
                return {
                    ok: false,
                    message: `This preview is for ${festimScopeLabel(proposal.scope)}, not a scoped-change scope.`
                };
            }
            if (proposal.changes.length === 0) {
                return { ok: false, message: 'This preview has no changes. Preview again.' };
            }
            const result = this.commitScopedProposal(proposal, 'FESTIM scoped change');
            if (!result.ok) {
                return result;
            }
            const warnings = this.scopeWarnings(validateFestimState(this.stateManager.getState()), proposal.scope);
            return warnings.length > 0 ? { ...result, warnings } : result;
        } catch (error) {
            return { ok: false, message: errorMessage(error) };
        }
    }

    /** Candidate warnings that belong to one authoring scope. */
    protected scopeWarnings(result: FestimValidationResult, scope: FestimChangeScope): string[] {
        const collection = SCOPE_COLLECTION[scope];
        return result.issues
            .filter((issue) => issue.severity === 'warning')
            .filter((issue) => {
                if (issue.category === scope) {
                    return true;
                }
                if (issue.path !== undefined && issue.path.split('.')[0] === collection) {
                    return true;
                }
                return scope === 'driftTerms' && issue.code === 'missing-outflow';
            })
            .map((issue) => issue.message)
            .slice(0, 10);
    }

    protected async previewScopedChange(
        input: unknown,
        context: NukeCapabilityContext,
        fixedScope: FestimChangeScope | undefined,
        applyCapability: string,
        title: string
    ): Promise<NukeCapabilityResult> {
        try {
            const record = readRecord(input);
            const rawError = rawFileError(record);
            if (rawError) {
                return { ok: false, message: rawError };
            }
            const casePath = readNonEmptyString(record.casePath);
            const pathError = validateCasePath('casePath', casePath, context);
            if (pathError) {
                return { ok: false, message: pathError };
            }
            if (this.stateManager === undefined) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            const active = this.resolveActivePath(casePath);
            if (!active) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            if (casePath !== undefined && this.stateManager.projectPath !== undefined && casePath !== this.stateManager.projectPath) {
                return {
                    ok: false,
                    message: 'casePath is not the loaded case; open the file to inspect it.',
                    data: { activeCase: this.stateManager.projectPath }
                };
            }
            const rawScope = fixedScope ?? readString(record, 'scope');
            if (!this.isAuthoringScope(rawScope)) {
                return { ok: false, message: 'Provide a scope: materials, species, boundaryConditions, settings, mesh, or enclosures.' };
            }
            const scope = rawScope;
            const state = this.stateManager.getState();
            const summaryInput = readString(record, 'summary')?.trim();
            let built: { before: unknown; after: unknown; changes: NukeChange[] };
            try {
                built = this.buildScopedPreview(state, scope, record);
            } catch (error) {
                return { ok: false, message: errorMessage(error) };
            }
            const { before, after, changes } = built;
            if (changes.length === 0) {
                return { ok: false, message: 'The requested edits would not change the case. Preview a different edit.' };
            }
            const candidate = deepClone(state);
            writeScopeSlice(candidate, scope, after);
            const validation = validateFestimState(candidate);
            if (!validation.valid) {
                const firstError = validation.issues.find((issue) => issue.severity === 'error');
                return {
                    ok: false,
                    message: firstError
                        ? `Validation failed: ${firstError.message}${firstError.suggestion ? ` ${firstError.suggestion}` : ''}`
                        : 'Validation failed.'
                };
            }
            const summary = summaryInput && summaryInput.length > 0 ? summaryInput : this.defaultPreviewSummary(scope, changes);
            const proposal = this.proposals.create({ scope, summary, changes, before, after });
            return {
                ok: true,
                data: { proposalId: proposal.id, summary, changes },
                changeSet: { id: proposal.id, title, summary, changes, applyCapability },
                nextActions: [{ capability: applyCapability, reason: 'Apply the previewed change after explicit confirmation.' }]
            };
        } catch (error) {
            return { ok: false, message: errorMessage(error) };
        }
    }

    /** Build one scoped before/after preview from capability input. */
    protected buildScopedPreview(
        state: FestimState,
        scope: FestimChangeScope,
        record: Record<string, unknown>
    ): { before: unknown; after: unknown; changes: NukeChange[] } {
        const adapter = festimScopeAdapter(scope);
        if (adapter !== undefined) {
            const before = deepClone(adapter.read(state));
            const built = buildFestimScopePreview(state, scope, record);
            return { before, after: built.after, changes: built.changes };
        }
        const before = deepClone(readScopeSlice(state, scope));
        const built =
            scope === 'settings'
                ? this.buildSettingsPreview(state, record)
                : this.buildArrayPreview(state, scope as FestimArrayScope, record);
        return { before, after: built.after, changes: built.changes };
    }

    protected async applyScopedChange(
        input: unknown,
        context: NukeCapabilityContext,
        expectedScope: FestimChangeScope | undefined,
        missingMessage: string
    ): Promise<NukeCapabilityResult> {
        try {
            const record = readRecord(input);
            const casePath = readNonEmptyString(record.casePath);
            const pathError = validateCasePath('casePath', casePath, context);
            if (pathError) {
                return { ok: false, message: pathError };
            }
            if (context.workspaceRoots.length === 0) {
                return { ok: false, message: 'No workspace is open.' };
            }
            if (this.stateManager === undefined) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            const active = this.resolveActivePath(casePath);
            if (!active) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            if (casePath !== undefined && this.stateManager.projectPath !== undefined && casePath !== this.stateManager.projectPath) {
                return { ok: false, message: 'casePath is not the loaded case; open the file to inspect it.' };
            }
            const proposalId = readString(record, 'proposalId')?.trim();
            if (!proposalId) {
                return { ok: false, message: 'proposalId is required.' };
            }
            const proposal = this.proposals.get(proposalId);
            if (!proposal) {
                return { ok: false, message: missingMessage };
            }
            if (expectedScope === undefined && isFestimScopedChangeScope(proposal.scope)) {
                return {
                    ok: false,
                    message: `This preview is for ${festimScopeLabel(proposal.scope)}; apply it with ${APPLY_SCOPED_CHANGE}.`
                };
            }
            if (expectedScope !== undefined) {
                const wrongScope = scopeError(proposal, expectedScope);
                if (wrongScope) {
                    return { ok: false, message: wrongScope };
                }
            }
            if (proposal.changes.length === 0) {
                return { ok: false, message: 'This preview has no changes. Preview again.' };
            }
            return this.commitScopedProposal(proposal, 'FESTIM change');
        } catch (error) {
            return { ok: false, message: errorMessage(error) };
        }
    }

    /**
     * Apply one stored scoped proposal with stale-snapshot rejection, full
     * candidate validation, a scoped state write, and in-memory undo.
     */
    protected commitScopedProposal(proposal: FestimChangeProposal, changeSetTitle: string): NukeCapabilityResult {
        if (this.stateManager === undefined) {
            return { ok: false, message: NO_CASE_MESSAGE };
        }
        const state = this.stateManager.getState();
        const current = readScopeSlice(state, proposal.scope);
        if (!festimValuesEqual(current, proposal.before)) {
            return { ok: false, message: this.staleMessage(proposal.scope) };
        }
        const nextState = deepClone(state);
        writeScopeSlice(nextState, proposal.scope, proposal.after);
        const validation = validateFestimState(nextState);
        if (!validation.valid) {
            const firstError = validation.issues.find((issue) => issue.severity === 'error');
            return { ok: false, message: firstError ? `Validation failed: ${firstError.message}` : 'Validation failed.' };
        }
        this.stateManager.setState(nextState);
        this.proposals.remove(proposal.id);
        let undoToken: string | undefined;
        if (this.undoService !== undefined) {
            undoToken = this.undoService.register({
                title: `Undo ${proposal.summary}`,
                undo: async () => this.undoScopedChange(proposal.id, proposal.scope, proposal.before, proposal.after, proposal.summary)
            });
        }
        const result: NukeCapabilityResult = {
            ok: true,
            data: { proposalId: proposal.id, summary: proposal.summary, changes: proposal.changes },
            changeSet: { id: proposal.id, title: changeSetTitle, summary: proposal.summary, changes: proposal.changes },
            nextActions: [{ capability: VALIDATE_CASE, reason: 'Check the case after applying the change.' }]
        };
        const withToken: NukeCapabilityResult = undoToken !== undefined ? { ...result, undoToken } : result;
        return withToken;
    }

    protected isAuthoringScope(scope: unknown): scope is FestimChangeScope {
        return (
            scope === 'materials' ||
            scope === 'species' ||
            scope === 'boundaryConditions' ||
            scope === 'settings' ||
            scope === 'mesh' ||
            scope === 'enclosures'
        );
    }

    protected staleMessage(scope: FestimChangeScope): string {
        switch (scope) {
            case 'materials':
                return 'Materials changed since the preview. Preview again.';
            case 'species':
                return 'Species changed since the preview. Preview again.';
            case 'boundaryConditions':
                return 'Boundary conditions changed since the preview. Preview again.';
            case 'settings':
                return 'Settings changed since the preview. Preview again.';
            case 'mesh':
                return 'Mesh changed since the preview. Preview again.';
            case 'enclosures':
                return 'Enclosures changed since the preview. Preview again.';
            case 'sources':
                return 'Sources changed since the preview. Preview again.';
            case 'initialConditions':
                return 'Initial conditions changed since the preview. Preview again.';
            case 'temperature':
                return 'Temperature changed since the preview. Preview again.';
            case 'heatProblem':
                return 'The heat problem changed since the preview. Preview again.';
            case 'coupledProblem':
                return 'The coupled problem changed since the preview. Preview again.';
            case 'driftTerms':
                return 'Drift terms changed since the preview. Preview again.';
            case 'interfaces':
                return 'Interfaces changed since the preview. Preview again.';
            case 'manifolds':
                return 'Manifolds or their species restrictions changed since the preview. Preview again.';
            case 'exports':
                return 'Exports changed since the preview. Preview again.';
        }
    }

    protected defaultPreviewSummary(scope: FestimChangeScope, changes: readonly NukeChange[]): string {
        if (scope === 'settings') {
            return changes.length === 1 ? `Update ${changes[0].label}.` : `Update ${changes.length} FESTIM settings.`;
        }
        if (changes.length === 1) {
            return `Apply one FESTIM ${scope} change.`;
        }
        return `Apply ${changes.length} FESTIM ${scope} changes.`;
    }

    protected buildArrayPreview(
        state: FestimState,
        scope: FestimArrayScope,
        record: Record<string, unknown>
    ): { after: unknown; changes: NukeChange[] } {
        const actionsRaw = record.actions;
        if (!Array.isArray(actionsRaw)) {
            throw new Error(`Provide an actions array with 1 to ${MAX_AUTHORING_ACTIONS} ${scope} actions.`);
        }
        if (actionsRaw.length < 1 || actionsRaw.length > MAX_AUTHORING_ACTIONS) {
            throw new Error(`Provide between 1 and ${MAX_AUTHORING_ACTIONS} ${scope} actions.`);
        }
        const beforeArray = deepClone(readScopeSlice(state, scope)) as Array<Record<string, unknown>>;
        const working = deepClone(beforeArray) as Array<Record<string, unknown>>;
        const idKey =
            scope === 'materials'
                ? 'materialId'
                : scope === 'species'
                  ? 'speciesId'
                  : scope === 'boundaryConditions'
                    ? 'boundaryConditionId'
                    : scope === 'mesh'
                      ? 'meshId'
                      : 'enclosureId';
        const idFallbackKeys =
            scope === 'materials'
                ? ['materialId', 'id']
                : scope === 'species'
                  ? ['speciesId', 'id']
                  : scope === 'mesh'
                    ? ['meshId', 'id']
                    : scope === 'enclosures'
                      ? ['enclosureId', 'id']
                      : ['boundaryConditionId', 'id', 'bcId'];
        const seenTarget = new Set<string>();
        let candidateId = nextId(working.map((entry) => ({ id: Number(entry.id) })).filter((entry) => Number.isInteger(entry.id)));
        for (const entry of actionsRaw) {
            if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
                throw new Error('Each action must be an object.');
            }
            const actionRecord = entry as Record<string, unknown>;
            const rawFile = rawFileError(actionRecord);
            if (rawFile) {
                throw new Error(rawFile);
            }
            const action = actionRecord.action;
            if (action === 'update') {
                const targetId = this.readTargetId(actionRecord, idKey, idFallbackKeys);
                if (!isPositiveInteger(targetId)) {
                    throw new Error(`Each update action needs a positive integer ${idKey}.`);
                }
                const targetKey = `${action}:${targetId}`;
                if (seenTarget.has(targetKey)) {
                    throw new Error(`Each ${scope} entry can only be changed once per preview.`);
                }
                seenTarget.add(targetKey);
                const index = working.findIndex((item) => Number(item.id) === targetId);
                if (index < 0) {
                    throw new Error(`${this.scopeLabel(scope)} ${targetId} does not exist.`);
                }
                const updates = actionRecord.updates;
                if (updates === null || typeof updates !== 'object' || Array.isArray(updates)) {
                    throw new Error(`Update for ${this.scopeLabel(scope)} ${targetId} needs an updates object.`);
                }
                this.validateUpdates(scope, working[index], updates as Record<string, unknown>);
                working[index] = { ...working[index], ...(updates as Record<string, unknown>) };
            } else if (action === 'add') {
                const payloadKey =
                    scope === 'materials'
                        ? 'material'
                        : scope === 'species'
                          ? 'species'
                          : scope === 'boundaryConditions'
                            ? 'boundaryCondition'
                            : scope === 'mesh'
                              ? 'mesh'
                              : 'enclosure';
                const payload = actionRecord[payloadKey];
                if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
                    throw new Error(`Each add action needs a ${payloadKey} object.`);
                }
                const payloadRecord = payload as Record<string, unknown>;
                while (working.some((item) => Number(item.id) === candidateId)) {
                    candidateId += 1;
                }
                const newId = candidateId;
                candidateId += 1;
                const added: Record<string, unknown> = { ...payloadRecord, id: newId };
                if (scope === 'species' && (state.problemKind ?? 'continuous') === 'discontinuous' && added.subdomains === undefined) {
                    const defaults = volumeSubdomainIds(state);
                    if (defaults.length > 0) {
                        added.subdomains = defaults;
                    }
                }
                this.validateAddition(scope, added);
                working.push(added);
            } else if (action === 'remove') {
                const targetId = this.readTargetId(actionRecord, idKey, idFallbackKeys);
                if (!isPositiveInteger(targetId)) {
                    throw new Error(`Each remove action needs a positive integer ${idKey}.`);
                }
                const targetKey = `${action}:${targetId}`;
                if (seenTarget.has(targetKey)) {
                    throw new Error(`Each ${scope} entry can only be changed once per preview.`);
                }
                seenTarget.add(targetKey);
                const index = working.findIndex((item) => Number(item.id) === targetId);
                if (index < 0) {
                    throw new Error(`${this.scopeLabel(scope)} ${targetId} does not exist.`);
                }
                working.splice(index, 1);
            } else {
                throw new Error('Each action must be update, add, or remove.');
            }
        }
        const changes = this.diffArray(beforeArray, working, scope);
        if (changes.length === 0) {
            throw new Error('The requested edits would not change the case.');
        }
        return { after: working, changes };
    }

    protected readTargetId(record: Record<string, unknown>, primary: string, fallbacks: readonly string[]): number | undefined {
        for (const key of [primary, ...fallbacks]) {
            if (typeof record[key] === 'number') {
                return record[key] as number;
            }
        }
        return undefined;
    }

    protected scopeLabel(scope: FestimArrayScope): string {
        if (scope === 'materials') {
            return 'Material';
        }
        if (scope === 'species') {
            return 'Species';
        }
        if (scope === 'mesh') {
            return 'Mesh';
        }
        if (scope === 'enclosures') {
            return 'Enclosure';
        }
        return 'Boundary condition';
    }

    protected validateUpdates(scope: FestimArrayScope, current: Record<string, unknown>, updates: Record<string, unknown>): void {
        const keys = Object.keys(updates);
        if (keys.length === 0) {
            throw new Error('Each update needs at least one editable field.');
        }
        if ('id' in updates) {
            throw new Error('The id is assigned automatically and cannot be set.');
        }
        if (scope === 'materials') {
            for (const key of keys) {
                if (!(MATERIAL_EDITABLE as readonly string[]).includes(key)) {
                    throw new Error(`${key} is not an editable material field.`);
                }
                const error = validateMaterialField(key, updates[key]);
                if (error) {
                    throw new Error(error);
                }
            }
        } else if (scope === 'species') {
            for (const key of keys) {
                if (!(SPECIES_EDITABLE as readonly string[]).includes(key)) {
                    throw new Error(`${key} is not an editable species field.`);
                }
                const error = validateSpeciesField(key, updates[key]);
                if (error) {
                    throw new Error(error);
                }
            }
            if ('name' in updates && typeof updates.name === 'string') {
                const name = (updates.name as string).trim();
                if (current.name !== name) {
                    void name;
                }
            }
        } else if (scope === 'mesh') {
            for (const key of keys) {
                if (!(MESH_EDITABLE as readonly string[]).includes(key)) {
                    throw new Error(`${key} is not an editable mesh field.`);
                }
                const error = validateMeshField(key, updates[key]);
                if (error) {
                    throw new Error(error);
                }
            }
        } else if (scope === 'enclosures') {
            for (const key of keys) {
                if (!(ENCLOSURE_EDITABLE as readonly string[]).includes(key)) {
                    throw new Error(`${key} is not an editable enclosure field.`);
                }
                const error = validateEnclosureField(key, updates[key]);
                if (error) {
                    throw new Error(error);
                }
            }
        } else {
            if ('kind' in updates) {
                throw new Error('The boundary-condition kind cannot be changed in an update; remove and add instead.');
            }
            for (const key of keys) {
                if (!(BC_EDITABLE as readonly string[]).includes(key)) {
                    throw new Error(`${key} is not an editable boundary-condition field.`);
                }
            }
        }
    }

    protected validateAddition(scope: FestimArrayScope, added: Record<string, unknown>): void {
        if (scope === 'materials') {
            if (typeof added.name !== 'string' || (added.name as string).trim().length === 0) {
                throw new Error('A new material needs a non-empty name.');
            }
            if (added.d0 === undefined) {
                throw new Error('A new material needs d0.');
            }
            const error = validateMaterialField('d0', added.d0);
            if (error) {
                throw new Error(error);
            }
        } else if (scope === 'species') {
            if (typeof added.name !== 'string' || (added.name as string).trim().length === 0) {
                throw new Error('A new species needs a non-empty name.');
            }
            if (added.mobile === undefined) {
                added.mobile = true;
            }
            const error = validateSpeciesField('mobile', added.mobile);
            if (error) {
                throw new Error(error);
            }
        } else if (scope === 'mesh') {
            if (typeof added.kind !== 'string' || !(MESH_KINDS as readonly string[]).includes(added.kind)) {
                throw new Error('A new mesh needs a mesh1d, xdmf, or dolfinx kind.');
            }
            if (added.vertices !== undefined) {
                const error = validateMeshField('vertices', added.vertices);
                if (error) {
                    throw new Error(error);
                }
            }
            if (added.blocks !== undefined) {
                const error = validateMeshField('blocks', added.blocks);
                if (error) {
                    throw new Error(error);
                }
            }
            if (added.kind === 'mesh1d' && added.vertices === undefined && added.blocks === undefined) {
                throw new Error('A new mesh1d mesh needs vertices (or blocks).');
            }
            if (
                added.kind === 'xdmf' &&
                (typeof added.volumeFile !== 'string' ||
                    added.volumeFile.trim().length === 0 ||
                    typeof added.facetFile !== 'string' ||
                    added.facetFile.trim().length === 0)
            ) {
                throw new Error('An XDMF mesh needs volumeFile and facetFile.');
            }
        } else if (scope === 'enclosures') {
            if (added.volume === undefined) {
                throw new Error('A new enclosure needs volume.');
            }
            const volumeError = validateEnclosureField('volume', added.volume);
            if (volumeError) {
                throw new Error(volumeError);
            }
            if (added.species === undefined) {
                throw new Error('A new enclosure needs at least one gas species.');
            }
            const speciesError = validateEnclosureField('species', added.species);
            if (speciesError) {
                throw new Error(speciesError);
            }
        } else {
            if (typeof added.kind !== 'string' || !(BC_KINDS as readonly string[]).includes(added.kind)) {
                throw new Error('A new boundary condition needs a supported kind.');
            }
            const surfaceId = added.subdomainId ?? added.surfaceId;
            if (!isPositiveInteger(surfaceId)) {
                throw new Error('A new boundary condition needs a positive integer subdomainId.');
            }
        }
    }

    protected diffArray(
        before: readonly Record<string, unknown>[],
        after: readonly Record<string, unknown>[],
        scope: FestimArrayScope
    ): NukeChange[] {
        const beforeById = new Map<number, Record<string, unknown>>();
        for (const entry of before) {
            beforeById.set(Number(entry.id), entry);
        }
        const afterById = new Map<number, Record<string, unknown>>();
        for (const entry of after) {
            afterById.set(Number(entry.id), entry);
        }
        const changes: NukeChange[] = [];
        const noun = this.scopeLabel(scope).toLowerCase();
        for (const [id, afterEntry] of afterById) {
            const beforeEntry = beforeById.get(id);
            if (!beforeEntry) {
                changes.push({
                    path: `${scope}.${id}`,
                    label: `Add ${noun} ${String(afterEntry.name ?? id)}`,
                    kind: 'add',
                    after: deepClone(afterEntry)
                });
            } else if (!festimValuesEqual(beforeEntry, afterEntry)) {
                changes.push({
                    path: `${scope}.${id}`,
                    label: `Update ${noun} ${String(afterEntry.name ?? id)}`,
                    kind: 'update',
                    before: deepClone(beforeEntry),
                    after: deepClone(afterEntry)
                });
            }
        }
        for (const [id, beforeEntry] of beforeById) {
            if (!afterById.has(id)) {
                changes.push({
                    path: `${scope}.${id}`,
                    label: `Remove ${noun} ${String(beforeEntry.name ?? id)}`,
                    kind: 'remove',
                    before: deepClone(beforeEntry)
                });
            }
        }
        return changes;
    }

    protected buildSettingsPreview(state: FestimState, record: Record<string, unknown>): { after: unknown; changes: NukeChange[] } {
        const changesRaw = record.changes;
        if (!Array.isArray(changesRaw)) {
            throw new Error(`Provide a changes array with 1 to ${MAX_AUTHORING_ACTIONS} settings edits.`);
        }
        if (changesRaw.length < 1 || changesRaw.length > MAX_AUTHORING_ACTIONS) {
            throw new Error(`Provide between 1 and ${MAX_AUTHORING_ACTIONS} settings changes.`);
        }
        const before = deepClone(state.settings) as unknown as Record<string, unknown>;
        const working = deepClone(before) as Record<string, unknown>;
        const seen = new Set<string>();
        const changes: NukeChange[] = [];
        for (const entry of changesRaw) {
            if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
                throw new Error('Each settings change must be an object with path and value.');
            }
            const changeRecord = entry as Record<string, unknown>;
            const rawFile = rawFileError(changeRecord);
            if (rawFile) {
                throw new Error(rawFile);
            }
            if (typeof changeRecord.path !== 'string' || changeRecord.path.length === 0) {
                throw new Error('Each settings change needs a non-empty path.');
            }
            if (!('value' in changeRecord)) {
                throw new Error(`${String(changeRecord.path)} needs a value.`);
            }
            if (changeRecord.path === 'petscOptions') {
                throw new Error('petscOptions is edited in the dashboard Settings tab, not through AI authoring.');
            }
            if (!isSettingsPath(changeRecord.path)) {
                throw new Error(`${changeRecord.path} is not a supported FESTIM settings path.`);
            }
            if (seen.has(changeRecord.path)) {
                throw new Error(`Each settings path can only be changed once: ${changeRecord.path}.`);
            }
            seen.add(changeRecord.path);
            const error = validateSettingsValue(changeRecord.path, changeRecord.value);
            if (error) {
                throw new Error(error);
            }
            const beforeValue = readSettingsPath(before, changeRecord.path);
            if (festimValuesEqual(beforeValue, changeRecord.value)) {
                throw new Error(`${SETTINGS_LABELS[changeRecord.path]} is already set to the requested value.`);
            }
            writeSettingsPath(working, changeRecord.path, deepClone(changeRecord.value));
            changes.push({
                path: `settings.${changeRecord.path}`,
                label: SETTINGS_LABELS[changeRecord.path],
                kind: 'update',
                before: deepClone(beforeValue),
                after: deepClone(changeRecord.value)
            });
        }
        return { after: working, changes };
    }

    protected async undoScopedChange(
        proposalId: string,
        scope: FestimChangeScope,
        before: unknown,
        after: unknown,
        summary: string
    ): Promise<NukeCapabilityResult> {
        if (this.stateManager === undefined) {
            return { ok: false, message: NO_CASE_MESSAGE };
        }
        const current = readScopeSlice(this.stateManager.getState(), scope);
        if (!festimValuesEqual(current, after)) {
            return { ok: false, message: FESTIM_UNDO_STALE };
        }
        const nextState = deepClone(this.stateManager.getState());
        writeScopeSlice(nextState, scope, before);
        this.stateManager.setState(nextState);
        return { ok: true, message: `Undid: ${summary} (${proposalId.slice(0, 8)}).` };
    }
}
