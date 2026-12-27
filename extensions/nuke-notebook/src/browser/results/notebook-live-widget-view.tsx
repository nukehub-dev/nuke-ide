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
 * Opt-in live ipywidgets control renderer for the active cell only.
 *
 * Native range/checkbox/select/button controls sit behind an explicit
 * "Enable live controls" gesture, are rate-limited/coalesced by the pure
 * interaction controller, and show pending/confirmed/error state without ever
 * replaying actions on render. Mirrors and untrusted/duplicate contexts stay
 * passive.
 *
 * @module nuke-notebook/browser/results
 */

import * as React from '@theia/core/shared/react';
import type { URI } from '@theia/core/lib/common/uri';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type {
    LiveWidgetIntent,
    LiveWidgetIntentResult,
    LiveWidgetState,
    NotebookError,
    SessionStatus
} from '../../common/nuke-notebook-protocol';
import { NotebookPassiveWidgetView } from './notebook-passive-widget-view';
import {
    LIVE_WIDGET_BADGE,
    LIVE_WIDGET_ENABLE_WARNING,
    LIVE_WIDGET_STALE_NOTE,
    LiveWidgetInteractionController,
    describeLiveWidgetValue,
    formatLiveWidgetNumber,
    liveWidgetLabel,
    liveWidgetToPassiveSummary,
    liveWidgetUnavailableIntentResult
} from './notebook-live-widget-model';
import type { LiveWidgetControllerSnapshot, LiveWidgetOutputIdentityView } from './notebook-live-widget-model';
import './notebook-live-widget-view.css';

export interface NotebookLiveWidgetSessionAdapter {
    updateLiveWidget(uri: URI, commId: string, modelId: string, intent: LiveWidgetIntent): Promise<LiveWidgetIntentResult>;
    setLiveWidgetsEnabled(
        uri: URI,
        enabled: boolean
    ): Promise<{ readonly ok: boolean; readonly error?: NotebookError; readonly state?: { readonly enabled: boolean } }>;
}

export interface NotebookLiveWidgetViewProps {
    readonly notebookUri: URI;
    readonly outputIdentity: LiveWidgetOutputIdentityView;
    readonly modelId: string;
    readonly widget: LiveWidgetState;
    readonly enabled: boolean;
    readonly sessionStatus: SessionStatus;
    readonly trusted: boolean;
    /** Optional host hint when the kernel is waiting on an interactive input prompt. */
    readonly pendingInput?: boolean;
    /** Optional host hint for locally queued/active cell execution before status catches up. */
    readonly busyActivity?: boolean;
    readonly reducedMotion?: boolean;
    /** False when the host selected a mirror view (results dock, pin, split duplicate). */
    readonly allowLiveControl?: boolean;
    /** NotebookSessionService (or equivalent) used directly when callbacks are not supplied. */
    readonly session?: NotebookLiveWidgetSessionAdapter;
    /** Optional explicit intent sender; takes precedence over `session.updateLiveWidget`. */
    readonly onIntent?: (intent: LiveWidgetIntent) => Promise<LiveWidgetIntentResult>;
    /** Explicit opt-in gesture; takes precedence over `session.setLiveWidgetsEnabled`. */
    readonly onEnable?: () => void | Promise<void | { readonly ok: boolean; readonly error?: { readonly message: string } }>;
    readonly onNotice?: (message: string, kind?: 'info' | 'warning') => void;
    readonly onCopyText?: () => void;
    readonly onShowInResults?: () => void;
}

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

const SLIDER_KEYBOARD_COMMIT_KEYS = new Set([
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown',
    'Home',
    'End',
    'PageUp',
    'PageDown',
    'Enter'
]);

function liveWidgetIdentityKey(
    notebookUri: URI,
    outputIdentity: LiveWidgetOutputIdentityView,
    modelId: string,
    widget: LiveWidgetState
): string {
    return [
        notebookUri.toString(),
        outputIdentity.documentKey,
        outputIdentity.cellHandle,
        outputIdentity.outputId,
        modelId,
        widget.commId,
        widget.kind,
        widget.modelName
    ].join('|');
}

