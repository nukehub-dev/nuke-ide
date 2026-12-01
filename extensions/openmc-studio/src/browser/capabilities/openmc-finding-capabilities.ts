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
 * OpenMC Finding Capabilities
 *
 * Read-only explanation and scoped fix previews for project validation and
 * run-log findings, plus the confirmed apply for a stored finding fix. Every
 * preview maps one finding to an existing authoring scope, derives a minimal
 * candidate edit from the finding and current state, validates the full
 * candidate, and stores the result in the shared
 * {@link OpenMCChangeProposalService}. Apply delegates to the owning scoped
 * apply capability so stale checks, state writes, and undo semantics stay
 * identical to a direct scoped edit.
 *
 * @module openmc-studio/browser/capabilities
 */

import * as path from 'path';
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
import { deriveAnnotations } from 'nuke-core/lib/browser/capabilities/nuke-capability-registry';
import { applyGeometryActions, GeometryAction } from '../../common/geometry-edit';
import {
    OpenMCDiscreteUnivariate,
    OpenMCGeometry,
    OpenMCIndependentSource,
    OpenMCMaterial,
    OpenMCSettings,
    OpenMCSource,
    OpenMCState,
    OpenMCTally
} from '../../common/openmc-state-schema';
import { OpenMCStudioBackendService, ValidationIssue, ValidationResult } from '../../common/openmc-studio-protocol';
import { OpenMCStateManager } from '../openmc-state-manager';
import { OpenMCCapabilities } from './openmc-capabilities';
import type { NukeDiagnosticIssue } from './openmc-capabilities';
import {
    OpenMCChangeProposal,
    OpenMCChangeProposalService,
    OpenMCChangeScope,
    OpenMCFindingFixProvenance,
    OpenMCFindingSnapshot,
    OpenMCValidationCounts
} from './openmc-change-proposal-service';
import { buildDagmcPreview, DagmcSnapshot, OpenMCDagmcAction, OpenMCDagmcCapabilities } from './openmc-dagmc-capabilities';
import { OpenMCGeometryCapabilities } from './openmc-geometry-capabilities';
import { OpenMCMaterialCapabilities } from './openmc-material-capabilities';
import { OpenMCMaterialAction, previewMaterialActions } from './openmc-material-edit';
import { OpenMCProjectCapabilities } from './openmc-project-capabilities';
import { applySettingsChanges, OpenMCSettingsEdit, settingsChanges } from './openmc-settings-edit';
import { OpenMCSourceCapabilities } from './openmc-source-capabilities';
import { OpenMCTallyCapabilities } from './openmc-tally-capabilities';
import { OpenMCTallyAction, previewTallyActions } from './openmc-tally-edit';

/** Explain one validation or run-log finding without writing state. */
export const EXPLAIN_FINDING_CAPABILITY_ID = 'nuke.openmc.explainFinding';

/** Preview a scoped finding fix without writing state. */
export const SUGGEST_FINDING_FIX_CAPABILITY_ID = 'nuke.openmc.suggestFindingFix';

/** Apply a stored finding-fix proposal after confirmation. */
export const APPLY_FINDING_FIX_CAPABILITY_ID = 'nuke.openmc.applyFindingFix';

/** Diff card title shared by the finding-fix preview and apply. */
const FINDING_FIX_TITLE = 'OpenMC finding fix';

/** Rejection for a proposal that is gone or past its TTL. */
const FINDING_FIX_PREVIEW_MISSING = 'This finding-fix preview is missing or has expired. Preview again.';

/** Longest finding text returned by the read capabilities. */
const MAX_FINDING_TEXT = 500;

/** Maximum number of issue codes listed for an unmatched finding. */
const MAX_AVAILABLE_CODES = 20;

/** Maximum number of introduced validation errors listed in a rejection. */
const MAX_NEW_ERRORS = 5;

/** Scores OpenMC accepts in random ray mode. */
const RANDOM_RAY_SCORES = new Set(['flux', 'total', 'fission', 'nu-fission', 'kappa-fission', 'events']);

/** Scope label used in cross-scope rejection messages. */
const SCOPE_LABELS: Record<OpenMCChangeScope, string> = {
    settings: 'settings',
    materials: 'materials',
    tallies: 'tallies',
    project: 'project metadata',
    dagmc: 'DAGMC geometry',
    geometry: 'CSG geometry',
    sources: 'sources'
};

const FINDING_SCHEMA: NukeJsonSchemaProperty = {
    type: 'object',
    properties: {
        code: { type: 'string', description: 'Stable finding code returned by a diagnose/validate call.' },
        severity: { type: 'string', enum: ['error', 'warning', 'info'] },
        category: { type: 'string', description: 'Finding category, such as geometry, materials, tallies, or settings.' },
        message: { type: 'string', description: 'Finding message exactly as returned by a diagnose/validate call.' },
        path: { type: 'string', description: 'State path from the source finding, when one exists.' },
        suggestion: { type: 'string', description: 'Finding suggestion returned by the source call.' }
    },
    required: ['category'],
    additionalProperties: false
};

const EXPLAIN_FINDING_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        level: { type: 'string', enum: ['project', 'run'], default: 'project' },
        finding: FINDING_SCHEMA,
        code: { type: 'string', description: 'Bare finding form: stable finding code.' },
        severity: { type: 'string', enum: ['error', 'warning', 'info'] },
        category: { type: 'string', description: 'Bare finding form: finding category.' },
        message: { type: 'string', description: 'Bare finding form: finding message.' },
        path: { type: 'string', description: 'Bare finding form: state path.' },
        suggestion: { type: 'string', description: 'Bare finding form: suggestion.' },
        workingDirectory: { type: 'string', description: 'Active run directory for a run-log finding.' }
    },
    additionalProperties: false
};

const SUGGEST_FINDING_FIX_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        finding: FINDING_SCHEMA,
        level: { type: 'string', enum: ['project', 'run'], default: 'project' },
        source: { type: 'string', enum: ['validation', 'run-log'] },
        code: { type: 'string', description: 'Bare finding form: stable finding code.' },
        severity: { type: 'string', enum: ['error', 'warning', 'info'] },
        category: { type: 'string', description: 'Bare finding form: finding category.' },
        message: { type: 'string', description: 'Bare finding form: finding message.' },
        path: { type: 'string', description: 'Bare finding form: state path.' },
        suggestion: { type: 'string', description: 'Bare finding form: suggestion.' },
        summary: { type: 'string' },
        workingDirectory: { type: 'string' }
    },
    additionalProperties: false
};

const APPLY_FINDING_FIX_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        proposalId: { type: 'string', description: 'Proposal id returned by nuke.openmc.suggestFindingFix.' }
    },
    required: ['proposalId'],
    additionalProperties: false
};

const FINDING_SNAPSHOT_SCHEMA: NukeJsonSchemaProperty = {
    type: 'object',
    properties: {
        code: { type: 'string' },
        severity: { type: 'string', enum: ['error', 'warning', 'info'] },
        category: { type: 'string' },
        message: { type: 'string' },
        path: { type: 'string' },
        suggestion: { type: 'string' }
    },
    required: ['category', 'message'],
    additionalProperties: false
};

const VALIDATION_COUNTS_SCHEMA: NukeJsonSchemaProperty = {
    type: 'object',
    properties: {
        valid: { type: 'boolean' },
        errors: { type: 'integer' },
        warnings: { type: 'integer' },
        info: { type: 'integer' }
    },
    required: ['valid', 'errors', 'warnings', 'info'],
    additionalProperties: false
};

