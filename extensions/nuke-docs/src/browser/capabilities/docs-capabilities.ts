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
 * Read-only documentation capabilities.
 *
 * `nuke.docs.search` and `nuke.docs.read` expose the in-IDE documentation to
 * capability consumers through the docs backend's bounded `/docs-api/ai/*`
 * routes. They never write, open a web view, run a command, or call a model.
 *
 * @module nuke-docs/browser/capabilities
 */

import type {
    NukeCapability,
    NukeCapabilityContribution,
    NukeCapabilityRegistry,
    NukeCapabilityResult,
    NukeJsonSchema
} from 'nuke-core/lib/common/nuke-capability-protocol';
import { deriveAnnotations } from 'nuke-core/lib/browser/capabilities/nuke-capability-registry';
import { docsApiUrl } from '../docs-api';
import { isValidDocPath } from '../docs-links';

/** Capability id for ranked documentation search. */
export const DOCS_SEARCH_CAPABILITY_ID = 'nuke.docs.search';

/** Capability id for bounded documentation reads. */
export const DOCS_READ_CAPABILITY_ID = 'nuke.docs.read';

/** Maximum search query length accepted by the capability and the backend. */
export const DOCS_SEARCH_MAX_QUERY = 200;

/** Default number of search results. */
export const DOCS_SEARCH_DEFAULT_LIMIT = 10;

/** Maximum number of search results. */
export const DOCS_SEARCH_MAX_LIMIT = 20;

/** Maximum snippet length returned to a caller. */
export const DOCS_SEARCH_MAX_SNIPPET = 240;

/** Maximum document path length. */
export const DOCS_READ_MAX_PATH = 512;

/** Maximum section selector length. */
export const DOCS_READ_MAX_SECTION = 200;

/** Maximum Markdown bytes returned by one read. */
export const DOCS_READ_MAX_BYTES = 16 * 1024;

/** Maximum headings returned by one read. */
export const DOCS_READ_MAX_HEADINGS = 200;

const DOCS_TAGS = ['docs', 'help', 'learning'] as const;
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/g;
const HAS_CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/;
const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const DOMAIN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]*$/;
const SKIPPED_SEGMENTS = new Set(['agents.md', '.vitepress', 'public']);

/** Minimal response surface used by the capabilities, so tests can supply a fake fetch. */
export interface DocsFetchResponse {
    readonly ok: boolean;
    readonly status: number;
    json(): Promise<unknown>;
}

/** Fetch function used by the docs capabilities. */
export type DocsFetcher = (url: string) => Promise<DocsFetchResponse>;

/** Build a docs API URL without an origin-rooted path. */
export type DocsApiUrlBuilder = (path: string, query?: Readonly<Record<string, string>>) => string;

/** Optional seams for tests and hosts. */
export interface DocsCapabilityContributionOptions {
    readonly fetcher?: DocsFetcher;
    readonly apiUrl?: DocsApiUrlBuilder;
}

interface DocsSearchResult {
    readonly title: string;
    readonly path: string;
    readonly snippet: string;
    readonly score: number;
}

interface DocsHeading {
    readonly text: string;
    readonly slug: string;
    readonly level: number;
}

const SEARCH_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        query: {
            type: 'string',
            description: 'Words to find in page titles, headings, and body text.',
            maxLength: DOCS_SEARCH_MAX_QUERY
        },
        domain: {
            type: 'string',
            description: 'Optional docs domain such as product, festim-studio, openmc-studio, nuke-cad, or nuke-visualizer.'
        },
        limit: {
            type: 'integer',
            description: 'Maximum results to return.',
            minimum: 1,
            maximum: DOCS_SEARCH_MAX_LIMIT,
            default: DOCS_SEARCH_DEFAULT_LIMIT
        }
    },
    required: ['query'],
    additionalProperties: false
};

const SEARCH_OUTPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        query: { type: 'string' },
        domain: { type: 'string' },
        limit: { type: 'integer' },
        results: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    title: { type: 'string' },
                    path: { type: 'string' },
                    snippet: { type: 'string' },
                    score: { type: 'number' }
                },
                required: ['title', 'path', 'snippet', 'score'],
                additionalProperties: false
            }
        }
    },
    required: ['query', 'limit', 'results'],
    additionalProperties: false
};

const READ_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        path: {
            type: 'string',
            description: 'Docs route ending in .md, usually a path returned by nuke.docs.search.',
            maxLength: DOCS_READ_MAX_PATH
        },
        section: {
            type: 'string',
            description: 'Optional heading text or slug. Omit to read the whole page.',
            maxLength: DOCS_READ_MAX_SECTION
        }
    },
    required: ['path'],
    additionalProperties: false
};

