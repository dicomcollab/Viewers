/* eslint-disable @typescript-eslint/no-namespace */
import HangingProtocolServiceType from '../services/HangingProtocolService';
import CustomizationServiceType from '../services/CustomizationService';
import MeasurementServiceType from '../services/MeasurementService';
import ViewportGridServiceType from '../services/ViewportGridService';
import ToolbarServiceType from '../services/ToolBarService';
import DisplaySetServiceType from '../services/DisplaySetService';
import UINotificationServiceType from '../services/UINotificationService';
import UIModalServiceType from '../services/UIModalService';
import WorkflowStepsServiceType from '../services/WorkflowStepsService';
import CineServiceType from '../services/CineService';
import UserAuthenticationServiceType from '../services/UserAuthenticationService';
import PanelServiceType from '../services/PanelService';
import UIDialogServiceType from '../services/UIDialogService';
import UIViewportDialogServiceType from '../services/UIViewportDialogService';
import StudyPrefetcherServiceType from '../services/StudyPrefetcherService';
import type { MultiMonitorService } from '../services/MultiMonitorService';

import ServicesManagerType from '../services/ServicesManager';
import CommandsManagerType from '../classes/CommandsManager';
import ExtensionManagerType from '../extensions/ExtensionManager';

import Hotkey from '../classes/Hotkey';

import * as CommandTypes from './Command';
import * as ColorTypes from './Color';
import * as ConsumerTypes from './Consumer';
import * as DataSourceTypes from './DataSource';
import * as DataSourceConfigurationAPITypes from './DataSourceConfigurationAPI';
import * as DisplaySetTypes from './DisplaySet';
import * as HangingProtocolTypes from './HangingProtocol';
import * as IPubSubTypes from './IPubSub';
import * as PanelModuleTypes from './PanelModule';
import * as StudyMetadataTypes from './StudyMetadata';
import * as ViewportGridTypes from './ViewportGridType';

import { StepOptions, TourOptions } from 'shepherd.js';

