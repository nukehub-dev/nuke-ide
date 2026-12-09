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
 * Pure model for the integrated thermal-energy budget panel.
 *
 * The model owns write/interval selection, cadence validation, display rows,
 * units, and link targets. It never reads a file or recomputes evidence: every
 * value comes from the evaluator's integrated budget. The dashboard wires the
 * callbacks; the presentational component only renders this model.
 *
 * @module openfoam-studio/browser
 */

import type { OpenFOAMExactWrite } from '../../common/openfoam-evidence';
import { formatThermalNumber } from '../../common/openfoam-thermal-benchmark';
import type {
    OpenFOAMThermalEnergyBudget,
    OpenFOAMThermalEnergyCoverageGap,
    OpenFOAMThermalEnergyTerm
} from '../../common/openfoam-thermal-integration';
import { thermalEnergyBudgetStatusLabel } from '../../common/openfoam-thermal-integration';

/** Tone used by a panel badge. */
export type OpenFOAMThermalEnergyTone = 'ok' | 'error' | 'muted' | 'warning';

/** One resolved integration window. */
export interface OpenFOAMThermalEnergyWindow {
    from: OpenFOAMExactWrite;
    to: OpenFOAMExactWrite;
    /** Physical duration in seconds. */
    durationS: number;
}

/** Result of validating the selected writes. */
export interface OpenFOAMThermalEnergyWindowState {
    window?: OpenFOAMThermalEnergyWindow;
    reason?: string;
}

/** Inputs that gate the Evaluate action. */
export interface OpenFOAMThermalEnergyGateInput {
    writes: readonly OpenFOAMExactWrite[];
    fromWriteId?: string;
    toWriteId?: string;
    cadenceSeconds?: number;
    cadenceBasis?: string;
    busy?: boolean;
    canEvaluate?: boolean;
    /** The host can load exact writes on Evaluate before checking the window. */
    canLoadWrites?: boolean;
}

/** One summary row with its unit preserved. */
export interface OpenFOAMThermalEnergySummaryRow {
    id: string;
    label: string;
    value: string;
}

/** One term row ready for rendering. */
export interface OpenFOAMThermalEnergyTermRow {
    id: string;
    label: string;
    tone: OpenFOAMThermalEnergyTone;
    state: string;
    value: string;
    counted: string;
    coverage: string;
    method: string;
    source: string;
    gapIds: readonly string[];
    link: OpenFOAMThermalEnergyLinkTarget;
}

/** One gap row ready for rendering. */
export interface OpenFOAMThermalEnergyGapRow {
    id: string;
    label: string;
    detail: string;
    tone: OpenFOAMThermalEnergyTone;
    blocksResidual: boolean;
}

/** One interface-pair row ready for rendering. */
export interface OpenFOAMThermalEnergyInterfaceRow {
    pairId: string;
    state: 'passed' | 'failed' | 'unavailable';
    tone: OpenFOAMThermalEnergyTone;
    imbalance: string;
    tolerance: string;
    detail: string;
}

/** Destination the dashboard resolves for one integrated term. */
export interface OpenFOAMThermalEnergyLinkTarget {
    termId: string;
    kind: 'boundary' | 'interface' | 'source';
    region?: string;
    patch?: string;
    from: OpenFOAMExactWrite;
    to: OpenFOAMExactWrite;
    source: string;
}

/** Status badge for the integrated panel. */
export interface OpenFOAMThermalEnergyStatus {
    label: string;
    tone: OpenFOAMThermalEnergyTone;
}

function seconds(write: OpenFOAMExactWrite): number {
    return write.unit === 'h' ? write.value * 3600 : write.value;
}

/** Deduplicated write options ordered by physical time. */
export function thermalEnergyWriteOptions(writes: readonly OpenFOAMExactWrite[]): { value: string; label: string }[] {
    const seen = new Set<string>();
    return [...writes]
        .filter((write) => {
            if (!Number.isFinite(write.value) || seen.has(write.id)) {
                return false;
            }
            seen.add(write.id);
            return true;
        })
        .sort((left, right) => seconds(left) - seconds(right) || left.id.localeCompare(right.id))
        .map((write) => ({ value: write.id, label: write.id + ' (' + formatThermalNumber(write.value) + ' ' + write.unit + ')' }));
}

/**
 * Validate one selected interval.
 *
 * A window needs two distinct exact writes with the same time unit and a
 * positive physical duration. The integrated evaluator converts the endpoint
 * values to seconds; the panel keeps the original IDs and units in its labels.
 */
