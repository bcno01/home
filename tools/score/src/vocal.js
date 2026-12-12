// 歌声合成のプロジェクトファイル（.svp / .vsqx / .vpr / .ust / .ccs）の読み込み。
// デスクトップ版の vocal_loaders.py と同じ解釈にそろえる。
import {
  LoadError, createSong, createTrack, decodeText, finalizeSong, round2, stem, timeSigsFromBars,
} from "./model.js";

const REST_LYRICS = new Set(["br", "sil", "pau", "r", "br1", "br2", "br3", "br4", "br5", "息"]);

// null は休符扱い。"-" は伸ばし、"" は歌詞なし。
function cleanLyric(raw) {
  let lyric = (raw ?? "").trim();
  if (REST_LYRICS.has(lyric.toLowerCase())) return null;
  if (["-", "ー", "+~", "+*"].includes(lyric)) return "-";
  if (lyric === "+") return "";
  if (lyric === "cl") return "っ";
  if (lyric.startsWith(".")) lyric = lyric.slice(1);
  return lyric;
}

function addNote(track, start, duration, pitch, raw) {
  const lyric = cleanLyric(raw);
  if (lyric === null || !(duration > 0) || !Number.isFinite(start) || !(pitch >= 0 && pitch <= 127)) return;
  track.notes.push({ start, end: start + duration, pitch, lyric });
}

// ---- Synthesizer V

const SVP_QUARTER = 705600000;
const SVP_PPQ = 480;

export function loadSvp(buffer, fileName) {
  const data = JSON.parse(new TextDecoder("utf-8").decode(buffer).replace(/[\0 \r\n]+$/, ""));
  const song = createSong(stem(fileName), SVP_PPQ);
  const toTick = (blick) => Math.round((blick * SVP_PPQ) / SVP_QUARTER);
  const time = data.time ?? {};
  song.tempos = (time.tempo ?? []).map((t) => [toTick(t.position), round2(Number(t.bpm))]);
  song.timeSigs = timeSigsFromBars((time.meter ?? []).map((m) => [m.index, m.numerator, m.denominator]), SVP_PPQ);
  const library = new Map((data.library ?? []).map((g) => [g.uuid, g]));

  (data.tracks ?? []).forEach((raw, i) => {
    const track = createTrack(raw.name || `トラック${i + 1}`);
    const mainRef = raw.mainRef ?? {};
    const parts = [];
    if (!mainRef.isInstrumental) parts.push([raw.mainGroup ?? {}, mainRef]);
    for (const ref of raw.groups ?? []) {
      const group = library.get(ref.groupID);
      if (group && !ref.isInstrumental) parts.push([group, ref]);
    }
    for (const [group, ref] of parts) {
      if (ref.mute) continue;
      const offset = ref.blickOffset ?? 0;
      // グループの表示範囲（blickAbsoluteBegin〜End）の外の音は、エディタ上で隠れていて歌われない
      const begin = ref.blickAbsoluteBegin ?? 0;
      const limit = ref.blickAbsoluteEnd ?? -1;
      for (const n of group.notes ?? []) {
        const onset = n.onset + offset;
        let finish = n.onset + n.duration + offset;
        if (onset < begin || (limit >= 0 && onset >= limit)) continue;
        if (limit >= 0) finish = Math.min(finish, limit);
        const start = toTick(onset);
        const end = toTick(finish);
        addNote(track, start, end - start, n.pitch + (ref.pitchOffset ?? 0), n.lyrics);
      }
    }
    song.tracks.push(track);
  });
  return finalizeSong(song);
}

// ---- XML（名前空間は無視してタグ名だけを見る）

