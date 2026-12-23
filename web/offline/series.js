"use strict";

// File adjacency is not necessarily reading order. Only advance over matching
// snapshots, consecutive unique numbers and a locally continuous page range.
function localComicLink(before,after) {
  const a=before?.series,b=after?.series;
  return !!a && !!b && before.owner===after.owner && a.key===b.key &&
    a.next===after.id && b.prev===before.id && b.order===a.order+1 &&
    (a.number==null || a.unique===true) && b.unique===true &&
    b.number===(a.number==null ? 1 : a.number+1) &&
    (a.nextNumber==null || a.nextNumber===b.number) && a.nextUnique!==false &&
    before.plan.first+before.plan.count===a.pages && after.plan.first===0;
}

function localComicEnd(book,after) {
  const s=book.series;
  if(!s)return {text:"已读到下载末尾"};
  const last=book.plan.first+book.plan.count;
  if(last<s.pages)return {text:"本话仅到第 "+last+" 页",number:s.number,id:book.id};
  if(s.orderGap)return {text:"第 "+(s.number+1)+" 话暂不可读",number:s.number+1};
  if(!s.next)return {text:"已到目录末尾"};
  const expected=s.number==null ? 1 : s.number+1;
  const next=after?.id===s.next ? after : null;
  const number=s.nextNumber ?? next?.series.number;
  if(s.number!=null && !s.unique)return {text:"本话版本需确认，请手动选话"};
  if(number==null)return {text:"下一话待核对，请查看下载目录"};
  if(number!==expected)return {text:"目录缺第 "+expected+" 话"};
  if(s.nextUnique===false || next?.series.unique===false)
    return {text:"第 "+number+" 话有多份，请手动选话"};
  if(s.nextUnique!==true && !next)return {text:"下一话待核对，请查看下载目录"};
  if(next && (next.plan.first===0 || next.series.prev!==book.id || next.series.order!==s.order+1))
    return {text:"分话记录已变化，请核对目录"};
  return {text:"第 "+number+" 话"+(next?"缺开头":"未下载"),number,id:s.next};
}

// Only use real issue numbers. A cover, a hole in the original collection,
// and a second copy of the same issue are not three more unread issues.
function localIssueSummary(full,states,view,currentId){
  const key=full[0].series.key;
  let guide=view.choice==="hidden" ? null : view.issueGuides.get(key);
  const slots=new Map(),numbers=new Map();
  for(const book of full){
    const {number,order}=book.series;
    if(guide){
      const synced=view.entry(book)?.series;
      if(synced?.key!==key || synced.order!==order || guide.numbers[order]!==number || slots.has(order))guide=null;
    }
    slots.set(order,book);
  }
  let furthest=null;
  function add(number,order,flag,book){
    if(number==null)return;
    let row=numbers.get(number);
    if(!row){
      row={order,flag:"n",local:false,items:[],copies:0};
      numbers.set(number,row);
    }
    row.copies++;
    if("nrpf".indexOf(flag)>"nrpf".indexOf(row.flag))row.flag=flag;
    if(flag==="p" || flag==="f")furthest=Math.max(furthest ?? number,number);
    if(book){
      row.local=true;
      if(view.visible(book))row.items.push(book);
    }
  }
  function local(book,flag){
    const s=states.get(book.id);
    // A local manual edit takes precedence, even when it clears a mark.
    if(s.state==="finished")return "f";
    if(s.page!=null || book.id===currentId)return "p";
    if(book.shelfDraft)return s.state==="reading"?"r":"n";
    return flag==="n" && s.state==="reading"?"r":flag;
  }
  if(guide)guide.numbers.forEach((number,order)=>{
    const book=slots.get(order),flag=guide.states[order];
    add(number,order,book?local(book,flag):flag,book);
  });
  else for(const b of full)add(b.series.number,b.series.order,local(b,"n"),b);
  const remote=[],missed=new Set(),missedItems=[];
  for(const [number,row] of numbers){
    if(!row.local && !view.choice){
      const item={id:"gap:"+number,remote:true,copies:row.copies,version:guide.version,flag:row.flag,
        series:{number,order:row.order,label:"第 "+number+" 话"}};
      remote.push(item);
      row.items.push(item);
    }
    if(row.items.length && furthest!=null && number<furthest && row.flag==="n"){
      missed.add(number);
      missedItems.push(...row.items);
    }
  }
  return {missed,missedItems,remote,furthest};
}

