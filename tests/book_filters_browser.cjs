async page=>{
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const find=s=>page.locator(s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await find(s).click({timeout:5000});await idle();};
  const login=async name=>{
    await find("#name").fill(name);
    await find("#password").fill(FIXTURE_PASSWORD);
    await click("#enter");await click('#navigation [data-view="library"]');
  };
  const scope=k=>click('#libraryKinds [data-kind="'+k+'"]');
  const option=(key,value)=>click('#filterChoices [name="'+key+'"][value="'+value+'"]');
  const count=async n=>{
    const titles=await find("#books .volume .bookTitle").allTextContents();
    check(titles.length===n,"expected "+n+" works, got "+titles.join(","));
  };
  const card=title=>find("#books .volume").filter({has:page.getByRole("heading",{name:title,exact:true})});
  const resize=(width,height)=>page.setViewportSize({width,height});
  await resize(390,844);
  await login("馆员");
  for(const width of [320,360,390,526,720,721,768,960,1366]){
    await resize(width,778);
    check(await page.evaluate(()=>{
      const buttons=[...document.querySelectorAll("#libraryKinds button,.librarySort,#refineBooks,#bookDensity")];
      const boxes=buttons.map(b=>b.getBoundingClientRect());
      return document.documentElement.scrollWidth<=innerWidth && boxes.every((r,i)=>
        r.width>=36 && r.height>=40 && r.right<=innerWidth+1 && (!i || boxes[i-1].right<=r.left+1));
    }),"narrow controls at "+width);
  }
  await resize(390,844);
  await scope("reading");await scope("comic");await count(2);
  const manga=card("云海行舟");
  const here=await manga.locator(".volumeResume").innerText();
  check(here.includes("18 话") && here.includes("59%"),"wrong series position "+here);
  await click("#bookDensity");
  check((await manga.locator(".volumePosition").innerText()).includes("59%"),"missing list progress");
  await click("#bookDensity");
  await click("#refineBooks");
  await option("member","off");
  check(await find("#applyFilters").isDisabled(),"empty preview");
  await resize(568,320);
  await click("#resetFilters");await click("#cancelFilters");await count(2);
  await resize(320,640);
  await click("#refineBooks");await option("status","new");await option("member","off");
  check((await find("#applyFilters").innerText()).includes("2 部"),"wrong grouped count");
  await click("#applyFilters");await count(2);
  check((await manga.innerText()).includes("3 / 29 话"),"mismatched partial series");
  await manga.locator(".saveOnShelf").click();
  check((await find("#pickIssues .pickNumbers button").allTextContents()).join()==="2,9","quick add widened");
  await page.keyboard.press("Escape");
  await find("#search").fill("第028话");
  check((await find(".quickGrid button").allTextContents()).join()==="28","search lost filters");
  await find("#search").fill("云海行舟");
  await click("#bookActions summary");await click("#pickStart");await click("#pickAll");
  check((await find("#pickSummary").innerText()).includes("已选 3 项"),"wrong selection");
  await click("#pickApply");await count(0);
  await find("#search").fill("");await count(1);
  check(await card("海风与小岛").count()===1,"another work changed");
  await resize(390,844);await scope("all");
  await click("#refineBooks");await option("status","want");await click("#applyFilters");
  await count(1);check(await card("长风万里").count()===1,"want mark");
  await click("#appliedFilters button");await click("#refineBooks");
  await option("kind","text");await option("status","finished");await click("#applyFilters");
  await count(1);check(await card("雾都来客").count()===1,"finished mark");
  await scope("reading");await count(3);
  await click("#refineBooks");await find("#libraryAuthor").selectOption("沈云");await click("#applyFilters");
  await count(2);
  await click("#personalBooks");await click('#shelfFilter [data-status="reading"]');
  await click("#shelfOptions summary");
  await find("#shelfKind").selectOption("text");await find("#shelfAuthor").selectOption("沈云");
  await find("#shelfGroup").selectOption("tag:山水");await count(2);
  await click("#shelfOptions summary");
  check(await find("#appliedFilters button").count()===3,"hidden shelf conditions");
  await click("#sharedBooks");await count(2);
  await scope("reading");await count(3);
  await click("#profileMenu summary");await click("#memberSecurity");await click("#logout");await login("家人");
  check(await find("#appliedFilters").isHidden() && await find('#libraryKinds [data-kind="all"]').getAttribute("aria-pressed")==="true",
    "filters carried across users");
  await scope("reading");await count(0);
  check(!errors.length,errors.join(", "));
  return "filtersOK";
}
