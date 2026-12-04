"use strict";
function checkFile(file, signal, report) {
  return new Promise((resolve, reject) => {
    const worker = new Worker("/video-hash.js");
    const cleanup = () => {
      worker.terminate();
      signal.removeEventListener("abort", stop);
    };
    const stop = () => {
      cleanup();
      reject(new DOMException("上传已暂停", "AbortError"));
    };
    if (signal.aborted) {
      stop();
      return;
    }
    signal.addEventListener("abort", stop, { once: true });
    worker.onerror = () => {
      cleanup();
      reject(Error("无法校验文件，请重新选择文件"));
    };
    worker.onmessage = ({ data }) => {
      if (data.sha256) {
        cleanup();
        resolve(data.sha256);
      } else if (data.error) {
        cleanup();
        reject(Error(data.error));
      } else
        report(
          file.name +
            " · 正在核对原文件 " +
            Math.floor((100 * data.read) / file.size) +
            "%",
        );
    };
    worker.postMessage(file);
  });
}

async function transferChunks(endpoint, file, task, signal, report) {
  while (task.received < task.size) {
    const end = Math.min(task.size, task.received + task.chunkSize);
    report(
      file.name +
        " · 已接收 " +
        Math.floor((100 * task.received) / task.size) +
        "%",
    );
    const response = await fetch(
      root + endpoint + "/" + task.id + "?offset=" + task.received,
      {
        method: "PUT",
        headers: { Authorization: "Bearer " + token },
        body: file.slice(task.received, end),
        signal,
      },
    );
    const result = await response.json();
    if (!response.ok)
      throw Error(result.error?.message || "分片传输失败，请重试");
    if (result.received !== end)
      throw Error("服务器确认位置异常，请重新读取上传任务");
    task = result;
    signal.throwIfAborted();
  }

  return task;
}

const uploadDirectories=(()=>{
  const values={books:null,videos:null};
  const trigger={books:"bookDirectory",videos:"videoDirectory"};
  const roots={books:"书库根目录",videos:"影片根目录",music:"音乐根目录",audiobooks:"有声书根目录"};
  let current=null, folder="", cursor="", selected=null;
  function label(kind){return values[kind]===null?"默认上传目录":values[kind] || roots[kind];}
  function reset(kind){
    values[kind]=null;$(trigger[kind]).textContent="保存目录 · "+label(kind);
    if(current===kind){current=null;$("directoryDialog").close();}
  }
  async function choose(path){
    if(!current)return;
    if(selected){const done=selected;$("directoryDialog").close();await done(path);return;}
    values[current]=path;$(trigger[current]).textContent="保存目录 · "+label(current);
    $("directoryDialog").close();
  }
  async function step(fn){
    try{$("directoryError").textContent="";await fn();}
    catch(e){$("directoryError").textContent=e.message;}
  }
  async function browse(path,more=false){
    const kind=current, account=user;
    const params=new URLSearchParams({folder:path,after:more?cursor:""});
    const data=await api("/upload-directories/"+kind+"?"+params);
    if(kind!==current || user!==account)return;
    folder=path;
    $("directoryLocation").textContent=[roots[kind],path].filter(Boolean).join(" / ");
    $("directoryUp").disabled=!path;
    $("directoryChoose").disabled=false;
    const list=$("directoryChildren");
    if(!more)list.replaceChildren();
    for(const child of data.children){
      const row=element("li","");
      row.append(button(child===".family-inbox"?"上传收件箱":child,()=>step(()=>browse([path,child].filter(Boolean).join("/")))));
      list.append(row);
    }
    cursor=data.children.at(-1) || "";
    $("directoryMore").hidden=!data.more;
    if(!list.childElementCount)list.append(element("li","此目录没有可选的子目录。","meta"));
  }
  async function open(kind,start,callback=null){
    selected=callback;current=kind;folder="";cursor="";
    $("directoryName").value="";
    $("directoryCreate").hidden=!user.admin;
    $("directoryDefault").hidden=!!callback;
    $("directoryTitle").textContent=callback?"选择原件目标目录":kind==="books"?"选择书籍保存目录":"选择影片保存目录";
    $("directoryChoose").textContent=callback?"选用此目录":"保存到此目录";
    $("directoryChildren").replaceChildren();$("directoryLocation").textContent="";
    $("directoryChoose").disabled=$("directoryUp").disabled=true;
    $("directoryMore").hidden=true;$("directoryError").textContent="";
    $("directoryDialog").showModal();
    await step(async()=>{
      try{await browse(start || "");}
      catch(e){if(!start)throw e;await browse("");$("directoryError").textContent="原目录已变化，请重新选择。";}
    });
  }
  function init(){
    for(const [kind,id] of Object.entries(trigger)){
      $(id).onclick=()=>action(()=>open(kind,values[kind]));
    }
    $("directoryUp").onclick=()=>action(()=>step(()=>browse(folder.split("/").slice(0,-1).join("/"))));
    $("directoryMore").onclick=()=>action(()=>step(()=>browse(folder,true)));
    $("directoryAdd").onclick=()=>action(()=>step(async()=>{
      const name=$("directoryName").value.trim();
      if(!name)throw Error("请填写目录名称");
      const kind=current;
      const data=await api("/upload-directories/"+kind,"POST",{folder,name});
      if(current!==kind)return;
      $("directoryName").value="";await browse(data.folder);
    }));
    $("directoryChoose").onclick=()=>action(()=>choose(folder));
    $("directoryDefault").onclick=()=>choose(null);
    $("directoryClose").onclick=()=>$("directoryDialog").close();
    $("directoryDialog").onclose=()=>{current=null;selected=null;};
  }
  function close(){
    current=null;selected=null;
    $("directoryDialog").close();$("directoryChildren").replaceChildren();
    $("directoryName").value="";$("directoryLocation").textContent=$("directoryError").textContent="";
  }
  return {get:kind=>values[kind],reset,init,open,close,
    suffix:task=>task.directory==null?"":" · "+(task.directory || "根目录")};
})();
