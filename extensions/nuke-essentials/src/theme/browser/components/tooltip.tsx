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

import * as React from '@theia/core/shared/react';
import * as ReactDOM from '@theia/core/shared/react-dom';

interface TooltipProps {
    content: string;
    children: React.ReactNode;
    position?: 'top' | 'bottom' | 'left' | 'right';
    delay?: number;
    /**
     * Stretch the wrapper to the container width instead of hugging the
     * content: for full-width rows (the viewer color-legend bar) whose
     * inner flex layout needs the whole line — a hugging wrapper collapses
     * `flex: 1` children (the gradient) to zero width. The tooltip then
     * anchors centered on the row.
     */
    stretch?: boolean;
}

type TooltipPosition = 'top' | 'bottom' | 'left' | 'right';

/**
 * Viewport-aware anchor: flip the requested side when the anchor sits close
 * to that viewport edge (right-area sidebars always overflow `right`), then
 * clamp so the fixed tooltip can never be cut out by the window edge.
 */
function resolveTooltipPlacement(rect: DOMRect, position: TooltipPosition): { x: number; y: number; position: TooltipPosition } {
    const margin = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let effective = position;
    // Preemptive flip: a `right` tooltip anchored in the right third of the
    // viewport (the right sidebar) would extend past the window edge, so
    // show it on the left instead (and mirror for the other sides).
    if (position === 'right' && rect.right + 160 > vw) {
        effective = 'left';
    } else if (position === 'left' && rect.left - 160 < 0) {
        effective = 'right';
    } else if (position === 'top' && rect.top - 48 < 0) {
        effective = 'bottom';
    } else if (position === 'bottom' && rect.bottom + 48 > vh) {
        effective = 'top';
    }
    let x = rect.left + rect.width / 2;
    let y = rect.top;
    switch (effective) {
        case 'top':
            y = rect.top - margin;
            break;
        case 'bottom':
            y = rect.bottom + margin;
            break;
        case 'left':
            x = rect.left - margin;
            y = rect.top + rect.height / 2;
            break;
        case 'right':
            x = rect.right + margin;
            y = rect.top + rect.height / 2;
            break;
    }
    return {
        x: Math.min(Math.max(x, margin), Math.max(vw - margin, margin)),
        y: Math.min(Math.max(y, margin), Math.max(vh - margin, margin)),
        position: effective
    };
}

interface TooltipAnchorRect {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
    readonly right: number;
    readonly bottom: number;
}

/** Rendered-box edges for an anchor point under each side's CSS transform. */
function tooltipBoxEdges(
    x: number,
    y: number,
    side: TooltipPosition,
    tipWidth: number,
    tipHeight: number
): { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number } {
    switch (side) {
        case 'bottom':
            return { left: x - tipWidth / 2, top: y, right: x + tipWidth / 2, bottom: y + tipHeight };
        case 'left':
            return { left: x - tipWidth, top: y - tipHeight / 2, right: x, bottom: y + tipHeight / 2 };
        case 'right':
            return { left: x, top: y - tipHeight / 2, right: x + tipWidth, bottom: y + tipHeight / 2 };
        default:
            return { left: x - tipWidth / 2, top: y - tipHeight, right: x + tipWidth / 2, bottom: y };
    }
}

/**
 * Final placement once the rendered tooltip size is known: prefer the requested
 * side, flip to the opposite side when it overflows less, then shift the anchor
 * so the whole box sits inside the viewport margins. The anchor-only clamp in
 * `resolveTooltipPlacement` cannot guarantee this (transforms extend the box
 * well past the anchor point for long content). Pure; exported for tests.
 */
