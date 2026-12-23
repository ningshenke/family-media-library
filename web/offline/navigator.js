"use strict";

// WebView can be killed before localStorage reaches disk. Restore presentation choices
// from the same origin's strict IndexedDB transactions used for the device login.
function rememberReadingTheme(key,value) {
  localStorage.setItem(key,value);
  readerDeviceSession.writePreference?.(key,value).catch(()=>{});
}
async function restoreReadingTheme(key,apply) {
  const before=localStorage.getItem(key);
  const saved=await readerDeviceSession.readPreference?.(key).catch(()=>null);
  if(saved && localStorage.getItem(key)===before && saved!==before) {
    localStorage.setItem(key,saved);
    apply();
  }
}

// Legacy unscoped settings remain the upgrade defaults. New text choices
// (including a preset the member applied) belong only to this account.
const temporaryTextChoices=new Map();
function textChoice(key){
  const scoped=readingPresets.key(key);
  return (scoped?localStorage.getItem(scoped):temporaryTextChoices.get(key)) ?? localStorage.getItem(key);
}
function saveTextChoice(key,value){
  const scoped=readingPresets.key(key);
  if(scoped)rememberReadingTheme(scoped,value);
  else temporaryTextChoices.set(key,value);
}

function bookNavigation(detail) {
  const toc=readingToc(detail);
  return {count:detail.pages,chapters:toc.map(c=>[c.page,c.offset||0]),units:detail.pageUnits || []};
}