declare global {
  namespace AppTypes {
    export type ServicesManager = ServicesManagerType;
    export type CommandsManager = CommandsManagerType;
    export type ExtensionManager = ExtensionManagerType;
    export type HangingProtocolService = HangingProtocolServiceType;
    export type CustomizationService = CustomizationServiceType;
    export type MeasurementService = MeasurementServiceType;
    export type DisplaySetService = DisplaySetServiceType;
    export type ToolbarService = ToolbarServiceType;
    export type ViewportGridService = ViewportGridServiceType;
    export type UIModalService = UIModalServiceType;
    export type UINotificationService = UINotificationServiceType;
    export type WorkflowStepsService = WorkflowStepsServiceType;
    export type CineService = CineServiceType;
    export type UserAuthenticationService = UserAuthenticationServiceType;
    export type UIDialogService = UIDialogServiceType;
    export type UIViewportDialogService = UIViewportDialogServiceType;
    export type PanelService = PanelServiceType;
    export type StudyPrefetcherService = StudyPrefetcherServiceType;

    export interface Managers {
      servicesManager?: ServicesManager;
      commandsManager?: CommandsManager;
      extensionManager?: ExtensionManager;
    }

    export interface Services {
      hangingProtocolService?: HangingProtocolServiceType;
      customizationService?: CustomizationServiceType;
      measurementService?: MeasurementServiceType;
      displaySetService?: DisplaySetServiceType;
      toolbarService?: ToolbarServiceType;
      viewportGridService?: ViewportGridServiceType;
      uiModalService?: UIModalServiceType;
      uiNotificationService?: UINotificationServiceType;
      workflowStepsService?: WorkflowStepsServiceType;
      cineService?: CineServiceType;
      userAuthenticationService?: UserAuthenticationServiceType;
      uiDialogService?: UIDialogServiceType;
      uiViewportDialogService?: UIViewportDialogServiceType;
      panelService?: PanelServiceType;
      studyPrefetcherService?: StudyPrefetcherServiceType;
      multiMonitorService?: MultiMonitorService;
    }

    export interface Config {
      studyBrowserMode?: 'all' | 'primary';
      routerBasename?: string;
      customizationService?: CustomizationServiceType;
      extensions?: string[];
      modes?: string[];
      experimentalStudyBrowserSort?: boolean;
      defaultDataSourceName?: string;
      hotkeys?: Record<string, Hotkey> | Hotkey[];
      preferSizeOverAccuracy?: boolean;
      useNorm16Texture?: boolean;
      useCPURendering?: boolean;
      strictZSpacingForVolumeViewport?: boolean;
      useCursors?: boolean;
      maxCacheSize?: number;
      max3DTextureSize?: number;
      showWarningMessageForCrossOrigin?: boolean;
      showCPUFallbackMessage?: boolean;
      maxNumRequests?: {
        interaction?: number;
        prefetch?: number;
        thumbnail?: number;
        compute?: number;
      };
      maxNumberOfWebWorkers?: number;
      acceptHeader?: string[];
      investigationalUseDialog?: {
        option: 'always' | 'never' | 'configure';
        days?: number;
      };
      groupEnabledModesFirst?: boolean;
      measurementTrackingMode?: 'standard' | 'simplified' | 'none';
      disableConfirmationPrompts?: boolean;
      showPatientInfo?: 'visible' | 'visibleCollapsed' | 'disabled' | 'visibleReadOnly';
      requestTransferSyntaxUID?: string;
      omitQuotationForMultipartRequest?: boolean;
      modesConfiguration?: {
        [key: string]: object;
      };
      showLoadingIndicator?: boolean;
      supportsWildcard?: boolean;
      allowMultiSelectExport?: boolean;
      activateViewportBeforeInteraction?: boolean;
      autoPlayCine?: boolean;
      /**
       * Ultrasound / multiframe cine player preferences.
       * Prefer cookie userPreferences_cinePreferences from RIS when available.
       * @example { showFps: true, showFr: false, autoPlay: true }
       */
      cinePreferences?: {
        showFps?: boolean;
        showFr?: boolean;
        autoPlay?: boolean;
      };
      showStudyList?: boolean;
      /** When true, RIS fallbacks use local dev portal (192.168.1.120:5173) and dev API. */
      isDev?: boolean;
      /** RIS / Synapse worklist URL (used for root redirect and optional header link). */
      risWorklistUrl?: string;
      /** Optional URL for `/` root redirect; defaults to risWorklistUrl / env / built-in worklist. */
      risRootRedirectUrl?: string;
      /** Optional URL for 401 / unauthenticated redirect; defaults to risWorklistUrl or built-in login URL. */
      risAuthRedirectUrl?: string;
      /** When false, no RIS navigation on 401 or handleUnauthenticated. Default true. */
      redirectToRisOn401?: boolean;
      /** When false, `/` shows OHIF worklist instead of redirecting to RIS. */
      redirectRootToRis?: boolean;
      /** RIS report / return URL for the viewer header; falls back to risWorklistUrl when unset. */
      risReportUrl?: string;
      /** RIS API origin for viewDicomImg / overrides; defaults to env REACT_APP_RIS_API_BASE / built-in. */
      risApiBase?: string;
      /**
       * When true, “← Report” POSTs to handleDicom/viewDicomImg with the study UID and JWT (cookie),
       * then navigates to `data.url` from the response (e.g. Lens report viewer).
       */
      risReportUseViewDicomApi?: boolean;
      /** Path under risApiBase for report redirect API; default `/api/v1/handleDicom/viewDicomImg`. */
      risViewDicomImgPath?: string;
      /** Preferences / hotkey API base (…/api/v1/preferences); env REACT_APP_BACKEND_HOTKEY_URL overrides. */
      backendHotkeyUrl?: string;
      /** Local/dev report SPA origin (default http://localhost:5173). Used when the viewer runs on localhost / 127.0.0.1. */
      createReportAppBaseUrl?: string;
      /** Production report SPA origin (e.g. https://synapse.med-pacs.com). Used when the viewer is not local; falls back to risWorklistUrl origin if unset. */
      createReportAppBaseUrlProduction?: string;
      whiteLabeling?: Record<string, unknown>;
      httpErrorHandler?: (error: Error) => void;
      dangerouslyUseDynamicConfig?: {
        enabled: boolean;
        regex: RegExp;
      };
      onConfiguration?: (
        dicomWebConfig: Record<string, unknown>,
        options: Record<string, unknown>
      ) => Record<string, unknown>;
      dataSources?: Record<string, unknown>;
      oidc?: Record<string, unknown>;
      peerImport?: (moduleId: string) => Promise<Record<string, unknown>>;
      studyPrefetcher?: {
        enabled: boolean;
        displaySetsCount: number;
        maxNumPrefetchRequests: number;
        order: 'closest' | 'downward' | 'upward';
        /** Look-ahead loads only the first N frames per display set (0 = all). */
        maxImagesPerDisplaySetToPrefetch?: number;
        /** Look-ahead covers every display set of the study instead of `displaySetsCount`. */
        prefetchAllSeries?: boolean;
        /** Share of the decoded-image cache prefetched frames may use before prefetch stops. */
        maxCacheFraction?: number;
        /** Concurrent prefetch while the active viewport is still loading. */
        maxPrefetchWhenActiveLoading?: number;
        /** Concurrent prefetch while cine plays. */
        maxPrefetchWhilePlaying?: number;
        /** Download the whole open study in the background without a click. */
        autoDownloadStudy?: boolean;
      };
      /** Cloud studies: decode color JPEG frames inside DICOM (ultrasound) in workers. */
      workerColorJpegDecode?: boolean;
      /**
       * Cloud clips loaded as stored: show them while they download, straight from storage.
       * Single images: many in one answer of the PACS (imageBundles).
       */
      cloudFileStreaming?: {
        enabled?: boolean;
        directStorage?: boolean;
        imageBundles?: boolean;
      };
      /** Image series whose metadata is loaded before the first image shows (0 = all). */
      initialSeriesMetadataCount?: number;
      /** HU / PET value of the voxel under the mouse (default on; false hides it). */
      showHoverPixelValue?: boolean;
      /** US cine: wait for decoded frames (true) or play on with empty frames (false, default). */
      cineBuffer?: {
        waitForFrames?: boolean;
        startSeconds?: number;
        minStartFrames?: number;
        maxStartFrames?: number;
        resumeFraction?: number;
      };
      /** Overrides used only while a MedPacsLocalCache dicomjson study is open. */
      localCachePerformance?: {
        enabled?: boolean;
        hosts?: string[];
        maxNumRequests?: Partial<Record<'interaction' | 'thumbnail' | 'prefetch' | 'compute', number>>;
        studyPrefetcher?: Record<string, unknown>;
      };
      /** US clip download concurrency (requests sent outside the Cornerstone pool). */
      usClipBuffer?: {
        maxInFlightPerClip?: number;
        maxInFlightTotal?: number;
      };
      /** Background work holds back while viewports wait for their first image (ms cap). */
      viewportDemand?: {
        maxInitialPhaseMs?: number;
      };
      /** Parent RIS postMessage bridge: AUTH_SESSION (cross-origin token) and LOAD_STUDY */
      risPostMessage?: {
        enabled?: boolean;
        /** Exact origins allowed to send AUTH_SESSION / LOAD_STUDY (event.origin must match) */
        allowedOrigins?: string[];
      };
      /** Parent RIS AUTH_SESSION handoff (token/cookies when shared cookies unavailable) */
      risAuthSession?: {
        enabled?: boolean;
        /** Exact origins allowed to send AUTH_SESSION (event.origin must match) */
        allowedOrigins?: string[];
      };
      /**
       * Dev/demo: when true, the root page shows a 50/50 split with the viewer embedded in an iframe
       * (simulates RIS embed). The iframe child loads normally and uses iframe layout/toolbar mode.
       */
      iframePreviewHalfScreen?: boolean;
      /**
       * Clinical PACS backend: `medpacs` = existing Med-PACS DICOMweb; `azurepacs` = Azure Health Data Services DICOM v2 (Bearer, /v2).
       */
      pacsIntegration?: 'medpacs' | 'azurepacs';
      /**
       * When true with `azurepacs`, DICOMweb uses cookie Bearer (same as medpacs) instead of `AZURE_PACS_TOKEN` (proxy to Azure).
       */
      azurePacsPreferCookieAuth?: boolean;
    }

    export interface Test {
      services?: Services;
      commandsManager?: CommandsManager;
      extensionManager?: ExtensionManager;
      config?: Config;
    }

    // Add Command namespace to AppTypes
    export namespace Commands {
      export type SimpleCommand = CommandTypes.SimpleCommand;
      export type ComplexCommand = CommandTypes.ComplexCommand;
      export type Command = CommandTypes.Command;
      export type RunCommand = CommandTypes.RunCommand;
      export interface Commands extends CommandTypes.Commands {}
    }

    // Color types
    export type RGB = ColorTypes.RGB;

    // Consumer types
    export type Consumer = ConsumerTypes.Consumer;

    // DataSource types
    export type DataSourceDefinition = DataSourceTypes.DataSourceDefinition;

    // DataSourceConfigurationAPI types
    export namespace DataSourceConfiguration {
      export type BaseDataSourceConfigurationAPIItem =
        DataSourceConfigurationAPITypes.BaseDataSourceConfigurationAPIItem;
      export type BaseDataSourceConfigurationAPI =
        DataSourceConfigurationAPITypes.BaseDataSourceConfigurationAPI;
    }

    // DisplaySet types
    export type DisplaySet = DisplaySetTypes.DisplaySet;
    export type DisplaySetSeriesMetadataInvalidatedEvent =
      DisplaySetTypes.DisplaySetSeriesMetadataInvalidatedEvent;

    // HangingProtocol types
    export namespace HangingProtocol {
      export type DisplaySetInfo = HangingProtocolTypes.DisplaySetInfo;
      export type ViewportMatchDetails = HangingProtocolTypes.ViewportMatchDetails;
      export type DisplaySetMatchDetails = HangingProtocolTypes.DisplaySetMatchDetails;
      export type DisplaySetAndViewportOptions = HangingProtocolTypes.DisplaySetAndViewportOptions;
      export type DisplayArea = HangingProtocolTypes.DisplayArea;
      export type SetProtocolOptions = HangingProtocolTypes.SetProtocolOptions;
      export type HangingProtocolMatchDetails = HangingProtocolTypes.HangingProtocolMatchDetails;
      export type ConstraintValue = HangingProtocolTypes.ConstraintValue;
      export type Constraint = HangingProtocolTypes.Constraint;
      export type MatchingRule = HangingProtocolTypes.MatchingRule;
      export type ViewportLayoutOptions = HangingProtocolTypes.ViewportLayoutOptions;
      export type ViewportStructure = HangingProtocolTypes.ViewportStructure;
      export type DisplaySetSelector = HangingProtocolTypes.DisplaySetSelector;
      export type SyncGroup = HangingProtocolTypes.SyncGroup;
      export type CustomOptionAttribute<T> = HangingProtocolTypes.CustomOptionAttribute<T>;
      export type CustomOption<T> = HangingProtocolTypes.CustomOption<T>;
      export type initialImageOptions = HangingProtocolTypes.initialImageOptions;
      export type ViewportOptions = HangingProtocolTypes.ViewportOptions;
      export type DisplaySetOptions = HangingProtocolTypes.DisplaySetOptions;
      export type Viewport = HangingProtocolTypes.Viewport;
      export type StageStatus = HangingProtocolTypes.StageStatus;
      export type StageActivation = HangingProtocolTypes.StageActivation;
      export type ProtocolStage = HangingProtocolTypes.ProtocolStage;
      export type ProtocolNotifications = HangingProtocolTypes.ProtocolNotifications;
      export type Protocol = HangingProtocolTypes.Protocol;
      export type ProtocolGenerator = HangingProtocolTypes.ProtocolGenerator;
      export type HPInfo = HangingProtocolTypes.HPInfo;
    }

    // IPubSub types
    export namespace PubSub {
      export type IPubSub = IPubSubTypes.default;
      export type Subscription = IPubSubTypes.Subscription;
    }

    // PanelModule types
    export namespace PanelModule {
      export type Panel = PanelModuleTypes.Panel;
      export type ActivatePanelTriggers = PanelModuleTypes.ActivatePanelTriggers;
      export type PanelEvent = PanelModuleTypes.PanelEvent;
      export type ActivatePanelEvent = PanelModuleTypes.ActivatePanelEvent;
    }

    // StudyMetadata types
    export namespace StudyMetadata {
      export type PatientMetadata = StudyMetadataTypes.PatientMetadata;
      export type StudyMetadata = StudyMetadataTypes.StudyMetadata;
      export type SeriesMetadata = StudyMetadataTypes.SeriesMetadata;
      export type InstanceMetadata = StudyMetadataTypes.InstanceMetadata;
    }

    // ViewportGrid types
    export namespace ViewportGrid {
      export type Viewport = ViewportGridTypes.GridViewport;
      export type Layout = ViewportGridTypes.Layout;
      export type State = ViewportGridTypes.ViewportGridState;
      export type Viewports = ViewportGridTypes.GridViewports;
      export type GridViewportOptions = ViewportGridTypes.GridViewportOptions;
    }
  }

  export interface PresentationIds {}

  export type withAppTypes<T = object> = T &
    AppTypes.Services &
    AppTypes.Managers & {
      [key: string]: unknown;
    } & AppTypes.Config;

  export type withTestTypes<T = object> = T & AppTypes.Test;
}