const FINDING_FIX_PROVENANCE_SCHEMA: NukeJsonSchemaProperty = {
    type: 'object',
    properties: {
        source: { type: 'string', enum: ['validation', 'run-log'] },
        projectPath: { type: 'string' },
        scope: { type: 'string' },
        matchedIssue: FINDING_SNAPSHOT_SCHEMA,
        matchedBy: { type: 'string', enum: ['code', 'path', 'message'] },
        validationBefore: VALIDATION_COUNTS_SCHEMA,
        validationAfter: VALIDATION_COUNTS_SCHEMA
    },
    required: ['source', 'scope', 'validationBefore', 'validationAfter'],
    additionalProperties: false
};

const EXPLAIN_FINDING_OUTPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        source: { type: 'string', enum: ['validation', 'run-log'] },
        matched: { type: 'boolean' },
        matchedBy: { type: 'string', enum: ['code', 'path', 'message'] },
        finding: FINDING_SNAPSHOT_SCHEMA,
        cause: { type: 'string' },
        suggestion: { type: 'string' },
        scope: { type: 'string' },
        affected: { type: 'integer' },
        codes: { type: 'array', items: { type: 'string' } },
        validation: VALIDATION_COUNTS_SCHEMA,
        workingDirectory: { type: 'string' }
    },
    required: ['source', 'matched', 'affected'],
    additionalProperties: false
};

const FINDING_FIX_OUTPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        proposalId: { type: 'string' },
        scope: { type: 'string' },
        summary: { type: 'string' },
        changes: { type: 'array', items: { type: 'object' } },
        finding: FINDING_SNAPSHOT_SCHEMA,
        provenance: FINDING_FIX_PROVENANCE_SCHEMA,
        matched: { type: 'boolean' }
    },
    required: ['proposalId', 'scope', 'summary', 'changes'],
    additionalProperties: false
};

const APPLY_FINDING_FIX_OUTPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        proposalId: { type: 'string' },
        scope: { type: 'string' },
        finding: FINDING_SNAPSHOT_SCHEMA,
        provenance: FINDING_FIX_PROVENANCE_SCHEMA,
        undoToken: { type: 'string' }
    },
    required: ['proposalId', 'scope'],
    additionalProperties: false
};

/** Finding reference read from capability input. */
interface FindingReference {
    readonly code?: string;
    readonly severity?: 'error' | 'warning' | 'info';
    readonly category: string;
    readonly message?: string;
    readonly path?: string;
    readonly suggestion?: string;
}

/** One issue that can match a finding reference. */
interface FindingCandidate {
    readonly code?: string;
    readonly severity?: 'error' | 'warning' | 'info';
    readonly category?: string;
    readonly message: string;
    readonly path?: string;
    readonly suggestion?: string;
}

/** A successful finding match with the candidates that share the match key. */
interface FindingMatch {
    readonly candidate: FindingCandidate;
    readonly matchedBy: 'code' | 'path' | 'message';
    readonly matches: readonly FindingCandidate[];
}

/** Successful candidate build shared by every scope. */
interface FindingFixBuild {
    readonly ok: true;
    readonly before: unknown;
    readonly after: unknown;
    readonly changes: readonly NukeChange[];
    readonly warnings?: string[];
}

/** Rejected candidate build. */
interface FindingFixBuildFailure {
    readonly ok: false;
    readonly message: string;
}

type FindingFixBuildResult = FindingFixBuild | FindingFixBuildFailure;

/** Parsed finding plus its wrapper metadata. */
type FindingReadResult = { ok: true; finding: FindingReference; level: 'project' | 'run' } | { ok: false; message: string };

