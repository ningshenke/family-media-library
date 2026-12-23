"use strict";

// The limit covers downloaded payload bytes. The OS and the browser may
// have less space than the member chose. Neither estimate is a reservation.
const downloadBudget=(()=>{
  const unit=1024*1024;
  const key=account=>"downloadBudget:"+account;
  const current=account=>readerDeviceSession.readPreference(key(account));
  const live=account=>account && account===owner && sameLogin();
  const size=n=>n===0?"0 B":n<1024?n+" B":n<unit?Math.ceil(n/1024)+" KiB":
    n<1024*unit?(n/unit).toFixed(1)+" MiB":(n/(1024*unit)).toFixed(2)+" GiB";
  const sum=items=>items.reduce((total,m)=>total+(m.bytes||0),0);
  let next=0,native=null,cache,platform,edit;
  const probes=new Map();
  function receive(message,port){
    if(message.type==="available"){
      native=message.storage?port:null;
      platform=null;
    }
    if(message.type!=="storage")return false;
    probes.get(message.request)?.(message.free);
    return true;
  }
  function device(){
    if(!native)return null;
    const request=++next;
    return new Promise(resolve=>{
      const finish=value=>{
        probes.delete(request);
        clearTimeout(timer);
        resolve(Number.isSafeInteger(value) && value>=0?value:null);
      };
      const timer=setTimeout(()=>finish(null),1200);
      probes.set(request,finish);
      try{native.postMessage(JSON.stringify({type:"storage",request}));}
      catch{finish(null);}
    });
  }
  async function free(force=false){
    if(!force && platform && performance.now()-platform.time<4000)return platform;
    const [space,disk]=await Promise.all([
      navigator.storage?.estimate?.().catch(()=>null),device()
    ]);
    const site=Number.isFinite(space?.quota) && space.quota>0 && Number.isFinite(space.usage)?
      Math.max(0,space.quota-space.usage):null;
    const available=site==null?disk:disk==null?site:Math.min(site,disk);
    platform={time:performance.now(),available,disk,site};
    return platform;
  }
  function used(books,jobs,media){
    return sum(books)+sum(jobs)+sum(media);
  }
  async function measure(account){
    const [books,jobs,media]=await Promise.all([list("books",account),list("jobs",account),mediaStore.rows("items",account)]);
    return used(books,jobs,media);
  }
  const left=(limit,bytes)=>limit?Math.max(0,limit-bytes):null;
  const describe=s=>[s.disk!=null?"设备可用约 "+size(s.disk):"",s.site!=null?"站点可用约 "+size(s.site):""]
    .filter(Boolean).join(" · ") || "设备未提供剩余空间";
  function shortage(need,room,manual){
    const more=size(Math.max(1,need-room));
    const message=manual?"超出下载上限约 "+more+"，请在空间管理调高上限或腾出空间。":
      "可用空间还差约 "+more+"，请腾出空间后继续。";
    return Object.assign(Error(message),{name:"QuotaExceededError",issue:manual?"limit":"space"});
  }
  function checkAccount(account){
    if(!live(account))throw Error("当前账号已切换，下载已暂停。");
  }
  // A HEAD response has the actual byte count for this version, including
  // transcodes. Keep all finished ranges and check only the unreceived tail.
  async function check(account,bytes){
    checkAccount(account);
    if(!bytes)return;
    const [rule,space]=await Promise.all([current(account),free(true)]);
    if(rule?.limit){
      const count=await measure(account);
      const room=left(rule.limit,count);
      if(bytes>room)throw shortage(bytes,room,true);
    }
    if(space.available!=null && bytes>space.available)throw shortage(bytes,space.available,false);
    checkAccount(account);
  }

  // Book and media payloads live in different databases. Reserve the next
  // write in a shared IndexedDB transaction, including on HTTP origins
  // without Web Locks. A killed WebView cannot strand a reservation forever.
  const held=rule=>(rule?.held || []).filter(r=>r.expires>Date.now());
  async function reserve(account,bytes){
    for(let i=0;i<15;i++){
      const rule=await current(account);
      if(!rule?.limit)return null;
      const inflight=held(rule);
      const cached=cache?.stamp===rule.stamp && !rule.held.length;
      let count=cached?cache.bytes:await measure(account);
      // User cleanup and publishing a replacement can only reduce the
      // previous total. Recount before declining a write.
      if(cached && count+bytes>rule.limit)count=await measure(account);
      const room=left(rule.limit,count+sum(inflight));
      if(bytes>room){
        if(inflight.length && i<14){await new Promise(r=>setTimeout(r,40));continue;}
        throw shortage(bytes,room,true);
      }
      const token=uid(),stamp=uid();
      const result=await readerDeviceSession.updatePreference(key(account),now=>{
        checkAccount(account);
        if(now?.stamp!==rule.stamp)return now;
        return {...now,stamp,held:[...inflight,{token,bytes,expires:Date.now()+30000}]};
      });
      if(result?.stamp===stamp)return {token,stamp,total:count+bytes};
    }
    throw Error("其他下载正在写入，请稍后继续。");
  }
  async function store(account,bytes,commit){
    checkAccount(account);
    if(!bytes)return commit();
    const space=await free();
    if(space.available!=null && bytes>space.available)throw shortage(bytes,space.available,false);
    const claim=await reserve(account,bytes);
    let ok=false;
    try{
      checkAccount(account);
      const result=await commit();
      ok=!!result;
      return result;
    }finally{
      if(claim){
        const stamp=uid();
        const saved=await readerDeviceSession.updatePreference(key(account),now=>{
          if(!now?.held.some(r=>r.token===claim.token))return now;
          return {...now,stamp,held:now.held.filter(r=>r.token!==claim.token),
            sequential:claim.stamp===now.stamp && !now.held.some(r=>r.token!==claim.token)};
        }).catch(()=>null);
        if(ok && saved?.stamp===stamp && saved.sequential)cache={stamp,bytes:claim.total};
      }
    }
  }
  async function summary(account,bytes,mediaError){
    const [rule,space]=await Promise.all([current(account),free(true)]);
    if(!live(account))return;
    const limit=rule?.limit;
    const label=limit?"上限 "+size(limit)+(mediaError?"":" · 剩余 "+size(left(limit,bytes))):"未设置上限";
    $("budgetEdit").textContent="下载上限 · "+label.replace(/^上限 /,"")+"  ›";
    $("budgetEdit").disabled=!!mediaError;
    if(mediaError)$("budgetEdit").textContent="影音记录不可用，请重开空间管理";
    return describe(space);
  }
  const factor=()=>$("budgetUnit").value==="GiB"?unit*1024:unit;
  function preview(){
    if(!edit)return;
    const n=$("budgetAmount").valueAsNumber,amount=n*factor();
    const hint=$("budgetPlan");
    const valid=Number.isSafeInteger(n) && Number.isSafeInteger(amount) && n>0;
    $("budgetSave").disabled=!valid;
    hint.textContent=!valid?"请输入正整数。":amount<=edit.bytes?
      "现有内容已达到这个上限。暂停新增下载，保留现有内容。":
      "按此上限还可保存 "+size(amount-edit.bytes)+"。";
    if(valid && edit.free!=null && amount-edit.bytes>edit.free)
      hint.textContent+=" 实际可用空间更少。";
  }
  async function open(){
    const account=owner;
    checkAccount(account);
    const [rule,space,bytes]=await Promise.all([current(account),free(true),measure(account)]);
    if(!live(account) || !$("spaceDialog").open)return;
    edit={account,bytes,free:space.available,revision:rule?.revision};
    const amount=rule?.limit || 1024*unit;
    $("budgetUnit").value=amount%(1024*unit)?"MiB":"GiB";
    $("budgetAmount").value=amount/factor();
    $("budgetOff").disabled=!rule?.limit;
    $("budgetNow").textContent="已计入 "+size(bytes)+" · "+describe(space);
    preview();
    $("budgetDialog").showModal();
  }
  async function save(limit){
    if(!edit || (limit!==0 && (!Number.isSafeInteger(limit) || limit<unit)))return;
    const {account,revision}=edit;
    try{
      const result=await readerDeviceSession.updatePreference(key(account),prior=>{
        checkAccount(account);
        if(prior?.revision!==revision)throw Error("上限已在其他窗口更新，请重新打开设置。");
        return {limit,stamp:uid(),revision:uid(),held:held(prior)};
      });
      if(!live(account))return;
      $("budgetDialog").close();
      await summary(account,await measure(account));
      $("spaceInfo").textContent=result.limit?"已保存下载上限。暂停的任务可以手动继续。":"已取消下载上限。";
    }catch(e){
      if(live(account))$("budgetPlan").textContent=e.name==="QuotaExceededError"?"空间不足，设置未保存。":e.message;
    }
  }
  function reset(){
    edit=cache=platform=null;
    $("budgetDialog").close();
    $("budgetNow").textContent=$("budgetPlan").textContent=$("budgetAmount").value="";
  }
  function init(){
    $("budgetEdit").onclick=()=>run(open);
    $("budgetBack").onclick=()=>$("budgetDialog").close();
    $("budgetDialog").onclose=()=>{if(!$("budgetDialog").open)edit=null;};
    $("budgetAmount").oninput=$("budgetUnit").onchange=preview;
    $("budgetOff").onclick=()=>run(()=>save(0));
    $("budgetForm").onsubmit=e=>{
      e.preventDefault();
      run(()=>save($("budgetAmount").valueAsNumber*factor()));
    };
  }
  // A preview is advisory. The shared reservation still checks actual
  // payload bytes for every write, including resumed and partial issues.
  async function previewSpace(account){
    const [rule,space]=await Promise.all([current(account),free(true)]);
    const allowance=rule?.limit ? left(rule.limit,await measure(account)) : null;
    checkAccount(account);
    return {available:space.available,allowance};
  }
  return {check,store,receive,current,free,used,left,summary,init,reset,previewSpace};
})();
