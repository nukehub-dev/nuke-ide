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
 * Notebook readiness probes for Core's environment pickers.
 *
 * Readiness is advisory: probes only call Core's target-scoped readiness RPC
 * (never kernels), coalesce/cache exact target revisions, bound concurrency
 * and timeouts, and ignore stale or mismatched async results.
 *
 * @module nuke-core/browser
 */

import { inject, injectable } from '@theia/core/shared/inversify';
import type { NukeEnvironment, PackageDependency } from '../../common/nuke-core-protocol';
import type {
    NotebookReadiness,
    NotebookReadinessRequest,
    PythonTargetListResult,
    PythonTargetRef
} from '../../common/python-target-protocol';
import { NukeCoreService } from './nuke-core-service';
import {
    environmentPickerKey,
    formatNotebookReadinessDisplay,
    isReadinessForTarget,
    matchEnvironmentTargets,
    unavailableNotebookReadiness,
    type NotebookReadinessDisplay
} from './environment-picker-model';

/** How long an environment picker waits for initial probe results before opening. */
export const NOTEBOOK_READINESS_PICKER_WAIT_MS = 1500;

/** Maximum duration of one readiness RPC wait before falling back to unavailable. */
export const NOTEBOOK_READINESS_PROBE_TIMEOUT_MS = 10_000;

/** How long a completed exact-revision readiness result is reused. */
export const NOTEBOOK_READINESS_CACHE_TTL_MS = 30_000;

/** Maximum concurrently active readiness probes started by pickers. */
export const NOTEBOOK_READINESS_MAX_CONCURRENT_PROBES = 2;

/**
 * Notebook runtime requirements used for advisory picker readiness checks.
 * Mirrors nuke-notebook's runtime package group and Core's canonical package
 * registry install specs; kept browser-local so Core does not depend on the
 * optional notebook extension.
 */
const NOTEBOOK_RUNTIME_PACKAGES: ReadonlyArray<PackageDependency> = [
    {
        name: 'ipykernel',
        required: true,
        condaSpec: 'ipykernel',
        pipSpec: 'ipykernel>=6.29,<8',
        minVersion: '6.29',
        maxVersion: '8'
    },
    {
        name: 'jupyter_client',
        required: true,
        condaSpec: 'jupyter_client',
        pipSpec: 'jupyter-client>=8,<9',
        minVersion: '8',
        maxVersion: '9'
    },
    {
        name: 'ipython',
        required: false,
        condaSpec: 'ipython<9',
        minVersion: '8',
        maxVersion: '9'
    }
];

/** Notebook runtime requirements used for advisory picker readiness checks. */
export function getNotebookRuntimePackages(): PackageDependency[] {
    return NOTEBOOK_RUNTIME_PACKAGES.map((entry) => ({ ...entry }));
}

/** Minimal Core surface needed by the readiness coordinator. */
export interface NotebookReadinessProvider {
    listPythonTargets(options?: { searchWorkspace?: boolean }): Promise<PythonTargetListResult>;
    probeNotebookReadiness(request: NotebookReadinessRequest): Promise<NotebookReadiness>;
}

/** Tuning knobs for {@link NotebookReadinessCoordinator}. */
export interface NotebookReadinessCoordinatorOptions {
    pickerWaitMs?: number;
    probeTimeoutMs?: number;
    cacheTtlMs?: number;
    maxConcurrentProbes?: number;
    now?: () => number;
}

/** Options for building one picker's readiness display map. */
export interface GetPickerReadinessOptions {
    refresh?: boolean;
    waitMs?: number;
}

interface ProbeQueueEntry {
    key: string;
    target: PythonTargetRef;
    generation: number;
    resolve: (readiness: NotebookReadiness) => void;
}

interface ProbeOutcome {
    readiness: NotebookReadiness;
    cacheable: boolean;
}

interface CachedReadiness {
    readiness: NotebookReadiness;
    expiresAt: number;
}

