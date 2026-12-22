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
 * Pure nbformat 4 document contract for portable `.ipynb` files.
 *
 * The helpers never mutate their inputs and never convert notebook formats.
 * Unknown metadata, MIME bundles, attachments and additive minor-version
 * fields are preserved byte-for-byte semantically through JSON clones.
 *
 * @module nuke-notebook/common
 */

export type NotebookCellType = 'code' | 'markdown' | 'raw';

export interface NotebookOutput {
    output_type: string;
    [key: string]: unknown;
}

export type NotebookCell = {
    cell_type: NotebookCellType;
    source: string | string[];
    id?: string;
    metadata?: Record<string, unknown>;
    attachments?: Record<string, Record<string, unknown>>;
    execution_count?: number | null;
    outputs?: NotebookOutput[];
    [key: string]: unknown;
};

export type NotebookDocument = {
    cells: NotebookCell[];
    metadata: Record<string, unknown>;
    nbformat: number;
    nbformat_minor: number;
    [key: string]: unknown;
};

export interface NotebookValidationSuccess {
    readonly valid: true;
    readonly nbformat: 4;
    readonly nbformatMinor: number;
    readonly warnings: readonly string[];
}

export interface NotebookValidationFailure {
    readonly valid: false;
    readonly readOnlyReason: string;
    readonly warnings: readonly string[];
}

export type NotebookValidationResult = NotebookValidationSuccess | NotebookValidationFailure;

export interface NotebookParseSuccess {
    readonly valid: true;
    readonly document: NotebookDocument;
    readonly sourceText: string;
    readonly newline: '\n' | '\r\n';
    readonly nbformatMinor: number;
    readonly warnings: readonly string[];
}

export interface NotebookParseFailure {
    readonly valid: false;
    readonly readOnlyReason: string;
    readonly warnings: readonly string[];
}

export type NotebookParseResult = NotebookParseSuccess | NotebookParseFailure;

export interface NotebookSerializeOptions {
    readonly newline?: '\n' | '\r\n';
    readonly indent?: number | string;
}

export interface PortablePythonKernelMetadata {
    readonly kernelspec: {
        readonly display_name: string;
        readonly language: 'python';
        readonly name: 'python3';
    };
    readonly language_info: {
        readonly name: 'python';
    };
}

/** Namespace used for all optional Nuke Notebook metadata. */
export const NUKE_NOTEBOOK_METADATA_NAMESPACE = 'nuke-notebook';

/** Current version of the optional Nuke Notebook provenance payload. */
export const NUKE_NOTEBOOK_PROVENANCE_VERSION = 1;

const MAX_SUPPORTED_MINOR = 5;
const CELL_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_PROVENANCE_DEPTH = 8;
const MAX_PROVENANCE_NODES = 512;
const MAX_PROVENANCE_STRING = 1024;
const MAX_PROVENANCE_ARRAY = 100;
const SENSITIVE_KEY_PATTERN =
    /(?:token|secret|password|passwd|credential|api[_-]?key|authorization|cookie|private[_-]?key|access[_-]?key|session[_-]?id)/i;
const ABSOLUTE_PATH_PATTERN = /^(?:\/|~[\\/]|\\\\|[A-Za-z]:[\\/])/;
const MACHINE_PATH_FRAGMENT_PATTERN = /(?:^|[\\/])(?:Users|home|root|tmp|private|mnt)[\\/]|[A-Za-z]:[\\/]|file:\/\//i;
const CREDENTIAL_VALUE_PATTERN = /^(?:Bearer|Basic)\s+|[a-z][a-z0-9+.-]*:\/\/[^/\s]*@|(?:ghp_|sk_live_|AKIA[0-9A-Z]{16})/i;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cloneJsonValue(value: unknown, seen: Map<object, unknown>): unknown {
    if (value === null || typeof value !== 'object') {
        return value;
    }
    const existing = seen.get(value);
    if (existing) {
        return existing;
    }
    if (Array.isArray(value)) {
        const result: unknown[] = [];
        seen.set(value, result);
        for (const entry of value) {
            result.push(cloneJsonValue(entry, seen));
        }
        return result;
    }
    const result: Record<string, unknown> = {};
    seen.set(value, result);
    for (const [key, entry] of Object.entries(value)) {
        result[key] = cloneJsonValue(entry, seen);
    }
    return result;
}

