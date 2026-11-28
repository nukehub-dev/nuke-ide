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
 * OpenMC Setup Plan Capabilities
 *
 * Preview and apply a multi-object OpenMC setup plan across settings, sources,
 * materials, and tallies. Preview delegates every section to the existing
 * scoped read capability, stores the per-scope proposals in the shared
 * {@link OpenMCChangeProposalService}, then validates the full candidate state
 * once. Apply re-checks drift and the full candidate before delegating to the
 * neutral plan service, so the existing scoped apply capabilities remain the
 * only writers and the plan-level undo groups their session undos.
 *
 * @module openmc-studio/browser/capabilities
 */

import { inject, injectable } from '@theia/core/shared/inversify';
import {
    NukeCapabilityContribution,
    NukeCapabilityContext,
    NukeCapabilityRegistry,
    NukeCapabilityResult,
    NukeChange,
    NukeChangeSet,
    NukeJsonSchema,
    NukeJsonSchemaProperty
} from 'nuke-core/lib/common/nuke-capability-protocol';
import { NukePlan, NukePlanDraft, NukePlanStep, summarizeNukePlan } from 'nuke-core/lib/common/nuke-plan-protocol';
import { NukePlanService, NukePlanServiceProvider } from 'nuke-core/lib/browser/capabilities/nuke-plan-service';
import { deriveAnnotations } from 'nuke-core/lib/browser/capabilities/nuke-capability-registry';
import { OpenMCMaterial, OpenMCSettings, OpenMCSource, OpenMCState, OpenMCTally } from '../../common/openmc-state-schema';
import { OpenMCStudioBackendService, ValidationIssue, ValidationResult } from '../../common/openmc-studio-protocol';
import { OpenMCStateManager } from '../openmc-state-manager';
import { OpenMCChangeProposal, OpenMCChangeProposalService, OpenMCChangeScope } from './openmc-change-proposal-service';
import { settingsEqual, settingsValue } from './openmc-settings-edit';

/** Preview a multi-object setup plan without writing state. */
export const PREVIEW_SETUP_PLAN_CAPABILITY_ID = 'nuke.openmc.previewSetupPlan';

/** Apply a previewed setup plan after confirmation. */
export const APPLY_SETUP_PLAN_CAPABILITY_ID = 'nuke.openmc.applySetupPlan';

/** Plan domain shared by every step. */
const SETUP_PLAN_DOMAIN = 'openmc';

/** Maximum number of introduced validation errors echoed in a rejection. */
const MAX_NEW_ERRORS = 5;

/** One scope a setup plan can author. */
type SetupScope = 'settings' | 'sources' | 'materials' | 'tallies';

/** One scope's preview/apply contract. */
interface SetupScopeDefinition {
    readonly scope: SetupScope;
    readonly field: 'changes' | 'actions';
    readonly stepTitle: string;
    readonly previewCapability: string;
    readonly applyCapability: string;
}

/** Candidate apply order: settings first, then sources, materials, and tallies. */
const SETUP_SCOPE_ORDER: readonly SetupScope[] = ['settings', 'sources', 'materials', 'tallies'];

const SETUP_SCOPES: Readonly<Record<SetupScope, SetupScopeDefinition>> = Object.freeze({
    settings: {
        scope: 'settings',
        field: 'changes',
        stepTitle: 'OpenMC settings',
        previewCapability: 'nuke.openmc.previewSettings',
        applyCapability: 'nuke.openmc.applySettings'
    },
    sources: {
        scope: 'sources',
        field: 'actions',
        stepTitle: 'OpenMC sources',
        previewCapability: 'nuke.openmc.previewSourceChange',
        applyCapability: 'nuke.openmc.applySourceChange'
    },
    materials: {
        scope: 'materials',
        field: 'actions',
        stepTitle: 'OpenMC materials',
        previewCapability: 'nuke.openmc.previewMaterialChange',
        applyCapability: 'nuke.openmc.applyMaterialChange'
    },
    tallies: {
        scope: 'tallies',
        field: 'actions',
        stepTitle: 'OpenMC tallies',
        previewCapability: 'nuke.openmc.previewTallyChange',
        applyCapability: 'nuke.openmc.applyTallyChange'
    }
});

