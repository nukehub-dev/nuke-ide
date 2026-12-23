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
 * Nuke Python preferences.
 *
 * Only durable user defaults live here; execution arguments are passed as a
 * structured argv array and never interpolated through a shell.
 *
 * @module nuke-python/browser
 */

import { interfaces } from '@theia/core/shared/inversify';
import {
    createPreferenceProxy,
    PreferenceProxy,
    PreferenceScope,
    PreferenceService,
    PreferenceSchema,
    PreferenceContribution
} from '@theia/core/lib/common/preferences';

/** Preference schema for Nuke Python settings. */
export const NukePythonPreferenceSchema: PreferenceSchema = {
    properties: {
        'nuke.python.arguments': {
            type: 'array',
            default: [],
            items: { type: 'string' },
            description:
                'Default arguments passed to Python files run with Nuke Python: Run Python File. ' +
                'Arguments are passed as a structured argv array without shell interpolation.'
        },
        'nuke.python.basedPyright.serverPath': {
            type: 'string',
            default: '',
            scope: PreferenceScope.User,
            restricted: true,
            description:
                'Optional absolute path to an IDE-owned BasedPyright language server executable for the experimental ' +
                'Nuke Python language server. Only user scope applies; workspace settings are ignored.'
        }
    }
};

/** Typed configuration interface mirroring the preference schema. */
export interface NukePythonConfiguration {
    /** Default structured command-line arguments for Python file runs. */
    'nuke.python.arguments': string[];
    /** Optional user-scope path to an IDE-owned BasedPyright language server executable. */
    'nuke.python.basedPyright.serverPath': string;
}

/** Symbol used to bind the {@link PreferenceContribution} for Nuke Python. */
export const NukePythonPreferenceContribution = Symbol('NukePythonPreferenceContribution');
/** Symbol used to bind the typed {@link PreferenceProxy} for Nuke Python. */
export const NukePythonPreferences = Symbol('NukePythonPreferences');
/** Typed preference proxy for reading Nuke Python settings. */
export type NukePythonPreferences = PreferenceProxy<NukePythonConfiguration>;

/**
 * Create a typed preference proxy for Nuke Python settings.
 */
export function createNukePythonPreferences(
    preferences: PreferenceService,
    schema: PreferenceSchema = NukePythonPreferenceSchema
): NukePythonPreferences {
    return createPreferenceProxy(preferences, schema);
}

/**
 * Bind Nuke Python preferences into the Inversify container.
 */
export function bindNukePythonPreferences(bind: interfaces.Bind): void {
    bind(NukePythonPreferences)
        .toDynamicValue((ctx) => {
            const preferences = ctx.container.get<PreferenceService>(PreferenceService);
            const contribution = ctx.container.get<PreferenceContribution>(NukePythonPreferenceContribution);
            return createNukePythonPreferences(preferences, contribution.schema);
        })
        .inSingletonScope();
    bind(NukePythonPreferenceContribution).toConstantValue({ schema: NukePythonPreferenceSchema });
    bind(PreferenceContribution).toService(NukePythonPreferenceContribution);
}
