// 曲データ → MusicXML。デスクトップ版の score_builder.py と同じ出力になるようにする
// （tests/test.html が、Python版の出力と突き合わせる）。
// 内部の時間単位は「4分音符 = 24」。

import { LoadError } from "./model.js";

const Q = 24;
const TRIPLET = 8;
// Verovioは日本語1文字の幅を実際の約半分(0.5em)と見積もるので、歌詞の後ろに詰め物を足して
// 場所を空けさせる。詰め物は組版後のSVGから取り除く。
export const LYRIC_FILLER = "〓";
const MAX_MEASURES = 2000;
const BINARY_VALUES = [96, 72, 48, 36, 24, 18, 12, 9, 6, 3];
const TYPES = {
  96: ["whole", 0], 72: ["half", 1], 48: ["half", 0], 36: ["quarter", 1], 24: ["quarter", 0],
  18: ["eighth", 1], 12: ["eighth", 0], 9: ["16th", 1], 6: ["16th", 0], 3: ["32nd", 0],
};
const STEP_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP_ORDER = "FCGDAEB";
const SHARP_NAMES = [["C", 0], ["C", 1], ["D", 0], ["D", 1], ["E", 0], ["F", 0], ["F", 1], ["G", 0], ["G", 1], ["A", 0], ["A", 1], ["B", 0]];
const FLAT_NAMES = [["C", 0], ["D", -1], ["D", 0], ["E", -1], ["E", 0], ["F", 0], ["G", -1], ["G", 0], ["A", -1], ["A", 0], ["B", -1], ["B", 0]];
const ACCIDENTALS = { "-2": "flat-flat", "-1": "flat", 0: "natural", 1: "sharp", 2: "double-sharp" };
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export const DEFAULT_SETTINGS = {
  title: "",
  composer: "",
  lyricist: "",
  trackIndices: [],
  melody: true,
  keyFifths: null,
  timeSig: null,
  grid: 0, // 0は自動
  triplets: true,
  clef: "auto",
  showLyrics: true,
  melisma: "mark",
  showTempo: true,
  trimLeading: true,
  measureNumbers: "score", // score: 1から数える / file: 元のファイルと同じ（省いた小節も数える）
};

const div = (a, b) => Math.floor(a / b);
const sum = (list) => list.reduce((a, b) => a + b, 0);

// 昇順の list で value 以下の最後の位置（無ければ0）
function lastAtOrBefore(list, value) {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (list[mid] <= value) low = mid + 1;
    else high = mid;
  }
  return Math.max(0, low - 1);
}

// ---- 小節と丸め

const makeMeasure = (start, length, num, den) => {
  const compound = den === 8 && num > 3 && num % 3 === 0;
  return { start, length, num, den, compound, beat: compound ? 36 : Q, get end() { return this.start + this.length; } };
};

function buildMeasures(timeSigs, end) {
  const measures = [];
  let position = 0;
  while (position < end || !measures.length) {
    let num = 4;
    let den = 4;
    for (const [tick, n, d] of timeSigs) if (tick <= position + 1) [num, den] = [n, d];
    const length = div(Q * 4 * num, den);
    if (length <= 0) throw new LoadError(`扱えない拍子です: ${num}/${den}`);
    measures.push(makeMeasure(position, length, num, den));
    position += length;
    if (measures.length > MAX_MEASURES) throw new LoadError(`曲が長すぎます（${MAX_MEASURES}小節まで）。`);
  }
  return measures;
}

// 32分音符の位置にある音があり、ほかの音もほぼ譜面の位置どおり（打ち込みデータ）なら32、
// そうでなければ16。手弾きのMIDIのようにずれた音が多いときに32にすると譜面が読みにくくなる。
export function chooseGrid(times, triplets) {
  const dist = (t, step) => Math.abs(t - Math.floor(t / step + 0.5) * step);
  let odd32 = 0;
  let off = 0;
  for (const t of times) {
    if (dist(t, 3) <= 0.25) {
      if (dist(t, 6) > 0.25) odd32++;
    } else if (!(triplets && dist(t, TRIPLET) <= 0.25)) {
      off++;
    }
  }
  return odd32 && off <= times.length * 0.1 ? 32 : 16;
}