/** Top-level sections a setup plan deliberately does not author. */
const REJECTED_SECTIONS: Readonly<Record<string, string>> = Object.freeze({
    geometry: 'CSG geometry edits use nuke.openmc.previewGeometryChange.',
    dagmc: 'DAGMC edits use nuke.openmc.previewDagmcChange.',
    project: 'Project metadata edits use nuke.openmc.previewProjectMetadata.',
    run: 'Runs use the run capability and its confirmation flow.',
    createProject: 'Project creation uses nuke.openmc.createProject.',
    importCad: 'CAD import uses nuke.openmc.importCad.',
    exportPython: 'Python export uses the export capability.'
});

/** Top-level keys accepted by the preview input. */
const SETUP_PLAN_KEYS = new Set<string>(['title', 'summary', ...SETUP_SCOPE_ORDER]);

/** One parsed section, in candidate apply order. */
interface SetupPlanSection {
    readonly scope: SetupScope;
    readonly summary?: string;
    readonly entries: readonly unknown[];
}

/** Parsed preview input with defaults resolved. */
interface ParsedSetupPlan {
    readonly title: string;
    readonly summary: string;
    readonly sections: readonly SetupPlanSection[];
}

type ParseResult = { readonly ok: true; readonly plan: ParsedSetupPlan } | { readonly ok: false; readonly message: string };

/** Latest full validation of the candidate, returned with preview and apply results. */
interface SetupPlanValidationData {
    readonly valid: boolean;
    readonly errors: number;
    readonly warnings: number;
    readonly issues: readonly ValidationIssue[];
}

const SETUP_VALIDATION_SCHEMA: NukeJsonSchemaProperty = {
    type: 'object',
    properties: {
        valid: { type: 'boolean' },
        errors: { type: 'integer' },
        warnings: { type: 'integer' },
        issues: { type: 'array', items: { type: 'object', additionalProperties: true } }
    },
    required: ['valid', 'errors', 'warnings', 'issues'],
    additionalProperties: false
};

const SETUP_PLAN_STEP_SCHEMA: NukeJsonSchemaProperty = {
    type: 'object',
    properties: {
        id: { type: 'string' },
        title: { type: 'string' },
        previewCapability: { type: 'string' },
        proposalId: { type: 'string' },
        status: { type: 'string', enum: ['pending', 'previewed', 'applied', 'failed', 'skipped'] },
        summary: { type: 'string' },
        changeCount: { type: 'integer' }
    },
    required: ['id', 'title', 'previewCapability', 'status', 'changeCount'],
    additionalProperties: false
};

const SETUP_PLAN_FINDING_SCHEMA: NukeJsonSchemaProperty = {
    type: 'object',
    properties: {
        severity: { type: 'string', enum: ['error', 'warning', 'info'] },
        code: { type: 'string' },
        path: { type: 'string' },
        message: { type: 'string' },
        stepId: { type: 'string' },
        capability: { type: 'string' }
    },
    required: ['severity', 'message'],
    additionalProperties: false
};

const SECTION_SCHEMA: NukeJsonSchemaProperty = {
    type: 'object',
    properties: {
        actions: { type: 'array', items: { type: 'object', additionalProperties: true } },
        changes: { type: 'array', items: { type: 'object', additionalProperties: true } },
        summary: { type: 'string' }
    },
    additionalProperties: false
};

const PREVIEW_SETUP_PLAN_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        title: { type: 'string', description: 'Plan title. Defaults to "OpenMC setup plan".' },
        summary: { type: 'string', description: 'Plan summary. Defaults to the supplied section list.' },
        settings: SECTION_SCHEMA,
        sources: SECTION_SCHEMA,
        materials: SECTION_SCHEMA,
        tallies: SECTION_SCHEMA
    },
    additionalProperties: false
};

const PREVIEW_SETUP_PLAN_OUTPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        planId: { type: 'string' },
        steps: { type: 'array', items: SETUP_PLAN_STEP_SCHEMA },
        validation: SETUP_VALIDATION_SCHEMA
    },
    required: ['planId', 'steps', 'validation'],
    additionalProperties: false
};

const APPLY_SETUP_PLAN_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        planId: { type: 'string', description: 'Plan id returned by nuke.openmc.previewSetupPlan.' }
    },
    required: ['planId'],
    additionalProperties: false
};

