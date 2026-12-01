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
 * Read-only documentation search and read service for AI consumers.
 *
 * The service indexes the build-visible docs roots (the same `filterDocsPaths`
 * output the nav and the widget search use) and resolves reads only through
 * those roots. Excluded extensions therefore disappear from search and read
 * even though the legacy `/docs-api/content` route keeps serving them for
 * product cross-links.
 *
 * Everything here is pure filesystem work: no write, no model call, no UI. All
 * returned content is bounded and paths never escape a registered docs root.
 *
 * @module nuke-docs/node
 */

import * as fs from 'fs';
import * as path from 'path';
import { filterDocsPaths } from './docs-nav';

/** Maximum accepted search query length, in UTF-16 code units. */
export const DOCS_AI_MAX_QUERY_LENGTH = 200;

/** Minimum number of search results a caller may request. */
export const DOCS_AI_MIN_SEARCH_LIMIT = 1;

/** Maximum number of search results a caller may request. */
export const DOCS_AI_MAX_SEARCH_LIMIT = 20;

/** Default number of search results. */
export const DOCS_AI_DEFAULT_SEARCH_LIMIT = 10;

/** Maximum snippet length, in UTF-16 code units. */
export const DOCS_AI_MAX_SNIPPET_LENGTH = 240;

/** Maximum Markdown bytes returned by one read. */
export const DOCS_AI_MAX_READ_BYTES = 16 * 1024;

/** Maximum Markdown lines returned by one read. */
export const DOCS_AI_MAX_READ_LINES = 400;

/** Maximum accepted documentation path length. */
export const DOCS_AI_MAX_PATH_LENGTH = 512;

/** Maximum accepted section selector length. */
export const DOCS_AI_MAX_SECTION_LENGTH = 200;

/** Maximum number of headings returned by one read. */
export const DOCS_AI_MAX_HEADINGS = 200;

/** One Markdown heading in a docs page. */
export interface DocsAiHeading {
    readonly text: string;
    readonly slug: string;
    readonly level: number;
}

/** One indexed docs page. */
export interface DocsAiPage {
    readonly title: string;
    readonly path: string;
    readonly headings: readonly DocsAiHeading[];
    readonly text: string;
}

/** Search input, accepting HTTP query values so the endpoint can pass them through. */
export interface DocsAiSearchInput {
    readonly query?: unknown;
    readonly domain?: unknown;
    readonly limit?: unknown;
}

/** One ranked search result. */
export interface DocsAiSearchResult {
    readonly title: string;
    readonly path: string;
    readonly snippet: string;
    readonly score: number;
}

/** Successful search response. */
export interface DocsAiSearchSuccess {
    readonly ok: true;
    readonly query: string;
    readonly domain?: string;
    readonly limit: number;
    readonly results: readonly DocsAiSearchResult[];
}

/** Read input, accepting HTTP query values so the endpoint can pass them through. */
export interface DocsAiReadInput {
    readonly path?: unknown;
    readonly section?: unknown;
}

/** Successful read response. */
export interface DocsAiReadSuccess {
    readonly ok: true;
    readonly title: string;
    readonly path: string;
    readonly headings: readonly DocsAiHeading[];
    readonly content: string;
    readonly truncated: boolean;
    readonly section?: DocsAiHeading;
    readonly warnings?: readonly string[];
}

/** Rejected search or read request. */
export interface DocsAiFailure {
    readonly ok: false;
    readonly status: 400 | 404;
    readonly error: string;
}

/** Result of one docs search. */
export type DocsAiSearchResponse = DocsAiSearchSuccess | DocsAiFailure;

/** Result of one docs read. */
export type DocsAiReadResponse = DocsAiReadSuccess | DocsAiFailure;

interface DocsAiHeadingWithLine extends DocsAiHeading {
    readonly line: number;
}

interface ResolvedDocsFile {
    readonly ok: true;
    readonly urlPath: string;
    readonly filePath: string;
}

