async page => {
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async id=>{await page.locator("#"+id).click();await idle();};
  const view=async name=>{await page.locator("button[data-view="+name+"]").click();await idle();};
  const folder=async name=>{await page.locator("#directoryChildren").getByRole("button",{name,exact:true}).click();await idle();};
  await page.setViewportSize({width:390,height:844});
  await page.locator("#name").fill("馆员");await page.locator("#password").fill(FIXTURE_PASSWORD);await click("enter");
  await view("library");await click("bookUploadEntry");await click("bookDirectory");
  await folder("甲");await page.locator("#directoryName").fill("随身");await click("directoryAdd");
  if(!(await page.locator("#directoryLocation").textContent()).includes("甲/随身"))throw Error("New subdirectory not selected");
  await click("directoryChoose");
  await page.locator("#files").setInputFiles(FIXTURE_DIRECTORY+"/手机读本.txt");await click("upload");
  await page.waitForFunction(()=>document.querySelector("#uploads").textContent.includes("已入库"));
  await page.locator("#bookActions summary").click();
  await click("refresh");
  const book=page.locator("#books .book").filter({hasText:"手机读本"});
  await book.getByRole("button",{name:"阅读",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#text").textContent.includes("现场上传"));await idle();
  await click("back");await view("videos");
  await click("addFilm");
  await click("videoDirectory");await folder("乙");await click("directoryChoose");
  await page.evaluate(async()=>{
    const canvas=document.createElement("canvas");canvas.width=96;canvas.height=64;
    const ctx=canvas.getContext("2d");
    const stream=canvas.captureStream(10);
    const recorder=new MediaRecorder(stream,{mimeType:"video/webm;codecs=vp8"});
    const chunks=[];recorder.ondataavailable=e=>chunks.push(e.data);
    const done=new Promise(resolve=>{recorder.onstop=resolve;});
    recorder.start();
    for(let i=0;i<18;i++){
      ctx.fillStyle=i%2?"#148b42":"#c16628";ctx.fillRect(0,0,96,64);
      await new Promise(r=>setTimeout(r,100));
    }
    recorder.stop();await done;stream.getTracks().forEach(t=>t.stop());
    const transfer=new DataTransfer();
    transfer.items.add(new File(chunks,"测试短片.webm",{type:"video/webm"}));
    const input=document.querySelector("#videoFiles");input.files=transfer.files;
    input.dispatchEvent(new Event("change",{bubbles:true}));
  });
  await click("beginVideoUpload");
  await page.waitForFunction(()=>document.querySelector("#videoResults").textContent.includes("已入库"));
  const film=page.locator("#videoList .book").filter({hasText:"测试短片"});
  await film.getByRole("button",{name:"打开视频"}).click();
  const video=page.locator("#screen video");
  await video.evaluate(v=>v.play());
  await page.waitForFunction(()=>{const v=document.querySelector("#screen video");return v.videoWidth===96 && v.currentTime>.1;});
  return {played:true};
}
