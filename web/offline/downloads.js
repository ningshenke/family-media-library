"use strict";

// The shelf indexes metadata only. Reading, decoding and fetching stay with
// the original book and media handlers, including when the server is down.
// Apply the member's choices before folding chapters into an album or comic.
// Space management and conflict protection still receive the complete inventory.
// The directory only references complete, visible copies in this inventory.
// It owns no image store: removing a download removes its art as well.
const copyGallery=(()=>{
  const urls=new Map();
  let groups=[],kind="",connected,choose,current="",editable=false,editing=false,stamp;
  const panel=()=>$("copyGallery");
  const tiles=()=>$("copyTiles");
  const normalized=value=>value.trim().normalize("NFKC").toLocaleLowerCase();
  const types={folder:"虚拟文件夹",tag:"标签"};
  function release(root){
    for(const el of root.querySelectorAll(".copyFace")){
      observer.unobserve(el);
      if(urls.has(el)){URL.revokeObjectURL(urls.get(el));urls.delete(el);}
    }
    root.replaceChildren();
  }
  function clear(){release(tiles());}
  function reset(){
    sheet().close();stopEditing();
    editable=editing=false;stamp=null;
    panel().close();clear();
    $("copyBrowse").onclick=null;
    groups=[];kind=current="";connected=choose=null;
    $("copyFind").value="";
    $("copyTally").textContent="";
    $("copyScopeLabel").hidden=false;
    $("copyBrowse").hidden=true;
  }
  function valid(el){
    return el.isConnected && panel().open && connected?.() && viewName==="shelf";
  }
  const observer=new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries){
      if(!isIntersecting || !valid(target))continue;
      observer.unobserve(target);
      const show=url=>{
        if(!valid(target))return;
        const image=new Image();
        image.alt="";
        image.onload=()=>{if(valid(target))target.append(image);};
        image.src=url;
      };
      const file=target.file;
      if(file.cover?.blob){
        const url=URL.createObjectURL(file.cover.blob);
        urls.set(target,url);show(url);
      }else if(file.artBytes){
        mediaStore.artwork(file).then(data=>{if(data)show("data:image/jpeg;base64,"+data);}).catch(()=>{});
      }
    }
  },{rootMargin:"100px"});
  function art(group,file){
    const face=node("span",null,"copyFace");
    face.setAttribute("aria-hidden","true");
    face.dataset.tone=Math.abs(group.id)%5;
    if(file){
      const type=["music","audiobook","video"].includes(file.kind)?file.kind:
        file.series || comicFormat(file.format)?"comic":"book";
      face.append(downloadShelf.icon(type),
        node("span",file.title));
      face.file=file;
      if(file.cover?.blob || file.artBytes)observer.observe(face);
    }else face.append(downloadShelf.icon(group.category==="folder"?"folder":"bookmark"));
    return face;
  }
  let editingGroup;
  const sheet=()=>$("copyCoverDialog");
  const choices=()=>$("copyCoverFiles");
  const matches=(row,ref)=>row.kind===ref?.kind && row.id===ref.id;
  function stopEditing(){
    editingGroup=null;
    release(choices());
    $("copyCoverTitle").textContent=$("copyCoverHint").textContent=$("copyCoverFind").value="";
    $("copyCoverFind").oninput=$("copyCoverSave").onclick=$("copyCoverUndo").onclick=null;
    for(const b of $("copyCoverModes").children)b.onclick=null;
  }
  function editCover({group,members,edit}){
    if(!connected?.() || !editable || busy || viewName!=="shelf")return;
    editingGroup={group,members};
    const account=owner,expected=stamp,live=connected;
    const find=$("copyCoverFind"),save=$("copyCoverSave"),undo=$("copyCoverUndo"),hint=$("copyCoverHint");
    const initial=edit?.mode || group.coverMode || "auto";
    const pick=members.find(({row})=>edit?matches(row,edit.selected):row.coverFor.includes(group.id));
    let mode=initial,selected=pick;
    $("copyCoverTitle").textContent=group.name+" · 封面";
    undo.hidden=!edit;
    find.value="";
    const type={books:"书籍",videos:"影视",audiobooks:"有声书",music:"音乐"};
    function update(){
      const picking=mode==="pick";
      save.disabled=mode===initial && (!picking || pick===selected) || picking && !selected;
      const missing=initial==="pick" && !pick && !selected;
      hint.textContent=mode==="icon"?"只显示分组图标，不展示文件封面。":
        mode==="auto"?"按本机可见下载自动选取。各设备可能显示不同的封面。":
        (missing?"原指定文件不在可见下载中。":"")+
        (selected?"已选「"+selected.title+"」。同步前隐藏或移出该文件会取消指定。":"请选择组内已下载的文件。");
    }
    function list(){
      release(choices());choices().scrollTop=0;
      if(mode!=="pick")return;
      const query=normalized(find.value);
      const hits=members.filter(m=>!query || normalized(m.title+" "+(m.file.collection || "")).includes(query));
      if(!hits.length)choices().append(node("p",query?"没有匹配的文件":"本机暂无可用的组内下载"));
      let offset=0;
      function more(){
        for(const item of hits.slice(offset,offset+40)){
          const {file,row,title}=item;
          const card=node("button",null,"copyChoice"),label=node("span",null,"copyName");
          label.append(node("strong",title),node("small",[row.kind==="books" && (file.series || comicFormat(file.format))?"漫画":type[row.kind],
            file.collection].filter(Boolean).join(" · ")));
          card.append(art(group,file),label);
          card.setAttribute("aria-pressed",selected===item);
          card.onclick=()=>{
            choices().querySelector('[aria-pressed=true]')?.setAttribute("aria-pressed","false");
            selected=item;card.setAttribute("aria-pressed","true");update();
          };
          choices().append(card);
        }
        offset+=40;
        if(offset<hits.length){
          const next=node("button","显示更多 · 余 "+(hits.length-offset)+" 项");
          next.onclick=()=>{next.remove();more();};choices().append(next);
        }
      }
      more();
    }
    function drawEditor(){
      for(const b of $("copyCoverModes").children)b.setAttribute("aria-pressed",b.dataset.mode===mode);
      find.hidden=choices().hidden=mode!=="pick";
      update();list();
    }
    async function submit(value){
      if(!live() || !sheet().open)return;
      try{
        await copyGroups.cover(account,expected,group.id,value,selected?.row);
      }catch(err){
        if(live())hint.textContent=err.name==="QuotaExceededError"?"本机空间不足，请先腾出空间。":err.message;
        return;
      }
      if(!live())return;
      sheet().close();
      localGroups.defer();
      await renderShelf();
      if(!live())return;
      const pending=copyVisibility.pending();
      $("copyTally").textContent=value==="undo"?"已撤销封面更改":groups.some(g=>g.group.id===group.id && g.edit)?"已保存 · 待同步":"已恢复原封面";
      if(pending)reconnect.request(navigator.onLine);
    }
    for(const b of $("copyCoverModes").children)b.onclick=()=>{mode=b.dataset.mode;drawEditor();};
    find.oninput=list;
    $("copyCoverClose").onclick=()=>sheet().close();
    sheet().onclose=()=>{if(!sheet().open)stopEditing();};
    save.onclick=()=>run(()=>submit(mode));
    undo.onclick=()=>run(()=>submit("undo"));
    sheet().showModal();drawEditor();
  }
  function tile(entry){
    const {group,count,file,manual,edit}=entry;
    const card=node("button",null,"copyTile");
    card.onclick=()=>editing?editCover(entry):open(String(group.id));
    const pending=edit?" · 待同步":"";
    card.setAttribute("aria-label",group.name+" · "+types[group.category]+" · "+count+" 项"+pending+(editing?" · 设置封面":""));
    if(current===String(group.id))card.setAttribute("aria-current","true");
    const label=node("span",null,"copyName");
    label.append(node("strong",group.name),node("small",(manual?"漫画合集":types[group.category])+" · "+count+" 项"+pending));
    card.append(art(group,file),label);
    return card;
  }
  function draw(){
    clear();
    if(!connected?.())return;
    for(const tab of $("copyCategories").children)tab.setAttribute("aria-pressed",kind===tab.dataset.kind);
    const query=normalized($("copyFind").value);
    const hits=groups.filter(({group:g})=>(!kind || g.category===kind) && normalized(g.name).includes(query));
    $("copyEditMode").hidden=!editable;
    $("copyEditMode").textContent=editing?"完成":"设置封面";
    $("copyEditMode").setAttribute("aria-pressed",editing);
    $("copyTally").textContent=editing?"选择要修改的分组":hits.length+" 个分组";
    if(!hits.length)tiles().append(node("p",query?"没有匹配的分组":"本机暂无这一类分组"));
    else for(const item of hits)tiles().append(tile(item));
    tiles().scrollTop=0;
  }
  function open(id){
    if(!connected?.() || busy || viewName!=="shelf")return;
    panel().close();
    choose(id);
  }
  function bind(view,counts,books,files,live,select){
    const previous=stamp;
    connected=live;choose=select;current=view.choice;
    editable=view.canCover;stamp=view.stamp;
    if(!editable)editing=false;
    const index=new Map();
    for(const [id,count] of counts){
      const group=view.labels.get(id);
      if(group && !group.hidden)index.set(id,{group,count,manual:group.manual,members:[],edit:view.covers.get(id)});
    }
    function offer(file){
      if(file.unavailable || file.library)return;
      const row=view.entry(file);
      // No opt-in metadata on old servers. Keep the group browsable
      // with an icon until a full sync confirms its cover preferences.
      if(!row || row.hidden || row.available===false || !Array.isArray(row.coverFor))return;
      const episode=row.kind==="videos" && file.series?mediaSets.label(file):file.series?.label;
      const title=episode?[file.series.title || file.title,episode].join(" · "):file.title;
      const member={file,row,title};
      for(const id of row.groups){
        const target=index.get(id);
        if(!target)continue;
        target.members.push(member);
        if(target.edit?target.edit.mode==="icon":target.group.iconOnly!==false && !target.group.draft)continue;
        const picked=target.edit?matches(row,target.edit.selected):row.coverFor.includes(id);
        const slot=row.sequence?.group===id ? row.sequence:null;
        const position=slot ? file.series?.number ?? slot.number : 0;
        const priority=picked?0:slot?1:file.artBytes || file.cover?.blob?2:3;
        const rank=[priority,position,file.title || "",row.kind,row.id];
        if(!target.rank || earlier(rank,target.rank))Object.assign(target,{file,rank});
      }
    }
    for(const b of books)offer(b);
    for(const m of files)if(m.size>0 && m.bytes===m.size)offer(m);
    // A background reconnect may have started before the sheet opened.
    // Keep an unsaved choice through a failed retry and unrelated redraws.
    const next=editingGroup && index.get(editingGroup.group.id);
    const interrupted=sheet().open && (!editable || previous!==stamp || !next ||
      next.members.length!==editingGroup.members.length ||
      next.members.some((m,i)=>!matches(m.row,editingGroup.members[i].row)));
    if(interrupted){sheet().close();stopEditing();}
    groups=[...index.values()].sort((a,b)=>a.group.name.localeCompare(b.group.name,"zh-CN",{numeric:true}));
    $("copyScopeLabel").hidden=groups.length>0;
    $("copyBrowse").hidden=!groups.length;
    $("copyBrowse").onclick=()=>{
      if(!live() || busy || !groups.length || viewName!=="shelf")return;
      editing=false;kind="";$("copyFind").value="";
      panel().showModal();draw();
    };
    $("copyEditMode").onclick=()=>{if(editable){editing=!editing;draw();}};
    $("copyGalleryClose").onclick=()=>panel().close();
    panel().onclose=()=>{if(!panel().open)clear();};
    $("copyShowAll").onclick=()=>open("");
    $("copyFind").oninput=draw;
    for(const tab of $("copyCategories").children)tab.onclick=()=>{kind=tab.dataset.kind;draw();};
    if(panel().open){
      const top=tiles().scrollTop;
      if(groups.length)draw();else panel().close();
      tiles().scrollTop=top;
      if(interrupted)$("copyTally").textContent="分组已更新，请重新选择";
    }
  }
  function earlier(a,b){
    return (a[0]-b[0] || a[1]-b[1] || a[2].localeCompare(b[2],"zh-CN",{numeric:true}) ||
      a[3].localeCompare(b[3]) || a[4].localeCompare(b[4]))<0;
  }
  return {bind,reset};
})();

