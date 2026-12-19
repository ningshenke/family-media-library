async page=>{
  page.setDefaultTimeout(10000);
  const $=s=>page.locator(s);
  const check=(ok,reason)=>{if(!ok)throw Error(reason);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy") &&
    !document.getElementById("books").hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  const choose=async (s,value)=>{await $(s).selectOption(value);await idle();};
  const search=async text=>{await $("#search").fill(text);await idle();};
  const cards=$("#books .volume"), errors=[];
  const title=async()=>$("#books .volumeName").first().innerText();
  const checkWidth=async()=>check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"overflow");
  let full=0, pages=0, labels=0;
  page.on("pageerror",err=>errors.push(err.message));
  page.on("request",req=>{
    const url=new URL(req.url()),params=url.searchParams;
    if(!url.pathname.endsWith("/api/v1/books") || params.has("only"))return;
    if(params.has("facets"))labels++;
    else if(params.has("volume"))pages++;
    else if(!params.has("preview"))full++;
  });
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);
  await click("#enter");await $("#shelfCount").waitFor();
  await click("#jumpShelf");
  check(await cards.count()===72 && await $("#shelfCount").innerText()==="9999 部","first shelf page");
  check(await page.evaluate(()=>library.length===89) && labels===0,"eager details or labels");
  await page.setViewportSize({width:320,height:568});await checkWidth();
  await click("#volumesTop > button:last-child");
  check((await title()).includes("009927"),"second page");
  await page.route(url=>url.pathname.endsWith("/books") && url.searchParams.get("direction")==="asc",
    r=>r.abort(),{times:1});
  await click("#shelfOptions summary");
  check(await $("#shelfAuthor option").count()===5 && labels===1,"incomplete author list");
  await choose("#shelfOrder","asc");
  check(await $("#shelfOrder").inputValue()==="default" && (await title()).includes("009927") &&
    await $("#volumesTop input").inputValue()==="2","failed turn did not restore state");
  await choose("#shelfOrder","asc");
  await choose("#shelfGroup","series:合辑云");
  await choose("#shelfSort","author");
  check(await cards.count()===2 && (await title()).includes("000061"),"filtered order");
  await choose("#shelfOrder","desc");
  check((await title()).includes("000090"),"descending order");
  await choose("#shelfAuthor","作者61");
  await click("#shelfOptions summary");
  await click('#shelfFilter [data-status="finished"]');
  await checkWidth();
  await search("000090");
  check((await $(".noWorks").innerText()).includes("找到了 1 部"),"wrong shelf count");
  await search("000061");
  check(await cards.count()===1 && (await title()).includes("000061"),"did not reach author outside page");
  await click("#books .jacket");await $("#reader").waitFor();
  check((await $("#text").innerText()).includes("林间来信"),"wrong text");
  await click("#back");
  check(await cards.count()===1 && (await title()).includes("000061"),"lost work after reading");
  await click("#sharedBooks");
  check(await $("#search").inputValue()==="000061","shared query");
  await click("#personalBooks");
  check(await cards.count()===1 && await $("#shelfAuthor").inputValue()==="作者61","lost shelf filter");
  // Home can preview the default added order without a complete reload.
  await click("#shelfOptions summary");
  await choose("#shelfSort","added");await choose("#shelfOrder","default");
  await click("#shelfOptions summary");
  await click("#closeShelfSearch");
  check(await page.evaluate(()=>!document.getElementById("home").hidden && shelfPreview.partial() && library.length<125),
    "partial shelf used as home");
  await $("#familyQuery").focus();
  await $("#familyQuery").fill("000061");
  await click("#findOnShelf");
  check(await cards.count()===1 && (await title()).includes("000061"),"home search lost work");
  // Simulate a failed return. The reader must still see the original query and result.
  await page.route(url=>url.pathname.endsWith("/books") && url.searchParams.has("preview"),
    r=>r.abort(),{times:1});
  await click("#closeShelfSearch");
  check(await $("#search").inputValue()==="000061" && await cards.count()===1,"failed home load cleared scope");
  await click("#closeShelfSearch");
  check(await $("#jumpShelf").isVisible() && await $("#search").isHidden(),"search did not close");
  check(!full && !errors.length,"full loads "+full+" "+errors.join(","));
  return {shelfPagesOK:true,pages,labels,full};
}
