"use strict";

// Both the live HTML audio element and Android Media3 drive this view.
// Only the controls move into the modal comic reader, never the media.
const nowPlaying = (() => {
  let current = null, seeking = false, offscreen = false;
  function inStrip(inside) {
    (inside ? $("strip") : document.body).append($("miniPlayer"));
  }
  function label(id, value) {
    const el = $(id);
    if (el.textContent !== value) el.textContent = value;
  }
  function control(id, title, disabled) {
    const el = $(id);
    if (el.title!==title) {
      el.title = title;
      el.setAttribute("aria-label",title);
    }
    if (el.disabled!==disabled) el.disabled = disabled;
  }
  function sync() {
    const player = $("audioPlayer");
    const hide = !current || (player.open && !(offscreen && player.classList.contains("inlinePlayer")));
    if ($("miniPlayer").hidden!==hide) $("miniPlayer").hidden = hide;
  }
  function minimize() {
    if (!$("audioPlayer").open) return;
    $("audioPlayer").close();
    sync();
  }
  function expand(origin) {
    if (!current) return;
    const player = $("audioPlayer");
    if (player.open) return player.scrollIntoView({block:"start"});
    const inline = origin === "library";
    offscreen = false;
    const caption = origin === "home" ? "返回首页" : origin === "search" ? "返回搜索结果" : "收起";
    $("audioClose").replaceChildren(room.icon("collapse"),caption);
    player.classList.toggle("inlinePlayer",inline);
    if (inline) {
      player.show();
      player.scrollIntoView({block:"start"});
    } else player.showModal();
    sync();
  }
  function matches(item) {
    return !!current && !current.failed && current.key === (item.queue ? "queue" : item.id);
  }
  function updateHome() {
    if (!$("collection").hidden && !$("watchShelf").hidden) {
      for (const card of document.querySelectorAll("#watchShelfCards .mediaResume,#recentActivity .mediaResume")) {
        if (card.recording) card.updatePlayback(matches(card.recording) ? current : null);
      }
    }
  }
  function render(state) {
    const old = current;
    current = state;
    soundLibrary.playback(state);
    if (!state) {
      minimize();
      updateHome();
      for (const id of ["miniTitle","miniDetail","miniTime","audioTrack","audioTitle","audioArtist","audioElapsed","audioDuration"]) label(id,"");
      seeking = false;
      $("miniExpand").setAttribute("aria-label","打开播放器");
      $("miniProgress").removeAttribute("value");
      $("audioPosition").removeAttribute("aria-valuetext");
      $("audioPosition").value = 0;
      sync();
      return;
    }
    const {title,album,artist,music,playing,position,duration,failed} = state;
    const kind = music ? "音乐" : "有声书";
    if (old?.music !== music) {
      for (const host of [$("miniPlayer"),$("audioPlayer")]) {
        host.dataset.kind = music ? "music" : "book";
        host.querySelector(".soundBadge").replaceChildren(room.icon(music ? "music" : "headset"));
      }
    }
    if (old?.playing !== playing) {
      for (const id of ["audioToggle","miniToggle"]) {
        const node = $(id);
        node.dataset.icon = playing ? "pause" : "play";
        node.replaceChildren(room.icon(node.dataset.icon));
      }
    }
    const detail = [artist,album].filter(name=>name && name!==title).join(" · ");
    label("miniTitle",title);
    label("miniDetail", failed ? $("audioMessage").textContent || "收听中断，请重新打开" : detail || kind);
    if (old?.title!==title) $("miniExpand").setAttribute("aria-label","打开播放器 · "+title);
    label("audioTitle",album || kind);
    label("audioTrack",title);
    label("audioArtist",artist || "");
    const time = duration > 0 ? clockTime(position)+" / "+clockTime(duration) : "载入中";
    label("miniTime",time);
    if (!old || old.title !== title || old.key !== state.key || old.playing !== playing ||
        Math.floor(old.position/1000)!==Math.floor(position/1000)) updateHome();
    const seek = $("audioPosition");
    if (old?.source!==state.source) seeking=false;
    if (!seeking) {
      seek.disabled = !Number.isFinite(duration) || duration<=0 || !!failed;
      seek.max = seek.disabled ? 0 : duration;
      seek.value = position;
      seek.setAttribute("aria-valuetext",time);
      label("audioElapsed",clockTime(position));
      label("audioDuration",duration>0 ? clockTime(duration) : "–:––");
    }
    const progress = $("miniProgress");
    if (duration > 0) {
      progress.max = duration;
      progress.value = position;
    } else progress.removeAttribute("value");
    for (const prefix of ["mini","audio"]) {
      control(prefix+"Toggle",playing ? "暂停" : "播放",!!failed);
      control(prefix+"Prev",music ? "上一首" : "上一章",!state.prev || !!failed);
      control(prefix+"Next",music ? "下一首" : "下一章",!state.next || !!failed);
    }
    sync();
  }
  function init(command) {
    musicStage.init();
    const options=$("audioOptions");
    options.onclick=()=>{
      const expanded=options.getAttribute("aria-expanded")!=="true";
      options.setAttribute("aria-expanded",String(expanded));
      if (expanded) $("audioJump")?.scrollIntoView({block:"nearest"});
    };
    new IntersectionObserver(([entry])=>{
      offscreen = !entry.isIntersecting;
      sync();
    }).observe($("audioToggle"));
    const seek = $("audioPosition");
    seek.oninput = ()=>{
      seeking=true;
      label("audioElapsed",clockTime(seek.valueAsNumber));
      seek.setAttribute("aria-valuetext",clockTime(seek.valueAsNumber));
    };
    seek.onchange = ()=>{
      seeking=false;
      command("seek",seek.valueAsNumber);
    };
    seek.onpointercancel = seek.onblur = ()=>{seeking=false;};
    seek.onkeydown = event=>{
      if (!["ArrowLeft","ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      const step = event.key==="ArrowLeft" ? -5000 : 5000;
      command("seek",Math.max(0,Math.min(Number(seek.max),seek.valueAsNumber+step)));
    };
    $("audioVolume").oninput = ()=>command("volume",$("audioVolume").valueAsNumber);
    for (const prefix of ["mini","audio"]) {
      for (const key of ["Toggle","Prev","Next","Stop"]) {
        $(prefix+key).onclick = () => action(()=>command(key.toLowerCase()));
      }
    }
    $("miniExpand").onclick = () => action(()=>command("expand"));
    $("audioClose").onclick = minimize;
    $("audioPlayer").addEventListener("close",sync);
  }
  return {init, render, expand, minimize, inStrip, matches, updateHome};
})();

// Only the active track owns artwork and lyrics. Changing tabs never reloads it.
const musicStage = (() => {
  let preference = null;
  const tab = name => $("musicStage").querySelector('[data-pane="'+name+'"]');
  function show() {
    const stage = $("musicStage");
    const pane = preference==="tracks" || tab("words").hidden ? "tracks" : "words";
    if (stage.dataset.page!==pane) stage.dataset.page = pane;
    stage.classList.toggle("showSleeve",preference==="sleeve" || (preference!=="tracks" && tab("words").hidden));
    const sleeve = tab("sleeve").offsetWidth && stage.classList.contains("showSleeve");
    for (const button of stage.querySelectorAll("button[data-pane]")) {
      button.setAttribute("aria-pressed",String(button.dataset.pane===(sleeve ? "sleeve" : pane)));
    }
    if (pane==="tracks") centerTrack();
  }
  function centerTrack() {
    const list = $("musicTracks");
    const row = list.querySelector("[aria-current]");
    if (row && list.clientHeight) list.scrollTop = row.offsetTop-(list.clientHeight-row.offsetHeight)/2;
  }
  function init() {
    for (const button of $("musicStage").querySelectorAll("button[data-pane]")) {
      button.onclick = () => { preference=button.dataset.pane; show(); };
    }
    new ResizeObserver(show).observe($("musicStage"));
  }
  function clear() {
    $("musicStage").hidden = true;
    $("audioOptions").setAttribute("aria-expanded","false");
    $("musicTracks").replaceChildren();
    resetTrack();
    preference = null;
  }
  function resetTrack() {
    for (const image of document.querySelectorAll(".soundBadge img,.musicCover img")) image.remove();
    $("musicWords").replaceChildren();
    tab("words").hidden = true;
  }
  function artwork(base64) {
    if (!base64) return;
    for (const host of document.querySelectorAll(".soundBadge,.musicCover")) {
      const img = new Image();
      img.alt = "";
      img.src = "data:image/jpeg;base64,"+base64;
      host.append(img);
    }
  }
  function tracks(s) {
    if (s.kind!=="music") return;
    const list = $("musicTracks");
    const rows = s.chapters.map((item,index)=>{
      const row = document.createElement("button");
      const number = document.createElement("span"), info = document.createElement("span");
      const title = document.createElement("strong"), detail = document.createElement("small");
      number.textContent = String(index+1).padStart(2,"0");
      title.textContent = item.title;
      detail.textContent = [item.artist,item.album].filter(Boolean).join(" · ");
      info.append(title,detail);
      row.type = "button";
      row.append(number,info);
      if (index===s.index) {
        row.setAttribute("aria-current","true");
        row.setAttribute("aria-label","当前曲目 · "+item.title);
        number.replaceChildren(room.icon("music"));
      }
      row.onclick = () => {
        if (!row.isConnected || index===s.index) return;
        $("audioChapter").selectedIndex = index;
        $("audioChapter").dispatchEvent(new Event("change"));
      };
      return row;
    });
    list.replaceChildren(...rows);
    tab("tracks").textContent = "队列 · "+rows.length;
    centerTrack();
  }
  function start(s) {
    resetTrack();
    $("musicStage").hidden = s.kind!=="music";
    if (s.kind==="music") {
      tracks(s);
      show();
    }
  }
  function guide(s,data) {
    const words = s.kind==="music" ? $("musicWords") : null;
    const guide = audioGuide(s.audio,data,words);
    if (guide.childElementCount) $("audioSurface").append(guide);
    if (words?.childElementCount) {
      tab("words").hidden = false;
      show();
    }
  }
  return {init,clear,start,tracks,guide,artwork};
})();
