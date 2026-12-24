// @ts-check
/**
 * Single source of truth for the NukeIDE extension selection registry.
 *
 * `with-extension-set.js` writes `applications/<app>/lib/extension-set.json`
 * from this catalog, and `plugin-profiles.js` validates that manifest against
 * the selected plugin profile at launch and packaging time.
 */

/** Extensions every app needs; never pruned. */
const REQUIRED = ['nuke-core', 'nuke-essentials'];

/** Optional extensions mapped to their local extension dependencies. */
const OPTIONAL = {
    'nuke-ai': [],
    'nuke-docs': [],
    'nuke-fileinfo': [],
    'nuke-notebook': [],
    'nuke-python': [],
    'nuke-sysmon': [],
    'nuke-visualizer': [],
    'openmc-studio': ['nuke-visualizer'],
    'nuke-cad': [],
    'festim-studio': ['nuke-visualizer'],
    'openfoam-studio': ['nuke-visualizer'],
    'nukelab-integration': []
};

/** Optional extensions excluded unless explicitly selected (NUKE_EXTENSIONS). */
const DEFAULT_EXCLUDED = ['nukelab-integration'];

/** Allow-list token selecting every optional extension. */
const ALL = 'all';

module.exports = { REQUIRED, OPTIONAL, DEFAULT_EXCLUDED, ALL };