// 拍ごとに「2分割系」と「3連系」の誤差を比べて丸め先を決める
function makeQuantizer(measures, times, grid, triplets) {
  const starts = measures.map((m) => m.start);
  const step = div(Q * 4, grid);
  const tripletBeats = new Set();
  const beatOf = (t) => {
    const measure = measures[lastAtOrBefore(starts, t)];
    const index = Math.floor((t - measure.start) / measure.beat);
    const start = measure.start + index * measure.beat;
    return [start, Math.min(measure.beat, measure.end - start), measure];
  };
  if (triplets) {
    const beats = new Map();
    for (const t of times) {
      const [start, length, measure] = beatOf(t);
      if (length === Q && !measure.compound) {
        if (!beats.has(start)) beats.set(start, []);
        beats.get(start).push(t - start);
      }
    }
    for (const [start, offsets] of beats) {
      const binary = sum(offsets.map((o) => Math.abs(o - Math.round(o / step) * step)));
      const triple = sum(offsets.map((o) => Math.abs(o - Math.round(o / TRIPLET) * TRIPLET)));
      if (triple < binary * 0.6) tripletBeats.add(start);
    }
  }
  return {
    step,
    stepAt: (t) => (tripletBeats.has(beatOf(t)[0]) ? TRIPLET : step),
    snap(t) {
      const [start, length] = beatOf(t);
      const s = tripletBeats.has(start) ? TRIPLET : step;
      return start + Math.min(length, Math.floor((t - start) / s + 0.5) * s);
    },
  };
}

// 丸めたうえで、単声部（同時発音は和音）にそろえる
function makeEvents(notes, quantizer, melody) {
  const grouped = new Map();
  for (const [start, end, pitch, lyric] of notes) {
    const qStart = quantizer.snap(start);
    let qEnd = quantizer.snap(end);
    if (qEnd <= qStart) qEnd = quantizer.snap(qStart + quantizer.stepAt(qStart));
    if (qEnd > qStart) {
      if (!grouped.has(qStart)) grouped.set(qStart, []);
      grouped.get(qStart).push([pitch, qEnd, lyric]);
    }
  }

  const events = [...grouped.keys()].sort((a, b) => a - b).map((start) => {
    let chord = grouped.get(start).sort((a, b) => b[0] - a[0] || b[1] - a[1] || (a[2] < b[2] ? 1 : a[2] > b[2] ? -1 : 0));
    if (melody) chord = chord.slice(0, 1);
    return {
      start,
      end: Math.max(...chord.map((c) => c[1])),
      pitches: [...new Set(chord.map((c) => c[0]))].sort((a, b) => a - b),
      lyric: chord.find((c) => c[2])?.[2] ?? "",
      slurStart: false,
      slurStop: false,
    };
  });

  for (let i = 0; i + 1 < events.length; i++) {
    const current = events[i];
    const gap = events[i + 1].start - current.end;
    // 重なりは次の音の頭で切り、ごく短いすき間は休符にせず埋める
    if (gap < 0 || (gap > 0 && gap <= div(quantizer.step, 2)) || (gap === quantizer.step && gap === 3)) {
      current.end = events[i + 1].start;
    }
  }
  return events;
}

function markSlurs(events) {
  let head = null;
  let previous = null;
  for (const event of [...events, null]) {
    const extendsPrevious = event && event.lyric === "-" && previous && previous.end === event.start;
    if (extendsPrevious) {
      head = head ?? previous;
    } else if (head) {
      head.slurStart = true;
      previous.slurStop = true;
      head = null;
    }
    previous = event;
  }
}

// ---- 音価への分割