/** Stable cache key for one exact target revision. */
export function notebookReadinessCacheKey(target: Pick<PythonTargetRef, 'id' | 'revision'>): string {
    return `${target.id}\u0000${target.revision}`;
}

function waitAtMost(promise: Promise<unknown>, waitMs: number): Promise<void> {
    return new Promise((resolve) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = () => {
            if (!settled) {
                settled = true;
                if (timer !== undefined) {
                    clearTimeout(timer);
                }
                resolve();
            }
        };
        timer = setTimeout(finish, Math.max(0, waitMs));
        promise.then(finish, finish);
    });
}

function withTimeoutValue<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
    return new Promise((resolve) => {
        let settled = false;
        const timer = setTimeout(
            () => {
                if (!settled) {
                    settled = true;
                    resolve(undefined);
                }
            },
            Math.max(0, timeoutMs)
        );
        promise.then(
            (value) => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    resolve(value);
                }
            },
            () => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    resolve(undefined);
                }
            }
        );
    });
}

/**
 * Coalesce, cache, and bound advisory notebook readiness probes for picker rows.
 * Kept independent of DI so exact-revision stale-result handling is unit-testable.
 */
export class NotebookReadinessCoordinator {
    protected readonly pickerWaitMs: number;
    protected readonly probeTimeoutMs: number;
    protected readonly cacheTtlMs: number;
    protected readonly maxConcurrentProbes: number;
    protected readonly now: () => number;
    protected readonly results = new Map<string, CachedReadiness>();
    protected readonly inflight = new Map<string, Promise<NotebookReadiness>>();
    protected readonly queue: ProbeQueueEntry[] = [];
    protected readonly latestRevisions = new Map<string, string | null>();
    protected activeProbes = 0;
    protected generation = 0;

    constructor(
        protected readonly provider: NotebookReadinessProvider,
        options: NotebookReadinessCoordinatorOptions = {}
    ) {
        this.pickerWaitMs = options.pickerWaitMs ?? NOTEBOOK_READINESS_PICKER_WAIT_MS;
        this.probeTimeoutMs = options.probeTimeoutMs ?? NOTEBOOK_READINESS_PROBE_TIMEOUT_MS;
        this.cacheTtlMs = options.cacheTtlMs ?? NOTEBOOK_READINESS_CACHE_TTL_MS;
        this.maxConcurrentProbes = Math.max(1, options.maxConcurrentProbes ?? NOTEBOOK_READINESS_MAX_CONCURRENT_PROBES);
        this.now = options.now ?? (() => Date.now());
    }

    /**
     * Build a readiness display lookup keyed by environment picker key. Waits at
     * most `waitMs`; unresolved rows remain Checking while probes finish and
     * populate the cache for later opens.
     */
    async getPickerReadiness(
        environments: NukeEnvironment[],
        options: GetPickerReadinessOptions = {}
    ): Promise<Map<string, NotebookReadinessDisplay>> {
        if (options.refresh) {
            this.invalidate();
        }
        const displays = new Map<string, NotebookReadinessDisplay>();
        if (!Array.isArray(environments) || environments.length === 0) {
            return displays;
        }
        const waitMs = options.waitMs ?? this.pickerWaitMs;

        const run = (async () => {
            let listed: PythonTargetListResult | undefined;
            try {
                listed = await withTimeoutValue(this.provider.listPythonTargets({ searchWorkspace: true }), this.probeTimeoutMs);
            } catch {
                listed = undefined;
            }
            if (!listed) {
                return;
            }
            const targets = Array.isArray(listed.targets) ? listed.targets : [];
            this.recordTargetRevisions(targets);
            const matched = matchEnvironmentTargets(environments, targets);
            if (matched.size === 0) {
                return;
            }

            const waits: Promise<void>[] = [];
            for (const environment of environments) {
                const envKey = environmentPickerKey(environment);
                const target = matched.get(envKey);
                if (!target) {
                    continue;
                }
                if (!displays.has(envKey)) {
                    displays.set(envKey, formatNotebookReadinessDisplay(undefined));
                }
                const cached = this.getCachedReadiness(target);
                if (cached) {
                    displays.set(envKey, formatNotebookReadinessDisplay(cached));
                    continue;
                }
                const probe = this.probeTarget(target);
                waits.push(
                    probe
                        .then((result) => {
                            if (isReadinessForTarget(result, target)) {
                                displays.set(envKey, formatNotebookReadinessDisplay(result));
                            }
                        })
                        .catch(() => {
                            displays.set(
                                envKey,
                                formatNotebookReadinessDisplay(unavailableNotebookReadiness(target, 'Notebook readiness check failed.'))
                            );
                        })
                );
            }
            if (waits.length > 0) {
                await Promise.all(waits);
            }
        })().catch(() => undefined);

        await waitAtMost(run, waitMs);
        return new Map(displays);
    }

