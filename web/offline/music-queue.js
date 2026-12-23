"use strict";

// The UI and the network-disabled Android audio service share this code.
// Store permutations of one exact set, never media URLs or track grants.
const offlineMusic=(()=>{
  const modes={order:"顺序播放",shuffle:"随机播放",one:"单曲循环",all:"列表循环"};
  function valid(order,size){
    return Array.isArray(order) && order.length===size && new Set(order).size===size &&
      order.every(n=>Number.isInteger(n) && n>=0 && n<size);
  }
  async function open(tracks,group,grouped){
    const first=tracks[0];
    if(!first || tracks.some(m=>m.owner!==first.owner || m.kind!=="music" || m.library))
      throw Error("请选择本机音乐。");
    const context=JSON.stringify([first.owner,group,grouped?null:first.work]);
    const key="musicQueue:"+sha256(context);
    const signature=offlinePlaylist.signature(group,tracks);
    const stored=await readerDeviceSession.readPreference(key);
    const size=tracks.length;
    const original=tracks.map((_,i)=>i);
    let version=stored?.version;
    let order=original,manual=original,mode="order";
    if(stored?.signature===signature && Object.hasOwn(modes,stored.mode) &&
       valid(stored.order,size) && valid(stored.manual,size)){
      ({order,manual,mode}=stored);
    }
    let pending=null;
    function state(){
      return {mode,tracks:order.map(i=>tracks[i]),signature};
    }
    function edit(action){
      if(pending)throw Error("正在保存，请稍后再试。");
      pending=save(action).finally(()=>{pending=null;});
      return pending;
    }
    async function save({op,current,track,target}){
      const find=id=>order.findIndex(i=>tracks[i].id===id);
      const at=find(current);
      if(at<0)throw Error("当前歌曲已变化。");
      let next=order.slice(),base=manual,style=mode;
      if(op==="reset"){
        next=base=original;
        style="order";
      }else if(op==="mode" && Object.hasOwn(modes,target)){
        style=target;
        if(target==="shuffle"){
          // Visit every other song once, including songs before the starting one.
          next.splice(at,1);
          for(let i=next.length-1;i>0;i--){
            const j=Math.floor(Math.random()*(i+1));
            [next[i],next[j]]=[next[j],next[i]];
          }
          next.unshift(order[at]);
        }else next=manual;
      }else{
        const from=find(track);
        const to=op==="next"?at+Number(from>at):op==="up"?from-1:op==="down"?from+1:op==="move"?find(target):-1;
        if(from<0 || to<0 || to>=size || op==="next" && from===at)throw Error("请重新选择歌曲。");
        next.splice(to,0,...next.splice(from,1));
        base=next;
        if(mode==="shuffle" || mode==="one" && op==="next")style="order";
      }
      const saved=await readerDeviceSession.updatePreference(key,prior=>{
        if(prior?.version!==version)throw Error("另一窗口已更新队列，请重新打开播放。");
        return {signature,order:next,manual:base,mode:style,version:crypto.getRandomValues(new Uint32Array(4)).join("-")};
      });
      ({order,manual,mode,version}=saved);
      return state();
    }
    return {state,edit,settle:()=>pending};
  }
  function neighbor(queue,id,step,auto=false){
    const {mode,tracks}=queue;
    const at=tracks.findIndex(t=>t.id===id);
    if(at<0)return;
    if(auto && mode==="one")return tracks[at];
    const i=at+step;
    return tracks[mode==="all"?(i+tracks.length)%tracks.length:i];
  }
  return {open,neighbor,modes};
})();

