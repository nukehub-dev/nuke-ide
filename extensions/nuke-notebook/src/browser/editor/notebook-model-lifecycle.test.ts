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
 * Regression tests for the shipped `@theia/notebook` model lifecycle.
 *
 * The actual source and compiled lib files are evaluated with lightweight
 * dependency fakes so the tests exercise the same service, resolver and model
 * code the browser bundle consumes without booting Theia's UI stack.
 */

import * as fs from 'fs';
import * as path from 'path';
import { transformSync } from 'esbuild';
import { __decorate } from 'tslib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as coreCommon from '@theia/core/lib/common';
import * as notebookCommon from '@theia/notebook/lib/common';
import { URI } from '@theia/core/lib/common/uri';

const repoRoot = path.resolve(__dirname, '../../../../..');

type ModuleExports = Record<string, any>;

interface Variant {
    readonly name: 'source' | 'lib';
    readonly notebookServicePath: string;
    readonly notebookModelPath: string;
    readonly notebookModelResolverPath: string;
}

const variants: readonly Variant[] = [
    {
        name: 'source',
        notebookServicePath: 'node_modules/@theia/notebook/src/browser/service/notebook-service.ts',
        notebookModelPath: 'node_modules/@theia/notebook/src/browser/view-model/notebook-model.ts',
        notebookModelResolverPath: 'node_modules/@theia/notebook/src/browser/service/notebook-model-resolver-service.ts'
    },
    {
        name: 'lib',
        notebookServicePath: 'node_modules/@theia/notebook/lib/browser/service/notebook-service.js',
        notebookModelPath: 'node_modules/@theia/notebook/lib/browser/view-model/notebook-model.js',
        notebookModelResolverPath: 'node_modules/@theia/notebook/lib/browser/service/notebook-model-resolver-service.js'
    }
];

function loadActualModule(relativePath: string, dependencies: Record<string, unknown>): ModuleExports {
    const file = path.resolve(repoRoot, relativePath);
    const source = fs.readFileSync(file, 'utf8');
    const transformed = transformSync(source, {
        loader: file.endsWith('.ts') ? 'ts' : 'js',
        format: 'cjs',
        target: 'es2022',
        sourcefile: file,
        tsconfigRaw: {
            compilerOptions: {
                experimentalDecorators: true,
                emitDecoratorMetadata: false
            }
        }
    });
    const module = { exports: {} as ModuleExports };
    const requireForModule = (specifier: string): unknown => {
        if (Object.prototype.hasOwnProperty.call(dependencies, specifier)) {
            return dependencies[specifier];
        }
        throw new Error(`Unexpected dependency '${specifier}' while loading ${relativePath}`);
    };
    const evaluate = new Function('require', 'module', 'exports', transformed.code) as (
        requireFn: (specifier: string) => unknown,
        module: { exports: ModuleExports },
        exports: ModuleExports
    ) => void;
    evaluate(requireForModule, module, module.exports);
    return module.exports;
}

const decorators = {
    inject: (_token: unknown) => () => undefined,
    injectable: () => (target: unknown) => target,
    named: (_name: string) => () => undefined,
    postConstruct: () => () => undefined
};

const inversify = {
    inject: decorators.inject,
    injectable: decorators.injectable,
    named: decorators.named,
    postConstruct: decorators.postConstruct
};

function loadNotebookModelModule(variant: Variant): ModuleExports {
    return loadActualModule(variant.notebookModelPath, {
        '@theia/core': coreCommon,
        '@theia/core/lib/browser': {
            Saveable: {
                Snapshot: {
                    read: (snapshot: { value?: string; read?: () => string | null }) => snapshot.read?.() ?? snapshot.value
                }
            }
        },
        '@theia/core/shared/inversify': inversify,
        '@theia/filesystem/lib/browser/file-service': { FileService: class FileService {} },
        '@theia/editor/lib/browser/undo-redo-service': { UndoRedoService: class UndoRedoService {} },
        '../../common/index.js': notebookCommon,
        './notebook-cell-model.js': {
            NotebookCellModelFactory: Symbol('NotebookCellModelFactory'),
            NotebookCodeEditorFindMatch: class NotebookCodeEditorFindMatch {}
        },
        tslib: { __decorate }
    });
}