function mountBookNavigator(host, run, go, saveScroll, peek, peekBatch) {
  host.innerHTML = `<div class="journeyChapterLine" hidden>
      <label>本章进度 <span class="journeyRemaining"></span><output class="journeyChapterValue"></output>
        <input class="journeyChapterRange" aria-label="本章进度" type="range" min="0" max="100" step="0.1"></label>
    </div><div class="journeyLine"><label>全书进度 <output class="journeyValue"></output>
    <input class="journeyRange" aria-label="全书进度" type="range" min="0" max="100" step="0.1"></label>
    <small class="journeyEnd" hidden></small></div>
    <div class="journeySeek">
      <div class="journeyModes" role="group" aria-label="跳转方式">
        <button type="button" data-unit="page">页码</button>
        <button type="button" data-unit="chapter">章节</button>
        <button type="button" data-unit="percent">百分比</button>
      </div>
      <form class="journeyForm" novalidate>
        <input class="journeyNumber" type="text" autocomplete="off" maxlength="24" required aria-describedby="jumpError">
        <button type="submit">跳转</button>
      </form>
      <p id="jumpError" role="alert" hidden></p>
    </div>
    <button type="button" class="journeyBack" hidden><span>回到跳转前</span><small></small></button>
    <label hidden>阅读主题<select class="journeyTheme"><option value="paper">纸白</option><option value="warm">暖纸</option><option value="green">豆绿</option><option value="night">深色</option></select></label>`;
  const find = name => host.querySelector(".journey"+name);
  const number=find("Number"), range=find("Range"), value=find("Value"), theme=find("Theme");
  const units=[...find("Modes").children], error=host.querySelector("#jumpError");
  let mode="page", map=null, prefix=[], position=null;
  const menu=readingMenu(host,run,visit,theme,applyTheme,()=>{
    if(!position || !map)return false;
    const next=position.page+1;
    if(available && !available(next)){
      textTools.notify("下一页未下载，自动翻屏已停止。");
      return false;
    }
    return true;
  });
  // A handful of very short chapters can be read in one request. Keep the
  // cache local to a single preview or reverse turn, never across books.
  async function neighbor(page,step,signal,cache,continues){
    if(cache.has(page))return cache.get(page);
    if(peekBatch && map && !map.order && map.units.length===map.count){
      const pages=[];
      for(let p=page;pages.length<8 && continues(p) && !cache.has(p) && map.units[p]<=48;p+=step)
        pages.push(p);
      if(pages.length>=3){
        try{
          const items=await peekBatch(pages,signal,step>0);
          for(const item of items)cache.set(item.page,item);
        }catch(error){
          // A failed speculative neighbor must not block the requested page.
          if(signal?.aborted)throw error;
        }
      }
    }
    if(!cache.has(page))cache.set(page,await peek(page,signal));
    return cache.get(page);
  }
  const flow=mountTextFlow({run,go,finish,peek,neighbor,layout:menu.trackLine,continued:()=>{
    // Drawing the adjacent article disarms the original gesture. The wheel
    // or finger may still be moving when its position write completes.
    lastY=scrollY;
    scheduleScrollSave();
  }});
  function visibleEnd(edge){
    if(!position || !map)return "";
    const last=flow.lastPreviewPage() ?? position.page;
    if(readable(last+1))return "";
    if(last===position.page){
      const row=readingLines(article).at(-1);
      if(!row || row.bottom>edge || row.top<readingTop())return "";
    }else if(flow.nextScreen(edge)?.page!==last+1)return "";
    return map.partial || last<map.count-1?"下载":"全书";
  }
  const screens=[],breaks=new Map();
  const article=document.getElementById("text");
  const typesetting=()=>[innerWidth,article.clientWidth,article.dataset.face,flow.mode(),
    document.documentElement.dataset.readingFocus,
    ...["size","leading","tracking","indent","gap","inset"].map(key=>article.style.getPropertyValue("--book-"+key))].join("|");
  const layoutKey=view=>[typesetting(),innerHeight,view.height].join("|");
  const pageKey=()=>position.page+"/"+position.offset;
  // When reconstructing a previous screen there can be room for the first
  // line of the screen we just left (e.g. a paragraph starts after a gap).
  // Keep that line for the return trip. Never persist device-sized breaks.
  function reverseEdge(view){
    if(!position || !breaks.size)return;
    const cut=breaks.get(pageKey());
    if(!cut || cut.layout!==layoutKey(view) ||
       Math.abs(article.getBoundingClientRect().top-view.top-cut.top)>=1)return;
    const block=cut.page===position.page?article:flow.previewPage(cut.page)?.block;
    if(!block || block.textContent!==cut.text)return;
    const rows=readingLines(block);
    const row=rows[cut.index];
    if(!row || row.top<=view.top || row.bottom>view.bottom)return;
    // The returned screen must still show a complete line of its own.
    if(!cut.index && (block===article || !readingLines(article).some(r=>r.top>=view.top && r.bottom<row.top)))return;
    return row.top;
  }
  function rememberBreak(from,layout){
    if(!position || position.page>from.page || (position.page===from.page && position.offset>=from.offset))return;
    const key=pageKey();
    breaks.delete(key);
    breaks.set(key,{...from,layout,top:article.getBoundingClientRect().top-readingTop()});
    if(breaks.size>64)breaks.delete(breaks.keys().next().value);
    menu.trackLine();
  }
  function readable(page){
    return page>=0 && (available ? available(page) : page<map.count);
  }
  // Remember actual screen starts so going back across a storage boundary
  // restores what the reader saw. Never put these in the explicit jump trail.
  async function screen(dir,signal,canContinue,turnAdjacent){
    const expected=position;
    await finish();
    if(!position || position!==expected || signal?.aborted)return;
    let view=readingPageViewport();
    const articleTop=()=>article.getBoundingClientRect().top-readingTop();
    const from={page:position.page,offset:position.offset,top:articleTop()};
    const style=typesetting();
    const layout=layoutKey(view);
    if(dir<0 && flow.mode()!=="scroll"){
      from.index=readingLines(article).findIndex(row=>row.top>=view.top);
      from.text=article.textContent;
    }
    const cut=dir>0?reverseEdge(view):undefined;
    if(cut!=null)view={...view,bottom:cut};
    const prior=screens.at(-1);
    if(prior && (prior.to!==position || prior.offset!==from.offset || prior.layout!==layout))screens.length=0;
    const next=dir>0 && flow.nextScreen(view.bottom,cut!=null);
    readingGestures.hideTools();
    if(dir<0){
      // Browser bars can slide while a previous page or its annotations
      // load. Reuse only this turn's raw pages, never a stale line break.
      // Width, typography, scrolling and navigation still cancel the turn.
      const valid=()=>position===expected && !signal?.aborted && from.offset===expected.offset &&
        Math.abs(articleTop()-from.top)<1 && style===typesetting();
      const pages=new Map();
      while(valid()){
        view=readingPageViewport();
        const restore=screens.at(-1)?.from;
        const previous=restore || await flow.previousScreen(view,signal,pages);
        if(!valid())return;
        if(view.height!==readingPageViewport().height){
          screens.length=0;
          continue;
        }
        if(!previous)break;
        let resize=false;
        await go(previous.page,previous.offset,{resume:true,flowAnchor:raw=>{
          if(!valid())return null;
          if(view.height!==readingPageViewport().height){
            resize=true;
            return null;
          }
          if(!restore && raw!==previous.raw)throw Error("正文已变化，请重新翻屏。");
          return previous.offset;
        }},null,signal);
        if(resize){
          screens.length=0;
          continue;
        }
        if(restore && position?.page===restore.page && position.offset===restore.offset){
          shiftReadingSurface(article,articleTop()-restore.top);
          screens.pop();
          if(screens.length)screens.at(-1).to=position;
        }else if(!restore && from.index>=0){
          // A chapter opening may leave room for the header. Keep it
          // unless it would push an unread line under the bottom dock.
          const inset=articleTop();
          if(!previous.offset && inset>0 && inset+previous.needed>view.height)
            shiftReadingSurface(article,inset);
          rememberBreak(from,layoutKey(view));
        }
        return;
      }
      if(!valid())return;
    }
    if(stepReadingScreen(article,dir,false,view)){
      await checkpoint();
    }else{
      const page=next ? next.page : from.page+dir;
      if(canContinue && !canContinue())return;
      if(!readable(page)){
        // A fitted screen may end several short chapters beyond position.page.
        // Only an explicit turn may leave this book, never a timed advance.
        if(!signal && typeof readingList!=="undefined" && readingList.neighbor(dir))await readingList.turn(dir);
        return;
      }
      if(next){
        await go(page,next.offset,{resume:true,flowAnchor:raw=>{
          if(next.raw!=null && next.raw!==raw)throw Error("正文已变化，请重新翻屏。");
          return next.offset;
        }},null,signal);
      }else{
        await turnAdjacent(dir,signal);
        if(signal?.aborted || position?.page!==page)return;
        stepReadingScreen(article,dir,true);
        await checkpoint();
      }
    }
    if(dir<0 && from.index>=0)rememberBreak(from,layoutKey(view));
    if(dir>0 && position && (position.page!==from.page || position.offset!==from.offset)){
      screens.push({from,to:position,offset:position.offset,layout});
      if(screens.length>64)screens.shift();
    }
  }
  const trail=[],back=find("Back"),undo=document.getElementById("undoJump");
  function renderTrail(){
    const last=trail.at(-1);
    back.hidden=undo.hidden=!last;
    const detail=last ? last.label : "";
    back.querySelector("small").textContent=detail;
    undo.title=last ? "回到跳转前 · "+detail : "";
  }
  function clearTrail(){
    trail.length=0;
    renderTrail();
    number.value="";
    clearError();
  }
  // Ordinary scrolling, search and narration also repaint the page. Only
  // remember an explicit jump after it succeeded in this reading session.
  async function visit(page,offset=0,options={},returning=false){
    const from=position;
    if(!from || !map)return;
    if(available && !available(page))throw Error("目标页未下载，请选择已下载的位置。");
    await finish();
    if(position!==from)return;
    const session=map;
    const source={page:from.page,offset:from.offset};
    await go(page,offset,options);
    if(session!==map || !position || position===from || position.page!==page)return;
    if(returning)trail.pop();
    else if(source.page!==position.page || source.offset!==position.offset){
      const n=(map.order ? map.order.indexOf(source.page) : source.page)+1;
      const title=menu.titleAt(source.page,source.offset);
      source.label=(title ? title+" · " : "")+"第 "+n+" 页";
      trail.push(source);
      if(trail.length>12)trail.shift();
    }
    renderTrail();
  }
  undo.onclick=back.onclick=()=>{
    const here=trail.at(-1);
    if(!here)return;
    menu.dismiss();
    run(()=>visit(here.page,here.offset,{resume:true},true));
  };
  let paperPort=null;
  const strip=document.getElementById("strip");
  function syncPaper(){
    const paper=strip?.open || document.body.dataset.panel==="watch" ? "night" : document.documentElement.dataset.readingTheme;
    try{
      paperPort?.postMessage(paper || (document.documentElement.dataset.appearance==="dark" ? "night" : "default"));
      paperPort?.postMessage(strip?.open && strip.hasAttribute("data-scrolling") ? "strip:active" : "strip:idle");
    }
    catch{paperPort=null;}
  }
  window.addEventListener("message",event=>{
    if(event.source || event.data!=="family-paper-v1" || !event.ports[0])return;
    paperPort?.close();paperPort=event.ports[0];
    menu.light.attach(paperPort);
    paperPort.onmessage=({data})=>{
      if(typeof data==="string" && data.startsWith("light:"))menu.light.receive(data);
      if((data==="system:light" || data==="system:dark") && typeof libraryAppearance!=="undefined")
        libraryAppearance.setSystem(data==="system:dark");
    };
    syncPaper();
  });
  new MutationObserver(syncPaper).observe(document.documentElement,{attributes:true,attributeFilter:["data-appearance"]});
  new MutationObserver(syncPaper).observe(document.body,{attributes:true,attributeFilter:["data-panel"]});
  if(strip)new MutationObserver(syncPaper).observe(strip,{attributes:true,attributeFilter:["open","data-scrolling"]});
  // Only manual movement should replace an exact search, speech or resume
  // position. A scroll event can arrive one frame after the user leaves.
  let quietTimer, deadline, dirty=false, gestureUntil=0, lastY=scrollY;
  function clearPending(){
    clearTimeout(quietTimer);
    clearTimeout(deadline);
    deadline=null;
    dirty=false;
  }
  function stopGesture(){
    clearPending();
    gestureUntil=0;
  }
  function gesture(event){
    if(!position || event.ctrlKey || document.querySelector("dialog[open]") ||
       event.target.closest?.("#readingDock"))return;
    gestureUntil=performance.now()+1600;
  }
  window.addEventListener("wheel",gesture,{passive:true});
  window.addEventListener("touchmove",gesture,{passive:true});
  window.addEventListener("pointerdown",event=>{
    // Changing text size realigns the same sentence. Do not mistake the
    // resulting scroll for the tail of a previous manual reading gesture.
    if(event.target.closest?.("#readingDock,#enterReadingFocus"))gestureUntil=0;
    else if(event.clientX>=document.documentElement.clientWidth)gesture(event);
  });
  window.addEventListener("keydown",event=>{
    if(["PageUp","PageDown","ArrowDown","ArrowUp","Home","End"," "].includes(event.key) && !event.target.closest("input,select,button,textarea"))gesture(event);
  });
  function moved(){
    return position && performance.now()<=gestureUntil && scrollY!==lastY;
  }
  window.addEventListener("scroll",()=>{
    // With passive listeners the compositor may have already advanced
    // scrollY when wheel fires. Compare against the previous scroll event.
    const manual=moved() && !menu.isOpen();
    const forward=scrollY>lastY;
    lastY=scrollY;
    if(!manual)return;
    textTools.closeExtra();
    scheduleScrollSave();
    flow.advance(forward);
  },{passive:true});
  function scheduleScrollSave(){
    dirty=true;
    gestureUntil=Math.max(gestureUntil,performance.now()+300);
    clearTimeout(quietTimer);
    quietTimer=setTimeout(autoSave,220);
    deadline??=setTimeout(autoSave,4000);
  }
  function autoSave(){
    if(document.body.hasAttribute("aria-busy")){
      clearTimeout(quietTimer);
      quietTimer=setTimeout(autoSave,220);
      return;
    }
    backgroundSave();
  }
  function finish(keepalive=false){
    return dirty || moved() ? checkpoint(keepalive) : position?.writing;
  }
  function backgroundSave(){
    const expected=position;
    finish(true)?.catch(error=>{
      if(expected===position)textTools.notify(error.message || "阅读位置保存失败",true);
    });
  }
  document.addEventListener("visibilitychange",()=>{if(document.hidden)backgroundSave();});
  window.addEventListener("pagehide",backgroundSave);

  function checkpoint(keepalive=false){
    clearPending();
    lastY=scrollY;
    const expected=position;
    if(!expected)return;
    const article=document.getElementById("text"),rect=article.getBoundingClientRect();
    if(rect.bottom<readingTop()+10 || rect.top>=window.innerHeight || !article.readerProjection)return expected.writing;
    const {page,length}=expected;
    let offset=0;
    if(rect.top < readingTop()-1){
      const caret=menu.anchor();
      if(!caret)return expected.writing;
      const span=document.createRange();
      span.selectNodeContents(article);
      span.setEnd(caret.startContainer,caret.startOffset);
      offset=Math.max(0,Math.min(length-1,article.readerProjection.source(Array.from(span.toString()).length)));
    }
    // A slow write must not disable Back. Coalesce movement, including a
    // return to the original line, while the previous revision is in flight.
    expected.target=offset;
    if(!expected.writing && expected.offset!==offset){
      expected.writing=(async()=>{
        try{
          while(position===expected && expected.offset!==expected.target){
            const next=expected.target;
            await saveScroll(page,next,keepalive);
            if(position!==expected)return;
            expected.offset=next;
            display(page,next,length);
            // On a slow save the scroll frame may already have painted
            // using the old anchor. Reapply its successor's line boundary.
            if(breaks.size)menu.trackLine();
          }
        }finally{expected.writing=null;}
      })();
    }
    return expected.writing;
  }
  function applyTheme() {
    const saved=textChoice("reader.text.theme") || "paper";
    theme.value=Array.from(theme.options).some(o=>o.value===saved) ? saved : "paper";
    document.documentElement.dataset.readingTheme=theme.value;
    menu.swatches();
    syncPaper();
  }
  theme.onchange=()=>{saveTextChoice("reader.text.theme",theme.value);applyTheme();};
  window.addEventListener("storage",e=>{if(e.key===readingPresets.key("reader.text.theme") && map) applyTheme();});
  function clearError(){
    error.hidden=true;
    error.textContent="";
    number.removeAttribute("aria-invalid");
  }
  function invalid(message){
    error.textContent=message;
    error.hidden=false;
    number.setAttribute("aria-invalid","true");
    number.focus();
    number.select();
  }
  function limit(){
    return mode==="percent" ? 100 : mode==="chapter" ? map.chapters.length : map.count;
  }
  function configure(){
    for(const choice of units){
      choice.disabled=choice.dataset.unit==="chapter" && !map.chapters.length;
      choice.setAttribute("aria-pressed",String(choice.dataset.unit===mode));
    }
    const percent=mode==="percent";
    const label=percent ? (map.partial ? "下载范围百分比" : "全书百分比") : mode==="chapter" ? "章节序号" : "页码";
    number.setAttribute("aria-label",label);
    number.inputMode=percent?"decimal":"numeric";
    number.placeholder=(percent?"0–100%":"1–"+limit());
    number.value="";
    clearError();
  }
  for(const choice of units)choice.onclick=()=>{
    if(!map || mode===choice.dataset.unit)return;
    mode=choice.dataset.unit;
    configure();
  };
  number.oninput=clearError;
  function paint(input,percent){
    input.value=String(percent);
    input.style.setProperty("--at",input.value+"%");
  }
  function show(fraction) {
    const percent=Math.max(0,Math.min(100,100*fraction));
    value.textContent=Number(percent.toFixed(1))+"%";
    paint(range,percent);
    range.setAttribute("aria-valuetext",value.textContent);
  }
  // Use source characters, not rendered lines. Page boundaries need not
  // coincide with chapters. Reuse the prefix table used by whole-book jumps.
  let starts=[], available=null;
  const chapterControl=find("ChapterRange"), chapterLine=find("ChapterLine");
  function location(target) {
    let lo=0, hi=map.count-1;
    while(lo<hi){
      const mid=Math.floor((lo+hi)/2);
      if(prefix[mid+1]<=target)lo=mid+1;else hi=mid;
    }
    return {page:map.order?.[lo] ?? lo,offset:target-prefix[lo]};
  }
  function spanAt(page,offset) {
    if (!starts.length || prefix[page]==null) return null;
    const at=prefix[page]+offset;
    let lo=0,hi=starts.length;
    while(lo<hi){
      const mid=Math.floor((lo+hi)/2);
      if(starts[mid]<=at)lo=mid+1;else hi=mid;
    }
    if (!lo) return null;
    const first=starts[lo-1], last=(starts[lo]??prefix[map.count])-1;
    if (last<=first || at>last) return null;
    if (available && (!available(location(first).page) || !available(location(last).page))) return null;
    return {first,last,remaining:last-at,percent:100*(at-first)/(last-first)};
  }
  function showChapter(span) {
    chapterLine.hidden=!span;
    chapterControl.disabled=!span;
    if (!span) return;
    const percent=Number(span.percent.toFixed(1))+"%";
    const remaining=span.remaining ? "剩约 "+span.remaining.toLocaleString("zh-CN")+" 字" : "本章末尾";
    paint(chapterControl,span.percent);
    chapterControl.setAttribute("aria-valuetext",percent+"，"+remaining);
    find("ChapterValue").textContent=percent;
    find("Remaining").textContent=remaining;
  }
  function preview(at) {
    menu.preview(at.page,at.offset);
    const span=spanAt(at.page,at.offset);
    // Keep the whole-book slider under the finger even as it crosses the
    // boundary of a partly downloaded chapter.
    if(pending?.slider===range){
      if(chapterLine.hidden)return;
      chapterLine.style.visibility=span ? "" : "hidden";
      if(!span)return;
    }else chapterLine.style.visibility="";
    showChapter(span);
  }
  function chapterTarget(){
    if (!position) return;
    const span=spanAt(position.page,position.offset);
    if (!span) return;
    return location(span.first+Math.round((span.last-span.first)*Number(chapterControl.value)/100));
  }
  function target(fraction) {
    if (!map?.count) return;
    const n=map.count, at=i=>map.order?.[i] ?? i;
    if (prefix.length) {
      return location(Math.round(Math.max(0,prefix[n]-1)*fraction));
    }
    const scaled=n*fraction, i=Math.min(n-1,Math.floor(scaled));
    return {page:at(i), offset:0, pageFraction:scaled-i};
  }
  function seek(at){
    if(!at || !map)return;
    if(available && !available(at.page)){
      error.textContent="目标页未下载，请选择已下载的位置。";
      error.hidden=false;
      return;
    }
    menu.dismiss();
    run(()=>visit(at.page,at.offset,{pageFraction:at.pageFraction}));
  }
  const sheet=host.closest("dialog");
  let pending=null;
  function restore(){
    pending=null;
    if(!position)return;
    const {page,offset,length}=position;
    const fraction=fractionAt(page,offset,length);
    if(fraction!=null)show(fraction);
    preview({page,offset});
  }
  for(const slider of [chapterControl,range]){
    slider.oninput=()=>{
      if(!position)return;
      clearError();
      const at=slider===range ? target(Number(range.value)/100) : chapterTarget();
      if(!at)return;
      pending={slider,at};
      show(slider===range ? Number(range.value)/100 : fractionAt(at.page,at.offset));
      preview(at);
    };
    slider.onchange=()=>{
      if(pending?.slider!==slider)return;
      const {at}=pending;
      restore();
      seek(at);
    };
    slider.onpointercancel=slider.onblur=()=>{if(pending?.slider===slider)restore();};
  }
  sheet.addEventListener("keydown",e=>{
    if(e.key==="Escape" && pending){
      e.preventDefault();
      e.stopPropagation();
      restore();
    }
  },true);
  sheet.addEventListener("close",()=>{
    restore();
    if(!sheet.open){clearError();number.value="";}
  });
  host.querySelector("form").onsubmit=e=>{
    e.preventDefault();
    if(!map)return;
    const percent=mode==="percent";
    const text=number.value.normalize("NFKC").trim();
    const n=Number(text),min=percent?0:1,max=limit();
    if(!(percent ? /^(?:\d+(?:\.\d+)?|\.\d+)$/ : /^\d+$/).test(text) ||
       !Number.isFinite(n) || n<min || n>max){
      invalid(percent ? "请输入 0 至 100 之间的百分比。" : "请输入 1 至 "+max+" 之间的整数。");
      return;
    }
    if(percent)return seek(target(n/100));
    const [page,offset]=mode==="chapter" ? map.chapters[n-1] : [map.order?.[n-1] ?? n-1,0];
    seek({page,offset});
  };
  function update(page,offset,raw) {
    if(!map)return;
    const length=Array.from(raw).length;
    stopGesture();
    position={page,offset,length};
    display(page,offset,length);
    const next=page+1;
    const heading=menu.soleHeading(page,raw);
    const missing=available && !available(next) && (map.partial || next<map.count);
    const end=missing ? (heading && !map.partial ? "已到下载范围末尾，联网后可下载后续" : "已到下载范围末尾") :
      !map.partial && next>=map.count ? "已读至全书末尾" : "";
    const start=page>0 && available && !available(page-1)?"已到下载范围开头":"";
    flow.update(page,raw,start,end,menu.titleAt,heading,readable,menu.sameChapter);
  }
  function display(page,offset,length){
    const fraction=fractionAt(page,offset,length);
    const span=spanAt(page,offset);
    menu.progress(page,offset,fraction,map.partial,span);
    showChapter(span);
    range.disabled=fraction==null;
    if(range.disabled){value.textContent="当前页不在目录中";return;}
    show(fraction);
  }
  function fractionAt(page,offset,length) {
    if(!map?.count) return null;
    const i=map.order ? map.order.indexOf(page) : page;
    if(i<0 || i>=map.count) return null;
    return prefix.length ? (prefix[i]+offset)/Math.max(1,prefix[map.count]-1) :
      (i+offset/Math.max(1,length-1))/map.count;
  }
  function close(){
    screens.length=0;breaks.clear();
    flow.reset();
    menu.reset();
    pending=null;clearTrail();
    chapterLine.style.visibility="";
    stopGesture();
    map=null;position=null;prefix=[];starts=[];available=null;
    host.hidden=true;
    showChapter(null);
    delete document.documentElement.dataset.readingTheme;
    syncPaper();
  }
  function open(data,toc,includes=null){
    screens.length=0;breaks.clear();
    flow.open();
    stopGesture();
    pending=null;clearTrail();
    map=data;prefix=[];position=null;starts=[];available=includes;
    if(!map?.count){close();return;}
    if(map.units.length===map.count){
      prefix=[0];for(const length of map.units)prefix.push(prefix[prefix.length-1]+Math.max(1,length));
      if (!map.partial && !map.order) {
        starts=map.chapters.map(([page,offset])=>prefix[page]+offset);
        if (starts.some((n,i)=>!Number.isSafeInteger(n) || n<0 || n>=prefix[map.count] ||
          i>0 && n<starts[i-1])) starts=[];
      }
    }
    mode="page";
    host.querySelector(".journeyLine label").firstChild.textContent=map.partial ? "下载范围进度 " : "全书进度 ";
    range.setAttribute("aria-label",map.partial?"下载范围进度":"全书进度");
    units[2].title=map.partial?"下载范围百分比":"全书百分比";
    host.hidden=false;configure();applyTheme();menu.mount(toc);
  }
  function excerptSource(first){
    const origin=position;
    if(!origin || !readable(first))return null;
    const valid=()=>origin===position;
    function boundary(page){
      if(readable(page))return "";
      return map.partial || page<map.count ? "下一页未下载，已到本机可选范围末尾" : "已到全书末尾";
    }
    return {valid,boundary,displayed:flow.displayed,
      async read(page,signal){
        if(!valid() || !readable(page))throw Error("原文已改变");
        const raw=flow.displayed(page) ?? (await peek(page,signal)).raw;
        if(!valid() || signal.aborted)throw Error("已退出续选");
        return raw;
      }
    };
  }
  return {excerptSource,previewSelection:flow.selection,previewPage:flow.previewPage,refreshPreview:flow.refreshPreview,
    open,update,close,target,fractionAt,checkpoint,finish,stopGesture,screen,fit:flow.fit,deferredHeading:flow.deferredHeading,typeset:flow.typeset,visibleEnd,reverseEdge,
    startReading:menu.startReading,locateMatch:menu.locateMatch,decorate:menu.decorate};
}

