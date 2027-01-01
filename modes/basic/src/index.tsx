import update from 'immutability-helper';
import { ToolbarService, utils } from '@ohif/core';

import initToolGroups from './initToolGroups';
import toolbarButtons from './toolbarButtons';
import { id } from './id';

const { TOOLBAR_SECTIONS } = ToolbarService;
const { structuredCloneWithFunctions } = utils;

/**
 * Define non-imaging modalities.
 * This can be used to exclude modes which have only these modalities,
 * or it can be used to not display thumbnails for some of these.
 * This list used to include SM, for whole slide imaging, but this is now supported
 * by cornerstone.  Others of these may get added.
 */
export const NON_IMAGE_MODALITIES = ['ECG', 'SEG', 'RTSTRUCT', 'RTPLAN', 'PR', 'SR', 'DOC'];

export const ohif = {
  layout: '@ohif/extension-default.layoutTemplateModule.viewerLayout',
  sopClassHandler: '@ohif/extension-default.sopClassHandlerModule.stack',
  thumbnailList: '@ohif/extension-default.panelModule.seriesList',
  wsiSopClassHandler:
    '@ohif/extension-cornerstone.sopClassHandlerModule.DicomMicroscopySopClassHandler',
};

export const cornerstone = {
  measurements: '@ohif/extension-cornerstone.panelModule.panelMeasurement',
  segmentation: '@ohif/extension-cornerstone.panelModule.panelSegmentation',
  cineSettings: '@ohif/extension-cornerstone.panelModule.panelCineSettings',
  viewport: '@ohif/extension-cornerstone.viewportModule.cornerstone',
};

export const keyimages = {
  panel: '@ohif/extension-key-images.panelModule.keyImages',
};

export const dicomsr = {
  sopClassHandler: '@ohif/extension-cornerstone-dicom-sr.sopClassHandlerModule.dicom-sr',
  sopClassHandler3D: '@ohif/extension-cornerstone-dicom-sr.sopClassHandlerModule.dicom-sr-3d',
  viewport: '@ohif/extension-cornerstone-dicom-sr.viewportModule.dicom-sr',
};

export const dicomvideo = {
  sopClassHandler: '@ohif/extension-dicom-video.sopClassHandlerModule.dicom-video',
  viewport: '@ohif/extension-dicom-video.viewportModule.dicom-video',
};

export const dicompdf = {
  sopClassHandler: '@ohif/extension-dicom-pdf.sopClassHandlerModule.dicom-pdf',
  viewport: '@ohif/extension-dicom-pdf.viewportModule.dicom-pdf',
};

export const dicomSeg = {
  sopClassHandler: '@ohif/extension-cornerstone-dicom-seg.sopClassHandlerModule.dicom-seg',
  viewport: '@ohif/extension-cornerstone-dicom-seg.viewportModule.dicom-seg',
};

export const dicomPmap = {
  sopClassHandler: '@ohif/extension-cornerstone-dicom-pmap.sopClassHandlerModule.dicom-pmap',
  viewport: '@ohif/extension-cornerstone-dicom-pmap.viewportModule.dicom-pmap',
};

export const dicomRT = {
  viewport: '@ohif/extension-cornerstone-dicom-rt.viewportModule.dicom-rt',
  sopClassHandler: '@ohif/extension-cornerstone-dicom-rt.sopClassHandlerModule.dicom-rt',
};

export const extensionDependencies = {
  // Can derive the versions at least process.env.from npm_package_version
  '@ohif/extension-default': '^3.0.0',
  '@ohif/extension-cornerstone': '^3.0.0',
  '@ohif/extension-key-images': '^3.0.0',
  '@ohif/extension-cornerstone-dicom-sr': '^3.0.0',
  '@ohif/extension-cornerstone-dicom-seg': '^3.0.0',
  '@ohif/extension-cornerstone-dicom-pmap': '^3.0.0',
  '@ohif/extension-cornerstone-dicom-rt': '^3.0.0',
  '@ohif/extension-dicom-pdf': '^3.0.1',
  '@ohif/extension-dicom-video': '^3.0.1',
};

