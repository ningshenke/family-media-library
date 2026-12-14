async page=>{
  await page.context().setOffline(false);
  await page.evaluate(async()=>{
    const end=performance.now()+20000;
    while(performance.now()<end){
      const pos=await one("positions",owner,current.id);
      if(pos.page===163 && pos.dirty && pos.conflict?.page===70 && pos.conflict.offset===4)return;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw Error("Automatic recovery did not retain both reading positions");
  });
  await page.locator("#openChapters").click();
  await page.locator("#leaveBook").click();
  await page.locator("#books").getByRole("button",{name:/冲突/}).first().click();
  await page.getByRole("button",{name:"使用本机位置"}).waitFor();
  await page.getByRole("button",{name:"使用服务器位置"}).waitFor();
  return "conflictOK";
}
