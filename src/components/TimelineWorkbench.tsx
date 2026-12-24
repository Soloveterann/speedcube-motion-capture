import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Repeat,
  Scan,
  SkipBack,
  Square,
} from 'lucide-react';
import {
  CUBE_MOVE_COLORS,
  PLAYBACK_SPEED_OPTIONS,
  TARGET_FPS_OPTIONS,
  computeFrameCount,
  formatCompactSeconds,
  formatTimecode,
  type ExtractionPhase,
  type ExtractionProgress,
  type MediaPipeDelegate,
  type MoveMarker,
  type PlaybackSpeed,
  type ProcessedFrame,
  type TargetFps,
  type TrimRange,
  type VideoSource,
} from '../types/motion';

interface TimelineWorkbenchProps {
  videoSource: VideoSource | null;
  trim: TrimRange;
  fps: TargetFps;
  playbackSpeed: PlaybackSpeed;
  loopTrim: boolean;
  currentTimeSec: number;
  isPlaying: boolean;
  processedFrames: ProcessedFrame[];
  extractedFps: TargetFps | null;
  activeFrame: ProcessedFrame | null;
  moveMarkers: MoveMarker[];
  phase: ExtractionPhase;
  modelStatusMessage: string;
  progress: ExtractionProgress;
  lastDelegate: MediaPipeDelegate | null;
  usedCpuFallback: boolean;
  canExtract: boolean;
  onTrimChange: (next: TrimRange) => void;
  onFpsChange: (fps: TargetFps) => void;
  onPlaybackSpeedChange: (speed: PlaybackSpeed) => void;
  onToggleLoopTrim: () => void;
  onSeek: (timeSec: number) => void;
  onTogglePlay: () => void;
  onStepFrame: (direction: -1 | 1) => void;
  onExtract: () => void;
  onCancel: () => void;
}

type DragMode = 'playhead' | 'start' | 'end' | null;

