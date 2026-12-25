// @ts-check
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

const read = (relativePath) => fs.readFileSync(path.resolve(process.cwd(), relativePath), 'utf-8');

/** Extract the literal `run: |` shell block for a named workflow step (dedented to column 0). */
function extractStepRunScript(workflow, stepName) {
    const lines = workflow.split('\n');
    const nameIndex = lines.findIndex((line) => line.trim() === `- name: ${stepName}`);
    if (nameIndex < 0) {
        throw new Error(`workflow step not found: ${stepName}`);
    }
    let runIndex = -1;
    let runIndent = -1;
    for (let index = nameIndex + 1; index < lines.length; index++) {
        const line = lines[index];
        const indent = (line.match(/^ */) || [''])[0].length;
        if (line.trim() && indent <= 6) {
            break;
        }
        const match = line.match(/^(\s*)run:\s*\|\s*$/);
        if (match) {
            runIndex = index;
            runIndent = match[1].length;
            break;
        }
    }
    if (runIndex < 0) {
        throw new Error(`run block not found for workflow step: ${stepName}`);
    }
    const block = [];
    for (let index = runIndex + 1; index < lines.length; index++) {
        const line = lines[index];
        const indent = (line.match(/^ */) || [''])[0].length;
        if (line.trim() && indent <= runIndent) {
            break;
        }
        block.push(line);
    }
    const nonEmpty = block.filter((line) => line.trim());
    if (nonEmpty.length === 0) {
        throw new Error(`empty run block for workflow step: ${stepName}`);
    }
    const baseIndent = Math.min(...nonEmpty.map((line) => (line.match(/^ */) || [''])[0].length));
    return block.map((line) => (line.trim() ? line.slice(baseIndent) : '')).join('\n') + '\n';
}

function writeExecutable(directory, name, source) {
    const file = path.join(directory, name);
    fs.writeFileSync(file, source, { mode: 0o755 });
    fs.chmodSync(file, 0o755);
    return file;
}

function writeWorkspaceFixtures(root) {
    const files = [
        'extensions/nuke-cad/tests/python/test_a.py',
        'extensions/nuke-cad/tests/python/test_f.py',
        'extensions/nuke-cad/tests/python/test_k.py',
        'extensions/nuke-cad/tests/python/test_material_cards.py',
        'extensions/nuke-cad/tests/python/test_mesh_basic.py',
        'extensions/nuke-cad/tests/python/test_microstructure_service.py',
        'extensions/nuke-cad/tests/python/test_n.py',
        'extensions/festim-studio/tests/python/.keep',
        'extensions/nuke-notebook/tests/python/.keep',
        'extensions/nuke-python/tests/python/.keep',
        'extensions/nuke-visualizer/tests/python/.keep',
        'extensions/openmc-studio/tests/python/.keep',
        'extensions/openfoam-studio/tests/python/.keep',
        'tests/e2e/.keep'
    ];
    for (const file of files) {
        const target = path.join(root, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, '# fixture\n');
    }
}

function fakeNodeScript(body) {
    return `#!${process.execPath}\n${body}`;
}

