"use strict";
const comicFormat = (format) => format === "cbz" || format === "comic-dir";

// Only a published, complete copy can be marked downloaded in the directory
// or skipped by the offline queue. A partial page range is not a full issue.
function comicCopyComplete(book,item){
  return !!book && book.plan?.first===0 && book.format===item.format &&
    book.plan.count===item.pages && (item.format==="pdf" ? !!book.pdfSource : book.assetCount===item.pages);
}

// Keep the handoff inside this tab. Bind it to one completed download and
// login, without putting the session, book or account in the address.
function comicCopyKey(session,owner,id,gen,format,pages){
  return sha256(JSON.stringify([session,owner,id,gen,format,pages]));
}

// Follow physical entries in catalog order. Do not cross a gap, a choice
// between copies or a shared content ID when suggesting a download.
// Both documents compute this from their own current account and directory.
function comicLocalWindow(entries,anchor) {
  const seen=new Set(),shared=new Set();
  for(const {id} of entries){
    if(seen.has(id))shared.add(id);
    seen.add(id);
  }
  const rows=entries.filter(e=>e.number!=null);
  const at=rows.findIndex(e=>e.id===anchor);
  const unique=i=>rows[i] && !shared.has(rows[i].id) &&
    rows[i-1]?.number!==rows[i].number && rows[i+1]?.number!==rows[i].number;
  if(at<0 || !unique(at))return {hint:"请在目录中查看分话",ahead:[]};
  const here=rows[at],next=rows[at+1];
  // A summary always keeps both ends and contains only unique issues.
  // A skipped catalog slot is unknown, unlike a genuine missing number.
  let partial=false;
  const contiguous=i=>{
    if(!unique(i))return false;
    if(here.slot!=null && rows[i].slot!==here.slot+i-at){
      partial=true;
      return false;
    }
    return rows[i].number===here.number+i-at;
  };
  let first=at,end=at;
  if(here.complete){
    while(contiguous(first-1) && rows[first-1].complete)first--;
    while(contiguous(end) && rows[end].complete)end++;
  }
  const ahead=[];
  for(let i=end;ahead.length<5 && contiguous(i);i++){
    if(rows[i].complete || !rows[i].available)break;
    ahead.push(rows[i]);
  }
  let hint=here.complete ? "本话已下载" : "本话未下载";
  if(next && !contiguous(at+1)){
    hint+=next.number!==here.number+1 ? " · 缺第 "+(here.number+1)+" 话" : " · 下一话请选文件";
  }else if(end>at+1 || (here.complete && !next && first<at)){
    hint="第 "+rows[first].number+"–"+rows[end-1].number+" 话已下载";
  }else if(next){
    if(!here.complete && !next.complete)hint="第 "+here.number+"、"+next.number+" 话未下载";
    else hint+=next.complete ? " · 下一话已下载" : " · 下一话未下载";
  }
  return partial ? {partial:true,ahead:[]} : {hint,ahead};
}

// This is a stale selection check, not a download permission. Only the
// offline chooser can start a transfer, on a separate explicit action.
function comicWindowKey(owner,group,ahead) {
  return sha256(JSON.stringify([owner,group,ahead.map(e=>[e.number,e.id])]));
}

