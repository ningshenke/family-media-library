async page=>{
  const $=s=>page.locator(s);
  const origin=await page.evaluate(()=>location.origin);
  page.setDefaultTimeout(6500);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await (typeof s==="string"?$(s):s).click();await idle();};
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const size=(width,height=785)=>page.setViewportSize({width,height});
  const entries=$("#personalNotes .entry");
  const tab=k=>click('#noteKind [data-kind="'+k+'"]');
  const search=async text=>{await $("#noteTerm").fill(text);await $("#noteTerm").press("Enter");await idle();};
  const login=async name=>{
    await $("#name").fill(name);await $("#password").fill(FIXTURE_PASSWORD);
    await click("#enter");await $("#collection").waitFor();await idle();
  };
  const position=id=>page.evaluate(id=>one("positions",owner,id),id);
  const take=async(id,partial)=>{
    await page.goto(origin+"/offline/?book="+id);
    await $("#pickWhole").waitFor();await idle();
    if(partial){
      await click("#pickByPage");await $("#first").fill("1");await $("#last").fill("1");
    }
    await click("#download");
    const title=partial?"山海夜航":"春日来信";
    await $("#books").getByRole("button",{name:"打开《"+title+"》",exact:true}).waitFor();
    await idle();
  };
  let stage="login and download";
  try{
    await size(390);await login("馆员");
    const books=await page.evaluate(()=>api("/books"));
    const a=books.find(b=>b.title==="山海夜航").id,b=books.find(b=>b.title==="春日来信").id;
    await take(a,true);await take(b,false);
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await page.context().setOffline(true);await page.goto(origin+"/offline/");await idle();
    stage="cold local notebook";
    await click("#localNotes");
    check(await entries.count()===40,"first batch");
    const first=await position(a);
    check(first.page===1 && first.offset===11 && !first.dirty,"partial download overwrote progress");
    for(const [width,height] of [[320,565],[390,844],[740,360],[1240,786],[390,844]]){
      await size(width,height);
      check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
        document.querySelector(".entryQuote").getBoundingClientRect().top<325),"notebook layout "+width);
    }
    await tab("note");await search("灯火🌙");
    check(await entries.count()===1 && await $(".entryThought mark").innerText()==="灯火🌙","Chinese note");
    await search("");await click($(".entryTags button").first());await tab("");
    check(await entries.count()===2,"shared tag");
    await click(entries.filter({hasText:"山海夜航"}).locator(".entryBook"));await tab("bookmark");
    check(await entries.count()===1 && await $(".entry .resultButton").isDisabled() &&
      (await $(".entryLocation").innerText()).includes("此页未下载"),"outside download");
    check(JSON.stringify(first)===JSON.stringify(await position(a)),"search wrote position");
    await tab("note");await click(".entry .resultButton");
    check((await $("#text .focus").allTextContents()).join("").includes("第5行") &&
      (await position(a)).page===0,"go to source");
    await click($("#text [data-reading-note]").first());
    await $("#editor").waitFor();
    await $("#note").fill("离线补记 · 山路上的灯火🌙");
    await click("#noteForm button.primary");
    await click("#back");
    check((await $(".localState").innerText())==="待同步" && (await $(".entryThought").innerText()).includes("离线补记"),
      "local note update or sync badge");
    check(await entries.count()===1 && await page.evaluate(()=>document.activeElement.matches(".entry .resultButton")),
      "restore focused note");
    await click("#noteCriteria button");await tab("bookmark");
    stage="second batch";
    await click("#nextNotes");
    check(await entries.count()===46,"second group");
    const last=entries.filter({has:page.locator(".entryQuote",{hasText:/^春风44，/})});
    await click(last.locator(".resultButton"));
    check((await $("#text .focus").allTextContents()).join("").startsWith("春风44，"),"highlight excerpt");
    await click("#back");
    check(await entries.count()===46 && await last.locator(".resultButton").evaluate(el=>el===document.activeElement &&
      el.getBoundingClientRect().top<innerHeight),"restore last bookmark");
    stage="stale and corrupt pages";
    await search("春风0，");
    const before=await position(b);
    const original=await page.evaluate(async id=>transaction(["books"],"readwrite",async({books})=>{
      const book=await read(books.get([owner,id]));
      const m=book.bookmarkState.rows.find(item=>item.quote.startsWith("春风0，"));
      const idBefore=m.id;
      m.id+=10000;
      await read(books.put(book));
      return idBefore;
    }),b);
    await click(".entry .resultButton");
    check((await $("#message").innerText()).includes("变化") && await $("#localNotebook").isVisible(),"stale jump");
    await page.evaluate(async({b,original})=>transaction(["books","pages"],"readwrite",async s=>{
      const book=await read(s.books.get([owner,b]));
      book.bookmarkState.rows.find(item=>item.quote.startsWith("春风0，")).id=original;
      await read(s.books.put(book));
      const page=await read(s.pages.get([owner,b,book.gen,0]));
      page.text+="坏";await read(s.pages.put(page));
    }),{b,original});
    await click("#refreshNotebook");await click(".entry .resultButton");
    check((await $("#message").innerText()).includes("校验失败"),"damaged page");
    check(JSON.stringify(before)===JSON.stringify(await position(b)),"failed jump wrote position");
    await page.evaluate(async b=>transaction(["books","pages"],"readwrite",async s=>{
      const book=await read(s.books.get([owner,b])),page=await read(s.pages.get([owner,b,book.gen,0]));
      page.text=page.text.slice(0,-1);await read(s.pages.put(page));
    }),b);
    await click("#notesBack");
    stage="reconnect";
    await page.context().setOffline(false);
    await click("#sync");
    check(!(await position(a)).dirty && !(await position(b)).dirty,"not synced");
    await click("#localNotes");await search("山路上的灯火");
    check(await entries.count()===1 && await $(".localState").count()===0 &&
      (await $(".entryThought").innerText()).includes("离线补记"),"acknowledged draft");
    await page.evaluate(()=>lockShelf());
    check(await $("#localNotebook").isHidden() && await entries.count()===0 &&
      await $("#noteTerm").inputValue()==="" && await $("#noteBook option").count()===0,"locked shelf kept content");
    await page.goto(origin+"/offline/");await idle();await click("#signOut");
    await page.goto(origin+"/");await login("家人");await page.goto(origin+"/offline/");await idle();
    await click("#localNotes");
    check(await entries.count()===0 && await $(".emptyNotes").isVisible(),"other owner");
    check(errors.length===0,errors.join(";"));
    return "localNotebookOK";
  }catch(e){throw Error(stage+" / "+errors.join(" ")+": "+e.message);}
  finally{await page.context().setOffline(false);}
}