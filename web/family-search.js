"use strict";

const familySearch = (() => {
  const names = {books:"书籍", comics:"漫画", videos:"影视", music:"音乐", audiobooks:"有声书", nas:"家庭存储文件",nasworks:"家庭存储作品"};
  const types = {book:"电子书", comic:"合集", film:"影片", series:"剧集", episode:"单集", album:"专辑", track:"歌曲", audiobook:"整本", chapter:"章节",nasfile:"存储文件",naswork:"作品"};
  let query = "", request = null, lastButton = null, origin = "shelf";

  let searchingShelf=false, returnY=0, refreshLast=null;
  const art={books:"library",comics:"shelf",videos:"videos",music:"music",audiobooks:"headset",nas:"folder",nasworks:"grid"};
  function reset() {
    searchingShelf=false;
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
    if(!shelf)searchingShelf=false;
    const local=document.body.dataset.panel==="collection" && !$("books").hidden &&
      (!shelf || shelfSelection.active || searchingShelf || !!$("search").value);
    const scoped=shelf && local && !shelfSelection.active;
    const panel=document.body.dataset.panel;
    const switchable=panel==="familyResults" ? origin==="shelf" :
      panel==="collection" && shelf && !$("books").hidden && !shelfSelection.active;
    $("searchScope").hidden=!switchable;
    $("findOnShelf").setAttribute("aria-pressed",String(scoped));
    $("scopeFamily").setAttribute("aria-pressed",String(!scoped));
    $("familyQuery").placeholder=switchable ? "搜索家庭库" : "搜索书籍、影视、音乐或有声书";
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
  function row(hit,kind,index,offset=0) {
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
  function cancelShelf(){
    searchingShelf=false;
    $("search").value=$("familyQuery").value="";
    drawBooks();
    window.scrollTo(0,0);
  }
  function widen(){
    if (busy || shelfSelection.active)return;
    const term=$("search").value.trim();
    if(collection==="shelf"){
      if(!term)cancelShelf();
    }else{
      $("bookFind").hidden=true;
      $("findBooks").hidden=false;
      $("roomBar").classList.remove("bookLookup");
    }
    $("familyQuery").value=term;
    if(term)$("familySearchForm").requestSubmit();
    else $("familyQuery").focus();
  }
  function init(){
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
      originButton()?.click();
    };
    $("findOnShelf").onclick=()=>{
      if(busy)return;
      if(!$("bookFind").hidden){$("search").focus();return;}
      const term=$("familyQuery").value;
      action(async()=>{
        searchingShelf=true;
        $("search").value=term;
        if(!$("familyResults").hidden)await loadCollection("shelf");
        else drawBooks();
        window.scrollTo(0,0);
        $("search").focus();
      });
    };
    $("scopeFamily").onclick=()=>{
      if($("bookFind").hidden)$("familyQuery").focus();
      else widen();
    };
    $("closeShelfSearch").onclick=()=>{
      cancelShelf();
      $("findOnShelf").focus({preventScroll:true});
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
      if(event.key!=="Escape" || event.isComposing || event.defaultPrevented ||
         document.querySelector("dialog[open],.flyout[open],#moreViews[aria-expanded=true]"))return;
      const back=!$("familyResults").hidden ? $("backFamilySearch") :
        !$("findBooks").hidden ? $("findBooks") : null;
      if(back){event.preventDefault();back.click();}
    });
    $("familySearchForm").onsubmit=event=>{
      event.preventDefault();
      const term=$("familyQuery").value.trim();
      if(!term){$("familyQuery").focus();return;}
      action(async()=>{
        if($("familyResults").hidden){
          origin=$("navigation").querySelector('[aria-current="page"]')?.dataset.view || "shelf";
          const label=origin==="shelf" && searchingShelf ? "书架" : originButton()?.textContent || "首页";
          $("backFamilySearch").replaceChildren(room.icon("left"),document.createTextNode("返回"+label));
        }
        $("familyQuery").blur();
        await leaveVideo();
        clearTimeout(scanTimer);
        reading=null;
        panel("familyResults");
        window.scrollTo(0,0);
        find(term);
      });
    };
  }
  return {init,reset,panelChanged,back,bookScope,widen,scoped:()=>searchingShelf,leaveShelf(){searchingShelf=false;}};
})();
