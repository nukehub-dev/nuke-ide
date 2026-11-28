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
// 3. Neither the name of the copyright holder nor the names of its
//    contributors may be used to endorse or promote products derived from
//    this software without specific prior written permission.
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
 * Pure new-project builder shared by the picker, the dashboard, and the
 * FESTIM AI capabilities.
 *
 * @module festim-studio/common
 */

import { FestimState, createDefaultFestimState } from './festim-state-schema';
import { FestimProjectTemplateParameters, FestimProjectTemplateType, buildFestimProjectTemplate } from './project-templates';

/** Template id accepted by project creation (`blank` creates the empty schema state). */
export type FestimNewProjectTemplateId = FestimProjectTemplateType | 'blank';

/** Values collected by the New Project dialog and the AI creation capability. */
export interface NewProjectRequest {
    /** Selected template id. */
    templateId: FestimNewProjectTemplateId;
    /** Project name stamped into the created metadata. */
    name: string;
    /** Template parameter values keyed by parameter name. */
    parameters: FestimProjectTemplateParameters;
}

/**
 * Build the state for the picked template and stamp the project name.
 *
 * Every call returns a fresh state: template defaults are rebuilt rather than
 * shared, so a caller may mutate the result safely.
 */
export function buildNewProjectState(request: NewProjectRequest): FestimState {
    const state =
        request.templateId === 'blank' ? createDefaultFestimState() : buildFestimProjectTemplate(request.templateId, request.parameters);
    state.metadata.name = request.name;
    return state;
}
