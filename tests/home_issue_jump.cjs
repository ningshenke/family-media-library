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
  const history=page.locator(".previousIssues button");
  if(await history.count()!==2 || !(await history.allInnerTexts()).every(t=>/第00[24]话/.test(t) && t.includes("第 2 / 3 页")))
    throw Error("Earlier issues lost their saved positions or included another member");
  await click(history.filter({hasText:"第002话"}));
  await page.waitForFunction(()=>document.querySelector("#comicSurface img")?.naturalWidth>0 &&
    document.querySelector("#comicIssue").innerText.includes("第002话") &&
    document.querySelector("#position").innerText.startsWith("2 / "),null,{timeout:5000});
  await click(id("back"));
  await history.filter({hasText:"下篇"}).waitFor({timeout:4500});
  if(await history.filter({hasText:"第002话"}).count())throw Error("Current issue repeated in previous reads");
  return "secondCopyOK";
}
