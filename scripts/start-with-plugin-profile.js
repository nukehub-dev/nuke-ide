// @ts-check
/**
 * Start a Theia app with a staged plugin profile.
 *
 * With no NUKE_PLUGIN_PROFILE the app keeps its historical shared plugin
 * directory (../../plugins). With a profile set, the wrapper stages and
 * verifies a build-owned directory (.plugins-<profile> at the repo root) and
 * launches Theia against it without touching personal plugin directories.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { stagePluginDirectory } = require('./plugin-profiles.js');

function main() {
    const appDirName = process.argv[2];
    if (!appDirName) {
        throw new Error('Usage: node scripts/start-with-plugin-profile.js <browser|electron> [theia args...]');
    }
    const repoRoot = path.resolve(__dirname, '..');
    const appDir = path.resolve(repoRoot, 'applications', appDirName);
    const profile = (process.env.NUKE_PLUGIN_PROFILE || '').trim();
    let pluginsDir = path.resolve(repoRoot, 'plugins');
    if (profile) {
        const source = path.resolve(repoRoot, 'plugins');
        const out = path.resolve(repoRoot, `.plugins-${profile}`);
        if (!fs.existsSync(source)) {
            throw new Error(`No downloaded plugins at ${source}. Run "yarn download:plugins" first.`);
        }
        stagePluginDirectory(profile, path.resolve(repoRoot, 'package.json'), source, out);
        pluginsDir = out;
    }
    const relativePlugins = path.relative(appDir, pluginsDir).split(path.sep).join('/');
    const theiaBin = path.resolve(repoRoot, 'node_modules', '@theia', 'cli', 'bin', 'theia.js');
    const passthrough = process.argv.slice(3);
    const args = [theiaBin, 'start', `--plugins=local-dir:${relativePlugins}`, ...passthrough];
    const child = spawn(process.execPath, args, { cwd: appDir, stdio: 'inherit', env: process.env });
    const forward = (/** @type {NodeJS.Signals} */ signal) => child.kill(signal);
    process.on('SIGINT', () => forward('SIGINT'));
    process.on('SIGTERM', () => forward('SIGTERM'));
    child.on('exit', (code, signal) => {
        if (signal) {
            process.kill(process.pid, signal);
            return;
        }
        process.exitCode = code === null ? 1 : code;
    });
}

try {
    main();
} catch (error) {
    console.error(`[start-with-plugin-profile] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
}
