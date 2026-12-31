#!/usr/bin/env node
// Does a data file draw in Data Preview, and does nothing in it run as script?
//
// Perspective's prebuilt bundles write column names and values into the page as
// HTML, so what keeps a CSV header from running is the page's own content
// security policy. Only a browser enforces that, and only on the page as the
// extension serves it. So this drives the real dataPreview.ts against a stub of
// the slice of the API it uses, and opens the HTML it gives its webview, policy
// and all, in a headless Chrome.
//
// Three questions, in this order:
//   - do ordinary files still draw, as a grid and as every chart the page
//     offers, with every row and nothing refused by the policy?
//   - does every control of the page still do what it says?
//   - does a payload in a column name, a key, a table's title, a cell or the
//     file's name run anywhere, or reach the network? What the policy refused
//     is counted too: a payload that never became an element proves nothing.
//
// Usage: node tools/data-preview-check.js [dist] [--require]
//   dist       the build to check, extensions/lsp/dist by default; a release
//              before the fix shows the check going red
//   --require  no Chrome is a failure rather than a skip
//   CHROME     the browser, when it is not the installed one
//   VERBOSE=1  what each chart drew, to compare two builds by
const Module = require("node:module");
const { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { basename, extname, join, normalize, resolve } = require("node:path");

const ROOT = resolve(__dirname, "..");
const LSP = join(ROOT, "extensions", "lsp");
const lib = (name) => require(join(LSP, "node_modules", name));
const esbuild = lib("esbuild");
const puppeteer = lib("puppeteer-core");
const { Browser, ChromeReleaseChannel, computeSystemExecutablePath } = lib("@puppeteer/browsers");

const CHROME = process.env.CHROME ?? installedChrome();
if (!CHROME) {
  console.log("SKIPPED: no Chrome is installed, and CHROME names none");
  process.exit(process.argv.includes("--require") ? 1 : 0);
}
const DIST = resolve(process.argv.slice(2).find((one) => !one.startsWith("--")) ?? join(LSP, "dist"));
const PAGE = join(DIST, "data-preview");
const SCRATCH = mkdtempSync(join(tmpdir(), "poly-data-preview-"));

const problems = [];
const expect = (ok, what) => {
  if (!ok) problems.push(what);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(what, test, ms = 10_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

// --- the editor, as much of it as dataPreview.ts touches --------------------

class Uri {
  constructor(scheme, path) {
    this.scheme = scheme;
    this.path = path;
    this.fsPath = path;
  }
  static file(path) {
    return new Uri("file", path);
  }
  static parse(text) {
    const [, scheme, path] = /^(\w+):\/\/(.*)$/s.exec(text) ?? [undefined, "file", text];
    return new Uri(scheme, path);
  }
  with({ scheme }) {
    return new Uri(scheme, this.path);
  }
  toString() {
    return `${this.scheme}://${this.path}`;
  }
}

const nothing = { dispose() {} };
const commands = new Map();
/** What the extension asked of the editor: commands run, dialogs opened, messages shown. */
let asked = [];
/** The path the next dialog answers with. */
let picked;
let theme = "dark";
let themeChanged;
let panel;
/** Where the page's files come from: another origin than the page's own, as in a webview. */
let resources;

function answer(value, ...question) {
  asked.push(question);
  return Promise.resolve(value);
}

const vscode = {
  Uri,
  ViewColumn: { One: 1 },
  StatusBarAlignment: { Right: 2 },
  window: {
    createStatusBarItem: () => ({ ...nothing, show() {}, hide() {} }),
    createWebviewPanel: () => (panel = webviewPanel()),
    registerWebviewPanelSerializer: () => nothing,
    showErrorMessage: (text) => answer(undefined, "error", text),
    showWarningMessage: (text) => answer(undefined, "warning", text),
    showOpenDialog: () => answer(picked && [Uri.file(picked)], "open dialog"),
    showSaveDialog: () => answer(Uri.file(picked), "save dialog"),
  },
  workspace: {
    getConfiguration: (section) => ({
      get: (key, fallback) => section ? (key === "theme" ? theme : fallback) : { dataPreview: { theme } },
    }),
    onDidSaveTextDocument: () => nothing,
    onDidChangeConfiguration: (listener) => {
      themeChanged = () => listener({ affectsConfiguration: () => true });
      return nothing;
    },
    findFiles: () => Promise.resolve([]),
  },
  commands: {
    registerCommand: (name, run) => {
      commands.set(name, run);
      return nothing;
    },
    executeCommand: (name, ...args) => answer(undefined, name, ...args.map(String)),
  },
  extensions: { getExtension: () => undefined, onDidChange: () => nothing },
};

function webviewPanel() {
  const made = {
    visible: true,
    onDidDispose: (listener) => {
      made.closed = listener;
      return nothing;
    },
    onDidChangeViewState: () => nothing,
    reveal() {},
    dispose() {},
    webview: {
      // As VSCode writes it: the page's own origin, and the one its files are served from.
      cspSource: `'self' ${resources}`,
      asWebviewUri: (uri) => ({ toString: () => resources + uri.fsPath.slice(PAGE.length) }),
      onDidReceiveMessage: (listener) => {
        made.receive = listener;
        return nothing;
      },
      postMessage: (message) => made.post(message),
      set html(html) {
        made.html = html;
        made.redraw?.();
      },
    },
  };
  return made;
}

function loadExtension() {
  const bundle = join(SCRATCH, "dataPreview.cjs");
  esbuild.buildSync({
    entryPoints: [join(LSP, "src", "editor", "dataPreview.ts")],
    bundle: true,
    outfile: bundle,
    external: ["vscode"],
    format: "cjs",
    platform: "node",
    define: { __dirname: JSON.stringify(DIST) },
    alias: { "jsonc-parser": "jsonc-parser/lib/esm/main.js" },
    absWorkingDir: LSP,
  });
  const real = Module._load;
  Module._load = function(request, ...rest) {
    return request === "vscode" ? vscode : real.call(this, request, ...rest);
  };
  try {
    require(bundle).registerDataPreview({ subscriptions: [] });
  } finally {
    Module._load = real;
  }
}

// --- the browser ------------------------------------------------------------

const TYPES = { ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
/** Perspective's stylesheets import three fonts, by a stylesheet of their own. */
const FONT_CSS = "https://fonts.googleapis.com/";
const FONT = "https://fonts.gstatic.com/";

const listen = async (handler) => {
  const server = createServer(handler);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
};

/** Runs in the page, and in any frame a file puts there, before anything else does. */
function instrument() {
  if (window === top) window.HIT = [], window.REFUSED = [];
  document.addEventListener("securitypolicyviolation", (event) => {
    top.REFUSED.push(`${event.effectiveDirective} ${event.blockedURI}`);
  });
  if (window !== top) return;
  window.acquireVsCodeApi = () => ({ postMessage: (message) => toExtension(message), setState() {}, getState() {} });
  // VSCode takes a click on a link before the page follows it.
  window.addEventListener("click", (event) => {
    if (event.composedPath().some((node) => node.tagName === "A")) event.preventDefault();
  });
}

let browser;
/** Where the previews' pages are served from, and the panels they belong to. */
let site;
const panels = [];

/** Opens `file` the way the command does, and waits until its rows are in. */
async function preview(file, rows) {
  asked = [];
  await commands.get("poly.dataPreview")(Uri.file(file));
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 800 });
  const view = { page, panel, sent: [], errors: [], outside: [], fonts: [] };
  page.on("pageerror", (error) => view.errors.push(error.message.split("\n")[0]));
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const url = request.url();
    if (url.startsWith("http://127.0.0.1:") || /^(data|blob|about):/.test(url)) return request.continue();
    const headers = { "access-control-allow-origin": "*" };
    if (url.startsWith(FONT_CSS)) {
      const body = `@font-face { font-family: "Open Sans"; src: url(${FONT}sans.ttf) }`;
      return request.respond({ headers, contentType: "text/css", body });
    }
    if (url.startsWith(FONT)) {
      view.fonts.push(url);
      const body = readFileSync(join(LSP, "node_modules", "@vscode", "codicons", "dist", "codicon.ttf"));
      return request.respond({ headers, contentType: "font/ttf", body });
    }
    view.outside.push(url);
    return request.abort();
  });
  await page.exposeFunction("toExtension", (message) => {
    view.sent.push(message);
    view.panel.receive(message);
  });
  await page.evaluateOnNewDocument(instrument);
  panel.post = (message) =>
    message instanceof Uint8Array
      ? page.evaluate(
        (bytes) => window.postMessage(Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0)), "*"),
        Buffer.from(message).toString("base64"),
      )
      : page.evaluate((plain) => window.postMessage(plain, "*"), message);
  const url = `${site}/${panels.push(panel) - 1}`;
  panel.redraw = () => (view.redrawn = page.goto(url));
  await page.goto(url);
  await loaded(view, rows);
  return view;
}

