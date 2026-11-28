import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    createDocsAiService,
    DOCS_AI_MAX_READ_BYTES,
    DOCS_AI_MAX_READ_LINES,
    DOCS_AI_MAX_SEARCH_LIMIT,
    DOCS_AI_MAX_SNIPPET_LENGTH
} from './docs-ai-service';

describe('docs AI search/read service', () => {
    let tempRoot: string;

    beforeEach(() => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-docs-ai-'));
    });

    afterEach(() => {
        fs.rmSync(tempRoot, { recursive: true, force: true });
    });

    const writeDoc = (relative: string, content: string): void => {
        const file = path.join(tempRoot, relative);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content, 'utf-8');
    };

    const roots = (): Record<string, string> => ({
        '/product': path.join(tempRoot, 'docs'),
        '/festim-studio': path.join(tempRoot, 'festim-docs')
    });

    it('ranks title matches above heading matches above body matches', () => {
        writeDoc('docs/install.md', '# Installation\n\nInstall NukeIDE from the archive.\n');
        writeDoc('docs/setup.md', '# Setup\n\n## Installation\n\nRun the setup command.\n');
        writeDoc('docs/notes.md', '# Notes\n\nBackground installation notes.\n');

        const response = createDocsAiService(roots()).search({ query: 'installation' });
        expect(response.ok).toBe(true);
        if (!response.ok) {
            return;
        }
        expect(response.results.map((result) => result.path)).toEqual(['/product/install.md', '/product/setup.md', '/product/notes.md']);
        expect(new Set(response.results.map((result) => result.path)).size).toBe(response.results.length);
    });

    it('filters by normalized domain prefix and rejects traversal', () => {
        writeDoc('docs/general.md', '# General\n\nThermal notes for the product.\n');
        writeDoc('festim-docs/guide.md', '# FESTIM Guide\n\nThermal solver notes.\n');

        const filtered = createDocsAiService(roots()).search({ query: 'thermal', domain: '/festim-studio/' });
        expect(filtered.ok).toBe(true);
        if (filtered.ok) {
            expect(filtered.domain).toBe('festim-studio');
            expect(filtered.results.length).toBeGreaterThan(0);
            expect(filtered.results.every((result) => result.path.startsWith('/festim-studio/'))).toBe(true);
        }

        const product = createDocsAiService(roots()).search({ query: 'thermal', domain: 'product' });
        expect(product.ok).toBe(true);
        if (product.ok) {
            expect(product.results.every((result) => result.path.startsWith('/product/'))).toBe(true);
        }

        const traversal = createDocsAiService(roots()).search({ query: 'thermal', domain: '../product' });
        expect(traversal.ok).toBe(false);
        if (!traversal.ok) {
            expect(traversal.status).toBe(400);
        }
    });

    it('bounds the result limit and rejects non-integer limits', () => {
        writeDoc('docs/one.md', '# Thermal One\n\nThermal body.\n');
        writeDoc('docs/two.md', '# Thermal Two\n\nThermal body.\n');
        const service = createDocsAiService(roots());

        const one = service.search({ query: 'thermal', limit: 1 });
        expect(one.ok).toBe(true);
        if (one.ok) {
            expect(one.results).toHaveLength(1);
            expect(one.limit).toBe(1);
        }

        const zero = service.search({ query: 'thermal', limit: 0 });
        expect(zero.ok).toBe(true);
        if (zero.ok) {
            expect(zero.limit).toBe(1);
            expect(zero.results).toHaveLength(1);
        }

        const clamped = service.search({ query: 'thermal', limit: 99 });
        expect(clamped.ok).toBe(true);
        if (clamped.ok) {
            expect(clamped.limit).toBe(DOCS_AI_MAX_SEARCH_LIMIT);
            expect(clamped.results.length).toBeLessThanOrEqual(DOCS_AI_MAX_SEARCH_LIMIT);
        }

        const invalid = service.search({ query: 'thermal', limit: 'two' });
        expect(invalid.ok).toBe(false);
        if (!invalid.ok) {
            expect(invalid.status).toBe(400);
        }
    });

    it('rejects empty, whitespace, and non-string queries', () => {
        const service = createDocsAiService(roots());
        for (const query of ['', '   ', undefined, 42]) {
            const response = service.search({ query });
            expect(response.ok).toBe(false);
            if (!response.ok) {
                expect(response.status).toBe(400);
                expect(response.error).toContain('query');
            }
        }
    });

    it('bounds snippets, strips control characters, and centers on the match', () => {
        writeDoc('docs/long.md', `# Long Page\n\n${'prefix '.repeat(120)}needle${'\u0000control'.repeat(20)} ${'suffix '.repeat(120)}\n`);
        const response = createDocsAiService(roots()).search({ query: 'needle' });
        expect(response.ok).toBe(true);
        if (!response.ok) {
            return;
        }
        expect(response.results).toHaveLength(1);
        const snippet = response.results[0].snippet;
        expect(snippet.length).toBeLessThanOrEqual(DOCS_AI_MAX_SNIPPET_LENGTH);
        expect(snippet).toContain('needle');
        expect(snippet).not.toMatch(/[\u0000-\u001F\u007F]/);
        expect(snippet.startsWith('...')).toBe(true);
        expect(snippet.endsWith('...')).toBe(true);
    });

    it('returns the whole page with a warning when a section is missing', () => {
        writeDoc(
            'docs/guide.md',
            '# Guide\n\nIntro text.\n\n## Installation\n\nInstall it.\n\n### Linux\n\nUse the tarball.\n\n## Next\n\nNext steps.\n'
        );
        const service = createDocsAiService(roots());

        const section = service.read({ path: '/product/guide.md', section: 'Installation' });
        expect(section.ok).toBe(true);
        if (section.ok) {
            expect(section.title).toBe('Guide');
            expect(section.section).toEqual({ text: 'Installation', slug: 'installation', level: 2 });
            expect(section.content).toContain('## Installation');
            expect(section.content).toContain('Install it.');
            expect(section.content).toContain('### Linux');
            expect(section.content).not.toContain('Next steps.');
            expect(section.headings).toHaveLength(4);
        }

        const bySlug = service.read({ path: '/product/guide.md', section: 'installation' });
        expect(bySlug.ok).toBe(true);
        if (bySlug.ok) {
            expect(bySlug.section?.slug).toBe('installation');
            expect(bySlug.content).toContain('Install it.');
        }

        const hashed = service.read({ path: '/product/guide.md', section: '  ## Installation  ' });
        expect(hashed.ok).toBe(true);
        if (hashed.ok) {
            expect(hashed.section?.text).toBe('Installation');
        }

        const missing = service.read({ path: '/product/guide.md', section: 'Missing heading' });
        expect(missing.ok).toBe(true);
        if (missing.ok) {
            expect(missing.section).toBeUndefined();
            expect(missing.content).toContain('Next steps.');
            expect(missing.warnings?.[0]).toContain('was not found');
        }

        const oversized = service.read({ path: '/product/guide.md', section: 'x'.repeat(201) });
        expect(oversized.ok).toBe(false);
        if (!oversized.ok) {
            expect(oversized.status).toBe(400);
        }
    });

    it('rejects traversal, schemes, hidden docs, and non-Markdown paths', () => {
        writeDoc('docs/guide.md', '# Guide\n\nBody.\n');
        const service = createDocsAiService(roots());
        const rejected = [
            '../product/guide.md',
            '/product/../festim-docs/guide.md',
            '/product/%2e%2e/festim-docs/guide.md',
            '/etc/passwd.md',
            'file:///product/guide.md',
            '/product/guide.txt',
            '/product/AGENTS.md',
            '/product/.vitepress/config.md',
            '/product/public/copy.md',
            '/product/guide.md#fragment',
            '/product/guide.md?download=1',
            '/product/guide.md\u0000'
        ];
        for (const candidate of rejected) {
            const response = service.read({ path: candidate });
            expect(response.ok).toBe(false);
        }

        const outsideRoots = service.read({ path: '/nuke-ai/user/getting-started.md' });
        expect(outsideRoots.ok).toBe(false);
        if (!outsideRoots.ok) {
            expect(outsideRoots.status).toBe(404);
        }

        const oversized = service.read({ path: `/product/${'a'.repeat(600)}.md` });
        expect(oversized.ok).toBe(false);
        if (!oversized.ok) {
            expect(oversized.status).toBe(400);
        }
    });

    it('caps reads at 400 lines and 16 KiB', () => {
        writeDoc(
            'docs/tall.md',
            ['# Tall', '', ...Array.from({ length: 700 }, (_, index) => `Line ${index} has enough text.`), '', '## Tail', 'tail'].join('\n')
        );
        writeDoc('docs/wide.md', ['# Wide', '', ...Array.from({ length: 100 }, (_, index) => `${index} ${'word '.repeat(80)}`)].join('\n'));
        const service = createDocsAiService(roots());

        const tall = service.read({ path: '/product/tall.md' });
        expect(tall.ok).toBe(true);
        if (tall.ok) {
            expect(tall.truncated).toBe(true);
            expect(tall.content.split('\n').length).toBeLessThanOrEqual(DOCS_AI_MAX_READ_LINES);
            expect(Buffer.byteLength(tall.content, 'utf-8')).toBeLessThanOrEqual(DOCS_AI_MAX_READ_BYTES);
        }

        const wide = service.read({ path: '/product/wide.md' });
        expect(wide.ok).toBe(true);
        if (wide.ok) {
            expect(wide.truncated).toBe(true);
            expect(Buffer.byteLength(wide.content, 'utf-8')).toBeLessThanOrEqual(DOCS_AI_MAX_READ_BYTES);
            expect(wide.content.split('\n').length).toBeLessThanOrEqual(DOCS_AI_MAX_READ_LINES);
        }
    });

    it('handles a missing docs directory safely', () => {
        const service = createDocsAiService({ '/product': path.join(tempRoot, 'missing') });
        const search = service.search({ query: 'anything' });
        expect(search.ok).toBe(true);
        if (search.ok) {
            expect(search.results).toHaveLength(0);
        }
        const read = service.read({ path: '/product/index.md' });
        expect(read.ok).toBe(false);
        if (!read.ok) {
            expect(read.status).toBe(404);
        }
    });

    it('hides excluded extensions from search and read', () => {
        writeDoc('docs/general.md', '# General\n\nThermal notes.\n');
        writeDoc('festim-docs/guide.md', '# FESTIM Guide\n\nThermal notes.\n');

        const service = createDocsAiService(roots(), new Set(['nuke-cad']));
        const search = service.search({ query: 'thermal' });
        expect(search.ok).toBe(true);
        if (search.ok) {
            expect(search.results.map((result) => result.path)).toEqual(['/product/general.md']);
        }
        const read = service.read({ path: '/festim-studio/guide.md' });
        expect(read.ok).toBe(false);
        if (!read.ok) {
            expect(read.status).toBe(404);
        }
    });

    it('never indexes AGENTS.md, .vitepress, or public content', () => {
        writeDoc('docs/visible.md', '# Visible\n\npublicneedle\n');
        writeDoc('docs/AGENTS.md', '# Agents\n\nhiddenneedle\n');
        writeDoc('docs/.vitepress/config.md', '# Config\n\nhiddenneedle\n');
        writeDoc('docs/public/copy.md', '# Copy\n\nhiddenneedle\n');
        const service = createDocsAiService(roots());

        const hidden = service.search({ query: 'hiddenneedle' });
        expect(hidden.ok).toBe(true);
        if (hidden.ok) {
            expect(hidden.results).toHaveLength(0);
        }
        const visible = service.search({ query: 'publicneedle' });
        expect(visible.ok).toBe(true);
        if (visible.ok) {
            expect(visible.results.map((result) => result.path)).toEqual(['/product/visible.md']);
        }
    });
});
