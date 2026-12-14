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
 * OpenFOAM Studio capabilities.
 *
 * AI surface for the active `.nuke-openfoam` project, following the
 * domain-extension integration contract: handlers never throw, payloads stay
 * bounded, and authoring is limited to the structured template surface. Reads
 * cover the case, validation, environment, and run log. Authoring stores a
 * bounded preview, applies only after confirmation, and registers a scoped
 * session undo. No handler authors raw OpenFOAM dictionaries, shell commands,
 * arbitrary solver input, or OpenMC transport, and none starts a solver.
 *
 * @module openfoam-studio/browser/capabilities
 */

import {
    customProjectFindings,
    isCustomProject,
    newCustomCase,
    type OpenFOAMCustomCase,
    type OpenFOAMProjectState,
    type PatchRole,
    type Vector3
} from '../../common/openfoam-custom-state';
import { injectable, inject } from '@theia/core/shared/inversify';
import type {
    NukeCapabilityContext,
    NukeCapabilityContribution,
    NukeCapabilityRegistry,
    NukeCapabilityResult,
    NukeChange,
    NukeContextRunState,
    NukeJsonSchema,
    NukeJsonSchemaProperty
} from 'nuke-core/lib/common/nuke-capability-protocol';
import { deriveAnnotations } from 'nuke-core/lib/browser/capabilities/nuke-capability-registry';
import { NukeUndoService } from 'nuke-core/lib/browser/capabilities/nuke-undo-service';
import { OpenFOAMStateManager, cloneOpenFOAMState } from '../openfoam-state-manager';
import { OpenFOAMFrontendService } from '../openfoam-studio-frontend-service';
import { OpenFOAMToolchainStatusService } from '../openfoam-toolchain-status';
import { createDefaultOpenFOAMState, OPENFOAM_MAX_PROCESSES, validateOpenFOAMState } from '../../common/openfoam-state-schema';
import {
    OPENFOAM_SWEEP_MAX_VARIANTS,
    OPENFOAM_SWEEP_PARAMETERS,
    resolveSweepTimeoutSeconds,
    type ListFfnSweepsResult,
    type SavedFfnSweep
} from '../../common/openfoam-sweep';
import type { OpenFOAMCaseState, OpenFOAMFinding } from '../../common/openfoam-state-schema';
import type { OpenFOAMExactWrite } from '../../common/openfoam-evidence';
import type { FfnEnvironmentStatus, FfnTemplateParameter, SavedFfnRun } from '../../common/openfoam-studio-protocol';
import { partitionTemplates } from '../widgets/openfoam-dashboard-model';
import type { OpenFOAMTemplateCard } from '../widgets/openfoam-dashboard-model';
import { fallbackGuidedTemplateCard } from '../widgets/openfoam-dashboard-tabs';
import { fallbackBuildableTemplates } from '../widgets/openfoam-new-project-dialog';
import {
    applyTemplateValuesToState,
    templateParameterValuesFromState,
    validateTemplateParameters
} from '../widgets/openfoam-template-parameters';
import type { OpenFOAMTemplateParameterValue, OpenFOAMTemplateParameterValues } from '../widgets/openfoam-template-parameters';
import { savedRunLabel } from '../widgets/openfoam-results-model';
import { OPENFOAM_UI_CONTEXT_MAX_LOG_TAIL, OpenFOAMUiContextService } from './openfoam-ui-context-service';
import { parseOpenFOAMMeshInspection } from '../../common/openfoam-mesh-inspection';
import { OpenFOAMEngineeringEvidenceResolver, type OpenFOAMEngineeringEvidenceResolution } from './openfoam-engineering-evidence';
import {
    OPENFOAM_EVIDENCE_MAX_FINDINGS,
    OPENFOAM_EVIDENCE_MAX_STUDY_ROWS,
    openFOAMAttemptRevision,
    openFOAMProjectKey,
    openFOAMProjectRevision,
    planOpenFOAMViewRecipe,
    type OpenFOAMViewSelection,
    type OpenFOAMViewSelectionOverrides
} from './openfoam-evidence-context';

/** Stable capability ids. */
export const OPENFOAM_SUMMARIZE_CASE_CAPABILITY = 'nuke.openfoam.summarizeCase';
export const OPENFOAM_VALIDATE_CASE_CAPABILITY = 'nuke.openfoam.validateCase';
export const OPENFOAM_GET_ENVIRONMENT_STATUS_CAPABILITY = 'nuke.openfoam.getEnvironmentStatus';
export const OPENFOAM_GET_RUN_STATUS_CAPABILITY = 'nuke.openfoam.getRunStatus';
export const OPENFOAM_EXPLAIN_RUN_CAPABILITY = 'nuke.openfoam.explainRun';
export const OPENFOAM_DIAGNOSE_RUN_CAPABILITY = 'nuke.openfoam.diagnoseRun';
export const OPENFOAM_PREVIEW_TEMPLATE_PARAMETERS_CAPABILITY = 'nuke.openfoam.previewTemplateParameters';
export const OPENFOAM_APPLY_TEMPLATE_PARAMETERS_CAPABILITY = 'nuke.openfoam.applyTemplateParameters';
export const OPENFOAM_CREATE_PROJECT_CAPABILITY = 'nuke.openfoam.createProject';
export const OPENFOAM_READ_REVIEW_CAPABILITY = 'nuke.openfoam.readReview';
export const OPENFOAM_READ_STUDY_CAPABILITY = 'nuke.openfoam.readStudy';
export const OPENFOAM_READ_ENGINEERING_EVIDENCE_CAPABILITY = 'nuke.openfoam.readEngineeringEvidence';
export const OPENFOAM_PREVIEW_RUN_PLAN_CAPABILITY = 'nuke.openfoam.previewRunPlan';
export const OPENFOAM_PREVIEW_VIEW_RECIPE_CAPABILITY = 'nuke.openfoam.previewViewRecipe';
export const OPENFOAM_READ_SWEEP_CAPABILITY = 'nuke.openfoam.readSweep';
export const OPENFOAM_PREVIEW_READINESS_FIXES_CAPABILITY = 'nuke.openfoam.previewReadinessFixes';

/** Stable finding codes for captured evidence and proposal failures. */
const EVIDENCE_UNAVAILABLE = 'openfoam.evidence-unavailable';
const EVIDENCE_STALE = 'openfoam.evidence-stale';
const UNKNOWN_REVIEW_FINDING = 'openfoam.unknown-review-finding';
const RUN_PLAN_SCOPE = 'openfoam.run-plan-scope';
const INVALID_RUN_PLAN_CHANGE = 'openfoam.invalid-run-plan-change';
const UNAVAILABLE_VIEW_TARGET = 'openfoam.unavailable-view-target';
const MISSING_SWEEP = 'openfoam.missing-sweep';
const SWEEP_UNAVAILABLE = 'openfoam.sweep-unavailable';
const INVALID_READINESS_FIX_REQUEST = 'openfoam.invalid-readiness-fix-request';

/** Run-plan fields the assistant may propose, with their display labels and units. */
const RUN_PLAN_FIELDS = [
    { id: 'endTime', label: 'End time', unit: 's' },
    { id: 'deltaT', label: 'Time step', unit: 's' },
    { id: 'writeInterval', label: 'Write interval', unit: 's' },
    { id: 'processes', label: 'MPI processes', unit: '' }
] as const;

type OpenFOAMRunPlanField = (typeof RUN_PLAN_FIELDS)[number]['id'];

/** Bounded run values shown in a before/after plan. */
interface OpenFOAMRunPlanValues {
    processes?: number;
    endTime?: number;
    deltaT?: number;
    writeInterval?: number;
    timeUnit: 's' | 'h';
    meshCells?: number;
}

/** Maximum number of stored template-parameter proposals. */
export const OPENFOAM_TEMPLATE_PROPOSAL_LIMIT = 20;

/** Template-parameter proposal lifetime in milliseconds. */
export const OPENFOAM_TEMPLATE_PROPOSAL_TTL_MS = 10 * 60 * 1000;

/** Maximum number of findings returned in one payload. */
export const OPENFOAM_MAX_FINDINGS = 50;

/** Maximum number of nuclear-data zone rows summarized. */
export const OPENFOAM_MAX_ZONE_ROWS = 20;

/** Maximum number of environment findings echoed by a probe summary. */
export const OPENFOAM_MAX_ENVIRONMENT_FINDINGS = 20;

/** Maximum number of template parameters accepted in one edit. */
export const OPENFOAM_MAX_PARAMETER_EDITS = 20;

/** Maximum length of one template parameter key. */
const MAX_PARAMETER_KEY = 64;

/** Longest project name accepted by createProject. */
const MAX_PROJECT_NAME = 200;

/** Longest description summarized or created. */
const MAX_DESCRIPTION = 512;

/** Longest finding key or message kept in a bounded payload. */
const MAX_FINDING_KEY = 160;
const MAX_FINDING_MESSAGE = 512;

/** Stable codes shared by capability results and tests. */
const MISSING_TEMPLATE = 'openfoam.missing-template';
const UNKNOWN_TEMPLATE = 'openfoam.unknown-template';
const REFERENCE_ONLY_TEMPLATE = 'openfoam.template-reference-only';
const TEMPLATE_CATALOG_UNAVAILABLE = 'openfoam.template-catalog-unavailable';
const UNKNOWN_TEMPLATE_PARAMETER = 'openfoam.unknown-template-parameter';
const MISSING_PARAMETER_PREVIEW = 'openfoam.missing-parameter-preview';
const STALE_PARAMETER_PREVIEW = 'openfoam.stale-parameter-preview';
const NO_PARAMETER_CHANGE = 'openfoam.no-parameter-change';

const NO_PROJECT_MESSAGE = 'No OpenFOAM project is loaded.';
const STALE_UNDO_MESSAGE = 'The OpenFOAM project changed since this edit; the change can no longer be undone.';

/** A parsed `string | number | boolean` template-parameter input value. */
type TemplateParameterInputValue = string | number | boolean;

/** One previewed template-parameter edit awaiting apply. */
interface OpenFOAMTemplateParameterProposal {
    readonly id: string;
    readonly template: OpenFOAMTemplateCard;
    readonly values: OpenFOAMTemplateParameterValues;
    readonly changes: readonly NukeChange[];
    readonly beforeState: OpenFOAMCaseState;
    readonly stateKey: string;
    readonly createdAt: number;
}

const CUSTOM_EDIT_FIELDS = ['endTime', 'deltaT', 'writeInterval', 'processes', 'viscosity', 'outletPressure'] as const;

/** One concrete readiness fix proposed for the existing preview machinery. */
interface OpenFOAMReadinessFix {
    readonly field: string;
    readonly label: string;
    readonly before?: string | number | boolean;
    readonly after: string | number | boolean;
    readonly reason: string;
}

interface CustomProposal {
    before: OpenFOAMProjectState;
    create: boolean;
    hadProject: boolean;
    next: OpenFOAMCustomCase;
    path?: string;
    createdAt: number;
    changes: NukeChange[];
}

/** Bounded finding counts used by validation and preview payloads. */
export interface OpenFOAMFindingCounts {
    readonly errors: number;
    readonly warnings: number;
    readonly info: number;
    readonly total: number;
    readonly valid: boolean;
}

/** Template resolution result. */
type OpenFOAMTemplateResolution =
    | { readonly ok: true; readonly card: OpenFOAMTemplateCard; readonly catalogAvailable: boolean }
    | { readonly ok: false; readonly finding: OpenFOAMFinding; readonly catalogAvailable: boolean };

/** Bounded run status shared by the run capabilities. */
interface OpenFOAMRunStatusData {
    readonly runState: NukeContextRunState;
    readonly checked: boolean;
    readonly phase?: string;
    readonly keff?: number;
    readonly power?: number;
    readonly residualCount?: number;
    readonly logTail?: string;
    readonly startedAt?: string;
    /** Latest saved attempt, only when the session snapshot has no run. */
    readonly lastSavedAttempt?: OpenFOAMSavedAttemptSummary;
}

/** Bounded summary of the latest saved attempt (no filesystem paths). */
interface OpenFOAMSavedAttemptSummary {
    readonly id: string;
    readonly label?: string;
    readonly status: string;
    readonly templateId?: string;
    readonly solver?: string;
    readonly startedAt: string;
    readonly finishedAt?: string;
    readonly keff?: number;
    readonly power?: number;
}

/** One read-only diagnosis check. */
interface OpenFOAMDiagnosisCheck {
    readonly id: 'environment' | 'project' | 'run' | 'log';
    readonly status: 'ok' | 'warning' | 'error' | 'unknown';
    readonly detail: string;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function readRecord(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
    const value = record[key];
    return typeof value === 'string' ? value : undefined;
}

/** Read a finite number. */
function finiteNumber(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Read one numeric template-parameter value from its editable representation. */
function descriptorNumber(values: OpenFOAMTemplateParameterValues, key: string): number | undefined {
    const raw = values[key];
    if (typeof raw === 'boolean' || raw === undefined) {
        return undefined;
    }
    const numeric = Number(raw);
    return Number.isFinite(numeric) ? numeric : undefined;
}

/** Creation order of one saved sweep; unparsable stamps sort first. */
function sweepCreatedOrder(sweep: SavedFfnSweep): number {
    const created = Date.parse(sweep.createdAt);
    return Number.isFinite(created) ? created : 0;
}

/** Find the first input key that a capability does not accept. */
function unknownInputField(record: Record<string, unknown>, allowed: readonly string[]): string | undefined {
    return Object.keys(record).find((key) => !allowed.includes(key));
}

/** Bound one optional string. */
function boundText(value: unknown, maxLength: number): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    return trimmed.length === 0 ? undefined : trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

/** Bound one finding for a capability payload. */
function boundFinding(finding: OpenFOAMFinding): OpenFOAMFinding {
    const code = boundText(finding.code, MAX_FINDING_KEY) ?? 'openfoam.unknown';
    const message = boundText(finding.message, MAX_FINDING_MESSAGE) ?? 'No message.';
    const suggestion = boundText(finding.suggestion, MAX_FINDING_MESSAGE);
    const path = boundText(finding.path, MAX_FINDING_KEY);
    return {
        severity: finding.severity,
        code,
        message,
        ...(suggestion !== undefined ? { suggestion } : {}),
        ...(path !== undefined ? { path } : {})
    };
}

/** Bound a finding list. */
function boundFindings(findings: readonly OpenFOAMFinding[], limit = OPENFOAM_MAX_FINDINGS): OpenFOAMFinding[] {
    return findings.slice(0, limit).map(boundFinding);
}

/** Count findings by severity. */
export function summarizeOpenFOAMFindings(findings: readonly OpenFOAMFinding[]): OpenFOAMFindingCounts {
    let errors = 0;
    let warnings = 0;
    let info = 0;
    for (const finding of findings) {
        if (finding.severity === 'error') {
            errors += 1;
        } else if (finding.severity === 'warning') {
            warnings += 1;
        } else {
            info += 1;
        }
    }
    return { errors, warnings, info, total: findings.length, valid: errors === 0 };
}

/** Distinct sorted counts of one per-group vector on each zone. */
function groupCounts(zones: readonly { removalXS?: number[]; decayConstant?: number[] }[], key: 'removalXS' | 'decayConstant'): number[] {
    const counts = zones.map((zone) => (Array.isArray(zone[key]) ? (zone[key] as number[]).length : 0));
    return [...new Set(counts)].sort((left, right) => left - right);
}

/** Error finding with optional path and suggestion. */
function finding(
    severity: OpenFOAMFinding['severity'],
    code: string,
    message: string,
    path?: string,
    suggestion?: string
): OpenFOAMFinding {
    return { severity, code, message, ...(path !== undefined ? { path } : {}), ...(suggestion !== undefined ? { suggestion } : {}) };
}

/** Parse the `parameters` record accepted by preview and create. */
function readParameterInput(
    value: unknown
):
    | { readonly ok: true; readonly values: Record<string, TemplateParameterInputValue> }
    | { readonly ok: false; readonly finding: OpenFOAMFinding } {
    if (value === undefined) {
        return { ok: true, values: {} };
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return {
            ok: false,
            finding: finding('error', 'openfoam.invalid-template-parameter', 'Template parameters must be an object.')
        };
    }
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > OPENFOAM_MAX_PARAMETER_EDITS) {
        return {
            ok: false,
            finding: finding(
                'error',
                'openfoam.invalid-template-parameter',
                `Edit at most ${OPENFOAM_MAX_PARAMETER_EDITS} template parameters at once.`
            )
        };
    }
    const values: Record<string, TemplateParameterInputValue> = {};
    for (const [key, raw] of entries) {
        const displayKey = key.length > MAX_PARAMETER_KEY ? `${key.slice(0, MAX_PARAMETER_KEY)}...` : key;
        if (key.length > MAX_PARAMETER_KEY) {
            return {
                ok: false,
                finding: finding(
                    'error',
                    'openfoam.invalid-template-parameter',
                    `Template parameter keys must be at most ${MAX_PARAMETER_KEY} characters.`,
                    displayKey
                )
            };
        }
        if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') {
            return {
                ok: false,
                finding: finding(
                    'error',
                    'openfoam.invalid-template-parameter',
                    `Template parameter '${displayKey}' must be a string, number, or boolean.`,
                    displayKey
                )
            };
        }
        if (typeof raw === 'number' && !Number.isFinite(raw)) {
            return {
                ok: false,
                finding: finding(
                    'error',
                    'openfoam.invalid-template-parameter',
                    `Template parameter '${displayKey}' must be finite.`,
                    displayKey
                )
            };
        }
        values[key] = raw;
    }
    return { ok: true, values };
}

