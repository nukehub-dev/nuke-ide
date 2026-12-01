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
 * FESTIM Package Requirements
 *
 * Single source of truth for Python package dependencies, consumed by health
 * checks, installation, and environment validation across the extension.
 * The package lists live in `./packages.json`; never inline them elsewhere.
 *
 * FEniCSx support is a conda range (`fenics-dolfinx >=0.8,<0.12` covering
 * the 0.10 and 0.11 lines), never version-string parsed in TypeScript:
 * capability differences (for example enclosure support) are probed in the
 * Python backend at runtime.
 *
 * @module festim-studio/common
 * @see {@link ./packages.json} for the underlying package definitions
 */

import { PackageDependency } from 'nuke-core/lib/common';

import * as packages from './packages.json';

/** Core packages required to generate and run FESTIM cases. */
export const FESTIM_CORE_PACKAGES: PackageDependency[] = packages.core;

/** Full package set verified by the FESTIM health check. */
export const FESTIM_HEALTH_PACKAGES: PackageDependency[] = packages.health;
