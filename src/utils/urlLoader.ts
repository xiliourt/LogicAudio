export type LoadErrorKind =
  | 'cors'
  | 'http'
  | 'network'
  | 'invalid_url'
  | 'not_audio'
  | 'decode'
  | 'unknown';

export interface TrackLoadError {
  kind: LoadErrorKind;
  title: string;
  message: string;
  hint?: string;
}

export interface TrackLoadState {
  status: 'idle' | 'downloading' | 'decoding' | 'ready' | 'error';
  progress: number | null; // 0..100 when Content-Length is known, null when indeterminate
  loadedBytes?: number;
  totalBytes?: number;
  pendingName?: string;
  customName?: string;
  sourceUrl?: string;
  error?: TrackLoadError;
}

export const INITIAL_TRACK_LOAD_STATE: TrackLoadState = {
  status: 'idle',
  progress: null,
};

export class AudioLoadError extends Error {
  public readonly kind: LoadErrorKind;
  public readonly title: string;
  public readonly hint?: string;

  constructor(kind: LoadErrorKind, title: string, message: string, hint?: string) {
    super(message);
    this.name = 'AudioLoadError';
    this.kind = kind;
    this.title = title;
    this.hint = hint;
  }

  toTrackLoadError(): TrackLoadError {
    return {
      kind: this.kind,
      title: this.title,
      message: this.message,
      hint: this.hint,
    };
  }
}

export interface SongUrlParams {
  song1?: string;
  song2?: string;
  name1?: string;
  name2?: string;
}

const SONG1_PARAM_KEYS = ['song1', 'track1', 'tracka', 'url1', 'a'];
const SONG2_PARAM_KEYS = ['song2', 'track2', 'trackb', 'url2', 'b'];
const NAME1_PARAM_KEYS = ['name1', 'title1', 'namea', 'titlea'];
const NAME2_PARAM_KEYS = ['name2', 'title2', 'nameb', 'titleb'];

export function getSongParamsFromUrl(search: string = window.location.search): SongUrlParams {
  const rawParams = new URLSearchParams(search);
  const lowerMap = new Map<string, string>();

  rawParams.forEach((value, key) => {
    const lowerKey = key.toLowerCase();
    const trimmed = value.trim();
    if (trimmed && !lowerMap.has(lowerKey)) {
      lowerMap.set(lowerKey, trimmed);
    }
  });

  const pickFirst = (keys: string[]): string | undefined => {
    for (const key of keys) {
      const value = lowerMap.get(key);
      if (value) return value;
    }
    return undefined;
  };

  return {
    song1: pickFirst(SONG1_PARAM_KEYS),
    song2: pickFirst(SONG2_PARAM_KEYS),
    name1: pickFirst(NAME1_PARAM_KEYS),
    name2: pickFirst(NAME2_PARAM_KEYS),
  };
}

function extractFilenameFromContentDisposition(header?: string | null): string | null {
  if (!header) return null;

  const utf8Match = header.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ''));
    } catch {
      return utf8Match[1].trim().replace(/^["']|["']$/g, '');
    }
  }

  const asciiMatch = header.match(/filename\s*=\s*"?([^";]+)"?/i);
  if (asciiMatch?.[1]) {
    return asciiMatch[1].trim();
  }

  return null;
}

export function normalizeAudioUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  // Allow relative paths and explicit schemes as-is
  if (/^(\/|\.\.?\/|[a-zA-Z][a-zA-Z0-9+.-]*:)/.test(trimmed)) {
    return trimmed;
  }

  // If it looks like a bare domain/path (e.g., "example.com/song.mp3"), default to https://
  if (/^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+(:\d+)?(\/.*)?$/.test(trimmed)) {
    return `https://${trimmed}`;
  }

  return trimmed;
}

