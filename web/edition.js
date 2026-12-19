"use strict";

let editionView;
const scalarCount = value => Array.from(value).filter(c => !/\p{White_Space}/u.test(c)).length;
function scalarOffset(text, compact) {
  let offset = 0;
  for (const char of text) {
    if (!/\p{White_Space}/u.test(char) && compact-- === 0) return offset;
    offset++;
  }
  return Math.max(0,offset-1);
}

function editionLocation(view) {
  return {path:view.path, index:view.sections.indexOf(view.section), at:view.at && {...view.at}, x:view.frame.contentWindow.scrollX,
    y:view.frame.contentWindow.scrollY};
}

function lastAt(items, value, key) {
  let low = 0, high = items.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (key(items[mid]) <= value) low = mid + 1;
    else high = mid;
  }
  return Math.max(0,low-1);
}

async function indexedText(view, page) {
  if (page === view.state.page) return view.state.text;
  if (!view.cache.has(page)) {
    if (view.cache.size >= 12) view.cache.clear();
    const text = await view.adapter.text(page);
    view.cache.set(page,text);
  }
  return view.cache.get(page);
}

function scrollToCompact(view, compact) {
  if(view.pager?.place(compact))return;
  const at=view.textMap.character(compact);
  const range=at && view.textMap.displayRange(...at);
  if (!range) return;
  if (range.collapsed) {
    // A hidden locator still scrolls to the adjoining visible text.
    const node=range.startContainer, offset=range.startOffset;
    if (offset<node.length) range.setEnd(node,offset+(node.data.codePointAt(offset)>0xffff ? 2 : 1));
    else if (offset>0) range.setStart(node,offset-(/^[\uDC00-\uDFFF]$/u.test(node.data[offset-1]) ? 2 : 1));
  }
  const rect = range.getBoundingClientRect();
  const vertical = view.frame.contentWindow.getComputedStyle(range.startContainer.parentElement).writingMode.startsWith("vertical");
  view.frame.contentWindow.scrollBy(vertical ? rect.right-view.frame.clientWidth+20 : 0,rect.top-18);
}

function compactPoint(view,node,offset) {
  return view.textMap.compactAt(view.textMap.rawPoint(node,offset));
}

async function paintEditionNotes(view) {
  await Promise.all((view.sheets || []).filter(s=>s.textMap).map(s=>paintSheetNotes(view,s)));
}

async function paintSheetNotes(view,sheet) {
  const {doc,section,textMap}=sheet, win=doc.defaultView, epoch=view.epoch;
  if (!win.CSS?.highlights || !section?.starts.length) return;
  const groups = new Map();
  for await (const items of view.adapter.notes(section)) {
    if(view!==editionView || view.epoch!==epoch) return;
    for(const item of items) {
      if (item.anchor!=="matched" || item.publicationOffset==null) continue;
      const base=section.starts[item.page-section.firstPage]+item.publicationOffset;
      const span=scalarCount(item.quote) ? textMap.originalInterval(base,item.quote) :
        textMap.indexedInterval(Array.from(await indexedText(view,item.page)),section.starts[item.page-section.firstPage],item);
      if (view!==editionView || view.epoch!==epoch) return;
      if (!span) continue;
      const range=textMap.displayRange(span.start,span.end);
      if (!range || range.collapsed) continue;
      if(!groups.has(item.color)) groups.set(item.color,new win.Highlight());
      groups.get(item.color).add(range);
    }
  }
  for(const color of ["amber","green","blue","pink"]){
    const key="reader-note-"+color;
    if(groups.has(color)) win.CSS.highlights.set(key,groups.get(color));
    else win.CSS.highlights.delete(key);
  }
}

function rememberEditionSelection(view) {
  const sel=view.doc.getSelection();
  if(!view.section?.starts.length || !sel?.rangeCount || sel.isCollapsed) return;
  const range=sel.getRangeAt(0);
  const map=view.textMap;
  const a=map.rawPoint(range.startContainer,range.startOffset);
  const b=map.rawPoint(range.endContainer,range.endOffset,true);
  const start=map.compactAt(a), end=map.compactAt(b);
  const quote=a!=null && b>a ? map.raw.slice(a,b) : "";
  view.selection=start!=null && quote && Array.from(quote).length<=4096 ? {start,end,a,b,quote} : null;
  $("editionNote").disabled=!view.selection;
  view.adapter.assist?.buttons();
  $("editionCorrect").disabled=!view.selection || Array.from(quote).length>4000;
}

