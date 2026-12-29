/**
 * transform's wasm in the extension host, for the Toolbox's editor commands:
 * the same `dist/transform/pkg` the Toolbox's tabs load, so a command and a
 * tab never disagree about an answer.
 *
 * Bundled on its own (`dist/transformEngine.js`) and loaded on the first
 * command: 17 MB of wasm that the tree and the tabs do not need here. The
 * glue is wasm-bindgen's `--target web` ES module, which esbuild turns into
 * CommonJS; `initSync` takes the bytes, so its `fetch` path never runs.
 */
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import * as path from "node:path";

import type { Reading, Written } from "./toolboxOps";

// `require` with a type written here: the glue is generated, ships without
// its typings, and only exists once tools/transform-assets.js has run.
const glue = require("../../dist/transform/pkg/wasm_core.js") as {
  initSync(input: { module: Uint8Array }): { memory: { buffer: ArrayBuffer } };
  encode_content(input: string): unknown;
  decode_content(kind: string, input: string): string;
  hash_content(input: string): unknown;
  url_encode(input: string): string;
  url_decode(input: string): string;
  jwt_decode(token: string, secret: string): unknown;
  convert_number_base(base: string, value: string): unknown;
  read_timestamp(input: string, format: string, pattern: string): Reading;
  format_timestamp(seconds: string, nanos: number, offsetSeconds: number, patterns: string[]): Written;
  transform_format(from: string, to: string, input: string): string;
  convert_tabular_format(from: string, to: string, data: Uint8Array): { bytes: Uint8Array; row_count: bigint };
  convert_image_format(from: string, to: string, bytes: Uint8Array, options: object): { data_base64: string };
};

// The wasm's getrandom 0.3/0.4 only ask globalThis.crypto, which the Node 18 of
// VSCode 1.85-1.89 lacks without a flag; Avro's sync marker then panics.
globalThis.crypto ??= webcrypto as Crypto;

export const { memory } = glue.initSync({
  module: readFileSync(path.join(__dirname, "transform", "pkg", "wasm_core_bg.wasm")),
});

export const {
  encode_content,
  decode_content,
  hash_content,
  url_encode,
  url_decode,
  jwt_decode,
  convert_number_base,
  read_timestamp,
  format_timestamp,
  transform_format,
  convert_tabular_format,
  convert_image_format,
} = glue;
