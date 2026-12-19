"use strict";

// A supporting Android connector supplies an origin-specific generation. Entering a legacy
// server retires that generation so its login/logout actions stay authoritative.
const readerDeviceSession = (() => {
  const generation = /\bReaderRSDeviceSession\/(\d+)\b/.exec(navigator.userAgent)?.[1];
  const sessionKey = "reader.session", profileKey = "reader.offline.identity.v1";
  let opening;

  function database() {
    if (!opening) opening = new Promise((resolve, reject) => {
      const req = indexedDB.open("reader-rs-device-session", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("login");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { opening = null; reject(req.error); };
    });
    return opening;
  }

  async function change(mode, edit, key = "active") {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("login", mode, {durability:"strict"});
      const store = tx.objectStore("login");
      const get = store.get(key);
      let result, failure;
      get.onsuccess = () => {
        try {
          result = edit(get.result);
          if (mode === "readwrite" && result !== get.result) store.put(result, key);
        } catch (e) { failure = e; tx.abort(); }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(failure || tx.error || Error("设备未能保存登录状态。"));
    });
  }

  function mirror(record) {
    if (record.profile) localStorage.setItem(profileKey, JSON.stringify(record.profile));
    else localStorage.removeItem(profileKey);
    if (record.token) localStorage.setItem(sessionKey, record.token);
    else localStorage.removeItem(sessionKey);
  }

  function requireCurrent(prior, expected) {
    if (localStorage.getItem(sessionKey) !== expected ||
        (prior?.generation === generation && prior.token !== expected)) {
      throw Error("当前账号已切换，请重新打开书房。");
    }
  }

  return {
    readPreference(key) { return change("readonly", value=>value, "preference:"+key); },
    updatePreference(key,edit) { return change("readwrite",edit,"preference:"+key); },
    writePreference(key,value) { return change("readwrite", ()=>value, "preference:"+key); },
    async consumePreference(key,field,expected) {
      let consumed=false;
      await change("readwrite", value=>{
        if(value && value[field]===expected){consumed=true;return null;}
        return value;
      },"preference:"+key);
      return consumed;
    },
    async permitsDownload(owner, tag) {
      if (!generation) return false;
      return change("readonly", row => row?.generation === generation && !!row.token &&
        row.profile?.owner === owner && row.profile?.tag === tag && sha256(row.token) === tag);
    },
    async restore() {
      if (generation) {
        const old = await change("readonly", row => row);
        if (old) mirror(old.generation === generation ? old : {token:null, profile:null});
      }
      return localStorage.getItem(sessionKey);
    },
    async signIn(token) {
      const record = {generation, token, profile:null};
      if (generation) await change("readwrite", () => record);
      mirror(record);
    },
    async rememberProfile(token, profile) {
      const record = {generation, token, profile};
      if (generation) await change("readwrite", prior => {
        requireCurrent(prior, token);
        if (prior?.generation === generation && prior.profile?.owner === profile.owner &&
            prior.profile.name === profile.name && prior.profile.tag === profile.tag && prior.profile.activityVersion === profile.activityVersion &&
            prior.profile.nasActivityVersion === profile.nasActivityVersion && prior.profile.notePages === profile.notePages) return prior;
        return record;
      });
      if (localStorage.getItem(sessionKey) !== token) throw Error("当前账号已切换。");
      localStorage.setItem(profileKey, JSON.stringify(profile));
    },
    async signOut(expected) {
      const signedOut = {generation, token:null, profile:null};
      if (generation) await change("readwrite", prior => {
        requireCurrent(prior, expected);
        return signedOut;
      });
      if (localStorage.getItem(sessionKey) === expected) mirror(signedOut);
    }
  };
})();