function splitSpan(measure, tripletBeats, pos, end, rest) {
  const beat = measure.beat;
  const result = [];
  while (pos < end) {
    const index = div(pos, beat);
    const beatStart = index * beat;
    const beatEnd = Math.min(measure.length, beatStart + beat);
    if (tripletBeats.has(index)) {
      let duration = Math.min(end, beatEnd) - pos;
      let triplet = false;
      if (duration !== Q) {
        if (duration !== TRIPLET && duration !== TRIPLET * 2) duration = TRIPLET;
        triplet = true;
      }
      result.push([pos, duration, triplet]);
      pos += duration;
      continue;
    }

    let limit = end;
    const later = [...tripletBeats].map((i) => i * beat).filter((p) => p > pos);
    if (later.length) limit = Math.min(limit, ...later);
    const offset = pos - beatStart;
    let chosen = null;
    for (const value of BINARY_VALUES) {
      if (value > limit - pos) continue;
      if (rest && value >= 48 && pos % value) continue;
      if (rest && (value === 72 || value === 18 || value === 9)) continue;
      if (offset === 0) {
        if (measure.compound && value > beat && value % beat) continue;
        chosen = value;
        break;
      }
      if (pos + value <= beatEnd) {
        chosen = value;
        break;
      }
      // 8分裏から始まる4分音符（シンコペーション）はそのまま書く
      const middle = div(measure.length, 2);
      const crossesMiddle = measure.num === 4 && pos < middle && middle < pos + value;
      if (!rest && beat === Q && offset === Q / 2 && value === Q && !crossesMiddle) {
        chosen = value;
        break;
      }
    }
    const value = chosen ?? (TYPES[limit - pos] ? limit - pos : 3);
    result.push([pos, value, false]);
    pos += value;
  }
  return result;
}

function measurePieces(measure, events) {
  const overlapping = events.filter((e) => e.start < measure.end && e.end > measure.start);
  if (!overlapping.length) return [];
  const beat = measure.beat;
  const tripletBeats = new Set();
  for (const e of overlapping) {
    for (const t of [e.start, e.end]) {
      const rel = t - measure.start;
      if (rel >= 0 && rel < measure.length && !measure.compound && (rel % beat === TRIPLET || rel % beat === TRIPLET * 2)) {
        tripletBeats.add(div(rel, beat));
      }
    }
  }

  const pieces = [];
  const addSpan = (a, b, event) => {
    const spans = splitSpan(measure, tripletBeats, a, b, event === null);
    spans.forEach(([start, duration, triplet], i) => {
      const piece = { start, duration, event, triplet, tieStart: false, tieStop: false, beam: "", tuplet: "" };
      if (event) {
        piece.tieStop = i > 0 || event.start < measure.start;
        piece.tieStart = i < spans.length - 1 || event.end > measure.end;
      }
      pieces.push(piece);
    });
  };

  let cursor = 0;
  for (const event of overlapping) {
    const a = Math.max(0, event.start - measure.start);
    const b = Math.min(measure.length, event.end - measure.start);
    if (a > cursor) addSpan(cursor, a, null);
    addSpan(a, b, event);
    cursor = b;
  }
  if (cursor < measure.length) addSpan(cursor, measure.length, null);

  // 連桁（拍ごと）と3連符の括弧
  for (let index = 0; index < div(measure.length + beat - 1, beat); index++) {
    const inBeat = pieces.filter((p) => div(p.start, beat) === index);
    if (tripletBeats.has(index)) {
      const triple = inBeat.filter((p) => p.triplet);
      if (triple.length > 1) {
        triple[0].tuplet = "start";
        triple.at(-1).tuplet = "stop";
      }
    }
    let run = [];
    for (const piece of [...inBeat, null]) {
      const short = piece && piece.event && piece.duration < Q && !(piece.triplet && piece.duration === TRIPLET * 2);
      if (short) {
        run.push(piece);
        continue;
      }
      if (run.length > 1) {
        run[0].beam = "begin";
        run.at(-1).beam = "end";
        for (const middle of run.slice(1, -1)) middle.beam = "continue";
      }
      run = [];
    }
  }
  return pieces;
}

// ---- 調・音名