/** Deep clone a notebook document without mutating the input. */
export function snapshotDocument<T extends NotebookDocument>(document: T): T {
    return cloneJsonValue(document, new Map<object, unknown>()) as T;
}

function failure(readOnlyReason: string, warnings: readonly string[] = []): NotebookValidationFailure {
    return { valid: false, readOnlyReason, warnings };
}

function validateOutput(output: unknown, index: number): string | undefined {
    if (!isPlainObject(output)) {
        return `output ${index} is not an object`;
    }
    if (typeof output.output_type !== 'string' || output.output_type.length === 0) {
        return `output ${index} has no output_type`;
    }
    if (output.data !== undefined && !isPlainObject(output.data)) {
        return `output ${index} data must be an object`;
    }
    if (
        output.text !== undefined &&
        !(typeof output.text === 'string' || (Array.isArray(output.text) && output.text.every((line) => typeof line === 'string')))
    ) {
        return `output ${index} text must be a string or string array`;
    }
    if (
        output.traceback !== undefined &&
        !(Array.isArray(output.traceback) && output.traceback.every((line) => typeof line === 'string'))
    ) {
        return `output ${index} traceback must be a string array`;
    }
    if (output.metadata !== undefined && !isPlainObject(output.metadata)) {
        return `output ${index} metadata must be an object`;
    }
    return undefined;
}

function validateCell(cell: unknown, index: number, minor: number, seenIds: Set<string>, warnings: string[]): string | undefined {
    if (!isPlainObject(cell)) {
        return `cell ${index} is not an object`;
    }
    const cellType = cell.cell_type;
    if (cellType !== 'code' && cellType !== 'markdown' && cellType !== 'raw') {
        return `cell ${index} has an unsupported cell_type`;
    }
    const source = cell.source;
    const validSource = typeof source === 'string' || (Array.isArray(source) && source.every((line) => typeof line === 'string'));
    if (!validSource) {
        return `cell ${index} has a missing or invalid source`;
    }
    if (cell.metadata !== undefined && !isPlainObject(cell.metadata)) {
        return `cell ${index} metadata must be an object`;
    }
    if (cell.attachments !== undefined) {
        if (!isPlainObject(cell.attachments)) {
            return `cell ${index} attachments must be an object`;
        }
        for (const [name, attachment] of Object.entries(cell.attachments)) {
            if (!isPlainObject(attachment)) {
                return `cell ${index} attachment '${name}' must be an object`;
            }
        }
    }
    if (cell.id !== undefined) {
        if (typeof cell.id !== 'string' || !CELL_ID_PATTERN.test(cell.id)) {
            return `cell ${index} has an invalid id`;
        }
        if (seenIds.has(cell.id)) {
            warnings.push(`Cell ${index} duplicates id '${cell.id}'; ids are preserved unless explicitly regenerated.`);
        }
        seenIds.add(cell.id);
    } else if (minor >= 5) {
        return `cell ${index} is missing an id required by nbformat 4.${minor}`;
    }
    if (cellType === 'code') {
        if (!Array.isArray(cell.outputs)) {
            return `code cell ${index} is missing outputs`;
        }
        for (let outputIndex = 0; outputIndex < cell.outputs.length; outputIndex += 1) {
            const outputProblem = validateOutput(cell.outputs[outputIndex], outputIndex);
            if (outputProblem) {
                return `cell ${index} ${outputProblem}`;
            }
        }
        if (cell.execution_count !== undefined && cell.execution_count !== null) {
            if (typeof cell.execution_count !== 'number' || !Number.isInteger(cell.execution_count) || cell.execution_count < 0) {
                return `code cell ${index} has an invalid execution_count`;
            }
        }
    }
    return undefined;
}

/**
 * Validate a parsed nbformat root object. Older nbformat 4.x minors are
 * accepted, nbformat 4.5+ requires cell ids, and newer additive minors warn
 * while preserving unknown fields. Non-nbformat-4 documents fail closed.
 */
