"use strict";

// One private record per instance/member. Only explicit saves travel between
// devices. The layout currently on screen remains a device preference.
const readingPresets=(()=>{
  const slots=["day","night","long"];
  const fields=["paper","size","face","leading","gap","indent","tracking","inset"];
  const path="/me/reading-presets";
  const valid=l=>l && ["paper","warm","green","night"].includes(l.paper) &&
    Number.isInteger(l.size) && l.size>=15 && l.size<=34 &&
    ["serif","sans"].includes(l.face) && [1.55,1.85,2.2].includes(l.leading) &&
    [0,0.4,0.8].includes(l.gap) && [0,2].includes(l.indent) &&
    [0,0.05,0.1].includes(l.tracking) && [0,3,7].includes(l.inset);
  const same=(a,b)=>fields.every(k=>a?.[k]===b?.[k]);
  const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const current=s=>s && state===s && localStorage.getItem("reader.session")===s.token;
  let state, redraw=()=>{}, accountChanged=()=>{};

  function disconnect(){
    if(!state)return;
    clearTimeout(state.retry);
    state=null;
    accountChanged();
    redraw();
  }
  function connect(owner,token,api){
    if(!token || localStorage.getItem("reader.session")!==token)return;
    if(state?.owner===owner && state.token===token){sync();return;}
    disconnect();
    state={owner,token,api,key:"text-presets:"+owner,items:{}};
    accountChanged();
    sync();
  }
  function remoteItems(s,data){
    if(data?.owner!==s.owner || !Array.isArray(data.items))throw Error("账号已变化");
    const items={};
    for(const {slot,revision,layout} of data.items){
      if(!slots.includes(slot) || !/^[a-f0-9]{32}$/.test(revision) || !valid(layout))
        throw Error("排版数据不完整");
      items[slot]={revision,layout};
    }
    return items;
  }
  function merge(local,remote){
    const items={...remote};
    for(const slot of slots){
      const a=local[slot],b=remote[slot];
      if(!a?.pending || same(a.layout,b?.layout))continue;
      const entry={layout:a.layout,revision:a.revision,pending:true};
      if(a.revision!==(b?.revision||""))entry.other=b || {revision:""};
      items[slot]=entry;
    }
    return items;
  }

  // Ignore stale network responses if a second tab edited the local record.
  async function update(s,prior,next){
    const stored=await readerDeviceSession.updatePreference(s.key,old=>{
      if(!current(s) || !equal(old||{},prior))return old;
      return equal(next,prior)?old:next;
    }) || {};
    if(current(s)){
      s.items=stored;
      redraw();
    }
    return equal(stored,next);
  }
  async function request(s,method,body){
    if(!current(s))throw Error("登录已变化");
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),8000);
    try{return remoteItems(s,await s.api(path,method,body,controller.signal));}
    finally{clearTimeout(timer);}
  }
  async function round(s){
    const prior=await readerDeviceSession.readPreference(s.key) || {};
    if(!current(s))return;
    s.items=prior;
    s.ready=true;
    redraw();
    let remote=await request(s,"GET");
    for(const slot of slots){
      const entry=merge(prior,remote)[slot];
      if(!entry?.pending || entry.other)continue;
      try{
        remote=await request(s,"PUT",{owner:s.owner,slot,layout:entry.layout,revision:entry.revision});
      }catch(e){
        if(e.status!==409)throw e;
        remote=await request(s,"GET");
      }
    }
    if(!current(s))return;
    s.offline=false;
    s.legacy=false;
    if(!await update(s,prior,merge(prior,remote)))s.again=true;
  }
  async function sync(){
    const s=state;
    if(!current(s))return;
    if(s.busy){s.again=true;return;}
    clearTimeout(s.retry);
    s.busy=true;
    try{await round(s);}
    catch(e){
      if(!current(s))return;
      s.offline=true;
      s.legacy=e.status===404;
      if(!s.legacy && slots.some(k=>s.items[k]?.pending))
        s.retry=setTimeout(sync,30000);
    }finally{
      s.busy=false;
      if(current(s)){
        redraw();
        if(s.again){s.again=false;sync();}
      }
    }
  }
  // Both writes and conflict decisions must still refer to the version
  // presented when the user opened the confirmation.
  async function save(slot,previous,layout,resolve){
    const s=state;
    if(!current(s) || !s.ready || !slots.includes(slot) || !valid(layout))return false;
    const prior=s.items;
    if(!equal(previous,prior[slot]))return false;
    const next={...prior};
    if(resolve==="server"){
      if(!previous?.other)return false;
      if(previous.other.layout)next[slot]=previous.other;
      else delete next[slot];
    }else{
      const revision=(resolve==="local"?previous?.other:previous)?.revision || "";
      next[slot]={layout,revision,pending:true};
    }
    const saved=await update(s,prior,next);
    if(current(s))sync();
    return current(s) && saved;
  }
  window.addEventListener("online",sync);
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)sync();});
  window.addEventListener("storage",e=>{
    if(e.key==="reader.session" && !current(state))disconnect();
  });
  return {connect,disconnect,sync,save,slots,valid,same,
    watch(draw,changed){redraw=draw;accountChanged=changed;},
    key(name){return current(state)?name+":"+state.owner:null;},
    snapshot(){
      if(!current(state))return {items:{}};
      const {items,ready,offline,legacy}=state;
      return {items,ready,offline,legacy,unavailable:!ready && offline};
    }
  };
})();