export function TimelineWorkbench({
  videoSource,
  trim,
  fps,
  playbackSpeed,
  loopTrim,
  currentTimeSec,
  isPlaying,
  processedFrames,
  extractedFps,
  activeFrame,
  moveMarkers,
  phase,
  modelStatusMessage,
  progress,
  lastDelegate,
  usedCpuFallback,
  canExtract,
  onTrimChange,
  onFpsChange,
  onPlaybackSpeedChange,
  onToggleLoopTrim,
  onSeek,
  onTogglePlay,
  onStepFrame,
  onExtract,
  onCancel,
}: TimelineWorkbenchProps) {
  const railRef = useRef<HTMLDivElement | null>(null);
  const [dragMode, setDragMode] = useState<DragMode>(null);

  const duration = videoSource?.durationSec ?? 0;
  const hasVideo = Boolean(videoSource && duration > 0);
  const isBusy = phase === 'loading-model' || phase === 'extracting';
  const minGap = Math.min(duration, Math.max(1 / fps, 0.05));

  const startPct = hasVideo ? (trim.startSec / duration) * 100 : 0;
  const endPct = hasVideo ? (trim.endSec / duration) * 100 : 100;
  const playheadPct = hasVideo
    ? Math.max(0, Math.min(100, (currentTimeSec / duration) * 100))
    : 0;

  const estimatedFrames = hasVideo ? computeFrameCount(trim, fps) : 0;
  const progressPct =
    progress.total > 0 ? Math.min(100, (progress.current / progress.total) * 100) : 0;

  const extractedSpanStartPct =
    hasVideo && processedFrames.length > 0
      ? (processedFrames[0].timeSec / duration) * 100
      : 0;
  const extractedSpanEndPct =
    hasVideo && processedFrames.length > 0
      ? (processedFrames[processedFrames.length - 1].timeSec / duration) * 100
      : 0;

  // Build SVG polylines for Left & Right fingertip peak speed sparkline
  const sparklineData = useMemo(() => {
    if (!hasVideo || processedFrames.length < 2) return null;
    let maxSpeed = 0.5;
    for (const f of processedFrames) {
      if (f.leftPeakSpeed > maxSpeed) maxSpeed = f.leftPeakSpeed;
      if (f.rightPeakSpeed > maxSpeed) maxSpeed = f.rightPeakSpeed;
    }
    const leftPts = processedFrames
      .map((f) => {
        const x = (f.timeSec / duration) * 1000;
        const y = 38 - Math.min(1, f.leftPeakSpeed / maxSpeed) * 34;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
    const rightPts = processedFrames
      .map((f) => {
        const x = (f.timeSec / duration) * 1000;
        const y = 38 - Math.min(1, f.rightPeakSpeed / maxSpeed) * 34;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
    return { leftPts, rightPts, maxSpeed };
  }, [duration, hasVideo, processedFrames]);

  // Global pointer drag handling for smooth scrub and trim handles
  useEffect(() => {
    if (!dragMode || !hasVideo) return;

    const updateFromClientX = (clientX: number) => {
      const rail = railRef.current;
      if (!rail) return;
      const rect = rail.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const t = ratio * duration;

      if (dragMode === 'playhead') {
        onSeek(t);
      } else if (dragMode === 'start') {
        const clampedStart = Math.max(0, Math.min(trim.endSec - minGap, t));
        onTrimChange({ startSec: clampedStart, endSec: trim.endSec });
        if (currentTimeSec < clampedStart) onSeek(clampedStart);
      } else if (dragMode === 'end') {
        const clampedEnd = Math.min(duration, Math.max(trim.startSec + minGap, t));
        onTrimChange({ startSec: trim.startSec, endSec: clampedEnd });
        if (currentTimeSec > clampedEnd) onSeek(clampedEnd);
      }
    };

    const onPointerMove = (e: PointerEvent) => updateFromClientX(e.clientX);
    const onPointerUp = () => setDragMode(null);

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [dragMode, duration, hasVideo, minGap, onSeek, onTrimChange, trim, currentTimeSec]);

  const scrubFromPointerEvent = (e: React.PointerEvent<HTMLElement>) => {
    if (!hasVideo || isBusy) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(ratio * duration);
  };

  const handleRailPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!hasVideo || isBusy) return;
    scrubFromPointerEvent(e);
    setDragMode('playhead');
  };

  const handleNumericStart = (rawValue: string) => {
    if (!hasVideo) return;
    const parsed = Number.parseFloat(rawValue);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(0, Math.min(trim.endSec - minGap, parsed));
    onTrimChange({ startSec: clamped, endSec: trim.endSec });
  };

  const handleNumericEnd = (rawValue: string) => {
    if (!hasVideo) return;
    const parsed = Number.parseFloat(rawValue);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.min(duration, Math.max(trim.startSec + minGap, parsed));
    onTrimChange({ startSec: trim.startSec, endSec: clamped });
  };

  // Sample counts for quick legend
  const flagSummary = useMemo(() => {
    let missing = 0;
    let jumps = 0;
    let manual = 0;
    let interp = 0;
    for (const f of processedFrames) {
      if (f.hasMissingHand) missing++;
      if (f.hasJumpWarning) jumps++;
      if (f.hasManualEdit) manual++;
      if (f.hasInterpolated) interp++;
    }
    return { missing, jumps, manual, interp };
  }, [processedFrames]);

  return (
    <section
      id="timeline-workbench"
      aria-label="Timeline, trim, speed sparkline, and extraction controls"
      className="rounded-lg border border-white/8 bg-[#1A1D22] p-4"
    >
      {/* Row 1: Playback transport, speed, loop & timecode readout */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={!hasVideo || isBusy}
            onClick={() => onSeek(trim.startSec)}
            title="Jump to trim start"
            aria-label="Jump to trim start"
            className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-white/8 bg-[#22262D] text-[#C8CDD6] transition-colors hover:bg-[#2A2F38] hover:text-[#ECEEF1] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <SkipBack className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={!hasVideo || isBusy}
            onClick={() => onStepFrame(-1)}
            title="Previous frame (Left Arrow)"
            aria-label="Previous frame"
            className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-white/8 bg-[#22262D] text-[#C8CDD6] transition-colors hover:bg-[#2A2F38] hover:text-[#ECEEF1] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={!hasVideo || isBusy}
            onClick={onTogglePlay}
            aria-label={isPlaying ? 'Pause video' : 'Play video'}
            className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-md border border-white/10 bg-[#ECEEF1] px-4 text-sm font-semibold text-[#121417] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-35"
          >
            {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>
          <button
            type="button"
            disabled={!hasVideo || isBusy}
            onClick={() => onStepFrame(1)}
            title="Next frame (Right Arrow)"
            aria-label="Next frame"
            className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-white/8 bg-[#22262D] text-[#C8CDD6] transition-colors hover:bg-[#2A2F38] hover:text-[#ECEEF1] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ChevronRight className="h-4 w-4" />
          </button>

          {/* Playback speed selector */}
          <div
            role="radiogroup"
            aria-label="Playback speed"
            className="ml-1 flex items-center gap-0.5 rounded-md border border-white/8 bg-[#121417] p-0.5"
          >
            {PLAYBACK_SPEED_OPTIONS.map((spd) => {
              const active = playbackSpeed === spd;
              return (
                <button
                  key={spd}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={!hasVideo || isBusy}
                  onClick={() => onPlaybackSpeedChange(spd)}
                  className={`h-7 whitespace-nowrap rounded px-2 font-mono text-[11px] font-medium tabular-nums transition-colors disabled:opacity-40 ${
                    active
                      ? 'bg-[#2A2F38] text-[#E89A3C]'
                      : 'text-[#8E95A2] hover:text-[#ECEEF1]'
                  }`}
                >
                  {spd}x
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={!hasVideo || isBusy}
            onClick={onToggleLoopTrim}
            title="Loop playback within trim window"
            className={`inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-md px-2 text-xs font-medium transition-colors disabled:opacity-40 ${
              loopTrim
                ? 'bg-[#2A2F38] text-[#E89A3C]'
                : 'text-[#8E95A2] hover:bg-white/6 hover:text-[#ECEEF1]'
            }`}
          >
            <Repeat className="h-3.5 w-3.5" />
            <span>Loop</span>
          </button>

          <div className="ml-1 hidden items-center gap-1 sm:flex">
            <button
              type="button"
              disabled={!hasVideo || isBusy}
              onClick={() =>
                onTrimChange({
                  startSec: Math.min(trim.endSec - minGap, Math.max(0, currentTimeSec)),
                  endSec: trim.endSec,
                })
              }
              title="Set trim start at playhead (I)"
              className="h-8 whitespace-nowrap rounded-md px-2 text-xs font-medium text-[#A2AAB8] transition-colors hover:bg-white/6 hover:text-[#ECEEF1] disabled:opacity-40"
            >
              In (I)
            </button>
            <button
              type="button"
              disabled={!hasVideo || isBusy}
              onClick={() =>
                onTrimChange({
                  startSec: trim.startSec,
                  endSec: Math.max(trim.startSec + minGap, Math.min(duration, currentTimeSec)),
                })
              }
              title="Set trim end at playhead (O)"
              className="h-8 whitespace-nowrap rounded-md px-2 text-xs font-medium text-[#A2AAB8] transition-colors hover:bg-white/6 hover:text-[#ECEEF1] disabled:opacity-40"
            >
              Out (O)
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 font-mono text-xs tabular-nums">
          <span className="text-sm font-medium text-[#ECEEF1]">
            {formatTimecode(currentTimeSec)}
          </span>
          <span className="text-[#5C6370]">/</span>
          <span className="text-[#8E95A2]">{formatTimecode(duration)}</span>
          {processedFrames.length > 0 && (
            <>
              <span aria-hidden="true" className="text-[#5C6370]">
                ·
              </span>
              <span className="text-[#A2AAB8]">
                {activeFrame
                  ? `F${activeFrame.index + 1}/${processedFrames.length}`
                  : `${processedFrames.length} frames`}
              </span>
            </>
          )}
          {activeFrame?.hasJumpWarning && (
            <span className="text-[#E06C75]">· jump</span>
          )}
          {activeFrame?.hasInterpolated && (
            <span className="text-[#56B6C2]">· interp</span>
          )}
          {activeFrame?.hasManualEdit && (
            <span className="text-[#ECEEF1]">· fixed</span>
          )}
        </div>
      </div>

      {/* Row 2: Synced Fingertip Speed Sparkline */}
      {sparklineData && (
        <div className="mt-3">
          <div className="mb-1 flex items-center justify-between text-[11px] text-[#8E95A2]">
            <span>Fingertip speed (click to scrub flick peaks)</span>
            <span className="font-mono tabular-nums text-[#6E7684]">
              peak {sparklineData.maxSpeed.toFixed(1)} u/s
            </span>
          </div>
          <div
            onPointerDown={handleRailPointerDown}
            className="relative h-10 w-full cursor-pointer overflow-hidden rounded-t-md border border-b-0 border-white/8 bg-[#121417]"
          >
            <svg
              viewBox="0 0 1000 40"
              preserveAspectRatio="none"
              className="h-full w-full"
            >
              <polyline
                fill="none"
                stroke="#E89A3C"
                strokeWidth="1.6"
                strokeLinejoin="round"
                points={sparklineData.leftPts}
                opacity="0.9"
              />
              <polyline
                fill="none"
                stroke="#5B9CF6"
                strokeWidth="1.6"
                strokeLinejoin="round"
                points={sparklineData.rightPts}
                opacity="0.9"
              />
            </svg>
            <div
              className="pointer-events-none absolute inset-y-0 w-px -translate-x-1/2 bg-[#ECEEF1]/80"
              style={{ left: `${playheadPct}%` }}
            />
          </div>
        </div>
      )}

      {/* Row 3: Dual-handle interactive trim & scrub timeline track with anomaly ticks */}
      <div className={`${sparklineData ? '' : 'mt-4'} select-none`}>
        <div
          ref={railRef}
          onPointerDown={handleRailPointerDown}
          className={`relative h-12 border border-white/8 bg-[#121417] ${
            sparklineData ? 'rounded-b-md' : 'rounded-md'
          } ${hasVideo && !isBusy ? 'cursor-pointer' : 'cursor-default opacity-60'}`}
        >
          {/* Ruler tick marks */}
          <div className="pointer-events-none absolute inset-x-0 top-0 flex h-full items-start justify-between px-0.5">
            {Array.from({ length: 11 }).map((_, idx) => (
              <div
                key={idx}
                className="flex flex-col items-center"
                style={{ opacity: idx === 0 || idx === 10 ? 0 : 0.35 }}
              >
                <div className="h-2.5 w-px bg-[#6B7280]" />
              </div>
            ))}
          </div>

          {/* Active trim window */}
          {hasVideo && (
            <div
              className="pointer-events-none absolute inset-y-0 border-y border-[#E89A3C]/70 bg-[#E89A3C]/12"
              style={{
                left: `${startPct}%`,
                width: `${Math.max(0.5, endPct - startPct)}%`,
              }}
            />
          )}

          {/* Extracted coverage strip */}
          {hasVideo && processedFrames.length > 0 && (
            <div
              className="pointer-events-none absolute bottom-1 h-1 rounded-sm bg-[#5B9CF6]/70"
              style={{
                left: `${extractedSpanStartPct}%`,
                width: `${Math.max(0.5, extractedSpanEndPct - extractedSpanStartPct)}%`,
              }}
            />
          )}

          {/* Anomaly, missing, interpolated, and manual-fix ticks */}
          {hasVideo &&
            processedFrames.map((f) => {
              if (
                !f.hasJumpWarning &&
                !f.hasMissingHand &&
                !f.hasManualEdit &&
                !f.hasInterpolated &&
                !f.decodeSkipped
              ) {
                return null;
              }
              const leftPct = (f.timeSec / duration) * 100;
              const color = f.hasManualEdit
                ? '#ECEEF1'
                : f.hasJumpWarning
                  ? '#E06C75'
                  : f.decodeSkipped
                    ? '#D19A66'
                    : f.hasInterpolated
                      ? '#56B6C2'
                      : '#7B6D62';
              const heightClass = f.hasJumpWarning || f.hasManualEdit ? 'h-4' : 'h-2.5';
              return (
                <div
                  key={f.index}
                  className={`pointer-events-none absolute bottom-2 w-[2px] -translate-x-1/2 ${heightClass}`}
                  style={{ left: `${leftPct}%`, backgroundColor: color, opacity: 0.9 }}
                />
              );
            })}

          {/* Cube move marker spans inside the top edge of the rail */}
          {hasVideo &&
            moveMarkers.map((m) => {
              const left = (m.startSec / duration) * 100;
              const width = Math.max(0.8, ((m.endSec - m.startSec) / duration) * 100);
              const color = CUBE_MOVE_COLORS[m.notation];
              return (
                <div
                  key={m.id}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    onSeek(m.startSec);
                  }}
                  title={`${m.notation} (${m.startSec.toFixed(2)}s – ${m.endSec.toFixed(2)}s)`}
                  style={{
                    left: `${left}%`,
                    width: `${width}%`,
                    backgroundColor: `${color}38`,
                    borderTop: `2px solid ${color}`,
                  }}
                  className="absolute top-0 z-10 flex h-5 items-center overflow-hidden px-1 font-mono text-[10px] font-medium text-[#ECEEF1]"
                >
                  {m.notation}
                </div>
              );
            })}

          {/* Start trim handle */}
          {hasVideo && (
            <button
              type="button"
              disabled={isBusy}
              aria-label="Drag trim start time"
              onPointerDown={(e) => {
                e.stopPropagation();
                if (!isBusy) setDragMode('start');
              }}
              style={{ left: `${startPct}%` }}
              className="absolute inset-y-0 z-20 flex w-3.5 -translate-x-1/2 cursor-ew-resize items-center justify-center rounded-l bg-[#E89A3C] transition-opacity hover:opacity-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ECEEF1] disabled:cursor-not-allowed"
            >
              <span className="h-5 w-0.5 rounded-full bg-[#121417]/80" />
            </button>
          )}

          {/* End trim handle */}
          {hasVideo && (
            <button
              type="button"
              disabled={isBusy}
              aria-label="Drag trim end time"
              onPointerDown={(e) => {
                e.stopPropagation();
                if (!isBusy) setDragMode('end');
              }}
              style={{ left: `${endPct}%` }}
              className="absolute inset-y-0 z-20 flex w-3.5 -translate-x-1/2 cursor-ew-resize items-center justify-center rounded-r bg-[#E89A3C] transition-opacity hover:opacity-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ECEEF1] disabled:cursor-not-allowed"
            >
              <span className="h-5 w-0.5 rounded-full bg-[#121417]/80" />
            </button>
          )}

          {/* Playhead needle */}
          {hasVideo && (
            <div
              className="pointer-events-none absolute inset-y-0 z-30 w-0.5 -translate-x-1/2 bg-[#ECEEF1]"
              style={{ left: `${playheadPct}%` }}
            >
              <div className="absolute -top-1 left-1/2 h-2.5 w-2.5 -translate-x-1/2 rotate-45 bg-[#ECEEF1]" />
            </div>
          )}
        </div>

        {/* Quiet ruler endpoints & anomaly tick key */}
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-nums text-[#6E7684]">
          <span>0.00s</span>
          {processedFrames.length > 0 ? (
            <div className="flex flex-wrap items-center gap-3 text-[#8E95A2]">
              <span>{extractedFps ?? fps} fps</span>
              {flagSummary.jumps > 0 && (
                <span className="text-[#E06C75]">{flagSummary.jumps} jump</span>
              )}
              {flagSummary.missing > 0 && (
                <span className="text-[#A2AAB8]">{flagSummary.missing} missing</span>
              )}
              {flagSummary.interp > 0 && (
                <span className="text-[#56B6C2]">{flagSummary.interp} interp</span>
              )}
              {flagSummary.manual > 0 && (
                <span className="text-[#ECEEF1]">{flagSummary.manual} fixed</span>
              )}
            </div>
          ) : (
            <span>Drag amber handles to trim extraction range</span>
          )}
          <span>{formatCompactSeconds(duration)}</span>
        </div>
      </div>

      {/* Row 4: Trim inputs, FPS preset selector, Extract / Progress / Cancel */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-white/8 pt-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-[#8E95A2]">
            <span>Start</span>
            <input
              type="number"
              step="0.05"
              min={0}
              max={hasVideo ? Math.max(0, trim.endSec - minGap) : 0}
              disabled={!hasVideo || isBusy}
              value={hasVideo ? trim.startSec.toFixed(2) : '0.00'}
              onChange={(e) => handleNumericStart(e.target.value)}
              className="h-9 w-20 rounded-md border border-white/10 bg-[#121417] px-2.5 font-mono text-xs tabular-nums text-[#ECEEF1] focus:border-[#E89A3C] focus:outline-none disabled:opacity-40"
            />
          </label>
          <label className="flex items-center gap-2 text-xs text-[#8E95A2]">
            <span>End</span>
            <input
              type="number"
              step="0.05"
              min={hasVideo ? trim.startSec + minGap : 0}
              max={hasVideo ? duration : 0}
              disabled={!hasVideo || isBusy}
              value={hasVideo ? trim.endSec.toFixed(2) : '0.00'}
              onChange={(e) => handleNumericEnd(e.target.value)}
              className="h-9 w-20 rounded-md border border-white/10 bg-[#121417] px-2.5 font-mono text-xs tabular-nums text-[#ECEEF1] focus:border-[#E89A3C] focus:outline-none disabled:opacity-40"
            />
          </label>
          {hasVideo && (
            <span className="font-mono text-xs tabular-nums text-[#8E95A2]">
              {formatCompactSeconds(trim.endSec - trim.startSec)} window
            </span>
          )}
        </div>

        {/* FPS Selector */}
        <div className="flex items-center gap-3">
          <span className="text-xs text-[#8E95A2]">Sample rate</span>
          <div
            role="radiogroup"
            aria-label="Extraction frame rate"
            className="flex items-center gap-0.5 rounded-md border border-white/8 bg-[#121417] p-0.5"
          >
            {TARGET_FPS_OPTIONS.map((option) => {
              const active = fps === option;
              return (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={isBusy}
                  onClick={() => onFpsChange(option)}
                  className={`h-8 whitespace-nowrap rounded px-2.5 font-mono text-xs font-medium tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    active
                      ? 'bg-[#2A2F38] text-[#E89A3C]'
                      : 'text-[#8E95A2] hover:text-[#ECEEF1]'
                  }`}
                >
                  {option} fps
                </button>
              );
            })}
          </div>
          {hasVideo && !isBusy && (
            <span className="hidden font-mono text-xs tabular-nums text-[#6E7684] xl:inline">
              {estimatedFrames} frames
            </span>
          )}
        </div>

        {/* Extract / Progress / Cancel */}
        <div className="flex min-w-[260px] flex-1 items-center justify-end gap-3">
          {isBusy ? (
            <div className="flex w-full max-w-md items-center gap-3">
              <div className="min-w-0 flex-1">
                <div className="mb-1 flex items-center justify-between gap-2 text-xs">
                  <span className="truncate font-medium text-[#ECEEF1]">
                    {phase === 'loading-model'
                      ? modelStatusMessage || 'Loading MediaPipe model…'
                      : `Extracting frame ${progress.current} of ${progress.total}`}
                  </span>
                  <span className="shrink-0 font-mono tabular-nums text-[#8E95A2]">
                    {phase === 'extracting' ? `${Math.round(progressPct)}%` : ''}
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#121417]">
                  <div
                    className={`h-full rounded-full bg-[#E89A3C] transition-[width] duration-150 ${
                      phase === 'loading-model' ? 'w-1/3 opacity-75' : ''
                    }`}
                    style={
                      phase === 'extracting' ? { width: `${progressPct}%` } : undefined
                    }
                  />
                </div>
                {phase === 'extracting' && (
                  <div className="mt-1 flex items-center justify-between font-mono text-[11px] tabular-nums text-[#8E95A2]">
                    <span>
                      {(progress.elapsedMs / 1000).toFixed(1)}s
                      {progress.delegate
                        ? ` · ${progress.delegate}${usedCpuFallback ? ' fallback' : ''}`
                        : ''}
                      {progress.skippedCount > 0
                        ? ` · ${progress.skippedCount} skipped`
                        : ''}
                    </span>
                    <span>{formatTimecode(progress.currentTimeSec)}</span>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={onCancel}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-white/14 bg-[#22262D] px-3.5 text-sm font-medium text-[#ECEEF1] transition-colors hover:bg-[#2F3540]"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                <span>Cancel</span>
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-end gap-3">
              {phase === 'completed' && processedFrames.length > 0 && (
                <span className="font-mono text-xs tabular-nums text-[#8E95A2]">
                  {processedFrames.length} frames
                  {lastDelegate
                    ? ` · ${lastDelegate}${usedCpuFallback ? ' fallback' : ''}`
                    : ''}
                  {progress.skippedCount > 0
                    ? ` · ${progress.skippedCount} skipped`
                    : ''}
                  {' · '}
                  {(progress.elapsedMs / 1000).toFixed(1)}s
                </span>
              )}
              {phase === 'canceled' && (
                <span className="text-xs text-[#E89A3C]">
                  Canceled at {processedFrames.length} / {progress.total} frames
                </span>
              )}
              <button
                type="button"
                disabled={!canExtract}
                onClick={onExtract}
                className="inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-md bg-[#E89A3C] px-4 text-sm font-semibold text-[#121417] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-35"
              >
                <Scan className="h-4 w-4" />
                <span>
                  {processedFrames.length > 0 ? 'Re-extract Motion' : 'Extract Motion'}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