function LiveWidgetNoticeSection({
    widget,
    onCopyText,
    onShowInResults
}: {
    readonly widget: LiveWidgetState;
    readonly onCopyText?: () => void;
    readonly onShowInResults?: () => void;
}): React.ReactElement {
    return (
        <header className="nuke-notebook-live-widget-header">
            <Tooltip content="Live controls are connected to the active kernel and can run notebook Python callbacks." position="bottom">
                <span className="nuke-notebook-live-widget-badge">
                    <span className="codicon codicon-radio-tower" aria-hidden="true" />
                    {LIVE_WIDGET_BADGE}
                </span>
            </Tooltip>
            <span className="nuke-notebook-live-widget-model" aria-hidden="true">
                {widget.modelName}
            </span>
            <div className="nuke-notebook-live-widget-actions">
                {onCopyText && (
                    <button type="button" className="nuke-notebook-live-widget-link" onClick={onCopyText}>
                        Copy text
                    </button>
                )}
                {onShowInResults && (
                    <button type="button" className="nuke-notebook-live-widget-link" onClick={onShowInResults}>
                        Show in Results
                    </button>
                )}
            </div>
        </header>
    );
}

function passiveMirror(props: NotebookLiveWidgetViewProps, widget: LiveWidgetState): React.ReactElement {
    const summary = liveWidgetToPassiveSummary(widget);
    return (
        <NotebookPassiveWidgetView
            widget={summary}
            identityKey={`${props.outputIdentity.documentKey}:${props.outputIdentity.cellHandle}:${props.outputIdentity.outputId}:${widget.commId}`}
            onCopyText={props.onCopyText}
            onShowInResults={props.onShowInResults}
        />
    );
}

