async page=>{
  const base=new URL(page.url()).origin;
  const id=s=>page.locator("#"+s);
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async target=>{await idle();await target.click({timeout:6500});await idle();};
  const press=s=>click(id(s));
  const entries=id("personalNotes").locator('[data-kind="review"]');
  const tab=async()=>{await press("localNotes");await click(id("noteKind").locator('[data-kind="review"]'));};
  const edit=async title=>{
    await id("reviewBook").selectOption({label:title},{timeout:6000});
    await press("writeReview");await id("copyReview").waitFor({timeout:4000});
    check((await id("copyReviewTitle").innerText()).includes(title),"wrong book");
  };
  const write=async body=>{
    await id("copyReviewBody").fill(body);await press("copyReviewSave");
    await id("copyReview").waitFor({state:"hidden",timeout:4500});
    await entries.filter({hasText:body}).waitFor({timeout:4500});
  };
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  let step="download";
  try{
    if(!page.url().includes("/offline/")){
      await page.setViewportSize({width:390,height:844});
      await id("name").fill("sample");await id("password").fill(FIXTURE_PASSWORD);
      await press("enter");await id("collection").waitFor();
      await page.goto(base+"/offline/");await idle();
      await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
      for(const title of ["秋日","冬雪","夜渡"]){
        await press("catalog");await id("catalogBook").selectOption({label:title});
        await press("download");
        await id("books").getByRole("button",{name:"打开《"+title+"》",exact:true}).waitFor({timeout:9000});
      }
      step="offline";
      await page.context().setOffline(true);await page.reload();await idle();
      await tab();check(await entries.count()===1,"imported review");
      await click(entries.locator(".resultButton"));
      check(await id("copyReviewBody").inputValue()==="秋日原评","original text");
      await write("秋日手机改写");
      for(const [title,body] of [["冬雪","冬雪新评🌙"],["夜渡","本机夜评"]]){
        await edit(title);await write(body);
      }
      await press("notesBack");await press("manageSpace");
      const checks=id("spaceList").locator('label input[type="checkbox"]');
      check(await checks.count()===3 && await id("spaceList").locator("label input:disabled").count()===3,"space protection");
      await page.keyboard.press("Escape");await page.reload();await idle();
      await tab();
      check(await entries.count()===3 && await id("personalNotes").locator(".localState").count()===3,"cold start lost review");
      await id("noteTerm").fill("新评🌙");await id("noteTerm").press("Enter");await idle();
      check(await entries.count()===1 && (await entries.innerText()).includes("冬雪新评🌙"),"local search");
      await press("notesBack");
      check(await page.evaluate(async()=>!(await eraseBook((await list("books",owner))[0]))),"removed a pending copy");
      check(!errors.length,errors.join(", "));
      return {offlineSaved:true};
    }

    step="resume";
    let lost=false,attempts=0;
    await page.route("**/api/v1/books/*/review",async route=>{
      if(route.request().method()==="PUT" && route.request().postDataJSON().body==="冬雪新评🌙"){
        attempts++;
        if(!lost){
          const ok=(await route.fetch()).ok();
          lost=ok;
          return route.abort();
        }
      }
      return route.continue();
    });
    await page.context().setOffline(false);await press("sync");
    await page.waitForFunction(()=>!syncing,null,{timeout:7000});
    await press("sync");
    check(lost && attempts===1,"duplicate or missing write after lost response");
    await tab();
    check(await id("personalNotes").locator(".localState").count()===2,"two conflicts expected");
    await page.evaluate(()=>{window.confirm=s=>s.includes("服务器") || s.includes("本机");});
    step="merge";
    await click(entries.filter({hasText:"秋日"}).locator(".resultButton"));
    check(await id("copyOtherText").innerText()==="电脑端新评" &&
      await id("copyReviewBody").inputValue()==="秋日手机改写","missing conflict text");
    for(const [width,height] of [[320,568],[844,390],[1250,800]]){
      await page.setViewportSize({width,height});
      check(await page.evaluate(()=>{
        const editor=document.getElementById("copyReview");
        return document.documentElement.scrollWidth<=innerWidth && editor.scrollWidth<=editor.clientWidth;
      }),"overflow "+width);
    }
    await write("合并后的秋日书评");
    step="use server";
    await edit("夜渡");await press("copyAdopt");
    await entries.filter({hasText:"另一端夜评"}).waitFor({timeout:5000});
    await press("notesBack");await press("sync");
    await page.reload();await idle();await tab();
    check(await entries.count()===3 && !await id("personalNotes").locator(".localState").count(),"pending records");
    step="newer edit during an older write";
    await press("notesBack");
    await press("catalog");await id("catalogBook").selectOption({label:"山间"});
    await press("download");
    await id("books").getByRole("button",{name:"打开《山间》",exact:true}).waitFor({timeout:9000});
    await tab();
    let received,release;
    const arrived=new Promise(resolve=>{received=resolve;});
    const held=new Promise(resolve=>{release=resolve;});
    await page.route("**/api/v1/books/*/review",async route=>{
      if(route.request().method()!=="PUT" || route.request().postDataJSON().body!=="山间初稿")
        return route.fallback();
      const response=await route.fetch();
      received(response.ok());
      await held;
      return route.fulfill({response});
    });
    await edit("山间");await write("山间初稿");
    try{
      await page.evaluate(()=>{reconnect.request(true);});
      check(await Promise.race([arrived,new Promise(r=>setTimeout(()=>r(false),10000))]),"no first write");
      await edit("山间");await write("山间定稿");
    }finally{release();}
    await page.waitForFunction(()=>!syncing,null,{timeout:12000});
    await press("notesBack");await press("sync");await tab();
    check(await entries.filter({hasText:"山间定稿"}).count()===1 &&
      !await id("personalNotes").locator(".localState").count(),"late response erased newer edit");
    step="clear review";
    await press("notesBack");await press("catalog");
    await id("catalogBook").selectOption({label:"旧城"});
    await press("download");
    await id("books").getByRole("button",{name:"打开《旧城》",exact:true}).waitFor({timeout:9000});
    await tab();await edit("旧城");
    check(await id("copyReviewBody").inputValue()==="旧城原评","missing initial text");
    await id("copyReviewBody").fill("");
    await page.evaluate(()=>{window.confirm=()=>false;});
    await press("copyReviewSave");
    check(await id("copyReview").isVisible(),"cleared without confirmation");
    await page.evaluate(()=>{window.confirm=msg=>msg.startsWith("移除这篇书评");});
    await press("copyReviewSave");
    await entries.filter({hasText:"已清空书评"}).waitFor({timeout:4500});
    await press("notesBack");await press("sync");await tab();
    check(!await entries.filter({hasText:"旧城"}).count(),"cleared review came back");
    await press("notesBack");await press("signOut");
    check(!await entries.count() && !(await id("copyReviewBody").inputValue()) &&
      !await id("reviewBook").locator("option").count(),"retained personal text");
    check(!errors.length,errors.join(", "));
    return {offlineResolved:true};
  }catch(e){
    const info=await page.evaluate(()=>["message","copyReviewError","noteCount"].map(k=>
      document.getElementById(k)?.textContent.slice(0,115)).join(" ")).catch(()=>"");
    throw Error(step+" "+info+" "+errors.join(", ").slice(0,110)+" "+e.message.slice(0,340));
  }
}