async function selectedEditionAnchor(view) {
  const selected=view.selection;
  if (!selected) return null;
  const section=view.section, epoch=view.epoch;
  const first=lastAt(section.starts,selected.start,n=>n);
  if(selected.end>selected.start && first!==lastAt(section.starts,selected.end-1,n=>n)) {
    $("editionStatus").textContent="选区跨过文字分页，请分两次保存。"; return null;
  }
  const page=section.firstPage+first;
  const text=await indexedText(view,page), chars=Array.from(text);
  if (view!==editionView || view.epoch!==epoch) return null;
  if (selected.start===selected.end) {
    const gap=view.textMap.gap(selected.start);
    const compact=selected.start-section.starts[first];
    const next=compact===scalarCount(text) ? chars.length : scalarOffset(text,compact);
    let previous=next;
    while(previous>0 && /\p{White_Space}/u.test(chars[previous-1])) previous--;
    if(chars.slice(previous,next).join("")===view.textMap.raw.slice(gap.start,gap.end)) {
      const offset=previous+Array.from(view.textMap.raw.slice(gap.start,selected.a)).length;
      return {book:view.state.book.id,page,offset,endOffset:offset+Array.from(selected.quote).length,quote:selected.quote};
    }
    $("editionStatus").textContent="此处排版空白与文字页不一致，请在文字阅读中选择。";
    return null;
  }
  const leading=selected.quote.match(/^\p{White_Space}*/u)[0], trailing=selected.quote.match(/\p{White_Space}*$/u)[0];
  const offset=scalarOffset(text,selected.start-section.starts[first])-Array.from(leading).length;
  const endOffset=scalarOffset(text,selected.end-1-section.starts[first])+1+Array.from(trailing).length;
  const quote=chars.slice(offset,endOffset).join("");
  if(offset<0 || endOffset>chars.length || !quote.startsWith(leading) || !quote.endsWith(trailing) ||
      squashEditionText(quote)!==squashEditionText(selected.quote)){
    $("editionStatus").textContent="此处排版与文字页的原文不一致，请在文字阅读中选择。";return null;
  }
  return {book:view.state.book.id,page,offset,endOffset,quote};
}

async function annotateEdition() {
  const view=editionView, item=await selectedEditionAnchor(view);
  if(item) await view.adapter.edit(item);
}

async function editEditionText() {
  const view=editionView, item=await selectedEditionAnchor(view);
  if (!item || !view.adapter.correct) return;
  view.draft=item;
  const old=view.state.corrections.items.find(c=>c.page===item.page && c.offset===item.offset && c.endOffset===item.endOffset);
  $("editionOriginal").textContent=item.quote;
  $("editionReplacement").value=old?.replacement ?? "";
  $("editionEditError").textContent="";
  $("editionEditDialog").showModal();
}
async function refreshEditionText(view) {
  const epoch=view.epoch;
  await Promise.all(view.sheets.filter(s=>s.textMap).map(async s=>{
    s.skipped=await s.textMap.apply(view,s.section);
  }));
  if (view!==editionView || view.epoch!==epoch) return;
  updateEditionTextTools(view);
  await paintEditionNotes(view);
  view.pager?.reflow();
}

function updateEditionTextTools(view) {
  const skipped=view.sheets.reduce((total,s)=>total+(s.skipped || 0),0);
  $("editionUnmatched").textContent=skipped ? "当前版面有 "+skipped+" 项选区与排版不符，可在文字阅读中查看。" : "";
  $("editionUndo").disabled=!view.state.corrections?.canUndo;
  view.selection=null;
  $("editionNote").disabled=$("editionCorrect").disabled=true;
}
async function changeEditionText(undo) {
  const view=editionView;
  if (!view?.adapter.correct) return;
  const command=undo ? null : {action:"save",item:{...view.draft,replacement:$("editionReplacement").value}};
  const output=$(undo ? "editionStatus" : "editionEditError");
  const before=view.state.corrections.revision;
  try {
    await flushEdition(view);
    await view.adapter.correct(command);
    if (view!==editionView) return;
    await refreshEditionText(view);
    $("editionEditDialog").close();
    $("editionStatus").textContent=undo ? "已撤销上一次正文修改。" : "已保存个人正文。";
  } catch(e) {
    if (view!==editionView) return;
    if (view.state.corrections.revision!==before) await refreshEditionText(view);
    output.textContent=e.message;
  }
}