const HEADING_SCHEMA = {
    type: 'object',
    properties: {
        text: { type: 'string' },
        slug: { type: 'string' },
        level: { type: 'integer' }
    },
    required: ['text', 'slug', 'level'],
    additionalProperties: false
} as const;

const READ_OUTPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        title: { type: 'string' },
        path: { type: 'string' },
        headings: {
            type: 'array',
            items: HEADING_SCHEMA
        },
        content: { type: 'string' },
        truncated: { type: 'boolean' },
        section: HEADING_SCHEMA,
        warnings: {
            type: 'array',
            items: { type: 'string' }
        }
    },
    required: ['title', 'path', 'headings', 'content', 'truncated'],
    additionalProperties: false
};

/**
 * Register the neutral, read-only docs search/read capabilities.
 */
export class DocsCapabilityContribution implements NukeCapabilityContribution {
    protected readonly fetcher: DocsFetcher;
    protected readonly apiUrl: DocsApiUrlBuilder;

    constructor(options: DocsCapabilityContributionOptions = {}) {
        this.fetcher = options.fetcher ?? ((url) => globalThis.fetch(url));
        this.apiUrl = options.apiUrl ?? docsApiUrl;
    }

    registerCapabilities(registry: NukeCapabilityRegistry): void {
        registry.register(this.searchCapability());
        registry.register(this.readCapability());
    }

    protected searchCapability(): NukeCapability {
        return {
            id: DOCS_SEARCH_CAPABILITY_ID,
            version: 1,
            title: 'Search NukeIDE documentation',
            description:
                'Search the in-IDE documentation for the current build. Returns ranked pages with a title, a docs route, a ' +
                'bounded snippet, and a score. Title matches rank above headings, which rank above body text. Read-only: ' +
                'it never writes, opens a page, or calls a model.',
            category: ['Documentation', 'Help'],
            tags: DOCS_TAGS,
            inputSchema: SEARCH_INPUT_SCHEMA,
            outputSchema: SEARCH_OUTPUT_SCHEMA,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: () => true,
            examples: [
                {
                    description: 'Find the FESTIM getting-started guide',
                    input: { query: 'getting started', domain: 'festim-studio', limit: 5 }
                }
            ],
            invoke: (input) => this.search(input)
        };
    }

    protected readCapability(): NukeCapability {
        return {
            id: DOCS_READ_CAPABILITY_ID,
            version: 1,
            title: 'Read NukeIDE documentation',
            description:
                'Read one visible documentation page by docs route, optionally narrowed to one heading section. Returns ' +
                'bounded Markdown (at most 16 KiB and 400 lines), the resolved title, headings, and truncation state. ' +
                'Read-only: it never writes, opens a page, or calls a model.',
            category: ['Documentation', 'Help'],
            tags: DOCS_TAGS,
            inputSchema: READ_INPUT_SCHEMA,
            outputSchema: READ_OUTPUT_SCHEMA,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: () => true,
            examples: [
                {
                    description: 'Read the prerequisites section of the FESTIM getting-started guide',
                    input: { path: '/festim-studio/user/getting-started.md', section: 'Prerequisites' }
                }
            ],
            invoke: (input) => this.read(input)
        };
    }

    protected async search(input: unknown): Promise<NukeCapabilityResult> {
        const record = asRecord(input);
        if (record === undefined) {
            return failure('Input must be an object.');
        }
        const queryResult = parseSearchQuery(record.query);
        if ('error' in queryResult) {
            return failure(queryResult.error);
        }
        const domainResult = parseDomain(record.domain);
        if ('error' in domainResult) {
            return failure(domainResult.error);
        }
        const limitResult = parseSearchLimit(record.limit);
        if ('error' in limitResult) {
            return failure(limitResult.error);
        }

        const query = queryResult.query;
        const domain = domainResult.domain;
        const limit = limitResult.limit;
        const parameters: Record<string, string> = { query, limit: String(limit) };
        if (domain !== undefined) {
            parameters.domain = domain;
        }
        const url = this.apiUrl('docs-api/ai/search', parameters);

        let response: DocsFetchResponse;
        try {
            response = await this.fetcher(url);
        } catch (error) {
            return failure(`Documentation search failed: ${errorMessage(error)}`);
        }
        if (!response.ok) {
            const detail = await responseError(response);
            return failure(detail ?? `Documentation search failed (HTTP ${response.status}).`);
        }

        let payload: unknown;
        try {
            payload = await response.json();
        } catch {
            return failure('Documentation search returned invalid JSON.');
        }
        const data = asRecord(payload);
        if (data === undefined || data.ok !== true) {
            return failure(payloadError(data) ?? 'Documentation search returned an unexpected response.');
        }
        if (!Array.isArray(data.results)) {
            return failure('Documentation search returned an unexpected response.');
        }

        const results: DocsSearchResult[] = [];
        for (const entry of data.results.slice(0, limit)) {
            const mapped = mapSearchResult(entry);
            if (mapped !== undefined) {
                results.push(mapped);
            }
        }
        const output: Record<string, unknown> = { query, limit, results };
        if (domain !== undefined) {
            output.domain = domain;
        }
        return { ok: true, data: output };
    }

