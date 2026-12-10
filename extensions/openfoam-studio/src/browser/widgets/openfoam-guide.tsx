import * as React from '@theia/core/shared/react';
import './openfoam-guide.css';

/** Props for {@link OpenFOAMGuide}. */
export interface OpenFOAMGuideProps {
    /** Codicon name without the `codicon-` prefix. */
    readonly icon: string;
    readonly title: string;
    readonly children: React.ReactNode;
    /** Optional numbered recipe. */
    readonly steps?: readonly string[];
}

/** Tinted "how to" banner used at the top of an OpenFOAM case flow. */
export const OpenFOAMGuide = ({ icon, title, children, steps }: OpenFOAMGuideProps): React.ReactElement => (
    <section className="openfoam-guide" role="note" aria-label={title}>
        <i className={`codicon codicon-${icon}`} aria-hidden="true" />
        <div className="openfoam-guide-body">
            <strong>{title}</strong>
            <p>{children}</p>
            {steps !== undefined && steps.length > 0 && (
                <ol>
                    {steps.map((step) => (
                        <li key={step}>{step}</li>
                    ))}
                </ol>
            )}
        </div>
    </section>
);
