"use strict";

// The home page and the full media browsers have different lifetimes.
// Share thumbnail requests between visible home rows, never between accounts.
const homeShelf = (() => {
  // Reuse the authenticated blob for the soft backdrop. Drop it with the
  // foreground on scroll, track change or sign-out.
  function backdrop(node,img) {
    if (!img) {
      node.style.removeProperty("--cover-image");
      node.closest(".mediaResume")?.style.removeProperty("--album-art");
      delete node.dataset.framed;
    } else if (node.closest(".spotlight") && (node.classList.contains("homeAlbum") || img.naturalHeight>img.naturalWidth)) {
      const cover='url("'+img.src+'")';
      node.style.setProperty("--cover-image",cover);
      if(node.classList.contains("homeAlbum"))node.closest(".mediaResume").style.setProperty("--album-art",cover);
      node.dataset.framed="";
    }
  }
  const posters = mediaThumbnails(id=>"/videos/"+id+"/poster",".homePoster",backdrop);
  const albums = mediaThumbnails(id=>"/audio-covers/"+id,".homeAlbum",backdrop);
  const labels = {library:"书籍",videos:"影视",music:"音乐",audioBooks:"有声书"};
  const host = document.getElementById("arrivals");
  let active="library", preferred=null, page=0, columns=0, sections={}, request, unavailable=false;
  let releases=[],catalog,latest=[],includeShelved=false;

  function artwork(node,kind,id) {
    const film=kind==="videos";
    node.classList.add(film?"homePoster":"homeAlbum");
    node.setAttribute("aria-hidden","true");
    node.dataset.tone=parseInt(id.slice(0,4),16)%5;
    (film?posters:albums).observe(node,id);
  }

  function discardCards() {
    for(const release of releases) release?.();
    releases=[];
    posters.detach(host);
    albums.detach(host);
    host.replaceChildren();
  }

  function clear(signOut=false) {
    resumeDesk.reset();
    if(signOut){preferred=null;includeShelved=false;homeLayout.reset();}
    request?.abort();
    request=null;
    discardCards();
    posters.clear();
    albums.clear();
    sections={};
    catalog=null;
    latest=[];
    unavailable=false;
    host.hidden=true;
    active="library";
    page=0;
  }

  function prepareBooks(list) {
    catalog=list;
    // Rank a series by its newest file. Reopening a book and adding it to
    // the personal shelf must not change the shared arrival order.
    const works=comicSeries.works(list,"");
    const names=new Map();
    for(const w of works) {
      names.set(w.title,(names.get(w.title)||0)+1);
    }
    for(const w of works) w.duplicate=w.group && names.get(w.title)>1;
    latest=works.sort((a,b)=>b.order-a.order).slice(0,12);
  }

  function books(list,selected) {
    if(catalog!==list) prepareBooks(list);
    const only=latest.length===1 ? latest[0] : null;
    // A first visit to a single series can start at the first numbered
    // issue, without inventing a reading position or adding it to the shelf.
    const first=only?.group && only.recent.number!=null &&
      !list.some(b=>b.onShelf || b.page!=null || b.shelf?.mark==="finished") ? only : null;
    const recent=room.recent(list,selected,first,!!only);
    resumeDesk.reading(list);
    const onShelf=only && (only.group ? only.subset.some(c=>c.book.onShelf) : only.book.onShelf);
    sections.library=only && (recent || onShelf) ? [] : latest;
    draw();
    return recent;
  }

  async function load() {
    request?.abort();
    const job=request=new AbortController(), account=token;
    try {
      const data=await api("/home/arrivals","GET",undefined,job.signal);
      if(job.signal.aborted || account!==token || collection!=="shelf")return;
      Object.assign(sections,{videos:data.videos,music:data.music,audioBooks:data.audioBooks});
      unavailable=false;
    } catch(e) {
      if(job.signal.aborted || account!==token || e.status===404)return;
      unavailable=true;
    } finally {
      if(request===job)request=null;
    }
    draw();
  }

  function entry(item) {
    const kind=active, book=kind==="library", film=kind==="videos", music=kind==="music";
    const card=element("div","","arrival");
    const title=item.title;
    let note;
    if(book) {
      const open=button(title,()=>bookGallery.details(item),"arrivalName");
      releases.push(bookCovers.mount(card,item.cover,title,open,item.group?.previewPdf));
      card.append(open);
      const b=item.book;
      note=item.group ? (item.group.summary?.count ?? item.group.chapters.filter(c=>c.number!==null).length)+" 话" :
        b.metadata?.author || (item.kind==="comic"?"漫画":b.format.toUpperCase())+" · "+b.pages+" 页";
      if(item.duplicate)note=item.group.folder;
    } else {
      const play=()=>film ? filmLibrary.playFromHome(item) : listening.openHome({id:item.id,music});
      const cover=button("",play,"arrivalPlay");
      cover.setAttribute("aria-label","播放《"+title+"》");
      const picture=element("span","","arrivalArt");
      artwork(picture,kind,item.id);
      picture.append(room.icon(film?"film":music?"music":"headset"),element("strong",title));
      cover.append(picture,room.icon("play"));
      card.append(cover,button(title,play,"arrivalName"));
      if(!film)note=item.count+(music?" 首歌":" 章");
      else if(item.series)note=item.seasons?item.seasons+" 季 · "+item.episodes+" 集":"剧集 · "+item.count+" 个文件";
      else note=item.group ? item.count+" 个版本" : "电影";
    }
    card.title=title+" · "+note;
    card.append(element("span",note,"arrivalNote"));
    return card;
  }

  function capacity() {
    const width=host.clientWidth;
    return width>=1060?7:width>=870?6:width>=710?5:width>=485?4:width>=310?3:2;
  }
  function draw(focus) {
    discardCards();
    const kinds=Object.keys(labels).filter(k=>sections[k]?.length);
    host.hidden=!kinds.length && !unavailable;
    if(host.hidden || $("home").hidden)return;
    // Keep keyboard order consistent with the visible shelves.
    const hasShelf=library.some(b=>b.onShelf);
    const anchor=!hasShelf && kinds.length && (!library.length || !$("lastReading").hidden)
      ? $("home") : $("shelfFoot");
    if(host.previousElementSibling!==anchor)anchor.after(host);
    columns=capacity();
    if(kinds.length) {
      // When every recent title is already on the shelf above, open a
      // different category first. An explicit tab choice always wins.
      const covered=sections.library?.length && sections.library.every(w=>
        w.group ? w.subset.some(c=>c.book.onShelf) : w.book.onShelf);
      const next=kinds.includes(preferred) ? preferred :
        (covered && kinds.find(k=>k!=="library")) || kinds[0];
      if(active!==next){active=next;page=0;}
      const head=element("div","","arrivalsHead");
      head.append(element("h2","最近入库"));
      const tabs=element("div","","arrivalKinds");
      tabs.setAttribute("role","group");
      tabs.setAttribute("aria-label","入库分类");
      if(kinds.length>1)for(const key of kinds) {
        const tab=button(labels[key],()=>{
          preferred=active=key;
          page=0;
          draw(key);
        });
        tab.dataset.kind=key;
        tab.setAttribute("aria-pressed",String(active===key));
        tabs.append(tab);
      }
      const allRows=sections[active];
      // A cover by itself is not a new chapter. A partially shelved series
      // stays discoverable as long as any numbered issue is still missing.
      const fresh=active!=="library" ? allRows : allRows.filter(w=>{
        if(!w.group)return !w.book.onShelf;
        return w.subset.some(c=>c.number!=null && !c.book.onShelf);
      });
      const duplicates=allRows.length-fresh.length;
      // If other tabs exist and this one is entirely shelved, the reader
      // explicitly switched back to Books. Show those books immediately.
      const canFold=duplicates>0 && (fresh.length>0 || kinds.length===1);
      const rows=canFold && !includeShelved ? fresh : allRows;
      const pages=Math.max(1,Math.ceil(rows.length/columns));
      page=Math.min(page,pages-1);
      let fold;
      if(canFold){
        const label=!fresh.length ? (includeShelved?"收起":"共 "+duplicates+" 部，均已入架") :
          includeShelved?"隐藏已入架的 "+duplicates+" 部":"显示已入架的 "+duplicates+" 部";
        fold=button(label,()=>{
          includeShelved=!includeShelved;
          page=0;
          draw("shelved");
        },"arrivalFold");
        fold.dataset.kind="shelved";
        fold.setAttribute(fresh.length?"aria-pressed":"aria-expanded",String(includeShelved));
        fold.append(room.icon(includeShelved?"up":"down"));
      }
      const tools=element("div","","arrivalsNav");
      const turn=step=>{
        page=(page+step+pages)%pages;
        draw("flip");
      };
      if(pages>1) {
        const flip=button("换一组",()=>turn(1));
        flip.prepend(room.icon("refresh"));
        flip.dataset.kind="flip";
        tools.append(flip);
      }
      // Navigation delegates to the same handler as the side and bottom bars.
      const all=element("button","全部"+labels[active]);
      all.onclick=()=>document.querySelector('#navigation [data-view="'+active+'"]').click();
      all.append(room.icon("right"));
      tools.append(all);
      head.append(tabs,tools);
      const rail=element("div","","arrivalRail");
      rail.style.setProperty("--columns",columns);
      rail.dataset.kind=active;
      rail.setAttribute("aria-live","polite");
      if(pages>1){
        rail.classList.add("canSwipe");
        rail.setAttribute("role","group");
        rail.setAttribute("aria-label",labels[active]+"，第 "+(page+1)+" 组，共 "+pages+" 组");
        room.swipe(rail,turn);
      }
      for(const item of rows.slice(page*columns,(page+1)*columns))rail.append(entry(item));
      // Keep the disclosure in the same position on expansion, including
      // for keyboard users who have not visited the first cover yet.
      if(fold && !fresh.length){
        head.replaceChildren(head.firstElementChild,fold);
        if(rows.length)head.append(tools);
      }
      host.append(head);
      if(rows.length)host.append(rail);
      if(fold && fresh.length)host.append(fold);
      if(focus)host.querySelector('button[data-kind="'+focus+'"]')?.focus({preventScroll:true});
    }
    if(unavailable)host.append(button("影音入库记录未载入，点此重试",load,"quiet"));
  }

  new ResizeObserver(()=>{
    if(host.clientWidth && columns!==capacity()) {
      const index=columns*page;
      page=Math.floor(index/capacity());
      draw();
    }
  }).observe(host);
  return {clear,books,load,artwork,backdrop,detach:parent=>{posters.detach(parent);albums.detach(parent);}};
})();

