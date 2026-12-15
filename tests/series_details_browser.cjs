async page=>{
  const base=new URL(page.url()).origin;
  const id=n=>page.locator("#"+n);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async el=>{await idle();await el.click({timeout:5000});await idle();};
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const panel=id("issueBrowser");
  const dialog=id("seriesDialog");
  const status=dialog.getByRole("status");
  const local=panel.locator('[data-kind="local"]');
  const open=async name=>{
    await id("collection").waitFor();
    await click(page.locator('[data-view="library"]').first());
    await click(page.locator("#books .seriesVolume .issuePicker").filter({hasText:name}));
    await panel.waitFor();
    check((await id("issueTitle").innerText())===name,"Wrong detail");
    await click(panel.getByRole("button",{name:"筛选与排序"}));
  };
  const choose=async()=>{
    await click(panel.locator("a"));
    await dialog.waitFor({timeout:8000});
    await idle();
    return dialog.locator("select option:checked").textContent();
  };
  await page.setViewportSize({width:390,height:844});
  await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);await click(id("enter"));
  await open("云海行舟");
  await local.filter({hasText:"0"}).waitFor({timeout:4000});
  check((await choose()).includes("云海行舟"),"Shared issue opened a different series");
  const up=dialog.locator(".seriesNext");
  check(await up.innerText()==="选第 22–31 话","Wrong starting point");
  await click(up);
  check((await status.innerText()).includes("10 项"),"Block lost the next range");
  await click(up);
  check((await status.innerText()).includes("0 项"),"Block could not be deselected");
  await click(up);
  await click(dialog.locator(".primary"));
  await page.waitForFunction(()=>document.querySelector("#message").textContent.includes("漫画已下载"),null,{timeout:35000});
  check(await page.evaluate(async()=>{
    const items=(await list("books",owner)).sort((a,b)=>a.series.order-b.series.order);
    return items.length===10 && items.every((b,i)=>b.series.number===22+i && b.series.title==="云海行舟") &&
      items.some(b=>b.format==="pdf" && b.pdfSource);
  }),"Incorrect on-device files");
  await page.goto(base);
  await open("云海行舟");
  await local.filter({hasText:"10"}).waitFor({timeout:5000});
  await click(local);
  const ranges=panel.locator(".issueTabs button");
  // Downloaded files are paged in batches of 24, even across catalog ranges.
  check(await ranges.count()===1 && await panel.locator(".issueRanges").isHidden(),
    "Ten downloaded files should fit on one page");
  const copyIds=await panel.locator(".issueTiles button").evaluateAll(tiles=>tiles.map(t=>Number(t.dataset.number)));
  check(copyIds.length===10 && copyIds.every((n,i)=>n===22+i),"Wrong device indicators");
  await choose();
  check(await up.innerText()==="选第 32–34 话","Existing issues were selected again");
  await page.goto(base);
  await open("上卷");
  await local.filter({hasText:"1"}).waitFor({timeout:5000});
  check((await choose()).includes("上卷"),"Wrong group on second link");
  check(await up.innerText()==="选第 21 话","Last gap not offered");
  check(errors.length===0,errors.join(", "));
  return "detailsOK";
}