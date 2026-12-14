"use strict";
let pdfHost,
  pdfReader = null,
  pdfModule = null;
const pdfChunk = 65536;
function pdfMode(state) {
  if (!state?.pdf) return null;
  if (state.showPdfQuote) return "reflow";
  return state.pdf.reflow &&
    (state.pdf.choice === "default" ? state.pdf.default : state.pdf.choice) ===
      "reflow"
    ? "reflow"
    : "original";
}
function resetPdfControls() {
  closePdf();
  $("pdfHits").replaceChildren();
  $("pdfOutline").replaceChildren();
  delete $("pdfOutline").dataset.book;
  $("pdfQuery").value =
    $("pdfSearchStatus").textContent =
    $("pdfStatus").textContent =
      "";
  $("pdfSearch").open = false;
  $("pdfZoom").querySelector('[value="page"]')?.remove();
  $("pdfZoom").value = "1";
}
function closePdf() {
  const view = pdfReader;
  pdfReader = null;
  if (view) {
    clearPdfFigures(view);
    view.abort.abort();
    view.search?.abort();
    view.render?.cancel();
    view.layer?.cancel();
    view.task?.destroy().catch(() => {});
  }
  $("pdfCanvasArea").replaceChildren();
}
async function pdfEngine() {
  if (!pdfModule) {
    const lib = await import("/pdfjs/6.5.438/lib/pdf.min.mjs");
    lib.GlobalWorkerOptions.workerSrc = "/pdfjs/6.5.438/lib/pdf.worker.min.mjs";
    pdfModule = lib;
  }
  return pdfModule;
}
async function openOnlinePdf(view) {
  const lib = await pdfEngine(),
    { book } = view.state;
  const url = root + "/books/" + encodeURIComponent(book.id) + "/content";
  const account = token;
  const headers = { Authorization: "Bearer " + account };
  async function read(extra = {}) {
    if (view.abort.signal.aborted || token !== account)
      throw Error("PDF 阅读已结束");
    const r = await fetch(url, {
      ...extra,
      headers: { ...headers, ...extra.headers },
      signal: view.abort.signal,
      cache: "no-store",
    });
    if (!r.ok)
      throw Error(
        r.status === 401
          ? "登录已到期，请重新登录"
          : "PDF 原件不可用，请核对书库并重扫。",
      );
    return r;
  }
  const meta = await read({ method: "HEAD" });
  const length = Number(meta.headers.get("content-length"));
  if (
    !Number.isSafeInteger(length) ||
    length <= 0 ||
    meta.headers.get("accept-ranges") !== "bytes"
  )
    throw Error("PDF 内容长度或分段读取不可用。");
  return pdfFromRanges(view, lib, length, async (begin, end) => {
    const response = await read({
      headers: { Range: "bytes=" + begin + "-" + (end - 1) },
    });
    if (
      response.status !== 206 ||
      response.headers.get("content-range") !==
        "bytes " + begin + "-" + (end - 1) + "/" + length
    )
      throw Error("PDF 分段响应不完整，请核对服务器和代理。");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== end - begin) throw Error("PDF 分段长度不符");
    return bytes;
  });
}
function pdfFromRanges(view, lib, length, getRange, worker) {
  let reject;
  const failed = new Promise((_, r) => {
    reject = r;
  });
  class Transport extends lib.PDFDataRangeTransport {
    requestDataRange(begin, end) {
      getRange(begin, end)
        .then((bytes) => {
          if (!view.abort.signal.aborted) this.onDataRange(begin, bytes);
        })
        .catch((e) => {
          reject(e);
          if (!view.abort.signal.aborted) {
            view.error = e;
            if (!view.strip) $("pdfStatus").textContent = e.message;
            view.task?.destroy().catch(() => {});
          }
        });
    }
    abort() {
      view.abort.abort();
    }
  }
  view.task = lib.getDocument({
    worker,
    range: new Transport(length, null),
    rangeChunkSize: pdfChunk,
    disableStream: true,
    disableAutoFetch: true,
    maxImageSize: view.thumbnail ? 24000000 : -1,
    isEvalSupported: false,
    enableXfa: false,
    cMapUrl: "/pdfjs/6.5.438/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/pdfjs/6.5.438/standard_fonts/",
    wasmUrl: "/pdfjs/6.5.438/wasm/",
    iccUrl: "/pdfjs/6.5.438/iccs/",
  });
  return Promise.race([view.task.promise, failed]);
}
function highlightPdf(layer, query, occurrence = 0) {
  if (!query) return;
  const spans = Array.from(layer.querySelectorAll("span")).filter(
    (s) => s.firstChild?.nodeType === Node.TEXT_NODE,
  );
  let text = "",
    offsets = [];
  for (const span of spans) {
    offsets.push(text.length);
    text += span.textContent;
  }
  let at = -1;
  for (let n = 0; n <= occurrence; n++) {
    at = text.indexOf(query, at + 1);
    if (at < 0) return;
  }
  const end = at + query.length;
  const a = offsets.findLastIndex((n) => n <= at),
    b = offsets.findLastIndex((n) => n < end);
  if (a < 0 || b < 0) return;
  const r = document.createRange();
  r.setStart(spans[a].firstChild, at - offsets[a]);
  r.setEnd(spans[b].firstChild, end - offsets[b]);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
  spans[a].scrollIntoView({ block: "center" });
}
function pdfView(state) {
  if (!pdfReader || pdfReader.state !== state || pdfReader.error) {
    closePdf();
    const view = {
      state,
      regionCache: new Map(),
      cropTasks: new Set(),
      abort: new AbortController(),
      serial: 0,
    };
    pdfReader = view;
    view.ready = pdfHost.open(view);
  }
  return pdfReader;
}
// Render the inspection copy from the same PDF page. The regular canvas
// and selectable text layer remain in place behind the dialog.
function comicDetail(page,viewport,canvas,signal){
  const {width,height}=viewport;
  const ratio=Math.min(Math.max(3,devicePixelRatio*2),4096/Math.max(width,height),
    Math.sqrt(8_000_000/(width*height)));
  if(width*ratio<=canvas.width+1)return;
  const detail=document.createElement("canvas");
  detail.width=Math.max(1,Math.round(width*ratio));
  detail.height=Math.max(1,Math.round(height*ratio));
  const task=page.render({canvas:detail,viewport,transform:[ratio,0,0,ratio,0,0],
    annotationMode:pdfModule.AnnotationMode.DISABLE});
  const cancel=()=>task.cancel();
  signal.addEventListener("abort",cancel,{once:true});
  task.promise.then(()=>{
    if(signal.aborted || !canvas.isConnected)return;
    canvas.width=detail.width;
    canvas.height=detail.height;
    canvas.getContext("2d").drawImage(detail,0,0);
  }).catch(()=>{/* Keep the already decoded preview on cancellation or failure. */})
    .finally(()=>{signal.removeEventListener("abort",cancel);detail.width=detail.height=0;});
}
function pdfScale(surface,original){
  const width=Math.max(160,surface.clientWidth-4)/original.width;
  const zoom=$("pdfZoom").value;
  return Math.min(zoom==="page" ? Math.min(width,Math.max(1,surface.clientHeight-4)/original.height)
    : width*Number(zoom),4096/Math.max(original.width,original.height));
}
async function paintPdf(state, target) {
  if (pdfMode(state) !== "original") return;
  const view = pdfView(state);
  clearPdfFigures(view);
  const serial = ++view.serial,
    number = state.page;
  const current = () =>
    pdfReader === view && serial === view.serial && pdfHost.state() === state;
  view.render?.cancel();
  view.layer?.cancel();
  $("pdfStatus").textContent = "正在绘制第 " + (number + 1) + " 页…";
  try {
    const doc = await view.ready;
    if (!current()) return;
    const page = await doc.getPage(number + 1),
      original = page.getViewport({ scale: 1 });
    if (!current()) return;
    if (doc.numPages !== state.book.pages)
      throw Error("PDF 原件和已有索引页数不一致。");
    const surface = $("pdfScroll");
    const fit = $("pdfZoom").value === "page";
    const scale=pdfScale(surface,original);
    const density=devicePixelRatio || 1;
    const viewport = page.getViewport({ scale });
    const paper = document.createElement("div");
    paper.className = "pdfPaper";
    paper.style.width = viewport.width + "px";
    paper.style.height = viewport.height + "px";
    paper.style.setProperty(
      "--total-scale-factor",
      String(scale * page.userUnit),
    );
    paper.style.setProperty("--scale-factor", String(scale));
    const canvas = document.createElement("canvas"),
      layer = document.createElement("div");
    layer.className = "pdfTextLayer";
    canvas.setAttribute("aria-label", "PDF 原页 " + (number + 1));
    canvas.dataset.loading="1";
    const ratio = Math.min(
      density, 2,
      4096 / Math.max(viewport.width, viewport.height),
    );
    canvas.width = Math.max(1, Math.round(viewport.width * ratio));
    canvas.height = Math.max(1, Math.round(viewport.height * ratio));
    // Resizing can replace the canvas between a tap and its delayed action.
    // Share an identity only for consecutive renders of this exact page.
    if(view.shownPage!==number)view.pageIdentity={};
    canvas.pageIdentity=view.pageIdentity;
    paper.append(canvas, layer);
    $("pdfCanvasArea").replaceChildren(paper);
    if ($("reader").classList.contains("comicPage") && (view.shownPage!==number || fit)) {
      surface.scrollTo(0,0);
    }
    view.shownPage=number;
    view.render = page.render({
      canvas,
      viewport,
      transform: [ratio, 0, 0, ratio, 0, 0],
      annotationMode: pdfModule.AnnotationMode.DISABLE,
    });
    view.layer = new pdfModule.TextLayer({
      textContentSource: page.streamTextContent(),
      container: layer,
      viewport,
    });
    await Promise.all([view.render.promise, view.layer.render()]);
    if (!current()) return;
    $("pdfStatus").textContent = $("reader").classList.contains("comicPage") || layer.textContent.trim()
      ? ""
      : "此页没有文字层，可在原页查看扫描图像。";
    delete canvas.dataset.loading;
    // Keep the current raster and text selection if hiding or showing
    // the comic controls did not change the fitted dimensions.
    view.fits=()=>fit && current() && canvas.isConnected && state.page===number &&
      $("pdfZoom").value==="page" && pdfScale(surface,original)===scale &&
      (devicePixelRatio || 1)===density;
    if ($("reader").classList.contains("comicPage"))
      canvas.sharpenComic=(copy,signal)=>comicDetail(page,viewport,copy,signal);
    if (target?.pdfQuery)
      highlightPdf(layer, target.pdfQuery, target.occurrence);
  } catch (e) {
    if (current()) {
      view.error = e;
      $("pdfStatus").textContent = view.error.message || "PDF 原页读取失败";
      throw e;
    }
  }
}
async function displayPdf(state, target) {
  const mode = pdfMode(state),
    original = mode === "original";
  $("pdfControls").hidden = !mode;
  $("pdfScroll").hidden = $("pdfSearch").hidden = !original;
  $("text").hidden = original;
  pdfHost.controls(original);
  const zoom=$("pdfZoom");
  const full=zoom.querySelector('[value="page"]');
  const comic=$("reader").classList.contains("comicPage");
  if (original && comic && !full) {
    zoom.prepend(new Option("适合整页","page"));
    zoom.value="page";
  } else if ((!original || !comic) && full) {
    if (zoom.value==="page") zoom.value="1";
    full.remove();
  }
  $("pdfOriginalTools").hidden = !original;
  if (!mode) {
    if (pdfReader) closePdf();
    return;
  }
  $("pdfMode").value = state.showPdfQuote ? "reflow" : state.pdf.choice;
  $("pdfMode").querySelector('[value="default"]').textContent =
    "跟随全站（" +
    (state.pdf.default === "reflow" ? "文字重排" : "原版页面") +
    "）";
  $("pdfMode").querySelector('[value="reflow"]').disabled = !state.pdf.reflow;
  $("pdfPage").max = state.book.pages;
  $("pdfPage").value = state.page + 1;
  if ($("pdfOutline").dataset.book !== state.book.id) {
    $("pdfOutline").replaceChildren(
      new Option("选择书签", ""),
      ...state.pdf.outline.map(
        (e) => new Option("　".repeat(Math.min(e.depth, 6)) + e.title, e.page),
      ),
    );
    $("pdfOutline").dataset.book = state.book.id;
  }
  $("pdfOutlineLabel").hidden = !state.pdf.outline.length;
  if (!original) {
    paintPdfFigures(state).catch((error) =>
      pdfHost.notice(error.message, true),
    );
    return;
  }
  await paintPdf(state, target);
}
async function searchOriginal() {
  const view = pdfReader,
    q = $("pdfQuery").value.trim();
  if (!view || !q) return;
  view.search?.abort();
  const ctrl = new AbortController();
  view.search = ctrl;
  const list = $("pdfHits");
  list.replaceChildren();
  let count = 0;
  try {
    const doc = await view.ready;
    for (let n = 1; n <= doc.numPages; n++) {
      if (ctrl.signal.aborted || pdfReader !== view) return;
      $("pdfSearchStatus").textContent =
        "正在查找第 " + n + " / " + doc.numPages + " 页";
      const p = await doc.getPage(n),
        content = await p.getTextContent();
      if (ctrl.signal.aborted || pdfReader !== view) return;
      const text = content.items.map((i) => i.str || "").join("");
      let at = -1,
        occurrence = 0;
      while ((at = text.indexOf(q, at + 1)) >= 0 && count < 150) {
        const hit = { pdfQuery: q, occurrence: occurrence++ };
        const a = button(
          "第 " +
            n +
            " 页 · " +
            text.slice(Math.max(at - 10, 0), at + q.length + 12),
          async () => {
            ctrl.abort();
            await pdfHost.turn(n - 1, 0, hit);
          },
        );
        list.append(a);
        count++;
      }
      if (count >= 150) break;
    }
    if (!ctrl.signal.aborted)
      $("pdfSearchStatus").textContent =
        count >= 150 ? "已列出前 150 处匹配" : "找到 " + count + " 处匹配";
  } catch (e) {
    if (!ctrl.signal.aborted) $("pdfSearchStatus").textContent = e.message;
  }
}
function initPdf(host) {
  pdfHost = host;
  $("pdfMode").onchange = () =>
    host.run(async () => {
      const state = host.state();
      state.showPdfQuote = false;
      await host.mode(state, $("pdfMode").value);
      await displayPdf(state);
    });
  $("pdfZoom").onchange = () => host.run(() => paintPdf(host.state()));
  $("pdfTurn").onclick = () =>
    host.run(() => {
      const n = Number($("pdfPage").value);
      if (n >= 1 && n <= host.state().book.pages && Number.isInteger(n))
        return host.turn(n - 1);
      throw Error("请输入书内页码");
    });
  $("pdfOutline").onchange = () =>
    host.run(
      () =>
        $("pdfOutline").value !== "" &&
        host.turn(Number($("pdfOutline").value)),
    );
  $("pdfSearchGo").onclick = () => searchOriginal();
  $("pdfSearchStop").onclick = () => {
    pdfReader?.search?.abort();
    $("pdfSearchStatus").textContent = "查找已停止";
  };
  let resizeTimer;
  function resized() {
    clearTimeout(resizeTimer);
    if (pdfReader)
      resizeTimer = setTimeout(() => {
        if (!pdfReader)return;
        const original=pdfMode(pdfReader.state)==="original";
        if (original && $("reader").classList.contains("comicPage") && pdfReader.fits?.())return;
        (original
          ? paintPdf(pdfReader.state)
          : paintPdfFigures(pdfReader.state)
        ).catch((e) => host.notice(e.message, true));
      }, 180);
  }
  window.addEventListener("resize",resized);
  // Focus mode, the mini player and Android insets can change the drawing
  // area even when the browser window keeps the same dimensions.
  if(window.ResizeObserver)new ResizeObserver(()=>{
    if($("reader").classList.contains("comicPage") && $("pdfZoom").value==="page"
       && !$("pdfScroll").hidden && $("pdfScroll").clientHeight>0)resized();
  }).observe($("pdfScroll"));
}