function viewportPosition(view) {
  if(view.pager)return view.pager.location();
  const w = view.frame.clientWidth, h = view.frame.clientHeight, doc = view.doc;
  const vertical = view.frame.contentWindow.getComputedStyle(doc.body).writingMode.startsWith("vertical");
  const xs = vertical ? [.95,.85,.7,.5,.25] : [.05,.12,.25,.5,.75];
  for (const y of [.06,.12,.23,.4,.6]) for (const x of xs) {
    const pos = doc.caretPositionFromPoint?.(w*x,h*y);
    const range = !pos && doc.caretRangeFromPoint?.(w*x,h*y);
    const node = pos?.offsetNode || range?.startContainer;
    if (!node || !view.textMap.nodes.has(node)) continue;
    return compactPoint(view,node,pos?.offset ?? range.startOffset);
  }
  return null;
}

function editionProgress(page, offset, text) {
  const fraction=bookNavigator.fractionAt(page,offset,Array.from(text).length);
  $("editionProgressLabel").hidden=fraction==null;
  if(fraction==null) return;
  const percent=(100*fraction).toFixed(1);
  $("editionProgress").value=percent;
  $("editionPercent").textContent=Number(percent)+"%";
}

function editionTheme(view) {
  const select=$("editionTheme");
  const colors={paper:["#fffdf8","#252923"],warm:["#f3e5c9","#413526"],green:["#e1ebde","#233c30"],night:["#1b201f","#e0e5db"]};
  const theme=localStorage.getItem("reader.edition.theme");
  const palette=Object.hasOwn(colors,theme)?colors[theme]:null;
  select.value=palette ? theme : "original";
  $("editionThemeLabel").hidden=view.fixed || !view.section?.starts.length;
  const surface=$("editionStage").style;
  surface.removeProperty("background-color");
  if($("editionThemeLabel").hidden) return;
  if(palette)surface.backgroundColor=palette[0];
  const doc=view.doc;
  const previous=view.themeSheet;
  doc.adoptedStyleSheets=doc.adoptedStyleSheets.filter(sheet=>sheet!==previous);
  if(!palette) return;
  const sheet=new doc.defaultView.CSSStyleSheet();
  const [bg,fg]=palette;
  sheet.replaceSync(`html,body{background-color:${bg}!important;color:${fg}!important} body :where(p,div,section,article,aside,blockquote,span,li,h1,h2,h3,h4,h5,h6,em,strong){background-color:transparent!important;color:${fg}!important} a,a:visited{color:${fg}!important;text-decoration:underline}`);
  doc.adoptedStyleSheets=[...doc.adoptedStyleSheets,sheet];
  view.themeSheet=sheet;
}

function warnEdition(view, message) {
  if(view!==editionView)return;
  $("editionStatus").textContent=message;
  $("editionWarning").textContent=message;
}

async function saveEditionPosition(view,page,offset) {
  if(view.conflict)return;
  try { await view.adapter.save(page,offset); }
  catch(error) {
    view.conflict=true;
    warnEdition(view,"进度未保存，请重开本书核对位置。"+error.message);
  }
}

function recordEdition(view, compact) {
  if (compact == null || !view.section?.starts.length) return Promise.resolve();
  const section = view.section, epoch = view.epoch;
  const write = async () => {
    if (editionView !== view || view.epoch!==epoch) return;
    const i = lastAt(section.starts,compact,n=>n);
    const page = section.firstPage + i;
    const text = await indexedText(view,page);
    if (editionView !== view || view.epoch!==epoch) return;
    const offset = scalarOffset(text,compact-section.starts[i]);
    await saveEditionPosition(view,page,offset);
    view.at = {page,offset};
    editionProgress(page,offset,text);
    $("editionStatus").textContent = positionLabel(page,offset);
  };
  view.pending = view.pending.then(write).catch(e => {
    if (view!==editionView) return;
    view.conflict = true;
    warnEdition(view,e.message);
  });
  return view.pending;
}

