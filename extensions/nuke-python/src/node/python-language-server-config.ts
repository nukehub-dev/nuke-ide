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
 * Conservative detection of workspace Pyright/BasedPyright configuration that
 * would override the selected Core Python target.
 *
 * `pyrightconfig.json` and `pyproject.toml` (`[tool.basedpyright]` /
 * `[tool.pyright]`) can set `venvPath`/`venv`; the language server gives those
 * files precedence over the injected `python.pythonPath`. When such an
 * override is present the backend refuses the session/document instead of
 * silently claiming the selected target was used. Workspace files are read
 * with a strict size cap and never written.
 *
 * @module nuke-python/node
 */

import * as fs from 'fs';
import * as path from 'path';
import { isPathInside, realpathDirectory } from './python-process-utils';

export const PYTHON_LANGUAGE_SERVER_TARGET_OVERRIDE_MESSAGE =
    'Workspace language server configuration overrides the selected Python target. ' +
    'Remove venvPath/venv overrides from pyrightconfig.json or pyproject.toml to use the selected environment.';

export interface PythonLanguageServerConfigOverride {
    kind: 'pyrightconfig.json' | 'pyproject.toml';
    path: string;
    /** Extra config file reached through a pyrightconfig `extends` chain, when applicable. */
    via?: string;
}

const MAX_CONFIG_BYTES = 512 * 1024;
const MAX_ANCESTOR_DIRECTORIES = 64;
const MAX_EXTENDS_DEPTH = 4;
const MAX_JSON_NODES = 20_000;
const OVERRIDE_KEYS = new Set(['venvPath', 'venv']);

async function readBoundedConfig(filePath: string): Promise<string | undefined> {
    try {
        const stat = await fs.promises.stat(filePath);
        if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) {
            return undefined;
        }
        return await fs.promises.readFile(filePath, 'utf8');
    } catch {
        return undefined;
    }
}

function hasNonEmptyOverrideValue(value: unknown): boolean {
    if (value === undefined || value === null || value === false) {
        return false;
    }
    if (typeof value === 'string') {
        return value.trim().length > 0;
    }
    return true;
}

function jsonHasVenvOverride(value: unknown): boolean {
    let visited = 0;
    const stack: unknown[] = [value];
    while (stack.length > 0 && visited < MAX_JSON_NODES) {
        const current = stack.pop();
        visited += 1;
        if (Array.isArray(current)) {
            for (const entry of current) {
                stack.push(entry);
            }
        } else if (current && typeof current === 'object') {
            const record = current as Record<string, unknown>;
            for (const [key, entry] of Object.entries(record)) {
                if (OVERRIDE_KEYS.has(key) && hasNonEmptyOverrideValue(entry)) {
                    return true;
                }
                if (entry && typeof entry === 'object') {
                    stack.push(entry);
                }
            }
        }
    }
    return false;
}

async function pyrightConfigOverrides(filePath: string, depth: number, seen: Set<string>, allowedRoot: string): Promise<boolean> {
    if (depth > MAX_EXTENDS_DEPTH) {
        return false;
    }
    let canonical: string;
    try {
        canonical = await fs.promises.realpath(filePath);
    } catch {
        return false;
    }
    if (!isPathInside(allowedRoot, canonical)) {
        return true;
    }
    if (seen.has(canonical)) {
        return false;
    }
    seen.add(canonical);
    let stat: fs.Stats;
    try {
        stat = await fs.promises.stat(canonical);
    } catch {
        return false;
    }
    if (!stat.isFile()) {
        return false;
    }
    if (stat.size > MAX_CONFIG_BYTES) {
        return true;
    }
    const content = await readBoundedConfig(canonical);
    if (content === undefined) {
        return false;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(content);
    } catch {
        return false;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return false;
    }
    if (jsonHasVenvOverride(parsed)) {
        return true;
    }
    const extendsValue = (parsed as Record<string, unknown>).extends;
    const extendsEntries = Array.isArray(extendsValue) ? extendsValue : [extendsValue];
    for (const entry of extendsEntries) {
        if (typeof entry !== 'string' || entry.trim().length === 0) {
            continue;
        }
        const resolved = path.resolve(path.dirname(canonical), entry);
        if (await pyrightConfigOverrides(resolved, depth + 1, seen, allowedRoot)) {
            return true;
        }
    }
    return false;
}

function stripTomlComment(line: string): string {
    let quote: '"' | "'" | undefined;
    for (let index = 0; index < line.length; index += 1) {
        const character = line[index];
        if (quote) {
            if (character === quote && line[index - 1] !== '\\') {
                quote = undefined;
            }
            continue;
        }
        if (character === '"' || character === "'") {
            quote = character;
        } else if (character === '#') {
            return line.slice(0, index);
        }
    }
    return line;
}

