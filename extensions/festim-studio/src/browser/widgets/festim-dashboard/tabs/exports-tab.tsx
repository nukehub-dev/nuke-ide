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
 * Exports tab.
 *
 * Authors the full derived suite (volume and surface total/average/max/min,
 * surface flux, `CustomQuantity` with species/n/T/D/x/t kwargs), `CustomFieldExport`,
 * `ReactionRateExport` (`both|forward|backward`), the 1D profile, and field
 * exports across `vtx|vtkhdf|xdmf|checkpoint`. `GasPressure` needs an
 * enclosure (and the discontinuous problem family). Checkpoint exports are
 * restart inputs (`read_function_from_file`), never a visualization format.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { NukeEmptyState, NukeFormRow, NukePanel, NukeSection, NukeSelect, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { FestimState } from '../../../../common/festim-state-schema';
import { inferCheckpointBackend } from '../../../../common/festim-state-schema';
import { FestimGuide } from './festim-guide';
import { CoordinateSystemGuide } from './coordinate-system-guide';
import {
    asExportExt,
    DERIVED_EXPORT_KINDS,
    FIELD_EXPORT_KINDS,
    FIELD_FORMATS,
    formatExportTimesInput,
    gasSpeciesNamesOf,
    isDerivedExportKind,
    nextId,
    parseExportTimesInput,
    validateDerivedFilename,
    type FestimExportExt
} from './festim-permeation-state';

export interface ExportsTabProps {
    state: FestimState;
    onChange: (next: FestimState) => void;
}

const DERIVED_LABELS: Record<string, string> = {
    TotalVolume: 'TotalVolume (∫u dV)',
    AverageVolume: 'AverageVolume',
    MaximumVolume: 'MaximumVolume',
    MinimumVolume: 'MinimumVolume',
    TotalSurface: 'TotalSurface (∫u dΓ)',
    AverageSurface: 'AverageSurface',
    MaximumSurface: 'MaximumSurface',
    MinimumSurface: 'MinimumSurface',
    SurfaceFlux: 'SurfaceFlux (∫(-D∇c·n + c·v·n)dΓ)',
    CustomQuantity: 'CustomQuantity'
};

const FIELD_LABELS: Record<string, string> = {
    SpeciesExport: 'SpeciesExport',
    TemperatureExport: 'TemperatureExport',
    CustomFieldExport: 'CustomFieldExport',
    ReactionRateExport: 'ReactionRateExport',
    Profile1D: 'Profile1DExport'
};

function defaultDerivedFilename(kind: string): string {
    return `${kind.toLowerCase()}.csv`;
}

export function ExportsTab(props: ExportsTabProps): React.ReactElement {
    const state = props.state;
    const [derivedPick, setDerivedPick] = React.useState<string>('TotalVolume');
    const [fieldPick, setFieldPick] = React.useState<string>('SpeciesExport');
    const [fieldFormat, setFieldFormat] = React.useState<string>('vtkhdf');
    const [gasPick, setGasPick] = React.useState<string>('');

    const commit = (mutator: (next: FestimState) => void): void => {
        const next = JSON.parse(JSON.stringify(state)) as FestimState;
        mutator(next);
        props.onChange(next);
    };

    const speciesOptions = state.species.map((entry) => ({ value: String(entry.id), label: entry.name }));
    const volumeOptions = state.subdomains
        .filter((entry) => entry.kind === 'volume')
        .map((entry) => ({ value: String(entry.id), label: `Volume ${entry.id}` }));
    const coordinateSystem = state.mesh[0]?.coordinateSystem ?? 'cartesian';
    const nonCartesian = coordinateSystem !== 'cartesian';
    const derivedPickDisabled = nonCartesian && derivedPick !== 'SurfaceFlux';
    const exportTimeAtol = state.settings.exportTimeAtol ?? 0;
    const exportTimeRtol = state.settings.exportTimeRtol ?? 1e-5;

    const addDerived = (): void => {
        commit((next) => {
            const id = nextId(next.exports);
            next.exports.push({
                id,
                kind: derivedPick,
                speciesId: next.species[0]?.id,
                subdomainId: next.subdomains.find((entry) => entry.kind === 'volume')?.id,
                filename: defaultDerivedFilename(derivedPick)
            });
        });
    };

    const addField = (): void => {
        commit((next) => {
            const id = nextId(next.exports);
            const lower = fieldPick.toLowerCase();
            const extension = fieldFormat === 'checkpoint' ? 'bp' : fieldFormat;
            next.exports.push({
                id,
                kind: fieldPick,
                speciesId: next.species[0]?.id,
                subdomainId: next.subdomains.find((entry) => entry.kind === 'volume')?.id,
                filename: fieldPick === 'Profile1D' ? 'profile.csv' : `${lower}.${extension}`,
                format: fieldPick === 'Profile1D' ? undefined : fieldFormat,
                direction: fieldPick === 'ReactionRateExport' ? 'both' : undefined
            });
        });
    };

    const updateExport = (id: number, updates: Partial<FestimExportExt>): void => {
        commit((next) => {
            const entry = next.exports.find((candidate) => candidate.id === id);
            if (entry !== undefined) {
                Object.assign(asExportExt(entry), updates);
            }
        });
    };

    const removeExport = (id: number): void => {
        commit((next) => {
            next.exports = next.exports.filter((candidate) => candidate.id !== id);
        });
    };

    return (
        <div className="festim-tab-pane">
            <FestimGuide
                icon="graph-line"
                title="How to export results"
                steps={[
                    'Add a derived quantity (TotalVolume, SurfaceFlux, AverageVolume, ...) to write a CSV time series.',
                    'Add a field export (SpeciesExport, TemperatureExport, Profile1D) for whole-field output.',
                    'Use checkpoint for restart input; visualization formats cannot be read back.',
                    'Derived quantities need Cartesian coordinates; non-Cartesian cases use Profile1D and VTKHDF field output.'
                ]}
            >
                Exports determine what the run writes and what the Results tab can chart. Field files are checked for existence; derived
                CSVs and the 1D profile are charted.
            </FestimGuide>
            <NukePanel title="Derived quantities (CSV)">
                <p className="festim-hint">
                    Derived quantities write a scalar time series (`t(s)`, `title`, filename ends `.csv`/`.txt`), charted after a run. Only
                    Cartesian supports derived quantities (except `SurfaceFlux`).
                </p>
                {nonCartesian && <CoordinateSystemGuide system={coordinateSystem} showDerivedRule />}
                <NukeFormRow label="Add derived export" hint="Volume and surface integrals, flux, and custom quantities.">
                    <div className="festim-inline-controls">
                        <Tooltip content="Choose a derived export class to add." position="bottom">
                            <NukeSelect
                                ariaLabel="Derived export kind"
                                value={derivedPick}
                                options={DERIVED_EXPORT_KINDS.map((kind) => ({
                                    value: kind,
                                    label: DERIVED_LABELS[kind] ?? kind,
                                    disabled: nonCartesian && kind !== 'SurfaceFlux'
                                }))}
                                onChange={setDerivedPick}
                            />
                        </Tooltip>
                        <Tooltip
                            content={
                                derivedPickDisabled
                                    ? `${coordinateSystem} meshes support only SurfaceFlux among derived quantities; use a Profile1D/field export for the rest.`
                                    : 'Add the derived export.'
                            }
                            position="bottom"
                        >
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button"
                                onClick={addDerived}
                                disabled={derivedPickDisabled}
                            >
                                <i className="codicon codicon-add" aria-hidden="true" />
                                <span className="festim-action-label">Add derived</span>
                            </button>
                        </Tooltip>
                    </div>
                </NukeFormRow>
                {state.exports.filter((entry) => isDerivedExportKind(entry.kind)).length === 0 && (
                    <NukeEmptyState
                        icon="graph-line"
                        title="No derived export"
                        message="Add a CSV inventory, flux, or custom quantity series."
                    />
                )}
                {state.exports
                    .filter((entry) => isDerivedExportKind(entry.kind))
                    .map((entry) => {
                        const ext = asExportExt(entry);
                        const filenameError = entry.filename !== undefined ? validateDerivedFilename(entry.filename) : undefined;
                        return (
                            <div className="festim-path-anchor" key={entry.id} data-festim-path={`exports.${entry.id}`}>
                                <NukeSection title={`${entry.kind} ${entry.id}`} icon="graph-line">
                                    <div className="festim-card-header">
                                        <span className="festim-card-title">{entry.kind}</span>
                                        <Tooltip content={`Remove export ${entry.id}.`} position="bottom">
                                            <button
                                                type="button"
                                                className="theia-button secondary festim-icon-button"
                                                aria-label={`Remove export ${entry.id}`}
                                                onClick={() => removeExport(entry.id)}
                                            >
                                                <i className="codicon codicon-trashcan" aria-hidden="true" />
                                            </button>
                                        </Tooltip>
                                    </div>
                                    <NukeFormRow label="Species" hint="Species this quantity tracks.">
                                        <NukeSelect
                                            ariaLabel={`Species for export ${entry.id}`}
                                            value={ext.speciesId !== undefined ? String(ext.speciesId) : ''}
                                            options={[{ value: '', label: 'Select species...' }, ...speciesOptions]}
                                            onChange={(value) =>
                                                updateExport(entry.id, { speciesId: value === '' ? undefined : Number(value) })
                                            }
                                        />
                                    </NukeFormRow>
                                    <NukeFormRow label="Subdomain" hint="Volume or surface subdomain the quantity integrates over.">
                                        <NukeSelect
                                            ariaLabel={`Subdomain for export ${entry.id}`}
                                            value={ext.subdomainId !== undefined ? String(ext.subdomainId) : ''}
                                            options={[{ value: '', label: 'Select subdomain...' }, ...volumeOptions]}
                                            onChange={(value) =>
                                                updateExport(entry.id, { subdomainId: value === '' ? undefined : Number(value) })
                                            }
                                        />
                                    </NukeFormRow>
                                    <NukeFormRow label="Filename (.csv/.txt)" hint="CSV header is t(s), title; one row per step.">
                                        <input
                                            aria-label={`Filename for export ${entry.id}`}
                                            className="theia-input festim-text-input"
                                            type="text"
                                            value={entry.filename ?? ''}
                                            onChange={(event) => updateExport(entry.id, { filename: event.target.value })}
                                        />
                                    </NukeFormRow>
                                    {filenameError !== undefined && <p className="festim-error">{filenameError}</p>}
                                    {nonCartesian && entry.kind !== 'SurfaceFlux' && (
                                        <p className="festim-error">
                                            Derived quantity exports are not implemented on {coordinateSystem} meshes; keep SurfaceFlux or
                                            use a Profile1D/SpeciesExport field file.
                                        </p>
                                    )}
                                    {entry.kind === 'CustomQuantity' && (
                                        <NukeFormRow
                                            label="CSV title"
                                            hint="Header title in the derived CSV; defaults to the custom name at codegen."
                                        >
                                            <input
                                                aria-label={`CSV title for export ${entry.id}`}
                                                className="theia-input festim-text-input"
                                                type="text"
                                                value={ext.title ?? ''}
                                                placeholder={entry.name ?? 'custom'}
                                                onChange={(event) =>
                                                    updateExport(entry.id, {
                                                        title: event.target.value.trim().length > 0 ? event.target.value : undefined
                                                    })
                                                }
                                            />
                                        </NukeFormRow>
                                    )}
                                    {entry.kind === 'CustomQuantity' && (
                                        <NukeFormRow
                                            label="Expression"
                                            hint="Callable kwargs A/B/n/T/D/D_<species>/x/t; species names, n, T, D, x, t."
                                        >
                                            <textarea
                                                aria-label={`Custom quantity expression for ${entry.id}`}
                                                className="theia-input festim-mono-input"
                                                rows={2}
                                                value={ext.expression ?? ''}
                                                onChange={(event) => updateExport(entry.id, { expression: event.target.value })}
                                            />
                                        </NukeFormRow>
                                    )}
                                    {(entry.kind === 'TotalVolume' || entry.kind === 'AverageVolume') && (
                                        <p className="festim-hint">Derived CSV (`t(s),value`) charted in Results after a run.</p>
                                    )}
                                    {entry.kind === 'SurfaceFlux' && (
                                        <p className="festim-hint">
                                            Surface flux ∫(-D∇c·n + c·v·n)dΓ with drift injected. The one derived quantity allowed outside
                                            Cartesian.
                                        </p>
                                    )}
                                </NukeSection>
                            </div>
                        );
                    })}
            </NukePanel>

            <NukePanel title="Field exports">
                <p className="festim-hint">
                    Field exports write whole-field files per timestep. `checkpoint` is a restart input (`read_function_from_file`), never a
                    visualization format: viz formats interpolate onto geometry nodes and cannot be read back.
                </p>
                <NukeFormRow label="Add field export" hint="Species/temperature/custom/reaction-rate fields and the 1D profile.">
                    <div className="festim-inline-controls">
                        <Tooltip content="Choose a field export class to add." position="bottom">
                            <NukeSelect
                                ariaLabel="Field export kind"
                                value={fieldPick}
                                options={FIELD_EXPORT_KINDS.map((kind) => ({ value: kind, label: FIELD_LABELS[kind] ?? kind }))}
                                onChange={setFieldPick}
                            />
                        </Tooltip>
                        <Tooltip content="Choose the field file format." position="bottom">
                            <NukeSelect
                                ariaLabel="Field export format"
                                value={fieldFormat}
                                options={FIELD_FORMATS.map((format) => ({ value: format, label: format }))}
                                onChange={setFieldFormat}
                            />
                        </Tooltip>
                        <Tooltip content="Add the field export." position="bottom">
                            <button type="button" className="theia-button secondary festim-action-button" onClick={addField}>
                                <i className="codicon codicon-add" aria-hidden="true" />
                                <span className="festim-action-label">Add field</span>
                            </button>
                        </Tooltip>
                    </div>
                </NukeFormRow>
                {state.exports.filter((entry) => (FIELD_EXPORT_KINDS as readonly string[]).includes(entry.kind)).length === 0 && (
                    <NukeEmptyState icon="archive" title="No field export" message="Add a field file or a 1D profile." />
                )}
                {state.exports
                    .filter((entry) => (FIELD_EXPORT_KINDS as readonly string[]).includes(entry.kind))
                    .map((entry) => {
                        const ext = asExportExt(entry);
                        return (
                            <div className="festim-path-anchor" key={entry.id} data-festim-path={`exports.${entry.id}`}>
                                <NukeSection title={`${entry.kind} ${entry.id}`} icon="archive">
                                    <div className="festim-card-header">
                                        <span className="festim-card-title">{entry.kind}</span>
                                        <Tooltip content={`Remove export ${entry.id}.`} position="bottom">
                                            <button
                                                type="button"
                                                className="theia-button secondary festim-icon-button"
                                                aria-label={`Remove export ${entry.id}`}
                                                onClick={() => removeExport(entry.id)}
                                            >
                                                <i className="codicon codicon-trashcan" aria-hidden="true" />
                                            </button>
                                        </Tooltip>
                                    </div>
                                    <NukeFormRow label="Species" hint="Species this field tracks.">
                                        <NukeSelect
                                            ariaLabel={`Species for export ${entry.id}`}
                                            value={ext.speciesId !== undefined ? String(ext.speciesId) : ''}
                                            options={[{ value: '', label: 'Select species...' }, ...speciesOptions]}
                                            onChange={(value) =>
                                                updateExport(entry.id, { speciesId: value === '' ? undefined : Number(value) })
                                            }
                                        />
                                    </NukeFormRow>
                                    <NukeFormRow label="Filename" hint="Directory is part of the filename.">
                                        <input
                                            aria-label={`Filename for export ${entry.id}`}
                                            className="theia-input festim-text-input"
                                            type="text"
                                            value={entry.filename ?? ''}
                                            onChange={(event) => updateExport(entry.id, { filename: event.target.value })}
                                        />
                                    </NukeFormRow>
                                    <ExportTimesEditor
                                        exportId={entry.id}
                                        label="Times (s)"
                                        times={entry.times}
                                        atol={exportTimeAtol}
                                        rtol={exportTimeRtol}
                                        onChange={(times) => updateExport(entry.id, { times })}
                                    />
                                    {(entry.format ?? '').toLowerCase() === 'checkpoint' && (
                                        <NukeFormRow
                                            label="Checkpoint backend"
                                            hint="Inferred from the filename extension; the run script passes the matching io4dolfinx backend."
                                        >
                                            <span
                                                className="festim-placeholder-value"
                                                aria-label={`Checkpoint backend for export ${entry.id}`}
                                            >
                                                {inferCheckpointBackend(entry.filename) ?? 'adios2'} (.bp/.h5)
                                            </span>
                                        </NukeFormRow>
                                    )}
                                    {state.problemKind === 'discontinuous' &&
                                        entry.kind === 'CustomFieldExport' &&
                                        entry.subdomainId !== undefined &&
                                        entry.times !== undefined &&
                                        entry.times.length > 0 && (
                                            <p className="festim-warning">
                                                Mixed-domain custom fields are evaluated on a submesh; a time-dependent expression is
                                                unsupported there (dolfinx#3207). Times only select write steps.
                                            </p>
                                        )}
                                    {entry.kind === 'Profile1D' && (
                                        <p className="festim-hint">
                                            In-memory 1D profile. Parallel runs truncate it; Results warns before a multi-process run and
                                            prefers the serial path for profiles.
                                        </p>
                                    )}
                                    {entry.kind === 'TemperatureExport' && (
                                        <p className="festim-hint">Skipped if T is not time-dependent.</p>
                                    )}
                                    {entry.kind === 'CustomFieldExport' && (
                                        <NukeFormRow label="Expression" hint="Callable over t, x, T plus species values.">
                                            <textarea
                                                aria-label={`Custom field expression for ${entry.id}`}
                                                className="theia-input festim-mono-input"
                                                rows={2}
                                                value={ext.expression ?? ''}
                                                onChange={(event) => updateExport(entry.id, { expression: event.target.value })}
                                            />
                                        </NukeFormRow>
                                    )}
                                    {entry.kind === 'ReactionRateExport' && (
                                        <React.Fragment>
                                            <NukeFormRow label="Direction" hint="Both, forward, or backward rate.">
                                                <NukeSelect
                                                    ariaLabel={`Direction for export ${entry.id}`}
                                                    value={ext.direction ?? 'both'}
                                                    options={[
                                                        { value: 'both', label: 'Both' },
                                                        { value: 'forward', label: 'Forward' },
                                                        { value: 'backward', label: 'Backward' }
                                                    ]}
                                                    onChange={(value) =>
                                                        updateExport(entry.id, { direction: value as 'both' | 'forward' | 'backward' })
                                                    }
                                                />
                                            </NukeFormRow>
                                            <NukeFormRow label="Reaction" hint="Reaction whose rate is exported.">
                                                <NukeSelect
                                                    ariaLabel={`Reaction for export ${entry.id}`}
                                                    value={ext.reactionId !== undefined ? String(ext.reactionId) : ''}
                                                    options={[
                                                        { value: '', label: 'Select reaction...' },
                                                        ...state.reactions.map((reaction) => ({
                                                            value: String(reaction.id),
                                                            label: `Reaction ${reaction.id} (${reaction.kind})`
                                                        }))
                                                    ]}
                                                    onChange={(value) =>
                                                        updateExport(entry.id, { reactionId: value === '' ? undefined : Number(value) })
                                                    }
                                                />
                                            </NukeFormRow>
                                        </React.Fragment>
                                    )}
                                    {(entry.format ?? '').toLowerCase() === 'checkpoint' && (
                                        <p className="festim-hint">
                                            Checkpoint format (`.bp`/`.h5`) is a restart input for `read_function_from_file`, not a
                                            visualization format.
                                        </p>
                                    )}
                                </NukeSection>
                            </div>
                        );
                    })}
            </NukePanel>

            <NukePanel title="Gas pressure">
                {state.enclosures.length === 0 ? (
                    <React.Fragment>
                        <p className="festim-warning">
                            `GasPressure` needs a gas enclosure (discontinuous problem family, dolfinx ≥ 0.11). Add an enclosure in the
                            Enclosures tab first.
                        </p>
                        <Tooltip content="Add an enclosure in the Enclosures tab first." position="bottom">
                            <span>
                                <button type="button" className="theia-button secondary festim-action-button" disabled>
                                    <i className="codicon codicon-lock" aria-hidden="true" />
                                    <span className="festim-action-label">Add GasPressure (needs an enclosure)</span>
                                </button>
                            </span>
                        </Tooltip>
                    </React.Fragment>
                ) : (
                    <React.Fragment>
                        <p className="festim-hint">
                            `GasPressure` writes the live (Pa) pressure of the picked gas species. The entry stays schema-preserved with a
                            gas-species name reference; an empty pick falls back to the first gas species at codegen.
                        </p>
                        <NukeFormRow label="Gas species" hint="Gas species whose live pressure is exported.">
                            <NukeSelect
                                ariaLabel="GasPressure gas species"
                                value={gasPick}
                                options={gasSpeciesNamesOf(state).map((name) => ({ value: name, label: name }))}
                                onChange={setGasPick}
                            />
                        </NukeFormRow>
                        <div className="festim-inline-controls">
                            <Tooltip content="Add a GasPressure export for the picked gas species." position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary festim-action-button"
                                    onClick={() => {
                                        commit((next) => {
                                            const id = nextId(next.exports);
                                            const gasSpeciesName = gasPick !== '' ? gasPick : gasSpeciesNamesOf(next)[0];
                                            next.exports.push({
                                                id,
                                                kind: 'GasPressure',
                                                name: gasSpeciesName,
                                                filename: 'gas_pressure.csv',
                                                title: `Gas pressure${gasSpeciesName !== undefined ? ` (${gasSpeciesName})` : ''}`
                                            });
                                        });
                                    }}
                                >
                                    <i className="codicon codicon-add" aria-hidden="true" />
                                    <span className="festim-action-label">Add GasPressure</span>
                                </button>
                            </Tooltip>
                        </div>
                    </React.Fragment>
                )}
            </NukePanel>
        </div>
    );
}

/** Comma-separated field-export times with live parsing, count, and near-duplicate warnings. */
function ExportTimesEditor(props: {
    exportId: number;
    label: string;
    times: number[] | undefined;
    atol: number;
    rtol: number;
    onChange: (times: number[] | undefined) => void;
}): React.ReactElement {
    const [text, setText] = React.useState(formatExportTimesInput(props.times));
    const parsed = parseExportTimesInput(text, props.atol, props.rtol);
    const preview = parsed.times.slice(0, 4).join(', ');
    return (
        <NukeFormRow
            label={props.label}
            hint="Comma-separated finite positive times; sorted and deduped. Empty exports every step. Times are SI seconds; display units apply to single-value time fields."
        >
            <div className="festim-export-times">
                <input
                    aria-label={`Times for export ${props.exportId}`}
                    className="theia-input festim-text-input"
                    type="text"
                    value={text}
                    placeholder="1, 10, 100"
                    onChange={(event) => {
                        const nextText = event.target.value;
                        setText(nextText);
                        const next = parseExportTimesInput(nextText, props.atol, props.rtol);
                        if (next.error === undefined) {
                            props.onChange(next.times.length > 0 ? next.times : undefined);
                        }
                    }}
                />
                {parsed.error !== undefined ? (
                    <p className="festim-error">{parsed.error}</p>
                ) : parsed.times.length === 0 ? (
                    <p className="festim-hint">Every step.</p>
                ) : (
                    <p className="festim-hint">
                        {parsed.times.length} time(s): {preview}
                        {parsed.times.length > 4 ? ', …' : ''}
                    </p>
                )}
                {parsed.warnings.map((warning) => (
                    <p className="festim-warning" key={warning}>
                        {warning}
                    </p>
                ))}
            </div>
        </NukeFormRow>
    );
}
