"use strict";

const bookReplacements = (() => {
  let oldFile, target, token, job, cursor, controller;
  const labels = {shelf:"个人书架", mark:"阅读状态", opened:"最近打开", review:"书评",
    pdf:"PDF 阅读模式", progress:"阅读位置", history:"进度历史", bookmark:"书签", annotation:"高亮和批注"};
  const outcomes = {copy:"可迁移", existing:"新版已有", missing:"原文未找到", ambiguous:"原文有多处匹配",
    handled:"先前已处理", oldOnly:"仅保留在旧版"};
  const msg = text => { $("replaceMessage").textContent = text; };
  function reset() {
    controller?.abort();
    controller = oldFile = target = token = job = null;
    if ($("bookReplacement").open) $("bookReplacement").close();
    for (const id of ["replaceOld","replaceMessage","replaceSelected","replaceCounts","replaceTarget"])
      $(id).replaceChildren();
    $("replaceFile").value = $("replaceQuery").value = cursor = "";
    for (const id of ["replaceApply","replaceMore","replaceArchive","replaceRestore"]) $(id).hidden = true;
    $("replaceChoose").disabled = false;
    $("replacePreview").disabled = true;
  }
  function choose(file) {
    target = file;
    token = null;
    $("replaceSelected").textContent = file ? "新版原件 · " + file.path : "";
    $("replaceCounts").replaceChildren();
    $("replaceApply").hidden = true;
    msg("");
  }
  async function run(fn) {
    if (controller) return;
    const active = new AbortController();
    controller = active;
    $("replaceChoose").disabled = true;
    for (const id of ["replacePreview","replaceApply","replaceArchive","replaceRestore"]) $(id).disabled = true;
    try {
      await fn(active.signal);
    } catch (e) {
      if (!active.signal.aborted) msg(e.message);
    } finally {
      if (controller === active) {
        controller = null;
        $("replaceChoose").disabled = !!job || !$("replaceArchive").hidden;
        $("replacePreview").disabled = !target || $("replaceChoose").disabled;
        for (const id of ["replaceApply","replaceArchive","replaceRestore"]) $(id).disabled = false;
      }
    }
  }
  async function find(more, signal) {
    const select = $("replaceTarget");
    if (!more) {
      cursor = "";
      choose(null);
      select.replaceChildren(new Option("请选择新版原件", ""));
    }
    const data = await api("/originals/books?" + new URLSearchParams({q:$("replaceQuery").value.trim(), after:cursor}), "GET", undefined, signal);
    signal.throwIfAborted();
    for (const f of data.files) {
      if (f.id === oldFile.id || f.id.startsWith("dir-") || (f.reason && f.reason !== "目录只读")) continue;
      const option = new Option(f.path, f.path);
      option.dataset.book = f.id;
      select.append(option);
    }
    cursor = data.files.at(-1)?.path || "";
    $("replaceMore").hidden = !data.more;
    if (select.options.length === 1) msg("没有匹配的新版原件。可调整搜索词或上传新版。");
  }
  async function upload(file, signal) {
    choose(null);
    const report = text => { if (!signal.aborted) msg(text); };
    const hash = await checkFile(file, signal, report);
    signal.throwIfAborted();
    if (hash === oldFile.id) throw Error("这份文件和旧版的内容相同。");
    const directory = oldFile.path.split("/").slice(0,-1).join("/");
    const receipt = requestKey(file, hash, "rename", 0, directory);
    let task = await api(bookEndpoint, "POST", {name:file.name,size:file.size,sha256:hash,
      directory,onConflict:"rename",requestId:receipt.id}, signal);
    if (task.state !== "complete") {
      task = await transferChunks(bookEndpoint,file,task,signal,report);
      report("正在校验新版并入库…");
      task = await api(bookEndpoint+"/"+task.id+"/finish","POST",undefined,signal);
    }
    signal.throwIfAborted();
    sessionStorage.removeItem(receipt.key);
    const path = [directory,task.targetName].filter(Boolean).join("/");
    const select = $("replaceTarget");
    if (!Array.from(select.options).some(o=>o.value === path)) {
      const option = new Option(path,path);
      option.dataset.book = hash;
      select.append(option);
    }
    select.value = path;
    choose({id:hash,path});
    msg("新版已入库，可以预览记录迁移。");
  }
  function showCounts(counts, applied) {
    const panel = $("replaceCounts");
    panel.replaceChildren();
    const list = element("ul","");
    for (const [kind, values] of Object.entries(counts)) {
      const parts = Object.entries(outcomes).filter(([k])=>values[k]>0).map(([k,v])=>
        (applied && k === "copy" ? "已迁移" : v) + " " + values[k]);
      list.append(element("li",labels[kind]+" · "+parts.join("，")));
    }
    if (list.childElementCount) panel.append(list);
    else panel.append(element("p","旧版暂无可迁移的个人记录。"));
    panel.append(element("p","新版已有的记录优先保留。找不到原文或存在多个位置的记录仍可在旧版查看。正文校订、阅读时长和离线副本也保留在旧版。","meta"));
  }
  const post = (name, signal) => api("/book-replacements/"+name,"POST",{old:oldFile,new:target,token},signal);
  function init() {
    $("replaceClose").onclick = reset;
    $("bookReplacement").addEventListener("cancel", e => { e.preventDefault(); reset(); });
    $("replaceFind").onsubmit = e => { e.preventDefault(); run(s=>find(false,s)); };
    $("replaceMore").onclick = () => run(s=>find(true,s));
    $("replaceTarget").onchange = e => {
      const opt = e.target.selectedOptions[0];
      choose(opt?.value ? {id:opt.dataset.book,path:opt.value} : null);
      $("replacePreview").disabled = !target;
    };
    $("replaceFile").onchange = e => {
      const file=e.target.files[0];
      e.target.value="";
      if (file) run(s=>upload(file,s));
    };
    $("replacePreview").onclick = () => run(async s=>{
      token=null;
      $("replaceApply").hidden=true;
      $("replaceCounts").replaceChildren();
      msg("正在比对两个版本的正文和个人记录…");
      const data=await post("preview",s);
      s.throwIfAborted();
      token=data.token;
      showCounts(data.counts,false);
      $("replaceApply").hidden=false;
      msg("确认后，各位读者可以从新版继续阅读。");
    });
    $("replaceApply").onclick = () => run(async s=>{
      const data=await post("apply",s);
      s.throwIfAborted();
      showCounts(data.counts,true);
      $("replaceApply").hidden=true;
      $("replaceArchive").hidden=false;
      msg("迁移已完成。旧原件仍在书库中。");
    });
    $("replaceArchive").onclick = () => {
      if (!confirm("将「"+oldFile.path+"」移入回收站？仅保留在旧版的记录可在恢复原件后查看。")) return;
      run(async s=>{
        const data=await post("archive",s);
        s.throwIfAborted();
        if (!data.id) throw Error("文件操作待处理，请到原件管理页继续。");
        job=data.id;
        $("replaceArchive").hidden=true;
        $("replaceRestore").hidden=false;
        msg("旧原件已移入回收站。");
        await originalManager.load();
      });
    };
    $("replaceRestore").onclick = () => run(async s=>{
      await api("/original-jobs/"+job,"POST",{operation:"restore"},s);
      s.throwIfAborted();
      $("replaceRestore").hidden=true;
      msg("旧原件已恢复。两个版本都可以继续阅读。");
      await originalManager.load();
    });
  }
  async function open(file) {
    reset();
    oldFile={id:file.id,path:file.path};
    $("replaceOld").textContent=file.path;
    $("bookReplacement").showModal();
    await run(s=>find(false,s));
  }
  return {init,open,reset};
})();
