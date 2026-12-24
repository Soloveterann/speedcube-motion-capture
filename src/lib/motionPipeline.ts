import {
  FINGERTIP_INDICES,
  manualFixKey,
  type ExtractedFrame,
  type ExtractedHand,
  type FilterSettings,
  type FingerJointAnglesDeg,
  type HandRole,
  type HandTrackingStatus,
  type InterpolationSource,
  type ManualHandFix,
  type MoveMarker,
  type NormalizedPoint,
  type ProcessedFrame,
  type ProcessedHand,
  type TargetFps,
  type TrimRange,
  type VideoSource,
  type WorldPoint,
} from '../types/motion';

const PALM_ANCHOR_INDICES = [0, 5, 9, 13, 17];

interface HandDraft {
  role: HandRole;
  status: HandTrackingStatus;
  interpolationSource?: InterpolationSource;
  rawHandedness: string;
  handednessScore: number;
  landmarks: NormalizedPoint[];
  worldLandmarks: WorldPoint[];
  approxWristOffset: { x: number; y: number; z: number };
}

interface FrameDraft {
  index: number;
  timeSec: number;
  decodeSkipped: boolean;
  left: HandDraft | null;
  right: HandDraft | null;
}

function clonePoints(
  pts: { x: number; y: number; z: number }[]
): { x: number; y: number; z: number }[] {
  return pts.map((p) => ({ x: p.x, y: p.y, z: p.z }));
}

function handCentroid2D(landmarks: NormalizedPoint[]): { x: number; y: number } {
  let sx = 0;
  let sy = 0;
  let count = 0;
  for (const idx of PALM_ANCHOR_INDICES) {
    const p = landmarks[idx];
    if (p) {
      sx += p.x;
      sy += p.y;
      count++;
    }
  }
  return count > 0 ? { x: sx / count, y: sy / count } : { x: 0.5, y: 0.5 };
}

