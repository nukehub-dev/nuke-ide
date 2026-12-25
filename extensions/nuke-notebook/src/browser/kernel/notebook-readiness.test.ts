// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it, vi } from 'vitest';
import { classifyReadinessResponse, isNativeExecutionAvailable, subscribeNotebookReadiness } from './notebook-readiness';

describe('notebook readiness helpers', () => {
    it('classifies well-formed readiness responses', () => {
        expect(classifyReadinessResponse({ ready: true, nativeExecution: true })).toBe('enabled');
        expect(classifyReadinessResponse({ ready: true, nativeExecution: true, profile: 'native', message: 'Ready' })).toBe('enabled');
        expect(classifyReadinessResponse({ ready: false, nativeExecution: true, profile: 'native' })).toBe('helper-unavailable');
        expect(classifyReadinessResponse({ ready: false, nativeExecution: false, profile: 'legacy' })).toBe('disabled');
        expect(classifyReadinessResponse({ ready: true, nativeExecution: true, futureField: 1 })).toBe('enabled');
    });

    it('classifies malformed or contradictory readiness responses as errors', () => {
        const malformed: unknown[] = [
            null,
            undefined,
            {},
            [],
            'ready',
            42,
            true,
            { ready: true },
            { nativeExecution: true },
            { ready: 'true', nativeExecution: true },
            { ready: true, nativeExecution: 'true' },
            { ready: 1, nativeExecution: 0 },
            { ready: true, nativeExecution: false },
            { ready: false, nativeExecution: false, message: 7 },
            { ready: false, nativeExecution: false, profile: null }
        ];
        for (const response of malformed) {
            expect(classifyReadinessResponse(response), JSON.stringify(response)).toBe('error');
        }
    });

    it('reads native execution availability and exposes only a boolean gate', () => {
        expect(isNativeExecutionAvailable(undefined)).toBe(true);
        expect(isNativeExecutionAvailable({})).toBe(true);
        expect(isNativeExecutionAvailable({ isNativeExecutionEnabled: () => true })).toBe(true);
        expect(isNativeExecutionAvailable({ isNativeExecutionEnabled: () => false })).toBe(false);
        expect(
            isNativeExecutionAvailable({
                isNativeExecutionEnabled: () => {
                    throw new Error('controller disposed');
                }
            })
        ).toBe(false);
    });

    it('subscribes to readiness changes and disposes cleanly', () => {
        const unsubscribe = vi.fn();
        let listener: (() => void) | undefined;
        const source = {
            onDidChangeReadiness: vi.fn((next: () => void) => {
                listener = next;
                return { dispose: unsubscribe };
            })
        };
        const onReadinessChanged = vi.fn();
        const dispose = subscribeNotebookReadiness(source, onReadinessChanged);
        expect(source.onDidChangeReadiness).toHaveBeenCalledTimes(1);
        listener?.();
        expect(onReadinessChanged).toHaveBeenCalledTimes(1);
        dispose();
        dispose();
        expect(unsubscribe).toHaveBeenCalled();

        expect(subscribeNotebookReadiness(undefined, onReadinessChanged)).toBeInstanceOf(Function);
        expect(
            subscribeNotebookReadiness(
                {
                    onDidChangeReadiness: () => {
                        throw new Error('no event');
                    }
                },
                onReadinessChanged
            )
        ).toBeInstanceOf(Function);
    });
});
