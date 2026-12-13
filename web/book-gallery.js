"use strict";

// One entry per visible work. Reading, shelf changes and downloads still address
// the underlying book IDs, including when the query matches just one issue.
const bookGallery=(()=>{
  const names=new Intl.Collator("zh-CN",{numeric:true,sensitivity:"base"});
  let kind="all",compact=localStorage.getItem("reader.libraryView")==="list";
  let releaseCover, pending;
  const pageOf=b=>(b.displayPage ?? b.page ?? 0)+1;
  const issueOf=w=>w.group ? {group:w.group,index:w.recent.index} : null;
  const format=b=>b.format==="comic-dir" ? "图片目录" : b.format==="cbz" ? "漫画包" :
    b.format==="network" ? "已缓存" : b.format.toUpperCase();
  const download=w=>"/offline/?"+(w.group ? "series=1&" : "")+"book="+encodeURIComponent(w.book.id);

  function close() {
    pending?.abort();
    pending=null;
    if ($("bookPanel").open) $("bookPanel").close();
    releaseCover?.();
    releaseCover=null;
    for (const id of ["bookOverview","bookDetails","bookPanelTitle"]) $(id).replaceChildren();
  }
  function reset() {
    close();
    shelfSelection.reset();
    kind="all";
    $("libraryOrder").value="title";
    $("libraryCount").textContent="";
    $("search").value="";
  }
  function visibility() {
    const hidden=collection!=="library" || $("books").hidden;
    $("libraryKinds").hidden=$("libraryView").hidden=hidden;
    const shelf=collection==="shelf";
    shelfSelection.controls(shelf,shelf ? library.some(b=>b.onShelf) : library.length>0);
  }
  function init() {
    shelfSelection.init();
    $("bookPanel").onclose=()=>{if (!$("bookPanel").open) close();};
    $("closeBookPanel").onclick=close;
    $("libraryOrder").onchange=drawBooks;
    $("bookDensity").onclick=()=>{
      compact=!compact;
      localStorage.setItem("reader.libraryView",compact ? "list" : "covers");
      drawBooks();
    };
    for (const tab of $("libraryKinds").children) tab.onclick=()=>{
      kind=tab.dataset.kind;
      drawBooks();
    };
  }

  async function batch(ids,command,returnHome=false) {
    const account=token;
    const unique=[...new Set(ids)];
    if (!unique.length) return;
    if (command==="remove" && !confirm("从我的书架移出这 "+unique.length+" 项？原件和阅读位置会保留。")) return;
    close();
    let applied=0,changed=0,responded=false;
    try {
      for (let i=0;i<unique.length && account===token;i+=500) {
        const result=await api("/library/browse/shelf","POST",{action:command,paths:[],bookIds:unique.slice(i,i+500)});
        responded=true;
        applied+=result.applied;
        changed+=result.changed;
      }
    } catch (error) {
      if (account!==token || !applied) {
        if (account===token) window.scrollTo(0,0);
        throw error;
      }
      throw Error("已处理 "+applied+" 项，后续请求失败，请核对书架后重试。"+error.message);
    } finally {
      if (account===token && (responded || !shelfSelection.active)) {
        if (returnHome) $("search").value="";
        await loadCollection(returnHome ? "shelf" : collection);
        if (returnHome || responded) window.scrollTo(0,0);
      }
    }
    if (account!==token) return;
    const missed=unique.length-applied;
    notice((command==="remove" ? "已从书架移出 " : "已加入书架 ")+changed+" 项"+
      (missed ? "，有 "+missed+" 项已不可用，请刷新后重试。" : "。"),!!missed);
  }

  function shelfButton(book) {
    return button(book.onShelf?"移出书架":"加入书架",async()=>{
      await api("/books/"+book.id+"/shelf","PUT",{on:!book.onShelf});
      await loadCollection();
    });
  }
  function bookTools(box,book) {
    box.append(shelfButton(book));
    if (book.metadata) box.append(button(user.admin ? "编辑资料" : "查看资料",()=>bookMetadata.open(book)));
    if (book.onShelf && book.shelf) box.append(personalShelf.control(book));
  }

  function progress(w) {
    const {book,group,recent}=w;
    if (book.page==null) return null;
    if (group) return comicSeries.location(group,recent.index).fraction;
    return book.imageY==null ? (book.shelf?.progress ?? (pageOf(book)-1)/book.pages) :
      (book.page+book.imageY/10000)/book.pages;
  }
  function position(w) {
    if (w.book.page==null) return "";
    if (w.group) return w.recent.label+" · 第 "+pageOf(w.book)+" 页";
    return "第 "+pageOf(w.book)+" / "+w.book.pages+" 页";
  }
  function meter(w) {
    const fraction=progress(w);
    const bar=element("progress","");
    bar.max=1;
    bar.value=fraction ?? 0;
    bar.setAttribute("aria-label",w.group?"全套位置":"全书进度");
    bar.hidden=fraction==null;
    return bar;
  }
  function caption(w) {
    if (w.group) {
      const count=w.group.chapters.filter(c=>c.number!==null).length;
      const subset=w.subset.filter(c=>c.number!==null).length;
      const limited=w.group.chapters.length!==w.subset.length;
      const label=collection==="shelf" && !$("search").value && !personalShelf.filtered() ? "在架 " : "匹配 ";
      return limited ? (subset ? label+subset+" / "+count+" 话" : "封面") : "漫画合集 · "+count+" 话";
    }
    const {book}=w;
    return [book.metadata?.author || (compactView() ? format(book) : book.pages+" 页"),book.shelf?.effective && readingMarkLabels[book.shelf.effective]]
      .filter(Boolean).join(" · ");
  }
  function compactView() {
    return collection==="shelf" ? $("shelfDensity").value==="compact" : compact;
  }
  function read(w) {
    close();
    return openBook(w.book,{issue:issueOf(w)});
  }
  function continuous(w) {
    close();
    return comicStrip.open(w.book,issueOf(w));
  }

  function tile(w,same) {
    const {title,book,group,recent,subset}=w;
    const card=element("article","","book volume"+(group?" seriesVolume":"")+(same?" shelfCurrent":""));
    const description=element("div","","volumeText");
    const heading=element("h2",title,"bookTitle");
    heading.title=title;
    const summary=caption(w);
    const info=element("p",summary,"meta");
    info.title=summary;
    description.append(heading,info);
    if (w.duplicate) description.append(element("small",group.folder,"volumePath"));
    const where=position(w);
    if (where) {
      const state=element("p",where,"volumePosition");
      state.title=where;
      description.append(state);
    }
    const actions=element("div","","volumeTools");
    const cover=element("div","","volumeArt");
    card.append(cover,description,actions);
    if (shelfSelection.active) {
      shelfSelection.card(w,cover,actions);
      return card;
    }
    const menu=button("",()=>details(w),"volumeMenu");
    menu.setAttribute("aria-label",title+"的更多操作");
    menu.title="详情与整理";
    menu.append(room.icon("dots"));
    const main=group ? comicSeries.picker(group,recent.index,subset) :
      button(book.page==null ? "阅读" : "继续阅读",()=>read(w),"primary");
    if (group) {
      main.title=main.textContent;
      main.replaceChildren(room.icon("grid"),element("span","选话"));
    }
    actions.append(main,menu);
    if (!same) {
      bookCovers.mount(cover,w.cover,title,main,!!group);
      cover.append(meter(w));
      const type=element("span",group ? "合集" : format(book),"volumeFormat");
      cover.append(type);
    } else {
      cover.append(room.icon("bookmark"));
      cover.title="最近阅读";
    }
    return card;
  }

  function draw(grid,works,last) {
    close();
    visibility();
    const shelf=collection==="shelf";
    const sort=shelf ? $("shelfSort").value : $("libraryOrder").value;
    for (const tab of $("libraryKinds").children) tab.setAttribute("aria-pressed",String(tab.dataset.kind===kind));
    if (!shelf) {
      grid.classList.toggle("compactShelf",compact);
      const label=compact ? "封面" : "列表";
      $("bookDensity").replaceChildren(room.icon(compact?"grid":"list"),element("span",label));
      $("bookDensity").setAttribute("aria-label","切换到"+label);
      if (kind!=="all") works=works.filter(w=>w.kind===kind);
    }
    const byTitle=(a,b)=>names.compare(a.title,b.title) || a.position-b.position;
    const author=w=>w.book.metadata?.author || "";
    const descending=shelf && $("shelfOrder").value==="desc";
    if (sort==="title") works.sort((a,b)=>descending ? byTitle(b,a) : byTitle(a,b));
    else if (shelf) works.sort((a,b)=>a.position-b.position);
    else if (sort==="author") works.sort((a,b)=>Number(!author(a))-Number(!author(b)) ||
      names.compare(author(a),author(b)) || byTitle(a,b));
    else works.sort((a,b)=>(b.book.shelf?.lastReadAt??0)-(a.book.shelf?.lastReadAt??0) || byTitle(a,b));
    $("libraryCount").textContent=$("shelfCount").textContent=works.length+" 部作品";
    shelfSelection.prepare();
    const counts=new Map();
    for (const work of works) counts.set(work.title,(counts.get(work.title)||0)+1);
    for (const work of works) {
      work.duplicate=work.group && counts.get(work.title)>1;
      const current=last && (work.group ? last.group===work.group : last.id===work.book.id);
      grid.append(tile(work,current));
    }
    if (shelfSelection.active) shelfSelection.update();
    if (!works.length && !shelf && kind!=="all") {
      const box=element("div","","empty");
      box.append(element("p","此分类中没有匹配的作品。"),
        button("查看全部分类",()=>{kind="all";drawBooks();}));
      grid.append(box);
    }
  }

  function issues(w,host) {
    const {group,recent}=w;
    const box=element("div","","volumeFilters");
    const query=element("input","");
    query.type="search";
    query.placeholder="话数或标题";
    query.setAttribute("aria-label","在分话中查找");
    const mode=element("select","");
    mode.setAttribute("aria-label","筛选分话");
    if (w.subset.length<group.chapters.length) mode.add(new Option("当前结果","subset"));
    for (const [name,key] of [["全部分话","all"],["未开始","new"],["有进度","started"],["已入架","shelf"],["未入架","outside"]])
      mode.add(new Option(name,key));
    const bar=element("div","","volumeBatch");
    const list=element("div","","volumeRows");
    box.append(query,mode);
    host.append(box,bar,list);
    function filter() {
      const word=query.value.trim().normalize("NFKC").toLocaleLowerCase();
      const number=word.match(/^第?\s*(\d+)\s*[话話回]?$/);
      const rows=(mode.value==="subset" ? w.subset : group.chapters).filter(c=>{
        if (word && !(number ? c.number===Number(number[1]) : c.label.toLocaleLowerCase().includes(word))) return false;
        if (mode.value==="shelf") return c.book.onShelf;
        if (mode.value==="outside") return !c.book.onShelf;
        if (mode.value==="new") return c.number!=null && c.book.page==null && c.book.shelf?.mark!=="finished";
        if (mode.value==="started") return c.number!=null && c.book.page!=null;
        return true;
      });
      const ids=on=>rows.filter(c=>c.book.onShelf===on).map(c=>c.book.id);
      const inside=ids(true),outside=ids(false);
      bar.replaceChildren(element("span",rows.length+" 项"));
      if (outside.length) bar.append(button("结果入架",()=>batch(outside,"add")));
      if (inside.length) bar.append(button("结果移出",()=>batch(inside,"remove")));
      list.replaceChildren();
      let rendered=0;
      function more() {
        list.querySelector(".loadVolumes")?.remove();
        const end=Math.min(rendered+40,rows.length);
        for (;rendered<end;rendered++) {
          const c=rows[rendered], b=c.book;
          const row=element("div","","volumeRow");
          const jump=button("",()=>read({...w,book:b,recent:c}),"volumeJump");
          const state=[b.onShelf ? "已入架" : "",b.page==null ? "" : "第 "+pageOf(b)+" 页",
            b.shelf?.effective && readingMarkLabels[b.shelf.effective]].filter(Boolean).join(" · ");
          jump.append(element("strong",c.label),element("small",state || b.pages+" 页"));
          if (c.index===recent.index && b.page!=null) jump.setAttribute("aria-current","true");
          const extra=element("details","","issueOptions");
          const toggle=element("summary","更多");
          toggle.setAttribute("aria-label",c.label+"的操作");
          extra.append(toggle);
          extra.ontoggle=()=>{
            if (!extra.open || extra.childElementCount>1) return;
            const controls=element("div","","actions");
            bookTools(controls,b);
            extra.append(controls);
          };
          row.append(jump,extra);
          list.append(row);
        }
        if (rendered<rows.length) list.append(button("显示更多分话",more,"loadVolumes"));
      }
      more();
      if (!rows.length) list.append(element("p","没有匹配的分话。","meta"));
    }
    query.oninput=filter;
    mode.onchange=filter;
    filter();
  }

  async function volumes(book,host) {
    const request=pending=new AbortController();
    const text=element("p","正在读取分卷目录…","meta");
    host.append(text);
    try {
      const detail=await api("/books/"+book.id,"GET",undefined,request.signal);
      if (pending!==request) return;
      const rows=detail.toc || [];
      if (rows.length<2) { text.remove(); return; }
      text.textContent="分卷目录 · "+rows.length+" 卷";
      const strip=element("input","");
      strip.type="checkbox";
      strip.checked=detail.imageY!=null;
      const label=element("label","");
      label.append(strip,"连续阅读");
      host.append(label);
      for (const [i,volume] of rows.entries()) {
        const jump=button("",()=>{
          const page=volume.page;
          close();
          return strip.checked ? comicStrip.open(book,null,null,{page,imageY:0}) : openBook(book,{page,offset:0});
        },"volumeJump");
        const end=rows[i+1]?.page ?? book.pages;
        if (detail.revision && detail.page>=volume.page && detail.page<end) jump.setAttribute("aria-current","true");
        jump.append(element("strong",volume.title),element("small","第 "+(volume.page+1)+" – "+end+" 页"));
        host.append(jump);
      }
    } catch(e) {
      if (pending===request) text.textContent="分卷目录读取失败。"+e.message;
    }
  }

  function details(w) {
    close();
    const {group,recent,title,cover,book}=w;
    const panel=$("bookPanel"), top=$("bookOverview"), host=$("bookDetails");
    $("bookPanelTitle").textContent=title;
    const text=element("div","","overviewText");
    top.append(text);
    const pos=position(w);
    if (group) {
      const {count,total,at}=comicSeries.location(group,recent.index);
      text.append(element("strong",count+" 话 · "+total+" 页"));
      if (pos) text.append(element("p",pos));
      if (at!=null) text.append(meter(w),element("small","全套第 "+(at+1)+" / "+total+" 页"));
      if (w.duplicate) text.append(element("small",group.folder));
    } else {
      text.append(element("strong",format(book)+" · "+book.pages+" 页"));
      const meta=bookMetadata.describe(book);
      if (meta) text.append(element("p",meta));
      if (pos) text.append(element("p",pos),meter(w));
    }
    const go=button(book.page==null?"开始阅读":"继续阅读",()=>read(w),"primary");
    releaseCover=bookCovers.mount(top,cover,title,go,!!group);
    const actions=element("div","","overviewActions");
    actions.append(go);
    if (group || comicFormat(book.format)) actions.append(button("连续阅读",()=>continuous(w)));
    const link=element("a","下载");
    link.href=download(w);
    actions.append(link);
    host.append(actions);
    if (group) {
      const controls=element("div","","actions");
      const choose=comicSeries.picker(group,recent.index,group.chapters,close);
      controls.append(choose);
      if (group.preview) controls.append(button("分话首图",()=>details({
        book:group.preview,cover:group.preview,title:title+" · 分话首图"
      })));
      if (comicSeries.outside(group).length) controls.append(button("整套入架",()=>comicSeries.addToShelf(group)));
      host.append(controls);
      issues(w,host);
    } else {
      const controls=element("div","","actions");
      bookTools(controls,book);
      host.append(controls);
      if (book.format==="comic-dir") volumes(book,host);
    }
    panel.showModal();
    panel.scrollTop=0;
  }

  return {draw,init,reset,close,visibility,batch,details,allKinds(){kind="all";}};
})();

