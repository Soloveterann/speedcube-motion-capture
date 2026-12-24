import { useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Download,
  FolderOpen,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import {
  CUBE_MOVE_COLORS,
  CUBE_MOVE_OPTIONS,
  HAND_ROLE_STYLES,
  formatTimecode,
  type CubeMoveNotation,
  type FilterSettings,
  type HandRole,
  type MoveMarker,
  type ProcessedFrame,
  type ProcessedHand,
} from '../types/motion';

type InspectorTab = 'smoothing' | 'moves' | 'export';

interface StudioInspectorProps {
  hasVideo: boolean;
  processedFrames: ProcessedFrame[];
  activeFrame: ProcessedFrame | null;
  filterSettings: FilterSettings;
  manualFixCount: number;
  moveMarkers: MoveMarker[];
  pendingMove: { notation: CubeMoveNotation; startSec: number } | null;
  currentTimeSec: number;
  skipUnreadableFrames: boolean;
  localModelName: string | null;
  modelCached: boolean;
  modelSourceLabel: string | null;
  onFilterChange: (next: FilterSettings) => void;
  onSwapFrameHands: (frameIndex: number) => void;
  onClearFrameFixes: (frameIndex: number) => void;
  onClearAllFixes: () => void;
  onJumpToNextFlag: () => void;
  onTriggerMoveKey: (notation: CubeMoveNotation) => void;
  onCancelPendingMove: () => void;
  onDeleteMove: (id: string) => void;
  onSeek: (timeSec: number) => void;
  onToggleSkipUnreadable: (next: boolean) => void;
  onPickLocalModel: (file: File) => void;
  onClearLocalModel: () => void;
  onClearModelCache: () => void;
  onExportJson: () => void;
}

function HandAngleTable({ role, hand }: { role: HandRole; hand: ProcessedHand | null }) {
  const style = HAND_ROLE_STYLES[role];
  if (!hand) {
    return (
      <div className="rounded-md bg-[#121417] p-3 text-xs text-[#6E7684]">
        <div className="mb-1 flex items-center justify-between">
          <span className="font-semibold text-[#8E95A2]">{style.label} hand</span>
          <span>Missing</span>
        </div>
        No landmarks on this frame.
      </div>
    );
  }

  const a = hand.jointAnglesDeg;
  return (
    <div className="rounded-md bg-[#121417] p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2">
          <span
            className="inline-block h-2 w-2 rounded-sm"
            style={{ backgroundColor: style.hex }}
          />
          <span className="font-semibold text-[#ECEEF1]">{style.label} hand</span>
          <span className="font-mono text-[11px] text-[#8E95A2]">{hand.status}</span>
        </div>
        <span className="font-mono text-[11px] tabular-nums text-[#8E95A2]">
          conf {(hand.handednessScore * 100).toFixed(0)}% · travel{' '}
          {hand.approxWristTravel.cumulativeNorm.toFixed(2)} (approx)
        </span>
      </div>

      {hand.jumpWarning && (
        <p className="mb-2 font-mono text-[11px] text-[#E06C75]">
          Jump detected ({(hand.maxJumpNorm * 100).toFixed(1)}% frame width on joints{' '}
          {hand.jumpJoints.slice(0, 5).join(', ')}
          {hand.jumpJoints.length > 5 ? '…' : ''})
        </p>
      )}

      <div className="grid grid-cols-5 gap-2 font-mono text-[11px] tabular-nums">
        <div>
          <div className="text-[#6E7684]">Thumb</div>
          <div className="text-[#C8CDD6]">{a.thumb.mcp.toFixed(0)}°</div>
          <div className="text-[#8E95A2]">{a.thumb.ip.toFixed(0)}°</div>
        </div>
        <div>
          <div className="text-[#6E7684]">Index</div>
          <div className="text-[#C8CDD6]">{a.index.mcp.toFixed(0)}°</div>
          <div className="text-[#8E95A2]">
            {a.index.pip.toFixed(0)}° / {a.index.dip.toFixed(0)}°
          </div>
        </div>
        <div>
          <div className="text-[#6E7684]">Middle</div>
          <div className="text-[#C8CDD6]">{a.middle.mcp.toFixed(0)}°</div>
          <div className="text-[#8E95A2]">
            {a.middle.pip.toFixed(0)}° / {a.middle.dip.toFixed(0)}°
          </div>
        </div>
        <div>
          <div className="text-[#6E7684]">Ring</div>
          <div className="text-[#C8CDD6]">{a.ring.mcp.toFixed(0)}°</div>
          <div className="text-[#8E95A2]">
            {a.ring.pip.toFixed(0)}° / {a.ring.dip.toFixed(0)}°
          </div>
        </div>
        <div>
          <div className="text-[#6E7684]">Pinky</div>
          <div className="text-[#C8CDD6]">{a.pinky.mcp.toFixed(0)}°</div>
          <div className="text-[#8E95A2]">
            {a.pinky.pip.toFixed(0)}° / {a.pinky.dip.toFixed(0)}°
          </div>
        </div>
      </div>
    </div>
  );
}

export function StudioInspector({
  hasVideo,
  processedFrames,
  activeFrame,
  filterSettings,
  manualFixCount,
  moveMarkers,
  pendingMove,
  currentTimeSec,
  skipUnreadableFrames,
  localModelName,
  modelCached,
  modelSourceLabel,
  onFilterChange,
  onSwapFrameHands,
  onClearFrameFixes,
  onClearAllFixes,
  onJumpToNextFlag,
  onTriggerMoveKey,
  onCancelPendingMove,
  onDeleteMove,
  onSeek,
  onToggleSkipUnreadable,
  onPickLocalModel,
  onClearLocalModel,
  onClearModelCache,
  onExportJson,
}: StudioInspectorProps) {
  const [tab, setTab] = useState<InspectorTab>('smoothing');
  const modelInputRef = useRef<HTMLInputElement | null>(null);

  const hasData = processedFrames.length > 0;
  const stats = processedFrames.reduce(
    (acc, f) => {
      if (f.hasMissingHand) acc.missing++;
      if (f.hasJumpWarning) acc.jumps++;
      if (f.hasInterpolated) acc.interp++;
      if (f.hasManualEdit) acc.manual++;
      return acc;
    },
    { missing: 0, jumps: 0, interp: 0, manual: 0 }
  );

  return (
    <section
      id="studio-inspector"
      aria-label="Smoothing, move markers, and export inspector"
      className="rounded-lg border border-white/8 bg-[#1A1D22]"
    >
      {/* Clean segmented tab header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/8 px-4 py-2">
        <div className="flex items-center gap-1 rounded-md bg-[#121417] p-0.5">
          {(
            [
              { id: 'smoothing', label: 'Smoothing & Flags' },
              { id: 'moves', label: `Move Markers${moveMarkers.length ? ` (${moveMarkers.length})` : ''}` },
              { id: 'export', label: 'Model & Export' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`h-8 whitespace-nowrap rounded px-3 text-xs font-medium transition-colors ${
                tab === item.id
                  ? 'bg-[#2A2F38] text-[#ECEEF1]'
                  : 'text-[#8E95A2] hover:text-[#ECEEF1]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <span className="hidden text-xs text-[#6E7684] lg:inline">
          Shortcuts: Space play · ←/→ frame · I/O trim · 1–4 mark R/U/R&apos;/U&apos; · M trails
        </span>
      </div>

      <div className="p-4">
        {tab === 'smoothing' && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Left: Filter & anomaly threshold sliders */}
            <div className="space-y-4 lg:col-span-5">
              <div className="flex items-center justify-between">
                <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-[#ECEEF1]">
                  <input
                    type="checkbox"
                    checked={filterSettings.smoothingEnabled}
                    onChange={(e) =>
                      onFilterChange({
                        ...filterSettings,
                        smoothingEnabled: e.target.checked,
                      })
                    }
                    className="h-4 w-4 accent-[#E89A3C]"
                  />
                  <span>1€ Adaptive smoothing</span>
                </label>
                <span className="text-xs text-[#8E95A2]">Preserves fast flicks</span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block text-xs text-[#A2AAB8]">
                  <div className="mb-1 flex justify-between font-mono tabular-nums">
                    <span>Min Cutoff (Hz)</span>
                    <span className="text-[#ECEEF1]">
                      {filterSettings.minCutoff.toFixed(1)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.2}
                    max={5.0}
                    step={0.1}
                    disabled={!filterSettings.smoothingEnabled}
                    value={filterSettings.minCutoff}
                    onChange={(e) =>
                      onFilterChange({
                        ...filterSettings,
                        minCutoff: Number.parseFloat(e.target.value),
                      })
                    }
                    className="w-full accent-[#E89A3C] disabled:opacity-40"
                  />
                  <span className="text-[11px] text-[#6E7684]">
                    Lower = steadier at rest
                  </span>
                </label>

                <label className="block text-xs text-[#A2AAB8]">
                  <div className="mb-1 flex justify-between font-mono tabular-nums">
                    <span>Speed Beta</span>
                    <span className="text-[#ECEEF1]">
                      {filterSettings.beta.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={2.0}
                    step={0.05}
                    disabled={!filterSettings.smoothingEnabled}
                    value={filterSettings.beta}
                    onChange={(e) =>
                      onFilterChange({
                        ...filterSettings,
                        beta: Number.parseFloat(e.target.value),
                      })
                    }
                    className="w-full accent-[#E89A3C] disabled:opacity-40"
                  />
                  <span className="text-[11px] text-[#6E7684]">
                    Higher = sharper flick response
                  </span>
                </label>
              </div>

              <label className="block text-xs text-[#A2AAB8]">
                <div className="mb-1 flex justify-between font-mono tabular-nums">
                  <span>Joint jump warning threshold</span>
                  <span className="text-[#ECEEF1]">
                    {(filterSettings.jumpThreshold * 100).toFixed(0)}% screen
                  </span>
                </div>
                <input
                  type="range"
                  min={0.03}
                  max={0.25}
                  step={0.01}
                  value={filterSettings.jumpThreshold}
                  onChange={(e) =>
                    onFilterChange({
                      ...filterSettings,
                      jumpThreshold: Number.parseFloat(e.target.value),
                    })
                  }
                  className="w-full accent-[#E06C75]"
                />
              </label>

              <div className="flex flex-wrap gap-x-5 gap-y-2 pt-1 text-xs text-[#C8CDD6]">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={filterSettings.interpolateBetweenFixes}
                    onChange={(e) =>
                      onFilterChange({
                        ...filterSettings,
                        interpolateBetweenFixes: e.target.checked,
                      })
                    }
                    className="h-3.5 w-3.5 accent-[#E89A3C]"
                  />
                  <span>Interpolate between manual fixes</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={filterSettings.fillMissingGaps}
                    onChange={(e) =>
                      onFilterChange({
                        ...filterSettings,
                        fillMissingGaps: e.target.checked,
                      })
                    }
                    className="h-3.5 w-3.5 accent-[#56B6C2]"
                  />
                  <span>Fill missing gaps (marked interpolated)</span>
                </label>
              </div>
            </div>

            {/* Right: Frame actions & live joint bend angles */}
            <div className="space-y-3 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#A2AAB8]">
                  Active frame joint flexion angles (0° straight · 90° bent)
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!hasData}
                    onClick={onJumpToNextFlag}
                    className="h-7 rounded-md border border-white/10 bg-[#22262D] px-2.5 text-xs font-medium text-[#C8CDD6] transition-colors hover:bg-[#2A2F38] hover:text-[#ECEEF1] disabled:opacity-40"
                  >
                    Next Flag
                  </button>
                  <button
                    type="button"
                    disabled={!activeFrame}
                    onClick={() => activeFrame && onSwapFrameHands(activeFrame.index)}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-white/10 bg-[#22262D] px-2.5 text-xs font-medium text-[#C8CDD6] transition-colors hover:bg-[#2A2F38] hover:text-[#ECEEF1] disabled:opacity-40"
                  >
                    <ArrowLeftRight className="h-3.5 w-3.5" />
                    <span>Swap L/R</span>
                  </button>
                  {activeFrame?.hasManualEdit && (
                    <button
                      type="button"
                      onClick={() => onClearFrameFixes(activeFrame.index)}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-white/10 bg-[#22262D] px-2.5 text-xs font-medium text-[#C8CDD6] transition-colors hover:bg-[#2A2F38] disabled:opacity-40"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Revert Fix</span>
                    </button>
                  )}
                  {manualFixCount > 0 && (
                    <button
                      type="button"
                      onClick={onClearAllFixes}
                      className="h-7 rounded-md px-2 text-xs text-[#E06C75] transition-colors hover:bg-white/6"
                    >
                      Clear All Fixes ({manualFixCount})
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <HandAngleTable role="Left" hand={activeFrame?.left ?? null} />
                <HandAngleTable role="Right" hand={activeFrame?.right ?? null} />
              </div>
            </div>
          </div>
        )}

        {tab === 'moves' && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="space-y-3 lg:col-span-5">
              <p className="text-xs leading-relaxed text-[#A2AAB8]">
                Click a move notation (or press keys <span className="font-mono text-[#ECEEF1]">1–4</span>) at the
                start of a flick, scrub to the end, and click again to close the span.
              </p>

              <div className="grid grid-cols-4 gap-2">
                {CUBE_MOVE_OPTIONS.map((notation, idx) => {
                  const isPending = pendingMove?.notation === notation;
                  const color = CUBE_MOVE_COLORS[notation];
                  return (
                    <button
                      key={notation}
                      type="button"
                      disabled={!hasVideo}
                      onClick={() => onTriggerMoveKey(notation)}
                      style={{
                        borderColor: isPending ? color : 'rgba(255,255,255,0.1)',
                        backgroundColor: isPending ? `${color}28` : '#121417',
                      }}
                      className="flex h-14 flex-col items-center justify-center rounded-md border font-mono transition-colors hover:brightness-110 disabled:opacity-40"
                    >
                      <span className="text-base font-semibold" style={{ color }}>
                        {notation}
                      </span>
                      <span className="text-[10px] text-[#8E95A2]">
                        {isPending ? 'End here' : `Key ${idx + 1}`}
                      </span>
                    </button>
                  );
                })}
              </div>

              {pendingMove && (
                <div className="flex items-center justify-between rounded-md bg-[#121417] px-3 py-2 text-xs">
                  <span className="text-[#C8CDD6]">
                    Marking{' '}
                    <span className="font-mono font-semibold text-[#E89A3C]">
                      {pendingMove.notation}
                    </span>{' '}
                    from <span className="font-mono tabular-nums">{formatTimecode(pendingMove.startSec)}</span>{' '}
                    → <span className="font-mono tabular-nums">{formatTimecode(currentTimeSec)}</span>
                  </span>
                  <button
                    type="button"
                    onClick={onCancelPendingMove}
                    className="text-[#8E95A2] hover:text-[#ECEEF1]"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>

            <div className="lg:col-span-7">
              {moveMarkers.length === 0 ? (
                <div className="flex h-full min-h-[100px] items-center justify-center rounded-md bg-[#121417] px-4 text-xs text-[#6E7684]">
                  No move markers tagged yet.
                </div>
              ) : (
                <div className="max-h-48 overflow-y-auto rounded-md bg-[#121417]">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-white/8 text-[11px] text-[#6E7684]">
                      <tr>
                        <th className="px-3 py-2 font-medium">Move</th>
                        <th className="px-3 py-2 font-medium">Start</th>
                        <th className="px-3 py-2 font-medium">End</th>
                        <th className="px-3 py-2 font-medium">Duration</th>
                        <th className="px-3 py-2 text-right font-medium">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/6 font-mono tabular-nums">
                      {[...moveMarkers]
                        .sort((a, b) => a.startSec - b.startSec)
                        .map((m) => (
                          <tr key={m.id} className="hover:bg-white/[0.03]">
                            <td
                              className="px-3 py-2 font-semibold"
                              style={{ color: CUBE_MOVE_COLORS[m.notation] }}
                            >
                              {m.notation}
                            </td>
                            <td className="px-3 py-2 text-[#C8CDD6]">
                              {formatTimecode(m.startSec)}
                            </td>
                            <td className="px-3 py-2 text-[#C8CDD6]">
                              {formatTimecode(m.endSec)}
                            </td>
                            <td className="px-3 py-2 text-[#8E95A2]">
                              {((m.endSec - m.startSec) * 1000).toFixed(0)} ms
                            </td>
                            <td className="px-3 py-2 text-right">
                              <button
                                type="button"
                                onClick={() => onSeek(m.startSec)}
                                className="mr-3 font-sans text-xs text-[#C8CDD6] hover:text-[#ECEEF1]"
                              >
                                Jump
                              </button>
                              <button
                                type="button"
                                aria-label={`Delete ${m.notation} marker`}
                                onClick={() => onDeleteMove(m.id)}
                                className="inline-flex align-middle text-[#8E95A2] hover:text-[#E06C75]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'export' && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Offline model & resilient decoder settings */}
            <div className="space-y-3 lg:col-span-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-medium text-[#ECEEF1]">
                    MediaPipe Model &amp; Decoder
                  </h3>
                  <p className="mt-0.5 text-xs text-[#8E95A2]">
                    {localModelName
                      ? `Using local file: ${localModelName}`
                      : modelSourceLabel
                        ? `Active source: ${modelSourceLabel}`
                        : modelCached
                          ? 'Model cached in browser storage for instant offline reuse.'
                          : 'Loads from CDN on first extraction and caches locally.'}
                  </p>
                </div>
                <input
                  ref={modelInputRef}
                  type="file"
                  accept=".task"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) onPickLocalModel(f);
                    e.target.value = '';
                  }}
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => modelInputRef.current?.click()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/10 bg-[#22262D] px-3 text-xs font-medium text-[#ECEEF1] hover:bg-[#2A2F38]"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-[#E89A3C]" />
                  <span>Load local .task model</span>
                </button>
                {localModelName && (
                  <button
                    type="button"
                    onClick={onClearLocalModel}
                    className="h-8 rounded-md px-2.5 text-xs text-[#8E95A2] hover:bg-white/6 hover:text-[#ECEEF1]"
                  >
                    Use CDN instead
                  </button>
                )}
                {modelCached && !localModelName && (
                  <button
                    type="button"
                    onClick={onClearModelCache}
                    className="h-8 rounded-md px-2.5 text-xs text-[#8E95A2] hover:bg-white/6 hover:text-[#ECEEF1]"
                  >
                    Clear browser cache
                  </button>
                )}
              </div>

              <label className="flex cursor-pointer items-start gap-2 pt-2 text-xs text-[#C8CDD6]">
                <input
                  type="checkbox"
                  checked={skipUnreadableFrames}
                  onChange={(e) => onToggleSkipUnreadable(e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 accent-[#E89A3C]"
                />
                <span>
                  Skip unreadable frames during extraction (records corrupt keyframes as
                  flagged missing frames instead of aborting).
                </span>
              </label>
            </div>

            {/* JSON Export Summary & Action */}
            <div className="flex flex-col justify-between gap-4 rounded-md bg-[#121417] p-4 lg:col-span-6">
              <div>
                <h3 className="text-sm font-medium text-[#ECEEF1]">JSON Motion Export</h3>
                <p className="mt-1 text-xs leading-relaxed text-[#8E95A2]">
                  Includes timestamps, normalized 2D screen points, hand-centered 3D points,
                  approximate screen-derived wrist travel, finger joint flexion angles (°),
                  cube move markers, and confidence/anomaly/interpolation flags.
                </p>
                {hasData && (
                  <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] tabular-nums text-[#C8CDD6]">
                    <span>{processedFrames.length} frames</span>
                    <span className="text-[#8E95A2]">{stats.missing} missing</span>
                    <span className="text-[#E06C75]">{stats.jumps} jumps</span>
                    <span className="text-[#56B6C2]">{stats.interp} interpolated</span>
                    <span className="text-[#ECEEF1]">{stats.manual} fixed</span>
                    <span className="text-[#E89A3C]">{moveMarkers.length} moves</span>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end">
                <button
                  type="button"
                  disabled={!hasData}
                  onClick={onExportJson}
                  className="inline-flex h-9 items-center gap-2 rounded-md bg-[#E89A3C] px-4 text-sm font-semibold text-[#121417] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <Download className="h-4 w-4" />
                  <span>Download JSON</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
