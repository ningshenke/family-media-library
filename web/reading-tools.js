"use strict";

function clearReadingTools() {
  onlineFinder?.reset();
  $("marks").replaceChildren();
  $("bookmarkPreview").textContent = "";
  $("bookMarks").open = $("findText").open = false;
}

function checkBookmarkQuote(text, target) {
  if (!target?.quote) return;
  const actual = Array.from(text)
    .slice(target.offset, target.offset + Array.from(target.quote).length)
    .join("");
  if (actual !== target.quote)
    throw Error("书签附近的正文已变化，无法确认原文位置。");
}

function renderPassage(result, offset, target, scroll = true) {
  reading.passage = { result, offset, target };
  const article = $("text");
  const projection = reading.projection;
  article.readerProjection = projection;
  const chars = Array.from(projection.text);
  const hit = target?.start ? target : null;
  reading.activeHit = hit;
  let start = offset;
  let end = offset;
  if (hit) {
    start = result.page === hit.start.page ? hit.displayStart?.offset ?? projection.view(hit.start.offset) : 0;
    end = result.page === hit.end.page ? hit.displayEnd?.offset ?? projection.view(hit.end.offset,true) : chars.length;
  } else if (target?.viewRange) {
    ({start,end} = target.viewRange);
  } else {
    end = projection.view(offset+(target?.quote ? Array.from(target.quote).length : Number(offset>0)),true);
    start = projection.view(offset);
  }
  if (end > start) {
    const focus = element(
      "mark",
      chars.slice(start, end).join(""),
      target?.resume ? "passageFocus resumePoint" : "passageFocus",
    );
    article.replaceChildren(
      document.createTextNode(chars.slice(0, start).join("")),
      focus,
      document.createTextNode(chars.slice(end).join("")),
    );
  } else {
    article.textContent = projection.text;
  }
  paintNotes(article);
  bookNavigator.decorate(result.page);
  if (scroll) positionPassage(target);
  restorePdfFigures();
}

function positionPassage(target) {
  const active=$("text").querySelector(".passageFocus");
  if(active)active.scrollIntoView({block:target?.resume?"start":"center"});
  else positionReadingStart();
}

function chapterPicker(chapters, picker, controls, page, preview) {
  const size = 100;
  const grouped = chapters.length > size * 2;
  const group = document.createElement("select");
  const groupLabel = element("label", "章节范围");
  const filter = document.createElement("input");
  filter.type = "search";
  filter.placeholder = "章名或目录序号";
  const filterLabel = element("label", "查找章节");
  filterLabel.append(filter);
  groupLabel.append(group);
  controls.replaceChildren(filterLabel, groupLabel);
  controls.hidden = !grouped;

  let matches = chapters;
  let start = -1;
  function ranges() {
    const options = [];
    for (let i = 0; i < matches.length; i += size) {
      options.push(new Option((i + 1) + "–" + Math.min(i + size, matches.length), String(i)));
    }
    group.replaceChildren(...options);
    groupLabel.hidden = matches.length <= size;
    start = -1;
  }
  function render(first) {
    if (start === first) return;
    start = first;
    const visible = grouped ? matches.slice(first, first + size) : matches;
    const options = visible.map(ch => new Option(ch.title, chapterValue(ch.page, ch.offset)));
    if (!options.length || (grouped && !preview)) {
      const prompt = new Option(options.length ? "选择章节" : "没有匹配章节", "");
      prompt.disabled = true;
      options.unshift(prompt);
    }
    picker.replaceChildren(...options);
    picker.selectedIndex = 0;
    group.value = String(first);
  }
  group.onchange = () => render(Number(group.value));
  filter.oninput = () => {
    const term = filter.value.trim().toLocaleLowerCase();
    if (/^[0-9]+$/.test(term)) {
      const chapter = chapters[Number(term) - 1];
      matches = chapter ? [chapter] : [];
    } else {
      matches = term ? chapters.filter(ch => ch.title.toLocaleLowerCase().includes(term)) : chapters;
    }
    ranges();
    render(0);
  };
  function selectPage(target, offset = 0) {
    let index = matches.findIndex(ch => ch.page === target && (ch.offset || 0) === offset);
    if (index < 0 && matches !== chapters) {
      filter.value = "";
      matches = chapters;
      ranges();
      index = matches.findIndex(ch => ch.page === target && (ch.offset || 0) === offset);
    }
    render(grouped && index >= 0 ? Math.floor(index / size) * size : 0);
    picker.value = chapterValue(target, offset);
    if (preview && picker.selectedIndex < 0) picker.selectedIndex = 0;
  }
  ranges();
  selectPage(page);
  return selectPage;
}
function currentChapter(state, page, offset = 0) {
  return chapterAt(state.toc, state.book.format === "network", page, offset, state.imagePublication);
}
function adjacentPage(state, step) {
  if(state.imagePublication) return state.pageOrder[state.pageOrder.indexOf(state.page)+step] ?? null;
  if (state.book.format === "network") {
    const index = state.toc.findIndex(ch => ch.page === state.page);
    return index < 0 ? null : state.toc[index + step]?.page ?? null;
  }
  const page = state.page + step;
  return page >= 0 && page < state.book.pages ? page : null;
}
function turnAdjacent(step) {
  if (editionView) return moveEdition(step);
  const page = adjacentPage(reading, step);
  if (page == null) return comicSeries.cross(reading, step);
  const hit = reading.activeHit;
  if (hit && hit.start.page <= page && page <= hit.end.page) {
    return turn(page, page === hit.start.page ? hit.start.offset : 0, hit);
  }
  return turn(page);
}

function positionLabel(page, offset, index = displayPageIndex(page, reading?.pageOrder)) {
  return "第 " + (index + 1) + " 页 · 第 " + (offset + 1) + " 字";
}

