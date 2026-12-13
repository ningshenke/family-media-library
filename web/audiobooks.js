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
    port.postMessage(JSON.stringify({type:"mini",command,generation}));
  }
  function nativeState(state) {
    clearTimeout(nativeTimer);
    nativePlayer = !!state;
    if (!state) nativeKey = null;
    if (!active && !state?.pending) nowPlaying.render(state ? {...state,key:nativeKey} : null);
    if (state && !document.hidden) nativeTimer = setTimeout(()=>nativeCommand("state"),900);
  }
  function launch(message,book) {
    nativeKey = message.queue ? "queue" : book?.id;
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
    if (message.type === "foreground") { signedIn(); nativeCommand("state"); refreshHomeMedia(); return; }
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
      source:s.audio, key:s.queue ? "queue" : s.id,
      title:item.title, album:item.album || s.title, artist:item.artist,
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
      await s.audio.play();
    } else await advance(s,command==="prev" ? -1 : 1);
  }
  function record(s) {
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
  async function chapter(s, index, positionMs = 0) {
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
      if (s.queue) save();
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
    $("audioSurface").replaceChildren(audio,mediaTimeControl(audio));
    paint(s);
    audio.src = "/api/v1/play/audio/" + s.stream + "/" + item.id;
    fetch(audio.src+"/guide",{cache:"no-store",redirect:"error"}).then(r=>r.ok?r.json():null).then(data=>{
      if(current() && data)$("audioSurface").append(audioGuide(audio,data));
    }).catch(()=>{});
  }
  function advance(s,delta,automatic=false){
    if(!s?.chapters.length)return;
    let index=automatic && s.mode==="one"?s.index:s.index+delta;
    if(s.mode==="all")index=(index+s.chapters.length)%s.chapters.length;
    return chapter(s,index);
  }
  async function refreshQueue(){
    const s=active;
    if(!s?.queue){
      port?.postMessage(JSON.stringify({type:"queueChanged"}));return;
    }
    if(s.refreshing)return;
    s.refreshing=true;
    try{
      const plan=await request(s.control,"GET",undefined,"/music/player?since="+s.listRevision);
      if(active!==s || plan.unchanged)return;
      const id=s.audio?.dataset.chapter;
      s.listRevision=plan.listRevision;s.mode=plan.mode;s.chapters=plan.chapters;
      $("playerMode").value=s.mode;
      $("audioChapter").replaceChildren(...s.chapters.map((c,i)=>new Option(c.title,String(i))));
      const idx=s.chapters.findIndex(c=>c.id===id);
      if(!s.chapters.length){detach();notice("播放队列已清空");return;}
      if(idx<0){await chapter(s,Math.min(s.index,s.chapters.length-1));return;}
      s.index=idx;$("audioChapter").selectedIndex=idx;
      paint(s);
      $("audioPrev").disabled=idx===0 && s.mode!=="all";$("audioNext").disabled=idx===s.chapters.length-1 && s.mode!=="all";
    }finally{s.refreshing=false;}
  }
  function open(book,track,origin="library",music=musicMode) {
    if (music && (!port || navigator.userAgent.includes("FamilyMusicQueue/1"))) {
      return openQueue({album:book.id,track},origin);
    }
    return begin(book,track,null,origin,music);
  }
  function openSearch(hit) {
    return open({id:hit.parent || hit.id},hit.parent ? hit.id : undefined,
      "search",hit.type === "album" || hit.type === "track");
  }
  function openHome(item) {
    if (nowPlaying.matches(item)) {
      if (active) return nowPlaying.expand("home");
      if (nativePlayer) return nativeCommand("expand");
    }
    // Reopening an existing queue must never replace it with a single album.
    if (item.queue) return openQueue({},"home");
    return begin({id:item.id},null,null,"home",item.music);
  }
  function openQueue(selection,origin="library") {
    return begin(null,null,selection,origin,true);
  }
  async function begin(book,track,selection,origin,music) {
    const turn = ++generation;
    await leave();
    if (turn!==generation || !user) return;
    const grant = selection ? await api("/music/queue/play","POST",selection) : await api((music ? "/music/albums/" : "/audiobooks/") + book.id + "/play", "POST",track ? {track} : undefined);
    if (turn!==generation || !user) return;
    if(grant.queue)await musicLists.refresh();
    if (turn!==generation || !user) return;
    if (port && (!grant.queue || navigator.userAgent.includes("FamilyMusicQueue/1"))) {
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
  async function tracksFor(album, list) {
    if (list.childElementCount) { list.hidden = !list.hidden; return; }
    const detail=await api("/music/albums/" + album.id);
    detail.tracks.forEach((track,i)=>{
      const number=(track.disc>1 ? track.disc+"." : "")+(track.track || (i+1));
      const row=element("li","");
      row.append(button(number+" · "+track.title,()=>open(album,track.id)));
      if (track.artist) row.append(element("span",track.artist,"meta"));
      const release=[track.releaseTitle!==album.title ? track.releaseTitle : "",track.releaseDate].filter(Boolean).join(" · ");
      if(release)row.append(element("small",release,"meta"));
      row.append(button("曲目资料",()=>trackMetadata.open(track,async()=>{
        await musicLists.refresh();
        if($("musicQuery").value.trim()){await show(true);return;}
        list.replaceChildren();await tracksFor(album,list);
      })));
      musicLists.controls(row,track);
      list.append(row);
    });
    list.hidden=false;
  }
  async function show(music = musicMode,offset = 0,query = $("musicQuery").value.trim()) {
    musicMode=music;
    $("audioBrowsing").hidden=false;
    const catalog = await api(music ? "/music/albums?"+new URLSearchParams({q:query,offset}) : "/audiobooks");
    $("audioBooks").dataset.view=music ? "music" : "audioBooks";
    $("audioLibraryTitle").textContent=music ? "音乐" : "有声书";
    $("offlineAudioLink").href="/offline/?media="+(music ? "music" : "audiobook");
    $("musicSearch").hidden=!music;
    $("musicLists").hidden=!music;
    if(music)await musicLists.refresh();
    $("scanAudio").textContent=music ? "扫描音乐目录" : "扫描有声书目录";
    panel("audioBooks");
    $("scanAudio").hidden=!user.admin || !catalog.configured;
    await audioUploads.show(music,user.admin && catalog.configured);
    const list=$("audioList");
    if (!offset) list.replaceChildren();
    else $("musicMore")?.remove();
    for (const item of music ? catalog.albums : catalog.books) {
      const card=element("article","","book");
      const count=music ? item.tracks : item.chapters;
      const last=music ? item.lastTrack : item.lastChapter;
      const details=[music && item.artist,count+(music ? " 首" : " 章")].filter(Boolean);
      if (last) details.push(last+" · "+clockTime(item.positionMs));
      card.append(element("h2",item.title,"bookTitle"),element("p",details.join(" · "),"meta"));
      if (count) {
        card.append(button(last ? "继续收听" : music ? "播放专辑" : "开始收听",()=>open(item),"primary"));
        if (music) {
          const tracks=element("ol","","musicTracks");
          tracks.hidden=true;
          card.append(button("查看曲目",()=>tracksFor(item,tracks)),tracks);
          for (const song of item.matches || []) card.append(button("播放《"+song.title+"》",()=>open(item,song.id)));
        }
      } else card.append(element("p","原文件暂缺"));
      list.append(card);
    }
    if (music && catalog.next != null) {
      const more=button("更多专辑",()=>show(true,catalog.next,query));
      more.id="musicMore"; list.append(more);
    }
    if (!list.childElementCount) {
      const message=music ? !catalog.configured ? "请在部署中配置音乐目录。" : query ? "没有匹配的歌曲或专辑。" : "音乐库暂无曲目。管理员可上传歌曲，或扫描已放入音乐目录的文件。"
        : catalog.configured ? "有声书库暂无内容。管理员可按书名上传章节，或扫描按目录整理的有声书。" : "请先在部署中配置有声书目录。";
      list.append(element("p",message,"empty"));
    }
  }
  function reset() {
    trackMetadata.close();
    musicLists.reset();
    audioUploads.reset();
    ++generation;
    nativeState(null);
    port?.postMessage(JSON.stringify({ type: "stop" }));
    detach();
    $("audioList").replaceChildren();
    $("musicQuery").value = $("audioScanInfo").textContent = "";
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
    $("musicSearch").onsubmit = event => { event.preventDefault(); action(()=>show(true)); };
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
  return { init, reset, leave, show, minimize:nowPlaying.minimize, pauseForMedia, signedIn, supportsNas, openNas, openQueue, openSearch, openHome, refreshQueue };
})();
