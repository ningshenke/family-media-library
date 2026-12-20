async page=>{
  const $=id=>page.locator("#"+id);
  const base=new URL(page.url()).origin;
  const errors=[],reads=[];
  const check=(ok,m)=>{if(!ok)throw Error(m);};
  page.setDefaultTimeout(10000);
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async b=>{await idle();await b.click();await idle();};
  const press=id=>click($(id));
  await page.setViewportSize({width:360,height:780});
  await $("name").fill("sample");await $("password").fill(FIXTURE_PASSWORD);await press("enter");
  await $("collection").waitFor();await page.goto(base+"/offline/");await idle();
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  const refs=await page.evaluate(async()=>Object.fromEntries((await call("/me/organizer")).files.map(m=>[m.title,m.id])));
  const change=(tag,hidden)=>page.evaluate(async({tag,hidden,id})=>{
    const path="/me/organizer",current=await call(path);
    const change=tag?{op:"hideTag",group:current.groups.find(g=>g.name==="远行").id,hidden}:
      {op:"hide",files:[{kind:"books",id}],hidden};
    await call(path,"PUT",{owner,revision:current.revision,change});
  },{tag,hidden,id:refs["长风"]});
  const state=title=>page.evaluate(async id=>{
    const job=await one("jobs",owner,id),book=await one("books",owner,id);
    return {job:job?.gen || null,pages:job?.cursor,failed:job?.failed,book:book?.gen || null};
  },refs[title]);
  const wait=async()=>{
    await page.waitForFunction(()=>!busy && !transfers.size && viewName==="shelf",null,{timeout:30000});
    await idle();
  };
  const choose=async title=>{
    await press("catalog");
    await $("catalogBook").selectOption({label:title});await idle();
  };
  const job=title=>$("downloads").locator(":scope > *").filter({hasText:title});
  const select=async name=>{
    const v=await $("copyScope").evaluate((e,n)=>[...e.options].find(o=>o.text.startsWith(n))?.value,name);
    check(v!==undefined,"missing group "+name);
    await $("copyScope").selectOption(v);await idle();
  };
  const resume=async title=>{
    const toggle=$("taskSwitch");
    if(await toggle.getAttribute("aria-expanded")==="false")await click(toggle);
    await click(job(title).getByRole("button",{name:"继续下载"}));await wait();
  };
  let interrupt=false;
  await page.route("**/books/*/offline/pages",async r=>{
    const pages=r.request().postDataJSON().pages;
    reads.push(pages);
    if(interrupt){interrupt=false;await change(true,true);}
    await r.continue();
  });
  await choose("长风");await change(false,true);await press("download");await wait();
  const held=await state("长风");
  check(!reads.length && held.job && !held.book && !held.failed,"downloaded stale selection "+JSON.stringify(held));
  // Transfer completion triggers a final asynchronous shelf refresh.
  await job("长风").waitFor({state:"detached"});
  await page.context().setOffline(true);await page.reload();await $("copyScope").waitFor();await idle();
  check(!await job("长风").count(),"hidden task after offline restart");
  await select("隐藏区");check(await job("长风").count()===1,"no recoverable job");
  await select("全部可见");
  await page.context().setOffline(false);await change(false,false);await page.reload();await $("copyScope").waitFor();await idle();
  await select("船上");await resume("长风");
  check((await state("长风")).book===held.job,"replaced held job");
  await select("全部可见");
  await choose("江岸");reads.length=0;interrupt=true;
  await press("download");await wait();
  const part=await state("江岸");
  check(!part.book && part.pages>0 && !part.failed,"lost hidden prefix "+JSON.stringify(part));
  await job("江岸").waitFor({state:"detached"});
  check(await page.evaluate(async id=>copyGroups.view(await copyGroups.read(owner)).entry({id})?.hidden,refs["江岸"]),
    "hidden state not persisted");
  check(reads.length===1,"continued downloading hidden pages");
  await page.reload();await $("copyScope").waitFor();await idle();
  await change(true,false);await press("sync");await idle();
  reads.length=0;await resume("江岸");
  check((await state("江岸")).book===part.job && reads.length && reads[0][0]===part.pages,"wrong resume offset");
  await page.context().setOffline(true);await page.reload();await $("copyScope").waitFor();await idle();
  await select("远行");
  check((await $("books").textContent()).includes("江岸") && !(await $("books").textContent()).includes("长风"),"wrong offline folder");
  check(!errors.length,errors.join(", "));
  return {singleHoldOK:true};
}