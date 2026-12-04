const {run}=require("./webview_session.cjs");
run(async({evaluate,until})=>{
  const idle='!document.body.hasAttribute("aria-busy")';
  const item=folder=>'[...document.querySelectorAll("#originalFiles li")].find(li=>li.querySelector("p")?.textContent==='+JSON.stringify(folder+"/潮汐")+')';
  async function relocate(from,to){
    await until(item(from)+' && '+idle,"original at "+from);
    await evaluate('[...'+item(from)+'.querySelectorAll("button")].find(b=>b.textContent==="整组移动到…").click()');
    await until('document.querySelector("#directoryDialog").open && !document.querySelector("#directoryUp").disabled && '+idle,"directory picker");
    await evaluate('document.querySelector("#directoryUp").click()');
    const child='[...document.querySelectorAll("#directoryChildren button")].find(b=>b.textContent==='+JSON.stringify(to)+')';
    await until(child+' && '+idle,"target directory");await evaluate(child+'.click()');
    await until('document.querySelector("#directoryLocation").textContent.endsWith('+JSON.stringify(to)+') && '+idle,"new parent");
    await evaluate('document.querySelector("#directoryChoose").click()');
    await until(item(to)+' && '+idle,"relocated group");
  }
  await evaluate('document.querySelector("#manageTab").click()');
  await until('!document.querySelector("#manage").hidden && '+idle,"administration");
  await evaluate('document.querySelector("#originalManager summary").click()');
  await relocate("甲","临时");await relocate("临时","甲");
  await evaluate('document.querySelector("button[data-view=library]").click()');
  const book='[...document.querySelectorAll("#books .book")].find(b=>b.textContent.includes("潮汐") && b.textContent.includes("目录漫画"))';
  await until(book+' && '+idle,"restored directory comic");await evaluate(book+'.querySelector("button.primary").click()');
  await until('document.querySelector("#comicReader img")?.naturalWidth===1',"rendered comic page");
},{login:true,openVideos:false,path:"/"}).catch(e=>{console.error(e.message);process.exitCode=1});
