import React, { useEffect, useState } from 'react';
import {
  X,
  ShieldAlert,
  AlertCircle,
  Link2,
  RotateCcw,
  Upload,
} from 'lucide-react';
import clsx from 'clsx';
import { TrackId } from '../types';
import { TrackLoadState } from '../utils/urlLoader';

export interface TrackErrorEntry {
  id: TrackId;
  color: string;
  loadState: TrackLoadState;
  onDismiss: () => void;
  onRetry?: () => void;
  onLoadUrl: (url: string) => void;
  onUpload: (file: File) => void;
}

interface TrackErrorModalProps {
  errors: TrackErrorEntry[];
  onDismissAll: () => void;
}

const ErrorCard: React.FC<{ entry: TrackErrorEntry }> = ({ entry }) => {
  const { id, color, loadState, onDismiss, onRetry, onLoadUrl, onUpload } = entry;
  const [urlInput, setUrlInput] = useState(loadState.sourceUrl || '');

  useEffect(() => {
    setUrlInput(loadState.sourceUrl || '');
  }, [loadState.sourceUrl]);

  const isCors = loadState.error?.kind === 'cors';

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    onLoadUrl(trimmed);
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      onUpload(e.target.files[0]);
      e.target.value = '';
    }
  };

  return (
    <div
      className={clsx(
        'w-full bg-slate-950 rounded-2xl shadow-2xl border overflow-hidden ring-1 ring-white/10',
        isCors ? 'border-amber-500/50' : 'border-rose-500/45'
      )}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Header */}
      <div
        className={clsx(
          'flex items-center justify-between gap-3 px-5 py-3.5 border-b',
          isCors
            ? 'bg-amber-950/30 border-amber-500/20'
            : 'bg-rose-950/30 border-rose-500/20'
        )}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div
            className="w-7 h-7 rounded flex items-center justify-center text-slate-950 font-bold text-sm shrink-0"
            style={{ backgroundColor: color }}
          >
            {id}
          </div>
          {isCors ? (
            <ShieldAlert size={18} className="text-amber-400 shrink-0" />
          ) : (
            <AlertCircle size={18} className="text-rose-400 shrink-0" />
          )}
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <h3
              className={clsx(
                'text-sm font-bold truncate',
                isCors ? 'text-amber-300' : 'text-rose-300'
              )}
            >
              {loadState.error?.title || 'Could not load track'}
            </h3>
            {isCors && (
              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-amber-500/15 text-amber-300 border border-amber-500/30">
                CORS
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={onDismiss}
          aria-label={`Close Track ${id} error`}
          className="p-1.5 rounded-full text-slate-400 hover:text-white hover:bg-slate-800 transition-colors shrink-0"
        >
          <X size={18} />
        </button>
      </div>

      {/* Body */}
      <div className="p-5 space-y-4">
        <div className="space-y-1.5">
          {loadState.error?.message && (
            <p className="text-sm text-slate-200 leading-relaxed break-words">
              {loadState.error.message}
            </p>
          )}
          {loadState.error?.hint && (
            <p className="text-xs text-slate-400 leading-relaxed">
              {loadState.error.hint}
            </p>
          )}
        </div>

        {/* Try another URL */}
        <form onSubmit={handleSubmit} className="flex items-center gap-2">
          <div className="flex-1 flex items-center gap-2 bg-slate-900 border border-slate-700 focus-within:border-slate-500 rounded-lg px-3 py-2">
            <Link2 size={14} className="text-slate-500 shrink-0" />
            <input
              type="text"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="Try another audio URL..."
              aria-label={`Audio URL for Track ${id}`}
              className="w-full bg-transparent text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={!urlInput.trim()}
            className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-white text-xs font-medium border border-slate-700 transition-colors shrink-0"
          >
            Load
          </button>
        </form>

        {/* Actions */}
        <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            {onRetry && loadState.sourceUrl && (
              <button
                type="button"
                onClick={onRetry}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center gap-1.5 border border-slate-700 transition-colors"
              >
                <RotateCcw size={13} />
                Retry URL
              </button>
            )}
            <label className="cursor-pointer px-3 py-1.5 rounded-lg bg-white hover:bg-slate-200 text-slate-950 text-xs font-bold flex items-center gap-1.5 transition-colors">
              <Upload size={13} />
              Load local file
              <input type="file" accept="audio/*" className="hidden" onChange={handleFileSelect} />
            </label>
          </div>

          <button
            type="button"
            onClick={onDismiss}
            className="px-3 py-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 text-xs font-medium transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};

export const TrackErrorModal: React.FC<TrackErrorModalProps> = ({ errors, onDismissAll }) => {
  useEffect(() => {
    if (errors.length === 0) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismissAll();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [errors.length, onDismissAll]);

  if (errors.length === 0) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      onClick={onDismissAll}
    >
      <div className="w-full max-w-lg max-h-[85vh] overflow-y-auto flex flex-col gap-3">
        {errors.map((entry) => (
          <ErrorCard key={entry.id} entry={entry} />
        ))}
      </div>
    </div>
  );
};