export const NotebookLiveWidgetView: React.FC<NotebookLiveWidgetViewProps> = (props) => {
    const { notebookUri, outputIdentity, modelId, widget, enabled, sessionStatus, trusted, pendingInput, busyActivity, reducedMotion } =
        props;
    const [, forceRender] = React.useReducer((value: number) => value + 1, 0);
    const [enabling, setEnabling] = React.useState(false);
    const [enableError, setEnableError] = React.useState<string | undefined>(undefined);
    const reasonId = React.useId();
    const statusId = React.useId();
    const warningId = React.useId();

    const sessionRef = React.useRef(props.session);
    sessionRef.current = props.session;
    const onIntentRef = React.useRef(props.onIntent);
    onIntentRef.current = props.onIntent;
    const onEnableRef = React.useRef(props.onEnable);
    onEnableRef.current = props.onEnable;
    const onNoticeRef = React.useRef(props.onNotice);
    onNoticeRef.current = props.onNotice;
    const notebookUriRef = React.useRef(notebookUri);
    notebookUriRef.current = notebookUri;
    const modelIdRef = React.useRef(modelId);
    modelIdRef.current = modelId;
    const widgetRef = React.useRef(widget);
    widgetRef.current = widget;

    const sendRef = React.useRef<(intent: LiveWidgetIntent) => Promise<LiveWidgetIntentResult>>(() =>
        Promise.resolve(liveWidgetUnavailableIntentResult())
    );
    sendRef.current = (intent: LiveWidgetIntent): Promise<LiveWidgetIntentResult> => {
        const explicit = onIntentRef.current;
        if (explicit) {
            try {
                return Promise.resolve(explicit(intent));
            } catch (error) {
                return Promise.reject(error);
            }
        }
        const adapter = sessionRef.current;
        if (adapter && typeof adapter.updateLiveWidget === 'function') {
            try {
                return Promise.resolve(
                    adapter.updateLiveWidget(notebookUriRef.current, widgetRef.current.commId, modelIdRef.current, intent)
                );
            } catch (error) {
                return Promise.reject(error);
            }
        }
        return Promise.resolve(liveWidgetUnavailableIntentResult());
    };

    const controllerKey = liveWidgetIdentityKey(notebookUri, outputIdentity, modelId, widget);
    const controller = React.useMemo(
        () =>
            new LiveWidgetInteractionController({
                widget: widgetRef.current,
                enabled,
                trusted,
                sessionStatus,
                ...(pendingInput ? { pendingInput: true } : {}),
                ...(busyActivity ? { busyActivity: true } : {}),
                send: (intent) => sendRef.current(intent),
                onNotice: (message, kind) => onNoticeRef.current?.(message, kind)
            }),
        // The controller is recreated only for a new output/model/comm identity.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [controllerKey]
    );

    useIsomorphicLayoutEffect(() => {
        const unsubscribe = controller.subscribe(() => forceRender());
        return () => {
            unsubscribe();
            controller.dispose();
        };
    }, [controller]);

    useIsomorphicLayoutEffect(() => {
        controller.updateWidget(widget);
        controller.updateContext({
            enabled,
            trusted,
            sessionStatus,
            pendingInput: pendingInput === true,
            busyActivity: busyActivity === true
        });
    }, [controller, widget, enabled, trusted, sessionStatus, pendingInput, busyActivity]);

    React.useEffect(() => {
        if (enabled) {
            setEnabling(false);
            setEnableError(undefined);
        }
    }, [enabled]);

    if (props.allowLiveControl === false) {
        return passiveMirror(props, widget);
    }
    if (!trusted) {
        return (
            <section
                className="nuke-notebook-live-widget nuke-notebook-live-widget-untrusted"
                data-widget-kind={widget.kind}
                data-live-state="untrusted"
                aria-label={`Live ${widget.modelName} controls unavailable`}
            >
                <header className="nuke-notebook-live-widget-header">
                    <span className="nuke-notebook-live-widget-badge">
                        <span className="codicon codicon-shield" aria-hidden="true" />
                        Live controls · untrusted workspace
                    </span>
                </header>
                <p className="nuke-notebook-live-widget-warning">
                    Live widget controls require a trusted workspace. No controls are active.
                </p>
            </section>
        );
    }
    if (widget.modelId !== modelId) {
        return (
            <section
                className="nuke-notebook-live-widget nuke-notebook-live-widget-mismatch"
                data-widget-kind={widget.kind}
                data-live-state="mismatch"
                aria-label={`Live ${widget.modelName} state unavailable`}
            >
                <p className="nuke-notebook-live-widget-warning" role="status">
                    The saved widget does not match the live kernel model. Showing this output passively.
                </p>
                {passiveMirror(props, widget)}
            </section>
        );
    }

    if (!enabled) {
        const label = liveWidgetLabel(widget);
        const handleEnable = async (): Promise<void> => {
            if (enabling) {
                return;
            }
            setEnabling(true);
            setEnableError(undefined);
            try {
                let outcome: void | {
                    readonly ok: boolean;
                    readonly error?: { readonly message: string };
                    readonly state?: { readonly enabled: boolean };
                };
                if (onEnableRef.current) {
                    outcome = await onEnableRef.current();
                } else if (sessionRef.current && typeof sessionRef.current.setLiveWidgetsEnabled === 'function') {
                    outcome = await sessionRef.current.setLiveWidgetsEnabled(notebookUriRef.current, true);
                } else {
                    setEnableError('Live controls cannot be enabled from this view.');
                    return;
                }
                if (outcome && outcome.ok === false) {
                    const message = outcome.error?.message ?? 'Live controls could not be enabled.';
                    setEnableError(message);
                    onNoticeRef.current?.(message, 'warning');
                } else if (outcome && outcome.state && outcome.state.enabled !== true) {
                    const message = 'Live controls remain off for this session.';
                    setEnableError(message);
                    onNoticeRef.current?.(message, 'warning');
                }
            } catch (error) {
                const message = error instanceof Error && error.message ? error.message : 'Live controls could not be enabled.';
                setEnableError(message);
                onNoticeRef.current?.(message, 'warning');
            } finally {
                setEnabling(false);
            }
        };
        return (
            <section
                className="nuke-notebook-live-widget nuke-notebook-live-widget-opt-in"
                data-widget-kind={widget.kind}
                data-widget-model-id={widget.modelId}
                data-live-state="opt-in"
                data-output-id={outputIdentity.outputId}
                data-cell-handle={String(outputIdentity.cellHandle)}
                aria-label={`Live ${widget.modelName} controls are off`}
            >
                <header className="nuke-notebook-live-widget-header">
                    <span className="nuke-notebook-live-widget-badge">
                        <span className="codicon codicon-debug-disconnect" aria-hidden="true" />
                        Live widgets off
                    </span>
                    <span className="nuke-notebook-live-widget-model" aria-hidden="true">
                        {widget.modelName}
                    </span>
                    <div className="nuke-notebook-live-widget-actions">
                        {props.onCopyText && (
                            <button type="button" className="nuke-notebook-live-widget-link" onClick={props.onCopyText}>
                                Copy text
                            </button>
                        )}
                        {props.onShowInResults && (
                            <button type="button" className="nuke-notebook-live-widget-link" onClick={props.onShowInResults}>
                                Show in Results
                            </button>
                        )}
                    </div>
                </header>
                <p id={warningId} className="nuke-notebook-live-widget-warning">
                    {LIVE_WIDGET_ENABLE_WARNING}
                </p>
                <p className="nuke-notebook-live-widget-current">
                    {label}: {describeLiveWidgetValue(widget)}
                </p>
                <div className="nuke-notebook-live-widget-enable-row">
                    <button
                        type="button"
                        className="nuke-notebook-live-widget-enable"
                        onClick={() => void handleEnable()}
                        disabled={enabling}
                        aria-describedby={warningId}
                    >
                        {enabling ? 'Enabling live controls…' : 'Enable live controls'}
                    </button>
                </div>
                <p className="nuke-notebook-live-widget-status" role="status" aria-live="polite">
                    {enabling
                        ? 'Enabling live controls. Changes remain off until confirmation.'
                        : 'No live controls are active until you enable them.'}
                </p>
                {enableError && (
                    <p className="nuke-notebook-live-widget-error" role="alert">
                        {enableError}
                    </p>
                )}
            </section>
        );
    }

    const snapshot: LiveWidgetControllerSnapshot = controller.getSnapshot();
    const label = liveWidgetLabel(widget);
    const baseDisabledReason = snapshot.baseDisabledReason;
    const controlDisabledReason = snapshot.controlDisabledReason;
    const controlId = `nuke-live-widget-${outputIdentity.cellHandle}-${outputIdentity.outputId}`.replace(/[^a-zA-Z0-9_-]/g, '-');
    const pending = snapshot.pending !== undefined;
    const sliderDisabled = baseDisabledReason !== undefined;
    const otherControlDisabled = controlDisabledReason !== undefined;
    const disabledReason = controlDisabledReason;
    const describedBy = [disabledReason ? reasonId : undefined, warningId, statusId].filter(Boolean).join(' ');

    let control: React.ReactElement;
    switch (widget.kind) {
        case 'slider': {
            const rawDisplay = snapshot.displayValue;
            const display = typeof rawDisplay === 'number' ? rawDisplay : widget.value;
            const displayText = formatLiveWidgetNumber(display, widget.numericKind, widget.step);
            const pendingText = snapshot.pending ? ', pending kernel confirmation' : '';
            control = (
                <div
                    className="nuke-notebook-live-widget-control nuke-notebook-live-widget-slider"
                    data-pending={pending ? 'true' : undefined}
                >
                    <label className="nuke-notebook-live-widget-label" htmlFor={controlId}>
                        {label}
                    </label>
                    <input
                        id={controlId}
                        className="nuke-notebook-live-widget-range"
                        type="range"
                        min={widget.min}
                        max={widget.max}
                        step={widget.step}
                        value={String(display)}
                        disabled={sliderDisabled}
                        aria-label={label}
                        aria-valuetext={`${displayText}${pendingText}`}
                        aria-describedby={describedBy}
                        onPointerUp={() => {
                            controller.commitSliderDraft();
                        }}
                        onPointerCancel={() => {
                            controller.commitSliderDraft();
                        }}
                        onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                                event.preventDefault();
                                controller.commitSliderDraft();
                            }
                        }}
                        onKeyUp={(event) => {
                            if (SLIDER_KEYBOARD_COMMIT_KEYS.has(event.key)) {
                                controller.commitSliderDraft();
                            }
                        }}
                        onBlur={() => {
                            controller.commitSliderDraft();
                        }}
                        onChange={(event) => {
                            const parsed = Number(event.currentTarget.value);
                            if (Number.isFinite(parsed)) {
                                controller.setSliderDraft(parsed);
                            }
                        }}
                    />
                    <output className="nuke-notebook-live-widget-value" htmlFor={controlId} aria-live="off">
                        {displayText}
                        {snapshot.pending && <span className="nuke-notebook-live-widget-pending-tag"> · pending</span>}
                    </output>
                </div>
            );
            break;
        }
        case 'checkbox': {
            const checked = typeof snapshot.displayValue === 'boolean' ? snapshot.displayValue : widget.value;
            control = (
                <div
                    className="nuke-notebook-live-widget-control nuke-notebook-live-widget-checkbox"
                    data-pending={pending ? 'true' : undefined}
                >
                    <label className="nuke-notebook-live-widget-label nuke-notebook-live-widget-checkbox-label" htmlFor={controlId}>
                        <input
                            id={controlId}
                            type="checkbox"
                            checked={checked}
                            disabled={otherControlDisabled}
                            aria-label={label}
                            aria-describedby={describedBy}
                            onChange={(event) => controller.setCheckbox(event.currentTarget.checked)}
                        />
                        <span>{label}</span>
                    </label>
                </div>
            );
            break;
        }
        case 'dropdown': {
            const selected = typeof snapshot.displayValue === 'number' ? snapshot.displayValue : widget.selectedIndex;
            control = (
                <div
                    className="nuke-notebook-live-widget-control nuke-notebook-live-widget-dropdown"
                    data-pending={pending ? 'true' : undefined}
                >
                    <label className="nuke-notebook-live-widget-label" htmlFor={controlId}>
                        {label}
                    </label>
                    <select
                        id={controlId}
                        className="nuke-notebook-live-widget-select"
                        value={selected >= 0 ? String(selected) : ''}
                        disabled={otherControlDisabled}
                        aria-label={label}
                        aria-describedby={describedBy}
                        onChange={(event) => {
                            const index = Number.parseInt(event.currentTarget.value, 10);
                            if (Number.isInteger(index)) {
                                controller.selectDropdown(index);
                            }
                        }}
                    >
                        {selected < 0 && (
                            <option value="" disabled>
                                No selected option
                            </option>
                        )}
                        {widget.options.map((option, index) => (
                            <option key={`${index}-${option.label}`} value={String(index)}>
                                {option.label}
                            </option>
                        ))}
                    </select>
                </div>
            );
            break;
        }
        case 'button':
            control = (
                <div
                    className="nuke-notebook-live-widget-control nuke-notebook-live-widget-button"
                    data-pending={pending ? 'true' : undefined}
                >
                    <button
                        type="button"
                        id={controlId}
                        className="nuke-notebook-live-widget-control-button"
                        disabled={otherControlDisabled}
                        aria-describedby={describedBy}
                        onClick={() => controller.clickButton()}
                    >
                        {widget.description || 'Button'}
                    </button>
                </div>
            );
            break;
    }

    return (
        <section
            className={`nuke-notebook-live-widget${reducedMotion ? ' nuke-notebook-live-widget-reduced-motion' : ''}`}
            data-widget-kind={widget.kind}
            data-widget-model-id={widget.modelId}
            data-live-state="live"
            data-output-id={outputIdentity.outputId}
            data-cell-handle={String(outputIdentity.cellHandle)}
            data-session-status={sessionStatus}
            data-pending={pending ? 'true' : undefined}
            data-reduced-motion={reducedMotion ? 'true' : undefined}
            aria-label={`Live ${widget.modelName} control`}
        >
            <LiveWidgetNoticeSection widget={widget} onCopyText={props.onCopyText} onShowInResults={props.onShowInResults} />
            <p id={warningId} className="nuke-notebook-live-widget-warning">
                {LIVE_WIDGET_STALE_NOTE}
            </p>
            {disabledReason && (
                <p id={reasonId} className="nuke-notebook-live-widget-reason">
                    {disabledReason}
                </p>
            )}
            {control}
            <p
                id={statusId}
                className="nuke-notebook-live-widget-status"
                role="status"
                aria-live="polite"
                aria-atomic="true"
                data-tone={snapshot.statusTone}
            >
                {snapshot.statusMessage ?? (snapshot.awaitingConfirmation ? 'Waiting for kernel confirmation.' : '')}
            </p>
        </section>
    );
};

export default NotebookLiveWidgetView;
