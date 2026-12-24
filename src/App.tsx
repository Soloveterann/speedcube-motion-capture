import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Download, RotateCw, Upload, X } from 'lucide-react';
import { HandScene3D } from './components/HandScene3D';
import { StudioInspector } from './components/StudioInspector';
import { TimelineWorkbench } from './components/TimelineWorkbench';
import { VideoOverlayViewport } from './components/VideoOverlayViewport';
import {
  clearBrowserModelCache,
  clearLocalModelFile,
  extractMotionFromVideo,
  isModelCachedInBrowser,
  setLocalModelFile,
} from './lib/handLandmarker';
import {
  buildMotionExportJson,
  processMotionFrames,
  triggerJsonDownload,
} from './lib/motionPipeline';
import {
  CUBE_MOVE_OPTIONS,
  DEFAULT_FILTER_SETTINGS,
  findNearestFrameByTime,
  getProcessedHand,
  manualFixKey,
  type CubeMoveNotation,
  type ExtractedFrame,
  type ExtractionPhase,
  type ExtractionProgress,
  type FilterSettings,
  type HandRole,
  type ManualHandFix,
  type MediaPipeDelegate,
  type MoveMarker,
  type PlaybackSpeed,
  type StudioError,
  type TargetFps,
  type TrimRange,
  type VideoSource,
} from './types/motion';

const ACCEPTED_EXTENSIONS = /\.(mp4|mov)$/i;
const TRAIL_HISTORY_COUNT = 4;

const INITIAL_PROGRESS: ExtractionProgress = {
  current: 0,
  total: 0,
  currentTimeSec: 0,
  elapsedMs: 0,
  delegate: null,
  skippedCount: 0,
};

function isValidVideoFile(file: File): boolean {
  if (file.type === 'video/mp4' || file.type === 'video/quicktime') return true;
  return ACCEPTED_EXTENSIONS.test(file.name);
}