export function resolveVisibleTooltipPlacement(
    rect: TooltipAnchorRect,
    position: TooltipPosition,
    tipWidth: number,
    tipHeight: number,
    vw: number,
    vh: number
): { x: number; y: number; position: TooltipPosition } {
    const margin = 8;
    const anchorFor = (side: TooltipPosition): { x: number; y: number } => {
        switch (side) {
            case 'bottom':
                return { x: rect.left + rect.width / 2, y: rect.bottom + margin };
            case 'left':
                return { x: rect.left - margin, y: rect.top + rect.height / 2 };
            case 'right':
                return { x: rect.right + margin, y: rect.top + rect.height / 2 };
            default:
                return { x: rect.left + rect.width / 2, y: rect.top - margin };
        }
    };
    const overflowFor = (side: TooltipPosition): number => {
        const anchor = anchorFor(side);
        const box = tooltipBoxEdges(anchor.x, anchor.y, side, tipWidth, tipHeight);
        return Math.max(0, margin - box.left, box.right - (vw - margin), margin - box.top, box.bottom - (vh - margin));
    };
    const opposite: Record<TooltipPosition, TooltipPosition> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
    const preferredOverflow = overflowFor(position);
    const side = preferredOverflow === 0 || overflowFor(opposite[position]) >= preferredOverflow ? position : opposite[position];
    let { x, y } = anchorFor(side);
    let box = tooltipBoxEdges(x, y, side, tipWidth, tipHeight);
    if (box.left < margin) {
        x += margin - box.left;
        box = tooltipBoxEdges(x, y, side, tipWidth, tipHeight);
    }
    if (box.right > vw - margin) {
        x -= box.right - (vw - margin);
        box = tooltipBoxEdges(x, y, side, tipWidth, tipHeight);
    }
    if (box.top < margin) {
        y += margin - box.top;
        box = tooltipBoxEdges(x, y, side, tipWidth, tipHeight);
    }
    if (box.bottom > vh - margin) {
        y -= box.bottom - (vh - margin);
    }
    return { x, y, position: side };
}

export const Tooltip: React.FC<TooltipProps> = ({ content, children, position = 'top', delay = 300, stretch = false }) => {
    const [visible, setVisible] = React.useState(false);
    const [coords, setCoords] = React.useState<{ x: number; y: number } | null>(null);
    const [effectivePosition, setEffectivePosition] = React.useState<TooltipPosition>(position);
    const timerRef = React.useRef<NodeJS.Timeout | null>(null);
    const childRef = React.useRef<HTMLSpanElement>(null);
    const anchorRectRef = React.useRef<TooltipAnchorRect | null>(null);
    const tipRef = React.useRef<HTMLDivElement>(null);

    const showTooltip = () => {
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
            if (childRef.current) {
                const rect = childRef.current.getBoundingClientRect();
                anchorRectRef.current = rect;
                const placement = resolveTooltipPlacement(rect, position);
                setEffectivePosition(placement.position);
                setCoords({ x: placement.x, y: placement.y });
                setVisible(true);
            }
        }, delay);
    };

    const hideTooltip = () => {
        if (timerRef.current) clearTimeout(timerRef.current);
        setVisible(false);
    };

    React.useEffect(() => {
        return () => {
            if (timerRef.current) clearTimeout(timerRef.current);
        };
    }, []);

    // Second placement pass with the measured box size (offsetWidth/Height are
    // layout sizes, unaffected by the fade-in scale transform): flip or shift
    // so the whole tooltip stays inside the viewport. Runs before paint.
    React.useLayoutEffect(() => {
        if (!visible || !tipRef.current || !anchorRectRef.current || !coords) {
            return;
        }
        const placement = resolveVisibleTooltipPlacement(
            anchorRectRef.current,
            position,
            tipRef.current.offsetWidth,
            tipRef.current.offsetHeight,
            window.innerWidth,
            window.innerHeight
        );
        if (placement.position !== effectivePosition || placement.x !== coords.x || placement.y !== coords.y) {
            setEffectivePosition(placement.position);
            setCoords({ x: placement.x, y: placement.y });
        }
    }, [visible]);

    // Hide the tooltip when the page (or any scrolling container) scrolls or
    // the window resizes: the anchor coordinates are computed at show time and
    // would otherwise float over unrelated content.
    React.useEffect(() => {
        if (!visible) return;
        const hide = () => setVisible(false);
        window.addEventListener('scroll', hide, true);
        window.addEventListener('resize', hide);
        return () => {
            window.removeEventListener('scroll', hide, true);
            window.removeEventListener('resize', hide);
        };
    }, [visible]);

    const tooltipElement =
        visible && coords ? (
            <div
                ref={tipRef}
                className={`nuke-tooltip nuke-tooltip-${effectivePosition}`}
                role="tooltip"
                style={{
                    position: 'fixed',
                    left: coords.x,
                    top: coords.y,
                    zIndex: 99999
                }}
            >
                {content}
            </div>
        ) : null;

    return (
        <>
            <span
                ref={childRef}
                onMouseEnter={showTooltip}
                onMouseLeave={hideTooltip}
                onFocus={(event) => {
                    // Keyboard focus earns the hint; a mouse click focuses the
                    // control too, but its hover state already covers that.
                    if ((event.target as HTMLElement).matches(':focus-visible')) {
                        showTooltip();
                    }
                }}
                onBlur={hideTooltip}
                onMouseDown={hideTooltip}
                // Hug the anchored content: in stretchy flex-column containers a
                // plain inline span inflates to the full container width, which
                // would position the tooltip against that inflated rect instead
                // of the actual control. `stretch` opts out for full-width rows
                // (viewer color legend) whose inner flex layout needs the line.
                style={
                    stretch
                        ? { display: 'block', width: '100%', maxWidth: '100%' }
                        : { display: 'inline-flex', alignItems: 'center', width: 'fit-content', maxWidth: '100%' }
                }
            >
                {children}
            </span>
            {tooltipElement && ReactDOM.createPortal(tooltipElement, document.body)}
        </>
    );
};

