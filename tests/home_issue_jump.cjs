async page=>{
  const id=s=>page.locator("#"+s);
  const click=async b=>{
    await page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
    await b.click({timeout:4500});
  };
  await page.setViewportSize({width:320,height:628});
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
  return "secondCopyOK";
}