function trackEdition(view) {
  const win = view.frame.contentWindow;
  const current = () => editionView===view && view.frame?.contentWindow===win;
  view.doc.addEventListener("selectionchange",()=>{if(current()) rememberEditionSelection(view);});
  win.addEventListener("scroll", () => {
    if (!current() || (view.pager && !view.pager.onScroll())) return;
    view.navChoice=-1;
    globalThis.document.dispatchEvent(new Event("reader-edition-activity"));
    clearTimeout(view.timer);
    view.timer = setTimeout(() => {
      view.timer = null;
      if (current()) recordEdition(view,viewportPosition(view));
    },260);
  },{passive:true});
  view.doc.addEventListener("click", event => {
    if (!current()) return;
    if(view.pager && $("editionDialog").classList.contains("editionOptionsOpen")){
      hideEditionPanel();event.preventDefault();return;
    }
    const link = event.target.closest("a[data-reader-document]");
    if (link) {
      event.preventDefault();
      action(async () => {
        await flushEdition(view);
        await recordEdition(view,compactPoint(view,link,0));
        view.history.push(editionLocation(view));
        if(view.history.length>64) view.history.shift();
        await displayEdition(view,{path:link.dataset.readerDocument,fragment:link.dataset.readerFragment});
      });
      return;
    }
    const img = event.target.closest("img");
    if (img) {
      $("zoomImage").src = img.currentSrc;
      $("zoomImage").alt = img.alt || "书内插图";
      setEditionImageWidth(false);
      $("editionZoom").showModal();
      return;
    }
    const sel=view.doc.getSelection();
    if (sel?.anchorNode && view.textMap.nodes.has(sel.anchorNode))
      recordEdition(view,compactPoint(view,sel.anchorNode,sel.anchorOffset));
  });
}

async function flushEdition(view) {
  if (view.timer != null) {
    clearTimeout(view.timer);
    view.timer=null;
    await recordEdition(view,viewportPosition(view));
  }
  await view.pending;
}

