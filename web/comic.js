"use strict";
const comicFormat = (format) => format === "cbz" || format === "comic-dir";

// Only a published, complete copy can be marked downloaded in the directory
// or skipped by the offline queue. A partial page range is not a full issue.
function comicCopyComplete(book,item){
  return !!book && book.plan?.first===0 && book.format===item.format &&
    book.plan.count===item.pages && (item.format==="pdf" ? !!book.pdfSource : book.assetCount===item.pages);
}

function comicReadingState(shelf,page) {
  if (shelf?.mark==="finished" || shelf?.effective==="finished") return "finished";
  return page!=null || shelf?.mark==="reading" ? "reading" : "new";
}

// Group by issue number, never by a file's position in the search results.
// A missing download, duplicate file or cover cannot shift later issues.
const comicRangeSize=24;
function comicIssueRanges(items,numberOf=item=>item.number){
  const buckets=new Map(),covers=[];
  for(const item of items){
    const number=numberOf(item);
    if(number==null){covers.push(item);continue;}
    const key=Math.floor(Math.max(0,number-1)/comicRangeSize);
    if(!buckets.has(key))buckets.set(key,[]);
    buckets.get(key).push(item);
  }
  const result=[...buckets.values()].map(entries=>{
    const first=numberOf(entries[0]),last=numberOf(entries.at(-1));
    return {entries,label:first===last?String(first):first+"–"+last};
  });
  if(covers.length){
    if(result.length)result[0].entries.unshift(...covers);
    else result.push({entries:covers,label:"封面"});
  }
  return result;
}

// Keep short phone directories within two rows. Long labels, very long
// series and short landscape views retain the scrollable strip.
function comicRangeLayout(tabs,groups) {
  const n=groups.length;
  const compact=n>1 && n<=6 && groups.every(g=>g.label.length<=7);
  tabs.classList.toggle("compactRanges",compact);
  if(compact)tabs.style.setProperty("--range-columns",n<=3?n:Math.ceil(n/2));
  else tabs.style.removeProperty("--range-columns");
}

function comicIssueNumber(input) {
  const match=input.normalize("NFKC").replace(/\s+/g,"").match(/^第?(\d+)[话話回]?$/);
  return match ? Number(match[1]) : null;
}

// Render only a bounded first-page thumbnail, using the caller's PDF engine.
// Both the online cover and a fully local cover use the same decode limits.
async function comicPdfCover(data,lib,signal,worker) {
  if (!data.byteLength || data.byteLength>4*1024*1024 || signal.aborted) return null;
  const task = lib.getDocument({data,worker, isEvalSupported:false, enableXfa:false, maxImageSize:24000000});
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
    return blob;
  } finally {
    await task.destroy();
  }
}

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

// The central button always opens the directory. The two edge buttons
// address actual neighbours, never a guessed issue number.
const comicTravel = (() => {
  function surround(picker, prefix) {
    const box=document.createElement("div");
    box.className="issueSteps";
    box.setAttribute("role","group");
    box.setAttribute("aria-label","切换分话");
    picker.before(box);
    function edge(key,name) {
      const button=document.createElement("button");
      button.id=prefix+key;
      button.type="button";
      button.className="issueStep";
      button.setAttribute("aria-label","切到"+name);
      const caption=document.createElement("span");
      caption.textContent=name;
      button.append(caption);
      return button;
    }
    const prev=edge("PrevIssue","上一话"),next=edge("NextIssue","下一话");
    box.append(prev,picker,next);
    function update(adjacent) {
      box.hidden=!adjacent;
      for (const [control,step] of [[prev,-1],[next,1]]) {
        const entry=adjacent?.(step);
        control.disabled=!entry;
        control.title=entry?.label || (step<0?"没有可用的上一话":"没有可用的下一话");
        control.onclick=entry?.select || null;
      }
    }
    update(null);
    return {update,lock(){prev.disabled=next.disabled=true;},remove(){box.replaceWith(picker);}};
  }

  // A temporary switch to single-page view can return to the same point
  // in a tall panel. Turning the page or reopening the book drops this hint.
  const returnPoints=new WeakMap();
  function remember(state,position) {
    if (position?.imageY!=null)
      returnPoints.set(state,{page:position.page,imageY:position.imageY,resumeFrame:true});
  }
  function start(state,page) {
    const at=returnPoints.get(state);
    return at?.page===page ? at : {page,imageY:0};
  }
  function moved(state,page) {
    if (returnPoints.get(state)?.page!==page) returnPoints.delete(state);
  }
  function fill(range) {
    const total=Number(range.max)-Number(range.min);
    const fraction=total ? (Number(range.value)-Number(range.min))/total : 0;
    range.style.setProperty("--read",fraction*100+"%");
    range.setAttribute("aria-valuetext","第 "+range.value+" 页");
  }
  return {surround,remember,start,moved,fill};
})();

