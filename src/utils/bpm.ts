import type { BpmPoint } from '../types';

const TARGET_ENVELOPE_RATE = 172.265625; // 44100 / 256
const NUM_MEL_BANDS = 32;
const MIN_BPM = 60;
const MAX_BPM = 195;
const BPM_GRID_STEP = 0.5;
const NUM_BPM_BINS = Math.round((MAX_BPM - MIN_BPM) / BPM_GRID_STEP) + 1;
const PREFERRED_BPM = 110;
const PRIOR_SIGMA_OCTAVES = 0.75;

interface MelBandWeights {
  startBin: number;
  weights: Float32Array;
  bandWeight: number;
}

/**
 * In-place iterative radix-2 Cooley-Tukey FFT.
 * `re` and `im` must have identical power-of-2 lengths.
 */
function fftInPlace(re: Float32Array, im: Float32Array, inverse: boolean): void {
  const n = re.length;

  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;

    if (i < j) {
      const tmpRe = re[i];
      re[i] = re[j];
      re[j] = tmpRe;

      const tmpIm = im[i];
      im[i] = im[j];
      im[j] = tmpIm;
    }
  }

  const sign = inverse ? 1 : -1;

  for (let len = 2; len <= n; len <<= 1) {
    const halfLen = len >> 1;
    const angle = (sign * 2 * Math.PI) / len;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);

    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;

      for (let j = 0; j < halfLen; j++) {
        const uIdx = i + j;
        const vIdx = uIdx + halfLen;

        const vRe = re[vIdx] * wRe - im[vIdx] * wIm;
        const vIm = re[vIdx] * wIm + im[vIdx] * wRe;

        re[vIdx] = re[uIdx] - vRe;
        im[vIdx] = im[uIdx] - vIm;
        re[uIdx] += vRe;
        im[uIdx] += vIm;

        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }

  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

function hzToMel(hz: number): number {
  return 2595 * Math.log10(1 + hz / 700);
}

function melToHz(mel: number): number {
  return 700 * (Math.pow(10, mel / 2595) - 1);
}

function buildMelFilterbank(
  fftSize: number,
  sampleRate: number,
  numBands: number,
  minHz: number = 30,
  maxHz: number = 11025
): MelBandWeights[] {
  const nyquist = sampleRate / 2;
  const clampedMaxHz = Math.min(maxHz, nyquist);
  const minMel = hzToMel(minHz);
  const maxMel = hzToMel(clampedMaxHz);
  const numBins = fftSize >> 1;

  const binCenters = new Float32Array(numBands + 2);
  for (let i = 0; i < numBands + 2; i++) {
    const mel = minMel + ((maxMel - minMel) * i) / (numBands + 1);
    const hz = melToHz(mel);
    binCenters[i] = (hz / sampleRate) * fftSize;
  }

  const bands: MelBandWeights[] = [];
  for (let b = 0; b < numBands; b++) {
    const left = binCenters[b];
    const center = binCenters[b + 1];
    const right = binCenters[b + 2];

    const startBin = Math.max(1, Math.floor(left));
    const endBin = Math.min(numBins - 1, Math.ceil(right));
    const len = Math.max(1, endBin - startBin + 1);
    const weights = new Float32Array(len);

    let sum = 0;
    for (let k = startBin; k <= endBin; k++) {
      let w = 0;
      if (k >= left && k <= center && center > left) {
        w = (k - left) / (center - left);
      } else if (k > center && k <= right && right > center) {
        w = (right - k) / (right - center);
      }
      weights[k - startBin] = w;
      sum += w;
    }

    if (sum === 0) {
      const nearest = Math.max(startBin, Math.min(endBin, Math.round(center)));
      weights[nearest - startBin] = 1;
      sum = 1;
    }

    for (let i = 0; i < len; i++) {
      weights[i] /= sum;
    }

    // Perceptual band weighting: kick, bass attack, snare body/crack, and claps (30 Hz - 4 kHz)
    // define the primary beat pulse; higher bands (>4 kHz) are tapered so steady 8th/16th-note
    // hi-hats support transient clarity without causing double-time tempo errors.
    const centerHz = (center / fftSize) * sampleRate;
    const bandWeight = centerHz <= 4000 ? 1.0 : Math.max(0.3, 1.0 - ((centerHz - 4000) / 7000) * 0.7);

    bands.push({ startBin, weights, bandWeight });
  }

  return bands;
}