/** Coerce one input value onto the descriptor's editable representation. */
function coerceParameterValue(parameter: FfnTemplateParameter, value: TemplateParameterInputValue): OpenFOAMTemplateParameterValue {
    switch (parameter.kind) {
        case 'boolean': {
            if (typeof value === 'boolean') {
                return value;
            }
            const text = String(value).trim().toLowerCase();
            if (text === 'true') {
                return true;
            }
            if (text === 'false') {
                return false;
            }
            return String(value).trim();
        }
        case 'integer':
        case 'number':
            return typeof value === 'string' ? value.trim() : String(value);
        case 'select':
        default:
            return typeof value === 'string' ? value.trim() : String(value);
    }
}

/** Parse a template-card parameter by key. */
function templateParameter(card: OpenFOAMTemplateCard, key: string): FfnTemplateParameter | undefined {
    return (card.parameters ?? []).find((parameter) => parameter.key === key);
}

/** Build the edit merge and its findings. */
function mergeTemplateParameterEdits(
    card: OpenFOAMTemplateCard,
    baseValues: OpenFOAMTemplateParameterValues,
    edits: Readonly<Record<string, TemplateParameterInputValue>>,
    catalogAvailable: boolean
): {
    readonly values: OpenFOAMTemplateParameterValues;
    readonly changes: readonly NukeChange[];
    readonly findings: readonly OpenFOAMFinding[];
} {
    const values: OpenFOAMTemplateParameterValues = { ...baseValues };
    const changes: NukeChange[] = [];
    const findings: OpenFOAMFinding[] = [];
    for (const [key, raw] of Object.entries(edits)) {
        const parameter = templateParameter(card, key);
        if (parameter === undefined) {
            findings.push(
                finding(
                    'error',
                    catalogAvailable ? UNKNOWN_TEMPLATE_PARAMETER : TEMPLATE_CATALOG_UNAVAILABLE,
                    catalogAvailable
                        ? `The ${card.id} template does not declare the '${key}' parameter.`
                        : 'The template catalog is unavailable, so parameter edits cannot be resolved.',
                    key
                )
            );
            continue;
        }
        const after = coerceParameterValue(parameter, raw);
        values[key] = after;
        const before = baseValues[key];
        if (before !== after) {
            changes.push({
                path: `metadata.templateParameters.${key}`,
                label: parameter.label,
                kind: 'update',
                before,
                after
            });
        }
    }
    findings.push(...validateTemplateParameters(card, values));
    return { values, changes, findings };
}

/** Short summary of one template-parameter preview. */
function templateChangeSummary(card: OpenFOAMTemplateCard, changes: readonly NukeChange[]): string {
    const labels = changes.map((change) => change.label).join(', ');
    return `Update ${changes.length} ${card.name} parameter${changes.length === 1 ? '' : 's'}: ${labels}.`;
}

/**
 * OpenFOAM capability contribution.
 */
@injectable()
export class OpenFOAMCapabilities implements NukeCapabilityContribution {
    private readonly customProposals = new Map<string, CustomProposal>();
    protected readonly proposals = new Map<string, OpenFOAMTemplateParameterProposal>();

    constructor(
        @inject(OpenFOAMStateManager) protected readonly stateManager: OpenFOAMStateManager,
        @inject(OpenFOAMFrontendService) protected readonly frontendService: OpenFOAMFrontendService,
        @inject(OpenFOAMToolchainStatusService) protected readonly toolchainStatus: OpenFOAMToolchainStatusService,
        @inject(OpenFOAMUiContextService) protected readonly uiContext: OpenFOAMUiContextService,
        @inject(NukeUndoService) protected readonly undoService: NukeUndoService
    ) {}

    registerCapabilities(registry: NukeCapabilityRegistry): void {
        const whenDashboard = (context: NukeCapabilityContext): boolean => context.activeExtension === 'openfoam-studio';
        const emptyInput: NukeJsonSchema = { type: 'object', properties: {}, additionalProperties: false };
        const scopedRunInput: NukeJsonSchema = {
            type: 'object',
            properties: { evidenceId: { type: 'string', description: 'Optional evidence ID supplied by a Results action.' } },
            additionalProperties: false
        };
        const parametersSchema: NukeJsonSchemaProperty = {
            type: 'object',
            description: 'Descriptor-driven template parameter values keyed by parameter id.',
            maxProperties: OPENFOAM_MAX_PARAMETER_EDITS,
            additionalProperties: { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] }
        };

        registry.register({
            id: OPENFOAM_SUMMARIZE_CASE_CAPABILITY,
            title: 'Summarize OpenFOAM case',
            description:
                'Summarize the active .nuke-openfoam project: template, path, solver, mesh, run settings, nuclear-data zone names and group counts, and environment readiness. Never returns cross-section vectors or raw dictionaries.',
            category: ['OpenFOAM', 'Case'],
            inputSchema: emptyInput,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: whenDashboard,
            invoke: () => this.guard(() => this.summarizeCase())
        });

        registry.register({
            id: OPENFOAM_VALIDATE_CASE_CAPABILITY,
            title: 'Validate OpenFOAM case',
            description:
                'Validate the active .nuke-openfoam state and its template parameter values, returning stable openfoam.* findings with severity and counts.',
            category: ['OpenFOAM', 'Case'],
            inputSchema: emptyInput,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: whenDashboard,
            invoke: () => this.guard(() => this.validateCase())
        });

        registry.register({
            id: OPENFOAM_GET_ENVIRONMENT_STATUS_CAPABILITY,
            title: 'Get OpenFOAM environment status',
            description:
                'Report the last foamForNuclear toolchain probe: whether it ran, readiness, missing labels, and bounded findings. Never starts a probe.',
            category: ['OpenFOAM', 'Environment'],
            inputSchema: emptyInput,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: whenDashboard,
            invoke: () => this.guard(() => this.getEnvironmentStatus())
        });

        registry.register({
            id: OPENFOAM_GET_RUN_STATUS_CAPABILITY,
            title: 'Get OpenFOAM run status',
            description:
                'Report the current or latest OpenFOAM run state, phase, k-eff, power, residual count, start time, and a bounded log tail. Never starts, cancels, or changes a run.',
            category: ['OpenFOAM', 'Run'],
            inputSchema: emptyInput,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: whenDashboard,
            invoke: () => this.guard(() => this.getRunStatus())
        });

        registry.register({
            id: OPENFOAM_EXPLAIN_RUN_CAPABILITY,
            title: 'Explain OpenFOAM run',
            description:
                'Explain the current or latest OpenFOAM run from the bounded run context and log tail. Read-only and never invents solver values.',
            category: ['OpenFOAM', 'Run'],
            inputSchema: scopedRunInput,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: whenDashboard,
            invoke: (input) => this.guard(() => this.scopedRun(input, () => this.explainRun()))
        });

        registry.register({
            id: OPENFOAM_DIAGNOSE_RUN_CAPABILITY,
            title: 'Diagnose OpenFOAM run',
            description:
                'Check the OpenFOAM environment, project validation, run state, and log tail into read-only checks and severity-coded findings. Never runs a solver.',
            category: ['OpenFOAM', 'Run'],
            inputSchema: scopedRunInput,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: whenDashboard,
            invoke: (input) => this.guard(() => this.scopedRun(input, () => this.diagnoseRun()))
        });

        registry.register({
            id: OPENFOAM_READ_REVIEW_CAPABILITY,
            title: 'Read an OpenFOAM review',
            description:
                'Read one captured draft or saved-attempt review: scope, revision, summary, findings with stable ids, assessments, exact writes, and owned links. Pass the evidenceId captured by Studio, optionally with one findingId. Read-only.',
            category: ['OpenFOAM', 'Review'],
            inputSchema: {
                type: 'object',
                properties: {
                    evidenceId: { type: 'string', description: 'Captured review evidence id from OpenFOAM Studio.' },
                    findingId: { type: 'string', description: 'Optional stable finding id from the captured review.' }
                },
                required: ['evidenceId'],
                additionalProperties: false
            },
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: whenDashboard,
            invoke: (input) => this.guard(() => this.readReview(input))
        });

        registry.register({
            id: OPENFOAM_READ_STUDY_CAPABILITY,
            title: 'Read an OpenFOAM study',
            description:
                'Read one captured benchmark, sweep, or mesh-convergence study: definition, bounded rows, units, exact write, criterion, method, and deterministic verdict. Missing evidence stays unavailable; no convergence is inferred.',
            category: ['OpenFOAM', 'Study'],
            inputSchema: {
                type: 'object',
                properties: {
                    evidenceId: { type: 'string', description: 'Captured study evidence id from OpenFOAM Studio.' }
                },
                required: ['evidenceId'],
                additionalProperties: false
            },
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: whenDashboard,
            invoke: (input) => this.guard(() => this.readStudy(input))
        });

        registry.register({
            id: OPENFOAM_READ_ENGINEERING_EVIDENCE_CAPABILITY,
            title: 'Read OpenFOAM engineering evidence',
            description:
                'Read one captured mesh finding or thermal term or gap selected in OpenFOAM Studio. Revalidates the active project, build or attempt revision, region fingerprint, verified membership, and audited interval before returning bounded facts. Read-only.',
            version: 1,
            category: ['OpenFOAM', 'Review'],
            inputSchema: {
                type: 'object',
                properties: {
                    evidenceId: { type: 'string', description: 'Captured engineering evidence id supplied by the selected row.' }
                },
                required: ['evidenceId'],
                additionalProperties: false
            },
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: whenDashboard,
            invoke: (input) => this.guard(() => this.readEngineeringEvidence(input))
        });

        registry.register({
            id: OPENFOAM_PREVIEW_RUN_PLAN_CAPABILITY,
            title: 'Preview OpenFOAM run plan',
            description:
                'Prepare an in-memory before/after run plan for a captured draft review. Returns the target, blockers, candidate controls, scoped revision, and a Review in Studio link. Writes nothing and never launches.',
            category: ['OpenFOAM', 'Run'],
            inputSchema: {
                type: 'object',
                properties: {
                    evidenceId: { type: 'string', description: 'Captured draft review evidence id.' },
                    changes: {
                        type: 'object',
                        description: 'Optional typed case fields: endTime, deltaT, writeInterval, processes.',
                        maxProperties: 4,
                        additionalProperties: { type: 'number' }
                    }
                },
                required: ['evidenceId'],
                additionalProperties: false
            },
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: whenDashboard,
            invoke: (input) => this.guard(() => this.previewRunPlan(input))
        });

