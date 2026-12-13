"use strict";

// The leading edge of the viewport is the reading position. Keep it attached
// to a page while inserting or removing neighbours, including across books.
const comicStrip = (() => {
  let current = null;
  const active = s => !!s && s === current && !!s.account && s.account === stripSource.account();
  const view = () => $("stripView");
  const pages = () => $("stripPages");
  const locationOf = (s, index, page) => ({index, page, book:s.chapters[index].book});
  function neighbor(s, item, dir) {
    let {page,index,book} = item;
    page += dir;
    if (page < (book.firstPage ?? 0) || page >= book.pages) {
      index += dir;
      const other=s.chapters[index]?.book;
      if (!other || !stripSource.adjacent(book,other,dir)) return null;
      page = dir > 0 ? (other.firstPage ?? 0) : other.pages - 1;
    }
    return locationOf(s,index,page);
  }
  function message(text, retry = null) {
    const box = $("stripMessage");
    box.hidden = !text;
    box.firstElementChild.textContent = text;
    $("stripRetry").hidden = !retry;
    $("stripRetry").onclick = retry;
  }
  function errorMessage(s) {
    const issue = s.saveError || s.loadError;
    if (!issue) return message("");
    message(issue.message, issue.retry);
  }
  function disposePdf(doc) {
    if (doc.retired) return;
    doc.retired = true;
    doc.render?.cancel();
    function release() {
      doc.abort.abort();
      doc.task?.destroy().catch(() => {});
    }
    // During range setup PDF.js can receive Terminate before its document
    // manager exists. Finish this handshake before destroying a prefetch.
    if (!doc.task || !doc.opening) return release();
    const timeout = setTimeout(release,8000);
    function finish() {
      clearTimeout(timeout);
      if (!doc.abort.signal.aborted) release();
    }
    doc.opening.then(finish,finish);
  }
  function drop(item) {
    item.node.remove();
    if (item.node.tagName === "CANVAS") item.node.width = item.node.height = 0;
  }
  function cancelRender(s) {
    s.run++;
    s.abort.abort();
    for (const doc of s.docs.values()) disposePdf(doc);
    s.docs.clear();
    for (const item of s.items) drop(item);
    s.items = [];
  }
  function reset() {
    const s = current;
    if (!s) return;
    current = null;
    clearTimeout(s.timer);
    s.resize.disconnect();
    cancelRender(s);
    stripSource.close();
    $("strip").close();
    $("stripIssue").replaceChildren();
    $("stripIssue").onclick = null;
    $("stripTail").textContent = "";
    $("stripTitle").textContent = "";
    message("");
    activityMeter.setBook(null);
    document.title = s.title;
  }

  async function renderPdf(s, item) {
    const {book, page} = item;
    let doc = s.docs.get(book.id);
    if (!doc || doc.error) {
      if (doc) disposePdf(doc);
      doc = {strip:true, state:{book,download:book}, abort:new AbortController()};
      s.docs.set(book.id,doc);
      try {
        doc.opening = stripSource.pdf(doc);
        doc.pdf = await doc.opening;
        doc.opening = null;
        if (doc.retired) return;
        if (doc.pdf.numPages !== book.pages) throw Error("页数已变，请重新扫描书库");
      } catch (e) {
        if (s.docs.get(book.id) === doc) s.docs.delete(book.id);
        disposePdf(doc);
        throw e;
      }
    }
    if (doc.abort.signal.aborted) return;
    const leaf = await doc.pdf.getPage(page + 1);
    if (doc.abort.signal.aborted) return;
    const natural = leaf.getViewport({scale:1});
    const width = Math.min(pages().clientWidth * Math.max(1,devicePixelRatio), 1600);
    const scale = Math.min(width/natural.width, 8192/natural.height,
      Math.sqrt(3200000 / (natural.width * natural.height)));
    const viewport = leaf.getViewport({scale});
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1,Math.round(viewport.width));
    canvas.height = Math.max(1,Math.round(viewport.height));
    canvas.style.aspectRatio = natural.width + " / " + natural.height;
    try {
      doc.render = leaf.render({canvasContext:canvas.getContext("2d"),viewport});
      await doc.render.promise;
      return canvas;
    } finally {
      doc.render = null;
      leaf.cleanup();
    }
  }
  async function render(s,item,run) {
    const {book,page} = item;
    const signal = s.abort.signal;
    if (!s.details.has(book.id)) {
      const detail = await stripSource.position(book,signal);
      if (!active(s) || s.run !== run) return;
      s.details.set(book.id,detail);
    }
    let node;
    if (book.format === "pdf") {
      node = await renderPdf(s,item);
    } else {
      node = (await comicPicture(await stripSource.picture(book,page,signal,s.account))).image;
    }
    if (!active(s) || s.run !== run || !node) return;
    node.setAttribute("aria-label", s.chapters[item.index].label+" · 第 "+(page+1)+" 页");
    node.dataset.page = String(page + 1);
    node.dataset.issue = String(item.index);
    item.node = node;
    return item;
  }
  function info(s, item) {
    const range = $("stripRange");
    range.min = (item.book.firstPage ?? 0) + 1;
    range.max = item.book.pages;
    range.value = item.page + 1;
    $("stripCount").textContent = (item.page + 1) + " / " + item.book.pages;
    showIssue(s,item.index);
    $("stripTitle").textContent = s.name;
    $("stripPaged").disabled = false;
    activityMeter.setBook(item.book.id);
  }
  function same(a,b) {
    return a && b && a.book.id === b.book.id && a.page === b.page && a.imageY === b.imageY;
  }
  // Serialize all writes, including immediate exits, using the revision that
  // was read before the page was shown. Never rebase a conflicting write.
  async function flush(s, keepalive = false) {
    clearTimeout(s.timer);
    if (s.saving) {
      await s.saving;
      if (active(s) && !s.saveError && !same(s.saved,s.at) && s.at) return flush(s,keepalive);
      return;
    }
    if (!active(s) || s.saveError || !s.at || same(s.saved,s.at)) return;
    const at = s.at;
    const detail = s.details.get(at.book.id);
    s.saving = (async () => {
      try {
        const saved = await stripSource.save(at,detail,keepalive,s.saved?.book.id!==at.book.id);
        Object.assign(detail,{...saved,page:at.page,offset:0,imageY:at.imageY});
        at.book.page = at.page;
        s.saved = at;
      } catch (e) {
        if (!active(s)) return;
        s.saveError = {
          message:"进度未保存 · "+e.message,
          retry:e.status === 409 ? null : () => {
            s.saveError = null;
            errorMessage(s);
            flush(s);
          }
        };
        errorMessage(s);
      }
    })();
    await s.saving;
    s.saving = null;
  }
  function locate(s) {
    if (!active(s) || !s.items.length || !$("strip").open) return;
    const top = view().getBoundingClientRect().top;
    const item = s.items.find(it=>it.node.getBoundingClientRect().bottom > top + 0.5) || s.items.at(-1);
    const rect = item.node.getBoundingClientRect();
    const imageY = Math.min(9999, Math.max(0, Math.round(10000*(top-rect.top)/rect.height)));
    const at = {index:item.index,book:item.book,page:item.page,imageY};
    if (!s.at || item.index !== s.at.index || item.page !== s.at.page) info(s,at);
    // A resize or prepend can move the surface by a subpixel. Do not create
    // a new revision (or a conflict on a second device) just for rounding.
    if (s.at && s.at.index === item.index && s.at.page === item.page &&
        Math.abs(s.at.imageY-imageY)*rect.height <= 10000) return;
    const crossing=s.at && s.at.index!==item.index;
    if (crossing) flush(s);
    s.at = at;
    clearTimeout(s.timer);
    if (crossing) flush(s);
    else s.timer = setTimeout(()=>flush(s),340);
  }
  function anchor(s, at) {
    const item = s.items.find(it=>it.index === at.index && it.page === at.page);
    if (!item) return;
    const rect = item.node.getBoundingClientRect();
    const y = Math.min(rect.height-1,rect.height*at.imageY/10000);
    view().scrollTop += rect.top-view().getBoundingClientRect().top + y;
    locate(s);
  }

  // Only one decode at a time. Remove offscreen surfaces and release PDF
  // workers once their chapter leaves the window.
  function prune(s) {
    if (!s.items.length || !s.at) return;
    const index = s.items.findIndex(it => it.index === s.at.index && it.page === s.at.page);
    if (index < 0) return;
    const stable = s.items[index].node;
    const before = stable.getBoundingClientRect().top;
    while (s.items.length > index+8) drop(s.items.pop());
    for (let i=0; i<index-3; i++) drop(s.items.shift());
    view().scrollTop += stable.getBoundingClientRect().top-before;
    for (const [id,doc] of s.docs) {
      if (!s.items.some(it=>it.book.id === id)) {
        disposePdf(doc);
        s.docs.delete(id);
      }
    }
  }
  function pending(s) {
    const box = view().getBoundingClientRect();
    const first = s.items[0], last = s.items.at(-1);
    const forward = neighbor(s,last,1), backward = neighbor(s,first,-1);
    const index = s.items.findIndex(it => it.index === s.at.index && it.page === s.at.page);
    const room = last.node.getBoundingClientRect().bottom-box.bottom;
    if (forward && room < box.height*1.4 && s.items.length-index < 8) return [forward,1];
    if (backward && box.top-first.node.getBoundingClientRect().top < box.height && index<3) return [backward,-1];
    return [];
  }
  async function fill(s) {
    if (!active(s) || s.loading || s.loadError || !s.items.length) return;
    const run = s.run;
    s.loading = true;
    try {
      while (active(s) && s.run===run) {
        prune(s);
        const last=s.items.at(-1);
        $("stripTail").textContent = neighbor(s,last,1) ? "" : stripSource.tail(last.book);
        const [target,dir] = pending(s);
        if (!target) break;
        const item = await render(s,target,run);
        if (!item) break;
        if (dir>0) {
          pages().append(item.node);
          s.items.push(item);
        } else {
          const stable = s.items[0].node;
          const before = stable.getBoundingClientRect().top;
          pages().prepend(item.node);
          s.items.unshift(item);
          view().scrollTop += stable.getBoundingClientRect().top-before;
        }
      }
    } catch (e) {
      if (!active(s) || s.run!==run) return;
      s.loadError = {message:"相邻图页加载失败 · "+e.message,retry:()=>{
        s.loadError = null;
        errorMessage(s);
        fill(s);
      }};
      errorMessage(s);
    } finally {
      if (s.run===run) s.loading = false;
    }
  }
  function showIssue(s,index) {
    const control = $("stripIssue");
    if (!s.group || control.value === String(index) && control.childElementCount) return;
    control.value = String(index);
    stripSource.label(control,s.chapters[index].label);
  }
  async function chooseIssue(s,index) {
    if (!active(s) || s.jumping || s.at?.index===index) return;
    const {book} = s.chapters[index];
    try {
      const detail = s.details.get(book.id) ?? await stripSource.position(book,s.abort.signal);
      if (!active(s)) return;
      s.details.set(book.id,detail);
      await jump(s,index,detail.page,detail.imageY ?? 0);
    } catch(e) {
      if (!active(s)) return;
      s.loadError = {message:"分话加载失败 · "+e.message,retry:()=>chooseIssue(s,index)};
      errorMessage(s);
    }
  }
  async function jump(s, index, page, imageY = 0) {
    if (!active(s) || s.jumping) return;
    const book=s.chapters[index].book;
    if (page<(book.firstPage ?? 0) || page>=book.pages) {
      page=book.firstPage ?? 0;
      imageY=0;
    }
    s.jumping = true;
    await flush(s);
    if (!active(s)) return;
    if (s.saveError) {
      s.jumping = false;
      if (s.at) info(s,s.at);
      return;
    }
    cancelRender(s);
    const run = s.run;
    s.abort = new AbortController();
    s.loading = false;
    s.at = null;
    s.loadError = null;
    showIssue(s,index);
    $("stripPaged").disabled = $("stripRange").disabled = $("stripIssue").disabled = true;
    $("stripCount").textContent = "";
    message("正在载入图页…");
    try {
      const item = await render(s,locationOf(s,index,page),run);
      if (!item) return;
      pages().append(item.node);
      s.items.push(item);
      s.at = {index,page,imageY,book:item.book};
      info(s,s.at);
      anchor(s,s.at);
      $("stripRange").disabled = false;
      errorMessage(s);
      await flush(s);
      fill(s);
    } catch(e) {
      if (!active(s) || s.run!==run) return;
      s.loadError = {message:"图页加载失败 · "+e.message,retry:()=>jump(s,index,page,imageY)};
      errorMessage(s);
    } finally {
      s.jumping = false;
      if (active(s)) $("stripIssue").disabled = false;
    }
  }
  async function leave(paged = false) {
    const s = current;
    if (!active(s) || s.leaving) return;
    s.leaving = true;
    locate(s);
    await flush(s,true);
    if (!active(s)) return;
    const at = s.at, failed = s.saveError;
    reset();
    if (paged && at && !failed) {
      await stripSource.paged(at,s);
    } else {
      await stripSource.shelf();
    }
    if (failed) stripSource.error(failed.message);
  }
  async function open(book, issue, detail, start) {
    const account=stripSource.account();
    if (!account || current || !stripSource.supports(book)) return;
    detail ||= await stripSource.position(book);
    if (current || stripSource.account()!==account) return;
    const group = issue?.group;
    const chapters = group?.chapters || [{book,label:book.title}];
    const index = issue?.index ?? 0;
    const name = group ? group.folder.split("/").at(-1) : book.title;
    const s = current = {
      chapters,group,name,title:document.title,account,run:0,items:[],
      saved:detail.imageY == null || stripSource.local ? null : {index,book,page:detail.page,imageY:detail.imageY},
      docs:new Map(),abort:new AbortController(),details:new Map([[book.id,detail]]),
      resize:new ResizeObserver(()=>{
        if (!active(s) || !s.at) return;
        anchor(s,s.at);
        fill(s);
      })
    };
    stripSource.start();
    comicReader.close();
    document.title = name+" · 家庭书房";
    $("stripTitle").textContent = name;
    $("stripIssue").hidden = !group;
    $("stripIssue").onclick = () => stripSource.run(()=>stripSource.issues({
      group,index:s.at?.index ?? Number($("stripIssue").value),page:s.at?.page ?? null,
      select:i=>chooseIssue(s,i)
    }));
    $("strip").classList.remove("immersive");
    $("strip").showModal();
    s.resize.observe(view());
    await jump(s,index,start?.page ?? detail.page,start?.imageY ?? detail.imageY ?? 0);
    if (active(s) && s.at && !s.saveError && !s.loadError) await stripSource.opened?.(book,detail);
  }
  function checkpoint(){
    if (!current || !current.items.length) return;
    locate(current);
    return flush(current,true);
  }
  function init() {
    $("readStrip").onclick = ()=>stripSource.run(stripSource.fromPage);
    $("stripRange").onchange = e=>jump(current,current.at.index,Number(e.target.value)-1);
    $("stripRange").oninput = e=>{
      $("stripCount").textContent = e.target.value+" / "+e.target.max;
    };
    $("stripBack").onclick = () => stripSource.run(()=>leave());
    $("stripPaged").onclick = () => stripSource.run(()=>leave(true));
    $("strip").onclose = () => {
      if (current && !$("strip").open) leave().catch(e=>stripSource.error(e.message));
    };
    $("strip").oncancel = event => {
      event.preventDefault();
      stripSource.run(()=>leave());
    };
    view().onscroll = ()=>{
      if (!current || current.leaving || !current.items.length) return;
      locate(current);
      fill(current);
    };
    pages().onclick = ()=> {
      $("strip").classList.toggle("immersive");
      view().focus({preventScroll:true});
    };
    window.addEventListener("pagehide",checkpoint);
    document.addEventListener("visibilitychange",()=>{if(document.hidden)checkpoint();});
  }
  return {init,open,reset,checkpoint,supports:stripSource.supports};
})();
