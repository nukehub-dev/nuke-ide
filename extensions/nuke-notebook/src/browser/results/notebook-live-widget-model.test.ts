// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { URI } from '@theia/core/lib/common';
import { describe, expect, it, vi } from 'vitest';
import type { LiveWidgetIntent, LiveWidgetIntentResult, LiveWidgetState, SessionStatus } from '../../common/nuke-notebook-protocol';
import {
    LiveWidgetInteractionController,
    LIVE_WIDGET_ENABLE_WARNING,
    LIVE_WIDGET_STALE_NOTE,
    liveWidgetDisabledReason,
    liveWidgetIntentMatchesState,
    liveWidgetModelIdForRecord,
    liveWidgetToPassiveSummary,
    normalizeLiveSliderValue,
    resolveLiveWidgetPlacement,
    shouldRenderLiveControl
} from './notebook-live-widget-model';
import type { LiveWidgetOutputRecordLike, LiveWidgetPlacement } from './notebook-live-widget-model';
import type { PassiveWidgetSummary } from './notebook-passive-widget';

const URI_A = new URI('file:///workspace/demo.ipynb');

function slider(overrides: Partial<Extract<LiveWidgetState, { kind: 'slider' }>> = {}): Extract<LiveWidgetState, { kind: 'slider' }> {
    return {
        commId: 'comm-1',
        modelId: 'model-1',
        module: '@jupyter-widgets/controls',
        modelName: 'IntSliderModel',
        moduleVersion: '2.0.0',
        description: 'Level',
        disabled: false,
        revision: 1,
        origin: { runId: 'run-1', cellHandle: 1 },
        kind: 'slider',
        numericKind: 'integer',
        value: 4,
        min: 0,
        max: 10,
        step: 2,
        ...overrides
    };
}

function checkbox(overrides: Partial<Extract<LiveWidgetState, { kind: 'checkbox' }>> = {}): Extract<LiveWidgetState, { kind: 'checkbox' }> {
    return {
        commId: 'comm-cb',
        modelId: 'model-cb',
        module: '@jupyter-widgets/controls',
        modelName: 'CheckboxModel',
        moduleVersion: '2.0.0',
        description: 'Enable',
        disabled: false,
        revision: 1,
        origin: { runId: 'run-1', cellHandle: 1 },
        kind: 'checkbox',
        value: false,
        ...overrides
    };
}

function dropdown(overrides: Partial<Extract<LiveWidgetState, { kind: 'dropdown' }>> = {}): Extract<LiveWidgetState, { kind: 'dropdown' }> {
    return {
        commId: 'comm-dd',
        modelId: 'model-dd',
        module: '@jupyter-widgets/controls',
        modelName: 'DropdownModel',
        moduleVersion: '2.0.0',
        description: 'Material',
        disabled: false,
        revision: 1,
        origin: { runId: 'run-1', cellHandle: 1 },
        kind: 'dropdown',
        options: [
            { label: 'Water', value: 0 },
            { label: 'Concrete', value: 1 }
        ],
        value: 0,
        selectedIndex: 0,
        ...overrides
    };
}

function button(overrides: Partial<Extract<LiveWidgetState, { kind: 'button' }>> = {}): Extract<LiveWidgetState, { kind: 'button' }> {
    return {
        commId: 'comm-btn',
        modelId: 'model-btn',
        module: '@jupyter-widgets/controls',
        modelName: 'ButtonModel',
        moduleVersion: '2.0.0',
        description: 'Run callback',
        disabled: false,
        revision: 1,
        origin: { runId: 'run-1', cellHandle: 1 },
        kind: 'button',
        ...overrides
    };
}

function savedSummary(widget: LiveWidgetState): PassiveWidgetSummary {
    return liveWidgetToPassiveSummary(widget);
}

function outputRecord(
    widget: LiveWidgetState,
    overrides: Partial<LiveWidgetOutputRecordLike> & { cellHandle?: number; outputId?: string; workspaceTrusted?: boolean } = {}
): LiveWidgetOutputRecordLike {
    const cellHandle = overrides.cellHandle ?? 1;
    const outputId = overrides.outputId ?? 'out-1';
    return {
        documentKey: overrides.documentKey ?? 'doc-1',
        cellHandle,
        outputId,
        workspaceTrusted: overrides.workspaceTrusted ?? true,
        projection: overrides.projection ?? { kind: 'widget', widget: savedSummary(widget) }
    };
}

