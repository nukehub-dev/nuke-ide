// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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
 * Build-aware docs visibility.
 *
 * `scripts/with-extension-set.js` writes `lib/extension-set.json` for the
 * selected app build. The docs server uses it to keep excluded extensions out
 * of the nav and search while still serving their content (so product pages
 * that cross-link an excluded extension do not 404). A missing manifest means
 * a plain source checkout: every docs folder stays visible.
 *
 * @module nuke-docs/node
 */

import * as fs from 'fs';

/**
 * Curated docs navigation labels and order. The README title stays the page
 * heading; the sidebar uses the product name so entries read consistently.
 */
export const DOCS_ROOT_LABELS: Readonly<Record<string, string>> = {
    '/product': 'NukeIDE',
    '/nuke-core': 'Nuke Core',
    '/nuke-cad': 'Nuke CAD',
    '/openmc-studio': 'OpenMC Studio',
    '/festim-studio': 'FESTIM Studio',
    '/openfoam-studio': 'OpenFOAM Studio',
    '/nuke-visualizer': 'Nuke Visualizer',
    '/nuke-ai': 'NukeAI',
    '/nuke-docs': 'Docs Extension'
};

const DOCS_ROOT_ORDER = Object.keys(DOCS_ROOT_LABELS);

/** Consistent labels for the standard docs subdirectories. */
export const DOCS_DIRECTORY_LABELS: Readonly<Record<string, string>> = {
    user: 'User Guide',
    dev: 'Developer Guide'
};

/** User guides sort before developer guides inside every extension. */
const DOCS_DIRECTORY_ORDER: Readonly<Record<string, number>> = {
    user: 10,
    dev: 20
};

/** Sidebar label for one docs root, falling back to the discovered title. */
export function docsRootLabel(prefix: string, fallback: string): string {
    return DOCS_ROOT_LABELS[prefix] ?? fallback;
}

/** Sidebar label for a standard subdirectory, falling back to its title. */
export function docsDirectoryLabel(name: string, fallback: string): string {
    return DOCS_DIRECTORY_LABELS[name] ?? fallback;
}

/** Sort rank for a standard subdirectory; undefined keeps the title order. */
export function docsDirectoryOrder(name: string): number | undefined {
    return DOCS_DIRECTORY_ORDER[name];
}

/** Sort docs roots by the curated product order, then alphabetically. */
export function orderDocsRoots(prefixes: readonly string[]): string[] {
    const rank = new Map(DOCS_ROOT_ORDER.map((prefix, index) => [prefix, index]));
    return [...prefixes].sort((left, right) => {
        const leftRank = rank.get(left) ?? Number.MAX_SAFE_INTEGER;
        const rightRank = rank.get(right) ?? Number.MAX_SAFE_INTEGER;
        return leftRank === rightRank ? left.localeCompare(right) : leftRank - rightRank;
    });
}

/** Minimal shape of the generated build manifest. */
export interface DocsExtensionSetManifest {
    version?: number;
    included?: unknown;
    excluded?: unknown;
}

/** Parse the included extension names from a build manifest. */
export function parseDocsExtensionSet(raw: unknown): Set<string> | undefined {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return undefined;
    }
    const included = (raw as DocsExtensionSetManifest).included;
    if (!Array.isArray(included)) {
        return undefined;
    }
    const names = included
        .filter((name): name is string => typeof name === 'string')
        .map((name) => name.trim())
        .filter((name) => name.length > 0);
    return new Set(names);
}

/** Read the build manifest; `undefined` means "no manifest, show everything". */
export function readDocsExtensionSet(filePath: string): Set<string> | undefined {
    try {
        return parseDocsExtensionSet(JSON.parse(fs.readFileSync(filePath, 'utf-8')));
    } catch {
        return undefined;
    }
}

/**
 * Filter the docs roots used for nav/search. `/product` is always visible;
 * extension roots stay only when the build manifest includes them.
 */
export function filterDocsPaths(
    paths: Readonly<Record<string, string>>,
    included: ReadonlySet<string> | undefined
): Record<string, string> {
    if (included === undefined) {
        return { ...paths };
    }
    return Object.fromEntries(Object.entries(paths).filter(([prefix]) => prefix === '/product' || included.has(prefix.slice(1))));
}
