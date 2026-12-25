// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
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
 * Active Open VSX plugin profile helpers.
 *
 * Profiles answer two independent questions:
 *
 * - Native notebook execution: `native` (default) and `native-with-python`
 *   replace the Jupyter plugin route with Nuke Notebook's local Python
 *   execution; `legacy` and `bridge` retain the compatibility Jupyter route.
 * - Nuke Python visible editor actions: `bridge` and `native` only. `legacy`
 *   and `native-with-python` retain the Microsoft Python plugin as the visible
 *   editor-action owner (avoiding duplicate controls), while `minimal` prunes
 *   optional native extensions. Explicit Nuke Python commands stay available
 *   in the palette and Tools → Python menu regardless of profile.
 */

export const NUKE_PLUGIN_PROFILES = ['legacy', 'bridge', 'native', 'native-with-python', 'minimal'] as const;

export type NukePluginProfile = (typeof NUKE_PLUGIN_PROFILES)[number];

/**
 * Normalize an environment value consistently with the build and launch
 * scripts. Unset/empty/whitespace resolves to the native default; unknown
 * values fail with an actionable error instead of silently falling back.
 */
export function normalizePluginProfile(value: string | undefined): NukePluginProfile {
    const normalized = (value || '').trim().toLowerCase();
    if (!normalized) {
        return 'native';
    }
    if (!(NUKE_PLUGIN_PROFILES as readonly string[]).includes(normalized)) {
        throw new Error(
            `Unknown plugin profile "${String(value ?? '')}". Known profiles: ${NUKE_PLUGIN_PROFILES.join(', ')}. ` +
                'Set NUKE_PLUGIN_PROFILE to one of these values, or leave it unset to use native.'
        );
    }
    return normalized as NukePluginProfile;
}

/** True when the profile replaces the Jupyter plugin route with native notebook execution. */
export function isNativeNotebookExecutionProfile(profile: string | undefined): boolean {
    const normalized = normalizePluginProfile(profile);
    return normalized === 'native' || normalized === 'native-with-python';
}

/**
 * True when Nuke Python owns visible Python editor actions (toolbar and
 * context menu). Legacy and native-with-python keep the Microsoft Python
 * plugin in charge; minimal prunes optional native extensions.
 */
export function isNukePythonActionOwnerProfile(profile: string | undefined): boolean {
    const normalized = normalizePluginProfile(profile);
    return normalized === 'bridge' || normalized === 'native';
}
