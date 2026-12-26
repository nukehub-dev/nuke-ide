// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

/**
 * Pure helpers for standard nbformat cell tags stored under `metadata.tags`.
 * The Theia vscode.ipynb serializer wraps raw nbformat cell metadata in an
 * outer cell metadata record, so both shapes are supported without touching
 * unrelated metadata fields. Display limits are intentionally separate from
 * stored metadata: reads used for rendering/outline chips may cap display
 * length/count, while editing preserves every existing tag and explicitly
 * rejects unsupported input instead of truncating.
 */

/** Display-only bounds for cell-card chips and outline tags. */
export const NOTEBOOK_CELL_TAG_LIMITS = {
    maxTags: 20,
    maxTagLength: 48
} as const;

export interface ParsedCellTagsResult {
    readonly ok: boolean;
    readonly tags?: readonly string[];
    readonly message?: string;
}

export interface FormattedCellTagsResult {
    readonly ok: boolean;
    readonly value?: string;
    readonly message?: string;
}

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Bound tag strings for display only; never use this when saving metadata. */
export function normalizeCellTags(value: unknown): string[] {
    const raw: unknown[] = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
    const seen = new Set<string>();
    const tags: string[] = [];
    for (const entry of raw) {
        if (typeof entry !== 'string') {
            continue;
        }
        const cleaned = entry
            .replace(/[\u0000-\u001f\u007f]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, NOTEBOOK_CELL_TAG_LIMITS.maxTagLength);
        if (!cleaned || seen.has(cleaned)) {
            continue;
        }
        seen.add(cleaned);
        tags.push(cleaned);
        if (tags.length >= NOTEBOOK_CELL_TAG_LIMITS.maxTags) {
            break;
        }
    }
    return tags;
}

function tagContainer(metadata: unknown): Record<string, unknown> | undefined {
    if (!isPlainObject(metadata)) {
        return undefined;
    }
    if (isPlainObject(metadata.metadata)) {
        return metadata.metadata;
    }
    return metadata;
}

/** Read display-bounded tags for cards and outline filtering. */
export function readCellTagsFromMetadata(metadata: unknown): string[] {
    const container = tagContainer(metadata);
    if (!container) {
        return [];
    }
    return normalizeCellTags(container.tags);
}

/**
 * Parse user-entered comma-separated tags without truncating or silently
 * dropping values. Unsupported characters/duplicates fail explicitly.
 */
export function parseCellTagsInput(input: string): ParsedCellTagsResult {
    if (typeof input !== 'string') {
        return { ok: false, message: 'Cell tags must be entered as comma-separated text.' };
    }
    const tags: string[] = [];
    const seen = new Set<string>();
    for (const rawToken of input.split(',')) {
        const token = rawToken.trim();
        if (!token) {
            continue;
        }
        if (CONTROL_CHARACTER_PATTERN.test(token)) {
            return { ok: false, message: 'Cell tags cannot contain control characters or line breaks.' };
        }
        if (seen.has(token)) {
            return { ok: false, message: `The tag '${token}' is listed more than once.` };
        }
        seen.add(token);
        tags.push(token);
    }
    return { ok: true, tags };
}

/**
 * Read the exact stored tags for the edit prompt. Existing tags beyond display
 * bounds are preserved; only structurally uneditable tag arrays are refused.
 */
export function formatCellTagsForEdit(metadata: unknown): FormattedCellTagsResult {
    const container = tagContainer(metadata);
    if (!container || container.tags === undefined) {
        return { ok: true, value: '' };
    }
    if (!Array.isArray(container.tags)) {
        return {
            ok: false,
            message: 'Existing cell tags metadata is not a string list; edit the notebook JSON directly.'
        };
    }
    const tags: string[] = [];
    const seen = new Set<string>();
    for (const entry of container.tags) {
        if (typeof entry !== 'string') {
            return {
                ok: false,
                message: 'Existing cell tags contain unsupported non-string values; edit the notebook JSON directly.'
            };
        }
        if (!entry || entry.trim() !== entry || entry.includes(',') || CONTROL_CHARACTER_PATTERN.test(entry)) {
            return {
                ok: false,
                message: 'Existing cell tags cannot be round-tripped safely in the comma editor; edit the notebook JSON directly.'
            };
        }
        if (seen.has(entry)) {
            return {
                ok: false,
                message: 'Existing cell tags contain duplicates that cannot be edited safely here; edit the notebook JSON directly.'
            };
        }
        seen.add(entry);
        tags.push(entry);
    }
    return { ok: true, value: tags.join(', ') };
}

/**
 * Store validated tags exactly as provided, preserving all existing count and
 * length values rather than applying display bounds. Callers validate edits
 * through {@link parseCellTagsInput} and report failures before calling this.
 */
export function updateCellMetadataTags(metadata: unknown, tags: readonly string[]): Record<string, unknown> {
    const stored = tags.slice();
    if (!isPlainObject(metadata)) {
        return stored.length > 0 ? { metadata: { tags: stored } } : {};
    }
    if (isPlainObject(metadata.metadata)) {
        const nested = { ...metadata.metadata };
        if (stored.length > 0) {
            nested.tags = stored;
        } else {
            delete nested.tags;
        }
        return { ...metadata, metadata: nested };
    }
    const next = { ...metadata };
    if (stored.length > 0) {
        next.tags = stored;
    } else {
        delete next.tags;
    }
    return next;
}
