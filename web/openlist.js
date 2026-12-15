"use strict";
const nasLibrary = (() => {
  const base = "/nas", form = () => $("nasDefinition");
  let folder = "", libraries = [], editId = null, offset = 0, serial = 0;
  let player = null, pending = Promise.resolve(), listing = null;
  function selected() { return libraries.find(x => x.id === $("nasChoice").value); }
  function notice(text) { $("nasStatus").textContent = text; }
  function hideForm() { form().reset(); form().hidden = true; editId = null; }
  function persist(p) {
    if (!p.ready || p.conflict || token !== p.session || !Number.isFinite(p.media.currentTime)) return;
    const position = Math.round(p.media.currentTime * 1000), finished = p.media.ended;
    pending = pending.then(async () => {
      if (p.conflict || token !== p.session || (position === p.saved && finished === p.finished)) return;
      try {
        const saved = await api(p.endpoint + "/progress","PUT",{positionMs:position,revision:p.revision,finished});
        p.revision = saved.revision; p.saved = position; p.finished = finished; p.saveFailed = false;
      } catch (error) {
        p.saveFailed = true;
        if (error.status === 409 || error.message.includes("另一客户端")) p.conflict = true;
        if (p === player) $("nasPlayStatus").textContent = error.message;
      }
    });
  }
  function stop(save=true) {
    const p = player;
    if (!p) return;
    if (save) persist(p);
    player = null; p.view?.destroy(); p.closeSidecars?.(); p.media.pause(); p.media.removeAttribute("src"); p.media.load();
    $("nasPlayer").replaceChildren(); $("nasNow").hidden = true;
  }
  function leave() {
    ++serial; listing?.abort(); stop(); hideForm(); nasWorks.reset(); folder=""; $("nasBackSearch").hidden=true; $("nasAdmin").open = false;
  }
  function reset() {
    stop(false); leave(); libraries=[]; $("nasChoice").replaceChildren(); $("nasFiles").replaceChildren();
    $("nasQuery").value=""; notice(""); $("nasPlayStatus").textContent="";
  }
  async function play(item) {
    const lib = selected(), turn=++serial;
    stop(); await pending;
    const endpoint = base+"/"+lib.id+"/files/"+item.id;
    const grant = await api(endpoint+"/play","POST");
    if (turn !== serial || $("nasLibrary").hidden || lib !== selected()) return;
    const media = document.createElement(item.mime.startsWith("audio/")?"audio":"video");
    listening.pauseForMedia();
    media.addEventListener("play",listening.pauseForMedia);
    media.controls = true; media.playsInline = true; media.preload = "auto"; media.style.maxWidth = "100%";
    const p = {media,endpoint,work:grant.work,finished:!!grant.finished,revision:grant.revision,saved:grant.positionMs,session:token,ready:false,last:0,conflict:false};
    if(grant.work){
      const kind=media.tagName==="VIDEO"?"video":grant.work.kind==="album"?"music":"audiobook";
      activityMeter.attach(media,kind,"nas/"+grant.work.id);
    }
    player=p; $("nasTitle").textContent=item.title || item.name; $("nasPlayStatus").textContent="";
    $("nasPlayer").replaceChildren(media,mediaTimeControl(media)); $("nasNow").hidden=false;
    if (media.tagName === "AUDIO" && listening.supportsNas()) {
      $("nasPlayer").append(button("后台收听", async () => {
        media.pause(); persist(p); await pending;
        if (p !== player) return;
        if (p.conflict || p.saveFailed) throw Error("请先重新打开文件，同步当前收听位置。");
        const native = await api(endpoint + "/listen", "POST", {autoNext:$("nasAutoNext").checked});
        if (p !== player) return;
        listening.openNas(native); stop(false);
      }));
    }
    let currentSource = grant.url;
    let resume = {time:grant.finished ? 0 : grant.positionMs / 1000, playing:true, speed:1};
    function switchSubtitleVideo(id) {
      const url = id ? grant.url + "/styled/" + encodeURIComponent(id) : grant.url;
      if (currentSource === url) return;
      if (p.ready) resume = {time:media.currentTime, playing:!media.paused && !media.ended, speed:p.view?.speed?.() ?? media.playbackRate};
      p.ready = false;
      currentSource = url;
      $("nasPlayStatus").textContent = "";
      media.src = url;
    }
    const tracks=element("div","");
    $("nasPlayer").append(tracks);
    p.closeSidecars = mountNasSidecars(media, endpoint, grant.sidecars || [], tracks, switchSubtitleVideo, grant.canReadEmbedded);
    if(media.tagName==="VIDEO"){
      const screen=element("div",""),jump=media.nextElementSibling;
      media.replaceWith(screen);
      p.view=cinema.mount(screen,media,{title:$("nasTitle").textContent,panes:{jump,tracks:tracks.childElementCount?tracks:null}});
    }
    $("nasQueue").hidden=!p.work;
    $("nasPrevPart").disabled=!p.work?.previous; $("nasNextPart").disabled=!p.work?.next;
    $("nasViewWork").textContent=p.work?.title ? "作品目录 · "+p.work.title : "作品目录";
    media.addEventListener("loadedmetadata",() => {
      if (p !== player) return;
      if (resume.time > 0 && Number.isFinite(media.duration)) media.currentTime=Math.min(resume.time,media.duration);
      media.playbackRate = resume.speed;
      p.ready=true;
      if (resume.playing) media.play().catch(() => {});
    });
    for (const ev of ["pause","seeked"]) media.addEventListener(ev,() => { if (p===player) persist(p); });
    media.onended=async()=>{
      if(p!==player)return;
      persist(p); await pending;
      if(p!==player || p.conflict || p.saveFailed || !p.work?.next || !$("nasAutoNext").checked)return;
      try { await adjacent(p,"next"); } catch(e){ notice(e.message); $("nasPlayStatus").textContent=e.message; }
    };
    media.ontimeupdate=() => { if (p===player && Date.now()-p.last>7000) { p.last=Date.now(); persist(p); } };
    media.onerror=() => {
      if (p !== player) return;
      $("nasPlayStatus").textContent = currentSource === grant.url
        ? "设备未能播放此文件。请核对网络、目录授权和设备支持的编码。"
        : "带字幕的副本暂时无法播放。可关闭字幕回到原片，或重新选择字幕。";
    };
    media.src = grant.url;
    $("nasNow").scrollIntoView({block:"nearest"});
  }
  async function adjacent(p,direction) {
    const current=await api(p.endpoint+"/neighbors");
    if (p!==player) return;
    p.work=current;
    $("nasPrevPart").disabled=!current?.previous; $("nasNextPart").disabled=!current?.next;
    if (current?.[direction]) await play(current[direction]);
  }
  async function showFiles(more=false) {
    const lib = selected();
    listing?.abort(); const req = new AbortController(); listing=req;
    if (!more) { offset=0; $("nasFiles").replaceChildren(); }
    $("nasMore").hidden=true; $("nasEdit").disabled = !lib; $("nasScan").disabled=!lib || lib.settings?.enabled===false;
    if (!lib || lib.settings?.enabled===false) {notice(lib?"此目录已停用。":"还没有可访问的家庭影音目录。");return;}
    const params=new URLSearchParams({query:$("nasQuery").value.trim(),folder,offset});
    $("nasParent").hidden=!folder; $("nasFolder").textContent=folder || "";
    try {
      const page=await api(base+"/"+lib.id+"/files?"+params,"GET",undefined,req.signal);
      if (req.signal.aborted) return;
      for (const item of page.items) {
        const row=element("li",""); row.append(button(item.name,async()=>{
          if (!item.directory) return play(item);
          folder=item.path; $("nasQuery").value=""; await showFiles();
        }));
        if (item.directory) row.append(element("span","子目录","meta"));
        const relative=item.path.slice(0,-item.name.length);
        if (relative) row.append(element("span",relative,"meta"));
        $("nasFiles").append(row);
      }
      offset+=page.items.length; $("nasMore").hidden=!page.more;
      notice(!lib.scanned?"此目录尚未扫描。":offset?"已列出 "+offset+" 个文件。":"没有匹配的影音文件。");
    } catch(e) {if (!req.signal.aborted) throw e;}
  }
  async function load(preferred) {
    const turn=serial, rows=await api(base);
    if (turn!==serial || $("nasLibrary").hidden) return;
    $("nasAutoNext").checked=localStorage.getItem("reader.nas.autonext."+user.id)!=="off";
    nasWorks.reset(); libraries=rows; const choice=$("nasChoice"); choice.replaceChildren();
    for (const lib of rows) choice.add(new Option(lib.name+(lib.settings?.enabled===false?"（停用）":""),lib.id));
    if (rows.some(x=>x.id===preferred)) choice.value=preferred;
    $("nasAdmin").hidden=!user?.admin;
    await showFiles();
  }
  function edit(lib) {
    hideForm(); editId=lib?.id||null; const d=lib?.settings||{}, fields=form().elements;
    fields.name.value=lib?.name||""; fields.base.value=d.base||""; fields.root.value=d.root||"/";
    fields.base.readOnly=fields.root.readOnly=!!lib; fields.enabled.checked=d.enabled!==false;
    fields.shared.checked=!!d.shared; fields.direct.checked=!!d.direct;
    for (const k of ["origins","members"]) fields[k].value=(d[k]||[]).join("\n");
    fields.token.placeholder=d.hasToken?"已保存，留空沿用":"";
    fields.password.placeholder=d.hasPassword?"已保存，留空沿用":"";
    form().hidden=false; fields.name.focus();
  }
  async function configure() {
    const f=form().elements, old=libraries.find(x=>x.id===editId);
    const value=k=>f[k].value.trim(), lines=k=>value(k).split("\n").map(s=>s.trim()).filter(Boolean);
    const d={name:value("name"),base:value("base"),root:value("root"),shared:f.shared.checked,direct:f.direct.checked,enabled:f.enabled.checked,
      origins:lines("origins"),members:lines("members"),revision:old?.settings.revision};
    for (const [key,clear] of [["token","clearToken"],["password","clearPassword"]]) {
      if (f[clear].checked) d[key]=""; else if (f[key].value) d[key]=f[key].value;
    }
    const turn=serial;
    const saved=await api(editId?base+"/"+editId:base,editId?"PUT":"POST",d);
    if (turn!==serial) return;
    stop(); hideForm(); await load(saved.id);
  }
  async function open() {
    await leaveVideo(); panel("nasLibrary"); await load();
  }
  function init() {
    nasWorks.init(selected,play);
    $("nasAutoNext").onchange=()=>{if(user) localStorage.setItem("reader.nas.autonext."+user.id,$("nasAutoNext").checked?"on":"off");};
    $("nasPrevPart").onclick=()=>action(()=>adjacent(player,"previous"));
    $("nasNextPart").onclick=()=>action(()=>adjacent(player,"next"));
    $("nasViewWork").onclick=()=>action(async()=>{await nasWorks.detail(player.work.id);$("nasWorks").scrollIntoView({block:"start"});});
    for (const b of document.querySelectorAll(".nasOpen")) b.onclick=()=>action(open);
    $("nasChoice").onchange=()=>action(async()=>{++serial;stop();hideForm();nasWorks.reset();folder="";$("nasQuery").value="";await showFiles();});
    $("nasParent").onclick=()=>action(async()=>{folder=folder.split("/").slice(0,-1).join("/");$("nasQuery").value="";await showFiles();});
    $("nasBackSearch").onclick=()=>familySearch.back();
    $("nasMore").onclick=()=>action(()=>showFiles(true));
    $("nasFilter").onsubmit=e=>{e.preventDefault();showFiles().catch(err=>notice(err.message));};
    $("nasNew").onclick=()=>edit(null); $("nasEdit").onclick=()=>edit(selected()); $("nasCancel").onclick=hideForm;
    form().onsubmit=e=>{e.preventDefault();action(configure);};
    $("nasScan").onclick=()=>action(async()=>{
      const lib=selected(),turn=serial;
      $("nasScan").disabled=true; notice("正在扫描家庭存储…");
      try {
        const r=await api(base+"/"+lib.id+"/scan","POST");
        if (turn===serial) {
          await load(lib.id);
          const messages=["已扫描 "+r.count+" 个影音文件。"];
          if(r.unreadDirectoryInfo) messages.push("有 "+r.unreadDirectoryInfo+" 份目录资料未采用，请核对 NFO 类型和季号。");
          if(r.invalidItemNfo) messages.push("有 "+r.invalidItemNfo+" 份影片同名 NFO 无法解析，请核对 XML 和文件大小后重扫。");
          if(r.pendingNfo) messages.push("还有 "+r.pendingNfo+" 份资料等待读取，可重新扫描以继续。");
          notice(messages.join(""));
        }
      } catch(e) {if(turn===serial) notice(e.message);throw e;}
      finally {if (turn===serial) $("nasScan").disabled=false;}
    });
    document.addEventListener("visibilitychange",()=>{if (document.hidden && player) persist(player);});
  }
  async function openHit(hit) {
    panel("nasLibrary"); await load(hit.parent);
    if (selected()?.id !== hit.parent) throw Error("此目录已停用或访问权限已变更。");
    $("nasBackSearch").hidden=false;
    if (hit.type==="naswork") await nasWorks.detail(hit.id);
    else await play({id:hit.id,name:hit.title,mime:hit.format});
  }
  async function finish(){ stop(); await pending; }
  return {init,reset,leave,finish,openHit};
})();