function previewBookmark() {
  if (!reading) return;
  const offset = reading.bookmarkOffset;
  const quote = Array.from(reading.text)
    .slice(offset, offset + 28)
    .join("");
  $("bookmarkPreview").textContent =
    positionLabel(reading.page, offset) + "　" + quote;
}

// DOM Range indexes UTF-16. Persist scalar-value offsets so supplementary Han characters
// and emoji have identical locations in the browser, Rust, and SQLite.
function rememberSelection() {
  if (!reading) return;
  const selected = originalSelection($("text"),reading.text,reading.page);
  if (selected) {
    const {offset} = selected;
    correctionEditor.select(selected);
    reading.bookmarkOffset = offset;
    reading.selectionOffset = offset;
    reading.noteSelection = selected.endOffset-offset <= 4096 ? selected : null;
    $("newNote").disabled = !reading.noteSelection;
    readingAssist.buttons();
    $("speechSelection").disabled = false;
    previewBookmark();
  }
}

let onlineFinder;
async function* searchOnline(query, signal) {
  const state=reading, book=state.book.id;
  if(state.book.format==="network" && $("networkScope").value==="whole"){
    const live=()=>!signal.aborted && reading===state;
    const getBatch=async index=>{
      const number=state.toc[index].page;
      const result=await api("/books/"+book+"/pages/"+number,"GET",undefined,signal);
      return [{number,text:result.text}];
    };
    yield* matchTextPages(query,{format:"network",toc:state.toc,corrections:state.corrections},state.toc.length,live,getBatch);
    return;
  }
  let cursor;
  do {
    const result = await api("/books/" + book + "/search", "POST", {query, cursor, incremental: true, layout_revision: reading.txtLayout?.revision, correction_revision: reading.corrections?.revision}, signal);
    for (const hit of result.items) {
      if (signal.aborted) return;
      yield {hit};
    }
    cursor = result.next;
    if (cursor && reading.book.format !== "network") yield {progress: "已查至第 " + (displayPageIndex(cursor.page,reading.pageOrder) + 1) + " 页"};
  } while (cursor && !signal.aborted);
}

async function openBookmarkLibrary() {
  reading = null;
  panel("bookmarkLibrary");
  await loadBookmarks(null);
}

async function visitBookmark(item, fromLibrary) {
  if (reading?.book.id === item.book) return turn(item.page, item.offset, item);
  const books = await api("/books");
  const book = books.find((entry) => entry.id === item.book);
  if (!book) throw Error("原书暂不可用；将原件放回书库并扫描后可重试。");
  await openBook(book, { ...item, fromLibrary });
}

async function loadBookmarks(book, before = null) {
  const list = $(book ? "marks" : "personalMarks");
  const owner = user;
  const request = String(Number(list.dataset.request || 0) + 1);
  list.dataset.request = request;
  const params = new URLSearchParams();
  if (book) params.set("book", book);
  if (before) params.set("before", String(before));
  if (!before) list.textContent = "正在读取…";
  const batch = await api("/me/bookmarks?" + params);
  if (
    owner !== user ||
    request !== list.dataset.request ||
    (book && reading?.book.id !== book)
  )
    return;
  if (!before) list.replaceChildren();
  list.querySelector(".loadMore")?.remove();
  for (const item of batch.items) {
    const row = element("div", "", "bookmarkRow");
    const title = positionLabel(item.page, item.offset, item.displayPage ?? item.page);
    const open = button("", () => visitBookmark(item, !book), "resultButton");
    open.disabled = !item.available;
    open.append(
      element("span", (book ? "" : item.title + " · ") + title, "meta"),
      element("span", item.quote),
    );
    if (!item.available) open.append(element("small", "原书暂不可用"));
    const remove = button(
      "移除",
      async () => {
        await api("/me/bookmarks/" + item.id, "DELETE");
        await loadBookmarks(book);
        notice("已移除书签。");
      },
      "quiet",
    );
    remove.setAttribute("aria-label", "移除书签，" + title);
    row.append(open, remove);
    list.append(row);
  }
  if (!batch.items.length && !before)
    list.textContent = book ? "这本书还没有书签。" : "还没有书签。";
  if (batch.next)
    list.append(
      button("更多书签", () => loadBookmarks(book, batch.next), "loadMore"),
    );
}

function initReadingTools() {
  $("showBookmarks").onclick = () => action(openBookmarkLibrary);
  $("backToShelf").onclick = () => action(() => loadCollection("shelf"));
  onlineFinder = createTextFinder({
    scan: searchOnline,
    position: () => reading && ({locator: {page: reading.page, offset: reading.offset},
      scope: reading.book.format === "network" ? ($("networkScope").value==="whole" ? "按目录查找全书" : "仅查服务端已缓存章节") : "本书正文"}),
    describe: at => [currentChapter(reading, at.page, at.offset)?.title, positionLabel(at.page, at.offset)].filter(Boolean).join(" · "),
    navigate: (at, hit, done) => action(async () => { await turn(at.page, at.offset, hit); done(); }),
  });
  document.addEventListener("selectionchange", rememberSelection);
  $("bookMarks").ontoggle = async () => {
    if (!$("bookMarks").open || !reading) return;
    previewBookmark();
    try {
      await loadBookmarks(reading.book.id);
    } catch (error) {
      $("marks").textContent = error.message;
    }
  };
  $("saveBookmark").onclick = () =>
    action(async () => {
      await api("/books/" + reading.book.id + "/bookmarks", "POST", {
        page: reading.page,
        offset: reading.bookmarkOffset,
      });
      await loadBookmarks(reading.book.id);
      notice("已保存书签。");
    });
}
