// 楽譜の組版（Verovio）は重いので、画面を止めないようWorkerで動かす
/* global verovio */
importScripts("../vendor/verovio-toolkit-wasm.js");

const ready = new Promise((resolve) => {
  if (verovio.module.calledRun) resolve();
  else verovio.module.onRuntimeInitialized = resolve;
});
let toolkit = null;

onmessage = async ({ data: { id, xml, options } }) => {
  try {
    await ready;
    toolkit ??= new verovio.toolkit();
    toolkit.setOptions(options);
    if (!toolkit.loadData(xml)) throw new Error("譜面の組版に失敗しました。");
    const pages = [];
    for (let page = 1; page <= toolkit.getPageCount(); page++) pages.push(toolkit.renderToSVG(page));
    postMessage({ id, pages });
  } catch (error) {
    postMessage({ id, error: String(error?.message ?? error) });
  }
};
