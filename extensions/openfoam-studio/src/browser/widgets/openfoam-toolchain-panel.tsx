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
 * Props-only OpenFOAM toolchain picker.
 *
 * The panel renders the active toolchain, registered manifests, and
 * discovery-only candidates. It never probes, registers, validates, pins, or
 * removes anything itself: each enabled control forwards to its host callback.
 * A candidate is shown as ready only when the host supplied a ready health
 * result, or the shared environment-check snapshot probed that candidate's
 * recorded source script this session; an unchecked active toolchain stays
 * visibly unchecked.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { NukeBadge, NukeEmptyState, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { NukeToolchainDescriptor, NukeToolchainHealthResult, NukeToolchainResolution } from 'nuke-core/lib/common';
import type { FfnEnvironmentStatus } from '../../common/openfoam-studio-protocol';
import {
    OPENFOAM_TOOLCHAIN_MANAGED_ROOT,
    OPENFOAM_TOOLCHAIN_STATUS_LABELS,
    OPENFOAM_TOOLCHAIN_STATUS_TONES,
    buildOpenFOAMToolchainModel,
    formatOpenFOAMToolchainCheckedAt,
    type OpenFOAMToolchainActionId,
    type OpenFOAMToolchainActionState,
    type OpenFOAMToolchainActive,
    type OpenFOAMToolchainFindingView,
    type OpenFOAMToolchainTone,
    type OpenFOAMToolchainView
} from './openfoam-toolchain-model';
import './openfoam-toolchain.css';

export interface OpenFOAMToolchainPanelProps {
    /** Registered manifests and discovery-only candidates from the provider. */
    toolchains: readonly NukeToolchainDescriptor[];
    /** Logical id the resolver currently uses. Readiness never comes from presence alone. */
    currentId?: string;
    /** Row the user is inspecting; selection never changes the project or global choice. */
    selectedId?: string;
    /** Logical id pinned by the active `.nuke-openfoam` project. */
    projectToolchainId?: string;
    /** Fresh validation result for {@link selectedId}, or for {@link currentId} when nothing is selected. */
    health?: NukeToolchainHealthResult;
    /**
     * Latest shared environment-check snapshot (the Case card probe, as
     * published by `OpenFOAMToolchainStatusService`). A row inherits its
     * health only when the snapshot probed that row's recorded source script;
     * {@link health} wins for its row.
     */
    environmentStatus?: FfnEnvironmentStatus;
    /** Why the resolver chose {@link currentId}. */
    provenance?: NukeToolchainResolution['provenance'];
    /** Hide the panel title when the host already supplies one, as in a dialog. */
    compactHeader?: boolean;
    busy?: boolean;
    error?: string;
    notice?: string;
    onSelect?(id: string): void;
    /** Shared register-existing flow; it must use the latest selectedId for a detected row. */
    onRegister?(): void;
    onValidate?(id: string): void;
    onUseForProject?(id: string): void;
    onUseGlobally?(id: string): void;
    onRemove?(id: string): void;
    onRefresh?(): void;
}

const ACTION_HINTS: Record<OpenFOAMToolchainActionId, string> = {
    validate: 'Run the provider checks for this toolchain without changing the project.',
    'use-for-project': 'Pin this logical toolchain id to the active project.',
    'use-globally': 'Use this toolchain on this machine when a project has no pin.',
    remove: 'Remove this registered toolchain record. The panel does not delete an external installation.',
    register: 'Register this detected installation with NukeIDE.'
};

const FINDING_TONE: Record<OpenFOAMToolchainFindingView['severity'], OpenFOAMToolchainTone> = {
    error: 'error',
    warning: 'warning',
    info: 'info'
};

const FINDING_LABEL: Record<OpenFOAMToolchainFindingView['severity'], string> = {
    error: 'Error',
    warning: 'Warning',
    info: 'Info'
};

function toneClass(tone: OpenFOAMToolchainTone): string {
    return `openfoam-toolchain-tone-${tone}`;
}

function Badge({ tone, children }: { tone: OpenFOAMToolchainTone; children: React.ReactNode }): React.ReactElement {
    return <NukeBadge className={`openfoam-toolchain-badge ${toneClass(tone)}`}>{children}</NukeBadge>;
}

interface PanelButtonProps {
    label: string;
    enabled: boolean;
    reason?: string;
    hint: string;
    primary?: boolean;
    busy?: boolean;
    icon?: string;
    onClick?(): void;
}

/**
 * Button with a focusable disabled state so a blocked reason remains
 * discoverable by keyboard as well as hover. `aria-disabled` keeps the control
 * in the tab order; the click guard prevents the action.
 */
function PanelButton({ label, enabled, reason, hint, primary = false, busy = false, icon, onClick }: PanelButtonProps): React.ReactElement {
    const unavailable = !enabled;
    const tooltip = unavailable ? (reason ?? 'This action is not available yet.') : hint;
    return (
        <Tooltip content={tooltip} position="bottom">
            <button
                type="button"
                className={`theia-button ${primary ? 'primary' : 'secondary'} openfoam-toolchain-button`}
                aria-disabled={unavailable || undefined}
                aria-busy={busy || undefined}
                aria-label={unavailable && reason !== undefined ? `${label}. Unavailable: ${reason}` : label}
                onClick={() => {
                    if (!unavailable) {
                        onClick?.();
                    }
                }}
            >
                {icon !== undefined && <i className={`codicon codicon-${icon}`} aria-hidden="true" />}
                <span>{label}</span>
            </button>
        </Tooltip>
    );
}

function checkedText(active: OpenFOAMToolchainActive): string {
    if (active.healthSource === 'environment-check') {
        return `${active.healthLabel} · environment check this session`;
    }
    const checked = formatOpenFOAMToolchainCheckedAt(active.checkedAt);
    if (active.health === 'unknown' || checked === undefined) {
        return active.health === 'unknown' ? 'Not checked in this session' : active.healthLabel;
    }
    return `${active.healthLabel} · checked ${checked}`;
}

function SummaryGrid({ active }: { active: OpenFOAMToolchainActive }): React.ReactElement {
    return (
        <dl className="openfoam-toolchain-summary-grid">
            <div className="openfoam-toolchain-summary-row">
                <dt>Status</dt>
                <dd>{checkedText(active)}</dd>
            </div>
            <div className="openfoam-toolchain-summary-row">
                <dt>Provenance</dt>
                <dd>{active.provenanceLabel}</dd>
            </div>
            <div className="openfoam-toolchain-summary-row">
                <dt>Versions</dt>
                <dd>{active.versionsLabel}</dd>
            </div>
            <div className="openfoam-toolchain-summary-row">
                <dt>Platform / backend</dt>
                <dd>{active.platformBackendLabel}</dd>
            </div>
            {active.rootLabel !== undefined && (
                <div className="openfoam-toolchain-summary-row">
                    <dt>Root</dt>
                    <dd>
                        <code>{active.rootLabel}</code>
                    </dd>
                </div>
            )}
            {active.bashrcLabel !== undefined && (
                <div className="openfoam-toolchain-summary-row">
                    <dt>Source script</dt>
                    <dd>
                        <code>{active.bashrcLabel}</code>
                    </dd>
                </div>
            )}
            {active.licenseLabel !== undefined && (
                <div className="openfoam-toolchain-summary-row">
                    <dt>License</dt>
                    <dd>{active.licenseLabel}</dd>
                </div>
            )}
        </dl>
    );
}

function WarningList({ warnings }: { warnings: readonly string[] }): React.ReactElement {
    return (
        <div className="openfoam-toolchain-warnings">
            <span className="openfoam-toolchain-section-label">Warnings</span>
            <ul aria-label="Toolchain warnings">
                {warnings.map((warning, index) => (
                    <li key={`${warning}-${index}`} className="openfoam-toolchain-warning">
                        <i className="codicon codicon-warning" aria-hidden="true" />
                        <span>{warning}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
}

function FindingList({ findings }: { findings: readonly OpenFOAMToolchainFindingView[] }): React.ReactElement {
    return (
        <div className="openfoam-toolchain-findings">
            <span className="openfoam-toolchain-section-label">Validation findings</span>
            <ul aria-label="Toolchain validation findings">
                {findings.map((finding, index) => (
                    <li
                        key={`${finding.code}-${index}`}
                        className={`openfoam-toolchain-finding ${toneClass(FINDING_TONE[finding.severity])}`}
                    >
                        <div className="openfoam-toolchain-finding-head">
                            <Badge tone={FINDING_TONE[finding.severity]}>{FINDING_LABEL[finding.severity]}</Badge>
                            <code>{finding.code}</code>
                        </div>
                        <span>{finding.message}</span>
                        {finding.path !== undefined && <span className="openfoam-toolchain-finding-path">{finding.path}</span>}
                    </li>
                ))}
            </ul>
        </div>
    );
}

function ActiveToolchain({ active }: { active: OpenFOAMToolchainActive }): React.ReactElement {
    return (
        <section
            className={`openfoam-toolchain-active${active.present ? '' : ' is-missing'}${active.present && !active.ready ? ' is-not-ready' : ''}`}
            aria-label="Active OpenFOAM toolchain"
            data-health={active.health}
            data-state={active.present ? (active.ready ? 'ready' : 'not-ready') : 'missing'}
        >
            <div className="openfoam-toolchain-active-head">
                <div className="openfoam-toolchain-active-heading">
                    <span className="openfoam-toolchain-eyebrow">Active toolchain</span>
                    <div className="openfoam-toolchain-active-title">
                        <span className="openfoam-toolchain-active-label">{active.label}</span>
                        {active.present && <Badge tone={active.healthTone}>{active.healthLabel}</Badge>}
                        <Badge tone={active.provenanceTone}>{active.provenanceLabel}</Badge>
                    </div>
                </div>
            </div>
            {!active.present ? (
                <>
                    <p className="openfoam-toolchain-active-empty">
                        {active.id === undefined ? (
                            <>
                                No toolchain is selected. Choose a registered toolchain below, or register an existing OpenFOAM
                                installation.
                            </>
                        ) : (
                            <>
                                The active toolchain <code>{active.id}</code> is not available on this machine. No substitute is selected
                                automatically. Refresh detection or register the installation again.
                            </>
                        )}
                    </p>
                </>
            ) : (
                <>
                    <SummaryGrid active={active} />
                    {active.warnings.length > 0 && <WarningList warnings={active.warnings} />}
                    {active.findings.length > 0 && <FindingList findings={active.findings} />}
                    {active.health === 'unknown' ? (
                        <p className="openfoam-toolchain-hint" role="status">
                            NukeIDE does not treat this toolchain as ready until Validate returns a ready health result.
                        </p>
                    ) : (
                        !active.ready && (
                            <p className="openfoam-toolchain-hint" role="status">
                                This toolchain is not ready for a project or global selection. Review its findings and validate again.
                            </p>
                        )
                    )}
                </>
            )}
        </section>
    );
}

interface ToolchainRowProps {
    view: OpenFOAMToolchainView;
    busy: boolean;
    tabIndex: number;
    selectButtonRef(element: HTMLButtonElement | null): void;
    onSelect?(id: string): void;
    onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, id: string): void;
    actionButtons: React.ReactNode;
}

function ToolchainRow({
    view,
    busy,
    tabIndex,
    selectButtonRef,
    onSelect,
    onKeyDown,
    actionButtons
}: ToolchainRowProps): React.ReactElement {
    const stateLabels: string[] = [view.label];
    if (view.current) {
        stateLabels.push(OPENFOAM_TOOLCHAIN_STATUS_LABELS.current.toLowerCase());
    }
    if (view.projectPinned) {
        stateLabels.push(OPENFOAM_TOOLCHAIN_STATUS_LABELS.project.toLowerCase());
    }
    if (view.detected) {
        stateLabels.push('detected and not registered');
    }
    stateLabels.push(`health ${view.healthLabel.toLowerCase()}`);
    return (
        <li
            className={`openfoam-toolchain-row${view.current ? ' is-current' : ''}${view.selected ? ' is-selected' : ''}${
                view.detected ? ' is-detected' : ''
            }${!view.valid ? ' is-invalid' : ''}`}
            data-toolchain-id={view.id}
            data-health={view.health}
        >
            <button
                ref={selectButtonRef}
                type="button"
                className="openfoam-toolchain-select"
                aria-pressed={view.selected}
                aria-current={view.current ? 'true' : undefined}
                aria-label={stateLabels.join('. ')}
                tabIndex={tabIndex}
                onClick={() => onSelect?.(view.id)}
                onKeyDown={(event) => onKeyDown(event, view.id)}
            >
                <span className="openfoam-toolchain-row-head">
                    <span className="openfoam-toolchain-row-label">{view.label}</span>
                    <span className="openfoam-toolchain-badges">
                        {view.current && (
                            <Badge tone={OPENFOAM_TOOLCHAIN_STATUS_TONES.current}>{OPENFOAM_TOOLCHAIN_STATUS_LABELS.current}</Badge>
                        )}
                        {view.selected && !view.current && (
                            <Badge tone={OPENFOAM_TOOLCHAIN_STATUS_TONES.selected}>{OPENFOAM_TOOLCHAIN_STATUS_LABELS.selected}</Badge>
                        )}
                        {view.projectPinned && (
                            <Badge tone={OPENFOAM_TOOLCHAIN_STATUS_TONES.project}>{OPENFOAM_TOOLCHAIN_STATUS_LABELS.project}</Badge>
                        )}
                        {view.managed && <Badge tone="muted">Managed</Badge>}
                        {view.detected && (
                            <Badge tone={OPENFOAM_TOOLCHAIN_STATUS_TONES.detected}>{OPENFOAM_TOOLCHAIN_STATUS_LABELS.detected}</Badge>
                        )}
                        <Badge tone={view.healthTone}>{view.healthLabel}</Badge>
                    </span>
                </span>
                <span className="openfoam-toolchain-row-meta">
                    <span>{view.versionsLabel}</span>
                    <span>{view.platformBackendLabel}</span>
                </span>
                <span className="openfoam-toolchain-row-root">
                    <i className="codicon codicon-folder" aria-hidden="true" />
                    <code>{view.rootLabel}</code>
                </span>
                <span className="openfoam-toolchain-row-detail">{view.healthDetail}</span>
                {view.detected && (
                    <span className="openfoam-toolchain-row-note">
                        Discovered on this machine and not registered yet. Register it to validate, pin, or remove it.
                    </span>
                )}
                {view.warnings.length > 0 && (
                    <span className="openfoam-toolchain-row-warning">
                        <i className="codicon codicon-warning" aria-hidden="true" />
                        {view.warnings.length === 1 ? '1 warning' : `${view.warnings.length} warnings`}
                    </span>
                )}
            </button>
            {view.selected && !view.current && view.findings.length > 0 && (
                <div className="openfoam-toolchain-row-findings">
                    <FindingList findings={view.findings} />
                </div>
            )}
            <div className="openfoam-toolchain-row-actions">{actionButtons}</div>
            {busy && <span className="openfoam-toolchain-row-busy">Working…</span>}
        </li>
    );
}

function actionEnabled(state: OpenFOAMToolchainActionState, available: boolean): boolean {
    return state.enabled && available;
}

function actionReason(state: OpenFOAMToolchainActionState, available: boolean): string | undefined {
    if (state.reason !== undefined) {
        return state.reason;
    }
    if (!available) {
        return `The ${state.label.toLowerCase()} action is wired by the dashboard.`;
    }
    return undefined;
}

/** Render one toolchain row's host-backed actions. */
function rowActions(
    view: OpenFOAMToolchainView,
    props: OpenFOAMToolchainPanelProps,
    requestRegister: (view: OpenFOAMToolchainView) => void
): React.ReactNode {
    const validate = view.actions.validate;
    const useForProject = view.actions['use-for-project'];
    const useGlobally = view.actions['use-globally'];
    const remove = view.actions.remove;
    const register = view.actions.register;
    const canValidate = props.onValidate !== undefined;
    const canUseForProject = props.onUseForProject !== undefined;
    const canUseGlobally = props.onUseGlobally !== undefined;
    const canRemove = props.onRemove !== undefined;
    const canRegister = props.onRegister !== undefined;
    return (
        <>
            <PanelButton
                label={validate.label}
                enabled={actionEnabled(validate, canValidate)}
                reason={actionReason(validate, canValidate)}
                hint={ACTION_HINTS.validate}
                onClick={() => props.onValidate?.(view.id)}
            />
            <PanelButton
                label={useForProject.label}
                enabled={actionEnabled(useForProject, canUseForProject)}
                reason={actionReason(useForProject, canUseForProject)}
                hint={ACTION_HINTS['use-for-project']}
                onClick={() => props.onUseForProject?.(view.id)}
            />
            <PanelButton
                label={useGlobally.label}
                enabled={actionEnabled(useGlobally, canUseGlobally)}
                reason={actionReason(useGlobally, canUseGlobally)}
                hint={ACTION_HINTS['use-globally']}
                onClick={() => props.onUseGlobally?.(view.id)}
            />
            {view.detected ? (
                <PanelButton
                    label={register.label}
                    enabled={actionEnabled(register, canRegister)}
                    reason={actionReason(register, canRegister)}
                    hint={ACTION_HINTS.register}
                    onClick={() => requestRegister(view)}
                />
            ) : (
                <PanelButton
                    label={remove.label}
                    enabled={actionEnabled(remove, canRemove)}
                    reason={actionReason(remove, canRemove)}
                    hint={ACTION_HINTS.remove}
                    onClick={() => props.onRemove?.(view.id)}
                />
            )}
        </>
    );
}

function ToolchainGroup({
    title,
    views,
    emptyMessage,
    props,
    selectRefs,
    handleKeyDown,
    activeRowId,
    requestRegister
}: {
    title: string;
    views: readonly OpenFOAMToolchainView[];
    emptyMessage: string;
    props: OpenFOAMToolchainPanelProps;
    selectRefs: React.MutableRefObject<Map<string, HTMLButtonElement>>;
    handleKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, id: string): void;
    activeRowId: string | undefined;
    requestRegister(view: OpenFOAMToolchainView): void;
}): React.ReactElement {
    return (
        <section className="openfoam-toolchain-group" aria-label={`${title} OpenFOAM toolchains`}>
            <div className="openfoam-toolchain-group-head">
                <h4 className="openfoam-toolchain-group-title">{title}</h4>
                <NukeBadge>{views.length}</NukeBadge>
            </div>
            {views.length === 0 ? (
                <p className="openfoam-toolchain-group-empty">{emptyMessage}</p>
            ) : (
                <ul className="openfoam-toolchain-list">
                    {views.map((view) => (
                        <ToolchainRow
                            key={view.id}
                            view={view}
                            busy={props.busy === true}
                            tabIndex={activeRowId === view.id ? 0 : -1}
                            selectButtonRef={(element) => {
                                if (element === null) {
                                    selectRefs.current.delete(view.id);
                                } else {
                                    selectRefs.current.set(view.id, element);
                                }
                            }}
                            onSelect={props.onSelect}
                            onKeyDown={handleKeyDown}
                            actionButtons={rowActions(view, props, requestRegister)}
                        />
                    ))}
                </ul>
            )}
        </section>
    );
}

/**
 * Self-contained toolchain panel. Mount it in the Case environment surface and
 * feed it the registry snapshot plus the host callbacks.
 */
export function OpenFOAMToolchainPanel(props: OpenFOAMToolchainPanelProps): React.ReactElement {
    const model = React.useMemo(
        () =>
            buildOpenFOAMToolchainModel({
                toolchains: props.toolchains,
                currentId: props.currentId,
                selectedId: props.selectedId,
                projectToolchainId: props.projectToolchainId,
                health: props.health,
                environmentStatus: props.environmentStatus,
                provenance: props.provenance,
                busy: props.busy
            }),
        [
            props.toolchains,
            props.currentId,
            props.selectedId,
            props.projectToolchainId,
            props.health,
            props.environmentStatus,
            props.provenance,
            props.busy
        ]
    );
    const selectRefs = React.useRef<Map<string, HTMLButtonElement>>(new Map());
    const orderedViews = React.useMemo(() => [...model.registered, ...model.detected], [model.registered, model.detected]);
    const orderedIds = orderedViews.map((view) => view.id);
    const activeRowId =
        props.selectedId !== undefined && orderedIds.includes(props.selectedId)
            ? props.selectedId
            : props.currentId !== undefined && orderedIds.includes(props.currentId)
              ? props.currentId
              : orderedIds[0];

    const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, id: string): void => {
        const index = orderedIds.indexOf(id);
        if (index < 0) {
            return;
        }
        let nextIndex: number | undefined;
        switch (event.key) {
            case 'ArrowDown':
                nextIndex = Math.min(index + 1, orderedIds.length - 1);
                break;
            case 'ArrowUp':
                nextIndex = Math.max(index - 1, 0);
                break;
            case 'Home':
                nextIndex = 0;
                break;
            case 'End':
                nextIndex = orderedIds.length - 1;
                break;
            default:
                return;
        }
        event.preventDefault();
        const nextId = orderedIds[nextIndex];
        if (nextId === undefined) {
            return;
        }
        selectRefs.current.get(nextId)?.focus();
        props.onSelect?.(nextId);
    };

    // Registration is a host-owned file dialog keyed by the current selection.
    // Selecting a detected row first keeps that dialog pointed at the row the
    // user clicked; the deferred call lets the host apply the new selection.
    const requestRegister = (view?: OpenFOAMToolchainView): void => {
        if (view !== undefined && !view.selected) {
            props.onSelect?.(view.id);
            if (typeof window === 'undefined') {
                props.onRegister?.();
            } else {
                window.setTimeout(() => props.onRegister?.(), 0);
            }
            return;
        }
        props.onRegister?.();
    };

    const registerAvailable = props.onRegister !== undefined;
    const refreshAvailable = props.onRefresh !== undefined;
    const emptyRegister = (
        <PanelButton
            label="Register existing…"
            enabled={model.registerExisting.enabled && props.onRegister !== undefined}
            reason={
                model.registerExisting.reason ?? (props.onRegister === undefined ? 'Registration is wired by the dashboard.' : undefined)
            }
            hint="Choose an existing ESI OpenFOAM v2606 etc/bashrc. NukeIDE writes a machine-local manifest and does not clone or build the installation."
            primary
            icon="folder-opened"
            onClick={() => props.onRegister?.()}
        />
    );

    return (
        <section
            className={`openfoam-toolchain-panel${props.busy === true ? ' is-busy' : ''}`}
            aria-label="OpenFOAM toolchain"
            aria-busy={props.busy === true || undefined}
            tabIndex={-1}
            data-openfoam-toolchain-panel="true"
        >
            <header className={`openfoam-toolchain-header${props.compactHeader === true ? ' is-compact' : ''}`}>
                <div className="openfoam-toolchain-heading">
                    {props.compactHeader !== true && (
                        <>
                            <span className="openfoam-toolchain-eyebrow">
                                <i className="codicon codicon-tools" aria-hidden="true" />
                                Environment
                            </span>
                            <h3 className="openfoam-toolchain-title">OpenFOAM toolchain</h3>
                        </>
                    )}
                    <p className="openfoam-toolchain-subtitle">
                        Register an existing ESI OpenFOAM v2606 installation. Detection only suggests candidates; NukeIDE does not clone or
                        build a toolchain automatically.
                    </p>
                </div>
                <div className="openfoam-toolchain-header-actions">
                    <PanelButton
                        label="Refresh"
                        enabled={refreshAvailable && props.busy !== true}
                        reason={
                            props.busy === true
                                ? 'Wait for the current toolchain operation to finish.'
                                : 'Refresh is wired by the dashboard.'
                        }
                        hint="Detect installations again. Detection is read-only."
                        icon="refresh"
                        busy={props.busy === true}
                        onClick={() => props.onRefresh?.()}
                    />
                    <PanelButton
                        label="Register existing…"
                        enabled={model.registerExisting.enabled && registerAvailable}
                        reason={
                            model.registerExisting.reason ?? (registerAvailable ? undefined : 'Registration is wired by the dashboard.')
                        }
                        hint="Choose an existing ESI OpenFOAM v2606 etc/bashrc. NukeIDE writes a machine-local manifest and does not clone or build the installation."
                        primary
                        icon="folder-opened"
                        onClick={() => requestRegister()}
                    />
                </div>
            </header>

            {props.error !== undefined && props.error.trim().length > 0 && (
                <p className="openfoam-toolchain-message is-error" role="alert">
                    {props.error}
                </p>
            )}
            {props.notice !== undefined && props.notice.trim().length > 0 && (
                <p className="openfoam-toolchain-message is-notice" role="status">
                    {props.notice}
                </p>
            )}
            {props.busy === true && (
                <p className="openfoam-toolchain-message is-busy" role="status">
                    Working on the toolchain list…
                </p>
            )}

            <ActiveToolchain active={model.active} />

            {model.empty ? (
                <NukeEmptyState
                    className="openfoam-toolchain-empty"
                    icon="tools"
                    title="No OpenFOAM toolchains"
                    message="Register an existing ESI OpenFOAM v2606 installation with its etc/bashrc. NukeIDE does not clone, download, or build OpenFOAM automatically."
                    hint={`Registered manifests are machine-local under ${OPENFOAM_TOOLCHAIN_MANAGED_ROOT}. Detected installations stay read-only until you register them.`}
                >
                    {emptyRegister}
                </NukeEmptyState>
            ) : (
                <>
                    <ToolchainGroup
                        title="Registered"
                        views={model.registered}
                        emptyMessage={
                            model.detectedCount > 0
                                ? 'No registered toolchains yet. Register a detected installation to keep it on this machine.'
                                : 'No registered toolchains. Register an existing installation with its etc/bashrc.'
                        }
                        props={props}
                        selectRefs={selectRefs}
                        handleKeyDown={handleKeyDown}
                        activeRowId={activeRowId}
                        requestRegister={requestRegister}
                    />
                    <ToolchainGroup
                        title="Detected"
                        views={model.detected}
                        emptyMessage="No additional OpenFOAM installations were detected. Choose Register existing… to point at one."
                        props={props}
                        selectRefs={selectRefs}
                        handleKeyDown={handleKeyDown}
                        activeRowId={activeRowId}
                        requestRegister={requestRegister}
                    />
                </>
            )}

            <footer className="openfoam-toolchain-footer">
                <i className="codicon codicon-device-desktop" aria-hidden="true" />
                <span>
                    Toolchains are machine-local under <code>{OPENFOAM_TOOLCHAIN_MANAGED_ROOT}</code>. Registration records the selected
                    installation; it does not clone or build OpenFOAM.
                </span>
            </footer>
        </section>
    );
}