const APPLY_SETUP_PLAN_OUTPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        planId: { type: 'string' },
        appliedStepIds: { type: 'array', items: { type: 'string' } },
        failedStepId: { type: 'string' },
        rollback: { type: 'string', enum: ['none', 'complete', 'partial', 'failed'] },
        rollbackErrors: { type: 'array', items: { type: 'string' } },
        findings: { type: 'array', items: SETUP_PLAN_FINDING_SCHEMA },
        validation: SETUP_VALIDATION_SCHEMA,
        status: { type: 'string' }
    },
    required: ['planId', 'appliedStepIds', 'rollback', 'rollbackErrors', 'findings', 'validation'],
    additionalProperties: false
};

/** Read a structured capability input as a plain object. */
function readRecord(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** True for a non-array object. */
function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Read an optional string field from a capability input object. */
function readString(record: Record<string, unknown>, key: string): string | undefined {
    const value = record[key];
    return typeof value === 'string' ? value : undefined;
}

/** Deep-clone JSON-compatible state and snapshots. */
function clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

/** Deep equality for bounded proposal snapshots. */
function deepEqual(left: unknown, right: unknown): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
}

/** Extract a readable message from an unknown thrown value. */
function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Parse and bound the preview input. */
function readSetupPlanInput(input: unknown): ParseResult {
    if (!isRecord(input)) {
        return { ok: false, message: 'Provide a setup plan object with materials, tallies, sources, or settings sections.' };
    }
    for (const key of Object.keys(input)) {
        if (SETUP_PLAN_KEYS.has(key)) {
            continue;
        }
        const rejection = REJECTED_SECTIONS[key];
        return {
            ok: false,
            message: rejection ?? `Unknown setup plan field "${key}".`
        };
    }
    const titleValue = input.title;
    if (titleValue !== undefined && typeof titleValue !== 'string') {
        return { ok: false, message: 'title must be a string when provided.' };
    }
    if (input.summary !== undefined && typeof input.summary !== 'string') {
        return { ok: false, message: 'summary must be a string when provided.' };
    }
    const title = (typeof titleValue === 'string' ? titleValue.trim() : '') || 'OpenMC setup plan';
    const rawSummary = typeof input.summary === 'string' ? input.summary.trim() : undefined;

    const sections: SetupPlanSection[] = [];
    for (const scope of SETUP_SCOPE_ORDER) {
        if (input[scope] === undefined) {
            continue;
        }
        const definition = SETUP_SCOPES[scope];
        const section = input[scope];
        if (!isRecord(section)) {
            return { ok: false, message: `The ${scope} section must be an object with a non-empty ${definition.field} array.` };
        }
        for (const key of Object.keys(section)) {
            if (key === 'summary' || key === definition.field) {
                continue;
            }
            if (key === 'actions' || key === 'changes') {
                return {
                    ok: false,
                    message: `The ${scope} section takes ${definition.field}, not ${key}; each scope may appear only once.`
                };
            }
            return { ok: false, message: `Unknown field "${key}" in the ${scope} section.` };
        }
        const entries = section[definition.field];
        if (!Array.isArray(entries) || entries.length === 0) {
            return { ok: false, message: `The ${scope} section needs a non-empty ${definition.field} array.` };
        }
        const rawSectionSummary = section.summary;
        if (rawSectionSummary !== undefined && typeof rawSectionSummary !== 'string') {
            return { ok: false, message: `The ${scope} summary must be a string when provided.` };
        }
        const summary = typeof rawSectionSummary === 'string' ? rawSectionSummary.trim() : '';
        sections.push({
            scope,
            ...(summary.length > 0 ? { summary } : {}),
            entries: clone(entries)
        });
    }
    if (sections.length === 0) {
        return { ok: false, message: 'A setup plan needs at least one of materials, tallies, sources, or settings.' };
    }

    const summary =
        rawSummary || `Update ${sections.map((section) => SETUP_SCOPES[section.scope].stepTitle.replace('OpenMC ', '')).join(', ')}.`;
    return { ok: true, plan: { title, summary, sections } };
}

/** Build the neutral plan draft from parsed sections. */
function buildSetupPlanDraft(parsed: ParsedSetupPlan): NukePlanDraft {
    return {
        title: parsed.title,
        summary: parsed.summary,
        domain: SETUP_PLAN_DOMAIN,
        steps: parsed.sections.map((section) => {
            const definition = SETUP_SCOPES[section.scope];
            return {
                id: section.scope,
                title: definition.stepTitle,
                previewCapability: definition.previewCapability,
                previewInput: {
                    [definition.field]: section.entries,
                    ...(section.summary !== undefined ? { summary: section.summary } : {})
                },
                applyCapability: definition.applyCapability
            };
        })
    };
}

