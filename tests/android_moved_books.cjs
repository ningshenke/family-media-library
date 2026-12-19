const {run}=require("./webview_session.cjs");
const action=process.argv[6],kind=process.argv[7];
const prepare=["partial","complete"].includes(action);
run(async({evaluate,until,credentials})=>{
  const q=JSON.stringify, click=id=>evaluate("document.getElementById("+q(id)+").click()");
  if(prepare)await evaluate('document.querySelector(\'a[href="/offline/"]\').click()');
  await until('typeof owner!=="undefined" && owner && !document.body.hasAttribute("aria-busy")',"offline account");
  if(prepare){
    for(const [format,id] of Object.entries(credentials.ids)){
      await click("catalog");
      await until('document.querySelector("#catalogBook")?.options.length===4 && !document.body.hasAttribute("aria-busy")',"catalog");
      await evaluate('{const s=document.querySelector("#catalogBook");s.value='+q(id)+';s.dispatchEvent(new Event("change"));}');
      await until('document.querySelector("#catalogBook").value==='+q(id)+' && !document.querySelector("#download").disabled && !document.body.hasAttribute("aria-busy")',"selected book");
      if(format==="txt"){
        await click("pickByPage");
        await evaluate('document.querySelector("#first").value=3;document.querySelector("#last").value=82;document.querySelector("#last").dispatchEvent(new Event("input"));');
      }
      if(format==="epub")await click("withLayout");
      await click("download");
      if(action==="complete"){
        await until('(async()=>!!await one("books",owner,'+q(id)+') && !transfers.has('+q(id)+'))()', "completed "+format);
        continue;
      }
      await until('(async()=>{const j=await one("jobs",owner,'+q(id)+');return j && !transfers.has(j.id) && '+(format==="txt"?'j.cursor===64':'j.assetCursor===1')+';})()',"interrupted "+format);
    }
    return;
  }
  const id=credentials.ids[kind];
  if(action==="kept"){
    await until('(async()=>{const stored=await list("books",owner);const book=stored.find(b=>b.id==='+q(id)+');'+
      'return stored.length===4 && book?.plan.first===2 && book.plan.count===80 && (await one("pages",owner,book.id,book.gen,2))?.text.startsWith("湖面");})()', "original copies and unchanged text");
    return;
  }
  if(["paused","damaged","resume"].includes(action)){
    await until('(async()=>{const j=await one("jobs",owner,'+q(id)+');return j && !transfers.has(j.id) && '+(kind==="txt"?'j.cursor===64':'j.assetCursor===1')+';})()',"interrupted at new address");
    if(action==="damaged"){
      await evaluate('(async()=>{const j=await one("jobs",owner,'+q(id)+');await transaction(["assets"],"readwrite",async({assets})=>{const row=await read(assets.get([owner,j.id,j.gen,0]));row.blob=new Blob(["damaged image"],{type:row.blob.type});await read(assets.put(row));});})()');
    }
    if(action==="resume")await evaluate('[...document.querySelectorAll("#downloads button")].find(b=>b.textContent==="继续下载").click()');
    return;
  }
  if(action==="done"){
    await until('(async()=>!!await one("books",owner,'+q(id)+'))()',"published "+kind);
    return;
  }
  await evaluate('(async()=>await openBook(await one("books",owner,'+q(id)+')))()');
  if(kind==="txt")await until('document.querySelector("#text").textContent.includes("再次校正")',"updated page in original range");
  if(kind==="cbz")await until('[...document.images].some(i=>i.currentSrc.startsWith("blob:") && i.naturalWidth>0)',"offline comic decoded");
  if(kind==="epub"){
    await click("openEdition");
    await until('!!editionView && document.querySelector("#editionDialog")?.open',"offline publication layout");
  }
  if(kind==="pdf"){
    await evaluate('if(pdfMode(offlinePdf)!=="original"){let s=document.querySelector("#pdfMode");s.value="original";s.dispatchEvent(new Event("change"));}');
    await until('[...document.querySelectorAll("canvas")].some(c=>c.getBoundingClientRect().width>0 && c.width>1)',"offline PDF page rendered");
  }
},{openVideos:false,login:prepare,path:prepare?"/":"/offline/"}).catch(e=>{console.error(e.message);process.exitCode=1});
