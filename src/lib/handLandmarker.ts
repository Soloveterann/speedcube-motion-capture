import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { estimateApproxWristOffset } from './motionPipeline';
import type {
  ExtractedFrame,
  ExtractedHand,
  MediaPipeDelegate,
  StudioError,
  TargetFps,
  TrimRange,
} from '../types/motion';

/**
 * Pinned to match the installed @mediapipe/tasks-vision version in package.json
 * so the JS wrapper and WASM binary never drift out of sync.
 */
const MEDIAPIPE_WASM_URL =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm';

const HAND_LANDMARKER_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task';

const MODEL_CACHE_NAME = 'hand-motion-studio-model-v1';

let cachedLandmarker: HandLandmarker | null = null;
let cachedDelegate: MediaPipeDelegate | null = null;
let cachedSourceLabel: string | null = null;
let localModelBuffer: Uint8Array | null = null;
let localModelFileName: string | null = null;
let lastMonotonicTimestampMs = 0;

export interface LoadedLandmarker {
  landmarker: HandLandmarker;
  delegate: MediaPipeDelegate;
  usedCpuFallback: boolean;
  sourceLabel: string;
}

export function setLocalModelFile(bytes: Uint8Array, fileName: string): void {
  localModelBuffer = bytes;
  localModelFileName = fileName;
  resetHandLandmarkerCache();
}

export function clearLocalModelFile(): void {
  localModelBuffer = null;
  localModelFileName = null;
  resetHandLandmarkerCache();
}

export function getLocalModelFileName(): string | null {
  return localModelFileName;
}

export async function isModelCachedInBrowser(): Promise<boolean> {
  if (typeof window === 'undefined' || !('caches' in window)) return false;
  try {
    const cache = await window.caches.open(MODEL_CACHE_NAME);
    const hit = await cache.match(HAND_LANDMARKER_MODEL_URL);
    return Boolean(hit);
  } catch {
    return false;
  }
}

export async function clearBrowserModelCache(): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  try {
    await window.caches.delete(MODEL_CACHE_NAME);
  } catch {
    // Ignore storage restriction errors
  }
}

async function fetchModelBufferWithCache(
  onStatus?: (message: string) => void
): Promise<{ buffer: Uint8Array | null; sourceLabel: string }> {
  if (localModelBuffer) {
    return {
      buffer: localModelBuffer.slice(),
      sourceLabel: `Local file (${localModelFileName ?? 'hand_landmarker.task'})`,
    };
  }

  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const cache = await window.caches.open(MODEL_CACHE_NAME);
      const cachedResp = await cache.match(HAND_LANDMARKER_MODEL_URL);
      if (cachedResp) {
        onStatus?.('Loading cached hand model from browser storage…');
        const arr = await cachedResp.arrayBuffer();
        return { buffer: new Uint8Array(arr), sourceLabel: 'Browser cache' };
      }

      onStatus?.('Downloading 2-hand tracking model from CDN…');
      const netResp = await fetch(HAND_LANDMARKER_MODEL_URL);
      if (!netResp.ok) {
        throw new Error(`HTTP ${netResp.status} while fetching model`);
      }
      // Clone before reading so it can be cached for instant offline reuse
      try {
        await cache.put(HAND_LANDMARKER_MODEL_URL, netResp.clone());
      } catch {
        // Ignore quota errors cleanly
      }
      const arr = await netResp.arrayBuffer();
      return { buffer: new Uint8Array(arr), sourceLabel: 'CDN (now cached)' };
    } catch {
      // Fall through to letting MediaPipe load via modelAssetPath directly
    }
  }

  return { buffer: null, sourceLabel: 'CDN stream' };
}

function classifyModelError(err: unknown): StudioError {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();

  if (lower.includes('fetch') || lower.includes('network') || lower.includes('failed to load')) {
    return {
      kind: 'model',
      title: 'Could not download the MediaPipe hand model',
      message:
        'The WASM runtime or hand_landmarker.task file could not be fetched from the CDN.',
      hint: 'Check your connection/firewall for cdn.jsdelivr.net and storage.googleapis.com, or load a local hand_landmarker.task file in the Model & Export tab.',
    };
  }

  if (lower.includes('wasm') || lower.includes('compile') || lower.includes('aborted')) {
    return {
      kind: 'model',
      title: 'MediaPipe WebAssembly failed to initialize',
      message: raw || 'The browser could not compile the hand tracking runtime.',
      hint: 'Try reloading the page or using a recent version of Chrome, Edge, Firefox, or Safari.',
    };
  }

  return {
    kind: 'model',
    title: 'Hand tracking model failed to load',
    message: raw || 'An unexpected error occurred while initializing MediaPipe Hand Landmarker.',
    hint: 'Click Retry to try again, or pick a local .task model file in the Model & Export tab.',
  };
}

