"use strict";
const trackMetadata = (() => {
  const fields = [["title","曲名"],["artist","艺人"],["album","发行专辑"],["date","发行日期"]];
  let current = null, request = null;
  const values = () => Array.from($("trackEditFields").querySelectorAll("input"));
  function close() {
    request?.abort(); request=null; current=null;
    if ($("trackMetadata").open) $("trackMetadata").close();
  }
  function links(recording, release) {
    const holder=$("trackSources"); holder.replaceChildren();
    for(const [type,id,label] of [["recording",recording,"参考录音"],["release",release,"参考发行"]]){
      if(!id)continue;
      const a=element("a",label+" · MusicBrainz");
      a.href="https://musicbrainz.org/"+type+"/"+encodeURIComponent(id);
      a.target="_blank";a.rel="noopener noreferrer";holder.append(a);
    }
    $("trackForget").hidden=!user.admin || !recording;
  }
  async function open(track, refresh) {
    const login=token;
    const data=await api("/music/tracks/"+track.id+"/metadata");
    if(login!==token || $("audioBrowsing").closest("section").hidden)return;
    current={...data,id:track.id,refresh};
    $("trackHeading").textContent=data.fields.title || data.original.title;
    $("trackLookup").open=false; $("trackLookup").hidden=!user.admin;
    $("trackNameQuery").value=$("trackArtistQuery").value="";
    $("trackSearchButton").disabled=false;
    $("trackLookupMessage").textContent=$("trackStatus").textContent="";
    $("trackCompare").hidden=true; $("trackResults").replaceChildren(); $("trackCompareFields").replaceChildren();
    $("trackEditFields").replaceChildren();
    for(const [key,label] of fields) {
      const row=element("label",label);
      const input=document.createElement("input");
      input.dataset.field=key; input.maxLength=key==="date"?40:480;
      input.value=data.fields[key] || ""; input.placeholder=data.original[key] || "";
      if(user.admin) { row.append(input); }
      else { row.append(element("span",input.value || input.placeholder || "（空）")); }
      $("trackEditFields").append(row);
    }
    $("trackHelp").hidden=$("trackSave").hidden=!user.admin;
    links(data.recording,data.release); $("trackMetadata").showModal();
  }
  function compare(work,release) {
    const box=$("trackCompareFields");box.replaceChildren();
    const proposed={title:work.title,artist:work.artist,album:release?.title,date:release?.date};
    for(const [key,label] of fields){
      if(!proposed[key])continue;
      const input=values().find(e=>e.dataset.field===key);
      const prior=input.value || input.placeholder;
      const row=element("label",""), check=document.createElement("input"), text=element("span","");
      check.type="checkbox";check.dataset.field=key;check.value=proposed[key];check.checked=!prior || prior===check.value;
      text.append(element("strong",label),element("small","当前　"+(prior || "（空）")),element("span","资料　"+check.value));
      row.append(check,text);box.append(row);
    }
    $("trackCompareTitle").textContent="核对「"+work.title+"」";
    $("trackCompare").hidden=false;
    $("trackCopy").disabled=!box.querySelector("input:checked");
    $("trackCopy").onclick=()=>{
      const selected=Array.from(box.querySelectorAll("input:checked"));
      for(const check of selected) values().find(e=>e.dataset.field===check.dataset.field).value=check.value;
      current.recording=work.id;
      current.release=selected.some(c=>["album","date"].includes(c.dataset.field)) ? release?.id || null : null;
      links(current.recording,current.release);
      $("trackLookup").open=false;
      $("trackStatus").textContent="资料已带入，点击「保存曲目资料」后生效。";
      $("trackSave").focus();
    };
    $("trackCompare").scrollIntoView({block:"nearest"});
  }
  function candidate(work) {
    const row=element("li","");row.append(element("strong",work.title));
    const seconds=Math.round((work.lengthMs || 0)/1000);
    const duration=seconds ? Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0") : "";
    row.append(element("small",[work.artist,duration,work.note].filter(Boolean).join(" · ")));
    const release=document.createElement("select");
    release.add(new Option("仅采用录音资料",""));
    for(const [i,r] of work.releases.entries()) release.add(new Option([r.title,r.date,r.country].filter(Boolean).join(" · "),String(i)));
    if(work.releases.length){
      const label=element("label","选择发行版本"); label.append(release);row.append(label);
    }
    const actions=element("div","","actions"), pick=element("button","核对录音");
    pick.type="button";pick.onclick=()=>compare(work,release.value===""?null:work.releases[Number(release.value)]);
    const source=element("a","MusicBrainz 录音");source.href="https://musicbrainz.org/recording/"+encodeURIComponent(work.id);
    source.target="_blank";source.rel="noopener noreferrer";actions.append(pick,source);row.append(actions);
    return row;
  }
  async function search(event) {
    event.preventDefault();if(!current || !user.admin)return;
    request?.abort();const controller=request=new AbortController();
    $("trackResults").replaceChildren();$("trackCompare").hidden=true;
    $("trackLookupMessage").textContent="正在查询 MusicBrainz…";$("trackSearchButton").disabled=true;
    try {
      const works=await api("/admin/music/lookup","POST",{title:$("trackNameQuery").value.trim(),artist:$("trackArtistQuery").value.trim()},controller.signal);
      if(controller!==request)return;
      $("trackResults").replaceChildren(...works.map(candidate));
      $("trackLookupMessage").textContent=works.length?"找到 "+works.length+" 个候选，可以选择具体发行版本。":"没有找到录音，可以换个曲名或手工填写。";
    } catch(e){ if(controller===request && !controller.signal.aborted)$("trackLookupMessage").textContent=e.message; }
    finally { if(controller===request)$("trackSearchButton").disabled=false; }
  }
  function init() {
    $("trackClose").onclick=close;
    $("trackMetadata").onclose=()=>{if(!$("trackMetadata").open)close();};
    $("trackLookupForm").onsubmit=search;
    $("trackCompareFields").onchange=()=>{$("trackCopy").disabled=!$("trackCompareFields").querySelector("input:checked");};
    $("trackForget").onclick=()=>{current.recording=current.release=null;links(null,null);};
    $("trackEdit").onsubmit=event=>{
      event.preventDefault();const s=current;if(!s || !user.admin)return;
      action(async()=>{
        const edits=Object.fromEntries(values().map(i=>[i.dataset.field,i.value.trim() || null]));
        try{
          await api("/music/tracks/"+s.id+"/metadata","PUT",{original:s.original,revision:s.revision,fields:edits,recording:s.recording,release:s.release});
        }catch(e){if(current===s)$("trackStatus").textContent=e.message;return;}
        if(current!==s)return;
        close();await s.refresh();notice("曲目资料已保存。");
      });
    };
  }
  return {init,open,close};
})();
