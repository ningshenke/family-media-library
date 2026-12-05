"use strict";

const mediaClasses = (() => {
  const root = "/media-classes";
  const kinds = {videos:"影片", music:"音乐", audiobooks:"有声书"};
  const categories = {movie:"电影", series:"剧集", music:"音乐", audiobook:"有声书", other:"其他"};
  let generation = 0, current = null, busy = false;
  const el = (tag, value = "") => {
    const node = document.createElement(tag);
    node.textContent = value;
    return node;
  };
  function reset() {
    generation++; current = null; busy = false;
    $("mediaClassPlan").replaceChildren();
    $("mediaClassHistory").replaceChildren();
    $("mediaClassStatus").textContent = "";
    $("mediaClassFolder").value = "";
    $("mediaClassBox").open = false;
    $("mediaClassScope").querySelector("button").disabled = false;
  }
  async function run(task) {
    if (busy) return;
    busy = true;
    const epoch = generation, account = token;
    const live = () => epoch === generation && account === token;
    const status = $("mediaClassStatus");
    status.textContent = "正在处理…";
    const buttons = Array.from($("mediaClassBox").querySelectorAll("button")).filter(b => !b.disabled);
    buttons.forEach(b => b.disabled = true);
    try {
      await task(live);
      if (live()) status.textContent = "";
    } catch (e) {
      if (live()) status.textContent = e.message;
    } finally {
      if (live()) { busy = false; buttons.forEach(b => b.disabled = false); }
    }
  }
  function control(title, task) {
    const b = el("button", title);
    b.type = "button"; b.onclick = () => run(task);
    return b;
  }
  async function load(id, live) {
    const job = await api(root + "/" + id);
    if (live()) render(job);
  }
  async function history(live, before) {
    const result = await api(root + (before ? "?before=" + before : ""));
    if (!live()) return;
    const box = $("mediaClassHistory");
    if (!before) box.replaceChildren(el("h3", "已有预览"));
    box.querySelector("[data-more]")?.remove();
    if (!result.jobs.length && !before) { box.append(el("p", "暂无预览。")); return; }
    for (const job of result.jobs) {
      const stamp = new Date(job.created * 1000).toLocaleString();
      box.append(control(kinds[job.kind] + " · " + (job.folder || "全库") + " · " + stamp,
        live => load(job.id, live)));
    }
    if (result.more) {
      const more = control("更早的预览", live => history(live, result.jobs.at(-1).id));
      more.dataset.more = "true"; box.append(more);
    }
  }
  async function preview(scope, live) {
    const plan = await api(root, "POST", scope);
    if (!live()) return;
    render(plan); await history(live);
  }
  function batchPanel(plan, batch) {
    const area = el("details");
    area.open = plan.batches.length === 1;
    const states = {ready:"待发送", sending:"处理中", retry:"可重试", done:"已收到建议"};
    area.append(el("summary", "第 " + (batch.number + 1) + " 批 · " + batch.items.length + " 个文件 · " + states[batch.state]));
    const list = el("ul"), choices = new Map();
    for (const item of batch.items) {
      const line = el("li"), name = el("span", item.path);
      if (!item.suggestion) line.append(name);
      else {
        const caption = el("label");
        if (!item.decision) {
          const check = el("input"); check.type = "checkbox"; choices.set(item.path, check); caption.append(check);
        }
        caption.append(name, document.createTextNode(" → " + categories[item.suggestion] +
          (item.decision === "approved" ? "（已采纳）" : item.decision === "skipped" ? "（已忽略）" : "")));
        line.append(caption);
      }
      list.append(line);
    }
    area.append(list);
    if (batch.message) area.append(el("p", batch.message));
    if (["ready","retry"].includes(batch.state)) {
      area.append(control(batch.state === "ready" ? "发送本批文件名" : "重试本批", async live => {
        try { await api(root + "/" + plan.id + "/batches/" + batch.number, "POST"); }
        finally { if (live()) await load(plan.id, live); }
      }));
    }
    if (choices.size) {
      const review = async (approve, live) => {
        const paths = Array.from(choices).filter(([,c]) => c.checked).map(([path]) => path);
        if (!paths.length) throw Error("请先勾选要处理的建议。");
        await api(root + "/" + plan.id + "/review", "POST", {paths,approve});
        if (live()) await load(plan.id, live);
      };
      area.append(control("勾选本批全部建议", () => choices.forEach(c => c.checked = true)),
        control("采纳所选", live => review(true, live)), control("忽略所选", live => review(false, live)));
    }
    if (batch.raw) {
      const details = el("details"); details.append(el("summary", "模型原始回答"), el("pre", batch.raw)); area.append(details);
    }
    return area;
  }
  function render(plan) {
    current = plan;
    const out = $("mediaClassPlan");
    out.replaceChildren(el("h3", kinds[plan.kind] + " · " + (plan.folder || "全库")),
      el("p", "接收方 " + plan.origin + " · 模型 " + plan.model),
      el("p", "展开批次可核对将发送的相对路径。采纳后，家人可以用分类名称搜索到原件。"));
    for (const batch of plan.batches) out.append(batchPanel(plan, batch));
    if (plan.next) out.append(control("预览下一组文件", live => preview({kind:plan.kind,folder:plan.folder,after:plan.next}, live)));
    out.append(control("刷新批次状态", live => load(plan.id, live)), control("清除此预览", async live => {
      if (!confirm("清除此预览及批次回答？已采纳的分类会保留。")) return;
      await api(root + "/" + plan.id, "DELETE");
      if (live()) { current = null; out.replaceChildren(); await history(live); }
    }));
  }
  function init() {
    $("mediaClassBox").ontoggle = () => {
      if ($("mediaClassBox").open) run(async live => { await history(live); if (live() && current) await load(current.id, live); });
    };
    $("mediaClassScope").onsubmit = e => {
      e.preventDefault();
      run(live => preview({kind:$("mediaClassKind").value,folder:$("mediaClassFolder").value.trim()}, live));
    };
  }
  return {init,reset};
})();