/** Apply one proposal snapshot to a candidate state. */
function applySetupSnapshot(candidate: OpenMCState, scope: OpenMCChangeScope, after: unknown): string | undefined {
    switch (scope) {
        case 'settings':
            if (!isRecord(after) || !isRecord(after.run) || !Array.isArray(after.sources)) {
                return 'The settings preview is missing its settings snapshot. Preview again.';
            }
            candidate.settings = clone(after) as unknown as OpenMCSettings;
            return undefined;
        case 'sources':
            if (!Array.isArray(after)) {
                return 'The sources preview is missing its source snapshot. Preview again.';
            }
            candidate.settings = { ...candidate.settings, sources: clone(after) as OpenMCSource[] };
            return undefined;
        case 'materials':
            if (!Array.isArray(after)) {
                return 'The materials preview is missing its materials snapshot. Preview again.';
            }
            candidate.materials = clone(after) as OpenMCMaterial[];
            return undefined;
        case 'tallies':
            if (!Array.isArray(after)) {
                return 'The tallies preview is missing its tally snapshot. Preview again.';
            }
            candidate.tallies = clone(after) as OpenMCTally[];
            return undefined;
        default:
            return `The ${scope} scope is not part of a setup plan.`;
    }
}

type CandidateResult = { readonly ok: true; readonly state: OpenMCState } | { readonly ok: false; readonly message: string };

/** Build the full candidate state from current state and the supplied proposals. */
function buildSetupCandidate(state: OpenMCState, proposals: readonly OpenMCChangeProposal[]): CandidateResult {
    const candidate = clone(state);
    for (const scope of SETUP_SCOPE_ORDER) {
        const proposal = proposals.find((entry) => entry.scope === scope);
        if (!proposal) {
            continue;
        }
        const error = applySetupSnapshot(candidate, scope, proposal.after);
        if (error !== undefined) {
            return { ok: false, message: error };
        }
    }
    return { ok: true, state: candidate };
}

/** Stable identity for one validation issue. */
function validationIssueKey(issue: ValidationIssue): string {
    return [issue.code ?? `validation-${issue.category}`, issue.path ?? '', issue.message].join('\u0000');
}

/** Errors in the candidate that the current state did not already have. */
function introducedErrors(before: ValidationResult, after: ValidationResult): ValidationIssue[] {
    const existing = new Set(before.issues.filter((issue) => issue.severity === 'error').map(validationIssueKey));
    return after.issues.filter((issue) => issue.severity === 'error' && !existing.has(validationIssueKey(issue)));
}

/** Compact validation payload used by both capabilities. */
function setupValidationData(result: ValidationResult): SetupPlanValidationData {
    return {
        valid: result.valid,
        errors: result.summary.errors,
        warnings: result.summary.warnings,
        issues: result.issues
    };
}

/** Bounded finding echoed when the candidate introduces validation errors. */
function setupFinding(issue: ValidationIssue): Record<string, unknown> {
    return {
        severity: issue.severity,
        ...(issue.code !== undefined ? { code: issue.code } : {}),
        ...(issue.path !== undefined ? { path: issue.path } : {}),
        message: issue.message
    };
}

/** Build the merged preview/apply change set for the plan. */
function setupPlanChangeSet(plan: NukePlan, applyCapability?: string): NukeChangeSet {
    const changes: NukeChange[] = [];
    for (const step of plan.steps) {
        changes.push(...(step.changeSet?.changes ?? []));
    }
    return {
        id: plan.id,
        title: plan.title,
        summary: plan.summary,
        changes,
        ...(applyCapability !== undefined ? { applyCapability } : {})
    };
}

/** Compact step projection returned by the preview. */
function setupPlanSteps(plan: NukePlan): Array<Record<string, unknown>> {
    return plan.steps.map((step: NukePlanStep) => ({
        id: step.id,
        title: step.title,
        previewCapability: step.previewCapability,
        ...(step.proposalId !== undefined ? { proposalId: step.proposalId } : {}),
        status: step.status,
        changeCount: step.changeSet?.changes.length ?? 0,
        ...(step.changeSet?.summary !== undefined ? { summary: step.changeSet.summary } : {})
    }));
}

