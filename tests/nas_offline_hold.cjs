async page=>{
  await page.context().setOffline(true);
  const card=page.locator("#mediaSaved li").filter({has:page.getByText("家庭短片.mp4",{exact:true})});
  await card.getByRole("button",{name:"离线播放"}).click();
  await page.waitForFunction(()=>document.querySelector("#mediaNow video")?.readyState>=2);
  await page.locator("#mediaNow video").evaluate(async v=>{
    await v.play();const start=Date.now();await new Promise(r=>setTimeout(r,850));v.pause();
    // Replays of the same short interval force a second page of temporarily inaccessible records.
    sessionStorage.setItem("testHeldSpans","1");
    const row=(await mediaStore.rows("items",owner)).find(m=>m.title==="家庭短片.mp4");
    await activityMeter.recordDownloaded(owner,"video","nas/"+row.collectionId,Array.from({length:70},()=>({start,end:start+500})));
  });
  await page.locator("#mediaNow").getByRole("button",{name:"关闭播放"}).click();
  return {pending:true};
}
