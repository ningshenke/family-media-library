"use strict";

// Only the installed Android reader can supply this port, scoped to one selected old download.
const bookTransfer=(()=>{
  let port, sequence=0, selected, generation, connect;
  const waiting=new Map();
  const ready=new Promise(resolve=>{connect=resolve;});
  addEventListener("message",e=>{
    if(e.source || e.data!=="family-book-transfer-v1" || !e.ports[0] || port)return;
    port=e.ports[0];
    port.onmessage=msg=>{
      const reply=JSON.parse(msg.data), done=waiting.get(reply.seq);
      if(done)done(reply);
    };
    connect();
  });
  const check=(signal)=>{
    if(signal?.aborted || !sameLogin())throw Error("下载已暂停。");
  };
  function request(op,input,signal){
    check(signal);
    const seq=++sequence;
    return new Promise((resolve,reject)=>{
      function stop(){finish({error:"下载已暂停。"});}
      function finish(reply){
        clearTimeout(timer);signal?.removeEventListener("abort",stop);waiting.delete(seq);
        if(reply.error || !sameLogin())reject(Error(reply.error || "账号已切换。"));else resolve(reply.result);
      }
      const timer=setTimeout(()=>finish({error:"读取旧地址的下载超时。"}),45000);
      waiting.set(seq,finish);signal?.addEventListener("abort",stop,{once:true});
      try {port.postMessage(JSON.stringify({seq,op,input,owner,tag:sha256(sessionToken)}));}
      catch(e){finish({error:e.message});}
    });
  }
  async function start(){
    let timer;
    try {await Promise.race([ready,new Promise((_,fail)=>{timer=setTimeout(()=>fail(Error("请从连接页选择旧地址的电子书下载。")),15000);})]);}
    finally {clearTimeout(timer);}
    selected=await request("bookTask",{});
    const s=selected, path=route(s.id), detail=await call(path);
    const format=detail.format ?? (await call("/books")).find(b=>b.id===s.id)?.format;
    if(format!==s.format || Boolean(detail.imagePublication)!==s.images ||
        (s.order!==null && sha256(JSON.stringify(detail.pageOrder))!==s.order) ||
        !Number.isSafeInteger(s.first) || !Number.isSafeInteger(s.count) || s.first<0 || s.count<1 ||
        s.first+s.count>detail.pages || ((s.layout || s.pdf) && (s.first!==0 || s.count!==detail.pages)))
      throw Error("新书房的页序或下载范围已变化，请重新选择范围。");
    if(format==="pdf" && !s.pdf && !detail.pdf?.reflow)
      throw Error("新书房中的扫描件需要下载 PDF 原件，请重新选择下载。");
    const book={id:s.id,format,title:detail.title};
    const planMatches=j=>j.format===format && j.plan.first===s.first && j.plan.count===s.count &&
      (j.plan.numbers?sha256(JSON.stringify(j.plan.numbers)):null)===s.order &&
      Boolean(j.pdfSource)===s.pdf && Boolean(publicationFormat(format) && j.assetCount)===s.layout;
    let job=await one("jobs",owner,s.id);
    if(job && !planMatches(job))throw Error("新地址已有其他范围或格式的任务，请先在离线书房处理。");
    if(!job || s.completed){
      const prior=await one("books",owner,s.id);
      if(prior){
        if(!planMatches(prior))throw Error("新地址已有不同范围或格式的完整下载，请先在离线书房核对。");
        tell("新地址已有这份完整下载，可以直接打开。");return;
      }
      if(job && !job.movedDownload)throw Error("新地址已有下载任务，请先到离线书房继续或取消。");
    }
    if(!job){
      const publication=s.layout?(await editionManifest(s.id)).manifest:null;
      const pdf=s.pdf?await pdfDownloadInfo(s.id):null;
      check();
      // Reject a new destination copy published during the manifest check.
      job=await beginJob(owner,s.id,book,detail,s.first+1,s.first+s.count,publication,pdf,undefined,{previous:undefined});
    }
    if(!job.movedDownload){
      job=await transaction(["jobs"],"readwrite",async ({jobs})=>{
        const live=await read(jobs.get([job.owner,job.id]));
        if(live?.gen!==job.gen)throw Error("下载任务已更新，请重新选择。");
        live.movedDownload=true;
        await read(jobs.put(live));
        return live;
      });
    }
    generation=job.gen;
    launchDownload(job);
  }
  const using=j=>selected && j.id===selected.id && j.gen===generation;
  async function pages(job,numbers,signal){
    const cached=new Map();
    if(using(job)){
      const overlap=numbers.filter(n=>indexOfPage(job.plan,n)<selected.cursor);
      for(let i=0;i<overlap.length;i+=16){
        const data=await request("bookPages",{numbers:overlap.slice(i,i+16)},signal);
        for(const p of data.items)cached.set(p.page,p);
      }
    }
    return cached;
  }
  // A second interruption can leave a prefix at the new address. Verify it against the
  // current server as well, including when the user resumes from the ordinary offline shelf.
  async function verifyDestination(job,signal){
    const key=[job.owner,job.id,job.gen];
    const guard=async jobs=>{
      check(signal);
      const live=await read(jobs.get(key.slice(0,2)));
      if(live?.gen!==job.gen || live.cursor!==job.cursor || live.assetCursor!==job.assetCursor)
        throw Error("下载任务已变化，请重新继续。");
      return live;
    };
    let pageBytes=0;
    for(let first=0;first<job.cursor;first+=64){
      const numbers=Array.from({length:Math.min(64,job.cursor-first)},(_,i)=>numberAt(job.plan,first+i));
      const rows=await transaction(["pages"],"readonly",({pages})=>
        Promise.all(numbers.map(n=>read(pages.get([...key,n])))));
      const cached=new Map(rows.filter(p=>typeof p?.text==="string" && sha256(p.text)===p.sha256).map(p=>[p.number,p]));
      const verified=await verifiedPages(job,numbers,cached,signal);
      pageBytes+=verified.reduce((sum,p)=>sum+p.bytes,0);
      const fixes=verified.filter(p=>cached.get(p.page)?.sha256!==p.sha256);
      if(fixes.length)await transaction(["jobs","pages"],"readwrite",async ({jobs,pages})=>{
        await guard(jobs);
        for(const p of fixes)await read(pages.put({owner:job.owner,id:job.id,gen:job.gen,number:p.page,text:p.text,sha256:p.sha256}));
      });
    }
    let assetBytes=0, checked=0;
    if(job.pdfSource){
      // The entire PDF, including retained ranges, is hashed before publication.
      const current=await pdfDownloadInfo(job.id,signal);
      if(current.length!==job.pdfSource.length)throw Error("PDF 原件已变化，请重新下载。");
      assetBytes=job.assetBytes;checked=job.assetCursor;
    }else if(job.assetCursor){
      let edition;
      if(publicationFormat(job.format)){
        const saved=(await one("assets",...key,-1))?.publication;
        edition=await editionManifest(job.id,signal,saved?.version || 1,Array.isArray(saved?.embeddedFonts));
        if(JSON.stringify(edition.manifest)!==JSON.stringify(saved))throw Error("出版清单已变化，请放弃此次任务后重新下载。");
      }
      for(;checked<job.assetCursor;checked++){
        const row=await one("assets",...key,checked);
        if(!row?.blob || sha256(await row.blob.arrayBuffer())!==row.checksum)break;
        const path=edition?publicationPath(edition.root,edition.manifest,edition.manifest.files[checked]):
          route(job.id)+"/comic/"+numberAt(job.plan,checked);
        if(!await currentAsset(path,row.checksum,row.blob.type,signal))break;
        assetBytes+=row.blob.size;
      }
    }
    await transaction(["jobs","assets"],"readwrite",async ({jobs,assets})=>{
      const live=await guard(jobs);
      if(checked<live.assetCursor){
        await read(assets.delete(IDBKeyRange.bound([...key,checked],[...key,[]])));
        live.assetCursor=checked;
      }
      if(live.assetCount)live.assetBytes=assetBytes;
      live.bytes=pageBytes+assetBytes;
      await read(jobs.put(live));
    });
  }
  function currentAsset(path,checksum,type,signal){
    return call(path,"HEAD",undefined,signal,r=>
      r.headers.get("x-reader-sha256")===checksum && r.headers.get("content-type")?.toLowerCase()===type);
  }
  async function asset(job,index,path,type,signal,pdfLength){
    if(!using(job) || index>=selected.assets || (job.pdfSource && job.ignoreMovedPdf))return null;
    const meta=await request("bookAsset",{index},signal);
    if(!/^[0-9a-f]{64}$/.test(meta.checksum) || !Number.isSafeInteger(meta.size) || meta.size<0 ||
        meta.size>256*1024*1024 || (type && meta.type!==type))return null;
    if(pdfLength!==undefined){
      if(meta.size!==pdfLength || job.pdfSource.chunk!==selected.chunk)return null;
    }else{
      if(!await currentAsset(path,meta.checksum,meta.type,signal))return null;
    }
    const bytes=new Uint8Array(meta.size);
    for(let offset=0;offset<meta.size;){
      const {data}=await request("bookSlice",{index,offset,checksum:meta.checksum},signal);
      if(!data)throw Error("旧地址的下载已变化。");
      const chunk=atob(data);
      if(!chunk.length || chunk.length>bytes.length-offset)throw Error("旧地址的资源分片无效。");
      for(let i=0;i<chunk.length;i++)bytes[offset+i]=chunk.charCodeAt(i);
      offset+=chunk.length;
    }
    return sha256(bytes)===meta.checksum?{bytes,checksum:meta.checksum,type:meta.type}:null;
  }
  return {start,pages,asset,verifyDestination};
})();