    /** Probe one exact target revision with coalescing, caching, and timeout fallback. */
    async getTargetReadiness(target: PythonTargetRef, options: { refresh?: boolean } = {}): Promise<NotebookReadiness> {
        if (options.refresh) {
            this.invalidate();
        }
        return this.probeTarget(target);
    }

    /** Drop cached results, clear pending joins, and supersede in-flight probes. */
    invalidate(): void {
        this.generation += 1;
        this.results.clear();
        this.inflight.clear();
    }

    protected probeTarget(target: PythonTargetRef): Promise<NotebookReadiness> {
        const key = notebookReadinessCacheKey(target);
        const cached = this.getCachedReadiness(target);
        if (cached) {
            return Promise.resolve(cached);
        }
        if (!this.isCurrentTargetRevision(target)) {
            return Promise.resolve(unavailableNotebookReadiness(target, 'Python target changed since it was listed.'));
        }
        const existing = this.inflight.get(key);
        if (existing) {
            return existing;
        }

        const generation = this.generation;
        const promise = new Promise<NotebookReadiness>((resolve) => {
            this.queue.push({ key, target, generation, resolve });
            this.pumpQueue();
        });
        this.inflight.set(key, promise);
        void promise.then(() => {
            if (this.inflight.get(key) === promise) {
                this.inflight.delete(key);
            }
        });
        return promise;
    }

    protected pumpQueue(): void {
        while (this.activeProbes < this.maxConcurrentProbes && this.queue.length > 0) {
            const entry = this.queue.shift();
            if (!entry) {
                return;
            }
            this.activeProbes += 1;
            void this.runQueuedProbe(entry);
        }
    }

    protected async runQueuedProbe(entry: ProbeQueueEntry): Promise<void> {
        try {
            if (entry.generation !== this.generation || !this.isCurrentTargetRevision(entry.target)) {
                entry.resolve(unavailableNotebookReadiness(entry.target, 'Notebook readiness check was superseded.'));
                return;
            }
            const outcome = await this.executeProbe(entry.target);
            if (
                outcome.cacheable &&
                entry.generation === this.generation &&
                this.isCurrentTargetRevision(entry.target) &&
                isReadinessForTarget(outcome.readiness, entry.target)
            ) {
                this.results.set(entry.key, {
                    readiness: outcome.readiness,
                    expiresAt: this.now() + this.cacheTtlMs
                });
            }
            entry.resolve(outcome.readiness);
        } catch {
            entry.resolve(unavailableNotebookReadiness(entry.target, 'Notebook readiness check failed.'));
        } finally {
            this.activeProbes -= 1;
            this.pumpQueue();
        }
    }

