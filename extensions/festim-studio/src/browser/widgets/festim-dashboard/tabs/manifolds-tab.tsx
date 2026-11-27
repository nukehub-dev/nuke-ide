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
 * Manifolds tab.
 *
 * Authors codimensional manifolds: codim-1 `VolumeSubdomain(dim=mesh_dim-1)`
 * volumes (with their own tangential transport) and codim-2
 * `SurfaceSubdomain(dim=mesh_dim-2)` boundaries. The paired bulk↔manifold
 * exchange builder writes the two entries the discontinuous solver needs —
 * a bulk-side `ParticleFluxBC` plus a manifold-side `ParticleSource` with
 * `species_dependent_value = {c_bulk, c_man}` — converting flux H/m^2/s to a
 * volumetric H/m^3/s with `J/lambda`. Guards mirror the solver: a manifold
 * sits wholly interior or exterior, a missing codim-2 boundary (`ft=None`)
 * leaves natural zero-flux and refuses Dirichlet, `OutflowBC` is allowed on
 * manifold boundaries, only integral exports run on manifolds, and a
 * manifold never shares facets with an interface.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import {
    NukeDialog,
    NukeEmptyState,
    NukeFormRow,
    NukePanel,
    NukeSection,
    NukeSelect,
    Tooltip
} from 'nuke-essentials/lib/theme/browser/components';
import type { FestimState, FestimSubdomain } from '../../../../common/festim-state-schema';
import { FestimGuide } from './festim-guide';
import { ProblemFamilyNotice } from './problem-family-notice';
import {
    manifoldDimsOf,
    MANIFOLD_EXPORT_HINT,
    MANIFOLD_INTERFACE_OVERLAP_HINT,
    MANIFOLD_NO_BOUNDARY_HINT,
    MANIFOLD_PLACEMENT_HINT,
    MANIFOLD_TRANSPORT_HINT,
    manifoldExchangeSource,
    manifoldsOf,
    nextFacetId,
    nextId,
    numberInputValue,
    parseNumberInput
} from './festim-permeation-state';

export interface ManifoldsTabProps {
    state: FestimState;
    onChange: (next: FestimState) => void;
}

type ManifoldPlacement = 'interior' | 'exterior';

function readPlacement(entry: FestimSubdomain): ManifoldPlacement | undefined {
    const placement = (entry as unknown as Record<string, unknown>)['placement'];
    return placement === 'interior' || placement === 'exterior' ? placement : undefined;
}

