"use strict";

// Runs before the stylesheets, including when opened directly from the APK.
// Each origin keeps its own display preference, independent of login and paper.
const libraryAppearance = (() => {
  const key = "family.appearance";
  const labels = {system:"跟随系统", light:"浅色", dark:"深色"};
  const root = document.documentElement;
  const media = matchMedia("(prefers-color-scheme: dark)");
  const bar = document.querySelector('meta[name="theme-color"]');
  let system, mode = "system", saved = true;
  function read() {
    try {
      const value = localStorage.getItem(key);
      mode = value === "dark" || value === "light" ? value : "system";
    } catch { saved = false; }
  }
  function updateBar() {
    const paper = root.dataset.readingTheme;
    const colors = {night:"#1b201f",warm:"#f3e5c9",green:"#e1ebde",paper:"#fffdf8"};
    const cinema = document.body?.dataset.panel === "watch" || document.getElementById("strip")?.open;
    if (bar) bar.content = cinema ? "#101615" : colors[paper] ||
      (root.dataset.appearance === "dark" ? "#111a1a" : "#f7f8f5");
  }
  function render() {
    const dark = mode === "dark" || (mode === "system" && (system ?? media.matches));
    const tone = dark ? "dark" : "light";
    if (root.dataset.appearance !== tone) root.dataset.appearance = tone;
    updateBar();
    for (const trigger of document.querySelectorAll("[data-appearance-trigger]")) {
      trigger.title = "外观 · " + labels[mode];
      trigger.setAttribute("aria-label", trigger.title);
      const caption = trigger.querySelector("small");
      if (caption) caption.textContent = labels[mode];
    }
    for (const option of document.querySelectorAll("#appearanceChoices input"))
      option.checked = option.value === mode;
    const status = document.getElementById("appearanceStatus");
    if (status) status.textContent = !saved ? "暂时无法保存，当前页面仍可使用。" :
      mode === "system" ? "当前跟随系统使用" + labels[tone] + "。" : "已在本机使用" + labels[tone] + "。";
  }
  function setSystem(value) {
    system = value;
    render();
  }
  read();
  render();
  media.addEventListener("change", render);
  addEventListener("storage", event => {
    if (event.key !== key && event.key !== null) return;
    saved = true;
    read();
    render();
  });
  addEventListener("pageshow", event => {
    if (event.persisted && saved) { read(); render(); }
  });
  document.addEventListener("DOMContentLoaded", () => {
    const dialog = document.createElement("dialog");
    dialog.id = "appearanceDialog";
    dialog.setAttribute("aria-labelledby","appearanceTitle");
    dialog.innerHTML = `
      <div class="appearanceHeading">
        <h2 id="appearanceTitle">外观</h2>
        <button type="button" aria-label="关闭外观">×</button>
      </div>
      <div id="appearanceChoices" role="radiogroup" aria-label="界面外观"></div>
      <p id="appearanceStatus" role="status"></p>
      <p>仅用于本机的在线和离线界面。正文纸张可在阅读时单独设置。</p>`;
    const choices = dialog.querySelector("#appearanceChoices");
    for (const [value,title] of Object.entries(labels)) {
      const label = document.createElement("label");
      label.innerHTML = `<input type="radio" name="appearance" value="${value}"><span class="appearanceArt" aria-hidden="true"><i></i></span><span>${title}</span>`;
      choices.append(label);
    }
    choices.onchange = event => {
      mode = event.target.value;
      try { localStorage.setItem(key, mode); saved = true; }
      catch { saved = false; }
      render();
    };
    document.body.append(dialog);
    dialog.querySelector("button").onclick = () => dialog.close();
    dialog.addEventListener("click", event => {
      if (event.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right ||
          event.clientY < box.top || event.clientY > box.bottom) dialog.close();
    });
    for (const trigger of document.querySelectorAll("[data-appearance-trigger]")) {
      trigger.setAttribute("aria-haspopup","dialog");
      trigger.insertAdjacentHTML("afterbegin",`<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor"/></svg>`);
      trigger.onclick = () => {
        const menu = trigger.closest("details");
        if (menu) { menu.open = false; menu.querySelector("summary").focus(); }
        dialog.showModal();
        choices.querySelector(":checked").focus({preventScroll:true});
      };
    }
    const observer = new MutationObserver(updateBar);
    observer.observe(root,{attributes:true,attributeFilter:["data-reading-theme"]});
    observer.observe(document.body,{attributes:true,attributeFilter:["data-panel"]});
    const strip = document.getElementById("strip");
    if (strip) observer.observe(strip,{attributes:true,attributeFilter:["open"]});
    render();
  });
  return {setSystem};
})();