function comicWindowLabel(ahead){
  const first=ahead[0].number,last=ahead.at(-1).number;
  return first===last ? first+" 话" : first+"–"+last+" 话";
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
// Single-page inspection is transient. Keep the original reader mounted so
// closing the overlay cannot change the page, zoom preset or reading record.
const comicMagnifier = (() => {
  const id=name=>document.getElementById(name);
  const clamp=v=>Math.min(1,Math.max(0,v));
  let release;
  function close(){
    release?.();
    if(id("comicZoomDialog")?.open)id("comicZoomDialog").close();
  }
  function init(){
    const dialog=document.createElement("dialog");
    dialog.id="comicZoomDialog";
    dialog.setAttribute("aria-label","查看漫画大图");
    dialog.innerHTML=`<div id="comicZoomArea" tabindex="0" aria-label="拖动画面，双击返回原页"></div>
      <div class="zoomBar">
        <span id="comicZoomPage"></span>
        <div class="zoomSteps">
          <button id="comicSmaller" aria-label="缩小">−</button>
          <button id="comicScale" title="适合宽度">100%</button>
          <button id="comicLarger" aria-label="放大">＋</button>
        </div>
        <button id="comicClose">关闭大图</button>
      </div>`;
    document.body.append(dialog);
    id("comicClose").onclick=close;
    dialog.onclose=()=>{if(!dialog.open)release?.();};
  }

  function open(source,blob,point){
    const dialog=id("comicZoomDialog"),box=id("comicZoomArea");
    if(dialog.open || !source?.isConnected || !source.getClientRects().length)return;
    const image=!!blob, w=image?source.naturalWidth:source.width, h=image?source.naturalHeight:source.height;
    if(!w || !h || (!image && source.dataset.loading))return;
    close();
    const listener=new AbortController(),{signal}=listener;
    const label=source.alt || source.getAttribute("aria-label");
    id("comicZoomPage").textContent="第 "+(image?comicReader.pageNumber():id("pdfPage").value)+" 页";
    const frame=image?new Image():document.createElement("canvas");
    const url=image?URL.createObjectURL(blob):null;
    if(image){
      frame.alt=label;frame.src=url;frame.draggable=false;
    }else{
      frame.setAttribute("aria-label",label);
      frame.width=w;frame.height=h;
      frame.getContext("2d").drawImage(source,0,0);
    }
    box.replaceChildren(frame);
    dialog.showModal();
    box.focus({preventScroll:true});
    let zoom=1,center,span=0;
    const middle=()=>{
      const r=box.getBoundingClientRect();
      return {x:r.left+box.clientWidth/2,y:r.top+box.clientHeight/2};
    };
    const anchor=({x,y})=>{
      const r=frame.getBoundingClientRect();
      return {u:clamp((x-r.left)/r.width),v:clamp((y-r.top)/r.height)};
    };
    function remember(){center=anchor(middle());}
    function scale(next,at=anchor(middle()),target=middle()){
      zoom=Math.min(5,Math.max(.5,next));
      span=box.clientWidth;
      const width=Math.round(span*zoom);
      frame.style.width=width+"px";
      frame.style.height=Math.round(width*h/w)+"px";
      const r=frame.getBoundingClientRect();
      box.scrollBy(r.left+r.width*at.u-target.x,r.top+r.height*at.v-target.y);
      id("comicScale").textContent=Math.round(zoom*100)+"%";
      id("comicSmaller").disabled=zoom<=.5;
      id("comicLarger").disabled=zoom>=5;
      remember();
    }
    const listen=(name,fn)=>box.addEventListener(name,fn,{signal});
    const step=(name,by)=>id(name).addEventListener("click",()=>scale(by?zoom*by:1),{signal});
    step("comicSmaller",1/1.5);step("comicLarger",1.5);step("comicScale",0);
    listen("scroll",()=>{if(span===box.clientWidth)remember();});
    listen("keydown",e=>{
      if(e.ctrlKey || e.altKey || e.metaKey)return;
      const by={"+":1.5,"=":1.5,"-":1/1.5,"0":0}[e.key];
      if(by===undefined)return;
      e.preventDefault();
      scale(by?zoom*by:1);
    });
    // Pointer capture keeps a drag or pinch within this inspection session.
    const fingers=new Map();
    let gesture,tap;
    const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
    const midpoint=(a,b)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
    listen("pointerdown",e=>{
      if(e.button!==0)return;
      box.setPointerCapture(e.pointerId);
      fingers.set(e.pointerId,{x:e.clientX,y:e.clientY});
      const [a,b]=fingers.values();
      if(b)tap=null;
      gesture=b ? {scale:zoom,gap:Math.max(1,distance(a,b)),at:anchor(midpoint(a,b))} :
        {from:a,x:box.scrollLeft,y:box.scrollTop,time:performance.now()};
    });
    listen("pointermove",e=>{
      if(!gesture || !fingers.has(e.pointerId))return;
      fingers.set(e.pointerId,{x:e.clientX,y:e.clientY});
      const [a,b]=fingers.values();
      if(b){
        scale(gesture.scale*distance(a,b)/gesture.gap,gesture.at,midpoint(a,b));
      }else if(gesture.from){
        if(distance(a,gesture.from)>9){gesture.drag=true;tap=null;}
        box.scrollTo(gesture.x+gesture.from.x-a.x,gesture.y+gesture.from.y-a.y);
      }
    });
    function end(e){
      if(!fingers.delete(e.pointerId))return;
      const p={x:e.clientX,y:e.clientY,time:performance.now()};
      if(e.type==="pointerup" && gesture?.from && !gesture.drag &&
         p.time-gesture.time<330 && distance(p,gesture.from)<10){
        if(tap && p.time-tap.time<320 && distance(p,tap)<36)close();
        else tap=p;
      }else tap=null;
      gesture=null;
    }
    for(const name of ["pointerup","pointercancel","lostpointercapture"])listen(name,end);
    const observer=new ResizeObserver(()=>{
      if(dialog.open && span!==box.clientWidth)scale(zoom,center);
    });
    release=()=>{
      release=null;
      listener.abort();
      observer.disconnect();
      if(url)URL.revokeObjectURL(url);
      box.replaceChildren();
    };
    if(point)scale(Math.max(2,point.width*2/box.clientWidth),point,point);
    else scale(1,{u:.5,v:0},{x:middle().x,y:box.getBoundingClientRect().top});
    observer.observe(box);
    source.sharpenComic?.(frame,signal);
  }

  // The CBZ image can have letterboxing inside the button. Measure the
  // visible pixels, not the full hit target, for the point under the finger.
  function inspect(source,blob,p){
    if(!source)return;
    const r=source.getBoundingClientRect();
    let width=r.width,height=r.height;
    if(blob && getComputedStyle(source).objectFit==="contain"){
      const fit=Math.min(width/source.naturalWidth,height/source.naturalHeight);
      width=source.naturalWidth*fit;height=source.naturalHeight*fit;
    }
    const u=clamp(.5+(p.x-r.left-r.width/2)/width);
    const v=clamp(.5+(p.y-r.top-r.height/2)/height);
    open(source,blob,{...p,u,v,width});
  }
  return {init,open,inspect,close};
})();

const comicReader = (() => {
  let current = null,
    host;
  const area = () => document.getElementById("comicReader");
  const el = (id) => document.getElementById(id);
  const direction = () => (el("comicDirection").value === "rtl" ? -1 : 1);
  function close() {
    if (!host) return;
    reset();
    comicMagnifier.close();
    el("comicSurface").replaceChildren();
    current = null;
    area().hidden = true;
  }
  // Delay only taps. A second tap on this same frame inspects the panel
  // instead of racing the page loader. Swipes and keyboard turns stay direct.
  let pending,press,hold;
  function cancelPress(){
    clearTimeout(hold);
    press=null;
  }
  function reset(){
    cancelPress();
    clearTimeout(pending?.timer);
    pending=null;
  }
  const available=()=>!document.body.hasAttribute("aria-busy") && !document.querySelector("dialog[open]") && !document.hidden;
  function bind(surface,pdf){
    const frame=()=>pdf?surface.querySelector("canvas"):current?.image;
    const identity=node=>node?.pageIdentity ?? node;
    const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
    surface.addEventListener("pointerdown",e=>{
      if(!e.isPrimary || e.button!==0 || !available()){reset();return;}
      if(pdf && (!el("reader").classList.contains("comicPage") || e.target.closest(".pdfTextLayer span")))return;
      const source=frame();
      if(!source)return;
      const p={x:e.clientX,y:e.clientY,id:e.pointerId,page:identity(source),time:performance.now()};
      const twice=pending && pending.page===p.page && distance(p,pending)<36;
      reset();
      press={...p,twice};
      if(!pdf){
        surface.setPointerCapture(e.pointerId);
        hold=setTimeout(()=>{
          reset();
          if(available() && source===frame())comicMagnifier.inspect(source,current.blob,p);
        },550);
      }
    });
    surface.addEventListener("pointermove",e=>{
      if(press?.id!==e.pointerId)return;
      if(distance(press,{x:e.clientX,y:e.clientY})>12){
        clearTimeout(hold);press.moved=true;
      }
    });
    surface.addEventListener("pointercancel",reset);
    surface.addEventListener("pointerup",e=>{
      const from=press;
      cancelPress();
      if(!from || from.id!==e.pointerId || from.page!==identity(frame()) || !available())return;
      const dx=e.clientX-from.x,dy=e.clientY-from.y;
      if(!pdf && Math.abs(dx)>30 && Math.abs(dx)>Math.abs(dy)){
        host.step(-Math.sign(dx)*direction());
        return;
      }
      if(from.moved || Math.hypot(dx,dy)>12 || performance.now()-from.time>360 ||
         (window.visualViewport?.scale || 1)>1.02)return;
      if(from.twice){
        comicMagnifier.inspect(frame(),pdf?null:current.blob,from);
        return;
      }
      const focus=readingGestures.focused();
      const left=surface.scrollLeft,top=surface.scrollTop;
      pending={...from,timer:setTimeout(()=>{
        pending=null;
        if(!available() || focus!==readingGestures.focused() || identity(frame())!==from.page ||
           left!==surface.scrollLeft || top!==surface.scrollTop)return;
        const r=surface.getBoundingClientRect(), x=(from.x-r.left)/r.width;
        const side=x<.28?-1:x>.72?1:0;
        if(!side || pdf)readingGestures.comicTap(surface,side);
        else host.step(side*direction());
      },310)};
    });
  }
  function init(config) {
    host = config;
    area().innerHTML = `<div class="comicTools"><label>翻页方向<select id="comicDirection"><option value="ltr">从左向右</option><option value="rtl">从右向左</option></select></label>
    </div>
    <button type="button" id="comicSurface" aria-label="点中央收起或显示工具栏，两侧翻页，双击或长按放大"></button>`;
    comicMagnifier.init();
    const pref = localStorage.getItem("reader.comic.direction");
    if (pref === "rtl") el("comicDirection").value = pref;
    el("comicDirection").onchange = () =>
      localStorage.setItem(
        "reader.comic.direction",
        el("comicDirection").value,
      );
    const surface=el("comicSurface");
    bind(surface,false);
    bind(el("pdfScroll"),true);
    surface.oncontextmenu=e=>e.preventDefault();
    document.addEventListener("visibilitychange",reset);
    surface.onclick = (e) => {
      if (e.detail === 0) comicReader.magnify();
    };
  }
  function show(picture, number, title) {
    close();
    current = { ...picture, number };
    picture.image.alt = title + " · 第 " + (number + 1) + " 页";
    picture.image.draggable = false;
    el("comicSurface").replaceChildren(picture.image);
    area().hidden = false;
  }
  return {
    init,
    close,
    show,
    pageNumber:()=>current?.number+1,
    magnify:()=>{if(current)comicMagnifier.open(current.image,current.blob);},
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
      const files=!!adjacent?.files;
      box.setAttribute("aria-label",files?"切换读物":"切换分话");
      for (const [control,step] of [[prev,-1],[next,1]]) {
        const entry=adjacent?.(step);
        const label=(step<0?"上一":"下一")+(files?"项":"话");
        if(control.firstChild.textContent!==label){
          control.firstChild.textContent=label;
          control.setAttribute("aria-label","切到"+label);
        }
        control.disabled=!entry;
        control.title=entry?.label || "没有可用的"+label;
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
  // Show only the proposed page during a drag. The reader commits once on
  // change. Cancelling the gesture must also restore the slider's value.
  function bindRange(slider,preview){
    let state=null;
    function cancel(){
      preview.hidden=true;
      if(!state)return;
      slider.value=state.page+1;
      fill(slider);
    }
    slider.oninput=()=>{
      fill(slider);
      preview.textContent="第 "+slider.value+" 页";
      preview.hidden=false;
    };
    slider.onchange=async()=>{
      const target=Number(slider.value)-1;
      const from=state;
      preview.hidden=true;
      if(!from || target===from.page)return;
      try{await from.go(target);}
      finally{if(state===from)cancel();}
    };
    slider.onpointercancel=slider.onblur=cancel;
    slider.onkeydown=e=>{
      if(e.key==="Escape" && !preview.hidden){
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    };
    return point=>{
      state=point;
      preview.hidden=true;
      slider.hidden=!point || point.first===point.last;
      if(!point)return;
      slider.min=point.first+1;
      slider.max=point.last+1;
      cancel();
    };
  }
  // The directory is a temporary layer over a live reader. Only a pull on
  // its heading dismisses it. Scrolling tiles and swiping ranges stay local.
  function drawer(panel,head,title,{label,page,pages,count,exit,cover,close}){
    panel.classList.add("readerSheet");
    head.className="readerSheetHead";
    const detail=document.createElement("span");
    detail.textContent=label.replace(/^第\s*0*(\d+)\s*[話话回]$/,"第 $1 话")+
      " · 第 "+(page+1)+" / "+pages+" 页";
    const copy=document.createElement("div");
    copy.append(title,detail);
    const total=document.createElement("small");
    total.textContent=count;
    title.append(total);
    exit.className="readerSheetExit";
    if(!exit.hasAttribute("aria-label"))exit.setAttribute("aria-label","关闭选话");
    exit.title="返回阅读";
    exit.textContent="×";
    head.replaceChildren(copy);
    if(cover){
      const jacket=document.createElement("button");
      jacket.type="button";
      jacket.textContent="封面";
      jacket.setAttribute("aria-label","查看封面");
      jacket.onclick=cover;
      head.append(jacket);
    }
    head.append(exit);

    let drag;
    function cancel(){
      drag=null;
      panel.style.removeProperty("translate");
    }
    head.addEventListener("pointerdown",e=>{
      if(!e.isPrimary || e.button!==0 || e.target.closest("button") || drag){
        cancel();
        return;
      }
      drag={id:e.pointerId,x:e.clientX,y:e.clientY};
      head.setPointerCapture(e.pointerId);
    });
    head.addEventListener("pointermove",e=>{
      if(drag?.id!==e.pointerId)return;
      const dy=e.clientY-drag.y,dx=Math.abs(e.clientX-drag.x);
      if(dy< -8 || (dx>12 && dx>dy))return cancel();
      if(dy>6)panel.style.translate="0 "+Math.min(dy,160)+"px";
    });
    head.addEventListener("pointerup",e=>{
      if(drag?.id!==e.pointerId)return;
      const dy=e.clientY-drag.y,dx=Math.abs(e.clientX-drag.x);
      cancel();
      if(dy>=60 && dy>dx*1.6 && panel.open && head.isConnected)close();
    });
    head.addEventListener("lostpointercapture",cancel);
    head.addEventListener("pointercancel",cancel);
  }
  return {surround,remember,start,moved,bindRange,drawer};
})();

// The picker borrows the current PDF document. It never changes the reader's
// viewport, opens a new document, writes progress or stores artwork on disk.
const comicPageArt=(()=>{
  function dimensions(canvas,w,h){
    if(!(w>0 && h>0 && Number.isFinite(w+h)))throw Error("无效的页面尺寸");
    const scale=Math.min(240/w,320/h);
    canvas.width=Math.max(1,Math.round(w*scale));
    canvas.height=Math.max(1,Math.round(h*scale));
    return scale;
  }
  async function paint(canvas,book,number,pdf,account,signal){
    const active=()=>!signal.aborted && stripSource.account()===account;
    if(book.format==="pdf" || book.pdfSource){
      const doc=await pdf?.();
      if(!active() || !doc)return;
      const page=await doc.getPage(number+1);
      if(!active())return;
      const {width,height}=page.getViewport({scale:1});
      const viewport=page.getViewport({scale:dimensions(canvas,width,height)});
      const task=page.render({canvasContext:canvas.getContext("2d"),viewport});
      const cancel=()=>task.cancel();
      signal.addEventListener("abort",cancel,{once:true});
      try{
        await task.promise;
        return active();
      }finally{
        signal.removeEventListener("abort",cancel);
        // PDF.js defers cleanup while the main reader is still rendering.
        page.cleanup();
      }
    }
    const blob=await stripSource.thumbnail(book,number,signal,account);
    if(!active())return;
    const image=await createImageBitmap(blob);
    try{
      if(!active())return;
      dimensions(canvas,image.width,image.height);
      canvas.getContext("2d").drawImage(image,0,0,canvas.width,canvas.height);
      return true;
    }finally{image.close();}
  }

  function display(grid,book,pdf){
    const account=stripSource.account();
    const queue=Array.from(grid.children);
    const current=queue.findIndex(b=>b.hasAttribute("aria-current"));
    if(current>0)queue.unshift(...queue.splice(current,1));
    const batch=new AbortController();
    const valid=()=>!batch.signal.aborted && !!account && account===stripSource.account();
    async function load(){
      while(queue.length && valid()){
        const slot=queue.shift();
        const number=Number(slot.dataset.page);
        const canvas=document.createElement("canvas");
        canvas.setAttribute("aria-hidden","true");
        const job=new AbortController();
        const stop=()=>job.abort();
        batch.signal.addEventListener("abort",stop,{once:true});
        const timer=setTimeout(stop,8000);
        const cancelled=new Promise(resolve=>job.signal.addEventListener("abort",()=>resolve(false),{once:true}));
        try{
          const ready=await Promise.race([paint(canvas,book,number,pdf,account,job.signal),cancelled]);
          if(ready && !job.signal.aborted && valid() && grid.contains(slot))slot.prepend(canvas);
        }catch{
          // A corrupt or unavailable preview must not prevent a direct jump.
        }finally{
          batch.signal.removeEventListener("abort",stop);
          clearTimeout(timer);
          if(!canvas.isConnected && valid() && grid.contains(slot)){
            slot.dataset.unavailable="";
            slot.title="预览不可用，点此打开第 "+(number+1)+" 页";
          }
        }
      }
    }
    load();
    return ()=>batch.abort();
  }
  return {display};
})();

// The same bounded picker is used for a single image, a comic PDF and a
// continuously scrolling strip. Browsing the page grid is a local preview.
const comicPagePicker=(()=>{
  let panel,source,stopArt;
  const id=name=>document.getElementById(name);
  function close(){
    source=null;
    stopArt?.();
    panel?.close();
  }
  function init(){
    panel=document.createElement("dialog");
    panel.id="stripPageDialog";
    panel.setAttribute("aria-labelledby","stripPageLabel");
    panel.innerHTML=`<form novalidate>
      <div class="pagePickerHead">
        <label id="stripPageLabel" for="stripNumber">跳到指定页</label>
        <button id="pageArtToggle" type="button" aria-pressed="false" aria-label="图页预览">
          <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <rect x="2" y="2" width="16" height="16" rx="3"/><circle cx="7" cy="7" r="1.5"/><path d="m3 16 5-5 3 3 3-4 4 5"/>
          </svg>预览
        </button>
        <button type="button" class="pagePickerClose" aria-label="取消">×</button>
      </div>
      <p id="stripPageHint"></p>
      <div class="pagePickerEntry">
        <input id="stripNumber" type="text" inputmode="numeric" autocomplete="off" maxlength="12"
          aria-describedby="stripPageHint stripPageError" required>
        <button class="primary" type="submit">跳转</button>
      </div>
      <p id="stripPageError" role="alert"></p>
      <div class="pagePickerNav">
        <button type="button" aria-label="上一组页码">‹</button>
        <button type="button" id="pagePickerHere" title="定位当前页"></button>
        <button type="button" aria-label="下一组页码">›</button>
      </div>
      <div class="pagePickerGrid" role="group" aria-label="选择页码"></div>
    </form>`;
    // Keep this dialog ahead of the strip for older Android Back handlers.
    id("strip").before(panel);
    panel.querySelector(".pagePickerClose").onclick=close;
    panel.onclick=e=>{
      if(e.target!==panel)return;
      const r=panel.getBoundingClientRect();
      if(e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom)close();
    };
    panel.onclose=()=>{
      if(panel.open)return;
      source=null;
      stopArt?.();
      stopArt=null;
      id("pageArtToggle").onclick=null;
      const grid=panel.querySelector(".pagePickerGrid");
      grid.onpointerdown=grid.onpointerup=grid.onpointercancel=null;
      for(const button of panel.querySelectorAll(".pagePickerNav button"))button.onclick=null;
      panel.querySelector("form").onsubmit=null;
      panel.querySelector(".pagePickerGrid").replaceChildren();
      id("stripPageHint").textContent=id("stripNumber").value=id("stripPageError").textContent="";
    };
  }
  function open({title,page,first,last,offline,go,book,pdf}){
    if(panel?.open)return;
    if(!panel)init();
    const input=id("stripNumber"),error=id("stripPageError");
    const low=first+1,high=last+1,here=page+1;
    const grid=panel.querySelector(".pagePickerGrid");
    const row=panel.querySelector(".pagePickerNav");
    const [prev,locate,next]=row.children;
    const toggle=id("pageArtToggle");
    const key="reader.pageArt."+(offline?"offline.":"online.")+stripSource.deviceOwner();
    let illustrated=offline || !navigator.connection?.saveData;
    try{
      const stored=localStorage.getItem(key);
      if(stored!=null)illustrated=stored==="on";
    }catch{}
    const size=12;
    const group=Math.floor((here-low)/size);
    let index=group;
    source=go;
    const select=n=>{
      if(!panel.open || !source)return;
      const commit=source;
      close();
      if(n!==here)commit(n-1);
    };
    function draw(i){
      stopArt?.();
      stopArt=null;
      toggle.setAttribute("aria-pressed",String(illustrated));
      toggle.title=illustrated?"只显示页码":"显示图页预览";
      panel.classList.toggle("illustrated",illustrated);
      index=i;
      const start=low+i*size,end=Math.min(high,start+size-1);
      prev.disabled=start===low;
      next.disabled=end===high;
      locate.textContent="当前第 "+here+" 页";
      grid.replaceChildren();
      for(let n=start;n<=end;n++){
        const cell=document.createElement("button");
        cell.type="button";
        cell.dataset.page=n-1;
        const label=document.createElement("span");
        label.textContent=String(n);
        cell.append(label);
        cell.setAttribute("aria-label","第 "+n+" 页");
        if(n===here)cell.setAttribute("aria-current","page");
        cell.onclick=e=>{if(!swiped || !e.detail)select(n);};
        grid.append(cell);
      }
      if(illustrated)stopArt=comicPageArt.display(grid,book,pdf);
    }
    toggle.onclick=()=>{
      illustrated=!illustrated;
      try{localStorage.setItem(key,illustrated?"on":"off");}catch{}
      draw(index);
    };
    let press,swiped=false;
    grid.onpointerdown=e=>{
      swiped=false;
      press=e.isPrimary && e.button===0 && e.pointerType!=="mouse" ? e : null;
    };
    grid.onpointercancel=()=>{press=null;};
    grid.onpointerup=e=>{
      const start=press;
      press=null;
      if(!start || start.pointerId!==e.pointerId)return;
      const dx=e.clientX-start.clientX,dy=e.clientY-start.clientY;
      if(Math.abs(dx)<44 || Math.abs(dx)<Math.abs(dy)*1.6)return;
      // A swipe past either edge must not click the tile or fetch it again.
      swiped=true;
      const target=dx<0 ? next : prev;
      if(!target.disabled)target.click();
    };
    row.hidden=high-low<size;
    prev.onclick=()=>draw(index-1);
    next.onclick=()=>draw(index+1);
    locate.onclick=()=>draw(group);
    draw(group);
    input.min=low;
    input.max=high;
    input.value=here;
    error.textContent="";
    input.removeAttribute("aria-invalid");
    input.oninput=()=>{
      error.textContent="";
      input.removeAttribute("aria-invalid");
    };
    id("stripPageHint").textContent=title+" · "+(offline?"已下载第 ":"第 ")+low+" 至 "+high+" 页";
    panel.querySelector("form").onsubmit=e=>{
      e.preventDefault();
      const text=input.value.normalize("NFKC").trim();
      const n=Number(text);
      if(!/^\d+$/.test(text) || !Number.isSafeInteger(n) || n<low || n>high){
        error.textContent="请输入 "+low+" 至 "+high+" 之间的整数。";
        input.setAttribute("aria-invalid","true");
        input.focus();
        input.select();
        return;
      }
      select(n);
    };
    panel.showModal();
    panel.scrollTop=0;
    if(matchMedia("(pointer:fine)").matches){
      input.focus();
      input.select();
    }
  }
  return {open,close};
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
  let refresh;
  function mountRecords(){
    const row=document.createElement("div");
    row.className="comicRecords";
    id("downloadBook").before(row);
    undo.push(()=>row.remove());
    for(const [name,icon] of [["downloadBook","download"],["bookMarks","bookmark"],["history","list"]]){
      const control=id(name);
      move(control,row);
      const label=control.querySelector("summary") || control;
      const symbol=room.icon(icon);
      label.prepend(symbol);
      undo.push(()=>symbol.remove());
      if(control.tagName==="DETAILS"){
        control.name="comicRecord";
        undo.push(()=>control.removeAttribute("name"));
      }
    }
  }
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
    const update=comicTravel.bindRange(slider,preview);
    seek.onclick=()=>{
      if(!point)return;
      const from=point;
      fold();
      comicPagePicker.open({
        ...from,pdf:()=>pdfReader?.state.book.id===from.book.id ? pdfReader.ready : null,
        offline:!!offline,title:id(offline?"title":"readBook").textContent,
        go:page=>{if(from===point && reader.isConnected && !reader.hidden)from.go(page);}
      });
    };
    refresh=state=>{
      point=state;
      steps.update(point?.adjacent);
      update(point);
      seek.disabled=!point;
      seek.setAttribute("aria-description","跳到指定页");
    };
    undo.push(()=>{comicPagePicker.close();refresh=null;steps.remove();});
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
    reader.tabIndex=-1;
    undo.push(()=>reader.removeAttribute("tabindex"));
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
      mountRecords();
      if(mode==="pdf") {
        move(id("pdfOriginalTools"),sheet,true);
      }
    }
    if(mode==="image")move(id("comicReader").querySelector(":scope > .comicTools"),sheet,true);
    const quick=document.createElement("div");
    quick.className="comicQuick";
    quick.innerHTML=`<button type="button" id="comicPick" aria-haspopup="dialog">
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
        <path d="M2 2h6v6H2zM12 2h6v6h-6zM2 12h6v6H2zM12 12h6v6h-6z"/>
      </svg>选页</button>
      <button type="button" aria-haspopup="dialog">
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
        <circle cx="8" cy="8" r="6"/><path d="m12.5 12.5 5 5M5 8h6M8 5v6"/>
      </svg>放大图页</button>`;
    const zoom=quick.lastElementChild;
    zoom.id=mode==="pdf"?"comicPdfZoom":"comicZoom";
    zoom.title="也可在图页上双击放大";
    quick.firstElementChild.onclick=()=>id("comicSeek").click();
    if(mode==="pdf"){
      const surface=id("pdfScroll");
      surface.setAttribute("aria-label","点中央收起或显示工具栏，两侧翻阅，双击放大");
      undo.push(()=>surface.removeAttribute("aria-label"));
      zoom.onclick=()=>comicMagnifier.open(surface.querySelector("canvas"));
    }else zoom.onclick=comicReader.magnify;
    sheet.prepend(quick);
    undo.push(()=>quick.remove());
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
    seek.setAttribute("aria-haspopup","dialog");
    id("position").before(seek);
    move(id("position"),seek);
    mountDock(reader,offline,seek);
    fold();
  }
  return {set,fold,back,position:state=>refresh?.(state)};
})();