const localGroups=(()=>{
  let account=null,connected=false,force=false,active=copyGroups.view(null),request=0;
  const live=who=>who===owner && who===account && sameLogin();
  function reset(){
    request++;account=null;connected=force=false;active=copyGroups.view(null);
    $("copyFilter").hidden=true;$("copyScope").replaceChildren();
    $("copyWarning").hidden=true;
    copyGallery.reset();
    copyVisibility.reset();
  }
  function connect(identity){
    reset();
    account=identity.owner;
    force=connected=identity.online && identity.organizerVersion>=1;
  }
  function recheck(){connected=force=true;}
  function defer(){connected=force=false;}
  function apply(data,all,bookRows,files){
    downloadShelf.checkSpaceView(data);
    const select=$("copyScope"),previous=active.choice;
    const full=copyGroups.view(data);
    const counts=new Map();
    let hidden=0;
    for(const item of all){
      const entry=full.entry(item);
      if(entry?.hidden){hidden++;continue;}
      for(const id of entry?.groups || [])counts.set(id,(counts.get(id)||0)+1);
    }
    select.replaceChildren(new Option("全部可见 · "+(all.length-hidden),""));
    for(const [kind,name] of [["folder","虚拟文件夹"],["tag","标签"]]){
      const group=document.createElement("optgroup");
      group.label=name;
      for(const item of Array.from(full.labels.values()).filter(g=>g.category===kind && counts.has(g.id))
        .sort((a,b)=>a.name.localeCompare(b.name,"zh-CN",{numeric:true}))){
        group.append(new Option(item.name+" · "+counts.get(item.id),String(item.id)));
      }
      if(group.childElementCount)select.append(group);
    }
    if(hidden)select.add(new Option("隐藏区 · "+hidden,"hidden"));
    if([...select.options].some(o=>o.value===previous))select.value=previous;
    active=copyGroups.view(data,select.value);
    $("copyFilter").hidden=select.options.length<=1;
    $("copyScopeTip").textContent=select.value==="hidden"?"仅查看隐藏的下载。点「隐藏管理」可恢复。":
      select.value?"显示组内的本机文件和未完成任务。":"分组按文件计数，含未完成任务。下方按作品显示。";
    select.onchange=()=>{
      if(!live(account) || busy){select.value=active.choice;return;}
      active=copyGroups.view(data,select.value);
      downloadShelf.changeScope();
    };
    const who=account;
    if(bookRows)copyGallery.bind(full,counts,bookRows,files,()=>live(who),id=>{
      select.value=id;
      if(select.value===id)select.onchange();
    });else copyGallery.reset();
  }
  // Capture the write guard before either inventory is read. A stale list
  // must not become authoritative just because it finished loading last.
  const snapshot=who=>copyGroups.read(who).catch(()=>undefined);
  function bookKeys(who){
    return transaction(["books","jobs"],"readonly",async stores=>{
      const keys=await Promise.all(Object.values(stores).map(s=>read(s.getAllKeys(prefix(who)))));
      return keys.flat().map(([,id])=>({id}));
    });
  }
  async function prepare(who,prior,bookRows,media,jobs=[]){
    if(!live(who))return;
    const turn=++request;
    // Replacing an excerpt gives us both a complete copy and a pending
    // task for the same book. Only request and count that file once.
    let books=[];
    // Pending tasks use the same IDs as complete copies. Keep their groups
    // on the device so that hidden titles stay out of search after a restart.
    const files=media.items.filter(m=>!m.library || (m.size>0 && m.bytes===m.size));
    let data,warning=false;
    const send=(...args)=>{
      if(!live(who) || turn!==request)throw Error("已切换书房。");
      return call(...args);
    };
    try{
      const rows=bookRows?[...bookRows,...jobs]:await bookKeys(who);
      books=[...new Map(rows.map(b=>[b.id,b])).values()];
      if(turn!==request || !live(who))return;
      if(prior===undefined)throw Error("未能读取本机分组。");
      data=connected && !media.error?
        await copyGroups.refresh(who,send,books,files,force,prior):prior;
      if(turn===request && !media.error)force=false;
    }catch(e){
      if(turn!==request || !live(who))return;
      warning=true;
      if(temporaryConnectionError(e)){connected=false;reconnect.request();}
      try{data=await copyGroups.read(who);}catch{}
    }
    if(turn!==request || !live(who))return;
    if(bookRows && data?.owner===who){
      // An organizer edit can be the device's last online operation.
      // Consume its saved order even on a cold, disconnected launch.
      try{
        await offlineSeries.reconcile(bookRows,data,()=>live(who) && turn===request);
      }catch{
        warning=true;
        force=true;
      }
      if(turn!==request || !live(who))return;
    }
    if(warning || connected)$("copyWarning").hidden=!warning;
    const all=[...books,...files];
    apply(data,all,bookRows,files);
    if(bookRows)copyVisibility.bind(data,active,all);
  }
  function names(item){
    const row=active.entry(item);
    return row && !row.hidden?row.groups.map(id=>active.labels.get(id)?.name).join(" "):"";
  }
  return {reset,connect,recheck,defer,snapshot,prepare,names,scope:()=>active.choice,
    view:()=>active,
    enabled:()=>!$("copyFilter").hidden,visible:item=>active.visible(item),
    hidden:item=>!!active.entry(item)?.hidden,revision:()=>active.revision,stamp:()=>active.stamp};
})();