function parseXml(buffer) {
  const doc = new DOMParser().parseFromString(decodeText(new Uint8Array(buffer)), "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new LoadError("XMLとして読めないファイルです。");
  return doc.documentElement;
}

const children = (element, name) => [...(element?.children ?? [])].filter((c) => c.localName === name);
const child = (element, name) => children(element, name)[0] ?? null;
const text = (element, ...names) => {
  for (const name of names) {
    const value = child(element, name)?.textContent;
    if (value) return value;
  }
  return "";
};

function integer(element, names, fallback) {
  const value = text(element, ...names).trim();
  if (value !== "") return Math.trunc(Number(value));
  if (fallback === undefined) throw new LoadError(`<${element.localName}> に必要な項目 ${names[0]} がありません。`);
  return fallback;
}

// ---- VOCALOID3 / 4

export function loadVsqx(buffer, fileName) {
  const root = parseXml(buffer);
  const master = child(root, "masterTrack");
  if (!master) throw new LoadError("VSQXの形式を認識できませんでした。");
  const ppq = integer(master, ["resolution"], 480);
  const preMeasure = integer(master, ["preMeasure"], 0);
  const song = createSong(text(master, "seqName").trim() || stem(fileName), ppq);

  const bars = children(master, "timeSig").map((t) => [
    integer(t, ["m", "posMes"]), integer(t, ["nu", "nume"]), integer(t, ["de", "denomi"]),
  ]);
  // プリメジャー（曲頭の準備小節）の分だけ時刻を前にずらす
  let prefix = 0;
  let num = 4;
  let den = 4;
  for (let bar = 0; bar < preMeasure; bar++) {
    for (const [sigBar, sigNum, sigDen] of bars) if (sigBar <= bar) [num, den] = [sigNum, sigDen];
    prefix += Math.floor((ppq * 4 * num) / den);
  }
  const shift = (tick) => Math.max(0, tick - prefix);

  song.timeSigs = timeSigsFromBars(bars, ppq).map(([t, n, d]) => [shift(t), n, d]);
  for (const tempo of children(master, "tempo")) {
    song.tempos.push([shift(integer(tempo, ["t", "posTick"])), integer(tempo, ["v", "bpm"]) / 100]);
  }

  children(root, "vsTrack").forEach((vsTrack, i) => {
    const track = createTrack((text(vsTrack, "name", "trackName") || `トラック${i + 1}`).trim());
    for (const part of [...children(vsTrack, "vsPart"), ...children(vsTrack, "musicalPart")]) {
      const partTick = integer(part, ["t", "posTick"]);
      for (const n of children(part, "note")) {
        addNote(track, shift(partTick + integer(n, ["t", "posTick"])), integer(n, ["dur", "durTick"]),
          integer(n, ["n", "noteNum"]), text(n, "y", "lyric"));
      }
    }
    song.tracks.push(track);
  });
  return finalizeSong(song);
}

// ---- VOCALOID5以降（zip内のJSON）

async function readZipEntry(buffer, suffix) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new LoadError("VPRファイルを展開できません。");
  let pos = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    const method = view.getUint16(pos + 10, true);
    const size = view.getUint32(pos + 20, true);
    const nameLength = view.getUint16(pos + 28, true);
    const skip = nameLength + view.getUint16(pos + 30, true) + view.getUint16(pos + 32, true);
    const local = view.getUint32(pos + 42, true);
    const name = decodeText(bytes.subarray(pos + 46, pos + 46 + nameLength)).replaceAll("\\", "/");
    if (name.endsWith(suffix)) {
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = bytes.subarray(start, start + size);
      if (method === 0) return data;
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    pos += 46 + skip;
  }
  throw new LoadError("VPR内にsequence.jsonがありません。");
}

export async function loadVpr(buffer, fileName) {
  const entry = await readZipEntry(buffer, "sequence.json");
  const data = JSON.parse(new TextDecoder("utf-8").decode(entry));
  const ppq = 480;
  const song = createSong((data.title ?? "").trim() || stem(fileName), ppq);
  const master = data.masterTrack ?? {};
  song.tempos = (master.tempo?.events ?? []).map((e) => [e.pos, e.value / 100]);
  song.timeSigs = timeSigsFromBars((master.timeSig?.events ?? []).map((e) => [e.bar, e.numer, e.denom]), ppq);
  (data.tracks ?? []).forEach((raw, i) => {
    const track = createTrack(raw.name || `トラック${i + 1}`);
    for (const part of raw.parts ?? []) {
      for (const n of part.notes ?? []) addNote(track, (part.pos ?? 0) + n.pos, n.duration, n.number, n.lyric);
    }
    song.tracks.push(track);
  });
  return finalizeSong(song);
}

