import {
  buildJpegUrlFromImageId,
  getJpegUrlOfWadoRsFrame,
  parseFrameNumberFromImageId,
} from './jpegWadoUriUtils';

const FRAME = 'https://pacs/api/studies/1.1/series/1.2/instances/1.3';
const JPEG =
  'https://pacs/api/wadouri?requestType=WADO&studyUID=1.1&seriesUID=1.2&objectUID=1.3&contentType=image%2Fjpeg&frameNumber=';

test('JPEG address of a WADO-RS frame', () => {
  expect(getJpegUrlOfWadoRsFrame(`${FRAME}/frames/12`)).toBe(`${JPEG}12`);
  expect(getJpegUrlOfWadoRsFrame(FRAME)).toBe(`${JPEG}1`);
  expect(getJpegUrlOfWadoRsFrame('https://pacs/api/wadouri?objectUID=1.3')).toBeNull();
  expect(buildJpegUrlFromImageId(`wadors:${FRAME}/frames/12`)).toBe(`${JPEG}12`);
});

test('WADO-URI addresses: asks for the JPEG of the same frame, without transferSyntax=*', () => {
  const url = 'https://pacs/wadouri?requestType=WADO&objectUID=1.3';
  expect(
    buildJpegUrlFromImageId(
      `dicomweb:${url}&contentType=application/dicom&transferSyntax=*&frame=5`
    )
  ).toBe(`${url}&contentType=image/jpeg&frame=5&frameNumber=5`);
  expect(buildJpegUrlFromImageId(`dicomweb-jpeg:${url}`)).toBe(`${url}&contentType=image/jpeg`);
});

test('frame number of both kinds of addresses', () => {
  expect(parseFrameNumberFromImageId(`wadors:${FRAME}/frames/12`)).toBe(12);
  expect(parseFrameNumberFromImageId('dicomweb:https://pacs/wadouri?objectUID=1&frame=3')).toBe(3);
  expect(parseFrameNumberFromImageId('dicomweb:https://pacs/wadouri?objectUID=1')).toBeNull();
});
