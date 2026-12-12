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
 * OpenFOAM Studio user preferences.
 *
 * The recent-project list and the fixed OpenFOAM source script are persisted
 * here; case parameters, run settings, and sweep plans live in the project
 * state or stay session-local.
 *
 * @module openfoam-studio/browser
 */

import { PreferenceContribution, PreferenceSchema, PreferenceScope } from '@theia/core/lib/common/preferences';

/** Maximum number of recent `.nuke-openfoam` paths kept per user. */
export const OPENFOAM_MAX_RECENT_PROJECTS = 8;

/** Preference id for the ESI OpenFOAM `etc/bashrc` sourced before Python spawns. */
export const OPENFOAM_BASHRC_PREFERENCE = 'openfoamStudio.bashrc';

/** Preference id for the globally selected logical toolchain. */
export const OPENFOAM_TOOLCHAIN_PREFERENCE = 'openfoamStudio.toolchain';

/** Sentinel selecting the managed current/detected toolchain automatically. */
export const OPENFOAM_TOOLCHAIN_AUTO = 'auto';

/** Preference id for the maximum local run duration in seconds. */
export const OPENFOAM_RUN_TIMEOUT_PREFERENCE = 'openfoamStudio.runTimeoutSeconds';

/** Default maximum local run duration in seconds. */
export const OPENFOAM_DEFAULT_RUN_TIMEOUT_SECONDS = 3600;

/** Maximum local run duration in seconds (seven days). */
export const OPENFOAM_MAX_RUN_TIMEOUT_SECONDS = 7 * 24 * 3600;

/** Preference schema for OpenFOAM Studio settings. */
export const OpenFOAMPreferenceSchema: PreferenceSchema = {
    properties: {
        'openfoamStudio.recentProjects': {
            type: 'array',
            default: [],
            uniqueItems: true,
            items: { type: 'string' },
            description: 'Recently opened OpenFOAM Studio project files, newest first.'
        },
        [OPENFOAM_BASHRC_PREFERENCE]: {
            type: 'string',
            default: '',
            scope: PreferenceScope.User,
            description:
                'Path to the ESI OpenFOAM etc/bashrc sourced before every OpenFOAM Studio Python spawn. Leave empty to inherit the IDE process environment.'
        },
        [OPENFOAM_TOOLCHAIN_PREFERENCE]: {
            type: 'string',
            default: OPENFOAM_TOOLCHAIN_AUTO,
            scope: PreferenceScope.User,
            description:
                'Logical OpenFOAM toolchain id selected for this IDE, used when a project has no pin. Set `auto` to use the managed current selection.'
        },
        [OPENFOAM_RUN_TIMEOUT_PREFERENCE]: {
            type: 'number',
            default: OPENFOAM_DEFAULT_RUN_TIMEOUT_SECONDS,
            minimum: 1,
            maximum: OPENFOAM_MAX_RUN_TIMEOUT_SECONDS,
            scope: PreferenceScope.User,
            description:
                'Maximum seconds a local OpenFOAM run may run before the backend terminates it. Defaults to 3600 (one hour); the maximum is 604800 (seven days).'
        }
    }
};

/** Preference contribution bound in the frontend module. */
export const OpenFOAMPreferenceContribution = Symbol('OpenFOAMPreferenceContribution');

/** The OpenFOAM Studio preference schema contribution. */
export function createOpenFOAMPreferenceContribution(): PreferenceContribution {
    return { schema: OpenFOAMPreferenceSchema };
}