export function ManifoldsTab(props: ManifoldsTabProps): React.ReactElement {
    const state = props.state;
    const { meshDim, codim1, codim2 } = manifoldDimsOf(state);
    const [exchangeOpen, setExchangeOpen] = React.useState(false);

    const commit = (mutator: (next: FestimState) => void): void => {
        const next = JSON.parse(JSON.stringify(state)) as FestimState;
        mutator(next);
        props.onChange(next);
    };

    const addManifold = (kind: 'volume' | 'surface', dim: number): void => {
        commit((next) => {
            const firstMaterial = next.materials[0];
            const entry: FestimSubdomain = { id: nextFacetId(next), kind, dim };
            if (kind === 'volume' && firstMaterial !== undefined) {
                entry.material = firstMaterial.name;
                entry.materialId = firstMaterial.id;
            }
            if (kind === 'volume' && dim === 0) {
                entry.x = next.mesh?.[0]?.vertices?.[0] ?? 0;
            }
            next.subdomains.push(entry);
        });
    };

    const addPointManifold = (): void => addManifold('volume', 0);

    const removeManifold = (id: number): void => {
        commit((next) => {
            next.subdomains = next.subdomains.filter((candidate) => candidate.id !== id);
        });
    };

    const updateManifold = (id: number, updates: Partial<FestimSubdomain>): void => {
        commit((next) => {
            const entry = next.subdomains.find((candidate) => candidate.id === id);
            if (entry !== undefined) {
                Object.assign(entry, updates);
            }
        });
    };

    const updatePlacement = (id: number, placement: string): void => {
        commit((next) => {
            const entry = next.subdomains.find((candidate) => candidate.id === id);
            if (entry !== undefined) {
                const record = entry as unknown as Record<string, unknown>;
                if (placement === 'interior' || placement === 'exterior') {
                    record['placement'] = placement;
                } else {
                    delete record['placement'];
                }
            }
        });
    };

    const updateDim = (id: number, text: string): void => {
        const parsed = parseNumberInput(text);
        if (!Number.isFinite(parsed)) {
            return;
        }
        updateManifold(id, { dim: Math.floor(parsed) });
    };

    const manifolds = manifoldsOf(state);
    const volumeManifolds = manifolds.filter((entry) => entry.kind === 'volume');
    const hasBoundary = manifolds.some((entry) => entry.kind === 'surface');

    return (
        <div className="festim-tab-pane">
            <ProblemFamilyNotice state={state} onChange={props.onChange} />
            <FestimGuide
                icon="symbol-structure"
                title="How to add manifolds"
                steps={[
                    'Add a codim-1 manifold volume for tangential transport on an interface or grain boundary.',
                    meshDim === 1
                        ? 'On a 1D mesh the codim-1 manifold is a point: add the point manifold and give it storage, sources, or reactions.'
                        : 'Optionally add a codim-2 manifold boundary for a Dirichlet or outflow condition on the manifold edge.',
                    'Use the exchange builder to pair the bulk flux with the manifold source, then check the J/λ unit note.'
                ]}
            >
                Manifolds live in the facet tag namespace and need facet-unique ids. Bulk and manifold transport couple through a paired
                boundary condition and source.
            </FestimGuide>
            <NukePanel title="Manifolds">
                <p className="festim-hint">
                    Codim-1 volumes carry `dim = mesh_dim-1` ({codim1} on this {meshDim}-D mesh) and codim-2 surfaces carry `dim =
                    mesh_dim-2` {codim2 !== undefined ? `(${codim2})` : '(not available below a 2-D mesh)'}. {MANIFOLD_TRANSPORT_HINT}
                </p>
                <div className="festim-inline-controls">
                    {meshDim === 1 ? (
                        <Tooltip content="Add a codim-1 point manifold with dim=0." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button"
                                aria-label="Add point manifold"
                                onClick={addPointManifold}
                            >
                                <i className="codicon codicon-add" aria-hidden="true" />
                                <span className="festim-action-label">Add point manifold</span>
                            </button>
                        </Tooltip>
                    ) : (
                        <Tooltip content={`Add a codim-1 manifold volume with dim=${codim1}.`} position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button"
                                aria-label="Add codim-1 manifold volume"
                                onClick={() => addManifold('volume', codim1)}
                            >
                                <i className="codicon codicon-add" aria-hidden="true" />
                                <span className="festim-action-label">Add codim-1 manifold volume</span>
                            </button>
                        </Tooltip>
                    )}
                    <Tooltip
                        content={
                            codim2 !== undefined
                                ? `Add a codim-2 manifold boundary with dim=${codim2}.`
                                : 'Codim-2 boundaries need a mesh dimension of 2 or more.'
                        }
                        position="bottom"
                    >
                        <button
                            type="button"
                            className="theia-button secondary festim-action-button"
                            aria-label="Add codim-2 boundary"
                            onClick={() => addManifold('surface', codim2 ?? 0)}
                            disabled={codim2 === undefined}
                        >
                            <i className="codicon codicon-add" aria-hidden="true" />
                            <span className="festim-action-label">Add codim-2 boundary</span>
                        </button>
                    </Tooltip>
                    <Tooltip content="Build the paired bulk flux + manifold source exchange." position="bottom">
                        <button
                            type="button"
                            className="theia-button secondary festim-action-button"
                            aria-label="Bulk↔manifold exchange"
                            onClick={() => setExchangeOpen(true)}
                            disabled={volumeManifolds.length === 0}
                        >
                            <i className="codicon codicon-arrow-swap" aria-hidden="true" />
                            <span className="festim-action-label">Bulk↔manifold exchange</span>
                        </button>
                    </Tooltip>
                </div>
                {manifolds.length === 0 && (
                    <NukeEmptyState
                        icon="symbol-structure"
                        title="No manifold"
                        message="Add a codim-1 manifold volume to carry tangential transport, then optionally a codim-2 boundary."
                        hint="Manifolds live in the facet tag namespace and need facet-unique ids."
                    />
                )}
                {manifolds.map((entry) => {
                    const dim = entry.dim ?? codim1;
                    const point = entry.kind === 'volume' && dim === 0;
                    const dimError =
                        dim !== codim1 && dim !== codim2
                            ? `dim=${dim} matches neither codim-1 (${codim1}) nor codim-2 (${codim2 ?? 'n/a'}) for this ${meshDim}-D mesh.`
                            : undefined;
                    const placement = readPlacement(entry);
                    return (
                        <div className="festim-path-anchor" key={entry.id} data-festim-path={`subdomains.${entry.id}`}>
                            <NukeSection title={`Manifold ${entry.id}`} icon="symbol-structure">
                                <div className="festim-card-header">
                                    <span className="festim-card-title">
                                        {entry.kind === 'volume' ? 'VolumeSubdomain' : 'SurfaceSubdomain'} {entry.id}
                                        {point ? ' (codim-1 point)' : dim === codim1 ? ' (codim-1)' : dim === codim2 ? ' (codim-2)' : ''}
                                    </span>
                                    <Tooltip content={`Remove manifold ${entry.id}.`} position="bottom">
                                        <button
                                            type="button"
                                            className="theia-button secondary festim-icon-button"
                                            aria-label={`Remove manifold ${entry.id}`}
                                            onClick={() => removeManifold(entry.id)}
                                        >
                                            <i className="codicon codicon-trashcan" aria-hidden="true" />
                                        </button>
                                    </Tooltip>
                                </div>
                                {dimError !== undefined && <p className="festim-error">{dimError}</p>}
                                <NukeFormRow label="dim" hint="Topological dimension of the manifold tags.">
                                    <input
                                        aria-label={`Manifold ${entry.id} dim`}
                                        className="theia-input festim-number-input"
                                        type="text"
                                        inputMode="numeric"
                                        value={numberInputValue(dim)}
                                        onChange={(event) => updateDim(entry.id, event.target.value)}
                                    />
                                </NukeFormRow>
                                {entry.kind === 'volume' && meshDim === 1 && dim === 0 && (
                                    <NukeFormRow label="Position x (m)" hint="Point-manifold coordinate along the 1D mesh.">
                                        <input
                                            aria-label={`Manifold ${entry.id} position`}
                                            className="theia-input festim-number-input"
                                            type="text"
                                            inputMode="decimal"
                                            value={numberInputValue(entry.x)}
                                            onChange={(event) => {
                                                const parsed = parseNumberInput(event.target.value);
                                                if (Number.isFinite(parsed)) {
                                                    updateManifold(entry.id, { x: parsed });
                                                }
                                            }}
                                        />
                                    </NukeFormRow>
                                )}
                                <NukeFormRow label="Placement" hint={MANIFOLD_PLACEMENT_HINT}>
                                    <NukeSelect
                                        ariaLabel={`Manifold ${entry.id} placement`}
                                        value={placement ?? ''}
                                        options={[
                                            { value: '', label: 'Wholly interior or exterior (unset)' },
                                            { value: 'interior', label: 'Wholly interior' },
                                            { value: 'exterior', label: 'Wholly exterior' }
                                        ]}
                                        onChange={(value) => updatePlacement(entry.id, value)}
                                    />
                                </NukeFormRow>
                                <p className="festim-hint">
                                    {point
                                        ? 'Codim-1 point manifold: it carries storage, sources, reactions, and exchange, but no tangential transport — drift terms are refused on a dim=0 volume.'
                                        : entry.kind === 'volume'
                                          ? 'Codim-1 manifold volume: storage, sources, reactions, and tangential transport. Fluxes arrive via the paired exchange builder above; manifold species may be areal or line densities.'
                                          : 'Codim-2 manifold boundary: only FixedConcentrationBC and OutflowBC are allowed; without it, the manifold end gets natural zero-flux.'}
                                </p>
                            </NukeSection>
                        </div>
                    );
                })}
                <p className="festim-hint">{MANIFOLD_NO_BOUNDARY_HINT}</p>
                <p className="festim-hint">
                    OutflowBC is allowed on manifold boundaries (codim-2), cancelling the divergence-form boundary term.
                </p>
                <p className="festim-hint">{MANIFOLD_EXPORT_HINT}</p>
                {state.interfaces.length > 0 && <p className="festim-warning">{MANIFOLD_INTERFACE_OVERLAP_HINT}</p>}
                {!hasBoundary && volumeManifolds.length > 0 && codim2 !== undefined && (
                    <p className="festim-warning">
                        No codim-2 boundary is authored yet (ft=None): manifold ends get natural zero-flux and Dirichlet is refused. Add a
                        codim-2 boundary or keep the zero-flux ends.
                    </p>
                )}
            </NukePanel>

            {exchangeOpen && (
                <ExchangeDialog
                    state={state}
                    onClose={() => setExchangeOpen(false)}
                    onBuild={(next) => {
                        setExchangeOpen(false);
                        props.onChange(next);
                    }}
                />
            )}
        </div>
    );
}

