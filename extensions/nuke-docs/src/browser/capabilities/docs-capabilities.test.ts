import { describe, expect, it, vi } from 'vitest';
import type { NukeCapability, NukeCapabilityContext, NukeCapabilityRegistry } from 'nuke-core/lib/common/nuke-capability-protocol';
import { deriveAnnotations, validateCapability } from 'nuke-core/lib/browser/capabilities/nuke-capability-registry';
import { docsApiUrl } from '../docs-api';
import {
    DOCS_READ_CAPABILITY_ID,
    DOCS_READ_MAX_BYTES,
    DOCS_READ_MAX_HEADINGS,
    DOCS_SEARCH_CAPABILITY_ID,
    DOCS_SEARCH_MAX_LIMIT,
    DOCS_SEARCH_MAX_SNIPPET,
    DocsCapabilityContribution,
    DocsFetchResponse
} from './docs-capabilities';

const CONTEXT: NukeCapabilityContext = { workspaceRoots: [] };

function response(body: unknown, status = 200): DocsFetchResponse {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body
    };
}

function register(contribution: DocsCapabilityContribution): {
    capabilities: NukeCapability[];
    search: NukeCapability;
    read: NukeCapability;
} {
    const capabilities: NukeCapability[] = [];
    const registry = {
        register: (capability: NukeCapability) => {
            capabilities.push(capability);
        }
    } as unknown as NukeCapabilityRegistry;
    contribution.registerCapabilities(registry);
    const search = capabilities.find((capability) => capability.id === DOCS_SEARCH_CAPABILITY_ID);
    const read = capabilities.find((capability) => capability.id === DOCS_READ_CAPABILITY_ID);
    if (search === undefined || read === undefined) {
        throw new Error('docs capabilities were not registered');
    }
    return { capabilities, search, read };
}

