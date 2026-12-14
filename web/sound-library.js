"use strict";

const soundLibrary=(()=>{
  const covers=mediaThumbnails(id=>"/audio-covers/"+id,".soundArt");
  const tabs=[["albums","专辑"],["favorites","收藏"],["playlists","歌单"],["queue","队列"]];
  const books=[["all","全部"],["listening","在听"],["finished","已听完"]];
  const queries=["",""];
  let music=false, pane="all", recent=null, current=null, selection=null, epoch=0;
  let refreshTimer;
  const library=()=>!music || pane==="albums";
  const submitted=()=>queries[Number(music)];
  const actionLabel=(item,isMusic=music)=>isMusic ?
    item.finished?"重播专辑":item.playNext?"播放下一首":item.lastTrack?"继续收听":"播放专辑" :
    item.finished?"重听本章":item.playNext?"播放下一章":item.lastAvailable?"继续收听":"开始收听";
  const normalize=s=>s.normalize("NFKC").trim().toLocaleLowerCase();

  function artwork(item,isMusic=music,cache=covers) {
    const box=element("span","","soundArt");
    box.setAttribute("aria-hidden","true");
    let hash=0;
    for (const c of item.id) hash=(hash*31+c.charCodeAt(0))>>>0;
    box.dataset.tone=String(hash%6);
    box.toggleAttribute("data-story",!isMusic);
    if (isMusic) box.append(element("span","","grooves"));
    else box.append(element("span",item.title,"storyName"),room.icon("headset"));
    cache.observe(box,item.id);
    return box;
  }
  function close(){
    selection=null;
    if ($("soundWork").open) $("soundWork").close();
    covers.detach($("soundInfo"));
    for (const id of ["soundTracks","soundInfo","trackNotice","soundName"]) $(id).replaceChildren();
    $("soundFind").value="";
    $("locateSound").onclick=null;
    $("soundFind").oninput=null;
  }
  function leave(){
    ++epoch;
    clearTimeout(refreshTimer);
    close();
    covers.clear();
    $("soundOptions").open=false;
    $("audioUpload").open=false;
    recent=null;
    $("soundRecent").replaceChildren();
    $("soundRecent").hidden=true;
  }
  function reset(){
    leave();
    queries.fill("");
    current=null;
    music=false;
    pane="all";
    $("soundTabs").replaceChildren();
  }
  function playback(state) {
    const changed=current?.key!==state?.key || current?.failed!==state?.failed || current?.music!==state?.music;
    const stopped=!state && current?.music===music && !$("audioBooks").hidden;
    current=state;
    if(changed && !$("audioBooks").hidden) visibility();
    if(stopped)refreshRecent();
  }
  function refreshRecent(){
    clearTimeout(refreshTimer);
    const view=epoch;
    refreshTimer=setTimeout(async()=>{
      if(view!==epoch || !token || current || !library() || $("audioBooks").hidden || document.hidden)return;
      try {
        // Don't discard additional album pages or close an open track browser.
        if(!music && !selection && !$("audioUpload").open && !busy)await load();
        else if(!submitted()){
          const history=await api("/home");
          if(view!==epoch || current || !library())return;
          resume(history.audio.find(a=>a.music===music));
          visibility();
        }
      } catch(e) {
        if(view===epoch)notice(e.message,true);
      }
    },350);
  }
  function visibility(){
    $("soundRecent").hidden=!recent || !library() || !!submitted() || pane==="finished" ||
      (current?.music===music && !current.failed);
    $("musicLists").hidden=library();
    $("musicSearch").hidden=$("audioList").hidden=!library();
    for(const b of $("soundTabs").children)b.setAttribute("aria-pressed",String(b.dataset.pane===pane));
  }
  function resume(item){
    const host=$("soundRecent");
    covers.detach(host);
    host.replaceChildren();
    recent=item;
    if(!item)return;
    const line=element("span","","resumeCopy");
    const info=music?[item.artist,item.album].filter(Boolean).join(" · "):item.title;
    const time=item.durationMs ? clockTime(item.positionMs)+" / "+clockTime(item.durationMs) : "下一章";
    line.append(element("small",item.queue?"继续播放队列":"继续收听"),
      element("strong",music?item.title:item.album),element("span",info),element("small",time));
    if(item.durationMs){
      const meter=element("progress","");
      meter.max=item.durationMs;
      meter.value=item.positionMs;
      line.append(meter);
    }
    const play=button("",()=>listening.openHome(item,"library"),"soundResume");
    play.setAttribute("aria-label","继续收听《"+item.title+"》");
    const icon=element("span","","resumeIcon");
    icon.append(room.icon("play"));
    play.append(artwork({id:item.id,title:item.album}),line,icon);
    host.append(play);
  }

  function position(item,isMusic=music){
    if(item.finished)return "已听完";
    if(item.playNext)return (isMusic?"下一首":"下一章")+" · "+item.playNext;
    if(item.missing || (!isMusic && item.lastChapter && !item.lastAvailable))return "上次收听的"+(isMusic?"歌曲":"章节")+"暂缺";
    const last=isMusic?item.lastTrack:item.lastChapter;
    return last ? last+" · "+clockTime(item.positionMs) : "";
  }
  function tile(item){
    const card=element("article","","soundTile");
    const count=music?item.tracks:item.chapters;
    const note=element("p",[music && item.artist,count+(music?" 首":" 章")].filter(Boolean).join(" · "),"soundNote");
    const title=element("h2",item.title);
    title.title=item.title;
    const copy=element("div","","soundCopy");
    copy.append(title,note);
    const where=position(item);
    if (where) {
      const text=element("p",where,"soundWhere");
      text.title=where;
      copy.append(text);
    }
    const art=button("",()=>details(item),"soundCover");
    const name=music?"查看曲目":"查看章节";
    art.setAttribute("aria-label",name+"《"+item.title+"》");
    art.append(artwork(item));
    const tools=element("div","","soundButtons");
    const browse=button(name,()=>details(item),"browseTracks");
    browse.setAttribute("aria-label",name);
    const play=button("",()=>listening.open(item),"playSound");
    play.setAttribute("aria-label",actionLabel(item)+"《"+item.title+"》");
    play.title=actionLabel(item);
    play.append(room.icon("play"));
    if(count)tools.append(play,browse);
    else {
      art.disabled=true;
      tools.append(element("small","原文件暂缺"));
    }
    card.append(art,copy,tools);
    for(const song of item.matches || [])card.append(button("播放《"+song.title+"》",()=>listening.open(item,song.id),"matchedSong"));
    return card;
  }

  function rowControls(row,track,item){
    const more=element("details","","songOptions");
    const toggle=element("summary","更多");
    toggle.setAttribute("aria-label",track.title+"的操作");
    const buttons=element("div","","rowButtons");
    more.append(toggle,buttons);
    more.ontoggle=()=>{
      if(!more.open || buttons.childElementCount)return;
      $("trackNotice").textContent="";
      musicLists.controls(buttons,track);
      if(item)buttons.append(button("曲目资料",()=>trackMetadata.open(track,async()=>{
        await musicLists.refresh();
        if (submitted()) { close(); await show(true); }
        else if(selection===item)await details(item);
      })));
    };
    row.append(more);
  }
  async function details(item,search=null){
    const key=epoch, account=token;
    const isMusic=search?.music ?? music;
    const [data]=await Promise.all([
      api(isMusic?"/music/albums/"+item.id:"/audiobooks/"+item.id+"/chapters"),
      isMusic && search ? musicLists.refresh() : null
    ]);
    if(key!==epoch || account!==token)return;
    const tracks=isMusic?data.tracks:data.chapters;
    if(search){
      const sound=search.sync(data.listen || item);
      const done=sound.durationMs>0 && sound.positionMs===sound.durationMs && sound.lastId;
      item={...sound,lastTrack:sound.lastTitle,lastChapter:sound.lastTitle,
        lastAvailable:!!sound.lastId,finished:!!done && !sound.nextId,playNext:done && sound.nextTitle};
      if(!tracks.length || (search.track && !tracks.some(t=>t.id===search.track)))
        throw Error("曲目或章节已移出当前库，请重新搜索。");
    }
    close();
    selection=item;
    const last=tracks.findIndex(t=>t.id===item.lastId);
    const panel=$("soundWork"), host=$("soundInfo"), list=$("soundTracks"), input=$("soundFind");
    $("soundName").textContent=item.title;
    const start=id=>{
      close();
      if(search)return search.play(id);
      return listening.open(item,id,"library",isMusic);
    };
    const info=element("div","","soundSynopsis");
    info.append(element("strong",[isMusic && item.artist,tracks.length+(isMusic?" 首歌曲":" 章")].filter(Boolean).join(" · ")));
    if(position(item,isMusic))info.append(element("p",position(item,isMusic)));
    const play=button(actionLabel(item,isMusic),()=>start(),"primary");
    play.prepend(room.icon("play"));
    info.append(play);
    if(!isMusic && item.finished && last!==0)info.append(button("从头听",()=>start(tracks[0].id)));
    host.append(artwork(item,isMusic),info);
    input.placeholder=isMusic?"查找歌曲或艺人":"输入章节名或序号";
    const term=normalize(submitted());
    if(!search && term && !normalize(item.title).includes(term) && !isMusic)input.value=submitted();
    function draw(focus=-1){
      const word=normalize(input.value);
      const serial=/^\d+$/.test(word)?Number(word):null;
      const indices=[];
      for(const [i,t] of tracks.entries()){
        if(!word || (serial!=null ? i+1===serial : normalize([t.title,t.artist,t.releaseTitle].filter(Boolean).join(" ")).includes(word)))indices.push(i);
      }
      list.replaceChildren();
      $("trackNotice").textContent=indices.length?"":"没有符合条件的曲目或章节。";
      let shown=0;
      function append(limit=50){
        list.querySelector(".moreTracks")?.remove();
        const end=Math.min(indices.length,shown+limit);
        for(;shown<end;shown++){
          const i=indices[shown], t=tracks[i];
          const row=element("li","","soundRow");
          const jump=button("",()=>start(t.id),"soundJump");
          if(t.id===search?.track)jump.dataset.match="";
          const number=(t.disc>1?t.disc+".":"")+(t.track || i+1);
          const desc=element("span","");
          desc.append(element("strong",t.title));
          if(isMusic){
            const text=[t.artist,t.releaseTitle!==item.title && t.releaseTitle,t.releaseDate].filter(Boolean).join(" · ");
            if(text)desc.append(element("small",text));
          }
          if(i===last){
            jump.setAttribute("aria-current","true");
            desc.append(element("small","上次收听 · "+clockTime(item.positionMs)));
          }
          jump.append(element("span",String(number),"trackNo"),desc);
          row.append(jump);
          if(isMusic)rowControls(row,t,search?null:item);
          list.append(row);
        }
        if(shown<indices.length){
          const more=element("li","","moreTracks");
          more.append(button("显示更多",()=>append()));
          list.append(more);
        }
      }
      append(Math.max(50,focus+1));
      if(focus>=0){
        const active=list.children[focus]?.querySelector(".soundJump");
        active?.focus({preventScroll:true});
        active?.scrollIntoView({block:"center"});
      }
    }
    $("locateSound").hidden=last<0;
    $("locateSound").onclick=()=>{input.value="";draw(last);};
    input.oninput=()=>draw();
    panel.showModal();
    panel.scrollTop=0;
    draw(search?.track ? tracks.findIndex(t=>t.id===search.track) : -1);
  }

  async function load(offset=0){
    const key=++epoch, login=token;
    const q=submitted();
    const path=music?"/music/albums?"+new URLSearchParams({q,offset}):"/audiobooks?"+new URLSearchParams({q});
    const [catalog,history]=await Promise.all([api(path),offset||q||!library()?null:api("/home").catch(()=>null)]);
    if(key!==epoch || login!==token)return;
    $("scanAudio").hidden=$("addSound").hidden=!user.admin || !catalog.configured;
    await audioUploads.show(music,user.admin && catalog.configured);
    if(key!==epoch || login!==token)return;
    const list=$("audioList");
    if(!offset) {
      covers.detach(list);
      list.replaceChildren();
      resume(history?.audio.find(a=>a.music===music));
    }else $("musicMore")?.remove();
    const items=music?catalog.albums:catalog.books.filter(b=>pane==="all" ||
      (pane==="finished" ? b.finished : b.lastAvailable && !b.finished));
    for(const item of items)list.append(tile(item));
    if(music && catalog.next!=null){
      const more=button("更多专辑",()=>load(catalog.next));
      more.id="musicMore";
      list.append(more);
    }
    if(!list.childElementCount){
      const message=!catalog.configured?"请先配置音频目录。":q?"没有找到匹配的内容。":
        pane==="finished"?"还没有听完的书。":pane==="listening"?"暂无在听的书。":
        music?"音乐库暂无曲目。":"有声书库暂无内容。";
      list.append(element("p",message+(user.admin && catalog.configured && !q && (music || pane==="all")?" 可上传音频，或在「…」里扫描目录。":""),"empty"));
    }
    visibility();
  }

  async function change(key){
    pane=key;
    close();
    if(music)await musicLists.choose(pane);
    if(library())await load();
    visibility();
  }
  async function show(mode){
    const opening=$("audioBooks").hidden || mode!==music;
    if(opening){
      leave();
      music=mode;
      pane=music?"albums":"all";
      $("musicQuery").value=submitted();
      $("audioScanInfo").textContent="";
      const name=music?"音乐":"有声书";
      $("audioBooks").dataset.view=music?"music":"audioBooks";
      $("audioLibraryTitle").textContent=name;
      $("offlineAudioLink").href="/offline/?media="+(music?"music":"audiobook");
      $("scanAudio").textContent="扫描"+name+"目录";
      $("musicQuery").placeholder=music?"歌曲、艺人或专辑":"书名或章节名";
      $("soundTabs").replaceChildren(...(music?tabs:books).map(([key,title])=>{
        const tab=button(title,()=>change(key));
        tab.dataset.pane=key;
        return tab;
      }));
    }
    if(music)await musicLists.choose(pane);
    await load();
    if(!token)return;
    panel("audioBooks");
    if(opening)window.scrollTo(0,0);
  }

  function init(){
    document.addEventListener("visibilitychange",()=>{
      if(!document.hidden && !$("audioBooks").hidden)refreshRecent();
    });
    $("musicSearch").onsubmit=e=>{
      e.preventDefault();
      action(()=>{ queries[Number(music)]=$("musicQuery").value.trim();return load(); });
    };
    $("musicQuery").onsearch=()=>{if(!$("musicQuery").value && submitted())$("musicSearch").requestSubmit();};
    $("closeSound").onclick=close;
    $("soundWork").onclose=()=>{if(!$("soundWork").open)close();};
    $("addSound").onclick=()=>{
      const upload=$("audioUpload");
      upload.open=!upload.open;
      $("addSound").setAttribute("aria-expanded",String(upload.open));
      if(upload.open)upload.scrollIntoView({block:"nearest"});
    };
    $("audioUpload").addEventListener("toggle",()=>$("addSound").setAttribute("aria-expanded",String($("audioUpload").open)));
    $("scanAudio").addEventListener("click",()=>{$("soundOptions").open=false;});
  }
  return {init,reset,leave,show,playback,artwork,details};
})();
