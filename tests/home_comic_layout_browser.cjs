async page=>{
  const $=s=>page.locator(s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);
  await click("#enter");await $("#shelfCount").waitFor();
  const hidden=()=>page.evaluate(()=>{
    const current=library.find(b=>b.format==="cbz" && b.page!=null);
    return current && comicSeries.groupFor(current)?.summary && !homeLayout.selectBooks([current]).length &&
      !document.querySelector("#homeResume").textContent.includes("山间游记");
  });
  if(!await hidden())throw Error("series not hidden before switching");
  await click("#shelfOptions summary");
  await $("#shelfSort").selectOption("title");await idle();
  await page.waitForFunction(()=>document.querySelector("#shelfSort").value==="title" && !$("collection").inert);
  if(!await hidden())throw Error("series no longer hidden after sorting");
  if(!await $("#shelfOptions").evaluate(n=>n.open))await click("#shelfOptions summary");
  await click("#shelfView");
  await $("#volumesTop input").waitFor();
  if(!await hidden())throw Error("series visible after switching views");
  await $("#volumesTop input").fill("2");await click("#volumesTop form button");
  if(!await hidden())throw Error("series visible after paging");
  return {layoutOK:true};
}