"use strict";

const familySearch = (() => {
  const names = {books:"书籍", videos:"影视", music:"音乐", audiobooks:"有声书", nas:"家庭存储文件",nasworks:"家庭存储作品"};
  const types = {book:"电子书", film:"影片", series:"剧集", episode:"单集", album:"专辑", track:"歌曲", audiobook:"整本", chapter:"章节",nasfile:"存储文件",naswork:"作品"};
  let query = "", request = null, lastButton = null, origin = "shelf";

  let searchingShelf=false;
  function reset() {
    searchingShelf=false;
    request?.abort();
    request = lastButton = null;
    origin = "shelf";
    query = $("familyQuery").value = "";
    $("familyHeading").textContent = "搜索结果";
    $("familyStatus").textContent = "";
    $("familyGroups").replaceChildren();
  }
  // Both scopes use the top bar. Keep the local input mounted while an IME
  // is composing, even when a title match changes the entire shelf.
  function bookScope() {
    const shelf=collection==="shelf";
    if(!shelf)searchingShelf=false;
    const local=document.body.dataset.panel==="collection" && !$("books").hidden &&
      (!shelf || shelfSelection.active || searchingShelf || !!$("search").value);
    const scoped=shelf && local && !shelfSelection.active;
    $("findOnShelf").hidden=shelfSelection.active;
    $("findOnShelf").setAttribute("aria-expanded",String(scoped));
    $("bookFind").hidden=!local;
    $("closeShelfSearch").hidden=!scoped;
    $("findFamily").hidden=shelf || shelfSelection.active;
    $("findBooks").hidden=true;
    $("roomBar").classList.toggle("bookLookup",local);
  }
  function panelChanged(name) {
    bookScope();
    $("familySearchForm").hidden = !user || !["collection","videos","audioBooks","familyResults","sources"].includes(name);
    if (name !== "familyResults") request?.abort();
  }
  function back() {
    reading = null;
    panel("familyResults");
    $("familyQuery").value = query;
    request = new AbortController();
    if (lastButton?.isConnected) lastButton.focus();
    else $("familyHeading").focus();
  }
  async function open(hit) {
    if (hit.type === "nasfile" || hit.type === "naswork") {
      await nasLibrary.openHit(hit);
    } else if (hit.type === "book") {
      await openBook({id:hit.id,title:hit.title,format:hit.format},{fromSearch:true});
    } else if (["film","series","episode"].includes(hit.type)) {
      const [video] = await api("/videos?"+new URLSearchParams({id:hit.id}));
      if (!video?.available) throw Error("该影片已移出当前库，请重新搜索。");
      await openVideo(video,false,false,true);
    } else {
      await listening.openSearch(hit);
    }
  }
  function row(hit) {
    const li = element("li","");
    const link = button(hit.title,async () => {
      lastButton = link;
      await open(hit);
    });
    const kind = hit.type === "book" ? hit.format.toUpperCase() : types[hit.type];
    li.append(link,element("span",[kind,hit.detail].filter(Boolean).join(" · "),"meta"));
    return li;
  }
  async function more(group, control, list, status) {
    if (control.disabled) return;
    const active = request;
    if (!active || active.signal.aborted) return;
    control.disabled = true;
    status.textContent = "";
    try {
      const params = new URLSearchParams({q:query,kind:group.kind,offset:group.next});
      const data = await api("/library-search?"+params,"GET",undefined,active.signal);
      if (active.signal.aborted) return;
      const next = data.groups[0];
      const added = next.items.map(row);
      list.append(...added);
      group.next = next.next;
      control.hidden = group.next === null;
      if (added.length) added[0].querySelector("button").focus();
      status.textContent = "已显示 "+list.children.length+" 项";
    } catch (e) {
      if (!active.signal.aborted) status.textContent = e.message;
    } finally {
      control.disabled = false;
    }
  }
  function section(group) {
    const box = document.createElement("section");
    const list = element("ul","");
    list.append(...group.items.map(row));
    const control = document.createElement("button");
    control.type = "button";
    control.textContent = "更多"+names[group.kind]+"结果";
    control.hidden = group.next === null;
    const status = element("span","","meta");
    status.setAttribute("role","status");
    control.onclick = () => more(group,control,list,status);
    box.append(element("h2",names[group.kind]),list,control,status);
    return box;
  }
  async function find(term) {
    request?.abort();
    const active = request = new AbortController();
    lastButton = null;
    query = term;
    $("familyGroups").replaceChildren();
    $("familyHeading").textContent = "“"+term+"”的搜索结果";
    $("familyStatus").textContent = "正在查找…";
    try {
      const data = await api("/library-search?"+new URLSearchParams({q:term,withNas:"true",withNasWorks:"true"}),"GET",undefined,active.signal);
      if (active.signal.aborted) return;
      const groups = data.groups.filter(g=>g.items.length);
      for (const group of groups) {
        $("familyGroups").append(section(group));
      }
      $("familyStatus").textContent = groups.length ? "找到"+groups.length+"类内容。" : "家庭库中没有匹配内容。可试试书名、剧名、歌曲名或艺人。";
    } catch (e) {
      if (!active.signal.aborted) $("familyStatus").textContent = e.message;
    }
  }
  function init() {
    const originButton = () => Array.from($("navigation").querySelectorAll("[data-view]")).find(b=>b.dataset.view === origin);
    $("backFamilySearch").onclick = () => {
      if (origin==="library") return action(()=>loadCollection("library"));
      originButton()?.click();
    };
    $("findOnShelf").onclick=()=>{
      searchingShelf=true;
      drawBooks();
      window.scrollTo(0,0);
      $("search").focus();
    };
    $("closeShelfSearch").onclick=()=>{
      searchingShelf=false;
      $("search").value="";
      drawBooks();
      const back=$("findOnShelf");
      if(back.getClientRects().length)back.focus();
      else $("familyQuery").focus();
    };
    $("search").addEventListener("keydown",event=>{
      if(event.key==="Escape" && !event.isComposing && !$("closeShelfSearch").hidden){
        event.preventDefault();
        $("closeShelfSearch").click();
      }
    });
    $("findFamily").onclick=()=>{
      if (busy) return;
      const term=$("search").value.trim();
      $("familyQuery").value=term;
      $("bookFind").hidden=true;
      $("findBooks").hidden=false;
      $("roomBar").classList.remove("bookLookup");
      if (term) $("familySearchForm").requestSubmit();
      else $("familyQuery").focus();
    };
    $("findBooks").onclick=()=>{bookScope();$("search").focus();};
    $("familyQuery").addEventListener("keydown",event=>{
      if (event.key==="Escape" && !event.isComposing && !$("findBooks").hidden) {
        event.preventDefault();
        $("findBooks").click();
      }
    });
    $("familySearchForm").onsubmit = event => {
      event.preventDefault();
      const term = $("familyQuery").value.trim();
      if (!term) { $("familyQuery").focus(); return; }
      action(async () => {
        if ($("familyResults").hidden) {
          origin = $("navigation").querySelector('[aria-current="page"]')?.dataset.view || "shelf";
          $("backFamilySearch").textContent = "← 返回"+(originButton()?.textContent || "书架");
        }
        await leaveVideo();
        clearTimeout(scanTimer);
        reading = null;
        panel("familyResults");
        find(term);
      });
    };
  }
  return {init,reset,panelChanged,back,bookScope,scoped:()=>searchingShelf,leaveShelf(){searchingShelf=false;}};
})();
