"use strict";

// The same text controls serve the online room and the downloaded copy. Reuse
// the live fields so a sheet never owns a second selection or playback state.
const textTools=(()=>{
  const el=id=>document.getElementById(id);
  const offline=!!el("downloadSpeech");
  const trigger=el("toggleTools") || document.createElement("button");
  const dialog=document.createElement("dialog");
  const selections=document.createElement("div");
  const excerpts=mountExcerptPicker();
  const marker=document.createComment("speech transport");
  const paths={
    search:"M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5",
    speak:"M3 16v-4a9 9 0 1 1 18 0v4M3 13h4v7H5a2 2 0 0 1-2-2Zm18 0h-4v7h2a2 2 0 0 0 2-2Z",
    pen:"M3 21h7m1-4-6 1 1-6L16 2l5 5-10 10ZM6 12l5 5",
    notes:"M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6M17 4l3 3m-1-5 3 3-11 11-4 1 1-4Z",
    mark:"M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4Z",
    clock:"M3 5v5h5M3.5 10A9 9 0 1 1 5 18m7-11v6l4 2",
    list:"M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11",
    edit:"M3 6h9M3 12h6M3 18h4m10-10 3 3m-1-5 3 3-10 10-4 1 1-4Z",
    tools:"M3 6h6m4 0h8M3 18h10m4 0h4M9 4h4v4H9Zm4 12h4v4h-4Z",
    up:"M5 15l7-7 7 7",
    down:"M5 9l7 7 7-7",
    close:"M6 6l12 12M6 18 18 6"
  };
  const svg=key=>`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[key]}"/></svg>`;
  if(offline){
    trigger.id="toggleTools";
    trigger.innerHTML=svg("tools")+"工具";
    trigger.onclick=()=>toggle(!dialog.open);
  }
  dialog.id="readerActions";
  dialog.setAttribute("aria-labelledby","toolTitle");
  dialog.innerHTML=`<div class="actionHeading">
    <button id="returnTools" aria-label="返回阅读工具"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg></button>
    <h2 id="toolTitle">阅读工具</h2>
    <button id="closeActions" aria-label="收起阅读工具" autofocus>${svg("close")}</button></div>
    <div id="actionList"></div>
    <div class="actionLinks"><button id="toolLeave">返回书房</button>
      <button id="toolFocus">专注阅读</button></div><p id="actionNotice" role="status"></p>`;
  selections.id="selectionActions";
  selections.setAttribute("role","group");
  selections.setAttribute("aria-label","选中文字");
  selections.hidden=true;
  selections.innerHTML=`<button id="selectionHighlight">${svg("pen")}高亮</button>
    <button id="selectionNote">${svg("notes")}写笔记</button>
    <button id="selectionExtend" title="固定起点，跨屏续选原文">续选${svg("down")}</button>
    <button id="selectionPoint">${svg("mark")}加书签</button>
    <span id="selectionBoundary" role="status" hidden>选区跨页，请分段标记</span>
    <button id="clearSelection" aria-label="取消选区">${svg("close")}</button>`;
  document.body.append(dialog);
  const actions=el("actionList");
  const toast=document.createElement("div");
  toast.id="readingNotice";
  toast.setAttribute("role","status");
  toast.hidden=true;
  document.body.append(toast);
  let toastTimer;
  function notify(message,error){
    if(!mounted)return;
    clearTimeout(toastTimer);
    toast.hidden=true;
    el("actionNotice").textContent="";
    if(!message)return;
    const output=dialog.open?el("actionNotice"):toast;
    output.classList.toggle("error",!!error);
    output.textContent=message;
    output.hidden=false;
    if(output===toast)toastTimer=setTimeout(()=>{toast.hidden=true;},error?6500:2700);
  }
  const notes=document.createElement("details");
  notes.id="localPageNotes";
  notes.innerHTML="<summary>本页笔记</summary><p>长按或拖选正文，可写笔记或记住选区位置。</p>";
  const sections=[
    ["findText","search"],[offline?"downloadSpeech":"speechTools","speak"],
    [offline?"localPageNotes":"pageNotes","notes"],["bookMarks","mark"],
    ["history","clock"],["txtRules","list"],["textCorrections","edit"]
  ];
  const undo=[];
  let mounted=false;
  function move(node,parent){
    const home=document.createComment(node.id || "reading controls");
    node.before(home);
    parent.append(node);
    undo.push(()=>home.replaceWith(node));
  }
  function fold(){
    for(const part of actions.querySelectorAll("details[open]"))part.open=false;
  }
  function cleanup(){
    if(dialog.open)return;
    trigger.setAttribute("aria-expanded","false");
    if(marker.parentElement)marker.replaceWith(el("speechTransport"));
    dialog.classList.remove("voiceSettings");
    el("toolTitle").textContent="阅读工具";
    fold();
  }
  function toggle(open){
    if(!mounted)return;
    if(!open){
      if(dialog.open)dialog.close();
      cleanup();
      return;
    }
    if(dialog.open)return;
    trigger.setAttribute("aria-expanded","true");
    if(!offline){
      const transport=el("speechTransport");
      transport.before(marker);
      el("speechTools").append(transport);
    }
    el("toolLeave").textContent=el("back").textContent.replace(/^←\s*/,"");
    el("toolFocus").textContent=document.documentElement.dataset.readingFocus?"退出专注":"专注阅读";
    el("actionNotice").textContent="";
    selections.hidden=true;
    dialog.showModal();
    dialog.scrollTop=0;
  }
  function focusSearch(){
    const current=el("matches").querySelector("[aria-current]");
    (current || el("queryText")).focus({preventScroll:true});
  }
  function search(){
    toggle(true);
    fold();
    el("findText").open=true;
    focusSearch();
    dialog.scrollTop=0;
  }
  function opened(event){
    const part=event.target;
    if(part===el("findText") || part===el("bookMarks")){
      el("toolTitle").textContent=el("findText").open?"搜索正文":
        el("bookMarks").open?"本书书签":"阅读工具";
    }
    if(!part.open || part.tagName!=="DETAILS")return;
    for(const other of actions.querySelectorAll("details[open]"))if(other!==part)other.open=false;
    dialog.scrollTop=0;
    if(part.id==="findText" && dialog.open)focusSearch();
  }
  actions.addEventListener("toggle",opened,true);
  dialog.addEventListener("close",cleanup);
  dialog.addEventListener("click",event=>{
    if(event.target===dialog){
      const box=dialog.getBoundingClientRect();
      if(event.clientX<box.left || event.clientX>box.right || event.clientY<box.top || event.clientY>box.bottom)
        toggle(false);
    }
  });
  el("returnTools").onclick=()=>{
    const part=dialog.classList.contains("voiceSettings")?speech:
      el("bookMarks").open?el("bookMarks"):el("findText");
    dialog.classList.remove("voiceSettings");
    el("toolTitle").textContent="阅读工具";
    part.open=false;
    part.querySelector("summary").focus({preventScroll:true});
  };
  el("closeActions").onclick=()=>toggle(false);
  el("toolLeave").onclick=()=>{toggle(false);el("back").click();};
  el("toolFocus").onclick=()=>{
    toggle(false);
    el(document.documentElement.dataset.readingFocus?"exitReadingFocus":"enterReadingFocus").click();
  };
  // Keep the original back and focus handlers (including progress saves and
  // the return route). Put them back before switching to a facsimile or comic.
  const shortcuts=document.createElement("div");
  shortcuts.id="readingShortcuts";
  const speech=el(offline?"downloadSpeech":"speechTools");
  function shortcut(id,icon,title,label){
    const button=document.createElement("button");
    button.id=id;
    button.type="button";
    button.setAttribute("aria-label",title);
    button.setAttribute("aria-haspopup","dialog");
    button.title=title;
    button.innerHTML=svg(icon)+"<span>"+label+"</span>";
    return button;
  }
  const quickSearch=shortcut("searchInBook","search","搜索正文","搜索");
  const quickSpeech=shortcut("readAloud","speak","朗读设置","朗读");
  quickSearch.onclick=search;
  quickSpeech.onclick=()=>{
    if(!speech || speech.hidden || !mounted)return;
    toggle(true);
    fold();
    dialog.classList.add("voiceSettings");
    el("toolTitle").textContent="朗读设置";
    speech.open=true;
    const field=speech.querySelector("select:not(:disabled)") || el("closeActions");
    field.focus({preventScroll:true});
    dialog.scrollTop=0;
    // A tap just after a scroll can beat the debounced progress write.
    // Block starting the voice until this page has a stable checkpoint.
    const write=bookNavigator.finish();
    if(write){
      speech.inert=true;
      write.catch(error=>{
        if(dialog.open && speech.open)notify(error.message || "无法保存阅读位置",true);
      }).finally(()=>{speech.inert=false;});
    }
  };
  // Compact reading keeps the way back and the current chapter at hand.
  // Reuse the same commands and measured screen boundary on both surfaces.
  const more=document.createElement("button");
  more.id="moreReading";
  more.type="button";
  more.setAttribute("aria-controls","readingExtras previousScreen nextScreen");
  more.innerHTML=svg("up")+"<span></span>";
  const extra=document.createElement("div");
  extra.id="readingExtras";
  const narrow=matchMedia("(max-width:609.98px), (max-width:72.499rem) and (min-height:461px)");
  function expand(open){
    const dock=el("readingDock");
    const focused=document.activeElement;
    dock.classList.toggle("moreOpen",open);
    more.setAttribute("aria-expanded",String(open));
    more.querySelector("span").textContent=open?"收起":"更多";
    more.title=open?"收起快捷栏":"更多阅读操作";
    more.setAttribute("aria-label",more.title);
    if(!open && (extra.contains(focused) || focused?.matches("#previousScreen,#nextScreen")) &&
       more.offsetHeight)more.focus({preventScroll:true});
  }
  function compact(){
    if(!mounted)return;
    el("readingDock").classList.toggle("compactReading",narrow.matches);
    expand(false);
  }
  function toggleExtra(){
    if(!mounted || !more.offsetHeight)return false;
    expand(more.getAttribute("aria-expanded")!=="true");
    return true;
  }
  function closeExtra(){
    if(!mounted || more.getAttribute("aria-expanded")!=="true")return false;
    expand(false);
    return true;
  }
  more.onclick=toggleExtra;
  narrow.addEventListener("change",compact);
  const monitor=new MutationObserver(()=>{
    if(!el("findJumps").hidden || !el("screenClock").hidden)closeExtra();
  });
  function setShortcuts(dock){
    dock.prepend(shortcuts);
    move(el("back"),shortcuts);
    shortcuts.append(extra);
    move(el(offline?"title":"readBook"),extra);
    extra.append(quickSearch,quickSpeech);
    move(el("enterReadingFocus"),extra);
    dock.append(more);
    compact();
    for(const id of ["findJumps","screenClock"])
      monitor.observe(el(id),{attributes:true,attributeFilter:["hidden"]});
  }
  // WebView can report its offline voices after the surface was mounted.
  function speechAvailability(){quickSpeech.hidden=!speech || speech.hidden;}
  if(speech)new MutationObserver(speechAvailability).observe(speech,{attributes:true,attributeFilter:["hidden"]});
  document.addEventListener("keydown",event=>{
    if(!mounted || event.key!=="/" || event.ctrlKey || event.altKey || event.metaKey || event.isComposing ||
       event.defaultPrevented || document.body.hasAttribute("aria-busy") || el("reader").hidden ||
       event.target.isContentEditable || event.target.closest?.("input,textarea,select") ||
       document.querySelector("dialog[open]") || !getSelection()?.isCollapsed)return;
    event.preventDefault();
    search();
  });
  function mount(){
    if(mounted){toggle(false);return;}
    mounted=true;
    const dock=el("readingDock");
    setShortcuts(dock);
    selectionDock.observe(dock);
    speechAvailability();
    if(!offline)move(trigger,dock);
    dock.insertBefore(trigger,el("nextScreen"));
    trigger.setAttribute("aria-controls",dialog.id);
    trigger.setAttribute("aria-haspopup","dialog");
    trigger.setAttribute("aria-expanded","false");
    document.body.append(selections);
    if(offline){
      el("bookMarks").hidden=false;
      actions.append(notes);
      move(el("write").parentElement,notes);
      move(el("notes"),notes);
    }
    for(const [id,icon] of sections){
      const part=el(id);
      if(!part)continue;
      const row=document.createElement("div");
      row.className="toolRow";
      row.innerHTML=svg(icon);
      actions.append(row);
      if(part===notes)row.append(notes);
      else move(part,row);
    }
    move(el("findJumps"),dock);
    const links=dialog.querySelector(".actionLinks");
    if(!offline)move(el("downloadBook"),links);
    move(el("openEdition"),links);
  }
  function reset(){
    if(!mounted)return;
    toggle(false);
    notify("");
    toast.textContent="";
    mounted=false;
    el("toolTitle").textContent="阅读工具";
    while(undo.length)undo.pop()();
    monitor.disconnect();
    selectionDock.disconnect();
    more.remove();
    el("readingDock").classList.remove("compactReading","moreOpen");
    shortcuts.remove();
    actions.replaceChildren();
    cancelAnimationFrame(frame);
    cancelAnimationFrame(fieldFrame);
    excerpts.close();
    selections.hidden=true;selections.remove();
    if(offline){
      trigger.remove();
      el("bookMarks").hidden=true;
    }
    else trigger.setAttribute("aria-controls","readingOptions");
    trigger.removeAttribute("aria-haspopup");
  }
  let frame, hooks;
  const selectionDock=new ResizeObserver(schedule);
  function bindSelection(actions){hooks=actions;}
  const notesFor=(page,signal)=>hooks.notes(page,signal);
  const noteMarker=(item,text)=>hooks.marker(item,text);
  function offerSelection(){
    selections.hidden=true;
    if(!mounted || !hooks || document.querySelector("dialog[open]"))return;
    const selected=getSelection(), article=el("text");
    if(!selected?.rangeCount || selected.isCollapsed || !article.readerProjection)return;
    const range=selected.getRangeAt(0);
    const preview=bookNavigator.previewSelection();
    if(!preview && !article.contains(range.commonAncestorContainer))return;
    selections.classList.toggle("crossPage",!!preview?.crossPage);
    el("selectionBoundary").hidden=!preview?.crossPage;
    const edge=readingViewport().bottom;
    const anchor=range.getBoundingClientRect();
    const view=window.visualViewport;
    const left=view?.offsetLeft || 0, top=view?.offsetTop || 0;
    const width=view?.width || innerWidth;
    // Selection and the dock can receive the same resize in either order.
    // Refresh the dock inset before using its top as the last usable row.
    const bottom=Math.min(top+(view?.height || innerHeight),edge);
    if(!anchor.height || anchor.bottom<=top || anchor.top>=bottom || bottom-top<60)return;
    const disabled=preview ? preview.endOffset-preview.offset>4096 : el(offline?"write":"newNote").disabled;
    el("selectionExtend").disabled=el("selectionNote").disabled=el("selectionHighlight").disabled=disabled;
    selections.hidden=false;
    selections.style.maxWidth=Math.max(1,width-12)+"px";
    const h=selections.offsetHeight,w=selections.offsetWidth;
    const x=anchor.left+(anchor.width-w)/2;
    // A touch selection near the top moves the system copy toolbar below
    // the end handle. Elsewhere it sits immediately above the first line.
    // Leave room for both rows, including when zoomed into the page.
    const touch=navigator.maxTouchPoints>0 || matchMedia("(pointer:coarse)").matches;
    const scale=view?.scale || 1;
    const toolbar=touch ? 72/scale : 0;
    const handle=touch ? 30/scale : 26;
    const topGap=anchor.top-top;
    const below=anchor.bottom+handle+(topGap<toolbar ? toolbar : 0);
    const above=anchor.top-Math.max(18,toolbar)-h;
    const y=below+h<=bottom-6 ? below : above>=top+6 ? above :
      (anchor.top-top>bottom-anchor.bottom ? top+6 : bottom-h-6);
    selections.style.left=Math.max(left+6,Math.min(x,left+width-w-6))+"px";
    selections.style.top=Math.max(top+6,y)+"px";
  }
  function schedule(){
    if(!mounted)return;
    cancelAnimationFrame(frame);
    frame=requestAnimationFrame(offerSelection);
  }
  // The keyboard can move the visual viewport without resizing the page.
  // Scroll only the open sheet, preserving the book's reading position.
  function revealField(){
    const input=document.activeElement;
    if(!input?.matches("input:not([type=range]):not([type=checkbox]),textarea"))return;
    const panel=input.closest("dialog[open]:is(.textNote,#readingSheet,#readerActions)");
    if(!panel)return;
    readingViewport();
    const box=panel.getBoundingClientRect();
    const field=input.getBoundingClientRect();
    const head=panel.querySelector(".readingTabs,.actionHeading");
    const foot=panel.querySelector("#noteForm :is(.actions,.noteActions)");
    const top=box.top+(head?.offsetHeight || 0)+5;
    const bottom=box.bottom-(foot?.offsetHeight || 0)-5;
    if(field.top<top)panel.scrollTop+=Math.floor(field.top-top);
    else if(field.bottom>bottom)panel.scrollTop+=Math.ceil(field.bottom-bottom);
  }
  let fieldFrame;
  function followKeyboard(){
    if(!mounted)return;
    cancelAnimationFrame(fieldFrame);
    fieldFrame=requestAnimationFrame(revealField);
  }
  document.addEventListener("focusin",followKeyboard);
  window.visualViewport?.addEventListener("resize",followKeyboard);
  window.visualViewport?.addEventListener("scroll",followKeyboard);
  window.addEventListener("resize",followKeyboard);
  document.addEventListener("selectionchange",schedule);
  for(const target of [window,window.visualViewport]){
    target?.addEventListener("resize",schedule);
    target?.addEventListener("scroll",schedule,{passive:true});
  }
  function clearSelection(){
    selections.hidden=true;
    getSelection()?.removeAllRanges();
  }
  document.addEventListener("keydown",e=>{
    if(e.key==="Escape" && !selections.hidden && !e.isComposing){
      e.preventDefault();
      e.stopImmediatePropagation();
      clearSelection();
    }
  },true);
  selections.onpointerdown=e=>e.preventDefault();
  selections.onmousedown=e=>e.preventDefault();
  selections.onclick=e=>{
    const control=e.target.closest("button");
    if(!control || control.disabled || !mounted || document.body.hasAttribute("aria-busy"))return;
    const id=control.id;
    if(id==="clearSelection")return clearSelection();
    // Re-read this range before using it. A saved selection can belong to
    // a previous paragraph or to the page before a turn.
    const item=bookNavigator.previewSelection() || hooks.capture();
    if(!item || item.crossPage)return clearSelection();
    if(id==="selectionPoint")hooks.bookmark(item);
    else if(item.parts?.length>textNotePages)notify("当前服务最多支持跨 "+textNotePages+" 个书库页的摘记，请缩短选区或更新服务。",true);
    else if(item.endOffset-item.offset<=4096){
      if(id==="selectionExtend" && !excerpts.open(item,hooks))notify("原文位置已变化，请重新选字。",true);
      if(id==="selectionHighlight")hooks.highlight(item);
      if(id==="selectionNote")hooks.write(item);
    }
    clearSelection();
  };
  function linkNote(node,open){
    if(!mounted)return;
    node.dataset.readingNote="";
    node.title="查看或编辑笔记";
    node.onclick=e=>{
      if(!mounted || !node.isConnected || !getSelection()?.isCollapsed ||
          document.body.hasAttribute("aria-busy") || document.querySelector("dialog[open]"))return;
      e.stopPropagation();
      open();
    };
  }

  // Keep the existing select as the source of the submitted color. Native
  // selects remain available to non-text viewers, including publication mode.
  const color=el(offline?"color":"noteColor");
  const editor=el(offline?"editor":"noteEditor");
  const palette=document.createElement("div");
  palette.className="notePalette";
  palette.setAttribute("role","group");
  palette.setAttribute("aria-label","高亮颜色");
  const colors={amber:"琥珀黄",green:"草绿",blue:"浅蓝",pink:"粉红"};
  function paintColor(){
    editor.dataset.ink=color.value;
    for(const button of palette.children)
      button.setAttribute("aria-pressed",String(button.dataset.ink===color.value));
  }
  for(const option of color.options){
    const button=document.createElement("button");
    button.type="button";
    button.dataset.ink=option.value;
    button.textContent=option.value==="amber"?"琥珀":colors[option.value];
    button.setAttribute("aria-label",colors[option.value]);
    button.onclick=()=>{color.value=option.value;paintColor();};
    palette.append(button);
  }
  color.closest("label").after(palette);
  palette.hidden=true;
  function styleEditor(){
    editor.classList.toggle("textNote",mounted);
    palette.hidden=!mounted;
    color.closest("label").hidden=mounted;
    if(mounted)paintColor();
  }
  // A result or a jump must uncover its destination. Closing via the Android
  // Back button also restores the speech controls to the reading surface.
  for(const id of ["openEdition","speechStart","speechSelection","speechBackground","downloadSpeak","pin"])
    el(id)?.addEventListener("click",()=>{if(mounted)toggle(false);},true);
  return {mount,reset,toggle,toggleExtra,closeExtra,search,notify,bindSelection,notesFor,noteMarker,linkNote,styleEditor,active:()=>mounted,close:()=>toggle(false)};
})();