export function thermalEnergyWindowState(
    writes: readonly OpenFOAMExactWrite[],
    fromWriteId: string | undefined,
    toWriteId: string | undefined
): OpenFOAMThermalEnergyWindowState {
    if (writes.length < 2) {
        return { reason: 'The attempt needs at least two common exact temperature writes.' };
    }
    if (fromWriteId === undefined || toWriteId === undefined) {
        return { reason: 'Choose a start and end exact write for the integrated interval.' };
    }
    const from = writes.find((write) => write.id === fromWriteId);
    const to = writes.find((write) => write.id === toWriteId);
    if (from === undefined || to === undefined) {
        return { reason: 'Choose two writes that belong to the saved attempt.' };
    }
    if (from.unit !== to.unit) {
        return { reason: 'The interval endpoints use different time units.' };
    }
    if (from.id === to.id || !(seconds(to) > seconds(from))) {
        return { reason: 'The end write must be later than the start write.' };
    }
    return { window: { from, to, durationS: seconds(to) - seconds(from) } };
}

/** Default window: the latest write and the immediately earlier one. */
export function defaultThermalEnergyWindow(
    writes: readonly OpenFOAMExactWrite[],
    preferredToId?: string
): { fromWriteId?: string; toWriteId?: string } {
    const ordered = [...writes]
        .filter((write) => Number.isFinite(write.value))
        .sort((left, right) => seconds(left) - seconds(right) || left.id.localeCompare(right.id));
    if (ordered.length < 2) {
        return {};
    }
    const to = ordered.find((write) => write.id === preferredToId) ?? ordered[ordered.length - 1];
    const from = [...ordered].reverse().find((write) => seconds(write) < seconds(to));
    if (from !== undefined) {
        return { fromWriteId: from.id, toWriteId: to.id };
    }
    // A preferred write with no earlier sample cannot form an interval; fall
    // back to the latest pair instead of leaving the panel without a window.
    const fallbackTo = ordered[ordered.length - 1];
    const fallbackFrom = [...ordered].reverse().find((write) => seconds(write) < seconds(fallbackTo));
    return fallbackFrom === undefined ? {} : { fromWriteId: fallbackFrom.id, toWriteId: fallbackTo.id };
}

/** Whether the Evaluate action can run, with the reason when it cannot. */
export function thermalEnergyBudgetDisabledReason(input: OpenFOAMThermalEnergyGateInput): string | undefined {
    if (input.busy) {
        return 'Reading boundary, source, and inventory evidence…';
    }
    if (input.writes.length < 2 && input.canLoadWrites !== true) {
        return 'The attempt needs at least two common exact temperature writes.';
    }
    const window = thermalEnergyWindowState(input.writes, input.fromWriteId, input.toWriteId);
    if (window.reason !== undefined && input.canLoadWrites !== true) {
        return window.reason;
    }
    if (input.cadenceSeconds === undefined || !Number.isFinite(input.cadenceSeconds) || input.cadenceSeconds <= 0) {
        return 'Choose a finite, positive maximum integration step in seconds.';
    }
    if (input.cadenceBasis === undefined || input.cadenceBasis.trim().length === 0) {
        return 'Document the cadence basis, such as the saved report schedule.';
    }
    if (input.canEvaluate === false) {
        return 'Integrated-budget evaluation is wired by the dashboard.';
    }
    return undefined;
}

/** Status badge label and tone. */
export function thermalEnergyBudgetStatus(budget: OpenFOAMThermalEnergyBudget): OpenFOAMThermalEnergyStatus {
    if (budget.coverage.state === 'incomplete' || budget.totals.residualJ.verdict === 'unavailable') {
        return { label: thermalEnergyBudgetStatusLabel(budget), tone: 'warning' };
    }
    return {
        label: thermalEnergyBudgetStatusLabel(budget),
        tone: budget.totals.residualJ.verdict === 'passed' ? 'ok' : 'error'
    };
}

/** Coverage line that keeps the method, sample count, spacing, and fraction. */
export function thermalEnergyCoverageLabel(budget: OpenFOAMThermalEnergyBudget): string {
    const coverage = budget.coverage;
    const parts = [
        coverage.state === 'complete' ? 'Complete coverage' : 'Incomplete coverage',
        coverage.sampleCount + ' samples',
        coverage.largestSpacingS === undefined
            ? 'largest spacing —'
            : 'largest spacing ' + formatThermalNumber(coverage.largestSpacingS) + ' s',
        coverage.maxStepS === undefined ? 'cadence —' : 'limit ' + formatThermalNumber(coverage.maxStepS) + ' s',
        formatThermalNumber(coverage.coveredFraction * 100) + '% interval'
    ];
    return parts.join(' · ');
}

