"use strict";

// One search belongs to the open book. Both readers supply hits in reading order
// and use their normal navigation path to save a selected or restored position.
function createTextFinder({ scan, position, navigate, describe }) {
  const input = $("queryText"), list = $("matches"), status = $("findStatus");
  const stop = $("findStop"), more = $("findMore"), back = $("findBack");
  let active = null, origin = null, selected = -1;
  const hits = [];
  const jumps = document.createElement("div");
  jumps.id = "findJumps";
  jumps.className = "readerTools";
  jumps.hidden = true;
  jumps.innerHTML = '<button type="button">上一处</button><output aria-live="polite"></output><button type="button">下一处</button><button type="button">回到搜索起点</button>';
  $("findText").after(jumps);
  const [previous,next,restore] = jumps.querySelectorAll("button");
  const counter = jumps.querySelector("output");
  function updateJumps() {
    jumps.hidden = selected < 0;
    previous.disabled = selected <= 0;
    next.disabled = selected + 1 >= hits.length;
    counter.textContent = (selected + 1) + " / " + hits.length;
  }
  function openHit(i) {
    if (!hits[i]) return;
    origin ??= position()?.locator;
    if (active && !stop.hidden) stop.click();
    const hit=hits[i];
    navigate(hit.start,hit,()=>{
      selected=i; updateJumps(); back.hidden=!origin; $("findText").open=false;
    });
  }
  previous.onclick=()=>openHit(selected-1);
  next.onclick=()=>openHit(selected+1);
  restore.onclick=()=>back.click();

  function cancel() {
    if (active) {
      active.controller.abort();
      void active.events.return();
      active = null;
    }
    stop.hidden = more.hidden = true;
  }
  function resetResults() {
    cancel();
    list.replaceChildren();
    selected=-1; hits.length=0; updateJumps();
    status.textContent = "";
  }
  function reset() {
    resetResults();
    origin = null;
    back.hidden = true;
    $("textQuery").reset();
    $("findText").open = false;
  }
  function summary(search) {
    return [search.scope, search.progress, "找到 " + search.count + " 处"].filter(Boolean).join(" · ");
  }
  function add(hit) {
    const entry = document.createElement("button");
    entry.className = "resultButton";
    const label = document.createElement("span"), excerpt = document.createElement("span");
    label.className = "meta";
    label.textContent = describe(hit.start);
    excerpt.textContent = hit.excerpt;
    entry.append(label, excerpt);
    const index=hits.push(hit)-1;
    entry.onclick=()=>openHit(index);
    updateJumps();
    list.append(entry);
  }
  async function collect(search) {
    more.hidden = true;
    stop.hidden = false;
    const until = search.count + 200;
    try {
      while (active === search) {
        const { value, done } = await search.events.next();
        if (active !== search) return;
        if (done) {
          status.textContent = summary(search) + (search.count ? " · 查找完成" : " · 没有找到这段文字。");
          cancel();
          return;
        }
        if (value.progress) search.progress = value.progress;
        if (value.hit) {
          add(value.hit);
          search.count++;
        }
        status.textContent = summary(search);
        if (search.count === until) {
          stop.hidden = true;
          more.hidden = false;
          return;
        }
      }
    } catch (error) {
      if (active !== search) return;
      status.textContent = summary(search) + " · " + error.message;
      cancel();
    }
  }
  $("textQuery").onsubmit = (event) => {
    event.preventDefault();
    resetResults();
    const at = position(), query = input.value.trim();
    if (!at || !query) return;
    if (Array.from(query.replace(/\p{White_Space}/gu, "")).length > 200) {
      status.textContent = "请输入 1 到 200 个非空白字符。";
      return;
    }
    if (back.hidden) origin = at.locator;
    const controller = new AbortController();
    const search = {
      controller, events: scan(query, controller.signal), count: 0, scope: at.scope, progress: "",
    };
    active = search;
    status.textContent = at.scope + " · 正在查找…";
    void collect(search);
  };
  input.oninput = resetResults;
  stop.onclick = () => {
    if (active) status.textContent = summary(active) + " · 已停止查找";
    cancel();
  };
  more.onclick = () => { if (active) void collect(active); };
  back.onclick = () => {
    if (!origin) return;
    navigate(origin, null, () => {
      origin = null;
      selected=-1; updateJumps();
      back.hidden = true;
      $("findText").open = false;
    });
  };
  return { reset };
}