function loadNotebookServiceModule(variant: Variant, modelModule: ModuleExports): ModuleExports {
    return loadActualModule(variant.notebookServicePath, {
        '@theia/core': coreCommon,
        '@theia/core/shared/inversify': inversify,
        '@theia/filesystem/lib/browser/file-service': { FileService: class FileService {} },
        '../../common/index.js': notebookCommon,
        '../view-model/notebook-model.js': {
            NotebookModelFactory: Symbol('NotebookModelFactory'),
            NotebookModel: modelModule.NotebookModel
        },
        '../view-model/notebook-cell-model.js': {
            NotebookCellModelFactory: Symbol('NotebookCellModelFactory')
        },
        '@theia/core/lib/common/promise-util': {
            Deferred: class Deferred<T> {
                readonly promise: Promise<T>;
                resolve!: (value: T | PromiseLike<T>) => void;
                reject!: (reason?: unknown) => void;
                constructor() {
                    this.promise = new Promise<T>((res, rej) => {
                        this.resolve = res;
                        this.reject = rej;
                    });
                }
            }
        },
        './notebook-monaco-text-model-service.js': {
            NotebookMonacoTextModelService: class NotebookMonacoTextModelService {}
        },
        tslib: { __decorate }
    });
}

function loadNotebookModelResolverModule(variant: Variant): ModuleExports {
    return loadActualModule(variant.notebookModelResolverPath, {
        '@theia/core': {
            ...coreCommon,
            ILogger: (coreCommon as { ILogger?: unknown }).ILogger ?? Symbol('ILogger'),
            ResourceProvider: (coreCommon as { ResourceProvider?: unknown }).ResourceProvider ?? Symbol('ResourceProvider'),
            UNTITLED_SCHEME: (coreCommon as { UNTITLED_SCHEME?: unknown }).UNTITLED_SCHEME ?? 'untitled'
        },
        '@theia/core/shared/inversify': inversify,
        '@theia/filesystem/lib/browser/file-service': { FileService: class FileService {} },
        './notebook-service.js': { NotebookService: class NotebookService {} },
        '../notebook-type-registry.js': { NotebookTypeRegistry: class NotebookTypeRegistry {} },
        '@theia/core/lib/common/glob': { match: () => true },
        tslib: { __decorate }
    });
}

interface FakeModel {
    readonly id: string;
    readonly uri: URI;
    readonly onDidDispose: (listener: () => void) => { dispose(): void };
    readonly disposeCount: number;
    dispose(): void;
}

function createFakeModelClass(): new (uri: URI, id: string) => FakeModel {
    return class FakeModelImplementation implements FakeModel {
        private readonly emitter = new coreCommon.Emitter<void>();
        readonly onDidDispose = this.emitter.event;
        disposeCount = 0;

        constructor(
            readonly uri: URI,
            readonly id: string
        ) {}

        dispose(): void {
            this.disposeCount += 1;
            this.emitter.fire();
            this.emitter.dispose();
        }
    };
}

interface ServiceHarness {
    readonly service: any;
    readonly uri: URI;
    readonly added: FakeModel[];
    readonly removed: FakeModel[];
    readonly createdModels: FakeModel[];
    readonly textModels: { createTextModelsForNotebook: ReturnType<typeof vi.fn> };
    readonly resource: { uri: URI };
    readonly data: { cells: unknown[]; metadata: Record<string, unknown> };
}

function createServiceHarness(variant: Variant): ServiceHarness {
    const modelModule = loadNotebookModelModule(variant);
    const serviceModule = loadNotebookServiceModule(variant, modelModule);
    const FakeModelClass = createFakeModelClass();
    const uri = new URI('file:///workspace/perf-kernel.ipynb');
    const createdModels: FakeModel[] = [];
    const textModels = {
        createTextModelsForNotebook: vi.fn(async (_model: unknown) => undefined)
    };
    const service = new serviceModule.NotebookService();
    Object.assign(service, {
        notebookModelFactory: (props: { resource: { uri: URI } }) => {
            const model = new FakeModelClass(props.resource.uri, `model-${createdModels.length + 1}`);
            createdModels.push(model);
            return model;
        },
        notebookCellModelFactory: {},
        textModelService: textModels,
        fileService: {},
        logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn(), log: vi.fn(), fatal: vi.fn() }
    });
    const added: FakeModel[] = [];
    const removed: FakeModel[] = [];
    service.onDidAddNotebookDocument((model: FakeModel) => added.push(model));
    service.onDidRemoveNotebookDocument((model: FakeModel) => removed.push(model));
    service.registerNotebookSerializer('jupyter-notebook', { options: {}, toNotebook: vi.fn(), fromNotebook: vi.fn() });
    return {
        service,
        uri,
        added,
        removed,
        createdModels,
        textModels,
        resource: { uri },
        data: { cells: [], metadata: {} }
    };
}

