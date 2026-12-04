async page=>{
  await page.context().setOffline(false);
  await page.locator("#mediaSync").click();
  await page.waitForFunction(()=>document.querySelectorAll("#mediaSaved li").length===3 &&
    Array.from(document.querySelectorAll("#mediaSaved li")).every(li=>li.textContent.includes("无法访问原件") && !li.textContent.includes("离线播放")));
  await page.evaluate(async()=>{
    if(!sessionStorage.getItem("testHeldSpans"))return;
    await activityMeter.flush(true);
    const count=await new Promise((resolve,reject)=>{
      const req=indexedDB.open("reader-rs-activity",1);
      req.onsuccess=()=>{
        const db=req.result,count=db.transaction("pending").objectStore("pending").index("owner").count(owner+"/nas-held");
        count.onsuccess=()=>{db.close();resolve(count.result);};count.onerror=()=>reject(count.error);
      };req.onerror=()=>reject(req.error);
    });
    if(count<70)throw Error("Unexpected number of retained household intervals: "+count);
  });
  return {blocked:true};
}