describe('docs capabilities', () => {
    it('registers valid read-only capabilities with docs/help/learning tags', () => {
        const { capabilities, search, read } = register(new DocsCapabilityContribution());
        expect(capabilities.map((capability) => capability.id)).toEqual([DOCS_SEARCH_CAPABILITY_ID, DOCS_READ_CAPABILITY_ID]);
        for (const capability of capabilities) {
            expect(validateCapability(capability)).toEqual([]);
            expect(capability.risk).toBe('read');
            expect(capability.annotations).toEqual(deriveAnnotations('read'));
            expect(capability.tags).toEqual(['docs', 'help', 'learning']);
            expect(capability.examples?.length).toBeGreaterThan(0);
            expect(capability.inputSchema.type).toBe('object');
        }
        expect(search.inputSchema.required).toEqual(['query']);
        expect(read.inputSchema.required).toEqual(['path']);
    });

    it('maps a search response and sends bounded query parameters', async () => {
        const fetcher = vi.fn(async () =>
            response({
                ok: true,
                query: 'install',
                domain: 'festim-studio',
                limit: 5,
                results: [
                    { title: 'Installation', path: '/festim-studio/user/getting-started.md', snippet: 'Install it.', score: 120 },
                    { title: 'Broken path', path: '/etc/passwd', snippet: 'ignored', score: 1 }
                ]
            })
        );
        const apiUrl = vi.fn(
            (path: string, query?: Readonly<Record<string, string>>) =>
                `http://ide/user/alice${path}?${new URLSearchParams(query).toString()}`
        );
        const { search } = register(new DocsCapabilityContribution({ fetcher, apiUrl }));

        const result = await search.invoke({ query: '  install ', domain: 'FESTIM-Studio', limit: 5 }, CONTEXT);
        expect(result.ok).toBe(true);
        expect(result.data).toEqual({
            query: 'install',
            domain: 'festim-studio',
            limit: 5,
            results: [{ title: 'Installation', path: '/festim-studio/user/getting-started.md', snippet: 'Install it.', score: 120 }]
        });
        expect(apiUrl).toHaveBeenCalledWith('docs-api/ai/search', { query: 'install', domain: 'festim-studio', limit: '5' });
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(fetcher.mock.calls[0]).toHaveLength(1);
    });

    it('maps a read response with a section and warnings', async () => {
        const fetcher = vi.fn(async () =>
            response({
                ok: true,
                title: 'Getting started',
                path: '/festim-studio/user/getting-started.md',
                headings: [{ text: 'Installation', slug: 'installation', level: 2 }],
                content: '## Installation\n\nInstall it.',
                truncated: false,
                section: { text: 'Installation', slug: 'installation', level: 2 },
                warnings: ['A warning']
            })
        );
        const apiUrl = vi.fn(
            (path: string, query?: Readonly<Record<string, string>>) =>
                `http://ide/user/alice${path}?${new URLSearchParams(query).toString()}`
        );
        const { read } = register(new DocsCapabilityContribution({ fetcher, apiUrl }));

        const result = await read.invoke({ path: '/festim-studio/user/getting-started.md', section: '# Installation' }, CONTEXT);
        expect(result.ok).toBe(true);
        expect(result.data).toEqual({
            title: 'Getting started',
            path: '/festim-studio/user/getting-started.md',
            headings: [{ text: 'Installation', slug: 'installation', level: 2 }],
            content: '## Installation\n\nInstall it.',
            truncated: false,
            section: { text: 'Installation', slug: 'installation', level: 2 },
            warnings: ['A warning']
        });
        expect(apiUrl).toHaveBeenCalledWith('docs-api/ai/read', {
            path: '/festim-studio/user/getting-started.md',
            section: 'Installation'
        });
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(fetcher.mock.calls[0]).toHaveLength(1);
    });

    it('returns ok:false on HTTP and network failures', async () => {
        const httpError = vi.fn(async () => response({ error: 'backend exploded' }, 500));
        const { search } = register(new DocsCapabilityContribution({ fetcher: httpError, apiUrl: () => 'http://ide/docs' }));
        const failed = await search.invoke({ query: 'install' }, CONTEXT);
        expect(failed.ok).toBe(false);
        expect(failed.message).toContain('backend exploded');

        const notFound = vi.fn(async () => response(undefined, 404));
        const readContribution = register(new DocsCapabilityContribution({ fetcher: notFound, apiUrl: () => 'http://ide/docs' }));
        const missing = await readContribution.read.invoke({ path: '/product/missing.md' }, CONTEXT);
        expect(missing.ok).toBe(false);
        expect(missing.message).toContain('/product/missing.md');

        const offline = vi.fn(async () => {
            throw new Error('offline');
        });
        const offlineContribution = register(new DocsCapabilityContribution({ fetcher: offline, apiUrl: () => 'http://ide/docs' }));
        const network = await offlineContribution.search.invoke({ query: 'install' }, CONTEXT);
        expect(network.ok).toBe(false);
        expect(network.message).toContain('offline');
    });

    it('validates inputs before any fetch', async () => {
        const fetcher = vi.fn(async () => response({ ok: true, results: [] }));
        const { search, read } = register(new DocsCapabilityContribution({ fetcher, apiUrl: () => 'http://ide/docs' }));

        const invalidSearches = [
            {},
            { query: '' },
            { query: '   ' },
            { query: 'x'.repeat(201) },
            { query: 'x', domain: '../product' },
            { query: 'x', domain: 'nuke/../ai' },
            { query: 'x', limit: 0 },
            { query: 'x', limit: 21 },
            { query: 'x', limit: 1.5 },
            { query: 'x', limit: 'two' }
        ];
        for (const input of invalidSearches) {
            const result = await search.invoke(input, CONTEXT);
            expect(result.ok).toBe(false);
        }

        const invalidReads = [
            {},
            { path: '' },
            { path: '../product/guide.md' },
            { path: '/product/../../etc/passwd.md' },
            { path: 'file:///product/guide.md' },
            { path: '/product/guide.txt' },
            { path: '/product/AGENTS.md' },
            { path: '/product/.vitepress/config.md' },
            { path: '/product/public/copy.md' },
            { path: '/product/guide.md#fragment' },
            { path: '/product/guide.md\u0000' },
            { path: `/product/${'a'.repeat(600)}.md` },
            { path: '/product/guide.md', section: 'x'.repeat(201) }
        ];
        for (const input of invalidReads) {
            const result = await read.invoke(input, CONTEXT);
            expect(result.ok).toBe(false);
        }
        expect(fetcher).not.toHaveBeenCalled();
    });

    it('keeps returned search and read output bounded', async () => {
        const manyResults = Array.from({ length: 30 }, (_, index) => ({
            title: `Result ${index} ${'t'.repeat(400)}`,
            path: `/product/page-${index}.md`,
            snippet: `${'s'.repeat(400)} needle`,
            score: 100 - index
        }));
        const searchFetcher = vi.fn(async () => response({ ok: true, results: manyResults }));
        const searchContribution = register(new DocsCapabilityContribution({ fetcher: searchFetcher, apiUrl: () => 'http://ide/docs' }));
        const search = await searchContribution.search.invoke({ query: 'needle', limit: 20 }, CONTEXT);
        expect(search.ok).toBe(true);
        const searchData = search.data as { results: Array<{ title: string; snippet: string }>; limit: number };
        expect(searchData.limit).toBe(DOCS_SEARCH_MAX_LIMIT);
        expect(searchData.results).toHaveLength(DOCS_SEARCH_MAX_LIMIT);
        expect(searchData.results[0].title.length).toBeLessThanOrEqual(300);
        expect(searchData.results[0].snippet.length).toBeLessThanOrEqual(DOCS_SEARCH_MAX_SNIPPET);

        const readFetcher = vi.fn(async () =>
            response({
                ok: true,
                title: 'Long page',
                path: '/product/long.md',
                headings: Array.from({ length: 300 }, (_, index) => ({ text: `Heading ${index}`, slug: `heading-${index}`, level: 2 })),
                content: 'x'.repeat(20_000),
                truncated: false,
                warnings: Array.from({ length: 10 }, (_, index) => `warning ${index}`)
            })
        );
        const readContribution = register(new DocsCapabilityContribution({ fetcher: readFetcher, apiUrl: () => 'http://ide/docs' }));
        const read = await readContribution.read.invoke({ path: '/product/long.md' }, CONTEXT);
        expect(read.ok).toBe(true);
        const readData = read.data as {
            content: string;
            truncated: boolean;
            headings: unknown[];
            warnings?: string[];
        };
        expect(Buffer.byteLength(readData.content, 'utf-8')).toBeLessThanOrEqual(DOCS_READ_MAX_BYTES);
        expect(readData.truncated).toBe(true);
        expect(readData.headings).toHaveLength(DOCS_READ_MAX_HEADINGS);
        expect(readData.warnings).toHaveLength(5);
    });

    it('reports an error payload from a successful HTTP response', async () => {
        const fetcher = vi.fn(async () => response({ ok: false, status: 400, error: 'query is required.' }));
        const { search } = register(new DocsCapabilityContribution({ fetcher, apiUrl: () => 'http://ide/docs' }));
        const result = await search.invoke({ query: 'install' }, CONTEXT);
        expect(result.ok).toBe(false);
        expect(result.message).toContain('query is required.');
    });

    it('builds docs API URLs under the IDE page path', () => {
        const location = {
            protocol: 'http:',
            host: 'localhost:3000',
            pathname: '/user/alice/server-1',
            search: ''
        };
        expect(docsApiUrl('docs-api/ai/search', { query: 'hello world', limit: '5' }, location)).toBe(
            'http://localhost:3000/user/alice/server-1/docs-api/ai/search?query=hello+world&limit=5'
        );
        expect(docsApiUrl('docs-api/ai/read', undefined, location)).toBe('http://localhost:3000/user/alice/server-1/docs-api/ai/read');
    });
});
