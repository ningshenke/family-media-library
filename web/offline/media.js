"use strict";

const offlineMedia=(()=>{
  let nativePort=null,nativeAudio=false;
  const kindName={video:"影片",music:"音乐",audiobook:"有声书"};
  let supportsUsage=false,nextProbe=0;
  const usageProbes=new Map();
  async function protectedAudio(account,items){
    const tracks=items.filter(m=>m?.owner===account && m.kind!=="video");
    const protectedKeys=new Map();
    for(const key of await mediaStore.playingKeys(account,items))
      protectedKeys.set(key,"其他窗口正在使用，请先关闭播放器");
    const current=playing?.m;
    if(current?.owner===account)for(const m of items){
      if(m?.owner===account && (m.key===current.key || mediaStore.sameAlbum(current,m)))
        protectedKeys.set(m.key,"正在播放，请先关闭播放器");
    }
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
    const byKey=new Map(tracks.map(m=>[m.key,m]));
    const active=anchors?.map(a=>{
      const m=byKey.get(a.key);
      return m && m.generation===a.generation?m:null;
    });
    if(!active || active.some(m=>!m)){
      for(const m of tracks)protectedKeys.set(m.key,"暂时无法确认后台播放状态，请重新打开");
    }else{
      const album=m=>JSON.stringify([m.kind,m.library,mediaStore.albumId(m) || m.key]);
      const held=new Set(active.map(album));
      for(const m of tracks)if(held.has(album(m)))protectedKeys.set(m.key,"后台收听中，请先停止播放");
    }
    return protectedKeys;
  }
  const mb=value=>(value/1048576).toFixed(1)+" MiB";
  const stamp=ms=>{const n=Math.floor((ms||0)/1000);return Math.floor(n/60)+":"+String(n%60).padStart(2,"0")};
  let generation=0,searchRequest=0,next=null,playing=null,transfer=null,syncingMedia=null;
  let pending=[],lastSave=Promise.resolve(),chosen=new Map(),syncAgain=false;
  const live=who=>who && who===owner && sameLogin();
  const status=text=>{$("mediaStatus").textContent=text;};
  const nativeFor=m=>nativeAudio && (!localGroups.enabled() || navigator.userAgent.includes("FamilyCopyGroups/1")) && m.kind!=="video" && (!m.library || navigator.userAgent.includes("FamilyNasOffline/1"));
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
    player.mix?.querySelector("dialog")?.close();
    if(save)storePosition();
    lastSave.then(player.release,player.release);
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
    requestId++;groups=[];feature=null;picker=null;resetBrowse();review(false);
    $("featureCopy").replaceChildren();$("mediaSpace").textContent="";
    $("mediaResumeAll").onclick=null;$("mediaResumeAll").hidden=true;
    for(const id of ["mediaMatches","mediaSaved","mediaConflicts","mediaStatus","mediaNow"])$(id).replaceChildren();
    $("mediaResumeListening").hidden=true;$("mediaResumeListening").textContent="";$("mediaResumeListening").onclick=null;
    $("mediaQuery").value="";$("mediaCompatible").checked=false;
    $("mediaMore").hidden=$("mediaPause").hidden=true;updateSelection();
  }
  function storePosition(force=true){
    const p=playing;
    if(!p?.ready || p.changed || !live(p.m.owner) || !Number.isFinite(p.el.duration) || p.el.duration<=0 || p.el.seeking)return lastSave;
    if(!force && (p.el.paused || Date.now()-p.last<4000))return lastSave;
    p.last=Date.now();
    const duration=Math.round(p.el.duration*1000),pos=Math.min(duration,Math.max(0,Math.round(p.el.currentTime*1000)));
    const finished=p.el.ended;
    if(p.lastPosition===pos && p.finished===finished)return lastSave;
    p.finished=finished;
    p.lastPosition=pos;
    lastSave=lastSave.catch(()=>{}).then(async()=>{
      await mediaStore.checkpoint(p.m,pos,duration,p.expected,finished);
      if(p.expected)p.expected={chapter:p.m.id,positionMs:pos,durationMs:duration};
    }).catch(e=>{
      p.lastPosition=null;
      if(p.expected){
        p.changed=true;
        if(playing===p)p.el.pause();
      }
      status(e.message);
    });
    return lastSave;
  }
  async function background(m,queue){
    if(!nativeAudio || !live(m.owner))return;
    playerStop();await lastSave;
    if(!live(m.owner))return;
    nativePort.postMessage(JSON.stringify({type:"open",scope:{group:queue?.group || localGroups.scope(),sequence:queue?.signature,id:m.id,gen:m.generation,owner:m.owner,tag:sha256(sessionToken),kind:m.kind,nas:Boolean(m.library)}}));
  }
  async function play(m,queue){
    if(!live(m.owner))return;
    if(!localGroups.visible(m))throw Error("这项下载已移出当前分组，请返回离线书房重新选择。");
    if(queue){
      const before=playing,check=generation;
      await offlinePlaylist.verify(queue,m);
      if(viewName!=="media" || playing!==before || generation!==check || !live(m.owner))return;
    }
    if(nativeFor(m) && !queue?.album && (!queue || navigator.userAgent.includes("FamilyOfflinePlaylist/1")))
      return background(m,queue);
    nativePort?.postMessage('{"type":"stop"}');
    const who=owner,ticket=++generation,previous=playing;
    const release=await mediaStore.protectPlayback(m);
    try{
      if(!live(who) || ticket!==generation || playing!==previous || viewName!=="media")return;
      await openPlayer(m,who,ticket,previous,release,queue);
    }finally{
      // A stale selection or a failed read never owns a player.
      if(playing?.release!==release)release();
    }
  }
  async function openPlayer(m,who,ticket,previous,release,queue){
    previous?.el.pause();
    await storePosition();
    const data=await mediaStore.playback(who,m.key);
    if(data.m.generation!==m.generation || mediaStore.albumId(data.m)!==mediaStore.albumId(m) ||
      data.m.library!==m.library)throw Error("这份下载已更换，请重新选择。");
    m=data.m;
    if(!queue && m.kind==="music" && !m.library && localGroups.scope()!=="hidden" && data.point && !data.point.conflict){
      const group=localGroups.scope();
      const tracks=(await mediaStore.rows("items",who)).filter(t=>mediaStore.sameAlbum(t,m) &&
        localGroups.visible(t) && !t.unavailable && t.size>0 && t.bytes===t.size).sort(mediaStore.byTrack);
      if(tracks.length){
        const music=await offlineMusic.open(tracks,group,false);
        queue={...music.state(),music,group,name:m.collection || "本机音乐",album:true};
      }
    }
    const index=queue?queue.tracks.findIndex(t=>offlinePlaylist.matches(m,t)):-1;
    if(queue && index<0)throw Error("这份下载已更换，请重新选择。");
    const {prev,next:following}=queue?{prev:queue.tracks[index-1],next:queue.tracks[index+1]}:
      mediaSets.neighbors((await mediaStore.rows("items",who)).filter(localGroups.visible),m);
    const guide=await mediaStore.guide(m).catch(()=>null);
    if(!live(who) || generation!==ticket || viewName!=="media" || playing!==previous)return;
    // Keep the fullscreen element attached across both manual and automatic episode changes.
    const keepScreen=m.kind==="video" && previous?.screen;
    playerStop(false,keepScreen);
    const el=document.createElement(m.kind==="video"?"video":"audio"),url=URL.createObjectURL(data.blob);
    const p={m:data.m,el,url,release,subtitleUrls:[],last:0,ready:false,finished:false,lastPosition:null};playing=p;
    if(queue && m.kind!=="video")p.expected=data.point;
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
      if(playing===p && !p.changed && (following || queue?.music)){
        try{
          if(queue){
            await queue.music?.settle();
            const target=queue.music?offlineMusic.neighbor(queue.music.state(),m.id,1,true):following;
            if(target && live(who) && playing===p)await play(target,queue);
            return;
          }
          const now=await mediaStore.rows("items",who);
          const current=now.find(t=>t.key===m.key && t.generation===m.generation && !t.unavailable);
          const upcoming=current && mediaSets.neighbors(now.filter(localGroups.visible),current).next;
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
        try{await play(item,queue);}
        catch(e){
          if(playing!==p || !live(who))return;
          status(e.message);p.view.flash(e.message,2800);
          await render();
        }
      };
      if(m.series && !queue){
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
      if(prev)tools.append(control(queue?"上一项":"上一集",()=>switchTo(prev)));
      if(following)tools.append(control(queue?"下一项":"下一集",()=>switchTo(following)));
      holder.append(...Object.values(panes));
      p.view=cinema.mount(screen,el,{title:[title,where].filter(Boolean).join(" · "),panes,profile:m.owner});
    }else{
      const heading=audioHeading(p);
      now.replaceChildren(heading,el);
      if(queue?.music){
        stop.className="mixStop";stop.title="关闭播放";
        stop.textContent="×";stop.setAttribute("aria-label","关闭播放");
        heading.append(stop);
        const livePlayer=()=>playing===p && live(who) && viewName==="media";
        p.queue=queue;
        p.mix=offlineQueueView(queue,m,async item=>{
          if(!livePlayer())return;
          try{await play(item,queue);}catch(e){if(livePlayer())status(e.message);}
        },livePlayer);
        now.append(p.mix);
      }else{
        now.append(stop);
        if(prev)now.append(control(m.kind==="music"?"上一首":"上一章",()=>play(prev,queue)));
        if(following)now.append(control(m.kind==="music"?"下一首":"下一章",()=>play(following,queue)));
      }
      if(guide)now.append(audioGuide(el,guide));
    }
    if(queue && !queue.music)now.prepend(node("p",queue.name+" · 分组连播 "+(index+1)+" / "+queue.tracks.length,"playlistIndex"));
    if(!p.view?.full()){
      $("mediaBack").scrollIntoView({block:"start"});
      if(p.screen?.getBoundingClientRect().bottom>innerHeight)p.screen.scrollIntoView({block:"nearest"});
    }
    el.src=url;
  }
  function review(show){
    $("mediaReview").hidden=!show;
    $("mediaReviewToggle").setAttribute("aria-expanded",String(show));
    $("mediaReviewToggle").textContent=show?"收起已选":"查看已选";
    const ul=$("mediaSelected");ul.replaceChildren();
    if(!show)return;
    for(const [key,m] of chosen){
      const li=node("li"),drop=control("移出",()=>deselect(key));
      drop.setAttribute("aria-label","移出 · "+m.title);
      li.append(node("span",[kindName[m.kind],m.title,m.pictureLabel].filter(Boolean).join(" · ")),drop);
      ul.append(li);
    }
  }
  function deselect(key){
    if(key)chosen.delete(key);else chosen.clear();
    for(const input of $("mediaMatches").querySelectorAll("input"))input.checked=chosen.has(input.dataset.key);
    updateSelection();
  }
  function updateSelection(){
    $("mediaDownload").disabled=!chosen.size || Boolean(transfer);
    $("mediaDownload").textContent="下载所选"+(chosen.size?"（"+chosen.size+"）":"");
    $("mediaReviewToggle").hidden=!chosen.size;
    $("mediaCompatible").parentElement.hidden=$("mediaKind").value!=="video" && ![...chosen.values()].some(m=>m.kind==="video" && !m.library);
    review(!!chosen.size && !$("mediaReview").hidden);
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
    select.onchange=()=>{update();updateSelection();}; label.append(select); li.append(label);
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
    updateSelection();
    if(!more){cancelProbes();next=null;$("mediaMatches").replaceChildren();$("mediaMore").hidden=true;}
    const params=new URLSearchParams({kind,q,offset:String(more?next:0)});
    if(target)params.set("id",target.file);
    const result=await call("/offline/media?"+params);
    if(!live(who)||request!==searchRequest || viewName!=="media")return;
    for(const m of result.items){
      const key=mediaStore.key(m),li=node("li"),label=node("label"),input=document.createElement("input");
      const selected=chosen.get(key) || m;
      input.type="checkbox";input.dataset.key=key;input.checked=chosen.has(key);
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
  const heldByOwner=Symbol("hidden media");
  async function download(m,task){
    const {who,controller}=task,signal=controller.signal;
    const check=()=>{if(signal.aborted || !live(who))throw new DOMException("下载已暂停","AbortError");};
    // Do not request a stream just because a picker or a saved job still
    // references this file. A tag may have been hidden on another device.
    const review=async()=>{
      check();
      if(m.library || !task.organizer)return;
      const state=await copyGroups.checkFile(who,call,m,signal,localGroups.stamp());
      check();
      if(state.revision!==localGroups.revision() || state.hidden!==localGroups.hidden(m))localGroups.recheck();
      if(state.hidden)throw heldByOwner;
    };
    await review();
    status("正在准备「"+m.title+"」…");
    const {url,pictureLabel}=await stream(m,m.compatible,signal);
    const headers=m.kind==="video" && !m.library?{}:{Authorization:"Bearer "+sessionToken};
    const fetchFile=async(method,extra={})=>{
      check();
      const r=await fetch(url,{method,headers:{...headers,...extra},signal,cache:"no-store",redirect:"error"});
      check();
      if(!r.ok){
        const e=await r.json().catch(()=>({}));
        const failure=Error(e.error?.message || "读取媒体失败（HTTP "+r.status+"）");
        if(r.status===403 || r.status===404)failure.status=r.status;
        throw failure;
      }
      return r;
    };
    const head=await fetchFile("HEAD"),etag=head.headers.get("etag"),size=Number(head.headers.get("content-length")),type=head.headers.get("content-type");
    if(!etag || !Number.isSafeInteger(size) || size<=0 || !/^(audio|video)\//.test(type))throw Error("媒体大小或格式无效。");
    let row=await mediaStore.begin(m,{etag,size,type,pictureLabel});
    downloadShelf.mediaProgress(row);
    await downloadBudget.check(who,size-row.bytes);
    let nextReview=performance.now()+5000;
    while(row.bytes<size){
      const end=Math.min(row.bytes+2*1024*1024,size)-1;
      const r=await fetchFile("GET",{Range:"bytes="+row.bytes+"-"+end,...(m.library?{"If-Match":etag}:{"If-Range":etag})});
      if(r.status!==206 || r.headers.get("etag")!==etag || r.headers.get("content-range")!=="bytes "+row.bytes+"-"+end+"/"+size){
        await r.body?.cancel();throw Error("服务端媒体或分片范围发生变化，已暂停下载。");
      }
      const data=await r.blob();check();
      if(data.size!==end-row.bytes+1)throw Error("分片未接收完整，可以续传。");
      // append commits the final range as a playable copy. Keep the verified
      // prefix if the item was hidden while waiting for the response.
      if(end+1===size || performance.now()>=nextReview){
        await review();
        nextReview=performance.now()+5000;
      }
      row=await downloadBudget.store(who,data.size,()=>{
        check();
        return mediaStore.append(row,data);
      });
      task.progress?.(row.bytes,row.size);
      downloadShelf.mediaProgress(row);
      if(live(who))status("「"+m.title+"」 "+Math.floor(100*row.bytes/size)+"% · "+mb(row.bytes)+" / "+mb(size));
    }
    await videoArt(row,signal);
    if(!row.subtitle && !(row.kind==="video" && pictureLabel)){
      try{await refreshGuide(row,signal,url);}catch(e){
        if(e.name==="QuotaExceededError"){
          // The media itself is already playable. Stop before the next file
          // without turning a failed companion write into a failed movie.
          task.guides.push(row.title);
          task.guideFull=true;
          throw e;
        }
        if((row.library||row.kind==="video") && e.name!=="AbortError")task.guides.push(row.title);
      }
    }
  }
  // The poster belongs to the catalog video, even when the local payload
  // is a compatible encode with a different ETag. Guard both identities.
  async function videoArt(row,signal){
    if(row.kind!=="video" || row.library || signal?.aborted || !live(row.owner))return;
    const stop=new AbortController(),abort=()=>stop.abort();
    const timeout=setTimeout(abort,5000);
    signal?.addEventListener("abort",abort,{once:true});
    try{
      const image=await call("/offline/media/videos/"+encodeURIComponent(row.id)+"/art","GET",undefined,stop.signal);
      if(!stop.signal.aborted && live(row.owner) && image?.video===row.id && image.art)
        await mediaStore.artwork(row,{etag:row.etag,art:image.art});
    }catch{
      // Optional companion. Retain a playable copy on old servers or a full device.
    }finally{
      clearTimeout(timeout);
      signal?.removeEventListener("abort",abort);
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
      }).catch(e=>e);
      try{result=await call(base+"/guide","GET",undefined,signal);}
      finally{
        const issue=await artwork;
        if(issue?.name==="QuotaExceededError")throw issue;
      }
    }
    if(live(row.owner))await mediaStore.guide(row,result);
  }
  async function queue(items,compatible,submitted=false){
    const who=owner;
    if(transfer || !items.length || !live(who))return;
    return downloadShelf.duringTransfer(who,"media",()=>runQueue(who,items,compatible,submitted));
  }
  async function runQueue(who,items,compatible,submitted){
    if(transfer || !live(who))return;
    const task={who:owner,controller:new AbortController(),guides:[]};transfer=task;pending=[];
    $("mediaPause").hidden=false;status("准备下载…");updateSelection();
    let failed=0,held=0,reason="",space="",scheduled=false;
    try{
      if(items.some(m=>!m.library)){
        const identity=await identify();
        if(!live(who) || identity.owner!==who || task.controller.signal.aborted)return;
        task.organizer=identity.organizerVersion>=1;
        if(task.organizer)localGroups.recheck();
      }
      pending=await mediaStore.schedule(task.who,items,compatible);
      scheduled=true;
      if(!live(who))return;
      if(submitted){
        for(const m of items)if(chosen.get(mediaStore.key(m))===m)chosen.delete(mediaStore.key(m));
        for(const cb of $("mediaMatches").querySelectorAll("input"))cb.checked=chosen.has(cb.dataset.key);
        updateSelection();
        if(!chosen.size && viewName==="media"){
          resetBrowse();showPicker(false);window.scrollTo(0,0);
          searchRequest++;cancelProbes();next=null;
          $("mediaMatches").replaceChildren();$("mediaMore").hidden=true;
        }
      }
      await render();
      while(pending.length && !task.controller.signal.aborted && live(task.who)){
        const m=pending.shift();
        task.current=m;
        try{
          await mediaStore.transferState(m,false);
          downloadShelf.mediaProgress(m);
          await download(m,task);
        }catch(e){
          if(task.guideFull)throw e;
          if(e===heldByOwner){
            held++;
            status(held+" 项已隐藏，已暂缓下载。");
          }else if(!task.controller.signal.aborted){
            const detail=downloadShelf.failure(e);
            // The failure marker is best effort: the same storage shortage
            // can prevent it from being committed. Count this item once.
            try{await mediaStore.transferState(m,detail);}
            catch(marker){
              if(marker.name==="QuotaExceededError")throw marker;
              if(e.name!=="QuotaExceededError")throw e;
            }
            if(e.name==="QuotaExceededError")throw e;
            reason=detail;failed++;
          }
        }finally{task.current=null;}
        if(live(task.who))await render();
      }
    }catch(e){
      if(e.name==="QuotaExceededError"){
        space=e.issue?e.message+" 已保存的分片可以继续使用。":scheduled?"本机空间不足。"+(task.guideFull?"当前文件已可播放。":"影音下载已暂停，已保存的分片可继续使用。")+
          (pending.length?"后续 "+pending.length+" 项暂缓下载。":"")+"请打开空间管理，腾出空间后重试。":
          "本机空间不足，无法保存本次队列。请先腾出空间，再重试。";
      }else {failed++;reason=downloadShelf.failure(e);}
    }finally{
      if(transfer===task){transfer=null;pending=[];$("mediaPause").hidden=true;updateSelection();
        if(live(task.who)){
          const notes=[];
          if(task.controller.signal.aborted)notes.push("已暂停。本机已保存收到的完整分片。");
          if(held)notes.push(held+" 项已隐藏，已暂缓下载。请在「我的文件」恢复显示，同步后继续。");
          if(space)notes.push(space);
          if(failed)notes.push(failed+" 项未完成："+reason);
          if(task.guides.length)notes.push("影音已下载，以下播放资料需要重试："+task.guides.join("、"));
          const message=notes.join(" ") || "所选影音已下载，可断网播放。";
          status(message);
          if(viewName==="shelf")tell(message,!!failed || !!space);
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
  // Keep the browsing state across sync, playback and native audio callbacks.
  // No server query or read of the stored media parts is needed to filter.
  let requestId=0,picker=null,category="all",expandedKey=null,groups=[],feature=null;
  const expanded=new Set();
  function showPicker(value){
    picker=value;
    $("mediaPicker").hidden=!value;
    $("mediaAdd").textContent=value?"收起下载":"＋ 下载";
    $("mediaAdd").setAttribute("aria-expanded",String(value));
    if(value)updateSelection();
    filter();
  }
  function resetBrowse(){
    category="all";expandedKey=null;expanded.clear();$("savedQuery").value="";
  }
  function filter(){
    const q=$("savedQuery").value.trim();
    $("mediaFeature").hidden=!feature || picker || !!q || category!=="all";
    for(const b of $("savedTypes").children)b.setAttribute("aria-pressed",String(b.dataset.kind===category));
    let count=0;
    for(const {set,section,more,rows,preview} of groups){
      const matches=category==="all" || category===set.kind?new Set(mediaSets.find(set,q)) : new Set();
      const limit=q || expanded.has(set.id)?Infinity:preview;
      let visible=0;
      for(const r of rows)r.li.hidden=!matches.has(r) || ++visible>limit;
      section.hidden=!matches.size;
      count+=matches.size;
      more.hidden=!!q || rows.length<=preview;
      more.textContent=expanded.has(set.id)?"收起列表":"展开全部 "+rows.length+" 项";
      more.setAttribute("aria-expanded",String(expanded.has(set.id)));
    }
    $("savedTools").hidden=!groups.length;
    $("savedReset").hidden=!groups.length || !!count;
    $("mediaEmpty").textContent=groups.length?(count?"":"没有匹配的本机文件。"):picker?"":"这台设备还没有影音，点上方「＋ 下载」添加。";
  }
  function setManagement(key){
    expandedKey=key;
    for(const {rows} of groups)for(const r of rows){
      const open=r.item.key===key;
      r.actions.hidden=!open;
      r.toggle.setAttribute("aria-expanded",String(open));
    }
  }
  function showFeature(sets,nativeRecent){
    const copy=$("featureCopy");copy.replaceChildren();
    const set=sets.find(s=>s.recent && !s.recent.point.conflict && !s.best.point?.conflict &&
      (s.recent.ended?s.best!==s.recent && !s.best.ended:s.recent.point.positionMs>0));
    feature=set?.best;
    $("mediaResumeListening").hidden=!nativeRecent || nativeRecent.key===feature?.item.key;
    if(!set)return;
    const {item:m,point:p}=feature;
    $("mediaFeature").dataset.kind=m.kind;
    const isVideo=m.kind==="video",next=set.recent!==feature;
    const title=node("h2",set.title);
    const label=m.series?mediaSets.label(m):m.title!==set.title?m.title:"";
    const meta=[label,feature.variant?m.series.fileTitle||m.title:null];
    const at=p?.chapter===m.id?p.positionMs:m.positionMs;
    if(at>0)meta.push("上次 "+cinema.clock(at/1000));
    const action=next?(isVideo?"播放下一集":m.kind==="music"?"播放下一首":"播放下一章"):isVideo?"继续观看":"继续收听";
    const go=control(action,()=>play(m));go.prepend(downloadShelf.icon("play"));
    const tag=node("span",kindName[m.kind]+"  ·  "+(next?"接着播放":"最近播放"));
    tag.prepend(downloadShelf.icon(m.kind));copy.append(tag,title,node("p",meta.filter(Boolean).join("  ·  ")),go);
    if(at>0 && p?.chapter===m.id && p.durationMs>0){
      const bar=node("progress");bar.max=p.durationMs;bar.value=at;
      bar.setAttribute("aria-label","播放进度");copy.append(bar);
    }
  }
  function savedRow(r,who,items){
    const m=r.item,li=node("li"),info=node("div",null,"savedInfo");
    li.dataset.key=m.key;
    const done=m.size>0 && m.bytes===m.size;
    const details=[mediaSets.label(m),m.pictureLabel,r.status,r.reason];
    if(!done)details.push(!m.size?"等待下载":mb(m.bytes)+" / "+mb(m.size));
    if(r.variant && m.series.fileTitle!==m.title)details.unshift(m.series.fileTitle);
    if(!details.some(Boolean))details.push(m.detail||mb(m.bytes));
    info.append(node("strong",m.title),node("span",details.filter(Boolean).join(" · ")));
    li.append(info);
    if(!done && localGroups.hidden(m))info.append(node("span","已隐藏，请先在「我的文件」恢复显示。"));
    else if(m.unavailable)info.append(node("span","此帐号目前无法访问原件。下载保留在本机，恢复授权后可用。"));
    else{
      const playButton=done?control(nativeFor(m)?"后台收听":"离线播放",()=>play(m)):control("继续下载",()=>queue([m],m.compatible));
      playButton.className="filePlay";playButton.disabled=!done && !!transfer;
      playButton.title=playButton.textContent+" · "+m.title;
      li.append(playButton);
    }
    r.toggle=control("•••",()=>setManagement(expandedKey===m.key?null:m.key));
    r.toggle.setAttribute("aria-label","管理下载 · "+m.title);
    r.toggle.className="fileManage";
    const actions=r.actions=node("div",null,"fileActions");
    actions.append(node("span",[m.detail,mb(m.bytes),m.compatible?"兼容影片":""].filter(Boolean).join(" · ")));
    if(!m.unavailable && !m.subtitle && !m.pictureLabel && done && navigator.onLine)
      actions.append(control(m.library||m.kind==="video"?"更新播放资料":"更新歌词与章节",async()=>{
        await videoArt(m);await refreshGuide(m);if(live(who))status("已更新「"+m.title+"」的本机播放资料。");
      }));
    actions.append(control("移除下载",async()=>{
      if(!confirm("从这台设备移除「"+m.title+"」的下载？待同步进度会保留。"))return;
      const reason=(await protectedAudio(who,items)).get(m.key);
      if(!live(who))return;
      if(reason)throw Error(reason);
      if(transfer)throw Error("请先暂停当前下载。");
      if(playing?.m.key===m.key)playerStop();
      await lastSave;
      if(!await mediaStore.remove(m))throw Error("下载已经变化或正在使用，请刷新后重试。");
      expandedKey=null;await render();
    }));
    li.append(r.toggle,actions);
    return li;
  }
  function showCollection(items,points,who,nativeRecent){
    const byWork=new Map(points.map(p=>[p.key,p]));
    const {sets}=mediaSets.collect({items,points:byWork});
    sets.sort((a,b)=>b.used-a.used || b.downloaded-a.downloaded || a.title.localeCompare(b.title,"zh-CN",{numeric:true}));
    showFeature(sets,nativeRecent);
    const partial=items.filter(m=>!m.size || m.size!==m.bytes);
    if(partial.length){
      const rows=partial.map(item=>({item,words:[item.title,item.collection,item.detail,mediaSets.label(item)].join("").normalize("NFKC").toLocaleLowerCase().replace(/\s+/g,"")}));
      sets.unshift({kind:"partial",id:"partial",title:"未完成下载",rows});
    }else if(category==="partial")category="all";
    const types=$("savedTypes"),list=$("mediaSaved");
    downloadShelf.clearArt();
    types.replaceChildren();list.replaceChildren();
    for(const [kind,label] of Object.entries({all:"全部",...kindName,partial:"未完成"})){
      if(kind==="partial" && !partial.length)continue;
      const b=control(label,()=>{category=kind;filter();});
      b.dataset.kind=kind;types.append(b);
    }
    groups=sets.map(set=>{
      const {kind,title,rows,id}=set,section=node("section"),header=node("div",null,"savedHeading");
      const count=kind==="partial"?rows.length+" 项":kind==="video" && !set.best.item.series?"影片":mediaSets.countLabel(rows,kind);
      section.dataset.kind=kind;
      const icon=downloadShelf.icon(kind==="partial"?"drive":kind);
      const image=rows.find(r=>!r.item.unavailable && r.item.artBytes);
      if(image){
        const art=node("span",null,"savedPicture");art.append(icon);header.append(art);
        downloadShelf.observeArt(art,image.item);
      }else header.append(icon);
      header.append(node("h2",title),node("span",count));
      const ul=node("ul");
      for(const r of rows){r.li=savedRow(r,who,items);ul.append(r.li);}
      const more=control("",()=>{
        if(expanded.has(id)){expanded.delete(id);header.scrollIntoView({block:"nearest"});}
        else expanded.add(id);
        filter();
      });
      more.className="fileMore";section.append(header,ul,more);list.append(section);
      let preview=5;
      while(rows[preview]?.variant && mediaSets.label(rows[preview].item)===mediaSets.label(rows[preview-1].item))preview++;
      return {set,section,more,rows,preview};
    });
    if(picker===null)showPicker(!items.length && navigator.onLine);
    setManagement(expandedKey);filter();
  }
  async function manage(item,point){
    await open();
    if(!live(item.owner) || viewName!=="media")return;
    const conflict=point?.conflict && [...$("mediaConflicts").children].find(el=>el.dataset.key===point.key);
    if(conflict){
      conflict.scrollIntoView({block:"center"});
      conflict.querySelector("button")?.focus({preventScroll:true});return;
    }
    for(const {set,rows} of groups){
      const r=rows.find(row=>row.item.key===item.key);
      if(!r)continue;
      expanded.add(set.id);filter();setManagement(item.key);
      r.li.scrollIntoView({block:"center"});r.toggle.focus({preventScroll:true});return;
    }
    status("本机下载已变化，请重新选择。");
  }
  function back(){
    if(viewName!=="media")return false;
    if(playing){playerStop();lastSave.then(render).catch(e=>status(e.message));}
    else if(picker && !$("mediaReview").hidden)review(false);
    else if(picker && groups.length)showPicker(false);
    else if(expandedKey)setManagement(null);
    else if($("savedQuery").value || category!=="all"){resetBrowse();filter();}
    else return false;
    return true;
  }
  async function render(){
    const who=owner;
    if(live(who) && viewName==="shelf")return renderShelf();
    if(!live(who) || viewName!=="media")return;
    const ticket=++requestId;
    const prior=await localGroups.snapshot(who);
    const [all,points,last]=await Promise.all([mediaStore.rows("items",who),mediaStore.rows("points",who),
      nativeAudio?readerDeviceSession.readPreference("lastAudio:"+who):null]);
    if(!live(who) || viewName!=="media" || ticket!==requestId)return;
    await localGroups.prepare(who,prior,null,{items:all});
    if(!live(who) || viewName!=="media" || ticket!==requestId)return;
    if(playing?.queue){
      const q=playing.queue,latest=new Map(all.map(m=>[m.key,m]));
      if(q.group!==localGroups.scope() || q.tracks.some(m=>{
        const row=latest.get(m.key);
        return !row || row.unavailable || !localGroups.visible(row) || !offlinePlaylist.matches(m,row);
      })){
        playerStop();status("队列中的下载或分组已变化，请重新选择。");
      }
    }
    const rows=all.filter(localGroups.visible);
    const bytes=rows.reduce((total,m)=>total+m.bytes+(m.artBytes||0),0);
    const recent=last && rows.find(m=>!m.unavailable && nativeFor(m) && m.key===last.key && m.generation===last.generation);
    const resumeListening=$("mediaResumeListening");resumeListening.hidden=!recent;
    if(recent){resumeListening.textContent="继续上次后台收听 · "+recent.title;resumeListening.onclick=()=>background(recent).catch(e=>status(e.message));}
    showCollection(rows,points,who,recent);
    const resume=$("mediaResumeAll"),unfinished=rows.filter(m=>!m.unavailable && !localGroups.hidden(m) && m.size!==m.bytes).sort(mediaStore.resumeOrder);
    resume.hidden=!unfinished.length;resume.disabled=Boolean(transfer);resume.onclick=()=>queue(unfinished,false).catch(e=>status(e.message));
    const dirty=points.filter(p=>p.dirty && (!localGroups.enabled() || rows.some(m=>m.id===p.chapter && m.kind===p.kind)));
    $("mediaSpace").textContent=(localGroups.scope()?$("copyScope").selectedOptions[0].textContent+" · ":"")+rows.length+" 项下载 · "+mb(bytes)+(dirty.length?" · "+dirty.length+" 项进度待同步":"");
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
  async function open(refresh=false,download=false){
    resetBrowse();picker=download?true:null;
    if(!transfer)status("");
    if(download)showPicker(true);
    window.scrollTo(0,0);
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
        if(downloadBudget.receive(reply,nativePort))return;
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
    $("mediaAdd").onclick=()=>showPicker(!picker);
    $("savedQuery").oninput=filter;
    $("savedReset").onclick=()=>{resetBrowse();filter();};
    $("mediaReviewToggle").onclick=()=>review($("mediaReview").hidden);
    $("mediaClear").onclick=()=>deselect();
    $("mediaBack").onclick=()=>run(async()=>{playerStop();await lastSave;tell();await shelf();});
    $("mediaSearch").onsubmit=e=>{e.preventDefault();search().catch(e=>status(e.message));};
    $("mediaKind").onchange=()=>search().catch(e=>status(e.message));
    $("mediaMore").onclick=()=>search(true).catch(e=>status(e.message));
    $("mediaDownload").onclick=()=>queue([...chosen.values()],$("mediaCompatible").checked,true).catch(e=>status(e.message));
    $("mediaPause").onclick=()=>transfer?.controller.abort();
    $("mediaSync").onclick=async()=>{
      try{
        if(!navigator.onLine){status("当前离线，播放位置保留在本机，联网后再同步。");return;}
        activityMeter.sample(true);
        const identity=await identify();
        if(identity.organizerVersion>=1)localGroups.recheck();
        if(!transfer)status("");
        await Promise.all([sync(),activityMeter.flush(true)]);
        if(activityMeter.message())status(activityMeter.message());
        else if(!transfer && live(identity.owner) && !$("mediaStatus").textContent)
          status($("copyWarning").hidden?"影音进度已同步。":"分组未能更新，请联网后重新同步。");
      }catch(e){status(e.message);}
    };
    document.addEventListener("visibilitychange",()=>{if(document.hidden)storePosition();});
    window.addEventListener("pagehide",()=>storePosition());
  }
  async function playSaved(row,queue){
    if(!live(row.owner))return;
    await open();
    try{await play(row,queue);}
    catch(e){status(e.message);}
  }
  function resume(items){
    if(!transfer && items.length && items.every(m=>live(m.owner) && !m.unavailable))
      queue(items,false).catch(e=>tell(e.message,true));
  }
  // A mixed group already owns the durable list. Reuse the regular media
  // range checks, progress records, artwork and space-management locks.
  async function downloadMember(who,item,compatible,controller,progress){
    if(!live(who) || transfer)throw Error("请等待当前影音下载完成。");
    const task={who,controller,organizer:true,guides:[],progress};
    transfer=task;
    try{
      await downloadShelf.duringTransfer(who,"media",async()=>{
        if(!live(who) || controller.signal.aborted)throw Error("下载已暂停。");
        const [job]=await mediaStore.schedule(who,[item],compatible);
        if(!job)return;
        task.current=job;
        await mediaStore.transferState(job,false);
        try{await download(job,task);}
        catch(e){
          if(e===heldByOwner)throw new HiddenDownload();
          if(!controller.signal.aborted)await mediaStore.transferState(job,downloadShelf.failure(e));
          throw e;
        }
      });
    }finally{
      if(transfer===task)transfer=null;
    }
  }
  async function downloadFilms(account,items,compatible){
    if(!live(account) || transfer || !items.length)return;
    await shelf();
    if(!live(account) || transfer)return;
    window.scrollTo(0,0);
    await queue(items,compatible);
  }
  return {init,open,manage,back,reset,sync,render,search,downloadMember,downloadFilms,resumeMoved,playSaved,resume,nativeFor,protectedAudio,
    pause:()=>transfer?.controller.abort(),busy:()=>!!transfer,current:()=>transfer?.current};
})();
