"use strict";
const externalReaders=(()=>{
  let generation=0, listRequest=0;
  function hideSecret(){
    $("opdsIssued").hidden=true;
    $("opdsPassword").value=$("opdsUsername").value="";
  }
  function close(){
    generation++;
    hideSecret();
    $("opdsPanel").open=$("opdsBooks").open=false;
  }
  function reset(){
    close();
    $("opdsUrl").value=$("opdsName").value=$("opdsSearch").value="";
    for(const id of ["opdsClients","opdsVisibility","opdsPages","memberAccessList"]) $(id).replaceChildren();
    $("memberAccess").open=false;
  }
  async function clients(){
    const turn=generation;
    const data=await api("/opds/credentials");
    if(turn!==generation || !$("opdsPanel").open)return;
    $("opdsUrl").value=new URL(data.url,document.baseURI).href;
    const list=$("opdsClients");
    list.replaceChildren();
    for(const item of data.clients){
      const row=element("li","");
      row.append(element("span",item.name+" · 到期 "+new Date(item.expires*1000).toLocaleDateString()),button("撤销",async()=>{
        await api("/opds/credentials/"+item.username,"DELETE");
        if($("opdsUsername").value===item.username)hideSecret();
        await clients();
      }));
      list.append(row);
    }
  }
  async function books(page=1){
    const turn=generation, request=++listRequest;
    const data=await api("/opds/shelf?"+new URLSearchParams({page,search:$("opdsSearch").value.trim()}));
    if(turn!==generation || request!==listRequest || !$("opdsBooks").open)return;
    const list=$("opdsVisibility");
    list.replaceChildren();
    for(const book of data.books){
      const row=element("li","");
      row.append(element("span",book.title+(book.author?" · "+book.author:"")+" · "+(book.visible?"可见":"已隐藏")),
        button(book.visible?"隐藏此书":"显示此书",async()=>{
          await api("/opds/shelf/"+book.id,"PUT",{visible:!book.visible});
          await books(page);
        }));
      list.append(row);
    }
    if(!data.books.length)list.append(element("li","没有符合条件的书架文件。"));
    const nav=$("opdsPages");
    nav.replaceChildren();
    if(page>1)nav.append(button("上一页",()=>books(page-1)));
    if(data.next)nav.append(button("下一页",()=>books(page+1)));
  }
  async function members(){
    const account=user;
    const data=await api("/users");
    if(!account || user!==account || !$("memberAccess").open)return;
    const list=$("memberAccessList");
    list.replaceChildren();
    for(const m of data.members){
      const row=element("li","");
      row.append(element("span",m.name+" · "+(m.enabled?"可访问":"已停用")),button(m.enabled?"停用成员":"恢复成员",async()=>{
        if(m.enabled && !window.confirm("停用 "+m.name+"？当前登录将退出，外部阅读器也将无法访问。"))return;
        await api("/users/"+m.id+"/access","PUT",{enabled:!m.enabled});
        await members();
      }));
      row.append(button("重置密码",() => passwords.open(m)));
      list.append(row);
    }
    if(!data.members.length)list.append(element("li","暂无普通成员。"));
  }
  function init(){
    $("opdsPanel").ontoggle=()=>{
      if($("opdsPanel").open)clients().catch(e=>notice(e.message,true));
      else {generation++;hideSecret();$("opdsBooks").open=false;}
    };
    $("opdsCreate").onsubmit=e=>{e.preventDefault();action(async()=>{
      const turn=generation;
      hideSecret();
      const item=await api("/opds/credentials","POST",{name:$("opdsName").value.trim()});
      if(turn!==generation || !$("opdsPanel").open)return;
      $("opdsUsername").value=item.username;
      $("opdsPassword").value=item.password;
      $("opdsIssued").hidden=false;
      $("opdsName").value="";
      await clients();
    });};
    $("opdsDismiss").onclick=hideSecret;
    for(const id of ["opdsUrl","opdsUsername","opdsPassword"]) $(id).onfocus=e=>e.target.select();
    $("opdsBooks").ontoggle=()=>{if($("opdsBooks").open)books().catch(e=>notice(e.message,true));};
    $("opdsFilter").onsubmit=e=>{e.preventDefault();action(()=>books());};
    $("memberAccess").ontoggle=()=>{if($("memberAccess").open)members().catch(e=>notice(e.message,true));};
  }
  return {init,close,reset,members};
})();
