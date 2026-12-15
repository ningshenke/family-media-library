"use strict";

// One timeline for streamed and downloaded audio. Keep scroll inside the lyrics,
// even when the player is embedded in the library or hidden by the mini player.
class ListeningLyrics extends HTMLElement {
  connectedCallback() {
    this.size = new ResizeObserver(() => this.center());
    this.size.observe(this.list);
  }
  disconnectedCallback() {
    this.size.disconnect();
  }
  center() {
    const row = this.current;
    const box = this.list;
    if (!this.following || !box.clientHeight) return;
    box.scrollTop = row ? row.offsetTop - Math.max(0,(box.clientHeight-row.offsetHeight)/2) : 0;
  }
  setLines(audio,lines,stamp,onCue) {
    const list = this.list = document.createElement("div");
    list.className = "lyricLines";
    list.setAttribute("role","group");
    list.setAttribute("aria-label","同步歌词，选择一句跳转");
    const follow = document.createElement("button");
    follow.type = "button";
    follow.className = "resumeLyrics";
    follow.textContent = "回到当前歌词";
    this.append(list,follow);
    const watch = () => {
      this.following = follow.hidden = true;
      this.center();
    };
    const browse = () => {
      if (list.scrollHeight > list.clientHeight) this.following = follow.hidden = false;
    };
    follow.onclick = () => {
      if (follow.matches(":focus-visible")) this.current?.focus({preventScroll:true});
      watch();
    };
    list.addEventListener("wheel",browse,{passive:true});
    let touch;
    list.addEventListener("touchstart",e=>{touch=e.touches[0];},{passive:true});
    list.addEventListener("touchmove",e=>{
      if(!touch || e.touches.length!==1)return;
      const p=e.touches[0],dy=Math.abs(p.clientY-touch.clientY);
      if(dy>6 && dy>Math.abs(p.clientX-touch.clientX))browse();
    },{passive:true});
    list.addEventListener("pointerdown",e=>{
      if(e.clientX-list.getBoundingClientRect().left>=list.clientWidth) browse();
    });
    list.addEventListener("keydown",e=>{
      if (["Tab","PageDown","PageUp","ArrowDown","ArrowUp","Home","End"].includes(e.key)) browse();
    });
    list.addEventListener("focusin",e=>{
      if (e.target.matches(":focus-visible") && e.target!==this.current) browse();
    });
    for (const cue of lines) {
      const row = document.createElement("button");
      const time = document.createElement("span"), lyric = document.createElement("span");
      row.type = "button";
      time.textContent = stamp(cue.ms);
      lyric.textContent = cue.text;
      row.append(time,lyric);
      row.onclick = () => {
        if (!(Number.isFinite(audio.duration) && audio.duration>0)) return;
        audio.currentTime = Math.min(audio.duration,cue.ms/1000);
        watch();
        update();
      };
      list.append(row);
    }
    let last = -2;
    const update = () => {
      const at = guideIndex(lines,audio.currentTime);
      if (last===at) return;
      last = at;
      this.current?.removeAttribute("aria-current");
      this.current = list.children[at];
      this.current?.setAttribute("aria-current","true");
      onCue?.(audio,lines[at]?.text || "");
      this.center();
    };
    for (const event of ["timeupdate","seeking","seeked","loadedmetadata","emptied"]) audio.addEventListener(event,update);
    watch();
    update();
  }
}
customElements.define("listening-lyrics",ListeningLyrics);

function guideIndex(cues,seconds) {
  let lo=0,hi=cues.length;
  const ms=Math.round(seconds*1000);
  while(lo<hi){const mid=(lo+hi)>>>1;if(cues[mid].ms<=ms)lo=mid+1;else hi=mid;}
  return lo-1;
}

function audioGuide(audio, data, words, onCue) {
  const panel=document.createElement("section");
  function stamp(ms) {
    const sec=Math.floor(ms/1000);
    return [Math.floor(sec/60),String(sec%60).padStart(2,"0")].join(":");
  }
  function selector(label,cues) {
    if (!cues?.length) return;
    const group=document.createElement("label"),select=document.createElement("select");
    select.style.maxWidth="100%";
    group.append(document.createTextNode(label+" "),select);
    select.add(new Option("选择位置",""));
    for (const cue of cues) select.add(new Option(stamp(cue.ms)+"　"+cue.text,cue.ms));
    select.onchange=()=>{
      if(select.value!=="" && Number.isFinite(audio.duration))
        audio.currentTime=Math.min(audio.duration,Number(select.value)/1000);
    };
    let current=-2;
    function update() {
      select.disabled=!Number.isFinite(audio.duration) || audio.duration<=0;
      const index=guideIndex(cues,audio.currentTime);
      if(current!==index){current=index;select.selectedIndex=index+1;}
    }
    for(const event of ["timeupdate","seeked","loadedmetadata","durationchange","emptied"])audio.addEventListener(event,update);
    update();panel.append(group);
  }
  selector("文件内章节",data?.chapters);
  if (data?.lines?.length || data?.text) {
    const target = words || panel;
    if (!words) {
      const title = document.createElement("h3");
      title.textContent = data.lines?.length ? "同步歌词" : "歌词";
      panel.append(title);
    }
    if (data.lines?.length) {
      const lyrics = document.createElement("listening-lyrics");
      lyrics.setLines(audio,data.lines,stamp,onCue);
      target.append(lyrics);
    } else {
      const text = document.createElement("div");
      text.className = "plainLyrics";
      text.tabIndex = 0;
      text.textContent = data.text;
      target.append(text);
    }
  }
  return panel;
}
