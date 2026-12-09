import * as React from '@theia/core/shared/react';
import { codicon } from '@theia/core/lib/browser';

/** Props for {@link DocsImagePreview}. */
export interface DocsImagePreviewProps {
    readonly src: string;
    readonly alt: string;
    readonly onClose: () => void;
}

/**
 * Full-widget image preview for a docs screenshot. The dialog closes on the
 * backdrop, the close button, or Escape, and returns focus to its trigger.
 */
export const DocsImagePreview = ({ src, alt, onClose }: DocsImagePreviewProps): React.ReactElement => {
    const closeRef = React.useRef<HTMLButtonElement>(null);

    React.useEffect(() => {
        closeRef.current?.focus();
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') {
                event.preventDefault();
                onClose();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [onClose]);

    return (
        <div
            className="nuke-docs-image-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label={alt.trim().length > 0 ? `Image preview: ${alt}` : 'Image preview'}
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) {
                    onClose();
                }
            }}
        >
            <button
                ref={closeRef}
                type="button"
                className="nuke-docs-image-lightbox-close"
                aria-label="Close image preview"
                onClick={onClose}
            >
                <i className={codicon('close')} aria-hidden="true" />
            </button>
            <img src={src} alt={alt} onMouseDown={(event) => event.stopPropagation()} />
            {alt.trim().length > 0 && <p className="nuke-docs-image-lightbox-caption">{alt}</p>}
        </div>
    );
};
