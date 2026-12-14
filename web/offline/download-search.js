"use strict";

// Keep matching across adjacent text pages without joining an entire download.
// Locations count Unicode scalar values, as they do in the server's text search.
async function* searchDownload(query, signal) {
  const book = current, plan = book.plan;
  const live = () => !signal.aborted && current === book && owner === book.owner && sameLogin();
  const getBatch = async (start, count) => {
    const numbers=Array.from({length:count},(_,i)=>numberAt(plan,start+i));
    const pages=await transaction(["pages"], "readonly", store=>Promise.all(numbers.map(n=>read(store.pages.get([book.owner,book.id,book.gen,n])))));
    return pages.map(page=>page && sha256(page.text)===page.sha256 ? page : null);
  };
  yield* matchTextPages(query,book,plan.count,live,getBatch);
}

async function* matchTextPages(query, book, pageCount, live, getBatch) {
  const whitespace = /\p{White_Space}/u;
  const fold = ch => ch >= "A" && ch <= "Z" ? ch.toLowerCase() : ch;
  const needle = Array.from(query).filter(ch => !whitespace.test(ch)).map(fold);
  if (!needle.length || needle.length > 200) throw Error("请输入 1 到 200 个非空白字符。");

  const prefix = new Uint32Array(needle.length);
  for (let i = 1, length = 0; i < needle.length; i++) {
    while (length && needle[i] !== needle[length]) length = prefix[length - 1];
    if (needle[i] === needle[length]) length++;
    prefix[i] = length;
  }
  const pages = new Uint32Array(needle.length), offsets = new Uint32Array(needle.length);
  const displayOffsets = new Uint32Array(needle.length);
  const positions = new Float64Array(needle.length);
  const context = new Array(192);
  const headings = new Map();
  for (const chapter of book.toc) {
    if (!headings.has(chapter.page)) headings.set(chapter.page,new Set());
    headings.get(chapter.page).add(chapter.offset || 0);
  }
  let matched = 0, normalized = 0, raw = 0, missing = 0;
  const batchSize = 32;
  for (let start = 0; start < pageCount && live(); start += batchSize) {
    const count = Math.min(batchSize, pageCount - start);
    const batch=await getBatch(start,count);
    for (let i = 0; i < batch.length && live(); i++) {
      const page = batch[i];
      if (!page) {
        missing++;
        matched = normalized = raw = 0;
        continue;
      }
      const projection = textProjection(page.text,book.corrections?.items,page.number);
      const starts = new Set(Array.from(headings.get(page.number) || [], n=>projection.view(n)));
      let offset = 0, units = 0;
      for (const ch of projection.text) {
        if (starts?.has(offset)) matched = normalized = raw = 0;
        if (offset && offset % 8192 === 0) {
          await new Promise(resolve => setTimeout(resolve, 0));
          if (!live()) return;
        }
        units += ch.length;
        context[raw % context.length] = ch;
        raw++;
        if (!whitespace.test(ch)) {
          const slot = normalized % needle.length;
          pages[slot] = page.number;
          offsets[slot] = projection.source(offset);
          displayOffsets[slot] = offset;
          positions[slot] = raw - 1;
          normalized++;
          const value = fold(ch);
          while (matched && value !== needle[matched]) matched = prefix[matched - 1];
          if (value === needle[matched]) matched++;
          if (matched === needle.length) {
            const first = normalized % needle.length;
            const left=Math.max(0, positions[first]-16, raw-context.length);
            let excerpt=left>positions[first] ? "…" : "";
            const excerptStart=excerpt.length+Math.max(0,positions[first]-left);
            const excerptEnd=excerpt.length+raw-left;
            for (let n=left;n<raw;n++)
              excerpt += context[n % context.length];
            excerpt += projection.text.slice(units, units + 26).replace(/[\uD800-\uDBFF]$/, "");
            yield {hit: {start: {page: pages[first], offset: offsets[first]},
              end: {page: page.number, offset: projection.source(offset+1,true)},
              displayStart:{page:pages[first],offset:displayOffsets[first]},
              displayEnd:{page:page.number,offset:offset+1}, excerpt, excerptStart, excerptEnd}};
            if (!live()) return;
            matched = prefix[matched - 1];
          }
        }
        offset++;
      }
      if (starts.has(offset)) matched = normalized = raw = 0;
    }
    if (live()) yield {progress: "已检查 " + (start + count) + " / " + pageCount +
      " 页" +
      (missing ? "，其中 " + missing + " 页缺失或校验失败，结果可能不完整" : "")};
  }
}
