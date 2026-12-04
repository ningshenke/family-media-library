"use strict";

// Mounted beside a single player. Changing file or track releases downloaded text.
function mountNasSidecars(media, endpoint, assets, host) {
  const disposers = [];
  for (const [kind, label] of [["subtitle", "字幕"], ["lyrics", "歌词"], ["info", "影视资料"]]) {
    const list = assets.filter(a => kind === "lyrics" ? a.format === "LRC"
      : kind === "info" ? a.format === "NFO" : ["SRT","WebVTT"].includes(a.format));
    if (!list.length) continue;
    const section = document.createElement("section");
    const field = element("label", label + " "), select = document.createElement("select");
    select.add(new Option("关闭", ""));
    for (const asset of list) select.add(new Option(asset.name, asset.id));
    const output = document.createElement("div");
    field.append(select); section.append(field, output); host.append(section);
    let request, cleanup;
    function clear() {
      request?.abort(); cleanup?.(); cleanup = undefined; output.replaceChildren();
    }
    async function show() {
      clear();
      if (!select.value) return;
      const controller = new AbortController();
      request = controller;
      output.textContent = "正在读取" + label + "…";
      try {
        const body = await api(endpoint + "/sidecars/" + select.value, "GET", undefined, controller.signal);
        if (controller.signal.aborted) return;
        output.replaceChildren();
        if (kind === "subtitle") {
          const track = document.createElement("track");
          const url = URL.createObjectURL(new Blob([body.vtt], {type:"text/vtt"}));
          track.kind = "subtitles"; track.label = select.selectedOptions[0].text;
          track.src = url; track.default = true;
          track.onerror = () => { if (!controller.signal.aborted) output.textContent = "此设备未能显示所选字幕。"; };
          media.append(track); track.track.mode = "showing";
          cleanup = () => { track.track.mode = "disabled"; track.remove(); URL.revokeObjectURL(url); };
        } else if (kind === "lyrics") {
          cleanup = showLyrics(body, output);
        } else {
          const info = body.info;
          if (info.title) output.append(element("strong", info.title));
          const facts = [info.show, Number.isInteger(info.season) && "第 " + info.season + " 季",
            info.episode && "第 " + info.episode + " 集", info.year, info.genre].filter(Boolean);
          if (facts.length) output.append(element("p", facts.join(" · ")));
          if (info.synopsis) output.append(element("p", info.synopsis));
          if (!output.childElementCount) output.textContent = "资料文件中没有可显示的字段。";
        }
      } catch (error) {
        if (!controller.signal.aborted) output.replaceChildren(element("span", error.message + " "), button("重试", show));
      }
    }
    select.onchange = show;
    if (kind !== "subtitle") { select.value = list[0].id; void show(); }
    disposers.push(clear);
  }
  function showLyrics(body, output) {
    if (!body.lines.length) {
      output.append(element("pre", body.text)); return;
    }
    const current = element("p", ""), choose = document.createElement("select");
    choose.setAttribute("aria-label", "按歌词跳转");
    choose.add(new Option("按歌词跳转", ""));
    for (const cue of body.lines) choose.add(new Option(cue.text || "♪", String(cue.ms)));
    output.append(current, choose);
    function sync() {
      const time = media.currentTime * 1000;
      let left = 0, right = body.lines.length;
      while (left < right) {
        const mid = Math.floor((left + right) / 2);
        if (body.lines[mid].ms <= time) left = mid + 1; else right = mid;
      }
      current.textContent = body.lines[left - 1]?.text || "";
    }
    choose.onchange = () => {
      if (choose.value && Number.isFinite(media.duration)) {
        media.currentTime = Math.min(media.duration, Number(choose.value) / 1000);
        choose.value = ""; sync();
      }
    };
    for (const ev of ["timeupdate","seeked","loadedmetadata"]) media.addEventListener(ev, sync);
    sync();
    return () => { for (const ev of ["timeupdate","seeked","loadedmetadata"]) media.removeEventListener(ev, sync); };
  }
  return () => disposers.forEach(dispose => dispose());
}
