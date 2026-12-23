async page=>{
  page.setDefaultTimeout(7500);
  const $=s=>page.locator(s);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const press=async s=>{await idle();await $(s).click();await idle();};
  const size=(width,height)=>page.setViewportSize({width,height});
  await size(360,780);
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);
  await press("#enter");await press("#moreViews");await press("#openOrganizer");
  await press('[data-layout="details"]');
  await $("#orgKind").selectOption("books");await idle();
  await press("#orgAll");
  await $(".orgPick input").first().uncheck();
  await press("#orgRefresh");
  check((await $("#orgBatch").innerText()).includes("(129)") &&
    !await $(".orgPick input").first().isChecked(),"lost whole-result exception");
  await press("#orgNext");
  check(await $(".orgPick input:checked").count()===48,"lost page two of selection");
  await press("#orgBatch button:first-child");
  const card=$(".orgCard").filter({hasText:"合成藏书 000061"});
  const box=card.locator("input");
  const row=card.locator(".orgPosition");
  const waitPage=(num,selector=".orgText")=>page.waitForFunction(([num,selector])=>
    Array.from(document.querySelectorAll(selector+" .orgPosition")).some(n=>n.textContent==="读到第 "+num+" 页"),
    [num,selector]);
  const login=await page.request.post(new URL("/api/v1/auth/login",page.url()).href,
    {data:{name:"sample",password:FIXTURE_PASSWORD}});
  const headers={Authorization:"Bearer "+(await login.json()).token};
  const url=path=>new URL("/api/v1"+path,page.url()).href;
  const listing=async()=>await (await page.request.get(url("/me/organizer?page=0&q=000061"),{headers})).json();
  const book=(await listing()).files[0].id;
  let revision=0;
  async function save(pageNumber){
    const response=await page.request.put(url("/books/"+book+"/progress"),
      {headers,data:{page:pageNumber-1,offset:0,revision}});
    check(response.ok(),"remote progress "+response.status());
    revision=(await response.json()).revision;
  }
  const wake=()=>page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  const checkScope=async()=>{
    check(await box.isChecked() && await $(".orgCard").count()===48 &&
      await $("#orgKind").inputValue()==="books" && (await $("#orgNumber").textContent()).startsWith("2"),
      "lost selection, page or filter");
  };
  const y=()=>$("#orgScroll").evaluate(n=>n.scrollTop);
  await card.evaluate(n=>n.scrollIntoView({block:"center"}));
  await box.check();
  const before=await y(),original=await card.elementHandle();
  let catalog=0;
  page.on("request",r=>{if(new URL(r.url()).pathname.endsWith("/me/organizer"))catalog++;});
  await save(3);await wake();await waitPage(3);await checkScope();
  check(await original.evaluate(n=>n.isConnected) && catalog===0 && Math.abs(await y()-before)<=2,
    "reloaded list or jumped on progress check");
  await card.locator(".orgMore").click();await waitPage(3,".orgFacts");
  await save(5);await wake();await waitPage(5,".orgFacts");await waitPage(5);
  await press("#orgCancel");
  await press("#orgRefresh");await checkScope();
  check(Math.abs(await y()-before)<=2,"jumped after manual refresh");
  await page.route("**/me/organizer?*",r=>r.abort(),{times:1});
  await press("#orgRefresh");await checkScope();
  check((await $("#orgMessage").innerText()).includes("已保留"),"no refresh error");
  await press("#orgRefresh");await checkScope();
  await page.route("**/organizer/positions",r=>r.abort(),{times:1});
  await save(6);await wake();await page.getByText(/进度暂未更新/).waitFor();
  check((await row.innerText()).includes("5 页"),"lost last good progress");
  await page.evaluate(()=>window.dispatchEvent(new Event("online")));
  await waitPage(6);await checkScope();
  check(!await $("#orgMessage").innerText(),"retry left stale error");
  let release,seen;
  const hold=new Promise(done=>release=done);
  const started=new Promise(done=>seen=done);
  await page.route("**/organizer/positions",async r=>{
    const response=await r.fetch();seen();await hold;
    await r.fulfill({response}).catch(()=>{});
  },{times:1});
  await save(7);await wake();
  await Promise.race([started,page.waitForTimeout(6000).then(()=>{throw Error("no check");})]);
  await press("#orgPrev");release();
  await page.waitForTimeout(350);
  check(!await $(".orgText .orgPosition").count(),"late update reached different page");
  await press("#orgNext");await waitPage(7);await checkScope();
  await save(9);
  // A second device can advance a book while this window stays foreground.
  await row.filter({hasText:"读到第 9 页"}).waitFor({timeout:28000});
  await checkScope();
  await $("#orgBatch").getByRole("button",{name:"加标签",exact:true}).click();
  await $("#orgFields input").fill("尚未提交");
  await wake();await page.waitForTimeout(500);
  check(await $("#orgEdit").isVisible() && await $("#orgFields input").inputValue()==="尚未提交",
    "focus replaced assignment draft");
  await press("#orgCancel");
  const beforeEdit=await listing();
  const hide=await page.request.put(url("/me/organizer?page=0"),{headers,
    data:{owner:beforeEdit.owner,revision:beforeEdit.revision,
      change:{op:"hide",hidden:true,files:[{kind:"books",id:book}]}}});
  check(hide.ok(),"remote hide");
  await wake();await card.waitFor({state:"detached"});await idle();
  check(!await $("#orgBatch").isVisible() && (await $("#orgMessage").innerText()).includes("变化"),
    "hidden selection retained");
  await press('[data-space="hidden"]');await waitPage(9);
  await press(".orgLabels button:first-child");
  check(!errors.length,errors.join(", "));
  return {syncOK:true};
}
