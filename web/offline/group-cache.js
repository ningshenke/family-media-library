"use strict";

// The online organizer, the offline shelf and Android's local audio bridge
// share the same IndexedDB record. Store neither paths nor content here.
const copyGroups=(()=>{
  const key=account=>"copyGroups:"+account;
  const mediaKind={music:"music",video:"videos",audiobook:"audiobooks"};
  const ref=item=>({kind:item.library?null:mediaKind[item.kind] || "books",id:item.id});
  const id=item=>item.kind+"/"+item.id;
  const read=async account=>{
    const value=await readerDeviceSession.readPreference(key(account));
    return value?.owner===account && Array.isArray(value.items) ? value:null;
  };
  function view(data,choice=""){
    const files=new Map(data?.items.map(r=>[id(r),r]));
    const labels=new Map(data?.groups.map(g=>[g.id,g]));
    const entry=item=>files.get(id(ref(item)));
    const visible=item=>{
      const r=entry(item);
      if(choice==="hidden")return !!r?.hidden;
      if(r?.hidden)return false;
      return !choice || !!r?.groups.includes(Number(choice));
    };
    return {visible,choice,labels,entry};
  }
  async function save(account,send,refs,prior){
    const groups=new Map(),items=[];
    let revision;
    for(let i=0;i<refs.length;i+=256){
      const batch=refs.slice(i,i+256);
      const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),6000);
      let next;
      try{
        // Older services ignore this query and keep returning plain groups.
        const path="/me/organizer/copies"+(batch.some(r=>r.kind==="books")?"?comics=1":"");
        next=await send(path,"POST",{owner:account,items:batch,revision},abort.signal);
      }finally{clearTimeout(timer);}
      if(next.owner!==account || typeof next.revision!=="string" ||
        (revision!==undefined && next.revision!==revision) || next.items.length!==batch.length ||
        next.items.some((item,n)=>id(item)!==id(batch[n])))throw Error("下载分组已变更，请重新同步。");
      revision=next.revision;
      for(const group of next.groups)groups.set(group.id,group);
      items.push(...next.items);
    }
    const result={owner:account,revision,items,groups:[...groups.values()],
      stamp:crypto.getRandomValues(new Uint32Array(4)).join("-")};
    // A slow response cannot replace a newer edit, even across tabs.
    return readerDeviceSession.updatePreference(key(account),live=>
      (live?.stamp===prior?.stamp)?result:live);
  }
  async function refresh(account,send,books,media,force=false){
    const prior=await read(account);
    const refs=[...books.map(b=>({kind:"books",id:b.id})),...media.filter(m=>
      !m.library && m.size>0 && m.size===m.bytes && mediaKind[m.kind]).map(ref)];
    if(!refs.length && !prior?.items.length)return prior;
    if(!force && prior?.items.length===refs.length && refs.every((r,n)=>id(r)===id(prior.items[n])))return prior;
    return save(account,send,refs,prior);
  }
  async function afterEdit(account,revision,send){
    const prior=await read(account);
    if(!prior?.items.length || prior.revision===revision)return;
    const result=await save(account,send,prior.items.map(({kind,id})=>({kind,id})),prior);
    if(result?.revision!==revision)throw Error("请在离线书房同步分组。");
  }
  return {read,refresh,afterEdit,view};
})();
