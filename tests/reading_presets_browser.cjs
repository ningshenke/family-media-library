async page=>{
  const phase=FIXTURE_PHASE;
  const $=s=>page.locator(s);
  const wait=(fn,arg)=>page.waitForFunction(fn,arg,{timeout:7000});
  const idle=()=>wait(()=>!document.body.hasAttribute("aria-busy"));
  const check=(ok,why)=>{if(!ok)throw Error(phase+" "+why);};
  async function click(s){
    await idle();
    await (typeof s==="string"?$(s):s).click({timeout:5000});
    await idle();
  }
  async function login(name){
    await $("#name").fill(name);
    await $("#password").fill(FIXTURE_PASSWORD);
    await click("#enter");
    await click($("#books .volumeName:visible, #lastReading .primary:visible").first());
    await $("#text").waitFor({timeout:5000});
    await click("#openTypeset");
    await wait(()=>readingPresets.snapshot().ready);
  }
  const received=size=>wait(n=>{
    const night=readingPresets.snapshot().items.night;
    return night?.layout.size===n && !night.pending;
  },size);
  async function verify(size,paper="night"){
    await wait(([n,p])=>getComputedStyle(document.querySelector("#text")).fontSize===n+"px" &&
      document.documentElement.dataset.readingTheme===p,[size,paper]);
  }
  async function save(size,offline=false){
    await click("#storeType");
    check(await $("#confirmType").isDisabled(),"missing confirmation");
    await click("[data-target-preset=night]");
    check((await $("#confirmType").textContent()).includes("夜读"),"unexpected slot");
    check(await $("#readingSheet").evaluate(e=>e.scrollWidth<=e.clientWidth),"confirmation width");
    await click("#confirmType");
    if(offline){
      await wait(n=>{
        const s=readingPresets.snapshot(),item=s.items.night;
        return s.offline && item?.pending && item.layout.size===n;
      },size);
      check((await $(".presetStatus").innerText()).includes("本机"),"missing local-only message");
    }else await received(size);
  }
  async function disconnected(){
    await page.context().setOffline(true);
    await page.reload();
    await click($("#books").getByRole("button",{name:"离线阅读",exact:true}).first());
    await click("#openTypeset");
    await wait(()=>readingPresets.snapshot().offline);
  }
  if(phase==="save"){
    await page.setViewportSize({width:320,height:568});
    await login("馆员");
    await click("#closeTypeset");
    await click("#moreReading");
    await click("#nextScreen");
    const anchor=()=>page.evaluate(async()=>{
      const {revision,page,offset}=await api("/books/"+reading.book.id);
      return JSON.stringify([revision,page,offset]);
    });
    const before=await anchor();
    await click("#openTypeset");
    await click("[data-preset=night]");
    await verify(20);
    await click("#fontMore");
    await click("#moreType");
    await click('[data-indent="2"]');
    await save(21);
    await click("[data-preset=long]");
    await verify(21,"warm");
    await click("[data-preset=night]");
    await verify(21);
    await click("#closeTypeset");
    check(await anchor()===before,"reflow wrote new progress");
    await click("#toggleTools");await click("#downloadBook");await click("#download");
    await $("#books").getByRole("button",{name:"离线阅读",exact:true}).waitFor({timeout:9000});
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  }else if(phase==="receive"){
    await page.setViewportSize({width:800,height:680});
    await login("馆员");
    await received(21);
    await verify(21,"paper");
    await click("[data-preset=night]");
    await verify(21);
    check(await $("#text").evaluate(e=>e.dataset.face==="sans" &&
      e.style.getPropertyValue("--book-indent")==="2em"),"style mismatch");
  }else if(phase==="edit" || phase==="editAgain"){
    const again=phase==="editAgain";
    if(again){
      await click("#closeTypeset");await click("#openTypeset");
      await received(22);
      await verify(20);
      await click("[data-preset=night]");
    }
    await click(again?"#fontMore":"#fontLess");
    await save(again?23:20);
  }else if(phase==="offline" || phase==="again"){
    const again=phase==="again";
    await disconnected();
    await verify(again?22:21);
    await click(again?"#fontLess":"#fontMore");
    await save(again?21:22,true);
    await disconnected();
    await verify(again?21:22);
    check(await page.evaluate(()=>readingPresets.snapshot().items.night.pending),"lost offline edit");
  }else if(phase==="chooseLocal" || phase==="chooseServer"){
    const local=phase==="chooseLocal";
    await page.context().setOffline(false);
    await page.evaluate(()=>readingPresets.sync());
    await wait(()=>readingPresets.snapshot().items.night?.other);
    await click(".presetStatus button");
    for(const [id,n] of [["#useLocalType",local?22:21],["#useRemoteType",local?20:23]]){
      check((await $(id).innerText()).includes(n+" 号"),"wrong comparison");
    }
    await click(local?"#useLocalType":"#useRemoteType");
    await received(local?22:23);
    await verify(local?22:23);
  }else if(phase==="switch"){
    await page.reload();await click("#profileMenu summary");await click("#memberSecurity");await click("#logout");
    await login("读者");
    await wait(()=>readingPresets.snapshot().items.day?.layout.size===24);
    check(await page.evaluate(()=>!readingPresets.snapshot().items.night),"previous member");
    await verify(21,"paper");
    await click("[data-preset=day]");await verify(24,"green");
  }else throw Error("unknown phase");
  return "presetOK";
}
