const {run}=require("./webview_session.cjs");
run(async({evaluate,until})=>{
  const click=id=>evaluate('document.getElementById('+JSON.stringify(id)+').click()');
  await click("manageTab");
  await until('!document.getElementById("manage").hidden && !document.body.hasAttribute("aria-busy")',"管理页");
  await evaluate('document.querySelector("#originalManager summary").click()');
  const button='[...document.querySelectorAll("#originalFiles li")].find(li=>li.querySelector("p")?.textContent==="旧版.txt")?.querySelector("button")';
  await until(button,"旧版原件"); await evaluate(button+'.click()');
  await until('[...document.querySelectorAll("#replaceTarget option")].some(o=>o.value==="新版.epub") && !document.querySelector("#replaceChoose").disabled',"新版原件");
  await evaluate('var pick=document.getElementById("replaceTarget");pick.value="新版.epub";pick.dispatchEvent(new Event("change"))');
  await click("replacePreview");
  await until('!document.querySelector("#replaceApply").hidden && !document.querySelector("#replaceApply").disabled',"迁移预览");
  await click("replaceApply");
  await until('!document.getElementById("replaceArchive").hidden && document.getElementById("replaceMessage").textContent.includes("迁移已完成")',"迁移完成");
  await click("replaceClose");
},{login:true,openVideos:false,path:"/"}).catch(e=>{console.error(e.message);process.exitCode=1});