    protected async executeProbe(target: PythonTargetRef): Promise<ProbeOutcome> {
        const request: NotebookReadinessRequest = {
            targetId: target.id,
            revision: target.revision,
            packages: getNotebookRuntimePackages()
        };
        const rpc = (async (): Promise<ProbeOutcome> => {
            try {
                const readiness = await this.provider.probeNotebookReadiness(request);
                if (!readiness || typeof readiness !== 'object') {
                    return {
                        readiness: unavailableNotebookReadiness(target, 'Notebook readiness check returned no result.'),
                        cacheable: false
                    };
                }
                if (!isReadinessForTarget(readiness, target)) {
                    return {
                        readiness: unavailableNotebookReadiness(target, 'Notebook readiness returned a mismatched target.'),
                        cacheable: false
                    };
                }
                return { readiness, cacheable: true };
            } catch (error) {
                const detail = error instanceof Error && error.message ? error.message : String(error ?? 'unknown error');
                return {
                    readiness: unavailableNotebookReadiness(target, `Notebook readiness check failed: ${detail}`),
                    cacheable: false
                };
            }
        })();

        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<ProbeOutcome>((resolve) => {
            timer = setTimeout(
                () =>
                    resolve({
                        readiness: unavailableNotebookReadiness(target, 'Notebook readiness check timed out.'),
                        cacheable: false
                    }),
                Math.max(0, this.probeTimeoutMs)
            );
        });
        try {
            return await Promise.race([rpc, timeout]);
        } finally {
            if (timer !== undefined) {
                clearTimeout(timer);
            }
        }
    }

    protected getCachedReadiness(target: PythonTargetRef): NotebookReadiness | undefined {
        if (!this.isCurrentTargetRevision(target)) {
            return undefined;
        }
        const key = notebookReadinessCacheKey(target);
        const cached = this.results.get(key);
        if (!cached) {
            return undefined;
        }
        if (cached.expiresAt <= this.now() || !isReadinessForTarget(cached.readiness, target)) {
            this.results.delete(key);
            return undefined;
        }
        return cached.readiness;
    }

    protected isCurrentTargetRevision(target: PythonTargetRef): boolean {
        const latest = this.latestRevisions.get(target.id);
        return latest === undefined || latest === target.revision;
    }

    protected recordTargetRevisions(targets: PythonTargetRef[]): void {
        const seen = new Set<string>();
        for (const target of targets) {
            if (!target || typeof target.id !== 'string' || typeof target.revision !== 'string') {
                continue;
            }
            seen.add(target.id);
            const previous = this.latestRevisions.get(target.id);
            this.latestRevisions.set(target.id, target.revision);
            if (previous && previous !== target.revision) {
                this.results.delete(notebookReadinessCacheKey({ id: target.id, revision: previous }));
            }
        }
        for (const id of [...this.latestRevisions.keys()]) {
            if (!seen.has(id)) {
                // Keep a tombstone so late probes for removed targets cannot populate the cache.
                this.latestRevisions.set(id, null);
            }
        }
        for (const key of [...this.results.keys()]) {
            const separator = key.indexOf('\u0000');
            const id = separator >= 0 ? key.slice(0, separator) : key;
            if (!seen.has(id)) {
                this.results.delete(key);
            }
        }
    }
}

/**
 * Injectable frontend service bound as a singleton so status bar and command
 * pickers share probe coalescing and caching.
 */
@injectable()
export class NotebookReadinessPickerService {
    @inject(NukeCoreService)
    protected readonly nukeCore: NukeCoreService;

    protected readonly coordinator = new NotebookReadinessCoordinator({
        listPythonTargets: (options) => this.nukeCore.listPythonTargets(options),
        probeNotebookReadiness: (request) => this.nukeCore.probeNotebookReadiness(request)
    });

    getPickerReadiness(
        environments: NukeEnvironment[],
        options?: GetPickerReadinessOptions
    ): Promise<Map<string, NotebookReadinessDisplay>> {
        return this.coordinator.getPickerReadiness(environments, options);
    }

    getTargetReadiness(target: PythonTargetRef, options?: { refresh?: boolean }): Promise<NotebookReadiness> {
        return this.coordinator.getTargetReadiness(target, options);
    }

    invalidate(): void {
        this.coordinator.invalidate();
    }
}
