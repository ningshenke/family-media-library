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
  // Keep the server's individual and tag flags intact. All local readers,
  // including the Android audio bridge, see the same projected hidden bit.
  const stamp=()=>crypto.getRandomValues(new Uint32Array(4)).join("-");
  // Each file has one individual flag and an independent boolean for every
  // (file,group) pair. Never replace a server membership list with a stale one.
  const target=e=>e.create?"new/"+e.create:e.group?"member/"+e.group+"/"+id(e.file):
    e.file?id(e.file):"tag/"+e.tag;
  const desired=e=>e.create?true:e.group?e.member:e.hidden;
  const organizing=data=>data?.pending?.some(e=>e.group || e.create);
  function baseline(data,creates=[]){
    const files=new Map(data.items.map(r=>[id(r),r]));
    const groups=new Map(data.groups.map(g=>[g.id,g]));
    for(const e of creates)if(e.create && !groups.has(e.create))
      groups.set(e.create,{category:e.category,draft:true,hidden:false});
    return e=>{
      if(e.create)return groups.has(e.create) && !groups.get(e.create).draft;
      if(e.tag)return groups.get(e.tag)?.hidden;
      const row=files.get(id(e.file));
      if(!e.group)return row?.individual;
      const group=groups.get(e.group);
      if(!row || !group || group.manual)return undefined;
      return (row.serverGroups || row.groups).includes(e.group);
    };
  }
  function project(data){
    // Recompute from the last known server state even on undo, conflict,
    // or an explicit decision to discard this device's whole batch.
    const groups=new Map(data.groups.filter(g=>!g.draft).map(g=>[g.id,g]));
    const files=new Map(data.items.map(r=>[id(r),r]));
    const flags=new Map();
    for(const r of data.items){
      if(r.serverGroups){r.groups=r.serverGroups;delete r.serverGroups;}
    }
    for(const e of data.pending || []){
      if(e.create){
        if(!groups.has(e.create))groups.set(e.create,{id:e.create,name:e.name,category:e.category,
          hidden:false,draft:true,manual:false});
      }else if(e.group){
        const r=files.get(id(e.file)),g=groups.get(e.group);
        if(!r || !g || g.manual)continue;
        r.serverGroups??=r.groups;
        const links=new Set(r.groups);
        if(e.member)links.add(e.group);else links.delete(e.group);
        r.groups=[...links];
      }else flags.set(target(e),e.hidden);
    }
    data.groups=[...groups.values()];
    for(const r of data.items){
      if(typeof r.individual!=="boolean")continue;
      r.hidden=(flags.get(id(r)) ?? r.individual) ||
        r.groups.some(g=>flags.get("tag/"+g) ?? groups.get(g)?.hidden);
    }
    return data;
  }
  function newId(){
    const [hi,lo]=crypto.getRandomValues(new Uint32Array(2));
    return -(2**52+(hi&0xfffff)*2**32+lo);
  }
  function wire({file,tag,hidden,group,member,create,category,name}){
    if(create)return {create,category,name};
    if(group)return {file,group,member};
    return file?{file,hidden}:{tag,hidden};
  }
  const conflict=data=>!!data?.pending?.length &&
    (data.base!==data.revision || !!data.rejected);
  async function update(account,expected,change){
    const result=await readerDeviceSession.updatePreference(key(account),live=>{
      if(!live || live.owner!==account || expected!==live.stamp)
        throw Error("本机分组已变化，请重新选择。");
      return {...change(live),stamp:stamp()};
    });
    announce(result.stamp);
    return result;
  }
  function edit(account,expected,changes){
    return update(account,expected,data=>{
      if(conflict(data) || data.partial)throw Error("请先同步并核对整理设置。");
      const original=baseline(data,changes),pending=new Map((data.pending || []).map(e=>[target(e),e]));
      for(const e of changes){
        const k=target(e);
        if(typeof original(e)!=="boolean" || ((e.create || e.group) && !data.editable))throw Error("请联网同步后再整理。");
        // Once a write might be in flight, keep an explicit inverse until
        // the server confirms the outcome. An offline undo can cancel it.
        if(!data.attempted && original(e)===desired(e))pending.delete(k);
        else pending.set(k,e);
      }
      if(pending.size>200)throw Error("最多暂存 200 项整理设置，请先同步。");
      return project({...data,base:data.revision,pending:[...pending.values()]});
    });
  }
  const unavailable=(data,e)=>e.file && data.items.some(r=>
    r.id===e.file.id && r.kind===e.file.kind && r.available===false);
  function applicable(data){
    const current=baseline(data);
    return e=>!unavailable(data,e) && current(e)!==undefined;
  }
  const norm=s=>s.normalize("NFKC").toLocaleLowerCase().trim();
  function collides(data,e){
    return data.groups.some(g=>!g.draft && g.category===e.category && norm(g.name)===norm(e.name));
  }
  function compare(data,e){
    if(unavailable(data,e))return "文件已不可用，无法更新这项设置。";
    const group=data.groups.find(g=>g.id===(e.tag || e.group || e.create));
    if(e.create){
      return collides(data,e)?"服务器已有同名分组，请为本机分组改名。":"本机新建"+(e.category==="tag"?"标签":"虚拟文件夹");
    }
    if(e.group){
      const item=data.items.find(r=>r.id===e.file.id && r.kind===e.file.kind);
      const linked=(item?.serverGroups || item?.groups || []).includes(e.group);
      return (e.member?"加入":"移出")+"「"+e.groupName+"」 · "+
        (!group?"分组已删除":group.manual?"已改为漫画合集":group.draft?"新建分组":linked?"服务器已加入":"服务器未加入")+
        (group && group.name!==e.groupName?" · 已改名为「"+group.name+"」":"");
    }
    const remote=e.tag?group?.hidden:data.items.find(r=>r.id===e.file.id && r.kind===e.file.kind)?.individual;
    const current=typeof remote!=="boolean"?"找不到原标签":remote?"隐藏":"未隐藏";
    return "本机"+(e.hidden?"隐藏":"恢复")+" · 服务器"+current+
      (group && group.name!==e.name?" · 已改名为「"+group.name+"」":"");
  }
  function choices(data,renames){
    const pending=data.pending.filter(applicable(data));
    for(const e of pending){
      if(renames.has(e.create || e.tag))e.name=renames.get(e.create || e.tag);
      if(renames.has(e.group))e.groupName=renames.get(e.group);
    }
    return pending;
  }
  function resolve(account,expected,keep,renames=new Map()){
    return update(account,expected,data=>{
      if(!conflict(data) || data.partial)throw Error("请先同步并核对整理设置。");
      // The review dialog explicitly lists skipped, no-longer-editable
      // targets. Never attach a removed group's files to its namesake.
      const pending=keep?choices(data,renames):[];
      return project({...data,base:data.revision,attempted:false,rejected:false,pending});
    });
  }
  async function submit(account,send,prior){
    const batch=await update(account,prior.stamp,data=>({...data,attempted:true}));
    const changes=batch.pending.map(wire);
    const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),8000);
    try{
      const response=await send("/me/organizer/copies","PUT",
        {owner:account,revision:batch.base,changes},abort.signal);
      if(response.owner!==account || typeof response.revision!=="string" || response.revision===batch.base)
        throw Error("未能核对整理设置，请重新同步。");
    }catch(e){
      if(e.status===400)batch.rejected=true;
      else if(e.status!==409)throw e;
    }finally{clearTimeout(timer);}
    // Read back all causes, including tags edited on another device. A
    // timed-out successful write is also acknowledged through this path.
    return batch;
  }
  function view(data,choice=""){
    const files=new Map(data?.items.map(r=>[id(r),r]));
    const labels=new Map(data?.groups.map(g=>[g.id,{...g}]));
    const single=new Map();
    for(const e of data?.pending || []){
      if(e.file && !e.group)single.set(id(e.file),e.hidden);
      else if(labels.has(e.tag))labels.get(e.tag).hidden=e.hidden;
    }
    const individual=r=>single.get(id(r)) ?? r.individual;
    const entry=item=>files.get(id(ref(item)));
    const visible=item=>{
      const r=entry(item);
      if(choice==="hidden")return !!r?.hidden;
      if(r?.hidden)return false;
      return !choice || !!r?.groups.includes(Number(choice));
    };
    return {visible,choice,labels,entry,individual,revision:data?.revision,stamp:data?.stamp};
  }
  function sameFiles(data,refs){
    return data?.items.length===refs.length && refs.every((r,n)=>id(r)===id(data.items[n]));
  }
  function retainPending(refs,prior){
    // A removed local download must not silently drop an unsent choice.
    // Retain just its identity until the batch is settled.
    const known=new Set(refs.map(id));
    for(const e of prior?.pending || []){
      const file=e.file || e.anchor;
      if(!known.has(id(file))){refs.push(file);known.add(id(file));}
    }
  }
  async function snapshot(account,send,refs,check){
    const groups=new Map(),items=[];
    let revision,directory;
    for(let i=0;i<refs.length;i+=256){
      const batch=refs.slice(i,i+256);
      const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),6000);
      let next;
      try{
        // Older services ignore this query and keep returning plain groups.
        const path="/me/organizer/copies?visibility=1"+(check?"&availability=1":"")+(!i?"&directory=1":"")+(batch.some(r=>r.kind==="books")?"&comics=1":"");
        next=await send(path,"POST",{owner:account,items:batch,revision},abort.signal);
      }finally{clearTimeout(timer);}
      if(next.owner!==account || typeof next.revision!=="string" ||
        (revision!==undefined && next.revision!==revision) || next.items.length!==batch.length ||
        next.items.some((item,n)=>id(item)!==id(batch[n]) || typeof item.hidden!=="boolean" ||
          !Array.isArray(item.groups)))throw Error("下载分组已变更，请重新同步。");
      if(i===0 && Array.isArray(next.directory)){
        if(next.directory.some(g=>!Number.isSafeInteger(g.id) || !g.id || typeof g.name!=="string" ||
          !["tag","folder"].includes(g.category) || typeof g.hidden!=="boolean" || typeof g.manual!=="boolean"))
          throw Error("分组目录无效，请重新同步。");
        directory=next.directory;
      }
      revision=next.revision;
      for(const group of next.groups)groups.set(group.id,group);
      items.push(...next.items);
    }
    if(directory){
      const known=new Set(directory.map(g=>g.id));
      if(items.some(r=>r.groups.some(g=>!known.has(g))))throw Error("分组目录不完整，请重新同步。");
    }
    return {owner:account,revision,items,editable:!!directory,groups:directory || [...groups.values()],stamp:stamp()};
  }
  function reconcile(result,prior){
    const {revision,items}=result;
    if(prior?.pending?.length){
      if((organizing(prior) && !result.editable) || items.some(r=>typeof r.individual!=="boolean") ||
        result.groups.some(g=>typeof g.hidden!=="boolean"))throw Error("请更新服务器再同步整理设置。");
      const raw=baseline(result);
      const pending=prior.pending.filter(e=>prior.base===revision || raw(e)!==desired(e));
      if(pending.length){
        Object.assign(result,{pending,base:prior.base,rejected:prior.rejected,attempted:prior.attempted});
        project(result);
      }
    }
    return result;
  }
  async function save(account,send,refs,prior){
    const result=reconcile(await snapshot(account,send,refs,!!prior?.pending?.length),prior);
    const {revision}=result;
    // A slow response cannot replace a newer edit, even across tabs.
    const saved=await readerDeviceSession.updatePreference(key(account),live=>
      (live?.stamp===prior?.stamp)?result:live);
    if(saved===result && (prior?.revision!==revision || prior?.editable!==result.editable || prior?.partial || prior?.rejected ||
      prior?.pending?.length!==result.pending?.length || !sameFiles(prior,refs))){
      announce(result.stamp);
    }
    return saved;
  }
  async function refresh(account,send,books,media,force,prior){
    const refs=[...books.map(b=>({kind:"books",id:b.id})),...media.filter(m=>
      !m.library && mediaKind[m.kind]).map(ref)];
    retainPending(refs,prior);
    if(prior?.pending?.length && !conflict(prior) && (force || !prior.attempted)){
      prior=await submit(account,send,prior);
      force=true;
    }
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
  // A pending hide also pauses the transfer while its server write is
  // unresolved. A pending restore cannot bypass a server-side hold.
  async function holdPending(account,rows){
    const data=await read(account);
    if(!data?.pending?.length)return;
    const hidden=new Set(data.pending.filter(e=>e.hidden).map(target));
    const active=view(data);
    for(const e of data.pending){
      if(e.member && active.labels.get(e.group)?.hidden)hidden.add(id(e.file));
    }
    for(const row of rows){
      if(hidden.has(id(row)) || row.groups?.some(g=>hidden.has("tag/"+g)))row.hidden=true;
    }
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
        return {...live,owner:account,items,groups:live?.groups || [],partial:true,
          stamp:crypto.getRandomValues(new Uint32Array(4)).join("-")};
      });
      if(saved?.partial && saved.stamp!==stamp)announce(saved.stamp);
    }
    if(!row.hidden)await holdPending(account,[row]);
    return {hidden:row.hidden,revision:state.revision};
  }
  return {read,refresh,afterEdit,view,checkFile,holdPending,notification,edit,resolve,conflict,newId,organizing,
    applicable,collides,compare,choices,wire,snapshot,update,project,baseline,desired};
})();