export function estimateKey(notes) {
  const histogram = new Array(12).fill(0);
  for (const [start, end, pitch] of notes) histogram[pitch % 12] += end - start;
  if (!histogram.some(Boolean)) return 0;
  const mean = sum(histogram) / 12;

  const correlation = (profile, tonic) => {
    const profileMean = sum(profile) / 12;
    const pairs = profile.map((value, i) => [histogram[(tonic + i) % 12] - mean, value - profileMean]);
    const denominator = Math.sqrt(sum(pairs.map(([a]) => a * a)) * sum(pairs.map(([, b]) => b * b)));
    return denominator ? sum(pairs.map(([a, b]) => a * b)) / denominator : 0;
  };

  let best = [-Infinity, 0];
  const consider = (score, tonic) => {
    if (score > best[0] || (score === best[0] && tonic > best[1])) best = [score, tonic];
  };
  for (let tonic = 0; tonic < 12; tonic++) {
    consider(correlation(MAJOR_PROFILE, tonic), tonic);
    consider(correlation(MINOR_PROFILE, tonic), (tonic + 3) % 12);
  }
  const fifths = (best[1] * 7) % 12;
  return fifths > 6 ? fifths - 12 : fifths;
}

function keyAlters(fifths) {
  const alters = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 };
  if (fifths > 0) for (const step of SHARP_ORDER.slice(0, fifths)) alters[step] = 1;
  if (fifths < 0) for (const step of [...SHARP_ORDER].reverse().slice(0, -fifths)) alters[step] = -1;
  return alters;
}

function spell(pitch, fifths) {
  const pc = pitch % 12;
  let found = Object.entries(keyAlters(fifths)).find(([step, alter]) => (STEP_PC[step] + alter + 12) % 12 === pc);
  if (!found) found = (fifths < 0 || (fifths === 0 && (pc === 3 || pc === 10)) ? FLAT_NAMES : SHARP_NAMES)[pc];
  const [step, alter] = found;
  return [step, alter, div(pitch - alter, 12) - 1];
}

// ---- MusicXML