// Recent work belongs to the signed-in household member. Keep the compact
// controls and the full list on the same set of playable records.
const resumeDesk = (() => {
  const dialog=document.getElementById("recentActivity");
  const kinds={all:"全部",books:"阅读",videos:"影视",music:"音乐",headset:"有声书"};
  let books=[],media=[],releases=[],earlier=false,placed=false,readCount=0;
  const playedAt=item=>item.updatedAtMs ?? (item.updatedAt || 0)*1000;
  const byTime=(a,b)=>b.at-a.at;

  let chapters={};
  function chapterTitle(book){
    const label=chapters[book.id];
    return label && label.revision===book.progressRevision ? label.title : "";
  }
  function showChapter(){
    for(const line of $("home").querySelectorAll(".currentChapter")){
      const title=chapterTitle(line.book);
      line.textContent=line.title=title;
      line.hidden=!title;
    }
  }
  function reading(list) {
    showChapter();
    books=list.filter(b=>b.page!=null && b.shelf?.mark!=="finished")
      .map(book=>({kind:"books",at:book.shelf?.lastReadAt||0,book}))
      .sort(byTime);
    readCount=books.length;
    // Count works before applying the limit. One long series shouldn't push
    // an older novel out of the reading history.
    books=homeLayout.rememberBooks(books).slice(0,24);
    layout();
  }
  function timeline(videos,audio) {
    // Watch sequence is authoritative within videos. A clock correction must
    // not reorder two episodes when interleaving the audio timestamps.
    let ceiling=Infinity;
    const films=videos.map(item=>{
      ceiling=Math.min(ceiling,playedAt(item));
      return {kind:"videos",at:ceiling,item};
    });
    return films.concat(audio.map(item=>({
      kind:item.music?"music":"headset",at:playedAt(item),item
    }))).sort(byTime);
  }

  function continueWork(item){
    if(!item.following)return item;
    const episodes=[...seasonsOf([item,...item.following]).values()].flat();
    const next=followingEpisode(episodes,item);
    if(!next)return null;
    const fresh=!next.positionMs || next.positionMs===next.durationMs;
    return {...next,updatedAt:item.updatedAt,updatedAtMs:item.updatedAtMs,next:fresh,
      positionMs:fresh?0:next.positionMs,durationMs:fresh?0:next.durationMs};
  }

  function feature(entry,lead,withReading){
    const {kind,item}=entry;
    // Move the actual player shortcut, including its current artwork and live
    // queue position. Switching focus must not create a new playback session.
    const play=entry.card ||= mediaCard(item,kind);
    play.classList.toggle("resumeLine",!lead);
    play.dataset.shortKind=kind==="videos" ? (item.series?"剧集":"电影") : kind==="music"?"音乐":"有声书";
    play.querySelector(".resumeAction")?.remove();
    if(!lead && kind!=="videos")return play;
    if(item.next)play.querySelector(".mediaTime").textContent=!lead && withReading?"下一集":"上一集已看完";
    const box=element("div","",lead?"spotlight":"resumeVideoRow");
    box.append(play);
    if(lead){
      if(kind!=="videos")box.classList.add("audioLead");
      const live=play.classList.contains("inPlayer");
      const action=element("span",live?"打开播放器":item.next?"播放下一集":kind==="videos"?"继续观看":"继续收听","resumeAction");
      action.prepend(room.icon(live?"expand":"play"));
      play.append(action);
    }
    if(kind==="videos"){
      const family=item.series?"series/"+item.series.id:item.versionGroup?"film/"+item.versionGroup.id:null;
      const label=item.series?"选集":item.versionGroup?"版本":"详情";
      const details=button(label,()=>filmLibrary.showHit({
        id:item.id,home:true,watch:{family,whole:true}
      }),"resumeChoice");
      details.prepend(room.icon(item.series?"grid":item.versionGroup?"list":"dots"));
      details.setAttribute("aria-label",label+" · "+play.querySelector("strong").textContent);
      details.setAttribute("aria-haspopup","dialog");
      box.append(details);
    }
    return box;
  }

  function playback(data) {
    chapters=data.chapters||{};
    showChapter();
    media=timeline(data.videos,data.audio);
    const films=(data.videoWorks || data.videos).map(continueWork).filter(Boolean);
    available=homeLayout.arrange(timeline(films,data.audio));
    return highlights();
  }

  // A temporary choice on this visit does not change history, pins or the
  // member's saved order. Only offer categories that still have visible works.
  let available=[],preferred=null,active=null,strip=null;
  function highlights(){
    const readingVisible=!$("lastReading").hidden;
    const chosen=available.find(e=>e.kind===preferred);
    if(!chosen && !(preferred==="books" && readingVisible))preferred=null;
    const ordered=chosen?[chosen,...available.filter(e=>e!==chosen)]:available;
    const picks=[],kindsSeen=new Set(),worksSeen=new Set();
    // Offer each active media type a slot before filling unused slots.
    for(const primary of [true,false])for(const entry of ordered){
      if(picks.length===3)break;
      const {kind,item}=entry;
      if(primary && kindsSeen.has(kind) && !homeLayout.hasPin(entry))continue;
      const key=item.series?"series/"+item.series.id:item.versionGroup?"film/"+item.versionGroup.id:kind+"/"+item.id;
      if(worksSeen.has(key))continue;
      kindsSeen.add(kind);
      worksSeen.add(key);
      picks.push(entry);
    }
    earlier=media.some(e=>!picks.some(p=>p.kind===e.kind && p.item.id===e.item.id));
    // An unopened comic is a suggestion, never more recent than actual playback.
    // Use the most recent saved book, not a temporary carousel selection.
    const firstBook=homeLayout.lead();
    const featured=preferred ? preferred!=="books" :
      !readingVisible || !firstBook || (available.length && homeLayout.compare(available[0],firstBook)<0);
    active=featured?picks[0]?.kind:"books";
    const shared=featured && readingVisible;
    $("watchShelfCards").classList.toggle("mixed",shared && !!picks.length);
    $("watchShelfCards").classList.toggle("screening",featured && !!picks.length);
    // Keep the season / version picker available even when a book or
    // audio recording is ahead of the film in this member's layout.
    picks.sort(homeLayout.compare);
    if(chosen){
      picks.splice(picks.indexOf(chosen),1);
      picks.unshift(chosen);
    }
    // A previously shown fourth work may have lost its thumbnail observer.
    // Rebuild its shortcut if it comes back into the three visible slots.
    for(const entry of available)if(entry.card && !picks.includes(entry))delete entry.card;
    return picks.map((e,i)=>feature(e,featured && i===0,readingVisible));
  }

  function choose(kind){
    if(kind===active || !placed || busy || strip.hidden || dialog.open)return;
    const cards=$("watchShelfCards");
    preferred=kind;
    const next=highlights();
    // Detach only artwork that isn't being moved into another slot.
    for(const card of next)card.remove();
    homeShelf.detach(cards);
    cards.replaceChildren(...next);
    for(const art of cards.querySelectorAll(".mediaArt")){
      homeShelf.backdrop(art,art.querySelector("img"));
    }
    layout();
    nowPlaying.updateHome();
  }
  function options(){
    return [...strip.querySelectorAll("[data-resume]:not([hidden])")];
  }
  function cycle(step,keyboard=false){
    if(!strip || strip.hidden || !placed)return;
    const choices=options();
    const index=choices.findIndex(b=>b.dataset.resume===active);
    if(index<0)return;
    const next=choices[(index+step+choices.length)%choices.length];
    choose(next.dataset.resume);
    const summary=strip.querySelector(".resumePicker summary");
    if(summary)summary.parentElement.open=false;
    if(keyboard)(summary || next).focus({preventScroll:true});
  }

  // Keep the same resume controls and authenticated artwork when changing
  // density. A phone in landscape keeps the two original panels side by side.
  const shortScreen=matchMedia("(orientation:landscape) and (max-width:900px) and (max-height:500px)");
  const wideScreen=matchMedia("(min-width:960px)");
  let density=null,compactChoice,singleChoice=false;
  function densityKey(){
    return "reader.home.resume."+user.id+(wideScreen.matches?".wide":".narrow");
  }
  function updateDensity(){
    const parent=$("homeResume"), reading=$("homeReading"), cards=$("watchShelfCards");
    const count=cards.childElementCount+Number(!reading.hidden)-1;
    const switchable=!!strip && !strip.hidden && count>0 && !shortScreen.matches;
    const focused=switchable && singleChoice;
    const compact=switchable && !focused && count>=2 && (compactChoice ?? !wideScreen.matches);
    if(density){
      density.hidden=!switchable;
      if(!switchable)density.open=false;
      const mode=focused?"single":compact?"compact":"full";
      for(const option of density.querySelectorAll("[data-mode]")){
        option.hidden=option.dataset.mode==="compact" && count<2;
        option.setAttribute("aria-pressed",String(option.dataset.mode===mode));
      }
    }
    parent.classList.toggle("singleResume",focused);
    parent.classList.toggle("hasBoth",!focused && !reading.hidden && !$("watchShelf").hidden &&
      !!cards.querySelector(".mediaResume"));
    parent.classList.toggle("quickResume",compact);
    parent.style.setProperty("--others",String(Math.max(1,count)));
    const jacket=$("lastReading").querySelector(":scope > .jacket");
    if(jacket)jacket.inert=compact && parent.classList.contains("mediaFirst");
    room.placeReads();
    bookGallery.syncFeature();
  }
  function densityMenu(){
    const menu=element("details","","flyout resumeLayout");
    const summary=element("summary");
    summary.title="首页布局";
    summary.setAttribute("aria-label",summary.title);
    summary.append(room.icon("grid"),element("span","布局"));
    const panel=element("div");
    panel.setAttribute("role","group");
    panel.setAttribute("aria-label","首页布局");
    for(const [mode,title] of [["single","只看当前作品"],["compact","紧凑排列"],["full","完整排列"]]){
      const option=element("button");
      option.dataset.mode=mode;
      option.setAttribute("aria-controls","homeResume");
      const preview=element("span","","layoutSample");
      preview.setAttribute("aria-hidden","true");
      option.append(preview,element("span",title),room.icon("check"));
      option.onclick=()=>{
        if(!busy && user && !option.hidden){
          singleChoice=mode==="single";
          const multiple=!singleChoice && !panel.querySelector('[data-mode="compact"]').hidden;
          if(multiple)compactChoice=mode==="compact";
          try{
            localStorage.setItem(densityKey()+".single",singleChoice?"1":"0");
            if(multiple)localStorage.setItem(densityKey(),mode);
          }catch{}
          updateDensity();
        }
        menu.open=false;
        summary.focus({preventScroll:true});
      };
      panel.append(option);
    }
    menu.append(summary,panel);
    menu.onfocusout=e=>{
      if(e.relatedTarget && !menu.contains(e.relatedTarget))menu.open=false;
    };
    return menu;
  }
  function loadDensity(){
    compactChoice=undefined;
    singleChoice=false;
    if(!strip || !user)return;
    try{
      singleChoice=localStorage.getItem(densityKey()+".single")==="1";
      const value=localStorage.getItem(densityKey());
      if(value)compactChoice=value==="compact";
    }catch{}
    updateDensity();
  }
  wideScreen.addEventListener("change",loadDensity);
  shortScreen.addEventListener("change",loadDensity);
  const narrowStrip=matchMedia("(max-width:720px)");
  const shortLabel=kind=>kind==="headset"?"听书":kinds[kind];
  function refreshMenu(){
    const picker=strip.querySelector(".resumePicker");
    const name=shortLabel(active);
    if(picker){
      if(strip.hidden || !name){
        picker.open=false;
        return;
      }
      const summary=picker.querySelector("summary");
      const group=picker.parentElement;
      // Keep the active menu in the same tab order as its visible neighbours.
      for(const jump of group.querySelectorAll("[data-jump]")){
        const kind=jump.dataset.jump;
        const tab=picker.querySelector('[data-resume="'+kind+'"]');
        jump.hidden=tab.hidden || kind===active;
        if(kind===active && picker.nextElementSibling!==jump){
          const restore=picker.contains(document.activeElement);
          group.insertBefore(picker,jump);
          if(restore)summary.focus({preventScroll:true});
        }
      }
      summary.querySelector("span").textContent=name;
      summary.setAttribute("aria-label",name+"，切换续读和续播");
    }
    for(const option of options()){
      const kind=option.dataset.resume;
      if(!picker){
        option.removeAttribute("aria-describedby");
        continue;
      }
      const entry=available.find(e=>e.kind===kind);
      const title=kind==="books" ? $("lastReading").querySelector("h2")?.title :
        entry?.card?.querySelector(".mediaInfo strong")?.textContent ||
        (kind==="headset" ? entry?.item.album :
          entry?.item.series?.title || entry?.item.versionGroup?.title || entry?.item.title);
      const work=option.querySelector("small");
      work.textContent=title || "";
      work.title=work.textContent;
      option.setAttribute("aria-describedby",work.id);
      const jump=strip.querySelector('[data-jump="'+kind+'"]');
      jump.title=[kinds[kind],work.textContent].filter(Boolean).join(" · ");
    }
  }
  function placeChoices(){
    if(!strip)return;
    const group=strip.querySelector(".resumeKinds");
    const choices=group.querySelector(".resumeChoices");
    const focused=group.contains(document.activeElement);
    const recent=strip.querySelector(".recentListLink");
    if(recent){
      const restore=recent===document.activeElement;
      if(narrowStrip.matches)strip.append(recent);
      else strip.prepend(recent);
      recent.querySelector("svg").replaceWith(room.icon(narrowStrip.matches?"history":"right"));
      if(restore)recent.focus({preventScroll:true});
    }
    if(narrowStrip.matches){
      const picker=element("details","","flyout resumePicker");
      const summary=element("summary");
      summary.append(element("span"),room.icon("right"));
      picker.append(summary,choices);
      picker.ontoggle=()=>{if(picker.open)refreshMenu();};
      picker.onfocusout=e=>{
        if(e.relatedTarget && !picker.contains(e.relatedTarget))picker.open=false;
      };
      group.replaceChildren(picker);
      for(const tab of choices.children){
        const kind=tab.dataset.resume;
        const jump=element("button","","resumeJump");
        jump.append(room.icon(kind==="books"?"library":kind));
        jump.dataset.jump=kind;
        jump.setAttribute("aria-label","首页"+shortLabel(kind));
        jump.setAttribute("aria-controls","homeResume");
        jump.setAttribute("aria-describedby","resumeWork-"+kind);
        jump.onclick=()=>{
          picker.open=false;
          choose(kind);
          summary.focus({preventScroll:true});
        };
        group.append(jump);
      }
      refreshMenu();
      if(focused)summary.focus({preventScroll:true});
    }else{
      group.replaceChildren(choices);
      refreshMenu();
      if(focused)choices.querySelector("[aria-pressed=true]")?.focus({preventScroll:true});
    }
  }
  narrowStrip.addEventListener("change",placeChoices);
  function mountStrip(){
    strip=element("div");
    strip.id="resumeStrip";
    strip.setAttribute("role","group");
    strip.setAttribute("aria-label","切换续读和续播及首页布局");
    const group=element("div","","resumeKinds");
    const choices=element("div","","resumeChoices");
    choices.setAttribute("role","group");
    choices.setAttribute("aria-label","切换续读和续播");
    for(const kind of ["books","videos","music","headset"]){
      const tab=element("button");
      tab.dataset.resume=kind;
      tab.setAttribute("aria-label","切换到"+kinds[kind]);
      const text=element("span",kinds[kind]);
      const work=element("small");
      work.id="resumeWork-"+kind;
      tab.append(room.icon(kind==="books"?"library":kind),text,work,room.icon("check"));
      tab.setAttribute("aria-controls","homeResume");
      tab.onclick=()=>{
        const picker=tab.closest("details");
        if(picker){
          picker.open=false;
          picker.querySelector("summary").focus({preventScroll:true});
        }
        choose(kind);
      };
      choices.append(tab);
    }
    group.append(choices);
    group.onkeydown=e=>{
      if(e.altKey || e.ctrlKey || e.metaKey)return;
      const picker=group.querySelector("details");
      if(picker && ["ArrowDown","ArrowUp"].includes(e.key)){
        e.preventDefault();
        const items=options();
        const i=items.indexOf(e.target);
        picker.open=true;
        const next=i<0 ? items.find(b=>b.dataset.resume===active) :
          items[(i+(e.key==="ArrowDown"?1:-1)+items.length)%items.length];
        next?.focus();
      }else if(["ArrowLeft","ArrowRight"].includes(e.key)){
        e.preventDefault();
        cycle(e.key==="ArrowRight"?1:-1,true);
      }
    };
    density=densityMenu();
    strip.append(group,density);
    $("homeResume").before(strip);
    placeChoices();
    room.swipe(group,cycle,()=>!group.querySelector("details[open]") && !busy);
    loadDensity();
  }
  function updateStrip(){
    const present=new Set(available.map(e=>e.kind));
    if(!$("lastReading").hidden)present.add("books");
    const show=present.size>1 && !$("watchShelf").hidden && !!$("watchShelfCards").querySelector(".mediaResume");
    if(!strip && show)mountStrip();
    if(!strip)return;
    strip.hidden=!show;
    for(const tab of strip.querySelectorAll("[data-resume]")){
      tab.hidden=!present.has(tab.dataset.resume);
      tab.setAttribute("aria-pressed",String(tab.dataset.resume===active));
    }
    refreshMenu();
  }

  function hasHistory(){
    return media.length>0;
  }
  function layout() {
    const reading=$("homeReading"),play=$("watchShelf"),parent=$("homeResume");
    reading.hidden=$("lastReading").hidden;
    // Wait for both panels before placing the history link. A slow media
    // response must not move a button from under the reader's finger.
    if(!placed)return;
    homeLayout.recovery(reading.hidden && !$("watchShelfCards").childElementCount);
    if(dialog.open)return;
    const first=!play.hidden && $("watchShelfCards").classList.contains("mixed");
    parent.classList.toggle("mediaFirst",first);
    const target=first ? play : reading;
    if(parent.firstElementChild!==target)parent.prepend(target);
    const head=play.querySelector(".resumeHeading");
    updateStrip();
    updateDensity();
    const switching=!!strip && !strip.hidden;
    head.hidden=switching;
    const slot=switching ? strip : play.hidden ? reading.querySelector(".recentHead") : head;
    const trigger=$("home").querySelector(".recentListLink");
    const historyOnly=!play.hidden && !$("watchShelfCards").childElementCount;
    play.classList.toggle("historyOnly",historyOnly);
    head.querySelector("h2").textContent=historyOnly?"观看记录":first?"上次播放":"继续播放";
    if(!slot || (!earlier && readCount+media.length<2))trigger?.remove();
    else if(trigger?.parentElement!==slot) {
      const open=trigger || button("最近使用",show,"recentListLink");
      if(!trigger) {
        open.setAttribute("aria-label","最近使用");
        open.title="最近使用";
        open.replaceChildren(element("span","最近使用"),room.icon("right"));
        open.setAttribute("aria-haspopup","dialog");
      }
      if(play.hidden || (switching && !narrowStrip.matches))slot.prepend(open);
      else slot.append(open);
    }
    const recent=slot?.querySelector(".recentListLink");
    if(recent && recent.classList.contains("withClock")!==switching){
      recent.classList.toggle("withClock",switching);
      recent.querySelector("svg").replaceWith(room.icon(switching && narrowStrip.matches?"history":"right"));
    }
    play.dataset.rows=$("watchShelfCards").childElementCount;
  }

  function close() {
    if(dialog.open)dialog.close();
  }
  function release() {
    for(const fn of releases)fn?.();
    releases=[];
    homeShelf.detach(dialog);
    dialog.replaceChildren();
  }
  function reset() {
    $("readingMenu").close();
    $("readingMenu").replaceChildren();
    books=[];media=[];chapters={};earlier=false;placed=false;readCount=0;
    available=[];preferred=active=null;
    strip?.remove();
    strip=density=null;
    $("watchShelf").querySelector(".resumeHeading").hidden=false;
    close();
    release();
    $("watchShelf").hidden=true;
    $("homeResume").classList.remove("mediaFirst","hasBoth","quickResume","singleResume");
    $("watchShelfCards").classList.remove("mixed","screening");
    $("watchShelfCards").replaceChildren();
    $("watchShelf").querySelector(".recentListLink")?.remove();
    $("homeReading").querySelector(".recentListLink")?.remove();
  }
  function bookRow(book) {
    const issue=comicSeries.context(book);
    const group=comicSeries.groupFor(book);
    const title=group ? group.folder.split("/").at(-1) : book.title;
    const chapter=issue && group.chapters[issue.index];
    const page=(book.displayPage??book.page)+1;
    const detail=[chapter?.label||(group?"共用进度":chapterTitle(book)),"第 "+page+" / "+book.pages+" 页"].filter(Boolean).join(" · ");
    const card=button("",()=>room.resumeBook(book,issue),"mediaResume");
    card.dataset.kind="books";
    card.setAttribute("aria-label","继续阅读《"+title+"》 "+detail);
    const info=element("span","","mediaInfo");
    info.append(element("strong",title),element("span",detail,"mediaContext"));
    card.append(info,room.icon("right"));
    releases.push(bookCovers.mount(card,group?.art.book||book,title,null,group?.previewPdf));
    return card;
  }
  function show() {
    release();
    const entries=[...books,...media].sort(byTime);
    const top=element("div","","resumeHeading"),title=element("h2","最近使用");
    title.id="recentActivityTitle";
    const dismiss=button("",close,"recentClose");
    dismiss.setAttribute("aria-label","关闭最近使用");
    dismiss.append(room.icon("close"));
    top.append(title);
    if(homeLayout.enabled()){
      const edit=button("整理首页",()=>{ close();return homeLayout.open(); },"editRecent");
      edit.setAttribute("aria-haspopup","dialog");
      top.append(edit);
    }
    top.append(dismiss);
    const tabs=element("div","","recentKinds"),rows=element("div","","recentRows");
    function draw(kind) {
      for(const fn of releases)fn?.();
      releases=[];
      homeShelf.detach(rows);
      rows.replaceChildren();
      for(const tab of tabs.children)tab.setAttribute("aria-pressed",String(tab.dataset.kind===kind));
      for(const entry of entries) {
        if(kind!=="all" && entry.kind!==kind)continue;
        const card=entry.book?bookRow(entry.book):mediaCard(entry.item,entry.kind);
        card.addEventListener("click",()=>dialog.close(),{capture:true});
        const group=entry.book && comicSeries.groupFor(entry.book);
        const log=group && room.issueLog(group,entry.book,dialog);
        if(log){
          const work=element("div","","recentSeries");
          work.append(card,log.panel);
          rows.append(work);
        }else rows.append(card);
      }
      rows.scrollTop=0;
      nowPlaying.updateHome();
    }
    const choices=new Set(entries.map(e=>e.kind));
    if(choices.size>1)for(const [key,name] of Object.entries(kinds)) {
      if(key!=="all" && !choices.has(key))continue;
      const tab=button(name,()=>draw(key));
      tab.dataset.kind=key;
      tabs.append(tab);
    }
    dialog.append(top,tabs,rows);
    draw("all");
    dialog.showModal();
  }
  dialog.addEventListener("close",()=>{if(!dialog.open){release();layout();}});
  dialog.addEventListener("click",e=>{if(e.target===dialog)close();});
  function settled(){
    placed=true;
    layout();
  }
  return {reading,playback,settled,reset,hasHistory,continueWork,cycle};
})();
