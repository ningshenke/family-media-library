"use strict";
let watching = null;
let videoCatalog = [];
let scanTimer = 0;
let videoScanId = "";

function clockTime(ms) {
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return (
    (hours ? hours + ":" + String(minutes).padStart(2, "0") : minutes) +
    ":" +
    String(seconds % 60).padStart(2, "0")
  );
}

async function listVideos() {
  const account = token;
  const result = await api("/videos");
  if (token !== account || $("videos").hidden) return;
  videoCatalog = result;
  drawVideos();
}

function seasonLabel(season) {
  if (typeof season === "string") return season;
  return season === 0 ? "特别篇" : "第 " + season + " 季";
}

function seasonsOf(items) {
  const seasons = new Map();
  for (const video of [...items].sort((a,b) => {
    const left = a.series, right = b.series;
    return Number(!!left.seasonName) - Number(!!right.seasonName) || left.season - right.season ||
      (left.seasonName || "").localeCompare(right.seasonName || "", "zh-CN", {numeric:true}) ||
      left.episode - right.episode || left.fileTitle.localeCompare(right.fileTitle) || a.id.localeCompare(b.id);
  })) {
    const key = video.series.seasonName ?? video.series.season;
    if (!seasons.has(key)) seasons.set(key, []);
    seasons.get(key).push(video);
  }
  return seasons;
}

function videoCard(video, variant = false) {
  const card = element("div", "", "book");
  const p = video.progress;
  const meta = [
    video.mime === "video/x-matroska" ? "MKV" : video.mime === "video/quicktime" ? "MOV" : video.mime.slice(6).toUpperCase(),
    (video.size / 1048576).toFixed(1) + " MiB",
  ];
  if (video.edition) meta.unshift(video.edition);
  if (variant) meta.unshift(video.series.fileTitle);
  if (video.year) meta.push(String(video.year));
  if (video.genre) meta.push(video.genre);
  if (p.revision)
    meta.push(clockTime(p.positionMs) + " / " + clockTime(p.durationMs));
  if (!video.available) meta.push("文件暂缺");
  card.append(
    element(video.series ? "h4" : "h2", video.series ? "第 " + video.series.episode + " 集 · " + video.title : video.title, "bookTitle"),
    element("p", meta.join(" · "), "meta"),
  );
  if (video.available)
    card.append(
      button(
        p.revision ? "继续观看" : "打开视频",
        () => openVideo(video),
        "primary",
      ),
    );
  card.append(videoVersions.favoriteControl(video.series ? "本集" : video.versionGroup ? "此版本" : "影片",video.favorite,"video",video.id));
  if (user.admin && !video.versionGroup)
    card.append(button("整理版本",()=>videoVersions.edit(video)));
  card.append(button(user.admin ? "编辑影片资料" : "影片资料", () => videoMetadata.open(video)));
  return card;
}

