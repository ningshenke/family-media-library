"use strict";
const txtRules = (() => {
  let state = null,
    previewed = null;
  const templates = ["", "第", "Chapter ", "【"];
  function draft(value) {
    $("txtPrefix").value = value;
    $("txtTemplate").value = templates.includes(value) ? value : "custom";
    invalidate();
  }
  function invalidate() {
    previewed = null;
    $("txtSample").replaceChildren();
    $("txtReport").textContent = "";
    $("txtApply").disabled = true;
  }
  function clear() {
    state = null;
    $("txtRules").open = false;
    $("txtRules").hidden = true;
    draft("");
  }
  function openBook(book) {
    clear();
    if (!book.txtLayout) return;
    state = book;
    $("txtRules").hidden = false;
    $("txtUndo").disabled = !book.txtLayout.canUndo;
    draft(book.txtLayout.prefix);
  }
  function update(book, layout) {
    stopSpeech();
    onlineFinder.reset();
    book.txtLayout = layout;
    book.toc = layout.chapters ?? book.defaultToc;
    bookNavigator.open(bookNavigation(book.book.format,book),book.toc);
    bookNavigator.update(book.page,book.offset,Array.from(book.text).length);
    book.selectChapter = chapterPicker(
      book.toc,
      $("toc"),
      $("tocGroup"),
      book.page,
      false,
    );
    const ch = currentChapter(book, book.page, book.offset);
    book.selectChapter(ch?.page ?? book.page, ch?.offset);
    $("chapter").textContent = ch?.title ?? book.book.title;
    bookNavigator.heading();
    if (book.activeHit && book.passage)
      renderPassage(book.passage.result, book.offset, null, false);
    draft(layout.prefix);
    $("txtUndo").disabled = !layout.canUndo;
  }
  async function change(mode) {
    const book = state;
    if (!book || book !== reading) return;
    const route = "/books/" + book.book.id;
    const revision = book.txtLayout.revision,
      prefix = $("txtPrefix").value;
    if (mode === "apply" && (previewed !== prefix || $("txtApply").disabled))
      return;
    try {
      const data = await api(
        route + "/txt-layout" + (mode === "apply" ? "" : "/" + mode),
        mode === "apply" ? "PUT" : "POST",
        mode === "undo" ? { revision } : { revision, prefix },
      );
      if (book !== state) return;
      if (mode === "preview") {
        if ($("txtPrefix").value !== prefix) return;
        previewed = prefix;
        $("txtReport").textContent =
          (prefix.trim() ? "匹配 " + data.matched + " 行，" : "默认目录，") +
          "共 " +
          data.count +
          " 节" +
          (data.count > data.chapters.length
            ? "，列出前 " + data.chapters.length + " 节。"
            : "。");
        $("txtSample").replaceChildren(
          ...data.chapters.map((ch) =>
            element("li", ch.title + " · " + positionLabel(ch.page, ch.offset)),
          ),
        );
        $("txtApply").disabled =
          (prefix.trim() ? prefix : "") === book.txtLayout.prefix;
      } else {
        update(book, data);
        $("txtReport").textContent =
          mode === "undo"
            ? "已撤销，阅读位置已保留。"
            : "已应用个人目录，阅读位置已保留。";
      }
    } catch (error) {
      if (book !== state) return;
      if (error.status === 409) {
        const latest = await api(route);
        if (book !== state) return;
        if (latest.txtLayout.revision !== revision) {
          update(book, latest.txtLayout);
          draft(prefix);
          $("txtReport").textContent =
            "另一端已修改目录。已载入最新目录，重新预览后可应用这里的前缀。";
          return;
        }
      }
      $("txtReport").textContent = error.message;
    }
  }
  function init() {
    $("txtTemplate").onchange = () => {
      const v = $("txtTemplate").value;
      if (v !== "custom") draft(v);
      else {
        invalidate();
        $("txtPrefix").focus();
      }
    };
    $("txtPrefix").oninput = () => {
      const v = $("txtPrefix").value;
      $("txtTemplate").value = templates.includes(v) ? v : "custom";
      invalidate();
    };
    for (const [id, mode] of [
      ["txtPreview", "preview"],
      ["txtApply", "apply"],
      ["txtUndo", "undo"],
    ])
      $(id).onclick = () => action(() => change(mode));
  }
  return { openBook, clear, init };
})();
