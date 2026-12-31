import * as assert from "node:assert/strict";
import * as http from "node:http";
import { join, posix } from "node:path";
import { after, before, test } from "node:test";

import { buildSync } from "esbuild";

// The server is vendored in src/editor/marp, which this project does not
// compile, and it imports vscode. So it is bundled here and handed a stand-in.
type Server = { port: number; dispose: () => void };
type Folder = { uri: ReturnType<typeof uri> };

const files = new Map([
  ["/a/work/slide.png", "inside"],
  ["/a/work/sub/pic.png", "nested"],
  ["/a/work/圖 pics/綠 色 #1?.png", "named"],
  ["/a/work/100%25.png", "percent"],
]);
const touched: string[] = [];

function uri(path: string) {
  return { path, with: (change: { path: string }) => uri(change.path), toString: () => path };
}

const vscode = {
  FileType: { File: 1, Directory: 2 },
  Uri: { joinPath: (base: { path: string }, part: string) => uri(posix.join(base.path, part)) },
  workspace: {
    fs: {
      stat: ({ path }: { path: string }) => {
        touched.push(path);
        const body = files.get(path);
        if (body === undefined) throw new Error("not found");
        return { type: 1, size: body.length, mtime: 0 };
      },
      readFile: ({ path }: { path: string }) => Buffer.from(files.get(path)!),
    },
  },
};

type Marp = {
  createWorkspaceProxyServer: (folder: Folder) => Promise<Server>;
  requestPathOf: (folder: Folder, uri: { path: string }) => string;
};

function load(): Marp {
  const bundle = buildSync({
    entryPoints: [join(__dirname, "../../src/editor/marp/src/workspace-proxy-server.ts")],
    bundle: true,
    packages: "external",
    platform: "node",
    format: "cjs",
    write: false,
  }).outputFiles[0].text;
  const module = { exports: {} as Marp };
  new Function("require", "module", "exports", bundle)(
    (name: string) => name === "vscode" ? vscode : require(name),
    module,
    module.exports,
  );
  return module.exports;
}

const marp = load();
let server: Server;
before(async () => {
  server = await marp.createWorkspaceProxyServer({ uri: uri("/a/work") });
});
after(() => server.dispose());

/** `path` goes on the wire as written, with no client normalising it first. */
function get(path: string, host = `127.0.0.1:${server.port}`): Promise<{ status: number; body: string }> {
  return fetchPage(path, host).then(({ status, body }) => ({ status, body }));
}

function fetchPage(
  path: string,
  host = `127.0.0.1:${server.port}`,
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: server.port, path, headers: { host } }, (response) => {
      let body = "";
      response.setEncoding("utf8").on("data", (chunk: string) => body += chunk);
      response.on("end", () => resolve({ status: response.statusCode!, body, headers: response.headers }));
    }).on("error", reject);
  });
}

test("serves the workspace's own files", async () => {
  assert.deepEqual(await get("/slide.png"), { status: 200, body: "inside" });
  assert.deepEqual(await get("/sub/pic.png?v=1"), { status: 200, body: "nested" });
  assert.deepEqual(await get("/sub/../slide.png"), { status: 200, body: "inside" });
  assert.equal((await get("/none.png")).status, 404);
});

// A deck whose pictures have a space, CJK, `#` or `?` in their path exported without them.
test("regression_fb20270101b finds a file whose name the browser had to encode", async () => {
  assert.deepEqual(await get("/" + ["圖 pics", "綠 色 #1?.png"].map(encodeURIComponent).join("/")), {
    status: 200,
    body: "named",
  });
  // Decoded once: `%2525` is the file named `100%25.png`, not `100%.png`.
  assert.deepEqual(await get("/100%2525.png"), { status: 200, body: "percent" });
  assert.equal((await get("/100%.png")).status, 400);
});

test("regression_fb20270101b asks for the deck by a path the server finds it under", () => {
  const path = (folder: string, deck: string) => marp.requestPathOf({ uri: uri(folder) }, { path: deck });
  assert.equal(path("/a/work", "/a/work/one #1/100%?.md"), "/one%20%231/100%25%3F.md");
  assert.equal(path("/", "/deck.md"), "/deck.md");
  // Windows: VSCode writes a document's drive letter in lower case, a folder's as it was opened.
  assert.equal(path("/C:/Users/me/work", "/c:/Users/me/work/sub/deck.md"), "/sub/deck.md");
});

// Chrome lets only a page from this machine load from this server, and the deck goes into this page.
// A script in the deck may not read the workspace through it, so the page has no origin of its own.
test("gives the browser an empty page to put the deck in", async () => {
  touched.length = 0;
  const { status, body, headers } = await fetchPage("/");
  assert.deepEqual({ status, body }, { status: 200, body: "" });
  assert.match(headers["content-type"]!, /^text\/html/);
  assert.equal(headers["content-security-policy"], "sandbox allow-scripts");
  assert.equal(headers["referrer-policy"], "no-referrer");
  assert.deepEqual(touched, []);
});

test("refuses a path that leaves the workspace, however it is written", async () => {
  touched.length = 0;
  for (
    const path of [
      "/../secret",
      "/sub/../../secret",
      "/%2e%2e/secret",
      "/.%2E/secret",
      "/..%2fsecret",
      "/%2e%2e%2f%2e%2e%2fetc%2fpasswd",
      "/..\\secret",
      "/..%5csecret",
      "/sub%5c..%5c..%5csecret",
      "/../work2/slide.png",
      "/..%2fwork2%2fslide.png",
      "/%E5%9C%96%20pics/..%2f..%2fsecret",
    ]
  ) {
    assert.equal((await get(path)).status, 403, path);
  }
  assert.deepEqual(touched, []);
});

test("keeps a drive letter or a UNC name below the workspace", async () => {
  touched.length = 0;
  for (const path of ["/C:/Windows/win.ini", "/c%3a%5cWindows", "//host/share/x", "/%5c%5chost%5cshare%5cx"]) {
    await get(path);
  }
  assert.deepEqual(touched.filter((seen) => !seen.startsWith("/a/work/")), []);
});

test("answers only to the address it listens on", async () => {
  touched.length = 0;
  for (const host of [`evil.example:${server.port}`, `localhost:${server.port}`, "127.0.0.1", "127.0.0.1:1"]) {
    assert.equal((await get("/slide.png", host)).status, 403, host);
  }
  assert.deepEqual(touched, []);
});
