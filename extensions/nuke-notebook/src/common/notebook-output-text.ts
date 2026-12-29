// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { ERROR_MIME, STDERR_MIME, STDOUT_MIME } from './nuke-notebook-protocol';

export interface RawStructuredError {
    readonly name?: string;
    readonly message?: string;
    readonly traceback?: string | readonly string[];
}

export function structuredFromUnknown(value: unknown): RawStructuredError | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return undefined;
    }
    const record = value as Record<string, unknown>;
    const name = firstString(record.ename, record.name, record.type);
    const message = firstString(record.evalue, record.message);
    const tracebackValue = record.traceback !== undefined ? record.traceback : record.stack;
    let traceback: string | readonly string[] | undefined;
    if (typeof tracebackValue === 'string') {
        traceback = tracebackValue;
    } else if (Array.isArray(tracebackValue)) {
        const lines = tracebackValue.filter((entry): entry is string => typeof entry === 'string');
        if (lines.length > 0) {
            traceback = lines;
        }
    }
    if (!name && !message && traceback === undefined) {
        return undefined;
    }
    return {
        ...(name ? { name } : {}),
        ...(message ? { message } : {}),
        ...(traceback !== undefined ? { traceback } : {})
    };
}

function firstString(...values: unknown[]): string | undefined {
    for (const value of values) {
        if (typeof value === 'string' && value.trim().length > 0) {
            return value;
        }
    }
    return undefined;
}

export function parseStructuredError(text: string): RawStructuredError | undefined {
    const trimmed = text.trim();
    if (trimmed.startsWith('{')) {
        try {
            const parsed: unknown = JSON.parse(trimmed);
            const structured = structuredFromUnknown(parsed);
            if (structured) {
                return structured;
            }
        } catch {
            // Fall through to plain traceback text.
        }
    }
    return undefined;
}

/** Strip terminal styling and hyperlink controls, keeping the visible text and line breaks. */
export function stripTerminalFormatting(text: string): string {
    return text
        .replace(/(?:\u001b\]|\u009d)[^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)/g, '')
        .replace(/(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g, '')
        .replace(/\u001b/g, '');
}

/** Format a decoded, size-checked item for passive display and copying. */
export function formatNotebookOutputText(mime: string, text: string): string {
    // IPython's object-address fallback can be the only surviving representation
    // after active MIME removal. Never inspect HTML, JavaScript or the cell source.
    if (mime === 'text/plain' && text.length < 150) {
        if (/^<IPython\.lib\.display\.IFrame (?:object )?at 0x[0-9a-f]+>$/i.test(text)) {
            return 'Embedded frame blocked. Notebook does not load external pages. Open the source URL in your browser.';
        }
        if (/^<cadquery\.(?:cq\.Workplane|assembly\.Assembly|occ_impl\.shapes\.\w+) (?:object )?at 0x[0-9a-f]+>$/i.test(text)) {
            return 'No CadQuery mesh was saved. Run this cell again in a new Nuke Notebook kernel with CadQuery installed.';
        }
    }
    if (mime !== ERROR_MIME) {
        return mime === STDOUT_MIME || mime === STDERR_MIME ? stripTerminalFormatting(text) : text;
    }
    const error = parseStructuredError(text);
    if (!error) {
        return stripTerminalFormatting(text);
    }
    const raw = typeof error.traceback === 'string' ? error.traceback : (error.traceback?.join('\n') ?? '');
    const trace = stripTerminalFormatting(raw)
        .replace(/^-{5,}\r?\n/, '')
        .trimEnd();
    const summary = stripTerminalFormatting([error.name, error.message].filter(Boolean).join(': ')).trim();
    if (!trace || trace === error.message) {
        return summary || trace;
    }
    // IPython normally includes the exception in the last line. Some
    // kernels send only stack frames and keep the exception separately.
    if (!summary || trace === summary || trace.endsWith('\n' + summary)) {
        return trace;
    }
    return trace + '\n' + summary;
}