const offlineSeries=(()=>{
  const dialog=()=>document.getElementById("seriesDialog");
  let posterTask,posterURL,clearGallery;
  function releaseGallery(){
    clearGallery?.();
    clearGallery=null;
  }
  function close() {
    releaseGallery();
    posterTask?.abort();
    if(posterURL)URL.revokeObjectURL(posterURL);
    posterURL=posterTask=null;
    dialog().classList.remove("localDirectory","longDirectory","illustrated","readerSheet","orderEditor","issueBatch");
    dialog().style.removeProperty("translate");
    if (dialog().open) dialog().close();
    dialog().replaceChildren();
  }
  function reset() {
    draftChanges.clear();
    expanded.clear();
    newestFor=null;
    close();
    $("seriesCatalog").disabled=true;
    reader(null);
  }
  function groups(rows) {
    return rows.map(row=>{
      const title=row.folder.split("/").at(-1);
      const key=sha256(row.folder);
      const total=row.chapters.filter(c=>c.number!=null).length;
      const duplicate=new Set(),seen=new Set();
      for(const c of row.chapters){
        if(seen.has(c.number))duplicate.add(c.number);
        seen.add(c.number);
      }
      const distinct=seen.size-Number(seen.has(null));
      const copies=new Map();
      function copyNumber(number){
        if(!duplicate.has(number))return;
        const rank=(copies.get(number)||0)+1;
        copies.set(number,rank);
        return rank;
      }
      const items=row.chapters.map((c,i)=>({
        id:c.book,format:c.format,pages:c.pages,bytes:c.originalBytes,
        series:{title,key,total,distinct,number:c.number,label:c.label,order:i,pages:c.pages,unique:!duplicate.has(c.number),
          copy:copyNumber(c.number),
          nextNumber:row.chapters[i+1]?.number,nextUnique:row.chapters[i+1] && !duplicate.has(row.chapters[i+1].number),
          prev:row.chapters[i-1]?.book,next:row.chapters[i+1]?.book}
      }));
      return {title,folder:row.folder,items,total,distinct};
    });
  }
  // Store membership with each completed download. Losing connection or
  // removing a file on the server never removes the local book or its drafts.
  const signature=s=>s ? JSON.stringify(s,Object.keys(s).sort()) : "";
  async function bind(downloads,byId,active=()=>true) {
    const changed=downloads.filter(b=>byId.has(b.id) &&
      signature(byId.get(b.id))!==signature(b.series));
    if(!changed.length || !active())return;
    const applied=await transaction(["books","assets"],"readwrite",async stores=>{
      const {books}=stores,previous=new Set(),updates=[];
      // Reject a stale directory as a unit. A progress or review write on
      // the same download is independent and must survive this update.
      for(const book of changed){
        const live=await read(books.get([book.owner,book.id]));
        if(!active() || !sameLogin() || book.owner!==owner || !live || live.gen!==book.gen ||
          live.orderStamp!==book.orderStamp || signature(live.series)!==signature(book.series))return;
        const series=byId.get(book.id);
        if(live.series && live.series.key!==series?.key)previous.add(live.series.key);
        updates.push({book,live,series,orderStamp:uid()});
      }
      for(const {live,series,orderStamp} of updates)
        await read(books.put({...live,series,orderStamp}));
      for(const key of previous)await offlineJackets.prune(stores,owner,key);
      return updates;
    });
    if(applied)for(const {book,series,orderStamp} of applied)Object.assign(book,{series,orderStamp});
  }
  // A download may cover just a few slots. Move absolute numbers, rebuild
  // only known neighbours, and never bridge a hidden or undownloaded gap.
  function projectOrder(data,byId,downloads){
    const view=copyGroups.view(data);
    for(const g of view.labels.values())if(g.manual && g.draft && g.roster)
      g.roster={...g.roster,key:sha256("/个人合集 "+g.id+"/"+g.name)};
    // A hidden copy has no public series descriptor in the response. Use
    // only the owner's slot, group and downloaded title in the hidden area;
    // never connect this slot to a visible neighbour.
    if(data.issueRosters)for(const book of downloads){
      if(byId.has(book.id))continue;
      const row=view.entry(book),slot=row?.sequence,group=view.labels.get(slot?.group);
      if(!row?.rosterFile || !group?.roster || !book.navigation?.count){
        if(book.series?.draftSeries)byId.set(book.id,row?.series ?? null);
        continue;
      }
      const {number,total}=slot;
      byId.set(book.id,{...(group.draft || group.converting?{draftSeries:true}:{}),key:group.roster.key,title:group.name,total,distinct:total,number,order:number-1,
        label:"第"+number+"话 · "+book.title,pages:book.navigation.count,unique:true,orderGap:true});
    }
    if(!(view.orders.size || view.rosters.size) || copyGroups.conflict(data))return;
    const rows=new Map(),detached=new Set(),appended=new Set();
    for(const e of view.rosters.values()){
      for(const [id] of e.detach)detached.add(id);
      for(const id of e.append)appended.add(id);
    }
    for(const book of downloads){
      const row=view.entry(book),slot=row?.sequence;
      if(!row)continue;
      if(detached.has(book.id) && !appended.has(book.id)){byId.set(book.id,null);continue;}
      if(row.hidden)continue;
      const roster=slot && view.rosters.get(slot.group);
      const change=roster || (slot && view.orders.get(slot.group));
      const series=byId.get(book.id);
      if(!change || slot.version!==change.version){
        // An appended chapter may have been a neighbour in an automatic series.
        if(series && (appended.has(series.next) || appended.has(series.prev))){
          const rest={...series};
          if(appended.has(rest.prev))delete rest.prev;
          if(appended.has(rest.next)){
            delete rest.next;delete rest.nextUnique;delete rest.nextNumber;rest.orderGap=true;
          }
          byId.set(book.id,rest);
        }
        continue;
      }
      const number=roster?slot.number:copyGroups.shifted(slot.number,change.moves);
      let moved;
      if(roster){
        const group=view.labels.get(slot.group);
        const pages=book.navigation?.count || series?.pages;
        if(!pages || !group?.roster)continue;
        const label=series?.key===group.roster.key?series.label.replace(/^第\d+话/,"第"+number+"话"):
          "第"+number+"话 · "+book.title;
        moved={...(group.draft || group.converting?{draftSeries:true}:{}),key:group.roster.key,title:group.name,total:slot.total,distinct:slot.total,
          number,label,order:number-1,pages,unique:true};
      }else{
        if(!series)continue;
        const label=series.label.replace(/^第\d+话/,"第"+number+"话");
        moved={...series,number,label,order:number-1};
      }
      delete moved.next;delete moved.prev;delete moved.nextUnique;delete moved.nextNumber;
      byId.set(book.id,moved);
      rows.set(slot.group+"/"+number,{id:book.id,moved,slot});
    }
    for(const {moved,slot} of rows.values()){
      const previous=rows.get(slot.group+"/"+(moved.number-1));
      const next=rows.get(slot.group+"/"+(moved.number+1));
      if(previous)moved.prev=previous.id;
      if(next){
        moved.next=next.id;moved.nextUnique=true;moved.nextNumber=moved.number+1;
      }else if(moved.number<slot.total)moved.orderGap=true;
    }
  }
  async function reconcile(books,data,active){
    const byId=new Map();
    for(const row of data.items){
      if(row.kind!=="books" || row.hidden || row.series===undefined)continue;
      // Only an explicit null can detach a confirmed standalone book.
      const s=row.series;
      if(s===null || (typeof s?.title==="string" && typeof s.label==="string" &&
        /^[a-f0-9]{64}$/.test(s.key) && Number.isSafeInteger(s.order) && s.order>=0 &&
        Number.isSafeInteger(s.pages) && s.pages>0))byId.set(row.id,s);
    }
    projectOrder(data,byId,books);
    await bind(books,byId,active);
  }
  async function refresh(books,signal) {
    const account=owner,before=await offlineJackets.snapshot(account);
    const rows=await call("/comic-series?offline=1&gallery=1","GET",undefined,signal);
    if(account!==owner || !sameLogin() || signal?.aborted)return;
    const byId=new Map();
    for (const group of groups(rows)) {
      for (const item of group.items) {
        byId.set(item.id,byId.has(item.id) ? null : item.series);
      }
    }
    // A book in more than one automatic directory keeps its local choice.
    for(const [id,series] of byId)if(!series)byId.delete(id);
    await bind(books,byId,()=>account===owner && !signal?.aborted);
    await offlineJackets.refresh(rows,books,before,signal);
  }
  function frame(title) {
    close();
    stopPreview?.();
    stopPreview=null;
    const heading=node("h2",title);
    heading.id="seriesHeading";
    const exit=button("关闭",close);
    const header=node("div",null,"seriesHead");
    header.append(heading,exit);
    dialog().append(header);
    dialog().onclose=()=>{if (!dialog().open) close();};
  }
  function grid(items,make,initial,decorate) {
    const section=node("div",null,"seriesGrid");
    const ranges=node("div",null,"seriesRanges");
    const tiles=node("div",null,"seriesTiles");
    const covered=items.filter(x=>x.series.number==null);
    const numbered=items.filter(x=>x.series.number!=null);
    const groups=comicIssueRanges(numbered.length ? numbered : covered,b=>b.series.number);
    const go=n=>{
      const entries=groups[n]?.entries ?? [];
      tiles.replaceChildren(...entries.map(make));
      decorate?.(tiles,entries);
      tiles.scrollTop=0;
      for (const [i,t] of [...ranges.children].entries()) t.setAttribute("aria-pressed",String(i===n));
      const tab=ranges.children[n];
      if (tab) ranges.scrollLeft=tab.offsetLeft-(ranges.clientWidth-tab.offsetWidth)/2;
    };
    groups.forEach(({label},n)=>ranges.append(button(label,()=>go(n))));
    ranges.hidden=ranges.childElementCount<2;
    comicRangeLayout(ranges,groups);
    section.append(ranges,tiles);
    if (numbered.length && covered.length) {
      const covers=node("div",null,"seriesCovers");
      covers.append(...covered.map(make));
      section.prepend(covers);
    }
    const showGroup=id=>{
      go(Math.max(0,groups.findIndex(g=>g.entries.some(b=>b.id===id))));
    };
    showGroup(initial);
    requestAnimationFrame(()=>{
      if (!section.isConnected) return;
      const tab=ranges.querySelector('[aria-pressed="true"]');
      if (tab) ranges.scrollLeft=tab.offsetLeft-(ranges.clientWidth-tab.offsetWidth)/2;
      const focus=tiles.querySelector("[data-anchor]") ?? tiles.querySelector("[aria-current]");
      if(focus)tiles.scrollTop=focus.offsetTop-(tiles.clientHeight-focus.offsetHeight)/2;
    });
    return {section,showGroup};
  }
  async function choose(wanted,groupKey,aheadKey,repair,gap) {
    await identify();
    const account=owner;
    const [rows,cached,batch,estimate]=await Promise.all([
      call("/comic-series?offline=1"),list("books",account),seriesQueue.current(account),
      navigator.storage?.estimate?.().catch(()=>null)
    ]);
    if (!sameLogin() || owner!==account) return;
    if (batch) throw Error("还有一组下载，请先在离线书房继续或结束队列。");
    const catalog=groups(rows);
    if (!catalog.length) throw Error("书库没有分话漫画。请先扫描含多话 PDF 或 CBZ 的目录。");
    const all=catalog.flatMap(g=>g.items);
    if (all.some(item=>!item.format)) {
      const books=new Map((await call("/books")).map(b=>[b.id,b]));
      for (const item of all) {
        const book=books.get(item.id);
        if (book) {
          Object.assign(item,{format:book.format,pages:book.pages});
          item.series.pages=book.pages;
        }
      }
    }
    if (!sameLogin() || owner!==account) return;
    const byId=new Map(cached.map(book=>[book.id,book]));
    const select=node("select");
    select.setAttribute("aria-label","选择漫画合集");
    for (const [i,g] of catalog.entries()) {
      const name=catalog.some(other=>other!==g && other.title===g.title) ? g.folder : g.title;
      select.add(new Option(name+" · "+g.distinct+" 话"+(g.total>g.distinct?" · "+g.total+" 份":""),i));
    }
    const matching=catalog.filter(g=>g.items.some(c=>c.id===wanted));
    if(wanted && matching.length>1 && !groupKey)
      throw Error("这话属于多个合集，请从「下载漫画」选择合集。");
    const target=matching.find(g=>!groupKey || g.items[0].series.key===groupKey);
    const groupIndex=catalog.indexOf(target);
    if(gap){
      if(!gap.active())return;
      const version=target && sha256(target.items.map(x=>(x.series.number??"")+":"+x.id+"\n").join(""));
      const matches=target?.items.filter(x=>x.series.number===gap.number);
      // A background sync may replace the cache stamp while this dialog
      // is open. Recheck the actual order and visibility, not the timestamp.
      const view=localGroups.view();
      if(account!==gap.account || view.choice || view.issueGuides.get(groupKey)?.version!==gap.version ||
         byId.get(wanted)?.gen!==gap.gen ||
         version!==gap.version || !matches?.length || matches.some(x=>byId.has(x.id)))
        throw Error("目录或下载已变化，请先同步。");
    }
    if (wanted && groupIndex<0) throw Error("未找到这话所在的合集，请从离线书房重新选择漫画。");
    select.selectedIndex=Math.max(0,groupIndex);
    const body=node("div",null,"seriesBody");
    frame("下载漫画");
    dialog().append(select,body);
    function populate() {
      const group=catalog[select.selectedIndex];
      const available=new Map(group.items.filter(item=>(comicFormat(item.format) || item.format==="pdf") && item.pages>0 &&
        !seriesQueue.complete(byId.get(item.id),item)).map(item=>[item.id,item]));
      const initial=group===target ? wanted : null;
      const selected=new Set();
      // A quick selection from the home screen is only a suggestion. Match
      // the actual files again after identifying the active offline account.
      let suggested=[],changed=false,focus,notice="";
      if(initial && gap){
        const matches=group.items.filter(x=>x.series.number===gap.number);
        focus=matches[0].id;
        if(matches.length>1)notice="第 "+gap.number+" 话有多份，请选一份。";
        else if(available.has(focus)){
          suggested=[{id:focus,number:gap.number}];
          selected.add(focus);
        }else notice="第 "+gap.number+" 话暂时无法下载。";
        gap=null;
      }
      // Re-read the server catalog before offering a single missing issue.
      // A stale shelf must never silently substitute a replacement file.
      if(initial && repair){
        const {end,stop}=repair;
        const matches=group.items.filter(x=>x.id===stop.id);
        const item=matches[0],anchor=group.items.find(x=>x.id===initial);
        const live=byId.get(initial);
        if(account===end.owner && live?.gen===end.gen && matches.length===1 &&
           item.series.unique && item.series.number===stop.number && available.has(stop.id) &&
           anchor.series.number===end.series.number && anchor.series.unique &&
           (item.id===initial || (anchor.series.next===item.id && item.series.prev===initial &&
             stop.number===(anchor.series.number==null?1:anchor.series.number+1)))){
          suggested=[{id:stop.id,number:stop.number}];
          selected.add(stop.id);
        }else changed=true;
        repair=null;
      }
      if(initial && aheadKey && groupKey){
        const entries=group.items.map(item=>({
          id:item.id,number:item.series.number,available:available.has(item.id),
          complete:seriesQueue.complete(byId.get(item.id),item)
        }));
        const {ahead}=comicLocalWindow(entries,initial);
        if(ahead.length && comicWindowKey(account,groupKey,ahead)===aheadKey){
          suggested=ahead;
          for(const item of ahead)selected.add(item.id);
        }else changed=true;
        aheadKey=null;
      }
      const count=node("p");
      count.setAttribute("role","status");
      const toolbar=node("div",null,"seriesHead");
      const toggle=button("整套全选",()=>{
        if (selected.size===available.size) selected.clear();
        else for (const id of available.keys()) selected.add(id);
        update();
      });
      const start=button("下载所选",async()=>{
        if (account!==owner || !sameLogin()) return;
        const items=[...available.values()].filter(x=>selected.has(x.id));
        if (!items.length) return;
        try {
          await bind(cached,new Map(group.items.map(c=>[c.id,c.series])));
          await seriesQueue.start(null,items);
          close();
          await shelf();
        } catch(e) {count.textContent=e.message;}
      });
      start.className="primary";
      const range=button("选本组",()=>{
        for (const tile of body.querySelectorAll(".seriesTiles button:enabled")) selected.add(tile.dataset.id);
        update();
      });
      range.hidden=group.total<=24;
      toolbar.append(toggle,range,start);
      const space=node("small",estimate?.quota ?
        "站点可用约 "+size(Math.max(0,estimate.quota-estimate.usage))+"，实际占用包含图页和阅读组件。" :
        "下载时请保持页面打开，实际占用包含图页和阅读组件。");
      const hint=notice+(changed?"分话或下载状态已变化，请重新选择。":"")+space.textContent;
      function update() {
        let bytes=0,known=true;
        for (const id of selected) {
          const item=available.get(id);
          if (item.bytes==null) known=false;
          else bytes+=item.bytes;
        }
        if(follow)follow.setAttribute("aria-pressed",String(block.every(item=>selected.has(item.id))));
        for (const tile of body.querySelectorAll("[data-id]"))
          tile.setAttribute("aria-pressed",String(selected.has(tile.dataset.id)));
        const quick=suggested.length && suggested.length===selected.size && suggested.every(x=>selected.has(x.id));
        const schedule=quick ? " · 第 "+comicWindowLabel(suggested) : "";
        count.textContent="已选 "+selected.size+" 项"+schedule+(bytes?" · 原件"+(known?"约 ":"至少 ")+size(bytes):"");
        const low=estimate?.quota && bytes>estimate.quota-estimate.usage;
        space.classList.toggle("error",Boolean(low));
        space.textContent=low ? "所选原件大于站点可用空间，建议分组下载。"+hint : hint;
        toggle.textContent=available.size && selected.size===available.size ? "取消全选" : "整套全选";
        toggle.disabled=!available.size;
        range.disabled=!available.size;
        start.disabled=!selected.size;
      }
      // Select a contiguous group of real entries. A missing issue number or
      // duplicate label must never substitute a different file by arithmetic.
      const numbered=group.items.filter(item=>item.series.number!=null);
      const at=Math.max(0,numbered.findIndex(item=>item.id===(focus || initial)));
      const missing=(item,i)=>i>=at && available.has(item.id);
      let from=numbered.findIndex(missing);
      if(from<0)from=numbered.findIndex(item=>available.has(item.id));
      const span=from<0 ? [] : numbered.slice(from,from+10);
      const block=span.filter(item=>available.has(item.id));
      let follow;
      const {section:options,showGroup}=grid(group.items,item=>{
        const tile=button(item.series.label+(item.series.copy?" · "+item.series.copy:""),()=>{
          if (!selected.delete(item.id)) selected.add(item.id);
          update();
        });
        tile.dataset.id=item.id;
        tile.disabled=!available.has(item.id);
        if(item.series.copy){
          const format=item.format==="comic-dir"?"图片":item.format?.toUpperCase();
          tile.append(node("small",(format || "文件")+" · "+item.pages+" 页"));
        }
        tile.setAttribute("aria-pressed",String(selected.has(item.id)));
        if (tile.disabled) tile.append(node("small",byId.has(item.id)?"已下载":"不可用"));
        if (item.id===initial) tile.setAttribute("aria-current","step");
        if (item.id===(suggested[0]?.id || focus)) tile.dataset.anchor="";
        return tile;
      },suggested[0]?.id || focus || initial || span[0]?.id);
      if(block.length){
        const first=block[0].series.number, last=block.at(-1).series.number;
        const label="选第 "+first+(last===first?"":"–"+last)+" 话";
        follow=button(label,()=>{
          const remove=block.every(item=>selected.has(item.id));
          for(const item of block){
            if(remove)selected.delete(item.id);
            else selected.add(item.id);
          }
          showGroup(block[0].id);
          update();
        });
        follow.className="seriesNext";
        follow.title="从未下载的分话起选至多 10 话，跳过已有完整副本";
        let row=options.querySelector(".seriesCovers");
        if(!row){row=node("div",null,"seriesCovers");options.prepend(row);}
        row.prepend(follow);
      }
      body.replaceChildren(options,count,space,toolbar);
      update();
    }
    select.onchange=populate;
    populate();
    dialog().showModal();
    tell();
  }

  const lastVisit=b=>Math.max(b.openedAt || 0,b.pendingOpen || 0,b.shelfState?.lastReadAt || 0);
  function recent(books) {
    return books.reduce((a,b)=>lastVisit(b)>lastVisit(a)?b:a,books.find(b=>b.series.number!=null) || books[0]);
  }
  // A cached mark can be older than the local position. In particular,
  // clearing a manual "finished" mark offline must also clear its effect.
  function progress(book,point,notes){
    const edited=book.shelfDraft;
    const shelf=book.shelfState;
    const mark=edited ? edited.mark : shelf?.mark;
    const page=point?.revision || point?.dirty ? point.page : null;
    const inside=page!=null && includesPage(book.plan,page);
    let effective=shelf?.effective;
    if(edited || point?.dirty){
      effective=shelf?.onShelf && mark!=="reading" && page!=null &&
        page/book.series.pages>=.99 ? "finished" : null;
    }
    const state=comicReadingState({mark,effective},page);
    const conflict=!!(point?.conflict || edited?.conflict || book.reviewState?.conflict || notes?.conflict);
    const pending=!!(conflict || point?.dirty || edited || book.reviewState?.dirty || notes?.pending || book.pendingOpen || localBookmarks.pending(book).length);
    const partial=!comicCopyComplete(book,{format:book.format,pages:book.series.pages});
    const range=partial ? "仅第 "+(book.plan.first+1)+"–"+(book.plan.first+book.plan.count)+" 页" : "";
    return {point,page,inside,state,conflict,pending,partial,range};
  }
  function localStates(items,positions,notes){
    const points=new Map(positions.map(p=>[p.id,p]));
    const changes=new Map();
    for(const n of notes){
      if(!n.conflict && (!n.dirty || n.localOnly))continue;
      changes.set(n.id,{pending:true,conflict:n.conflict || changes.get(n.id)?.conflict});
    }
    return new Map(items.map(b=>[b.id,progress(b,points.get(b.id),changes.get(b.id))]));
  }
  async function poster(book,signal){
    if(book.cover?.blob)return book.cover.blob;
    // An explicit cover may be a tiny PDF or image archive. Never fetch its
    // original over the network or decode an entire issue for a thumbnail.
    if(book.series.number!=null || book.plan.first!==0)return null;
    if(book.pdfSource){
      const {length,chunk}=book.pdfSource;
      if(!(length>0 && length<=4*1024*1024 && chunk>0))return null;
      const data=new Uint8Array(length);
      for(let offset=0;offset<length;offset+=chunk){
        if(signal.aborted)return null;
        const part=await storedPdfChunk(book,offset/chunk);
        if(part.length!==Math.min(chunk,length-offset))return null;
        data.set(part,offset);
      }
      if(sha256(data)!==book.id || signal.aborted)return null;
      return comicPdfCover(data,await pdfEngine(),signal,tabPdfWorker);
    }
    if(!comicFormat(book.format))return null;
    const asset=await one("assets",book.owner,book.id,book.gen,0);
    if(!asset || asset.blob.size>4*1024*1024 || sha256(await asset.blob.arrayBuffer())!==asset.checksum)return null;
    return asset.blob;
  }
  function issueCount(items,series,compact=false){
    const issues=items.filter(b=>b.series.number!=null);
    const count=new Set(issues.map(b=>b.series.number)).size;
    const complete=new Set(issues.filter(b=>comicCopyComplete(b,{format:b.format,pages:b.series.pages}))
      .map(b=>b.series.number)).size;
    const partial=count-complete;
    // Older saved catalogs counted files and may not know the number of
    // distinct issues. Never compare a count of files with a count of numbers.
    const total=series.distinct;
    const title=(partial?"完整 ":"")+complete+(compact || !total || count>total ? "" : " / "+total)+" 话"+
      (partial?" · 另 "+partial+" 话不全":"");
    const versions=issues.length>count ? " · "+issues.length+" 份" : "";
    const cover=items.length>issues.length && !compact ? " · 含封面" : "";
    return title+versions+cover;
  }
  async function show(book,select=openBook,livePage,initialFilter="all",resume=false){
    const account=owner;
    if(!book?.series || account!==book.owner || !sameLogin())return;
    const [books,positions,notes]=await Promise.all(
      ["books","positions","notes"].map(name=>list(name,account)));
    if(!sameLogin() || account!==owner)return;
    const jacket=(await offlineJackets.snapshot(account)).get(book.series.key);
    if(!sameLogin() || account!==owner)return;
    const view=localGroups.view();
    const full=books.filter(b=>b.series?.key===book.series.key && inScope(b,view)).sort((a,b)=>a.series.order-b.series.order);
    const items=full.filter(view.visible);
    const here=items.find(b=>b.id===book.id && b.gen===book.gen);
    if(!here)throw Error("下载已更新，请回到离线书房重新打开。");
    const states=localStates(full,positions,notes);
    const summary=localIssueSummary(full,states,view,livePage!=null?here.id:null);
    const numbered=items.filter(b=>b.series.number!=null);
    const cover=items.find(b=>b.series.number==null);
    const cards=numbered.length ? numbered : items;
    const reader=livePage!=null;
    async function pick(b){
      close();
      if(account!==owner || !sameLogin())return;
      if(!reader || b.id!==here.id)await select(b);
    }
    frame(here.series.title);
    const panel=dialog();
    panel.classList.add("localDirectory");
    panel.classList.toggle("longDirectory",cards.length>comicRangeSize);
    const header=panel.firstElementChild;
    const title=header.firstElementChild;
    const exit=header.lastElementChild;
    const at=states.get(here.id);
    const page=livePage ?? (at.inside ? at.page : null);
    if(reader){
      comicTravel.drawer(panel,header,title,{
        label:here.series.label,page,pages:here.series.pages,count:"本机 "+issueCount(items,here.series,true),
        exit,cover:cover && (()=>run(()=>pick(cover))),close
      });
    }else{
      const art=offlineJackets.choose(items,localGroups.enabled() && !items.some(b=>b.id===jacket?.source)?null:jacket);
      const thumb=cover ? button("",()=>pick(cover)) : node("div");
      if(cover)thumb.setAttribute("aria-label","查看封面");
      else thumb.setAttribute("aria-hidden","true");
      thumb.className="localJacket jacket";
      if(art.custom && cover)thumb.title="查看原封面";
      drawBookplate(thumb,art.id,here.series.title);
      const ctrl=posterTask=new AbortController();
      Promise.resolve(art.blob || (art.book && poster(art.book,ctrl.signal))).then(blob=>{
        if(!blob || ctrl.signal.aborted || owner!==account || !sameLogin())return;
        const photo=new Image();
        photo.alt="";
        photo.onerror=()=>photo.remove();
        photo.src=posterURL=URL.createObjectURL(blob);
        thumb.append(photo);
      }).catch(()=>{}); // A missing optional cover must not block reading.
      const info=node("div",null,"localIssueInfo");
      const pageLabel=page==null ? "" : " · 第 "+(page+1)+" / "+here.series.pages+" 页";
      const overview=node("p","本机 "+issueCount(items,here.series));
      if(art.custom && art.blob)overview.append(node("span","我的封面","jacketMark"));
      const main=button(page==null?"开始阅读":"继续阅读",()=>pick(here));
      main.className="primary";
      const tools=node("div",null,"directoryStart");
      tools.append(main);
      if(stripSource.supports(here)){
        const scroll=at.inside && at.point.imageY!=null;
        tools.append(button(scroll?"切到单页":"切到连读",async()=>{
          close();
          if(account===owner && sameLogin()){
            if(scroll)await openBook(here,null,true);
            else await strip(here);
          }
        }));
      }
      info.append(title,overview,node("strong",here.series.label+pageLabel),tools);
      header.replaceChildren(thumb,info,exit);
    }
    if(stripSource.supports(here)){
      const reach=node("div",localExtent(items,here).text,"localReach");
      if(reader)header.firstElementChild.append(reach);
      else header.querySelector(".directoryStart").before(reach);
    }
    const bar=node("div",null,"directoryNav");
    const caption=node("h3","离线选话");
    const locate=button(reader?"定位本话":at.page==null?"定位首话":"定位上次",()=>locateIssue(here));
    const order=button("正序 ↑",()=>{
      reverse=!reverse;
      order.textContent=reverse?"倒序 ↓":"正序 ↑";
      draw();
    });
    order.setAttribute("aria-label","切换正序和倒序");
    const artKey="reader.offline.issueArt."+account;
    let illustrated=wantsArt(account);
    const preview=button("预览",()=>{
      const grid=body.querySelector(".seriesTiles");
      if(!grid)return;
      const rect=grid.getBoundingClientRect();
      const visible=[...grid.children].filter(tile=>{
        const r=tile.getBoundingClientRect();
        return r.top<rect.bottom && r.bottom>rect.top;
      });
      const anchor=visible.find(tile=>tile.hasAttribute("data-anchor")) ??
        visible.find(tile=>tile.hasAttribute("aria-current")) ??
        visible[Math.floor(visible.length/2)] ?? grid.firstElementChild;
      const target=cards.find(b=>String(b.series.order)===anchor?.dataset.order);
      illustrated=!illustrated;
      try{localStorage.setItem(artKey,illustrated?"on":"off");}catch{}
      draw(target);
    });
    preview.className="directoryPreview";
    preview.setAttribute("aria-label","分话预览");
    async function openBatch(){
      const missing=filter==="missed"?summary.missedItems.filter(b=>b.remote):summary.remote;
      if(!missing.length || reader || !sameLogin() || owner!==account)return;
      const key=here.series.key;
      const draft=await seriesQueue.selectDraft(account,key,filter);
      if(!sameLogin() || owner!==account || !panel.open || !bar.isConnected)return;
      frame("补下载");
      issueBatch({panel,here,guide:view.issueGuides.get(key),items:missing,missed:filter==="missed",
        grid,back:()=>show(here,select,null,filter),close,draft,changedDraft});
    }
    const batch=button("批量补",openBatch);
    batch.className="issueBatchOpen";
    batch.setAttribute("aria-label","批量补下载");
    bar.append(caption,locate,preview,batch,order);
    let reverse=false,filter=initialFilter==="missed" && summary.missed.size?"missed":
      initialFilter==="missing" && summary.remote.length?"missing":"all";
    const filters=node("div",null,"directoryFilters");
    filters.setAttribute("role","group");
    filters.setAttribute("aria-label","按阅读、下载和同步状态筛选");
    const tabs=[["all",summary.remote.length?"本机":"全部"],["new","未读"],["reading","在读"],["finished","已读"],["pending","待同步"]];
    if(summary.remote.length)tabs.splice(1,0,["missing","未下载"]);
    if(summary.missed.size)tabs.splice(1,0,["missed","漏读"]);
    const filtered=key=>key==="missed"?summary.missedItems.slice():key==="missing"?summary.remote.slice():
      cards.filter(b=>key==="all" || (key==="pending"?states.get(b.id).pending:states.get(b.id).state===key));
    for(const [key,text] of tabs){
      const count=key==="missed"?summary.missed.size:filtered(key).length;
      const btn=button(text,()=>{filter=key;draw();});
      btn.append(node("small",count));
      btn.dataset.state=key;
      btn.setAttribute("aria-label",text+" "+count+" 话");
      filters.append(btn);
    }
    const body=node("div",null,"localIssues");
    const find=node("form",null,"directoryFind");
    const input=node("input");
    input.placeholder="输入话数";
    input.setAttribute("aria-label",input.placeholder);
    input.type="text";
    input.inputMode="numeric";
    input.autocomplete="off";
    input.maxLength=16;
    const submit=node("button","查找");
    submit.type="submit";
    const hint=node("span");
    hint.setAttribute("role","status");
    const jumpNow=node("button","打开","jumpNow");
    jumpNow.type="submit";
    find.append(input,submit);
    if(reader)find.append(jumpNow);
    find.append(hint);
    function locateIssue(item){
      input.value="";
      filter="all";
      draw(item,true);
    }
    find.onsubmit=event=>{
      event.preventDefault();
      const number=comicIssueNumber(input.value);
      if(number==null){hint.textContent="请输入话数";return;}
      const found=numbered.filter(b=>b.series.number===number);
      if(!found.length){
        const remote=summary.remote.find(b=>b.series.number===number);
        if(remote){
          filter="missing";draw(remote,true);
          hint.textContent="第 "+number+" 话未下载"+(reader?"，回书房补下载":"，点话号补下载");
        }
        else hint.textContent="本机没有第 "+number+" 话";
        return;
      }
      if(reader && event.submitter===jumpNow && found.length===1)return run(()=>pick(found[0]));
      locateIssue(found[0]);
      if(found.length>1)hint.textContent="本机有 "+found.length+" 份，请选择文件。";
    };
    input.oninput=()=>{hint.textContent="";};
    function remoteTile(b){
      const status=b.flag==="f"?"已读":b.flag==="n"?"未读":"在读";
      const entry=button(b.series.label,async()=>{
        if(reader){hint.textContent="回离线书房补下载";return;}
        if(!navigator.onLine){hint.textContent="联网后再补下载";return;}
        hint.textContent="正在核对目录…";
        try{
          await choose(here.id,here.series.key,null,null,{
            account,gen:here.gen,number:b.series.number,version:b.version,
            active:()=>panel.open && entry.isConnected
          });
        }catch(e){
          hint.textContent=temporaryConnectionError(e)?"联网后再补下载":e.message;
        }
      });
      entry.dataset.number=b.series.number;
      entry.dataset.order=b.series.order;
      entry.dataset.remote="";
      const label=filter==="missed"?"未下载":status+(b.copies>1?" · 多份":"");
      entry.append(node("small",label));
      entry.setAttribute("aria-label",b.series.label+" · "+status+" · 未下载"+(reader?"":" · 联网补下载"));
      return entry;
    }
    function tile(b){
      if(b.remote)return remoteTile(b);
      const s=states.get(b.id);
      const label=b.series.label+(b.series.copy ? " · "+b.series.copy : "");
      const entry=button(label,()=>pick(b));
      entry.dataset.number=b.series.number ?? "";
      entry.dataset.order=b.series.order;
      entry.dataset.state=s.state;
      if(b.id===here.id)entry.setAttribute("aria-current","step");
      if(s.pending)entry.dataset.sync=s.conflict?"conflict":"pending";
      const status=s.conflict ? "待核对" : s.state==="finished" ? "已读" :
        s.inside ? "第 "+(s.page+1)+" 页" : s.state==="reading" ? "在读" : "";
      if(status || filter==="missed")entry.append(node("small",status || (s.partial?"部分下载":"已下载")));
      if(s.range)entry.append(node("small",s.range));
      if(s.page!=null && !s.inside)entry.title="上次位置不在下载范围内";
      return entry;
    }
    function draw(target,focus=false){
      releaseGallery();
      const active=filtered(filter),hasRemote=active.some(b=>b.remote);
      const showArt=illustrated && !hasRemote;
      panel.classList.toggle("illustrated",showArt);
      preview.setAttribute("aria-pressed",String(showArt));
      for(const btn of filters.children)btn.setAttribute("aria-pressed",String(btn.dataset.state===filter));
      requestAnimationFrame(()=>{
        const tab=filters.querySelector('[aria-pressed="true"]');
        if(tab && filters.isConnected)tab.scrollIntoView({block:"nearest",inline:"nearest"});
      });
      batch.hidden=reader || !hasRemote;
      preview.hidden=!batch.hidden;
      preview.disabled=!active.length || hasRemote;
      if(reverse)active.reverse();
      hint.textContent=hasRemote?(reader?"回离线书房补下载":"上次同步 · 点话号补下载"):
        filter==="missed"?"第 "+summary.furthest+" 话之前":"";
      if(!active.length){
        const empty=node("div",null,"directoryEmpty");
        empty.append(node("p",filter==="pending"?"这些分话已同步。":"没有符合条件的本机分话。"),
          button("显示全部",()=>locateIssue(here)));
        body.replaceChildren(empty);
        return;
      }
      const {section}=grid(active,tile,target?.id,(tiles,entries)=>{
        releaseGallery();
        const anchor=entries.findIndex(b=>b.id===target?.id);
        const selected=tiles.children[anchor];
        let resize;
        const watching=new AbortController();
        if(selected){
          selected.dataset.anchor="";
          resize=new ResizeObserver(()=>{
            if(tiles.contains(selected))
              tiles.scrollTop=selected.offsetTop-(tiles.clientHeight-selected.offsetHeight)/2;
          });
          resize.observe(tiles);
          // Do not pull the grid back to the checkpoint after a manual scroll.
          for(const type of ["pointerdown","wheel","keydown"])
            tiles.addEventListener(type,()=>{
              watching.abort();
              resize.disconnect();
              delete selected.dataset.anchor;
            },{signal:watching.signal});
        }
        const dispose=showArt && offlineIssueGallery(tiles,entries);
        clearGallery=()=>{
          watching.abort();
          resize?.disconnect();
          if(dispose)dispose();
        };
      });
      body.replaceChildren(section);
      if(focus)requestAnimationFrame(()=>{
        if(!section.isConnected)return;
        const el=target===cover ? header.querySelector("[aria-label=查看封面]") : section.querySelector('[data-order="'+target.series.order+'"]');
        if(el){
          el.focus({preventScroll:true});
          el.scrollIntoView({block:"nearest",inline:"nearest"});
        }
      });
    }
    panel.append(bar,filters,body,find);
    draw(filter==="all"?here:null);
    panel.showModal();
    panel.scrollTop=0;
    if(resume && filter===initialFilter)await openBatch();
  }
  function stripPart(b){
    return {...b,firstPage:b.plan.first,pages:b.plan.first+b.plan.count};
  }
  function localExtent(items,book){
    let i=items.indexOf(book);
    while(i+1<items.length && stripSource.supports(items[i+1]) && localComicLink(items[i],items[i+1]))i++;
    const end=items[i],last=end.plan.first+end.plan.count;
    const stop=localComicEnd(end,items[i+1]);
    const reach=end.id!==book.id ? "可连读至"+end.series.label :
      last<end.series.pages ? "" : "本机可读到"+end.series.label;
    const text=reach && !end.series.orderGap && !end.series.next && last===end.series.pages ? reach :
      [reach,stop.text].filter(Boolean).join(" · ");
    return {text,end,stop};
  }
  function extentRow(items,book){
    const {text,end,stop}=localExtent(items,book);
    const row=node("div",null,"seriesExtent");
    row.append(node("span",text));
    if(stop.number!=null && stop.id){
      const fill=button("补第 "+stop.number+" 话",async()=>{
        if(owner!==book.owner || !sameLogin())return;
        try{
          await choose(end.id,end.series.key,null,{end,stop});
        }catch(e){
          if(!temporaryConnectionError(e))throw e;
          tell("连接家庭库后，可补第 "+stop.number+" 话。已下载的内容可继续阅读。",true);
        }
      });
      fill.className="fillIssue";
      fill.setAttribute("aria-haspopup","dialog");
      row.append(fill);
    }
    return row;
  }
  // Only finished downloads are indexed here. Missing pages and conflicting
  // points have distinct actions: neither may jump to the first cached page.
  const expanded=new Map();
  async function follow(book,state){
    if(owner!==book.owner || !sameLogin())return;
    const [live,point]=await Promise.all(["books","positions"].map(name=>one(name,book.owner,book.id)));
    if(owner!==book.owner || !sameLogin())return;
    if(live?.gen!==book.gen || !point || !samePos(point,state.point) ||
        Boolean(point.conflict)!==Boolean(state.point.conflict)){
      await renderShelf();
      return tell("下载或位置已更新，请重新选择分话。",true);
    }
    if(state.conflict)return showConflicts(live);
    if(!includesPage(live.plan,point.page)){
      try{return await bookPicker.choose(live.id);}
      catch(error){
        if(!temporaryConnectionError(error))throw error;
        return tell("原页未下载。连接家庭库后可更改下载范围。",true);
      }
    }
    return openBook(live);
  }
  function issueHistory(items,current,states){
    // Surface the issue flagged in the summary even when its visit is very old.
    const priority=b=>{
      const s=states.get(b.id);
      return s.conflict?2:s.inside?0:1;
    };
    const rows=items.filter(b=>{
      const s=states.get(b.id);
      return b.series.number!=null && s.page!=null && (b!==current || !s.inside || s.conflict);
    }).sort((a,b)=>priority(b)-priority(a) || lastVisit(b)-lastVisit(a));
    const key=current.series.key;
    if(!rows.length){expanded.delete(key);return null;}
    const box=node("section",null,"localTrail");
    const toggle=node("button",null,"trailToggle");
    const list=node("div",null,"trailRows");
    list.id="trail-"+key;
    toggle.setAttribute("aria-controls",list.id);
    const issue=rows[0];
    const missing=rows.filter(b=>!states.get(b.id).inside).length;
    const conflicts=rows.filter(b=>states.get(b.id).conflict).length;
    const first="第 "+issue.series.number+" 话";
    const hint=conflicts ? (conflicts===1?first:conflicts+" 条")+"待核对" :
      missing ? (missing===1?first+"缺页":missing+" 处未下载") : issue.series.label;
    toggle.append(node("strong","分话记录"),node("span",rows.length+" 条"),node("small",hint));
    if(conflicts || missing)toggle.classList.add("attention");
    const more=node("button",null,"trailMore");
    let end=0;
    function add(limit,focus=false){
      let first;
      for(;end<Math.min(rows.length,limit);end++){
        const book=rows[end],s=states.get(book.id),c=book.series;
        const extra=book.title && book.title!==c.label?" · "+book.title:"";
        const title=c.unique===false ? c.label+" · "+(c.copy??c.order+1)+extra : c.label;
        const inside=s.point.imageY==null ? "" : " · 图内 "+Math.floor(s.point.imageY/100)+"%";
        const at="第 "+(s.page+1)+" / "+c.pages+" 页"+inside;
        const action=s.conflict?"核对":!s.inside?"调整下载范围":"续读";
        const entry=button("",()=>follow(book,s));
        entry.className="trailEntry";
        entry.dataset.number=c.number;
        entry.dataset.sync=s.conflict?"conflict":s.pending?"pending":"";
        const meta=[s.conflict?"待核对":s.pending?"待同步":"",s.inside?s.range:"原页未下载",
          s.point.kept?"另有本机保留位置":""].filter(Boolean).join(" · ");
        entry.append(node("strong",title),node("span",at),node("b",action));
        if(meta)entry.append(node("small",meta));
        if(s.conflict || !s.inside)entry.classList.add("attention");
        list.append(entry);
        first??=entry;
      }
      more.hidden=end===rows.length;
      more.textContent=more.hidden?"":"再显示 "+Math.min(12,rows.length-end)+" 条";
      list.append(more);
      expanded.set(key,end);
      if(focus)first?.focus();
    }
    function reveal(open){
      list.hidden=!open;
      toggle.setAttribute("aria-expanded",String(open));
      if(open)add(Math.max(12,end,expanded.get(key)||0));
      else expanded.delete(key);
    }
    toggle.onclick=()=>reveal(list.hidden);
    more.onclick=()=>add(end+12,true);
    box.append(toggle,list);
    reveal(expanded.has(key));
    return box;
  }
  const quick=document.getElementById("quickIssues");
  let stopPreview,restorePreview,newestFor;
  function clearQuick(){
    stopPreview?.();
    stopPreview=restorePreview=null;
    quick.replaceChildren();
    quick.hidden=true;
  }
  function wantsArt(account){
    const id=account.split("/").at(-1);
    try{
      const saved=localStorage.getItem("reader.offline.issueArt."+account) ??
        localStorage.getItem("reader.directory.issueArt."+id) ?? localStorage.getItem("reader.home.issueArt."+id);
      if(saved!=null)return saved==="on";
    }catch{}
    return true;
  }
  // Only actual local issues. Never invent the next number across a gap,
  // or merge distinct copies of the same issue.
  function nearby(books,positions,notes){
    clearQuick();
    if(!books)return;
    const account=owner;
    const rows=books.filter(b=>b.series.number!=null).sort((a,b)=>a.series.order-b.series.order);
    if(rows.length<2)return;
    const current=recent(rows);
    const start=Math.max(0,Math.min(rows.length-5,rows.indexOf(current)-2));
    const around=rows.slice(start,start+5);
    const latest=[...rows].sort((a,b)=>(b.downloaded||0)-(a.downloaded||0) || a.series.order-b.series.order).slice(0,5);
    // Android notifies the audio bridge on window focus after a native
    // selection. A refreshed shelf must retain this member's current order.
    const scope=account+"/"+current.series.key;
    let visible=newestFor===scope ? latest : around;
    const tiles=node("div",null,"quickTiles");
    const heading=node("div",null,"quickHeading");
    const count=new Set(rows.map(b=>b.series.number)).size;
    const all=button("全部 "+count+" 话"+(count<rows.length?" · "+rows.length+" 份":""),()=>show(current));
    all.setAttribute("aria-haspopup","dialog");
    const order=node("select",null,"quickOrder");
    order.setAttribute("aria-label","本机选话排序");
    order.add(new Option("阅读附近","reading"));
    order.add(new Option("最近下载","newest"));
    order.value=newestFor===scope?"newest":"reading";
    order.onchange=()=>{
      if(account!==owner || !sameLogin())return;
      newestFor=order.value==="newest"?scope:null;
      visible=newestFor===scope?latest:around;
      draw();
    };
    heading.append(node("h2","本机选话"),order,all);
    quick.append(heading,tiles);
    quick.hidden=false;
    function draw(){
      stopPreview?.();
      stopPreview=null;
      tiles.replaceChildren();
      const states=localStates(visible,positions,notes);
      for(const item of visible){
        const {number,copy,label}=item.series;
        const st=states.get(item.id);
        const name="第 "+number+" 话"+(copy?" · "+copy:"");
        const state=st.conflict?"待核对":st.partial?"部分下载":st.state==="finished"?"已读":
          st.inside?"第 "+(st.page+1)+" 页":st.state==="reading"?"在读":"未读";
        const tile=button("",async()=>{
          if(owner===account && sameLogin())await openBook(item);
        });
        tile.setAttribute("aria-label","打开"+label+(copy?" 第 "+copy+" 份":"")+"，"+state);
        tile.dataset.number=number;
        tile.title=label+(st.range?" · "+st.range:"");
        if(item===current)tile.setAttribute("aria-current","step");
        if(st.conflict)tile.classList.add("needsCheck");
        const fallback=node("span",null,"quickFallback jacket");
        fallback.setAttribute("aria-hidden","true");
        drawBookplate(fallback,item.id,"");
        tile.append(fallback,node("b",name),node("small",state));
        tiles.append(tile);
      }
      restorePreview();
    }
    restorePreview=()=>{
      stopPreview?.();
      stopPreview=null;
      for(const slot of tiles.querySelectorAll(".localIssueArt"))slot.remove();
      const active=wantsArt(account);
      tiles.classList.toggle("numbersOnly",!active);
      if(active && !dialog().open && account===owner && sameLogin() && viewName==="shelf")
        stopPreview=offlineIssueGallery(tiles,visible);
    };
    draw();
  }
  dialog().addEventListener("close",()=>{if(!dialog().open)restorePreview?.();});

  function arrange(view,group,items,current){
    const account=owner,expected=view.stamp;
    const earlier=view.orders.get(group.id)?.moves || [];
    const slot=b=>view.entry(b).sequence;
    const total=slot(current).total;
    frame("调整话序");
    const panel=dialog();
    panel.classList.add("orderEditor");
    const heading=node("div",null,"orderSeries");
    heading.append(node("strong",group.name),node("small","整套 "+total+" 话 · 本页可选 "+items.length+" 话"));
    const field=node("select");
    field.setAttribute("aria-label","选择要移动的分话");
    for(const item of items)field.add(new Option(item.series.label,item.id));
    field.value=current.id;
    const stepper=node("div",null,"orderNumber");
    const target=node("input");
    target.type="number";target.inputMode="numeric";target.min=1;target.max=total;
    target.setAttribute("aria-label","目标话号");
    const before=button("前移",()=>step(-1)),after=button("后移",()=>step(1));
    stepper.append(before,node("span","第"),target,node("span","话"),after);
    const preview=node("div",null,"orderPreview");
    preview.setAttribute("role","status");
    const warning=node("p","按整套话号移动，范围内未下载和隐藏的分话也会顺移。进度保留在原文件上。");
    const controls=node("div",null,"orderControls");
    const undo=button("撤销上次",()=>finish(earlier.slice(0,-1),"已撤销上次调序。"));
    const restore=button("恢复原序",()=>{
      if(confirm("放弃这套漫画尚未同步的全部调序？"))return finish([],"已恢复同步前的话序。");
    });
    const save=button("保存话序",()=>{
      if(!valid())return;
      const to=target.valueAsNumber;
      return finish([...earlier,[selected.id,selected.series.number,to]],"已移到第 "+to+" 话。");
    });
    save.className="primary";
    undo.hidden=!earlier.length;restore.hidden=earlier.length<2;
    let selected;
    const valid=()=>Number.isSafeInteger(target.valueAsNumber) && target.validity.valid &&
      target.valueAsNumber!==selected.series.number;
    function step(amount){
      target.value=Math.max(1,Math.min(total,(target.valueAsNumber || selected.series.number)+amount));
      draw();
    }
    function draw(){
      const from=selected.series.number,to=target.valueAsNumber;
      before.disabled=to<=1;after.disabled=to>=total;save.disabled=!valid();
      preview.replaceChildren();
      if(save.disabled){
        preview.append(node("strong","当前第 "+from+" 话"),
          node("p",from===to?"输入 1 到 "+total+" 之间的新话号，或点前移、后移。":"请输入 1 到 "+total+" 之间的整数。"));
        return;
      }
      const first=to<from?to:from+1,last=to<from?from-1:to;
      const range=first===last?"第 "+first+" 话":"第 "+first+" 至 "+last+" 话";
      preview.append(node("strong","第 "+from+" 话 → 第 "+to+" 话"),
        node("p",range+(first===last?"":"各")+(to<from?"后移一位。":"前移一位。")));
      const at=items.find(b=>b.series.number===to);
      preview.append(node("small",at?"目标位置原为「"+at.title+"」":"目标位置不在当前可选列表中。"));
    }
    function choose(){
      selected=items[field.selectedIndex];
      target.value=selected.series.number;
      draw();
    }
    async function finish(moves,message){
      if(owner!==account || !sameLogin() || !panel.open)return;
      try{
        await copyGroups.order(account,expected,group.id,moves);
      }catch(e){
        preview.replaceChildren(node("strong",e.message));
        return;
      }
      close();
      if(!sameLogin() || owner!==account)return;
      localGroups.defer();
      await renderShelf();
      if(!sameLogin() || owner!==account)return;
      const pending=localGroups.view().orders.has(group.id);
      tell(message+(pending?"已保存在本机，联网后同步。":""));
      if(copyVisibility.pending())reconnect.request(navigator.onLine);
    }
    field.onchange=choose;target.oninput=draw;
    target.onfocus=()=>target.select();
    target.onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();target.blur();}};
    controls.append(restore,undo,save);
    panel.append(heading,field,stepper,preview,warning,controls);
    choose();
    panel.showModal();
  }
  function orderControl(items,book,controls,box){
    const view=localGroups.view(),slot=view.entry(book)?.sequence;
    const group=view.labels.get(slot?.group);
    if(!group?.manual || view.choice==="hidden")return;
    if(group.converting){
      box.append(node("p","合集转换待同步 · 可在整理分组撤销","orderPending"));
      return;
    }
    if(view.rosters.has(group.id)){
      const action=group.draft?"新建合集":view.rosters.get(group.id).transfer?"跨合集移动":"分话增删";
      box.append(node("p",action+(view.orderable?"待同步 · 可在整理分组撤销":"待同步或核对"),"orderPending"));
      return;
    }
    if(slot.total<2)return;
    if(view.orders.has(group.id)){
      const text=view.orderable?"话序已保存在本机 · 可撤销":"话序待同步或核对";
      box.append(node("p",text,"orderPending"));
    }
    if(!view.orderable)return;
    const eligible=items.filter(b=>{
      const entry=view.entry(b);
      return entry?.sequence?.group===group.id && entry.sequence.version===slot.version && !entry.hidden;
    });
    if(!eligible.includes(book))return;
    const edit=button("调整话序",()=>arrange(view,group,eligible,book));
    edit.className="editIssueOrder";edit.setAttribute("aria-haspopup","dialog");
    controls.push(edit);
  }
  // Read copies in other folders count, but never show files outside
  // the active filter. Hidden downloads have their own isolated scope.
  const inScope=(b,view)=>view.choice==="hidden"?view.visible(b):!view.entry(b)?.hidden;
  const draftChanges=new Map();
  function changedDraft(key,scope,saved){
    draftChanges.set(key+"/"+scope,saved);
    for(const el of document.querySelectorAll("#books .resumeIssueBatch")){
      if(el.dataset.series===key && el.dataset.scope===scope)el.hidden=!saved;
    }
  }
  function shelfBuilder(books,positions,notes,drafts) {
    draftChanges.clear();
    const view=localGroups.view();
    const states=localStates(books.filter(b=>b.series),positions,notes);
    const rows=new Map();
    for (const b of books) {
      if (!b.series || !inScope(b,view)) continue;
      if (!rows.has(b.series.key)) rows.set(b.series.key,[]);
      rows.get(b.series.key).push(b);
    }
    return key=>{
      const full=rows.get(key);
      full.sort((a,b)=>a.series.order-b.series.order);
      const items=full.filter(view.visible);
      const book=recent(items);
      const conflict=items.some(b=>states.get(b.id).conflict);
      const box=card(book.series.title);
      box.classList.add("seriesCard");
      const info=node("p","已下载 "+issueCount(items,book.series));
      const {missed,remote}=localIssueSummary(full,states,view);
      if(missed.size){
        const find=button("漏读 "+missed.size+" 话",()=>show(book,openBook,null,"missed"));
        find.className="localMissed";
        find.setAttribute("aria-haspopup","dialog");
        info.append(" ",find);
      }
      if(remote.length){
        for(const scope of ["missed","missing"]){
          const eligible=scope==="missed"?remote.filter(b=>missed.has(b.series.number)):remote;
          if(!eligible.length)continue;
          const key=book.series.key,draft=drafts?.get(key+"/"+scope);
          const resume=button(scope==="missed"?"续选漏读":"续选未下载",
            ()=>show(book,openBook,null,scope,true));
          resume.dataset.series=key;
          resume.dataset.scope=scope;
          resume.className="resumeIssueBatch";
          resume.setAttribute("aria-haspopup","dialog");
          resume.hidden=!(draftChanges.get(key+"/"+scope) ??
            (draft && issueSelection(view.issueGuides.get(key),eligible,draft).selected.size));
          info.append(resume);
        }
      }
      box.append(info);
      const {point:pos,inside,page}=states.get(book.id);
      if (inside && (pos.dirty || pos.revision)) {
        const sub=pos.imageY==null ? "" : " · 图内 "+Math.floor(pos.imageY/100)+"%";
        box.append(node("div",book.series.label+" · 第 "+(pos.page+1)+" / "+book.series.pages+" 页"+sub,"seriesPoint"));
        const track=node("progress");
        track.max=book.series.pages;
        track.value=pos.page+(pos.imageY ?? 0)/10000;
        track.setAttribute("aria-label","本话进度");
        box.append(track);
      }
      const outside=page!=null && !inside;
      if(outside)box.append(node("div",book.series.label+" · 第 "+(page+1)+" 页未下载","seriesPoint outsideRange"));
      if(stripSource.supports(book))box.append(extentRow(items,book));
      const read=button((outside?"试读 · ":"阅读 · ")+book.series.label,()=>openBook(book));
      read.className="primary";
      const directory=button("离线选话",()=>show(book));
      directory.className="localDirectoryOpen";
      directory.setAttribute("aria-haspopup","dialog");
      const controls=[read,directory];
      if (stripSource.supports(book)) controls.splice(1,0,inside && pos.imageY!=null ?
        button("单页阅读",()=>openBook(book,null,true)) : button("连续阅读",()=>strip(book)));
      orderControl(items,book,controls,box);
      actions(box,...controls);
      const history=issueHistory(items,book,states);
      if(history)box.append(history);
      const details=node("details");
      const summary=node("summary","管理");
      summary.setAttribute("aria-label","逐话管理 · "+book.series.title);
      details.append(summary);
      details.append(button("补充下载",()=>choose(book.id,book.series?.key)));
      details.open=conflict;
      box.append(details);
      return {box,states};
    };
  }
  let neighbours;
  async function reader(book) {
    neighbours=null;
    const series=!!book?.series;
    $("reader").classList.toggle("seriesReader",series);
    $("seriesChapters").textContent="离线选话";
    $("seriesChapters").hidden=!series;
    $("seriesTools").hidden=!series && !comicFormat(book?.format);
    $("back").textContent=series ? "← 书房" : "← 离线书房";
    $("seriesTools").setAttribute("aria-expanded","false");
    $("seriesTools").onclick=()=>{
      const control=$("seriesTools");
      control.setAttribute("aria-expanded",String(control.getAttribute("aria-expanded")!=="true"));
      if($("comicOptions"))$("comicOptions").scrollTop=0;
    };
    if(!series || book.plan.first!==0 || book.plan.count!==book.series.pages)return;
    const links=neighbours=new Map();
    await Promise.all([-1,1].map(async step=>{
      const key=step>0 ? book.series.next : book.series.prev;
      if(!key)return;
      const other=await one("books",book.owner,key);
      if(other && localGroups.visible(other) && (step>0 ? localComicLink(book,other) : localComicLink(other,book)) &&
         other.plan.first===0 && other.plan.count===other.series.pages)
        links.set(step,other);
    }));
  }
  function position(book,page) {
    comicTravel.moved(book,page);
    comicPage.position({
      book,page,first:book.plan.first,last:book.plan.first+book.plan.count-1,
      go:n=>run(()=>turnPage(n)),
      adjacent:readingList.adjacent() || book.series && (step=>{
        const other=neighbours?.get(step);
        if (!other) return;
        return {label:other.series.label,select:()=>run(async()=>{
          const copy=await one("books",book.owner,other.id);
          if (!sameLogin() || book.owner!==owner || book!==current)return;
          if (!copy || copy.gen!==other.gen || !(step>0 ? localComicLink(book,copy) : localComicLink(copy,book)))
            throw Error("此话的下载已变化，请返回书房重新打开。");
          await openBook(copy,null,true);
        })};
      })
    });
  }
  function turnControls(book,index) {
    const first=index===0, last=index===book.plan.count-1;
    if(readingList.controls(first,last))return;
    const full=book.series && book.plan.first===0 && book.plan.count===book.series.pages;
    const prev=first && full && book.series.prev;
    const next=last && full && book.series.next;
    $("prev").disabled=first && !prev;
    $("next").disabled=last && !next;
    $("prev").textContent=prev ? (neighbours?.has(-1)?"上一话":"选话") : "上一页";
    $("next").textContent=next ? (neighbours?.has(1)?"下一话":"选话") : "下一页";
  }
  async function cross(book,step) {
    const id=step>0 ? book.series?.next : book.series?.prev;
    if (!id || $(step>0?"next":"prev").disabled) return;
    const expected=neighbours?.get(step);
    const other=expected && await one("books",book.owner,id);
    if(book!==current || !sameLogin() || owner!==book.owner)return;
    if(!other || other.gen!==expected.gen || other.plan.first!==0 || other.plan.count!==other.series?.pages ||
       !(step>0 ? localComicLink(book,other) : localComicLink(other,book)))
      return show(book,openBook,activePage.number);
    await openBook(other,step);
  }
  async function strip(book,start) {
    const account=owner;
    if (book.owner!==account || !sameLogin()) return;
    const rows=book.series ? (await list("books",account))
      .filter(b=>localGroups.visible(b) && b.series?.key===book.series.key && stripSource.supports(b))
      .sort((a,b)=>a.series.order-b.series.order) : [book];
    if (account!==owner || !sameLogin()) return;
    const chapters=rows.map((b,i)=>({
      label:b.series?.label ?? b.title,number:b.series?.number,
      book:{...stripPart(b),localEnd:localComicEnd(b,rows[i+1])}
    }));
    const index=rows.findIndex(b=>b.id===book.id && b.gen===book.gen);
    if (index<0) throw Error("下载已更新，请返回书房重新打开。");
    const group=book.series ? {folder:book.series.title,chapters} : null;
    await comicStrip.open(chapters[index].book,group ? {group,index} : null,null,start);
  }
  document.getElementById("seriesCatalog").onclick=()=>run(()=>choose());
  document.getElementById("seriesChapters").onclick=()=>run(()=>readingList.attached()?readingList.picker():show(current,openBook,activePage.number));
  return {shelfBuilder,choose,groups,bind,reconcile,refresh,reset,nearby,clearQuick,reader,position,turnControls,cross,strip,show,close};
})();