/** New warnings for previewed steps that produced no edits. */
function emptyStepWarnings(plan: NukePlan): string[] {
    const warnings: string[] = [];
    for (const step of plan.steps) {
        if ((step.changeSet?.changes.length ?? 0) === 0) {
            warnings.push(`Step "${step.title}" previewed no changes; the merged plan does not add any edits for it.`);
        }
    }
    return warnings;
}

/**
 * Registers the OpenMC multi-object setup plan preview and apply capabilities
 * with the nuke-core registry.
 */
@injectable()
export class OpenMCSetupPlanCapabilities implements NukeCapabilityContribution {
    constructor(
        @inject(OpenMCStateManager) protected readonly stateManager: OpenMCStateManager,
        @inject(OpenMCStudioBackendService) protected readonly backendService: OpenMCStudioBackendService,
        @inject(OpenMCChangeProposalService) protected readonly proposalService: OpenMCChangeProposalService,
        @inject(NukePlanServiceProvider) protected readonly planServiceProvider: NukePlanServiceProvider
    ) {}

    /**
     * Resolve the plan service on first use. This contribution is created while
     * the capability registry runs its initial pass, and the plan service
     * injects that registry; resolving it in the constructor would close a DI
     * cycle and overflow the container.
     */
    protected get planService(): NukePlanService {
        return this.planServiceProvider();
    }

    registerCapabilities(registry: NukeCapabilityRegistry): void {
        registry.register({
            id: PREVIEW_SETUP_PLAN_CAPABILITY_ID,
            title: 'Preview OpenMC setup plan',
            description:
                'Preview one OpenMC setup plan across settings, sources, materials, and tallies, validate the full candidate state once, and return the merged diff without writing project state.',
            category: ['OpenMC', 'Setup'],
            inputSchema: PREVIEW_SETUP_PLAN_INPUT_SCHEMA,
            outputSchema: PREVIEW_SETUP_PLAN_OUTPUT_SCHEMA,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: () => true,
            invoke: async (input, context) => this.previewSetupPlan(input, context)
        });

        registry.register({
            id: APPLY_SETUP_PLAN_CAPABILITY_ID,
            title: 'Apply OpenMC setup plan',
            description:
                'Apply a confirmed OpenMC setup plan after re-validating the full candidate, delegate every step to its scoped apply capability, and register one plan-level undo on full success.',
            category: ['OpenMC', 'Setup'],
            inputSchema: APPLY_SETUP_PLAN_INPUT_SCHEMA,
            outputSchema: APPLY_SETUP_PLAN_OUTPUT_SCHEMA,
            risk: 'write',
            annotations: deriveAnnotations('write'),
            requiresConfirmation: true,
            undoable: true,
            when: () => true,
            invoke: async (input, context) => this.applySetupPlan(input, context)
        });
    }

    /** Preview every section, validate the full candidate, and store the plan. */
    protected async previewSetupPlan(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        const parsed = readSetupPlanInput(input);
        if (!parsed.ok) {
            return { ok: false, message: parsed.message };
        }
        const beforeProposalIds = new Set(this.proposalService.all().map((proposal) => proposal.id));
        const preview = await this.planService.preview(buildSetupPlanDraft(parsed.plan), context);
        if (!preview.ok || !preview.plan) {
            this.removeNewProposals(beforeProposalIds);
            const message = preview.findings.find((finding) => finding.severity === 'error')?.message ?? 'The setup plan preview failed.';
            return {
                ok: false,
                message,
                data: { findings: preview.findings },
                ...(preview.warnings.length > 0 ? { warnings: preview.warnings } : {})
            };
        }

        const plan = preview.plan;
        const proposals = this.readPlanProposals(plan);
        if (!proposals.ok) {
            this.discardPlan(plan, beforeProposalIds);
            return { ok: false, message: proposals.message };
        }
        const currentState = this.stateManager.getState();
        const candidate = buildSetupCandidate(currentState, proposals.proposals);
        if (!candidate.ok) {
            this.discardPlan(plan, beforeProposalIds);
            return { ok: false, message: candidate.message };
        }

        let validation: { before: ValidationResult; after: ValidationResult };
        try {
            validation = await this.validateCandidate(currentState, candidate.state);
        } catch (error) {
            this.discardPlan(plan, beforeProposalIds);
            return { ok: false, message: `Could not validate the setup plan: ${errorMessage(error)}` };
        }
        const introduced = introducedErrors(validation.before, validation.after);
        if (introduced.length > 0) {
            this.discardPlan(plan, beforeProposalIds);
            return {
                ok: false,
                message: `The setup plan would introduce ${introduced.length} validation error(s): ${introduced[0].message}`,
                data: {
                    findings: introduced.slice(0, MAX_NEW_ERRORS).map(setupFinding),
                    validation: setupValidationData(validation.after)
                }
            };
        }

        const warnings = [...preview.warnings, ...emptyStepWarnings(plan)];
        if (!validation.after.valid) {
            warnings.push(
                `The full candidate still has ${validation.after.summary.errors} pre-existing validation error(s); this plan introduces none.`
            );
        }
        if (setupPlanChangeSet(plan).changes.length === 0) {
            warnings.push('The setup plan preview produced no changes; applying it would not edit the project.');
        }
        return {
            ok: true,
            data: {
                planId: plan.id,
                steps: setupPlanSteps(plan),
                validation: setupValidationData(validation.after)
            },
            changeSet: setupPlanChangeSet(plan, APPLY_SETUP_PLAN_CAPABILITY_ID),
            plan: summarizeNukePlan(plan),
            ...(warnings.length > 0 ? { warnings } : {}),
            nextActions: [{ capability: APPLY_SETUP_PLAN_CAPABILITY_ID, reason: 'Apply the previewed setup plan after confirmation.' }]
        };
    }

