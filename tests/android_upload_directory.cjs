const {run}=require("./webview_session.cjs");
const picking=process.argv[6]==="pick";
run(async({evaluate,until,credentials})=>{
  const idle='!document.body.hasAttribute("aria-busy")';
  if(picking){
    await evaluate('document.querySelector("button[data-view=library]").click()');
    await until('!document.querySelector("#bookUploadEntry").hidden && '+idle,"book uploads");
    await evaluate('document.querySelector("#bookUploadEntry").click()');
    await until('document.querySelector("#bookDirectory").getClientRects().length && '+idle,"directory control");
    await evaluate('document.querySelector("#bookDirectory").click()');
    await until('[...document.querySelectorAll("#directoryChildren button")].some(b=>b.textContent==="乙") && '+idle,"library directories");
    await evaluate('[...document.querySelectorAll("#directoryChildren button")].find(b=>b.textContent==="乙").click()');
    await until('document.querySelector("#directoryLocation").textContent.endsWith("乙") && '+idle,"chosen folder");
    await evaluate('document.querySelector("#directoryChoose").click();document.querySelector("#files").click()');
  }else{
    await until('document.querySelector("#files").files[0]?.name==='+JSON.stringify(credentials.filename),"system-selected book");
    await evaluate('document.querySelector("#upload").click()');
    await until('document.querySelector("#uploads").textContent.includes("已入库") && '+idle,"published book");
    await evaluate('document.querySelector("#refresh").click()');
    const title=credentials.filename.slice(0,-4);
    const card='[...document.querySelectorAll("#books .book")].find(c=>c.querySelector("h2")?.textContent==='+JSON.stringify(title)+')';
    await until(card+' && '+idle,"uploaded title");
    await evaluate(card+'.querySelector("button.primary").click()');
    await until('document.querySelector("#text").textContent.includes("掌上书库指定目录")',"book text");
  }
},{login:picking,openVideos:false,path:"/"}).catch(e=>{console.error(e.message);process.exitCode=1});
