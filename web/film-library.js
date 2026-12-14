"use strict";

// The gallery and history share thumbnail requests only while this panel is open.
function mediaThumbnails(urlFor,selector,onImage) {
  let session = new AbortController();
  const images = new Map();
  const pending = [];
  let active = 0;

  function pump() {
    while (pending.length && active < 3) {
      const {id, resolve, signal, targets} = pending.shift();
      if (signal.aborted || !targets.size) { resolve(null); continue; }
      active++;
      fetch(root + urlFor(encodeURIComponent(id)), {
        headers: {Authorization:"Bearer " + token}, signal, cache:"no-store"
      }).then(async reply => {
        if (reply.status !== 200 || !reply.headers.get("content-type")?.startsWith("image/")) return null;
        const blob = await reply.blob();
        return signal.aborted ? null : URL.createObjectURL(blob);
      }).catch(()=>null).then(resolve).finally(()=>{ active--; pump(); });
    }
  }

  function release(target) {
    const record=target.posterRequest;
    if (!record) return;
    target.posterRequest=null;
    record.targets.delete(target);
    target.querySelector("img")?.remove();
    onImage?.(target,null);
    if (record.targets.size) return;
    images.delete(record.id);
    record.image.then(url=>{if(url)URL.revokeObjectURL(url);});
  }
  const observer = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (!isIntersecting || !target.isConnected) { release(target); continue; }
      if (!target.posterId || target.posterRequest) continue;
      const id = target.posterId, signal = session.signal;
      if (!images.has(id)) {
        const targets=new Set();
        const image=new Promise(resolve=>pending.push({id,resolve,signal,targets}));
        images.set(id,{id,image,targets});
      }
      const record=target.posterRequest=images.get(id);
      record.targets.add(target);
      pump();
      record.image.then(url=>{
        if (!url || signal.aborted || !target.isConnected || !record.targets.has(target)) return;
        const img = new Image();
        img.alt = "";
        img.onload = () => {
          if (!signal.aborted && target.isConnected && record.targets.has(target)) {
            target.append(img);
            onImage?.(target,img);
          }
        };
        img.src = url;
      });
    }
  }, {rootMargin:"180px"});

  function observe(box,id) {
    if (box.posterId!==id) {
      observer.unobserve(box);
      release(box);
      box.posterId=id;
    }
    observer.observe(box);
  }
  function detach(parent) {
    for (const node of parent.querySelectorAll(selector)) { observer.unobserve(node); release(node); }
  }
  function clear() {
    observer.disconnect();
    session.abort();
    session = new AbortController();
    for (const job of pending.splice(0)) job.resolve(null);
    for (const record of images.values()) for (const node of record.targets) release(node);
    images.clear();
  }
  return {observe, clear, detach};
}

const filmPosters = (()=>{
  const covers=mediaThumbnails(id=>"/videos/"+id+"/poster",".filmArt");
  function art(item, title, wide=false, manager=covers) {
    const box = element("span","","filmArt" + (wide ? " wideArt" : ""));
    box.setAttribute("aria-hidden","true");
    const identity = item.versionGroup?.id || item.series?.id || item.id;
    const style = parseInt(identity.slice(0,7),16) % 6;
    box.dataset.style = String(style);
    if (!wide) box.append(element("span",title,"posterName"));
    if (item.available) { manager.observe(box,item.id); }
    return box;
  }
  return {art, clear:covers.clear, detach:covers.detach};
})();