export const sopClassHandlers = [
  dicomvideo.sopClassHandler,
  dicomSeg.sopClassHandler,
  dicomPmap.sopClassHandler,
  ohif.sopClassHandler,
  ohif.wsiSopClassHandler,
  dicompdf.sopClassHandler,
  dicomsr.sopClassHandler3D,
  dicomsr.sopClassHandler,
  dicomRT.sopClassHandler,
];

/**
 * Indicate this is a valid mode if:
 *   - it contains at least one of the modeModalities
 *   - it contains all of the array value in modeModalities
 * Otherwise, if modeModalities is not defined:
 *   - it contains at least one modality other than the nonModeMOdalities.
 */
export function isValidMode({ modalities }) {
  const modalities_list = modalities.split('\\');

  if (this.modeModalities?.length) {
    for (const modeModality of this.modeModalities) {
      if (Array.isArray(modeModality) && modeModality.every(m => modalities.indexOf(m) !== -1)) {
        return { valid: true, description: `Matches ${modeModality.join(', ')}` };
      } else if (modalities.indexOf(modeModality)) {
        return { valid: true, description: `Matches ${modeModality}` };
      }
    }
    return {
      valid: false,
      description: `None of the mode modalities match: ${JSON.stringify(this.modeModalities)}`,
    };
  }

  return {
    valid: !!modalities_list.find(modality => this.nonModeModalities.indexOf(modality) === -1),
    description: `The mode does not support studies that ONLY include the following modalities: ${this.nonModeModalities.join(', ')}`,
  };
}

export function onModeEnter({
  servicesManager,
  extensionManager,
  commandsManager,
  panelService,
  segmentationService,
}: withAppTypes) {
  const { measurementService, toolbarService, toolGroupService, customizationService } =
    servicesManager.services;

  measurementService.clearMeasurements();

  // Initialize viewport action state with default action
  if (!window.ohifViewportActionState) {
    window.ohifViewportActionState = {};
  }
  window.ohifViewportActionState.activeAction = 'rotate-right'; // Set default action

  // Init Default and SR ToolGroups (customizationService provides mouse bindings from preferences/cookies)
  initToolGroups(extensionManager, toolGroupService, commandsManager, customizationService);

  // Name drawn shapes, and show the name on the image (and so in key images).
  commandsManager.run('showLabelsOnShapes');
  customizationService.setCustomizations([
    '@ohif/extension-key-images.customizationModule.findingLabels',
  ]);

  toolbarService.register(this.toolbarButtons);

  // Detect iframe mode
  const isIframeMode = (() => {
    try {
      return window.self !== window.top;
    } catch (e) {
      return true;
    }
  })();

  // Phones/tablets: compact bottom-bar tool set (same detection as ViewerLayout).
  const isMobileLayout = (() => {
    if (typeof window === 'undefined') {
      return false;
    }
    const withinWidth = window.matchMedia('(max-width: 1024px)').matches;
    if (!withinWidth) {
      return false;
    }
    const isIPad =
      /iPad/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (isIPad) {
      return true;
    }
    return window.matchMedia('(hover: none), (pointer: coarse)').matches;
  })();

  // Prefer iframe sections when embedded; else mobile bottom-bar set; else desktop header set.
  const sectionsToUse = isIframeMode
    ? this.iframeToolbarSections
    : isMobileLayout && this.mobileToolbarSections
      ? this.mobileToolbarSections
      : this.toolbarSections;

  for (const [key, section] of Object.entries(sectionsToUse)) {
    toolbarService.updateSection(key, section);
  }

  // Mobile: force 1×1 + minimal viewport overlays (patient name moves to header).
  if (isMobileLayout) {
    try {
      commandsManager.runCommand('setViewportGridLayout', {
        numRows: 1,
        numCols: 1,
      });
    } catch {
      /* layout may not be ready yet; ViewerLayout retries */
    }

    customizationService.setCustomizations({
      'viewportOverlay.topLeft': { $set: [] },
      'viewportOverlay.topRight': { $set: [] },
      'viewportOverlay.bottomLeft': {
        $set: [
          {
            id: 'WindowLevel',
            inheritsFrom: 'ohif.overlayItem.windowLevel',
          },
        ],
      },
      'viewportOverlay.bottomRight': {
        $set: [
          {
            id: 'InstanceNumber',
            inheritsFrom: 'ohif.overlayItem.instanceNumber',
          },
        ],
      },
    });
  }

  if (!this.enableSegmentationEdit) {
    customizationService.setCustomizations({
      'panelSegmentation.disableEditing': {
        $set: true,
      },
    });
  }

  // // ActivatePanel event trigger for when a segmentation or measurement is added.
  // // Do not force activation so as to respect the state the user may have left the UI in.
  if (this.activatePanelTrigger) {
    this._activatePanelTriggersSubscriptions = [
      ...panelService.addActivatePanelTriggers(
        cornerstone.segmentation,
        [
          {
            sourcePubSubService: segmentationService,
            sourceEvents: [segmentationService.EVENTS.SEGMENTATION_ADDED],
          },
        ],
        true
      ),
      ...panelService.addActivatePanelTriggers(
        cornerstone.measurements,
        [
          {
            sourcePubSubService: measurementService,
            sourceEvents: [
              measurementService.EVENTS.MEASUREMENT_ADDED,
              measurementService.EVENTS.RAW_MEASUREMENT_ADDED,
            ],
          },
        ],
        true
      ),
      true,
    ];
  }
}