export function validateNotebookRoot(value: unknown): NotebookValidationResult {
    const warnings: string[] = [];
    if (!isPlainObject(value)) {
        return failure('Notebook root must be a JSON object.');
    }
    if (value.nbformat !== 4) {
        const format = value.nbformat === undefined ? 'missing' : String(value.nbformat);
        return failure(`Unsupported notebook nbformat (${format}); only nbformat 4 is supported.`, warnings);
    }
    const minor = value.nbformat_minor;
    if (typeof minor !== 'number' || !Number.isInteger(minor) || minor < 0) {
        return failure('Notebook nbformat_minor must be a non-negative integer.', warnings);
    }
    if (minor > MAX_SUPPORTED_MINOR) {
        warnings.push(`Notebook uses newer nbformat 4.${minor}; unknown additive fields are preserved but newer features may not render.`);
    }
    if (!isPlainObject(value.metadata)) {
        return failure('Notebook metadata must be a JSON object.', warnings);
    }
    if (!Array.isArray(value.cells)) {
        return failure('Notebook cells must be an array.', warnings);
    }
    const seenIds = new Set<string>();
    for (let index = 0; index < value.cells.length; index += 1) {
        const problem = validateCell(value.cells[index], index, minor, seenIds, warnings);
        if (problem) {
            return failure(`Malformed notebook: ${problem}.`, warnings);
        }
    }
    return { valid: true, nbformat: 4, nbformatMinor: minor, warnings };
}

/** Detect the structural line ending of JSON notebook text. */
export function detectNotebookNewline(text: string): '\n' | '\r\n' {
    return text.includes('\r\n') ? '\r\n' : '\n';
}

/**
 * Parse notebook JSON text without mutating or converting it. Invalid JSON and
 * malformed cell structures fail closed with a read-only reason.
 */
export function parseNotebookDocument(text: string): NotebookParseResult {
    if (typeof text !== 'string') {
        return failure('Notebook content must be text.', []);
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return failure(`Invalid notebook JSON: ${message.slice(0, 240)}`, []);
    }
    const validation = validateNotebookRoot(parsed);
    if (!validation.valid) {
        return { valid: false, readOnlyReason: validation.readOnlyReason, warnings: validation.warnings };
    }
    return {
        valid: true,
        document: parsed as NotebookDocument,
        sourceText: text,
        newline: detectNotebookNewline(text),
        nbformatMinor: validation.nbformatMinor,
        warnings: validation.warnings
    };
}

/** Serialize a notebook document as pretty JSON with an explicit newline style. */
export function serializeNotebookDocument(document: NotebookDocument, options?: NotebookSerializeOptions): string {
    const indent = options?.indent ?? 1;
    const serialized = JSON.stringify(document, null, indent);
    if (serialized === undefined) {
        throw new Error('Notebook document is not JSON serializable.');
    }
    return options?.newline === '\r\n' ? serialized.replace(/\n/g, '\r\n') : serialized;
}

/** Return the notebook's declared language, if present. */
export function getNotebookLanguage(document: unknown): string | undefined {
    if (!isPlainObject(document) || !isPlainObject(document.metadata)) {
        return undefined;
    }
    const metadata = document.metadata;
    const kernelspec = isPlainObject(metadata.kernelspec) ? metadata.kernelspec : undefined;
    const languageInfo = isPlainObject(metadata.language_info) ? metadata.language_info : undefined;
    const kernelLanguage =
        typeof kernelspec?.language === 'string' && kernelspec.language.trim().length > 0 ? kernelspec.language.trim() : undefined;
    if (kernelLanguage) {
        return kernelLanguage;
    }
    const infoName = typeof languageInfo?.name === 'string' && languageInfo.name.trim().length > 0 ? languageInfo.name.trim() : undefined;
    return infoName;
}

/** True when the notebook metadata declares a Python kernel/language. */
export function isSupportedPythonKernel(document: unknown): boolean {
    if (!isPlainObject(document) || !isPlainObject(document.metadata)) {
        return false;
    }
    const metadata = document.metadata;
    const kernelspec = isPlainObject(metadata.kernelspec) ? metadata.kernelspec : undefined;
    const languageInfo = isPlainObject(metadata.language_info) ? metadata.language_info : undefined;
    const kernelLanguage = typeof kernelspec?.language === 'string' ? kernelspec.language.trim().toLowerCase() : '';
    if (kernelLanguage) {
        return kernelLanguage === 'python' || kernelLanguage === 'python3';
    }
    const infoName = typeof languageInfo?.name === 'string' ? languageInfo.name.trim().toLowerCase() : '';
    if (infoName) {
        return infoName === 'python' || infoName === 'python3';
    }
    const kernelName = typeof kernelspec?.name === 'string' ? kernelspec.name.trim().toLowerCase() : '';
    return kernelName === 'python' || kernelName === 'python3' || kernelName.startsWith('python');
}

