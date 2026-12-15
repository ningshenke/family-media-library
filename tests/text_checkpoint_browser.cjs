async page=>{
  const $=selector=>page.locator(selector);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const phone={width:390,height:844};
  await page.setViewportSize(phone);
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await $("#enter").click();
  async function read(){
    await $("#books .volumeName:visible, #lastReading .primary:visible").first().click();
    await $("#text").waitFor();await idle();
  }
  await read();
  const id=await page.evaluate(()=>reading.book.id);
  const saved=()=>page.evaluate(id=>api("/books/"+id),id);
  // Measure source code points independently of the reader's line lookup.
  const top=()=>page.evaluate(()=>{
    const walker=document.createTreeWalker(document.getElementById("text"),NodeFilter.SHOW_TEXT);
    const range=document.createRange();
    let index=0;
    while(walker.nextNode()){
      let i=0;
      for(const c of walker.currentNode.data){
        range.setStart(walker.currentNode,i);i+=c.length;range.setEnd(walker.currentNode,i);
        if(range.getBoundingClientRect().bottom>2)return index;
        index++;
      }
    }
    throw Error("no visible line");
  });
  async function wheel(distance){
    const initial=await page.evaluate(()=>scrollY);
    await page.mouse.move(180,360);await page.mouse.wheel(0,distance);
    await page.waitForFunction(y=>Math.abs(scrollY-y)>75,initial,{timeout:3000});
    return top();
  }
  async function restored(offset){
    await $("#text .resumePoint").first().waitFor({timeout:3000});
    const marker=await page.evaluate(()=>{
      const mark=document.querySelector("#text .resumePoint"), span=document.createRange();
      span.selectNodeContents(document.getElementById("text"));span.setEndBefore(mark);
      return {top:mark.getBoundingClientRect().top,offset:Array.from(span.toString()).length};
    });
    check(marker.offset===offset && marker.top>=0 && marker.top<26,"resume marker "+JSON.stringify(marker));
  }
  const start=await saved();
  const quick=await wheel(629);
  // Android Back goes straight to this handler without pausing over the menu.
  await $("#back").evaluate(b=>b.click());await $("#collection").waitFor();await idle();
  const fast=await saved();
  check(quick>100 && fast.offset===quick && fast.revision===start.revision+1,"Back lost the last scroll");
  await page.setViewportSize({width:1270,height:1080});
  await read();await restored(quick);
  await page.setViewportSize(phone);await page.waitForTimeout(310);await restored(quick);
  check((await saved()).revision===fast.revision,"layout wrote progress");

  const reloadAt=await wheel(242);
  await page.reload();await $("#collection").waitFor();await idle();
  const reload=await saved();
  check(reload.offset===reloadAt && reload.revision===fast.revision+1,"refresh lost the last scroll");
  await read();await restored(reloadAt);
  // Keep moving beyond one checkpoint interval without a 220ms idle gap.
  const record=await page.evaluate(async()=>{
    const read=()=>api("/books/"+reading.book.id);
    const move=()=>{dispatchEvent(new WheelEvent("wheel",{deltaY:-6}));scrollBy(0,-6);};
    const timer=setInterval(move,70);
    try{
      await new Promise(resolve=>setTimeout(resolve,4970));
      const mid=await read();
      return [mid.offset,mid.revision,document.body.hasAttribute("aria-busy")];
    }finally{clearInterval(timer);}
  });
  const stop=await top();
  await page.waitForTimeout(500);
  const end=await saved();
  check(record[0]<reloadAt && record[0]>stop && record[1]===reload.revision+1 && !record[2],
    "continuous scroll checkpoint "+JSON.stringify(record));
  check(end.offset===stop && end.revision===record[1]+1,"final scroll not coalesced");

  // Hold the first acknowledgement while moving again, then leave in
  // the same task as the last movement, before the next animation frame.
  let release;
  const hold=new Promise(resolve=>{release=resolve;});
  await page.route("**/books/*/progress",async route=>{await hold;await route.continue();},{times:1});
  const pending=page.waitForRequest(r=>r.url().endsWith("/progress") && r.method()==="PUT",{timeout:3500});
  await wheel(274);await pending;
  await page.evaluate(()=>{
    dispatchEvent(new WheelEvent("wheel",{deltaY:-140}));
    scrollBy(0,-140);document.getElementById("back").click();
  });
  const last=await top();release();
  await $("#collection").waitFor({timeout:4000});await idle();
  const after=await saved();
  check(after.offset===last && after.revision===end.revision+2,"slow save swallowed Back or latest movement");

  await read();await restored(last);
  for(const selector of ["#toggleTools","#downloadBook","#download"]){await $(selector).click();await idle();}
  const offline=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await offline.waitFor();
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  let local;
  try{
    await page.reload();await offline.click();await idle();await restored(last);
    local=await wheel(224);
    await $("#back").evaluate(b=>b.click());await offline.waitFor();await idle();
    check(await page.evaluate(async at=>{
      const [p]=await list("positions",owner);return p.dirty && p.offset===at;
    },local),"offline Back");
    await page.reload();await offline.click();await idle();await restored(local);
  }finally{await page.context().setOffline(false);}
  await page.evaluate(async at=>{
    await synchronize("silent");
    const b=await call(route(current.id));
    if(b.offset!==at)throw Error("offline sync");
    await call(route(current.id)+"/progress","PUT",{page:0,offset:36,revision:b.revision});
    await synchronize("silent");
  },local);
  await wheel(-275);
  await $("#readingNotice").filter({hasText:"另一端已更新阅读位置"}).waitFor({timeout:3500});
  check(await page.evaluate(async()=>{
    const p=await one("positions",owner,current.id);
    return !p.dirty && p.offset===36 && (await call(route(current.id))).offset===36;
  }),"stale download overwrote the newer position");
  return {quick,reloadAt,mid:record[0],stop,last,local,protectedResume:true};
}