// The modal prevents hit testing the page underneath. Locate the first visible
// text run by geometry instead, keeping UTF-16 DOM offsets inside text nodes.
function firstReadingLine(article, y=readingTop()+2) {
  const walker=document.createTreeWalker(article,NodeFilter.SHOW_TEXT);
  const range=document.createRange(), nodes=[];
  while(walker.nextNode())if(walker.currentNode.length)nodes.push(walker.currentNode);
  // Paragraphs and highlights can split a page into hundreds of runs.
  // Locate the visible run without measuring each one during a scroll.
  let left=0,right=nodes.length;
  while(left<right){
    const middle=(left+right)>>1;
    range.selectNodeContents(nodes[middle]);
    if(range.getBoundingClientRect().bottom<=y)left=middle+1;
    else right=middle;
  }
  if(left<nodes.length){
    const node=nodes[left];
    range.selectNodeContents(node);
    let start=0,end=node.length;
    while(start<end){
      const mid=(start+end)>>1;
      range.setEnd(node,mid+1);
      if(range.getBoundingClientRect().bottom>y)end=mid;
      else start=mid+1;
    }
    if(start && /[\uDC00-\uDFFF]/.test(node.data[start]))start--;
    range.setStart(node,start);
    range.setEnd(node,start+(node.data.codePointAt(start)>0xffff?2:1));
    return range;
  }
  return null;
}