function snapshot(
    models: LiveWidgetState[],
    overrides: Partial<{
        trusted: boolean;
        status: SessionStatus;
        session: { sessionId: string; generation: number };
        supported: boolean;
        enabled: boolean;
        generation: number;
    }> = {}
) {
    return {
        trusted: overrides.trusted ?? true,
        status: overrides.status ?? 'ready',
        session: overrides.session ?? { sessionId: 'sess-1', generation: 1 },
        supported: overrides.supported ?? true,
        enabled: overrides.enabled ?? true,
        generation: overrides.generation ?? 1,
        models
    };
}

describe('live widget placement', () => {
    it('places one live control only on the first matching output in the origin cell', () => {
        const widget = slider();
        const first = outputRecord(widget, { outputId: 'out-1' });
        const duplicate = outputRecord(widget, { outputId: 'out-2' });
        const otherCell = outputRecord(widget, { cellHandle: 2, outputId: 'out-3' });
        const outputs = [first, duplicate, otherCell];
        const live = snapshot([widget]);
        expect(resolveLiveWidgetPlacement(outputs, first, live, undefined, widget.modelId)).toMatchObject({ mode: 'live', widget });
        expect(resolveLiveWidgetPlacement(outputs, duplicate, live, undefined, widget.modelId)).toMatchObject({
            mode: 'passive',
            reason: 'duplicate'
        });
        expect(resolveLiveWidgetPlacement(outputs, otherCell, live, undefined, widget.modelId)).toMatchObject({
            mode: 'passive',
            reason: 'origin-mismatch'
        });
        expect(shouldRenderLiveControl(outputs, first, live, undefined, widget.modelId)).toBe(true);
        expect(shouldRenderLiveControl(outputs, duplicate, live, undefined, widget.modelId)).toBe(false);
    });

    it('requires the originating output to remain current after clearing, replacing or redisplaying outputs', () => {
        const widget = slider();
        const record = {
            ...outputRecord(widget, { outputId: 'out-1' }),
            identity: { payloadRevision: 'rev-1' }
        };
        const live = snapshot([widget]);
        expect(resolveLiveWidgetPlacement([record], record, live, undefined, widget.modelId)).toMatchObject({ mode: 'live' });

        // Clearing the output list removes live eligibility even for the old record object.
        expect(resolveLiveWidgetPlacement([], record, live, undefined, widget.modelId)).toMatchObject({
            mode: 'passive',
            reason: 'missing-output'
        });

        // Keeping only another cell's output does not keep this cell's widget live.
        const otherCell = outputRecord(widget, { cellHandle: 2, outputId: 'out-other' });
        expect(resolveLiveWidgetPlacement([otherCell], record, live, undefined, widget.modelId)).toMatchObject({
            mode: 'passive',
            reason: 'missing-output'
        });

        // Replacing the output identity (different output id or payload revision) invalidates the old record.
        const replacedOutput = outputRecord(widget, { outputId: 'out-2' });
        expect(resolveLiveWidgetPlacement([replacedOutput], record, live, undefined, widget.modelId)).toMatchObject({
            mode: 'passive',
            reason: 'missing-output'
        });
        expect(resolveLiveWidgetPlacement([replacedOutput], replacedOutput, live, undefined, widget.modelId)).toMatchObject({
            mode: 'live'
        });
        const changedPayload = {
            ...outputRecord(widget, { outputId: 'out-1' }),
            identity: { payloadRevision: 'rev-2' }
        };
        expect(resolveLiveWidgetPlacement([changedPayload], record, live, undefined, widget.modelId)).toMatchObject({
            mode: 'passive',
            reason: 'missing-output'
        });
        expect(resolveLiveWidgetPlacement([changedPayload], changedPayload, live, undefined, widget.modelId)).toMatchObject({
            mode: 'live'
        });

        // Redisplaying a fresh current output (even with the same widget model id) becomes eligible again.
        const redisplayed = outputRecord(widget, { outputId: 'out-3' });
        expect(resolveLiveWidgetPlacement([redisplayed], record, live, undefined, widget.modelId)).toMatchObject({
            mode: 'passive',
            reason: 'missing-output'
        });
        expect(resolveLiveWidgetPlacement([redisplayed], redisplayed, live, undefined, widget.modelId)).toMatchObject({
            mode: 'live'
        });
    });

    it('shows an explicit opt-in placement before the user enables live controls', () => {
        const widget = slider();
        const record = outputRecord(widget);
        const placement = resolveLiveWidgetPlacement([record], record, snapshot([widget], { enabled: false }), undefined, widget.modelId);
        expect(placement).toMatchObject({ mode: 'opt-in', reason: 'not-enabled', widget });
        expect(shouldRenderLiveControl([record], record, snapshot([widget], { enabled: false }), undefined, widget.modelId)).toBe(true);
    });

    it('keeps controls visible but disabled while busy and returns passive for inactive statuses', () => {
        const widget = slider();
        const record = outputRecord(widget);
        const busy = resolveLiveWidgetPlacement([record], record, snapshot([widget], { status: 'busy' }), undefined, widget.modelId);
        expect(busy).toMatchObject({ mode: 'live', busy: true, disabledReason: 'Kernel is busy. Controls resume when idle.' });
        const callbackBusy = resolveLiveWidgetPlacement([record], record, { ...snapshot([widget]), busy: true }, undefined, widget.modelId);
        expect(callbackBusy).toMatchObject({ mode: 'live', busy: true, disabledReason: 'Kernel is busy. Controls resume when idle.' });
        const localBusy = resolveLiveWidgetPlacement(
            [record],
            record,
            snapshot([widget]),
            { status: 'ready', session: { sessionId: 'sess-1', generation: 1 }, activeCellHandles: [1] },
            widget.modelId
        );
        expect(localBusy).toMatchObject({ mode: 'live', busy: true });
        const pendingInput = resolveLiveWidgetPlacement(
            [record],
            record,
            snapshot([widget]),
            { status: 'ready', session: { sessionId: 'sess-1', generation: 1 }, pendingInput: { inputId: 'in-1' } },
            widget.modelId
        );
        expect(pendingInput).toMatchObject({ mode: 'live', busy: true });
        for (const status of ['starting', 'restarting', 'shuttingDown', 'failed', 'stopped'] as const) {
            expect(resolveLiveWidgetPlacement([record], record, snapshot([widget], { status }), undefined, widget.modelId)).toMatchObject({
                mode: 'passive',
                reason: 'status-inactive'
            });
        }
    });

    it('fails closed for untrusted, unsupported, mismatched, stale and mirror contexts', () => {
        const widget = slider();
        const record = outputRecord(widget);
        expect(
            resolveLiveWidgetPlacement([record], record, snapshot([widget]), undefined, widget.modelId, { allowLiveControl: false })
        ).toMatchObject({
            mode: 'passive',
            reason: 'mirror'
        });
        expect(
            resolveLiveWidgetPlacement([record], record, snapshot([widget]), undefined, widget.modelId, { context: 'results' })
        ).toMatchObject({
            mode: 'passive',
            reason: 'mirror'
        });
        expect(
            resolveLiveWidgetPlacement([record], record, snapshot([widget], { trusted: false }), undefined, widget.modelId)
        ).toMatchObject({
            mode: 'passive',
            reason: 'untrusted'
        });
        const untrustedRecord = outputRecord(widget, { workspaceTrusted: false });
        expect(resolveLiveWidgetPlacement([untrustedRecord], untrustedRecord, snapshot([widget]), undefined, widget.modelId)).toMatchObject(
            {
                mode: 'passive',
                reason: 'untrusted'
            }
        );
        expect(
            resolveLiveWidgetPlacement([record], record, snapshot([widget], { enabled: false }), undefined, 'other-model')
        ).toMatchObject({
            mode: 'passive',
            reason: 'model-mismatch'
        });
        expect(resolveLiveWidgetPlacement([record], record, snapshot([]), undefined, widget.modelId)).toMatchObject({
            mode: 'passive',
            reason: 'not-live'
        });
        expect(
            resolveLiveWidgetPlacement([record], record, snapshot([widget], { generation: 2 }), undefined, widget.modelId)
        ).toMatchObject({
            mode: 'passive',
            reason: 'generation-mismatch'
        });
        expect(
            resolveLiveWidgetPlacement(
                [record],
                record,
                snapshot([widget]),
                { status: 'ready', session: { sessionId: 'sess-1', generation: 2 } },
                widget.modelId
            )
        ).toMatchObject({ mode: 'passive', reason: 'generation-mismatch' });
        expect(resolveLiveWidgetPlacement([record], record, undefined, undefined, widget.modelId)).toMatchObject({
            mode: 'passive',
            reason: 'not-live'
        });
        const checkboxRecord = outputRecord(checkbox({ modelId: widget.modelId, commId: widget.commId }));
        expect(resolveLiveWidgetPlacement([checkboxRecord], checkboxRecord, snapshot([widget]), undefined, widget.modelId)).toMatchObject({
            mode: 'passive',
            reason: 'kind-mismatch'
        });
    });
});