const SKIPPED_SEGMENTS = new Set(['agents.md', '.vitepress', 'public']);
const FRONTMATTER_PATTERN = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/g;
const HAS_CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/;
const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

const TITLE_TOKEN_SCORE = 100;
const HEADING_TOKEN_SCORE = 25;
const BODY_TOKEN_SCORE = 5;
const BODY_OCCURRENCE_CAP = 5;
const TITLE_PHRASE_BONUS = 50;
const HEADING_PHRASE_BONUS = 15;

/**
 * Read-only search and read access over the visible docs roots.
 *
 * Build once at startup; the index is immutable afterwards. A missing docs
 * directory yields an empty index and 404 reads instead of throwing.
 */
export class DocsAiService {
    protected readonly roots: Readonly<Record<string, string>>;
    protected readonly pages: readonly DocsAiPage[];

    constructor(visiblePaths: Readonly<Record<string, string>>) {
        this.roots = { ...visiblePaths };
        this.pages = buildDocsPageIndex(visiblePaths);
    }

    /** Search visible pages. Title matches outrank headings, which outrank body text. */
    search(input: DocsAiSearchInput): DocsAiSearchResponse {
        const queryResult = parseSearchQuery(input.query);
        if ('error' in queryResult) {
            return queryResult.error;
        }
        const domainResult = parseDomainFilter(input.domain);
        if ('error' in domainResult) {
            return domainResult.error;
        }
        const limitResult = parseSearchLimit(input.limit);
        if ('error' in limitResult) {
            return limitResult.error;
        }

        const query = queryResult.query;
        const tokens = query
            .toLowerCase()
            .split(/\s+/)
            .filter((token) => token.length > 0);
        const normalizedQuery = query.toLowerCase();
        const domain = domainResult.domain;
        const prefix = domain === undefined ? undefined : `/${domain}/`;
        const results: DocsAiSearchResult[] = [];

        for (const page of this.pages) {
            if (prefix !== undefined && !page.path.startsWith(prefix)) {
                continue;
            }
            const scored = scorePage(page, tokens, normalizedQuery);
            if (scored === undefined) {
                continue;
            }
            results.push({
                title: page.title,
                path: page.path,
                snippet: scored.snippet,
                score: scored.score
            });
        }

        results.sort((left, right) => {
            if (left.score !== right.score) {
                return right.score - left.score;
            }
            if (left.title !== right.title) {
                return left.title < right.title ? -1 : 1;
            }
            return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
        });

        const response: DocsAiSearchSuccess = {
            ok: true,
            query,
            limit: limitResult.limit,
            results: results.slice(0, limitResult.limit)
        };
        return domain === undefined ? response : { ...response, domain };
    }

    /** Read one visible Markdown page, optionally narrowed to one heading section. */
    read(input: DocsAiReadInput): DocsAiReadResponse {
        const sectionResult = parseSection(input.section);
        if ('error' in sectionResult) {
            return sectionResult.error;
        }
        const resolved = resolveDocsFile(input.path, this.roots);
        if (!resolved.ok) {
            return resolved;
        }

        let raw: string;
        try {
            raw = fs.readFileSync(resolved.filePath, 'utf-8');
        } catch {
            return failure(404, 'Documentation page not found.');
        }

        const markdown = stripFrontmatter(raw);
        const headingsWithLines = extractHeadingLines(markdown);
        const headings = headingsWithLines.map(({ text, slug, level }) => ({ text, slug, level }));
        const title = resolvePageTitle(headings, resolved.urlPath);
        const warnings: string[] = [];
        let content = markdown;
        let section: DocsAiHeading | undefined;

        const requestedSection = sectionResult.section;
        if (requestedSection !== undefined) {
            const extracted = extractSection(markdown, headingsWithLines, requestedSection);
            if (extracted === undefined) {
                warnings.push(`Section "${requestedSection}" was not found; returning the whole page.`);
            } else {
                content = extracted.content;
                section = extracted.heading;
            }
        }

        const bounded = boundReadContent(content);
        const response: DocsAiReadSuccess = {
            ok: true,
            title,
            path: resolved.urlPath,
            headings: headings.slice(0, DOCS_AI_MAX_HEADINGS),
            content: bounded.content,
            truncated: bounded.truncated
        };
        const withSection = section === undefined ? response : { ...response, section };
        return warnings.length === 0 ? withSection : { ...withSection, warnings };
    }
}

