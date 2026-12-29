// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import { CellExecutionUpdateType } from '@theia/notebook/lib/common';
import { ERROR_MIME, NOTEBOOK_LIMITS, NUKE_NOTEBOOK_SCHEMA_VERSION, STDERR_MIME, STDOUT_MIME } from '../common/nuke-notebook-protocol';
import type { NotebookEventPayload, NotebookServerEvent } from '../common/nuke-notebook-protocol';
import {
    NotebookOutputMapper,
    decodeBase64,
    mapCellFinishedStatus,
    normalizeOutputMime,
    sanitizeOutputItems
} from './notebook-output-mapper';

function event(payload: NotebookEventPayload, sequence = 1, extra?: Partial<NotebookServerEvent>): NotebookServerEvent {
    return {
        schema: NUKE_NOTEBOOK_SCHEMA_VERSION,
        sequence,
        sessionId: 'session-1',
        generation: 1,
        ...payload,
        ...extra
    } as NotebookServerEvent;
}

function bytes(item: { data: { buffer: Uint8Array } }): number[] {
    return Array.from(item.data.buffer);
}

describe('notebook output mapper', () => {
    it('maps a new output block to one appended CellOutput with stable outputId and metadata', () => {
        const mapper = new NotebookOutputMapper();
        const mapped = mapper.map(
            event({
                kind: 'output',
                runId: 'run-1',
                cellHandle: 3,
                append: false,
                output: {
                    outputId: 'out-1',
                    items: [
                        { mime: 'text/plain', data: 'hello', encoding: 'utf8' },
                        { mime: STDOUT_MIME, data: 'world\n', encoding: 'utf8' }
                    ],
                    metadata: { tags: ['a'] }
                }
            })
        );
        expect(mapped).toBeDefined();
        expect(mapped!.kind).toBe('updates');
        expect(mapped!.updates).toHaveLength(1);
        const update = mapped!.updates[0];
        expect(update.editType).toBe(CellExecutionUpdateType.Output);
        if (update.editType !== CellExecutionUpdateType.Output) {
            throw new Error('unexpected update');
        }
        expect(update.cellHandle).toBe(3);
        expect(update.append).toBe(true);
        expect(update.outputs).toHaveLength(1);
        expect(update.outputs[0].outputId).toBe('out-1');
        expect(update.outputs[0].metadata).toEqual({ tags: ['a'] });
        expect(update.outputs[0].outputs).toHaveLength(2);
        expect(update.outputs[0].outputs[0].mime).toBe('text/plain');
        expect(update.outputs[0].outputs[0].data.toString()).toBe('hello');
        expect(update.outputs[0].outputs[1].mime).toBe(STDOUT_MIME);
        expect(update.outputs[0].outputs[1].data.toString()).toBe('world\n');
    });

    it('coalesces append=true stream chunks into OutputItems for the same outputId', () => {
        const mapper = new NotebookOutputMapper();
        mapper.map(
            event({
                kind: 'output',
                runId: 'run-1',
                cellHandle: 1,
                append: false,
                output: { outputId: 'stream-1', items: [{ mime: STDOUT_MIME, data: 'one\n', encoding: 'utf8' }] }
            })
        );
        const mapped = mapper.map(
            event({
                kind: 'output',
                runId: 'run-1',
                cellHandle: 1,
                append: true,
                output: { outputId: 'stream-1', items: [{ mime: STDOUT_MIME, data: 'two\n', encoding: 'utf8' }] }
            })
        );
        expect(mapped!.updates).toHaveLength(1);
        const update = mapped!.updates[0];
        expect(update.editType).toBe(CellExecutionUpdateType.OutputItems);
        if (update.editType !== CellExecutionUpdateType.OutputItems) {
            throw new Error('unexpected update');
        }
        expect(update.outputId).toBe('stream-1');
        expect(update.append).toBe(true);
        expect(update.items[0].data.toString()).toBe('two\n');
        expect(update.items[0].mime).toBe(STDOUT_MIME);
    });

    it('appends a new output block when outputId differs and handles base64 image bytes', () => {
        const mapper = new NotebookOutputMapper();
        const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
        const base64 = Buffer.from(png).toString('base64');
        const mapped = mapper.map(
            event({
                kind: 'output',
                runId: 'run-1',
                cellHandle: 2,
                append: false,
                output: {
                    outputId: 'image-1',
                    items: [{ mime: 'image/png', data: base64, encoding: 'base64' }]
                }
            })
        );
        const update = mapped!.updates[0];
        if (update.editType !== CellExecutionUpdateType.Output) {
            throw new Error('unexpected update');
        }
        expect(update.outputs[0].outputId).toBe('image-1');
        expect(update.outputs[0].outputs[0].mime).toBe('image/png');
        expect(bytes(update.outputs[0].outputs[0])).toEqual(Array.from(png));
    });

    it('normalizes stream/stderr/error MIME aliases and keeps error payloads valid JSON', () => {
        expect(normalizeOutputMime('Application/VND.Jupyter.Stdout; charset=utf-8')).toEqual({ mime: STDOUT_MIME });
        expect(normalizeOutputMime('application/vnd.jupyter.stderr')).toEqual({ mime: STDERR_MIME });
        expect(normalizeOutputMime('application/vnd.jupyter.error')).toEqual({ mime: ERROR_MIME });

        const sanitized = sanitizeOutputItems([
            { mime: ERROR_MIME, data: 'plain failure', encoding: 'utf8' },
            { mime: STDERR_MIME, data: 'warn\n', encoding: 'utf8' }
        ]);
        expect(sanitized.dropped).toHaveLength(0);
        const errorItem = sanitized.items[0];
        expect(errorItem.mime).toBe(ERROR_MIME);
        const parsed = JSON.parse(errorItem.data.toString());
        expect(parsed).toEqual({ ename: 'Error', evalue: 'plain failure', traceback: ['plain failure'] });
        expect(sanitized.items[1].mime).toBe(STDERR_MIME);
        expect(sanitized.items[1].data.toString()).toBe('warn\n');
    });

    it('drops unsafe, invalid and oversized items while preserving unknown MIME inert', () => {
        const mapper = new NotebookOutputMapper({ maxItemBytes: 8 });
        const mapped = mapper.map(
            event({
                kind: 'output',
                runId: 'run-1',
                cellHandle: 4,
                append: false,
                output: {
                    outputId: 'mixed-1',
                    items: [
                        { mime: 'text/html', data: '<script>alert(1)</script>', encoding: 'utf8' },
                        { mime: 'application/javascript', data: 'alert(1)', encoding: 'utf8' },
                        { mime: 'image/svg+xml', data: '<svg onload="alert(1)"/>', encoding: 'utf8' },
                        { mime: 'text/plain', data: 'this is too long', encoding: 'utf8' },
                        { mime: 'image/png', data: 'not-base64!', encoding: 'base64' },
                        { mime: 'not a mime', data: 'x', encoding: 'utf8' },
                        { mime: 'application/vnd.example.inert+json', data: '{"a":1}', encoding: 'utf8' }
                    ]
                }
            })
        );
        expect(mapped!.dropped.map((drop) => drop.reason)).toEqual([
            'unsafeMime',
            'unsafeMime',
            'unsafeMime',
            'oversized',
            'invalid',
            'invalid'
        ]);
        const update = mapped!.updates[0];
        if (update.editType !== CellExecutionUpdateType.Output) {
            throw new Error('unexpected update');
        }
        const items = update.outputs[0].outputs;
        // Unknown MIME stays inert raw bytes, followed by a plain-text drop notice.
        expect(items).toHaveLength(2);
        expect(items[0].mime).toBe('application/vnd.example.inert+json');
        expect(items[0].data.toString()).toBe('{"a":1}');
        expect(items[1].mime).toBe('text/plain');
        expect(items[1].data.toString()).toContain('Output omitted');
        expect(items.some((item) => item.mime === 'text/html')).toBe(false);
        expect(items.some((item) => item.mime === 'application/javascript')).toBe(false);

        const direct = sanitizeOutputItems([{ mime: 'text/plain', data: 'x', encoding: 'utf8' }], { maxItemBytes: 1 });
        expect(direct.items).toHaveLength(1);
        expect(sanitizeOutputItems([{ mime: 'text/plain', data: 'xy', encoding: 'utf8' }], { maxItemBytes: 1 }).dropped[0].reason).toBe(
            'oversized'
        );
        expect(direct.byteLength).toBe(1);
    });

    it('enforces the per-cell output budget and appends a bounded notice', () => {
        const mapper = new NotebookOutputMapper({ maxCellOutputBytes: 5, maxItemBytes: 1024 });
        mapper.map(
            event({
                kind: 'output',
                runId: 'run-1',
                cellHandle: 1,
                append: false,
                output: { outputId: 'o1', items: [{ mime: 'text/plain', data: '123', encoding: 'utf8' }] }
            })
        );
        const mapped = mapper.map(
            event({
                kind: 'output',
                runId: 'run-1',
                cellHandle: 1,
                append: false,
                output: { outputId: 'o2', items: [{ mime: 'text/plain', data: '4567', encoding: 'utf8' }] }
            })
        );
        expect(mapped!.dropped[0].reason).toBe('oversized');
        const update = mapped!.updates[0];
        if (update.editType !== CellExecutionUpdateType.Output) {
            throw new Error('unexpected update');
        }
        expect(update.outputs[0].outputs[0].mime).toBe('text/plain');
        expect(update.outputs[0].outputs[0].data.toString()).toContain('Output omitted');
    });

    it('keeps the original plain fallback unique when filtering active MIME on display and update', () => {
        const mapper = new NotebookOutputMapper();
        const text = { mime: 'text/plain', data: '<IPython.lib.display.IFrame at 0x123>', encoding: 'utf8' as const };
        const html = { mime: 'text/html', data: '<iframe></iframe>', encoding: 'utf8' as const };
        const base = { runId: 'run-1', cellHandle: 1 };
        const display = mapper.map(event({ ...base, kind: 'output', append: false, output: { outputId: 'o1', items: [text, html] } }));
        const update = mapper.map(event({ ...base, kind: 'outputUpdate', outputId: 'o1', items: [html, text] }));
        for (const mapped of [display, update]) {
            expect(mapped!.dropped).toMatchObject([{ reason: 'unsafeMime' }]);
            const edit = mapped!.updates[0];
            const items =
                edit.editType === CellExecutionUpdateType.Output
                    ? edit.outputs[0].outputs
                    : edit.editType === CellExecutionUpdateType.OutputItems
                      ? edit.items
                      : [];
            expect(items.map((item) => [item.mime, item.data.toString()])).toEqual([['text/plain', text.data]]);
        }
    });

    it('maps outputUpdate to a non-appending OutputItems edit', () => {
        const mapper = new NotebookOutputMapper();
        mapper.map(
            event({
                kind: 'output',
                runId: 'run-1',
                cellHandle: 1,
                append: false,
                output: { outputId: 'o1', items: [{ mime: 'text/plain', data: 'old', encoding: 'utf8' }] }
            })
        );
        const mapped = mapper.map(
            event({
                kind: 'outputUpdate',
                runId: 'run-1',
                cellHandle: 1,
                outputId: 'o1',
                items: [{ mime: 'text/plain', data: 'new', encoding: 'utf8' }],
                metadata: { changed: true }
            })
        );
        expect(mapped!.updates).toHaveLength(1);
        const update = mapped!.updates[0];
        expect(update.editType).toBe(CellExecutionUpdateType.OutputItems);
        if (update.editType !== CellExecutionUpdateType.OutputItems) {
            throw new Error('unexpected update');
        }
        expect(update.outputId).toBe('o1');
        expect(update.append).toBe(false);
        expect(update.items[0].data.toString()).toBe('new');
    });

    it('clears cell outputs immediately and defers clear_output(wait=True) until the next output', () => {
        const mapper = new NotebookOutputMapper();
        const clear = mapper.map(event({ kind: 'outputClear', runId: 'run-1', cellHandle: 1 }));
        const clearUpdate = clear!.updates[0];
        expect(clearUpdate.editType).toBe(CellExecutionUpdateType.Output);
        if (clearUpdate.editType !== CellExecutionUpdateType.Output) {
            throw new Error('unexpected update');
        }
        expect(clearUpdate.append).toBe(false);
        expect(clearUpdate.outputs).toEqual([]);

        const waiting = mapper.map(event({ kind: 'outputClear', runId: 'run-1', cellHandle: 1, wait: true }));
        expect(waiting!.updates).toEqual([]);
        const next = mapper.map(
            event({
                kind: 'output',
                runId: 'run-1',
                cellHandle: 1,
                append: false,
                output: { outputId: 'fresh', items: [{ mime: 'text/plain', data: 'fresh', encoding: 'utf8' }] }
            })
        );
        expect(next!.updates).toHaveLength(2);
        expect(next!.updates[0]).toMatchObject({ editType: CellExecutionUpdateType.Output, append: false, outputs: [] });
        expect(next!.updates[1].editType).toBe(CellExecutionUpdateType.Output);

        // A deferred clear with no following output is dropped at cell finish.
        mapper.map(event({ kind: 'outputClear', runId: 'run-1', cellHandle: 1, wait: true }));
        const finished = mapper.map(event({ kind: 'cellFinished', runId: 'run-1', cellHandle: 1, status: 'ok' }));
        expect(finished!.kind).toBe('cellFinished');
        expect(finished!.updates).toEqual([]);
        const nextOutput = mapper.map(
            event({
                kind: 'output',
                runId: 'run-1',
                cellHandle: 1,
                append: false,
                output: { outputId: 'after', items: [{ mime: 'text/plain', data: 'after', encoding: 'utf8' }] }
            })
        );
        expect(nextOutput!.updates).toHaveLength(1);
        expect(nextOutput!.updates[0].editType).toBe(CellExecutionUpdateType.Output);
    });

    it('maps executionInput to an ExecutionState update with runStartTime on the first update only', () => {
        let now = 1000;
        const mapper = new NotebookOutputMapper({ now: () => now });
        const first = mapper.map(event({ kind: 'executionInput', runId: 'run-1', cellHandle: 2, executionCount: 5 }));
        expect(first!.updates).toHaveLength(1);
        const firstUpdate = first!.updates[0];
        expect(firstUpdate.editType).toBe(CellExecutionUpdateType.ExecutionState);
        if (firstUpdate.editType !== CellExecutionUpdateType.ExecutionState) {
            throw new Error('unexpected update');
        }
        expect(firstUpdate.executionOrder).toBe(5);
        expect(firstUpdate.runStartTime).toBe(1000);

        now = 2500;
        const second = mapper.map(event({ kind: 'executionInput', runId: 'run-1', cellHandle: 2, executionCount: 6 }));
        const secondUpdate = second!.updates[0];
        if (secondUpdate.editType !== CellExecutionUpdateType.ExecutionState) {
            throw new Error('unexpected update');
        }
        expect(secondUpdate.executionOrder).toBe(6);
        expect(secondUpdate.runStartTime).toBeUndefined();

        const otherRun = mapper.map(event({ kind: 'executionInput', runId: 'run-2', cellHandle: 2, executionCount: 7 }));
        const otherUpdate = otherRun!.updates[0];
        if (otherUpdate.editType !== CellExecutionUpdateType.ExecutionState) {
            throw new Error('unexpected update');
        }
        expect(otherUpdate.runStartTime).toBe(2500);
    });

    it('maps cellFinished status booleans and finish executionCount updates', () => {
        expect(mapCellFinishedStatus('ok')).toBe(true);
        expect(mapCellFinishedStatus('error')).toBe(false);
        expect(mapCellFinishedStatus('interrupted')).toBe(false);
        expect(mapCellFinishedStatus('failed')).toBe(false);
        expect(mapCellFinishedStatus('skipped')).toBe(false);

        const mapper = new NotebookOutputMapper({ now: () => 77 });
        const finished = mapper.map(
            event({
                kind: 'cellFinished',
                runId: 'run-1',
                cellHandle: 1,
                status: 'error',
                executionCount: 9,
                error: { code: 'kernelExited', message: 'boom', retryable: false, terminal: true }
            })
        );
        expect(finished!.kind).toBe('cellFinished');
        expect(finished!.status).toBe('error');
        expect(finished!.lastRunSuccess).toBe(false);
        expect(finished!.error?.message).toBe('boom');
        expect(finished!.updates[0]).toMatchObject({
            editType: CellExecutionUpdateType.ExecutionState,
            executionOrder: 9,
            runStartTime: 77
        });

        const okFinished = new NotebookOutputMapper().map(event({ kind: 'cellFinished', runId: 'run-1', cellHandle: 1, status: 'ok' }));
        expect(okFinished!.lastRunSuccess).toBe(true);
        expect(new NotebookOutputMapper().map(event({ kind: 'sessionStatus', status: 'ready' }))).toBeUndefined();
        expect(new NotebookOutputMapper().map(event({ kind: 'batchFinished', runId: 'run-1', status: 'ok' }))).toBeUndefined();
    });

    it('decodes strict base64 and rejects malformed input', () => {
        expect(Array.from(decodeBase64('TlVLRQ==') ?? [])).toEqual(Array.from(Buffer.from('NUKE')));
        expect(Array.from(decodeBase64('') ?? [])).toEqual([]);
        expect(decodeBase64('abc')).toBeUndefined();
        expect(decodeBase64('a===')).toBeUndefined();
        expect(decodeBase64('!!!!')).toBeUndefined();
        expect(decodeBase64('AB=C')).toBeUndefined();
        expect(NOTEBOOK_LIMITS.maxRichItemBytes).toBeGreaterThan(0);
    });
});
