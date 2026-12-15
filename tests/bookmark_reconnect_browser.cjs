async page=>{
  const id=s=>page.locator("#"+s);
  const check=(ok,reason)=>{if(!ok)throw Error(reason);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async l=>{await idle();await l.click({timeout:5000});await idle();};
  // Simulate a committed write whose response never reached the handset.
  await page.evaluate(()=>{
    window.bookmarkAttempts=0;
    const realFetch=window.fetch.bind(window);
    window.fetch=async(url,init)=>{
      const res=await realFetch(url,init);
      if(init?.method==="POST" && String(url).endsWith("/bookmarks") && res.ok &&
          ++window.bookmarkAttempts===1){
        await res.json();
        throw new TypeError("dropped acknowledgement");
      }
      return res;
    };
  });
  await page.context().setOffline(false);
  await page.waitForFunction(()=>window.bookmarkAttempts===1 && !syncing,null,{timeout:10000});
  check(await page.evaluate(async()=>localBookmarks.pending((await list("books",owner))[0])
    .some(m=>m.sending)),"unconfirmed addition lost");
  await click(id("sync"));
  await id("message").filter({hasText:"已与服务器同步"}).waitFor({timeout:10000});
  check(await page.evaluate(()=>window.bookmarkAttempts===1),"replayed an already committed addition");
  await click(id("books").getByRole("button",{name:"离线阅读",exact:true}));
  await click(id("toggleTools"));await click(id("bookMarks").locator("summary"));
  const rows=id("marks").locator(".bookmarkRow");
  await rows.first().waitFor({timeout:3500});
  check(await rows.count()===2 && await rows.filter({hasText:"第12行"}).count()===1 &&
    await rows.filter({hasText:"第14行"}).count()===1 &&
    !/待同步|等待服务器/.test(await id("marks").innerText()),"remote changes not reconciled");
  return "recoveredMarksOK";
}