// Simple hook-based tooltip for easier use with existing elements
export const useTooltip = (content: string, position: TooltipPosition = 'top') => {
    const [visible, setVisible] = React.useState(false);
    const [coords, setCoords] = React.useState({ x: 0, y: 0 });
    const [effectivePosition, setEffectivePosition] = React.useState<TooltipPosition>(position);
    const timerRef = React.useRef<NodeJS.Timeout | null>(null);
    const anchorRectRef = React.useRef<TooltipAnchorRect | null>(null);
    const tipRef = React.useRef<HTMLDivElement>(null);

    const showForElement = React.useCallback(
        (currentTarget: HTMLElement) => {
            if (timerRef.current) clearTimeout(timerRef.current);
            timerRef.current = setTimeout(() => {
                if (!currentTarget?.isConnected) return;
                const rect = currentTarget.getBoundingClientRect();
                anchorRectRef.current = rect;
                const placement = resolveTooltipPlacement(rect, position);
                setEffectivePosition(placement.position);
                setCoords({ x: placement.x, y: placement.y });
                setVisible(true);
            }, 300);
        },
        [position]
    );
    const onMouseEnter = (e: React.MouseEvent) => showForElement(e.currentTarget as HTMLElement);

    const onMouseLeave = React.useCallback(() => {
        if (timerRef.current) clearTimeout(timerRef.current);
        setVisible(false);
    }, []);

    React.useEffect(() => {
        return () => {
            if (timerRef.current) clearTimeout(timerRef.current);
        };
    }, []);

    // Measured-box placement pass (see Tooltip): flip/shift fully inside the
    // viewport before paint. Layout sizes ignore the fade-in scale transform.
    React.useLayoutEffect(() => {
        if (!visible || !tipRef.current || !anchorRectRef.current) {
            return;
        }
        const placement = resolveVisibleTooltipPlacement(
            anchorRectRef.current,
            position,
            tipRef.current.offsetWidth,
            tipRef.current.offsetHeight,
            window.innerWidth,
            window.innerHeight
        );
        if (placement.position !== effectivePosition || placement.x !== coords.x || placement.y !== coords.y) {
            setEffectivePosition(placement.position);
            setCoords({ x: placement.x, y: placement.y });
        }
    }, [visible]);

    // Hide the tooltip when the page (or any scrolling container) scrolls or
    // the window resizes: the anchor coordinates are computed at show time.
    React.useEffect(() => {
        if (!visible) return;
        const hide = () => setVisible(false);
        window.addEventListener('scroll', hide, true);
        window.addEventListener('resize', hide);
        return () => {
            window.removeEventListener('scroll', hide, true);
            window.removeEventListener('resize', hide);
        };
    }, [visible]);

    const tooltipElement = visible
        ? ReactDOM.createPortal(
              <div
                  ref={tipRef}
                  role="tooltip"
                  className={`nuke-tooltip nuke-tooltip-${effectivePosition}`}
                  style={{
                      position: 'fixed',
                      left: coords.x,
                      top: coords.y,
                      zIndex: 99999
                  }}
              >
                  {content}
              </div>,
              document.body
          )
        : null;

    return { onMouseEnter, onMouseLeave, showForElement, tooltipElement };
};
