import React, { useEffect, useRef, useState } from 'react';
import WaveSurfer from 'wavesurfer.js';
import {
  Upload,
  Loader2,
  Link2,
  X,
  ArrowRight,
} from 'lucide-react';
import { TrackData, TrackId, WaveSurferInstance } from '../types';
import { COLOR_WAVE_PROGRESS } from '../constants';
import { TrackLoadError, TrackLoadState, formatBytes } from '../utils/urlLoader';
import clsx from 'clsx';

interface TrackDeckProps {
  id: TrackId;
  track: TrackData | null;
  color: string;
  height?: number | 'auto';
  readOnly?: boolean;
  className?: string;
  loadState?: TrackLoadState;
  onUpload?: (file: File) => void;
  onLoadUrl?: (url: string) => void;
  onReady: (id: TrackId, ws: WaveSurferInstance) => void;
  onError?: (id: TrackId, error: TrackLoadError) => void;
  onTimeUpdate?: (time: number) => void;
}

const AUDIO_FILE_REGEX = /\.(mp3|wav|ogg|flac|m4a|aac|opus|webm|aiff?)$/i;

export const TrackDeck: React.FC<TrackDeckProps> = ({
  id,
  track,
  color,
  height = 'auto',
  readOnly = false,
  className,
  loadState,
  onUpload,
  onLoadUrl,
  onReady,
  onError,
  onTimeUpdate,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);

  const [isDragOver, setIsDragOver] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [isReplaceUrlOpen, setIsReplaceUrlOpen] = useState(false);

  // Keep callbacks fresh without re-initializing WaveSurfer
  const onReadyRef = useRef(onReady);
  const onTimeUpdateRef = useRef(onTimeUpdate);
  const onErrorRef = useRef(onError);
  onReadyRef.current = onReady;
  onTimeUpdateRef.current = onTimeUpdate;
  onErrorRef.current = onError;

  // Sync error sourceUrl into input so user can quickly edit & resubmit
  useEffect(() => {
    if (loadState?.status === 'error' && loadState.sourceUrl) {
      setUrlInput(loadState.sourceUrl);
    }
  }, [loadState?.status, loadState?.sourceUrl]);

  // Focus inline replace URL bar when opened
  useEffect(() => {
    if (isReplaceUrlOpen) {
      urlInputRef.current?.focus();
    }
  }, [isReplaceUrlOpen]);

  // Initialize WaveSurfer
  useEffect(() => {
    if (!containerRef.current) return;

    const initialHeight =
      typeof height === 'number' ? height : containerRef.current.clientHeight || 128;

    const ws = WaveSurfer.create({
      container: containerRef.current,
      waveColor: `${color}40`,
      progressColor: color,
      cursorColor: COLOR_WAVE_PROGRESS,
      height: initialHeight,
      barWidth: 2,
      barGap: 3,
      barRadius: 3,
      normalize: true,
      minPxPerSec: 50,
      interact: false, // Always disable click-to-seek on wave, use Ruler
      cursorWidth: 1,
      autoScroll: true,
      hideScrollbar: true,
      sampleRate: 22050, // Preserve snare/hi-hat transients up to 11 kHz for accurate BPM & metering
    });

    // Start silent so crossfade/auto-gain logic in App.tsx controls volume without blips
    ws.setVolume(0);

    wsRef.current = ws;

    ws.on('ready', () => {
      setIsLoading(false);
      onReadyRef.current(id, ws as unknown as WaveSurferInstance);
    });

    ws.on('timeupdate', (currentTime) => {
      onTimeUpdateRef.current?.(currentTime);
    });

    return () => {
      ws.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [color, id, readOnly]);

  // Handle Dynamic Resize
  useEffect(() => {
    if (!containerRef.current || !wsRef.current) return;

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const newHeight = Math.floor(entry.contentRect.height);
        if (newHeight > 0) {
          wsRef.current?.setOptions({ height: newHeight });
        }
      }
    });

    observer.observe(containerRef.current);

    return () => observer.disconnect();
  }, []);

  // Load Track
  useEffect(() => {
    if (!track || !wsRef.current) return;
    let cancelled = false;
    setIsLoading(true);
    wsRef.current.load(track.url).catch((err: unknown) => {
      if (cancelled) return;
      if (
        err &&
        typeof err === 'object' &&
        'name' in err &&
        (err as { name?: string }).name === 'AbortError'
      ) {
        return;
      }
      setIsLoading(false);
      onErrorRef.current?.(id, {
        kind: 'decode',
        title: 'Could not decode audio',
        message:
          err instanceof Error
            ? err.message
            : 'The file could not be decoded as a supported audio format.',
        hint: 'Make sure the URL points directly to a valid audio file (MP3, WAV, FLAC, OGG, M4A) or load a local file.',
      });
    });

    return () => {
      cancelled = true;
    };
  }, [track, id]);

  // Drag & Drop
  const handleDragOver = (e: React.DragEvent) => {
    if (readOnly) return;
    e.preventDefault();
    setIsDragOver(true);
  };

  const handleDragLeave = () => {
    if (readOnly) return;
    setIsDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    if (readOnly) return;
    e.preventDefault();
    setIsDragOver(false);
    const file = e.dataTransfer.files[0];
    if (file && (file.type.startsWith('audio/') || AUDIO_FILE_REGEX.test(file.name)) && onUpload) {
      setIsReplaceUrlOpen(false);
      onUpload(file);
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0] && onUpload) {
      setIsReplaceUrlOpen(false);
      onUpload(e.target.files[0]);
      e.target.value = '';
    }
  };

  const handleUrlSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed || !onLoadUrl) return;
    setIsReplaceUrlOpen(false);
    onLoadUrl(trimmed);
  };

  const isDownloading = loadState?.status === 'downloading';
  const isUrlDecoding = loadState?.status === 'decoding' && Boolean(loadState.sourceUrl);
  const showUrlLoadingBar = !readOnly && (isDownloading || isUrlDecoding);
  const showEmptyPrompt = !readOnly && !track && !isDownloading && !isUrlDecoding;
  const displayName = track?.name || loadState?.pendingName || 'No Track Loaded';

  const progressPercent = isUrlDecoding
    ? 100
    : loadState?.progress !== undefined && loadState?.progress !== null
      ? loadState.progress
      : null;

  const byteSummary =
    loadState?.loadedBytes !== undefined && loadState.loadedBytes > 0
      ? loadState.totalBytes
        ? `${formatBytes(loadState.loadedBytes)} / ${formatBytes(loadState.totalBytes)}`
        : formatBytes(loadState.loadedBytes)
      : null;

  return (
    <div
      className={clsx(
        'w-full h-full flex flex-col relative group transition-colors duration-300',
        !readOnly && isDragOver ? 'bg-slate-800/50' : 'bg-transparent',
        className
      )}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Track Info Overlay - Only for main decks */}
      {!readOnly && (
        <div className="absolute top-4 left-4 z-10 pointer-events-none max-w-[55%]">
          <div className="flex items-center gap-3">
            <div
              className="w-8 h-8 rounded flex items-center justify-center text-slate-950 font-bold shrink-0"
              style={{ backgroundColor: color }}
            >
              {id}
            </div>
            <div className="min-w-0">
              <h3
                className={clsx(
                  'font-medium shadow-black drop-shadow-md truncate',
                  track || loadState?.pendingName ? 'text-white' : 'text-slate-500'
                )}
                title={displayName}
              >
                {displayName}
              </h3>
              {isDownloading && (
                <span className="text-xs font-mono" style={{ color }}>
                  {progressPercent !== null
                    ? `Loading from URL... ${progressPercent}%`
                    : 'Loading from URL...'}
                </span>
              )}
              {!isDownloading && (isLoading || isUrlDecoding) && (
                <span className="text-xs text-cyan-400 animate-pulse">Decoding Audio...</span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* URL Loading Progress Overlay */}
      {showUrlLoadingBar && (
        <div className="absolute inset-0 flex items-center justify-center z-20 pointer-events-none px-6">
          <div className="w-full max-w-md bg-slate-950/90 backdrop-blur-sm border border-slate-800 rounded-xl p-4 shadow-2xl flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 text-slate-200 font-medium min-w-0">
                <Loader2 size={14} className="animate-spin shrink-0" style={{ color }} />
                <span className="truncate">
                  {isUrlDecoding ? 'Decoding waveform...' : 'Downloading track...'}
                </span>
              </div>
              <div className="flex items-center gap-2 font-mono text-slate-400 shrink-0">
                {byteSummary && <span className="text-[11px] text-slate-500">{byteSummary}</span>}
                {progressPercent !== null && (
                  <span className="font-semibold" style={{ color }}>
                    {progressPercent}%
                  </span>
                )}
              </div>
            </div>

            {/* Progress Bar Track */}
            <div
              className="h-2 w-full bg-slate-800 rounded-full overflow-hidden border border-slate-700/60 relative"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPercent ?? undefined}
              aria-label={`Loading Track ${id}`}
            >
              {progressPercent !== null ? (
                <div
                  className={clsx(
                    'h-full rounded-full transition-all duration-150 ease-out',
                    isUrlDecoding && 'animate-pulse'
                  )}
                  style={{
                    width: `${progressPercent}%`,
                    backgroundColor: color,
                    boxShadow: `0 0 12px ${color}80`,
                  }}
                />
              ) : (
                <div
                  className="h-full w-1/3 rounded-full animate-indeterminate-progress"
                  style={{
                    backgroundColor: color,
                    boxShadow: `0 0 12px ${color}80`,
                  }}
                />
              )}
            </div>

            {onUpload && (
              <div className="flex items-center justify-between text-[11px] text-slate-500">
                <span>Drag a local file here to replace</span>
                <label className="pointer-events-auto cursor-pointer text-slate-300 hover:text-white underline underline-offset-2 transition-colors">
                  Choose local file
                  <input type="file" accept="audio/*" className="hidden" onChange={handleFileSelect} />
                </label>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Upload & URL Prompt (Visible if no track and not loading and not readOnly) */}
      {showEmptyPrompt && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 z-10 px-6">
          <label className="cursor-pointer flex flex-col items-center gap-2.5 text-slate-500 hover:text-slate-300 transition-colors group/upload">
            <div className="p-3 rounded-full border-2 border-dashed border-slate-700 group-hover/upload:border-slate-500 transition-colors">
              <Upload size={26} />
            </div>
            <span className="text-sm font-medium">Drag audio here or click to upload</span>
            <input type="file" accept="audio/*" className="hidden" onChange={handleFileSelect} />
          </label>

          {onLoadUrl && (
            <form
              onSubmit={handleUrlSubmit}
              className="w-full max-w-md flex items-center gap-2"
            >
              <div className="flex-1 flex items-center gap-2 bg-slate-900/90 border border-slate-800 focus-within:border-slate-600 rounded-lg px-3 py-1.5 transition-colors">
                <Link2 size={14} className="text-slate-500 shrink-0" />
                <input
                  type="text"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="Or paste an audio URL..."
                  aria-label={`Enter audio URL for Track ${id}`}
                  className="w-full bg-transparent text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={!urlInput.trim()}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:hover:bg-slate-800 text-slate-100 text-xs font-medium border border-slate-700 flex items-center gap-1 transition-colors shrink-0"
              >
                <span>Load</span>
                <ArrowRight size={12} />
              </button>
            </form>
          )}
        </div>
      )}

      {/* Change Track Controls (Visible on hover or while URL bar is open) */}
      {!readOnly && track && !showUrlLoadingBar && (
        <div
          className={clsx(
            'absolute top-4 right-4 z-20 flex items-center gap-2 transition-opacity',
            isReplaceUrlOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
          )}
        >
          {onLoadUrl && isReplaceUrlOpen ? (
            <form
              onSubmit={handleUrlSubmit}
              className="flex items-center gap-1.5 bg-slate-900/95 backdrop-blur-sm p-1 rounded-lg border border-slate-700 shadow-xl"
            >
              <div className="flex items-center gap-1.5 pl-2 pr-1">
                <Link2 size={13} className="text-slate-400 shrink-0" />
                <input
                  ref={urlInputRef}
                  type="text"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setIsReplaceUrlOpen(false);
                  }}
                  placeholder="https://example.com/audio.mp3"
                  aria-label={`Replace Track ${id} with URL`}
                  className="w-56 sm:w-64 bg-transparent text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={!urlInput.trim()}
                className="px-2.5 py-1 rounded bg-slate-700 hover:bg-slate-600 disabled:opacity-40 text-white text-xs font-medium transition-colors"
              >
                Load
              </button>
              <button
                type="button"
                onClick={() => setIsReplaceUrlOpen(false)}
                className="p-1 text-slate-400 hover:text-white rounded transition-colors"
                aria-label="Cancel URL entry"
              >
                <X size={14} />
              </button>
            </form>
          ) : (
            <>
              {onLoadUrl && (
                <button
                  type="button"
                  onClick={() => {
                    setUrlInput(loadState?.sourceUrl || '');
                    setIsReplaceUrlOpen(true);
                  }}
                  className="bg-slate-800 hover:bg-slate-700 text-white p-2 rounded-md flex items-center gap-1.5 text-xs shadow-lg border border-slate-700 transition-colors"
                >
                  <Link2 size={14} />
                  <span>URL</span>
                </button>
              )}
              {onUpload && (
                <label className="cursor-pointer bg-slate-800 hover:bg-slate-700 text-white p-2 rounded-md flex items-center gap-2 text-xs shadow-lg border border-slate-700 transition-colors">
                  <Upload size={14} />
                  <span>Replace</span>
                  <input type="file" accept="audio/*" className="hidden" onChange={handleFileSelect} />
                </label>
              )}
            </>
          )}
        </div>
      )}

      {/* WaveSurfer Container */}
      <div ref={containerRef} className="w-full h-full flex items-center" />
    </div>
  );
};
