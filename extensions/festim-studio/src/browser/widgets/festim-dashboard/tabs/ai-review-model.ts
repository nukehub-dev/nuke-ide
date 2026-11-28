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
 * Pure view models for the Results AI review panel and insight dialog.
 *
 * The panel never renders raw capability payloads: it groups a finding-fix
 * proposal by change path, shows leaf before/after values, and formats the
 * read-only explanation, run summary, and comparison data into bounded rows.
 * No model calls and no state writes happen here.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import type { NukeCapabilityResult, NukeChange } from 'nuke-core/lib/common/nuke-capability-protocol';
import {
    NUKE_REVIEW_VALUE_MAX,
    flattenNukeReviewLeaves,
    formatNukeReviewValue,
    groupNukeReviewChanges,
    validationTransition,
    type NukeReviewChangeSetLike,
    type NukeReviewConfirmationLike,
    type NukeReviewFindingLike,
    type NukeReviewProvenanceLike,
    type NukeReviewValidationLike
} from 'nuke-essentials/lib/theme/browser/components/nuke-plan-review-model';
import type {
    FestimChangeProposal,
    FestimChangeScope,
    FestimFindingSnapshot,
    FestimValidationCounts
} from '../../../capabilities/festim-change-proposal-service';
import { formatRunComparisonPercent } from './run-comparison';
import { formatSummaryNumber } from './results-summary';

/** One leaf-level before/after pair in the change review. */
export interface FestimChangeReviewField {
    readonly key: string;
    readonly before?: string;
    readonly after?: string;
}

/** One changed state entry, grouped by its proposal path. */
export interface FestimChangeReviewRow {
    readonly path: string;
    readonly label: string;
    readonly kind: 'add' | 'update' | 'remove';
    readonly fields: readonly FestimChangeReviewField[];
}

/** Display model for one pending finding-fix proposal. */
export interface FestimFindingFixReview {
    readonly proposalId: string;
    readonly summary: string;
    readonly scope: string;
    readonly finding?: FestimFindingSnapshot;
    readonly matchedValidationIssue?: boolean;
    readonly validationBefore?: FestimValidationCounts;
    readonly validationAfter?: FestimValidationCounts;
    readonly rows: readonly FestimChangeReviewRow[];
}

/** Longest rendered value before truncation; shared with the review surface. */
export const FESTIM_REVIEW_VALUE_MAX = NUKE_REVIEW_VALUE_MAX;

/** Kind of read-only insight shown in the Results dialog. */
export type FestimAiInsightKind = 'explain' | 'run-summary' | 'run-comparison';

/** One label/value row in an insight section. */
export interface FestimAiInsightRow {
    readonly label: string;
    readonly value: string;
}

/** One grouped section in an insight dialog. */
export interface FestimAiInsightSection {
    readonly title: string;
    readonly rows?: readonly FestimAiInsightRow[];
    readonly items?: readonly string[];
    /** Monospace detail, for example a state slice or log tail. */
    readonly code?: string;
}

/** Display model for the read-only insight dialog. */
export interface FestimAiInsightView {
    readonly title: string;
    readonly ok: boolean;
    readonly message?: string;
    readonly sections: readonly FestimAiInsightSection[];
}

/** Display model for one pending finding fix, mapped onto the shared review surface. */
export interface FestimFindingFixCard {
    readonly changeSet: NukeReviewChangeSetLike;
    readonly validationBefore?: NukeReviewValidationLike;
    readonly validationAfter?: NukeReviewValidationLike;
    readonly provenance: NukeReviewProvenanceLike;
    readonly findings: readonly NukeReviewFindingLike[];
    readonly confirmation: NukeReviewConfirmationLike;
}

