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

import * as React from '@theia/core/shared/react';
import { inject, injectable, optional } from '@theia/core/shared/inversify';
import type { MarkdownRenderer } from '@theia/core/lib/browser/markdown-rendering/markdown-renderer';
import { MarkdownStringImpl } from '@theia/core/lib/common/markdown-rendering/markdown-string';
import { NotebookMarkdownCellRenderer } from '@theia/notebook/lib/browser/view/notebook-markdown-cell-view';
import { CellEditor } from '@theia/notebook/lib/browser/view/notebook-cell-editor';
import { observeCellHeight } from '@theia/notebook/lib/browser/view/notebook-cell-list-view';
import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import type { CellViewModel } from '@theia/notebook/lib/browser/view-model/notebook-view-model';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import { withNotebookMath } from './notebook-markdown-math';
import { formatMarkdown, markdownImageTool, markdownTools, type MarkdownTool } from './notebook-markdown-format';
import {
    captureMarkdownImageEditTarget,
    escapeMarkdownImageAlt,
    prepareMarkdownImages,
    validateMarkdownImageEditTarget,
    type MarkdownImageCaptureResult,
    type MarkdownImageEditorControlLike
} from './notebook-markdown-images';
import { reviewAndInsertMarkdownImage } from './notebook-markdown-image-dialog';
import { NotebookMarkdownImageCellRuntime } from './notebook-markdown-image-renderer';
import { NotebookMarkdownImageService, type PreparedMarkdownImageResult } from './notebook-markdown-image-service';
import { createMarkdownHtmlGuard, restoreMarkdownHtmlGuard } from './notebook-markdown-safety';

/** Apply a single undoable edit to this instance, including in split editors. */
class MarkdownSource extends CellEditor {
    format(tool: MarkdownTool): void {
        const editor = this.editor?.getControl();
        const model = editor?.getModel();
        const selection = editor?.getSelection();
        if (!editor || !model || !selection || this.props.notebookModel.readOnly || !this.props.cell.isTextModelWritable) return;
        const block = ['heading', 'quote', 'bullet', 'number'].includes(tool);
        const endLine =
            selection.endColumn === 1 && selection.endLineNumber > selection.startLineNumber
                ? selection.endLineNumber - 1
                : selection.endLineNumber;
        const range = block
            ? {
                  startLineNumber: selection.startLineNumber,
                  startColumn: 1,
                  endLineNumber: endLine,
                  endColumn: model.getLineMaxColumn(endLine)
              }
            : selection;
        const offset = model.getOffsetAt({ lineNumber: range.startLineNumber, column: range.startColumn });
        const edit = formatMarkdown(tool, model.getValueInRange(range).replace(/\r\n/g, '\n'));
        editor.pushUndoStop();
        if (editor.executeEdits('notebook.markdown', [{ range, text: edit.text }])) {
            const pos = (i: number) => model.getPositionAt(offset + edit.text.slice(0, i).replace(/\n/g, model.getEOL()).length);
            const start = pos(edit.start),
                end = pos(edit.end);
            editor.setSelection({
                startLineNumber: start.lineNumber,
                startColumn: start.column,
                endLineNumber: end.lineNumber,
                endColumn: end.column
            });
            editor.pushUndoStop();
        }
        editor.focus();
    }

    captureImageEditTarget(): MarkdownImageCaptureResult {
        const control = this.editor?.getControl();
        if (!control) {
            return { ok: false, reason: 'unavailable', message: 'Open the Markdown cell editor to insert an image.' };
        }
        return captureMarkdownImageEditTarget(
            this.props.notebookModel,
            this.props.cell,
            control as unknown as MarkdownImageEditorControlLike
        );
    }

    focusImageEditor(): void {
        try {
            this.editor?.getControl()?.focus();
        } catch {
            // The cell may have been replaced by the grouped edit; ignore focus.
        }
    }
}

function LivePreview({ cell, renderer }: { cell: NotebookCellModel; renderer: MarkdownRenderer }): React.JSX.Element {
    const pane = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => {
        const el = pane.current!;
        let last: ReturnType<MarkdownRenderer['render']> | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const update = () => {
            last?.dispose();
            last = undefined;
            if (!cell.source.trim()) {
                el.textContent = 'Start typing to preview Markdown.';
                return;
            }
            last = renderer.render(new MarkdownStringImpl(cell.source, { isTrusted: false, supportHtml: false }));
            el.replaceChildren(last.element);
        };
        update();
        const sub = cell.onDidChangeContent((type) => {
            if (type !== 'content') return;
            clearTimeout(timer);
            timer = setTimeout(update, 100);
        });
        return () => {
            clearTimeout(timer);
            sub.dispose();
            last?.dispose();
        };
    }, [cell, renderer]);
    return (
        <div className="nuke-md-preview" aria-label="Markdown preview" role="region">
            <div ref={pane} inert />
        </div>
    );
}

