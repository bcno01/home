// Standard MIDI File の読み込み（外部ライブラリなし）
import { LoadError, createSong, createTrack, decodeText, finalizeSong, round2, stem } from "./model.js";

const clean = (bytes) => decodeText(bytes).replace(/^[\0 ]+|[\0 ]+$/g, "");

// 1トラックぶんのイベントを順に返す
function* events(bytes) {
  let pos = 0;
  let tick = 0;
  let status = 0;
  const varLength = () => {
    let value = 0;
    let byte;
    do {
      if (pos >= bytes.length) throw new LoadError("MIDIファイルが途中で切れています。");
      byte = bytes[pos++];
      value = value * 128 + (byte & 0x7f);
    } while (byte & 0x80);
    return value;
  };
  while (pos < bytes.length) {
    tick += varLength();
    if (bytes[pos] & 0x80) status = bytes[pos++];
    if (status === 0xff) {
      const type = bytes[pos++];
      const length = varLength();
      yield { tick, meta: type, data: bytes.subarray(pos, pos + length) };
      pos += length;
      status = 0;
    } else if (status === 0xf0 || status === 0xf7) {
      const length = varLength();
      pos += length;
      status = 0;
    } else if (status >= 0x80 && status < 0xf0) {
      const kind = status & 0xf0;
      const first = bytes[pos++];
      const second = kind === 0xc0 || kind === 0xd0 ? 0 : bytes[pos++];
      yield { tick, kind, channel: status & 0x0f, first, second };
    } else {
      throw new LoadError("MIDIファイルの形式が正しくありません。");
    }
  }
}

export function loadMidi(buffer, fileName) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const id = (at) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 14 || id(0) !== "MThd") throw new LoadError("MIDIファイルではありません。");
  const division = view.getUint16(12);
  if (division & 0x8000 || !division) throw new LoadError("この時間形式（SMPTE）のMIDIには対応していません。");

  const chunks = [];
  for (let pos = 8 + view.getUint32(4); pos + 8 <= bytes.length; ) {
    const length = view.getUint32(pos + 4);
    if (id(pos) === "MTrk") chunks.push(bytes.subarray(pos + 8, pos + 8 + length));
    pos += 8 + length;
  }

  const song = createSong(stem(fileName), division);
  const tracks = new Map(); // "トラック番号:チャンネル" -> {index, channel, track}
  const names = new Map();
  const lyrics = new Map(); // トラック番号 -> Map(tick -> 歌詞)

  chunks.forEach((chunk, index) => {
    const active = new Map();
    for (const e of events(chunk)) {
      const d = e.data;
      if (e.meta === 0x51 && d.length >= 3) {
        const micro = (d[0] << 16) | (d[1] << 8) | d[2];
        if (micro) song.tempos.push([e.tick, round2(60000000 / micro)]);
      } else if (e.meta === 0x58 && d.length >= 2) {
        song.timeSigs.push([e.tick, d[0], 2 ** d[1]]);
      } else if (e.meta === 0x59 && d.length >= 1 && song.keyFifths === null) {
        const fifths = (d[0] << 24) >> 24;
        if (Math.abs(fifths) <= 7) song.keyFifths = fifths;
      } else if (e.meta === 0x03) {
        names.set(index, clean(d));
      } else if (e.meta === 0x05) {
        if (!lyrics.has(index)) lyrics.set(index, new Map());
        lyrics.get(index).set(e.tick, clean(d).trim());
      } else if (e.kind === 0x90 && e.second > 0) {
        const key = `${e.channel}:${e.first}`;
        if (!active.has(key)) active.set(key, []);
        active.get(key).push(e.tick);
      } else if (e.kind === 0x80 || e.kind === 0x90) {
        const starts = active.get(`${e.channel}:${e.first}`);
        if (!starts?.length) continue;
        const start = starts.shift();
        if (e.tick <= start) continue;
        const key = `${index}:${e.channel}`;
        if (!tracks.has(key)) tracks.set(key, { index, channel: e.channel, track: createTrack("", e.channel === 9) });
        tracks.get(key).track.notes.push({ start, end: e.tick, pitch: e.first, lyric: "" });
      }
    }
  });

  const perIndex = new Map();
  for (const { index } of tracks.values()) perIndex.set(index, (perIndex.get(index) ?? 0) + 1);

  for (const { index, channel, track } of [...tracks.values()].sort((a, b) => a.index - b.index || a.channel - b.channel)) {
    track.name = names.get(index) || `トラック${index + 1}`;
    if (perIndex.get(index) > 1) track.name += ` (ch${channel + 1})`;
    let own = lyrics.get(index);
    if (!own && lyrics.size === 1 && tracks.size === 1) own = lyrics.values().next().value;
    if (own) for (const note of track.notes) note.lyric = own.get(note.start) ?? "";
    song.tracks.push(track);
  }

  if (names.get(0) && ![...tracks.values()].some((t) => t.index === 0)) song.title = names.get(0);
  return finalizeSong(song);
}
