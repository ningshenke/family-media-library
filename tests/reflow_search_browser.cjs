async page=>{
  const $=s=>page.locator(s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  async function click(s){await $(s).click({timeout:5000});await idle();}
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await click("#lastReading .primary");
  if(await $("#readingOptions").isHidden())await click("#toggleTools");
  await $("#pdfMode").selectOption("reflow");await idle();
  if(await $("#readingOptions").isHidden())await click("#toggleTools");
  await click("#findText summary");await $("#queryText").fill("DAY");
  await click("#textQuery button");
  if(await $("#matches mark").textContent()!=="day")throw Error("reflow case match");
  await click("#matches button");
  if(await $("#readingOptions").isHidden())await click("#toggleTools");
  for(const width of [390,320]){
    await page.setViewportSize({width,height:568});
    await $("#findJumps").scrollIntoViewIfNeeded({timeout:3100});
    if(!await $("#findJumps").evaluate(bar=>{
      const parent=bar.getBoundingClientRect();
      return bar.scrollWidth<=bar.clientWidth+1 && parent.height<55 &&
        [...bar.querySelectorAll("button")].every(b=>{
          const r=b.getBoundingClientRect();
          return r.height>=40 && r.left>=parent.left-1 && r.right<=parent.right+1;
        });
    }))throw Error("inline controls overflow "+width);
  }
  await click("#showMatches");
  if(await $("#matches [aria-current] mark").textContent()!=="day")throw Error("lost result");
  await click("#matches button");
  await $("#pdfMode").selectOption("original");await idle();
  if(await $("#findJumps").isVisible())throw Error("reflow jumps on original PDF");
  return "reflowOK";
}