        registry.register({
            id: OPENFOAM_PREVIEW_VIEW_RECIPE_CAPABILITY,
            title: 'Preview OpenFOAM view recipe',
            description:
                'Validate and describe one exact write, region, field/component, and clip, comparison, or chart view for a captured saved attempt. Returns a readable recipe and reasons for unavailable targets; no viewer side effects.',
            category: ['OpenFOAM', 'Results'],
            inputSchema: {
                type: 'object',
                properties: {
                    evidenceId: { type: 'string', description: 'Captured saved-view evidence id from Results.' },
                    write: { type: 'string', description: 'Optional exact written-time label.' },
                    region: { type: 'string', description: 'Optional exact region id.' },
                    field: { type: 'string', description: 'Optional written field name.' },
                    component: { type: 'integer', enum: [0, 1, 2], description: 'Optional vector component.' },
                    view: {
                        type: 'string',
                        enum: ['field', 'clip', 'comparison', 'chart'],
                        description: 'Optional view kind.'
                    },
                    comparisonRunId: { type: 'string', description: 'Optional saved attempt id for a comparison view.' },
                    clip: {
                        type: 'object',
                        description: 'World-coordinate origin and axis-aligned normal for a clip view.',
                        properties: {
                            origin: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
                            normal: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }
                        },
                        required: ['origin', 'normal'],
                        additionalProperties: false
                    },
                    chart: {
                        type: 'object',
                        properties: { kind: { type: 'string', enum: ['probe', 'profile', 'surface'] }, label: { type: 'string' } },
                        required: ['kind', 'label'],
                        additionalProperties: false
                    }
                },
                additionalProperties: false
            },
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: whenDashboard,
            invoke: (input) => this.guard(() => this.previewViewRecipe(input))
        });

        registry.register({
            id: OPENFOAM_PREVIEW_TEMPLATE_PARAMETERS_CAPABILITY,
            title: 'Preview OpenFOAM case parameters',
            description:
                'Validate supported custom case or descriptor-driven template parameter edits, return a before/after changeSet, and store a bounded proposal. Writes nothing and never authors raw dictionaries.',
            category: ['OpenFOAM', 'Case'],
            inputSchema: {
                type: 'object',
                properties: {
                    templateId: {
                        type: 'string',
                        description: 'Buildable template id. Defaults to the active project template.'
                    },
                    parameters: parametersSchema,
                    draftName: { type: 'string', description: 'Preview a new unsaved blank draft with this name.' },
                    solver: {
                        type: 'string',
                        enum: ['icoFoam', 'buoyantPimpleFoam', 'chtMultiRegionFoam'],
                        description: 'Optional solver for a new draft.'
                    },
                    blockSize: {
                        type: 'array',
                        items: { type: 'number' },
                        description: 'Three block dimensions in metres. New draft only.'
                    },
                    blockCells: { type: 'array', items: { type: 'number' }, description: 'Three block cell counts. New draft only.' },
                    boundaryRoles: {
                        type: 'object',
                        additionalProperties: { type: 'string', enum: ['inlet', 'outlet', 'wall', 'symmetry'] },
                        description: 'Explicitly agreed role by existing named patch in the active custom draft.'
                    }
                },
                additionalProperties: false
            },
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: whenDashboard,
            invoke: (input) => this.guard(() => this.previewTemplateParameters(input))
        });

        registry.register({
            id: OPENFOAM_APPLY_TEMPLATE_PARAMETERS_CAPABILITY,
            title: 'Apply OpenFOAM case parameters',
            description:
                'Apply a previewed template-parameter edit by proposal id, reject a stale preview, mark the project dirty, and register a one-shot undo. Requires explicit confirmation.',
            category: ['OpenFOAM', 'Case'],
            inputSchema: {
                type: 'object',
                properties: {
                    proposalId: {
                        type: 'string',
                        description: 'Proposal id returned by nuke.openfoam.previewTemplateParameters.'
                    }
                },
                required: ['proposalId'],
                additionalProperties: false
            },
            risk: 'write',
            annotations: deriveAnnotations('write'),
            requiresConfirmation: true,
            undoable: true,
            when: whenDashboard,
            invoke: (input) => this.guard(() => this.applyTemplateParameters(input))
        });

        registry.register({
            id: OPENFOAM_CREATE_PROJECT_CAPABILITY,
            title: 'Create OpenFOAM project',
            description:
                'Create an unsaved .nuke-openfoam project from a buildable template, name, and parameter overrides. Rejects reference-only templates, never builds or runs, and registers a one-shot undo. Requires explicit confirmation.',
            category: ['OpenFOAM', 'Project'],
            inputSchema: {
                type: 'object',
                properties: {
                    templateId: {
                        type: 'string',
                        description: 'Buildable template id: slab-1d-1g, 2d-fftf, generic-pwr, 3d-small-esfr, msr, or htgr.'
                    },
                    name: { type: 'string', description: 'Project name; the project starts unsaved.' },
                    parameters: parametersSchema
                },
                required: ['templateId', 'name'],
                additionalProperties: false
            },
            risk: 'write',
            annotations: deriveAnnotations('write'),
            requiresConfirmation: true,
            undoable: true,
            when: whenDashboard,
            invoke: (input) => this.guard(() => this.createProject(input))
        });

        registry.register({
            id: OPENFOAM_READ_SWEEP_CAPABILITY,
            title: 'Explain a saved OpenFOAM sweep',
            description:
                'Read one saved sweep for the active project: its frozen plan (parameter, values, processes, timeout, baseline) and bounded per-variant outcomes with the key metric each latest attempt reported. Pass sweepId only when the user named a sweep; otherwise the most recent saved sweep is read. Read-only; never starts or retries a variant.',
            category: ['OpenFOAM', 'Sweep'],
            inputSchema: {
                type: 'object',
                properties: {
                    sweepId: { type: 'string', description: 'Optional saved sweep id. Omit to read the most recent saved sweep.' }
                },
                additionalProperties: false
            },
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: whenDashboard,
            invoke: (input) => this.guard(() => this.readSweep(input))
        });

        registry.register({
            id: OPENFOAM_PREVIEW_READINESS_FIXES_CAPABILITY,
            title: 'Preview OpenFOAM readiness fixes',
            description:
                'From the current validation and readiness findings, propose concrete parameter fixes and preview them through the existing template/custom preview machinery, returning the usual before/after changeSet and proposal id. Fixes the preview machinery cannot apply (toolchain registration or repair, source script, Python/MPI installation, remote profile) are returned as manual guidance text and are never executed. Writes nothing.',
            category: ['OpenFOAM', 'Case'],
            inputSchema: emptyInput,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: whenDashboard,
            invoke: (input) => this.guard(() => this.previewReadinessFixes(input))
        });
    }

    /** Run a handler and convert any thrown error into a failed result. */
    protected async guard(run: () => Promise<NukeCapabilityResult> | NukeCapabilityResult): Promise<NukeCapabilityResult> {
        try {
            return await run();
        } catch (error) {
            return { ok: false, message: `The OpenFOAM capability failed: ${errorMessage(error)}` };
        }
    }

    /** Read the active state, or `undefined` when no project is loaded. */
    protected activeState(): OpenFOAMCaseState | undefined {
        const state = this.stateManager.getState();
        return this.stateManager.hasProject && !isCustomProject(state) ? state : undefined;
    }

    /** Bounded environment summary from the last probe. */
    protected environmentSummary(): {
        readonly checked: boolean;
        readonly ready: boolean;
        readonly success: boolean;
        readonly missing: readonly string[];
        readonly findings: readonly OpenFOAMFinding[];
    } {
        if (this.stateManager.hasProject && isCustomProject(this.stateManager.getState())) {
            const context = this.uiContext.getSnapshot();
            return {
                checked: context.environmentChecked === true,
                ready: context.environmentReady === true,
                success: context.environmentChecked === true,
                missing: context.environmentMissing ?? [],
                findings: []
            };
        }
        const status: FfnEnvironmentStatus | undefined = this.toolchainStatus.status;
        const missing = (status?.missing ?? [])
            .map((entry) => entry.trim())
            .filter((entry) => entry.length > 0)
            .slice(0, 8);
        return {
            checked: status !== undefined,
            ready: status?.ready === true,
            success: status?.success === true,
            missing,
            findings: boundFindings(status?.findings ?? [], OPENFOAM_MAX_ENVIRONMENT_FINDINGS)
        };
    }

    /** Bounded status for the current or latest run. */
    protected runStatusData(): OpenFOAMRunStatusData {
        const snapshot = this.uiContext.getSnapshot();
        const run = snapshot.run;
        const runState = snapshot.runState ?? run?.status ?? 'idle';
        return {
            runState,
            checked: run !== undefined,
            ...(run?.phase !== undefined ? { phase: run.phase } : {}),
            ...(run?.keff !== undefined ? { keff: run.keff } : {}),
            ...(run?.power !== undefined ? { power: run.power } : {}),
            ...(run?.residualCount !== undefined ? { residualCount: run.residualCount } : {}),
            ...(run?.logTail !== undefined ? { logTail: run.logTail.slice(0, OPENFOAM_UI_CONTEXT_MAX_LOG_TAIL) } : {}),
            ...(run?.startedAt !== undefined ? { startedAt: run.startedAt } : {})
        };
    }

    /** One-line run description that never invents values. */
    protected describeRun(status: OpenFOAMRunStatusData): string {
        switch (status.runState) {
            case 'running':
                return `The OpenFOAM run is ${status.phase ?? 'running'}${
                    status.residualCount !== undefined
                        ? ` with ${status.residualCount} residual row${status.residualCount === 1 ? '' : 's'}`
                        : ''
                }.`;
            case 'succeeded':
                return `The last OpenFOAM run completed successfully${
                    status.keff !== undefined ? ` with k-eff ${status.keff}` : ''
                }${status.power !== undefined ? ` and power ${status.power}` : ''}.`;
            case 'failed':
                return 'The last OpenFOAM run failed. Review the run log and environment findings before trying again.';
            case 'cancelled':
                return 'The last OpenFOAM run was cancelled.';
            case 'idle':
            default:
                if (status.checked) {
                    return 'The last OpenFOAM run is idle.';
                }
                if (status.lastSavedAttempt !== undefined) {
                    const saved = status.lastSavedAttempt;
                    const label = saved.label !== undefined ? ` (${saved.label})` : '';
                    const metrics =
                        saved.keff !== undefined
                            ? ` with k-eff ${saved.keff}${saved.power !== undefined ? ` and power ${saved.power}` : ''}`
                            : '';
                    return `No run is active in this session; the last saved OpenFOAM run${label} ${saved.status}${metrics}.`;
                }
                return 'No OpenFOAM run has started in this session. Build the case and start a run from the Run tab.';
        }
    }

    /** Read-only log patterns with bounded evidence. */
    protected analyzeRunLog(logTail: string | undefined, runState: NukeContextRunState): OpenFOAMFinding[] {
        const findings: OpenFOAMFinding[] = [];
        if (runState === 'failed') {
            findings.push(finding('error', 'openfoam.run-failed', 'The last run did not complete successfully.'));
        } else if (runState === 'cancelled') {
            findings.push(finding('warning', 'openfoam.run-cancelled', 'The last run was cancelled before it finished.'));
        }
        if (logTail === undefined || logTail.trim().length === 0) {
            if (runState === 'failed' || runState === 'running') {
                findings.push(finding('warning', 'openfoam.log-unavailable', 'No run log tail is available in the current context.'));
            }
            return findings;
        }
        const patterns: readonly { code: string; severity: OpenFOAMFinding['severity']; pattern: RegExp; message: string }[] = [
            {
                code: 'openfoam.log-fatal-error',
                severity: 'error',
                pattern: /foam fatal (?:io )?error/i,
                message: 'The log reports a fatal OpenFOAM error.'
            },
            {
                code: 'openfoam.log-floating-point',
                severity: 'error',
                pattern: /floating point exception|sigfpe/i,
                message: 'The log reports a floating-point exception.'
            },
            {
                code: 'openfoam.log-mpi-abort',
                severity: 'error',
                pattern: /mpi_abort|mpirun detected/i,
                message: 'The log reports an MPI abort.'
            },
            {
                code: 'openfoam.log-segmentation-fault',
                severity: 'error',
                pattern: /segmentation fault|sigsegv/i,
                message: 'The log reports a segmentation fault.'
            },
            {
                code: 'openfoam.log-divergence',
                severity: 'warning',
                pattern: /boundedness|bounding|divergen/i,
                message: 'The log mentions bounding or divergence; the solution may not be stable.'
            },
            {
                code: 'openfoam.log-not-converged',
                severity: 'warning',
                pattern: /not converged|did not converge|maximum number of iterations/i,
                message: 'The log reports a convergence problem.'
            }
        ];
        const lines = logTail.split('\n');
        for (const entry of patterns) {
            const line = lines.find((candidate) => entry.pattern.test(candidate));
            if (line === undefined) {
                continue;
            }
            findings.push(finding(entry.severity, entry.code, entry.message, undefined, `Log evidence: ${boundText(line, 240) ?? ''}`));
        }
        return findings;
    }

    /** Resolve one buildable template card, falling back only when the catalog is unavailable. */
    protected async resolveTemplateCard(templateId: string): Promise<OpenFOAMTemplateResolution> {
        let catalogTemplates: OpenFOAMTemplateCard[] | undefined;
        let references: OpenFOAMTemplateCard[] = [];
        try {
            const catalog = await this.frontendService.listTutorials();
            if (catalog.success === true && catalog.templates.length > 0) {
                const cards = partitionTemplates(catalog.templates);
                catalogTemplates = [...cards.buildable];
                references = [...cards.references];
            }
        } catch {
            catalogTemplates = undefined;
        }
        if (catalogTemplates !== undefined) {
            const buildable = catalogTemplates.find((card) => card.id === templateId);
            if (buildable !== undefined) {
                return { ok: true, card: buildable, catalogAvailable: true };
            }
            if (references.some((card) => card.id === templateId)) {
                return {
                    ok: false,
                    catalogAvailable: true,
                    finding: finding(
                        'error',
                        REFERENCE_ONLY_TEMPLATE,
                        `The '${templateId}' template is a read-only reference and cannot be created in this build.`,
                        'templateId',
                        `Use one of the buildable templates: ${catalogTemplates.map((card) => card.id).join(', ')}.`
                    )
                };
            }
            return {
                ok: false,
                catalogAvailable: true,
                finding: finding('error', UNKNOWN_TEMPLATE, `Unknown OpenFOAM template '${templateId}'.`, 'templateId')
            };
        }
        const fallback = [...fallbackBuildableTemplates(), fallbackGuidedTemplateCard()];
        const card = fallback.find((candidate) => candidate.id === templateId);
        if (card !== undefined) {
            return { ok: true, card, catalogAvailable: false };
        }
        return {
            ok: false,
            catalogAvailable: false,
            finding: finding(
                'error',
                UNKNOWN_TEMPLATE,
                `The template catalog is unavailable and '${templateId}' is not a built-in buildable template.`,
                'templateId'
            )
        };
    }

    /** Summarize the active case with bounded counts and no cross-section vectors. */
    summarizeCase(): NukeCapabilityResult {
        const state = this.stateManager.getState();
        if (!this.stateManager.hasProject) {
            return { ok: false, message: NO_PROJECT_MESSAGE };
        }
        const snapshot = this.uiContext.getSnapshot();
        if (isCustomProject(state)) {
            return {
                ok: true,
                data: {
                    kind: state.kind,
                    name: boundText(state.metadata.name, MAX_PROJECT_NAME),
                    projectPath: boundText(this.stateManager.projectPath, 512),
                    dirty: this.stateManager.dirty,
                    currentTab: snapshot.activeTab,
                    environment: this.environmentSummary(),
                    ...(state.kind === 'custom'
                        ? {
                              solver: state.solver,
                              mesh: state.mesh && {
                                  kind: state.mesh.kind,
                                  units: 'units' in state.mesh ? state.mesh.units : 'm',
                                  cells: state.mesh.kind === 'block' ? state.mesh.cells : undefined
                              },
                              patches: state.patches?.slice(0, 20).map(({ name, role }) => ({ name: boundText(name, 100), role })),
                              run: {
                                  processes: state.processes,
                                  endTime: state.endTime,
                                  deltaT: state.deltaT,
                                  writeInterval: state.writeInterval
                              },
                              thermal: !!state.thermal,
                              solid: !!state.solidLayer
                          }
                        : { source: boundText(state.source, 512) })
                }
            };
        }
        const environment = this.environmentSummary();
        const zones = state.nuclearData.zones.slice(0, OPENFOAM_MAX_ZONE_ROWS);
        const crossSection = Array.isArray(state.mesh.crossSection)
            ? state.mesh.crossSection.filter((value) => Number.isFinite(value))
            : [];
        return {
            ok: true,
            data: {
                templateId: boundText(state.templateId, 64),
                projectPath: boundText(this.stateManager.projectPath, 512),
                projectFile: boundText(snapshot.projectFile ?? state.artifacts.projectFile, 512),
                name: boundText(state.metadata.name, MAX_PROJECT_NAME),
                description: boundText(state.metadata.description, MAX_DESCRIPTION),
                solver: state.solver,
                dirty: this.stateManager.dirty,
                currentTab: snapshot.activeTab,
                mesh: {
                    kind: state.mesh.kind,
                    region: boundText(state.mesh.region, 128),
                    length: Number.isFinite(state.mesh.length) ? state.mesh.length : undefined,
                    cells: Number.isFinite(state.mesh.cells) ? state.mesh.cells : undefined,
                    crossSection
                },
                run: {
                    endTime: Number.isFinite(state.run.endTime) ? state.run.endTime : undefined,
                    deltaT: Number.isFinite(state.run.deltaT) ? state.run.deltaT : undefined,
                    writeInterval: Number.isFinite(state.run.writeInterval) ? state.run.writeInterval : undefined,
                    writeControl: boundText(state.run.writeControl, 64),
                    adjustTimeStep: typeof state.run.adjustTimeStep === 'boolean' ? state.run.adjustTimeStep : undefined,
                    processes: Number.isFinite(state.run.processes) ? state.run.processes : undefined
                },
                nuclearData: {
                    stateName: boundText(state.nuclearData.stateName, 128),
                    provenance: state.nuclearData.provenance?.source,
                    zoneCount: state.nuclearData.zones.length,
                    zoneNames: zones.map((zone) => boundText(zone.name, 64)),
                    energyGroupCounts: groupCounts(state.nuclearData.zones, 'removalXS'),
                    delayedGroupCounts: groupCounts(state.nuclearData.zones, 'decayConstant'),
                    zones: zones.map((zone) => ({
                        name: boundText(zone.name, 64),
                        fuelFraction: Number.isFinite(zone.fuelFraction) ? zone.fuelFraction : undefined,
                        energyGroups: Array.isArray(zone.removalXS) ? zone.removalXS.length : 0,
                        delayedGroups: Array.isArray(zone.decayConstant) ? zone.decayConstant.length : 0
                    }))
                },
                environment: {
                    checked: environment.checked,
                    ready: environment.ready,
                    missing: environment.missing
                },
                runState: snapshot.runState ?? 'idle'
            }
        };
    }

    /** Validate the state and the recorded template parameter values. */
    async validateCase(): Promise<NukeCapabilityResult> {
        const state = this.stateManager.getState();
        if (!this.stateManager.hasProject) {
            return { ok: false, message: NO_PROJECT_MESSAGE };
        }
        const findings = isCustomProject(state) ? customProjectFindings(state, state.kind === 'custom') : [...validateOpenFOAMState(state)];
        if (!isCustomProject(state)) {
            const resolution = await this.resolveTemplateCard(state.templateId);
            if (resolution.ok) {
                findings.push(...validateTemplateParameters(resolution.card, templateParameterValuesFromState(state, resolution.card)));
            } else if (resolution.finding.code === REFERENCE_ONLY_TEMPLATE) {
                findings.push(resolution.finding);
            }
        }
        const counts = summarizeOpenFOAMFindings(findings);
        const bounded = boundFindings(findings);
        return {
            ok: true,
            message: counts.valid
                ? `The OpenFOAM case is valid${counts.warnings > 0 ? ` with ${counts.warnings} warning${counts.warnings === 1 ? '' : 's'}` : ''}.`
                : `The OpenFOAM case has ${counts.errors} error${counts.errors === 1 ? '' : 's'}.`,
            ...(findings.length > bounded.length ? { warnings: [`Findings truncated to ${bounded.length}.`] } : {}),
            artifacts:
                isCustomProject(state) && state.kind === 'custom'
                    ? bounded
                          .filter(({ path }) => path)
                          .slice(0, 6)
                          .map(({ path, message }) => ({
                              kind: 'json' as const,
                              label: 'Review: ' + message,
                              uri: this.uiContext.captureFieldLink(state.metadata.created, this.stateManager.projectPath, path!)
                          }))
                    : undefined,
            data: {
                ...(isCustomProject(state) ? { kind: state.kind } : { templateId: state.templateId }),
                valid: counts.valid,
                findings: bounded,
                counts
            }
        };
    }

    /** Report the last toolchain probe without starting another one. */
    async getEnvironmentStatus(): Promise<NukeCapabilityResult> {
        const environment = this.environmentSummary();
        return {
            ok: true,
            message: environment.checked
                ? environment.ready
                    ? 'The OpenFOAM toolchain is ready.'
                    : `The OpenFOAM toolchain is incomplete${environment.missing.length > 0 ? `: ${environment.missing.join(', ')}` : '.'}`
                : 'The OpenFOAM environment has not been checked in this session.',
            data: {
                checked: environment.checked,
                ready: environment.ready,
                success: environment.success,
                missing: environment.missing,
                findings: environment.findings
            }
        };
    }

    /** Report the bounded run context. */
    async getRunStatus(): Promise<NukeCapabilityResult> {
        const data = await this.runStatusWithSavedAttempt();
        return {
            ok: true,
            message: this.describeRun(data),
            data
        };
    }

    /**
     * Snapshot run status, falling back to the latest saved attempt when the
     * session snapshot has no run (e.g. the dashboard was reopened on the Case
     * tab). Saved attempts are read through the existing inventory only.
     */
    private async runStatusWithSavedAttempt(): Promise<OpenFOAMRunStatusData> {
        const data = this.runStatusData();
        if (data.checked) {
            return data;
        }
        const saved = await this.latestSavedAttemptSummary();
        return saved === undefined ? data : { ...data, lastSavedAttempt: saved };
    }

    /** Bounded summary of the most recent saved attempt, or undefined. */
    private async latestSavedAttemptSummary(): Promise<OpenFOAMSavedAttemptSummary | undefined> {
        const project = this.stateManager.projectPath;
        if (!this.stateManager.hasProject || project === undefined) {
            return undefined;
        }
        try {
            const inventory = await this.frontendService.listSavedRuns(project);
            if (!inventory.success || inventory.runs.length === 0 || this.stateManager.projectPath !== project) {
                return undefined;
            }
            const latest = [...inventory.runs].sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
            return {
                id: latest.id,
                ...(latest.displayName !== undefined ? { label: latest.displayName.slice(0, 128) } : {}),
                status: latest.status,
                ...(latest.templateId !== undefined ? { templateId: latest.templateId } : {}),
                ...(latest.solver !== undefined ? { solver: latest.solver } : {}),
                startedAt: latest.startedAt,
                ...(latest.finishedAt !== undefined ? { finishedAt: latest.finishedAt } : {}),
                ...(typeof latest.result?.keff === 'number' ? { keff: latest.result.keff } : {}),
                ...(typeof latest.result?.power === 'number' ? { power: latest.result.power } : {})
            };
        } catch {
            return undefined;
        }
    }

    private async scopedRun(input: unknown, current: () => Promise<NukeCapabilityResult>): Promise<NukeCapabilityResult> {
        const evidenceId = readString(readRecord(input), 'evidenceId');
        if (evidenceId === undefined) {
            return current();
        }
        const project = this.stateManager.projectPath;
        const evidence = this.uiContext.readEvidence(evidenceId, project);
        if (evidence !== undefined && project !== undefined) {
            const inventory = await this.frontendService.listSavedRuns(project);
            const attempt = inventory.runs.find(({ id }) => id === evidence.runId);
            if (!inventory.success || !attempt || this.stateManager.projectPath !== project) {
                return this.evidenceFailure(EVIDENCE_STALE, 'The selected attempt is no longer available in this project.');
            }
            return this.describeSavedEvidence(attempt, evidence.measurement);
        }
        const review = await this.reviewEvidenceResult(evidenceId);
        if (review !== undefined) {
            return review;
        }
        const study = await this.studyEvidenceResult(evidenceId);
        if (study !== undefined) {
            return study;
        }
        return this.evidenceFailure(
            EVIDENCE_UNAVAILABLE,
            'This evidence expired, belongs to another project, or was not captured by Studio. Reopen the action from the project.'
        );
    }

    /** Capture-aware project identity, including unsaved drafts. */
    private projectKey(): string | undefined {
        if (!this.stateManager.hasProject) {
            return undefined;
        }
        return openFOAMProjectKey(this.stateManager.projectPath, this.stateManager.getState());
    }

    /** Current revision of the active draft. */
    private draftRevision(): string {
        return openFOAMProjectRevision(this.stateManager.getState());
    }

    /** Re-read one saved attempt through the read-only inventory. */
    private async findSavedRun(project: string, runId: string): Promise<SavedFfnRun | undefined> {
        try {
            const inventory = await this.frontendService.listSavedRuns(project);
            return inventory.success === true ? inventory.runs.find(({ id }) => id === runId) : undefined;
        } catch {
            return undefined;
        }
    }

    /** Stable failure with one bounded finding. */
    private evidenceFailure(code: string, message: string, extra: Record<string, unknown> = {}): NukeCapabilityResult {
        return {
            ok: false,
            message,
            data: {
                code,
                findings: [finding('error', code, message)],
                ...extra
            }
        };
    }

    /** Resolve a captured review for the active project and revision. */
    private async reviewEvidenceResult(evidenceId: string, findingId?: string): Promise<NukeCapabilityResult | undefined> {
        const project = this.projectKey();
        if (project === undefined) {
            return undefined;
        }
        const entry = this.uiContext.evidence.readReview(evidenceId, project);
        if (entry === undefined) {
            return undefined;
        }
        if (entry.scope === 'draft' && entry.revision !== this.draftRevision()) {
            return this.evidenceFailure(
                EVIDENCE_STALE,
                'The reviewed draft changed after this evidence was captured. Open the finding again from the current review.'
            );
        }
        if (entry.scope === 'attempt') {
            if (entry.runId === undefined) {
                return this.evidenceFailure(EVIDENCE_UNAVAILABLE, 'The captured attempt evidence has no saved attempt id.');
            }
            const attempt = await this.findSavedRun(project, entry.runId);
            if (this.projectKey() !== project || attempt === undefined || openFOAMAttemptRevision(attempt) !== entry.revision) {
                return this.evidenceFailure(
                    EVIDENCE_STALE,
                    'The reviewed attempt changed or is no longer available. Reopen the evidence from Results.'
                );
            }
        }
        const findings = findingId === undefined ? entry.findings : entry.findings.filter((candidate) => candidate.id === findingId);
        if (findingId !== undefined && findings.length === 0) {
            return {
                ok: false,
                message: `The captured review has no finding with id ${findingId.slice(0, 64)}.`,
                data: {
                    code: UNKNOWN_REVIEW_FINDING,
                    findingId: findingId.slice(0, 64),
                    findings: entry.findings.map(({ id, code }) => ({ id, code })).slice(0, OPENFOAM_EVIDENCE_MAX_FINDINGS)
                }
            };
        }
        const bounded = findings.slice(0, OPENFOAM_EVIDENCE_MAX_FINDINGS);
        return {
            ok: true,
            message:
                findingId === undefined
                    ? `Read ${bounded.length} review finding${bounded.length === 1 ? '' : 's'} from the captured ${entry.scope} review.`
                    : `Read review finding ${findingId}.`,
            data: {
                scope: entry.scope,
                revision: entry.revision,
                ...(entry.runId !== undefined
                    ? {
                          attempt: {
                              id: entry.runId,
                              ...(entry.attemptName !== undefined ? { name: entry.attemptName } : {}),
                              ...(entry.attemptStatus !== undefined ? { status: entry.attemptStatus } : {})
                          }
                      }
                    : {}),
                summary: entry.summary,
                findings: bounded,
                findingCount: entry.findings.length,
                assessments: entry.assessments,
                writes: entry.writes,
                links: entry.links,
                provenance: {
                    capturedAt: new Date(entry.createdAt).toISOString(),
                    scope: entry.scope,
                    ...(entry.runId !== undefined ? { runId: entry.runId } : {}),
                    ...(entry.attemptStatus !== undefined ? { attemptStatus: entry.attemptStatus } : {}),
                    writeCount: entry.writes.length,
                    linkCount: entry.links.length
                },
                ...(entry.plan !== undefined ? { plan: entry.plan } : {}),
                truncated: entry.truncated,
                ...(findingId !== undefined ? { findingId } : {})
            }
        };
    }

    /** Resolve a captured study for the active project and its owned attempts. */
    private async studyEvidenceResult(evidenceId: string): Promise<NukeCapabilityResult | undefined> {
        const project = this.projectKey();
        if (project === undefined) {
            return undefined;
        }
        const entry = this.uiContext.evidence.readStudy(evidenceId, project);
        if (entry === undefined) {
            return undefined;
        }
        for (const captured of entry.runs) {
            const attempt = await this.findSavedRun(project, captured.runId);
            if (attempt === undefined || openFOAMAttemptRevision(attempt) !== captured.revision) {
                return this.evidenceFailure(
                    EVIDENCE_STALE,
                    'A saved attempt in this study changed or is no longer available. Reopen the study from Results.'
                );
            }
        }
        if (this.projectKey() !== project) {
            return this.evidenceFailure(EVIDENCE_STALE, 'The active project changed while reading the study.');
        }
        const { verdict } = entry;
        return {
            ok: true,
            message:
                verdict === 'passed'
                    ? `The captured ${entry.studyKind} study met its recorded criterion.`
                    : verdict === 'failed'
                      ? `The captured ${entry.studyKind} study did not meet its recorded criterion.`
                      : entry.verdictDetail,
            data: {
                studyKind: entry.studyKind,
                title: entry.title,
                revision: entry.revision,
                definition: entry.definition,
                rows: entry.rows.slice(0, OPENFOAM_EVIDENCE_MAX_STUDY_ROWS),
                ...(entry.unit !== undefined ? { unit: entry.unit } : {}),
                ...(entry.write !== undefined ? { write: entry.write } : {}),
                ...(entry.criterion !== undefined ? { criterion: entry.criterion } : {}),
                method: entry.method,
                verdict,
                verdictDetail: entry.verdictDetail,
                ...(entry.report !== undefined ? { report: entry.report } : {}),
                runs: entry.runs,
                truncated: entry.truncated
            },
            artifacts: [
                {
                    kind: 'json' as const,
                    label: entry.report?.label ?? 'Study details',
                    uri: `nuke-openfoam-study:/${entry.id}`
                }
            ]
        };
    }

    /** Read one captured review, optionally narrowed to one finding. */
    async readReview(input: unknown): Promise<NukeCapabilityResult> {
        const record = readRecord(input);
        const unknown = unknownInputField(record, ['evidenceId', 'findingId']);
        if (unknown !== undefined) {
            return this.evidenceFailure(EVIDENCE_UNAVAILABLE, `Unknown input field "${unknown.slice(0, 64)}". Provide evidenceId.`);
        }
        const evidenceId = readString(record, 'evidenceId')?.trim();
        if (evidenceId === undefined || evidenceId.length === 0) {
            return this.evidenceFailure(EVIDENCE_UNAVAILABLE, 'A review evidenceId captured by OpenFOAM Studio is required.');
        }
        const findingId = readString(record, 'findingId')?.trim();
        const review = await this.reviewEvidenceResult(evidenceId, findingId);
        return (
            review ??
            this.evidenceFailure(
                EVIDENCE_UNAVAILABLE,
                'This review evidence expired or belongs to another project. Open the finding again from Studio.'
            )
        );
    }

    /** Read one captured study and its deterministic verdict. */
    async readStudy(input: unknown): Promise<NukeCapabilityResult> {
        const record = readRecord(input);
        const unknown = unknownInputField(record, ['evidenceId']);
        if (unknown !== undefined) {
            return this.evidenceFailure(EVIDENCE_UNAVAILABLE, `Unknown input field "${unknown.slice(0, 64)}". Provide evidenceId.`);
        }
        const evidenceId = readString(record, 'evidenceId')?.trim();
        if (evidenceId === undefined || evidenceId.length === 0) {
            return this.evidenceFailure(EVIDENCE_UNAVAILABLE, 'A study evidenceId captured by OpenFOAM Studio is required.');
        }
        const study = await this.studyEvidenceResult(evidenceId);
        return (
            study ??
            this.evidenceFailure(
                EVIDENCE_UNAVAILABLE,
                'This study evidence expired or belongs to another project. Open the study again from Studio.'
            )
        );
    }

    /**
     * Read one saved sweep: its frozen plan plus bounded per-variant outcomes
     * from the latest attempt of each variant. An omitted sweepId reads the
     * most recent saved sweep; a missing or unreadable sweep is a structured
     * failure, never a guess. Read-only: variants are never started or retried.
     */
    async readSweep(input: unknown): Promise<NukeCapabilityResult> {
        const record = readRecord(input);
        const unknown = unknownInputField(record, ['sweepId']);
        if (unknown !== undefined) {
            return this.evidenceFailure(SWEEP_UNAVAILABLE, `Unknown input field "${unknown.slice(0, 64)}". Provide sweepId only.`);
        }
        const sweepId = boundText(readString(record, 'sweepId'), 200);
        const projectFile = this.stateManager.projectPath;
        if (!this.stateManager.hasProject || projectFile === undefined) {
            return this.evidenceFailure(
                MISSING_SWEEP,
                'Open and save an OpenFOAM project before reading a saved sweep.',
                sweepId !== undefined ? { sweepId } : {}
            );
        }
        if (typeof this.frontendService.listSweeps !== 'function') {
            return this.evidenceFailure(SWEEP_UNAVAILABLE, 'Saved sweeps cannot be listed in this build.');
        }
        let listed: ListFfnSweepsResult;
        try {
            listed = await this.frontendService.listSweeps(projectFile);
        } catch {
            return this.evidenceFailure(SWEEP_UNAVAILABLE, 'The saved sweeps for this project could not be read.');
        }
        if (this.stateManager.projectPath !== projectFile) {
            return this.evidenceFailure(EVIDENCE_STALE, 'The active project changed while reading the sweep.');
        }
        if (listed?.success !== true) {
            const listedFindings = boundFindings(listed?.findings ?? [], 8);
            return this.evidenceFailure(
                SWEEP_UNAVAILABLE,
                'The saved sweeps for this project could not be read.',
                listedFindings.length > 0 ? { findings: listedFindings } : {}
            );
        }
        const sweeps = Array.isArray(listed.sweeps) ? listed.sweeps : [];
        if (sweeps.length === 0) {
            return this.evidenceFailure(MISSING_SWEEP, 'This project has no saved sweeps.', sweepId !== undefined ? { sweepId } : {});
        }
        const selected =
            sweepId !== undefined
                ? sweeps.find((sweep) => sweep.id === sweepId)
                : [...sweeps].sort((left, right) => sweepCreatedOrder(left) - sweepCreatedOrder(right)).at(-1);
        if (selected === undefined) {
            return this.evidenceFailure(MISSING_SWEEP, `No saved sweep with id ${sweepId ?? ''} exists in this project.`, {
                sweepId,
                availableSweepIds: sweeps
                    .slice(0, 8)
                    .map((sweep) => boundText(sweep.id, 200))
                    .filter((id): id is string => id !== undefined)
            });
        }
        return this.describeSweep(selected, sweeps, sweepId !== undefined ? 'sweepId' : 'mostRecent');
    }

    /** Bounded frozen-plan and per-variant payload for one saved sweep. */
    private describeSweep(
        sweep: SavedFfnSweep,
        allSweeps: readonly SavedFfnSweep[],
        selectedBy: 'sweepId' | 'mostRecent'
    ): NukeCapabilityResult {
        const spec = OPENFOAM_SWEEP_PARAMETERS[sweep.parameter] ?? { label: String(sweep.parameter), unit: '' };
        const ordered = [...(Array.isArray(sweep.variants) ? sweep.variants : [])].sort((left, right) => left.index - right.index);
        const bounded = ordered.slice(0, OPENFOAM_SWEEP_MAX_VARIANTS);
        let succeeded = 0;
        let failed = 0;
        let running = 0;
        let pending = 0;
        for (const variant of ordered) {
            const status = variant.attempts.at(-1)?.status ?? 'queued';
            if (status === 'succeeded') {
                succeeded += 1;
            } else if (status === 'failed' || status === 'interrupted' || status === 'cancelled') {
                failed += 1;
            } else if (status === 'running') {
                running += 1;
            } else {
                pending += 1;
            }
        }
        const processes = finiteNumber(sweep.processes);
        const baselineIndex = finiteNumber(sweep.baselineIndex);
        const targetTime = finiteNumber(sweep.targetTime);
        const baseCells = finiteNumber(sweep.baseCells);
        const verification = sweep.verification;
        return {
            ok: true,
            message: `Read the frozen ${spec.label} sweep with ${ordered.length} variant${ordered.length === 1 ? '' : 's'}: ${succeeded} succeeded, ${failed} failed, ${running + pending} not completed.`,
            data: {
                selectedBy,
                plan: {
                    sweepId: boundText(sweep.id, 200),
                    createdAt: boundText(sweep.createdAt, 64),
                    parameter: boundText(sweep.parameter, 64),
                    parameterLabel: spec.label,
                    ...(spec.unit.length > 0 ? { unit: spec.unit } : {}),
                    values: bounded.map((variant) => finiteNumber(variant.value)),
                    ...(processes !== undefined ? { processes: Math.floor(processes) } : {}),
                    timeoutSeconds: resolveSweepTimeoutSeconds(sweep.timeoutSeconds),
                    ...(baselineIndex !== undefined ? { baselineIndex: Math.floor(baselineIndex) } : {}),
                    ...(boundText(sweep.baseName, 200) !== undefined ? { baseName: boundText(sweep.baseName, 200) } : {}),
                    ...(boundText(sweep.customSolver, 64) !== undefined ? { customSolver: sweep.customSolver } : {}),
                    ...(targetTime !== undefined ? { targetTime } : {}),
                    ...(baseCells !== undefined ? { baseCells: Math.floor(baseCells) } : {})
                },
                variants: bounded.map((variant) => this.describeSweepVariant(variant)),
                counts: { variants: ordered.length, succeeded, failed, running, pending },
                ...(verification !== undefined
                    ? {
                          verification: {
                              quantity: boundText(verification.quantity, 64),
                              timeId: boundText(verification.timeId, 64),
                              ...(finiteNumber(verification.tolerance) !== undefined ? { tolerance: verification.tolerance } : {}),
                              additionalQuantities: (verification.additional ?? [])
                                  .slice(0, 4)
                                  .map((metric) => boundText(metric.quantity, 64))
                                  .filter((quantity): quantity is string => quantity !== undefined)
                          }
                      }
                    : {}),
                otherSweeps: allSweeps
                    .filter((candidate) => candidate.id !== sweep.id)
                    .slice(0, 8)
                    .map((candidate) => ({
                        sweepId: boundText(candidate.id, 200),
                        parameter: boundText(candidate.parameter, 64),
                        createdAt: boundText(candidate.createdAt, 64),
                        variants: Array.isArray(candidate.variants) ? candidate.variants.length : 0
                    })),
                truncated: ordered.length > bounded.length
            }
        };
    }

    /** Bounded outcome of one sweep variant from its latest attempt. */
    private describeSweepVariant(variant: SavedFfnSweep['variants'][number]): Record<string, unknown> {
        const attempts = Array.isArray(variant.attempts) ? variant.attempts : [];
        const latest = attempts.at(-1);
        const keff = finiteNumber(latest?.keff);
        const power = finiteNumber(latest?.power);
        const deltaKeff = finiteNumber(variant.deltaKeff);
        const cfd = latest?.cfdMetrics;
        const cfdMetrics: Record<string, number> = {};
        for (const key of ['time', 'pressureDrop', 'outletTemperature', 'peakTemperature'] as const) {
            const value = finiteNumber(cfd?.[key]);
            if (value !== undefined) {
                cfdMetrics[key] = value;
            }
        }
        const error = boundText(latest?.error, 256);
        return {
            index: variant.index,
            value: finiteNumber(variant.value),
            status: latest?.status ?? 'queued',
            attempts: attempts.length,
            ...(boundText(latest?.runId, 200) !== undefined ? { runId: latest?.runId } : {}),
            ...(keff !== undefined ? { keff } : {}),
            ...(power !== undefined ? { power } : {}),
            ...(deltaKeff !== undefined ? { deltaKeff } : {}),
            ...(Object.keys(cfdMetrics).length > 0 ? { cfdMetrics } : {}),
            ...(error !== undefined ? { error } : {})
        };
    }

    /**
     * Preview concrete readiness fixes through the existing template/custom
     * preview machinery. Only settings that machinery already applies become
     * changeSet edits; toolchain, source-script, Python/MPI installation, and
     * remote-profile findings are returned as manual guidance, never executed.
     * The preview itself writes nothing; applying the returned proposal id
     * stays the confirmed, undoable step.
     */
    async previewReadinessFixes(input: unknown): Promise<NukeCapabilityResult> {
        const record = readRecord(input);
        const unknown = unknownInputField(record, []);
        if (unknown !== undefined) {
            return this.evidenceFailure(
                INVALID_READINESS_FIX_REQUEST,
                `Unknown input field "${unknown.slice(0, 64)}". Provide no arguments.`
            );
        }
        if (!this.stateManager.hasProject) {
            return { ok: false, message: NO_PROJECT_MESSAGE };
        }
        const state = this.stateManager.getState();
        const fixes: OpenFOAMReadinessFix[] = [];
        const extraGuidance: string[] = [];
        let findings: OpenFOAMFinding[];
        if (isCustomProject(state)) {
            findings = [...customProjectFindings(state, state.kind === 'custom')];
            if (state.kind === 'custom') {
                fixes.push(...this.customReadinessFixes(state));
            } else {
                extraGuidance.push(
                    'External cases are read-only references. Open an editable copy or a .nuke-openfoam project to change parameters; NukeAI cannot edit the imported case.'
                );
            }
        } else {
            findings = [...validateOpenFOAMState(state)];
            const resolution = await this.resolveTemplateCard(state.templateId);
            if (resolution.ok) {
                findings.push(...validateTemplateParameters(resolution.card, templateParameterValuesFromState(state, resolution.card)));
                fixes.push(...this.templateReadinessFixes(state, resolution.card));
                if (this.mpiUnavailableInToolchain() && state.run.processes > 1 && !fixes.some(({ field }) => field === 'processes')) {
                    extraGuidance.push(
                        'MPI processes in the run settings is above 1 but MPI is unavailable in the checked toolchain. Set MPI processes to 1 in the Run tab, or install an MPI runtime and check again.'
                    );
                }
            } else {
                if (resolution.finding.code === REFERENCE_ONLY_TEMPLATE) {
                    findings.push(resolution.finding);
                }
                extraGuidance.push(resolution.finding.suggestion ?? resolution.finding.message);
            }
        }
        const environment = this.environmentSummary();
        if (environment.checked && !environment.ready) {
            const missing = environment.missing.slice(0, 8).join(', ');
            extraGuidance.push(
                `The OpenFOAM toolchain is not ready${missing.length > 0 ? ` (missing: ${missing})` : ''}. Register or repair the toolchain from Environment > Manage toolchains, or fix the OpenFOAM source script (etc/bashrc), then check again. NukeAI cannot register a toolchain, repair an install, or edit the source script.`
            );
        }
        const manualGuidance = this.readinessManualGuidance(findings, new Set(fixes.map(({ field }) => field)), extraGuidance);
        const counts = summarizeOpenFOAMFindings(findings);
        if (fixes.length === 0) {
            const bounded = boundFindings(findings);
            return {
                ok: true,
                message:
                    counts.errors > 0
                        ? 'No readiness parameter fix can be previewed for the current findings. The manual guidance lists the steps that remain.'
                        : 'No readiness findings need a parameter fix.',
                data: { fixes, manualGuidance, findings: bounded, counts, previewed: false, writes: false },
                ...(findings.length > bounded.length ? { warnings: [`Findings truncated to ${bounded.length}.`] } : {})
            };
        }
        const parameters: Record<string, TemplateParameterInputValue> = {};
        for (const fix of fixes) {
            parameters[fix.field] = fix.after;
        }
        const preview = await this.previewTemplateParameters({ parameters });
        if (!preview.ok) {
            const previewData = readRecord(preview.data);
            const previewFindings = Array.isArray(previewData.findings) ? (previewData.findings as OpenFOAMFinding[]) : [];
            return {
                ok: false,
                message: preview.message ?? 'The readiness fixes could not be previewed.',
                data: {
                    fixes,
                    manualGuidance,
                    findings: boundFindings([...findings, ...previewFindings]),
                    counts,
                    previewed: false,
                    writes: false
                }
            };
        }
        return {
            ok: true,
            message: `Previewed ${fixes.length} readiness fix${fixes.length === 1 ? '' : 'es'}. Nothing was written; review the change set, confirm to apply, and undo stays available in this session.`,
            data: {
                fixes,
                manualGuidance,
                findings: boundFindings(findings),
                counts,
                proposalId: preview.handle,
                previewed: true,
                writes: false
            },
            changeSet: preview.changeSet,
            handle: preview.handle,
            nextActions: preview.nextActions
        };
    }

    /** Concrete custom-case fixes the existing custom preview can apply. */
    private customReadinessFixes(state: OpenFOAMCustomCase): OpenFOAMReadinessFix[] {
        const fixes = new Map<string, OpenFOAMReadinessFix>();
        const missing = this.environmentSummary().missing.join(' ').toLowerCase();
        const mpiUnavailable = /(^|[^a-z])mpi([^a-z]|$)|mpirun|decomposepar|reconstructpar/.test(missing);
        const processes = state.processes;
        if (processes !== undefined) {
            let after: number | undefined;
            let reason = '';
            if (!Number.isFinite(processes) || !Number.isInteger(processes) || processes < 1) {
                after = 1;
                reason = `MPI processes must be a whole number between 1 and ${OPENFOAM_MAX_PROCESSES}; propose 1.`;
            } else if (processes > OPENFOAM_MAX_PROCESSES) {
                after = OPENFOAM_MAX_PROCESSES;
                reason = `MPI processes ${processes} exceeds the cap of ${OPENFOAM_MAX_PROCESSES}; propose the capped value.`;
            }
            if (mpiUnavailable && (after ?? processes) > 1) {
                after = 1;
                reason =
                    'MPI processes set to 1 because MPI tools (mpirun, decomposePar, or reconstructPar) are unavailable in the checked runtime; install MPI to run in parallel.';
            }
            if (after !== undefined && after !== processes) {
                fixes.set('processes', { field: 'processes', label: 'MPI processes', before: processes, after, reason });
            }
        }
        const endTime = finiteNumber(state.endTime);
        if (endTime !== undefined && endTime > 0) {
            const deltaT = finiteNumber(state.deltaT);
            if (deltaT !== undefined && deltaT > 0 && deltaT > endTime) {
                fixes.set('deltaT', {
                    field: 'deltaT',
                    label: 'deltaT',
                    before: deltaT,
                    after: endTime,
                    reason: 'The time step must fit within the run duration; propose the end time as the largest fitting time step.'
                });
            }
            const writeInterval = finiteNumber(state.writeInterval);
            if (writeInterval !== undefined && writeInterval > 0 && writeInterval > endTime) {
                fixes.set('writeInterval', {
                    field: 'writeInterval',
                    label: 'writeInterval',
                    before: writeInterval,
                    after: endTime,
                    reason: 'The write interval must fit within the run duration; propose the end time so at least the final write is reached.'
                });
            }
        }
        return [...fixes.values()];
    }

    /** Concrete template fixes the existing descriptor preview can apply. */
    private templateReadinessFixes(state: OpenFOAMCaseState, card: OpenFOAMTemplateCard): OpenFOAMReadinessFix[] {
        const fixes = new Map<string, OpenFOAMReadinessFix>();
        const values = templateParameterValuesFromState(state, card);
        const parameters = card.parameters ?? [];
        for (const parameter of parameters) {
            if (parameter.kind !== 'integer' && parameter.kind !== 'number') {
                continue;
            }
            const current = descriptorNumber(values, parameter.key);
            if (current === undefined) {
                continue;
            }
            let after: number | undefined;
            let reason = '';
            if (parameter.max !== undefined && current > parameter.max) {
                after = parameter.kind === 'integer' ? Math.floor(parameter.max) : parameter.max;
                reason = `${parameter.label} is ${current}, above its maximum ${parameter.max}; propose the capped value.`;
            } else if (parameter.kind === 'integer' && parameter.min !== undefined && current < parameter.min) {
                after = Math.ceil(parameter.min);
                reason = `${parameter.label} is ${current}, below its minimum ${parameter.min}; propose the minimum value.`;
            }
            if (after !== undefined && after !== current) {
                fixes.set(parameter.key, { field: parameter.key, label: parameter.label, before: current, after, reason });
            }
        }
        const processesParameter = parameters.find((parameter) => parameter.key === 'processes');
        const processes = descriptorNumber(values, 'processes');
        if (processesParameter !== undefined && processes !== undefined && processes > 1 && this.mpiUnavailableInToolchain()) {
            fixes.set('processes', {
                field: 'processes',
                label: processesParameter.label,
                before: processes,
                after: 1,
                reason: 'MPI processes set to 1 because MPI (or decomposePar) is unavailable in the checked toolchain; install MPI to run in parallel.'
            });
        }
        const endTime = descriptorNumber(values, 'endTime');
        if (endTime !== undefined && endTime > 0) {
            for (const key of ['deltaT', 'writeInterval'] as const) {
                const parameter = parameters.find((candidate) => candidate.key === key);
                const current = descriptorNumber(values, key);
                if (parameter !== undefined && current !== undefined && current > endTime) {
                    fixes.set(key, {
                        field: key,
                        label: parameter.label,
                        before: current,
                        after: endTime,
                        reason: `${parameter.label} exceeds the end time; propose the end time so it fits within the run duration.`
                    });
                }
            }
        }
        return [...fixes.values()];
    }

    /** Whether the last guided toolchain probe reported MPI tools unavailable. */
    private mpiUnavailableInToolchain(): boolean {
        const status = this.toolchainStatus.status;
        return status !== undefined && (status.mpiAvailable === false || status.decomposeParAvailable === false);
    }

    /** Manual steps for findings no previewable fix covers, bounded and deduplicated. */
    private readinessManualGuidance(
        findings: readonly OpenFOAMFinding[],
        fixedFields: ReadonlySet<string>,
        extra: readonly string[]
    ): string[] {
        const guidance: string[] = [];
        const seen = new Set<string>();
        const push = (text: string | undefined): void => {
            const bounded = boundText(text, MAX_FINDING_MESSAGE);
            if (bounded === undefined || seen.has(bounded) || guidance.length >= 8) {
                return;
            }
            seen.add(bounded);
            guidance.push(bounded);
        };
        for (const entry of extra) {
            push(entry);
        }
        for (const finding of findings) {
            if (finding.severity !== 'error') {
                continue;
            }
            const field = finding.path?.split('.').at(-1);
            if ((finding.path !== undefined && fixedFields.has(finding.path)) || (field !== undefined && fixedFields.has(field))) {
                continue;
            }
            push(finding.suggestion ?? finding.message);
        }
        return guidance;
    }

    /**
     * Build the shared resolver for a capability read or a user-activated
     * evidence link. Both paths re-read the retained source and use the same
     * identity checks.
     */
    engineeringEvidenceResolver(): OpenFOAMEngineeringEvidenceResolver {
        return new OpenFOAMEngineeringEvidenceResolver({
            project: () => {
                const key = this.projectKey();
                if (key === undefined) {
                    return undefined;
                }
                const file = this.stateManager.projectPath;
                return { key, ...(file === undefined ? {} : { file }) };
            },
            read: (evidenceId, project) => this.uiContext.evidence.readEngineering(evidenceId, project),
            inspectMesh: async (projectFile) => {
                try {
                    const result = await this.frontendService.customCase({ operation: 'inspectMesh', projectFile });
                    return result.success && result.meshInspection !== undefined
                        ? parseOpenFOAMMeshInspection(result.meshInspection)
                        : undefined;
                } catch {
                    return undefined;
                }
            },
            findAttempt: (projectFile, runId) => this.findSavedRun(projectFile, runId),
            writes: async (projectFile, runId) => {
                try {
                    const inventory = await this.frontendService.listRunFields({ projectFile, runId });
                    if (!inventory.success || inventory.timeUnit === undefined) {
                        return undefined;
                    }
                    const unit = inventory.timeUnit;
                    const writes = new Map<string, OpenFOAMExactWrite>();
                    for (const region of inventory.regions) {
                        for (const time of region.times) {
                            const key = `${time.id}|${time.value}|${unit}`;
                            if (!writes.has(key)) {
                                writes.set(key, { id: time.id, value: time.value, unit });
                            }
                        }
                    }
                    return [...writes.values()];
                } catch {
                    return undefined;
                }
            }
        });
    }

    /** Resolve one selected engineering evidence item for the user's open action. */
    async resolveEngineeringEvidence(evidenceId: string): Promise<OpenFOAMEngineeringEvidenceResolution> {
        return this.engineeringEvidenceResolver().resolve(evidenceId);
    }

    /** Read one captured mesh finding or thermal term or gap. */
    async readEngineeringEvidence(input: unknown): Promise<NukeCapabilityResult> {
        const record = readRecord(input);
        const unknown = unknownInputField(record, ['evidenceId']);
        if (unknown !== undefined) {
            return this.evidenceFailure(EVIDENCE_UNAVAILABLE, `Unknown input field "${unknown.slice(0, 64)}". Provide evidenceId.`);
        }
        const evidenceId = readString(record, 'evidenceId')?.trim();
        if (evidenceId === undefined || evidenceId.length === 0 || evidenceId.length > 160) {
            return this.evidenceFailure(EVIDENCE_UNAVAILABLE, 'An engineering evidenceId captured by OpenFOAM Studio is required.');
        }
        const resolution = await this.resolveEngineeringEvidence(evidenceId);
        if (!resolution.ok) {
            return this.evidenceFailure(resolution.code, resolution.message, {
                ...(resolution.kind === undefined ? {} : { kind: resolution.kind })
            });
        }
        return {
            ok: true,
            message: resolution.message,
            data: resolution.payload
        };
    }

    /** Prepare a write-free, launch-free run plan against a captured draft review. */
    async previewRunPlan(input: unknown): Promise<NukeCapabilityResult> {
        const record = readRecord(input);
        const unknown = unknownInputField(record, ['evidenceId', 'changes']);
        if (unknown !== undefined) {
            return this.evidenceFailure(INVALID_RUN_PLAN_CHANGE, `Unknown input field "${unknown.slice(0, 64)}".`);
        }
        const evidenceId = readString(record, 'evidenceId')?.trim();
        if (evidenceId === undefined || evidenceId.length === 0) {
            return this.evidenceFailure(EVIDENCE_UNAVAILABLE, 'A draft review evidenceId captured by OpenFOAM Studio is required.');
        }
        const project = this.projectKey();
        if (project === undefined) {
            return { ok: false, message: NO_PROJECT_MESSAGE };
        }
        const entry = this.uiContext.evidence.readReview(evidenceId, project);
        if (entry === undefined) {
            return this.evidenceFailure(
                EVIDENCE_UNAVAILABLE,
                'This review evidence expired or belongs to another project. Open the review again from Studio.'
            );
        }
        const isDraft = entry.scope === 'draft';
        let revision: string;
        let before: OpenFOAMRunPlanValues;
        let capturedBlockers: readonly string[];
        if (isDraft) {
            revision = this.draftRevision();
            if (entry.revision !== revision) {
                return this.evidenceFailure(
                    EVIDENCE_STALE,
                    'The draft changed after this review was captured. Reopen the review before preparing a run.'
                );
            }
            const current = this.runPlanValuesFromState(entry.plan?.timeUnit ?? 's');
            if (current === undefined) {
                return this.evidenceFailure(RUN_PLAN_SCOPE, 'Run planning requires a guided template or a custom draft.');
            }
            before = current;
            capturedBlockers = entry.plan?.blockers ?? [];
        } else {
            if (entry.runId === undefined || entry.plan === undefined) {
                return this.evidenceFailure(
                    RUN_PLAN_SCOPE,
                    'This saved-attempt review has no captured run plan. Open a draft review to prepare a run.'
                );
            }
            const attempt = await this.findSavedRun(project, entry.runId);
            if (this.projectKey() !== project || attempt === undefined || openFOAMAttemptRevision(attempt) !== entry.revision) {
                return this.evidenceFailure(
                    EVIDENCE_STALE,
                    'The reviewed attempt changed or is no longer available. Reopen the review before preparing a run.'
                );
            }
            revision = entry.revision;
            before = {
                ...(entry.plan.processes !== undefined ? { processes: entry.plan.processes } : {}),
                ...(entry.plan.endTime !== undefined ? { endTime: entry.plan.endTime } : {}),
                ...(entry.plan.deltaT !== undefined ? { deltaT: entry.plan.deltaT } : {}),
                ...(entry.plan.writeInterval !== undefined ? { writeInterval: entry.plan.writeInterval } : {}),
                timeUnit: entry.plan.timeUnit,
                ...(entry.plan.meshCells !== undefined ? { meshCells: entry.plan.meshCells } : {})
            };
            capturedBlockers = entry.plan.blockers;
        }
        const parsed = this.parseRunPlanChanges(record.changes);
        if (!parsed.ok) {
            return this.evidenceFailure(INVALID_RUN_PLAN_CHANGE, parsed.message, { findings: [parsed.finding] });
        }
        const after = { ...before, ...parsed.changes };
        const blockers: OpenFOAMFinding[] = [];
        for (const blocker of capturedBlockers) {
            blockers.push(finding('warning', 'openfoam.run-plan-blocker', blocker));
        }
        if (isDraft) {
            blockers.push(...this.runPlanCandidateFindings(parsed.changes).filter(({ severity }) => severity === 'error'));
            const environment = this.environmentSummary();
            if (environment.checked !== true) {
                blockers.push(
                    finding('warning', 'openfoam.environment-not-checked', 'Check the OpenFOAM environment before starting a run.')
                );
            } else if (environment.ready !== true) {
                const missing = environment.missing.length > 0 ? environment.missing.join(', ') : 'required components';
                blockers.push(finding('error', 'openfoam.environment-not-ready', `The OpenFOAM toolchain is missing: ${missing}.`));
            }
        }
        const timeUnit = entry.plan?.timeUnit ?? 's';
        const controls = RUN_PLAN_FIELDS.map(({ id, label, unit }) => {
            const value = after[id];
            return {
                id,
                label,
                available: value !== undefined,
                ...(unit.length > 0 ? { unit: id === 'processes' ? unit : timeUnit } : {}),
                ...(value !== undefined ? { value: String(value) } : {})
            };
        });
        const unavailable: string[] = [];
        if (after.meshCells === undefined) {
            unavailable.push(isDraft ? 'Mesh cell count is not known for the active draft.' : 'Mesh cell count was not captured.');
        }
        if (entry.plan?.target === undefined) {
            unavailable.push('The runtime target was not captured; the local runtime is assumed.');
        }
        if (!isDraft) {
            unavailable.push(
                'Saved-attempt values are not revalidated against the active draft; review the target and values before launch.'
            );
        }
        const changes = RUN_PLAN_FIELDS.flatMap(({ id, label, unit }) => {
            const previous = before[id];
            const next = after[id];
            return previous === next || next === undefined
                ? []
                : [
                      {
                          field: id,
                          label,
                          ...(unit.length > 0 ? { unit: id === 'processes' ? unit : timeUnit } : {}),
                          before: previous,
                          after: next
                      }
                  ];
        });
        const boundedBlockers = boundFindings(blockers, 10);
        return {
            ok: true,
            message:
                'Prepared a review-only run plan. Nothing was written or started; open Review in Studio to inspect it, then use the normal Run controls.',
            data: {
                evidenceId,
                scope: entry.scope,
                ...(entry.runId ? { runId: entry.runId } : {}),
                revision,
                target: entry.plan?.target ?? { kind: 'local', label: 'Local OpenFOAM runtime' },
                before,
                after,
                changes,
                blockers: boundedBlockers,
                candidateControls: controls,
                unavailable,
                writes: false,
                launches: false
            },
            artifacts: [
                {
                    kind: 'json' as const,
                    label: 'Review in Studio',
                    uri: this.reviewOpenLink(evidenceId, parsed.changes)
                }
            ]
        };
    }

    /** Read the active draft's run settings without mutating it. */
    private runPlanValuesFromState(timeUnit: 's' | 'h'): OpenFOAMRunPlanValues | undefined {
        if (!this.stateManager.hasProject) {
            return undefined;
        }
        const state = this.stateManager.getState();
        if (isCustomProject(state)) {
            if (state.kind !== 'custom') {
                return undefined;
            }
            const cells = state.mesh?.kind === 'block' ? state.mesh.cells : undefined;
            const meshCells =
                cells !== undefined &&
                cells.length === 3 &&
                cells.every((value) => typeof value === 'number' && Number.isFinite(value) && value > 0)
                    ? Math.floor((cells[0] as number) * (cells[1] as number) * (cells[2] as number))
                    : undefined;
            return {
                ...(Number.isFinite(state.processes) ? { processes: state.processes } : {}),
                ...(Number.isFinite(state.endTime) ? { endTime: state.endTime } : {}),
                ...(Number.isFinite(state.deltaT) ? { deltaT: state.deltaT } : {}),
                ...(Number.isFinite(state.writeInterval) ? { writeInterval: state.writeInterval } : {}),
                timeUnit,
                ...(meshCells !== undefined ? { meshCells } : {})
            };
        }
        return {
            processes: state.run.processes,
            endTime: state.run.endTime,
            deltaT: state.run.deltaT,
            writeInterval: state.run.writeInterval,
            timeUnit,
            meshCells: state.mesh.cells
        };
    }

    /** Parse and validate typed run-plan changes. */
    private parseRunPlanChanges(
        value: unknown
    ):
        | { readonly ok: true; readonly changes: Partial<Record<OpenFOAMRunPlanField, number>> }
        | { readonly ok: false; readonly message: string; readonly finding: OpenFOAMFinding } {
        if (value === undefined) {
            return { ok: true, changes: {} };
        }
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
            const message = 'Run-plan changes must be an object with typed numeric fields.';
            return { ok: false, message, finding: finding('error', INVALID_RUN_PLAN_CHANGE, message, 'changes') };
        }
        const entries = Object.entries(value as Record<string, unknown>);
        if (entries.length > RUN_PLAN_FIELDS.length) {
            const message = `Change at most ${RUN_PLAN_FIELDS.length} run-plan fields at once.`;
            return { ok: false, message, finding: finding('error', INVALID_RUN_PLAN_CHANGE, message, 'changes') };
        }
        const changes: Partial<Record<OpenFOAMRunPlanField, number>> = {};
        for (const [key, raw] of entries) {
            const field = RUN_PLAN_FIELDS.find((candidate) => candidate.id === key);
            const numeric = finiteNumber(raw);
            const valid =
                field !== undefined &&
                numeric !== undefined &&
                (field.id === 'writeInterval' ? numeric >= 0 : numeric > 0) &&
                (field.id !== 'processes' || (Number.isInteger(numeric) && numeric >= 1 && numeric <= 1024));
            if (field === undefined || !valid || numeric === undefined) {
                const message = `"${key}" is not a supported run-plan value. Use positive endTime and deltaT, a non-negative writeInterval, and an integer processes count.`;
                return { ok: false, message, finding: finding('error', INVALID_RUN_PLAN_CHANGE, message, key.slice(0, 64)) };
            }
            changes[field.id] = numeric;
        }
        return { ok: true, changes };
    }

    /** Validate proposed run settings against a clone; the active state is never mutated. */
    private runPlanCandidateFindings(changes: Partial<Record<OpenFOAMRunPlanField, number>>): OpenFOAMFinding[] {
        if (!this.stateManager.hasProject) {
            return [];
        }
        const state = this.stateManager.getState();
        if (isCustomProject(state)) {
            if (state.kind !== 'custom') {
                return [];
            }
            const candidate = cloneOpenFOAMState(state) as OpenFOAMCustomCase;
            for (const [key, value] of Object.entries(changes)) {
                if (key === 'endTime' || key === 'deltaT' || key === 'writeInterval' || key === 'processes') {
                    candidate[key] = value;
                }
            }
            return customProjectFindings(candidate, true);
        }
        const candidate = cloneOpenFOAMState(state) as OpenFOAMCaseState;
        for (const [key, value] of Object.entries(changes)) {
            if (key === 'endTime' || key === 'deltaT' || key === 'writeInterval' || key === 'processes') {
                candidate.run[key] = value;
            }
        }
        return validateOpenFOAMState(candidate);
    }

    /** Build the opaque review link, carrying only typed changes. */
    private reviewOpenLink(evidenceId: string, changes: Partial<Record<OpenFOAMRunPlanField, number>>): string {
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries(changes)) {
            if (value !== undefined) {
                params.set(key, String(value));
            }
        }
        const query = params.toString();
        return `nuke-openfoam-review:/${encodeURIComponent(evidenceId)}${query.length > 0 ? `?${query}` : ''}`;
    }

    /** Validate one captured view recipe and describe the requested selection. */
    async previewViewRecipe(input: unknown): Promise<NukeCapabilityResult> {
        const record = readRecord(input);
        const unknown = unknownInputField(record, [
            'evidenceId',
            'write',
            'region',
            'field',
            'component',
            'view',
            'comparisonRunId',
            'clip',
            'chart'
        ]);
        if (unknown !== undefined) {
            return this.evidenceFailure(UNAVAILABLE_VIEW_TARGET, `Unknown input field "${unknown.slice(0, 64)}".`);
        }
        const evidenceId = readString(record, 'evidenceId')?.trim();
        if (evidenceId === undefined || evidenceId.length === 0) {
            return this.evidenceFailure(EVIDENCE_UNAVAILABLE, 'A saved-view evidenceId captured by Studio is required.');
        }
        const project = this.projectKey();
        if (project === undefined) {
            return { ok: false, message: NO_PROJECT_MESSAGE };
        }
        const entry = this.uiContext.evidence.readViewRecipe(evidenceId, project);
        if (entry === undefined) {
            return this.evidenceFailure(
                EVIDENCE_UNAVAILABLE,
                'This saved-view evidence expired or belongs to another project. Capture the view again from Results.'
            );
        }
        const attempt = await this.findSavedRun(project, entry.runId);
        if (this.projectKey() !== project || attempt === undefined || openFOAMAttemptRevision(attempt) !== entry.revision) {
            return this.evidenceFailure(
                EVIDENCE_STALE,
                'The saved attempt changed or is no longer available. Capture the view again from Results.'
            );
        }
        const overrides: OpenFOAMViewSelectionOverrides = {
            ...(record.write !== undefined ? { write: record.write } : {}),
            ...(record.region !== undefined ? { region: record.region } : {}),
            ...(record.field !== undefined ? { field: record.field } : {}),
            ...(record.component !== undefined ? { component: record.component } : {}),
            ...(record.view !== undefined ? { view: record.view } : {}),
            ...(record.comparisonRunId !== undefined ? { comparisonRunId: record.comparisonRunId } : {}),
            ...(record.clip !== undefined ? { clip: record.clip } : {}),
            ...(record.chart !== undefined ? { chart: record.chart } : {})
        };
        const plan = planOpenFOAMViewRecipe(entry.inventory, entry.selection, overrides);
        if (!plan.ok) {
            const first = plan.unavailable[0];
            return {
                ok: false,
                message: first?.reason ?? 'The requested view target is unavailable for this saved attempt.',
                data: {
                    code: UNAVAILABLE_VIEW_TARGET,
                    unavailable: plan.unavailable,
                    available: {
                        writes: entry.inventory.writes.map(({ id }) => id),
                        regions: entry.inventory.regions.map(({ id }) => id),
                        comparisons: entry.inventory.comparisons.map(({ runId }) => runId)
                    },
                    findings: plan.unavailable
                        .slice(0, 8)
                        .map(({ target, reason }) => finding('warning', UNAVAILABLE_VIEW_TARGET, reason, target))
                }
            };
        }
        return {
            ok: true,
            message: `Prepared a reviewable view recipe: ${plan.recipe}`,
            data: {
                attempt: {
                    id: entry.runId,
                    ...(entry.attemptName !== undefined ? { name: entry.attemptName } : {}),
                    ...(entry.attemptStatus !== undefined ? { status: entry.attemptStatus } : {})
                },
                revision: entry.revision,
                selection: plan.selection,
                recipe: plan.recipe,
                supports: entry.inventory.supports,
                writes: entry.inventory.writes,
                available: {
                    writes: entry.inventory.writes.map(({ id }) => id),
                    regions: entry.inventory.regions.map(({ id }) => id),
                    comparisons: entry.inventory.comparisons.map(({ runId }) => runId)
                },
                writesToViewer: false
            },
            artifacts: [
                {
                    kind: 'json' as const,
                    label: 'Open view in Studio',
                    uri: this.viewOpenLink(entry.id, plan.selection)
                }
            ]
        };
    }

    /** Build the opaque saved-view link for the validated selection. */
    private viewOpenLink(evidenceId: string, selection: OpenFOAMViewSelection): string {
        const params = new URLSearchParams();
        params.set('write', selection.write.id);
        params.set('region', selection.region);
        params.set('field', selection.field);
        if (selection.component !== undefined) {
            params.set('component', String(selection.component));
        }
        params.set('view', selection.viewKind);
        if (selection.comparison !== undefined) {
            params.set('compare', selection.comparison.runId);
            params.set('compareWrite', selection.comparison.write.id);
        }
        if (selection.clip !== undefined) {
            params.set('clip', JSON.stringify(selection.clip));
        }
        if (selection.chart !== undefined) {
            params.set('chart', selection.chart.kind);
            if (selection.chart.label !== undefined) {
                params.set('sample', selection.chart.label);
            }
        }
        return `nuke-openfoam-view:/${encodeURIComponent(evidenceId)}?${params.toString()}`;
    }

    private describeSavedEvidence(
        attempt: SavedFfnRun,
        measurement?: import('./openfoam-ui-context-service').OpenFOAMMeasurementEvidence
    ): NukeCapabilityResult {
        const result = attempt.result;
        const lifecycle = attempt.status === 'interrupted' ? 'failed' : attempt.status;
        const tail = result?.logTail?.slice(-OPENFOAM_UI_CONTEXT_MAX_LOG_TAIL);
        const findings = boundFindings([...(result?.findings ?? []), ...this.analyzeRunLog(tail, lifecycle)], 20);
        const log = result?.logFile;
        return {
            ok: true,
            message: measurement ? 'Read the measurement produced by Studio.' : 'Read the selected OpenFOAM attempt.',
            data: {
                attempt: {
                    id: attempt.id,
                    name: savedRunLabel(attempt),
                    status: attempt.status,
                    solver: attempt.solver ?? attempt.templateId,
                    startedAt: attempt.startedAt,
                    residuals: result?.residuals?.slice(0, 16),
                    cfd: result?.cfdMetrics,
                    keff: result?.keff,
                    power: result?.power,
                    runtime: result?.toolchain
                },
                logTail: measurement ? undefined : tail,
                findings,
                measurement: measurement && { ...measurement, artifact: undefined }
            },
            artifacts: [
                ...(log ? [{ kind: 'file' as const, label: 'Solver log', path: log }] : []),
                ...(!measurement && attempt.snapshotFile
                    ? [{ kind: 'file' as const, label: 'Saved input snapshot', path: attempt.snapshotFile }]
                    : []),
                ...(!measurement
                    ? (result?.artifacts ?? [])
                          .filter((path) => /(?:^|[\\/])log\.checkMesh(?:\.|$)/.test(path))
                          .slice(0, 4)
                          .map((path) => ({ kind: 'file' as const, label: 'Mesh check log', path }))
                    : []),
                ...(measurement?.artifact ? [{ kind: 'file' as const, label: 'Measurement CSV', path: measurement.artifact }] : [])
            ]
        };
    }

    /** Explain the run with read-only log observations. */
    async explainRun(): Promise<NukeCapabilityResult> {
        const data = await this.runStatusWithSavedAttempt();
        const savedFindings =
            data.lastSavedAttempt?.status === 'failed'
                ? [
                      finding(
                          'error',
                          'openfoam.run-failed',
                          `The last saved OpenFOAM run (${data.lastSavedAttempt.label ?? data.lastSavedAttempt.id}) failed. Open it in Results to review its log.`
                      )
                  ]
                : [];
        const findings = boundFindings([...savedFindings, ...this.analyzeRunLog(data.logTail, data.runState)], 20);
        return {
            ok: true,
            message: this.describeRun(data),
            data: {
                ...data,
                summary: this.describeRun(data),
                findings
            },
            ...(findings.length > 0 ? { warnings: findings.map((entry) => `${entry.severity}: ${entry.message}`) } : {})
        };
    }

    /** Diagnose environment, project, run, and log state without running anything. */
    async diagnoseRun(): Promise<NukeCapabilityResult> {
        const state = this.stateManager.hasProject ? this.stateManager.getState() : undefined;
        const environment = this.environmentSummary();
        const run = this.runStatusData();
        const checks: OpenFOAMDiagnosisCheck[] = [];
        const findings: OpenFOAMFinding[] = [];

        if (!environment.checked) {
            checks.push({ id: 'environment', status: 'unknown', detail: 'The environment has not been checked in this session.' });
            findings.push(finding('warning', 'openfoam.environment-not-checked', 'Check the OpenFOAM environment before starting a run.'));
        } else if (environment.ready) {
            checks.push({ id: 'environment', status: 'ok', detail: 'The selected OpenFOAM runtime is ready.' });
        } else {
            const missing = environment.missing.length > 0 ? environment.missing.join(', ') : 'unknown components';
            checks.push({ id: 'environment', status: 'error', detail: `The toolchain is incomplete: ${missing}.` });
            findings.push(finding('error', 'openfoam.environment-not-ready', `The OpenFOAM toolchain is missing: ${missing}.`));
        }

        if (state === undefined) {
            checks.push({ id: 'project', status: 'unknown', detail: NO_PROJECT_MESSAGE });
        } else {
            const projectFindings = isCustomProject(state)
                ? customProjectFindings(state, state.kind === 'custom')
                : validateOpenFOAMState(state);
            const errors = projectFindings.filter((entry) => entry.severity === 'error').length;
            checks.push({
                id: 'project',
                status: errors > 0 ? 'error' : 'ok',
                detail: errors > 0 ? `${errors} validation error${errors === 1 ? '' : 's'} block the case.` : 'The project state is valid.'
            });
            findings.push(...projectFindings.filter((entry) => entry.severity === 'error').slice(0, 10));
        }

        if (run.runState === 'failed') {
            checks.push({ id: 'run', status: 'error', detail: 'The last run failed.' });
        } else if (run.runState === 'cancelled') {
            checks.push({ id: 'run', status: 'warning', detail: 'The last run was cancelled.' });
        } else if (run.runState === 'running') {
            checks.push({ id: 'run', status: 'ok', detail: 'A run is active.' });
        } else if (run.runState === 'succeeded') {
            checks.push({ id: 'run', status: 'ok', detail: 'The last run succeeded.' });
        } else {
            checks.push({ id: 'run', status: 'unknown', detail: 'No run has started in this session.' });
        }

        const logFindings = this.analyzeRunLog(run.logTail, run.runState);
        findings.push(...logFindings);
        checks.push({
            id: 'log',
            status:
                run.logTail === undefined
                    ? 'unknown'
                    : logFindings.some((entry) => entry.severity === 'error')
                      ? 'error'
                      : logFindings.some((entry) => entry.severity === 'warning')
                        ? 'warning'
                        : 'ok',
            detail:
                run.logTail === undefined
                    ? 'No run log tail is available.'
                    : logFindings.length > 0
                      ? `${logFindings.length} log finding${logFindings.length === 1 ? '' : 's'} matched the bounded tail.`
                      : 'No known failure pattern matched the bounded log tail.'
        });

        const bounded = boundFindings(findings, 20);
        return {
            ok: true,
            message: bounded.some((entry) => entry.severity === 'error')
                ? 'The OpenFOAM run has blocking findings.'
                : 'The OpenFOAM run diagnosis is complete.',
            data: {
                runState: run.runState,
                checks,
                findings: bounded
            },
            ...(findings.length > bounded.length ? { warnings: [`Findings truncated to ${bounded.length}.`] } : {})
        };
    }

    /** Validate one template-parameter edit, diff it, and store a proposal. */
    async previewTemplateParameters(input: unknown): Promise<NukeCapabilityResult> {
        const record = readRecord(input);
        const unknown = unknownInputField(record, [
            'templateId',
            'parameters',
            'draftName',
            'solver',
            'blockSize',
            'blockCells',
            'boundaryRoles'
        ]);
        if (unknown !== undefined) {
            return {
                ok: false,
                message: `Unknown input field "${unknown.slice(0, MAX_PARAMETER_KEY)}". Provide templateId and parameters.`
            };
        }
        const parameters = readParameterInput(record.parameters);
        if (!parameters.ok) {
            return { ok: false, message: parameters.finding.message, data: { findings: [parameters.finding] } };
        }
        const project = this.stateManager.getState();
        if (record.draftName !== undefined) {
            return this.previewBlankDraft(record, parameters.values);
        }
        if (record.solver !== undefined || record.blockSize !== undefined || record.blockCells !== undefined) {
            return { ok: false, message: 'Provide a draft name to set a solver or rectangular mesh on a new draft.' };
        }
        if (Object.keys(parameters.values).length === 0 && record.boundaryRoles === undefined) {
            return { ok: false, message: 'Provide at least one parameter or named boundary assignment to preview.' };
        }
        if (this.stateManager.hasProject && isCustomProject(project) && project.kind === 'custom') {
            if (record.templateId !== undefined && record.templateId !== 'custom') {
                return { ok: false, message: 'Use the active custom case for these edits.' };
            }
            return this.previewCustomParameters(project, parameters.values, record.boundaryRoles);
        }
        if (record.boundaryRoles !== undefined) {
            return { ok: false, message: 'Boundary assignments require an active custom draft with known patch names.' };
        }
        const state = this.activeState();
        if (state === undefined) {
            return { ok: false, message: NO_PROJECT_MESSAGE };
        }
        const requestedTemplate = readString(record, 'templateId')?.trim();
        const templateId = requestedTemplate !== undefined && requestedTemplate.length > 0 ? requestedTemplate : state.templateId;
        const resolution = await this.resolveTemplateCard(templateId);
        if (!resolution.ok) {
            return {
                ok: false,
                message: resolution.finding.message,
                data: { templateId: boundText(templateId, MAX_PARAMETER_KEY), findings: boundFindings([resolution.finding]) }
            };
        }
        const baseValues = templateParameterValuesFromState(state, resolution.card);
        const merged = mergeTemplateParameterEdits(resolution.card, baseValues, parameters.values, resolution.catalogAvailable);
        if (merged.findings.length > 0) {
            const counts = summarizeOpenFOAMFindings(merged.findings);
            return {
                ok: false,
                message: merged.findings[0].message,
                data: {
                    templateId,
                    templateName: resolution.card.name,
                    findings: boundFindings(merged.findings),
                    counts
                }
            };
        }
        if (merged.changes.length === 0) {
            return {
                ok: false,
                message: 'No template parameter values changed.',
                data: {
                    templateId,
                    templateName: resolution.card.name,
                    findings: [finding('info', NO_PARAMETER_CHANGE, 'The proposed values already match the active project.')]
                }
            };
        }
        const proposal = this.createProposal(resolution.card, merged.values, merged.changes, state);
        const summary = templateChangeSummary(resolution.card, merged.changes);
        return {
            ok: true,
            message: `Previewed ${merged.changes.length} template parameter edit${merged.changes.length === 1 ? '' : 's'} for ${resolution.card.name}.`,
            data: {
                templateId,
                templateName: resolution.card.name,
                changes: merged.changes,
                counts: summarizeOpenFOAMFindings([]),
                proposalId: proposal.id
            },
            changeSet: {
                id: proposal.id,
                title: `Edit ${resolution.card.name} parameters`,
                summary,
                changes: proposal.changes,
                applyCapability: OPENFOAM_APPLY_TEMPLATE_PARAMETERS_CAPABILITY
            },
            handle: proposal.id,
            nextActions: [
                {
                    capability: OPENFOAM_APPLY_TEMPLATE_PARAMETERS_CAPABILITY,
                    reason: 'Apply the reviewed parameter edit after explicit confirmation.'
                }
            ]
        };
    }

    private previewBlankDraft(record: Record<string, unknown>, values: Record<string, TemplateParameterInputValue>): NukeCapabilityResult {
        const name = readString(record, 'draftName')?.trim();
        if (!name || name.length > MAX_PROJECT_NAME || record.templateId !== undefined || record.boundaryRoles !== undefined) {
            return {
                ok: false,
                message: 'Provide a new draft name of at most 200 characters. Assign roles after inspecting the draft mesh.'
            };
        }
        if (this.stateManager.hasProject && this.stateManager.dirty) {
            return { ok: false, message: 'Save the active project before creating another draft.' };
        }
        const draft = newCustomCase(name);
        const changes: NukeChange[] = [{ path: 'metadata.name', label: 'Project name', kind: 'add', after: name }];
        if (record.solver !== undefined) {
            const solver = (['icoFoam', 'buoyantPimpleFoam', 'chtMultiRegionFoam'] as const).find(
                (candidate) => candidate === record.solver
            );
            if (!solver) {
                return { ok: false, message: 'Choose a supported custom solver or leave it unspecified.' };
            }
            draft.solver = solver;
            changes.push({ path: 'solver', label: 'Solver', kind: 'add', after: solver });
        }
        for (const [field, key, label] of [
            ['blockSize', 'size', 'Block size (m)'],
            ['blockCells', 'cells', 'Block cells']
        ] as const) {
            const vector = record[field];
            if (vector === undefined) {
                continue;
            }
            if (!Array.isArray(vector) || vector.length !== 3 || !vector.every(Number.isFinite)) {
                return { ok: false, message: 'Provide three finite values for ' + label + '.' };
            }
            draft.mesh = { ...draft.mesh, kind: 'block', [key]: vector.slice() as Vector3 };
            changes.push({ path: 'mesh.' + key, label, kind: 'add', after: vector.slice() });
        }
        return this.previewCustomParameters(draft, values, undefined, changes);
    }

    private previewCustomParameters(
        before: OpenFOAMCustomCase,
        values: Record<string, TemplateParameterInputValue>,
        roles?: unknown,
        draftChanges?: NukeChange[]
    ): NukeCapabilityResult {
        const next = cloneOpenFOAMState(before);
        const changes = draftChanges ?? [];
        if (roles !== undefined) {
            const entries = Object.entries(readRecord(roles));
            if (
                !entries.length ||
                entries.length > OPENFOAM_MAX_PARAMETER_EDITS ||
                (before.mesh?.kind === 'gmsh' && (!before.mesh.revision || before.mesh.needsReview))
            ) {
                return { ok: false, message: 'Read the current mesh and provide up to 20 explicit patch roles.' };
            }
            for (const [name, value] of entries) {
                const patch = next.patches?.find((item) => item.name === name);
                const role: PatchRole | undefined = (['inlet', 'outlet', 'wall', 'symmetry'] as const).find((item) => item === value);
                if (
                    !patch ||
                    !role ||
                    patch.review ||
                    (patch.thermal && role !== 'wall') ||
                    (before.solver === 'chtMultiRegionFoam' && before.mesh?.kind === 'block' && patch.role !== role)
                ) {
                    return {
                        ok: false,
                        message: 'Choose an editable, reviewed patch and an allowed role. Review coupled or thermal boundaries in Case.'
                    };
                }
                if (patch.role !== role) {
                    changes.push({
                        path: 'patches.' + name + '.role',
                        label: name + ' boundary role',
                        kind: patch.role ? 'update' : 'add',
                        before: patch.role,
                        after: role
                    });
                    patch.role = role;
                }
            }
        }
        for (const [key, value] of Object.entries(values)) {
            const field = CUSTOM_EDIT_FIELDS.find((candidate) => candidate === key);
            if (
                !field ||
                typeof value !== 'number' ||
                !Number.isFinite(value) ||
                ((field === 'viscosity' || field === 'outletPressure') && before.solver !== 'icoFoam')
            ) {
                return { ok: false, message: 'Choose a supported numeric custom-case parameter for the active solver.' };
            }
            if (next[field] !== value) {
                changes.push({
                    path: field,
                    label: field,
                    kind: next[field] === undefined ? 'add' : 'update',
                    before: next[field],
                    after: value
                });
                next[field] = value;
            }
        }
        if (!changes.length) {
            return { ok: false, message: 'No custom-case parameters changed.' };
        }
        const invalid = customProjectFindings(next);
        if (invalid.some(({ severity }) => severity === 'error')) {
            return { ok: false, message: 'The proposed values do not make a valid draft.', data: { findings: boundFindings(invalid) } };
        }
        if (this.customProposals.size >= OPENFOAM_TEMPLATE_PROPOSAL_LIMIT) {
            this.customProposals.delete(this.customProposals.keys().next().value!);
        }
        const id = globalThis.crypto.randomUUID();
        this.customProposals.set(id, {
            before: draftChanges ? this.stateManager.getState() : before,
            next,
            create: !!draftChanges,
            hadProject: this.stateManager.hasProject,
            changes,
            path: this.stateManager.projectPath,
            createdAt: this.now()
        });
        return {
            ok: true,
            data: { proposalId: id, findings: boundFindings(customProjectFindings(next, true)) },
            handle: id,
            changeSet: {
                id,
                title: draftChanges ? 'Create a blank OpenFOAM draft' : 'Edit custom case inputs',
                summary: draftChanges
                    ? 'Create an unsaved draft. Unspecified inputs remain empty.'
                    : 'Proposed edits to the active OpenFOAM draft.',
                changes,
                applyCapability: OPENFOAM_APPLY_TEMPLATE_PARAMETERS_CAPABILITY
            }
        };
    }

    private applyCustomParameters(id: string, proposal: CustomProposal): NukeCapabilityResult {
        this.customProposals.delete(id);
        const path = this.stateManager.projectPath;
        if (
            this.stateManager.hasProject !== proposal.hadProject ||
            (proposal.create && proposal.hadProject && this.stateManager.dirty) ||
            path !== proposal.path ||
            this.now() - proposal.createdAt >= OPENFOAM_TEMPLATE_PROPOSAL_TTL_MS ||
            JSON.stringify(this.stateManager.getState()) !== JSON.stringify(proposal.before)
        ) {
            return { ok: false, message: 'The custom case changed or the preview expired. Preview the edit again.' };
        }
        const dirty = this.stateManager.dirty;
        if (proposal.create) {
            this.stateManager.startProject(proposal.next);
        } else {
            this.stateManager.setState(proposal.next, true);
        }
        const appliedPath = this.stateManager.projectPath;
        const stateKey = JSON.stringify(this.stateManager.getState());
        const undoToken = this.undoService.register({
            title: 'OpenFOAM custom case parameters',
            undo: async () => {
                if (this.stateManager.projectPath !== appliedPath || JSON.stringify(this.stateManager.getState()) !== stateKey) {
                    return { ok: false, message: STALE_UNDO_MESSAGE };
                }
                if (proposal.create) {
                    if (proposal.hadProject) {
                        this.stateManager.startProject(proposal.before);
                        if (path) {
                            this.stateManager.setProjectPath(path);
                        }
                    } else {
                        this.stateManager.deactivateProject();
                    }
                } else {
                    this.stateManager.setState(proposal.before, false);
                }
                if (dirty) {
                    this.stateManager.markDirty();
                } else {
                    this.stateManager.markClean();
                }
                this.uiContext.requestSessionReset();
                return { ok: true, message: 'Restored the previous custom case parameters.' };
            }
        });
        this.uiContext.requestSessionReset(proposal.create);
        return {
            ok: true,
            message: proposal.create
                ? 'Created an unsaved blank draft. Review the remaining requirements in Case.'
                : 'Applied the reviewed custom case inputs. Save the draft to keep them.',
            undoToken
        };
    }

    /** Apply a stored preview when the project has not changed since the preview. */
    async applyTemplateParameters(input: unknown): Promise<NukeCapabilityResult> {
        const record = readRecord(input);
        const unknown = unknownInputField(record, ['proposalId']);
        if (unknown !== undefined) {
            return { ok: false, message: `Unknown input field "${unknown.slice(0, MAX_PARAMETER_KEY)}". Provide only proposalId.` };
        }
        const proposalId = readString(record, 'proposalId')?.trim();
        if (proposalId === undefined || proposalId.length === 0) {
            return { ok: false, message: 'A proposalId from nuke.openfoam.previewTemplateParameters is required.' };
        }
        const custom = this.customProposals.get(proposalId);
        if (custom) {
            return this.applyCustomParameters(proposalId, custom);
        }
        const proposal = this.getProposal(proposalId);
        if (proposal === undefined) {
            return {
                ok: false,
                message: 'This template-parameter preview is missing or has expired. Preview again.',
                data: { code: MISSING_PARAMETER_PREVIEW }
            };
        }
        const current = this.stateManager.getState();
        if (isCustomProject(current) || JSON.stringify(current) !== proposal.stateKey) {
            this.proposals.delete(proposal.id);
            return {
                ok: false,
                message: 'The OpenFOAM project changed since this preview. Preview the edit again.',
                data: { code: STALE_PARAMETER_PREVIEW }
            };
        }
        const next = applyTemplateValuesToState(current, proposal.template, proposal.values);
        const beforeDirty = this.stateManager.dirty;
        this.stateManager.setState(next, true);
        const appliedStateKey = JSON.stringify(this.stateManager.getState());
        const appliedProjectPath = this.stateManager.projectPath;
        const undoToken = this.undoService.register({
            title: `OpenFOAM parameter edit (${proposal.template.id})`,
            undo: async () => {
                if (
                    JSON.stringify(this.stateManager.getState()) !== appliedStateKey ||
                    this.stateManager.projectPath !== appliedProjectPath
                ) {
                    return { ok: false, message: STALE_UNDO_MESSAGE };
                }
                this.stateManager.setState(cloneOpenFOAMState(proposal.beforeState), false);
                if (beforeDirty) {
                    this.stateManager.markDirty();
                } else {
                    this.stateManager.markClean();
                }
                this.uiContext.requestSessionReset();
                return { ok: true, message: 'Restored the previous OpenFOAM template parameter values.' };
            }
        });
        this.proposals.delete(proposal.id);
        this.uiContext.requestSessionReset();
        return {
            ok: true,
            message: `Applied ${proposal.changes.length} template parameter edit${proposal.changes.length === 1 ? '' : 's'}. Save the project when the values look right.`,
            data: {
                templateId: proposal.template.id,
                changeCount: proposal.changes.length,
                dirty: this.stateManager.dirty,
                undoable: true
            },
            undoToken,
            nextActions: [
                {
                    capability: OPENFOAM_VALIDATE_CASE_CAPABILITY,
                    reason: 'Validate the updated template parameters before building.'
                }
            ]
        };
    }

    /** Create one unsaved project from a buildable template, name, and parameter overrides. */
    async createProject(input: unknown): Promise<NukeCapabilityResult> {
        const record = readRecord(input);
        const unknown = unknownInputField(record, ['templateId', 'name', 'parameters']);
        if (unknown !== undefined) {
            return {
                ok: false,
                message: `Unknown input field "${unknown.slice(0, MAX_PARAMETER_KEY)}". Provide templateId, name, and optional parameters.`
            };
        }
        const templateId = readString(record, 'templateId')?.trim();
        if (templateId === undefined || templateId.length === 0) {
            return {
                ok: false,
                message: 'A templateId is required.',
                data: { findings: [finding('error', MISSING_TEMPLATE, 'A buildable template id is required.', 'templateId')] }
            };
        }
        const name = readString(record, 'name')?.trim();
        if (name === undefined || name.length === 0) {
            return {
                ok: false,
                message: 'A project name is required.',
                data: {
                    findings: [finding('error', 'openfoam.missing-project-name', 'A project name is required.', 'name')]
                }
            };
        }
        if (name.length > MAX_PROJECT_NAME) {
            return {
                ok: false,
                message: `The project name must be at most ${MAX_PROJECT_NAME} characters.`,
                data: {
                    findings: [
                        finding(
                            'error',
                            'openfoam.invalid-project-name',
                            `The project name must be at most ${MAX_PROJECT_NAME} characters.`,
                            'name'
                        )
                    ]
                }
            };
        }
        const parameters = readParameterInput(record.parameters);
        if (!parameters.ok) {
            return { ok: false, message: parameters.finding.message, data: { findings: [parameters.finding] } };
        }
        const resolution = await this.resolveTemplateCard(templateId);
        if (!resolution.ok) {
            return {
                ok: false,
                message: resolution.finding.message,
                data: { templateId: boundText(templateId, MAX_PARAMETER_KEY), findings: boundFindings([resolution.finding]) }
            };
        }
        const card = resolution.card;
        const baseState = createDefaultOpenFOAMState(card.id);
        const baseValues = templateParameterValuesFromState(baseState, card);
        const merged = mergeTemplateParameterEdits(card, baseValues, parameters.values, resolution.catalogAvailable);
        if (merged.findings.length > 0) {
            return {
                ok: false,
                message: merged.findings[0].message,
                data: {
                    templateId,
                    templateName: card.name,
                    findings: boundFindings(merged.findings),
                    counts: summarizeOpenFOAMFindings(merged.findings)
                }
            };
        }

        const previousHasProject = this.stateManager.hasProject;
        const previousState = this.stateManager.getState();
        const previousDirty = this.stateManager.dirty;
        const previousPath = this.stateManager.projectPath;
        const created =
            (card.parameters ?? []).length > 0 ? applyTemplateValuesToState(baseState, card, merged.values) : cloneOpenFOAMState(baseState);
        created.metadata.name = name;
        if (card.description.trim().length > 0) {
            created.metadata.description = card.description;
        }
        created.solver = card.id === 'generic-pwr' ? 'OFFBEAT' : 'GeN-Foam';
        this.stateManager.startProject(created);
        this.uiContext.requestSessionReset(true);

        const createdStateKey = JSON.stringify(this.stateManager.getState());
        const createdPath = this.stateManager.projectPath;
        const undoToken = this.undoService.register({
            title: `Created OpenFOAM project ${name}`,
            undo: async () => {
                if (JSON.stringify(this.stateManager.getState()) !== createdStateKey || this.stateManager.projectPath !== createdPath) {
                    return { ok: false, message: STALE_UNDO_MESSAGE };
                }
                if (!previousHasProject) {
                    this.stateManager.deactivateProject();
                    this.uiContext.requestSessionReset();
                    return { ok: true, message: 'Returned to the empty OpenFOAM landing page.' };
                }
                this.stateManager.startProject(cloneOpenFOAMState(previousState));
                if (previousPath !== undefined) {
                    this.stateManager.setProjectPath(previousPath);
                }
                if (previousDirty) {
                    this.stateManager.markDirty();
                } else {
                    this.stateManager.markClean();
                }
                this.uiContext.requestSessionReset();
                return { ok: true, message: 'Restored the previous OpenFOAM project.' };
            }
        });
        return {
            ok: true,
            message: `Created the unsaved ${card.name} project "${name}". Review it in the Case tab, then Save As before building.`,
            data: {
                templateId: card.id,
                templateName: card.name,
                name,
                solver: created.solver,
                saved: false,
                parameters: merged.values,
                counts: summarizeOpenFOAMFindings(validateOpenFOAMState(created)),
                undoable: true
            },
            undoToken,
            nextActions: [
                {
                    capability: OPENFOAM_VALIDATE_CASE_CAPABILITY,
                    reason: 'Validate the new project before adding data or building.'
                },
                {
                    capability: OPENFOAM_SUMMARIZE_CASE_CAPABILITY,
                    reason: 'Summarize the created template, mesh, and run settings.'
                }
            ]
        };
    }

    /** Store one bounded preview after pruning expired entries. */
    protected createProposal(
        template: OpenFOAMTemplateCard,
        values: OpenFOAMTemplateParameterValues,
        changes: readonly NukeChange[],
        beforeState: OpenFOAMCaseState
    ): OpenFOAMTemplateParameterProposal {
        this.pruneProposals();
        while (this.proposals.size >= OPENFOAM_TEMPLATE_PROPOSAL_LIMIT) {
            const oldest = this.proposals.keys().next().value as string | undefined;
            if (oldest === undefined) {
                break;
            }
            this.proposals.delete(oldest);
        }
        const proposal: OpenFOAMTemplateParameterProposal = {
            id: globalThis.crypto.randomUUID(),
            template: JSON.parse(JSON.stringify(template)) as OpenFOAMTemplateCard,
            values: { ...values },
            changes: changes.map((change) => ({ ...change })),
            beforeState: cloneOpenFOAMState(beforeState),
            stateKey: JSON.stringify(beforeState),
            createdAt: this.now()
        };
        this.proposals.set(proposal.id, proposal);
        return proposal;
    }

    /** Read one live preview, dropping an expired entry. */
    protected getProposal(id: string): OpenFOAMTemplateParameterProposal | undefined {
        const proposal = this.proposals.get(id);
        if (proposal === undefined) {
            return undefined;
        }
        if (this.now() - proposal.createdAt >= OPENFOAM_TEMPLATE_PROPOSAL_TTL_MS) {
            this.proposals.delete(id);
            return undefined;
        }
        return proposal;
    }

    /** Remove every expired preview. */
    protected pruneProposals(): void {
        for (const [id, proposal] of this.proposals) {
            if (this.now() - proposal.createdAt >= OPENFOAM_TEMPLATE_PROPOSAL_TTL_MS) {
                this.proposals.delete(id);
            }
        }
    }

    /** Current time; overridden by tests for deterministic TTL checks. */
    protected now(): number {
        return Date.now();
    }
}
