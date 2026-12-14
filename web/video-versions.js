"use strict";

const videoVersions = (() => {
  let editor = null;
  const label = v => v.versionGroup?.label || v.edition || v.title;
  const toggleText = (name,on) => (on ? "取消收藏" : "收藏") + name;
  function favoriteControl(name,on,scope,id,revision) {
    const control = button(toggleText(name,on),async()=>{
      await api("/video-favorites","PUT",{scope,id,on:!on,revision});
      await listVideos();
    });
    control.setAttribute("aria-pressed",String(on));
    return control;
  }
  function ordered(versions) {
    return [...versions].sort((a,b)=>a.versionGroup.position-b.versionGroup.position);
  }
  function versionChoice(v){
    const row=element("div","","versionRow");
    const name=label(v);
    const play=button("",()=>openVideo(v,true,true),"playCut");
    play.disabled=!v.available;
    const position=finishedVideo(v)?"已看完":v.progress.positionMs ?
      "看至 "+clockTime(v.progress.positionMs) : "未观看";
    const line=[v.versionGroup.position===0 && "默认版本",v.mime.slice(6).toUpperCase(),
      v.available?position:"文件暂缺"].filter(Boolean).join(" · ");
    const text=element("span","");
    text.append(element("strong",name),element("small",line));
    play.setAttribute("aria-label",(v.available?"播放":"文件暂缺")+" · "+name);
    play.append(room.icon("play"),text);
    const star=favoriteControl("此版本",v.favorite,"video",v.id);
    star.setAttribute("aria-label",star.textContent+" · "+name);
    star.title=star.getAttribute("aria-label");
    star.replaceChildren(room.icon("heart"));
    row.append(play,star);
    return row;
  }
  function card(versions,expanded,fromSearch=false) {
    const items = ordered(versions);
    const first = items[0], g = first.versionGroup;
    const box=element("div","","workVersions");
    if(user.admin && !fromSearch) box.append(button("整理版本",()=>edit(first)));
    const detail=document.createElement("details");
    detail.dataset.key="versions/"+g.id;
    detail.open=expanded.has(detail.dataset.key);
    detail.append(element("summary","选择版本"));
    for(const v of items){
      if(fromSearch){detail.append(versionChoice(v));continue;}
      const row=element("div","","versionRow");
      row.append(element("strong",label(v)),element("p",[v.versionGroup.position===0?"默认版本":"",v.title,v.mime.split("/")[1].toUpperCase(),
        (v.size/1048576).toFixed(1)+" MiB",v.progress.revision?"已看到 "+clockTime(v.progress.positionMs):"",v.available?"":"文件暂缺"].filter(Boolean).join(" · "),"meta"));
      if(v.available)row.append(button("播放此版本",()=>openVideo(v,true,true)));
      row.append(favoriteControl("此版本",v.favorite,"video",v.id));
      row.append(button(user.admin?"编辑影片资料":"影片资料",()=>videoMetadata.open(v)));
      detail.append(row);
    }
    box.append(detail);
    return box;
  }
  function player(video,versions) {
    const field=$("watchVersionField"), select=$("watchVersion");
    field.hidden=versions.length<2;
    select.replaceChildren();
    for(const [i,v] of ordered(versions).entries()){
      const opt=new Option((i+1)+" · "+label(v)+(v.available?"":" · 文件暂缺"),v.id);
      opt.disabled=!v.available;
      select.add(opt);
    }
    select.value=video.id;
    select.onchange=()=>{
      const next=versions.find(v=>v.id===select.value);
      select.value=video.id;
      if(next && next.id!==video.id)action(()=>openVideo(next,!watching.player.paused));
    };
    const control=$("watchFavorite");
    const name=video.series?"本集":video.versionGroup?"此版本":"影片";
    const update=()=>{control.textContent=toggleText(name,video.favorite);control.setAttribute("aria-pressed",String(video.favorite));};
    update();
    control.onclick=()=>action(async()=>{
      const on=!video.favorite;
      await api("/video-favorites","PUT",{scope:"video",id:video.id,on});
      video.favorite=on;
      if(watching?.id===video.id)update();
    });
  }
  function close() {
    editor=null;
    if($("versionEditor").open)$("versionEditor").close();
    $("versionTitle").value=$("versionQuery").value="";
    $("versionMembers").replaceChildren();$("versionCandidates").replaceChildren();
    $("versionStatus").textContent="";
  }
  function reset() {close();$("favoriteVideosOnly").checked=false;}
  function renderMembers() {
    const list=$("versionMembers");
    list.replaceChildren();
    for (const [i,item] of editor.selected.entries()) {
      const {video}=item;
      const li=element("li","","versionRow");
      li.append(element("strong",video.title+(i===0?" · 默认版本":"")),
        element("p",video.originalPath || "内容编号 "+video.id.slice(0,12),"meta"));
      const field=element("label","版本名 ");
      const input=document.createElement("input");
      input.maxLength=80;input.value=item.label;input.placeholder=video.edition || video.title;
      input.oninput=()=>{item.label=input.value};
      field.append(input);
      li.append(field);
      if(i>0)li.append(button("设为默认",()=>{editor.selected.splice(i,1);editor.selected.unshift(item);renderMembers()}));
      li.append(button("移出",()=>{editor.selected.splice(i,1);renderMembers();renderCandidates()}));
      list.append(li);
    }
    $("saveVersions").disabled=editor.selected.length<2;
  }
  function renderCandidates() {
    const q=$("versionQuery").value.trim().toLocaleLowerCase(), list=$("versionCandidates");
    const selected=new Set(editor.selected.map(m=>m.video.id));
    const matches=editor.catalog.filter(v=>(v.available || v.versionGroup) && !selected.has(v.id) &&
      [v.title,v.edition,v.series?.title,v.versionGroup?.title,v.versionGroup?.label,v.originalPath].some(value=>String(value??"").toLocaleLowerCase().includes(q)));
    list.replaceChildren();
    for(const v of matches.slice(0,editor.limit)){
      const li=element("li","","versionRow");
      li.append(element("strong",v.title),element("p",[v.versionGroup?"来自「"+v.versionGroup.title+"」":"",v.originalPath || v.id.slice(0,12)].filter(Boolean).join(" · "),"meta"));
      li.append(button("加入",()=>{
        editor.selected.push({video:v,label:v.versionGroup?.label || v.edition || ""});
        renderMembers();renderCandidates();
      }));
      list.append(li);
    }
    if(!matches.length)list.append(element("li","没有其他匹配的原片。","meta"));
    $("moreVersions").hidden=matches.length<=editor.limit;
  }
  async function edit(video) {
    close();
    const g=video.versionGroup;
    const id=g?.id || Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,"0")).join("");
    const members=g ? ordered(await api("/videos?group="+encodeURIComponent(id))) : [video];
    if(g && (!members.length || members.some(v=>v.versionGroup.revision!==g.revision))){
      await listVideos({refreshHistory:true});throw Error("分组已变更，请重新打开整理窗口。");
    }
    editor={id,group:g,catalog:[...videoCatalog],limit:20,selected:members.map(v=>({video:v,label:v.versionGroup?.label || v.edition || ""}))};
    $("versionTitle").value=g?.title || video.title;
    $("splitVersions").hidden=!g;
    renderMembers();renderCandidates();
    $("versionEditor").showModal();
  }
  async function save(split) {
    const e=editor;
    if(!e)return;
    const title=$("versionTitle").value.trim();
    if(!split && !title){$("versionStatus").textContent="请填写合并后的片名。";return;}
    const expected={},otherGroups=new Set();
    if(e.group)expected[e.id]=e.group.revision;
    const members=split?[]:e.selected.map(m=>{
      const group=m.video.versionGroup;
      if(group){expected[group.id]=group.revision;if(group.id!==e.id)otherGroups.add(group.title);}
      return {video:m.video.id,label:m.label.trim()};
    });
    if(split && !confirm("拆开「"+e.group.title+"」的所有版本？每份影片仍可单独播放，原件、收藏和观看进度会保留。"))return;
    if(otherGroups.size && !confirm("所选原片将从「"+[...otherGroups].join("」「")+"」移入本组。只剩一份原片的旧组会拆开。继续吗？"))return;
    try{
      await api("/video-versions/"+e.id,"PUT",{title,members,expected});
      close();await listVideos({refreshHistory:true});
      notice(split?"已拆开版本组。":"已保存影片版本。");
    }catch(err){if(editor===e)$("versionStatus").textContent=err.message;}
  }
  function init(){
    $("closeVersions").onclick=close;
    $("versionEditor").addEventListener("cancel",e=>{e.preventDefault();close()});
    $("versionQuery").oninput=()=>{editor.limit=20;renderCandidates()};
    $("moreVersions").onclick=()=>{editor.limit+=20;renderCandidates()};
    $("saveVersions").onclick=()=>action(()=>save(false));
    $("splitVersions").onclick=()=>action(()=>save(true));
  }
  return {init,reset,close,edit,card,player,label,favoriteControl};
})();
