"use strict";
// A missing number or an alternative edition needs a deliberate choice
// in either reading direction. The directory always retains every file.
function issueBreak(chapters,index){
  const a=chapters[index],b=chapters[index+1];
  if(!a || !b)return "";
  const expected=a.number==null ? 1 : a.number+1;
  if(a.number!=null && (chapters[index-1]?.number===a.number || b.number===a.number))
    return "本话有多个版本，请手动选话";
  if(b.number!==expected)return "目录缺第 "+expected+" 话，请手动选话";
  if(chapters[index+2]?.number===b.number)return "第 "+b.number+" 话有多份，请手动选话";
  if(a.book.id===b.book.id)return "相邻话使用同一文件，请手动选话";
  return "";
}

const stripSource = {
  account:()=>token,
  fileSteps:book=>readingList.adjacent(book),
  filePicker:(button,book)=>readingList.attach(button,book),
  recovery:stripRecovery,
  deviceOwner:()=>user?.id,
  supports:book=>book.format==="pdf" || comicFormat(book.format),
  adjacent:(chapters,index,dir)=>!issueBreak(chapters,dir>0 ? index : index-1),
  tail:(chapters,index)=>issueBreak(chapters,index) || "已读到最后一页",
  position:(book,signal)=>api("/books/"+book.id,"GET",undefined,signal),
  pdf:doc=>openOnlinePdf(doc),
  async thumbnail(book,page,signal,account){
    const response=await fetch(root+"/books/"+book.id+"/comic/"+page+"/thumbnail",{
      signal,headers:{Authorization:"Bearer "+account},cache:"no-store"
    });
    if(!response.ok)throw Error("图页预览不可用");
    return response.blob();
  },
  async picture(book,page,signal,account){
    const response=await fetch(root+"/books/"+book.id+"/comic/"+page,{
      signal,headers:{Authorization:"Bearer "+account},cache:"no-store"
    });
    if (!response.ok) throw Error("图页不可用，请检查连接或重新扫描书库");
    return response.blob();
  },
  async save(at,detail,keepalive){
    const path="/books/"+at.book.id;
    const account=token;
    try{
      return await api(path+"/progress","PUT",{
        revision:detail.revision,page:at.page,offset:0,imageY:at.imageY
      },AbortSignal.timeout(10000),keepalive);
    }catch(error){
      if(error.status!==409 || token!==account)throw error;
      // A retry after a dropped response may already be at this exact spot.
      const check=await api(path,"GET",undefined,AbortSignal.timeout(8000)).catch(()=>null);
      if(check?.page===at.page && check.imageY===at.imageY)return {revision:check.revision};
      throw error;
    }
  },
  opened:(book,detail)=>detail.shelf && api("/books/"+book.id+"/opened","POST",{at:Date.now()}),
  start(s){
    $("stripBack").textContent=window.fileOrganizer?.returning("books") ? "← 返回我的文件" : s.fromSearch ? "← 返回搜索结果" : familySearch.fullShelf() ? "← 返回书架" : "← 返回书房";
    stopSpeech();closePdf();nowPlaying.inStrip(true);
  },
  close(){ nowPlaying.inStrip(false);issueBrowser.close(); },
  label:(control,label)=>control.replaceChildren(room.icon("grid"),element("span",label)),
  issues:options=>issueBrowser.show(options),
  async fromPage(){
    await reading.progressWrite;
    await comicStrip.open(reading.book,reading.issue,{...reading,imageY:null},comicTravel.start(reading,reading.page));
  },
  paged:(at,s)=>openBook(at.book,{
    issue:s.group ? {group:s.group,index:at.index} : null,page:at.page,
    fromSearch:s.fromSearch,paged:true,expectedRevision:s.details.get(at.book.id).revision
  }),
  async shelf(s){
    try{
      if(window.fileOrganizer?.returning("books"))await window.fileOrganizer.back();
      else await (s.fromSearch ? familySearch.back() : loadCollection());
    }
    catch(e){
      if(!s.saveError || token!==s.account)throw e;
      stripRecovery.show();
      panel("collection");
    }
  },
  error:text=>notice(text,true),
  run:fn=>action(fn)
};