describe('passive mirror conversion and disabled reasons', () => {
    it('converts every live control to a bounded passive summary', () => {
        const float = slider({
            modelName: 'FloatSliderModel',
            numericKind: 'float',
            value: 0.5,
            min: 0,
            max: 1,
            step: 0.1,
            description: 'Threshold'
        });
        expect(liveWidgetToPassiveSummary(float)).toMatchObject({
            modelId: 'model-1',
            modelName: 'FloatSliderModel',
            kind: 'slider',
            numericKind: 'float',
            value: 0.5,
            min: 0,
            max: 1,
            step: 0.1,
            valueOutOfRange: false
        });
        expect(liveWidgetToPassiveSummary(checkbox({ value: true }))).toMatchObject({ kind: 'checkbox', value: true });
        expect(liveWidgetToPassiveSummary(dropdown({ selectedIndex: 1, value: 1 }))).toMatchObject({
            kind: 'dropdown',
            selectedIndex: 1,
            value: 1,
            options: [
                { label: 'Water', value: 0 },
                { label: 'Concrete', value: 1 }
            ]
        });
        expect(liveWidgetToPassiveSummary(button())).toMatchObject({ kind: 'button', description: 'Run callback' });
    });

    it('maps session/widget state to explicit disable reasons', () => {
        const widget = slider();
        expect(liveWidgetDisabledReason(widget, { status: 'ready', trusted: true, enabled: true })).toBeUndefined();
        expect(liveWidgetDisabledReason(widget, { status: 'ready', trusted: false, enabled: true })).toContain('trusted workspace');
        expect(liveWidgetDisabledReason(widget, { status: 'ready', trusted: true, enabled: false })).toContain('off for this session');
        expect(liveWidgetDisabledReason({ disabled: true }, { status: 'ready', trusted: true, enabled: true })).toBe(
            'This widget is disabled by the notebook author.'
        );
        expect(liveWidgetDisabledReason(widget, { status: 'busy', trusted: true, enabled: true })).toBe(
            'Kernel is busy. Controls resume when idle.'
        );
        expect(liveWidgetDisabledReason(widget, { status: 'shuttingDown', trusted: true, enabled: true })).toBe('Kernel is shutting down.');
        expect(liveWidgetDisabledReason(widget, { status: 'ready', trusted: true, enabled: true, pendingInput: true })).toContain(
            'waiting for input'
        );
        expect(liveWidgetDisabledReason(widget, { status: 'ready', trusted: true, enabled: true, busyActivity: true })).toContain('busy');
    });

    it('normalizes slider values to bounds and the step grid', () => {
        expect(normalizeLiveSliderValue(slider(), 3.4)).toBe(4);
        expect(normalizeLiveSliderValue(slider(), 99)).toBe(10);
        expect(normalizeLiveSliderValue(slider(), -5)).toBe(0);
        expect(normalizeLiveSliderValue(slider(), Number.NaN)).toBeUndefined();
        const float = slider({ modelName: 'FloatSliderModel', numericKind: 'float', value: 0, min: 0, max: 1, step: 0.1 });
        expect(normalizeLiveSliderValue(float, 0.30000000000000004)).toBe(0.3);
        expect(normalizeLiveSliderValue(float, 0.55)).toBe(0.6);
    });
});

