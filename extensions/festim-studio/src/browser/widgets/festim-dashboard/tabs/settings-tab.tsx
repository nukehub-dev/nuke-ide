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
 * Edits the solver settings (`atol`/`rtol`/`maxIterations`, transient
 * end-time, element degree, immobile-species element, convergence criterion,
 * stepsize initial value), the progress-bar mapping, and the curated PETSc
 * options passthrough. SNES tolerances stay sourced from Settings;
 * duplicates in the passthrough are rejected inline.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { NukeCheckbox, NukeFormRow, NukePanel, NukeSection, NukeSelect, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { FestimState } from '../../../../common/festim-state-schema';
import { FestimGuide } from './festim-guide';
import { validateFestimState } from '../../../../common/festim-state-schema';
import {
    formatPetscOptions,
    numberInputValue,
    parseNumberInput,
    parsePetscOptionsJson,
    validatePetscOptionsJson
} from './festim-permeation-state';

export interface SettingsTabProps {
    state: FestimState;
    onChange: (next: FestimState) => void;
}

export function SettingsTab(props: SettingsTabProps): React.ReactElement {
    const state = props.state;
    const settings = state.settings;
    const [petscText, setPetscText] = React.useState<string>(formatPetscOptions(settings.petscOptions ?? {}));
    const [petscTouched, setPetscTouched] = React.useState(false);
    const [advancedCollapsed, setAdvancedCollapsed] = React.useState(false);
    const petscError = petscTouched ? validatePetscOptionsJson(petscText) : undefined;
    const settingsIssues = React.useMemo(
        () =>
            validateFestimState(state)
                .issues.filter((issue) => issue.category === 'settings')
                .sort((a, b) => (a.severity === 'error' ? 0 : 1) - (b.severity === 'error' ? 0 : 1)),
        [state]
    );
    const firstSettingsIssue = settingsIssues[0];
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

    const updateSettings = (updates: Partial<typeof settings> & { stepsizeInitialValue?: number }): void => {
        commit((next) => {
            if (updates.stepsizeInitialValue !== undefined) {
                next.settings.stepsize = { ...next.settings.stepsize, initialValue: updates.stepsizeInitialValue };
            }
            const rest = { ...updates } as Partial<typeof settings>;
            delete (rest as { stepsizeInitialValue?: number }).stepsizeInitialValue;
            next.settings = { ...next.settings, ...rest };
        });
    };

    return (
        <div className="festim-tab-pane">
            <FestimGuide
                icon="settings-gear"
                title="How to configure the solver"
                steps={[
                    'Start from atol 1e10 and rtol 1e-10 for concentrations in the 1e10–1e20 atoms/m³ range.',
                    'Enable Transient and set a final time plus an initial stepsize for time-dependent cases.',
                    'Raise max iterations or refine the timestep when SNES fails to converge.',
                    'Use PETSc options only for advanced overrides; SNES tolerances stay sourced from these settings.'
                ]}
            >
                Settings control the nonlinear solve. Validation and the Run log report convergence problems with a suggested fix.
            </FestimGuide>
            <NukePanel title="Solver">
                <NukeSection title="Tolerances" icon="settings-gear">
                    <NukeFormRow label="atol" hint="Absolute tolerance (concentrations near 1e10–1e20 atoms/m^3 often start at 1e10).">
                        <input
                            aria-label="atol"
                            className="theia-input festim-number-input"
                            type="text"
                            inputMode="decimal"
                            value={numberInputValue(settings.atol)}
                            onChange={(event) => {
                                const parsed = parseNumberInput(event.target.value);
                                if (Number.isFinite(parsed)) {
                                    updateSettings({ atol: parsed });
                                }
                            }}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="rtol" hint="Relative tolerance (1e-10 is a common starting point alongside atol=1e10).">
                        <input
                            aria-label="rtol"
                            className="theia-input festim-number-input"
                            type="text"
                            inputMode="decimal"
                            value={numberInputValue(settings.rtol)}
                            onChange={(event) => {
                                const parsed = parseNumberInput(event.target.value);
                                if (Number.isFinite(parsed)) {
                                    updateSettings({ rtol: parsed });
                                }
                            }}
                        />
                    </NukeFormRow>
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
                    <NukeFormRow label="Final time (s)" hint="Required when transient is on.">
                        <input
                            aria-label="Final time"
                            className="theia-input festim-number-input"
                            type="text"
                            inputMode="decimal"
                            disabled={!settings.transient}
                            value={numberInputValue(settings.finalTime)}
                            placeholder="3600"
                            onChange={(event) => {
                                const parsed = parseNumberInput(event.target.value);
                                if (Number.isFinite(parsed)) {
                                    updateSettings({ finalTime: parsed });
                                }
                            }}
                        />
                    </NukeFormRow>
                    <NukeFormRow
                        label="Stepsize initial value (s)"
                        hint="First timestep; adaptive growth/cutback fields stay outside this editor."
                    >
                        <input
                            aria-label="Stepsize initial value"
                            className="theia-input festim-number-input"
                            type="text"
                            inputMode="decimal"
                            value={numberInputValue(settings.stepsize?.initialValue)}
                            onChange={(event) => {
                                const parsed = parseNumberInput(event.target.value);
                                if (Number.isFinite(parsed)) {
                                    updateSettings({ stepsizeInitialValue: parsed });
                                }
                            }}
                        />
                    </NukeFormRow>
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
                            <NukeFormRow label="Convergence criterion" hint="SNES convergence test (residual by default).">
                                <Tooltip content="Convergence criterion for the nonlinear solver." position="bottom">
                                    <NukeSelect
                                        ariaLabel="Convergence criterion"
                                        value={settings.convergenceCriterion}
                                        options={[
                                            { value: 'residual', label: 'Residual' },
                                            { value: 'incremental', label: 'Incremental' }
                                        ]}
                                        onChange={(value) => updateSettings({ convergenceCriterion: value as 'residual' | 'incremental' })}
                                    />
                                </Tooltip>
                            </NukeFormRow>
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
            </NukePanel>
        </div>
    );
}
