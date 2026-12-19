"use strict";

function editionSheetStep(view, key) {
  const step = { ArrowLeft: -1, ArrowRight: 1, PageUp: -1, PageDown: 1 }[key];
  if (!step || !view?.fixed || !key.startsWith("Arrow")) return step;
  const choice = $("editionDirection").value;
  return choice === "rtl" || (choice === "book" && view.rtl) ? -step : step;
}
function trackSheetNavigation(view, doc) {
  doc.addEventListener("keydown", (event) => {
    const step = editionSheetStep(view, event.key);
    if (
      !step ||
      view !== editionView ||
      !view.sheets?.some((s) => s.doc === doc) ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    action(() => moveEdition(step));
  });
}

async function prepareEditionSheet(view, section, path) {
  const source = await view.adapter.source(path),
    stage = $("editionStage");
  const sheet = document.createElement("div"),
    frame = document.createElement("iframe");
  sheet.className = "editionPending";
  sheet.append(frame);
  frame.title = section?.title || "出版正文";
  frame.setAttribute("sandbox", "allow-same-origin");
  const raster = section?.media && section.media !== "image/svg+xml";
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("出版章节加载超时")), 20000);
    frame.onload = () => {
      clearTimeout(timer);
      resolve();
    };
    frame.onerror = () => {
      clearTimeout(timer);
      reject(Error("出版章节加载失败"));
    };
  });
  if (raster)
    frame.srcdoc =
      '<!doctype html><html><head><meta name="reader-edition" content="1"></head><body></body></html>';
  else frame.src = source;
  stage.append(sheet);
  try {
    await ready;
    const doc = frame.contentDocument;
    const svg = section?.media === "image/svg+xml";
    if (
      svg
        ? doc?.documentElement?.namespaceURI !== "http://www.w3.org/2000/svg"
        : !doc?.querySelector('meta[name="reader-edition"]')
    )
      throw Error("此章节暂不可用，请重新打开出版排版。");
    const fixed = Boolean(view.imageOnly || section?.fixed);
    let viewport = section?.viewport;
    if (fixed) {
      if (raster) {
        const img = doc.createElement("img");
        img.alt = section.title;
        img.src = source;
        doc.body.style.margin = "0";
        doc.body.append(img);
      }
      const images = Array.from(doc.querySelectorAll("img"));
      const embedded = Array.from(doc.querySelectorAll("svg image"), (node) => {
        const image = new Image(),
          href = node.getAttribute("href");
        if (!href) throw Error("图页引用的图片不可用");
        image.src = new URL(href, doc.baseURI).href;
        return image;
      });
      await Promise.all(
        [...images, ...embedded].map((img) =>
          img.decode().catch(() => {
            throw Error("图页无法解码，请检查原书或重新下载。");
          }),
        ),
      );
      if (!viewport) {
        const svgRoot = svg ? doc.documentElement : doc.querySelector("svg");
        const box = svgRoot?.viewBox?.baseVal;
        if (box?.width > 0 && box.height > 0)
          viewport = [box.width, box.height];
        else {
          const width = Math.max(
            1,
            ...images.map((img) => img.naturalWidth),
            stage.clientWidth,
          );
          frame.style.width = width + "px";
          frame.style.height = "1px";
          const height = Math.max(
            doc.documentElement.scrollHeight,
            doc.body?.scrollHeight || 0,
          );
          viewport =
            images.length === 1 &&
            !section?.viewport &&
            !doc.body?.textContent.trim()
              ? [images[0].naturalWidth, images[0].naturalHeight]
              : [width, Math.max(1, height)];
        }
      }
    }
    return { sheet, frame, doc, fixed, viewport };
  } catch (e) {
    sheet.remove();
    throw e;
  }
}