async function displayEdition(view, destination) {
  const epoch = ++view.epoch;
  const section=destination.index!=null ? view.sections[destination.index] : view.sections.find(s=>s.path===destination.path);
  const index=view.sections.indexOf(section);
  let sheets;
  try {sheets=await prepareEditionGroup(view,destination,section,index);}
  catch(e){
    if(view!==editionView || epoch!==view.epoch)return;
    $("editionToc").selectedIndex=view.sections.indexOf(view.section);warnEdition(view,e.message);throw e;
  }
  if(view!==editionView || view.epoch!==epoch){sheets.forEach(s=>s.sheet.remove());return;}
  if(!view.conflict)$("editionWarning").textContent="";
  view.selection=null;$("editionNote").disabled=true;$("editionAi").disabled=true;$("editionSummary").hidden=true;
  if(view.path && view.section!==section) {
    $("editionDialog").classList.remove("editionOptionsOpen");
    $("editionOptions").setAttribute("aria-expanded","false");
  }
  view.navChoice=destination.navIndex ?? (destination.fragment ? view.toc?.findIndex(e=>e.path===destination.path && e.fragment===destination.fragment) : -1);
  view.path=destination.path;view.section=section;
  view.pager?.close();view.pager=null;
  mountEditionSheets(view,sheets,index);
  arrangeEditionTools(!view.fixed && !section?.visual && !section?.media && !view.imageOnly);
  fitEditionDialog();
  $("editionProgressLabel").hidden=true;
  editionTheme(view);
  const {frame,doc}=view;
  $("editionToc").selectedIndex = index;
  $("editionPrev").disabled = sheets[0].index<=0;
  $("editionNext").disabled = index<0 || sheets.at(-1).index+1>=view.sections.length;
  $("prev").disabled = $("editionPrev").disabled;
  $("next").disabled = $("editionNext").disabled;
  $("editionNav").selectedIndex = 0;
  $("editionReturn").hidden = !view.history.length;
  if (section?.visual || view.imageOnly || section?.media) {
    view.textMap=null;
    $("editionAi").hidden=true;
    $("editionNote").hidden=$("editionCorrect").hidden=$("editionUndo").hidden=true;
    $("editionUnmatched").textContent="";
    if(section?.starts.length) {
      await saveEditionPosition(view,section.firstPage,0);
      view.at={page:section.firstPage,offset:0};
    }
    $("editionStatus").textContent=sheets.length===2
      ? "图页 "+(sheets[0].index+1)+"–"+(sheets[1].index+1)+" / "+view.sections.length+" · 当前第 "+(index+1)+" 页"
      : "图页 "+(index+1)+" / "+view.sections.length+(sheets[0].warning?" · "+sheets[0].warning:"");
    return;
  }
  $("editionNote").hidden=false;view.adapter.assist?.buttons();
  $("editionCorrect").hidden=$("editionUndo").hidden=!view.adapter.correct;
  view.textMap=sheets.find(s=>s.index===index).textMap;
  updateEditionTextTools(view);
  if (editionView!==view || view.epoch!==epoch) return;
  if(!view.fixed){
    $("editionProgressLabel").hidden=!section?.starts.length;
    view.pager=editionPager(view);
    doc.addEventListener("keydown",editionScreenKey);
  }
  const fragment = destination.fragment && doc.getElementById(destination.fragment);
  if (fragment) {
    fragment.scrollIntoView({block:"start"});
    if(destination.at){
      const {page,offset}=destination.at;
      await saveEditionPosition(view,page,offset);view.at={page,offset};
      editionProgress(page,offset,await indexedText(view,page));
    }else await recordEdition(view,compactPoint(view,fragment,0));
  } else if (destination.fragment && !destination.at) {
    warnEdition(view,"此引用的书内锚点未找到。");
  } else if (destination.lastScreen && view.pager && view.section?.starts.length) {
    view.pager.last();
    await recordEdition(view,view.pager.location() ?? 0);
  } else if (destination.at && view.section?.starts.length) {
    const {page,offset}=destination.at;
    const text=await indexedText(view,page);
    const compact=view.section.starts[page-view.section.firstPage]+scalarCount(Array.from(text).slice(0,offset).join(""));
    scrollToCompact(view,compact);
    await saveEditionPosition(view,page,offset);
    view.at={page,offset};
    editionProgress(page,offset,text);
    $("editionStatus").textContent=positionLabel(page,offset);
  } else if (view.section?.starts.length) {
    await recordEdition(view,0);
  } else $("editionStatus").textContent="附页";
  if (destination.x!=null) frame.contentWindow.scrollTo(destination.x,destination.y);
  // Wait for the programmatic jump before tracking user scrolls.
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  if (editionView===view && view.epoch===epoch) {
    view.pager?.sync();
    view.pager?.snapshot();
    trackEdition(view);
  }
}

async function openEdition(requested) {
  const state=reading;
  if(!publicationFormat(state?.book.format)) return;
  stopSpeech();
  await state.progressWrite;
  const data=await api("/books/"+state.book.id+"/edition","POST");
  const at=requested || {page:state.savedPage ?? state.page,offset:state.savedOffset ?? 0};
  await showEdition(state, data, at, {
    text: async page => (await api("/books/"+state.book.id+"/pages/"+page)).text,
    source: path => data.root + path.split("/").map(encodeURIComponent).join("/"),
    save: (page,offset) => saveReadingPosition(state,page,offset),
    edit: editNote, assist: readingAssist,
    correct: state.corrections ? correctionEditor.change : null,
    async *notes(section) {
      const params=new URLSearchParams({book:state.book.id,fromPage:section.firstPage,throughPage:section.firstPage+section.starts.length-1});
      let batch;
      do {
        batch=await api("/me/annotations?"+params);
        yield batch.items;
        if(batch.next) params.set("before",batch.next);
      } while(batch.next);
    },
    close: async view => {
      if(view.conflict) return openBook(state.book);
      if(state.imagePublication) return drawPage(await readAnnotatedPage(state,view.at.page),view.at.offset,null);
      return turn(view.at.page,view.at.offset);
    },
    editor: $("noteEditor"),
  });
}