const downloadShelf=(()=>{
  const names={all:"全部",book:"书籍",comic:"漫画",video:"影片",music:"音乐",audiobook:"有声书"};
  const paths={
    note:"M16 4H5v16h14v-8M10 14l1-4 8-8 3 3-8 8Z",
    folder:"M3 19V5h7l2 3h9v11H3Z",
    bookmark:"M5 21V5q0-2 2-2h10q2 0 2 2v16l-7-5Z",
    highlight:"M3 20h9M5 16l5 2 11-11-5-5L5 13v3ZM13 5l5 5",
    sliders:"M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm6 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
    left:"m15 5-7 7 7 7",right:"m9 5 7 7-7 7",close:"M6 6l12 12M6 18 18 6",
    refresh:"M3 11a9 9 0 1 1 2 7M3 4v7h7",
    book:"M12 6C8 3 5 3 2 4v15c3-1 6-1 10 2 4-3 7-3 10-2V4c-3-1-6-1-10 2v15",
    comic:"M3 4h18v16H3zM3 12h18M12 4l-3 8m6 0 2 8",
    video:"M3 4h18v16H3zM10 9l5 3-5 3z",
    music:"M9 17V5l11-2v12M9 9l11-2M9 17a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0m11-2a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0",
    audiobook:"M3 15v-3a9 9 0 0 1 18 0v3M3 13h5v8H5a2 2 0 0 1-2-2zm18 0h-5v8h3a2 2 0 0 0 2-2z",
    grid:"M4 4h6v6H4Zm10 0h6v6h-6ZM4 14h6v6H4Zm10 0h6v6h-6Z",
    list:"M4 6h.1M4 12h.1M4 18h.1M9 6h11M9 12h11M9 18h11",
    details:"M3 4h18v16H3ZM7 8h4v5H7Zm8 0h2m-2 4h2M7 16h10",
    more:"M5 12h.1M12 12h.1M19 12h.1",
    play:"M7 4l12 8-12 8Z",
    drive:"M3 13l3-9h12l3 9v7H3zM3 13h18M16 16.5h1",
    sync:"M3 10A9 9 0 0 1 19 6l2 3m0-6v6h-6M21 14a9 9 0 0 1-16 4l-2-3m0 6v-6h6",
    search:"M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0"
  };
  function icon(key){
    const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
    const path=document.createElementNS(svg.namespaceURI,"path");
    svg.setAttribute("viewBox","0 0 24 24");svg.setAttribute("aria-hidden","true");
    path.setAttribute("d",paths[key]);svg.append(path);
    return svg;
  }
  let summaries=[], category="all", flag="", totals=null, snapshot=[], cleaning=false;
  // One shelf inventory and one set of action handlers serve all layouts.
  // Compact covers delegate to the live control, including a filtered episode.
  const views=(()=>{
    let layout="details",expanded=null,expandedScope="",restoreFocus=false;
    const key=account=>"offline.layout."+account;
    const toolbar=()=>$("localViews");
    function select(next){
      layout=["grid","list","details"].includes(next)?next:"details";
      $("books").dataset.layout=layout;
      for(const b of toolbar().children)b.setAttribute("aria-pressed",String(b.dataset.layout===layout));
    }
    async function connect(account){
      const saved=await readerDeviceSession.readPreference(key(account)).catch(()=>null);
      if(owner===account && sameLogin())select(saved);
    }
    function init(){
      for(const b of toolbar().children)b.onclick=()=>{
        if(!owner || !sameLogin() || layout===b.dataset.layout)return;
        const account=owner;
        select(b.dataset.layout);
        expanded=null;
        refresh();
        readerDeviceSession.writePreference(key(account),layout).catch(()=>{
          if(account===owner && sameLogin())tell("视图已切换，本机未能记住选择。",true);
        });
      };
    }
    function summary(row){
      if(row.issues)return row.issues.length+" 话";
      if(row.book){
        const meter=row.el.querySelector(".deviceMeter span");
        if(meter)return meter.textContent;
        const {plan,navigation}=row.book;
        const partial=plan.first>0 || navigation?.count>plan.count;
        return (partial?"节选 ":"")+plan.count+" 页";
      }
      const position=row.el.querySelector(":scope > .localPosition")?.textContent;
      if(row.query || row.ambiguous || row.rows.length===1 && position)return position;
      if(row.rows.length>1)return row.rows.length+({music:" 首",video:" 集",audiobook:" 章"}[row.kind] || " 项");
      return size(row.bytes);
    }
    function toggle(row){
      if(busy || !sameLogin() || !row.el.isConnected)return;
      const previous=expanded;
      expanded=previous===row?null:row;
      expandedScope=localGroups.scope();
      if(previous && previous!==row)display(previous);
      display(row);
      row.compact.more.focus({preventScroll:true});
      const target=expanded===row && row.el.offsetHeight<innerHeight-150?row.el:row.compact.more;
      target.scrollIntoView({block:"nearest"});
    }
    function controls(row){
      const {el}=row;
      const art=el.querySelector(":scope > .downloadArt");
      const action=row.rows?el.querySelector(":scope > .primary"):art;
      const open=node("button",null,"compactOpen"),more=node("button",null,"compactMore");
      const info=node("span",null,"compactInfo");
      open.append(node("strong",row.title),info);
      more.append(icon("more"),node("span","收起详情"));
      open.onclick=()=>{if(!busy && sameLogin() && action.isConnected)action.click();};
      more.onclick=()=>toggle(row);
      el.addEventListener("keydown",event=>{
        if(event.key==="Escape" && !event.defaultPrevented && expanded===row){
          event.preventDefault();toggle(row);
        }
      });
      el.prepend(open,more);
      return {open,info,more,art,action};
    }
    function display(row){
      if(!row.compact && (layout==="details" || row.el.hidden))return;
      const {open,info,more,art,action}=row.compact??=controls(row);
      const showing=expanded===row;
      const compact=layout!=="details" && !showing;
      row.el.classList.toggle("compactCopy",compact);
      row.el.classList.toggle("openCopy",showing);
      art.inert=compact;
      open.hidden=!compact;
      more.hidden=layout==="details";
      more.setAttribute("aria-expanded",String(showing));
      more.title=(showing?"收起详情":"展开详情")+" · "+row.title;
      more.setAttribute("aria-label",more.title);
      if(!compact || row.el.hidden)return;
      const state=row.sync==="conflict"?"有冲突":row.sync==="pending"?"待同步":"";
      row.el.dataset.sync=row.sync || "";
      const detail=[names[row.kind],summary(row)].filter(Boolean).join(" · ");
      info.textContent=state || detail;
      open.disabled=action.disabled;
      const label=action.getAttribute("aria-label") || "打开";
      open.title=[row.rows?row.title:"",label,detail,state].filter(Boolean).join(" · ");
      open.setAttribute("aria-label",open.title);
      if(action.hasAttribute("aria-haspopup"))open.setAttribute("aria-haspopup",action.getAttribute("aria-haspopup"));
    }
    // Sync and download events rebuild the shelf. Follow the same work
    // across the rebuild, never the old DOM node, title or list index.
    const anchor=()=>expanded && expandedScope===localGroups.scope()?expanded.key:null;
    function beforeRefresh(){
      restoreFocus=!!expanded && document.activeElement===expanded.compact.more;
    }
    function refresh(){
      const key=anchor();
      expanded=key?pages.shown.find(row=>row.key===key):null;
      for(const row of pages.shown)display(row);
      if(restoreFocus && expanded)expanded.compact.more.focus({preventScroll:true});
      restoreFocus=false;
    }
    function reset(){expanded=null;restoreFocus=false;expandedScope="";select("details");}
    return {init,connect,anchor,beforeRefresh,refresh,reset};
  })();
  const activeJobs=new Map();
  const localCovers=new WeakMap();
  const visibleArt=new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries){
      if(!isIntersecting)continue;
      visibleArt.unobserve(target);
      const m=localCovers.get(target);
      if(!m || !target.isConnected || owner!==m.owner || !sameLogin())continue;
      mediaStore.artwork(m).then(data=>{
        if(!data || !target.isConnected || owner!==m.owner || !sameLogin())return;
        const cover=new Image();
        cover.alt="";cover.className="offlineCover";
        cover.onerror=()=>cover.remove();
        cover.src="data:image/jpeg;base64,"+data;
        target.append(cover);
      }).catch(()=>{});
    }
  });
  function observeArt(target,item){
    localCovers.set(target,item);
    visibleArt.observe(target);
  }
  const ready=m=>m.size>0 && m.bytes===m.size;
  const bookKind=b=>b.series || comicFormat(b.format) ? "comic" : "book";
  const bytes=b=>(b.bytes || 0)+(b.cover?.blob?.size || 0);
  const fold=s=>String(s || "").normalize("NFKC").toLocaleLowerCase();
  const latest=(b,p)=>Math.max(b.openedAt||0,b.pendingOpen||0,b.shelfState?.lastReadAt||0,p?.changedAt||0);
  const titles=new Intl.Collator("zh-CN",{numeric:true});
  const compare=(a,b)=>titles.compare(a.title,b.title);
  const sum=items=>items.reduce((total,m)=>total+m.bytes,0);
  function failure(e){
    if(e.issue==="limit" || e.issue==="space")return e.message;
    if(e.name==="QuotaExceededError")return "本机空间不足，请清理后重试";
    if(e.name==="TypeError" || e.status===0)return "连接中断，请检查网络后重试";
    if(e.status===403 || e.status===401)return "访问受限，请重新登录并核对权限";
    if(e.status===404)return "未找到原件，请核对书库";
    if(e.message && !/[/:\\]/.test(e.message))return e.message.slice(0,90);
    return "无法完成下载，请检查连接和原件";
  }
  async function mediaSnapshot(account){
    try {
      const [items,points]=await Promise.all(["items","points"].map(table=>mediaStore.rows(table,account)));
      return {items,points:new Map(points.map(p=>[p.key,p]))};
    } catch {
      // Keep books accessible if the separate media database cannot be opened.
      return {items:[],points:new Map(),error:true};
    }
  }
  function reset(){
    views.reset();
    resetPages();
    downloadBudget.reset();
    localGroups.reset();
    visibleArt.disconnect();
    mediaSets.close();
    offlinePlaylist.reset();
    $("shelf").classList.remove("oneComic");
    summaries=[];totals=null;clearSpace();tasks.reset();category="all";flag="";
    $("localFlags").hidden=true;
    for(const child of $("localFlags").children)child.textContent="";
    $("localQuery").value="";$("localOrder").value="recent";
    $("spaceDialog").close();$("spaceQuery").value="";
    $("taskRows").hidden=false;$("taskSwitch").setAttribute("aria-expanded","true");
    for(const id of ["spaceList","spaceSummary","spaceInfo","spaceSelected","spaceType","spaceScope","mediaJobs","localTypes","localEmpty","taskSwitch"])
      $(id).replaceChildren();
    $("libraryBar").hidden=$("taskArea").hidden=$("localEmpty").hidden=true;
    $("manageSpace").disabled=true;
  }
  function art(el,kind,title,artwork,read){
    const thumb=node(read?"button":"div",null,"downloadArt");
    if(read){
      thumb.setAttribute("aria-label","打开《"+title+"》");
      thumb.onclick=()=>read.click();
    }else thumb.setAttribute("aria-hidden","true");
    let cover=el.querySelector(":scope > .offlineCover");
    if(artwork?.blob){
      cover=new Image();
      cover.alt="";
      cover.loading="lazy";
      cover.className="offlineCover";
      const url=URL.createObjectURL(artwork.blob);
      shelfCoverUrls.add(url);
      cover.src=url;
    }
    const seed=Array.from(title).reduce((n,c)=>(n*31+c.codePointAt(0))%5,0);
    thumb.dataset.tone=String(seed);
    if(el.classList.contains("localMedia")){
      thumb.classList.add("mediaArt");
      thumb.append(node("i"),icon(kind));
    }else{
      thumb.classList.add("jacket");
      drawBookplate(thumb,artwork.id,title);
    }
    if(cover){cover.onerror=()=>cover.remove();thumb.append(cover);}
    el.prepend(thumb);
  }
  function progressInfo(book,pos) {
    const plan=book.plan,map=book.navigation;
    const seen=pos && (pos.revision || pos.dirty);
    const inside=seen && includesPage(plan,pos.page);
    const range=!plan.numbers && (plan.first>0 || map?.count>plan.count);
    const info=[];
    const content=book.format==="pdf" ? (book.pdfSource?"含 PDF 原件":"仅文字") :
      publicationFormat(book.format) ? (book.assetCount?"含出版排版":"仅文字") : "";
    if(range)info.push("已下载第 "+(plan.first+1)+(plan.count===1?"":"–"+(plan.first+plan.count))+" 页");
    else if(map?.count===plan.count && !plan.first && !plan.numbers && !comicFormat(book.format))
      info.push((content==="仅文字"?"整本文字":"整本已下载")+" · "+plan.count+" 页");
    if(content && (range || content!=="仅文字"))info.push(content);
    const number=seen?displayPageIndex(pos.page,map?.order || (book.imagePublication?plan.numbers:null))+1:0;
    if(seen && !inside){
      info.push("上次在第 "+number+" 页，未下载");
      return {info,outside:true};
    }
    if(!inside){
      const start=plan.anchor || {page:plan.first,offset:0};
      const first=chapterAt(book.toc || [],start.page,start.offset);
      if(first?.title && !book.imagePublication && ["txt","epub","kindle"].includes(book.format))
        info.push(first.page<plan.first?"从「"+first.title+"」中途开始":"从「"+first.title+"」开始");
      return {info};
    }
    const total=map?.count || (!plan.first?plan.count:0);
    const chapter=chapterAt(book.toc || [],pos.page,pos.offset,book.imagePublication);
    const sub=pos.imageY==null?"":" · 图内 "+Math.floor(pos.imageY/100)+"%";
    if(chapter?.title && !book.imagePublication && !comicFormat(book.format))info.push(chapter.title);
    info.push("第 "+number+(total?" / "+total:"")+" 页"+sub);
    let percent=null;
    if(["txt","kindle","epub"].includes(book.format) && !book.imagePublication &&
        !map?.order && map?.count && map.units?.length===map.count){
      // Match the text reader's Unicode character offsets, including whitespace.
      let before=0,length=0;
      for(let i=0;i<map.count;i++){
        if(i===pos.page)before=length;
        length+=Math.max(1,map.units[i]);
      }
      percent=Math.max(0,Math.min(100,100*(before+pos.offset)/Math.max(1,length-1)));
    }
    return {info,percent};
  }
  function chapterActions(row,controls,outside){
    const {book,pos}=row,{navigation,plan}=book;
    const coverage=savedChapters(book);
    if(coverage){
      const directory=button("",()=>bookPicker.directory(book,pos,coverage));
      directory.className="savedDirectory";
      directory.setAttribute("aria-haspopup","dialog");
      directory.append(node("strong","本机目录"),node("span",coverage.label),icon("right"));
      controls.before(directory);
    }
    if(!navigation?.count || plan.numbers || plan.count>=navigation.count || book.assetCount ||
        row.hasJob || row.sync==="conflict" || !["txt","epub","kindle"].includes(book.format))return;
    const caption=outside?"补到上次位置":plan.first+plan.count<navigation.count?"下载后续":"下载前文";
    const fill=button(caption,async()=>{
      if(owner!==book.owner || !sameLogin())return;
      try{
        await bookPicker.choose(book.id,{gen:book.gen,pages:navigation.count});
      }catch(e){
        if(!temporaryConnectionError(e))throw e;
        tell("连接家庭库后可以继续下载。已保存的内容仍可离线阅读。",true);
      }
    });
    fill.className="extendBook";
    fill.title="先预览下载范围，确认后开始下载";
    controls.append(fill);
  }
  function decorateBook(row,controls){
    const {el,book,pos}=row;
    const meta=el.querySelector(":scope > p");
    const {info,percent,outside}=progressInfo(book,pos);
    const line=node("div",null,"deviceInfo");
    if(info.length){
      for(const part of info)line.append(node("div",part));
      if(outside)line.classList.add("outsideRange");
      if(percent!=null){
        const label=Number(percent.toFixed(1))+"%";
        const bar=node("progress");
        bar.max=100;bar.value=percent;
        bar.setAttribute("aria-label","全书进度 "+label);
        const meter=node("div",null,"deviceMeter");
        meter.append(bar,node("span",label));
        line.append(meter);
      }
    }else line.append(node("div",meta.textContent));
    controls.before(line);
    const options=[...controls.children].filter((b,i)=>i>0 && !/^(连续阅读|单页阅读|处理冲突|恢复保留)/.test(b.textContent));
    const details=node("details",null,"bookOptions");
    const summary=node("summary","管理");
    summary.setAttribute("aria-label","管理下载 · "+book.title);
    details.append(summary);
    if(info.length)details.append(meta);else meta.remove();
    actions(details,...options);
    chapterActions(row,controls,outside);
    el.append(details);
  }
  function issueMatch(input){
    const q=fold(input.trim());
    const range=q.split(/[-~至—–]/).map(comicIssueNumber);
    if(range.length<=2 && !range.includes(null)){
      const [first,last=first]=range;
      return b=>b.series.number!=null && b.series.number>=first && b.series.number<=last;
    }
    return (b,words)=>words.includes(q);
  }
  // Bind the preview to these exact downloads and reading positions. A
  // synchronized change from another window may have no dirty flag.
  function issueVersion(b,pos){
    const s=b.series;
    return JSON.stringify([b.gen,b.title,s?.key,s?.title,s?.number,s?.label,s?.order,
      b.shelfState?.mark,b.shelfState?.effective,b.shelfDraft?.mark,b.openedAt,b.pendingOpen,pos]);
  }
  function issuePanel(details,row,info,states,saved){
    const perPage=12,urls=[],scope=localGroups.scope(),stamp=localGroups.stamp();
    const group=scope==="hidden"?"隐藏区":localGroups.view().labels.get(Number(scope))?.name;
    const items=row.issues.map(b=>{
      const s=states.get(b.id);
      const words=fold([b.title,b.series.label,b.format,localGroups.names(b)].join(" "));
      return {b,s,words};
    }).sort((a,b)=>Number(b.s.conflict)-Number(a.s.conflict) || a.b.series.order-b.b.series.order);
    const tools=node("div",null,"issueTools"),query=node("input",null,"issueQuery");
    query.type="search";query.placeholder="话号、范围或名称";
    query.setAttribute("aria-label","搜索本机分话，如第 8 话或 20–40");
    const status=node("select",null,"issueState"),count=node("span");
    status.setAttribute("aria-label","按分话状态筛选");
    count.setAttribute("role","status");
    const labels={new:"未读",reading:"在读",finished:"已读",partial:"部分下载",pending:"待同步",conflict:"有冲突"};
    const matches=(s,key)=>!key || s.state===key || s[key]===true;
    status.add(new Option("全部状态",""));
    for(const [key,label] of Object.entries(labels)){
      const n=items.filter(i=>matches(i.s,key)).length;
      if(n || saved?.status===key)status.add(new Option(label+" "+n,key));
    }
    let results=[],index=0;
    row.issueView=()=>({query:query.value,status:status.value,index,
      first:results[index*perPage]?.b.id,focused:document.activeElement===query,
      start:query.selectionStart,end:query.selectionEnd});
    const remove=button("批量移除…",()=>showSpace({
      title:row.title,scope,stamp,
      filters:[group,status.value && labels[status.value],query.value.trim()].filter(Boolean).join(" · "),
      versions:new Map(results.map(({b})=>[b.id,issueVersion(b,info.get(b.id).pos)]))
    }));
    remove.setAttribute("aria-haspopup","dialog");
    tools.append(query,status,count,remove);
    const pager=node("div",null,"issuePager"),foot=node("div",null,"issuePager");
    const jump=node("select",null,"issuePage");
    jump.setAttribute("aria-label","跳到本机分话范围");
    const nav=(label,delta,back=false)=>{
      const control=node("button",label);
      control.onclick=()=>{
        display(index+delta);
        if(back){
          jump.focus({preventScroll:true});
          tools.scrollIntoView({block:"start"});
        }
      };
      return control;
    };
    const prev=nav("上一页",-1),next=nav("下一页",1),back=nav("上一页",-1,true),more=nav("下一页",1,true);
    pager.append(prev,jump,next);
    foot.append(back,nav("回到筛选",0,true),more);
    details.append(tools,pager,foot);
    function clear(){
      for(const card of details.querySelectorAll(":scope > .card"))card.remove();
      for(const url of urls)if(shelfCoverUrls.delete(url))URL.revokeObjectURL(url);
      urls.length=0;
    }
    function display(page){
      clear();
      index=page;
      const start=index*perPage;
      jump.value=String(index);
      back.disabled=prev.disabled=!index;
      next.disabled=more.disabled=start+perPage>=results.length;
      for(const {b,s} of results.slice(start,start+perPage)){
        const card=shelfBookCard(b,info.get(b.id),urls);
        const label=b.series.label,suffix=" · "+b.title;
        const caption=[label!==b.title && (label?.endsWith(suffix)?label.slice(0,-suffix.length):label),
          b.series.copy,labels[s.state],s.range].filter(Boolean);
        card.querySelector("h2").prepend(node("small",caption.join(" · "),"issueCaption"));
        foot.before(card);
      }
    }
    function filter(restore){
      const test=issueMatch(query.value);
      results=items.filter(({b,s,words})=>matches(s,status.value) && test(b,words));
      const n=results.length;
      const unit=results.some(r=>r.b.series.number==null)?" 项（含封面）":" 话";
      count.textContent=n?n+unit+" · "+size(results.reduce((sum,r)=>sum+bytes(r.b),0)):"未找到分话";
      remove.disabled=!n;
      pager.hidden=foot.hidden=n<=perPage;
      jump.replaceChildren();
      for(let i=0;n>perPage && i<n;i+=perPage)
        jump.add(new Option((i+1)+"–"+Math.min(n,i+perPage)+" / "+n,String(i/perPage)));
      const at=restore?results.findIndex(r=>r.b.id===restore.first):-1;
      display(at>=0?Math.floor(at/perPage):Math.min(restore?.index || 0,Math.max(0,Math.ceil(n/perPage)-1)));
    }
    query.oninput=status.onchange=()=>filter();
    jump.onchange=()=>display(Number(jump.value));
    if(saved){
      query.value=saved.query;
      status.value=saved.status;
      if(saved.focused)queueMicrotask(()=>{
        if(!query.isConnected || !sameLogin() || row.el?.hidden)return;
        query.focus({preventScroll:true});
        query.setSelectionRange(saved.start,saved.end);
      });
    }
    filter(saved);
    return ()=>{row.issueView=null;clear();tools.remove();pager.remove();foot.remove();};
  }
  function bookCard(row,info,states,saved){
    const {el,kind,title}=row;
    el.classList.add("localBook","bookDownload");el.dataset.kind=kind;
    const controls=el.querySelector(":scope > .actions");
    const read=controls.firstElementChild;
    read.classList.add("primary");
    const directory=controls.querySelector(".localDirectoryOpen");
    art(el,kind,title,row.artwork || {id:row.book.id},directory || read);
    if(directory)el.querySelector(".downloadArt").setAttribute("aria-haspopup","dialog");
    if(!el.classList.contains("seriesCard"))decorateBook(row,controls);
    const details=el.querySelector(":scope > details");
    const summary=details.querySelector("summary");
    // A long comic can contain hundreds of issues. Build individual controls
    // on demand, including when conflicts open the management panel at once.
    let dispose;
    if(saved)details.open=true;
    function update(){
      summary.textContent=details.open?"收起":"管理";
      if(!row.issues || row.el!==el)return;
      if(details.open)dispose??=issuePanel(details,row,info,states,saved);
      else {dispose?.();dispose=null;}
      saved=null;
    }
    details.ontoggle=update;
    update();
    el.dataset.sync=row.sync || "";
    if(row.sync){
      const label=node("span",row.sync==="conflict"?"有冲突":"待同步","deviceStatus");
      el.querySelector("h2").prepend(label);
    }
  }
  function filterStatus(){
    const group=$("localFlags");
    let any=false;
    for(const button of group.children){
      const key=button.dataset.flag;
      const count=summaries.filter(r=>r.sync===key).length;
      if(count)any=true;
      else if(flag===key)flag="";
      button.hidden=!count;
      button.textContent=(key==="conflict"?"有冲突 ":"待同步 ")+count;
      button.setAttribute("aria-pressed",String(flag===key));
    }
    group.hidden=!any;
  }
  function mediaCard(m,point){
    const box=card(m.title);
    box.classList.add("localBook","localMedia");box.dataset.kind=m.kind;
    art(box,m.kind,m.title);
    box.append(node("p",[m.series?mediaSets.label(m):m.collection,m.detail,m.series?"":names[m.kind],size(m.bytes)].filter(Boolean).join(" · ")));
    const here=point?.chapter===m.id,at=here?point.positionMs:m.positionMs;
    const parts=[];
    if(m.unavailable)parts.push("原件暂不可用");
    else if(here && mediaStore.finished(point))parts.push("已完成");
    else if(at>0)parts.push("上次 "+cinema.clock(at/1000));
    if(point?.conflict)parts.push("进度待核对");else if(point?.dirty)parts.push("进度待同步");
    if(parts.length)box.append(node("div",parts.join(" · "),"localPosition"));
    const play=button(offlineMedia.nativeFor(m)?"后台收听":"离线播放",()=>offlineMedia.playSaved(m));
    play.className="primary";play.disabled=!!m.unavailable;
    const manage=button(point?.conflict?"处理影音冲突":"管理影音",()=>offlineMedia.manage(m,point));
    play.setAttribute("aria-label",play.textContent);
    play.title=play.textContent;
    play.replaceChildren(icon("play"));
    box.append(play,manage);
    return box;
  }
  function bookTask(job){
    const hidden=localGroups.hidden(job);
    const el = card(job.title),
      running = transfers.has(job.id);
    el.append(
      node(
        "p",
        (running ? "下载中" : hidden ? "已隐藏，恢复显示后可继续" : job.failed ? "下载失败" : "等待继续") +
          " · " +
          job.cursor +
          " / " +
          job.plan.count +
          " · " +
          size(job.bytes) +
          (job.assetCount
            ? (comicFormat(job.format) ? " · 漫画图页 " : job.pdfSource ? " · 原件分段 " : " · 出版资源 ") + job.assetCursor + " / " + job.assetCount
            : ""),
      ),
    );
    if(!hidden && !running && job.failed && job.failure)el.append(node("p",job.failure));
    const meter=node("progress");
    meter.max=job.plan.count+(job.assetCount || 0);
    meter.value=job.cursor+(job.assetCursor || 0);
    meter.setAttribute("aria-label",job.title+" 下载进度");
    el.append(meter);
    const control = button(running ? "暂停" : "继续下载", () =>
      running ? transfers.get(job.id)?.abort() : launchDownload(job),
    );
    control.disabled=hidden && !running;
    actions(
      el,
      control,
      button("放弃任务", async () => {
        if (!confirm("放弃这次下载？之前完成的版本会保留。")) return;
        transfers.get(job.id)?.abort();
        await discardJob(owner, job.id, job.gen);
        await renderShelf();
      }),
    );
    return el;
  }
  function paintProgress(m){
    const task=activeJobs.get(m.key);
    if(!task || m.owner!==owner || task.generation!==m.generation)return;
    const running=offlineMedia.current()?.key===m.key;
    const state=ready(m)?"整理播放资料":running?"下载中":m.failed?"下载失败":offlineMedia.busy()?"排队中":"等待继续";
    task.label.textContent=state+" · "+size(m.bytes)+(m.size?" / "+size(m.size):"")+
      (!running && m.failed && m.failure?" · "+m.failure:"");
    if(m.size){task.meter.max=m.size;task.meter.value=m.bytes;}
  }
  function mediaTask(m){
    const row=card(m.title);
    const label=node("p"),meter=node("progress");
    meter.setAttribute("aria-label",m.title+" 下载进度");
    activeJobs.set(m.key,{generation:m.generation,label,meter});
    paintProgress(m);row.append(label,meter);
    if(localGroups.hidden(m))label.textContent="已隐藏 · 已保存 "+size(m.bytes)+"，恢复显示后可续传。";
    else if(m.unavailable)label.textContent="原件暂不可用 · 已保存 "+size(m.bytes);
    if(!offlineMedia.busy()){
      const items=[];
      if(!m.unavailable && !localGroups.hidden(m))items.push(button(m.failed?"重试下载":"继续下载",()=>offlineMedia.resume([m])));
      items.push(button("管理影音",()=>offlineMedia.open()));
      actions(row,...items);
    }
    return row;
  }
  // Keep queue membership separate from the visible page. A filter can
  // narrow a new resume request, but never change a transfer already running.
  const tasks=(()=>{
    const limit=24;
    let rows=[],matches=[],page=0,scope="",playing=null;
    const audio=new Map();
    const visible=() => !$("taskRows").hidden;
    const state=()=> $("taskState").value;
    const kind=()=> $("taskKind").value;
    const query=()=>fold($("taskQuery").value.trim());
    function resetFilters(){
      $("taskState").value=$("taskKind").value=$("taskQuery").value="";
      page=0;
    }
    function clearRows(){
      activeJobs.clear();
      $("downloads").replaceChildren();
      $("mediaJobs").replaceChildren();
      $("taskQueue").replaceChildren();
      $("taskQueue").hidden=true;
      $("taskPage").replaceChildren();
      $("taskResult").textContent="";
    }
    function reset(){
      $("taskTools").hidden=true;
      resetFilters();clearRows();audio.clear();
      rows=[];matches=[];scope="";playing=null;
    }
    function status(row){
      if(row.media?row.file.key===playing:transfers.has(row.file.id))return "running";
      if(row.file.unavailable || row.hidden)return "unavailable";
      return row.file.failed?"failed":"waiting";
    }
    function renderPage(index,top=0){
      const last=Math.max(0,Math.ceil(matches.length/limit)-1);
      page=Math.min(last,Math.max(0,index));
      const books=$("downloads"),media=$("mediaJobs");
      activeJobs.clear();
      books.replaceChildren();media.replaceChildren();
      for(const row of matches.slice(page*limit,(page+1)*limit)){
        if(row.media)media.append(mediaTask(row.file));
        else books.append(bookTask(row.file));
      }
      $("taskPage").value=String(page);
      $("taskNext").disabled=page===last;
      $("taskPrev").disabled=!page;
      $("taskRows").scrollTop=top;
    }
    function draw(keep=false){
      const top=keep?$("taskRows").scrollTop:0;
      clearRows();
      matches=[];
      if(!visible()){
        $("taskTools").hidden=true;
        return;
      }
      const q=query(),filter=state(),type=kind(),narrow=!!(q || filter || type);
      for(const row of rows){
        if(type && row.kind!==type || filter && status(row)!==filter)continue;
        if(q){
          const f=row.file;
          row.words??=fold([f.title,f.collection,f.detail,f.series?.title,f.series?.label,
            f.series?.fileTitle,localGroups.names(f)].join(" "));
          if(!row.words.includes(q))continue;
        }
        matches.push(row);
      }
      const count=matches.length,tools=$("taskTools");
      tools.hidden=rows.length<=1 && !narrow;
      $("taskPager").hidden=count<=limit;
      if(count>limit){
        for(let start=0;start<count;start+=limit){
          const range=(start+1)+"–"+Math.min(count,start+limit)+" / "+count;
          $("taskPage").add(new Option(range,String(start/limit)));
        }
      }else if(narrow){
        $("taskResult").textContent=count?"匹配 "+count+" / "+rows.length+" 项":"没有匹配的单项下载";
      }
      const queue=$("taskQueue");
      if(offlineMedia.busy()){
        const pause=node("button","暂停影音队列");
        pause.onclick=offlineMedia.pause;
        queue.append(pause);
      }else{
        const waiting=matches.filter(r=>r.media && !r.hidden && !r.file.unavailable)
          .map(r=>r.file).sort(mediaStore.resumeOrder);
        if(waiting.length>1)queue.append(button(narrow?"继续匹配的 "+waiting.length+" 项影音":"继续全部影音任务",
          ()=>offlineMedia.resume(waiting)));
      }
      queue.hidden=!queue.childElementCount;
      renderPage(keep?page:0,top);
    }
    function bind(media,jobs,queued){
      const next=localGroups.scope();
      const keep=scope===next;
      if(!keep)resetFilters();
      scope=next;
      playing=offlineMedia.current()?.key;
      rows=[];audio.clear();
      for(const file of jobs){
        if(queued.has(file.id) || !localGroups.visible(file))continue;
        rows.push({file,kind:bookKind(file),hidden:localGroups.hidden(file)});
      }
      for(const file of media.items){
        if(ready(file) || !localGroups.visible(file))continue;
        const row={file,kind:file.kind,hidden:localGroups.hidden(file),media:true};
        rows.push(row);
        audio.set(file.key,row);
      }
      const count=rows.length+Number(!$("seriesTask").hidden);
      const area=$("taskArea"),toggle=$("taskSwitch");
      if(area.hidden && count){
        $("taskRows").hidden=!!summaries.length && count>1;
        toggle.setAttribute("aria-expanded",String(visible()));
      }
      area.hidden=!count && !offlineMedia.busy();
      if(!rows.length)resetFilters();
      const failed=rows.filter(r=>status(r)==="failed").length;
      const active=offlineMedia.busy() || transfers.size>0;
      toggle.textContent="下载任务 · "+count+(failed?" · "+failed+" 项失败":count?active?" · 下载中":" · 等待继续":" · 正在整理");
      toggle.classList.toggle("hasFailure",failed>0);
      draw(keep);
    }
    function update(m){
      const row=audio.get(m.key);
      if(!row || m.owner!==owner || row.file.generation!==m.generation)return;
      row.file=m;
      const current=offlineMedia.current()?.key;
      if(current!==playing){
        playing=current;
        if(state())draw(true);
      }
      paintProgress(m);
    }
    function init(){
      $("taskSwitch").onclick=()=>{
        $("taskRows").hidden=visible();
        $("taskSwitch").setAttribute("aria-expanded",String(visible()));
        draw(true);
      };
      $("taskState").onchange=$("taskKind").onchange=$("taskQuery").oninput=()=>draw();
      $("taskPage").onchange=()=>renderPage(Number($("taskPage").value));
      $("taskNext").onclick=()=>renderPage(page+1);
      $("taskPrev").onclick=()=>renderPage(page-1);
    }
    return {init,reset,bind,update};
  })();
  // Keep just one page of controls, event listeners and cover URLs live.
  // A refresh can change ordering, so track the expanded work by identity.
  const pageSize=24;
  const pages={matches:[],shown:[],index:0,scope:null,query:""};
  let buildCard=null;
  function clearPage(){
    visibleArt.disconnect();
    clearPageCovers();
    $("books").replaceChildren();
    for(const row of pages.shown){
      row.el=null;
      row.issueView=null;
      row.compact=null;
    }
    pages.shown=[];
  }
  function resetPages(){
    clearPage();
    buildCard=null;
    pages.matches=[];pages.index=0;pages.scope=null;pages.query="";
    $("shelfPager").hidden=$("shelfFoot").hidden=true;
    $("shelfPage").replaceChildren();
  }
  function pageTop(){
    $("shelfPage").focus({preventScroll:true});
    $("shelfPager").scrollIntoView({block:"start"});
  }
  function showPage(index,fromFoot=false,restore=null){
    if(!buildCard || !sameLogin() || viewName!=="shelf")return;
    const last=Math.max(0,Math.ceil(pages.matches.length/pageSize)-1);
    pages.index=Math.max(0,Math.min(index,last));
    const start=pages.index*pageSize;
    views.beforeRefresh();
    clearPage();
    pages.shown=pages.matches.slice(start,start+pageSize);
    $("books").append(...pages.shown.map(row=>buildCard(row,restore?.get(row.key))));
    $("shelfPage").value=String(pages.index);
    $("shelfPrev").disabled=$("shelfBack").disabled=!pages.index;
    $("shelfNext").disabled=$("shelfForward").disabled=pages.index===last;
    views.refresh();
    if(fromFoot)pageTop();
  }
  function paginate(visible,q,refresh){
    const keep=refresh && pages.scope===localGroups.scope() && pages.query===q;
    // Retry timers rebuild the shelf even when the server is unreachable.
    // Preserve view controls only, never files, selections or old permissions.
    const restore=new Map();
    if(keep)for(const row of pages.shown){
      if(row.issueView && row.sync!=="conflict" && row.el.querySelector(":scope > details[open]"))
        restore.set(row.key,row.issueView());
    }
    const anchor=keep && (views.anchor() || restore.keys().next().value || (pages.index && pages.shown[0]?.key));
    const at=anchor?visible.findIndex(row=>row.key===anchor):-1;
    pages.matches=visible;
    pages.query=q;
    pages.scope=localGroups.scope();
    const select=$("shelfPage");
    select.replaceChildren();
    $("shelfPager").hidden=$("shelfFoot").hidden=visible.length<=pageSize;
    if(visible.length>pageSize){
      const ranges=document.createDocumentFragment();
      for(let i=0;i<visible.length;i+=pageSize){
        const text=(i+1)+"–"+Math.min(visible.length,i+pageSize)+" / "+visible.length;
        ranges.append(new Option(text,String(i/pageSize)));
      }
      select.append(ranges);
    }
    showPage(at>=0?Math.floor(at/pageSize):keep?pages.index:0,false,restore);
  }
  function filter(refresh=false){
    const q=fold($("localQuery").value.trim()), order=$("localOrder").value;
    filterStatus();
    const matches=summaries.filter(r=>(!flag || r.sync===flag) &&
      (!q || (r.byTrack?mediaSets.find(r,q).length:r.words.includes(q))));
    for(const b of $("localTypes").children){
      const key=b.dataset.type;
      const count=matches.filter(v=>key==="all" || v.kind===key).length;
      b.replaceChildren(names[key],node("span"," "+count));
      b.setAttribute("aria-label",names[key]+" "+count);
      b.setAttribute("aria-pressed",String(key===category));
    }
    const visible=matches.filter(r=>category==="all" || r.kind===category);
    visible.sort((a,b)=>(order==="recent"?b.used-a.used:0) ||
      (order==="size"?b.bytes-a.bytes:0) ||
      (order==="recent" || order==="new"?b.downloaded-a.downloaded:0) || compare(a,b));
    paginate(visible,q,refresh);
    const empty=$("localEmpty");
    empty.hidden=!!visible.length;
    if(!visible.length){
      empty.replaceChildren(icon(category==="all"?"book":category),
        node("strong",summaries.length?"没有符合条件的下载":localGroups.enabled()?"当前没有可见的下载":"本机还没有已完成的下载"));
      if(summaries.length){
        const clear=node("button","查看全部下载");
        clear.onclick=()=>{category="all";flag="";$("localQuery").value="";filter();};
        empty.append(clear);
      }else empty.append(node("p","联网后选择书籍、漫画或影音，下载到这台设备。"));
    }
  }
  function changeScope(){
    flag="";category="all";$("localQuery").value="";
    run(renderShelf);
  }
  // The shelf and the space dialog use the same protection checks. Read
  // local records directly so managing space never navigates away from a
  // picker, stops playback or depends on the currently selected group.
  async function load(account){
    const [books, jobs, positions, notes, estimate, batch, media, jackets] = await Promise.all([
      ...["books", "jobs", "positions", "notes"].map((n) => list(n, account)),
      navigator.storage?.estimate?.().catch(() => null),
      seriesQueue.current(account),
      mediaSnapshot(account),offlineJackets.snapshot(account),
    ]);
    const noteMap=new Map();
    for(const n of notes){
      if(!noteMap.has(n.id))noteMap.set(n.id,[]);
      noteMap.get(n.id).push(n);
    }
    const at=new Map(positions.map(p=>[p.id,p]));
    const work=new Map(jobs.map(j=>[j.id,j]));
    const info=new Map();
    for(const b of books){
      const pos=at.get(b.id),ns=noteMap.get(b.id) || [];
      info.set(b.id,{pos,ns,protection:bookProtection(b,pos,ns,work.get(b.id))});
    }
    const queued=new Set(batch?.items.slice(batch.index).map(item=>item.id));
    return {account,books,jobs,media,estimate,batch,jackets,positions,notes,info,queued};
  }
  function measure({account,books,jobs:bookJobs,media,estimate,jackets,info,queued},inventory){
    const copies=[];
    for(const b of books){
      const {protection}=info.get(b.id);
      const title=b.series?.title || b.title,kind=bookKind(b);
      copies.push({book:b,jacket:b.series && jackets.get(b.series.key),title:b.series?title+" · "+b.series.label:title,kind,bytes:bytes(b),
        reason:protection || (queued.has(b.id)?"有下载任务":"")});
    }
    for(const row of inventory.copies)copies.push(row);
    const artKeys=new Set(books.filter(b=>b.series).map(b=>b.series.key));
    const artBytes=[...artKeys].reduce((n,k)=>n+(jackets.get(k)?.blob?.size || 0),0);
    const partial=bookJobs.map(job=>({
      job,partial:true,kind:bookKind(job),title:job.title,bytes:job.bytes||0,
      reason:transfers.has(job.id)?"正在下载":queued.has(job.id)?"请先结束漫画队列":"",
      detail:job.series?.title || (job.previous?"更改下载范围":"")
    }));
    for(const item of media.items.filter(m=>!ready(m))){
      const point=media.points.get(mediaStore.work(item));
      partial.push({item,partial:true,kind:item.kind,bytes:item.bytes||0,title:item.title,
        reason:offlineMedia.busy()?"请先暂停影音队列":point?.conflict?"有冲突":point?.dirty?"待同步":""});
    }
    const records=[...copies,...partial];
    const used=sum(records)+artBytes;
    const available=estimate?.quota?" · 站点可用约 "+size(Math.max(0,estimate.quota-estimate.usage)):"";
    const totals={account,used,partial:sum(partial),available,byKind:new Map(artBytes ? [["comic",artBytes]] : []),error:media.error};
    for(const r of records)totals.byKind.set(r.kind,(totals.byKind.get(r.kind)||0)+r.bytes);
    return {records,totals,partial,used};
  }
  // Index only visible works. A series still needs its out-of-folder reading
  // history to distinguish skipped issues from files outside this selection.
  function render(data,drafts,runState){
    const {books,jobs:bookJobs,media,jackets,queued,positions,notes,info}=data;
    const series=offlineSeries.shelfBuilder(books,positions,notes,drafts);
    const groups=new Map();
    const pendingBooks=new Set(bookJobs.map(job=>job.id));
    for(const b of books){
      if(!localGroups.visible(b))continue;
      const record=info.get(b.id);
      const {pos,ns}=record;
      record.conflicts=Number(!!pos?.conflict)+ns.filter(n=>n.conflict).length+
        Number(!!b.shelfDraft?.conflict)+Number(!!b.reviewState?.conflict);
      record.pending=Number(!!pos?.dirty)+ns.filter(n=>n.dirty).length+Number(!!b.shelfDraft)+
        localBookmarks.pending(b).length+Number(!!b.reviewState?.dirty);
      const sync=record.conflicts?"conflict":record.pending || b.pendingOpen?"pending":"";
      const title=b.series?.title || b.title,kind=bookKind(b);
      const key=b.series?"series/"+b.series.key:"book/"+b.id;
      const row=groups.get(key) || {key,title,kind,used:0,bytes:0,downloaded:0,words:fold(title)};
      row.used=Math.max(row.used,latest(b,pos));
      if(sync==="conflict" || !row.sync)row.sync=sync;
      row.downloaded=Math.max(row.downloaded,b.downloaded || 0);
      row.words+=" "+fold([b.title,b.series?.label,b.format,localGroups.names(b)].join(" "));
      row.bytes+=bytes(b);
      if(b.series)(row.issues??=[]).push(b);
      else {row.book=b;row.pos=pos;row.hasJob=pendingBooks.has(b.id) || queued.has(b.id);}
      groups.set(key,row);
    }
    summaries=[...groups.values()];
    for(const row of summaries){
      if(!row.issues)continue;
      const jacket=jackets.get(row.issues[0].series.key);
      row.artwork=offlineJackets.choose(row.issues,localGroups.enabled() && !row.issues.some(b=>b.id===jacket?.source)?null:jacket);
      row.bytes+=jacket?.blob?.size || 0;
    }
    const inventory=mediaSets.collect(media);
    const local=localGroups.enabled()?mediaSets.collect({...media,items:media.items.filter(localGroups.visible)}):inventory;
    for(const set of local.sets){
      const {item}=set.best;
      set.key=set.kind+"/"+set.id;
      set.byTrack=set.rows.length>1 || !!item.series;
      if(set.rows.length===1){
        set.title=item.title;
        set.words=fold([item.title,item.collection,item.series?.title,mediaSets.label(item),item.detail].join(" "));
      }
      set.sync=set.rows.some(r=>r.point?.conflict)?"conflict":set.rows.some(r=>r.point?.dirty)?"pending":"";
      // Keep group matches tied to the playable track, not the whole album.
      for(const row of set.rows){
        const labels=fold(localGroups.names(row.item)).trim();
        if(!labels)continue;
        row.words+=" "+labels.replace(/\s+/g,"");
        if(!set.byTrack)set.words+=" "+labels;
      }
      summaries.push(set);
    }
    buildCard=(row,saved)=>{
      if(row.rows){
        const {item,point}=row.best;
        row.el=row.rows.length>1?mediaSets.cardFor(row,art,icon,pages.query):mediaCard(item,point);
        const picture=[row.best,...row.rows].find(r=>!r.item.unavailable && r.item.artBytes);
        if(picture)observeArt(row.el.querySelector(".mediaArt"),picture.item);
      }else{
        const comic=row.issues?series(row.issues[0].series.key):null;
        row.el=comic?comic.box:shelfBookCard(row.book,info.get(row.book.id));
        bookCard(row,info,comic?.states,row.sync==="conflict"?null:saved);
      }
      return row.el;
    };
    mediaSets.refresh(local.sets);
    offlinePlaylist.bind(data.account,media);
    const {used,totals,partial}=measure(data,inventory);
    $("disk").textContent=summaries.length+(localGroups.enabled()?" 项可见 · 本机共 ":" 项已下载 · ")+size(used)+
      (media.error?" · 影音存储读取失败":partial.length?" · 含未完成 "+size(totals.partial):"");
    $("manageSpace").disabled=false;
    $("libraryBar").hidden=!summaries.length && !localGroups.enabled();
    if(!summaries.length){category="all";$("localQuery").value="";}
    tasks.bind(media,bookJobs,queued);
    const single=summaries.length===1 && summaries[0].issues;
    const compact=!!single && !$("localQuery").value && !flag && category==="all";
    $("shelf").classList.toggle("oneComic",compact);
    const tools=$("shelf").querySelector(".shelfTools");
    const lists=$("savedRun"),layouts=$("localViews");
    // A lone comic needs the directory and reading controls first. Keep
    // active reading lists and task alerts ahead of it, including offline.
    if(compact){
      if(layouts.previousElementSibling!==$("disk"))$("disk").after(layouts);
      if(tools.previousElementSibling!==$("quickIssues"))$("quickIssues").after(tools);
    }else{
      if(layouts.previousElementSibling!==$("localOrder"))$("localOrder").after(layouts);
      if(tools.previousElementSibling!==$("entryHint"))$("entryHint").after(tools);
    }
    if(!runState.row && !lists.hidden){
      if(lists.previousElementSibling!==$("memberOpen"))$("memberOpen").after(lists);
    }else if(lists.nextElementSibling!==$("groupTask"))$("groupTask").before(lists);
    offlineSeries.nearby(compact ? single : null,positions,notes);
    filter(true);
  }
  function releaseSize(rows,inventory=snapshot){
    const selected=new Set(rows);
    const retained=new Set(inventory.filter(r=>!selected.has(r)).map(r=>r.jacket));
    let size=sum(rows);
    for(const art of new Set(rows.map(r=>r.jacket)))
      if(art && !retained.has(art) && !totals?.sharedJackets?.has(art))size+=art.blob?.size || 0;
    return size;
  }
  // Keep removals out of running downloads in other tabs, including the
  // interval before a response arrives. IndexedDB also rechecks each copy.
  const lockName=(account,scope)=>"download/"+sha256(JSON.stringify([account,scope]));
  function duringTransfer(account,scope,fn){
    if(!navigator.locks?.request)return fn();
    return navigator.locks.request(lockName(account,scope),{mode:"shared"},fn);
  }
  async function discardPartial(row,account){
    const {job,item}=row;
    const remove=async()=>{
      if(!sameLogin() || owner!==account || !$("spaceDialog").open)return false;
      if(item)return mediaStore.remove(item,true,true);
      const plan=await seriesQueue.current(account);
      if(plan?.items.slice(plan.index).some(i=>i.id===job.id) || !$("spaceDialog").open)return false;
      return discardJob(account,job.id,job.gen,job);
    };
    if(!navigator.locks?.request)return remove();
    const key=lockName(account,item?"media":"book/"+job.id);
    return navigator.locks.request(key,{ifAvailable:true},lock=>lock?remove():false);
  }
  let state="all",hiddenScope=false;
  // A copy can belong to several groups. Index its memberships once, but
  // count its bytes only once in the inventory and the removal selection.
  function spaceGroups(view,records,initial){
    const select=$("spaceScope"),buckets=new Map();
    function add(key,row){
      if(!buckets.has(key))buckets.set(key,{count:0,bytes:0});
      const b=buckets.get(key);
      b.count++;b.bytes+=row.bytes;
    }
    for(const r of records){
      const entry=view.entry(r.book || r.job || r.item);
      r.concealed=!!entry?.hidden;
      r.groups=(entry?.groups || []).filter(id=>view.labels.has(id));
      add(r.concealed?"hidden":"",r);
      if(r.concealed)continue;
      if(!r.groups.length)add("none",r);
      for(const id of r.groups)add(id,r);
    }
    function option(key,title){
      const {count,bytes}=buckets.get(key) || {count:0,bytes:0};
      return new Option(title+" · "+count+" 项 · "+size(bytes),String(key));
    }
    select.replaceChildren(option("","全部可见"));
    for(const [category,label] of [["folder","虚拟文件夹"],["tag","标签"]]){
      const section=document.createElement("optgroup");
      section.label=label;
      const groups=[...view.labels.values()].filter(g=>g.category===category && buckets.has(g.id));
      groups.sort((a,b)=>a.name.localeCompare(b.name,"zh-CN",{numeric:true}));
      for(const group of groups)section.append(option(group.id,group.name));
      if(section.childElementCount)select.append(section);
    }
    if(buckets.has("none") && select.options.length>1)select.add(option("none","未分组"));
    if(buckets.has("hidden"))select.add(option("hidden","隐藏区"));
    select.hidden=select.options.length<=1;
    if([...select.options].some(o=>o.value===initial))select.value=initial;
    select.onchange=()=>{
      if(state==="selected")state="all";
      // Never carry a hidden selection or query into ordinary browsing,
      // even via the cross-group "selected" tab.
      if(hiddenScope!==(select.value==="hidden")){
        hiddenScope=!hiddenScope;
        $("spaceQuery").value="";
        for(const r of snapshot)r.checked=false;
      }
      spaceFilter();
    };
    hiddenScope=select.value==="hidden";
  }
  function inScope(r,scope){
    if(scope==="hidden")return r.concealed;
    if(r.concealed)return false;
    if(scope==="none")return !r.groups.length;
    return !scope || r.groups.includes(Number(scope));
  }
  function checkSpaceView(data){
    const dialog=$("spaceDialog");
    if(!dialog.open || data!==undefined && data?.stamp===totals?.stamp)return true;
    $("budgetDialog").close();
    dialog.close();
    tell("本机分组已变化或无法读取，请重新打开空间管理。",true);
    return false;
  }
  const pageLength=40;
  let spacePage=0,results=[];
  function clearSpace(){
    snapshot=[];results=[];spacePage=0;totals=null;
    $("spaceSummary").replaceChildren();
    $("spaceTitle").textContent="空间管理";
    $("spaceDialog").classList.remove("issueSpace");
    $("spaceQuery").placeholder="搜索文件、分组或专辑";
    $("spaceQuery").value="";
    for(const id of ["spaceList","spacePage","spaceScope"])$(id).replaceChildren();
    $("spacePager").hidden=true;$("spaceScope").onchange=null;
  }
  function selectable(){
    // Select all matches, including off-page items. Retain resumable tasks
    // unless the user chose the incomplete filter or checked one explicitly.
    return results.filter(r=>!r.reason && (!r.partial || state==="partial" || state==="selected"));
  }
  function selection(){
    const selected=snapshot.filter(r=>r.checked);
    const hidden=selected.filter(r=>!r.matched).length;
    const incomplete=selected.filter(r=>r.partial).length;
    const shared=selected.filter(r=>!r.partial && r.groups.length>1).length;
    $("spaceSelected").textContent="已选 "+selected.length+" 项 · "+size(releaseSize(selected));
    $("spaceRemove").disabled=!selected.length || cleaning;
    const items=selectable();
    $("spaceToggle").disabled=cleaning || !items.length;
    const all=items.length && items.every(r=>r.checked);
    $("spaceToggle").textContent=items.length && results.length>pageLength?
      (all?"取消全选":"全选 "+items.length+" 项"):(all?"取消本组选择":"全选本组");
    const note=hidden?hidden+" 项在筛选范围外，点「已选」查看。":
      incomplete?"将放弃 "+incomplete+" 项未完成任务，保留已完成的旧版。":
      shared?shared+" 项属于多个分组。移除后各组都将失去本机副本。":
      hiddenScope?"这里只移除隐藏的本机下载，保留服务器原件和隐藏设置。":
      state==="protected"?"先同步、核对进度或暂停下载，再重新打开空间管理。":
      state==="partial"?"移除后将放弃未完成的任务，已下载的旧版会保留。":
      state==="all" && results.some(r=>r.partial)?"全选会跳过未完成任务，点「未完成」可单独清理。":
      results.length>pageLength?"全选包含所有页的匹配项。只移除本机下载。":
      "只移除本机下载，保留服务器原件。";
    $("spaceInfo").textContent=(totals?.error?"影音存储读取失败。":"")+note;
  }
  function spaceLine(r){
    const line=node("label"),input=node("input"),detail=node("span");
    input.type="checkbox";input.disabled=!!r.reason;input.checked=r.checked;
    input.onchange=()=>{
      r.checked=input.checked;
      if(state!=="selected")return selection();
      const at=Array.from($("spaceList").children).indexOf(line);
      spaceFilter(false);
      const remaining=$("spaceList").querySelectorAll("input");
      (remaining[Math.min(at,remaining.length-1)] || $("spaceState").querySelector('[aria-pressed="true"]')).focus();
    };
    const title=node("strong",r.title);
    if(r.partial)title.prepend(node("span","未完成","partialLabel"));
    const caption=node("small",r.caption);
    if(r.groups.length>1)caption.append(node("span"," · "+r.groups.length+" 个分组","spaceShared"));
    detail.append(title,caption);
    line.append(input,detail,node("span",size(r.bytes)));
    return line;
  }
  function displayPage(index,resetScroll=true){
    const list=$("spaceList"),last=Math.max(0,Math.ceil(results.length/pageLength)-1);
    spacePage=Math.max(0,Math.min(last,index));
    const start=spacePage*pageLength,top=list.scrollTop;
    list.replaceChildren(...results.slice(start,start+pageLength).map(spaceLine));
    list.scrollTop=resetScroll?0:top;
    $("spacePrev").disabled=!spacePage;
    $("spaceNext").disabled=spacePage===last;
    $("spacePage").value=String(spacePage);
  }
  function spaceFilter(resetScroll=true){
    const scope=$("spaceScope").value,type=$("spaceType").value,q=fold($("spaceQuery").value.trim());
    const test=totals?.batch?issueMatch(q):null;
    results=snapshot.filter(r=>{
      const matches=state==="all" || (state==="partial" && r.partial) ||
        (state==="protected" && r.reason) || (state==="selected" && r.checked);
      r.matched=!!matches && inScope(r,scope) && (type==="all" || r.kind===type) && (!q || (test?test(r.book,r.words):r.words.includes(q)));
      return r.matched;
    });
    const count=results.length,page=$("spacePage");
    $("spacePager").hidden=count<=pageLength;
    page.replaceChildren();
    if(count>pageLength)for(let start=0;start<count;start+=pageLength){
      const range=(start+1)+"–"+Math.min(count,start+pageLength)+" / "+count;
      page.add(new Option(range,String(start/pageLength)));
    }
    displayPage(resetScroll?0:spacePage,resetScroll);
    for(const b of $("spaceState").children)b.setAttribute("aria-pressed",String(state===b.dataset.state));
    $("spaceList").hidden=!count;
    const empty=$("spaceEmpty");
    empty.hidden=!!count;
    empty.textContent=count?"":!snapshot.length?"本机没有下载":
      !scope && snapshot.every(r=>r.concealed)?"本机下载都在隐藏区，可切换分组查看。":type!=="all" || q?"没有符合条件的文件":
      state==="selected"?"还没有选中文件":state==="partial"?"没有未完成的任务":"没有受保护的文件";
    selection();
  }
  async function showSpace(batch=null){
    const account=owner,origin=viewName;
    const valid=()=>account && account===owner && sameLogin() && viewName===origin;
    if(!valid() || !["media","shelf"].includes(origin))return;
    const data=await load(account);
    if(!valid())return;
    const {records:all,totals:summary}=measure(data,mediaSets.collect(data.media));
    const records=batch?all.filter(r=>r.book && batch.versions.has(r.book.id)):all;
    const [listening,reading]=await Promise.all([
      offlineMedia.protectedAudio(account,records.map(r=>r.item)),bookUse.reasons(account,data.books)
    ]);
    if(!valid())return;
    const counted=downloadBudget.used(data.books,data.jobs,data.media.items);
    const capacity=await downloadBudget.summary(account,counted,data.media.error);
    if(!valid())return;
    const groups=await localGroups.snapshot(account);
    if(!valid())return;
    if(groups===undefined)throw Error("无法读取本机分组，请重新打开空间管理。");
    const view=copyGroups.view(groups,batch?.scope);
    if(batch && (batch.scope!==localGroups.scope() || batch.stamp!==view.stamp ||
        records.length!==batch.versions.size || records.some(({book})=>!view.visible(book) ||
          issueVersion(book,data.info.get(book.id).pos)!==batch.versions.get(book.id)))){
      throw Error("分组、分话或阅读进度已变化，请刷新书房后重新筛选。");
    }
    // Covers shared with issues outside the selection will stay on disk.
    const sharedJackets=batch?new Set(all.filter(r=>r.jacket && !batch.versions.has(r.book.id)).map(r=>r.jacket)):null;
    totals={...summary,stamp:view.stamp,batch,sharedJackets};
    spaceGroups(view,records,localGroups.scope());
    const dialog=$("spaceDialog"),box=$("spaceSummary");
    state="all";$("spaceQuery").value="";
    dialog.classList.toggle("issueSpace",!!batch);
    $("spaceType").replaceChildren(new Option("全部类别","all"));
    if(batch){
      $("spaceTitle").textContent="移除本机分话";
      $("spaceQuery").placeholder="按话号、范围或名称查找";
      box.replaceChildren(node("strong",batch.title),
        node("span",(batch.filters?batch.filters+" · ":"")+"共 "+records.length+" 项 · "+size(releaseSize(records,records))+
          "。请勾选要移除的副本，受保护的分话无法勾选。"));
    }else spaceSummary(box,capacity);
    snapshot=[...records].sort((a,b)=>batch?a.book.series.order-b.book.series.order:b.bytes-a.bytes || compare(a,b)).map(record=>{
      const reason=[listening.get(record.item?.key),reading.get(record.book?.id),record.reason].filter(Boolean).join(" · ");
      const r={...record,reason};
      if(batch)r.title=r.book.series.label;
      const extra=[batch?(r.title?.includes(r.book.title)?r.book.series.copy:r.book.title):names[r.kind],r.detail || r.item?.series?.title || r.item?.collection,
        r.item && mediaSets.label(r.item),r.reason].filter(Boolean);
      const labels=r.groups.map(id=>view.labels.get(id).name);
      const words=fold([r.title,r.item?.series?.fileTitle,r.item?.detail,...extra,...labels].join(" "));
      return {...r,words,checked:false,caption:extra.join(" · ")};
    });
    spaceFilter();
    dialog.showModal();
  }
  function spaceSummary(box,capacity){
    box.replaceChildren(node("strong",size(totals.used)+($("spaceScope").hidden?" 下载内容":" 本机合计（含所有分组）")),
      node("span",(totals.partial?"含未完成下载 "+size(totals.partial):"当前账号")+" · "+capacity));
    const track=node("div",null,"usageTrack"),legend=node("div",null,"usageLegend");
    for(const [kind,label] of Object.entries(names)){
      if(!totals.byKind.has(kind))continue;
      const amount=totals.byKind.get(kind),bar=node("span"),stat=node("span",label+" "+size(amount));
      bar.dataset.kind=stat.dataset.kind=kind;
      bar.style.width=(100*amount/(totals.used || 1))+"%";
      track.append(bar);legend.append(stat);
      $("spaceType").add(new Option(label,kind));
    }
    box.append(track,legend);
  }
  let stopping=false;
  function stopCleaning(){
    if(!cleaning)return;
    stopping=true;
    $("closeSpace").disabled=true;
    $("spaceProgressText").textContent="正在停止，等待当前文件处理完毕…";
  }
  function cleanupUI(total){
    cleaning=!!total;
    stopping=false;
    $("spaceWork").hidden=!cleaning;
    $("closeSpace").textContent=cleaning?"停止移除":"关闭";
    $("closeSpace").disabled=false;
    $("spaceProgress").max=total || 1;
    $("spaceProgress").value=0;
    $("spaceProgressText").textContent=total?"正在核对 "+total+" 项下载…":"";
    if(cleaning)$("closeSpace").focus();
  }
  async function removeSelected(){
    const rows=snapshot.filter(r=>r.checked && !r.reason && r.concealed===hiddenScope);
    const account=owner,dialog=$("spaceDialog");
    if(!rows.length || cleaning || !account || !sameLogin() || totals?.account!==account)return;
    const unfinished=rows.filter(r=>r.partial).length;
    const hidden=rows.filter(r=>!r.matched).length;
    const shared=rows.filter(r=>!r.partial && r.groups.length>1).length;
    const batch=totals.batch;
    const verify=batch?(b,pos)=>issueVersion(b,pos)===batch.versions.get(b.id):null;
    const warning=(batch?"仅限《"+batch.title+"》所选分话。":"")+(hiddenScope?"所选下载位于隐藏区。":"")+
      (shared?shared+" 项属于多个分组，移除后所有分组都将失去这些本机副本。":"")+
      (hidden?"其中 "+hidden+" 项不在当前筛选范围内。":"")+
      (unfinished?"将放弃 "+unfinished+" 项未完成任务，已接收的分片无法恢复。已完成的旧版会保留。":"");
    if(!confirm("从这台设备移除所选 "+rows.length+" 项下载（"+size(releaseSize(rows))+"）？"+warning+"服务器原件会保留。"))return;
    const current=await localGroups.snapshot(account);
    if(!dialog.open || !sameLogin() || owner!==account || !checkSpaceView(current))return;
    cleanupUI(rows.length);
    const removed=[],inventory=snapshot;
    let done=0,changed=false,failed=false;
    const invalidate=e=>{if(e.key===copyGroups.notification)changed=true;};
    window.addEventListener("storage",invalidate);
    try{
      const listening=await offlineMedia.protectedAudio(account,inventory.map(r=>r.item));
      for(const r of rows){
        if(stopping || !dialog.open || !sameLogin() || owner!==account)break;
        if(changed){
          changed=false;
          const latest=await localGroups.snapshot(account);
          if(stopping || !sameLogin() || owner!==account || !dialog.open || !checkSpaceView(latest))break;
        }
        const held=(r.item && (offlineMedia.busy() || listening.has(r.item.key))) ||
          (r.book && transfers.has(r.book.id));
        if(!held){
          const ok=r.partial?await discardPartial(r,account):
            r.book?await eraseBook(r.book,false,verify):await mediaStore.remove(r.item,true);
          if(ok)removed.push(r);
        }
        done++;
        if(!stopping && dialog.open){
          $("spaceProgress").value=done;
          $("spaceProgressText").textContent="已处理 "+done+" / "+rows.length+" 项，已移除 "+removed.length+" 项";
        }
      }
    }catch{
      // Each file is committed separately. Do not retry a destructive
      // operation in the background or report unvisited files as protected.
      failed=true;
    }finally{
      window.removeEventListener("storage",invalidate);
      const freed=releaseSize(removed,inventory);
      cleanupUI(0);
      dialog.close();
      if(account===owner && sameLogin()){
        if(viewName==="media")await offlineMedia.render();else await renderShelf();
        if(account!==owner || !sameLogin())return;
        const skipped=done-removed.length,left=rows.length-done;
        tell("已移除 "+removed.length+" 项本机下载，合计 "+size(freed)+"。"+
          (skipped?"另有 "+skipped+" 项状态变化或正在使用，已保留。":"")+
          (failed?"本机存储操作失败，请重新打开空间管理核对。":left?"已停止。":"")+
          (left?"剩余 "+left+" 项未处理。":""),failed);
      }
    }
  }
  function init(){
    views.init();
    mediaSets.init();
    for(const b of document.querySelectorAll("#shelf [data-symbol]"))b.prepend(icon(b.dataset.symbol));
    $("localQuery").parentElement.prepend(icon("search"));
    for(const key of Object.keys(names)){
      const b=node("button",names[key]);b.dataset.type=key;
      b.onclick=()=>{category=key;filter();};
      $("localTypes").append(b);
    }
    for(const button of $("localFlags").children)button.onclick=()=>{
      flag=flag===button.dataset.flag?"":button.dataset.flag;
      if(flag){category="all";$("localQuery").value="";}
      filter();
    };
    $("localQuery").oninput=$("localOrder").onchange=()=>filter();
    $("shelfPage").onchange=()=>showPage(Number($("shelfPage").value));
    $("shelfNext").onclick=()=>showPage(pages.index+1);
    $("shelfPrev").onclick=()=>showPage(pages.index-1);
    $("shelfForward").onclick=()=>showPage(pages.index+1,true);
    $("shelfBack").onclick=()=>showPage(pages.index-1,true);
    $("shelfTop").onclick=pageTop;
    tasks.init();
    downloadBudget.init();
    $("mediaManageSpace").onclick=$("manageSpace").onclick=()=>run(showSpace);
    $("closeSpace").onclick=()=>cleaning?stopCleaning():$("spaceDialog").close();
    $("spaceDialog").oncancel=e=>{
      if(cleaning){e.preventDefault();stopCleaning();}
    };
    $("spaceDialog").onclose=()=>{
      if(!$("spaceDialog").open)clearSpace();
    };
    $("spacePrev").onclick=()=>displayPage(spacePage-1);
    $("spaceNext").onclick=()=>displayPage(spacePage+1);
    $("spacePage").onchange=()=>displayPage(Number($("spacePage").value));
    $("spaceType").onchange=$("spaceQuery").oninput=()=>spaceFilter();
    for(const b of $("spaceState").children)b.onclick=()=>{
      state=b.dataset.state;
      if(state==="selected"){
        $("spaceQuery").value="";$("spaceType").value="all";
        $("spaceScope").value=hiddenScope?"hidden":"";
      }
      spaceFilter();
    };
    $("spaceToggle").onclick=()=>{
      const items=selectable();
      const checked=!items.every(r=>r.checked);
      for(const r of items)r.checked=checked;
      spaceFilter(false);
    };
    $("spaceRemove").onclick=()=>run(removeSelected);
  }
  return {init,checkSpaceView,connect:views.connect,hasSeries:()=>summaries.some(row=>row.issues),changeScope,icon,observeArt,clearArt:()=>visibleArt.disconnect(),render,load,mediaSnapshot,mediaProgress:tasks.update,reset,failure,duringTransfer};
})();
