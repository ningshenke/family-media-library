"use strict";
const bookEndpoint = "/book-uploads";
let bookBatch = null,
  resumeBook = null;
const receiptPrefix = "reader.bookTransfer.";
function clearBookTransfers() {
  bookBatch?.abort();
  bookBatch = null;
  resumeBook = null;
  for (const key of Object.keys(sessionStorage))
    if (key.startsWith(receiptPrefix)) sessionStorage.removeItem(key);
  $("bookTasks").replaceChildren();
  $("bookResumeFile").value = "";
  $("bookConflict").value = "rename";
  uploadDirectories.reset("books");
  $("cancelUpload").hidden = true;
  $("upload").disabled = false;
  $("libraryUploader").hidden = true;
}
function reportBookUpload(message) {
  $("uploadInfo").textContent = message;
}
function requestKey(file, hash, policy, index, directory) {
  const key =
    receiptPrefix + JSON.stringify([user.id, file.name, hash, policy, index, ...(directory==null?[]:[directory])]);
  let id = sessionStorage.getItem(key);
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(18)), (v) =>
      v.toString(16).padStart(2, "0"),
    ).join("");
    sessionStorage.setItem(key, id);
  }
  return { key, id };
}
function outcome(task) {
  if (task.state === "skipped") return task.name + " · 已跳过同名文件";
  return (
    task.name +
    " · 已入库" + uploadDirectories.suffix(task) +
    (task.targetName !== task.name ? "，保存为「" + task.targetName + "」" : "")
  );
}
function showBookTasks(tasks, allowed) {
  const list = $("bookTasks");
  list.replaceChildren();
  for (const task of tasks) {
    const row = element("li", "");
    row.append(
      element(
        "span",
        task.targetName + uploadDirectories.suffix(task) +
          " · 已确认 " +
          task.received.toLocaleString() +
          " / " +
          task.size.toLocaleString() +
          " 字节 ",
      ),
    );
    if (allowed) {
      if (task.received === task.size)
        row.append(
          button("完成入库", async () => {
            const result = await api(
              bookEndpoint + "/" + task.id + "/finish",
              "POST",
            );
            reportBookUpload(outcome(result));
            await updateBookTasks();
          }),
        );
      else
        row.append(
          button("选择原文件续传", () => {
            resumeBook = task;
            $("bookResumeFile").value = "";
            $("bookResumeFile").click();
          }),
        );
    }
    row.append(
      button("丢弃暂存", async () => {
        if (bookBatch) throw Error("请先暂停本批上传");
        if (!confirm("丢弃「" + task.name + "」已传的暂存字节？")) return;
        await api(bookEndpoint + "/" + task.id, "DELETE");
        await updateBookTasks();
      }),
    );
    list.append(row);
  }
}
async function updateBookTasks() {
  const account = user;
  const [settings, tasks] = await Promise.all([
    api("/settings/book-uploads"),
    api(bookEndpoint),
  ]);
  if (user !== account || !user) return;
  const allowed = user.admin || settings.memberUpload;
  $("memberUpload").checked = settings.memberUpload;
  $("bookUploadEntry").hidden = !allowed && !tasks.length;
  $("bookUploadInputs").hidden = !allowed;
  showBookTasks(tasks, allowed);
}
function placeUploader(library) {
  const place = library ? $("libraryUploader") : $("manageUploader");
  place.append($("bookUploadPanel"));
  if (!library) $("libraryUploader").hidden = true;
}
async function performBookUpload(files, resume = null) {
  if (bookBatch) return;
  if (!files.length || files.length > 20)
    throw Error("请每批选择 1 至 20 个文件。");
  const account = user,
    batch = new AbortController(),
    signal = batch.signal;
  const report = (m) => {
    if (user === account && !signal.aborted) reportBookUpload(m);
  };
  bookBatch = batch;
  $("cancelUpload").hidden = false;
  $("upload").disabled = true;
  $("uploads").replaceChildren();
  const policy = $("bookConflict").value;
  const directory = resume ? resume.directory : uploadDirectories.get("books");
  try {
    const entries = [];
    for (const file of files) {
      signal.throwIfAborted();
      if (!/\.(txt|epub|mobi|azw|azw3|pdf|cbz|zip)$/i.test(file.name) && !resume) {
        $("uploads").append(element("li", file.name + " · 已跳过不支持的格式"));
        continue;
      }
      let hash;
      try {
        hash = await checkFile(file, signal, report);
      } catch (error) {
        if (signal.aborted || resume || policy === "fail") throw error;
        $("uploads").append(element("li", file.name + " · " + error.message));
        continue;
      }
      signal.throwIfAborted();
      if (resume && (resume.sha256 !== hash || resume.size !== file.size))
        throw Error("所选文件与这项任务的原文件不符，已确认字节仍可续传。");
      const receipt = requestKey(
        file,
        hash,
        policy,
        entries.filter(
          (e) => e.file.name === file.name && e.input.sha256 === hash,
        ).length, directory,
      );
      entries.push({
        file,
        receipt,
        input: {
          name: file.name,
          size: file.size,
          sha256: hash,
          onConflict: policy, directory,
          requestId: receipt.id,
        },
      });
    }
    if (!entries.length) return;
    let tasks;
    if (resume) {
      tasks = [
        await api(bookEndpoint + "/" + resume.id, "GET", undefined, signal),
      ];
    } else if (policy === "fail") {
      tasks = await api(
        bookEndpoint + "/batch",
        "POST",
        entries.map((e) => e.input),
        signal,
      );
    }
    for (const [i, { file, receipt, input }] of entries.entries()) {
      signal.throwIfAborted();
      try {
        let task = tasks
          ? tasks[i]
          : await api(bookEndpoint, "POST", input, signal);
        if (task.state !== "skipped" && task.state !== "complete") {
          task = await transferChunks(bookEndpoint, file, task, signal, report);
          report(task.targetName + " · 正在核验整书并入库");
          task = await api(
            bookEndpoint + "/" + task.id + "/finish",
            "POST",
            undefined,
            signal,
          );
        }
        signal.throwIfAborted();
        sessionStorage.removeItem(receipt.key);
        $("uploads").append(element("li", outcome(task)));
      } catch (error) {
        if (signal.aborted) throw error;
        $("uploads").append(element("li", file.name + " · " + error.message));
      }
    }
    report("本批次处理结束。");
  } catch (error) {
    if (user === account)
      reportBookUpload(
        signal.aborted
          ? "已暂停。重新选择原文件后，从已确认位置继续。"
          : error.message,
      );
  } finally {
    if (bookBatch === batch) {
      bookBatch = null;
      $("cancelUpload").hidden = true;
      $("upload").disabled = false;
      if (user === account) {
        await updateBookTasks();
        if (!$("collection").hidden) {
          const view = collection;
          const current=library;
          const data = await collectionData(view);
          if (user !== account || collection !== view || $("collection").hidden || library!==current) return;
          if(data.layoutRevision!=null && data.layoutRevision!==homeLayout.revision())return loadCollection(view);
          if(data.shelfGaps && !shelfPreview.enabled())return loadCollection(view,{full:true});
          shelfPreview.reset(data);
          library = data.books;
          comicSeries.load(data.series, library);
          drawBooks();
          await libraryFolders.display(collection);
        }
      }
    }
  }
}
function initBookUploads() {
  $("upload").onclick = () =>
    performBookUpload(Array.from($("files").files)).catch((e) =>
      reportBookUpload(e.message),
    );
  $("cancelUpload").onclick = () => bookBatch?.abort();
  $("bookResumeFile").onchange = () => {
    const task = resumeBook;
    resumeBook = null;
    if (task && $("bookResumeFile").files.length)
      performBookUpload([$("bookResumeFile").files[0]], task).catch((e) =>
        reportBookUpload(e.message),
      );
  };
  $("bookUploadEntry").onclick = () =>
    action(async () => {
      await updateBookTasks();
      placeUploader(true);
      $("libraryUploader").hidden = false;
      $("bookUploadPanel").scrollIntoView({ block: "start" });
    });
  $("memberUpload").onchange = () =>
    action(async () => {
      try {
        await api("/settings/book-uploads", "PUT", {
          memberUpload: $("memberUpload").checked,
        });
      } finally {
        await updateBookTasks();
      }
      notice("已保存成员上传权限。");
    });
}