async function showEdition(state, data, at, adapter) {
  const section=data.sections.find(s=>at.page>=s.firstPage && at.page<s.firstPage+s.starts.length);
  if(!section) throw Error("此位置没有对应的出版章节");
  const view={state,...data,adapter,originalPrev:$("prev").disabled,originalNext:$("next").disabled,history:[],pending:Promise.resolve(),epoch:0,cache:new Map(),at};
  editionView=view;
  $("editionDialog").classList.remove("editionOptionsOpen");
  $("editionOptions").setAttribute("aria-expanded","false");
  view.orientation=matchMedia("(orientation: landscape)");
  $("editionSpread").value=localStorage.getItem("reader-edition-spread") || "auto";
  view.reorient=()=>{if(view===editionView && view.section && view.spreads) {
    const old=editionLocation(view);
    const expected=editionGroup(view,old.index);
    if(expected.length!==view.sheets.length || expected.some((s,i)=>s.side!==view.sheets[i].side || s.index!==view.sheets[i].index))
      flushEdition(view).then(()=>displayEdition(view,old)).catch(e=>{if(editionView===view)$("editionStatus").textContent=e.message;});
  }};
  view.orientation.addEventListener("change",view.reorient);
  $("editionToc").replaceChildren(...data.sections.map((s,i)=>new Option(s.title,String(i))));
  $("editionNavLabel").hidden=!data.toc?.length;
  $("editionNav").replaceChildren(new Option("选择目录条目",""),...(data.toc||[]).map((entry,i)=>
    new Option("　".repeat(Math.min(entry.depth,8))+entry.title,String(i))));
  $("editionCorrect").hidden=$("editionUndo").hidden=!adapter.correct;
  $("editionClose").textContent=data.sections.some(s=>s.visual) ? "返回阅读工具" : "返回文字阅读";
  $("editionDialog").showModal();
  fitEditionDialog();
  try { await displayEdition(view,{path:section.path,index:view.sections.indexOf(section),at}); }
  catch(e){discardEdition();throw e;}
}

async function moveEdition(step,byScreen=false) {
  const view=editionView;
  const edge=step>0 ? view?.sheets?.at(-1) : view?.sheets?.[0];
  const section=edge && view.sections[edge.index+step];
  if (!section) return;
  await flushEdition(view);
  await displayEdition(view,{path:section.path,index:view.sections.indexOf(section),lastScreen:byScreen && step<0});
}

function discardEdition() {
  readingGestures.editionClosed();
  if (editionView) {
    clearTimeout(editionView.timer);
    editionView.resize?.disconnect();
    editionView.pager?.close();
    arrangeEditionTools(false);
    editionView.orientation?.removeEventListener("change",editionView.reorient);
    editionView.adapter.release?.();
    $("prev").disabled=editionView.originalPrev;
    $("next").disabled=editionView.originalNext;
  }
  editionView=null;
  for (const id of ["editionEditDialog","editionZoom","editionDialog"]) if ($(id).open) $(id).close();
  $("editionStage").replaceChildren();
  $("zoomImage").removeAttribute("src");
}

async function closeEdition() {
  const view=editionView;
  if (!view) return;
  await flushEdition(view);
  discardEdition();
  await view.adapter.close(view);
}

async function editionBack() {
  if ($("editionEditDialog").open) return $("editionEditDialog").close();
  if (editionView?.adapter.editor.open) return editionView.adapter.editor.close();
  if ($("editionZoom").open) return $("editionZoom").close();
  const view=editionView;
  if (!view.history.length) return closeEdition();
  await flushEdition(view);
  await displayEdition(view,view.history.pop());
}

function setEditionImageWidth(wide){
  $("editionZoom").classList.toggle("zoomWide",wide);
  $("zoomWidth").textContent=wide?"适合屏幕":"按宽查看";
  $("zoomViewport").scrollTop=0;
}

