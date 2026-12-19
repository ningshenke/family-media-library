async page => {
  const el = id => page.locator("#" + id);
  const ready = () => page.waitForFunction(() => !document.body.hasAttribute("aria-busy"));
  const click = async control => { await control.waitFor(); await ready(); await control.click(); };
  const open = title => click(el("familyGroups").getByRole("button", {name: title, exact: true}));
  async function observe(label, condition) {
    try {
      await page.waitForFunction(condition, undefined, {timeout: 12000});
    } catch (error) {
      const observed = await page.evaluate(() => ({
        text: document.getElementById("text")?.innerText.slice(0, 100),
        audioMessage: document.getElementById("audioMessage")?.innerText,
        media: [...document.querySelectorAll("video, audio")].map(m => ({
          tag: m.tagName, state: m.readyState, error: m.error?.code,
          position: m.currentTime, paused: m.paused, width: m.videoWidth
        }))
      }));
      throw Error(label + ": " + JSON.stringify(observed));
    }
  }
  await el("name").fill("家人");
  await el("password").fill(FIXTURE_PASSWORD);
  await click(el("enter"));
  await el("familyQuery").fill("渡口");
  await ready();
  await el("familyQuery").press("Enter");
  await open("渡口记");
  await el("reader").waitFor();
  await observe("restored book", () => document.querySelector("#text")?.textContent.includes("舟行不息"));
  await click(el("back"));
  await open("渡口短片");
  await observe("video resume position", () => {
    const movie = document.querySelector("#movie");
    return movie?.readyState >= 2 && movie.currentTime >= 2.2;
  });
  const movie = el("movie");
  if (await movie.evaluate(m => m.paused)) await movie.press("Space");
  await observe("restored video", () => {
    const movie = document.querySelector("#movie");
    return movie?.videoWidth > 0 && movie.currentTime > 2.4 && !movie.paused;
  });
  await click(el("backVideo"));
  await open("渡口序曲");
  const audio = el("audioSurface").locator("audio");
  // The player uses custom controls. Its audio element has no visible box.
  await observe("music resume position", () => {
    const track = document.querySelector("#audioSurface audio");
    return track?.readyState >= 2 && track.currentTime >= 1.65;
  });
  if (await audio.evaluate(a => a.paused)) await click(el("audioToggle"));
  const initial = await audio.evaluate(a => a.currentTime);
  await page.waitForFunction(start => {
    const track = document.querySelector("#audioSurface audio");
    return track && !track.paused && track.currentTime > start + .2;
  }, initial, {timeout: 10000});
  return {decodedRecoveredMedia: true};
}
