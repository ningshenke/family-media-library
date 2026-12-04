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

async function loadWatchHistory(shelf,before) {
  const id = shelf ? "watchShelf" : "watchRecent";
  const section = $(id), cards = $(id + "Cards");
  historyRequests.get(id)?.abort();
  const request = new AbortController();
  historyRequests.set(id,request);
  const more = $("watchMore");
  if (!shelf) more.hidden = true;
  if (!before) { section.hidden = true; cards.replaceChildren(); }
  const query = new URLSearchParams({unfinished:String(shelf)});
  if (before) query.set("before",String(before));
  try {
    const {items,next} = await api("/watch-history?" + query,"GET",undefined,request.signal);
    if (request.signal.aborted || !user || (shelf && collection !== "shelf")) return;
    cards.append(...items.filter(item => item.mime).map(historyCard));
    section.hidden = !cards.childElementCount;
    if (!shelf && next != null) {
      more.hidden = false;
      more.onclick = () => loadWatchHistory(false,next);
    }
  } catch (error) {
    if (request.signal.aborted || !user || error.status === 404) return;
    section.hidden = false;
    const retry = button("重试",() => { message.remove(); retry.remove(); return loadWatchHistory(shelf,before); });
    const message = element("p",error.message,"meta");
    cards.append(message,retry);
  } finally {
    if (historyRequests.get(id) === request) historyRequests.delete(id);
  }
}