// Work in spine order. An explicit trailing page closes its spread, including when the leading slot is empty.
function editionGroup(view, selected) {
  const one = (index) => [{ index, side: null }];
  if (!view.spreads || selected < 0 || $("editionSpread").value === "single")
    return one(selected);
  const landscape = view.orientation.matches;
  const leading = view.rtl ? "right" : "left",
    trailing = view.rtl ? "left" : "right";
  let group = [];
  for (let index = 0; index < view.sections.length; index++) {
    const section = view.sections[index],
      rule = view.spreads[index];
    const paired =
      (section.fixed || view.imageOnly) &&
      rule &&
      rule.side !== "center" &&
      rule.policy !== "none" &&
      ($("editionSpread").value === "double" ||
        rule.policy === "both" ||
        landscape);
    if (!paired || (rule.side === leading && group.length)) {
      if (group.some((s) => s.index === selected)) return group;
      group = [];
    }
    if (!paired) {
      if (index === selected) return one(index);
      continue;
    }
    const side =
      rule.side || (group.length || index === 0 ? trailing : leading);
    group.push({ index, side });
    if (side === trailing) {
      if (group.some((s) => s.index === selected)) return group;
      group = [];
    }
  }
  return group.some((s) => s.index === selected) ? group : one(selected);
}

async function prepareEditionGroup(view, destination, section, index) {
  const group = editionGroup(view, index);
  const loaded = await Promise.allSettled(
    group.map(async (slot) => {
      const item = slot.index === index ? section : view.sections[slot.index];
      const prepared = await prepareEditionSheet(
        view,
        item,
        item?.path || destination.path,
      );
      const sheet = { ...prepared, ...slot, section: item };
      try {
        if (!view.imageOnly && !item?.media && !item?.visual) {
          sheet.textMap = new EditionText(sheet.doc);
          sheet.skipped = await sheet.textMap.apply(view, item);
          await Promise.all([
            sheet.doc.fonts.ready,
            paintSheetNotes(view, sheet),
          ]);
        }
        return sheet;
      } catch (e) {
        sheet.sheet.remove();
        throw e;
      }
    }),
  );
  const sheets = loaded
    .filter((r) => r.status === "fulfilled")
    .map((r) => r.value);
  const failure = loaded.find((r) => r.status === "rejected");
  if (failure) {
    const primary = sheets.find((s) => s.index === index);
    if (!view.sheets && primary) {
      primary.side = null;
      primary.warning = "相邻图页加载失败，已单页打开。";
      return [primary];
    }
    for (const item of sheets) item.sheet.remove();
    throw failure.reason;
  }
  return sheets;
}

function mountEditionSheets(view, sheets, index) {
  view.resize?.disconnect();
  const primary = sheets.find((s) => s.index === index),
    stage = $("editionStage");
  const { frame, doc, fixed } = primary;
  view.frame = frame;
  view.doc = doc;
  view.fixed = fixed;
  view.sheets = sheets;
  for (const previous of Array.from(stage.children)) {
    if (
      !sheets.some((s) => s.sheet === previous) &&
      !previous.classList.contains("editionPending")
    )
      previous.remove();
  }
  if (primary.warning) $("editionSpread").value = "single";
  const facing = Boolean(primary.side);
  stage.classList.toggle("editionSpread", facing);
  stage.classList.toggle("fixed", fixed);
  $("editionFitLabel").hidden = $("editionDirectionLabel").hidden = !fixed;
  $("editionSpreadLabel").hidden = !fixed || !view.spreads;
  const companion = sheets.find((s) => s !== primary);
  const focus = () => {
    if (editionView !== view || view.sheets !== sheets || !companion) return;
    action(async () => {
      await flushEdition(view);
      await displayEdition(view, {
        index: companion.index,
        path: view.sections[companion.index].path,
      });
    });
  };
  const focusButton = $("editionCompanion");
  focusButton.hidden = !companion;
  if (companion) {
    focusButton.textContent = "定位到第 " + (companion.index + 1) + " 出版页";
    focusButton.onclick = focus;
    companion.doc.addEventListener("click", (event) => {
      event.preventDefault();
      focus();
    });
  }
  $("editionPrev").textContent = facing
    ? "上一跨页"
    : fixed
      ? "上一页"
      : "上一节";
  $("editionNext").textContent = facing
    ? "下一跨页"
    : fixed
      ? "下一页"
      : "下一节";
  for (const item of sheets) {
    item.sheet.className = fixed ? "editionFixed" : "editionFlow";
    item.sheet.classList.toggle("editionActive", item === primary);
    if (item.side) item.sheet.dataset.side = item.side;
    readingGestures.sheet(view,item);
    if (fixed) {
      item.frame.style.width = item.viewport[0] + "px";
      item.frame.style.height = item.viewport[1] + "px";
      trackSheetNavigation(view, item.doc);
    }
  }
  view.fit = null;
  if (!fixed) return;
  view.fit = () => {
    const slotWidth = stage.clientWidth / (facing ? 2 : 1);
    let height = Math.min(
      ...sheets.map((s) => (slotWidth * s.viewport[1]) / s.viewport[0]),
    );
    if ($("editionFit").value !== "width")
      height = Math.min(height, stage.clientHeight);
    if (height <= 0) return;
    for (const item of sheets) {
      item.scale = height / item.viewport[1];
      item.sheet.style.width = item.viewport[0] * item.scale + "px";
      item.sheet.style.height = height + "px";
      item.frame.style.transform = "scale(" + item.scale + ")";
    }
  };
  view.fit();
  stage.scrollTop = 0;
  view.resize = new ResizeObserver(() => {
    if (view === editionView && view.sheets === sheets) view.fit();
  });
  view.resize.observe(stage);
}

