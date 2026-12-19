"use strict";

const familySearch = (() => {
  const names = {books:"书籍", comics:"漫画", videos:"影视", music:"音乐", audiobooks:"有声书", nas:"家庭存储文件",nasworks:"家庭存储作品"};
  const types = {book:"电子书", comic:"合集", film:"影片", series:"剧集", episode:"单集", album:"专辑", track:"歌曲", audiobook:"整本", chapter:"章节",nasfile:"存储文件",naswork:"作品"};
  let query = "", request = null, lastButton = null, origin = "shelf";

  let expanded=false, searchingShelf=false, returnY=0, refreshLast=null;
  let priorPick=null;
  // The shelf shortcut opens the whole collection without focusing a keyboard.
  // A search started from the global field keeps the scope switcher instead.
  const fullShelf=()=>searchingShelf==="browse" && collection==="shelf";
  const art={books:"library",comics:"shelf",videos:"videos",music:"music",audiobooks:"headset",nas:"folder",nasworks:"grid"};
  function reset() {
    activeTrack=null;
    media=mediaOrigin=null;
    wide=false;
    expanded=searchingShelf=false;
    priorPick=null;
    request?.abort();
    request = lastButton = refreshLast = null;
    origin = "shelf";
    query = $("familyQuery").value = "";
    $("familyHeading").textContent = "搜索结果";
    $("familyStatus").textContent = "";
    clearGroups();
  }
  // Both scopes use the top bar. Keep the local input mounted while an IME
  // is composing, even when a title match changes the entire shelf.
  function bookScope() {
    const shelf=collection==="shelf";
    if(!shelf){
      // Selecting additions temporarily opens the library. Explicit navigation
      // uses leaveShelf(), so the picker can return to the standalone shelf.
      if(searchingShelf!=="browse")searchingShelf=false;
      priorPick=null;
    }
    const local=document.body.dataset.panel==="collection" && !$("books").hidden &&
      (!shelf || shelfSelection.active || searchingShelf || !!$("search").value);
    const scoped=shelf && local && !shelfSelection.active;
    const panel=document.body.dataset.panel;
    const switchable=panel==="familyResults" ? origin==="shelf" :
      panel==="collection" && shelf && !$("books").hidden && !shelfSelection.active;
    const home=switchable && panel==="collection" && !local;
    if(!home)expanded=false;
    const browsing=scoped && fullShelf();
    const shared=local && !shelf && !shelfSelection.active;
    const standalone=shared || browsing;
    // The home preview and the full shelf reuse a collection. Only the latter
    // is part of the book section, even when reached from the home shortcut.
    if(panel==="collection")highlightView(fullShelf() ? "library" : collection);
    $("bookSpaces").hidden=!standalone;
    $("collectionTitle").classList.toggle("visuallyHidden",standalone);
    $("personalBooks").setAttribute("aria-pressed",String(browsing));
    $("sharedBooks").setAttribute("aria-pressed",String(shared));
    $("search").setAttribute("aria-label",shelf?"在我的书架中查找":"在家庭书库中查找");
    $("homeMark").hidden=!home || expanded;
    $("jumpShelf").hidden=!home || expanded || !library.length;
    $("roomBar").classList.toggle("browsingShelf",standalone);
    $("collection").classList.toggle("browsingShelf",fullShelf() && !shelfSelection.active);
    const exit=$("closeShelfSearch");
    exit.setAttribute("aria-label",standalone ? "返回首页" : "取消书架搜索");
    exit.title=exit.getAttribute("aria-label");
    if (standalone!==exit.classList.contains("backHome")) {
      exit.classList.toggle("backHome",standalone);
      if(standalone)exit.replaceChildren(room.icon("left"),element("span","首页"));
      else exit.textContent="取消";
    }
    $("closeFamilySearch").hidden=!home || !expanded;
    $("searchScope").hidden=browsing || !switchable || (home && !expanded);
    $("findOnShelf").setAttribute("aria-pressed",String(scoped));
    $("scopeFamily").setAttribute("aria-pressed",String(!scoped));
    // The shelf can relayout in the background after a phone rotation.
    // Its placeholder must not replace the current media search scope.
    if(panel!=="audioBooks" && panel!=="videos"){
      $("familyQuery").placeholder=switchable
        ? ($("jumpShelf").hidden ? "搜索家庭库" : "搜全库")
        : "搜索书籍、影视、音乐或有声书";
    }
    $("bookFind").hidden=!local;
    $("closeShelfSearch").hidden=!scoped && !shared;
    $("findFamily").hidden=(shelf && !browsing) || shelfSelection.active;
    $("findBooks").hidden=true;
    $("roomBar").classList.toggle("bookLookup",local);
  }
  // Use one field across the media tabs. The draft in the input is separate
  // from the filter that produced the current list, especially on audio tabs.
  let media=null, mediaOrigin=null, wide=false;
  const localMedia=()=>media?.local && !wide;
  function scopeLabel(){
    const input=$("familyQuery"), toggle=$("mediaScope");
    const target=media || (document.body.dataset.panel==="familyResults" && mediaOrigin);
    const local=localMedia();
    const label=local ? "搜索"+media.name : "搜索家庭库";
    $("queryLabel").textContent=label;
    $("familySearchForm").setAttribute("aria-label",label);
    input.required=!local;
    toggle.hidden=!target?.local;
    if(target?.local){
      input.placeholder=local ? media.hint : "搜索家庭库";
      toggle.textContent=local ? "搜全库" : "搜"+target.name;
    }
  }
  function mediaChanged(){
    const panel=document.body.dataset.panel;
    const previous=media;
    media=panel==="videos" ?
      {name:"片库",hint:"片名、剧名或集数",term:filmLibrary.term(),local:true,film:true} :
      panel==="audioBooks" ? soundLibrary.lookup() : null;
    wide=false;
    if(media || previous)$("familyQuery").value=media?.local ? media.term : "";
    if(media && !media.local)$("familyQuery").placeholder="搜索家庭库";
    scopeLabel();
  }
  function searchLocal(term){
    delete media.shortcutY;
    if(media.film){
      if(term===media.term)return;
      filmLibrary.search(term);
      media.term=term;
    }else{
      action(async()=>{
        media.term=term;
        await soundLibrary.search(term);
      });
    }
  }
  // The back button restores the original filter. A scope switch deliberately
  // applies the edited family query to that same tab instead.
  function returnToMedia(term){
    const saved=mediaOrigin;
    if(!saved)return;
    action(async()=>{
      if(saved.film){
        filmLibrary.search(term ?? saved.term);
        await showVideos();
      }else{
        const restore=term===undefined ? saved : {...saved,term,offset:0};
        await listening.show(origin==="music",restore);
      }
      window.scrollTo(0,term===undefined ? saved.top : 0);
    });
  }
  function switchMedia(){
    if(busy)return;
    const input=$("familyQuery"), term=input.value.trim();
    if(!media)return returnToMedia(term);
    wide=!wide;
    scopeLabel();
    if(wide){
      if(term)$("familySearchForm").requestSubmit();
      else input.focus();
    }else{
      input.value=term || media.term;
      if(term && term!==media.term)searchLocal(term);
      input.focus();
    }
  }
  function panelChanged(name) {
    expanded=false;
    bookScope();
    mediaChanged();
    $("familySearchForm").hidden = !user || !["collection","videos","audioBooks","familyResults","sources"].includes(name);
    if (name !== "familyResults") request?.abort();
  }
  function back() {
    reading = null;
    panel("familyResults");
    $("familyQuery").value = query;
    request?.abort();
    request = new AbortController();
    if (lastButton?.isConnected) {
      lastButton.focus({preventScroll:true});
      window.scrollTo(0,returnY);
      const box=lastButton.getBoundingClientRect();
      if(box.top<0 || box.bottom>innerHeight-90)lastButton.scrollIntoView({block:"center"});
    }
    else $("familyHeading").focus();
    return refreshLast?.(request.signal);
  }
  async function open(hit) {
    if (hit.type === "nasfile" || hit.type === "naswork") {
      await nasLibrary.openHit(hit);
    } else if (hit.type === "comic") {
      if(!comicSeries.locate(hit))await bookGallery.complete();
      const issue=comicSeries.locate(hit);
      if(!issue)throw Error("合集目录已变化，请刷新首页后再搜索。");
      await openBook(issue.group.chapters[issue.index].book,{issue,fromSearch:true});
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
  let posters;
  function videoResult(hit,index,offset){
    const li=element("li","","videoHit");
    const art=element("span","","videoPoster");
    const info=element("span","","meta");
    const pos=element("span","","hitResume");
    const link=button(hit.title,()=>start(false));
    const choose=button("",()=>start(true),"chooseVideo");
    const family=hit.watch.family;
    const caption=family?.startsWith("series/") ? "选集" : family ? "版本" : "详情";
    choose.append(room.icon(caption==="选集"?"grid":caption==="版本"?"list":"dots"),caption);
    if(!family)choose.querySelector("svg").dataset.dots="";
    choose.setAttribute("aria-haspopup","dialog");
    choose.setAttribute("aria-label",caption+" · "+hit.title);
    info.id="hit-videos-"+index;
    pos.id=info.id+"-resume";
    link.setAttribute("aria-describedby",info.id+" "+pos.id);
    li.append(art,link,info,pos,choose);
    function paint(){
      const w=hit.watch;
      const type=types[hit.type];
      info.textContent=[type,hit.detail].filter(Boolean).join(" · ");
      const done=w.durationMs>0 && w.positionMs===w.durationMs;
      const position=done?"已看完":w.positionMs ? "看至 "+clockTime(w.positionMs) : "";
      // Exact episode/cut names are already included in their details.
      const line=[w.whole && w.caption,position].filter(Boolean).join(" · ");
      pos.replaceChildren(room.icon("play"),element("span",line || "播放"));
      posters.detach(art);
      const poster=filmPosters.art({id:hit.id,available:true},hit.title,false,posters);
      art.replaceChildren(poster);
      if(w.durationMs && w.positionMs){
        const meter=element("progress","");
        meter.max=w.durationMs;meter.value=w.positionMs;
        meter.setAttribute("aria-hidden","true");
        art.append(meter);
      }
    }
    async function refresh(signal){
      try{
        const params=new URLSearchParams({q:query,kind:"videos",offset});
        const data=await api("/library-search?"+params,"GET",undefined,signal);
        if(signal.aborted || !link.isConnected)return;
        const next=data.groups[0].items.find(v=>hit.watch.whole ?
          v.watch?.whole && v.watch.family===family : !v.watch?.whole && v.id===hit.id);
        if(!next){
          link.disabled=choose.disabled=true;
          pos.textContent="片库已变化，请重新搜索";
          return;
        }
        hit=next;paint();
      }catch(e){
        if(!signal.aborted)pos.textContent="进度未刷新 · "+e.message;
      }
    }
    function start(details){
      lastButton=details?choose:link;
      refreshLast=refresh;
      returnY=window.scrollY;
      return details?filmLibrary.showHit(hit):filmLibrary.playHit(hit);
    }
    paint();
    return li;
  }
  // All hits for one album/book share a single listening position, including
  // hits appended by “more”. Never infer membership from a title or an artist.
  const sounds=new Map();
  let activeTrack, soundCovers, trackCovers;
  function playback(state) {
    const old=activeTrack;
    activeTrack=state?.work && state.chapter && !state.failed ? state : null;
    if(!sounds.size)return;
    if(old?.chapter===activeTrack?.chapter && old?.work===activeTrack?.work &&
       old?.playing===activeTrack?.playing && old?.duration===activeTrack?.duration &&
       Math.floor(old?.position/1000)===Math.floor(activeTrack?.position/1000))return;
    if(old && old.work!==activeTrack?.work)sounds.get(old.work)?.update();
    if(activeTrack)sounds.get(activeTrack.work)?.update();
  }
  function soundWork(info){
    if(sounds.has(info.id))return sounds.get(info.id);
    const work={info,rows:[],update(fresh){
      if(fresh)work.info=fresh;
      const s=activeTrack;
      if(s?.work===info.id && s.duration>0 && Number.isFinite(s.position)){
        const changed=s.chapter!==work.info.lastId;
        work.info={...work.info,missing:false,lastId:s.chapter,lastTitle:s.title,
          positionMs:s.position,durationMs:s.duration,
          nextTitle:changed?null:work.info.nextTitle,nextId:changed?null:work.info.nextId};
      }
      for(const paint of work.rows)paint(work.info);
      return work.info;
    }};
    sounds.set(info.id,work);
    work.update();
    return work;
  }
  function soundResult(hit,kind,index){
    const music=kind==="music", whole=!hit.parent;
    const work=soundWork(hit.listen);
    const item=work.info;
    const li=element("li","","soundHit");
    const nested=!whole && work.header;
    const art=element("span","","hitCover");
    if(nested){
      li.classList.add("insideWork");
      art.append(room.icon(music?"music":"headset"));
    }else if(whole)art.append(soundLibrary.artwork(item,music,soundCovers));
    else art.append(soundLibrary.artwork({id:hit.id,title:item.title},music,trackCovers));
    if(whole)work.header=true;
    const meter=element("progress","");
    art.setAttribute("aria-hidden","true");
    art.append(meter);
    const link=button(hit.title,()=>play(whole?undefined:hit.id));
    link.title=hit.title;
    const info=element("span","","meta");
    const status=element("span","","hitResume");
    const caption=element("span","");
    status.append(room.icon("play"),caption);
    info.id="hit-"+kind+"-"+index;
    status.id=info.id+"-resume";
    link.setAttribute("aria-describedby",info.id+" "+status.id);
    const detail=hit.detail?.replace(/^[\s·]+|[\s·]+$/g,"");
    info.textContent=whole ? [music?"专辑":"有声书",detail,item.count+(music?" 首":" 章")].filter(Boolean).join(" · ") :
      [types[hit.type],detail || item.title].join(" · ");
    info.title=info.textContent;
    li.append(art,link,info,status);
    if(!nested){
      const label=music?"选曲":"选章";
      const choose=button("",()=>soundLibrary.details(work.info,{music,track:whole?null:hit.id,
        sync:work.update,play}),"chooseSound");
      choose.setAttribute("aria-label",label+" · "+hit.title);
      choose.setAttribute("aria-haspopup","dialog");
      choose.append(room.icon("list"),label);
      li.append(choose);
    }
    function play(id){
      return listening.openSearch({id:id || item.id,parent:id?item.id:null,
        type:music?(id?"track":"album"):(id?"chapter":"audiobook")});
    }
    function paint(s){
      const saved=s.lastId && (whole || hit.id===s.lastId);
      const current=saved && nowPlaying.matchesTrack(s.id,s.lastId);
      const done=saved && s.durationMs>0 && s.durationMs===s.positionMs;
      const clock=saved && s.durationMs>0 ? clockTime(s.positionMs) : "";
      let text=whole ? (music?"播放专辑":"开始收听") : "播放";
      if(whole && s.missing)text=music?"上次歌曲暂缺 · 从头播放":"上次章节暂缺 · 从头收听";
      else if(done && whole && s.nextId)text=(music?"下一首":"下一章")+" · "+s.nextTitle;
      else if(done)text=whole ? music?"已听完 · 重播专辑":"已听完 · 重听末章" : "重新播放";
      else if(saved)text=[current?(activeTrack?.playing?"正在播放":"已暂停"):"继续",clock,whole && s.lastTitle].filter(Boolean).join(" · ");
      if(caption.textContent!==text)caption.textContent=caption.title=text;
      li.toggleAttribute("data-current",!!current);
      status.hidden=!!nested && !saved;
      meter.hidden=!!nested || !saved || !s.durationMs || !s.positionMs || !!done;
      if(!meter.hidden){meter.max=s.durationMs;meter.value=s.positionMs;}
    }
    work.rows.push(paint);
    paint(item);
    return li;
  }
  function row(hit,kind,index,offset=0) {
    if((kind==="music" || kind==="audiobooks") && hit.listen)return soundResult(hit,kind,index);
    if(kind==="videos" && hit.watch)return videoResult(hit,index,offset);
    const li=element("li","");
    const link=button(hit.title,async()=>{
      lastButton=link;
      refreshLast=kind==="comics" ? refresh : null;
      returnY=window.scrollY;
      await open(hit);
    });
    const badge=element("span","","hitIcon");
    badge.append(room.icon(art[kind]));
    const format=hit.format==="comic-dir"?"图片目录":hit.format?.toUpperCase();
    const type=hit.type==="book" ? format : types[hit.type];
    const info=hit.detail?.replace(/^[\s·]+|[\s·]+$/g,"");
    const detail=element("span",[type,info].filter(Boolean).join(" · "),"meta");
    // An issue picker or continuous scroll may have crossed into another
    // book. Update the original row without losing pagination or filters.
    async function refresh(signal){
      const params=new URLSearchParams({q:query,kind,offset});
      try{
        const data=await api("/library-search?"+params,"GET",undefined,signal);
        if(signal.aborted || !link.isConnected)return;
        const next=data.groups[0].items.find(c=>c.folder===hit.folder &&
          (hit.whole ? c.whole : !c.whole && c.id===hit.id && c.label===hit.label));
        if(!next){
          link.disabled=true;
          detail.textContent="目录已变化，请重新搜索";
          return;
        }
        hit=next;
        detail.textContent=type+" · "+hit.detail;
      }catch(e){
        if(!signal.aborted)detail.textContent="进度未刷新 · "+e.message;
      }
    }
    detail.id="hit-"+kind+"-"+index;
    link.setAttribute("aria-describedby",detail.id);
    li.append(badge,link,detail,room.icon("right"));
    return li;
  }

  function clearGroups(){
    posters?.clear();
    soundCovers?.clear();
    trackCovers?.clear();
    sounds.clear();
    $("familyGroups").replaceChildren();
    $("familyKinds").replaceChildren();
    $("familyKinds").hidden=true;
    $("familyStatus").classList.remove("visuallyHidden");
  }
  function show(groups){
    // Mixed results give each category room. Filtering keeps all fetched
    // rows, including pagination state and each result's return target.
    const mixed=groups.length>1;
    const buttons=new Map();
    const sections=[];
    let filter="";
    function choose(key){
      filter=key;
      for(const [k,b] of buttons)b.setAttribute("aria-pressed",String(key===k));
      for(const update of sections)update();
    }
    function tab(key,label){
      const control=element("button",label);
      control.type="button";
      control.onclick=()=>choose(key);
      buttons.set(key,control);
      $("familyKinds").append(control);
    }
    if(mixed){
      tab("","全部");
      $("familyKinds").hidden=false;
    }
    for(const group of groups){
      const key=group.kind;
      if(mixed)tab(key,names[key]);
      const box=document.createElement("section");
      box.dataset.kind=key;
      const heading=element("div","","groupHeading");
      const count=element("span","","meta");
      heading.append(element("h2",names[key]),count);
      const list=element("ul","");
      list.append(...group.items.map((hit,i)=>row(hit,key,i)));
      const more=element("button","更多"+names[key]+"结果","groupMore");
      more.type="button";
      more.append(room.icon("down"));
      const status=element("span","","meta");
      status.setAttribute("role","status");
      box.append(heading,list,more,status);
      let expanded=false;
      function update(){
        box.hidden=!!filter && filter!==key;
        count.textContent=list.children.length+(group.next!==null?"+":"");
        const preview=mixed && !filter && !expanded;
        for(const [i,li] of Array.from(list.children).entries())li.hidden=preview && i>=3;
        more.hidden=group.next===null && !(preview && list.children.length>3);
      }
      more.onclick=async()=>{
        const active=request, selected=filter;
        if(!active || active.signal.aborted || more.disabled)return;
        const first=list.querySelector("li[hidden]")?.closest("li");
        expanded=true;
        more.disabled=true;
        status.textContent="";
        let added=[];
        try{
          if(group.next!==null){
            const params=new URLSearchParams({q:query,kind:key,offset:group.next});
            const data=await api("/library-search?"+params,"GET",undefined,active.signal);
            if(active.signal.aborted)return;
            const next=data.groups[0];
            added=next.items.map((hit,i)=>row(hit,key,list.children.length+i,group.next));
            list.append(...added);
            group.next=next.next;
          }
          status.textContent="已显示 "+list.children.length+" 项";
          update();
          if(filter===selected && !box.hidden)(first || added[0])?.querySelector("button").focus();
        }catch(e){
          if(!active.signal.aborted)status.textContent=e.message;
        }finally{
          update();
          more.disabled=false;
        }
      };
      sections.push(update);
      $("familyGroups").append(box);
    }
    choose("");
  }
  async function find(term){
    request?.abort();
    const active=request=new AbortController();
    lastButton=refreshLast=null;
    query=term;
    clearGroups();
    $("familyHeading").replaceChildren("搜索结果",element("span",term));
    $("familyStatus").textContent="正在查找…";
    try{
      const params=new URLSearchParams({q:term,withNas:"true",withNasWorks:"true",withComics:"true"});
      const data=await api("/library-search?"+params,"GET",undefined,active.signal);
      if(active.signal.aborted)return;
      const groups=data.groups.filter(g=>g.items.length);
      if(groups.length){
        show(groups);
        $("familyStatus").classList.add("visuallyHidden");
        $("familyStatus").textContent="找到"+groups.length+"类内容。";
      }else{
        $("familyStatus").textContent="家庭库中没有匹配内容。试试更短的书名、片名、曲名或作者。";
      }
    }catch(e){
      if(!active.signal.aborted)$("familyStatus").textContent=e.message;
    }
  }
  // Reuse the search field across both book spaces. Keep independent shelf
  // and shared filters. Only change the scope after the server has responded.
  function enterSpace(view){
    searchingShelf=view==="shelf"?"browse":false;
    priorPick=null;
  }
  async function switchSpace(view){
    if(view===collection || $("bookSpaces").hidden)return;
    const account=token;
    await loadCollection(view,{switchSpace:true});
    if(token!==account || $("bookSpaces").hidden)return;
    window.scrollTo(0,0);
    $("bookSpaces").querySelector('[aria-pressed="true"]').focus({preventScroll:true});
  }
  async function cancelShelf(){
    if(bookGallery.personalPage()){
      await action(()=>loadCollection("shelf",{returning:true}));
      if(bookGallery.personalPage())return false;
      window.scrollTo(0,0);
      return true;
    }
    if(fullShelf())personalShelf.clearFilters();
    searchingShelf=false;
    $("search").value=$("familyQuery").value="";
    // A local filter doesn't change progress. Only restore the prior carousel
    // choice if it belongs to the same snapshot. A reload may have newer data.
    const selected=priorPick;
    priorPick=null;
    drawBooks(selected);
    window.scrollTo(0,0);
    return true;
  }
  async function widen(){
    if (busy || shelfSelection.active)return;
    const term=$("search").value.trim();
    if(collection==="shelf"){
      if(!term && !await cancelShelf())return;
    }else{
      $("bookFind").hidden=true;
      $("closeShelfSearch").hidden=true;
      $("findBooks").hidden=false;
      $("roomBar").classList.remove("bookLookup");
    }
    $("familyQuery").value=term;
    if(term)$("familySearchForm").requestSubmit();
    else $("familyQuery").focus();
  }
  function init(){
    const input=$("familyQuery"), submit=$("familySearchForm").querySelector("button[type=submit]");
    $("mediaScope").onclick=switchMedia;
    input.addEventListener("input",e=>{
      if(localMedia() && media.film && !e.isComposing)searchLocal(input.value);
    });
    input.addEventListener("search",()=>{
      if(localMedia() && !input.value && media.term)searchLocal("");
    });
    input.addEventListener("compositionend",()=>{
      if(localMedia() && media.film)searchLocal(input.value);
    });
    input.addEventListener("focus",()=>{
      if($("homeMark").hidden)return;
      expanded=true;
      bookScope();
    });
    // An empty magnifier opens search without a native "required" prompt.
    submit.addEventListener("click",event=>{
      if(!input.value.trim() && !(localMedia() && media.term)){
        event.preventDefault();
        input.focus();
      }
    });
    const close=()=>{
      expanded=false;
      bookScope();
      submit.focus({preventScroll:true});
    };
    $("closeFamilySearch").onclick=()=>{
      input.value="";
      close();
    };
    trackCovers=mediaThumbnails(id=>"/audio-tracks/"+id+"/cover",".soundArt");
    soundCovers=mediaThumbnails(id=>"/audio-covers/"+id,".soundArt");
    posters=mediaThumbnails(id=>"/videos/"+id+"/poster",".filmArt");
    const originButton=()=>Array.from($("navigation").querySelectorAll("[data-view]")).find(b=>b.dataset.view===origin);
    $("backFamilySearch").onclick=()=>{
      if(busy)return;
      $("familyQuery").value="";
      if(origin==="library" || origin==="shelf"){
        return action(async()=>{
          await loadCollection(origin);
          if(!$("bookFind").hidden)$("search").focus({preventScroll:true});
        });
      }
      if(mediaOrigin)return returnToMedia();
      originButton()?.click();
    };
    const spaces=element("div","");
    spaces.id="bookSpaces";
    spaces.setAttribute("role","group");
    spaces.setAttribute("aria-label","浏览范围");
    spaces.hidden=true;
    for(const [id,view,label] of [["sharedBooks","library","家庭书库"],["personalBooks","shelf","我的书架"]]){
      const tab=button(label,()=>switchSpace(view));
      tab.id=id;
      tab.setAttribute("aria-label",label);
      tab.replaceChildren(element("span",label.slice(0,2)),label.slice(2));
      tab.setAttribute("aria-controls","books");
      spaces.append(tab);
    }
    $("collectionTitle").after(spaces);
    const jump=element("button");
    jump.id="jumpShelf";
    jump.type="button";
    jump.title="打开我的书架";
    jump.setAttribute("aria-label",jump.title);
    jump.setAttribute("aria-controls","books");
    jump.append(room.icon("shelf"),element("span","我的书架"));
    jump.hidden=true;
    $("profileMenu").before(jump);
    jump.onclick=()=>action(async()=>{
      if(collection!=="shelf" || $("collection").hidden)return;
      if(shelfPreview.partial())await loadCollection("shelf",{switchSpace:true});
      else{
        priorPick=library.find(b=>b.id===$("lastReading").dataset.book);
        searchingShelf="browse";
        $("search").value="";
        drawBooks();
      }
      const title=$("collectionTitle");
      title.tabIndex=-1;
      title.focus({preventScroll:true});
      window.scrollTo(0,0);
    });
    $("findOnShelf").onclick=()=>{
      if(busy)return;
      if(!$("bookFind").hidden){$("search").focus();return;}
      const term=$("familyQuery").value;
      action(async()=>{
        const before=searchingShelf, previous=$("search").value;
        priorPick=library.find(b=>b.id===$("lastReading").dataset.book);
        searchingShelf="search";
        $("search").value=term;
        try{
          if(!$("familyResults").hidden || shelfPreview.partial())await loadCollection("shelf");
          else drawBooks();
        }catch(error){
          searchingShelf=before;
          $("search").value=previous;
          throw error;
        }
        window.scrollTo(0,0);
        $("search").focus();
      });
    };
    $("scopeFamily").onclick=()=>{
      if($("bookFind").hidden)$("familyQuery").focus();
      else widen();
    };
    $("closeShelfSearch").onclick=async()=>{
      if(collection==="library"){
        $("navigation").querySelector('[data-view="shelf"]').click();
        return;
      }
      const browsing=fullShelf();
      if(!await cancelShelf())return;
      if(browsing && !jump.hidden)jump.focus({preventScroll:true});
      else close();
    };
    $("search").addEventListener("keydown",event=>{
      if(event.isComposing || $("closeShelfSearch").hidden)return;
      if(event.key==="Escape"){
        event.preventDefault();
        $("closeShelfSearch").click();
      }else if(event.key==="Enter"){
        event.preventDefault();
        $("search").blur();
      }
    });
    $("findFamily").onclick=widen;
    $("findBooks").onclick=()=>{bookScope();$("search").focus();};
    document.addEventListener("keydown",event=>{
      if((event.ctrlKey || event.metaKey) && event.key?.toLowerCase()==="k" &&
         !event.target.closest?.("textarea,[contenteditable=true],input:not(#familyQuery)") &&
         (!$("homeMark").hidden || expanded || media || !$("mediaScope").hidden || !$("closeShelfSearch").hidden) && !event.isComposing && !event.defaultPrevented &&
         !document.querySelector("dialog[open],.flyout[open],#moreViews[aria-expanded=true]")){
        event.preventDefault();
        if(media && window.scrollY)media.shortcutY=window.scrollY;
        const target=$("closeShelfSearch").hidden ? input : $("search");
        target.focus();
        target.select();
        return;
      }
      if(event.key!=="Escape" || event.isComposing || event.defaultPrevented ||
         document.querySelector("dialog[open],.flyout[open],#moreViews[aria-expanded=true]"))return;
      if(media?.local && (wide || (event.target===input && input.value))){
        event.preventDefault();
        if(wide){
          wide=false;
          input.value=media.term;
          scopeLabel();
        }else{
          input.value="";
          searchLocal("");
        }
        return;
      }
      const back=!$("closeFamilySearch").hidden ? $("closeFamilySearch") :
        !$("familyResults").hidden ? $("backFamilySearch") :
        !$("closeShelfSearch").hidden ? $("closeShelfSearch") :
        !$("findBooks").hidden ? $("findBooks") : null;
      if(back){event.preventDefault();back.click();}
    });
    $("familySearchForm").onsubmit=event=>{
      event.preventDefault();
      const term=$("familyQuery").value.trim();
      if(localMedia()){
        input.blur();
        searchLocal(term);
        return;
      }
      if(!term){$("familyQuery").focus();return;}
      action(async()=>{
        if($("familyResults").hidden){
          mediaOrigin=media && {
            ...media,top:media.shortcutY ?? window.scrollY,offset:media.film ? 0 : soundLibrary.offset()
          };
          origin=document.body.dataset.panel==="collection" ? collection :
            $("navigation").querySelector('[aria-current="page"]')?.dataset.view || "shelf";
          const label=origin==="shelf" && searchingShelf ? "书架" : originButton()?.textContent || "首页";
          $("backFamilySearch").replaceChildren(room.icon("left"),document.createTextNode("返回"+label));
        }
        $("familyQuery").blur();
        await leaveVideo();
        clearTimeout(scanTimer);
        reading=null;
        panel("familyResults");
        input.value=term;
        window.scrollTo(0,0);
        find(term);
      });
    };
  }
  return {init,reset,enterSpace,switchSpace,panelChanged,mediaChanged,back,bookScope,widen,playback,fullShelf,scoped:()=>collection==="shelf" && !!searchingShelf,leaveShelf(){searchingShelf=false;priorPick=null;}};
})();
