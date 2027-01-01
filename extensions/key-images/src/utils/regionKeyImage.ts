/**
 * Area captures are marked in their id. The RIS keeps the uploaded file name
 * (`{id}.png`) inside the storage key, so the mark survives a reload.
 */
export const REGION_KEY_IMAGE_ID_PREFIX = 'key-image-region';

export function isRegionKeyImage(item: { id?: string; s3Key?: string }): boolean {
  return (item.s3Key || item.id || '').includes(`${REGION_KEY_IMAGE_ID_PREFIX}-`);
}
