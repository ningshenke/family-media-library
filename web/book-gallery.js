"use strict";

// One entry per visible work. Reading, shelf changes and downloads still address
// the underlying book IDs, including when the query matches just one issue.
const bookGallery=(()=>{
  const names=new Intl.Collator("zh-CN",{numeric:true,sensitivity:"base"});
  let compact=localStorage.getItem("reader.libraryView")==="list";
  let releaseCover, pending, preview=null, expanded=false;
  const pageOf=b=>(b.displayPage ?? b.page ?? 0)+1;
  const issueOf=w=>w.group ? {group:w.group,index:w.recent.index} : null;
  const format=b=>b.format==="comic-dir" ? "图片目录" : b.format==="cbz" ? "漫画包" :
    b.format.toUpperCase();
  const download=w=>w.group ? issueDownload(w.group,w.book.id) : "/offline/?book="+encodeURIComponent(w.book.id);

  // The server orders whole works before taking a page. A page may contain
  // several files per work, including a separate jacket or preview volume.
  let volume=null, transfer=null, debounce=null;
  function cancelPage(){
    clearTimeout(debounce);
    transfer?.abort();
    transfer=null;
    $("books").inert=false;
    $("pickBar").inert=false;
    $("books").removeAttribute("aria-busy");
    for(const id of ["volumesTop","volumesBottom"]) $(id).inert=false;
  }
  const personalPage=()=>!!volume?.personal;
  function state(personal=personalPage()){
    return {query:$("search").value.trim(),...(personal ? personalShelf.options() :
      {order:$("libraryOrder").value,...filters})};
  }
  function samePage(options){
    return volume && Object.keys(options).every(k=>options[k]===volume.options[k]);
  }
  async function request(full=false,page,signal,personal=false,picking=false){
    const options=state(personal);
    const params=new URLSearchParams({view:personal?"home":"library"});
    const revision=picking && shelfSelection.revision;
    if(revision && options.query.length>512)throw Error("查找关键词过长。");
    // Once a draft exists never mix its numeric slots with legacy book IDs.
    const paged=revision || (!full && !stripRecovery.hasPending() && options.query.length<=512);
    if(personal && !paged)return collectionData("shelf",{full:true,signal});
    if(paged){
      if(picking)params.set("picking","1");
      if(revision)params.set("revision",revision);
      const same=personal===personalPage() && samePage(options);
      params.set("volume",page ?? (same ? volume.page : 0));
      if(page==null && same && shelfSpot?.view===(personal?"shelf":"library") && shelfSpot.key)
        params.set("anchor",shelfSpot.key);
      for(const [key,value] of Object.entries(options))if(value)params.set(key,value);
      if(options.status==="reading")params.set("reading","1");
    }
    const data=await api("/books?"+params,"GET",undefined,signal);
    if(revision && data.volume?.pick?.revision!==revision)
      throw Error("服务器已变化，请取消批量操作后重新选择。");
    // Earlier servers ignore view=library and return the original array.
    if(Array.isArray(data))return {books:data,series:await api("/comic-series?gallery=1","GET",undefined,signal)};
    unpackGallery(data);
    if(data.volume){
      // A server predating advanced filters would otherwise silently ignore
      // author, membership and most reading states after returning from a book.
      if((picking && !data.volume.pick) || (!data.volume.filters && (options.author || options.member ||
          (options.status && options.status!=="reading"))))return request(true,0,signal,personal);
      data.volume.options=options;
    }
    return data;
  }
  function adopt(data){
    cancelPage();
    volume=data.volume || null;
    shelfPreview.reset(data);
    library=data.books;
    comicSeries.load(data.series,library);
  }
  async function loadForPick(){
    if(!volume && !shelfPreview.partial() && library.length<=batchSize)return;
    cancelPage();
    const account=token, before=library;
    const data=await request(false,undefined,undefined,collection==="shelf",true);
    if(account!==token || before!==library || $("collection").hidden)throw Error("书库已变化，请重试。");
    adopt(data);
  }
  async function complete(){
    if(!volume)return;
    const account=token, before=library;
    const data=await request(true,undefined,undefined,personalPage());
    if(account!==token || before!==library)throw Error("书库已变化，请重试。");
    adopt(data);
    if(!$("collection").hidden)drawBooks();
  }
  function refreshPage(next,delay=0){
    cancelPage();
    const active=transfer=new AbortController(),account=token;
    const pageTurn=next!=null;
    const previous=volume.options,personal=personalPage();
    const grid=$("books");
    grid.inert=true;
    $("pickBar").inert=true;
    grid.setAttribute("aria-busy","true");
    for(const id of ["volumesTop","volumesBottom"]) $(id).inert=true;
    notice();
    debounce=setTimeout(async()=>{
      try{
        const data=await request(false,next??0,active.signal,personal,shelfSelection.active);
        if(transfer!==active || account!==token || collection!==(personal?"shelf":"library") || $("collection").hidden)return;
        adopt(data);
        drawBooks();
        if(pageTurn){
          const top=$("volumesTop");
          if(!top.hidden){
            top.scrollIntoView({block:"start"});
            top.focus({preventScroll:true});
          }else window.scrollTo(0,0);
        }
      }catch(error){
        if(active.signal.aborted || transfer!==active || token!==account)return;
        cancelPage();
        // The list remains a usable snapshot on a failed turn. Never pair
        // stale rows with the newly requested filter, keyword or page number.
        $("search").value=previous.query;
        if(personal)personalShelf.restore(previous);
        else{
          $("libraryOrder").value=previous.order;
          const {kind,status,member,author}=previous;
          filters={kind,status,member,author};
        }
        if(error.status===409)shelfSelection.conflict();
        drawBooks();
        notice("书库加载失败，已保留原来的结果。"+error.message,true);
      }finally{
        if(transfer===active)cancelPage();
      }
    },delay);
  }
  function needsPage(){
    if(!volume || (personalPage() ? !familySearch.scoped() && !shelfSelection.active : collection!=="library"))return false;
    if(samePage(state())){
      if(transfer)cancelPage();
      return false;
    }
    refreshPage(null,state().query===volume.options.query?0:160);
    return true;
  }

  function close() {
    pending?.abort();
    pending=null;
    if ($("bookPanel").open) $("bookPanel").close();
    releaseCover?.();
    releaseCover=null;
    for (const id of ["bookOverview","bookDetails"]) $(id).replaceChildren();
  }
  function reset() {
    cancelPage();volume=null;disposeNames?.();
    close();
    shelfSelection.reset();
    expanded=false;
    anchor=shelfSpot=null;
    preview=null;
    batchIndex=0;batchScope="";
    for(const id of ["volumesTop","volumesBottom"]){$(id).hidden=true;$(id).replaceChildren();}
    $("shelfFoot").hidden=true;
    $("shelfPage").replaceChildren();
    $("shelfPage").removeAttribute("aria-label");
    $("expandShelf").replaceChildren();
    allKinds();
    $("bookFilters").close();
    $("appliedFilters").replaceChildren();
    clearDraft();
    $("refineBooks").classList.remove("refined");
    $("libraryOrder").value="title";
    $("libraryCount").textContent="";
    $("search").value="";
  }
  let endFilters;
  function clearDraft(){
    endFilters?.();
    endFilters=null;
    $("filterKeyword").replaceChildren();
    $("filterKeyword").title="";
    $("filterKeyword").removeAttribute("aria-label");
    $("filterKeyword").onclick=null;
    $("filterHint").textContent="";
    $("resetFilters").textContent="重置";
    $("libraryAuthor").replaceChildren();
    $("applyFilters").textContent="";
    $("applyFilters").onclick=$("resetFilters").onclick=$("libraryAuthor").onchange=null;
    $("filterChoices").replaceChildren();
  }
  function visibility() {
    const hidden=collection!=="library" || $("books").hidden;
    $("libraryCount").hidden=$("libraryKinds").hidden=$("libraryView").hidden=hidden;
    $("appliedFilters").hidden=$("books").hidden || !$("appliedFilters").childElementCount;
    $("collection").classList.toggle("galleryMode",!hidden);
    $("collection").classList.toggle("personal",collection==="shelf");
    familySearch.bookScope();
    const shelf=collection==="shelf";
    shelfSelection.controls(shelf,shelf ? library.some(b=>b.onShelf) : !!volume || library.length>0);
  }
  function init() {
    shelfSelection.init();
    initCoverMenu();
    new ResizeObserver(()=>layoutShelf()).observe($("books"));
    $("shelfPrevious").onclick=()=>turnShelf(-1);
    $("shelfNext").onclick=()=>turnShelf(1);
    room.swipe($("books"),turnShelf,()=>$("books").classList.contains("pagedShelf") &&
      !$("collection").hidden && !$("bookPanel").open && !busy);
    $("shelfOptions").querySelector("summary").addEventListener("click",e=>{
      const menu=$("shelfOptions");
      if(menu.open || (!personalPage() && !shelfPreview.partial()))return;
      e.preventDefault();
      action(async()=>{
        const account=token;
        let labels;
        try{
          labels=await api("/books?view=home&facets=1&facet=menu");
        }catch(error){
          // Leave sort, type and reading state usable. Both pickers can retry.
          if(error.status===401)throw error;
          labels={authors:[],series:[],tags:[],longAuthors:true,longGroups:true};
        }
        if(token!==account || collection!=="shelf" || $("collection").hidden)return;
        if(Array.isArray(labels.authors))personalShelf.labels(labels);
        else await shelfPreview.complete();
        menu.open=true;
      });
    });
    $("expandShelf").onclick=()=>{
      if(!expanded && preview && shelfPreview.total(preview.works)>batchSize){
        $("jumpShelf").click();
        return;
      }
      return action(toggleExpanded);
    };
    async function toggleExpanded(){
      if(!expanded)await shelfPreview.complete();
      if(!preview)return;
      expanded=!expanded;
      layoutShelf(true);
      if(!expanded){
        $("collectionTitle").scrollIntoView({block:"start"});
      }else{
        const grid=$("books");
        const target=grid.children[preview.start || preview.limit];
        target?.querySelector("button")?.focus({preventScroll:true});
        target?.scrollIntoView({block:"nearest"});
      }
    }
    $("bookPanel").onclose=()=>{if (!$("bookPanel").open) close();};
    $("closeBookPanel").onclick=close;
    $("refineBooks").onclick=()=>volume && !volume.filters ? action(async()=>{
      await complete();refine();
    }) : refine();
    $("bookFilters").onclose=()=>{if(!$("bookFilters").open)clearDraft();};
    $("libraryOrder").onchange=drawBooks;
    $("bookDensity").onclick=()=>{
      compact=!compact;
      localStorage.setItem("reader.libraryView",compact ? "list" : "covers");
      drawBooks();
    };
    for (const tab of $("libraryKinds").children) tab.onclick=()=>{
      const key=tab.dataset.kind;
      if(key==="all")allKinds();
      else if(key==="reading")filters.status=filters.status==="reading" ? "" : "reading";
      else filters.kind=filters.kind===key ? "" : key;
      drawBooks();
    };
  }

  // A long press on a cover or title must not activate the book on release.
  function initCoverMenu() {
    const grid=$("books");
    let press=null, held=null;
    const menuFor=target=>target.closest(".volume .jacket,.volume .volumeName")?.closest(".volume").querySelector(".volumeMenu");
    function cancel() {
      clearTimeout(press?.timer);
      press=null;
    }
    function show(menu) {
      cancel();
      if (!menu.isConnected || $("bookPanel").open) return;
      held=menu;
      menu.click();
    }
    grid.addEventListener("pointerdown",event=>{
      cancel();
      held=null;
      const menu=menuFor(event.target);
      if (!menu || !event.isPrimary || event.pointerType!=="touch") return;
      press={x:event.clientX,y:event.clientY,timer:setTimeout(()=>show(menu),520)};
    });
    grid.addEventListener("pointermove",event=>{
      if (press && Math.hypot(event.clientX-press.x,event.clientY-press.y)>9) cancel();
    });
    for (const type of ["pointerup","pointercancel","lostpointercapture"]) grid.addEventListener(type,cancel);
    grid.addEventListener("contextmenu",event=>{
      const menu=menuFor(event.target);
      if (!menu) return;
      event.preventDefault();
      if (menu!==held) show(menu);
    });
    grid.addEventListener("click",event=>{
      if (!held || event.detail===0 || held!==menuFor(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      held=null;
    },true);
  }

  async function batch(ids,command,returnHome=false,draft=null) {
    const account=token;
    const unique=[...new Set(ids)];
    if (!unique.length) return;
    if (command==="remove" && !confirm("从我的书架移出这 "+unique.length+" 项？原件和阅读位置会保留。")) return;
    close();
    let applied=0,changed=0,responded=false;
    try {
      if(draft){
        const result=await api("/library/browse/commit","POST",draft);
        responded=true;
        applied=result.applied;
        changed=result.changed;
      }else for (let i=0;i<unique.length && account===token;i+=500) {
        const result=await api("/library/browse/shelf","POST",{action:command,paths:[],bookIds:unique.slice(i,i+500)});
        responded=true;
        applied+=result.applied;
        changed+=result.changed;
      }
    } catch (error) {
      if (draft && account===token && error.status===409)shelfSelection.conflict();
      if (account!==token || !applied) {
        if (account===token) window.scrollTo(0,0);
        throw error;
      }
      throw Error("已处理 "+applied+" 项，后续请求失败，请核对书架后重试。"+error.message);
    } finally {
      if (account===token && (responded || !shelfSelection.active)) {
        if (returnHome) $("search").value="";
        if(returnHome)await shelfSelection.returnFromPicker();
        else if(draft && collection==="shelf" && !familySearch.scoped() && !$("search").value)
          await loadCollection("shelf",{returning:true});
        else await loadCollection();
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
  function percentage(w) {
    const p=progress(w);
    if(p==null || w.group && w.recent.number==null)return "";
    return personalShelf.percent(p);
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
  function caption(w,series) {
    if (w.group) {
      const {count}=series;
      const limited=w.group.chapters.length!==w.subset.length;
      const subset=limited ? (w.group.summary?.onShelf ?? new Set(w.subset.filter(c=>c.number!=null).map(c=>c.number)).size) : count;
      const label=collection==="shelf" && !$("search").value && !personalShelf.filtered() ? "在架 " :
        collection==="library" && filters.status==="reading" && !$("search").value ? "在读 " : "匹配 ";
      return limited ? (subset ? label+subset+" / "+count+" 话" : "封面") : "漫画合集 · "+count+" 话";
    }
    const {book}=w;
    return [book.metadata?.author || (compactView() ? format(book) : book.pages+" 页"),book.shelf?.effective && readingMarkLabels[book.shelf.effective]]
      .filter(Boolean).join(" · ");
  }
  function compactView() {
    return collection==="shelf" ? $("shelfDensity").value==="compact" : compact;
  }
  async function read(w) {
    close();
    const spot=previewPosition(w);
    if(spot)shelfSpot=spot;
    try{
      return await openBook(w.book,{issue:issueOf(w)});
    }finally{
      if(spot && shelfSpot===spot && !$("collection").hidden)shelfSpot=null;
    }
  }

  // Keep the work's main picker and its download options. This index is for
  // directly opening or selecting a visible issue, never a filtered-out one.
  function issueIndex(w) {
    const section=element("section","","quickIssues");
    section.setAttribute("aria-label","分话目录");
    const header=element("div","","quickHeading");
    const choosing=shelfSelection.active;
    const chapters=w.subset.filter(c=>c.number!=null);
    const jacket=w.subset.find(c=>c.number==null);
    const group=element("select","");
    group.setAttribute("aria-label","分话范围");
    const current=chapters.indexOf(w.recent);
    const groups=comicIssueRanges(chapters);
    const page=Math.max(0,groups.findIndex(g=>g.entries.includes(w.recent)));
    const grid=element("div","","quickGrid");
    const ranges=element("div","","quickRanges");
    ranges.setAttribute("role","group");
    ranges.setAttribute("aria-label","分话范围");
    if (!choosing) section.classList.add("browsingIssues");
    function entry(c) {
      const b=c.book;
      const pick=button("",()=>choosing ? shelfSelection.toggle(b.id) : read({...w,book:b,recent:c}));
      const here=c===w.recent && b.page!=null;
      pick.setAttribute("aria-label",c.label);
      pick.title=c.label;
      pick.append(element("span",c.number==null?"封面":String(c.number)));
      if (here) pick.setAttribute("aria-current","step");
      else if (b.page!=null) pick.classList.add("visitedIssue");
      if (choosing) {
        if (b.onShelf) pick.disabled=true;
        else pick.dataset.choose=b.id;
      }
      if (b.onShelf || b.page!=null) {
        const hint=choosing && b.onShelf ? "已在架" : here ? "上次" : b.page!=null ? "读过" : "在架";
        pick.append(element("small",hint));
        pick.setAttribute("aria-label",c.label+"，"+hint);
      }
      return pick;
    }
    function render() {
      for (const item of ranges.children)
        item.setAttribute("aria-pressed",String(item.dataset.range===String(group.selectedIndex)));
      grid.replaceChildren(...(groups[group.selectedIndex]?.entries ?? []).map(entry));
      if (choosing) shelfSelection.markIssues(section);
    }
    for(const {label} of groups)group.add(new Option(label+" 话"));
    group.selectedIndex=page;
    // Keep the native selector for distant jumps in very long series and
    // for batch selection. Smaller catalogs fit in one or two rows.
    const pages=group.length;
    const shortcuts=!choosing && pages>1 && pages<=8 && groups.every(g=>g.label.length<=7);
    ranges.style.setProperty("--range-columns",pages>4 ? Math.ceil(pages/2) : pages);
    group.hidden=pages<=1 || shortcuts;
    group.onchange=render;
    if (shortcuts) {
      for (let i=0;i<pages;i++) {
        const label=groups[i].label;
        const go=button(label,()=>{
          group.selectedIndex=i;
          render();
        });
        go.dataset.range=i;
        go.setAttribute("aria-label",group.options[i].text);
        ranges.append(go);
      }
    }
    header.append(element("h2",choosing?"点选分话":"分话目录"));
    if (jacket) header.append(entry(jacket));
    if (current>=0 && w.recent.book.page!=null && pages>1) {
      header.append(button(shortcuts?"定位上次":"上次",()=>{
        group.selectedIndex=page;
        render();
        grid.querySelector("[aria-current]")?.focus();
      },"quiet"));
    }
    header.append(group);
    section.append(header);
    if (shortcuts) section.append(ranges);
    section.append(grid);
    render();
    return section;
  }

  function gapButton(w,summary){
    const {count,first}=w.group.summary ? (w.subset.length===w.group.chapters.length ? summary.gaps : summary.shelfGaps) :
      comicSeries.missedWithin(summary,w.subset);
    if(!count)return null;
    const label="漏读 "+count+" 话";
    const gaps=button(label,()=>comicSeries.choose(w.group,w.recent.index,{
      subset:w.subset,direct:false,initialFilter:"missed",focusIndex:first
    }),"missedIssues");
    gaps.append(room.icon("right"));
    gaps.title="查看第 "+summary.furthest+" 话前"+(w.subset.length===w.group.chapters.length?"":"当前范围内")+"尚未读过的分话";
    gaps.setAttribute("aria-label",w.title+"，"+label);
    gaps.setAttribute("aria-haspopup","dialog");
    return gaps;
  }

  function placeMark(cover,book){
    const status=book.shelf?.effective;
    if(status==="finished" || status==="want" || (status==="reading" && book.page==null))
      cover.append(element("span",readingMarkLabels[status],"bookMark "+status));
  }
  // The shared collection and full personal shelf use the same saved
  // position. A personal reading mark can change independently of that page.
  function bookCard(w,card,cover,heading,info,actions,readButton,menu){
    const {book,title}=w;
    const where=position(w);
    const percent=percentage(w);
    card.classList.add("galleryTile","bookFace");
    heading.replaceChildren(button(title,()=>read(w),"volumeName"));
    placeMark(cover,book);
    info.textContent=book.metadata?.author || format(book);
    info.title=info.textContent;
    // Keep the title and author separate from the menu so that each can
    // use the entire column. The bottom row always has one read target.
    actions.className="bookFootline";
    const place=where ? pageOf(book) : book.pages;
    const label=where ? where+"，"+percent : "共 "+place+" 页";
    readButton.setAttribute("aria-label",(where?"继续阅读":"开始阅读")+"《"+title+"》，"+label);
    readButton.className=where?"volumeResume bookPlace":"startVolume bookPlace";
    readButton.title=label;
    const page=element("span","","placePage");
    page.append(where?"第":"共",element("span",place),"页");
    readButton.replaceChildren(page);
    if(where && percent && percent!=="0%"){
      readButton.append(element("span",percent,"volumeStat"));
      readButton.classList.toggle("longPlace",String(place).length+percent.length>=6);
    }
    actions.replaceChildren(readButton,menu);
    card.querySelector(".volumePosition")?.remove();
  }

  function tile(w,same,solo,singleBook=false) {
    const {title,book,group,recent,subset}=w;
    const row=same || singleBook;
    const card=element("article","","book volume"+(group?" seriesVolume":"")+(row?" shelfCurrent":""));
    const browsing=familySearch.fullShelf() || collection==="library";
    if(browsing || compactView())card.workKey=group ? "series/"+group.folder : "book/"+book.id;
    const description=element("div","","volumeText");
    const heading=element("h2",title,"bookTitle");
    heading.title=title;
    const series=group && comicSeries.readingSummary(group);
    const summary=caption(w,series);
    const info=element("p",summary,"meta");
    info.title=summary;
    description.append(heading,info);
    if (w.duplicate) description.append(element("small",group.folder,"volumePath"));
    const where=position(w);
    if (where) {
      const percent=percentage(w);
      const state=element("p",where+(compactView() && percent && !solo ? " · "+percent : ""),"volumePosition");
      state.title=where;
      description.append(state);
    }
    const actions=element("div","","volumeTools");
    const cover=element("div","","volumeArt");
    card.append(cover,description,actions);
    if (solo) card.classList.add("soloSeries");
    if (shelfSelection.active) {
      shelfSelection.card(w,cover,actions);
      return card;
    }
    const inline=solo || row || compactView();
    const gaps=group && (browsing || inline) && gapButton(w,series);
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
    if(compactView() && !singleBook){
      const name=element("button",title,"volumeName");
      name.onclick=()=>main.click();
      if(group)name.setAttribute("aria-haspopup","dialog");
      heading.replaceChildren(name);
    }
    if(gaps && inline)description.append(gaps);
    if (solo) {
      const resume=button(book.page==null?"开始阅读":"继续阅读",()=>read(w),"primary");
      actions.prepend(resume);
      if (book.page!=null) {
        const p=progress(w);
        if (p!=null) {
          const summary=element("div","","seriesProgress");
          summary.append(meter(w),element("span",percentage(w)));
          description.append(summary);
        }
      }
    } else if(!compactView() && !row && browsing && !group){
      bookCard(w,card,cover,heading,info,actions,main,menu);
    } else if (!compactView() && !row) {
      const personal=collection==="shelf" && !group;
      const name=personal ? button(title,()=>read(w)) : main;
      name.classList.add("volumeName");
      name.textContent=title;
      heading.replaceChildren(name);
      if(personal)description.append(actions);
      else{
        actions.prepend(heading);
        description.prepend(actions);
      }
      card.classList.add("galleryTile");
      if(personal){
        // Keep an explicit read action for a single book, including an
        // unread title. Its cover and title open the same saved position.
        main.classList.add("volumeResume");
        main.title=where || title;
        const percent=percentage(w);
        const place=where ? percent : book.pages+" 页";
        main.setAttribute("aria-label",main.textContent+"《"+title+"》，"+place);
        const stat=element("span",place,"volumeStat");
        stat.title=where || place;
        if(preview){
          const status=book.shelf?.effective;
          if(where)placeMark(cover,book);
          const label=where ? "续读" : readingMarkLabels[status] || "未读";
          const progressLabel=where && percent==="0%" ? "第 "+pageOf(book)+" 页" : place;
          const location=where && progressLabel===percent ? where+"，"+percent : progressLabel;
          main.setAttribute("aria-label",main.textContent+"《"+title+"》，"+location);
          main.replaceChildren(element("span",label,"readStatus"));
          stat.textContent=progressLabel;
          main.classList.toggle("unstarted",!where);
        }
        main.append(stat,room.icon("right"));
        if(where)description.querySelector(".volumePosition").remove();
        if(!book.metadata?.author){
          info.textContent=readingMarkLabels[book.shelf?.effective] || "";
          info.hidden=!!preview || !info.textContent || book.shelf?.effective==="reading" && !!where;
        }
      }else if (where) {
        const label=recent.number!=null ? "第 "+recent.number+" 话" : "封面";
        const resume=button("",()=>read(w),"volumeResume readAt");
        const percent=percentage(w);
        resume.append(element("span",label),element("span",percent,"readPercent"),room.icon("right"));
        resume.title="续读 · "+where+(percent ? " · "+percent : "");
        resume.setAttribute("aria-label",title+"，"+resume.title);
        description.querySelector(".volumePosition").replaceWith(resume);
        if(subset.length===group.chapters.length)info.hidden=true;
      }
      if (group && !info.hidden && subset.length===group.chapters.length)
        info.textContent="共 "+series.count+" 话";
      if(browsing && group){
        const byline=element("div","","volumeByline");
        info.before(byline);
        byline.append(info,menu);
        if(gaps){
          byline.prepend(gaps);
        }else if(subset.length===group.chapters.length){
          const {completed,count}=series;
          info.textContent=completed===count ? "整套已读" : completed ? "读完 "+completed+" 话" : where ? "在读" : "漫画合集";
          info.title="读完 "+completed+" / "+count+" 话";
        }else{
          const {count}=series;
          if(count>=100 || collection==="shelf")
            info.textContent=summary.replace(" / "+count+" 话"," 话");
        }
        info.hidden=!!gaps;
      }else{
        // Leave the whole cover available for reading on touch screens.
        const row=element("div","","volumeByline previewLine");
        row.append(personal ? actions : description.querySelector(".readAt") || info,menu);
        description.append(row);
      }
    }
    card.releaseCover=bookCovers.mount(cover,w.cover,title,main,group?.previewPdf);
    if (!row) {
      if (!solo) cover.append(meter(w));
      const type=element("span",group ? series.count+" 话" : format(book),"volumeFormat");
      if(gaps && !inline && subset.length!==group.chapters.length){
        type.textContent=summary;
        type.classList.add("partialCount");
      }
      if(!card.classList.contains("bookFace") || book.metadata?.author)cover.append(type);
      if (collection==="library" && (group ? subset.some(c=>c.book.onShelf) : book.onShelf)) {
        const badge=element("span","","onMyShelf");
        badge.title=group && subset.some(c=>!c.book.onShelf) ? "部分已在书架" : "已在书架";
        badge.append(room.icon("bookmark"),element("span",badge.title,"visuallyHidden"));
        cover.append(badge);
      } else if(collection==="library" && !compactView()){
        const save=button("",async()=>{
          if(group && subset.length!==group.chapters.length)
            return shelfSelection.issues(title,subset,recent);
          if(group)return room.saveSeries(group,recent);
          const account=token;
          await api("/books/"+book.id+"/shelf","PUT",{on:true});
          if(account!==token)return;
          await loadCollection();
          if(account!==token)return;
          notice("已将《"+title+"》加入我的书架。");
          const updated=Array.from($("books").children).find(c=>c.workKey===card.workKey);
          updated?.querySelector(".volumeName")?.focus({preventScroll:true});
        },"saveOnShelf");
        save.title=group?"选择入架范围":"加入我的书架";
        save.setAttribute("aria-label",save.title+"《"+title+"》");
        if(group)save.setAttribute("aria-haspopup","dialog");
        save.append(room.icon("plus"));
        cover.append(save);
      }
    } else if(singleBook){
      card.classList.add("currentBook");
      info.textContent=[book.metadata?.author,format(book),book.pages+" 页"].filter(Boolean).join(" · ");
      info.title=info.textContent;
      main.setAttribute("aria-label",main.textContent+"《"+title+"》");
      if(same){
        // The banner already has a large resume button.
        main.classList.add("volumeName");
        main.textContent=title;
        heading.replaceChildren(main);
        const link=element("a","下载","previewDownload");
        link.href=download(w);
        link.setAttribute("aria-label","下载《"+title+"》");
        link.prepend(room.icon("download"));
        actions.prepend(link);
      }else{
        heading.replaceChildren(button(title,()=>read(w),"volumeName"));
        if(book.page==null)main.textContent="开始阅读";
      }
    }
    return card;
  }

  // The anchor is an actual book ID, never a title or a position in a
  // sorted list. An issue still identifies the same shelf entry when another
  // chapter becomes the latest one. Do not write navigation to progress.
  let anchor=null, shelfSpot=null;
  function previewPosition(work){
    if(shelfPreview.batch()?.mode==="list" && !$("home").hidden){
      const key=work.group?"series/"+work.group.folder:"book/"+work.book.id;
      const row=Array.from($("books").children).find(node=>node.workKey===key);
      if(row)return {view:"homeList",key,top:row.getBoundingClientRect().top,y:scrollY};
    }
    const card=preview?.nodes.get(work);
    if(!card || !card.isConnected || $("home").hidden)return null;
    // On return the newly opened work may have its own banner. A nearby
    // volume is then a better anchor than the old (now shifted) page index.
    const items=expanded ? preview.works : preview.items;
    const i=items.indexOf(work);
    const near=[work,...items.slice(i+1,i+2),...items.slice(Math.max(0,i-1),i)]
      .filter(w=>w.book).map(w=>w.book.id);
    return {view:"home",near,top:card.getBoundingClientRect().top,y:scrollY};
  }
  function restorePreview(spot){
    if(!preview || $("home").hidden)return;
    layoutShelf(true);
    const items=expanded ? preview.works : preview.items;
    for(const id of spot.near){
      const work=items.find(w=>w.group ? w.subset.some(c=>c.book.id===id) : w.book.id===id);
      if(!work)continue;
      anchor=id;
      layoutShelf(true);
      const card=preview.nodes.get(work);
      if(!card)continue;
      const top=Math.min(innerHeight*.55,Math.max(spot.top,48-card.offsetHeight));
      const align=()=>window.scrollBy(0,card.getBoundingClientRect().top-top);
      align();
      // The recent books and media above the shelf settle asynchronously.
      // A late response must not pull someone back after they moved on.
      const y=scrollY;
      return ()=>{
        if(y===scrollY && card.isConnected && card.getClientRects().length &&
          !$("home").hidden && !document.querySelector("dialog[open]"))align();
      };
    }
    window.scrollTo(0,spot.y);
  }
  function rememberShelf() {
    if ((!familySearch.fullShelf() && collection!=="library") || $("collection").hidden || shelfSelection.active || $("books").hidden) return;
    shelfSpot=null;
    if (window.scrollY<=0) return;
    const cards=$("books").children;
    const focused=document.activeElement?.closest("#books .volume");
    const card=focused || Array.prototype.find.call(cards,node=>
      node.workKey && node.getBoundingClientRect().bottom>32);
    if (card) shelfSpot={view:collection,key:card.workKey,top:card.getBoundingClientRect().top,y:scrollY};
  }
  function restoreShelf() {
    const spot=shelfSpot;
    shelfSpot=null;
    if(spot?.view==="home")return restorePreview(spot);
    if(spot?.view==="homeList" && !$("home").hidden){
      const row=Array.from($("books").children).find(node=>node.workKey===spot.key);
      if(!row)return window.scrollTo(0,spot.y);
      const align=()=>window.scrollBy(0,row.getBoundingClientRect().top-spot.top);
      align();
      const y=scrollY;
      return ()=>{if(scrollY===y && row.isConnected && !$("home").hidden)align();};
    }
    if (!spot || spot.view!==collection || (collection==="shelf" && !familySearch.fullShelf()) || shelfSelection.active) return;
    // The grid was rebuilt while hidden. Set columns for the current viewport
    // before measuring the work, including after rotating inside the reader.
    layoutShelf(true);
    const card=Array.prototype.find.call($("books").children,node=>node.workKey===spot.key);
    if (!card) return window.scrollTo(0,spot.y);
    const top=Math.min(innerHeight*.55,Math.max(spot.top,-card.offsetHeight+48));
    window.scrollBy(0,card.getBoundingClientRect().top-top);
  }
  function refreshHome(){
    visibility();
    layoutShelf(true);
  }
  function readingKeys(){
    return new Set([...$("homeReading").querySelectorAll("#otherReading button:not([hidden])")].map(item=>item.readingKey));
  }
  function sameKeys(previous,current){
    return previous?.size===current.size && [...current].every(key=>previous.has(key));
  }
  function syncFeature(){
    const lead=!$("homeResume").classList.contains("mediaFirst");
    if(preview && $("books").childElementCount && $("collection").matches(".simpleHome,.deskHome") &&
       (preview.lead!==lead || !sameKeys(preview.others,readingKeys())))layoutShelf(true);
  }
  function turnShelf(direction){
    if(!preview || expanded || $("shelfPages").hidden || $("bookPanel").open)return;
    const {limit,items}=preview;
    const pages=Math.ceil(items.length/limit);
    const page=(Math.floor(preview.start/limit)+direction+pages)%pages;
    const seek=page*limit;
    const target=items.slice(seek,seek+limit);
    const missing=target.find(Number.isInteger);
    if(missing!=null){
      // Replace the current batch only after the request succeeds. A failed
      // turn leaves the current row mounted and a retry uses the same offset.
      return action(()=>loadCollection("shelf",{focus:missing,seek}));
    }
    anchor=target[0].book.id;
    layoutShelf(true);
  }
  function layoutShelf(force=false) {
    const grid=$("books"),toggle=$("expandShelf");
    if(!grid.classList.contains("shelfGallery"))return;
    const width=grid.clientWidth;
    // First draw may precede revealing the collection. Populate its initial
    // cards now, but ignore subsequent notifications while the reader is open.
    if(!width && !force)return;
    const large=$("shelfDensity").value==="large";
    const wide=!!preview && $("collection").classList.contains("deskHome");
    const limit=large ? Math.max(2,Math.min(6,Math.floor((width+18)/185))) :
      wide && width>=1050 && width<1230?6:
      width>=1050?7:width>=875?6:width>=710?5:width>=505?4:width>=302?3:2;
    if(!force && +grid.dataset.limit===limit && (!preview || preview.nodes.size))return;
    grid.style.setProperty("--columns",limit);
    grid.dataset.limit=limit;
    if(!preview)return;
    const {nodes,last}=preview;
    const simple=$("collection").classList.contains("simpleHome");
    const size=simple ? limit*2 : limit;
    // Keep the full shelf in the member's original order. In the preview,
    // give works without their own shortcut first choice of the available
    // space. They still appear in the same order relative to each other.
    const lead=!$("homeResume").classList.contains("mediaFirst");
    const keys=readingKeys();
    if(preview.simple!==simple || preview.wide!==wide || preview.lead!==lead || !sameKeys(preview.others,keys)){
      preview.wide=wide;
      preview.simple=simple;
      preview.lead=lead;
      preview.others=keys;
      const ordered=shelfPreview.merge(preview.works);
      const apart=(simple || wide) && lead && last && !last.solo;
      let rows=apart ? ordered.filter(w=>!w.book || (w.group ?
        w.group!==last.group || !last.issue : w.book.id!==last.id)) : ordered;
      if(keys.size && apart){
        const fresh=[],alsoReading=[];
        for(const work of rows)
          (work.book && keys.has(work.group || work.book.id) ? alsoReading : fresh).push(work);
        rows=fresh.concat(alsoReading);
      }
      preview.items=shelfPreview.index(rows);
    }
    const works=preview.items;
    preview.limit=size;
    const seek=preview.seek;
    delete preview.seek;
    const at=seek!=null ? Math.min(seek,works.length-1) :
      anchor ? works.findIndex(w=>w.group ? w.subset.some(c=>c.book.id===anchor) : w.book.id===anchor) : 0;
    if(at<0)anchor=null;
    let page=Math.floor(Math.max(at,0)/size);
    const pages=Math.ceil(works.length/size);
    let visible=expanded ? preview.works : works.slice(page*size,(page+1)*size);
    if(visible.some(Number.isInteger)){
      // A rotation or a change to the lead card may straddle a batch boundary.
      // Keep a real row visible while fetching the missing neighbors.
      const focus=visible.find(Number.isInteger), current=preview;
      if(!preview.repair && seek==null){
        preview.repair=true;
        const repair=()=>{
          if(preview!==current || $("collection").hidden || !shelfPreview.partial())return;
          if(busy)return setTimeout(repair,60);
          action(()=>loadCollection("shelf",{focus,seek:at})).finally(()=>current.repair=false);
        };
        setTimeout(repair,0);
        if(nodes.size)return;
      }
      page=0;
      visible=works.slice(0,size);
      anchor=null;
    }else if(seek!=null)anchor=visible[0]?.book.id || null;
    preview.start=page*size;
    const shown=new Set(visible);
    // Visiting more rows must not gradually mount the entire library. Reuse
    // overlapping cards on rotation and release thumbnails that left the row.
    for(const [work,node] of nodes){
      if(!shown.has(work)){
        node.releaseCover?.();
        node.remove();
        nodes.delete(work);
      }
    }
    let before=grid.firstElementChild;
    for(const work of visible){
      let card=nodes.get(work);
      if(!card){
        card=tile(work,false,false);
        nodes.set(work,card);
      }
      // Reused tiles can change order when switching from preview to the
      // complete shelf. Moving only new nodes would leave old tiles behind.
      if(card!==before){
        const focus=card.contains(document.activeElement)?document.activeElement:null;
        grid.insertBefore(card,before);
        focus?.focus({preventScroll:true});
      }
      before=card.nextElementSibling;
    }
    $("shelfFoot").hidden=toggle.hidden=pages<2 && !expanded;
    const paging=pages>1 && !expanded;
    grid.classList.toggle("pagedShelf",paging);
    $("shelfPages").hidden=!paging;
    $("shelfPage").textContent=paging ? (page+1)+" / "+pages : "";
    const unit=simple?"页":"排";
    $("shelfPages").setAttribute("aria-label","书架翻"+unit);
    $("shelfPrevious").setAttribute("aria-label","书架上一"+unit);
    $("shelfNext").setAttribute("aria-label","书架下一"+unit);
    $("shelfPage").setAttribute("aria-label","书架第 "+(page+1)+" "+unit+"，共 "+pages+" "+unit);
    toggle.setAttribute("aria-expanded",String(expanded));
    const total=shelfPreview.total(preview.works);
    toggle.replaceChildren(element("span",expanded?"收起书架":(total>batchSize?"查看书架 ":"展开全部 ")+total+" 部"),
      room.icon(expanded?"up":"down"));
  }

  // Only mount a page of tiles even when sorting, filtering or selecting
  // across the entire collection. Returning from a reader uses the work ID.
  const batchSize=72;
  let batchIndex=0,batchScope="";
  function pageVolumes(works){
    const top=$("volumesTop"),bottom=$("volumesBottom");
    top.replaceChildren();bottom.replaceChildren();
    top.hidden=bottom.hidden=true;
    if(preview)return [];
    const scope=JSON.stringify([collection,$("search").value,shelfSelection.active,
      collection==="library" ? [filters,$("libraryOrder").value] : [personalShelf.status(),
        ...["shelfAuthor","shelfKind","shelfGroup","shelfSort","shelfOrder"].map(id=>$(id).value)]]);
    if(scope!==batchScope){batchIndex=0;batchScope=scope;}
    const home=shelfPreview.batch();
    const remote=volume || home;
    const pages=Math.ceil((remote?.total??works.length)/(remote?.pageSize??batchSize));
    if(pages<=1){batchIndex=0;return works;}
    if(remote)batchIndex=remote.page;
    else if(shelfSpot?.view===collection && shelfSpot.key){
      const at=works.findIndex(w=>(w.group?"series/"+w.group.folder:"book/"+w.book.id)===shelfSpot.key);
      if(at>=0)batchIndex=Math.floor(at/batchSize);
    }
    batchIndex=Math.min(batchIndex,pages-1);
    top.tabIndex=-1;
    top.setAttribute("aria-label","书目翻页，第 "+(batchIndex+1)+" 页，共 "+pages+" 页");
    function go(next){
      if(busy || !Number.isInteger(next) || next<0 || next>=pages || next===batchIndex)return;
      if(volume)return refreshPage(next);
      if(home)return action(async()=>{
        await shelfPreview.reload(next);
        if(top.hidden)return;
        top.scrollIntoView({block:"start"});
        top.focus({preventScroll:true});
      });
      batchIndex=next;
      drawBooks(library.find(b=>b.id===$("lastReading").dataset.book));
      top.scrollIntoView({block:"start"});
      top.focus({preventScroll:true});
    }
    for(const bar of [top,bottom]){
      const prev=element("button","上一页","quiet"),next=element("button","下一页","quiet");
      prev.disabled=batchIndex===0;next.disabled=batchIndex===pages-1;
      prev.onclick=()=>go(batchIndex-1);next.onclick=()=>go(batchIndex+1);
      const jump=element("form",""),field=element("input","");
      field.type="number";field.min=1;field.max=pages;field.value=batchIndex+1;
      field.inputMode="numeric";field.required=true;
      field.setAttribute("aria-label","书目页码");
      jump.append(field,element("span","/ "+pages),element("button","跳转","quiet"));
      jump.onsubmit=e=>{e.preventDefault();go(field.valueAsNumber-1);};
      bar.append(prev,jump,next);bar.hidden=false;
    }
    return remote ? works : works.slice(batchIndex*batchSize,(batchIndex+1)*batchSize);
  }

  function draw(grid,works,last,seek) {
    close();
    visibility();
    const shelf=collection==="shelf";
    const sort=shelf ? $("shelfSort").value : $("libraryOrder").value;
    showFilters(shelf);
    if (!shelf) {
      grid.classList.toggle("compactShelf",compact);
      const label=compact ? "封面" : "列表";
      $("bookDensity").replaceChildren(room.icon(compact?"grid":"list"),element("span",label));
      $("bookDensity").setAttribute("aria-label","切换到"+label);
    }
    // Never reorder a server page independently of its neighbors.
    if(!volume && !shelfPreview.batch()){
      const byTitle=(a,b)=>names.compare(a.title,b.title) || a.position-b.position;
      const author=w=>w.book.metadata?.author || "";
      const descending=shelf && $("shelfOrder").value==="desc";
      if (sort==="title") works.sort((a,b)=>descending ? byTitle(b,a) : byTitle(a,b));
      else if (shelf) works.sort((a,b)=>a.position-b.position);
      else if (sort==="added") works.sort((a,b)=>b.order-a.order || byTitle(a,b));
      else if (sort==="author") works.sort((a,b)=>Number(!author(a))-Number(!author(b)) ||
        names.compare(author(a),author(b)) || byTitle(a,b));
      else works.sort((a,b)=>(b.book.shelf?.lastReadAt??0)-(a.book.shelf?.lastReadAt??0) || byTitle(a,b));
    }
    $("libraryCount").textContent=(volume?.total??works.length)+" 部";
    $("shelfCount").textContent=(volume?.total??shelfPreview.total(works))+" 部";
    const gallery=shelf && !shelfSelection.active && !compactView();
    grid.classList.toggle("shelfGallery",gallery);
    if(shelfPreview.total(works)>batchSize)expanded=false;
    preview=gallery && !$("home").hidden && works.length>1 ? {works,last,nodes:new Map(),start:0,seek} : null;
    grid.classList.remove("pagedShelf");
    $("shelfFoot").hidden=$("expandShelf").hidden=$("shelfPages").hidden=true;
    $("libraryOrder").parentElement.title=$("libraryOrder").selectedOptions[0].text;
    $("bookDensity").title=$("bookDensity").getAttribute("aria-label");
    shelfSelection.prepare(works,volume?.pick);
    if(!volume && !shelfPreview.batch()){
      const counts=new Map();
      for (const work of works) counts.set(work.title,(counts.get(work.title)||0)+1);
      for(const work of works)work.duplicate=work.group && counts.get(work.title)>1;
    }
    for (const work of pageVolumes(works)) {
      const current=last && (work.group ? last.group===work.group : last.id===work.book.id);
      const solo=!shelf && (volume?.total??works.length)===1 && work.group && work.subset.some(c=>c.number!=null);
      // On the reading tab the shortcut should open the current chapter,
      // but the directory should also let readers advance to unread ones.
      const browse=work.group && !shelf && filters.status==="reading" && !filters.author && !filters.member &&
        !shelfSelection.active && !$("search").value.trim()
        ? {...work,subset:work.group.chapters} : work;
      const singleBook=gallery && !$("home").hidden && works.length===1 && !work.group;
      grid.append(tile(browse,current && (works.length===1 || compactView()),solo,singleBook));
      if (solo) grid.append(issueIndex(browse));
    }
    layoutShelf(true);
    if (shelfSelection.active) shelfSelection.update();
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
    if(w.group?.summary)return comicSeries.expandWork(w).then(details);
    close();
    const {group,recent,title,cover,book}=w;
    const panel=$("bookPanel"), top=$("bookOverview"), host=$("bookDetails");
    const text=element("div","","overviewText");
    const heading=element("h2",title);
    heading.id="bookPanelTitle";
    text.append(heading);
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
      if (pos) text.append(element("p",pos+" · "+percentage(w)),meter(w));
    }
    const go=button(book.page==null?"开始阅读":"继续阅读",()=>read(w),"primary");
    releaseCover=bookCovers.mount(top,cover,title,go,group?.previewPdf);
    const actions=element("div","","overviewActions");
    actions.append(go);
    if (!group && ["txt","epub","kindle","pdf"].includes(book.format)) {
      const notes=button("本书笔记",()=>{close();return openNoteLibrary({book:book.id});});
      notes.prepend(room.icon("note"));
      actions.append(notes);
    }
    const alternate=comicSeries.alternate(book,issueOf(w),close);
    if (alternate) actions.append(alternate);
    const link=element("a","下载");
    link.href=download(w);
    actions.append(link);
    host.append(actions);
    if (group) {
      const controls=element("div","","actions");
      const choose=comicSeries.picker(group,recent.index,group.chapters,close);
      controls.append(choose);
      if(group.jacket)controls.append(room.jacketButton(group,recent.index,close));
      if (group.preview) controls.append(button("分话首图",()=>details({
        book:group.preview,cover:group.preview,title:title+" · 分话首图"
      })));
      if (comicSeries.outside(group).length) controls.append(button("整套入架",()=>comicSeries.addToShelf(group)));
      host.append(controls);
      issues(w,host);
    } else {
      const controls=element("div","","actions bookManagement");
      bookTools(controls,book);
      host.append(controls);
      if (book.format==="comic-dir") volumes(book,host);
    }
    panel.showModal();
    panel.scrollTop=0;
  }

  const choices=[
    ["kind","作品类型",{"":"不限",text:"文字",comic:"漫画",pdf:"PDF"}],
    ["status","阅读状态",{"":"不限",reading:"在读",new:"未读",want:"想读",finished:"已读"}],
    ["member","我的书架",{"":"不限",on:"已在架",off:"未入架"}],
  ];
  const defaults=()=>({kind:"",status:"",member:"",author:""});
  let filters=defaults();
  function allKinds(){filters=defaults();}
  function authors(select,books,current) {
    const list=new Set(books.map(b=>b.metadata?.author).filter(Boolean));
    const options=document.createDocumentFragment();
    options.append(new Option("全部作者",""));
    for(const name of [...list].sort(names.compare)) options.append(new Option(name,name));
    select.replaceChildren(options);
    select.value=list.has(current) ? current : "";
  }
  function matching(books,query,{kind,status,member,author}){
    // Match actual files before forming series. A PDF grouped into a comic
    // belongs in the comic category, so only type is tested on the work.
    const candidates=!member && !author && !status ? books : books.filter(b=>{
      if(member && (member==="on")!==b.onShelf)return false;
      if(author && b.metadata?.author!==author)return false;
      if(status==="want")return b.shelf?.effective==="want";
      return !status || comicReadingState(b.shelf,b.page)===status;
    });
    const found=comicSeries.works(candidates,query);
    return kind ? found.filter(w=>w.kind===kind) : found;
  }
  // The two filter menus share one dialog. Android Back closes this dialog
  // before its parent filter panel. Ignore replies after a new search or login.
  let disposeNames;
  function openNames({group=false,current,fetchNames,choose,back}){
    disposeNames?.();
    const box=$("libraryAuthors"),input=$("authorTerm"),list=$("authorNames");
    const summary=$("authorSummary"),pages=$("authorPages"),kinds=$("facetKinds");
    const previous=$("authorPrev"),next=$("authorNext"),account=token;
    const label=group?"分组":"作者";
    const scopes={group:"全部",series:"系列",tag:"标签"};
    let scope=group?"group":"author",active=null,timer=null,chosen=false;
    $("libraryAuthorsTitle").textContent="选择"+label;
    $("authorClear").textContent="全部"+label;
    input.placeholder=group?"查找系列或标签":"查找作者";
    input.setAttribute("aria-label",input.placeholder);
    list.setAttribute("aria-label","匹配"+label);
    kinds.hidden=!group;
    function cancel(){
      clearTimeout(timer);active?.abort();active=null;
    }
    function dispose(){
      cancel();
      box.onclose=input.oncompositionend=input.oninput=input.onkeydown=$("authorClear").onclick=$("authorDismiss").onclick=null;
      if(box.open)box.close();
      list.replaceChildren();
      kinds.replaceChildren();
      kinds.hidden=pages.hidden=true;
      input.value=summary.textContent=$("authorPage").textContent="";
      previous.onclick=next.onclick=null;
      list.removeAttribute("aria-busy");
      if(disposeNames===dispose)disposeNames=null;
    }
    disposeNames=dispose;
    function select(value){
      if(token!==account || disposeNames!==dispose)return;
      chosen=true;
      box.close();
      choose(value);
    }
    function display(data,focus){
      const {items,total,page,pageSize}=data;
      const count=Math.ceil(total/pageSize);
      summary.textContent=total ? "共 "+total+(group?" 个分组":" 位作者") : "没有匹配的"+label+"，试试更短的名字。";
      list.replaceChildren();
      for(const {name,kind} of items){
        const value=group?kind+":"+name:name;
        const item=element("button","");
        if(group)item.append(element("small",scopes[kind]));
        item.append(element("span",name));
        item.setAttribute("aria-pressed",String(value===current));
        if(value===current)item.append(room.icon("check"));
        item.onclick=()=>select(value);
        list.append(item);
      }
      list.scrollTop=0;
      pages.hidden=count<2;
      $("authorPage").textContent=(page+1)+" / "+count;
      previous.disabled=page===0;next.disabled=page+1>=count;
      previous.onclick=()=>search(page-1,true);
      next.onclick=()=>search(page+1,true);
      if(focus)list.focus({preventScroll:true});
    }
    function search(page,focus=false,delay=0){
      cancel();
      const req=active=new AbortController();
      const query=input.value.trim();
      list.replaceChildren();
      list.setAttribute("aria-busy","true");
      summary.textContent="正在查找"+label+"…";
      previous.disabled=next.disabled=true;
      timer=setTimeout(async()=>{
        try{
          const data=await fetchNames(page,query,req.signal,scope);
          if(active!==req || token!==account || !box.open)return;
          display(data,focus);
        }catch(e){
          if(active!==req || !box.open || token!==account)return;
          summary.textContent=label+"加载失败";
          const retry=element("button","重新加载","quiet");
          retry.onclick=()=>search(page,true);
          list.replaceChildren(retry);
        }finally{
          if(active===req)list.removeAttribute("aria-busy");
        }
      },delay);
    }
    if(group)for(const [value,text] of Object.entries(scopes)){
      const tab=element("button",text);
      tab.value=value;
      tab.setAttribute("aria-pressed",String(scope===value));
      tab.onclick=()=>{
        if(scope===value)return;
        scope=value;
        for(const button of kinds.children)button.setAttribute("aria-pressed",String(button===tab));
        search(0);
      };
      kinds.append(tab);
    }
    $("authorClear").onclick=()=>select("");
    $("authorDismiss").onclick=()=>box.close();
    box.onclose=()=>{
      if(box.open || disposeNames!==dispose)return;
      dispose();
      if(!chosen && token===account)back?.();
    };
    input.oncompositionend=()=>search(0,false,160);
    input.oninput=e=>{if(!e.isComposing)search(0,false,160);};
    input.onkeydown=e=>{if(e.key==="Enter" && !e.isComposing){e.preventDefault();input.blur();}};
    box.showModal();
    search(0);
    return dispose;
  }
  function localNames(values,page,query,scope){
    const fold=s=>s.normalize("NFKC").toLowerCase().replace(/\s+/g,"");
    const term=fold(query);
    const matches=values.filter(item=>(scope==="group" || item.kind===scope) && (!term || fold(item.name).includes(term)));
    return {items:matches.slice(page*40,page*40+40),page,pageSize:40,total:matches.length};
  }
  function authorControl(draft,remote,update){
    const field=$("libraryAuthor"),label=field.previousElementSibling;
    const launch=element("button","","authorLaunch");
    launch.id="authorLaunch";
    launch.setAttribute("aria-haspopup","dialog");
    const account=token;
    let active=null,disposed=false,local=null,closeFinder=null;
    function name(){
      launch.replaceChildren(element("span",draft.author||"全部作者"),room.icon("right"));
      launch.setAttribute("aria-label","选择作者，"+(draft.author||"全部作者"));
    }
    async function fetchNames(page,query,signal){
      if(!remote)return localNames(local,page,query,"author");
      const data=await api("/books?"+new URLSearchParams({view:"library",authors:page,query}),
        "GET",undefined,signal);
      return {...data,items:data.authors.map(name=>({kind:"author",name}))};
    }
    launch.onclick=()=>{
      closeFinder=openNames({current:draft.author,fetchNames,choose(value){
        draft.author=value;name();update();
      }});
    };
    field.onchange=()=>{draft.author=field.value;update();};
    function picker(){
      name();
      field.hidden=true;
      label.htmlFor=launch.id;
      field.after(launch);
    }
    async function prepare(){
      if(!remote){
        local=[...new Set(library.map(b=>b.metadata?.author).filter(Boolean))].sort(names.compare).map(name=>({kind:"author",name}));
        if(local.length>40)picker();
        else authors(field,library,draft.author);
        return;
      }
      field.disabled=true;
      field.replaceChildren(new Option("正在加载作者…",""));
      const req=active=new AbortController();
      try{
        const data=await fetchNames(0,"",req.signal);
        if(disposed || token!==account || active!==req)return;
        if(data.total>data.pageSize || (draft.author && !data.authors.includes(draft.author)))picker();
        else{
          field.replaceChildren(new Option("全部作者",""),...data.authors.map(n=>new Option(n,n)));
          field.value=draft.author;
          field.disabled=false;
        }
      }catch(e){
        // Leave the other filters usable. A tap will request names again.
        if(!disposed && token===account && active===req)picker();
      }
    }
    prepare();
    return {
      reset(){field.value="";name();},
      dispose(){
        disposed=true;
        active?.abort();
        if(closeFinder && disposeNames===closeFinder)closeFinder();
        launch.remove();
        field.disabled=field.hidden=false;
        label.htmlFor=field.id;
      }
    };
  }
  function refine(){
    clearDraft();
    const dialog=$("bookFilters"),options=$("filterChoices");
    const apply=$("applyFilters"),hint=$("filterHint");
    const draft={...filters},account=token;
    const remote=!!volume?.filters;
    const chooser=authorControl(draft,remote,update);
    let counting=null,timer=null;
    endFilters=()=>{
      clearTimeout(timer);
      counting?.abort();counting=null;
      apply.removeAttribute("aria-busy");
      chooser.dispose();
    };
    options.replaceChildren();
    const term=$("search").value.trim();
    const query=term.toLocaleLowerCase();
    let includeTerm=!!term;
    const keyword=$("filterKeyword");
    keyword.hidden=!term;
    keyword.title=term;
    keyword.onclick=()=>{includeTerm=!includeTerm;update();};
    const available=!remote && query ? comicSeries.works(library,query).length : 0;
    function showCount(count,unfiltered){
      apply.removeAttribute("aria-busy");
      hint.hidden=!!count;
      hint.textContent=count ? "" : includeTerm && unfiltered ?
        "清除筛选后可查看 "+unfiltered+" 部匹配的作品。" : includeTerm ?
        "书库里没有匹配的作品，试试移除关键词。" : "试试减少筛选条件。";
      apply.textContent=count ? "查看 "+count+" 部作品" : "没有匹配的作品";
      apply.disabled=!count;
    }
    function countMatches(){
      if(!remote)return showCount(matching(library,includeTerm?query:"",draft).length,available);
      clearTimeout(timer);
      counting?.abort();
      const req=counting=new AbortController();
      const params=new URLSearchParams({view:"library",volume:0,inspect:1});
      if(includeTerm)params.set("query",term);
      for(const [k,v] of Object.entries(draft))if(v)params.set(k,v);
      hint.hidden=true;
      apply.disabled=true;
      apply.setAttribute("aria-busy","true");
      apply.textContent="正在统计…";
      timer=setTimeout(async()=>{
        try{
          const data=await api("/books?"+params,"GET",undefined,req.signal);
          if(counting!==req || token!==account || !dialog.open)return;
          if(!Number.isInteger(data.total))throw Error("无法获取匹配数量");
          showCount(data.total,data.available);
        }catch(e){
          if(counting!==req || token!==account || !dialog.open)return;
          apply.removeAttribute("aria-busy");
          hint.hidden=false;
          hint.textContent="暂时无法统计作品，已保留筛选条件。";
          const retry=element("button","重试","quiet");
          retry.onclick=countMatches;
          hint.append(retry);
          apply.textContent="等待重试";
        }
      },100);
    }
    function update(){
      for(const option of options.querySelectorAll("button"))
        option.setAttribute("aria-pressed",String(draft[option.name]===option.value));
      keyword.setAttribute("aria-pressed",String(includeTerm));
      keyword.replaceChildren(room.icon(includeTerm?"close":"plus"),element("span",term));
      keyword.setAttribute("aria-label",(includeTerm?"移除关键词，":"恢复关键词，")+term);
      const total=Object.values(draft).filter(Boolean).length;
      $("resetFilters").textContent=total?"清除 "+total+" 项":"重置";
      $("resetFilters").disabled=!total;
      countMatches();
    }
    for(const [key,label,values] of choices){
      const row=element("div","","filterRow");
      row.setAttribute("role","group");
      row.setAttribute("aria-label",label);
      for(const [value,name] of Object.entries(values)){
        const item=element("button",name);
        item.name=key;
        item.value=value;
        item.onclick=()=>{draft[key]=value;update();};
        row.append(item);
      }
      const section=element("div","");
      section.append(element("h3",label),row);
      options.append(section);
    }
    $("resetFilters").onclick=()=>{
      Object.assign(draft,defaults());
      chooser.reset();
      update();
    };
    $("cancelFilters").onclick=()=>dialog.close();
    apply.onclick=()=>{
      if(!includeTerm)$("search").value="";
      filters={...draft};
      dialog.close();
      drawBooks();
    };
    update();
    dialog.showModal();
    $("filterBody").scrollTop=0;
  }
  function resetConditions(shelf) {
    if(shelf)personalShelf.clearFilters();
    else allKinds();
    drawBooks();
    focusFilters(shelf);
  }
  function focusFilters(shelf,index=0){
    // Rebuilding the row detaches the clicked button. Keep keyboard users
    // on the next condition, or on the original toolbar after the last one.
    const chips=$("appliedFilters").querySelectorAll(".filterChip");
    const fallback=shelf ? $("shelfOptions").querySelector("summary") : $("refineBooks");
    const target=chips[Math.min(index,chips.length-1)] || fallback;
    if(target.getClientRects().length)target.focus({preventScroll:true});
    else $("jumpShelf").focus({preventScroll:true});
  }
  function showFilters(shelf){
    const bar=$("appliedFilters");
    bar.replaceChildren();
    const tags=element("div","","filterTags");
    function chip(label,remove){
      const clear=element("button","","filterChip");
      const index=tags.childElementCount;
      clear.setAttribute("aria-label","取消筛选，"+label);
      clear.title=label;
      clear.append(element("span",label),room.icon("close"));
      clear.onclick=()=>{remove();drawBooks();focusFilters(shelf,index);};
      tags.append(clear);
    }
    let total;
    if(shelf){
      for(const field of ["shelfKind","shelfAuthor","shelfGroup"]){
        const control=$(field);
        if(control.value)chip(control.selectedOptions[0].text,()=>{control.value="";});
      }
      total=tags.childElementCount+Number(!!personalShelf.status());
    }else{
      total=Object.values(filters).filter(Boolean).length;
      for (const tab of $("libraryKinds").children){
        const key=tab.dataset.kind;
        const pressed=key==="all" ? !total : key==="reading" ? filters.status==="reading" : filters.kind===key;
        tab.setAttribute("aria-pressed",String(pressed));
      }
      for(const [key,,values] of choices){
        if(!filters[key] || key==="kind" || filters[key]==="reading")continue;
        chip(values[filters[key]],()=>{filters[key]="";});
      }
      if(filters.author)chip(filters.author,()=>{filters.author="";});
      $("refineBooks").classList.toggle("refined",!!tags.childElementCount);
    }
    // Type and reading state already have toggle buttons on the toolbar.
    // Avoid adding another row for quick filters alone.
    if(tags.childElementCount){
      bar.append(tags);
      if(total>1){
        const reset=element("button","清除 "+total+" 项","clearConditions");
        reset.setAttribute("aria-label","清除 "+total+" 项筛选"+($("search").value.trim()?"，保留关键词":""));
        reset.onclick=()=>resetConditions(shelf);
        bar.append(reset);
      }
    }
    bar.hidden=!bar.childElementCount || $("books").hidden;
  }
  function noResults(grid,shelf,eligible,query){
    const filtered=shelf ? personalShelf.filtered() : Object.values(filters).some(Boolean);
    if(!filtered && !query)return;
    const box=element("div","","empty noWorks");
    const actions=element("div","","searchActions");
    const add=(label,run,primary=false)=>actions.append(button(label,run,primary?"primary":""));
    const reset=()=>resetConditions(shelf);
    const clearTerm=()=>{
      $("search").value="";
      drawBooks();
      if(!$("bookFind").hidden)$("search").focus();
      else focusFilters(shelf);
    };
    let title,detail;
    if(!query){
      const reading=!shelf && filters.status==="reading" && !filters.kind && !filters.member && !filters.author;
      title=reading?"还没有在读的作品":"没有符合条件的作品";
      detail=reading?"开始阅读后就会显示在这里，无需加入书架。":"试试去掉部分筛选条件。";
      add(shelf?"清除筛选":"查看全部分类",reset,true);
    }else{
      // A result is a work, not a file. A keyword may identify several issues
      // of one series, and another shelf or account must never affect counts.
      const scope=shelf?"我的书架":"家庭书库";
      const available=volume?.available ?? (filtered ? comicSeries.works(shelf?library.filter(b=>b.onShelf):library,query).length : 0);
      if(available){
        title=scope+"里找到了 "+available+" 部作品";
        detail="当前筛选条件隐藏了搜索结果。";
        add("清除筛选并查看",reset,true);
      }else{
        const kept=volume?.kept ?? (filtered ? works(eligible,"").length : 0);
        title=scope+"中没有匹配的作品";
        detail=kept?"去掉关键词，当前筛选下有 "+kept+" 部作品。":"试试更短的书名、作者或标签。";
        add("清除关键词",clearTerm);
      }
      if(!shelfSelection.active){
        if(shelf && familySearch.fullShelf())add("在家庭书库查找",()=>familySearch.switchSpace("library"),!available);
        else{
          // Global search submits its own action and ignores nested busy calls.
          const wider=element("button","搜全库",available?"":"primary");
          wider.onclick=familySearch.widen;
          actions.append(wider);
        }
      }
    }
    const copy=element("div","","resultHint");
    copy.setAttribute("role","status");
    copy.append(element("strong",title),element("p",detail));
    box.append(room.icon(filtered&&!query?"sliders":"search"),copy,actions);
    grid.append(box);
  }
  function works(eligible,query) {
    const remote=volume || shelfPreview.batch();
    if(remote)return comicSeries.volumeWorks(eligible,remote.rows);
    if(collection==="library")return matching(eligible,query,filters);
    const selected=$("shelfKind").value;
    const found=comicSeries.works(eligible,query);
    return selected ? found.filter(w=>w.kind===selected) : found;
  }
  return {draw,works,noResults,init,reset,close,visibility,request,complete,loadForPick,personalPage,adopt,cancelPage,needsPage,refreshHome,syncFeature,batch,details,rememberShelf,restoreShelf,openNames,localNames,allKinds,
    expanded:()=>expanded,
    homeAnchor:()=>shelfSpot?.view==="homeList"?shelfSpot.key:null,
    fold(){expanded=false;anchor=shelfSpot=null;batchIndex=0;shelfPreview.first();}};
})();

// Selection belongs to this account and collection. Filters only change
// the visible IDs. A series may share a file with another series.
const shelfSelection=(()=>{
  const chosen=new Set(), tiles=new Map();
  const visible=new Set();
  let active=false, fromHome=false, returnToShelf=false, stale=false, pick=null, endReview;
  // A slot only has meaning for this account, direction and index revision.
  // The page maps IDs for cards and issue dialogs. Other pages need just bits.
  function decode(encoded){
    const bytes=atob(encoded),ids=[];
    for(let i=0;i<bytes.length;i++){
      const byte=bytes.charCodeAt(i);
      if(byte)for(let bit=0;bit<8;bit++)if(byte&(1<<bit))ids.push(i*8+bit);
    }
    return ids;
  }
  function payload(ids){
    const bits=new Uint8Array(Math.ceil(pick.size/8));
    for(const id of ids){
      if(!Number.isInteger(id) || id<0 || id>=pick.size)throw Error("请重新选书。");
      bits[id>>3]|=1<<(id%8);
    }
    let raw="";
    for(let i=0;i<bits.length;i+=8192)raw+=String.fromCharCode(...bits.subarray(i,i+8192));
    return {action:collection==="shelf"?"remove":"add",revision:pick.revision,bits:btoa(raw)};
  }
  const slot=id=>pick ? pick.slots[id] : id;
  function conflict(){
    if(!pick)return;
    stale=true;
    update();
    if($("chosenBooks").open)$("chosenBooks").close();
    window.scrollTo(0,0);
  }
  function reset() {
    endReview?.();
    pick=null;
    stale=active=fromHome=returnToShelf=false;
    chosen.clear();
    tiles.clear();
    visible.clear();
    $("pickBar").hidden=true;
    $("shelfCount").textContent="";
    $("pickSummary").textContent="";
    $("pickReview").removeAttribute("aria-label");
    $("chosenBooks").close();
    $("chosenBooks").replaceChildren();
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
    const standalone=familySearch.fullShelf();
    await loadCollection("library",{picking:true});
    if (account===token) {
      returnToShelf=standalone;
      begin(true);
    }
  }
  async function returnFromPicker(){
    await loadCollection("shelf",returnToShelf ? {switchSpace:true} : {returning:true});
  }
  async function cancel() {
    if (fromHome) {
      $("search").value="";
      await returnFromPicker();
      window.scrollTo(0,0);
      return;
    }
    if(pick && collection==="shelf" && !familySearch.scoped()){
      await loadCollection("shelf",{returning:true});
      window.scrollTo(0,0);
      return;
    }
    if(stale)return loadCollection();
    reset();
    drawBooks();
    ($("pickStart").closest("details")?.querySelector("summary") || $("pickStart")).focus();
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
      if (control.dataset.picked===String(n)) continue;
      control.dataset.picked=n;
      control.setAttribute("aria-pressed",n===0?"false":n===ids.length?"true":"mixed");
      control.querySelector("span").textContent=ids.length>1 ? n+" / "+ids.length+" 项" :
        !ids.length ? "已在架" : n ? "已选" : "选择";
    }
    markIssues($("books"));
    const current=count([...visible]);
    const hidden=chosen.size-current;
    $("pickAll").textContent=current && current===visible.size ? "取消全选" : "全选结果";
    $("pickAll").disabled=!visible.size;
    $("pickReview").disabled=$("pickApply").disabled=stale || !chosen.size;
    $("pickReview").setAttribute("aria-label","核对已选 "+chosen.size+" 项"+(hidden?"，其中 "+hidden+" 项来自其他结果":""));
    $("pickSummary").replaceChildren(element("span","已选 "+chosen.size+" 项"));
    if (hidden) $("pickSummary").append(element("span","含其他结果 "+hidden+" 项","otherCount"));
    $("pickClear").hidden=!chosen.size;
    if(stale){
      $("pickAll").disabled=true;
      $("pickSummary").textContent="书目变化，请取消重选";
    }
  }

  function init() {
    $("pickReview").onclick=()=>action(review);
    $("chosenBooks").onclose=()=>{
      if (!$("chosenBooks").open) {
        endReview?.();
        $("chosenBooks").replaceChildren();
      }
    };
    smallLibrary.addEventListener("change",()=>placeActions(collection==="shelf"));
    $("pickStart").onclick=()=>action(async()=>{await bookGallery.loadForPick();begin();});
    $("pickMore").onclick=()=>action(browse);
    $("pickCancel").onclick=()=>action(cancel);
    $("pickAll").onclick=()=>action(()=>change(visible,![...visible].every(id=>chosen.has(id))));
    $("pickClear").onclick=()=>action(()=>change(chosen,false));
    $("pickApply").onclick=()=>action(()=>bookGallery.batch(chosen,collection==="shelf"?"remove":"add",fromHome,pick?payload(chosen):null));
    document.addEventListener("keydown",event=>{
      if (active && !event.defaultPrevented && event.key==="Escape" && !event.isComposing &&
          !document.querySelector("dialog[open],.flyout[open]") && event.target.type!=="search") {
        event.preventDefault();
        action(cancel);
      }
    },true);
  }
  const smallLibrary=matchMedia("(max-width:720px)");
  function placeActions(shelf,home=$("collection").classList.contains("previewShelf")){
    const desktop=home && $("collection").classList.contains("deskHome");
    const compact=smallLibrary.matches && !shelf && !$("books").hidden;
    const menu=$("bookActions"),more=$("moreBookActions"),summary=menu.querySelector("summary");
    const notebook=$("showNotes");
    if(shelf && notebook.parentElement===more)menu.before(notebook);
    if(!shelf && notebook.parentElement!==more)$("showBookmarks").before(notebook);
    const start=$("pickStart"),folder=$("folderToggle"),upload=$("bookUploadEntry");
    // Move the original controls to keep permissions, task state and handlers.
    // Folder browsing always keeps the return button directly accessible.
    start.dataset.icon=shelf?"minus":"shelfAdd";
    if(compact){
      if(folder.parentElement!==more || start.parentElement!==more)more.prepend(folder,start);
      start.replaceChildren(room.icon("shelfAdd"),element("span","选书入架"));
    }else{
      if(folder.parentElement!==$("collectionActions"))$("bookActions").before(folder);
      if(shelf){
        if(start.parentElement!==more || start!==more.lastElementChild)more.append(start);
        start.replaceChildren(room.icon("minus"),element("span","批量移出"));
      }else{
        if(start.parentElement!==$("collectionActions"))menu.before(start);
        start.textContent="选书入架";
      }
    }
    upload.querySelector("span").textContent=compact?"上传":"上传书籍";
    const label=desktop?"添加与整理":compact?"整理书库":"更多书籍操作";
    if(summary.getAttribute("aria-label")!==label){
      menu.open=false;
      summary.setAttribute("aria-label",label);
      summary.title=label;
      if(desktop)summary.replaceChildren(room.icon("plus"),element("span",label));
      else if(compact)summary.replaceChildren(room.icon("sliders"),element("span","整理"));
      else summary.replaceChildren(room.icon("dots"));
    }
  }
  // The home shelf is a preview. Move the live controls so opening the full
  // shelf keeps the user's view, sort order, options and keyboard bindings.
  function previewTools(home){
    const menu=$("shelfOptions"),actions=$("collectionActions"),controls=$("shelfControls");
    $("collection").classList.toggle("previewShelf",home);
    const more=$("moreBookActions"),pick=$("pickRow"),upload=$("bookUploadEntry");
    const desktop=home && $("collection").classList.contains("deskHome");
    const grouped=desktop || (home && $("collection").classList.contains("simpleHome"));
    if(grouped!==(pick.parentElement===more)){
      $("bookActions").open=false;
      if(grouped)more.prepend(pick,upload);
      else{
        actions.prepend(pick);
        $("bookActions").before(upload);
      }
    }
    if(home===(menu.parentElement===actions))return;
    const inside=menu.contains(document.activeElement);
    menu.open=false;
    $("pickMore").title="选书入架";
    $("pickMore").setAttribute("aria-label","选书入架");
    if(home){
      menu.querySelector(":scope > div").prepend($("shelfFilter"),$("shelfView"));
      actions.append(menu);
    }else{
      controls.append($("shelfFilter"),$("shelfView"),menu);
    }
    if(inside)menu.querySelector("summary").focus({preventScroll:true});
  }
  function controls(shelf,hasBooks) {
    const off=$("books").hidden || !hasBooks;
    $("shelfCount").hidden=$("pickRow").hidden=off || active || !shelf;
    $("pickBar").hidden=!active;
    $("pickStart").hidden=off || active;
    const home=!off && !active && shelf && !$("home").hidden;
    placeActions(shelf,home);
    $("pickApply").textContent=shelf?"移出书架":"加入书架";
    $("collection").classList.toggle("picking",active);
    previewTools(home);
    const heading=$("collectionTitle");
    if(home){
      const open=element("button","我的书架");
      open.id="browseShelf";
      open.setAttribute("aria-label","查看完整书架");
      open.setAttribute("aria-controls","books");
      open.append(room.icon("right"));
      open.onclick=()=>$("jumpShelf").click();
      heading.replaceChildren(open);
    }else{
      heading.textContent=active ? (shelf?"从书架移出":"选书入架") : (shelf?"我的书架":$("books").hidden?"书籍目录":"家庭书库");
    }
  }

  function selectable(w){
    const add=collection==="library";
    const chapters=w.group ? w.subset.filter(c=>add ? !c.book.onShelf : c.book.onShelf) : null;
    const ids=chapters ? [...new Set(chapters.map(c=>c.book.id))] :
      (add && w.book.onShelf ? [] : [w.book.id]);
    return {ids:ids.map(slot),chapters};
  }
  function card(w,cover,actions) {
    const {ids,chapters}=selectable(w);
    const choose=button("",()=>change(ids,!ids.every(id=>chosen.has(id))),"pickTile");
    choose.disabled=!ids.length;
    choose.setAttribute("aria-label",w.title+(ids.length?"，选择 "+ids.length+" 项":"，已在架"));
    choose.append(room.icon("check"),element("span",""));
    tiles.set(choose,ids);
    actions.append(choose);
    if (chapters?.length>1) {
      const pick=button("分话",()=>issues(w.title,chapters,w.recent),"pickSome");
      pick.setAttribute("aria-label","挑选《"+w.title+"》的分话");
      actions.append(pick);
    }
    // Expose a single keyboard stop for the cover and caption.
    bookCovers.mount(cover,w.cover,w.title,null,w.group?.previewPdf);
  }

  // A review spans every filter and shows the actual files that will change.
  // Keep a draft until "确定" so Escape and Android Back discard edits.
  function review() {
    const dialog=$("chosenBooks");
    endReview?.();
    const account=token, remote=pick, draft=new Set(chosen), info=new Map();
    if(!remote)for (const w of comicSeries.works(library,"")) {
      if (w.group) {
        for (const c of w.subset) if (draft.has(c.book.id) && !info.has(c.book.id))
          info.set(c.book.id,{name:w.title+" · "+c.label,number:c.number,
            detail:w.group.folder===w.title ? c.book.format.toUpperCase()+" · "+c.book.pages+" 页" : w.group.folder});
      } else if (draft.has(w.book.id)) {
        const b=w.book;
        info.set(b.id,{name:w.title,detail:[b.metadata?.author,b.format.toUpperCase(),b.pages+" 页"].filter(Boolean).join(" · ")});
      }
    }
    const normalize=text=>text.normalize("NFKC").replace(/\s/g,"").toLowerCase();
    const rows=remote ? [] : [...draft].map(id=>{
      const item=info.get(id) || {name:"已不在书库",detail:"请刷新后核对"};
      return {...item,id,other:!visible.has(id),key:normalize(item.name+item.detail)};
    });
    const head=element("div","","bookPanelHead");
    const heading=element("h2","核对已选");
    heading.id="chosenTitle";
    head.append(heading,button("取消",()=>dialog.close(),"quiet"));
    const filters=element("div","","chosenFilters");
    const query=element("input","");
    query.type="search";
    query.placeholder="书名、作者或话数";
    query.setAttribute("aria-label","查找已选");
    const other=button("其他结果",()=>{
      other.setAttribute("aria-pressed",String(other.getAttribute("aria-pressed")!=="true"));
      draw();
    });
    other.hidden=![...chosen].some(id=>!visible.has(id));
    other.setAttribute("aria-pressed","false");
    filters.append(query,other);
    const list=element("div","","chosenList");
    const bottom=element("div","","pickBottom");
    const message=element("span","");
    message.setAttribute("role","status");
    const select=button("",()=>{
      const on=matching.some(id=>!draft.has(id));
      for (const id of matching) {
        if (on) draft.add(id);
        else draft.delete(id);
      }
      for (const check of list.querySelectorAll("input")) check.checked=on;
      summary();
    },"quiet");
    const done=button("确定",()=>{
      dialog.close();
      chosen.clear();
      change(draft,true);
    },"primary");
    bottom.append(message,select,done);
    let matching=[], filtered=[], limit=0, transfer, timer;
    endReview=()=>{
      transfer?.abort();
      clearTimeout(timer);
      endReview=null;
    };
    function summary() {
      const kept=matching.reduce((n,id)=>n+Number(draft.has(id)),0);
      message.textContent="保留 "+draft.size+" / "+chosen.size+" 项";
      select.disabled=!matching.length;
      select.textContent=kept<matching.length ? "勾选结果" : "取消勾选";
    }
    function append(items) {
      list.querySelector(".loadVolumes")?.remove();
      for (const row of items) {
        const label=element("label","");
        const check=element("input","");
        check.type="checkbox";
        check.checked=draft.has(row.id);
        check.onchange=()=>{
          if (check.checked) draft.add(row.id);
          else draft.delete(row.id);
          summary();
        };
        const name=element("span","");
        name.append(element("strong",row.name),element("small",row.detail));
        label.append(check,name);
        if (!visible.has(row.id)) label.append(element("small","其他结果","elsewhere"));
        list.append(label);
      }
      limit+=items.length;
      if (limit<matching.length) list.append(button("显示更多（剩余 "+(matching.length-limit)+" 项）",more,"loadVolumes"));
      if (!matching.length) list.append(element("p","已选项中没有匹配的书籍。"));
      summary();
    }
    function more(){
      if(!remote)return append(filtered.slice(limit,limit+60));
      return fetchRows();
    }
    async function fetchRows(){
      const controller=transfer=new AbortController();
      const others=other.getAttribute("aria-pressed")==="true";
      const scope=others ? [...chosen].filter(id=>!visible.has(id)) : chosen;
      list.setAttribute("aria-busy","true");
      list.inert=true;
      select.disabled=done.disabled=true;
      try{
        const data=await api("/library/browse/review","POST",{
          draft:payload(scope),query:query.value,offset:limit
        },controller.signal);
        if(transfer!==controller || !dialog.open || token!==account || pick!==remote)return;
        const ids=decode(data.matches);
        // A metadata edit can change search matches without changing file IDs.
        // Never append a shifted page to an old result.
        if(limit && (ids.length!==matching.length || ids.some((id,i)=>id!==matching[i]))){
          draw();
          return;
        }
        matching=ids;
        append(data.rows);
      }catch(error){
        if(controller.signal.aborted || !dialog.open || account!==token || pick!==remote)return;
        if(error.status===409){
          conflict();
          notice(error.message,true);
          return;
        }
        list.querySelector(".loadVolumes")?.remove();
        message.textContent="核对失败，已保留选择。";
        list.append(button("加载失败，点此重试",more,"loadVolumes"));
      }finally{
        if(transfer===controller){
          transfer=null;
          list.removeAttribute("aria-busy");
          list.inert=false;
          done.disabled=false;
        }
      }
    }
    function draw(delay=0) {
      transfer?.abort();
      transfer=null;
      clearTimeout(timer);
      list.replaceChildren();
      list.scrollTop=0;
      limit=0;
      if(remote){
        matching=[];
        select.disabled=done.disabled=true;
        list.setAttribute("aria-busy","true");
        message.textContent="正在核对 "+chosen.size+" 项…";
        timer=setTimeout(fetchRows,delay);
        return;
      }
      const key=normalize(query.value), number=key.match(/^第?(\d+)[话話回]?$/);
      const others=other.getAttribute("aria-pressed")==="true";
      filtered=rows.filter(r=>(!others || r.other) &&
        (number && r.number!=null ? r.number===Number(number[1]) : r.key.includes(key)));
      matching=filtered.map(row=>row.id);
      more();
    }
    query.oninput=()=>draw(160);
    dialog.replaceChildren(head,filters,list,bottom);
    draw();
    dialog.showModal();
  }

  // Changes stay local to the dialog until confirmation, including Escape.
  function issues(title,chapters,recent) {
    const dialog=$("pickIssues"), local=new Set();
    const ids=new Set(chapters.map(c=>c.book.id));
    if (active) for (const id of ids) if (chosen.has(slot(id))) local.add(id);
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
      for (const id of ids) chosen.delete(slot(id));
      change([...local].map(slot),true);
    },"primary");
    const clear=button("清空",()=>{local.clear();render();},"quiet");
    bar.append(total,clear,submit);
    const at=chapters.find(c=>c.index>=recent.index) ?? chapters.at(-1);
    let page=Math.max(0,comicIssueRanges(chapters).findIndex(g=>g.entries.includes(at)));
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
      const groups=comicIssueRanges(list);
      nav.hidden=groups.length<2;
      range.textContent=groups[page]?.label ?? "";
      back.disabled=!page;
      next.disabled=page+1>=groups.length;
      grid.replaceChildren();
      grid.scrollTop=0;
      if (!list.length) grid.append(element("p","没有匹配的分话。","empty"));
      for (const c of groups[page]?.entries ?? []) {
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
  function toggle(bookId) {
    const id=slot(bookId);
    if (visible.has(id)) change([id],!chosen.has(id));
  }
  function markIssues(host) {
    for (const b of host.querySelectorAll("button[data-choose]"))
      b.setAttribute("aria-pressed",String(chosen.has(slot(b.dataset.choose))));
  }
  return {init,reset,browse,issues,controls,card,update,toggle,markIssues,
    conflict,returnFromPicker,get revision(){return pick?.revision;},
    prepare(works,pagePick){
      tiles.clear();visible.clear();
      if(!active)return;
      pick=pagePick || null;
      if(pick)for(const id of decode(pick.matches))visible.add(id);
      else for(const w of works)for(const id of selectable(w).ids)visible.add(id);
    },get active(){return active;}};
})();
