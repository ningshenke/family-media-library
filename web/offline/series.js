"use strict";

const offlineSeries=(()=>{
  const dialog=()=>document.getElementById("seriesDialog");
  function close() {
    if (dialog().open) dialog().close();
    dialog().replaceChildren();
  }
  function reset() {
    close();
    $("seriesCatalog").disabled=true;
    reader(null);
  }
  function groups(rows) {
    return rows.map(row=>{
      const title=row.folder.split("/").at(-1);
      const key=sha256(row.folder);
      const total=row.chapters.filter(c=>c.number!=null).length;
      const items=row.chapters.map((c,i)=>({
        id:c.book,format:c.format,pages:c.pages,bytes:c.originalBytes,
        series:{title,key,total,number:c.number,label:c.label,order:i,pages:c.pages,
          prev:row.chapters[i-1]?.book,next:row.chapters[i+1]?.book}
      }));
      return {title,folder:row.folder,items,total};
    });
  }
  // Store membership with each completed download. Losing connection or
  // removing a file on the server never removes the local book or its drafts.
  async function bind(downloads,byId) {
    const changed=downloads.filter(b=>byId.get(b.id) &&
      JSON.stringify(byId.get(b.id))!==JSON.stringify(b.series));
    if (!changed.length) return;
    await transaction(["books"],"readwrite",async ({books})=>{
      for (const book of changed) {
        const live=await read(books.get([book.owner,book.id]));
        if (live?.gen!==book.gen || book.owner!==owner || !sameLogin()) continue;
        await read(books.put({...live,series:byId.get(book.id)}));
      }
    });
  }
  async function refresh(books) {
    const byId=new Map();
    for (const group of groups(await call("/comic-series?offline=1"))) {
      for (const item of group.items) {
        byId.set(item.id,byId.has(item.id) ? null : item.series);
      }
    }
    await bind(books,byId);
  }
  function frame(title) {
    close();
    const heading=node("h2",title);
    heading.id="seriesHeading";
    const exit=button("关闭",close);
    const header=node("div",null,"seriesHead");
    header.append(heading,exit);
    dialog().append(header);
    dialog().onclose=()=>{if (!dialog().open) close();};
  }
  function grid(items,make,initial) {
    const section=node("div",null,"seriesGrid");
    const ranges=node("div",null,"seriesRanges");
    const tiles=node("div",null,"seriesTiles");
    const size=24;
    const go=n=>{
      tiles.replaceChildren(...items.slice(n,n+size).map(make));
      tiles.scrollTop=0;
      for (const [i,t] of [...ranges.children].entries()) t.setAttribute("aria-pressed",String(i===n/size));
      const tab=ranges.children[n/size];
      if (tab) ranges.scrollLeft=tab.offsetLeft-(ranges.clientWidth-tab.offsetWidth)/2;
    };
    // Cover files do not consume a slot in the numbered ranges.
    const covered=items.filter(x=>x.series.number==null);
    const numbered=items.filter(x=>x.series.number!=null);
    items=numbered.length ? numbered : covered;
    for (let start=0;start<items.length;start+=size) {
      const first=items[start].series.number;
      const last=items[Math.min(start+size,items.length)-1].series.number;
      ranges.append(button(first===last?String(first ?? "封面"):first+"–"+last,()=>go(start)));
    }
    ranges.hidden=ranges.childElementCount<2;
    section.append(ranges,tiles);
    if (numbered.length && covered.length) {
      const covers=node("div",null,"seriesCovers");
      covers.append(...covered.map(make));
      section.prepend(covers);
    }
    const showGroup=id=>{
      const n=Math.max(0,items.findIndex(b=>b.id===id));
      go(n-n%size);
    };
    showGroup(initial);
    requestAnimationFrame(()=>{
      if (!section.isConnected) return;
      const tab=ranges.querySelector('[aria-pressed="true"]');
      if (tab) ranges.scrollLeft=tab.offsetLeft-(ranges.clientWidth-tab.offsetWidth)/2;
      const focus=tiles.querySelector("[aria-current]");
      if(focus)tiles.scrollTop=focus.offsetTop-(tiles.clientHeight-focus.offsetHeight)/2;
    });
    return {section,showGroup};
  }
  async function choose(wanted,groupKey) {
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
      select.add(new Option(name+" · "+g.total+" 话",i));
    }
    const matching=catalog.filter(g=>g.items.some(c=>c.id===wanted));
    if(wanted && matching.length>1 && !groupKey)
      throw Error("这话属于多个合集，请从「下载漫画」选择合集。");
    const target=matching.find(g=>!groupKey || g.items[0].series.key===groupKey);
    const groupIndex=catalog.indexOf(target);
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
      const hint=space.textContent;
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
        count.textContent="已选 "+selected.size+" 项"+(bytes?" · 原件"+(known?"约 ":"至少 ")+size(bytes):"");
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
      const at=Math.max(0,numbered.findIndex(item=>item.id===initial));
      const missing=(item,i)=>i>=at && available.has(item.id);
      let from=numbered.findIndex(missing);
      if(from<0)from=numbered.findIndex(item=>available.has(item.id));
      const span=from<0 ? [] : numbered.slice(from,from+10);
      const block=span.filter(item=>available.has(item.id));
      let follow;
      const {section:options,showGroup}=grid(group.items,item=>{
        const tile=button(item.series.label,()=>{
          if (!selected.delete(item.id)) selected.add(item.id);
          update();
        });
        tile.dataset.id=item.id;
        tile.disabled=!available.has(item.id);
        tile.setAttribute("aria-pressed",String(selected.has(item.id)));
        if (tile.disabled) tile.append(node("small",byId.has(item.id)?"已下载":"不可用"));
        if (item.id===initial) tile.setAttribute("aria-current","step");
        return tile;
      },initial || span[0]?.id);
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

  function recent(books) {
    const last=b=>Math.max(b.openedAt || 0,b.pendingOpen || 0,b.shelfState?.lastReadAt || 0);
    return books.reduce((a,b)=>last(b)>last(a)?b:a,books.find(b=>b.series.number!=null) || books[0]);
  }
  async function show(book,select=openBook) {
    const account=owner;
    const [books,positions]=await Promise.all([list("books",account),list("positions",account)]);
    if (!sameLogin() || account!==owner) return;
    const items=books.filter(b=>b.series?.key===book.series.key).sort((a,b)=>a.series.order-b.series.order);
    if (!items.length) throw Error("此合集已从本机移除。");
    const history=new Map(positions.map(p=>[p.id,p]));
    frame(book.series.title);
    const {section:options}=grid(items,b=>{
      const tile=button(b.series.label,async()=>{ close(); await select(b); });
      const p=history.get(b.id);
      if (b.id===book.id) tile.setAttribute("aria-current","step");
      if (p?.conflict) tile.append(node("small","待核对"));
      else if (p?.revision || p?.dirty) tile.append(node("small","第 "+(p.page+1)+" 页"));
      return tile;
    },book.id);
    dialog().append(node("p","本机已下载 "+items.length+" 项"),options);
    dialog().showModal();
  }

  function stripPart(b){
    return {...b,firstPage:b.plan.first,pages:b.plan.first+b.plan.count};
  }
  function localExtent(items,book){
    let end=stripPart(book);
    for(let i=items.indexOf(book)+1;i<items.length;i++){
      const next=stripPart(items[i]);
      if(!stripSource.supports(next) || !stripSource.adjacent(end,next,1))break;
      end=next;
    }
    const stop=end.series.label+(end.pages<end.series.pages?" 第 "+end.pages+" 页":"");
    if(end.id!==book.id)return "可连读至"+stop;
    if(end.pages<end.series.pages)return "已下载至"+stop;
    if(end.series.next)return "下一话未完整下载";
    return "已到最后一话";
  }
  function shelf(books,positions,notes) {
    const rows=new Map(), containers=new Map();
    for (const b of books) {
      if (!b.series) continue;
      if (!rows.has(b.series.key)) rows.set(b.series.key,[]);
      rows.get(b.series.key).push(b);
    }
    for (const items of rows.values()) {
      items.sort((a,b)=>a.series.order-b.series.order);
      const book=recent(items);
      const ids=new Set(items.map(b=>b.id));
      const drafts=[...positions,...notes].filter(p=>ids.has(p.id));
      const conflict=drafts.some(p=>p.conflict) || items.some(b=>b.shelfDraft?.conflict);
      const count=items.filter(b=>b.series.number!=null).length;
      const box=card(book.series.title);
      box.classList.add("seriesCard");
      box.append(node("p","已下载 "+count+" / "+book.series.total+" 话"+(count!==items.length?" · 含封面":"")));
      const pos=positions.find(p=>p.id===book.id);
      const inside=pos && includesPage(book.plan,pos.page);
      if (inside && (pos.dirty || pos.revision)) {
        const sub=pos.imageY==null ? "" : " · 图内 "+Math.floor(pos.imageY/100)+"%";
        box.append(node("div",book.series.label+" · 第 "+(pos.page+1)+" / "+book.series.pages+" 页"+sub,"seriesPoint"));
        const track=node("progress");
        track.max=book.series.pages;
        track.value=pos.page+(pos.imageY ?? 0)/10000;
        track.setAttribute("aria-label","本话进度");
        box.append(track);
      }
      if(stripSource.supports(book))box.append(node("div",localExtent(items,book),"seriesExtent"));
      const read=button("阅读 · "+book.series.label,()=>openBook(book));
      read.className="primary";
      const controls=[read,button("离线选话",()=>show(book))];
      if (stripSource.supports(book)) controls.splice(1,0,inside && pos.imageY!=null ?
        button("单页阅读",()=>openBook(book,null,true)) : button("连续阅读",()=>strip(book)));
      actions(box,...controls);
      const details=node("details");
      const summary=node("summary","管理");
      summary.setAttribute("aria-label","逐话管理 · "+book.series.title);
      details.append(summary);
      details.append(button("补充下载",()=>choose(book.id,book.series?.key)));
      details.open=conflict;
      for (const b of items) containers.set(b.id,details);
      box.append(details);
      $("books").append(box);
    }
    return containers;
  }
  function reader(book) {
    const series=!!book?.series;
    $("reader").classList.toggle("seriesReader",series);
    $("seriesChapters").hidden=!series;
    $("seriesTools").hidden=!series && !comicFormat(book?.format);
    $("back").textContent=series ? "← 书房" : "← 离线书房";
    $("seriesTools").setAttribute("aria-expanded","false");
    $("seriesTools").onclick=()=>{
      const control=$("seriesTools");
      control.setAttribute("aria-expanded",String(control.getAttribute("aria-expanded")!=="true"));
      if($("comicOptions"))$("comicOptions").scrollTop=0;
    };
  }
  function turnControls(book,index) {
    const first=index===0, last=index===book.plan.count-1;
    const full=book.series && book.plan.first===0 && book.plan.count===book.series.pages;
    const prev=first && full && book.series.prev;
    const next=last && full && book.series.next;
    $("prev").disabled=first && !prev;
    $("next").disabled=last && !next;
    $("prev").textContent=prev ? "上一话" : "上一页";
    $("next").textContent=next ? "下一话" : "下一页";
  }
  async function cross(book,step) {
    const id=step>0 ? book.series?.next : book.series?.prev;
    if (!id || $(step>0?"next":"prev").disabled) return;
    const other=await one("books",owner,id);
    if (!other || other.series?.key!==book.series.key || other.plan.count!==other.series.pages) {
      tell("相邻话未完整下载，请点「离线选话」查看已保存内容。");
      return;
    }
    if (book===current && sameLogin() && book.owner===owner) await openBook(other,step);
  }
  async function strip(book,start) {
    const account=owner;
    if (book.owner!==account || !sameLogin()) return;
    const rows=book.series ? (await list("books",account))
      .filter(b=>b.series?.key===book.series.key && stripSource.supports(b))
      .sort((a,b)=>a.series.order-b.series.order) : [book];
    if (account!==owner || !sameLogin()) return;
    const chapters=rows.map(b=>({
      label:b.series?.label ?? b.title,
      book:stripPart(b)
    }));
    const index=rows.findIndex(b=>b.id===book.id && b.gen===book.gen);
    if (index<0) throw Error("下载已更新，请返回书房重新打开。");
    const group=book.series ? {folder:book.series.title,chapters} : null;
    await comicStrip.open(chapters[index].book,group ? {group,index} : null,null,start);
  }
  document.getElementById("seriesCatalog").onclick=()=>run(()=>choose());
  document.getElementById("seriesChapters").onclick=()=>run(()=>show(current));
  return {shelf,choose,bind,refresh,reset,reader,turnControls,cross,strip,show,close};
})();