function ExchangeDialog(props: { state: FestimState; onClose: () => void; onBuild: (next: FestimState) => void }): React.ReactElement {
    const state = props.state;
    const manifolds = manifoldsOf(state).filter((entry) => entry.kind === 'volume');
    const boundaries = state.subdomains.filter((entry) => entry.kind === 'surface');
    const [volumeId, setVolumeId] = React.useState<string>(manifolds[0] !== undefined ? String(manifolds[0].id) : '');
    const [surfaceId, setSurfaceId] = React.useState<string>(boundaries[0] !== undefined ? String(boundaries[0].id) : '');
    const [bulkSpeciesId, setBulkSpeciesId] = React.useState<string>(state.species[0] !== undefined ? String(state.species[0].id) : '');
    const [manifoldSpeciesId, setManifoldSpeciesId] = React.useState<string>(
        state.species[0] !== undefined ? String(state.species[0].id) : ''
    );
    const [fluxText, setFluxText] = React.useState('1e18');
    const [lambdaText, setLambdaText] = React.useState('0.001');

    const flux = parseNumberInput(fluxText);
    const lambda = parseNumberInput(lambdaText);
    const sourceValue = manifoldExchangeSource(flux, lambda);
    const canBuild =
        volumeId !== '' && surfaceId !== '' && bulkSpeciesId !== '' && manifoldSpeciesId !== '' && Number.isFinite(sourceValue);

    const build = (): void => {
        if (!canBuild) {
            return;
        }
        const next = JSON.parse(JSON.stringify(state)) as FestimState;
        const bcId = nextId(next.boundaryConditions);
        const sourceId = nextId(next.sources);
        next.boundaryConditions.push({
            id: bcId,
            kind: 'particle-flux',
            subdomainId: Number(surfaceId),
            speciesId: Number(bulkSpeciesId),
            value: flux
        });
        next.sources.push({
            id: sourceId,
            kind: 'particle',
            volumeId: Number(volumeId),
            speciesId: Number(manifoldSpeciesId),
            value: sourceValue,
            speciesDependentValue: {
                c_bulk: flux,
                c_man: sourceValue
            }
        });
        props.onBuild(next);
    };

    return (
        <NukeDialog
            title="Bulk↔manifold exchange"
            onClose={props.onClose}
            footer={
                <div className="festim-inline-controls">
                    <Tooltip content="Create the flux boundary condition and the manifold source pair." position="bottom">
                        <button type="button" className="theia-button primary festim-action-button" onClick={build} disabled={!canBuild}>
                            <i className="codicon codicon-add" aria-hidden="true" />
                            <span className="festim-action-label">Build exchange pair</span>
                        </button>
                    </Tooltip>
                    <Tooltip content="Close without building." position="bottom">
                        <button type="button" className="theia-button secondary festim-action-button" onClick={props.onClose}>
                            <span className="festim-action-label">Cancel</span>
                        </button>
                    </Tooltip>
                </div>
            }
        >
            <p className="festim-hint">
                Coupling is a paired export/import: a bulk-side `ParticleFluxBC` and a manifold-side `ParticleSource` with species-dependent
                values for `c_bulk` and `c_man`. The flux is H/m^2/s but the source is H/m^3/s — convert with J/lambda before building;
                manifold species may be areal or line densities.
            </p>
            <NukeFormRow label="Manifold volume" hint="Codim-1 manifold receiving the source.">
                <NukeSelect
                    ariaLabel="Exchange manifold volume"
                    value={volumeId}
                    options={[
                        { value: '', label: 'Select manifold...' },
                        ...manifolds.map((entry) => ({ value: String(entry.id), label: `Volume ${entry.id}` }))
                    ]}
                    onChange={setVolumeId}
                />
            </NukeFormRow>
            <NukeFormRow label="Boundary surface" hint="Bulk-side flux boundary (codim-2 manifold boundary preferred).">
                <NukeSelect
                    ariaLabel="Exchange boundary surface"
                    value={surfaceId}
                    options={[
                        { value: '', label: 'Select surface...' },
                        ...boundaries.map((entry) => ({ value: String(entry.id), label: `Surface ${entry.id}` }))
                    ]}
                    onChange={setSurfaceId}
                />
            </NukeFormRow>
            <NukeFormRow label="Bulk species" hint="Species carrying the bulk flux.">
                <NukeSelect
                    ariaLabel="Exchange bulk species"
                    value={bulkSpeciesId}
                    options={[
                        { value: '', label: 'Select species...' },
                        ...state.species.map((entry) => ({ value: String(entry.id), label: entry.name }))
                    ]}
                    onChange={setBulkSpeciesId}
                />
            </NukeFormRow>
            <NukeFormRow label="Manifold species" hint="Species receiving the manifold source.">
                <NukeSelect
                    ariaLabel="Exchange manifold species"
                    value={manifoldSpeciesId}
                    options={[
                        { value: '', label: 'Select species...' },
                        ...state.species.map((entry) => ({ value: String(entry.id), label: entry.name }))
                    ]}
                    onChange={setManifoldSpeciesId}
                />
            </NukeFormRow>
            <NukeFormRow label="Flux J (particles/m^2/s)" hint="Bulk-side ParticleFluxBC value.">
                <input
                    aria-label="Exchange flux"
                    className="theia-input festim-number-input"
                    type="text"
                    inputMode="decimal"
                    value={fluxText}
                    onChange={(event) => setFluxText(event.target.value)}
                />
            </NukeFormRow>
            <NukeFormRow label="Convertor lambda (m)" hint="Controlling thickness for the J/lambda conversion.">
                <input
                    aria-label="Exchange lambda"
                    className="theia-input festim-number-input"
                    type="text"
                    inputMode="decimal"
                    value={lambdaText}
                    onChange={(event) => setLambdaText(event.target.value)}
                />
            </NukeFormRow>
            <p className="festim-hint" aria-live="polite">
                {Number.isFinite(sourceValue)
                    ? `Manifold source = J/lambda = ${sourceValue} particles/m^3/s.`
                    : 'Enter a finite flux and a positive lambda to convert the exchange source.'}
            </p>
        </NukeDialog>
    );
}
