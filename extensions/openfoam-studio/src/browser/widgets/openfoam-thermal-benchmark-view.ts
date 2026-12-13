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
 * Pure presentation helpers for the thermal validation card.
 *
 * The card renders these rows without recomputing evidence. Units, tolerance,
 * and exact-source labels stay exactly as the evaluator produced them.
 *
 * @module openfoam-studio/browser
 */

import type {
    OpenFOAMThermalBenchmarkCheck,
    OpenFOAMThermalBenchmarkEvaluation,
    OpenFOAMThermalBenchmarkRow
} from '../../common/openfoam-thermal-benchmark';
import { formatThermalNumber, thermalBenchmarkVerdictLabel, thermalBenchmarkVerdictTone } from '../../common/openfoam-thermal-benchmark';
import type { OpenFOAMThermalBudget, OpenFOAMThermalBudgetTermSummary } from '../../common/openfoam-thermal-budget';
import { thermalBudgetResidualLabel } from '../../common/openfoam-thermal-budget';

/** One reference target row shown above the comparisons. */
export interface OpenFOAMThermalReferenceRow {
    label: string;
    value: string;
    unit: string;
}

/** Tone used by a row badge. */
export type OpenFOAMThermalTone = 'ok' | 'error' | 'muted' | 'warning';

/** Reference targets with explicit units. */
export function thermalReferenceRows(evaluation: OpenFOAMThermalBenchmarkEvaluation): OpenFOAMThermalReferenceRow[] {
    const values = evaluation.reference.values;
    if (values === undefined) {
        return [];
    }
    return [
        { label: 'Driving difference', value: formatThermalNumber(values.drivingDifference), unit: 'K' },
        { label: 'Total resistance', value: formatThermalNumber(values.totalResistance), unit: values.unit.resistance },
        { label: 'Heat flux density', value: formatThermalNumber(values.fluxDensity), unit: values.unit.fluxDensity },
        { label: 'Interface temperature', value: formatThermalNumber(values.interfaceTemperature), unit: values.unit.temperature },
        { label: 'Heat rate', value: formatThermalNumber(values.heatRate), unit: values.unit.heatRate }
    ];
}

/** Tone for one comparison row. */
export function thermalRowTone(row: OpenFOAMThermalBenchmarkRow): OpenFOAMThermalTone {
    return row.verdict === 'passed' ? 'ok' : 'error';
}

/** Tone for one precondition check. */
export function thermalCheckTone(state: OpenFOAMThermalBenchmarkCheck['state']): OpenFOAMThermalTone {
    return state === 'passed' ? 'ok' : state === 'failed' ? 'error' : 'muted';
}

/** Tone for the overall verdict. */
export function thermalVerdictTone(evaluation: OpenFOAMThermalBenchmarkEvaluation): OpenFOAMThermalTone {
    return thermalBenchmarkVerdictTone(evaluation.verdict);
}

/** Human verdict label. */
export function thermalVerdictLabel(evaluation: OpenFOAMThermalBenchmarkEvaluation): string {
    return thermalBenchmarkVerdictLabel(evaluation.verdict);
}

/** Position label for a profile row. */
export function thermalRowPositionLabel(row: OpenFOAMThermalBenchmarkRow): string {
    return row.position === undefined ? '—' : formatThermalNumber(row.position.value) + ' ' + row.position.unit;
}

/** Tolerance label for one comparison row. */
export function thermalRowToleranceLabel(row: OpenFOAMThermalBenchmarkRow): string {
    return '±' + formatThermalNumber(row.tolerance.absolute) + ' ' + row.unit + ' or ' + (row.tolerance.relative * 100).toFixed(3) + '%';
}

/** Tone for one budget term. */
export function thermalBudgetTermTone(term: OpenFOAMThermalBudgetTermSummary): OpenFOAMThermalTone {
    if (!term.counted) {
        return 'muted';
    }
    return term.state === 'available' ? 'ok' : term.state === 'zero' ? 'muted' : 'error';
}

/** Signed value label for one budget term. */
export function thermalBudgetTermValueLabel(term: OpenFOAMThermalBudgetTermSummary): string {
    if (term.state === 'unavailable' || term.value === undefined) {
        return 'Unavailable';
    }
    return (term.value > 0 ? '+' : '') + formatThermalNumber(term.value) + ' ' + term.unit;
}

/** Exact write or window label for one budget term. */
export function thermalBudgetTermWindowLabel(term: OpenFOAMThermalBudgetTermSummary): string {
    if (term.write !== undefined) {
        return 'write ' + term.write.id + ' (' + formatThermalNumber(term.write.value) + ' ' + term.write.unit + ')';
    }
    if (term.window !== undefined) {
        return (
            'window ' +
            term.window.from.id +
            ' → ' +
            term.window.to.id +
            ' (' +
            formatThermalNumber(term.window.from.value) +
            ' → ' +
            formatThermalNumber(term.window.to.value) +
            ' ' +
            term.window.to.unit +
            ')'
        );
    }
    return '—';
}

/** Scope options for the budget card. */
export function thermalBudgetScopeOptions(regions: readonly string[]): { value: string; label: string }[] {
    return [{ value: 'whole-case', label: 'Whole case' }, ...regions.map((region) => ({ value: 'region:' + region, label: region }))];
}

/** Parse one scope option value. */
export function parseThermalBudgetScope(value: string): { kind: 'whole-case' } | { kind: 'region'; region: string } {
    return value.startsWith('region:') ? { kind: 'region', region: value.slice('region:'.length) } : { kind: 'whole-case' };
}

/** Serialize one scope for the select control. */
export function serializeThermalBudgetScope(scope: { kind: 'whole-case' | 'region'; region?: string }): string {
    return scope.kind === 'region' && scope.region !== undefined ? 'region:' + scope.region : 'whole-case';
}

/** Residual label and tone for the budget card. */
export function thermalBudgetSummary(budget: OpenFOAMThermalBudget): { label: string; tone: OpenFOAMThermalTone } {
    const residual = budget.totals.residualW;
    return {
        label: thermalBudgetResidualLabel(budget),
        tone: residual.state === 'unavailable' ? 'muted' : residual.verdict === 'passed' ? 'ok' : 'error'
    };
}

/** Budget evaluation label including the separate instant/window mode. */
export function thermalBudgetEvaluationLabel(budget: OpenFOAMThermalBudget): string {
    return budget.evaluation.label;
}
