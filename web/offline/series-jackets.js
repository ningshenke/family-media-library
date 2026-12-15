"use strict";

// A shared thumbnail lives as long as this account has any issue in the
// series. The reserved ID cannot collide with a content hash. Reuse the
// existing vault so old shells can still open their downloads.
const offlineJackets=(()=>{
  const slot="@series-jackets";
  const key=(account,series)=>[account,slot,series,0];
  async function snapshot(account){
    const rows=await list("assets",account,slot);
    return new Map(rows.map(row=>[row.gen,row]));
  }

  // Called inside the same read/write transaction as a move or removal.
  async function prune({books,assets},account,series){
    if(!series || !await read(assets.getKey(key(account,series))))return;
    const remaining=await read(books.getAll(prefix(account)));
    if(!remaining.some(b=>b.series?.key===series))
      await read(assets.delete(key(account,series)));
  }

  async function picture(item,cover,signal){
    if(cover.image || cover.pending)return downloadCover(item.book,cover,null,signal);
    if(item.format!=="pdf")return null;
    const data=await call(route(item.book)+"/preview","GET",undefined,signal,true);
    if(data.type!=="image/jpeg")throw Error("首图格式错误");
    return {id:"pdf:"+item.book,blob:new Blob([data.bytes],{type:data.type})};
  }
  async function verified(blob){
    if(!blob || blob.size>2*1024*1024 || !/^image\/(jpeg|png|webp)$/.test(blob.type))return false;
    const url=URL.createObjectURL(blob);
    try{
      const img=new Image();
      img.src=url;
      await img.decode();
      return img.naturalWidth>0 && img.naturalHeight>0;
    }catch{return false;}
    finally{URL.revokeObjectURL(url);}
  }
  async function update(row,book,old,signal){
    const account=book.owner,series=sha256(row.folder);
    const active=()=>owner===account && sameLogin() && !signal?.aborted;
    const art=row.artwork;
    if(!active() || row.jacket?.owner!==account || !art?.cover)return;
    const source=row.chapters.find(c=>c.book===art.book);
    if(!source || (row.jacket.book || row.chapters[0].book)!==source.book)return;
    const id=art.cover.image || (source.format==="pdf" ? "pdf:"+source.book : null);
    const custom=!!row.jacket.book;
    const preview=source.format!=="pdf" || art.cover.image || custom || source.number==null;
    if(old?.source===source.book && old.custom===custom && !art.cover.pending &&
        ((!preview && !old.blob) || (old.image===id && old.blob)))return;
    const ctrl=new AbortController(),cancel=()=>ctrl.abort();
    signal?.addEventListener("abort",cancel,{once:true});
    const timer=setTimeout(cancel,9000);
    let photo;
    try{
      if(preview){
        photo=await picture(source,art.cover,ctrl.signal);
        if(!await verified(photo?.blob))throw Error("首图无法显示");
      }
    }catch(e){
      if(e.status===401 || !active())throw e;
      // Never replace the last verified copy of this picture with a failed fetch.
      if(old?.source===source.book && old.custom===custom && old.blob)return;
    }finally{
      clearTimeout(timer);
      signal?.removeEventListener("abort",cancel);
    }
    if(!active())return;
    await transaction(["books","assets"],"readwrite",async ({books,assets})=>{
      const live=await read(books.get([account,book.id]));
      const latest=await read(assets.get(key(account,series)));
      // A slow response must not undo a newer sync or recreate a deleted group.
      if(!active() || live?.gen!==book.gen || live.series?.key!==series ||
         latest?.stamp!==old?.stamp)return;
      await read(assets.put({owner:account,id:slot,gen:series,index:0,stamp:uid(),
        source:source.book,custom,image:photo?.id ?? null,blob:photo?.blob}));
    });
  }
  async function refresh(rows,downloads,before,signal){
    const local=new Map(downloads.map(b=>[b.id,b]));
    for(const row of rows){
      if(!sameLogin() || signal?.aborted)return;
      const series=sha256(row.folder);
      const book=row.chapters.map(c=>local.get(c.book)).find(b=>b?.series?.key===series);
      if(!book)continue;
      try{await update(row,book,before.get(series),signal);}
      catch(e){if(!sameLogin() || e.status===401 || signal?.aborted)throw e;}
    }
  }
  function choose(items,jacket){
    const first=items.reduce((a,b)=>a.series.order<=b.series.order?a:b);
    const source=jacket ? items.find(b=>b.id===jacket.source) : first;
    return {id:jacket?.source || first.id,book:source,custom:jacket?.custom,
      blob:jacket?.blob || source?.cover?.blob};
  }
  return {snapshot,prune,refresh,choose};
})();
