async page=>{
  page.setDefaultTimeout(12000);
  const $=s=>page.locator(s);
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  async function press(selector){
    await idle();await $(selector).click();await idle();
  }
  const button=async name=>{
    await idle();await $("#organizer").getByRole("button",{name,exact:true}).click();await idle();
  };
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.setViewportSize({width:360,height:780});
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);await $("#enter").click();
  await $("#moreViews").waitFor();
  await press("#moreViews");await press("#openOrganizer");
  check(await $(".orgCard").count()===48,"first page");
  const pick=()=>$(".orgPick input").first().check();
  const firstName=()=>$(".orgText strong").first().innerText();
  await pick();
  await button("下一页");
  check((await firstName()).endsWith("000048"),"second page");
  await pick();
  await $("#orgPages input").fill("3");await button("跳转");
  check((await firstName()).endsWith("000096"),"numeric jump");
  await pick();
  await button("加标签");await $("#orgFields input").fill("跨页");await press("#orgFields .orgNew");
  await press("#orgSave");
  await $("#orgQuery").fill("跨页");await idle();
  const titles=await $(".orgText strong").allTextContents();
  check(titles.length===3 && titles.every((s,i)=>s.endsWith(String(i*48).padStart(6,"0"))),"cross-page selection");
  let resume,started;
  const delayed=new Promise(resolve=>resume=resolve);
  const first=new Promise(resolve=>started=resolve);
  await page.route(url=>url.pathname.endsWith("/me/organizer") && url.searchParams.get("q")==="000026",
    async route=>{
      const previous=await route.fetch();
      started();
      await delayed;
      await route.fulfill({response:previous}).catch(()=>{});
    },{times:1});
  await $("#orgQuery").fill("000026");
  await Promise.race([first,page.waitForTimeout(5000).then(()=>{throw Error("search not sent");})]);
  await $("#orgQuery").fill("000052");await idle();
  resume();await page.waitForTimeout(240);
  check(await $(".orgCard").count()===1 && (await firstName()).endsWith("000052"),"stale search");
  await $("#orgQuery").fill("");await idle();await pick();
  await page.evaluate(async()=>{
    const path="/me/organizer?page=0", {owner,revision}=await api(path);
    await api(path,"PUT",{owner,revision,change:{op:"layout",layout:"list"}});
  });
  await button("下一页");
  check(!await $("#orgBatch").isVisible() && (await $("#orgMessage").innerText()).includes("取消跨页选择"),
    "selection retained across concurrent change");
  check((await firstName()).endsWith("000048"),"still on requested page");
  check(await $("#orgPages").evaluate(n=>n.scrollWidth<=n.clientWidth),"pager overflow");
  const target=$(".orgOpen").nth(13);
  await target.evaluate(n=>n.scrollIntoView({block:"center"}));
  const y=await $("#orgScroll").evaluate(n=>n.scrollTop);
  check(y>0,"test must reach a scrolled position");
  await button("打开 合成藏书 000061");
  await $("#reader").waitFor();
  await press("#back");
  await $("#organizer[open] .orgCard").first().waitFor();
  check((await firstName()).endsWith("000048"),"lost page when leaving book");
  check(Math.abs(await $("#orgScroll").evaluate(n=>n.scrollTop)-y)<=2,"lost scroll position");
  check(!errors.length,errors.join(", "));
  return {crossPageOK:true};
}