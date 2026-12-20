"use strict";

// The renderer uses the same Unicode positions, note editor and navigation as the online edition.
const action = (work) => run(work);
const positionLabel = (page, offset) => labelPos({ page, offset });

async function editionManifest(id, signal, version=3, fonts=true) {
  const { root, ...manifest } = await call(
    route(id) + "/edition?mode=offline-v"+version+(fonts ? "&fonts=1" : ""),
    "POST",
    undefined,
    signal,
  );
  if (version>1 && manifest.version==null) return editionManifest(id,signal,version-1,fonts);
  if (
    manifest.version !== version ||
    !manifest.files?.length ||
    manifest.files.length > 8192 ||
    !/^\/api\/v1\/edition\/[a-f0-9]{64}\/$/.test(root)
  )
    throw Error("此服务器尚未提供可下载的出版排版。可取消勾选后下载文字页。");
  // The expiring grant is renewed at each resume and never written into device storage.
  return { root: root.slice("/api/v1".length), manifest };
}

function publicationPath(root, manifest, file) {
  const path = file.path.split("/").map(encodeURIComponent).join("/");
  const fonts = Array.isArray(manifest.embeddedFonts) ? "&fonts=1" : "";
  return root + path + "?mode=offline-v" + manifest.version + fonts;
}
async function publicationFile(root, manifest, file, signal) {
  const data = await call(publicationPath(root,manifest,file), "GET", undefined, signal, true);
  if (data.type !== file.type) throw Error("出版资源类型与清单不符。");
  return data;
}

async function refreshCachedEdition(book) {
  if (!publicationFormat(book.format) || !book.assetCount) return;
  const key = [book.owner, book.id, book.gen];
  const cached = await one("assets", ...key, -1);
  const prior = cached?.publication;
  if (!prior || (prior.version !== 2 && Array.isArray(prior.embeddedFonts))) return;
  const requested = prior.version === 2 ? 3 : prior.version;
  const { manifest, root } = await editionManifest(book.id, undefined, requested);
  const spreadUpgrade = prior.version === 2 && manifest.version === 3;
  const fontUpgrade = !Array.isArray(prior.embeddedFonts) && Array.isArray(manifest.embeddedFonts);
  if (!spreadUpgrade && !fontUpgrade) return;
  const comparable = { ...manifest };
  if (spreadUpgrade) {
    if (!Array.isArray(manifest.spreads)) throw Error("出版排版缺少跨页规则。");
    delete comparable.spreads;
    comparable.version = 2;
  }
  if (fontUpgrade) delete comparable.embeddedFonts;
  if (JSON.stringify(comparable) !== JSON.stringify(prior)) {
    throw Error("出版资源清单已变化，请重新下载整本排版。");
  }

  // Keep the completed download readable until all replacement fonts have verified checksums.
  const replacements = [];
  if (fontUpgrade) {
    const wanted = new Set(manifest.embeddedFonts);
    for (const [index, file] of manifest.files.entries()) {
      if (!wanted.delete(file.path)) continue;
      if (!file.type.startsWith("font/")) throw Error("出版字体不在资源清单内。");
      const previous = await one("assets", ...key, index);
      const { bytes, checksum, type } = await publicationFile(root, manifest, file);
      if (!previous || bytes.length !== previous.blob.size) throw Error("本机字体与出版清单不符。");
      replacements.push({ ...previous, checksum, blob: new Blob([bytes], {type}) });
    }
    if (wanted.size) throw Error("出版字体不在资源清单内。");
  }
  await transaction(["books", "assets"], "readwrite", async s => {
    const live = await read(s.books.get([book.owner, book.id]));
    const record = await read(s.assets.get([...key, -1]));
    if (owner !== book.owner || !sameLogin() || live?.gen !== book.gen ||
        JSON.stringify(record?.publication) !== JSON.stringify(prior)) return;
    for (const asset of replacements) await read(s.assets.put(asset));
    await read(s.assets.put({ ...record, publication: manifest }));
  });
}

async function downloadEdition(job, signal, checkpoint) {
  const key = [job.owner, job.id, job.gen];
  const saved = await one("assets", ...key, -1);
  const { manifest, root } = await editionManifest(job.id, signal, saved?.publication?.version || 1,
    Array.isArray(saved?.publication?.embeddedFonts));
  if (JSON.stringify(manifest) !== JSON.stringify(saved?.publication))
    throw Error("出版资源清单已改变，请放弃此次任务后重新下载。");
  for (let i = job.assetCursor; i < job.assetCount; i++) {
    await checkpoint?.();
    const file = manifest.files[i];
    const { bytes, checksum, type } = await bookTransfer.asset(job,i,publicationPath(root,manifest,file),file.type,signal)
      ?? await publicationFile(root, manifest, file, signal);
    if (signal.aborted || owner !== job.owner || !sameLogin())
      throw Error("下载已暂停。");
    const advanced = await stageAsset(job, i, bytes, checksum, type);
    if (!advanced) return;
    await renderShelf();
  }
}

