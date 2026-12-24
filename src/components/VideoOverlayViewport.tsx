import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Eye,
  EyeOff,
  Film,
  Move,
  Spline,
  Upload,
} from 'lucide-react';
import {
  FINGERTIP_INDICES,
  HAND_CONNECTIONS,
  HAND_ROLE_STYLES,
  PALM_TRIANGLES,
  formatFileSize,
  formatTimecode,
  getProcessedHand,
  type HandRole,
  type ProcessedFrame,
  type StudioError,
  type VideoSource,
} from '../types/motion';

interface VideoOverlayViewportProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  videoSource: VideoSource | null;
  activeFrame: ProcessedFrame | null;
  trailFrames: ProcessedFrame[];
  hasExtractedData: boolean;
  isExtracting: boolean;
  showOverlay: boolean;
  showTrails: boolean;
  editMode: boolean;
  onToggleOverlay: () => void;
  onToggleTrails: () => void;
  onToggleEditMode: () => void;
  onDragJoint: (
    frameIndex: number,
    role: HandRole,
    jointIndex: number,
    x: number,
    y: number
  ) => void;
  onFileSelected: (file: File) => void;
  onVideoLoadedMetadata: (video: HTMLVideoElement) => void;
  onVideoError: (error: StudioError) => void;
  onVideoTimeUpdate: (timeSec: number) => void;
  onVideoEnded: () => void;
  videoError: StudioError | null;
}

interface ContentRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface DragTarget {
  frameIndex: number;
  role: HandRole;
  jointIndex: number;
}

function computeContainRect(
  containerW: number,
  containerH: number,
  mediaW: number,
  mediaH: number
): ContentRect {
  if (containerW <= 0 || containerH <= 0 || mediaW <= 0 || mediaH <= 0) {
    return { left: 0, top: 0, width: containerW, height: containerH };
  }
  const containerRatio = containerW / containerH;
  const mediaRatio = mediaW / mediaH;

  if (mediaRatio > containerRatio) {
    const width = containerW;
    const height = containerW / mediaRatio;
    return { left: 0, top: (containerH - height) / 2, width, height };
  }
  const height = containerH;
  const width = containerH * mediaRatio;
  return { left: (containerW - width) / 2, top: 0, width, height };
}

