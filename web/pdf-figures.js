"use strict";

function clearPdfFigures(view) {
  view?.figureDialog?.close();
  for (const task of view?.cropTasks || []) task.cancel();
  for (const part of view?.figures?.parts || []) part.node.remove();
  if (view) view.figures = null;
}

// Canvases and buttons contain no text nodes. Inserting a crop does not change the
// Unicode offsets seen by search, speech, note painting or DOM Range.toString().
function restorePdfFigures() {
  const view = pdfReader,
    figures = view?.figures;
  if (
    !figures ||
    figures.page !== view.state.page ||
    pdfMode(view.state) !== "reflow" ||
    pdfHost.state() !== view.state
  )
    return;
  const article = $("text");
  if (
    !figures.parts.length ||
    figures.parts.every((p) => article.contains(p.node))
  )
    return;
  for (const part of figures.parts) part.node.remove();
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT),
    nodes = [];
  let count = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode,
      end = count + Array.from(node.data).length;
    nodes.push({ node, start: count, end });
    count = end;
  }
  let tail = null;
  for (const part of figures.parts.slice().reverse()) {
    const at = article.readerProjection?.view(part.region.anchor) ?? part.region.anchor;
    if (at === count) {
      article.insertBefore(part.node, tail);
      tail = part.node;
      continue;
    }
    const spot = nodes.find((n) => at >= n.start && at < n.end);
    if (!spot) continue;
    const offset = Array.from(spot.node.data)
      .slice(0, at - spot.start)
      .join("").length;
    const range = document.createRange();
    range.setStart(spot.node, offset);
    range.collapse(true);
    range.insertNode(part.node);
  }
}
async function renderPdfCrop(view, page, rect, canvas, width, pixels, signal) {
  const w = rect.r - rect.x,
    h = rect.b - rect.y;
  const scale = Math.min(
    Math.sqrt(pixels / (w * h)),
    4096 / Math.max(w, h),
    Math.max(1, width * Math.min(devicePixelRatio || 1, 2)) / w,
  );
  canvas.width = Math.max(1, Math.ceil(w * scale));
  canvas.height = Math.max(1, Math.ceil(h * scale));
  const task = page.render({
    canvas,
    viewport: page.getViewport({ scale }),
    transform: [1, 0, 0, 1, -rect.x * scale, -rect.y * scale],
    annotationMode: pdfModule.AnnotationMode.DISABLE,
  });
  view.cropTasks.add(task);
  const cancel = () => task.cancel();
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    await task.promise;
  } finally {
    signal?.removeEventListener("abort", cancel);
    view.cropTasks.delete(task);
  }
}
function enlargePdfFigure(view, page, part) {
  if (view.figureDialog?.open) return;
  const dialog = document.createElement("dialog"),
    bar = document.createElement("div"),
    label = document.createElement("strong"),
    close = document.createElement("button"),
    zoom = document.createElement("button"),
    scroll = document.createElement("div");
  dialog.className = "pdfFigureDialog";
  dialog.setAttribute("aria-label", part.label);
  label.textContent = part.label;
  close.textContent = "关闭";
  zoom.textContent = "再放大";
  bar.append(label, zoom, close);
  scroll.className = "pdfFigureViewport";
  dialog.append(bar, scroll);
  document.body.append(dialog);
  view.figureDialog = dialog;
  let large = false,
    serial = 0,
    active;
  const draw = async () => {
    active?.abort();
    active = new AbortController();
    const seq = ++serial,
      rect = part.region.rect;
    const width = Math.min(
      4096,
      Math.max(scroll.clientWidth - 2, (rect.r - rect.x) * 1.6) *
        (large ? 2 : 1),
    );
    const canvas = document.createElement("canvas");
    canvas.style.width = width + "px";
    try {
      await renderPdfCrop(
        view,
        page,
        rect,
        canvas,
        width,
        6000000,
        active.signal,
      );
      if (dialog.open && seq === serial) scroll.replaceChildren(canvas);
    } catch (e) {
      if (dialog.open && seq === serial)
        scroll.textContent = "无法绘制图表：" + e.message;
    }
  };
  zoom.onclick = () => {
    large = !large;
    zoom.textContent = large ? "适合窗口" : "再放大";
    draw();
  };
  close.onclick = () => dialog.close();
  dialog.onclose = () => {
    serial++;
    active?.abort();
    dialog.remove();
    if (view.figureDialog === dialog) view.figureDialog = null;
  };
  dialog.showModal();
  draw();
}
async function paintPdfFigures(state) {
  const view = pdfView(state);
  const serial = ++view.serial,
    number = state.page;
  const current = () =>
    pdfReader === view &&
    serial === view.serial &&
    pdfHost.state() === state &&
    pdfMode(state) === "reflow";
  view.render?.cancel();
  view.layer?.cancel();
  view.search?.abort();
  $("pdfCanvasArea").replaceChildren();
  clearPdfFigures(view);
  $("pdfStatus").textContent = "正在检查本页图表…";
  try {
    const doc = await view.ready;
    if (!current()) return;
    const page = await doc.getPage(number + 1);
    if (!current()) return;
    const viewport = page.getViewport({ scale: 1 });
    let layout = view.regionCache.get(number);
    if (!layout) {
      const [items, ops] = await Promise.all([
        page.getTextContent(),
        page.getOperatorList({
          annotationMode: pdfModule.AnnotationMode.DISABLE,
        }),
      ]);
      if (!current()) return;
      layout = pdfPageRegions(items, ops, viewport, pdfModule.OPS, state.text);
      if (view.regionCache.size >= 8)
        view.regionCache.delete(view.regionCache.keys().next().value);
      view.regionCache.set(number, layout);
    }
    const parts = layout.map((region) => {
      const node = document.createElement("button"),
        canvas = document.createElement("canvas");
      const label =
        "第 " +
        (number + 1) +
        " 页" +
        (region.kind === "table" ? "表格" : "插图");
      node.type = "button";
      node.className = "pdfCrop";
      node.dataset.kind = region.kind;
      node.dataset.label = label + " · 放大";
      node.setAttribute("aria-label", "放大" + label);
      node.style.width = (region.rect.r - region.rect.x) / 10 + "em";
      canvas.style.aspectRatio =
        region.rect.r - region.rect.x + "/" + (region.rect.b - region.rect.y);
      node.append(canvas);
      const part = { region, node, canvas, label };
      node.onclick = () => enlargePdfFigure(view, page, part);
      return part;
    });
    view.figures = { page: number, parts };
    restorePdfFigures();
    for (const part of parts) {
      if (!current()) return;
      await renderPdfCrop(
        view,
        page,
        part.region.rect,
        part.canvas,
        part.node.clientWidth || $("text").clientWidth,
        Math.min(2000000, 8000000 / parts.length),
      );
      part.node.dataset.ready = "true";
    }
    if (current())
      $("pdfStatus").textContent =
        state.text || parts.length
          ? ""
          : "此页没有可重排的文字，可切换原页查看。";
  } catch (e) {
    if (current()) {
      view.error = e;
      $("pdfStatus").textContent =
        "本页图表未载入，可继续阅读已保存的正文。" + (e.message || "");
    }
  }
}