const escapeXml = (value) =>
  String(value)
    .replace(/[\x00-\x1f]/g, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

const formatNumber = (value) => String(Number(value.toPrecision(6)));

function padLyric(raw) {
  const chars = [...raw.replaceAll(LYRIC_FILLER, "")];
  const wide = chars.filter((c) => c.codePointAt(0) > 0x24f).length;
  return chars.join("") + LYRIC_FILLER.repeat(wide + div(chars.length - wide, 3));
}

function clefXml(clef, pitches) {
  if (clef === "auto") {
    const sorted = [...pitches].sort((a, b) => a - b);
    const half = sorted.length >> 1;
    const median = sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
    clef = sorted.length && median < 55 ? "bass" : "treble";
  }
  if (clef === "bass") return "<clef><sign>F</sign><line>4</line></clef>";
  const octave = clef === "treble8" ? "<clef-octave-change>-1</clef-octave-change>" : "";
  return `<clef><sign>G</sign><line>2</line>${octave}</clef>`;
}

function noteXml(piece, fifths, state, settings) {
  let [type, dots] = TYPES[piece.duration] ?? ["quarter", 0];
  if (piece.triplet) [type, dots] = [piece.duration === TRIPLET ? "eighth" : "quarter", 0];
  const event = piece.event;
  const pitches = event ? event.pitches : [null];

  return pitches.map((pitch, i) => {
    const parts = ["<note>"];
    let accidental = "";
    const notations = [];
    if (i) parts.push("<chord/>");
    if (pitch === null) {
      parts.push("<rest/>");
    } else {
      const [step, alter, octave] = spell(pitch, fifths);
      parts.push(`<pitch><step>${step}</step>${alter ? `<alter>${alter}</alter>` : ""}<octave>${octave}</octave></pitch>`);
      if (!piece.tieStop) {
        const key = `${step}${octave}`;
        if ((state.get(key) ?? keyAlters(fifths)[step]) !== alter) accidental = `<accidental>${ACCIDENTALS[alter]}</accidental>`;
        state.set(key, alter);
      }
    }
    parts.push(`<duration>${piece.duration}</duration>`);
    if (pitch !== null) {
      if (piece.tieStop) {
        parts.push('<tie type="stop"/>');
        notations.push('<tied type="stop"/>');
      }
      if (piece.tieStart) {
        parts.push('<tie type="start"/>');
        notations.push('<tied type="start"/>');
      }
    }
    parts.push(`<voice>1</voice><type>${type}</type>${"<dot/>".repeat(dots)}${accidental}`);
    if (piece.triplet) {
      parts.push("<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>");
    }
    if (piece.beam && !i) parts.push(`<beam number="1">${piece.beam}</beam>`);
    if (!i) {
      if (piece.tuplet) notations.push(`<tuplet type="${piece.tuplet}"/>`);
      if (event && settings.melisma === "slur") {
        if (event.slurStart && !piece.tieStop) notations.push('<slur type="start" number="1"/>');
        if (event.slurStop && !piece.tieStart) notations.push('<slur type="stop" number="1"/>');
      }
    }
    if (notations.length) parts.push(`<notations>${notations.join("")}</notations>`);
    if (!i && event && settings.showLyrics && !piece.tieStop) {
      let lyric = event.lyric;
      if (lyric === "-") lyric = settings.melisma === "mark" ? "ー" : "";
      // 歌声合成では「を」を「うぉ」と入力することが多いので、譜面では「を」に戻す
      lyric = lyric.replaceAll("うぉ", "を");
      if (lyric) parts.push(`<lyric><syllabic>single</syllabic><text>${escapeXml(padLyric(lyric))}</text></lyric>`);
    }
    parts.push("</note>");
    return parts.join("");
  }).join("");
}

function tempoMarks(tempos, measures) {
  const starts = measures.map((m) => m.start);
  const perMeasure = new Map();
  for (const [time, bpm] of tempos) perMeasure.set(lastAtOrBefore(starts, time + 1), bpm);
  const shown = new Map();
  let last = null;
  for (const [index, bpm] of [...perMeasure].sort((a, b) => a[0] - b[0])) {
    if (last === null || Math.abs(bpm - last) >= 3) {
      shown.set(index, bpm);
      last = bpm;
    }
  }
  return shown;
}

export function buildMusicXml(song, options) {
  const settings = { ...DEFAULT_SETTINGS, ...options };
  let tracks = settings.trackIndices.filter((i) => i >= 0 && i < song.tracks.length).map((i) => song.tracks[i]);
  if (!tracks.length) throw new LoadError("譜面にするパートを選んでください。");
  if (settings.melody) tracks = tracks.slice(0, 1);

  const scale = Q / song.ppq;
  let partsNotes = tracks.map((t) => t.notes.map((n) => [n.start * scale, n.end * scale, n.pitch, n.lyric]));
  const timeSigs = settings.timeSig ? [[0, ...settings.timeSig]] : song.timeSigs.map(([t, n, d]) => [t * scale, n, d]);
  let tempos = song.tempos.map(([t, bpm]) => [t * scale, bpm]);
  const extreme = (pick, column, initial) =>
    partsNotes.reduce((acc, notes) => notes.reduce((a, n) => pick(a, n[column]), acc), initial);
  let measures = buildMeasures(timeSigs, extreme(Math.max, 1, 0));

  let firstNumber = 1;
  if (settings.trimLeading) {
    const first = extreme(Math.min, 0, Infinity);
    const skipped = measures.filter((m) => m.end <= first + 3);
    if (skipped.length) {
      const offset = skipped.at(-1).end;
      partsNotes = partsNotes.map((notes) => notes.map(([s, e, p, l]) => [Math.max(0, s - offset), e - offset, p, l]));
      measures = measures.slice(skipped.length).map((m) => makeMeasure(m.start - offset, m.length, m.num, m.den));
      if (settings.measureNumbers === "file") firstNumber += skipped.length;
      const current = tempos.filter(([t]) => t <= offset).map(([, bpm]) => bpm);
      tempos = [
        ...(current.length ? [[0, current.at(-1)]] : []),
        ...tempos.filter(([t]) => t > offset).map(([t, b]) => [t - offset, b]),
      ];
    }
  }

  const fifths = settings.keyFifths ?? song.keyFifths
    ?? estimateKey(partsNotes.filter((_, i) => !tracks[i].isDrum).flat());

  const grid = settings.grid || chooseGrid(partsNotes.flat().flatMap((n) => [n[0], n[1]]), settings.triplets);
  const partsEvents = partsNotes.map((notes) => {
    const quantizer = makeQuantizer(measures, notes.flatMap((n) => [n[0], n[1]]), grid, settings.triplets);
    return makeEvents(notes, quantizer, settings.melody);
  });
  const lastEnd = partsEvents.reduce((acc, events) => events.reduce((a, e) => Math.max(a, e.end), acc), 0);
  while (measures.at(-1).end < lastEnd) {
    const m = measures.at(-1);
    measures.push(makeMeasure(m.end, m.length, m.num, m.den));
  }

  const marks = settings.showTempo ? tempoMarks(tempos, measures) : new Map();

  const xml = ['<?xml version="1.0" encoding="UTF-8"?>', '<score-partwise version="4.0">'];
  xml.push(`<work><work-title>${escapeXml(settings.title)}</work-title></work><identification>`);
  if (settings.composer) xml.push(`<creator type="composer">${escapeXml(settings.composer)}</creator>`);
  if (settings.lyricist) xml.push(`<creator type="lyricist">${escapeXml(settings.lyricist)}</creator>`);
  xml.push("</identification>");
  for (const [kind, justify, valign, value] of [
    ["title", "center", "top", settings.title],
    ["lyricist", "left", "bottom", settings.lyricist],
    ["composer", "right", "bottom", settings.composer],
  ]) {
    if (value) {
      xml.push(`<credit page="1"><credit-type>${kind}</credit-type><credit-words justify="${justify}" `
        + `valign="${valign}">${escapeXml(value)}</credit-words></credit>`);
    }
  }
  xml.push("<part-list>");
  tracks.forEach((track, i) => {
    const name = tracks.length === 1 ? "" : escapeXml(padLyric(track.name));
    xml.push(`<score-part id="P${i + 1}"><part-name>${name}</part-name></score-part>`);
  });
  xml.push("</part-list>");

  partsEvents.forEach((events, partIndex) => {
    markSlurs(events);
    xml.push(`<part id="P${partIndex + 1}">`);
    let previousSig = "";
    let eventIndex = 0;
    measures.forEach((measure, number) => {
      xml.push(`<measure number="${number + firstNumber}">`);
      const attributes = [];
      if (number === 0) attributes.push(`<divisions>${Q}</divisions><key><fifths>${fifths}</fifths></key>`);
      const sig = `${measure.num}/${measure.den}`;
      if (sig !== previousSig) {
        previousSig = sig;
        attributes.push(`<time><beats>${measure.num}</beats><beat-type>${measure.den}</beat-type></time>`);
      }
      if (number === 0) attributes.push(clefXml(settings.clef, events.flatMap((e) => e.pitches)));
      if (attributes.length) xml.push(`<attributes>${attributes.join("")}</attributes>`);
      if (partIndex === 0 && marks.has(number)) {
        const bpm = formatNumber(marks.get(number));
        xml.push('<direction placement="above"><direction-type>'
          + `<words font-weight="bold">♩ = ${bpm}</words></direction-type><sound tempo="${bpm}"/></direction>`);
      }

      while (eventIndex < events.length && events[eventIndex].end <= measure.start) eventIndex++;
      const window = [];
      for (let j = eventIndex; j < events.length && events[j].start < measure.end; j++) window.push(events[j]);
      const pieces = measurePieces(measure, window);
      if (!pieces.length) {
        xml.push(`<note><rest measure="yes"/><duration>${measure.length}</duration><voice>1</voice></note>`);
      }
      const state = new Map();
      for (const piece of pieces) xml.push(noteXml(piece, fifths, state, settings));
      if (number === measures.length - 1) {
        xml.push('<barline location="right"><bar-style>light-heavy</bar-style></barline>');
      }
      xml.push("</measure>");
    });
    xml.push("</part>");
  });
  xml.push("</score-partwise>");
  return xml.join("");
}