// Coordinates along the book's reading direction, in CSS pixels. Keep
// the publisher's DOM intact: inline links, corrections and note ranges
// continue to refer to the same nodes when the screen changes size.
function editionPager(view) {
  const {doc,frame,textMap}=view;
  const win=doc.defaultView, root=doc.documentElement;
  const scroller=doc.scrollingElement || root;
  const padding=root.style.getPropertyValue("padding-block-end");
  const priority=root.style.getPropertyPriority("padding-block-end");
  let rows=[], vertical, rtl, extent, width, height, originalPadding;
  let anchor=null, settled=null, past=[], pending=0;
  const position=()=>vertical ? (rtl ? -win.scrollX : win.scrollX) : win.scrollY;
  const low=r=>vertical ? (rtl ? width-r.right : r.left) : r.top;
  const high=r=>vertical ? (rtl ? width-r.left : r.right) : r.bottom;
  const matches=()=>editionView===view && view.frame===frame;
  const limit=()=>Math.max(0,vertical ? scroller.scrollWidth-width : scroller.scrollHeight-height);
  const indexAt=y=>{
    let l=0,r=rows.length;
    while(l<r){
      const m=(l+r)>>>1;
      if(rows[m].end<=y+.01)l=m+1;else r=m;
    }
    return l;
  };
  function measure(){
    root.style.setProperty("padding-block-end",padding,priority);
    const writing=win.getComputedStyle(doc.body).writingMode;
    vertical=writing.startsWith("vertical");
    rtl=writing==="vertical-rl";
    width=win.innerWidth;height=win.innerHeight;
    extent=vertical ? width : height;
    originalPadding=parseFloat(win.getComputedStyle(root).paddingBlockEnd)||0;
    const pos=position(), fragments=[], range=doc.createRange();
    function add(rect,node){
      if(!rect.width || !rect.height)return;
      fragments.push({start:low(rect)+pos,end:high(rect)+pos,node});
    }
    for(const run of textMap.visible){
      range.selectNodeContents(run.node);
      for(const rect of range.getClientRects())add(rect,run.node);
    }
    for(const image of doc.querySelectorAll("img,svg"))add(image.getBoundingClientRect(),null);
    fragments.sort((a,b)=>a.start-b.start);
    rows=[];
    for(const part of fragments){
      const last=rows.at(-1);
      if(last && part.start<last.end-.5){
        last.end=Math.max(last.end,part.end);
        if(!last.node || (part.node && (part.node.compareDocumentPosition(last.node)&Node.DOCUMENT_POSITION_FOLLOWING)))
          last.node=part.node;
      }else rows.push(part);
    }
    past=[];
  }
  // A text run can wrap over many lines. Binary search only on the row
  // where we land. DOM offsets count UTF-16, stored positions count scalars.
  function compact(i){
    const row=rows[i];
    if(!row?.node)return null;
    if(row.compact!=null)return row.compact;
    const range=doc.createRange(), node=row.node;
    range.selectNodeContents(node);
    const edge=row.start-position()+.1;
    let l=0,r=node.length;
    while(l<r){
      const mid=(l+r)>>>1;
      range.setEnd(node,mid+1);
      if(high(range.getBoundingClientRect())<=edge)l=mid+1;else r=mid;
    }
    if(l && /[\uDC00-\uDFFF]/.test(node.data[l]))l--;
    return row.compact=compactPoint(view,node,l);
  }
  function visible(){
    const start=indexAt(position());
    for(let i=start;i<rows.length && rows[i].start<position()+extent;i++){
      const at=compact(i);
      if(at!=null)return at;
    }
    return null;
  }
  function update(){
    const pos=position(), edge=pos+extent;
    const cut=rows[indexAt(edge)];
    const hide=cut && cut.start>pos && cut.start<edge && cut.end-cut.start<=extent ?
      Math.ceil(edge-cut.start) : 0;
    frame.style.clipPath=!hide ? "" : vertical ?
      (rtl ? "inset(0 0 0 "+hide+"px)" : "inset(0 "+hide+"px 0 0)") : "inset(0 0 "+hide+"px 0)";
    $("editionScreenPrev").disabled=pos<=1 && $("editionPrev").disabled;
    $("editionScreenNext").disabled=!cut && $("editionNext").disabled;
  }
  function start(i){
    if(!i)return 0;
    const row=rows[i], gap=Math.max(0,row.start-rows[i-1].end);
    return Math.floor(row.start-Math.min(9,gap/2));
  }
  function land(target,at){
    target=Math.max(0,Math.round(target));
    // A short final screen needs enough scroll range to put its first
    // unread line at the top without repeating the preceding paragraphs.
    if(target>limit()){
      const extra=(parseFloat(win.getComputedStyle(root).paddingBlockEnd)||0)-originalPadding;
      root.style.setProperty("padding-block-end",originalPadding+extra+target-limit()+1+"px","important");
    }
    win.scrollTo({left:vertical?(rtl?-target:target):0,top:vertical?0:target,behavior:"instant"});
    settled=position();
    anchor=at ?? visible();
    update();
  }
  function place(at){
    const interval=textMap.character(at);
    const span=interval && textMap.displayRange(...interval);
    const rect=span?.getClientRects()[0];
    if(!rect)return false;
    const i=indexAt(low(rect)+position());
    if(i>=rows.length)return false;
    land(start(i),at);
    return true;
  }
  function endingAt(i){
    let first=i;
    while(first>0 && rows[i].end-start(first-1)<=extent)first--;
    return rows[i].end-start(first)>extent ? Math.ceil(rows[i].end-extent) : start(first);
  }
  function reflow(){
    if(!matches())return;
    const keep=anchor, was=position();
    measure();
    if(keep==null || !place(keep))land(Math.min(was,limit()));
  }
  function sync(){
    if(width!==win.innerWidth || height!==win.innerHeight)reflow();
  }
  function step(n){
    sync();
    const pos=position();
    if(!rows.length || extent<1)return false;
    if(n>0){
      const i=indexAt(pos+extent);
      if(i>=rows.length)return false;
      const target=start(i);
      past.push({pos,anchor});
      if(past.length>64)past.shift();
      land(target>pos+1 ? target : pos+extent);
    }else{
      if(pos<=1)return false;
      const old=past.pop();
      if(old)land(old.pos,old.anchor);
      else{
        const i=indexAt(pos);
        const target=i && rows[i-1].end>pos-extent ? endingAt(i-1) : pos-extent;
        land(target);
      }
    }
    return true;
  }
  measure();
  const observer=new ResizeObserver(sync);
  observer.observe(frame);
  function changed(){
    cancelAnimationFrame(pending);
    pending=requestAnimationFrame(reflow);
  }
  doc.fonts.addEventListener("loadingdone",changed);
  doc.addEventListener("load",changed,true);
  return {step,place,reflow,sync,visible,
    last:()=>{if(rows.length)land(endingAt(rows.length-1));},
    location:()=>anchor ?? visible(),
    direction:n=>rtl?-n:n,
    snapshot(){anchor=visible();settled=position();update();},
    onScroll(){
      if(!matches() || Math.abs(position()-settled)<.75)return false;
      if(width!==win.innerWidth || height!==win.innerHeight){reflow();return false;}
      past=[];anchor=visible();settled=position();update();
      return true;
    },
    close(){
      observer.disconnect();cancelAnimationFrame(pending);
      doc.fonts.removeEventListener("loadingdone",changed);
      doc.removeEventListener("load",changed,true);
    }};
}

