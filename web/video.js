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

async function listVideos({refreshHistory=false}={}) {
  if(!$("familyResults").hidden || (!$("collection").hidden && $("filmWork").open))return filmLibrary.refreshHit();
  const account = token;
  const result = await api("/videos");
  if (token !== account || $("videos").hidden) return;
  videoCatalog = result;
  drawVideos();
  if(refreshHistory)await loadWatchHistory(false);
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

function drawVideos() {
  filmLibrary.draw(videoCatalog);
}

const seasonOf = video => video.series.seasonName ?? video.series.season;
const finishedVideo = v => v.progress.durationMs>0 && v.progress.positionMs===v.progress.durationMs;

function followingEpisode(ordered,video){
  const index=ordered.findIndex(v=>v.id===video.id);
  if(index<0)return null;
  return ordered.slice(index+1).find(v=>v.available &&
    (seasonOf(v)!==seasonOf(video) || v.series.episode!==video.series.episode));
}

// Multiple cuts of the same episode share one place in the season. Account
// progress belongs to individual files, so filter numbers before offering cuts.
function episodeStatus(files,playing){
  const playable=files.filter(v=>v.available);
  if(!playable.length)return "missing";
  if(playable.some(finishedVideo))return "finished";
  return playable.some(v=>v.id===playing || v.progress.positionMs>0)?"started":"unseen";
}

function episodeTile(v,current,variants,play,row=false){
  const number=v.series.episode;
  const title="第 "+number+" 集 · "+v.title;
  const active=v.id===current?.id;
  const label=variants?"第 "+number+" 集 · "+(v.edition||v.series.fileTitle):String(number).padStart(2,"0");
  const tile=element("button",label,variants?"filmVariant":"");
  tile.disabled=!v.available;
  const viewing=active && (!row || v.progress.revision) ? (row?"上次观看":"当前集") : "";
  const progress=!v.available?"文件暂缺":finishedVideo(v)?"已看完":
    v.progress.positionMs?"看到 "+clockTime(v.progress.positionMs):"未看";
  const note=active && !row ? viewing : [viewing,progress].filter(Boolean).join(" · ");
  tile.title=[title,variants && v.series.fileTitle,note].filter(Boolean).join(" · ");
  tile.setAttribute("aria-label",tile.title);
  tile.onclick=()=>play(v);
  if(active && (!row || v.progress.revision))tile.setAttribute("aria-current","true");
  if(v.available)markEpisode(tile,v.progress);
  return tile;
}

function markEpisode(tile,{durationMs,positionMs}){
  const done=durationMs>0 && durationMs===positionMs;
  tile.classList.toggle("episodeComplete",done);
  if(done){
    tile.querySelector("progress")?.remove();
    if(!tile.querySelector("svg"))tile.append(room.icon("check"));
    return;
  }
  tile.querySelector("svg")?.remove();
  if(!durationMs || !positionMs){
    tile.querySelector("progress")?.remove();
    return;
  }
  const bar=tile.querySelector("progress") || document.createElement("progress");
  bar.setAttribute("aria-hidden","true");
  bar.max=durationMs;bar.value=positionMs;
  if(!bar.parentNode)tile.append(bar);
}

// Both the detail view and the fullscreen picker use actual episode numbers.
// Group by distinct numbers so two editions of the same episode stay together.
function episodeBrowser(nav,tiles,seasons,{current,initial=current,state={},row,play,decorate,signal}){
  const choices=element("div","","episodeBar");
  const tabs=element("div","","seasonTabs");
  const here=element("button",row?"定位上次":"当前集","episodeHere");
  const tools=element("div","","episodeFind");
  const ranges=element("select","");
  ranges.setAttribute("aria-label","分集范围");
  const query=element("input","");
  // Searching must stay available even after jumping into a short season.
  const searchable=[...seasons.values()].reduce((n,files)=>n+new Set(files.map(v=>v.series.episode)).size,0)>12;
  const across=seasons.size>1;
  query.type="search";
  query.placeholder=across?"集号或 S2E5":"本季集号或片名";
  query.setAttribute("aria-label",across?"按集号、片名或季集号查找":"查找本季分集");
  const layout=element("button","","episodeLayout");
  const pageSize=20;
  let season;
  choices.append(tabs);
  if(current && (!row || current.progress.revision))choices.append(here);
  tools.append(query,ranges);
  if(row)tools.append(layout);
  const filters=element("div","","episodeStates");
  filters.setAttribute("role","group");
  filters.setAttribute("aria-label","按本季观看进度筛选");
  const labels={all:"全部",unseen:"未看",started:"在看",finished:"看完",missing:"缺失"};
  nav.replaceChildren(choices,tools,filters);
  tiles.classList.add("episodeChoices");

  function setFilter(key){
    state.filter=key;
    for(const b of filters.children)b.setAttribute("aria-pressed",String(b.dataset.status===key));
  }
  function progressFilters(){
    const counts={all:season.numbers.length,unseen:0,started:0,finished:0,missing:0};
    for(const value of season.status.values())counts[value]++;
    filters.replaceChildren();
    filters.hidden=Object.values(counts).filter(Boolean).length<=2;
    for(const [key,label] of Object.entries(labels)){
      if(!counts[key])continue;
      const b=element("button",label);
      b.type="button";
      b.dataset.status=key;
      b.append(element("span",String(counts[key])));
      b.setAttribute("aria-label",label+" "+counts[key]+" 集");
      b.onclick=()=>{
        setFilter(key);
        if(state.searchOrigin?.season===state.season)state.searchOrigin={season:state.season,page:0,filter:key};
        state.page=0;
        render();
      };
      filters.append(b);
    }
    setFilter(counts[state.filter]?state.filter:"all");
  }

  function highlight(v,exact){
    const variants=season.byNumber.get(v.series.episode).length>1;
    const tile=episodeTile(v,current,variants,play,row);
    if(exact){
      const label=seasonLabel(state.season)+" 第 "+v.series.episode+" 集";
      const note=!v.available?"文件暂缺":!row && v.id===current.id?"当前集":finishedVideo(v)?"已看完":
        v.progress.positionMs?"看到 "+clockTime(v.progress.positionMs):"未看";
      const name=variants ? v.edition || v.series.fileTitle : v.title;
      const detail=variants || name.replace(/[. _-]S\d+E\d+$/i,"")!==v.series.title ? name : "";
      const title=element("span",label);
      if(detail)title.append(element("small",detail));
      tile.classList.add("episodeResult");
      tile.firstChild.replaceWith(title,element("span",note));
      tile.setAttribute("aria-label",[label,detail,note].filter(Boolean).join(" · "));
    }
    return tile;
  }
  const termOf=()=>query.value.normalize("NFKC").trim().toLowerCase().replace(/\s/g,"");
  const exactEpisode=term=>cinema.episodeQuery(term,state.season,across);

  // Recheck visibility only when the viewport changes. A parent can resize
  // after the initial render (rotation, keyboard or a collapsed tool row).
  let anchor,restingTop=0;
  function align(){
    if(!anchor?.isConnected || !tiles.clientHeight || tiles.scrollTop!==restingTop)return;
    const a=anchor.getBoundingClientRect(),box=tiles.getBoundingClientRect();
    if(a.top<box.top-1 || a.bottom>box.bottom+1){
      tiles.scrollTop+=a.top-box.top-Math.max(0,(box.height-a.height)/2);
      restingTop=tiles.scrollTop;
    }
  }
  if(signal && typeof ResizeObserver!=="undefined"){
    const observer=new ResizeObserver(align);
    observer.observe(tiles);
    signal.addEventListener("abort",()=>observer.disconnect(),{once:true});
  }
  function render(){
    const term=termOf();
    const exact=exactEpisode(term);
    const matches=v=>exact?state.season===exact.season && v.series.episode===exact.number:
      [v.title,v.series.fileTitle,v.edition].some(s=>s?.normalize("NFKC").toLowerCase().replace(/\s/g,"").includes(term));
    const numbers=season.numbers.filter(n=>(state.filter==="all" || season.status.get(n)===state.filter) &&
      (!term || season.byNumber.get(n).some(matches)));
    const page=Math.min(state.page,Math.max(0,Math.ceil(numbers.length/pageSize)-1));
    state.page=page;
    ranges.replaceChildren();
    for(let i=0;i<numbers.length;i+=pageSize){
      const end=numbers[Math.min(i+pageSize,numbers.length)-1];
      ranges.add(new Option(numbers[i]+" – "+end+" 集",String(i/pageSize)));
    }
    ranges.hidden=numbers.length<=pageSize;
    ranges.selectedIndex=page;
    tools.hidden=!row && !searchable;
    query.hidden=!searchable;
    layout.title=state.list?"按集号排列":"显示分集资料与操作";
    layout.replaceChildren(room.icon(state.list?"grid":"list"),state.list?"宫格":"列表");
    const list=!!row && state.list;
    tiles.classList.toggle("episodeList",list);
    const cells=[];
    for(const n of numbers.slice(page*pageSize,(page+1)*pageSize)){
      const files=season.byNumber.get(n);
      for(const v of files){
        if(term && !matches(v))continue;
        const cell=list?row(v,files.length>1):highlight(v,exact);
        if(list && v.id===current?.id && v.progress.revision)cell.setAttribute("aria-current","true");
        if(row && v.id===initial?.id && initial.id!==current?.id)cell.classList.add("episodeTarget");
        decorate?.(cell,v);
        cells.push(cell);
      }
    }
    if(!cells.length){
      const message=exact?.qualified && !seasons.has(exact.season)?"没有找到"+seasonLabel(exact.season):"本季没有匹配的分集";
      cells.push(element("p",message,"episodeEmpty"));
    }
    // Keep controls in place when narrowing the results in a phone sheet.
    // A flex basis can shrink again when the keyboard or rotation takes space.
    if(row){
      if(!term && state.filter==="all")tiles.style.flexBasis="";
      else if(!tiles.style.flexBasis && tiles.offsetHeight)tiles.style.flexBasis=tiles.offsetHeight+"px";
    }else tiles.style.minHeight=term ? (tiles.style.minHeight || Math.min(tiles.offsetHeight,212)+"px") : "";
    tiles.replaceChildren(...cells);
    restingTop=tiles.scrollTop=0;
    anchor=(state.locating && tiles.querySelector("[aria-current]")) ||
      tiles.querySelector("details[open]")?.closest(".filmEpisode") ||
      tiles.querySelector(".filmMatch") || tiles.querySelector(".mainFile") ||
      tiles.querySelector(".episodeTarget") || tiles.querySelector("[aria-current]");
    if(anchor)requestAnimationFrame(align);
  }
  function show(key,position=0,filter="",status="all"){
    const byNumber=new Map();
    for(const v of seasons.get(key)){
      const n=v.series.episode;
      if(!byNumber.has(n))byNumber.set(n,[]);
      byNumber.get(n).push(v);
    }
    const byStatus=new Map();
    for(const [n,files] of byNumber)byStatus.set(n,episodeStatus(files,row?null:current.id));
    season={byNumber,numbers:[...byNumber.keys()],status:byStatus};
    state.season=key;state.page=position;state.filter=status;
    progressFilters();
    state.query=searchable?filter:"";
    if(query.value!==state.query)query.value=state.query;
    if(!query.value || !seasons.has(state.searchOrigin?.season))state.searchOrigin=null;
    for(const tab of tabs.children)tab.setAttribute("aria-pressed",String(tab.season===key));
    const active=tabs.querySelector('[aria-pressed="true"]');
    requestAnimationFrame(()=>{tabs.scrollLeft=active.offsetLeft-(tabs.clientWidth-active.offsetWidth)/2;});
    render();
  }
  function locate(v){
    const key=seasonOf(v);
    const numbers=[...new Set(seasons.get(key).map(item=>item.series.episode))];
    show(key,Math.floor(numbers.indexOf(v.series.episode)/pageSize));
  }
  for(const [key,episodes] of seasons){
    const tab=element("button",seasonLabel(key));
    tab.title=tab.textContent+" · "+new Set(episodes.map(v=>v.series.episode)).size+" 集";
    tab.season=key;
    tab.onclick=()=>show(key);
    tabs.append(tab);
  }
  here.onclick=()=>{
    state.locating=true;
    locate(current);
    state.locating=false;
    if(state.list)tiles.scrollIntoView({block:"nearest"});
    else tiles.querySelector("[aria-current]")?.scrollIntoView({block:"nearest"});
  };
  ranges.onchange=()=>{state.page=ranges.selectedIndex;render();};
  query.oninput=()=>{
    const exact=exactEpisode(termOf());
    // Capture before the first keystroke, even if a complete season number
    // only becomes known later. Clearing a search returns to the same range.
    if(!seasons.has(state.searchOrigin?.season))
      state.searchOrigin={season:state.season,page:state.page,filter:state.filter};
    const origin=state.searchOrigin;
    const destination=exact?.qualified && seasons.has(exact.season)?exact.season:origin.season;
    if(!query.value || destination!==state.season){
      show(destination,query.value?0:origin.page,query.value,destination===origin.season?origin.filter:"all");
    }else{
      state.query=query.value;state.page=0;render();
    }
  };
  if(searchable){
    query.enterKeyHint="go";
    query.title="可以搜索片名。"+(across?"输入本季集号、S2E5 或第2季第5集":"输入集号")+"后按回车。同集有多个版本时可继续选择。";
    query.setAttribute("aria-description",query.title);
    query.onkeydown=event=>{
      if(event.key!=="Enter" || event.isComposing || event.keyCode===229 ||
         event.ctrlKey || event.altKey || event.metaKey || event.shiftKey)return;
      event.preventDefault();
      if(event.repeat || query.hidden || query.value!==state.query)return;
      const exact=exactEpisode(termOf());
      if(!exact || exact.season!==state.season)return;
      // Act only on an exact, visible episode. Never silently substitute
      // another cut, even when one of the files has become unavailable.
      const files=season.byNumber.get(exact.number);
      const first=tiles.querySelector(":scope > button:enabled,.filmEpisodePlay:enabled");
      if(!files || !first)return;
      if(files.length===1){query.blur();first.click();}
      else first.focus();
    };
  }
  layout.onclick=()=>{state.list=!state.list;render();};
  if(seasons.has(state.season))show(state.season,state.page,state.query,state.filter);
  else locate(initial);
}

// Keep the phone strip tied to file IDs, including distinct cuts with the
// same episode number. The full chooser retains season, filter and search.
function nearbyEpisodes(video,seasons,next,change){
  const entries=seasons.get(seasonOf(video)) || [];
  const index=entries.findIndex(v=>v.id===video.id);
  if(index<0)return;
  const counts=new Map();
  for(const v of entries)counts.set(v.series.episode,(counts.get(v.series.episode)||0)+1);
  const rail=$("watchRail");
  const first=Math.max(0,Math.min(entries.length-25,index-12));
  const tiles=entries.slice(first,first+25).map(v=>
    episodeTile(v,video,counts.get(v.series.episode)>1,change));
  rail.replaceChildren(...tiles);
  $("watchNearby").hidden=false;
  $("watchSeason").textContent=entries.length>25?"附近剧集":"本季 "+counts.size+" 集";
  $("watchAll").replaceChildren("全部选集",room.icon("right"));
  const advance=$("watchAdvance");
  if(next){
    advance.hidden=false;
    advance.replaceChildren(room.icon("next"),seasonOf(next)===seasonOf(video)?"下一集":"下一季");
    advance.onclick=()=>change(next);
  }
}

function clearWatchInfo(){
  filmPosters.detach($("watchPoster"));
  for(const id of ["watchPoster","watchFacts","watchSynopsis","watchRail","watchSeason","watchAdvance"])$(id).replaceChildren();
  for(const id of ["watchStory","watchNearby","watchAdvance","watchCancel"])$(id).hidden=true;
  for(const id of ["watchExpand","watchAdvance","watchCancel","watchAll","watchOptions"])$(id).onclick=null;
}

function showWatchInfo(s,video){
  const signal=s.info.signal;
  $("watchPoster").append(filmPosters.art(video,video.series?.title || video.versionGroup?.title || video.title));
  $("watchFacts").textContent=[video.year,video.genre].filter(Boolean).join(" · ");
  const open=name=>{if(watching===s && !s.view.panel.open)s.view.open(name);};
  $("watchOptions").onclick=()=>open("tracks");
  $("watchAll").onclick=()=>open("episodes");
  $("jumpToTime").onclick=()=>open("jump");
  if(video.versionGroup && !$("watchVersionField").hidden){
    $("watchAdvance").hidden=false;
    $("watchAdvance").replaceChildren(room.icon("swap"),"切换版本");
    $("watchAdvance").onclick=()=>{
      open("tracks");
      $("watchVersion").focus();
    };
  }
  const rail=$("watchRail"),text=$("watchSynopsis"),toggle=$("watchExpand");
  toggle.setAttribute("aria-expanded","false");
  toggle.textContent="展开简介";
  toggle.onclick=()=>{
    const expanded=toggle.getAttribute("aria-expanded")==="true";
    toggle.setAttribute("aria-expanded",String(!expanded));
    toggle.textContent=expanded?"展开简介":"收起简介";
  };
  const layout=new ResizeObserver(entries=>{
    const tile=rail.querySelector("[aria-current]");
    if(tile && rail.clientWidth && entries.some(entry=>entry.target===rail)){
      const pos=tile.getBoundingClientRect(),rect=rail.getBoundingClientRect();
      rail.scrollLeft+=pos.left-rect.left+(pos.width-rect.width)/2;
    }
    if(toggle.getAttribute("aria-expanded")==="false")toggle.hidden=text.scrollHeight<=text.clientHeight+1;
  });
  layout.observe(rail);layout.observe(text);
  signal.addEventListener("abort",()=>layout.disconnect(),{once:true});
  // The list response omits the synopsis. Fetch only the current file and
  // never delay playback or allow a response for the last episode to win.
  api("/videos/"+video.id+"/metadata","GET",undefined,signal).then(data=>{
    if(watching!==s || signal.aborted)return;
    const summary=data.synopsis || data.detected?.synopsis;
    if(!summary)return;
    text.textContent=summary;
    toggle.hidden=true;
    $("watchStory").hidden=false;
  }).catch(()=>{}); // Description is optional, including on older servers.
}

// A personal folder can span different films, versions and seasons. Do not
// reuse the show's episode lookup or silently leave the selected files.
function organizedPicker(s,sequence){
  const {plan,program,current}=sequence;
  const nav=$("watchSeasons"),tiles=$("episodeTiles"),rail=$("watchRail");
  const here=current.index;
  const next=here+1<plan.videos;
  const position=(here+1)+" / "+plan.videos;
  $("watchSeries").hidden=false;
  $("watchSeries").querySelector("strong").textContent="播放列表";
  $("watchNext").textContent="下一部";
  $("watchNext").disabled=!next;
  $("watchAutoNext").checked=program.auto;
  $("watchAutoNext").onchange=()=>{program.auto=$("watchAutoNext").checked;};
  const change=index=>{
    if(watching!==s || busy)return;
    s.view?.dismiss();
    if(index===here)return;
    action(async()=>{
      try{
        await fileOrganizer.playAt(program,index);
      }catch(error){
        if(watching!==s)return;
        $("videoError").textContent=error.message;
        s.view?.flash(error.message,4500);
      }
    });
  };
  $("watchNext").onclick=next?()=>change(here+1):null;
  const jump=element("form","","orgVideoJump");
  const number=element("input");
  number.type="number";number.min=1;number.max=plan.videos;number.required=true;
  number.value=here+1;number.inputMode="numeric";number.setAttribute("aria-label","影片序号");
  const go=element("button","跳转");
  go.type="submit";
  jump.append(number,element("span","/ "+plan.videos),go);
  jump.onsubmit=e=>{e.preventDefault();change(number.valueAsNumber-1);};
  nav.replaceChildren(element("strong",program.label,"orgPlayingName"),jump);
  const list=element("div","","orgVideoChoices");
  for(const item of plan.nearby){
    const label=(item.index+1)+" · "+item.title;
    for(const [host,caption] of [[rail,String(item.index+1)],[list,label]]){
      const choice=element("button",caption);
      choice.type="button";choice.title=label;choice.setAttribute("aria-label",label);
      choice.onclick=()=>change(item.index);
      if(item.index===here)choice.setAttribute("aria-current","true");
      host.append(choice);
    }
  }
  tiles.replaceChildren(list);
  $("watchNearby").hidden=false;
  $("watchSeason").textContent="播放列表 · "+position;
  $("watchAll").replaceChildren("选片",room.icon("right"));
  $("watchAdvance").hidden=!next;
  $("watchAdvance").replaceChildren(room.icon("next"),"下一部");
  $("watchAdvance").onclick=next?()=>change(here+1):null;
  return next;
}

function episodePicker(video, catalog) {
  $("watchSeries").querySelector("strong").textContent="剧集";
  $("watchNext").textContent="下一集";
  const box=$("watchSeries"), groups=$("watchSeasons"), tiles=$("episodeTiles");
  box.hidden=!video.series;
  groups.replaceChildren();tiles.replaceChildren();tiles.style.minHeight="";
  $("watchNext").onclick=null;
  if (!video.series) return null;
  const seasons=seasonsOf(catalog.filter(v => v.series?.id === video.series.id));
  const next=followingEpisode([...seasons.values()].flat(),video);
  function change(item){
    if(!item || watching?.id!==video.id)return;
    watching.view?.dismiss();
    if(item.id===video.id){
      $("screen").focus({preventScroll:true});
      $("screen").scrollIntoView({block:"nearest"});
      return;
    }
    action(()=>openVideo(item,true,true));
  }
  $("watchNext").disabled=!next;
  $("watchNext").onclick=()=>change(next);
  $("watchAutoNext").checked=localStorage.getItem("film.continue")==="on";
  $("watchAutoNext").onchange=()=>localStorage.setItem("film.continue",$("watchAutoNext").checked?"on":"off");
  episodeBrowser(groups,tiles,seasons,{current:video,play:change});
  nearbyEpisodes(video,seasons,next,change);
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
  filmLibrary.scan(active,report.phase === "failed" || report.failed>0);
  if (loadCatalog || !active) await listVideos({refreshHistory:!loadCatalog});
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
  filmLibrary.enter(user.admin);
  const history=loadWatchHistory(false);
  const details = [];
  if (user.admin) details.push(refreshVideoTasks());
  const results = await Promise.allSettled(details);
  if ($("videos").hidden || !user) return;
  if (user.admin) await scanStatus(true);
  else await listVideos();
  await history;
  filmLibrary.restore();
  for (const result of results) {
    if (result.status === "rejected") notice(result.reason.message, true);
  }
}

function discardPlayer(swapping=false) {
  const s = watching;
  watching = null;
  clearWatchInfo();
  if (s) {
    s.info.abort();
    s.videoRequest?.abort();
    s.audioRequest?.abort();
    s.player.pause();
    s.view?.destroy(swapping);
    s.player.removeAttribute("src");
    s.player.load();
    s.player.remove();
  }
  if(!swapping){
    for(const id of ["watchTitle","watchFavorite","watchProgress","episodeTitle","videoMode","videoError","watchJump",
        "watchSeasons","episodeTiles","watchVersion","videoSubtitles"])$(id).replaceChildren();
    $("audioChoices").replaceChildren();
    $("videoAudio").querySelector("output").textContent="";
    $("watchVersion").onchange=null;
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
  // Opening at the beginning must not erase progress when autoplay is
  // blocked or the viewer immediately leaves.
  if(s.awaitingReplay && !positionMs)return s.pending;
  s.awaitingReplay=false;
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
        s.catalogItem.progress=update;
        s.saved = positionMs;
        if (watching === s){
          $("watchProgress").textContent = "已同步到 " + clockTime(positionMs);
          for(const id of ["watchRail","episodeTiles"]){
            const tile=$(id).querySelector("[aria-current]");
            if(tile)markEpisode(tile,update);
          }
        }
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
  $("watchCancel").hidden=false;
  $("watchCancel").onclick=()=>request.abort();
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
    s.subtitles?.clearTrack();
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
      $("watchCancel").hidden=true;
      $("watchCancel").onclick=null;
      control.textContent = "使用兼容播放";
      control.onclick = () => compatibleVideo(s);
    }
  }
}
async function openVideo(video, autoplay = false, replay = false,
  fromSearch = watching?.fromSearch || !$("familyResults").hidden, knownRows = null, sequence = null) {
  if (video.favorite === undefined) {
    const [current] = await api("/videos?"+new URLSearchParams({id:video.id}));
    if (!current?.available) throw Error("影片已移出当前库，请刷新。");
    video = current;
  }
  const fromShelf = watching?.fromShelf || !$("collection").hidden;
  const catalog = sequence ? [video] : video.series && (fromSearch || fromShelf || !videoCatalog.some(v => v.id === video.id))
    ? knownRows || await api("/videos?"+new URLSearchParams({series:video.series.id})) : videoCatalog;
  filmLibrary.closeWork();
  const previous=watching;
  const account=token;
  const player = document.createElement("video");
  const editions = !sequence && video.versionGroup ? knownRows || await api("/videos?"+new URLSearchParams({group:video.versionGroup.id})) : [];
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
  const speed=previous?.view?.speed?.() ?? previous?.player.playbackRate ?? 1;
  if(previous){
    player.volume=previous.player.volume;player.muted=previous.player.muted;
    await leaveVideo(true);
    const completed=catalog.find(v=>v.id===previous.id);
    if(completed && previous.catalogItem.progress.revision>completed.progress.revision)
      completed.progress=previous.catalogItem.progress;
  }
  player.controls = true;
  player.playsInline = true;
  player.preload = "metadata";
  player.id = "movie";
  player.setAttribute("aria-label", video.title);
  const p = data.progress;
  const restart = replay === "fromStart" || (replay && p.positionMs === p.durationMs);
  const s = {
    id: video.id,
    info:new AbortController(),
    catalogItem:catalog.find(v=>v.id===video.id) || video,
    fromShelf, fromSearch,
    player,
    resumeAt: restart ? 0 : p.positionMs / 1000,
    awaitingReplay: restart && p.positionMs>0,
    lastGood: restart ? 0 : p.positionMs / 1000,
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
  $("backVideo").textContent = window.fileOrganizer?.returning("videos") ? "← 返回我的文件" : fromSearch ? "← 返回搜索结果" : fromShelf ? "← 返回首页" : "← 返回影视";
  $("watchTitle").textContent = [video.versionGroup?.title || video.title,video.versionGroup ? videoVersions.label(video) : video.edition].filter(Boolean).join(" · ");
  if(video.series && /[. _-]S\d+E\d+$/i.test(video.title))$("watchTitle").textContent=video.series.title;
  videoVersions.player(video,editions);
  s.catalogItem.progress=p;
  const nextEpisode=sequence ? organizedPicker(s,sequence) : episodePicker(video,catalog);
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
  if (!previous) filmLibrary.remember();
  panel("watch");
  s.view=cinema.mount($("screen"),player,{
    title:[$("watchTitle").textContent,$("episodeTitle").textContent].filter(Boolean).join(" · "),brightness,
    playlist:!!sequence, next:nextEpisode?()=>$("watchNext").click():null,
    panes:{jump:$("watchJump"),tracks:$("watchTracks"),episodes:sequence || video.series?$("watchSeries"):null}
  });
  player.onratechange=()=>{if(s.ready)s.speed=s.view.speed?.() ?? player.playbackRate;};
  showWatchInfo(s,video);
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
       $("watchAutoNext").checked && !s.videoRequest && !s.audioRequest && !s.view.panel.open){
      if(sequence)$("watchNext").click();
      else action(()=>openVideo(nextEpisode,true,true));
    }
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
  $("audioChoices").removeAttribute("aria-busy");
  $("audioChoices").replaceChildren();
  host.hidden = !audio || audio.tracks.length < 2;
  if (host.hidden) return;
  const choices = $("audioChoices");
  const feedback = host.querySelector("output");
  const cancel = $("cancelAudioSwitch");
  cancel.hidden = true;
  feedback.textContent = "";
  function markSelection() {
    for (const button of choices.children) {
      button.setAttribute("aria-pressed", String(button.value === String(audio.selected ?? "")));
    }
  }
  function option(index, title, note, enabled) {
    const button = element("button", "", "audioChoice");
    button.type = "button";
    button.value = index ?? "";
    button.disabled = !enabled;
    button.append(element("span", title), element("small", note));
    button.onclick = () => choose(index, button);
    choices.append(button);
  }
  option(null, "自动", "优先使用影片默认音轨", true);
  audio.tracks.forEach((track, i) => {
    const title = track.name || (track.codec ? "音轨 " + (i + 1) : track.label);
    const note = [track.codec, track.default && "默认", !track.playable ? "暂不支持" :
      track.transcode && "转为 AAC"].filter(Boolean).join(" · ");
    option(track.index, title, note, track.playable);
  });
  markSelection();
  async function choose(selected, button) {
    if (watching !== s || s.closing || s.videoRequest || s.audioRequest ||
        (audio.selected ?? null) === selected) return;
    const request = s.audioRequest = new AbortController();
    choices.setAttribute("aria-busy", "true");
    button.classList.add("pending");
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
        s.speed = s.view.speed?.() ?? s.player.playbackRate;
      }
      s.ready = false;
      s.streamSrc = data.src;
      showPlaybackMode(s,data);
      s.subtitles?.clearTrack();
      s.player.src = data.src;
      s.subtitles?.refreshSource();
      feedback.textContent = "";
    } catch (error) {
      if (watching === s) feedback.textContent = request.signal.aborted ? "已取消切换" : error.message;
    } finally {
      if (s.audioRequest === request) s.audioRequest = null;
      if (watching === s && !s.closing && choices.contains(button)) {
        cancel.hidden = true;
        cancel.onclick = null;
        button.classList.remove("pending");
        choices.removeAttribute("aria-busy");
        markSelection();
      }
    }
  }
}

function initVideos() {
  videoMetadata.init();
  videoVersions.init();
  directoryRules.init();
  filmLibrary.init();
  $("backVideo").onclick = () =>
    action(async () => {
      const fromShelf = watching?.fromShelf;
      const fromSearch = watching?.fromSearch;
      await leaveVideo();
      if (window.fileOrganizer?.returning("videos")) return window.fileOrganizer.back();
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