/** Summary rows in joules and seconds, with every unit spelled out. */
export function thermalEnergyBudgetSummaryRows(budget: OpenFOAMThermalEnergyBudget): OpenFOAMThermalEnergySummaryRow[] {
    const boundary = budget.totals.boundaryJ;
    const source = budget.totals.sourceJ;
    const storage = budget.totals.storageJ;
    const residual = budget.totals.residualJ;
    return [
        {
            id: 'interval',
            label: 'Interval',
            value:
                'write ' +
                budget.interval.from.id +
                ' → ' +
                budget.interval.to.id +
                ' (' +
                formatThermalNumber(budget.interval.durationS) +
                ' s)'
        },
        { id: 'method', label: 'Integration', value: 'Composite trapezoidal' },
        { id: 'coverage', label: 'Coverage', value: thermalEnergyCoverageLabel(budget) },
        {
            id: 'boundary',
            label: 'Boundary energy',
            value:
                boundary.state === 'available'
                    ? signed(boundary.valueJ) + ' J'
                    : 'Incomplete · ' + signed(boundary.partialValueJ) + ' J counted'
        },
        {
            id: 'source',
            label: 'Source energy',
            value:
                source.state === 'available' ? signed(source.valueJ) + ' J' : 'Incomplete · ' + signed(source.partialValueJ) + ' J counted'
        },
        {
            id: 'storage',
            label: 'Storage ΔU',
            value: storage.state === 'available' ? signed(storage.deltaUJ) + ' J' : 'Unavailable'
        },
        {
            id: 'release',
            label: 'Storage release (−ΔU)',
            value: storage.state === 'available' ? signed(storage.releaseJ) + ' J' : 'Unavailable'
        },
        {
            id: 'residual',
            label: 'Residual',
            value: residual.state === 'available' ? signed(residual.valueJ) + ' J' : 'Not evaluated'
        },
        {
            id: 'tolerance',
            label: 'Tolerance',
            value: residual.toleranceJ === undefined ? '—' : formatThermalNumber(residual.toleranceJ) + ' J'
        }
    ];
}

/** Term rows with the evaluator's own state, coverage, and link target. */
export function thermalEnergyTermRows(budget: OpenFOAMThermalEnergyBudget): OpenFOAMThermalEnergyTermRow[] {
    return budget.terms.map((term) => ({
        id: term.id,
        label: term.label,
        tone: termTone(term),
        state: term.state,
        value: term.state === 'unavailable' ? 'Unavailable' : signed(term.valueJ) + ' J',
        counted: term.counted ? 'Counted' : 'Context',
        coverage:
            term.method === 'declared-zero'
                ? 'Declared zero · ' + (term.zeroBasis ?? 'no basis')
                : formatThermalNumber(term.coveredFraction * 100) +
                  '% · ' +
                  term.sampleCount +
                  ' samples' +
                  (term.largestSpacingS === undefined ? '' : ' · max ' + formatThermalNumber(term.largestSpacingS) + ' s'),
        method: term.method,
        source: term.source + (term.detail === undefined ? '' : ' · ' + term.detail),
        gapIds: term.gapIds,
        link: {
            termId: term.id,
            kind: term.kind === 'volumetric-source' ? 'source' : term.kind === 'interface' ? 'interface' : 'boundary',
            ...(term.region === undefined ? {} : { region: term.region }),
            ...(term.patch === undefined ? {} : { patch: term.patch }),
            from: budget.interval.from,
            to: budget.interval.to,
            source: term.source
        }
    }));
}

/** Gap rows with the blocking flag. */
export function thermalEnergyGapRows(budget: OpenFOAMThermalEnergyBudget): OpenFOAMThermalEnergyGapRow[] {
    return budget.gaps.map((gap) => ({
        id: gap.id,
        label: gap.label,
        detail: gap.detail,
        tone: gap.blocksResidual ? 'warning' : 'muted',
        blocksResidual: gap.blocksResidual
    }));
}

/** Interface consistency rows for a whole-case balance. */
export function thermalEnergyInterfaceRows(budget: OpenFOAMThermalEnergyBudget): OpenFOAMThermalEnergyInterfaceRow[] {
    return budget.interfaceChecks.map((check) => ({
        pairId: check.pairId,
        state: check.state,
        tone: check.state === 'passed' ? 'ok' : check.state === 'failed' ? 'error' : 'muted',
        imbalance: check.imbalanceJ === undefined ? '—' : signed(check.imbalanceJ) + ' J',
        tolerance: check.toleranceJ === undefined ? '—' : formatThermalNumber(check.toleranceJ) + ' J',
        detail: check.detail
    }));
}

/** Detail line for the residual, including whether coverage prevented it. */
export function thermalEnergyResidualDetail(budget: OpenFOAMThermalEnergyBudget): string {
    return budget.totals.residualJ.detail;
}

function termTone(term: OpenFOAMThermalEnergyTerm): OpenFOAMThermalEnergyTone {
    if (!term.counted) {
        return 'muted';
    }
    return term.state === 'available' ? 'ok' : term.state === 'zero' ? 'muted' : 'error';
}

function signed(value: number | undefined): string {
    if (value === undefined || !Number.isFinite(value)) {
        return '—';
    }
    return (value > 0 ? '+' : '') + formatThermalNumber(value);
}

/** Map one evaluator coverage gap to its owning term id, when present. */
export function thermalEnergyCoverageGapTerm(gap: OpenFOAMThermalEnergyCoverageGap): string | undefined {
    return gap.termId;
}