function initEdition(open = openEdition) {
  $("editionDialogs").innerHTML = `
    <dialog id="editionDialog" aria-label="出版排版">
    <div id="editionTools"><div class="editionBar"><button id="editionClose">返回文字阅读</button><button id="editionReturn" hidden>返回引用处</button>
    <label class="editionSection">出版章节<select id="editionToc" aria-label="出版章节"></select></label>
    <label id="editionThemeLabel" hidden>出版阅读主题<select id="editionTheme"><option value="original">原书配色</option><option value="paper">纸白</option><option value="warm">暖纸</option><option value="green">豆绿</option><option value="night">夜读</option></select></label>
    <label id="editionNavLabel" hidden>书内目录<select id="editionNav"></select></label></div>
    <div class="editionBar"><label id="editionSpreadLabel" hidden>页面排列<select id="editionSpread"><option value="auto">随原书与屏幕</option><option value="single">单页</option><option value="double">双页</option></select></label><button id="editionCompanion" hidden></button><label id="editionFitLabel" hidden>图页适配<select id="editionFit"><option value="page">整页</option><option value="width">适宽</option></select></label><label id="editionDirectionLabel" hidden>翻页方向<select id="editionDirection"><option value="book">随原书</option><option value="ltr">从左到右</option><option value="rtl">从右到左</option></select></label></div></div>
    <button id="exitEditionFocus" class="focusExit" type="button">退出专注</button>
    <div id="editionWarning" role="alert"></div>
    <div id="editionStage"></div>
    <label id="editionProgressLabel" hidden>全书进度 <output id="editionPercent"></output><input id="editionProgress" aria-label="出版排版全书进度" type="range" min="0" max="100" step="0.1"></label>
    <div id="editionScreenBar"><button id="editionScreenPrev" type="button" aria-label="上一屏">‹</button><button id="editionScreenNext" type="button" aria-label="下一屏">›</button></div>
    <div class="editionBar editionFooter" id="editionActions"><button id="enterEditionFocus" type="button">专注阅读</button><button id="editionOptions" aria-controls="editionTools" aria-expanded="false">目录与排版</button><button id="editionPrev">上一节</button><button id="editionSummary" hidden>总结当前章节</button><button id="editionAi" hidden disabled>询问选区</button><button id="editionNote" disabled>为选区写批注</button><button id="editionCorrect" disabled>纠正选区</button><button id="editionUndo" disabled>撤销纠错</button><span id="editionUnmatched"></span><span role="status" id="editionStatus"></span><button id="editionNext">下一节</button></div>
    </dialog>
    <dialog id="editionEditDialog" aria-label="个人正文纠错">
    <p>选区原文</p><blockquote id="editionOriginal"></blockquote>
    <label>替换文字（留空隐藏）<textarea id="editionReplacement" rows="3"></textarea></label>
    <p role="alert" id="editionEditError"></p><button id="editionSave">保存修改</button><button id="editionCancel">取消</button></dialog>
    <dialog id="editionZoom" aria-label="插图">
      <div class="editionBar"><button id="zoomClose">关闭插图</button><button id="zoomWidth">按宽查看</button></div>
      <div id="zoomViewport" tabindex="0" role="region" aria-label="插图内容"><img id="zoomImage" alt=""></div>
    </dialog>
  `;
  readingGestures.editionControls();
  restoreReadingTheme("reader.edition.theme",()=>{if(editionView?.doc) editionTheme(editionView);});
  $("editionTheme").onchange=()=>{
    rememberReadingTheme("reader.edition.theme",$("editionTheme").value);
    editionTheme(editionView);
  };
  $("editionProgress").onchange=()=>action(async()=>{
    const view=editionView, at=bookNavigator.target(Number($("editionProgress").value)/100);
    if(!at) return;
    const index=view.sections.findIndex(s=>at.page>=s.firstPage && at.page<s.firstPage+s.starts.length);
    if(index<0) return;
    await flushEdition(view);
    const offset=at.pageFraction==null ? at.offset : Math.round(at.pageFraction*Math.max(0,Array.from(await indexedText(view,at.page)).length-1));
    await displayEdition(view,{path:view.sections[index].path,index,at:{page:at.page,offset}});
  });
  $("editionScreenPrev").onclick=()=>action(()=>turnEditionScreen(-1));
  $("editionScreenNext").onclick=()=>action(()=>turnEditionScreen(1));
  window.addEventListener("resize",fitEditionDialog);
  window.visualViewport?.addEventListener("resize",fitEditionDialog);
  window.visualViewport?.addEventListener("scroll",fitEditionDialog);
  $("editionDialog").addEventListener("keydown",editionScreenKey);
  $("editionDialog").addEventListener("click",event=>{
    if(!editionView?.pager || event.target.closest("#editionOptions"))return;
    if(event.target.closest("#editionActions"))return;
    hideEditionPanel();
  });
  $("editionOptions").onclick=()=>{
    const open=$("editionDialog").classList.toggle("editionOptionsOpen");
    $("editionOptions").setAttribute("aria-expanded",String(open));
  };
  $("editionSpread").onchange=()=>action(async()=>{
    const view=editionView, preference=$("editionSpread").value;
    await flushEdition(view);
    try {await displayEdition(view,editionLocation(view));localStorage.setItem("reader-edition-spread",preference);}
    catch(e){$("editionSpread").value=localStorage.getItem("reader-edition-spread") || "auto";throw e;}
  });
  $("editionFit").onchange=()=>editionView?.fit?.();
  $("openEdition").onclick=()=>action(()=>open());
  $("editionCorrect").onclick=()=>action(editEditionText);
  $("editionSave").onclick=()=>action(()=>changeEditionText(false));
  $("editionUndo").onclick=()=>action(()=>changeEditionText(true));
  $("editionCancel").onclick=()=>$("editionEditDialog").close();
  $("editionSummary").onclick=()=>action(async()=>{
    const view=editionView;if(!view?.adapter.assist || !view.section?.starts.length)return;
    await flushEdition(view);
    if(editionView!==view)return;
    if(!view.toc?.length)return view.adapter.assist.chapter(view.at);
    const explicit=view.navChoice>=0 ? view.navChoice : null;
    const current=explicit===null ? currentChapter(view.state,view.at.page,view.at.offset) : null;
    const index=explicit??current?.publicationEntry;
    if(current && index===view.toc.length)return view.adapter.assist.chapter(view.at,current);
    const entry=view.toc[index];
    if(!entry?.at || !entry.end){$("editionStatus").textContent="此处的出版目录边界无法核实，可选择原文使用选区辅助。";return;}
    return view.adapter.assist.chapter(entry.at,{...entry.at,title:entry.title,publicationEntry:index});
  });
  $("editionAi").onclick=()=>action(async()=>{const view=editionView;if(view?.adapter.assist)await view.adapter.assist.open(await selectedEditionAnchor(view));});
  $("editionNote").onclick=()=>action(annotateEdition);
  $("editionClose").onclick=()=>action(closeEdition);
  $("editionDialog").addEventListener("keydown",event=>{
    if (!editionView?.fixed || event.target.closest("input,select,textarea") || event.altKey || event.metaKey || event.ctrlKey) return;
    const step=editionSheetStep(editionView,event.key);
    if(step){ event.preventDefault();action(()=>moveEdition(step)); }
  });
  $("editionDialog").oncancel=e=>{e.preventDefault();if(!readingGestures.back())action(closeEdition);};
  $("editionPrev").onclick=()=>action(()=>moveEdition(-1));
  $("editionNext").onclick=()=>action(()=>moveEdition(1));
  $("editionNav").onchange=()=>action(async()=>{
    const view=editionView, entry=view.toc[$("editionNav").value];
    if (!entry) return;
    hideEditionPanel();
    await flushEdition(view);
    view.history.push(editionLocation(view));
    if(view.history.length>64) view.history.shift();
    await displayEdition(view,{...entry,navIndex:view.toc.indexOf(entry)});
  });
  $("editionToc").onchange=()=>action(async()=>{
    const view=editionView, section=view.sections[$("editionToc").selectedIndex];
    await flushEdition(view); await displayEdition(view,{path:section.path,index:view.sections.indexOf(section)});
  });
  $("editionReturn").onclick=()=>action(editionBack);
  $("zoomWidth").onclick=()=>setEditionImageWidth(!$("editionZoom").classList.contains("zoomWide"));
  $("zoomClose").onclick=()=>$("editionZoom").close();
  $("editionZoom").onclose=()=>$("zoomImage").removeAttribute("src");
}
