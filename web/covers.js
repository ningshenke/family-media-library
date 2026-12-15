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
  // The home strip and the directory have separate lifetimes. Each keeps
  // just the visible, settled thumbnails decoded, sharing the blob LRU.
  let issueBatch;
  function clearIssues(){
    issueBatch?.clear();
    issueBatch=null;
  }
  function issueCaption(text,cls,pages){
    const caption=element("span","",cls);
    caption.append(element("span",text));
    if(pages)caption.dataset.pages="共"+pages+"页";
    return caption;
  }
  function issueArt(button,book,number){
    (issueBatch ||= issueGallery()).add(button,book,number);
  }

  async function issuePicture(book,signal){
    const cover=book.cover;
    const pdf=book.format==="pdf" && !cover?.image;
    if(!pdf)return cover?.image || cover?.pending ? picture(book,cover,signal,false) : null;
    const id="preview:"+book.id;
    if(thumbnails.has(id))return {blob:thumbnails.get(id),id};
    const response=await request(root+"/books/"+encodeURIComponent(book.id)+"/preview",{signal});
    if(response.headers.get("content-type")!=="image/jpeg")return null;
    return {blob:await response.blob(),id};
  }

  function issueGallery(viewport=null){
    const entries=new Map(),waiting=new Set();
    let active=0, timer;
    const observer=new IntersectionObserver(changes=>{
      for(const change of changes){
        const entry=entries.get(change.target);
        if(!entry)continue;
        if(change.intersectionRatio<.01)release(entry);
        else if(!entry.load)waiting.add(entry);
      }
      // A fling across a long range should not start work on passing tiles.
      clearTimeout(timer);
      timer=setTimeout(()=>{timer=null;pump();},180);
    },{root:viewport,threshold:.01});

    function add(button,book,number){
      const art=element("div","","issueArt jacket");
      art.setAttribute("aria-hidden","true");
      bookplate(art,book.id,"");
      const label=String(number ?? "");
      const caption=button.querySelector(".issueNumber,.issueName");
      if(label && (!caption || caption.dataset.pages)){
        const mark=element("span","","issueStamp");
        const number=element("span",label);
        const unit=caption?.classList.contains("issueNumber") && caption.textContent.endsWith(" 话");
        if(unit)number.append(element("em"," 话"));
        mark.style.setProperty("--digits",Math.max(3,label.length+(unit?1:0)));
        mark.append(number);
        art.append(mark);
      }
      button.prepend(art);
      entries.set(art,{art,book});
      observer.observe(art);
    }
    function release(entry){
      waiting.delete(entry);
      entry.load?.abort();
      entry.load=null;
      if(entry.url){
        URL.revokeObjectURL(entry.url);
        entry.url=null;
        entry.art.querySelector("img")?.remove();
      }
    }
    function clear(){
      clearTimeout(timer);
      observer.disconnect();
      for(const entry of entries.values())release(entry);
      entries.clear();
    }
    function pump(){
      if(timer || !waiting.size)return;
      const center=viewport ? viewport.getBoundingClientRect().top+viewport.clientHeight/2 : 0;
      const distance=({art})=>Math.abs(art.getBoundingClientRect().top+art.clientHeight/2-center);
      const queue=[...waiting];
      if(viewport)queue.sort((a,b)=>distance(a)-distance(b));
      for(const entry of queue){
        if(active>=2)break;
        waiting.delete(entry);
        if(!entry.art.isConnected)continue;
        active++;
        const ctrl=entry.load=new AbortController();
        load(entry,ctrl.signal).finally(()=>{active--;pump();});
      }
    }
    async function load(entry,signal){
      const {art,book}=entry,cover=book.cover;
      try{
        const data=await issuePicture(book,signal);
        if(!data || signal.aborted || !art.isConnected)return;
        const image=new Image();
        image.className="bookCover";
        image.alt="";
        image.draggable=false;
        image.src=entry.url=URL.createObjectURL(data.blob);
        await image.decode();
        if(signal.aborted || !art.isConnected)return;
        remember(data.id,data.blob);
        if(cover?.pending && book.cover===cover && book.format!=="pdf")
          book.cover={...cover,pending:false,image:data.id};
        art.append(image);
      }catch{
        // Leave the numbered tile and its local fallback available.
        if(!signal.aborted && entry.url){
          URL.revokeObjectURL(entry.url);
          entry.url=null;
        }
      }
    }
    return {add,clear};
  }

  function chooseJacket(menu,group,index){
    const {chapters,jacket}=group, session=token;
    const pane=element("section","","jacketEditor");
    const stage=element("div","","jacketStage");
    const frame=element("div","","jacket");
    const previous=button("",()=>move(-1)),next=button("",()=>move(1));
    previous.append(room.icon("left"));
    next.append(room.icon("right"));
    previous.setAttribute("aria-label","上一张封面");
    next.setAttribute("aria-label","下一张封面");
    stage.append(previous,frame,next);
    const select=element("select","");
    select.setAttribute("aria-label","选择分话首图");
    const totals=new Map(),ranks=new Map();
    for(const c of chapters)totals.set(c.number,(totals.get(c.number)||0)+1);
    for(const c of chapters){
      const rank=(ranks.get(c.number)||0)+1;
      ranks.set(c.number,rank);
      const suffix=totals.get(c.number)>1 ? " · 第 "+rank+" 份" : "";
      select.add(new Option(c.label+suffix,String(c.index)));
    }
    select.selectedIndex=jacket.book ? group.art.index : index;
    const status=element("span","","jacketStatus");
    status.setAttribute("role","status");
    const retry=button("重试",render,"quiet");
    const refresh=button("刷新书库",()=>{menu.close();return loadCollection();},"quiet");
    refresh.hidden=true;
    const note=element("small","同一账号的其他设备刷新后同步。");
    const actions=element("div","","jacketActions");
    const reset=button("恢复默认",()=>save(null),"quiet");
    reset.hidden=!jacket.revision;
    const apply=button("保存封面",()=>save(chapters[select.selectedIndex].book.id),"primary");
    actions.append(reset,apply);
    pane.append(stage,select,status,retry,refresh,note,actions);
    menu.append(pane);
    let request,url;
    function release(){
      request?.abort();
      request=null;
      if(url)URL.revokeObjectURL(url);
      url=null;
    }
    menu.addEventListener("close",release,{once:true});
    function move(step){
      const to=select.selectedIndex+step;
      if(to<0 || to>=chapters.length)return;
      select.selectedIndex=to;
      render();
    }
    function arrows(){
      previous.disabled=select.selectedIndex===0;
      next.disabled=select.selectedIndex===chapters.length-1;
    }
    async function render(){
      release();
      const ctrl=request=new AbortController();
      const c=chapters[select.selectedIndex], book=c.book;
      frame.replaceChildren();
      bookplate(frame,book.id,c.number===null?"封面":"第 "+c.number+" 话");
      status.textContent="正在载入首图…";
      apply.disabled=true;
      retry.hidden=true;
      arrows();
      const active=()=>request===ctrl && token===session && pane.isConnected;
      const timer=setTimeout(()=>ctrl.abort(),12000);
      try{
        const data=await issuePicture(book,ctrl.signal);
        if(!active())return;
        if(!data || ctrl.signal.aborted)throw Error();
        const img=new Image();
        img.alt=c.label+"的封面预览";
        img.className="bookCover";
        img.src=url=URL.createObjectURL(data.blob);
        await img.decode();
        if(!active())return;
        if(ctrl.signal.aborted)throw Error();
        remember(data.id,data.blob);
        frame.append(img);
        const same=jacket.book===book.id;
        status.textContent=same ? "正在使用这张封面" : jacket.revision && !jacket.book ?
          "原封面文件已不在本套漫画中，可重新选择。" : "预览首图 · 本话共 "+book.pages+" 页";
        apply.disabled=same;
      }catch{
        if(!active())return;
        release();
        status.textContent="首图暂时无法显示，请重试或换一话。";
        retry.hidden=false;
      }finally{clearTimeout(timer);}
    }
    async function save(book){
      if(session!==token || !menu.open)return;
      release();
      for(const control of pane.querySelectorAll("button,select"))control.disabled=true;
      status.textContent="正在保存…";
      try{
        await api("/me/comic-jacket","PUT",{owner:jacket.owner,revision:jacket.revision,folder:group.folder,book});
      }catch(e){
        if(session!==token || !pane.isConnected)return;
        status.textContent=e.message;
        if(e.status===409){
          refresh.hidden=false;
          refresh.disabled=false;
          refresh.focus();
          return;
        }
        for(const control of pane.querySelectorAll("button,select"))control.disabled=false;
        arrows();
        apply.disabled=!retry.hidden || jacket.book===chapters[select.selectedIndex].book.id;
        return;
      }
      if(session!==token)return;
      menu.close();
      await loadCollection();
      notice(book?"已保存我的封面":"已恢复默认封面");
    }
    select.onchange=render;
    render();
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
        // A separate 封面.pdf is also just a preview. Never fetch its
        // document bytes to show a thumbnail on home or in the directory.
        const got = fromPdf ? await issuePicture(book,signal) : await picture(book, cover, signal, false);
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
          remember(got.id,got.blob);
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
  return { mount, bookplate, chooseJacket, clearCards, issueCaption, issueArt, issueGallery, clearIssues, open, close, init };
})();
