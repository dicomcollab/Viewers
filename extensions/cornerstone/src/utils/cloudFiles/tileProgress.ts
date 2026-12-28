/** One download that a tile shows until its first picture is there. */
type TileDownload = {
  phase: 'start' | 'progress' | 'end';
  imageId: string;
  url: string;
  loaded: number;
  /** 0 when the server did not state the size. */
  total: number;
};

const PROGRESS_INTERVAL_MS = 120;

/** Same events as the image loader's own downloads, so tiles need nothing new to show them. */
function dispatchTileProgress(download: TileDownload): void {
  window.dispatchEvent(
    new CustomEvent('ohif:dicom-loader-xhr', {
      detail: { ...download, lengthComputable: download.total > 0 },
    })
  );
}

export { PROGRESS_INTERVAL_MS, dispatchTileProgress };