// Selection belongs to this account and collection. Filters only change
// the visible IDs. A series may share a file with another series.
const shelfSelection=(()=>{
  const chosen=new Set(), tiles=new Map();
  const visible=new Set();
  let active=false, fromHome=false;
  function reset() {
    active=fromHome=false;
    chosen.clear();
    tiles.clear();
    visible.clear();
    $("pickBar").hidden=true;
    $("shelfCount").textContent="";
    $("pickSummary").textContent="";
    $("pickIssues").close();
    $("pickIssues").replaceChildren();
    $("collection").classList.remove("picking");
  }

  function begin(home=false) {
    active=true;
    fromHome=home;
    drawBooks();
    window.scrollTo(0,0);
    ($("pickAll").disabled ? $("pickCancel") : $("pickAll")).focus({preventScroll:true});
  }
  async function browse() {
    bookGallery.allKinds();
    $("search").value="";
    const account=token;
    await loadCollection("library");
    if (account===token) begin(true);
  }
  async function cancel() {
    if (fromHome) {
      $("search").value="";
      await loadCollection("shelf");
      window.scrollTo(0,0);
      return;
    }
    reset();
    drawBooks();
    $("pickStart").focus();
  }
  function change(ids,on) {
    for (const id of ids) {
      if (on) chosen.add(id);
      else chosen.delete(id);
    }
    update();
  }
  function update() {
    const count=ids=>ids.reduce((n,id)=>n+Number(chosen.has(id)),0);
    for (const [control,ids] of tiles) {
      const n=count(ids);
      control.setAttribute("aria-pressed",n===0?"false":n===ids.length?"true":"mixed");
      control.querySelector("span").textContent=ids.length>1 ? n+" / "+ids.length+" 项" :
        !ids.length ? "已在架" : n ? "已选" : "选择";
    }
    const current=count([...visible]);
    const hidden=chosen.size-current;
    $("pickAll").textContent=current && current===visible.size ? "取消全选" : "全选结果";
    $("pickAll").disabled=!visible.size;
    $("pickApply").disabled=!chosen.size;
    $("pickSummary").textContent="已选 "+chosen.size+" 项"+(hidden?"，含其他结果 "+hidden+" 项":"");
    $("pickClear").hidden=!chosen.size;
  }

  function init() {
    $("pickStart").onclick=()=>action(()=>begin());
    $("pickMore").onclick=()=>action(browse);
    $("pickCancel").onclick=()=>action(cancel);
    $("pickAll").onclick=()=>action(()=>change(visible,![...visible].every(id=>chosen.has(id))));
    $("pickClear").onclick=()=>action(()=>change(chosen,false));
    $("pickApply").onclick=()=>action(()=>bookGallery.batch(chosen,collection==="shelf"?"remove":"add",fromHome));
    document.addEventListener("keydown",event=>{
      if (active && !event.defaultPrevented && event.key==="Escape" && !event.isComposing &&
          !document.querySelector("dialog[open],.flyout[open]") && event.target.type!=="search") {
        event.preventDefault();
        action(cancel);
      }
    },true);
  }
  function controls(shelf,hasBooks) {
    const off=$("books").hidden || !hasBooks;
    $("pickRow").hidden=off || active || !shelf;
    $("pickBar").hidden=!active;
    $("pickStart").hidden=off || active;
    (shelf ? $("pickRow") : $("libraryView")).append($("pickStart"));
    $("pickStart").textContent=shelf?"批量移出":"选书入架";
    $("pickApply").textContent=shelf?"移出书架":"加入书架";
    $("collection").classList.toggle("picking",active);
    $("collectionTitle").textContent=active ? (shelf?"从书架移出":"选书入架") : (shelf?"我的书架":"全部书籍");
  }

  function card(w,cover,actions) {
    const add=collection==="library";
    const chapters=w.group ? w.subset.filter(c=>add ? !c.book.onShelf : c.book.onShelf) : null;
    const ids=chapters ? [...new Set(chapters.map(c=>c.book.id))] :
      (add && w.book.onShelf ? [] : [w.book.id]);
    const choose=button("",()=>change(ids,!ids.every(id=>chosen.has(id))),"pickTile");
    choose.disabled=!ids.length;
    choose.setAttribute("aria-label",w.title+(ids.length?"，选择 "+ids.length+" 项":"，已在架"));
    choose.append(room.icon("check"),element("span",""));
    tiles.set(choose,ids);
    for (const id of ids) visible.add(id);
    actions.append(choose);
    if (chapters?.length>1) {
      const pick=button("分话",()=>issues(w.title,chapters,w.recent),"pickSome");
      pick.setAttribute("aria-label","挑选《"+w.title+"》的分话");
      actions.append(pick);
    }
    // Expose a single keyboard stop for the cover and caption.
    bookCovers.mount(cover,w.cover,w.title,null,!!w.group);
  }

  // Changes stay local to the dialog until confirmation, including Escape.
  function issues(title,chapters,recent) {
    const dialog=$("pickIssues"), local=new Set(), size=48;
    const ids=new Set(chapters.map(c=>c.book.id));
    if (active) for (const id of ids) if (chosen.has(id)) local.add(id);
    const head=element("div","","bookPanelHead");
    const cancel=button("取消",()=>dialog.close(),"quiet");
    const heading=element("h2",title);
    heading.id="pickIssueTitle";
    head.append(heading,cancel);
    const find=element("input","");
    find.type="search";
    find.placeholder="输入话数或标题";
    find.setAttribute("aria-label","查找可选分话");
    const nav=element("div","","pickPages");
    const grid=element("div","","pickNumbers");
    const bar=element("div","","pickBottom");
    const total=element("span","");
    total.setAttribute("role","status");
    const submit=button(active?"确定":"加入书架",()=>{
      dialog.close();
      if (!active) return bookGallery.batch(local,"add");
      for (const id of ids) chosen.delete(id);
      change(local,true);
    },"primary");
    const clear=button("清空",()=>{local.clear();render();},"quiet");
    bar.append(total,clear,submit);
    const at=chapters.findIndex(c=>c.index>=recent.index);
    let page=Math.floor((at<0?chapters.length-1:at)/size);
    const back=button("上一组",()=>{page--;render();},"quiet");
    const next=button("下一组",()=>{page++;render();},"quiet");
    const range=element("span","");
    nav.append(back,range,next);
    function summary() {
      total.textContent="已选 "+local.size+" 项";
      submit.disabled=!active && !local.size;
      clear.disabled=!local.size;
    }
    function render() {
      const key=find.value.normalize("NFKC").toLowerCase().replace(/\s/g,"");
      const number=key.match(/^第?(\d+)[话話回]?$/);
      const list=chapters.filter(c=>number ? c.number===Number(number[1]) :
        c.label.normalize("NFKC").toLowerCase().replace(/\s/g,"").includes(key));
      nav.hidden=list.length<=size;
      range.textContent=(page+1)+" / "+Math.ceil(list.length/size);
      back.disabled=!page;
      next.disabled=(page+1)*size>=list.length;
      grid.replaceChildren();
      grid.scrollTop=0;
      if (!list.length) grid.append(element("p","没有匹配的分话。","empty"));
      for (const c of list.slice(page*size,(page+1)*size)) {
        const id=c.book.id;
        const pick=button(c.number==null?"封面":String(c.number),()=>{
          if (local.has(id)) local.delete(id);
          else local.add(id);
          for (const node of grid.querySelectorAll("button"))
            node.setAttribute("aria-pressed",String(local.has(node.dataset.book)));
          summary();
        });
        pick.title=c.label;
        pick.dataset.book=id;
        pick.setAttribute("aria-label",c.label);
        pick.setAttribute("aria-pressed",String(local.has(id)));
        if (c===recent && c.book.page!=null) pick.setAttribute("aria-current","step");
        grid.append(pick);
      }
      summary();
    }
    find.oninput=()=>{page=0;render();};
    dialog.replaceChildren(head,find,nav,grid,bar);
    render();
    dialog.showModal();
    dialog.scrollTop=0;
    grid.querySelector("[aria-current]")?.scrollIntoView({block:"nearest"});
  }
  return {init,reset,browse,issues,controls,card,update,
    prepare(){tiles.clear();visible.clear();},get active(){return active;}};
})();
