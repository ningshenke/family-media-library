const {run}=require("./webview_session.cjs");
const mode=process.argv[6];
run(async({evaluate,until,credentials})=>{
  if(mode==="open"){
    await evaluate('document.querySelector(\'a[href="/offline/?media=1"]\').click()');
    return;
  }
  await until('typeof owner!=="undefined" && owner && !document.body.hasAttribute("aria-busy")',"offline owner");
  if(await evaluate('document.querySelector("#media").hidden'))await evaluate('document.querySelector("#mediaOpen").click()');
  if(mode==="partial"){
    await evaluate('document.querySelector("#mediaKind").value="nas";document.querySelector("#mediaQuery").value="家庭短片.mp4";document.querySelector("#mediaSearch").requestSubmit()');
    await until('document.querySelector("#mediaMatches button")?.textContent==="选择下载字幕"',"subtitle choice");
    await evaluate('document.querySelector("#mediaMatches button").click()');
    await until('document.querySelector("#mediaMatches select")?.options.length===3',"both subtitle tracks");
    await evaluate('{const s=document.querySelector("#mediaMatches select");s.value=[...s.options].find(o=>o.text==="家庭短片.中文.ass · 原排版").value;s.dispatchEvent(new Event("change"));document.querySelector("#mediaMatches input").click();document.querySelector("#mediaDownload").click()}');
    await until('document.querySelector("#mediaStatus").textContent.includes("未完成")',"partial download");
    const m=await evaluate('(async()=>{const [m]=await mediaStore.rows("items",owner);return {bytes:m.bytes,track:m.pictureLabel}})()');
    if(m.bytes!==2097152 || m.track!=="家庭短片.中文.ass · 原排版")throw Error("First chunk or remembered track differs");
    return;
  }
  const digest=await evaluate('(async()=>{const [m]=await mediaStore.rows("items",owner);if(m.pictureLabel!=="家庭短片.中文.ass · 原排版")return "";const d=await mediaStore.playback(owner,m.key);return sha256(await d.blob.arrayBuffer());})()');
  if(digest!==credentials.digest)throw Error("Offline rendition bytes differ");
  await evaluate('[...document.querySelectorAll("#mediaSaved button")].find(b=>b.textContent==="离线播放").click()');
  await until('document.querySelector("#mediaNow video")?.videoWidth===640',"decoded offline MP4");
  await evaluate('{const v=document.querySelector("#mediaNow video");v.pause();v.currentTime=1.1}');
  await until('(()=>{const v=document.querySelector("#mediaNow video");if(!v.currentSrc.startsWith("blob:")||v.seeking||v.readyState<2||Math.abs(v.currentTime-1.1)>.1)return false;const c=document.createElement("canvas");c.width=160;c.height=96;const x=c.getContext("2d");x.drawImage(v,0,0,160,96);return x.getImageData(18,16,1,1).data[2]>150})()',"chosen blue subtitle layer");
},{login:mode==="open",openVideos:false,path:mode==="open"?"/":"/offline/"}).catch(e=>{console.error(e.message);process.exitCode=1});