function collectClipboardFiles(clipboard: DataTransfer): File[] {
    const files: File[] = [];
    try {
        if (clipboard.files) {
            files.push(...Array.from(clipboard.files));
        }
    } catch {
        // ignore clipboard file access errors
    }
    if (files.length === 0) {
        try {
            if (clipboard.items) {
                for (const item of Array.from(clipboard.items)) {
                    if (item.kind === 'file') {
                        const file = item.getAsFile();
                        if (file) {
                            files.push(file);
                        }
                    }
                }
            }
        } catch {
            // ignore clipboard item access errors
        }
    }
    return files;
}

function isImageFileCandidate(file: File): boolean {
    const type = typeof file.type === 'string' ? file.type.toLowerCase() : '';
    if (type.startsWith('image/')) {
        return true;
    }
    const name = typeof file.name === 'string' ? file.name.toLowerCase() : '';
    return /\.(png|jpe?g|gif|webp|svg|bmp|tiff?)$/.test(name);
}

interface EditingCellProps {
    vm: CellViewModel;
    rendered: React.ReactNode;
    renderer: MarkdownRenderer;
    imageService?: NotebookMarkdownImageService;
    editorProps: React.ComponentProps<typeof CellEditor>;
}

function EditingCell({ vm, rendered, renderer, imageService, editorProps }: EditingCellProps): React.JSX.Element {
    const [editing, setEditing] = React.useState(vm.editing);
    const [preview, setPreview] = React.useState(true);
    const source = React.useRef<MarkdownSource>(null);
    const rootEl = React.useRef<HTMLDivElement>(null);
    const busy = React.useRef(false);
    const measure = React.useCallback(
        (el: HTMLDivElement | null) => {
            rootEl.current = el;
            observeCellHeight(el, editorProps.cell);
        },
        [editorProps.cell]
    );
    React.useLayoutEffect(() => {
        setEditing(vm.editing);
        const sub = vm.onDidRequestCellEditChange(setEditing);
        return () => sub.dispose();
    }, [vm]);

    const applyPrepared = React.useCallback(
        async (capture: Parameters<NotebookMarkdownImageService['applyImageInsertion']>[0], prepared: PreparedMarkdownImageResult) => {
            if (!imageService) {
                return;
            }
            if (!prepared.ok) {
                imageService.reportMessage(prepared.message, 'error');
                return;
            }
            const recheck = validateMarkdownImageEditTarget(capture);
            if (!recheck.ok) {
                imageService.reportMessage(recheck.message, 'error');
                return;
            }
            const result = await reviewAndInsertMarkdownImage(imageService, capture, prepared);
            if (result !== 'inserted') {
                source.current?.focusImageEditor();
            }
        },
        [imageService]
    );

    const handleImageButtonClick = React.useCallback(() => {
        if (!imageService || busy.current) {
            return;
        }
        const captured = source.current?.captureImageEditTarget();
        if (!captured) {
            imageService.reportMessage('Open the Markdown cell editor to insert an image.', 'error');
            return;
        }
        if (!captured.ok) {
            imageService.reportMessage(captured.message, 'error');
            return;
        }
        busy.current = true;
        void (async () => {
            try {
                const uri = await imageService.chooseImageFile();
                if (!uri) {
                    source.current?.focusImageEditor();
                    return;
                }
                const prepared = await imageService.prepareImageFromUri(uri, captured.capture.model);
                await applyPrepared(captured.capture, prepared);
            } finally {
                busy.current = false;
            }
        })();
    }, [applyPrepared, imageService]);

    const handleImageFiles = React.useCallback(
        (imageFiles: File[], totalFiles: number, sourceKind: 'paste' | 'drop', markdownSource: MarkdownSource | null) => {
            if (!imageService) {
                return;
            }
            if (totalFiles > 1 || imageFiles.length > 1) {
                imageService.reportMessage('Insert one image at a time. Multiple files were provided.', 'error');
                return;
            }
            const file = imageFiles[0];
            if (!file) {
                return;
            }
            const captured = markdownSource?.captureImageEditTarget();
            if (!captured) {
                imageService.reportMessage('Open the Markdown cell editor to insert an image.', 'error');
                return;
            }
            if (!captured.ok) {
                imageService.reportMessage(captured.message, 'error');
                return;
            }
            if (busy.current) {
                return;
            }
            busy.current = true;
            void (async () => {
                try {
                    const prepared = await imageService.prepareImageFromFile(file, sourceKind);
                    await applyPrepared(captured.capture, prepared);
                } finally {
                    busy.current = false;
                }
            })();
        },
        [applyPrepared, imageService]
    );

    React.useEffect(() => {
        if (!editing || !imageService) {
            return undefined;
        }
        const container = rootEl.current;
        if (!container) {
            return undefined;
        }
        const isEditorTarget = (target: EventTarget | null): boolean => {
            if (!(target instanceof Element)) {
                return false;
            }
            const editorElement = target.closest('.theia-notebook-cell-editor');
            return !!editorElement && container.contains(editorElement);
        };
        const onPaste = (event: ClipboardEvent) => {
            if (!isEditorTarget(event.target)) {
                return;
            }
            const clipboard = event.clipboardData;
            if (!clipboard) {
                return;
            }
            const files = collectClipboardFiles(clipboard);
            const imageFiles = files.filter(isImageFileCandidate);
            if (imageFiles.length === 0) {
                return;
            }
            let plainText = '';
            try {
                plainText = clipboard.getData('text/plain') ?? '';
            } catch {
                plainText = '';
            }
            if (plainText.length > 0) {
                // Preserve normal text paste; never inspect text/html clipboard content.
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            handleImageFiles(imageFiles, files.length, 'paste', source.current);
        };
        const onDragOver = (event: DragEvent) => {
            if (!isEditorTarget(event.target)) {
                return;
            }
            const transfer = event.dataTransfer;
            if (!transfer) {
                return;
            }
            let hasImageItem = false;
            try {
                if (transfer.items) {
                    for (const item of Array.from(transfer.items)) {
                        if (item.kind !== 'file') {
                            continue;
                        }
                        const type = item.type.toLowerCase();
                        if (!type || type.startsWith('image/')) {
                            hasImageItem = true;
                            break;
                        }
                    }
                }
            } catch {
                hasImageItem = false;
            }
            if (hasImageItem) {
                event.preventDefault();
            }
        };
        const onDrop = (event: DragEvent) => {
            if (!isEditorTarget(event.target)) {
                return;
            }
            const transfer = event.dataTransfer;
            if (!transfer) {
                return;
            }
            let files: File[] = [];
            try {
                files = Array.from(transfer.files ?? []);
            } catch {
                files = [];
            }
            if (files.length === 0) {
                return;
            }
            const imageFiles = files.filter(isImageFileCandidate);
            if (imageFiles.length === 0) {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            handleImageFiles(imageFiles, files.length, 'drop', source.current);
        };
        container.addEventListener('paste', onPaste, true);
        container.addEventListener('dragover', onDragOver, true);
        container.addEventListener('drop', onDrop, true);
        return () => {
            container.removeEventListener('paste', onPaste, true);
            container.removeEventListener('dragover', onDragOver, true);
            container.removeEventListener('drop', onDrop, true);
        };
    }, [editing, handleImageFiles, imageService]);

    if (!editing) return <>{rendered}</>;
    return (
        <div ref={measure} className="theia-notebook-markdown-editor-container nuke-md-edit">
            <div className="nuke-md-tools" role="group" aria-label="Format Markdown">
                {markdownTools.map(([tool, label, icon]) => (
                    <React.Fragment key={tool}>
                        <Tooltip content={label} position="bottom">
                            <button
                                type="button"
                                aria-label={label}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => source.current?.format(tool)}
                            >
                                {tool === 'equation' ? (
                                    <span aria-hidden="true" className="nuke-md-formula">
                                        ∑
                                    </span>
                                ) : (
                                    <span aria-hidden="true" className={`codicon codicon-${icon}`} />
                                )}
                            </button>
                        </Tooltip>
                        {tool === 'link' && (
                            <Tooltip content={markdownImageTool[1]} position="bottom">
                                <button
                                    type="button"
                                    aria-label={markdownImageTool[1]}
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => handleImageButtonClick()}
                                >
                                    <span aria-hidden="true" className={`codicon codicon-${markdownImageTool[2]}`} />
                                </button>
                            </Tooltip>
                        )}
                    </React.Fragment>
                ))}
                <Tooltip content={preview ? 'Hide preview' : 'Show preview'} position="bottom">
                    <button
                        type="button"
                        aria-label="Markdown preview"
                        aria-pressed={preview}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => setPreview(!preview)}
                    >
                        <span className="codicon codicon-open-preview" aria-hidden="true" />
                    </button>
                </Tooltip>
                <button
                    type="button"
                    className="nuke-md-done"
                    onClick={(e) => {
                        const row = e.currentTarget.closest<HTMLElement>('.theia-notebook-cell');
                        vm.requestStopEdit();
                        row?.focus({ preventScroll: true });
                    }}
                >
                    Done
                </button>
            </div>
            <div className="nuke-md-panes">
                <MarkdownSource {...editorProps} ref={source} />
                {preview && <LivePreview cell={editorProps.cell} renderer={renderer} />}
            </div>
        </div>
    );
}