/** Explain why Python execution is refused for a document, if it is. */
export function getPythonExecutionBlockReason(document: unknown): string | undefined {
    if (isSupportedPythonKernel(document)) {
        return undefined;
    }
    const language = getNotebookLanguage(document) ?? 'unknown';
    return `Notebook language '${language}' is not Python; Python execution is disabled.`;
}

/** True for nbformat raw cells; raw cells stay recognizable and inert. */
export function isRawCell(cell: unknown): boolean {
    return isPlainObject(cell) && cell.cell_type === 'raw';
}

export function isCodeCell(cell: unknown): boolean {
    return isPlainObject(cell) && cell.cell_type === 'code';
}

export function isMarkdownCell(cell: unknown): boolean {
    return isPlainObject(cell) && cell.cell_type === 'markdown';
}

/** Cell ids in document order, with undefined for cells lacking an id. */
export function cellIds(document: NotebookDocument): Array<string | undefined> {
    if (!isPlainObject(document) || !Array.isArray(document.cells)) {
        return [];
    }
    return document.cells.map((cell) =>
        isPlainObject(cell) && typeof cell.id === 'string' && cell.id.trim().length > 0 ? cell.id : undefined
    );
}

/** True for a valid nbformat 4.5 cell id token. */
export function isValidCellId(id: string): boolean {
    return typeof id === 'string' && CELL_ID_PATTERN.test(id);
}

export type CellIdGenerator = (index: number, cell: NotebookCell, used: ReadonlySet<string>) => string;

function defaultCellId(index: number, used: ReadonlySet<string>): string {
    const base = `cell-${index + 1}`;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
        candidate = `${base}-${suffix}`;
        suffix += 1;
    }
    return candidate;
}

/**
 * Return a clone whose cells all have unique, valid nbformat 4.5 ids. Existing
 * unique ids and all non-id fields are preserved; missing, duplicate or invalid
 * ids receive generated ids. Call only for explicit duplication/edit actions.
 */
export function ensureUniqueCellIds(document: NotebookDocument, generateId?: CellIdGenerator): NotebookDocument {
    const copy = snapshotDocument(document);
    if (!Array.isArray(copy.cells)) {
        return copy;
    }
    const used = new Set<string>();
    for (let index = 0; index < copy.cells.length; index += 1) {
        const cell = copy.cells[index];
        if (!isPlainObject(cell)) {
            continue;
        }
        const existing = typeof cell.id === 'string' && isValidCellId(cell.id) && !used.has(cell.id) ? cell.id : undefined;
        if (existing) {
            used.add(existing);
            continue;
        }
        let candidate = generateId ? generateId(index, cell as NotebookCell, used) : defaultCellId(index, used);
        if (!isValidCellId(candidate) || used.has(candidate)) {
            candidate = defaultCellId(index, used);
        }
        cell.id = candidate;
        used.add(candidate);
    }
    return copy;
}

/**
 * Edit one cell's source while preserving the document, cell order, metadata,
 * attachments, outputs, unknown fields and ids. The input is never mutated.
 */
export function applySingleSourceEdit(document: NotebookDocument, cellIndex: number, source: string | readonly string[]): NotebookDocument {
    if (!isPlainObject(document) || !Array.isArray(document.cells)) {
        throw new Error('Notebook document has no cells array.');
    }
    if (!Number.isInteger(cellIndex) || cellIndex < 0 || cellIndex >= document.cells.length) {
        throw new RangeError(`Notebook cell index ${cellIndex} is out of range.`);
    }
    const normalizedSource =
        typeof source === 'string'
            ? source
            : Array.isArray(source) && source.every((line) => typeof line === 'string')
              ? [...source]
              : undefined;
    if (normalizedSource === undefined) {
        throw new TypeError('Notebook cell source must be a string or a string array.');
    }
    const copy = snapshotDocument(document);
    const cell = copy.cells[cellIndex];
    if (!isPlainObject(cell)) {
        throw new Error(`Notebook cell ${cellIndex} is malformed.`);
    }
    cell.source = normalizedSource;
    return copy;
}