const comicSeries = (() => {
  let groups = [], byId = new Map();
  const title = group => group.folder.split("/").at(-1);
  function reset() {
    issueBrowser.close();
    groups = [];
    byId = new Map();
    $("comicIssue").replaceChildren();
    $("comicIssue").onclick = null;
    $("comicIssueBar").hidden = true;
  }
  function directory(row,catalog) {
    const chapters=row.chapters.filter(c=>catalog.has(c.book)).map((c,index)=>({...c,index,book:catalog.get(c.book)}));
    if(!chapters.length)return null;
    const custom=chapters.find(c=>c.book.id===row.jacket?.book);
    const explicit=chapters.find(c=>c.number===null);
    return {folder:row.folder,chapters,preview:catalog.get(row.preview),summary:row.summary,
      jacket:row.jacket,art:custom ?? explicit ?? chapters[0],previewPdf:!!(custom || explicit)};
  }
  // A full directory is a separate snapshot. Never mutate the group's
  // indices under the visible shortcuts or carry it across a home reload.
  const pending=new WeakMap();
  async function expand(group){
    if(!group.summary)return group;
    if(pending.has(group))return pending.get(group);
    const session=token;
    const params=new URLSearchParams({view:"directory",only:group.chapters[0].book.id,revision:group.summary.revision});
    const request=api("/books?"+params).then(data=>{
      if(session!==token || !groups.includes(group))throw Error("首页已更新，请重新选择");
      unpackGallery(data);
      const row=data.series?.[0];
      const full=row && directory(row,new Map(data.books.map(b=>[b.id,b])));
      if(!full || full.summary || full.folder!==group.folder || full.chapters.length!==row.chapters.length ||
        group.chapters.some(c=>full.chapters[c.slot]?.book.id!==c.book.id))
        throw Error("漫画目录已变化，请刷新首页后重试");
      return full;
    }).finally(()=>pending.delete(group));
    pending.set(group,request);
    return request;
  }
  async function resolve(issue){
    if(!issue?.group.summary)return issue;
    const {group,index}=issue;
    return {group:await expand(group),index:group.chapters[index].slot};
  }
  function selection(group,subset,full){
    return subset.length===group.chapters.length ? full.chapters : full.chapters.filter(c=>c.book.onShelf);
  }
  async function expandWork(w){
    const full=await expand(w.group);
    const subset=selection(w.group,w.subset,full);
    return {...w,...groupWork(full,subset,w.position)};
  }
  function load(rows, books) {
    reset();
    const catalog = new Map(books.map(book => [book.id, book]));
    for (const row of rows) {
      const group=directory(row,catalog);
      if(!group)continue;
      const {chapters}=group;
      groups.push(group);
      for (const [index, chapter] of chapters.entries()) {
        const id = chapter.book.id;
        // A work can be known even when its exact chapter isn't. Never
        // infer a folder from bytes shared between different series.
        if(!byId.has(id))byId.set(id,{group,index});
        else if(byId.get(id)?.group===group)byId.set(id,{group,index:null});
        else byId.set(id,null);
      }
    }
  }
  function locate(hit){
    const group=groups.find(g=>g.folder===hit.folder);
    const index=group?.chapters.findIndex(c=>c.book.id===hit.id && c.label===hit.label);
    return index>=0 ? {group,index} : null;
  }
  function open(group, index, page, fromSearch=false) {
    const chapter = group.chapters[index];
    return openBook(chapter.book, {issue:{group, index}, page, fromSearch});
  }
  function context(book, target) {
    const match=target?.issue ?? byId.get(book.id);
    return match?.index!=null ? match : null;
  }
  function groupFor(book){
    return byId.get(book.id)?.group;
  }
  function outside(group) {
    return [...new Set(group.chapters.filter(c => !c.book.onShelf).map(c => c.book.id))];
  }
  async function addToShelf(group) {
    await bookGallery.batch(outside(await expand(group)),"add");
  }
  // Normal open follows the latest server position. The alternate action
  // offers just the other mode, never two buttons opening the same reader.
  function alternate(book,issue,beforeOpen=()=>{}) {
    if (!comicStrip.supports(book)) return null;
    const paged=book.imageY!=null;
    if (paged && !Number.isInteger(book.progressRevision)) return null;
    const control=button(paged?"切到单页":"切到连读",async()=>{
      beforeOpen();
      if (!paged) return comicStrip.open(book,await resolve(issue));
      return openBook(book,{issue,paged:true,expectedRevision:book.progressRevision});
    },"readingAlternate");
    control.prepend(room.icon("swap"));
    control.title=paged?"在当前页切换到单页阅读":"从当前页开始连续阅读";
    return control;
  }
  function choose(group,index,{focusNumber=false,subset=group.chapters,direct=true,number,focusIndex,initialFilter}={}){
    if(group.summary)return expand(group).then(full=>choose(full,group.chapters[index].slot,{
      focusNumber,subset:selection(group,subset,full),direct,number,focusIndex,initialFilter
    }));
    return issueBrowser.show({
      group,index,subset,direct,focusNumber,number,focusIndex,initialFilter,
      select:(i,mode)=>{
        const book=group.chapters[i].book,issue={group,index:i};
        if(mode==="strip")return comicStrip.open(book,issue);
        // Explicit single-page mode may clear a saved image offset. Never
        // apply the directory's choice over a newer device's position.
        if(mode==="page")return openBook(book,{issue,paged:true,expectedRevision:book.progressRevision});
        return open(group,i);
      }
    });
  }
  function picker(group,index,subset=group.chapters,beforeOpen=()=>{}) {
    const count = group.summary?.count ?? subset.filter(c=>c.number!==null).length;
    const label = subset.length === group.chapters.length ? "全部 "+count+" 话" : "选话";
    const trigger = button(label,() => {
      beforeOpen();
      return choose(group,index,{subset,direct:false});
    },"issuePicker");
    trigger.prepend(room.icon("grid"));
    trigger.setAttribute("aria-haspopup","dialog");
    return trigger;
  }
  function latest(subset){
    const start=subset.find(c=>c.number!==null) || subset[0];
    return subset.reduce((a,b)=>b.book.page!=null &&
      (a.book.page==null || (b.book.shelf?.lastReadAt??0)>(a.book.shelf?.lastReadAt??0)) ? b : a,start);
  }
  function groupWork(group,subset,position) {
    const recent=latest(subset);
    return {group,subset,recent,book:recent.book,cover:group.art.book,
      order:group.chapters.reduce((n,c)=>Math.max(n,c.book.libraryOrder||0),0),
      position,title:title(group),kind:"comic"};
  }
  function singleWork(book,preview,position) {
    return {book,title:preview ? book.title+" · 分话首图" : book.title,
      cover:book,position,order:book.libraryOrder||0,
      kind:comicFormat(book.format) ? "comic" : book.format==="pdf" ? "pdf" : "text"};
  }
  // A shared file can belong to two series on different pages. Only the
  // server knows which series, preview and filtered issue subset belong here.
  function volumeWorks(books,rows){
    const singles=new Map(books.map(book=>["book/"+book.id,book]));
    const folders=new Map(groups.map(group=>["series/"+group.folder,group]));
    return rows.map(({key,subset,duplicate,preview},position)=>{
      const group=folders.get(key);
      if(!group)return singleWork(singles.get(key),preview,position);
      const selected=subset ? subset.map(i=>group.chapters[i]) : group.chapters;
      return {...groupWork(group,selected,position),duplicate};
    });
  }
  // Shelf status and tag filters have already been applied. Match titles and
  // issue numbers only inside that selection, including for a folder search.
  function works(eligible,query) {
    const matches=new Map(eligible.map((book,i)=>[book.id,i]));
    const grouped=new Set(), previews=new Set(), result=[];
    const key=query.normalize("NFKC").replace(/\s+/g,"").toLocaleLowerCase();
    const number=key.match(/^第?0*(\d+)[话話回]?$/);
    const issueQuery=query.normalize("NFKC").toLocaleLowerCase()
      .match(/^(.+?)(?:\s*第|\s+)\s*0*(\d+)[话話回]?\s*$/);
    for (const group of groups) {
      const chapters=group.chapters;
      if (group.preview) previews.add(group.preview.id);
      const folder=group.folder.normalize("NFKC").replace(/\s+/g,"").toLocaleLowerCase();
      const whole=folder.includes(key);
      const subset=chapters.filter(c=>{
        if (!matches.has(c.book.id)) return false;
        grouped.add(c.book.id);
        if (whole) return true;
        if (number) return c.number===Number(number[1]);
        if (issueQuery && folder.includes(issueQuery[1].replace(/\s+/g,""))) return c.number===Number(issueQuery[2]);
        return bookMetadata.matches(c.book,query) ||
          c.label.normalize("NFKC").replace(/\s+/g,"").toLocaleLowerCase().includes(key);
      });
      if (!subset.length) continue;
      // Keep separately shelved and in-progress preview books directly accessible.
      if (group.preview && !group.preview.onShelf && group.preview.page==null)
        grouped.add(group.preview.id);
      result.push(groupWork(group,subset,subset.reduce((n,c)=>Math.min(n,matches.get(c.book.id)),Infinity)));
    }
    for (const book of eligible) {
      if (grouped.has(book.id) || !bookMetadata.matches(book,query)) continue;
      result.push(singleWork(book,previews.has(book.id),matches.get(book.id)));
    }
    return result;
  }

  // A different copy can hold the only saved position for an issue.
  // Keep the furthest known number when the reader goes back to fill gaps.
  function readingSummary(group,currentIndex) {
    if(group.summary)return group.summary;
    const finished=new Set(),started=new Set(),numbers=new Set();
    let furthest=null;
    for(const {index,number,book} of group.chapters){
      if(number==null)continue;
      const state=comicReadingState(book.shelf,book.page);
      if(state==="finished")finished.add(number);
      numbers.add(number);
      const current=currentIndex!=null && index===currentIndex;
      if(state!=="new" || current)started.add(number);
      if(book.page!=null || state==="finished" || current)
        furthest=Math.max(furthest ?? number,number);
    }
    const missed=new Set();
    if(furthest!=null){
      for(const number of numbers)if(number<furthest && !started.has(number))missed.add(number);
    }
    return {completed:finished.size,count:numbers.size,missed,furthest};
  }

  // Determine gaps from the entire work, then restrict the action to the
  // visible copies. A read copy outside a filter still counts as read.
  function missedWithin(summary,chapters) {
    const numbers=new Set();
    let first;
    for(const c of chapters){
      if(!summary.missed.has(c.number))continue;
      first??=c.index;
      numbers.add(c.number);
    }
    return {count:numbers.size,first};
  }

  // This is a position, not a count of pages read. A jump to episode 60
  // must never mark the preceding 59 episodes as completed.
  function location(group,index) {
    let total=0,before=0,count=0;
    for (const chapter of group.chapters) {
      if (chapter.number===null) continue;
      if (chapter.index<index) before+=chapter.book.pages;
      total+=chapter.book.pages;
      count++;
    }
    const {number,book}=group.chapters[index];
    if(group.summary){count=group.summary.count;total=group.summary.pages;before=group.chapters[index].before;}
    const at=number===null || book.page==null ? null : before+book.page;
    const fraction=at==null || !total ? 0 : (at+(book.imageY || 0)/10000)/total;
    return {count,total,at,fraction};
  }
  function show(state) {
    const issue = state.issue, picker = $("comicIssue");
    picker.removeAttribute("aria-label");
    const grouped=readingList.attach(picker,state.book);
    $("comicIssueBar").hidden = !issue && !grouped;
    if(grouped)return;
    picker.replaceChildren();
    if (!issue) return;
    $("readBook").textContent = title(issue.group)+" · "+issue.group.chapters[issue.index].label;
    picker.append(room.icon("grid"),element("span",issue.group.chapters[issue.index].label));
    picker.value=String(issue.index);
    picker.onclick=()=>action(()=>readerDirectory(state));
  }
  function readerDirectory(state,number){
    const issue=state.issue;
    return issueBrowser.show({
      ...issue, page:state.page,number,
      select:async i=>{
        if (i===issue.index) return;
        await state.progressWrite;
        if (state === reading) await open(issue.group,i,undefined,state.returnToSearch);
      }
    });
  }
  function position(state) {
    const issue=state.issue;
    comicTravel.moved(state,state.page);
    comicPage.position({
      book:state.book,page:state.page,first:0,last:state.book.pages-1,
      go:page=>action(()=>turn(page)),
      adjacent:readingList.adjacent(state.book) || issue && (step=>{
        const next=neighbor(state,step);
        if(!next || next.number==null || blocked(state,step))return;
        return {label:next.label,select:()=>action(async()=>{
          await state.progressWrite;
          if(state!==reading)return;
          await openBook(next.book,{issue:{group:issue.group,index:next.index},stayPaged:true,
            fromSearch:state.returnToSearch});
        })};
      })
    });
  }
  function neighbor(state, step) {
    const issue=state?.issue;
    return issue?.group.chapters[issue.index+step];
  }
  function blocked(state,step){
    const issue=state?.issue;
    return issue && issueBreak(issue.group.chapters,step>0 ? issue.index : issue.index-1);
  }
  function cross(state, step) {
    const next=neighbor(state,step);
    if(next && blocked(state,step)){
      const {group,index}=state.issue;
      const number=group.chapters[index].number;
      const wanted=number==null ? 1 : Math.max(0,number+step);
      const matches=group.chapters.filter(c=>c.number===wanted);
      return readerDirectory(state,matches.length===1 ? undefined : wanted);
    }
    if(next)return open(state.issue.group,state.issue.index+step,step>0 ? 0 : next.book.pages-1,state.returnToSearch);
  }
  return {reset,load,expand,expandWork,resolve,context,groupFor,locate,works,volumeWorks,latest,readingSummary,missedWithin,location,show,position,neighbor,blocked,cross,outside,addToShelf,choose,picker,alternate};
})();
