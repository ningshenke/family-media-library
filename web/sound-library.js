"use strict";

const soundLibrary=(()=>{
  const cards=new Map();
  const covers=mediaThumbnails(id=>"/audio-covers/"+id,".soundArt");
  const songCovers=mediaThumbnails(id=>"/audio-tracks/"+id+"/cover",".soundArt");
  const tabs=[["albums","专辑"],["songs","歌曲"],["artists","艺人"],["favorites","收藏"],["playlists","歌单"],["queue","队列"]];
  const books=[["all","全部"],["listening","在听"],["finished","已听完"]];
  const queries=["","","",""];
  let music=false, pane="all", recent=null, current=null, selection=null, epoch=0;
  let refreshTimer,cancelArtist,loadedOffset=0;
  const artists=()=>music && pane==="artists";
  const songs=()=>music && pane==="songs";
  const library=()=>!music || pane==="albums" || artists() || songs();
  const querySlot=()=>songs()?3:artists()?2:Number(music);
  const submitted=()=>queries[querySlot()];
  function lookup(){
    const name=artists()?"艺人":songs()?"歌曲":music?"音乐":"有声书";
    const hint=artists()?"查找艺人":music?"歌曲、艺人或专辑":"书名或章节名";
    return {name,hint,pane,term:submitted(),local:library()};
  }
  async function search(term){
    queries[querySlot()]=term;
    if(songs()){
      // A pending or failed search must not leave the previous queue scope playable.
      const list=$("audioList");
      songCovers.detach(list);
      list.replaceChildren();
      const account=token;
      try {await load();}
      catch(e){
        if(token!==account || !songs() || submitted()!==term)return;
        const empty=element("div","","empty");
        empty.append(element("p",e.message),button("重试搜索",()=>search(term)));
        list.append(empty);
      }
    }else await load();
  }
  const actionLabel=(item,isMusic=music)=>isMusic ?
    item.missing?"从头播放":item.finished?"重播专辑":item.playNext?"播放下一首":item.lastTrack?"继续收听":"播放专辑" :
    item.finished?"重听本章":item.playNext?"播放下一章":item.lastAvailable?"继续收听":"开始收听";
  const normalize=s=>s.normalize("NFKC").trim().toLocaleLowerCase();

  function artwork(item,isMusic=music,cache=covers) {
    const box=element("span","","soundArt");
    box.setAttribute("aria-hidden","true");
    let hash=0;
    for (const c of item.id) hash=(hash*31+c.charCodeAt(0))>>>0;
    box.dataset.tone=String(hash%6);
    box.toggleAttribute("data-story",!isMusic);
    if (isMusic) box.append(element("span","","grooves"),element("span",item.title,"recordName"));
    else box.append(element("span",item.title,"storyName"),room.icon("headset"));
    cache.observe(box,item.id);
    return box;
  }
  function close(keepOpen=false){
    cancelArtist?.();
    cancelArtist=null;
    selection=null;
    songCovers.detach($("soundInfo"));
    songCovers.detach($("soundTracks"));
    if (!keepOpen && $("soundWork").open) $("soundWork").close();
    covers.detach($("soundInfo"));
    for (const id of ["soundTracks","soundInfo","trackNotice","soundName"]) $(id).replaceChildren();
    $("soundWork").querySelector(".chapterIndex")?.remove();
    $("soundTracks").classList.remove("chapterGrid");
    $("soundFind").value="";
    $("locateSound").onclick=null;
    $("soundFind").oninput=null;
  }
  function leave(){
    ++epoch;
    clearTimeout(refreshTimer);
    close();
    cards.clear();
    covers.clear();
    songCovers.clear();
    $("soundOptions").open=false;
    $("audioUpload").open=false;
    recent=null;
    $("soundRecent").replaceChildren();
    $("soundRecent").hidden=true;
  }
  function reset(){
    leave();
    queries.fill("");
    panes.clear();
    $("listenRetry")?.remove();
    songSort="title";shownSongs=0;
    $("audioList").replaceChildren();
    current=null;
    music=false;
    pane="all";
    $("soundTabs").replaceChildren();
  }
  function playback(state) {
    const changed=current?.key!==state?.key || current?.failed!==state?.failed || current?.music!==state?.music;
    const stopped=!state && current?.music===music && !$("audioBooks").hidden;
    const songChanged=current?.chapter!==state?.chapter || changed;
    const previous=current;
    current=state;
    if(previous?.work && (previous.work!==state?.work || changed)){
      const card=cards.get(previous.work);
      card?.paint();
      card?.refresh();
    }
    if(state?.work && (songChanged || previous?.playing!==state.playing ||
       previous?.duration!==state.duration || Math.floor(previous?.position/1000)!==Math.floor(state.position/1000)))
      cards.get(state.work)?.paint();
    if(songChanged)markCurrent();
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
        else if(!submitted() && !songs()){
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
    $("soundRecent").hidden=!recent || songs() || artists() || !library() || !!submitted() || pane==="finished" ||
      (current?.music===music && !current.failed);
    $("musicLists").hidden=library();
    $("audioList").hidden=!library();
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
    const sleeve=element("span","","resumeCover");
    sleeve.append(artwork({id:item.id,title:item.album}));
    play.append(sleeve,line,icon);
    host.append(play);
  }

  function position(item,isMusic=music){
    if(item.finished)return "已听完";
    if(item.playNext)return (isMusic?"下一首":"下一章")+" · "+item.playNext;
    if(item.missing || (!isMusic && item.lastChapter && !item.lastAvailable))return "上次收听的"+(isMusic?"歌曲":"章节")+"暂缺";
    const last=isMusic?item.lastTrack:item.lastChapter;
    return last ? last+" · "+clockTime(item.positionMs) : "";
  }
  function withProgress(item,summary){
    if(!summary)return item;
    const done=summary.durationMs>0 && summary.positionMs===summary.durationMs && summary.lastId;
    return {...item,...summary,lastTrack:summary.lastTitle,lastChapter:summary.lastTitle,
      lastAvailable:!!summary.lastId,finished:!!done && !summary.nextId,playNext:done && summary.nextTitle};
  }
  function tile(item){
    const album=music;
    const card=element("article","","soundTile");
    const count=album?item.tracks:item.chapters;
    const note=element("p",[album && item.artist,count+(album?" 首":" 章")].filter(Boolean).join(" · "),"soundNote");
    note.title=note.textContent;
    const title=element("h2",item.title);
    title.title=item.title;
    const copy=element("div","","soundCopy");
    const where=element("p","","soundWhere");
    where.id="soundWhere-"+item.id;
    note.id="soundNote-"+item.id;
    const meter=element("progress","","soundMeter");
    meter.setAttribute("aria-label",album?"当前歌曲进度":"当前章节进度");
    copy.append(title,note,where);
    const art=button("",()=>details(item),"soundCover");
    const name=(album?"查看曲目":"查看章节")+"《"+item.title+"》";
    art.setAttribute("aria-label",name);
    art.setAttribute("aria-haspopup","dialog");
    art.setAttribute("aria-describedby",note.id+" "+where.id);
    art.title=name;
    art.append(artwork(item));
    const entry=element("div","","soundEntry");
    entry.append(art,copy);
    card.append(entry);
    if(!count){
      art.disabled=true;
      note.textContent="原文件暂缺";
      where.hidden=true;
      return card;
    }
    const play=button("",()=>listening.openSearch({id:item.id,type:album?"album":"audiobook"},"library"),"playSound");
    play.setAttribute("aria-describedby",where.id);
    const glyph=element("span","","playDisc");
    glyph.append(room.icon("play"),room.icon("headset"));
    play.append(glyph);
    entry.append(play);
    if(album)art.append(meter);
    else copy.append(meter);
    for(const song of item.matches || []){
      const hit=button("",()=>listening.openSearch({id:song.id,parent:item.id,type:"track"},"library"),"matchedSong");
      hit.setAttribute("aria-label","播放《"+song.title+"》");
      hit.append(room.icon("play"),element("span",song.title));
      card.append(hit);
    }

    // Only repaint the active work. Keep the same buttons and focus when
    // playback advances, and ignore old responses after a rescan or sign-out.
    let generation=0;
    const record={paint,refresh};
    cards.set(item.id,record);
    paint();
    return card;
    function paint(summary){
      if(summary)item=withProgress(item,summary);
      const live=nowPlaying.matchesTrack(item.id);
      const elapsed=live ? current.position : item.positionMs;
      const duration=live ? current.duration : item.durationMs;
      const label=live ? "打开播放器" : actionLabel(item,album);
      const status=live ? current.playing?"正在播放":"已暂停" : "";
      const text=live ? [status,current.title].filter(Boolean).join(" · ") : position(item,album);
      card.toggleAttribute("data-current",live);
      play.title=label;
      play.setAttribute("aria-label",label+"《"+item.title+"》");
      where.hidden=!text;
      if(where.title!==text){
        where.title=text;
        where.textContent=text;
        if(!live && item.durationMs>0 && !item.missing && !item.playNext && !item.finished &&
           (album ? item.lastTrack : item.lastAvailable)){
          const part=element("span",album?item.lastTrack:item.lastChapter,"soundPart");
          where.replaceChildren(part,element("span",clockTime(elapsed),"soundElapsed"));
        }
      }
      meter.hidden=!(duration>0 && elapsed>0 && elapsed<duration) || (!live &&
        (item.missing || (!album && item.lastChapter && !item.lastAvailable)));
      if(!meter.hidden){
        meter.max=duration;meter.value=elapsed;
        meter.setAttribute("aria-valuetext",clockTime(elapsed)+" / "+clockTime(duration));
      }
    }
    async function refresh(){
      const seq=++generation;
      try{
        const summary=await api("/audio-works/"+encodeURIComponent(item.id)+"/resume");
        if(cards.get(item.id)===record && seq===generation && !nowPlaying.matchesTrack(item.id))paint(summary);
      }catch{
        // Older hosts send progress with the next list or directory response.
      }
    }
  }

  const artistLabel=item=>item.name || "未标注艺人";
  function portrait(item) {
    const art=artwork({id:item.cover},true,songCovers);
    art.classList.add("portrait");
    art.replaceChildren(element("span",Array.from(item.name)[0] || "♪"));
    return art;
  }
  function artistTile(item){
    const row=element("article","","artistTile");
    const show=button("",()=>artistDetails(item),"artistBrowse");
    const name=artistLabel(item);
    show.setAttribute("aria-label","查看艺人「"+name+"」的歌曲");
    const copy=element("span","","artistCopy");
    const title=element("strong",name);
    title.title=name;
    copy.append(title,element("small",item.tracks+" 首歌曲 · "+item.albums+" 张专辑"));
    show.append(portrait(item),copy);
    const play=button("",()=>artistDetails(item,true),"playSound");
    play.append(room.icon("play"));
    play.setAttribute("aria-label","播放「"+name+"」"+(item.tracks>item.limit?"的前 "+item.limit+" 首":"的全部歌曲"));
    row.append(show,play);
    return row;
  }
  function markCurrent(){
    for(const b of document.querySelectorAll("#soundTracks [data-song],#audioList [data-song],#musicListTracks [data-song]")){
      if(current?.music && !current.failed && b.dataset.song===current.chapter)b.setAttribute("aria-current","true");
      else b.removeAttribute("aria-current");
    }
  }
  async function artistDetails(item,quick=false){
    // Reuse the album dialog. Its queued close event would otherwise cancel
    // the pending artist request on slower connections.
    close(true);
    selection=item;
    const login=token, key=epoch;
    const panel=$("soundWork"), host=$("soundInfo"), list=$("soundTracks"), input=$("soundFind");
    const info=element("div","","soundSynopsis"), count=element("strong","");
    const choose=element("select","");
    choose.setAttribute("aria-label","按专辑筛选");
    choose.onchange=()=>refresh();
    const pages=element("div","","artistPages");
    const play=button("全部播放",()=>start(),"primary");
    play.disabled=true;
    count.textContent="正在查找歌曲…";
    choose.hidden=pages.hidden=true;
    info.append(count,play);
    host.append(portrait(item),info);
    $("soundName").textContent=artistLabel(item);
    $("locateSound").hidden=true;
    panel.classList.add("artistDetail");
    input.placeholder="查找歌曲或专辑";
    input.maxLength=150;
    $("soundTracks").before(choose,pages);
    input.oninput=()=>refresh(0,180);
    let scope, timer, pending;
    cancelArtist=()=>{
      clearTimeout(timer);
      pending?.abort();
      choose.remove();
      pages.remove();
      input.removeAttribute("maxlength");
      panel.classList.remove("artistDetail");
    };
    function active(){
      return selection===item && key===epoch && login===token;
    }
    function start(t){
      if(!active() || !scope)return;
      const artist=scope;
      close();
      if(t && nowPlaying.matchesTrack(t.book,t.id))return listening.openSearch({parent:t.book,id:t.id,type:"track"},"library");
      return listening.openQueue({artist,track:t?.id});
    }
    function draw(data,filter){
      const {albums,tracks,total,limit,snapshot}=data;
      scope={...filter,snapshot};
      const names=new Map();
      for(const album of albums)names.set(album.title,(names.get(album.title)||0)+1);
      const originals=new Map(albums.map(a=>[a.id,a.title]));
      const credited=album=>album.title+(names.get(album.title)>1 && album.artist?" · "+album.artist:"");
      const versions=new Map(),labels=new Map(),totals=new Map();
      for(const album of albums)totals.set(credited(album),(totals.get(credited(album))||0)+1);
      choose.replaceChildren(new Option("全部专辑 · "+albums.length,""));
      for(const album of albums){
        const title=credited(album),n=(versions.get(title)||0)+1;
        versions.set(title,n);
        const label=title+(totals.get(title)>1?" 〔"+n+"〕":"");
        labels.set(album.id,label);
        choose.append(new Option(label+" · "+album.count+" 首",album.id));
      }
      choose.value=filter.book;
      choose.hidden=albums.length<2 && !filter.book;
      count.textContent=total+" 首歌曲"+(filter.book || filter.q?"":" · "+albums.length+" 张专辑");
      play.replaceChildren(room.icon("play"),total>limit?"播放本组":filter.q || filter.book?"播放所选":"全部播放");
      play.disabled=!total;
      const offset=filter.offset;
      pages.hidden=total<=limit;
      pages.replaceChildren();
      if(!pages.hidden){
        const back=button("上一组",()=>refresh(offset-limit));
        const next=button("下一组",()=>refresh(offset+limit));
        back.disabled=!offset;
        next.disabled=offset+limit>=total;
        pages.append(back,element("span",(offset+1)+"–"+(offset+tracks.length)+" / "+total),next);
      }
      $("trackNotice").textContent=total?"":albums.length?"没有找到匹配的歌曲。":"艺人曲目已变化，请返回重新选择。";
      let shown=0;
      function append(){
        list.querySelector(".moreTracks")?.remove();
        const end=Math.min(tracks.length,shown+50);
        for(;shown<end;shown++){
          const t=tracks[shown], row=element("li","","soundRow");
          const jump=button("",()=>start(t),"soundJump");
          jump.dataset.song=t.id;
          const copy=element("span","");
          const number=t.track?(t.disc>1?t.disc+".":"")+String(t.track).padStart(2,"0"):"";
          const album=labels.get(t.book);
          const details=[number,album,t.album!==originals.get(t.book) && t.album,t.date].filter(Boolean).join(" · ");
          copy.append(element("strong",t.title),element("small",details));
          jump.title=t.title+" · "+details;
          jump.append(artwork(t,true,songCovers),copy);
          row.append(jump);
          rowControls(row,t,item);
          list.append(row);
        }
        if(shown<tracks.length){
          const more=element("li","","moreTracks");
          more.append(button("显示更多歌曲",append));
          list.append(more);
        }
        markCurrent();
      }
      append();
    }
    function refresh(offset=0,delay=0){
      clearTimeout(timer);
      pending?.abort();
      const next=pending=new AbortController();
      scope=null;
      play.disabled=true;
      pages.hidden=true;
      songCovers.detach(list);
      list.replaceChildren();
      $("trackNotice").textContent="正在查找歌曲…";
      timer=setTimeout(async()=>{
        if(!active())return;
        const filter={name:item.name,book:choose.value,q:input.value.trim(),offset};
        try {
          const data=await api("/music/artists/tracks?"+new URLSearchParams(filter),"GET",undefined,next.signal);
          if(!active() || next.signal.aborted)return;
          draw(data,filter);
          panel.scrollTop=0;
        }catch(e){
          if(active() && !next.signal.aborted)$("trackNotice").textContent=e.message;
        }
      },delay);
    }
    const filter={name:item.name,book:"",q:"",offset:0};
    try {
      const data=await api("/music/artists/tracks?"+new URLSearchParams(filter));
      if(!active())return;
      if(!data.total)throw Error("艺人曲目已变化，请刷新音乐库。");
      if(quick){
        scope={...filter,snapshot:data.snapshot};
        return start();
      }
      draw(data,filter);
      if(!panel.open)panel.showModal();
      panel.scrollTop=0;
    } catch(e) {
      if(active())close();
      throw e;
    }
  }

  let songSort="title",shownSongs=0;
  function songPage(data,filter,restoreCount){
    const {tracks,total,limit,snapshot}=data;
    const {q,offset}=filter;
    const list=$("audioList"), tools=element("div","","songTools");
    const songs={...filter,snapshot};
    const summary=element("span",total+" 首","songTotal");
    const play=button(total>limit?"播放本组":q?"播放结果":"全部播放",()=>start(),"primary");
    play.prepend(room.icon("play"));
    play.disabled=!tracks.length;
    const sort=element("select","");
    sort.id="songSort";
    sort.setAttribute("aria-label","歌曲排序");
    for(const [key,label] of [["title","按曲名"],["artist","按艺人"],["album","按专辑"]])
      sort.append(new Option(label,key));
    sort.value=filter.sort;
    sort.onchange=()=>action(async()=>{
      songSort=sort.value;
      try {await load();}
      catch(e){songSort=sort.value=filter.sort;throw e;}
    });
    tools.append(play,summary,sort);
    list.append(tools);
    const note=element("p","","songNotice");
    note.setAttribute("role","status");
    list.append(note);
    const group=element("div","","songGroup");
    if(total>limit){
      const back=button("上一组",()=>load(offset-limit));
      const next=button("下一组",()=>load(offset+limit));
      back.disabled=offset===0;
      next.disabled=offset+tracks.length>=total;
      group.append(back,element("span",(offset+1)+" – "+(offset+tracks.length)),next);
      list.append(group);
    }
    if(!tracks.length){
      const empty=element("div","","empty");
      empty.append(element("p",!data.configured?"请先配置音乐目录。":q?"没有找到匹配的歌曲。":"音乐库暂无歌曲。"));
      if(q)empty.append(button("查看全部歌曲",async()=>{await search("");familySearch.mediaChanged();}));
      list.append(empty);
      return;
    }
    async function start(t){
      if(!list.contains(tools))return;
      if(t && nowPlaying.matchesTrack(t.book,t.id))
        return listening.openSearch({parent:t.book,id:t.id,type:"track"},"library");
      try {await listening.openQueue({songs,track:t?.id});}
      catch(e){
        if(e.status!==409 || !list.contains(tools))throw e;
        note.replaceChildren(element("span",e.message),button("刷新歌曲",()=>load()));
        note.scrollIntoView({block:"nearest"});
      }
    }
    const chunk=48;
    shownSongs=0;
    function append(size){
      $("musicMore")?.remove();
      const end=Math.min(tracks.length,shownSongs+size);
      for(;shownSongs<end;shownSongs++){
        const t=tracks[shownSongs];
        const row=element("div","","songLine");
        const jump=button("",()=>start(t),"soundJump");
        jump.dataset.song=t.id;
        const text=element("span","");
        const label=[t.artist,t.album || t.original].filter(Boolean).join(" · ");
        text.append(element("strong",t.title),element("small",label));
        jump.title=[t.title,label,t.album!==t.original && t.original].filter(Boolean).join(" · ");
        jump.setAttribute("aria-label","播放《"+t.title+"》 · "+label);
        jump.append(artwork(t,true,songCovers),text);
        row.append(jump,musicLists.heart(t));
        rowControls(row,t,null,true);
        list.append(row);
      }
      if(shownSongs<tracks.length){
        const more=button("显示更多歌曲 · "+shownSongs+" / "+tracks.length,()=>{
          const before=shownSongs;
          append(chunk);
          const first=list.querySelectorAll(".soundJump")[before];
          first?.focus({preventScroll:true});
          first?.scrollIntoView({block:"nearest"});
        });
        more.id="musicMore";
        list.append(more);
      }
      markCurrent();
    }
    append(Math.max(chunk,restoreCount || 0));
  }

  function rowControls(row,track,item,inline=false){
    const more=element("details","","songOptions");
    const toggle=element("summary",inline?"":"更多");
    if(inline)toggle.append(room.icon("dots"));
    toggle.setAttribute("aria-label",track.title+"的操作");
    const buttons=element("div","","rowButtons");
    more.append(toggle,buttons);
    more.ontoggle=()=>{
      if(!more.open || buttons.childElementCount)return;
      $("trackNotice").textContent="";
      musicLists.controls(buttons,track,inline);
      if(inline){
        buttons.append(button("查看专辑",()=>details({id:track.book,title:track.original,artist:track.artist})));
        const feedback=element("div","","songFeedback");
        feedback.setAttribute("role","status");
        more.append(feedback);
      }
      if(item && !cancelArtist)buttons.append(button("查看艺人",()=>artistDetails({name:track.artist,cover:track.id})));
      if(item)buttons.append(button("曲目资料",()=>trackMetadata.open(track,async()=>{
        await musicLists.refresh();
        if (cancelArtist || submitted()) { close(); await show(true); }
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
    const summary=search ? search.sync(data.listen || item) : data.listen;
    if(summary){
      item=withProgress(item,summary);
      if(!search)cards.get(item.id)?.paint(summary);
    }
    if(!tracks.length || (search?.track && !tracks.some(t=>t.id===search.track)))
      throw Error("曲目或章节已移出当前库，请刷新列表。");
    close();
    selection=item;
    const last=tracks.findIndex(t=>t.id===item.lastId);
    const panel=$("soundWork"), host=$("soundInfo"), list=$("soundTracks"), input=$("soundFind");
    $("soundName").textContent=item.title;
    const start=id=>{
      close();
      if(search)return search.play(id);
      if(id)return listening.openSearch({id,parent:item.id,type:isMusic?"track":"chapter"},"library");
      return listening.open(item,undefined,"library",isMusic);
    };
    const info=element("div","","soundSynopsis");
    info.append(element("strong",[isMusic && item.artist,tracks.length+(isMusic?" 首歌曲":" 章")].filter(Boolean).join(" · ")));
    if(position(item,isMusic))info.append(element("p",position(item,isMusic)));
    const activeAlbum=!search && isMusic && current?.queue && nowPlaying.matchesTrack(item.id);
    const play=button(activeAlbum?"按专辑播放":actionLabel(item,isMusic),()=>start(),"primary");
    play.prepend(room.icon("play"));
    info.append(play);
    if(!isMusic && item.finished && last!==0)info.append(button("从头听",()=>start(tracks[0].id)));
    host.append(artwork(item,isMusic),info);
    input.placeholder=isMusic?"查找歌曲或艺人":"输入章节名或序号";
    const term=normalize(submitted());
    if(!search && term && !normalize(item.title).includes(term) && !isMusic)input.value=submitted();
    const longBook=!isMusic && tracks.length>=20;
    const indexBar=element("div","","chapterIndex");
    let grid=false;
    const focusAt=search?.track ? tracks.findIndex(t=>t.id===search.track) : -1;
    const anchor=focusAt>=0 ? focusAt : Math.max(0,item.playNext?last+1:last);
    const pageSize=50;
    let range=Math.floor(Math.min(anchor,tracks.length-1)/pageSize);
    if(longBook)list.before(indexBar);
    function chapterControls(){
      indexBar.replaceChildren();
      const group=element("select","");
      group.setAttribute("aria-label","目录序号范围");
      for(let from=0;from<tracks.length;from+=pageSize)
        group.append(new Option((from+1)+" – "+Math.min(from+pageSize,tracks.length),String(from/pageSize)));
      group.value=String(range);
      group.onchange=()=>{
        range=Number(group.value);
        draw();
        indexBar.querySelector("select").focus({preventScroll:true});
      };
      const toggle=button("",()=>{
        grid=!grid;
        draw(grid?-1:range*pageSize);
        if(grid)indexBar.querySelector("button").focus({preventScroll:true});
      },"chapterView");
      toggle.append(room.icon(grid?"list":"grid"),element("span",grid?"章节名":"按序号"));
      toggle.setAttribute("aria-label",grid?"按章节名浏览":"按目录序号选章");
      if(grid)indexBar.append(group);
      else indexBar.append(element("span","共 "+tracks.length+" 章"));
      indexBar.append(toggle);
    }
    function drawNumbers(){
      const from=range*pageSize;
      const end=Math.min(from+pageSize,tracks.length);
      const peek=element("span","","chapterPeek");
      const setPeek=i=>{peek.textContent=(i+1)+" · "+tracks[i].title;};
      const info=element("li","","chapterGuide");
      info.append(peek);
      list.append(info);
      setPeek(anchor>=from && anchor<end?anchor:from);
      for(let i=from;i<end;i++){
        const t=tracks[i], li=element("li","");
        const jump=button(String(i+1),()=>start(t.id),"chapterCell");
        const mark=i===last?"上次收听":item.playNext && i===last+1?"下一章":"";
        jump.title=t.title;
        jump.setAttribute("aria-label",["播放目录第 "+(i+1)+" 项",t.title,mark].filter(Boolean).join(" · "));
        if(i===last)jump.setAttribute("aria-current","true");
        if(mark)jump.append(element("small",mark));
        jump.onfocus=jump.onpointerenter=()=>setPeek(i);
        li.append(jump);
        list.append(li);
      }
    }
    function draw(focus=-1){
      const word=normalize(input.value);
      if(word)grid=false;
      if(longBook){
        indexBar.hidden=!!word;
        if(!word)chapterControls();
      }
      list.classList.toggle("chapterGrid",grid);
      list.replaceChildren();
      $("trackNotice").textContent="";
      if(grid)return drawNumbers();
      const serial=/^\d+$/.test(word)?Number(word):null;
      const indices=[];
      for(const [i,t] of tracks.entries()){
        if(!word || (serial!=null ? i+1===serial : normalize([t.title,t.artist,t.releaseTitle].filter(Boolean).join(" ")).includes(word)))indices.push(i);
      }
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
    $("locateSound").onclick=()=>{
      input.value="";
      range=Math.floor(last/pageSize);
      draw(last);
      if(grid)list.querySelector("[aria-current]")?.focus();
    };
    input.oninput=()=>draw();
    panel.showModal();
    panel.scrollTop=0;
    draw(focusAt);
  }

  async function load(offset=0,restoreCount=0){
    const key=++epoch, login=token;
    const q=submitted();
    const filter={q,offset,sort:songSort};
    const path=songs()?"/music/songs?"+new URLSearchParams(filter):music?(artists()?"/music/artists?":"/music/albums?")+new URLSearchParams({q,offset}):"/audiobooks?"+new URLSearchParams({q});
    const [catalog,history]=await Promise.all([api(path),offset||q||artists()||songs()||!library()?null:api("/home").catch(()=>null)]);
    if(key!==epoch || login!==token)return;
    $("scanAudio").hidden=$("addSound").hidden=!user.admin || !catalog.configured;
    await audioUploads.show(music,user.admin && catalog.configured);
    if(key!==epoch || login!==token)return;
    const list=$("audioList");
    loadedOffset=offset;
    if(!offset || songs()) {
      cards.clear();
      list.classList.toggle("songList",songs());
      list.classList.toggle("artistList",artists());
      songCovers.detach(list);
      covers.detach(list);
      list.replaceChildren();
      resume(history?.audio.find(a=>a.music===music));
    }else $("musicMore")?.remove();
    if(songs()){
      songPage(catalog,filter,restoreCount);
      visibility();
      return;
    }
    const items=artists()?catalog.artists:music?catalog.albums:catalog.books.filter(b=>pane==="all" ||
      (pane==="finished" ? b.finished : b.lastAvailable && !b.finished));
    for(const item of items)list.append(artists()?artistTile({...item,limit:catalog.limit}):tile(item));
    if(music && catalog.next!=null){
      const more=button(artists()?"更多艺人":"更多专辑",()=>load(catalog.next));
      more.id="musicMore";
      list.append(more);
    }
    if(!list.childElementCount && library()){
      if(!q && (pane==="albums" || pane==="all"))list.append(welcome(catalog.configured));
      else {
        const empty=element("div","","empty");
        empty.append(element("p",q?"没有找到匹配的内容。":pane==="finished"?"还没有听完的书。":
          pane==="listening"?"暂无在听的书。":"暂无艺人。"));
        if(q)empty.append(button("清除搜索",async()=>{await search("");familySearch.mediaChanged();}));
        else if(!music)empty.append(button("查看全部有声书",()=>change("all")));
        list.append(empty);
      }
    }
    visibility();
    return catalog.next;
  }

  // The two libraries share a player, never an upload destination or a filter.
  // Remember the last pane only during this visit to the listening screen.
  const panes=new Map();
  let startMode;
  function switchTo(mode){
    if(mode===music)return;
    panes.set(music,pane);
    return listening.show(mode,{pane:panes.get(mode)});
  }
  function back(){
    if($("soundOptions").open){
      $("soundOptions").open=false;
      $("soundOptions").querySelector("summary").focus({preventScroll:true});
    }else if($("audioUpload").open){
      $("audioUpload").open=false;
      $("addSound").focus({preventScroll:true});
    }else if(music!==startMode){
      action(()=>switchTo(startMode));
    }else return false;
    return true;
  }
  function switches(){
    const group=element("div");
    group.id="listenSwitch";
    group.setAttribute("role","group");
    group.setAttribute("aria-label","收听内容");
    for(const [key,label] of [["music","音乐"],["audioBooks","有声书"]]){
      const option=button(label,()=>switchTo(key==="music"));
      option.dataset.mode=key;
      option.setAttribute("aria-controls","audioBrowsing");
      group.append(option);
    }
    $("audioLibraryTitle").after(group);
  }
  function welcome(configured){
    const empty=element("section","","listenEmpty");
    const art=element("div","","listenArt");
    art.setAttribute("aria-hidden","true");
    art.append(element("span"),room.icon(music?"music":"headset"));
    const copy=element("div","","listenIntro");
    const title=music?"音乐库暂无曲目":"有声书库暂无内容";
    copy.append(element("h2",title));
    if(user.admin && configured){
      copy.append(element("p",music?"上传喜欢的歌曲，或扫描音乐目录，按专辑和艺人收听。":
        "上传同一本书的音频章节，或扫描有声书目录。下次从上次听到的位置继续。"));
      const actions=element("div","","listenActions");
      const add=element("button",music?"上传音乐":"上传章节","primary");
      add.onclick=()=>{if(!$("audioUpload").open)$("addSound").click();$("audioFolder").focus();};
      const scan=element("button","扫描目录");
      scan.onclick=()=>$("scanAudio").click();
      actions.append(add,scan);
      copy.append(actions);
    }else copy.append(element("p",user.admin?"请先配置音频目录。":"请联系家庭管理员添加"+(music?"音乐。":"有声书。")));
    empty.append(art,copy);
    return empty;
  }
  async function change(key){
    $("listenRetry")?.remove();
    pane=key;
    familySearch.mediaChanged();
    close();
    if(music)await musicLists.choose(pane);
    if(library())await load();
    visibility();
  }
  async function show(mode,restore){
    const entering=$("audioBooks").hidden;
    const opening=entering || mode!==music;
    if(entering){startMode=mode;panes.clear();}
    if(opening){
      leave();
      music=mode;
      pane=restore?.pane ?? (music?"albums":"all");
      if(restore?.local)queries[querySlot()]=restore.term;
      $("audioScanInfo").textContent="";
      const name=music?"音乐":"有声书";
      $("audioBooks").dataset.view=music?"music":"audioBooks";
      $("audioLibraryTitle").textContent=name;
      for(const option of $("listenSwitch").children)
        option.setAttribute("aria-pressed",String(option.dataset.mode===$("audioBooks").dataset.view));
      $("offlineAudioLink").href="/offline/?media="+(music?"music":"audiobook");
      $("scanAudio").textContent="扫描"+name+"目录";
      $("soundTabs").replaceChildren(...(music?tabs:books).map(([key,title])=>{
        const tab=button(title,()=>change(key));
        tab.dataset.pane=key;
        return tab;
      }));
      // Remove old actions before any await. A failed request must never
      // leave songs under the book heading or point uploads at the old root.
      $("audioList").replaceChildren();
      $("scanAudio").hidden=$("addSound").hidden=$("musicLists").hidden=true;
      $("audioUpload").hidden=true;
      if(!entering){
        panel("audioBooks");
        for(const tab of $("soundTabs").children)
          tab.setAttribute("aria-pressed",String(tab.dataset.pane===pane));
      }
    }
    $("listenRetry")?.remove();
    try{await populate(restore);}
    catch(error){
      if(token && !$("audioBooks").hidden && music===mode){
        const retry=button("重新加载"+(mode?"音乐":"有声书"),()=>show(mode,restore));
        retry.id="listenRetry";
        $("soundTabs").after(retry);
      }
      throw error;
    }
    if(!token)return;
    panel("audioBooks");
    if(opening)window.scrollTo(0,0);
  }
  async function populate(restore){
    if(music)await musicLists.choose(pane);
    const saved=songs() && restore?.offset;
    let next;
    if(saved?.start!=null){
      try {await load(saved.start,saved.count);}
      catch(e){if(e.status!==409)throw e;await load();}
    }else next=await load();
    // Rebuild only the pages the member already opened, before restoring scroll.
    while(music && token && next>loadedOffset && next<=restore?.offset)next=await load(next);
  }

  function init(){
    switches();
    $("addSound").querySelector("svg").replaceWith(room.icon("upload"));
    $("addSound").setAttribute("aria-label","上传音频");
    $("addSound").title="上传音频";
    document.addEventListener("visibilitychange",()=>{
      if(!document.hidden && !$("audioBooks").hidden)refreshRecent();
    });
    $("closeSound").onclick=()=>close();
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
  function trackArt(track){return artwork(track,true,songCovers);}
  return {init,reset,leave,show,back,lookup,trackArt,detachTracks:songCovers.detach,markCurrent,offset:()=>songs()?{start:loadedOffset,count:shownSongs}:loadedOffset,search,playback,artwork,details};
})();
