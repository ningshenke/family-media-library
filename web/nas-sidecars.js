"use strict";

// Mounted beside a single player. Changing file or track releases downloaded text.
function mountNasSidecars(media, endpoint, assets, host, switchSubtitleVideo, canReadEmbedded) {
  const disposers = [];
  for (const [kind, label] of [["subtitle", "字幕"], ["lyrics", "歌词"], ["info", "影视资料"]]) {
    const list = assets.filter(a => kind === "lyrics" ? a.format === "LRC"
      : kind === "info" ? a.format === "NFO" : ["SRT","WebVTT","ASS"].includes(a.format));
    const discover = kind === "subtitle" && canReadEmbedded;
    if (!list.length && !discover) continue;
    const section = document.createElement("section");
    const field = element("label", label + " "), select = document.createElement("select");
    select.add(new Option("关闭", ""));
    for (const asset of list) select.add(new Option(asset.format === "ASS" ? asset.name + " · 原排版" : asset.name, asset.id));
    const output = document.createElement("div");
    field.append(select); section.append(field, output); host.append(section);
    if (discover) {
      let probe;
      const info = element("span", "");
      const read = element("button", "读取片内字幕");
      read.onclick = async () => {
        if (probe) { probe.abort(); return; }
        probe = new AbortController();
        read.textContent = "取消读取";
        info.textContent = " 正在读取轨道目录，支持分段读取的家庭存储通常只需传输影片的一部分…";
        try {
          const data = await api(endpoint + "/embedded-subtitles", "POST", undefined, probe.signal);
          if (probe.signal.aborted) return;
          for (const track of data.tracks) {
            list.push(track); select.add(new Option(track.name, track.id));
          }
          info.textContent = data.tracks.length ? "" : " 影片没有可用的片内字幕。";
          read.remove();
        } catch (e) {
          info.textContent = probe.signal.aborted ? "" : " " + e.message;
        } finally {
          probe = null; read.textContent = "读取片内字幕";
        }
      };
      section.append(read, info);
      disposers.push(() => probe?.abort());
    }
    let request, cleanup, active = "", downloadControl;
    function updateDownload(asset) {
      downloadControl?.remove(); downloadControl = null;
      if (!["ASS","Embedded"].includes(asset?.format)) return;
      if (navigator.userAgent.includes("ReaderRSOfflinePDF/") && !navigator.userAgent.includes("FamilyNasStyledDownload/1")) {
        downloadControl = element("span", "下载此字幕版需要 Android 0.103.0 或更新版本。");
      } else {
        downloadControl = element("a", "下载带此字幕的影片");
        downloadControl.href = "/offline/?" + new URLSearchParams({media:"nas",file:endpoint.split("/").pop(),subtitle:asset.id});
      }
      section.append(downloadControl);
    }
    function clear() {
      request?.abort(); cleanup?.(); cleanup = undefined; output.replaceChildren();
    }
    async function show() {
      request?.abort(); output.replaceChildren();
      const asset = list.find(item => item.id === select.value);
      if (!asset) {
        clear(); active = ""; updateDownload(null);
        if (kind === "subtitle") switchSubtitleVideo(null);
        return;
      }
      const controller = new AbortController();
      request = controller;
      output.textContent = "正在读取" + label + "…";
      try {
        const path = endpoint + "/sidecars/" + encodeURIComponent(asset.id);
        if (["ASS","Embedded"].includes(asset.format)) {
          output.replaceChildren(element("span", "正在准备带字幕的影片，首次需要读取原件并转码。 "),
            button("取消准备", () => { controller.abort(); select.value = active; output.replaceChildren(); }));
          await api(path + "/prepare", "POST", undefined, controller.signal);
          if (controller.signal.aborted) return;
          cleanup?.(); cleanup = undefined; output.replaceChildren();
          switchSubtitleVideo(asset.id); active = asset.id;
          updateDownload(asset);
          return;
        }
        const body = await api(path, "GET", undefined, controller.signal);
        if (controller.signal.aborted) return;
        cleanup?.(); cleanup = undefined; output.replaceChildren(); active = asset.id;
        if (kind === "subtitle") {
          switchSubtitleVideo(null); updateDownload(null);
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
        if (!controller.signal.aborted) {
          select.value = active;
          output.replaceChildren(element("span", asset.name + "：" + error.message + " "), button("重试", () => {
            select.value = asset.id; return show();
          }));
        }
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
