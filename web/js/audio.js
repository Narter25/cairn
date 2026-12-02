// Small audio helpers shared by voice.js and attachments.js (no DOM).

/** Float32 mono samples → 16-bit PCM WAV Blob. */
export function encodeWav(samples, rate = 16000) {
  const n = samples.length; const buf = new ArrayBuffer(44 + n * 2); const dv = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); str(36, 'data'); dv.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) { const s = Math.max(-1, Math.min(1, samples[i])); dv.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
  return new Blob([buf], { type: 'audio/wav' });
}

/** Box-filter resample (good enough for speech recognition). */
export function resample(samples, from, to = 16000) {
  if (from === to) return samples;
  const ratio = from / to; const n = Math.floor(samples.length / ratio); const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * ratio); const b = Math.min(samples.length, Math.max(a + 1, Math.floor((i + 1) * ratio)));
    let s = 0; for (let j = a; j < b; j++) s += samples[j];
    out[i] = s / (b - a);
  }
  return out;
}

/** Concatenate Float32Array blocks. */
export function concat(blocks) {
  let n = 0; for (const b of blocks) n += b.length;
  const out = new Float32Array(n); let o = 0;
  for (const b of blocks) { out.set(b, o); o += b.length; }
  return out;
}