    protected async read(input: unknown): Promise<NukeCapabilityResult> {
        const record = asRecord(input);
        if (record === undefined) {
            return failure('Input must be an object.');
        }
        const pathResult = parseReadPath(record.path);
        if ('error' in pathResult) {
            return failure(pathResult.error);
        }
        const sectionResult = parseReadSection(record.section);
        if ('error' in sectionResult) {
            return failure(sectionResult.error);
        }

        const path = pathResult.path;
        const section = sectionResult.section;
        const parameters: Record<string, string> = { path };
        if (section !== undefined) {
            parameters.section = section;
        }
        const url = this.apiUrl('docs-api/ai/read', parameters);

        let response: DocsFetchResponse;
        try {
            response = await this.fetcher(url);
        } catch (error) {
            return failure(`Documentation read failed: ${errorMessage(error)}`);
        }
        if (!response.ok) {
            const detail = await responseError(response);
            if (response.status === 404 && detail === undefined) {
                return failure(`Documentation page not found: ${path}`);
            }
            return failure(detail ?? `Documentation read failed (HTTP ${response.status}).`);
        }

        let payload: unknown;
        try {
            payload = await response.json();
        } catch {
            return failure('Documentation read returned invalid JSON.');
        }
        const data = asRecord(payload);
        if (data === undefined || data.ok !== true) {
            return failure(payloadError(data) ?? 'Documentation read returned an unexpected response.');
        }

        const title = readString(data.title);
        const resolvedPath = readString(data.path);
        const content = readString(data.content);
        if (title === undefined || resolvedPath === undefined || content === undefined || !isValidDocPath(resolvedPath)) {
            return failure('Documentation read returned an unexpected response.');
        }

        const boundedContent = truncateUtf8(content, DOCS_READ_MAX_BYTES);
        const headings = mapHeadings(data.headings);
        const sectionHeading = mapHeading(data.section);
        const output: Record<string, unknown> = {
            title: title.slice(0, 300),
            path: resolvedPath,
            headings,
            content: boundedContent,
            truncated: data.truncated === true || boundedContent.length !== content.length
        };
        if (sectionHeading !== undefined) {
            output.section = sectionHeading;
        }
        const warnings = mapWarnings(data.warnings);
        if (warnings.length > 0) {
            output.warnings = warnings;
        }
        return { ok: true, data: output };
    }
}

function parseSearchQuery(value: unknown): { query: string } | { error: string } {
    if (typeof value !== 'string') {
        return { error: 'query must be a non-empty string.' };
    }
    const query = normalizeText(value);
    if (query.length === 0) {
        return { error: 'query must be a non-empty string.' };
    }
    if (query.length > DOCS_SEARCH_MAX_QUERY) {
        return { error: `query must be at most ${DOCS_SEARCH_MAX_QUERY} characters.` };
    }
    return { query };
}

function parseDomain(value: unknown): { domain?: string } | { error: string } {
    if (value === undefined || value === null) {
        return {};
    }
    if (typeof value !== 'string') {
        return { error: 'domain must be an extension name such as festim-studio.' };
    }
    let domain = value.trim();
    if (domain.length === 0) {
        return {};
    }
    while (domain.startsWith('/')) {
        domain = domain.slice(1);
    }
    while (domain.endsWith('/')) {
        domain = domain.slice(0, -1);
    }
    if (domain.length === 0 || domain.includes('..') || !DOMAIN_PATTERN.test(domain)) {
        return { error: 'domain must be an extension name such as festim-studio.' };
    }
    return { domain: domain.toLowerCase() };
}

function parseSearchLimit(value: unknown): { limit: number } | { error: string } {
    if (value === undefined || value === null) {
        return { limit: DOCS_SEARCH_DEFAULT_LIMIT };
    }
    const parsed =
        typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : Number.NaN;
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > DOCS_SEARCH_MAX_LIMIT) {
        return { error: `limit must be an integer between 1 and ${DOCS_SEARCH_MAX_LIMIT}.` };
    }
    return { limit: parsed };
}

