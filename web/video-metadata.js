"use strict";
const videoMetadata = (() => {
  let current = null;
  function close() {
    current = null;
    if ($("videoMetadata").open) $("videoMetadata").close();
  }
  async function open(video) {
    const account = token;
    const data = await api("/videos/" + video.id + "/metadata");
    if (account !== token || $("videos").hidden) return;
    const editable = user.admin;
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
    $("videoMetadata").onclose = () => {current = null;};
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
