// @ts-check
/**
 * Stage a verified plugin directory for Electron packaging.
 *
 * Stages `plugins/` into `applications/electron/.plugins-staged` through
 * `plugin-inventory.js`, writes its `.nuke-plugins.json` manifest, and checks
 * the Electron extension-set manifest. electron-builder copies the staged
 * directory into `resources/app/plugins`; the Electron runtime then reads its
 * manifest as the authoritative plugin inventory.
 */
const fs = require('fs');
const path = require('path');
const { downloadPluginsCommand, stagePluginDirectory, validateExtensionSet } = require('./plugin-inventory.js');

const repoRoot = path.resolve(__dirname, '..');

/**
 * @param {string | undefined} manifestPath
 * @param {string | undefined} appDir
 */
function resolveExtensionSetPath(manifestPath, appDir) {
    if (manifestPath) {
        const resolved = path.resolve(manifestPath);
        return resolved.endsWith('.json') ? resolved : path.join(resolved, 'lib', 'extension-set.json');
    }
    if (appDir) {
        return path.join(path.resolve(appDir), 'lib', 'extension-set.json');
    }
    throw new Error('Extension-set manifest path or Electron app directory is required.');
}

/**
 * Validate the Electron extension-set manifest.
 *
 * @param {string | undefined} manifestPath
 * @param {string} [appDir]
 */
function checkExtensionSet(manifestPath, appDir) {
    const resolved = resolveExtensionSetPath(manifestPath, appDir);
    if (!fs.existsSync(resolved)) {
        throw new Error(
            `Extension-set manifest is missing at ${resolved}. ` +
                `Rebuild the Electron app with build:electron(:prod) before packaging (${path.basename(resolved)} is missing).`
        );
    }
    return validateExtensionSet(resolved);
}

function main() {
    const appDir = path.join(repoRoot, 'applications', 'electron');
    const sourceDir = path.join(repoRoot, 'plugins');
    const outDir = path.join(appDir, '.plugins-staged');
    const rootPackagePath = path.join(repoRoot, 'package.json');
    const manifestPath = path.join(appDir, 'lib', 'extension-set.json');
    checkExtensionSet(manifestPath, appDir);
    if (!fs.existsSync(sourceDir)) {
        throw new Error(`Downloaded plugin directory does not exist: ${sourceDir}. Run "${downloadPluginsCommand()}" before packaging.`);
    }
    const manifest = stagePluginDirectory(rootPackagePath, sourceDir, outDir);
    console.log(`[stage-electron-plugins] staged ${manifest.plugins.length} plugins into ${outDir}`);
}

if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(`[stage-electron-plugins] ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    }
}

module.exports = { main, checkExtensionSet };
