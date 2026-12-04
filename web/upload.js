"use strict";
function checkFile(file, signal, report) {
  return new Promise((resolve, reject) => {
    const worker = new Worker("/video-hash.js");
    const cleanup = () => {
      worker.terminate();
      signal.removeEventListener("abort", stop);
    };
    const stop = () => {
      cleanup();
      reject(new DOMException("上传已暂停", "AbortError"));
    };
    if (signal.aborted) {
      stop();
      return;
    }
    signal.addEventListener("abort", stop, { once: true });
    worker.onerror = () => {
      cleanup();
      reject(Error("无法校验文件，请重新选择文件"));
    };
    worker.onmessage = ({ data }) => {
      if (data.sha256) {
        cleanup();
        resolve(data.sha256);
      } else if (data.error) {
        cleanup();
        reject(Error(data.error));
      } else
        report(
          file.name +
            " · 正在核对原文件 " +
            Math.floor((100 * data.read) / file.size) +
            "%",
        );
    };
    worker.postMessage(file);
  });
}

async function transferChunks(endpoint, file, task, signal, report) {
  while (task.received < task.size) {
    const end = Math.min(task.size, task.received + task.chunkSize);
    report(
      file.name +
        " · 已接收 " +
        Math.floor((100 * task.received) / task.size) +
        "%",
    );
    const response = await fetch(
      root + endpoint + "/" + task.id + "?offset=" + task.received,
      {
        method: "PUT",
        headers: { Authorization: "Bearer " + token },
        body: file.slice(task.received, end),
        signal,
      },
    );
    const result = await response.json();
    if (!response.ok)
      throw Error(result.error?.message || "分片传输失败，请重试");
    if (result.received !== end)
      throw Error("服务器确认位置异常，请重新读取上传任务");
    task = result;
    signal.throwIfAborted();
  }

  return task;
}
