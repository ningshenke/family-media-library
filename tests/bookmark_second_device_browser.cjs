async page=>{
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async l=>{await idle();await l.click({timeout:5000});await idle();};
  await page.setViewportSize({width:1280,height:800});
  await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);
  await click(id("enter"));await click(id("books").locator(".volumeName"));
  await id("text").waitFor();await idle();
  await click(id("toggleTools"));await click(id("bookMarks").locator("summary"));
  await click(id("marks").locator(".bookmarkRow").filter({hasText:"第14行"}).locator(".resultButton"));
  await id("readerActions").waitFor({state:"hidden",timeout:3000});
  const reached=await page.evaluate(()=>{
    const first=document.querySelector("#text .passageFocus");
    return reading.offset===Array.from(reading.text.split("第14行")[0]).length &&
      first?.textContent===Array.from(reading.text).slice(reading.offset,reading.offset+40).join("") && first.getBoundingClientRect().top>=0 &&
      first.getBoundingClientRect().bottom<document.getElementById("readingDock").getBoundingClientRect().top;
  });
  if(!reached)throw Error("synced bookmark did not lead to the expected text");
  return "secondDeviceOK";
}
