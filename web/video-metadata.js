"use strict";
const videoMetadata = (() => {
  let current = null;
  let request = null;
  const fields = [
    ["filmTitle", "片名", work => work.title],
    ["filmYear", "年份", work => work.year],
    ["filmGenre", "类型", work => work.genres.join("、")],
    ["filmSynopsis", "简介", work => work.description],
  ];

  function clearLookup() {
    request?.abort();
    request = null;
    $("filmLookup").open = false;
    $("filmLookupQuery").value = "";
    $("filmLookupSearch").disabled = false;
    $("filmLookupNotice").textContent = "";
    $("filmCandidates").replaceChildren();
    $("filmCompareFields").replaceChildren();
    $("filmCompare").hidden = true;
  }

  function compare(work) {
    const box = $("filmCompareFields");
    box.replaceChildren();
    $("filmCompareTitle").textContent = "核对「" + work.title + "」的资料";
    for (const [id, label, read] of fields) {
      const next = String(read(work) ?? "").trim();
      if (!next) continue;
      const input = $(id);
      const prior = input.value || input.placeholder || "";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.value = next;
      check.dataset.field = id;
      check.disabled = prior === next;
      check.checked = !prior;
      const row = element("label", "");
      const values = element("span", "");
      values.append(element("strong", label), element("small", "当前　" + (prior || "（空）")),
        element("span", "资料　" + next));
      row.append(check, values);
      box.append(row);
    }
    $("filmCopyFields").disabled = !box.querySelector("input:checked");
    $("filmCompare").hidden = false;
    $("filmCompare").scrollIntoView({block:"nearest"});
  }

  async function search(event) {
    event.preventDefault();
    if (!current || !user.admin) return;
    request?.abort();
    const controller = request = new AbortController();
    const record = current;
    const query = $("filmLookupQuery").value.trim();
    $("filmCandidates").replaceChildren();
    $("filmCompareFields").replaceChildren();
    $("filmCompare").hidden = true;
    $("filmLookupNotice").textContent = "正在查询 Wikidata…";
    $("filmLookupSearch").disabled = true;
    try {
      const works = await api("/admin/films/lookup", "POST", {query}, controller.signal);
      if (current !== record || request !== controller) return;
      for (const work of works) {
        const li = element("li", "");
        const title = element("strong", [work.title, work.year].filter(Boolean).join(" · "));
        const detail = [work.directors.join("、"), work.genres.join("、")].filter(Boolean).join(" · ");
        li.append(title);
        if (detail) li.append(element("small", detail));
        if (work.description) li.append(element("span", work.description));
        const pick = element("button", "核对资料");
        pick.type = "button";
        pick.onclick = () => compare(work);
        const source = element("a", "Wikidata " + work.id);
        source.href = "https://www.wikidata.org/wiki/" + encodeURIComponent(work.id);
        source.target = "_blank";
        source.rel = "noopener noreferrer";
        const actions = element("div", "", "actions");
        actions.append(pick, source);
        li.append(actions);
        $("filmCandidates").append(li);
      }
      $("filmLookupNotice").textContent = works.length ? "找到 " + works.length + " 个候选，请核对作品与年份。" : "没有找到匹配的影片，可改用其他片名或手工填写。";
    } catch (e) {
      if (current === record && !controller.signal.aborted) $("filmLookupNotice").textContent = e.message;
    } finally {
      if (request === controller) $("filmLookupSearch").disabled = false;
    }
  }
  function close() {
    current = null;
    clearLookup();
    if ($("videoMetadata").open) $("videoMetadata").close();
  }
  async function open(video) {
    const account = token;
    const data = await api("/videos/" + video.id + "/metadata");
    if (account !== token || $("videos").hidden) return;
    const editable = user.admin;
    clearLookup();
    $("filmLookup").hidden = !editable;
    current = {id:video.id, revision:data.revision};
    const found = data.detected || {};
    $("filmHeading").textContent = data.title || found.title || data.originalTitle;
    $("filmOriginal").textContent = "入库片名 · " + data.originalTitle;
    $("filmTitle").value = data.title ?? "";
    $("filmTitle").placeholder = found.title || data.originalTitle;
    $("filmYear").placeholder = found.year ?? "";
    $("filmGenre").placeholder = found.genre || "";
    $("filmSynopsis").placeholder = found.synopsis || "";
    $("filmYear").value = data.year ?? "";
    $("filmGenre").value = data.genre;
    $("filmSynopsis").value = data.synopsis;
    $("filmForm").hidden = !editable;
    $("filmDetails").hidden = editable;
    $("filmDetails").replaceChildren();
    if (!editable) {
      const attributes = [data.year ?? found.year, data.genre || found.genre].filter(Boolean);
      if (attributes.length) $("filmDetails").append(element("p", attributes.join(" · "), "meta"));
      $("filmDetails").append(element("p", data.synopsis || found.synopsis || "暂无简介。"));
    }
    $("filmError").textContent = "";
    $("videoMetadata").showModal();
  }
  function init() {
    posterEditor.init();
    $("filmClose").onclick = close;
    $("videoMetadata").onclose = () => {
      if (!$("videoMetadata").open) { current = null; clearLookup(); }
    };
    $("filmLookupForm").onsubmit = search;
    $("filmCompareFields").onchange = () => {
      $("filmCopyFields").disabled = !$("filmCompareFields").querySelector("input:checked");
    };
    $("filmCopyFields").onclick = () => {
      for (const check of $("filmCompareFields").querySelectorAll("input:checked")) {
        $(check.dataset.field).value = check.value;
      }
      $("filmLookup").open = false;
      $("filmError").textContent = "已带入勾选字段。核对后点击「保存影片资料」即可生效。";
      $("filmSave").focus();
    };
    $("filmForm").onsubmit = event => {
      event.preventDefault();
      const record = current;
      if (!record) return;
      action(async () => {
        const save = $("filmSave");
        save.disabled = true;
        try {
          await api("/videos/" + record.id + "/metadata", "PUT", {
            revision:record.revision, title:$("filmTitle").value.trim() || null,
            year:$("filmYear").value ? Number($("filmYear").value) : null,
            genre:$("filmGenre").value, synopsis:$("filmSynopsis").value,
          });
          if (current !== record) return;
          close();
          await listVideos({refreshHistory:true});
          notice("影片资料已保存。");
        } catch (error) {
          if (current === record) $("filmError").textContent = error.message;
          else throw error;
        } finally {
          save.disabled = false;
        }
      });
    };
  }
  return {open, close, init};
})();