// Preserve the actual controls (and their listeners) while a comic is active.
// Restore their original positions before switching to an ordinary PDF or text.
const comicPage = (() => {
  const id = name=>document.getElementById(name);
  const undo=[];
  let mode="",trigger,sheet;
  function move(node,parent,first=false) {
    const marker=document.createComment("page control");
    node.before(marker);
    if(first)parent.prepend(node);else parent.append(node);
    undo.push(()=>marker.replaceWith(node));
  }
  function fold() {
    if(!mode)return;
    if(!id("seriesTools"))sheet.hidden=true;
    trigger.setAttribute("aria-expanded","false");
  }
  function back() {
    if(!mode || trigger.getAttribute("aria-expanded")!=="true")return false;
    fold();
    trigger.focus({preventScroll:true});
    return true;
  }
  function jump() {
    if(!mode)return;
    trigger.setAttribute("aria-expanded","true");
    sheet.hidden=false;
    sheet.scrollTop=0;
    const input=id(mode==="pdf"?"pdfPage":"comicNumber");
    input.focus();
    input.select();
  }
  let refresh;
  function mountDock(reader,offline,seek) {
    const dock=document.createElement("div");
    dock.id="comicDock";
    const slider=document.createElement("input");
    slider.type="range";
    slider.id="comicRange";
    slider.setAttribute("aria-label","拖动跳至本话页码");
    const preview=document.createElement("output");
    preview.id="comicPreview";
    preview.hidden=true;
    const picker=offline ? id("seriesChapters") : id("comicIssueBar");
    reader.append(dock);
    dock.append(slider,preview);
    // Both readers put issue navigation first, including in keyboard order.
    move(picker,dock);
    const steps=comicTravel.surround(picker,"comic");
    move(id("prev"),dock);
    dock.append(seek);
    move(id("next"),dock);
    let point=null;
    function cancel() {
      preview.hidden=true;
      if (!point)return;
      slider.value=point.page+1;
      comicTravel.fill(slider);
    }
    slider.oninput=()=>{
      comicTravel.fill(slider);
      preview.textContent="第 "+slider.value+" 页";
      preview.hidden=false;
    };
    slider.onchange=async()=>{
      const target=Number(slider.value)-1;
      const from=point;
      preview.hidden=true;
      if (!from || target===from.page) return;
      try {await from.go(target);}
      finally {if (point===from) cancel();}
    };
    slider.onpointercancel=slider.onblur=cancel;
    slider.onkeydown=e=>{
      if(e.key==="Escape" && !preview.hidden) {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    };
    refresh=state=>{
      point=state;
      steps.update(point?.adjacent);
      slider.hidden=!point || point.first===point.last;
      if(!point)return;
      slider.min=point.first+1;
      slider.max=point.last+1;
      cancel();
    };
    undo.push(()=>{refresh=null;steps.remove();});
    undo.unshift(()=>dock.remove());
  }
  function set(next) {
    if(mode===next)return;
    const reader=id("reader");
    fold();
    while(undo.length)undo.pop()();
    reader.classList.toggle("comicPage",!!next);
    mode=next;
    if(!next)return;
    const offline=id("seriesTools");
    trigger=offline || id("toggleTools");
    if (offline) {
      sheet=document.createElement("section");
      sheet.id="comicOptions";
      sheet.setAttribute("aria-label","单页工具");
      reader.append(sheet);
      const panel=sheet;
      undo.push(()=>panel.remove());
      if(mode==="pdf") {
        move(id("pdfStatus"),reader);
        move(id("pdfControls"),sheet);
      }
      move(id("toc").parentElement,sheet);
    } else {
      sheet=id("readingOptions");
      if(mode==="pdf") {
        move(id("pdfOriginalTools"),sheet,true);
        move(id("pdfJump"),sheet,true);
      }
    }
    if(mode==="image")move(id("comicReader").querySelector(":scope > .comicTools"),sheet,true);
    const dismiss=document.createElement("button");
    dismiss.id="comicDismiss";
    dismiss.type="button";
    dismiss.tabIndex=-1;
    dismiss.setAttribute("aria-label","收起单页工具");
    dismiss.onclick=back;
    reader.append(dismiss);
    undo.push(()=>dismiss.remove());
    const seek=document.createElement("button");
    seek.id="comicSeek";
    seek.type="button";
    seek.title="跳转到指定页";
    seek.setAttribute("aria-controls",sheet.id);
    seek.onclick=jump;
    id("position").before(seek);
    move(id("position"),seek);
    mountDock(reader,offline,seek);
    fold();
  }
  document.addEventListener("keydown",e=>{
    if(!mode || document.querySelector("dialog[open]"))return;
    if(!e.isComposing && e.key==="Enter" && e.target===id(mode==="pdf"?"pdfPage":"comicNumber")) {
      e.preventDefault();
      id(mode==="pdf"?"pdfTurn":"comicGo").click();
    }
  });
  return {set,fold,back,position:state=>refresh?.(state)};
})();
