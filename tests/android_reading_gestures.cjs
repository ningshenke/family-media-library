const {run}=require("./webview_session.cjs");
const {execFileSync}=require("node:child_process");
const [, , , ,adb,serial,mode]=process.argv;
const shell=(...args)=>execFileSync(adb,["-s",serial,"shell",...args],{encoding:"utf8"});
run(async({evaluate,until,credentials})=>{
  const id=JSON.stringify(credentials.book);
  if(mode==="download"){
    await evaluate('location.href="/offline/?book="+encodeURIComponent('+id+')');
    await until('document.querySelector("#choose")?.hidden===false && !document.body.hasAttribute("aria-busy")',"download range");
    await evaluate('document.querySelector("#download").click()');
    await until('document.querySelector("#books")?.textContent.includes("离线阅读")',"stored text");return;
  }
  const position='one("positions",owner,'+id+')';
  if(mode==="sync"){
    await evaluate('document.querySelector("#sync").click()');
    await until(position+'.then(p=>!p.dirty && !p.conflict)',"checkpoint synced");return;
  }
  await until('document.querySelector("#books")?.textContent.includes("离线阅读") && !document.body.hasAttribute("aria-busy")',"offline shelf");
  await evaluate('[...document.querySelectorAll("#books button")].find(b=>b.textContent==="离线阅读").click()');
  await until('!document.querySelector("#reader").hidden && !document.body.hasAttribute("aria-busy")',"offline page");
  await evaluate('document.querySelector("#enterReadingFocus").click()');
  await until('document.documentElement.dataset.readingFocus==="page" && !document.querySelector("#readingDock").offsetHeight && !document.querySelector("#openChapters").offsetWidth',"hidden tools");
  const sizes=[...shell("wm","size").matchAll(/(\d+)x(\d+)/g)].at(-1);
  const [w,h]=sizes.slice(1).map(Number),y=Math.round(h*.5).toString();
  for(let n=0;n<12 && !await evaluate("activePage.number>0");n++){
    shell("input","swipe",String(Math.round(w*.75)),y,String(Math.round(w*.25)),y,"220");
    await until('!document.body.hasAttribute("aria-busy")',"page advanced");
  }
  await until(position+'.then(p=>p.page>0 && p.dirty)',"local progress");
  shell("input","keyevent","KEYCODE_BACK");
  await until('!document.documentElement.dataset.readingFocus && !document.querySelector("#reader").hidden && document.querySelector("#readingDock").offsetHeight && document.querySelector("#openChapters").offsetWidth',"system back restores tools");
  await evaluate('document.querySelector("#back").click()');
  await until('!document.querySelector("#shelf").hidden && !document.body.hasAttribute("aria-busy")',"return to downloads");
  console.log(JSON.stringify(await evaluate(position+'.then(({page,offset,dirty})=>({page,offset,dirty}))')));
},{openVideos:false,login:mode==="download",path:mode==="download"?"/":"/offline/"}).catch(e=>{console.error(e.message);process.exitCode=1;});
