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
  let records=[], summaries=[], category="all", flag="", totals=null, snapshot=[], cleaning=false;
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
    $("shelf").classList.remove("oneComic");
    records=[];summaries=[];totals=null;snapshot=[];activeJobs.clear();category="all";flag="";
    $("localFlags").hidden=true;
    for(const child of $("localFlags").children)child.textContent="";
    $("localQuery").value="";$("localOrder").value="recent";
    $("spaceDialog").close();
    for(const id of ["spaceList","spaceSummary","spaceInfo","spaceSelected","spaceType","mediaJobs","localTypes","localEmpty","taskSwitch"])
      $(id).replaceChildren();
    $("libraryBar").hidden=$("taskArea").hidden=$("localEmpty").hidden=true;
    $("manageSpace").disabled=true;
  }
  function art(el,kind,title,artwork,read){
    const thumb=node(read?"button":"div",null,"downloadArt");
    if(read){
      thumb.setAttribute("aria-label","打开《"+title+"》");
      thumb.onclick=()=>read.click();
    }else thumb.setAttribute("aria-hidden","true");
    let cover=el.querySelector(":scope > .offlineCover");
    if(artwork?.blob){
      cover=new Image();
      cover.alt="";
      cover.loading="lazy";
      cover.className="offlineCover";
      const url=URL.createObjectURL(artwork.blob);
      shelfCoverUrls.add(url);
      cover.src=url;
    }
    const seed=Array.from(title).reduce((n,c)=>(n*31+c.codePointAt(0))%5,0);
    thumb.dataset.tone=String(seed);
    if(el.classList.contains("localMedia")){
      thumb.classList.add("mediaArt");
      thumb.append(node("i"),icon(kind));
    }else{
      thumb.classList.add("jacket");
      drawBookplate(thumb,artwork.id,title);
    }
    if(cover){cover.onerror=()=>cover.remove();thumb.append(cover);}
    el.prepend(thumb);
  }
  function progressInfo(book,pos) {
    const plan=book.plan,map=book.navigation;
    const seen=pos && (pos.revision || pos.dirty);
    const inside=seen && includesPage(plan,pos.page);
    const range=!plan.numbers && (plan.first>0 || map?.count>plan.count);
    const info=[];
    if(range)info.push("已下载第 "+(plan.first+1)+"–"+(plan.first+plan.count)+" 页");
    const number=seen?displayPageIndex(pos.page,map?.order || (book.imagePublication?plan.numbers:null))+1:0;
    if(seen && !inside){
      info.push("上次在第 "+number+" 页，未下载");
      return {info,outside:true};
    }
    if(!inside)return {info};
    const total=map?.count || (!plan.first?plan.count:0);
    const chapter=chapterAt(book.toc || [],pos.page,pos.offset,book.imagePublication);
    const sub=pos.imageY==null?"":" · 图内 "+Math.floor(pos.imageY/100)+"%";
    if(chapter?.title && !book.imagePublication && !comicFormat(book.format))info.push(chapter.title);
    info.push("第 "+number+(total?" / "+total:"")+" 页"+sub);
    let percent=null;
    if(["txt","kindle","epub"].includes(book.format) && !book.imagePublication &&
        !map?.order && map?.count && map.units?.length===map.count){
      // Match the text reader's Unicode character offsets, including whitespace.
      let before=0,length=0;
      for(let i=0;i<map.count;i++){
        if(i===pos.page)before=length;
        length+=Math.max(1,map.units[i]);
      }
      percent=Math.max(0,Math.min(100,100*(before+pos.offset)/Math.max(1,length-1)));
    }
    return {info,percent};
  }
  function decorateBook(row,controls){
    const {el,book,pos}=row;
    const meta=el.querySelector(":scope > p");
    const {info,percent,outside}=progressInfo(book,pos);
    const line=node("div",null,"deviceInfo");
    if(info.length){
      for(const part of info)line.append(node("div",part));
      if(outside)line.classList.add("outsideRange");
      if(percent!=null){
        const label=Number(percent.toFixed(1))+"%";
        const bar=node("progress");
        bar.max=100;bar.value=percent;
        bar.setAttribute("aria-label","全书进度 "+label);
        const meter=node("div",null,"deviceMeter");
        meter.append(bar,node("span",label));
        line.append(meter);
      }
    }else line.append(node("div",meta.textContent));
    controls.before(line);
    const options=[...controls.children].filter((b,i)=>i>0 && !/^(连续阅读|单页阅读|处理冲突|恢复保留)/.test(b.textContent));
    const details=node("details",null,"bookOptions");
    const summary=node("summary","管理");
    summary.setAttribute("aria-label","管理下载 · "+book.title);
    details.append(summary);
    if(info.length)details.append(meta);else meta.remove();
    actions(details,...options);
    el.append(details);
  }
  function bookCard(row){
    const {el,kind,title}=row;
    el.classList.add("localBook","bookDownload");el.dataset.kind=kind;
    const controls=el.querySelector(":scope > .actions");
    const read=controls.firstElementChild;
    read.classList.add("primary");
    const directory=controls.querySelector(".localDirectoryOpen");
    art(el,kind,title,row.artwork || {id:row.book.id},directory || read);
    if(directory)el.querySelector(".downloadArt").setAttribute("aria-haspopup","dialog");
    if(!el.classList.contains("seriesCard"))decorateBook(row,controls);
    const details=el.querySelector(":scope > details");
    const summary=details.querySelector("summary");
    details.ontoggle=()=>{summary.textContent=details.open?"收起":"管理";};
    if(row.parts){
      const ordered=row.parts.sort((a,b)=>Number(b.conflict)-Number(a.conflict) || a.order-b.order);
      details.append(...ordered.map(p=>p.el));
    }
    el.dataset.sync=row.sync || "";
    if(row.sync){
      const label=node("span",row.sync==="conflict"?"有冲突":"待同步","deviceStatus");
      el.querySelector("h2").prepend(label);
    }
  }
  function filterStatus(){
    const group=$("localFlags");
    let any=false;
    for(const button of group.children){
      const key=button.dataset.flag;
      const count=summaries.filter(r=>r.sync===key).length;
      if(count)any=true;
      else if(flag===key)flag="";
      button.hidden=!count;
      button.textContent=(key==="conflict"?"有冲突 ":"待同步 ")+count;
      button.setAttribute("aria-pressed",String(flag===key));
    }
    group.hidden=!any;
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
      const group=point?.conflict?$("mediaConflicts"):$("mediaSaved");
      const target=[...group.children].find(el=>el.dataset.key===(point?.conflict?point.key:m.key));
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
  function jobs(media,bookJobs){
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
    const failed=queue.filter(m=>m.failed && !m.unavailable && m.key!==offlineMedia.current()?.key).length+
      bookJobs.filter(j=>j.failed && !transfers.has(j.id)).length;
    $("taskSwitch").textContent="下载任务 · "+count+(failed?" · "+failed+" 项失败":count?"":" · 正在整理");
    $("taskSwitch").classList.toggle("hasFailure",failed>0);
  }
  function filter(){
    const q=fold($("localQuery").value.trim()), order=$("localOrder").value;
    filterStatus();
    const matches=summaries.filter(r=>(!flag || r.sync===flag) && (r.filter?r.filter(q):r.words.includes(q)));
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
        clear.onclick=()=>{category="all";flag="";$("localQuery").value="";filter();};
        empty.append(clear);
      }else empty.append(node("p","联网后选择书籍、漫画或影音，下载到这台设备。"));
    }
  }
  function render({books,jobs:bookJobs,cards,media,estimate,batch,account,jackets,positions,notes}){
    const groups=new Map(), copies=[];
    const queued=new Set(batch?.items.slice(batch.index).map(item=>item.id));
    for(const b of books){
      const {el,pos,protection,sync}=cards.get(b.id);
      const title=b.series?.title || b.title,kind=bookKind(b);
      const row=groups.get(el) || {el,title,kind,used:0,bytes:0,downloaded:0,words:fold(title)};
      row.used=Math.max(row.used,latest(b,pos));
      if(sync==="conflict" || !row.sync)row.sync=sync;
      row.downloaded=Math.max(row.downloaded,b.downloaded || 0);
      row.words+=" "+fold([b.title,b.series?.label,b.format].join(" "));
      row.bytes+=bytes(b);
      if(b.series)(row.issues??=[]).push(b);
      if(!b.series){row.book=b;row.pos=pos;}
      else (row.parts??=[]).push({el:cards.get(b.id).part,conflict:sync==="conflict",order:b.series.order});
      groups.set(el,row);
      copies.push({book:b,jacket:b.series && jackets.get(b.series.key),title:b.series?title+" · "+b.series.label:title,kind,bytes:bytes(b),
        reason:protection || (queued.has(b.id)?"有下载任务":"")});
    }
    summaries=[...groups.values()];
    let artBytes=0;
    for(const row of summaries){
      if(row.issues){
        const jacket=jackets.get(row.issues[0].series.key);
        row.artwork=offlineJackets.choose(row.issues,jacket);
        const bytes=jacket?.blob?.size || 0;
        artBytes+=bytes;
        row.bytes+=bytes;
      }
      bookCard(row);
    }
    const local=mediaSets.collect(media);
    visibleArt.disconnect();
    for(const row of local.copies)copies.push(row);
    for(const set of local.sets){
      if(set.rows.length>1)set.el=mediaSets.cardFor(set,art,icon);
      else {
        const {item,point}=set.best;
        set.title=item.title;
        set.words=fold([item.title,item.collection,item.series?.title,mediaSets.label(item),item.detail].join(" "));
        if(item.series)set.filter=q=>mediaSets.find(set,q).length>0;
        set.el=mediaCard(item,point);
      }
      const picture=[set.best,...set.rows].find(r=>!r.item.unavailable && r.item.artBytes);
      if(picture){
        const target=set.el.querySelector(".mediaArt");
        localCovers.set(target,picture.item);
        visibleArt.observe(target);
      }
      set.sync=set.rows.some(r=>r.point?.conflict)?"conflict":set.rows.some(r=>r.point?.dirty)?"pending":"";
      summaries.push(set);
    }
    mediaSets.refresh(local.sets);
    records=copies;
    const partial=bookJobs.map(b=>({kind:bookKind(b),bytes:bytes(b)})).concat(media.items.filter(m=>!ready(m)));
    const used=sum(copies)+sum(partial)+artBytes;
    const available=estimate?.quota?" · 站点可用约 "+size(Math.max(0,estimate.quota-estimate.usage)):"";
    totals={account,used,partial:sum(partial),available,byKind:new Map(artBytes ? [["comic",artBytes]] : []),error:media.error};
    for(const r of [...copies,...partial])totals.byKind.set(r.kind,(totals.byKind.get(r.kind)||0)+r.bytes);
    $("disk").textContent=summaries.length+" 项已下载 · "+size(used)+
      (media.error?" · 影音存储读取失败":partial.length?" · 含未完成 "+size(totals.partial):"");
    $("manageSpace").disabled=false;
    $("libraryBar").hidden=!summaries.length;
    if(!summaries.length){category="all";$("localQuery").value="";}
    jobs(media,bookJobs);
    const single=summaries.length===1 && summaries[0].issues;
    const compact=!!single && !$("localQuery").value && !flag && category==="all";
    $("shelf").classList.toggle("oneComic",compact);
    const tools=$("shelf").querySelector(".shelfTools");
    if(compact && tools.previousElementSibling!==$("quickIssues"))$("quickIssues").after(tools);
    if(!compact && tools.nextElementSibling!==$("taskArea"))$("taskArea").before(tools);
    offlineSeries.nearby(compact ? single : null,positions,notes);
    filter();
  }
  function releaseSize(rows){
    const selected=new Set(rows);
    const retained=new Set(snapshot.filter(r=>!selected.has(r)).map(r=>r.jacket));
    let size=sum(rows);
    for(const art of new Set(rows.map(r=>r.jacket)))
      if(art && !retained.has(art))size+=art.blob?.size || 0;
    return size;
  }
  function selection(){
    const selected=snapshot.filter(r=>r.input.checked);
    $("spaceSelected").textContent="已选 "+selected.length+" 项 · "+size(releaseSize(selected));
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
    if(!confirm("从这台设备移除所选 "+rows.length+" 项下载（"+size(releaseSize(rows))+"）？服务器原件会保留。"))return;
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
      const freed=releaseSize(removed);
      dialog.close();
      if(account===owner && sameLogin()){
        await renderShelf();
        const skipped=rows.length-removed.length;
        tell("已移除 "+removed.length+" 项本机下载，合计 "+size(freed)+"。"+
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
    for(const button of $("localFlags").children)button.onclick=()=>{
      flag=flag===button.dataset.flag?"":button.dataset.flag;
      if(flag){category="all";$("localQuery").value="";}
      filter();
    };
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
