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
 * Shared docs API URL construction.
 *
 * The docs backend sits under the IDE's page path (NukeLab serves the IDE
 * behind a stripped prefix), so URL builders must go through Theia's
 * {@link Endpoint} instead of an origin-rooted path.
 *
 * @module nuke-docs/browser
 */

import { Endpoint } from '@theia/core/lib/browser/endpoint';

/** Page location fields used to resolve the docs API base URL. */
export interface DocsApiLocation {
    protocol: string;
    host: string;
    pathname: string;
    search: string;
}

/** Resolve a docs API route relative to the current IDE page, optionally with a query string. */
export function docsApiUrl(path: string, query?: Readonly<Record<string, string>>, location?: DocsApiLocation): string {
    const endpoint = new Endpoint({ path }, location ?? self.location);
    const base = endpoint.getRestUrl().toString();
    if (query === undefined || Object.keys(query).length === 0) {
        return base;
    }
    return `${base}?${new URLSearchParams(query).toString()}`;
}