/**
 * Mixes an AudioBuffer to peak-normalized mono and extracts a multi-band
 * log-compressed spectral flux onset strength envelope (~172 Hz).
 *
 * Kept under the `filterAudioBuffer` name for compatibility with App.tsx caching;
 * `sampleRate` in the returned object is the onset envelope frame rate.
 */
export async function filterAudioBuffer(
  audioBuffer: AudioBuffer
): Promise<{ data: Float32Array; sampleRate: number }> {
  const numChannels = audioBuffer.numberOfChannels;
  const length = audioBuffer.length;
  const sr = audioBuffer.sampleRate;

  const mono = new Float32Array(length);
  if (numChannels === 1) {
    mono.set(audioBuffer.getChannelData(0));
  } else {
    const invCh = 1 / numChannels;
    for (let ch = 0; ch < numChannels; ch++) {
      const chData = audioBuffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        mono[i] += chData[i] * invCh;
      }
    }
  }

  let peak = 0;
  for (let i = 0; i < length; i++) {
    const abs = Math.abs(mono[i]);
    if (abs > peak) peak = abs;
  }
  if (peak > 1e-6) {
    const invPeak = 1 / peak;
    for (let i = 0; i < length; i++) {
      mono[i] *= invPeak;
    }
  }

  return computeOnsetEnvelopeFromMono(mono, sr);
}

/**
 * Core onset strength extraction from peak-normalized mono PCM.
 */
export async function computeOnsetEnvelopeFromMono(
  mono: Float32Array,
  sampleRate: number
): Promise<{ data: Float32Array; sampleRate: number }> {
  // Choose FFT window ~23ms regardless of sample rate (e.g. 256@8kHz, 512@22kHz, 1024@44.1/48kHz, 2048@96kHz)
  const targetWin = Math.max(256, Math.round(sampleRate * 0.023));
  const fftSize = nextPowerOf2(targetWin);
  const hopSize = Math.max(32, Math.round(sampleRate / TARGET_ENVELOPE_RATE));
  const envelopeRate = sampleRate / hopSize;
  const numFrames = Math.max(0, Math.floor((mono.length - fftSize) / hopSize) + 1);

  if (numFrames < 4) {
    return { data: new Float32Array(0), sampleRate: envelopeRate };
  }

  const hann = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
  }

  const melBands = buildMelFilterbank(fftSize, sampleRate, NUM_MEL_BANDS);
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const mag = new Float32Array(fftSize >> 1);
  const prevLogMel = new Float32Array(NUM_MEL_BANDS);
  const rawFlux = new Float32Array(numFrames);

  const logCompression = 20;

  for (let frame = 0; frame < numFrames; frame++) {
    const offset = frame * hopSize;
    for (let i = 0; i < fftSize; i++) {
      re[i] = mono[offset + i] * hann[i];
      im[i] = 0;
    }

    fftInPlace(re, im, false);

    const halfFft = fftSize >> 1;
    for (let k = 1; k < halfFft; k++) {
      const r = re[k];
      const imVal = im[k];
      mag[k] = Math.sqrt(r * r + imVal * imVal);
    }

    let fluxSum = 0;
    for (let b = 0; b < NUM_MEL_BANDS; b++) {
      const { startBin, weights, bandWeight } = melBands[b];
      let bandEnergy = 0;
      for (let i = 0; i < weights.length; i++) {
        bandEnergy += mag[startBin + i] * weights[i];
      }
      const logVal = Math.log1p(logCompression * bandEnergy);
      if (frame > 0) {
        const diff = logVal - prevLogMel[b];
        if (diff > 0) {
          fluxSum += diff * bandWeight;
        }
      }
      prevLogMel[b] = logVal;
    }

    rawFlux[frame] = fluxSum;

    if ((frame & 4095) === 4095) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  // Adaptive local-mean subtraction (~0.3s window) to isolate percussive transients
  const halfWin = Math.max(2, Math.round(0.15 * envelopeRate));
  const prefix = new Float64Array(numFrames + 1);
  for (let i = 0; i < numFrames; i++) {
    prefix[i + 1] = prefix[i] + rawFlux[i];
  }

  const thresholded = new Float32Array(numFrames);
  for (let i = 0; i < numFrames; i++) {
    const lo = Math.max(0, i - halfWin);
    const hi = Math.min(numFrames, i + halfWin + 1);
    const localMean = (prefix[hi] - prefix[lo]) / (hi - lo);
    const val = rawFlux[i] - localMean;
    thresholded[i] = val > 0 ? val : 0;
  }

  // Light 3-tap Gaussian smoothing (~12ms FWHM) to tolerate live timing jitter
  const smoothed = new Float32Array(numFrames);
  if (numFrames >= 3) {
    smoothed[0] = 0.75 * thresholded[0] + 0.25 * thresholded[1];
    for (let i = 1; i < numFrames - 1; i++) {
      smoothed[i] =
        0.25 * thresholded[i - 1] + 0.5 * thresholded[i] + 0.25 * thresholded[i + 1];
    }
    smoothed[numFrames - 1] =
      0.25 * thresholded[numFrames - 2] + 0.75 * thresholded[numFrames - 1];
  } else {
    smoothed.set(thresholded);
  }

  return {
    data: smoothed,
    sampleRate: envelopeRate,
  };
}

