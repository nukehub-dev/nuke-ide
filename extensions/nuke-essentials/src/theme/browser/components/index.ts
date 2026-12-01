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

export { Logo, LogoSvgInner } from './logo';
export type { LogoProps } from './logo';
export { Tooltip, useTooltip } from './tooltip';
export { ColorPicker } from './color-picker';
export type { ColorPickerProps } from './color-picker';
export { NukeSelect } from './nuke-select';
export type { NukeSelectOption, NukeSelectProps } from './nuke-select';
export { NukeCheckbox } from './nuke-checkbox';
export type { NukeCheckboxProps } from './nuke-checkbox';
export { NukeSlider } from './nuke-slider';
export type { NukeSliderProps } from './nuke-slider';
export { NukeSearchInput } from './nuke-search-input';
export type { NukeSearchInputProps } from './nuke-search-input';
export { NukeSwitch } from './nuke-switch';
export type { NukeSwitchProps } from './nuke-switch';
export { NukeBadge } from './nuke-badge';
export type { NukeBadgeProps } from './nuke-badge';
export { SearchableMultiSelect } from './searchable-multi-select';
export type { SearchableMultiSelectProps, SearchableMultiSelectOption } from './searchable-multi-select';
export { NukeDialog } from './nuke-dialog';
export type { NukeDialogProps } from './nuke-dialog';
export { focusWrapIndex, focusableElements, isFocusableElement, useDialogFocusTrap } from './dialog-focus';
export type { DialogFocusTrapOptions } from './dialog-focus';
export { NukeToolbar, NukeToolbarGroup } from './nuke-toolbar';
export type { NukeToolbarProps, NukeToolbarGroupProps } from './nuke-toolbar';
export { NukeActionMenu } from './nuke-action-menu';
export type { NukeActionDescriptor, NukeActionMenuProps } from './nuke-action-menu';
export { availableNukeActionDescriptors, toNukeActionDescriptors } from './nuke-action-menu-model';
export type { NukeCommandActionLike } from './nuke-action-menu-model';
export { NukeAskAiButton, NukeAskAiMenu } from './nuke-ask-ai';
export type { NukeAskAiActionLike, NukeAskAiButtonProps, NukeAskAiMenuProps } from './nuke-ask-ai';
export {
    NUKE_ASK_AI_DEFAULT_GROUP,
    NUKE_ASK_AI_DEFAULT_ICON,
    compareNukeAskAiActions,
    groupNukeAskAiActions,
    isNukeAskAiActionDisabled,
    resolveNukeAskAiIconClass,
    resolveNukeAskAiLabel
} from './nuke-ask-ai-model';
export type { NukeAskAiGroup } from './nuke-ask-ai-model';
export { NukeChangeSetReview, NukePlanReview } from './nuke-plan-review';
export type { NukeChangeSetReviewProps, NukePlanReviewProps } from './nuke-plan-review';
export {
    NUKE_REVIEW_VALUE_MAX,
    flattenNukeReviewLeaves,
    formatNukeReviewConfirmation,
    formatNukeReviewValue,
    groupNukeReviewChanges,
    summarizeNukeReview,
    validationTransition
} from './nuke-plan-review-model';
export type {
    NukeReviewChangeKindLike,
    NukeReviewChangeLike,
    NukeReviewChangeSetLike,
    NukeReviewChangeView,
    NukeReviewConfirmationLike,
    NukeReviewField,
    NukeReviewFindingLike,
    NukeReviewPathGroup,
    NukeReviewPlanLike,
    NukeReviewProvenanceLike,
    NukeReviewStepLike,
    NukeReviewSummary,
    NukeReviewSummaryInput,
    NukeReviewValidationLike
} from './nuke-plan-review-model';
export { NukeRibbon, NukeRibbonSection } from './nuke-ribbon';
export type { NukeRibbonDensity, NukeRibbonItem, NukeRibbonProps, NukeRibbonSectionProps } from './nuke-ribbon';
export {
    RIBBON_DENSITY_HYSTERESIS,
    RIBBON_ICONS_MIN_WIDTH,
    RIBBON_INLINE_PIN_CAP,
    RIBBON_TILES_MIN_WIDTH,
    selectRibbonDensity,
    splitRibbonByPromotion,
    splitRibbonItems
} from './nuke-ribbon-model';
export type { RibbonItemSplit } from './nuke-ribbon-model';
export { NukeEmptyState } from './nuke-empty-state';
export type { NukeEmptyStateProps } from './nuke-empty-state';
export { NukeLoadingOverlay } from './nuke-loading-overlay';
export type { NukeLoadingOverlayProps } from './nuke-loading-overlay';
export { NukePanel } from './nuke-panel';
export type { NukePanelProps } from './nuke-panel';
export { NukeSection, NukeFormRow } from './nuke-form';
export type { NukeSectionProps, NukeFormRowProps } from './nuke-form';
export { ViewCube } from './view-cube';
export type { ViewCubeHandle, ViewCubeProps } from './view-cube';
export {
    VIEW_CUBE_AXES,
    VIEW_CUBE_BOX,
    VIEW_CUBE_CENTER,
    VIEW_CUBE_IDENTITY,
    VIEW_CUBE_KNOB,
    VIEW_CUBE_KNOB_DIAMETER,
    VIEW_CUBE_KNOB_NEGATIVE_DIAMETER,
    VIEW_CUBE_RADIUS,
    projectViewCube,
    rotateVectorByQuaternion,
    viewCubeAxisFamily,
    viewCubeKnobLabel,
    viewCubeSnapLabel
} from './view-cube-math';
export type {
    ViewCubeAxis,
    ViewCubeAxisId,
    ViewCubeOrientation,
    ViewCubeProjection,
    ViewCubeQuaternion,
    ViewCubeVector
} from './view-cube-math';
export { ViewerNavBar } from './viewer-nav-bar';
export type { ViewerNavBarProps } from './viewer-nav-bar';
export { VIEWER_NAV_ITEMS, isViewerNavAction } from './viewer-nav-actions';
export type { ViewerNavAction, ViewerNavItem } from './viewer-nav-actions';
export { ViewBadge } from './view-badge';
export type { ViewBadgeProps } from './view-badge';