function tomlAssignmentIsNonEmpty(rawValue: string): boolean {
    const value = rawValue.trim();
    if (value.length === 0) {
        return false;
    }
    if (value === '""' || value === "''") {
        return false;
    }
    if (value.startsWith('"') || value.startsWith("'")) {
        const quote = value[0];
        const closing = value.indexOf(quote, 1);
        const inner = closing >= 0 ? value.slice(1, closing) : value.slice(1);
        return inner.trim().length > 0;
    }
    return !value.startsWith('#');
}

/** Detect `venvPath`/`venv` overrides in `[tool.basedpyright]` or `[tool.pyright]`. */
export function pyprojectOverridesSelectedTarget(content: string): boolean {
    const lines = content.split(/\r?\n/);
    let section = '';
    for (const rawLine of lines) {
        const line = stripTomlComment(rawLine);
        const trimmed = line.trim();
        if (!trimmed) {
            continue;
        }
        const table = /^\[+\s*([^\]]+?)\s*\]+$/.exec(trimmed);
        if (table) {
            section = table[1].replace(/["']/g, '').trim().toLowerCase();
            continue;
        }
        if (section === 'tool' && /^\s*"?\s*(?:basedpyright|pyright)\s*=/.test(line)) {
            const body = line.slice(line.indexOf('=') + 1);
            const inline = /(?:^|[,{])\s*(?:"(venvPath|venv)"|'(venvPath|venv)'|(venvPath|venv))\s*=\s*([^,}]+)/g;
            let match: RegExpExecArray | null;
            while ((match = inline.exec(body)) !== null) {
                if (tomlAssignmentIsNonEmpty(match[4])) {
                    return true;
                }
            }
        }
        const assignment = /^\s*(?:"(venvPath|venv)"|'(venvPath|venv)'|(venvPath|venv))\s*=\s*(.*)$/.exec(line);
        if (!assignment) {
            continue;
        }
        const key = assignment[1] ?? assignment[2] ?? assignment[3];
        const value = assignment[4];
        if (!OVERRIDE_KEYS.has(key) || !tomlAssignmentIsNonEmpty(value)) {
            continue;
        }
        if (section === 'tool.basedpyright' || section === 'tool.pyright') {
            return true;
        }
        if (section === 'tool' && /\b(?:basedpyright|pyright)\b/.test(trimmed.slice(0, trimmed.indexOf('=')))) {
            return true;
        }
    }
    return false;
}

async function findOverrideInDirectory(
    directory: string,
    seen: Set<string>,
    allowedRoot: string
): Promise<PythonLanguageServerConfigOverride | undefined> {
    const pyrightConfig = path.join(directory, 'pyrightconfig.json');
    if (await pyrightConfigOverrides(pyrightConfig, 0, seen, allowedRoot)) {
        return { kind: 'pyrightconfig.json', path: pyrightConfig };
    }
    const pyproject = path.join(directory, 'pyproject.toml');
    let stat: fs.Stats | undefined;
    try {
        stat = await fs.promises.stat(pyproject);
    } catch {
        stat = undefined;
    }
    if (stat && stat.isFile()) {
        if (stat.size > MAX_CONFIG_BYTES) {
            return { kind: 'pyproject.toml', path: pyproject };
        }
        const content = await readBoundedConfig(pyproject);
        if (content !== undefined && pyprojectOverridesSelectedTarget(content)) {
            return { kind: 'pyproject.toml', path: pyproject };
        }
    }
    return undefined;
}

/**
 * Walk from `startDirectory` up to `workspaceRoot` checking for interpreter
 * overrides in Pyright/BasedPyright configuration files.
 */
export async function findPythonLanguageServerInterpreterOverride(
    startDirectory: string,
    workspaceRoot: string
): Promise<PythonLanguageServerConfigOverride | undefined> {
    if (
        typeof startDirectory !== 'string' ||
        typeof workspaceRoot !== 'string' ||
        !path.isAbsolute(startDirectory) ||
        !path.isAbsolute(workspaceRoot)
    ) {
        return undefined;
    }
    const realRoot = (await realpathDirectory(workspaceRoot)) ?? path.resolve(workspaceRoot);
    let current = (await realpathDirectory(startDirectory)) ?? path.resolve(startDirectory);
    if (!isPathInside(realRoot, current, true)) {
        return undefined;
    }
    const seen = new Set<string>();
    for (let depth = 0; depth < MAX_ANCESTOR_DIRECTORIES; depth += 1) {
        const override = await findOverrideInDirectory(current, seen, realRoot);
        if (override) {
            return override;
        }
        if (current === realRoot) {
            return undefined;
        }
        const parent = path.dirname(current);
        if (parent === current) {
            return undefined;
        }
        current = parent;
    }
    return undefined;
}

/** Resolve the directory to check for a document path inside the workspace. */
export function configSearchDirectoryForDocument(realFilePath: string, workspaceRoot: string): string {
    const file = path.resolve(realFilePath);
    const root = path.resolve(workspaceRoot);
    if (!isPathInside(root, file)) {
        return root;
    }
    return path.dirname(file);
}