interface FakeClock {
    readonly now: () => number;
    readonly schedule: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
    readonly cancelSchedule: (handle: ReturnType<typeof setTimeout>) => void;
    advance(ms: number): void;
}

function createClock(): FakeClock {
    let time = 0;
    let nextId = 1;
    const timers = new Map<number, { at: number; callback: () => void }>();
    const schedule = (callback: () => void, delayMs: number): ReturnType<typeof setTimeout> => {
        const id = nextId++;
        timers.set(id, { at: time + Math.max(0, delayMs), callback });
        return id as unknown as ReturnType<typeof setTimeout>;
    };
    const cancelSchedule = (handle: ReturnType<typeof setTimeout>): void => {
        timers.delete(handle as unknown as number);
    };
    return {
        now: () => time,
        schedule,
        cancelSchedule,
        advance(ms: number): void {
            const target = time + ms;
            for (;;) {
                let nextEntry: [number, { at: number; callback: () => void }] | undefined;
                for (const entry of timers.entries()) {
                    if (entry[1].at <= target && (!nextEntry || entry[1].at < nextEntry[1].at)) {
                        nextEntry = entry;
                    }
                }
                if (!nextEntry) {
                    break;
                }
                const [id, timer] = nextEntry;
                timers.delete(id);
                time = timer.at;
                timer.callback();
            }
            time = target;
        }
    };
}