// Measure text fragments, not the line height of the article. One visual
// line can include a heading, an emoji and several separate note ranges.
function readingLines(article){
  const walker=document.createTreeWalker(article,NodeFilter.SHOW_TEXT);
  const range=document.createRange(), lines=[];
  while(walker.nextNode()){
    range.selectNodeContents(walker.currentNode);
    for(const rect of range.getClientRects()){
      if(!rect.width || !rect.height)continue;
      const last=lines.at(-1);
      if(last && rect.top<(last.top+last.bottom)/2){
        last.top=Math.min(last.top,rect.top);
        last.bottom=Math.max(last.bottom,rect.bottom);
      }else{
        lines.push({top:rect.top,bottom:rect.bottom});
      }
    }
  }
  return lines;
}

// DOM rectangles are relative to the layout viewport. Use the inset
// already applied to the text, even between two visual viewport events.
function readingTop(){
  return parseFloat(document.documentElement.style.getPropertyValue("--reading-visible-top")) || 0;
}

// Focus controls overlay a page and disappear on a turn. They must not
// change its last complete row, preview, end button or reverse history.
// Search and selection still need the unobscured area above the controls.
function readingPageViewport(){
  return readingViewport(document.documentElement.dataset.readingFocus==="page");
}

function readingViewport(underOverlay=false){
  const dock=document.getElementById("readingDock");
  const view=window.visualViewport;
  // Some mobile browsers shrink only the visual viewport. Keep the dock
  // and the partial-line mask at the same edge used by the page turn.
  // A panned viewport can expose the bottom again without resizing.
  const normal=view && view.scale<=1.02 && view.height>0;
  const top=normal ? Math.max(0,Math.ceil(view.offsetTop)) : 0;
  const bottom=normal ? Math.min(innerHeight,Math.floor(view.offsetTop+view.height)) : innerHeight;
  const root=document.documentElement;
  const covered=innerHeight-bottom;
  const set=(name,n)=>{
    const px=n+"px";
    if(root.style.getPropertyValue(name)!==px)root.style.setProperty(name,px);
  };
  set("--reading-covered",covered);
  set("--reading-visible-top",top);
  set("--reading-visible-height",Math.max(1,bottom-top));
  root.toggleAttribute("data-reading-inset",top>0 || covered>0);
  // The player has its own responsive layout and safe-area inset. Its
  // measured top also covers controls that move without a window resize.
  const player=document.getElementById("miniPlayer");
  const bar=player?.parentElement===document.body && !player.hidden && player.getBoundingClientRect();
  set("--reading-player-space",bar?.height ? Math.max(0,bottom-Math.floor(bar.top)+6) : 0);
  const edge=!underOverlay && dock.offsetHeight ? Math.min(bottom,Math.floor(dock.getBoundingClientRect().top)) : bottom;
  return {top,bottom:edge,height:Math.max(1,edge-top)};
}

// When search, speech or other tools are expanded above a new page,
// start at its text instead of leaving the entire passage below the fold.
function positionReadingStart(){
  const article=document.getElementById("text");
  if(!document.documentElement.dataset.readingTheme)return window.scrollTo(0,0);
  const view=readingPageViewport();
  const y=article.getBoundingClientRect().top-view.top+scrollY;
  if(article.classList.contains("continuation")){
    // A very short run may have no scroll range until the loading slot
    // has been created. Reserve it before positioning its first line.
    bookNavigator.fit(view.bottom);
    shiftReadingSurface(article,article.getBoundingClientRect().top-view.top);
    return;
  }
  window.scrollTo(0,y>view.height*.45 ? y : 0);
}

// Use the same half-leading for a swipe, a resumed line, and measurement
// in reverse. Even a few extra pixels can push a complete line below the dock.
function readingLineTop(lines,i,origin,shift=0){
  if(!i)return Math.round(origin+shift);
  const gap=lines[i].top-lines[i-1].bottom;
  return Math.round(lines[i].top+shift-Math.min(10,Math.max(1,gap/2)));
}

// Align to the first unread complete line, including when the viewport
// ends just before the final line in a storage page.
function stepReadingScreen(article,dir,entering=false,view=readingPageViewport()){
  const {height}=view;
  const bounds=article.getBoundingClientRect();
  const lines=readingLines(article);
  if(!lines.length)return false;
  const top=i=>readingLineTop(lines,i,bounds.top);
  function endingAt(i){
    let start=i;
    while(start>0 && lines[i].bottom-top(start-1)<=height)start--;
    return start;
  }
  let target;
  if(entering){
    target=dir>0 ? 0 : endingAt(lines.length-1);
  }else if(dir>0){
    const next=lines.findIndex(line=>line.bottom>view.bottom);
    if(next<0)return false;
    target=next;
  }else{
    if(bounds.top>=view.top-2)return false;
    const first=lines.findIndex(line=>line.top>=view.top);
    const i=first<0?lines.length-1:first;
    target=endingAt(Math.max(0,i-1));
  }
  const delta=top(target)-view.top;
  if(!entering && dir*delta<=1){
    // A very short viewport may not even fit one whole line.
    window.scrollBy(0,dir*Math.max(1,Math.floor(height*.8)));
  }else shiftReadingSurface(article,Math.round(delta));
  return true;
}

// The first visual line can be only part of the title. Wrap its actual
// text runs inside any existing note/search marks, preserving the original
// nodes and the offsets used by both online and offline selections.
function markBookHeading(article) {
  if(!article.classList.contains("leadLine"))return;
  const walker=document.createTreeWalker(article,NodeFilter.SHOW_TEXT);
  const runs=[];
  while(walker.nextNode()){
    const node=walker.currentNode;
    const end=node.data.search(/[\r\n]/);
    if(end!==0 && node.length)runs.push([node,end]);
    if(end>=0)break;
  }
  for(const [node,end] of runs){
    if(end>0)node.splitText(end);
    const span=document.createElement("span");
    span.className="chapterTitleRun";
    node.before(span);
    span.append(node);
  }
}

// Leave the original characters and all note/search wrappers in place. Each
// marker only changes the first line box after a hard break, never a soft wrap.
function markBookParagraphs(article, firstParagraph) {
  markBookHeading(article);
  const body=article.textContent;
  const starts=[];
  for (const line of body.matchAll(/[^\r\n]+/g)) {
    const at=line.index;
    if ((!at && !firstParagraph) || !line[0].trim()) continue;
    const before=at && body[at-1]==="\n" && body[at-2]==="\r" ? at-2 : at-1;
    const spaced=before>0 && !/[\r\n]/.test(body[before-1]);
    const indent=!/^\s/.test(line[0]) && !/^第.{1,12}[卷部章节回][\s　]/u.test(line[0]);
    if (spaced || indent) starts.push({at,spaced,indent});
  }
  if (!starts.length) return;
  const walker=document.createTreeWalker(article,NodeFilter.SHOW_TEXT);
  const nodes=[];
  while(walker.nextNode())nodes.push(walker.currentNode);
  let index=0, base=0;
  for (const text of nodes) {
    const end=base+text.length;
    if (starts[index]?.at<end) {
      const parts=document.createDocumentFragment();
      let from=base;
      while (starts[index]?.at<end) {
        const {at,spaced,indent}=starts[index++];
        if (at>from) parts.append(text.data.slice(from-base,at-base));
        const marker=document.createElement("span");
        marker.className="paraStart"+(spaced?" paraGap":"")+(indent?" paraIndent":"");
        marker.setAttribute("aria-hidden","true");
        parts.append(marker);
        from=at;
      }
      parts.append(text.data.slice(from-base));
      text.replaceWith(parts);
    }
    base=end;
  }
}

// Text only. Image pages and publisher sheets keep their own direction.
const textTapKey="reader.text.taps";
function textTapSettings() {
  let saved;
  try { saved=JSON.parse(localStorage.getItem(textTapKey)); } catch {}
  const action=["left","both","off"].includes(saved?.action) ? saved.action : "right";
  const left=action==="off"?0:action==="right"?-1:1;
  const right=action==="off"?0:action==="left"?-1:1;
  return {action,left,right,normal:saved?.normal===true};
}