// The live player keeps its audio element when the user edits the queue.
function offlineQueueView(queue,track,play,live){
  const root=node("div",null,"mixControls"),title=node("p",null,"playlistIndex");
  const mode=node("select"),open=button("播放队列",()=>{draw(track.id);dialog.showModal();reveal(track.id);});
  mode.setAttribute("aria-label","播放模式");
  for(const [key,name] of Object.entries(offlineMusic.modes))mode.add(new Option(name,key));
  const dialog=node("dialog",null,"mixDialog"),header=node("div"),list=node("div",null,"mixTracks");
  const info=node("small"),search=node("input"),notice=node("p"),nav=node("div");
  search.type="search";search.placeholder="输入序号、歌名或专辑名";
  search.setAttribute("aria-label","搜索播放队列");
  info.setAttribute("role","status");notice.setAttribute("role","status");
  dialog.setAttribute("aria-label","播放队列");
  const close=button("×",()=>dialog.close());
  close.setAttribute("aria-label","关闭播放队列");
  const restore=button("恢复原顺序",()=>edit({op:"reset"}));
  header.append(node("h2","播放队列"),restore,close);
  const here=button("当前播放",()=>{search.value="";draw(track.id);reveal(track.id);});
  const filters=node("div");
  filters.append(search,here);
  const more=button("显示更多",()=>{limit+=60;draw();});
  dialog.append(header,filters,info,list);
  const settings=node("div");
  settings.append(mode,open);
  root.append(title,nav,settings,notice,dialog);
  let editing=false,expanded=null,limit=60,drag;
  function button(label,fn){
    const b=node("button",label);
    b.type="button";b.onclick=fn;
    return b;
  }
  function controls(){
    mode.value=queue.mode;
    const index=queue.tracks.findIndex(t=>t.id===track.id);
    title.textContent=queue.name+(queue.album?" · ":" · 分组连播 ")+(index+1)+" / "+queue.tracks.length;
    nav.replaceChildren();
    for(const step of [-1,1]){
      const target=offlineMusic.neighbor(queue,track.id,step);
      const control=button(step===1?"下一首":"上一首",()=>jump(target));
      control.disabled=!target || target.id===track.id;
      nav.append(control);
    }
    open.textContent="播放队列 · "+queue.tracks.length;
  }
  async function jump(item){
    if(!live() || editing)return;
    dialog.close();
    await play(item);
  }
  async function edit(action){
    if(!live() || editing)return;
    editing=true;mode.disabled=true;notice.textContent="";
    try{
      const result=await queue.music.edit({...action,current:track.id});
      if(!live())return;
      Object.assign(queue,result);
      expanded=null;
      controls();
      if(dialog.open){
        const id=action.track || track.id;
        search.value="";draw(id);reveal(id);
        info.textContent=(action.op==="reset"?"已恢复原顺序":action.op==="next"?"已排到下一首":"已调整顺序")+" · "+offlineMusic.modes[queue.mode];
      }
    }catch(e){
      mode.value=queue.mode;
      (dialog.open?info:notice).textContent=e.message;
    }finally{editing=false;mode.disabled=false;}
  }
  function reveal(id){
    const row=Array.from(list.children).find(r=>r.dataset.track===id);
    row?.scrollIntoView({block:"nearest"});
  }
  function draw(focus){
    const fold=s=>String(s||"").normalize("NFKC").toLocaleLowerCase().replace(/\s/g,"");
    const key=fold(search.value),tracks=queue.tracks;
    const current=tracks.findIndex(t=>t.id===track.id);
    const fragment=document.createDocumentFragment();
    if(focus)limit=Math.max(limit,tracks.findIndex(t=>t.id===focus)+1);
    let count=0;
    tracks.forEach((m,i)=>{
      if(key && String(i+1)!==key && !fold(m.title+" "+m.collection).includes(key))return;
      if(++count>limit)return;
      const row=node("div",null,"mixRow"),active=i===current;
      row.dataset.track=m.id;
      if(active)row.setAttribute("aria-current","true");
      const handle=node("span",String(i+1),"mixGrip");
      handle.title=key?"清空搜索后可拖动":"拖动调序";
      if(!key)handle.onpointerdown=e=>{
        if(!e.isPrimary || e.button!==0 || editing)return;
        handle.setPointerCapture(e.pointerId);
        drag={row,id:m.id,handle};
        row.classList.add("moving");
      };
      const start=button("",()=>jump(m));
      start.append(node("strong",m.title),node("small",(active?"当前曲目 · ":"")+(m.collection||"本机音乐")));
      const menu=button("•••",()=>{expanded=expanded===m.id?null:m.id;draw();reveal(m.id);});
      menu.setAttribute("aria-label","管理曲目 · "+m.title);
      menu.setAttribute("aria-expanded",String(expanded===m.id));
      row.append(handle,start,menu);
      if(expanded===m.id){
        const actions=node("div");
        for(const [op,label] of [["next","下一首播放"],["up","上移"],["down","下移"]]){
          if(op==="up" && !i || op==="down" && i===tracks.length-1 || op==="next" &&
            (active || i===current+1 && queue.mode!=="one"))continue;
          actions.append(button(label,()=>edit({op,track:m.id})));
        }
        row.append(actions);
      }
      fragment.append(row);
    });
    more.hidden=count<=limit;
    fragment.append(more);
    list.replaceChildren(fragment);
    info.textContent=key?"找到 "+count+" 首，调序按完整列表计算":"拖动序号调序，点 ••• 安排下一首。仅保存在本机。";
  }
  list.onpointermove=e=>{
    if(!drag || !drag.handle.hasPointerCapture(e.pointerId))return;
    drag.target?.classList.remove("landing");
    const rect=list.getBoundingClientRect();
    if(e.clientY<rect.top+26)list.scrollTop-=16;
    if(e.clientY>rect.bottom-26)list.scrollTop+=16;
    const target=document.elementFromPoint(e.clientX,e.clientY)?.closest(".mixRow");
    drag.target=target!==drag.row && list.contains(target)?target:null;
    drag.target?.classList.add("landing");
  };
  function cancel(){
    drag?.target?.classList.remove("landing");
    drag?.row.classList.remove("moving");
    drag=null;
  }
  list.onpointerup=e=>{
    if(!drag || !drag.handle.hasPointerCapture(e.pointerId))return;
    const {target,id}=drag;
    cancel();
    if(target)edit({op:"move",track:id,target:target.dataset.track});
  };
  list.onlostpointercapture=list.onpointercancel=cancel;
  search.oninput=()=>{limit=60;expanded=null;draw();list.scrollTop=0;};
  mode.onchange=()=>edit({op:"mode",target:mode.value});
  dialog.onclose=()=>{cancel();search.value="";expanded=null;list.replaceChildren();};
  controls();
  return root;
}
