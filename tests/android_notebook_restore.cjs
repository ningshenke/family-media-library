const {run}=require("./webview_session.cjs");
run(async({evaluate,until})=>{
  await evaluate('document.querySelector("#showNotes").click()');
  await until('!document.querySelector("#noteLibrary").hidden && !document.body.hasAttribute("aria-busy")',"notebook");
  await evaluate('document.querySelector("#restoreNotes").click();document.querySelector("#restoreFile").click()');
  await until('document.querySelectorAll("#restoreRows section").length===3',"preview from the system file picker");
  await evaluate('document.querySelectorAll("#restoreRows section")[2].querySelector("input").click();document.querySelector("#restoreApply").click()');
  await until('document.querySelector("#restoreMessage").textContent.includes("已恢复 1 条")',"selected book review");
},{openVideos:false}).catch(error=>{console.error(error.message);process.exitCode=1});
