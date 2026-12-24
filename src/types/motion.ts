export type TargetFps = 15 | 24 | 30 | 60;

export const TARGET_FPS_OPTIONS: readonly TargetFps[] = [15, 24, 30, 60];

export type PlaybackSpeed = 0.25 | 0.5 | 1;

export const PLAYBACK_SPEED_OPTIONS: readonly PlaybackSpeed[] = [0.25, 0.5, 1];

export type HandRole = 'Left' | 'Right';

export type CubeMoveNotation = 'R' | 'U' | "R'" | "U'";

export const CUBE_MOVE_OPTIONS: readonly CubeMoveNotation[] = ['R', 'U', "R'", "U'"];

export const CUBE_MOVE_COLORS: Record<CubeMoveNotation, string> = {
  R: '#E89A3C',
  U: '#5B9CF6',
  "R'": '#E06C75',
  "U'": '#56B6C2',
};

export interface MoveMarker {
  id: string;
  notation: CubeMoveNotation;
  startSec: number;
  endSec: number;
}

export interface NormalizedPoint {
  x: number;
  y: number;
  z: number;
}

export interface WorldPoint {
  x: number;
  y: number;
  z: number;
}

export interface VideoSource {
  url: string;
  fileName: string;
  fileSizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
}

export interface TrimRange {
  startSec: number;
  endSec: number;
}

export interface ExtractedHand {
  /** Raw MediaPipe index within the frame (0 or 1). */
  slotIndex: number;
  /** Raw handedness category reported by MediaPipe ('Left' | 'Right' | 'Unknown'). */
  rawHandedness: string;
  /** Handedness classification confidence score (0..1). */
  handednessScore: number;
  /** 21 normalized screen landmarks (x, y in [0, 1], z relative to wrist). */
  landmarks: NormalizedPoint[];
  /** 21 hand-centered 3D landmarks in meters from MediaPipe worldLandmarks. */
  worldLandmarks: WorldPoint[];
  /**
   * Approximate wrist center offset derived strictly from normalized screen
   * wrist coordinates (x, y). Clearly approximate — MediaPipe does not output
   * metric world-space position between hands.
   */
  approxWristOffset: {
    x: number;
    y: number;
    z: number;
  };
}

export interface ExtractedFrame {
  index: number;
  timeSec: number;
  /** Strictly monotonic timestamp passed to MediaPipe detectForVideo(). */
  timestampMs: number;
  /** True when the video decoder could not read this frame and extraction skipped it. */
  decodeSkipped?: boolean;
  hands: ExtractedHand[];
}

export type HandTrackingStatus = 'detected' | 'missing' | 'interpolated' | 'manual';

export type InterpolationSource = 'gap_fill' | 'manual_fix_range';

export interface FingerJointAnglesDeg {
  thumb: { mcp: number; ip: number };
  index: { mcp: number; pip: number; dip: number };
  middle: { mcp: number; pip: number; dip: number };
  ring: { mcp: number; pip: number; dip: number };
  pinky: { mcp: number; pip: number; dip: number };
}

export interface ApproxWristTravel {
  /** Normalized screen displacement from previous valid frame (approximate). */
  dx: number;
  dy: number;
  distNorm: number;
  cumulativeNorm: number;
  /** Approximate solver-space coordinates in 3D view units. */
  approxWorldX: number;
  approxWorldY: number;
}

export interface ProcessedHand {
  role: HandRole;
  status: HandTrackingStatus;
  interpolationSource?: InterpolationSource;
  rawHandedness: string;
  handednessScore: number;
  landmarks: NormalizedPoint[];
  worldLandmarks: WorldPoint[];
  approxWristOffset: { x: number; y: number; z: number };
  approxWristTravel: ApproxWristTravel;
  jointAnglesDeg: FingerJointAnglesDeg;
  fingertipSpeed: number; // peak fingertip velocity (normalized screen units / sec)
  jumpWarning: boolean;
  jumpJoints: number[];
  maxJumpNorm: number;
}

export interface ProcessedFrame {
  index: number;
  timeSec: number;
  decodeSkipped: boolean;
  left: ProcessedHand | null;
  right: ProcessedHand | null;
  hasMissingHand: boolean;
  hasJumpWarning: boolean;
  hasInterpolated: boolean;
  hasManualEdit: boolean;
  leftPeakSpeed: number;
  rightPeakSpeed: number;
}

