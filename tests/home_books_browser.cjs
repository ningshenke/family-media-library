async page=>{
  const errors=[], requests=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{
    const url=new URL(r.url());
    if(url.pathname==="/api/v1/books")requests.push(url.searchParams.get("view") ||
      (url.searchParams.has("only")?"one":"full"));
  });
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const $=s=>page.locator(s);
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  async function press(s){await idle();await $(s).click();await idle();}
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(()=>performance.setResourceTimingBufferSize(5000));
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
  await $("#moreViews").waitFor();
  check(await page.evaluate(()=>library.length===12 && library.every(b=>!b.onShelf)),"newest standalone books");
  check(await $(".arrivalName").count()>0,"no arrivals on empty shelf");
  await press("#moreViews");await press("#openOrganizer");
  await $("#orgQuery").fill("000061");
  await $("#organizer").getByRole("button",{name:"打开 合成藏书 000061",exact:true}).click();
  await $("#reader").waitFor();
  check((await $("#text").innerText()).includes("林间来信"),"older book did not open");
  await press("#back");await $("#organizer[open] .orgCard").first().waitFor();
  check(await $("#orgQuery").inputValue()==="000061","organizer lost query");
  await press("#orgClose");
  check(await page.evaluate(()=>library.length===13 && library.some(b=>b.page===0 &&
    b.title.endsWith("000061") && b.id===document.querySelector("#lastReading").dataset.book)),
    "recently read book missing on return");
  check(requests.join(",")==="home,one,home","unexpected requests "+requests.join(","));
  await page.setViewportSize({width:1260,height:850});
  await press('#navigation [data-view="library"]');
  await $("#books").waitFor();
  check(await page.evaluate(()=>library.length>=105 && library.some(b=>b.title.endsWith("000001"))),
    "the home subset leaked into the full library");
  check(requests.at(-1)==="full","full library request missing");
  const transfers=await page.evaluate(()=>performance.getEntriesByType("resource")
    .filter(r=>new URL(r.name).pathname==="/api/v1/books")
    .map(r=>[r.encodedBodySize,r.decodedBodySize]));
  check(transfers.length===4 && transfers.every(([n,d],i)=>n>0 && (i===1?n===d:n<d)),
    "browser did not receive expected catalog encodings "+JSON.stringify(transfers));
  check(!errors.length,errors.join(", "));
  return {homeBooksOK:true};
}