async function close(view) {
  view.panel.closed();
  await view.page.close();
}

const loaded = (view, rows) =>
  until(`the preview's ${rows} rows`, async () => (await view.page.evaluate(drawn))?.rows === rows);

/** Runs in the page: the rows in view, and what the grid or the chart put on screen for them. */
async function drawn() {
  const viewer = document.querySelector("perspective-viewer");
  const element = viewer?.shadowRoot?.querySelector("#pivot_chart")?.firstElementChild;
  if (!element || !viewer.view || viewer.hasAttribute("updating")) return undefined;
  const root = element.shadowRoot ?? element;
  let pixels = 0;
  for (const canvas of root.querySelectorAll("canvas")) {
    if (!canvas.width || !canvas.height) continue;
    const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) pixels++;
  }
  // Refused when a newer query has replaced the view meanwhile.
  const rows = await viewer.view.num_rows().catch(() => undefined);
  return rows === undefined ? undefined : {
    rows,
    pixels,
    marks: root.querySelectorAll("path, rect, circle").length,
    legend: root.querySelectorAll(".legend .cell").length,
  };
}

/** Sets the viewer's attributes, as its own side panel does, and waits until it has drawn them. */
async function draw(view, attributes) {
  await view.page.evaluate((all) => {
    const viewer = document.querySelector("perspective-viewer");
    for (const [name, value] of Object.entries(all)) viewer.setAttribute(name, value);
  }, attributes);
  let last;
  return until(`${attributes.plugin} to draw`, async () => {
    // A chart is drawn some frames after its query is done: two looks alike.
    await sleep(60);
    const now = await view.page.evaluate(drawn);
    const settled = now && same(now, last);
    last = now;
    return settled && now;
  });
}