function asRecord(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Format one review value with the shared bounded formatter.
 *
 * @deprecated Import `formatNukeReviewValue` from nuke-essentials in new code.
 */
export const formatReviewValue = formatNukeReviewValue;

/**
 * Flatten one object into dotted leaf keys with the shared helper.
 *
 * @deprecated Import `flattenNukeReviewLeaves` from nuke-essentials in new code.
 */
export const flattenReviewLeaves = flattenNukeReviewLeaves;

/** Build the field rows for one add/update/remove change through the shared grouping helper. */
export function changeReviewFields(change: NukeChange): FestimChangeReviewField[] {
    const group = groupNukeReviewChanges([change])[0];
    const view = group?.changes[0];
    return view === undefined ? [] : view.fields.map((field) => ({ ...field }));
}

/** Build grouped change rows for one proposal. */
export function buildChangeReviewRows(changes: readonly NukeChange[]): FestimChangeReviewRow[] {
    return changes.map((change) => ({
        path: change.path,
        label: change.label,
        kind: change.kind,
        fields: changeReviewFields(change)
    }));
}

/** Build the compact review model for a pending finding fix. */
export function buildFindingFixReview(proposal: FestimChangeProposal): FestimFindingFixReview {
    return {
        proposalId: proposal.id,
        summary: proposal.summary,
        scope: proposal.scope,
        ...(proposal.finding !== undefined ? { finding: proposal.finding } : {}),
        ...(proposal.provenance !== undefined
            ? {
                  matchedValidationIssue: proposal.provenance.matchedValidationIssue,
                  validationBefore: proposal.provenance.validationBefore,
                  validationAfter: proposal.provenance.validationAfter
              }
            : {}),
        rows: buildChangeReviewRows(proposal.changes)
    };
}

/** Map before/after validation counts onto the shared review shape. */
export function toReviewValidation(counts: FestimValidationCounts | undefined): NukeReviewValidationLike | undefined {
    return counts === undefined ? undefined : { errors: counts.errors, warnings: counts.warnings, valid: counts.valid };
}

const SCOPE_LABELS: Record<FestimChangeScope, string> = {
    materials: 'materials',
    species: 'species',
    boundaryConditions: 'boundary conditions',
    settings: 'solver settings',
    mesh: 'mesh',
    enclosures: 'enclosures',
    sources: 'sources',
    initialConditions: 'initial conditions',
    temperature: 'temperature',
    heatProblem: 'the heat problem',
    coupledProblem: 'the coupled problem',
    driftTerms: 'drift terms',
    interfaces: 'interfaces',
    manifolds: 'manifolds',
    exports: 'exports'
};

/** Human-readable scope label for the review surface. */
export function reviewScopeLabel(scope: FestimChangeScope): string {
    return SCOPE_LABELS[scope] ?? scope;
}

/** Build the shared change-set review model for one finding-fix or scoped-change proposal. */
export function buildFindingFixCard(proposal: FestimChangeProposal): FestimFindingFixCard {
    const provenance = proposal.provenance;
    const entryCount = proposal.changes.length;
    const scopeLabel = reviewScopeLabel(proposal.scope);
    const matched = provenance?.matchedValidationIssue === true;
    const findingFix = proposal.kind === 'finding-fix';
    const changeSet: NukeReviewChangeSetLike = {
        id: proposal.id,
        title: proposal.summary,
        summary: `${entryCount} scoped ${scopeLabel} state ${entryCount === 1 ? 'entry' : 'entries'} will change. ${
            findingFix
                ? matched
                    ? 'Matched the active validation result.'
                    : 'No exact active-case match; review the values.'
                : 'Review the scoped values before applying.'
        }`,
        domain: 'FESTIM',
        changes: proposal.changes
    };
    const finding = proposal.finding;
    const findings: readonly NukeReviewFindingLike[] =
        finding === undefined
            ? []
            : [
                  {
                      severity: finding.severity ?? 'info',
                      message: finding.message ?? finding.path ?? finding.category,
                      capability: 'nuke.festim.suggestFindingFix'
                  }
              ];
    return {
        changeSet,
        ...(provenance !== undefined
            ? {
                  validationBefore: toReviewValidation(provenance.validationBefore),
                  validationAfter: toReviewValidation(provenance.validationAfter)
              }
            : {}),
        provenance: {
            source: findingFix ? 'NukeAI finding-fix preview' : 'NukeAI scoped preview',
            detail: `Scoped to ${scopeLabel}.`,
            ...(provenance !== undefined ? { matchedValidationIssue: provenance.matchedValidationIssue } : {})
        },
        findings,
        confirmation: {
            title: findingFix ? 'Apply finding fix?' : 'Apply change?',
            summary: proposal.summary,
            applyLabel: findingFix ? 'Apply fix' : 'Apply change',
            details: `Apply writes only the ${scopeLabel} slice and registers an in-session undo token.`
        }
    };
}

/** Render compact validation counts ("2 errors → 0 errors") through the shared helper. */
export function formatValidationTransition(
    before: FestimValidationCounts | undefined,
    after: FestimValidationCounts | undefined
): string | undefined {
    return validationTransition(toReviewValidation(before), toReviewValidation(after));
}

/** Build label/value rows for the present fields in a record. */
function rowsFrom(data: Record<string, unknown>, labels: ReadonlyArray<[string, string]>): FestimAiInsightRow[] {
    return labels.flatMap(([key, label]) => {
        const value = data[key];
        return value === undefined || value === null ? [] : [{ label, value: formatReviewValue(value) }];
    });
}

/** Build the display model for one read-only capability result. */
export function buildInsightView(kind: FestimAiInsightKind, result: NukeCapabilityResult | undefined): FestimAiInsightView {
    const title =
        kind === 'explain' ? 'FESTIM finding explanation' : kind === 'run-summary' ? 'FESTIM run summary' : 'FESTIM run comparison';
    if (result === undefined) {
        return { title, ok: false, message: 'Waiting for the read-only FESTIM result…', sections: [] };
    }
    if (!result.ok) {
        return { title, ok: false, message: result.message ?? 'The read-only FESTIM result failed.', sections: [] };
    }
    const data = asRecord(result.data);
    if (kind === 'explain') {
        return buildExplainView(title, data, result);
    }
    if (kind === 'run-summary') {
        return buildRunSummaryView(title, data, result);
    }
    return buildRunComparisonView(title, data, result);
}

function buildExplainView(title: string, data: Record<string, unknown>, result: NukeCapabilityResult): FestimAiInsightView {
    const finding = asRecord(data['finding']);
    const validation = asRecord(data['validation']);
    const stateSlice = asRecord(data['stateSlice']);
    const sections: FestimAiInsightSection[] = [];
    const findingRows = rowsFrom(finding, [
        ['severity', 'Severity'],
        ['code', 'Code'],
        ['category', 'Category'],
        ['path', 'Path'],
        ['message', 'Message']
    ]);
    if (findingRows.length > 0) {
        sections.push({ title: 'Finding', rows: findingRows });
    }
    if (text(data['cause']) !== undefined) {
        sections.push({ title: 'Cause', items: [text(data['cause'])!] });
    }
    if (text(data['suggestion']) !== undefined) {
        sections.push({ title: 'Suggested fix', items: [text(data['suggestion'])!] });
    }
    if (Object.keys(validation).length > 0) {
        sections.push({
            title: 'Validation',
            rows: rowsFrom(validation, [
                ['valid', 'Valid'],
                ['errors', 'Errors'],
                ['warnings', 'Warnings'],
                ['info', 'Info']
            ])
        });
    }
    if (Object.keys(stateSlice).length > 0) {
        sections.push({
            title: `State slice${text(stateSlice['path']) !== undefined ? ` · ${text(stateSlice['path'])}` : ''}`,
            code: formatReviewValue(stateSlice['value'])
        });
    }
    const logTail = text(data['logTail']);
    if (logTail !== undefined) {
        sections.push({ title: 'Log tail', code: logTail });
    }
    return { title, ok: true, message: result.message, sections };
}

function buildRunSummaryView(title: string, data: Record<string, unknown>, result: NukeCapabilityResult): FestimAiInsightView {
    const sections: FestimAiInsightSection[] = [];
    const selected = asRecord(data['selectedRun']);
    if (Object.keys(selected).length > 0) {
        sections.push({
            title: 'Selected run',
            rows: rowsFrom(selected, [
                ['id', 'Run'],
                ['label', 'Label'],
                ['recordedAt', 'Recorded'],
                ['finalTime', 'Final time (s)'],
                ['processes', 'Processes'],
                ['rowCount', 'Export rows']
            ])
        });
    }
    const exportSummary = Array.isArray(data['exportSummary']) ? data['exportSummary'] : [];
    if (exportSummary.length > 0) {
        sections.push({
            title: 'Export summary',
            items: exportSummary.slice(0, 20).map((entry) => {
                const row = asRecord(entry);
                const label = text(row['label']) ?? text(row['kind']) ?? 'Export';
                const target = text(row['target']);
                const unit = text(row['unit']);
                const latest = numberValue(row['latest']);
                const samples = numberValue(row['rows']);
                return `${label}${target !== undefined ? ` · ${target}` : ''}: latest ${formatSummaryNumber(latest)}${
                    unit !== undefined ? ` ${unit}` : ''
                }${samples !== undefined ? ` (${samples} sample${samples === 1 ? '' : 's'})` : ''}`;
            })
        });
    }
    const findings = Array.isArray(data['findings']) ? data['findings'] : [];
    if (findings.length > 0) {
        sections.push({
            title: 'Triage findings',
            items: findings.slice(0, 8).map((entry) => {
                const finding = asRecord(entry);
                return `${text(finding['severity']) ?? 'info'} ${text(finding['code']) ?? 'finding'}: ${text(finding['message']) ?? ''}`.trim();
            })
        });
    }
    const history = Array.isArray(data['runHistory']) ? data['runHistory'] : [];
    if (history.length > 0) {
        sections.push({
            title: 'Recorded history',
            items: history.slice(0, 20).map((entry) => {
                const row = asRecord(entry);
                const id = numberValue(row['id']);
                const label = text(row['label']) ?? `Run ${id ?? '?'}`;
                const rows = numberValue(row['rowCount']);
                return `${id !== undefined ? `#${id} ` : ''}${label}${rows !== undefined ? ` · ${rows} export row${rows === 1 ? '' : 's'}` : ''}`;
            })
        });
    }
    const logTail = text(data['logTail']);
    if (logTail !== undefined) {
        sections.push({ title: 'Log tail', code: logTail });
    }
    return { title, ok: true, message: result.message, sections };
}

function buildRunComparisonView(title: string, data: Record<string, unknown>, result: NukeCapabilityResult): FestimAiInsightView {
    const sections: FestimAiInsightSection[] = [];
    const baseline = asRecord(data['baseline']);
    const candidate = asRecord(data['candidate']);
    const runRows = [
        ...rowsFrom(baseline, [
            ['id', 'Baseline run'],
            ['label', 'Baseline label'],
            ['finalTime', 'Baseline final time (s)']
        ]),
        ...rowsFrom(candidate, [
            ['id', 'Candidate run'],
            ['label', 'Candidate label'],
            ['finalTime', 'Candidate final time (s)']
        ])
    ];
    if (runRows.length > 0) {
        sections.push({ title: 'Runs', rows: runRows });
    }
    sections.push({
        title: 'Comparison',
        rows: rowsFrom(data, [
            ['thresholdPercent', 'Flag threshold (%)'],
            ['flaggedCount', 'Flagged rows'],
            ['missingCount', 'Rows present in one run']
        ])
    });
    const rows = Array.isArray(data['rows']) ? data['rows'] : [];
    if (rows.length > 0) {
        sections.push({
            title: 'Per-export comparison',
            items: rows.slice(0, 40).map((entry) => {
                const row = asRecord(entry);
                const label = text(row['label']) ?? text(row['kind']) ?? 'Export';
                const target = text(row['target']);
                const baselineLatest = numberValue(row['baselineLatest']);
                const candidateLatest = numberValue(row['candidateLatest']);
                const relative = numberValue(row['relativePercent']);
                const missing = text(row['missing']);
                const parts = [
                    `${label}${target !== undefined ? ` · ${target}` : ''}`,
                    `${formatSummaryNumber(baselineLatest)} → ${formatSummaryNumber(candidateLatest)}`,
                    `Δ ${formatSummaryNumber(numberValue(row['delta']))}`,
                    `relative ${formatRunComparisonPercent(relative)}`
                ];
                if (missing !== undefined) {
                    parts.push(`missing in ${missing}`);
                } else if (row['exceedsTolerance'] === true) {
                    parts.push('above tolerance');
                }
                return parts.join(' · ');
            })
        });
    }
    return { title, ok: true, message: result.message, sections };
}
