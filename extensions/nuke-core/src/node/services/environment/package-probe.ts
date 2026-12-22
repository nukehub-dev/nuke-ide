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

import type { PackageDependency } from '../../../common/nuke-core-protocol';
import { runProbe } from './utils/probe';

// Keep native extensions isolated from each other. Try all fallbacks in one interpreter,
// passing the module and distribution names as data. Imports can print their own output.
const RESULT_PREFIX = 'NUKE_PACKAGE_RESULT=';
const PROBE = `
import importlib, json, sys
name, module = sys.argv[1:]
loaded = False
try:
    package = importlib.import_module(module)
    loaded = True
    version = str(package.__version__)
except (Exception, SystemExit):
    try:
        from importlib.metadata import version as metadata_version
        version = metadata_version(name)
    except Exception:
        version = "installed (version unknown)" if loaded else None
print("\\n${RESULT_PREFIX}" + json.dumps(version))
`;

/** Bound concurrent native imports across all callers of the singleton EnvironmentService. */
export class PackageProbe {
    private readonly pending = new Map<string, Promise<string | undefined>>();
    private readonly waiting: Array<() => void> = [];
    private slots = 2;

    /** Share only overlapping work. A subsequent check after an install always probes again. */
    version(python: string, pkg: PackageDependency): Promise<string | undefined> {
        const module = pkg.submodule ? `${pkg.name}.${pkg.submodule}` : pkg.name;
        const key = JSON.stringify([python, pkg.name, module]);
        const existing = this.pending.get(key);
        if (existing) {
            return existing;
        }
        const task = this.check(python, pkg.name, module).finally(() => {
            if (this.pending.get(key) === task) {
                this.pending.delete(key);
            }
        });
        this.pending.set(key, task);
        return task;
    }

    clear(): void {
        this.pending.clear();
    }

    private async check(python: string, name: string, module: string): Promise<string | undefined> {
        if (this.slots === 0) {
            await new Promise<void>((resolve) => this.waiting.push(resolve));
        } else {
            this.slots--;
        }
        try {
            const output = await runProbe(python, ['-c', PROBE, name, module]);
            const line = output
                .split(/\r?\n/)
                .reverse()
                .find((value) => value.startsWith(RESULT_PREFIX));
            if (line !== undefined) {
                const version: unknown = JSON.parse(line.slice(RESULT_PREFIX.length));
                return typeof version === 'string' ? version : undefined;
            }
        } catch {
            // An unavailable interpreter, failed import process or malformed response affects only this package.
        } finally {
            const next = this.waiting.shift();
            if (next) {
                next();
            } else {
                this.slots++;
            }
        }
        return undefined;
    }
}