const chartsOf = (view) =>
  view.page.evaluate(() =>
    [...document.querySelector("perspective-viewer").shadowRoot.querySelectorAll("#vis_selector option")]
      .map((option) => option.value)
  );

const pivots = (column) => ({ "row-pivots": JSON.stringify([column]), "column-pivots": JSON.stringify([column]) });
const NO_PIVOTS = { "row-pivots": "[]", "column-pivots": "[]" };

// --- the checks -------------------------------------------------------------

const written = (name, text) => {
  const file = join(SCRATCH, name);
  writeFileSync(file, text);
  return file;
};
const cell = (text) => `"${text.replaceAll("\"", "\"\"")}"`;

const KINDS = ["north", "south", "east"];
const ROWS = Array.from({ length: 24 }, (_, i) => ({
  kind: KINDS[i % 3],
  open: 10 + i % 5,
  close: 12 + i % 7,
  high: 20 + i % 3,
  low: 5 - i % 4,
}));
const csv = (rows) => [Object.keys(rows[0]), ...rows.map(Object.values)].map((row) => row.join(",")).join("\n") + "\n";
const markdown = (titles) =>
  titles.map((title, i) => {
    const rows = ROWS.slice(0, 4 + i).map(({ kind, open }) => `| ${kind} | ${open} |`);
    return `# ${title}\n\n| kind | open |\n| --- | --- |\n${rows.join("\n")}\n\n`;
  }).join("");