export async function getHandLandmarker(
  onStatus?: (message: string) => void
): Promise<LoadedLandmarker> {
  if (cachedLandmarker && cachedDelegate) {
    return {
      landmarker: cachedLandmarker,
      delegate: cachedDelegate,
      usedCpuFallback: cachedDelegate === 'CPU',
      sourceLabel: cachedSourceLabel ?? 'Cached',
    };
  }

  onStatus?.('Loading MediaPipe WebAssembly runtime…');
  let vision;
  try {
    vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);
  } catch (err) {
    throw classifyModelError(err);
  }

  const { buffer, sourceLabel } = await fetchModelBufferWithCache(onStatus);

  const makeOptions = (delegate: MediaPipeDelegate) => ({
    baseOptions: {
      ...(buffer
        ? { modelAssetBuffer: buffer.slice() }
        : { modelAssetPath: HAND_LANDMARKER_MODEL_URL }),
      delegate,
    },
    runningMode: 'VIDEO' as const,
    numHands: 2,
    minHandDetectionConfidence: 0.45,
    minHandPresenceConfidence: 0.45,
    minTrackingConfidence: 0.45,
  });

  onStatus?.('Initializing 2-hand tracker (GPU)…');
  try {
    const landmarker = await HandLandmarker.createFromOptions(vision, makeOptions('GPU'));
    cachedLandmarker = landmarker;
    cachedDelegate = 'GPU';
    cachedSourceLabel = sourceLabel;
    return { landmarker, delegate: 'GPU', usedCpuFallback: false, sourceLabel };
  } catch (gpuErr) {
    console.warn('GPU delegate unavailable for HandLandmarker, falling back to CPU:', gpuErr);
  }

  onStatus?.('GPU unavailable — initializing CPU fallback…');
  try {
    const landmarker = await HandLandmarker.createFromOptions(vision, makeOptions('CPU'));
    cachedLandmarker = landmarker;
    cachedDelegate = 'CPU';
    cachedSourceLabel = sourceLabel;
    return { landmarker, delegate: 'CPU', usedCpuFallback: true, sourceLabel };
  } catch (cpuErr) {
    throw classifyModelError(cpuErr);
  }
}

export function resetHandLandmarkerCache(): void {
  if (cachedLandmarker) {
    try {
      cachedLandmarker.close();
    } catch {
      // Ignore cleanup errors on broken instances
    }
  }
  cachedLandmarker = null;
  cachedDelegate = null;
  cachedSourceLabel = null;
}

function seekVideoFrame(
  video: HTMLVideoElement,
  targetTimeSec: number,
  signal: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Extraction canceled', 'AbortError'));
      return;
    }

    const duration = Number.isFinite(video.duration) ? video.duration : targetTimeSec;
    const clamped = Math.max(0, Math.min(Math.max(0, duration - 0.001), targetTimeSec));

    if (Math.abs(video.currentTime - clamped) < 0.0005 && video.readyState >= 2) {
      resolve();
      return;
    }

    let settled = false;
    const timeoutId = window.setTimeout(() => {
      cleanup();
      reject(
        new Error(
          `Timed out waiting for the video decoder at ${clamped.toFixed(2)}s. This can happen with unsupported or corrupted keyframes.`
        )
      );
    }, 5500);

    const onAbort = () => {
      cleanup();
      reject(new DOMException('Extraction canceled', 'AbortError'));
    };

    const onSeeked = () => {
      if (video.readyState >= 2) {
        cleanup();
        resolve();
        return;
      }
      const onCanPlay = () => {
        cleanup();
        resolve();
      };
      video.addEventListener('canplay', onCanPlay, { once: true });
    };

    const onError = () => {
      cleanup();
      reject(new Error('Video decoding failed while seeking to the next frame.'));
    };

    const cleanup = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      signal.removeEventListener('abort', onAbort);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
    };

    signal.addEventListener('abort', onAbort, { once: true });
    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onError, { once: true });
    video.currentTime = clamped;
  });
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, 0);
  });
}

export interface ExtractMotionOptions {
  video: HTMLVideoElement;
  trim: TrimRange;
  fps: TargetFps;
  skipUnreadableFrames: boolean;
  signal: AbortSignal;
  onModelStatus?: (message: string) => void;
  onModelReady?: (
    delegate: MediaPipeDelegate,
    usedCpuFallback: boolean,
    sourceLabel: string
  ) => void;
  onFrame: (
    frame: ExtractedFrame,
    current: number,
    total: number,
    elapsedMs: number,
    skippedCount: number
  ) => void;
}

export interface ExtractMotionResult {
  frames: ExtractedFrame[];
  canceled: boolean;
  delegate: MediaPipeDelegate;
  usedCpuFallback: boolean;
  sourceLabel: string;
  skippedCount: number;
  elapsedMs: number;
}