    /** Re-check drift and validation, then delegate the confirmed apply to the plan service. */
    protected async applySetupPlan(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        const planId = readString(readRecord(input), 'planId')?.trim();
        if (!planId) {
            return { ok: false, message: 'planId is required.' };
        }
        const plan = this.planService.get(planId);
        if (!plan) {
            return { ok: false, message: 'This setup plan is missing or has expired. Preview it again.' };
        }
        if (plan.domain !== SETUP_PLAN_DOMAIN) {
            return { ok: false, message: 'This plan is not an OpenMC setup plan.' };
        }
        if (plan.status !== 'previewed') {
            return { ok: false, message: `This setup plan is ${plan.status} and cannot be applied.` };
        }
        if (plan.expiresAt !== undefined && Date.now() >= plan.expiresAt) {
            return { ok: false, message: 'This setup plan has expired. Preview it again before applying.' };
        }

        const proposals = this.readPlanProposals(plan);
        if (!proposals.ok) {
            this.discardPlan(plan);
            return { ok: false, message: proposals.message };
        }
        const current = this.stateManager.getState();
        for (const proposal of proposals.proposals) {
            const drift = this.proposalDrift(proposal, current);
            if (drift !== undefined) {
                this.discardPlan(plan);
                return { ok: false, message: drift };
            }
        }
        const candidate = buildSetupCandidate(current, proposals.proposals);
        if (!candidate.ok) {
            this.discardPlan(plan);
            return { ok: false, message: candidate.message };
        }

        let validation: { before: ValidationResult; after: ValidationResult };
        try {
            validation = await this.validateCandidate(current, candidate.state);
        } catch (error) {
            this.discardPlan(plan);
            return { ok: false, message: `Could not validate the setup plan: ${errorMessage(error)}` };
        }
        const introduced = introducedErrors(validation.before, validation.after);
        if (introduced.length > 0) {
            this.discardPlan(plan);
            return {
                ok: false,
                message: `The setup plan no longer validates: ${introduced[0].message}`,
                data: {
                    findings: introduced.slice(0, MAX_NEW_ERRORS).map(setupFinding),
                    validation: setupValidationData(validation.after)
                }
            };
        }

        const result = await this.planService.apply(planId, { confirmed: true, context });
        const warnings: string[] = [...result.rollbackErrors];
        if (!result.ok && result.rollback !== 'none') {
            warnings.push(`Plan apply failed and rollback was ${result.rollback}.`);
        }
        if (!result.ok && result.appliedStepIds.length > 0) {
            warnings.push('Some plan steps were applied before the failure; review the project before retrying.');
        }
        const appliedPlan = result.plan ?? plan;
        let appliedValidation = validation.after;
        if (!result.ok) {
            try {
                appliedValidation = await this.backendService.validateState({ state: this.stateManager.getState(), level: 'standard' });
            } catch {
                // Fall back to the pre-apply candidate validation when the state cannot be re-read.
            }
        }
        return {
            ok: result.ok,
            ...(result.message !== undefined ? { message: result.message } : {}),
            data: {
                planId,
                appliedStepIds: [...result.appliedStepIds],
                ...(result.failedStepId !== undefined ? { failedStepId: result.failedStepId } : {}),
                rollback: result.rollback,
                rollbackErrors: [...result.rollbackErrors],
                findings: result.findings,
                validation: setupValidationData(appliedValidation),
                ...(result.plan !== undefined ? { status: result.plan.status } : {})
            },
            ...(result.ok ? { changeSet: setupPlanChangeSet(appliedPlan) } : {}),
            ...(result.undoToken !== undefined ? { undoToken: result.undoToken } : {}),
            ...(warnings.length > 0 ? { warnings } : {}),
            ...(result.ok
                ? {
                      nextActions: [
                          { capability: 'nuke.openmc.diagnoseProject', reason: 'Check the project after applying the setup plan.' }
                      ]
                  }
                : {})
        };
    }