/** Every chart of an ordinary file, flat and grouped: all rows, something on screen, nothing refused. */
async function draws(file, rows) {
  const name = basename(file);
  const view = await preview(file, rows);
  const charts = await chartsOf(view);
  expect(charts.length === 12, `${name}: ${charts.length} ways to draw it, wanted the grid and 11 charts`);
  const legends = [];
  for (const plugin of charts) {
    const flat = await draw(view, { plugin, ...NO_PIVOTS });
    const grouped = await draw(view, { plugin, ...pivots("kind") });
    expect(flat.rows === rows, `${name}, ${plugin}: ${flat.rows} rows, wanted ${rows}`);
    expect(grouped.rows === KINDS.length + 1, `${name}, ${plugin}: ${grouped.rows} groups, wanted ${KINDS.length + 1}`);
    const onCanvas = /hypergrid|xy_scatter|ohlc|candlestick/.test(plugin);
    // The two that nest need groups to draw at all.
    const looks = /sunburst|treemap/.test(plugin) ? [grouped] : [flat, grouped];
    for (const { pixels, marks } of looks) {
      expect(onCanvas ? pixels > 500 : marks > 10, `${name}, ${plugin}: nothing is drawn`);
    }
    if (grouped.legend === KINDS.length) legends.push(plugin);
    if (process.env.VERBOSE) console.log(`  ${plugin} ${JSON.stringify(flat)} ${JSON.stringify(grouped)}`);
  }
  expect(legends.length === 8, `${name}: a legend on ${legends.join(" ")}, wanted one on 8 charts`);
  expect(view.fonts.length > 0, `${name}: Perspective's fonts did not load`);
  await quiet(view, name);
  await close(view);
  console.log(`${name.padEnd(12)} ${rows} rows as ${charts.length} views, ${legends.length} with a legend`);
}

async function quiet(view, name) {
  const refused = await view.page.evaluate(() => [...new Set(REFUSED)]);
  expect(refused.length === 0, `${name}: the policy refused ${refused.join(", ")}`);
  expect(view.errors.length === 0, `${name}: page errors: ${view.errors.join(" | ")}`);
  expect(view.outside.length === 0, `${name}: requests to ${view.outside.join(" ")}`);
}

