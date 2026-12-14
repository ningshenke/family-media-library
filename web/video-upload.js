"use strict";
let videoBatch = null;
let pendingVideos = [];
const pendingVideoTasks = new WeakMap();

function transferMessage(message, percent) {
  const progress = $("videoTransferProgress");
  progress.hidden = percent === undefined;
  if (!progress.hidden) progress.value = percent;
  $("videoTransferInfo").textContent = message;
}

function videoSize(bytes) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) {
    bytes /= 1024;
    i++;
  }
  return Number(bytes.toFixed(1)) + " " + units[i];
}

function showVideoSelection() {
  const active = !!videoBatch;
  const count = pendingVideos.length;
  $("videoTotal").textContent = count
    ? count + " 个视频 · " + videoSize(pendingVideos.reduce((sum, file) => sum + file.size, 0))
    : "";
  $("pickVideos").disabled = $("videoFiles").disabled = $("videoDirectory").disabled = active;
  $("resumeVideos").hidden = active || !$("videoTasks").childElementCount;
  $("beginVideoUpload").hidden = active;
  $("beginVideoUpload").disabled = !count;
  $("pauseVideoUpload").hidden = !active;
  const list = $("chosenVideos");
  list.replaceChildren();
  pendingVideos.forEach((file, index) => {
    const row = element("li", "");
    const name = element("span", file.name);
    name.title = file.name;
    const remove = element("button", "", "quiet");
    remove.type = "button";
    remove.setAttribute("aria-label", "移除 " + file.name);
    remove.append(room.icon("close"));
    remove.hidden = active;
    remove.onclick = () => {
      pendingVideos.splice(index, 1);
      if (!pendingVideos.length) {
        transferMessage("");
        $("beginVideoUpload").textContent = "开始上传";
      }
      showVideoSelection();
      const buttons = list.querySelectorAll("button");
      (buttons[index] || buttons[index - 1] || $("pickVideos")).focus();
    };
    row.append(room.icon("film"), name, element("small", videoSize(file.size)), remove);
    list.append(row);
  });
}

function addVideoFiles(files) {
  if (!files.length || !user?.admin || videoBatch) return;
  $("videoResults").replaceChildren();
  $("beginVideoUpload").textContent = "开始上传";
  // Files with identical names, sizes and timestamps can still differ.
  // The server matches resumable uploads using the digest and destination.
  let invalid = 0;
  for (const file of files) {
    if (file.size && /\.(mp4|m4v|mov|webm|mkv)$/i.test(file.name)) pendingVideos.push(file);
    else invalid++;
  }
  transferMessage(invalid ? "已跳过 " + invalid + " 个空文件或不支持的格式。" : "");
  showVideoSelection();
}

async function refreshVideoTasks() {
  if (!user?.admin) return;
  const owner = user;
  const tasks = await api("/video-uploads");
  if (user !== owner) return;
  const list = $("videoTasks");
  list.replaceChildren();
  for (const task of tasks) {
    const row = element("li", "");
    row.append(element("strong", task.name + uploadDirectories.suffix(task)),
      element("small", "已接收 " + Math.floor(100 * task.received / task.size) + "% · " +
        videoSize(task.received) + " / " + videoSize(task.size)));
    if (task.received === task.size) {
      row.append(button("完成入库", async () => {
        await api("/video-uploads/" + task.id + "/finish", "POST");
        if (user !== owner) return;
        pendingVideos = pendingVideos.filter(file => pendingVideoTasks.get(file) !== task.id);
        showVideoSelection();
        await refreshVideoTasks();
        await listVideos({refreshHistory:true});
        if (user === owner) transferMessage(task.name + " · 已入库");
      }));
    } else {
      row.append(button("选择原文件续传", () => {
        const input = $("videoResumeFile");
        input.value = "";
        input.onchange = () => {
          if (user === owner && input.files[0]) uploadSelectedVideos([input.files[0]], task);
          input.value = "";
        };
        input.click();
      }));
    }
    row.append(button("丢弃暂存", async () => {
      if (videoBatch) throw Error("请先暂停当前上传");
      if (!window.confirm("丢弃「" + task.name + "」的未完成上传？")) return;
      await api("/video-uploads/" + task.id, "DELETE");
      if (user === owner) await refreshVideoTasks();
    }, "quiet"));
    list.append(row);
  }
  $("resumeVideos").hidden = !!videoBatch || !tasks.length;
}

