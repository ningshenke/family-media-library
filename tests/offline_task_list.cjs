async page=>{
  const base=new URL(page.url()).origin;
  const id=name=>page.locator("#"+name);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async target=>{await idle();await target.click();await idle();};
  const press=name=>click(id(name));
  const check=(pass,what)=>{if(!pass)throw Error(what);};
  const errors=[],reads=[];
  page.setDefaultTimeout(11000);
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{
    if(r.headers().range)reads.push([new URL(r.url()).pathname.split("/").pop(),r.headers().range]);
  });
  await page.setViewportSize({width:390,height:844});
  await id("name").fill("sample");await id("password").fill(FIXTURE_PASSWORD);
  await press("enter");await id("collection").waitFor();await page.goto(base+"/offline/");
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));await idle();
  async function add(last){
    await press("catalog");await id("catalogBook").selectOption({label:"青山渡"});
    await id("first").fill("1");await id("last").fill(String(last));await press("download");
  }
  await add(4);
  await id("books").locator(".bookDownload").waitFor();
  let batches=0;
  await page.route("**/offline/pages",route=>++batches===2?route.abort():route.continue());
  await add(120);
  await id("taskSwitch").filter({hasText:"1 项失败"}).waitFor();
  check(await page.evaluate(async()=>(await list("jobs",owner)).some(j=>j.failed && j.cursor===64)),"initial book offset");
  await press("mediaOpen");await click(id("mediaSearch").getByRole("button"));
  for(const title of ["潮声","夜航","轻风"])await id("mediaMatches").getByRole("checkbox",{name:new RegExp(title)}).check();
  const audio="**/api/v1/offline/media/audio/*";
  await page.route(audio,r=>r.request().headers().range?.startsWith("bytes=2097152-")?r.abort():r.continue());
  await press("mediaDownload");
  await id("mediaStatus").filter({hasText:"未完成"}).waitFor();
  check(await page.evaluate(async()=>!offlineMedia.busy() &&
    (await mediaStore.rows("items",owner)).filter(m=>m.failed && m.bytes===2097152).length===3),"initial audio offsets");
  await press("mediaBack");
  await page.context().setOffline(true);await page.reload();
  await id("taskSwitch").filter({hasText:"4 项失败"}).waitFor();await idle();
  const cards=id("taskRows").locator(".card");
  check(!await cards.count(),"created cards in a closed drawer");
  await press("taskSwitch");
  check(await cards.count()===4,"missing tasks");
  const query=id("taskQuery"),state=id("taskState"),kind=id("taskKind");
  await state.selectOption("failed");await kind.selectOption("book");
  check(await cards.count()===1 && (await cards.innerText()).includes("64 / 120"),"book checkpoint");
  await kind.selectOption("music");await query.fill("港湾");
  check(await cards.count()===3,"album");
  await query.fill("出门");
  check(await cards.count()===2 && !(await id("mediaJobs").innerText()).includes("轻风"),"tag");
  await press("taskSwitch");
  check(!await cards.count(),"collapsed drawer kept rows");
  await press("taskSwitch");
  check(await query.inputValue()==="出门" && await cards.count()===2,"lost filters");
  for(const [width,height] of [[320,568],[844,390],[390,844],[1200,800]]){
    await page.setViewportSize({width,height});
    check(await id("taskArea").evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
      document.documentElement.scrollWidth<=innerWidth),"horizontal overflow "+width);
  }
  await page.unroute(audio);reads.length=0;
  await page.context().setOffline(false);
  await click(id("taskQueue").getByRole("button",{name:"继续匹配的 2 项影音"}));
  await id("taskResult").filter({hasText:"没有匹配"}).waitFor();
  await page.waitForFunction(()=>!offlineMedia.busy());
  check(await page.evaluate(async()=>(await mediaStore.rows("items",owner)).filter(m=>m.bytes===m.size).length===2),
    "selected transfers did not finish");
  const remaining=await page.evaluate(async()=>(await mediaStore.rows("items",owner)).find(m=>m.title==="轻风"));
  check(remaining.failed && remaining.bytes===2097152 && reads.length===2 &&
    reads.every(([key,range])=>key!==remaining.id && range.startsWith("bytes=2097152-")),"resumed wrong item or range");
  await query.fill("");await kind.selectOption("book");
  await click(id("downloads").getByRole("button",{name:"继续下载"}));
  await id("message").filter({hasText:"已下载《青山渡》"}).waitFor();
  check(await page.evaluate(async()=>!(await list("jobs",owner)).length &&
    (await list("books",owner))[0]?.plan.count===120),"book resume lost chapters");
  await kind.selectOption("music");
  await click(id("mediaJobs").getByRole("button",{name:"重试下载"}));
  await id("taskArea").waitFor({state:"hidden"});
  check(!await query.inputValue() && !await kind.inputValue() && !await state.inputValue(),"stale filters");
  check(!errors.length,errors.join(" "));
  return "tasksOK";
}