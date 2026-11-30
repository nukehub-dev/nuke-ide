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
 * Pure case-classification predicates shared by codegen, validation, the
 * Setup Checklist, and Review & Run.
 *
 * A heat-only case authors a standalone heat problem, no hydrogen species, and
 * no coupled heat + hydrogen problem. Its runnable primary script is the heat
 * model, and no hydrogen model is emitted.
 *
 * @module festim-studio/common
 */

import type { FestimState } from './festim-state-schema';

/** Export kinds a standalone heat model writes to a field file. */
const HEAT_EXPORT_KINDS: ReadonlySet<string> = new Set(['temperatureexport', 'customfieldexport', 'customfield']);

/** Normalize an export kind for tolerant comparison. */
function normalizeKind(kind: string): string {
    return kind.toLowerCase().replace(/[\s_-]+/g, '');
}

/**
 * Whether the case solves only a standalone heat problem.
 *
 * True when at least one `heatProblem` entry is authored, the species list is
 * empty, and no `coupledProblem` entry exists. A hydrogen case with no species
 * is not heat-only.
 *
 * @param state - Project state (or undefined while a dashboard mounts).
 * @returns `true` for a standalone heat-only case.
 */
export function isHeatOnlyProject(state: Pick<FestimState, 'heatProblem' | 'species' | 'coupledProblem'> | undefined): boolean {
    if (state === undefined) {
        return false;
    }
    return (state.heatProblem?.length ?? 0) > 0 && (state.species?.length ?? 0) === 0 && (state.coupledProblem?.length ?? 0) === 0;
}

/**
 * Whether an export kind is written by the standalone heat model.
 *
 * `TemperatureExport` and `CustomFieldExport` read the solved temperature
 * field; species, inventory, profile, reaction-rate, and gas-pressure exports
 * need the hydrogen problem.
 *
 * @param kind - Authored export kind.
 * @returns `true` when the heat model can write the export.
 */
export function isHeatExportKind(kind: string): boolean {
    return HEAT_EXPORT_KINDS.has(normalizeKind(kind));
}
