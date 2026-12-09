import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type {
  AOIGeometry,
  AnalysisResponse,
  AnalysisResult,
  AnalysisTaskType,
  InputMode,
  ManualUploadedScene,
  SceneInputSlot,
  SelectedInputs,
  SentinelScene,
  ThemeMode,
  WorkflowStep,
} from '@/types/satquery';
import {
  buildDemoAnalysisResult,
  runAnalysis,
  searchSentinelScenes,
} from '@/services/api';
import { evaluateCompatibility, getActiveSlotsForMode } from '@/utils/compatibility';
import TopBar from '@/components/TopBar';
import MapCanvas, {
  type MapTargetCommand,
  type OverlayVisibility,
} from '@/components/MapCanvas';
import LeftPanel from '@/components/LeftPanel';
import RightPanel from '@/components/RightPanel';
import IntroOverlay from '@/components/intro/IntroOverlay';
import LoginScreen, { type UserSession } from '@/components/LoginScreen';

const INITIAL_INPUTS: SelectedInputs = {
  primary: null,
  optical: null,
  sar: null,
  before: null,
  after: null,
};

const SLOT_LABELS: Record<SceneInputSlot['slotKey'], string> = {
  primary: 'Primary Scene',
  optical: 'Optical (S2)',
  sar: 'SAR Radar (S1)',
  before: 'Before (T1)',
  after: 'After (T2)',
};

