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
 * Nuke Context Variable
 *
 * Resolves `#nukeContext` to a compact Markdown snapshot of the active domain
 * surface, document, tab, path, selection, run state, validation summary,
 * legacy active paths, and workspace roots. The snapshot is intentionally small
 * and sanitized so it can stay attached to every chat request without
 * duplicating the capability summaries.
 *
 * @module nuke-ai/browser/context
 */

import { inject, injectable } from '@theia/core/shared/inversify';
import { ILogger } from '@theia/core/lib/common/logger';
import * as path from 'path';
import {
    AIVariable,
    AIVariableContext,
    AIVariableContribution,
    AIVariableResolutionRequest,
    AIVariableResolver,
    AIVariableService,
    ResolvedAIVariable
} from '@theia/ai-core/lib/common/variable-service';
import {
    NUKE_CONTEXT_MAX_SELECTION,
    NukeCapabilityContext,
    NukeCapabilityContextService,
    NukeContextActiveDocument,
    NukeContextActiveTab,
    NukeContextSelection,
    NukeContextValidationSummary
} from 'nuke-core/lib/common/nuke-capability-protocol';
import { isWithinWorkspace } from 'nuke-core/lib/browser/capabilities/nuke-capability-registry';

/** The chat variable that exposes the active NukeIDE context. */
export const NUKE_CONTEXT_VARIABLE: AIVariable = {
    id: 'nuke.context',
    name: 'nukeContext',
    description: 'Active NukeIDE domain surface, document, tab, selection, run state, and workspace roots.',
    isContextVariable: true
};

/** Value returned when the context service cannot provide a snapshot. */
export const CONTEXT_UNAVAILABLE = 'context unavailable';

/** Maximum rendered size of the `#nukeContext` block, in bytes. */
export const NUKE_CONTEXT_FORMAT_MAX_BYTES = 8 * 1024;

/** Maximum number of metadata entries rendered for one selection entry. */
const MAX_RENDERED_METADATA = 3;

/** Maximum rendered length of one selection line. */
const MAX_SELECTION_LINE_LENGTH = 240;

/** Accepted run states, mirrored from the context protocol for defensive rendering. */
const RUN_STATES: readonly string[] = ['idle', 'running', 'succeeded', 'failed', 'cancelled'];

/** Register and resolve the `#nukeContext` chat variable. */
@injectable()
export class NukeContextVariableContribution implements AIVariableContribution, AIVariableResolver {
    constructor(
        @inject(NukeCapabilityContextService) protected readonly contextService: NukeCapabilityContextService,
        @inject(ILogger) protected readonly logger: ILogger
    ) {}

    registerVariables(service: AIVariableService): void {
        service.registerVariable(NUKE_CONTEXT_VARIABLE);
        service.registerResolver(NUKE_CONTEXT_VARIABLE, this);
    }

    canResolve(request: AIVariableResolutionRequest): number {
        return request.variable.id === NUKE_CONTEXT_VARIABLE.id ? 100 : 0;
    }

    async resolve(request: AIVariableResolutionRequest, _context: AIVariableContext): Promise<ResolvedAIVariable | undefined> {
        try {
            const context = await this.contextService.getContext();
            return { variable: request.variable, value: formatNukeContext(context) };
        } catch (error) {
            this.logger.error('[NukeAi] Failed to resolve #nukeContext:', error);
            return { variable: request.variable, value: CONTEXT_UNAVAILABLE };
        }
    }
}

/** Render the exact compact Markdown block used for `#nukeContext`. */
export function formatNukeContext(context: NukeCapabilityContext): string {
    const roots = Array.isArray(context.workspaceRoots) ? context.workspaceRoots : [];
    const rootLines = roots.length > 0 ? roots.map((root) => `- ${sanitizeContextValue(root)}`) : ['- none'];
    const festimPath = scopedPath(context.activeFestimCase, roots);
    const festimCase = context.hasFestimCase ? (context.activeFestimCase ? festimPath : 'unsaved project') : 'none';
    const selection = formatSelection(context.selection, roots);
    const lines = [
        `Active extension: ${sanitizeContextValue(context.activeExtension)}`,
        `Active document: ${formatActiveDocument(context.activeDocument, roots)}`,
        `Active tab: ${formatActiveTab(context.activeTab)}`,
        `Active path: ${scopedPath(context.activePath, roots)}`,
        `Active CAD document: ${scopedPath(context.activeCadDocument, roots)}`,
        `Active OpenMC project: ${scopedPath(context.activeOpenmcProject, roots)}`,
        `Active FESTIM case: ${festimCase}`,
        `Active dataset: ${scopedPath(context.activeDataset, roots)}`,
        `Run state: ${formatRunState(context.runState)}`,
        `Validation: ${formatValidationSummary(context.validationSummary)}`,
        ...selection,
        'Workspace roots:',
        ...rootLines
    ];
    const block = lines.join('\n');
    if (byteLength(block) <= NUKE_CONTEXT_FORMAT_MAX_BYTES) {
        return block;
    }
    const marker = '\n[truncated]';
    return `${truncateToBytes(block, NUKE_CONTEXT_FORMAT_MAX_BYTES - byteLength(marker))}${marker}`;
}

