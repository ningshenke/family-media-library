"use strict";

// Keep the plan separate so that an older client can still open its v2 book
// database. Original bytes, checksums, generations and drafts stay in that vault.
const seriesQueue = (() => {
  let opening, active, failure="";
  function database() {
    if (!opening) opening = new Promise((resolve,reject)=>{
      const req=indexedDB.open("reader-rs-series-queue",1);
      req.onupgradeneeded=()=>req.result.createObjectStore("plans",{keyPath:"owner"});
      req.onerror=()=>{opening=null;reject(req.error);};
      req.onsuccess=()=>{
        const db=req.result;
        db.onversionchange=()=>{db.close();opening=null;};
        resolve(db);
      };
    });
    return opening;
  }
  const current=account=>transaction(["plans"],"readonly",s=>read(s.plans.get(account)),database());
  const owns=(plan,id)=>plan?.items[plan.index]?.id===id;
  const complete=comicCopyComplete;
  // String keys are reserved for live queues. Array keys let us consume a
  // selection and create its queue in one transaction without a DB upgrade.
  const draftKey=(account,key,scope)=>[account,"issueSelection",key,scope];
  const expired=d=>d && (!Number.isFinite(d.updated) || Date.now()-d.updated>=30*86400000);
  function checkDraft(account,record,expected){
    if(account!==owner || !sameLogin())throw Error("已切换账号，请重新打开书房。");
    if(record?.stamp!==expected || expired(record))
      throw Error("选择已过期或在其他窗口更新，请关闭后重开。");
  }
  function selections(account){
    return transaction(["plans"],"readwrite",async ({plans})=>{
      const entries=await read(plans.getAll(prefix(account,"issueSelection")));
      const found=new Map();
      for(const row of entries){
        if(expired(row))await read(plans.delete(row.owner));
        else found.set(row.owner[2]+"/"+row.owner[3],row);
      }
      return found;
    },database());
  }
  function selectDraft(account,key,scope){
    return transaction(["plans"],"readwrite",async ({plans})=>{
      const id=draftKey(account,key,scope);
      const row=await read(plans.get(id));
      if(expired(row)){await read(plans.delete(id));return;}
      return row;
    },database());
  }
  function saveDraft(account,key,scope,expected,data){
    return transaction(["plans"],"readwrite",async ({plans})=>{
      const id=draftKey(account,key,scope);
      checkDraft(account,await read(plans.get(id)),expected);
      if(!data.rows.length){await read(plans.delete(id));return;}
      const value={...data,owner:id,stamp:uid(),updated:Date.now()};
      await read(plans.put(value));
      return value;
    },database());
  }
  function save(previous,next,draft) {
    const account=(previous || next).owner;
    return transaction(["plans"],"readwrite",async ({plans})=>{
      const live=await read(plans.get(account));
      if (account!==owner || !sameLogin() || live?.stamp!==previous?.stamp)
        throw Error("下载队列已变化，请重新打开离线书房。");
      if (!next) return read(plans.delete(account));
      if(draft){
        const id=draftKey(account,draft.key,draft.scope);
        checkDraft(account,await read(plans.get(id)),draft.stamp);
        if(draft.stamp)await read(plans.delete(id));
      }
      const value={...next,stamp:uid()};
      await read(plans.put(value));
      return value;
    },database());
  }
  // Resume by immutable book ID. Never fill a gap with the new occupant of
  // the same issue number. The copies endpoint also works for standalone PDFs.
  async function copies(account,items,revision,signal,order){
    const path="/me/organizer/copies"+(order?"?comics=1":"");
    const data=await call(path,"POST",{owner:account,revision,
      items:items.map(item=>({kind:"books",id:item.id}))},signal);
    if(data.owner!==account || typeof data.revision!=="string" ||
      !Array.isArray(data.items) || data.items.length!==items.length ||
      data.items.some((r,i)=>r.kind!=="books" || r.id!==items[i].id || typeof r.hidden!=="boolean"))
      throw Error("分话状态无法核对，请重新同步。");
    await copyGroups.holdPending(account,data.items);
    return data;
  }
  async function inspect(identity,items,signal){
    const rows=[];
    let revision;
    if(identity.organizerVersion>=1){
      for(let i=0;i<items.length;i+=256){
        const reply=await copies(identity.owner,items.slice(i,i+256),revision,signal,true);
        if(revision!==undefined && revision!==reply.revision)throw Error("分组已变化，请重新继续。");
        revision=reply.revision;
        rows.push(...reply.items);
      }
    }
    // Older services omit the series field. So do ambiguous placements.
    // For those, only accept the chosen directory or a single exact ID match.
    const unresolved=new Set(items.filter((item,i)=>!rows[i]?.hidden && rows[i]?.series===undefined)
      .map(item=>item.id));
    const matches=new Map();
    if(unresolved.size){
      const catalog=offlineSeries.groups(await call("/comic-series?offline=1","GET",undefined,signal));
      for(const group of catalog)for(const item of group.items){
        if(!unresolved.has(item.id))continue;
        if(!matches.has(item.id))matches.set(item.id,[]);
        matches.get(item.id).push(item);
      }
    }
    const groups=new Map(),held=[];
    for(const [i,item] of items.entries()){
      const row=rows[i];
      let series=row?.series;
      if(row?.hidden){
        held.push({...item,hold:"hidden"});
        continue;
      }
      if(series===undefined){
        const candidates=matches.get(item.id) || [];
        const selected=candidates.length===1 ? candidates[0] :
          candidates.find(c=>c.series.key===item.series.key);
        if(selected?.format===item.format)series=selected.series;
      }
      if(series!==null && (!series || series.pages!==item.pages || !Number.isSafeInteger(series.order) ||
        series.order<0 || typeof series.title!=="string" || typeof series.label!=="string" ||
        !/^[a-f0-9]{64}$/.test(series.key))){
        held.push({...item,hold:"unavailable"});
        continue;
      }
      const key=series?.key ?? item.id;
      if(!groups.has(key))groups.set(key,[]);
      // Retain the old descriptor for older shells, but never publish it for
      // a standalone file or treat it as an active directory.
      groups.get(key).push({...item,hold:null,standalone:series===null,series:series ?? item.series});
    }
    const ready=[];
    for(const group of groups.values()){
      group.sort((a,b)=>a.series.order-b.series.order);
      ready.push(...group);
    }
    return {revision,items:ready.concat(held)};
  }
  function heldText(items){
    const hidden=items.filter(item=>item.hold==="hidden").length;
    const other=items.filter(item=>item.hold==="unavailable").length;
    return [hidden && hidden+" 项已隐藏",other && other+" 项无法确认原件或归属"].filter(Boolean).join("，");
  }
  async function changed(account,item,revision,signal){
    if(revision===undefined)return false;
    const reply=await copies(account,[item],undefined,signal,false);
    return reply.revision!==revision || reply.items[0].hidden;
  }
  const binding=item=>item.standalone?null:item.series;
  // A verified partial job can outlive the queue that created it.
  async function reviewSingle(job,identity,signal){
    const result=await inspect(identity,[{...job,pages:job.plan.count}],signal);
    const item=result.items[0];
    if(item.hold)throw Error(heldText(result.items)+"，请恢复后再继续。");
    return async()=>{
      if(await changed(identity.owner,item,result.revision,signal))throw Error("分组已变化，请重新继续。");
      return binding(item);
    };
  }
  const recheck=Symbol("organizer changed");
  async function refresh(s){
    s.checking=true;
    render(s.plan);
    const identity=await identify();
    verify(s);
    const plan=s.plan;
    if(identity.owner!==plan.owner)throw Error("下载账号已变化。");
    const result=await inspect(identity,plan.items.slice(plan.index),s.ctrl.signal);
    verify(s);
    const items=plan.items.slice(0,plan.index).concat(result.items);
    s.plan=await save(plan,{...plan,items});
    s.revision=result.revision;
    s.checking=false;
    if(s.revision!==undefined)localGroups.recheck();
  }
  async function confirmItem(s,item){
    const stamp=s.plan.stamp;
    const live=await current(s.plan.owner);
    verify(s);
    if(live?.stamp!==stamp)throw Error("其他页面已调整队列，请刷新后再继续。");
    if(await changed(s.plan.owner,item,s.revision,s.ctrl.signal))throw recheck;
    verify(s);
    return binding(item);
  }
  function reset() {
    active?.ctrl.abort();
    active=null;
    failure="";
    $("seriesTask").hidden=true;
    $("seriesTask").replaceChildren();
  }
  function render(plan) {
    const box=$("seriesTask");
    box.hidden=!plan;
    box.replaceChildren();
    if (!plan) return;
    const item=plan.items[plan.index];
    const running=!!active;
    const checking=active?.checking;
    const display=running && !checking && !item.hold;
    const title=node("h2",display && !item.standalone ? item.series.title : "漫画下载");
    const status=checking ? "正在核对目录" : running ? "下载中" : "等待继续";
    const name=item.standalone ? "独立文件" : item.series.label;
    const label=node("p",status+" · 已完成 "+(plan.index-(plan.skipped||0))+" / "+plan.items.length+
      (display?" · "+name:""));
    const meter=node("progress");
    meter.max=plan.items.length;
    meter.value=plan.index;
    meter.setAttribute("aria-label","整组下载进度");
    const held=heldText(plan.items.slice(plan.index));
    const hint=held ? held+"。恢复后点「继续下载」，或结束队列并保留已传分片。" :
      "继续时会核对原来选中的文件，按最新话序接着下载。";
    const detail=node("p",checking ? "正在检查话序和隐藏状态…" :
      running ? "正在准备图页，请保持页面打开" : failure || hint);
    if (running) {active.meter=meter;active.detail=detail;}
    box.append(title,label,meter,detail);
    if (running) {
      const pause=node("button","暂停下载");
      pause.onclick=()=>active?.ctrl.abort();
      actions(box,pause);
    } else {
      actions(box,button("继续下载",()=>start(plan)),button("结束队列",async()=>{
        if (!confirm("结束剩余下载？已完成的内容和未完成的单话任务都会保留。")) return;
        await save(plan,null);
        failure="";
        await renderShelf();
      }));
      if (!item.hold && plan.items.length>plan.index+1)
        box.lastElementChild.append(button("跳过本话",async()=>{
          if(!confirm("跳过上次任务中的「"+(item.standalone?"独立文件":item.series.label)+"」？未完成的分片将保留。"))return;
          const next=await save(plan,{...plan,index:plan.index+1,skipped:(plan.skipped||0)+1});
          await start(next);
        }));
    }
  }
  function progress(job,assets) {
    if (!owns(active?.plan,job.id)) return renderShelf();
    const {meter,detail,plan}=active;
    if (!meter || viewName!=="shelf") return;
    const count=job.assetCount || 0;
    meter.value=plan.index+assets/Math.max(1,count);
    detail.textContent=(job.pdfSource?"PDF 分片 ":"图页 ")+assets+" / "+count+" · 请保持页面打开";
  }
  function verify(s) {
    if (s!==active || s.ctrl.signal.aborted || !sameLogin() || owner!==s.plan.owner)
      throw Error("下载已暂停。");
  }
  async function transfer(s,item) {
    const {id,format,series,pages}=item;
    const signal=s.ctrl.signal;
    if (transfers.has(id)) throw Error("本话正在单独下载，请等待完成。");
    const stored=await one("books",owner,id);
    verify(s);
    if (complete(stored,item)) {
      const currentSeries=await confirmItem(s,item);
      await offlineSeries.bind([stored],new Map([[id,currentSeries]]),()=>s===active && !signal.aborted);
      return;
    }
    let job=await one("jobs",owner,id);
    verify(s);
    if (job && !complete(job,item)) throw Error("已有不同下载范围的任务。请跳过本话或结束队列后处理该任务。");
    if (!job) {
      const detail=await call(route(id),"GET",undefined,signal);
      if ((detail.pages!=null && detail.pages!==pages) || (detail.format && detail.format!==format))
        throw Error("分话已变化，请重新选择。");
      const source=format==="pdf" ? await pdfDownloadInfo(id,signal) : null;
      verify(s);
      job=await beginJob(owner,id,{format,title:detail.title || series.label},detail,1,pages,null,source,series);
    }
    verify(s);
    if (transfers.has(id)) throw Error("本话正在单独下载。");
    transfers.set(id,s.ctrl);
    try {
      await download(job,signal,()=>confirmItem(s,item));
      verify(s);
      const result=await one("books",owner,id);
      if (!complete(result,item)) throw Error("下载任务发生变化，请重新继续。");
      // The publication transaction attached the reviewed directory.
    } finally {
      if (transfers.get(id)===s.ctrl) transfers.delete(id);
    }
  }
  async function process(s) {
    const account=s.plan.owner;
    let done;
    try {
      let retries=0;
      await refresh(s);
      while (s.plan) {
        verify(s);
        const plan=s.plan;
        const item=plan.items[plan.index];
        if(item.hold)break;
        render(plan);
        try{
          await confirmItem(s,item);
          await transfer(s,item);
          retries=0;
        }catch(e){
          if(e!==recheck)throw e;
          if(++retries>3)throw Error("分组仍在变化，请稍后继续。");
          await refresh(s);
          continue;
        }
        verify(s);
        if(!s.artChecked){
          s.artChecked=true;
          // Read the current choice even for a queue resumed on another day.
          const stored=await one("books",plan.owner,item.id);
          if(stored)try{await offlineSeries.refresh([stored],s.ctrl.signal);}
          catch(e){if(e.status===401)throw e;}
          verify(s);
        }
        const index=plan.index+1;
        s.plan=await save(plan,index===plan.items.length ? null : {...plan,index});
        if (s.plan && (index===1 || index%5===0)) await renderShelf();
        if (!s.plan && active===s) done="漫画已下载 "+(index-(plan.skipped||0))+" 项。"+
          (plan.skipped ? "已跳过 "+plan.skipped+" 项。" : "");
      }
    } catch(e) {
      if (active===s) failure=s.ctrl.signal.aborted ? "已暂停，可以继续。" :
        e.issue?e.message:e.name==="QuotaExceededError" ? "设备空间不足，腾出空间后可继续。" : "下载中断 · "+e.message;
    } finally {
      if (active===s) {
        active=null;
        // The user may disconnect as soon as success appears. Allow the
        // final shelf refresh to persist this issue's directory first.
        await renderShelf();
        if(done && !active && owner===account && sameLogin() && viewName==="shelf")tell(done);
      }
    }
  }
  async function start(previous,items,draft) {
    if (active) throw Error("请先暂停当前下载。");
    const plan=await save(previous,previous || {owner,items,index:0},draft);
    if (owner!==plan.owner || !sameLogin()) return;
    failure="";
    active={plan,ctrl:new AbortController()};
    process(active).catch(e=>tell(e.message,true));
  }
  return {current,reviewSingle,complete,reset,render,progress,start,selections,selectDraft,saveDraft};
})();
