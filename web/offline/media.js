"use strict";

const offlineMedia=(()=>{
  let nativePort=null,nativeAudio=false;
  const kindName={video:"影片",music:"音乐",audiobook:"有声书"};
  let supportsUsage=false,nextProbe=0;
  const usageProbes=new Map();
  async function protectedAudio(account,items){
    const tracks=items.filter(m=>m?.owner===account && m.kind!=="video");
    const protectedKeys=new Map();
    if(!supportsUsage || !tracks.length || !live(account))return protectedKeys;
    const request=++nextProbe;
    const anchors=await new Promise(resolve=>{
      const finish=reply=>{clearTimeout(timer);usageProbes.delete(request);resolve(reply);};
      const timer=setTimeout(()=>finish(null),1800);
      usageProbes.set(request,finish);
      try{nativePort.postMessage(JSON.stringify({type:"usage",owner:account,tag:sha256(sessionToken),request}));}
      catch{finish(null);}
    });
    if(!live(account))return protectedKeys;
    // A paused Media3 session may still need the next file, or its last checkpoint.
    const active=anchors?.map(a=>tracks.find(m=>m.key===a.key && m.generation===a.generation));
    if(!active || active.some(m=>!m)){
      for(const m of tracks)protectedKeys.set(m.key,"暂时无法确认后台播放状态，请重新打开");
    }else for(const m of tracks){
      if(active.some(a=>a.key===m.key || mediaStore.sameAlbum(a,m)))
        protectedKeys.set(m.key,"后台收听中，请先停止播放");
    }
    return protectedKeys;
  }
  const mb=value=>(value/1048576).toFixed(1)+" MiB";
  const stamp=ms=>{const n=Math.floor((ms||0)/1000);return Math.floor(n/60)+":"+String(n%60).padStart(2,"0")};
  let generation=0,searchRequest=0,next=null,playing=null,transfer=null,syncingMedia=null;
  let pending=[],lastSave=Promise.resolve(),chosen=new Map(),syncAgain=false;
  const live=who=>who && who===owner && sameLogin();
  const status=text=>{$("mediaStatus").textContent=text;};
  const nativeFor=m=>nativeAudio && m.kind!=="video" && (!m.library || navigator.userAgent.includes("FamilyNasOffline/1"));
  const nasPath=m=>"/nas/"+encodeURIComponent(m.library)+"/files/"+encodeURIComponent(m.id || m.work);
  function control(label,fn){
    const b=node("button",label);
    b.onclick=()=>Promise.resolve().then(fn).catch(e=>status(e.message));
    return b;
  }
  function audioHeading(player){
    const m=player.m, music=m.kind==="music";
    const row=node("div",null,"savedAudio");
    const art=node("span",null,"savedSleeve");
    art.setAttribute("aria-hidden","true");
    art.classList.toggle("spoken",!music);
    const copy=node("div");
    copy.append(node("small",music?"离线音乐":"离线有声书"),node("h2",m.title));
    if(m.collection && m.collection!==m.title)copy.append(node("p",m.collection));
    row.append(art,copy);
    if(m.artBytes)mediaStore.artwork(m).then(data=>{
      if(!data || playing!==player || !live(m.owner))return;
      const img=new Image();
      img.alt="";
      img.onload=()=>{
        if(playing===player && live(m.owner) && row.isConnected)art.append(img);
      };
      img.src="data:image/jpeg;base64,"+data;
    }).catch(()=>{});
    return row;
  }
  function playerStop(save=true,keepScreen=null){
    const player=playing;
    if(!player)return;
    if(save)storePosition();
    playing=null;
    player.view?.destroy(!!keepScreen);
    player.el.pause();player.el.removeAttribute("src");player.el.load();URL.revokeObjectURL(player.url);
    for(const url of player.subtitleUrls)URL.revokeObjectURL(url);
    for(const child of [...$("mediaNow").children])if(child!==keepScreen)child.remove();
  }
  const probes=new Set();
  function cancelProbes(){for(const probe of probes)probe.abort();}
  function reset(){
    filmPicker.close();
    cancelProbes();
    for(const finish of usageProbes.values())finish(null);
    nativePort?.postMessage('{"type":"logout"}');
    generation++;searchRequest++;
    if(transfer)transfer.controller.abort();
    transfer=null;pending=[];chosen.clear();next=null;playerStop(false);
    for(const id of ["mediaMatches","mediaSaved","mediaConflicts","mediaStatus","mediaNow"])$(id).replaceChildren();
    $("mediaResumeListening").hidden=true;$("mediaResumeListening").textContent="";$("mediaResumeListening").onclick=null;
    $("mediaQuery").value="";$("mediaCompatible").checked=false;
    $("mediaMore").hidden=$("mediaPause").hidden=true;updateSelection();
  }
  function storePosition(force=true){
    const p=playing;
    if(!p?.ready || !live(p.m.owner) || !Number.isFinite(p.el.duration) || p.el.duration<=0 || p.el.seeking)return lastSave;
    if(!force && (p.el.paused || Date.now()-p.last<4000))return lastSave;
    p.last=Date.now();
    const duration=Math.round(p.el.duration*1000),pos=Math.min(duration,Math.max(0,Math.round(p.el.currentTime*1000)));
    const finished=p.el.ended;
    if(p.lastPosition===pos && p.finished===finished)return lastSave;
    p.finished=finished;
    p.lastPosition=pos;
    lastSave=lastSave.catch(()=>{}).then(()=>mediaStore.checkpoint(p.m,pos,duration,undefined,finished)).catch(e=>{p.lastPosition=null;status(e.message);});
    return lastSave;
  }
  async function background(m){
    if(!nativeAudio || !live(m.owner))return;
    playerStop();await lastSave;
    if(!live(m.owner))return;
    nativePort.postMessage(JSON.stringify({type:"open",scope:{id:m.id,gen:m.generation,owner:m.owner,tag:sha256(sessionToken),kind:m.kind,nas:Boolean(m.library)}}));
  }
  async function play(m){
    if(!live(m.owner))return;
    if(nativeFor(m))return background(m);
    nativePort?.postMessage('{"type":"stop"}');
    const who=owner,ticket=++generation,previous=playing;
    previous?.el.pause();
    await storePosition();
    const data=await mediaStore.playback(who,m.key);
    if(data.m.generation!==m.generation)throw Error("这份下载已更换，请重新选择。");
    m=data.m;
    const {prev,next:following}=mediaSets.neighbors(await mediaStore.rows("items",who),m);
    const guide=await mediaStore.guide(m).catch(()=>null);
    if(!live(who) || generation!==ticket || viewName!=="media" || playing!==previous)return;
    // Keep the fullscreen element attached across both manual and automatic episode changes.
    const keepScreen=m.kind==="video" && previous?.screen;
    playerStop(false,keepScreen);
    const el=document.createElement(m.kind==="video"?"video":"audio"),url=URL.createObjectURL(data.blob);
    const p={m:data.m,el,url,subtitleUrls:[],last:0,ready:false,finished:false,lastPosition:null};playing=p;
    activityMeter.attach(el,m.kind,m.library?"nas/"+m.collectionId:m.work);
    el.controls=true;el.preload="auto";el.playsInline=true;
    el.onloadedmetadata=()=>{
      if(playing!==p)return;
      const t=data.ms/1000;
      p.lastPosition=Math.round((t>0 && t<el.duration?t:0)*1000);
      if(t>0 && t<el.duration)el.currentTime=t;
      p.ready=true;
      el.play().catch(()=>{});
    };
    el.ontimeupdate=()=>{if(playing===p)storePosition(false)};
    el.onpause=el.onseeked=()=>{if(playing===p)storePosition()};
    el.onended=async()=>{
      if(playing!==p)return;
      await storePosition();
      if(playing===p && following){
        try{
          const now=await mediaStore.rows("items",who);
          const current=now.find(t=>t.key===m.key && t.generation===m.generation && !t.unavailable);
          const upcoming=current && mediaSets.neighbors(now,current).next;
          if(upcoming?.generation!==following.generation)return;
          const target=await mediaStore.point(who,mediaStore.work(following));
          if(playing!==p || !live(who))return;
          if(target?.conflict){status("下一项有进度冲突，请先核对。");return;}
          await play(following);
        }catch(e){if(live(who))status(e.message);}
      }
    };
    el.onerror=()=>{if(playing===p)status(m.library?"设备无法解码家庭存储中的这个原件。":m.kind==="video"?"设备无法解码此下载。可移除后勾选「下载兼容影片」重新下载。":"设备无法解码此音频。");};
    const now=$("mediaNow");
    const stop=control("关闭播放",async()=>{playerStop();await lastSave;await render();});
    if(m.kind==="video"){
      const screen=p.screen=keepScreen || node("div","");
      if(!transfer)status("");
      const title=m.series?.title || m.title;
      const where=mediaSets.label(m);
      now.prepend(node("h2",title),stop);
      const cut=m.series?.fileTitle || m.title;
      if(m.series)stop.after(node("p",where+(cut && cut!==title && !/[. _-]S\d+E\d+$/i.test(cut)?" · "+cut:"")));
      if(!screen.isConnected)now.append(screen);
      const tools=node("div",null,"savedControls"),holder=node("div");
      holder.hidden=true;now.append(tools,holder);
      const panes={jump:mediaTimeControl(el)};
      const switchTo=async item=>{
        if(playing!==p || !live(who))return;
        p.view.dismiss();
        if(item.key===m.key)return;
        try{await play(item);}
        catch(e){
          if(playing!==p || !live(who))return;
          status(e.message);p.view.flash(e.message,2800);
          await render();
        }
      };
      if(m.series){
        panes.episodes=mediaSets.player(m,r=>switchTo(r.item));
        tools.append(control("选集",()=>p.view.open("episodes")));
      }
      tools.append(control("指定时间",()=>p.view.open("jump")));
      for(const sub of guide?.subtitles || []){
        const track=document.createElement("track");
        track.kind="subtitles";track.label=sub.name;track.srclang="und";
        track.src=URL.createObjectURL(new Blob([sub.vtt],{type:"text/vtt"}));p.subtitleUrls.push(track.src);el.append(track);
      }
      if(el.textTracks.length){
        const field=node("label","字幕 "),select=document.createElement("select");
        select.add(new Option("关闭","-1"));
        for(const [i,t] of Array.from(el.textTracks).entries())select.add(new Option(t.label,i));
        select.value=String(guide.selected??0);
        // Browsers can reselect the language after mounting the video.
        const apply=()=>{
          for(const [i,t] of Array.from(el.textTracks).entries()){
            const mode=i===Number(select.value)?"showing":"disabled";
            if(t.mode!==mode)t.mode=mode;
          }
        };
        select.onchange=apply;
        el.addEventListener("loadedmetadata",apply,{once:true});
        field.append(select);panes.tracks=field;
        tools.append(control("字幕",()=>p.view.open("tracks")));
      }
      if(prev)tools.append(control("上一集",()=>switchTo(prev)));
      if(following)tools.append(control("下一集",()=>switchTo(following)));
      holder.append(...Object.values(panes));
      p.view=cinema.mount(screen,el,{title:[title,where].filter(Boolean).join(" · "),panes,profile:m.owner});
    }else{
      now.replaceChildren(audioHeading(p),el,stop);
      if(prev)now.append(control("上一首或章",()=>play(prev)));
      if(following)now.append(control("下一首或章",()=>play(following)));
      if(guide)now.append(audioGuide(el,guide));
    }
    if(!p.view?.full()){
      $("mediaBack").scrollIntoView({block:"start"});
      if(p.screen?.getBoundingClientRect().bottom>innerHeight)p.screen.scrollIntoView({block:"nearest"});
    }
    el.src=url;
  }
  function updateSelection(){
    $("mediaDownload").disabled=!chosen.size || Boolean(transfer);
    $("mediaDownload").textContent="下载所选"+(chosen.size?"（"+chosen.size+"）":"");
  }
  async function subtitleOptions(m, li, selected, prefer) {
    const manifest=await call(nasPath(m)+"/download-guide");
    const select=document.createElement("select"), label=node("label","下载版本 ");
    select.add(new Option("原片",""));
    for(const asset of manifest.sidecars.filter(a=>a.format==="ASS"))
      select.add(new Option(asset.name+" · 原排版",asset.id));
    const wanted=prefer || selected.subtitle || "";
    const update=()=>{
      selected.subtitle=select.value || null;
      selected.pictureLabel=select.value?select.selectedOptions[0].text:null;
    };
    select.onchange=update; label.append(select); li.append(label);
    if(m.canReadEmbedded){
      let probe;
      const button=control("读取片内字幕",()=>probe ? probe.abort() : read());
      const message=node("span","");
      async function read(){
        probe=new AbortController();probes.add(probe);
        button.textContent="取消读取";message.textContent=" 正在读取轨道目录，支持分段读取的家庭存储通常只需传输影片的一部分…";
        try{
          const data=await call(nasPath(m)+"/embedded-subtitles","POST",undefined,probe.signal);
          if(probe.signal.aborted)return;
          for(const a of data.tracks)select.add(new Option(a.name,a.id));
          message.textContent=data.tracks.length?"":" 影片没有可用的片内字幕。";
          button.remove();
        }catch(e){
          message.textContent=probe.signal.aborted?"":" "+e.message;
          if(wanted)throw e;
        }finally{probes.delete(probe);probe=null;button.textContent="读取片内字幕";}
      }
      li.append(button,message);
      if(wanted && !Array.from(select.options).some(o=>o.value===wanted))await read();
    }
    select.value=wanted;
    if(select.selectedIndex<0)throw Error("原来选择的字幕已变化，请重新选择下载版本。");
    update();
  }
  async function search(more=false, target){
    const who=owner,request=++searchRequest;
    if(!live(who) || (more && next===null))return;
    const kind=$("mediaKind").value,q=$("mediaQuery").value.trim();
    $("mediaCompatible").disabled=kind==="nas";
    if(!more){cancelProbes();next=null;$("mediaMatches").replaceChildren();$("mediaMore").hidden=true;}
    const params=new URLSearchParams({kind,q,offset:String(more?next:0)});
    if(target)params.set("id",target.file);
    const result=await call("/offline/media?"+params);
    if(!live(who)||request!==searchRequest || viewName!=="media")return;
    for(const m of result.items){
      const key=mediaStore.key(m),li=node("li"),label=node("label"),input=document.createElement("input");
      const selected=chosen.get(key) || m;
      input.type="checkbox";input.checked=chosen.has(key);
      input.onchange=()=>{if(input.checked)chosen.set(key,selected);else chosen.delete(key);updateSelection();};
      label.append(input,document.createTextNode(" "+[m.title,m.collection,mediaSets.label(m),m.detail].filter(Boolean).join(" · ")));
      li.append(label);$("mediaMatches").append(li);
      if(m.hasStyledSubtitles || m.canReadEmbedded){
        if(target || selected.subtitle){
          await subtitleOptions(m,li,selected,target?.subtitle);
          if(!live(who) || request!==searchRequest || viewName!=="media")return;
          if(target){input.checked=true;chosen.set(key,selected);updateSelection();}
        }else{
          const choose=control("选择下载字幕",async()=>{
            choose.disabled=true;
            try{await subtitleOptions(m,li,selected);choose.remove();}finally{choose.disabled=false;}
          });
          li.append(choose);
        }
      }else if(target)throw Error("指定的字幕已不可用，请重新扫描后选择。");
    }
    if(!more && !result.items.length)$("mediaMatches").append(node("li","没有匹配的可下载内容。"));
    next=result.next;$("mediaMore").hidden=next===null;
  }
  async function stream(m,compatible,signal){
    if(m.library){
      const path=nasPath(m);
      if(!m.subtitle)return {url:"/api/v1"+path+"/download"};
      const track=path+"/sidecars/"+encodeURIComponent(m.subtitle);
      const ready=await call(track+"/download","POST",undefined,signal);
      return {url:"/api/v1"+track+"/download",pictureLabel:m.pictureLabel || ready.name+" · 原排版"};
    }
    if(m.kind!=="video")return {url:"/api/v1/offline/media/audio/"+m.id};
    const grant=await call("/videos/"+m.id+"/play"+(compatible?"?compatible=true&picture=selected&styled=true":"?picture=selected&styled=true"),"POST",undefined,signal);
    if(!/^\/api\/v1\/play\/video\/[a-f0-9]{64}$/.test(grant.src))throw Error("服务端返回的影片地址无效。");
    return {url:grant.src,pictureLabel:grant.pictureLabel};
  }
  async function download(m,task){
    const {who,controller}=task,signal=controller.signal;
    const check=()=>{if(signal.aborted || !live(who))throw new DOMException("下载已暂停","AbortError");};
    status("正在准备「"+m.title+"」…");
    const {url,pictureLabel}=await stream(m,m.compatible,signal);
    const headers=m.kind==="video" && !m.library?{}:{Authorization:"Bearer "+sessionToken};
    const fetchFile=async(method,extra={})=>{
      check();
      const r=await fetch(url,{method,headers:{...headers,...extra},signal,cache:"no-store",redirect:"error"});
      check();
      if(!r.ok){const e=await r.json().catch(()=>({}));throw Error(e.error?.message || "读取媒体失败（HTTP "+r.status+"）");}
      return r;
    };
    const head=await fetchFile("HEAD"),etag=head.headers.get("etag"),size=Number(head.headers.get("content-length")),type=head.headers.get("content-type");
    if(!etag || !Number.isSafeInteger(size) || size<=0 || !/^(audio|video)\//.test(type))throw Error("媒体大小或格式无效。");
    let row=await mediaStore.begin(m,{etag,size,type,pictureLabel});
    downloadShelf.mediaProgress(row);
    while(row.bytes<size){
      const end=Math.min(row.bytes+2*1024*1024,size)-1;
      const r=await fetchFile("GET",{Range:"bytes="+row.bytes+"-"+end,...(m.library?{"If-Match":etag}:{"If-Range":etag})});
      if(r.status!==206 || r.headers.get("etag")!==etag || r.headers.get("content-range")!=="bytes "+row.bytes+"-"+end+"/"+size){
        await r.body?.cancel();throw Error("服务端媒体或分片范围发生变化，已暂停下载。");
      }
      const data=await r.blob();check();
      if(data.size!==end-row.bytes+1)throw Error("分片未接收完整，可以续传。");
      row=await mediaStore.append(row,data);
      downloadShelf.mediaProgress(row);
      if(live(who))status("「"+m.title+"」 "+Math.floor(100*row.bytes/size)+"% · "+mb(row.bytes)+" / "+mb(size));
    }
    if(!row.subtitle && !(row.kind==="video" && pictureLabel)){
      try{await refreshGuide(row,signal,url);}catch(e){
        if((row.library||row.kind==="video") && e.name!=="AbortError")task.guides.push(row.title);
      }
    }
  }
  async function refreshGuide(row,signal,url){
    let result;
    if(row.library){
      const base=nasPath(row), manifest=await call(base+"/download-guide","GET",undefined,signal);
      result={etag:row.etag,subtitles:[]};
      let chars=0;
      for(const asset of manifest.sidecars){
        const lyrics=row.kind!=="video" && asset.format==="LRC" && !result.lines;
        if(!lyrics && !(row.kind==="video" && ["SRT","WebVTT"].includes(asset.format)))continue;
        const data=await call(base+"/sidecars/"+encodeURIComponent(asset.id),"GET",undefined,signal);
        if(lyrics){Object.assign(result,{lines:data.lines || [],text:data.text || ""});}
        else if(data.vtt){
          chars+=data.vtt.length;
          if(chars>4*1024*1024)throw Error("该影片的外挂字幕总量超过本机下载上限。");
          result.subtitles.push({name:asset.name,vtt:data.vtt});
        }
      }
    }else if(row.kind==="video"){
      const catalog=await call("/videos/"+row.id+"/subtitles?picture=true&styled=true","GET",undefined,signal);
      result={etag:row.etag,subtitles:[],selected:-1};
      let chars=0;
      for(const track of catalog.tracks){
        if(track.picture || track.styled)continue;
        if(!url)url=(await stream(row,row.compatible,signal)).url;
        const response=await fetch(url+"/subtitles/"+encodeURIComponent(track.id),{signal,cache:"no-store",redirect:"error"});
        if(!response.ok)throw Error("未能下载字幕。");
        const vtt=await response.text();
        chars+=vtt.length;
        if(chars>4*1024*1024)throw Error("字幕总量超过本机下载上限。");
        if(track.id===catalog.selected)result.selected=result.subtitles.length;
        result.subtitles.push({name:track.label,vtt});
      }
    }else{
      const base="/offline/media/audio/"+row.id;
      // A missing picture (including on an older server) must not suppress
      // lyrics. Some platforms also lack a decoder for the audio guide.
      const artwork=call(base+"/art","GET",undefined,signal).then(payload=>{
        if(live(row.owner))return mediaStore.artwork(row,payload);
      }).catch(()=>{});
      try{result=await call(base+"/guide","GET",undefined,signal);}
      finally{await artwork;}
    }
    if(live(row.owner))await mediaStore.guide(row,result);
  }
  async function queue(items,compatible){
    const who=owner;
    if(transfer || !items.length || !live(who))return;
    return downloadShelf.duringTransfer(who,"media",()=>runQueue(who,items,compatible));
  }
  async function runQueue(who,items,compatible){
    if(transfer || !live(who))return;
    const task={who:owner,controller:new AbortController(),guides:[]};transfer=task;pending=[];
    chosen.clear();for(const cb of $("mediaMatches").querySelectorAll("input"))cb.checked=false;
    $("mediaPause").hidden=false;updateSelection();
    let failed=0,reason="";
    try{
      pending=await mediaStore.schedule(task.who,items,compatible);
      await render();
      while(pending.length && !task.controller.signal.aborted && live(task.who)){
        const m=pending.shift();
        task.current=m;
        try{
          await mediaStore.transferState(m,false);
          downloadShelf.mediaProgress(m);
          await download(m,task);
        }catch(e){
          if(!task.controller.signal.aborted && e.name!=="AbortError"){
            failed++;reason=m.title+" · "+e.message;
            await mediaStore.transferState(m,downloadShelf.failure(e));
          }
        }finally{task.current=null;}
        if(live(task.who))await render();
      }
    }catch(e){failed++;reason=e.message;}finally{
      if(transfer===task){transfer=null;pending=[];$("mediaPause").hidden=true;updateSelection();
        if(live(task.who)){
          const message=task.controller.signal.aborted?"已暂停。本机已保存收到的完整分片。":failed?failed+" 项未完成："+reason:task.guides.length?"影音已下载，以下播放资料需要重试："+task.guides.join("、"):"所选影音已下载，可断网播放。";
          status(message);
          if(viewName==="shelf")tell(message,!!failed);
          await render();
        }
      }
    }
  }
  async function currentRemote(p){
    const result=await call("/offline/media?"+new URLSearchParams({kind:p.library?"nas":p.kind,id:p.chapter}));
    if(!result.items.length)throw Error("对应原件暂不可用，收看位置保存在本机。");
    return result.items[0].progress;
  }
  function samePoint(p,r){return p.chapter===r.chapter && p.positionMs===r.positionMs && (p.library?Boolean(p.finished)===Boolean(r.finished):p.durationMs===r.durationMs);}
  async function sync(){
    if(syncingMedia){syncAgain=true;return syncingMedia;}
    const who=owner;
    if(!live(who))return;
    async function pass(){
      if(playing?.m.kind==="video")await storePosition();
      else await lastSave;
      const points=await mediaStore.rows("points",who);
      points.sort((a,b)=>Number(a.dirty)-Number(b.dirty) || (a.changedAt || 0)-(b.changedAt || 0));
      let issue="";
      const remotePoints=new Map();
      for(let offset=0;offset<points.length;offset+=100){
        if(!live(who))return;
        const group=points.slice(offset,offset+100).map(({kind,work,library})=>({kind,work,library}));
        const response=await call("/offline/media/positions","POST",group);
        for(const entry of response){
          if(entry.key.startsWith("nas/") || entry.meta){
            await mediaStore.availability(who,entry.key,Boolean(entry.unavailable),entry.meta,entry.progress);
            if(entry.unavailable && playing?.m.owner===who && playing.m.key===entry.key)playerStop(false);
          }
          remotePoints.set(entry.key,entry.progress);
        }
      }
      async function reconcile(p,remote,choice){
        const affected=playing?.m.kind==="video" && playing.m.owner===who && mediaStore.work(playing.m)===p.key;
        if(affected){
          playerStop();
          await lastSave;
        }
        await mediaStore.acknowledge(p,remote,choice);
        if(affected && live(who)){
          const saved=await mediaStore.point(who,p.key);
          status(saved?.conflict?"其他设备也看过这部影片，已停止播放，请核对两个位置。":"播放位置已更新，请重新打开影片。");
        }
      }
      for(const initial of points){
        let p=initial;
        if(!live(who))break;
        const remote=remotePoints.get(p.key);
        if(!remote || p.conflict)continue;
        if(!p.dirty){
          if(remote.revision!==p.revision || remote.workRevision!==p.workRevision || remote.collectionId!==p.collectionId)await reconcile(p,remote,"pull");
          continue;
        }
        try{
          if(!live(who))return;
          if(p.library && (remote.workRevision!==p.workRevision || remote.collectionId!==p.collectionId)){
            await reconcile(p,remote,"conflict");continue;
          }
          if(samePoint(p,remote)){await mediaStore.acknowledge(p,remote,"saved");continue;}
          if(remote.revision!==p.revision){await reconcile(p,remote,"conflict");continue;}
          if(p.library){
            p=await mediaStore.point(who,p.key);
            if(!p || p.conflict || !p.dirty || p.stamp!==initial.stamp)continue;
            const saved=await call(nasPath(p)+"/download-progress","PUT",{positionMs:p.positionMs,
              revision:p.revision,workRevision:p.workRevision,collectionId:p.collectionId,finished:Boolean(p.finished)});
            await mediaStore.acknowledge(p,saved,"written");continue;
          }
          const path=p.kind==="video"?"/videos/"+p.chapter+"/progress":"/offline/media/audio-progress";
          const saved=await call(path,"PUT",{chapter:p.chapter,positionMs:p.positionMs,durationMs:p.durationMs,revision:p.revision});
          await mediaStore.acknowledge(p,{...saved,chapter:saved.chapter ?? p.chapter},"saved");
        }catch(e){
          if(!live(who))return;
          if(e.status===409){
            const remote=await currentRemote(p);
            if(!p.library && samePoint(p,remote))await mediaStore.acknowledge(p,remote,"saved");
            else await reconcile(p,remote,"conflict");
          }
          else issue=e.message;
        }
      }
      if(live(who)){
        if(viewName==="media" && $("message").textContent===offlineNotice)tell();
        await render();
        if(issue)status("部分进度等待同步："+issue);
      }
    }
    syncingMedia=(async()=>{do{syncAgain=false;await pass();}while(syncAgain && live(who));})().finally(()=>{syncingMedia=null;});
    return syncingMedia;
  }
  async function render(){
    const who=owner;
    if(live(who) && viewName==="shelf")return renderShelf();
    if(!live(who) || viewName!=="media")return;
    const [rows,points]=await Promise.all(["items","points"].map(n=>mediaStore.rows(n,who)));
    if(!live(who) || viewName!=="media")return;
    const list=$("mediaSaved");list.replaceChildren();
    let bytes=0;
    for(const m of rows.sort((a,b)=>a.title.localeCompare(b.title,"zh-CN",{numeric:true}))){
      bytes+=m.bytes;
      const li=node("li");li.dataset.key=m.key;li.append(node("strong",m.title),node("p",[kindName[m.kind],m.series?.title||m.collection,mediaSets.label(m),m.detail,m.pictureLabel,m.size===null?"等待下载":mb(m.bytes)+(m.bytes<m.size?" / "+mb(m.size):"")].filter(Boolean).join(" · ")));
      if(m.unavailable)li.append(node("p","此帐号目前无法访问原件。下载保留在本机，恢复授权后可用。"));
      else if(m.bytes===m.size)li.append(control(nativeFor(m)?"后台收听":"离线播放",()=>play(m)));
      else li.append(control("继续下载",()=>queue([m],m.compatible)));
      if(!m.unavailable && !m.subtitle && !m.pictureLabel && m.bytes===m.size && navigator.onLine)
        li.append(control(m.library||m.kind==="video"?"更新播放资料":"更新歌词与章节",async()=>{await refreshGuide(m);status("已更新「"+m.title+"」的本机播放资料。");}));
      li.append(control("移除下载",async()=>{
        if(!confirm("从这台设备移除「"+m.title+"」的下载？待同步进度会保留。"))return;
        const reason=(await protectedAudio(who,rows)).get(m.key);
        if(!live(who))return;
        if(reason)throw Error(reason);
        if(transfer)throw Error("请先暂停当前下载。");
        if(playing?.m.key===m.key)playerStop();
        await lastSave;await mediaStore.remove(m);await render();
      }));list.append(li);
    }
    const last=nativeAudio?await readerDeviceSession.readPreference("lastAudio:"+who):null;
    if(!live(who) || viewName!=="media")return;
    const recent=last && rows.find(m=>!m.unavailable && nativeFor(m) && m.key===last.key && m.generation===last.generation);
    const resumeListening=$("mediaResumeListening");resumeListening.hidden=!recent;
    if(recent){resumeListening.textContent="继续上次后台收听 · "+recent.title;resumeListening.onclick=()=>background(recent).catch(e=>status(e.message));}
    const resume=$("mediaResumeAll"),unfinished=rows.filter(m=>!m.unavailable && m.size!==m.bytes);
    resume.hidden=!unfinished.length;resume.disabled=Boolean(transfer);resume.onclick=()=>queue(unfinished,false).catch(e=>status(e.message));
    const dirty=points.filter(p=>p.dirty);
    $("mediaSpace").textContent=rows.length+" 项下载 · "+mb(bytes)+(dirty.length?" · "+dirty.length+" 项进度待同步":"");
    const conflicts=$("mediaConflicts");conflicts.replaceChildren();
    for(const p of dirty.filter(r=>r.conflict)){
      const box=node("div"),r=p.conflict;
      box.dataset.key=p.key;
      async function resolve(choice){
        if(!live(who))return;
        try{await mediaStore.acknowledge(p,r,choice,true);}
        finally{await render();}
        if(!live(who))return;
        if(choice==="saved")status("已采用服务器位置 · "+stamp(r.positionMs));
        else{
          status("已保留本机位置 · "+stamp(p.positionMs)+"，等待同步");
          if(navigator.onLine){
            await sync();
            if(live(who) && !(await mediaStore.point(who,p.key))?.dirty)status("本机位置已同步 · "+stamp(p.positionMs));
          }
        }
      }
      const remoteItem=rows.find(m=>m.kind===p.kind && m.id===r.chapter);
      const where=remoteItem?.title || (r.chapter===p.chapter?p.title:"另一章节或曲目");
      box.append(node("p",(p.library && p.workRevision!==r.workRevision?"作品在其他设备上有新进度 · 本机":"进度冲突 · 本机")+"「"+p.title+"」"+stamp(p.positionMs)+"，服务器「"+where+"」"+stamp(r.positionMs)),
        control("采用服务器位置",()=>resolve("saved")),
        control("保留本机位置",()=>resolve("device")));
      conflicts.append(box);
    }
  }
  async function open(refresh=false){
    panel("media");await render();
    if(refresh && navigator.onLine)sync().catch(e=>status(e.message));
  }
  async function resumeMoved(nonce){
    const who=owner, pref="movedDownload:"+who;
    if(!/^[a-f0-9]{32}$/.test(nonce) || !live(who))return;
    const handoff=await readerDeviceSession.readPreference(pref);
    if(handoff?.nonce!==nonce || handoff.tag!==sha256(sessionToken))return;
    const job=await mediaStore.item(who,handoff.key);
    if(!job || job.unavailable || job.generation!==handoff.generation)throw Error("下载已移除或更换，请重新选择。");
    // Consume only this handoff. A newer recovery on the same account may have selected another item.
    if(!await readerDeviceSession.consumePreference(pref,"nonce",nonce) || !live(who))return;
    if(job.bytes===job.size){status("新地址已有完整下载，可断网播放。");return;}
    await queue([job],job.compatible);
  }
  function init(){
    window.addEventListener("message",e=>{
      if(e.source || e.data!=="family-downloaded-audio-v1" || !e.ports[0])return;
      nativePort?.close();nativePort=e.ports[0];
      nativePort.onmessage=event=>{
        const reply=JSON.parse(event.data);
        if(reply.type==="usage"){
          usageProbes.get(reply.request)?.(Array.isArray(reply.anchors)?reply.anchors:null);
          return;
        }
        if(reply.type==="available"){nativeAudio=true;supportsUsage=!!reply.usage;}
        if(owner)render().catch(err=>status(err.message));
      };
      nativePort.postMessage('{"type":"ready"}');
    });
    document.addEventListener("visibilitychange",()=>{if(nativeAudio && !document.hidden && owner)render().catch(e=>status(e.message));});
    $("mediaOpen").onclick=()=>run(open);
    $("mediaBack").onclick=()=>run(async()=>{playerStop();await lastSave;tell();await shelf();});
    $("mediaSearch").onsubmit=e=>{e.preventDefault();search().catch(e=>status(e.message));};
    $("mediaKind").onchange=()=>search().catch(e=>status(e.message));
    $("mediaMore").onclick=()=>search(true).catch(e=>status(e.message));
    $("mediaDownload").onclick=()=>queue([...chosen.values()],$("mediaCompatible").checked).catch(e=>status(e.message));
    $("mediaPause").onclick=()=>transfer?.controller.abort();
    $("mediaSync").onclick=async()=>{
      try{
        if(!navigator.onLine){status("当前离线，播放位置保留在本机，联网后再同步。");return;}
        activityMeter.sample(true);
        await Promise.all([sync(),activityMeter.flush(true)]);
        if(activityMeter.message())status(activityMeter.message());
      }catch(e){status(e.message);}
    };
    document.addEventListener("visibilitychange",()=>{if(document.hidden)storePosition();});
    window.addEventListener("pagehide",()=>storePosition());
  }
  async function playSaved(row){
    if(!live(row.owner))return;
    await open();
    try{await play(row);}
    catch(e){status(e.message);}
  }
  function resume(items){
    if(!transfer && items.length && items.every(m=>live(m.owner) && !m.unavailable))
      queue(items,false).catch(e=>tell(e.message,true));
  }
  async function downloadFilms(account,items,compatible){
    if(!live(account) || transfer || !items.length)return;
    await shelf();
    if(!live(account) || transfer)return;
    window.scrollTo(0,0);
    await queue(items,compatible);
  }
  return {init,open,reset,sync,search,downloadFilms,resumeMoved,playSaved,resume,nativeFor,protectedAudio,
    pause:()=>transfer?.controller.abort(),busy:()=>!!transfer,current:()=>transfer?.current};
})();
