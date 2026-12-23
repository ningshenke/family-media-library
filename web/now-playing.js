"use strict";

// Both the live HTML audio element and Android Media3 drive this view.
// Only the controls move into the modal comic reader, never the media.
const nowPlaying = (() => {
  let current = null, seeking = false, offscreen = false;
  function inStrip(inside) {
    (inside ? $("strip") : document.body).append($("miniPlayer"));
  }
  function label(id, value) {
    const el = $(id);
    if (el.textContent !== value) el.textContent = value;
  }
  function control(id, title, disabled) {
    const el = $(id);
    if (el.title!==title) {
      el.title = title;
      el.setAttribute("aria-label",title);
    }
    if (el.disabled!==disabled) el.disabled = disabled;
  }
  function sync() {
    const player = $("audioPlayer");
    const hide = !current || (player.open && !(offscreen && player.classList.contains("inlinePlayer")));
    if ($("miniPlayer").hidden!==hide) $("miniPlayer").hidden = hide;
  }
  function minimize() {
    if (!$("audioPlayer").open) return;
    $("audioPlayer").close();
    sync();
  }
  function expand(origin) {
    if (!current) return;
    const player = $("audioPlayer");
    if (player.open) return player.scrollIntoView({block:"start"});
    const inline = origin==="library" && !current.music;
    player.scrollTop=0;
    offscreen = false;
    const caption = origin === "files" ? "返回我的文件" : origin === "home" ? "返回首页" : origin === "search" ? "返回搜索结果" : "收起";
    $("audioClose").replaceChildren(room.icon("collapse"),caption);
    player.classList.toggle("inlinePlayer",inline);
    if (inline) {
      player.show();
      player.scrollIntoView({block:"start"});
    } else player.showModal();
    sync();
  }
  function matches(item) {
    return !!current && !current.failed && current.key === (item.queue ? "queue" : item.id);
  }
  function matchesTrack(work,chapter) {
    return !!work && current?.work===work && !current.failed &&
      (!chapter || chapter===current.chapter) && !(current.duration>0 && current.position>=current.duration);
  }
  function updateHome() {
    if (!$("collection").hidden && !$("watchShelf").hidden) {
      for (const card of document.querySelectorAll("#watchShelfCards .mediaResume,#recentActivity .mediaResume")) {
        if (card.recording) card.updatePlayback(matches(card.recording) ? current : null);
      }
    }
  }
  function lyric(source,text) {
    if(!current?.music || current.source!==source || current.failed || current.lyric===text)return;
    current.lyric=text;
    updateMiniDetail(current);
    updateHome();
  }
  function updateMiniDetail(state) {
    const {sequence,detail,lyric,music,failed}=state;
    label("miniOrder",lyric ? sequence.replace(/^队列 /,"") : "");
    label("miniDetail",failed ? $("audioMessage").textContent || "收听中断，请重新打开" :
      lyric || [sequence,detail || (music?"音乐":"有声书")].filter(Boolean).join(" · "));
  }
  function previewId() {
    return $("miniPlayer").querySelector(".soundBadge img[data-chapter]")?.dataset.chapter || "";
  }
  function render(state) {
    const old = current;
    if(old?.native && (!state?.native || old.chapter!==state.chapter))
      $("miniPlayer").querySelector(".soundBadge img[data-chapter]")?.remove();
    if(state?.source && state.source===old?.source && !state.failed)state.lyric=old.lyric;
    current = state;
    listeningChapters.sync(state);
    $("miniQueue").hidden=!state || !!state.failed || !!(state.native && !state.catalog);
    if(state)control("miniQueue",state.music?"打开播放队列":"打开章节目录",false);
    soundLibrary.playback(state);
    window.fileOrganizer?.playerChanged?.(state);
    familySearch.playback(state);
    if (!state) {
      minimize();
      updateHome();
      for (const id of ["miniTitle","miniOrder","miniDetail","miniTime","audioTrack","audioTitle","audioArtist","audioElapsed","audioDuration"]) label(id,"");
      seeking = false;
      $("miniExpand").setAttribute("aria-label","打开播放器");
      $("miniProgress").removeAttribute("value");
      $("audioPosition").removeAttribute("aria-valuetext");
      $("audioPosition").value = 0;
      sync();
      return;
    }
    const {title,album,artist,music,playing,position,duration,failed} = state;
    const kind = music ? "音乐" : "有声书";
    if (old?.music !== music) {
      for (const host of [$("miniPlayer"),$("audioPlayer")]) {
        host.dataset.kind = music ? "music" : "book";
        host.querySelector(".soundBadge").replaceChildren(room.icon(music ? "music" : "headset"));
      }
    }
    if(state.native && state.chapter && state.art && state.art.length<=131072 &&
       state.art.startsWith("/9j/") && previewId()!==state.chapter){
      const img=new Image();
      img.alt="";
      img.dataset.chapter=state.chapter;
      img.src="data:image/jpeg;base64,"+state.art;
      $("miniPlayer").querySelector(".soundBadge").append(img);
    }
    if (old?.playing !== playing) {
      for (const id of ["audioToggle","miniToggle"]) {
        const node = $(id);
        node.dataset.icon = playing ? "pause" : "play";
        node.replaceChildren(room.icon(node.dataset.icon));
      }
    }
    const detail = [artist,album].filter(name=>name && name!==title).join(" · ");
    label("miniTitle",title);
    const sequence=state.parts>1 && state.part>0 ? (state.queue?"队列 ":"")+state.part+"/"+state.parts : "";
    state.sequence=sequence;
    state.detail=detail;
    updateMiniDetail(state);
    $("musicOrder").classList.toggle("playing",!!playing);
    const expandLabel=["打开播放器",title,sequence,detail].filter(Boolean).join(" · ");
    if ($("miniExpand").getAttribute("aria-label")!==expandLabel)
      $("miniExpand").setAttribute("aria-label",expandLabel);
    label("audioTitle",album || kind);
    const status=failed?"播放中断":playing?"正在播放":"已暂停";
    label("musicOrder",music && state.parts ? status+"   "+state.part+" / "+state.parts : status);
    label("audioTrack",title);
    label("audioArtist",artist || "");
    const time = duration > 0 ? clockTime(position)+" / "+clockTime(duration) : "载入中";
    label("miniTime",time);
    if (!old || old.title !== title || old.key !== state.key || old.playing !== playing ||
        old.chapter!==state.chapter || old.work!==state.work || old.album!==album || old.artist!==artist ||
        old.failed!==failed || !Object.is(old.duration,duration) || old.part!==state.part || old.parts!==state.parts ||
        Math.floor(old.position/1000)!==Math.floor(position/1000)) updateHome();
    const seek = $("audioPosition");
    if (old?.source!==state.source) seeking=false;
    if (!seeking) {
      seek.disabled = !Number.isFinite(duration) || duration<=0 || !!failed;
      seek.max = seek.disabled ? 0 : duration;
      seek.value = position;
      seek.setAttribute("aria-valuetext",time);
      label("audioElapsed",clockTime(position));
      label("audioDuration",duration>0 ? clockTime(duration) : "–:––");
    }
    for (const id of ["musicBack","musicForward"])$(id).disabled=seek.disabled;
    const progress = $("miniProgress");
    if (duration > 0) {
      progress.max = duration;
      progress.value = position;
    } else progress.removeAttribute("value");
    for (const prefix of ["mini","audio"]) {
      control(prefix+"Toggle",playing ? "暂停" : "播放",!!failed);
      control(prefix+"Prev",music ? "上一首" : "上一章",!state.prev || !!failed);
      control(prefix+"Next",music ? "下一首" : "下一章",!state.next || !!failed);
    }
    sync();
  }
  function init(command) {
    musicStage.init();
    listeningChapters.init();
    for(const [id,delta] of [["musicBack",-15000],["musicForward",15000]]) {
      $(id).onclick=()=>action(()=>{
        if(current && !current.native && current.duration>0)
          return command("seek",Math.max(0,Math.min(current.duration,current.position+delta)));
      });
    }
    const options=$("audioOptions");
    options.onclick=()=>{
      const expanded=options.getAttribute("aria-expanded")!=="true";
      options.setAttribute("aria-expanded",String(expanded));
      if (expanded) $("audioJump")?.scrollIntoView({block:"nearest"});
    };
    new IntersectionObserver(([entry])=>{
      offscreen = !entry.isIntersecting;
      sync();
    }).observe($("audioToggle"));
    const seek = $("audioPosition");
    seek.oninput = ()=>{
      seeking=true;
      label("audioElapsed",clockTime(seek.valueAsNumber));
      seek.setAttribute("aria-valuetext",clockTime(seek.valueAsNumber));
    };
    seek.onchange = ()=>{
      seeking=false;
      command("seek",seek.valueAsNumber);
    };
    seek.onpointercancel = seek.onblur = ()=>{seeking=false;};
    seek.onkeydown = event=>{
      if (!["ArrowLeft","ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      const step = event.key==="ArrowLeft" ? -5000 : 5000;
      command("seek",Math.max(0,Math.min(Number(seek.max),seek.valueAsNumber+step)));
    };
    $("audioVolume").oninput = ()=>command("volume",$("audioVolume").valueAsNumber);
    for (const prefix of ["mini","audio"]) {
      for (const key of ["Toggle","Prev","Next","Stop"]) {
        $(prefix+key).onclick = () => action(()=>command(key.toLowerCase()));
      }
    }
    $("miniExpand").onclick = () => action(()=>command("expand"));
    $("miniQueue").onclick = ()=>{
      if(!current || current.failed || busy)return;
      if(current.native)return command("catalog");
      if(!current.music)return listeningChapters.open();
      action(async()=>{
        await command("expand");
        $("musicStage").querySelector('[data-pane="tracks"]').click();
        $("queueLocate").focus({preventScroll:true});
      });
    };
    $("audioClose").onclick = minimize;
    $("audioPlayer").addEventListener("close",sync);
  }
  return {init, render, expand, minimize, inStrip, matches, matchesTrack, updateHome, previewId, lyric};
})();


// The playback plan already owns the chapter order. Browse it without
// asking for another grant or changing the live audio element on open.
const listeningChapters=(()=>{
  const limit=50;
  let panel, trigger, rows, query, locate, count, prev, next, pageLabel;
  let entries=[], matches=[], start=0, book=null, playing=-1;
  function init(){
    trigger=element("button");
    trigger.id="listenChapters";
    trigger.setAttribute("aria-haspopup","dialog");
    trigger.onclick=open;
    $("audioChapter").closest("label").after(trigger);
    panel=element("dialog");
    panel.id="chapterPicker";
    panel.setAttribute("aria-labelledby","chapterPickName");
    panel.innerHTML=`
      <div class="chapterPickHead"><h2 id="chapterPickName">章节目录</h2>
        <button type="button" aria-label="关闭目录"></button></div>
      <div class="chapterPickFind">
        <input type="search" aria-label="输入章名或序号" placeholder="章名或目录序号" autocomplete="off">
        <button type="button">当前播放</button>
      </div>
      <p role="status"></p><div class="chapterPickRows"></div>
      <div class="chapterPickPages"><button type="button">上一组</button><span></span>
        <button type="button">下一组</button></div>`;
    // On an older Android host the first open dialog receives Back.
    $("audioPlayer").before(panel);
    const close=panel.querySelector(".chapterPickHead button");
    close.append(room.icon("close"));close.onclick=()=>panel.close();
    close.autofocus=true;
    query=panel.querySelector("input");
    locate=panel.querySelector(".chapterPickFind button");
    rows=panel.querySelector(".chapterPickRows");
    count=panel.querySelector("[role=status]");
    [prev,next]=panel.querySelectorAll(".chapterPickPages button");
    pageLabel=panel.querySelector(".chapterPickPages span");
    prev.onclick=()=>{start-=limit;draw();};
    next.onclick=()=>{start+=limit;draw();};
    locate.onclick=()=>{atCurrent();rows.querySelector("[aria-current]")?.focus({preventScroll:true});};
    query.oninput=filter;
    query.onkeydown=e=>{
      if(e.key!=="Enter" || e.isComposing || e.keyCode===229)return;
      e.preventDefault();
      if(matches.length===1)pick(matches[0]);
    };
    panel.onclose=()=>{if(!panel.open)clear();};
  }
  function clear(){
    book=null;entries=[];matches=[];start=0;
    query.value="";rows.replaceChildren();count.textContent=pageLabel.textContent="";
  }
  function pick(index){
    if(!panel.open || busy)return;
    const select=$("audioChapter");
    if(!book || entries[index]!==select.options[index])return;
    panel.close();
    if(index===playing)return;
    select.selectedIndex=index;
    select.dispatchEvent(new Event("change"));
  }
  function normalize(text){return text.normalize("NFKC").trim().toLocaleLowerCase();}
  function filter(){
    const term=normalize(query.value);
    if(!term)return atCurrent();
    const n=/^\d+$/.test(term)?Number(term):0;
    matches=n>0 && n<=entries.length?[n-1]:entries.flatMap((option,i)=>
      normalize(option.text).includes(term)?[i]:[]);
    start=0;
    draw();
  }
  function atCurrent(){
    query.value="";
    matches=entries.map((_,i)=>i);
    start=Math.floor(playing/limit)*limit;
    draw(true);
  }
  function mark(){
    for(const button of rows.children){
      if(Number(button.dataset.at)===playing){
        button.setAttribute("aria-current","true");
        button.lastElementChild.textContent="当前";
      }else{
        button.removeAttribute("aria-current");
        button.lastElementChild.textContent="";
      }
    }
  }
  function draw(center=false){
    const total=matches.length;
    const page=matches.slice(start,start+limit);
    rows.replaceChildren(...page.map(index=>{
      const item=element("button");
      item.dataset.at=String(index);
      item.append(element("span",String(index+1)),element("strong",entries[index].text),element("small"));
      item.onclick=()=>pick(index);
      return item;
    }));
    count.textContent=!total?"没有匹配的章节":normalize(query.value)?"找到 "+total+" 章":"共 "+total+" 章";
    prev.parentElement.hidden=total<=limit;
    prev.disabled=start===0;next.disabled=start+limit>=total;
    pageLabel.textContent=total?(start+1)+" – "+(start+page.length):"";
    mark();
    rows.scrollTop=0;
    if(center)rows.querySelector("[aria-current]")?.scrollIntoView({block:"center"});
  }
  function open(){
    if(trigger.hidden || trigger.disabled || panel.open || busy)return;
    entries=Array.from($("audioChapter").options);
    if(!entries[playing])return clear();
    book=entries[0];
    panel.showModal();
    atCurrent();
  }
  function sync(state){
    const visible=!!state && !state.music && !state.native;
    trigger.hidden=!visible;
    trigger.disabled=!visible || !!state.failed || !state.parts;
    const index=visible?state.part-1:-1;
    if(visible && (index!==playing || trigger.dataset.total!==String(state.parts))){
      trigger.dataset.total=String(state.parts);
      trigger.replaceChildren(element("span","目录"),element("span",state.part+"/"+state.parts));
      trigger.classList.toggle("manyChapters",state.parts>999);
      trigger.setAttribute("aria-label","打开章节目录，第 "+state.part+" 项，共 "+state.parts+" 项");
    }
    if(panel.open){
      if(trigger.disabled || book!==$("audioChapter").options[0]){
        panel.close();clear();
      }else if(index!==playing){
        playing=index;
        mark();
      }
    }
    playing=index;
  }
  return {init,open,sync};
})();

// Only the active track owns artwork and lyrics. Changing tabs never reloads it.
const musicStage = (() => {
  let preference = null;
  let session=null,flashTimer;
  function feedback(text){
    clearTimeout(flashTimer);
    $("queueFeedback").textContent=text;
    if(text)flashTimer=setTimeout(()=>$("queueFeedback").textContent="",3400);
  }
  function updateStar(){
    const s=session, item=s?.chapters[s.index];
    const editable=!!(s?.queue && s.queueEditor && item && !s.failed);
    $("musicQuick").hidden=!editable;
    const star=$("songStar");
    const active=editable && musicLists.isFavorite(item.id);
    star.setAttribute("aria-pressed",String(active));
    star.title=active?"取消收藏":"收藏当前歌曲";
    star.setAttribute("aria-label",star.title);
  }
  function bindQuick(){
    $("songStar").onclick=()=>action(async()=>{
      const s=session, id=s?.audio?.dataset.chapter;
      if(!id || s.failed)return;
      const live=()=>s===session && s.audio?.dataset.chapter===id;
      try{
        const op=musicLists.isFavorite(id)?"unfavorite":"favorite";
        const result=await listening.queueEdit(s,s.listRevision,id,id,op);
        if(live())feedback(result.favorite?"已收藏":"已取消收藏");
      }catch(e){if(live())feedback(e.message);}
    });
    $("songAdd").onclick=()=>action(()=>{
      const s=session, item=s?.chapters[s.index];
      if(!item || s.failed)return;
      musicLists.addSong(item,()=>{
        if(s===session && s.audio?.dataset.chapter===item.id)feedback("已加入歌单");
      });
    });
  }
  function filterQueue(){
    const list=$("musicTracks");
    const query=$("queueQuery").value.trim().normalize("NFKC").toLowerCase();
    const index=/^\d+$/.test(query)?Number(query)-1:-1;
    let matches=0;
    for(const [i,row] of Array.from(list.children).entries()){
      const visible=!query || index===i || row.searchText.includes(query);
      if(row.hidden===visible)row.hidden=!visible;
      if(visible)matches++;
    }
    $("queueEmpty").hidden=!!matches;
    tab("tracks").textContent="队列 · "+(query?matches+"/":"")+list.childElementCount;
    if(query)list.scrollTop=0;
    else centerTrack();
  }

  const tab = name => $("musicStage").querySelector('[data-pane="'+name+'"]');
  function show() {
    const stage = $("musicStage");
    const pane = preference==="tracks" || tab("words").hidden ? "tracks" : "words";
    if (stage.dataset.page!==pane) stage.dataset.page = pane;
    stage.classList.toggle("showSleeve",preference==="sleeve" || (preference!=="tracks" && tab("words").hidden));
    const sleeve = tab("sleeve").offsetWidth && stage.classList.contains("showSleeve");
    for (const button of stage.querySelectorAll("button[data-pane]")) {
      button.setAttribute("aria-pressed",String(button.dataset.pane===(sleeve ? "sleeve" : pane)));
    }
    if (pane==="tracks") centerTrack();
  }
  function centerTrack() {
    const list = $("musicTracks");
    const row = list.querySelector(".queueEntry:has([aria-current]),:scope > [aria-current]");
    if (row && !row.hidden && list.clientHeight) list.scrollTop = row.offsetTop-(list.clientHeight-row.offsetHeight)/2;
  }
  // Respect vertical lyric browsing and native scrolling. A horizontal turn
  // may only change the visible pane, never the playback index.
  function bindPanes(stage){
    const visible=()=>[...stage.querySelectorAll("[data-pane]")].filter(b=>b.offsetWidth);
    function step(by,focus){
      const panes=visible();
      const i=panes.findIndex(b=>b.getAttribute("aria-pressed")==="true");
      const next=panes[i+by];
      if(i<0 || !next)return;
      next.click();
      if(focus)next.focus({preventScroll:true});
    }
    stage.querySelector(".musicTabs").onkeydown=e=>{
      if(e.altKey || e.ctrlKey || e.metaKey || !["ArrowLeft","ArrowRight"].includes(e.key))return;
      e.preventDefault();
      step(e.key==="ArrowRight"?1:-1,true);
    };
    let start;
    stage.addEventListener("touchstart",e=>{
      start=null;
      if(e.touches.length!==1 || e.target.closest("input,select,.musicTabs,.queueSearch,.queueMore,.resumeLyrics"))return;
      const p=e.touches[0];
      start={x:p.clientX,y:p.clientY,source:session?.audio};
    },{passive:true});
    stage.addEventListener("touchmove",e=>{
      if(!start)return;
      const p=e.touches[0];
      const dy=Math.abs(p.clientY-start.y);
      if(e.touches.length!==1 || (dy>18 && dy>Math.abs(p.clientX-start.x)))start=null;
    },{passive:true});
    stage.addEventListener("touchcancel",()=>{start=null;},{passive:true});
    stage.addEventListener("touchend",e=>{
      const from=start;
      start=null;
      if(!from || from.source!==session?.audio || e.touches.length)return;
      const p=e.changedTouches[0],dx=p.clientX-from.x;
      if(Math.abs(dx)<50 || Math.abs(dx)<Math.abs(p.clientY-from.y)*1.6)return;
      if(e.cancelable)e.preventDefault();
      step(dx<0?1:-1,false);
    },{passive:false});
  }
  function init() {
    bindPanes($("musicStage"));
    for (const button of $("musicStage").querySelectorAll("button[data-pane]")) {
      button.onclick = () => { preference=button.dataset.pane; show(); };
    }
    bindQuick();
    $("queueQuery").oninput=filterQueue;
    $("queueLocate").onclick=()=>{
      $("queueQuery").value="";
      filterQueue();
      $("musicTracks").querySelector("[aria-current]")?.focus({preventScroll:true});
    };
    $("queueMenu").oncancel=closeMenu;
    new ResizeObserver(()=>{if(session)show();}).observe($("audioPlayer"));
  }
  function clear() {
    closeMenu();
    session=null;
    updateStar();
    $("musicTop").hidden=true;
    $("audioPlayer").querySelector(".soundHeading").append($("audioClose"));
    $("queueQuery").value="";
    $("musicStage").hidden = true;
    $("audioOptions").setAttribute("aria-expanded","false");
    $("musicTracks").replaceChildren();
    resetTrack();
    preference = null;
  }
  function resetTrack() {
    feedback("");
    for(const host of [$("audioPlayer"),$("miniPlayer")]){
      host.style.removeProperty("--albumTone");
      host.style.removeProperty("--albumGlow");
    }
    for (const image of document.querySelectorAll(".soundBadge img,.musicCover img")) image.remove();
    $("musicWords").replaceChildren();
    tab("words").hidden = true;
  }
  function artwork(base64) {
    if (!base64) return;
    for (const host of document.querySelectorAll(".soundBadge,.musicCover")) {
      const img = new Image();
      img.alt = "";
      if(host.classList.contains("musicCover"))img.onload=()=>{
        if(!img.isConnected)return;
        const canvas=document.createElement("canvas");
        canvas.width=canvas.height=3;
        const ctx=canvas.getContext("2d");
        if(!ctx)return;
        ctx.drawImage(img,0,0,3,3);
        const tone=(x,y,alpha)=>{
          const [r,g,b]=ctx.getImageData(x,y,1,1).data;
          return "rgba("+[r,g,b,alpha].join(",")+")";
        };
        for(const host of [$("audioPlayer"),$("miniPlayer")]){
          host.style.setProperty("--albumTone",tone(1,1,.24));
          host.style.setProperty("--albumGlow",tone(0,2,.18));
        }
      };
      img.src = "data:image/jpeg;base64,"+base64;
      host.append(img);
    }
  }
  function closeMenu() {
    $("queueMenu").close();
    $("queueMenu").replaceChildren();
  }
  async function menu(s,item,index) {
    const dialog=$("queueMenu");
    const revision=s.listRevision, current=s.audio.dataset.chapter;
    const selected=current===item.id;
    const heading=document.createElement("h2"), detail=document.createElement("p");
    heading.id="queueHeading";
    heading.textContent=item.title;
    detail.textContent=[item.artist,item.album].filter(Boolean).join(" · ");
    const tools=document.createElement("div"), status=document.createElement("p");
    status.setAttribute("role","status");
    status.textContent="读取队列…";
    const cancel=document.createElement("button");
    cancel.textContent="返回队列";
    cancel.onclick=closeMenu;
    cancel.className="queueBack";
    dialog.replaceChildren(heading,detail,tools,status,cancel);
    const live=()=>dialog.open && dialog.contains(heading);
    dialog.showModal();
    const edit=op=>listening.queueEdit(s,revision,current,item.id,op);
    function choice(op,label,icon,disabled=false) {
      const button=document.createElement("button");
      button.dataset.op=op;
      button.disabled=disabled;
      if(icon) button.append(room.icon(icon));
      button.append(label);
      button.onclick=()=>action(async()=>{
        if(!live()) return;
        status.textContent="正在保存…";
        try {
          const result=await edit(op);
          if(!live()) return;
          closeMenu();
          const target=s.chapters.findIndex(c=>c.id===item.id);
          const row=$("musicTracks").children[target<0 ? Math.min(index,s.chapters.length-1) : target];
          row?.querySelector(".queueMore")?.focus({preventScroll:true});
          if(row && !row.hidden) {
            const parent=$("musicTracks");
            parent.scrollTop=row.offsetTop-(parent.clientHeight-row.offsetHeight)/2;
          }
          if(op==="favorite" || op==="unfavorite")
            feedback(result.favorite ? "已收藏 · "+item.title : "已取消收藏 · "+item.title);
          else feedback(op==="remove" ? "已移出队列 · "+item.title :
            op==="next" ? "已排到下一首 · "+item.title : "已移到第 "+(target+1)+" 首 · "+item.title);
        } catch(error) {
          if (live()) { tools.replaceChildren(); status.textContent=error.message; }
        }
      });
      tools.append(button);
    }
    try {
      const info=await edit("inspect");
      if(!live()) return;
      status.textContent="";
      choice("next","下一首播放","next",selected || index===s.index+1);
      choice(info.favorite?"unfavorite":"favorite",info.favorite?"取消收藏":"收藏歌曲","heart");
      choice("up","上移","up",index===0);
      choice("down","下移","down",index===s.chapters.length-1);
      choice("remove",s.chapters.length===1?"移出队列并停止播放":"移出队列","minus");
    } catch(error) {
      if(live()) status.textContent=error.message;
    }
  }
  function tracks(s) {
    if (s.kind!=="music") return;
    const list = $("musicTracks");
    const rows = s.chapters.map((item,index)=>{
      const row = document.createElement("button");
      const number = document.createElement("span"), info = document.createElement("span");
      const title = document.createElement("strong"), detail = document.createElement("small");
      number.textContent = String(index+1).padStart(2,"0");
      title.textContent = item.title;
      detail.textContent = [item.artist,item.album].filter(Boolean).join(" · ");
      info.append(title,detail);
      row.type = "button";
      row.append(number,info);
      if (index===s.index) {
        row.setAttribute("aria-current","true");
        row.setAttribute("aria-label","当前曲目 · "+item.title);
        number.replaceChildren(room.icon("music"));
      }
      row.onclick = () => {
        if (!row.isConnected || index===s.index) return;
        $("audioChapter").selectedIndex = index;
        $("audioChapter").dispatchEvent(new Event("change"));
      };
      row.searchText=[item.title,item.artist,item.album].filter(Boolean).join(" ").normalize("NFKC").toLowerCase();
      if(!s.queue || !s.queueEditor) return row;
      const entry=document.createElement("div"), more=document.createElement("button");
      entry.className="queueEntry";
      entry.searchText=row.searchText;
      more.className="queueMore";
      more.setAttribute("aria-label","管理曲目 · "+item.title);
      more.setAttribute("aria-haspopup","dialog");
      more.append(room.icon("dots"));
      more.onclick=()=>menu(s,item,index);
      entry.append(row,more);
      return entry;
    });
    list.replaceChildren(...rows);
    filterQueue();
    updateStar();
  }
  function start(s) {
    resetTrack();
    $("musicStage").hidden = s.kind!=="music";
    if (s.kind==="music") {
      session=s;
      $("musicTop").hidden=false;
      $("musicTop").append($("audioClose"));
      tracks(s);
      show();
    }
  }
  function guide(s,data) {
    const words = s.kind==="music" ? $("musicWords") : null;
    const guide = audioGuide(s.audio,data,words,words ? nowPlaying.lyric : null);
    if (guide.childElementCount) $("audioSurface").append(guide);
    if (words?.childElementCount) {
      tab("words").hidden = false;
      show();
    }
  }
  return {init,clear,start,tracks,guide,artwork,updateStar};
})();
