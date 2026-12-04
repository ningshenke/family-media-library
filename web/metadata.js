"use strict";
const bookMetadata = (() => {
  const definitions = [
    ["title", "书名"],
    ["author", "作者"],
    ["series", "系列"],
    ["seriesIndex", "系列序号"],
    ["tags", "标签（每行一个）"],
    ["description", "简介"],
    ["publisher", "出版社"],
    ["pubdate", "出版日期"],
    ["language", "语言"],
    ["isbn", "ISBN"],
  ];
  let editing = null;
  function format(key, value) {
    return key === "tags" ? (value || []).join("\n") : String(value ?? "");
  }
  function read(key, input) {
    const value = input.value.trim();
    if (key === "tags")
      return [
        ...new Set(
          value
            .split(/\r?\n/)
            .map((v) => v.trim())
            .filter(Boolean),
        ),
      ];
    if (key === "seriesIndex") return value === "" ? null : Number(value);
    return value;
  }
  function close() {
    bookCovers.close();
    editing = null;
    if ($("metadataDialog").open) $("metadataDialog").close();
    $("metadataFields").replaceChildren();
  }
  async function open(book) {
    const data = await api("/books/" + book.id + "/metadata");
    const editable = user.admin || book.format === "network";
    editing = { book, data, changes: {} };
    bookCovers.open(book,data.cover,editable);
    $("metadataForm").querySelector('[type="submit"]').hidden = !editable;
    const form = $("metadataFields");
    form.replaceChildren();
    $("metadataError").textContent = "";
    $("metadataReload").hidden = true;
    $("metadataHeading").textContent =
      book.format === "network" ? "我的书籍资料" : "书库资料";
    $("metadataScope").textContent =
      book.format === "network"
        ? "修改保存在当前账号。"
        : editable
          ? "保存后，所有读者都会看到这里的修改。"
          : "由管理员维护书库资料。";
    for (const [key, title] of definitions) {
      const row = element("div", "", "metadataField");
      const label = element("label", title);
      const input = document.createElement(
        ["tags", "description"].includes(key) ? "textarea" : "input",
      );
      input.id = "bookMeta-" + key;
      label.htmlFor = input.id;
      if (key === "seriesIndex") {
        input.type = "number";
        input.step = "any";
      }
      if (key === "title") input.required = true;
      input.readOnly = !editable;
      input.value = format(key, data.fields[key]);
      const reset = element("button", "恢复原值", "quiet");
      reset.type = "button";
      reset.hidden = !editable;
      reset.setAttribute("aria-label", "恢复" + title + "原值");
      reset.disabled = !(key in data.overrides);
      const original = element("small", "", "meta");
      function showSource(manual) {
        original.textContent = manual
          ? "人工设置 · 原值：" + (format(key, data.base[key]) || "空")
          : "原值";
      }
      showSource(!reset.disabled);
      input.oninput = () => {
        const value = read(key, input);
        if (format(key, value) === format(key, data.fields[key])) {
          delete editing.changes[key];
        } else {
          editing.changes[key] = value;
        }
        const manual =
          key in editing.changes
            ? editing.changes[key] !== null
            : key in data.overrides;
        reset.disabled = !manual;
        showSource(manual);
      };
      reset.onclick = () => {
        input.value = format(key, data.base[key]);
        if (key in data.overrides) editing.changes[key] = null;
        else delete editing.changes[key];
        reset.disabled = true;
        showSource(false);
      };
      row.append(label, input, original, reset);
      form.append(row);
    }
    if (!$("metadataDialog").open) $("metadataDialog").showModal();
  }
  function init() {
    $("metadataCancel").onclick = close;
    $("metadataDialog").addEventListener("close", () => {
      bookCovers.close();
      editing = null;
      $("metadataFields").replaceChildren();
    });
    $("metadataReload").onclick = () => action(() => open(editing.book));
    $("metadataForm").onsubmit = (e) => {
      e.preventDefault();
      action(async () => {
        const { book, data, changes } = editing;
        if (Object.keys(changes).length === 0) {
          close();
          return;
        }
        try {
          await api("/books/" + book.id + "/metadata", "PATCH", {
            revision: data.revision,
            changes,
          });
        } catch (err) {
          $("metadataError").textContent = err.message;
          $("metadataReload").hidden = err.status !== 409;
          return;
        }
        close();
        await loadCollection();
        notice("书籍资料已保存。");
      });
    };
  }
  function matches(book, query) {
    const meta = book.metadata || {};
    return [book.title, meta.author, meta.series, ...(meta.tags || [])].some(
      (s) => s?.toLocaleLowerCase().includes(query),
    );
  }
  function describe(book) {
    const m = book.metadata || {};
    return [
      m.author,
      m.series &&
        m.series + (m.seriesIndex == null ? "" : " · " + m.seriesIndex),
      ...(m.tags || []),
    ]
      .filter(Boolean)
      .join("　");
  }
  return { open, close, init, matches, describe, definitions, format, read };
})();
