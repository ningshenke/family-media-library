"use strict";

const listening = (() => {
  let musicMode = false;
  let active = null,
    port = null;
  let generation = 0;
  let nativePlayer = false, nativeTimer, nativeKey;
  const miniSupported = () => !!port && navigator.userAgent.includes("FamilyMiniPlayer/1");
  function nativeCommand(command) {
    if (!miniSupported() || !nativePlayer || !user || !token) return;
    port.postMessage(JSON.stringify({type:"mini",command,generation,artFor:nowPlaying.previewId()}));
  }
  function nativeState(state) {
    clearTimeout(nativeTimer);
    nativePlayer = !!state;
    if (!state) nativeKey = null;
    if (!active && !state?.pending) nowPlaying.render(state ? {...state,key:nativeKey,native:true} : null);
    if (state && !document.hidden) nativeTimer = setTimeout(()=>nativeCommand("state"),900);
  }
  function launch(message,book) {
    nowPlaying.render(null);
    nativeKey = message.queue ? "queue" : message.spoken ? "spoken" : book?.id;
    nativePlayer = miniSupported();
    port.postMessage(JSON.stringify(message));
  }
  function signedIn() {
    if (user && token) port?.postMessage(JSON.stringify({type:"ready"}));
  }
  async function restore(channel,event) {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (channel !== port || !message) return;
    if (message.type === "foreground") {
      signedIn();
      nativeCommand("state");
      refreshHomeMedia();
      // A short trip to the launcher may not change WebView visibility.
      window.fileOrganizer?.wakePositions?.();
      return;
    }
    if (message.type === "mini" && message.generation===generation && nativePlayer && user && token) {
      nativeState(message.state);
      return;
    }
    if (message.type !== "recover" || !/^[a-f0-9]{64}$/.test(message.id) || !user || !token) return;
    const turn = ++generation;
    try {
      const grant = await api("/listen/recover","POST",{id:message.id});
      if (turn === generation && channel === port) launch({type:"resume",id:message.id,...grant});
    } catch (error) {
      if (turn !== generation || channel !== port) return;
      if ([403,404,409].includes(error.status)) {
        channel.postMessage(JSON.stringify({type:"forget",id:message.id}));
        if (error.status === 409) notice(error.message);
      } else if (error.status !== 401) notice("暂时无法恢复收听，可重新进入书房再试。");
    }
  }
  async function request(control, method = "GET", body, path = "/listen") {
    const response = await fetch("/api/v1" + path, {
      method,
      headers: {
        Authorization: "Bearer " + control,
        "Content-Type": "application/json",
      },
      cache: "no-store",
      body: body === undefined ? undefined : JSON.stringify(body),
      keepalive: method === "PUT",
    });
    const result = await response.json();
    if (!response.ok)
      throw Object.assign(Error(result.error?.message || "听书服务暂不可用"), {
        status: response.status,
      });
    return result;
  }

  function playerPath(s){return s.queue?"/music/player":"/listen";}
  function paint(s) {
    if (!s || active!==s || !s.audio) return;
    const item = s.chapters[s.index];
    if (!item) return;
    nowPlaying.render({
      source:s.audio, key:s.queue ? "queue" : s.id, work:item.book || s.id, chapter:item.id,
      title:item.title, album:item.album || s.title, artist:item.artist,
      part:s.index+1,parts:s.chapters.length,queue:!!s.queue,
      music:s.kind==="music", playing:!s.audio.paused && !s.audio.ended, failed:s.failed,
      position:Math.round(s.audio.currentTime*1000), duration:Math.round(s.audio.duration*1000),
      prev:s.index>0 || s.mode==="all", next:s.index+1<s.chapters.length || s.mode==="all"
    });
  }
  function pauseForMedia() {
    nativeCommand("pause");
    if (!active) return;
    active.held = true;
    active.audio?.pause();
    mediaKeys(null);
  }
  function beforePlay() {
    pauseSpeech();
    for (const el of $("nasPlayer").querySelectorAll("audio,video")) el.pause();
  }
  function mediaKeys(s) {
    const session = navigator.mediaSession;
    if (!session) return;
    const item = s?.chapters[s.index];
    if (typeof MediaMetadata!=="undefined") {
      session.metadata = item ? new MediaMetadata({title:item.title,artist:item.artist || "",album:item.album || s.title}) : null;
    }
    for (const [key,command] of [["previoustrack","prev"],["nexttrack","next"]]) {
      try {
        session.setActionHandler(key,s ? ()=>{ if (active===s) action(()=>operate(command)); } : null);
      } catch { /* Optional on WebView and older browsers. */ }
    }
  }
  async function operate(command,value) {
    const s = active;
    if (!s) {
      if (["toggle","prev","next"].includes(command)) beforePlay();
      nativeCommand(command);
      return;
    }
    if (command==="expand") return nowPlaying.expand();
    if (command==="stop") {
      await leave();
      refreshHomeMedia();
      return;
    }
    if (!s.audio || s.failed) return;
    if (command==="seek") {
      if (s.ready && Number.isFinite(value)) s.audio.currentTime = value/1000;
      return;
    }
    if (command==="volume") { s.audio.volume = value/100; return; }
    if (command==="toggle" && !s.audio.paused) {
      s.audio.pause();
      await record(s);
      return;
    }
    beforePlay();
    s.held = false;
    if (command==="toggle") {
      if (s.audio.ended) s.audio.currentTime = 0;
      const audio=s.audio;
      try { await audio.play(); } catch(error) {
        if (error.name!=="AbortError" || (!audio.paused && s.audio===audio)) throw error;
      }
    } else await advance(s,command==="prev" ? -1 : 1);
  }
  function record(s) {
    if(s?.mutating) return s.mutating.then(()=>record(s),()=>record(s));
    const audio = s?.audio;
    if (
      !s ||
      s.failed ||
      !s.ready ||
      !audio ||
      !Number.isFinite(audio.duration) ||
      audio.duration <= 0
    )
      return Promise.resolve();
    const durationMs = Math.round(audio.duration * 1000);
    const positionMs = Math.min(
      durationMs,
      Math.max(0, Math.round(audio.currentTime * 1000)),
    );
    s.pending = { chapter: s.audio.dataset.chapter, positionMs, durationMs };
    if (!s.writer) {
      s.writer = (async () => {
        while (s.retry || s.pending) {
          const value = s.retry || s.pending;
          if (value === s.pending) s.pending = null;
          if (
            s.progress.chapter === value.chapter &&
            s.progress.positionMs === value.positionMs &&
            s.progress.durationMs === value.durationMs
          )
            continue;
          try {
            s.retry = value;
            s.progress = await request(s.control, "PUT", {
              ...value,
              revision: s.progress.revision,
            },playerPath(s));
            s.retry = null;
          } catch (error) {
            if (
              error.status === 409 ||
              error.status === 401 ||
              error.status === 404
            ) {
              s.failed = true;
              s.audio?.pause();
            }
            if (s === active) {
              $("audioMessage").textContent = error.message;
              paint(s);
              if (!s.failed) {
                clearTimeout(s.retryTimer);
                s.retryTimer = setTimeout(() => { if (active === s) record(s).catch(() => {}); }, 5000);
              }
            }
            throw error;
          }
        }
      })().finally(() => {
        s.writer = null;
      });
    }
    return s.writer;
  }
  function detach() {
    const s = active;
    active = null;
    if (s) { s.controls.close(); clearTimeout(s.retryTimer);clearInterval(s.refreshTimer); }
    if (s?.audio) {
      s.audio.pause();
      s.audio.removeAttribute("src");
      s.audio.load();
    }
    if (s) mediaKeys(null);
    nowPlaying.render(null);
    musicStage.clear();
    $("audioSurface").replaceChildren();
    $("audioChapter").replaceChildren();
    $("audioMessage").textContent = "";
  }
  async function leave() {
    const s = active;
    if (!s) return;
    s.audio?.pause();
    try {
      if (!s.failed) await record(s);
    } finally {
      if (active===s) detach();
    }
  }
  async function chapter(s, index, positionMs) {
    if (s !== active || index < 0 || index >= s.chapters.length) return;
    const sleepStops = s.controls.stops;
    if (s.audio) {
      s.audio.pause();
      await record(s);
      if (s !== active || s.failed) return;
      s.ready = false;
      s.audio.removeAttribute("src");
      s.audio.load();
    }
    const item = s.chapters[index],
      audio = document.createElement("audio");
    positionMs ??= item.resumeMs || 0;
    if (s.spoken) item.resumeMs = 0;
    s.index = index;
    s.audio = audio;
    audio.dataset.chapter=item.id;
    activityMeter.attach(audio,s.kind,item.book || s.id);
    s.ready = false;
    $("audioChapter").selectedIndex = index;
    $("audioPrev").disabled = index === 0 && s.mode!=="all";
    $("audioNext").disabled = index + 1 === s.chapters.length && s.mode!=="all";
    audio.defaultPlaybackRate = s.ratePercent / 100;
    audio.volume = $("audioVolume").valueAsNumber/100;
    audio.preload = "auto";
    audio.setAttribute("aria-label", item.title);
    const current = () => s === active && s.audio === audio && !s.failed;
    for (const event of ["timeupdate","durationchange","play","pause","ended","error"]) {
      audio.addEventListener(event,()=>{ if (active===s && s.audio===audio) paint(s); });
    }
    const save = () => {
      if (current()) record(s).catch(() => {});
    };
    audio.onloadedmetadata = () => {
      if (!current()) return;
      audio.currentTime = Math.min(
        positionMs / 1000,
        Number.isFinite(audio.duration) ? audio.duration : positionMs / 1000,
      );
      s.ready = true;
      audio.playbackRate = s.ratePercent / 100;
      s.controls.checkDeadline();
      if (s.controls.stops !== sleepStops || s.held) return;
      audio.play().catch((e) => {
        // An intentional pause can arrive before Chromium resolves play().
        if (e.name==="AbortError" && audio.paused) return;
        if (current())
          $("audioMessage").textContent =
            e.name === "NotAllowedError"
              ? "点播放开始收听。"
              : "无法播放当前音频：" + e.message;
      });
    };
    audio.onpause = audio.onseeked = save;
    audio.onplay = () => {
      if (!current() || watching) { audio.pause(); return; }
      beforePlay();
      s.held=false;
      mediaKeys(s);
      s.controls.onPlay();
      if (s.queue || s.spoken) save();
    };
    audio.ontimeupdate = () => {
      if (!current()) return;
      s.controls.checkDeadline();
      if (Date.now() - s.lastSave >= 5000) {
        s.lastSave = Date.now();
        save();
      }
    };
    audio.onended = async () => {
      if (!current() || s.controls.atEnd()) return;
      const before = s.controls.stops;
      try {
        await record(s);
        if (current() && before === s.controls.stops && !s.controls.atEnd()) await advance(s,1,true);
      } catch (error) {
        if (current()) $("audioMessage").textContent = error.message;
      }
    };
    audio.onerror = () => {
      if (current()) {
        s.failed=true;
        $("audioMessage").textContent =
          "音频载入失败，请检查连接、原文件或当前设备的格式支持。";
        paint(s);
      }
    };
    const jump=mediaTimeControl(audio);
    jump.id="audioJump";
    $("audioSurface").replaceChildren(audio,jump);
    paint(s);
    musicStage.start(s);
    audio.src = "/api/v1/play/audio/" + s.stream + "/" + item.id;
    fetch(audio.src+"/art",{cache:"no-store",redirect:"error"}).then(r=>r.ok?r.json():null).then(data=>{
      if (current()) musicStage.artwork(data?.art);
    }).catch(()=>{});
    fetch(audio.src+"/guide",{cache:"no-store",redirect:"error"}).then(r=>r.ok?r.json():null).then(data=>{
      if(current() && data) musicStage.guide(s,data);
    }).catch(()=>{});
  }
  function advance(s,delta,automatic=false){
    if(!s?.chapters.length)return;
    let index=automatic && s.mode==="one"?s.index:s.index+delta;
    if(s.mode==="all")index=(index+s.chapters.length)%s.chapters.length;
    return chapter(s,index);
  }
  async function queueEdit(s,revision,current,track,op) {
    const valid=()=>active===s && !s.failed && s.listRevision===revision &&
      s.audio?.dataset.chapter===current && s.queue && s.queueEditor;
    const changed=()=>Error("播放队列已更新，请重新选择");
    if(!valid()) throw changed();
    const send=()=>request(s.queueEditor,"PUT",{revision,current,track,op},"/music/player/queue");
    try {
      if(op==="inspect") return await send();
      // Drain old checkpoints first. A current-item removal commits both the
      // new list and a new progress revision in the same transaction.
      if(s.refreshing) await s.refreshing;
      if(op==="remove" && current===track) await record(s);
      if(s.writer) await s.writer;
      if(!valid() || s.mutating) throw changed();
      s.mutating=send().then(result=>{
        if(result.replacement) s.progress=result.replacement;
        return result;
      }).finally(()=>{s.mutating=null;});
      const result=await s.mutating;
      if(active===s) {
        await refreshQueue();
        if (user) await musicLists.refresh();
      }
      return result;
    } catch(error) {
      if (active===s && error.status===409) await refreshQueue();
      throw error;
    }
  }
  async function refreshQueue(){
    const s=active;
    if(!s?.queue){
      port?.postMessage(JSON.stringify({type:"queueChanged"}));return;
    }
    if(s.mutating) return;
    if(s.refreshing) return s.refreshing;
    s.refreshing=(async()=>{
      const plan=await request(s.control,"GET",undefined,"/music/player?since="+s.listRevision);
      if(active!==s || plan.unchanged)return;
      const id=s.audio?.dataset.chapter;
      s.listRevision=plan.listRevision;s.mode=plan.mode;s.chapters=plan.chapters;
      $("playerMode").value=s.mode;
      $("audioChapter").replaceChildren(...s.chapters.map((c,i)=>new Option(c.title,String(i))));
      const idx=s.chapters.findIndex(c=>c.id===id);
      if(!s.chapters.length){detach();notice("播放队列已清空");return;}
      if(idx<0){
        const successor=s.chapters.findIndex(c=>c.id===plan.progress.chapter);
        const fallback=s.mode==="all" && s.index>=s.chapters.length ? 0 : Math.min(s.index,s.chapters.length-1);
        s.held=s.audio.paused && !s.audio.ended;
        await chapter(s,successor>=0?successor:fallback);
        return;
      }
      s.index=idx;$("audioChapter").selectedIndex=idx;
      musicStage.tracks(s);
      paint(s);
      $("audioPrev").disabled=idx===0 && s.mode!=="all";$("audioNext").disabled=idx===s.chapters.length-1 && s.mode!=="all";
    })().finally(()=>{s.refreshing=null;});
    return s.refreshing;
  }
  function open(book,track,origin="library",music=musicMode) {
    if (music && (!port || navigator.userAgent.includes("FamilyMusicQueue/1"))) {
      return openQueue({album:book.id,track},origin);
    }
    return begin(book,track,null,origin,music);
  }
  function openSearch(hit,origin="search") {
    const work=hit.parent || hit.id, track=hit.parent ? hit.id : undefined;
    // Reopening the currently playing track must not replace a cross-album queue.
    if(nowPlaying.matchesTrack(work,track)){
      if(active)return nowPlaying.expand(origin);
      if(nativePlayer)return nativeCommand("expand");
    }
    return open({id:work},track,origin,hit.type==="album" || hit.type==="track");
  }
  function openHome(item,origin="home") {
    if (nowPlaying.matches(item)) {
      if (active) return nowPlaying.expand(origin);
      if (nativePlayer) return nativeCommand("expand");
    }
    // Reopening an existing queue must never replace it with a single album.
    if (item.queue) return openQueue({},origin);
    return begin({id:item.id},null,null,origin,item.music);
  }
  function openSpoken(selection,origin="files") {
    return begin(null,null,selection,origin,false);
  }
  function openQueue(selection,origin="library") {
    return begin(null,null,selection,origin,true);
  }
  async function begin(book,track,selection,origin,music) {
    const turn = ++generation;
    await leave();
    if (turn!==generation || !user) return;
    const grant = selection ? await api(music ? "/music/queue/play" : "/me/organizer/listen","POST",selection) : await api((music ? "/music/albums/" : "/audiobooks/") + book.id + "/play", "POST",track ? {track} : undefined);
    if (turn!==generation || !user) return;
    if(grant.queue)await musicLists.refresh();
    if (turn!==generation || !user) return;
    if (port && (!grant.spoken || navigator.userAgent.includes("FamilySpokenList/1")) && (!grant.queue || navigator.userAgent.includes("FamilyMusicQueue/1"))) {
      launch({ type:"open", ...grant },book);
      return;
    }
    const plan = await request(grant.control,"GET",undefined,playerPath(grant));
    if (turn!==generation || !user) return;
    const s = { ...grant, ...plan, lastSave: Date.now() };
    active = s;
    s.controls = mountListeningControls(s,percent => request(s.control,"PUT",{percent},playerPath(s)+"/rate"),() => {
      s.audio?.pause();
      $("audioMessage").textContent = "睡眠定时已结束。";
      record(s).catch(() => {});
    });
    $("playerModeLabel").hidden=!s.queue;
    if(s.queue){
      $("playerMode").value=s.mode;
      $("playerMode").onchange=()=>action(async()=>{
        await request(s.control,"PUT",{mode:$("playerMode").value,revision:s.listRevision},"/music/player/mode");
        await refreshQueue();await musicLists.refresh();
      });
      s.refreshTimer=setInterval(()=>refreshQueue().catch(e=>{if(active===s)$("audioMessage").textContent=e.message;}),3000);
    }
    $("audioSelectLabel").textContent=music ? "选择歌曲" : "选择章节";
    $("audioChapter").replaceChildren(
      ...plan.chapters.map((c, i) => new Option(music && c.artist ? c.title+" · "+c.artist : c.title, String(i))),
    );
    const from = plan.playFrom || plan.progress;
    const at = plan.chapters.findIndex((c) => c.id === from.chapter);
    $("audioMessage").textContent =
      at < 0 && plan.progress.chapter
        ? "上次收听的章节暂缺，将从当前第一章开始。"
        : "";
    await chapter(s, Math.max(0, at), at < 0 ? 0 : from.positionMs);
    if (active===s) nowPlaying.expand(origin);
  }
  async function show(music=musicMode,restore) {
    musicMode=music;
    return soundLibrary.show(music,restore);
  }
  function reset() {
    trackMetadata.close();
    soundLibrary.reset();
    musicLists.reset();
    audioUploads.reset();
    ++generation;
    nativeState(null);
    port?.postMessage(JSON.stringify({ type: "stop" }));
    detach();
    $("audioList").replaceChildren();
    $("audioScanInfo").textContent = "";
    musicMode=false;
  }
  function init() {
    nowPlaying.init(operate);
    trackMetadata.init();
    musicLists.init();
    audioUploads.init();
    document.addEventListener("visibilitychange",()=>{
      if (!document.hidden) nativeCommand("state");
      if(!document.hidden && user && musicMode && !$("audioBooks").hidden)musicLists.refresh().catch(e=>notice(e.message));
    });
    window.addEventListener("message", (event) => {
      if (
        event.data === "reader-rs-audiobooks-v1" &&
        !event.source &&
        event.ports.length &&
        window === window.top
      ) {
        port?.close();
        const channel = port = event.ports[0];
        channel.onmessage = event => restore(channel,event);
        signedIn();
      }
    });
    soundLibrary.init();
    $("scanAudio").onclick = () =>
      action(async () => {
        $("audioScanInfo").textContent = "正在扫描目录…";
        const result = await api(musicMode ? "/music/scan" : "/audiobooks/scan", "POST");
        $("audioScanInfo").textContent =
          (musicMode ? result.albums+" 张 · "+result.tracks+" 首" : result.books+" 本 · "+result.chapters+" 章") + " · " +
          result.failed +
          " 项失败 " +
          result.errors.map((e) => e.path + "：" + e.message).join("，");
        await show();
      });
    $("audioChapter").onchange = () => action(()=>{
      if (!active) return;
      active.held = false;
      return chapter(active, $("audioChapter").selectedIndex);
    });
    addEventListener("pagehide", () => {
      if (active) record(active).catch(() => {});
    });
  }
  function supportsNas() { return !!port && navigator.userAgent.includes("FamilyNasAudio/1"); }
  function openNas(grant) {
    if (!supportsNas() || !grant.nas) throw Error("当前应用无法启动家庭存储后台收听");
    ++generation;
    launch({type:"open",...grant});
  }
  return { init, reset, leave, show, open, minimize:nowPlaying.minimize, pauseForMedia, signedIn, supportsNas, openNas, openQueue, openSpoken, openSearch, openHome, refreshQueue, queueEdit };
})();
