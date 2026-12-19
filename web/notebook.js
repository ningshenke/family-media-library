"use strict";

// The entry point chooses a scope. Reader Back restores the same query and
// loaded pages, even when a bookmark and a highlight share a numeric ID.
let noteView,noteRevision=null;
function noteParams(){
  const params=new URLSearchParams(noteFilter);
  if(noteRevision!==null)params.set("revision",noteRevision);
  return params;
}
let noteFilter=emptyNoteFilter(), selectedReview=null;
let noteOrigin="shelf", notePages=1, noteAnchor=null, nextNotes=null;
const noteKey=item=>(item.kind==="bookmark"?"b":"n")+item.id;

let noteTitles=null;
function clearNoteTitles(){
  titlePicker.reset();
  noteTitles=null;
  $("noteTitleOpen").hidden=true;
  $("noteTitleOpen").textContent="";
  $("noteBookLabel").hidden=false;
}
function pickNoteTitle(){
  const initial=noteTitles,revision=noteRevision,scope=noteFilter,account=user,session=token;
  if(!initial)return;
  titlePicker.open({
    title:"选择书籍",initial,active:scope.book,allowAll:true,
    valid:()=>user===account && token===session && scope===noteFilter &&
      noteTitles===initial && !$("noteLibrary").hidden,
    load:(pick,q,signal)=>api("/me/notebook/books?"+new URLSearchParams({
      space:scope.space,pick,q,revision
    }),"GET",undefined,signal),
    select:book=>action(()=>applyNoteScope({...scope,book:book?.id || "",
      q:$("noteTerm").value.trim(),tag:$("noteTag").value.trim()})),
    changed:()=>action(async()=>{
      await openNoteLibrary();
      notice("分组已变化，请重新选书。");
    })
  });
}
function resetNotebook(){
  clearNoteTitles();
  noteFilter=emptyNoteFilter();
  noteOrigin="shelf";
  noteRevision=null;
  noteView.spaces();
  noteAnchor=nextNotes=null;
  notePages=1;
  $("noteCriteria").replaceChildren();
  $("noteCount").textContent="";
  $("noteFiles").open=false;
  noteView.fields(false);
}
function renderNoteScope(){
  noteView.scope();
  if(noteTitles){
    $("noteTitleOpen").textContent=noteFilter.book?$("noteBook").selectedOptions[0]?.textContent || "原书暂不可用":
      "选择书籍 · 共 "+noteTitles.total+" 本";
  }
  highlightView(noteFilter.kind==="bookmark"?"bookmarkLibrary":"noteLibrary");
}
async function openNoteLibrary(scope){
  clearNoteTitles();
  const fresh=!!scope;
  if(fresh){
    if(document.body.dataset.panel!=="noteLibrary")noteOrigin=document.body.dataset.panel==="collection"?collection:"shelf";
    noteFilter={...emptyNoteFilter(),...scope};
    noteAnchor=null;
    notePages=1;
    noteView.fields(false);
  }
  const account=user,request=++libraryRequest;
  reading=null;
  panel("noteLibrary");
  const back=noteOrigin==="library"?"返回书库":"返回书架";
  $("notesBack").setAttribute("aria-label",back);
  $("notesBack").title=back;
  $("notebookTitle").focus({preventScroll:true});
  $("personalNotes").replaceChildren();
  $("noteBook").replaceChildren();
  $("noteCriteria").replaceChildren();
  $("noteCount").textContent="正在读取…";
  $("nextNotes").hidden=true;
  showReview(null);
  $("noteFilter").inert=true;
  $("noteFiles").inert=true;
  $("noteKind").inert=true;
  try{
    const data=await api("/me/notebook/books?"+new URLSearchParams({space:noteFilter.space,pick:0,book:noteFilter.book}));
    if(user!==account || request!==libraryRequest || $("noteLibrary").hidden)return;
    const books=Array.isArray(data)?data:data.selected?[...data.books,data.selected]:data.books;
    if(data.total>data.pageSize){
      noteTitles=data;
      $("noteBookLabel").hidden=true;
      $("noteTitleOpen").hidden=false;
    }
    if(Array.isArray(data) && noteFilter.space)throw Error("当前服务不支持分组，请更新家庭库。");
    noteRevision=data.revision ?? null;
    noteView.spaces(data.groups,data.hidden);
    const options=[new Option("全部书籍","")];
    for(const book of books){
      const option=new Option(book.title+(book.hasReview?" · 有书评":""),book.id);
      option.dataset.title=book.title;
      options.push(option);
    }
    $("noteBook").replaceChildren(...options);
    if(noteFilter.book && !books.some(b=>b.id===noteFilter.book)){
      // A removed or revoked book must not silently widen a search/export.
      $("noteBook").add(new Option("原书暂不可用",noteFilter.book));
    }
    renderNoteScope();
    $("noteFilter").inert=false;
    $("noteKind").inert=false;
  }catch(error){
    if(user===account && request===libraryRequest)failedNotes(()=>openNoteLibrary());
    throw error;
  }
  await refreshNotebook(!fresh);
}