const CURRENT_YEAR = new Date().getFullYear();
const THEME_KEY = 'satyadristi_theme';
const USER_KEY = 'satyadristi_user';

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // ignore storage restrictions
    }
    return 'dark';
  });

  const [userSession, setUserSession] = useState<UserSession | null>(() => {
    try {
      const raw = localStorage.getItem(USER_KEY);
      if (raw) return JSON.parse(raw) as UserSession;
    } catch {
      // ignore storage errors
    }
    return null;
  });

  // Always start automatically with the 16s intro on every page load / refresh
  const [showIntro, setShowIntro] = useState<boolean>(true);
  const [showLogin, setShowLogin] = useState<boolean>(false);

  const [activeStep, setActiveStep] = useState<WorkflowStep>(1);
  const [leftOpen, setLeftOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true,
  );
  const [rightOpen, setRightOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1200 : false,
  );

  // Core workflow state
  const [mode, setMode] = useState<InputMode>('single');
  const [aoi, setAoi] = useState<AOIGeometry | null>(null);
  const [isDrawingAoi, setIsDrawingAoi] = useState(false);
  const [mapCommand, setMapCommand] = useState<MapTargetCommand | null>(null);

  // Real Sentinel STAC search state
  const [searchYear, setSearchYear] = useState<number | 'all'>(CURRENT_YEAR);
  const [maxCloudCover, setMaxCloudCover] = useState<number>(30);
  const [sensorFilter, setSensorFilter] = useState<'auto' | 'optical' | 'sar' | 'both'>(
    'auto',
  );
  const [scenes, setScenes] = useState<SentinelScene[]>([]);
  const [scenesLoading, setScenesLoading] = useState(false);
  const [scenesError, setScenesError] = useState<string | null>(null);
  const [searchNonce, setSearchNonce] = useState(0);
  const stacAbortRef = useRef<AbortController | null>(null);

  // Selected imagery slots
  const [selectedInputs, setSelectedInputs] = useState<SelectedInputs>(INITIAL_INPUTS);
  const [swipePercent, setSwipePercent] = useState(50);
  const [swipeEnabled, setSwipeEnabled] = useState(false);

  // Question, task, execution & results
  const [task, setTask] = useState<AnalysisTaskType>('auto');
  const [question, setQuestion] = useState('Describe the land cover and major objects.');
  const [running, setRunning] = useState(false);
  const [lastResponse, setLastResponse] = useState<AnalysisResponse | null>(null);
  const [activeResult, setActiveResult] = useState<AnalysisResult | null>(null);
  const [history, setHistory] = useState<AnalysisResult[]>([]);

  // Map overlays visibility
  const [overlays, setOverlays] = useState<OverlayVisibility>({
    boundingBoxes: true,
    masks: true,
    changeMap: true,
    sceneFootprints: true,
    scenePreviews: false,
  });

  // Apply theme attribute to document root
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  // Active slots & compatibility evaluation
  const activeSlots = useMemo(
    () => getActiveSlotsForMode(mode, selectedInputs),
    [mode, selectedInputs],
  );

  const compatibility = useMemo(
    () => evaluateCompatibility(mode, selectedInputs, aoi),
    [mode, selectedInputs, aoi],
  );

  const requiredSceneCount = mode === 'single' ? 1 : 2;
  const hasRequiredScenes = activeSlots.length >= requiredSceneCount;

  // Determine STAC collections based on filter & mode
  const targetCollections = useMemo((): Array<'sentinel-2-l2a' | 'sentinel-1-grd'> => {
    if (sensorFilter === 'optical') return ['sentinel-2-l2a'];
    if (sensorFilter === 'sar') return ['sentinel-1-grd'];
    if (sensorFilter === 'both') return ['sentinel-2-l2a', 'sentinel-1-grd'];
    // auto: select collections appropriate for the chosen analysis mode
    if (mode === 'optical_sar') return ['sentinel-2-l2a', 'sentinel-1-grd'];
    if (mode === 'before_after') return ['sentinel-2-l2a'];
    return ['sentinel-2-l2a'];
  }, [sensorFilter, mode]);

  // Automatic real Sentinel STAC search whenever AOI or filters change (cancels stale requests)
  useEffect(() => {
    stacAbortRef.current?.abort();
    if (!aoi || aoi.exceedsLimit || aoi.belowMinLimit) {
      setScenes([]);
      setScenesLoading(false);
      setScenesError(null);
      return;
    }

    const controller = new AbortController();
    stacAbortRef.current = controller;
    setScenesLoading(true);
    setScenesError(null);

    searchSentinelScenes(
      {
        aoi,
        collections: targetCollections,
        year: searchYear,
        maxCloudCover,
        limit: 20,
      },
      controller.signal,
    )
      .then((results) => {
        if (controller.signal.aborted) return;
        setScenes(results);
        setScenesLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted || (err as Error).name === 'AbortError') return;
        setScenesError(err instanceof Error ? err.message : 'Unable to reach Sentinel STAC');
        setScenesLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [aoi, targetCollections, searchYear, maxCloudCover, searchNonce]);

  const handleFlyTo = useCallback((lat: number, lon: number, zoom = 11) => {
    setMapCommand({ lat, lon, zoom, nonce: Date.now() });
  }, []);

  const handleIntroFinished = useCallback(() => {
    setShowIntro(false);
  }, []);

  const handleSignOut = useCallback(() => {
    setUserSession(null);
    try {
      localStorage.removeItem(USER_KEY);
    } catch {
      // ignore
    }
    setShowLogin(true);
  }, []);

  const isWorkbenchActive = !showIntro && !showLogin;

  const handleAoiChange = useCallback((nextAoi: AOIGeometry | null) => {
    setAoi(nextAoi);
    if (nextAoi && !nextAoi.exceedsLimit) {
      setActiveStep(3);
      setLeftOpen(true);
    }
  }, []);

  const handleAssignCatalogueScene = useCallback(
    (slotKey: SceneInputSlot['slotKey'], scene: SentinelScene) => {
      setSelectedInputs((prev) => ({
        ...prev,
        [slotKey]: {
          slotKey,
          label: SLOT_LABELS[slotKey],
          source: 'catalogue',
          scene,
        },
      }));
      setOverlays((prev) => ({ ...prev, sceneFootprints: true }));
    },
    [],
  );

  const handleAssignUpload = useCallback(
    (slotKey: SceneInputSlot['slotKey'], upload: ManualUploadedScene) => {
      setSelectedInputs((prev) => ({
        ...prev,
        [slotKey]: {
          slotKey,
          label: SLOT_LABELS[slotKey],
          source: 'upload',
          upload,
        },
      }));
    },
    [],
  );

  const handleClearSlot = useCallback((slotKey: SceneInputSlot['slotKey']) => {
    setSelectedInputs((prev) => {
      const existing = prev[slotKey];
      if (existing?.source === 'upload' && existing.upload?.previewUrl) {
        URL.revokeObjectURL(existing.upload.previewUrl);
      }
      return { ...prev, [slotKey]: null };
    });
  }, []);

  const handleSwapBeforeAfter = useCallback(() => {
    setSelectedInputs((prev) => ({
      ...prev,
      before: prev.after
        ? { ...prev.after, slotKey: 'before', label: SLOT_LABELS.before }
        : null,
      after: prev.before
        ? { ...prev.before, slotKey: 'after', label: SLOT_LABELS.after }
        : null,
    }));
  }, []);

  const handleToggleOverlay = useCallback((key: keyof OverlayVisibility) => {
    setOverlays((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleSelectStep = useCallback((step: WorkflowStep) => {
    setActiveStep(step);
    if (step <= 3) {
      setLeftOpen(true);
    } else {
      setRightOpen(true);
    }
  }, []);

  const handleRunAnalysis = useCallback(async () => {
    setRunning(true);
    setActiveStep(5);
    setRightOpen(true);
    try {
      const response = await runAnalysis({
        mode,
        task,
        question,
        aoi,
        inputs: activeSlots,
        compatibility,
      });
      setLastResponse(response);
      if (response.status === 'ok') {
        setActiveResult(response.result);
        setHistory((prev) => [response.result, ...prev.slice(0, 19)]);
        setOverlays((prev) => ({
          ...prev,
          boundingBoxes: true,
          masks: response.result.masks.length > 0,
          changeMap: response.result.changePolygons.length > 0,
        }));
      }
    } finally {
      setRunning(false);
    }
  }, [mode, task, question, aoi, activeSlots, compatibility]);

  const handleViewDemoResult = useCallback(
    (simulateLowConfidence: boolean) => {
      const demo = buildDemoAnalysisResult({
        mode,
        task,
        question,
        aoi,
        inputs: activeSlots,
        simulateLowConfidence,
      });
      setActiveResult(demo);
      setHistory((prev) => [demo, ...prev.slice(0, 19)]);
      setActiveStep(5);
      setRightOpen(true);
      setOverlays((prev) => ({
        ...prev,
        boundingBoxes: true,
        masks: true,
        changeMap: demo.changePolygons.length > 0,
      }));
      // Fit map to AOI or Delhi demo area so overlays are immediately visible
      if (aoi) {
        setMapCommand({
          lat: aoi.centroid[0],
          lon: aoi.centroid[1],
          bounds: [
            [aoi.bbox[1], aoi.bbox[0]],
            [aoi.bbox[3], aoi.bbox[2]],
          ],
          nonce: Date.now(),
        });
      } else {
        setMapCommand({
          lat: 28.62,
          lon: 77.22,
          bounds: [
            [28.55, 77.13],
            [28.69, 77.31],
          ],
          nonce: Date.now(),
        });
      }
    },
    [mode, task, question, aoi, activeSlots],
  );

  const completedSteps: Record<WorkflowStep, boolean> = useMemo(
    () => ({
      1: true,
      2: Boolean(aoi && !aoi.exceedsLimit),
      3: hasRequiredScenes,
      4: Boolean(question.trim()),
      5: Boolean(activeResult),
    }),
    [aoi, hasRequiredScenes, question, activeResult],
  );

  // Contextual next-action bar so first-time users always see the next logical step
  const nextAction = useMemo(() => {
    if (!aoi) {
      return {
        label: 'Draw an Area of Interest on the map or pick an Indian city preset.',
        cta: 'Draw AOI',
        action: () => {
          setActiveStep(2);
          setIsDrawingAoi(true);
        },
      };
    }
    if (aoi.exceedsLimit) {
      return {
        label: 'AOI exceeds 10,000 km² limit. Draw a smaller rectangle.',
        cta: 'Redraw AOI',
        action: () => {
          setActiveStep(2);
          setIsDrawingAoi(true);
        },
      };
    }
    if (!hasRequiredScenes) {
      return {
        label:
          mode === 'single'
            ? 'Select a Sentinel scene (or upload a GeoTIFF) in Step 3.'
            : mode === 'optical_sar'
              ? 'Assign both an Optical (S2) and SAR (S1) scene in Step 3.'
              : 'Assign both Before (T1) and After (T2) scenes in Step 3.',
        cta: 'Select Scenes',
        action: () => {
          setActiveStep(3);
          setLeftOpen(true);
        },
      };
    }
    if (!activeResult) {
      return {
        label: 'Ask a plain-language question and run analysis or view sample output.',
        cta: 'Ask Question',
        action: () => {
          setActiveStep(4);
          setRightOpen(true);
        },
      };
    }
    return {
      label: 'Inspect spatial overlays on the map or download your scientific report.',
      cta: 'View Results',
      action: () => {
        setActiveStep(5);
        setRightOpen(true);
      },
    };
  }, [aoi, hasRequiredScenes, mode, activeResult]);

  return (
    <div
      className="h-screen w-screen flex flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
    >
      <TopBar
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        activeStep={activeStep}
        completedSteps={completedSteps}
        onSelectStep={handleSelectStep}
        leftOpen={leftOpen}
        rightOpen={rightOpen}
        onToggleLeft={() => setLeftOpen((v) => !v)}
        onToggleRight={() => setRightOpen((v) => !v)}
        userSession={userSession}
        onOpenLogin={() => setShowLogin(true)}
        onSignOut={handleSignOut}
      />

      {/* Main Workspace: Map is the hero, collapsible narrow side panels */}
      <main className="relative flex-1 flex min-h-0 overflow-hidden">
        <AnimatePresence initial={false}>
          {leftOpen && isWorkbenchActive && (
            <motion.div
              key="left-panel"
              initial={{ x: -36, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: -36, opacity: 0 }}
              transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
              className="fixed lg:relative inset-y-12 lg:inset-y-0 left-0 z-30 lg:z-10 w-[336px] max-w-[88vw] shrink-0 h-[calc(100vh-3rem)] lg:h-full shadow-2xl lg:shadow-none"
            >
              <LeftPanel
                activeStep={activeStep}
                onSelectStep={handleSelectStep}
                mode={mode}
                onChangeMode={(m) => {
                  setMode(m);
                  setSensorFilter('auto');
                  if (m === 'before_after') {
                    setSearchYear('all');
                  }
                  if (m !== 'before_after') setSwipeEnabled(false);
                }}
                aoi={aoi}
                onAoiChange={handleAoiChange}
                isDrawingAoi={isDrawingAoi}
                onSetDrawingAoi={setIsDrawingAoi}
                onFlyTo={handleFlyTo}
                scenes={scenes}
                scenesLoading={scenesLoading}
                scenesError={scenesError}
                onRetryScenes={() => setSearchNonce((n) => n + 1)}
                searchYear={searchYear}
                onChangeSearchYear={setSearchYear}
                maxCloudCover={maxCloudCover}
                onChangeMaxCloudCover={setMaxCloudCover}
                sensorFilter={sensorFilter}
                onChangeSensorFilter={setSensorFilter}
                selectedInputs={selectedInputs}
                onAssignCatalogueScene={handleAssignCatalogueScene}
                onAssignUpload={handleAssignUpload}
                onClearSlot={handleClearSlot}
                onSwapBeforeAfter={handleSwapBeforeAfter}
                hasRequiredScenes={hasRequiredScenes}
                swipePercent={swipePercent}
                onSwipePercentChange={setSwipePercent}
                swipeEnabled={swipeEnabled}
                onToggleSwipe={() => setSwipeEnabled((v) => !v)}
                onCloseMobile={() => setLeftOpen(false)}
              />
            </motion.div>
          )}
        </AnimatePresence>

        {/* Hero Map Canvas */}
        <div className="flex-1 min-w-0 h-full relative">
          <MapCanvas
            aoi={aoi}
            onAoiChange={handleAoiChange}
            isDrawingAoi={isDrawingAoi}
            onSetDrawingAoi={setIsDrawingAoi}
            mode={mode}
            selectedInputs={selectedInputs}
            activeSlots={activeSlots}
            analysisResult={activeResult}
            overlays={overlays}
            onToggleOverlay={handleToggleOverlay}
            mapCommand={mapCommand}
            swipePercent={swipePercent}
            onSwipePercentChange={setSwipePercent}
            swipeEnabled={swipeEnabled}
            onToggleSwipe={() => setSwipeEnabled((v) => !v)}
            nextActionLabel={nextAction.label}
            nextActionCta={nextAction.cta}
            onNextAction={nextAction.action}
          />
        </div>

        <AnimatePresence initial={false}>
          {rightOpen && isWorkbenchActive && (
            <motion.div
              key="right-panel"
              initial={{ x: 36, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: 36, opacity: 0 }}
              transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
              className="fixed lg:relative inset-y-12 lg:inset-y-0 right-0 z-30 lg:z-10 w-[356px] max-w-[90vw] shrink-0 h-[calc(100vh-3rem)] lg:h-full shadow-2xl lg:shadow-none"
            >
              <RightPanel
                activeStep={activeStep}
                onSelectStep={handleSelectStep}
                mode={mode}
                onChangeMode={setMode}
                task={task}
                onChangeTask={setTask}
                question={question}
                onChangeQuestion={setQuestion}
                running={running}
                lastResponse={lastResponse}
                activeResult={activeResult}
                history={history}
                onRunAnalysis={() => void handleRunAnalysis()}
                onViewDemoResult={handleViewDemoResult}
                onSelectHistoryItem={(item) => {
                  setActiveResult(item);
                  setActiveStep(5);
                }}
                overlays={overlays}
                onToggleOverlay={handleToggleOverlay}
                onCloseMobile={() => setRightOpen(false)}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      <AnimatePresence>
        {showLogin && (
          <LoginScreen
            theme={theme}
            onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            onAuthenticated={(session) => {
              setUserSession(session);
              setShowLogin(false);
            }}
            onClose={() => setShowLogin(false)}
          />
        )}
      </AnimatePresence>

      {showIntro && (
        <IntroOverlay onFinished={handleIntroFinished} />
      )}
    </div>
  );
}
