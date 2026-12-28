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
 * Per-cell Markdown image renderer shared by read mode and live preview.
 *
 * Source is neutralized with plain text markers before the stock renderer
 * runs, then markers are replaced with validated image cards or inert
 * alt-text fallbacks. Resolution is asynchronous and passive; no browser
 * image request is ever made for an unvalidated destination.
 *
 * @module nuke-notebook/browser/workbench/cells
 */

import * as React from '@theia/core/shared/react';
import { createRoot, type Root } from 'react-dom/client';
import type { Disposable } from '@theia/core/lib/common';
import type { MarkdownRenderResult, MarkdownRenderer } from '@theia/core/lib/browser/markdown-rendering/markdown-renderer';
import type { MarkdownString } from '@theia/core/lib/common/markdown-rendering/markdown-string';
import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import { NotebookImageView } from '../../results/notebook-image-viewer';
import {
    createMarkdownImageFailure,
    hashText,
    prepareMarkdownImages,
    resolveNonFileMarkdownImage,
    type MarkdownImageFailure,
    type MarkdownImageResolution,
    type ParsedMarkdownImage,
    type PreparedMarkdownImages
} from './notebook-markdown-images';
import type { NotebookMarkdownImageService } from './notebook-markdown-image-service';
import { restoreMarkdownHtmlGuard } from './notebook-markdown-safety';
import './notebook-markdown-images.css';

let runtimeSequence = 0;

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function displayAlt(token: ParsedMarkdownImage): string {
    const alt = token.alt.replace(/\s+/g, ' ').trim();
    if (alt.length === 0) {
        return 'Image';
    }
    return alt.length > 200 ? `${alt.slice(0, 197)}...` : alt;
}

function isDisposableLike(value: unknown): value is Disposable {
    return !!value && typeof (value as { dispose?: unknown }).dispose === 'function';
}

function listen(target: unknown, eventName: string, listener: (...args: unknown[]) => void): Disposable | undefined {
    if (!target || typeof target !== 'object') {
        return undefined;
    }
    const event = (target as Record<string, unknown>)[eventName];
    if (typeof event !== 'function') {
        return undefined;
    }
    try {
        const subscription = event.call(target, listener);
        if (isDisposableLike(subscription)) {
            return subscription;
        }
        if (typeof subscription === 'function') {
            return { dispose: subscription as () => void };
        }
    } catch {
        // Renderer decoration must not fail when an event is unavailable.
    }
    return undefined;
}

export interface NotebookMarkdownImageRuntimeOptions {
    readonly model: NotebookModel;
    readonly cell: NotebookCellModel;
    readonly service?: NotebookMarkdownImageService;
}

/** One cell's Markdown image runtime; owns its render scope and figure tasks. */
export class NotebookMarkdownImageCellRuntime implements Disposable {
    readonly model: NotebookModel;
    readonly cell: NotebookCellModel;
    readonly service?: NotebookMarkdownImageService;
    readonly scopeId: string;
    readonly renderer: MarkdownRenderer;
    wrappedRenderer?: MarkdownRenderer;

    protected readonly baseRenderer: MarkdownRenderer;
    protected readonly jobs = new Set<NotebookMarkdownImageRenderJob>();
    protected readonly subscriptions: Disposable[] = [];
    protected disposedFlag = false;

    constructor(baseRenderer: MarkdownRenderer, options: NotebookMarkdownImageRuntimeOptions) {
        this.baseRenderer = baseRenderer;
        this.model = options.model;
        this.cell = options.cell;
        this.service = options.service;
        this.scopeId = `markdown-image-${++runtimeSequence}`;
        this.renderer = {
            render: (markdown, optionsArg, outElement) => this.renderMarkdown(markdown, optionsArg, outElement)
        };
        this.attachListeners();
    }

    get disposed(): boolean {
        return this.disposedFlag;
    }

    protected attachListeners(): void {
        const metadataSubscription = listen(this.cell, 'onDidChangeMetadata', () => this.refreshAll());
        if (metadataSubscription) {
            this.subscriptions.push(metadataSubscription);
        }
        const disposeSubscription = listen(this.model, 'onDidDispose', () => this.dispose());
        if (disposeSubscription) {
            this.subscriptions.push(disposeSubscription);
        }
        const modelChangeSubscription = listen(this.model, 'onDidAddOrRemoveCell', () => {
            const cells = (this.model as unknown as { cells?: readonly NotebookCellModel[] }).cells;
            if (!Array.isArray(cells) || !cells.includes(this.cell)) {
                this.dispose();
            }
        });
        if (modelChangeSubscription) {
            this.subscriptions.push(modelChangeSubscription);
        }
        const saveSubscription = listen(this.model, 'onDidSaveNotebook', () => {
            this.service?.invalidateScope(this.scopeId, false);
            this.refreshAll();
        });
        if (saveSubscription) {
            this.subscriptions.push(saveSubscription);
        }
        if (this.service && typeof this.service.onDidInvalidate === 'function') {
            const invalidateSubscription = listen(this.service, 'onDidInvalidate', () => this.refreshAll());
            if (invalidateSubscription) {
                this.subscriptions.push(invalidateSubscription);
            }
        }
    }

