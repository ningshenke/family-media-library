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
  function save(previous,next) {
    const account=(previous || next).owner;
    return transaction(["plans"],"readwrite",async ({plans})=>{
      const live=await read(plans.get(account));
      if (account!==owner || !sameLogin() || live?.stamp!==previous?.stamp)
        throw Error("下载队列已变化，请重新打开离线书房。");
      if (!next) return read(plans.delete(account));
      const value={...next,stamp:uid()};
      await read(plans.put(value));
      return value;
    },database());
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
    const title=node("h2",item.series.title);
    const label=node("p",(running?"下载中":"等待继续")+" · 已完成 "+(plan.index-(plan.skipped||0))+" / "+plan.items.length+" · "+item.series.label);
    const meter=node("progress");
    meter.max=plan.items.length;
    meter.value=plan.index;
    meter.setAttribute("aria-label","整组下载进度");
    const detail=node("p",running ? "正在准备图页，请保持页面打开" : failure || "继续时会沿用已保存的分片。");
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
      if (plan.items.length>plan.index+1)
        box.lastElementChild.append(button("跳过本话",async()=>{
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
      await offlineSeries.bind([stored],new Map([[id,series]]));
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
      await download(job,signal);
      verify(s);
      const result=await one("books",owner,id);
      if (!complete(result,item)) throw Error("下载任务发生变化，请重新继续。");
      await offlineSeries.bind([result],new Map([[id,series]]));
    } finally {
      if (transfers.get(id)===s.ctrl) transfers.delete(id);
    }
  }
  async function process(s) {
    try {
      while (s.plan) {
        verify(s);
        const plan=s.plan;
        render(plan);
        const item=plan.items[plan.index];
        await transfer(s,item);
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
        if (!s.plan && active===s) tell("漫画已下载 "+(index-(plan.skipped||0))+" 项。"+
          (plan.skipped ? "已跳过 "+plan.skipped+" 项。" : ""));
      }
    } catch(e) {
      if (active===s) failure=s.ctrl.signal.aborted ? "已暂停，可以继续。" :
        e.name==="QuotaExceededError" ? "设备空间不足，腾出空间后可继续。" : "下载中断 · "+e.message;
    } finally {
      if (active===s) {
        active=null;
        await renderShelf();
      }
    }
  }
  async function start(previous,items) {
    if (active) throw Error("请先暂停当前下载。");
    const plan=await save(previous,previous || {owner,items,index:0});
    if (owner!==plan.owner || !sameLogin()) return;
    failure="";
    active={plan,ctrl:new AbortController()};
    process(active).catch(e=>tell(e.message,true));
  }
  return {current,owns,complete,reset,render,progress,start};
})();
