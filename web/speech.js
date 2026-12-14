"use strict";

let narration = null;
let speechPort = null;
let androidVoices = [];
let androidError = "";
let nativeBackground = false, serverBackground = false;
let httpVoices = [];
const speechPageId = crypto.getRandomValues(new Uint32Array(2)).join("-");
let speechSequence = 0;
let nativeUtterance = null;
let optionsFor = null;

function speechActive(run) {
  return narration === run && run.playing && reading === run.state && !$("reader").hidden;
}
function speechControls() {
  const playing = Boolean(narration?.playing);
  $("speechTransport").hidden = !narration && !$("speechTools").open;
  $("speechTransport").classList.toggle("speechFloating", Boolean(narration));
  $("speechStart").hidden = playing;
  $("speechStart").textContent = narration ? "继续朗读" : "从当前位置朗读";
  $("speechPause").hidden = !playing;
  $("speechStop").hidden = !narration;
  $("speechSelection").hidden = playing;
  $("speechBackground").hidden = playing || !nativeBackground || !serverBackground ||
    $("speechEngine").value!=="android" || !$("speechVoice").value;
}
function silence(run) {
  clearTimeout(run.timer);
  run.playing = false;
  run.abort.abort();
  run.cancelPlayback?.();
  run.cancelPlayback = null;
  if (run.engine === "android") speechPort?.postMessage(JSON.stringify({type:"stop"}));
}
function stopSpeech(message = "") {
  if (narration) silence(narration);
  narration = null;
  $("speechStatus").textContent = message;
  speechControls();
}
function pauseSpeech(message = "已暂停，继续时从当前句起读") {
  if (!narration?.playing) return;
  silence(narration);
  $("speechStatus").textContent = message;
  speechControls();
}
let speechBookKey = null;
function showSpeechBookmark() {
  $("resumeNarration").hidden = !(speechPort && speechBookKey && localStorage.getItem(speechBookKey));
}
function bindSpeechAccount(identity) {
  speechBookKey = "reader.speech.last." + JSON.stringify([identity.instance,identity.account]);
  showSpeechBookmark();
}
function resetSpeechSession() {
  if (speechBookKey) localStorage.removeItem(speechBookKey);
  speechBookKey = null;
  showSpeechBookmark();
  stopSpeech();
  speechPort?.postMessage(JSON.stringify({type:"logout"}));
  serverBackground = false;
  httpVoices = [];
  optionsFor = null;
  $("speechTools").open = false;
}

