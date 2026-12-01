import { ContainerModule } from '@theia/core/shared/inversify';
import { bindViewContribution, WidgetFactory } from '@theia/core/lib/browser';
import { NukeCapabilityContribution } from 'nuke-core/lib/common/nuke-capability-protocol';
import { NukePromptActionContribution } from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import { DocsWidget } from './docs-widget';
import { DocsContribution } from './docs-contribution';
import { DocsCapabilityContribution } from './capabilities/docs-capabilities';
import { DocsPromptActions } from './capabilities/docs-prompt-actions';

import './style.css';

export default new ContainerModule((bind) => {
    bindViewContribution(bind, DocsContribution);

    bind(DocsWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue(({ container }) => ({
            id: DocsWidget.ID,
            createWidget: () => container.get(DocsWidget)
        }))
        .inSingletonScope();

    // Neutral read-only docs search/read; nuke-core binds the contribution provider.
    bind(DocsCapabilityContribution).toSelf().inSingletonScope();
    bind(NukeCapabilityContribution).toService(DocsCapabilityContribution);

    // Declarative learning actions; the optional nuke-ai bridge executes chat, never this extension.
    bind(DocsPromptActions).toSelf().inSingletonScope();
    bind(NukePromptActionContribution).toService(DocsPromptActions);
});