async function sendVideo(file, signal, directory, resume, report) {
  const sha256 = await checkFile(file, signal, report);
  signal.throwIfAborted();
  if (resume && (resume.sha256 !== sha256 || resume.size !== file.size))
    throw Error("所选原文件与上传任务不符");
  const task = resume ? await api("/video-uploads/" + resume.id) :
    await api("/video-uploads", "POST", {name:file.name, size:file.size, sha256, directory});
  if (task.state === "complete") return;
  pendingVideoTasks.set(file, task.id);
  signal.throwIfAborted();
  await transferChunks("/video-uploads", file, task, signal, report);
  signal.throwIfAborted();
  report(file.name + " · 正在核验并入库", 100);
  await api("/video-uploads/" + task.id + "/finish", "POST");
}

async function uploadSelectedVideos(files = pendingVideos.slice(), resume = null) {
  if (videoBatch || !user?.admin || !files.length) return;
  const directory = resume ? resume.directory : uploadDirectories.get("videos");
  const batch = new AbortController(), owner = user;
  const current = () => videoBatch === batch && user === owner;
  videoBatch = batch;
  let finished = 0;
  $("videoResults").replaceChildren();
  showVideoSelection();
  for (const [i, file] of files.entries()) {
    if (!current() || batch.signal.aborted) break;
    const report = (text, percent) => {
      if (current()) transferMessage((i + 1) + "/" + files.length + " · " + text, percent);
    };
    report(file.name + " · 正在核对原文件");
    try {
      await sendVideo(file, batch.signal, directory, resume, report);
      if (!current()) return;
      finished++;
      pendingVideos = pendingVideos.filter(item => resume ? pendingVideoTasks.get(item) !== resume.id : item !== file);
      const result = element("li", file.name + " · 已入库" + uploadDirectories.suffix({directory}));
      result.prepend(room.icon("check"));
      $("videoResults").append(result);
    } catch (e) {
      if (!current()) return;
      if (!batch.signal.aborted)
        $("videoResults").append(element("li", file.name + " · " + e.message, "error"));
    }
  }
  if (!current()) return;
  videoBatch = null;
  const paused = batch.signal.aborted && finished < files.length;
  if (!pendingVideos.length) $("beginVideoUpload").textContent = "开始上传";
  else if (!resume) $("beginVideoUpload").textContent = paused ? "继续上传" : "重试未完成项";
  showVideoSelection();
  transferMessage(paused ? "已暂停。保留当前目录可接着传，换目录会重新上传。" :
    finished === files.length ? "" : "还有 " + (files.length - finished) + " 项未完成，请查看下方原因。");
  try {
    await refreshVideoTasks();
    if (user === owner && !$("videos").hidden) await listVideos({refreshHistory:true});
  } catch (e) {
    if (user === owner && !videoBatch) transferMessage("刷新上传结果失败，请刷新片库。" + e.message);
  }
}

function initVideoUploads() {
  const picker = $("pickVideos"), input = $("videoFiles");
  picker.onclick = () => input.click();
  input.onchange = () => {
    addVideoFiles(input.files);
    input.value = "";
  };
  picker.ondragover = event => {
    event.preventDefault();
    if (!videoBatch) picker.classList.add("dropTarget");
  };
  picker.ondragleave = () => picker.classList.remove("dropTarget");
  picker.ondrop = event => {
    event.preventDefault();
    picker.classList.remove("dropTarget");
    addVideoFiles(event.dataTransfer.files);
  };
  $("beginVideoUpload").onclick = () => uploadSelectedVideos();
  $("pauseVideoUpload").onclick = () => videoBatch?.abort();
}
function clearVideoUploads() {
  videoBatch?.abort();
  videoBatch = null;
  pendingVideos = [];
  uploadDirectories.reset("videos");
  $("videoResumeFile").onchange = null;
  $("videoTasks").replaceChildren();
  $("videoResults").replaceChildren();
  $("videoFiles").value = $("videoResumeFile").value = "";
  $("beginVideoUpload").textContent = "开始上传";
  transferMessage("");
  showVideoSelection();
}
