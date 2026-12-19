async page=>{
  const id=name=>page.locator("#"+name);
  const check=(ok,reason)=>{if(!ok)throw Error(reason);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy") &&
    !document.getElementById("books").hasAttribute("aria-busy"),null,{timeout:10000});
  const click=async target=>{await idle();await target.click({timeout:6000});await idle();};
  const navigate=()=>click(page.locator('#navigation [data-view="library"]'));
  const find=async text=>{await id("search").fill(text);await idle();};
  const errors=[],cards=page.locator("#books .volume"),titles=page.locator("#books .volumeName");
  page.on("pageerror",e=>errors.push(e.message));
  let stage="login";
  try{
    await page.setViewportSize({width:1240,height:820});
    await id("name").fill("sample");await id("password").fill(FIXTURE_PASSWORD);
    await click(id("enter"));await id("collection").waitFor();await idle();
    stage="comic";await navigate();
    await find("合成藏书 000003");
    check(await cards.count()===2,"duplicate titles");
    await find("合成藏书 000003 第１２话");
    const issues=page.locator("#books .quickGrid button");
    check(await cards.count()===1 && await issues.count()===1 &&
      await issues.first().innerText()==="12" && await issues.first().getAttribute("aria-label")==="第12话","subset");
    await find("3话");
    await click(page.locator('#libraryKinds [data-kind="comic"]'));
    check(!await cards.count(),"hidden issue");
    await find("");
    check(await cards.count()===3,"comic grouping");
    await click(id("bookDensity"));
    check(await cards.count()===3,"switch view");
    check(!errors.length,errors.join(","));
    return {seriesOK:true};
  }catch(e){
    throw Error(stage+": "+e.message+" / "+errors.join(",")+" / "+
      (await id("status").textContent())+" / "+(await id("libraryCount").textContent()));
  }
}