/**
 * Build a service from the full docs roots and a build extension-set manifest.
 * A missing manifest keeps every root visible, matching the nav contract.
 */
export function createDocsAiService(rawPaths: Readonly<Record<string, string>>, included?: ReadonlySet<string>): DocsAiService {
    return new DocsAiService(filterDocsPaths(rawPaths, included));
}

function buildDocsPageIndex(roots: Readonly<Record<string, string>>): DocsAiPage[] {
    const pages = new Map<string, DocsAiPage>();
    for (const [prefix, directory] of Object.entries(roots)) {
        indexDocsDirectory(directory, prefix, pages);
    }
    return Array.from(pages.values());
}

function indexDocsDirectory(directory: string, prefix: string, pages: Map<string, DocsAiPage>): void {
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
        return;
    }

    for (const entry of entries) {
        if (isSkippedSegment(entry.name) || entry.name.startsWith('.')) {
            continue;
        }
        const entryPath = path.join(directory, entry.name);
        const urlPath = `${prefix}/${entry.name}`;
        if (entry.isDirectory()) {
            indexDocsDirectory(entryPath, urlPath, pages);
            continue;
        }
        if (!entry.isFile() || !entry.name.endsWith('.md') || pages.has(urlPath)) {
            continue;
        }
        let content: string;
        try {
            content = fs.readFileSync(entryPath, 'utf-8');
        } catch {
            continue;
        }
        const markdown = stripFrontmatter(content);
        const headingsWithLines = extractHeadingLines(markdown);
        pages.set(urlPath, {
            title: resolvePageTitle(headingsWithLines, urlPath),
            path: urlPath,
            headings: headingsWithLines.map(({ text, slug, level }) => ({ text, slug, level })),
            text: markdownToPlainText(markdown)
        });
    }
}

function parseSearchQuery(value: unknown): { query: string } | { error: DocsAiFailure } {
    if (typeof value !== 'string') {
        return { error: failure(400, 'query is required.') };
    }
    const query = normalizeText(value);
    if (query.length === 0) {
        return { error: failure(400, 'query is required.') };
    }
    if (query.length > DOCS_AI_MAX_QUERY_LENGTH) {
        return { error: failure(400, `query must be at most ${DOCS_AI_MAX_QUERY_LENGTH} characters.`) };
    }
    return { query };
}