// ---- UTAU

function normalizeUtauLyric(raw) {
  let lyric = raw.trim();
  if (lyric.includes(" ")) lyric = lyric.split(/\s+/).pop();
  return lyric.match(/^[ぁ-ゖァ-ヺー・っッ]+/)?.[0] ?? lyric;
}

export function loadUst(buffer, fileName) {
  const sections = [];
  for (let line of decodeText(new Uint8Array(buffer)).split(/\r\n|\r|\n/)) {
    line = line.trim();
    if (line.startsWith("[#") && line.endsWith("]")) sections.push([line.slice(2, -1), {}]);
    else if (sections.length && line.includes("=")) {
      const at = line.indexOf("=");
      sections.at(-1)[1][line.slice(0, at)] = line.slice(at + 1);
    }
  }

  const song = createSong(stem(fileName), 480);
  const track = createTrack("UTAU");
  let tick = 0;
  for (const [name, values] of sections) {
    if (name === "SETTING") song.title = (values.ProjectName ?? "").trim() || song.title;
    const tempo = (values.Tempo ?? "").replace(",", ".");
    if (tempo) song.tempos.push([tick, round2(Number(tempo))]);
    if (!/^\d+$/.test(name)) continue;
    const length = Math.trunc(Number(values.Length || 0));
    const lyric = values.Lyric ?? "";
    if (!["R", "r", ""].includes(lyric)) {
      // CVVCの子音つなぎ音（"a k"）は直前の音に含める
      const parts = lyric.trim().split(/\s+/);
      const isVc = parts.length === 2 && /^[aiueon]$/.test(parts[0])
        && /^(?![aiueon]$)[b-df-hj-np-tv-z]{1,2}y?$/.test(parts[1]);
      const last = track.notes.at(-1);
      if (isVc && last && last.end === tick) last.end += length;
      else addNote(track, tick, length, Math.trunc(Number(values.NoteNum ?? 60)), normalizeUtauLyric(lyric));
    }
    tick += length;
  }
  song.tracks.push(track);
  return finalizeSong(song);
}

// ---- CeVIO

export function loadCcs(buffer, fileName) {
  const root = parseXml(buffer);
  const all = [...root.getElementsByTagName("*")];
  const groupNames = new Map(all.filter((e) => e.localName === "Group").map((g) => [g.getAttribute("Id"), g.getAttribute("Name")]));
  const song = createSong(stem(fileName), 960);
  const number = (element, name) => Number(element.getAttribute(name) ?? 0);

  for (const unit of all.filter((e) => e.localName === "Unit")) {
    const songElement = child(unit, "Song");
    const score = child(songElement, "Score");
    if (!score) continue;
    const track = createTrack(groupNames.get(unit.getAttribute("Group")) || `トラック${song.tracks.length + 1}`);
    for (const note of children(score, "Note")) {
      const pitch = (number(note, "PitchOctave") + 1) * 12 + number(note, "PitchStep");
      addNote(track, number(note, "Clock"), number(note, "Duration"), pitch, note.getAttribute("Lyric"));
    }
    if (!track.notes.length) continue;
    if (!song.tracks.length) {
      for (const s of children(child(songElement, "Tempo"), "Sound")) {
        song.tempos.push([number(s, "Clock"), round2(number(s, "Tempo"))]);
      }
      for (const t of children(child(songElement, "Beat"), "Time")) {
        song.timeSigs.push([number(t, "Clock"), number(t, "Beats"), number(t, "BeatType")]);
      }
      const key = child(score, "Key");
      if (key?.hasAttribute("Fifths")) song.keyFifths = number(key, "Fifths");
    }
    song.tracks.push(track);
  }
  return finalizeSong(song);
}
