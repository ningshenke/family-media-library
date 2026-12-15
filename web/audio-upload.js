"use strict";
const audioUploads=(()=>{
  let music=false,batch=null,alternate=null;
  const endpoint="/audio-uploads";
  function report(message){$("audioUploadInfo").textContent=message;}
  async function tasks(){
    const key=token, mode=music;
    const rows=await api(endpoint);
    if(token!==key || mode!==music)return [];
    const list=$("audioUploadTasks");
    list.replaceChildren();
    const pending=rows.filter(t=>t.music===mode);
    for(const task of pending){
      const row=element("li",task.folder+" / "+task.name+" · ");
      if(task.state==="published"){
        row.append("原件已保存，等待扫描");
      }else{
        row.append(Math.floor(task.received*100/task.size)+"% ");
        if(task.received===task.size)row.append(button("完成并入库",async()=>{
          await api(endpoint+"/"+task.id+"/finish","POST");
          await scan(mode);
        }));
        row.append(button("丢弃暂存",async()=>{
          if(batch)throw Error("请先暂停上传");
          if(confirm("丢弃「"+task.name+"」的未完成上传？")){
            await api(endpoint+"/"+task.id,"DELETE");await tasks();
          }
        }));
      }
      list.append(row);
    }
    $("indexAudioUploads").hidden=!pending.some(t=>t.state==="published");
    return pending;
  }
  async function scan(mode){
    const account=token;
    const result=await api(mode?"/music/scan":"/audiobooks/scan","POST");
    if(token!==account || music!==mode || $("audioBooks").hidden)return;
    await listening.show(mode);
    const pending=await tasks();
    report(pending.some(t=>t.state==="published")?"仍有文件等待入库，请检查扫描结果后重试。":
      (result.failed?"扫描完成，"+result.failed+" 个文件未能识别。":"扫描完成，可在下方播放。"));
  }
  async function upload(){
    if(batch || !user?.admin)return;
    const account=token,mode=music;
    const folder=$("audioFolder").value.trim() || (mode?"单曲":"");
    const files=Array.from($("audioFiles").files);
    if(!folder || !files.length){report(folder?"请选择要上传的音频":"请输入本批章节所属的有声书名");return;}
    const controller=batch=new AbortController(),signal=batch.signal;
    const visible=()=>token===account && music===mode;
    const status=text=>{if(visible())report(text);};
    $("sendAudio").disabled=true;$("pauseAudioUpload").hidden=false;
    $("audioUploadResults").replaceChildren();
    let published=false;
    try{
      for(const file of files){
        if(signal.aborted)break;
        try{
          const sha256=await checkFile(file,signal,status);
          signal.throwIfAborted();
          const task=await api(endpoint,"POST",{music:mode,folder,name:file.name,size:file.size,sha256},signal);
          if(task.state!=="complete" && task.state!=="published"){
            await transferChunks(endpoint,file,task,signal,status);
            status(file.name+" · 正在核验原件");
            await api(endpoint+"/"+task.id+"/finish","POST",undefined,signal);
          }
          published ||= task.state!=="complete";
          if(visible())$("audioUploadResults").append(element("li",file.name+(task.state==="complete"?" · 已入库":" · 原件已保存")));
        }catch(e){
          if(!signal.aborted && visible())$("audioUploadResults").append(element("li",file.name+" · "+e.message));
        }
      }
      if(published && !signal.aborted && token===account) await scan(mode);
      else if(signal.aborted)status("已暂停，重新选择同组原文件即可续传。");
      else status("本批次处理结束。");
    }finally{
      if(batch===controller)batch=null;
      $("sendAudio").disabled=false;$("pauseAudioUpload").hidden=true;
      if(visible())await tasks();
    }
  }
  function reset(){
    batch?.abort();
    alternate=null;
    $("audioFiles").value=$("audioFolder").value="";
    $("audioUploadResults").replaceChildren();$("audioUploadTasks").replaceChildren();report("");
  }
  async function show(mode,enabled){
    if(music!==mode){
      $("audioUploadResults").replaceChildren();$("audioUploadTasks").replaceChildren();
      // Preserve the browser's file input itself. The other kind of audio
      // can never submit these files, and no local paths go into storage.
      const input=$("audioFiles"),folder=$("audioFolder");
      const next=alternate || {input:input.cloneNode(false),folder:""};
      if(!alternate)next.input.value="";
      alternate={input,folder:folder.value};
      input.replaceWith(next.input);
      folder.value=next.folder;
      report("");
    }
    music=mode;
    $("audioUpload").hidden=!enabled;
    $("audioUploadTitle").textContent=mode?"上传音乐":"上传有声书章节";
    $("audioFolderLabel").textContent=mode?"目标目录":"有声书名（章节目录）";
    $("audioFolder").placeholder=mode?"默认：单曲":"同一本书的章节使用同一名称";
    if(enabled && $("audioUpload").open)await tasks();
  }
  function init(){
    $("audioUpload").ontoggle=()=>{if($("audioUpload").open && user?.admin)tasks().catch(e=>report(e.message));};
    $("sendAudio").onclick=()=>upload().catch(e=>report(e.message));
    $("pauseAudioUpload").onclick=()=>batch?.abort();
    $("indexAudioUploads").onclick=()=>action(()=>scan(music));
  }
  return {init,reset,show};
})();
