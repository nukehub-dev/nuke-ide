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
 * Accessible Reference comparison setup UI.
 *
 * Owns only the two input groups, review summary, applied snapshot summary,
 * Revert and Clear reference controls. Applied charts, tables and exports are
 * composed by the host panel from the frozen snapshot.
 *
 * @module nuke-notebook/browser/results/reference
 */

import * as React from '@theia/core/shared/react';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import { tableColumnKey } from '../notebook-chart-table';
import type { TableColumn } from '../notebook-chart-table';
import type { ResultOutputProjection } from '../notebook-results-service';
import {
    CALCULATION_EVIDENCE_OPTIONS,
    EVIDENCE_OPTIONS,
    REFERENCE_TEXT_LIMITS,
    SAMPLING_OPTIONS,
    SPECTRAL_DECLARATION_LABELS,
    SPECTRAL_DECLARATION_OPTIONS,
    UNCERTAINTY_TYPE_LABELS,
    UNCERTAINTY_TYPE_OPTIONS
} from './reference-types';
import type {
    CalculationEvidence,
    Evidence,
    Issue,
    Meaning,
    MeaningDraft,
    ReferenceCalculationOption,
    Sampling,
    SpectralDeclaration,
    UncertaintyType
} from './reference-types';
import {
    REFERENCE_DIVERGENCE_COPY,
    REFERENCE_EVIDENCE_LABELS,
    REFERENCE_SAMPLING_LABELS,
    REFERENCE_SETUP_MEANING_LABELS
} from './reference-session';
import type { MappingGridKind, ReferenceSessionController, ReferenceSessionView } from './reference-session';
import './reference-setup.css';

export interface ReferenceSetupProps {
    /** Session controller created by the composed Results panel. */
    readonly controller: ReferenceSessionController;
    /** Valid pins/current outputs from the controller panel. Local CSV always works with none. */
    readonly calculationOptions?: readonly ReferenceCalculationOption[];
    /** Browser hosts disclose that the chooser reads a local file on this device. */
    readonly host?: 'browser' | 'electron';
    readonly className?: string;
}

export interface CalculationOptionDescription {
    readonly selectable: boolean;
    readonly mode: 'chart' | 'table' | 'unsupported';
    readonly reason?: string;
}

/** Escape in inputs/selects must never reach the host dock's dismissal shortcut. */
export function stopEscapePropagation(event: { readonly key: string; stopPropagation(): void }): void {
    if (event.key === 'Escape') {
        event.stopPropagation();
    }
}

/** Restore the invoking control's focus after the native file picker is cancelled. */
export function restoreFocusAfterPickerCancel(trigger: { focus(): void } | null | undefined): boolean {
    if (!trigger || typeof trigger.focus !== 'function') {
        return false;
    }
    trigger.focus();
    return true;
}

/** Clear the file input so choosing the same path again still fires `change`. */
export function resetFileInputAfterCapture(input: { value: string } | null | undefined): void {
    if (input) {
        input.value = '';
    }
}

/** Stable identity key for one calculation option or captured selection. */
export function calculationRefOptionKey(ref: ReferenceCalculationOption['ref']): string {
    if (ref.kind === 'pin') {
        return `pin:${ref.pinId}`;
    }
    const identity = ref.identity;
    return [
        'output',
        ref.documentKey,
        String(ref.cellHandle),
        ref.outputId,
        identity?.documentKey ?? '',
        String(identity?.cellHandle ?? ''),
        identity?.outputId ?? '',
        identity?.cellId ?? '',
        identity?.runId ?? '',
        String(identity?.executionGeneration ?? ''),
        String(identity?.revision ?? ''),
        identity?.payloadRevision ?? ''
    ].join('|');
}

export function calculationOptionKey(option: ReferenceCalculationOption): string {
    return `option:${calculationRefOptionKey(option.ref)}`;
}

export interface CalculationTableMapping {
    readonly x: string;
    readonly y: string;
    readonly u: string;
}

export interface CalculationTableMappingUpdate {
    readonly accepted: boolean;
    readonly mapping: CalculationTableMapping;
}

/**
 * Forward an explicit table column mapping to the session controller.
 * Incomplete mappings clear the calculation source; rejected selections keep
 * a previously valid selection and restore that mapping to the UI state.
 */
export function applyCalculationTableMapping(
    controller: ReferenceSessionController,
    option: ReferenceCalculationOption | undefined,
    requested: CalculationTableMapping,
    slotId?: string
): CalculationTableMappingUpdate {
    if (!option || option.projection.kind !== 'table') {
        return { accepted: false, mapping: requested };
    }
    if (!requested.x || !requested.y) {
        controller.clearCalculationSource(slotId);
        return { accepted: false, mapping: requested };
    }
    const accepted = controller.selectCalculationRef(
        option.ref,
        {
            kind: 'table',
            xId: requested.x,
            yId: requested.y,
            ...(requested.u ? { uId: requested.u } : {})
        },
        slotId
    );
    if (accepted) {
        return { accepted: true, mapping: requested };
    }
    const retainedDraft = slotId
        ? controller.getCalculationSlots().find((slot) => slot.slotId === slotId)?.draft
        : controller.getState().draft.calculation;
    const retainedRef = retainedDraft?.sourceRef;
    const retainedMapping = retainedDraft?.notebookMapping;
    if (
        retainedMapping &&
        retainedMapping.kind === 'table' &&
        retainedRef &&
        calculationRefOptionKey(retainedRef) === calculationRefOptionKey(option.ref)
    ) {
        return {
            accepted: false,
            mapping: {
                x: retainedMapping.xId,
                y: retainedMapping.yId,
                u: retainedMapping.uId ?? ''
            }
        };
    }
    return { accepted: false, mapping: requested };
}

function describeChartTraceComplete(projection: Extract<ResultOutputProjection, { kind: 'chart' }>): string | undefined {
    const chart = projection.chart;
    if (projection.displayTruncated || projection.outputLimited) {
        return 'The chart projection was shortened; choose a complete table or local CSV.';
    }
    if (chart.shortened) {
        return 'The chart data was shortened; choose a complete table or local CSV.';
    }
    if (chart.heatmap || chart.traces.length !== 1) {
        return chart.traces.length > 1
            ? 'The chart has multiple traces. Choose a table or local CSV; the first trace is never selected automatically.'
            : 'The chart does not contain one complete numeric series. Choose a table or local CSV.';
    }
    const trace = chart.traces[0];
    if (!trace.numericX) {
        return 'The chart x values are not numeric. Choose a table or local CSV.';
    }
    if (trace.x.length === 0 || trace.x.length !== trace.y.length) {
        return 'The chart does not contain one complete numeric series. Choose a table or local CSV.';
    }
    for (let index = 0; index < trace.x.length; index += 1) {
        const x = trace.x[index];
        const y = trace.y[index];
        if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
            return 'The chart contains missing or non-finite values. Choose a table or local CSV.';
        }
    }
    return undefined;
}

function describeTableProjectionComplete(projection: Extract<ResultOutputProjection, { kind: 'table' }>): string | undefined {
    if (projection.displayTruncated || projection.outputLimited) {
        return 'The table preview was shortened; choose a complete table or local CSV.';
    }
    const table = projection.table;
    if (table.truncated || table.totalRows > table.previewRows) {
        return 'The table preview is shortened; choose a complete table or local CSV.';
    }
    if (table.snapshot?.stale) {
        return 'The live variable snapshot is stale; refresh it or choose a complete table or local CSV.';
    }
    if (table.columns.length === 0) {
        return 'The table has no columns to map. Choose another output or local CSV.';
    }
    return undefined;
}

/** Pure projection availability check used before offering an output/pin. */
export function describeCalculationOption(option: ReferenceCalculationOption): CalculationOptionDescription {
    const projection = option.projection;
    if (projection.kind === 'chart') {
        const reason = describeChartTraceComplete(projection);
        return reason ? { selectable: false, mode: 'unsupported', reason } : { selectable: true, mode: 'chart' };
    }
    if (projection.kind === 'table') {
        const reason = describeTableProjectionComplete(projection);
        return reason ? { selectable: false, mode: 'unsupported', reason } : { selectable: true, mode: 'table' };
    }
    return {
        selectable: false,
        mode: 'unsupported',
        reason: 'This output does not expose a complete numeric series. Choose a table, a pin or local CSV.'
    };
}

function mergeIssues(...lists: readonly (readonly Issue[])[]): readonly Issue[] {
    const seen = new Set<string>();
    const merged: Issue[] = [];
    for (const list of lists) {
        for (const issue of list) {
            const groupIssue = issue as Issue & { readonly slotId?: string; readonly field?: string };
            const key = `${issue.role ?? ''}|${groupIssue.slotId ?? ''}|${groupIssue.field ?? ''}|${issue.code}|${issue.message}|${issue.row ?? ''}|${issue.column ?? ''}`;
            if (!seen.has(key)) {
                seen.add(key);
                merged.push(issue);
            }
        }
    }
    const sharedControlFields = new Set<string>();
    for (const issue of merged) {
        if (!/control characters or direction overrides/i.test(issue.message)) {
            continue;
        }
        const roleKey = issue.role ?? '';
        for (const field of Object.keys(KEBAB_MEANING) as Array<keyof MeaningDraft>) {
            if (issue.code === `meaning-${KEBAB_MEANING[field]}-invalid`) {
                sharedControlFields.add(`${roleKey}|${field}`);
                break;
            }
        }
    }
    return merged.filter((issue) => {
        if (issue.code.startsWith('meaning-invalid-') && /control characters or direction overrides/i.test(issue.message)) {
            const field = issue.code.slice('meaning-invalid-'.length);
            return !sharedControlFields.has(`${issue.role ?? ''}|${field}`);
        }
        return true;
    });
}

interface SideErrorBuckets {
    readonly evidence: string[];
    readonly source: string[];
    readonly label: string[];
    readonly mapping: string[];
    readonly grid: string[];
    readonly uncertainty: string[];
    readonly meaning: Readonly<Record<keyof MeaningDraft, string[]>>;
    readonly meaningGroup: string[];
    readonly transformations: string[];
    readonly citation: string[];
    readonly note: string[];
    readonly confirmation: string[];
    readonly unmatched: string[];
}

function emptyMeaningErrors(): Record<keyof MeaningDraft, string[]> {
    return {
        quantity: [],
        unit: [],
        coordinate: [],
        coordinateUnit: [],
        sampling: [],
        normalization: [],
        region: [],
        state: [],
        particle: [],
        score: [],
        spectral: [],
        uncertaintyMeaning: []
    };
}

const KEBAB_MEANING: Readonly<Record<keyof MeaningDraft, string>> = {
    quantity: 'quantity',
    unit: 'unit',
    coordinate: 'coordinate',
    coordinateUnit: 'coordinate-unit',
    sampling: 'sampling',
    normalization: 'normalization',
    region: 'region',
    state: 'state',
    particle: 'particle',
    score: 'score',
    spectral: 'spectral',
    uncertaintyMeaning: 'uncertainty-meaning'
};