function nextPowerOf2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/**
 * Computes unbiased, variance-normalized autocorrelation of an onset slice via FFT.
 */
function computeNormalizedAcf(slice: Float32Array, maxLag: number): Float32Array | null {
  const n = slice.length;
  if (n < 32 || maxLag <= 0) return null;

  let mean = 0;
  for (let i = 0; i < n; i++) {
    mean += slice[i];
  }
  mean /= n;

  let varianceSum = 0;
  for (let i = 0; i < n; i++) {
    const d = slice[i] - mean;
    varianceSum += d * d;
  }

  if (varianceSum < 1e-8) return null;

  const fftLen = nextPowerOf2(n * 2);
  const re = new Float32Array(fftLen);
  const im = new Float32Array(fftLen);

  for (let i = 0; i < n; i++) {
    re[i] = slice[i] - mean;
  }

  fftInPlace(re, im, false);

  for (let k = 0; k < fftLen; k++) {
    re[k] = re[k] * re[k] + im[k] * im[k];
    im[k] = 0;
  }

  fftInPlace(re, im, true);

  const clampedMaxLag = Math.min(maxLag, n - 1);
  const acf = new Float32Array(clampedMaxLag + 1);
  const baseVariance = re[0] / n;
  if (baseVariance <= 1e-12) return null;

  acf[0] = 1;
  for (let lag = 1; lag <= clampedMaxLag; lag++) {
    acf[lag] = re[lag] / (n - lag) / baseVariance;
  }

  return acf;
}

function sampleAcf(acf: Float32Array, lag: number): number {
  if (lag < 0 || lag >= acf.length - 1) return 0;
  const idx = Math.floor(lag);
  const frac = lag - idx;
  return acf[idx] * (1 - frac) + acf[idx + 1] * frac;
}

function tempoPrior(bpm: number): number {
  const octaves = Math.log2(bpm / PREFERRED_BPM);
  return Math.exp((-0.5 * octaves * octaves) / (PRIOR_SIGMA_OCTAVES * PRIOR_SIGMA_OCTAVES));
}

function binToBpm(bin: number): number {
  return MIN_BPM + bin * BPM_GRID_STEP;
}