// Only an actual visit can write a checkpoint. Decoding a neighbouring issue
// must not change its history or make it the most recently read book.
const stripSource = {
  local:true,
  account:()=>sameLogin() && owner,
  deviceOwner:()=>owner,
  supports:b=>!!b.pdfSource || comicFormat(b.format),
  adjacent(chapters,index,dir){
    const start=dir>0 ? index : index-1;
    return localComicLink(chapters[start]?.book,chapters[start+1]?.book);
  },
  tail(chapters,index){
    const end=chapters[index].book.localEnd;
    return end.text+(end.id?"，回书房可补充下载":"");
  },
  // The strip can render neighbouring issues. Protect only the downloads
  // reached in this session, including any kept in the preview cache.
  readers:new Map(),
  async position(book,signal){
    const readers=this.readers;
    const release=await bookUse.hold(book);
    try{
      const [current,pos]=await Promise.all(["books","positions"].map(n=>one(n,book.owner,book.id)));
      if(signal?.aborted || readers!==this.readers || owner!==book.owner || !sameLogin() ||
          !pos || current?.gen!==book.gen)throw Error("下载已更新，请返回书房重新打开。");
      if(!readers.has(book.id))readers.set(book.id,release);
      return pos;
    }finally{
      if(readers.get(book.id)!==release)release();
    }
  },
  pdf:doc=>openStoredPdf(doc),
  async thumbnail(book,page,signal,account){
    if(book.owner!==account || !includesPage(book.plan,page))throw Error("图页未下载");
    const blob=await stripSource.picture(book,page);
    const fresh=await one("books",account,book.id);
    if(signal.aborted || fresh?.gen!==book.gen || !sameLogin())throw Error("下载已变化");
    return blob;
  },
  async picture(book,page){
    const asset=await one("assets",book.owner,book.id,book.gen,indexOfPage(book.plan,page));
    if (!asset || sha256(await asset.blob.arrayBuffer())!==asset.checksum)
      throw Error("本机漫画图页缺失或损坏，请重新下载。");
    return asset.blob;
  },
  save:(at,expected,_,visit)=>saveLocalPosition(at.book.owner,at.book.id,at.page,0,{
    imageY:at.imageY,gen:at.book.gen,expected,visit
  }),
  start(){ readingGestures.close();resetOfflinePdf(); },
  close(){
    for(const release of this.readers.values())release();
    this.readers=new Map();
    offlineSeries.close();
  },
  label:(control,label)=>control.replaceChildren(node("span",label+" ▾")),
  issues:({group,index,select,page})=>offlineSeries.show(group.chapters[index].book,b=>{
    const next=group.chapters.findIndex(c=>c.book.id===b.id && c.book.gen===b.gen);
    if (next<0) throw Error("此话暂不可连读，请返回书房检查下载。");
    return select(next);
  },page),
  fromPage:()=>offlineSeries.strip(current,comicTravel.start(current,activePage.number)),
  paged:at=>openBook(at.book,null,true),
  shelf:()=>shelf(),
  error:text=>tell(text,true),
  run:fn=>run(fn)
};
