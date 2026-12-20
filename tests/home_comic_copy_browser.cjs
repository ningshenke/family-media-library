async page=>{
  page.setDefaultTimeout(9000);
  const base=new URL(page.url()).origin,$=s=>page.locator(s);
  const errors=[],check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const batch=$(".homeBatch"),read=$(".readCopy"),dialog=$("#seriesDialog");
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  let directories=0;
  page.on("pageerror",e=>errors.push(e.message));
  const directory=url=>url.pathname.endsWith("/books") && url.searchParams.get("view")==="directory";
  page.on("request",request=>{if(directory(new URL(request.url())))directories++;});
  async function home(range,expected){
    directories=0;
    await page.goto(base+"/");
    await $(".currentIssue").waitFor();
    await idle();
    if(!await batch.isVisible())await $(".currentIssue").click();
    await batch.filter({hasText:range}).waitFor();await idle();
    check(directories===expected,"directories "+directories+" for "+range);
  }
  async function download(range){
    await batch.click();await dialog.waitFor();await idle();
    check((await dialog.innerText()).includes("已选 5 项 · 第 "+range+" 话"),"wrong download batch");
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await dialog.getByRole("button",{name:"下载所选",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector("#message").textContent.includes("漫画已下载 5 项"),
      null,{timeout:30000});
    await idle();
  }
  async function openCopy(at){
    await read.click();await page.waitForURL(/\/offline\//);await idle();
    if(!await $("#reader").isVisible()){
      const state=await page.evaluate(()=>[location.pathname,document.querySelector("#message")?.textContent,
        document.querySelector("#title")?.textContent,typeof viewName==="string" && viewName,navigator.onLine]);
      throw Error("Expected page "+at+" but got "+JSON.stringify(state)+" "+errors.join());
    }
    await page.waitForFunction(()=>document.querySelector("#comicSurface img")?.naturalWidth>0);
    check(await page.evaluate(at=>current.series.number===38 && activePage.number===at &&
      !sessionStorage.getItem("reader.localIssue") && !location.search && !location.hash,at),"wrong issue or position");
  }
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);
  await $("#enter").click();await $(".currentIssue").waitFor();await idle();
  check(await page.evaluate(()=>library.length<30),"unexpected full catalog");
  if(!await batch.isVisible())await $(".currentIssue").click();
  await batch.filter({hasText:"38–42 话"}).waitFor();
  check(await read.isHidden(),"phantom copy");
  await download("38–42");
  await home("43–47 话",0);
  check((await $("#homeCopyHint").textContent()).includes("38–42 话已下载"),"wrong span");
  for(const [width,height] of [[320,568],[844,390],[1200,800],[390,844]]){
    await page.setViewportSize({width,height});
    if(!await read.isVisible())await $(".currentIssue").click();
    await read.click({trial:true});
    check(await read.evaluate(n=>document.documentElement.scrollWidth<=innerWidth &&
      n.getBoundingClientRect().height>=44 && n.clientWidth>=n.scrollWidth-1),"layout "+width);
  }
  const probes=await page.evaluate(()=>{
    const local=(number,slot,complete=false)=>({number,slot,complete,id:String(number),available:true});
    const current=local(38,37,true);
    return [
      comicLocalWindow([local(35,34,true),local(37,36,true),current,local(39,38)],"38"),
      comicLocalWindow([current,local(40,38)],"38"),
      comicLocalWindow([current,local(39,38),local(46,45)],"38"),
    ];
  });
  check(probes[0].partial && probes[2].partial && probes.every(p=>!p.ahead.length) &&
    probes[1].hint.includes("缺第 39 话"),"confused omitted slots with a missing issue");
  await download("43–47");
  await home("48–52 话",1);
  check((await $("#homeCopyHint").textContent()).includes("38–47 话已下载"),"truncated local range");

  // Another device advances after download. A clean local copy should
  // follow it without downloading images or an entire series again.
  await page.evaluate(async()=>{
    const path="/books/"+document.querySelector("#lastReading").dataset.book;
    const {revision}=await api(path);
    await api(path+"/progress","PUT",{page:2,offset:0,revision});
  });
  await openCopy(2);
  await home("48–52 话",1);
  const hide=async(id,hidden)=>page.evaluate(async({id,hidden})=>{
    const path="/me/organizer",state=await api(path);
    await api(path,"PUT",{owner:state.owner,revision:state.revision,
      change:{op:"hide",hidden,files:[{kind:"books",id}]}});
  },{id,hidden});
  const book=await $("#lastReading").getAttribute("data-book");
  await page.evaluate(id=>sessionStorage.setItem("reader.localIssue",
    JSON.stringify({id,key:"old-generation",time:Date.now()})),book);
  await page.goto(base+"/offline/#read-copy");
  await $("#message").filter({hasText:"可见范围已变化"}).waitFor();
  check(await $("#reader").isHidden(),"invalid copy key opened");
  await home("48–52 话",1);
  await hide(book,true);
  await read.click();
  await $("#message").filter({hasText:"可见范围已变化"}).waitFor();
  check(await $("#reader").isHidden(),"hidden download opened");
  await page.goto(base+"/");await $("#collection").waitFor();await idle();
  check(!await read.count(),"hidden download on home");
  await hide(book,false);

  // The remote restore has not been synced to this offline cache yet.
  await home("48–52 话",1);
  await page.context().setOffline(true);
  await read.click();
  await $("#message").filter({hasText:"可见范围已变化"}).waitFor();
  check(await $("#reader").isHidden(),"bypassed offline hidden scope");
  check(await page.evaluate(async id=>!localGroups.visible(await one("books",owner,id)),book),"hidden cache");
  await page.goto("about:blank");await page.context().setOffline(false);
  await home("48–52 话",1);
  await openCopy(2);

  await page.route(directory,r=>r.abort(),{times:1});
  await home("目录暂不可用",1);
  check(!(await batch.getAttribute("value")).includes("ahead="),"incomplete suggestion");
  await page.context().setOffline(true);
  await openCopy(2);
  await page.keyboard.press("ArrowLeft");
  await page.waitForFunction(()=>activePage.number===1);
  await idle();
  check(await page.evaluate(async()=>(await one("positions",owner,current.id)).dirty),"missing local turn");
  await page.goto("about:blank");await page.context().setOffline(false);
  await home("48–52 话",1);
  await page.evaluate(async id=>{
    const path="/books/"+id,{revision}=await api(path);
    await api(path+"/progress","PUT",{page:0,offset:0,revision});
  },book);
  await openCopy(1);
  check(await page.evaluate(async()=>(await one("positions",owner,current.id)).dirty),"overwrote draft");
  check(!errors.length,errors.join());
  return {homeCopyOK:true};
}
