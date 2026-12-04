"use strict";
importScripts("/vendor/js-sha256/sha256.js");
self.onmessage = async ({ data: file }) => {
  try {
    const hash = sha256.create();
    const block = 4 * 1024 * 1024;
    for (let at = 0; at < file.size; at += block) {
      const part = await file.slice(at, at + block).arrayBuffer();
      hash.update(new Uint8Array(part));
      self.postMessage({ read: at + part.byteLength });
    }
    self.postMessage({ sha256: hash.hex() });
  } catch (e) {
    self.postMessage({ error: e.message || "无法读取选中的文件" });
  }
};