export function extractTrackNameFromUrl(
  rawUrl: string,
  contentDisposition?: string | null
): string {
  const headerName = extractFilenameFromContentDisposition(contentDisposition);
  if (headerName) return headerName;

  try {
    const normalized = normalizeAudioUrl(rawUrl);
    const parsed = new URL(normalized, window.location.href);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const lastSegment = segments[segments.length - 1];
    if (lastSegment) {
      try {
        return decodeURIComponent(lastSegment);
      } catch {
        return lastSegment;
      }
    }
    return parsed.hostname || rawUrl;
  } catch {
    const cleaned = rawUrl.split(/[?#]/)[0];
    const parts = cleaned.split('/').filter(Boolean);
    return parts[parts.length - 1] || rawUrl;
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

export function toTrackLoadError(err: unknown): TrackLoadError {
  if (err instanceof AudioLoadError) {
    return err.toTrackLoadError();
  }
  const message = err instanceof Error ? err.message : 'An unexpected error occurred.';
  return {
    kind: 'unknown',
    title: 'Failed to load track',
    message,
    hint: 'Check the URL or load a local audio file instead.',
  };
}

function createHttpError(status: number, statusText: string, hostname: string): AudioLoadError {
  const statusLabel = `HTTP ${status}${statusText ? ` ${statusText}` : ''}`;

  if (status === 401 || status === 403) {
    return new AudioLoadError(
      'http',
      `Access denied (${statusLabel})`,
      `The server at ${hostname} refused access to this audio URL.`,
      'The link may be private, require authentication, or have expired. Try downloading it and loading locally.'
    );
  }

  if (status === 404) {
    return new AudioLoadError(
      'http',
      `Audio not found (${statusLabel})`,
      `No file was found at this URL on ${hostname}.`,
      'Double-check the URL for typos or broken paths.'
    );
  }

  if (status === 429) {
    return new AudioLoadError(
      'http',
      `Rate limited (${statusLabel})`,
      `The server at ${hostname} is temporarily limiting requests.`,
      'Wait a moment and retry, or load a local copy of the file.'
    );
  }

  return new AudioLoadError(
    'http',
    `Server error (${statusLabel})`,
    `The server at ${hostname} returned an error while fetching this audio URL.`,
    'Retry in a moment or load a local audio file instead.'
  );
}

export interface FetchAudioProgress {
  progress: number | null;
  loadedBytes: number;
  totalBytes?: number;
}

export interface FetchAudioResult {
  objectUrl: string;
  name: string;
  loadedBytes: number;
  totalBytes?: number;
}

export async function fetchAudioFromUrl(
  rawUrl: string,
  options: {
    signal?: AbortSignal;
    onProgress?: (info: FetchAudioProgress) => void;
  } = {}
): Promise<FetchAudioResult> {
  const { signal, onProgress } = options;
  const normalized = normalizeAudioUrl(rawUrl);

  if (!normalized || /\s/.test(normalized)) {
    throw new AudioLoadError(
      'invalid_url',
      'Invalid audio URL',
      'Please enter a valid http:// or https:// URL pointing directly to an audio file.'
    );
  }

  let resolvedUrl: URL;
  try {
    resolvedUrl = new URL(normalized, window.location.href);
  } catch {
    throw new AudioLoadError(
      'invalid_url',
      'Invalid audio URL',
      'Could not parse this URL. Make sure it starts with http:// or https://.'
    );
  }

  if (!['http:', 'https:', 'blob:', 'data:'].includes(resolvedUrl.protocol)) {
    throw new AudioLoadError(
      'invalid_url',
      'Unsupported URL protocol',
      `Protocol "${resolvedUrl.protocol}" is not supported.`,
      'Use an http:// or https:// audio URL.'
    );
  }

  const isSameOrigin = resolvedUrl.origin === window.location.origin;

  let response: Response;
  try {
    response = await fetch(resolvedUrl.toString(), {
      signal,
      mode: isSameOrigin ? 'same-origin' : 'cors',
    });
  } catch (err: unknown) {
    if (
      signal?.aborted ||
      (err && typeof err === 'object' && 'name' in err && (err as { name?: string }).name === 'AbortError')
    ) {
      throw err;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new AudioLoadError(
        'network',
        'No internet connection',
        'Your browser appears to be offline.',
        'Reconnect to the internet or drag & drop a local audio file onto this deck.'
      );
    }

    // Distinguish a cross-origin CORS block from a genuinely unreachable host.
    // A no-cors HEAD probe resolves to an opaque response when the host is reachable,
    // proving that the prior mode:'cors' fetch was blocked by CORS policy.
    if (!isSameOrigin && err instanceof TypeError) {
      let isCorsBlocked = false;
      try {
        const probe = await fetch(resolvedUrl.toString(), {
          method: 'HEAD',
          mode: 'no-cors',
          signal,
        });
        if (probe.type === 'opaque' || probe.ok) {
          isCorsBlocked = true;
        }
      } catch (probeErr: unknown) {
        if (
          signal?.aborted ||
          (probeErr &&
            typeof probeErr === 'object' &&
            'name' in probeErr &&
            (probeErr as { name?: string }).name === 'AbortError')
        ) {
          throw probeErr;
        }
      }

      if (isCorsBlocked) {
        throw new AudioLoadError(
          'cors',
          'Blocked by CORS policy',
          `${resolvedUrl.hostname} does not send an Access-Control-Allow-Origin header allowing this app to read its audio data.`,
          'Audio analysis (waveforms, LUFS meters, null test) requires direct audio access. Download the file and load it locally, or use a CORS-enabled URL.'
        );
      }

      throw new AudioLoadError(
        'network',
        'Could not fetch audio URL',
        `Unable to reach ${resolvedUrl.hostname}. This may be due to CORS restrictions, an invalid domain, SSL errors, or a firewall/extension blocking the request.`,
        'Verify the URL in a new tab, or download the file and drop it onto this deck.'
      );
    }

    throw new AudioLoadError(
      'network',
      'Network error',
      err instanceof Error ? err.message : 'Failed to fetch audio from URL.',
      'Check the URL and your connection, or load a local audio file instead.'
    );
  }

  if (!response.ok) {
    throw createHttpError(response.status, response.statusText, resolvedUrl.hostname);
  }

  const contentType = response.headers.get('content-type') || '';
  if (contentType.toLowerCase().includes('text/html')) {
    throw new AudioLoadError(
      'not_audio',
      'URL returned a webpage, not audio',
      `${resolvedUrl.hostname} returned an HTML page instead of an audio file.`,
      'Paste a direct link to an audio file (.mp3, .wav, .flac, .ogg, .m4a), or load a local file.'
    );
  }

  const contentLengthHeader = response.headers.get('content-length');
  const parsedLength = contentLengthHeader ? parseInt(contentLengthHeader, 10) : NaN;
  const totalBytes = Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : undefined;
  const contentDisposition = response.headers.get('content-disposition');
  const name = extractTrackNameFromUrl(resolvedUrl.toString(), contentDisposition);

  let blob: Blob;
  let loadedBytes = 0;

  if (response.body) {
    const reader = response.body.getReader();
    const chunks: BlobPart[] = [];
    let lastEmitTime = 0;

    onProgress?.({
      progress: totalBytes ? 0 : null,
      loadedBytes: 0,
      totalBytes,
    });

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loadedBytes += value.byteLength;

        const now = performance.now();
        if (now - lastEmitTime >= 40) {
          lastEmitTime = now;
          const progress = totalBytes
            ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100))
            : null;
          onProgress?.({ progress, loadedBytes, totalBytes });
        }
      }
    }

    onProgress?.({
      progress: 100,
      loadedBytes,
      totalBytes: totalBytes ?? loadedBytes,
    });

    blob = new Blob(chunks, contentType ? { type: contentType } : undefined);
  } else {
    onProgress?.({ progress: null, loadedBytes: 0, totalBytes });
    blob = await response.blob();
    loadedBytes = blob.size;
    onProgress?.({
      progress: 100,
      loadedBytes,
      totalBytes: totalBytes ?? loadedBytes,
    });
  }

  const objectUrl = URL.createObjectURL(blob);
  return {
    objectUrl,
    name,
    loadedBytes,
    totalBytes: totalBytes ?? loadedBytes,
  };
}