/** Each control, worked with the mouse and the keyboard, and what came of it. Returns an Arrow file the page saved. */
async function controls() {
  const file = join(SCRATCH, "rows.csv");
  const view = await preview(file, ROWS.length);
  const { page } = view;
  const name = await page.evaluate(() => document.querySelector("#title").textContent);
  expect(name === "rows.csv", `the title reads ${name}`);

  /** Works one control, and waits for the message it should post. */
  const works = async (what, work, message) => {
    view.sent.length = 0;
    await work();
    const seen = () => view.sent.find((one) => Object.entries(message).every(([key, value]) => same(one[key], value)));
    await until(`${what} to post ${JSON.stringify(message)}`, seen, 5000).catch((error) => {
      problems.push(`${error.message}; it posted ${JSON.stringify(view.sent).slice(0, 300)}`);
    });
  };
  const click = (selector) => () => page.click(selector);
  const url = `file://${file}`;

  const columnsOf = () => page.$eval("perspective-viewer", (viewer) => viewer.getAttribute("columns"));
  const columns = `["kind","open"]`;
  await works("the config panel", () => draw(view, { plugin: "d3_y_line", columns }), { command: "config" });

  const types = await page.$$eval(
    "#save-file-type-selector option",
    (all) => all.map((one) => one.value).filter(Boolean),
  );
  expect(types.length === 14, `${types.length} file types to save as, wanted 14`);
  for (const fileType of types) {
    picked = join(SCRATCH, `saved${fileType}`);
    asked = [];
    await works(`Save ${fileType}`, () => page.select("#save-file-type-selector", fileType), {
      command: "saveData",
      fileType,
    });
    const last = await until(`${fileType} to be saved`, () => asked.find(([what]) => !/dialog/.test(what)), 5000);
    // Rows are not key and value pairs, and the extension says so.
    const done = fileType === ".properties"
      ? last[0] === "warning"
      : same(last, ["vscode.open", `file://${picked}`]) && statSync(picked).size > 0;
    expect(done, `Save ${fileType} ended in ${JSON.stringify(last)}`);
  }
  expect(
    readFileSync(join(SCRATCH, "saved.csv"), "utf8").trim().split(/\r?\n/).length === 25,
    "saved.csv is not 24 rows",
  );

  picked = join(SCRATCH, "saved.config");
  await draw(view, { plugin: "hypergrid", columns: `["low"]` });
  await works("the title", click("#title"), { command: "loadConfig" });
  await until("the config's columns to come back", async () => (await columnsOf()) === columns);

  await works("Refresh", click("#refresh-data-button"), { command: "refresh", table: "" });
  await loaded(view, ROWS.length);
  await works("Open", click("#open-file-button"), { command: "openFile" });
  await until(
    "the opened file's preview",
    () => asked.some((one) => same(one, ["poly.dataPreview", `file://${picked}`])),
  );
  await works("Help", click("#help-button"), {
    command: "loadView",
    viewName: "vscode.open",
    uri: "https://github.com/RandomFractals/vscode-data-preview#usage-tips",
  });
  await works("Launch", click("#data-preview-button"), { command: "loadView", viewName: "data.preview", uri: url });
  await works("Source", click("#view-data-source-button"), { command: "loadView", viewName: "vscode.open", uri: url });
  const log = () => page.$eval("#data-view-console-text", (one) => getComputedStyle(one).display);
  const before = await log();
  await page.click("#data-view-log-button");
  const between = await log();
  await page.click("#data-view-log-button");
  expect(
    before === "none" && between === "block" && await log() === "none",
    "the log button does not show and hide the log",
  );
  await works("the URL box", async () => {
    await page.click("#data-url-input");
    await page.keyboard.type("other.csv");
    expect(view.sent.length === 0, "the URL box posts before Enter");
    await page.keyboard.press("Enter");
  }, { command: "loadView", viewName: "data.preview", uri: "other.csv" });

  await page.evaluate(() => {
    document.querySelector("perspective-viewer").setAttribute(
      "computed-columns",
      JSON.stringify([{ name: "size", inputs: ["kind"], func: "length" }]),
    );
  });
  await until("a computed column", () => page.evaluate(async () => {
    const { table } = document.querySelector("perspective-viewer");
    return "size" in await table.computed_schema();
  }));

  await quiet(view, "the controls");
  for (const [setting, stylesheet] of Object.entries(THEMES)) {
    theme = setting;
    view.redrawn = undefined;
    themeChanged();
    await view.redrawn;
    await loaded(view, ROWS.length);
    const href = await page.evaluate(() => document.querySelector("link").sheet.href);
    expect(href.endsWith(`/perspective-viewer/${stylesheet}.css`), `the theme ${setting} loaded ${href}`);
    // Upstream's page counts the rows of a restored config before it has any.
    view.errors = view.errors.filter((error) => !error.endsWith("(reading 'size')"));
    await quiet(view, `the theme ${setting}`);
  }
  await close(view);

  const tables = await preview(join(SCRATCH, "tables.md"), 4);
  view.sent = tables.sent;
  await works("the table selector", () => tables.page.select("#table-selector", "Second"), {
    command: "refresh",
    table: "Second",
  });
  expect(
    tables.sent.some(({ command, table }) => command === "config" && table === "Second"),
    "the table's config is not posted",
  );
  await loaded(tables, 5);
  await quiet(tables, "tables.md");
  await close(tables);
  console.log(`every control works: ${types.length} file types saved, ${Object.keys(THEMES).length} themes`);
  return join(SCRATCH, "saved.arrow");
}

/** The settings' themes, and the stylesheet each one is. */
const THEMES = {
  light: "material",
  "dense.light": "material-dense",
  "dense.dark": "material-dense.dark",
  vaporwave: "vaporwave",
  dark: "material.dark",
};

/**
 * A column named `<img src=x onerror=…>` ran when the file was previewed; so
 * did a JSON key, a Markdown table's title and, in a chart's legend, a cell.
 */
