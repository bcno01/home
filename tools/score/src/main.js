import { VOCAL_EXTENSIONS, extensionOf, loadSong } from "./loaders.js";
import { LoadError, hasLyrics } from "./model.js";
import { LYRIC_FILLER, buildMusicXml } from "./score.js";

// 用紙（幅mm, 高さmm）と譜面の大きさ（Verovioのunit）。デスクトップ版と同じ
const PAPERS = { "A4 縦": [210, 297], "A4 横": [297, 210], "B5 縦": [182, 257], "B4 縦": [257, 364] };
const SIZES = { 小: 7.5, 中: 9, 大: 10.5 };
const KEY_NAMES = {
  sharp: ["G / Em", "D / Bm", "A / F♯m", "E / C♯m", "B / G♯m", "F♯ / D♯m", "C♯ / A♯m"],
  flat: ["F / Dm", "B♭ / Gm", "E♭ / Cm", "A♭ / Fm", "D♭ / B♭m", "G♭ / E♭m", "C♭ / A♭m"],
};

const $ = (id) => document.getElementById(id);
const app = $("sm-app"); // 画面の状態(data-state / settings-open / dragging)を持つ
const PAGE_TITLE = document.title;
const settingsForm = $("settings");
const field = (name) => settingsForm.elements.namedItem(name);
const fileInput = $("file");

let song = null;
let fileTitle = "";
let timer = 0;

// ---- 組版（常に最新の依頼だけを処理する）

const worker = new Worker("src/engrave-worker.js");
let latestId = 0;
let busy = false;
let waiting = null;

function engrave(job) {
  waiting = job;
  if (busy || !waiting) return;
  busy = true;
  worker.postMessage(waiting);
  waiting = null;
}

worker.onmessage = ({ data }) => {
  busy = false;
  if (waiting) engrave(waiting);
  if (data.id !== latestId) return;
  if (data.error) showFailure(data.error);
  else showPages(data.pages);
};
worker.onerror = () => {
  busy = false;
  showFailure("楽譜を描く部品を読み込めませんでした。通信できる状態で再読み込みしてください。");
};

// ---- 設定と描画

function currentSettings() {
  const time = field("time").value;
  const key = field("key").value;
  return {
    title: field("title").value.trim(),
    lyricist: field("lyricist").value.trim(),
    composer: field("composer").value.trim(),
    trackIndices: [...$("tracks").querySelectorAll("input:checked")].map((i) => Number(i.value)),
    melody: field("mode").value === "melody",
    keyFifths: key === "" ? null : Number(key),
    timeSig: time ? time.split("/").map(Number) : null,
    grid: Number(field("grid").value),
    triplets: field("triplets").checked,
    clef: field("clef").value,
    showLyrics: field("showLyrics").checked,
    melisma: field("melisma").value,
    showTempo: field("showTempo").checked,
    trimLeading: field("trimLeading").checked,
    measureNumbers: field("measureNumbers").value,
  };
}

function schedule(delay = 350) {
  if (!song) return;
  clearTimeout(timer);
  $("save").disabled = true;
  timer = setTimeout(rebuild, delay);
}

function rebuild() {
  const id = ++latestId;
  const [width, height] = PAPERS[field("paper").value];
  try {
    const xml = buildMusicXml(song, currentSettings());
    $("status").textContent = "譜面を作っています…";
    engrave({
      id,
      xml,
      options: {
        pageWidth: width * 10,
        pageHeight: height * 10,
        unit: SIZES[field("size").value],
        lyricSize: (4.5 * Number(field("lyricSize").value)) / 100,
        scale: 40,
        pageMarginTop: 120,
        pageMarginBottom: 120,
        pageMarginLeft: 120,
        pageMarginRight: 120,
        breaks: "auto",
        header: "auto",
        footer: "none",
        svgViewBox: true,
      },
    });
  } catch (error) {
    showFailure(error instanceof LoadError ? error.message : `譜面を作れませんでした（${error.message}）`);
  }
}

function showPages(svgs) {
  const [width, height] = PAPERS[field("paper").value];
  const pages = svgs.map((svg, index) => {
    const page = document.createElement("div");
    page.className = "sm-page";
    page.style.aspectRatio = `${width} / ${height}`;
    page.innerHTML = svg.replaceAll(LYRIC_FILLER, "");
    if (index > 0) addPageNumber(page, index + 1);
    return page;
  });
  $("pages").replaceChildren(...pages);
  setPrintSize(width, height);
  $("status").textContent = "";
  $("save").disabled = false;
}

function addPageNumber(page, number) {
  const canvas = page.querySelector("svg.definition-scale");
  const [, , width, height] = canvas.getAttribute("viewBox").split(" ").map(Number);
  const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
  for (const [key, value] of [["x", width / 2], ["y", height - 450], ["text-anchor", "middle"], ["font-size", "320px"]]) {
    text.setAttribute(key, value);
  }
  text.textContent = number;
  canvas.append(text);
}

function setPrintSize(width, height) {
  let style = $("print-size");
  if (!style) {
    style = document.createElement("style");
    style.id = "print-size";
    document.head.append(style);
  }
  // 端数で白紙ページが増えないよう、高さをわずかに小さくする
  style.textContent = `@page { size: ${width}mm ${height}mm; margin: 0; }
    :root { --page-width: ${width}mm; --page-height: ${height - 0.5}mm; }`;
}

