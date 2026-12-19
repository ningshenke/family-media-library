"use strict";
const personalShelf = (() => {
  const collator = new Intl.Collator("zh-CN", { numeric: true });
  const statuses = ["", "reading", "want", "finished"];
  let filter = "";
  let groupedLibrary;
  function selectFilter(next) {
    if(shelfPreview.partial())return action(async()=>{await shelfPreview.complete();selectFilter(next);});
    setStatus(next);
    drawBooks();
  }
  function setStatus(next) {
    filter = next;
    for (const btn of $("shelfFilter").querySelectorAll("button"))
      btn.setAttribute("aria-pressed", String(btn.dataset.status === next));
  }
  function init() {
    for (const btn of $("shelfFilter").querySelectorAll("button"))
      btn.onclick = () => selectFilter(filter === btn.dataset.status ? "" : btn.dataset.status);
    let touch = null;
    const strip = $("shelfFilter");
    strip.addEventListener(
      "touchstart",
      (e) => {
        touch =
          e.touches.length === 1
            ? [e.touches[0].clientX, e.touches[0].clientY]
            : null;
      },
      { passive: true },
    );
    strip.addEventListener("touchcancel", () => {
      touch = null;
    });
    strip.addEventListener(
      "touchend",
      (e) => {
        if (!touch) return;
        const dx = e.changedTouches[0].clientX - touch[0],
          dy = e.changedTouches[0].clientY - touch[1];
        touch = null;
        if (Math.abs(dx) > 45 && Math.abs(dx) > 2 * Math.abs(dy))
          selectFilter(
            statuses[
              Math.min(
                3,
                Math.max(0, statuses.indexOf(filter) + (dx < 0 ? 1 : -1)),
              )
            ],
          );
      },
      { passive: true },
    );
    for (const field of ["shelfGroup", "shelfKind", "shelfAuthor"])
      $(field).onchange = () => drawBooks();
    $("shelfSort").onchange = $("shelfOrder").onchange = () => {
      bookGallery.fold();
      drawBooks(library.find(b => b.id === $("lastReading").dataset.book));
    };
    const density = $("shelfDensity"), view = $("shelfView");
    const stored = localStorage.getItem("reader.shelfDensity");
    let covers = localStorage.getItem("reader.shelfCovers") === "large" ? "large" : "normal";
    density.value = stored === "compact" ? stored : covers;
    function viewLabel() {
      const list = density.value === "compact";
      const label = list ? "封面" : "列表";
      view.replaceChildren(room.icon(list ? "grid" : "list"), element("span", label));
      view.title = "切换到" + label;
      view.setAttribute("aria-label", view.title);
    }
    viewLabel();
    view.onclick = () => {
      density.value = density.value === "compact" ? covers : "compact";
      density.onchange();
      const menu = $("shelfOptions");
      if (menu.contains(view)) {
        menu.open = false;
        menu.querySelector("summary").focus({ preventScroll: true });
      }
    };
    density.onchange = () => {
      if (density.value !== "compact") {
        covers = density.value;
        localStorage.setItem("reader.shelfCovers", covers);
      }
      localStorage.setItem("reader.shelfDensity", density.value);
      viewLabel();
      const id = $("lastReading").dataset.book;
      const y = view.getBoundingClientRect().top;
      drawBooks(library.find(b => b.id === id));
      window.scrollBy(0, view.getBoundingClientRect().top - y);
    };
  }
  function clearFilters() {
    filter = "";
    $("shelfGroup").value = $("shelfKind").value = $("shelfAuthor").value = "";
    for (const btn of $("shelfFilter").querySelectorAll("button"))
      btn.setAttribute("aria-pressed", String(!btn.dataset.status));
  }
  function reset() {
    clearFilters();
    groupedLibrary = null;
    $("shelfAuthor").replaceChildren(new Option("全部作者", ""));
    $("shelfGroup").replaceChildren(new Option("全部分组", ""));
    $("shelfSort").value = "added";
    $("shelfOrder").value = "default";
  }
  function options() {
    return {order:$("shelfSort").value,direction:$("shelfOrder").value,status:filter,
      kind:$("shelfKind").value,author:$("shelfAuthor").value,group:$("shelfGroup").value};
  }
  function restore({order,direction,status,kind,author,group}) {
    setStatus(status);
    $("shelfSort").value=order;
    $("shelfOrder").value=direction;
    $("shelfKind").value=kind;
    $("shelfAuthor").value=author;
    $("shelfGroup").value=group;
  }
  function fill(select,title,values) {
    const selected=select.value;
    const choices=document.createDocumentFragment();
    choices.append(new Option(title,""));
    for(const [label,value] of values)choices.append(new Option(label,value));
    // A label may have disappeared since the current query was run.
    // Keep that condition removable until the reader explicitly clears it.
    if(selected && !values.some(([,key])=>key===selected))
      choices.append(new Option(select.selectedOptions[0].text,selected));
    select.replaceChildren(choices);
    select.value=selected;
  }
  function labels({authors,series,tags}) {
    fill($("shelfAuthor"),"全部作者",authors.sort(collator.compare).map(name=>[name,name]));
    fill($("shelfGroup"),"全部分组",[
      ...series.sort(collator.compare).map(name=>["系列 · "+name,"series:"+name]),
      ...tags.sort(collator.compare).map(name=>["标签 · "+name,"tag:"+name]),
    ]);
  }
  function arrange(books) {
    const shown = collection === "shelf";
    $("shelfControls").hidden = !shown;
    $("books").classList.toggle(
      "compactShelf",
      shown && $("shelfDensity").value === "compact",
    );
    if (!shown || bookGallery.personalPage()) return books;
    const group = $("shelfGroup");
    if (groupedLibrary !== library) {
      groupedLibrary = library;
      bookGallery.authors($("shelfAuthor"), books, $("shelfAuthor").value);
      const selected = group.value;
      const series = new Set(),
        tags = new Set();
      for (const book of library) {
        if (!book.onShelf) continue;
        if (book.metadata?.series) series.add(book.metadata.series);
        for (const tag of book.metadata?.tags || []) tags.add(tag);
      }
      group.replaceChildren(new Option("全部分组", ""));
      for (const [prefix, label, values] of [
        ["series:", "系列", series],
        ["tag:", "标签", tags],
      ]) {
        for (const value of [...values].sort(collator.compare))
          group.add(new Option(label + " · " + value, prefix + value));
      }
      group.value = selected;
      if (group.selectedIndex < 0) group.selectedIndex = 0;
    }
    const mode = $("shelfSort").value;
    const desc =
      $("shelfOrder").value === "default"
        ? mode !== "title" && mode !== "author"
        : $("shelfOrder").value === "desc";
    const byTitle = (a, b) =>
      collator.compare(a.title, b.title) || a.id.localeCompare(b.id);
    return books
      .filter((b) => !filter || b.shelf?.effective === filter)
      .filter((b) => !$("shelfAuthor").value || b.metadata?.author === $("shelfAuthor").value)
      .filter(
        (b) =>
          !group.value ||
          (group.value.startsWith("series:")
            ? b.metadata?.series === group.value.slice(7)
            : b.metadata?.tags?.includes(group.value.slice(4))),
      )
      .sort((a, b) => {
        if (mode === "author") {
          const left = a.metadata?.author || "",
            right = b.metadata?.author || "";
          if (Boolean(left) !== Boolean(right)) return left ? -1 : 1;
          return (
            (desc ? -1 : 1) * (collator.compare(left, right) || byTitle(a, b))
          );
        }
        if (mode === "title") return desc ? -byTitle(a, b) : byTitle(a, b);
        const field = mode === "added" ? "addedAt" : "lastReadAt";
        const left = a.shelf?.[field],
          right = b.shelf?.[field];
        if (left == null && right != null) return 1;
        if (right == null && left != null) return -1;
        const time = (left ?? 0) - (right ?? 0);
        const joined =
          mode === "added"
            ? (a.shelf?.addedOrder ?? 0) - (b.shelf?.addedOrder ?? 0)
            : 0;
        return (desc ? -1 : 1) * (time || joined) || byTitle(a, b);
      });
  }
  // Use one display convention for the same saved position everywhere on
  // Home and the shelf. A rounded percentage must not imply completion.
  function percent(value) {
    if (value > 0 && value < 0.01) return "<1%";
    return (value >= 1 ? 100 : Math.min(99, Math.round(value * 100))) + "%";
  }
  function describe(book) {
    const s = book.shelf;
    if (!s?.onShelf) return "";
    const parts = [];
    if (s.effective) parts.push(readingMarkLabels[s.effective]);
    if (s.progress != null) parts.push(percent(s.progress));
    return parts.length ? " · " + parts.join(" · ") : "";
  }
  function control(book) {
    return readingMarkControl(book.title, book.shelf.mark, (mark) =>
      action(async () => {
        try {
          book.shelf = await api(
            "/books/" + book.id + "/reading-status",
            "PUT",
            { mark, revision: book.shelf.revision },
          );
          if(bookGallery.personalPage() && filter)await loadCollection();
          else drawBooks();
        } catch (e) {
          if (e.status === 409 || e.status === 404) await loadCollection();
          throw e;
        }
      }),
    );
  }
  return {
    init,
    reset,
    clearFilters,
    options, restore, labels,
    arrange,
    control,
    describe,
    percent,
    status: () => filter,
    filtered: () => Boolean(filter || $("shelfGroup").value || $("shelfKind").value || $("shelfAuthor").value),
  };
})();
