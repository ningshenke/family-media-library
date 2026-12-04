"use strict";
const comicFormat = (format) => format === "cbz" || format === "comic-dir";

// Verify decoding before committing progress. A failed or unsupported page leaves
// the previous page available and the server position unchanged.
async function comicPicture(blob) {
  const image = new Image();
  const url = URL.createObjectURL(blob);
  try {
    image.src = url;
    await image.decode();
    return { image, blob };
  } catch {
    throw Error("当前客户端无法解码此图页。");
  } finally {
    URL.revokeObjectURL(url);
  }
}
const comicReader = (() => {
  let current = null,
    host;
  const area = () => document.getElementById("comicReader");
  const el = (id) => document.getElementById(id);
  const direction = () => (el("comicDirection").value === "rtl" ? -1 : 1);
  function close() {
    if (!host) return;
    if (el("comicZoomDialog").open) el("comicZoomDialog").close();
    el("comicSurface").replaceChildren();
    current = null;
    area().hidden = true;
  }
  function zoom() {
    if (!current) return;
    const dialog = el("comicZoomDialog"),
      box = el("comicZoomArea");
    if (dialog.open) return;
    const img = new Image();
    img.alt = current.image.alt;
    img.src = URL.createObjectURL(current.blob);
    box.replaceChildren(img);
    dialog.showModal();
    let scale = 1,
      start = 0,
      base = 1,
      lastTap = 0;
    function size(value) {
      scale = Math.max(0.5, Math.min(5, value));
      img.style.width = Math.round(box.clientWidth * scale) + "px";
      el("comicScale").textContent = Math.round(scale * 100) + "%";
    }
    const distance = (t) =>
      Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    box.ontouchstart = (e) => {
      if (e.touches.length === 2) {
        start = distance(e.touches);
        base = scale;
      }
    };
    box.ontouchmove = (e) => {
      if (start && e.touches.length === 2) {
        e.preventDefault();
        size((base * distance(e.touches)) / start);
      }
    };
    box.ontouchend = (e) => {
      if (start) {
        start = 0;
        lastTap = 0;
        return;
      }
      if (!e.touches.length) {
        const now = Date.now();
        if (now - lastTap < 300) size(scale > 1 ? 1 : 2);
        lastTap = now;
      }
    };
    img.ondblclick = () => size(scale > 1 ? 1 : 2);
    el("comicLarger").onclick = () => size(scale * 1.5);
    el("comicSmaller").onclick = () => size(scale / 1.5);
    dialog.onclose = () => {
      URL.revokeObjectURL(img.src);
      box.replaceChildren();
    };
    size(1);
  }
  function init(config) {
    host = config;
    area().innerHTML = `<div class="comicTools"><label>翻页方向<select id="comicDirection"><option value="ltr">从左向右</option><option value="rtl">从右向左</option></select></label>
    <label>图页<input id="comicNumber" type="number" min="1"></label><button id="comicGo">跳页</button><button id="comicZoom">放大图页</button></div>
    <button type="button" id="comicSurface" aria-label="点图页两侧翻页，长按放大"></button>
    <dialog id="comicZoomDialog" aria-label="查看漫画大图"><div class="comicTools"><button id="comicSmaller">缩小</button><span id="comicScale"></span><button id="comicLarger">放大</button><button id="comicClose">关闭大图</button></div><div id="comicZoomArea"></div></dialog>`;
    const pref = localStorage.getItem("reader.comic.direction");
    if (pref === "rtl") el("comicDirection").value = pref;
    el("comicDirection").onchange = () =>
      localStorage.setItem(
        "reader.comic.direction",
        el("comicDirection").value,
      );
    el("comicGo").onclick = () => {
      const n = Number(el("comicNumber").value);
      if (
        current &&
        Number.isInteger(n) &&
        n >= current.first &&
        n <= current.last
      )
        host.go(n - 1);
      else host.error("请输入已收录范围内的页码。");
    };
    el("comicZoom").onclick = zoom;
    el("comicClose").onclick = () => el("comicZoomDialog").close();
    const surface = el("comicSurface");
    let pointer = null,
      timer;
    function reset() {
      clearTimeout(timer);
      pointer = null;
    }
    surface.onpointerdown = (e) => {
      reset();
      if (!e.isPrimary || e.button !== 0) return;
      pointer = { x: e.clientX, y: e.clientY };
      surface.setPointerCapture(e.pointerId);
      timer = setTimeout(() => {
        reset();
        zoom();
      }, 550);
    };
    surface.onpointermove = (e) => {
      if (
        pointer &&
        Math.hypot(e.clientX - pointer.x, e.clientY - pointer.y) > 12
      )
        clearTimeout(timer);
    };
    surface.onpointercancel = reset;
    surface.oncontextmenu = (e) => e.preventDefault();
    surface.onpointerup = (e) => {
      if (!pointer) return;
      const dx = e.clientX - pointer.x,
        dy = e.clientY - pointer.y;
      reset();
      if (Math.abs(dy) > 30 && Math.abs(dy) > Math.abs(dx)) return;
      const bounds = surface.getBoundingClientRect();
      if(readingGestures.focused() && Math.abs(dx)<12 && Math.abs(dy)<12 &&
          e.clientX>bounds.left+bounds.width*.28 && e.clientX<bounds.right-bounds.width*.28){
        readingGestures.reveal();return;
      }
      const side =
        Math.abs(dx) > 30
          ? -Math.sign(dx)
          : e.clientX < bounds.left + bounds.width / 2
            ? -1
            : 1;
      host.step(side * direction());
    };
    surface.onclick = (e) => {
      if (e.detail === 0) zoom();
    };
  }
  function show(picture, number, first, last, title) {
    close();
    current = { ...picture, first, last };
    picture.image.alt = title + " · 第 " + (number + 1) + " 页";
    picture.image.draggable = false;
    el("comicSurface").replaceChildren(picture.image);
    el("comicNumber").min = first;
    el("comicNumber").max = last;
    el("comicNumber").value = number + 1;
    area().hidden = false;
  }
  return {
    init,
    close,
    show,
    keyboard: (step, key) =>
      current && key.startsWith("Arrow") ? step * direction() : step,
  };
})();
