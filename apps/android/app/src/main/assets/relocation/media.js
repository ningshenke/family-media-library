"use strict";

async function movedMedia(op, owner, input) {
  if (op === "mediaList") return mediaStore.pendingPage(owner, input.after, 20);
  const point = await mediaStore.point(owner, input.key);
  if (!point?.dirty || !point.stamp || !point.chapter) throw Error("手机上的播放位置已变化，请重新核对。");
  if (op === "mediaPoint") {
    const {key, kind, work, chapter, positionMs, durationMs, revision, workRevision, collectionId, library, stamp, finished} = point;
    return {key, kind, work, chapter, positionMs, durationMs, revision, workRevision, collectionId, library, stamp, finished};
  }
  if (op === "mediaAccess" && point.library) {
    await mediaStore.availability(owner, point.key, input.unavailable);
    return {};
  }
  if (op !== "mediaFinish" || input.stamp !== point.stamp) throw Error("手机上的播放位置已变化，请重新核对。");
  await mediaStore.acknowledge({...point, stamp:input.stamp, revision:input.revision, workRevision:input.workRevision},
    input.remote, input.written ? "written" : "saved", true);
  return {};
}
