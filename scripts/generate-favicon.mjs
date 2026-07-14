#!/usr/bin/env node
/**
 * Generate Chatter favicon / app icons via OpenAI Images API.
 *
 * Prefers gpt-image-2, falls back to gpt-image-1.5.
 * Requires OPENAI_API_KEY in the environment or a root .env file.
 *
 * Usage: node scripts/generate-favicon.mjs
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import OpenAI, { APIError } from "openai";
import sharp from "sharp";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const outDir = resolve(root, "client/public");

config({ path: resolve(root, ".env") });

const apiKey = process.env.OPENAI_API_KEY;
if (!apiKey) {
  console.error("Missing OPENAI_API_KEY. Add it to .env or export it.");
  process.exit(1);
}

const MODELS = ["gpt-image-2", "gpt-image-1.5"];

const PROMPT = `
App icon for a family chat app called Chatter, square composition suitable as a mobile favicon and home-screen icon.

Design:
- Centered classic rounded chat bubble (speech balloon), simple and friendly like iMessage / WhatsApp style messaging apps
- Soft rounded app-icon feel with a solid flat background (teal / soft sky blue gradient is fine, not purple)
- Inside and around the bubble: several small five-pointed stars in rainbow colors (red, orange, yellow, green, blue, indigo, violet)
- Clean vector-like / flat illustration with crisp edges, high contrast, readable at 32px
- No text, no letters, no watermark, no photorealism
- Fill the full square canvas edge-to-edge (no empty margins); this will be used as an app icon
`.trim();

async function generateWithModel(client, model) {
  console.log(`Generating with ${model}…`);
  const result = await client.images.generate({
    model,
    prompt: PROMPT,
    size: "1024x1024",
    quality: "high",
  });

  const b64 = result.data?.[0]?.b64_json;
  if (!b64) {
    throw new Error(`${model} returned no image data`);
  }
  return { model, buffer: Buffer.from(b64, "base64") };
}

async function main() {
  const client = new OpenAI({ apiKey });
  let generated = null;
  let lastError = null;

  for (const model of MODELS) {
    try {
      generated = await generateWithModel(client, model);
      break;
    } catch (err) {
      lastError = err;
      const status = err instanceof APIError ? err.status : undefined;
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`  ${model} failed (${status ?? "error"}): ${msg}`);
      if (model === MODELS[MODELS.length - 1]) break;
      console.warn("  Falling back…");
    }
  }

  if (!generated) {
    console.error("All models failed.");
    if (lastError) console.error(lastError);
    process.exit(1);
  }

  mkdirSync(outDir, { recursive: true });
  const sourcePath = resolve(outDir, "icon-source.png");
  writeFileSync(sourcePath, generated.buffer);
  console.log(`Wrote ${sourcePath} (model: ${generated.model})`);

  const base = sharp(generated.buffer).png();

  await base.clone().resize(512, 512).toFile(resolve(outDir, "icon-512.png"));
  await base.clone().resize(192, 192).toFile(resolve(outDir, "icon-192.png"));
  await base.clone().resize(64, 64).toFile(resolve(outDir, "favicon-64.png"));
  await base.clone().resize(32, 32).toFile(resolve(outDir, "favicon.png"));

  // Multi-size ICO for browsers that prefer /favicon.ico
  const icoPngs = await Promise.all(
    [16, 32, 48].map((size) =>
      sharp(generated.buffer).resize(size, size).png().toBuffer(),
    ),
  );
  // Minimal ICO: store as PNG-compressed entries (modern browsers support this)
  writeFileSync(resolve(outDir, "favicon.ico"), buildPngIco(icoPngs, [16, 32, 48]));

  console.log("Wrote icon-512.png, icon-192.png, favicon.png, favicon-64.png, favicon.ico");
  console.log("Done.");
}

/** Build a simple ICO file containing PNG-compressed images. */
function buildPngIco(pngBuffers, sizes) {
  const count = pngBuffers.length;
  const headerSize = 6;
  const dirEntrySize = 16;
  const dirSize = headerSize + dirEntrySize * count;

  let offset = dirSize;
  const offsets = [];
  for (const buf of pngBuffers) {
    offsets.push(offset);
    offset += buf.length;
  }

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(count, 4);

  const entries = Buffer.alloc(dirEntrySize * count);
  for (let i = 0; i < count; i++) {
    const o = i * dirEntrySize;
    const size = sizes[i];
    entries[o] = size >= 256 ? 0 : size; // width
    entries[o + 1] = size >= 256 ? 0 : size; // height
    entries[o + 2] = 0; // color palette
    entries[o + 3] = 0; // reserved
    entries.writeUInt16LE(1, o + 4); // color planes
    entries.writeUInt16LE(32, o + 6); // bits per pixel
    entries.writeUInt32LE(pngBuffers[i].length, o + 8);
    entries.writeUInt32LE(offsets[i], o + 12);
  }

  return Buffer.concat([header, entries, ...pngBuffers]);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