function parseReadPath(value: unknown): { path: string } | { error: string } {
    if (typeof value !== 'string') {
        return { error: 'path must be a docs route ending in .md.' };
    }
    const path = value.trim();
    if (path.length === 0) {
        return { error: 'path must be a docs route ending in .md.' };
    }
    if (path.length > DOCS_READ_MAX_PATH) {
        return { error: `path must be at most ${DOCS_READ_MAX_PATH} characters.` };
    }
    if (HAS_CONTROL_CHARACTERS.test(path)) {
        return { error: 'path must not contain control characters.' };
    }
    if (URL_SCHEME.test(path)) {
        return { error: 'path must not be a URL.' };
    }
    if (!path.startsWith('/') || !path.endsWith('.md') || path.includes('\\') || path.includes('#') || path.includes('?')) {
        return { error: 'path must be an absolute docs route ending in .md.' };
    }
    const segments = path.split('/').filter((segment) => segment.length > 0);
    if (segments.some((segment) => segment === '..')) {
        return { error: 'path traversal is not allowed.' };
    }
    if (segments.some((segment) => SKIPPED_SEGMENTS.has(segment.toLowerCase()) || segment.startsWith('.'))) {
        return { error: 'path is not a readable documentation page.' };
    }
    return { path };
}

function parseReadSection(value: unknown): { section?: string } | { error: string } {
    if (value === undefined || value === null) {
        return {};
    }
    if (typeof value !== 'string') {
        return { error: 'section must be a heading text or slug.' };
    }
    const section = normalizeText(value)
        .replace(/^#+\s*/, '')
        .trim();
    if (section.length === 0) {
        return {};
    }
    if (section.length > DOCS_READ_MAX_SECTION) {
        return { error: `section must be at most ${DOCS_READ_MAX_SECTION} characters.` };
    }
    return { section };
}

function mapSearchResult(value: unknown): DocsSearchResult | undefined {
    const record = asRecord(value);
    if (record === undefined) {
        return undefined;
    }
    const title = readString(record.title);
    const path = readString(record.path);
    const snippet = readString(record.snippet);
    const score = record.score;
    if (title === undefined || path === undefined || snippet === undefined || !isValidDocPath(path)) {
        return undefined;
    }
    if (typeof score !== 'number' || !Number.isFinite(score)) {
        return undefined;
    }
    return {
        title: title.slice(0, 300),
        path,
        snippet: normalizeText(snippet).slice(0, DOCS_SEARCH_MAX_SNIPPET),
        score
    };
}

function mapHeadings(value: unknown): DocsHeading[] {
    if (!Array.isArray(value)) {
        return [];
    }
    const headings: DocsHeading[] = [];
    for (const entry of value.slice(0, DOCS_READ_MAX_HEADINGS)) {
        const heading = mapHeading(entry);
        if (heading !== undefined) {
            headings.push(heading);
        }
    }
    return headings;
}

function mapHeading(value: unknown): DocsHeading | undefined {
    const record = asRecord(value);
    if (record === undefined) {
        return undefined;
    }
    const text = readString(record.text);
    const slug = readString(record.slug);
    const level = record.level;
    if (text === undefined || slug === undefined || typeof level !== 'number' || !Number.isInteger(level)) {
        return undefined;
    }
    if (level < 1 || level > 6) {
        return undefined;
    }
    return { text: text.slice(0, 300), slug: slug.slice(0, 200), level };
}

function mapWarnings(value: unknown): string[] {
    if (!Array.isArray(value)) {
        return [];
    }
    return value
        .filter((entry): entry is string => typeof entry === 'string')
        .slice(0, 5)
        .map((entry) => normalizeText(entry).slice(0, DOCS_SEARCH_MAX_SNIPPET));
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function readString(value: unknown): string | undefined {
    return typeof value === 'string' ? value : undefined;
}

function payloadError(payload: Record<string, unknown> | undefined): string | undefined {
    const error = payload?.error;
    return typeof error === 'string' && error.length > 0 ? error.slice(0, 300) : undefined;
}

async function responseError(response: DocsFetchResponse): Promise<string | undefined> {
    try {
        return payloadError(asRecord(await response.json()));
    } catch {
        return undefined;
    }
}

function normalizeText(value: string): string {
    return value.replace(CONTROL_CHARACTERS, ' ').replace(/\s+/g, ' ').trim();
}

function truncateUtf8(value: string, maxBytes: number): string {
    const encoder = new TextEncoder();
    if (encoder.encode(value).length <= maxBytes) {
        return value;
    }
    let end = Math.min(value.length, maxBytes);
    while (end > 0 && encoder.encode(value.slice(0, end)).length > maxBytes) {
        end--;
    }
    return value.slice(0, end);
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300);
}

function failure(message: string): NukeCapabilityResult {
    return { ok: false, message };
}
