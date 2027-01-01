#!/usr/bin/env node
// Changes four places in extensions/lsp/dist/marp/cli.js, the marp-cli the build bundled there.
//
// The page. marp-cli writes a deck into a `data:` page. Chrome lets no such page load from this
// machine (Local Network Access), so a deck exported through poly's workspace server lost every
// picture. With a base URL the page is now that server's own `/`; without one nothing changes.
//
// The profile. marp-cli makes the browser's profile in `/tmp`. Ubuntu's Firefox is a snap, which
// has a `/tmp` of its own, so it found no profile and did not start. Its profile is now made in
// `~/snap/firefox/common`, a folder both can see.
//
// The profile again. marp-cli never removed it: about 5 MB with Chrome and 34 MB with Firefox for
// every export. Closing the browser now does.
//
// The Windows sign-in. Chrome and Edge try an empty Windows password once for every new profile, so
// ten exports in ten minutes locked the account for ten minutes. The feature that asks is now off.
//
// It stops the build when marp-cli's code no longer has exactly these places.
//
// Usage: node tools/marp-cli-patch.js
const { readFileSync, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");

const CLI = resolve(__dirname, "..", "extensions", "lsp", "dist", "marp", "cli.js");
const PAGE = /\.goto\("data:text\/html,",(?=\{waitUntil:[\w$]+\}\),await [\w$]+\.setContent\()/g;
const PROFILE =
  /(?<=\.win32\.resolve\([\w$]+,this\.#[\w$]+\)\):)([\w$]+)\.resolve\(([\w$]+)\.tmpdir\(\),(this\.#[\w$]+)\)/g;
const IS_SNAP = /[\w$]+\.[\w$]+\(this\.path\)(?=&&[\w$.]+\("Marp CLI has detected trying to spawn Chromium)/g;
const CLOSED =
  /(?<=this\.emit\("close",[\w$]+\)\),this\._puppeteer\.value=void 0\))(?=\}async\[Symbol\.asyncDispose\])/g;
const FS = /[\w$]+\.promises(?=\.mkdir\([\w$]+,\{recursive:!0\}\),[\w$.]+\("Created data directory: %s")/g;
const FEATURES = /(?<=let [\w$]+=\[)(?="Translate","AcceptCHFrame",)/g;

const code = readFileSync(CLI, "utf8");

function only(pattern, what) {
  const found = [...code.matchAll(pattern)];
  if (found.length !== 1) throw new Error(`${CLI}: ${found.length} places with ${what}, expected 1`);
  return found[0][0];
}

only(PAGE, "the call that loads the deck's page");
only(PROFILE, "the browser's profile");
only(CLOSED, "the end of closing the browser");
only(FEATURES, "the features puppeteer turns off");
const isSnap = only(IS_SNAP, "the check for a snap");
const fs = only(FS, "the file system module");
writeFileSync(
  CLI,
  code
    .replace(PAGE, ".goto(this.options.baseUrl?new URL(\"/\",this.options.baseUrl).href:\"data:text/html,\",")
    .replace(
      PROFILE,
      (_, path, os, name) =>
        `${path}.resolve(this.kind==="firefox"&&await ${isSnap}?${os}.homedir()+"/snap/firefox/common":${os}.tmpdir(),${name})`,
    )
    .replace(
      CLOSED,
      () =>
        `;let profile=await this._puppeteerDataDir.value;this._puppeteerDataDir.value=void 0;profile&&await ${fs}.rm(profile,{recursive:!0,force:!0,maxRetries:5}).catch(()=>{})`,
    )
    .replace(FEATURES, "\"AutofillAiWalletPrivatePasses\","),
);
