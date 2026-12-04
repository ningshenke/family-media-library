"use strict";

const musicLists=(()=>{
  let catalog=[], favorites=new Set(), detail=null;
  const modes={order:"顺序播放",shuffle:"随机播放",one:"单曲循环",all:"列表循环"};
  function reset(){
    catalog=[];favorites.clear();detail=null;
    $("musicListChoice").replaceChildren();$("musicListTracks").replaceChildren();$("musicListName").value="";
  }
  async function refresh(selected=$("musicListChoice").value || "queue"){
    const login=token;
    const res=await api("/music/lists");
    if(login!==token)return;
    catalog=res.lists;favorites=new Set(res.favorites);
    const picker=$("musicListChoice");
    picker.replaceChildren(...catalog.map(l=>new Option(l.name+"（"+l.count+"）",l.id)));
    picker.value=catalog.some(l=>l.id===selected)?selected:"queue";
    await display();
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
  }
  function controls(row,track){
    const fav=button(favorites.has(track.id)?"取消收藏":"收藏",()=>change("favorites",{op:favorites.has(track.id)?"remove":"add",track:track.id}));
    fav.dataset.favorite=track.id;
    row.append(fav,button("加入歌单",async()=>{
      const lists=catalog.filter(l=>l.id!=="queue" && l.id!=="favorites");
      const select=$("addSongList");select.replaceChildren(...lists.map(l=>new Option(l.name,l.id)));
      $("addSongName").textContent=track.title;$("newSongList").value="";
      $("saveSongList").onclick=()=>action(async()=>{
        const label=$("newSongList").value.trim();let id=select.value;
        if(label){const created=await api("/music/lists","POST",{name:label});id=created.id;catalog.push(created);}
        if(!id)throw Error("请填写新歌单名或选择已有歌单");
        await change(id,{op:"add",track:track.id});$("songDialog").close();
      });
      $("songDialog").showModal();
    }),button("加入队尾",()=>change("queue",{op:"add",track:track.id})),button("下一首播放",()=>change("queue",{op:"next",track:track.id})));
  }
  async function display(){
    const id=$("musicListChoice").value;
    if(!id)return;
    const login=token, list=await api("/music/lists/"+id);
    if(login!==token || $("musicListChoice").value!==id)return;
    detail=list;
    $("listRename").hidden=$("listDelete").hidden=id==="queue" || id==="favorites";
    $("listPlay").disabled=!list.tracks.some(t=>t.available);
    $("listModeLabel").hidden=id!=="queue";
    $("listMode").value=list.mode;
    const ul=$("musicListTracks");ul.replaceChildren();
    list.tracks.forEach((t,i)=>{
      const li=element("li","");
      const play=button(t.title+(!t.available?" · 原文件暂缺":""),()=>listening.openQueue(id==="queue"?{track:t.id}:{list:id,track:t.id,revision:list.revision}));
      play.disabled=!t.available;li.append(play,element("span",[t.artist,t.album].filter(Boolean).join(" · "),"meta"));
      if(i)li.append(button("上移",()=>change(id,{op:"move",track:t.id,before:list.tracks[i-1].id})));
      if(i+1<list.tracks.length)li.append(button("下移",()=>change(id,{op:"move",track:t.id,before:list.tracks[i+2]?.id||null})));
      if(id!=="queue" && t.available)li.append(button("下一首播放",()=>change("queue",{op:"next",track:t.id})));
      li.append(button("移出",()=>change(id,{op:"remove",track:t.id})));ul.append(li);
    });
    if(!list.tracks.length)ul.append(element("li","还没有歌曲。可从专辑的「查看曲目」添加。","meta"));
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
  return {refresh,init,controls,reset};
})();