/** Classic-mode Markdown renderer that only neutralizes raw HTML; stock layout stays intact. */
@injectable()
export class SafeClassicMarkdownCellRenderer extends NotebookMarkdownCellRenderer {
    protected safeRenderer(): MarkdownRenderer {
        const base = (this as unknown as { markdownRenderer: MarkdownRenderer }).markdownRenderer;
        return {
            render(markdown, options, outElement) {
                const guard = createMarkdownHtmlGuard(markdown.value);
                const result = base.render(
                    { ...markdown, value: guard.markdown, supportHtml: false, isTrusted: false },
                    options,
                    outElement
                );
                restoreMarkdownHtmlGuard(result.element, guard);
                return result;
            }
        };
    }

    override render(model: NotebookModel, cell: NotebookCellModel): React.ReactNode {
        const rendered = super.render(model, cell);
        if (!React.isValidElement<{ markdownRenderer: MarkdownRenderer }>(rendered) || !rendered.props.markdownRenderer) {
            return rendered;
        }
        return React.cloneElement(rendered, { markdownRenderer: this.safeRenderer() });
    }

    override renderDragImage(cell: NotebookCellModel): HTMLElement {
        const dragImage = document.createElement('div');
        dragImage.style.width = `${this.notebookContextManager.context?.clientWidth ?? 0}px`;
        const guard = createMarkdownHtmlGuard(cell.source);
        const markdownString = new MarkdownStringImpl(guard.markdown, { supportHtml: false, isTrusted: false });
        const rendered = this.safeRenderer().render(markdownString);
        restoreMarkdownHtmlGuard(rendered.element, guard);
        dragImage.appendChild(rendered.element);
        return dragImage;
    }
}

