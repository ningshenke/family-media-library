const {run}=require("./webview_session.cjs");
run(async({evaluate,until,credentials})=>{
  const idle='!document.body.hasAttribute("aria-busy")';
  const path=dir=>JSON.stringify(dir+"/渡口.txt");
  const file=dir=>'[...document.querySelectorAll("#originalFiles li")].find(li=>li.querySelector("p")?.textContent==='+path(dir)+')';
  await evaluate('document.querySelector("#manageTab").click()');
  await until('!document.querySelector("#manage").hidden && '+idle,"administration");
  await evaluate('document.querySelector("#originalManager summary").click()');
  await until(file(credentials.source),"indexed book original");
  await evaluate('[...'+file(credentials.source)+'.querySelectorAll("button")].find(b=>b.textContent==="移动到…").click()');
  await until('document.querySelector("#directoryDialog").open && !document.querySelector("#directoryUp").disabled && '+idle,"move destination");
  await evaluate('document.querySelector("#directoryUp").click()');
  const destination='[...document.querySelectorAll("#directoryChildren button")].find(b=>b.textContent==='+JSON.stringify(credentials.target)+')';
  await until(destination+' && '+idle,"library subdirectories");
  await evaluate(destination+'.click()');
  await until('document.querySelector("#directoryLocation").textContent.endsWith('+JSON.stringify(credentials.target)+') && '+idle,"selected directory");
  await evaluate('document.querySelector("#directoryChoose").click()');
  await until(file(credentials.target)+' && '+idle,"relocated original");
},{login:true,openVideos:false,path:"/"}).catch(e=>{console.error(e.message);process.exitCode=1});
