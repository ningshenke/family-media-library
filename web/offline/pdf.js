"use strict";
const bundledPdfRuntime = () =>
  navigator.userAgent.includes("ReaderRSOfflinePDF/1");
const pdfRuntimeCache = "reader-rs-pdfjs-6.5.438";
const pdfRuntimeBase = "/pdfjs/6.5.438/";
let tabPdfWorker, runtimeReady;
function tabOnlyPdf() {
  return (
    !bundledPdfRuntime() &&
    !(isSecureContext && navigator.serviceWorker && window.caches)
  );
}
function preparePdfRuntime(signal) {
  if (bundledPdfRuntime()) return Promise.resolve();
  if (!runtimeReady)
    runtimeReady = installPdfRuntime(signal).catch((e) => {
      runtimeReady = null;
      throw e;
    });
  return runtimeReady;
}
async function installPdfRuntime(signal) {
  const tabOnly = tabOnlyPdf();
  let cache;
  if (!tabOnly) {
    if (!navigator.serviceWorker.controller) {
      const ready = await navigator.serviceWorker.getRegistration("/");
      if (!ready?.active || !navigator.serviceWorker.controller)
        throw Error("请刷新离线书房后继续下载，让浏览器接管离线入口。");
    }
    cache = await caches.open(pdfRuntimeCache);
  }
  const reply = await fetch("/offline/pdf-assets.json", { signal });
  if (!reply.ok) throw Error("无法取得原页阅读组件清单。");
  const manifest = await reply.json();
  if (manifest.version !== "6.5.438" || !manifest.files?.length)
    throw Error("PDF 阅读组件版本不符。");
  const files = manifest.files.values(),
    binaries = [];
  const controller = new AbortController(),
    cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  signal?.addEventListener("abort", cancel, { once: true });
  async function copyFiles() {
    for (const file of files) {
      if (controller.signal.aborted || !sameLogin())
        throw Error("下载已暂停。");
      const url = pdfRuntimeBase + file.path;
      if (cache && (await cache.match(url))) continue;
      const res = await fetch(url, { signal: controller.signal });
      const bytes = await res.arrayBuffer();
      if (!res.ok || sha256(bytes) !== file.sha256)
        throw Error("PDF 阅读组件缺失或校验不符，可继续下载。");
      const type = res.headers.get("content-type");
      if (cache)
        await cache.put(
          url,
          new Response(bytes, { headers: { "Content-Type": type } }),
        );
      else if (!file.path.startsWith("lib/"))
        binaries.push([url, new Blob([bytes], { type })]);
    }
  }
  try {
    await Promise.all(Array.from({ length: 6 }, copyFiles));
    if (tabOnly) {
      // Plain LAN HTTP has no Service Worker. Keep the trusted module loaded and its
      // public fonts and decoders available even after this tab loses the server.
      const lib = await pdfEngine(),
        port = new Worker("/offline/pdf-tab-worker.mjs", { type: "module" });
      const channel = new MessageChannel();
      try {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => reject(Error("本页原版阅读组件启动超时。")),
            15000,
          );
          port.onerror = () => {
            clearTimeout(timer);
            reject(Error("无法启动本页的原版阅读组件。"));
          };
          channel.port1.onmessage = () => {
            clearTimeout(timer);
            resolve();
          };
          port.postMessage({ type: "reader-rs-runtime", binaries }, [
            channel.port2,
          ]);
        });
        tabPdfWorker = lib.PDFWorker.create({ port });
        await tabPdfWorker.promise;
      } catch (e) {
        port.terminate();
        throw e;
      } finally {
        channel.port1.close();
      }
    }
  } finally {
    cancel();
    signal?.removeEventListener("abort", cancel);
  }
}
async function pdfDownloadInfo(id,signal) {
  return call(route(id) + "/content", "HEAD", undefined, signal, (res) => {
    const length = Number(res.headers.get("content-length"));
    if (
      res.headers.get("accept-ranges") !== "bytes" ||
      res.headers.get("etag") !== '"' + id + '"' ||
      !Number.isSafeInteger(length) ||
      length <= 0 ||
      length > 128 * 1024 * 1024
    )
      throw Error("服务器未提供可校验的 PDF 原件。");
    return { length, chunk: 256 * 1024 };
  });
}
async function downloadPdfChunks(job, signal, checkpoint) {
  const { length, chunk } = job.pdfSource;
  for (let i = job.assetCursor; i < job.assetCount; i++) {
    await checkpoint?.();
    const begin = i * chunk,
      end = Math.min(begin + chunk, length);
    const existing=await bookTransfer.asset(job,i,null,"application/pdf",signal,end-begin);
    const bytes = existing?.bytes ?? await call(
      route(job.id) + "/content",
      "GET",
      undefined,
      signal,
      async (res) => {
        if (
          res.status !== 206 ||
          res.headers.get("content-range") !==
            "bytes " + begin + "-" + (end - 1) + "/" + length ||
          res.headers.get("etag") !== '"' + job.id + '"' ||
          Number(res.headers.get("content-length")) !== end - begin
        )
          throw Error("服务返回的原件或分段范围已变化。");
        const slice = new Uint8Array(await res.arrayBuffer());
        if (slice.length !== end - begin)
          throw Error("PDF 传输中断，请继续下载。");
        return slice;
      },
      {
        Range: "bytes=" + begin + "-" + (end - 1),
        "If-Range": '"' + job.id + '"',
      },
    );
    if (owner !== job.owner || signal.aborted || !sameLogin())
      throw Error("下载已暂停。");
    if (!(await stageAsset(job, i, bytes, sha256(bytes), "application/pdf")))
      return;
    await seriesQueue.progress(job,i+1);
  }
}
class PdfIntegrityError extends Error {}
async function storedPdfChunk(book, index) {
  const row = await one("assets", book.owner, book.id, book.gen, index);
  if (!row) throw new PdfIntegrityError("本机 PDF 原件分段缺失，请重新下载。");
  const bytes = new Uint8Array(await row.blob.arrayBuffer());
  if (sha256(bytes) !== row.checksum)
    throw new PdfIntegrityError("本机 PDF 原件分段校验失败，请重新下载。");
  return bytes;
}
async function verifyPdfDownload(job, signal) {
  const hash = sha256.create();
  try {
    for (let i = 0; i < job.assetCount; i++) {
      if (signal.aborted || owner !== job.owner || !sameLogin())
        throw Error("下载已暂停。");
      hash.update(await storedPdfChunk(job, i));
    }
    if (hash.hex() === job.id) return;
  } catch (e) {
    if (
      !(e instanceof PdfIntegrityError) ||
      signal.aborted ||
      owner !== job.owner ||
      !sameLogin()
    )
      throw e;
  }
  await transaction(["jobs", "assets"], "readwrite", async (s) => {
    const key = [job.owner, job.id],
      live = await read(s.jobs.get(key));
    if (live?.gen !== job.gen || live.assetCursor !== job.assetCount) return;
    await read(s.assets.delete(prefix(...key, job.gen)));
    live.bytes -= live.assetBytes;
    live.assetCursor = live.assetBytes = 0;
    live.ignoreMovedPdf = true;
    await read(s.jobs.put(live));
  });
  throw Error("原件完整性校验失败，已保留文字页。继续下载会重新获取原件。");
}