// Only an actual visit can write a checkpoint. Decoding a neighbouring issue
// must not change its history or make it the most recently read book.
const stripSource = {
  local:true,
  account:()=>sameLogin() && owner,
  deviceOwner:()=>owner,
  supports:b=>!!b.pdfSource || comicFormat(b.format),
  adjacent(book,other,dir){
    const [before,after]=dir>0 ? [book,other] : [other,book];
    return before.series?.next===after.id && after.series?.prev===before.id &&
      before.pages===before.series.pages && after.firstPage===0;
  },
  tail:book=>book.series?.next || (book.series && book.pages<book.series.pages)
    ? "已读到下载末尾，联网后可补充下载" : "已读到下载末尾",
  async position(book){
    const [current,pos]=await Promise.all(["books","positions"].map(n=>one(n,book.owner,book.id)));
    if (!pos || current?.gen!==book.gen) throw Error("下载已更新，请返回书房重新打开。");
    return pos;
  },
  pdf:doc=>openStoredPdf(doc),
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
  close:()=>offlineSeries.close(),
  label:(control,label)=>control.replaceChildren(node("span",label+" ▾")),
  issues:({group,index,select})=>offlineSeries.show(group.chapters[index].book,b=>{
    const next=group.chapters.findIndex(c=>c.book.id===b.id && c.book.gen===b.gen);
    if (next<0) throw Error("此话暂不可连读，请返回书房检查下载。");
    return select(next);
  }),
  fromPage:()=>offlineSeries.strip(current,{page:activePage.number,imageY:0}),
  paged:at=>openBook(at.book,null,true),
  shelf:()=>shelf(),
  error:text=>tell(text,true),
  run:fn=>run(fn)
};
