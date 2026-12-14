async page=>{
  const id=s=>page.locator("#"+s);
  const click=async b=>{
    await page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
    await b.click({timeout:4500});
  };
  await page.setViewportSize({width:920,height:728});
  await id("name").fill("家人");
  await id("password").fill(FIXTURE_PASSWORD);
  await click(id("enter"));
  const panel=id("homeIssues");
  await panel.waitFor({timeout:6500});
  const next=panel.getByRole("button",{name:"下一组选话"});
  for(let i=0;i<8;i++)await click(next);
  const target=panel.locator(".issuePageList button").filter({hasText:"72 话 · 2"});
  await click(target);
  await page.waitForFunction(()=>{
    const graphic=document.querySelector("#comicSurface img,#pdfScroll canvas");
    return graphic && graphic.getBoundingClientRect().width>0 &&
      (graphic.naturalWidth || graphic.getContext("2d").getImageData(graphic.width/2,graphic.height/2,1,1).data[3]===255);
  },null,{timeout:9000});
  await click(id("back"));
  await panel.waitFor({timeout:6500});
  if(!(await panel.locator("[aria-current]").innerText()).includes("72 话 · 2"))
    throw Error("Wrong duplicate selected after returning to the shelf");
  await page.setViewportSize({width:320,height:568});
  await panel.locator(".nearIssues").waitFor();
  const compact=panel.locator(".issuePageList button");
  if(await compact.count()!==5 || !(await compact.nth(2).innerText()).includes("72 · 2") ||
    !(await compact.nth(1).innerText()).includes("72 · 1") || !(await compact.first().innerText()).includes("70"))
    throw Error("Compact grid invented a gap or selected the wrong copy");
  const history=panel.locator(".previewIssue:visible");
  await history.first().waitFor();
  if(!await panel.locator(".logPreview h2").isVisible() || await panel.locator(".issueLog summary").isVisible())
    throw Error("Repeated the short history");
  if(await history.count()!==2 || !(await history.allInnerTexts()).every(t=>/第 [24] 话/.test(t) && t.includes("第 2 / 3 页")))
    throw Error("Earlier issues lost their saved positions or included another member");
  await click(history.filter({hasText:"第 2 话"}));
  await page.waitForFunction(()=>document.querySelector("#comicSurface img")?.naturalWidth>0 &&
    document.querySelector("#comicIssue").innerText.includes("第002话") &&
    document.querySelector("#position").innerText.startsWith("2 / "),null,{timeout:5000});
  await click(id("back"));
  await history.filter({hasText:"下篇"}).waitFor({timeout:4500});
  if(await history.count()!==1 || await history.filter({hasText:/第 [24] 话/}).count())
    throw Error("Current or nearby issue repeated in previous reads");
  await click(id("lastReading").locator(".issueSettings"));
  await click(page.locator("#readingMenu .issueMode"));
  await click(next);
  if(!(await history.filter({hasText:"第 4 话"}).isVisible()))throw Error("Lost earlier issue after paging");
  await click(panel.getByRole("button",{name:"回到本话"}));
  if(await history.count()!==1 || !(await panel.locator("[aria-current]").innerText()).includes("2 话"))
    throw Error("Return did not restore the group and deduplicate previous reads");
  const toggle=panel.locator(".issueToggle");
  await click(toggle);
  if(await history.count()!==2 || !await history.filter({hasText:"第 4 话"}).isVisible())
    throw Error("Folding shortcuts hid access to older chapters");
  await click(toggle);
  if(await history.count()!==1)throw Error("Unfolding left a duplicate chapter");
  return "secondCopyOK";
}
