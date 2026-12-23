async page=>{
  page.setDefaultTimeout(7500);
  const $=s=>page.locator(s);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const press=async s=>{await idle();await $(s).click();await idle();};
  const size=(width,height)=>page.setViewportSize({width,height});
  const pick=i=>$(".orgPick input").nth(i);
  const cdp=await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
  const send=(type,p)=>cdp.send("Input.dispatchTouchEvent",{type,touchPoints:p?[p]:[]});
  async function touch(i,action){
    const file=$(".orgOpen").nth(i);
    await file.evaluate(n=>n.scrollIntoView({block:"center"}));
    await page.waitForTimeout(120);
    const r=await file.boundingBox(),p={x:r.x+r.width/2,y:r.y+r.height/2};
    await send("touchStart",p);
    if(action==="scroll"){
      await send("touchMove",{...p,y:p.y-40});
      await send("touchMove",{...p,y:p.y-85});
    }
    if(action!=="tap")await page.waitForTimeout(700);
    await send("touchEnd");
    await page.waitForTimeout(180);
    await idle();
  }
  const query=async name=>{await $("#orgQuery").fill(name);await idle();};
  const details=async i=>{await $(".orgMore").nth(i).click();await $(".orgFacts").waitFor();};
  const selected=async count=>check(await $("#organizer").isVisible() && !await $("#orgEdit").isVisible() &&
    await $(".orgPick input:checked").count()===count,"expected selection of "+count);
  await size(360,780);
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);
  await press("#enter");await press("#moreViews");await press("#openOrganizer");
  await $(".orgCard").first().waitFor();
  await touch(2,"scroll");await selected(0);
  await touch(2,"hold");await selected(1);
  check(await pick(2).isChecked(),"held cover was not selected");
  await touch(3,"tap");await selected(2);
  await touch(2,"tap");await selected(1);
  await details(3);await press("#orgSave");await selected(0);
  await query("长书名");
  await $(".orgOpen").click({button:"right"});
  await $(".orgFacts").waitFor();
  check(await $(".orgFacts h3").innerText()==="长书名"+"A".repeat(120)+"<em>尾声</em>" &&
    await $("#orgEdit").evaluate(n=>n.scrollWidth<=n.clientWidth),"clipped or interpreted title");
  await page.keyboard.press("Escape");await $("#orgEdit").waitFor({state:"hidden"});
  await query("000061");await details(0);
  const content=await $(".orgFacts").innerText();
  for(const word of ["合成藏书 000061","读到第 4 页","远山","周末","长途"])
    check(content.includes(word),"missing "+word);
  await size(568,320);
  check(await $("#orgEdit").evaluate(el=>el.scrollWidth<=el.clientWidth),"overflow");
  await press("#orgCancel");await size(320,568);
  await press('[data-layout="list"]');await details(0);await press("#orgSave");
  await selected(1);await touch(0,"tap");await selected(0);
  await press('[data-layout="details"]');
  check((await $(".orgText").innerText()).includes("读到第 4 页"),"detail row");
  await details(0);await press(".orgLaunch");
  await $("#reader").waitFor();await press("#back");
  await $("#organizer[open] .orgCard").first().waitFor();
  check(await $("#orgQuery").inputValue()==="000061","lost query");
  for(const [term,value] of [["小径","1:01 / 2:00"],["微风","1:01 / 2:00"],["旅行","1:01:52 / 1:06:40"]]){
    await query(term);
    check(await $(".orgCard").count()===3 && await $(".orgText .orgPosition").count()===1 &&
      (await $(".orgText .orgPosition").innerText()).includes(value),"position "+term);
  }
  await query("000061");await pick(0).check();
  await $("#orgBatch").getByRole("button",{name:"隐藏",exact:true}).click();await idle();
  await press('[data-space="hidden"]');await details(0);
  check(!await $(".orgLaunch").count() && (await $(".orgFacts").innerText()).includes("单独隐藏"),"hidden");
  await press("#orgCancel");
  await press('[data-space="tag"]');await press(".orgFolder");
  await $("#orgGroup").getByRole("button",{name:"隐藏标签",exact:true}).click();await idle();
  await press('[data-space="hidden"]');await details(0);
  check((await $(".orgFacts").innerText()).includes("单独隐藏和标签隐藏"),"second cause");
  await press("#orgCancel");await press(".orgLabels button:first-child");
  await details(0);
  check((await $(".orgFacts").innerText()).includes("远山（已隐藏）") &&
    !(await $(".orgFacts").innerText()).includes("单独隐藏"),"premature restore");
  await press("#orgCancel");await press("#orgGroup .orgPill");
  await press('[data-space="all"]');await query("000061");await touch(0,"tap");
  await $("#reader").waitFor();
  check(!errors.length,errors.join(", "));
  return {detailsOK:true};
}
