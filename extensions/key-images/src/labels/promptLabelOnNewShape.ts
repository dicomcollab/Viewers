import { eventTarget } from '@cornerstonejs/core';
import { annotation as csAnnotation, Enums } from '@cornerstonejs/tools';

export const PROMPT_ON_SHAPE_CUSTOMIZATION = 'findingLabels.promptOnShape';

/** Shapes that outline something. Lines and angles are left as plain measurements. */
const SHAPE_TOOLS = [
  'RectangleROI',
  'EllipticalROI',
  'CircleROI',
  'PlanarFreehandROI',
  'SplineROI',
  'LivewireContour',
];

/**
 * Asks what a shape is once the user has finished drawing it, in modes that
 * turn the customization on. Returns a function that stops listening.
 */
export function promptLabelOnNewShape({ servicesManager, commandsManager }): () => void {
  const { customizationService, measurementService } = servicesManager.services;
  // Only shapes drawn now: loaded ones also complete again when they are edited.
  const drawing = new Set<string>();

  const onAdded = event => {
    const { annotation } = event.detail;
    if (SHAPE_TOOLS.includes(annotation?.metadata?.toolName)) {
      drawing.add(annotation.annotationUID);
    }
  };

  const onCompleted = event => {
    const { annotation } = event.detail;
    const uid = annotation?.annotationUID;
    if (
      !drawing.delete(uid) ||
      annotation.data?.label ||
      !customizationService.getCustomization(PROMPT_ON_SHAPE_CUSTOMIZATION)
    ) {
      return;
    }

    // After the other listeners have added the shape to the measurement list.
    window.setTimeout(() => {
      if (csAnnotation.state.getAnnotation(uid) && measurementService.getMeasurement(uid)) {
        commandsManager.run('setMeasurementLabel', { uid });
      }
    }, 0);
  };

  eventTarget.addEventListener(Enums.Events.ANNOTATION_ADDED, onAdded);
  eventTarget.addEventListener(Enums.Events.ANNOTATION_COMPLETED, onCompleted);

  return () => {
    eventTarget.removeEventListener(Enums.Events.ANNOTATION_ADDED, onAdded);
    eventTarget.removeEventListener(Enums.Events.ANNOTATION_COMPLETED, onCompleted);
  };
}