/**
 * Evaluates a candidate BPM using multi-harmonic comb autocorrelation (1x, 2x, 3x, 4x beats
 * plus positive 0.5x subdivision support) weighted by perceptual tempo resonance.
 */
function scoreBpmCandidate(
  acf: Float32Array,
  envelopeRate: number,
  bpm: number,
  globalGuideBpm: number | null
): number {
  const lag = (60 * envelopeRate) / bpm;

  const r1 = sampleAcf(acf, lag);
  const r2 = sampleAcf(acf, lag * 2);
  const r3 = sampleAcf(acf, lag * 3);
  const r4 = sampleAcf(acf, lag * 4);
  const rHalf = Math.max(0, sampleAcf(acf, lag * 0.5));

  // Weighted harmonic comb across 4/4 bar structure.
  // Strong r1 and r3 weights penalize 2/3 (dotted-quarter) aliases whose 3x multiple (4.5T) falls off-beat.
  const comb = 1.4 * r1 + 0.85 * r2 + 0.65 * r3 + 0.7 * r4 + 0.15 * rHalf;
  if (comb <= 0) return comb;

  let score = comb * tempoPrior(bpm);

  // Broad consistency prior around the track's dominant tempo (sigma ~0.10 octaves ≈ ±7% BPM)
  // so natural rubato/drift (e.g., 111–125 around 117) is freely supported while 2/3 aliases (~77) are rejected.
  if (globalGuideBpm !== null) {
    const octDiff = Math.abs(Math.log2(bpm / globalGuideBpm));
    if (octDiff < 0.25) {
      const bonus = 1 + 0.3 * Math.exp((-0.5 * octDiff * octDiff) / (0.1 * 0.1));
      score *= bonus;
    }
  }

  return score;
}

/**
 * Computes the normalized tempo score curve across the BPM grid for one autocorrelation window.
 */
function computeTempoSpectrum(
  acf: Float32Array,
  envelopeRate: number,
  globalGuideBpm: number | null
): Float32Array | null {
  const scores = new Float32Array(NUM_BPM_BINS);
  let maxScore = 0;

  for (let b = 0; b < NUM_BPM_BINS; b++) {
    const s = scoreBpmCandidate(acf, envelopeRate, binToBpm(b), globalGuideBpm);
    scores[b] = s > 0 ? s : 0;
    if (scores[b] > maxScore) {
      maxScore = scores[b];
    }
  }

  if (maxScore <= 0.02) return null;

  // Normalize window peak to 1.0 so quiet verses and loud choruses contribute evenly to Viterbi DP
  const invMax = 1 / maxScore;
  for (let b = 0; b < NUM_BPM_BINS; b++) {
    scores[b] *= invMax;
  }

  return scores;
}

function estimateSingleBpmFromAcf(acf: Float32Array, envelopeRate: number): number | null {
  let bestBin = -1;
  let bestScore = -Infinity;

  for (let b = 0; b < NUM_BPM_BINS; b++) {
    const s = scoreBpmCandidate(acf, envelopeRate, binToBpm(b), null);
    if (s > bestScore) {
      bestScore = s;
      bestBin = b;
    }
  }

  if (bestBin === -1 || bestScore <= 0.02) return null;

  let bestBpm = binToBpm(bestBin);

  // Octave disambiguation for fast 4-beat genres (>150 BPM) where alternating kick/snare
  // makes the 2-beat lag slightly higher than the 1-beat lag.
  if (bestBpm < 95 && bestBpm * 2 <= MAX_BPM) {
    const doubleBpm = bestBpm * 2;
    const baseLag = (60 * envelopeRate) / bestBpm;
    const doubleLag = baseLag * 0.5;
    const rBase = sampleAcf(acf, baseLag);
    const r2Base = sampleAcf(acf, baseLag * 2);
    const rDouble = sampleAcf(acf, doubleLag);
    const r3Half = sampleAcf(acf, baseLag * 1.5);
    const refPeak = Math.max(rBase, r2Base);
    if (
      refPeak > 0 &&
      rBase >= 0.9 * refPeak &&
      rDouble >= 0.85 * refPeak &&
      r3Half >= 0.85 * refPeak
    ) {
      const doubleScore = scoreBpmCandidate(acf, envelopeRate, doubleBpm, null);
      if (doubleScore >= 0.72 * bestScore) {
        bestBpm = doubleBpm;
      }
    }
  }

  return refineBpmAround(acf, envelopeRate, bestBpm, null);
}