function dist2D(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function estimateApproxWristOffset(
  wristX: number,
  wristY: number,
  videoWidth: number,
  videoHeight: number
): { x: number; y: number; z: number } {
  const aspect =
    videoWidth > 0 && videoHeight > 0 ? videoWidth / videoHeight : 16 / 9;
  const spanY = 3.4;
  const spanX = Math.max(2.6, Math.min(6.4, spanY * aspect));

  return {
    x: (wristX - 0.5) * spanX,
    y: (0.5 - wristY) * spanY,
    z: 0,
  };
}

function toDraft(
  role: HandRole,
  raw: ExtractedHand,
  videoWidth: number,
  videoHeight: number
): HandDraft {
  const lms = clonePoints(raw.landmarks);
  const wLms = clonePoints(raw.worldLandmarks);
  const wrist = lms[0] ?? { x: 0.5, y: 0.5, z: 0 };
  return {
    role,
    status: 'detected',
    rawHandedness: raw.rawHandedness,
    handednessScore: raw.handednessScore,
    landmarks: lms,
    worldLandmarks: wLms,
    approxWristOffset: estimateApproxWristOffset(
      wrist.x,
      wrist.y,
      videoWidth,
      videoHeight
    ),
  };
}

/**
 * Feature 4: Assign stable Left / Right labels by solver-viewpoint screen
 * position and frame-to-frame palm centroid proximity so hands do not swap
 * when fingers cross over the cube.
 */
function assignStableHands(
  rawFrames: ExtractedFrame[],
  swappedFrames: Set<number>,
  videoWidth: number,
  videoHeight: number
): FrameDraft[] {
  let prevLeft: { x: number; y: number } | null = null;
  let prevRight: { x: number; y: number } | null = null;
  let leftMissingStreak = 0;
  let rightMissingStreak = 0;

  return rawFrames.map((frame) => {
    let leftRaw: ExtractedHand | null = null;
    let rightRaw: ExtractedHand | null = null;
    const hands = frame.hands;

    if (hands.length >= 2) {
      const h0 = hands[0];
      const h1 = hands[1];
      const c0 = handCentroid2D(h0.landmarks);
      const c1 = handCentroid2D(h1.landmarks);

      if (prevLeft && prevRight) {
        const directCost = dist2D(c0, prevLeft) + dist2D(c1, prevRight);
        const swappedCost = dist2D(c0, prevRight) + dist2D(c1, prevLeft);
        if (directCost <= swappedCost) {
          leftRaw = h0;
          rightRaw = h1;
        } else {
          leftRaw = h1;
          rightRaw = h0;
        }
      } else if (c0.x <= c1.x) {
        // Solver viewpoint: Left hand sits on the left side of screen
        leftRaw = h0;
        rightRaw = h1;
      } else {
        leftRaw = h1;
        rightRaw = h0;
      }
    } else if (hands.length === 1) {
      const h = hands[0];
      const c = handCentroid2D(h.landmarks);

      if (prevLeft && prevRight && leftMissingStreak < 18 && rightMissingStreak < 18) {
        const dL = dist2D(c, prevLeft);
        const dR = dist2D(c, prevRight);
        if (dL < dR) {
          leftRaw = h;
        } else if (dR < dL) {
          rightRaw = h;
        } else if (c.x < 0.5) {
          leftRaw = h;
        } else {
          rightRaw = h;
        }
      } else if (prevLeft && !prevRight && leftMissingStreak < 15 && dist2D(c, prevLeft) < 0.25) {
        leftRaw = h;
      } else if (prevRight && !prevLeft && rightMissingStreak < 15 && dist2D(c, prevRight) < 0.25) {
        rightRaw = h;
      } else if (c.x < 0.5) {
        leftRaw = h;
      } else {
        rightRaw = h;
      }
    }

    if (swappedFrames.has(frame.index)) {
      const tmp = leftRaw;
      leftRaw = rightRaw;
      rightRaw = tmp;
    }

    if (leftRaw) {
      prevLeft = handCentroid2D(leftRaw.landmarks);
      leftMissingStreak = 0;
    } else {
      leftMissingStreak++;
    }

    if (rightRaw) {
      prevRight = handCentroid2D(rightRaw.landmarks);
      rightMissingStreak = 0;
    } else {
      rightMissingStreak++;
    }

    return {
      index: frame.index,
      timeSec: frame.timeSec,
      decodeSkipped: Boolean(frame.decodeSkipped),
      left: leftRaw ? toDraft('Left', leftRaw, videoWidth, videoHeight) : null,
      right: rightRaw ? toDraft('Right', rightRaw, videoWidth, videoHeight) : null,
    };
  });
}

function lerpPoints(
  a: NormalizedPoint[],
  b: NormalizedPoint[],
  t: number
): NormalizedPoint[] {
  const len = Math.min(a.length, b.length);
  const out: NormalizedPoint[] = new Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = {
      x: a[i].x + (b[i].x - a[i].x) * t,
      y: a[i].y + (b[i].y - a[i].y) * t,
      z: a[i].z + (b[i].z - a[i].z) * t,
    };
  }
  return out;
}

/**
 * Feature 7: Apply manual joint fixes, interpolate between consecutive manual
 * fixes when enabled, and optionally fill missing-hand gaps (always marked
 * explicitly as `interpolated`).
 */