@injectable()
export class WorkbenchMarkdownRenderer extends NotebookMarkdownCellRenderer {
    @inject(NotebookMarkdownImageService)
    @optional()
    protected readonly notebookMarkdownImageService?: NotebookMarkdownImageService;

    protected readonly markdownImageRuntimes = new WeakMap<NotebookCellModel, NotebookMarkdownImageCellRuntime>();

    override renderDragImage(cell: NotebookCellModel): HTMLElement {
        const dragImage = document.createElement('div');
        dragImage.style.width = `${this.notebookContextManager.context?.clientWidth ?? 0}px`;
        const prepared = prepareMarkdownImages(cell.source);
        let markdown = prepared.markdown;
        for (const image of prepared.images) {
            markdown = markdown.replace(`${prepared.prefix}${image.index}End`, () => escapeMarkdownImageAlt(image.alt.trim() || 'Image'));
        }
        const markdownString = new MarkdownStringImpl(markdown, { supportHtml: false, isTrusted: false });
        const stockRenderer = (this as unknown as { markdownRenderer: MarkdownRenderer }).markdownRenderer;
        const rendered = stockRenderer.render(markdownString);
        restoreMarkdownHtmlGuard(rendered.element, prepared.htmlGuard);
        dragImage.appendChild(rendered.element);
        return dragImage;
    }

    override render(model: NotebookModel, cell: NotebookCellModel): React.ReactNode {
        const rendered = super.render(model, cell);
        const vm = this.notebookViewModel.cellViewModels.get(cell.handle);
        // Reuse the renderer supplied by the stock 1.78 Markdown view. Leave
        // rendering, find matches and double-click to the original read view.
        if (!vm || !React.isValidElement<{ markdownRenderer: MarkdownRenderer }>(rendered) || !rendered.props.markdownRenderer)
            return rendered;
        const baseRenderer = rendered.props.markdownRenderer;
        let runtime = this.markdownImageRuntimes.get(cell);
        if (!runtime || runtime.disposed || runtime.model !== model) {
            runtime?.dispose();
            runtime = new NotebookMarkdownImageCellRuntime(baseRenderer, {
                model,
                cell,
                ...(this.notebookMarkdownImageService ? { service: this.notebookMarkdownImageService } : {})
            });
            this.markdownImageRuntimes.set(cell, runtime);
        }
        const renderer = runtime.wrappedRenderer ?? (runtime.wrappedRenderer = withNotebookMath(runtime.renderer));
        return (
            <EditingCell
                vm={vm}
                rendered={React.cloneElement(rendered, { markdownRenderer: renderer })}
                renderer={renderer}
                {...(this.notebookMarkdownImageService ? { imageService: this.notebookMarkdownImageService } : {})}
                editorProps={{
                    cell,
                    notebookModel: model,
                    notebookViewModel: this.notebookViewModel,
                    monacoServices: this.monacoServices,
                    notebookContextManager: this.notebookContextManager,
                    notebookCellEditorService: this.notebookCellEditorService,
                    fontInfo: this.notebookOptionsService.editorFontInfo
                }}
            />
        );
    }
}
