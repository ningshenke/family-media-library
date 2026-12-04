"use strict";
const directoryRules = (() => {
  let current = null, previewToken = null, generation = 0, pending = false;
  function clearPreview() {
    previewToken = null;
    $("ruleResults").replaceChildren();
    $("ruleConfirm").hidden = true;
  }
  function controls() {
    const mode = $("ruleMode").value;
    $("ruleSeriesFields").hidden = mode !== "series" && mode !== "season";
    $("ruleSeason").disabled = $("ruleSeriesTitle").disabled = $("ruleSeriesFields").hidden;
    $("ruleSeriesTitle").required = mode === "series";
    $("ruleFilename").hidden = $("ruleFilename").disabled = mode === "inherit" || mode === "ignore";
    $("ruleSeason").required = mode === "season";
    clearPreview();
  }
  function close() {
    generation++;
    current = null;
    clearPreview();
    $("ruleFolder").replaceChildren();
    $("ruleLocation").textContent = "视频根目录";
    $("ruleEffective").textContent = "";
    $("ruleForm").reset();
    controls();
    $("ruleNote").textContent = "";
    $("videoRules").open = false;
  }
  function describe(rule) {
    const names = {auto:"自动识别",movie:"电影目录",series:"剧集目录",season:"指定季目录",ignore:"忽略目录"};
    return rule ? [names[rule.mode],rule.title,rule.seasonName || (rule.season == null ? "" : seasonLabel(rule.season)),rule.filename?.pattern,rule.filename?.year,rule.filename?.stripLeadingNumber && "移除排列编号"].filter(Boolean).join(" · ") : "自动识别";
  }
  async function load(folder, message = "") {
    const turn = ++generation;
    const data = await api("/video-rules?folder=" + encodeURIComponent(folder));
    if (turn !== generation || !$("videoRules").open) return;
    current = data;
    $("ruleLocation").textContent = folder || "视频根目录";
    $("ruleEffective").textContent = "当前生效 · " + describe(data.effective);
    $("ruleMode").value = data.rule?.mode || "inherit";
    $("ruleSeriesTitle").value = data.rule?.title || "";
    $("ruleSeason").value = data.rule?.seasonName ?? data.rule?.season ?? "";
    $("rulePattern").value = data.rule?.filename?.pattern ?? "";
    $("ruleYear").value = data.rule?.filename?.year ?? "";
    $("ruleStrip").checked = !!data.rule?.filename?.stripLeadingNumber;
    const nav = $("ruleFolder");
    nav.replaceChildren();
    const link = (name, dest) => {
      const btn = element("button",name);
      btn.type = "button";
      btn.onclick = () => perform(() => load(dest));
      nav.append(btn);
    };
    if (folder) link("上一级",folder.split("/").slice(0,-1).join("/"));
    for (const child of data.children) link(child,[folder,child].filter(Boolean).join("/"));
    controls();
    $("ruleNote").textContent = message;
  }
  function draft() {
    if (!current) throw Error("请先选择目录");
    const mode = $("ruleMode").value;
    const fields = mode === "series" || mode === "season";
    const season = fields ? $("ruleSeason").value.trim() : "";
    const numbered = /^[0-9]+$/.test(season);
    if (numbered && Number(season) > 999) throw Error("季号须在 0 至 999 之间");
    const pattern = $("rulePattern").value || null, year = $("ruleYear").value;
    const stripLeadingNumber = $("ruleStrip").checked;
    const filename = !$("ruleFilename").disabled && (pattern || year || stripLeadingNumber)
      ? {pattern,year:year ? Number(year) : null,stripLeadingNumber} : null;
    return {folder:current.folder,version:current.version,rule:mode === "inherit" ? null : {
      mode, filename, title:fields ? $("ruleSeriesTitle").value.trim() || null : null,
      season:numbered ? Number(season) : null,
      seasonName:season && !numbered ? season : null,
    }};
  }
  function cover(group) {
    return group ? group.title + " · " + seasonLabel(group.seasonName ?? group.season) + " 第 " + group.episode + " 集" : "独立影片";
  }
  function render(data) {
    const list = $("ruleResults");
    clearPreview();
    previewToken = data.token;
    for (const item of data.items) {
      const row = document.createElement("li");
      const label = document.createElement("label");
      const check = document.createElement("input");
      check.type = "checkbox"; check.value = item.id; check.disabled = !item.eligible; check.checked = item.suggested;
      label.append(check, document.createTextNode(item.path));
      row.append(label, element("p", cover(item.before) + " → " + cover(item.after),"meta"));
      const captions = {title:"片名",year:"年份",edition:"版本",order:"顺序"};
      for (const [key, caption] of Object.entries(captions)) {
        const from = item.fieldsBefore?.[key], to = item.fieldsAfter?.[key];
        if (from !== to) row.append(element("p",caption + "：" + (from ?? "未设置") + " → " + (to ?? "未设置"),"meta"));
      }
      if (item.fileNote) row.append(element("small",item.fileNote));
      if (item.evidence) row.append(element("small",item.evidence));
      if (item.reason) row.append(element("small",item.reason));
      list.append(row);
    }
    $("ruleNote").textContent = "共 " + data.items.length + " 个已入库文件，可调整 " + data.items.filter(v => v.eligible).length + " 个。";
    $("ruleConfirm").hidden = false;
  }
  async function perform(work) {
    if (pending) return;
    pending = true;
    $("ruleFields").disabled = true;
    $("ruleNote").textContent = "";
    try {await work();}
    catch (error) {clearPreview(); $("ruleNote").textContent = error.message;}
    finally {pending = false; $("ruleFields").disabled = false;}
  }
  function init() {
    $("videoRules").ontoggle = () => {
      if ($("videoRules").open) load("").catch(error => {$("ruleNote").textContent = error.message;});
      else {generation++;current=null;clearPreview();}
    };
    $("ruleMode").onchange = controls;
    for (const id of ["ruleSeriesTitle","ruleSeason","rulePattern","ruleYear","ruleStrip"]) $(id).oninput = clearPreview;
    $("ruleReload").onclick = () => perform(() => load(current?.folder || ""));
    $("ruleSave").onclick = () => {
      if (!$("ruleForm").reportValidity()) return;
      perform(async () => {
        const entry = draft();
        await api("/video-rules","PUT",entry);
        await load(entry.folder,"已保存，下次扫描的新文件采用这条规则。");
      });
    };
    $("ruleForm").onsubmit = event => {
      event.preventDefault();
      perform(async () => {
        const entry = draft(), turn = generation;
        const data = await api("/video-rules/preview","POST",entry);
        if (turn === generation && $("videoRules").open) render(data);
      });
    };
    $("ruleConfirm").onclick = () => perform(async () => {
      const selected = [...$("ruleResults").querySelectorAll("input:checked")].filter(input => !input.disabled).map(input => input.value);
      const folder = current.folder;
      const data = await api("/video-rules/apply","POST",{token:previewToken,selected});
      await listVideos();
      await loadWatchHistory(false);
      if ($("videoRules").open && current?.folder === folder) await load(folder,"已保存规则，并更新 " + data.applied + " 个文件的识别结果。");
    });
  }
  return {init,close};
})();
