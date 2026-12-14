"use strict";
let videoBatch = null;

function transferMessage(message) {
  $("videoTransferInfo").textContent = message;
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
    row.append(
      element(
        "span",
        task.name + uploadDirectories.suffix(task) +
          " · " +
          Math.floor((100 * task.received) / task.size) +
          "% 已接收 ",
      ),
    );
    if (task.received === task.size) {
      row.append(
        button("完成入库", async () => {
          await api("/video-uploads/" + task.id + "/finish", "POST");
          await refreshVideoTasks();
          await listVideos({refreshHistory:true});
          transferMessage(task.name + " · 已入库");
        }),
      );
    }
    if(task.received<task.size)row.append(button("选择原文件续传",()=>{
      const input=$("videoResumeFile");
      input.value="";
      input.onchange=()=>{if(input.files[0])uploadSelectedVideos([input.files[0]],task).catch(e=>transferMessage(e.message));};
      input.click();
    }));
    row.append(
      button("丢弃暂存", async () => {
        if (videoBatch) throw Error("请先暂停当前上传");
        if (!window.confirm("丢弃「" + task.name + "」的未完成上传？")) return;
        await api("/video-uploads/" + task.id, "DELETE");
        await refreshVideoTasks();
      }),
    );
    list.append(row);
  }
}

async function sendVideo(file, signal, directory, resume) {
  const sha256 = await checkFile(file, signal, transferMessage);
  if(resume && (resume.sha256!==sha256 || resume.size!==file.size))throw Error("所选原文件与上传任务不符");
  const task=resume ? await api("/video-uploads/"+resume.id) :
    await api("/video-uploads","POST",{name:file.name,size:file.size,sha256,directory});
  signal.throwIfAborted();
  if (task.state === "complete") return;
  await transferChunks("/video-uploads",file,task,signal,transferMessage);
  transferMessage(file.name + " · 正在核验完整文件并入库");
  await api("/video-uploads/" + task.id + "/finish", "POST");
}

async function uploadSelectedVideos(files=Array.from($("videoFiles").files), resume=null) {
  if (videoBatch || !user?.admin) return;
  const directory=resume ? resume.directory : uploadDirectories.get("videos");
  if (!files.length) {
    transferMessage("请先选择视频文件");
    return;
  }
  const batch = new AbortController(),
    owner = user;
  videoBatch = batch;
  $("beginVideoUpload").disabled = true;
  $("pauseVideoUpload").hidden = false;
  $("videoResults").replaceChildren();
  try {
    for (const file of files) {
      if (batch.signal.aborted) break;
      try {
        await sendVideo(file, batch.signal, directory, resume);
        if (user === owner)
          $("videoResults").append(element("li", file.name + " · 已入库"+uploadDirectories.suffix({directory})));
      } catch (e) {
        if (!batch.signal.aborted && user === owner)
          $("videoResults").append(
            element(
              "li",
              file.name + " · " + e.message + "。可重新选择原文件重试。",
            ),
          );
      }
    }
    if (user === owner)
      transferMessage(
        batch.signal.aborted
          ? "已暂停。重新选择原文件可从服务器确认的位置继续。"
          : "本批次处理结束。",
      );
  } finally {
    if (videoBatch === batch) videoBatch = null;
    $("beginVideoUpload").disabled = false;
    $("pauseVideoUpload").hidden = true;
    if (user === owner) {
      await refreshVideoTasks();
      if (!$("videos").hidden) await listVideos({refreshHistory:true});
    }
  }
}
function initVideoUploads() {
  $("beginVideoUpload").onclick = () =>
    uploadSelectedVideos().catch((e) => transferMessage(e.message));
  $("pauseVideoUpload").onclick = () => videoBatch?.abort();
}
function clearVideoUploads() {
  videoBatch?.abort();
  uploadDirectories.reset("videos");
  $("videoResumeFile").onchange=null;
  $("videoTasks").replaceChildren();
  $("videoResults").replaceChildren();
  $("videoFiles").value = "";
  transferMessage("");
}
