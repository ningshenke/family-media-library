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
    const id=response.headers.get("x-reader-cover") || cover.image;
    if(signal.aborted) throw new DOMException("请求已取消","AbortError");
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
  // An issue row can be replaced on every slider input. Release its URLs
  // and cancel pending work independently of the main book cover.
  let issueBatch;
  function clearIssues(){
    issueBatch?.abort();
    issueBatch=null;
  }
  function issueArt(button,book){
    issueBatch ||= new AbortController();
    const {signal}=issueBatch;
    const art=element("div","","issueArt jacket");
    art.setAttribute("aria-hidden","true");
    bookplate(art,book.id,"");
    button.prepend(art);
    let objectURL,timer;
    const observer=new IntersectionObserver(entries=>{
      if(!entries.at(-1).isIntersecting){clearTimeout(timer);return;}
      timer=setTimeout(load,180);
    });
    observer.observe(art);
    signal.addEventListener("abort",()=>{
      clearTimeout(timer);
      observer.disconnect();
      if(objectURL)URL.revokeObjectURL(objectURL);
    },{once:true});

    async function load(){
      observer.disconnect();
      if(signal.aborted || !art.isConnected)return;
      const cover=book.cover;
      const pdf=book.format==="pdf" && !cover?.image;
      const key=pdf ? "preview:"+book.id : cover?.image;
      try{
        let blob=key && thumbnails.get(key),id=key;
        if(!blob){
          if(pdf){
            const response=await request(root+"/books/"+encodeURIComponent(book.id)+"/preview",{signal});
            if(response.headers.get("content-type")!=="image/jpeg")return;
            blob=await response.blob();
          }else{
            if(!cover?.image && !cover?.pending)return;
            const result=await picture(book,cover,signal,false);
            if(!result)return;
            ({blob,id}=result);
          }
        }
        if(!blob || signal.aborted || !art.isConnected)return;
        const image=new Image();
        image.alt="";
        image.draggable=false;
        image.src=objectURL=URL.createObjectURL(blob);
        await image.decode();
        if(signal.aborted || !art.isConnected)return;
        remember(id,blob);
        if(!pdf && book.cover===cover)book.cover={...cover,pending:false,image:id};
        art.replaceChildren(image);
      }catch{
        // Number, progress and opening the issue never depend on its art.
        if(objectURL)URL.revokeObjectURL(objectURL);
      }
    }
  }

  function clearCards(signOut=false) {
    clearIssues();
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
    const blob=await comicPdfCover(data,lib,signal);
    if(!blob || signal.aborted)return null;
    return {blob};
  }
  // The fallback is local to the view. A renamed file keeps its palette,
  // and neither the server's cover record nor the original book changes.
  function bookplate(art, id, title) {
    const seed = parseInt(id.slice(0, 8), 16) || 0;
    art.dataset.tint = seed % 8;
    const ns = "http://www.w3.org/2000/svg";
    const scene = document.createElementNS(ns, "svg");
    scene.setAttribute("aria-hidden", "true");
    scene.setAttribute("viewBox", "0 0 180 130");
    scene.setAttribute("preserveAspectRatio", "none");
    scene.classList.add("bookLandscape");
    const drawing = document.createElementNS(ns, "use");
    const scenes = ["#inkFerry", "#inkSummit", "#inkPagoda"];
    drawing.setAttribute("href", scenes[(seed >>> 8) % scenes.length]);
    scene.append(drawing);
    // The full title stays in the library and accessible name. Reserve a
    // separate line for the volume so neighboring books remain distinguishable.
    const width=text=>Array.from(text).reduce((n,c)=>n+(c.codePointAt(0)<128 ? .6 : 1),0);
    let label=title.trim(),volume="";
    if(width(label)>10){
      const suffix=label.match(/[\s·•（(【\[-]*(第?[零〇一二三四五六七八九十百千两0-9０-９]+[部册卷集篇]|[上下中终][部册卷篇]|(?:vol(?:ume)?\.?|book)\s*[\divxlc]+)[）)】\]]?$/iu);
      if(suffix && suffix.index>0 && width(suffix[1])<=7){
        volume=suffix[1];
        label=label.slice(0,suffix.index).trimEnd();
      }
      if(width(label)>10){
        let prefix="";
        for(const c of label){
          if(width(prefix+c)>8.5)break;
          prefix+=c;
        }
        if(/[a-z0-9]/i.test(label[prefix.length]||"") && /\s/.test(prefix))
          prefix=prefix.replace(/\s+[a-z0-9]+$/i,"");
        label=prefix.trimEnd()+"…";
      }
    }
    const size=width(label);
    art.dataset.length=volume ? "long" : size>8 ? "medium" : size>4 ? "short" : "mini";
    const name=element("span",label,"spineTitle");
    if(label!==title)art.title=title;
    if(volume)name.append(element("small",volume));
    art.append(scene,name);
  }
  function mount(card, book, title, read, explicitCover = false) {
    const art = element(read ? "button" : "div", "", "jacket");
    if (read) {
      art.setAttribute("aria-label", "打开《" + title + "》");
      art.onclick = () => read.click();
    } else art.setAttribute("aria-hidden","true");
    bookplate(art, book.id, title);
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
          // HTTP success alone does not make a usable cover. Keep the
          // previous image ID and pending state until the bytes decode.
          try {
            await img.decode();
          } catch (error) {
            if (urls.delete(url)) URL.revokeObjectURL(url);
            throw error;
          }
          if (signal.aborted || !urls.has(url) || !card.isConnected) return;
          remember(fromPdf ? "pdf:" + book.id : got.id, got.blob);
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
      try {
        await img.decode();
      } catch {
        if (editor === current && seq === current.sequence) {
          URL.revokeObjectURL(current.url);
          current.url = null;
          $("coverPreview").textContent = "封面图片无法显示，请稍后重试。";
          controls();
        }
        return;
      }
      if (editor !== current || seq !== current.sequence) return;
      if (!original) remember(got.id, got.blob);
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
  return { mount, bookplate, clearCards, issueArt, clearIssues, open, close, init };
})();