    protected renderMarkdown(
        markdown: MarkdownString,
        options?: Parameters<MarkdownRenderer['render']>[1],
        outElement?: HTMLElement
    ): MarkdownRenderResult {
        const prepared = prepareMarkdownImages(markdown.value);
        const safeMarkdown: MarkdownString = {
            ...markdown,
            value: prepared.markdown,
            supportHtml: false,
            isTrusted: false
        };
        const baseResult = this.baseRenderer.render(safeMarkdown, options, outElement);
        restoreMarkdownHtmlGuard(baseResult.element, prepared.htmlGuard);
        if (this.disposedFlag || prepared.images.length === 0) {
            // Even without images, release any previous job whose DOM this result replaces.
            for (const previous of [...this.jobs]) {
                Promise.resolve().then(() => {
                    if (this.jobs.has(previous)) {
                        previous.dispose();
                    }
                });
            }
            return baseResult;
        }
        const job = new NotebookMarkdownImageRenderJob(this, baseResult, prepared, markdown.value);
        this.jobs.add(job);
        for (const previous of [...this.jobs]) {
            if (previous !== job) {
                // The stock read view re-renders without disposing its previous
                // result; release old React roots after the new DOM is committed.
                Promise.resolve().then(() => {
                    if (this.jobs.has(previous)) {
                        previous.dispose();
                    }
                });
            }
        }
        job.mount();
        return {
            element: baseResult.element,
            dispose: () => job.dispose()
        };
    }

    removeJob(job: NotebookMarkdownImageRenderJob): void {
        this.jobs.delete(job);
    }

    refreshAll(): void {
        if (this.disposedFlag) {
            return;
        }
        for (const job of [...this.jobs]) {
            job.refreshAll();
        }
    }

    async resolveImage(destination: string, source: string, bypassCache: boolean): Promise<MarkdownImageResolution> {
        try {
            if (this.service) {
                return await this.service.resolveDestination(destination, {
                    model: this.model,
                    cell: this.cell,
                    source,
                    scopeId: this.scopeId,
                    bypassCache
                });
            }
            return resolveNonFileMarkdownImage(destination, (this.cell as unknown as { metadata?: unknown }).metadata);
        } catch {
            return createMarkdownImageFailure('readFailed', 'The image could not be loaded.', { retryable: true });
        }
    }

    dispose(): void {
        if (this.disposedFlag) {
            return;
        }
        this.disposedFlag = true;
        for (const subscription of this.subscriptions.splice(0)) {
            try {
                subscription.dispose();
            } catch {
                // ignore
            }
        }
        for (const job of [...this.jobs]) {
            job.dispose();
        }
        this.jobs.clear();
        this.service?.invalidateScope(this.scopeId, false);
    }
}

class NotebookMarkdownImageRenderJob implements Disposable {
    protected readonly runtime: NotebookMarkdownImageCellRuntime;
    protected readonly baseResult: MarkdownRenderResult;
    protected readonly prepared: PreparedMarkdownImages;
    protected readonly source: string;
    protected readonly figures: MarkdownImageFigure[] = [];
    protected disposedFlag = false;

    constructor(
        runtime: NotebookMarkdownImageCellRuntime,
        baseResult: MarkdownRenderResult,
        prepared: PreparedMarkdownImages,
        source: string
    ) {
        this.runtime = runtime;
        this.baseResult = baseResult;
        this.prepared = prepared;
        this.source = source;
    }

    get disposed(): boolean {
        return this.disposedFlag;
    }

    mount(): void {
        const root = this.baseResult.element;
        const doc = root.ownerDocument ?? document;
        const prefix = this.prepared.prefix;
        if (!prefix) {
            return;
        }
        const marker = new RegExp(`${escapeRegExp(prefix)}(\\d+)End`, 'g');
        const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
        const textNodes: Text[] = [];
        while (walker.nextNode()) {
            const node = walker.currentNode as Text;
            if (node.data.includes(prefix)) {
                textNodes.push(node);
            }
        }
        for (const node of textNodes) {
            this.replaceTextNode(node, marker, doc);
        }
    }

    protected replaceTextNode(node: Text, marker: RegExp, doc: Document): void {
        const text = node.data;
        marker.lastIndex = 0;
        const fragment = doc.createDocumentFragment();
        const pending: MarkdownImageFigure[] = [];
        let cursor = 0;
        let match: RegExpExecArray | null;
        let replaced = false;
        while ((match = marker.exec(text)) !== null) {
            if (match.index > cursor) {
                fragment.append(doc.createTextNode(text.slice(cursor, match.index)));
            }
            const index = Number(match[1]);
            const token = this.prepared.images[index];
            if (!token) {
                fragment.append(doc.createTextNode(match[0]));
            } else {
                const host = doc.createElement('span');
                host.className = 'nuke-md-image-host';
                host.dataset.nukeMarkdownImage = String(index);
                fragment.append(host);
                const figure = new MarkdownImageFigure(this, token, host);
                this.figures.push(figure);
                pending.push(figure);
                replaced = true;
            }
            cursor = match.index + match[0].length;
        }
        if (!replaced) {
            return;
        }
        if (cursor < text.length) {
            fragment.append(doc.createTextNode(text.slice(cursor)));
        }
        node.replaceWith(fragment);
        for (const figure of pending) {
            figure.load(false);
        }
    }