function classifySideErrors(issues: readonly Issue[], role: 'reference' | 'calculation', showErrors: boolean): SideErrorBuckets {
    const buckets: {
        evidence: string[];
        source: string[];
        label: string[];
        mapping: string[];
        grid: string[];
        uncertainty: string[];
        meaning: Record<keyof MeaningDraft, string[]>;
        meaningGroup: string[];
        transformations: string[];
        citation: string[];
        note: string[];
        confirmation: string[];
        unmatched: string[];
    } = {
        evidence: [],
        source: [],
        label: [],
        mapping: [],
        grid: [],
        uncertainty: [],
        meaning: emptyMeaningErrors(),
        meaningGroup: [],
        transformations: [],
        citation: [],
        note: [],
        confirmation: [],
        unmatched: []
    };
    if (!showErrors) {
        return buckets;
    }
    const sharedControlFields = new Set<keyof MeaningDraft>();
    for (const issue of issues) {
        if (issue.role && issue.role !== role) {
            continue;
        }
        if (!/control characters or direction overrides/i.test(issue.message)) {
            continue;
        }
        if (issue.code === 'meaning-uncertainty-meaning-invalid') {
            sharedControlFields.add('uncertaintyMeaning');
            continue;
        }
        for (const field of Object.keys(KEBAB_MEANING) as Array<keyof MeaningDraft>) {
            if (issue.code === `meaning-${KEBAB_MEANING[field]}-invalid`) {
                sharedControlFields.add(field);
                break;
            }
        }
    }
    for (const issue of issues) {
        if (issue.role && issue.role !== role) {
            continue;
        }
        const code = issue.code;
        if (code === 'missing-evidence' || code === 'invalid-evidence' || code === 'source-evidence-invalid') {
            buckets.evidence.push(issue.message);
            continue;
        }
        if (code.startsWith('label-') || code.startsWith('source-label-')) {
            buckets.label.push(issue.message);
            continue;
        }
        if (
            code === 'mapping-missing' ||
            code === 'mapping-invalid' ||
            code === 'duplicate-columns' ||
            code.startsWith('mapping-') ||
            code === 'precision-limited' ||
            code === 'non-numeric-column' ||
            code === 'missing-column' ||
            code === 'missing-mapping' ||
            code === 'duplicate-mapping' ||
            code === 'missing-values' ||
            code === 'invalid-uncertainty'
        ) {
            buckets.mapping.push(issue.message);
            continue;
        }
        if (code === 'grid-sampling-incompatible') {
            buckets.grid.push(issue.message);
            buckets.meaning.sampling.push(issue.message);
            continue;
        }
        if (code.startsWith('grid-') || code.startsWith('series-') || code === 'invalid-grid' || code === 'wrong-role') {
            buckets.grid.push(issue.message);
            continue;
        }
        if (code.startsWith('value-')) {
            if (code === 'value-uncertainty-negative') {
                buckets.uncertainty.push(issue.message);
            } else {
                buckets.mapping.push(issue.message);
            }
            continue;
        }
        if (code === 'citation-required' || code.startsWith('citation-') || code.startsWith('source-citation-')) {
            buckets.citation.push(issue.message);
            continue;
        }
        if (code.startsWith('note-') || code.startsWith('source-note-')) {
            buckets.note.push(issue.message);
            continue;
        }
        if (code.startsWith('transformations-')) {
            buckets.transformations.push(issue.message);
            continue;
        }
        if (code === 'confirmation-required') {
            buckets.confirmation.push(issue.message);
            continue;
        }
        if (
            code === 'missing-source' ||
            code === 'digest-unavailable' ||
            code === 'pending-read' ||
            code === 'read-failed' ||
            code === 'oversize' ||
            code === 'invalid-csv' ||
            code === 'invalid-file' ||
            code === 'untrusted' ||
            code === 'leading-comments-locked' ||
            code === 'calculation-selection-stale' ||
            code === 'missing-identity' ||
            code === 'source-run-missing' ||
            code === 'invalid-constraints' ||
            code === 'resolver-unavailable' ||
            code === 'resolver-error' ||
            code === 'invalid-projection' ||
            code === 'stale-source' ||
            code === 'stale-output' ||
            code === 'reference-source-kind' ||
            code === 'calculation-source-kind' ||
            code === 'truncated-table' ||
            code === 'unsafe-integer' ||
            code === 'notebook-not-selected' ||
            code === 'ambiguous-traces' ||
            code === 'incomplete-chart' ||
            code === 'missing-series' ||
            code === 'non-numeric-x' ||
            code === 'empty-series' ||
            code === 'row-limit' ||
            code === 'non-finite-values' ||
            code === 'empty-table' ||
            code.startsWith('unsupported-') ||
            code.startsWith('source-') ||
            code.startsWith('csv-')
        ) {
            buckets.source.push(issue.message);
            continue;
        }
        if (code === 'uncertainty-meaning-required' || code === 'meaning-uncertainty-meaning-invalid') {
            buckets.meaning.uncertaintyMeaning.push(issue.message);
            continue;
        }
        if (code.startsWith('uncertainty-')) {
            buckets.uncertainty.push(issue.message);
            continue;
        }
        if (code === 'constraint-locked' || code === 'meaning-invalid') {
            buckets.meaningGroup.push(issue.message);
            continue;
        }
        if (code === 'invalid-meaning-sampling' || code === 'meaning-sampling-invalid') {
            buckets.meaning.sampling.push(issue.message);
            continue;
        }
        if (code.startsWith('meaning-spectral-')) {
            buckets.meaning.spectral.push(issue.message);
            continue;
        }
        let matchedMeaning = false;
        for (const field of Object.keys(KEBAB_MEANING) as Array<keyof MeaningDraft>) {
            const kebab = KEBAB_MEANING[field];
            if (
                code === `missing-meaning-${field}` ||
                code === `meaning-invalid-${field}` ||
                code === `meaning-${kebab}-required` ||
                code === `meaning-${kebab}-invalid` ||
                code === `meaning-${kebab}-placeholder`
            ) {
                if (code === `meaning-invalid-${field}` && sharedControlFields.has(field)) {
                    matchedMeaning = true;
                    break;
                }
                buckets.meaning[field].push(issue.message);
                matchedMeaning = true;
                break;
            }
        }
        if (matchedMeaning) {
            continue;
        }
        buckets.unmatched.push(issue.message);
    }
    return buckets;
}

function globalIssues(snapshot: ReferenceSessionView): readonly Issue[] {
    return mergeIssues(
        snapshot.validationIssues.filter((issue) => issue.role === undefined),
        snapshot.session.issues.filter((issue) => issue.role === undefined)
    );
}

function roleIssues(snapshot: ReferenceSessionView, role: 'reference' | 'calculation'): readonly Issue[] {
    return mergeIssues(snapshot.validationIssues, snapshot.session.issues).filter(
        (issue) => issue.role === role || issue.role === undefined
    );
}

function shortDigest(digest: string): string {
    return digest.slice(0, REFERENCE_TEXT_LIMITS.shortDigestLength);
}

function boundedText(value: string, max: number): string {
    const codePoints = Array.from(value);
    return codePoints.length > max ? `${codePoints.slice(0, Math.max(0, max - 1)).join('')}…` : value;
}

function evidenceLabel(evidence: string): string {
    return REFERENCE_EVIDENCE_LABELS[evidence as Evidence | CalculationEvidence] ?? evidence ?? 'Not chosen';
}

function useControllerSnapshot(controller: ReferenceSessionController): ReferenceSessionView {
    const [snapshot, setSnapshot] = React.useState<ReferenceSessionView>(() => controller.getSnapshot());
    React.useEffect(() => {
        setSnapshot(controller.getSnapshot());
        return controller.subscribe(() => setSnapshot(controller.getSnapshot()));
    }, [controller]);
    return snapshot;
}

function FieldError(props: {
    readonly id: string;
    readonly messages: readonly string[];
    readonly show: boolean;
}): React.ReactElement | null {
    if (!props.show || props.messages.length === 0) {
        return null;
    }
    return (
        <p className="nuke-reference-error" id={props.id}>
            {props.messages.join(' ')}
        </p>
    );
}

