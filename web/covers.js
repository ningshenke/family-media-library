"use strict";
const bookCovers = (() => {
  let cards = new AbortController();
  const urls = new Set();
  const thumbnails = new Map();
  let cachedBytes = 0;
  let editor = null;
  const path = (id) => root + "/books/" + encodeURIComponent(id) + "/cover";

  async function request(url, options = {}) {
    const session = token;
    if (!session) throw Error("请先登录书房。");
    const reply = await fetch(url, {
      ...options,
      cache: "no-store",
      headers: { Authorization: "Bearer " + session },
    });
    if (session !== token) throw Error("当前账号已切换。");
    if (!reply.ok) {
      const data = await reply.json().catch(() => ({}));
      throw Object.assign(Error(data.error?.message || "封面请求失败"), {
        status: reply.status,
      });
    }
    return reply;
  }

  async function picture(book, cover, signal, original) {
    if (!original && cover.image && thumbnails.has(cover.image)) {
      const blob=thumbnails.get(cover.image);
      thumbnails.delete(cover.image);
      thumbnails.set(cover.image,blob);
      return {blob,id:cover.image};
    }
    const query = new URLSearchParams();
    if (cover.image) query.set("version", cover.image);
    if (original) query.set("original", "true");
    const response = await request(path(book.id) + "?" + query, { signal });
    if (response.status === 204) return null;
    const blob=await response.blob();
    const id=response.headers.get("x-reader-cover");
    if(signal.aborted) throw new DOMException("请求已取消","AbortError");
    if (!original) remember(id, blob);
    return {blob,id};
  }
  function remember(id, blob) {
    if (id && !thumbnails.has(id)) {
      thumbnails.set(id,blob);
      cachedBytes+=blob.size;
      while(cachedBytes>8*1024*1024 || thumbnails.size>96) {
        const oldest=thumbnails.keys().next().value;
        cachedBytes-=thumbnails.get(oldest).size;
        thumbnails.delete(oldest);
      }
    }
  }
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        entry.target.loadCover();
      }
    },
    { rootMargin: "100px" },
  );
  function clearCards(signOut=false) {
    if(signOut){thumbnails.clear();cachedBytes=0;}
    observer.disconnect();
    cards.abort();
    cards = new AbortController();
    for (const url of urls) URL.revokeObjectURL(url);
    urls.clear();
  }
  async function pdfCover(book, signal) {
    const id = "pdf:" + book.id;
    if (thumbnails.has(id)) return {blob:thumbnails.get(id)};
    // Keep automatic previews bounded. Pass local bytes to PDF.js so a card
    // leaving the viewport never tears down a worker during range setup.
    const url = root + "/books/" + encodeURIComponent(book.id) + "/content";
    const meta = await request(url, {method:"HEAD", signal});
    const length = Number(meta.headers.get("content-length"));
    if (!length || length > 4 * 1024 * 1024) return null;
    const response = await request(url, {signal});
    const data = await response.arrayBuffer();
    const lib = await pdfEngine();
    if (signal.aborted) return null;
    const task = lib.getDocument({data, isEvalSupported:false, enableXfa:false, maxImageSize:24000000});
    try {
      const doc = await task.promise;
      if (signal.aborted) return null;
      const page = await doc.getPage(1);
      if (signal.aborted) return null;
      const size = page.getViewport({scale:1});
      const viewport = page.getViewport({scale:480 / Math.max(size.width,size.height)});
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({canvasContext:canvas.getContext("2d"),viewport}).promise;
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", 0.86));
      if (signal.aborted || !blob) return null;
      remember(id, blob);
      return {blob};
    } finally {
      await task.destroy();
    }
  }
  function mount(card, book, title, read, explicitCover = false) {
    const art = element(read ? "button" : "div", "", "jacket");
    if (read) {
      art.setAttribute("aria-label", "打开《" + title + "》");
      art.onclick = () => read.click();
    } else art.setAttribute("aria-hidden","true");
    art.dataset.tint = parseInt(book.id.slice(0,4),16) % 5;
    art.append(element("span", title, "spineTitle"));
    card.prepend(art);
    const cover = book.cover;
    const signal = cards.signal;
    const fromPdf = explicitCover && book.format === "pdf" && !cover?.image;
    if (!fromPdf && !cover?.image && !cover?.pending) return;
    const img = document.createElement("img");
    img.className = "bookCover";
    img.alt = "";
    img.decoding = "async";
    img.hidden = true;
    art.append(img);
    card.loadCover = async () => {
      try {
        if (signal.aborted || !card.isConnected) return;
        const got = fromPdf ? await pdfCover(book, signal) : await picture(book, cover, signal, false);
        if (signal.aborted || !card.isConnected) return;
        if (got) {
          const url = URL.createObjectURL(got.blob);
          urls.add(url);
          img.src = url;
          img.hidden = false;
        }
        if (!fromPdf && book.cover === cover)
          book.cover = { ...cover, pending: false, image: got?.id ?? null };
      } catch (error) {
        if (!signal.aborted) img.title = error.message;
      }
    };
    observer.observe(card);
    // A temporary panel can close many times before the library is redrawn.
    return () => {
      observer.unobserve(card);
      if (urls.delete(img.src)) URL.revokeObjectURL(img.src);
    };
  }
  function close() {
    if (editor) {
      editor.abort.abort();
      if (editor.url) URL.revokeObjectURL(editor.url);
    }
    editor = null;
    $("coverPreview").replaceChildren();
    $("coverEditor").hidden = true;
    $("coverFile").value = "";
    $("coverMessage").textContent = "";
  }
  function controls() {
    const { book, cover, editable } = editor;
    $("coverFull").hidden = !cover.image;
    $("coverPick").hidden = !editable;
    $("coverSave").hidden = !editable || !$("coverFile").files.length;
    $("coverReset").hidden = !editable || !cover.manual;
    $("coverEditor").hidden = !book.cover;
  }
  async function show(original = false) {
    if (!editor) return;
    const current = editor;
    const { book, cover, abort } = current;
    const seq = ++current.sequence;
    const got =
      cover.image || cover.pending
        ? await picture(book, cover, abort.signal, original)
        : null;
    if (editor !== current || seq !== current.sequence) return;
    if (current.url) URL.revokeObjectURL(current.url);
    current.url = null;
    $("coverPreview").replaceChildren();
    if (got) {
      const img = document.createElement("img");
      img.alt = book.title + "的封面";
      current.url = URL.createObjectURL(got.blob);
      img.src = current.url;
      img.className = original ? "coverOriginal" : "coverThumbnail";
      $("coverPreview").append(img);
    } else $("coverPreview").textContent = "暂无封面";
    current.cover = { ...cover, pending: false, image: got?.id ?? null };
    book.cover = current.cover;
    controls();
  }
  function report(error) {
    if (editor && error.name !== "AbortError")
      $("coverMessage").textContent = error.message;
  }
  function open(book, cover, editable) {
    close();
    if (!cover) return;
    editor = {
      book,
      cover,
      editable,
      url: null,
      sequence: 0,
      abort: new AbortController(),
    };
    controls();
    show().catch(report);
  }
  async function save(remove) {
    const current = editor;
    if (!current?.editable) return;
    const file = $("coverFile").files[0];
    if (!remove && !file) return;
    if (!remove && file.size > 8 * 1024 * 1024) {
      report(Error("封面文件不能超过 8 MiB。"));
      return;
    }
    try {
      const response = await request(
        path(current.book.id) + "?revision=" + current.cover.revision,
        {
          method: remove ? "DELETE" : "PUT",
          body: remove ? undefined : file,
          signal: current.abort.signal,
        },
      );
      const saved = await response.json();
      if (current !== editor) return;
      current.cover = current.book.cover = saved;
      $("coverFile").value = "";
      controls();
      await show();
      drawBooks();
      $("coverMessage").textContent = remove
        ? "已恢复原封面。"
        : "封面已保存。";
    } catch (error) {
      if (current !== editor) return;
      if (error.status === 409) {
        const latest = await api("/books/" + current.book.id + "/metadata");
        if (current !== editor) return;
        current.cover = latest.cover;
        await show();
        drawBooks();
        error.message =
          "另一台设备已修改封面。已显示最新封面，核对后可再次保存。";
      }
      report(error);
    }
  }
  function init() {
    $("coverFile").onchange = () => {
      if (editor) {
        controls();
        $("coverMessage").textContent = $("coverFile").files[0]?.name || "";
      }
    };
    $("coverFull").onclick = () => show(true).catch(report);
    $("coverSave").onclick = () => action(() => save(false));
    $("coverReset").onclick = () => action(() => save(true));
  }
  return { mount, clearCards, open, close, init };
})();