/**
 * Parabolic interpolation around a coarse BPM estimate for sub-0.1 BPM precision.
 */
function refineBpmAround(
  acf: Float32Array,
  envelopeRate: number,
  centerBpm: number,
  globalGuideBpm: number | null
): number {
  const step = 0.25;
  // Local fine search within ±BPM_GRID_STEP around centerBpm
  let bestBpm = centerBpm;
  let bestScore = scoreBpmCandidate(acf, envelopeRate, centerBpm, globalGuideBpm);

  const lo = Math.max(MIN_BPM, centerBpm - BPM_GRID_STEP);
  const hi = Math.min(MAX_BPM, centerBpm + BPM_GRID_STEP);
  for (let bpm = lo; bpm <= hi; bpm += step) {
    const s = scoreBpmCandidate(acf, envelopeRate, bpm, globalGuideBpm);
    if (s > bestScore) {
      bestScore = s;
      bestBpm = bpm;
    }
  }

  const prevBpm = Math.max(MIN_BPM, bestBpm - step);
  const nextBpm = Math.min(MAX_BPM, bestBpm + step);
  if (prevBpm < bestBpm && nextBpm > bestBpm) {
    const y1 = scoreBpmCandidate(acf, envelopeRate, prevBpm, globalGuideBpm);
    const y2 = bestScore;
    const y3 = scoreBpmCandidate(acf, envelopeRate, nextBpm, globalGuideBpm);
    const denom = y1 - 2 * y2 + y3;
    if (denom < -1e-7) {
      const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (y1 - y3)) / denom));
      bestBpm += delta * step;
    }
  }

  return Math.max(MIN_BPM, Math.min(MAX_BPM, bestBpm));
}

/**
 * Estimates the track's dominant global BPM by averaging normalized autocorrelations
 * across overlapping 12s windows.
 */
function estimateGlobalBpm(onsetEnvelope: Float32Array, envelopeRate: number): number | null {
  const maxLag = Math.ceil(((60 / MIN_BPM) * 4 + 0.1) * envelopeRate);
  const winFrames = Math.min(onsetEnvelope.length, Math.round(12 * envelopeRate));
  const hopFrames = Math.max(1, Math.round(6 * envelopeRate));

  if (winFrames < Math.round(4 * envelopeRate)) return null;

  const avgAcf = new Float32Array(Math.min(maxLag + 1, winFrames));
  let validWindows = 0;

  for (let start = 0; start + winFrames <= onsetEnvelope.length; start += hopFrames) {
    const slice = onsetEnvelope.subarray(start, start + winFrames);
    const acf = computeNormalizedAcf(slice, avgAcf.length - 1);
    if (!acf) continue;
    for (let i = 0; i < acf.length; i++) {
      avgAcf[i] += acf[i];
    }
    validWindows++;
  }

  if (validWindows === 0) {
    const acf = computeNormalizedAcf(onsetEnvelope, Math.min(maxLag, onsetEnvelope.length - 1));
    if (!acf) return null;
    return estimateSingleBpmFromAcf(acf, envelopeRate);
  }

  const invCount = 1 / validWindows;
  for (let i = 0; i < avgAcf.length; i++) {
    avgAcf[i] *= invCount;
  }

  return estimateSingleBpmFromAcf(avgAcf, envelopeRate);
}

