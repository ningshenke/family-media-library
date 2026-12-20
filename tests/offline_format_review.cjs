async page=>{
  const $=id=>page.locator("#"+id),base=new URL(page.url()).origin;
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async el=>{await idle();await el.click();await idle();};
  const check=(x,m)=>{if(!x)throw Error(m);};
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(12000);
  await page.setViewportSize({width:390,height:844});
  await $("name").fill("sample");await $("password").fill(FIXTURE_PASSWORD);await click($("enter"));
  await $("collection").waitFor();await page.goto(base+"/offline/");await idle();
  const files=await page.evaluate(async()=>(await call("/books")).map(m=>[m.title,m.id,m.format]));
  check(files.length===2 && new Set(files.map(f=>f[2])).size===2,"fixture "+JSON.stringify(files));
  for(const [title,id,format] of files){
    const pdf=format==="pdf";
    const asset=pdf?"**/books/"+id+"/content":"**/api/v1/edition/**";
    const seen=[];
    const hide=hidden=>page.evaluate(async({id,hidden})=>{
      const path="/me/organizer",d=await call(path);
      await call(path,"PUT",{owner,revision:d.revision,change:{op:"hide",files:[{kind:"books",id}],hidden}});
    },{id,hidden});
    const state=()=>page.evaluate(async id=>{
      const j=await one("jobs",owner,id),b=await one("books",owner,id);
      return {gen:j?.gen,at:j?.assetCursor,total:j?.assetCount,failed:j?.failed,book:b?.gen};
    },id);
    await page.route(asset,async r=>{
      const req=r.request();
      if(req.method()!=="GET")return r.continue();
      seen.push(pdf?req.headers().range:new URL(req.url()).pathname.split("/").slice(5).join("/"));
      if(seen.length===1){
        const response=await r.fetch();await hide(true);
        // Return the first asset after the next scheduled five-second check.
        await page.waitForTimeout(5100);await r.fulfill({response});
      }else await r.continue();
    });
    await click($("catalog"));await $("catalogBook").selectOption({label:title});await idle();
    const toggle=$(pdf?"withPdf":"withLayout");
    if(!await toggle.isChecked())await toggle.check();
    await click($("download"));
    await page.waitForFunction(()=>!transfers.size && !busy && document.querySelector("#message").textContent.includes("隐藏"),null,{timeout:25000});
    const held=await state();
    check(held.at===1 && held.total>1 && !held.book && !held.failed && seen.length===1,format+" held "+JSON.stringify(held));
    await hide(false);await click($("sync"));
    if(await $("taskSwitch").getAttribute("aria-expanded")==="false")await click($("taskSwitch"));
    await click($("downloads").getByRole("button",{name:"继续下载",exact:true}));
    await page.waitForFunction(()=>!transfers.size && !busy && document.querySelector("#message").textContent.includes("已下载《"),null,{timeout:25000});
    const ready=await state();
    check(ready.book===held.gen && seen.length===held.total && new Set(seen).size===held.total,format+" repeated "+JSON.stringify({held,ready,seen}));
    await page.unroute(asset);
  }
  check(!errors.length,errors.join(";"));
  return {formatsOK:true};
}