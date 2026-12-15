"use strict";

const musicLists=(()=>{
  let catalog=[], favorites=new Set(), detail=null, pane="albums", request=0;
  const modes={order:"顺序播放",shuffle:"随机播放",one:"单曲循环",all:"列表循环"};
  function reset(){
    catalog=[];favorites.clear();detail=null;pane="albums";request++;
    if($("songDialog").open)$("songDialog").close();
    $("songError").textContent=$("addSongName").textContent=$("newSongList").value="";
    $("addSongList").replaceChildren();$("saveSongList").onclick=null;
    $("musicListChoice").replaceChildren();$("musicListTracks").replaceChildren();$("musicListName").value="";
  }
  async function choose(key){
    pane=key;
    return refresh();
  }
  async function refresh(selected=$("musicListChoice").value){
    const login=token, serial=++request;
    const res=await api("/music/lists");
    if(login!==token || serial!==request)return;
    catalog=res.lists;favorites=new Set(res.favorites);
    musicStage.updateStar();
    for(const star of document.querySelectorAll("#audioList [data-star]"))paintHeart(star);
    const picker=$("musicListChoice");
    const custom=pane==="playlists";
    const options=catalog.filter(l=>custom ? l.id!=="queue" && l.id!=="favorites" : l.id===pane);
    picker.replaceChildren(...options.map(l=>new Option(l.name+"（"+l.count+"）",l.id)));
    if(options.some(l=>l.id===selected))picker.value=selected;
    $("choosePlaylist").hidden=!custom || !options.length;
    $("playlistEdit").hidden=!custom;
    $("listModeLabel").hidden=pane!=="queue";
    $("listPlay").hidden=!options.length;
    $("listRename").hidden=$("listDelete").hidden=!custom || !options.length;
    await display(serial);
    if(login!==token || serial!==request)return;
    for(const b of document.querySelectorAll("button[data-favorite]")){
      b.textContent=favorites.has(b.dataset.favorite)?"取消收藏":"收藏";
    }
  }
  async function change(id,op){
    const item=catalog.find(l=>l.id===id);
    if(!item)throw Error("请刷新歌单");
    try {await api("/music/lists/"+id,"PUT",{revision:item.revision,...op});}
    catch(e){if(e.status===409) await refresh();throw e;}
    await refresh();
    if(id==="queue") await listening.refreshQueue();
    const message=id==="queue" ?
      (op.op==="next"?"已安排下一首播放":"已加入队尾") :
      id==="favorites" ? (op.op==="add"?"已收藏":"已取消收藏") : "已加入歌单";
    if($("soundWork").open)$("trackNotice").textContent=message;
    else if(pane==="songs" && op.track && id!=="favorites"){
      const row=[...$("audioList").querySelectorAll("[data-song]")].find(n=>n.dataset.song===op.track);
      const feedback=row?.closest(".songLine").querySelector(".songFeedback");
      if(feedback)feedback.textContent=message;
    }
  }
  function addSong(track,done){
    const lists=catalog.filter(l=>l.id!=="queue" && l.id!=="favorites");
    const select=$("addSongList");select.replaceChildren(...lists.map(l=>new Option(l.name,l.id)));
    $("addSongName").textContent=track.title;$("newSongList").value=$("songError").textContent="";
    $("saveSongList").onclick=()=>action(async()=>{
      const label=$("newSongList").value.trim();let id=select.value;
      if(label){const created=await api("/music/lists","POST",{name:label});id=created.id;catalog.push(created);}
      if(!id){$("newSongList").focus();throw Error("请填写新歌单名或选择已有歌单");}
      await change(id,{op:"add",track:track.id});$("songDialog").close();
      done?.();
    });
    $("songDialog").showModal();
  }
  function paintHeart(star){
    const active=favorites.has(star.dataset.star);
    star.setAttribute("aria-pressed",String(active));
    star.title=(active?"取消收藏":"收藏")+"《"+star.dataset.title+"》";
    star.setAttribute("aria-label",star.title);
  }
  function heart(track){
    const star=button("",()=>change("favorites",{op:favorites.has(track.id)?"remove":"add",track:track.id}),"songHeart");
    star.dataset.star=track.id;
    star.dataset.title=track.title;
    star.append(room.icon("heart"));
    paintHeart(star);
    return star;
  }
  function controls(row,track,hasHeart=false){
    if(!hasHeart){
      const fav=button(favorites.has(track.id)?"取消收藏":"收藏",()=>change("favorites",{op:favorites.has(track.id)?"remove":"add",track:track.id}));
      fav.dataset.favorite=track.id;
      row.append(fav);
    }
    row.append(button("加入歌单",()=>addSong(track)),button("加入队尾",()=>change("queue",{op:"add",track:track.id})),button("下一首播放",()=>change("queue",{op:"next",track:track.id})));
  }
  async function display(serial=++request){
    const id=$("musicListChoice").value;
    const ul=$("musicListTracks");
    detail=null;$("listPlay").disabled=true;
    if(!id){
      soundLibrary.detachTracks(ul);
      ul.replaceChildren(element("li","创建一张歌单，再从专辑曲目中添加喜欢的歌。","meta"));
      return;
    }
    const login=token, list=await api("/music/lists/"+id);
    if(login!==token || serial!==request || $("musicListChoice").value!==id)return;
    detail=list;
    $("listPlay").disabled=!list.tracks.some(t=>t.available);
    $("listMode").value=list.mode;
    soundLibrary.detachTracks(ul);
    ul.replaceChildren();
    list.tracks.forEach((t,i)=>{
      const li=element("li","","soundRow");
      const play=button("",()=>listening.openQueue(id==="queue"?{track:t.id}:{list:id,track:t.id,revision:list.revision}),"soundJump");
      const text=element("span","");
      text.append(element("strong",t.title),element("small",t.available?[t.artist,t.album].filter(Boolean).join(" · "):"原文件暂缺"));
      play.dataset.song=t.id;
      play.append(element("span",String(i+1),"trackNo"));
      if(t.available)play.append(soundLibrary.trackArt(t));
      play.append(text);
      play.disabled=!t.available;li.append(play);
      const actions=element("div","","rowButtons");
      if(i)actions.append(button("上移",()=>change(id,{op:"move",track:t.id,before:list.tracks[i-1].id})));
      if(i+1<list.tracks.length)actions.append(button("下移",()=>change(id,{op:"move",track:t.id,before:list.tracks[i+2]?.id||null})));
      if(id!=="queue" && t.available)actions.append(button("下一首播放",()=>change("queue",{op:"next",track:t.id})));
      actions.append(button("移出",()=>change(id,{op:"remove",track:t.id})));
      li.append(actions);ul.append(li);
    });
    soundLibrary.markCurrent();
    if(!list.tracks.length)ul.append(element("li","还没有歌曲。点专辑封面，在歌曲的「更多」里添加。","meta"));
  }
  function init(){
    for(const id of ["listMode","playerMode"])$(id).replaceChildren(...Object.entries(modes).map(([key,label])=>new Option(label,key)));
    $("musicListChoice").onchange=()=>action(display);
    $("listMode").onchange=()=>action(()=>change("queue",{op:"mode",mode:$("listMode").value}));
    $("listRefresh").onclick=()=>action(()=>refresh());
    $("listPlay").onclick=()=>action(()=>listening.openQueue(detail.id==="queue"?{}:{list:detail.id,revision:detail.revision}));
    $("listCreate").onclick=()=>action(async()=>{
      const name=$("musicListName").value.trim();if(!name)throw Error("请填写歌单名");
      const item=await api("/music/lists","POST",{name});$("musicListName").value="";await refresh(item.id);
    });
    $("listRename").onclick=()=>action(async()=>{
      const name=prompt("新歌单名",detail.name);if(name?.trim())await change(detail.id,{op:"rename",name});
    });
    $("listDelete").onclick=()=>action(async()=>{if(confirm("删除歌单「"+detail.name+"」？歌曲原件将保留。"))await change(detail.id,{op:"delete"});});
    $("cancelSongList").onclick=()=>$("songDialog").close();
  }
  return {refresh,init,controls,heart,reset,choose,addSong,isFavorite:id=>favorites.has(id)};
})();
