"use strict";

// The video element owns playback and track state. This layer handles display,
// input and transient controls, without writing its own playback checkpoints.
const cinema=(()=>{
  // Shared by the online catalog, player and the on-device directory.
  // A numeric season must not accidentally select a custom named season.
  function episodeQuery(term,season,across=true){
    const value=term.normalize("NFKC").toLowerCase().replace(/\s/g,"");
    const local=/^(?:第)?(\d+)(?:集)?$/.exec(value);
    if(local)return {season,number:Number(local[1])};
    if(!across)return null;
    const pair=/^s(\d+)e(\d+)$/.exec(value) || /^(?:第)?(\d+)季(?:第)?(\d+)(?:集)?$/.exec(value);
    return pair && {season:Number(pair[1]),number:Number(pair[2]),qualified:true};
  }
  const paths={
    locked:"M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v2",
    unlocked:"M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0m-4 8v2",
    fast:"M3 5v14l9-7Zm10 0v14l9-7Z",
    sun:"M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
    play:"M7 4v16l13-8Z",pause:"M8 5v14m8-14v14",
    sound:"M3 9h4l5-4v14l-5-4H3ZM16 8q4 4 0 8m3-11q7 7 0 14",
    mute:"M3 9h4l5-4v14l-5-4H3Zm13 0 6 6m0-6-6 6",
    full:"M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5",
    shrink:"M4 9h5V4m6 0v5h5M9 20v-5H4m16 0h-5v5",
    close:"M6 6l12 12M6 18 18 6",next:"M5 5v14l11-7ZM19 5v14",
    tracks:"M3 5h18v14H3Zm4 6h5m3 0h2M7 15h2m3 0h5",
    episodes:"M3 5h7v6H3Zm11 0h7v6h-7ZM3 15h7v5H3Zm11 0h7v5h-7Z",
    rewind:"M7 3 3 7l5 2M4 7a10 10 0 1 1-1 9",
    forward:"M17 3l4 4-5 2m4-2a10 10 0 1 0 1 9",
  };
  const svg=name=>`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
  const button=(name,label,icon=name)=>`<button type="button" data-film="${name}" aria-label="${label}" title="${label}">${icon?svg(icon):""}</button>`;
  const clamp=(n,lo,hi)=>Math.max(lo,Math.min(n,hi));
  function clock(seconds){
    if(!Number.isFinite(seconds))return "--:--";
    const n=Math.max(0,Math.floor(seconds)),h=Math.floor(n/3600),m=Math.floor(n/60)%60;
    return (h?h+":"+String(m).padStart(2,"0"):m)+":"+String(n%60).padStart(2,"0");
  }
  // Probe only already-authorized household streams and local downloads.
  // The muted, detached decoder never plays, owns tracks or writes progress.
  function framePreview(video,canvas){
    let decoder,source,target,issued,painted,wake,timeout,expiry,busy=false,last=0;
    function near(time){
      return time!=null && Math.abs(time-target)<=.2;
    }
    function distant(time){
      return Math.abs(time-target)>Math.max(1,video.duration*.12);
    }
    function refreshFrame(){
      // A new sample replaces the previous one in place. While moving,
      // allow a brief gap between decodes but drop large discontinuities.
      clearTimeout(expiry);
      canvas.hidden=painted==null || distant(painted);
      if(!canvas.hidden && !near(painted)){
        expiry=setTimeout(()=>{canvas.hidden=true;},240);
      }
    }
    function release(){
      clearTimeout(wake);
      clearTimeout(timeout);
      clearTimeout(expiry);
      painted=null;
      if(decoder){
        decoder.onloadedmetadata=decoder.onseeked=decoder.onerror=null;
        decoder.removeAttribute("src");
        decoder.load();
        decoder=null;
      }
      busy=false;
      canvas.hidden=true;
      // Clear even a previous frame from the same video on cancellation.
      if(issued!=null)canvas.getContext("2d")?.clearRect(0,0,canvas.width,canvas.height);
    }
    function reset(){
      release();
      source=null;
      target=issued=null;
      last=0;
    }
    function request(){
      if(!decoder || busy || decoder.readyState<1 || !decoder.videoWidth || !decoder.videoHeight)return;
      if(source!==video.currentSrc)return reset();
      clearTimeout(wake);
      if(near(issued))return;
      // Coalesce fast movement into one seek at a time.
      const delay=160-(performance.now()-last);
      if(delay>0){
        wake=setTimeout(request,delay);return;
      }
      last=performance.now();
      issued=target;
      busy=true;
      clearTimeout(timeout);
      timeout=setTimeout(release,3500);
      try{decoder.currentTime=issued;}catch{release();}
    }
    function start(){
      if(!source || source!==video.currentSrc)return;
      const probe=decoder=document.createElement("video");
      probe.muted=true;probe.playsInline=true;probe.preload="metadata";
      probe.onloadedmetadata=request;
      probe.onerror=release;
      probe.onseeked=()=>{
        busy=false;
        clearTimeout(timeout);
        if(source!==video.currentSrc)return reset();
        if(distant(issued)){
          // A reversal may return to this time before the next sample.
          // The discarded frame was never painted, so allow another seek.
          issued=null;return request();
        }
        const w=probe.videoWidth,h=probe.videoHeight;
        if(!w || !h || probe.readyState<2)return release();
        const scale=Math.min(canvas.width/w,canvas.height/h);
        try{
          const ctx=canvas.getContext("2d",{alpha:false});
          ctx.clearRect(0,0,canvas.width,canvas.height);
          ctx.drawImage(probe,(canvas.width-w*scale)/2,(canvas.height-h*scale)/2,w*scale,h*scale);
          painted=issued;
          refreshFrame();
          if(!near(issued))request();
        }catch{release();}
      };
      timeout=setTimeout(release,3500);
      probe.src=source;
    }
    function show(time){
      const src=video.currentSrc;
      if(!src)return;
      if(!source){
        const url=new URL(src);
        if(url.protocol!=="blob:" && !(url.origin===location.origin && url.pathname.startsWith("/api/v1/play/video/")))return;
        source=src;
        // A simple tap or a short flick does not need a second decoder.
        wake=setTimeout(start,120);
      }
      const aligned=near(painted);
      target=Math.min(time,Math.max(0,video.duration-.05));
      if(painted!=null && (aligned || near(painted) || distant(painted)))refreshFrame();
      if(decoder && !near(issued))request();
    }
    return {show,reset};
  }
  let active;
  function back(){
    if(!active)return false;
    if(active.cancelInput())return true;
    if(active.panel.open){active.dismiss();return true;}
    if(active.full()){active.expand(false);return true;}
    return false;
  }

  // Keep text styling independent from the chosen language, the saved
  // playback position and any subtitles already rendered into the picture.
  let viewer=null;
  function setViewer(owner){
    viewer=owner;
    active?.captions?.load(owner);
  }
  function captionControls(video,listen,owner){
    const group=document.createElement("details");
    group.className="filmCaptions";
    group.innerHTML=`<summary>字幕样式<small></small></summary>
      <div class="cueSample" aria-hidden="true"><span>风从山谷吹来</span></div>
      <div class="cueScale" role="group" aria-label="字幕大小"></div>
      <div class="cueColors" role="group" aria-label="字幕配色"></div>`;
    const sizes={small:"小",normal:"标准",large:"大",largest:"特大"};
    const colors={soft:"白字",gold:"浅黄",outline:"描边",solid:"黑底"};
    const summary=group.querySelector("small");
    let key,size,tone;
    function draw(){
      video.dataset.cueSize=group.dataset.cueSize=size;
      video.dataset.cueTone=group.dataset.cueTone=tone;
      summary.textContent=sizes[size]+" · "+colors[tone];
      for(const b of group.querySelectorAll("button")){
        b.setAttribute("aria-pressed",String(b.value===size || b.value===tone));
      }
    }
    function load(profile){
      key=profile ? "reader.cinema.captions."+profile : null;
      size="normal";tone="soft";
      if(key)try{
        const saved=JSON.parse(localStorage.getItem(key));
        if(saved && Object.hasOwn(sizes,saved.size) && Object.hasOwn(colors,saved.tone)){
          size=saved.size;tone=saved.tone;
        }
      }catch{}
      draw();
    }
    for(const [box,labels] of [[".cueScale",sizes],[".cueColors",colors]]){
      for(const [value,label] of Object.entries(labels)){
        const b=document.createElement("button");
        b.type="button";b.value=value;b.textContent=label;
        b.onclick=()=>{
          if(labels===sizes)size=value;else tone=value;
          draw();
          if(key)try{localStorage.setItem(key,JSON.stringify({size,tone}));}catch{}
        };
        group.querySelector(box).append(b);
      }
    }
    function available(){
      group.hidden=!Array.from(video.textTracks).some(t=>
        t.mode==="showing" && (t.kind==="subtitles" || t.kind==="captions"));
    }
    for(const event of ["change","addtrack","removetrack"])listen(video.textTracks,event,available);
    listen(video,"loadedmetadata",available);
    available();load(owner);
    return {group,load};
  }

  function mount(host,video,{title,panes={},next,brightness=1,profile=viewer,playlist=false}){
    const abort=new AbortController();
    const listen=(el,name,fn)=>el.addEventListener(name,fn,{signal:abort.signal});
    host.classList.add("cinema");
    host.setAttribute("role","region");
    host.setAttribute("aria-label","视频播放器");
    host.tabIndex=0;
    host.innerHTML=`
      <div class="filmTouch" aria-hidden="true"></div>
      <div class="filmTop"><span></span>${button("lock","锁定触控","unlocked")}</div>
      <div class="filmGesture" hidden aria-hidden="true"><span></span><strong></strong><i></i><b></b></div>
      <div class="filmTransport">
        ${button("rewind","后退 10 秒")}${button("play","播放")}${button("forward","前进 10 秒")}
      </div>
      <div class="filmFoot">
        <div class="filmPreview" hidden aria-hidden="true">
          <canvas width="384" height="216" hidden></canvas>
          <b hidden></b>
          <div><strong></strong><span></span></div>
        </div>
        <input type="range" aria-label="播放进度" min="0" max="0" value="0" step="0.1" disabled>
        <div class="filmControls">
          ${button("jump","跳转到指定时间",null)}
          ${next?button("next",playlist?"下一部":"下一集"):""}
          <span class="filmSpacer"></span>
          ${button("sound","音量")}
          ${button("speed","播放速度",null)}
          ${panes.tracks?button("tracks","字幕与音轨"):""}
          ${panes.episodes?button("episodes",playlist?"选片":"选集"):""}
          ${button("full","全屏")}
        </div>
      </div>
      <output class="filmHint" role="status"></output>
      <dialog class="filmSheet" aria-label="播放面板"><div class="filmHeading"><strong></strong>${button("close","关闭面板")}</div><div class="filmBody"></div></dialog>`;
    video.controls=false;video.playsInline=true;host.prepend(video);
    const pick=s=>host.querySelector(s);
    const btn=id=>pick('[data-film="'+id+'"]');
    const panel=pick(".filmSheet"),body=pick(".filmBody"),touch=pick(".filmTouch");
    const range=pick(".filmFoot input"),hint=pick(".filmHint");
    const full=()=>host.classList.contains("filmFull");
    const captions=panes.tracks && captionControls(video,listen,profile);
    const inlineCaptions=panes.tracks?.id==="watchTracks";
    if(inlineCaptions)panes.tracks.append(captions.group);
    range.title="向上拖动后左右精调，松开跳转";
    range.setAttribute("aria-description",range.title);
    const duration=()=>Number.isFinite(video.duration)&&video.duration>0?video.duration:0;
    const preview=pick(".filmPreview"),frames=framePreview(video,preview.querySelector("canvas"));
    let marker,idle,feedback,tapTimer,gesture,previousTap,dragging,slider;
    const holdOptions=[0,2,2.5,3],holdKey="reader.cinema.holdRate";
    let holdRate=2,holdTimer,locked=false;
    try{
      const saved=localStorage.getItem(holdKey);
      if(saved!==null && holdOptions.includes(Number(saved)))holdRate=Number(saved);
    }catch{}
    const meter=pick(".filmGesture");
    let meterTimer;
    function clearMeter(delay=0){
      clearTimeout(meterTimer);
      host.classList.remove("filmAdjusting");
      if(delay)meterTimer=setTimeout(()=>meter.hidden=true,delay);
      else meter.hidden=true;
    }
    function showMeter(type,value){
      clearTimeout(meterTimer);
      const light=type==="light",faster=type==="hold";
      const bar=meter.querySelector("i");
      const percent=Math.round(value*100);
      const icon=faster?"fast":light?"sun":value?"sound":"mute";
      if(meter.dataset.icon!==icon){
        meter.dataset.mode=type;meter.dataset.icon=icon;
        meter.querySelector("span").innerHTML=svg(icon);
      }
      meter.querySelector("strong").textContent=faster?value+"× 加速中":light?"亮度":"音量";
      meter.querySelector("b").textContent=faster?"松手恢复":percent+"%";
      bar.style.setProperty("--level",clamp(light?(value-.25)/1.25:value,0,1)*100+"%");
      bar.hidden=faster;
      meter.hidden=false;
      host.classList.add("filmAdjusting");
    }
    // A source change or an episode hand-off must see the chosen speed,
    // even when its metadata loads while a finger is still down.
    function speed(){return gesture?.normalRate ?? video.playbackRate;}
    function finishHold(g){
      clearTimeout(holdTimer);
      if(g?.normalRate==null)return;
      const normal=g.normalRate;
      delete g.normalRate;
      if(video.playbackRate===g.fastRate)video.playbackRate=normal;
      clearMeter();
    }
    function scheduleHold(g){
      if(holdRate<=video.playbackRate || video.paused || video.ended)return;
      holdTimer=setTimeout(()=>{
        if(gesture!==g || g.axis || locked || panel.open || document.hidden ||
          video.paused || video.ended || video.error || video.playbackRate>=holdRate)return;
        g.normalRate=video.playbackRate;
        g.fastRate=holdRate;
        try{video.playbackRate=holdRate;}catch{delete g.normalRate;return;}
        previousTap=null;g.axis="hold";
        showMeter("hold",holdRate);
      },450);
    }
    function setLock(value){
      if(value===locked || (value && (!full() || panel.open)))return;
      cancel();
      locked=value;
      host.classList.toggle("filmLocked",locked);
      const lock=btn("lock");
      label(lock,locked?"解锁触控":"锁定触控",locked?"locked":"unlocked");
      lock.append(locked?"解锁":"锁定");
      flash(locked?"触控已锁定 · 轻触显示解锁按钮":"触控已解锁",1750);
      reveal();
    }
    function cancelInput(){
      if(locked){setLock(false);return true;}
      if(!dragging && !gesture)return false;
      cancel();
      return true;
    }
    function flash(message,ms=1150){
      clearTimeout(feedback);hint.textContent=message;
      if(ms)feedback=setTimeout(()=>hint.textContent="",ms);
    }
    function reveal(){
      host.classList.remove("filmIdle");
      clearTimeout(idle);
      if((locked || !video.paused) && !panel.open)idle=setTimeout(()=>{
        if((locked || !video.paused) && !dragging && !gesture && !panel.open)host.classList.add("filmIdle");
      },2850);
    }
    function redraw(){
      const d=duration(),time=dragging?dragging.time:video.currentTime;
      range.max=d;range.value=time||0;
      range.disabled=!d;
      range.style.setProperty("--played",d?(time/d*100)+"%":"0%");
      const text=clock(time)+" / "+clock(video.duration);
      if(btn("jump").textContent!==text)btn("jump").textContent=text;
      range.setAttribute("aria-valuetext",text);
    }
    function label(el,name,icon){
      el.setAttribute("aria-label",name);el.title=name;el.innerHTML=svg(icon);
    }
    function showPlayback(){
      label(btn("play"),video.paused?"播放":"暂停",video.paused?"play":"pause");
      btn("play").classList.toggle("isPlaying",!video.paused);
      reveal();
    }
    function refreshSpeed(){btn("speed").textContent=video.playbackRate+"×";}
    function refreshSound(){label(btn("sound"),"音量与画面",video.muted||!video.volume?"mute":"sound");}
    function setBrightness(value){
      brightness=clamp(value,.25,1.5);
      video.style.filter=Math.abs(brightness-1)<.001?"none":"brightness("+brightness+")";
    }
    function setVolume(value){
      video.volume=clamp(value,0,1);
      video.muted=video.volume===0;
    }
    function seek(time){
      if(!duration())return flash("等待播放时长");
      video.currentTime=clamp(time,0,duration());
      redraw();reveal();
    }
    function skip(seconds){
      if(!duration())return;
      seek(video.currentTime+seconds);
      flash((seconds>0?"快进 ":"后退 ")+Math.abs(seconds)+" 秒 · "+clock(video.currentTime));
    }
    function toggle(){
      reveal();
      if(video.paused)video.play().catch(e=>{if(e.name!=="AbortError")flash("无法播放，请检查影片或尝试兼容播放");});
      else video.pause();
    }
    function paintFull(){
      const expanded=full();
      if(!expanded && locked)setLock(false);
      document.documentElement.classList.toggle("filmExpanded",expanded);
      label(btn("full"),expanded?"退出全屏":"全屏",expanded?"shrink":"full");
      reveal();
    }
    function expand(value){
      host.classList.toggle("filmFull",value);paintFull();
      if(!value && document.fullscreenElement===host)document.exitFullscreen().catch(()=>{});
      if(value && document.fullscreenEnabled && host.requestFullscreen)
        host.requestFullscreen().catch(()=>{ /* WebViews can use the full-window layout. */ });
    }
    function restore(){
      if(marker){marker.replaceWith(body.firstElementChild);marker=null;}
      body.replaceChildren();reveal();
    }
    function dismiss(){
      if(panel.open)panel.close();
      restore();
    }
    function open(name){
      if(locked)return;
      if(gesture || dragging || previousTap)cancel();
      const titles={jump:"指定时间",speed:"播放速度",sound:"音量与画面",tracks:"字幕与音轨",episodes:playlist?"选片":"选集"};
      pick(".filmHeading strong").textContent=titles[name];
      if(name==="speed"){
        const speeds=document.createElement("div");speeds.className="filmSpeeds";
        for(const value of [.5,.75,1,1.25,1.5,1.75,2,2.5]){
          const b=document.createElement("button");
          b.textContent=value+"×";b.setAttribute("aria-pressed",String(video.playbackRate===value));
          b.onclick=()=>{video.playbackRate=value;dismiss();};speeds.append(b);
        }
        const holdLabel=document.createElement("strong");
        holdLabel.className="filmHoldLabel";holdLabel.textContent="长按画面加速";
        const holds=document.createElement("div");holds.className="filmSpeeds filmHoldChoices";
        holds.setAttribute("role","group");holds.setAttribute("aria-label","长按画面加速");
        const note=document.createElement("p");note.className="filmHoldNote";
        note.textContent="播放时按住画面，松手恢复。当前倍速更高时保持不变。";
        for(const value of holdOptions){
          const b=document.createElement("button");
          b.textContent=value?value+"×":"关闭";
          b.setAttribute("aria-pressed",String(holdRate===value));
          b.onclick=()=>{
            holdRate=value;
            try{localStorage.setItem(holdKey,String(value));}catch{}
            dismiss();
            flash(value?"长按加速 "+value+"×":"长按加速已关闭");
          };
          holds.append(b);
        }
        body.append(speeds,holdLabel,holds,note);
      }else if(name==="sound"){
        const adjust=(text,start,min,max,fn)=>{
          const row=document.createElement("label"),input=document.createElement("input"),o=document.createElement("output");
          input.type="range";input.min=min;input.max=max;input.value=Math.round(100*start);
          o.textContent=input.value+"%";input.oninput=()=>{fn(input.value/100);o.textContent=input.value+"%";};
          row.className="filmAdjust";row.append(text,input,o);body.append(row);
        };
        adjust("音量",video.muted?0:video.volume,0,100,setVolume);
        adjust("画面亮度",brightness,25,150,setBrightness);
        const b=document.createElement("button");
        b.textContent=video.muted?"取消静音":"静音";
        b.onclick=()=>{video.muted=!video.muted;if(!video.muted&&!video.volume)video.volume=.5;dismiss();};
        body.append(b);
      }else{
        const node=panes[name];
        if(!node)return;
        marker=document.createComment("player controls");node.before(marker);body.append(node);
        if(name==="tracks" && !inlineCaptions)body.append(captions.group);
      }
      panel.showModal();
      if(name==="jump")body.querySelector("input")?.focus();
      if(name==="episodes"){
        panes.episodes.dispatchEvent(new Event("showepisodes"));
        body.querySelector('[aria-current]')?.scrollIntoView({block:"nearest"});
      }
    }
    listen(panel,"close",()=>{if(!panel.open)restore();});
    listen(panel,"timejump",dismiss);
    listen(panel,"click",e=>{
      if(e.target!==panel)return;
      const b=panel.getBoundingClientRect();
      if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)dismiss();
    });
    btn("lock").append("锁定");
    btn("lock").onclick=()=>setLock(!locked);
    btn("close").onclick=dismiss;
    btn("play").onclick=toggle;
    btn("rewind").onclick=()=>skip(-10);
    btn("forward").onclick=()=>skip(10);
    btn("full").onclick=()=>expand(!full());
    for(const [key,text] of [["tracks","字幕 / 音轨"],["episodes",playlist?"选片":"选集"],["next",playlist?"下一部":"下一集"]]){
      if(!btn(key))continue;
      const caption=document.createElement("span");
      caption.textContent=text;btn(key).append(caption);
    }
    if(next)btn("next").onclick=next;
    for(const key of ["jump","speed","sound","tracks","episodes"]){
      if(btn(key))btn(key).onclick=()=>open(key);
    }
    pick(".filmTop span").textContent=title;
    for(const key of ["rewind","forward"])btn(key).append("10");
    listen(window,"resize",()=>{if(gesture || dragging || previousTap)cancel();});
    function previewAt(time,start,swipe){
      const d=duration();
      if(!d)return;
      const t=clamp(time,0,d);
      if(!dragging){
        // Reserve a line for subtitles when there is room. In a small
        // embedded player the picture gets smaller before the time label.
        const space=range.getBoundingClientRect().top-host.getBoundingClientRect().top;
        const subtitles=Array.from(video.textTracks).some(track=>track.mode==="showing");
        const large=["large","largest"].includes(video.dataset.cueSize);
        const gap=subtitles?clamp(space-(large?113:125),13,clamp(host.clientWidth*.06+14,42,80)+(large?10:0)):12;
        preview.style.setProperty("--gap",gap+"px");
        const width=Math.floor((space-gap-42)*16/9);
        preview.style.setProperty("--max-frame",Math.max(0,width)+"px");
        preview.classList.toggle("timeOnly",width<85);
        flash("");
      }
      dragging={time:t,source:video.currentSrc};
      const delta=Math.floor(t)-Math.floor(start);
      const tenths=Math.round(t*10);
      preview.querySelector("strong").textContent=slider?.fine ? clock(tenths/10)+"."+(tenths%10) : clock(t);
      preview.querySelector("span").textContent=delta?(delta>0?"+":"−")+clock(Math.abs(delta)):"原位置";
      const tip=range.offsetLeft+7+(range.clientWidth-14)*t/d;
      preview.style.setProperty("--target",swipe?"50%":tip+"px");
      const mode=preview.querySelector("b");
      mode.hidden=!slider;
      mode.textContent=slider?.fine?"精调":"上滑精调";
      preview.classList.toggle("fine",!!slider?.fine);
      preview.classList.toggle("long",d>=3600 && host.clientWidth<540);
      preview.hidden=false;
      host.classList.add("filmSeeking");
      if(!preview.classList.contains("timeOnly"))frames.show(t);
      redraw();
      reveal();
    }
    function finish(apply){
      const draft=dragging;
      dragging=null;
      slider=null;
      if(!draft)return;
      frames.reset();
      host.classList.remove("filmSeeking");
      preview.hidden=true;
      if(apply && draft.source===video.currentSrc && duration())seek(draft.time);
      else {redraw();reveal();}
    }
    function moveThumb(e){
      if(!slider || slider.id!==e.pointerId)return;
      const r=range.getBoundingClientRect();
      // Match the 14px thumb's travel. Keep keyboard and assistive input
      // on the native range, and commit a pointer seek only on release.
      const width=Math.max(1,r.width-14),d=duration();
      // Anchor at the last preview, not the playing video. Once lifted,
      // the thumb stays in fine mode until release even if a finger drops.
      if(!slider.fine && dragging && slider.y-e.clientY>=48){
        slider.fine={x:e.clientX,time:dragging.time};
      }
      const fine=slider.fine;
      const target=fine ? fine.time+(e.clientX-fine.x)/width*Math.min(60,d/5)
        : (e.clientX-r.left-7)/width*d;
      previewAt(Math.round(target*10)/10,slider.start,false);
    }
    range.onpointerdown=e=>{
      if(!e.isPrimary || e.button!==0 || gesture || !duration())return;
      e.preventDefault();
      clearTimeout(tapTimer);previousTap=null;
      clearMeter();
      slider={id:e.pointerId,start:video.currentTime,y:e.clientY};
      if(e.pointerType==="mouse")range.focus({preventScroll:true});
      range.setPointerCapture(e.pointerId);
      moveThumb(e);
    };
    range.onpointermove=moveThumb;
    range.onpointerup=e=>{
      if(slider?.id!==e.pointerId)return;
      moveThumb(e);finish(true);
    };
    range.onlostpointercapture=range.onpointercancel=e=>{
      if(slider?.id===e.pointerId)cancel();
    };
    range.onchange=()=>{if(!dragging)seek(Number(range.value));};
    listen(host,"pointerdown",e=>{if(!e.isPrimary)cancel();});
    listen(window,"blur",()=>{if(gesture || dragging || previousTap)cancel();});
    listen(document,"visibilitychange",()=>{if(document.hidden)cancel();});
    listen(video,"pause",()=>{
      if(gesture?.axis==="hold")cancel();
      else clearTimeout(holdTimer);
    });
    for(const name of ["emptied","error","ended"])listen(video,name,()=>{
      if(locked)setLock(false);
      if(gesture || dragging || previousTap)cancel();
    });
    listen(document,"fullscreenchange",()=>{
      if(gesture || dragging)cancel();
      host.classList.toggle("filmFull",document.fullscreenElement===host);paintFull();
    });
    listen(document,"keydown",e=>{
      if(panel.open || e.altKey || e.ctrlKey || e.metaKey || document.querySelector("dialog[open]"))return;
      if(locked){
        reveal();
        if(e.key==="Escape"){e.preventDefault();setLock(false);}
        else if(e.key!=="Tab" && e.target!==btn("lock"))e.preventDefault();
        return;
      }
      if(dragging || gesture?.axis==="hold"){
        if(e.key==="Escape" || e.key==="Tab")cancel();
        e.preventDefault();return;
      }
      if(e.key==="Escape" && full()){e.preventDefault();expand(false);return;}
      if(e.target.closest("input,textarea,select,summary,[contenteditable]") ||
         (!host.contains(e.target) && !(host.id==="screen" && e.target===document.body)))return;
      if((e.key===" " || e.key==="Enter") && e.target.closest("button"))return;
      const commands={" ":toggle,k:toggle,ArrowRight:()=>skip(10),ArrowLeft:()=>skip(-10),
        f:()=>expand(!full()),m:()=>{video.muted=!video.muted;reveal();}};
      if(Object.hasOwn(commands,e.key)){e.preventDefault();commands[e.key]();}
    });
    listen(host,"focusin",event=>{if(event.target!==host || host.matches(":focus-visible"))reveal();});
    listen(host,"pointermove",e=>{if(e.pointerType==="mouse")reveal();});
    for(const event of ["timeupdate","durationchange","loadedmetadata","seeked"])listen(video,event,redraw);
    for(const event of ["play","pause","ended"])listen(video,event,showPlayback);
    listen(video,"ratechange",refreshSpeed);listen(video,"volumechange",refreshSound);
    function cancel(){
      finishHold(gesture);
      clearMeter();
      finish(false);
      gesture=null;previousTap=null;clearTimeout(tapTimer);flash("");reveal();
    }
    // Seek on release only. An interrupted swipe must not write a position.
    touch.oncontextmenu=e=>e.preventDefault();
    touch.onpointerdown=e=>{
      if(locked){reveal();return;}
      if(!e.isPrimary || e.button!==0 || slider){cancel();return;}
      clearTimeout(tapTimer);
      const rect=touch.getBoundingClientRect();
      gesture={id:e.pointerId,x:e.clientX,y:e.clientY,w:rect.width,h:rect.height,at:performance.now(),idle:host.classList.contains("filmIdle"),
        ratio:(e.clientX-rect.left)/rect.width,t:video.currentTime,light:brightness,volume:video.muted?0:video.volume};
      clearMeter();
      touch.setPointerCapture(e.pointerId);
      scheduleHold(gesture);
    };
    touch.onpointermove=e=>{
      const g=gesture;
      if(!g || g.id!==e.pointerId || !e.isPrimary || g.axis==="hold")return;
      const dx=e.clientX-g.x,dy=g.y-e.clientY;
      if(!g.axis && Math.max(Math.abs(dx),Math.abs(dy))>12){
        clearTimeout(holdTimer);
        g.axis=Math.abs(dx)>Math.abs(dy)?"seek":g.ratio<.5?"light":"sound";previousTap=null;
      }
      if(g.axis==="seek" && duration()){
        previewAt(g.t+dx/g.w*Math.min(duration(),180),g.t,true);
      }else if(g.axis==="light"){
        setBrightness(g.light+dy/g.h);showMeter("light",brightness);
      }else if(g.axis==="sound"){
        setVolume(g.volume+dy/g.h);showMeter("sound",video.volume);
      }
    };
    touch.onpointercancel=cancel;
    touch.onlostpointercapture=e=>{if(gesture?.id===e.pointerId)cancel();};
    touch.onpointerup=e=>{
      const g=gesture;
      if(!g || g.id!==e.pointerId || !e.isPrimary)return;
      finishHold(g);
      gesture=null;
      const now=performance.now();
      if(g.axis){
        if(g.axis==="seek")finish(true);
        else if(g.axis!=="hold")clearMeter(650);
        reveal();return;
      }
      if(now-g.at>330){previousTap=null;reveal();return;}
      if(previousTap && now-previousTap.at<320 && Math.abs(previousTap.x-g.x)<45 && Math.abs(previousTap.y-g.y)<45){
        previousTap=null;
        if(g.ratio<.35)skip(-10);else if(g.ratio>.65)skip(10);else toggle();
        return;
      }
      previousTap={x:g.x,y:g.y,at:now};
      tapTimer=setTimeout(()=>{
        previousTap=null;
        if(e.pointerType==="mouse")toggle();
        // The compatibility click may have focused the player between
        // pointerup and this single-tap callback. Use the state at touchdown.
        else if(g.idle||video.paused)reveal();
        else host.classList.add("filmIdle");
      },295);
    };
    setBrightness(brightness);paintFull();refreshSpeed();refreshSound();redraw();showPlayback();
    const view={panel,open,dismiss,expand,full,flash,cancelInput,speed,captions,brightness:()=>brightness,destroy(keepFull=false){
      cancel();dismiss();
      if(!keepFull && full())expand(false);
      captions?.group.remove();
      abort.abort();clearTimeout(idle);clearTimeout(feedback);clearTimeout(tapTimer);
      host.classList.remove("filmLocked","filmIdle","filmAdjusting");
      if(active===view)active=null;
      host.replaceChildren();
    }};
    active=view;return view;
  }
  return {mount,back,clock,setViewer,episodeQuery};
})();