function PreviewTable(props: {
    readonly label: string;
    readonly headers: readonly string[];
    readonly rows: readonly (readonly string[])[];
    readonly totalRows: number;
    readonly note: string;
}): React.ReactElement {
    return (
        <div className="nuke-reference-preview-wrap">
            <p className="nuke-reference-preview-caption">{props.note}</p>
            <div className="nuke-reference-preview-scroll">
                <table className="nuke-reference-preview" aria-label={props.label}>
                    <thead>
                        <tr>
                            {props.headers.map((header, index) => (
                                <th key={`${header}-${index}`} scope="col">
                                    {header}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {props.rows.map((row, rowIndex) => (
                            <tr key={rowIndex}>
                                {row.map((cell, columnIndex) => (
                                    <td key={columnIndex}>{boundedText(cell, 48)}</td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <p className="nuke-reference-preview-count">
                {props.totalRows} data {props.totalRows === 1 ? 'row' : 'rows'} · {props.headers.length}{' '}
                {props.headers.length === 1 ? 'column' : 'columns'}
                {props.rows.length < props.totalRows ? ` · showing first ${props.rows.length}` : ''}
            </p>
        </div>
    );
}

function CsvPreview(props: {
    readonly role: 'reference' | 'calculation';
    readonly side: ReferenceSessionView['session']['draft']['reference'];
    readonly labelPrefix?: string;
}): React.ReactElement | null {
    const parsed = props.side.parsed;
    if (!parsed) {
        return null;
    }
    const rows = parsed.records.slice(0, 3).map((record) => record.cells.map((cell) => cell));
    return (
        <PreviewTable
            label={`${props.labelPrefix ?? (props.role === 'reference' ? 'Reference' : 'Calculation')} CSV preview`}
            headers={parsed.headers}
            rows={rows}
            totalRows={parsed.records.length}
            note="Preview of the parsed local CSV (first 3 rows)."
        />
    );
}

function EscapeSafeInput(props: React.InputHTMLAttributes<HTMLInputElement>): React.ReactElement {
    return <input {...props} onKeyDown={(event) => stopEscapePropagation(event)} />;
}

function EscapeSafeSelect(props: React.SelectHTMLAttributes<HTMLSelectElement>): React.ReactElement {
    return <select {...props} onKeyDown={(event) => stopEscapePropagation(event)} />;
}

function EscapeSafeTextarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>): React.ReactElement {
    return <textarea {...props} onKeyDown={(event) => stopEscapePropagation(event)} />;
}

function FileChooserAndStatus(props: {
    readonly role: 'reference' | 'calculation';
    readonly snapshot: ReferenceSessionView;
    readonly controller: ReferenceSessionController;
    readonly host: 'browser' | 'electron';
    readonly errors: SideErrorBuckets;
    readonly showErrors: boolean;
    readonly collisionNote?: string;
    readonly side?: ReferenceSessionView['session']['draft']['reference'];
    readonly slotId?: string;
    readonly idKey?: string;
    readonly labelPrefix?: string;
}): React.ReactElement {
    const { role, snapshot, controller, slotId } = props;
    const side = props.side ?? snapshot.session.draft[role];
    const idKey = props.idKey ?? role;
    const labelPrefix = props.labelPrefix ?? (role === 'reference' ? 'Reference' : 'Calculation');
    const inputRef = React.useRef<HTMLInputElement>(null);
    const buttonRef = React.useRef<HTMLButtonElement>(null);
    const pending =
        role === 'calculation' && slotId && snapshot.slotPending[slotId] !== undefined
            ? snapshot.slotPending[slotId]
            : snapshot.pending[role];
    const hasCsvSource = side.source.kind === 'csv' && side.parsed !== undefined;
    const leadingDisabled = pending || hasCsvSource || snapshot.disposed || !snapshot.trusted;
    const digest = side.source.digest;
    const digestAvailable = side.source.digestAvailable && typeof digest === 'string' && digest.length > 0;
    React.useEffect(() => {
        const input = inputRef.current;
        if (!input || typeof input.addEventListener !== 'function') {
            return undefined;
        }
        const handleCancel = (): void => {
            restoreFocusAfterPickerCancel(buttonRef.current);
        };
        input.addEventListener('cancel', handleCancel);
        return () => input.removeEventListener('cancel', handleCancel);
    }, []);
    const handleChange = (event: React.ChangeEvent<HTMLInputElement>): void => {
        const input = event.currentTarget;
        const chosen = input.files && input.files.length > 0 ? input.files[0] : undefined;
        resetFileInputAfterCapture(input);
        if (!chosen) {
            return;
        }
        void controller.chooseCsv(
            role,
            chosen,
            {
                leadingComments: side.leadingComments
            },
            slotId
        );
    };
    const roleLabel = labelPrefix;
    const fileInputId = `nuke-reference-file-input-${idKey}`;
    const labelId = `nuke-reference-source-label-${idKey}`;
    const labelErrorId = `nuke-reference-source-label-error-${idKey}`;
    const sourceErrorId = `nuke-reference-source-error-${idKey}`;
    const sourceMessages = [...props.errors.source, ...props.errors.label];
    return (
        <div className="nuke-reference-source-block">
            {props.host === 'browser' && <p className="nuke-reference-host-note">Local file on this device</p>}
            <p className="nuke-reference-help" id={`nuke-reference-file-help-${idKey}`}>
                Choose one CSV file explicitly. Workspace files are never read automatically.
            </p>
            <div className="nuke-reference-chooser-row">
                <input
                    ref={inputRef}
                    id={fileInputId}
                    type="file"
                    accept=".csv,text/csv"
                    tabIndex={-1}
                    className="nuke-reference-file-input"
                    aria-label={`${roleLabel} CSV file`}
                    aria-describedby={`nuke-reference-file-help-${idKey}`}
                    onChange={handleChange}
                />
                <button
                    ref={buttonRef}
                    type="button"
                    className="nuke-reference-button"
                    aria-controls={fileInputId}
                    onClick={() => inputRef.current?.click()}
                >
                    Choose CSV
                    <span className="nuke-reference-visually-hidden"> for {props.slotId ? labelPrefix.toLowerCase() : role}</span>
                </button>
                {pending && (
                    <span className="nuke-reference-pending" role="status">
                        Reading local file…
                    </span>
                )}
            </div>
            <div className="nuke-reference-field nuke-reference-checkbox-field">
                <Tooltip content="Off by default. Set before choosing a file; skipped lines are disclosed with a count." position="top">
                    <span className="nuke-reference-checkbox-label">
                        <input
                            type="checkbox"
                            id={`nuke-reference-leading-comments-${idKey}`}
                            checked={side.leadingComments}
                            disabled={leadingDisabled}
                            aria-describedby={`nuke-reference-leading-comments-help-${idKey}`}
                            onChange={(event) => {
                                controller.setLeadingComments(role, event.target.checked, slotId);
                            }}
                            onKeyDown={(event) => stopEscapePropagation(event)}
                        />
                        <label htmlFor={`nuke-reference-leading-comments-${idKey}`}>Allow leading # comment lines before the header</label>
                    </span>
                </Tooltip>
                <p className="nuke-reference-help" id={`nuke-reference-leading-comments-help-${idKey}`}>
                    Off by default. Enable before choosing a file; the skipped count is disclosed after reading.
                </p>
            </div>
            {side.source.kind === 'csv' && side.parsed && (
                <div className="nuke-reference-source-summary">
                    <p className="nuke-reference-source-label-display">
                        <strong>Selected file:</strong> <span className="nuke-reference-source-label-text">{side.source.label}</span>
                    </p>
                    <p className="nuke-reference-digest-line">
                        <span>SHA-256:</span>{' '}
                        {digestAvailable && digest ? (
                            <Tooltip content={`SHA-256 ${digest}`} position="top">
                                <code className="nuke-reference-digest" aria-label={`SHA-256 digest ${digest}`}>
                                    {shortDigest(digest)}…
                                </code>
                            </Tooltip>
                        ) : (
                            <span className="nuke-reference-warning">Digest unavailable</span>
                        )}
                    </p>
                    {(side.leadingComments || side.parsed.commentCount > 0) && (
                        <p className="nuke-reference-comment-count">
                            {side.parsed.commentCount} leading # comment {side.parsed.commentCount === 1 ? 'line' : 'lines'} skipped.
                        </p>
                    )}
                    {props.collisionNote && <p className="nuke-reference-collision-note">{props.collisionNote}</p>}
                    <div className="nuke-reference-field">
                        <label htmlFor={labelId}>Source label</label>
                        <EscapeSafeInput
                            id={labelId}
                            type="text"
                            value={side.source.label}
                            maxLength={REFERENCE_TEXT_LIMITS.maxLabel}
                            aria-invalid={props.showErrors && props.errors.label.length > 0 ? true : undefined}
                            aria-describedby={props.errors.label.length > 0 ? labelErrorId : undefined}
                            onChange={(event) => controller.setSourceLabel(role, event.target.value, slotId)}
                        />
                        <FieldError id={labelErrorId} messages={props.errors.label} show={props.showErrors} />
                    </div>
                    {(props.errors.source.length > 0 || !digestAvailable) && (
                        <div className="nuke-reference-field">
                            <FieldError
                                id={sourceErrorId}
                                messages={
                                    props.errors.source.length > 0
                                        ? props.errors.source
                                        : ['SHA-256 is unavailable in this host, so this file cannot be used as a comparison source.']
                                }
                                show={true}
                            />
                        </div>
                    )}
                    <CsvPreview role={role} side={side} labelPrefix={roleLabel} />
                </div>
            )}
            {(props.errors.source.length > 0 || props.errors.label.length > 0) && !(side.source.kind === 'csv' && side.parsed) && (
                <FieldError
                    id={sourceErrorId}
                    messages={sourceMessages}
                    show={props.showErrors || props.errors.source.some((message) => /SHA-256/.test(message))}
                />
            )}
        </div>
    );
}

function mappingInputsFromSide(
    side: ReferenceSessionView['session']['draft']['reference']
): ReferenceSessionView['mappingInputs']['reference'] {
    const mapping = side.mapping;
    if (mapping?.kind === 'points') {
        return { kind: 'points', x: mapping.x, y: mapping.y, ...(mapping.u !== undefined ? { u: mapping.u } : {}) };
    }
    if (mapping?.kind === 'bins') {
        return { kind: 'bins', low: mapping.low, high: mapping.high, y: mapping.y, ...(mapping.u !== undefined ? { u: mapping.u } : {}) };
    }
    return { kind: 'points' };
}

function CsvMappingFields(props: {
    readonly role: 'reference' | 'calculation';
    readonly snapshot: ReferenceSessionView;
    readonly controller: ReferenceSessionController;
    readonly errors: SideErrorBuckets;
    readonly showErrors: boolean;
    readonly side?: ReferenceSessionView['session']['draft']['reference'];
    readonly slotId?: string;
    readonly idKey?: string;
    readonly mappingInputs?: ReferenceSessionView['mappingInputs']['reference'];
    readonly labelPrefix?: string;
}): React.ReactElement {
    const { role, snapshot, controller, slotId } = props;
    const side = props.side ?? snapshot.session.draft[role];
    const idKey = props.idKey ?? role;
    const parsed = side.parsed;
    const inputs = props.mappingInputs ?? snapshot.mappingInputs[role];
    const kind: MappingGridKind = inputs.kind;
    const disabled = !parsed || snapshot.disposed || !snapshot.trusted;
    const headers = parsed?.headers ?? [];
    const errorId = `nuke-reference-mapping-error-${idKey}`;
    const mappingMessages = [...props.errors.mapping, ...props.errors.grid, ...props.errors.uncertainty];
    const hasError = mappingMessages.length > 0;
    const roleLabel = props.labelPrefix ?? (role === 'reference' ? 'Reference' : 'Calculation');
    const columnField = (field: 'x' | 'y' | 'u' | 'low' | 'high', label: string, optional: boolean): React.ReactElement => {
        const id = `nuke-reference-${idKey}-column-${field}`;
        const value = inputs[field];
        return (
            <div className="nuke-reference-field">
                <label htmlFor={id}>{label}</label>
                <EscapeSafeSelect
                    id={id}
                    value={value === undefined ? '' : String(value)}
                    disabled={disabled}
                    aria-invalid={props.showErrors && hasError ? true : undefined}
                    aria-describedby={hasError && props.showErrors ? errorId : undefined}
                    onChange={(event) => {
                        const raw = event.target.value;
                        controller.setMappingField(role, field, raw === '' ? undefined : Number(raw), slotId);
                    }}
                >
                    <option value="">{optional ? 'None' : `Choose ${field}`}</option>
                    {headers.map((header, index) => (
                        <option key={index} value={String(index)}>
                            {header}
                        </option>
                    ))}
                </EscapeSafeSelect>
            </div>
        );
    };
    return (
        <div className="nuke-reference-mapping">
            <div className="nuke-reference-field">
                <label htmlFor={`nuke-reference-grid-${idKey}`}>Grid</label>
                <EscapeSafeSelect
                    id={`nuke-reference-grid-${idKey}`}
                    aria-label={`${roleLabel} grid`}
                    value={kind}
                    disabled={disabled}
                    aria-invalid={props.showErrors && hasError ? true : undefined}
                    aria-describedby={hasError && props.showErrors ? errorId : undefined}
                    onChange={(event) => controller.setGridKind(role, event.target.value as MappingGridKind, slotId)}
                >
                    <option value="points">Points (x, y)</option>
                    <option value="bins">Bins (low, high, y)</option>
                </EscapeSafeSelect>
            </div>
            {kind === 'points' ? (
                <>
                    {columnField('x', 'x column', false)}
                    {columnField('y', 'y column', false)}
                    {columnField('u', 'Uncertainty column (optional)', true)}
                </>
            ) : (
                <>
                    {columnField('low', 'Low edge column', false)}
                    {columnField('high', 'High edge column', false)}
                    {columnField('y', 'y column', false)}
                    {columnField('u', 'Uncertainty column (optional)', true)}
                </>
            )}
            <FieldError id={errorId} messages={mappingMessages} show={props.showErrors} />
        </div>
    );
}

function TableMappingControls(props: {
    readonly option: ReferenceCalculationOption;
    readonly mapping: CalculationTableMapping;
    readonly onChange: (next: CalculationTableMapping) => void;
    readonly disabled: boolean;
    readonly showErrors?: boolean;
    readonly hasError?: boolean;
    readonly errorId?: string;
    readonly idSuffix?: string;
    readonly labelPrefix?: string;
}): React.ReactElement | null {
    if (props.option.projection.kind !== 'table') {
        return null;
    }
    const columns = props.option.projection.table.columns;
    const idSuffix = props.idSuffix ? `-${props.idSuffix}` : '';
    const labelPrefix = props.labelPrefix ?? 'Calculation';
    const selectField = (field: 'x' | 'y' | 'u', label: string, optional: boolean): React.ReactElement => {
        const id = `nuke-reference-calc-table${idSuffix}-${field}`;
        return (
            <div className="nuke-reference-field">
                <label htmlFor={id}>{label}</label>
                <EscapeSafeSelect
                    id={id}
                    aria-label={`${labelPrefix} table ${field === 'u' ? 'uncertainty' : field} column`}
                    value={props.mapping[field]}
                    disabled={props.disabled}
                    aria-invalid={props.showErrors && props.hasError ? true : undefined}
                    aria-describedby={props.showErrors && props.hasError && props.errorId ? props.errorId : undefined}
                    onChange={(event) =>
                        props.onChange({
                            ...props.mapping,
                            x: field === 'x' ? event.target.value : props.mapping.x,
                            y: field === 'y' ? event.target.value : props.mapping.y,
                            u: field === 'u' ? event.target.value : props.mapping.u
                        })
                    }
                >
                    <option value="">{optional ? 'None' : `Choose ${field === 'u' ? 'uncertainty' : field} column`}</option>
                    {columns.map((column: TableColumn) => {
                        const key = tableColumnKey(column);
                        return (
                            <option key={key} value={key}>
                                {column.name}
                                {column.duplicateLabel && column.id ? ` (${column.id})` : ''}
                                {column.precisionLimited ? ' · precision-limited' : ''}
                                {column.numeric === false ? ' · not numeric' : ''}
                            </option>
                        );
                    })}
                </EscapeSafeSelect>
            </div>
        );
    };
    const table = props.option.projection.table;
    const truncated = table.truncated || table.totalRows > table.previewRows;
    return (
        <div className="nuke-reference-calculation-mapping">
            <p className="nuke-reference-help">
                Map stable column IDs explicitly. {truncated ? 'The preview is shortened.' : `${table.totalRows} rows available.`}
            </p>
            {selectField('x', 'x column', false)}
            {selectField('y', 'y column', false)}
            {selectField('u', 'Uncertainty column (optional)', true)}
            {!props.mapping.x || !props.mapping.y ? (
                <p className="nuke-reference-hint">Select x and y columns to resolve this output.</p>
            ) : null}
        </div>
    );
}

function CalculationSeriesPreview(props: {
    readonly preview: NonNullable<ReferenceSessionView['calculationPreview']>;
}): React.ReactElement {
    const { preview } = props;
    const headers = ['x', 'y', ...(preview.u ? ['u'] : [])];
    const rows = preview.x
        .slice(0, 3)
        .map((x, index) => [String(x), String(preview.y[index]), ...(preview.u ? [String(preview.u[index])] : [])]);
    return (
        <PreviewTable
            label="Calculation series preview"
            headers={headers}
            rows={rows}
            totalRows={preview.x.length}
            note="Preview of the resolved calculation series (first 3 rows)."
        />
    );
}

function CalculationSourceSection(props: {
    readonly options: readonly ReferenceCalculationOption[];
    readonly snapshot: ReferenceSessionView;
    readonly controller: ReferenceSessionController;
    readonly host: 'browser' | 'electron';
    readonly errors: SideErrorBuckets;
    readonly showErrors: boolean;
    readonly optionKey: string;
    readonly onOptionKeyChange: (key: string) => void;
    readonly tableMapping: CalculationTableMapping;
    readonly onTableMappingChange: (next: CalculationTableMapping) => void;
    readonly collisionNote?: string;
    readonly side?: ReferenceSessionView['session']['draft']['calculation'];
    readonly slotId?: string;
    readonly idKey?: string;
    readonly labelPrefix?: string;
}): React.ReactElement {
    const { snapshot, controller, options, optionKey, slotId } = props;
    const calcDraft = props.side ?? snapshot.session.draft.calculation;
    const idKey = props.idKey ?? 'calculation';
    const labelPrefix = props.labelPrefix ?? 'Calculation';
    const legacy = idKey === 'calculation';
    const matchedOption = optionKey !== 'local-csv' ? options.find((option) => calculationOptionKey(option) === optionKey) : undefined;
    const selectedRef = calcDraft.sourceRef;
    const fallbackSelected = optionKey !== 'local-csv' && !matchedOption && selectedRef;
    const isLocalCsv = optionKey === 'local-csv';
    const selectedDescription = matchedOption ? describeCalculationOption(matchedOption) : undefined;
    const sourceErrorId = legacy ? 'nuke-reference-calc-source-error' : `nuke-reference-calc-source-error-${idKey}`;
    const mappingErrorId = legacy ? 'nuke-reference-calc-mapping-error' : `nuke-reference-calc-mapping-error-${idKey}`;
    const selectId = legacy ? 'nuke-reference-calc-source' : `nuke-reference-calc-source-${idKey}`;
    const mappingMessages = [...props.errors.mapping, ...props.errors.grid, ...props.errors.uncertainty];
    const optionLabel = (option: ReferenceCalculationOption): string => {
        const description = describeCalculationOption(option);
        const kind = option.kind === 'pin' ? 'Pin' : 'Output';
        const extras = [option.runLabel, option.sourceCellLabel].filter((value): value is string => !!value && value.trim().length > 0);
        return `${kind}: ${boundedText(option.label, 120)}${extras.length > 0 ? ` · ${extras.join(' · ')}` : ''}${
            description.selectable ? '' : ` · unavailable: ${description.reason ?? 'not selectable'}`
        }`;
    };
    const handleSelect = (event: React.ChangeEvent<HTMLSelectElement>): void => {
        const value = event.target.value;
        if (value === 'local-csv') {
            props.onOptionKeyChange('local-csv');
            props.onTableMappingChange({ x: '', y: '', u: '' });
            controller.selectCalculationCsvRoute(slotId);
            return;
        }
        const option = options.find((candidate) => calculationOptionKey(candidate) === value);
        if (!option) {
            return;
        }
        const description = describeCalculationOption(option);
        if (!description.selectable) {
            return;
        }
        const previousOptionKey = optionKey;
        props.onOptionKeyChange(value);
        props.onTableMappingChange({ x: '', y: '', u: '' });
        if (description.mode === 'chart') {
            const accepted = controller.selectCalculationRef(option.ref, { kind: 'single-chart' }, slotId);
            if (!accepted) {
                props.onOptionKeyChange(previousOptionKey);
            }
        } else {
            controller.clearCalculationSource(slotId);
        }
    };
    const activeOption = matchedOption;
    const previewMappingMatches =
        activeOption?.projection.kind === 'table'
            ? snapshot.calculationPreview?.mapping.kind === 'table' &&
              snapshot.calculationPreview.mapping.xId === props.tableMapping.x &&
              snapshot.calculationPreview.mapping.yId === props.tableMapping.y &&
              (snapshot.calculationPreview.mapping.uId ?? '') === props.tableMapping.u
            : true;
    const activePreview =
        snapshot.calculationPreview &&
        activeOption &&
        previewMappingMatches &&
        calculationRefOptionKey(snapshot.calculationPreview.ref) === calculationRefOptionKey(activeOption.ref)
            ? snapshot.calculationPreview
            : undefined;
    return (
        <div className="nuke-reference-source-block">
            <div className="nuke-reference-field">
                <label htmlFor={selectId}>Source</label>
                <EscapeSafeSelect
                    id={selectId}
                    aria-label="Calculation source"
                    value={isLocalCsv ? 'local-csv' : optionKey}
                    disabled={snapshot.disposed || !snapshot.trusted}
                    aria-describedby={`nuke-reference-calc-source-help`}
                    onChange={handleSelect}
                >
                    <option value="local-csv">Local CSV file</option>
                    {options.map((option) => {
                        const key = calculationOptionKey(option);
                        const description = describeCalculationOption(option);
                        return (
                            <option key={key} value={key} disabled={!description.selectable}>
                                {optionLabel(option)}
                            </option>
                        );
                    })}
                    {fallbackSelected && (
                        <option value={optionKey}>
                            {boundedText(calcDraft.source.label || 'Selected calculation source', 120)} · selected source
                        </option>
                    )}
                </EscapeSafeSelect>
                <p
                    className="nuke-reference-help"
                    id={legacy ? 'nuke-reference-calc-source-help' : `nuke-reference-calc-source-help-${idKey}`}
                >
                    Local CSV always works without a notebook. Outputs and pins are only offered when a complete numeric series or explicit
                    table mapping is available; the first trace is never chosen automatically.
                </p>
            </div>
            {isLocalCsv ? (
                <>
                    <FileChooserAndStatus
                        role="calculation"
                        snapshot={snapshot}
                        controller={controller}
                        host={props.host}
                        errors={props.errors}
                        showErrors={props.showErrors}
                        collisionNote={props.collisionNote}
                        side={calcDraft}
                        slotId={slotId}
                        idKey={idKey}
                        labelPrefix={labelPrefix}
                    />
                    <div className="nuke-reference-field">
                        <h4 className="nuke-reference-subheading">Grid and columns</h4>
                        <CsvMappingFields
                            role="calculation"
                            snapshot={snapshot}
                            controller={controller}
                            errors={props.errors}
                            showErrors={props.showErrors}
                            side={calcDraft}
                            slotId={slotId}
                            idKey={idKey}
                            mappingInputs={snapshot.mappingInputs.calculation}
                            labelPrefix={labelPrefix}
                        />
                    </div>
                </>
            ) : activeOption ? (
                <div className="nuke-reference-source-summary">
                    {activeOption.projection.kind === 'table' && (
                        <>
                            <TableMappingControls
                                option={activeOption}
                                mapping={props.tableMapping}
                                onChange={props.onTableMappingChange}
                                disabled={snapshot.disposed || !snapshot.trusted}
                                showErrors={props.showErrors}
                                hasError={mappingMessages.length > 0}
                                errorId={mappingErrorId}
                                idSuffix={legacy ? undefined : idKey.replace(/^calculation-?/, '')}
                                labelPrefix={labelPrefix}
                            />
                            <FieldError id={mappingErrorId} messages={mappingMessages} show={props.showErrors} />
                        </>
                    )}
                    {activeOption.projection.kind === 'chart' && (
                        <>
                            <p className="nuke-reference-help">
                                Single complete numeric series from the selected chart. Chart x/y values become point coordinates and
                                values; no trace fallback is applied.
                            </p>
                            <FieldError id={mappingErrorId} messages={mappingMessages} show={props.showErrors} />
                        </>
                    )}
                    {calcDraft.source.kind !== '' && (
                        <div className="nuke-reference-field">
                            <label htmlFor={legacy ? 'nuke-reference-calc-source-label' : `nuke-reference-calc-source-label-${idKey}`}>
                                Source label
                            </label>
                            <EscapeSafeInput
                                id={legacy ? 'nuke-reference-calc-source-label' : `nuke-reference-calc-source-label-${idKey}`}
                                type="text"
                                value={calcDraft.source.label}
                                maxLength={REFERENCE_TEXT_LIMITS.maxLabel}
                                aria-invalid={props.showErrors && props.errors.label.length > 0 ? true : undefined}
                                aria-describedby={
                                    props.errors.label.length > 0
                                        ? legacy
                                            ? 'nuke-reference-calc-source-label-error'
                                            : `nuke-reference-calc-source-label-error-${idKey}`
                                        : undefined
                                }
                                onChange={(event) => controller.setSourceLabel('calculation', event.target.value, slotId)}
                            />
                            <FieldError
                                id={legacy ? 'nuke-reference-calc-source-label-error' : `nuke-reference-calc-source-label-error-${idKey}`}
                                messages={props.errors.label}
                                show={props.showErrors}
                            />
                        </div>
                    )}
                    {calcDraft.source.kind !== '' && (
                        <>
                            <p className="nuke-reference-source-label-display">
                                <strong>Selected source:</strong>{' '}
                                <span className="nuke-reference-source-label-text">{calcDraft.source.label}</span>
                            </p>
                            <p className="nuke-reference-help">
                                {calcDraft.source.kind === 'pin' ? 'Frozen pin snapshot' : 'Captured output identity'} · Run:{' '}
                                <span className="nuke-reference-source-label-text">{calcDraft.source.run ?? 'Run'}</span>. Re-resolved
                                immediately before comparing; the notebook is never modified or run.
                            </p>
                        </>
                    )}
                    {activePreview ? (
                        <CalculationSeriesPreview preview={activePreview} />
                    ) : activeOption.projection.kind === 'table' ? (
                        <p className="nuke-reference-preview-count">
                            {activeOption.projection.table.totalRows} data rows · {activeOption.projection.table.columns.length} columns
                        </p>
                    ) : null}
                    {props.errors.source.length > 0 && (
                        <FieldError id={sourceErrorId} messages={props.errors.source} show={props.showErrors} />
                    )}
                </div>
            ) : (
                <div className="nuke-reference-source-summary">
                    {fallbackSelected && selectedRef && (
                        <>
                            <p className="nuke-reference-help">
                                The previously selected calculation source is not in the current option list. It can be restored from an
                                applied snapshot, but selecting it again is required before comparing.
                            </p>
                            {calcDraft.source.label && (
                                <p className="nuke-reference-source-label-display">
                                    <strong>Selected source:</strong>{' '}
                                    <span className="nuke-reference-source-label-text">{calcDraft.source.label}</span>
                                </p>
                            )}
                        </>
                    )}
                    {selectedDescription && !selectedDescription.selectable && (
                        <p className="nuke-reference-error">{selectedDescription.reason}</p>
                    )}
                    <FieldError id={mappingErrorId} messages={mappingMessages} show={props.showErrors} />
                    <FieldError id={sourceErrorId} messages={[...props.errors.source, ...props.errors.label]} show={props.showErrors} />
                </div>
            )}
        </div>
    );
}

function EvidenceField(props: {
    readonly role: 'reference' | 'calculation';
    readonly snapshot: ReferenceSessionView;
    readonly controller: ReferenceSessionController;
    readonly errors: SideErrorBuckets;
    readonly showErrors: boolean;
    readonly side?: ReferenceSessionView['session']['draft']['reference'];
    readonly slotId?: string;
    readonly idKey?: string;
    readonly labelPrefix?: string;
}): React.ReactElement {
    const { role, snapshot, controller, slotId } = props;
    const side = props.side ?? snapshot.session.draft[role];
    const idKey = props.idKey ?? role;
    const options: readonly string[] = role === 'reference' ? EVIDENCE_OPTIONS : CALCULATION_EVIDENCE_OPTIONS;
    const id = `nuke-reference-evidence-${idKey}`;
    const errorId = `nuke-reference-evidence-error-${idKey}`;
    const roleLabel = props.labelPrefix ?? (role === 'reference' ? 'Reference' : 'Calculation');
    const hasError = props.showErrors && props.errors.evidence.length > 0;
    return (
        <div className="nuke-reference-field">
            <label htmlFor={id}>{roleLabel} evidence</label>
            <EscapeSafeSelect
                id={id}
                aria-label={`${roleLabel} evidence`}
                value={side.source.evidence}
                disabled={snapshot.disposed || !snapshot.trusted}
                aria-invalid={hasError ? true : undefined}
                aria-describedby={hasError ? errorId : undefined}
                onChange={(event) => {
                    controller.setEvidence(role, event.target.value as Evidence | CalculationEvidence | '', slotId);
                }}
            >
                <option value="">Choose evidence</option>
                {options.map((option) => (
                    <option key={option} value={option}>
                        {REFERENCE_EVIDENCE_LABELS[option as Evidence | CalculationEvidence] ?? option}
                    </option>
                ))}
            </EscapeSafeSelect>
            <FieldError id={errorId} messages={props.errors.evidence} show={props.showErrors} />
        </div>
    );
}

function MeaningFields(props: {
    readonly role: 'reference' | 'calculation';
    readonly snapshot: ReferenceSessionView;
    readonly controller: ReferenceSessionController;
    readonly errors: SideErrorBuckets;
    readonly showErrors: boolean;
    readonly uncertaintyMapped: boolean;
    readonly side?: ReferenceSessionView['session']['draft']['reference'];
    readonly slotId?: string;
    readonly idKey?: string;
    readonly labelPrefix?: string;
    readonly activeView?: ReferenceSessionView;
}): React.ReactElement {
    const { role, snapshot, controller, slotId } = props;
    const side = props.side ?? snapshot.session.draft[role];
    const idKey = props.idKey ?? role;
    const activeView = props.activeView ?? snapshot;
    const constraints = role === 'calculation' ? activeView.calculationConstraints : {};
    const hints = role === 'calculation' ? (activeView.calculationPreview?.hints ?? {}) : {};
    const roleLabel = props.labelPrefix ?? (role === 'reference' ? 'Reference' : 'Calculation');
    const errorIdBase = `nuke-reference-meaning-error-${idKey}`;
    const fields: readonly (keyof MeaningDraft)[] = [
        'quantity',
        'unit',
        'coordinate',
        'coordinateUnit',
        'sampling',
        'normalization',
        'region',
        'state',
        'spectral',
        'particle',
        'score'
    ];
    const supportedOption = (field: keyof MeaningDraft, value: unknown): boolean => {
        if (typeof value !== 'string' || value.length === 0) {
            return false;
        }
        if (field === 'sampling') {
            return SAMPLING_OPTIONS.includes(value as Sampling);
        }
        if (field === 'spectral') {
            return SPECTRAL_DECLARATION_OPTIONS.includes(value as SpectralDeclaration);
        }
        if (field === 'uncertaintyMeaning') {
            return UNCERTAINTY_TYPE_OPTIONS.includes(value as UncertaintyType);
        }
        return true;
    };
    const renderField = (field: keyof MeaningDraft): React.ReactElement => {
        const id = `nuke-reference-${idKey}-meaning-${field}`;
        const errorId = `${errorIdBase}-${field}`;
        const rawLockedValue = role === 'calculation' ? (constraints as Partial<Meaning>)[field] : undefined;
        const locked = supportedOption(field, rawLockedValue);
        const rawHintValue = role === 'calculation' ? hints[field] : undefined;
        const hintValue = supportedOption(field, rawHintValue) ? (rawHintValue as string) : undefined;
        const hintActive = hintValue !== undefined && side.meaning[field] === hintValue && !locked;
        const messages = props.errors.meaning[field];
        const hasError = props.showErrors && messages.length > 0;
        const lockId = `${id}-lock`;
        const describedBy = [hasError ? errorId : undefined, locked ? lockId : undefined].filter(Boolean).join(' ') || undefined;
        const labelText = REFERENCE_SETUP_MEANING_LABELS[field];
        const isSelect = field === 'sampling' || field === 'spectral' || field === 'uncertaintyMeaning';
        if (isSelect) {
            const selectValue =
                field === 'sampling'
                    ? SAMPLING_OPTIONS.includes(side.meaning.sampling as Sampling)
                        ? side.meaning.sampling
                        : ''
                    : field === 'spectral'
                      ? SPECTRAL_DECLARATION_OPTIONS.includes(side.meaning.spectral as SpectralDeclaration)
                          ? side.meaning.spectral
                          : ''
                      : UNCERTAINTY_TYPE_OPTIONS.includes(side.meaning.uncertaintyMeaning as UncertaintyType)
                        ? side.meaning.uncertaintyMeaning
                        : '';
            const handleChange = (value: string): void => {
                if (field === 'sampling') {
                    controller.setSampling(role, value as Sampling | '', slotId);
                } else if (field === 'spectral') {
                    controller.setMeaningField(role, 'spectral', value, slotId);
                } else {
                    controller.setMeaningField(role, 'uncertaintyMeaning', value, slotId);
                }
            };
            return (
                <div className="nuke-reference-field" key={field}>
                    <label htmlFor={id}>{labelText}</label>
                    <EscapeSafeSelect
                        id={id}
                        value={selectValue}
                        disabled={locked || snapshot.disposed || !snapshot.trusted}
                        aria-invalid={hasError ? true : undefined}
                        aria-describedby={describedBy}
                        onChange={(event) => {
                            if (!locked) {
                                handleChange(event.target.value);
                            }
                        }}
                    >
                        {field === 'sampling' && (
                            <>
                                <option value="">Choose sampling rule</option>
                                {SAMPLING_OPTIONS.map((option) => (
                                    <option key={option} value={option}>
                                        {REFERENCE_SAMPLING_LABELS[option]}
                                    </option>
                                ))}
                            </>
                        )}
                        {field === 'spectral' && (
                            <>
                                <option value="">Choose data type</option>
                                {SPECTRAL_DECLARATION_OPTIONS.map((option) => (
                                    <option key={option} value={option}>
                                        {SPECTRAL_DECLARATION_LABELS[option]}
                                    </option>
                                ))}
                            </>
                        )}
                        {field === 'uncertaintyMeaning' && (
                            <>
                                <option value="">Choose uncertainty type</option>
                                {UNCERTAINTY_TYPE_OPTIONS.map((option) => (
                                    <option key={option} value={option}>
                                        {UNCERTAINTY_TYPE_LABELS[option]}
                                    </option>
                                ))}
                            </>
                        )}
                    </EscapeSafeSelect>
                    {locked && (
                        <p className="nuke-reference-lock-note" id={lockId}>
                            Locked by source metadata
                        </p>
                    )}
                    {hintActive && <p className="nuke-reference-hint">Suggested from the selected output; editable suggestion only.</p>}
                    {field === 'spectral' && (
                        <p className="nuke-reference-help">Spectral data requires explicit particle and score declarations.</p>
                    )}
                    {field === 'uncertaintyMeaning' && (
                        <p className="nuke-reference-help">
                            Only absolute standard uncertainty in y units is supported; relative, percent or interval data require
                            correction outside the tool.
                        </p>
                    )}
                    <FieldError id={errorId} messages={messages} show={props.showErrors} />
                </div>
            );
        }
        return (
            <div className="nuke-reference-field" key={field}>
                <label htmlFor={id}>{labelText}</label>
                <EscapeSafeInput
                    id={id}
                    type="text"
                    value={side.meaning[field]}
                    readOnly={locked}
                    aria-readonly={locked ? true : undefined}
                    aria-invalid={hasError ? true : undefined}
                    aria-describedby={describedBy}
                    onChange={(event) => {
                        if (!locked) {
                            controller.setMeaningField(role, field, event.target.value, slotId);
                        }
                    }}
                />
                {locked && (
                    <p className="nuke-reference-lock-note" id={lockId}>
                        Locked by source metadata
                    </p>
                )}
                {hintActive && <p className="nuke-reference-hint">Suggested from the selected output; editable suggestion only.</p>}
                <FieldError id={errorId} messages={messages} show={props.showErrors} />
            </div>
        );
    };
    return (
        <div className="nuke-reference-meaning">
            <h4 className="nuke-reference-subheading">Scientific meaning</h4>
            <p className="nuke-reference-help">
                Declare {roleLabel.toLowerCase()} metadata explicitly. Fields marked locked keep source constraints; suggestions remain
                editable. No metadata is copied between sides.
            </p>

            {fields.map(renderField)}
            {props.uncertaintyMapped && renderField('uncertaintyMeaning')}
            {props.errors.meaningGroup.length > 0 && props.showErrors && (
                <FieldError id={`${errorIdBase}-group`} messages={props.errors.meaningGroup} show={props.showErrors} />
            )}
        </div>
    );
}

function SideGroup(props: {
    readonly role: 'reference' | 'calculation';
    readonly snapshot: ReferenceSessionView;
    readonly controller: ReferenceSessionController;
    readonly showErrors: boolean;
    readonly kind: 'csv' | 'notebook';
    readonly host: 'browser' | 'electron';
    readonly calculationOptions: readonly ReferenceCalculationOption[];
    readonly optionKey?: string;
    readonly onOptionKeyChange?: (key: string) => void;
    readonly tableMapping?: CalculationTableMapping;
    readonly onTableMappingChange?: (next: CalculationTableMapping) => void;
    readonly collisionNote?: string;
    readonly side?: ReferenceSessionView['session']['draft']['reference'];
    readonly slotId?: string;
    readonly idKey?: string;
    readonly labelPrefix?: string;
    readonly cardHeading?: string;
    readonly slotView?: ReferenceSessionView;
}): React.ReactElement {
    const { role, snapshot, controller, slotId } = props;
    const side = props.side ?? snapshot.session.draft[role];
    const idKey = props.idKey ?? role;
    const labelPrefix = props.labelPrefix ?? (role === 'reference' ? 'Reference' : 'Calculation');
    const slotView = props.slotView ?? snapshot;
    const issues = role === 'calculation' && slotId ? (snapshot.slotIssues[slotId] ?? []) : roleIssues(snapshot, role);
    const errors = classifySideErrors(issues, role, props.showErrors);
    const roleLabel = props.cardHeading ?? (role === 'reference' ? 'Reference data' : 'Calculation');
    const headingId = idKey === role ? `nuke-reference-group-heading-${role}` : `nuke-reference-group-heading-${idKey}`;
    const uncertaintyMapped =
        props.kind === 'csv'
            ? role === 'calculation' && slotId
                ? slotView.mappingInputs.calculation.u !== undefined
                : snapshot.mappingInputs[role].u !== undefined
            : slotView.calculationPreview?.u !== undefined || (props.tableMapping !== undefined && props.tableMapping.u !== '');
    const citationRequired = side.source.evidence === 'experiment' || side.source.evidence === 'published-calculation';
    const confirmLabel = role === 'reference' ? 'reference' : labelPrefix.toLowerCase();
    return (
        <section className="nuke-reference-group" aria-labelledby={headingId}>
            <h3 id={headingId}>{roleLabel}</h3>
            <EvidenceField
                role={role}
                snapshot={snapshot}
                controller={controller}
                errors={errors}
                showErrors={props.showErrors}
                side={side}
                slotId={slotId}
                idKey={idKey}
                labelPrefix={labelPrefix}
            />
            {role === 'reference' ? (
                <>
                    <div className="nuke-reference-field">
                        <h4 className="nuke-reference-subheading">Source</h4>
                        <FileChooserAndStatus
                            role={role}
                            snapshot={snapshot}
                            controller={controller}
                            host={props.host}
                            errors={errors}
                            showErrors={props.showErrors}
                            collisionNote={props.collisionNote}
                            side={side}
                            idKey={idKey}
                            labelPrefix={labelPrefix}
                        />
                    </div>
                    <div className="nuke-reference-field">
                        <h4 className="nuke-reference-subheading">Grid and columns</h4>
                        <CsvMappingFields
                            role={role}
                            snapshot={snapshot}
                            controller={controller}
                            errors={errors}
                            showErrors={props.showErrors}
                            side={side}
                            idKey={idKey}
                            labelPrefix={labelPrefix}
                        />
                    </div>
                </>
            ) : (
                <CalculationSourceSection
                    options={props.calculationOptions}
                    snapshot={slotView}
                    controller={controller}
                    host={props.host}
                    errors={errors}
                    showErrors={props.showErrors}
                    optionKey={props.optionKey ?? 'local-csv'}
                    onOptionKeyChange={props.onOptionKeyChange ?? (() => undefined)}
                    tableMapping={props.tableMapping ?? { x: '', y: '', u: '' }}
                    onTableMappingChange={props.onTableMappingChange ?? (() => undefined)}
                    collisionNote={props.collisionNote}
                    side={side}
                    slotId={slotId}
                    idKey={idKey}
                    labelPrefix={labelPrefix}
                />
            )}
            <MeaningFields
                role={role}
                snapshot={snapshot}
                controller={controller}
                errors={errors}
                showErrors={props.showErrors}
                uncertaintyMapped={uncertaintyMapped}
                side={side}
                slotId={slotId}
                idKey={idKey}
                labelPrefix={labelPrefix}
                activeView={slotView}
            />
            <div className="nuke-reference-field">
                <label htmlFor={`nuke-reference-transformations-${idKey}`}>Transformations applied</label>
                <EscapeSafeTextarea
                    id={`nuke-reference-transformations-${idKey}`}
                    rows={2}
                    maxLength={REFERENCE_TEXT_LIMITS.maxNote}
                    value={side.transformations}
                    placeholder="None — no conversion applied"
                    aria-invalid={props.showErrors && errors.transformations.length > 0 ? true : undefined}
                    aria-describedby={errors.transformations.length > 0 ? `nuke-reference-transformations-error-${idKey}` : undefined}
                    onChange={(event) => controller.setTransformations(role, event.target.value, slotId)}
                />
                <p className="nuke-reference-help">Record any preparation applied outside the tool; none is assumed.</p>
                <FieldError
                    id={`nuke-reference-transformations-error-${idKey}`}
                    messages={errors.transformations}
                    show={props.showErrors}
                />
            </div>
            <div className="nuke-reference-provenance">
                <h4 className="nuke-reference-subheading">Provenance</h4>
                <div className="nuke-reference-field">
                    <label htmlFor={`nuke-reference-citation-${idKey}`}>
                        Citation or attribution{citationRequired ? ' (required)' : ''}
                    </label>
                    <EscapeSafeInput
                        id={`nuke-reference-citation-${idKey}`}
                        type="text"
                        maxLength={REFERENCE_TEXT_LIMITS.maxCitation}
                        value={side.source.citation}
                        aria-required={citationRequired ? true : undefined}
                        aria-invalid={props.showErrors && errors.citation.length > 0 ? true : undefined}
                        aria-describedby={errors.citation.length > 0 ? `nuke-reference-citation-error-${idKey}` : undefined}
                        onChange={(event) => controller.setCitation(role, event.target.value, slotId)}
                    />
                    <p className="nuke-reference-help">
                        Required for experiment and published sources; plain text DOI or version/table locator (no automatic link
                        resolution).
                    </p>
                    <FieldError id={`nuke-reference-citation-error-${idKey}`} messages={errors.citation} show={props.showErrors} />
                </div>
                <div className="nuke-reference-field">
                    <label htmlFor={`nuke-reference-note-${idKey}`}>Source note</label>
                    <EscapeSafeInput
                        id={`nuke-reference-note-${idKey}`}
                        type="text"
                        maxLength={REFERENCE_TEXT_LIMITS.maxNote}
                        value={side.source.note}
                        aria-invalid={props.showErrors && errors.note.length > 0 ? true : undefined}
                        aria-describedby={errors.note.length > 0 ? `nuke-reference-note-error-${idKey}` : undefined}
                        onChange={(event) => controller.setNote(role, event.target.value, slotId)}
                    />
                    <FieldError id={`nuke-reference-note-error-${idKey}`} messages={errors.note} show={props.showErrors} />
                </div>
            </div>
            <div className="nuke-reference-field nuke-reference-confirm-field">
                <span className="nuke-reference-checkbox-label">
                    <input
                        type="checkbox"
                        id={`nuke-reference-confirm-${idKey}`}
                        checked={side.confirmed}
                        disabled={snapshot.disposed || !snapshot.trusted}
                        aria-describedby={errors.confirmation.length > 0 ? `nuke-reference-confirm-error-${idKey}` : undefined}
                        aria-invalid={props.showErrors && errors.confirmation.length > 0 ? true : undefined}
                        onChange={(event) => controller.confirm(role, event.target.checked, slotId)}
                        onKeyDown={(event) => stopEscapePropagation(event)}
                    />
                    <label htmlFor={`nuke-reference-confirm-${idKey}`}>Confirm {confirmLabel} scientific metadata above</label>
                </span>
                <p className="nuke-reference-help">Confirmation is separate for each side. Editing metadata resets this confirmation.</p>
                <FieldError id={`nuke-reference-confirm-error-${idKey}`} messages={errors.confirmation} show={props.showErrors} />
            </div>
            {props.showErrors && errors.unmatched.length > 0 && (
                <FieldError
                    id={idKey === role ? `nuke-reference-side-errors-${role}` : `nuke-reference-side-errors-${idKey}`}
                    messages={errors.unmatched}
                    show={props.showErrors}
                />
            )}
        </section>
    );
}

function summarizeMeaning(meaning: MeaningDraft): string {
    const entries = [
        meaning.quantity,
        meaning.unit,
        meaning.coordinate,
        meaning.coordinateUnit,
        meaning.sampling,
        meaning.normalization,
        meaning.region,
        meaning.state
    ]
        .map((value) => (value ? String(value) : 'Not set'))
        .join(' · ');
    const dataType = SPECTRAL_DECLARATION_OPTIONS.includes(meaning.spectral as SpectralDeclaration)
        ? SPECTRAL_DECLARATION_LABELS[meaning.spectral as SpectralDeclaration]
        : 'Not set';
    const uncertaintyType = UNCERTAINTY_TYPE_OPTIONS.includes(meaning.uncertaintyMeaning as UncertaintyType)
        ? UNCERTAINTY_TYPE_LABELS[meaning.uncertaintyMeaning as UncertaintyType]
        : undefined;
    const extras = [
        `Data type: ${dataType}`,
        uncertaintyType ? `Uncertainty type: ${uncertaintyType}` : undefined,
        meaning.particle ? `particle ${meaning.particle}` : undefined,
        meaning.score ? `score ${meaning.score}` : undefined
    ].filter((value): value is string => !!value);
    return `${entries} · ${extras.join(' · ')}`;
}

function sourceSummary(
    side: ReferenceSessionView['session']['draft']['reference'],
    role: 'reference' | 'calculation',
    restored = false
): string {
    if (!side.source.kind) {
        return 'No source selected';
    }
    const digest = side.source.digest
        ? `SHA-256 ${shortDigest(side.source.digest)}…`
        : side.source.digestAvailable
          ? 'digest pending'
          : 'digest unavailable';
    if (side.source.kind === 'csv') {
        const parsed = side.parsed;
        const mapping = side.mapping;
        const mappingText = mapping
            ? mapping.kind === 'points'
                ? `points x=${parsed?.headers[mapping.x] ?? mapping.x}, y=${parsed?.headers[mapping.y] ?? mapping.y}${
                      mapping.u !== undefined ? `, u=${parsed?.headers[mapping.u] ?? mapping.u}` : ''
                  }`
                : `bins low=${parsed?.headers[mapping.low] ?? mapping.low}, high=${parsed?.headers[mapping.high] ?? mapping.high}, y=${
                      parsed?.headers[mapping.y] ?? mapping.y
                  }${mapping.u !== undefined ? `, u=${parsed?.headers[mapping.u] ?? mapping.u}` : ''}`
            : 'columns not mapped';
        return `Local CSV · ${side.source.label} · ${digest} · ${mappingText}${parsed ? ` · ${parsed.records.length} rows` : ''}`;
    }
    const preview = role === 'calculation' ? (side.notebookMapping ?? undefined) : undefined;
    const mappingText = preview
        ? preview.kind === 'single-chart'
            ? 'single series'
            : `table x=${preview.xId}, y=${preview.yId}${preview.uId ? `, u=${preview.uId}` : ''}`
        : '';
    return `${side.source.kind === 'pin' ? 'Frozen pin' : restored ? 'Captured notebook output (restored copy)' : 'Live output'} · ${
        side.source.label
    } · run ${side.source.run ?? 'not recorded'}${mappingText ? ` · ${mappingText}` : ''}`;
}

function reviewSide(
    side: ReferenceSessionView['session']['draft']['reference'],
    heading: string,
    role: 'reference' | 'calculation',
    restored = false
): React.ReactElement {
    return (
        <div className="nuke-reference-review-side" key={heading}>
            <h4>{heading}</h4>
            <dl className="nuke-reference-summary-list">
                <div>
                    <dt>Evidence</dt>
                    <dd>{evidenceLabel(side.source.evidence)}</dd>
                </div>
                <div>
                    <dt>Source</dt>
                    <dd className="nuke-reference-wrap">{sourceSummary(side, role, restored)}</dd>
                </div>
                <div>
                    <dt>Meaning</dt>
                    <dd className="nuke-reference-wrap">{summarizeMeaning(side.meaning)}</dd>
                </div>
                <div>
                    <dt>Transformations</dt>
                    <dd className="nuke-reference-wrap">{side.transformations.trim() || 'None'}</dd>
                </div>
                <div>
                    <dt>Citation</dt>
                    <dd className="nuke-reference-wrap">{side.source.citation.trim() || 'None'}</dd>
                </div>
                <div>
                    <dt>Note</dt>
                    <dd className="nuke-reference-wrap">{side.source.note.trim() || 'None'}</dd>
                </div>
                <div>
                    <dt>Confirmed</dt>
                    <dd>{side.confirmed ? 'Confirmed' : 'Not confirmed'}</dd>
                </div>
                {side.pendingReadId && (
                    <div>
                        <dt>Pending</dt>
                        <dd>Reading local file…</dd>
                    </div>
                )}
            </dl>
        </div>
    );
}

function ReviewSummary(props: { readonly snapshot: ReferenceSessionView }): React.ReactElement {
    const { snapshot } = props;
    const draft = snapshot.session.draft;
    const calculations = snapshot.comparisonDraft.calculations;
    const multi = calculations.length > 1;
    const selectionText = multi
        ? `${draft.reference.source.label || 'reference'} vs ${calculations.length} calculations`
        : `${draft.reference.source.label || 'reference'} vs ${draft.calculation.source.label || 'calculation'}`;
    return (
        <details className="nuke-reference-review">
            <summary>Review selection ({selectionText})</summary>
            <div className="nuke-reference-review-body">
                {reviewSide(draft.reference, 'Reference data', 'reference', snapshot.restoredSnapshot)}
                {multi
                    ? calculations.map((candidate, index) =>
                          reviewSide(candidate.side, `Calculation ${index + 1}`, 'calculation', snapshot.restoredSnapshot)
                      )
                    : reviewSide(draft.calculation, 'Calculation', 'calculation', snapshot.restoredSnapshot)}
            </div>
        </details>
    );
}

function AppliedSummary(props: {
    readonly snapshot: ReferenceSessionView;
    readonly controller: ReferenceSessionController;
}): React.ReactElement | null {
    const { snapshot, controller } = props;
    const applied = snapshot.session.applied;
    const group = snapshot.session.appliedGroup;
    if (!applied && !group) {
        return null;
    }
    const sourceDigest = (source: { readonly kind: string; readonly digest?: string; readonly run?: string }): string => {
        if (source.kind === 'csv') {
            return `SHA-256 ${shortDigest(source.digest ?? '')}…`;
        }
        return `${
            source.kind === 'pin'
                ? snapshot.restoredSnapshot
                    ? 'Frozen pin (restored copy)'
                    : 'Frozen pin'
                : snapshot.restoredSnapshot
                  ? 'Captured notebook output (restored copy)'
                  : 'Live output'
        } · run ${source.run ?? 'Run'}`;
    };
    const reference = group?.reference ?? (applied as NonNullable<typeof applied>).reference;
    const members = group
        ? group.members.map((member) => ({
              label: member.calculation.source.label,
              source: member.calculation.source
          }))
        : [
              {
                  label: (applied as NonNullable<typeof applied>).calculation.source.label,
                  source: (applied as NonNullable<typeof applied>).calculation.source
              }
          ];
    const revision = group?.revision ?? (applied as NonNullable<typeof applied>).revision;
    const rowCount = group?.members[0]?.rows.length ?? (applied as NonNullable<typeof applied>).rows.length;
    return (
        <section className="nuke-reference-applied" aria-label="Applied comparison">
            <details>
                <summary className="nuke-reference-applied-header">
                    <strong>Applied comparison</strong>
                    {snapshot.restoredSnapshot && <span className="nuke-reference-restored-badge">Restored snapshot</span>}
                    <span className="nuke-reference-revision">Revision {revision}</span>
                </summary>
                <dl className="nuke-reference-summary-list">
                    <div>
                        <dt>Reference</dt>
                        <dd className="nuke-reference-wrap">
                            <span className="nuke-reference-source-label-text">{reference.source.label}</span>
                            {' · '}
                            {evidenceLabel(reference.source.evidence)}
                            {' · '}
                            {sourceDigest(reference.source)}
                            {reference.source.citation ? ` · ${reference.source.citation}` : ''}
                        </dd>
                    </div>
                    {members.map((member, index) => (
                        <div key={`${member.label}-${index}`}>
                            <dt>{members.length > 1 ? `Calculation ${index + 1}` : 'Calculation'}</dt>
                            <dd className="nuke-reference-wrap">
                                <span className="nuke-reference-source-label-text">{member.label}</span>
                                {' · '}
                                {evidenceLabel(member.source.evidence)}
                                {' · '}
                                {sourceDigest(member.source)}
                                {member.source.citation ? ` · ${member.source.citation}` : ''}
                            </dd>
                        </div>
                    ))}
                    <div>
                        <dt>Rows</dt>
                        <dd>{rowCount}</dd>
                    </div>
                </dl>
                <p className="nuke-reference-frozen-note">
                    Applied snapshot is frozen; later edits to the draft do not change it. Exports use this displayed result.
                </p>
            </details>
            <p className="nuke-reference-divergence" role="status" aria-live="polite" aria-atomic="true">
                {snapshot.diverged ? REFERENCE_DIVERGENCE_COPY : ''}
            </p>
            <div className="nuke-reference-applied-actions" hidden={!snapshot.diverged}>
                <Tooltip content={snapshot.diverged ? 'Restore the exact applied selection' : 'No draft changes to revert'} position="top">
                    <span>
                        <button
                            type="button"
                            className="nuke-reference-button"
                            disabled={!snapshot.diverged || snapshot.disposed || !snapshot.trusted}
                            onClick={() => controller.revert()}
                        >
                            Revert
                        </button>
                    </span>
                </Tooltip>
            </div>
        </section>
    );
}

function sideHasContent(side: ReferenceSessionView['session']['draft']['reference']): boolean {
    if (
        side.source.id ||
        side.source.kind ||
        side.source.label ||
        side.source.digest ||
        side.source.run ||
        side.source.evidence ||
        side.source.citation ||
        side.source.note ||
        side.source.digestAvailable === false ||
        side.parsed ||
        side.mapping ||
        side.sourceRef ||
        side.notebookMapping ||
        side.transformations ||
        side.leadingComments ||
        side.confirmed ||
        side.pendingReadId
    ) {
        return true;
    }
    return Object.values(side.meaning).some((value) => typeof value === 'string' && value.trim().length > 0);
}

function draftHasContent(snapshot: ReferenceSessionView): boolean {
    if (sideHasContent(snapshot.session.draft.reference)) {
        return true;
    }
    return snapshot.comparisonDraft.calculations.some((candidate) => sideHasContent(candidate.side));
}

function liveSummary(snapshot: ReferenceSessionView): string {
    if (!snapshot.trusted) {
        return 'Workspace trust is required for reference comparison.';
    }
    if (snapshot.disposed) {
        return 'Reference comparison is closed.';
    }
    const pendingRoles: string[] = [];
    if (snapshot.pending.reference) {
        pendingRoles.push('reference');
    }
    const multi = snapshot.slotIds.length > 1;
    snapshot.slotIds.forEach((slotId, index) => {
        if (snapshot.slotPending[slotId]) {
            pendingRoles.push(multi ? `calculation ${index + 1}` : 'calculation');
        }
    });
    if (pendingRoles.length > 0) {
        return `Reading ${pendingRoles.join(' and ')} local CSV file${pendingRoles.length > 1 ? 's' : ''}… Compare reference is disabled while reading.`;
    }
    const issues = mergeIssues(snapshot.validationIssues, snapshot.session.issues);
    if (issues.length > 0) {
        const first = issues.slice(0, 3).map((entry) => entry.message);
        const remaining = issues.length > first.length ? ` (${issues.length - first.length} more)` : '';
        return `${issues.length} ${issues.length === 1 ? 'item needs' : 'items need'} attention: ${first.join(' ')}${remaining}`;
    }
    const appliedRevision = snapshot.session.appliedGroup?.revision ?? snapshot.session.applied?.revision;
    if (appliedRevision !== undefined && !snapshot.diverged) {
        return `Applied reference comparison revision ${appliedRevision} is up to date.`;
    }
    if (appliedRevision !== undefined && snapshot.diverged) {
        return multi
            ? 'Draft changes differ from the applied snapshot. Confirm every calculation and the reference to compare again.'
            : 'Draft changes differ from the applied snapshot. Confirm both sides to compare again.';
    }
    return multi
        ? `Ready to compare reference and ${snapshot.slotIds.length} calculations.`
        : 'Ready to compare reference and calculation.';
}

function makeSlotView(
    snapshot: ReferenceSessionView,
    slotId: string,
    side: ReferenceSessionView['session']['draft']['calculation']
): ReferenceSessionView {
    if (snapshot.activeSlotId === slotId) {
        return snapshot;
    }
    const pendingCalculation = snapshot.slotPending[slotId] !== undefined ? snapshot.slotPending[slotId] : side.pendingReadId !== undefined;
    const details = snapshot.slotDetails?.[slotId];
    const { calculationPreview: _activePreview, ...rest } = snapshot;
    void _activePreview;
    return {
        ...rest,
        pending: { reference: snapshot.pending.reference, calculation: pendingCalculation },
        validationIssues: snapshot.slotIssues[slotId] ?? [],
        mappingInputs: {
            reference: snapshot.mappingInputs.reference,
            calculation: details?.mappingInputs ?? mappingInputsFromSide(side)
        },
        calculationConstraints: details?.constraints ?? ({} as Partial<Meaning>),
        hintsConflicts: details?.hintsConflicts ?? ([] as readonly string[]),
        ...(details?.preview ? { calculationPreview: details.preview } : {})
    } as ReferenceSessionView;
}

function calculationCardCollisionNote(
    snapshot: ReferenceSessionView,
    index: number,
    side: ReferenceSessionView['session']['draft']['calculation']
): string | undefined {
    if (side.source.kind !== 'csv') {
        return undefined;
    }
    const label = side.source.label.trim();
    if (!label) {
        return undefined;
    }
    const others = [
        snapshot.session.draft.reference,
        ...snapshot.comparisonDraft.calculations.filter((_, candidateIndex) => candidateIndex !== index).map((candidate) => candidate.side)
    ].filter((candidate) => candidate.source.kind === 'csv' && candidate.source.label.trim() === label);
    if (others.length === 0) {
        return undefined;
    }
    const digestKnown = side.source.digestAvailable !== false && typeof side.source.digest === 'string' && side.source.digest.length > 0;
    const otherKnown = others.every(
        (other) => other.source.digestAvailable !== false && typeof other.source.digest === 'string' && other.source.digest.length > 0
    );
    const same = digestKnown && otherKnown && others.some((other) => other.source.digest === side.source.digest);
    const different = digestKnown && otherKnown && others.some((other) => other.source.digest !== side.source.digest);
    return same
        ? 'Same file name and digest as another side.'
        : different
          ? 'Same file name as another side, with different contents (distinct digests).'
          : 'Same file name as another side; digest comparison is unavailable or incomplete.';
}

function CalculationCard(props: {
    readonly snapshot: ReferenceSessionView;
    readonly controller: ReferenceSessionController;
    readonly calculationOptions: readonly ReferenceCalculationOption[];
    readonly host: 'browser' | 'electron';
    readonly slotId: string;
    readonly index: number;
    readonly count: number;
    readonly heading: string;
    readonly showErrors: boolean;
    readonly onMove: (slotId: string, delta: -1 | 1) => void;
}): React.ReactElement {
    const { snapshot, controller, calculationOptions, host, slotId, index, count, heading, showErrors } = props;
    const candidate = snapshot.comparisonDraft.calculations.find((entry) => entry.slotId === slotId);
    const side = candidate?.side ?? snapshot.session.draft.calculation;
    const idKey = `calculation-${index + 1}`;
    const labelPrefix = `Calculation ${index + 1}`;
    const active = snapshot.activeSlotId === slotId;
    const slotView = makeSlotView(snapshot, slotId, side);
    const [expanded, setExpanded] = React.useState(true);
    const initialOptionKey = side.sourceRef ? `option:${calculationRefOptionKey(side.sourceRef)}` : 'local-csv';
    const [optionKey, setOptionKey] = React.useState<string>(initialOptionKey);
    const [tableMapping, setTableMapping] = React.useState<CalculationTableMapping>(() => {
        const mapping = side.notebookMapping;
        return mapping && mapping.kind === 'table' ? { x: mapping.xId, y: mapping.yId, u: mapping.uId ?? '' } : { x: '', y: '', u: '' };
    });
    const previousRefKey = React.useRef<string | undefined>(side.sourceRef ? calculationRefOptionKey(side.sourceRef) : undefined);
    React.useEffect(() => {
        const currentRefKey = side.sourceRef ? calculationRefOptionKey(side.sourceRef) : undefined;
        if (currentRefKey !== previousRefKey.current) {
            previousRefKey.current = currentRefKey;
            if (currentRefKey) {
                setOptionKey(`option:${currentRefKey}`);
                const mapping = side.notebookMapping;
                setTableMapping(
                    mapping && mapping.kind === 'table' ? { x: mapping.xId, y: mapping.yId, u: mapping.uId ?? '' } : { x: '', y: '', u: '' }
                );
            } else if (side.source.kind === 'csv') {
                setOptionKey('local-csv');
                setTableMapping({ x: '', y: '', u: '' });
            }
        } else if (currentRefKey && side.notebookMapping?.kind === 'table') {
            const mapping = side.notebookMapping;
            const nextMapping = { x: mapping.xId, y: mapping.yId, u: mapping.uId ?? '' };
            setTableMapping((previous) =>
                previous.x === nextMapping.x && previous.y === nextMapping.y && previous.u === nextMapping.u ? previous : nextMapping
            );
        } else if (!currentRefKey && side.source.kind === 'csv' && optionKey !== 'local-csv') {
            setOptionKey('local-csv');
            setTableMapping({ x: '', y: '', u: '' });
        }
    }, [side.sourceRef, side.source.kind, side.notebookMapping, optionKey]);
    const activate = (): void => {
        if (snapshot.activeSlotId !== slotId) {
            controller.setActiveCalculation(slotId);
        }
    };
    const handleTableMappingChange = React.useCallback(
        (next: CalculationTableMapping): void => {
            activate();
            const option = calculationOptions.find((candidateOption) => calculationOptionKey(candidateOption) === optionKey);
            const result = applyCalculationTableMapping(controller, option, next, slotId);
            setTableMapping(result.mapping);
        },
        [calculationOptions, controller, optionKey, slotId, snapshot.activeSlotId]
    );
    const regionId = `nuke-reference-calc-region-${slotId}`;
    const calcOptionMode: 'csv' | 'notebook' = optionKey === 'local-csv' ? 'csv' : 'notebook';
    const run = side.source.kind === 'pin' || side.source.kind === 'output' ? side.source.run : undefined;
    return (
        <article
            className={`nuke-reference-calc-card${active ? ' active' : ''}`}
            id={`nuke-reference-calc-card-${slotId}`}
            tabIndex={-1}
            aria-labelledby={`nuke-reference-group-heading-${idKey}`}
            onPointerDownCapture={activate}
            onFocusCapture={activate}
            onClickCapture={activate}
        >
            <div className="nuke-reference-calc-card-toolbar">
                <button
                    type="button"
                    className="nuke-reference-link-button nuke-reference-calc-collapse"
                    aria-expanded={expanded}
                    aria-controls={regionId}
                    aria-label={`${expanded ? 'Collapse' : 'Expand'} ${heading}`}
                    onClick={() => setExpanded((value) => !value)}
                >
                    {expanded ? 'Collapse' : 'Expand'}
                </button>
                {active && <span className="nuke-reference-calc-active-badge">Editing</span>}
                {run && <span className="nuke-reference-calc-run">Run: {run}</span>}
                {count > 1 && (
                    <>
                        <button
                            type="button"
                            className="nuke-reference-link-button nuke-reference-calc-move"
                            aria-label={`Move ${heading} up`}
                            disabled={index === 0}
                            onClick={() => props.onMove(slotId, -1)}
                        >
                            Move up
                        </button>
                        <button
                            type="button"
                            className="nuke-reference-link-button nuke-reference-calc-move"
                            aria-label={`Move ${heading} down`}
                            disabled={index === count - 1}
                            onClick={() => props.onMove(slotId, 1)}
                        >
                            Move down
                        </button>
                    </>
                )}
                {count > 1 && (
                    <button
                        type="button"
                        className="nuke-reference-button nuke-reference-calc-remove"
                        aria-label={`Remove ${heading}`}
                        onClick={() => controller.removeCalculation(slotId)}
                    >
                        Remove
                    </button>
                )}
            </div>
            {expanded && (
                <div id={regionId} className="nuke-reference-calc-card-body">
                    <SideGroup
                        role="calculation"
                        snapshot={snapshot}
                        slotView={slotView}
                        controller={controller}
                        showErrors={showErrors}
                        kind={calcOptionMode}
                        host={host}
                        calculationOptions={calculationOptions}
                        optionKey={optionKey}
                        onOptionKeyChange={setOptionKey}
                        tableMapping={tableMapping}
                        onTableMappingChange={handleTableMappingChange}
                        collisionNote={calculationCardCollisionNote(snapshot, index, side)}
                        side={side}
                        slotId={slotId}
                        idKey={idKey}
                        labelPrefix={labelPrefix}
                        cardHeading={heading}
                    />
                </div>
            )}
        </article>
    );
}

/** Accessible Reference comparison setup component. */
export function ReferenceSetup(props: ReferenceSetupProps): React.ReactElement {
    const { controller } = props;
    const snapshot = useControllerSnapshot(controller);
    const calculationOptions = props.calculationOptions ?? [];
    const host = props.host ?? 'browser';
    const [attempted, setAttempted] = React.useState(false);
    const [interacted, setInteracted] = React.useState(false);
    const appliedRevision = snapshot.session.appliedGroup?.revision ?? snapshot.session.applied?.revision;
    const hasApplied = snapshot.session.applied !== undefined || snapshot.session.appliedGroup !== undefined;
    const multi = snapshot.slotIds.length > 1;
    const focusSlotRef = React.useRef<string | undefined>(undefined);
    const [expanded, setExpanded] = React.useState<boolean>(() => !hasApplied || snapshot.diverged);
    const calcDraft = snapshot.session.draft.calculation;
    const initialOptionKey = React.useMemo(
        () => (calcDraft.sourceRef ? `option:${calculationRefOptionKey(calcDraft.sourceRef)}` : 'local-csv'),
        []
    );
    const [optionKey, setOptionKey] = React.useState<string>(initialOptionKey);
    const [tableMapping, setTableMapping] = React.useState<CalculationTableMapping>(() => {
        const mapping = calcDraft.notebookMapping;
        return mapping && mapping.kind === 'table' ? { x: mapping.xId, y: mapping.yId, u: mapping.uId ?? '' } : { x: '', y: '', u: '' };
    });
    const previousCalcRefKey = React.useRef<string | undefined>(
        calcDraft.sourceRef ? calculationRefOptionKey(calcDraft.sourceRef) : undefined
    );
    React.useLayoutEffect(() => {
        if (!hasApplied) {
            setExpanded(true);
        } else if (snapshot.diverged) {
            setExpanded(true);
        } else {
            setExpanded(false);
        }
    }, [appliedRevision, hasApplied, snapshot.diverged]);
    React.useEffect(() => {
        const currentRefKey = calcDraft.sourceRef ? calculationRefOptionKey(calcDraft.sourceRef) : undefined;
        if (currentRefKey !== previousCalcRefKey.current) {
            previousCalcRefKey.current = currentRefKey;
            if (currentRefKey) {
                setOptionKey(`option:${currentRefKey}`);
                const mapping = calcDraft.notebookMapping;
                setTableMapping(
                    mapping && mapping.kind === 'table' ? { x: mapping.xId, y: mapping.yId, u: mapping.uId ?? '' } : { x: '', y: '', u: '' }
                );
            } else if (calcDraft.source.kind === 'csv') {
                setOptionKey('local-csv');
                setTableMapping({ x: '', y: '', u: '' });
            }
        } else if (currentRefKey && calcDraft.notebookMapping?.kind === 'table') {
            const mapping = calcDraft.notebookMapping;
            const nextMapping = { x: mapping.xId, y: mapping.yId, u: mapping.uId ?? '' };
            setTableMapping((previous) =>
                previous.x === nextMapping.x && previous.y === nextMapping.y && previous.u === nextMapping.u ? previous : nextMapping
            );
        } else if (!currentRefKey && calcDraft.source.kind === 'csv' && optionKey !== 'local-csv') {
            setOptionKey('local-csv');
            setTableMapping({ x: '', y: '', u: '' });
        }
    }, [calcDraft.sourceRef, calcDraft.source.kind, calcDraft.notebookMapping, optionKey]);
    React.useEffect(() => {
        if (!snapshot.trusted) {
            setAttempted(false);
            setInteracted(false);
        }
    }, [snapshot.trusted]);
    React.useEffect(() => {
        const slotId = focusSlotRef.current;
        if (!slotId || typeof document === 'undefined') {
            return;
        }
        focusSlotRef.current = undefined;
        const target = document.getElementById(`nuke-reference-calc-card-${slotId}`);
        if (target && typeof target.focus === 'function') {
            target.focus();
        }
    }, [snapshot.slotIds]);
    const handleAddCalculation = (): void => {
        const result = controller.addCalculation();
        if (result.ok && result.slotId) {
            focusSlotRef.current = result.slotId;
        }
    };
    const handleMoveCalculation = React.useCallback(
        (slotId: string, delta: -1 | 1): void => {
            const order = snapshot.slotIds.slice();
            const from = order.indexOf(slotId);
            const to = from + delta;
            if (from < 0 || to < 0 || to >= order.length) {
                return;
            }
            [order[from], order[to]] = [order[to], order[from]];
            controller.reorderCalculations(order);
        },
        [controller, snapshot.slotIds]
    );
    const cardHeadings = React.useMemo(() => {
        const calculations = snapshot.comparisonDraft.calculations;
        const labels = calculations.map((candidate) => candidate.side.source.label.trim());
        const seen: Record<string, number> = {};
        return calculations.map((candidate, index) => {
            const label = labels[index];
            if (!label) {
                return `Calculation ${index + 1}`;
            }
            seen[label] = (seen[label] ?? 0) + 1;
            const suffix = seen[label] > 1 ? ` (${seen[label]})` : '';
            return `Calculation ${index + 1}: ${label}${suffix}`;
        });
    }, [snapshot.comparisonDraft.calculations]);

    const handleTableMappingChange = React.useCallback(
        (next: CalculationTableMapping): void => {
            const option = calculationOptions.find((candidate) => calculationOptionKey(candidate) === optionKey);
            const result = applyCalculationTableMapping(controller, option, next);
            setTableMapping(result.mapping);
        },
        [calculationOptions, controller, optionKey]
    );

    const errorsVisible = attempted || interacted || snapshot.session.issues.length > 0 || draftHasContent(snapshot);
    const liveText = liveSummary(snapshot);
    const referenceSource = snapshot.session.draft.reference.source;
    const calcSource = snapshot.session.draft.calculation.source;
    const bothCsv = referenceSource.kind === 'csv' && calcSource.kind === 'csv';
    const sameLabel = bothCsv && referenceSource.label.trim() === calcSource.label.trim();
    const bothDigestsKnown =
        bothCsv &&
        referenceSource.digestAvailable !== false &&
        calcSource.digestAvailable !== false &&
        typeof referenceSource.digest === 'string' &&
        referenceSource.digest.length > 0 &&
        typeof calcSource.digest === 'string' &&
        calcSource.digest.length > 0;
    const sameDigest = bothDigestsKnown && referenceSource.digest === calcSource.digest;
    const differentDigest = bothDigestsKnown && referenceSource.digest !== calcSource.digest;
    const collisionNote = sameLabel
        ? sameDigest
            ? 'Same file name and digest as the other side.'
            : differentDigest
              ? 'Same file name as the other side, with different contents (distinct digests).'
              : 'Same file name as the other side; digest comparison is unavailable or incomplete.'
        : undefined;
    const global = globalIssues(snapshot);
    const rootClass = ['nuke-reference-setup', props.className].filter(Boolean).join(' ');
    if (!snapshot.trusted) {
        return (
            <section className={rootClass} data-trusted="false" aria-label="Reference comparison setup">
                <div className="nuke-reference-trust-blocked" role="alert">
                    <h3>Reference comparison needs a trusted workspace</h3>
                    <p>
                        Trust this workspace to choose local CSV files and compare values. No files are read while untrusted. Ordinary
                        Results remains available outside Reference mode.
                    </p>
                </div>
            </section>
        );
    }
    if (snapshot.disposed) {
        return (
            <section className={rootClass} data-disposed="true" aria-label="Reference comparison setup">
                <p className="nuke-reference-status" role="status">
                    Reference comparison is closed.
                </p>
            </section>
        );
    }
    const calcOptionMode: 'csv' | 'notebook' = optionKey === 'local-csv' ? 'csv' : 'notebook';
    const anySlotPending = snapshot.slotIds.some((slotId) => snapshot.slotPending[slotId]) || snapshot.pending.calculation;
    const applyDisabledReason = snapshot.disposed
        ? 'The reference session is closed.'
        : !snapshot.trusted
          ? 'Workspace trust is required before comparing.'
          : snapshot.pending.reference || anySlotPending
            ? 'Wait for the selected CSV file to finish reading.'
            : snapshot.validationIssues.length > 0
              ? snapshot.validationIssues[0].message
              : undefined;
    const handleApply = (): void => {
        setAttempted(true);
        controller.apply();
    };
    const showToggle = hasApplied && !snapshot.diverged;
    const showFields = expanded || !hasApplied || snapshot.diverged;
    return (
        <section
            className={rootClass}
            data-trusted="true"
            data-collapsed={showFields ? 'false' : 'true'}
            data-diverged={snapshot.diverged ? 'true' : 'false'}
            aria-label="Reference comparison setup"
            onClick={() => setInteracted(true)}
            onChange={() => setInteracted(true)}
            onKeyDown={(event) => {
                stopEscapePropagation(event);
                setInteracted(true);
            }}
        >
            <header className="nuke-reference-setup-header">
                <h2 className="nuke-reference-title">Compare reference data</h2>
                {showToggle && (
                    <button
                        type="button"
                        className="nuke-reference-link-button"
                        aria-expanded={expanded}
                        aria-controls="nuke-reference-setup-fields"
                        onClick={() => setExpanded((value) => !value)}
                    >
                        {expanded ? 'Hide setup' : 'Edit setup'}
                    </button>
                )}
            </header>
            <AppliedSummary snapshot={snapshot} controller={controller} />
            {showFields && (
                <div className="nuke-reference-fields" id="nuke-reference-setup-fields">
                    <div className="nuke-reference-groups">
                        <SideGroup
                            role="reference"
                            snapshot={snapshot}
                            controller={controller}
                            showErrors={errorsVisible}
                            kind="csv"
                            host={host}
                            calculationOptions={calculationOptions}
                        />
                        {multi ? (
                            <div className="nuke-reference-calculation-cards" role="group" aria-label="Calculations">
                                {snapshot.comparisonDraft.calculations.map((candidate, index) => (
                                    <CalculationCard
                                        key={candidate.slotId}
                                        snapshot={snapshot}
                                        controller={controller}
                                        calculationOptions={calculationOptions}
                                        host={host}
                                        slotId={candidate.slotId}
                                        index={index}
                                        count={snapshot.slotIds.length}
                                        heading={cardHeadings[index] ?? `Calculation ${index + 1}`}
                                        showErrors={errorsVisible}
                                        onMove={handleMoveCalculation}
                                    />
                                ))}
                            </div>
                        ) : (
                            <SideGroup
                                role="calculation"
                                snapshot={snapshot}
                                controller={controller}
                                showErrors={errorsVisible}
                                kind={calcOptionMode}
                                host={host}
                                calculationOptions={calculationOptions}
                                optionKey={optionKey}
                                onOptionKeyChange={setOptionKey}
                                tableMapping={tableMapping}
                                onTableMappingChange={handleTableMappingChange}
                                collisionNote={collisionNote}
                            />
                        )}
                    </div>
                    <div className="nuke-reference-calc-toolbar">
                        <button
                            type="button"
                            className="nuke-reference-button nuke-reference-add-calculation"
                            disabled={snapshot.disposed || !snapshot.trusted || snapshot.slotIds.length >= 3}
                            aria-describedby="nuke-reference-calc-cap"
                            onClick={handleAddCalculation}
                        >
                            Add calculation
                        </button>
                        <p className="nuke-reference-cap-note" id="nuke-reference-calc-cap">
                            {snapshot.slotIds.length >= 3
                                ? 'Maximum of three calculations reached.'
                                : 'Up to three calculations can share one reference.'}
                        </p>
                    </div>
                    <ReviewSummary snapshot={snapshot} />
                </div>
            )}
            <div className="nuke-reference-actions">
                <p
                    className={showFields ? 'nuke-reference-live-summary' : 'nuke-reference-visually-hidden'}
                    role="status"
                    aria-live="polite"
                    aria-atomic="true"
                >
                    {liveText}
                </p>
                {showFields && snapshot.session.notice && (
                    <p className="nuke-reference-notice" role="status">
                        {snapshot.session.notice}
                    </p>
                )}
                {errorsVisible && global.length > 0 && (
                    <div className="nuke-reference-global-errors" role="alert">
                        {global.map((issue, index) => (
                            <p key={`${issue.code}-${index}`} className="nuke-reference-error">
                                {issue.message}
                            </p>
                        ))}
                    </div>
                )}
                <div className="nuke-reference-action-row">
                    {showFields && (
                        <Tooltip
                            content={
                                applyDisabledReason ??
                                (multi
                                    ? 'Compare the confirmed reference and calculations'
                                    : 'Compare the confirmed reference and calculation')
                            }
                            position="top"
                        >
                            <span>
                                <button
                                    type="button"
                                    className="nuke-reference-primary-button"
                                    disabled={!snapshot.canApply}
                                    aria-describedby="nuke-reference-setup-apply-help"
                                    onClick={handleApply}
                                >
                                    Compare reference
                                </button>
                            </span>
                        </Tooltip>
                    )}
                    <Tooltip content="Clear both the draft and the applied snapshot in Reference mode only" position="top">
                        <span>
                            <button type="button" className="nuke-reference-button" onClick={() => controller.clearReference()}>
                                Clear reference
                            </button>
                        </span>
                    </Tooltip>
                    <span className="nuke-reference-visually-hidden" id="nuke-reference-setup-apply-help">
                        Compare reference requires both sides complete, confirmed, compatible and no pending file reads.
                    </span>
                </div>
            </div>
        </section>
    );
}
