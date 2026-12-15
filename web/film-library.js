"use strict";

// The gallery and history share thumbnail requests only while this panel is open.
function mediaThumbnails(urlFor,selector,onImage) {
  let session = new AbortController();
  const images = new Map();
  const pending = [];
  let active = 0;

  function pump() {
    while (pending.length && active < 3) {
      const {id, resolve, signal, targets, job} = pending.shift();
      if (signal.aborted || !targets.size) { resolve(null); continue; }
      active++;
      fetch(root + urlFor(encodeURIComponent(id)), {
        headers: {Authorization:"Bearer " + token}, signal, cache:"no-store"
      }).then(async reply => {
        if (reply.status !== 200 || !reply.headers.get("content-type")?.startsWith("image/")) return null;
        job.source=reply.headers.get("x-poster-source");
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
        const job={id,targets};
        job.image=new Promise(resolve=>pending.push({id,resolve,signal,targets,job}));
        images.set(id,job);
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
            if(record.source==="frame")img.className="autoStill";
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
  const covers=mediaThumbnails(id=>"/videos/"+id+"/poster",".filmArt:not(.resumeArt)");
  const banners=mediaThumbnails(id=>"/videos/"+id+"/poster?banner=true",".resumeArt",(box,img)=>{
    // A tall cover would lose its title when cropped to a wide banner.
    if(img && img.naturalWidth<img.naturalHeight){
      box.style.setProperty("--portrait",'url("'+img.src+'")');
      box.classList.add("portrait");
    }else{
      box.style.removeProperty("--portrait");
      box.classList.remove("portrait");
    }
  });
  // Use only the work identity to art-direct unillustrated titles. The
  // silhouette is local artwork, never a second fetch of the film.
  const scenes=[
    `<circle cx="99" cy="58" r="40" fill="var(--sun)"/>
     <path opacity=".5" d="M0 96V68h17V57h9v24h9V46h17v38h12V67h11v16h12v-8h18V59h18v19h24V55h13v52Z"/>
     <path d="M0 70h16v49h17V88h22v14h7V68h5V54h3V44h3V27h1v17h3v10h3v14h6v37h13V89h17v32h18V76h26v87H0Z"/>
     <path stroke="var(--sun)" stroke-width="4" stroke-dasharray="2 4 3 10 4 7 3 3" opacity=".75" d="M8 79v53m31-39v41m32-67v55m7-46v56m31-37v41m35-48v46m8-52v36"/>`,
    `<circle cx="56" cy="67" r="36" fill="var(--sun)"/><path d="M0 56q39 64 93 35t67-20v83H0Z" opacity=".4"/>
     <path d="M0 101q59-26 98 8t62-11v60H0Z"/><path d="M160 48q-49 25-51 84h51Z" opacity=".7"/>
     <path d="M73 106l5-21-3-12 3-6 6 1 3 13 7 4-1 2-10-2 7 23h-5l-5-13-4 11Z"/><circle cx="80" cy="63" r="4"/>`,
    `<circle cx="80" cy="70" r="47" fill="var(--sun)"/><circle cx="80" cy="70" r="39"/>
     <path d="M0 156l79-68h2l79 68Z"/><path stroke="var(--sun)" fill="none" d="M35 156l45-68 45 68M0 10l160 116M160 10L0 126" opacity=".68"/>
     <path stroke="var(--sun)" d="M0 137h160M16 123h128M30 113h100M44 105h72M55 99h50M64 95h32M71 92h18" opacity=".5"/>`,
    `<circle cx="113" cy="42" r="21" fill="var(--sun)"/>
     <path d="M0 73Q33 58 70 84T160 72v88H0Z" opacity=".5"/>
     <path d="M0 109Q33 87 90 102T160 65v95H0Z"/>
     <path d="M33 80h49l-9 7H41ZM52 37v41H33Zm4 4 21 36H56Z"/>
     <path d="M4 95h49m31-3h30m-76 6h47m20-16h30" stroke="var(--sun)" opacity=".7"/>`
  ];
  const workId=item=>item.versionGroup?.id || item.series?.id || item.id;
  function wall(item,title){
    const box=art(item,title);
    let seed=2166136261;
    for(const c of workId(item))seed=Math.imul(seed^c.charCodeAt(0),16777619)>>>0;
    box.dataset.palette=seed>>>29;
    box.dataset.length=title.length<=4?"short":title.length<=9?"medium":"long";
    const scene=document.createElementNS("http://www.w3.org/2000/svg","svg");
    scene.setAttribute("viewBox","0 0 160 154");
    scene.classList.add("posterScene");
    scene.innerHTML=scenes[(seed>>>16)%scenes.length];
    box.append(scene);
    return box;
  }
  function art(item, title, wide=false, manager=covers) {
    const box = element("span","","filmArt" + (wide ? " wideArt" : ""));
    box.setAttribute("aria-hidden","true");
    const identity = workId(item);
    const style = parseInt(identity.slice(0,7),16) % 6;
    box.dataset.style = String(style);
    if (!wide) box.append(element("span",title,"posterName"));
    if (item.available) { manager.observe(box,item.id); }
    return box;
  }
  function banner(item,title){
    const box=art(item,title,true,banners);
    box.classList.add("resumeArt");
    return box;
  }
  return {
    art,banner,wall,
    clear(){covers.clear();banners.clear();},
    detach(parent){covers.detach(parent);banners.detach(parent);}
  };
})();

const filmLibrary = (() => {
  let searchTerm = "", filter = "all", selected = null, scanMessage = "", returnY=0;
  const collator = new Intl.Collator("zh-CN",{numeric:true,sensitivity:"base"});
  const watchOrder = item => item.watchOrder ?? item.progress.updatedAt ?? 0;
  const keyOf = v => v.series ? "series/"+v.series.id : v.versionGroup ? "film/"+v.versionGroup.id : "file/"+v.id;
  const titleOf = v => v.series?.title || v.versionGroup?.title || v.title;
  // Count a season/episode number once, even when it has several encodings.
  // Use exactly the same file-status rules as the episode picker.
  function viewing(seasons,playable){
    if(!seasons){
      if(!playable.length)return {state:"missing"};
      // A member may be midway through a second cut of a completed film.
      const partial=playable.some(v=>v.progress.positionMs>0 && !finishedVideo(v));
      return {state:partial?"started":playable.some(finishedVideo)?"finished":"unseen"};
    }
    let total=0,finished=0,started=0;
    for(const files of seasons.values()){
      const episodes=new Map();
      for(const v of files){
        const number=v.series.episode;
        if(!episodes.has(number))episodes.set(number,[]);
        episodes.get(number).push(v);
      }
      for(const versions of episodes.values()){
        const status=episodeStatus(versions,null);
        total++;
        if(status==="finished")finished++;
        if(status==="started")started++;
      }
    }
    return {total,finished,state:!playable.length?"missing":finished===total?"finished":started || finished?"started":"unseen"};
  }
  const byVersion = group => [...group].sort((a,b)=>a.versionGroup.position-b.versionGroup.position);
  function matches(v, query) {
    return [v.title,v.year,v.genre,v.series?.title,v.versionGroup?.title,v.versionGroup?.label,
      v.edition,v.series?.seasonName,v.series?.fileTitle,v.series && "第 "+v.series.episode+" 集"]
      .some(value => value && String(value).normalize("NFKC").toLocaleLowerCase().replace(/\s/g,"").includes(query));
  }

  function describe(key, rows, query) {
    const first=rows[0], series=first.series, versions=first.versionGroup;
    const seasons=series && seasonsOf(rows);
    const ordered=series ? [...seasons.values()].flat() : versions ? byVersion(rows) : rows;
    const match = query ? ordered.filter(v=>matches(v,query)) : ordered;
    const playable = ordered.filter(v=>v.available);
    const best = playable.reduce((best,v)=>!best || watchOrder(v)>watchOrder(best) ? v : best,null);
    const favorite = !!series?.favorite || rows.some(v=>v.favorite);
    const viewingState=viewing(seasons,playable);
    const tag = series ? seasons.size+" 季 · "+viewingState.total+" 集" :
      versions ? rows.length+" 个版本" : [first.year,first.genre || "电影",first.edition].filter(Boolean).join(" · ");
    const target=query && match.length===1 && match[0].available ? match[0] : null;
    return {key,rows:ordered,match,best,target,series,versions,tag,favorite,viewingState,title:titleOf(first),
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

  let episodeState=null, detailsRequest;

  function fileInfo(v){
    const format={"video/x-matroska":"MKV","video/quicktime":"MOV"}[v.mime] || v.mime.slice(6).toUpperCase();
    const size=v.size>=1073741824 ? (v.size/1073741824).toFixed(2)+" GiB" : (v.size/1048576).toFixed(1)+" MiB";
    const facts=v.series || v.versionGroup ? [v.year,v.genre] : [];
    return [...facts,format,!searchDetail && size].filter(Boolean).join(" · ");
  }

  function describeFilm(video,body,signal,placeholder){
    const item=element("div","","filmStory");
    body.append(item);
    const account=token;
    api("/videos/"+video.id+"/metadata","GET",undefined,signal).then(data=>{
      if(signal.aborted || account!==token || !item.isConnected)return;
      const synopsis=data.synopsis?.trim() || data.detected?.synopsis?.trim();
      if(!synopsis){
        if(placeholder)placeholder.textContent="暂无简介";
        return;
      }
      placeholder?.remove();
      const text=element("p",synopsis);
      const more=element("button","展开简介");
      more.hidden=true;
      more.setAttribute("aria-expanded","false");
      more.onclick=()=>{
        const open=item.classList.toggle("showStory");
        more.setAttribute("aria-expanded",String(open));
        more.textContent=open?"收起简介":"展开简介";
      };
      item.append(text,more);
      // Clipping changes when the sheet moves between phone and desktop widths.
      const observer=new ResizeObserver(()=>{
        if(!item.isConnected)return observer.disconnect();
        if(!item.classList.contains("showStory"))more.hidden=text.scrollHeight<=text.clientHeight+1;
      });
      observer.observe(text);
      signal.addEventListener("abort",()=>observer.disconnect(),{once:true});
    }).catch(()=>{
      if(!signal.aborted && placeholder?.isConnected)placeholder.textContent="简介暂时不可用";
    });
  }

  function canRestart(v){
    return v.available && v.progress.positionMs>0 && !finishedVideo(v);
  }
  function restartButton(v,label){
    const control=button("从头播放",()=>openVideo(v,true,"fromStart"),"filmRestart");
    control.title="从头播放 · "+label;
    control.setAttribute("aria-label",control.title);
    control.prepend(room.icon("refresh"));
    return control;
  }
  function meter(v){
    const bar=element("progress","");
    bar.max=v.progress.durationMs;
    bar.value=v.progress.positionMs;
    bar.setAttribute("aria-hidden","true");
    return bar;
  }
  function timeOf(v){
    const {positionMs,durationMs}=v.progress;
    return clockTime(positionMs)+(durationMs?" / "+clockTime(durationMs):"");
  }

  // Keep browsing separate from opening a stream. Only fetch descriptions for
  // expanded files and discard their requests when the picker rebuilds.
  function fileMenu(v,label,expanded,signal){
    const menu=element("details","","episodeTools");
    menu.dataset.key="file/"+v.id;
    const toggle=element("summary","");
    toggle.setAttribute("aria-label",label+" 更多操作");
    toggle.append(room.icon("dots"));
    const panel=element("div","","fileDetails");
    const controls=element("div","","actions");
    if(canRestart(v))controls.append(restartButton(v,label));
    if(v.series)controls.append(videoVersions.favoriteControl("本集",v.favorite,"video",v.id));
    if(!searchDetail){
      if(user.admin && v.series)controls.append(button("整理版本",()=>videoVersions.edit(v)));
      controls.append(button(user.admin ? "编辑影片资料" : "影片资料",()=>videoMetadata.open(v)));
    }
    const otherTitle=!searchDetail && v.versionGroup && v.title!==label && v.title;
    panel.append(element("div",[otherTitle,fileInfo(v)].filter(Boolean).join(" · "),"meta"));
    menu.append(toggle,panel,controls);
    menu.ontoggle=()=>{
      if(!menu.isConnected || signal.aborted)return;
      if(!menu.open){expanded.delete(menu.dataset.key);return;}
      expanded.add(menu.dataset.key);
      if(!panel.querySelector(".filmStory"))describeFilm(v,panel,signal);
    };
    menu.open=expanded.has(menu.dataset.key);
    return menu;
  }

  function filePlay(v,title,tag){
    const line=button("",()=>openVideo(v,true,true),v.series?"filmEpisodePlay":"playCut");
    line.disabled=!v.available;
    const done=finishedVideo(v);
    const status=!v.available?"文件暂缺":done?"已看完":v.progress.positionMs?timeOf(v):"未看";
    line.setAttribute("aria-label",(v.available ? "播放" : "文件暂缺")+(v.series?" ":" · ")+title);
    line.title=title+" · "+status;
    line.setAttribute("aria-description",[tag,status].filter(Boolean).join(" · "));
    const caption=element("span","","fileCaption");
    caption.append(element("strong",title));
    const hint=element("small","");
    if(tag)hint.append(element("span",tag,"fileTag"));
    hint.append(element("span",status,"fileTime"),element("span","","fileAction"));
    caption.append(hint);
    if(canRestart(v) && v.progress.durationMs)caption.append(meter(v));
    line.append(room.icon(done?"check":"play"),caption);
    if(done)line.classList.add("episodeComplete");
    return line;
  }
  function episodeRow(v,variant,match,expanded,signal){
    const row=element("div","","filmEpisode");
    const number="第 "+v.series.episode+" 集";
    const name=variant ? v.series.fileTitle : v.title;
    const plain=!variant && name.replace(/[. _-]S\d+E\d+$/i,"")===v.series.title;
    const title=plain ? number : number+" · "+name;
    const tag=[match && "搜索匹配",v.favorite && "已收藏",v.edition].filter(Boolean).join(" · ");
    row.append(filePlay(v,title,tag),fileMenu(v,variant?title:number,expanded,signal));
    if(match)row.classList.add("filmMatch");
    return row;
  }

  function versionList(work,expanded,signal,bind){
    const box=element("div","","workVersions");
    const head=element("div","","cutHeading");
    head.append(element("h3","选择版本"));
    if(user.admin && !searchDetail)head.append(button("整理版本",()=>videoVersions.edit(work.rows[0])));
    box.append(head);
    for(const v of work.rows){
      const row=element("div","","versionRow");
      const name=videoVersions.label(v);
      const star=videoVersions.favoriteControl("此版本",v.favorite,"video",v.id);
      star.title=star.textContent+" · "+name;
      star.setAttribute("aria-label",star.title);
      star.replaceChildren(room.icon("heart"));
      row.append(filePlay(v,name,v.versionGroup.position===0?"默认":""),star,fileMenu(v,name,expanded,signal));
      bind(row,v);
      box.append(row);
    }
    return box;
  }

  // Only the interaction preference survives a close. A highlighted file is
  // not watch history and must never become the next resume point by itself.
  const pickKey=()=>"reader.film.chooseFirst."+user.id;
  let selection=null,summaryRequest;
  const wideDetails=matchMedia("(min-width:820px) and (min-height:650px)");
  function startSelection(work,updating){
    if(updating && selection?.key===work.key)return;
    let enabled=false;
    try{enabled=localStorage.getItem(pickKey())==="yes";}catch{}
    selection={key:work.key,id:null,enabled,expanded:null};
  }
  function fileLabel(video,work){
    if(video.series){
      const label=seasonLabel(seasonOf(video))+" 第 "+video.series.episode+" 集";
      const multiple=work.rows.some(v=>v.id!==video.id && seasonOf(v)===seasonOf(video) &&
        v.series.episode===video.series.episode);
      return multiple?label+" · "+(video.edition || video.series.fileTitle):label;
    }
    return video.versionGroup?videoVersions.label(video):"";
  }
  function describeSelection(work,content){
    const group=element("section","","workIntro");
    const heading=element("div","","introHeading");
    const summary=element("button","","introToggle");
    const title=element("span","");
    const info=element("div","","introBody");
    info.id="filmSelectionInfo";
    const kind=work.series?"本集":"版本";
    title.textContent=kind+"简介";
    summary.setAttribute("aria-controls",info.id);
    summary.append(title,room.icon("right"));
    const mode=element("button","先选后播","chooseFirst");
    mode.type="button";
    mode.setAttribute("role","switch");
    mode.title=work.series?"选中分集后，点上方播放按钮观看":"选中版本后，点上方播放按钮观看";
    const live=element("span","","visuallyHidden");
    live.setAttribute("role","status");
    heading.append(summary,mode);
    group.append(heading,info,live);
    content.append(group);
    const state=selection;
    const preferred=playbackTarget(work);
    let target=work.rows.find(v=>v.id===state.id) || preferred;
    function expand(value){
      state.expanded=value;
      value??=wideDetails.matches;
      if(value && !info.hasChildNodes())loadInfo();
      group.classList.toggle("showInfo",value);
      summary.setAttribute("aria-expanded",String(value));
    }
    summary.onclick=()=>expand(!group.classList.contains("showInfo"));
    wideDetails.addEventListener("change",()=>{
      if(state.expanded===null)expand(null);
    },{signal:detailsRequest.signal});
    function present(){
      summaryRequest?.abort();
      workHeader(target===preferred?work:{...work,target},content);
      const v=target || work.cover;
      const label=fileLabel(v,work);
      summary.title=label+" · "+kind+"简介";
      live.textContent=label+"，"+(v.progress.positionMs?timeOf(v):"未看");
      info.replaceChildren();
      expand(state.expanded);
    }
    function loadInfo(){
      summaryRequest=new AbortController();
      const v=target || work.cover;
      const name=element("strong",fileLabel(v,work));
      const facts=element("span",fileInfo(v),"meta");
      const notice=element("span","读取简介中…","introNotice");
      info.replaceChildren(name,facts,notice);
      describeFilm(v,info,summaryRequest.signal,notice);
    }
    function mark(control){
      const v=control.filmItem;
      const active=target?.id===v.id;
      const preview=state.enabled && v.available;
      const hint=control.originalLabel;
      control.setAttribute("aria-label",preview?"选择 "+hint.replace(/^播放[ ·]*/,""):hint);
      if(preview)control.setAttribute("aria-pressed",String(active));
      else control.removeAttribute("aria-pressed");
      // The banner already shows the exact position of the play target.
      // Other files keep their own timelines, including different cuts of
      // the same episode. A selection must not move the last-watched mark.
      control.classList.toggle("mainFile",active);
      const caption=control.querySelector(".fileAction");
      if(caption){
        caption.textContent=!active ? "" : preview ? "已选" : finishedVideo(v) ? "重看" :
          v.progress.positionMs ? "续播" : !work.target && work.best!==target ? "下一集" : "未看";
      }
      const cut=control.closest(".versionRow");
      if(cut){
        cut.classList.toggle("suggestedCut",active);
        if(active)cut.setAttribute("aria-current","true");
        else cut.removeAttribute("aria-current");
      }
    }
    function refresh(){
      mode.setAttribute("aria-checked",String(state.enabled));
      for(const n of content.querySelectorAll(".fileChoice"))mark(n);
    }
    function choose(v){
      if(state!==selection || !v.available)return;
      state.id=v.id;
      target=v;
      state.expanded??=true;
      present();
      refresh();
      content.scrollTop=0;
    }
    function bind(cell,v){
      const control=cell.matches("button")?cell:cell.querySelector(".playCut,.filmEpisodePlay");
      control.classList.add("fileChoice");
      control.filmItem=v;
      control.originalLabel=control.getAttribute("aria-label");
      const play=control.onclick;
      control.onclick=event=>state.enabled?choose(v):play.call(control,event);
      mark(control);
    }
    mode.onclick=()=>{
      state.enabled=!state.enabled;
      try{localStorage.setItem(pickKey(),state.enabled?"yes":"no");}catch{}
      if(!state.enabled && state.id){
        state.id=null;
        target=preferred;
        present();
      }
      expand(state.enabled?true:null);
      refresh();
      live.textContent=state.enabled?mode.title:"已恢复点击直接播放";
    };
    present();
    refresh();
    return bind;
  }

  // Keep season tabs and long-series search next to the results on phones.
  // Reuse the controls across rotations to retain filters and the selection.
  function seriesBar(content,nav,state,signal){
    const heading=content.querySelector(".introHeading");
    const summary=heading.querySelector(".introToggle");
    const mode=heading.querySelector(".chooseFirst");
    const bar=nav.querySelector(".episodeBar"),tabs=nav.querySelector(".seasonTabs");
    const options=element("button","","episodeOptions");
    const label=element("span","");
    nav.id="shortSeriesOptions";
    options.type="button";
    // Android WebView may skip a newly revealed toolbar inside the
    // scrolling result column after a search or a season switch. Mount
    // it next to the button that opened it, before the results instead.
    const parent=nav.parentNode;
    const tiles=nav.nextElementSibling;
    const find=nav.querySelector(".episodeFind");
    const search=find.querySelector("input");
    nav.setAttribute("role","group");
    nav.setAttribute("aria-label","分集筛选与播放");
    options.setAttribute("aria-label","选集选项");
    summary.setAttribute("aria-label","本集简介");
    options.append(room.icon("sliders"),label);
    heading.append(options);
    function update(){
      const open=!!state.options;
      const filter=nav.querySelector('.episodeStates [aria-pressed="true"]');
      const filtered=filter && filter.dataset.status!=="all";
      const picking=mode.getAttribute("aria-checked")==="true";
      options.setAttribute("aria-expanded",String(open));
      options.setAttribute("aria-description",[filtered && filter.getAttribute("aria-label"),
        picking?"先选后播":"点击直接播放",search.hidden && "切换列表或宫格"].filter(Boolean).join("，"));
      label.textContent=open ? "收起" : filtered ? filter.firstChild.textContent : picking ? "先选后播" : "选项";
      options.classList.toggle("inUse",!!filtered || picking);
      if(wideDetails.matches || open){
        if(wideDetails.matches){
          if(nav.parentNode!==parent)parent.insertBefore(nav,tiles);
        }else if(nav.previousElementSibling!==heading)heading.after(nav);
        options.setAttribute("aria-controls",nav.id);
      }else{
        options.removeAttribute("aria-controls");
        nav.remove();
      }
    }
    function arrange(){
      const narrow=!wideDetails.matches;
      const focus=document.activeElement;
      options.hidden=!narrow;
      heading.classList.toggle("shortSeries",narrow);
      summary.firstElementChild.textContent=narrow?"简介":"本集简介";
      if(narrow){
        heading.prepend(tabs);
        bar.prepend(mode);
        if(!search.hidden)parent.insertBefore(find,tiles);
      }else{
        bar.prepend(tabs);
        if(find.parentNode!==nav)bar.after(find);
        heading.insertBefore(mode,options);
      }
      update();
      if(focus===options && !narrow)summary.focus({preventScroll:true});
      else if(!nav.parentNode && nav.contains(focus))options.focus({preventScroll:true});
      else if(focus===mode || tabs.contains(focus) || find.contains(focus))focus.focus({preventScroll:true});
      requestAnimationFrame(()=>{
        if(!tabs.isConnected)return;
        const tab=tabs.querySelector('[aria-pressed="true"]');
        if(tab)tabs.scrollLeft=tab.offsetLeft-(tabs.clientWidth-tab.offsetWidth)/2;
      });
    }
    options.onclick=()=>{state.options=!state.options;update();};
    nav.addEventListener("click",update);
    search.addEventListener("input",update);
    tabs.addEventListener("click",update);
    wideDetails.addEventListener("change",arrange,{signal});
    arrange();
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
    hero.prepend(filmPosters.banner(target || work.cover,work.title));
    $("filmWorkTitle").textContent=work.title;
    const kind=work.series?"剧集":"电影";
    const watched=work.series && work.viewingState.finished;
    meta.textContent=[kind,work.tag!==kind && work.tag,watched && "看完 "+watched+" 集",
      work.series?.folder!==work.title && work.series?.folder]
      .filter(Boolean).join(" · ");
    const controls=element("div","","workButtons");
    if(work.best){
      const next=!work.target && target!==v;
      const label=fileLabel(target,work);
      const verb=finishedVideo(target)?"重新观看":target.progress.positionMs?"继续观看":next?"播放下一集":"播放";
      const play=button("",()=>openVideo(target,true,true),"primary");
      const actionText=element("span","");
      actionText.append(element("strong",verb));
      if(label)actionText.append(element("small",label));
      play.title=[verb,label].filter(Boolean).join(" · ");
      play.setAttribute("aria-label",play.title);
      play.append(room.icon("play"),actionText);
      controls.append(play);
      // A completed episode can lead to a partially watched next episode.
      // The meter always describes the file that the main button will open.
      if(target.progress.positionMs){
        const mark=element("div","","workProgress");
        const prefix=finishedVideo(target)?"已看完 · ":"";
        mark.append(element("span",prefix+timeOf(target)));
        if(canRestart(target))mark.append(restartButton(target,label || work.title));
        if(target.progress.durationMs)mark.append(meter(target));
        hero.append(mark);
      }else if(next){
        const last=seasonLabel(seasonOf(v))+" 第 "+v.series.episode+" 集";
        hero.append(element("div","已看完 "+last,"workProgress"));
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
    if(!work.series && !work.versions)describeFilm(v,content,detailsRequest.signal);
  }

  function openWork(work, updating=false) {
    const dialog=$("filmWork"), content=$("filmWorkContent");
    const expanded=new Set([...content.querySelectorAll("details[open]")].map(node=>node.dataset.key));
    if(updating && selection?.key===work.key && selection.id &&
        !work.rows.some(v=>v.available && v.id===selection.id)){
      closeWork();
      notice("所选文件已不可用，请重新选择。",true);
      return;
    }
    const scroll=updating ? content.scrollTop : 0;
    dialog.classList.toggle("hasEpisodes",!!work.series);
    dialog.classList.toggle("hasCuts",!!work.versions);
    dialog.classList.toggle("searchWork",!!searchDetail);
    selected=work.key;
    const edit=$("editPoster");
    edit.hidden=!!searchDetail || !user.admin || !work.best;
    edit.onclick=edit.hidden ? null : ()=>posterEditor.open(work);
    detailsRequest?.abort();
    detailsRequest=new AbortController();
    const {signal}=detailsRequest;
    summaryRequest?.abort();
    startSelection(work,updating);
    content.replaceChildren();
    const chooser=element("div","","workChooser");
    let bind;
    if(work.series || work.versions){
      bind=describeSelection(work,content);
      content.append(chooser);
    }else workHeader(work,content);
    if (work.series) {
      const matches=new Set(work.match);
      const limited=matches.size<work.rows.length;
      if(!updating)episodeState={list:limited || work.rows.length<=8};
      if(limited)chooser.append(element("p","已标出匹配的分集","meta"));
      const nav=element("div","","workSeasons"),tiles=element("div","","workEpisodes");
      chooser.append(nav,tiles);
      episodeBrowser(nav,tiles,seasonsOf(work.rows),{
        current:work.best,initial:limited?work.match[0]:playbackTarget(work)||work.rows[0],state:episodeState,signal,
        decorate:bind,
        row:(v,variant)=>episodeRow(v,variant,limited && matches.has(v),expanded,signal),
        play:v=>action(()=>openVideo(v,true,true))
      });
      seriesBar(content,nav,episodeState,signal);
    } else if (work.versions) {
      chooser.append(versionList(work,expanded,signal,bind));
    } else {
      const v=work.rows[0], file=element("div","","workFile");
      file.append(element("span",fileInfo(v),"meta"));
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
    summaryRequest?.abort();
    summaryRequest=selection=detailsRequest=episodeState=selected=searchDetail=null;
    filmPosters.detach($("filmHero"));
    $("filmHero").querySelectorAll(".filmArt,.workButtons,.workProgress").forEach(n=>n.remove());
    for(const id of ["filmWorkContent","filmWorkTitle","filmWorkMeta"])$(id).replaceChildren();
  }

  function tile(work, duplicate) {
    const {title,series,versions,viewingState}=work;
    const best=work.target || work.best;
    const multi = series || versions;
    const entry=element("div","","book filmTile");
    entry.dataset.state=viewingState.state;
    const play=best && !multi && !asList;
    const verb=play ? "打开视频" : series ? "选集" : versions ? "选择版本" : "影片资料";
    const frame=element("div","","posterFrame");
    const poster=button("",()=>play ? openVideo(best,false,true) : openWork(work),"primary filmPoster");
    const note=duplicate && series ? " · "+(series.folder || "视频根目录") : "";
    poster.setAttribute("aria-label",verb+"《"+title+"》"+note);
    poster.append(filmPosters.wall(work.target || work.cover,title));
    if (work.favorite) poster.append(element("span","♥","filmHeart"));
    if (!best) poster.append(element("span","文件暂缺","filmMissing"));
    frame.append(poster);

    // The large poster still opens the episode/cut chooser. The separate
    // play target never resumes a file outside a narrowed search.
    const exact=work.target || work.match.length===work.rows.length;
    const target=exact && playbackTarget(work);
    let point=best?"选择匹配项":"文件暂缺";
    if(target){
      const next=target!==best;
      const episode=series && (seasonLabel(seasonOf(target))+" 第 "+target.series.episode+" 集");
      const variant=versions && videoVersions.label(target);
      const action=finishedVideo(target)?"重新观看":target.progress.positionMs?"继续观看":next?"播放下一集":"播放";
      const done=finishedVideo(target);
      const time=target.progress.positionMs && !done ? clockTime(target.progress.positionMs) : "";
      const shortcut=button("",()=>openVideo(target,true,true),"filmQuickPlay");
      shortcut.append(room.icon("play"));
      shortcut.title=[action+"《"+title+"》"+note,episode || variant,time].filter(Boolean).join(" · ");
      shortcut.setAttribute("aria-label",shortcut.title);
      frame.append(shortcut);
      const where=episode ? episode.replace(/\s/g,"") : variant;
      const caption=where || (time && "看到 "+time);
      if(asList){
        const duration=target.progress.durationMs;
        const mark=done?"已看完":time?"已看 "+time+(duration?" / "+clockTime(duration):""):next?"下一集":"未看";
        point=[where,mark].filter(Boolean).join(" · ");
      }
      if(caption)poster.append(element("span",caption,"filmLocation"));
      if(time && target.progress.durationMs){
        const meter=element("progress","");
        meter.max=target.progress.durationMs;
        meter.value=target.progress.positionMs;
        meter.setAttribute("aria-hidden","true");poster.append(meter);
      }
      const status=next?"下一集":done?"已看完":time?"在看":"";
      if(status){
        const chip=element("span",status,"filmStage");
        if(done)chip.prepend(room.icon("check"));
        if(done)chip.classList.add("complete");
        poster.append(chip);
      }
    }
    const detail=button("",()=>openWork(work),"filmDetail");
    detail.title="详情与收藏 · "+title;
    detail.setAttribute("aria-label",detail.title+note);
    detail.append(room.icon("dots"));
    const label=element("h2",title,"bookTitle");
    label.title=title;
    const desc=element("span",work.tag+note,"filmMeta");
    if(series && viewingState.finished && !note)
      desc.textContent="看完 "+viewingState.finished+" / "+viewingState.total+" 集";
    desc.title=work.tag+note;
    entry.append(frame,label,detail,desc);
    if(asList)entry.append(element("span",point,"filmListPoint"));
    return entry;
  }

  // Bound the initial DOM on large libraries. Return from playback to the
  // same loaded range before restoring the scroll position.
  const batchSize=36;
  let windowSize=batchSize, listKey="";
  function showWorks(works,counts,key){
    const list=$("videoList"),more=$("filmMore");
    if(key!==listKey){windowSize=batchSize;listKey=key;}
    filmPosters.detach(list);
    list.replaceChildren();
    function append(){
      const from=list.childElementCount;
      list.append(...works.slice(from,windowSize).map(w=>tile(w,counts.get(w.title)>1)));
      const left=works.length-list.childElementCount;
      more.hidden=left<=0;
      more.textContent=left>0 ? "再显示 "+Math.min(batchSize,left)+" 部 · 还剩 "+left+" 部" : "";
      more.onclick=left>0 ? ()=>{
        const first=list.childElementCount;
        windowSize+=batchSize;
        append();
        list.children[first]?.querySelector(".filmPoster")?.focus({preventScroll:true});
        list.children[first]?.scrollIntoView({block:"nearest"});
      } : null;
    }
    append();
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
    const query=searchTerm.normalize("NFKC").toLocaleLowerCase().replace(/\s/g,"");
    const favorites=$("favoriteVideosOnly").checked;
    const state=$("filmState").value;
    for (const tab of $("filmFilters").querySelectorAll("button[data-filter]"))
      tab.setAttribute("aria-pressed",String(!favorites && filter===tab.dataset.filter));
    $("watchRecent").classList.toggle("filtered",!!query || favorites || filter!=="all" || state!=="all");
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
      if(state!=="all" && work.viewingState.state!==state)continue;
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
    showWorks(works,counts,JSON.stringify([query,favorites,filter,state,$("filmSort").value]));
    $("filmCount").textContent=works.length+" 部";
    const newLibrary=!catalog.length && !query && !favorites && filter==="all" && state==="all";
    firstVisit(newLibrary);
    if (!works.length && !newLibrary) {
      const empty=element("div","","empty");
      empty.append(element("p",state!=="all" ? "没有符合当前观看进度的影片" : query ? "没有找到匹配的影片" : favorites ? "还没有收藏影片或剧集" :
        filter!=="all" ? "此分类暂无影片" : "片库里还没有影片"));
      empty.append(button("查看全部",()=>{
        searchTerm="";
        $("filmState").value="all";
        choose("all");
        familySearch.mediaChanged();
      }));
      list.append(empty);
    }
    if (selected) {
      const work=works.find(w=>w.key===selected);
      if (work) openWork(work,true);
      else closeWork();
    }
    historyControls();
  }

  function resumeCard(item,featured=false) {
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
    if(featured){
      const label=element("span",[item.series?"剧集":"电影",caption].filter(Boolean).join(" · "),"filmKind");
      info.prepend(label);
    }else if (caption) info.append(element("span",caption));
    const line=!item.available ? verb : replay ? "已看完 · 重新观看" : item.next ? verb : "已看 "+time;
    const position=item.next ? "上一集已看完" : replay ? "已看完" : time;
    const at=element("span",featured && item.available ? position : line,"filmTime");
    info.append(at);
    const art=featured ? filmPosters.banner(item,title) : filmPosters.art(item,title,true);
    if (item.durationMs>0) {
      const meter=element("progress","");
      meter.max=item.durationMs;
      meter.value=item.positionMs;
      meter.setAttribute("aria-hidden","true");
      if(featured)at.prepend(meter);
      else art.append(meter);
    }
    card.append(art,info);
    if (item.available) {
      const play=element("span","","filmPlay");
      play.append(room.icon("play"));
      if(featured)play.append(element("span",verb));
      card.append(play);
    }
    return card;
  }

  function resumePanel(item){
    const panel=element("div","","filmPanel");
    const card=resumeCard(item,true);
    const label=item.series?"选集":item.versionGroup?"版本":"详情";
    const inspect=button("",()=>{
      // The catalog may have been refreshed or regrouped since history loaded.
      const row=videoCatalog.find(v=>v.id===item.id);
      if(!row || keyOf(row)!==keyOf(item))throw Error("影片已移走或重新分组，请刷新片库。");
      const key=keyOf(row);
      openWork(describe(key,videoCatalog.filter(v=>keyOf(v)===key),""));
    },"inspectFilm");
    inspect.setAttribute("aria-label",label+" · "+titleOf(item));
    inspect.append(element("span",label),room.icon("right"));
    panel.append(card,inspect);
    return panel;
  }

  // Scroll only the film strip. A change of preview never opens a player.
  let currentFilm=0;
  function indicate(index){
    const cards=$("watchRecentCards");
    currentFilm=index;
    const all=cards.classList.contains("allFilms");
    for(const [i,panel] of [...cards.children].entries()){
      for(const control of panel.children)control.tabIndex=all || i===index ? 0 : -1;
    }
    const number=$("filmNumber");
    number.textContent=(index+1)+" / "+cards.childElementCount;
    number.setAttribute("aria-label",number.textContent+"，"+cards.children[index].firstElementChild.title);
  }
  function turnFilm(step){
    const cards=$("watchRecentCards"),n=cards.childElementCount;
    if(n<2 || $("filmTurn").hidden)return;
    const index=(currentFilm+step+n)%n;
    const panel=cards.children[index];
    const focus=cards.contains(document.activeElement);
    const details=document.activeElement?.classList.contains("inspectFilm");
    indicate(index);
    cards.scrollLeft=panel.offsetLeft;
    if(focus)panel.querySelector(details || panel.firstElementChild.disabled ? ".inspectFilm" : ".filmResume")
      .focus({preventScroll:true});
  }
  function historyControls(){
    const cards=$("watchRecentCards"),toggle=$("filmShowAll");
    const expanded=toggle.getAttribute("aria-expanded")==="true";
    toggle.hidden=cards.childElementCount<2;
    $("filmTurn").hidden=toggle.hidden || expanded;
    toggle.textContent=expanded ? "收起" : "展开";
    toggle.setAttribute("aria-label",expanded?"收起续播列表":"展开全部 "+cards.childElementCount+" 部");
    cards.classList.toggle("allFilms",expanded);
    if(!cards.childElementCount)return;
    indicate(currentFilm);
    if(!expanded && cards.clientWidth)cards.scrollLeft=cards.children[currentFilm].offsetLeft;
  }

  function clearHistory(){
    $("watchHistory").close();
    for (const id of ["watchRecentCards","watchHistoryRows"]) {
      filmPosters.detach($(id));
      $(id).replaceChildren();
    }
    $("filmShowAll").setAttribute("aria-expanded","false");
    $("filmTurn").hidden=true;
    $("filmNumber").replaceChildren();
    $("filmNumber").removeAttribute("aria-label");
    $("watchRecentCards").classList.remove("allFilms");
    currentFilm=0;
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
    const cards=$("watchRecentCards");
    filmPosters.detach(cards);
    cards.replaceChildren(...(picks.length ? picks : items.slice(0,1)).map(resumePanel));
    currentFilm=0;
    cards.scrollLeft=0;
    historyControls();
  }

  function choose(type) {
    filter=type;
    $("favoriteVideosOnly").checked=false;
    drawVideos();
  }
  function search(term) {
    searchTerm=term;
    if(!$("videos").hidden)drawVideos();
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
  let asList=false;
  function setLayout(enabled) {
    asList=enabled;
    const toggle=$("filmLayout");
    toggle.title=enabled?"切换到海报墙":"切换到列表";
    toggle.setAttribute("aria-label",toggle.title);
    toggle.replaceChildren(room.icon(enabled?"grid":"list"),element("span",enabled?"海报":"列表"));
    $("videoList").classList.toggle("filmList",enabled);
  }
  function enter(admin) {
    try { setLayout(localStorage.getItem("reader.filmLayout."+user.id)==="list"); }
    catch { setLayout(false); }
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
    $("filmMore").onclick=null;
    $("filmMore").hidden=true;
    clearHistory();
  }
  function reset() {
    leave();
    filter="all";scanMessage="";returnY=0;
    searchTerm="";
    $("favoriteVideosOnly").checked=false;
    $("filmSort").value="library";
    $("filmState").value="all";
    setLayout(false);
    listKey="";windowSize=batchSize;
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
    $("filmLayout").onclick=()=>{
      setLayout(!asList);
      try { localStorage.setItem("reader.filmLayout."+user.id,asList?"list":"wall"); } catch {}
      drawVideos();
    };
    $("filmState").onchange=$("filmSort").onchange=drawVideos;
    for (const tab of $("filmFilters").querySelectorAll("button[data-filter]")) tab.onclick=()=>choose(tab.dataset.filter);
    $("favoriteVideosOnly").onchange=()=>{filter="all";drawVideos();};
    $("closeFilmWork").onclick=closeWork;
    $("filmWork").onclose=()=>{if(!$("filmWork").open)closeWork();};
    const cards=$("watchRecentCards");
    $("previousFilm").onclick=()=>turnFilm(-1);
    $("nextFilm").onclick=()=>turnFilm(1);
    cards.addEventListener("scroll",()=>{
      if(!cards.clientWidth || cards.classList.contains("allFilms"))return;
      if(cards.childElementCount<2)return;
      const index=Math.round(cards.scrollLeft/cards.children[1].offsetLeft);
      if(index!==currentFilm && cards.children[index])indicate(index);
    },{passive:true});
    $("watchRecent").addEventListener("keydown",e=>{
      if(e.altKey || e.ctrlKey || e.metaKey || $("filmTurn").hidden ||
         !["ArrowRight","ArrowLeft"].includes(e.key) || $("watchHistory").open)return;
      e.preventDefault();
      turnFilm(e.key==="ArrowRight"?1:-1);
    });
    $("filmShowAll").onclick=()=>{
      const toggle=$("filmShowAll");
      toggle.setAttribute("aria-expanded",String(toggle.getAttribute("aria-expanded")!=="true"));
      historyControls();
    };
    $("openWatchHistory").prepend(room.icon("history"));
    $("openWatchHistory").onclick=()=>{
      $("watchHistory").showModal();
      $("watchHistory").scrollTop=0;
    };
    $("closeWatchHistory").onclick=()=>$("watchHistory").close();
    const changes=new MutationObserver(task);
    for (const id of ["videoTasks","videoTransferInfo"]) changes.observe($(id),{childList:true});
  }
  return {init,reset,leave,enter,remember,restore,search,term:()=>searchTerm,scan,draw,history,clearHistory,closeWork,playFromHome,playHit,showHit,refreshHit};
})();