/** Render the active document line. */
function formatActiveDocument(document: NukeContextActiveDocument | undefined, roots: readonly string[]): string {
    if (!document || typeof document !== 'object') {
        return 'none';
    }
    const kind = sanitizeContextValue(document.kind);
    const documentPath = scopedPath(document.path, roots);
    const dirty = document.dirty === true ? ' (unsaved)' : '';
    return `${kind}: ${documentPath}${dirty}`;
}

/** Render the active tab line. */
function formatActiveTab(tab: NukeContextActiveTab | undefined): string {
    if (!tab || typeof tab !== 'object') {
        return 'none';
    }
    const id = sanitizeContextValue(tab.id);
    if (id === 'none') {
        return 'none';
    }
    const label = tab.label === undefined ? 'none' : sanitizeContextValue(tab.label);
    return label === 'none' ? `[${id}]` : `${label} [${id}]`;
}

/** Render the run state line; an unknown state falls back to `none`. */
function formatRunState(value: NukeCapabilityContext['runState']): string {
    return typeof value === 'string' && RUN_STATES.includes(value) ? value : 'none';
}

/** Render the validation counts and optional verdict. */
function formatValidationSummary(summary: NukeContextValidationSummary | undefined): string {
    if (!summary || typeof summary !== 'object') {
        return 'none';
    }
    const errors = typeof summary.errors === 'number' && Number.isFinite(summary.errors) ? Math.max(0, Math.floor(summary.errors)) : 0;
    const warnings =
        typeof summary.warnings === 'number' && Number.isFinite(summary.warnings) ? Math.max(0, Math.floor(summary.warnings)) : 0;
    const verdict = summary.valid === true ? ', valid' : summary.valid === false ? ', invalid' : '';
    return `${errors} ${errors === 1 ? 'error' : 'errors'}, ${warnings} ${warnings === 1 ? 'warning' : 'warnings'}${verdict}`;
}

/** Render the selection header and one bounded line per entry. */
function formatSelection(selection: readonly NukeContextSelection[] | undefined, roots: readonly string[]): string[] {
    if (!Array.isArray(selection) || selection.length === 0) {
        return ['Selection: none'];
    }
    const entries = selection
        .filter((entry) => entry !== null && typeof entry === 'object')
        .slice(0, NUKE_CONTEXT_MAX_SELECTION)
        .map((entry) => formatSelectionEntry(entry, roots))
        .filter((line) => line.length > 0);
    if (entries.length === 0) {
        return ['Selection: none'];
    }
    const header = `Selection: ${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}`;
    return [header, ...entries];
}

/** Render one selection entry without leaking an out-of-workspace path. */
function formatSelectionEntry(entry: NukeContextSelection, roots: readonly string[]): string {
    const kind = sanitizeContextValue(entry.kind);
    if (kind === 'none') {
        return '';
    }
    const rawId = entry.id;
    const id = typeof rawId === 'number' && Number.isFinite(rawId) ? String(rawId) : sanitizeContextValue(rawId);
    if (id === 'none') {
        return '';
    }
    const label = entry.label === undefined ? 'none' : sanitizeContextValue(entry.label);
    const metadata = formatMetadata(entry.metadata, roots);
    const line = `- ${kind} ${id}: ${label}${metadata ? ` (${metadata})` : ''}`;
    return line.length > MAX_SELECTION_LINE_LENGTH ? `${line.slice(0, MAX_SELECTION_LINE_LENGTH - 3)}...` : line;
}

/** Render a bounded, sorted selection metadata bag. */
function formatMetadata(metadata: NukeContextSelection['metadata'], roots: readonly string[]): string {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
        return '';
    }
    try {
        return Object.keys(metadata)
            .sort()
            .slice(0, MAX_RENDERED_METADATA)
            .map((key) => {
                const value = metadata[key];
                if (typeof value === 'string') {
                    return `${sanitizeContextValue(key)}=${scopedPath(value, roots)}`;
                }
                return `${sanitizeContextValue(key)}=${String(value)}`;
            })
            .join(', ');
    } catch {
        return '';
    }
}

/** Never expose an absolute path that lies outside every workspace root. */
function scopedPath(value: string | undefined, roots: readonly string[]): string {
    if (!value) {
        return 'none';
    }
    if (path.isAbsolute(value) && !isWithinWorkspace(value, roots)) {
        return 'none';
    }
    return sanitizeContextValue(value);
}

/** Strip control characters, code ticks, and excessive length from prompt text. */
function sanitizeContextValue(value: unknown): string {
    if (typeof value !== 'string') {
        return 'none';
    }
    const sanitized = value
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/`/g, "'")
        .trim();
    return sanitized.length > 512 ? `${sanitized.slice(0, 509)}...` : sanitized || 'none';
}

/** UTF-8 byte length of a string. */
function byteLength(value: string): number {
    return new TextEncoder().encode(value).length;
}

/** Truncate on a character boundary so the UTF-8 result fits `maxBytes`. */
function truncateToBytes(value: string, maxBytes: number): string {
    if (maxBytes <= 0) {
        return '';
    }
    if (byteLength(value) <= maxBytes) {
        return value;
    }
    let low = 0;
    let high = value.length;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (byteLength(value.slice(0, middle)) <= maxBytes) {
            low = middle;
        } else {
            high = middle - 1;
        }
    }
    return value.slice(0, low);
}