function successResult(intent: LiveWidgetIntent, sequence = 1): LiveWidgetIntentResult {
    void intent;
    return {
        schemaVersion: 1,
        ok: true,
        generation: 1,
        sequence,
        applied: true
    };
}

function failureResult(message: string, sequence = 1): LiveWidgetIntentResult {
    return {
        schemaVersion: 1,
        ok: false,
        generation: 1,
        sequence,
        applied: false,
        error: { code: 'unsupported', message, retryable: false, terminal: false }
    };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function createController(
    widget: LiveWidgetState,
    options: {
        enabled?: boolean;
        trusted?: boolean;
        status?: SessionStatus;
        send?: (intent: LiveWidgetIntent) => Promise<LiveWidgetIntentResult>;
        clock?: FakeClock;
        onNotice?: (message: string, kind: 'info' | 'warning') => void;
    } = {}
) {
    const clock = options.clock ?? createClock();
    const send = vi.fn(options.send ?? (async (intent: LiveWidgetIntent) => successResult(intent)));
    const onNotice = options.onNotice ?? vi.fn();
    const controller = new LiveWidgetInteractionController({
        widget,
        enabled: options.enabled ?? true,
        trusted: options.trusted ?? true,
        sessionStatus: options.status ?? 'ready',
        send,
        minSendIntervalMs: 100,
        now: clock.now,
        schedule: clock.schedule,
        cancelSchedule: clock.cancelSchedule,
        onNotice
    });
    return { controller, clock, send, onNotice };
}

describe('live widget interaction controller', () => {
    it('sends nothing before opt-in, trust, or while the kernel is busy', () => {
        const widget = checkbox();
        const disabled = createController(widget, { enabled: false });
        expect(disabled.controller.getSnapshot().baseDisabledReason).toContain('off for this session');
        expect(disabled.controller.setCheckbox(true)).toBe(false);
        expect(disabled.send).not.toHaveBeenCalled();

        const untrusted = createController(widget, { trusted: false });
        expect(untrusted.controller.setCheckbox(true)).toBe(false);
        expect(untrusted.send).not.toHaveBeenCalled();

        const busy = createController(widget, { status: 'busy' });
        expect(busy.controller.getSnapshot().baseDisabledReason).toBe('Kernel is busy. Controls resume when idle.');
        expect(busy.controller.setCheckbox(true)).toBe(false);
        expect(busy.send).not.toHaveBeenCalled();
        busy.controller.updateContext({ sessionStatus: 'ready' });
        expect(busy.controller.setCheckbox(true)).toBe(true);
        expect(busy.send).toHaveBeenCalledTimes(1);
    });

    it('commits sliders only on explicit commit, coalesces pending positions and rate-limits sends', async () => {
        const widget = slider();
        const pending: Array<ReturnType<typeof deferred<LiveWidgetIntentResult>>> = [];
        const { controller, send, clock } = createController(widget, {
            send: () => {
                const next = deferred<LiveWidgetIntentResult>();
                pending.push(next);
                return next.promise;
            }
        });
        expect(controller.setSliderDraft(5)).toBe(true);
        expect(send).not.toHaveBeenCalled();
        expect(controller.getSnapshot().displayValue).toBe(6);
        expect(controller.commitSliderDraft()).toBe(true);
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0]).toEqual({ kind: 'set-number', value: 6 });
        expect(controller.commitSliderDraft()).toBe(false);
        expect(send).toHaveBeenCalledTimes(1);
        // Commit a second position while the first request is awaiting confirmation.
        expect(controller.setSliderDraft(8)).toBe(true);
        expect(controller.commitSliderDraft()).toBe(true);
        expect(send).toHaveBeenCalledTimes(1);
        expect(controller.getSnapshot().displayValue).toBe(8);
        pending[0].resolve(successResult({ kind: 'set-number', value: 6 }, 1));
        await Promise.resolve();
        expect(controller.getSnapshot().awaitingConfirmation).toBe(true);
        expect(controller.getSnapshot().displayValue).toBe(8);
        controller.updateWidget(slider({ value: 6, revision: 2 }));
        expect(controller.getSnapshot().pending?.phase).toBe('scheduled');
        expect(controller.getSnapshot().displayValue).toBe(8);
        // Coalesce further slider commits before the 100 ms window opens.
        expect(controller.setSliderDraft(10)).toBe(true);
        expect(controller.commitSliderDraft()).toBe(true);
        expect(send).toHaveBeenCalledTimes(1);
        clock.advance(99);
        expect(send).toHaveBeenCalledTimes(1);
        clock.advance(1);
        expect(send).toHaveBeenCalledTimes(2);
        expect(send.mock.calls[1][0]).toEqual({ kind: 'set-number', value: 10 });
        pending[1].resolve(successResult({ kind: 'set-number', value: 10 }, 2));
        await Promise.resolve();
        controller.updateWidget(slider({ value: 10, revision: 3 }));
        const confirmed = controller.getSnapshot();
        expect(confirmed.pending).toBeUndefined();
        expect(confirmed.displayValue).toBe(10);
        expect(confirmed.statusMessage).toContain('Level set to');
    });

    it('reverts to the confirmed state on backend failure without auto-retrying', async () => {
        const widget = slider();
        const { controller, send, clock, onNotice } = createController(widget, {
            send: async () => failureResult('Kernel rejected the update.')
        });
        controller.setSliderDraft(8);
        expect(controller.commitSliderDraft()).toBe(true);
        await Promise.resolve();
        await Promise.resolve();
        expect(send).toHaveBeenCalledTimes(1);
        const failed = controller.getSnapshot();
        expect(failed.pending).toBeUndefined();
        expect(failed.displayValue).toBe(4);
        expect(failed.statusTone).toBe('error');
        expect(failed.statusMessage).toContain('Kernel rejected the update.');
        expect(failed.statusMessage).toContain('Reverted to');
        expect(onNotice).toHaveBeenCalledWith(expect.stringContaining('Kernel rejected the update.'), 'warning');
        clock.advance(5000);
        expect(send).toHaveBeenCalledTimes(1);
    });

    it('drops pending and queued slider positions when the server corrects state', async () => {
        const widget = slider();
        const deferredSend = deferred<LiveWidgetIntentResult>();
        const { controller, send, clock, onNotice } = createController(widget, {
            send: () => deferredSend.promise
        });
        controller.setSliderDraft(8);
        controller.commitSliderDraft();
        deferredSend.resolve(successResult({ kind: 'set-number', value: 8 }));
        await Promise.resolve();
        await Promise.resolve();
        expect(controller.getSnapshot().awaitingConfirmation).toBe(true);
        controller.setSliderDraft(10);
        controller.commitSliderDraft();
        controller.updateWidget(slider({ value: 2, revision: 2 }));
        const corrected = controller.getSnapshot();
        expect(corrected.pending).toBeUndefined();
        expect(corrected.displayValue).toBe(2);
        expect(corrected.statusTone).toBe('warning');
        expect(corrected.statusMessage).toContain('Pending change was dropped');
        expect(onNotice).toHaveBeenCalledWith(expect.stringContaining('Pending change was dropped'), 'warning');
        clock.advance(500);
        expect(send).toHaveBeenCalledTimes(1);
    });

    it('sends checkbox and dropdown changes immediately and blocks duplicates while pending', async () => {
        const box = checkbox();
        const first = deferred<LiveWidgetIntentResult>();
        const boxController = createController(box, { send: () => first.promise }).controller;
        expect(boxController.setCheckbox(true)).toBe(true);
        expect(boxController.getSnapshot().displayValue).toBe(true);
        expect(boxController.getSnapshot().controlDisabledReason).toContain('Waiting for the kernel');
        expect(boxController.setCheckbox(false)).toBe(false);
        first.resolve(successResult({ kind: 'set-boolean', value: true }));
        await Promise.resolve();
        await Promise.resolve();
        expect(boxController.getSnapshot().awaitingConfirmation).toBe(true);
        boxController.updateWidget(checkbox({ value: true, revision: 2 }));
        expect(boxController.getSnapshot().pending).toBeUndefined();
        expect(boxController.getSnapshot().displayValue).toBe(true);
        expect(boxController.setCheckbox(false)).toBe(true);

        const choice = dropdown();
        const dropdownSend = vi.fn(async (intent: LiveWidgetIntent) => successResult(intent));
        const dropdownController = createController(choice, { send: dropdownSend }).controller;
        expect(dropdownController.selectDropdown(1)).toBe(true);
        expect(dropdownSend).toHaveBeenCalledWith({ kind: 'select-option', index: 1 });
        expect(dropdownController.getSnapshot().displayValue).toBe(1);
        expect(dropdownController.selectDropdown(0)).toBe(false);
        dropdownController.updateWidget(dropdown({ selectedIndex: 1, value: 1, revision: 2 }));
        expect(dropdownController.selectDropdown(1)).toBe(false);
        expect(dropdownSend).toHaveBeenCalledTimes(1);
    });

    it('sends one button click per explicit activation and never replays it on state or re-render', async () => {
        const widget = button();
        const first = deferred<LiveWidgetIntentResult>();
        const { controller, send, clock } = createController(widget, {
            send: () => first.promise
        });
        expect(controller.clickButton()).toBe(true);
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0]).toEqual({ kind: 'click' });
        expect(controller.clickButton()).toBe(false);
        // A kernel state update while clicking must not issue another click.
        controller.updateWidget(button({ revision: 2, disabled: true }));
        controller.updateWidget(button({ revision: 3 }));
        expect(send).toHaveBeenCalledTimes(1);
        first.resolve(successResult({ kind: 'click' }));
        await Promise.resolve();
        await Promise.resolve();
        expect(controller.getSnapshot().pending).toBeUndefined();
        expect(controller.getSnapshot().statusMessage).toContain('clicked');
        clock.advance(500);
        expect(send).toHaveBeenCalledTimes(1);
        expect(controller.clickButton()).toBe(true);
        expect(send).toHaveBeenCalledTimes(2);
    });

    it('does not auto-retry a failed button click; a new activation sends once more', async () => {
        const widget = button();
        const { controller, send, clock } = createController(widget, {
            send: async () => failureResult('Button callback failed to dispatch.')
        });
        expect(controller.clickButton()).toBe(true);
        await Promise.resolve();
        await Promise.resolve();
        expect(controller.getSnapshot().pending).toBeUndefined();
        expect(controller.getSnapshot().statusTone).toBe('error');
        clock.advance(1000);
        expect(send).toHaveBeenCalledTimes(1);
        expect(controller.clickButton()).toBe(true);
        expect(send).toHaveBeenCalledTimes(2);
    });

    it('defers scheduled slider sends while busy and flushes when idle', async () => {
        const widget = slider();
        const requests: Array<ReturnType<typeof deferred<LiveWidgetIntentResult>>> = [];
        const { controller, send, clock } = createController(widget, {
            send: () => {
                const next = deferred<LiveWidgetIntentResult>();
                requests.push(next);
                return next.promise;
            }
        });
        controller.setSliderDraft(6);
        controller.commitSliderDraft();
        requests[0].resolve(successResult({ kind: 'set-number', value: 6 }));
        await Promise.resolve();
        await Promise.resolve();
        controller.updateWidget(slider({ value: 6, revision: 2 }));
        controller.setSliderDraft(8);
        controller.commitSliderDraft();
        expect(controller.getSnapshot().pending?.phase).toBe('scheduled');
        controller.updateContext({ sessionStatus: 'busy' });
        clock.advance(500);
        expect(send).toHaveBeenCalledTimes(1);
        expect(controller.getSnapshot().displayValue).toBe(8);
        controller.updateContext({ sessionStatus: 'ready' });
        expect(send).toHaveBeenCalledTimes(2);
        expect(send.mock.calls[1][0]).toEqual({ kind: 'set-number', value: 8 });
    });

    it('cancels pending changes when the session leaves its live status', async () => {
        const widget = dropdown();
        const deferredSend = deferred<LiveWidgetIntentResult>();
        const { controller, clock, send } = createController(widget, { send: () => deferredSend.promise });
        controller.selectDropdown(1);
        controller.updateContext({ sessionStatus: 'stopped' });
        expect(controller.getSnapshot().pending).toBeUndefined();
        expect(controller.getSnapshot().displayValue).toBe(0);
        deferredSend.resolve(successResult({ kind: 'select-option', index: 1 }));
        await Promise.resolve();
        await Promise.resolve();
        clock.advance(500);
        expect(controller.getSnapshot().displayValue).toBe(0);
        expect(send).toHaveBeenCalledTimes(1);
    });

    it('matches intent values and ignores stale revisions', () => {
        const widget = slider();
        expect(liveWidgetIntentMatchesState(widget, { kind: 'set-number', value: 4 }, widget)).toBe(true);
        expect(liveWidgetIntentMatchesState(widget, { kind: 'set-number', value: 6 }, widget)).toBe(false);
        const { controller } = createController(widget);
        controller.updateWidget(slider({ value: 8, revision: 2 }));
        expect((controller.getSnapshot().widget as Extract<LiveWidgetState, { kind: 'slider' }>).value).toBe(8);
        controller.updateWidget(slider({ value: 2, revision: 1 }));
        expect((controller.getSnapshot().widget as Extract<LiveWidgetState, { kind: 'slider' }>).value).toBe(8);
    });

    it('exports the shared notice strings used by the view', () => {
        expect(LIVE_WIDGET_ENABLE_WARNING).toContain('arbitrary Python callbacks');
        expect(LIVE_WIDGET_STALE_NOTE).toContain('make variable/result snapshots stale');
        expect(URI_A.toString()).toContain('demo.ipynb');
        const placements: LiveWidgetPlacement[] = [
            resolveLiveWidgetPlacement(
                [],
                { documentKey: 'd', cellHandle: 1, outputId: 'o', workspaceTrusted: true, projection: { kind: 'text' } },
                undefined,
                undefined
            )
        ];
        expect(placements[0]).toEqual({ mode: 'passive', reason: 'unsupported-projection' });
    });

    it('recognizes freshly executed widget-view outputs without saved metadata state', () => {
        const widget = slider();
        const rawRecord: LiveWidgetOutputRecordLike = {
            documentKey: 'doc-1',
            cellHandle: 1,
            outputId: 'out-live',
            workspaceTrusted: true,
            projection: { kind: 'placeholder' },
            items: [
                {
                    mime: 'application/vnd.jupyter.widget-view+json',
                    data: JSON.stringify({ version_major: 2, version_minor: 0, model_id: widget.modelId }),
                    encoding: 'utf8'
                }
            ]
        };
        const live = snapshot([widget]);
        expect(resolveLiveWidgetPlacement([rawRecord], rawRecord, live, undefined)).toMatchObject({ mode: 'live', widget });
        expect(resolveLiveWidgetPlacement([rawRecord], rawRecord, live, undefined, 'other-model')).toMatchObject({
            mode: 'passive',
            reason: 'model-mismatch'
        });
        expect(liveWidgetModelIdForRecord(rawRecord)).toBe(widget.modelId);
    });
});
