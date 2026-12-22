import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useImageViewer } from '@ohif/ui-next';
import { useSystem, utils } from '@ohif/core';
import { useNavigate } from 'react-router-dom';
import { DicomMetadataStore } from '@ohif/core';
import { useViewportGrid, StudyBrowser, Separator, ProgressLoadingBar } from '@ohif/ui-next';
import { PanelStudyBrowserHeader } from './PanelStudyBrowserHeader';
import { defaultActionIcons } from './constants';
import MoreDropdownMenu from '../../Components/MoreDropdownMenu';
import { CallbackCustomization } from 'platform/core/src/types';
import { type TabsProps } from '@ohif/core/src/utils/createStudyBrowserTabs';
import { normalizeJpegImageId } from '../../DicomWebDataSource/utils/getImageId';
import { getViewerLayoutSync, mergeAndSaveViewerLayout } from '../../utils/viewerLayoutPreferences';
import { setStudyPanelNavigationOrder } from '../../utils/studyPanelNavigationOrder';

const { formatDate, createStudyBrowserTabs, compareDisplaySetsByReviewOrder } = utils;

const thumbnailNoImageModalities = ['SR', 'SEG', 'RTSTRUCT', 'RTPLAN', 'RTDOSE', 'DOC', 'PMAP'];

/** DOC/SR/SEG rows are listed under the image grid in the study panel. */
function isStudyPanelNoImageThumbnail(displaySet) {
  if (!displaySet) {
    return false;
  }
  if (displaySet.componentType === 'thumbnailNoImage') {
    return true;
  }
  const modality = displaySet.modality || displaySet.Modality;
  return thumbnailNoImageModalities.includes(modality);
}

/** Persists study panel state across sidebar close/reopen so thumbnails and loading are not repeated. */
const studyPanelLoadSession = {
  fetchedStudyUIDs: new Set<string>(),
  viewportReadySessionKeys: new Set<string>(),
  studyDisplayLists: new Map<string, unknown[]>(),
  thumbnailImageSrcMap: {} as Record<string, string>,
};

function getStudySessionKey(studyInstanceUIDs: string[]) {
  return studyInstanceUIDs.length ? [...studyInstanceUIDs].sort().join('|') : '';
}

/**
 * Study-wide progress is refreshed at most this often. Local Cache studies also apply series
 * progress on this timer (see the progress subscription in PanelStudyBrowser).
 */
const STUDY_PROGRESS_REFRESH_MS = 250;

type DisplaySetLoadProgressEvent = {
  displaySetInstanceUID: string;
  numInstances?: number;
  loadingProgress?: number;
  showStudyPanelProgress?: boolean;
  failed?: number;
};

/** One DISPLAYSET_LOAD_PROGRESS event applied to the panel's loading state. */
function applyDisplaySetLoadProgress(prev, event: DisplaySetLoadProgressEvent) {
  const { displaySetInstanceUID, numInstances, loadingProgress, showStudyPanelProgress, failed } =
    event;
  const isComplete = loadingProgress != null && loadingProgress >= 1 && !(failed > 0);
  const existing = prev[displaySetInstanceUID];
  // Only series the panel is (or was) showing progress for, or that just
  // finished downloading; others would re-render per image.
  if (!existing && !showStudyPanelProgress && !isComplete) {
    return prev;
  }
  if (loadingProgress == null && !showStudyPanelProgress) {
    const next = { ...prev };
    delete next[displaySetInstanceUID];
    return next;
  }
  if (
    existing &&
    existing.loadingProgress === loadingProgress &&
    existing.numInstances === numInstances &&
    existing.showStudyPanelProgress === Boolean(showStudyPanelProgress) &&
    existing.failed === (failed ?? 0)
  ) {
    return prev;
  }
  return {
    ...prev,
    [displaySetInstanceUID]: {
      loadingProgress,
      numInstances,
      showStudyPanelProgress: Boolean(showStudyPanelProgress),
      failed: failed ?? 0,
    },
  };
}

/** Series whose download finished are no longer tracked as user-requested. */
function untrackDisplaySets(prev, displaySetInstanceUIDs: string[]) {
  if (!displaySetInstanceUIDs.some(uid => prev[uid])) {
    return prev;
  }
  const next = { ...prev };
  displaySetInstanceUIDs.forEach(uid => delete next[uid]);
  return next;
}

/**
 * Final study-panel order: DICOM review sort, then images before SR/SEG/etc.
 * Matches ThumbnailList (thumbnail grid, then no-image list) so PgUp/PgDn can follow it.
 * Non-report no-image rows (e.g. unsupported OT) stay before SR so they are not skipped.
 */
function finalizeStudyPanelThumbnailOrder(mappedDisplaySets: any[]): any[] {
  const sorted = [...(mappedDisplaySets || [])].sort(compareDisplaySetsByReviewOrder);
  // Prefer mapped componentType (thumbnail / thumbnailTracked / thumbnailNoImage)
  // so Tracking panel and ThumbnailList stay in lockstep with navigation.
  const isNoImage = (ds: any) => {
    if (ds?.componentType) {
      return ds.componentType === 'thumbnailNoImage';
    }
    return (
      thumbnailNoImageModalities.includes(ds?.modality || ds?.Modality) ||
      Boolean(ds?.unsupported)
    );
  };
  const isReportOrDerived = (ds: any) => {
    const modality = ds?.modality || ds?.Modality;
    return thumbnailNoImageModalities.includes(modality);
  };

  const images = sorted.filter(ds => !isNoImage(ds));
  const noImage = sorted.filter(isNoImage);
  const noImageNonReport = noImage.filter(ds => !isReportOrDerived(ds));
  const reports = noImage.filter(ds => isReportOrDerived(ds));

  return [...images, ...noImageNonReport, ...reports];
}

/**
 * Study header count should match visible study-panel rows:
 * - US/CR/DX/MG: one display set per SOP → count ≈ instances
 * - CT/PT/OT/…: one display set per series → count ≈ series
 * Prefer that over QIDO NumberOfStudyRelatedInstances (0020,1208).
 */
function countVisibleDisplaySetsForStudy(displaySets: any[], studyInstanceUid: string): number {
  return (displaySets || []).filter(
    ds =>
      ds?.StudyInstanceUID === studyInstanceUid &&
      !ds?.excludeFromThumbnailBrowser
  ).length;
}

function isStructuredReportDisplaySet(displaySet) {
  if (!displaySet) {
    return false;
  }
  if (displaySet.Modality === 'SR') {
    return true;
  }
  const handlerId = displaySet.SOPClassHandlerId;
  return typeof handlerId === 'string' && handlerId.includes('dicom-sr');
}

