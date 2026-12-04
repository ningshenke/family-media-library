"use strict";

function editionSheetStep(view, key) {
  const step = { ArrowLeft: -1, ArrowRight: 1, PageUp: -1, PageDown: 1 }[key];
  if (!step || !view?.fixed || !key.startsWith("Arrow")) return step;
  const choice = $("editionDirection").value;
  return choice === "rtl" || (choice === "book" && view.rtl) ? -step : step;
}
function trackSheetNavigation(view, doc, prepared) {
  let start;
  doc.addEventListener("keydown", (event) => {
    const step = editionSheetStep(view, event.key);
    if (
      !step ||
      view !== editionView ||
      !view.sheets?.some((s) => s.doc === doc) ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    action(() => moveEdition(step));
  });
  doc.addEventListener(
    "touchstart",
    (event) => {
      const touch = event.touches[0];
      start =
        event.touches.length === 1 ? [touch.clientX, touch.clientY] : null;
    },
    { passive: true },
  );
  doc.addEventListener(
    "touchcancel",
    () => {
      start = null;
    },
    { passive: true },
  );
  doc.addEventListener(
    "touchend",
    (event) => {
      const point = start;
      start = null;
      if (
        !point ||
        event.touches.length ||
        !view.sheets?.some((s) => s.doc === doc) ||
        view !== editionView ||
        !doc.getSelection()?.isCollapsed
      )
        return;
      const t = event.changedTouches[0],
        dx = (t.clientX - point[0]) * prepared.scale,
        dy = (t.clientY - point[1]) * prepared.scale;
      if (Math.abs(dx) > 50 && Math.abs(dx) > 1.6 * Math.abs(dy))
        action(() =>
          moveEdition(
            editionSheetStep(view, dx < 0 ? "ArrowRight" : "ArrowLeft"),
          ),
        );
    },
    { passive: true },
  );
}

async function prepareEditionSheet(view, section, path) {
  const source = await view.adapter.source(path),
    stage = $("editionStage");
  const sheet = document.createElement("div"),
    frame = document.createElement("iframe");
  sheet.className = "editionPending";
  sheet.append(frame);
  frame.title = section?.title || "出版正文";
  frame.setAttribute("sandbox", "allow-same-origin");
  const raster = section?.media && section.media !== "image/svg+xml";
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("出版章节加载超时")), 20000);
    frame.onload = () => {
      clearTimeout(timer);
      resolve();
    };
    frame.onerror = () => {
      clearTimeout(timer);
      reject(Error("出版章节加载失败"));
    };
  });
  if (raster)
    frame.srcdoc =
      '<!doctype html><html><head><meta name="reader-edition" content="1"></head><body></body></html>';
  else frame.src = source;
  stage.append(sheet);
  try {
    await ready;
    const doc = frame.contentDocument;
    const svg = section?.media === "image/svg+xml";
    if (
      svg
        ? doc?.documentElement?.namespaceURI !== "http://www.w3.org/2000/svg"
        : !doc?.querySelector('meta[name="reader-edition"]')
    )
      throw Error("此章节暂不可用，请重新打开出版排版。");
    const fixed = Boolean(view.imageOnly || section?.fixed);
    let viewport = section?.viewport;
    if (fixed) {
      if (raster) {
        const img = doc.createElement("img");
        img.alt = section.title;
        img.src = source;
        doc.body.style.margin = "0";
        doc.body.append(img);
      }
      const images = Array.from(doc.querySelectorAll("img"));
      const embedded = Array.from(doc.querySelectorAll("svg image"), (node) => {
        const image = new Image(),
          href = node.getAttribute("href");
        if (!href) throw Error("图页引用的图片不可用");
        image.src = new URL(href, doc.baseURI).href;
        return image;
      });
      await Promise.all(
        [...images, ...embedded].map((img) =>
          img.decode().catch(() => {
            throw Error("图页无法解码，请检查原书或重新下载。");
          }),
        ),
      );
      if (!viewport) {
        const svgRoot = svg ? doc.documentElement : doc.querySelector("svg");
        const box = svgRoot?.viewBox?.baseVal;
        if (box?.width > 0 && box.height > 0)
          viewport = [box.width, box.height];
        else {
          const width = Math.max(
            1,
            ...images.map((img) => img.naturalWidth),
            stage.clientWidth,
          );
          frame.style.width = width + "px";
          frame.style.height = "1px";
          const height = Math.max(
            doc.documentElement.scrollHeight,
            doc.body?.scrollHeight || 0,
          );
          viewport =
            images.length === 1 &&
            !section?.viewport &&
            !doc.body?.textContent.trim()
              ? [images[0].naturalWidth, images[0].naturalHeight]
              : [width, Math.max(1, height)];
        }
      }
    }
    return { sheet, frame, doc, fixed, viewport };
  } catch (e) {
    sheet.remove();
    throw e;
  }
}

