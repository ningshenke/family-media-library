// Run after updating pdfjs-dist. The browser checks these public files before offline use.
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
const dist = new URL("./node_modules/pdfjs-dist/", import.meta.url);
const manifest = new URL("../../web/offline/pdf-assets.json", import.meta.url);
const { version } = JSON.parse(await readFile(new URL("package.json", dist)));
const files = [];
async function add(path, source = path) {
  const bytes = await readFile(new URL(source, dist));
  files.push({
    path,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
}
for (const file of ["pdf.min.mjs", "pdf.worker.min.mjs"])
  await add("lib/" + file, "legacy/build/" + file);
for (const dir of ["cmaps", "iccs", "standard_fonts", "wasm"]) {
  const names = await readdir(new URL(dir + "/", dist));
  for (const name of names.sort())
    if (!name.startsWith("LICENSE")) await add(dir + "/" + name);
}
const content =
  '{"version":' +
  JSON.stringify(version) +
  ',"files":[\n' +
  files.map((file) => JSON.stringify(file)).join(",\n") +
  "\n]}\n";
if (process.argv.includes("--check")) {
  if (content !== (await readFile(manifest, "utf8")).replaceAll("\r\n", "\n"))
    throw Error("PDF asset manifest differs from pinned npm package");
  console.log(
    "Verified " + files.length + " offline PDF assets for " + version,
  );
} else {
  await writeFile(manifest, content);
}
