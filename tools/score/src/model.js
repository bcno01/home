// 読み込んだ曲の共通データ。デスクトップ版の model.py に対応する。

export class LoadError extends Error {}

export const createSong = (title, ppq) => ({
  title,
  ppq,
  tracks: [],
  tempos: [], // [tick, BPM]
  timeSigs: [], // [tick, 分子, 分母]
  keyFifths: null,
});

export const createTrack = (name, isDrum = false) => ({ name, isDrum, notes: [] });

export const hasLyrics = (track) => track.notes.some((n) => n.lyric);

export const round2 = (value) => Math.round(value * 100) / 100;

export function finalizeSong(song) {
  song.tracks = song.tracks.filter((t) => t.notes.length);
  for (const track of song.tracks) track.notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);

  // 同じtickは後ろ（有効な方）を残す
  const tempos = new Map(song.tempos.filter(([, bpm]) => bpm > 0));
  song.tempos = [...tempos].sort((a, b) => a[0] - b[0]);
  if (!song.tempos.length) song.tempos = [[0, 120]];

  const sigs = new Map();
  for (const [tick, num, den] of song.timeSigs) if (num > 0 && den > 0) sigs.set(tick, [num, den]);
  if (!sigs.has(0)) sigs.set(0, [4, 4]);
  song.timeSigs = [...sigs].sort((a, b) => a[0] - b[0]).map(([t, [n, d]]) => [t, n, d]);

  if (!song.tracks.length) throw new LoadError("音符のあるトラックがありません。");
  return song;
}

// [小節番号, 分子, 分母] の列を [tick, 分子, 分母] にする
export function timeSigsFromBars(bars, ppq) {
  const result = [];
  let tick = 0;
  let bar = 0;
  let num = 4;
  let den = 4;
  for (const [nextBar, nextNum, nextDen] of [...bars].sort((a, b) => a[0] - b[0])) {
    tick += (nextBar - bar) * Math.floor((ppq * 4 * num) / den);
    [bar, num, den] = [nextBar, nextNum, nextDen];
    result.push([Math.max(0, tick), num, den]);
  }
  return result;
}

export function decodeText(bytes) {
  for (const encoding of ["utf-8", "shift_jis"]) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {
      /* 次の文字コードを試す */
    }
  }
  return new TextDecoder("utf-8").decode(bytes);
}

export const stem = (fileName) => fileName.replace(/\.[^.]*$/, "");
