"use strict";
const opdsInput=(()=>{
  const base="/opds/sources";
  let sources=[],history=[],current=null,request=null,version=0;
  const source=()=>sources.find(item=>item.id===$("remoteChoice").value);
  function discard(){
    version++;
    request?.abort();request=null;history=[];current=null;
    $("remoteResults").replaceChildren();$("remoteBack").hidden=true;
    $("remotePassword").value=$("remoteQuery").value="";
    $("remoteStatus").textContent="";
  }
  function close(){$("remoteCatalogs").open=false;discard();$("remoteCredentials").open=false;}
  function reset(){close();sources=[];$("remoteUser").value="";$("remoteSources").replaceChildren();$("remoteAdmin").open=false;$("remoteAdd").reset();}
  function select(){
    discard();const item=source();
    $("remoteUser").value=item?.username||"";
    $("remoteCredentials").hidden=$("remoteSearch").hidden=$("remoteOpen").disabled=!item;
    $("remoteCredentials").open=false;
    if(!item)$("remoteStatus").textContent=user?.admin?"添加目录后即可浏览。":"管理员还没有启用外部目录。";
  }
  async function load(preferred){
    const turn=++version;const rows=await api(base);
    if(turn!==version||!$("remoteCatalogs").open)return;
    sources=rows;const choice=$("remoteChoice"),list=$("remoteSources");
    choice.replaceChildren();list.replaceChildren();
    for(const item of rows){
      if(item.enabled)choice.add(new Option(item.name,item.id));
      if(user.admin){
        const row=element("li","");row.append(element("span",item.name+" · "+item.url+" "),
          button(item.enabled?"停用":"启用",async()=>{
            await api(base+"/"+item.id,"PUT",{enabled:!item.enabled});await load(choice.value);
          }), button("移除目录",async()=>{
            if(!confirm("移除「"+item.name+"」及该目录的登录凭据？已取得的书会保留。"))return;
            await api(base+"/"+item.id,"DELETE");await load(choice.value);
          }));list.append(row);
      }
    }
    if(rows.some(item=>item.id===preferred&&item.enabled))choice.value=preferred;
    $("remoteAdmin").hidden=!user.admin;select();
  }
  async function view(input={},push=true){
    const item=source();if(!item)return;
    request?.abort();request=new AbortController();
    const turn=++version;
    $("remoteStatus").textContent="正在读取目录…";
    try{
      const page=await api(base+"/"+item.id+"/browse","POST",input,request.signal);
      if(turn!==version)return;
      if(push&&current)history.push(current);
      current=input;$("remoteBack").hidden=!history.length;
      const list=$("remoteResults");list.replaceChildren();
      $("remoteStatus").textContent=page.title+" · "+page.books.length+" 本书";
      for(const link of page.navigation)list.append(button(link.title||"打开分类",()=>view({cursor:link.cursor})));
      for(const book of page.books){
        const detail=element("details","");const summary=element("summary",book.title+(book.author?" · "+book.author:""));
        detail.append(summary);
        if(book.description)detail.append(element("p",book.description));
        for(const option of book.options){
          detail.append(button("加入我的书架 · "+option.format.toUpperCase(),async()=>{
            const uploadTurn=version;
            $("remoteStatus").textContent="正在取得并校验原件…";
            try{
              const result=await api(base+"/"+item.id+"/acquire","POST",{reference:option.reference});
              if(uploadTurn!==version)return;
              await loadCollection("shelf");
              const saved=library.find(b=>b.id===result.id);
              if(saved)await openBook(saved);
            }catch(e){if(uploadTurn===version)$("remoteStatus").textContent=e.message;throw e;}
          }));
        }
        if(!book.options.length)detail.append(element("p","此条目没有可由本实例取得的原件。"));
        list.append(detail);
      }
      if(page.next)list.append(button("下一页",()=>view({cursor:page.next})));
    }catch(e){if(turn===version)$("remoteStatus").textContent=e.message;throw e;}
  }
  function init(){
    $("remoteCatalogs").ontoggle=()=>{if($("remoteCatalogs").open)load().catch(e=>notice(e.message,true));else discard();};
    $("remoteChoice").onchange=select;$("remoteOpen").onclick=()=>action(()=>view({},false));
    $("remoteBack").onclick=()=>action(async()=>{const prev=history.at(-1);if(!prev)return;await view(prev,false);history.pop();$("remoteBack").hidden=!history.length;});
    $("remoteSearch").onsubmit=e=>{e.preventDefault();action(()=>view({query:$("remoteQuery").value.trim()}));};
    async function saveLogin(clear){
      const id=source().id;
      await api(base+"/"+id+"/login","PUT",{username:clear?"":$("remoteUser").value,password:clear?"":$("remotePassword").value});
      await load(id);$("remoteStatus").textContent=clear?"已清除本账号的目录凭据。":"已保存本账号的目录凭据。";
    }
    $("remoteLogin").onsubmit=e=>{e.preventDefault();action(()=>saveLogin(false));};
    $("remoteForget").onclick=()=>action(()=>saveLogin(true));
    $("remoteAdd").onsubmit=e=>{e.preventDefault();action(async()=>{
      const result=await api(base,"POST",{name:$("remoteName").value,url:$("remoteUrl").value,
        origins:$("remoteOrigins").value.split(/\s+/).filter(Boolean)});
      $("remoteAdd").reset();await load(result.id);$("remoteStatus").textContent="目录已添加。";
    });};
  }
  return {init,close,reset};
})();