export default function App() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const topFileInputRef = useRef<HTMLInputElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const objectUrlRef = useRef<string | null>(null);

  const [videoSource, setVideoSource] = useState<VideoSource | null>(null);
  const [trim, setTrim] = useState<TrimRange>({ startSec: 0, endSec: 0 });
  const [fps, setFps] = useState<TargetFps>(30);
  const [playbackSpeed, setPlaybackSpeed] = useState<PlaybackSpeed>(1);
  const [loopTrim, setLoopTrim] = useState(true);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  const [showOverlay, setShowOverlay] = useState(true);
  const [showTrails, setShowTrails] = useState(false);
  const [editMode, setEditMode] = useState(false);

  const [rawFrames, setRawFrames] = useState<ExtractedFrame[]>([]);
  const [extractedFps, setExtractedFps] = useState<TargetFps | null>(null);
  const [filterSettings, setFilterSettings] = useState<FilterSettings>(
    DEFAULT_FILTER_SETTINGS
  );
  const [manualFixes, setManualFixes] = useState<Record<string, ManualHandFix>>({});
  const [swappedFrames, setSwappedFrames] = useState<Set<number>>(() => new Set());
  const [moveMarkers, setMoveMarkers] = useState<MoveMarker[]>([]);
  const [pendingMove, setPendingMove] = useState<{
    notation: CubeMoveNotation;
    startSec: number;
  } | null>(null);

  const [phase, setPhase] = useState<ExtractionPhase>('idle');
  const [modelStatusMessage, setModelStatusMessage] = useState('');
  const [progress, setProgress] = useState<ExtractionProgress>(INITIAL_PROGRESS);
  const [lastDelegate, setLastDelegate] = useState<MediaPipeDelegate | null>(null);
  const [usedCpuFallback, setUsedCpuFallback] = useState(false);
  const [skipUnreadableFrames, setSkipUnreadableFrames] = useState(true);
  const [localModelName, setLocalModelName] = useState<string | null>(null);
  const [modelCached, setModelCached] = useState(false);
  const [modelSourceLabel, setModelSourceLabel] = useState<string | null>(null);

  const [videoError, setVideoError] = useState<StudioError | null>(null);
  const [bannerError, setBannerError] = useState<StudioError | null>(null);

  useEffect(() => {
    isModelCachedInBrowser().then(setModelCached);
    return () => {
      abortControllerRef.current?.abort();
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
      }
    };
  }, []);

  // Keep video playback speed synced cleanly
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackSpeed;
    }
  }, [playbackSpeed, videoSource?.url]);

  // Unified reactive motion pipeline (Features 4, 5, 6, 7)
  const processedFrames = useMemo(
    () =>
      processMotionFrames(
        rawFrames,
        manualFixes,
        swappedFrames,
        filterSettings,
        videoSource?.width ?? 16,
        videoSource?.height ?? 9
      ),
    [rawFrames, manualFixes, swappedFrames, filterSettings, videoSource?.width, videoSource?.height]
  );

  const activeFrame = useMemo(() => {
    if (processedFrames.length === 0) return null;
    const rate = extractedFps ?? fps;
    return findNearestFrameByTime(processedFrames, currentTimeSec, 0.75 / rate);
  }, [currentTimeSec, extractedFps, fps, processedFrames]);

  // Slice trailing window for 2D onion-skinning & 3D fingertip motion trails
  const trailFrames = useMemo(() => {
    if (!showTrails || !activeFrame) return [];
    const pos = processedFrames.findIndex((f) => f.index === activeFrame.index);
    if (pos < 0) return [];
    const start = Math.max(0, pos - TRAIL_HISTORY_COUNT);
    return processedFrames.slice(start, pos + 1);
  }, [activeFrame, processedFrames, showTrails]);

  const handleFileSelected = useCallback((file: File) => {
    if (!isValidVideoFile(file)) {
      setBannerError({
        kind: 'video',
        title: 'Unsupported file type',
        message: `"${file.name}" is not an MP4 or MOV video file.`,
        hint: 'Export or select a clip with an .mp4 or .mov extension.',
      });
      return;
    }

    abortControllerRef.current?.abort();
    abortControllerRef.current = null;

    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
    }

    const url = URL.createObjectURL(file);
    objectUrlRef.current = url;

    setVideoError(null);
    setBannerError(null);
    setIsPlaying(false);
    setEditMode(false);
    setPhase('idle');
    setProgress(INITIAL_PROGRESS);
    setRawFrames([]);
    setExtractedFps(null);
    setManualFixes({});
    setSwappedFrames(new Set());
    setMoveMarkers([]);
    setPendingMove(null);
    setCurrentTimeSec(0);
    setTrim({ startSec: 0, endSec: 0 });
    setVideoSource({
      url,
      fileName: file.name,
      fileSizeBytes: file.size,
      durationSec: 0,
      width: 0,
      height: 0,
    });
  }, []);

  const handleVideoLoadedMetadata = useCallback(
    (video: HTMLVideoElement) => {
      const duration =
        Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      const width = video.videoWidth || 0;
      const height = video.videoHeight || 0;

      if (duration <= 0 || width <= 0 || height <= 0) {
        setVideoError({
          kind: 'video',
          title: 'Could not read video dimensions or duration',
          message: 'The selected file loaded without valid video stream metadata.',
          hint: 'Verify the file plays locally and is encoded as standard H.264 MP4 or MOV.',
        });
        return;
      }

      video.playbackRate = playbackSpeed;
      setVideoError(null);
      setVideoSource((prev) =>
        prev ? { ...prev, durationSec: duration, width, height } : prev
      );
      setTrim({ startSec: 0, endSec: duration });
      setCurrentTimeSec(0);
    },
    [playbackSpeed]
  );

  const handleVideoError = useCallback((error: StudioError) => {
    setIsPlaying(false);
    setVideoError(error);
  }, []);

  const handleSeek = useCallback(
    (timeSec: number) => {
      const video = videoRef.current;
      const duration = videoSource?.durationSec ?? 0;
      const clamped = Math.max(0, Math.min(duration, timeSec));
      setCurrentTimeSec(clamped);
      if (video && Math.abs(video.currentTime - clamped) > 0.001) {
        try {
          video.currentTime = clamped;
        } catch {
          // Ignore transient seek throws before metadata readiness
        }
      }
    },
    [videoSource?.durationSec]
  );

  const handleVideoTimeUpdate = useCallback(
    (timeSec: number) => {
      if (phase === 'extracting' || phase === 'loading-model') return;
      const video = videoRef.current;
      if (video && !video.paused && trim.endSec > trim.startSec && timeSec >= trim.endSec) {
        if (loopTrim) {
          video.currentTime = trim.startSec;
          setCurrentTimeSec(trim.startSec);
        } else {
          video.pause();
          video.currentTime = trim.endSec;
          setCurrentTimeSec(trim.endSec);
          setIsPlaying(false);
        }
        return;
      }
      setCurrentTimeSec(timeSec);
    },
    [loopTrim, phase, trim.endSec, trim.startSec]
  );

  const handleVideoEnded = useCallback(() => {
    if (loopTrim && videoRef.current && trim.endSec > trim.startSec) {
      videoRef.current.currentTime = trim.startSec;
      videoRef.current.play().catch(() => setIsPlaying(false));
      return;
    }
    setIsPlaying(false);
  }, [loopTrim, trim.endSec, trim.startSec]);

  const handleTogglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video || !videoSource || videoSource.durationSec <= 0) return;

    if (video.paused) {
      if (
        video.currentTime < trim.startSec - 0.02 ||
        video.currentTime >= trim.endSec - 0.02
      ) {
        video.currentTime = trim.startSec;
        setCurrentTimeSec(trim.startSec);
      }
      video.playbackRate = playbackSpeed;
      video
        .play()
        .then(() => setIsPlaying(true))
        .catch(() => {
          setIsPlaying(false);
          setBannerError({
            kind: 'video',
            title: 'Playback was interrupted',
            message: 'The browser prevented video playback.',
            hint: 'Try clicking Play again or stepping frame-by-frame with the arrow keys.',
          });
        });
    } else {
      video.pause();
      setIsPlaying(false);
    }
  }, [playbackSpeed, trim.endSec, trim.startSec, videoSource]);

  const handleStepFrame = useCallback(
    (direction: -1 | 1) => {
      const video = videoRef.current;
      if (!videoSource || videoSource.durationSec <= 0) return;
      if (video && !video.paused) {
        video.pause();
        setIsPlaying(false);
      }

      if (processedFrames.length > 0) {
        const sampleFps = extractedFps ?? fps;
        const nearest = findNearestFrameByTime(
          processedFrames,
          currentTimeSec,
          1 / sampleFps
        );
        if (nearest) {
          const pos = processedFrames.findIndex((f) => f.index === nearest.index);
          const nextPos = Math.max(0, Math.min(processedFrames.length - 1, pos + direction));
          handleSeek(processedFrames[nextPos].timeSec);
          return;
        }
      }

      handleSeek(currentTimeSec + direction * (1 / fps));
    },
    [currentTimeSec, extractedFps, fps, handleSeek, processedFrames, videoSource]
  );

  const handleExtract = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !videoSource || videoSource.durationSec <= 0 || videoError) return;

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setBannerError(null);
    setIsPlaying(false);
    setEditMode(false);
    setRawFrames([]);
    setExtractedFps(fps);
    setManualFixes({});
    setSwappedFrames(new Set());
    setPhase('loading-model');
    setModelStatusMessage('Preparing MediaPipe Hand Landmarker…');
    setProgress({
      current: 0,
      total: Math.max(1, Math.floor(Math.max(0, trim.endSec - trim.startSec) * fps) + 1),
      currentTimeSec: trim.startSec,
      elapsedMs: 0,
      delegate: lastDelegate,
      skippedCount: 0,
    });

    const collected: ExtractedFrame[] = [];

    try {
      const result = await extractMotionFromVideo({
        video,
        trim,
        fps,
        skipUnreadableFrames,
        signal: controller.signal,
        onModelStatus: (msg) => setModelStatusMessage(msg),
        onModelReady: (delegate, cpuFallback, sourceLabel) => {
          setLastDelegate(delegate);
          setUsedCpuFallback(cpuFallback);
          setModelSourceLabel(sourceLabel);
          setPhase('extracting');
          setProgress((prev) => ({ ...prev, delegate }));
          isModelCachedInBrowser().then(setModelCached);
        },
        onFrame: (frame, current, total, elapsedMs, skippedCount) => {
          collected.push(frame);
          setCurrentTimeSec(frame.timeSec);
          setProgress((prev) => ({
            current,
            total,
            currentTimeSec: frame.timeSec,
            elapsedMs,
            delegate: prev.delegate,
            skippedCount,
          }));
          if (current === 1 || current === total || current % 3 === 0) {
            setRawFrames(collected.slice());
          }
        },
      });

      setRawFrames(result.frames);
      setLastDelegate(result.delegate);
      setUsedCpuFallback(result.usedCpuFallback);
      setModelSourceLabel(result.sourceLabel);
      setProgress((prev) => ({
        ...prev,
        elapsedMs: result.elapsedMs,
        delegate: result.delegate,
        skippedCount: result.skippedCount,
      }));
      setPhase(result.canceled ? 'canceled' : 'completed');

      if (!result.canceled && result.frames.length > 0) {
        const firstTime = result.frames[0].timeSec;
        setCurrentTimeSec(firstTime);
        if (videoRef.current) {
          videoRef.current.currentTime = firstTime;
        }
      }
    } catch (err) {
      setRawFrames(collected);
      setPhase('error');
      const studioErr: StudioError =
        err && typeof err === 'object' && 'kind' in err && 'title' in err
          ? (err as StudioError)
          : {
              kind: 'model',
              title: 'Motion extraction failed',
              message: err instanceof Error ? err.message : 'An unexpected error occurred.',
              hint: 'Click Retry to try extracting again.',
            };
      setBannerError(studioErr);
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
    }
  }, [fps, lastDelegate, skipUnreadableFrames, trim, videoError, videoSource]);

  const handleCancelExtraction = useCallback(() => {
    abortControllerRef.current?.abort();
  }, []);

  // Feature 7: Drag joint to fix a frame & reflect proportionally in 3D view
  const handleDragJoint = useCallback(
    (frameIndex: number, role: HandRole, jointIndex: number, x: number, y: number) => {
      setManualFixes((prev) => {
        const key = manualFixKey(frameIndex, role);
        const existingFix = prev[key];
        const sourceFrame = processedFrames.find((f) => f.index === frameIndex);
        const sourceHand = getProcessedHand(sourceFrame ?? null, role);
        const baseLandmarks = existingFix
          ? existingFix.landmarks
          : sourceHand?.landmarks;
        const baseWorld = existingFix?.worldLandmarks ?? sourceHand?.worldLandmarks;

        if (!baseLandmarks || !baseLandmarks[jointIndex]) return prev;

        const oldPt = baseLandmarks[jointIndex];
        const dx = x - oldPt.x;
        const dy = y - oldPt.y;

        const nextLandmarks = baseLandmarks.map((pt, idx) =>
          idx === jointIndex ? { ...pt, x, y } : pt
        );

        const nextWorld = baseWorld
          ? baseWorld.map((pt, idx) =>
              idx === jointIndex ? { ...pt, x: pt.x + dx * 0.28, y: pt.y + dy * 0.28 } : pt
            )
          : undefined;

        return {
          ...prev,
          [key]: { landmarks: nextLandmarks, worldLandmarks: nextWorld },
        };
      });
    },
    [processedFrames]
  );

  const handleSwapFrameHands = useCallback((frameIndex: number) => {
    setSwappedFrames((prev) => {
      const next = new Set(prev);
      if (next.has(frameIndex)) next.delete(frameIndex);
      else next.add(frameIndex);
      return next;
    });
  }, []);

  const handleClearFrameFixes = useCallback((frameIndex: number) => {
    setManualFixes((prev) => {
      const next = { ...prev };
      delete next[manualFixKey(frameIndex, 'Left')];
      delete next[manualFixKey(frameIndex, 'Right')];
      return next;
    });
  }, []);

  const handleClearAllFixes = useCallback(() => {
    setManualFixes({});
  }, []);

  const handleJumpToNextFlag = useCallback(() => {
    if (processedFrames.length === 0) return;
    const flagged = processedFrames.filter(
      (f) => f.hasJumpWarning || f.hasMissingHand || f.decodeSkipped
    );
    if (flagged.length === 0) return;
    const after = flagged.find((f) => f.timeSec > currentTimeSec + 0.005);
    handleSeek((after ?? flagged[0]).timeSec);
  }, [currentTimeSec, handleSeek, processedFrames]);

  // Feature 8: Tag cube move start/end spans
  const handleTriggerMoveKey = useCallback(
    (notation: CubeMoveNotation) => {
      if (!videoSource || videoSource.durationSec <= 0) return;
      if (!pendingMove) {
        setPendingMove({ notation, startSec: currentTimeSec });
        return;
      }
      if (pendingMove.notation === notation) {
        const start = Math.min(pendingMove.startSec, currentTimeSec);
        const end = Math.max(pendingMove.startSec, currentTimeSec);
        const safeEnd = Math.min(
          videoSource.durationSec,
          end - start < 0.02 ? start + 0.05 : end
        );
        setMoveMarkers((prev) => [
          ...prev,
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            notation,
            startSec: start,
            endSec: safeEnd,
          },
        ]);
        setPendingMove(null);
      } else {
        // Close previous pending move if user presses a different move key, or switch start
        setPendingMove({ notation, startSec: currentTimeSec });
      }
    },
    [currentTimeSec, pendingMove, videoSource]
  );

  const handleDeleteMove = useCallback((id: string) => {
    setMoveMarkers((prev) => prev.filter((m) => m.id !== id));
  }, []);

  const handlePickLocalModel = useCallback(async (file: File) => {
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      setLocalModelFile(buf, file.name);
      setLocalModelName(file.name);
      setModelSourceLabel(`Local file (${file.name})`);
      setBannerError(null);
    } catch {
      setBannerError({
        kind: 'model',
        title: 'Could not read local model file',
        message: `"${file.name}" could not be loaded into memory.`,
      });
    }
  }, []);

  const handleClearLocalModel = useCallback(() => {
    clearLocalModelFile();
    setLocalModelName(null);
    setModelSourceLabel(null);
  }, []);

  const handleClearModelCache = useCallback(async () => {
    await clearBrowserModelCache();
    setModelCached(false);
    setModelSourceLabel(null);
  }, []);

  // Feature 9: Export full JSON payload
  const handleExportJson = useCallback(() => {
    if (!videoSource || processedFrames.length === 0) return;
    const payload = buildMotionExportJson({
      videoSource,
      trim,
      fps: extractedFps ?? fps,
      filterSettings,
      processedFrames,
      moveMarkers,
    });
    triggerJsonDownload(payload, videoSource.fileName);
  }, [extractedFps, filterSettings, fps, moveMarkers, processedFrames, trim, videoSource]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (phase === 'loading-model' || phase === 'extracting') return;
      if (!videoSource || videoSource.durationSec <= 0) return;

      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        handleStepFrame(-1);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        handleStepFrame(1);
      } else if (e.key === 'i' || e.key === 'I') {
        e.preventDefault();
        const minGap = Math.min(videoSource.durationSec, Math.max(1 / fps, 0.05));
        setTrim((prev) => ({
          startSec: Math.min(prev.endSec - minGap, Math.max(0, currentTimeSec)),
          endSec: prev.endSec,
        }));
      } else if (e.key === 'o' || e.key === 'O') {
        e.preventDefault();
        const minGap = Math.min(videoSource.durationSec, Math.max(1 / fps, 0.05));
        setTrim((prev) => ({
          startSec: prev.startSec,
          endSec: Math.max(prev.startSec + minGap, Math.min(videoSource.durationSec, currentTimeSec)),
        }));
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        setShowTrails((v) => !v);
      } else if (e.key === '1' || e.key === '2' || e.key === '3' || e.key === '4') {
        e.preventDefault();
        const notation = CUBE_MOVE_OPTIONS[Number(e.key) - 1];
        if (notation) handleTriggerMoveKey(notation);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentTimeSec, fps, handleStepFrame, handleTogglePlay, handleTriggerMoveKey, phase, videoSource]);

  const canExtract = Boolean(
    videoSource && videoSource.durationSec > 0 && !videoError
  );
  const hasExtracted = processedFrames.length > 0;
  const manualFixCount = Object.keys(manualFixes).length;

  return (
    <div className="flex min-h-screen flex-col bg-[#121417] text-[#ECEEF1]">
      <input
        ref={topFileInputRef}
        type="file"
        accept="video/mp4,video/quicktime,.mp4,.mov"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleFileSelected(file);
          e.target.value = '';
        }}
      />

      {/* Clean 3-zone top bar */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-8 border-b border-white/8 bg-[#121417] px-5 lg:px-7">
        <a
          href="#video-stage"
          className="whitespace-nowrap shrink-0 text-base font-semibold tracking-tight text-[#ECEEF1]"
        >
          Hand Motion Studio
        </a>

        <nav className="hidden items-center gap-6 text-sm text-[#8E95A2] md:flex">
          <a href="#video-stage" className="whitespace-nowrap shrink-0 hover:text-[#ECEEF1]">
            Video
          </a>
          <a href="#view-3d-stage" className="whitespace-nowrap shrink-0 hover:text-[#ECEEF1]">
            3D View
          </a>
          <a href="#timeline-workbench" className="whitespace-nowrap shrink-0 hover:text-[#ECEEF1]">
            Timeline
          </a>
          <a href="#studio-inspector" className="whitespace-nowrap shrink-0 hover:text-[#ECEEF1]">
            Inspector
          </a>
        </nav>

        {hasExtracted ? (
          <button
            type="button"
            onClick={handleExportJson}
            className="inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-md bg-[#E89A3C] px-3.5 text-sm font-semibold text-[#121417] transition-opacity hover:opacity-90"
          >
            <Download className="h-4 w-4" />
            <span>Export JSON</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => topFileInputRef.current?.click()}
            disabled={phase === 'loading-model' || phase === 'extracting'}
            className="inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-md border border-white/12 bg-[#1A1D22] px-3.5 text-sm font-medium text-[#ECEEF1] transition-colors hover:bg-[#22262D] disabled:opacity-45"
          >
            <Upload className="h-4 w-4 text-[#E89A3C]" />
            <span>{videoSource ? 'Replace Video' : 'Upload Video'}</span>
          </button>
        )}
      </header>

      <main className="mx-auto flex w-full max-w-[1600px] flex-1 flex-col gap-4 p-4 lg:p-6">
        {bannerError && (
          <div
            role="alert"
            className="flex flex-wrap items-start justify-between gap-4 rounded-lg border border-[#E89A3C]/40 bg-[#1E1A16] px-4 py-3"
          >
            <div className="flex min-w-0 items-start gap-3">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#E89A3C]" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[#ECEEF1]">
                  {bannerError.title}
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-[#C8CDD6]">
                  {bannerError.message}
                </p>
                {bannerError.hint && (
                  <p className="mt-1 text-xs leading-relaxed text-[#8E95A2]">
                    {bannerError.hint}
                  </p>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {bannerError.kind === 'model' && canExtract && (
                <button
                  type="button"
                  onClick={handleExtract}
                  className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md bg-[#E89A3C] px-3 text-xs font-semibold text-[#121417] hover:opacity-90"
                >
                  <RotateCw className="h-3.5 w-3.5" />
                  <span>Retry</span>
                </button>
              )}
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => setBannerError(null)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#8E95A2] hover:bg-white/6 hover:text-[#ECEEF1]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* Side-by-side dual viewport stage */}
        <div className="grid min-h-[400px] flex-1 grid-cols-1 items-stretch gap-4 lg:min-h-[460px] lg:grid-cols-2">
          <VideoOverlayViewport
            videoRef={videoRef}
            videoSource={videoSource}
            activeFrame={activeFrame}
            trailFrames={trailFrames}
            hasExtractedData={hasExtracted}
            isExtracting={phase === 'loading-model' || phase === 'extracting'}
            showOverlay={showOverlay}
            showTrails={showTrails}
            editMode={editMode}
            onToggleOverlay={() => setShowOverlay((v) => !v)}
            onToggleTrails={() => setShowTrails((v) => !v)}
            onToggleEditMode={() => setEditMode((v) => !v)}
            onDragJoint={handleDragJoint}
            onFileSelected={handleFileSelected}
            onVideoLoadedMetadata={handleVideoLoadedMetadata}
            onVideoError={handleVideoError}
            onVideoTimeUpdate={handleVideoTimeUpdate}
            onVideoEnded={handleVideoEnded}
            videoError={videoError}
          />

          <HandScene3D
            activeFrame={activeFrame}
            trailFrames={trailFrames}
            hasExtractedData={hasExtracted}
            showTrails={showTrails}
            onToggleTrails={() => setShowTrails((v) => !v)}
          />
        </div>

        {/* Timeline, speed sparkline, trim & extraction workbench */}
        <TimelineWorkbench
          videoSource={videoSource}
          trim={trim}
          fps={fps}
          playbackSpeed={playbackSpeed}
          loopTrim={loopTrim}
          currentTimeSec={currentTimeSec}
          isPlaying={isPlaying}
          processedFrames={processedFrames}
          extractedFps={extractedFps}
          activeFrame={activeFrame}
          moveMarkers={moveMarkers}
          phase={phase}
          modelStatusMessage={modelStatusMessage}
          progress={progress}
          lastDelegate={lastDelegate}
          usedCpuFallback={usedCpuFallback}
          canExtract={canExtract}
          onTrimChange={setTrim}
          onFpsChange={setFps}
          onPlaybackSpeedChange={setPlaybackSpeed}
          onToggleLoopTrim={() => setLoopTrim((v) => !v)}
          onSeek={handleSeek}
          onTogglePlay={handleTogglePlay}
          onStepFrame={handleStepFrame}
          onExtract={handleExtract}
          onCancel={handleCancelExtraction}
        />

        {/* Tabbed studio inspector: smoothing/flags, move markers, model & export */}
        <StudioInspector
          hasVideo={Boolean(videoSource && videoSource.durationSec > 0)}
          processedFrames={processedFrames}
          activeFrame={activeFrame}
          filterSettings={filterSettings}
          manualFixCount={manualFixCount}
          moveMarkers={moveMarkers}
          pendingMove={pendingMove}
          currentTimeSec={currentTimeSec}
          skipUnreadableFrames={skipUnreadableFrames}
          localModelName={localModelName}
          modelCached={modelCached}
          modelSourceLabel={modelSourceLabel}
          onFilterChange={setFilterSettings}
          onSwapFrameHands={handleSwapFrameHands}
          onClearFrameFixes={handleClearFrameFixes}
          onClearAllFixes={handleClearAllFixes}
          onJumpToNextFlag={handleJumpToNextFlag}
          onTriggerMoveKey={handleTriggerMoveKey}
          onCancelPendingMove={() => setPendingMove(null)}
          onDeleteMove={handleDeleteMove}
          onSeek={handleSeek}
          onToggleSkipUnreadable={setSkipUnreadableFrames}
          onPickLocalModel={handlePickLocalModel}
          onClearLocalModel={handleClearLocalModel}
          onClearModelCache={handleClearModelCache}
          onExportJson={handleExportJson}
        />
      </main>
    </div>
  );
}
