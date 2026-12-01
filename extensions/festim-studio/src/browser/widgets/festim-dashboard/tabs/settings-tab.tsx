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
 * Settings tab.
 *
 * Edits the solver settings (`atol`/`rtol` as constants or time-only
 * callables, `maxIterations`, transient end-time, element degree, immobile
 * element, convergence criterion, the full adaptive stepsize controller
 * including growth/cutback/target/maximum/milestones, export-time matching
 * tolerances), the progress-bar mapping, the curated PETSc options
 * passthrough with the 3D AMG / coupled fieldsplit presets, and the log level.
 * SNES tolerances stay sourced from Settings; duplicates in the passthrough
 * are rejected inline.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { NukeCheckbox, NukeFormRow, NukePanel, NukeSection, NukeSelect, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { FestimState, FestimStepsize, FestimTCallableValue } from '../../../../common/festim-state-schema';
import type { FestimDisplayUnits } from '../../../../common/units';
import { FESTIM_DISPLAY_UNIT_CHOICES, isCanonicalDisplayUnits } from '../../../../common/units';
import { FestimGuide } from './festim-guide';
import {
    FESTIM_PETSC_PRESETS,
    festimPetscPresetOptions,
    isAdaptiveFestimStepsize,
    matchFestimPetscPreset,
    normalizeFestimMilestones,
    validateFestimState
} from '../../../../common/festim-state-schema';
import type { FestimValueDescriptorExt } from './festim-permeation-state';
import {
    applyProblemFamily,
    formatPetscOptions,
    numberInputValue,
    parseNumberInput,
    parsePetscOptionsJson,
    problemKindOf,
    speciesSubdomainDefaults,
    validatePetscOptionsJson
} from './festim-permeation-state';
import { ValueEditor } from './value-editor';
import { UnitAwareNumberField } from './units-field';

export interface SettingsTabProps {
    state: FestimState;
    onChange: (next: FestimState) => void;
}

/** Format a milestone list for the comma-separated input. */
function formatMilestoneText(milestones: number[] | undefined): string {
    return (milestones ?? []).join(', ');
}

const DISPLAY_UNIT_LABELS: Record<keyof FestimDisplayUnits, Record<string, string>> = {
    length: { m: 'm (metres)', mm: 'mm (millimetres)', cm: 'cm (centimetres)' },
    concentration: { 'atoms/m3': 'atoms/m^3', 'mol/m3': 'mol/m^3' },
    energy: { eV: 'eV (activation energy)', J: 'J (joules)' },
    pressure: { Pa: 'Pa (pascals)', bar: 'bar', atm: 'atm' },
    time: { s: 's (seconds)', h: 'h (hours)' }
};

const DISPLAY_UNIT_DEFAULTS: Record<keyof FestimDisplayUnits, string> = {
    length: 'm',
    concentration: 'atoms/m3',
    energy: 'eV',
    pressure: 'Pa',
    time: 's'
};

/** Read a `ValueEditor` result as a tolerance or maximum-stepsize value. */
function readTimeValue(next: FestimValueDescriptorExt): number | FestimTCallableValue | undefined {
    if (typeof next === 'number') {
        return next;
    }
    if (next.kind === 'tCallable') {
        return { kind: 'tCallable', expr: next.expr };
    }
    return undefined;
}

export function SettingsTab(props: SettingsTabProps): React.ReactElement {
    const state = props.state;
    const settings = state.settings;
    const [petscText, setPetscText] = React.useState<string>(formatPetscOptions(settings.petscOptions ?? {}));
    const [petscTouched, setPetscTouched] = React.useState(false);
    const [advancedCollapsed, setAdvancedCollapsed] = React.useState(false);
    const [milestonesText, setMilestonesText] = React.useState<string>(formatMilestoneText(settings.stepsize?.milestones));
    const petscError = petscTouched ? validatePetscOptionsJson(petscText) : undefined;
    const petscPreset = matchFestimPetscPreset(settings.petscOptions);
    const threeDimensional = state.mesh.some((mesh) => mesh.meshDimension === 3);
    const coupled = (state.coupledProblem ?? []).length > 0;
    const presetPurpose =
        petscPreset === 'custom'
            ? 'Custom PETSc options: the JSON editor holds the current override. SNES tolerances stay sourced from Settings.'
            : FESTIM_PETSC_PRESETS[petscPreset].purpose;
    const settingsIssues = React.useMemo(
        () =>
            validateFestimState(state)
                .issues.filter((issue) => issue.category === 'settings')
                .sort((a, b) => (a.severity === 'error' ? 0 : 1) - (b.severity === 'error' ? 0 : 1)),
        [state]
    );
    const firstSettingsIssue = settingsIssues[0];
    const toleranceIssues = settingsIssues.filter((issue) => issue.path === 'settings.atol' || issue.path === 'settings.rtol');
    const exportTimeIssues = settingsIssues.filter((issue) => issue.path?.startsWith('settings.exportTime') === true);
    const milestoneIssues = settingsIssues.filter((issue) => issue.path === 'settings.stepsize.milestoneTolerance');
    const stepsizeIssues = settingsIssues.filter(
        (issue) => issue.path?.startsWith('settings.stepsize') === true && issue.path !== 'settings.stepsize.milestoneTolerance'
    );
    const stepsize = settings.stepsize ?? { initialValue: 1 };
    const adaptive = isAdaptiveFestimStepsize(stepsize);
    const settingsDotClass = settingsIssues.some((issue) => issue.severity === 'error')
        ? 'error'
        : settingsIssues.some((issue) => issue.severity === 'warning')
          ? 'warning'
          : undefined;

    React.useEffect(() => {
        if (!petscTouched) {
            setPetscText(formatPetscOptions(state.settings.petscOptions ?? {}));
        }
    }, [state.settings.petscOptions, petscTouched]);

    const commit = (mutator: (next: FestimState) => void): void => {
        const next = JSON.parse(JSON.stringify(state)) as FestimState;
        mutator(next);
        props.onChange(next);
    };

    const updateSettings = (
        updates: Partial<typeof settings> & { stepsizeInitialValue?: number; stepsizeMilestoneTolerance?: number }
    ): void => {
        commit((next) => {
            if (updates.stepsizeInitialValue !== undefined) {
                next.settings.stepsize = { ...next.settings.stepsize, initialValue: updates.stepsizeInitialValue };
            }
            if (updates.stepsizeMilestoneTolerance !== undefined) {
                next.settings.stepsize = { ...next.settings.stepsize, milestoneTolerance: updates.stepsizeMilestoneTolerance };
            }
            const rest = { ...updates } as Partial<typeof settings>;
            delete (rest as { stepsizeInitialValue?: number }).stepsizeInitialValue;
            delete (rest as { stepsizeMilestoneTolerance?: number }).stepsizeMilestoneTolerance;
            next.settings = { ...next.settings, ...rest };
        });
    };

    /** Persist one stepsize-controller edit. */
    const updateStepsize = (updates: Partial<FestimStepsize>): void => {
        commit((next) => {
            next.settings.stepsize = { ...next.settings.stepsize, ...updates };
        });
    };

    /** Persist an atol/rtol edit as a constant or a t-only callable. */
    const updateTolerance = (field: 'atol' | 'rtol', next: FestimValueDescriptorExt): void => {
        const value = readTimeValue(next);
        if (value === undefined) {
            return;
        }
        updateSettings(field === 'atol' ? { atol: value } : { rtol: value });
    };

    /** Persist one display-unit preference; stored values and codegen never change. */
    const updateDisplayUnit = (key: keyof FestimDisplayUnits, value: string): void => {
        commit((next) => {
            next.displayUnits = { ...(next.displayUnits ?? {}), [key]: value };
        });
    };

    /** Return every unit picker to the canonical setting. */
    const resetDisplayUnits = (): void => {
        commit((next) => {
            next.displayUnits = undefined;
        });
    };

    /** Replace the PETSc passthrough with a curated preset; `custom` keeps the current JSON. */
    const applyPetscPreset = (value: string): void => {
        if (value === 'custom') {
            return;
        }
        const options = festimPetscPresetOptions(value as 'default' | '3d-amg' | 'coupled-fieldsplit');
        setPetscText(formatPetscOptions(options));
        setPetscTouched(false);
        updateSettings({ petscOptions: options });
    };

    /** Persist a maximum-stepsize edit as a constant or a t-only callable. */
    const updateMaxStepsize = (next: FestimValueDescriptorExt): void => {
        const value = readTimeValue(next);
        if (value !== undefined) {
            updateStepsize({ maxStepsize: value });
        }
    };

    /** Parse, normalize, and persist the milestone list while keeping raw input text. */
    const updateMilestones = (text: string): void => {
        setMilestonesText(text);
        const tokens = text
            .split(',')
            .map((token) => token.trim())
            .filter((token) => token.length > 0);
        const parsed = tokens.map((token) => Number(token));
        if (parsed.every((value) => Number.isFinite(value))) {
            updateStepsize({ milestones: normalizeFestimMilestones(parsed) });
        }
    };

    const problemKind = problemKindOf(state);
    const volumeIds = speciesSubdomainDefaults(state);
    const switchProblemFamily = (value: string): void => {
        const kind = value === 'discontinuous' ? 'discontinuous' : 'continuous';
        commit((next) => applyProblemFamily(next, kind));
    };

    return (
        <div className="festim-tab-pane" data-festim-path="settings">
            <FestimGuide
                icon="settings-gear"
                title="How to configure the solver"
                steps={[
                    'Start from atol 1e10 and rtol 1e-10 for concentrations in the 1e10–1e20 atoms/m³ range.',
                    'Enable Transient and set a final time plus an initial stepsize for time-dependent cases.',
                    'Adaptive stepsize: set growth and cutback factors, a target Newton count, and optional maximum step and milestones.',
                    'Match export times with an absolute window on long runs; the default relative window widens with time.',
                    'Raise max iterations or refine the timestep when SNES fails to converge.',
                    'Pick a 3D solver preset for large 3D or coupled cases; use PETSc options only for advanced overrides. SNES tolerances stay sourced from these settings.'
                ]}
            >
                Settings control the nonlinear solve. Validation and the Run log report convergence problems with a suggested fix.
            </FestimGuide>
            <NukePanel title="Problem family">
                <NukeSection title="Family" icon="symbol-class">
                    <NukeFormRow
                        label="Problem family"
                        hint="Continuous solves one mesh; discontinuous solves per-subdomain spaces and hosts enclosures, interfaces, and manifolds."
                    >
                        <Tooltip
                            content="Continuous (HydrogenTransportProblem) or Discontinuous (HydrogenTransportProblemDiscontinuous)."
                            position="bottom"
                        >
                            <NukeSelect
                                ariaLabel="Problem family"
                                value={problemKind}
                                options={[
                                    { value: 'continuous', label: 'Continuous (HydrogenTransportProblem)' },
                                    { value: 'discontinuous', label: 'Discontinuous (HydrogenTransportProblemDiscontinuous)' }
                                ]}
                                onChange={switchProblemFamily}
                            />
                        </Tooltip>
                    </NukeFormRow>
                    {problemKind === 'discontinuous' ? (
                        <p className="festim-hint">
                            Every species and implicit species carries at least one volume subdomain. Switching fills empty lists with all
                            volumes and keeps your authored content; the Species & Reactions tab edits each restriction.
                        </p>
                    ) : (
                        <p className="festim-hint">
                            Enclosures, interfaces, and manifolds require the discontinuous family. Their tabs show the same switch and
                            validation explains anything that still needs it.
                        </p>
                    )}
                    {problemKind === 'discontinuous' && volumeIds.length === 0 && (
                        <p className="festim-error">
                            No volume subdomains are defined. Add at least one volume on the Mesh tab, then use all volumes for each
                            species.
                        </p>
                    )}
                </NukeSection>
            </NukePanel>
            <div className="festim-path-anchor festim-units-panel" data-festim-path="displayUnits">
                <NukePanel title="Display units">
                    <NukeSection title="Units" icon="symbol-ruler">
                        <p className="festim-hint festim-units-note">
                            Values stay stored in SI; this only changes display. Generated Python and saved project numbers keep their
                            canonical units, so changing a display unit never changes the physics.
                        </p>
                        {(Object.keys(FESTIM_DISPLAY_UNIT_CHOICES) as Array<keyof FestimDisplayUnits>).map((key) => (
                            <NukeFormRow
                                key={key}
                                label={key.charAt(0).toUpperCase() + key.slice(1)}
                                hint={
                                    key === 'energy'
                                        ? 'Activation energies are stored in eV (FESTIM’s unit); J is display-only.'
                                        : key === 'concentration'
                                          ? 'Atoms and moles use Avogadro’s number for the display conversion.'
                                          : undefined
                                }
                            >
                                <NukeSelect
                                    ariaLabel={`Display unit for ${key}`}
                                    value={state.displayUnits?.[key] ?? DISPLAY_UNIT_DEFAULTS[key]}
                                    options={FESTIM_DISPLAY_UNIT_CHOICES[key].map((value) => ({
                                        value,
                                        label: DISPLAY_UNIT_LABELS[key][value] ?? value
                                    }))}
                                    onChange={(value) => updateDisplayUnit(key, value)}
                                />
                            </NukeFormRow>
                        ))}
                        <NukeFormRow label="Reset" hint="Return every picker to the canonical SI/FESTIM unit.">
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button"
                                onClick={resetDisplayUnits}
                                disabled={isCanonicalDisplayUnits(state.displayUnits)}
                            >
                                <i className="codicon codicon-discard" aria-hidden="true" />
                                <span className="festim-action-label">Reset to SI</span>
                            </button>
                        </NukeFormRow>
                    </NukeSection>
                </NukePanel>
            </div>
            <NukePanel title="Solver">
                <NukeSection title="Tolerances" icon="settings-gear">
                    <ValueEditor
                        label="atol"
                        unit="Absolute tolerance. Start near 1e10 for concentrations in the 1e10–1e20 atoms/m^3 range; a time-dependent value is emitted as `lambda t:`."
                        value={settings.atol}
                        onChange={(next) => updateTolerance('atol', next)}
                    />
                    <ValueEditor
                        label="rtol"
                        unit="Relative tolerance (1e-10 is a common starting point alongside atol); a time-dependent value is emitted as `lambda t:`."
                        value={settings.rtol}
                        onChange={(next) => updateTolerance('rtol', next)}
                    />
                    {toleranceIssues.map((issue) => (
                        <p key={issue.code} className={issue.severity === 'error' ? 'festim-error' : 'festim-warning'}>
                            {issue.message}
                            {issue.suggestion !== undefined && ` ${issue.suggestion}`}
                        </p>
                    ))}
                    <NukeFormRow label="maxIterations" hint="Maximum nonlinear (SNES) iterations per step.">
                        <input
                            aria-label="Maximum iterations"
                            className="theia-input festim-number-input"
                            type="text"
                            inputMode="numeric"
                            value={numberInputValue(settings.maxIterations)}
                            onChange={(event) => {
                                const parsed = parseNumberInput(event.target.value);
                                if (Number.isFinite(parsed)) {
                                    updateSettings({ maxIterations: Math.max(1, Math.floor(parsed)) });
                                }
                            }}
                        />
                    </NukeFormRow>
                </NukeSection>

                <div className="festim-path-anchor" data-festim-path="settings.stepsize">
                    <NukeSection title="Time stepping" icon="clock">
                        <NukeFormRow label="Transient" hint="Transient problems require a final time and a stepsize.">
                            <Tooltip content="Toggle between a steady solve and a transient run." position="bottom">
                                <NukeCheckbox
                                    ariaLabel="Transient"
                                    checked={settings.transient}
                                    onChange={(checked) => updateSettings({ transient: checked })}
                                >
                                    Transient
                                </NukeCheckbox>
                            </Tooltip>
                        </NukeFormRow>
                        <UnitAwareNumberField
                            label="Final time"
                            quantity="time"
                            displayUnits={state.displayUnits}
                            value={settings.finalTime}
                            placeholder="3600"
                            disabled={!settings.transient}
                            hint="Required when transient is on."
                            onChange={(value) => updateSettings({ finalTime: value })}
                        />
                        <UnitAwareNumberField
                            label="Stepsize initial value"
                            quantity="time"
                            displayUnits={state.displayUnits}
                            value={settings.stepsize?.initialValue}
                            hint="First timestep. Adaptive runs need growth and cutback factors; milestones are emitted only for an adaptive controller."
                            onChange={(value) => updateSettings({ stepsizeInitialValue: value })}
                        />
                        <NukeFormRow label="Growth factor" hint="Adaptive growth factor; must be greater than 1.">
                            <input
                                aria-label="Stepsize growth factor"
                                className="theia-input festim-number-input"
                                type="text"
                                inputMode="decimal"
                                value={numberInputValue(settings.stepsize?.growthFactor)}
                                placeholder="1.2"
                                onChange={(event) => {
                                    const parsed = parseNumberInput(event.target.value);
                                    if (Number.isFinite(parsed)) {
                                        updateStepsize({ growthFactor: parsed });
                                    }
                                }}
                            />
                        </NukeFormRow>
                        <NukeFormRow label="Cutback factor" hint="Adaptive cutback factor; must satisfy 0 < value < 1.">
                            <input
                                aria-label="Stepsize cutback factor"
                                className="theia-input festim-number-input"
                                type="text"
                                inputMode="decimal"
                                value={numberInputValue(settings.stepsize?.cutbackFactor)}
                                placeholder="0.5"
                                onChange={(event) => {
                                    const parsed = parseNumberInput(event.target.value);
                                    if (Number.isFinite(parsed)) {
                                        updateStepsize({ cutbackFactor: parsed });
                                    }
                                }}
                            />
                        </NukeFormRow>
                        <NukeFormRow
                            label="Target Newton iterations"
                            hint="Iteration count the controller aims for; above it cuts back, below it grows."
                        >
                            <input
                                aria-label="Target Newton iterations"
                                className="theia-input festim-number-input"
                                type="text"
                                inputMode="numeric"
                                value={numberInputValue(settings.stepsize?.targetNbIterations)}
                                placeholder="4"
                                onChange={(event) => {
                                    const parsed = parseNumberInput(event.target.value);
                                    if (Number.isFinite(parsed)) {
                                        updateStepsize({ targetNbIterations: Math.max(1, Math.floor(parsed)) });
                                    }
                                }}
                            />
                        </NukeFormRow>
                        <NukeFormRow
                            label="Maximum stepsize"
                            hint="Optional upper timestep bound; set a constant or a time-dependent value."
                        >
                            <NukeCheckbox
                                ariaLabel="Limit maximum stepsize"
                                checked={settings.stepsize?.maxStepsize !== undefined}
                                onChange={(checked) => {
                                    updateStepsize({ maxStepsize: checked ? (settings.stepsize?.initialValue ?? 1) : undefined });
                                }}
                            >
                                Limit maximum stepsize
                            </NukeCheckbox>
                        </NukeFormRow>
                        {settings.stepsize?.maxStepsize !== undefined && (
                            <ValueEditor
                                label="Maximum stepsize value"
                                quantity="time"
                                displayUnits={state.displayUnits}
                                unit="Upper timestep bound. A time-dependent value is emitted as `lambda t:` and must not reference x or T."
                                value={settings.stepsize.maxStepsize}
                                onChange={(next) => updateMaxStepsize(next)}
                            />
                        )}
                        <NukeFormRow
                            label="Milestones (s)"
                            hint="Comma-separated output times; sorted and deduplicated. SI seconds; display units apply to single-value time fields. Adaptive export times are added automatically without duplicates."
                        >
                            <input
                                aria-label="Milestones"
                                className="theia-input festim-text-input"
                                type="text"
                                value={milestonesText}
                                placeholder="10, 100, 1000"
                                onChange={(event) => updateMilestones(event.target.value)}
                                onBlur={() => setMilestonesText(formatMilestoneText(settings.stepsize?.milestones))}
                            />
                        </NukeFormRow>
                        {adaptive && (
                            <p className="festim-hint">
                                Adaptive stepsize: growth ×{settings.stepsize?.growthFactor ?? '—'}, cutback ×
                                {settings.stepsize?.cutbackFactor ?? '—'}, target {settings.stepsize?.targetNbIterations ?? '—'} Newton
                                iterations.
                            </p>
                        )}
                        {stepsizeIssues.map((issue) => (
                            <p key={issue.code} className={issue.severity === 'error' ? 'festim-error' : 'festim-warning'}>
                                {issue.message}
                                {issue.suggestion !== undefined && ` ${issue.suggestion}`}
                            </p>
                        ))}
                        <NukeFormRow
                            label="Milestone tolerance"
                            hint="Adaptive-step `numpy.isclose` milestone tolerance (> 0, default 1e-5); tighten it when export times matter."
                        >
                            <input
                                aria-label="Milestone tolerance"
                                className="theia-input festim-number-input"
                                type="text"
                                inputMode="decimal"
                                value={numberInputValue(settings.stepsize?.milestoneTolerance)}
                                placeholder="1e-5"
                                onChange={(event) => {
                                    const parsed = parseNumberInput(event.target.value);
                                    if (Number.isFinite(parsed)) {
                                        updateSettings({ stepsizeMilestoneTolerance: parsed });
                                    }
                                }}
                            />
                        </NukeFormRow>
                        {milestoneIssues.map((issue) => (
                            <p key={issue.code} className={issue.severity === 'error' ? 'festim-error' : 'festim-warning'}>
                                {issue.message}
                                {issue.suggestion !== undefined && ` ${issue.suggestion}`}
                            </p>
                        ))}
                        <NukeFormRow label="Element degree" hint="Finite-element degree for mobile species (1 is the default).">
                            <input
                                aria-label="Element degree"
                                className="theia-input festim-number-input"
                                type="text"
                                inputMode="numeric"
                                value={numberInputValue(settings.elementDegree)}
                                onChange={(event) => {
                                    const parsed = parseNumberInput(event.target.value);
                                    if (Number.isFinite(parsed)) {
                                        updateSettings({ elementDegree: Math.max(1, Math.floor(parsed)) });
                                    }
                                }}
                            />
                        </NukeFormRow>
                        <NukeFormRow label="Show progress bar" hint="Streams the run log tail in Results while the job runs.">
                            <Tooltip content="Maps to `show_progress_bar` in the generated script." position="bottom">
                                <NukeCheckbox
                                    ariaLabel="Show progress bar"
                                    checked={settings.showProgressBar}
                                    onChange={(checked) => updateSettings({ showProgressBar: checked })}
                                >
                                    Show progress bar
                                </NukeCheckbox>
                            </Tooltip>
                        </NukeFormRow>
                        <NukeFormRow label="Log level" hint="DOLFINx solver verbosity (DEBUG for convergence troubleshooting).">
                            <Tooltip content="Maps to `dolfinx.log.set_log_level(INFO|DEBUG)` in the generated script." position="bottom">
                                <NukeSelect
                                    ariaLabel="Log level"
                                    value={settings.logLevel ?? 'INFO'}
                                    options={[
                                        { value: 'INFO', label: 'INFO' },
                                        { value: 'DEBUG', label: 'DEBUG' }
                                    ]}
                                    onChange={(value) => updateSettings({ logLevel: value as 'INFO' | 'DEBUG' })}
                                />
                            </Tooltip>
                        </NukeFormRow>
                    </NukeSection>
                </div>

                <NukeSection title="Export time matching" icon="calendar">
                    <p className="festim-hint">
                        Export `times` (and milestones) match the current time when the difference is at most `atol + rtol * |t|`. The
                        relative part grows with time: at `t = 1e8` s the default `rtol = 1e-5` gives a `1e3` s window, so an export can
                        fire several steps early. For long runs, use an absolute tolerance and set `rtol` to 0.
                    </p>
                    <UnitAwareNumberField
                        label="export_time_atol"
                        ariaLabel="Export time atol"
                        quantity="time"
                        displayUnits={state.displayUnits}
                        value={settings.exportTimeAtol}
                        placeholder="0"
                        hint="Absolute match window; default 0. Prefer this for long simulations."
                        onChange={(value) => updateSettings({ exportTimeAtol: value })}
                    />
                    <NukeFormRow
                        label="export_time_rtol"
                        hint="Relative match window against the current time; default 1e-5. A large time makes this window wide."
                    >
                        <input
                            aria-label="Export time rtol"
                            className="theia-input festim-number-input"
                            type="text"
                            inputMode="decimal"
                            value={numberInputValue(settings.exportTimeRtol)}
                            placeholder="1e-5"
                            onChange={(event) => {
                                const parsed = parseNumberInput(event.target.value);
                                if (Number.isFinite(parsed)) {
                                    updateSettings({ exportTimeRtol: parsed });
                                }
                            }}
                        />
                    </NukeFormRow>
                    {exportTimeIssues.map((issue) => (
                        <p key={issue.code} className={issue.severity === 'error' ? 'festim-error' : 'festim-warning'}>
                            {issue.message}
                            {issue.suggestion !== undefined && ` ${issue.suggestion}`}
                        </p>
                    ))}
                </NukeSection>

                <div className="festim-path-anchor" data-festim-path="settings.petsc">
                    <NukeSection
                        title={
                            <button
                                type="button"
                                className="section-toggle"
                                aria-expanded={!advancedCollapsed}
                                onClick={() => setAdvancedCollapsed((value) => !value)}
                            >
                                <i className={`codicon codicon-chevron-${advancedCollapsed ? 'right' : 'down'}`} aria-hidden="true" />
                                Advanced solver
                                {settingsDotClass !== undefined && (
                                    <span className={`section-status-dot ${settingsDotClass}`} aria-hidden="true" />
                                )}
                            </button>
                        }
                        icon="code"
                    >
                        {firstSettingsIssue !== undefined && (
                            <p className={`section-status-message${firstSettingsIssue.severity === 'error' ? '' : ' warning'}`}>
                                {firstSettingsIssue.message}
                                {firstSettingsIssue.suggestion !== undefined && ` ${firstSettingsIssue.suggestion}`}
                            </p>
                        )}
                        {!advancedCollapsed && (
                            <React.Fragment>
                                <NukeFormRow
                                    label="3D solver preset"
                                    hint="Replaces the PETSc passthrough with a curated body. The JSON editor below stays available for overrides."
                                >
                                    <Tooltip
                                        content="Curated PETSc options for large 3D or coupled heat/hydrogen cases. SNES tolerances always stay sourced from Settings."
                                        position="bottom"
                                    >
                                        <NukeSelect
                                            ariaLabel="3D solver preset"
                                            value={petscPreset}
                                            options={[
                                                { value: 'default', label: FESTIM_PETSC_PRESETS.default.label },
                                                { value: '3d-amg', label: FESTIM_PETSC_PRESETS['3d-amg'].label },
                                                { value: 'coupled-fieldsplit', label: FESTIM_PETSC_PRESETS['coupled-fieldsplit'].label },
                                                { value: 'custom', label: 'Custom (edit JSON)' }
                                            ]}
                                            onChange={applyPetscPreset}
                                        />
                                    </Tooltip>
                                </NukeFormRow>
                                <p className="festim-hint">{presetPurpose}</p>
                                {(threeDimensional || coupled) && petscPreset !== '3d-amg' && petscPreset !== 'coupled-fieldsplit' && (
                                    <p className="festim-hint">
                                        {threeDimensional && 'This case solves on a 3D mesh. '}
                                        {coupled && 'This case couples heat and hydrogen. '}
                                        Large 3D cases usually benefit from the <strong>3D AMG</strong> preset; coupled cases from{' '}
                                        <strong>Coupled fieldsplit</strong>.
                                    </p>
                                )}
                                <NukeFormRow label="Convergence criterion" hint="SNES convergence test (residual by default).">
                                    <Tooltip content="Convergence criterion for the nonlinear solver." position="bottom">
                                        <NukeSelect
                                            ariaLabel="Convergence criterion"
                                            value={settings.convergenceCriterion}
                                            options={[
                                                { value: 'residual', label: 'Residual' },
                                                { value: 'incremental', label: 'Incremental' }
                                            ]}
                                            onChange={(value) =>
                                                updateSettings({ convergenceCriterion: value as 'residual' | 'incremental' })
                                            }
                                        />
                                    </Tooltip>
                                </NukeFormRow>
                                {problemKind !== 'discontinuous' && (
                                    <NukeFormRow
                                        label="Immobile element"
                                        hint="Element for immobile (trapped) species; the P shorthand normalizes to CG."
                                    >
                                        <Tooltip
                                            content="Immobile-species finite element (CG by default; DG supported; P normalizes to CG)."
                                            position="bottom"
                                        >
                                            <NukeSelect
                                                ariaLabel="Immobile element"
                                                value={settings.elementImmobile ?? 'CG'}
                                                options={[
                                                    { value: 'CG', label: 'CG (default)' },
                                                    { value: 'DG', label: 'DG' },
                                                    { value: 'P', label: 'P→CG' }
                                                ]}
                                                onChange={(value) => updateSettings({ elementImmobile: value as 'DG' | 'CG' | 'P' })}
                                            />
                                        </Tooltip>
                                    </NukeFormRow>
                                )}
                                <NukeFormRow
                                    label="petsc_options (JSON)"
                                    hint="Curated passthrough. SNES tolerances stay sourced from Settings; `snes_atol`/`snes_rtol`/`snes_max_it` are rejected here."
                                >
                                    <Tooltip
                                        content="Validated JSON object with string, number, or boolean values. Empty means curated defaults."
                                        position="bottom"
                                    >
                                        <textarea
                                            aria-label="PETSc options JSON"
                                            className="theia-input festim-mono-input"
                                            rows={4}
                                            value={petscText}
                                            placeholder='{\n  "snes_type": "newtonls"\n}'
                                            onChange={(event) => {
                                                setPetscText(event.target.value);
                                                setPetscTouched(true);
                                                const error = validatePetscOptionsJson(event.target.value);
                                                if (error === undefined) {
                                                    const parsed = parsePetscOptionsJson(event.target.value);
                                                    updateSettings({ petscOptions: parsed });
                                                }
                                            }}
                                        />
                                    </Tooltip>
                                </NukeFormRow>
                                {petscError !== undefined && <p className="festim-error">{petscError}</p>}
                            </React.Fragment>
                        )}
                    </NukeSection>
                </div>
            </NukePanel>
        </div>
    );
}