    resolve(token: ParsedMarkdownImage, bypassCache: boolean): Promise<MarkdownImageResolution> {
        return this.runtime.resolveImage(token.destination, this.source, bypassCache);
    }

    refreshAll(): void {
        if (this.disposedFlag) {
            return;
        }
        for (const figure of this.figures) {
            figure.refresh();
        }
    }

    dispose(): void {
        if (this.disposedFlag) {
            return;
        }
        this.disposedFlag = true;
        for (const figure of this.figures.splice(0)) {
            figure.dispose();
        }
        this.runtime.removeJob(this);
        try {
            this.baseResult.dispose();
        } catch {
            // ignore
        }
    }
}

class MarkdownImageFigure implements Disposable {
    protected readonly job: NotebookMarkdownImageRenderJob;
    protected readonly token: ParsedMarkdownImage;
    protected readonly host: HTMLSpanElement;
    protected readonly doc: Document;
    protected root?: Root;
    protected listeners: Array<() => void> = [];
    protected generation = 0;
    protected disposedFlag = false;

    constructor(job: NotebookMarkdownImageRenderJob, token: ParsedMarkdownImage, host: HTMLSpanElement) {
        this.job = job;
        this.token = token;
        this.host = host;
        this.doc = host.ownerDocument ?? document;
    }

    load(bypassCache: boolean): void {
        if (this.disposedFlag) {
            return;
        }
        const generation = ++this.generation;
        this.cleanup();
        this.renderLoading();
        void this.job.resolve(this.token, bypassCache).then((resolution) => {
            if (this.disposedFlag || generation !== this.generation) {
                return;
            }
            if (resolution.ok) {
                this.renderImage(resolution);
            } else {
                this.renderFailure(resolution);
            }
        });
    }

    refresh(): void {
        this.load(false);
    }

    protected cleanup(): void {
        for (const remove of this.listeners.splice(0)) {
            try {
                remove();
            } catch {
                // ignore
            }
        }
        if (this.root) {
            const root = this.root;
            this.root = undefined;
            try {
                root.unmount();
            } catch {
                // ignore detached root cleanup errors
            }
        }
    }

    protected renderLoading(): void {
        const fallback = this.doc.createElement('span');
        fallback.className = 'nuke-md-image-fallback';
        fallback.setAttribute('aria-busy', 'true');
        const alt = this.doc.createElement('span');
        alt.className = 'nuke-md-image-fallback-alt';
        alt.textContent = displayAlt(this.token);
        fallback.append(alt);
        this.host.replaceChildren(fallback);
    }

    protected renderImage(resolution: Extract<MarkdownImageResolution, { readonly ok: true }>): void {
        this.cleanup();
        const mount = this.doc.createElement('span');
        mount.className = 'nuke-md-image-mount';
        this.host.replaceChildren(mount);
        const label = displayAlt(this.token);
        const identityKey = `${resolution.descriptor.mime}:${resolution.descriptor.byteLength}:${resolution.descriptor.width}x${resolution.descriptor.height}:${hashText(resolution.descriptor.data)}`;
        try {
            const root = createRoot(mount);
            this.root = root;
            root.render(<NotebookImageView image={resolution.descriptor} identityKey={identityKey} label={label} title={label} />);
        } catch {
            this.renderFailure(createMarkdownImageFailure('invalid', 'The validated image could not be displayed in this view.'));
        }
    }

    protected renderFailure(failure: MarkdownImageFailure): void {
        this.cleanup();
        const fallback = this.doc.createElement('span');
        fallback.className = 'nuke-md-image-fallback';
        const alt = this.doc.createElement('span');
        alt.className = 'nuke-md-image-fallback-alt';
        alt.textContent = displayAlt(this.token);
        const reason = this.doc.createElement('span');
        reason.className = 'nuke-md-image-fallback-reason';
        reason.textContent = failure.message;
        fallback.append(alt, reason);
        if (failure.instruction && failure.instruction !== failure.message) {
            const instruction = this.doc.createElement('span');
            instruction.className = 'nuke-md-image-fallback-instruction';
            instruction.textContent = failure.instruction;
            fallback.append(instruction);
        }
        if (failure.retryable) {
            const retry = this.doc.createElement('button');
            retry.type = 'button';
            retry.className = 'nuke-md-image-retry';
            retry.textContent = 'Retry';
            retry.setAttribute('aria-label', `Retry loading ${displayAlt(this.token)}`);
            const onClick = (event: Event) => {
                event.preventDefault();
                event.stopPropagation();
                this.load(true);
            };
            retry.addEventListener('click', onClick);
            this.listeners.push(() => retry.removeEventListener('click', onClick));
            fallback.append(retry);
        }
        this.host.replaceChildren(fallback);
    }

    dispose(): void {
        if (this.disposedFlag) {
            return;
        }
        this.disposedFlag = true;
        this.generation += 1;
        this.cleanup();
    }
}
