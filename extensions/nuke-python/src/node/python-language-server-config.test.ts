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

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    configSearchDirectoryForDocument,
    findPythonLanguageServerInterpreterOverride,
    pyprojectOverridesSelectedTarget
} from './python-language-server-config';

const tempDirs: string[] = [];

function makeTempDir(): string {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-python-lsp-config-')));
    tempDirs.push(dir);
    return dir;
}

afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

describe('Python language server workspace config guard', () => {
    it('detects pyproject venv overrides only in Pyright/BasedPyright tool tables', () => {
        expect(pyprojectOverridesSelectedTarget('[tool.basedpyright]\nvenvPath = "."\nvenv = "venv"\n')).toBe(true);
        expect(pyprojectOverridesSelectedTarget('[tool.pyright]\n"venv" = "myenv"\n')).toBe(true);
        expect(pyprojectOverridesSelectedTarget('[tool.pyright]\nvenv = "" # empty\n')).toBe(false);
        expect(pyprojectOverridesSelectedTarget('[tool]\nbasedpyright = { venvPath = ".", venv = "venv" }\n')).toBe(true);
        expect(pyprojectOverridesSelectedTarget('[tool.ruff]\nvenv = "other"\n')).toBe(false);
        expect(pyprojectOverridesSelectedTarget('[tool.basedpyright.analysis]\nvenv = "nested"\n')).toBe(false);
        expect(pyprojectOverridesSelectedTarget('[tool.basedpyright]\nreportMissingImports = "none"\n')).toBe(false);
        expect(pyprojectOverridesSelectedTarget('# [tool.basedpyright] venv = "x"\n[tool.basedpyright]\n')).toBe(false);
    });

    it('finds root, nested, and extended interpreter overrides without touching unrelated files', async () => {
        const root = makeTempDir();
        const workspace = path.join(root, 'workspace');
        const nested = path.join(workspace, 'packages', 'sub');
        fs.mkdirSync(nested, { recursive: true });
        const cleanPyproject = path.join(workspace, 'pyproject.toml');
        fs.writeFileSync(cleanPyproject, '[tool.ruff]\nline-length = 100\n', 'utf8');
        await expect(findPythonLanguageServerInterpreterOverride(workspace, workspace)).resolves.toBeUndefined();

        fs.writeFileSync(path.join(workspace, 'pyrightconfig.json'), '{"venvPath": ".", "venv": "venv"}\n', 'utf8');
        await expect(findPythonLanguageServerInterpreterOverride(workspace, workspace)).resolves.toMatchObject({
            kind: 'pyrightconfig.json'
        });
        await expect(findPythonLanguageServerInterpreterOverride(nested, workspace)).resolves.toMatchObject({
            kind: 'pyrightconfig.json'
        });
        fs.rmSync(path.join(workspace, 'pyrightconfig.json'));

        const shared = path.join(workspace, 'shared-config.json');
        fs.writeFileSync(shared, '{"venv": "other-env"}\n', 'utf8');
        fs.writeFileSync(path.join(nested, 'pyrightconfig.json'), '{"extends": "../../shared-config.json"}\n', 'utf8');
        await expect(findPythonLanguageServerInterpreterOverride(nested, workspace)).resolves.toMatchObject({
            kind: 'pyrightconfig.json'
        });
        fs.rmSync(path.join(nested, 'pyrightconfig.json'));
        fs.rmSync(shared);

        fs.writeFileSync(path.join(nested, 'pyproject.toml'), '[tool.basedpyright]\nvenvPath = "."\nvenv = "nested-env"\n', 'utf8');
        await expect(findPythonLanguageServerInterpreterOverride(workspace, workspace)).resolves.toBeUndefined();
        await expect(findPythonLanguageServerInterpreterOverride(nested, workspace)).resolves.toMatchObject({
            kind: 'pyproject.toml'
        });
        expect(configSearchDirectoryForDocument(path.join(nested, 'a.py'), workspace)).toBe(nested);
        expect(configSearchDirectoryForDocument(path.join(workspace, 'a.py'), workspace)).toBe(workspace);
    });

    it('fails closed for pyrightconfig extends outside the trusted workspace', async () => {
        const root = makeTempDir();
        const workspace = path.join(root, 'workspace');
        fs.mkdirSync(workspace, { recursive: true });
        const outside = path.join(root, 'outside.json');
        fs.writeFileSync(outside, '{"reportMissingImports": "none"}\n', 'utf8');
        fs.writeFileSync(path.join(workspace, 'pyrightconfig.json'), `{"extends": "../outside.json"}\n`, 'utf8');
        await expect(findPythonLanguageServerInterpreterOverride(workspace, workspace)).resolves.toMatchObject({
            kind: 'pyrightconfig.json'
        });
    });
});
