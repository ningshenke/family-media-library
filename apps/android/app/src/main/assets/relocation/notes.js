"use strict";

async function movedNotes(op, owner, input) {
  if (op === "noteList") {
    const limit = 25;
    return transaction(["books", "notes"], "readonly", async s => {
      const range = input.after ? IDBKeyRange.bound([owner, ...input.after], [owner, []], true) : prefix(owner);
      const found = await new Promise((resolve, reject) => {
        const items = [];
        const cursor = s.notes.openCursor(range);
        cursor.onerror = () => reject(cursor.error);
        cursor.onsuccess = () => {
          const row = cursor.result;
          if (!row) { resolve(items); return; }
          const n = row.value;
          if (n.dirty && !n.localOnly) items.push({id:n.id, key:n.key, page:n.page, offset:n.offset,
            excerpt:Array.from(n.quote).slice(0,24).join(""), deleting:n.dirty === "delete"});
          if (items.length > limit) resolve(items);
          else row.continue();
        };
      });
      const items = found.slice(0, limit);
      const titles = new Map();
      for (const item of items) {
        if (!titles.has(item.id)) titles.set(item.id, (await read(s.books.get([owner,item.id])))?.title || "已下载书籍");
        item.title = titles.get(item.id);
      }
      const last = items[items.length-1];
      return {items, after:found.length > limit ? [last.id,last.key] : null};
    });
  }

  return transaction(["books","notes","pages"], op === "noteFinish" ? "readwrite" : "readonly", async s => {
    const key = [owner,input.id,input.key];
    const live = await read(s.notes.get(key));
    const book = await read(s.books.get([owner,input.id]));
    if (!book || !live?.dirty || live.localOnly || (input.stamp && live.stamp !== input.stamp))
      throw Error("手机上的批注已变化，请重新核对。");
    if (op === "noteDraft") {
      const page = await read(s.pages.get([owner, input.id, book.gen, live.page]));
      if (!page || Array.from(page.text).slice(live.offset,live.endOffset).join("") !== live.quote)
        throw Error("旧下载的原文与摘录不符，草稿仍保存在手机。");
      return {stamp:live.stamp, deleting:live.dirty === "delete", serverId:live.serverId,
        revision:live.revision, record:{book:input.id, page:live.page, offset:live.offset,
          endOffset:live.endOffset, quote:live.quote, color:live.color, note:live.note, tags:live.tags}};
    }
    if (op !== "noteFinish" || !input.stamp) throw Error("无法确认这条批注。");
    // The old book still uses its previous pagination. Retain a local-only copy at that anchor.
    const remote = input.relocated ? null : input.current;
    let separateCopy = false;
    if (remote && "s"+remote.id !== live.key) {
      const other = await read(s.notes.get([owner,input.id,"s"+remote.id]));
      // Two databases may allocate the same numeric ID to different notes after a backup.
      separateCopy = !!other && (!!other.dirty || other.page !== live.page || other.offset !== live.offset ||
                                 other.endOffset !== live.endOffset || other.quote !== live.quote);
    }
    await advanceNotes(s.books, owner, input.id);
    await read(s.notes.delete(key));
    if (input.keepCopy && live.dirty !== "delete")
      await read(s.notes.put({...live, key:"copy-"+uid(), localOnly:true, serverId:null, revision:0,
        conflict:null, dirty:null, stamp:uid()}));
    if (remote) {
      const row = noteFromServer(owner,input.id,{...live,...remote,anchor:"matched"});
      if (separateCopy) Object.assign(row, {key:"copy-"+uid(), localOnly:true, serverId:null, revision:0, stamp:uid()});
      await read(s.notes.put(row));
    }
    return {separateCopy};
  });
}
