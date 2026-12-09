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

import { isCustomProject } from '../../common/openfoam-custom-state';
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
import { createDefaultOpenFOAMState, validateOpenFOAMState } from '../../common/openfoam-state-schema';
import type { OpenFOAMCaseState, OpenFOAMFinding } from '../../common/openfoam-state-schema';
import type { FfnEnvironmentStatus, FfnTemplateParameter } from '../../common/openfoam-studio-protocol';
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
import { OPENFOAM_UI_CONTEXT_MAX_LOG_TAIL, OpenFOAMUiContextService } from './openfoam-ui-context-service';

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
            inputSchema: emptyInput,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: whenDashboard,
            invoke: () => this.guard(() => this.explainRun())
        });

        registry.register({
            id: OPENFOAM_DIAGNOSE_RUN_CAPABILITY,
            title: 'Diagnose OpenFOAM run',
            description:
                'Check the OpenFOAM environment, project validation, run state, and log tail into read-only checks and severity-coded findings. Never runs a solver.',
            category: ['OpenFOAM', 'Run'],
            inputSchema: emptyInput,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: whenDashboard,
            invoke: () => this.guard(() => this.diagnoseRun())
        });

        registry.register({
            id: OPENFOAM_PREVIEW_TEMPLATE_PARAMETERS_CAPABILITY,
            title: 'Preview OpenFOAM template parameters',
            description:
                'Validate descriptor-driven template parameter edits, return a before/after changeSet, and store a bounded proposal. Writes nothing and never authors raw dictionaries.',
            category: ['OpenFOAM', 'Case'],
            inputSchema: {
                type: 'object',
                properties: {
                    templateId: {
                        type: 'string',
                        description: 'Buildable template id. Defaults to the active project template.'
                    },
                    parameters: parametersSchema
                },
                required: ['parameters'],
                additionalProperties: false
            },
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: whenDashboard,
            invoke: (input) => this.guard(() => this.previewTemplateParameters(input))
        });

        registry.register({
            id: OPENFOAM_APPLY_TEMPLATE_PARAMETERS_CAPABILITY,
            title: 'Apply OpenFOAM template parameters',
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
                        description: 'Buildable template id: slab-1d-1g, 2d-fftf, or generic-pwr.'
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
                return status.checked
                    ? 'The last OpenFOAM run is idle.'
                    : 'No OpenFOAM run has started in this session. Build the case and start a run from the Run tab.';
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
                        'Use slab-1d-1g, 2d-fftf, or generic-pwr.'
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
        const state = this.activeState();
        if (state === undefined) {
            return { ok: false, message: NO_PROJECT_MESSAGE };
        }
        const snapshot = this.uiContext.getSnapshot();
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
        const state = this.activeState();
        if (state === undefined) {
            return { ok: false, message: NO_PROJECT_MESSAGE };
        }
        const findings = [...validateOpenFOAMState(state)];
        const resolution = await this.resolveTemplateCard(state.templateId);
        if (resolution.ok) {
            const values = templateParameterValuesFromState(state, resolution.card);
            findings.push(...validateTemplateParameters(resolution.card, values));
        } else if (resolution.finding.code === REFERENCE_ONLY_TEMPLATE) {
            findings.push(resolution.finding);
        }
        const counts = summarizeOpenFOAMFindings(findings);
        const bounded = boundFindings(findings);
        return {
            ok: true,
            message: counts.valid
                ? `The OpenFOAM case is valid${counts.warnings > 0 ? ` with ${counts.warnings} warning${counts.warnings === 1 ? '' : 's'}` : ''}.`
                : `The OpenFOAM case has ${counts.errors} error${counts.errors === 1 ? '' : 's'}.`,
            ...(findings.length > bounded.length ? { warnings: [`Findings truncated to ${bounded.length}.`] } : {}),
            data: {
                templateId: state.templateId,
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
        const data = this.runStatusData();
        return {
            ok: true,
            message: this.describeRun(data),
            data
        };
    }

    /** Explain the run with read-only log observations. */
    async explainRun(): Promise<NukeCapabilityResult> {
        const data = this.runStatusData();
        const findings = boundFindings(this.analyzeRunLog(data.logTail, data.runState), 20);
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
        const state = this.activeState();
        const environment = this.environmentSummary();
        const run = this.runStatusData();
        const checks: OpenFOAMDiagnosisCheck[] = [];
        const findings: OpenFOAMFinding[] = [];

        if (!environment.checked) {
            checks.push({ id: 'environment', status: 'unknown', detail: 'The environment has not been checked in this session.' });
            findings.push(finding('warning', 'openfoam.environment-not-checked', 'Check the OpenFOAM environment before starting a run.'));
        } else if (environment.ready) {
            checks.push({ id: 'environment', status: 'ok', detail: 'The foamForNuclear toolchain is ready.' });
        } else {
            const missing = environment.missing.length > 0 ? environment.missing.join(', ') : 'unknown components';
            checks.push({ id: 'environment', status: 'error', detail: `The toolchain is incomplete: ${missing}.` });
            findings.push(finding('error', 'openfoam.environment-not-ready', `The OpenFOAM toolchain is missing: ${missing}.`));
        }

        if (state === undefined) {
            checks.push({ id: 'project', status: 'unknown', detail: NO_PROJECT_MESSAGE });
        } else {
            const projectFindings = validateOpenFOAMState(state);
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
        const unknown = unknownInputField(record, ['templateId', 'parameters']);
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
        if (Object.keys(parameters.values).length === 0) {
            return { ok: false, message: 'Provide at least one template parameter to preview.' };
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
        this.uiContext.requestSessionReset();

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