function applyManualEditsAndInterpolation(
  drafts: FrameDraft[],
  manualFixes: Record<string, ManualHandFix>,
  settings: FilterSettings,
  videoWidth: number,
  videoHeight: number
): void {
  const roles: HandRole[] = ['Left', 'Right'];

  for (const role of roles) {
    const getHand = (f: FrameDraft) => (role === 'Left' ? f.left : f.right);
    const setHand = (f: FrameDraft, h: HandDraft | null) => {
      if (role === 'Left') f.left = h;
      else f.right = h;
    };

    // 1. Apply pinned manual edits
    const fixedIndices: number[] = [];
    for (let i = 0; i < drafts.length; i++) {
      const fix = manualFixes[manualFixKey(drafts[i].index, role)];
      if (!fix) continue;

      const existing = getHand(drafts[i]);
      const baseWorld =
        fix.worldLandmarks ??
        existing?.worldLandmarks ??
        fix.landmarks.map((p) => ({
          x: (p.x - fix.landmarks[0].x) * 0.25,
          y: (p.y - fix.landmarks[0].y) * 0.25,
          z: p.z * 0.25,
        }));

      const wrist = fix.landmarks[0] ?? { x: 0.5, y: 0.5, z: 0 };
      setHand(drafts[i], {
        role,
        status: 'manual',
        rawHandedness: existing?.rawHandedness ?? role,
        handednessScore: existing?.handednessScore ?? 1,
        landmarks: clonePoints(fix.landmarks),
        worldLandmarks: clonePoints(baseWorld),
        approxWristOffset: estimateApproxWristOffset(
          wrist.x,
          wrist.y,
          videoWidth,
          videoHeight
        ),
      });
      fixedIndices.push(i);
    }

    // 2. Interpolate between consecutive manual fixes
    if (settings.interpolateBetweenFixes && fixedIndices.length >= 2) {
      for (let k = 0; k < fixedIndices.length - 1; k++) {
        const startIdx = fixedIndices[k];
        const endIdx = fixedIndices[k + 1];
        if (endIdx - startIdx <= 1) continue;

        const hA = getHand(drafts[startIdx]);
        const hB = getHand(drafts[endIdx]);
        if (!hA || !hB) continue;

        for (let i = startIdx + 1; i < endIdx; i++) {
          const t = (i - startIdx) / (endIdx - startIdx);
          const lms = lerpPoints(hA.landmarks, hB.landmarks, t);
          const wLms = lerpPoints(hA.worldLandmarks, hB.worldLandmarks, t);
          const wrist = lms[0] ?? { x: 0.5, y: 0.5, z: 0 };
          setHand(drafts[i], {
            role,
            status: 'interpolated',
            interpolationSource: 'manual_fix_range',
            rawHandedness: hA.rawHandedness,
            handednessScore: 0.5 * (hA.handednessScore + hB.handednessScore),
            landmarks: lms,
            worldLandmarks: wLms,
            approxWristOffset: estimateApproxWristOffset(
              wrist.x,
              wrist.y,
              videoWidth,
              videoHeight
            ),
          });
        }
      }
    }

    // 3. Optional linear gap fill for missing frames (always marked interpolated)
    if (settings.fillMissingGaps) {
      let i = 0;
      while (i < drafts.length) {
        if (getHand(drafts[i]) !== null) {
          i++;
          continue;
        }
        const gapStart = i;
        while (i < drafts.length && getHand(drafts[i]) === null) {
          i++;
        }
        const gapEnd = i - 1;
        const prevIdx = gapStart - 1;
        const nextIdx = i;
        if (prevIdx >= 0 && nextIdx < drafts.length) {
          const hA = getHand(drafts[prevIdx]);
          const hB = getHand(drafts[nextIdx]);
          if (hA && hB) {
            for (let j = gapStart; j <= gapEnd; j++) {
              const t = (j - prevIdx) / (nextIdx - prevIdx);
              const lms = lerpPoints(hA.landmarks, hB.landmarks, t);
              const wLms = lerpPoints(hA.worldLandmarks, hB.worldLandmarks, t);
              const wrist = lms[0] ?? { x: 0.5, y: 0.5, z: 0 };
              setHand(drafts[j], {
                role,
                status: 'interpolated',
                interpolationSource: 'gap_fill',
                rawHandedness: hA.rawHandedness,
                handednessScore: 0,
                landmarks: lms,
                worldLandmarks: wLms,
                approxWristOffset: estimateApproxWristOffset(
                  wrist.x,
                  wrist.y,
                  videoWidth,
                  videoHeight
                ),
              });
            }
          }
        }
      }
    }
  }
}

/* -------------------------------------------------------------------------- */
/* One-Euro Adaptive Filter (Casiez et al., 2012)                              */
/* -------------------------------------------------------------------------- */

function smoothingFactor(te: number, cutoff: number): number {
  const r = 2 * Math.PI * cutoff * te;
  return r / (r + 1);
}

class OneEuroFilter1D {
  private prevX: number | null = null;
  private prevDx = 0;
  private prevTime: number | null = null;

  reset(): void {
    this.prevX = null;
    this.prevDx = 0;
    this.prevTime = null;
  }