async function regression_fb20261231a_a_data_file_runs_no_script() {
  const image = (from) => `<img src=x onerror="top.HIT.push('${from}')">`;
  const frame = (from) =>
    `<iframe srcdoc="<script src='data:text/javascript,top.HIT.push(%22${from}%22)'></script>"></iframe>`;
  const inline = (from) => `<iframe srcdoc="<script>top.HIT.push('${from}')</script>"></iframe>`;
  const beacon = "<img src=https://beacon.invalid/i.png><style>@import url(https://beacon.invalid/i.css);</style>";
  const rows = KINDS.map((kind, i) => [kind, i + 1, i + 2]);
  const named = (name) => `kind,${cell(name)},y\n${rows.map((row) => row.join(",")).join("\n")}\n`;
  const title = image("title");
  // Which of them reach the page as HTML, and so must have been refused there.
  const cases = [
    ["column.csv", named(image("column")), true],
    ["frame.csv", named(frame("frame")), true],
    ["inline.csv", named(inline("inline")), true],
    ["beacon.csv", named(beacon), true],
    ["key.json", JSON.stringify(rows.map(([kind, x, y]) => ({ kind, [image("key")]: x, y }))), true],
    ["title.md", markdown([title, "Second"]).replaceAll("| open |", "| y |"), false],
    [
      "cell.csv",
      `kind,x,y\n${rows.map(([kind, x, y]) => `${cell(image("cell") + kind)},${x},${y}`).join("\n")}\n`,
      true,
    ],
    [`${image("file")}.csv`, "kind,x,y\na,1,2\nb,3,4\nc,5,6\n", false],
  ];
  for (const [name, text, reaches] of cases) {
    const view = await preview(written(name, text), name === "title.md" ? 4 : 3);
    const label = name.startsWith("<") ? "the file's name" : name;
    if (name === "title.md") {
      const options = await view.page.$$eval(
        "#table-selector option",
        (all) => all.map((one) => [one.value, one.text]),
      );
      expect(
        same(options, [title, "Second"].map((one) => [one, one])),
        `${name}: the tables read ${JSON.stringify(options)}`,
      );
    }
    let legends = 0;
    for (const plugin of await chartsOf(view)) {
      const { legend } = await draw(view, { plugin, ...pivots("kind") });
      if (legend > 0) legends++;
      await view.page.mouse.move(600, 400);
      await view.page.mouse.move(700, 450);
    }
    expect(legends === 8, `${label}: ${legends} charts showed a legend, wanted 8`);
    const { hit, refused } = await view.page.evaluate(() => ({
      hit: [...new Set(HIT)],
      refused: [...new Set(REFUSED)],
    }));
    expect(hit.length === 0, `${label}: ran as script (${hit.join(", ")})`);
    expect(view.outside.length === 0, `${label}: reached ${[...new Set(view.outside)].join(" ")}`);
    expect(
      refused.length > 0 === reaches,
      `${label}: refused ${refused.join(", ") || "nothing"}, wanted ${reaches ? "something" : "nothing"}`,
    );
    expect(view.errors.length === 0, `${label}: page errors: ${view.errors.join(" | ")}`);
    console.log(`${label.padEnd(16)} ran: ${hit.join(", ") || "nothing"}; refused: ${refused.join(", ") || "nothing"}`);
    await close(view);
  }
}

// --- the drive --------------------------------------------------------------

function installedChrome() {
  try {
    const path = computeSystemExecutablePath({ browser: Browser.CHROME, channel: ChromeReleaseChannel.STABLE });
    return existsSync(path) ? path : undefined;
  } catch {
    return undefined;
  }
}

async function main() {
  const served = await listen((request, response) => {
    const file = join(PAGE, normalize(new URL(request.url, "http://x").pathname));
    if (!existsSync(file)) return response.writeHead(404).end();
    const type = TYPES[extname(file)] ?? "application/octet-stream";
    response.writeHead(200, { "content-type": type, "access-control-allow-origin": "*" });
    response.end(readFileSync(file));
  });
  resources = served.origin;
  const paged = await listen((request, response) => {
    const { html } = panels[Number(request.url.slice(1))] ?? {};
    response.writeHead(html ? 200 : 404, { "content-type": "text/html; charset=utf-8" }).end(html);
  });
  site = paged.origin;
  // CI's runners do not let Chrome make its sandbox.
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox"] });
  try {
    console.log(`${await browser.version()}, ${PAGE}\n`);
    loadExtension();
    const rows = written("rows.csv", csv(ROWS));
    written("tables.md", markdown(["First", "Second"]));
    await draws(rows, ROWS.length);
    await draws(written("rows.json", JSON.stringify(ROWS)), ROWS.length);
    await draws(join(SCRATCH, "tables.md"), 4);
    const arrow = await controls();
    await draws(arrow, ROWS.length);
    console.log();
    await regression_fb20261231a_a_data_file_runs_no_script();
  } finally {
    await browser.close();
    served.server.close();
    paged.server.close();
    rmSync(SCRATCH, { recursive: true, force: true });
  }

  if (problems.length > 0) {
    console.error(`\n${problems.length} problem(s):`);
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
  console.log("\ndata files draw, and run nothing");
}

main().catch((error) => {
  console.error(error.stack ?? error);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
});
