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

function historyCard(item) {
  const card = element("article","","book");
  const title = item.title || "本地影片";
  const replay = item.positionMs === item.durationMs;
  const context = [item.series && (item.series.title + " · " + seasonLabel(item.series.seasonName ?? item.series.season) + " 第 " + item.series.episode + " 集"),item.edition].filter(Boolean);
  card.append(element("h3",title,"bookTitle"));
  if (context.length) card.append(element("p",context.join(" · "),"meta"));
  card.append(element("p",clockTime(item.positionMs) + " / " + clockTime(item.durationMs),"meta"));
  if (item.available) {
    const verb = replay ? "重新观看" : "继续观看";
    const play = button(verb,() => openVideo(item, true, replay),"primary");
    play.setAttribute("aria-label",verb + "《" + title + "》");
    card.append(play);
  } else card.append(element("p",item.mime ? "文件暂缺" : "来源或节目暂不可用","meta"));
  return card;
}

function mediaCard(item, kind) {
  const video = kind === "videos";
  const label = video ? "影片" : item.music ? (item.queue ? "播放队列" : "音乐") : "有声书";
  const title = video || item.music ? item.title : item.album;
  const detail = video
    ? [item.series && item.series.title,item.series && (seasonLabel(item.series.seasonName ?? item.series.season)+" 第 "+item.series.episode+" 集"),item.edition]
    : item.music ? [item.artist,item.album] : [item.title];
  const context = detail.filter(v=>v && v!==title).join(" · ");
  const card = button("",()=>video ? openVideo(item,true) : listening.openHome(item),"mediaResume");
  card.dataset.kind = kind;
  card.title = [title,context].filter(Boolean).join(" · ");
  const art = element("span","","mediaArt");
  art.append(room.icon(kind));
  const info = element("span","","mediaInfo");
  const meta = element("span",label+(context ? "  ·  "+context : ""),"mediaContext");
  const time = item.durationMs ? clockTime(item.positionMs)+" / "+clockTime(item.durationMs) : "下一章";
  info.append(meta,element("strong",title),element("span",time,"mediaTime"));
  if (item.durationMs) {
    const meter = element("progress","");
    meter.max = item.durationMs;
    meter.value = item.positionMs;
    meter.setAttribute("aria-hidden","true");
    info.append(meter);
  }
  card.setAttribute("aria-label",(video ? "继续观看" : "继续收听")+"《"+title+"》 "+context+" "+time);
  card.append(art,info,room.icon("play"));
  if (!video) {
    card.recording = item;
    let live = false;
    card.updatePlayback = state=>{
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
  if (!shelf) more.hidden = true;
  if (!before && !refresh) { section.hidden = true; cards.replaceChildren(); }
  const query = new URLSearchParams({unfinished:String(shelf)});
  if (before) query.set("before",String(before));
  try {
    const data = await api(shelf ? "/home" : "/watch-history?" + query,"GET",undefined,request.signal);
    if (request.signal.aborted || !user || (shelf && collection !== "shelf")) return;
    if (shelf) {
      const media = data.videos.map(item=>mediaCard(item,"videos"));
      media.splice(1,0,...data.audio.map(item=>mediaCard(item,item.music ? "music" : "headset")));
      cards.replaceChildren(...media);
    } else cards.append(...data.items.filter(item => item.mime).map(historyCard));
    section.hidden = !cards.childElementCount;
    if (shelf) nowPlaying.updateHome();
    if (!shelf && data.next != null) {
      more.hidden = false;
      more.onclick = () => loadWatchHistory(false,data.next);
    }
  } catch (error) {
    if (request.signal.aborted || !user || error.status === 404 || refresh) return;
    section.hidden = false;
    const retry = button("重试",() => { message.remove(); retry.remove(); return loadWatchHistory(shelf,before); });
    const message = element("p",error.message,"meta");
    cards.append(message,retry);
  } finally {
    if (historyRequests.get(id) === request) historyRequests.delete(id);
  }
}
