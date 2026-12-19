"use strict";

// Read only the signed-in owner's published downloads and their annotations.
// The viewer reads the actual page lazily and verifies it before any write.
function createLocalNotebook(){
  const batch=40;
  let copies=new Map();
  let filter=emptyNoteFilter(),rows=[],limit=batch,version=0,anchor=null;
  const visible=()=>viewName==="localNotebook" && !!owner && sameLogin();
  const restore=createLocalRestore(visible,()=>filter,()=>reload());
  const icon=downloadShelf.icon;
  const view=createNotebookView({
    element:node,icon,run,getScope:()=>filter,applyNoteScope:apply,
    button:(text,fn,cls)=>{
      const b=button(text,fn);
      if(cls)b.className=cls;
      return b;
    },
    keyOf:item=>item.key,locationOf:item=>item.position,visit,decorate
  });
  function decorate(head,item){
    if(item.status)head.append(node("span",item.status,"localState"));
  }
  function describe(book,raw,bookmark){
    const inside=includesPage(book.plan,raw.page);
    const reason=!inside?"此页未下载":raw.anchor==="changed"?"原文已变化":
      comicFormat(book.format) || book.imagePublication?"请在原版中查看":"";
    const status=raw.conflict?"同步冲突":raw.localOnly?(bookmark?"旧下载副本":"本机草稿"):raw.sending?"等待确认":
      raw.dirty || raw.change?"待同步":"";
    const kind=bookmark?"bookmark":raw.note?"note":"highlight";
    // Server IDs and local draft keys can change during acknowledgement.
    // A draft explicitly kept after conflict remains distinct from its peer.
    const key=JSON.stringify([book.id,bookmark?"bookmark":"note",raw.page,raw.offset,
      raw.endOffset,raw.localOnly?raw.key:""]);
    return {key,raw,kind,status,reason,book:book.id,gen:book.gen,title:book.title,
      quote:raw.quote,note:raw.note || "",tags:raw.tags || [],color:raw.color,
      anchor:reason?"unavailable":"matched",position:labelPos(raw,book),
      chapter:inside?chapterAt(book.toc,raw.page,raw.offset,book.imagePublication)?.title:null};
  }
  async function snapshot(account){
    const data=await copyGroups.read(account);
    const scope=copyGroups.view(data,filter.space),full=copyGroups.view(data);
    const [all,notes]=await transaction(["books","notes"],"readonly",s=>Promise.all([
      read(s.books.getAll(prefix(account))),read(s.notes.getAll(prefix(account)))
    ]));
    const groups=new Set();
    let hidden=false;
    for(const book of all){
      const entry=full.entry(book);
      if(entry?.hidden)hidden=true;
      else for(const id of entry?.groups || [])groups.add(id);
    }
    const books=all.filter(scope.visible);
    const byId=new Map(books.map(b=>[b.id,b]));
    const records=[];
    for(const note of notes){
      const book=byId.get(note.id);
      if(book && note.dirty!=="delete")records.push(describe(book,note,false));
    }
    for(const book of books){
      const review=book.reviewState;
      if(review?.body || review?.dirty){
        const status=review.conflict?"同步冲突":review.dirty?"待同步":"";
        records.push({kind:"review",key:"review/"+book.id,title:book.title,book:book.id,gen:book.gen,
          status,anchor:"matched",tags:[],quote:review.body || "已清空书评",note:"",
          position:review.conflict?"核对书评":"编辑书评",raw:{page:-1,offset:0}});
      }
      for(const mark of localBookmarks.rows(book)){
        if(mark.change!=="remove")records.push(describe(book,mark,true));
      }
    }
    const recent=id=>byId.get(id).openedAt || byId.get(id).downloaded || 0;
    records.sort((a,b)=>Number(!!b.status)-Number(!!a.status) || recent(b.book)-recent(a.book) ||
      a.book.localeCompare(b.book) || a.raw.page-b.raw.page || a.raw.offset-b.raw.offset);
    const names=books.map(({id,title,owner,gen,reviewState})=>({id,title,owner,gen,reviewState}));
    return {records,names,hidden,groups:[...full.labels.values()].filter(g=>groups.has(g.id))};
  }
  function matches(item,term){
    if(filter.book && item.book!==filter.book || filter.kind && item.kind!==filter.kind ||
        filter.tag && !item.tags.includes(filter.tag))return false;
    return !term || [item.title,item.quote,item.note,...item.tags].some(text=>foldNoteText(text || "").includes(term));
  }
  async function exportLocal(){
    const account=owner,scope=filter,ticket=version;
    const live=()=>visible() && account===owner && filter===scope && version===ticket;
    function checkCriteria(){
      if($("noteTerm").value.trim()!==scope.q || $("noteTag").value.trim()!==scope.tag ||
          $("noteBook").value!==scope.book || $("noteSpace").value!==scope.space)
        throw Error("请先点「查找」确认筛选范围。");
    }
    if(!live())return;
    checkCriteria();
    const data=await snapshot(account);
    if(!live())return;
    checkCriteria();
    const term=foldNoteText(scope.q),books=new Map(),items=[],bookmarks=[];
    const reviews=new Map(data.names.map(b=>[b.id,b.reviewState?.body]));
    let pending=0;
    // Project only portable fields. Local keys, owner, sync tokens and the
    // other side of a conflict must never become part of the archive.
    for(const row of data.records){
      if(!matches(row,term))continue;
      const {book,kind,raw,title,chapter}=row;
      if(kind==="review" && !reviews.get(book))continue;
      if(!books.has(book))books.set(book,{id:book,title,review:null});
      if(row.status)pending++;
      if(kind==="review"){
        books.get(book).review={body:reviews.get(book)};
        continue;
      }
      const anchor={book,kind,page:raw.page,offset:raw.offset,quote:raw.quote,chapter};
      if(kind==="bookmark")bookmarks.push(anchor);
      else items.push({...anchor,endOffset:raw.endOffset,color:row.color,note:row.note,tags:row.tags});
    }
    if(!books.size)throw Error("当前筛选下没有可导出的笔记。");
    const archive={format:"reader-rs.annotations",version:1,offsetUnit:"unicode-scalar",endExclusive:true,
      items,bookmarks,books:[...books.values()]};
    const where=scope.space==="hidden"?"隐藏区内":"";
    notebookExport.open(archive,live,where+"全部匹配记录的本机版本，跳过已清空和待删除的记录。"+
      (pending?"含 "+pending+" 条本地草稿或同步未完成的记录。":"")+"文件未加密，请妥善保存。");
  }
  async function edit(id){
    if(!visible() || !copies.has(id))throw Error("请选择本机已下载的书。");
    await copyReviews.open(copies.get(id),()=>reload());
  }
  function reviewTools(){
    const selected=copies.get(filter.book);
    const choose=$("reviewBook");
    $("reviewTools").hidden=filter.kind!=="review" || !copies.size || !!filter.book && !selected;
    choose.hidden=!!selected;
    choose.replaceChildren();
    if(!selected && !$("reviewTools").hidden){
      choose.replaceChildren(new Option("请选择书籍",""));
      for(const book of copies.values())choose.add(new Option(book.title,book.id));
    }
    $("writeReview").textContent=selected?.reviewState?.body?"编辑书评":"写书评";
    $("writeReview").disabled=!selected && !choose.value;
  }
  function draw({more=false,restore=null}={}){
    if(!more)reviewTools();
    const term=foldNoteText(filter.q),items=rows.filter(item=>matches(item,term));
    const list=$("personalNotes");
    if(!more)list.replaceChildren();
    const at=restore?items.findIndex(item=>item.key===restore.key):-1;
    if(at>=limit)limit=Math.ceil((at+1)/batch)*batch;
    let first;
    for(const item of items.slice(list.childElementCount,limit)){
      const row=view.entry(item);
      first??=row;
      list.append(row);
    }
    $("nextNotes").hidden=items.length<=limit;
    $("noteCount").textContent=items.length?(items.length>limit?"已显示 "+limit+" / ":"共 ")+items.length+" 条":"";
    if(!items.length && filter.kind==="review" && !filter.q && copies.size){
      const box=node("div","","emptyNotes");
      box.append(icon("note"),node("strong","还没有书评"),node("p",filter.book?"写下读完这本书的感想。":"选一本下载到本机的书，断网也能写书评。"));
      list.append(box);
    }else if(!items.length){
      const box=node("div","","emptyNotes");
      const scoped=Object.values(filter).some(Boolean);
      box.append(icon("bookmark"),node("strong",scoped?"没有符合条件的记录":"本机还没有阅读笔记"));
      if(scoped)box.append(button("查看全部笔记",()=>apply(emptyNoteFilter())));
      else box.append(node("p","下载书籍后，书签、高亮和批注会显示在这里。"));
      list.append(box);
    }
    if(more)first?.querySelector(".entryBook").focus();
    if(at>=0){
      const row=list.children[at],open=row.querySelector(".resultButton");
      (open.disabled?row.querySelector(".entryBook"):open).focus({preventScroll:true});
      window.scrollBy(0,row.getBoundingClientRect().top-Math.max(0,Math.min(restore.top,innerHeight/2)));
    }else if(restore)tell("记录已更新，请在当前结果中重新选择。");
  }
  async function apply(next){
    const changed=filter.space!==next.space;
    filter=next;
    if(next.kind==="bookmark" || next.kind==="review")filter.tag="";
    limit=batch;
    tell();
    view.fields(false);
    if(changed)await reload();
    else{view.scope();draw();}
    window.scrollTo(0,0);
  }
  async function reload(restore=null){
    if(!visible())return;
    const account=owner,ticket=++version;
    const data=await snapshot(account);
    if(!visible() || owner!==account || version!==ticket)return;
    rows=data.records;
    copies=new Map(data.names.map(b=>[b.id,b]));
    view.spaces(data.groups,data.hidden);
    const options=[new Option("全部书籍","")];
    for(const book of data.names){
      const option=new Option(book.title,book.id);
      option.dataset.title=book.title;
      options.push(option);
    }
    if(filter.book && !data.names.some(b=>b.id===filter.book))
      options.push(new Option("此书暂无记录",filter.book));
    $("noteBook").replaceChildren(...options);
    view.scope();
    draw({restore});
  }
  function reset(){
    restore.reset();
    notebookExport.clear();
    version++;
    rows=[];
    copies.clear();
    $("reviewTools").hidden=true;
    $("reviewBook").replaceChildren();
    anchor=null;
    limit=batch;
    filter=emptyNoteFilter();
    view.spaces();
    view.fields(false);
    $("noteTag").value=$("noteTerm").value="";
    for(const id of ["personalNotes","noteBook","noteCriteria","noteAccount","noteCount"])$(id).replaceChildren();
    $("nextNotes").hidden=true;
  }
  async function open(restore=null){
    if(!owner || !sameLogin())return;
    if(!restore){reset();filter.space=localGroups.scope();}
    current=activePage=selection=null;
    resetOfflinePdf();
    panel("localNotebook");
    $("noteAccount").textContent=$("account").textContent;
    $("localNoteTitle").focus({preventScroll:true});
    window.scrollTo(0,0);
    tell();
    await reload(restore);
  }
  async function visit(item,row){
    if(!visible() || !rows.includes(item))return;
    if(item.kind==="review")return edit(item.book);
    const account=owner;
    anchor={key:item.key,top:row.getBoundingClientRect().top};
    try{
      await openBook({id:item.book,owner:account,gen:item.gen},null,false,item);
    }catch(error){
      if(account===owner && sameLogin())await resume();
      throw error;
    }
  }
  async function resume(){
    const restore=anchor;
    anchor=null;
    await open(restore);
  }
  // Invoked in the position write transaction. Rechecking the excerpt alone
  // cannot detect a removal and a new mark at the same place in another tab.
  async function verify(item,book,notes){
    if(item.book!==book.id || item.gen!==book.gen || owner!==book.owner || !sameLogin())
      throw Error("本机下载已变化，请重新选择。");
    const raw=item.raw;
    const live=item.kind==="bookmark"
      ? localBookmarks.rows(book).find(m=>m.id===raw.id && m.token===raw.token &&
          m.page===raw.page && m.offset===raw.offset)
      : await read(notes.get([book.owner,book.id,raw.key]));
    if(!live || live.change==="remove" || live.dirty==="delete" || live.page!==raw.page ||
        live.offset!==raw.offset || live.endOffset!==raw.endOffset || live.quote!==raw.quote ||
        live.revision!==raw.revision || live.stamp!==raw.stamp || !sameLogin())
      throw Error("这条记录已变化，请重新选择。");
  }
  function back(){
    if(!visible() || !$("noteScope").offsetWidth || $("noteFields").hidden)return false;
    $("noteScope").click();
    $("noteScope").focus({preventScroll:true});
    return true;
  }
  for(const el of document.querySelectorAll("#localNotebook [data-symbol]"))el.prepend(icon(el.dataset.symbol));
  $("reviewBook").onchange=()=>{$("writeReview").disabled=!$("reviewBook").value;};
  $("writeReview").onclick=()=>run(()=>edit(filter.book || $("reviewBook").value));
  $("localNotes").onclick=()=>run(()=>open());
  $("notesBack").onclick=()=>run(async()=>{
    reset();
    tell();
    await shelf();
    $("localNotes").focus();
  });
  $("exportLocalNotes").onclick=()=>run(exportLocal);
  $("refreshNotebook").onclick=()=>run(async()=>{tell();await reload();});
  $("nextNotes").onclick=()=>run(()=>{limit+=batch;draw({more:true});});
  document.addEventListener("keydown",e=>{
    if(e.key==="Escape" && visible() && !busy && !document.querySelector("dialog[open]") &&
       !e.target.matches("input,select") && !back())$("notesBack").click();
  });
  async function synchronized(){
    if(!visible() || $("localRestore").open || $("noteExport").open || $("copyReview").open || $("noteFilter").contains(document.activeElement))return;
    if($("noteTerm").value.trim()!==filter.q || $("noteTag").value.trim()!==filter.tag)return;
    const selected=$("reviewBook").value;
    await reload();
    if(selected && copies.has(selected) && !filter.book){
      $("reviewBook").value=selected;
      $("writeReview").disabled=false;
    }
  }
  return {reset,verify,back,resume,synchronized,returning:()=>!!anchor};
}
