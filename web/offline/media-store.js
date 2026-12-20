"use strict";

const mediaStore=(()=>{
  let opening;
  function database(){
    if(!opening)opening=new Promise((resolve,reject)=>{
      const req=indexedDB.open("family-offline-media",1);
      req.onupgradeneeded=()=>{
        const db=req.result;
        for(const name of ["items","points"])db.createObjectStore(name,{keyPath:["owner","key"]});
        db.createObjectStore("parts",{keyPath:["owner","key","offset"]});
      };
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>{opening=null;reject(req.error)};
    });
    return opening;
  }
  async function tx(names,write,fn){
    const db=await database(), t=db.transaction(names,write?"readwrite":"readonly");
    const done=new Promise((resolve,reject)=>{t.oncomplete=resolve;t.onabort=()=>reject(t.error || Error("设备存储操作中断"));});
    done.catch(()=>{});
    try {
      const result=await fn(...names.map(n=>t.objectStore(n)));await done;return result;
    }catch(e){try{t.abort()}catch{}throw e;}
  }
  const key=m=>(m.library?"nas":m.kind)+"/"+m.id;
  const work=m=>(m.library?"nas":m.kind)+"/"+m.work;
  const albumId=m=>m.library?m.collectionId:m.work;
  const sameAlbum=(a,b)=>a.owner===b.owner && a.kind===b.kind && a.library===b.library &&
    Boolean(albumId(a)) && albumId(a)===albumId(b);
  const byTrack=(a,b)=>a.ordinal-b.ordinal || a.title.localeCompare(b.title,"zh-CN",{numeric:true}) || a.id.localeCompare(b.id);
  const rows=(table,owner)=>tx([table],false,s=>read(s.getAll(prefix(owner))));
  function page(table,owner,after,limit,select){
    const range=after ? IDBKeyRange.bound([owner,after],[owner,[]],true) : prefix(owner);
    return tx([table],false,store=>new Promise((resolve,reject)=>{
      const items=[], request=store.openCursor(range);
      request.onerror=()=>reject(request.error);
      request.onsuccess=()=>{
        const cursor=request.result;
        if(!cursor){resolve({items,after:null});return;}
        const item=select(cursor.value);
        if(item){
          if(items.length===limit){resolve({items,after:items[limit-1].key});return;}
          items.push(item);
        }
        cursor.continue();
      };
    }));
  }
  const pendingPage=(owner,after,limit)=>page("points",owner,after,limit,p=>
    p.dirty && {key:p.key,kind:p.kind,title:p.title});
  const partialPage=(owner,after,limit)=>page("items",owner,after,limit,m=>
    m.size!==m.bytes && {key:m.key,title:m.title,bytes:m.bytes,size:m.size,generation:m.generation});
  const item=(owner,key)=>tx(["items"],false,items=>read(items.get([owner,key])));
  function initial(owner,m){
    return {owner,key:work(m),kind:m.kind,work:m.work,library:m.library,title:m.title,...m.progress,dirty:false};
  }
  // IndexedDB enumerates by content key. Persist the batch order before
  // starting a transfer, while there is still room to save the queue.
  const resumeOrder=(a,b)=>(a.queuedAt||0)-(b.queuedAt||0) || (a.queueIndex||0)-(b.queueIndex||0);
  async function schedule(owner,selection,compatible){
    const queuedAt=Date.now();
    return tx(["items","points"],true,async(items,points)=>{
      const jobs=[];
      for(const [queueIndex,m] of selection.entries()){
        const k=key(m);
        let row=await read(items.get([owner,k]));
        if(m.generation && row?.generation!==m.generation)throw Error("这份下载已变化，请刷新后重试。");
        if(!row){
          if(!m.progress)throw Error("下载任务已被移除，请重新选择。");
          row={owner,queuedAt,queueIndex,key:k,id:m.id,kind:m.kind,work:m.work,title:m.title,collection:m.collection,detail:m.detail,ordinal:m.ordinal,series:m.series,
            library:m.library,collectionId:m.collectionId,subtitle:m.subtitle || null,pictureLabel:m.pictureLabel,compatible:!m.library && m.kind==="video" && compatible,bytes:0,size:null,generation:uid()};
          await read(items.add(row));
        }else if(m.library && m.progress && (row.subtitle || null)!==(m.subtitle || null)){
          throw Error("「"+m.title+"」在设备上已有另一种下载版本。如要更换字幕，请先移除这份本机下载。");
        }else if(m.progress && row.work===m.work){
          Object.assign(row,{collectionId:m.collectionId,kind:m.kind,unavailable:false,title:m.title,collection:m.collection,detail:m.detail,ordinal:m.ordinal});
          if("series" in m)row.series=m.series;
          if(!m.generation && row.bytes!==row.size)Object.assign(row,{queuedAt,queueIndex});
          await read(items.put(row));
        }
        if(m.progress){
          const prior=await read(points.get([owner,work(m)]));
          if(!prior || (!prior.dirty && (prior.revision<m.progress.revision || (m.library && prior.workRevision!==m.progress.workRevision))))await read(points.put(initial(owner,m)));
        }
        if(row.bytes!==row.size)jobs.push(row);
      }
      return jobs;
    });
  }
  async function begin(job,head){
    return tx(["items"],true,async items=>{
      const row=await read(items.get([job.owner,job.key]));
      if(row?.generation!==job.generation || row.unavailable)throw Error("下载任务已在其他窗口变更。");
      if(row.size!==null){
        if(row.etag!==head.etag || row.size!==head.size || row.type!==head.type)
          throw Error("服务器媒体版本已变化，请移除这份未完成的下载后重新选择。");
      }else{Object.assign(row,head);await read(items.put(row));}
      return row;
    });
  }
  async function append(row,blob){
    return tx(["items","parts"],true,async(items,parts)=>{
      const current=await read(items.get([row.owner,row.key]));
      if(!current || current.unavailable || current.generation!==row.generation || current.bytes!==row.bytes)throw Error("下载任务已在其他窗口变更。");
      if(!blob.size || current.bytes+blob.size>current.size)throw Error("分片长度无效。");
      await read(parts.add({owner:row.owner,key:row.key,offset:current.bytes,blob}));
      current.bytes+=blob.size;
      if(current.bytes===current.size)current.downloaded=Date.now();
      await read(items.put(current));
      return current;
    });
  }
  // Keep the optional guide beside the first chunk. Older clients can read and delete this download.
  async function guide(m,update){
    return tx(["items","parts"],Boolean(update),async(items,parts)=>{
      const row=await read(items.get([m.owner,m.key]));
      if(row?.generation!==m.generation || row.unavailable || row.bytes!==row.size || (update && update.etag!==row.etag))
        throw Error("下载版本已变化，请核对原件。");
      const chunk=await read(parts.get([m.owner,m.key,0]));
      if(!chunk)throw Error("本机下载不完整。");
      if(update){chunk.guide=update;await read(parts.put(chunk));}
      return chunk.guide;
    });
  }
  // Keep the optional cover with the first chunk. It is removed with the
  // download, and does not inflate item-list reads or change byte offsets.
  async function artwork(m,update){
    return tx(["items","parts"],Boolean(update),async(items,parts)=>{
      const row=await read(items.get([m.owner,m.key]));
      if(row?.generation!==m.generation || row.unavailable || row.bytes!==row.size ||
          (update && update.etag!==row.etag))return null;
      const chunk=await read(parts.get([m.owner,m.key,0]));
      if(!chunk)return null;
      if(update){
        const data=update.art;
        if(data!==null && (typeof data!=="string" || data.length>131072 || !data.startsWith("/9j/")))return null;
        row.artBytes=data?.length || 0;
        chunk.art=data;
        await read(parts.put(chunk));await read(items.put(row));
      }
      return chunk.art || null;
    });
  }
  async function playback(owner,k){
    return tx(["items","parts","points"],false,async(items,parts,points)=>{
      const m=await read(items.get([owner,k]));
      if(!m || m.unavailable || m.bytes!==m.size)throw Error("请先完成下载。");
      const p=await read(points.get([owner,work(m)]));
      if(m.kind==="video" && p?.conflict)throw Error("请先核对这部影片的播放位置。");
      const chunks=await read(parts.getAll(prefix(owner,k)));
      const blob=new Blob(chunks.map(c=>c.blob),{type:m.type});
      if(blob.size!==m.size)throw Error("本机下载不完整，请重新下载。");
      if(m.kind==="video")m.playbackBase=p?.playbackBase;
      return {m,blob,ms:p?.chapter===m.id?(finished(p)?0:p.positionMs):(m.positionMs || 0)};
    });
  }
  async function checkpoint(m,positionMs,durationMs,expected,finished=false){
    return tx(["items","points"],true,async(items,points)=>{
      const latest=await read(items.get([m.owner,m.key]));
      if(latest?.generation!==m.generation || latest.unavailable){
        if(expected)throw Error("这份下载已被移除或更换");
        return;
      }
      const p=await read(points.get([m.owner,work(m)]));
      if(m.kind==="video" && (p?.conflict || m.playbackBase!==p?.playbackBase))
        throw Error("播放位置已变化，请重新打开影片或核对进度。");
      if(expected && (p.conflict || p.chapter!==expected.chapter || p.positionMs!==expected.positionMs || p.durationMs!==expected.durationMs))
        throw Error("收听位置已经变更，请返回离线影音核对");
      if(p.chapter===m.id && p.positionMs===positionMs && p.durationMs===durationMs && Boolean(p.finished)===finished)return;
      latest.positionMs=positionMs;
      latest.openedAt=Date.now();
      await read(items.put(latest));
      Object.assign(p,{chapter:m.id,title:m.title,positionMs,durationMs,finished,dirty:true,stamp:uid(),changedAt:Date.now()});
      await read(points.put(p));
    });
  }
  async function transferState(row,failure){
    await tx(["items"],true,async items=>{
      const current=await read(items.get([row.owner,row.key]));
      if(current?.generation===row.generation && (failure || current.failed))
        await read(items.put({...current,failed:!!failure,failure:failure || ""}));
    });
  }
  // Keep playback separate from the dirty position flag. A player can
  // remain open after sync, and a second tab can have an older dialog.
  const playerPrefix="offline-player/";
  function playerKeys(m){
    const name=(...args)=>playerPrefix+sha256(JSON.stringify([m.owner,...args]));
    const keys=[name("file",m.key)];
    if(albumId(m))keys.push(name("album",m.kind,m.library || "",albumId(m)));
    return keys;
  }
  async function playingKeys(account,items){
    if(!navigator.locks?.query)return [];
    const {held}=await navigator.locks.query();
    const names=new Set(held.filter(l=>l.mode==="shared" && l.name.startsWith(playerPrefix)).map(l=>l.name));
    if(!names.size)return [];
    return items.filter(m=>m && m.owner===account && playerKeys(m).some(key=>names.has(key))).map(m=>m.key);
  }
  // Only take immediately available locks. Never queue a destructive
  // action for the moment a player closes or a different user logs in.
  function withPlayerLocks(m,mode,action){
    if(!navigator.locks?.request)return action();
    const keys=playerKeys(m);
    const enter=i=>i===keys.length?action():
      navigator.locks.request(keys[i],{mode,ifAvailable:true},lock=>lock?enter(i+1):false);
    return enter(0);
  }
  function protectPlayback(m){
    return new Promise((ready,reject)=>{
      withPlayerLocks(m,"shared",()=>new Promise(release=>ready(release))).then(acquired=>{
        if(acquired===false)reject(Error("其他窗口正在管理这份下载，请稍后重试。"));
      },reject);
    });
  }
  function remove(row,cleanOnly=false,partial=false){
    return withPlayerLocks(row,"exclusive",()=>removeUnlocked(row,cleanOnly,partial));
  }
  async function removeUnlocked(row,cleanOnly,partial){
    return tx(["parts","items","points"],true,async(parts,items,points)=>{
      const current=await read(items.get([row.owner,row.key]));
      if(!current || current.generation!==row.generation || row.owner!==owner || !sameLogin() ||
          albumId(current)!==albumId(row) || current.library!==row.library)return false;
      const point=await read(points.get([row.owner,work(current)]));
      if(cleanOnly && (point?.dirty || point?.conflict))return false;
      if(partial){
        if(current.bytes===current.size || current.bytes!==row.bytes || current.size!==row.size ||
          current.etag!==row.etag || offlineMedia.busy())return false;
      }else if(cleanOnly && current.bytes!==current.size)return false;
      await read(parts.delete(prefix(row.owner,row.key)));await read(items.delete([row.owner,row.key]));
      if(point && !point.dirty && !(await read(items.getAll(prefix(row.owner)))).some(m=>work(m)===point.key))
        await read(points.delete([row.owner,point.key]));
      return true;
    });
  }
  const point=(owner,key)=>tx(["points"],false,points=>read(points.get([owner,key])));
  const finished=p=>p.library?Boolean(p.finished):p.durationMs>0 && p.positionMs>=p.durationMs;
  async function availability(owner,key,unavailable,meta,remote){
    return tx(["items"],true,async items=>{
      const row=await read(items.get([owner,key]));
      if(!row)return;
      let changed=Boolean(row.unavailable)!==unavailable;
      if(meta && !unavailable){
        const patch={series:meta.series};
        if(row.library && remote?.collectionId)Object.assign(patch,{
          collectionId:remote.collectionId,collection:meta.collection,ordinal:meta.ordinal
        });
        for(const [k,v] of Object.entries(patch)){
          if(v!==undefined && JSON.stringify(v)!==JSON.stringify(row[k])){row[k]=v;changed=true;}
        }
      }
      if(changed)await read(items.put({...row,unavailable}));
    });
  }
  async function acknowledge(sent,remote,choice,requireCurrent=false){
    await tx(["points"],true,async(points)=>{
      const p=await read(points.get([sent.owner,sent.key]));
      if(requireCurrent && (!p?.dirty || !sent.stamp || p.stamp!==sent.stamp || p.revision!==sent.revision || p.workRevision!==sent.workRevision))
        throw Error("手机上的播放位置已变化，请重新核对。");
      if(!p || p.revision!==sent.revision || p.workRevision!==sent.workRevision)return;
      if(p.library && !remote.durationMs)remote={...remote,durationMs:p.durationMs};
      if(choice==="written" && p.library){
        // Only our own accepted write advances sibling baselines. Another device requires a decision.
        for(const other of await read(points.getAll(prefix(p.owner)))){
          if(other.key!==p.key && other.library===p.library && other.collectionId===p.collectionId &&
              other.workRevision===p.workRevision && !other.conflict){
            other.workRevision=remote.workRevision;await read(points.put(other));
          }
        }
      }
      const same=p.stamp===sent.stamp;
      // Invalidate old players only when a new position is adopted or explicitly chosen.
      if(p.kind==="video" && (requireCurrent || (choice==="pull" && !p.dirty)))p.playbackBase=uid();
      if(choice==="pull"){
        if(p.dirty){p.conflict=remote;}else Object.assign(p,remote);
      }else if(choice==="conflict"){if(p.dirty)p.conflict=remote;}
      else if(choice==="device"){
        if(!same)return;
        p.revision=remote.revision;
        if(p.library){p.workRevision=remote.workRevision;p.collectionId=remote.collectionId;}
        delete p.conflict;
      }else{
        p.revision=remote.revision;
        if(p.library){p.workRevision=remote.workRevision;p.collectionId=remote.collectionId;}
        delete p.conflict;
        if(same){Object.assign(p,remote,{dirty:false});delete p.stamp;}
      }
      await read(points.put(p));
    });
  }
  async function audioPlan(scope){
    const data=await copyGroups.read(scope.owner);
    const group=copyGroups.view(data,scope.group || "");
    return tx(["items","points"],false,async(items,points)=>{
      const first=await read(items.get([scope.owner,(scope.nas?"nas":scope.kind)+"/"+scope.id]));
      if(!first || !group.visible(first) || first.unavailable || first.generation!==scope.gen || first.bytes!==first.size || first.size<=0)
        throw Error("选中的音频尚未下载或已更换");
      const tracks=(await read(items.getAll(prefix(scope.owner)))).filter(m=>
        !m.unavailable && group.visible(m) && sameAlbum(m,first) && m.size>0 && m.bytes===m.size)
        .sort(byTrack);
      const point=await read(points.get([scope.owner,work(first)]));
      if(!point || point.conflict)throw Error("请先核对离线收听进度");
      const trackPoints={};
      if(first.library)for(const m of tracks)trackPoints[m.id]=await read(points.get([scope.owner,work(m)]));
      return {first,tracks,point,byTrack:trackPoints};
    });
  }
  async function storedSlice(m,offset,count,partial=false){
    const part=await tx(["items","parts"],false,async(items,parts)=>{
      const current=await read(items.get([m.owner,m.key]));
      if(current?.generation!==m.generation || current.unavailable || (!partial && current.bytes!==current.size) ||
          offset<0 || offset>current.bytes || (partial && count>current.bytes-offset))throw Error("设备下载已变化，请重新核对。");
      if(!count)return null;
      const range=IDBKeyRange.bound([m.owner,m.key,0],[m.owner,m.key,offset]);
      return (await read(parts.openCursor(range,"prev")))?.value;
    });
    if(!count)return null;
    const start=offset-(part?.offset??0);
    if(!part || start<0 || start>=part.blob.size)throw Error("设备上的影音分片不完整");
    return new Uint8Array(await part.blob.slice(start,start+count).arrayBuffer());
  }
  return {guide,artwork,audioPlan,audioSlice:storedSlice,storedSlice,item,rows,pendingPage,partialPage,resumeOrder,schedule,begin,append,playback,protectPlayback,playingKeys,remove,checkpoint,acknowledge,key,availability,point,sameAlbum,work,transferState,albumId,byTrack,finished};
})();