const posterEditor=(()=>{
  let current;
  const dialog=()=>$("posterEditor");
  const alive=s=>s===current && token===s.account && dialog().open;

  function message(text,error=false){
    $("posterMessage").textContent=text;
    $("posterMessage").classList.toggle("error",error);
  }
  function release(s){
    clearTimeout(s.timer);
    s.request?.abort();
    if(s.url)URL.revokeObjectURL(s.url);
    s.url=s.blob=null;
    $("posterPreview").removeAttribute("src");
    $("posterPreview").hidden=true;
    $("posterSave").disabled=true;
    $("posterFile").value="";
  }
  function close(){
    if(current)release(current);
    current=null;
    $("posterFor").textContent="";
    $("posterSource").replaceChildren();
    dialog().close();
  }

  function prepare(s,mode){
    release(s);
    s.request=new AbortController();
    $("posterScrub").hidden=mode!=="frame";
    $("posterFrame").setAttribute("aria-pressed",String(mode==="frame"));
    $("posterUpload").setAttribute("aria-pressed",String(mode==="file"));
    $("posterHint").textContent="正在读取…";
    message(s.hint);
    return s.request.signal;
  }

  async function request(s,signal,path,options={}){
    const response=await fetch(root+"/videos/"+path,{
      ...options,headers:{Authorization:"Bearer "+s.account},cache:"no-store",signal
    });
    if(!response.ok){
      const data=await response.json().catch(()=>null);
      if(response.status===401 && alive(s) && !signal.aborted){
        await resetSession();await showAccount();
      }
      throw Error(data?.error?.message || "请求失败 · HTTP "+response.status);
    }
    return response;
  }

  function failed(s,signal,error){
    if(!alive(s) || signal.aborted)return;
    $("posterHint").textContent="暂无预览";
    message(error.message,true);
  }
  async function display(s,signal,blob,label,edited){
    if(!alive(s) || signal.aborted)return;
    const img=$("posterPreview");
    img.src=s.url=URL.createObjectURL(blob);
    try {await img.decode();}
    catch {throw Error("无法显示这张图片，请换一张。");}
    if(!alive(s) || signal.aborted)return;
    img.hidden=false;
    $("posterHint").textContent=label;
    s.blob=edited ? blob : null;
    $("posterSave").disabled=!edited;
  }

  async function load(s,signal,sample){
    try{
      const path=sample ? $("posterSource").value+"/poster?percent="+$("posterPercent").value :
        s.id+"/poster";
      const response=await request(s,signal,path);
      if(!alive(s) || signal.aborted)return;
      const revision=response.headers.get("x-poster-revision");
      if(response.headers.get("x-poster-work")!==s.key || revision===null ||
         (sample && revision!==s.revision))throw Error("影片或封面已变化，请刷新片库。");
      const kind=response.headers.get("x-poster-source");
      if(!sample){
        s.revision=revision;
        $("posterReset").hidden=kind!=="custom";
        $("posterTools").inert=false;
      }
      if(response.status===204){
        if(sample)throw Error("无法读取这个位置，请换个位置或选择图片。");
        $("posterHint").textContent="暂无封面";
        return;
      }
      const label=sample?"取图预览":({custom:"自定义封面",frame:"自动取图",sidecar:"本地海报"})[kind];
      await display(s,signal,await response.blob(),label,sample);
    }catch(e){failed(s,signal,e);}
  }
  function scrub(delay=0){
    const s=current;
    if(!s)return;
    const signal=prepare(s,"frame");
    $("posterAt").textContent=$("posterPercent").value+"%";
    s.timer=setTimeout(()=>load(s,signal,true),delay);
  }
  async function choose(file){
    const s=current;
    if(!s || !file)return;
    const signal=prepare(s,"file");
    try{
      if(file.size>8*1024*1024)throw Error("请选择 8 MiB 以内的图片。");
      if(!["image/jpeg","image/png","image/gif","image/webp","image/bmp"].includes(file.type))
        throw Error("请选择 JPEG、PNG、WebP、GIF 或 BMP 图片。");
      await display(s,signal,file,"图片预览",true);
    }catch(e){failed(s,signal,e);}
  }
  async function save(reset){
    const s=current;
    if(!s || !alive(s) || s.revision===undefined || (!reset && !s.blob))return;
    if(reset && !confirm("移除自定义封面，恢复本地海报或自动取图？"))return;
    const query=new URLSearchParams({work:s.key,revision:s.revision});
    const signal=s.request.signal;
    $("posterTools").inert=true;
    message("正在保存…");
    try{
      await request(s,signal,s.id+"/poster?"+query,{method:reset?"DELETE":"PUT",body:reset?undefined:s.blob});
    }catch(e){
      if(alive(s)){$("posterTools").inert=false;message(e.message,true);}
      return;
    }
    if(!alive(s))return;
    close();
    filmPosters.clear();
    await listVideos({refreshHistory:true});
    notice(reset?"已恢复自动封面。":"封面已保存。");
  }

  function open(work){
    close();
    const target=work.cover;
    const scope=work.series ? "整部剧" : work.versions ? "这部电影的所有版本" : "这部影片";
    const s=current={id:target.id,key:work.key,account:token,
      hint:"保存后，所有成员都会看到"+scope+"的新封面。"};
    $("posterFor").textContent=work.title;
    const source=$("posterSource");
    for(const v of work.rows.filter(v=>v.available)){
      const label=v.series ? seasonLabel(seasonOf(v))+" 第 "+v.series.episode+" 集" : videoVersions.label(v);
      source.add(new Option(label,v.id));
    }
    source.hidden=source.length<2;
    source.value=target.id;
    $("posterTools").inert=true;
    $("posterReset").hidden=true;
    $("posterPercent").value="20";
    dialog().showModal();
    dialog().scrollTop=0;
    load(s,prepare(s,"current"),false);
  }
  function init(){
    dialog().onclose=()=>{if(!dialog().open && current)close();};
    $("posterClose").onclick=close;
    $("posterFrame").onclick=()=>scrub();
    $("posterSource").onchange=()=>scrub();
    $("posterPercent").oninput=()=>scrub(260);
    $("posterUpload").onclick=()=>$("posterFile").click();
    $("posterFile").onchange=()=>choose($("posterFile").files[0]);
    $("posterSave").onclick=()=>action(()=>save(false));
    $("posterReset").onclick=()=>action(()=>save(true));
  }
  return {init,open,close};
})();
