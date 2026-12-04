"use strict";

// The online and downloaded players use the same millisecond timeline.
function audioGuide(audio, data) {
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
      let lo=0,hi=cues.length;
      const ms=Math.round(audio.currentTime*1000);
      while(lo<hi){const mid=(lo+hi)>>>1;if(cues[mid].ms<=ms)lo=mid+1;else hi=mid;}
      if(current!==lo-1){current=lo-1;select.selectedIndex=lo;}
    }
    for(const event of ["timeupdate","seeked","loadedmetadata","durationchange","emptied"])audio.addEventListener(event,update);
    update();panel.append(group);
  }
  selector("文件内章节",data?.chapters);
  selector("同步歌词",data?.lines);
  if(data?.text){
    const detail=document.createElement("details"),title=document.createElement("summary"),body=document.createElement("p");
    title.textContent="歌词";body.style.whiteSpace="pre-wrap";body.textContent=data.text;
    detail.append(title,body);panel.append(detail);
  }
  return panel;
}
