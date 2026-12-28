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
import { injectable } from '@theia/core/shared/inversify';
import { NotebookEditorWidget } from '@theia/notebook/lib/browser/notebook-editor-widget';
import { useTooltip } from 'nuke-essentials/lib/theme/browser/components';

const controls = '.theia-notebook-add-cell-button, .theia-notebook-overlay [title], .theia-notebook-overlay [data-nuke-hint]';

/** Bridge Theia-owned add-cell and find controls without touching Monaco or notebook content. */
function ControlHints({ node }: { node: HTMLElement }): React.JSX.Element {
    const [label, setLabel] = React.useState('');
    const { showForElement, onMouseLeave, tooltipElement } = useTooltip(label, 'bottom');
    React.useEffect(() => {
        const prepare = (control: HTMLElement) => {
            if (control.title) {
                control.dataset.nukeHint = control.title;
                if (!control.hasAttribute('aria-label')) control.setAttribute('aria-label', control.title);
                control.removeAttribute('title');
            }
        };
        node.querySelectorAll<HTMLElement>(controls).forEach(prepare);
        const show = (e: Event) => {
            const el = e.target instanceof Element ? e.target.closest<HTMLElement>(controls) : null;
            if (!el) return;
            prepare(el);
            if (!el.dataset.nukeHint) return;
            setLabel(el.dataset.nukeHint);
            showForElement(el);
        };
        const hide = (e: Event) => {
            if (e.target instanceof Element && e.target.closest(controls)) onMouseLeave();
        };
        node.addEventListener('mouseover', show);
        node.addEventListener('focusin', show);
        node.addEventListener('mouseout', hide);
        node.addEventListener('focusout', hide);
        node.addEventListener('mousedown', hide);
        return () => {
            node.removeEventListener('mouseover', show);
            node.removeEventListener('focusin', show);
            node.removeEventListener('mouseout', hide);
            node.removeEventListener('focusout', hide);
            node.removeEventListener('mousedown', hide);
        };
    }, [node, showForElement, onMouseLeave]);
    return <>{tooltipElement}</>;
}

/** Keep Theia's editor and cell list, replacing only the 1.78 scroll wrapper. */
@injectable()
export class WorkbenchEditorWidget extends NotebookEditorWidget {
    protected override init(): void {
        super.init();
        this.scrollOptions = undefined;
    }

    protected override render(): React.ReactNode {
        const root = super.render();
        type ContainerProps = { className?: string; children?: React.ReactNode };
        if (!React.isValidElement<ContainerProps>(root) || !this.model) return root;
        const children = React.Children.map(root.props.children, (child) => {
            if (!React.isValidElement<ContainerProps>(child) || child.props.className !== 'theia-notebook-viewport') return child;
            const scroller = child.props.children;
            if (!React.isValidElement<ContainerProps>(scroller) || scroller.props.className !== 'theia-notebook-scroll-container')
                return child;
            return React.cloneElement(
                child,
                {},
                <div
                    className="theia-notebook-scroll-container nuke-notebook-native-scroll"
                    onScroll={(e) => this.viewportService.onScroll(e.currentTarget)}
                >
                    {scroller.props.children}
                </div>
            );
        });
        return React.cloneElement(root, {}, children, <ControlHints node={this.node} />);
    }
}
