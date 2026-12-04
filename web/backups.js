"use strict";
const backupPanel=(()=>{
  const base="/admin/backups";
  let generation=0,timer,selected="",jobId="",saved=false;
  function setWorking(working) {
    $("backupCreate").disabled = working;
    for (const id of ["davSend", "davFetch", "davSettings"]) {
      $(id).querySelector("button").disabled = working;
    }
  }
  function close(){
    generation++;clearTimeout(timer);$("backupsPanel").open=false;
    $("davPassword").value="";$("backupList").replaceChildren();$("backupState").textContent="";
    $("davFetch").reset();$("davSettings").reset();$("davSend").reset();selected=jobId="";saved=false;
  }
  async function list(turn){
    const rows=await api(base);if(turn!==generation)return;
    const list=$("backupList");list.replaceChildren();
    if(!rows.some(r=>r.id===selected))selected=rows[0]?.id||"";
    for(const row of rows){
      const li=element("li",""),label=element("label","");
      const radio=document.createElement("input");radio.type="radio";radio.name="backupChoice";radio.value=row.id;radio.checked=row.id===selected;
      radio.onchange=()=>{selected=row.id;$("davName").value=row.name;};
      label.append(radio,document.createTextNode(" "+row.name+" · "+new Date(row.created*1000).toLocaleString()+" · "+Math.ceil(row.bytes/1024)+" KiB · 私人原件 "+row.acquired+" 份"));
      const checksum=document.createElement("input");checksum.readOnly=true;checksum.value=row.sha256;checksum.setAttribute("aria-label","备份 SHA-256");checksum.onfocus=()=>checksum.select();
      const location=element("small","目录 "+row.id+"/reader-rs.zip");li.append(label,checksum,location);list.append(li);
    }
    if(!rows.length)list.append(element("li","暂无本地备份。"));
    const chosen=rows.find(r=>r.id===selected);
    if(chosen&&!$("davName").value)$("davName").value=chosen.name;
    $("davSend").hidden=!saved||!chosen;
  }
  async function poll(turn){
    const data=await api(base+"/job");if(turn!==generation)return;
    const running=data?.state==="running";jobId=data?.id||"";
    $("backupCancel").hidden = !running;
    if (!data) {
      setWorking(false);
      return;
    }
    if(running){
      setWorking(true);
      $("backupState").textContent=data.phase;timer=setTimeout(()=>poll(turn).catch(e=>{if(turn===generation)notice(e.message,true);}),650);return;
    }
    $("backupState").textContent=data.state==="complete"?"已完成 · "+data.result.name+" · SHA-256 "+data.result.sha256:data.message;
    await list(turn);
    if (turn === generation) setWorking(false);
  }
  async function load(){
    const turn=++generation;clearTimeout(timer);
    setWorking(true);
    const settings=await api(base+"/webdav");if(turn!==generation)return;
    $("davUrl").value=settings.url;$("davUser").value=settings.username;$("davLimit").value=settings.limitMiB;
    $("davPassword").value="";$("davPassword").placeholder=settings.hasPassword?"保持原密码时留空":"";
    saved=settings.hasPassword;
    await list(turn);if(turn===generation)await poll(turn);
  }
  async function start(body){
    const turn = ++generation;
    clearTimeout(timer);
    setWorking(true);
    try {
      await api(base, "POST", body);
    } catch (error) {
      if (turn === generation) {
        if (error.status === 409) await poll(turn);
        else setWorking(false);
      }
      throw error;
    }
    if (turn === generation) await poll(turn);
  }
  function submit(id,handler){$(id).onsubmit=e=>{e.preventDefault();action(handler);};}
  function init(){
    $("backupsPanel").ontoggle=()=>{if($("backupsPanel").open)load().catch(e=>notice(e.message,true));else close();};
    $("backupCreate").onclick=()=>action(()=>start({operation:"create"}));
    $("backupCancel").onclick=()=>action(async()=>{if(jobId)await api(base+"/job/"+jobId+"/cancel","POST");});
    submit("davSettings",async()=>{
      const data={url:$("davUrl").value.trim(),username:$("davUser").value,limitMiB:Number($("davLimit").value)};
      if($("davPassword").value)data.password=$("davPassword").value;
      await api(base+"/webdav","PUT",data);await load();notice("WebDAV 设置已保存。");
    });
    submit("davSend",()=>start({operation:"upload",local:selected,name:$("davName").value.trim()}));
    submit("davFetch",()=>start({operation:"fetch",name:$("davFetchName").value.trim(),sha256:$("davHash").value.trim()}));
  }
  return {init,close};
})();
