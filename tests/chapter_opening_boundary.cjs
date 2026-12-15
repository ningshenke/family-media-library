async page=>{
  const $=s=>page.locator(s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  page.setDefaultTimeout(7000);
  await page.setViewportSize({width:320,height:600});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);
  for(const s of ["#enter","#lastReading .primary","#toggleTools","#downloadBook","#pickByPage"])await click(s);
  await $("#first").fill("1");await $("#last").fill("1");await click("#download");
  const offline=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await offline.waitFor();await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();await offline.click();await idle();
    await $("#flowJump").filter({hasText:"下载范围末尾"}).waitFor();
    if(!await $("#flowJump").isDisabled() || await $("#flowText").isVisible() ||
        await $("#scrollReading").isChecked() || await page.evaluate(()=>activePage.number!==0))
      throw Error("unavailable body or progress leaked into the opening");
  }finally{await page.context().setOffline(false);}
  return "boundaryOK";
}