export function onModeExit({ servicesManager }: withAppTypes) {
  const {
    toolGroupService,
    syncGroupService,
    segmentationService,
    cornerstoneViewportService,
    uiDialogService,
    uiModalService,
  } = servicesManager.services;

  this._activatePanelTriggersSubscriptions.forEach(sub => sub.unsubscribe());
  this._activatePanelTriggersSubscriptions.length = 0;

  // Clean up viewport action state
  if (window.ohifViewportActionState) {
    window.ohifViewportActionState.activeAction = null;
  }

  uiDialogService.hideAll();
  uiModalService.hide();
  toolGroupService.destroy();
  syncGroupService.destroy();
  segmentationService.destroy();
  cornerstoneViewportService.destroy();
}

// '|' starts a new pill group in the header toolbar (see TOOLBAR_GROUP_SEPARATOR in extension-default)
export const toolbarSections = {
  [TOOLBAR_SECTIONS.primary]: [
    'WindowLevel',
    'Pan',
    'ZoomTools',
    '|',
    'RotateTools',
    'MeasurementTools',
    '|',
    'Layout',
    'StackScroll',
    'Cine',
    'Crosshairs',
    'TrackballRotate',
    '|',
    'KeyImageTools',
    'DownloadStudy',
    'Reset',
    'MoreTools',
  ],

  [TOOLBAR_SECTIONS.secondary]: ['HangingProtocol'],

  [TOOLBAR_SECTIONS.viewportActionMenu.topLeft]: ['orientationMenu', 'dataOverlayMenu'],

  [TOOLBAR_SECTIONS.viewportActionMenu.bottomMiddle]: ['AdvancedRenderingControls'],

  AdvancedRenderingControls: [
    'windowLevelMenuEmbedded',
    'voiManualControlMenu',
    'Colorbar',
    'opacityMenu',
    'thresholdMenu',
  ],

  [TOOLBAR_SECTIONS.viewportActionMenu.topRight]: [
    'modalityLoadBadge',
    'trackingStatus',
    'navigationComponent',
  ],

  [TOOLBAR_SECTIONS.viewportActionMenu.bottomLeft]: ['windowLevelMenu'],

  WindowLevelTools: ['WindowLevel', 'invert'],

  ZoomTools: ['ZoomIn', 'Zoom', 'Magnify', 'ZoomOut'],

  RotateTools: ['DynamicRotateAction', 'rotate-left', 'flipHorizontal', 'flipVertical'],

  // First entry is the button's main click: the whole image, as before.
  KeyImageTools: ['AddKeyImage', 'CaptureKeyImageRegion'],

  MeasurementTools: [
    'Length',
    'Bidirectional',
    'ArrowAnnotate',
    'EllipticalROI',
    'RectangleROI',
    'CircleROI',
    'PlanarFreehandROI',
    'SplineROI',
    'LivewireContour',
  ],

  MoreTools: [
    'Capture',
    'invert',
    'ImageSliceSync',
    'ReferenceLines',
    'ImageOverlayViewer',
    'Probe',
    'Angle',
    'CobbAngle',
    'CalibrationLine',
    'TagBrowser',
    'AdvancedMagnify',
    'UltrasoundDirectionalTool',
    'WindowLevelRegion',
    'SegmentLabelTool',
  ],
};

