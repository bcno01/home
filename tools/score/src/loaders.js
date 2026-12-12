import { loadMidi } from "./midi.js";
import { LoadError } from "./model.js";
import { loadCcs, loadSvp, loadUst, loadVpr, loadVsqx } from "./vocal.js";

const LOADERS = {
  mid: loadMidi,
  midi: loadMidi,
  svp: loadSvp,
  vsqx: loadVsqx,
  vpr: loadVpr,
  ust: loadUst,
  ccs: loadCcs,
};

export const VOCAL_EXTENSIONS = new Set(["svp", "vsqx", "vpr", "ust", "ccs"]);
export const MAX_BYTES = 20 * 1024 * 1024;

export const extensionOf = (name) => name.slice(name.lastIndexOf(".") + 1).toLowerCase();

export async function loadSong(buffer, fileName) {
  const loader = LOADERS[extensionOf(fileName)];
  if (!loader) throw new LoadError("対応していない形式です。MIDI、SVP、VSQX、VPR、UST、CCSを選んでください。");
  if (buffer.byteLength > MAX_BYTES) throw new LoadError("ファイルが大きすぎます（20MBまで）。");
  try {
    return await loader(buffer, fileName);
  } catch (error) {
    if (error instanceof LoadError) throw error;
    throw new LoadError("ファイルを解析できませんでした。壊れているか、対応していない版の可能性があります。", {
      cause: error,
    });
  }
}
