const {run}=require("./webview_session.cjs");
run(async({evaluate,until,credentials})=>{
  await evaluate('document.querySelector("#manageTab").click()');
  await until('!document.querySelector("#manage").hidden',"file manager");
  await evaluate('document.querySelector("#originalManager summary").click()');
  await until('document.querySelector("#originalFiles button")',"originals loaded");
  await evaluate('document.querySelector("#originalQuery").value='+JSON.stringify(credentials.book)+';document.querySelector("#originalSearch").requestSubmit()');
  await until('document.querySelectorAll("#originalFiles li").length===2',"two paths for the same ID");
  await evaluate('[...document.querySelectorAll("#originalFiles button")].find(b=>b.textContent==="核对文件配对").click()');
  await until('document.querySelector("#fileIdentityId").value==='+JSON.stringify(credentials.book),"expected book ID");
  await evaluate('document.querySelector("#fileIdentityConfirm").click()');
  await until('document.querySelector("#fileIdentityResult").textContent.includes('+JSON.stringify("SHA-256 · "+credentials.book)+')',"verified original");
  console.log("PASS Android file manager searched by book ID and verified the on-disk SHA-256");
},{login:true,openVideos:false,path:"/"}).catch(e=>{console.error(e.message);process.exitCode=1});
