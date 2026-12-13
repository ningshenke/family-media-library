"use strict";

async function attachVideoSubtitles(s) {
  const viewerToken = token;
  const path = "/videos/" + encodeURIComponent(s.id);
  const host = $("videoSubtitles");
  const catalog = await api(path + "/subtitles?picture=true&styled=true");
  if (watching !== s || (!user.admin && !catalog.tracks.length && !catalog.warning)) return;
  const select = document.createElement("select");
  select.setAttribute("aria-label", "字幕");
  const label = element("label", "字幕 ");
  label.append(select);
  const feedback = element("output", "");
  if (catalog.warning) feedback.textContent = catalog.warning;
  feedback.setAttribute("aria-live", "polite");
  host.replaceChildren(label, feedback);
  host.hidden = false;

  const remove = element("button", "移除所选上传字幕", "quiet");
  remove.hidden = true;
  let uploads = new Set();
  let tracksById = new Map();
  let activeNode = null;
  let revision = catalog.revision;
  let selected = catalog.selected;
  let conflict = false;
  const state = s.subtitles = {pending: Promise.resolve()};
  function save(id) {
    if (id === selected || conflict) return;
    selected = id;
    state.pending = state.pending.then(async () => {
      if (conflict || token !== viewerToken || watching !== s) return;
      try {
        const result = await api(path + "/subtitle-choice", "PUT", {track:id, revision});
        revision = result.revision;
      } catch (e) {
        if (e.status === 409) conflict = true;
        if (watching === s) feedback.textContent = e.message + "。可重新打开影片同步字幕选择。";
      }
    });
  }
  function pick(id) {
    select.value = id || "";
    remove.hidden = !uploads.has(id);
  }
  function clearTrack() {
    if (!activeNode) return;
    // Remove the active cues before the native player starts loading the
    // next rendition, otherwise Chromium can repaint a stale cue on resize.
    activeNode.track.mode = "disabled";
    activeNode.remove();
    activeNode = null;
  }
  state.clearTrack = clearTrack;
  function show(id) {
    clearTrack();
    pick(id);
    const item = tracksById.get(id);
    if (!item || item.picture || item.styled) return;
    // Present only the chosen language to the native player. Some WebViews
    // otherwise auto-select the first track after metadata loads and overwrite
    // the account's explicit choice when the restored track is later in the list.
    const node = document.createElement("track");
    node.kind = "subtitles";
    node.label = item.label;
    node.dataset.trackId = id;
    node.default = true;
    node.src = s.streamSrc + "/subtitles/" + encodeURIComponent(id);
    node.onerror = () => {
      if (watching === s && node === activeNode)
        feedback.textContent = "字幕无法加载。可重新打开影片，或请管理员检查原件后重新扫描。";
    };
    activeNode = node;
    s.player.append(node);
    node.track.mode = "showing";
  }
  function render(tracks, id) {
    tracksById = new Map(tracks.map(t => [t.id, t]));
    uploads = new Set(tracks.filter(t => t.uploaded).map(t => t.id));
    select.replaceChildren(new Option("关闭", ""));
    for (const item of tracks) select.add(new Option(item.label, item.id));
    show(tracksById.has(id) ? id : null);
  }
  state.refreshSource = () => show(select.value || null);
  render(catalog.tracks, selected);
  if (!catalog.warning && selected && !tracksById.has(selected)) feedback.textContent = "上次使用的字幕已不在目录中。";
  select.onchange = () => choose(select.value || null);
  async function choose(id) {
    const item = tracksById.get(id);
    const picture = item?.picture || item?.styled ? id : null;
    feedback.textContent = "";
    if (picture !== s.picture) {
      if (s.videoRequest || s.audioRequest || s.closing) { pick(selected); return; }
      const request = s.videoRequest = new AbortController();
      const cancel = button("取消准备",()=>request.abort());
      host.append(cancel);
      select.disabled = true;
      feedback.textContent = picture ? "正在准备带所选字幕的影片…" : "正在切换播放副本…";
      try {
        const options = playbackOptions(s.player, s.compatible && !s.picture, picture || "off");
        const data = await api(path+"/play"+options,"POST",undefined,request.signal);
        if (watching !== s || s.closing) return;
        if ((data.picture || null) !== picture) throw Error("服务器未能准备所选字幕。");
        if (s.ready) {
          s.resumeAt = s.player.currentTime;
          s.autoplay = !s.player.paused && !s.player.ended;
          s.speed = s.player.playbackRate;
        }
        s.ready = false;
        s.streamSrc = data.src;
        showPlaybackMode(s,data);
        attachAudioChoices(s,data.audio);
        clearTrack();
        s.player.src = data.src;
        feedback.textContent = "";
      } catch (error) {
        if (watching === s) { pick(selected); feedback.textContent = request.signal.aborted ? "已取消切换字幕。" : error.message; }
        return;
      } finally {
        select.disabled = false;
        cancel.remove();
        if (s.videoRequest === request) s.videoRequest = null;
      }
    }
    show(id);
    save(id);
  }
  s.player.textTracks.addEventListener("change", () => {
    if (watching !== s || !activeNode || activeNode.readyState !== 2) return;
    const id = activeNode.track.mode === "showing" ? activeNode.dataset.trackId : null;
    if ((id || "") !== select.value) {
      pick(id);
      save(id);
    }
  });
  if (!user.admin) return;
  const upload = document.createElement("input");
  upload.type = "file";
  upload.accept = catalog.styledAvailable === false ? ".srt,.vtt" : ".srt,.vtt,.ass,.ssa";
  const attach = element("label", "添加字幕 ");
  attach.append(upload);
  host.append(attach, remove);
  remove.onclick = async () => {
    const id = select.value;
    if (!uploads.has(id) || !window.confirm("移除这部影片的所选上传字幕？所有观看者都会受到影响。")) return;
    remove.disabled = true;
    try {
      await api(path + "/subtitles/" + encodeURIComponent(id), "DELETE");
      const updated = await api(path + "/subtitles?picture=true&styled=true");
      if (watching !== s) return;
      const remaining = updated.tracks.some(track => track.id === id) ? id : null;
      render(updated.tracks, remaining);
      await choose(remaining);
      if (!feedback.textContent) feedback.textContent = "上传字幕已移除";
    } catch (e) {
      if (watching === s) feedback.textContent = e.message;
    } finally {
      remove.disabled = false;
    }
  };
  upload.onchange = async () => {
    const file = upload.files[0];
    if (!file) return;
    upload.disabled = true;
    try {
      if (file.size > 4 * 1024 * 1024) throw Error("每条字幕最多 4 MiB");
      const result = await fetch(root + path + "/subtitles?name=" + encodeURIComponent(file.name), {
        method:"POST", headers:{Authorization:"Bearer " + token}, body:file,
      });
      const body = await result.json().catch(() => ({}));
      if (!result.ok) throw Error(body.error?.message || "添加字幕失败");
      const updated = await api(path + "/subtitles?picture=true&styled=true");
      if (watching !== s) return;
      render(updated.tracks, selected);
      feedback.textContent = "字幕已添加";
      await choose(body.id);
    } catch (e) {
      if (watching === s) feedback.textContent = e.message;
    } finally {
      upload.disabled = false;
      upload.value = "";
    }
  };
}
