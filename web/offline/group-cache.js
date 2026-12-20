"use strict";

// The online organizer, the offline shelf and Android's local audio bridge
// share the same IndexedDB record. Store neither paths nor content here.
const copyGroups=(()=>{
  // Only the random commit stamp leaves IndexedDB. Each tab reads its own
  // signed-in account again after the transaction has committed.
  const notification="reader.copyGroups.changed";
  function announce(stamp){
    try{localStorage.setItem(notification,stamp);}catch{}
  }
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
    return {visible,choice,labels,entry,revision:data?.revision,stamp:data?.stamp};
  }
  function sameFiles(data,refs){
    return data?.items.length===refs.length && refs.every((r,n)=>id(r)===id(data.items[n]));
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
        next.items.some((item,n)=>id(item)!==id(batch[n]) || typeof item.hidden!=="boolean" ||
          !Array.isArray(item.groups)))throw Error("下载分组已变更，请重新同步。");
      revision=next.revision;
      for(const group of next.groups)groups.set(group.id,group);
      items.push(...next.items);
    }
    const result={owner:account,revision,items,groups:[...groups.values()],
      stamp:crypto.getRandomValues(new Uint32Array(4)).join("-")};
    // A slow response cannot replace a newer edit, even across tabs.
    const saved=await readerDeviceSession.updatePreference(key(account),live=>
      (live?.stamp===prior?.stamp)?result:live);
    if(saved===result && (prior?.revision!==revision || prior?.partial || !sameFiles(prior,refs))){
      announce(result.stamp);
    }
    return saved;
  }
  async function refresh(account,send,books,media,force,prior){
    const refs=[...books.map(b=>({kind:"books",id:b.id})),...media.filter(m=>
      !m.library && mediaKind[m.kind]).map(ref)];
    if(!refs.length && !prior?.items.length)return prior;
    if(!force && !prior?.partial && sameFiles(prior,refs))return prior;
    return save(account,send,refs,prior);
  }
  async function afterEdit(account,revision,send){
    // A download in another tab may have committed first. Re-read the
    // server once for the new set of IDs, never replay the user's edit.
    let prior=await read(account);
    for(let attempt=0;attempt<2;attempt++){
      if(!prior?.items.length || prior.revision===revision)return;
      prior=await save(account,send,prior.items.map(({kind,id})=>({kind,id})),prior);
    }
    if(prior?.items.length && prior.revision!==revision)throw Error("请在离线书房同步分组。");
  }
  // A queue can outlive the picker, and a large file can take hours. Check
  // one immutable ID without treating this reply as a full inventory refresh.
  async function checkFile(account,send,item,signal,stamp){
    const file=ref(item);
    if(!file.kind || (item.kind && !mediaKind[item.kind]))throw Error("无法确认文件类型。");
    const state=await send("/me/organizer/copies","POST",{owner:account,items:[file]},signal);
    const row=state?.items?.[0];
    if(state?.owner!==account || typeof state.revision!=="string" ||
       !Array.isArray(state.items) || state.items.length!==1 || row?.kind!==file.kind ||
       row.id!==file.id || typeof row.hidden!=="boolean")throw Error("无法核对文件隐藏状态，请重试。");
    if(row.hidden){
      // If the connection drops before the full refresh, remember this
      // restriction without promoting the rest of a stale snapshot.
      const saved=await readerDeviceSession.updatePreference(key(account),live=>{
        if(signal.aborted || live?.stamp!==stamp || (live && live.owner!==account))return live;
        const items=live?.items || [];
        const at=items.findIndex(r=>id(r)===id(file));
        if(at>=0 && items[at].hidden)return live;
        const mask={...file,hidden:true,groups:[]};
        if(at<0)items.push(mask);else items[at]=mask;
        return {owner:account,items,groups:live?.groups || [],partial:true,
          stamp:crypto.getRandomValues(new Uint32Array(4)).join("-")};
      });
      if(saved?.partial && saved.stamp!==stamp)announce(saved.stamp);
    }
    return {hidden:row.hidden,revision:state.revision};
  }
  return {read,refresh,afterEdit,view,checkFile,notification};
})();