/** Generate a portable, path-free standard Python kernel metadata hint. */
export function generatePortablePythonKernelMetadata(): PortablePythonKernelMetadata {
    return {
        kernelspec: {
            display_name: 'Python 3 (ipykernel)',
            language: 'python',
            name: 'python3'
        },
        language_info: {
            name: 'python'
        }
    };
}

function sanitizeProvenanceString(value: string): string | undefined {
    if (CONTROL_CHARACTER_PATTERN.test(value)) {
        return undefined;
    }
    if (ABSOLUTE_PATH_PATTERN.test(value) || MACHINE_PATH_FRAGMENT_PATTERN.test(value) || CREDENTIAL_VALUE_PATTERN.test(value)) {
        return undefined;
    }
    return value.length > MAX_PROVENANCE_STRING ? value.slice(0, MAX_PROVENANCE_STRING) : value;
}

function sanitizeProvenanceNode(value: unknown, depth: number, budget: { remaining: number }): unknown {
    if (budget.remaining <= 0 || depth > MAX_PROVENANCE_DEPTH) {
        return undefined;
    }
    budget.remaining -= 1;
    if (value === null || typeof value === 'boolean') {
        return value;
    }
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : undefined;
    }
    if (typeof value === 'string') {
        return sanitizeProvenanceString(value);
    }
    if (Array.isArray(value)) {
        const result: unknown[] = [];
        for (const entry of value.slice(0, MAX_PROVENANCE_ARRAY)) {
            if (budget.remaining <= 0) {
                break;
            }
            const sanitized = sanitizeProvenanceNode(entry, depth + 1, budget);
            if (sanitized !== undefined) {
                result.push(sanitized);
            }
        }
        return result;
    }
    if (isPlainObject(value)) {
        const result: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(value)) {
            if (!key || key.length > 128 || SENSITIVE_KEY_PATTERN.test(key)) {
                continue;
            }
            if (budget.remaining <= 0) {
                break;
            }
            const sanitized = sanitizeProvenanceNode(entry, depth + 1, budget);
            if (sanitized !== undefined) {
                result[key] = sanitized;
            }
        }
        return result;
    }
    return undefined;
}

/**
 * Keep only bounded, non-secret provenance values without machine paths.
 * Returns undefined when nothing safe remains.
 */
export function sanitizeOptionalProvenance(provenance: unknown): Record<string, unknown> | undefined {
    if (!isPlainObject(provenance)) {
        return undefined;
    }
    const sanitized = sanitizeProvenanceNode(provenance, 0, { remaining: MAX_PROVENANCE_NODES });
    if (!isPlainObject(sanitized) || Object.keys(sanitized).length === 0) {
        return undefined;
    }
    return sanitized;
}

export interface InjectOptionalProvenanceOptions {
    readonly version?: number;
}

/**
 * Inject optional namespaced, versioned provenance metadata. The document is
 * cloned; all other metadata and unknown fields are preserved.
 */
export function injectOptionalProvenance(
    document: NotebookDocument,
    provenance: unknown,
    options?: InjectOptionalProvenanceOptions
): NotebookDocument {
    const copy = snapshotDocument(document);
    const sanitized = sanitizeOptionalProvenance(provenance);
    if (!sanitized) {
        return copy;
    }
    const metadata = isPlainObject(copy.metadata) ? copy.metadata : {};
    const existingNamespace = isPlainObject(metadata[NUKE_NOTEBOOK_METADATA_NAMESPACE])
        ? (metadata[NUKE_NOTEBOOK_METADATA_NAMESPACE] as Record<string, unknown>)
        : {};
    copy.metadata = {
        ...metadata,
        [NUKE_NOTEBOOK_METADATA_NAMESPACE]: {
            ...existingNamespace,
            version: options?.version ?? NUKE_NOTEBOOK_PROVENANCE_VERSION,
            provenance: sanitized
        }
    };
    return copy;
}

/** Strip only the optional Nuke metadata namespace, preserving everything else. */
export function stripOptionalNukeMetadata(document: NotebookDocument): NotebookDocument {
    const copy = snapshotDocument(document);
    if (isPlainObject(copy.metadata) && Object.prototype.hasOwnProperty.call(copy.metadata, NUKE_NOTEBOOK_METADATA_NAMESPACE)) {
        delete copy.metadata[NUKE_NOTEBOOK_METADATA_NAMESPACE];
    }
    return copy;
}