function drawVideos() {
  const query = $("filmQuery").value.trim().toLocaleLowerCase();
  const favoritesOnly = $("favoriteVideosOnly").checked;
  const favoriteGroups = new Set(videoCatalog.filter(v=>v.favorite && v.versionGroup).map(v=>v.versionGroup.id));
  const videos = videoCatalog.filter(video => (!favoritesOnly || video.favorite || video.series?.favorite || favoriteGroups.has(video.versionGroup?.id)) &&
    [video.title,video.year,video.genre,video.series?.title,video.versionGroup?.title,video.versionGroup?.label,
    video.edition,video.series?.seasonName,video.series?.fileTitle].some(value => String(value ?? "").toLocaleLowerCase().includes(query)));
  const list = $("videoList");
  const expanded = new Set([...list.querySelectorAll("details[open]")].map(node => node.dataset.key));
  list.replaceChildren();
  const shows = new Map();
  const editions = new Map();
  for (const v of videoCatalog) if(v.versionGroup){
    if(!editions.has(v.versionGroup.id)) editions.set(v.versionGroup.id,[]);
    editions.get(v.versionGroup.id).push(v);
  }
  for (const video of videos) {
    if(video.versionGroup){
      const group = editions.get(video.versionGroup.id);
      if(group){list.append(videoVersions.card(group,expanded));editions.delete(video.versionGroup.id);}
      continue;
    }
    if (!video.series) { list.append(videoCard(video)); continue; }
    if (!shows.has(video.series.id)) shows.set(video.series.id, []);
    shows.get(video.series.id).push(video);
  }
  const titleCounts = new Map();
  for (const items of shows.values()) {
    const name = items[0].series.title;
    titleCounts.set(name, (titleCounts.get(name) || 0) + 1);
  }
  for (const [id, items] of shows) {
    const seasons = seasonsOf(items);
    const group = element("details", "", "book seriesCard");
    group.dataset.key = id;
    group.open = Boolean(query) || expanded.has(id);
    const series = items[0].series;
    const summary = element("summary");
    summary.append(element("span", series.title + " · " + seasons.size + " 季"));
    if (titleCounts.get(series.title) > 1) summary.append(element("small", " · " + (series.folder || "视频根目录"), "meta"));
    group.append(summary,videoVersions.favoriteControl("剧集",series.favorite,"series",id));
    for (const [season, episodes] of seasons) {
      const section = element("details", "", "seriesSeason");
      section.dataset.key = id + "/" + season;
      section.open = Boolean(query) || expanded.has(section.dataset.key) || seasons.size === 1;
      section.append(element("summary", seasonLabel(season)));
      for (const [i, video] of episodes.entries()) {
        const duplicate = episodes[i-1]?.series.episode === video.series.episode || episodes[i+1]?.series.episode === video.series.episode;
        section.append(videoCard(video, duplicate));
      }
      group.append(section);
    }
    list.append(group);
  }
  if (!videos.length) list.append(element("p",query ? "没有找到匹配的本地影片。" : favoritesOnly ? "暂无影视收藏。可在影片或剧集上点收藏。" : "视频库暂无影片。管理员可上传视频，也可扫描视频目录。","empty"));
}

function episodePicker(video, catalog) {
  const select = $("watchEpisode");
  select.replaceChildren();
  const box=$("watchSeries"), groups=$("watchSeasons"), tiles=$("episodeTiles");
  box.hidden=!video.series;
  groups.replaceChildren();tiles.replaceChildren();
  $("watchNext").onclick=null;select.onchange=null;
  $("watchEpisodeField").hidden = !video.series;
  if (!video.series) return null;
  const seasons=seasonsOf(catalog.filter(v => v.series?.id === video.series.id));
  const current=video.series.seasonName ?? video.series.season;
  const choices=[...seasons.values()].flat();
  $("watchEpisodeField").hidden=choices.length<=12;
  const later=choices.slice(choices.findIndex(v=>v.id===video.id)+1);
  const next=later.find(v=>v.available && ((v.series.seasonName ?? v.series.season)!==current ||
    v.series.episode!==video.series.episode));
  function change(item,autoplay){
    if(!item || item.id===video.id || watching?.id!==video.id)return;
    watching.view?.dismiss();
    action(()=>openVideo(item,autoplay,true));
  }
  $("watchNext").disabled=!next;
  $("watchNext").onclick=()=>change(next,true);
  $("watchAutoNext").checked=localStorage.getItem("film.continue")==="on";
  $("watchAutoNext").onchange=()=>localStorage.setItem("film.continue",$("watchAutoNext").checked?"on":"off");
  function render(key){
    tiles.replaceChildren();
    for(const b of groups.children)b.setAttribute("aria-pressed",String(b.season===key));
    const episodes=seasons.get(key);
    for(const [i,v] of episodes.entries()){
      const n=v.series.episode;
      const multiple=episodes[i-1]?.series.episode===n || episodes[i+1]?.series.episode===n;
      const title="第 "+n+" 集 · "+(multiple?v.series.fileTitle:v.title)+(v.available?"":" · 文件暂缺");
      const b=element("button",String(n).padStart(2,"0")+(multiple?" · "+(v.edition||v.series.fileTitle):""));
      b.title=title;b.setAttribute("aria-label",title);b.disabled=!v.available;
      if(v.id===video.id)b.setAttribute("aria-current","true");
      if(multiple)b.className="filmVariant";
      b.onclick=()=>change(v,true);tiles.append(b);
    }
    tiles.scrollTop=0;
    const here=tiles.querySelector("[aria-current]");
    if(here)tiles.scrollTop=Math.max(0,here.offsetTop-tiles.clientHeight/2);
  }
  for (const [season, episodes] of seasons) {
    const tab=element("button",seasonLabel(season));
    tab.season=season;tab.onclick=()=>render(season);groups.append(tab);
    const group = document.createElement("optgroup");
    group.label = seasonLabel(season);
    for (const [i, v] of episodes.entries()) {
      const duplicate = episodes[i-1]?.series.episode === v.series.episode || episodes[i+1]?.series.episode === v.series.episode;
      const label = "第 " + v.series.episode + " 集 · " + v.title + (v.edition ? " · " + v.edition : "") + (duplicate ? " · " + v.series.fileTitle : "");
      const opt = new Option(label,v.id);
      opt.disabled = !v.available;
      group.append(opt);
    }
    select.append(group);
  }
  select.value = video.id;
  render(current);
  select.onchange = () => {
    const next = catalog.find(v => v.id === select.value);
    select.value = video.id;
    change(next,!watching.player.paused);
  };
  return next;
}
async function scanStatus(loadCatalog = false) {
  clearTimeout(scanTimer);
  const report = await api("/videos/scan");
  if ($("videos").hidden || !user?.admin) return;
  const active = ["running", "publishing"].includes(report.phase);
  videoScanId = report.id;
  $("cancelVideoScan").hidden = report.phase !== "running";
  const phases = {
    running: "正在扫描",
    publishing: "正在更新索引",
    complete: "扫描完成",
    failed: "扫描失败",
    cancelled: "已取消",
  };
  $("videoScanStatus").textContent =
    report.phase === "idle"
      ? ""
      : [
          phases[report.phase],
          report.indexed + " 个已识别",
          report.failed + " 个失败",
          (report.bytes / 1048576).toFixed(1) + " MiB",
          report.current,
          report.message,
        ]
          .filter(Boolean)
          .join(" · ");
  $("videoScanErrors").replaceChildren(
    ...report.errors.map((e) => element("li", e.path + " · " + e.reason)),
  );
  if (loadCatalog || !active) await listVideos();
  if ($("videos").hidden || !user?.admin) return;
  $("startVideoScan").disabled = active;
  if (active)
    scanTimer = setTimeout(
      () => scanStatus().catch((e) => notice(e.message, true)),
      650,
    );
}
async function showVideos() {
  reading = null;
  $("startVideoScan").disabled = true;
  $("cancelVideoScan").hidden = true;
  panel("videos");
  $("videoAdmin").hidden = !user.admin;
  loadWatchHistory(false);
  const details = [];
  if (user.admin) details.push(refreshVideoTasks());
  const results = await Promise.allSettled(details);
  if ($("videos").hidden || !user) return;
  if (user.admin) await scanStatus(true);
  else await listVideos();
  for (const result of results) {
    if (result.status === "rejected") notice(result.reason.message, true);
  }
}

