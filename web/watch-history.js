"use strict";

const historyRequests = new Map();

function clearWatchHistory() {
  for (const request of historyRequests.values()) request.abort();
  historyRequests.clear();
  for (const id of ["watchShelf","watchRecent"]) {
    $(id).hidden = true;
    $(id + "Cards").replaceChildren();
  }
  $("watchMore").hidden = true;
}

function leaveHistoryPanels(panelName) {
  if (panelName !== "collection" || collection !== "shelf") historyRequests.get("watchShelf")?.abort();
  if (panelName !== "videos") historyRequests.get("watchRecent")?.abort();
}

function mediaCard(item, kind) {
  const video = kind === "videos";
  const label = video ? (item.series?"剧集":"电影") : item.music ? (item.queue ? "播放队列" : "音乐") : "有声书";
  const title = video ? item.series?.title || item.versionGroup?.title || item.title : item.music ? item.title : item.album;
  const detail = video
    ? item.series ? [seasonLabel(seasonOf(item))+" 第 "+item.series.episode+" 集",item.edition]
      : [item.versionGroup ? videoVersions.label(item) : item.edition]
    : item.music ? [item.artist,item.album] : [item.title];
  const context = detail.filter(v=>v && v!==title).join(" · ");
  const card = button("",()=>video ? openVideo(item,true,true) : listening.openHome(item),"mediaResume");
  card.dataset.kind = kind;
  card.title = [title,context].filter(Boolean).join(" · ");
  const art = element("span","","mediaArt");
  art.append(room.icon(kind));
  homeShelf.artwork(art,kind,item.id);
  const info = element("span","","mediaInfo");
  const meta = element("span",label+(context ? "  ·  "+context : ""),"mediaContext");
  const time = item.durationMs ? clockTime(item.positionMs)+" / "+clockTime(item.durationMs) : video ? "下一集" : "下一章";
  info.append(meta,element("strong",title),element("span",time,"mediaTime"));
  if (item.durationMs) {
    const meter = element("progress","");
    meter.max = item.durationMs;
    meter.value = item.positionMs;
    meter.setAttribute("aria-hidden","true");
    info.append(meter);
  }
  const verb=video ? (item.next?"播放下一集":"继续观看") : "继续收听";
  card.setAttribute("aria-label",verb+"《"+title+"》 "+context+" "+time);
  card.append(art,info,room.icon("play"));
  if (!video) {
    card.recording = item;
    let live = false;
    card.updatePlayback = state=>{
      const shortcut=card.querySelector(".resumeAction");
      if(shortcut && live!==!!state)shortcut.lastChild.textContent=state?"打开播放器":"继续收听";
      if (!state) {
        if (live) {
          card.title = info.querySelector("strong").textContent;
          meta.textContent = label;
          card.setAttribute("aria-label","继续收听《"+card.title+"》");
          live = false;
        }
        return;
      }
      live = true;
      art.classList.toggle("otherAlbum",!!item.queue && state.album!==item.album);
      const title = state.music ? state.title : state.album;
      const extra = state.music ? state.artist || state.album : state.title;
      const time = state.duration>0 ? clockTime(state.position)+" / "+clockTime(state.duration) : "载入中";
      const status = state.playing ? "正在播放" : "已暂停";
      const description = status+" · "+title+" · "+(extra || label);
      if (card.title!==description) {
        card.title = description;
        card.setAttribute("aria-label","打开播放器 · "+description);
        info.querySelector("strong").textContent = title;
        meta.textContent = status+" · "+(extra || label);
      }
      info.querySelector(".mediaTime").textContent = time;
      let meter = info.querySelector("progress");
      if (!meter && state.duration>0) {
        meter = element("progress","");
        meter.setAttribute("aria-hidden","true");
        info.append(meter);
      }
      if (meter && state.duration>0) {
        meter.max = state.duration;
        meter.value = state.position;
      }
    };
  }
  return card;
}

function refreshHomeMedia() {
  if (user && token && !document.hidden && !$("collection").hidden && collection === "shelf" &&
      !historyRequests.has("watchShelf")) loadWatchHistory(true,undefined,true);
}
document.addEventListener("visibilitychange",refreshHomeMedia);

async function loadWatchHistory(shelf,before,refresh = false) {
  const id = shelf ? "watchShelf" : "watchRecent";
  const section = $(id), cards = $(id + "Cards");
  historyRequests.get(id)?.abort();
  const request = new AbortController();
  historyRequests.set(id,request);
  const more = $("watchMore");
  if (!shelf) {
    more.disabled=true;
    more.hidden=!before;
    $("watchHistoryError").textContent="";
  }
  if (!before && !refresh) {
    if (!shelf) filmLibrary.clearHistory();
    else homeShelf.detach(cards);
    if(shelf)cards.classList.remove("screening","mixed");
    section.hidden = true;
    cards.replaceChildren();
  }
  const query = new URLSearchParams({works:"true"});
  if (before) query.set("before",String(before));
  try {
    const data = await api(shelf ? "/home?extended=true&works=true&chapters=true&layout=true" : "/watch-history?" + query,"GET",undefined,request.signal);
    if (request.signal.aborted || !user || (shelf && collection !== "shelf")) return;
    if (shelf) {
      const changed=data.layoutRevision!=null && data.layoutRevision!==homeLayout.revision();
      const newer=data.lastReadAt && !library.some(b=>b.page!=null && b.shelf?.lastReadAt>=data.lastReadAt);
      if (refresh && (newer || changed) && !busy && !document.hidden && !$("home").hidden &&
          !$("collection").hidden && !document.querySelector("dialog[open],.flyout[open]")) {
        await action(()=>loadCollection("shelf"));
        return;
      }
      homeShelf.detach(cards);
      cards.replaceChildren(...resumeDesk.playback(data));
    } else filmLibrary.history(data,before);
    section.hidden = !cards.childElementCount && !(shelf && resumeDesk.hasHistory());
    if (!shelf) {
      more.hidden=data.next==null;
      more.onclick=more.hidden ? null : () => loadWatchHistory(false,data.next);
    }
  } catch (error) {
    if (request.signal.aborted || !user || error.status === 404 || refresh) return;
    if (!shelf && before) {
      $("watchHistoryError").textContent=error.message;
      return;
    }
    section.hidden = false;
    const retry = button("重试",() => { message.remove(); retry.remove(); return loadWatchHistory(shelf,before); });
    const message = element("p",error.message,"meta");
    cards.append(message,retry);
  } finally {
    if (historyRequests.get(id) === request) {
      historyRequests.delete(id);
      if(!shelf)more.disabled=false;
      else if(!request.signal.aborted && user && collection==="shelf"){
        resumeDesk.settled();
        nowPlaying.updateHome();
      }
    }
  }
}
