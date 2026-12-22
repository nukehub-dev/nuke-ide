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
 * Theia Test Explorer controller backed by the Nuke Python pytest service.
 *
 * The controller registers only in profiles where Nuke Python owns visible
 * editor tools, lists discovered tests by file, executes explicit selections
 * with the selected Core target and workspace root, and maps the controlled
 * pytest event stream into test run state/output.
 *
 * @module nuke-python/browser/testing
 */

import { DisposableCollection, Emitter, Event } from '@theia/core/lib/common';
import URI from '@theia/core/lib/common/uri';
import type { CancellationToken } from '@theia/core/shared/vscode-languageserver-protocol';
import { CollectionDelta, DeltaKind, TreeDelta } from '@theia/test/lib/common/tree-delta';
import {
    TestController,
    TestExecutionState,
    TestFailure,
    TestItem,
    TestMessage,
    TestOutputItem,
    TestRun,
    TestRunProfile,
    TestRunProfileKind,
    TestState,
    TestStateChangedEvent
} from '@theia/test/lib/browser/test-service';
import type { PythonTargetRef } from 'nuke-core/lib/common/python-target-protocol';
import type {
    PytestDiscoveryResult,
    PytestRequest,
    PytestRunResult,
    PythonExitEvent,
    PythonOutputEvent
} from '../../common/nuke-python-protocol';
import type { NukeCoreService } from 'nuke-core/lib/browser/services';
import type { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import type { WorkspaceTrustService } from '@theia/workspace/lib/browser/workspace-trust-service';
import type { NukePythonFrontendService } from '../nuke-python-frontend-service';
import type { NukePythonOutputController } from '../nuke-python-output-controller';
import { formatPytestDiscoverySummary, formatPytestRunSummary } from '../commands/nuke-python-command-model';
import {
    buildPytestTargets,
    buildPytestTestGroups,
    formatPytestTestDescription,
    mapPytestEventsToOutcomes,
    PytestOutcomeUpdate,
    PytestTestFileData
} from './nuke-pytest-test-model';

export const NUKE_PYTEST_CONTROLLER_ID = 'nuke-python-pytest';
export const NUKE_PYTEST_CONTROLLER_LABEL = 'Nuke Python (pytest)';

type PytestItemKind = 'root' | 'file' | 'test';

export class NukePytestTestItem implements TestItem {
    readonly tags: string[] = [];
    busy = false;
    canResolveChildren = false;
    private childItems: NukePytestTestItem[] = [];
    private parentItem: TestItem | undefined;
    private controllerRef: TestController | undefined;

    constructor(
        readonly id: string,
        readonly label: string,
        readonly kind: PytestItemKind,
        readonly uri?: URI,
        readonly range?: { start: { line: number; character: number }; end: { line: number; character: number } },
        readonly description?: string,
        readonly relativeFile?: string,
        readonly nodeId?: string,
        readonly line?: number
    ) {}

    get tests(): readonly TestItem[] {
        return this.childItems;
    }

    get parent(): TestItem | undefined {
        return this.parentItem;
    }

    get controller(): TestController | undefined {
        return this.controllerRef;
    }

    get path(): string[] {
        return this.parentItem ? [...this.parentItem.path, this.id] : [this.id];
    }

    error: string | undefined;

    setChildren(children: readonly NukePytestTestItem[]): void {
        this.childItems = [...children];
        for (const child of this.childItems) {
            child.parentItem = this;
            child.controllerRef = this.controllerRef;
        }
    }

    bindController(controller: TestController): void {
        this.controllerRef = controller;
        for (const child of this.childItems) {
            child.bindController(controller);
        }
    }

    resolveChildren(): void {
        // Discovery results are fully materialized by refreshTests.
    }
}

class NukePytestTestRun implements TestRun {
    readonly id: string;
    readonly name: string;
    readonly isRunning: boolean = false;
    readonly items: readonly TestItem[];
    readonly controller: TestController;

    private readonly propertyEmitter = new Emitter<{ name?: string; isRunning?: boolean }>();
    readonly onDidChangeProperty: Event<{ name?: string; isRunning?: boolean }> = this.propertyEmitter.event;
    private readonly stateEmitter = new Emitter<TestStateChangedEvent[]>();
    readonly onDidChangeTestState: Event<TestStateChangedEvent[]> = this.stateEmitter.event;
    private readonly outputEmitter = new Emitter<[TestItem | undefined, TestOutputItem][]>();
    readonly onDidChangeTestOutput: Event<[TestItem | undefined, TestOutputItem][]> = this.outputEmitter.event;

    private readonly states = new Map<TestItem, TestState>();
    private readonly outputs = new Map<TestItem, TestOutputItem[]>();
    private readonly overallOutput: TestOutputItem[] = [];
    private jobIdValue: string | undefined;
    private cancelHandler: (() => void) | undefined;
    private settled = false;

    constructor(id: string, name: string, controller: TestController, items: readonly TestItem[]) {
        this.id = id;
        this.name = name;
        this.controller = controller;
        this.items = items;
    }

    setRunning(running: boolean): void {
        (this as { isRunning: boolean }).isRunning = running;
        this.propertyEmitter.fire({ name: 'isRunning', isRunning: running });
    }

    setJobId(jobId: string): void {
        this.jobIdValue = jobId;
    }

    get jobId(): string | undefined {
        return this.jobIdValue;
    }

    setCancelHandler(handler: () => void): void {
        this.cancelHandler = handler;
    }

    cancel(): void {
        if (this.settled) {
            return;
        }
        this.cancelHandler?.();
    }

    markSettled(): void {
        this.settled = true;
    }

    getTestState(item: TestItem): TestState | undefined {
        return this.states.get(item);
    }

    getOutput(item?: TestItem): readonly TestOutputItem[] {
        if (item) {
            return this.outputs.get(item) ?? [];
        }
        return this.overallOutput;
    }

    emitState(item: TestItem, nextState: TestState | undefined): void {
        const oldState = this.states.get(item);
        if (nextState) {
            this.states.set(item, nextState);
        } else {
            this.states.delete(item);
        }
        if (oldState !== nextState) {
            this.stateEmitter.fire([{ test: item, oldState, newState: nextState }]);
        }
    }

    emitOutput(item: TestItem | undefined, output: TestOutputItem): void {
        if (item) {
            const list = this.outputs.get(item) ?? [];
            list.push(output);
            this.outputs.set(item, list);
        } else {
            this.overallOutput.push(output);
        }
        this.outputEmitter.fire([[item, output]]);
    }

    dispose(): void {
        this.propertyEmitter.dispose();
        this.stateEmitter.dispose();
        this.outputEmitter.dispose();
    }
}

export interface NukePytestTestControllerDeps {
    readonly frontend: Pick<NukePythonFrontendService, 'discoverTests' | 'runTests' | 'stop'> & {
        onOutput: Event<PythonOutputEvent>;
        onExit: Event<PythonExitEvent>;
    };
    readonly workspaceService: Pick<WorkspaceService, 'roots' | 'tryGetRoots'>;
    readonly workspaceTrustService: Pick<WorkspaceTrustService, 'getWorkspaceTrust'>;
    readonly nukeCore: Pick<NukeCoreService, 'listPythonTargets' | 'resolvePythonTarget'>;
    readonly outputController?: Pick<NukePythonOutputController, 'appendSystemLine' | 'reveal'>;
}

interface ResolvedContext {
    readonly workspaceRoot: string;
    readonly target: PythonTargetRef;
    readonly signature: string;
}

interface ResolvedContextResult {
    readonly ok: true;
    readonly context: ResolvedContext;
}

interface ResolvedContextFailure {
    readonly ok: false;
    readonly error: string;
}

type ResolvedContextOutcome = ResolvedContextResult | ResolvedContextFailure;

function stateObject(state: TestExecutionState): TestState {
    return { state };
}

function failureState(state: TestExecutionState.Failed | TestExecutionState.Errored, message: string, line?: number): TestFailure {
    const testMessage: TestMessage = {
        message: message || (state === TestExecutionState.Errored ? 'Python test errored.' : 'Python test failed.'),
        ...(line !== undefined
            ? {
                  location: {
                      uri: '',
                      range: { start: { line: Math.max(0, line - 1), character: 0 }, end: { line: Math.max(0, line - 1), character: 0 } }
                  }
              }
            : {})
    };
    return {
        state,
        messages: [testMessage]
    };
}

export class NukePytestTestController implements TestController {
    readonly id = NUKE_PYTEST_CONTROLLER_ID;
    readonly label = NUKE_PYTEST_CONTROLLER_LABEL;
    readonly canResolveChildren = false;
    readonly testRunProfiles: readonly TestRunProfile[];

    private readonly itemEmitter = new Emitter<TreeDelta<string, TestItem>[]>();
    readonly onItemsChanged: Event<TreeDelta<string, TestItem>[]> = this.itemEmitter.event;
    private readonly runEmitter = new Emitter<CollectionDelta<TestRun, TestRun>>();
    readonly onRunsChanged: Event<CollectionDelta<TestRun, TestRun>> = this.runEmitter.event;
    private readonly profileEmitter = new Emitter<CollectionDelta<TestRunProfile, TestRunProfile>>();
    readonly onProfilesChanged: Event<CollectionDelta<TestRunProfile, TestRunProfile>> = this.profileEmitter.event;

    private rootItems: NukePytestTestItem[] = [];
    private runs: NukePytestTestRun[] = [];
    private generation = 0;
    private contextSignature: string | undefined;
    private groups: PytestTestFileData[] = [];
    private readonly itemsByNodeId = new Map<string, NukePytestTestItem>();
    private readonly itemByFile = new Map<string, NukePytestTestItem>();
    private activeRoot: NukePytestTestItem | undefined;
    private refreshTask: Promise<void> | undefined;
    private readonly subscriptions = new DisposableCollection();
    private readonly waitingRuns: NukePytestTestRun[] = [];
    private readonly runsByJobId = new Map<string, NukePytestTestRun>();
    private disposed = false;
    private runCounter = 0;
    private readonly runProfile: TestRunProfile;

    constructor(private readonly deps: NukePytestTestControllerDeps) {
        this.runProfile = {
            kind: TestRunProfileKind.Run,
            label: 'Run',
            isDefault: true,
            canConfigure: false,
            tag: 'nuke-pytest',
            run: (name, included, excluded, preserveFocus) => {
                void this.runSelectedTests(name, included, excluded, preserveFocus);
            },
            configure: () => undefined
        };
        this.testRunProfiles = [this.runProfile];
        this.subscriptions.push(deps.frontend.onOutput((event) => this.handleOutput(event)));
        this.subscriptions.push(deps.frontend.onExit((event) => this.handleExit(event)));
    }

    get tests(): readonly TestItem[] {
        return this.rootItems;
    }

    get testRuns(): readonly TestRun[] {
        return this.runs;
    }

    async refreshTests(token: CancellationToken): Promise<void> {
        if (this.disposed) {
            return;
        }
        if (this.refreshTask) {
            return this.refreshTask;
        }
        const task = this.doRefreshTests(token).finally(() => {
            if (this.refreshTask === task) {
                this.refreshTask = undefined;
            }
        });
        this.refreshTask = task;
        return task;
    }

    resolveChildren(): void {
        // Tree children are already materialized.
    }

    clearRuns(): void {
        const removed = this.runs.splice(0);
        for (const run of removed) {
            run.dispose();
        }
        this.waitingRuns.length = 0;
        this.runsByJobId.clear();
        if (removed.length > 0) {
            this.runEmitter.fire({ removed });
        }
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.subscriptions.dispose();
        this.clearRuns();
        this.itemEmitter.dispose();
        this.runEmitter.dispose();
        this.profileEmitter.dispose();
    }

    private async doRefreshTests(token: CancellationToken): Promise<void> {
        const resolved = await this.resolveContext();
        if (token?.isCancellationRequested || this.disposed) {
            return;
        }
        if (!resolved.ok) {
            this.publishRoot(resolved.error, undefined);
            return;
        }
        const { context } = resolved;
        if (this.contextSignature !== context.signature) {
            this.contextSignature = context.signature;
            this.groups = [];
            this.itemsByNodeId.clear();
            this.itemByFile.clear();
        }
        this.appendSystemLine(
            `Discovering Python tests | Python: ${context.target.displayPath ? `${context.target.displayName} (${context.target.displayPath})` : context.target.displayName} | root: ${context.workspaceRoot}`
        );
        const request: PytestRequest = {
            targetId: context.target.id,
            targetRevision: context.target.revision,
            workspaceRoot: context.workspaceRoot,
            cwd: context.workspaceRoot,
            targets: ['.']
        };
        let result: PytestDiscoveryResult;
        try {
            result = await this.deps.frontend.discoverTests(request);
        } catch (error) {
            if (!this.disposed && !token?.isCancellationRequested) {
                this.publishRoot(`Python test discovery failed: ${errorText(error)}`, context);
            }
            return;
        }
        if (token?.isCancellationRequested || this.disposed) {
            return;
        }
        if (this.contextSignature !== context.signature) {
            return;
        }
        if (!result || !result.ok) {
            this.publishRoot(`Python test discovery failed: ${result?.error ?? 'Unknown error.'}`, context);
            return;
        }
        this.groups = buildPytestTestGroups(result.tests, context.workspaceRoot);
        this.publishRoot(undefined, context, result);
    }

    private publishRoot(error: string | undefined, context: ResolvedContext | undefined, result?: PytestDiscoveryResult): void {
        const previousRoot = this.activeRoot;
        this.generation += 1;
        const rootId = `pytest-root:${this.generation}`;
        const root = new NukePytestTestItem(
            rootId,
            context ? workspaceName(context.workspaceRoot) : 'Python Tests',
            'root',
            context ? safeFileUri(context.workspaceRoot) : undefined,
            undefined,
            context ? formatContextDescription(context) : undefined
        );
        if (error) {
            root.error = error;
        } else if (context) {
            this.itemsByNodeId.clear();
            this.itemByFile.clear();
            for (const group of this.groups) {
                const fileItem = new NukePytestTestItem(
                    `file:${group.relativeFile}`,
                    group.relativeFile,
                    'file',
                    safeFileUri(group.absoluteFile),
                    undefined,
                    `${group.tests.length} test${group.tests.length === 1 ? '' : 's'}`,
                    group.relativeFile
                );
                const children = group.tests.map((test) => {
                    const range = test.line
                        ? {
                              start: { line: Math.max(0, test.line - 1), character: 0 },
                              end: { line: Math.max(0, test.line - 1), character: 0 }
                          }
                        : undefined;
                    return new NukePytestTestItem(
                        `test:${test.nodeId}`,
                        test.name,
                        'test',
                        safeFileUri(test.absoluteFile),
                        range,
                        formatPytestTestDescription(test.line, undefined),
                        group.relativeFile,
                        test.nodeId,
                        test.line
                    );
                });
                fileItem.setChildren(children);
                root.setChildren([...root.tests, fileItem] as NukePytestTestItem[]);
                this.itemByFile.set(group.relativeFile, fileItem);
                for (const child of children) {
                    if (child.nodeId) {
                        this.itemsByNodeId.set(child.nodeId, child);
                    }
                }
            }
            for (const child of root.tests as NukePytestTestItem[]) {
                child.error = undefined;
            }
        }
        root.bindController(this);
        this.rootItems = [root];
        this.activeRoot = root;
        const deltas: TreeDelta<string, TestItem>[] = [];
        if (previousRoot) {
            deltas.push({ path: [previousRoot.id], type: DeltaKind.REMOVED });
        }
        deltas.push({ path: [root.id], type: DeltaKind.ADDED, value: root });
        this.itemEmitter.fire(deltas);
        if (result && context) {
            this.appendSystemLine(formatPytestDiscoverySummary(result));
        }
        if (error) {
            this.appendSystemLine(`Python test discovery failed: ${error}`);
        }
    }

    private async runSelectedTests(
        name: string,
        included: readonly TestItem[],
        excluded: readonly TestItem[],
        preserveFocus: boolean
    ): Promise<void> {
        void preserveFocus;
        if (this.disposed) {
            return;
        }
        const excludedSet = new Set(excluded);
        const selectedItems: NukePytestTestItem[] = [];
        const selectedKeys: { kind: 'root' | 'file' | 'test'; relativeFile?: string; nodeId?: string }[] = [];
        const visit = (item: TestItem): void => {
            if (excludedSet.has(item) || !(item instanceof NukePytestTestItem)) {
                return;
            }
            if (item.kind === 'test') {
                selectedItems.push(item);
                selectedKeys.push({ kind: 'test', nodeId: item.nodeId, relativeFile: item.relativeFile });
                return;
            }
            if (item.kind === 'file') {
                selectedKeys.push({ kind: 'file', relativeFile: item.relativeFile });
                for (const child of item.tests) {
                    if (child instanceof NukePytestTestItem) {
                        selectedItems.push(child);
                    }
                }
                return;
            }
            selectedKeys.push({ kind: 'root' });
            for (const child of item.tests) {
                visit(child);
            }
        };
        for (const item of included) {
            visit(item);
        }
        const uniqueItems = [...new Set(selectedItems)];
        const targets = buildPytestTargets(selectedKeys, this.groups);
        if (targets.length === 0) {
            this.appendSystemLine('No Python tests are available to run. Discover tests first.');
            return;
        }
        const runId = `nuke-pytest-run-${++this.runCounter}`;
        const run = new NukePytestTestRun(runId, name || `Test run #${this.runCounter}`, this, uniqueItems);
        run.setRunning(true);
        run.setCancelHandler(() => {
            const jobId = run.jobId;
            if (jobId) {
                void this.deps.frontend.stop({ id: jobId }).catch(() => undefined);
            }
        });
        this.runs.push(run);
        this.runEmitter.fire({ added: [run] });
        const resolved = await this.resolveContext();
        if (!resolved.ok) {
            this.failRun(run, resolved.error);
            return;
        }
        const context = resolved.context;
        const generation = this.generation;
        if (this.contextSignature !== context.signature) {
            this.contextSignature = context.signature;
            this.failRun(run, 'Python environment or workspace changed. Refresh tests and try again.');
            return;
        }
        for (const item of uniqueItems) {
            run.emitState(item, stateObject(TestExecutionState.Queued));
        }
        this.waitingRuns.push(run);
        const request: PytestRequest = {
            targetId: context.target.id,
            targetRevision: context.target.revision,
            workspaceRoot: context.workspaceRoot,
            cwd: context.workspaceRoot,
            targets
        };
        this.appendSystemLine(
            `Running Python tests | Python: ${context.target.displayPath ? `${context.target.displayName} (${context.target.displayPath})` : context.target.displayName} | root: ${context.workspaceRoot}`
        );
        let result: PytestRunResult;
        try {
            result = await this.deps.frontend.runTests(request);
        } catch (error) {
            this.removeWaitingRun(run);
            this.failRun(run, errorText(error));
            return;
        }
        this.removeWaitingRun(run);
        if (this.contextSignature !== context.signature || this.generation !== generation) {
            this.failRun(run, 'Python environment or workspace changed while tests were running.');
            return;
        }
        this.finishRun(run, uniqueItems, result);
    }

    private removeWaitingRun(run: NukePytestTestRun): void {
        const index = this.waitingRuns.indexOf(run);
        if (index >= 0) {
            this.waitingRuns.splice(index, 1);
        }
        if (run.jobId) {
            this.runsByJobId.delete(run.jobId);
        }
    }

    private failRun(run: NukePytestTestRun, message: string): void {
        for (const item of run.items) {
            run.emitState(item, failureState(TestExecutionState.Errored, message, (item as NukePytestTestItem).line));
        }
        run.emitOutput(undefined, { output: `Error: ${message}\n` });
        this.appendSystemLine(`Python test run failed: ${message}`);
        run.setRunning(false);
        run.markSettled();
    }

    private finishRun(run: NukePytestTestRun, items: readonly TestItem[], result: PytestRunResult): void {
        const outcomes = mapPytestEventsToOutcomes(result.events ?? []);
        const byNodeId = new Map<string, PytestOutcomeUpdate>(outcomes.map((update) => [update.nodeId, update]));
        const seen = new Set<string>();
        for (const item of items) {
            const testItem = item as NukePytestTestItem;
            const nodeId = testItem.nodeId;
            const update = nodeId ? byNodeId.get(nodeId) : undefined;
            if (nodeId) {
                seen.add(nodeId);
            }
            if (update) {
                run.emitState(item, this.stateFromOutcome(update, testItem.line));
            } else if (!result.ok || (typeof result.exitCode === 'number' && result.exitCode !== 0 && result.exitCode !== 1)) {
                run.emitState(
                    item,
                    failureState(
                        TestExecutionState.Errored,
                        result.error ?? `Pytest exited with code ${String(result.exitCode ?? 'unknown')} without reporting this test.`,
                        testItem.line
                    )
                );
            } else if (result.exitCode === 1) {
                run.emitState(
                    item,
                    failureState(TestExecutionState.Errored, 'Pytest exited without reporting an outcome for this test.', testItem.line)
                );
            } else {
                run.emitState(item, stateObject(TestExecutionState.Skipped));
            }
        }
        for (const [nodeId, update] of byNodeId) {
            if (seen.has(nodeId)) {
                continue;
            }
            const item = this.itemsByNodeId.get(nodeId);
            if (item) {
                run.emitState(item, this.stateFromOutcome(update, item.line));
            }
        }
        run.emitOutput(undefined, { output: formatPytestRunSummary(result) + '\n' });
        this.appendSystemLine(formatPytestRunSummary(result));
        if (!result.ok) {
            this.appendSystemLine(`Python test run failed: ${result.error ?? 'Unknown error.'}`);
        }
        run.setRunning(false);
        run.markSettled();
    }

    private stateFromOutcome(update: PytestOutcomeUpdate, fallbackLine?: number): TestState {
        switch (update.state) {
            case 'passed':
                return stateObject(TestExecutionState.Passed);
            case 'failed':
                return failureState(TestExecutionState.Failed, update.message ?? 'Python test failed.', update.line ?? fallbackLine);
            case 'errored':
                return failureState(TestExecutionState.Errored, update.message ?? 'Python test errored.', update.line ?? fallbackLine);
            case 'skipped':
                return stateObject(TestExecutionState.Skipped);
            case 'running':
                return stateObject(TestExecutionState.Running);
        }
    }

    private handleOutput(event: PythonOutputEvent): void {
        if (!event || event.kind !== 'pytest') {
            return;
        }
        let run = this.runsByJobId.get(event.id);
        if (!run && typeof event.text === 'string' && event.text.includes('Running Python tests')) {
            run = this.waitingRuns.find((candidate) => !candidate.jobId);
            if (run) {
                run.setJobId(event.id);
                this.waitingRuns.splice(this.waitingRuns.indexOf(run), 1);
                this.runsByJobId.set(event.id, run);
            }
        }
        if (run) {
            run.emitOutput(undefined, { output: event.text });
        }
        if (run && run.isRunning) {
            for (const item of run.items) {
                if (run.getTestState(item)?.state === TestExecutionState.Queued) {
                    run.emitState(item, stateObject(TestExecutionState.Running));
                }
            }
        }
    }

    private handleExit(event: PythonExitEvent): void {
        if (!event || event.kind !== 'pytest') {
            return;
        }
        const run = this.runsByJobId.get(event.id);
        if (!run) {
            return;
        }
        if (event.error) {
            run.emitOutput(undefined, { output: `${event.error.message}\n` });
        }
    }

    private async resolveContext(): Promise<ResolvedContextOutcome> {
        const workspaceRoot = await this.resolveWorkspaceRoot();
        if (!workspaceRoot) {
            return { ok: false, error: 'Open a workspace folder before discovering or running Python tests.' };
        }
        const trusted = await this.isTrusted();
        if (!trusted) {
            return { ok: false, error: 'Python tests require a trusted workspace.' };
        }
        const target = await this.resolveTarget();
        if (!target.ok) {
            return target;
        }
        return {
            ok: true,
            context: {
                workspaceRoot,
                target: target.target,
                signature: `${workspaceRoot}\u0000${target.target.id}\u0000${target.target.revision}`
            }
        };
    }

    private async resolveWorkspaceRoot(): Promise<string | undefined> {
        let roots: unknown[] = [];
        try {
            const candidate = this.deps.workspaceService.roots;
            const resolved = candidate && typeof (candidate as PromiseLike<unknown>).then === 'function' ? await candidate : candidate;
            if (Array.isArray(resolved)) {
                roots = resolved;
            }
        } catch {
            roots = [];
        }
        if (roots.length === 0) {
            try {
                const syncRoots = this.deps.workspaceService.tryGetRoots?.();
                if (Array.isArray(syncRoots)) {
                    roots = syncRoots;
                }
            } catch {
                roots = [];
            }
        }
        for (const entry of roots) {
            try {
                const resource = (entry as { resource?: { path?: { fsPath?: () => string } } }).resource;
                const fsPath = resource?.path?.fsPath?.();
                if (fsPath) {
                    return fsPath;
                }
            } catch {
                // Skip malformed roots.
            }
        }
        return undefined;
    }

    private async isTrusted(): Promise<boolean> {
        try {
            if (!this.deps.workspaceTrustService || typeof this.deps.workspaceTrustService.getWorkspaceTrust !== 'function') {
                return false;
            }
            return (await this.deps.workspaceTrustService.getWorkspaceTrust()) === true;
        } catch {
            return false;
        }
    }

    private async resolveTarget(): Promise<{ ok: true; target: PythonTargetRef } | { ok: false; error: string }> {
        try {
            const listed = await this.deps.nukeCore.listPythonTargets({ searchWorkspace: true });
            const selectedId = listed?.selectedTargetId;
            if (!selectedId) {
                return {
                    ok: false,
                    error: 'No Python environment is selected. Choose Environment with Nuke: Switch Environment and try again.'
                };
            }
            const listedTarget = Array.isArray(listed.targets) ? listed.targets.find((target) => target.id === selectedId) : undefined;
            if (!listedTarget) {
                return {
                    ok: false,
                    error: 'Selected Python environment is unavailable. Choose Environment with Nuke: Switch Environment and try again.'
                };
            }
            const resolved = await this.deps.nukeCore.resolvePythonTarget(selectedId);
            if (!resolved || !resolved.target || resolved.error || resolved.target.id !== selectedId) {
                return {
                    ok: false,
                    error:
                        resolved?.error === 'staleTarget'
                            ? 'Selected Python environment changed. Choose Environment with Nuke: Switch Environment and try again.'
                            : 'Selected Python environment is unavailable. Choose Environment with Nuke: Switch Environment and try again.'
                };
            }
            return { ok: true, target: resolved.target };
        } catch {
            return { ok: false, error: 'Could not resolve the selected Python environment. Choose Environment and try again.' };
        }
    }

    private appendSystemLine(text: string): void {
        try {
            this.deps.outputController?.appendSystemLine(text);
        } catch {
            // Output channel failures must not affect test runs.
        }
    }
}

function errorText(error: unknown): string {
    if (error instanceof Error && error.message) {
        return error.message.length > 300 ? `${error.message.slice(0, 297)}...` : error.message;
    }
    return 'Unknown error.';
}

function safeFileUri(filePath: string): URI | undefined {
    try {
        return URI.fromFilePath(filePath);
    } catch {
        return undefined;
    }
}

function workspaceName(workspaceRoot: string): string {
    const normalized = workspaceRoot.replace(/[\\/]+$/, '');
    const index = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
    return index >= 0 ? normalized.slice(index + 1) || workspaceRoot : normalized || workspaceRoot;
}

function formatContextDescription(context: ResolvedContext): string {
    const target = context.target.displayPath
        ? `${context.target.displayName} (${context.target.displayPath})`
        : context.target.displayName;
    return `${target} · ${context.workspaceRoot}`;
}