  filter(x: number, timestampSec: number, minCutoff: number, beta: number): number {
    if (this.prevX === null || this.prevTime === null) {
      this.prevX = x;
      this.prevTime = timestampSec;
      this.prevDx = 0;
      return x;
    }

    const te = Math.max(1e-4, timestampSec - this.prevTime);
    const dCutoff = 1.0;
    const aD = smoothingFactor(te, dCutoff);
    const dx = (x - this.prevX) / te;
    const dxHat = aD * dx + (1 - aD) * this.prevDx;

    const cutoff = Math.max(0.05, minCutoff + beta * Math.abs(dxHat));
    const a = smoothingFactor(te, cutoff);
    const xHat = a * x + (1 - a) * this.prevX;

    this.prevX = xHat;
    this.prevDx = dxHat;
    this.prevTime = timestampSec;
    return xHat;
  }
}

function applyOneEuroSmoothing(
  drafts: FrameDraft[],
  settings: FilterSettings,
  videoWidth: number,
  videoHeight: number
): void {
  if (!settings.smoothingEnabled) return;

  const roles: HandRole[] = ['Left', 'Right'];
  const minCutoff = Math.max(0.05, settings.minCutoff);
  const beta = Math.max(0, settings.beta);

  for (const role of roles) {
    const lFilters = Array.from({ length: 21 }, () => ({
      x: new OneEuroFilter1D(),
      y: new OneEuroFilter1D(),
      z: new OneEuroFilter1D(),
    }));
    const wFilters = Array.from({ length: 21 }, () => ({
      x: new OneEuroFilter1D(),
      y: new OneEuroFilter1D(),
      z: new OneEuroFilter1D(),
    }));

    const resetAll = () => {
      for (let j = 0; j < 21; j++) {
        lFilters[j].x.reset();
        lFilters[j].y.reset();
        lFilters[j].z.reset();
        wFilters[j].x.reset();
        wFilters[j].y.reset();
        wFilters[j].z.reset();
      }
    };

    for (const frame of drafts) {
      const hand = role === 'Left' ? frame.left : frame.right;
      if (!hand) {
        resetAll();
        continue;
      }

      // Preserve exact manually pinned positions while syncing filter memory
      const keepExact = hand.status === 'manual';
      const t = frame.timeSec;

      for (let j = 0; j < Math.min(21, hand.landmarks.length); j++) {
        const p = hand.landmarks[j];
        const fx = lFilters[j].x.filter(p.x, t, minCutoff, beta);
        const fy = lFilters[j].y.filter(p.y, t, minCutoff, beta);
        const fz = lFilters[j].z.filter(p.z, t, minCutoff, beta);
        if (!keepExact) {
          p.x = fx;
          p.y = fy;
          p.z = fz;
        }
      }

      for (let j = 0; j < Math.min(21, hand.worldLandmarks.length); j++) {
        const wp = hand.worldLandmarks[j];
        const fx = wFilters[j].x.filter(wp.x, t, minCutoff, beta);
        const fy = wFilters[j].y.filter(wp.y, t, minCutoff, beta);
        const fz = wFilters[j].z.filter(wp.z, t, minCutoff, beta);
        if (!keepExact) {
          wp.x = fx;
          wp.y = fy;
          wp.z = fz;
        }
      }

      if (!keepExact && hand.landmarks[0]) {
        hand.approxWristOffset = estimateApproxWristOffset(
          hand.landmarks[0].x,
          hand.landmarks[0].y,
          videoWidth,
          videoHeight
        );
      }
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Joint Bend Angles, Speed, Wrist Travel & Jump Anomaly Detection             */
/* -------------------------------------------------------------------------- */

function flexionDeg(
  pts: WorldPoint[],
  aIdx: number,
  bIdx: number,
  cIdx: number
): number {
  const a = pts[aIdx];
  const b = pts[bIdx];
  const c = pts[cIdx];
  if (!a || !b || !c) return 0;

  const ux = a.x - b.x;
  const uy = a.y - b.y;
  const uz = a.z - b.z;
  const vx = c.x - b.x;
  const vy = c.y - b.y;
  const vz = c.z - b.z;

  const magU = Math.hypot(ux, uy, uz);
  const magV = Math.hypot(vx, vy, vz);
  if (magU < 1e-6 || magV < 1e-6) return 0;

  const cos = Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / (magU * magV)));
  const interiorDeg = (Math.acos(cos) * 180) / Math.PI;
  // Report flexion angle: 0 deg = straight extended finger, 90 deg = right-angle bend
  return Math.round(Math.max(0, Math.min(180, 180 - interiorDeg)) * 10) / 10;
}

function computeFingerAngles(worldLandmarks: WorldPoint[]): FingerJointAnglesDeg {
  return {
    thumb: {
      mcp: flexionDeg(worldLandmarks, 0, 2, 3),
      ip: flexionDeg(worldLandmarks, 2, 3, 4),
    },
    index: {
      mcp: flexionDeg(worldLandmarks, 0, 5, 6),
      pip: flexionDeg(worldLandmarks, 5, 6, 7),
      dip: flexionDeg(worldLandmarks, 6, 7, 8),
    },
    middle: {
      mcp: flexionDeg(worldLandmarks, 0, 9, 10),
      pip: flexionDeg(worldLandmarks, 9, 10, 11),
      dip: flexionDeg(worldLandmarks, 10, 11, 12),
    },
    ring: {
      mcp: flexionDeg(worldLandmarks, 0, 13, 14),
      pip: flexionDeg(worldLandmarks, 13, 14, 15),
      dip: flexionDeg(worldLandmarks, 14, 15, 16),
    },
    pinky: {
      mcp: flexionDeg(worldLandmarks, 0, 17, 18),
      pip: flexionDeg(worldLandmarks, 17, 18, 19),
      dip: flexionDeg(worldLandmarks, 18, 19, 20),
    },
  };
}

export function processMotionFrames(
  rawFrames: ExtractedFrame[],
  manualFixes: Record<string, ManualHandFix>,
  swappedFrames: Set<number>,
  settings: FilterSettings,
  videoWidth: number,
  videoHeight: number
): ProcessedFrame[] {
  if (rawFrames.length === 0) return [];

  const drafts = assignStableHands(rawFrames, swappedFrames, videoWidth, videoHeight);
  applyManualEditsAndInterpolation(drafts, manualFixes, settings, videoWidth, videoHeight);
  applyOneEuroSmoothing(drafts, settings, videoWidth, videoHeight);

  let prevLeft: HandDraft | null = null;
  let prevRight: HandDraft | null = null;
  let prevTimeSec = drafts[0].timeSec;
  let leftCumTravel = 0;
  let rightCumTravel = 0;

  const analyzeRole = (
    draft: HandDraft | null,
    prev: HandDraft | null,
    dtSec: number,
    prevCum: number
  ): { hand: ProcessedHand | null; cum: number } => {
    if (!draft) {
      return { hand: null, cum: prevCum };
    }

    const wrist = draft.landmarks[0] ?? { x: 0.5, y: 0.5, z: 0 };
    let dx = 0;
    let dy = 0;
    let distNorm = 0;
    let maxJumpNorm = 0;
    let fingertipSpeed = 0;
    const jumpJoints: number[] = [];

    if (prev && prev.landmarks.length >= 21 && draft.landmarks.length >= 21) {
      const prevWrist = prev.landmarks[0];
      dx = wrist.x - prevWrist.x;
      dy = wrist.y - prevWrist.y;
      distNorm = Math.hypot(dx, dy);

      for (let j = 0; j < 21; j++) {
        const d = dist2D(draft.landmarks[j], prev.landmarks[j]);
        if (d > maxJumpNorm) maxJumpNorm = d;
        if (d > settings.jumpThreshold) jumpJoints.push(j);
      }

      if (dtSec > 1e-4) {
        let maxTipDist = 0;
        for (const tipIdx of FINGERTIP_INDICES) {
          const td = dist2D(draft.landmarks[tipIdx], prev.landmarks[tipIdx]);
          if (td > maxTipDist) maxTipDist = td;
        }
        fingertipSpeed = maxTipDist / dtSec;
      }
    }

    const cum = prevCum + distNorm;
    const angles = computeFingerAngles(
      draft.worldLandmarks.length >= 21 ? draft.worldLandmarks : draft.landmarks
    );

    return {
      cum,
      hand: {
        role: draft.role,
        status: draft.status,
        interpolationSource: draft.interpolationSource,
        rawHandedness: draft.rawHandedness,
        handednessScore: draft.handednessScore,
        landmarks: draft.landmarks,
        worldLandmarks: draft.worldLandmarks,
        approxWristOffset: draft.approxWristOffset,
        approxWristTravel: {
          dx,
          dy,
          distNorm,
          cumulativeNorm: cum,
          approxWorldX: draft.approxWristOffset.x,
          approxWorldY: draft.approxWristOffset.y,
        },
        jointAnglesDeg: angles,
        fingertipSpeed,
        jumpWarning: draft.status !== 'manual' && jumpJoints.length > 0,
        jumpJoints,
        maxJumpNorm,
      },
    };
  };

  const out: ProcessedFrame[] = drafts.map((d, idx) => {
    const dt = idx === 0 ? 0 : Math.max(1e-4, d.timeSec - prevTimeSec);
    prevTimeSec = d.timeSec;

    const lRes = analyzeRole(d.left, prevLeft, dt, leftCumTravel);
    const rRes = analyzeRole(d.right, prevRight, dt, rightCumTravel);
    leftCumTravel = lRes.cum;
    rightCumTravel = rRes.cum;

    prevLeft = d.left;
    prevRight = d.right;

    const left = lRes.hand;
    const right = rRes.hand;
    const hasMissingHand = !left || !right;
    const hasJumpWarning = Boolean(left?.jumpWarning || right?.jumpWarning);
    const hasInterpolated =
      left?.status === 'interpolated' || right?.status === 'interpolated';
    const hasManualEdit = left?.status === 'manual' || right?.status === 'manual';

    return {
      index: d.index,
      timeSec: d.timeSec,
      decodeSkipped: d.decodeSkipped,
      left,
      right,
      hasMissingHand,
      hasJumpWarning,
      hasInterpolated,
      hasManualEdit,
      leftPeakSpeed: left?.fingertipSpeed ?? 0,
      rightPeakSpeed: right?.fingertipSpeed ?? 0,
    };
  });

  return out;
}

/* -------------------------------------------------------------------------- */
/* Feature 9: JSON Export Builder                                              */
/* -------------------------------------------------------------------------- */

function roundPoint(p: { x: number; y: number; z: number }) {
  return {
    x: Number(p.x.toFixed(5)),
    y: Number(p.y.toFixed(5)),
    z: Number(p.z.toFixed(5)),
  };
}

function serializeHand(hand: ProcessedHand | null) {
  if (!hand) {
    return {
      status: 'missing' as const,
      interpolated: false,
      manualEdit: false,
      jumpWarning: false,
      jumpJoints: [],
      confidence: null,
      screenPoints2D: null,
      worldPoints3DHandCentered: null,
      approxWristTravelFromScreen: null,
      jointBendAnglesFlexionDeg: null,
    };
  }

  return {
    status: hand.status,
    interpolated: hand.status === 'interpolated',
    interpolationSource: hand.interpolationSource ?? null,
    manualEdit: hand.status === 'manual',
    jumpWarning: hand.jumpWarning,
    jumpJoints: hand.jumpJoints,
    maxJumpNormalized: Number(hand.maxJumpNorm.toFixed(5)),
    confidence: {
      rawHandednessLabel: hand.rawHandedness,
      handednessScore: Number(hand.handednessScore.toFixed(4)),
    },
    screenPoints2D: hand.landmarks.map(roundPoint),
    worldPoints3DHandCentered: hand.worldLandmarks.map(roundPoint),
    approxWristTravelFromScreen: {
      approximate: true,
      units: 'normalized_screen_coords',
      dx: Number(hand.approxWristTravel.dx.toFixed(5)),
      dy: Number(hand.approxWristTravel.dy.toFixed(5)),
      stepDistance: Number(hand.approxWristTravel.distNorm.toFixed(5)),
      cumulativeDistance: Number(hand.approxWristTravel.cumulativeNorm.toFixed(5)),
      approxViewerOffset3D: {
        x: Number(hand.approxWristOffset.x.toFixed(4)),
        y: Number(hand.approxWristOffset.y.toFixed(4)),
        z: 0,
      },
    },
    jointBendAnglesFlexionDeg: hand.jointAnglesDeg,
    peakFingertipSpeedNormPerSec: Number(hand.fingertipSpeed.toFixed(4)),
  };
}

export function buildMotionExportJson(params: {
  videoSource: VideoSource;
  trim: TrimRange;
  fps: TargetFps;
  filterSettings: FilterSettings;
  processedFrames: ProcessedFrame[];
  moveMarkers: MoveMarker[];
}) {
  const { videoSource, trim, fps, filterSettings, processedFrames, moveMarkers } = params;

  const missingFrames = processedFrames.filter((f) => f.hasMissingHand).length;
  const jumpFrames = processedFrames.filter((f) => f.hasJumpWarning).length;
  const interpolatedFrames = processedFrames.filter((f) => f.hasInterpolated).length;
  const manualFrames = processedFrames.filter((f) => f.hasManualEdit).length;

  return {
    schema: 'hand-motion-studio/v1',
    exportedAt: new Date().toISOString(),
    notes: {
      viewpoint: 'Solver viewpoint. Left/Right labels are stabilized from screen position and palm centroid tracking.',
      worldPoints3D:
        'MediaPipe worldLandmarks are hand-centered in meters (relative to each hand center, not world room space).',
      approxWristTravel:
        'Wrist travel is APPROXIMATE and derived solely from normalized 2D screen wrist positions.',
      jointBendAngles:
        'Flexion angles in degrees computed from 3D landmarks (0 = straight extended finger, 90 = bent at right angle).',
    },
    sourceVideo: {
      fileName: videoSource.fileName,
      width: videoSource.width,
      height: videoSource.height,
      durationSec: Number(videoSource.durationSec.toFixed(4)),
      trimStartSec: Number(trim.startSec.toFixed(4)),
      trimEndSec: Number(trim.endSec.toFixed(4)),
      sampleFps: fps,
    },
    processing: {
      smoothingFilter: filterSettings.smoothingEnabled
        ? {
            type: 'one-euro',
            minCutoffHz: filterSettings.minCutoff,
            beta: filterSettings.beta,
          }
        : { type: 'none' },
      jumpThresholdNorm: filterSettings.jumpThreshold,
      fillMissingGaps: filterSettings.fillMissingGaps,
      interpolateBetweenFixes: filterSettings.interpolateBetweenFixes,
    },
    summary: {
      totalFrames: processedFrames.length,
      framesWithMissingHand: missingFrames,
      framesWithJumpWarning: jumpFrames,
      framesWithInterpolation: interpolatedFrames,
      framesWithManualEdit: manualFrames,
      moveMarkerCount: moveMarkers.length,
    },
    moveMarkers: [...moveMarkers]
      .sort((a, b) => a.startSec - b.startSec)
      .map((m) => ({
        id: m.id,
        notation: m.notation,
        startSec: Number(m.startSec.toFixed(4)),
        endSec: Number(m.endSec.toFixed(4)),
        durationSec: Number((m.endSec - m.startSec).toFixed(4)),
      })),
    frames: processedFrames.map((f) => ({
      index: f.index,
      timestampSec: Number(f.timeSec.toFixed(4)),
      decodeSkipped: f.decodeSkipped,
      flags: {
        missingHand: f.hasMissingHand,
        jumpWarning: f.hasJumpWarning,
        interpolated: f.hasInterpolated,
        manualEdit: f.hasManualEdit,
      },
      hands: {
        Left: serializeHand(f.left),
        Right: serializeHand(f.right),
      },
    })),
  };
}

export function triggerJsonDownload(payload: unknown, sourceFileName: string): void {
  const baseName = sourceFileName.replace(/\.[^.]+$/, '') || 'hand-motion';
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${baseName}-motion.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
