// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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
 * Display formatting for New Project template parameters.
 *
 * Formatting is presentation-only: the dialog keeps the exact typed number
 * as the stored parameter value and only re-expresses it for display.
 * Finite values use the shared `formatSignificant` house style (plain
 * decimals in the mid-range, trimmed scientific notation outside it, so a
 * tritium source of `1e18` reads as `1e+18` instead of a bare integer).
 *
 * @module festim-studio/browser/widgets/new-project
 */

import { formatSignificant } from '../../../common/units';

/** Decimal or scientific-notation text a parameter field may commit. */
const DECIMAL_PARAMETER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

/** Format a stored parameter value for display (`''` when non-finite). */
export function formatTemplateParameterValue(value: number): string {
    return Number.isFinite(value) ? formatSignificant(value) : '';
}

/**
 * Parse parameter field text back to the exact stored number. Empty,
 * partial (`1e`), grouped, or otherwise malformed text returns `undefined`
 * so the caller can leave the stored value untouched while typing.
 */
export function parseTemplateParameterValue(text: string): number | undefined {
    const trimmed = text.trim();
    if (!DECIMAL_PARAMETER.test(trimmed)) {
        return undefined;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : undefined;
}