    /** Read every step proposal, rejecting missing or cross-scope proposals. */
    protected readPlanProposals(plan: NukePlan): { ok: true; proposals: OpenMCChangeProposal[] } | { ok: false; message: string } {
        const proposals: OpenMCChangeProposal[] = [];
        for (const step of plan.steps) {
            if (!step.proposalId) {
                return { ok: false, message: `Step "${step.title}" has no stored preview. Preview the setup plan again.` };
            }
            const proposal = this.proposalService.get(step.proposalId);
            if (!proposal) {
                return { ok: false, message: `The ${step.title} preview is missing or has expired. Preview the setup plan again.` };
            }
            if (!SETUP_SCOPE_ORDER.includes(proposal.scope as SetupScope)) {
                return { ok: false, message: `Step "${step.title}" carries the unsupported ${proposal.scope} scope.` };
            }
            proposals.push(proposal);
        }
        return { ok: true, proposals };
    }

    /** Validate the current state and the full candidate once each. */
    protected async validateCandidate(
        current: OpenMCState,
        candidate: OpenMCState
    ): Promise<{ before: ValidationResult; after: ValidationResult }> {
        const before = await this.backendService.validateState({ state: current, level: 'standard' });
        const after = await this.backendService.validateState({ state: candidate, level: 'standard' });
        return { before, after };
    }

    /** Reject a proposal whose pinned slice no longer matches the current state. */
    protected proposalDrift(proposal: OpenMCChangeProposal, state: OpenMCState): string | undefined {
        switch (proposal.scope) {
            case 'settings': {
                if (!isRecord(proposal.before)) {
                    return 'The settings preview is missing its settings snapshot. Preview the setup plan again.';
                }
                for (const change of proposal.changes) {
                    if (
                        !settingsEqual(
                            settingsValue(state.settings, change.path),
                            settingsValue(proposal.before as unknown as OpenMCSettings, change.path)
                        )
                    ) {
                        return `Settings changed since the setup preview (${change.path}). Preview the plan again.`;
                    }
                }
                return undefined;
            }
            case 'sources':
                if (!deepEqual(proposal.before, state.settings.sources ?? [])) {
                    return 'Sources changed since the setup preview. Preview the plan again.';
                }
                return undefined;
            case 'materials':
                if (!deepEqual(proposal.before, state.materials)) {
                    return 'Materials changed since the setup preview. Preview the plan again.';
                }
                return undefined;
            case 'tallies':
                if (!deepEqual(proposal.before, state.tallies)) {
                    return 'Tallies changed since the setup preview. Preview the plan again.';
                }
                return undefined;
            default:
                return `The ${proposal.scope} scope is not part of a setup plan.`;
        }
    }

    /** Cancel a stored plan and remove the proposals it created. */
    protected discardPlan(plan: NukePlan, beforeProposalIds?: ReadonlySet<string>): void {
        this.planService.cancel(plan.id);
        if (beforeProposalIds !== undefined) {
            this.removeNewProposals(beforeProposalIds);
            return;
        }
        for (const step of plan.steps) {
            if (step.proposalId !== undefined) {
                this.proposalService.remove(step.proposalId);
            }
        }
    }

    /** Remove proposals that appeared during a failed preview attempt. */
    protected removeNewProposals(beforeProposalIds: ReadonlySet<string>): void {
        for (const proposal of this.proposalService.all()) {
            if (!beforeProposalIds.has(proposal.id)) {
                this.proposalService.remove(proposal.id);
            }
        }
    }
}
