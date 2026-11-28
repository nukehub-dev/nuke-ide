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

import { describe, it, expect, vi } from 'vitest';
import { ContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { Emitter } from '@theia/core/lib/common/event';
import { ILogger } from '@theia/core/lib/common/logger';
import { MaybePromise } from '@theia/core/lib/common/types';
import type { WorkspaceService } from '@theia/workspace/lib/browser';
import {
    NUKE_CONTEXT_MAX_BYTES,
    NUKE_CONTEXT_MAX_SELECTION,
    NukeCapabilityContext,
    NukeCapabilityContextContribution,
    NukeContextSelection
} from '../../common/nuke-capability-protocol';
import { NukeCapabilityContextServiceImpl, enforceCapabilityContextBudget } from './nuke-capability-context-service';

vi.mock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class WorkspaceService {} }));

function createLogger(): ILogger & { error: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn> } {
    return {
        error: vi.fn(),
        warn: vi.fn()
    } as unknown as ILogger & { error: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn> };
}

interface TestWorkspace {
    service: WorkspaceService;
    changed: Emitter<unknown>;
    setRoots(roots: string[]): void;
}

function createWorkspace(initialRoots: string[] = []): TestWorkspace {
    let roots = initialRoots;
    const changed = new Emitter<unknown>();
    const service = {
        tryGetRoots: () => roots.map((root) => ({ resource: { path: { toString: () => root } } })),
        onWorkspaceChanged: changed.event
    } as unknown as WorkspaceService;
    return {
        service,
        changed,
        setRoots: (next) => {
            roots = next;
        }
    };
}

interface TestContribution extends NukeCapabilityContextContribution {
    changed: Emitter<void>;
}

function createContribution(getContext: () => MaybePromise<Partial<NukeCapabilityContext>>): TestContribution {
    const changed = new Emitter<void>();
    return { getContext, onDidChangeContext: changed.event, changed };
}

function createService(
    contributions: NukeCapabilityContextContribution[],
    workspace: TestWorkspace = createWorkspace(['/workspace'])
): {
    service: NukeCapabilityContextServiceImpl;
    logger: ReturnType<typeof createLogger>;
    workspace: TestWorkspace;
} {
    const logger = createLogger();
    const provider: ContributionProvider<NukeCapabilityContextContribution> = {
        getContributions: () => contributions
    };
    const service = new NukeCapabilityContextServiceImpl(provider, workspace.service, logger);
    service.initialize();
    return { service, logger, workspace };
}

