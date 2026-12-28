import getImageId from './getImageId';

const JPEG_BASELINE = '1.2.840.10008.1.2.4.50';
const JPEG_LOSSLESS = '1.2.840.10008.1.2.4.70';
const RLE = '1.2.840.10008.1.2.5';
const EXPLICIT_LITTLE_ENDIAN = '1.2.840.10008.1.2.1';

const quickPreview = {
  wadoRoot: 'https://pacs/api',
  wadoUriRoot: 'https://pacs/wadouri',
  imageRendering: 'wadouri',
  wadouriTransform: url => url.replace('contentType=application/dicom', 'contentType=image/jpeg'),
  instanceTransferSyntax: {
    enabled: true,
    transferSyntaxes: [JPEG_BASELINE, RLE],
    multiframeOnly: true,
  },
};
const uids = { StudyInstanceUID: '1.1', SeriesInstanceUID: '1.2', SOPInstanceUID: '1.3' };
const clip = { ...uids, NumberOfFrames: 90, TransferSyntaxUID: JPEG_BASELINE };

const PREVIEW = /^dicomweb-jpeg:https:\/\/pacs\/wadouri\?.*contentType=image\/jpeg/;

describe('getImageId', () => {
  test('a lossy JPEG clip loads as its original file, also when single images are previews', () => {
    const file = 'wadors:https://pacs/api/studies/1.1/series/1.2/instances/1.3/frames/';
    expect(getImageId({ instance: clip, frame: 7, config: quickPreview })).toBe(`${file}7`);
    expect(getImageId({ instance: clip, config: quickPreview })).toBe(`${file}1`);

    const { TransferSyntaxUID, ...rest } = clip;
    const instance = { ...rest, AvailableTransferSyntaxUID: [TransferSyntaxUID] };
    expect(getImageId({ instance, frame: 7, config: quickPreview })).toBe(`${file}7`);
  });

  test('an RLE clip loads as its original file too, a single RLE image stays a preview', () => {
    const getId = instance => getImageId({ instance, frame: 2, config: quickPreview });
    expect(getId({ ...clip, TransferSyntaxUID: RLE })).toMatch(/^wadors:.*\/frames\/2$/);
    expect(getId({ ...uids, TransferSyntaxUID: RLE })).toMatch(PREVIEW);
  });

  test('whole DICOM files (Diagnostic View): only compressed clips load as in Original Quality', () => {
    const diagnosticView = {
      ...quickPreview,
      wadouriTransform: undefined,
      instanceTransferSyntax: { enabled: true, multiframeOnly: true },
    };
    const getId = instance => getImageId({ instance, frame: 2, config: diagnosticView });
    const DICOM_FILE = /^dicomweb:https:\/\/pacs\/wadouri\?.*contentType=application\/dicom/;

    [JPEG_BASELINE, JPEG_LOSSLESS, RLE].forEach(TransferSyntaxUID => {
      expect(getId({ ...clip, TransferSyntaxUID })).toMatch(/^wadors:.*\/frames\/2$/);
      expect(getId({ ...uids, TransferSyntaxUID })).toMatch(DICOM_FILE);
    });
    expect(getId({ ...clip, TransferSyntaxUID: EXPLICIT_LITTLE_ENDIAN })).toMatch(DICOM_FILE);
  });

  test.each([
    ['single image', { ...uids, TransferSyntaxUID: JPEG_BASELINE }],
    ['clip in another syntax', { ...clip, TransferSyntaxUID: JPEG_LOSSLESS }],
    ['uncompressed clip', { ...clip, TransferSyntaxUID: EXPLICIT_LITTLE_ENDIAN }],
    ['clip with an unknown syntax', { ...clip, TransferSyntaxUID: undefined }],
  ])('%s: preview', (_name, instance) => {
    expect(getImageId({ instance, frame: 2, config: quickPreview })).toMatch(PREVIEW);
  });

  test('without a list every compressed clip loads as its original file', () => {
    const config = { ...quickPreview, instanceTransferSyntax: { enabled: true } };
    const getId = TransferSyntaxUID =>
      getImageId({ instance: { ...clip, TransferSyntaxUID }, frame: 2, config });
    expect(getId(JPEG_LOSSLESS)).toMatch(/^wadors:/);
    expect(getId(EXPLICIT_LITTLE_ENDIAN)).toMatch(PREVIEW);
    expect(getId(undefined)).toMatch(PREVIEW);
  });

  test('switched off (archived studies, other data sources): as before', () => {
    const { instanceTransferSyntax, ...config } = quickPreview;
    expect(instanceTransferSyntax.enabled).toBe(true);
    const off = { ...config, instanceTransferSyntax: { enabled: false } };
    expect(getImageId({ instance: clip, frame: 7, config })).toMatch(PREVIEW);
    expect(getImageId({ instance: clip, frame: 7, config: off })).toMatch(/&frame=7$/);
    expect(getImageId({ instance: clip, frame: 7, config: off })).toMatch(PREVIEW);
  });
});