// Mobile/tablet PWA — max 5 essentials + More (labels shown in MobileBottomToolbar)
export const mobileToolbarSections = {
  [TOOLBAR_SECTIONS.primary]: [
    'WindowLevel',
    'Pan',
    'Zoom',
    'MeasurementTools',
    'AddKeyImage',
    'MoreTools',
  ],

  [TOOLBAR_SECTIONS.secondary]: ['HangingProtocol'],

  [TOOLBAR_SECTIONS.viewportActionMenu.topLeft]: ['orientationMenu', 'dataOverlayMenu'],

  [TOOLBAR_SECTIONS.viewportActionMenu.bottomMiddle]: ['AdvancedRenderingControls'],

  AdvancedRenderingControls: [
    'windowLevelMenuEmbedded',
    'voiManualControlMenu',
    'Colorbar',
    'opacityMenu',
    'thresholdMenu',
  ],

  [TOOLBAR_SECTIONS.viewportActionMenu.topRight]: [
    'modalityLoadBadge',
    'trackingStatus',
    'navigationComponent',
  ],

  [TOOLBAR_SECTIONS.viewportActionMenu.bottomLeft]: ['windowLevelMenu'],

  WindowLevelTools: ['WindowLevel', 'invert'],

  ZoomTools: ['ZoomIn', 'Zoom', 'Magnify', 'ZoomOut'],

  RotateTools: ['rotate-right', 'rotate-left', 'flipHorizontal', 'flipVertical'],

  MeasurementTools: [
    'Length',
    'Bidirectional',
    'ArrowAnnotate',
    'EllipticalROI',
    'RectangleROI',
    'CircleROI',
    'PlanarFreehandROI',
    'SplineROI',
    'LivewireContour',
  ],

  MoreTools: [
    'ZoomIn',
    'ZoomOut',
    'Cine',
    'Reset',
    'Layout',
    'StackScroll',
    'Crosshairs',
    'TrackballRotate',
    'rotate-right',
    'rotate-left',
    'flipHorizontal',
    'flipVertical',
    'Capture',
    'CaptureKeyImageRegion',
    'DownloadStudy',
    'invert',
    'Magnify',
    'ImageSliceSync',
    'ReferenceLines',
    'ImageOverlayViewer',
    'Probe',
    'Angle',
    'CobbAngle',
    'CalibrationLine',
    'TagBrowser',
    'AdvancedMagnify',
    'UltrasoundDirectionalTool',
    'WindowLevelRegion',
    'SegmentLabelTool',
  ],
};

// Iframe toolbar — compact primary bar; HP/cine live on the strip below the header
export const iframeToolbarSections = {
  [TOOLBAR_SECTIONS.primary]: [
    'WindowLevel',
    'Pan',
    'Zoom',
    'ZoomIn',
    'ZoomOut',
    '|',
    'MeasurementTools',
    'RotateTools',
    '|',
    'Layout',
    'StackScroll',
    'Crosshairs',
    'Reset',
    '|',
    'KeyImageTools',
    'DownloadStudy',
    'MoreTools',
  ],

  [TOOLBAR_SECTIONS.secondary]: ['HangingProtocol'],

  [TOOLBAR_SECTIONS.viewportActionMenu.topLeft]: ['orientationMenu', 'dataOverlayMenu'],

  [TOOLBAR_SECTIONS.viewportActionMenu.bottomMiddle]: ['AdvancedRenderingControls'],

  AdvancedRenderingControls: [
    'windowLevelMenuEmbedded',
    'voiManualControlMenu',
    'Colorbar',
    'opacityMenu',
    'thresholdMenu',
  ],

  [TOOLBAR_SECTIONS.viewportActionMenu.topRight]: [
    'modalityLoadBadge',
    'trackingStatus',
    'navigationComponent',
  ],

  [TOOLBAR_SECTIONS.viewportActionMenu.bottomLeft]: ['windowLevelMenu'],

  WindowLevelTools: ['WindowLevel', 'invert'],

  ZoomTools: ['ZoomIn', 'Zoom', 'Magnify', 'ZoomOut'],

  RotateTools: ['rotate-right', 'rotate-left', 'flipHorizontal', 'flipVertical'],

  KeyImageTools: ['AddKeyImage', 'CaptureKeyImageRegion'],

  MeasurementTools: [
    'Length',
    'Bidirectional',
    'ArrowAnnotate',
    'EllipticalROI',
    'RectangleROI',
    'CircleROI',
    'PlanarFreehandROI',
    'SplineROI',
    'LivewireContour',
  ],

  MoreTools: [
    'Cine',
    'TrackballRotate',
    'invert',
    'Capture',
    'Magnify',
    'ImageSliceSync',
    'ReferenceLines',
    'ImageOverlayViewer',
    'Probe',
    'Angle',
    'CobbAngle',
    'CalibrationLine',
    'TagBrowser',
    'AdvancedMagnify',
    'UltrasoundDirectionalTool',
    'WindowLevelRegion',
    'SegmentLabelTool',
  ],
};

