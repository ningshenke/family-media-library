"use strict";

// The shelf indexes metadata only. Reading, decoding and fetching stay with
// the original book and media handlers, including when the server is down.
const downloadShelf=(()=>{
  const names={all:"全部",book:"书籍",comic:"漫画",video:"影片",music:"音乐",audiobook:"有声书"};
  const paths={
    book:"M12 6C8 3 5 3 2 4v15c3-1 6-1 10 2 4-3 7-3 10-2V4c-3-1-6-1-10 2v15",
    comic:"M3 4h18v16H3zM3 12h18M12 4l-3 8m6 0 2 8",
    video:"M3 4h18v16H3zM10 9l5 3-5 3z",
    music:"M9 17V5l11-2v12M9 9l11-2M9 17a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0m11-2a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0",
    audiobook:"M3 15v-3a9 9 0 0 1 18 0v3M3 13h5v8H5a2 2 0 0 1-2-2zm18 0h-5v8h3a2 2 0 0 0 2-2z",
    play:"M7 4l12 8-12 8Z",
    drive:"M3 13l3-9h12l3 9v7H3zM3 13h18M16 16.5h1",
    sync:"M3 10A9 9 0 0 1 19 6l2 3m0-6v6h-6M21 14a9 9 0 0 1-16 4l-2-3m0 6v-6h6",
    search:"M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0"
  };
  function icon(key){
    const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
    const path=document.createElementNS(svg.namespaceURI,"path");
    svg.setAttribute("viewBox","0 0 24 24");svg.setAttribute("aria-hidden","true");
    path.setAttribute("d",paths[key]);svg.append(path);
    return svg;
  }
  let records=[], summaries=[], category="all", totals=null, snapshot=[], cleaning=false;
  const activeJobs=new Map();
  const localCovers=new WeakMap();
  const visibleArt=new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries){
      if(!isIntersecting)continue;
      visibleArt.unobserve(target);
      const m=localCovers.get(target);
      if(!m || !target.isConnected || owner!==m.owner || !sameLogin())continue;
      mediaStore.artwork(m).then(data=>{
        if(!data || !target.isConnected || owner!==m.owner || !sameLogin())return;
        const cover=new Image();
        cover.alt="";cover.className="offlineCover";
        cover.onerror=()=>cover.remove();
        cover.src="data:image/jpeg;base64,"+data;
        target.append(cover);
      }).catch(()=>{});
    }
  });
  const ready=m=>m.size>0 && m.bytes===m.size;
  const bookKind=b=>b.series || comicFormat(b.format) ? "comic" : "book";
  const bytes=b=>(b.bytes || 0)+(b.cover?.blob?.size || 0);
  const fold=s=>String(s || "").normalize("NFKC").toLocaleLowerCase();
  const latest=(b,p)=>Math.max(b.openedAt||0,b.pendingOpen||0,b.shelfState?.lastReadAt||0,p?.changedAt||0);
  const compare=(a,b)=>a.title.localeCompare(b.title,"zh-CN",{numeric:true});
  const sum=items=>items.reduce((total,m)=>total+m.bytes,0);
  function failure(e){
    if(e.name==="QuotaExceededError")return "本机空间不足，请清理后重试";
    if(e.name==="TypeError" || e.status===0)return "连接中断，请检查网络后重试";
    if(e.status===403 || e.status===401)return "访问受限，请重新登录并核对权限";
    if(e.status===404)return "未找到原件，请核对书库";
    if(e.message && !/[/:\\]/.test(e.message))return e.message.slice(0,90);
    return "无法完成下载，请检查连接和原件";
  }
  async function mediaSnapshot(account){
    try {
      const [items,points]=await Promise.all(["items","points"].map(table=>mediaStore.rows(table,account)));
      return {items,points:new Map(points.map(p=>[p.key,p]))};
    } catch {
      // Keep books accessible if the separate media database cannot be opened.
      return {items:[],points:new Map(),error:true};
    }
  }
  function reset(){
    visibleArt.disconnect();
    mediaSets.close();
    records=[];summaries=[];totals=null;snapshot=[];activeJobs.clear();category="all";
    $("localQuery").value="";$("localOrder").value="recent";
    $("spaceDialog").close();
    for(const id of ["spaceList","spaceSummary","spaceInfo","spaceSelected","spaceType","mediaJobs","localTypes","localEmpty","taskSwitch"])
      $(id).replaceChildren();
    $("libraryBar").hidden=$("taskArea").hidden=$("localEmpty").hidden=true;
    $("manageSpace").disabled=true;
  }
  function art(el,kind,title,seriesCover){
    const thumb=node("div",null,"downloadArt");
    thumb.setAttribute("aria-hidden","true");
    const cover=el.querySelector(":scope > .offlineCover") || seriesCover?.cloneNode();
    const seed=Array.from(title).reduce((n,c)=>(n*31+c.codePointAt(0))%5,0);
    thumb.dataset.tone=String(seed);
    if(el.classList.contains("localMedia")){
      thumb.classList.add("mediaArt");
      thumb.append(node("i"),icon(kind));
    }else thumb.append(icon(kind),node("span",names[kind]));
    if(cover){cover.onerror=()=>cover.remove();thumb.append(cover);}
    el.prepend(thumb);
  }
  function bookCard(row){
    const {el,kind,title}=row;
    el.classList.add("localBook");el.dataset.kind=kind;
    art(el,kind,title,row.cover);
    if(el.classList.contains("seriesCard"))return;
    const controls=el.querySelector(":scope > .actions");
    controls.firstElementChild.classList.add("primary");
    const options=[...controls.children].filter((b,i)=>i>0 && !/^(连续阅读|单页阅读|处理冲突|恢复保留)/.test(b.textContent));
    if(options.length){
      const details=node("details",null,"bookOptions");
      details.append(node("summary","管理下载"));
      actions(details,...options);
      el.append(details);
    }
    if(row.where)controls.before(node("div",row.where,"localPosition"));
  }
  function mediaCard(m,point){
    const box=card(m.title);
    box.classList.add("localBook","localMedia");box.dataset.kind=m.kind;
    art(box,m.kind,m.title);
    box.append(node("p",[m.series?mediaSets.label(m):m.collection,m.detail,m.series?"":names[m.kind],size(m.bytes)].filter(Boolean).join(" · ")));
    const here=point?.chapter===m.id,at=here?point.positionMs:m.positionMs;
    const parts=[];
    if(m.unavailable)parts.push("原件暂不可用");
    else if(here && mediaStore.finished(point))parts.push("已完成");
    else if(at>0)parts.push("上次 "+cinema.clock(at/1000));
    if(point?.conflict)parts.push("进度待核对");else if(point?.dirty)parts.push("进度待同步");
    if(parts.length)box.append(node("div",parts.join(" · "),"localPosition"));
    const play=button(offlineMedia.nativeFor(m)?"后台收听":"离线播放",()=>offlineMedia.playSaved(m));
    play.className="primary";play.disabled=!!m.unavailable;
    const manage=button(point?.conflict?"处理影音冲突":"管理影音",async()=>{
      await offlineMedia.open();
      const target=point?.conflict ? $("mediaConflicts") :
        [...$("mediaSaved").children].find(el=>el.dataset.key===m.key);
      target?.scrollIntoView({block:"center"});
    });
    play.setAttribute("aria-label",play.textContent);
    play.title=play.textContent;
    play.replaceChildren(icon("play"));
    box.append(play,manage);
    return box;
  }
  function mediaProgress(m){
    const task=activeJobs.get(m.key);
    if(!task || m.owner!==owner || task.generation!==m.generation)return;
    const running=offlineMedia.current()?.key===m.key;
    const state=ready(m)?"整理播放资料":running?"下载中":m.failed?"下载失败":offlineMedia.busy()?"排队中":"等待继续";
    task.label.textContent=state+" · "+size(m.bytes)+(m.size?" / "+size(m.size):"")+
      (!running && m.failed && m.failure?" · "+m.failure:"");
    if(m.size){task.meter.max=m.size;task.meter.value=m.bytes;}
  }
  function jobs(media){
    const queue=media.items.filter(m=>!ready(m));
    const host=$("mediaJobs");
    activeJobs.clear();host.replaceChildren();
    const waiting=queue.filter(m=>!m.unavailable);
    if(offlineMedia.busy()){
      const pause=node("button","暂停影音队列");
      pause.onclick=offlineMedia.pause;
      host.append(pause);
    }else if(waiting.length>1)host.append(button("继续全部影音任务",()=>offlineMedia.resume(waiting)));
    for(const m of queue){
      const row=card(m.title);
      const label=node("p"),meter=node("progress");
      meter.setAttribute("aria-label",m.title+" 下载进度");
      activeJobs.set(m.key,{generation:m.generation,label,meter});
      mediaProgress(m);row.append(label,meter);
      if(m.unavailable)label.textContent="原件暂不可用 · 已保存 "+size(m.bytes);
      if(!offlineMedia.busy()){
        const items=[];
        if(!m.unavailable)items.push(button(m.failed?"重试下载":"继续下载",()=>offlineMedia.resume([m])));
        items.push(button("管理影音",()=>offlineMedia.open()));
        actions(row,...items);
      }
      host.append(row);
    }
    const count=$("downloads").childElementCount+queue.length+Number(!$("seriesTask").hidden);
    $("taskArea").hidden=!count && !offlineMedia.busy();
    $("taskSwitch").textContent="下载任务 · "+count+(count?"":" · 正在整理");
  }
  function filter(){
    const q=fold($("localQuery").value.trim()), order=$("localOrder").value;
    const matches=summaries.filter(r=>r.filter?r.filter(q):r.words.includes(q));
    for(const b of $("localTypes").children){
      const key=b.dataset.type;
      const count=matches.filter(v=>key==="all" || v.kind===key).length;
      b.replaceChildren(names[key],node("span"," "+count));
      b.setAttribute("aria-label",names[key]+" "+count);
      b.setAttribute("aria-pressed",String(key===category));
    }
    const visible=matches.filter(r=>category==="all" || r.kind===category);
    visible.sort((a,b)=>(order==="recent"?b.used-a.used:0) ||
      (order==="size"?b.bytes-a.bytes:0) ||
      (order==="recent" || order==="new"?b.downloaded-a.downloaded:0) || compare(a,b));
    const selected=new Set(visible);
    for(const r of summaries)r.el.hidden=!selected.has(r);
    for(const r of visible)$("books").append(r.el);
    const empty=$("localEmpty");
    empty.hidden=!!visible.length;
    if(!visible.length){
      empty.replaceChildren(icon(category==="all"?"book":category),
        node("strong",summaries.length?"没有符合条件的下载":"本机还没有已完成的下载"));
      if(summaries.length){
        const clear=node("button","查看全部下载");
        clear.onclick=()=>{category="all";$("localQuery").value="";filter();};
        empty.append(clear);
      }else empty.append(node("p","联网后选择书籍、漫画或影音，下载到这台设备。"));
    }
  }
  function render({books,jobs:bookJobs,cards,media,estimate,batch,account}){
    const groups=new Map(), copies=[];
    const queued=new Set(batch?.items.slice(batch.index).map(item=>item.id));
    for(const b of books){
      const {el,pos,protection}=cards.get(b.id);
      const title=b.series?.title || b.title,kind=bookKind(b);
      const row=groups.get(el) || {el,title,kind,used:0,bytes:0,downloaded:0,words:fold(title)};
      row.used=Math.max(row.used,latest(b));
      row.downloaded=Math.max(row.downloaded,b.downloaded || 0);
      row.words+=" "+fold([b.title,b.series?.label,b.format].join(" "));
      row.bytes+=bytes(b);
      if(b.series && b.cover?.blob && (!row.cover || b.series.number==null))
        row.cover=cards.get(b.id).cover;
      if(!b.series && pos && (pos.revision || pos.dirty) && includesPage(b.plan,pos.page))
        row.where="上次读到第 "+(indexOfPage(b.plan,pos.page)+1)+" / "+b.plan.count+" 页"+
          (pos.imageY==null?"":" · 图内 "+Math.floor(pos.imageY/100)+"%");
      groups.set(el,row);
      copies.push({book:b,title:b.series?title+" · "+b.series.label:title,kind,bytes:bytes(b),
        reason:protection || (queued.has(b.id)?"有下载任务":"")});
    }
    summaries=[...groups.values()];
    for(const row of summaries)bookCard(row);
    const local=mediaSets.collect(media);
    visibleArt.disconnect();
    for(const row of local.copies)copies.push(row);
    for(const set of local.sets){
      if(set.rows.length>1)set.el=mediaSets.cardFor(set,art,icon);
      else {
        const {item,point}=set.best;
        set.title=item.title;
        set.words=fold([item.title,item.collection,item.series?.title,mediaSets.label(item),item.detail].join(" "));
        set.el=mediaCard(item,point);
      }
      const picture=[set.best,...set.rows].find(r=>!r.item.unavailable && r.item.artBytes);
      if(picture){
        const target=set.el.querySelector(".mediaArt");
        localCovers.set(target,picture.item);
        visibleArt.observe(target);
      }
      summaries.push(set);
    }
    mediaSets.refresh(local.sets);
    records=copies;
    const partial=bookJobs.map(b=>({kind:bookKind(b),bytes:bytes(b)})).concat(media.items.filter(m=>!ready(m)));
    const used=sum(copies)+sum(partial);
    const available=estimate?.quota?" · 站点可用约 "+size(Math.max(0,estimate.quota-estimate.usage)):"";
    totals={account,used,partial:sum(partial),available,byKind:new Map(),error:media.error};
    for(const r of [...copies,...partial])totals.byKind.set(r.kind,(totals.byKind.get(r.kind)||0)+r.bytes);
    $("disk").textContent=summaries.length+" 项已下载 · "+size(used)+
      (media.error?" · 影音存储读取失败":partial.length?" · 含未完成 "+size(totals.partial):"");
    $("manageSpace").disabled=false;
    $("libraryBar").hidden=!summaries.length;
    if(!summaries.length){category="all";$("localQuery").value="";}
    jobs(media);
    filter();
  }
  function selection(){
    const selected=snapshot.filter(r=>r.input.checked);
    $("spaceSelected").textContent="已选 "+selected.length+" 项 · "+size(sum(selected));
    $("spaceRemove").disabled=!selected.length || cleaning;
    const items=snapshot.filter(r=>!r.line.hidden && !r.reason);
    $("spaceToggle").disabled=cleaning || !items.length;
    $("spaceToggle").textContent=items.length && items.every(r=>r.input.checked)?"取消本组选择":"全选本组";
  }
  function spaceFilter(){
    const type=$("spaceType").value;
    for(const r of snapshot)r.line.hidden=type!=="all" && r.kind!==type;
    $("spaceList").scrollTop=0;
    selection();
  }
  function showSpace(){
    if(!totals || totals.account!==owner || !sameLogin())return;
    const dialog=$("spaceDialog"),box=$("spaceSummary");
    box.replaceChildren(node("strong",size(totals.used)+" 下载内容"),
      node("span",(totals.partial?"含未完成下载 "+size(totals.partial):"当前账号")+totals.available));
    const track=node("div",null,"usageTrack"),legend=node("div",null,"usageLegend");
    $("spaceType").replaceChildren(new Option("全部类别","all"));
    for(const [kind,label] of Object.entries(names)){
      if(!totals.byKind.has(kind))continue;
      const amount=totals.byKind.get(kind),bar=node("span"),stat=node("span",label+" "+size(amount));
      bar.dataset.kind=stat.dataset.kind=kind;
      bar.style.width=(100*amount/(totals.used || 1))+"%";
      track.append(bar);legend.append(stat);
      $("spaceType").add(new Option(label,kind));
    }
    box.append(track,legend);
    const list=$("spaceList");
    list.replaceChildren();
    snapshot=[...records].sort((a,b)=>b.bytes-a.bytes || compare(a,b)).map(r=>{
      const line=node("label"),input=node("input"),detail=node("span");
      input.type="checkbox";input.disabled=!!r.reason;input.onchange=selection;
      detail.append(node("strong",r.title),node("small",[names[r.kind],r.item?.series?.title || r.item?.collection,
        r.item && mediaSets.label(r.item),r.reason].filter(Boolean).join(" · ")));
      line.append(input,detail,node("span",size(r.bytes)));list.append(line);
      return {...r,line,input};
    });
    if(!snapshot.length)list.append(node("p","还没有已完成的下载。"));
    $("spaceInfo").textContent=(totals.error?"影音存储读取失败。":"")+
      "仅移除本机下载，保留服务器原件。待同步、冲突及本机保留记录会跳过。";
    spaceFilter();
    dialog.showModal();
  }
  async function removeSelected(){
    const rows=snapshot.filter(r=>r.input.checked && !r.reason);
    const account=owner,dialog=$("spaceDialog");
    if(!rows.length || cleaning || !account || !sameLogin() || totals?.account!==account)return;
    if(!confirm("从这台设备移除所选 "+rows.length+" 项下载（"+size(sum(rows))+"）？服务器原件会保留。"))return;
    cleaning=true;selection();
    const removed=[];
    try{
      for(const r of rows){
        if(!dialog.open || !sameLogin() || owner!==account)break;
        if(r.item && offlineMedia.busy())continue;
        if(r.book && transfers.has(r.book.id))continue;
        const ok=r.book ? await eraseBook(r.book) : await mediaStore.remove(r.item,true);
        if(ok)removed.push(r);
      }
    }finally{
      cleaning=false;
      dialog.close();
      if(account===owner && sameLogin()){
        await renderShelf();
        const skipped=rows.length-removed.length;
        tell("已移除 "+removed.length+" 项本机下载，合计 "+size(sum(removed))+"。"+
          (skipped?"另有 "+skipped+" 项状态变化或正在使用，已保留。":""));
      }
    }
  }
  function init(){
    mediaSets.init();
    for(const b of document.querySelectorAll("#shelf [data-symbol]"))b.prepend(icon(b.dataset.symbol));
    $("localQuery").parentElement.prepend(icon("search"));
    for(const key of Object.keys(names)){
      const b=node("button",names[key]);b.dataset.type=key;
      b.onclick=()=>{category=key;filter();};
      $("localTypes").append(b);
    }
    $("localQuery").oninput=filter;$("localOrder").onchange=filter;
    $("taskSwitch").onclick=()=>{
      $("taskRows").hidden=!$("taskRows").hidden;
      $("taskSwitch").setAttribute("aria-expanded",String(!$("taskRows").hidden));
    };
    $("manageSpace").onclick=()=>run(async()=>{await renderShelf();showSpace();});
    $("closeSpace").onclick=()=>$("spaceDialog").close();
    $("spaceDialog").onclose=()=>{
      if(!$("spaceDialog").open){snapshot=[];$("spaceList").replaceChildren();}
    };
    $("spaceType").onchange=spaceFilter;
    $("spaceToggle").onclick=()=>{
      const items=snapshot.filter(r=>!r.line.hidden && !r.reason);
      const checked=!items.every(r=>r.input.checked);
      for(const r of items)r.input.checked=checked;
      selection();
    };
    $("spaceRemove").onclick=()=>run(removeSelected);
  }
  return {init,render,mediaSnapshot,mediaProgress,reset,failure};
})();
