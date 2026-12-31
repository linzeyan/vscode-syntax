#!/usr/bin/env node
// Changes one call in extensions/lsp/dist/marp/cli.js, the marp-cli the build bundled there.
//
// marp-cli writes a deck into a `data:` page. Chrome lets no such page load from this machine
// (Local Network Access), so a deck exported through poly's workspace server lost every picture.
// With a base URL the page is now that server's own `/`; without one nothing changes.
//
// It stops the build when marp-cli's code no longer has that one call.
//
// Usage: node tools/marp-cli-page.js
const { readFileSync, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");

const CLI = resolve(__dirname, "..", "extensions", "lsp", "dist", "marp", "cli.js");
const PAGE = /\.goto\("data:text\/html,",(?=\{waitUntil:[\w$]+\}\),await [\w$]+\.setContent\()/g;

const code = readFileSync(CLI, "utf8");
const found = code.match(PAGE)?.length ?? 0;
if (found !== 1) throw new Error(`${CLI}: ${found} calls that load the deck's page, expected 1`);
writeFileSync(
  CLI,
  code.replace(PAGE, ".goto(this.options.baseUrl?new URL(\"/\",this.options.baseUrl).href:\"data:text/html,\","),
);
