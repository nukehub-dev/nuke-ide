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
 * Preference schema and typed proxy for the reversible Nuke Notebook
 * Workbench interface.
 *
 * The preference is read when a notebook editor widget container is created.
 * Changing it never recreates or migrates an open model: a dirty notebook
 * keeps its current interface until it is closed and reopened. The default is
 * `classic`, so the stock Theia notebook surface stays available throughout
 * rollout.
 *
 * @module nuke-notebook/browser
 */

import { interfaces } from '@theia/core/shared/inversify';
import {
    createPreferenceProxy,
    PreferenceContribution,
    PreferenceProxy,
    PreferenceSchema,
    PreferenceService
} from '@theia/core/lib/common/preferences';

/** Supported notebook interface modes. */
export type NotebookInterfaceMode = 'classic' | 'workbench';

/** The preference key selecting the notebook interface. */
export const NOTEBOOK_INTERFACE_PREFERENCE = 'nuke.notebook.interface';

/** Preference schema for Nuke Notebook settings. */
export const NukeNotebookPreferenceSchema: PreferenceSchema = {
    properties: {
        [NOTEBOOK_INTERFACE_PREFERENCE]: {
            type: 'string',
            enum: ['classic', 'workbench'],
            enumDescriptions: [
                'Use the stock Theia notebook toolbar and cell layout (Classic).',
                'Use the Nuke Notebook Workbench toolbar and scoped notebook styling.'
            ],
            default: 'classic',
            description:
                'Notebook interface for standard Jupyter notebooks. Takes effect the next time a notebook is opened; ' +
                'open notebooks are never recreated or migrated.'
        }
    }
};

/** Typed configuration interface mirroring the preference schema. */
export interface NukeNotebookConfiguration {
    /** Notebook interface: `classic` (default) or `workbench`. */
    [NOTEBOOK_INTERFACE_PREFERENCE]: NotebookInterfaceMode;
}

/** Symbol used to bind the {@link PreferenceContribution} for Nuke Notebook. */
export const NukeNotebookPreferenceContribution = Symbol('NukeNotebookPreferenceContribution');
/** Symbol used to bind the typed {@link PreferenceProxy} for Nuke Notebook. */
export const NukeNotebookPreferences = Symbol('NukeNotebookPreferences');
/** Typed preference proxy for reading Nuke Notebook settings. */
export type NukeNotebookPreferences = PreferenceProxy<NukeNotebookConfiguration>;

/**
 * Normalize an untrusted preference value. Only the exact `workbench` mode
 * activates the redesigned interface; every other value falls back to the
 * safe stock `classic` surface.
 */
export function resolveNotebookInterfaceMode(value: unknown): NotebookInterfaceMode {
    return value === 'workbench' ? 'workbench' : 'classic';
}

/** Create a typed preference proxy for Nuke Notebook settings. */
export function createNukeNotebookPreferences(
    preferences: PreferenceService,
    schema: PreferenceSchema = NukeNotebookPreferenceSchema
): NukeNotebookPreferences {
    return createPreferenceProxy(preferences, schema);
}

/** Bind Nuke Notebook preferences into the Inversify container. */
export function bindNukeNotebookPreferences(bind: interfaces.Bind): void {
    bind(NukeNotebookPreferences)
        .toDynamicValue((ctx) => {
            const preferences = ctx.container.get<PreferenceService>(PreferenceService);
            const contribution = ctx.container.get<PreferenceContribution>(NukeNotebookPreferenceContribution);
            return createNukeNotebookPreferences(preferences, contribution.schema);
        })
        .inSingletonScope();
    bind(NukeNotebookPreferenceContribution).toConstantValue({ schema: NukeNotebookPreferenceSchema });
    bind(PreferenceContribution).toService(NukeNotebookPreferenceContribution);
}
