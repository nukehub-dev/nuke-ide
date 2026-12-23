// @ts-check
/**
 * Stage a verified plugin profile for Electron packaging.
 *
 * Reads NUKE_PLUGIN_PROFILE (default legacy), stages `plugins/` into
 * `applications/electron/.plugins-profile` through `plugin-profiles.js`, and
 * checks the Electron extension-set manifest still includes the extensions the
 * profile requires. electron-builder copies the staged directory into
 * `resources/app/plugins`; `electron-main.js` then reads its manifest as the
 * authoritative runtime profile.
 */
const fs = require('fs');
const path = require('path');
const { normalizeProfileName, stagePluginDirectory } = require('./plugin-profiles.js');
const { PLUGIN_PROFILES, REQUIRED } = require('./with-extension-set.js');

const repoRoot = path.resolve(__dirname, '..');

function readExtensionSet(appDir) {
    const pathToSet = path.join(appDir, 'lib', 'extension-set.json');
    if (!fs.existsSync(pathToSet)) {
        return undefined;
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(pathToSet, 'utf-8'));
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.included)) {
            throw new Error('included must be an array');
        }
        return parsed;
    } catch (error) {
        throw new Error(
            `Invalid Electron extension-set manifest at ${pathToSet}: ${error instanceof Error ? error.message : String(error)}`
        );
    }
}

function checkProfileExtensionCompatibility(profile, appDir) {
    const contract = PLUGIN_PROFILES[profile];
    if (!contract) {
        throw new Error(`Unknown Electron plugin profile "${profile}". Known profiles: ${Object.keys(PLUGIN_PROFILES).join(', ')}`);
    }
    const required = contract.requiredExtensions || [];
    const minimal = contract.minimal === true;
    if (!minimal && required.length === 0) {
        return;
    }
    const manifest = readExtensionSet(appDir);
    if (!manifest) {
        throw new Error(
            `Cannot verify Electron extension compatibility for profile "${profile}": ${path.join(appDir, 'lib', 'extension-set.json')} is missing. ` +
                'Rebuild the Electron app with build:electron(:prod) before packaging.'
        );
    }
    const included = manifest.included.filter((/** @type {unknown} */ extension) => typeof extension === 'string');
    if (minimal) {
        const allowed = new Set(REQUIRED);
        const missingRequired = REQUIRED.filter((extension) => !included.includes(extension));
        if (missingRequired.length > 0) {
            throw new Error(
                `Profile "minimal" requires the required extensions ${missingRequired.join(', ')} in the Electron extension set. ` +
                    'Rebuild with NUKE_PLUGIN_PROFILE=minimal and a compatible extension selection.'
            );
        }
        const unexpected = included.filter((extension) => !allowed.has(extension));
        if (unexpected.length > 0) {
            throw new Error(
                `Profile "minimal" requires a pruned extension set containing only ${REQUIRED.join(', ')}; ` +
                    `found additional extensions: ${unexpected.join(', ')}. Rebuild with NUKE_PLUGIN_PROFILE=minimal and no NUKE_EXTENSIONS override.`
            );
        }
        return;
    }
    const missing = required.filter((extension) => !included.includes(extension));
    if (missing.length > 0) {
        throw new Error(
            `Profile "${profile}" requires ${missing.join(', ')} but the Electron extension set excludes them. ` +
                `Rebuild with NUKE_PLUGIN_PROFILE=${profile} and a compatible extension selection.`
        );
    }
}

function main() {
    const rawProfile = process.env.NUKE_PLUGIN_PROFILE;
    const profile = normalizeProfileName(rawProfile) || 'legacy';
    const appDir = path.join(repoRoot, 'applications', 'electron');
    const sourceDir = path.join(repoRoot, 'plugins');
    const outDir = path.join(appDir, '.plugins-profile');
    const rootPackagePath = path.join(repoRoot, 'package.json');
    checkProfileExtensionCompatibility(profile, appDir);
    if (!fs.existsSync(sourceDir)) {
        throw new Error(`Downloaded plugin directory does not exist: ${sourceDir}. Run "yarn download:plugins" before packaging.`);
    }
    const manifest = stagePluginDirectory(profile, rootPackagePath, sourceDir, outDir);
    console.log(`[stage-electron-plugins] staged ${manifest.plugins.length} plugins for profile "${manifest.profile}" into ${outDir}`);
}

if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(`[stage-electron-plugins] ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    }
}

module.exports = { main, checkProfileExtensionCompatibility };