export async function extractMotionFromVideo(
  options: ExtractMotionOptions
): Promise<ExtractMotionResult> {
  const {
    video,
    trim,
    fps,
    skipUnreadableFrames,
    signal,
    onModelStatus,
    onModelReady,
    onFrame,
  } = options;

  if (video.readyState < 1 || !video.videoWidth || !video.videoHeight) {
    throw {
      kind: 'video',
      title: 'Video is not ready for extraction',
      message: 'Wait for the video metadata to finish loading before extracting hand motion.',
    } satisfies StudioError;
  }

  const { landmarker, delegate, usedCpuFallback, sourceLabel } =
    await getHandLandmarker(onModelStatus);
  if (signal.aborted) {
    return {
      frames: [],
      canceled: true,
      delegate,
      usedCpuFallback,
      sourceLabel,
      skippedCount: 0,
      elapsedMs: 0,
    };
  }

  onModelReady?.(delegate, usedCpuFallback, sourceLabel);
  video.pause();

  const spanSec = Math.max(0, trim.endSec - trim.startSec);
  const stepSec = 1 / fps;
  const total = Math.max(1, Math.floor(spanSec * fps) + 1);
  const stepMs = Math.max(1, Math.round(1000 / fps));

  // Shift monotonic base beyond any previous run so re-extracting never throws
  const runBaseMs = lastMonotonicTimestampMs + 1000;
  const startWallMs = performance.now();
  const frames: ExtractedFrame[] = [];
  let canceled = false;
  let skippedCount = 0;

  for (let i = 0; i < total; i++) {
    if (signal.aborted) {
      canceled = true;
      break;
    }

    const timeSec = Math.min(trim.endSec, trim.startSec + i * stepSec);
    const candidateMs = runBaseMs + Math.round((timeSec - trim.startSec) * 1000);
    const timestampMs = Math.max(
      lastMonotonicTimestampMs + 1,
      candidateMs,
      runBaseMs + i * stepMs
    );
    lastMonotonicTimestampMs = timestampMs;

    try {
      await seekVideoFrame(video, timeSec, signal);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        canceled = true;
        break;
      }
      if (skipUnreadableFrames) {
        skippedCount++;
        const skippedFrame: ExtractedFrame = {
          index: i,
          timeSec,
          timestampMs,
          decodeSkipped: true,
          hands: [],
        };
        frames.push(skippedFrame);
        onFrame(skippedFrame, i + 1, total, performance.now() - startWallMs, skippedCount);
        await yieldToMainThread();
        continue;
      }
      throw {
        kind: 'video',
        title: 'Could not read a video frame',
        message: err instanceof Error ? err.message : 'Frame seeking failed unexpectedly.',
        hint: 'Enable "Skip unreadable frames" in Model & Export to jump past corrupt keyframes, or convert the clip to H.264 MP4.',
      } satisfies StudioError;
    }

    if (signal.aborted) {
      canceled = true;
      break;
    }

    let result;
    try {
      result = landmarker.detectForVideo(video, timestampMs);
    } catch (err) {
      if (skipUnreadableFrames) {
        skippedCount++;
        const skippedFrame: ExtractedFrame = {
          index: i,
          timeSec,
          timestampMs,
          decodeSkipped: true,
          hands: [],
        };
        frames.push(skippedFrame);
        onFrame(skippedFrame, i + 1, total, performance.now() - startWallMs, skippedCount);
        await yieldToMainThread();
        continue;
      }
      throw {
        kind: 'model',
        title: 'Hand detection failed on a video frame',
        message: err instanceof Error ? err.message : 'MediaPipe detectForVideo threw an error.',
        hint: 'Enable "Skip unreadable frames" or trim around the affected timestamp and try again.',
      } satisfies StudioError;
    }

    const hands: ExtractedHand[] = result.landmarks.map((lmList, idx) => {
      const worldList = result.worldLandmarks[idx] ?? [];
      const cat = result.handedness?.[idx]?.[0];
      const wrist = lmList[0] ?? { x: 0.5, y: 0.5, z: 0 };

      return {
        slotIndex: idx,
        rawHandedness: cat?.categoryName || 'Unknown',
        handednessScore: typeof cat?.score === 'number' ? cat.score : 0,
        landmarks: lmList.map((p) => ({ x: p.x, y: p.y, z: p.z })),
        worldLandmarks: worldList.map((p) => ({ x: p.x, y: p.y, z: p.z })),
        approxWristOffset: estimateApproxWristOffset(
          wrist.x,
          wrist.y,
          video.videoWidth,
          video.videoHeight
        ),
      };
    });

    const frame: ExtractedFrame = {
      index: i,
      timeSec,
      timestampMs,
      hands,
    };

    frames.push(frame);
    onFrame(frame, i + 1, total, performance.now() - startWallMs, skippedCount);

    // Yield so progress UI updates and Cancel clicks process immediately
    await yieldToMainThread();
  }

  return {
    frames,
    canceled,
    delegate,
    usedCpuFallback,
    sourceLabel,
    skippedCount,
    elapsedMs: performance.now() - startWallMs,
  };
}