function parseDomainFilter(value: unknown): { domain?: string } | { error: DocsAiFailure } {
    if (value === undefined || value === null) {
        return {};
    }
    if (typeof value !== 'string') {
        return { error: failure(400, 'domain must be an extension name such as festim-studio.') };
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
    if (
        domain.length === 0 ||
        domain.includes('..') ||
        HAS_CONTROL_CHARACTERS.test(domain) ||
        domain.includes('\\') ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(domain)
    ) {
        return { error: failure(400, 'domain must be an extension name such as festim-studio.') };
    }
    return { domain: domain.toLowerCase() };
}

function parseSearchLimit(value: unknown): { limit: number } | { error: DocsAiFailure } {
    if (value === undefined || value === null || value === '') {
        return { limit: DOCS_AI_DEFAULT_SEARCH_LIMIT };
    }
    const parsed =
        typeof value === 'number' ? value : typeof value === 'string' && value.trim().length > 0 ? Number(value.trim()) : Number.NaN;
    if (!Number.isInteger(parsed)) {
        return {
            error: failure(400, `limit must be an integer between ${DOCS_AI_MIN_SEARCH_LIMIT} and ${DOCS_AI_MAX_SEARCH_LIMIT}.`)
        };
    }
    return {
        limit: Math.min(DOCS_AI_MAX_SEARCH_LIMIT, Math.max(DOCS_AI_MIN_SEARCH_LIMIT, parsed))
    };
}

function parseSection(value: unknown): { section?: string } | { error: DocsAiFailure } {
    if (value === undefined || value === null) {
        return {};
    }
    if (typeof value !== 'string') {
        return { error: failure(400, 'section must be a heading text or slug.') };
    }
    const section = normalizeText(value)
        .replace(/^#+\s*/, '')
        .trim();
    if (section.length === 0) {
        return {};
    }
    if (section.length > DOCS_AI_MAX_SECTION_LENGTH) {
        return { error: failure(400, `section must be at most ${DOCS_AI_MAX_SECTION_LENGTH} characters.`) };
    }
    return { section };
}

function resolveDocsFile(value: unknown, roots: Readonly<Record<string, string>>): ResolvedDocsFile | DocsAiFailure {
    if (typeof value !== 'string') {
        return failure(400, 'path is required.');
    }
    if (value.length === 0) {
        return failure(400, 'path is required.');
    }
    if (value.length > DOCS_AI_MAX_PATH_LENGTH) {
        return failure(400, `path must be at most ${DOCS_AI_MAX_PATH_LENGTH} characters.`);
    }
    if (HAS_CONTROL_CHARACTERS.test(value)) {
        return failure(400, 'path must not contain control characters.');
    }
    if (URL_SCHEME.test(value) || value.includes('\\') || value.includes('#') || value.includes('?')) {
        return failure(400, 'path must be a docs route such as /product/getting-started.md.');
    }

    let decoded: string;
    try {
        decoded = decodeURIComponent(value);
    } catch {
        return failure(400, 'path contains invalid percent encoding.');
    }
    if (HAS_CONTROL_CHARACTERS.test(decoded) || decoded.includes('\\')) {
        return failure(400, 'path must not contain control characters or backslashes.');
    }
    if (!decoded.startsWith('/')) {
        return failure(400, 'path must be an absolute docs route such as /product/getting-started.md.');
    }

    const segments: string[] = [];
    for (const segment of decoded.split('/')) {
        if (segment.length === 0 || segment === '.') {
            continue;
        }
        if (segment === '..') {
            return failure(400, 'path traversal is not allowed.');
        }
        if (isSkippedSegment(segment) || segment.startsWith('.')) {
            return failure(400, 'path is not a readable documentation page.');
        }
        segments.push(segment);
    }

    const urlPath = `/${segments.join('/')}`;
    if (!urlPath.endsWith('.md')) {
        return failure(400, 'path must point to a Markdown page.');
    }

    const prefixes = Object.keys(roots).sort((left, right) => right.length - left.length);
    const prefix = prefixes.find((candidate) => urlPath.startsWith(`${candidate}/`));
    if (prefix === undefined) {
        return failure(404, 'Documentation page not found.');
    }

    const root = path.resolve(roots[prefix]);
    const relative = urlPath.slice(prefix.length + 1);
    const candidate = path.resolve(root, relative);
    if (!isWithinRoot(root, candidate)) {
        return failure(400, 'path traversal is not allowed.');
    }

    let realRoot: string;
    let realFile: string;
    let isFile: boolean;
    try {
        realRoot = fs.realpathSync(root);
        realFile = fs.realpathSync(candidate);
        isFile = fs.statSync(realFile).isFile();
    } catch {
        return failure(404, 'Documentation page not found.');
    }
    if (!isWithinRoot(realRoot, realFile) || !isFile) {
        return failure(404, 'Documentation page not found.');
    }
    return { ok: true, urlPath, filePath: realFile };
}

function isWithinRoot(root: string, candidate: string): boolean {
    const relative = path.relative(root, candidate);
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function scorePage(
    page: DocsAiPage,
    tokens: readonly string[],
    normalizedQuery: string
): { readonly score: number; readonly snippet: string } | undefined {
    const title = page.title.toLowerCase();
    const headingText = page.headings.map((heading) => heading.text.toLowerCase()).join(' ');
    const body = page.text.toLowerCase();
    let score = 0;
    let matched = false;

    for (const token of tokens) {
        let tokenMatched = false;
        if (title.includes(token)) {
            score += TITLE_TOKEN_SCORE;
            tokenMatched = true;
        }
        if (headingText.includes(token)) {
            score += HEADING_TOKEN_SCORE;
            tokenMatched = true;
        }
        const occurrences = countOccurrences(body, token);
        if (occurrences > 0) {
            score += BODY_TOKEN_SCORE + Math.min(occurrences, BODY_OCCURRENCE_CAP);
            tokenMatched = true;
        }
        matched = matched || tokenMatched;
    }

    if (!matched) {
        return undefined;
    }
    if (title.includes(normalizedQuery)) {
        score += TITLE_PHRASE_BONUS;
    } else if (headingText.includes(normalizedQuery)) {
        score += HEADING_PHRASE_BONUS;
    }
    return { score, snippet: buildSnippet(page, tokens, normalizedQuery) };
}

function countOccurrences(haystack: string, needle: string): number {
    if (needle.length === 0) {
        return 0;
    }
    let count = 0;
    let index = 0;
    while (count <= BODY_OCCURRENCE_CAP) {
        index = haystack.indexOf(needle, index);
        if (index < 0) {
            break;
        }
        count++;
        index += needle.length;
    }
    return count;
}

function buildSnippet(page: DocsAiPage, tokens: readonly string[], normalizedQuery: string): string {
    const text = page.text;
    const lower = text.toLowerCase();
    let needle = normalizedQuery;
    let index = lower.indexOf(needle);
    if (index < 0) {
        for (const token of [...tokens].sort((left, right) => right.length - left.length)) {
            index = lower.indexOf(token);
            if (index >= 0) {
                needle = token;
                break;
            }
        }
    }
    if (index < 0) {
        const heading = page.headings.find((candidate) => tokens.some((token) => candidate.text.toLowerCase().includes(token)));
        const lead = heading === undefined ? page.title : heading.text;
        const context = text.slice(0, Math.max(0, DOCS_AI_MAX_SNIPPET_LENGTH - lead.length - 2));
        return normalizeSnippet(`${lead}. ${context}`);
    }

    const bodyBudget = DOCS_AI_MAX_SNIPPET_LENGTH - 6;
    let start = Math.max(0, index - Math.floor(bodyBudget / 2));
    let end = Math.min(text.length, start + bodyBudget);
    if (end === text.length) {
        start = Math.max(0, end - bodyBudget);
    }
    const prefix = start > 0 ? '...' : '';
    const suffix = end < text.length ? '...' : '';
    return normalizeSnippet(`${prefix}${text.slice(start, end)}${suffix}`);
}

function normalizeSnippet(value: string): string {
    return normalizeText(value).slice(0, DOCS_AI_MAX_SNIPPET_LENGTH);
}

function extractSection(
    markdown: string,
    headings: readonly DocsAiHeadingWithLine[],
    requested: string
): { readonly heading: DocsAiHeading; readonly content: string } | undefined {
    const wantedText = requested.toLowerCase();
    const wantedSlug = slugifyHeading(requested);
    const target = headings.find(
        (heading) => heading.text.toLowerCase() === wantedText || heading.slug === wantedText || heading.slug === wantedSlug
    );
    if (target === undefined) {
        return undefined;
    }
    const lines = markdown.split(/\r?\n/);
    let end = lines.length;
    for (const heading of headings) {
        if (heading.line > target.line && heading.level <= target.level) {
            end = heading.line;
            break;
        }
    }
    return {
        heading: { text: target.text, slug: target.slug, level: target.level },
        content: lines.slice(target.line, end).join('\n')
    };
}

function resolvePageTitle(headings: readonly DocsAiHeading[], urlPath: string): string {
    const firstLevelOne = headings.find((heading) => heading.level === 1);
    const fallback = path.posix.basename(urlPath).replace(/\.md$/, '');
    return firstLevelOne?.text || headings[0]?.text || fallback;
}

function extractHeadingLines(markdown: string): DocsAiHeadingWithLine[] {
    const headings: DocsAiHeadingWithLine[] = [];
    const lines = markdown.split(/\r?\n/);
    let inFence = false;
    for (let line = 0; line < lines.length; line++) {
        const value = lines[line];
        if (/^\s*(```|~~~)/.test(value)) {
            inFence = !inFence;
            continue;
        }
        if (inFence) {
            continue;
        }
        const match = value.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
        if (!match) {
            continue;
        }
        const text = cleanInlineMarkdown(match[2]);
        if (text.length === 0) {
            continue;
        }
        headings.push({ text, slug: slugifyHeading(text), level: match[1].length, line });
    }
    return headings;
}

/** Match the widget's heading ids so section slugs work in both surfaces. */
function slugifyHeading(text: string): string {
    return text
        .toLowerCase()
        .replace(/[^\w\s-]/g, '')
        .replace(/\s+/g, '-')
        .substring(0, 64);
}

function markdownToPlainText(markdown: string): string {
    let text = markdown.replace(/```[^\n]*\r?\n?([\s\S]*?)```/g, '$1');
    text = text.replace(/~~~[^\n]*\r?\n?([\s\S]*?)~~~/g, '$1');
    text = text.replace(/^\s*:::\s*\w+.*$/gm, '');
    text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
    text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
    text = text.replace(/<[^>]*>/g, ' ');
    text = text.replace(/^#{1,6}\s+/gm, '');
    text = text.replace(/^[\s>*+-]+/gm, ' ');
    text = text.replace(/[`*_~|]/g, ' ');
    return normalizeText(text);
}

function cleanInlineMarkdown(value: string): string {
    return normalizeText(
        value
            .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
            .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
            .replace(/[`*_~]/g, '')
    );
}

function normalizeText(value: string): string {
    return value.replace(CONTROL_CHARACTERS, ' ').replace(/\s+/g, ' ').trim();
}

function stripFrontmatter(markdown: string): string {
    return markdown.replace(FRONTMATTER_PATTERN, '');
}

function isSkippedSegment(segment: string): boolean {
    return SKIPPED_SEGMENTS.has(segment.toLowerCase());
}

function boundReadContent(content: string): { readonly content: string; readonly truncated: boolean } {
    const lines = content.split(/\r?\n/);
    let truncated = lines.length > DOCS_AI_MAX_READ_LINES;
    let bounded = lines.slice(0, DOCS_AI_MAX_READ_LINES).join('\n');
    if (Buffer.byteLength(bounded, 'utf-8') > DOCS_AI_MAX_READ_BYTES) {
        truncated = true;
        bounded = truncateToUtf8Bytes(bounded, DOCS_AI_MAX_READ_BYTES);
    }
    return { content: bounded, truncated };
}

function truncateToUtf8Bytes(value: string, maxBytes: number): string {
    if (Buffer.byteLength(value, 'utf-8') <= maxBytes) {
        return value;
    }
    let end = Math.min(value.length, maxBytes);
    while (end > 0 && Buffer.byteLength(value.slice(0, end), 'utf-8') > maxBytes) {
        end--;
    }
    return value.slice(0, end);
}

function failure(status: 400 | 404, error: string): DocsAiFailure {
    return { ok: false, status, error };
}
