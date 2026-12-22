// Each test names its own files because the page-wide range scheduler shares
// in-flight reads of the same URL. The gate can deliver a late HTTP response
// even after the viewer has released its request.
export const PREVIEW_ORIGIN = "http://caffold.test";

export function fileServer(t, files) {
  const requests = [];
  const waiting = [];
  const server = {
    requests,
    holding: false,
    letThrough() {
      server.holding = false;
      for (const resume of waiting.splice(0)) {
        resume();
      }
    },
  };

  t.mock.method(globalThis, "fetch", async (url) => {
    // A blob is named by its id; any other file by its path.
    const query = new URL(url).searchParams;
    const path = query.get("oid") ?? query.get("path");
    requests.push(path);
    if (server.holding) {
      await new Promise((resume) => waiting.push(resume));
    }
    const file = files[path];
    if (!file || file.failing) {
      return new Response(null, { status: 500 });
    }
    const bytes = new TextEncoder().encode(file.text);
    const type = file.type ?? "application/pdf";
    if (file.version == null) {
      return new Response(bytes, { headers: { "Content-Type": type } });
    }
    return new Response(bytes, {
      status: 206,
      headers: {
        "Content-Range": `bytes 0-${bytes.length - 1}/${bytes.length}`,
        "Content-Type": type,
        ETag: `"${file.version}"`,
      },
    });
  });
  return server;
}
