import KeyImagesService from './KeyImagesService';

jest.mock('@ohif/core', () => ({
  PubSubService: class {
    _broadcastEvent() {}
  },
}));
jest.mock('../utils/keyImagesApi', () => ({ fetchKeyImagesForStudy: jest.fn() }));
jest.mock('../utils/postKeyImagesChangedToRis', () => ({ postKeyImagesChangedToRis: jest.fn() }));

const study = '1.2.3';
const instance = { studyInstanceUID: study, sopInstanceUID: '1.2.3.4' };
const item = (id: string) => ({ ...instance, id, s3Key: id, createdAt: 0 });

describe('findKeyImageForInstance', () => {
  // The RIS stores `{index}_{sop}_{timestamp}_{uploaded file name}`.
  const area = item('h/keyimages/1.2.3/r/t/1.2/0_1.2.3.4_111_key-image-region-222-abcde.png');
  const full = item('h/keyimages/1.2.3/r/t/1.2/0_1.2.3.4_111_key-image-222-abcde.png');

  it('lets the whole image be added when only an area of it was captured', () => {
    const service = new KeyImagesService();
    service.setKeyImagesForStudy(study, [area]);

    expect(service.findKeyImageForInstance(instance)).toBeUndefined();
  });

  it('still reports a whole image that was already added', () => {
    const service = new KeyImagesService();
    service.setKeyImagesForStudy(study, [area, full]);

    expect(service.findKeyImageForInstance(instance)).toEqual(full);
  });
});
