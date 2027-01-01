import React from 'react';
import FindingLabelPicker from './labels/FindingLabelPicker';
import { PROMPT_ON_SHAPE_CUSTOMIZATION } from './labels/promptLabelOnNewShape';

/**
 * `findingLabels` is opt-in: a mode applies it with setCustomizations, so modes
 * that do not use key images keep the standard labelling behaviour.
 */
function getCustomizationModule({ servicesManager }) {
  const getActiveModality = () => {
    const { viewportGridService, displaySetService } = servicesManager.services;
    const viewportId = viewportGridService.getActiveViewportId();
    const [displaySetUID] = viewportGridService.getDisplaySetsUIDsForViewport(viewportId) || [];
    return displaySetService.getDisplaySetByUID(displaySetUID)?.Modality;
  };

  const LabellingComponent = props => (
    <FindingLabelPicker
      {...props}
      modality={getActiveModality()}
    />
  );

  return [
    {
      name: 'findingLabels',
      value: {
        // Any value here routes labelling through 'ui.labellingComponent'.
        measurementLabels: { $set: { items: [], exclusive: false } },
        'ui.labellingComponent': { $set: LabellingComponent },
        [PROMPT_ON_SHAPE_CUSTOMIZATION]: { $set: true },
      },
    },
  ];
}

export default getCustomizationModule;
