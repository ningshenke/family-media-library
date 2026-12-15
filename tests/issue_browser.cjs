async page => {
  const id=name=>page.locator("#"+name);
  const dialog=id("issueBrowser");
  const byNumber=n=>dialog.locator('.issueTiles [data-number="'+n+'"]');
  const click=async locator=>{
    await page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
    await locator.click();
  };
  const check=(ok,message)=>{if(!ok) throw Error(message);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.setViewportSize({width:390,height:844});
  await id("name").fill("馆员");
  await id("password").fill(FIXTURE_PASSWORD);
  await id("enter").click();
  await id("homeIssues").locator(".homePick").waitFor();
  check(await id("homeIssues").isVisible() && !await id("lastReading").locator(".homePick").count(),"single mobile directory");
  const nearby=id("homeIssues").locator(".issuePageList button:visible");
  check(await nearby.count()===5 && await nearby.nth(2).getAttribute("aria-current")==="step","nearby shortcuts on phone");
  const options=id("lastReading").locator(".issueSettings");
  await options.click();
  check(await id("readingMenu").locator(".readingAlternate").isVisible(),"alternate mode missing in options");
  await page.keyboard.press("Escape");
  check(await id("readingMenu").isHidden(),"options did not close");
  await page.setViewportSize({width:1120,height:800});
  await id("homeIssues").waitFor();
  check(!await id("arrivals").isVisible() && !await id("watchShelf").isVisible(),
    "A single series must not have a duplicate arrival or empty playback panel");
  check(await id("lastReading").locator(".jacket").count()===1 &&
    !await id("lastReading").locator(".readingSwitch").count(), "Multiple issues occupied separate positions");
  check(await id("homeIssues").locator('[aria-current="step"]').getAttribute("aria-label")==="第038话",
    "Wrong issue on the home page");
  check(await id("lastReading").locator("progress").evaluate(p=>Math.abs(p.value-(37*3+1.325)/407)<.00001),
    "Home position lost the saved in-page anchor");
  const shortcuts=id("homeIssues").locator(".issuePageList button");
  const pageAction=name=>click(id("homeIssues").getByRole("button",{name,exact:true}));
  await shortcuts.nth(7).waitFor();
  check(await shortcuts.count()===8 && (await shortcuts.nth(4).innerText()).includes("已读") &&
    (await shortcuts.nth(5).innerText()).includes("第 2 页"),"Home shortcuts lost state");
  const range=id("homeIssues").getByRole("slider",{name:"滑动切换分话组"});
  check(await range.inputValue()==="4","slider did not follow current issue");
  const bounds=await range.boundingBox();
  await page.mouse.move(bounds.x+bounds.width*.25,bounds.y+bounds.height/2);
  await page.mouse.down();
  await page.mouse.move(bounds.x+bounds.width-2,bounds.y+bounds.height/2,{steps:8});
  await page.mouse.up();
  check(await range.inputValue()==="16" && (await shortcuts.last().innerText()).includes("136 话"),"last slider group");
  check(await id("lastReading").locator("progress").evaluate(p=>Math.abs(p.value-(37*3+1.325)/407)<.00001),
    "Browsing groups changed the reading position");
  await range.press("Home");
  check((await shortcuts.first().innerText()).includes("1 话"),"keyboard first group");
  await range.press("ArrowRight");
  check((await range.getAttribute("aria-valuetext")).includes("9–16 话"),"keyboard range announcement");
  await pageAction("回到本话");
  check(await range.inputValue()==="4","slider position was not restored");
  for(let i=0;i<4;i++)await pageAction("下一组选话");
  const labels=await shortcuts.allInnerTexts();
  check((await range.getAttribute("aria-valuetext")).includes("65–72 话"),"missing and repeated issues changed real range");
  check(labels[5]==="70 话" && labels[6]==="72 话 · 1" && labels[7]==="72 话 · 2","Invented or combined chapter");
  await page.setViewportSize({width:721,height:568});
  check(await id("homeIssues").evaluate(row=>row.scrollWidth<=row.clientWidth &&
    [...row.querySelectorAll("button")].filter(b=>b.getClientRects().length).every(b=>b.offsetHeight>=36 && b.scrollWidth<=b.clientWidth+1)),"Clipped shortcut");
  await pageAction("上一组选话");
  await pageAction("回到本话");
  check(await shortcuts.nth(5).evaluate(b=>b===document.activeElement),"Lost focus returning to current chapter");
  await page.setViewportSize({width:390,height:844});
  await click(id("lastReading").getByRole("button",{name:"最近使用"}));
  const recent=id("recentActivity");
  await recent.waitFor();
  check(await recent.locator(".mediaResume").count()===1 &&
    (await recent.locator(".mediaResume").innerText()).includes("第038话"),
    "Reading-only home should lead with the current issue");
  await click(recent.locator(".issueLog summary"));
  await recent.locator(".logEntry").filter({hasText:"第039话"}).waitFor();
  check(await recent.locator(".logEntry").count()===1 &&
    (await recent.innerText()).includes("第 3 / 3 页"),"Earlier issue lost its saved position");
  await click(recent.getByRole("button",{name:"关闭最近使用"}));
  const facet=key=>dialog.locator('.issueFilters [data-kind="'+key+'"]');
  const refine=dialog.getByRole("button",{name:"筛选与排序"});
  const choose=async key=>{
    if(!await facet(key).isVisible())await click(refine);
    await click(facet(key));
    check(await refine.getAttribute("aria-expanded")==="false","Options stayed open");
  };
  const shown=()=>dialog.locator(".issueTiles button[data-number]").evaluateAll(rows=>rows.map(b=>Number(b.dataset.number)));
  await click(id("lastReading").locator(".jacket"));
  await click(refine);
  await facet("local").filter({hasText:"0"}).waitFor({timeout:4500});
  const baseline=await facet("all").boundingBox();
  await choose("reading");
  check((await shown()).join(",")==="38,39","Last page or partial image lost");
  await choose("finished");
  check((await shown()).join(",")==="37","Finished mark");
  await choose("local");
  check(!(await shown()).length && await dialog.locator(".noIssues").isVisible(),"Phantom download");
  await click(refine);
  check(Math.abs((await facet("all").boundingBox()).y-baseline.y)<1,"Controls moved after filtering");
  await choose("new");
  check(await facet("new").getAttribute("aria-label")==="未读 133 话","Skipped chapters counted as read");
  await click(dialog.getByText("定位上次"));
  check(await facet("all").getAttribute("aria-pressed")==="true","Locate did not clear status");
  await click(dialog.getByRole("button",{name:"关闭选话"}));
  await click(id("lastReading").locator(".homeSeriesTitle"));
  await click(dialog.getByRole("button",{name:"关闭选话"}));
  await page.setViewportSize({width:1120,height:800});
  await click(id("homeIssues").locator(".issuePicker"));
  await dialog.waitFor();
  check(await byNumber(38).getAttribute("aria-current")==="step","Current chapter");
  check((await byNumber(37).innerText()).includes("已读"),"Manual mark");
  check((await byNumber(39).innerText()).includes("到末页"),"Last page is not a manual mark");
  for (const [width,height] of [[320,568],[740,360],[1280,820],[390,844]]) {
    await page.setViewportSize({width,height});
    await click(dialog.getByText("定位上次"));
    check(await dialog.evaluate(d=>{
      const rect=q=>d.querySelector(q).getBoundingClientRect();
      const a=rect("[aria-current]"),b=rect(".issueTiles"),f=rect(".issueFind");
      return d.scrollWidth<=d.clientWidth && a.top>=b.top && a.bottom<=b.bottom &&
        f.bottom<=innerHeight+1 && a.height>=42 && document.activeElement===d.querySelector("[aria-current]");
    }),"Directory overflow or hidden selection at "+width);
  }
  await click(refine);
  await click(dialog.getByText("正序 ↑"));
  check(await dialog.locator(".issueTiles button").first().getAttribute("data-number")==="136","Descending order");
  const lookup=async n=>{
    await dialog.getByPlaceholder("输入话数").fill(n);
    await dialog.locator(".issueFind").getByRole("button",{name:"查找",exact:true}).click();
  };
  await lookup("71");
  check(await dialog.getByRole("status").textContent()==="无此话","Missing number routed to a different chapter");
  await lookup("０７２");
  check(await byNumber(72).count()===2,"Duplicate number hidden");
  await lookup("75");
  check(await byNumber(75).evaluate(b=>document.activeElement===b),"Numeric lookup");
  await click(dialog.locator(".issueTabs button").first());
  await click(byNumber(136));
  await id("comicSurface").locator("img").waitFor();
  await click(id("comicIssue"));
  check(await byNumber(136).getAttribute("aria-current")==="step","Paged position");
  check(!await dialog.locator(".issueHero").count() &&
    (await dialog.locator(".readerSheetHead").innerText()).includes("第 136 话"),"Wrong reading context");
  const pull=async distance=>{
    const rect=await dialog.locator(".readerSheetHead > div").boundingBox();
    const x=rect.x+25,y=rect.y+15;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x,y+distance,{steps:8});
    await page.mouse.up();
  };
  await pull(23);
  check(await dialog.isVisible() && !await dialog.evaluate(d=>d.style.translate),"Short drag dismissed the sheet");
  await pull(114);
  await dialog.waitFor({state:"hidden",timeout:2000});
  check(await id("comicSurface").isVisible(),"Dismissed the reader");
  await click(id("comicIssue"));
  const direct=async n=>{
    await dialog.getByPlaceholder("输入话数").fill(n);
    await click(dialog.locator(".jumpNow"));
  };
  await direct("71");
  check(await dialog.locator(".issueMatches button").count()===3,"Missing issue needs nearby suggestions");
  await direct("第７２話");
  check(await dialog.locator(".issueMatches button").count()===2,"A duplicate opened without asking");
  await click(dialog.getByText("定位本话"));
  await click(dialog.locator(".issueTabs button").nth(1));
  await click(byNumber(38));
  const stripReady = n=>page.waitForFunction(n=>{
    const el=document.querySelector("#stripPages img[data-issue='"+n+"']");
    return document.getElementById("stripIssue").value===String(n) && el?.naturalWidth;
  },n);
  await stripReady(38);
  await click(id("stripIssue"));
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  check(await id("strip").isVisible(),"Closing directory also closed strip");
  await click(id("stripIssue"));
  const art=dialog.locator(".directoryArt");
  if(await art.getAttribute("aria-pressed")==="false")await click(art);
  for(const [width,height,minimum] of [[320,568,9],[740,360,4],[1280,820,18],[390,844,16]]){
    await page.setViewportSize({width,height});
    await click(dialog.getByText("定位本话"));
    check(await dialog.evaluate((d,min)=>{
      const grid=d.querySelector(".issueTiles"), viewport=grid.getBoundingClientRect();
      const visible=[...grid.children].filter(tile=>{
        const r=tile.getBoundingClientRect();
        return r.top>=viewport.top-1 && r.bottom<=viewport.bottom+1;
      });
      const here=d.querySelector("[aria-current]");
      return d.scrollWidth<=d.clientWidth+1 && visible.length>=min && visible.includes(here) &&
        here.dataset.number==="38" && d.querySelector(".jumpNow").getBoundingClientRect().bottom<=innerHeight+1;
    },minimum),"Clipped preview grid or jump controls at "+width);
  }
  await direct("135");
  await stripReady(135);
  await click(id("stripIssue"));
  await lookup("38");
  await click(byNumber(38));
  await stripReady(38);
  check(await page.evaluate(()=>{
    const img=document.querySelector('#stripPages img[data-issue="38"][data-page="2"]').getBoundingClientRect();
    return Math.abs((document.getElementById("stripView").getBoundingClientRect().top-img.top)/img.height-.325)<.01;
  }),"Strip chapter change lost the saved image anchor");
  await click(id("stripBack"));
  await id("collection").waitFor();
  await click(page.locator("#books .seriesVolume .issuePicker"));
  check(await dialog.locator(".issueTiles button").count()===2,"Personal shelf ignored");
  await click(dialog.getByText("查看全套"));
  check(await dialog.locator(".issueTiles button").count()===24,"Full listing unavailable");
  await click(dialog.getByRole("button",{name:"关闭选话"}));
  await click(id("profileMenu").locator("summary"));
  await click(id("memberSecurity"));await click(id("logout"));
  await id("enter").waitFor();
  check(!await dialog.locator("*").count(),"Private data left in directory");
  check(!errors.length,errors.join(", "));
  return {longSeries:true};
}