function discardPlayer(swapping=false) {
  const s = watching;
  watching = null;
  if (s) {
    s.videoRequest?.abort();
    s.audioRequest?.abort();
    s.player.pause();
    s.view?.destroy(swapping);
    s.player.removeAttribute("src");
    s.player.load();
    s.player.remove();
  }
  if(!swapping){
    for(const id of ["watchTitle","watchProgress","episodeTitle","videoMode","videoError","watchJump",
        "watchSeasons","episodeTiles","watchEpisode","watchVersion","videoSubtitles"])$(id).replaceChildren();
    $("videoAudio").querySelector("select").replaceChildren();
    $("videoAudio").querySelector("select").onchange=null;
    $("videoAudio").querySelector("output").textContent="";
    $("watchEpisode").onchange=$("watchVersion").onchange=null;
    for(const id of ["watchNext","watchFavorite","videoCompatible","cancelAudioSwitch","jumpToTime"])$(id).onclick=null;
  }
}
function queuePosition(s) {
  if (
    watching !== s ||
    !s.ready ||
    s.player.error ||
    s.conflict ||
    !Number.isFinite(s.player.duration)
  )
    return s.pending;
  const durationMs = Math.round(s.player.duration * 1000);
  if (durationMs <= 0) return s.pending;
  const positionMs = Math.min(
    durationMs,
    Math.max(0, Math.round(s.player.currentTime * 1000)),
  );
  s.pending = s.pending
    .catch(() => {})
    .then(async () => {
      if (watching !== s || s.conflict || positionMs === s.saved) return;
      try {
        const update = await api("/videos/" + s.id + "/progress", "PUT", {
          positionMs,
          durationMs,
          revision: s.revision,
        });
        s.revision = update.revision;
        s.saved = positionMs;
        if (watching === s)
          $("watchProgress").textContent = "已同步到 " + clockTime(positionMs);
      } catch (e) {
        if (e.status === 409) s.conflict = true;
        if (watching === s) $("watchProgress").textContent = e.message;
        throw e;
      }
    });
  return s.pending;
}
async function leaveVideo(swapping=false) {
  const s = watching;
  if (!s) return;
  s.closing = true;
  s.videoRequest?.abort();
  s.audioRequest?.abort();
  s.player.pause();
  try {
    await queuePosition(s);
    await s.subtitles?.pending;
  } catch (e) {
    if (!s.conflict) { s.closing = false; throw e; }
  }
  discardPlayer(swapping);
}
function playbackOptions(player, compatible = false, picture = "selected") {
  const query = new URLSearchParams({picture,styled:"true",textTracks:"true"});
  if (compatible) query.set("compatible","true");
  const codecs = {hevc:"hvc1.1.6.L93.B0", vp9:"vp09.00.30.08", av1:"av01.0.04M.08"};
  const copy = Object.entries(codecs).filter(([, codec]) =>
    player.canPlayType('video/mp4; codecs="'+codec+'"') !== "").map(([name]) => name);
  if (copy.length && !compatible) query.set("copy",copy.join(","));
  return "?"+query;
}
function showPlaybackMode(s, data) {
  s.picture = data.picture || null;
  s.compatible = data.mode === "video-transcode";
  $("videoMode").textContent = {direct:"原片播放", remux:"转封装播放",
    "audio-transcode":"音轨已转换", "video-transcode":"兼容播放 · H.264"}[data.mode] || "";
  if (s.picture) $("videoMode").textContent = (data.styled ? "ASS 原排版" : "图形字幕播放")+" · H.264";
  $("videoCompatible").hidden = s.compatible;
}
async function compatibleVideo(s) {
  if (watching !== s || s.closing || s.videoRequest || s.compatible) return;
  const request = s.videoRequest = new AbortController();
  s.audioRequest?.abort();
  const resume = s.ready && !s.player.error ? s.player.currentTime : s.lastGood;
  const autoplay = s.wantsPlayback || (!s.player.paused && !s.player.ended);
  s.ready = false;
  s.player.pause();
  $("videoError").textContent = "";
  $("videoMode").textContent = "服务器正在生成 H.264 播放副本，首次准备需要一些时间。";
  const control = $("videoCompatible");
  control.hidden = false;
  control.textContent = "取消转换";
  control.onclick = () => request.abort();
  try {
    const data = await api("/videos/"+s.id+"/play"+playbackOptions(s.player,true),"POST",undefined,request.signal);
    if (watching !== s || s.closing || request.signal.aborted) return;
    if (data.mode !== "video-transcode") throw Error("此服务器尚未提供视频兼容转换。");
    s.resumeAt = resume;
    s.autoplay = autoplay;
    s.streamSrc = data.src;
    showPlaybackMode(s,data);
    attachAudioChoices(s,data.audio);
    s.player.src = data.src;
    s.subtitles?.refreshSource();
  } catch (e) {
    if (watching === s && !s.closing) {
      s.ready = !s.player.error && Number.isFinite(s.player.duration);
      $("videoMode").textContent = "";
      $("videoError").textContent = request.signal.aborted ? "已取消准备播放副本。" : e.message;
    }
  } finally {
    s.videoRequest = null;
    if (watching === s) {
      control.textContent = "使用兼容播放";
      control.onclick = () => compatibleVideo(s);
    }
  }
}
async function openVideo(video, autoplay = false, replay = false, fromSearch = watching?.fromSearch || false) {
  if (video.favorite === undefined) {
    const [current] = await api("/videos?"+new URLSearchParams({id:video.id}));
    if (!current?.available) throw Error("影片已移出当前库，请刷新。");
    video = current;
  }
  const fromShelf = watching?.fromShelf || !$("collection").hidden;
  const catalog = video.series && (fromSearch || fromShelf || !videoCatalog.some(v => v.id === video.id))
    ? await api("/videos?"+new URLSearchParams({series:video.series.id})) : videoCatalog;
  const previous=watching;
  const account=token;
  const player = document.createElement("video");
  const editions = video.versionGroup ? await api("/videos?"+new URLSearchParams({group:video.versionGroup.id})) : [];
  const preparing = ["video/x-matroska","video/quicktime"].includes(video.mime);
  const cancel = $("cancelVideoPrepare");
  const placeholder=document.createComment("prepare control");
  const opener = document.activeElement;
  const request = new AbortController();
  if (preparing) {
    if(previous){
      cancel.before(placeholder);
      $("screen").append(cancel);
      previous.view?.flash("正在准备影片…",0);
    }
    notice("正在准备影片。首次转换画面或音轨可能需要一些时间…");
    cancel.hidden = false;
    cancel.onclick = () => request.abort();
    cancel.focus();
  }
  let data;
  try {
    data = await api("/videos/" + video.id + "/play" + playbackOptions(player), "POST", undefined, request.signal);
  } catch (error) {
    if (!request.signal.aborted) {
      if(previous && previous===watching)previous.view?.flash(error.message,4000);
      throw error;
    }
    opener?.focus();
    previous?.view?.flash("已取消准备影片");
    notice("已取消准备影片");
    return;
  } finally {
    if (preparing) {
      cancel.hidden=true;cancel.onclick=null;
      if(placeholder.parentElement)placeholder.replaceWith(cancel);
    }
  }
  if (preparing) {notice();previous?.view?.flash("");}
  if(account!==token || previous!==watching)return;
  const brightness=previous?.view?.brightness();
  const speed=previous?.player.playbackRate || 1;
  if(previous){
    player.volume=previous.player.volume;player.muted=previous.player.muted;
    await leaveVideo(true);
  }
  player.controls = true;
  player.playsInline = true;
  player.preload = "metadata";
  player.id = "movie";
  player.setAttribute("aria-label", video.title);
  const p = data.progress;
  const s = {
    id: video.id,
    fromShelf, fromSearch,
    player,
    resumeAt: replay && p.positionMs === p.durationMs ? 0 : p.positionMs / 1000,
    lastGood: p.positionMs / 1000,
    wantsPlayback: autoplay,
    autoplay,
    speed,
    streamSrc: data.src,
    saved: p.positionMs,
    revision: p.revision,
    ready: false,
    conflict: false,
    lastTick: 0,
    pending: Promise.resolve(),
  };
  watching = s;
  listening.pauseForMedia();
  activityMeter.attach(player,"video",video.id);
  $("backVideo").textContent = fromSearch ? "← 返回搜索结果" : fromShelf ? "← 返回首页" : "← 返回视频库";
  $("watchTitle").textContent = [video.versionGroup?.title || video.title,video.versionGroup ? videoVersions.label(video) : video.edition].filter(Boolean).join(" · ");
  if(video.series && /[. _-]S\d+E\d+$/i.test(video.title))$("watchTitle").textContent=video.series.title;
  videoVersions.player(video,editions);
  const nextEpisode=episodePicker(video,catalog);
  $("episodeTitle").textContent=video.series?
    seasonLabel(video.series.seasonName ?? video.series.season)+" 第 "+video.series.episode+" 集":"";
  $("watchProgress").textContent = p.revision
    ? "上次观看到 " + clockTime(p.positionMs)
    : "";
  $("videoError").textContent = "";
  $("watchJump").replaceChildren(mediaTimeControl(player));
  $("videoSubtitles").hidden = true;
  $("videoSubtitles").replaceChildren();
  attachAudioChoices(s, data.audio);
  $("videoCompatible").textContent = "使用兼容播放";
  $("videoCompatible").onclick = () => compatibleVideo(s);
  showPlaybackMode(s,data);
  panel("watch");
  s.view=cinema.mount($("screen"),player,{
    title:[$("watchTitle").textContent,$("episodeTitle").textContent].filter(Boolean).join(" · "),brightness,
    next:nextEpisode?()=>$("watchNext").click():null,
    panes:{jump:$("watchJump"),tracks:$("watchTracks"),episodes:video.series?$("watchSeries"):null}
  });
  player.onratechange=()=>{if(s.ready)s.speed=player.playbackRate;};
  $("jumpToTime").onclick=()=>$("screen").querySelector('[data-film="jump"]').click();
  player.onloadedmetadata = () => {
    if (watching !== s || !Number.isFinite(player.duration)) return;
    player.currentTime = Math.min(s.resumeAt, player.duration);
    player.playbackRate = s.speed;
    s.ready = true;
    if (s.autoplay && !s.closing) player.play().catch(() => {});
  };
  const save = () => {
    if (watching === s && s.ready) queuePosition(s).catch(() => {});
  };
  player.onplay = () => { s.wantsPlayback = true; };
  player.onpause = () => {
    if (s.ready && !player.error) s.wantsPlayback = false;
    save();
  };
  player.onseeked = save;
  player.onended = async () => {
    if(watching!==s || !s.ready || s.closing)return;
    try{await queuePosition(s);}catch{return;}
    if(watching===s && !s.closing && !s.conflict && player.ended && nextEpisode &&
       $("watchAutoNext").checked && !s.videoRequest && !s.audioRequest && !s.view.panel.open)
      action(()=>openVideo(nextEpisode,true,true));
  };
  player.ontimeupdate = () => {
    if (s.ready && !player.error && player.readyState >= 2) {
      s.lastGood = player.currentTime;
    }
    if (!player.paused && performance.now() - s.lastTick >= 5000) {
      s.lastTick = performance.now();
      save();
    }
  };
  player.onloadeddata = () => {
    if (watching === s && !s.closing && !player.videoWidth && !s.autoTried && !s.compatible) {
      s.autoTried = true;
      compatibleVideo(s);
    }
  };
  player.onerror = () => {
    if (watching !== s || s.closing) return;
    if ([3,4].includes(player.error?.code) && !s.autoTried && !s.compatible) {
      s.autoTried = true;
      compatibleVideo(s);
    } else {
      $("videoError").textContent = "播放失败。请检查连接，或重新打开影片。";
    }
  };
  player.src = data.src;
  attachVideoSubtitles(s).catch(e => { if (watching === s) notice(e.message, true); });
}
function attachAudioChoices(s, audio) {
  const host = $("videoAudio");
  host.hidden = !audio || audio.tracks.length < 2;
  if (host.hidden) return;
  const select = host.querySelector("select");
  const feedback = host.querySelector("output");
  const cancel = host.querySelector("button");
  cancel.hidden = true;
  feedback.textContent = "";
  select.replaceChildren(new Option("自动（采用默认可用音轨）", ""));
  for (const track of audio.tracks) {
    const option = new Option(track.label, track.index);
    option.disabled = !track.playable;
    select.add(option);
  }
  select.disabled = false;
  select.value = audio.selected ?? "";
  select.onchange = async () => {
    if (watching !== s || s.closing || s.videoRequest) return;
    const request = s.audioRequest = new AbortController();
    const selected = select.value === "" ? null : Number(select.value);
    select.disabled = true;
    cancel.hidden = false;
    cancel.onclick = () => request.abort();
    feedback.textContent = "正在准备音轨…";
    try {
      const data = await api("/videos/" + s.id + "/audio-choice" + playbackOptions(s.player,s.compatible), "PUT",
        {track: selected, revision: audio.revision}, request.signal);
      if (watching !== s || s.closing) return;
      audio = data.audio;
      if (s.ready) {
        queuePosition(s).catch(() => {});
        s.resumeAt = s.player.currentTime;
        s.autoplay = !s.player.paused && !s.player.ended;
        s.speed = s.player.playbackRate;
      }
      s.ready = false;
      s.streamSrc = data.src;
      showPlaybackMode(s,data);
      s.player.src = data.src;
      s.subtitles?.refreshSource();
      feedback.textContent = "";
    } catch (error) {
      if (watching === s) feedback.textContent = request.signal.aborted ? "已取消切换" : error.message;
    } finally {
      if (s.audioRequest === request) s.audioRequest = null;
      if (watching === s && !s.closing) {
        cancel.hidden = true;
        cancel.onclick = null;
        select.value = audio.selected ?? "";
        select.disabled = false;
      }
    }
  };
}

function initVideos() {
  videoMetadata.init();
  videoVersions.init();
  directoryRules.init();
  $("filmQuery").oninput = drawVideos;
  $("backVideo").onclick = () =>
    action(async () => {
      const fromShelf = watching?.fromShelf;
      const fromSearch = watching?.fromSearch;
      await leaveVideo();
      if (fromSearch) return familySearch.back();
      if (fromShelf) return loadCollection("shelf");
      await showVideos();
    });
  $("refreshVideos").onclick = () => action(showVideos);
  $("startVideoScan").onclick = () =>
    action(async () => {
      await api("/videos/scan", "POST");
      await scanStatus();
    });
  $("cancelVideoScan").onclick = () =>
    action(async () => {
      await api("/videos/scan/" + videoScanId, "DELETE");
      await scanStatus();
    });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && watching) queuePosition(watching).catch(() => {});
  });
}
