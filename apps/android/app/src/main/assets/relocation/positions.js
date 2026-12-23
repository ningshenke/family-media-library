"use strict";

// This script runs only in the APK's network-disabled view of one selected origin.
addEventListener("message", event => {
  if (event.source || event.data !== "storage" || !event.ports[0]) return;
  const port = event.ports[0];
  async function handle({op, scope, input}) {
    const token = await readerDeviceSession.restore();
    if (!token) throw Error("请先在此地址登录原账号。");
    if (scope.side === "destination" && op === "session") return {token, tag:sha256(token)};
    if (scope.side === "destination" && op === "tag") return {tag:sha256(token)};
    if (scope.side === "destination" && op === "groupCheck") {
      if (sha256(token) !== input.tag) throw Error("新书房账号已切换，请重新确认。");
      if ((await copyGroups.read(input.owner))?.pending?.length)
        throw Error("新地址也有未同步的整理设置，请先在新地址的离线书房同步。");
      return {};
    }
    if (scope.side === "destination" && ["transferBegin","transferAppend","transferReady"].includes(op)) {
      if (sha256(token) !== input.tag) throw Error("新书房账号已切换，请重新确认。");
      return receiveTransfer(op,input);
    }
    if (scope.side !== "source") throw Error("不支持此操作。");
    const profile = JSON.parse(localStorage.getItem("reader.offline.identity.v1"));
    if (!profile || !await readerDeviceSession.permitsDownload(profile.owner, profile.tag))
      throw Error("旧地址没有当前账号可用的离线登录记录。");
    if (op === "identity") return {owner:profile.owner, name:profile.name, tag:profile.tag};
    if (input.owner !== profile.owner) throw Error("旧地址的账号已切换。");
    if (["groupBegin","groupPage","groupStage","groupFinish"].includes(op)) {
      if (profile.tag !== input.sourceTag) throw Error("旧地址登录已变化，请重新核对。");
      return movedGroups(op,profile.owner,input);
    }
    if (["bookTasks","bookTask","bookPages","bookAsset","bookSlice"].includes(op)) return readBookTask(op,profile.owner,input);
    if (["partialList","partialJob","partialRead","partialAccess"].includes(op)) return readTransfer(op, profile.owner, input);
    if (["mediaList", "mediaPoint", "mediaFinish", "mediaAccess"].includes(op)) return movedMedia(op, profile.owner, input);
    if (["noteList", "noteDraft", "noteFinish"].includes(op)) return movedNotes(op, profile.owner, input);
    if (["bookmarkList", "bookmarkDraft", "bookmarkReserve", "bookmarkFinish"].includes(op))
      return movedBookmarks(op, profile.owner, input);
    if (op === "list") {
      return transaction(["books", "positions"], "readonly", async s => {
        const positions = await read(s.positions.getAll(prefix(profile.owner)));
        const items = [];
        for (const pos of positions.filter(p => p.dirty)) {
          const book = await read(s.books.get([pos.owner, pos.id]));
          if (book) items.push({id:pos.id, title:book.title});
        }
        return {items};
      });
    }
    return transaction(["books", "positions", "pages"], op === "finish" ? "readwrite" : "readonly", async s => {
      const key = [profile.owner, input.id];
      const pos = await read(s.positions.get(key));
      const book = await read(s.books.get(key));
      if (!book || !pos?.dirty || (input.stamp && input.stamp !== pos.stamp))
        throw Error("旧下载的位置已变化，请刷新后重新核对。");
      if (op === "point") {
        const page = await read(s.pages.get([...key, book.gen, pos.page]));
        if (!page || !/^[a-f0-9]{64}$/.test(page.sha256)) throw Error("此位置缺少已下载的原文页。");
        return {page:pos.page, offset:pos.offset, revision:pos.revision, stamp:pos.stamp, sha256:page.sha256};
      }
      if (op !== "finish" || !input.stamp) throw Error("无法确认本机位置。");
      const next = cleanPosition(profile.owner, input.id, input.remote);
      next.kept = (pos.page !== next.page || pos.offset !== next.offset) ? {page:pos.page,offset:pos.offset} : pos.kept;
      await read(s.positions.put(next));
      return {};
    });
  }
  port.onmessage = async e => {
    let id;
    try {
      const packet = JSON.parse(e.data);
      id = packet.id;
      port.postMessage(JSON.stringify({id, result:await handle(packet)}));
    } catch (error) { port.postMessage(JSON.stringify({id, error:error.message})); }
  };
  port.postMessage('{"ready":true}');
});
