"use strict";

// The same text controls serve the online room and the downloaded copy. Reuse
// the live fields so a sheet never owns a second selection or playback state.
const textTools=(()=>{
  const el=id=>document.getElementById(id);
  const offline=!!el("downloadSpeech");
  const trigger=el("toggleTools") || document.createElement("button");
  const dialog=document.createElement("dialog");
  const selections=document.createElement("div");
  const marker=document.createComment("speech transport");
  const paths={
    search:"M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5",
    speak:"M3 16v-4a9 9 0 1 1 18 0v4M3 13h4v7H5a2 2 0 0 1-2-2Zm18 0h-4v7h2a2 2 0 0 0 2-2Z",
    notes:"M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6M17 4l3 3m-1-5 3 3-11 11-4 1 1-4Z",
    mark:"M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4Z",
    clock:"M3 5v5h5M3.5 10A9 9 0 1 1 5 18m7-11v6l4 2",
    list:"M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11",
    edit:"M3 6h9M3 12h6M3 18h4m10-10 3 3m-1-5 3 3-10 10-4 1 1-4Z",
    tools:"M3 6h6m4 0h8M3 18h10m4 0h4M9 4h4v4H9Zm4 12h4v4h-4Z",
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
  dialog.innerHTML=`<div class="actionHeading"><h2 id="toolTitle">阅读工具</h2>
    <button id="closeActions" aria-label="收起阅读工具" autofocus>${svg("close")}</button></div>
    <div id="actionList"></div>
    <div class="actionLinks"><button id="toolLeave">返回书房</button>
      <button id="toolFocus">专注阅读</button></div><p id="actionNotice" role="status"></p>`;
  selections.id="selectionActions";
  selections.setAttribute("role","group");
  selections.setAttribute("aria-label","选中文字");
  selections.hidden=true;
  selections.innerHTML=`<button id="selectionNote">${svg("notes")}写笔记</button>
    <button id="selectionPoint">${svg("mark")}${offline?"记位置":"加书签"}</button>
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
  function search(){
    toggle(true);
    fold();
    el("findText").open=true;
    el("queryText").focus({preventScroll:true});
    dialog.scrollTop=0;
  }
  function opened(event){
    const part=event.target;
    if(!part.open || part.tagName!=="DETAILS")return;
    for(const other of actions.querySelectorAll("details[open]"))if(other!==part)other.open=false;
    dialog.scrollTop=0;
    if(part.id==="findText" && dialog.open)el("queryText").focus({preventScroll:true});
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
  el("closeActions").onclick=()=>toggle(false);
  el("toolLeave").onclick=()=>{toggle(false);el("back").click();};
  el("toolFocus").onclick=()=>{
    toggle(false);
    el(document.documentElement.dataset.readingFocus?"exitReadingFocus":"enterReadingFocus").click();
  };
  function mount(){
    if(mounted){toggle(false);return;}
    mounted=true;
    const dock=el("readingDock");
    if(!offline)move(trigger,dock);
    dock.insertBefore(trigger,el("nextScreen"));
    trigger.setAttribute("aria-controls",dialog.id);
    trigger.setAttribute("aria-haspopup","dialog");
    trigger.setAttribute("aria-expanded","false");
    dock.append(selections);
    if(offline){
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
    move(el("findJumps"),el("findText"));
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
    while(undo.length)undo.pop()();
    actions.replaceChildren();
    selections.hidden=true;selections.remove();
    if(offline)trigger.remove();
    else trigger.setAttribute("aria-controls","readingOptions");
    trigger.removeAttribute("aria-haspopup");
  }
  function offerSelection(){
    if(!mounted || dialog.open)return;
    const selected=getSelection(), article=el("text");
    const valid=selected && !selected.isCollapsed && article.contains(selected.anchorNode) &&
      article.contains(selected.focusNode) && !document.querySelector("dialog[open]");
    selections.hidden=!valid;
    if(valid)selections.querySelector("#selectionNote").disabled=el(offline?"write":"newNote").disabled;
  }
  let frame;
  document.addEventListener("selectionchange",()=>{
    if(!mounted)return;
    cancelAnimationFrame(frame);
    frame=requestAnimationFrame(offerSelection);
  });
  selections.onmousedown=e=>e.preventDefault();
  selections.onclick=e=>{
    const id=e.target.closest("button")?.id;
    if(!id)return;
    selections.hidden=true;
    if(id==="selectionNote")el(offline?"write":"newNote").click();
    if(id==="selectionPoint")el(offline?"pin":"saveBookmark").click();
    getSelection()?.removeAllRanges();
  };
  // A result or a jump must uncover its destination. Closing via the Android
  // Back button also restores the speech controls to the reading surface.
  for(const id of ["openEdition","speechStart","speechSelection","speechBackground","downloadSpeak","pin"])
    el(id)?.addEventListener("click",()=>{if(mounted)toggle(false);},true);
  return {mount,reset,toggle,search,notify,active:()=>mounted,close:()=>toggle(false)};
})();
