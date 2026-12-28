import StudyPrefetcherService from './StudyPrefetcherService';

const STUDY = '1.2.3';
/** Series in study panel order: clips of 4 frames (one file each) and single images. */
const SERIES = ['clip1', 'still1', 'clip2', 'clip3', 'still2'];

/** A CT series has 6 single images, each one is a file of its own. */
const framesOf = (uid: string) => {
  const frames = uid.startsWith('clip')
    ? [1, 2, 3, 4]
    : uid.startsWith('ct')
      ? [1, 2, 3, 4, 5, 6]
      : [1];
  return frames.map(frame => `${uid}/${frame}`);
};
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

function setup({ wholeFiles = true, config = {}, series = SERIES } = {}) {
  const decoded = new Set<string>();
  const arrived: Record<string, number> = {};
  const withoutFile = new Set<string>();
  const lists: string[][] = [];
  const requested: string[] = [];
  const finish: Record<string, (error?: Error) => void> = {};
  const progress: Record<string, any> = {};
  const progressEvents: string[] = [];
  const settled: string[] = [];
  const viewports = new Map([['tile', { displaySetInstanceUIDs: [series[0]] }]]);
  const gridListeners: Record<string, (event: any) => void> = {};
  let onImageLoaded: (event: any) => void;

  const displaySets = series.map(uid => ({
    displaySetInstanceUID: uid,
    StudyInstanceUID: STUDY,
    Modality: 'US',
    imageIds: framesOf(uid),
    numImageFrames: framesOf(uid).length,
  }));
  const subscribe = () => ({ unsubscribe: () => {} });

  const service = new StudyPrefetcherService({
    servicesManager: {
      services: {
        displaySetService: {
          EVENTS: {},
          subscribe,
          getActiveDisplaySets: () => displaySets,
          getDisplaySetByUID: (uid: string) =>
            displaySets.find(displaySet => displaySet.displaySetInstanceUID === uid),
        },
        viewportGridService: {
          subscribe: (name: string, listener: (event: any) => void) => {
            gridListeners[name.split(':').pop()] = listener;
            return subscribe();
          },
          getState: () => ({ activeViewportId: 'tile', viewports }),
        },
      },
    } as any,
    extensionManager: { getActiveDataSource: () => [{}] } as any,
    configuration: {
      enabled: true,
      autoDownloadStudy: true,
      maxNumPrefetchRequests: 3,
      maxPrefetchWhenActiveLoading: 3,
      maxImagesPerDisplaySetToPrefetch: 2,
      ...config,
    } as any,
  });
  service.cache = { isImageCached: (imageId: string) => decoded.has(imageId) };
  service.imageLoadPoolManager = {
    addRequest: requestFn => void requestFn(),
    filterRequests: () => {},
  };
  service.imageLoader = {
    loadAndCacheImage: imageId => {
      requested.push(imageId);
      return new Promise<void>((resolve, reject) => {
        finish[imageId] = error => (error ? reject(error) : (decoded.add(imageId), resolve()));
      });
    },
  };
  service.imageLoadEventsManager = {
    addEventListeners: loaded => {
      onImageLoaded = loaded;
      return [];
    },
  };
  if (wholeFiles) {
    service.fileDownloader = {
      getFileKey: imageId => {
        const [uid] = imageId.split('/');
        const fileKey = uid.startsWith('clip') ? uid : uid.startsWith('ct') ? imageId : null;
        return withoutFile.has(fileKey) ? null : fileKey;
      },
      isFrameDownloaded: imageId => {
        const [uid, frame] = imageId.split('/');
        return uid.startsWith('ct')
          ? Boolean(arrived[imageId])
          : Number(frame) <= (arrived[uid] ?? 0);
      },
      setBackgroundFiles: imageIds =>
        lists.push(imageIds.map(service.fileDownloader.getFileKey).filter(Boolean)),
    };
  }
  service.subscribe(service.EVENTS.DISPLAYSET_LOAD_PROGRESS, (event: any) => {
    progress[event.displaySetInstanceUID] = event;
    progressEvents.push(event.displaySetInstanceUID);
  });
  service.subscribe(service.EVENTS.DISPLAYSET_LOAD_COMPLETE, (event: any) => {
    settled.push(event.displaySetInstanceUID);
  });

  service.onModeEnter();
  return {
    service,
    decoded,
    withoutFile,
    lists,
    requested,
    progress,
    progressEvents,
    settled,
    open: () => gridListeners.viewportsReady({}),
    show: (uid: string) => {
      viewports.set('tile', { displaySetInstanceUIDs: [uid] });
      gridListeners.layoutChanged({});
    },
    arrive: (uid: string, frames: number) => {
      arrived[uid] = frames;
      service.notifyFileFrames(uid);
    },
    arriveTogether: (...imageIds: string[]) => {
      imageIds.forEach(imageId => (arrived[imageId] = 1));
      service.notifyFileFrames(...imageIds);
    },
    leaveTogether: (...imageIds: string[]) => {
      imageIds.forEach(imageId => (arrived[imageId] = 0));
      service.notifyFileRemoved(...imageIds);
    },
    leave: (uid: string) => {
      arrived[uid] = 0;
      service.notifyFileRemoved(uid);
    },
    finish: async (imageId: string, error?: Error) => {
      finish[imageId](error);
      await settle();
    },
    decodeOnTile: (imageId: string) => {
      decoded.add(imageId);
      onImageLoaded({ detail: { image: { imageId } } });
    },
    evict: (imageId: string) => {
      decoded.delete(imageId);
      service.notifyImageEvicted(imageId);
    },
    study: () => service.getStudyDownloadProgress(STUDY),
  };
}