export function VideoOverlayViewport({
  videoRef,
  videoSource,
  activeFrame,
  trailFrames,
  hasExtractedData,
  isExtracting,
  showOverlay,
  showTrails,
  editMode,
  onToggleOverlay,
  onToggleTrails,
  onToggleEditMode,
  onDragJoint,
  onFileSelected,
  onVideoLoadedMetadata,
  onVideoError,
  onVideoTimeUpdate,
  onVideoEnded,
  videoError,
}: VideoOverlayViewportProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [dragJoint, setDragJoint] = useState<DragTarget | null>(null);
  const [hoverJoint, setHoverJoint] = useState<DragTarget | null>(null);
  const [contentRect, setContentRect] = useState<ContentRect>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });

  // Track exact rendered video rectangle inside the object-contain box
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !videoSource) return;

    const updateRect = () => {
      const bounds = stage.getBoundingClientRect();
      setContentRect(
        computeContainRect(
          bounds.width,
          bounds.height,
          videoSource.width,
          videoSource.height
        )
      );
    };

    updateRect();
    const ro = new ResizeObserver(updateRect);
    ro.observe(stage);
    return () => ro.disconnect();
  }, [videoSource]);

  // Pointer dragging for joint fixing (Feature 7)
  useEffect(() => {
    if (!dragJoint) return;

    const updatePoint = (clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      onDragJoint(dragJoint.frameIndex, dragJoint.role, dragJoint.jointIndex, nx, ny);
    };

    const onMove = (e: PointerEvent) => updatePoint(e.clientX, e.clientY);
    const onUp = () => setDragJoint(null);

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [dragJoint, onDragJoint]);

  // Draw synchronized 2D hand landmarks, onion-skin trails, jump highlights, and edit handles
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(contentRect.width));
    const h = Math.max(1, Math.round(contentRect.height));

    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (!showOverlay || !activeFrame) return;

    const scaleBase = Math.max(0.75, Math.min(1.35, Math.min(w, h) / 460));
    const roles: HandRole[] = ['Left', 'Right'];

    // Onion-skin fingertip motion trails (previous frames -> active frame)
    if (showTrails && trailFrames.length > 1) {
      for (const role of roles) {
        const style = HAND_ROLE_STYLES[role];
        for (const tipIdx of FINGERTIP_INDICES) {
          ctx.save();
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          for (let i = 1; i < trailFrames.length; i++) {
            const prevHand = getProcessedHand(trailFrames[i - 1], role);
            const currHand = getProcessedHand(trailFrames[i], role);
            if (!prevHand || !currHand) continue;
            const p0 = prevHand.landmarks[tipIdx];
            const p1 = currHand.landmarks[tipIdx];
            if (!p0 || !p1) continue;
            const alpha = 0.16 + 0.52 * (i / trailFrames.length);
            ctx.strokeStyle = style.hex;
            ctx.globalAlpha = alpha;
            ctx.lineWidth = (1.1 + 1.4 * (i / trailFrames.length)) * scaleBase;
            ctx.beginPath();
            ctx.moveTo(p0.x * w, p0.y * h);
            ctx.lineTo(p1.x * w, p1.y * h);
            ctx.stroke();

            ctx.beginPath();
            ctx.arc(p0.x * w, p0.y * h, (1.6 + i * 0.4) * scaleBase, 0, Math.PI * 2);
            ctx.fillStyle = style.hex;
            ctx.fill();
          }
          ctx.restore();
        }
      }
    }

    for (const role of roles) {
      const hand = getProcessedHand(activeFrame, role);
      if (!hand || hand.landmarks.length < 21) continue;

      const style = HAND_ROLE_STYLES[role];
      const pts = hand.landmarks;
      const isInterpolated = hand.status === 'interpolated';
      const isManual = hand.status === 'manual';

      // Subtle translucent palm fill
      ctx.save();
      ctx.fillStyle = `${style.hex}${isInterpolated ? '14' : '24'}`;
      for (const [a, b, c] of PALM_TRIANGLES) {
        ctx.beginPath();
        ctx.moveTo(pts[a].x * w, pts[a].y * h);
        ctx.lineTo(pts[b].x * w, pts[b].y * h);
        ctx.lineTo(pts[c].x * w, pts[c].y * h);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      // Dark backing stroke for contrast on bright cube faces / skin
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (isInterpolated) ctx.setLineDash([5 * scaleBase, 4 * scaleBase]);

      ctx.strokeStyle = 'rgba(10, 12, 16, 0.8)';
      ctx.lineWidth = 4.2 * scaleBase;
      ctx.beginPath();
      for (const [start, end] of HAND_CONNECTIONS) {
        ctx.moveTo(pts[start].x * w, pts[start].y * h);
        ctx.lineTo(pts[end].x * w, pts[end].y * h);
      }
      ctx.stroke();

      // Primary colored bone stroke
      ctx.strokeStyle = style.hex;
      ctx.globalAlpha = isInterpolated ? 0.78 : 1;
      ctx.lineWidth = 2.1 * scaleBase;
      ctx.beginPath();
      for (const [start, end] of HAND_CONNECTIONS) {
        ctx.moveTo(pts[start].x * w, pts[start].y * h);
        ctx.lineTo(pts[end].x * w, pts[end].y * h);
      }
      ctx.stroke();
      ctx.restore();

      // Joints (with jump warnings, edit handles, manual rings)
      for (let i = 0; i < pts.length; i++) {
        const px = pts[i].x * w;
        const py = pts[i].y * h;
        const isWrist = i === 0;
        const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
        const isJump = hand.jumpJoints.includes(i);
        const isActiveHandle =
          (dragJoint && dragJoint.role === role && dragJoint.jointIndex === i) ||
          (hoverJoint && hoverJoint.role === role && hoverJoint.jointIndex === i);

        const baseRadius = (isWrist ? 5.2 : isTip ? 3.9 : 2.9) * scaleBase;
        const radius = editMode ? baseRadius + 1.8 * scaleBase : baseRadius;

        if (isJump) {
          ctx.beginPath();
          ctx.arc(px, py, radius + 4.5 * scaleBase, 0, Math.PI * 2);
          ctx.strokeStyle = '#E06C75';
          ctx.lineWidth = 2 * scaleBase;
          ctx.stroke();
        }

        if (isActiveHandle) {
          ctx.beginPath();
          ctx.arc(px, py, radius + 4 * scaleBase, 0, Math.PI * 2);
          ctx.strokeStyle = '#ECEEF1';
          ctx.lineWidth = 1.8 * scaleBase;
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(px, py, radius + 1.2, 0, Math.PI * 2);
        ctx.fillStyle = isManual ? '#ECEEF1' : '#0C0E12';
        ctx.fill();

        ctx.beginPath();
        ctx.arc(px, py, radius, 0, Math.PI * 2);
        ctx.fillStyle = isJump ? '#E06C75' : isTip ? '#ECEEF1' : style.hex;
        ctx.fill();
      }

      // Wrist role & status tag (never hue-only)
      const statusSuffix = isManual
        ? ' · fixed'
        : isInterpolated
          ? ' · interp'
          : hand.jumpWarning
            ? ' · jump'
            : '';
      const label = `${style.label}${statusSuffix}`;
      const wx = Math.max(8, Math.min(w - 92, pts[0].x * w + 10));
      const wy = Math.max(16, Math.min(h - 8, pts[0].y * h + 16));
      ctx.font = `500 ${Math.round(11 * scaleBase)}px "IBM Plex Mono", monospace`;
      const metrics = ctx.measureText(label);
      const padX = 5;
      const boxH = 16 * scaleBase;
      ctx.fillStyle = 'rgba(18, 20, 23, 0.88)';
      ctx.fillRect(wx - padX, wy - boxH + 4, metrics.width + padX * 2, boxH);
      ctx.fillStyle = hand.jumpWarning ? '#E06C75' : style.hex;
      ctx.fillText(label, wx, wy);
    }
  }, [activeFrame, contentRect, dragJoint, editMode, hoverJoint, showOverlay, showTrails, trailFrames]);

  const hitTestJoint = (clientX: number, clientY: number): DragTarget | null => {
    const canvas = canvasRef.current;
    if (!canvas || !activeFrame || !showOverlay) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const mx = clientX - rect.left;
    const my = clientY - rect.top;

    let best: DragTarget | null = null;
    let bestDist = 18; // comfortable pointer hit radius in px
    const roles: HandRole[] = ['Left', 'Right'];

    for (const role of roles) {
      const hand = getProcessedHand(activeFrame, role);
      if (!hand) continue;
      for (let i = 0; i < hand.landmarks.length; i++) {
        const jx = hand.landmarks[i].x * rect.width;
        const jy = hand.landmarks[i].y * rect.height;
        const d = Math.hypot(mx - jx, my - jy);
        if (d < bestDist) {
          bestDist = d;
          best = { frameIndex: activeFrame.index, role, jointIndex: i };
        }
      }
    }
    return best;
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!editMode || isExtracting || !activeFrame) return;
    const hit = hitTestJoint(e.clientX, e.clientY);
    if (hit) {
      e.preventDefault();
      e.stopPropagation();
      setDragJoint(hit);
    }
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!editMode || dragJoint) return;
    setHoverJoint(hitTestJoint(e.clientX, e.clientY));
  };

  const handleDrop = (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onFileSelected(file);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) onFileSelected(file);
    e.target.value = '';
  };

  const openPicker = () => fileInputRef.current?.click();

  return (
    <section
      id="video-stage"
      aria-label="Source video and 2D hand overlay"
      className="flex min-h-[340px] flex-col rounded-lg border border-white/8 bg-[#1A1D22]"
      onDragOver={(e) => {
        e.preventDefault();
        if (!isExtracting) setIsDraggingFile(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingFile(false);
      }}
      onDrop={(e) => {
        if (isExtracting) {
          e.preventDefault();
          return;
        }
        handleDrop(e);
      }}
    >
      {/* Viewport Header */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-white/8 px-4">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="whitespace-nowrap text-sm font-semibold tracking-tight text-[#ECEEF1]">
            Source Video
          </h2>
          {videoSource && (
            <div className="hidden min-w-0 items-center gap-2 text-xs text-[#8E95A2] xl:flex">
              <span aria-hidden="true">·</span>
              <span className="truncate font-mono" title={videoSource.fileName}>
                {videoSource.fileName}
              </span>
              <span aria-hidden="true">·</span>
              <span className="shrink-0 font-mono tabular-nums">
                {videoSource.width}×{videoSource.height}
              </span>
              <span aria-hidden="true">·</span>
              <span className="shrink-0 font-mono tabular-nums">
                {formatFileSize(videoSource.fileSizeBytes)}
              </span>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {videoSource && hasExtractedData && (
            <>
              <button
                type="button"
                onClick={onToggleEditMode}
                title="Toggle drag-to-fix joints"
                className={`inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-medium transition-colors ${
                  editMode
                    ? 'bg-[#E89A3C] text-[#121417]'
                    : 'text-[#C8CDD6] hover:bg-white/6 hover:text-[#ECEEF1]'
                }`}
              >
                <Move className="h-3.5 w-3.5" />
                <span>Edit</span>
              </button>
              <button
                type="button"
                onClick={onToggleTrails}
                title="Toggle fingertip motion trails (M)"
                className={`inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-medium transition-colors ${
                  showTrails
                    ? 'bg-[#2A2F38] text-[#E89A3C]'
                    : 'text-[#C8CDD6] hover:bg-white/6 hover:text-[#ECEEF1]'
                }`}
              >
                <Spline className="h-3.5 w-3.5" />
                <span>Trails</span>
              </button>
              <button
                type="button"
                onClick={onToggleOverlay}
                className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-medium text-[#C8CDD6] transition-colors hover:bg-white/6 hover:text-[#ECEEF1]"
              >
                {showOverlay ? (
                  <>
                    <Eye className="h-3.5 w-3.5 text-[#E89A3C]" />
                    <span>Overlay</span>
                  </>
                ) : (
                  <>
                    <EyeOff className="h-3.5 w-3.5 text-[#8E95A2]" />
                    <span>Hidden</span>
                  </>
                )}
              </button>
            </>
          )}
          {videoSource && (
            <button
              type="button"
              disabled={isExtracting}
              onClick={openPicker}
              className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-medium text-[#A2AAB8] transition-colors hover:bg-white/6 hover:text-[#ECEEF1] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Replace</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Media Area */}
      <div
        ref={stageRef}
        className={`relative flex flex-1 items-center justify-center overflow-hidden rounded-b-lg bg-[#0E1013] transition-colors ${
          isDraggingFile ? 'ring-2 ring-inset ring-[#E89A3C]' : ''
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="video/mp4,video/quicktime,.mp4,.mov"
          className="hidden"
          onChange={handleFileChange}
        />

        {videoSource ? (
          <>
            <video
              ref={videoRef}
              src={videoSource.url}
              playsInline
              muted
              preload="auto"
              onLoadedMetadata={(e) => onVideoLoadedMetadata(e.currentTarget)}
              onTimeUpdate={(e) => onVideoTimeUpdate(e.currentTarget.currentTime)}
              onEnded={onVideoEnded}
              onError={(e) => {
                const mediaError = e.currentTarget.error;
                let message =
                  'This browser could not decode the selected video file.';
                let hint =
                  'Confirm the file is a valid MP4 (H.264) or MOV. Some iPhone HEVC or ProRes .mov files are not supported by every browser.';
                if (mediaError?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
                  message =
                    'The video format or codec is not supported by this browser.';
                } else if (mediaError?.code === MediaError.MEDIA_ERR_DECODE) {
                  message = 'Decoding failed partway through loading this video.';
                  hint =
                    'Re-exporting the clip as standard H.264 MP4 usually resolves browser decode errors.';
                } else if (mediaError?.code === MediaError.MEDIA_ERR_NETWORK) {
                  message = 'A read error interrupted loading the local video file.';
                }
                onVideoError({
                  kind: 'video',
                  title: 'Video playback failed',
                  message,
                  hint,
                });
              }}
              className="h-full w-full object-contain"
            />

            {/* Exact-fit landmark canvas aligned precisely with rendered video frame */}
            <canvas
              ref={canvasRef}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerLeave={() => setHoverJoint(null)}
              style={{
                left: `${contentRect.left}px`,
                top: `${contentRect.top}px`,
                width: `${contentRect.width}px`,
                height: `${contentRect.height}px`,
              }}
              className={`absolute ${
                editMode && activeFrame && showOverlay
                  ? dragJoint
                    ? 'cursor-grabbing'
                    : hoverJoint
                      ? 'cursor-grab'
                      : 'cursor-crosshair'
                  : 'pointer-events-none'
              }`}
            />

            {/* Quiet edit mode instruction bar */}
            {editMode && hasExtractedData && (
              <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 rounded bg-[#121417]/92 px-3 py-1 text-xs font-medium text-[#E89A3C]">
                Drag any joint to fix this frame
              </div>
            )}

            {/* Compact corner readout */}
            {hasExtractedData && (
              <div className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-2 rounded bg-[#121417]/88 px-2.5 py-1 text-xs font-mono tabular-nums text-[#C8CDD6]">
                {activeFrame ? (
                  <>
                    <span>
                      {(activeFrame.left ? 1 : 0) + (activeFrame.right ? 1 : 0)}{' '}
                      {(activeFrame.left ? 1 : 0) + (activeFrame.right ? 1 : 0) === 1
                        ? 'hand'
                        : 'hands'}
                    </span>
                    <span aria-hidden="true" className="text-[#5C6370]">
                      ·
                    </span>
                    <span className="text-[#8E95A2]">
                      Frame {activeFrame.index + 1}
                    </span>
                    <span aria-hidden="true" className="text-[#5C6370]">
                      ·
                    </span>
                    <span className="text-[#8E95A2]">
                      {formatTimecode(activeFrame.timeSec)}
                    </span>
                  </>
                ) : (
                  <span className="text-[#8E95A2]">Outside extracted range</span>
                )}
              </div>
            )}

            {/* Drag replacement hint */}
            {isDraggingFile && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[#121417]/85">
                <div className="text-center">
                  <Upload className="mx-auto mb-2 h-6 w-6 text-[#E89A3C]" />
                  <p className="text-sm font-semibold text-[#ECEEF1]">
                    Drop MP4 or MOV to replace video
                  </p>
                </div>
              </div>
            )}

            {/* Video decode error overlay */}
            {videoError && (
              <div className="absolute inset-0 flex items-center justify-center bg-[#121417]/94 p-6">
                <div className="max-w-md text-center">
                  <AlertTriangle className="mx-auto mb-3 h-7 w-7 text-[#E89A3C]" />
                  <h3 className="text-base font-semibold text-[#ECEEF1]">
                    {videoError.title}
                  </h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-[#C8CDD6]">
                    {videoError.message}
                  </p>
                  {videoError.hint && (
                    <p className="mt-2 text-xs leading-relaxed text-[#8E95A2]">
                      {videoError.hint}
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={openPicker}
                    className="mt-5 inline-flex items-center gap-2 rounded-md bg-[#E89A3C] px-4 py-2 text-sm font-semibold text-[#121417] transition-opacity hover:opacity-90"
                  >
                    <Upload className="h-4 w-4" />
                    <span>Choose Another Video</span>
                  </button>
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center p-8 text-center">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-lg border border-white/10 bg-[#1A1D22] text-[#E89A3C]">
              <Film className="h-6 w-6" strokeWidth={1.6} />
            </div>
            <h3 className="text-base font-semibold tracking-tight text-[#ECEEF1]">
              Drop a Rubik&apos;s cube clip here
            </h3>
            <p className="mt-1.5 max-w-sm text-sm leading-relaxed text-[#8E95A2]">
              Upload an MP4 or MOV filmed from the solver&apos;s viewpoint. Processing runs
              entirely in your browser with no uploads.
            </p>
            <button
              type="button"
              onClick={openPicker}
              className="mt-5 inline-flex items-center gap-2 rounded-md bg-[#E89A3C] px-4 py-2 text-sm font-semibold text-[#121417] transition-opacity hover:opacity-90"
            >
              <Upload className="h-4 w-4" />
              <span>Select MP4 or MOV</span>
            </button>
            <p className="mt-3 text-xs text-[#6B7280]">
              Accepted formats: .mp4, .mov · Local playback only
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