const filmLibrary = (() => {
  let filter = "all", selected = null, scanMessage = "", returnY=0;
  const collator = new Intl.Collator("zh-CN",{numeric:true,sensitivity:"base"});
  const watchOrder = item => item.watchOrder ?? item.progress.updatedAt ?? 0;
  const keyOf = v => v.series ? "series/"+v.series.id : v.versionGroup ? "film/"+v.versionGroup.id : "file/"+v.id;
  const titleOf = v => v.series?.title || v.versionGroup?.title || v.title;
  const byEpisode = group => [...seasonsOf(group).values()].flat();
  const byVersion = group => [...group].sort((a,b)=>a.versionGroup.position-b.versionGroup.position);
  function matches(v, query) {
    return [v.title,v.year,v.genre,v.series?.title,v.versionGroup?.title,v.versionGroup?.label,
      v.edition,v.series?.seasonName,v.series?.fileTitle,v.series && "第 "+v.series.episode+" 集"]
      .some(value => value && String(value).normalize("NFKC").toLocaleLowerCase().replace(/\s/g,"").includes(query));
  }

  function describe(key, rows, query) {
    const first=rows[0], series=first.series, versions=first.versionGroup;
    const ordered=series ? byEpisode(rows) : versions ? byVersion(rows) : rows;
    const match = query ? ordered.filter(v=>matches(v,query)) : ordered;
    const playable = ordered.filter(v=>v.available);
    const best = playable.reduce((best,v)=>!best || watchOrder(v)>watchOrder(best) ? v : best,null);
    const favorite = !!series?.favorite || rows.some(v=>v.favorite);
    const seasons = series && seasonsOf(rows);
    const count = series && [...seasons.values()].reduce((sum,episodes)=>
      sum+new Set(episodes.map(v=>v.series.episode)).size,0);
    const tag = series ? seasons.size+" 季 · "+count+" 集" :
      versions ? rows.length+" 个版本" : [first.year,first.genre || "电影",first.edition].filter(Boolean).join(" · ");
    const target=query && match.length===1 && match[0].available ? match[0] : null;
    return {key,rows:ordered,match,best,target,series,versions,tag,favorite,title:titleOf(first),
      cover:playable[0] || ordered[0],added:rows.reduce((n,v)=>Math.max(n,v.libraryOrder||0),0),
      year:rows.reduce((n,v)=>Math.max(n,v.year||0),0)};
  }

  async function playFromHome(item) {
    if (!item.series && !item.group) return openVideo(item,true,true);
    // The newest file supplies the artwork, not necessarily the episode to resume.
    const query = new URLSearchParams(item.group ? {group:item.group} : {series:item.series});
    const rows = await api("/videos?"+query);
    if (!rows.length) throw Error("这部作品已移出当前库，请刷新。");
    const work = describe(keyOf(rows[0]),rows,"");
    if (!work.best) throw Error("这部作品暂无可播放的文件。");
    const next=work.series && finishedVideo(work.best) && followingEpisode(work.rows,work.best);
    return openVideo(next || work.best,true,true);
  }

  // Resolve group membership from the current catalog. A series or grouped
  // film follows the member's history, a specific episode or cut keeps its ID.
  let searchDetail=null;
  async function searchWork(hit){
    const family=hit.watch?.family;
    const filter=family?.startsWith("series/") ? {series:family.slice(7)} :
      family?.startsWith("film/") ? {group:family.slice(5)} : {id:hit.id};
    const rows=await api("/videos?"+new URLSearchParams(filter));
    const first=rows[0];
    if(!first || (family || "file/"+hit.id)!==keyOf(first))
      throw Error("影片分组已变化，请刷新。");
    const work=describe(keyOf(first),rows,"");
    if(!work.best)throw Error("影片已移出当前库，请刷新。");
    if(!hit.watch?.whole){
      work.target=rows.find(v=>v.id===hit.id && v.available);
      if(!work.target)throw Error("这一集或版本已移出当前库，请重新搜索。");
      work.match=[work.target];
    }
    return work;
  }
  function playbackTarget(work){
    if(work.target)return work.target;
    const next=work.series && work.best && finishedVideo(work.best) && followingEpisode(work.rows,work.best);
    return next || work.best;
  }
  async function playHit(hit){
    const work=await searchWork(hit);
    return openVideo(playbackTarget(work),true,true,true,work.rows);
  }
  async function showHit(hit,updating=false){
    const work=await searchWork(hit);
    if((hit.home ? $("home").hidden : $("familyResults").hidden) || (updating && (hit!==searchDetail || !$("filmWork").open)))return;
    searchDetail=hit;
    openWork(work,updating);
  }
  function refreshHit(){
    return searchDetail ? showHit(searchDetail,true) : null;
  }

  function episodeRow(v,variant,match,expanded) {
    const row=element("div","","filmEpisode");
    const number="第 "+v.series.episode+" 集";
    const name=variant ? v.series.fileTitle : v.title;
    const line=button("",()=>openVideo(v,true,true),"filmEpisodePlay");
    line.disabled=!v.available;
    const status=!v.available ? "文件暂缺" : finishedVideo(v) ? "已看完" : v.progress.positionMs ?
      "看到 "+clockTime(v.progress.positionMs)+" / "+clockTime(v.progress.durationMs) : "未看";
    const plain=!variant && name.replace(/[. _-]S\d+E\d+$/i,"")===v.series.title;
    const title=plain ? number : number+" · "+name;
    line.setAttribute("aria-label",(v.available ? "播放" : "文件暂缺")+" "+title);
    line.title=title;
    const caption=element("span","");
    caption.append(element("strong",title),element("small",
      [match && "搜索匹配",v.favorite && "已收藏",v.edition,status,v.mime.slice(6).toUpperCase()].filter(Boolean).join(" · ")));
    line.append(room.icon(finishedVideo(v)?"check":"play"),caption);
    if(finishedVideo(v))line.classList.add("episodeComplete");
    const menu=element("details","","episodeTools");
    menu.dataset.key="episode/"+v.id;
    menu.open=expanded.has(menu.dataset.key);
    menu.ontoggle=()=>{
      if(!menu.isConnected)return;
      if(menu.open)expanded.add(menu.dataset.key);
      else expanded.delete(menu.dataset.key);
    };
    const toggle=element("summary","");
    toggle.setAttribute("aria-label",number+" 更多操作");
    toggle.append(room.icon("dots"));
    const controls=element("div","","actions");
    controls.append(videoVersions.favoriteControl("本集",v.favorite,"video",v.id));
    if(!searchDetail){
      if (user.admin) controls.append(button("整理版本",()=>videoVersions.edit(v)));
      controls.append(button(user.admin ? "编辑影片资料" : "影片资料",()=>videoMetadata.open(v)));
    }
    menu.append(toggle,controls);
    row.append(line,menu);
    if(match) row.classList.add("filmMatch");
    return row;
  }

  let episodeState=null, detailsRequest;

  function describeFilm(video,body){
    const item=element("div","","filmStory");
    body.append(item);
    const request=detailsRequest=new AbortController();
    const account=token;
    api("/videos/"+video.id+"/metadata","GET",undefined,request.signal).then(data=>{
      if(request!==detailsRequest || account!==token || !item.isConnected)return;
      const synopsis=data.synopsis?.trim() || data.detected?.synopsis?.trim();
      if(!synopsis)return;
      const text=element("p",synopsis);
      item.append(text);
      if(text.scrollHeight>text.clientHeight+1){
        const more=element("button","展开简介");
        more.setAttribute("aria-expanded","false");
        more.onclick=()=>{
          const open=item.classList.toggle("showStory");
          more.setAttribute("aria-expanded",String(open));
          more.textContent=open?"收起简介":"展开简介";
        };
        item.append(more);
      }
    }).catch(()=>{}); // A missing optional synopsis must not prevent playback.
  }

  function workHeader(work,content){
    const hero=$("filmHero"),meta=$("filmWorkMeta"),v=work.target || work.best || work.cover;
    const target=playbackTarget(work);
    // Search can open an exact episode or cut. Show its own artwork and
    // progress, even if another file in the work was watched more recently.
    hero.querySelector(".workButtons")?.remove();
    hero.querySelector(".workProgress")?.remove();
    filmPosters.detach(hero);
    hero.querySelector(".filmArt")?.remove();
    hero.prepend(filmPosters.art(work.target || work.cover,work.title,true));
    $("filmWorkTitle").textContent=work.title;
    const kind=work.series?"剧集":"电影";
    meta.textContent=[kind,work.tag!==kind && work.tag,work.series?.folder!==work.title && work.series?.folder]
      .filter(Boolean).join(" · ");
    const controls=element("div","","workButtons");
    if(work.best){
      const next=!work.target && target!==v;
      const label=target.series?seasonLabel(seasonOf(target))+" 第 "+target.series.episode+" 集":
        target.versionGroup?videoVersions.label(target):"";
      const verb=finishedVideo(target)?"重新观看":target.progress.positionMs?"继续观看":next?"播放下一集":"播放";
      const play=button("",()=>openVideo(target,true,true),"primary");
      const actionText=element("span","");
      actionText.append(element("strong",verb));
      if(label)actionText.append(element("small",label));
      play.title=[verb,label].filter(Boolean).join(" · ");
      play.setAttribute("aria-label",play.title);
      play.append(room.icon("play"),actionText);
      controls.append(play);
      if(v.progress.revision){
        const mark=element("div","","workProgress");
        const time=clockTime(v.progress.positionMs)+" / "+clockTime(v.progress.durationMs);
        const caption=v.series?seasonLabel(seasonOf(v))+" 第 "+v.series.episode+" 集":
          work.versions?videoVersions.label(v):"";
        const state=finishedVideo(v) ? "已看完" : "已观看";
        const description=next ? caption+" · "+state : state;
        mark.append(element("span",description),element("span",time));
        const bar=element("progress","");
        bar.max=v.progress.durationMs;bar.value=v.progress.positionMs;
        bar.setAttribute("aria-hidden","true");
        mark.append(bar);
        hero.append(mark);
      }
    }else controls.append(element("span","文件暂缺","meta"));
    const favorite=work.series ? videoVersions.favoriteControl("剧集",work.series.favorite,"series",work.series.id) :
      work.versions ? videoVersions.favoriteControl("影片",work.favorite,"group",work.versions.id,work.versions.revision) :
      videoVersions.favoriteControl("影片",v.favorite,"video",v.id);
    favorite.className="workFavorite";
    favorite.title=favorite.textContent;
    favorite.setAttribute("aria-label",favorite.title);
    favorite.replaceChildren(room.icon("heart"),element("span",work.favorite?"已收藏":"收藏"));
    controls.append(favorite);
    // Older Android builds serve the offline page from their own APK.
    if(work.best && (!navigator.userAgent.includes("ReaderRSOfflinePDF/") || navigator.userAgent.includes("FamilyFilmPicker/1"))){
      const download=button("",()=>{
        location.assign("/offline/?"+new URLSearchParams({media:"video",film:target.id,family:work.key}));
      },"workDownload");
      download.title=work.series?"选集下载":work.versions?"选择版本下载":"下载影片";
      download.setAttribute("aria-label",download.title);
      download.append(room.icon("download"),element("span","下载"));
      controls.append(download);
    }
    hero.append(controls);
    if(!work.series)describeFilm(v,content);
  }

  function openWork(work, updating=false) {
    const dialog=$("filmWork"), content=$("filmWorkContent");
    const expanded=new Set([...content.querySelectorAll("details[open]")].map(node=>node.dataset.key));
    const scroll=updating ? content.scrollTop : 0;
    dialog.classList.toggle("hasEpisodes",!!work.series);
    dialog.classList.toggle("hasCuts",!!work.versions);
    dialog.classList.toggle("searchWork",!!searchDetail);
    selected=work.key;
    const edit=$("editPoster");
    edit.hidden=!!searchDetail || !user.admin || !work.best;
    edit.onclick=edit.hidden ? null : ()=>posterEditor.open(work);
    detailsRequest?.abort();
    content.replaceChildren();
    workHeader(work,content);
    if (work.series) {
      const matches=new Set(work.match);
      const limited=matches.size<work.rows.length;
      if(!updating)episodeState={list:limited || work.rows.length<=8};
      if(limited)content.append(element("p","已标出匹配的分集","meta"));
      const nav=element("div","","workSeasons"),tiles=element("div","","workEpisodes");
      content.append(nav,tiles);
      episodeBrowser(nav,tiles,seasonsOf(work.rows),{
        current:work.best,initial:limited?work.match[0]:playbackTarget(work)||work.rows[0],state:episodeState,
        row:(v,variant)=>episodeRow(v,variant,limited && matches.has(v),expanded),
        play:v=>action(()=>openVideo(v,true,true))
      });
    } else if (work.versions) {
      content.append(videoVersions.card(work.rows,playbackTarget(work),!!searchDetail));
    } else {
      const v=work.rows[0], file=element("div","","workFile");
      const format={"video/x-matroska":"MKV","video/quicktime":"MOV"}[v.mime] || v.mime.slice(6).toUpperCase();
      file.append(element("span",format+" · "+(v.size/1048576).toFixed(1)+" MiB","meta"));
      if(!searchDetail){
        if(user.admin)file.append(button("整理版本",()=>videoVersions.edit(v)));
        file.append(button(user.admin?"编辑影片资料":"影片资料",()=>videoMetadata.open(v)));
      }
      content.append(file);
    }
    if (!dialog.open) dialog.showModal();
    content.scrollTop=scroll;
  }

  function closeWork() {
    posterEditor.close();
    $("editPoster").onclick=null;
    if ($("filmWork").open) $("filmWork").close();
    detailsRequest?.abort();
    detailsRequest=episodeState=selected=searchDetail=null;
    filmPosters.detach($("filmHero"));
    $("filmHero").querySelectorAll(".filmArt,.workButtons,.workProgress").forEach(n=>n.remove());
    for(const id of ["filmWorkContent","filmWorkTitle","filmWorkMeta"])$(id).replaceChildren();
  }

  function tile(work, duplicate) {
    const {title,cover,series,versions}=work;
    const best=work.target || work.best;
    const multi = series || versions;
    const entry=element("div","","book filmTile");
    const play=best && !multi;
    const verb=play ? (finishedVideo(best) ? "重新观看" : best.progress.revision ? "继续观看" : "打开视频") : (series ? "选集" : versions ? "选择版本" : "影片资料");
    const poster=button("",()=>play ? openVideo(best,false,true) : openWork(work),"primary filmPoster");
    const note=duplicate && series ? " · "+(series.folder || "视频根目录") : "";
    poster.setAttribute("aria-label",verb+"《"+title+"》"+note);
    poster.append(filmPosters.art(cover,title));
    if (work.favorite) poster.append(element("span","♥","filmHeart"));
    if (!best) poster.append(element("span","文件暂缺","filmMissing"));
    if (best?.progress.durationMs) {
      const meter=element("progress","");
      meter.max=best.progress.durationMs;
      meter.value=best.progress.positionMs;
      meter.setAttribute("aria-hidden","true"); poster.append(meter);
    }
    const detail=button("",()=>openWork(work),"filmDetail");
    detail.title="详情与收藏 · "+title;
    detail.setAttribute("aria-label",detail.title+note);
    detail.append(room.icon("dots"));
    const label=element("h2",title,"bookTitle");
    label.title=title;
    const desc=element("span",work.tag+note,"filmMeta");
    desc.title=desc.textContent;
    entry.append(poster,label,detail,desc);
    return entry;
  }

  function firstVisit(empty) {
    const intro=$("videoIntro"), add=$("addFilm");
    if (empty === !intro.hidden) return;
    intro.hidden=!empty;
    if (empty) {
      $("firstFilmActions").hidden=!user?.admin;
      $("firstFilmHint").textContent=user?.admin ?
        "上传设备里的视频，或扫描服务器上已有的影片。" :
        "管理员添加影片后，就可以在这里观看。";
      $("firstFilmScan").before(add);
    } else {
      $("filmOptions").before(add);
    }
  }

  function draw(catalog) {
    const list=$("videoList");
    const query=$("filmQuery").value.normalize("NFKC").toLocaleLowerCase().replace(/\s/g,"");
    const favorites=$("favoriteVideosOnly").checked;
    for (const tab of $("filmFilters").querySelectorAll("button"))
      tab.setAttribute("aria-pressed",String(!favorites && filter===tab.dataset.filter));
    $("watchRecent").classList.toggle("filtered",!!query || favorites || filter!=="all");
    const groups = new Map();
    for (const v of catalog) {
      const key=keyOf(v);
      if(!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(v);
    }
    const works=[],counts=new Map();
    for (const [key,rows] of groups) {
      const work=describe(key,rows,query);
      if (!work.match.length || (favorites ? !work.favorite : filter!=="all" && !!work.series !== (filter==="series"))) continue;
      counts.set(work.title,(counts.get(work.title)||0)+1);
      works.push(work);
    }
    const compare={
      added:(a,b)=>b.added-a.added,
      recent:(a,b)=>(b.best ? watchOrder(b.best):0)-(a.best ? watchOrder(a.best):0),
      title:(a,b)=>collator.compare(a.title,b.title),
      year:(a,b)=>b.year-a.year
    }[$("filmSort").value];
    if (compare) works.sort(compare);
    filmPosters.detach(list);
    list.replaceChildren(...works.map(w=>tile(w,counts.get(w.title)>1)));
    $("filmCount").textContent=works.length+" 部";
    const newLibrary=!catalog.length && !query && !favorites && filter==="all" && $("filmSearch").hidden;
    firstVisit(newLibrary);
    if (!works.length && !newLibrary) {
      const empty=element("div","","empty");
      empty.append(element("p",query ? "没有找到匹配的影片" : favorites ? "还没有收藏影片或剧集" :
        filter!=="all" ? "此分类暂无影片" : "片库里还没有影片"));
      empty.append(button("查看全部",()=>{choose("all");search(false);}));
      list.append(empty);
    }
    if (selected) {
      const work=works.find(w=>w.key===selected);
      if (work) openWork(work,true);
      else closeWork();
    }
    historyControls();
  }

  function resumeCard(item) {
    const replay=item.durationMs>0 && item.positionMs===item.durationMs;
    const verb=!item.available ? "文件暂缺" : replay ? "重新观看" : item.next ? "播放下一集" : "继续观看";
    const title=titleOf(item);
    const episode=item.series && seasonLabel(seasonOf(item))+" 第 "+item.series.episode+" 集";
    const caption=[episode,item.versionGroup ? videoVersions.label(item) : item.edition].filter(Boolean).join(" · ");
    const time=item.durationMs>0 ? clockTime(item.positionMs)+" / "+clockTime(item.durationMs) : "";
    const card=button("",()=>{
      $("watchHistory").close();
      // Playback fetches current progress for this file again, even after a
      // history selection or another device finishing it in the meantime.
      return openVideo(item,true,true);
    },"filmResume");
    card.disabled=!item.available;
    card.title=[title,caption].filter(Boolean).join(" · ");
    card.setAttribute("aria-label",[verb+"《"+title+"》",caption,time].filter(Boolean).join(" "));
    const info=element("span","","filmCaption");
    info.append(element("strong",title));
    if (caption) info.append(element("span",caption));
    const line=!item.available ? verb : replay ? "已看完 · 重新观看" : item.next ? verb : "已看 "+time;
    info.append(element("span",line,"filmTime"));
    const art=filmPosters.art(item,title,true);
    if (item.durationMs>0) {
      const meter=element("progress","");
      meter.max=item.durationMs;
      meter.value=item.positionMs;
      meter.setAttribute("aria-hidden","true");
      art.append(meter);
    }
    card.append(art,info);
    if (item.available) {
      const play=element("span","","filmPlay");
      play.append(room.icon("play"));
      card.append(play);
    }
    return card;
  }

  const wideFilms=matchMedia("(min-width:1240px)");
  function historyControls() {
    const cards=$("watchRecentCards"),toggle=$("filmShowAll");
    const max=wideFilms.matches ? 3 : 2;
    toggle.hidden=cards.childElementCount<=max;
    const expanded=toggle.getAttribute("aria-expanded")==="true";
    toggle.textContent=expanded ? "收起" : "展开 "+cards.childElementCount+" 部";
    for(const [i,card] of [...cards.children].entries())card.hidden=!expanded && i>=max;
  }

  function clearHistory(){
    $("watchHistory").close();
    for (const id of ["watchRecentCards","watchHistoryRows"]) {
      filmPosters.detach($(id));
      $(id).replaceChildren();
    }
    $("filmShowAll").setAttribute("aria-expanded","false");
    $("filmShowAll").hidden=$("openWatchHistory").hidden=true;
    $("watchMore").onclick=null;
    $("watchHistoryError").textContent="";
  }

  function history(data,before) {
    const items=data.items.filter(item=>item.mime);
    const log=$("watchHistoryRows");
    const first=log.childElementCount;
    for (const item of items) log.append(resumeCard(item));
    if (before) {
      if ($("watchHistory").open) log.children[first]?.focus();
      return;
    }
    // A legacy host only has per-file history. Never collapse those records.
    const picks=(data.videoWorks || items).map(resumeDesk.continueWork).filter(Boolean);
    const resume=picks.length>0 && !!data.videoWorks;
    $("watchHeading").textContent=resume ? "继续观看" : "最近观看";
    $("openWatchHistory").hidden=!log.childElementCount;
    $("watchRecentCards").replaceChildren(...(picks.length ? picks : items.slice(0,1)).map(resumeCard));
    historyControls();
  }

  function choose(type) {
    filter=type;
    $("favoriteVideosOnly").checked=false;
    drawVideos();
  }
  function search(show) {
    $("filmSearch").hidden=!show;
    $("findFilm").setAttribute("aria-expanded",String(show));
    if (show) $("filmQuery").focus();
    else {
      $("filmQuery").value="";
      $("findFilm").focus();
      drawVideos();
    }
  }
  function task() {
    const uploads=$("videoTasks").childElementCount;
    const transfer=$("pauseVideoUpload").hidden ? "" : $("videoTransferInfo").textContent;
    $("filmTask").hidden=!user?.admin || !$("videoAdmin").hidden || (!scanMessage && !uploads && !transfer);
    $("filmTask").textContent=scanMessage || transfer || uploads+" 项上传未完成";
    $("filmTask").onclick=()=>tools(scanMessage ? "filmScan" : "uploadFilms");
  }
  function scan(active,issues) {
    scanMessage=active ? "正在扫描 · 查看进度" : issues ? "扫描遇到问题 · 查看详情" : "";
    task();
  }
  function tools(id) {
    if (!user?.admin) id=null;
    $("videoAdmin").hidden=!id;
    $("addFilm").setAttribute("aria-expanded",String(id==="uploadFilms"));
    $("videoUploadTitle").textContent=id==="filmScan" ? "扫描与任务状态" : id==="videoRules" ? "影片管理" : "上传视频";
    for (const name of ["filmScan","videoRules","uploadFilms"]) $(name).hidden=name!==id;
    $("videoRules").open=id==="videoRules";
    if(id) $("closeFilmTools").focus({preventScroll:true});
    task();
  }
  function enter(admin) {
    for (const id of ["openFilmRules","openFilmScan","addFilm"]) $(id).hidden=!admin;
    if (!admin) tools(null);
    filmPosters.clear();
  }
  function remember() {
    returnY=$("videos").hidden ? 0 : window.scrollY;
  }
  function restore() {
    if ($("videos").hidden || !returnY) return;
    window.scrollTo(0,returnY);
    returnY=0;
  }
  function leave() {
    tools(null);
    firstVisit(false);
    closeWork();
    filmPosters.clear();
    $("videoList").replaceChildren();
    clearHistory();
  }
  function reset() {
    leave();
    filter="all";scanMessage="";returnY=0;
    $("filmSearch").hidden=true;
    $("findFilm").setAttribute("aria-expanded","false");
    $("filmSort").value="library";
    $("videoScanStatus").textContent="";
    $("filmCount").textContent="";
    $("filmTask").hidden=true;
  }
  function init() {
    $("addFilm").onclick=()=>tools($("videoAdmin").hidden || $("uploadFilms").hidden ? "uploadFilms" : null);
    $("firstFilmScan").onclick=()=>tools("filmScan");
    $("openFilmRules").onclick=()=>tools("videoRules");
    $("openFilmScan").onclick=()=>tools("filmScan");
    $("closeFilmTools").onclick=()=>{
      const upload=!$("uploadFilms").hidden;
      tools(null);
      const trigger=upload ? $("addFilm") : $("videoIntro").hidden ?
        $("filmOptions").querySelector("summary") : $("firstFilmScan");
      trigger.focus({preventScroll:true});
    };
    $("findFilm").onclick=()=>search($("filmSearch").hidden);
    $("clearFilmSearch").onclick=()=>search(false);
    $("filmQuery").oninput=drawVideos;
    $("filmQuery").onkeydown=e=>{if(e.key==="Escape")search(false);};
    $("filmSort").onchange=drawVideos;
    for (const tab of $("filmFilters").querySelectorAll("button")) tab.onclick=()=>choose(tab.dataset.filter);
    $("favoriteVideosOnly").onchange=()=>{filter="all";drawVideos();};
    $("closeFilmWork").onclick=closeWork;
    $("filmWork").onclose=()=>{if(!$("filmWork").open)closeWork();};
    wideFilms.addEventListener("change",historyControls);
    $("filmShowAll").onclick=()=>{
      const toggle=$("filmShowAll");
      toggle.setAttribute("aria-expanded",String(toggle.getAttribute("aria-expanded")!=="true"));
      historyControls();
    };
    $("openWatchHistory").append(room.icon("right"));
    $("openWatchHistory").onclick=()=>{
      $("watchHistory").showModal();
      $("watchHistory").scrollTop=0;
    };
    $("closeWatchHistory").onclick=()=>$("watchHistory").close();
    const changes=new MutationObserver(task);
    for (const id of ["videoTasks","videoTransferInfo"]) changes.observe($(id),{childList:true});
  }
  return {init,reset,leave,enter,remember,restore,scan,draw,history,clearHistory,closeWork,playFromHome,playHit,showHit,refreshHit};
})();
