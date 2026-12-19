"use strict";
const libraryFolders = (() => {
  let active = false;
  let directory = "",
    offset = 0,
    result = null,
    generation = 0;
  const selected = new Map();
  const selectionKey = (entry) =>
    entry.folder ? "folder:" + entry.path : "book:" + entry.book;

  function reset() {
    active = false;
    directory = "";
    offset = 0;
    result = null;
    generation++;
    selected.clear();
    $("folderEntries").replaceChildren();
    $("folderPath").textContent = "";
    $("folderReport").textContent = "";
    $("folderSelection").textContent = "";
    $("folderPanel").hidden = true;
    $("folderAll").disabled =
      $("folderAdd").disabled =
      $("folderRemove").disabled =
        true;
  }
  function updateSelection() {
    const selectedCount = result.entries.filter((entry) =>
      selected.has(selectionKey(entry)),
    ).length;
    for (const box of $("folderEntries").querySelectorAll("input"))
      box.checked = selected.has(box.dataset.key);
    $("folderAll").checked =
      selectedCount > 0 && selectedCount === result.entries.length;
    $("folderAll").indeterminate =
      selectedCount > 0 && selectedCount < result.entries.length;
    $("folderAll").disabled = result.entries.length === 0;
    $("folderAdd").disabled = $("folderRemove").disabled = selected.size === 0;
    $("folderSelection").textContent = selected.size
      ? "已选 " + selected.size + " 项"
      : "";
  }
  function render() {
    const list = $("folderEntries");
    list.replaceChildren();
    $("folderPath").textContent = directory
      ? "书库 / " + directory.split("/").join(" / ")
      : "书库根目录";
    $("folderParent").hidden = !directory;
    $("folderPrevious").hidden = offset === 0;
    $("folderNext").hidden = !result.more;
    for (const entry of result.entries) {
      const row = element("li", "");
      const label = element("label", "");
      const check = document.createElement("input");
      check.type = "checkbox";
      check.dataset.key = selectionKey(entry);
      check.checked = selected.has(selectionKey(entry));
      check.setAttribute("aria-label", "选择" + entry.name);
      check.onchange = () => {
        if (check.checked) selected.set(selectionKey(entry), entry);
        else selected.delete(selectionKey(entry));
        updateSelection();
      };
      label.append(check, room.icon(entry.folder ? "folder" : "library"), element("span", entry.name));
      const state = entry.folder
        ? entry.onShelf + " / " + entry.books + " 本在书架"
        : entry.onShelf
          ? "已在书架"
          : "尚未加入书架";
      row.append(label, element("small", state));
      row.append(
        button(entry.folder ? "打开目录" : "阅读", async () => {
          if (entry.folder) return load(entry.path, 0);
          let book = library.find((b) => b.id === entry.book);
          if (!book) {
            await bookGallery.complete();
            book = library.find((b) => b.id === entry.book) ?? await visibleBook(entry.book);
          }
          if (!book) throw Error("书籍已变动，请刷新书库。");
          await openBook(book);
        }),
      );
      list.append(row);
    }
    if (!result.entries.length)
      list.append(element("li", "此目录没有已入库的书。"));
    updateSelection();
  }
  async function load(path = directory, nextOffset = offset) {
    const request = ++generation;
    const page = await api(
      "/library/browse?" +
        new URLSearchParams({ path, offset: String(nextOffset) }),
    );
    if (!active || generation !== request) return;
    if (directory !== path) {
      selected.clear();
      $("folderReport").textContent = "";
    }
    directory = path;
    offset = nextOffset;
    result = page;
    render();
  }
  async function display(view) {
    if (view !== "library") reset();
    $("folderToggle").hidden = view !== "library";
    const label=active ? "全部书籍" : "按目录浏览";
    $("folderToggle").querySelector("span").textContent=label;
    $("folderToggle").setAttribute("aria-label",label);
    $("folderToggle").title=label;
    $("folderPanel").hidden = !active;
    $("bookSearchLabel").hidden = $("books").hidden = active;
    bookGallery.visibility();
    if (active) await load();
  }
  async function apply(command) {
    const batch = await api("/library/browse/shelf", "POST", {
      paths: [...selected.values()].filter((e) => e.folder).map((e) => e.path),
      bookIds: [...selected.values()]
        .filter((e) => !e.folder)
        .map((e) => e.book),
      action: command,
    });
    const summary =
      "共 " +
      batch.applied +
      " 本，" +
      (command === "add" ? "新加入 " : "移出 ") +
      batch.changed +
      " 本。";
    $("folderReport").textContent = [
      summary,
      ...batch.failed.map(
        (f) =>
          (f.path ?? selected.get("book:" + f.bookId)?.name ?? f.bookId) +
          " · " +
          f.reason,
      ),
    ].join(" ");
    selected.clear();
    await loadCollection();
  }
  function init() {
    $("folderToggle").onclick = () =>
      action(async () => {
        if (active) reset();
        else active = true;
        await display(collection);
      });
    $("folderParent").onclick = () =>
      action(() => load(directory.split("/").slice(0, -1).join("/"), 0));
    $("folderPrevious").onclick = () =>
      action(() => load(directory, Math.max(0, offset - result.limit)));
    $("folderNext").onclick = () =>
      action(() => load(directory, offset + result.limit));
    $("folderAll").onchange = () => {
      for (const entry of result.entries) {
        if ($("folderAll").checked) selected.set(selectionKey(entry), entry);
        else selected.delete(selectionKey(entry));
      }
      render();
    };
    $("folderAdd").onclick = () => action(() => apply("add"));
    $("folderRemove").onclick = () => action(() => apply("remove"));
    $("autoShelf").onchange = () =>
      action(async () => {
        try {
          await api("/settings/library-shelf", "PUT", {
            autoShelf: $("autoShelf").checked,
          });
        } finally {
          await loadSettings();
        }
        notice("已保存新书上架设置。");
      });
  }
  async function loadSettings() {
    $("autoShelf").checked = (await api("/settings/library-shelf")).autoShelf;
  }
  return { init, reset, display, loadSettings };
})();