/**
 * Analyzes BPM over time from the precomputed onset strength envelope.
 * Uses Viterbi dynamic programming across local tempo spectra so live tempo drift
 * (e.g. 111–125 BPM) is tracked smoothly while isolated harmonic-alias dips
 * (like 2/3 subharmonics at ~77 BPM) are suppressed, and true tempo changes still switch cleanly.
 */
export function analyzeBpmFromData(
  data: Float32Array,
  sampleRate: number,
  duration: number,
  interval: number = 0
): BpmPoint[] {
  if (data.length === 0 || sampleRate <= 0 || duration <= 0) {
    return [];
  }

  // Auto interval (0) -> 10s steps so live tempo variation is clearly visible
  const step = interval === 0 ? 10 : interval;

  // 12s minimum window gives ~23 beats at 117 BPM without smearing natural tempo drift
  const windowSize = Math.max(step, 12);
  const maxLag = Math.ceil(((60 / MIN_BPM) * 4 + 0.1) * sampleRate);
  const globalBpm = estimateGlobalBpm(data, sampleRate);

  const times: number[] = [];
  const acfs: Array<Float32Array | null> = [];
  const spectra: Array<Float32Array | null> = [];

  for (let startTime = 0; startTime < duration; startTime += step) {
    const centerTime = Math.min(duration, startTime + step * 0.5);
    let winStart = centerTime - windowSize * 0.5;
    let winEnd = centerTime + windowSize * 0.5;

    if (winStart < 0) {
      winEnd = Math.min(duration, winEnd - winStart);
      winStart = 0;
    }
    if (winEnd > duration) {
      winStart = Math.max(0, winStart - (winEnd - duration));
      winEnd = duration;
    }

    const startIdx = Math.floor(winStart * sampleRate);
    const endIdx = Math.min(data.length, Math.floor(winEnd * sampleRate));

    if (endIdx - startIdx < sampleRate * 4) continue;

    const slice = data.subarray(startIdx, endIdx);
    const acf = computeNormalizedAcf(slice, maxLag);
    const spectrum = acf ? computeTempoSpectrum(acf, sampleRate, globalBpm) : null;

    // If global BPM was promoted to fast double-time (>150 BPM), ensure the local spectrum
    // gives the double-time octave fair representation when its beats are full-strength
    if (acf && spectrum && globalBpm !== null && globalBpm >= 145) {
      const halfBin = Math.round((globalBpm * 0.5 - MIN_BPM) / BPM_GRID_STEP);
      const fullBin = Math.round((globalBpm - MIN_BPM) / BPM_GRID_STEP);
      if (halfBin >= 0 && fullBin < NUM_BPM_BINS) {
        const baseLag = (60 * sampleRate) / binToBpm(halfBin);
        const rBase = sampleAcf(acf, baseLag);
        const r2Base = sampleAcf(acf, baseLag * 2);
        const rDouble = sampleAcf(acf, baseLag * 0.5);
        const r3Half = sampleAcf(acf, baseLag * 1.5);
        const refPeak = Math.max(rBase, r2Base);
        if (
          refPeak > 0 &&
          rBase >= 0.9 * refPeak &&
          rDouble >= 0.85 * refPeak &&
          r3Half >= 0.85 * refPeak
        ) {
          for (let b = Math.max(0, fullBin - 8); b <= Math.min(NUM_BPM_BINS - 1, fullBin + 8); b++) {
            spectrum[b] = Math.min(1.05, spectrum[b] * 1.35);
          }
        }
      }
    }

    times.push(startTime);
    acfs.push(acf);
    spectra.push(spectrum);
  }

  const numFrames = times.length;
  if (numFrames === 0) return [];

  // Precompute log2(BPM) for fast Viterbi transition costs
  const logBpm = new Float32Array(NUM_BPM_BINS);
  for (let b = 0; b < NUM_BPM_BINS; b++) {
    logBpm[b] = Math.log2(binToBpm(b));
  }

  // Viterbi DP across time frames:
  // - Smooth quadratic penalty for local tempo drift within ±16% BPM (lets 111 <-> 125 move freely)
  // - Capped jump penalty for large leaps (suppresses transient 2/3 harmonic drops to ~77 BPM,
  //   while genuine sustained tempo changes like 100 -> 132 BPM still switch cleanly).
  const dtScale = Math.sqrt(Math.max(1, step) / 10); // Scales smoothly for 0.5s..30s steps
  const localDriftWeight = 2.8 / dtScale; // ~0.04 penalty for a 10% drift over 10s
  const jumpPenalty = 1.15; // Suppresses isolated harmonic jumps (e.g. 117 -> 77 -> 117 costs 2.30)
  const maxLocalOctave = 0.22; // ~±16.5% BPM local drift neighborhood

  const prevDp = new Float32Array(NUM_BPM_BINS);
  const currDp = new Float32Array(NUM_BPM_BINS);
  const backPtr = new Int16Array(numFrames * NUM_BPM_BINS);

  // Initialize frame 0
  const spec0 = spectra[0];
  for (let b = 0; b < NUM_BPM_BINS; b++) {
    prevDp[b] = spec0 ? spec0[b] : 0;
  }

  for (let t = 1; t < numFrames; t++) {
    const spec = spectra[t];

    // Best global predecessor for capped-penalty large jumps
    let bestPrevVal = -Infinity;
    let bestPrevIdx = 0;
    for (let p = 0; p < NUM_BPM_BINS; p++) {
      if (prevDp[p] > bestPrevVal) {
        bestPrevVal = prevDp[p];
        bestPrevIdx = p;
      }
    }

    const rowOffset = t * NUM_BPM_BINS;

    for (let c = 0; c < NUM_BPM_BINS; c++) {
      const obs = spec ? spec[c] : 0;
      const logC = logBpm[c];

      // Option A: Large jump from best global previous state
      let bestScore = bestPrevVal - jumpPenalty;
      let bestPred = bestPrevIdx;

      // Option B: Smooth local drift from nearby BPM bins
      const minLocalBpm = Math.max(MIN_BPM, binToBpm(c) * Math.pow(2, -maxLocalOctave));
      const maxLocalBpm = Math.min(MAX_BPM, binToBpm(c) * Math.pow(2, maxLocalOctave));
      const pLo = Math.max(0, Math.floor((minLocalBpm - MIN_BPM) / BPM_GRID_STEP));
      const pHi = Math.min(NUM_BPM_BINS - 1, Math.ceil((maxLocalBpm - MIN_BPM) / BPM_GRID_STEP));

      for (let p = pLo; p <= pHi; p++) {
        const diff = logC - logBpm[p];
        const penalty = Math.min(jumpPenalty, localDriftWeight * diff * diff);
        const cand = prevDp[p] - penalty;
        if (cand > bestScore) {
          bestScore = cand;
          bestPred = p;
        }
      }

      currDp[c] = bestScore + obs;
      backPtr[rowOffset + c] = bestPred;
    }

    prevDp.set(currDp);
  }

  // Backtrack optimal BPM bin path
  let bestEndBin = 0;
  let bestEndScore = -Infinity;
  for (let b = 0; b < NUM_BPM_BINS; b++) {
    if (prevDp[b] > bestEndScore) {
      bestEndScore = prevDp[b];
      bestEndBin = b;
    }
  }

  const bestBins = new Int16Array(numFrames);
  bestBins[numFrames - 1] = bestEndBin;
  for (let t = numFrames - 1; t > 0; t--) {
    bestBins[t - 1] = backPtr[t * NUM_BPM_BINS + bestBins[t]];
  }

  // Refine each frame's BPM with parabolic interpolation around the Viterbi path
  const points: BpmPoint[] = [];
  for (let t = 0; t < numFrames; t++) {
    const coarseBpm = binToBpm(bestBins[t]);
    const acf = acfs[t];
    const refined = acf ? refineBpmAround(acf, sampleRate, coarseBpm, globalBpm) : coarseBpm;
    points.push({
      time: times[t],
      bpm: refined,
    });
  }

  return points;
}
