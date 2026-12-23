"use strict";

// The saved batch references immutable catalog IDs. File contents and partial
// ranges stay in the usual stores, with their own checks on every write.
const groupDownloads=(()=>{
  const kinds={books:"书籍",comics:"漫画",videos:"影视",music:"音乐",audiobooks:"有声书"};
  const media={videos:"video",music:"music",audiobooks:"audiobook"};
  const kind=m=>m.comic?"comics":m.kind;
  const key=account=>"groupDownload:"+account;
  const current=account=>readerDeviceSession.readPreference(key(account));
  const live=account=>owner===account && sameLogin();
  const size=n=>n>=2**30?(n/2**30).toFixed(2)+" GiB":n>=2**20?(n/2**20).toFixed(1)+" MiB":Math.ceil(n/1024)+" KiB";
  const full=(b,m)=>b?.plan?.first===0 && b.plan.count===m.pages && b.format===m.format;
  let active,feedback="",pending,previewing;
  function reset(){
    active?.ctrl.abort();
    active=null;pending=null;feedback="";
    previewing?.abort();previewing=null;
    $("groupDownload").close();
    $("groupDownload").replaceChildren();
    $("groupTask").replaceChildren();
    $("groupTask").hidden=true;
  }
  async function collect(scope,signal){
    const account=scope.owner;
    const rows=[];
    let offset=0,total;
    do{
      if(signal.aborted || !live(account))throw Error("请重新选择下载。");
      const reply=await call("/me/organizer/downloads","POST",{scope,offset},signal);
      if(reply.owner!==account || !Array.isArray(reply.items) || !Number.isSafeInteger(reply.total) ||
        total!==undefined && reply.total!==total || reply.next!==null && !(reply.next>offset))
        throw Error("清单已变化，请返回我的文件重新选择。");
      total=reply.total;
      rows.push(...reply.items);
      offset=reply.next;
    }while(offset!==null);
    if(rows.length!==total || !total)throw Error("没有可下载的文件。");
    await copyGroups.holdPending(account,rows);
    const [books,files,jobs,estimate,existing]=await Promise.all([list("books",account),mediaStore.rows("items",account),
      list("jobs",account),navigator.storage?.estimate?.().catch(()=>null),current(account)]);
    if(!live(account) || signal.aborted)throw Error("下载预览已关闭。");
    if(existing)throw Error("还有一批文件未下载完成。请先继续或结束这批任务，再回到我的文件选择。");
    const shelf=new Map(books.map(b=>[b.id,b])),local=new Map(files.map(m=>[m.key,m]));
    const tasks=new Map(jobs.map(m=>[m.id,m]));
    let completed=0,held=0;
    const items=[];
    for(const m of rows){
      if(m.hidden){held++;continue;}
      if(m.kind==="books"){
        const job=tasks.get(m.id);
        if(!job && full(shelf.get(m.id),m)){completed++;continue;}
        m.partial=!!job && full(job,m);
        m.conflict=!!job && !m.partial;
      }else{
        const saved=local.get(media[m.kind]+"/"+m.id);
        if(saved?.size>0 && saved.bytes===saved.size && !saved.unavailable){completed++;continue;}
        m.partial=!!saved;
        m.remaining=saved?.size?Math.max(0,saved.size-saved.bytes):m.bytes;
      }
      items.push(m);
    }
    const available=estimate?.quota>0?Math.max(0,estimate.quota-estimate.usage):null;
    const signature=sha256(JSON.stringify(items));
    return {account,items,completed,held,available,signature};
  }
  function show(plan,scope,ctrl){
    const dialog=$("groupDownload"),form=node("div"),close=node("button","×");
    const top=node("div",null,"batchLine"),heading=node("h2","下载到本机");
    heading.id="groupDownloadTitle";
    close.setAttribute("aria-label","关闭下载预览");
    top.append(heading,close);
    const types=node("div",null,"batchTypes"),filters=new Map();
    const summary=node("strong"),approx=node("p"),hint=node("small"),error=node("p");
    const choices=node("div",null,"batchOptions"),start=node("button","开始下载"),cancel=node("button","取消");
    error.setAttribute("role","alert");start.className="batchMain";
    const list=node("div",null,"batchRows"),tools=node("div",null,"batchLine");
    function option(host,label,checked){
      const row=node("label"),box=node("input");
      box.type="checkbox";box.checked=checked;
      row.append(box,document.createTextNode(label));host.append(row);
      return box;
    }
    for(const [k,name] of Object.entries(kinds)){
      const n=plan.items.filter(m=>kind(m)===k).length;
      if(n)filters.set(k,option(types,name+" "+n,true));
    }
    const compatible=filters.has("videos") && option(choices,"下载兼容影片",false);
    const layout=plan.items.some(m=>publicationFormat(m.format)) && option(choices,"包含出版排版",true);
    const selected=()=>plan.items.filter(m=>filters.get(kind(m)).checked);
    function update(){
      const rows=selected();
      const conflicts=rows.filter(m=>m.conflict).length;
      let known=0,unknown=0,partial=0;
      for(const row of rows){
        if(row.partial)partial++;
        const bytes=row.remaining??row.bytes;
        if(bytes>0)known+=bytes;else unknown++;
      }
      summary.textContent="待下载 "+rows.length+" 项"+(known?" · 约 "+size(known):"");
      approx.textContent=[unknown && unknown+" 项大小未知",partial && partial+" 项可接续",plan.completed && "已下载 "+plan.completed+" 项",
        plan.held && "已暂缓 "+plan.held+" 项",plan.available!=null && "本机可用约 "+size(plan.available)].filter(Boolean).join(" · ");
      const low=plan.available!==null && plan.available<known;
      hint.textContent=(conflicts?conflicts+" 本书已有不同范围的下载任务，将暂缓处理。":"")+(low?"预计空间可能不足。":"")+"按原件和已保存分片估算，排版、封面和转码会改变占用。书籍按整本下载，已有完整副本保留。";
      hint.classList.toggle("batchAlert",low || conflicts>0);
      start.disabled=!rows.length || rows.length===conflicts;
      if(compatible)compatible.disabled=!filters.get("videos").checked;
      if(layout)layout.disabled=!filters.get("books")?.checked;
      list.replaceChildren();
      let cursor=0;
      function more(){
        const limit=Math.min(cursor+40,rows.length);
        for(;cursor<limit;cursor++){
          const m=rows[cursor],row=node("div");
          row.append(node("span",m.title),node("small",kinds[kind(m)]+" · "+(m.bytes?size(m.bytes):"大小未知")));
          list.append(row);
        }
        if(cursor<rows.length){
          const b=node("button","显示更多");
          b.onclick=()=>{b.remove();more();};list.append(b);
        }
      }
      more();list.scrollTop=0;
    }
    tools.append(cancel,start);
    form.append(top,summary,approx,types,list,choices,hint,error,tools);
    types.onchange=update;
    dialog.oncancel=null;
    dialog.replaceChildren(form);
    cancel.onclick=close.onclick=()=>dialog.close();
    dialog.onclose=()=>{
      if(dialog.open)return;
      ctrl.abort();dialog.replaceChildren();
      if(previewing===ctrl)previewing=null;
    };
    start.onclick=async()=>{
      if(pending || !dialog.open)return;
      const chosen=selected();
      if(!chosen.length)return;
      pending=ctrl;
      error.textContent="正在核对文件和可见范围…";
      start.disabled=true;
      for(const input of form.querySelectorAll("input"))input.disabled=true;
      try{
        const latest=await collect(scope,ctrl.signal);
        if(!dialog.open || ctrl.signal.aborted)return;
        if(latest.signature!==plan.signature)throw Error("文件或本机下载已变化，请重新选择。");
        // No titles or query text in the persistent list, including hidden files.
        const items=chosen.map(({id,kind,format,pages})=>({id,kind,format,pages}));
        const batch={owner:plan.account,group:scope.view.group,items,compatible:!!compatible?.checked,
          layout:!!layout?.checked,total:items.length,done:0};
        close.disabled=cancel.disabled=true;
        dialog.oncancel=e=>e.preventDefault();
        const saved=await write(null,batch);
        dialog.close();
        if(live(saved.owner))launch(saved);
      }catch(e){
        if(dialog.open && !ctrl.signal.aborted){
          for(const input of form.querySelectorAll("input"))input.disabled=false;
          close.disabled=cancel.disabled=false;
          update();
          error.textContent=e.message;
        }
      }finally{if(pending===ctrl)pending=null;}
    };
    update();dialog.showModal();
  }
  async function preview(nonce,online){
    const code="family.downloadSelection";
    let request;
    try{request=JSON.parse(sessionStorage.getItem(code));}catch{}
    if(request?.nonce===nonce)sessionStorage.removeItem(code);
    if(!request || nonce!==request.nonce || request.scope?.owner!==owner)
      throw Error("请用原账号从「我的文件」重新选择下载。");
    if(!online)throw Error("请联网后从「我的文件」选择下载。");
    tell("正在核对下载清单…");
    const ctrl=previewing=new AbortController();
    const plan=await collect(request.scope,ctrl.signal);
    if(ctrl.signal.aborted || viewName!=="shelf")return;
    tell();show(plan,request.scope,ctrl);
  }
  function write(before,next){
    const account=(before || next).owner;
    return readerDeviceSession.updatePreference(key(account),livePlan=>{
      if(!live(account) || livePlan?.stamp!==before?.stamp)
        throw Error("下载清单已在其他窗口更新，请重新打开离线书房。");
      return next?{...next,stamp:uid()}:null;
    });
  }
  function verify(s){
    if(active!==s || !live(s.plan.owner) || s.ctrl.signal.aborted)throw Error("下载已暂停。");
  }
  function render(plan){
    const panel=$("groupTask");
    if(active)plan=active.plan;
    panel.hidden=!plan || !live(plan.owner);
    panel.replaceChildren();
    if(panel.hidden)return;
    const title=node("strong","分组下载"),line=node("div",null,"batchLine"),bar=node("progress");
    bar.max=plan.total;bar.value=plan.done;
    bar.setAttribute("aria-label","已完成的文件");
    line.append(title,node("span",plan.done+" / "+plan.total));
    const actions=node("div",null,"batchLine");
    const detail=node("small",active?.detail || feedback || "还有 "+plan.items.length+" 项，可以继续下载。");
    detail.id="groupProgress";
    if(active){
      const pause=node("button","暂停本批");
      pause.onclick=()=>{pause.disabled=true;active?.ctrl.abort();};
      actions.append(pause);
    }else{
      actions.append(button("结束本批",async()=>{
        if(active || !confirm("结束这批下载？已保存的内容和单项任务仍留在本机。"))return;
        await write(plan,null);feedback="";await renderShelf();
      }),button(plan.failed?"重试未完成项":"继续本批",()=>launch(plan)));
      actions.lastChild.className="batchMain";
    }
    panel.append(line,bar,detail,actions);
  }
  function report(s,text){
    if(s!==active || !live(s.plan.owner))return;
    s.detail=text;
    const detail=$("groupProgress");
    if(detail)detail.textContent=text;
  }
  async function inspect(s,m){
    const {owner:account,group}=s.plan;
    const request={owner:account,items:[{kind:m.kind,id:m.id}]};
    const path="/me/organizer/copies?availability=1"+(m.kind==="books"?"&comics=1":"");
    const res=await call(path,"POST",request,s.ctrl.signal);
    verify(s);
    const row=res.items[0];
    if(res.owner!==account || row?.id!==m.id || row.kind!==m.kind || row.available!==true)
      throw Error("文件已不可用，请检查原件或访问权限。");
    await copyGroups.holdPending(account,res.items);
    if(row.hidden || group && !row.groups.includes(group))throw new HiddenDownload();
    return row;
  }
  async function book(s,m,row){
    const {owner:account,layout}=s.plan,{signal}=s.ctrl;
    if(transfers.has(m.id))throw Error("该书正在单独下载。");
    const series=await seriesQueue.current(account);
    if(series?.items.slice(series.index).some(t=>t.id===m.id))throw Error("请先完成已有的漫画下载任务。");
    const stored=await one("books",account,m.id);
    let job=await one("jobs",account,m.id);
    verify(s);
    if(job && !full(job,m))throw Error("这本书已有不同范围的任务，请先单独处理。");
    if(!job && full(stored,m))return;
    transfers.set(m.id,s.ctrl);
    try{
      if(!job){
        const detail=await call(route(m.id),"GET",undefined,signal);
        if(!m.pages || detail.format && detail.format!==m.format || detail.pages!=null && detail.pages!==m.pages)
          throw Error("书籍内容已变化，请重新选择。");
        const pdf=m.format==="pdf"?await pdfDownloadInfo(m.id,signal):null;
        const publication=publicationFormat(m.format) && (layout || detail.imagePublication || stored?.assetCount)?
          (await editionManifest(m.id,signal)).manifest:null;
        verify(s);
        job=await beginJob(account,m.id,{title:detail.title,format:m.format},detail,1,m.pages,publication,pdf,
          row.series || undefined,{previous:stored?.gen});
      }
      verify(s);
      await download(job,signal);
      verify(s);
      if(!full(await one("books",account,m.id),m))throw Error("书籍下载尚未完成。");
    }finally{
      if(transfers.get(m.id)===s.ctrl)transfers.delete(m.id);
    }
  }
  async function transfer(s,m){
    verify(s);
    report(s,"正在检查第 "+(s.plan.done+1)+" 项…");
    const row=await inspect(s,m);
    verify(s);
    if(m.kind==="books"){
      report(s,"正在下载书籍或漫画 · "+m.pages+" 页");
      return book(s,m,row);
    }
    const kind=media[m.kind];
    const params=new URLSearchParams({kind,id:m.id});
    const res=await call("/offline/media?"+params,"GET",undefined,s.ctrl.signal);
    verify(s);
    const item=res.items[0];
    if(item?.kind!==kind || item.id!==m.id || item.library)throw Error("此影音已不可用。");
    report(s,"正在准备"+kinds[m.kind]+"…");
    await offlineMedia.downloadMember(s.plan.owner,item,s.plan.compatible,s.ctrl,
      (bytes,total)=>report(s,kinds[m.kind]+" · "+size(bytes)+" / "+size(total)));
  }
  async function process(s){
    if(offlineMedia.busy())throw Error("请先暂停正在进行的影音下载。");
    const identity=await identify();
    verify(s);
    if(!identity.online || identity.owner!==s.plan.owner)throw Error("请联网后用原账号继续。");
    s.plan=await write(s.plan,{...s.plan,failed:0});
    let hidden=0,failed=0,reason="";
    // Move failed entries to the tail. Never retry a permanent error endlessly.
    for(let remaining=s.plan.items.length;remaining>0;remaining--){
      verify(s);
      const plan=s.plan,[m,...rest]=plan.items;
      let done=plan.done;
      try{
        await transfer(s,m);
        done++;
      }catch(e){
        verify(s);
        if(e.name==="QuotaExceededError" || e.temporary || e.status===401 || e.name==="TypeError")throw e;
        rest.push(m);
        if(e instanceof HiddenDownload)hidden++;
        else{failed++;reason=downloadShelf.failure(e);}
      }
      verify(s);
      const next=rest.length?{...plan,items:rest,done,failed:hidden+failed}:null;
      const saved=await write(plan,next);
      if(!saved){
        if(active===s && live(plan.owner))tell("分组下载完成，共 "+done+" 项。");
        return;
      }
      s.plan=saved;
      if(active!==s)return;
      render(saved);
      if(remaining%6===0)await renderShelf();
    }
    feedback=[hidden && hidden+" 项已隐藏或移出分组，恢复后可重试",failed && failed+" 项未完成 · "+reason].filter(Boolean).join("。");
  }
  function launch(plan){
    if(active || !live(plan.owner))return;
    const s=active={plan,ctrl:new AbortController(),detail:"正在核对任务…"};
    feedback="";
    render(plan);
    const work=navigator.locks?.request?
      navigator.locks.request("offline-group/"+plan.owner,{ifAvailable:true},lock=>{
        if(!lock)throw Error("其他窗口正在下载这批文件。");
        return process(s);
      }):process(s);
    work.catch(e=>{
      if(active===s)feedback=s.ctrl.signal.aborted?"已暂停，已保存的部分可继续使用。":downloadShelf.failure(e);
    }).finally(()=>{
      if(active===s){
        active=null;
        localGroups.recheck();
        renderShelf().catch(e=>tell(e.message,true));
      }
    });
  }
  return {preview,current,render,reset};
})();
