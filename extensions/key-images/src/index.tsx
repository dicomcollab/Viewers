import { id } from './id';
import getPanelModule from './getPanelModule';
import getCommandsModule from './getCommandsModule';
import getToolbarModule from './getToolbarModule';
import getCustomizationModule from './getCustomizationModule';
import { promptLabelOnNewShape } from './labels/promptLabelOnNewShape';
import KeyImagesService from './services/KeyImagesService';
import { cancelViewportRegionSelection } from './utils/selectViewportRegion';

let stopLabelPrompt: (() => void) | undefined;

const keyImagesExtension = {
  id,
  preRegistration({ servicesManager }) {
    servicesManager.registerService(KeyImagesService.REGISTRATION);
  },
  getPanelModule,
  getCommandsModule,
  getToolbarModule,
  getCustomizationModule,
  onModeEnter({ servicesManager, commandsManager }) {
    stopLabelPrompt?.();
    stopLabelPrompt = promptLabelOnNewShape({ servicesManager, commandsManager });
  },
  onModeExit() {
    cancelViewportRegionSelection();
    stopLabelPrompt?.();
    stopLabelPrompt = undefined;
  },
};

export default keyImagesExtension;
