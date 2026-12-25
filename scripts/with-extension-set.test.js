// @ts-check
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, it, expect } from 'vitest';
import * as extensionSetModule from './with-extension-set.js';
import { computeExclusion, OPTIONAL, ALL, NONE, REQUIRED } from './with-extension-set.js';

/** applications/browser declares every optional extension. */
const BROWSER = Object.keys(OPTIONAL);
/** applications/electron omits nukelab-integration. */
const ELECTRON = BROWSER.filter((name) => name !== 'nukelab-integration');

describe('computeExclusion', () => {
    it('includes all optional extensions except nukelab-integration by default', () => {
        const { excluded, notes } = computeExclusion(BROWSER, {});
        expect(excluded).toEqual(['nukelab-integration']);
        const included = BROWSER.filter((name) => !excluded.includes(name));
        expect(included).toEqual(BROWSER.filter((name) => name !== 'nukelab-integration'));
        expect(notes.some((note) => note.includes('excluded by default'))).toBe(true);
    });

    it('exports the allow-list tokens without plugin profiles', () => {
        expect(ALL).toBe('all');
        expect(NONE).toBe('none');
        expect(extensionSetModule).not.toHaveProperty('PLUGIN_PROFILES');
    });

    it('excludes nothing by default for apps without default-off extensions', () => {
        const { excluded } = computeExclusion(ELECTRON, {});
        expect(excluded).toEqual([]);
    });

    it('treats empty selection variables like unset', () => {
        const { excluded } = computeExclusion(BROWSER, { NUKE_EXTENSIONS: '', NUKE_EXCLUDE_EXTENSIONS: '  ' });
        expect(excluded).toEqual(['nukelab-integration']);
    });

    it('notes when a deny-listed extension is already excluded by default', () => {
        const { excluded, notes } = computeExclusion(BROWSER, { NUKE_EXCLUDE_EXTENSIONS: 'nukelab-integration' });
        expect(excluded).toEqual(['nukelab-integration']);
        expect(notes.some((note) => note.includes('already excluded by default'))).toBe(true);
    });

    it('drops dependents when their local dependency is excluded', () => {
        const { excluded, notes } = computeExclusion(BROWSER, { NUKE_EXCLUDE_EXTENSIONS: 'nuke-visualizer' });
        expect(excluded).toEqual(expect.arrayContaining(['nuke-visualizer', 'openmc-studio', 'nukelab-integration']));
        expect(notes.some((note) => note.includes('openmc-studio'))).toBe(true);
    });

    it('keeps only the allow-listed extensions and pulls in their closure', () => {
        const { excluded, notes } = computeExclusion(BROWSER, { NUKE_EXTENSIONS: 'nuke-notebook,nuke-python,openmc-studio' });
        expect(excluded).toEqual(expect.arrayContaining(['nuke-docs', 'nuke-fileinfo', 'nuke-sysmon', 'nukelab-integration']));
        expect(excluded).not.toContain('openmc-studio');
        expect(excluded).not.toContain('nuke-notebook');
        expect(excluded).not.toContain('nuke-python');
        expect(excluded).not.toContain('nuke-visualizer');
        expect(notes.some((note) => note.includes('nuke-visualizer'))).toBe(true);
    });

    it('opts nukelab-integration in via the allow-list', () => {
        const { excluded } = computeExclusion(BROWSER, { NUKE_EXTENSIONS: 'all' });
        expect(excluded).toEqual([]);
    });

    it('expands `all` to the extensions the app actually depends on', () => {
        const { excluded, notes } = computeExclusion(ELECTRON, { NUKE_EXTENSIONS: 'all' });
        expect(excluded).toEqual([]);
        expect(notes).toEqual([]);
    });

    it('prunes all optional extensions with NUKE_EXTENSIONS=none', () => {
        const { excluded, notes } = computeExclusion(BROWSER, { NUKE_EXTENSIONS: 'none' });
        expect(excluded).toEqual(BROWSER);
        expect(notes.some((note) => note.includes('NUKE_EXTENSIONS=none'))).toBe(true);
    });

    it('rejects none combined with other extensions or all', () => {
        expect(() => computeExclusion(BROWSER, { NUKE_EXTENSIONS: 'none,nuke-notebook' })).toThrow(/none.*cannot be combined/);
        expect(() => computeExclusion(BROWSER, { NUKE_EXTENSIONS: 'all,none' })).toThrow(/none.*cannot be combined/);
        expect(() => computeExclusion(BROWSER, { NUKE_EXTENSIONS: 'none', NUKE_EXCLUDE_EXTENSIONS: 'nuke-notebook' })).not.toThrow();
    });

    it('writes a required-only extension-set manifest for NUKE_EXTENSIONS=none', () => {
        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-extension-set-'));
        try {
            fs.writeFileSync(
                path.join(tempRoot, 'package.json'),
                JSON.stringify(
                    {
                        name: 'temp-app',
                        dependencies: Object.fromEntries(BROWSER.map((name) => [name, '1.0.0']))
                    },
                    null,
                    4
                ) + '\n',
                'utf-8'
            );
            const script = path.resolve(process.cwd(), 'scripts/with-extension-set.js');
            const result = spawnSync(process.execPath, [script, tempRoot, 'node -e 0'], {
                cwd: tempRoot,
                env: { ...process.env, NUKE_EXTENSIONS: 'none', NUKE_EXCLUDE_EXTENSIONS: '' },
                encoding: 'utf-8'
            });
            expect(result.status, `stderr:\n${result.stderr}\nstdout:\n${result.stdout}`).toBe(0);
            const manifest = JSON.parse(fs.readFileSync(path.join(tempRoot, 'lib', 'extension-set.json'), 'utf-8'));
            expect(manifest).toEqual({
                version: 1,
                included: [...REQUIRED],
                excluded: BROWSER
            });
            expect(manifest.included).toEqual(['nuke-core', 'nuke-essentials']);
        } finally {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    it('parses comma-separated lists with whitespace', () => {
        const { excluded } = computeExclusion(BROWSER, { NUKE_EXCLUDE_EXTENSIONS: ' nukelab-integration , nuke-sysmon ' });
        expect(excluded).toEqual(expect.arrayContaining(['nukelab-integration', 'nuke-sysmon']));
    });

    it('throws on unknown extension names', () => {
        expect(() => computeExclusion(BROWSER, { NUKE_EXTENSIONS: 'moose-studio' })).toThrow(/Unknown extension "moose-studio"/);
        expect(() => computeExclusion(BROWSER, { NUKE_EXCLUDE_EXTENSIONS: 'moose-studio' })).toThrow(/Unknown extension/);
    });

    it('ignores valid extensions that the app does not depend on', () => {
        const { excluded, notes } = computeExclusion(ELECTRON, { NUKE_EXCLUDE_EXTENSIONS: 'nukelab-integration' });
        expect(excluded).toEqual([]);
        expect(notes.some((note) => note.includes('not a dependency'))).toBe(true);
    });
});