describe('Docker workflow plugin profile coverage', () => {
    it('builds and smokes legacy and native profiles through a profile matrix', () => {
        const workflow = read('.github/workflows/docker.yml');
        expect(workflow).toMatch(/fail-fast:\s*false/);
        expect(workflow).toMatch(/plugin_profile:\s*legacy\s*\n\s*mismatch_profile:\s*native/);
        expect(workflow).toMatch(/plugin_profile:\s*native\s*\n\s*mismatch_profile:\s*legacy/);
        expect(workflow).toContain('snapshot_artifact: dependency-snapshot\n');
        expect(workflow).toContain('snapshot_artifact: dependency-snapshot-native\n');
        expect(workflow).toContain('IMAGE: nuke-ide:${{ matrix.plugin_profile }}');
        expect(workflow).toContain('NUKE_PLUGIN_PROFILE: ${{ matrix.plugin_profile }}');
        expect(workflow).toContain('--build-arg NUKE_PLUGIN_PROFILE="$NUKE_PLUGIN_PROFILE"');
        expect(workflow).toContain('-e NUKE_PLUGIN_PROFILE="$NUKE_PLUGIN_PROFILE"');
        expect(workflow).toContain('name: ${{ matrix.snapshot_artifact }}');
    });

    it('verifies runtime profile matching, fail-closed mismatch, and profile plugin inventory', () => {
        const workflow = read('.github/workflows/docker.yml');
        expect(workflow).toContain('check-runtime --dir ../../plugins --extension-set ./lib/extension-set.json');
        expect(workflow).toContain('does not match the deployed plugin profile');
        expect(workflow).toContain('printf "%s" "$NUKE_PLUGIN_PROFILE"');
        expect(workflow).toMatch(/ms-\(python\|toolsai\)/);
        expect(workflow).toContain('ms-python.python');
        expect(workflow).toContain('ms-toolsai.jupyter');
        expect(workflow).toContain('vscode.ipynb');
        expect(workflow).toContain('vscode.builtin-notebook-renderers');
        expect(workflow).toContain('pkief.material-icon-theme');
        expect(workflow).toContain('notebookExecution !== true');
        expect(workflow).toContain('notebookExecution !== false');
        expect(workflow).toContain('Smoke test the IDE server');
        expect(workflow).toMatch(/docker run -d -[^\n]*-e NUKE_PLUGIN_PROFILE="\$NUKE_PLUGIN_PROFILE"/);
    });

    it('keeps scheduled failure reporting and native product defaults', () => {
        const workflow = read('.github/workflows/docker.yml');
        expect(workflow).toContain('needs: [build-and-smoke-test]');
        expect(workflow).toContain("if: failure() && github.event_name == 'schedule'");
        expect(workflow).toContain("const title = 'Weekly docker smoke build failed';");
        expect(workflow).toContain("const labels = ['ci', 'upstream-regression'];");

        const dockerfile = read('applications/docker/Dockerfile');
        const profileDefaults = dockerfile.match(/^ARG NUKE_PLUGIN_PROFILE=.+$/gm) || [];
        expect(profileDefaults).toEqual(['ARG NUKE_PLUGIN_PROFILE=native', 'ARG NUKE_PLUGIN_PROFILE=native']);

        const compose = read('applications/docker/compose.yml');
        const forwardedDefaults = compose.match(/NUKE_PLUGIN_PROFILE: \$\{NUKE_PLUGIN_PROFILE:-native\}/g) || [];
        expect(forwardedDefaults).toHaveLength(2);

        const pluginProfiles = read('scripts/plugin-profiles.js');
        expect(pluginProfiles).toContain("const DEFAULT_PROFILE = 'native';");
        expect(pluginProfiles).toContain("const DEFAULT_DOWNLOAD_PROFILE = 'native';");
    });

    it('caches profile-native plugins for all Electron packaging platforms', () => {
        const workflow = read('.github/workflows/build.yml');
        const pluginCacheKeys = workflow
            .split('\n')
            .filter((line) => line.includes('plugins-v') && line.trim().startsWith('key:'))
            .map((line) => line.trim());
        expect(pluginCacheKeys).toHaveLength(3);
        for (const key of pluginCacheKeys) {
            expect(key).toContain('-plugins-v4-');
            expect(key).toContain("${{ env.NUKE_PLUGIN_PROFILE || 'native' }}");
            expect(key).not.toContain('legacy');
            expect(key).toContain("${{ hashFiles('package.json', 'scripts/compatibility-plugins.json') }}");
        }
        expect(workflow).not.toContain("|| 'legacy'");
    });

    it.skipIf(process.platform === 'win32')(
        'executes the extension pytest suite through stdin heredocs with correct Docker shell argument handling',
        () => {
            const workflow = read('.github/workflows/docker.yml');
            const hostScript = extractStepRunScript(workflow, 'Run extension test suite in image');
            expect(hostScript).toContain('"$IMAGE" -se <<\'PYTEST_SUITE\'');
            expect(hostScript).not.toContain('--entrypoint /bin/bash "$IMAGE" -c');

            const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-docker-workflow-'));
            try {
                const workspace = path.join(tempRoot, 'workspace');
                const hostBin = path.join(tempRoot, 'host-bin');
                const containerBin = path.join(tempRoot, 'container-bin');
                const captureDir = path.join(tempRoot, 'capture');
                fs.mkdirSync(workspace, { recursive: true });
                fs.mkdirSync(hostBin, { recursive: true });
                fs.mkdirSync(containerBin, { recursive: true });
                fs.mkdirSync(captureDir, { recursive: true });
                writeWorkspaceFixtures(workspace);

                writeExecutable(
                    hostBin,
                    'docker',
                    fakeNodeScript(`const fs = require('node:fs');
const path = require('node:path');
const argv = process.argv.slice(2);
const out = process.env.DOCKER_CAPTURE_DIR;
fs.writeFileSync(path.join(out, 'argv.json'), JSON.stringify(argv));
if (argv.includes('-i')) {
    fs.writeFileSync(path.join(out, 'stdin.sh'), fs.readFileSync(0, 'utf8'));
}
`)
                );

                const hostScriptPath = path.join(tempRoot, 'run-step.sh');
                fs.writeFileSync(hostScriptPath, hostScript);
                const host = spawnSync('bash', [hostScriptPath], {
                    cwd: workspace,
                    env: {
                        ...process.env,
                        PATH: `${hostBin}:${process.env.PATH || ''}`,
                        NUKE_PLUGIN_PROFILE: 'native',
                        IMAGE: 'nuke-ide:native',
                        DOCKER_CAPTURE_DIR: captureDir
                    },
                    encoding: 'utf8'
                });
                expect(host.status, `host stderr:\n${host.stderr}\nstdout:\n${host.stdout}`).toBe(0);
                expect(host.stderr).not.toContain('here-document');

                const argv = JSON.parse(fs.readFileSync(path.join(captureDir, 'argv.json'), 'utf8'));
                expect(argv).toEqual(
                    expect.arrayContaining([
                        'run',
                        '--rm',
                        '-i',
                        '-e',
                        'NUKE_PLUGIN_PROFILE=native',
                        '-w',
                        '/opt/nuke-ide',
                        '--entrypoint',
                        '/bin/bash',
                        'nuke-ide:native',
                        '-se'
                    ])
                );
                expect(argv).not.toContain('-c');
                const containerScript = fs.readFileSync(path.join(captureDir, 'stdin.sh'), 'utf8');
                expect(containerScript).toContain("pip install -q pytest\npython - <<'PY'\n");
                expect(containerScript.trimEnd().endsWith('done')).toBe(true);
                expect(containerScript).not.toContain('PYTEST_SUITE');
                expect(containerScript).toContain('python -m pytest -q $d || exit 1');

                const pythonLog = path.join(tempRoot, 'python.log');
                const pythonStdin = path.join(tempRoot, 'python-stdin.py');
                const pipLog = path.join(tempRoot, 'pip.log');
                writeExecutable(
                    containerBin,
                    'python',
                    fakeNodeScript(`const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '-') {
    fs.writeFileSync(process.env.FAKE_PYTHON_STDIN, fs.readFileSync(0, 'utf8'));
} else {
    fs.appendFileSync(process.env.FAKE_PYTHON_LOG, JSON.stringify(args) + '\\n');
}
`)
                );
                writeExecutable(
                    containerBin,
                    'pip',
                    fakeNodeScript(`const fs = require('node:fs');
fs.appendFileSync(process.env.FAKE_PIP_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');
`)
                );

                const containerScriptPath = path.join(tempRoot, 'container-script.sh');
                fs.writeFileSync(containerScriptPath, containerScript);
                const container = spawnSync('bash', [containerScriptPath], {
                    cwd: workspace,
                    env: {
                        ...process.env,
                        PATH: `${containerBin}:${process.env.PATH || ''}`,
                        FAKE_PYTHON_LOG: pythonLog,
                        FAKE_PYTHON_STDIN: pythonStdin,
                        FAKE_PIP_LOG: pipLog
                    },
                    encoding: 'utf8'
                });
                expect(container.status, `container stderr:\n${container.stderr}\nstdout:\n${container.stdout}`).toBe(0);
                expect(container.stderr).not.toContain('here-document');
                expect(JSON.parse(fs.readFileSync(pipLog, 'utf8').trim())).toEqual(['install', '-q', 'pytest']);

                const inlinePython = fs.readFileSync(pythonStdin, 'utf8');
                expect(inlinePython).toContain('import importlib.util, sys\n');
                expect(inlinePython).not.toMatch(/^\s+import /m);
                expect(inlinePython).toContain('    sys.exit("Docker image is missing notebook dependencies: "');
                expect(inlinePython).not.toContain('IndentationError');

                const pytestCalls = fs
                    .readFileSync(pythonLog, 'utf8')
                    .trim()
                    .split('\n')
                    .map((line) => JSON.parse(line));
                expect(pytestCalls).toHaveLength(10);
                for (const args of pytestCalls) {
                    expect(args.slice(0, 3)).toEqual(['-m', 'pytest', '-q']);
                }
                expect(pytestCalls.flat()).toEqual(expect.arrayContaining(['extensions/festim-studio/tests/python', 'tests/e2e']));
            } finally {
                fs.rmSync(tempRoot, { recursive: true, force: true });
            }
        }
    );
});
