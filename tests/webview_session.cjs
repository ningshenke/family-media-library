// Control the debug WebView on the explicitly selected emulator through its forwarded CDP socket.
const fs = require("node:fs");
const [port,origin] = process.argv.slice(2);
const credentials = JSON.parse(fs.readFileSync(0,"utf8"));
const delay = ms => new Promise(resolve=>setTimeout(resolve,ms));

async function wait(check,label) {
  for(let i=0;i<230;i++) {
    const result = await check();
    if(result) return result;
    await delay(150);
  }
  throw Error("Android did not reach "+label);
}

async function run(scenario, {openVideos=true,login=true,path=null}={}) {
  const tab = await wait(async()=>{
    try {
      const response=await fetch("http://127.0.0.1:"+port+"/json/list");
      return (await response.json()).find(t=>t.url.startsWith(origin+"/") && (!path || new URL(t.url).pathname===path));
    } catch {return null;}
  },"the fixture WebView");
  const socket=new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((ok,fail)=>{socket.onopen=ok;socket.onerror=fail;});
  let next=0;
  async function evaluate(expression) {
    const id=++next;
    return new Promise((ok,fail)=>{
      socket.onmessage=event=>{
        const m=JSON.parse(event.data);
        if(m.id!==id)return;
        if(m.error || m.result.exceptionDetails) fail(Error("WebView evaluation failed"));
        else ok(m.result.result.value);
      };
      socket.send(JSON.stringify({id,method:"Runtime.evaluate",params:{expression,returnByValue:true,awaitPromise:true,userGesture:true}}));
    });
  }
  const until=(expr,label)=>wait(()=>evaluate(expr),label);
  try {
    if (login) {
      await until('typeof needsSetup!=="undefined" && needsSetup===false && !document.querySelector("#account").hidden && !document.querySelector("#enter").disabled && !document.body.hasAttribute("aria-busy")',"login");
      await evaluate('document.querySelector("#name").value='+JSON.stringify(credentials.name)+';document.querySelector("#password").value='+JSON.stringify(credentials.password)+';document.querySelector("#enter").click()');
      await until('!document.querySelector("#collection").hidden && !document.body.hasAttribute("aria-busy")',"shelf");
    }
    if (openVideos) await evaluate('document.querySelector("button[data-view=videos]").click()');
    await scenario({evaluate, until, wait, credentials});
  } catch (error) {
    const state=await evaluate('({page:document.querySelector("main section:not([hidden])")?.id,status:(document.querySelector("#status")||document.querySelector("#message"))?.textContent,login:document.querySelector("#enter")?.textContent,ready:document.readyState})');
    throw Error(error.message+" · "+JSON.stringify(state));
  } finally {socket.close();}
}
module.exports = {run};
