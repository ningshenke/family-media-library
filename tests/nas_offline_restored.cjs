async page=>{
  await page.locator("#mediaSync").click();
  await page.waitForFunction(()=>Array.from(document.querySelectorAll("#mediaSaved button")).filter(b=>b.textContent==="离线播放").length===3);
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
    if(count!==0)throw Error("Unexpected number of retained household intervals: "+count);
  });
  return {restored:true};
}