function entryMenu(head,item,label){
  const menu=element("details","","flyout entryMenu");
  menu.ontoggle=()=>{
    if(menu.open)menu.toggleAttribute("data-above",menu.getBoundingClientRect().bottom>innerHeight-230);
  };
  const summary=element("summary","");
  summary.setAttribute("aria-label",label+"操作 · "+item.title);
  summary.append(room.icon("dots"));
  const actions=element("div","");
  if(item.kind!=="bookmark")actions.append(button("编辑笔记",()=>editNote(item)));
  actions.append(button("删除"+label,async()=>{
    if(!window.confirm(item.kind==="bookmark"?"删除这条书签？":"删除这条笔记和高亮？"))return;
    const path=item.kind==="bookmark"?"/me/bookmarks/"+item.id:"/me/annotations/"+item.id+"?revision="+item.revision;
    try{await api(path,"DELETE");}
    catch(error){
      if(error.status===404 || error.status===409)await refreshNotebook();
      throw error;
    }
    await refreshNotebook();
    notice(label+"已删除。");
  }));
  menu.append(summary,actions);
  head.append(menu);
}
async function visitEntry(item,row){
  const book=await visibleBook(item.book);
  if(!book)throw Error("原书暂不可用。");
  noteAnchor={key:row.dataset.key,top:row.getBoundingClientRect().top};
  try{await openBook(book,{...item,fromNotes:true});}
  catch(error){noteAnchor=null;throw error;}
}

function failedNotes(retry){
  $("noteCount").textContent="笔记暂时无法读取。";
  $("personalNotes").replaceChildren(button("重新读取",retry));
}
async function refreshNotebook(restore=false,more=false){
  const request=++libraryRequest,account=user,book=noteFilter.book;
  const current=()=>user===account && request===libraryRequest && !$("noteLibrary").hidden;
  const list=$("personalNotes");
  const anchor=restore && noteAnchor;
  const params=noteParams();
  const getBatch=cursor=>{
    if(cursor)params.set("before",cursor);
    return api("/me/notebook?"+params);
  };
  if(!more){
    $("noteFiles").inert=true;
    $("nextNotes").hidden=true;
    $("noteCount").textContent="正在读取…";
    if(!restore)list.replaceChildren();
    showReview(null);
  }
  try{
    const [batch,review]=await Promise.all([getBatch(more?nextNotes:null),
      !more && book && $("noteBook").selectedOptions[0]?.dataset.title!=null ? api("/books/"+book+"/review") : null]);
    if(!current())return;
    const items=batch.items;
    let cursor=batch.next, pages=more?notePages+1:1;
    while(restore && cursor && pages<notePages){
      const next=await getBatch(cursor);
      if(!current())return;
      items.push(...next.items);
      cursor=next.next;
      pages++;
    }
    if(!more){
      list.replaceChildren();
      showReview(review);
    }
    const seen=new Set(Array.from(list.children,row=>row.dataset.key));
    let first;
    for(const item of items){
      if(seen.has(noteKey(item)))continue;
      const row=noteView.entry(noteFilter.space==="hidden" && item.anchor==="matched" ?
        {...item,anchor:"unavailable",reason:"请在「我的文件」恢复后打开原书"}:item);
      list.append(row);
      first??=row;
    }
    notePages=pages;
    nextNotes=cursor;
    $("nextNotes").hidden=!cursor;
    $("noteFiles").inert=false;
    const count=list.childElementCount;
    $("noteCount").textContent=count?(cursor?"已显示 ":"共 ")+count+" 条":"";
    if(!count){
      const empty=element("div","","emptyNotes");
      const filtered=Object.values(noteFilter).some(Boolean);
      empty.append(room.icon("bookmark"),element("strong",filtered?"没有符合条件的记录":"还没有阅读笔记"));
      if(filtered)empty.append(button("查看全部笔记",()=>applyNoteScope(emptyNoteFilter())));
      else empty.append(element("p","阅读时选中文字添加高亮或批注，也可以在「工具」中添加书签。"));
      list.append(empty);
    }
    if(more)first?.querySelector(".entryBook").focus();
    if(anchor){
      const row=Array.from(list.children).find(node=>node.dataset.key===anchor.key);
      if(row){
        const open=row.querySelector(".resultButton");
        (open.disabled?row.querySelector(".entryBook"):open).focus({preventScroll:true});
        window.scrollBy(0,row.getBoundingClientRect().top-Math.max(0,Math.min(anchor.top,innerHeight/2)));
      }else notice("原记录已变动，已刷新当前筛选结果。");
      noteAnchor=null;
    }
  }catch(error){
    if(current() && error.status===409){
      clearNoteTitles();
      $("noteBook").replaceChildren();
      $("noteCriteria").replaceChildren();
      $("noteFiles").inert=true;
      $("noteFilter").inert=$("noteKind").inert=true;
      $("nextNotes").hidden=true;
      showReview(null);
      failedNotes(()=>openNoteLibrary());
    }else if(current() && !more)failedNotes(()=>refreshNotebook(restore));
    throw error;
  }
}
async function applyNoteScope(scope){
  const changed=noteFilter.space!==scope.space;
  noteFilter=scope;
  if(scope.kind==="bookmark")noteFilter.tag="";
  noteAnchor=null;
  notePages=1;
  // A note in the first result batch can belong to a title on any page.
  if(changed || scope.book && !Array.from($("noteBook").options).some(o=>o.value===scope.book))
    return openNoteLibrary(scope);
  renderNoteScope();
  noteView.fields(false);
  if(scrollY>0)window.scrollTo(0,0);
  await refreshNotebook();
}
function initNotebook(){
  $("noteTitleOpen").onclick=pickNoteTitle;
  noteView=createNotebookView({
    element,button,icon:room.icon,run:action,getScope:()=>noteFilter,applyNoteScope,keyOf:noteKey,
    locationOf:item=>positionLabel(item.page,item.offset,item.displayPage ?? item.page),
    visit:visitEntry,decorate:entryMenu
  });
  $("showNotes").onclick=()=>action(()=>openNoteLibrary({}));
  $("showBookmarks").onclick=()=>action(()=>openNoteLibrary({kind:"bookmark"}));
  $("notesBack").onclick=()=>action(()=>loadCollection(noteOrigin));
  $("nextNotes").onclick=()=>action(()=>refreshNotebook(false,true));
}