beforeAll(() => {
  jest.spyOn(console, 'info').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterAll(() => jest.restoreAllMocks());

describe('clips downloaded as whole files', () => {
  test('the downloader gets one ordered list, single images are loaded one by one', () => {
    const { open, lists, requested } = setup();
    open();
    expect(lists).toEqual([['clip1', 'clip2', 'clip3']]);
    expect(requested).toEqual(['still1/1', 'still2/1']);
  });

  test('frames count as downloaded when they arrive, a complete clip leaves the list', () => {
    const { open, arrive, lists, progress, study } = setup();
    open();
    arrive('clip2', 3);
    expect(progress.clip2).toMatchObject({ loadingProgress: 0.75, showStudyPanelProgress: true });
    expect(study()).toMatchObject({ downloaded: 0, loadedFrames: 3, totalFrames: 14 });

    arrive('clip2', 4);
    expect(progress.clip2).toMatchObject({ loadingProgress: 1, showStudyPanelProgress: false });
    expect(study()).toMatchObject({ downloaded: 1, loadedFrames: 4 });
    expect(lists).toEqual([
      ['clip1', 'clip2', 'clip3'],
      ['clip1', 'clip3'],
    ]);
  });

  test('a pause holds frame requests, but not the list of files', () => {
    const { service, open, lists, requested } = setup();
    service.setPaused(true, 'visibleClips');
    open();
    expect(lists).toHaveLength(1);
    expect(requested).toEqual([]);
    service.setPaused(false, 'visibleClips');
    expect(requested).toEqual(['still1/1', 'still2/1']);
  });

  test('another series on screen changes the order, without an empty list in between', () => {
    const { open, show, lists } = setup();
    open();
    show('clip3');
    expect(lists).toEqual([
      ['clip1', 'clip2', 'clip3'],
      ['clip3', 'clip1', 'clip2'],
    ]);
  });

  test('a decoded frame may leave the cache while its file is in memory', () => {
    const { open, arrive, decodeOnTile, evict, leave, study, show, lists } = setup();
    open();
    arrive('clip2', 4);
    decodeOnTile('clip2/1');
    evict('clip2/1');
    expect(study().downloaded).toBe(1);
    show('still1');
    expect(lists.pop()).toEqual(['clip3', 'clip1']);

    leave('clip2');
    expect(study().downloaded).toBe(1);
    show('clip3');
    expect(lists.pop()).toEqual(['clip3', 'clip1', 'clip2']);
  });

  test('a file that cannot be used whole is loaded frame by frame', async () => {
    const { service, open, arrive, withoutFile, finish, requested, lists } = setup();
    open();
    arrive('clip2', 1);
    withoutFile.add('clip2');
    service.notifyFileFailed('clip2');
    expect(lists.pop()).toEqual(['clip1', 'clip3']);
    await finish('still1/1');
    await finish('still2/1');
    expect(requested).toEqual(['still1/1', 'still2/1', 'clip2/2', 'clip2/3', 'clip2/4']);
  });

  test('a file that cannot be downloaded can be asked for again', async () => {
    const { service, open, arrive, progress, settled, lists } = setup();
    open();
    arrive('clip2', 1);
    service.notifyFileFailed('clip2');
    expect(progress.clip2).toMatchObject({ failed: 3 });
    expect(settled).toEqual(['clip2']);
    expect(lists.pop()).toEqual(['clip1', 'clip3']);

    await service.prefetchDisplaySet('clip2');
    expect(progress.clip2).toMatchObject({ failed: 0, loadingProgress: 0.25 });
    expect(lists.pop()).toEqual(['clip1', 'clip2', 'clip3']);
  });

  test('memory full: what runs goes on, the rest is offered for download again', () => {
    const { service, open, arrive, show, lists, progress, requested } = setup();
    open();
    service.notifyFileMemoryFull();
    service.notifyFileMemoryFull();
    expect(progress.clip3.showStudyPanelProgress).toBe(false);
    expect(service.getStats()).toMatchObject({ pendingFiles: 0, haltedForMemory: 1 });
    expect(requested).toEqual(['still1/1', 'still2/1']);

    arrive('clip1', 4);
    expect(progress.clip1.loadingProgress).toBe(1);
    expect(lists).toHaveLength(1);
    show('clip2');
    expect(lists.pop()).toEqual(['clip2', 'clip3']);
  });

  test('the list is empty after the study was closed', () => {
    const { service, open, lists } = setup();
    open();
    service.onModeExit();
    expect(lists.pop()).toEqual([]);
  });
});

describe('single images that are downloaded many at a time', () => {
  const series = ['ct1', 'ct2', 'still1'];

  test('the series on screen first, then the first images of the others, then the rest', () => {
    const { open, lists, requested } = setup({ series });
    open();
    expect(lists).toEqual([[...framesOf('ct1'), ...framesOf('ct2')]]);
    expect(requested).toEqual(['still1/1']);
  });

  test('images that arrive together change the study panel once', () => {
    const { open, arriveTogether, decodeOnTile, progress, progressEvents, study, settled } = setup({
      series,
    });
    open();
    progressEvents.length = 0;
    arriveTogether('ct1/1', 'ct1/2', 'ct1/3', 'ct2/1');
    expect(progressEvents).toEqual(['ct1', 'ct2']);
    expect(progress.ct1).toMatchObject({ loadingProgress: 0.5, showStudyPanelProgress: true });
    expect(study()).toMatchObject({ downloaded: 0, loadedFrames: 4, totalFrames: 13 });

    // Scrolling through them decodes them, the study panel has nothing new to show.
    ['ct1/1', 'ct1/2', 'ct1/3', 'ct1/2'].forEach(decodeOnTile);
    expect(progressEvents).toHaveLength(2);

    // One that a tile showed before its arrival was reported counts at once.
    decodeOnTile('ct1/4');
    expect(progress.ct1.loadingProgress).toBeCloseTo(4 / 6);
    arriveTogether('ct1/4', 'ct1/5', 'ct1/6');
    expect(settled).toEqual(['ct1']);
    progressEvents.length = 0;
    framesOf('ct1').forEach(decodeOnTile);
    expect(progressEvents).toEqual([]);
    expect(study().downloaded).toBe(1);
  });

  test('those that cannot come together are loaded one by one', async () => {
    const { service, open, arriveTogether, withoutFile, finish, requested, lists } = setup({
      series,
    });
    open();
    arriveTogether('ct1/1', 'ct1/2');
    ['ct1/3', 'ct1/4', 'ct2/6'].forEach(imageId => withoutFile.add(imageId));
    service.notifyFileFailed('ct1/3', 'ct1/4', 'ct2/6', 'unknown');
    expect(lists.pop()).toEqual(
      [...framesOf('ct1'), ...framesOf('ct2')].filter(imageId => !withoutFile.has(imageId))
    );
    await finish('still1/1');
    expect(requested).toEqual(['still1/1', 'ct1/3', 'ct1/4', 'ct2/6']);
  });

  test('images that left the memory are in the next list, and complete their series again', () => {
    const { open, arriveTogether, leaveTogether, evict, show, lists, study, settled } = setup({
      series,
    });
    open();
    arriveTogether(...framesOf('ct1'));
    evict('ct1/3');
    show('ct2');
    expect(lists.pop()).toEqual(framesOf('ct2'));

    leaveTogether('ct1/2', 'ct1/3');
    show('still1');
    expect(lists.pop()).toEqual(['ct1/2', 'ct1/3', ...framesOf('ct2')]);
    expect(study().downloaded).toBe(1);
    arriveTogether('ct1/2', 'ct1/3');
    show('ct2');
    expect(lists.pop()).toEqual(framesOf('ct2'));
    expect(settled.filter(uid => uid === 'ct1').length).toBeGreaterThan(0);
  });
});

describe('without whole files', () => {
  test('the first frames of every series go before the rest', async () => {
    const { open, finish, requested, service } = setup({ wholeFiles: false });
    open();
    expect(requested).toEqual(['clip1/1', 'clip1/2', 'clip1/3']);
    for (let i = 0; i < 11; i++) {
      await finish(requested[i]);
    }
    expect(requested.slice(3)).toEqual([
      'clip1/4',
      'still1/1',
      'clip2/1',
      'clip2/2',
      'clip3/1',
      'clip3/2',
      'still2/1',
      'clip2/3',
      'clip2/4',
      'clip3/3',
      'clip3/4',
    ]);
    expect(service.getStats()).toMatchObject({ loaded: 11, pendingFiles: 0 });
  });

  test('an evicted frame reopens its series', async () => {
    const { open, decodeOnTile, evict, study, show, finish, requested } = setup({
      wholeFiles: false,
    });
    open();
    framesOf('clip2').forEach(decodeOnTile);
    expect(study().downloaded).toBe(1);
    evict('clip2/1');
    show('clip2');
    await finish('clip1/1');
    expect(requested).toEqual(['clip1/1', 'clip1/2', 'clip1/3', 'clip2/1']);
  });

  test('a full image cache stops the requests', async () => {
    const { service, open, finish, requested } = setup({
      wholeFiles: false,
      config: { maxCacheFraction: 0.5 },
    });
    service.cache.getMaxCacheSizeInBytes = () => 100;
    service.cache.getImageSizeInBytes = () => 25;
    open();
    await finish('clip1/1');
    await finish('clip1/2');
    expect(requested).toHaveLength(4);
    expect(service.getStats()).toMatchObject({ pending: 0, haltedForMemory: 1 });
  });
});
