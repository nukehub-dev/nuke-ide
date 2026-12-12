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

import * as React from 'react';
import { codicon } from '@theia/core/lib/browser/widgets/widget';
import { NukeSelect, Tooltip } from 'nuke-essentials/lib/theme/browser/components';

interface TimeStepControlsProps {
    count: number;
    index: number;
    label: string;
    disabled?: boolean;
    onChange(index: number): void;
    onFit?(): void;
    children?: React.ReactNode;
}

export function TimeStepControls({ count, index, label, disabled, onChange, onFit, children }: TimeStepControlsProps): React.ReactElement {
    const atFirst = index <= 0;
    const atLast = index >= count - 1;
    const [playing, setPlaying] = React.useState(false);
    const [speed, setSpeed] = React.useState(1);
    const indexRef = React.useRef(index);
    indexRef.current = index;
    const onChangeRef = React.useRef(onChange);
    onChangeRef.current = onChange;
    const manualChange = (next: number): void => {
        setPlaying(false);
        onChange(next);
    };
    React.useEffect(() => {
        if (!playing || disabled || count <= 1) {
            return undefined;
        }
        const timer = window.setInterval(
            () => {
                const next = indexRef.current + 1;
                onChangeRef.current(next >= count ? 0 : next);
            },
            Math.round(500 / speed)
        );
        return () => window.clearInterval(timer);
    }, [playing, disabled, count, speed]);
    React.useEffect(() => {
        if (disabled || count <= 1) {
            setPlaying(false);
        }
    }, [disabled, count]);
    return (
        <div className="openmc-output-viewer-header openmc-output-viewer-step-row">
            <Tooltip content={playing ? 'Pause playback' : 'Play through the exported times'} position="bottom">
                <button
                    className="theia-button secondary openmc-output-viewer-step-button"
                    aria-label={playing ? 'Pause time series' : 'Play time series'}
                    onClick={() => setPlaying((current) => !current)}
                    disabled={disabled || count <= 1}
                >
                    <i className={codicon(playing ? 'debug-pause' : 'play')}></i>
                </button>
            </Tooltip>
            <NukeSelect
                className="openmc-output-viewer-step-speed"
                triggerClassName="openmc-output-viewer-step-speed-trigger"
                ariaLabel="Playback speed"
                value={String(speed)}
                options={[
                    { value: '0.5', label: '0.5×' },
                    { value: '1', label: '1×' },
                    { value: '2', label: '2×' },
                    { value: '4', label: '4×' }
                ]}
                onChange={(value) => setSpeed(Number(value))}
                disabled={disabled || count <= 1}
            />
            <Tooltip content="First step" position="bottom">
                <button
                    className="theia-button secondary openmc-output-viewer-step-button"
                    aria-label="First step"
                    onClick={() => manualChange(0)}
                    disabled={disabled || atFirst}
                >
                    <i className={codicon('arrow-left')}></i>
                </button>
            </Tooltip>
            <Tooltip content="Previous step" position="bottom">
                <button
                    className="theia-button secondary openmc-output-viewer-step-button"
                    aria-label="Previous step"
                    onClick={() => manualChange(index - 1)}
                    disabled={disabled || atFirst}
                >
                    <i className={codicon('chevron-left')}></i>
                </button>
            </Tooltip>
            <input
                type="range"
                min={0}
                max={count - 1}
                step={1}
                value={index}
                onChange={(e) => manualChange(Number(e.target.value))}
                disabled={disabled}
                aria-label="Time step"
                aria-valuetext={label}
            />
            <Tooltip content="Next step" position="bottom">
                <button
                    className="theia-button secondary openmc-output-viewer-step-button"
                    aria-label="Next step"
                    onClick={() => manualChange(index + 1)}
                    disabled={disabled || atLast}
                >
                    <i className={codicon('chevron-right')}></i>
                </button>
            </Tooltip>
            <Tooltip content="Last step" position="bottom">
                <button
                    className="theia-button secondary openmc-output-viewer-step-button"
                    aria-label="Last step"
                    onClick={() => manualChange(count - 1)}
                    disabled={disabled || atLast}
                >
                    <i className={codicon('arrow-right')}></i>
                </button>
            </Tooltip>
            <span className="openmc-output-viewer-step-label">{label}</span>
            {children}
            {onFit && (
                <Tooltip content="Fit the view to the current step" position="bottom">
                    <button
                        className="theia-button secondary openmc-output-viewer-step-button"
                        aria-label="Fit view"
                        onClick={onFit}
                        disabled={disabled}
                    >
                        <i className={codicon('screen-full')}></i>
                    </button>
                </Tooltip>
            )}
        </div>
    );
}