// At a page end the browser may clamp scrollBy to a point mid-line.
// Add only the missing space, without changing any text or its offsets.
function shiftReadingSurface(surface,delta) {
  if(surface.id!=="text" || !document.documentElement.dataset.readingTheme){
    window.scrollBy(0,delta);
    return;
  }
  // Keep only the room needed to align this line. Accumulating padding
  // across focus changes or font edits let users scroll past the last line.
  const target=Math.max(0,scrollY+delta);
  const reader=document.getElementById("reader");
  // When a continuation is present, give the spare room to the end of
  // the preview instead of inserting blank space before its first line.
  const fill=reader.querySelector("#readingFlow.screenFill");
  // Reserve space for the same line after a temporary top inset disappears.
  // The shell's minimum height can exceed the viewport. Count only the
  // space that moves with the article, or a short page can get clamped
  // with the preceding line or chapter title still at the top.
  const main=reader.closest("main");
  const padding=main ? parseFloat(getComputedStyle(main).paddingBottom) : 0;
  const bottom=Math.min(document.scrollingElement.scrollHeight,reader.getBoundingClientRect().bottom+scrollY+padding);
  const remaining=bottom-target-readingTop();
  if(fill){
    // The following article already has a dynamic viewport height.
    const current=parseFloat(fill.style.getPropertyValue("--focus-tail")) || 0;
    const needed=Math.max(0,Math.ceil(current+innerHeight-remaining));
    if(needed!==current)fill.style.setProperty("--focus-tail",needed+"px");
  }else{
    // At a chapter end the browser otherwise clamps scrollY before the
    // resize handler can run. Keep the unpadded remainder in document
    // pixels and let CSS supply just the missing space on each frame.
    const before=parseFloat(reader.style.getPropertyValue("--remaining-height"));
    const current=Number.isFinite(before) ? Math.max(0,innerHeight-before) : 0;
    reader.style.setProperty("--remaining-height",Math.floor(remaining-current)+"px");
  }
  window.scrollTo(scrollX,target);
}

function positionReadingMatch(active,resume){
  if(!resume || !document.documentElement.dataset.readingTheme){
    active.scrollIntoView({block:resume?"start":"center"});
    return;
  }
  // On a larger device the saved line may be closer than one screen to
  // the page end. Leave room below it so it is still easy to spot.
  alignReadingAnchor(document.getElementById("text"),active);
}

// Changing type can shrink the gap between two rows below the old
// top inset. Recompute it from the new lines to avoid the previous row
// peeking in above the saved character. Keep the character itself.
function alignReadingAnchor(article,active){
  const lines=readingLines(article);
  const mark=active.getClientRects()[0] || active.getBoundingClientRect();
  const i=lines.findIndex(line=>line.bottom>mark.top+mark.height/2);
  const top=i<0 ? mark.top-12 : readingLineTop(lines,i,article.getBoundingClientRect().top);
  shiftReadingSurface(article,top-readingTop());
}

