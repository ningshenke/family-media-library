"use strict";

// Read only published book records for this signed-in account. Don't create or
// migrate a vault from the online page, or count jobs still in progress.
async function localIssues(chapters,signal) {
  const session=token;
  // A cold WebView can miss the first deadline while painting the page.
  // Retry only transient failures, once, while this exact view is still live.
  for(let attempt=0;;attempt++){
    if(signal.aborted || !session || token!==session)throw new DOMException("已取消","AbortError");
    const ctrl=new AbortController();
    const stop=()=>ctrl.abort();
    signal.addEventListener("abort",stop,{once:true});
    const timer=setTimeout(stop,8000);
    try{
      return await checkIssueCopies(session,chapters,ctrl.signal);
    }catch(error){
      const temporary=ctrl.signal.aborted || ["AbortError","UnknownError","InvalidStateError"].includes(error?.name) ||
        [502,503,504].includes(error?.status);
      if(attempt || !temporary || signal.aborted || token!==session)throw error;
    }finally{
      clearTimeout(timer);
      signal.removeEventListener("abort",stop);
    }
  }
}

async function checkIssueCopies(session,chapters,signal){
  const identity=await api("/offline/identity","GET",undefined,signal);
  const owner=identity.instance+"/"+identity.account;
  if(!session || token!==session || signal.aborted)throw Error("登录已变化");
  const db=await new Promise((resolve,reject)=>{
    const open=indexedDB.open("reader-rs-downloads");
    let missing=false;
    open.onupgradeneeded=()=>{missing=true;open.transaction.abort();};
    // An IndexedDB open cannot be cancelled. Settle the caller immediately
    // and release a late handle even if another tab held up the request.
    const cancel=()=>reject(new DOMException("读取本机下载超时","AbortError"));
    signal.addEventListener("abort",cancel,{once:true});
    open.onerror=()=>{
      signal.removeEventListener("abort",cancel);
      if(missing)resolve(null);
      else reject(open.error);
    };
    open.onsuccess=()=>{
      signal.removeEventListener("abort",cancel);
      if(signal.aborted)open.result.close();
      else resolve(open.result);
    };
  });
  const copies=new Map();
  if(!db)return {owner,copies};
  try{
    if(signal.aborted || token!==session)throw Error("登录已变化");
    const items=new Map(chapters.map(c=>[c.book.id,c.book]));
    await new Promise((resolve,reject)=>{
      const tx=db.transaction("books","readonly");
      const stop=()=>{try{tx.abort();}catch{}};
      signal.addEventListener("abort",stop,{once:true});
      tx.oncomplete=()=>{signal.removeEventListener("abort",stop);resolve();};
      tx.onabort=()=>{signal.removeEventListener("abort",stop);reject(tx.error);};
      const books=tx.objectStore("books");
      function inspect(id,item){
        const req=books.get([owner,id]);
        req.onsuccess=()=>{if(comicCopyComplete(req.result,item))copies.set(id,req.result.gen);};
      }
      const inspectAll=()=>{for(const [id,item] of items)inspect(id,item);};
      // A long directory may have only a few saved issues. Check keys for
      // this member only, in the same snapshot as the publication records.
      // Stop at the cost of the direct scan for densely downloaded libraries.
      if(items.size<=48)return inspectAll();
      const keys=books.getAllKeys(IDBKeyRange.bound([owner],[owner,[]]),items.size);
      keys.onsuccess=()=>{
        if(keys.result.length===items.size)return inspectAll();
        for(const [,id] of keys.result){
          const item=items.get(id);
          if(item)inspect(id,item);
        }
      };
    });
    return {owner,copies};
  }finally{db.close();}
}

// Older home pages may load this script before the hashing library is available.
function issueDownload(group,id){
  const params=new URLSearchParams({series:"1",book:id});
  if(typeof sha256==="function")params.set("group",sha256(group.folder));
  return "/offline/?"+params;
}

