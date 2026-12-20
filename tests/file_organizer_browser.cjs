async page=>{
  page.setDefaultTimeout(6000);
  const $=s=>page.locator(s);
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy") &&
    !document.querySelector("#organizer[aria-busy]"));
  async function click(b){
    await idle();await b.click();await idle();
    const msg=await $("#orgMessage").innerText();
    if(msg)throw Error(msg);
  }
  const press=s=>click($(s));
  const choose=name=>click($("#organizer").getByRole("button",{name,exact:true}));
  const tab=name=>press('[data-space="'+name+'"]');
  const mode=name=>press('[data-layout="'+name+'"]');
  const entry=async()=>{
    await idle();
    // On a viewport change the media query can hide the mobile shortcut
    // one frame before the navigation handler moves the file button.
    await $("#openOrganizer:visible, #moreViews:visible").first().waitFor();
    if(await $("#moreViews").isVisible())await press("#moreViews");
    await press("#openOrganizer");
    await $(".orgCard").first().waitFor();
  };
  const select=async title=>click($("#organizer").getByRole("checkbox",{name:"选择 "+title,exact:true}));
  const save=async title=>{
    await $("#orgFields input").fill(title);
    await press("#orgSave");
    await $("#orgEdit").waitFor({state:"hidden"});
  };
  const fit=async()=>{
    const wide=await page.evaluate(()=>["organizer","orgScroll","orgTools","orgGroup","orgBatch"].filter(id=>{
      const node=document.getElementById(id);
      return node.scrollWidth>node.clientWidth+2;
    }));
    check(!wide.length,"overflow "+wide.join());
  };
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await $("#enter").click();
  await $("#watchShelfCards .mediaResume").first().waitFor();
  const bookRequests=()=>page.evaluate(()=>performance.getEntriesByType("resource")
    .filter(r=>new URL(r.name).pathname==="/api/v1/books").length);
  await page.evaluate(()=>performance.setResourceTimingBufferSize(2000));
  const initial=await bookRequests();
  check(initial>0,"no catalog baseline");
  await entry();
  await fit();
  for(const type of ["comics","books","videos","music","audiobooks"]){
    await $("#orgKind").selectOption(type);await idle();
    check(await $(".orgCard").count()>0 && !await $('.orgCard:not([data-kind="'+type+'"])').count(),type+" filter");
    if(type==="videos")await $(".orgArt img").first().waitFor();
  }
  await $("#orgKind").selectOption("");
  await mode("list");
  await select("青鸟");await select("山河纪行");
  await choose("加标签");await save("一起看");
  check(await $(".orgLabels").count()===2,"mixed selection");
  await tab("tag");
  await press(".orgFolder");await press("#orgSelect");
  await choose("加入文件夹");await save("周末");
  await press("#orgSelect");await choose("加入文件夹");
  await $("#orgFields select").selectOption("");
  await save("假日");
  await mode("details");
  await press("#orgClose");
  check(await bookRequests()===initial,"ordinary edits fetched the full book list again");
  await entry();
  await tab("tag");await press(".orgFolder");
  await fit();
  check(await $(".org-details .orgCard").count()===2,"details");
  await choose("隐藏标签");
  check(!await $(".orgCard").count(),"hidden tag contents");
  await tab("hidden");
  check(await $(".orgCard").count()===2,"restore list");
  await press("#orgClose");
  await page.waitForFunction(()=>!library.some(b=>b.title==="青鸟"));
  await idle();
  check(!await $("#watchShelfCards [data-kind=videos]").count(),"hidden film left on homepage");
  await page.reload();await $("#lastReading").waitFor();await idle();
  await page.setViewportSize({width:1336,height:860});
  await entry();
  check(await $('.org-details').count()===1,"saved view");
  await tab("hidden");await choose("恢复标签 · 一起看");
  check(!await $(".orgCard").count(),"tag restored");
  await tab("folder");await click($(".orgFolder").filter({hasText:"周末"}));
  await select("青鸟");await choose("移出文件夹");
  check(await $(".orgCard").count()===1,"remove from folder");
  await tab("folder");await click($(".orgFolder").filter({hasText:"假日"}));
  check(await $(".orgCard").count()===2,"unrelated folder changed");
  await mode("grid");await fit();
  await choose("打开 山河纪行");
  await $("#backVideo").waitFor();
  check((await $("#backVideo").innerText()).includes("返回我的文件"),"film destination");
  await press("#backVideo");
  await $(".orgBack").waitFor();
  check((await $(".orgBack").innerText())==="假日","film folder not restored");
  const beforeRead=await bookRequests();
  await $("#orgQuery").fill("青鸟");await idle();
  await choose("打开 青鸟");
  await $("#back").waitFor();
  check(await bookRequests()===beforeRead,"opening a cached title fetched the catalog");
  check((await $("#back").innerText()).includes("返回我的文件"),"book destination");
  await press("#back");
  await $(".orgBack").waitFor();
  check((await $(".orgBack").innerText())==="假日" && await $("#orgQuery").inputValue()==="青鸟" &&
    await $(".orgCard").count()===1,"book folder and search not restored");
  await tab("all");
  await $("#orgKind").selectOption("music");await idle();
  await click($(".orgOpen").first());
  await $("#audioPlayer[open]").waitFor();
  await press("#audioClose");
  check(await $("#organizer").isVisible() && await $("#orgKind").inputValue()==="music","audio origin");
  await tab("all");
  await select("青鸟");await choose("隐藏");
  await tab("all");await $("#orgQuery").fill("青鸟");await idle();
  check(!await $(".orgCard").count(),"hidden from search");
  await tab("hidden");await choose("取消单独隐藏");
  await tab("all");await $("#orgQuery").fill("一起看");await idle();
  check(await $(".orgCard").count()===2,"lookup by tag");
  await choose("打开 青鸟");
  await page.waitForFunction(()=>reading?.book?.title==="青鸟");
  check(!errors.length,errors.join(", "));
  return {organizerSaved:true};
}