function readingMenu(host,run,go,theme,applyTheme,canContinue){
  const el=id=>document.getElementById(id);
  const article=el("text"),root=document.documentElement;
  const dock=document.createElement("nav"),sheet=document.createElement("dialog");
  const turns=el("prev").parentElement;
  const home=document.createComment("page controls");
  turns.before(home);
  dock.id="readingDock";
  dock.setAttribute("aria-label","正文阅读");
  const icon=path=>`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
  dock.innerHTML=`
    <div id="focusBar">
      <button id="focusBack">${icon("M10 5l-7 7 7 7M3 12h18")}<span></span></button>
      <strong id="focusTitle"></strong>
      <button id="focusSearch" aria-label="搜索正文" aria-haspopup="dialog">${icon("M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5")}搜正文</button>
    </div>
    <div id="focusQuick">
      <div class="focusHeading">
        <button id="focusLocation" aria-haspopup="dialog">
          <strong></strong><small></small>
        </button>
      </div>
      <div class="quickFormat">
        <button id="quickPaper"><span></span></button>
        <div class="fontAdjust">
          <button id="quickLess" aria-label="减小字号">A−</button>
          <input type="range" id="quickSize" min="15" max="34" step="1" aria-label="正文字号">
          <output id="quickValue" for="quickSize"></output>
          <button id="quickMore" aria-label="增大字号">A+</button>
        </div>
      </div>
    </div>
    <div class="readingMeter"><i></i></div>
    <button id="previousScreen" aria-label="上一屏">${icon("M15 5l-7 7 7 7")}</button>
    <button id="openChapters">${icon("M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11")}目录</button>
    <button id="openProgress" aria-haspopup="dialog"><span></span><strong></strong><small></small></button>
    <button id="screenClock" hidden aria-label="停止自动翻屏">${icon("M8 5v14m8-14v14")}停止 <b></b></button>
    <button id="undoJump" aria-label="回到跳转前" hidden>${icon("M8 4 3 9l5 5M4 9h10a6 6 0 0 1 0 12h-4")}</button>
    <button id="openTypeset">${icon("M2 18 8 4l6 14M4 14h8m3 0c0-6 7-6 7 0s-7 6-7 0Zm7-4v8")}排版</button>
    <button id="nextScreen" aria-label="下一屏">${icon("M9 5l7 7-7 7")}</button>`;
  sheet.id="readingSheet";
  sheet.setAttribute("aria-label","阅读设置");
  sheet.innerHTML=`
    <div class="readingTabs">
      <button data-pane="chapters">目录</button>
      <button data-pane="progress">进度</button>
      <button data-pane="typeset">排版</button>
      <button data-pane="turns">翻页</button>
      <button id="closeTypeset" aria-label="收起阅读设置">${icon("M6 6l12 12M6 18 18 6")}</button>
    </div>
    <div id="chaptersPane">
      <div class="filterChapter"><input id="filterChapter" type="search" aria-label="筛选章节" placeholder="章名或序号">
        <button id="chapterHere">当前章</button></div>
      <div class="chapterDirectory">
        <span id="chapterCount" role="status"></span>
        <div id="chapterGroups" hidden>
          <button id="earlierChapters" aria-label="上一组">${icon("M15 5l-7 7 7 7")}</button>
          <select id="chapterGroup" aria-label="章节范围"></select>
          <button id="laterChapters" aria-label="下一组">${icon("M9 5l7 7-7 7")}</button>
        </div>
        <button id="chapterOrder">${icon("M6 18V6m-3 3 3-3 3 3M12 6h9m-9 6h7m-7 6h5")}<span>正序</span></button>
      </div>
      <div id="chapterRows"></div>
      <div class="readingShortcuts"><button id="leaveBook">返回书房</button>
        <button id="lookInBook">${icon("M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5")}搜正文</button></div>
    </div>
    <div id="progressPane">
      <div class="chapterStep">
        <button id="previousChapter">上一章</button>
        <span id="chapterPreview"></span>
        <button id="nextChapter">下一章</button>
      </div>
    </div>
    <div id="turnsPane" hidden>
      <div id="tapSettings">
      <div class="tapDiagram" aria-label="专注阅读点按区域" role="group">
        <span id="leftTap"></span>
        <span>${icon("M4 6h16M4 12h16M4 18h16")}工具栏</span>
        <span id="rightTap"></span>
      </div>
      <div class="tapOptions">
        <div role="group" aria-label="点按翻页方式">
          <button data-tap="right">右手</button>
          <button data-tap="left">左手</button>
          <button data-tap="both">两侧前进</button>
          <button data-tap="off">关闭</button>
        </div>
        <label>打开小说时自动专注<input type="checkbox" role="switch" id="startInFocus"></label>
        <label>普通阅读也能点按两侧翻页<input type="checkbox" role="switch" id="tapOutsideFocus"></label>
        <label>上下滑整屏翻页<input type="checkbox" role="switch" id="verticalScreens" aria-describedby="verticalHint"></label>
        <p id="verticalHint">上滑下一屏，下滑上一屏。与滚动连读二选一。</p>
        <label>章末接读<input type="checkbox" role="switch" id="joinChapters" aria-describedby="joinHint"></label>
        <p id="joinHint">本章读完还有空位时，接着显示下一章。关闭后每章另起一屏。</p>
        <label>滚动连读<input type="checkbox" role="switch" id="scrollReading" aria-describedby="flowHint"></label>
        <p id="flowHint">连续上下滚动，前后页自动衔接。左右滑动翻屏，长按选字。</p>
        <footer class="turnActions">
          <button id="tapFocus"></button>
          <button id="openLight">阅读亮屏</button>
          <button id="openScreens">${icon("M21 13a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 13l3-4M9 1h6")}自动翻屏</button>
        </footer>
      </div>
      </div>
      <div id="lightSettings" hidden>
        <h3>阅读亮屏</h3>
        <p id="lightInfo" role="status"></p>
        <div id="lightTimes" role="group" aria-label="保持亮屏时长">
          <button data-light="15">15 分钟</button>
          <button data-light="30">30 分钟</button>
          <button data-light="60">60 分钟</button>
        </div>
        <footer class="turnActions">
          <button id="lightBack">返回</button>
          <button id="lightOff" hidden>关闭亮屏</button>
        </footer>
      </div>
      <div id="screenSettings" hidden>
        <h3>自动翻屏</h3>
        <label>每屏停留<select id="screenSeconds">
          ${[5,10,15,20,25,30,40,50,60,90,120].map(n=>`<option value="${n}">${n} 秒</option>`).join("")}
        </select></label>
        <label>定时停止<select id="screenMinutes">
          ${[5,10,15,30,45,60,90].map(n=>`<option value="${n}">${n} 分钟</option>`).join("")}
        </select></label>
        <label id="lightAutoRow"><input type="checkbox" id="lightAuto" checked>翻屏期间保持亮屏</label>
        <p id="screenStatus" role="status"></p>
        <footer class="turnActions"><button id="backToTaps">返回</button>
          <button id="startScreens">开始翻屏</button>
        </footer>
      </div>
    </div>
    <div id="typesetPane">
      <div id="presetBar"></div>
      <div id="presetEditor" hidden></div>
      <div id="basicType">
        <div class="paperRow">${Array.from(theme.options,o=>`<button data-paper="${o.value}">${o.text}</button>`).join("")}</div>
        <div class="styleRow">字号<div class="fontAdjust">
          <button id="fontLess" aria-label="减小字号">A−</button>
          <input type="range" id="fontSizeRange" min="15" max="34" step="1" aria-label="正文字号">
          <output id="fontValue" for="fontSizeRange" aria-label="字号"></output>
          <button id="fontMore" aria-label="增大字号">A+</button></div></div>
        <div class="styleRow">字体<div>
          <button data-face="serif">宋体</button><button data-face="sans">黑体</button></div></div>
        <div class="styleRow">行距<div>
          <button data-leading="1.55">紧凑</button><button data-leading="1.85">适中</button><button data-leading="2.2">宽松</button></div></div>
      </div>
      <div id="spacingType" hidden>
        <div class="styleRow">段距<div>
          <button data-gap="0">原文</button><button data-gap="0.4">适中</button><button data-gap="0.8">宽松</button></div></div>
        <div class="styleRow">首行<div>
          <button data-indent="0">原文</button><button data-indent="2">缩进两字</button></div></div>
        <div class="styleRow">字距<div>
          <button data-tracking="0">标准</button><button data-tracking="0.05">适中</button><button data-tracking="0.1">宽松</button></div></div>
        <div class="styleRow">边距<div>
          <button data-inset="0">窄</button><button data-inset="3">中</button><button data-inset="7">宽</button></div></div>
      </div>
      <div class="readingShortcuts">
        <button id="moreType" aria-controls="basicType spacingType"><span></span>${icon("M9 5l7 7-7 7")}</button>
        <button id="resetType">恢复默认</button>
        <button id="switchFocus"></button>
      </div>
    </div>`;
  document.body.append(dock,sheet);
  const pane=el("progressPane"),rows=el("chapterRows"),filter=el("filterChapter");
  pane.append(host);
  theme.parentElement.hidden=true;
  let toc=[],current=-1;
  const key="reader.text.layout", dayPaper="reader.text.lastLight";
  const focusKey="reader.text.startInFocus";
  const autoFocus=el("startInFocus");
  autoFocus.onchange=()=>saveTextChoice(focusKey,autoFocus.checked?"on":"off");
  el("focusBack").onclick=()=>el("back").click();
  el("focusSearch").onclick=()=>textTools.search();
  function startReading(allowFocus){
    if(!root.dataset.readingTheme)return;
    el("focusTitle").textContent=(el("readBook") || el("title")).textContent;
    el("focusBack").querySelector("span").textContent=el("back").textContent.replace(/^←\s*/,"");
    if(allowFocus && textChoice(focusKey)==="on")el("enterReadingFocus").click();
  }
  const exitFocus=el("exitReadingFocus"), exitHome=document.createComment("exit text focus");
  const quickPaper=el("quickPaper"), location=el("focusLocation");
  const fontControls=[
    [el("fontSizeRange"),el("fontValue"),el("fontLess"),el("fontMore")],
    [el("quickSize"),el("quickValue"),el("quickLess"),el("quickMore")]
  ];
  // A phone opened in landscape should use the same default type as it
  // did in portrait. Saved sizes and presets still take precedence.
  const compactType=matchMedia("(max-width:600px), (max-width:1100px) and (max-height:600px)");
  compactType.addEventListener("change",()=>{
    if(root.dataset.readingTheme && article.style.getPropertyValue("--book-size")!==layout().size+"px")renderType();
  });
  const defaults=()=>({size:compactType.matches?19:21,face:"serif",leading:1.85,inset:0,gap:0.4,indent:0,tracking:0.05});
  function layout(){
    let saved;
    try{saved=JSON.parse(textChoice(key));}catch{}
    const data=defaults();
    if(!saved && localStorage.getItem("reader.size")==="large")data.size=25;
    if(Number.isInteger(saved?.size) && saved.size>=15 && saved.size<=34)data.size=saved.size;
    if(saved?.face==="sans")data.face="sans";
    if([1.55,1.85,2.2].includes(saved?.leading))data.leading=saved.leading;
    if([0,3,7].includes(saved?.inset))data.inset=saved.inset;
    if([0,0.4,0.8].includes(saved?.gap))data.gap=saved.gap;
    if(saved?.indent===2)data.indent=2;
    if([0,0.05,0.1].includes(saved?.tracking))data.tracking=saved.tracking;
    return data;
  }
  function renderType(){
    if(!root.dataset.readingTheme)return;
    const data=layout();
    captureLine();
    article.style.setProperty("--book-size",data.size+"px");
    article.style.setProperty("--book-leading",data.leading);
    article.style.setProperty("--book-inset",data.inset+"%");
    article.style.setProperty("--book-gap",data.gap+"em");
    article.style.setProperty("--book-indent",data.indent+"em");
    article.style.setProperty("--book-tracking",data.tracking+"em");
    article.dataset.face=data.face;
    // Fit the preview before aligning the saved line, including on a large
    // decrease in font size at the scrollbar limit.
    bookNavigator.typeset();
    alignLine();
    trackLine();
    presets.draw();
    for(const [slider,output,less,more] of fontControls){
      slider.value=data.size;
      slider.style.setProperty("--font-at",100*(data.size-slider.min)/(slider.max-slider.min)+"%");
      output.textContent=String(data.size);
      less.disabled=data.size<=Number(slider.min);
      more.disabled=data.size>=Number(slider.max);
    }
    for(const field of ["face","leading","inset","gap","indent","tracking"]){
      for(const button of sheet.querySelectorAll("[data-"+field+"]")){
        button.setAttribute("aria-pressed",String(button.dataset[field]===String(data[field])));
      }
    }
  }
  function setType(data){
    saveTextChoice(key,JSON.stringify(data));
    renderType();
  }
  const presets=mountReadingPresets(sheet,defaults,
    ()=>({...layout(),paper:theme.value}),
    ({paper,...data})=>{setType(data);choosePaper(paper);},
    ()=>{
      temporaryTextChoices.clear();
      const refresh=()=>{
        if(root.dataset.readingTheme){applyTheme();renderType();}
      };
      refresh();
      const startKey=readingPresets.key(focusKey);
      if(startKey)restoreReadingTheme(startKey,refreshFocusChoice);
      for(const pref of [key,"reader.text.theme",dayPaper]){
        const scoped=readingPresets.key(pref);
        if(scoped)restoreReadingTheme(scoped,()=>{if(scoped===readingPresets.key(pref))refresh();});
      }
    });
  window.addEventListener("storage",e=>{if(e.key===readingPresets.key(key))renderType();});
  for(const [slider,,less,more] of fontControls){
    const resize=size=>{
      const current=layout();
      if(size!==current.size && size>=Number(slider.min) && size<=Number(slider.max))
        setType({...current,size});
    };
    slider.oninput=()=>resize(slider.valueAsNumber);
    less.onclick=()=>resize(layout().size-1);
    more.onclick=()=>resize(layout().size+1);
  }
  el("resetType").onclick=()=>{setType(defaults());choosePaper("paper");};
  el("switchFocus").onclick=()=>{
    dismiss();
    el(root.dataset.readingFocus?"exitReadingFocus":"enterReadingFocus").click();
  };
  function choosePaper(value){
    // Quick night mode changes paper only, independent of saved layout presets.
    if(value==="night" && theme.value!=="night")saveTextChoice(dayPaper,theme.value);
    theme.value=value;
    theme.onchange();
  }
  quickPaper.onclick=()=>{
    const light=textChoice(dayPaper);
    choosePaper(theme.value!=="night"?"night":["warm","green"].includes(light)?light:"paper");
  };
  location.onclick=()=>display("progress");
  function swatches(){
    const night=theme.value==="night";
    quickPaper.innerHTML=(night ? icon("M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1") :
      icon("M20.5 14.2A9 9 0 0 1 9.8 3.5a9 9 0 1 0 10.7 10.7Z"))+(night?"日间":"夜间");
    quickPaper.title=night?"恢复上次的日间底色":"切换为夜间底色";
    presets.draw();
    for(const button of sheet.querySelectorAll("[data-paper]"))
      button.setAttribute("aria-pressed",String(button.dataset.paper===theme.value));
  }
  const order=el("chapterOrder"), group=el("chapterGroup"), per=80;
  let reverse=false, matches=[];
  const normalize=text=>text.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g,"");
  function list(start){
    const query=normalize(filter.value);
    const numeric=/^\d+$/.test(query);
    matches=toc.map((_,i)=>i);
    if(query)matches=matches.filter(i=>numeric ? i+1===Number(query) : normalize(toc[i].title).includes(query));
    if(reverse)matches.reverse();
    order.lastElementChild.textContent=reverse?"倒序":"正序";
    order.setAttribute("aria-pressed",String(reverse));
    order.disabled=toc.length<2;
    order.title=reverse?"切换到正序":"切换到倒序";
    const count=matches.length;
    el("chapterCount").textContent=query?"找到 "+count+" 章":"共 "+count+" 章";
    group.replaceChildren();
    for(let at=0;at<count;at+=per){
      const last=Math.min(count,at+per)-1;
      const firstLabel=query ? at+1 : matches[at]+1;
      const lastLabel=query ? last+1 : matches[last]+1;
      group.add(new Option(firstLabel===lastLabel ? String(firstLabel) : firstLabel+"–"+lastLabel));
    }
    el("chapterGroups").hidden=count<=per;
    group.selectedIndex=count ? start??Math.max(0,Math.floor(matches.indexOf(current)/per)) : -1;
    renderRows(start==null);
  }
  function renderRows(center=false){
    const page=group.selectedIndex;
    el("earlierChapters").disabled=page<=0;
    el("laterChapters").disabled=page+1>=group.length;
    centeredAt=null;
    rows.replaceChildren();
    if (!matches.length) {
      rows.textContent=filter.value.trim()?"没有匹配章节":"本书没有目录，可按进度跳转";
      return;
    }
    for(const index of matches.slice(page*per,(page+1)*per)){
      const chapter=toc[index], b=document.createElement("button");
      b.type="button";
      b.textContent=chapter.title;
      b.dataset.index=String(index+1);
      b.onclick=()=>{dismiss();run(()=>go(chapter.page,chapter.offset||0));};
      if(index===current){
        b.setAttribute("aria-current","location");
        const mark=document.createElement("small");
        mark.textContent="在读";
        b.append(mark);
      }
      rows.append(b);
    }
    rows.scrollTop=0;
    if(center)centerChapter();
  }
  let centeredAt=null;
  function centerChapter(){
    const selected=rows.querySelector("[aria-current]");
    if(!selected || !rows.clientHeight)return;
    rows.scrollTop=selected.offsetTop-(rows.clientHeight-selected.offsetHeight)/2;
    centeredAt=rows.scrollTop;
  }
  new ResizeObserver(()=>{
    // Follow the current chapter through a rotation or keyboard resize,
    // but leave a manually scrolled or filtered list where the reader put it.
    if(!rows.clientHeight || filter.value)return;
    const limit=rows.scrollHeight-rows.clientHeight;
    if(centeredAt!==null && Math.abs(rows.scrollTop-Math.min(centeredAt,limit))<1)centerChapter();
    else centeredAt=null;
  }).observe(rows);
  function here(){filter.value="";list();}
  group.onchange=()=>renderRows();
  el("earlierChapters").onclick=()=>{group.selectedIndex--;renderRows();};
  el("laterChapters").onclick=()=>{group.selectedIndex++;renderRows();};
  order.onclick=()=>{reverse=!reverse;list(filter.value.trim()?0:undefined);};
  filter.oninput=()=>list(0);
  filter.onkeydown=event=>{
    if(event.key!=="Enter" || event.isComposing || matches.length!==1)return;
    event.preventDefault();
    rows.firstElementChild?.click();
  };
  el("chapterHere").onclick=here;
  el("leaveBook").onclick=()=>{dismiss();el("back").click();};
  el("lookInBook").onclick=()=>{
    dismiss();
    const query=el("queryText");
    if(filter.value.trim() && query.value!==filter.value.trim()){
      query.value=filter.value.trim();
      query.dispatchEvent(new Event("input"));
    }
    textTools.search();
  };
  function refreshFocusChoice(){
    autoFocus.checked=textChoice(focusKey)==="on";
  }
  window.addEventListener("storage",e=>{
    if(e.key===readingPresets.key(focusKey))refreshFocusChoice();
  });
  function renderTaps(){
    refreshFocusChoice();
    const {action,left,right,normal}=textTapSettings();
    function region(id,dir){
      const arrow=dir>0?"M5 12h14m-6-6 6 6-6 6":"M19 12H5m6-6-6 6 6 6";
      el(id).innerHTML=dir ? icon(arrow)+(dir>0?"下一屏":"上一屏") : icon("M5 12h14")+"不翻页";
    }
    region("leftTap",left);
    region("rightTap",right);
    for(const button of sheet.querySelectorAll("[data-tap]"))
      button.setAttribute("aria-pressed",String(button.dataset.tap===action));
    el("tapOutsideFocus").disabled=action==="off";
    el("tapOutsideFocus").checked=action!=="off" && normal;
    el("tapFocus").textContent=root.dataset.readingFocus?"退出专注":"专注阅读";
  }
  function saveTaps(action,normal){
    rememberReadingTheme(textTapKey,JSON.stringify({action,normal}));
    renderTaps();
  }
  restoreReadingTheme(textTapKey,renderTaps);
  window.addEventListener("storage",e=>{if(e.key===textTapKey)renderTaps();});
  el("tapOutsideFocus").onchange=e=>saveTaps(textTapSettings().action,e.target.checked);
  el("tapFocus").onclick=el("switchFocus").onclick;
  function showSpacing(spacing){
    el("basicType").hidden=spacing;
    el("spacingType").hidden=!spacing;
    el("moreType").firstElementChild.textContent=spacing?"字体与主题":"间距与缩进";
    sheet.scrollTop=0;
  }
  el("moreType").onclick=()=>showSpacing(el("spacingType").hidden);
  const timed=readingGestures.timedReading({dismiss,canContinue});
  function display(name){
    if(document.body.hasAttribute("aria-busy"))return;
    for(const button of sheet.querySelectorAll("[data-pane]")){
      const selected=button.dataset.pane===name;
      button.setAttribute("aria-pressed",String(selected));
      el(button.dataset.pane+"Pane").hidden=!selected;
      button.autofocus=selected;
    }
    el("switchFocus").textContent=root.dataset.readingFocus?"退出专注":"专注阅读";
    presets.close();
    if(name==="typeset")readingPresets.sync();
    if(name==="turns"){timed.setup(false);renderTaps();}
    if(!sheet.open)showSpacing(false);
    sheet.classList.toggle("previewType",name==="typeset");
    if(!sheet.open)sheet.showModal();
    sheet.scrollTop=0;
    if(name==="chapters"){
      el("leaveBook").textContent=el("back").textContent.replace(/^←\s*/,"");
      here();
    }
  }
  function dismiss(){if(sheet.open)sheet.close();}
  sheet.onclick=e=>{
    if(e.target===sheet){
      const box=sheet.getBoundingClientRect();
      if(e.clientY<box.top || e.clientY>box.bottom || e.clientX<box.left || e.clientX>box.right)dismiss();
      return;
    }
    const b=e.target.closest("button");
    if(!b)return;
    const d=b.dataset;
    if(d.pane)display(d.pane);
    if(d.tap)saveTaps(d.tap,textTapSettings().normal);
    if(d.paper)choosePaper(d.paper);
    if(d.face)setType({...layout(),face:d.face});
    for(const key of ["leading","inset","gap","indent","tracking"]){
      if(d[key]!=null)setType({...layout(),[key]:Number(d[key])});
    }
    if(b.id==="prev" || b.id==="next" || b.id==="closeTypeset")dismiss();
  };
  el("previousScreen").onclick=()=>readingGestures.textStep(-1);
  el("nextScreen").onclick=()=>readingGestures.textStep(1);
  el("openTypeset").onclick=()=>display("typeset");
  el("openChapters").onclick=()=>display("chapters");
  el("openProgress").onclick=()=>display("progress");
  function edges(){
    if(!root.dataset.readingTheme)return;
    const view=readingPageViewport(),{top}=view;
    const cut=bookNavigator.reverseEdge(view);
    const bottom=cut ?? view.bottom;
    const rect=article.getBoundingClientRect();
    el("previousScreen").disabled=el("prev").disabled && rect.top>=top-2;
    const across=typeof readingList!=="undefined" && readingList.neighbor(1);
    const end=cut==null?bookNavigator.visibleEnd(bottom):"";
    showEnd(end);
    el("nextScreen").disabled=(!across && !!end) || (el("next").disabled &&
      (rect.bottom<=bottom || !readingLines(article).some(line=>line.bottom>bottom)));
  }
  const chromeSize=new ResizeObserver(trackLine);
  chromeSize.observe(dock);
  const mini=el("miniPlayer");
  if(mini)chromeSize.observe(mini);
  function preview(page,offset) {
    const chapter=chapterAt(toc,page,offset);
    const label=el("chapterPreview");
    const title=chapter?.title || "第 "+(page+1)+" 页";
    if(label.textContent!==title){
      label.textContent=label.title=title;
      label.scrollTop=0;
    }
  }
  const chapterButtons=[el("previousChapter"),el("nextChapter")];
  function stepChapter(direction){
    const chapter=toc[current+direction];
    if(!chapter || document.body.hasAttribute("aria-busy"))return;
    dismiss();
    textTools.closeExtra();
    readingGestures.hideTools();
    run(()=>go(chapter.page,chapter.offset||0));
  }
  function chapterLinks(prefix){
    const pair=document.createElement("div");
    pair.className="chapterLinks";
    pair.setAttribute("role","group");
    pair.setAttribute("aria-label","切换章节");
    for(const [index,button] of chapterButtons.entries()){
      const link=document.createElement("button");
      link.type="button";
      link.id=prefix+(index ? "NextChapter" : "PreviousChapter");
      link.textContent=button.textContent;
      pair.append(link);
    }
    return pair;
  }
  const links=[chapterLinks("quick"),chapterLinks("focus")];
  el("focusQuick").querySelector(".focusHeading").append(links[1]);
  const controls=chapterButtons.map((button,i)=>[button,...links.map(pair=>pair.children[i])]);
  for(const [i,group] of controls.entries()){
    for(const button of group){
      button.onclick=()=>stepChapter(i ? 1 : -1);
      button.setAttribute("aria-keyshortcuts",i ? "]" : "[");
    }
  }
  document.addEventListener("keydown",event=>{
    if(!root.dataset.readingTheme || event.defaultPrevented || event.ctrlKey || event.metaKey ||
       event.altKey || event.shiftKey || event.isComposing || event.repeat || el("reader").hidden ||
       event.target.isContentEditable || event.target.closest?.("input,textarea,select") ||
       document.querySelector("dialog[open]") || !getSelection()?.isCollapsed)return;
    const i=["[","]"].indexOf(event.key);
    if(i<0 || chapterButtons[i].disabled)return;
    event.preventDefault();
    stepChapter(i ? 1 : -1);
  });
  // The position is a resume anchor. Reaching the last visible screen
  // does not move it to the last character or change a manual reading mark.
  const endHint=host.querySelector(".journeyEnd");
  let currentProgress=null;
  function showEnd(end){
    if(!currentProgress || currentProgress.end===end)return;
    const {title,label,partial,detail}=currentProgress;
    currentProgress.end=end;
    const jump=el("openProgress"),meter=jump.firstElementChild;
    const hint=end==="全书"?"本屏已到全书末尾":end?"本屏已到下载范围末尾":"";
    meter.textContent=end?"末屏":label;
    meter.dataset.range=end || (partial?"下载":"全书");
    jump.querySelector("small").textContent=hint || detail;
    jump.title=title+" · "+(hint?hint+" · ":"")+(partial?"下载范围 ":"全书 ")+label+" · 点击跳转";
    jump.setAttribute("aria-description",title+" · "+(hint?hint+" · ":"")+"调整阅读进度");
    location.lastElementChild.textContent=hint || detail;
    // A partial download can end a long way before the end of the book.
    dock.classList.toggle("lastReadingScreen",end==="全书");
    endHint.hidden=!end;
    endHint.textContent=hint?hint+"。百分比表示续读位置。":"";
  }
  function progress(page,offset,fraction,partial,span){
    preview(page,offset);
    const chapter=chapterAt(toc,page,offset);
    current=chapter?toc.indexOf(chapter):-1;
    for(const [i,group] of controls.entries()){
      const neighbor=toc[current+(i ? 1 : -1)];
      const title=neighbor ? neighbor.title+"  ("+(i ? "]" : "[")+")" : "";
      for(const button of group){
        button.disabled=!neighbor;
        button.title=title;
      }
    }
    for(const pair of links)pair.hidden=chapterButtons.every(b=>b.disabled);
    el("chapterPreview").parentElement.hidden=!toc.length;
    const percent=fraction==null?null:Math.max(0,Math.min(100,100*fraction));
    const label=percent==null?"进度":Number(percent.toFixed(1))+"%";
    const title=chapter?.title || "第 "+(page+1)+" 页";
    location.firstElementChild.textContent=title;
    location.title=title+" · 调整阅读进度";
    const detail=span ? "本章 "+Number(span.percent.toFixed(1))+"% · "+
      (span.remaining?"剩约 "+span.remaining.toLocaleString("zh-CN")+" 字":"已到章末") :
      (partial?"下载范围 ":"全书 ")+label;
    const jump=el("openProgress");
    jump.querySelector("strong").textContent=title.replace(/\s+/gu," ");
    currentProgress={title,label,partial,detail};
    showEnd("");
    el("openProgress").setAttribute("aria-label",(partial?"下载范围进度 ":"全书进度 ")+label);
    dock.querySelector("i").style.width=(percent||0)+"%";
    requestAnimationFrame(edges);
  }
  let line, width, frame, alignedY, match;
  function locateMatch(){
    if(!root.dataset.readingTheme)return;
    match=article.querySelector(".passageFocus,.focus");
    const view=readingViewport();
    const rect=match?.getClientRects()[0];
    if(!rect)return;
    // Account for the results strip as well as the ordinary dock. Reflow
    // around this exact match until the reader scrolls away from it.
    shiftReadingSurface(article,rect.top-view.top-Math.round(view.height*.36));
    line=null;alignedY=scrollY;
    captureLine();
    trackLine();
  }
  function anchor(){
    if(line && article.contains(line.startContainer) && (scrollY===alignedY || width!==article.clientWidth))return line;
    return firstReadingLine(article);
  }
  function captureLine(){
    // A wider screen can wrap earlier text onto the line we are reading.
    // Retain the original character through repeated rotations and edits
    // until the reader actually scrolls away from the aligned position.
    if(alignedY!==scrollY)match=null;
    if(line && article.contains(line.startContainer) && scrollY===alignedY)return;
    const rect=article.getBoundingClientRect();
    const inset=readingTop();
    line=scrollY>0 && rect.top<=inset+1 && rect.bottom>inset ? firstReadingLine(article) : null;
    alignedY=scrollY;
  }
  function alignLine(){
    if(match && article.contains(match) && !el("findJumps").hidden){
      locateMatch();
    }else if(line && article.contains(line.startContainer)){
      alignReadingAnchor(article,line);
      alignedY=scrollY;
    }
    width=article.clientWidth;
  }
  function rememberLine(){
    if(!root.dataset.readingTheme || !article.clientWidth)return;
    // Rotation has already reflowed the page when a resize event fires. Keep
    // the previous range until the observer has aligned that same sentence.
    if(width!==article.clientWidth && line && article.contains(line.startContainer))return;
    width=article.clientWidth;
    edges();
    captureLine();
    const rect=article.getBoundingClientRect();
    // Blank the fragment cut by the toolbar. It will appear in full on
    // the next screen. The overlay never takes part in text layout.
    const view=readingPageViewport(),edge=view.bottom;
    bookNavigator.fit(edge);
    const following=el("flowText");
    // A title can extend below the adjacent newline, or an emoji below
    // the rest of its row. Use the same full glyph bounds as nextScreen
    // instead of binary-searching runs whose bottoms are not monotone.
    const surface=rect.bottom>edge ? article :
      following && !following.hidden && following.getBoundingClientRect().top<edge ? following : null;
    const y=bookNavigator.reverseEdge(view) ?? bookNavigator.deferredHeading(edge)?.top ??
      (surface && readingLines(surface).find(row=>row.bottom>edge)?.top);
    const mask=y>readingTop() && y<edge?Math.ceil(edge-y+1)+"px":"0px";
    dock.style.setProperty("--partial-line",mask);
    article.style.setProperty("--partial-line",mask);
  }
  function trackLine(){
    cancelAnimationFrame(frame);
    frame=requestAnimationFrame(rememberLine);
  }
  window.addEventListener("scroll",trackLine,{passive:true});
  window.visualViewport?.addEventListener("resize",trackLine);
  window.visualViewport?.addEventListener("scroll",trackLine);
  window.addEventListener("resize",trackLine);
  window.addEventListener("resize",()=>{
    if(match && article.contains(match) && !el("findJumps").hidden)locateMatch();
  });
  new ResizeObserver(()=>{
    if(!root.dataset.readingTheme || !article.clientWidth)return;
    if(width!==article.clientWidth)alignLine();
    trackLine();
  }).observe(article);
  function decorate(page) {
    if(!root.dataset.readingTheme)return;
    el("reader").style.removeProperty("--remaining-height");
    const title=el("chapter");
    const first=article.textContent.split("\n",1)[0].trim();
    const same=first && first===(title?.textContent || toc[current]?.title || "").trim();
    title?.classList.toggle("duplicateTitle",!!same);
    article.classList.toggle("leadLine",!!same);
    article.classList.toggle("continuation",page>0 && sameChapter(page-1,page) && !same);
    markBookParagraphs(article,page===0 && !same);
    line=match=null;
    trackLine();
  }
  function mount(chapters){
    toc=chapters;current=-1;reverse=false;
    textTools.mount();
    el("readingExtras").insertBefore(links[0],el("searchInBook"));
    // A late preview can put half a line under the dock without resizing
    // either the article or dock. Measure again when it becomes visible.
    chromeSize.observe(el("flowText"));
    if(!exitHome.parentNode){
      exitFocus.before(exitHome);
      dock.querySelector(".focusHeading").append(exitFocus);
    }
    pane.append(turns);
    renderType();
  }
  function reset(){
    timed.reset();
    presets.close();
    line=match=null;cancelAnimationFrame(frame);
    for(const name of ["--reading-covered","--reading-player-space","--reading-visible-top","--reading-visible-height"])
      root.style.removeProperty(name);
    root.removeAttribute("data-reading-inset");
    el("reader").style.removeProperty("--remaining-height");
    dismiss();
    textTools.reset();
    if(exitHome.parentNode)exitHome.replaceWith(exitFocus);
    el("focusTitle").textContent=el("focusBack").querySelector("span").textContent="";
    location.firstElementChild.textContent=location.lastElementChild.textContent=location.title="";
    el("openProgress").title="";
    currentProgress=null;
    dock.classList.remove("lastReadingScreen");
    endHint.hidden=true;endHint.textContent="";
    el("openProgress").removeAttribute("aria-description");
    el("openProgress").removeAttribute("aria-label");
    for(const label of el("openProgress").children)label.textContent="";
    if(turns.parentElement===pane)home.after(turns);
    centeredAt=null;
    rows.replaceChildren();group.replaceChildren();matches=[];filter.value="";toc=[];
    el("chapterCount").textContent="";
    el("chapterPreview").textContent=el("chapterPreview").title="";
    el("chapter")?.classList.remove("duplicateTitle");
    article.classList.remove("leadLine","continuation");
  }
  const titleAt=(page,offset)=>chapterAt(toc,page,offset)?.title;
  function soleHeading(page,raw){
    const chapter=chapterAt(toc,page);
    return chapter?.page===page && !chapter.offset && !!raw.trim() &&
      raw.trim()===chapter.title?.trim() && chapterAt(toc,page+1,Infinity)===chapter;
  }
  function sameChapter(page,next){
    return chapterAt(toc,page,Infinity)===chapterAt(toc,next,Infinity);
  }
  return {mount,reset,dismiss,light:timed.light,anchor,titleAt,soleHeading,sameChapter,trackLine,startReading,locateMatch,isOpen:()=>sheet.open,progress,preview,swatches,decorate};
}