/** Read a structured capability input as a plain object. */
function readRecord(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Read an optional string field from a capability input object. */
function readString(record: Record<string, unknown>, key: string): string | undefined {
    const value = record[key];
    return typeof value === 'string' ? value : undefined;
}

/** Extract a readable message from an unknown thrown value. */
function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Trim and cap one optional finding string. */
function boundText(value: string | undefined, limit = MAX_FINDING_TEXT): string | undefined {
    const trimmed = value?.trim();
    if (!trimmed) {
        return undefined;
    }
    return trimmed.length > limit ? `${trimmed.slice(0, limit - 3)}...` : trimmed;
}

/** Build the bounded finding snapshot stored in a proposal. */
function toFindingSnapshot(finding: FindingReference): OpenMCFindingSnapshot {
    const code = boundText(finding.code, 160);
    const findingPath = boundText(finding.path, 160);
    const suggestion = boundText(finding.suggestion);
    return {
        ...(code ? { code } : {}),
        ...(finding.severity !== undefined ? { severity: finding.severity } : {}),
        category: boundText(finding.category, 160) ?? 'general',
        message: boundText(finding.message) ?? '',
        ...(findingPath ? { path: findingPath } : {}),
        ...(suggestion ? { suggestion } : {})
    };
}

/** Read the finding wrapper and the requested finding level. */
function readFindingInput(input: unknown): FindingReadResult {
    const record = readRecord(input);
    const rawLevel = record.level;
    const rawSource = record.source;
    if (rawLevel !== undefined && rawLevel !== 'project' && rawLevel !== 'run') {
        return { ok: false, message: 'level must be project or run.' };
    }
    if (rawSource !== undefined && rawSource !== 'validation' && rawSource !== 'run-log') {
        return { ok: false, message: 'source must be validation or run-log.' };
    }
    if (rawLevel !== undefined && rawSource !== undefined) {
        const levelFromSource = rawSource === 'run-log' ? 'run' : 'project';
        if (rawLevel !== levelFromSource) {
            return { ok: false, message: 'level and source disagree; pass one of them.' };
        }
    }
    const sourceRecord = isRecord(record.finding) ? record.finding : record;
    const category = readString(sourceRecord, 'category')?.trim();
    if (!category) {
        return { ok: false, message: 'finding.category is required.' };
    }
    const code = readString(sourceRecord, 'code')?.trim();
    const message = readString(sourceRecord, 'message')?.trim();
    const findingPath = readString(sourceRecord, 'path')?.trim();
    if (!code && !message && !findingPath) {
        return { ok: false, message: 'finding needs at least one of code, path, or message.' };
    }
    const severity = sourceRecord.severity;
    if (severity !== undefined && severity !== 'error' && severity !== 'warning' && severity !== 'info') {
        return { ok: false, message: 'finding.severity must be error, warning, or info.' };
    }
    const suggestion = readString(sourceRecord, 'suggestion')?.trim();
    const level = rawLevel === 'run' || rawSource === 'run-log' ? 'run' : 'project';
    return {
        ok: true,
        level,
        finding: {
            ...(code ? { code } : {}),
            ...(severity !== undefined ? { severity: severity as 'error' | 'warning' | 'info' } : {}),
            category,
            ...(message ? { message } : {}),
            ...(findingPath ? { path: findingPath } : {}),
            ...(suggestion ? { suggestion } : {})
        }
    };
}

/** True for a plain JSON object. */
function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Verify an optional path is absolute and inside one of the workspace roots. */
function isWorkspacePath(value: string | undefined, roots: readonly string[]): value is string {
    return (
        typeof value === 'string' &&
        path.isAbsolute(value) &&
        roots.some((root) => value === root || value.startsWith(`${root}${path.sep}`))
    );
}

/** Convert a validation issue to the shared candidate shape. */
function validationCandidate(issue: ValidationIssue): FindingCandidate {
    return {
        ...(issue.code !== undefined ? { code: issue.code } : {}),
        severity: issue.severity,
        category: issue.category,
        message: issue.message,
        ...(issue.path !== undefined ? { path: issue.path } : {}),
        ...(issue.suggestion !== undefined ? { suggestion: issue.suggestion } : {})
    };
}

/** Convert a diagnostic issue to the shared candidate shape. */
function diagnosticCandidate(issue: NukeDiagnosticIssue): FindingCandidate {
    return {
        code: issue.code,
        severity: issue.severity,
        ...(issue.category !== undefined ? { category: issue.category } : {}),
        message: issue.message,
        ...(issue.path !== undefined ? { path: issue.path } : {}),
        ...(issue.suggestion !== undefined ? { suggestion: issue.suggestion } : {})
    };
}

/** Read the diagnostic issues returned by a diagnose capability. */
function readDiagnosticIssues(value: unknown): NukeDiagnosticIssue[] {
    if (!Array.isArray(value)) {
        return [];
    }
    return value.filter(
        (entry): entry is NukeDiagnosticIssue =>
            isRecord(entry) && typeof entry.severity === 'string' && typeof entry.code === 'string' && typeof entry.message === 'string'
    );
}

/** Read a validation result from a capability data payload. */
function readValidationResult(value: unknown): ValidationResult | undefined {
    if (!isRecord(value) || typeof value.valid !== 'boolean' || !Array.isArray(value.issues) || !isRecord(value.summary)) {
        return undefined;
    }
    return value as unknown as ValidationResult;
}

/** Stable identity for one candidate so a validation issue and its diagnostic echo count once. */
function candidateKey(candidate: FindingCandidate): string {
    const fallbackCode = candidate.category !== undefined ? `validation-${candidate.category}` : undefined;
    const code = candidate.code === fallbackCode ? '' : (candidate.code ?? '');
    return `${candidate.category ?? ''}|${code}|${candidate.path ?? ''}|${candidate.message}`;
}

/** Remove candidates repeated across a validation result and its diagnostic echo. */
function uniqueCandidates(candidates: readonly FindingCandidate[]): FindingCandidate[] {
    const seen = new Set<string>();
    const unique: FindingCandidate[] = [];
    for (const candidate of candidates) {
        const key = candidateKey(candidate);
        if (!seen.has(key)) {
            seen.add(key);
            unique.push(candidate);
        }
    }
    return unique;
}

/** Match one finding by code, then path, then exact message. */
function matchFinding(finding: FindingReference, candidates: readonly FindingCandidate[]): FindingMatch | undefined {
    const matchingCategory = (entries: readonly FindingCandidate[]): readonly FindingCandidate[] => {
        const sameCategory = entries.filter((entry) => entry.category === undefined || entry.category === finding.category);
        return sameCategory.length > 0 ? sameCategory : entries;
    };
    if (finding.code !== undefined) {
        const entries = candidates.filter((entry) => entry.code === finding.code);
        if (entries.length > 0) {
            const matches = matchingCategory(entries);
            return { candidate: matches[0], matchedBy: 'code', matches };
        }
    }
    if (finding.path !== undefined) {
        const entries = candidates.filter((entry) => entry.path === finding.path);
        if (entries.length > 0) {
            const matches = matchingCategory(entries);
            return { candidate: matches[0], matchedBy: 'path', matches };
        }
    }
    if (finding.message !== undefined) {
        const entries = candidates.filter((entry) => entry.message === finding.message);
        if (entries.length > 0) {
            const matches = matchingCategory(entries);
            return { candidate: matches[0], matchedBy: 'message', matches };
        }
    }
    return undefined;
}

/** Replace the stored path prefix for a scope, used for cross-scope rejection. */
function scopeAllowsPath(scope: OpenMCChangeScope, findingPath: string | undefined): boolean {
    if (findingPath === undefined) {
        return true;
    }
    if (scope === 'settings') {
        return (findingPath === 'settings' || findingPath.startsWith('settings.')) && !findingPath.startsWith('settings.sources');
    }
    if (scope === 'sources') {
        return findingPath === 'settings.sources' || findingPath.startsWith('settings.sources.');
    }
    if (scope === 'project') {
        return findingPath === 'metadata' || findingPath.startsWith('metadata.');
    }
    if (scope === 'dagmc') {
        return (
            findingPath === 'settings.dagmcInfo' || findingPath.startsWith('settings.dagmcInfo.') || findingPath === 'settings.dagmcFile'
        );
    }
    return findingPath === scope || findingPath.startsWith(`${scope}.`);
}

/** Resolve the one authoring scope a finding may fix. */
function resolveFindingScope(
    finding: FindingReference,
    state: OpenMCState
): { ok: true; scope: OpenMCChangeScope } | { ok: false; message: string } {
    switch (finding.category) {
        case 'materials':
            return { ok: true, scope: 'materials' };
        case 'tallies':
            return { ok: true, scope: 'tallies' };
        case 'settings':
            if (finding.path === 'settings.sources' || finding.path?.startsWith('settings.sources.')) {
                return { ok: true, scope: 'sources' };
            }
            return { ok: true, scope: 'settings' };
        case 'geometry': {
            const dagmcFile = state.settings.dagmcFile?.trim();
            if (!dagmcFile) {
                return { ok: true, scope: 'geometry' };
            }
            if (finding.code === 'dagmc-missing') {
                return {
                    ok: false,
                    message:
                        'dagmc-missing is not safely fixable: the .h5m file has to be imported again or the DAGMC path corrected by the user.'
                };
            }
            const volumeId = dagmcVolumeId(finding);
            if (volumeId !== undefined) {
                return { ok: true, scope: 'dagmc' };
            }
            return {
                ok: false,
                message:
                    'This is a DAGMC geometry finding without a specific volume, so there is no safe volume assignment to preview. Edit the .h5m model or its assignments directly.'
            };
        }
        case 'general':
            if (finding.path === 'metadata' || finding.path?.startsWith('metadata.') || finding.code?.startsWith('metadata-')) {
                return { ok: true, scope: 'project' };
            }
            return {
                ok: false,
                message:
                    'General findings are only authorable when they name project metadata (metadata.name, metadata.description, or metadata.author).'
            };
        case 'depletion':
            return {
                ok: false,
                message:
                    'Depletion findings need a depletion workflow change (chain file, materials, or timeline); no deterministic schema-only fix is available.'
            };
        case 'environment':
            return {
                ok: false,
                message:
                    'Environment findings are not model edits. Fix the Python environment, cross sections, or MPI settings, then diagnose again.'
            };
        case 'log':
        case 'convergence':
            return {
                ok: false,
                message:
                    'Run-log findings describe runtime behavior, not a safe schema edit. Adjust the model or run controls in the dashboard, then run again.'
            };
        default:
            return { ok: false, message: `Finding category '${finding.category}' is not AI-authorable.` };
    }
}

/** Read a DAGMC volume id from a finding path or message. */
function dagmcVolumeId(finding: FindingReference): number | undefined {
    const pathMatch = /^settings\.dagmcInfo\.volumes\.(\d+)(?:\.|$)/.exec(finding.path ?? '');
    if (pathMatch) {
        return Number.parseInt(pathMatch[1], 10);
    }
    const messageMatch = /\bvolume\s+#?(\d+)\b/i.exec(finding.message ?? '');
    return messageMatch ? Number.parseInt(messageMatch[1], 10) : undefined;
}

/** Read a cell id from a finding path or message. */
function findingCellId(finding: FindingReference): number | undefined {
    const pathMatch = /^geometry\.cells\.(\d+)(?:\.|$)/.exec(finding.path ?? '');
    if (pathMatch) {
        return Number.parseInt(pathMatch[1], 10);
    }
    const messageMatch = /\bcell\s+#?(\d+)\b/i.exec(finding.message ?? '');
    return messageMatch ? Number.parseInt(messageMatch[1], 10) : undefined;
}

/** Escape a string for a literal regular expression. */
function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Project materials whose name appears as a whole word in the finding text. */
function materialsNamedIn(finding: FindingReference, materials: readonly OpenMCMaterial[]): OpenMCMaterial[] {
    const text = `${finding.message ?? ''} ${finding.suggestion ?? ''}`;
    return materials.filter((material) => {
        const name = material.name.trim();
        if (name.length === 0) {
            return false;
        }
        return new RegExp(`(^|[^A-Za-z0-9_])${escapeRegExp(name)}([^A-Za-z0-9_]|$)`, 'i').test(text);
    });
}

/** Compact validation counts for provenance. */
function validationCounts(result: ValidationResult): OpenMCValidationCounts {
    return {
        valid: result.valid,
        errors: result.summary.errors,
        warnings: result.summary.warnings,
        info: result.summary.info
    };
}

/** Stable identity for one validation issue, used to detect newly introduced errors. */
function validationIssueKey(issue: ValidationIssue): string {
    const location = issue.path ?? '';
    return issue.code !== undefined ? `${issue.category}|${issue.code}|${location}` : `${issue.category}|${location}|${issue.message}`;
}

/** Errors in `after` that were not errors in `before`. */
function introducedErrors(before: ValidationResult, after: ValidationResult): ValidationIssue[] {
    const known = new Set(before.issues.filter((issue) => issue.severity === 'error').map(validationIssueKey));
    return after.issues.filter((issue) => issue.severity === 'error' && !known.has(validationIssueKey(issue)));
}

/** Collect the codes available on a set of candidates, bounded for output. */
function availableCodes(candidates: readonly FindingCandidate[]): string[] {
    const codes = new Set<string>();
    for (const candidate of candidates) {
        const code = candidate.code ?? (candidate.category ? `validation-${candidate.category}` : undefined);
        if (code !== undefined) {
            codes.add(code);
        }
    }
    return [...codes].slice(0, MAX_AVAILABLE_CODES);
}

/** Deep-clone a JSON-compatible value. */
function clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

/** Apply one scoped snapshot to a full candidate state. */
function candidateState(state: OpenMCState, scope: OpenMCChangeScope, after: unknown): OpenMCState | undefined {
    const candidate = clone(state);
    switch (scope) {
        case 'settings':
            if (!isRecord(after) || !isRecord(after.run) || !Array.isArray(after.sources)) {
                return undefined;
            }
            candidate.settings = clone(after) as unknown as OpenMCSettings;
            return candidate;
        case 'materials':
            if (!Array.isArray(after)) {
                return undefined;
            }
            candidate.materials = clone(after) as OpenMCMaterial[];
            return candidate;
        case 'tallies':
            if (!Array.isArray(after)) {
                return undefined;
            }
            candidate.tallies = clone(after) as OpenMCTally[];
            return candidate;
        case 'geometry':
            if (!isRecord(after) || !Array.isArray(after.surfaces) || !Array.isArray(after.cells)) {
                return undefined;
            }
            candidate.geometry = clone(after) as unknown as OpenMCGeometry;
            return candidate;
        case 'sources':
            if (!Array.isArray(after)) {
                return undefined;
            }
            candidate.settings = { ...candidate.settings, sources: clone(after) as OpenMCSource[] };
            return candidate;
        case 'dagmc': {
            const info = candidate.settings.dagmcInfo;
            if (!info || !isRecord(after) || !Array.isArray(after.volumes)) {
                return undefined;
            }
            const snapshot = after as unknown as DagmcSnapshot;
            candidate.settings = {
                ...candidate.settings,
                dagmcInfo: {
                    ...info,
                    volumes: clone(snapshot.volumes),
                    autoGeomIds: snapshot.autoGeomIds,
                    autoMatIds: snapshot.autoMatIds
                }
            };
            return candidate;
        }
        case 'project':
            if (!isRecord(after) || typeof after.name !== 'string') {
                return undefined;
            }
            candidate.metadata = clone(after) as unknown as OpenMCState['metadata'];
            return candidate;
    }
}

/**
 * Registers the OpenMC finding explain/suggest/apply capabilities with the
 * nuke-core registry.
 */
@injectable()
export class OpenMCFindingCapabilities implements NukeCapabilityContribution {
    constructor(
        @inject(OpenMCStateManager) protected readonly stateManager: OpenMCStateManager,
        @inject(OpenMCStudioBackendService) protected readonly backendService: OpenMCStudioBackendService,
        @inject(OpenMCChangeProposalService) protected readonly proposalService: OpenMCChangeProposalService,
        @inject(OpenMCCapabilities) protected readonly coreCapabilities: OpenMCCapabilities,
        @inject(OpenMCMaterialCapabilities) protected readonly materialCapabilities: OpenMCMaterialCapabilities,
        @inject(OpenMCTallyCapabilities) protected readonly tallyCapabilities: OpenMCTallyCapabilities,
        @inject(OpenMCProjectCapabilities) protected readonly projectCapabilities: OpenMCProjectCapabilities,
        @inject(OpenMCDagmcCapabilities) protected readonly dagmcCapabilities: OpenMCDagmcCapabilities,
        @inject(OpenMCGeometryCapabilities) protected readonly geometryCapabilities: OpenMCGeometryCapabilities,
        @inject(OpenMCSourceCapabilities) protected readonly sourceCapabilities: OpenMCSourceCapabilities
    ) {}

    registerCapabilities(registry: NukeCapabilityRegistry): void {
        registry.register({
            id: EXPLAIN_FINDING_CAPABILITY_ID,
            title: 'Explain OpenMC finding',
            description:
                'Explain one project-validation or run-log finding with its cause, suggestion, authoring scope, affected issue count, and the available codes when it does not match.',
            category: ['OpenMC', 'Diagnostics'],
            inputSchema: EXPLAIN_FINDING_INPUT_SCHEMA,
            outputSchema: EXPLAIN_FINDING_OUTPUT_SCHEMA,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: () => true,
            invoke: async (input, context) => this.explainFinding(input, context)
        });

        registry.register({
            id: SUGGEST_FINDING_FIX_CAPABILITY_ID,
            title: 'Suggest OpenMC finding fix',
            description:
                'Map one project finding to a materials, tallies, settings, sources, geometry, DAGMC, or metadata proposal, derive a minimal candidate edit, validate the full state, and store an in-memory proposal without changing project state.',
            category: ['OpenMC', 'Diagnostics'],
            inputSchema: SUGGEST_FINDING_FIX_INPUT_SCHEMA,
            outputSchema: FINDING_FIX_OUTPUT_SCHEMA,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: () => true,
            invoke: async (input, context) => this.suggestFindingFix(input, context)
        });

        registry.register({
            id: APPLY_FINDING_FIX_CAPABILITY_ID,
            title: 'Apply OpenMC finding fix',
            description:
                'Apply a previously previewed finding fix after re-validating the full candidate, reject stale, non-finding, and cross-scope proposals, and register the scoped in-memory undo.',
            category: ['OpenMC', 'Diagnostics'],
            inputSchema: APPLY_FINDING_FIX_INPUT_SCHEMA,
            outputSchema: APPLY_FINDING_FIX_OUTPUT_SCHEMA,
            risk: 'write',
            annotations: deriveAnnotations('write'),
            requiresConfirmation: true,
            undoable: true,
            when: () => true,
            invoke: async (input, context) => this.applyFindingFix(input, context)
        });
    }

    /** Explain a project or run-log finding without writing state. */
    protected async explainFinding(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        const parsed = readFindingInput(input);
        if (!parsed.ok) {
            return { ok: false, message: parsed.message };
        }
        const record = readRecord(input);
        const workingDirectory = readString(record, 'workingDirectory');
        if (workingDirectory !== undefined && !isWorkspacePath(workingDirectory, context.workspaceRoots)) {
            return { ok: false, message: 'workingDirectory must be an absolute path inside the workspace.' };
        }
        if (parsed.level === 'run') {
            return this.explainRunFinding(parsed.finding, workingDirectory, context);
        }
        return this.explainProjectFinding(parsed.finding, context);
    }

    /** Explain a finding against the current project diagnostics. */
    protected async explainProjectFinding(finding: FindingReference, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        const diagnosis = await this.coreCapabilities.diagnoseProject();
        if (!diagnosis.ok) {
            return { ok: false, message: diagnosis.message ?? 'OpenMC project diagnosis failed.' };
        }
        const data = readRecord(diagnosis.data);
        const validation = readValidationResult(data.validation);
        const rawCandidates = validation?.issues.map(validationCandidate) ?? [];
        const diagnosticCandidates = readDiagnosticIssues(data.issues).map(diagnosticCandidate);
        const combined = uniqueCandidates([...rawCandidates, ...diagnosticCandidates]);
        const match = matchFinding(finding, combined);
        const scope = resolveFindingScope(finding, this.stateManager.getState());
        const base: Record<string, unknown> = {
            source: 'validation',
            matched: match !== undefined,
            affected: match?.matches.length ?? 0,
            ...(scope.ok ? { scope: scope.scope } : {}),
            ...(validation !== undefined ? { validation: validationCounts(validation) } : {})
        };
        if (!match) {
            return {
                ok: true,
                data: { ...base, codes: availableCodes(combined) },
                message:
                    'No matching project finding. Run nuke.openmc.diagnoseProject or nuke.openmc.validateProject first, then explain the returned finding.'
            };
        }
        return {
            ok: true,
            data: {
                ...base,
                matchedBy: match.matchedBy,
                finding: toFindingSnapshotFromCandidate(match.candidate),
                cause: boundText(match.candidate.message),
                ...(match.candidate.suggestion !== undefined ? { suggestion: boundText(match.candidate.suggestion) } : {})
            },
            message: `Explained ${match.candidate.code ?? match.candidate.category}: ${boundText(match.candidate.message, 160)}`
        };
    }

    /** Explain a finding against the active run log. */
    protected async explainRunFinding(
        finding: FindingReference,
        workingDirectory: string | undefined,
        context: NukeCapabilityContext
    ): Promise<NukeCapabilityResult> {
        const diagnosis = await this.coreCapabilities.diagnoseRun(workingDirectory !== undefined ? { workingDirectory } : {}, context);
        if (!diagnosis.ok) {
            return { ok: false, message: diagnosis.message ?? 'OpenMC run diagnosis failed.' };
        }
        const data = readRecord(diagnosis.data);
        const candidates = readDiagnosticIssues(data.findings).map(diagnosticCandidate);
        const match = matchFinding(finding, candidates);
        const scope = resolveFindingScope(finding, this.stateManager.getState());
        const base: Record<string, unknown> = {
            source: 'run-log',
            matched: match !== undefined,
            affected: match?.matches.length ?? 0,
            ...(scope.ok ? { scope: scope.scope } : {}),
            ...(typeof data.workingDirectory === 'string' ? { workingDirectory: data.workingDirectory } : {})
        };
        if (!match) {
            return {
                ok: true,
                data: { ...base, codes: availableCodes(candidates) },
                message:
                    data.running === false
                        ? 'No active OpenMC run to diagnose. Start a run or pass the active workingDirectory, then diagnose again.'
                        : 'No matching run-log finding. Run nuke.openmc.diagnoseRun first, then explain the returned finding.'
            };
        }
        return {
            ok: true,
            data: {
                ...base,
                matchedBy: match.matchedBy,
                finding: toFindingSnapshotFromCandidate(match.candidate),
                cause: boundText(match.candidate.message),
                ...(match.candidate.suggestion !== undefined ? { suggestion: boundText(match.candidate.suggestion) } : {})
            },
            message: `Explained run finding ${match.candidate.code ?? match.candidate.category}: ${boundText(match.candidate.message, 160)}`
        };
    }

    /**
     * Map one project finding to a scoped proposal, validate the full candidate
     * state, and store the finding-fix proposal without writing project state.
     */
    protected async suggestFindingFix(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        const parsed = readFindingInput(input);
        if (!parsed.ok) {
            return { ok: false, message: parsed.message };
        }
        const record = readRecord(input);
        const workingDirectory = readString(record, 'workingDirectory');
        if (workingDirectory !== undefined && !isWorkspacePath(workingDirectory, context.workspaceRoots)) {
            return { ok: false, message: 'workingDirectory must be an absolute path inside the workspace.' };
        }
        if (parsed.level === 'run') {
            return {
                ok: false,
                message:
                    'Run-log findings do not identify a safe schema edit. Fix the model or run controls represented by the log, then preview a scoped change directly.'
            };
        }

        const state = this.stateManager.getState();
        const resolution = resolveFindingScope(parsed.finding, state);
        if (!resolution.ok) {
            return { ok: false, message: resolution.message };
        }
        if (!scopeAllowsPath(resolution.scope, parsed.finding.path)) {
            return {
                ok: false,
                message: `Finding path '${parsed.finding.path}' is outside the ${SCOPE_LABELS[resolution.scope]} scope; cross-domain fixes are rejected.`
            };
        }

        let validationBefore: ValidationResult;
        try {
            validationBefore = await this.backendService.validateState({ state, level: 'standard' });
        } catch (error) {
            return { ok: false, message: `Could not validate the OpenMC project: ${errorMessage(error)}` };
        }
        const matched = matchFinding(parsed.finding, validationBefore.issues.map(validationCandidate));

        let built: FindingFixBuildResult;
        try {
            built = this.buildFindingFix(resolution.scope, parsed.finding, state);
        } catch (error) {
            return { ok: false, message: errorMessage(error) };
        }
        if (!built.ok) {
            return { ok: false, message: built.message, data: { scope: resolution.scope } };
        }
        if (built.changes.length === 0 || JSON.stringify(built.before) === JSON.stringify(built.after)) {
            return {
                ok: false,
                message: 'The derived finding fix would not change the project. Preview a different scoped edit.',
                data: { scope: resolution.scope }
            };
        }

        const candidate = candidateState(state, resolution.scope, built.after);
        if (!candidate) {
            return {
                ok: false,
                message: `The derived ${SCOPE_LABELS[resolution.scope]} candidate snapshot is incomplete. Preview a scoped edit directly.`,
                data: { scope: resolution.scope }
            };
        }
        let validationAfter: ValidationResult;
        try {
            validationAfter = await this.backendService.validateState({ state: candidate, level: 'standard' });
        } catch (error) {
            return { ok: false, message: `Could not validate the candidate fix: ${errorMessage(error)}` };
        }
        const introduced = introducedErrors(validationBefore, validationAfter);
        if (introduced.length > 0) {
            return {
                ok: false,
                message: `The candidate fix introduces ${introduced.length} new validation error(s): ${boundText(introduced[0].message, 300)}`,
                data: {
                    scope: resolution.scope,
                    findings: introduced.slice(0, MAX_NEW_ERRORS).map((issue) => toFindingSnapshotFromCandidate(validationCandidate(issue)))
                }
            };
        }

        const findingSnapshot = toFindingSnapshot(parsed.finding);
        const matchedIssue = matched ? toFindingSnapshotFromCandidate(matched.candidate) : undefined;
        const echo: OpenMCFindingSnapshot = {
            ...findingSnapshot,
            ...(findingSnapshot.severity === undefined && matched?.candidate.severity !== undefined
                ? { severity: matched.candidate.severity }
                : {}),
            ...(findingSnapshot.suggestion === undefined && matched?.candidate.suggestion !== undefined
                ? { suggestion: boundText(matched.candidate.suggestion) }
                : {})
        };
        const provenance: OpenMCFindingFixProvenance = {
            source: 'validation',
            ...(this.stateManager.projectPath !== undefined ? { projectPath: this.stateManager.projectPath } : {}),
            scope: resolution.scope,
            ...(matchedIssue !== undefined ? { matchedIssue } : {}),
            ...(matched !== undefined ? { matchedBy: matched.matchedBy } : {}),
            validationBefore: validationCounts(validationBefore),
            validationAfter: validationCounts(validationAfter)
        };
        const summaryInput = readString(record, 'summary')?.trim();
        const summary =
            summaryInput && summaryInput.length > 0
                ? summaryInput
                : defaultFindingFixSummary(parsed.finding, built.changes, resolution.scope);
        const proposal = this.proposalService.create({
            kind: 'finding-fix',
            scope: resolution.scope,
            summary,
            changes: built.changes,
            before: built.before,
            after: built.after,
            finding: echo,
            provenance
        });
        const warnings = [
            ...(built.warnings ?? []),
            ...(matched === undefined ? ['The finding does not match the current validation result; review the diff before applying.'] : [])
        ];
        return {
            ok: true,
            message: `Previewed a ${SCOPE_LABELS[resolution.scope]} fix for ${echo.code ?? echo.category}: ${built.changes.length} change(s).`,
            data: {
                proposalId: proposal.id,
                scope: proposal.scope,
                summary: proposal.summary,
                changes: proposal.changes,
                finding: proposal.finding,
                provenance: proposal.provenance,
                matched: matched !== undefined
            },
            warnings,
            changeSet: findingFixChangeSet(proposal, APPLY_FINDING_FIX_CAPABILITY_ID),
            nextActions: [
                { capability: APPLY_FINDING_FIX_CAPABILITY_ID, reason: 'Apply the previewed finding fix after explicit confirmation.' },
                { capability: 'nuke.openmc.diagnoseProject', reason: 'Check the project after applying the fix.' }
            ]
        };
    }

    /**
     * Apply a finding-fix proposal after re-validating the full candidate, then
     * delegate to the owning scoped apply capability so stale checks and undo
     * stay identical to a direct edit.
     */
    protected async applyFindingFix(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        const record = readRecord(input);
        const proposalId = readString(record, 'proposalId')?.trim();
        if (!proposalId) {
            return { ok: false, message: 'proposalId is required.' };
        }
        const proposal = this.proposalService.get(proposalId);
        if (!proposal) {
            return { ok: false, message: FINDING_FIX_PREVIEW_MISSING };
        }
        if (proposal.kind !== 'finding-fix') {
            return {
                ok: false,
                message: 'This proposal is not a finding-fix preview. Preview the fix with nuke.openmc.suggestFindingFix first.'
            };
        }
        if (!proposal.changes || proposal.changes.length === 0) {
            return { ok: false, message: 'This finding fix has no changes. Preview again.' };
        }

        const current = this.stateManager.getState();
        const candidate = candidateState(current, proposal.scope, proposal.after);
        if (!candidate) {
            return { ok: false, message: 'This finding-fix preview is missing its candidate snapshot. Preview again.' };
        }
        let validationBefore: ValidationResult;
        let validationAfter: ValidationResult;
        try {
            validationBefore = await this.backendService.validateState({ state: current, level: 'standard' });
            validationAfter = await this.backendService.validateState({ state: candidate, level: 'standard' });
        } catch (error) {
            return { ok: false, message: `Could not validate the finding fix: ${errorMessage(error)}` };
        }
        const introduced = introducedErrors(validationBefore, validationAfter);
        if (introduced.length > 0) {
            return {
                ok: false,
                message: `The finding fix no longer validates: ${boundText(introduced[0].message, 300)}`,
                data: {
                    proposalId: proposal.id,
                    scope: proposal.scope,
                    findings: introduced.slice(0, MAX_NEW_ERRORS).map((issue) => toFindingSnapshotFromCandidate(validationCandidate(issue)))
                }
            };
        }

        const applied = await this.applyScopedProposal(proposal.scope, proposal.id);
        if (!applied.ok) {
            return applied;
        }
        const warnings = [
            ...(applied.warnings ?? []),
            ...(proposal.provenance?.matchedIssue === undefined
                ? ['The finding did not match the current validation result when previewed; review the applied change.']
                : [])
        ];
        return {
            ok: true,
            ...(applied.message !== undefined ? { message: applied.message } : {}),
            data: {
                proposalId: proposal.id,
                scope: proposal.scope,
                finding: proposal.finding,
                provenance: proposal.provenance
            },
            changeSet: findingFixChangeSet(proposal),
            ...(applied.undoToken !== undefined ? { undoToken: applied.undoToken } : {}),
            warnings,
            nextActions: applied.nextActions
        };
    }

    /** Build a minimal candidate edit for the resolved scope. */
    protected buildFindingFix(scope: OpenMCChangeScope, finding: FindingReference, state: OpenMCState): FindingFixBuildResult {
        switch (scope) {
            case 'materials':
                return this.buildMaterialsFix(finding, state);
            case 'tallies':
                return this.buildTalliesFix(finding, state);
            case 'settings':
                return this.buildSettingsFix(finding, state);
            case 'sources':
                return this.buildSourcesFix(finding, state);
            case 'geometry':
                return this.buildGeometryFix(finding, state);
            case 'dagmc':
                return this.buildDagmcFix(finding, state);
            case 'project':
                return this.buildProjectFix(finding, state);
        }
    }

    /** Add placeholder materials for the missing DAGMC material names named by a finding. */
    protected buildMaterialsFix(finding: FindingReference, state: OpenMCState): FindingFixBuildResult {
        const match = /(?:missing openmc materials|requires \d+ material\(s\))\s*:\s*(.+)$/i.exec(finding.message ?? '');
        if (!match) {
            return {
                ok: false,
                message:
                    'No deterministic material edit is available for this finding. Preview a material change with the exact additions or updates in nuke.openmc.previewMaterialChange.'
            };
        }
        const existing = new Set(state.materials.map((material) => material.name.trim().toLowerCase()));
        const names: string[] = [];
        for (const part of match[1].split(',')) {
            const name = part.trim();
            if (
                name.length === 0 ||
                existing.has(name.toLowerCase()) ||
                names.some((known) => known.toLowerCase() === name.toLowerCase())
            ) {
                continue;
            }
            names.push(name);
        }
        if (names.length === 0) {
            return { ok: false, message: 'The finding does not name any missing material in the current project.' };
        }
        const actions: OpenMCMaterialAction[] = names.map((name) => ({
            action: 'add',
            material: {
                name,
                density: 1,
                densityUnit: 'g/cm3',
                nuclides: [],
                thermalScattering: []
            }
        }));
        const preview = previewMaterialActions(state.materials, actions, this.stateManager.getNextMaterialId());
        return {
            ok: true,
            before: state.materials,
            after: preview.after,
            changes: preview.changes,
            warnings: [
                'Added placeholder materials with density 1 g/cm3 and no nuclides; set their composition and density before running.'
            ]
        };
    }

    /** Drop unsupported random-ray scores from the affected tallies. */
    protected buildTalliesFix(finding: FindingReference, state: OpenMCState): FindingFixBuildResult {
        const message = finding.message ?? '';
        if (/filters not supported in random ray mode/i.test(message)) {
            return {
                ok: false,
                message:
                    'Random-ray filter findings are not safely fixable here: tally filters are preserved by the tally authoring path. Remove the unsupported filters in the Tally Configurator.'
            };
        }
        if (!/scores not supported in random ray mode/i.test(message)) {
            return {
                ok: false,
                message:
                    'No deterministic tally edit is available for this finding. Preview a tally change with the exact update in nuke.openmc.previewTallyChange.'
            };
        }
        const actions: OpenMCTallyAction[] = [];
        for (const tally of state.tallies) {
            const unsupported = tally.scores.filter((score) => !RANDOM_RAY_SCORES.has(score));
            if (unsupported.length === 0) {
                continue;
            }
            const scores = tally.scores.filter((score) => RANDOM_RAY_SCORES.has(score));
            if (scores.length === 0) {
                return {
                    ok: false,
                    message: `Tally ${tally.id} would lose every score; remove or replace it in the Tally Configurator instead.`
                };
            }
            actions.push({ action: 'update', tallyId: tally.id, updates: { scores } });
        }
        if (actions.length === 0) {
            return { ok: false, message: 'The finding no longer matches any tally score in the current project.' };
        }
        const preview = previewTallyActions(state.tallies, actions);
        return { ok: true, before: state.tallies, after: preview.after, changes: preview.changes };
    }

    /** Apply a deterministic settings fix for an IFP cross-field finding. */
    protected buildSettingsFix(finding: FindingReference, state: OpenMCState): FindingFixBuildResult {
        const message = finding.message ?? '';
        const settings = state.settings;
        let edits: OpenMCSettingsEdit[];
        if (/ifp generations.*exceed.*inactive batches/i.test(message)) {
            const ifp = settings.kinetics?.ifpNGenerations;
            const inactive = (settings.run as unknown as { inactive?: number }).inactive;
            if (typeof ifp !== 'number' || typeof inactive !== 'number') {
                return { ok: false, message: 'The current settings do not expose the IFP/inactive values named by this finding.' };
            }
            if (inactive < 1) {
                return {
                    ok: false,
                    message: 'run.inactive is 0, so no positive IFP generation count can satisfy the setting. Raise inactive batches first.'
                };
            }
            const target = Math.max(1, Math.floor(inactive));
            if (ifp <= target) {
                return { ok: false, message: 'The IFP generations already fit the inactive batches; the finding no longer applies.' };
            }
            edits = [{ path: 'kinetics.ifpNGenerations', value: target }];
        } else if (/ifp kinetics requires eigenvalue/i.test(message)) {
            if (settings.kinetics?.enabled !== true) {
                return { ok: false, message: 'IFP kinetics is already disabled; the finding no longer applies.' };
            }
            edits = [{ path: 'kinetics.enabled', value: false }];
        } else {
            return {
                ok: false,
                message:
                    'No deterministic settings edit is available for this finding. Preview the setting change explicitly with nuke.openmc.previewSettings.'
            };
        }
        const changes = settingsChanges(settings, edits, { tallies: state.tallies, requireKineticsTallies: false });
        const after = applySettingsChanges(settings, edits);
        return { ok: true, before: settings, after, changes };
    }

    /** Sort an unordered discrete source distribution named by a finding path. */
    protected buildSourcesFix(finding: FindingReference, state: OpenMCState): FindingFixBuildResult {
        if (state.settings.run.mode !== 'fixed source') {
            return { ok: false, message: 'Source findings only apply to a fixed-source run mode.' };
        }
        const pathMatch = /^settings\.sources\.(\d+)(?:\.|$)/.exec(finding.path ?? '');
        if (!pathMatch) {
            return {
                ok: false,
                message:
                    'Source finding fixes need a settings.sources.<index> path. Run summarizeSources and preview the source change explicitly.'
            };
        }
        const index = Number.parseInt(pathMatch[1], 10);
        const sources = state.settings.sources ?? [];
        const source = sources[index];
        if (!source || ((source as { type?: string }).type !== undefined && (source as { type?: string }).type !== 'independent')) {
            return { ok: false, message: `Source ${index} is not an editable independent source.` };
        }
        const independent = source as OpenMCIndependentSource;
        const message = finding.message ?? '';
        const scope =
            finding.path?.includes('.time') || /time values are not ordered/i.test(message)
                ? 'time'
                : finding.path?.includes('.energy') || /energy values are not ordered/i.test(message)
                  ? 'energy'
                  : undefined;
        if (scope === undefined) {
            return { ok: false, message: 'Only unordered discrete energy or time values have a deterministic source fix.' };
        }
        if (!/values are not ordered/i.test(message)) {
            return {
                ok: false,
                message:
                    'No deterministic source edit is available for this finding. Preview the source change explicitly with nuke.openmc.previewSourceChange.'
            };
        }
        const distribution = scope === 'energy' ? independent.energy : independent.time;
        if (!isRecord(distribution) || distribution.type !== 'discrete' || !Array.isArray(distribution.energies)) {
            return { ok: false, message: `Source ${index} ${scope} is not a discrete distribution with sampled values.` };
        }
        const discrete = distribution as OpenMCDiscreteUnivariate;
        const order = discrete.energies
            .map((value, originalIndex) => ({ value, originalIndex }))
            .sort((left, right) => left.value - right.value);
        const sorted = order.map((entry) => entry.value);
        if (sorted.every((value, position) => value === discrete.energies[position])) {
            return { ok: false, message: `Source ${index} ${scope} values are already ordered; the finding no longer applies.` };
        }
        const afterSources = clone(sources);
        const afterSource = afterSources[index] as OpenMCIndependentSource;
        const afterDistribution: OpenMCDiscreteUnivariate = {
            ...discrete,
            energies: sorted,
            ...(Array.isArray(discrete.probabilities)
                ? { probabilities: order.map((entry) => discrete.probabilities![entry.originalIndex]) }
                : {})
        };
        if (scope === 'energy') {
            afterSource.energy = afterDistribution;
        } else {
            afterSource.time = afterDistribution;
        }
        const basePath = `settings.sources.${index}.${scope}`;
        const changes: NukeChange[] = [
            {
                path: `${basePath}.energies`,
                label: `Source ${index} ${scope} values`,
                kind: 'update',
                before: [...discrete.energies],
                after: sorted
            }
        ];
        if (Array.isArray(discrete.probabilities)) {
            changes.push({
                path: `${basePath}.probabilities`,
                label: `Source ${index} ${scope} probabilities`,
                kind: 'update',
                before: [...discrete.probabilities],
                after: order.map((entry) => discrete.probabilities![entry.originalIndex])
            });
        }
        return { ok: true, before: sources, after: afterSources, changes };
    }

    /** Clear one invalid optional cell field named by a geometry finding. */
    protected buildGeometryFix(finding: FindingReference, state: OpenMCState): FindingFixBuildResult {
        const message = finding.message ?? '';
        if (/root universe is set to #\d+/i.test(message)) {
            const before = state.geometry.rootUniverseId;
            if (before === 0) {
                return { ok: false, message: 'The root universe is already 0; the finding no longer applies.' };
            }
            const after = clone(state.geometry);
            after.rootUniverseId = 0;
            return {
                ok: true,
                before: state.geometry,
                after,
                changes: [{ path: 'geometry.rootUniverseId', label: 'Root universe', kind: 'update', before, after: 0 }]
            };
        }
        const cellId = findingCellId(finding);
        if (cellId === undefined) {
            return { ok: false, message: 'This geometry finding does not name a specific cell.' };
        }
        const cell = state.geometry.cells.find((candidate) => candidate.id === cellId);
        if (!cell) {
            return { ok: false, message: `Cell ${cellId} is not in the current geometry.` };
        }
        let updates: Record<string, unknown> | undefined;
        if (/volume must be a positive number/i.test(message)) {
            updates = { volume: undefined };
        } else if (/rotation must be three finite angles/i.test(message)) {
            updates = { rotation: undefined };
        } else if (/translation must be three finite values/i.test(message)) {
            updates = { translation: undefined };
        } else if (/density override must be a positive number/i.test(message)) {
            updates = { density: undefined };
        } else if (/is void but still carries a fill id/i.test(message)) {
            updates = { fillId: undefined };
        }
        if (!updates) {
            return {
                ok: false,
                message:
                    'No deterministic geometry edit is available for this finding. Preview the exact CSG change in the Geometry tab or with nuke.openmc.previewGeometryChange.'
            };
        }
        const invalid =
            'volume' in updates
                ? cell.volume !== undefined && !(cell.volume > 0)
                : 'rotation' in updates
                  ? cell.rotation !== undefined
                  : 'translation' in updates
                    ? cell.translation !== undefined
                    : 'density' in updates
                      ? cell.density !== undefined && !(cell.density > 0)
                      : cell.fillType === 'void' && cell.fillId !== undefined;
        if (!invalid) {
            return { ok: false, message: `Cell ${cellId} no longer has the invalid value named by the finding.` };
        }
        const action: GeometryAction = { action: 'update', kind: 'cell', id: cellId, updates };
        const preview = applyGeometryActions(state.geometry, [action]);
        if (!preview.ok) {
            return { ok: false, message: preview.message };
        }
        return { ok: true, before: state.geometry, after: preview.geometry, changes: preview.changes };
    }

    /** Assign a named material to a DAGMC volume or enable id resolution flags. */
    protected buildDagmcFix(finding: FindingReference, state: OpenMCState): FindingFixBuildResult {
        const info = state.settings.dagmcInfo;
        if (!info || !state.settings.dagmcFile) {
            return { ok: false, message: 'The active project has no loaded DAGMC model.' };
        }
        const message = finding.message ?? '';
        let action: OpenMCDagmcAction;
        if (/geometry id conflict/i.test(message)) {
            if (info.autoGeomIds === true) {
                return { ok: false, message: 'Automatic geometry id resolution is already enabled; the finding no longer applies.' };
            }
            action = { action: 'setFlags', autoGeomIds: true };
        } else if (/material id conflict/i.test(message)) {
            if (info.autoMatIds === true) {
                return { ok: false, message: 'Automatic material id resolution is already enabled; the finding no longer applies.' };
            }
            action = { action: 'setFlags', autoMatIds: true };
        } else {
            if (!/material/i.test(message) || !/(missing|unassigned|not assigned|has no material|does not exist|assign)/i.test(message)) {
                return {
                    ok: false,
                    message:
                        'Only a missing DAGMC volume material or an id-conflict finding has a deterministic DAGMC edit. Preview the assignment explicitly with nuke.openmc.previewDagmcChange.'
                };
            }
            const volumeId = dagmcVolumeId(finding);
            if (volumeId === undefined) {
                return { ok: false, message: 'This DAGMC finding does not name a specific volume.' };
            }
            const named = materialsNamedIn(finding, state.materials);
            if (named.length !== 1) {
                return {
                    ok: false,
                    message:
                        named.length === 0
                            ? `The finding does not name an existing project material for volume ${volumeId}; DAGMC assignments are never guessed.`
                            : `The finding names more than one project material for volume ${volumeId}; choose the assignment explicitly.`
                };
            }
            action = { action: 'assign', volumeId, material: named[0].name };
        }
        const preview = buildDagmcPreview(state.materials, info, [action]);
        if (!preview.ok) {
            return { ok: false, message: preview.message };
        }
        return { ok: true, before: preview.before, after: preview.after, changes: preview.changes };
    }

    /** Restore an empty project name from the saved project file name. */
    protected buildProjectFix(finding: FindingReference, state: OpenMCState): FindingFixBuildResult {
        const field = /^metadata\.([A-Za-z]+)$/.exec(finding.path ?? '')?.[1];
        if (field !== 'name') {
            return {
                ok: false,
                message:
                    'Only an empty project name has a deterministic metadata fix. Preview description or author edits explicitly with nuke.openmc.previewProjectMetadata.'
            };
        }
        if (!/name/i.test(finding.message ?? '') || (state.metadata.name ?? '').trim().length > 0) {
            return { ok: false, message: 'The project name is not empty; the finding no longer applies.' };
        }
        const projectPath = this.stateManager.projectPath;
        if (!projectPath) {
            return { ok: false, message: 'Save the project first so a file-derived project name can be restored.' };
        }
        const name = path.basename(projectPath, path.extname(projectPath)).trim();
        if (name.length === 0) {
            return { ok: false, message: 'The saved project file has no usable name to restore.' };
        }
        return {
            ok: true,
            before: state.metadata,
            after: { ...state.metadata, name },
            changes: [{ path: 'metadata.name', label: 'Project name', kind: 'update', before: state.metadata.name, after: name }]
        };
    }

    /** Delegate to the owning scoped apply so stale checks and undo stay identical. */
    protected async applyScopedProposal(scope: OpenMCChangeScope, proposalId: string): Promise<NukeCapabilityResult> {
        const input = { proposalId };
        switch (scope) {
            case 'settings':
                return this.coreCapabilities.applySettings(input);
            case 'materials':
                return this.materialCapabilities.applyMaterialChange(input);
            case 'tallies':
                return this.tallyCapabilities.applyTallyChange(input);
            case 'project':
                return this.projectCapabilities.applyProjectMetadata(input);
            case 'dagmc':
                return this.dagmcCapabilities.applyDagmcChange(input);
            case 'geometry':
                return this.geometryCapabilities.applyGeometryChange(input);
            case 'sources':
                return this.sourceCapabilities.applySourceChange(input);
        }
    }
}

/** Convert a candidate to the bounded finding snapshot shape. */
function toFindingSnapshotFromCandidate(candidate: FindingCandidate): OpenMCFindingSnapshot {
    return toFindingSnapshot({
        ...(candidate.code !== undefined ? { code: candidate.code } : {}),
        ...(candidate.severity !== undefined ? { severity: candidate.severity } : {}),
        category: candidate.category ?? 'general',
        message: candidate.message,
        ...(candidate.path !== undefined ? { path: candidate.path } : {}),
        ...(candidate.suggestion !== undefined ? { suggestion: candidate.suggestion } : {})
    });
}

/** Build the change set returned by the finding-fix preview and apply. */
function findingFixChangeSet(proposal: Pick<OpenMCChangeProposal, 'id' | 'summary' | 'changes'>, applyCapability?: string): NukeChangeSet {
    return {
        id: proposal.id,
        title: FINDING_FIX_TITLE,
        summary: proposal.summary,
        changes: proposal.changes,
        ...(applyCapability ? { applyCapability } : {})
    };
}

/** Default summary for a derived finding fix. */
function defaultFindingFixSummary(finding: FindingReference, changes: readonly NukeChange[], scope: OpenMCChangeScope): string {
    const label = finding.code ?? finding.category ?? SCOPE_LABELS[scope];
    return changes.length === 1
        ? `Fix ${label}: one ${SCOPE_LABELS[scope]} change.`
        : `Fix ${label}: ${changes.length} ${SCOPE_LABELS[scope]} changes.`;
}