function sentenceAt(chars, offset) {
  while (offset < chars.length && !chars[offset].trim()) offset++;
  if (offset >= chars.length) return null;
  let end = offset;
  while (end < chars.length && end - offset < 220) {
    const ch = chars[end++];
    if (/[。！？；.!?;\n]/u.test(ch)) {
      while (end < chars.length && end - offset < 240 && /[。！？.!?」』”’）)"]/u.test(chars[end])) end++;
      break;
    }
  }
  return {offset, end, text:chars.slice(offset,end).join("")};
}

function speechPreference(setting) {
  return "reader.speech." + (user?.id ?? user?.name ?? "") + "." + setting;
}
function orderedVoices(voices) {
  const rank = v => (v.remote ? 2 : 0) + (/^(zh|cmn|yue)(-|$)/i.test(v.lang) ? 0 : 1);
  return voices.sort((a,b)=>rank(a)-rank(b) || a.name.localeCompare(b.name));
}
function showVoices() {
  const engine = $("speechEngine").value;
  const select = $("speechVoice");
  $("speechEndpointNote").hidden = engine !== "http";
  const preferred = localStorage.getItem(speechPreference(engine + ".voice"));
  let voices;
  if (engine === "android") voices = androidVoices;
  else if (engine === "http") voices = httpVoices.map(id=>({id,name:id}));
  else voices = (window.speechSynthesis?.getVoices() || []).map(v=>({
    id:v.voiceURI, name:v.name, lang:v.lang, remote:!v.localService,
  }));
  select.replaceChildren();
  for (const voice of orderedVoices([...voices])) {
    select.add(new Option([voice.name,voice.lang,voice.remote ? "在线音色" : ""].filter(Boolean).join(" · "),voice.id));
  }
  if (!select.options.length) select.add(new Option(engine === "browser" ? "浏览器默认音色" : "暂无音色", ""));
  if (preferred && [...select.options].some(o=>o.value===preferred)) select.value=preferred;
  speechControls();
}
function speechEngines() {
  const select = $("speechEngine");
  const preferred = localStorage.getItem(speechPreference("engine"));
  select.replaceChildren();
  if (speechPort) select.add(new Option("Android 系统朗读","android"));
  if ("speechSynthesis" in window) select.add(new Option("浏览器朗读","browser"));
  if (httpVoices.length) select.add(new Option("服务器 HTTP 朗读","http"));
  if (preferred && [...select.options].some(o=>o.value===preferred)) select.value=preferred;
  showVoices();
}
async function loadSpeechOptions() {
  const owner = token;
  speechEngines();
  if (speechPort) speechPort.postMessage(JSON.stringify({type:"voices"}));
  if (optionsFor === owner) return;
  const options = await api("/speech/options");
  if (token !== owner) return;
  httpVoices = options.voices;
  optionsFor = owner;
  serverBackground = options.nativeNarrationVersion>=1;
  speechEngines();
}
function handleNativeSpeech(event) {
  let msg;
  try {msg = JSON.parse(event.data);} catch {return;}
  if(msg.type==="returned" && reading?.book.id===msg.book && !$("reader").hidden){
    const book=reading.book;
    action(async()=>{
      await openBook(book);
      if(speechBookKey) localStorage.removeItem(speechBookKey);
      showSpeechBookmark();
    });
    return;
  }
  if (msg.type === "voices" || msg.type === "unavailable") {
    nativeBackground=msg.background===true;
    androidVoices = msg.voices || [];
    androidError = msg.message || "";
    if ($("speechEngine").value === "android") {
      showVoices();
      if (androidError) $("speechStatus").textContent=androidError;
    }
    return;
  }
  if (msg.type === "interrupted" && narration?.engine === "android") {
    pauseSpeech(msg.message);
    return;
  }
  if (nativeUtterance?.id === msg.id) nativeUtterance.receive(msg);
}

async function speakSentence(run, part, started) {
  const {state, engine, voice, rate} = run;
  let blobUrl;
  let audio;
  if (engine === "http") {
    const response = await fetch(root + "/books/" + state.book.id + "/speech", {
      method:"POST", headers:{"Content-Type":"application/json", Authorization:"Bearer " + token},
      body:JSON.stringify({page:state.page,offset:part.offset,correction_revision:state.corrections?.revision,length:part.end-part.offset,voice,speed:rate}),
      signal:run.abort.signal, cache:"no-store",
    });
    if (!response.ok) {
      const error=await response.json().catch(()=>({}));
      throw Error(error.error?.message || "HTTP 朗读失败 · " + response.status);
    }
    const blob = await response.blob();
    if (!speechActive(run)) return;
    blobUrl = URL.createObjectURL(blob);
    audio = new Audio(blobUrl);
  }
  try {
    await new Promise((resolve,reject)=>{
      let cancel = ()=>{};
      let settled = false;
      const done = error => {
        if (settled) return;
        settled = true;
        run.cancelPlayback = null;
        if (error) reject(Error(error)); else resolve();
      };
      run.cancelPlayback = () => {cancel(); done();};
      if (engine === "http") {
        cancel = () => {audio.onended=audio.onerror=audio.onplaying=null; audio.pause();};
        audio.onplaying=started;
        audio.onended=()=>done();
        audio.onerror=()=>done("该设备无法播放朗读服务返回的音频");
        audio.play().catch(e=>done(e.message));
      } else if (engine === "android") {
        const id = speechPageId + "-" + (++speechSequence);
        nativeUtterance = {id,receive:msg=>{
          if (msg.type==="start") started();
          if (msg.type==="done" || msg.type==="error") {
            nativeUtterance=null;
            done(msg.type==="error" ? msg.message || "系统朗读失败" : null);
          }
        }};
        cancel=()=>{nativeUtterance=null;};
        speechPort.postMessage(JSON.stringify({type:"speak",id,text:part.text,voice,rate}));
      } else {
        const synth = window.speechSynthesis;
        const utterance = new SpeechSynthesisUtterance(part.text);
        const selected = synth.getVoices().find(v=>v.voiceURI===voice);
        if (selected) utterance.voice=selected;
        utterance.lang=selected?.lang || "zh-CN";
        utterance.rate=rate;
        utterance.onstart=started;
        utterance.onend=()=>done();
        utterance.onerror=e=>done("浏览器朗读失败 · " + e.error);
        cancel=()=>{utterance.onend=utterance.onerror=utterance.onstart=null; synth.cancel();};
        synth.speak(utterance);
      }
    });
  } finally {
    if (audio) {
      audio.onended=audio.onerror=audio.onplaying=null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    if (blobUrl) URL.revokeObjectURL(blobUrl);
  }
}

async function narrate(run) {
  const state=run.state;
  let chars=Array.from(state.projection.text);
  const chapter=currentChapter(state,state.page,state.projection.source(run.cursor));
  const index=state.toc.indexOf(chapter);
  const until=run.limit==="chapter" && index>=0 ? state.toc[index+1] : null;
  const trimChapter=() => {
    if (until?.page===state.page && until.offset>0) chars=chars.slice(0,state.projection.view(until.offset));
  };
  trimChapter();
  while (speechActive(run)) {
    const part=sentenceAt(chars, run.cursor);
    if (!part) {
      const next=adjacentPage(state,1);
      if (next==null || (run.limit==="chapter" && (until?.page===state.page || currentChapter(state,next)!==chapter))) {
        stopSpeech(next==null ? "已读到本书结尾" : "本章朗读完毕");
        return;
      }
      await turn(next,0,null,run);
      if (!speechActive(run)) return;
      chars=Array.from(state.projection.text);
      trimChapter();
      run.cursor=0;
      continue;
    }
    run.cursor=part.offset;
    const origin=state.projection.source(part.offset);
    renderPassage({page:state.page,text:state.text},origin,{viewRange:{start:part.offset,end:part.end}});
    $("speechStatus").textContent="正在朗读 · "+positionLabel(state.page,origin);
    let write;
    const started=()=>{
      if (!speechActive(run) || write) return;
      bookNavigator.stopGesture();
      state.offset=state.bookmarkOffset=origin;
      write=saveReadingPosition(state,state.page,origin).catch(error=>{
        if (speechActive(run)) stopSpeech(error.message);
      });
    };
    await speakSentence(run,part,started);
    if (!speechActive(run)) return;
    started();
    await write;
    if (speechActive(run)) run.cursor=part.end;
  }
}
function startSpeech(selected = false) {
  const state=reading;
  if (!state || narration?.playing) return;
  const engine=$("speechEngine").value;
  const voice=$("speechVoice").value;
  if (!engine) { $("speechStatus").textContent="此设备没有可用的朗读方式"; return; }
  if (engine==="android" && !voice) {
    $("speechStatus").textContent=androidError || "正在读取系统音色，请稍后重试";
    speechPort.postMessage(JSON.stringify({type:"voices"}));
    return;
  }
  if (selected && state.selectionOffset==null) return;
  const cursor=selected ? state.projection.view(state.selectionOffset) : narration?.cursor ?? state.projection.view(state.offset);
  if (cursor==null) return;
  listening.pauseForMedia();
  const run={state,engine,voice,rate:Number($("speechRate").value),limit:$("speechTimer").value,
    cursor,playing:true,abort:new AbortController()};
  narration=run;
  if (Number(run.limit)>0) run.timer=setTimeout(()=>pauseSpeech("已到定时时间"),Number(run.limit)*60000);
  speechControls();
  narrate(run).catch(error=>{if (speechActive(run)) stopSpeech(error.message);});
}

function initSpeech() {
  window.addEventListener("message",event=>{
    if (event.data!=="reader-rs-speech-v1" || !event.ports[0] || event.source) return;
    speechPort?.close();
    speechPort=event.ports[0];
    speechPort.onmessage=handleNativeSpeech;
    showSpeechBookmark();
    if ($("speechTools").open) {speechEngines();speechPort.postMessage(JSON.stringify({type:"voices"}));}
  });
  window.speechSynthesis?.addEventListener("voiceschanged",()=>{if ($("speechEngine").value==="browser") showVoices();});
  $("speechTools").ontoggle=()=>{
    speechControls();
    if ($("speechTools").open && reading) {
      const rate=localStorage.getItem(speechPreference("rate"));
      if (rate && [...$("speechRate").options].some(o=>o.value===rate)) $("speechRate").value=rate;
      loadSpeechOptions().catch(e=>{$("speechStatus").textContent=e.message;});
    }
  };
  $("resumeNarration").onclick=()=>action(async()=>{
    const key=speechBookKey;
    const id=key && localStorage.getItem(key);
    if(!id)return;
    const books=await api("/books");
    if(key!==speechBookKey)return;
    const book=books.find(b=>b.id===id);
    if(!book){
      localStorage.removeItem(key);
      showSpeechBookmark();
      throw Error("此书已移出当前书库");
    }
    await openBook(book);
    $("speechTools").open=true;
  });
  $("speechBackground").onclick=()=>action(async()=>{
    const state=reading, account=token;
    if(!state || !nativeBackground || !serverBackground || !speechPort)return;
    const voice=$("speechVoice").value, timer=$("speechTimer").value;
    if(!voice)throw Error("请先选择已安装的 Android 系统音色");
    const offset=narration?.state===state ? state.projection.source(narration.cursor) : state.offset;
    stopSpeech();
    await state.progressWrite;
    const chapter=currentChapter(state,state.page,offset), index=state.toc.indexOf(chapter);
    const until=timer==="chapter" && index>=0 ? state.toc[index+1] : null;
    const reply=await api("/books/"+state.book.id+"/narration","POST",{
      page:state.page,offset,revision:state.revision,correctionRevision:state.corrections?.revision ?? state.correctionRevision,
      until:until?{page:until.page,offset:until.offset||0}:null
    });
    if(token!==account || reading!==state || document.hidden)return;
    listening.pauseForMedia();
    if(speechBookKey){
      localStorage.setItem(speechBookKey,state.book.id);
      showSpeechBookmark();
    }
    speechPort.postMessage(JSON.stringify({...reply,type:"background",book:state.book.id,voice,
      rate:Number($("speechRate").value),minutes:timer==="chapter"?0:Number(timer)}));
  });
  $("speechStart").onclick=()=>startSpeech();
  $("speechSelection").onclick=()=>startSpeech(true);
  $("speechPause").onclick=()=>pauseSpeech();
  $("speechStop").onclick=()=>stopSpeech("已停止");
  $("speechEngine").onchange=()=>{
    pauseSpeech("朗读方式已更改，点继续生效");
    localStorage.setItem(speechPreference("engine"),$("speechEngine").value);
    showVoices();
    $("speechStatus").textContent=androidError && $("speechEngine").value==="android" ? androidError : "";
  };
  $("speechVoice").onchange=()=>{
    pauseSpeech("音色已更改，点继续生效");
    localStorage.setItem(speechPreference($("speechEngine").value+".voice"),$("speechVoice").value);
  };
  $("speechRate").onchange=()=>{
    pauseSpeech("语速已更改，点继续生效");
    localStorage.setItem(speechPreference("rate"),$("speechRate").value);
  };
  $("speechTimer").onchange=()=>pauseSpeech("定时已更改，点继续生效");
  document.addEventListener("visibilitychange",()=>{if (document.hidden) pauseSpeech();});
  window.addEventListener("pagehide",()=>stopSpeech());
}