function publicationResources(book, manifest) {
  // Blob addresses live only for this open reader. Project relative CSS URLs and imports
  // have been tokenized by Rust and bound to declared files in this exact book.
  const urls = new Map(),
    paths = new Map(manifest.files.map((f, i) => [f.path, i]));
  const marker = new RegExp("urn:reader-rs:" + book.id + ":(\\d+):", "g");
  let closed = false;
  async function resource(index, ancestors) {
    if (closed || owner !== book.owner || !sameLogin())
      throw Error("当前下载已关闭。");
    if (urls.has(index)) return urls.get(index);
    if (ancestors.has(index) || ancestors.size >= 96) return "about:blank";
    const file = manifest.files[index];
    const stored = await one("assets", book.owner, book.id, book.gen, index);
    if (!file || !stored) throw Error("本机出版资源缺失，请重新下载。");
    const bytes = new Uint8Array(await stored.blob.arrayBuffer());
    if (sha256(bytes) !== stored.checksum)
      throw Error("本机出版资源校验失败，请重新下载。");
    let blob = stored.blob;
    if (file.type.startsWith("text/") || file.type==="image/svg+xml") {
      const text = new TextDecoder().decode(bytes);
      const refs = new Map();
      const branch = new Set(ancestors).add(index);
      for (const m of text.matchAll(marker)) {
        const child = Number(m[1]);
        if (!refs.has(child)) refs.set(child, await resource(child, branch));
      }
      const resolved = text.replace(marker, (_, n) => refs.get(Number(n)));
      blob = new Blob([resolved], { type: file.type });
    }
    if (closed || owner !== book.owner || !sameLogin())
      throw Error("当前下载已关闭。");
    if (!urls.has(index)) urls.set(index, URL.createObjectURL(blob));
    return urls.get(index);
  }
  return {
    source: (path) => resource(paths.get(path), new Set()),
    release() {
      closed = true;
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    },
  };
}

async function openDownloadedEdition(at) {
  const book = current;
  if (!book?.assetCount) return;
  const record = await one("assets", book.owner, book.id, book.gen, -1);
  if (!record?.publication) throw Error("本机缺少出版资源清单，请重新下载。");
  const pos = await one("positions", book.owner, book.id);
  const state = { book, corrections: book.corrections, page: activePage.number, text: activePage.text };
  const asset = publicationResources(book, record.publication);
  const text = async (page) => {
    const row = await one("pages", book.owner, book.id, book.gen, page);
    if (!row || sha256(row.text) !== row.sha256)
      throw Error("本机文字页校验失败，请重新下载。");
    return row.text;
  };
  try {
    await showEdition(
      state,
      record.publication,
      at || { page: pos.page, offset: pos.offset },
      {
        ...asset,
        text,
        editor: $("editor"),
        save: (page, offset) =>
          saveLocalPosition(book.owner, book.id, page, offset),
        edit: async (item) => {
          const match = (await list("notes", book.owner, book.id)).find(
            (n) => !n.localOnly && n.dirty !== "delete" && sameRange(n, item),
          );
          edit(
            match || {
              ...item,
              key: "n-" + uid(),
              serverId: null,
              revision: 0,
            },
          );
        },
        async *notes(section) {
          const result = [],
            pages = new Map();
          for (const n of await list("notes", book.owner, book.id)) {
            if (
              n.page < section.firstPage ||
              n.page >= section.firstPage + section.starts.length ||
              n.dirty === "delete"
            )
              continue;
            if (!pages.has(n.page))
              pages.set(n.page, Array.from(await text(n.page)));
            const chars = pages.get(n.page);
            const part=notePart(n,n.page);
            if (!part || chars.slice(part.offset, part.endOffset).join("") !== part.quote)
              continue;
            result.push({
              ...n,
              anchor: "matched",
              publicationOffset: scalarCount(chars.slice(0, n.offset).join("")),
            });
          }
          yield result;
        },
        close: (view) => turnPage(view.at.page, view.at.offset, null, true),
      },
    );
  } catch (e) {
    asset.release();
    throw e;
  }
}
