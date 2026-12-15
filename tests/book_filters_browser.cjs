async page=>{
  const errors=[],history=[];
  page.on("request",r=>{
    if(r.method()!=="GET" && /\/(progress|opened|reading-status)$/.test(r.url()))history.push(r.url());
  });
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
  const gaps="#books .seriesVolume .missedIssues";
  const earlier=Array.from({length:17},(_,i)=>i+1);
  async function inspect(expected){
    const gap=find(gaps);
    check(await gap.innerText()==="漏读 "+expected.length+" 话","wrong number of missed issues");
    await gap.scrollIntoViewIfNeeded();
    check(await gap.evaluate(node=>{
      const box=node.getBoundingClientRect(),card=node.closest(".volume");
      const more=card.querySelector(".volumeMenu").getBoundingClientRect();
      const resume=card.querySelector(".volumeResume").getBoundingClientRect();
      return box.height>=38 && box.width>=44 && box.right<=more.left+1 && box.bottom<=resume.top+1 &&
        node.scrollWidth<=node.clientWidth+1 && node.contains(document.elementFromPoint(box.x+10,box.bottom-3));
    }),"overlapping issue buttons");
    await click(gaps);
    const numbers=await find(".issueTiles button").evaluateAll(nodes=>nodes.map(n=>Number(n.dataset.number)));
    check(numbers.join()===expected.join() &&
      await find(".issueTiles button:focus").getAttribute("data-number")==="1","out-of-scope issues or wrong focus");
    const intro=await find(".issueInfo").innerText();
    check(intro.includes("018话") && !intro.includes("读完 0 话"),"lost resume point "+intro);
    await page.keyboard.press("Escape");await find("#issueBrowser").waitFor({state:"hidden"});
    check(!history.length && await gap.evaluate(b=>document.activeElement===b),"preview changed history or focus");
  }
  await click("#personalBooks");await inspect(earlier.filter(n=>n!==2 && n!==9));
  await click("#sharedBooks");await inspect(earlier);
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
  const term=find("#search"),notice=find("#books .resultHint");
  const reset="#appliedFilters .clearConditions";
  await click("#refineBooks");await option("member","on");await click("#applyFilters");
  check((await find(reset).innerText()).includes("4 项"),"quick conditions omitted");
  await term.fill("第028话");await count(0);
  check((await notice.innerText()).includes("1 部作品"),"grouped search fallback");
  await click("#refineBooks");await resize(640,320);
  check(await find("#applyFilters").isDisabled() && (await find("#filterHint").innerText()).includes("1 部"),
    "no preview for hidden result");
  check(await page.evaluate(()=>[...document.querySelectorAll("#bookFilters button,#libraryAuthor")].every(b=>{
    const r=b.getBoundingClientRect();
    return r.width>=38 && r.height>=40 && r.left>=0 && r.right<=innerWidth &&
      b.contains(document.elementFromPoint(r.x+r.width/2,r.bottom-3));
  })),"landscape options inaccessible");
  await click("#filterKeyword");
  check((await find("#applyFilters").innerText()).includes("2 部"),"without keyword count");
  await click("#filterKeyword");await click("#resetFilters");
  check((await find("#applyFilters").innerText()).includes("1 部"),"reset discarded keyword");
  await page.keyboard.press("Escape");await find("#bookFilters").waitFor({state:"hidden"});
  check(await term.inputValue()==="第028话" && (await find(reset).innerText()).includes("4 项"),"draft leaked");
  await resize(320,640);await term.fill("很长的关键词".repeat(20));await click("#refineBooks");
  check(await page.evaluate(()=>document.getElementById("bookFilters").scrollWidth<=innerWidth &&
    document.getElementById("filterBody").scrollWidth<=document.getElementById("filterBody").clientWidth+1),
    "long query overflow");
  await click("#filterKeyword");await click("#applyFilters");await count(2);
  check(!await term.inputValue() && (await find(reset).innerText()).includes("4 项"),"keyword not removed independently");
  await term.fill("不存在的书");await click("#books .searchActions button:first-child");await count(2);
  check(!await term.inputValue() && await term.evaluate(n=>n===document.activeElement),"keyword action lost focus");
  await term.fill("第028话");await click("#books .searchActions .primary");
  const matched=find(".quickGrid button");
  check(await term.inputValue()==="第028话" && await matched.count()===1 &&
    await matched.locator("span").first().innerText()==="28" && (await matched.innerText()).includes("在架"),
    "reset changed query, membership or visible issue");
  await term.fill("");
  await click("#refineBooks");await option("status","reading");await option("kind","text");
  await find("#libraryAuthor").selectOption("沈云");await click("#applyFilters");
  await count(2);
  await click("#personalBooks");await click('#shelfFilter [data-status="reading"]');
  await click("#shelfOptions summary");
  await find("#shelfKind").selectOption("text");await find("#shelfAuthor").selectOption("沈云");
  await find("#shelfGroup").selectOption("tag:山水");await count(2);
  await click("#shelfOptions summary");
  check(await find("#appliedFilters .filterChip").count()===3 && (await find(reset).innerText()).includes("4 项"),
    "hidden shelf conditions");
  for(const width of [320,390,720,1366]){
    await resize(width,740);
    check(await page.evaluate(()=>{
      const buttons=[...document.querySelectorAll("#appliedFilters button")];
      return document.documentElement.scrollWidth<=innerWidth && buttons.every(b=>{
        const r=b.getBoundingClientRect();
        return r.height>=40 && r.width>=40 && r.top===buttons[0].getBoundingClientRect().top &&
          b.contains(document.elementFromPoint(r.x+8,r.y+15));
      });
    }),"hidden or wrapped common filters at "+width);
  }
  await resize(390,844);
  await click('#appliedFilters [aria-label="取消筛选，沈云"]');
  check((await find(reset).innerText()).includes("3 项") && await find("#appliedFilters .filterChip:focus").count()===1,
    "removing one condition lost focus or reset others");
  await term.fill("海风与小岛");
  check(!(await notice.innerText()).includes("1 部作品"),"off-shelf result counted on shelf");
  await term.fill("八月的云");await count(0);
  check((await notice.innerText()).includes("1 部作品"),"missing hidden shelf title");
  await click(reset);await count(1);
  check(await term.inputValue()==="八月的云" && await find("#appliedFilters").isHidden() &&
    await find('#shelfFilter [data-status=""]').getAttribute("aria-pressed")==="true","wrong shelf reset");
  await term.fill("");await click('#shelfFilter [data-status="reading"]');await click('#shelfFilter [data-status="reading"]');
  check(await find('#shelfFilter [data-status=""]').getAttribute("aria-pressed")==="true","reading toggle");
  await resize(320,640);
  await click("#shelfOptions summary");
  await find("#shelfAuthor").selectOption("明月与远山".repeat(18));
  await find("#shelfGroup").selectOption("series:"+"群山深处的日记".repeat(12));
  await click("#shelfOptions summary");await count(1);
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
    [...document.querySelectorAll("#appliedFilters button")].every(b=>{
      const r=b.getBoundingClientRect();
      return r.width>=40 && r.right<=innerWidth && b.contains(document.elementFromPoint(r.right-9,r.y+16));
    })),"long conditions cover their actions");
  await click(reset);await resize(390,844);

  await click("#sharedBooks");await count(2);
  await scope("reading");await count(3);
  check(!history.length,"filtering changed reading history");
  await scope("all");await scope("comic");await click(gaps);
  await click('.issueTiles [data-number="3"]');
  await page.waitForFunction(()=>document.querySelector("#comicSurface img")?.naturalWidth);
  await click("#back");
  check(await find(gaps).innerText()==="漏读 16 话","reading one issue should fill one gap");
  await term.fill("上一个账号的关键词");await click("#refineBooks");await click("#cancelFilters");
  await click("#profileMenu summary");await click("#memberSecurity");await click("#logout");await login("家人");
  check(!await term.inputValue() && await find("#filterKeyword").evaluate(n=>!n.textContent && !n.title &&
    !n.getAttribute("aria-label")),"keyword leaked across accounts");
  check(await find("#appliedFilters").isHidden() && await find('#libraryKinds [data-kind="all"]').getAttribute("aria-pressed")==="true",
    "filters carried across users");
  check(!await find(gaps).count(),"another member inherited unread gaps");
  await scope("reading");await count(0);
  check(!errors.length,errors.join(", "));
  return "filtersOK";
}
