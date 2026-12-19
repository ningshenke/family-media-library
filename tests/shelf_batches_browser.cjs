async page=>{
  page.setDefaultTimeout(10000);
  const $=selector=>page.locator(selector);
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy") &&
    !document.getElementById("books").hasAttribute("aria-busy"));
  const press=async s=>{await idle();await (typeof s==="string"?$(s):s).click();await idle();};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);
  await press("#enter");await $("#shelfCount").waitFor();
  const count=parseInt(await $("#shelfCount").innerText(),10);
  const cards=$("#books .volume");
  const names=()=>$("#books .volumeName").allInnerTexts();
  const digits=n=>String(n).padStart(6,"0");
  check(count>=180 && await cards.count()===6,"initial row "+count);
  const bounded=()=>page.evaluate(()=>library.length<=85 && shelfPreview.partial());
  check(await bounded(),"full shelf on login");
  const first=await names();
  check(first[0].endsWith(digits(count-1)),"wrong order on ties "+first[0]);
  await page.route(url=>url.pathname.endsWith("/books") && Number(url.searchParams.get("preview"))>0,
    r=>r.abort(),{times:1});
  await press("#shelfPrevious");
  check((await names()).join()===first.join() && !!(await $("#status").innerText()),"failed turn lost row");
  await press("#shelfPrevious");
  check((await names()).at(-1).endsWith("000000") && await bounded(),"reverse wrap");
  await press("#shelfNext");
  check((await names()).join()===first.join(),"forward wrap");
  for(let i=1;i<=15;i++){
    await press("#shelfNext");
    check((await names())[0].endsWith(digits(count-1-i*6)),"gap or duplicate at page "+(i+1));
  }
  check(await bounded(),"batches accumulated");
  const anchor=(await names())[0];
  await page.setViewportSize({width:1230,height:860});
  await page.waitForFunction(name=>[...document.querySelectorAll("#books .volumeName")].some(e=>e.innerText===name),anchor);
  await page.setViewportSize({width:390,height:844});
  await $("#familyQuery").focus();
  check(await $("#jumpShelf").isHidden(),"search not expanded");
  await press("#expandShelf");
  check(await cards.count()===72 && await $("#volumesTop").isVisible(),"full shelf DOM unbounded");
  await $("#search").fill("000061");await idle();
  check(await cards.count()===1 && await $("#volumesTop").isHidden(),"search only looked at the first page");
  await $("#search").fill("");await idle();
  const pageOfBook=Math.floor((count-62)/72)+1;
  await $("#volumesTop input").fill(String(pageOfBook));await press("#volumesTop form button");
  const tile=cards.filter({hasText:"000061"});
  await press(tile.locator(".jacket"));
  await $("#reader").waitFor();
  check((await $("#text").innerText()).includes("林间来信"),"wrong work opened");
  await press("#back");await tile.waitFor();
  check(await $("#volumesTop input").inputValue()===String(pageOfBook),"reader lost page");
  if(!await $("#pickStart").isVisible())await press("#bookActions summary");
  await press("#pickStart");await press(".pickTile >> nth=0");
  await page.setViewportSize({width:320,height:704});
  await press("#volumesTop > button:last-child");
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
    document.activeElement===document.querySelector("#volumesTop")),"paging opened keyboard or overflowed");
  await press(".pickTile >> nth=0");
  check((await $("#pickSummary").innerText()).includes("2 项"),"lost cross-page selection");
  await press("#pickAll");
  check((await $("#pickSummary").innerText()).includes(count+" 项"),"select all stopped at page");
  await press("#pickCancel");
  await press("#closeShelfSearch");
  if(!await $("#refresh").isVisible())await press("#bookActions summary");
  await press("#refresh");
  await $("#shelfOptions summary").click();await idle();
  check(await $("#shelfAuthor option").count()>=3,"missing author outside batch");
  await $("#shelfAuthor").selectOption("École");await idle();
  check(await cards.count()===1,"author filter incomplete");
  check(!errors.length,errors.join(","));
  return {batchesOK:true};
}