let offlinePdf = null;
function resetOfflinePdf() {
  resetPdfControls();
  offlinePdf = null;
  $("pdfControls").hidden = $("pdfScroll").hidden = true;
  $("text").hidden =
    $("write").parentElement.hidden =
    $("notes").hidden =
      false;
}
function setOfflinePdf(book) {
  offlinePdf = {
    book: { id: book.id, pages: book.plan.count },
    pdf: { ...book.pdf, choice: book.pdfChoice || book.pdf.choice },
    download: book,
  };
}
async function openStoredPdf(view) {
  if (tabOnlyPdf() && !tabPdfWorker) await preparePdfRuntime(view.abort.signal);
  const lib = await pdfEngine(),
    book = view.state.download,
    { length, chunk } = book.pdfSource;
  if (view.abort.signal.aborted) throw Error("本次读取已结束。");
  return pdfFromRanges(
    view,
    lib,
    length,
    async (begin, end) => {
      if (
        !Number.isInteger(begin) ||
        !Number.isInteger(end) ||
        begin < 0 ||
        end <= begin ||
        end > length
      )
        throw Error("PDF 索引请求了无效范围。");
      const bytes = new Uint8Array(end - begin);
      for (let pos = begin; pos < end; ) {
        if (view.abort.signal.aborted || owner !== book.owner || !sameLogin())
          throw Error("当前阅读已关闭。");
        const index = Math.floor(pos / chunk),
          part = await storedPdfChunk(book, index);
        if (part.length !== Math.min(chunk, length - index * chunk))
          throw Error("本机 PDF 分段长度不符。");
        const start = pos % chunk,
          n = Math.min(end - pos, part.length - start);
        bytes.set(part.subarray(start, start + n), pos - begin);
        pos += n;
      }
      return bytes;
    },
    view.previewWorker ?? tabPdfWorker,
  );
}
function initOfflinePdf() {
  initPdf({
    state: () => offlinePdf,
    open: openStoredPdf,
    run,
    turn: turnPage,
    notice: tell,
    controls(original) {
      comicPage.set(original && offlinePdf?.download.series ? "pdf" : "");
      if (original && offlinePdf?.download.series) offlineSeries.position(offlinePdf.download,offlinePdf.page);
      $("findText").hidden = $("write").parentElement.hidden = $("notes").hidden = original;
    },
    async mode(state, choice) {
      const book = state.download;
      await transaction(["books"], "readwrite", async (s) => {
        const live = await read(s.books.get([book.owner, book.id]));
        if (live?.gen !== book.gen) throw Error("这份下载已变化，请重新打开。");
        await read(s.books.put({ ...live, pdfChoice: choice }));
      });
      state.pdf.choice = choice;
    },
  });
}
