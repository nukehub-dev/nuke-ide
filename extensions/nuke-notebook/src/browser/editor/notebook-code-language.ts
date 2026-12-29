// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import { CellKind } from '@theia/notebook/lib/common';
import { isSupportedPythonKernel } from '../../common/notebook-file-contract';

/** Choose a language only for a new code cell or an explicit conversion to code. */
export function resolveNotebookCodeLanguage(model: NotebookModel): string {
    const firstLanguage = model.cells.find((cell) => cell.cellKind === CellKind.Code)?.language;
    if (firstLanguage && firstLanguage !== 'plaintext') {
        return firstLanguage;
    }
    // vscode.ipynb normally wraps the notebook metadata inside the nbformat document.
    const metadata = model.metadata;
    const document = typeof metadata?.nbformat === 'number' ? metadata : { metadata };
    return isSupportedPythonKernel(document) ? 'python' : 'plaintext';
}
