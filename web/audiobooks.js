"use strict";

const listening = (() => {
  let musicMode = false;
  let active = null,
    port = null;
  let generation = 0;
  function signedIn() {
    if (user && token) port?.postMessage(JSON.stringify({type:"ready"}));
  }
  async function restore(channel,event) {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (channel !== port || !message) return;
    if (message.type === "foreground") { signedIn(); return; }
    if (message.type !== "recover" || !/^[a-f0-9]{64}$/.test(message.id) || !user || !token) return;
    const turn = ++generation;
    try {
      const grant = await api("/listen/recover","POST",{id:message.id});
      if (turn === generation && channel === port) channel.postMessage(JSON.stringify({type:"resume",id:message.id,...grant}));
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
    s.pending = { chapter: s.chapters[s.index].id, positionMs, durationMs };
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
            });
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
    if (s) { s.controls.close(); clearTimeout(s.retryTimer); }
    if (s?.audio) {
      s.audio.pause();
      s.audio.removeAttribute("src");
      s.audio.load();
    }
    $("audioPlayer").hidden = true;
    $("audioSurface").replaceChildren();
    $("audioChapter").replaceChildren();
    $("audioMessage").textContent = "";
    $("audioList").hidden = false;
  }
  async function leave() {
    const s = active;
    if (!s) return;
    s.audio?.pause();
    try {
      if (!s.failed) await record(s);
    } finally {
      detach();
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
    activityMeter.attach(audio,s.kind,s.id);
    s.ready = false;
    $("audioChapter").selectedIndex = index;
    $("audioPrev").disabled = index === 0;
    $("audioNext").disabled = index + 1 === s.chapters.length;
    audio.defaultPlaybackRate = s.ratePercent / 100;
    audio.controls = true;
    audio.preload = "auto";
    audio.setAttribute("aria-label", item.title);
    const current = () => s === active && s.audio === audio && !s.failed;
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
      if (s.controls.stops !== sleepStops) return;
      audio.play().catch((e) => {
        if (current())
          $("audioMessage").textContent =
            e.name === "NotAllowedError"
              ? "点播放开始收听。"
              : "无法播放当前音频：" + e.message;
      });
    };
    audio.onpause = audio.onseeked = save;
    audio.onplay = () => { if (current()) s.controls.onPlay(); };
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
        if (current() && before === s.controls.stops && !s.controls.atEnd()) await chapter(s, index + 1);
      } catch (error) {
        if (current()) $("audioMessage").textContent = error.message;
      }
    };
    audio.onerror = () => {
      if (current())
        $("audioMessage").textContent =
          "音频载入失败，请检查连接、原文件或当前设备的格式支持。";
    };
    $("audioSurface").replaceChildren(audio,mediaTimeControl(audio));
    audio.src = "/api/v1/play/audio/" + s.stream + "/" + item.id;
  }
  async function open(book,track) {
    ++generation;
    await leave();
    const grant = await api((musicMode ? "/music/albums/" : "/audiobooks/") + book.id + "/play", "POST",track ? {track} : undefined);
    if (port) {
      port.postMessage(JSON.stringify({ type: "open", ...grant }));
      return;
    }
    const plan = await request(grant.control);
    const s = { ...grant, ...plan, lastSave: Date.now() };
    active = s;
    s.controls = mountListeningControls(s,percent => request(s.control,"PUT",{percent},"/listen/rate"),() => {
      s.audio?.pause();
      $("audioMessage").textContent = "睡眠定时已结束。";
      record(s).catch(() => {});
    });
    $("audioTitle").textContent = plan.title;
    $("audioPrev").textContent=musicMode ? "上一首" : "上一章";
    $("audioNext").textContent=musicMode ? "下一首" : "下一章";
    $("audioSelectLabel").textContent=musicMode ? "选择歌曲" : "选择章节";
    $("audioClose").textContent=musicMode ? "返回音乐库" : "返回书目";
    $("audioList").hidden = true;
    $("audioPlayer").hidden = false;
    $("audioChapter").replaceChildren(
      ...plan.chapters.map((c, i) => new Option(musicMode && c.artist ? c.title+" · "+c.artist : c.title, String(i))),
    );
    const from = plan.playFrom || plan.progress;
    const at = plan.chapters.findIndex((c) => c.id === from.chapter);
    $("audioMessage").textContent =
      at < 0 && plan.progress.chapter
        ? "上次收听的章节暂缺，将从当前第一章开始。"
        : "";
    await chapter(s, Math.max(0, at), at < 0 ? 0 : from.positionMs);
  }
  async function tracksFor(album, list) {
    if (list.childElementCount) { list.hidden = !list.hidden; return; }
    const detail=await api("/music/albums/" + album.id);
    detail.tracks.forEach((track,i)=>{
      const number=(track.disc>1 ? track.disc+"." : "")+(track.track || (i+1));
      const row=element("li","");
      row.append(button(number+" · "+track.title,()=>open(album,track.id)));
      if (track.artist) row.append(element("span",track.artist,"meta"));
      list.append(row);
    });
    list.hidden=false;
  }
  async function show(music = musicMode,offset = 0,query = $("musicQuery").value.trim()) {
    musicMode=music;
    const catalog = await api(music ? "/music/albums?"+new URLSearchParams({q:query,offset}) : "/audiobooks");
    $("audioBooks").dataset.view=music ? "music" : "audioBooks";
    $("audioLibraryTitle").textContent=music ? "音乐" : "有声书";
    $("musicSearch").hidden=!music;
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
    audioUploads.reset();
    ++generation;
    port?.postMessage(JSON.stringify({ type: "stop" }));
    detach();
    $("audioList").replaceChildren();
    $("musicQuery").value = $("audioScanInfo").textContent = "";
    musicMode=false;
  }
  function init() {
    audioUploads.init();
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
    $("musicSearch").onsubmit = event => { event.preventDefault(); action(async()=>{await leave(); await show(true);}); };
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
    $("audioChapter").onchange = () =>
      action(() => chapter(active, $("audioChapter").selectedIndex));
    $("audioPrev").onclick = () =>
      action(() => chapter(active, active.index - 1));
    $("audioNext").onclick = () =>
      action(() => chapter(active, active.index + 1));
    $("audioClose").onclick = () =>
      action(async () => {
        await leave();
        await show();
      });
    addEventListener("pagehide", () => {
      if (active) record(active).catch(() => {});
    });
  }
  return { init, reset, leave, show, signedIn };
})();