export interface ManualHandFix {
  landmarks: NormalizedPoint[];
  worldLandmarks?: WorldPoint[];
}

export interface FilterSettings {
  smoothingEnabled: boolean;
  /** Minimum cutoff frequency in Hz (lower = smoother when still). */
  minCutoff: number;
  /** Speed coefficient (higher = less lag during fast flicks). */
  beta: number;
  /** Per-frame normalized joint displacement threshold for jump warnings. */
  jumpThreshold: number;
  /** Linearly fill missing frames flanked by valid observations (always marked interpolated). */
  fillMissingGaps: boolean;
  /** Linearly interpolate intermediate frames between consecutive manual fixes. */
  interpolateBetweenFixes: boolean;
}

export const DEFAULT_FILTER_SETTINGS: FilterSettings = {
  smoothingEnabled: true,
  minCutoff: 1.4,
  beta: 0.45,
  jumpThreshold: 0.11,
  fillMissingGaps: false,
  interpolateBetweenFixes: true,
};

export type ExtractionPhase =
  | 'idle'
  | 'loading-model'
  | 'extracting'
  | 'completed'
  | 'canceled'
  | 'error';

export type StudioErrorKind = 'video' | 'model' | 'webgl';

export interface StudioError {
  kind: StudioErrorKind;
  title: string;
  message: string;
  hint?: string;
}

export type MediaPipeDelegate = 'GPU' | 'CPU';

export interface ExtractionProgress {
  current: number;
  total: number;
  currentTimeSec: number;
  elapsedMs: number;
  delegate: MediaPipeDelegate | null;
  skippedCount: number;
}

/** Standard MediaPipe 21-landmark bone connections. */
export const HAND_CONNECTIONS: readonly [number, number][] = [
  // Thumb
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  // Index
  [0, 5],
  [5, 6],
  [6, 7],
  [7, 8],
  // Middle
  [0, 9],
  [9, 10],
  [10, 11],
  [11, 12],
  // Ring
  [0, 13],
  [13, 14],
  [14, 15],
  [15, 16],
  // Pinky
  [0, 17],
  [17, 18],
  [18, 19],
  [19, 20],
  // Palm arch
  [5, 9],
  [9, 13],
  [13, 17],
];

/** Palm triangle indices for subtle 3D palm surface fill. */
export const PALM_TRIANGLES: readonly [number, number, number][] = [
  [0, 1, 5],
  [0, 5, 9],
  [0, 9, 13],
  [0, 13, 17],
];

export const FINGERTIP_INDICES: readonly number[] = [4, 8, 12, 16, 20];

/** Color pairing by stable solver-viewpoint hand role (never relying on color alone). */
export const HAND_ROLE_STYLES: Record<
  HandRole,
  { role: HandRole; label: string; hex: string; num: number }
> = {
  Left: { role: 'Left', label: 'Left', hex: '#E89A3C', num: 0xe89a3c },
  Right: { role: 'Right', label: 'Right', hex: '#5B9CF6', num: 0x5b9cf6 },
};

export function manualFixKey(frameIndex: number, role: HandRole): string {
  return `${frameIndex}:${role}`;
}

export function formatTimecode(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.floor((safe - Math.floor(safe)) * 1000);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

export function formatCompactSeconds(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
  return `${safe.toFixed(2)}s`;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function computeFrameCount(trim: TrimRange, fps: TargetFps): number {
  const span = Math.max(0, trim.endSec - trim.startSec);
  return Math.max(1, Math.floor(span * fps) + 1);
}

/**
 * Finds the extracted/processed frame closest to `timeSec`, or null if none exists
 * within `maxDeltaSec`.
 */
export function findNearestFrameByTime<T extends { timeSec: number }>(
  frames: T[],
  timeSec: number,
  maxDeltaSec: number
): T | null {
  if (frames.length === 0) return null;

  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].timeSec < timeSec) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  let best = frames[lo];
  if (lo > 0) {
    const prev = frames[lo - 1];
    if (Math.abs(prev.timeSec - timeSec) < Math.abs(best.timeSec - timeSec)) {
      best = prev;
    }
  }

  return Math.abs(best.timeSec - timeSec) <= maxDeltaSec ? best : null;
}

export function getProcessedHand(
  frame: ProcessedFrame | null,
  role: HandRole
): ProcessedHand | null {
  if (!frame) return null;
  return role === 'Left' ? frame.left : frame.right;
}