function mountReadingPresets(sheet,defaults,read,apply,changed){
  const {slots,same,valid}=readingPresets;
  const titles={day:"日间",night:"夜读",long:"长读"};
  const papers={paper:"纸白",warm:"暖纸",green:"豆绿",night:"深色"};
  const icons={
    day:"M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
    night:"M20.5 14.2A9 9 0 0 1 9.8 3.5a9 9 0 1 0 10.7 10.7Z",
    long:"M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",
    save:"M6 3h12a1 1 0 0 1 1 1v17l-7-5-7 5V4a1 1 0 0 1 1-1ZM9 9h6m-3-3v6"
  };
  const glyph=k=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+icons[k]+'"/></svg>';
  function builtin(slot){
    const data={...defaults(),paper:"paper"};
    if(slot==="night")return {...data,paper:"night",face:"sans",size:data.size+1,inset:3};
    if(slot==="long")return {...data,paper:"warm",size:data.size+2,leading:2.2,gap:0.8,indent:2,inset:3};
    return data;
  }
  function style(slot,item){
    return valid(item?.layout)?item.layout:builtin(slot);
  }
  function summary(data,full=false){
    const text=[papers[data.paper],data.face==="serif"?"宋体":"黑体",data.size+" 号","行距 "+data.leading];
    if(full)text.push("段距 "+data.gap,"字距 "+data.tracking,"缩进 "+data.indent+" 字","边距 "+data.inset+"%");
    return text.join(" · ");
  }
  const el=id=>document.getElementById(id);
  const bar=el("presetBar"),editor=el("presetEditor");
  bar.innerHTML='<div class="presetRow" role="group" aria-label="常用排版">'+
    slots.map(k=>'<button data-preset="'+k+'">'+glyph(k)+titles[k]+'</button>').join("")+
    '<button id="storeType" aria-label="保存为常用排版">'+glyph("save")+'存为</button></div>'+
    '<div class="presetStatus" hidden><span role="status"></span><button hidden></button></div>';
  const store=el("storeType"),status=bar.lastElementChild,resolve=status.lastElementChild;
  let timer,message="",saving=false,view;
  function draw(){
    const {items,ready,offline,legacy,unavailable}=readingPresets.snapshot();
    const current=read();
    for(const button of bar.querySelectorAll("[data-preset]")){
      const slot=button.dataset.preset,layout=style(slot,items[slot]);
      button.title=summary(layout,true);
      button.setAttribute("aria-pressed",String(same(current,layout)));
    }
    const conflict=slots.find(slot=>items[slot]?.other);
    const pending=slots.some(slot=>items[slot]?.pending);
    store.disabled=!ready || saving;
    const label=conflict?titles[conflict]+"有两份修改":pending?
      (legacy?"旧版服务，方案仅保存在本机":offline?"已存本机，联网后同步":"方案同步中…"):
      message || (unavailable?"本机存储不可用，暂时无法保存":!ready?"正在读取本机方案…":"");
    status.hidden=!label;
    status.firstElementChild.textContent=label;
    resolve.hidden=!unavailable && !conflict && !(pending && offline && !legacy);
    resolve.textContent=conflict?"比较":"重试";
    resolve.onclick=()=>conflict?compare(conflict,items[conflict]):readingPresets.sync();
  }
  function notice(text){
    clearTimeout(timer);
    message=text;
    draw();
    timer=setTimeout(()=>{message="";draw();},3600);
  }
  function close(){
    view=null;
    editor.hidden=true;
    editor.replaceChildren();
    bar.hidden=false;
  }
  function back(){
    close();
    sheet.scrollTop=0;
    store.focus({preventScroll:true});
  }
  function panel(title,body){
    bar.hidden=true;
    editor.hidden=false;
    editor.innerHTML='<div class="presetHead"><strong></strong><button>取消</button></div>'+body;
    editor.querySelector("strong").textContent=title;
    editor.querySelector("button").onclick=back;
    editor.querySelector("button").focus({preventScroll:true});
    sheet.scrollTop=0;
    view={};
  }
  async function persist(slot,prior,data,decision){
    if(saving)return;
    saving=true;
    const target=view;
    try{
      const ok=await readingPresets.save(slot,prior,data,decision);
      if(view!==target)return;
      back();
      if(!ok){notice("方案有更新，请重新查看");return;}
      if(decision)apply(data);
      notice(titles[slot]+(decision?"已选用":"已保存"));
    }catch{
      if(view===target){back();notice("本机未能保存，请检查可用空间");}
    }finally{saving=false;draw();}
  }
  function compare(slot,item){
    const local=style(slot,item),remote=style(slot,item.other);
    panel("选择"+titles[slot]+"方案",'<p>两台设备修改了同一方案。选用的版本会同步到其他设备。</p>'+
      '<button class="presetOption" id="useLocalType"><strong>使用本机版</strong><small></small></button>'+
      '<button class="presetOption" id="useRemoteType"><strong>使用服务器版</strong><small></small></button>');
    for(const [id,layout,decision] of [["useLocalType",local,"local"],["useRemoteType",remote,"server"]]){
      const b=el(id);
      b.querySelector("small").textContent=summary(layout,true);
      b.onclick=()=>persist(slot,item,layout,decision);
    }
  }
  store.onclick=()=>{
    const {items}=readingPresets.snapshot(),current=read();
    panel("将当前排版存为",'<p></p><div id="presetOptions"></div>'+
      '<button id="confirmType" disabled>请选择方案</button>');
    editor.querySelector("p").textContent=summary(current,true);
    for(const slot of slots){
      const b=document.createElement("button"),prior=items[slot];
      b.className="presetOption";
      b.dataset.targetPreset=slot;
      b.innerHTML='<strong>'+titles[slot]+'</strong><small></small>';
      b.querySelector("small").textContent=prior?.other?"有冲突，先比较两份修改":summary(style(slot,prior));
      b.title=summary(style(slot,prior),true);
      b.setAttribute("aria-pressed","false");
      b.onclick=()=>{
        if(prior?.other){compare(slot,prior);return;}
        for(const target of el("presetOptions").children)target.setAttribute("aria-pressed",String(target===b));
        const confirm=el("confirmType");
        confirm.disabled=false;
        confirm.textContent=(prior?"替换":"保存为")+"「"+titles[slot]+"」";
        confirm.onclick=()=>persist(slot,prior,current);
      };
      el("presetOptions").append(b);
    }
  };
  for(const button of bar.querySelectorAll("[data-preset]")){
    button.onclick=()=>{
      const slot=button.dataset.preset,item=readingPresets.snapshot().items[slot];
      if(item?.other)compare(slot,item);
      else apply(style(slot,item));
    };
  }
  readingPresets.watch(draw,()=>{
    close();
    message="";
    changed();
  });
  return {draw,close};
}
