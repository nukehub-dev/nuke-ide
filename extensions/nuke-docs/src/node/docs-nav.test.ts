import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import {
    docsDirectoryLabel,
    docsDirectoryOrder,
    docsRootLabel,
    filterDocsPaths,
    orderDocsRoots,
    parseDocsExtensionSet,
    readDocsExtensionSet
} from './docs-nav';

describe('docs root labels and order', () => {
    it('uses product names instead of README headings', () => {
        expect(docsRootLabel('/festim-studio', 'Nuke FESTIM Documentation')).toBe('FESTIM Studio');
        expect(docsRootLabel('/nuke-ai', 'Nuke AI Documentation')).toBe('NukeAI');
        expect(docsRootLabel('/nuke-docs', 'Nuke Docs')).toBe('Docs Extension');
        expect(docsRootLabel('/future-extension', 'Future docs')).toBe('Future docs');
    });

    it('uses consistent labels and order for user and developer guides', () => {
        expect(docsDirectoryLabel('user', 'User Documentation')).toBe('User Guide');
        expect(docsDirectoryLabel('dev', 'Nuke CAD Developer Guide')).toBe('Developer Guide');
        expect(docsDirectoryLabel('openmc', 'OpenMC')).toBe('OpenMC');
        expect(docsDirectoryOrder('user') ?? Number.MAX_SAFE_INTEGER).toBeLessThan(docsDirectoryOrder('dev') ?? Number.MAX_SAFE_INTEGER);
        expect(docsDirectoryOrder('openmc')).toBeUndefined();
    });

    it('orders product roots first and keeps unknown roots alphabetical at the end', () => {
        expect(orderDocsRoots(['/nuke-docs', '/future-b', '/openfoam-studio', '/product', '/nuke-core', '/future-a'])).toEqual([
            '/product',
            '/nuke-core',
            '/openfoam-studio',
            '/nuke-docs',
            '/future-a',
            '/future-b'
        ]);
    });
});

describe('build-aware docs visibility', () => {
    it('parses included extension names from a manifest', () => {
        expect(parseDocsExtensionSet({ version: 1, included: ['nuke-cad', 'festim-studio'] })).toEqual(
            new Set(['nuke-cad', 'festim-studio'])
        );
    });

    it('trims names and ignores invalid entries', () => {
        expect(parseDocsExtensionSet({ included: [' nuke-cad ', '', 3, null] })).toEqual(new Set(['nuke-cad']));
    });

    it('returns undefined for a missing or malformed manifest', () => {
        expect(parseDocsExtensionSet(undefined)).toBeUndefined();
        expect(parseDocsExtensionSet(null)).toBeUndefined();
        expect(parseDocsExtensionSet([])).toBeUndefined();
        expect(parseDocsExtensionSet({})).toBeUndefined();
        expect(parseDocsExtensionSet({ included: 'nuke-cad' })).toBeUndefined();
    });

    it('treats an unreadable manifest as "show everything"', () => {
        expect(readDocsExtensionSet('/definitely/not/a/manifest.json')).toBeUndefined();
    });

    it('reads a manifest from disk', () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-docs-nav-'));
        try {
            const file = path.join(directory, 'extension-set.json');
            fs.writeFileSync(file, JSON.stringify({ version: 1, included: ['nuke-cad'] }), 'utf-8');
            expect(readDocsExtensionSet(file)).toEqual(new Set(['nuke-cad']));
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });

    it('keeps product docs and included extensions, hides the rest', () => {
        const paths = {
            '/product': '/repo/docs',
            '/nuke-core': '/repo/extensions/nuke-core/docs',
            '/nuke-cad': '/repo/extensions/nuke-cad/docs',
            '/festim-studio': '/repo/extensions/festim-studio/docs',
            '/openmc-studio': '/repo/extensions/openmc-studio/docs'
        };
        expect(Object.keys(filterDocsPaths(paths, new Set(['nuke-core', 'nuke-cad'])))).toEqual(['/product', '/nuke-core', '/nuke-cad']);
    });

    it('returns every path when no manifest is present', () => {
        const paths = { '/product': '/repo/docs', '/festim-studio': '/repo/extensions/festim-studio/docs' };
        expect(filterDocsPaths(paths, undefined)).toEqual(paths);
    });

    it('shows only product docs for an empty include list', () => {
        const paths = { '/product': '/repo/docs', '/nuke-cad': '/repo/extensions/nuke-cad/docs' };
        expect(Object.keys(filterDocsPaths(paths, new Set()))).toEqual(['/product']);
    });
});
