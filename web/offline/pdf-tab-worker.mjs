// This module is requested only by a plain HTTP browser keeping its offline tab open.
import "/pdfjs/6.5.438/lib/pdf.worker.min.mjs";
import "/pdfjs/6.5.438/wasm/jbig2_nowasm_fallback.js";
import "/pdfjs/6.5.438/wasm/openjpeg_nowasm_fallback.js";

const nativeFetch = self.fetch.bind(self);
let resources = new Map();
self.fetch = (input, init) => {
  const url = new URL(
    input instanceof Request ? input.url : input,
    self.location.href,
  );
  const cached =
    url.origin === self.location.origin && resources.get(url.pathname);
  return cached
    ? Promise.resolve(
        new Response(cached, { headers: { "Content-Type": cached.type } }),
      )
    : nativeFetch(input, init);
};
self.addEventListener("message", (event) => {
  if (event.data?.type !== "reader-rs-runtime" || !event.ports.length) return;
  resources = new Map(event.data.binaries);
  event.ports[0].postMessage("ready");
});
