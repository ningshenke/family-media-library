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
  const key=m=>m.kind+"/"+m.id;
  const work=m=>m.kind+"/"+m.work;
  const rows=(table,owner)=>tx([table],false,s=>read(s.getAll(prefix(owner))));
  function initial(owner,m){
    return {owner,key:work(m),kind:m.kind,work:m.work,revision:m.progress.revision,
      chapter:m.progress.chapter,positionMs:m.progress.positionMs,durationMs:m.progress.durationMs,dirty:false};
  }
  async function schedule(owner,selection,compatible){
    return tx(["items","points"],true,async(items,points)=>{
      const jobs=[];
      for(const m of selection){
        const k=key(m);
        let row=await read(items.get([owner,k]));
        if(!row){
          if(!m.progress)throw Error("下载任务已被移除，请重新选择。");
          row={owner,key:k,id:m.id,kind:m.kind,work:m.work,title:m.title,collection:m.collection,detail:m.detail,ordinal:m.ordinal,
            compatible:m.kind==="video" && compatible,bytes:0,size:null,generation:uid()};
          await read(items.add(row));
        }else if(m.kind==="music" && m.progress && row.work===m.work){
          Object.assign(row,{title:m.title,collection:m.collection,detail:m.detail,ordinal:m.ordinal});
          await read(items.put(row));
        }
        if(m.progress){
          const prior=await read(points.get([owner,work(m)]));
          if(!prior || (!prior.dirty && prior.revision<m.progress.revision))await read(points.put(initial(owner,m)));
        }
        if(row.bytes!==row.size)jobs.push(row);
      }
      return jobs;
    });
  }
  async function begin(job,head){
    return tx(["items"],true,async items=>{
      const row=await read(items.get([job.owner,job.key]));
      if(row?.generation!==job.generation)throw Error("下载任务已在其他窗口变更。");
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
      if(!current || current.generation!==row.generation || current.bytes!==row.bytes)throw Error("下载任务已在其他窗口变更。");
      if(!blob.size || current.bytes+blob.size>current.size)throw Error("分片长度无效。");
      await read(parts.add({owner:row.owner,key:row.key,offset:current.bytes,blob}));
      current.bytes+=blob.size;
      await read(items.put(current));
      return current;
    });
  }
  // Keep the optional guide beside the first chunk. Older clients can read and delete this download.
  async function guide(m,update){
    return tx(["items","parts"],Boolean(update),async(items,parts)=>{
      const row=await read(items.get([m.owner,m.key]));
      if(row?.generation!==m.generation || row.bytes!==row.size || (update && update.etag!==row.etag))
        throw Error("下载版本已变化，请核对原件。");
      const chunk=await read(parts.get([m.owner,m.key,0]));
      if(!chunk)throw Error("本机下载不完整。");
      if(update){chunk.guide=update;await read(parts.put(chunk));}
      return chunk.guide;
    });
  }
  async function playback(owner,k){
    return tx(["items","parts","points"],false,async(items,parts,points)=>{
      const m=await read(items.get([owner,k]));
      if(!m || m.bytes!==m.size)throw Error("请先完成下载。");
      const chunks=await read(parts.getAll(prefix(owner,k)));
      const blob=new Blob(chunks.map(c=>c.blob),{type:m.type});
      if(blob.size!==m.size)throw Error("本机下载不完整，请重新下载。");
      const p=await read(points.get([owner,work(m)]));
      return {m,blob,ms:p?.chapter===m.id?p.positionMs:(m.positionMs || 0)};
    });
  }
  async function checkpoint(m,positionMs,durationMs,expected){
    return tx(["items","points"],true,async(items,points)=>{
      const latest=await read(items.get([m.owner,m.key]));
      if(latest?.generation!==m.generation){
        if(expected)throw Error("这份下载已被移除或更换");
        return;
      }
      const p=await read(points.get([m.owner,work(m)]));
      if(expected && (p.conflict || p.chapter!==expected.chapter || p.positionMs!==expected.positionMs || p.durationMs!==expected.durationMs))
        throw Error("收听位置已经变更，请返回离线影音核对");
      if(p.chapter===m.id && p.positionMs===positionMs && p.durationMs===durationMs)return;
      latest.positionMs=positionMs;
      await read(items.put(latest));
      Object.assign(p,{chapter:m.id,title:m.title,positionMs,durationMs,dirty:true,stamp:uid()});
      await read(points.put(p));
    });
  }
  async function remove(row){
    return tx(["parts","items","points"],true,async(parts,items,points)=>{
      const current=await read(items.get([row.owner,row.key]));
      if(!current || current.generation!==row.generation)return;
      await read(parts.delete(prefix(row.owner,row.key)));await read(items.delete([row.owner,row.key]));
      const point=await read(points.get([row.owner,work(row)]));
      if(point && !point.dirty && !(await read(items.getAll(prefix(row.owner)))).some(m=>work(m)===point.key))
        await read(points.delete([row.owner,point.key]));
    });
  }
  async function acknowledge(sent,remote,choice){
    await tx(["points"],true,async(points)=>{
      const p=await read(points.get([sent.owner,sent.key]));
      if(!p || p.revision!==sent.revision)return;
      const same=p.stamp===sent.stamp;
      if(choice==="pull"){
        if(p.dirty){p.conflict=remote;}else Object.assign(p,remote);
      }else if(choice==="conflict"){if(p.dirty)p.conflict=remote;}
      else if(choice==="device"){
        if(!same)return;
        p.revision=remote.revision;delete p.conflict;
      }else{
        p.revision=remote.revision;delete p.conflict;
        if(same){Object.assign(p,remote,{dirty:false});delete p.stamp;}
      }
      await read(points.put(p));
    });
  }
  async function audioPlan(scope){
    return tx(["items","points"],false,async(items,points)=>{
      const first=await read(items.get([scope.owner,scope.kind+"/"+scope.id]));
      if(!first || first.generation!==scope.gen || first.bytes!==first.size || first.size<=0)
        throw Error("选中的音频尚未下载或已更换");
      const tracks=(await read(items.getAll(prefix(scope.owner)))).filter(m=>
        m.kind===first.kind && m.work===first.work && m.size>0 && m.bytes===m.size)
        .sort((a,b)=>a.ordinal-b.ordinal || a.title.localeCompare(b.title,"zh-CN",{numeric:true}) || a.id.localeCompare(b.id));
      const point=await read(points.get([scope.owner,work(first)]));
      if(!point || point.conflict)throw Error("请先核对离线收听进度");
      return {first,tracks,point};
    });
  }
  async function audioSlice(m,offset,count){
    const part=await tx(["items","parts"],false,async(items,parts)=>{
      const current=await read(items.get([m.owner,m.key]));
      if(current?.generation!==m.generation || current.bytes!==current.size)throw Error("音频下载已更改");
      if(!count)return null;
      const range=IDBKeyRange.bound([m.owner,m.key,0],[m.owner,m.key,offset]);
      return (await read(parts.openCursor(range,"prev")))?.value;
    });
    if(!count)return null;
    const start=offset-(part?.offset??0);
    if(!part || start<0 || start>=part.blob.size)throw Error("设备上的音频分片不完整");
    return new Uint8Array(await part.blob.slice(start,start+count).arrayBuffer());
  }
  return {guide,audioPlan,audioSlice,rows,schedule,begin,append,playback,remove,checkpoint,acknowledge,key};
})();