function showFailure(message) {
  $("pages").replaceChildren();
  $("status").textContent = message;
  $("save").disabled = true;
}

// ---- パートの一覧

function renderTracks(selected) {
  const melody = field("mode").value === "melody";
  const rows = song.tracks.flatMap((track, index) => {
    if (track.isDrum) return [];
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = melody ? "radio" : "checkbox";
    input.name = "track";
    input.value = index;
    input.checked = selected.includes(index);
    const text = document.createElement("span");
    const detail = document.createElement("small");
    detail.textContent = `${track.notes.length}音${hasLyrics(track) ? "、歌詞あり" : ""}`;
    text.append(track.name, detail);
    label.append(input, text);
    return [label];
  });
  $("tracks").replaceChildren(...rows);
}

const playable = () => song.tracks.map((_, i) => i).filter((i) => !song.tracks[i].isDrum);

function onModeChange() {
  const selected = currentSettings().trackIndices;
  const melody = field("mode").value === "melody";
  renderTracks(melody ? (selected.length ? selected.slice(0, 1) : playable().slice(0, 1)) : playable());
}

// ---- ファイルを開く

async function openFile(file) {
  if (!file) return;
  try {
    const loaded = await loadSong(await file.arrayBuffer(), file.name);
    if (loaded.tracks.every((t) => t.isDrum)) throw new LoadError("打楽器だけのファイルです。ドラム譜には対応していません。");
    song = loaded;
    fileTitle = file.name;
    $("file-name").textContent = file.name;

    for (const name of ["lyricist", "composer", "key", "time"]) field(name).value = "";
    field("title").value = song.title;

    const candidates = playable();
    const melody = VOCAL_EXTENSIONS.has(extensionOf(file.name)) || candidates.length <= 1;
    field("mode").value = melody ? "melody" : "full";
    const withLyrics = candidates.filter((i) => hasLyrics(song.tracks[i]));
    renderTracks(melody ? (withLyrics.length ? withLyrics : candidates).slice(0, 1) : candidates);

    app.dataset.state = "loaded";
    closeSettings();
    $("pages").replaceChildren();
    schedule(0);
  } catch (error) {
    console.warn(error.cause ?? error);
    $("error-message").textContent = error instanceof LoadError ? error.message : "ファイルを開けませんでした。";
    $("error").showModal();
  }
}

// ---- 画面の操作

function closeSettings() {
  app.classList.remove("settings-open");
  $("settings-toggle").setAttribute("aria-expanded", "false");
  $("settings-toggle").textContent = "設定";
}

$("settings-toggle").addEventListener("click", () => {
  const open = app.classList.toggle("settings-open");
  $("settings-toggle").setAttribute("aria-expanded", String(open));
  $("settings-toggle").textContent = open ? "譜面を見る" : "設定";
});

for (const button of document.querySelectorAll('[data-action="open"]')) {
  button.addEventListener("click", () => fileInput.click());
}
// iOSは独自の拡張子をacceptに並べると選べなくなるので、マウス操作の端末だけで絞り込む
if (matchMedia("(pointer: fine)").matches) fileInput.accept = ".mid,.midi,.svp,.vsqx,.vpr,.ust,.ccs";
fileInput.addEventListener("change", () => {
  openFile(fileInput.files[0]);
  fileInput.value = "";
});

const sharpFlat = [["", "自動"], [0, "調号なし（C / Am）"],
  ...KEY_NAMES.sharp.map((name, i) => [i + 1, `♯${i + 1}（${name}）`]),
  ...KEY_NAMES.flat.map((name, i) => [-i - 1, `♭${i + 1}（${name}）`])];
field("key").replaceChildren(...sharpFlat.map(([value, label]) => new Option(label, value)));

settingsForm.addEventListener("submit", (event) => event.preventDefault());
settingsForm.addEventListener("input", (event) => {
  if (event.target.name === "mode") onModeChange();
  schedule(event.target.type === "text" ? 600 : 100);
});

$("save").addEventListener("click", () => {
  closeSettings();
  // 保存するPDFのファイル名には、ページの題名が使われる
  document.title = currentSettings().title || fileTitle.replace(/\.[^.]*$/, "");
  window.print();
});
addEventListener("afterprint", () => (document.title = PAGE_TITLE));

// ---- ドラッグ＆ドロップ

let dragDepth = 0;
const hasFiles = (event) => event.dataTransfer?.types.includes("Files");
const endDrag = () => {
  dragDepth = 0;
  app.classList.remove("dragging");
};

addEventListener("dragenter", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragDepth++;
  app.classList.add("dragging");
});
addEventListener("dragover", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  const box = $("staff").getBoundingClientRect();
  if (!box.width) return;
  // 線と間（8分の1ずつ）の位置に吸い付かせる
  const y = Math.round(Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)) * 8) / 8;
  const x = Math.min(box.width - 30, Math.max(20, event.clientX - box.left));
  $("drag-note").style.top = `${y * 100}%`;
  $("drag-note").style.left = `${x}px`;
});
addEventListener("dragleave", (event) => {
  if (hasFiles(event) && --dragDepth <= 0) endDrag();
});
addEventListener("drop", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  endDrag();
  openFile(event.dataTransfer.files[0]);
});
