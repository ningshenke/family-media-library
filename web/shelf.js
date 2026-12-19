"use strict";
const personalShelf = (() => {
  const collator = new Intl.Collator("zh-CN", { numeric: true });
  const statuses = ["", "reading", "want", "finished"];
  let filter = "";
  let groupedLibrary, applied;
  function selectFilter(next) {
    setStatus(next);
    applyFilter();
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
      $(field).onchange = applyFilter;
    $("shelfSort").onchange = $("shelfOrder").onchange = () => {
      if(shelfPreview.partial()){
        const restoreOrder=()=>{
          $("shelfSort").value=applied.order;
          $("shelfOrder").value=applied.direction;
        };
        if(busy)return restoreOrder();
        return action(async()=>{
          try{await shelfPreview.reload(0,true);}
          catch(error){restoreOrder();throw error;}
        });
      }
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
    function saveDensity(){
      if (density.value !== "compact") {
        covers = density.value;
        localStorage.setItem("reader.shelfCovers", covers);
      }
      localStorage.setItem("reader.shelfDensity", density.value);
      viewLabel();
    }
    density.onchange = () => {
      if(shelfPreview.partial() && (applied.density==="compact")!==(density.value==="compact")){
        if(busy){density.value=applied.density;return;}
        return action(async()=>{
          try{
            await shelfPreview.reload(0,true);
            saveDensity();
          }catch(error){
            density.value=applied.density;
            viewLabel();
            throw error;
          }
        });
      }
      saveDensity();
      const id = $("lastReading").dataset.book;
      const y = view.getBoundingClientRect().top;
      drawBooks(library.find(b => b.id === id));
      window.scrollBy(0, view.getBoundingClientRect().top - y);
    };
  }
  function clearFilters() {
    filter = "";
    $("shelfKind").value = "";
    setLabel($("shelfGroup"),"");
    setLabel($("shelfAuthor"),"");
    for (const btn of $("shelfFilter").querySelectorAll("button"))
      btn.setAttribute("aria-pressed", String(!btn.dataset.status));
  }
  function reset() {
    clearFilters();
    groupedLibrary = null;
    labels({authors:[],series:[],tags:[]});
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
    setLabel($("shelfAuthor"),author);
    setLabel($("shelfGroup"),group);
  }
  const typeName={series:"系列",tag:"标签"};
  function display(value,group){
    if(!group)return value;
    const at=value.indexOf(":");
    return typeName[value.slice(0,at)]+" · "+value.slice(at+1);
  }
  function updateLabel(field){
    if(!field.hidden)return;
    const launch=$(field.id+"Launch");
    const title=field.id==="shelfGroup"?"分组":"作者";
    const text=field.selectedOptions[0]?.text || "全部"+title;
    launch.replaceChildren(element("span",text),room.icon("right"));
    launch.setAttribute("aria-label","选择"+title+"，"+text);
    launch.title=text;
  }
  function setLabel(field,value){
    // The selected name can be outside the current page. Recreate the exact
    // previous option too when rolling back a failed filter request.
    if(field.hidden)field.replaceChildren(field.options[0]);
    if(value && !Array.from(field.options).some(option=>option.value===value))
      field.add(new Option(display(value,field.id==="shelfGroup"),value));
    field.value=value;
    updateLabel(field);
  }
  function configure(field,items,remote){
    const launch=$(field.id+"Launch"),group=field.id==="shelfGroup";
    const selected=field.value;
    const long=remote || items.length>40;
    launch.hidden=!long;
    field.hidden=long;
    field.previousElementSibling.htmlFor=long?launch.id:field.id;
    field.replaceChildren(new Option(group?"全部分组":"全部作者",""));
    launch.onclick=null;
    launch.replaceChildren();
    launch.removeAttribute("aria-label");
    launch.removeAttribute("title");
    if(!remote)items.sort((a,b)=>collator.compare(a.name,b.name)||a.kind.localeCompare(b.kind));
    if(!long){
      for(const {name,kind} of items){
        const value=group?kind+":"+name:name;
        field.add(new Option(display(value,group),value));
      }
    }
    setLabel(field,selected);
    if(!long)return;
    launch.onclick=()=>{
      const menu=$("shelfOptions");
      menu.open=false;
      bookGallery.openNames({
        group,current:field.value,
        async fetchNames(page,query,signal,scope){
          if(!remote)return bookGallery.localNames(items,page,query,scope);
          const params=new URLSearchParams({view:"home",facets:1,facet:scope,facetPage:page,query});
          return api("/books?"+params,"GET",undefined,signal);
        },
        choose(value){
          setLabel(field,value);
          menu.querySelector("summary").focus({preventScroll:true});
          applyFilter();
        },
        back(){
          if(collection!=="shelf" || $("collection").hidden)return;
          menu.open=true;
          requestAnimationFrame(()=>{
            if(!menu.open)return;
            const target=launch.hidden?field:launch;
            target.focus({preventScroll:true});
            target.scrollIntoView({block:"nearest"});
          });
        }
      });
    };
  }
  function labels({authors,series,tags,longAuthors=false,longGroups=false}){
    const items=(names,kind)=>names.map(name=>({name,kind}));
    configure($("shelfAuthor"),items(authors,"author"),longAuthors);
    configure($("shelfGroup"),[...items(series,"series"),...items(tags,"tag")],longGroups);
  }
  function applyFilter(){
    if(!shelfPreview.partial() || !personalShelf.filtered())return drawBooks();
    // Applying a condition to the preview opens a real shelf page. A partial
    // preview can never stand in for the whole matching shelf.
    return action(async()=>{
      try{
        await loadCollection("shelf",{switchSpace:true});
        window.scrollTo(0,0);
      }catch(error){
        clearFilters();
        throw error;
      }
    });
  }
  function arrange(books) {
    const shown = collection === "shelf";
    $("shelfControls").hidden = !shown;
    $("books").classList.toggle(
      "compactShelf",
      shown && $("shelfDensity").value === "compact",
    );
    if(!shown)return books;
    updateLabel($("shelfAuthor"));
    updateLabel($("shelfGroup"));
    applied={order:$("shelfSort").value,direction:$("shelfOrder").value,density:$("shelfDensity").value};
    if(bookGallery.personalPage() || shelfPreview.batch())return books;
    const group = $("shelfGroup");
    if (!shelfPreview.partial() && groupedLibrary !== library) {
      groupedLibrary = library;
      const authors=new Set(),series=new Set(),tags=new Set();
      for (const book of books) {
        if (book.metadata?.author) authors.add(book.metadata.author);
        if (book.metadata?.series) series.add(book.metadata.series);
        for (const tag of book.metadata?.tags || []) tags.add(tag);
      }
      labels({authors:[...authors],series:[...series],tags:[...tags]});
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
