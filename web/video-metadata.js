"use strict";
const videoMetadata = (() => {
  let current = null;
  let request = null;
  const fields = [
    ["filmTitle", "片名", work => work.title],
    ["filmYear", "年份", work => work.year],
    ["filmGenre", "类型", work => work.genres.join("、")],
    ["filmSynopsis", "简介", work => work.description],
  ];

  function clearLookup() {
    request?.abort();
    request = null;
    $("filmLookup").open = false;
    $("filmLookupQuery").value = "";
    $("filmLookupSearch").disabled = false;
    $("filmLookupNotice").textContent = "";
    $("filmCandidates").replaceChildren();
    $("filmCompareFields").replaceChildren();
    $("filmCompare").hidden = true;
  }

  function compare(work) {
    const box = $("filmCompareFields");
    box.replaceChildren();
    $("filmCompareTitle").textContent = "核对「" + work.title + "」的资料";
    for (const [id, label, read] of fields) {
      const next = String(read(work) ?? "").trim();
      if (!next) continue;
      const input = $(id);
      const prior = input.value || input.placeholder || "";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.value = next;
      check.dataset.field = id;
      check.disabled = prior === next;
      check.checked = !prior;
      const row = element("label", "");
      const values = element("span", "");
      values.append(element("strong", label), element("small", "当前　" + (prior || "（空）")),
        element("span", "资料　" + next));
      row.append(check, values);
      box.append(row);
    }
    $("filmCopyFields").disabled = !box.querySelector("input:checked");
    $("filmCompare").hidden = false;
    $("filmCompare").scrollIntoView({block:"nearest"});
  }

  async function search(event) {
    event.preventDefault();
    if (!current || !user.admin) return;
    request?.abort();
    const controller = request = new AbortController();
    const record = current;
    const query = $("filmLookupQuery").value.trim();
    $("filmCandidates").replaceChildren();
    $("filmCompareFields").replaceChildren();
    $("filmCompare").hidden = true;
    $("filmLookupNotice").textContent = "正在查询 Wikidata…";
    $("filmLookupSearch").disabled = true;
    try {
      const works = await api("/admin/films/lookup", "POST", {query}, controller.signal);
      if (current !== record || request !== controller) return;
      for (const work of works) {
        const li = element("li", "");
        const title = element("strong", [work.title, work.year].filter(Boolean).join(" · "));
        const detail = [work.directors.join("、"), work.genres.join("、")].filter(Boolean).join(" · ");
        li.append(title);
        if (detail) li.append(element("small", detail));
        if (work.description) li.append(element("span", work.description));
        const pick = element("button", "核对资料");
        pick.type = "button";
        pick.onclick = () => compare(work);
        const source = element("a", "Wikidata " + work.id);
        source.href = "https://www.wikidata.org/wiki/" + encodeURIComponent(work.id);
        source.target = "_blank";
        source.rel = "noopener noreferrer";
        const actions = element("div", "", "actions");
        actions.append(pick, source);
        li.append(actions);
        $("filmCandidates").append(li);
      }
      $("filmLookupNotice").textContent = works.length ? "找到 " + works.length + " 个候选，请核对作品与年份。" : "没有找到匹配的影片，可改用其他片名或手工填写。";
    } catch (e) {
      if (current === record && !controller.signal.aborted) $("filmLookupNotice").textContent = e.message;
    } finally {
      if (request === controller) $("filmLookupSearch").disabled = false;
    }
  }
  function close() {
    current = null;
    clearLookup();
    if ($("videoMetadata").open) $("videoMetadata").close();
  }
  async function open(video) {
    const account = token;
    const data = await api("/videos/" + video.id + "/metadata");
    if (account !== token || $("videos").hidden) return;
    const editable = user.admin;
    clearLookup();
    $("filmLookup").hidden = !editable;
    current = {id:video.id, revision:data.revision};
    const found = data.detected || {};
    $("filmHeading").textContent = data.title || found.title || data.originalTitle;
    $("filmOriginal").textContent = "入库片名 · " + data.originalTitle;
    $("filmTitle").value = data.title ?? "";
    $("filmTitle").placeholder = found.title || data.originalTitle;
    $("filmYear").placeholder = found.year ?? "";
    $("filmGenre").placeholder = found.genre || "";
    $("filmSynopsis").placeholder = found.synopsis || "";
    $("filmYear").value = data.year ?? "";
    $("filmGenre").value = data.genre;
    $("filmSynopsis").value = data.synopsis;
    $("filmForm").hidden = !editable;
    $("filmDetails").hidden = editable;
    $("filmDetails").replaceChildren();
    if (!editable) {
      const attributes = [data.year ?? found.year, data.genre || found.genre].filter(Boolean);
      if (attributes.length) $("filmDetails").append(element("p", attributes.join(" · "), "meta"));
      $("filmDetails").append(element("p", data.synopsis || found.synopsis || "暂无简介。"));
    }
    $("filmError").textContent = "";
    $("videoMetadata").showModal();
  }
  function init() {
    $("filmClose").onclick = close;
    $("videoMetadata").onclose = () => {
      if (!$("videoMetadata").open) { current = null; clearLookup(); }
    };
    $("filmLookupForm").onsubmit = search;
    $("filmCompareFields").onchange = () => {
      $("filmCopyFields").disabled = !$("filmCompareFields").querySelector("input:checked");
    };
    $("filmCopyFields").onclick = () => {
      for (const check of $("filmCompareFields").querySelectorAll("input:checked")) {
        $(check.dataset.field).value = check.value;
      }
      $("filmLookup").open = false;
      $("filmError").textContent = "已带入勾选字段。核对后点击「保存影片资料」即可生效。";
      $("filmSave").focus();
    };
    $("filmForm").onsubmit = event => {
      event.preventDefault();
      const record = current;
      if (!record) return;
      action(async () => {
        const save = $("filmSave");
        save.disabled = true;
        try {
          await api("/videos/" + record.id + "/metadata", "PUT", {
            revision:record.revision, title:$("filmTitle").value.trim() || null,
            year:$("filmYear").value ? Number($("filmYear").value) : null,
            genre:$("filmGenre").value, synopsis:$("filmSynopsis").value,
          });
          if (current !== record) return;
          close();
          await listVideos();
          await loadWatchHistory(false);
          notice("影片资料已保存。");
        } catch (error) {
          if (current === record) $("filmError").textContent = error.message;
          else throw error;
        } finally {
          save.disabled = false;
        }
      });
    };
  }
  return {open, close, init};
})();