function createDeferred<T = void>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

class FakeCell {
    disposed = 0;

    constructor(private readonly cellProps: any) {}

    get handle(): number {
        return this.cellProps.handle;
    }

    get source(): string {
        return this.cellProps.source;
    }

    get language(): string {
        return this.cellProps.language;
    }

    get cellKind(): number {
        return this.cellProps.cellKind;
    }

    get outputs(): unknown[] {
        return this.cellProps.outputs ?? [];
    }

    get metadata(): Record<string, unknown> {
        return this.cellProps.metadata ?? {};
    }

    get internalMetadata(): Record<string, unknown> {
        return this.cellProps.internalMetadata ?? {};
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    onDidChangeOutputs(_listener: () => void): { dispose(): void } {
        return { dispose: () => undefined };
    }

    getData(): Record<string, unknown> {
        return {
            cellKind: this.cellKind,
            language: this.language,
            outputs: this.outputs,
            source: this.source,
            metadata: this.metadata,
            internalMetadata: this.internalMetadata
        };
    }

    dispose(): void {
        this.disposed += 1;
    }
}

function createNotebookModelFixture(variant: Variant) {
    const modelModule = loadNotebookModelModule(variant);
    const uri = new URI('file:///workspace/perf-kernel.ipynb');
    const fileService = {
        writeFile: vi.fn(async () => undefined)
    };
    const resolveExistingNotebookData = vi.fn(async () => ({
        cells: [
            {
                source: 'print("from disk")',
                language: 'python',
                cellKind: notebookCommon.CellKind.Code,
                outputs: [],
                metadata: {},
                internalMetadata: {}
            }
        ],
        metadata: {}
    }));
    const model = new modelModule.NotebookModel();
    Object.assign(model, {
        props: {
            data: {
                cells: [
                    {
                        source: 'print("original")',
                        language: 'python',
                        cellKind: notebookCommon.CellKind.Code,
                        outputs: [],
                        metadata: {},
                        internalMetadata: {}
                    }
                ],
                metadata: {}
            },
            resource: { uri, readOnly: false },
            viewType: 'jupyter-notebook',
            serializer: { options: {}, toNotebook: vi.fn(), fromNotebook: vi.fn() }
        },
        fileService,
        undoRedoService: { undo: vi.fn(), redo: vi.fn(), pushElement: vi.fn() },
        logger: { error: vi.fn() },
        cellModelFactory: (props: any) => new FakeCell(props),
        modelResolverService: { resolveExistingNotebookData }
    });
    model.initialize();
    return { model, fileService, resolveExistingNotebookData, uri };
}

describe.each(variants)('@theia/notebook $name model lifecycle', (variant) => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('keeps the new model registered when an older model for the same URI disposes later', async () => {
        const harness = createServiceHarness(variant);
        const first = await harness.service.createNotebookModel(harness.data, 'jupyter-notebook', harness.resource);
        expect(harness.service.getNotebookEditorModel(harness.uri)).toBe(first);

        const second = await harness.service.createNotebookModel(harness.data, 'jupyter-notebook', harness.resource);
        expect(harness.service.getNotebookEditorModel(harness.uri)).toBe(second);
        expect(harness.added).toEqual([first, second]);

        // Simulate the closing editor disposing its old model after the new
        // model has already been registered for the same URI.
        first.dispose();
        expect(harness.service.getNotebookEditorModel(harness.uri)).toBe(second);
        expect(harness.service.listNotebookDocuments()).toEqual([second]);
        expect(harness.removed).toEqual([]);

        second.dispose();
        expect(harness.service.getNotebookEditorModel(harness.uri)).toBeUndefined();
        expect(harness.removed).toEqual([second]);
    });

    it('keeps the new model registered when the old model disposes during cell text model initialization', async () => {
        const harness = createServiceHarness(variant);
        const first = await harness.service.createNotebookModel(harness.data, 'jupyter-notebook', harness.resource);
        const gate = createDeferred<void>();
        let secondModel: FakeModel | undefined;
        harness.textModels.createTextModelsForNotebook.mockImplementation(async (model: FakeModel) => {
            if (model === first) {
                return;
            }
            secondModel = model;
            // The old editor closes while the new model is still resolving
            // its cell resources through NotebookService.
            first.dispose();
            await gate.promise;
        });

        const pending = harness.service.createNotebookModel(harness.data, 'jupyter-notebook', harness.resource);
        await vi.waitFor(() => expect(secondModel).toBeDefined());
        expect(harness.service.getNotebookEditorModel(harness.uri)).toBe(secondModel);
        expect(harness.removed).toEqual([]);

        gate.resolve();
        const second = await pending;
        expect(second).toBe(secondModel);
        expect(harness.service.getNotebookEditorModel(harness.uri)).toBe(second);
        expect(harness.added).toEqual([first, second]);
        expect(harness.removed).toEqual([]);
    });

    it('cleans up a model whose cell text model creation fails and allows a later reopen', async () => {
        const harness = createServiceHarness(variant);
        harness.textModels.createTextModelsForNotebook.mockRejectedValueOnce(new Error('cell resolution failed'));

        await expect(harness.service.createNotebookModel(harness.data, 'jupyter-notebook', harness.resource)).rejects.toThrow(
            'cell resolution failed'
        );
        expect(harness.service.getNotebookEditorModel(harness.uri)).toBeUndefined();
        expect(harness.added).toEqual([]);
        expect(harness.removed).toEqual([]);
        expect(harness.createdModels[0].disposeCount).toBe(1);

        harness.textModels.createTextModelsForNotebook.mockResolvedValueOnce(undefined);
        const reopened = await harness.service.createNotebookModel(harness.data, 'jupyter-notebook', harness.resource);
        expect(harness.service.getNotebookEditorModel(harness.uri)).toBe(reopened);
        expect(harness.added).toEqual([reopened]);
        expect(harness.removed).toEqual([]);
    });

    it('disposes a notebook model only once even when both the widget and disposal collection release it', () => {
        const fixture = createNotebookModelFixture(variant);
        const { model } = fixture;
        const disposeListener = vi.fn();
        model.onDidDispose(disposeListener);
        const cell = model.cells[0] as FakeCell;

        model.dispose();
        model.dispose();

        expect(disposeListener).toHaveBeenCalledTimes(1);
        expect(cell.disposed).toBe(1);
    });

    it('reverts dirty model content from disk without writing the file', async () => {
        const fixture = createNotebookModelFixture(variant);
        const { model, fileService, uri } = fixture;
        model.dirty = true;

        await model.revert();

        expect(model.dirty).toBe(false);
        expect(model.cells).toHaveLength(1);
        expect(model.cells[0].source).toBe('print("from disk")');
        expect(fileService.writeFile).not.toHaveBeenCalled();
        expect(uri.toString()).toBe('file:///workspace/perf-kernel.ipynb');
    });

    it('coalesces concurrent model resolutions for the same URI and view type', async () => {
        const resolverModule = loadNotebookModelResolverModule(variant);
        const uri = new URI('file:///workspace/perf-kernel.ipynb');
        const gate = createDeferred<void>();
        const gateReached = createDeferred<void>();
        const model = { uri, viewType: 'jupyter-notebook', onDirtyChanged: vi.fn(), onDidSaveNotebook: vi.fn() };
        let currentModel: typeof model | undefined;
        const notebookService = {
            getNotebookEditorModel: vi.fn(() => currentModel),
            createNotebookModel: vi.fn(async () => {
                gateReached.resolve();
                await gate.promise;
                currentModel = model;
                return model;
            })
        };
        const resolver = new resolverModule.NotebookModelResolverService();
        Object.assign(resolver, {
            notebookService,
            resourceProvider: vi.fn(async (resource: URI) => ({ uri: resource })),
            notebookTypeRegistry: { notebookTypes: [{ type: 'jupyter-notebook', selector: ['*.ipynb'] }] },
            fileService: {},
            logger: { error: vi.fn() }
        });
        resolver.resolveExistingNotebookData = vi.fn(async () => ({ cells: [], metadata: {} }));

        const first = resolver.resolve(uri, 'jupyter-notebook');
        const second = resolver.resolve(uri, 'jupyter-notebook');
        await gateReached.promise;
        expect(notebookService.createNotebookModel).toHaveBeenCalledTimes(1);
        gate.resolve();

        await expect(first).resolves.toBe(model);
        await expect(second).resolves.toBe(model);
        expect(notebookService.createNotebookModel).toHaveBeenCalledTimes(1);
        expect(resolver.resolveExistingNotebookData).toHaveBeenCalledTimes(1);
    });

    it('waits for a pending initialization instead of returning a partially initialized existing model', async () => {
        const resolverModule = loadNotebookModelResolverModule(variant);
        const uri = new URI('file:///workspace/perf-kernel.ipynb');
        const gate = createDeferred<void>();
        const registered = createDeferred<void>();
        const model = {
            uri,
            viewType: 'jupyter-notebook',
            disposed: false,
            onDirtyChanged: vi.fn(),
            onDidSaveNotebook: vi.fn()
        };
        let currentModel: typeof model | undefined;
        const notebookService = {
            getNotebookEditorModel: vi.fn(() => currentModel),
            createNotebookModel: vi.fn(async () => {
                // NotebookService registers the model before its text models finish
                // initializing; a failure later disposes the partially registered model.
                currentModel = model;
                registered.resolve();
                await gate.promise;
                currentModel = undefined;
                model.disposed = true;
                throw new Error('cell resolution failed');
            })
        };
        const resolver = new resolverModule.NotebookModelResolverService();
        Object.assign(resolver, {
            notebookService,
            resourceProvider: vi.fn(async (resource: URI) => ({ uri: resource })),
            notebookTypeRegistry: { notebookTypes: [{ type: 'jupyter-notebook', selector: ['*.ipynb'] }] },
            fileService: {},
            logger: { error: vi.fn() }
        });
        resolver.resolveExistingNotebookData = vi.fn(async () => ({ cells: [], metadata: {} }));

        const first = resolver.resolve(uri, 'jupyter-notebook');
        await registered.promise;
        expect(currentModel).toBe(model);

        let reentrantSettled = false;
        const reentrant = resolver.resolve(uri, 'jupyter-notebook');
        void reentrant.then(
            () => {
                reentrantSettled = true;
            },
            () => {
                reentrantSettled = true;
            }
        );
        const inferred = resolver.resolve(uri);
        await Promise.resolve();
        await Promise.resolve();
        expect(reentrantSettled, 'second caller must wait for the pending initialization').toBe(false);

        gate.resolve();
        const results = await Promise.allSettled([first, reentrant, inferred]);
        expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected', 'rejected']);
        for (const result of results) {
            if (result.status === 'rejected') {
                expect(String(result.reason)).toContain('Error resolving notebook model');
            }
        }
        expect(model.disposed).toBe(true);
        expect(currentModel).toBeUndefined();
        expect(notebookService.createNotebookModel).toHaveBeenCalledTimes(1);
        expect(resolver.resolveExistingNotebookData).toHaveBeenCalledTimes(1);
    });

    it('clears a failed resolution so a later open can create a fresh model', async () => {
        const resolverModule = loadNotebookModelResolverModule(variant);
        const uri = new URI('file:///workspace/perf-kernel.ipynb');
        const model = { uri, viewType: 'jupyter-notebook', onDirtyChanged: vi.fn(), onDidSaveNotebook: vi.fn() };
        let currentModel: typeof model | undefined;
        let attempts = 0;
        const notebookService = {
            getNotebookEditorModel: vi.fn(() => currentModel),
            createNotebookModel: vi.fn(async () => {
                attempts += 1;
                if (attempts === 1) {
                    throw new Error('cell resolution failed');
                }
                currentModel = model;
                return model;
            })
        };
        const resolver = new resolverModule.NotebookModelResolverService();
        Object.assign(resolver, {
            notebookService,
            resourceProvider: vi.fn(async (resource: URI) => ({ uri: resource })),
            notebookTypeRegistry: { notebookTypes: [{ type: 'jupyter-notebook', selector: ['*.ipynb'] }] },
            fileService: {},
            logger: { error: vi.fn() }
        });
        resolver.resolveExistingNotebookData = vi.fn(async () => ({ cells: [], metadata: {} }));

        await expect(resolver.resolve(uri, 'jupyter-notebook')).rejects.toThrow('Error resolving notebook model');
        await expect(resolver.resolve(uri, 'jupyter-notebook')).resolves.toBe(model);
        expect(notebookService.createNotebookModel).toHaveBeenCalledTimes(2);
    });
});