// All entry points use the original chapter indices. Ranges and order are
// presentation choices and never change the order used by the reader.
const issueBrowser = (() => {
  let releaseCover,loading,onVisible,metadata,resize,gallery,dismissOptions;
  function releaseGallery(){
    gallery?.clear();
    gallery=null;
  }
  // The same Back behavior is used by Escape and the Android WebView.
  function back(){
    return dismissOptions?.() || false;
  }
  function close() {
    const dialog = $("issueBrowser");
    if (dialog.open) dialog.close();
    releaseGallery();
    resize?.disconnect();
    resize=null;
    loading?.abort();
    loading=null;
    metadata?.abort();
    metadata=null;
    if(onVisible)document.removeEventListener("visibilitychange",onVisible);
    onVisible=null;
    releaseCover?.();
    releaseCover = null;
    dismissOptions=null;
    dialog.onkeydown=dialog.oncancel=dialog.onclick=dialog.onclose=null;
    dialog.classList.remove("readerSheet","mapOpen");
    dialog.style.removeProperty("translate");
    dialog.replaceChildren();
  }

  function description(book,page) {
    if (book.shelf?.mark==="finished" || book.shelf?.effective==="finished") return "已读";
    if (page!=null) return page>0 && page===book.pages-1 ? "到末页" : "第 "+(page+1)+" 页";
    if (book.shelf?.mark==="reading") return "在读";
    if (book.shelf?.mark==="want") return "想读";
    return "";
  }

  function show({group,index,subset=group.chapters,page,select,direct=false,focusNumber=false,number,focusIndex=index,initialFilter="all",mode="auto",reverse=false}) {
    close();
    const dialog = $("issueBrowser");
    const inReader = page!==undefined;
    const chapters = group.chapters;
    const current = chapters[index];
    const at = inReader ? page : current.book.page;
    const title = group.folder.split("/").at(-1);
    const numbered = chapters.filter(c=>c.number!==null);
    const summary=comicSeries.readingSummary(group,inReader ? index : undefined);
    let gaps;
    const totals=new Map(),ranks=new Map();
    // Keep copy numbers stable when reversing or filtering a range.
    for(const c of numbered){
      const rank=(totals.get(c.number) || 0)+1;
      totals.set(c.number,rank);
      ranks.set(c,rank);
    }
    const cover = chapters.find(c=>c.number===null);
    const open = i => {
      close();
      return select(i,mode);
    };
    const top = element("div","","issueHero");
    const heading = element("h2",title);
    heading.id="issueTitle";
    heading.title=title;
    const exit = button("",close,"quiet");
    exit.setAttribute("aria-label","关闭选话");
    dialog.classList.toggle("homePicker",direct);
    const resumeLabel=at==null ? "开始阅读" : "继续阅读";
    let resume;
    if(inReader){
      comicTravel.drawer(dialog,top,heading,{
        label:current.label,page:at,pages:current.book.pages,count:numbered.length+" 话",
        exit,cover:cover && (()=>action(()=>open(cover.index))),close
      });
    }else{
      exit.append(room.icon("close"));
      exit.classList.add("issueClose");
      const info = element("div","","issueInfo");
      const size=numbered.length===summary.count ? numbered.reduce((sum,c)=>sum+c.book.pages,0)+" 页" : numbered.length+" 份";
      const count=summary.count+" 话 · "+size;
      const done = summary.completed ? " · 读完 "+summary.completed+" 话" : "";
      const where = at==null ? current.label : current.label+" · 第 "+(at+1)+" / "+current.book.pages+" 页";
      resume=button(resumeLabel,()=>open(index),"primary");
      resume.prepend(room.icon("library"));
      const caption = element("span",at==null ? where : where+(current.book.imageY==null?" · 单页":" · 连读"));
      const line = element("div","","issueStart");
      const save = element("a","下载","issueDownload");
      save.prepend(room.icon("download"));
      save.href = issueDownload(group,current.book.id);
      save.setAttribute("aria-label","下载漫画分话");
      const remaining=comicSeries.outside(group);
      const add=button("",()=>room.saveSeries(group,current,at==null),"issueShelf");
      const label=remaining.length ? "加入我的书架" : "整套已在书架";
      add.append(room.icon(remaining.length ? "shelfAdd" : "bookmark"),
        element("span",remaining.length ? "入架" : "已入架"));
      add.title=label;
      add.setAttribute("aria-label",label);
      add.disabled=!remaining.length;
      if(remaining.length)add.setAttribute("aria-haspopup","dialog");
      save.title="下载漫画分话";
      line.append(resume,add,save);
      const total=element("p",count+done);
      const point=element("div","","issuePoint");
      point.append(caption);
      if(at!=null && current.number!==null){
        const location=comicSeries.location(group,index);
        const meter=element("progress","");
        meter.value=location.fraction;
        meter.setAttribute("aria-label","全套位置");
        const track=element("div","","issueTrack");
        const percent=Math.round(location.fraction*100);
        track.append(meter,element("span","全套位置 "+percent+"%"));
        point.append(track);
      }
      const titleLine=element("div","","issueTitleLine");
      gaps=button("",()=>{
        if(!overview.hidden)showMap(false);
        filter=filter==="missed" ? "all" : "missed";
        input.value="";
        fold();
        arrange(filter==="all" ? index : undefined);
      },"issueGaps");
      titleLine.append(heading,gaps);
      info.append(titleLine,total,point,line);
      top.append(info);
      const art = cover ?? chapters[0];
      const artAction = cover ? button("",()=>open(cover.index)) : resume;
      releaseCover = bookCovers.mount(top,group.art.book,title,artAction,group.previewPdf);
      const picture=top.querySelector(".bookCover");
      picture?.addEventListener("load",()=>{
        if(picture.src.startsWith("blob:"))top.style.setProperty("--series-art",'url("'+picture.src+'")');
      },{once:true});
      if (cover) top.querySelector(".jacket").setAttribute("aria-label",group.jacket?.book?"查看原封面":"查看封面");
      const meta=art.book.metadata;
      if(meta?.author)total.textContent+=" · "+meta.author;
      total.title=total.textContent;
      // The list intentionally omits long descriptions. Fetch only the open
      // work's metadata, never a guessed summary from another issue.
      const describe=text=>{
        if(!text)return;
        const synopsis=element("details","","issueIntro");
        synopsis.append(element("summary","作品简介"),element("p",text));
        top.append(synopsis);
      };
      if(meta?.description)describe(meta.description);
      else{
        const account=token;
        const request=metadata=new AbortController();
        const timer=setTimeout(()=>request.abort(),7000);
        api("/books/"+art.book.id+"/metadata","GET",undefined,request.signal)
          .then(data=>{
            if(account===token && metadata===request && dialog.open)describe(data.fields?.description);
          }).catch(()=>{}).finally(()=>clearTimeout(timer));
      }
    }

    const controls = element("div","","issueActions");
    const headingLabel = element("h3","全部章节");
    const all = button("查看全套",()=>{
      // A shelf subset may omit the last read issue. Rebind the title,
      // resume action and download link together when leaving that subset.
      if(!inReader)return show({group,index:comicSeries.latest(chapters).index,select,direct,mode,reverse});
      subset=chapters;
      filter="all";
      fold();
      arrange(index);
    },"quiet");
    const locate = button(inReader ? "定位本话" : at==null ? "定位首话" : "定位上次",()=>{
      if(!overview.hidden)showMap(false);
      filter="all";
      fold();
      arrange(index);
    },"quiet");
    const order = button(reverse ? "倒序 ↓" : "正序 ↑",()=>{
      fold();
      reverse = !reverse;
      order.textContent = reverse ? "倒序 ↓" : "正序 ↑";
      arrange();
    },"quiet");
    order.setAttribute("title","切换正序和倒序");
    // Default to the home preference, but allow a dense directory with
    // illustrated home shortcuts (and the reverse) on the same device.
    const artKey="reader.directory.issueArt."+user.id;
    let illustrated=!navigator.connection?.saveData;
    try{
      const preference=localStorage.getItem(artKey) ?? localStorage.getItem("reader.home.issueArt."+user.id);
      if(preference!==null)illustrated=preference==="on";
    }catch{}
    const preview=button("预览",toggleArt,"directoryArt");
    preview.prepend(room.icon("grid"));
    preview.setAttribute("aria-label","分话预览");
    const refine=button("",()=>setExpanded(panel.hidden),"issueRefine");
    refine.setAttribute("aria-label","筛选与排序");
    refine.setAttribute("aria-controls","issueOptions");
    const panel=element("div","","issueOptions");
    panel.id="issueOptions";
    function setExpanded(open){
      panel.hidden=!open;
      refine.setAttribute("aria-expanded",String(open));
    }
    function fold(){
      if(panel.contains(document.activeElement))refine.focus({preventScroll:true});
      setExpanded(false);
    }
    setExpanded(false);
    // Swap the chapter list for its map without tearing down the selected
    // range, scroll position, thumbnails or the reader's resume target.
    const overview=element("div","","issueMapView");
    overview.id="directoryMap";
    overview.hidden=true;
    const toggle=button("",()=>showMap(overview.hidden),"directoryMapToggle");
    toggle.setAttribute("aria-controls",overview.id);
    const canMap=!inReader && numbered.length>1;
    let directoryTitle;
    function showMap(open){
      if(!canMap)return;
      if(open){
        fold();
        const here=at==null ? -1 : current.index;
        const map=room.issueOverview(group,numbered,here,(target,status)=>{
          showMap(false);
          filter=status;
          input.value="";
          arrange(target);
        });
        directoryTitle=headingLabel.textContent;
        headingLabel.textContent="分话进度";
        overview.replaceChildren(map);
        overview.scrollTop=0;
      }else{
        if(!overview.hidden)headingLabel.textContent=directoryTitle;
        overview.replaceChildren();
      }
      overview.hidden=!open;
      dialog.classList.toggle("mapOpen",open);
      toggle.setAttribute("aria-expanded",String(open));
      toggle.setAttribute("aria-label",open?"返回分话目录":"分话进度总览");
      toggle.replaceChildren(room.icon(open?"left":"chart"),open?"目录":"总览");
    }
    if(canMap){
      showMap(false);
      controls.append(toggle);
    }
    controls.append(headingLabel,all,locate,preview,refine);
    const rail=element("div","","issueRanges");
    const tabs = element("div","","issueTabs");
    tabs.setAttribute("role","group");
    tabs.setAttribute("aria-label","章节范围");
    // Preserve all real range labels in order, including sparse numbers.
    // Step buttons work without horizontal gestures or a precision scrollbar.
    let activeRange=0;
    function step(delta){
      const next=activeRange+delta;
      if(next<0 || next>=ranges.length)return;
      fold();
      render(next);
    }
    function arrow(label,icon,delta){
      const control=button("",()=>step(delta),"quiet");
      control.setAttribute("aria-label",label);
      control.append(room.icon(icon));
      return control;
    }
    const previousRange=arrow("上一个话数区间","left",-1);
    const nextRange=arrow("下一个话数区间","right",1);
    rail.append(previousRange,tabs,nextRange);
    function revealRange(){
      if(rail.hidden)return;
      const tab=tabs.children[activeRange];
      if(tab)tabs.scrollLeft=tab.offsetLeft-(tabs.clientWidth-tab.offsetWidth)/2;
    }
    tabs.onkeydown=event=>{
      if(event.isComposing || event.altKey || event.metaKey || event.ctrlKey)return;
      const i=Array.from(tabs.children).indexOf(event.target);
      const n={Home:0,End:ranges.length-1,ArrowRight:i+1,ArrowLeft:i-1}[event.key];
      if(i<0 || !Number.isInteger(n))return;
      event.preventDefault();
      const dest=tabs.children[n];
      if(!dest)return;
      dest.focus({preventScroll:true});
      fold();
      render(n);
    };
    const grid = element("div","","issueTiles");
    grid.setAttribute("role","group");
    const bottom = element("form","","issueFind");
    const input = element("input","");
    input.type="text";
    input.inputMode="numeric";
    input.autocomplete="off";
    input.placeholder=direct?"输入话号":"输入话数";
    input.setAttribute("aria-label",direct?"话号":"输入话数");
    input.maxLength=18;
    const find = element("button",direct?"打开":"查找");
    find.type="submit";
    const message = element("span","");
    message.setAttribute("role","status");
    const jumpNow=element("button","打开","jumpNow");
    jumpNow.type="submit";
    bottom.append(input,find);
    if(inReader)bottom.append(jumpNow);
    bottom.append(message);
    if(!inReader){
      const modes=element("div","","issueModes");
      modes.setAttribute("role","radiogroup");
      modes.setAttribute("aria-label","打开分话的阅读方式");
      for(const [value,label,tip] of [["auto","自动","沿用各话上次的阅读方式"],["page","单页","按页翻阅"],["strip","连读","连续滚动阅读"]]){
        const choice=element("label",label);
        choice.title=tip;
        const radio=element("input","");
        radio.type="radio";
        radio.name="issueMode";
        radio.value=value;
        radio.checked=value===mode;
        radio.setAttribute("aria-description",tip);
        radio.onchange=()=>{
          mode=value;
          resume.replaceChildren(room.icon("library"),mode==="auto" ? resumeLabel : label+"打开");
        };
        if(radio.checked && value!=="auto")radio.onchange();
        choice.prepend(radio);
        modes.append(choice);
      }
      bottom.append(modes);
    }
    // A direct jump may cross a range boundary. Never pick an arbitrary copy
    // or open a neighboring book just because the requested number is absent.
    function jump(value) {
      const found=numbered.filter(c=>c.number===value);
      if(found.length===1)return action(()=>open(found[0].index));
      const candidates=element("div","","issueMatches");
      const offer=n=>{
        if(n==null)return;
        const copies=numbered.filter(c=>c.number===n);
        copies.forEach((c,i)=>{
          const book=c.book;
          const item=button("",()=>open(c.index));
          const number="第 "+n+" 话"+(copies.length>1?" · "+(i+1):"");
          const place=book.page==null?"未读":"第 "+((book.displayPage??book.page)+1)+" 页";
          const label=c.label===book.title ? book.title : c.label+" · "+book.title;
          item.append(element("strong",number));
          if(copies.length>1 || c.label!==book.title)item.append(element("span",label));
          item.append(element("small",[book.format.toUpperCase(),book.pages+" 页",c.index===index && book.page!=null?"上次阅读":place].join(" · ")));
          candidates.append(item);
        });
      };
      if(found.length){
        message.textContent="第 "+value+" 话有 "+found.length+" 份，请选择文件。";
        offer(value);
      }else{
        message.textContent="没有第 "+value+" 话，可以打开相邻话。";
        offer([...numbered].reverse().find(c=>c.number<value)?.number);
        offer(numbered.find(c=>c.number>value)?.number);
      }
      releaseGallery();
      preview.disabled=true;
      grid.classList.remove("withArt");
      grid.setAttribute("aria-label","可选分话");
      grid.replaceChildren(candidates);
      grid.scrollTop=0;
      candidates.querySelector("button")?.focus();
    }
    bottom.onsubmit = event => {
      event.preventDefault();
      const value = comicIssueNumber(input.value);
      if (!Number.isSafeInteger(value)) {
        message.textContent = direct?"请输入数字话号，例如 38。":"请输入数字";
        input.focus();
        return;
      }
      fold();
      if(direct || (inReader && event.submitter===jumpNow))return jump(value);
      const exact = subset.find(c=>c.number===value);
      if (!exact) {
        message.textContent = chapters.some(c=>c.number===value) ? "不在筛选内" : "无此话";
        return;
      }
      filter="all";
      arrange(exact.index);
    };
    input.oninput = ()=>{
      message.textContent="";
      if(grid.querySelector(".issueMatches"))arrange();
    };
    let ranges, filter=initialFilter, copies;
    const filters=element("div","","issueFilters");
    filters.setAttribute("role","group");
    filters.setAttribute("aria-label","按阅读和下载状态筛选");
    const options=[["all","全部"],["new","未读"],["reading","在读"],["finished","已读"],["local","已下载"]];
    if(summary.missed.size)options.splice(-1,0,["missed","漏读"]);
    const stateOf=c=>{
      const page=c.index===index ? at : c.book.page;
      return comicReadingState(c.book.shelf,page);
    };
    for(const [key,label] of options){
      const btn=button(label,()=>{filter=key;fold();arrange();});
      btn.dataset.kind=key;
      filters.append(btn);
    }
    const device=filters.lastElementChild;
    device.disabled=true;
    function refreshCounts(items){
      const partial=subset.length!==chapters.length;
      const missed=partial ? comicSeries.missedWithin(summary,items).count : summary.missed.size;
      const hint=missed ? "第 "+summary.furthest+" 话之前未读的 "+missed+" 话"+(partial ? "（当前范围）" : "") : "";
      if(gaps){
        gaps.hidden=!missed;
        gaps.textContent=filter==="missed" ? "返回全部" : "漏读 "+missed+" 话";
        gaps.title=filter==="missed" ? "返回全部" : hint;
        gaps.setAttribute("aria-label",gaps.title);
        gaps.setAttribute("aria-pressed",String(filter==="missed"));
      }
      const counts={all:items.length,new:0,reading:0,finished:0,local:0,missed};
      for(const c of items){
        counts[stateOf(c)]++;
        if(copies?.has(c.book.id))counts.local++;
      }
      const label=options.find(([key])=>key===filter)[1];
      const caption=element("span",filter==="all" ? "筛选" : label);
      if(reverse)caption.append(" ↓");
      else if(filter==="all")caption.append(element("span","与排序"));
      refine.replaceChildren(room.icon("sliders"),caption);
      refine.classList.toggle("active",filter!=="all" || reverse);
      refine.title=label+" "+counts[filter]+" 话 · "+(reverse?"倒序":"正序");
      refine.setAttribute("aria-description",refine.title);
      options.forEach(([key,label],i)=>{
        const btn=filters.children[i];
        btn.setAttribute("aria-pressed",String(key===filter));
        btn.hidden=key==="missed" && !missed;
        btn.textContent=label;
        btn.setAttribute("aria-label",key==="local" && !copies ? "本机下载状态暂不可用" : label+" "+counts[key]+" 话");
        if(key==="missed")btn.title=hint;
        if(key!=="local" || copies)btn.append(element("small",String(counts[key])));
      });
      return counts;
    }
    function markCopy(tile,c){
      const local=copies?.has(c.book.id);
      tile.setAttribute("aria-label",tile.dataset.name+(local?"，本机已下载":""));
      const status=tile.querySelector("small");
      status.replaceChildren();
      if(local){
        status.append(room.icon("download"));
      }
      tile.title=[tile.dataset.copy,local && "本机已下载"].filter(Boolean).join(" · ");
      status.append(tile.dataset.status);
      status.hidden=!local && !tile.dataset.status;
    }
    async function refresh(){
      loading?.abort();
      const ctrl=new AbortController();
      loading=ctrl;
      const session=token;
      let next=null;
      try{next=(await localIssues(chapters,ctrl.signal)).copies;}catch{}
      if(loading!==ctrl || !dialog.open || token!==session)return;
      const firstLookup=copies===undefined;
      copies=next;
      device.disabled=!copies;
      device.title=copies ? "当前账号在本机完整下载的分话" : "暂时无法读取本机下载记录";
      if(filter==="local" && !grid.querySelector(".issueMatches")){
        // Keep the local filter even on failure. Online chapters are not
        // evidence of a completed download on this device.
        const focused=grid.querySelector("button[data-index]:focus");
        const target=focused ? Number(focused.dataset.index) : firstLookup ? focusIndex : undefined;
        const selected=chapters[target] && copies?.has(chapters[target].book.id);
        arrange(selected ? target : undefined);
      }else{
        refreshCounts(visible());
        for(const tile of grid.querySelectorAll("button[data-index]"))
          markCopy(tile,chapters[Number(tile.dataset.index)]);
      }
    }
    panel.append(filters,order);
    if(!inReader && group.jacket)panel.append(room.jacketButton(group,index,close));
    dialog.append(top,controls,panel,rail,grid,bottom);
    if(canMap)dialog.append(overview);
    if(!inReader)dialog.append(exit);
    dismissOptions=()=>{
      if(!overview.hidden){
        showMap(false);
        toggle.focus({preventScroll:true});
        return true;
      }
      if(panel.hidden)return false;
      fold();
      refine.focus({preventScroll:true});
      return true;
    };
    dialog.onkeydown=event=>{
      if(event.key==="Escape" && !event.isComposing && !event.defaultPrevented && back())
        event.preventDefault();
    };
    dialog.oncancel=event=>{if(back())event.preventDefault();};
    dialog.onclick=e=>{
      if(e.target!==dialog)return;
      const b=dialog.getBoundingClientRect();
      if(e.clientX<b.left || e.clientX>b.right || e.clientY<b.top || e.clientY>b.bottom)close();
    };
    dialog.onclose = ()=>{ if (!dialog.open) close(); };
    dialog.showModal();
    function visible(){return subset.filter(c=>c!==cover || subset.length===1);}
    // A small batch can cross a catalog boundary or skip a missing issue.
    // Page the local list by actual entries, never by a guessed issue range.
    function savedPages(items){
      const pages=[];
      for(let i=0;i<items.length;i+=comicRangeSize){
        const entries=items.slice(i,i+comicRangeSize);
        pages.push({entries,label:"第 "+(pages.length+1)+" 页"});
      }
      return pages;
    }
    function arrange(target) {
      const partial=subset.length!==chapters.length;
      all.hidden=!partial;
      toggle.hidden=partial;
      headingLabel.classList.toggle("withMap",canMap && !partial);
      const pool=visible();
      dialog.classList.toggle("manyIssues",pool.length>comicRangeSize);
      const counts=refreshCounts(pool);
      const items=pool.filter(c=>{
        if(filter==="local")return copies?.has(c.book.id);
        if(filter==="missed")return summary.missed.has(c.number);
        return filter==="all" || stateOf(c)===filter;
      });
      headingLabel.textContent=filter!=="all" ? options.find(([key])=>key===filter)[1]+" "+counts[filter] :
        partial ? "筛选结果" : "全部章节";
      if(reverse)items.reverse();
      if(filter==="local" && !copies)headingLabel.textContent=copies===undefined ? "核对下载" : "下载记录不可用";
      ranges=filter==="local" || filter==="missed" ? savedPages(items) : comicIssueRanges(items);
      rail.hidden=ranges.length<2;
      const longest=ranges.reduce((length,r)=>Math.max(length,r.label.length),0);
      const capacity=longest>11 ? 1 : longest>7 ? 2 : 3;
      tabs.style.setProperty("--groups",Math.max(1,Math.min(ranges.length,capacity)));
      tabs.replaceChildren(...ranges.map(({label},n)=>button(label,()=>{fold();render(n);})));
      message.textContent="";
      if(!items.length){
        releaseGallery();
        preview.disabled=true;
        grid.classList.remove("withArt");
        grid.setAttribute("aria-label","章节");
        const empty=element("div","","noIssues");
        const label=options.find(([key])=>key===filter)[1];
        const local=filter==="local";
        const text=!local ? "这里没有"+label+"的分话。" :
          copies===undefined ? "正在查看本机下载…" :
          copies===null ? "暂时无法读取本机下载记录。" : "本机还没有下载这些分话。";
        const status=element("p",text);
        status.setAttribute("role","status");
        empty.append(status);
        if(local && copies===null)empty.append(button("重试",refresh));
        empty.append(button("显示全部",()=>{filter="all";arrange(index);}));
        grid.replaceChildren(empty);
        return;
      }
      if(target===undefined)render(0);
      else go(target);
    }
    function go(target){
      const n=ranges.findIndex(range=>range.entries.some(c=>c.index===target));
      render(Math.max(0,n),target);
    }
    function center(tile){
      const space=grid.clientHeight-tile.offsetHeight;
      if(inReader && illustrated && space>0 && grid.firstElementChild){
        const first=grid.firstElementChild.offsetTop;
        const next=Array.from(grid.children).find(t=>t.offsetTop>first);
        if(next){
          // Align complete rows even when an even number of rows fits.
          const pitch=next.offsetTop-first;
          const preceding=Math.max(0,Math.floor((space/2+1)/pitch));
          grid.scrollTop=tile.offsetTop-first-preceding*pitch;
          return;
        }
      }
      // When two preview rows fit on a short phone, align the selected
      // row at the top instead of cutting two adjacent rows in half.
      grid.scrollTop=tile.offsetTop-(illustrated && space>tile.offsetHeight && space<2*tile.offsetHeight ? 8 : space/2);
    }
    function decorate(){
      preview.disabled=false;
      preview.setAttribute("aria-pressed",String(illustrated));
      preview.title=illustrated?"关闭预览，只看话号":"显示分话预览";
      grid.classList.toggle("withArt",illustrated);
      if(illustrated){
        gallery=bookCovers.issueGallery(grid);
        for(const tile of grid.querySelectorAll("button[data-index]"))
          gallery.add(tile,chapters[Number(tile.dataset.index)].book,tile.dataset.number);
      }
    }
    function middleTile(){
      const mid=grid.scrollTop+grid.clientHeight/2;
      let closest, distance=Infinity;
      for(const tile of grid.querySelectorAll("button[data-index]")){
        const gap=Math.abs(tile.offsetTop+tile.offsetHeight/2-mid);
        if(gap<distance){closest=tile;distance=gap;}
      }
      return closest;
    }
    function toggleArt(){
      // Keep the user's place when switching between a scrollable gallery
      // and a number grid that can fit an entire range without scrolling.
      const target=anchor && grid.contains(anchor) && anchor.offsetTop>=grid.scrollTop &&
        anchor.offsetTop+anchor.offsetHeight<=grid.scrollTop+grid.clientHeight ? anchor : middleTile();
      illustrated=!illustrated;
      try{localStorage.setItem(artKey,illustrated?"on":"off");}catch{}
      releaseGallery();
      for(const art of grid.querySelectorAll(".issueArt"))art.remove();
      decorate();
      if(target){anchor=target;manual=false;center(target);}
    }
    function render(n,target) {
      releaseGallery();
      message.textContent="";
      activeRange=n;
      previousRange.setAttribute("aria-disabled",String(n===0));
      nextRange.setAttribute("aria-disabled",String(n===ranges.length-1));
      for(const [i,tab] of [...tabs.children].entries()){
        tab.setAttribute("aria-pressed",String(i===n));
        tab.tabIndex=i===n ? 0 : -1;
      }
      const tab = tabs.children[n];
      revealRange();
      grid.setAttribute("aria-label",filter==="missed" ? "漏读，"+tab.textContent : filter==="local" ? "已下载，"+tab.textContent :
        rail.hidden ? "章节" : "第 "+tab.textContent+" 话");
      const entries=ranges[n].entries;
      grid.replaceChildren(...entries.map(c=>{
        const here = c.index===index && (at!=null || inReader);
        const position = here ? at : c.book.page;
        const state = description(c.book,position);
        const status = here ? (inReader ? "本话" : "上次") : state;
        const tile = button("",()=>open(c.index));
        tile.dataset.index = c.index;
        tile.dataset.number = c.number ?? "";
        const name = c.label.replace(/^第\s*0*(\d+)\s*[話话回]/,"第 $1 话");
        const duplicate=totals.get(c.number)>1;
        const caption=duplicate ? "第 "+c.number+" 话 · "+ranks.get(c) : name;
        const simple=!duplicate && caption==="第 "+c.number+" 话";
        tile.append(bookCovers.issueCaption(caption,"issueName",simple && c.book.pages));
        if(duplicate)tile.dataset.copy=c.book.title;
        if(position!=null && c.book.pages>0){
          const within=here && inReader ? 0 : (c.book.imageY || 0)/10000;
          const value=Math.max(0,Math.min(1,(position+within)/c.book.pages));
          tile.dataset.position="";
          tile.style.setProperty("--read",value*100+"%");
        }
        tile.dataset.status=status;
        tile.append(element("small",""));
        if (here) tile.setAttribute("aria-current","step");
        if (state==="已读") tile.dataset.finished = "true";
        tile.dataset.name=[c.label,duplicate && ("第 "+ranks.get(c)+" 份 · "+c.book.title),c.book.pages+" 页",here && status,state || "未读"].filter(Boolean).join("，");
        markCopy(tile,c);
        return tile;
      }));
      decorate();
      anchor=null;
      manual=false;
      grid.scrollTop=0;
      if (target===undefined) return;
      const selected = grid.querySelector('[data-index="'+target+'"]') ?? top.querySelector(".jacket, [aria-label=查看封面]") ?? exit;
      selected.focus({preventScroll:true});
      if (grid.contains(selected)){anchor=selected;center(selected);}
    }
    // Follow keyboard focus until the reader scrolls by hand. Preserve that
    // row instead of snapping back to the last read issue on rotation.
    let manual=false,anchor=null;
    for(const type of ["wheel","touchmove","pointerdown"])
      grid.addEventListener(type,()=>{manual=true;},{passive:true});
    grid.addEventListener("scroll",()=>{if(manual)anchor=middleTile();},{passive:true});
    grid.addEventListener("focusin",event=>{
      manual=false;
      anchor=event.target.closest("button[data-index]");
    });
    resize=new ResizeObserver(changes=>{
      if(changes.some(change=>change.target===tabs))revealRange();
      if(anchor && grid.contains(anchor))center(anchor);
    });
    resize.observe(grid);
    resize.observe(tabs);
    // Focusing a range must never replace the actual resume target.
    arrange(focusIndex);
    if(number!=null){
      input.value=String(number);
      jump(number);
    }else if(focusNumber)input.focus();
    onVisible=()=>{if(!document.hidden)refresh();};
    document.addEventListener("visibilitychange",onVisible);
    refresh();
  }
  return {show,close,back};
})();