export const basicLayout = {
  id: ohif.layout,
  props: {
    leftPanels: [ohif.thumbnailList],
    leftPanelResizable: true,
    rightPanels: [
      keyimages.panel,
      cornerstone.segmentation,
      cornerstone.measurements,
    ],
    // Key Images are a primary workflow; keep the right panel open by default
    rightPanelClosed: false,
    rightPanelResizable: true,
    viewports: [
      {
        namespace: cornerstone.viewport,
        displaySetsToDisplay: [
          ohif.sopClassHandler,
          dicomvideo.sopClassHandler,
          ohif.wsiSopClassHandler,
        ],
      },
      {
        namespace: dicomsr.viewport,
        displaySetsToDisplay: [dicomsr.sopClassHandler, dicomsr.sopClassHandler3D],
      },
      {
        namespace: dicompdf.viewport,
        displaySetsToDisplay: [dicompdf.sopClassHandler],
      },
      {
        namespace: dicomSeg.viewport,
        displaySetsToDisplay: [dicomSeg.sopClassHandler],
      },
      {
        namespace: dicomPmap.viewport,
        displaySetsToDisplay: [dicomPmap.sopClassHandler],
      },
      {
        namespace: dicomRT.viewport,
        displaySetsToDisplay: [dicomRT.sopClassHandler],
      },
    ],
  },
};

export function layoutTemplate() {
  return structuredCloneWithFunctions(this.layoutInstance);
}

export const basicRoute = {
  path: 'basic',
  layoutTemplate,
  layoutInstance: basicLayout,
};

export const modeInstance = {
  // TODO: We're using this as a route segment
  // We should not be.
  id,
  routeName: 'basic',
  // Don't hide this by default - see the registration later to hide the basic
  // instance by default.
  hide: false,
  displayName: 'Non-Longitudinal Basic',
  _activatePanelTriggersSubscriptions: [],
  toolbarSections,
  iframeToolbarSections,
  mobileToolbarSections,

  /**
   * Lifecycle hooks
   */
  onModeEnter,
  onModeExit,
  validationTags: {
    study: [],
    series: [],
  },

  isValidMode,
  routes: [basicRoute],
  extensions: extensionDependencies,
  // Auto: 1×1 default for all modalities; US with 2 image series → 1×2; US with 3+ → 2×2.
  // A single US instance (even with SR reports) stays 1×1 unless Frame Distribution is enabled.
  // allModality1x1 must be first so non-US studies fall back to 1×1 (not 2×2) when no protocol matches.
  hangingProtocol: ['allModality1x1', 'allModality1x2', 'allModality2x2'],
  // Order is important in sop class handlers when two handlers both use
  // the same sop class under different situations.  In that case, the more
  // general handler needs to come last.  For this case, the dicomvideo must
  // come first to remove video transfer syntax before ohif uses images
  sopClassHandlers,
  toolbarButtons,
  enableSegmentationEdit: false,
  nonModeModalities: NON_IMAGE_MODALITIES,
};

/**
 * Creates a mode on this object, using immutability-helper to apply changes
 * from modeConfiguration into the modeInstance.
 */
export function modeFactory({ modeConfiguration }) {
  let modeInstance = this.modeInstance;
  if (modeConfiguration) {
    modeInstance = update(modeInstance, modeConfiguration);
  }
  return modeInstance;
}

export const mode = {
  id,
  modeFactory,
  modeInstance: { ...modeInstance, hide: true },
  extensionDependencies,
};

export default mode;
export { initToolGroups, toolbarButtons };
