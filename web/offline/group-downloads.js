"use strict";

// The saved batch references immutable catalog IDs. File contents and partial
// ranges stay in the usual stores, with their own checks on every write.
const groupDownloads=(()=>{
  const kinds={books:"书籍",comics:"漫画",videos:"影视",music:"音乐",audiobooks:"有声书"};
  const media={videos:"video",music:"music",audiobooks:"audiobook"};
  const kind=m=>m.comic?"comics":m.kind;
  const key=account=>"groupDownload:"+account;
  async function current(account){
    const plan=await readerDeviceSession.readPreference(key(account));
    if(!plan || plan.owner!==account)return null;
    // Older batches counted failures at the back without individual causes.
    if(plan.failed && !plan.items.some(m=>m.issue))
      for(const m of plan.items.slice(-plan.failed))m.issue="failed";
    plan.items.forEach((m,i)=>{m.number??=plan.done+i+1;});
    return plan;
  }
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
  const stale=()=>Error("连读列表已变化，请在离线书房同步后重新选择。");
  async function collect({scope,reading},signal){
    const {owner:account,revision}=reading || scope;
    const rows=[];
    let offset=0,total,group=scope?.view.group;
    do{
      if(signal.aborted || !live(account))throw Error("请重新选择下载。");
      const request=reading?{reading:{owner:account,revision,id:reading.id},offset}:{scope,offset};
      let reply;
      try{reply=await call("/me/organizer/downloads","POST",request,signal);}
      catch(e){
        if(reading && e.status===409)throw stale();
        if(reading && [400,404,422].includes(e.status))throw Error("请先升级家庭库服务端，再补齐连读下载。");
        if(reading && temporaryConnectionError(e))throw Error("请连接家庭库后再补齐下载，已有副本可以继续阅读。");
        throw e;
      }
      if(reply.owner!==account || !Array.isArray(reply.items) || !Number.isSafeInteger(reply.total) ||
        total!==undefined && reply.total!==total || reply.next!==null && !(reply.next>offset))
        throw Error("清单已变化，请返回我的文件重新选择。");
      if(reading){
        if(reply.total!==reading.list.items.length || reply.readingGroup===undefined ||
            offset && group!==reply.readingGroup)throw stale();
        group=reply.readingGroup;
        for(const [i,m] of reply.items.entries()){
          const n=rows.length+i,expected=reading.list.items[n];
          if(m.kind!=="books" || m.id!==expected?.[0] || m.pages!==expected[1])throw stale();
          m.number=n+1;
        }
      }
      total=reply.total;
      rows.push(...reply.items);
      offset=reply.next;
    }while(offset!==null);
    if(rows.length!==total || !total)throw Error("没有可下载的文件。");
    await copyGroups.holdPending(account,rows);
    const [books,files,jobs,space,rule,existing]=await Promise.all([list("books",account),mediaStore.rows("items",account),
      list("jobs",account),downloadBudget.free(true),downloadBudget.current(account),current(account)]);
    if(!live(account) || signal.aborted)throw Error("下载预览已关闭。");
    if(existing)throw Error("还有一批文件未下载完成。请在离线书房先继续或结束这批任务。");
    const shelf=new Map(books.map(b=>[b.id,b])),local=new Map(files.map(m=>[m.key,m]));
    const tasks=new Map(jobs.map(m=>[m.id,m]));
    let completed=0,held=0;
    const items=[];
    for(const m of rows){
      if(m.hidden){held++;continue;}
      if(m.kind==="books"){
        const job=tasks.get(m.id);
        const saved=shelf.get(m.id);
        if((reading || !job) && full(saved,m)){completed++;continue;}
        m.partial=!!job && full(job,m);
        m.conflict=!!job && !m.partial;
        if(reading)m.extend=!!saved && !job;
      }else{
        const saved=local.get(media[m.kind]+"/"+m.id);
        if(saved?.size>0 && saved.bytes===saved.size && !saved.unavailable){completed++;continue;}
        m.partial=!!saved;
        m.remaining=saved?.size?Math.max(0,saved.size-saved.bytes):m.bytes;
      }
      items.push(m);
    }
    const room=downloadBudget.left(rule?.limit,downloadBudget.used(books,jobs,files));
    const available=space.available==null?room:room==null?space.available:Math.min(room,space.available);
    const signature=sha256(JSON.stringify([group,items]));
    return {account,group,items,completed,held,available,room,signature};
  }
  function show(plan,source,ctrl){
    const reading=!!source.reading;
    const omitted=new Set();
    const dialog=$("groupDownload"),form=node("div"),close=node("button","×");
    const top=node("div",null,"batchLine"),heading=node("h2",reading?"补齐连读下载":"下载到本机");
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
    const filtered=()=>plan.items.filter(m=>filters.get(kind(m)).checked);
    const selected=()=>filtered().filter(m=>!omitted.has(m.id) && !(reading && m.conflict));
    function totals(){
      const rows=selected();
      const conflicts=(reading?filtered():rows).filter(m=>m.conflict).length;
      let known=0,unknown=0,partial=0;
      for(const row of rows){
        if(row.partial)partial++;
        const bytes=row.remaining??row.bytes;
        if(bytes>0)known+=bytes;else unknown++;
      }
      summary.textContent="待下载 "+rows.length+" 项"+(known?" · 约 "+size(known):"");
      const byLimit=plan.room!=null && plan.room===plan.available;
      approx.textContent=[unknown && unknown+" 项大小未知",partial && partial+" 项可接续",plan.completed && "已下载 "+plan.completed+" 项",
        plan.held && "已暂缓 "+plan.held+" 项",plan.available!=null && (byLimit?"上限还剩 ":"本机可用约 ")+(plan.available?size(plan.available):"0 B")].filter(Boolean).join(" · ");
      const low=plan.available!==null && plan.available<known;
      hint.textContent=(conflicts?conflicts+" 本书已有不同范围的下载任务，将暂缓处理。":"")+(low?"预计空间不足，可减少选择或"+(byLimit?"在空间管理调整上限。":"腾出空间。"):"")+"按原件和已保存分片估算，排版、封面和转码会改变占用。书籍按整本下载，已有完整副本保留。";
      hint.classList.toggle("batchAlert",low || conflicts>0);
      if(reading)hint.textContent=(conflicts?conflicts+" 本已有其他范围的任务，需单独处理。":"")+
        (low?"预计空间不足，请减少选择或腾出空间。":"")+"按原序号补齐。已有选章副本在整本下载成功后更新，保留进度和笔记。";
      start.disabled=!rows.length || (!reading && rows.length===conflicts);
      if(compatible)compatible.disabled=!filters.get("videos").checked;
      if(layout)layout.disabled=!filters.get("books")?.checked;
    }
    function update(){
      totals();
      const rows=filtered();
      list.replaceChildren();
      let cursor=0;
      function more(){
        const limit=Math.min(cursor+40,rows.length);
        for(;cursor<limit;cursor++){
          const m=rows[cursor],row=node("div");
          if(reading){
            const input=option(row,m.number+" · "+m.title,!m.conflict && !omitted.has(m.id));
            input.disabled=m.conflict;
            input.onchange=()=>{
              if(input.checked)omitted.delete(m.id);else omitted.add(m.id);
              totals();
            };
          }else row.append(node("span",m.title));
          const status=m.conflict?"任务冲突":m.partial?"可续传":m.extend?"补全选章":kinds[kind(m)];
          row.append(node("small",status+" · "+(m.bytes?size(m.bytes):"大小未知")));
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
        const latest=await collect(source,ctrl.signal);
        if(!dialog.open || ctrl.signal.aborted)return;
        if(latest.signature!==plan.signature)throw Error("文件或本机下载已变化，请重新选择。");
        // No titles or query text in the persistent list, including hidden files.
        const items=chosen.map(({id,kind,format,pages,bytes,comic,number},i)=>({id,kind,format,pages,bytes,comic,number:reading?number:i+1}));
        const batch={owner:plan.account,group:plan.group,reading,items,compatible:!!compatible?.checked,
          layout:!!layout?.checked,total:items.length,done:0};
        close.disabled=cancel.disabled=true;
        dialog.oncancel=e=>e.preventDefault();
        const saved=await write(null,batch);
        dialog.close();
        if(live(saved.owner)){
          if(reading && viewName==="reader")tell("已开始补齐下载，可在离线书房查看进度。");
          launch(saved);
        }
      }catch(e){
        if(dialog.open && !ctrl.signal.aborted){
          for(const input of form.querySelectorAll("input"))input.disabled=false;
          close.disabled=cancel.disabled=false;
          update();
          error.textContent=e.message;
        }
      }finally{if(pending===ctrl)pending=null;}
    };
    update();if(!dialog.open)dialog.showModal();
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
    const plan=await collect({scope:request.scope},ctrl.signal);
    if(ctrl.signal.aborted || viewName!=="shelf")return;
    tell();show(plan,{scope:request.scope},ctrl);
  }
  async function complete(reading){
    const dialog=$("groupDownload");
    if(!live(reading.owner) || dialog.open)return;
    if(reading.peer)throw Error("请先在离线书房选择要保留的连读位置。");
    if(active)throw Error("还有一批文件正在下载，请在离线书房查看。");
    const ctrl=previewing=new AbortController();
    const title=node("h2","补齐连读下载"),status=node("p","正在核对连读清单和已有副本…");
    title.id="groupDownloadTitle";
    const close=node("button","取消");
    close.onclick=()=>dialog.close();
    dialog.replaceChildren(title,status,close);
    dialog.oncancel=null;
    dialog.onclose=()=>{
      ctrl.abort();
      if(!dialog.open)dialog.replaceChildren();
      if(previewing===ctrl)previewing=null;
    };
    dialog.showModal();
    const source={reading};
    try{
      const plan=await collect(source,ctrl.signal);
      if(ctrl.signal.aborted || !dialog.open || !live(reading.owner))return;
      if(plan.items.length){
        show(plan,source,ctrl);
        return;
      }
      status.textContent=plan.held?"已暂缓隐藏的项目，其余读物均已下载。":"列表中的读物已全部下载。";
    }catch(e){
      if(ctrl.signal.aborted || !live(reading.owner))return;
      status.textContent=e.message;
    }
    close.textContent="关闭";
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
    const title=node("strong",plan.reading?"补齐连读下载":"分组下载"),line=node("div",null,"batchLine"),bar=node("progress");
    bar.max=plan.total;bar.value=plan.done;
    bar.setAttribute("aria-label","已完成的文件");
    line.append(title,node("span",plan.done+" / "+plan.total));
    if(!active)line.append(button("管理本批",()=>manage(plan)));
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
        await exclusive(plan.owner,()=>write(plan,null));feedback="";await renderShelf();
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
      throw issue("文件已不可用，请检查原件或访问权限。","missing");
    await copyGroups.holdPending(account,res.items);
    if(row.hidden)throw new HiddenDownload();
    if(group && !row.groups.includes(group))throw issue("文件已移出本组。","moved");
    return row;
  }
  async function book(s,m,row){
    const {owner:account,layout}=s.plan,{signal}=s.ctrl;
    if(transfers.has(m.id))throw issue("该书正在单独下载。","busy");
    const series=await seriesQueue.current(account);
    if(series?.items.slice(series.index).some(t=>t.id===m.id))throw issue("请先完成已有的漫画下载任务。","busy");
    const stored=await one("books",account,m.id);
    let job=await one("jobs",account,m.id);
    verify(s);
    if(s.plan.reading && full(stored,m))return;
    if(job && !full(job,m))throw issue("这本书已有不同范围的任务，请先单独处理。","range");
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
    report(s,"正在检查第 "+(m.number || s.plan.done+(s.index || 0)+1)+" 项…");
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
    if(item?.kind!==kind || item.id!==m.id || item.library)throw issue("此影音已不可用。","missing");
    report(s,"正在准备"+kinds[m.kind]+"…");
    await offlineMedia.downloadMember(s.plan.owner,item,s.plan.compatible,s.ctrl,
      (bytes,total)=>report(s,kinds[m.kind]+" · "+size(bytes)+" / "+size(total)));
  }
  // Keep causes, not server messages, file names or locations, in IndexedDB.
  const reasons={
    hidden:"已隐藏 · 恢复显示后再试",moved:"已移出分组 · 重新加入后再试",
    missing:"文件不可用 · 请检查原件和权限",range:"另有不同范围的任务 · 请先处理单本下载",
    limit:"上次超出下载上限 · 调整上限或腾出空间后可重试",
    busy:"已有单独任务 · 请先处理原任务",space:"上次可用空间不足 · 腾出空间后可重试",
    network:"传输中断 · 请联网重试",failed:"上次未完成 · 可单独重试"
  };
  const issue=(message,code)=>Object.assign(Error(message),{issue:code});
  function cause(e){
    if(e.issue)return e.issue;
    if(e instanceof HiddenDownload)return "hidden";
    if(e.name==="QuotaExceededError")return "space";
    if(temporaryConnectionError(e))return "network";
    if(e.status===403 || e.status===404)return "missing";
    return "failed";
  }
  const failures=items=>items.filter(i=>i.issue).length;
  const lockError=()=>Error("其他窗口正在下载这批文件，请先暂停。");
  function exclusive(account,work){
    if(!navigator.locks?.request)return work();
    return navigator.locks.request("offline-group/"+account,{ifAvailable:true},lock=>{
      if(!lock)throw lockError();
      return work();
    });
  }
  async function process(s){
    if(offlineMedia.busy())throw Error("请先暂停正在进行的影音下载。");
    const identity=await identify();
    verify(s);
    if(!identity.online || identity.owner!==s.plan.owner)throw Error("请联网后用原账号继续。");
    s.plan=await write(s.plan,s.plan);
    let last="";
    // A single retry leaves the order and status of every other item intact.
    // In a full pass each failed item moves to the tail exactly once.
    for(let remaining=s.single?1:s.plan.items.length;remaining>0;remaining--){
      verify(s);
      const plan=s.plan,index=s.single?s.index:0;
      const rest=plan.items.slice(),[m]=rest.splice(index,1);
      let done=plan.done,stop=false;
      try{
        await transfer(s,m);
        done++;
      }catch(e){
        verify(s);
        if(e.status===401)throw e;
        const code=cause(e);
        stop=code==="space" || code==="network" || code==="limit";
        rest.splice(s.single || stop?index:rest.length,0,{...m,issue:code});
        last=(code==="limit" || code==="space") && e.issue?e.message:reasons[code];
      }
      verify(s);
      const next=rest.length?{...plan,items:rest,done,failed:failures(rest)}:null;
      const saved=await write(plan,next);
      if(!saved){
        if(active===s && live(plan.owner))tell((plan.reading?"连读下载完成，共 ":"分组下载完成，共 ")+done+" 项。");
        return;
      }
      s.plan=saved;
      if(active!==s)return;
      if(stop || s.single){
        feedback=(last || "此项已下载").replace(/。$/,"")+"。还有 "+saved.items.length+" 项待处理。";
        return;
      }
      render(saved);
      if(remaining%6===0)await renderShelf();
    }
    feedback=s.plan.failed+" 项未完成，可在「管理本批」查看原因。";
  }
  function launch(plan,index){
    if(active || !live(plan.owner))return;
    const s=active={plan,index,single:Number.isInteger(index),ctrl:new AbortController(),detail:"正在核对任务…"};
    feedback="";
    render(plan);
    exclusive(plan.owner,()=>process(s)).catch(e=>{
      if(active===s)feedback=s.ctrl.signal.aborted?"已暂停，已保存的部分可继续使用。":downloadShelf.failure(e);
    }).finally(()=>{
      if(active===s){
        active=null;
        localGroups.recheck();
        renderShelf().catch(e=>tell(e.message,true));
      }
    });
  }
  function manage(initial){
    const dialog=$("groupDownload"),account=initial.owner;
    if(dialog.open || active || !live(account))return;
    let plan=initial,page=0,query,saving=false;
    const alive=()=>dialog.open && live(account) && !lifetime.signal.aborted;
    const lifetime=new AbortController();
    const form=node("div",null,"batchManage"),head=node("div",null,"batchLine");
    const title=node("h2","管理本批"),close=node("button","完成");
    title.id="groupDownloadTitle";
    head.append(title,close);
    const stats=node("p"),filter=node("select"),type=node("select"),refresh=node("button","刷新");
    const controls=node("div",null,"batchFilters"),status=node("small"),rows=node("div",null,"batchPending");
    status.setAttribute("role","status");
    filter.setAttribute("aria-label","按下载状态筛选");
    type.setAttribute("aria-label","按文件类型筛选");
    filter.add(new Option("全部待处理","all"));
    filter.add(new Option("上次未完成","failed"));
    type.add(new Option("全部类型",""));
    for(const [k,label] of Object.entries(kinds))
      if(plan.items.some(m=>kind(m)===k))type.add(new Option(label,k));
    controls.append(filter,type,refresh);
    const pages=node("div",null,"batchLine batchPages");
    const prev=node("button","上一页"),next=node("button","下一页"),jump=node("input"),count=node("span");
    jump.type="number";jump.min="1";jump.inputMode="numeric";
    jump.setAttribute("aria-label","跳到待处理页码");
    pages.append(prev,jump,count,next);
    const note=node("small","移出只改变本批清单。原件、下载分片和已有单项任务都会保留。");
    form.append(head,stats,controls,status,rows,pages,note);
    dialog.replaceChildren(form);
    dialog.oncancel=e=>{if(saving)e.preventDefault();};
    dialog.onclose=()=>{
      lifetime.abort();query?.abort();
      if(!dialog.open)dialog.replaceChildren();
    };
    close.onclick=()=>dialog.close();
    function valid(row,m){
      return row?.kind===m.kind && row.id===m.id && typeof row.hidden==="boolean" &&
        typeof row.available==="boolean" && Array.isArray(row.groups);
    }
    async function labels(list,signal){
      const items=list.map(({kind,id})=>({kind,id}));
      const data=await call("/me/organizer/copies?availability=1&titles=1","POST",{owner:account,items},signal);
      if(data.owner!==account || data.items?.length!==items.length ||
        !data.items.every((r,i)=>valid(r,items[i])))throw Error("清单核对失败。");
      await copyGroups.holdPending(account,data.items);
      return data.items;
    }
    function action(text,fn){
      const b=node("button",text);
      b.onclick=()=>{if(!saving && alive())fn();};
      return b;
    }
    function paint(m,row,part){
      const pos=plan.items.indexOf(m);
      const item=node("article"),tools=node("div",null,"batchChoices");
      const held=row && (row.hidden?"hidden":!row.available?"missing":plan.group && !row.groups.includes(plan.group)?"moved":null);
      const ok=row && !held;
      const heading=ok && row.title || (held?{hidden:"已隐藏的文件",missing:"不可用的文件",moved:"已移出分组"}[held]:"待核对文件");
      const bytes=part?.size || m.bytes;
      const detail=[kinds[kind(m)],bytes && size(bytes),part?.bytes && "已存 "+size(part.bytes)].filter(Boolean);
      const code=held || m.issue;
      const prior={hidden:"此前已隐藏 · 现在可重试",moved:"已重新加入分组 · 现在可重试",
        missing:"上次文件不可用 · 请核对原件后重试"};
      const explanation=ok && prior[code] || reasons[code];
      item.append(node("b",m.number+" · "+heading),node("small",detail.join(" · ")));
      if(explanation)item.append(node("small",explanation,"batchReason"));
      const only=action(m.issue?"重试此项":"只下载此项",()=>{
        dialog.close();
        launch(plan,pos);
      });
      only.disabled=!ok;
      const first=action("移到最前",()=>edit(m,true));
      first.disabled=pos===0;
      const remove=action("移出本批",()=>{
        const ask=node("div",null,"batchChoices");
        const undo=action("取消",()=>{ask.replaceWith(tools);remove.focus();});
        ask.append(undo,action("确认移出",()=>edit(m,false)));
        tools.replaceWith(ask);
        undo.focus();
      });
      tools.append(only,first,remove);
      item.append(tools);
      rows.append(item);
    }
    async function edit(m,promote){
      const items=plan.items.filter(other=>other!==m);
      if(promote)items.unshift(m);
      const updated=items.length?{...plan,items,total:plan.done+items.length,failed:failures(items)}:null;
      saving=true;
      form.inert=true;
      try{
        const saved=await exclusive(account,()=>write(plan,updated));
        if(!alive())return;
        feedback="";
        if(!saved){
          dialog.close();tell("已移出最后一项，本批结束。已保存的内容仍在本机。");
        }else{
          plan=saved;
          if(promote)page=0;
          load(promote?"已移到本批最前。":"已移出本批。");
        }
        render(saved);
      }catch(e){
        if(alive()){
          status.textContent=e.message;
          rows.replaceChildren();
          render(await current(account));
        }
      }finally{form.inert=false;saving=false;}
    }
    async function load(message=""){
      query?.abort();
      const ctrl=query=new AbortController();
      const fresh=()=>alive() && query===ctrl;
      rows.replaceChildren();
      status.textContent="正在核对文件…";
      try{
        const saved=await current(account);
        if(!fresh())return;
        if(!saved || saved.stamp!==plan.stamp){
          dialog.close();render(saved);
          tell("本批已在其他窗口更新，请重新打开查看。");return;
        }
        const filtered=plan.items.filter(m=>(!type.value || type.value===kind(m)) && (filter.value==="all" || m.issue));
        const limit=20,last=Math.max(0,Math.ceil(filtered.length/limit)-1);
        page=Math.max(0,Math.min(last,page));
        pages.hidden=last===0;
        prev.disabled=page===0;next.disabled=page===last;
        jump.value=page+1;jump.max=last+1;count.textContent="/ "+(last+1);
        stats.textContent="已完成 "+plan.done+" 项 · 待处理 "+plan.items.length+" 项 · 上次未完成 "+failures(plan.items)+" 项";
        const list=filtered.slice(page*limit,(page+1)*limit);
        if(!list.length){status.textContent=message+"此筛选下没有待处理项。";return;}
        let offline=false;
        const [names,partials]=await Promise.all([
          labels(list,ctrl.signal).catch(e=>{
            if(!temporaryConnectionError(e))throw e;
            offline=true;return [];
          }),
          Promise.all(list.map(m=>m.kind==="books"?one("jobs",account,m.id):mediaStore.item(account,media[m.kind]+"/"+m.id)))
        ]);
        if(!fresh())return;
        const unknown=names.some(r=>!r.hidden && r.available && !r.title);
        status.textContent=message+(offline?"离线时只显示编号和类型，联网后点刷新。":unknown?
          "服务端未提供部分文件名。":"共 "+filtered.length+" 项 · 编号为加入时的顺序");
        list.forEach((m,i)=>paint(m,names[i],partials[i]));
        rows.scrollTop=0;
      }catch(e){
        if(fresh())status.textContent=downloadShelf.failure(e);
      }
    }
    filter.onchange=type.onchange=()=>{page=0;load();};
    refresh.onclick=()=>load();
    prev.onclick=()=>{page--;load();};
    next.onclick=()=>{page++;load();};
    jump.onchange=()=>{page=(parseInt(jump.value,10)||1)-1;load();};
    jump.onkeydown=e=>{if(e.key==="Enter")jump.blur();};
    // Remove old names before looking them up again, including when another
    // window changes a personal tag or the app returns from the background.
    const update=()=>{
      if(!alive() || saving)return;
      if(document.hidden){query?.abort();query=null;rows.replaceChildren();}
      else load();
    };
    const opts={signal:lifetime.signal};
    window.addEventListener("storage",e=>{if(e.key===copyGroups.notification)update();},opts);
    document.addEventListener("visibilitychange",update,opts);
    window.addEventListener("online",update,opts);
    window.addEventListener("offline",update,opts);
    dialog.showModal();load();
  }
  return {preview,complete,current,render,reset};
})();