// Reuse the same chapter selectors and editing commands in both layouts.
// The compact reader keeps only its navigation and progress bars in flow.
function arrangeEditionTools(flow){
  const dialog=$("editionDialog");
  if(dialog.classList.contains("flowingBook")===flow)return;
  dialog.classList.toggle("flowingBook",flow);
  dialog.classList.remove("editionOptionsOpen");
  const footer=dialog.querySelector(".editionFooter");
  const header=$("editionTools").firstElementChild;
  const options=$("editionOptions"),focus=$("enterEditionFocus");
  options.setAttribute("aria-expanded","false");
  options.setAttribute("aria-controls",flow?"editionActions":"editionTools");
  options.textContent=flow?"工具":"目录与排版";
  focus.textContent=flow?"专注":"专注阅读";
  if(flow){
    header.append(focus,options);
    footer.prepend($("editionThemeLabel"),$("editionNavLabel"));
    $("editionScreenBar").insertBefore($("editionProgressLabel"),$("editionScreenNext"));
    $("editionClose").textContent="文字版";
    $("editionReturn").textContent="返回";
  }else{
    header.append($("editionThemeLabel"),$("editionNavLabel"));
    footer.prepend(focus,options);
    footer.before($("editionProgressLabel"));
    $("editionClose").textContent=editionView?.sections.some(s=>s.visual) ? "返回阅读工具" : "返回文字阅读";
    $("editionReturn").textContent="返回引用处";
  }
}