// Work in spine order. An explicit trailing page closes its spread, including when the leading slot is empty.
function editionGroup(view, selected) {
  const one = (index) => [{ index, side: null }];
  if (!view.spreads || selected < 0 || $("editionSpread").value === "single")
    return one(selected);
  const landscape = view.orientation.matches;
  const leading = view.rtl ? "right" : "left",
    trailing = view.rtl ? "left" : "right";
  let group = [];
  for (let index = 0; index < view.sections.length; index++) {
    const section = view.sections[index],
      rule = view.spreads[index];
    const paired =
      (section.fixed || view.imageOnly) &&
      rule &&
      rule.side !== "center" &&
      rule.policy !== "none" &&
      ($("editionSpread").value === "double" ||
        rule.policy === "both" ||
        landscape);
    if (!paired || (rule.side === leading && group.length)) {
      if (group.some((s) => s.index === selected)) return group;
      group = [];
    }
    if (!paired) {
      if (index === selected) return one(index);
      continue;
    }
    const side =
      rule.side || (group.length || index === 0 ? trailing : leading);
    group.push({ index, side });
    if (side === trailing) {
      if (group.some((s) => s.index === selected)) return group;
      group = [];
    }
  }
  return group.some((s) => s.index === selected) ? group : one(selected);
}

async function prepareEditionGroup(view, destination, section, index) {
  const group = editionGroup(view, index);
  const loaded = await Promise.allSettled(
    group.map(async (slot) => {
      const item = slot.index === index ? section : view.sections[slot.index];
      const prepared = await prepareEditionSheet(
        view,
        item,
        item?.path || destination.path,
      );
      const sheet = { ...prepared, ...slot, section: item };
      try {
        if (!view.imageOnly && !item?.media && !item?.visual) {
          sheet.textMap = new EditionText(sheet.doc);
          sheet.skipped = await sheet.textMap.apply(view, item);
          await Promise.all([
            sheet.doc.fonts.ready,
            paintSheetNotes(view, sheet),
          ]);
        }
        return sheet;
      } catch (e) {
        sheet.sheet.remove();
        throw e;
      }
    }),
  );
  const sheets = loaded
    .filter((r) => r.status === "fulfilled")
    .map((r) => r.value);
  const failure = loaded.find((r) => r.status === "rejected");
  if (failure) {
    const primary = sheets.find((s) => s.index === index);
    if (!view.sheets && primary) {
      primary.side = null;
      primary.warning = "相邻图页加载失败，已单页打开。";
      return [primary];
    }
    for (const item of sheets) item.sheet.remove();
    throw failure.reason;
  }
  return sheets;
}

function mountEditionSheets(view, sheets, index) {
  view.resize?.disconnect();
  const primary = sheets.find((s) => s.index === index),
    stage = $("editionStage");
  const { frame, doc, fixed } = primary;
  view.frame = frame;
  view.doc = doc;
  view.fixed = fixed;
  view.sheets = sheets;
  for (const previous of Array.from(stage.children)) {
    if (
      !sheets.some((s) => s.sheet === previous) &&
      !previous.classList.contains("editionPending")
    )
      previous.remove();
  }
  if (primary.warning) $("editionSpread").value = "single";
  const facing = Boolean(primary.side);
  stage.classList.toggle("editionSpread", facing);
  stage.classList.toggle("fixed", fixed);
  $("editionFitLabel").hidden = $("editionDirectionLabel").hidden = !fixed;
  $("editionSpreadLabel").hidden = !fixed || !view.spreads;
  const companion = sheets.find((s) => s !== primary);
  const focus = () => {
    if (editionView !== view || view.sheets !== sheets || !companion) return;
    action(async () => {
      await flushEdition(view);
      await displayEdition(view, {
        index: companion.index,
        path: view.sections[companion.index].path,
      });
    });
  };
  const focusButton = $("editionCompanion");
  focusButton.hidden = !companion;
  if (companion) {
    focusButton.textContent = "定位到第 " + (companion.index + 1) + " 出版页";
    focusButton.onclick = focus;
    companion.doc.addEventListener("click", (event) => {
      event.preventDefault();
      focus();
    });
  }
  $("editionPrev").textContent = facing
    ? "上一跨页"
    : fixed
      ? "上一页"
      : "上一节";
  $("editionNext").textContent = facing
    ? "下一跨页"
    : fixed
      ? "下一页"
      : "下一节";
  for (const item of sheets) {
    item.sheet.className = fixed ? "editionFixed" : "editionFlow";
    item.sheet.classList.toggle("editionActive", item === primary);
    if (item.side) item.sheet.dataset.side = item.side;
    if (fixed) {
      item.frame.style.width = item.viewport[0] + "px";
      item.frame.style.height = item.viewport[1] + "px";
      trackSheetNavigation(view, item.doc, item);
    }
  }
  view.fit = null;
  if (!fixed) return;
  view.fit = () => {
    const slotWidth = stage.clientWidth / (facing ? 2 : 1);
    let height = Math.min(
      ...sheets.map((s) => (slotWidth * s.viewport[1]) / s.viewport[0]),
    );
    if ($("editionFit").value !== "width")
      height = Math.min(height, stage.clientHeight);
    if (height <= 0) return;
    for (const item of sheets) {
      item.scale = height / item.viewport[1];
      item.sheet.style.width = item.viewport[0] * item.scale + "px";
      item.sheet.style.height = height + "px";
      item.frame.style.transform = "scale(" + item.scale + ")";
    }
  };
  view.fit();
  stage.scrollTop = 0;
  view.resize = new ResizeObserver(() => {
    if (view === editionView && view.sheets === sheets) view.fit();
  });
  view.resize.observe(stage);
}
