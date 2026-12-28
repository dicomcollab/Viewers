import { StackViewport } from '@cornerstonejs/core';

type ImageDataOptions = {
  numberOfComponents: number;
  pixelArray: ArrayLike<number>;
};

type PatchedPrototype = {
  __ohifColorRangePreset?: boolean;
  createVTKImageData: (options: ImageDataOptions) => {
    getPointData: () => {
      getScalars: () => {
        setRange: (range: { min: number; max: number }, component: number) => void;
      };
    };
  };
};

/**
 * vtk searches the first image of every viewport for its smallest and largest value, to choose
 * the number format of the texture. For 8-bit colour the result changes nothing: the texture is
 * always 8 bit and colour images have a fixed window. The search still took 150-300 ms per tile
 * on the main thread, just before the first picture. So these images get the full range up front.
 */
function presetColorPixelRange(): void {
  const proto = StackViewport.prototype as unknown as PatchedPrototype;
  if (proto.__ohifColorRangePreset) {
    return;
  }
  proto.__ohifColorRangePreset = true;

  const { createVTKImageData } = proto;
  proto.createVTKImageData = function (options) {
    const imageData = createVTKImageData.call(this, options);
    const { numberOfComponents, pixelArray } = options;

    if (
      numberOfComponents >= 3 &&
      (pixelArray instanceof Uint8Array || pixelArray instanceof Uint8ClampedArray)
    ) {
      const scalars = imageData.getPointData().getScalars();
      for (let component = 0; component < numberOfComponents; component++) {
        scalars.setRange({ min: 0, max: 255 }, component);
      }
      // vtk keeps the length of the colour vector in one more entry.
      scalars.setRange({ min: 0, max: 255 * Math.sqrt(numberOfComponents) }, numberOfComponents);
    }
    return imageData;
  };
}

export default presetColorPixelRange;