function fitEditionDialog(){
  const dialog=$("editionDialog");
  if(!dialog?.open)return;
  const v=window.visualViewport;
  const normal=v && v.scale<=1.02 && v.height>0;
  const top=normal?Math.max(0,Math.ceil(v.offsetTop)):0;
  const bottom=normal?Math.min(innerHeight,Math.floor(v.offsetTop+v.height)):innerHeight;
  dialog.style.setProperty("--edition-top",top+"px");
  dialog.style.setProperty("--edition-height",Math.max(1,bottom-top)+"px");
}

function hideEditionPanel(){
  $("editionDialog").classList.remove("editionOptionsOpen");
  $("editionOptions").setAttribute("aria-expanded","false");
}

async function turnEditionScreen(step){
  const view=editionView;
  if(!view || view.doc.getSelection()?.isCollapsed===false)return;
  hideEditionPanel();
  readingGestures.hideTools();
  await flushEdition(view);
  if(editionView!==view)return;
  if(view.pager?.step(step)){
    view.navChoice=-1;
    document.dispatchEvent(new Event("reader-edition-activity"));
    await recordEdition(view,view.pager.location());
    return;
  }
  await moveEdition(step,true);
}

function editionScreenKey(event){
  const view=editionView;
  if(!view?.pager || event.target.closest?.("input,select,textarea,[contenteditable]") ||
     event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.defaultPrevented ||
     document.querySelector("dialog[open]:not(#editionDialog)") || view.doc.getSelection()?.isCollapsed===false)return;
  let n=editionSheetStep(view,event.key);
  if(!n)return;
  if(event.key.startsWith("Arrow"))n=view.pager.direction(n);
  event.preventDefault();
  if(!document.body.hasAttribute("aria-busy"))action(()=>turnEditionScreen(n));
}