/** Non-image viewports (e.g. SR text) never get cornerstone element / isReady. */
function viewportHasOnlyNonImageDisplaySets(viewport, displaySetService) {
  const uids = viewport?.displaySetInstanceUIDs || [];
  if (!uids.length) {
    return false;
  }
  const sets = uids
    .map(uid => displaySetService.getDisplaySetByUID(uid))
    .filter(ds => ds && !ds.unsupported);
  return (
    sets.length > 0 &&
    sets.every(
      ds =>
        thumbnailNoImageModalities.includes(ds.Modality) || isStructuredReportDisplaySet(ds)
    )
  );
}

/**
 * Study Browser component that displays and manages studies and their display sets
 */
function PanelStudyBrowser({
  getImageSrc,
  getStudiesForPatientByMRN,
  requestDisplaySetCreationForStudy,
  dataSource,
  customMapDisplaySets,
  onClickUntrack,
  onDoubleClickThumbnailHandlerCallBack,
}) {
  const { servicesManager, commandsManager, extensionManager } = useSystem();
  const { displaySetService, customizationService, studyPrefetcherService } = servicesManager.services;
  const navigate = useNavigate();
  const studyMode = (customizationService.getCustomization('studyBrowser.studyMode') as string) || 'all';

  const internalImageViewer = useImageViewer();
  const StudyInstanceUIDs = internalImageViewer.StudyInstanceUIDs;
  const sessionKey = useMemo(
    () => getStudySessionKey(StudyInstanceUIDs),
    [StudyInstanceUIDs.join(',')]
  );
  const fetchedStudiesRef = useRef(studyPanelLoadSession.fetchedStudyUIDs);
  const hasCachedViewportReady = sessionKey
    ? studyPanelLoadSession.viewportReadySessionKeys.has(sessionKey)
    : false;

  const [{ activeViewportId, viewports, isHangingProtocolLayout }] = useViewportGrid();
  // Highlight every series/instance that is currently bound to a viewport,
  // not only the focused pane — matches the on-screen layout (e.g. 2×2).
  const activeDisplaySetInstanceUIDs = useMemo(
    () => getDisplayedDisplaySetInstanceUIDs(viewports),
    [viewports]
  );
  const displayedThumbnailsKey = useMemo(
    () => [...activeDisplaySetInstanceUIDs].sort().join('|'),
    [activeDisplaySetInstanceUIDs]
  );
  const [activeTabName, setActiveTabName] = useState(studyMode);
  const [expandedStudyInstanceUIDs, setExpandedStudyInstanceUIDs] = useState(
    studyMode === 'primary' && StudyInstanceUIDs.length > 0
      ? [StudyInstanceUIDs[0]]
      : [...StudyInstanceUIDs]
  );
  const [hasLoadedViewports, setHasLoadedViewports] = useState(hasCachedViewportReady);
  const [isStudyPanelLoading, setIsStudyPanelLoading] = useState(() => {
    if (!StudyInstanceUIDs.length) {
      return false;
    }
    if (hasCachedViewportReady) {
      return false;
    }
    return !StudyInstanceUIDs.every(uid => fetchedStudiesRef.current.has(uid));
  });
  const [studyDisplayList, setStudyDisplayList] = useState(
    () => studyPanelLoadSession.studyDisplayLists.get(sessionKey) ?? []
  );
  const [displaySets, setDisplaySets] = useState([]);
  const [displaySetsLoadingState, setDisplaySetsLoadingState] = useState({});
  const [thumbnailImageSrcMap, setThumbnailImageSrcMap] = useState(() => ({
    ...studyPanelLoadSession.thumbnailImageSrcMap,
  }));
  /** Display sets the user explicitly preloaded (download) — show progress on those thumbnails too */
  const [prefetchProgressTrackByUid, setPrefetchProgressTrackByUid] = useState({});
  const [jumpToDisplaySet, setJumpToDisplaySet] = useState(null);

  const [viewPresets, setViewPresets] = useState(() => {
    const custom = customizationService.getCustomization('studyBrowser.viewPresets');
    const savedPreset = getViewerLayoutSync()?.leftPanel?.studyBrowserViewPreset;
    if (!savedPreset || !Array.isArray(custom)) {
      return custom;
    }
    return custom.map(preset => ({
      ...preset,
      selected: preset.id === savedPreset,
    }));
  });

  const [actionIcons, setActionIcons] = useState(defaultActionIcons);

  // multiple can be true or false
  const updateActionIconValue = actionIcon => {
    actionIcon.value = !actionIcon.value;
    const newActionIcons = [...actionIcons];
    setActionIcons(newActionIcons);
  };

  // only one is true at a time
  const updateViewPresetValue = viewPreset => {
    if (!viewPreset) {
      return;
    }
    const newViewPresets = viewPresets.map(preset => {
      return {
        ...preset,
        selected: preset.id === viewPreset.id,
      };
    });
    setViewPresets(newViewPresets);
    if (viewPreset.id === 'list' || viewPreset.id === 'thumbnails') {
      mergeAndSaveViewerLayout({
        leftPanel: { studyBrowserViewPreset: viewPreset.id },
      });
    }
  };

  /**
   * StudyBrowserSort only mounts when the settings row is visible; with settings off (default),
   * active display sets never get sorted and stay in server/insertion order. Hanging protocols
   * still use series number, so the main viewport and the thumbnail strip disagree. Apply the
   * default study-browser sort (first customization entry, ascending) when settings are hidden.
   */
  const applyDefaultStudyBrowserSortIfNeeded = useCallback(() => {
    const showStudyBrowserSettings = actionIcons.find(icon => icon.id === 'settings')?.value;
    if (showStudyBrowserSettings) {
      return;
    }
    const sortFunctions = customizationService.getCustomization('studyBrowser.sortFunctions') as
      | { sortFunction: (a: unknown, b: unknown) => number }[]
      | undefined;
    const sortFn = sortFunctions?.[0]?.sortFunction;
    if (typeof sortFn !== 'function') {
      return;
    }
    displaySetService.sortDisplaySets(sortFn, 'ascending', true);
    if (typeof utils.logDicomSortOrder === 'function') {
      utils.logDicomSortOrder('studyPanel activeDisplaySets', displaySetService.activeDisplaySets);
    }
  }, [actionIcons, customizationService, displaySetService]);

  const syncStudyHeaderCountsFromDisplaySets = useCallback(
    (activeDisplaySets: any[]) => {
      setStudyDisplayList(prevArray => {
        if (!prevArray?.length) {
          return prevArray;
        }
        let changed = false;
        const next = prevArray.map(study => {
          const visibleCount = countVisibleDisplaySetsForStudy(
            activeDisplaySets,
            study.studyInstanceUid
          );
          if (!visibleCount || visibleCount === study.numInstances) {
            return study;
          }
          changed = true;
          return { ...study, numInstances: visibleCount };
        });
        if (!changed) {
          return prevArray;
        }
        if (sessionKey) {
          studyPanelLoadSession.studyDisplayLists.set(sessionKey, next);
        }
        return next;
      });
    },
    [sessionKey]
  );

  // Keep header count aligned with visible thumbnails once both QIDO studies and display sets exist
  useEffect(() => {
    if (!studyDisplayList?.length) {
      return;
    }
    syncStudyHeaderCountsFromDisplaySets(displaySetService.activeDisplaySets || []);
  }, [
    studyDisplayList,
    displaySetService.activeDisplaySets,
    syncStudyHeaderCountsFromDisplaySets,
    displaySetService,
  ]);

  const mapDisplaySetsWithState = customMapDisplaySets || _mapDisplaySets;

  const finalizeMappedDisplaySetsForProgressVisibility = useCallback(
    mappedThumbnails => {
      return applyStudyBrowserSeriesProgressVisibility(
        mappedThumbnails,
        activeDisplaySetInstanceUIDs,
        prefetchProgressTrackByUid
      );
    },
    [activeDisplaySetInstanceUIDs, prefetchProgressTrackByUid]
  );

  const handlePrefetchDisplaySet = useCallback(
    displaySetInstanceUID => {
      if (!displaySetInstanceUID || !studyPrefetcherService?.prefetchDisplaySet) {
        return;
      }
      setPrefetchProgressTrackByUid(prev =>
        prev[displaySetInstanceUID] ? prev : { ...prev, [displaySetInstanceUID]: true }
      );
      studyPrefetcherService.prefetchDisplaySet(displaySetInstanceUID);
    },
    [studyPrefetcherService]
  );

  const [studyProgressVersion, setStudyProgressVersion] = useState(0);

  const handlePrefetchStudy = useCallback(
    StudyInstanceUID => {
      if (!StudyInstanceUID || !studyPrefetcherService?.prefetchStudy) {
        return;
      }
      setStudyProgressVersion(version => version + 1);
      void studyPrefetcherService
        .prefetchStudy(StudyInstanceUID)
        .finally(() => setStudyProgressVersion(version => version + 1));
    },
    [studyPrefetcherService]
  );

  // Instance download progress (user preload / study prefetch, and the series a
  // viewport is downloading) is shown on the study panel thumbnails.
  useEffect(() => {
    if (!studyPrefetcherService?.subscribe) return;
    let studyProgressTimer: ReturnType<typeof setTimeout> | null = null;
    let studyProgressBump = false;
    // Local Cache studies: series progress arrives many times per second while pages decode.
    // It is applied together on the refresh timer, so the panel redraws its thumbnails at most
    // a few times per second (once per event used about half of the browser's main thread).
    // Cloud studies: applied at once, as before.
    let pendingLoadProgress: DisplaySetLoadProgressEvent[] = [];
    let pendingUntracked: string[] = [];
    const isLocalStudy = () => studyPrefetcherService.isLocalStudy?.() === true;
    const flushStudyProgress = () => {
      studyProgressTimer = null;
      if (pendingLoadProgress.length) {
        const events = pendingLoadProgress;
        pendingLoadProgress = [];
        setDisplaySetsLoadingState(prev => events.reduce(applyDisplaySetLoadProgress, prev));
      }
      if (pendingUntracked.length) {
        const uids = pendingUntracked;
        pendingUntracked = [];
        setPrefetchProgressTrackByUid(prev => untrackDisplaySets(prev, uids));
      }
      if (studyProgressBump) {
        studyProgressBump = false;
        setStudyProgressVersion(version => version + 1);
      }
    };
    const scheduleStudyProgressFlush = () => {
      if (!studyProgressTimer) {
        studyProgressTimer = setTimeout(flushStudyProgress, STUDY_PROGRESS_REFRESH_MS);
      }
    };
    const scheduleStudyProgressRefresh = () => {
      studyProgressBump = true;
      scheduleStudyProgressFlush();
    };
    const subProgress = studyPrefetcherService.subscribe(
      studyPrefetcherService.EVENTS.DISPLAYSET_LOAD_PROGRESS,
      (event: DisplaySetLoadProgressEvent) => {
        const { loadingProgress, showStudyPanelProgress, failed } = event;
        const isComplete = loadingProgress != null && loadingProgress >= 1 && !(failed > 0);
        if (showStudyPanelProgress || isComplete) {
          scheduleStudyProgressRefresh();
        }
        if (isLocalStudy()) {
          pendingLoadProgress.push(event);
          scheduleStudyProgressFlush();
          return;
        }
        setDisplaySetsLoadingState(prev => applyDisplaySetLoadProgress(prev, event));
      }
    );
    const subComplete = studyPrefetcherService.subscribe(
      studyPrefetcherService.EVENTS.DISPLAYSET_LOAD_COMPLETE,
      ({ displaySetInstanceUID, showStudyPanelProgress }) => {
        if (!showStudyPanelProgress) {
          return;
        }
        if (isLocalStudy()) {
          pendingUntracked.push(displaySetInstanceUID);
          scheduleStudyProgressRefresh();
          return;
        }
        setStudyProgressVersion(version => version + 1);
        setPrefetchProgressTrackByUid(prev => untrackDisplaySets(prev, [displaySetInstanceUID]));
      }
    );
    return () => {
      if (studyProgressTimer) {
        clearTimeout(studyProgressTimer);
      }
      pendingLoadProgress = [];
      pendingUntracked = [];
      subProgress?.unsubscribe?.();
      subComplete?.unsubscribe?.();
    };
  }, [studyPrefetcherService]);

  const onDoubleClickThumbnailHandler = useCallback(
    async displaySetInstanceUID => {
      let targetDisplaySet = displaySetService.getDisplaySetByUID(displaySetInstanceUID);
      if (targetDisplaySet?.Modality === 'SR') {
        const { StudyInstanceUID, SeriesInstanceUID } = targetDisplaySet;
        const series = DicomMetadataStore.getSeries(StudyInstanceUID, SeriesInstanceUID);
        if (!series?.instances?.length && dataSource?.retrieve?.series?.metadata) {
          try {
            await dataSource.retrieve.series.metadata({
              StudyInstanceUID,
              filters: { seriesInstanceUID: SeriesInstanceUID },
              madeInClient: true,
            });
            targetDisplaySet =
              displaySetService.getDisplaySetByUID(displaySetInstanceUID) ||
              displaySetService
                .getActiveDisplaySets()
                .find(
                  ds =>
                    ds.Modality === 'SR' && ds.SeriesInstanceUID === SeriesInstanceUID
                );
          } catch (error) {
            console.warn('Unable to load SR series metadata on double click', error);
          }
        }

        if (targetDisplaySet && typeof targetDisplaySet.load === 'function') {
          // Force a fresh SR load so ContentSequence is fetched via WADO-URI.
          targetDisplaySet.isLoaded = false;
          targetDisplaySet._loadPromise = null;
          try {
            await targetDisplaySet.load();
          } catch (error) {
            console.warn('Unable to load SR display set on double click', error);
          }
        }
      }

      const customHandler = customizationService.getCustomization(
        'studyBrowser.thumbnailDoubleClickCallback'
      ) as CallbackCustomization;

      const setupArgs = {
        activeViewportId,
        commandsManager,
        servicesManager,
        isHangingProtocolLayout,
        appConfig: extensionManager._appConfig,
      };

      const handlers = customHandler?.callbacks.map(callback => callback(setupArgs));

      for (const handler of handlers) {
        await handler(displaySetInstanceUID);
      }
      onDoubleClickThumbnailHandlerCallBack?.(displaySetInstanceUID);

      // Viewport may load JPEG fine while an earlier thumbnail attempt failed — refresh after display.
      const uid = displaySetInstanceUID;
      window.setTimeout(async () => {
        const ds = displaySetService.getDisplaySetByUID(uid);
        const thumbnailSrc = await loadThumbnailForDisplaySet({
          displaySet: ds,
          dataSource,
          getImageSrc,
        });
        if (thumbnailSrc) {
          setThumbnailImageSrcMap(prev => ({ ...prev, [uid]: thumbnailSrc }));
        }
      }, 400);
    },
    [
      activeViewportId,
      commandsManager,
      servicesManager,
      isHangingProtocolLayout,
      customizationService,
      displaySetService,
      dataSource,
      getImageSrc,
    ]
  );

  useEffect(() => {
    Object.assign(studyPanelLoadSession.thumbnailImageSrcMap, thumbnailImageSrcMap);
  }, [thumbnailImageSrcMap]);

  // ~~ studyDisplayList
  useEffect(() => {
    if (!StudyInstanceUIDs.length) {
      setIsStudyPanelLoading(false);
      return;
    }

    const allAlreadyFetched = StudyInstanceUIDs.every(uid => fetchedStudiesRef.current.has(uid));
    if (allAlreadyFetched) {
      setIsStudyPanelLoading(false);
      const cachedList = studyPanelLoadSession.studyDisplayLists.get(sessionKey);
      if (cachedList?.length) {
        setStudyDisplayList(cachedList);
      }
      return;
    }

    let isUnmounted = false;
    setIsStudyPanelLoading(true);

    // Fetch all studies for the patient in each primary study
    async function fetchStudiesForPatient(StudyInstanceUID) {
      // Skip fetching if we've already fetched this study
      if (fetchedStudiesRef.current.has(StudyInstanceUID)) {
        return;
      }

      fetchedStudiesRef.current.add(StudyInstanceUID);

      // current study qido
      const qidoForStudyUID = await dataSource.query.studies.search({
        studyInstanceUid: StudyInstanceUID,
      });

      if (!qidoForStudyUID?.length) {
        navigate('/notfoundstudy', '_self');
        throw new Error('Invalid study URL');
      }

      let qidoStudiesForPatient = qidoForStudyUID;

      // try to fetch the prior studies based on the patientID if the
      // server can respond.
      try {
        qidoStudiesForPatient = await getStudiesForPatientByMRN(qidoForStudyUID);
      } catch (error) {
        console.warn(error);
      }

      const mappedStudies = _mapDataSourceStudies(qidoStudiesForPatient);
      const actuallyMappedStudies = mappedStudies.map(qidoStudy => {
        return {
          studyInstanceUid: qidoStudy.StudyInstanceUID,
          date: formatDate(qidoStudy.StudyDate) || '',
          description: qidoStudy.StudyDescription,
          modalities: qidoStudy.ModalitiesInStudy,
          // Placeholder until display sets load; then replaced with visible thumbnail count
          // (US: per-instance display sets; CT/PT/OT: per-series display sets).
          numInstances: Number(qidoStudy.NumInstances),
        };
      });

      setStudyDisplayList(prevArray => {
        const ret = [...prevArray];
        for (const study of actuallyMappedStudies) {
          if (!prevArray.find(it => it.studyInstanceUid === study.studyInstanceUid)) {
            ret.push(study);
          }
        }
        if (sessionKey) {
          studyPanelLoadSession.studyDisplayLists.set(sessionKey, ret);
        }
        return ret;
      });
    }

    Promise.all(StudyInstanceUIDs.map(sid => fetchStudiesForPatient(sid))).finally(() => {
      if (!isUnmounted) {
        setIsStudyPanelLoading(false);
      }
    });

    return () => {
      isUnmounted = true;
    };
  }, [StudyInstanceUIDs, dataSource, getStudiesForPatientByMRN, navigate, sessionKey]);

  // ~~ Initial Thumbnails
  useEffect(() => {
    if (!hasLoadedViewports) {
      if (activeViewportId) {
        // Once there is an active viewport id, it means the layout is ready
        // so wait a bit of time to allow the viewports preferential loading
        // which improves user experience of responsiveness significantly on slower
        // systems.
        const delayMs = 250 + displaySetService.getActiveDisplaySets().length * 10;
        window.setTimeout(() => setHasLoadedViewports(true), delayMs);
      }

      return;
    }

    let currentDisplaySets = displaySetService.activeDisplaySets;
    // filter non based on the list of modalities that are supported by cornerstone
    currentDisplaySets = currentDisplaySets.filter(
      ds => !thumbnailNoImageModalities.includes(ds.Modality) || ds.thumbnailSrc === null
    );

    if (!currentDisplaySets.length) {
      return;
    }

    currentDisplaySets.forEach(async dSet => {
      const displaySet = displaySetService.getDisplaySetByUID(dSet.displaySetInstanceUID);
      if (displaySet?.unsupported) {
        return;
      }
      const thumbnailSrc = await loadThumbnailForDisplaySet({
        displaySet,
        dataSource,
        getImageSrc,
      });
      if (!thumbnailSrc) {
        return;
      }
      setThumbnailImageSrcMap(prevState => ({
        ...prevState,
        [dSet.displaySetInstanceUID]: thumbnailSrc,
      }));
    });
  }, [displaySetService, dataSource, getImageSrc, activeViewportId, hasLoadedViewports]);

  // ~~ displaySets
  useEffect(() => {
    applyDefaultStudyBrowserSortIfNeeded();
    const currentDisplaySets = displaySetService.activeDisplaySets;

    if (!currentDisplaySets.length) {
      return;
    }

    // Merge prefetcher loading state so progress bar shows current progress on mount
    let loadingState = displaySetsLoadingState;
    if (studyPrefetcherService?.getDisplaySetLoadProgress) {
      loadingState = { ...displaySetsLoadingState };
      currentDisplaySets.forEach(ds => {
        const uid = ds.displaySetInstanceUID;
        if (loadingState[uid] == null) {
          const p = studyPrefetcherService.getDisplaySetLoadProgress(uid);
          if (p) {
            loadingState[uid] = {
              loadingProgress: p.loadingProgress,
              numInstances: p.numInstances,
              showStudyPanelProgress: p.showStudyPanelProgress,
              failed: p.failed ?? 0,
            };
          }
        }
      });
    }

    const mappedDisplaySets = finalizeMappedDisplaySetsForProgressVisibility(
      mapDisplaySetsWithState(
        currentDisplaySets,
        loadingState,
        thumbnailImageSrcMap,
        viewports,
        isHangingProtocolLayout
      )
    );

    // Same visual order as ThumbnailList: DICOM sort, then images, then SR/no-image
    const panelThumbnails = finalizeStudyPanelThumbnailOrder(mappedDisplaySets);

    syncStudyHeaderCountsFromDisplaySets(currentDisplaySets);
    utils.logDicomSortOrder?.('studyPanel thumbnails', panelThumbnails);
    setStudyPanelNavigationOrder(panelThumbnails.map(ds => ds.displaySetInstanceUID));
    setDisplaySets(panelThumbnails);
  }, [
    applyDefaultStudyBrowserSortIfNeeded,
    displaySetService.activeDisplaySets,
    displaySetsLoadingState,
    viewports,
    thumbnailImageSrcMap,
    customMapDisplaySets,
    isHangingProtocolLayout,
    studyPrefetcherService,
    finalizeMappedDisplaySetsForProgressVisibility,
    syncStudyHeaderCountsFromDisplaySets,
  ]);

  // ~~ subscriptions --> displaySets
  useEffect(() => {
    // DISPLAY_SETS_ADDED returns an array of DisplaySets that were added
    const SubscriptionDisplaySetsAdded = displaySetService.subscribe(
      displaySetService.EVENTS.DISPLAY_SETS_ADDED,
      data => {
        if (!hasLoadedViewports) {
          return;
        }
        const { displaySetsAdded, options } = data;
        displaySetsAdded.forEach(async dSet => {
          const displaySetInstanceUID = dSet.displaySetInstanceUID;
          const displaySet = displaySetService.getDisplaySetByUID(displaySetInstanceUID);
          if (displaySet?.unsupported) {
            return;
          }
          if (options?.madeInClient) {
            setJumpToDisplaySet(displaySetInstanceUID);
          }

          const thumbnailSrc = await loadThumbnailForDisplaySet({
            displaySet,
            dataSource,
            getImageSrc,
          });
          if (!thumbnailSrc) {
            return;
          }

          setThumbnailImageSrcMap(prevState => ({
            ...prevState,
            [displaySetInstanceUID]: thumbnailSrc,
          }));
        });
      }
    );

    return () => {
      SubscriptionDisplaySetsAdded.unsubscribe();
    };
  }, [displaySetService, dataSource, getImageSrc, hasLoadedViewports]);

  useEffect(() => {
    // TODO: Will this always hold _all_ the displaySets we care about?
    // DISPLAY_SETS_CHANGED returns `DisplaySerService.activeDisplaySets`
    const SubscriptionDisplaySetsChanged = displaySetService.subscribe(
      displaySetService.EVENTS.DISPLAY_SETS_CHANGED,
      changedDisplaySets => {
        applyDefaultStudyBrowserSortIfNeeded();
        const mappedDisplaySets = finalizeMappedDisplaySetsForProgressVisibility(
          mapDisplaySetsWithState(
            changedDisplaySets,
            displaySetsLoadingState,
            thumbnailImageSrcMap,
            viewports,
            isHangingProtocolLayout
          )
        );

        const panelThumbnails = finalizeStudyPanelThumbnailOrder(mappedDisplaySets);

        syncStudyHeaderCountsFromDisplaySets(changedDisplaySets);
        utils.logDicomSortOrder?.('studyPanel thumbnails (DISPLAY_SETS_CHANGED)', panelThumbnails);
        setStudyPanelNavigationOrder(panelThumbnails.map(ds => ds.displaySetInstanceUID));
        setDisplaySets(panelThumbnails);
      }
    );

    const SubscriptionDisplaySetMetaDataInvalidated = displaySetService.subscribe(
      displaySetService.EVENTS.DISPLAY_SET_SERIES_METADATA_INVALIDATED,
      () => {
        applyDefaultStudyBrowserSortIfNeeded();
        const activeSets = displaySetService.getActiveDisplaySets();
        const mappedDisplaySets = finalizeMappedDisplaySetsForProgressVisibility(
          mapDisplaySetsWithState(
            activeSets,
            displaySetsLoadingState,
            thumbnailImageSrcMap,
            viewports,
            isHangingProtocolLayout
          )
        );

        const panelThumbnails = finalizeStudyPanelThumbnailOrder(mappedDisplaySets);

        syncStudyHeaderCountsFromDisplaySets(activeSets);
        utils.logDicomSortOrder?.(
          'studyPanel thumbnails (METADATA_INVALIDATED)',
          panelThumbnails
        );
        setStudyPanelNavigationOrder(panelThumbnails.map(ds => ds.displaySetInstanceUID));
        setDisplaySets(panelThumbnails);
      }
    );

    return () => {
      SubscriptionDisplaySetsChanged.unsubscribe();
      SubscriptionDisplaySetMetaDataInvalidated.unsubscribe();
    };
  }, [
    applyDefaultStudyBrowserSortIfNeeded,
    displaySetsLoadingState,
    thumbnailImageSrcMap,
    viewports,
    displaySetService,
    customMapDisplaySets,
    isHangingProtocolLayout,
    finalizeMappedDisplaySetsForProgressVisibility,
    syncStudyHeaderCountsFromDisplaySets,
  ]);

  const tabs = createStudyBrowserTabs(StudyInstanceUIDs, studyDisplayList, displaySets);

  const studyDownloadProgressByUID = useMemo(() => {
    if (!studyPrefetcherService?.getStudyDownloadProgress) {
      return {};
    }
    const progressByUID = {};
    studyDisplayList.forEach(study => {
      progressByUID[study.studyInstanceUid] = studyPrefetcherService.getStudyDownloadProgress(
        study.studyInstanceUid
      );
    });
    return progressByUID;
  }, [studyPrefetcherService, studyDisplayList, displaySets, studyProgressVersion]);

  // Keep PgUp/PgDn in sync with whatever the panel is actually rendering
  useEffect(() => {
    if (!displaySets?.length) {
      return;
    }
    setStudyPanelNavigationOrder(displaySets.map(ds => ds.displaySetInstanceUID));
  }, [displaySets]);

  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  // Stable id of the study a pending thumbnail jump belongs to.
  // `tabs` is a new array every render, so the expand effect must not depend on it
  // or on the expanded list — both re-ran on the first chevron click and opened
  // the study again in the same turn.
  const jumpTargetStudyUID = jumpToDisplaySet
    ? (_findTabAndStudyOfDisplaySet(jumpToDisplaySet, tabs, activeTabName)?.StudyInstanceUID ??
      null)
    : null;

  function _handleStudyClick(StudyInstanceUID) {
    const isExpanded = expandedStudyInstanceUIDs.includes(StudyInstanceUID);

    if (isExpanded) {
      setExpandedStudyInstanceUIDs(
        expandedStudyInstanceUIDs.filter(uid => uid !== StudyInstanceUID)
      );
      if (jumpToDisplaySet) {
        const location = _findTabAndStudyOfDisplaySet(jumpToDisplaySet, tabs, activeTabName);
        if (!location || location.StudyInstanceUID === StudyInstanceUID) {
          setJumpToDisplaySet(null);
        }
      }
      return;
    }

    setExpandedStudyInstanceUIDs([...expandedStudyInstanceUIDs, StudyInstanceUID]);
    const madeInClient = true;
    requestDisplaySetCreationForStudy(displaySetService, StudyInstanceUID, madeInClient);
  }

  useEffect(() => {
    if (!jumpToDisplaySet) {
      return;
    }

    const element = document.getElementById(`thumbnail-${jumpToDisplaySet}`);

    if (element && typeof element.scrollIntoView === 'function') {
      // TODO: Any way to support IE here?
      element.scrollIntoView({ behavior: 'smooth', block: 'start' });

      setJumpToDisplaySet(null);
    }
  }, [jumpToDisplaySet, expandedStudyInstanceUIDs, activeTabName]);

  useEffect(() => {
    if (!jumpToDisplaySet || !jumpTargetStudyUID) {
      return;
    }

    const thumbnailLocation = _findTabAndStudyOfDisplaySet(
      jumpToDisplaySet,
      tabsRef.current,
      activeTabName
    );
    if (!thumbnailLocation || thumbnailLocation.StudyInstanceUID !== jumpTargetStudyUID) {
      return;
    }
    const { tabName, StudyInstanceUID } = thumbnailLocation;
    if (tabName !== activeTabName) {
      setActiveTabName(tabName);
    }
    setExpandedStudyInstanceUIDs(expanded =>
      expanded.includes(StudyInstanceUID) ? expanded : [...expanded, StudyInstanceUID]
    );
  }, [jumpToDisplaySet, jumpTargetStudyUID, activeTabName]);

  const studyLoadingPercent = useMemo(() => {
    const activeDisplaySets = displaySetService.getActiveDisplaySets?.() || [];
    if (!activeDisplaySets.length) {
      return 100;
    }

    // Initial study panel loading should track only the first display set.
    // Remaining instances/series continue in background without blocking the panel.
    const firstDisplaySet = activeDisplaySets[0];
    if (
      thumbnailNoImageModalities.includes(firstDisplaySet?.Modality) ||
      isStructuredReportDisplaySet(firstDisplaySet)
    ) {
      return 100;
    }
    const uid = firstDisplaySet?.displaySetInstanceUID;
    if (!uid) {
      return 100;
    }
    const fromState = displaySetsLoadingState?.[uid];
    const fromPrefetcher = studyPrefetcherService?.getDisplaySetLoadProgress?.(uid);
    const raw = fromState ?? fromPrefetcher;
    const progress = typeof raw === 'object' && raw != null ? raw.loadingProgress : raw;
    const normalized =
      typeof progress === 'number' && !Number.isNaN(progress)
        ? Math.max(0, Math.min(1, progress))
        : 0;
    return Math.round(normalized * 100);
  }, [displaySetService, displaySetsLoadingState, studyPrefetcherService, displaySets.length]);

  const hasRenderableDisplaySets = displaySetService.getActiveDisplaySets?.().length > 0;
  const hasViewportReadyWithDisplaySet = useMemo(() => {
    if (!viewports?.size) {
      return false;
    }
    for (const viewport of viewports.values()) {
      if (!viewport?.displaySetInstanceUIDs?.length) {
        continue;
      }
      if (viewport.isReady === true) {
        return true;
      }
      if (viewportHasOnlyNonImageDisplaySets(viewport, displaySetService)) {
        return true;
      }
    }
    return false;
  }, [viewports, displaySetService]);

  const [hasSeenFirstViewportReady, setHasSeenFirstViewportReady] = useState(hasCachedViewportReady);
  useEffect(() => {
    if (hasViewportReadyWithDisplaySet && !hasSeenFirstViewportReady) {
      setHasSeenFirstViewportReady(true);
      if (sessionKey) {
        studyPanelLoadSession.viewportReadySessionKeys.add(sessionKey);
      }
    }
  }, [hasViewportReadyWithDisplaySet, hasSeenFirstViewportReady, sessionKey]);

  useEffect(() => {
    const key = getStudySessionKey(StudyInstanceUIDs);
    setHasSeenFirstViewportReady(
      key !== '' && studyPanelLoadSession.viewportReadySessionKeys.has(key)
    );
    setHasLoadedViewports(key !== '' && studyPanelLoadSession.viewportReadySessionKeys.has(key));
    setPrefetchProgressTrackByUid({});
  }, [StudyInstanceUIDs.join(',')]);

  // Hide study panel loader as soon as first viewport is ready (first image available).
  const showInitialStudyLoading =
    isStudyPanelLoading ||
    (!hasSeenFirstViewportReady && hasRenderableDisplaySets && !hasViewportReadyWithDisplaySet);

  // Keep the study panel scrolled to the current layout page so page 3's
  // four instances sit together instead of leaving the last one off-screen.
  // Scroll only. A jump token also expands the study, and one queued while the
  // loading screen was up made the first chevron click close and reopen.
  //
  // That "first displayed thumbnail" is the earliest row in panel order. Images
  // are listed above DOC/SR, so opening a document into one viewport while the
  // other viewports still show images used to jump the panel back to the top.
  // Follow the active viewport instead when it is one of those document rows,
  // and leave the panel where it is if that row is already on screen.
  useEffect(() => {
    if (!displayedThumbnailsKey || showInitialStudyLoading) {
      return;
    }

    const displayed = new Set(activeDisplaySetInstanceUIDs);
    const activeViewport = viewports?.get(activeViewportId);
    const activeUid = activeViewport?.displaySetInstanceUIDs?.[0];
    const activeThumbnail = activeUid
      ? displaySets.find(ds => ds.displaySetInstanceUID === activeUid)
      : null;
    const activeIsDocument = isStudyPanelNoImageThumbnail(activeThumbnail);
    const target = activeIsDocument
      ? activeThumbnail
      : displaySets.find(ds => displayed.has(ds.displaySetInstanceUID));
    const displaySetInstanceUID = target?.displaySetInstanceUID;
    if (!displaySetInstanceUID) {
      return;
    }

    const element = document.getElementById(`thumbnail-${displaySetInstanceUID}`);
    if (element && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({
        behavior: 'smooth',
        block: activeIsDocument ? 'nearest' : 'start',
      });
    }
    // displayedThumbnailsKey already tracks which series are on screen.
    // Depending on the uid array or the viewport map re-ran this on every
    // loading tick and pulled the panel back to the first image.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayedThumbnailsKey, displaySets.length, showInitialStudyLoading]);
  // MoreDropdownMenu internally uses hooks, so compute menu components unconditionally
  // to keep PanelStudyBrowser hook order stable across loading/non-loading renders.
  const thumbnailMenuItems = MoreDropdownMenu({
    commandsManager,
    servicesManager,
    menuItemsKey: 'studyBrowser.thumbnailMenuItems',
  });
  const studyMenuItems = MoreDropdownMenu({
    commandsManager,
    servicesManager,
    menuItemsKey: 'studyBrowser.studyMenuItems',
  });

  return (
    <>
      <>
        <PanelStudyBrowserHeader
          viewPresets={viewPresets}
          updateViewPresetValue={updateViewPresetValue}
          actionIcons={actionIcons}
          updateActionIconValue={updateActionIconValue}
        />
        <Separator
          orientation="horizontal"
          className="bg-black"
          thickness="2px"
        />
      </>

      {showInitialStudyLoading ? (
        <div className="flex h-full min-h-[120px] items-center justify-center px-3">
          <div className="w-full max-w-[240px] space-y-2">
            <div className="text-primary-light text-center text-xs font-medium">
              Loading studies... {studyLoadingPercent}%
            </div>
            <ProgressLoadingBar progress={studyLoadingPercent} />
          </div>
        </div>
      ) : (
        <StudyBrowser
          tabs={tabs}
          servicesManager={servicesManager}
          activeTabName={activeTabName}
          expandedStudyInstanceUIDs={expandedStudyInstanceUIDs}
          onClickStudy={_handleStudyClick}
          onClickTab={clickedTabName => {
            setActiveTabName(clickedTabName);
          }}
          onClickUntrack={onClickUntrack}
          onClickThumbnail={() => {}}
          onDoubleClickThumbnail={onDoubleClickThumbnailHandler}
          activeDisplaySetInstanceUIDs={activeDisplaySetInstanceUIDs}
          onPrefetchDisplaySet={
            studyPrefetcherService?.prefetchDisplaySet ? handlePrefetchDisplaySet : undefined
          }
          onPrefetchStudy={studyPrefetcherService?.prefetchStudy ? handlePrefetchStudy : undefined}
          studyDownloadProgressByUID={studyDownloadProgressByUID}
          showSettings={actionIcons.find(icon => icon.id === 'settings')?.value}
          viewPresets={viewPresets}
          ThumbnailMenuItems={thumbnailMenuItems}
          StudyMenuItems={studyMenuItems}
        />
      )}
    </>
  );
}

export default PanelStudyBrowser;

/**
 * Maps from the DataSource's format to a naturalized object
 *
 * @param {*} studies
 */
function _mapDataSourceStudies(studies) {
  return studies.map(study => {
    // TODO: Why does the data source return in this format?
    return {
      AccessionNumber: study.accession,
      StudyDate: study.date,
      StudyDescription: study.description,
      NumInstances: study.instances,
      ModalitiesInStudy: study.modalities,
      PatientID: study.mrn,
      PatientName: study.patientName,
      StudyInstanceUID: study.studyInstanceUid,
      StudyTime: study.time,
    };
  });
}

function getDisplayedDisplaySetInstanceUIDs(viewports): string[] {
  const uids = new Set<string>();

  if (!viewports?.size) {
    return [];
  }

  for (const viewport of viewports.values()) {
    const list = viewport?.displaySetInstanceUIDs;

    if (Array.isArray(list)) {
      list.forEach(uid => {
        if (uid) {
          uids.add(uid);
        }
      });
    }

    if (viewport?.displaySetInstanceUID) {
      uids.add(viewport.displaySetInstanceUID);
    }
  }

  return Array.from(uids);
}

/**
 * Display set UIDs that are currently in viewports which are still loading (e.g. after switching to MPR/3D).
 */
function _getLayoutLoadingDisplaySetUIDs(viewports, isHangingProtocolLayout) {
  if (!isHangingProtocolLayout || !viewports || !viewports.size) {
    return new Set();
  }
  const uids = new Set();
  for (const viewport of viewports.values()) {
    if (viewport.isReady === false && viewport.displaySetInstanceUIDs?.length) {
      viewport.displaySetInstanceUIDs.forEach(uid => uids.add(uid));
    }
  }
  return uids;
}

/**
 * Per-thumbnail instance load progress (bar + percent) is noisy if shown for every series.
 * Only show it for series currently on a viewport or series the user explicitly preloaded.
 * `loadingProgress` is still passed through so preload / "fully loaded" logic stays correct.
 */
function applyStudyBrowserSeriesProgressVisibility(
  mappedThumbnails,
  activeDisplaySetInstanceUIDs,
  prefetchProgressTrackByUid
) {
  const active = new Set(activeDisplaySetInstanceUIDs || []);
  return mappedThumbnails.map(t => {
    if (thumbnailNoImageModalities.includes(t.modality)) {
      return {
        ...t,
        showInstanceLoadProgressUi: false,
        showStudyPanelProgress: false,
        isLayoutLoading: false,
      };
    }

    const uid = t.displaySetInstanceUID;
    const showUi = active.has(uid) || Boolean(prefetchProgressTrackByUid[uid]);
    if (showUi) {
      return { ...t, showInstanceLoadProgressUi: true };
    }
    return { ...t, showInstanceLoadProgressUi: false, isLayoutLoading: false };
  });
}

function _mapDisplaySets(
  displaySets,
  displaySetLoadingState,
  thumbnailImageSrcMap,
  viewports,
  isHangingProtocolLayout = false
) {
  const layoutLoadingUIDs = _getLayoutLoadingDisplaySetUIDs(viewports, isHangingProtocolLayout);
  const thumbnailDisplaySets = [];
  const thumbnailNoImageDisplaySets = [];
  displaySets
    .filter(ds => !ds.excludeFromThumbnailBrowser)
    .forEach(ds => {
      const { thumbnailSrc, displaySetInstanceUID } = ds;
      const componentType = _getComponentType(ds);

      const array =
        componentType === 'thumbnail' ? thumbnailDisplaySets : thumbnailNoImageDisplaySets;

      const raw = displaySetLoadingState?.[displaySetInstanceUID];
      const loadingProgress =
        typeof raw === 'object' && raw != null ? raw.loadingProgress : raw;
      const loadingNumInstances =
        typeof raw === 'object' && raw != null ? raw.numInstances : undefined;
      const showStudyPanelProgress = Boolean(
        typeof raw === 'object' && raw != null && raw.showStudyPanelProgress
      );
      const failedInstances = typeof raw === 'object' && raw != null ? raw.failed ?? 0 : 0;
      const isLayoutLoading = layoutLoadingUIDs.has(displaySetInstanceUID);

      array.push({
        displaySetInstanceUID,
        description: ds.SeriesDescription || '',
        seriesNumber: ds.SeriesNumber,
        SeriesNumber: ds.SeriesNumber,
        SeriesInstanceUID: ds.SeriesInstanceUID,
        SeriesDate: ds.SeriesDate,
        SeriesTime: ds.SeriesTime,
        InstanceNumber: ds.instanceNumber ?? ds.InstanceNumber,
        instanceNumber: ds.instanceNumber ?? ds.InstanceNumber,
        AcquisitionNumber: ds.AcquisitionNumber ?? ds.instances?.[0]?.AcquisitionNumber,
        AcquisitionDateTime:
          ds.AcquisitionDateTime ??
          ds.acquisitionDatetime ??
          ds.instance?.AcquisitionDateTime ??
          ds.instances?.[0]?.AcquisitionDateTime,
        acquisitionDatetime:
          ds.acquisitionDatetime ??
          ds.AcquisitionDateTime ??
          ds.instance?.AcquisitionDateTime ??
          ds.instances?.[0]?.AcquisitionDateTime,
        ContentDate: ds.ContentDate ?? ds.instance?.ContentDate ?? ds.instances?.[0]?.ContentDate,
        ContentTime: ds.ContentTime ?? ds.instance?.ContentTime ?? ds.instances?.[0]?.ContentTime,
        SOPInstanceUID:
          ds.SOPInstanceUID ?? ds.instance?.SOPInstanceUID ?? ds.instances?.[0]?.SOPInstanceUID,
        modality: ds.Modality,
        Modality: ds.Modality,
        seriesDate: formatDate(ds.SeriesDate),
        numInstances: loadingNumInstances ?? ds.numImageFrames,
        loadingProgress,
        showStudyPanelProgress,
        failedInstances,
        isLayoutLoading,
        countIcon: ds.countIcon,
        messages: ds.messages,
        StudyInstanceUID: ds.StudyInstanceUID,
        componentType,
        imageSrc: thumbnailSrc || thumbnailImageSrcMap[displaySetInstanceUID],
        dragData: {
          type: 'displayset',
          displaySetInstanceUID,
          // .. Any other data to pass
        },
        isHydratedForDerivedDisplaySet: ds.isHydrated,
      });
    });

  return [...thumbnailDisplaySets, ...thumbnailNoImageDisplaySets];
}

function _getComponentType(ds) {
  if (
    thumbnailNoImageModalities.includes(ds.Modality) ||
    ds?.unsupported ||
    ds.thumbnailSrc === null
  ) {
    return 'thumbnailNoImage';
  }

  return 'thumbnail';
}

function getImageIdForThumbnail(displaySet, imageIds) {
  let imageId;
  if (displaySet.isDynamicVolume) {
    const timePoints = displaySet.dynamicVolumeInfo.timePoints;
    const middleIndex = Math.floor(timePoints.length / 2);
    const middleTimePointImageIds = timePoints[middleIndex];
    imageId = middleTimePointImageIds[Math.floor(middleTimePointImageIds.length / 2)];
  } else if (imageIds?.length) {
    // US clips open on frame 1; using it here means the thumbnail download is
    // also the viewport's first frame (same cache entry), so the tile paints instantly.
    const index = displaySet.Modality === 'US' ? 0 : Math.floor(imageIds.length / 2);
    imageId = imageIds[index];
  }
  return imageId ? normalizeJpegImageId(imageId) : imageId;
}

async function loadThumbnailForDisplaySet({ displaySet, dataSource, getImageSrc }) {
  if (!displaySet || displaySet.unsupported) {
    return null;
  }

  const imageIds = dataSource.getImageIdsForDisplaySet(displaySet);
  const imageId = getImageIdForThumbnail(displaySet, imageIds);

  if (!imageId) {
    return null;
  }

  let thumbnailSrc = displaySet.thumbnailSrc;

  if (!thumbnailSrc && displaySet.getThumbnailSrc) {
    try {
      thumbnailSrc = await displaySet.getThumbnailSrc({ getImageSrc });
    } catch {
      thumbnailSrc = null;
    }
  }

  if (!thumbnailSrc) {
    try {
      thumbnailSrc = await getImageSrc(imageId);
    } catch (error) {
      console.warn('Study browser thumbnail failed', displaySet.displaySetInstanceUID, error);
      return null;
    }
  }

  if (thumbnailSrc) {
    displaySet.thumbnailSrc = thumbnailSrc;
  }

  return thumbnailSrc;
}

function _findTabAndStudyOfDisplaySet(
  displaySetInstanceUID: string,
  tabs: TabsProps,
  currentTabName: string
) {
  const current = tabs.find(tab => tab.name===currentTabName) || tabs[0];
  const biasedTabs = [current, ...tabs];

  for (let t = 0; t < biasedTabs.length; t++) {
    const study = biasedTabs[t].studies.find(study => study.displaySets.find(ds => ds.displaySetInstanceUID ===displaySetInstanceUID));
    if (study) {
      return {
        tabName: biasedTabs[t].name,
        StudyInstanceUID: study.studyInstanceUid,
      };
    }
  }
}
