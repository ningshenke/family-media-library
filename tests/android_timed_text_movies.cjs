const {run}=require("./webview_session.cjs");
run(async({evaluate,until})=>{
  const movie='document.getElementById("movie")', select='document.querySelector("#videoSubtitles select")';
  const card='[...document.querySelectorAll("#videoList .book")].find(c=>c.textContent.includes("上传双语"))';
  await until("Boolean("+card+")","uploaded MOV");await evaluate(card+'.querySelector("button.primary").click()');
  await until(select+'?.options.length===3 && '+movie+'.readyState>=2',"MOV subtitles");
  const src=await evaluate(movie+'.currentSrc');
  async function cue(lang,time,text){
    const choices=await evaluate('[...'+select+'.options].map(o=>({label:o.text,value:o.value}))');
    const english=lang==="英语";
    const choice=choices.find(o=>(english?/英语|English/:/中文|Chinese/).test(o.label));
    if(!choice)throw Error("Missing "+lang+" among "+choices.map(o=>o.label).join(", "));
    await evaluate('{const s='+select+';s.value='+JSON.stringify(choice.value)+';s.dispatchEvent(new Event("change"));const v='+movie+';v.pause();v.currentTime='+time+'}');
    await until('(()=>{const tracks=[...'+movie+'.textTracks].filter(t=>t.mode==="showing");return tracks.length===1 && [...(tracks[0].activeCues||[])].some(c=>c.text.includes('+JSON.stringify(text)+'))})()',lang+" cue");
  }
  await cue("英语",2,"Second language");await cue("中文",.7,"第一行中文");
  if(await evaluate(movie+'.currentSrc')!==src)throw Error("Subtitle change restarted the MOV");
  await evaluate('{const s='+select+';s.value="";s.dispatchEvent(new Event("change"))}');
  await until('![...'+movie+'.textTracks].some(t=>t.mode==="showing")',"subtitle off");
  console.log("PASS Android opened uploaded MOV, switched actual language cues without reloading, and turned subtitles off");
},{login:true,openVideos:true}).catch(e=>{console.error(e.message);process.exitCode=1});