async function flushMicrotasks(): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe('NukeCapabilityContextService', () => {
    it('merges two contributions', async () => {
        const first = createContribution(() => ({ activeCadDocument: '/workspace/model.CAD' }));
        const second = createContribution(async () => ({ activeDataset: '/workspace/tallies.h5' }));
        const { service } = createService([first, second]);

        const context = await service.getContext();

        expect(context.activeCadDocument).toBe('/workspace/model.CAD');
        expect(context.activeDataset).toBe('/workspace/tallies.h5');
        expect(context.activeOpenmcProject).toBeUndefined();
    });

    it('always includes workspace roots and ignores contributed roots', async () => {
        const rogue = createContribution(() => ({ workspaceRoots: ['/somewhere/else'] }));
        const workspace = createWorkspace(['/workspace/one', '/workspace/two']);
        const { service } = createService([rogue], workspace);

        const context = await service.getContext();

        expect(context.workspaceRoots).toEqual(['/workspace/one', '/workspace/two']);
        expect(Object.isFrozen(context)).toBe(true);
        expect(Object.isFrozen(context.workspaceRoots)).toBe(true);
    });

    it('awaits async contributions and skips failing ones', async () => {
        const failing = createContribution(() => {
            throw new Error('context failed');
        });
        const asyncContribution = createContribution(async () => {
            await Promise.resolve();
            return { activeOpenmcProject: '/workspace/project.nuke-openmc' };
        });
        const { service, logger } = createService([failing, asyncContribution]);

        const context = await service.getContext();

        expect(context.activeOpenmcProject).toBe('/workspace/project.nuke-openmc');
        expect(context.workspaceRoots).toEqual(['/workspace']);
        expect(logger.error).toHaveBeenCalledTimes(1);
    });

    it('does not reject when reading workspace roots fails', async () => {
        const workspace = createWorkspace();
        workspace.service = {
            tryGetRoots: () => {
                throw new Error('workspace unavailable');
            },
            onWorkspaceChanged: new Emitter<unknown>().event
        } as unknown as WorkspaceService;
        const { service, logger } = createService([], workspace);

        const context = await service.getContext();

        expect(context.workspaceRoots).toEqual([]);
        expect(logger.error).toHaveBeenCalledTimes(1);
    });

    it('fires onDidChangeContext once for two rapid changes', async () => {
        const first = createContribution(() => ({}));
        const second = createContribution(() => ({}));
        const { service } = createService([first, second]);
        const listener = vi.fn();
        service.onDidChangeContext(listener);

        first.changed.fire();
        second.changed.fire();

        await flushMicrotasks();

        expect(listener).toHaveBeenCalledTimes(1);
    });

    it('fires onDidChangeContext when workspace roots change', async () => {
        const workspace = createWorkspace(['/workspace/one']);
        const { service } = createService([], workspace);
        const listener = vi.fn();
        service.onDidChangeContext(listener);

        workspace.setRoots(['/workspace/two']);
        workspace.changed.fire(undefined);

        await flushMicrotasks();

        expect(listener).toHaveBeenCalledTimes(1);
        await expect(service.getContext()).resolves.toMatchObject({ workspaceRoots: ['/workspace/two'] });
    });

    it('stops notifying listeners after dispose', async () => {
        const contribution = createContribution(() => ({}));
        const { service } = createService([contribution]);
        const listener = vi.fn();
        service.onDidChangeContext(listener);

        service.dispose();
        contribution.changed.fire();

        await flushMicrotasks();

        expect(listener).not.toHaveBeenCalled();
    });

    it('merges the extended UI fields and freezes their nested boxes', async () => {
        const contribution = createContribution(() => ({
            activeExtension: 'festim-studio',
            activeDocument: { kind: 'festim', path: '/workspace/case.nuke-festim', dirty: true },
            activeTab: { id: 'results', label: 'Results' },
            activePath: 'materials.1',
            selection: [{ kind: 'material', id: 1, label: 'Steel', metadata: { temperature: 573 } }],
            runState: 'failed',
            validationSummary: { errors: 2, warnings: 1, valid: false }
        }));
        const { service } = createService([contribution]);

        const context = await service.getContext();

        expect(context.activeExtension).toBe('festim-studio');
        expect(context.activeDocument).toEqual({ kind: 'festim', path: '/workspace/case.nuke-festim', dirty: true });
        expect(context.activeTab).toEqual({ id: 'results', label: 'Results' });
        expect(context.activePath).toBe('materials.1');
        expect(context.selection).toEqual([{ kind: 'material', id: 1, label: 'Steel', metadata: { temperature: 573 } }]);
        expect(context.runState).toBe('failed');
        expect(context.validationSummary).toEqual({ errors: 2, warnings: 1, valid: false });
        expect(Object.isFrozen(context.activeDocument)).toBe(true);
        expect(Object.isFrozen(context.activeTab)).toBe(true);
        expect(Object.isFrozen(context.selection)).toBe(true);
        expect(Object.isFrozen(context.selection?.[0])).toBe(true);
        expect(Object.isFrozen(context.selection?.[0].metadata)).toBe(true);
        expect(Object.isFrozen(context.validationSummary)).toBe(true);
    });

    it('keeps last-contribution-wins for one key and leaves other keys untouched', async () => {
        const first = createContribution(() => ({
            activeExtension: 'nuke-cad',
            activePath: 'features.1',
            selection: [
                { kind: 'solid', id: 1 },
                { kind: 'solid', id: 2 }
            ]
        }));
        const second = createContribution(() => ({
            activePath: 'features.2',
            selection: [{ kind: 'solid', id: 3 }]
        }));
        const { service } = createService([first, second]);

        const context = await service.getContext();

        expect(context.activeExtension).toBe('nuke-cad');
        expect(context.activePath).toBe('features.2');
        expect(context.selection).toEqual([{ kind: 'solid', id: 3 }]);
    });

    it('lets a later contribution explicitly clear a field', async () => {
        const first = createContribution(() => ({ activeCadDocument: '/workspace/model.nuke-cad' }));
        const second = createContribution(() => ({ activeCadDocument: undefined }));
        const { service } = createService([first, second]);

        const context = await service.getContext();

        expect(context.activeCadDocument).toBeUndefined();
    });

    it('bounds selection entries, metadata keys, and metadata values', async () => {
        const selection: NukeContextSelection[] = Array.from({ length: 25 }, (_, index) => ({
            kind: 'material',
            id: index + 1,
            label: `Material ${index + 1}`
        }));
        selection[0] = {
            ...selection[0],
            metadata: Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`key-${index}`, 'v'.repeat(300)]))
        };
        selection.push({ kind: '', id: 99 });
        selection.push({ kind: 'material', id: Number.NaN });
        const contribution = createContribution(() => ({ selection }));
        const { service } = createService([contribution]);

        const context = await service.getContext();

        expect(context.selection).toHaveLength(NUKE_CONTEXT_MAX_SELECTION);
        expect(context.selection?.map((entry) => entry.id)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
        expect(Object.keys(context.selection?.[0].metadata ?? {})).toHaveLength(8);
    });

    it('bounds a single selection entry metadata bag', async () => {
        const contribution = createContribution(() => ({
            selection: [
                {
                    kind: 'material',
                    id: 1,
                    metadata: Object.fromEntries(
                        Array.from({ length: 12 }, (_, index) => [`key-${index}-${'k'.repeat(80)}`, 'v'.repeat(300)])
                    )
                }
            ]
        }));
        const { service } = createService([contribution]);

        const context = await service.getContext();
        const metadata = context.selection?.[0].metadata ?? {};

        expect(Object.keys(metadata)).toHaveLength(8);
        for (const [key, value] of Object.entries(metadata)) {
            expect(key.length).toBeLessThanOrEqual(64);
            expect(String(value).length).toBeLessThanOrEqual(128);
        }
    });

    it('keeps the merged snapshot inside the byte budget by dropping selection metadata first', async () => {
        const selection: NukeContextSelection[] = Array.from({ length: 20 }, (_, index) => ({
            kind: 'material',
            id: index,
            label: 'x'.repeat(200),
            metadata: Object.fromEntries(Array.from({ length: 8 }, (_, key) => [`key-${key}`, 'y'.repeat(128)]))
        }));
        const contribution = createContribution(() => ({
            activeExtension: 'festim-studio',
            activeDocument: { kind: 'festim', path: '/workspace/case.nuke-festim' },
            activeTab: { id: 'results', label: 'Results' },
            activePath: 'materials.1',
            selection,
            runState: 'running',
            validationSummary: { errors: 0, warnings: 0, valid: true },
            activeCadDocument: '/workspace/model.nuke-cad'
        }));
        const { service } = createService([contribution]);

        const context = await service.getContext();

        expect(new TextEncoder().encode(JSON.stringify(context)).length).toBeLessThanOrEqual(NUKE_CONTEXT_MAX_BYTES);
        expect(context.activeCadDocument).toBe('/workspace/model.nuke-cad');
        expect(context.activeDocument).toEqual({ kind: 'festim', path: '/workspace/case.nuke-festim' });
        expect(context.selection?.every((entry) => entry.metadata === undefined)).toBe(true);
    });

    it('drops optional UI fields and legacy paths before capping workspace roots', async () => {
        const roots = Array.from({ length: 16 }, (_, index) => `/workspace/${'r'.repeat(500)}/${index}`);
        const selection: NukeContextSelection[] = Array.from({ length: 20 }, (_, index) => ({
            kind: 'material',
            id: index,
            label: 'x'.repeat(200),
            metadata: Object.fromEntries(Array.from({ length: 8 }, (_, key) => [`key-${key}`, 'y'.repeat(128)]))
        }));
        const bounded = enforceCapabilityContextBudget({
            workspaceRoots: roots,
            activeExtension: 'festim-studio',
            activeDocument: { kind: 'festim', path: `/${'d'.repeat(500)}`, dirty: true },
            activeTab: { id: 'results', label: 'L'.repeat(200) },
            activePath: `/${'p'.repeat(500)}`,
            selection,
            runState: 'running',
            validationSummary: { errors: 99, warnings: 99, valid: false },
            activeCadDocument: `/${'c'.repeat(500)}`
        });

        expect(new TextEncoder().encode(JSON.stringify(bounded)).length).toBeLessThanOrEqual(NUKE_CONTEXT_MAX_BYTES);
        expect(bounded.selection).toBeUndefined();
        expect(bounded.activePath).toBeUndefined();
        expect(bounded.activeDocument).toBeUndefined();
        expect(bounded.activeExtension).toBeUndefined();
        expect(bounded.activeCadDocument).toBeUndefined();
        expect(bounded.workspaceRoots).toHaveLength(8);
    });

    it('never throws on circular or non-serializable contribution values', async () => {
        const cycle: Record<string, unknown> = {};
        cycle.self = cycle;
        const contribution = createContribution(
            () =>
                ({
                    activeCadDocument: '/workspace/model.nuke-cad',
                    activeDocument: { kind: 'cad', path: '/workspace/model.nuke-cad', extra: cycle },
                    selection: [{ kind: 'material', id: 1, metadata: { self: cycle } }],
                    unknownKey: cycle
                }) as unknown as Partial<NukeCapabilityContext>
        );
        const { service } = createService([contribution]);

        const context = await service.getContext();

        expect(context.activeCadDocument).toBe('/workspace/model.nuke-cad');
        expect(context.activeDocument).toEqual({ kind: 'cad', path: '/workspace/model.nuke-cad' });
        expect(context.selection?.[0].metadata).toBeUndefined();
        expect((context as unknown as Record<string, unknown>).unknownKey).toBeUndefined();
    });

    it('skips a throwing contribution getter without losing the other fields', async () => {
        const partial = { activeDataset: '/workspace/statepoint.100.h5' };
        Object.defineProperty(partial, 'activeCadDocument', {
            enumerable: true,
            get: () => {
                throw new Error('active document unavailable');
            }
        });
        const contribution = createContribution(() => partial as Partial<NukeCapabilityContext>);
        const { service, logger } = createService([contribution]);

        const context = await service.getContext();

        expect(context.activeCadDocument).toBeUndefined();
        expect(context.activeDataset).toBe('/workspace/statepoint.100.h5');
        expect(logger.error).not.toHaveBeenCalled();
    });

    it('stops notifying a disposed listener while keeping the other listeners', async () => {
        const contribution = createContribution(() => ({}));
        const { service } = createService([contribution]);
        const disposed = vi.fn();
        const active = vi.fn();
        const subscription = service.onDidChangeContext(disposed);
        service.onDidChangeContext(active);

        subscription.dispose();
        contribution.changed.fire();
        await flushMicrotasks();

        expect(disposed).not.toHaveBeenCalled();
        expect(active).toHaveBeenCalledTimes(1);
    });
});
