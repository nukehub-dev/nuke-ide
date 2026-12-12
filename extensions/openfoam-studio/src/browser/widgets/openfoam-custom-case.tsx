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

import * as React from '@theia/core/shared/react';
import { OpenFOAMReadiness } from './openfoam-readiness';
import type { CustomReadiness } from './openfoam-readiness-model';
import { DEFAULT_BOUNDARY_REGION, boundaryKey, boundaryLabel } from './openfoam-boundary-model';
import { NukeFormRow, NukeSection, NukeSelect, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import { benchmarkChannelPreset } from '../../common/openfoam-benchmark-preset';
import { customProjectFindings, isGmshUnits } from '../../common/openfoam-custom-state';
import type {
    CustomPatch,
    OpenFOAMCustomCase,
    OpenFOAMSolidLayer,
    PatchRole,
    ThermalFlowInputs,
    Vector3
} from '../../common/openfoam-custom-state';
import type { OpenFOAMMeshInspection } from '../../common/openfoam-mesh-inspection';
import type { OpenFOAMCaseOperation, OpenFOAMCaseOperationResult } from '../../common/openfoam-studio-protocol';
import { meshInspectionSummary } from './openfoam-mesh-inspection-model';

const ROLES = [
    { value: 'inlet', label: 'Inlet' },
    { value: 'outlet', label: 'Outlet' },
    { value: 'wall', label: 'Wall' },
    { value: 'symmetry', label: 'Symmetry plane' }
];

const BLOCK_PATCHES: CustomPatch[] = [
    { name: 'inlet', role: 'inlet' },
    { name: 'outlet', role: 'outlet' },
    { name: 'walls', role: 'wall' }
];

const CHANNEL: Partial<OpenFOAMCustomCase> = {
    solver: 'icoFoam',
    mesh: { kind: 'block', size: [1, 0.1, 0.1], cells: [20, 8, 8] },
    patches: BLOCK_PATCHES,
    viscosity: 0.001,
    initialVelocity: [0, 0, 0],
    initialPressure: 0,
    inletVelocity: [0.05, 0, 0],
    outletPressure: 0,
    endTime: 0.2,
    deltaT: 0.01,
    writeInterval: 0.1,
    processes: 1
};

const HEATED_CHANNEL: Partial<OpenFOAMCustomCase> = {
    ...CHANNEL,
    solver: 'buoyantPimpleFoam',
    mesh: { kind: 'block', size: [0.2, 0.05, 0.05], cells: [10, 4, 4] },
    viscosity: 1e-6,
    initialVelocity: [0.1, 0, 0],
    inletVelocity: [0.1, 0, 0],
    initialPressure: 100000,
    outletPressure: 100000,
    writeInterval: 0.05,
    thermal: {
        density: 1000,
        heatCapacity: 4200,
        conductivity: 0.6,
        initialTemperature: 300,
        inletTemperature: 300,
        inletK: 1e-5,
        inletOmega: 1,
        powerDensity: 20000
    },
    heating: undefined
};

const SOLID_DEFAULTS: OpenFOAMSolidLayer = {
    thickness: 0.01,
    cells: 3,
    density: 8000,
    heatCapacity: 450,
    conductivity: 80,
    initialTemperature: 330,
    exteriorTemperature: 330
};

export function conjugateDefaults(): Partial<OpenFOAMCustomCase> {
    return { ...HEATED_CHANNEL, solver: 'chtMultiRegionFoam', solidLayer: SOLID_DEFAULTS };
}

const SOLID_INPUTS: [keyof OpenFOAMSolidLayer, string][] = [
    ['thickness', 'Solid thickness (m)'],
    ['cells', 'Cells through the solid'],
    ['density', 'Solid density (kg/m³)'],
    ['heatCapacity', 'Solid heat capacity (J/kg·K)'],
    ['conductivity', 'Solid conductivity (W/m·K)'],
    ['initialTemperature', 'Initial solid temperature (K)'],
    ['exteriorTemperature', 'Exterior solid temperature (K)']
];

function VectorInput({
    label,
    value,
    edit,
    busy,
    field
}: {
    label: string;
    field?: string;
    value?: Vector3;
    edit: (value?: Vector3) => void;
    busy: boolean;
}): React.ReactElement {
    return (
        <NukeFormRow label={label}>
            <div className="openfoam-vector-input" data-openfoam-field={field}>
                {(['X', 'Y', 'Z'] as const).map((axis, index) => (
                    <input
                        key={axis}
                        aria-label={label + ' ' + axis}
                        className="theia-input"
                        type="number"
                        step="any"
                        placeholder={axis}
                        defaultValue={value?.[index] ?? ''}
                        disabled={busy}
                        onChange={(event) => {
                            const inputs = event.currentTarget.parentElement?.querySelectorAll('input');
                            const values = Array.from(inputs ?? []).map((item) =>
                                Number.isFinite(item.valueAsNumber) ? item.valueAsNumber : null
                            );
                            edit(values.length === 3 ? (values as Vector3) : undefined);
                        }}
                    />
                ))}
            </div>
        </NukeFormRow>
    );
}

interface CaseProps {
    state: OpenFOAMCustomCase;
    apply: (changes: Partial<OpenFOAMCustomCase>) => void;
    busy: boolean;
    focusRequest?: { path: string };
    readiness: CustomReadiness;
    readinessActions?: React.ComponentProps<typeof OpenFOAMReadiness>['actions'];
    checking: boolean;
    build?: OpenFOAMCaseOperationResult;
    /** Latest inspection evidence supplied independently of the build result. */
    inspection?: OpenFOAMMeshInspection;
    /** Open the docked inspector; the control keeps focus as the return target. */
    inspectMesh?: (origin?: HTMLElement) => void;
    boundaryPreview?: OpenFOAMCaseOperationResult;
    selectedBoundary?: string;
    selectBoundary: (key: string) => void;
    openBoundaryPreview: () => void;
    projectFile?: string;
    browse: () => void;
    inspect: () => void;
    check: () => void;
    chooseEnvironment: () => void;
    browseHeating: () => Promise<string | undefined>;
    pickHeatingPython: (current?: string) => Promise<string | undefined>;
    previewHeating: (request: Omit<OpenFOAMCaseOperation, 'operation'>) => Promise<OpenFOAMCaseOperationResult>;
    save: () => void;
    buildCase: () => void;
    open: (file: string) => void;
}

export function OpenFOAMCustomCaseEditor(props: CaseProps): React.ReactElement {
    const { state, apply, busy, readiness, readinessActions, build, open } = props;
    const inspection = props.inspection ?? build?.meshInspection;
    const formRef = React.useRef<HTMLDivElement>(null);
    const [revision, setRevision] = React.useState(0);
    const issues = customProjectFindings(state, true);
    const mesh = state.mesh;
    const conjugate = state.solver === 'chtMultiRegionFoam';
    const namedConjugate = conjugate && mesh?.kind === 'gmsh';
    const heated = conjugate || state.solver === 'buoyantPimpleFoam';
    const solidCheck = conjugate
        ? build?.logs?.find((log) => log.endsWith('/log.checkMesh.solid') || log.endsWith('\\log.checkMesh.solid'))
        : undefined;
    const patches = state.patches ?? [];
    const boundaries = props.boundaryPreview?.boundaries ?? [];
    const selectedBoundary = boundaries.find((item) => boundaryKey(item) === props.selectedBoundary);
    const requirements = [
        { label: 'Solver', keys: ['solver'] },
        { label: 'Mesh', keys: ['mesh'] },
        { label: 'Boundary roles', keys: ['patches'] },
        {
            label: 'Fluid and initial values',
            keys: ['viscosity', 'initialVelocity', 'inletVelocity', 'initialPressure', 'outletPressure', 'thermal', 'heating']
        },
        ...(conjugate ? [{ label: 'Solid material', keys: ['solidLayer'] }] : []),
        { label: 'Time and parallel execution', keys: ['endTime', 'deltaT', 'writeInterval', 'processes'] }
    ];
    const reveal = React.useCallback((key: string) => {
        const targets = Array.from(formRef.current?.querySelectorAll<HTMLElement>('[data-openfoam-field]') ?? []);
        const target =
            targets.find(({ dataset }) => dataset.openfoamField === key) ??
            targets.find(({ dataset }) => dataset.openfoamField === key.split('.')[0]);
        const control = target?.querySelector<HTMLElement>(
            '[role="combobox"]:not([aria-disabled="true"]), input:not(:disabled), button:not(:disabled)'
        );
        (control ?? target)?.focus({ preventScroll: true });
        (control ?? target)?.scrollIntoView({ block: 'center' });
    }, []);
    React.useEffect(() => {
        if (props.focusRequest) {
            const frame = window.requestAnimationFrame(() => reveal(props.focusRequest!.path));
            return () => window.cancelAnimationFrame(frame);
        }
    }, [props.focusRequest, reveal]);
    const patchRegion = conjugate ? 'fluid' : DEFAULT_BOUNDARY_REGION;
    const updatePatch = (index: number, next: Partial<CustomPatch>) =>
        apply({ patches: patches.map((patch, i) => (i === index ? { ...patch, ...next } : patch)) });
    const number = (
        label: string,
        key: 'viscosity' | 'initialPressure' | 'outletPressure' | 'endTime' | 'deltaT' | 'writeInterval' | 'processes'
    ) => (
        <NukeFormRow label={label}>
            <input
                aria-label={label}
                data-openfoam-field={key}
                type="number"
                step="any"
                className="theia-input"
                value={state[key] ?? ''}
                disabled={busy}
                onChange={(event) =>
                    apply({ [key]: Number.isFinite(event.currentTarget.valueAsNumber) ? event.currentTarget.valueAsNumber : undefined })
                }
            />
        </NukeFormRow>
    );
    return (
        <div className="openfoam-tab-stack" ref={formRef}>
            <NukeSection title="Custom case setup" icon="settings" className="openfoam-section">
                <ul className="openfoam-setup-checklist" aria-label="Case requirements">
                    {requirements.map(({ label, keys }) => {
                        const pending = issues.filter(({ path }) => path !== undefined && keys.includes(path.split('.')[0]));
                        const blocked = (!state.solver && label !== 'Solver') || (!mesh && label === 'Boundary roles');
                        return (
                            <li key={label}>
                                <strong>{label}</strong>
                                {blocked ? (
                                    <span> — {state.solver ? 'Choose a mesh first' : 'Choose a solver first'}</span>
                                ) : pending.length === 0 ? (
                                    <span> — Ready</span>
                                ) : (
                                    <details>
                                        <summary>{pending.length} to review</summary>
                                        <ul>
                                            {pending.map(({ message, path }) => (
                                                <li key={message}>
                                                    <button type="button" className="theia-button secondary" onClick={() => reveal(path!)}>
                                                        {message}
                                                    </button>
                                                </li>
                                            ))}
                                        </ul>
                                    </details>
                                )}
                            </li>
                        );
                    })}
                </ul>
                {issues
                    .filter(({ path }) => !path)
                    .map(({ message }) => (
                        <p key={message} className="openfoam-hint">
                            {message}
                        </p>
                    ))}
                <div className="openfoam-form-grid" data-openfoam-field="solver" tabIndex={-1}>
                    <NukeFormRow label="Solver">
                        <NukeSelect
                            ariaLabel="Custom solver"
                            value={state.solver ?? ''}
                            disabled={busy}
                            options={[
                                { value: '', label: 'Choose a solver' },
                                { value: 'icoFoam', label: 'Laminar incompressible flow (icoFoam)' },
                                { value: 'buoyantPimpleFoam', label: 'Turbulent heated flow (buoyantPimpleFoam)' },
                                { value: 'chtMultiRegionFoam', label: 'Conjugate fluid–solid heat transfer (chtMultiRegionFoam)' }
                            ]}
                            onChange={(value) =>
                                apply({
                                    solver:
                                        value === 'icoFoam' || value === 'buoyantPimpleFoam' || value === 'chtMultiRegionFoam'
                                            ? value
                                            : undefined,
                                    ...(mesh?.kind === 'gmsh' && (value === 'chtMultiRegionFoam') !== conjugate
                                        ? {
                                              mesh: { ...mesh, needsReview: true },
                                              patches: [],
                                              ...(value === 'chtMultiRegionFoam' ? { processes: 1 } : {})
                                          }
                                        : value === 'chtMultiRegionFoam'
                                          ? {
                                                patches:
                                                    mesh?.kind === 'block' && patches.length === 3
                                                        ? patches.map((patch, index) => ({
                                                              name: patch.name,
                                                              role: BLOCK_PATCHES[index].role,
                                                              thermal: index === 2 ? patch.thermal : undefined
                                                          }))
                                                        : BLOCK_PATCHES,
                                                mesh: mesh?.kind === 'block' ? mesh : { kind: 'block' }
                                            }
                                          : {}),
                                    ...(value !== 'buoyantPimpleFoam' ? { heating: undefined } : {})
                                })
                            }
                        />
                    </NukeFormRow>
                </div>
                <div className="openfoam-form-footer">
                    <button
                        type="button"
                        className="theia-button secondary"
                        disabled={busy}
                        onClick={() => {
                            apply({ ...CHANNEL, heating: undefined });
                            setRevision(revision + 1);
                        }}
                    >
                        Use channel defaults
                    </button>
                    <Tooltip
                        content="Benchmark geometry and steady run settings for the analytic plane Poiseuille reference. This is the benchmark case, not a general default."
                        position="bottom"
                    >
                        <button
                            type="button"
                            className="theia-button secondary"
                            disabled={busy}
                            onClick={() => {
                                apply(benchmarkChannelPreset());
                                setRevision(revision + 1);
                            }}
                        >
                            Use benchmark channel
                        </button>
                    </Tooltip>
                    <button
                        type="button"
                        className="theia-button secondary"
                        disabled={busy}
                        onClick={() => {
                            apply(HEATED_CHANNEL);
                            setRevision(revision + 1);
                        }}
                    >
                        Use heated channel defaults
                    </button>
                    {conjugate && (
                        <button
                            type="button"
                            className="theia-button secondary"
                            disabled={busy}
                            onClick={() => {
                                apply({ ...conjugateDefaults(), ...(namedConjugate ? { mesh, patches } : {}) });
                                setRevision(revision + 1);
                            }}
                        >
                            {namedConjugate ? 'Use fluid–solid defaults' : 'Use fluid–solid channel defaults'}
                        </button>
                    )}
                    <button type="button" className="theia-button secondary" disabled={busy} onClick={props.save}>
                        Save draft
                    </button>
                </div>
            </NukeSection>
            <NukeSection title="Mesh and patches" icon="symbol-structure" className="openfoam-section">
                <div data-openfoam-field="mesh" tabIndex={-1} className="openfoam-form-grid">
                    <NukeFormRow label="Mesh source">
                        <NukeSelect
                            ariaLabel="Mesh source"
                            value={mesh?.kind ?? ''}
                            disabled={busy}
                            options={[
                                { value: '', label: 'Choose a mesh' },
                                { value: 'block', label: 'Rectangular block' },
                                { value: 'gmsh', label: 'Gmsh / CAD mesh' }
                            ]}
                            onChange={(kind) =>
                                apply(
                                    kind === 'block'
                                        ? { mesh: { kind }, patches: BLOCK_PATCHES, heating: undefined }
                                        : kind === 'gmsh'
                                          ? { mesh: { kind }, patches: [], heating: undefined, ...(conjugate ? { processes: 1 } : {}) }
                                          : { mesh: undefined, patches: undefined, heating: undefined }
                                )
                            }
                        />
                    </NukeFormRow>
                    {mesh?.kind === 'block' && (
                        <React.Fragment key={revision}>
                            <VectorInput
                                label="Block dimensions (m)"
                                field="mesh.size"
                                value={mesh.size}
                                busy={busy}
                                edit={(size) => apply({ mesh: { ...mesh, size } })}
                            />
                            <VectorInput
                                label="Block cell counts"
                                field="mesh.cells"
                                value={mesh.cells}
                                busy={busy}
                                edit={(cells) => apply({ mesh: { ...mesh, cells } })}
                            />
                        </React.Fragment>
                    )}
                    {mesh?.kind === 'gmsh' && (
                        <NukeFormRow label="Gmsh file" hint="Use a first-order volume mesh with named physical surfaces.">
                            <div className="openfoam-vector-input">
                                <input
                                    aria-label="Gmsh file"
                                    data-openfoam-field="mesh.file"
                                    className="theia-input"
                                    value={mesh.file ?? ''}
                                    disabled={busy}
                                    onChange={(event) =>
                                        apply({
                                            mesh: {
                                                kind: 'gmsh',
                                                file: event.currentTarget.value || undefined,
                                                units: mesh.units,
                                                revision: mesh.revision,
                                                needsReview: true
                                            },
                                            heating: undefined
                                        })
                                    }
                                />
                                <button type="button" className="theia-button secondary" disabled={busy} onClick={props.browse}>
                                    Browse
                                </button>
                                <button
                                    type="button"
                                    className="theia-button secondary"
                                    disabled={busy || !mesh.file}
                                    onClick={props.inspect}
                                >
                                    {namedConjugate && !mesh.regionalGroups ? 'Read named groups' : 'Read patches'}
                                </button>
                            </div>
                        </NukeFormRow>
                    )}
                    {mesh?.kind === 'gmsh' && (
                        <NukeFormRow label="Mesh coordinate units">
                            <NukeSelect
                                ariaLabel="Mesh coordinate units"
                                value={mesh.units ?? 'm'}
                                disabled={busy || !!mesh.origin}
                                options={[
                                    { value: 'm', label: 'Metres (m)' },
                                    { value: 'cm', label: 'Centimetres (cm)' },
                                    { value: 'mm', label: 'Millimetres (mm)' }
                                ]}
                                onChange={(unit) =>
                                    apply({
                                        mesh: { ...mesh, units: isGmshUnits(unit) ? unit : 'm', needsReview: true },
                                        heating: undefined
                                    })
                                }
                            />
                        </NukeFormRow>
                    )}
                    {namedConjugate &&
                        mesh.regionalGroups &&
                        (
                            [
                                ['fluid', 'Fluid volume group', mesh.regionalGroups.volumes],
                                ['solid', 'Solid volume group', mesh.regionalGroups.volumes],
                                ['interface', 'Interface surface group', mesh.regionalGroups.surfaces]
                            ] as const
                        ).map(([key, label, names]) => (
                            <NukeFormRow key={key} label={label}>
                                <NukeSelect
                                    ariaLabel={label}
                                    value={mesh.regional?.[key] ?? ''}
                                    options={[
                                        { value: '', label: 'Choose a group' },
                                        ...names.map((name) => ({ value: name, label: name }))
                                    ]}
                                    disabled={busy}
                                    onChange={(name) =>
                                        apply({
                                            mesh: {
                                                ...mesh,
                                                regional: { ...mesh.regional, [key]: name || undefined },
                                                needsReview: true
                                            }
                                        })
                                    }
                                />
                            </NukeFormRow>
                        ))}
                </div>
                {mesh?.kind === 'gmsh' && mesh.origin && <p className="openfoam-hint">CAD source · {mesh.origin.source}</p>}
                {boundaries.length > 0 && (
                    <div className="openfoam-form-grid openfoam-boundary-tools">
                        <NukeFormRow label="Boundary patch">
                            <NukeSelect
                                ariaLabel="Boundary patch"
                                value={props.selectedBoundary ?? ''}
                                options={[
                                    { value: '', label: 'Select boundary', disabled: true },
                                    ...boundaries.map((item) => ({ value: boundaryKey(item), label: boundaryLabel(item) }))
                                ]}
                                onChange={props.selectBoundary}
                            />
                        </NukeFormRow>
                        {props.boundaryPreview?.boundaryArtifact && (
                            <button type="button" className="theia-button secondary" onClick={props.openBoundaryPreview}>
                                Open boundary preview
                            </button>
                        )}
                    </div>
                )}
                {boundaries.length > 0 && props.boundaryPreview?.boundarySourceUnits && (
                    <p className="openfoam-hint">
                        Source units {props.boundaryPreview.boundarySourceUnits} · Preview coordinates in metres
                    </p>
                )}
                {selectedBoundary?.locked && (
                    <p className="openfoam-hint" role="status">
                        {boundaryLabel(selectedBoundary)} · Read-only
                    </p>
                )}
                {props.boundaryPreview?.boundaryWarning && <p className="openfoam-hint">{props.boundaryPreview.boundaryWarning}</p>}
                {mesh?.kind === 'block' && patches.length === 0 ? (
                    <button
                        type="button"
                        className="theia-button secondary"
                        data-openfoam-field="patches"
                        disabled={busy}
                        onClick={() => apply({ patches: BLOCK_PATCHES })}
                    >
                        Add block boundaries
                    </button>
                ) : (
                    <div data-openfoam-field="patches" tabIndex={-1} />
                )}
                {patches.map((patch, index) => {
                    const key = boundaryKey({ region: patchRegion, name: patch.name });
                    return (
                        <div
                            className={`openfoam-form-grid openfoam-patch-row${key === props.selectedBoundary ? ' is-selected' : ''}`}
                            data-boundary-key={key}
                            data-openfoam-field={'patches.' + patch.name}
                            key={index}
                        >
                            <NukeFormRow
                                label={mesh?.kind === 'block' ? ['X minimum patch', 'X maximum patch', 'Side patch'][index] : 'Patch name'}
                            >
                                <input
                                    aria-label={'Patch name ' + (index + 1)}
                                    className="theia-input"
                                    value={patch.name}
                                    disabled={busy || mesh?.kind === 'gmsh'}
                                    onChange={(event) => updatePatch(index, { name: event.currentTarget.value })}
                                />
                            </NukeFormRow>
                            <NukeFormRow label="Role">
                                {patch.review === 'missing' ? (
                                    <>
                                        <p className="openfoam-hint">Missing from the current mesh.</p>
                                        <button
                                            type="button"
                                            className="theia-button secondary"
                                            aria-label={'Remove obsolete patch ' + patch.name}
                                            onClick={() => apply({ patches: patches.filter((_, i) => i !== index) })}
                                        >
                                            Remove obsolete patch
                                        </button>
                                    </>
                                ) : (
                                    <>
                                        <NukeSelect
                                            ariaLabel={'Patch role ' + patch.name}
                                            value={patch.role ?? ''}
                                            options={
                                                mesh?.kind === 'gmsh'
                                                    ? [{ value: '', label: 'Unassigned', disabled: true }, ...ROLES]
                                                    : ROLES
                                            }
                                            disabled={busy || (conjugate && !namedConjugate)}
                                            onChange={(role) => {
                                                updatePatch(index, {
                                                    role: role as PatchRole,
                                                    review: undefined,
                                                    thermal: role === 'wall' ? patch.thermal : undefined
                                                });
                                                props.selectBoundary(key);
                                            }}
                                        />
                                        {patch.review === 'changed' && (
                                            <>
                                                <p className="openfoam-hint">The boundary geometry changed.</p>
                                                <button
                                                    type="button"
                                                    className="theia-button secondary"
                                                    disabled={busy}
                                                    onClick={() => updatePatch(index, { review: undefined })}
                                                >
                                                    Confirm role for {patch.name}
                                                </button>
                                            </>
                                        )}
                                    </>
                                )}
                            </NukeFormRow>
                            {heated && patch.role === 'wall' && (
                                <>
                                    <NukeFormRow label="Wall thermal condition">
                                        <NukeSelect
                                            ariaLabel={'Thermal condition for ' + patch.name}
                                            value={patch.thermal?.kind ?? ''}
                                            disabled={busy}
                                            options={[
                                                { value: '', label: 'Adiabatic' },
                                                { value: 'temperature', label: 'Fixed temperature' },
                                                { value: 'heatFlux', label: 'Imposed heat flux' }
                                            ]}
                                            onChange={(kind) =>
                                                updatePatch(index, {
                                                    thermal: kind === 'temperature' || kind === 'heatFlux' ? { kind } : undefined
                                                })
                                            }
                                        />
                                    </NukeFormRow>
                                    {patch.thermal && (
                                        <NukeFormRow
                                            label={
                                                patch.thermal.kind === 'temperature'
                                                    ? 'Wall temperature (K)'
                                                    : 'Inward wall heat flux (W/m²)'
                                            }
                                        >
                                            <input
                                                type="number"
                                                step="any"
                                                className="theia-input"
                                                aria-label={'Thermal value for ' + patch.name}
                                                disabled={busy}
                                                value={patch.thermal.value ?? ''}
                                                onChange={(event) =>
                                                    updatePatch(index, {
                                                        thermal: {
                                                            kind: patch.thermal!.kind,
                                                            value: Number.isFinite(event.currentTarget.valueAsNumber)
                                                                ? event.currentTarget.valueAsNumber
                                                                : undefined
                                                        }
                                                    })
                                                }
                                            />
                                        </NukeFormRow>
                                    )}
                                </>
                            )}
                        </div>
                    );
                })}
            </NukeSection>
            <NukeSection title="Fluid, initial values, and time" icon="settings-gear" className="openfoam-section">
                <div className="openfoam-form-grid" key={revision}>
                    {number('Kinematic viscosity (m²/s)', 'viscosity')}
                    <VectorInput
                        label="Initial velocity (m/s)"
                        field="initialVelocity"
                        value={state.initialVelocity}
                        busy={busy}
                        edit={(initialVelocity) => apply({ initialVelocity })}
                    />
                    {number(heated ? 'Initial pressure (Pa)' : 'Initial kinematic pressure (m²/s²)', 'initialPressure')}
                    <VectorInput
                        label="Inlet velocity (m/s)"
                        field="inletVelocity"
                        value={state.inletVelocity}
                        busy={busy}
                        edit={(inletVelocity) => apply({ inletVelocity })}
                    />
                    {number(heated ? 'Outlet pressure (Pa)' : 'Outlet kinematic pressure (m²/s²)', 'outletPressure')}
                    {number('End time (s)', 'endTime')}
                    {number('Time step (s)', 'deltaT')}
                    {number('Write interval (s)', 'writeInterval')}
                    {number('MPI processes', 'processes')}
                </div>
            </NukeSection>
            {heated && <HeatedFlowEditor {...props} />}
            {conjugate && (
                <NukeSection title={namedConjugate ? 'Solid material' : 'Solid cover'} icon="layers" className="openfoam-section">
                    <p className="openfoam-hint">
                        {namedConjugate
                            ? 'The named solid volume uses the exterior temperature on every exposed patch.'
                            : 'The solid occupies the top of the channel. Its exposed faces use the exterior temperature.'}
                    </p>
                    <div data-openfoam-field="solidLayer" tabIndex={-1} className="openfoam-form-grid">
                        {SOLID_INPUTS.filter(([field]) => !namedConjugate || (field !== 'cells' && field !== 'thickness')).map(
                            ([field, label]) => (
                                <NukeFormRow key={field} label={label}>
                                    <input
                                        aria-label={label}
                                        data-openfoam-field={'solidLayer.' + field}
                                        type="number"
                                        step={field === 'cells' ? '1' : 'any'}
                                        className="theia-input"
                                        value={state.solidLayer?.[field] ?? ''}
                                        disabled={busy}
                                        onChange={(event) => {
                                            const value = event.currentTarget.valueAsNumber;
                                            apply({
                                                solidLayer: { ...state.solidLayer, [field]: Number.isFinite(value) ? value : undefined }
                                            });
                                        }}
                                    />
                                </NukeFormRow>
                            )
                        )}
                    </div>
                </NukeSection>
            )}
            <NukeSection title="Build and check mesh" icon="tools" className="openfoam-section">
                <OpenFOAMReadiness action="build" compact readiness={readiness} actions={readinessActions} />
                {build?.success && (
                    <p role="status">
                        {conjugate ? 'Fluid and solid meshes checked' : 'Mesh checked'}
                        {build.cells ? ` · ${build.cells} cells` : ''}
                        {build.patches ? ` · ${build.patches.length} patches` : ''}
                    </p>
                )}
                {build?.previewWarning && <p className="openfoam-hint">{build.previewWarning}</p>}
                {build?.inspectionWarning && <p className="openfoam-hint">{build.inspectionWarning}</p>}
                {inspection?.failure && (
                    <p className="openfoam-hint" role="status">
                        {inspection.failure.message}
                    </p>
                )}
                {inspection && (
                    <p className="openfoam-hint" role="status" data-openfoam-inspection-summary>
                        {meshInspectionSummary(inspection)}
                    </p>
                )}
                {build?.quality && (
                    <dl className="openfoam-form-grid">
                        {(
                            [
                                ['Maximum non-orthogonality (°)', build.quality.maxNonOrthogonality],
                                ['Maximum skewness', build.quality.maxSkewness],
                                ['Maximum aspect ratio', build.quality.maxAspectRatio],
                                ['Smallest cell (m³)', build.quality.minCellVolume],
                                ['Largest cell (m³)', build.quality.maxCellVolume]
                            ] as const
                        ).flatMap(([name, value]) =>
                            value === undefined
                                ? []
                                : [
                                      <div key={name}>
                                          <dt>{name}</dt>
                                          <dd>{value.toPrecision(4)}</dd>
                                      </div>
                                  ]
                        )}
                    </dl>
                )}
                <div className="openfoam-form-footer">
                    <button type="button" className="theia-button secondary" disabled={busy || props.checking} onClick={props.check}>
                        Check custom tools
                    </button>
                    <button type="button" className="theia-button secondary" disabled={busy} onClick={props.chooseEnvironment}>
                        Project runtime
                    </button>
                    {build?.log && (
                        <button type="button" className="theia-button secondary" onClick={() => open(build.log!)}>
                            {conjugate ? 'Open fluid mesh check log' : 'Open mesh check log'}
                        </button>
                    )}
                    {solidCheck && (
                        <button type="button" className="theia-button secondary" onClick={() => open(solidCheck)}>
                            Open solid mesh check log
                        </button>
                    )}
                    {build?.meshArtifact && (
                        <button type="button" className="theia-button secondary" onClick={() => open(build.meshArtifact!)}>
                            {conjugate ? 'Open fluid mesh quality fields' : 'Open mesh quality fields'}
                        </button>
                    )}
                    {props.inspectMesh && state.mesh && (
                        <Tooltip
                            content={
                                inspection
                                    ? 'Open the docked distribution and isolate the checked cells in the native mesh view.'
                                    : 'Read the checked mesh retained by this project and show its quality distribution.'
                            }
                            position="bottom"
                        >
                            <button
                                type="button"
                                className="theia-button secondary"
                                data-openfoam-inspect-mesh
                                onClick={(event) => props.inspectMesh?.(event.currentTarget)}
                            >
                                Inspect mesh
                            </button>
                        </Tooltip>
                    )}
                    <button
                        type="button"
                        className="theia-button primary"
                        disabled={busy || readiness.state !== 'ready'}
                        onClick={props.buildCase}
                    >
                        Build case
                    </button>
                </div>
            </NukeSection>
        </div>
    );
}

const THERMAL_INPUTS: [Exclude<keyof ThermalFlowInputs, 'inletRamp'>, string][] = [
    ['density', 'Density (kg/m³)'],
    ['heatCapacity', 'Heat capacity (J/kg·K)'],
    ['conductivity', 'Conductivity (W/m·K)'],
    ['initialTemperature', 'Initial temperature (K)'],
    ['inletTemperature', 'Inlet temperature (K)'],
    ['inletK', 'Inlet turbulent kinetic energy (m²/s²)'],
    ['inletOmega', 'Inlet specific dissipation rate (1/s)'],
    ['powerDensity', 'Uniform heating (W/m³)']
];

function HeatedFlowEditor({
    state,
    apply,
    busy,
    build,
    projectFile,
    browseHeating,
    pickHeatingPython,
    previewHeating,
    open
}: CaseProps): React.ReactElement {
    const [statepoint, setStatepoint] = React.useState(state.heating?.statepoint ?? '');
    const [tally, setTally] = React.useState(state.heating?.tallyId?.toString() ?? '');
    const [source, setSource] = React.useState(state.heating?.sourceRate?.toString() ?? '');
    const [score, setScore] = React.useState<'heating' | 'heating-local'>(state.heating?.score ?? 'heating');
    const [python, setPython] = React.useState('');
    const [pending, setPending] = React.useState(false);
    const [preview, setPreview] = React.useState<{ key: string; result: OpenFOAMCaseOperationResult }>();
    const block = state.mesh?.kind === 'block' ? state.mesh : undefined;
    const tetrahedra = state.mesh?.kind === 'gmsh' ? build?.meshArtifact : undefined;
    const key = JSON.stringify([block?.size, block?.cells, tetrahedra, statepoint, tally, source, score, python]);
    const selection = preview?.key === key ? preview.result : undefined;
    const limits = selection?.heatMapping;
    const disabled = pending || busy;
    const previewMap = async () => {
        setPending(true);
        try {
            setPreview({
                key,
                result: await previewHeating({
                    statepoint: statepoint.trim(),
                    tallyId: Number(tally),
                    sourceRate: Number(source),
                    score,
                    size: block?.size,
                    projectFile,
                    meshArtifact: tetrahedra,
                    cells: block?.cells,
                    pythonCommand: python || undefined
                })
            });
        } catch (error) {
            setPreview({
                key,
                result: { success: false, findings: [{ severity: 'error', code: 'openfoam.heat-preview', message: String(error) }] }
            });
        } finally {
            setPending(false);
        }
    };
    return (
        <>
            <NukeSection title="Thermal properties and heat source" icon="flame" className="openfoam-section">
                <p className="openfoam-hint">The solver uses constant fluid properties and k–ω SST turbulence.</p>
                <div data-openfoam-field="thermal" tabIndex={-1} className="openfoam-form-grid openfoam-thermal-grid">
                    {THERMAL_INPUTS.filter(([name]) => !state.heating || name !== 'powerDensity').map(([name, label]) => (
                        <NukeFormRow key={name} label={label}>
                            <input
                                aria-label={label}
                                data-openfoam-field={'thermal.' + name}
                                className="theia-input"
                                type="number"
                                step="any"
                                value={state.thermal?.[name] ?? ''}
                                disabled={busy}
                                onChange={(event) =>
                                    apply({
                                        thermal: {
                                            ...state.thermal,
                                            [name]: Number.isFinite(event.currentTarget.valueAsNumber)
                                                ? event.currentTarget.valueAsNumber
                                                : undefined
                                        }
                                    })
                                }
                            />
                        </NukeFormRow>
                    ))}
                </div>
                <div className="openfoam-form-grid openfoam-thermal-profile">
                    <NukeFormRow label="Inlet temperature profile">
                        <NukeSelect
                            ariaLabel="Inlet temperature profile"
                            value={state.thermal?.inletRamp ? 'ramp' : 'constant'}
                            disabled={busy}
                            options={[
                                { value: 'constant', label: 'Constant' },
                                { value: 'ramp', label: 'Linear ramp' }
                            ]}
                            onChange={(value) => apply({ thermal: { ...state.thermal, inletRamp: value === 'ramp' ? {} : undefined } })}
                        />
                    </NukeFormRow>
                    {state.thermal?.inletRamp &&
                        (
                            [
                                ['endTime', 'Ramp duration (s)'],
                                ['endTemperature', 'Ramp target (K)']
                            ] as const
                        ).map(([field, label]) => (
                            <NukeFormRow key={field} label={label}>
                                <input
                                    aria-label={label}
                                    type="number"
                                    step="any"
                                    className="theia-input"
                                    disabled={busy}
                                    value={state.thermal?.inletRamp?.[field] ?? ''}
                                    onChange={(event) =>
                                        apply({
                                            thermal: {
                                                ...state.thermal,
                                                inletRamp: {
                                                    ...state.thermal?.inletRamp,
                                                    [field]: Number.isFinite(event.currentTarget.valueAsNumber)
                                                        ? event.currentTarget.valueAsNumber
                                                        : undefined
                                                }
                                            }
                                        })
                                    }
                                />
                            </NukeFormRow>
                        ))}
                </div>
                {state.heating && (
                    <div className="openfoam-form-footer">
                        <p role="status">
                            Using OpenMC tally {state.heating.tallyId} ({state.heating.score}),{' '}
                            {state.heating.watts.reduce((sum, value) => sum + value, 0).toPrecision(6)} W.
                        </p>
                        <button
                            type="button"
                            className="theia-button secondary"
                            disabled={busy}
                            onClick={() => apply({ heating: undefined })}
                        >
                            Use uniform heating
                        </button>
                    </div>
                )}
            </NukeSection>
            {state.mesh && state.solver === 'buoyantPimpleFoam' && (
                <NukeSection title="OpenMC heating" icon="flame" className="openfoam-section">
                    <p className="openfoam-hint">
                        Use a regular mesh tally from a fixed-source statepoint.{' '}
                        {block
                            ? 'Its bounds must match the CFD block.'
                            : 'Build the tetrahedral Gmsh case first, then preview overlap with the checked mesh.'}
                    </p>
                    <div data-openfoam-field="heating" tabIndex={-1} className="openfoam-form-grid openfoam-heating-grid">
                        <NukeFormRow label="Statepoint path">
                            <div className="openfoam-vector-input">
                                <input
                                    aria-label="Heating statepoint path"
                                    className="theia-input"
                                    value={statepoint}
                                    disabled={disabled}
                                    onChange={(event) => setStatepoint(event.currentTarget.value)}
                                />
                                <button
                                    type="button"
                                    className="theia-button secondary"
                                    disabled={disabled}
                                    onClick={() => void browseHeating().then((file) => file && setStatepoint(file))}
                                >
                                    Browse statepoint
                                </button>
                            </div>
                        </NukeFormRow>
                        <NukeFormRow label="Tally ID">
                            <input
                                aria-label="Heating tally ID"
                                className="theia-input"
                                type="number"
                                min="1"
                                value={tally}
                                disabled={disabled}
                                onChange={(event) => setTally(event.currentTarget.value)}
                            />
                        </NukeFormRow>
                        <NukeFormRow label="Score">
                            <NukeSelect
                                ariaLabel="Heating score"
                                value={score}
                                disabled={disabled}
                                options={[
                                    { value: 'heating', label: 'heating' },
                                    { value: 'heating-local', label: 'heating-local' }
                                ]}
                                onChange={(value) => setScore(value === 'heating-local' ? value : 'heating')}
                            />
                        </NukeFormRow>
                        <NukeFormRow label="Source rate (particles/s)">
                            <input
                                aria-label="Source rate (particles/s)"
                                className="theia-input"
                                type="number"
                                step="any"
                                value={source}
                                disabled={disabled}
                                onChange={(event) => setSource(event.currentTarget.value)}
                            />
                        </NukeFormRow>
                    </div>
                    {selection?.findings.map((finding) => (
                        <p key={finding.code} role="alert">
                            {finding.message}
                        </p>
                    ))}
                    {limits && (
                        <p role="status">
                            {limits.sourceWatts.toPrecision(6)} W from OpenMC · {limits.mappedWatts.toPrecision(6)} W mapped ·{' '}
                            {limits.cells} CFD cells · {Number((limits.coverage * 100).toFixed(5))}% coverage
                            {limits.unmappedWatts !== undefined && ` · ${limits.unmappedWatts.toPrecision(4)} W outside the CFD mesh`}
                            {selection?.heating?.maxRelativeError != null &&
                                ` · Largest reported bin uncertainty ${(selection.heating.maxRelativeError * 100).toPrecision(3)}%`}
                        </p>
                    )}
                    {limits?.zoneWatts && (
                        <dl className="openfoam-form-grid">
                            {Object.entries(limits.zoneWatts).map(([name, watts]) => (
                                <div key={name}>
                                    <dt>{name}</dt>
                                    <dd>{watts.toPrecision(6)} W mapped</dd>
                                </div>
                            ))}
                        </dl>
                    )}
                    <div className="openfoam-form-footer">
                        <button
                            type="button"
                            className="theia-button secondary"
                            disabled={disabled}
                            onClick={() => void pickHeatingPython(python).then((value) => value !== undefined && setPython(value))}
                        >
                            {python ? 'Change OpenMC Python environment' : 'Choose OpenMC Python environment'}
                        </button>
                        <button
                            type="button"
                            className="theia-button secondary"
                            disabled={
                                disabled ||
                                !statepoint.trim() ||
                                !(tetrahedra || (block?.size && block.cells)) ||
                                !Number.isInteger(Number(tally)) ||
                                Number(tally) < 1 ||
                                !(Number(source) > 0)
                            }
                            onClick={() => void previewMap()}
                        >
                            {pending ? 'Mapping heating…' : 'Preview heating transfer'}
                        </button>
                        {selection?.meshArtifact && (
                            <button type="button" className="theia-button secondary" onClick={() => open(selection.meshArtifact!)}>
                                Open mapped heating field
                            </button>
                        )}
                        {selection?.success && selection.heating && (
                            <button
                                type="button"
                                className="theia-button primary"
                                disabled={disabled}
                                onClick={() => apply({ heating: selection.heating })}
                            >
                                Use heating map
                            </button>
                        )}
                    </div>
                </NukeSection>
            )}
        </>
    );
}
