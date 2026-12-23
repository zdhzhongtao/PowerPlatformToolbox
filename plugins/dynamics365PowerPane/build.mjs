#!/usr/bin/env node
/**
 * Form Workbench for Dataverse - packaging script
 *
 * Produces dist/form-workbench-<version>.zip with manifest.json at the zip
 * root, ready to upload to Microsoft Partner Center (Edge Add-ons).
 * Uses only Node.js built-ins (no npm dependencies).
 */
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const root = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));

// Files/directories shipped in the extension package.
const INCLUDE = [
    "manifest.json",
    "js",
    "ui",
    "img",
    "LICENSE",
    "THIRD_PARTY_NOTICES.md"
];

function walk(relPath) {
    const abs = join(root, relPath);
    const st = statSync(abs);
    if (st.isDirectory()) {
        return readdirSync(abs).sort().flatMap((name) => walk(join(relPath, name)));
    }
    return [relPath];
}

const files = INCLUDE.flatMap(walk);
const byName = new Map(files.map((f) => [f.split(sep).join("/"), readFileSync(join(root, f))]));

// ---- minimal ZIP writer (deflate, UTF-8 names) ----------------------------

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
}

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d) {
    const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f);
    const date = (((d.getFullYear() - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
    return { time, date };
}

const localParts = [];
const centralParts = [];
let offset = 0;
const now = dosDateTime(new Date());

for (const [name, data] of byName) {
    const nameBuf = Buffer.from(name, "utf8");
    const compressed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const flags = 0x0800; // UTF-8 file name
    const method = 8;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(now.time, 10);
    local.writeUInt16LE(now.date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(now.time, 12);
    central.writeUInt16LE(now.date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk start
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + compressed.length;
}

const centralDir = Buffer.concat(centralParts);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(0, 4);
end.writeUInt16LE(0, 6);
end.writeUInt16LE(byName.size, 8);
end.writeUInt16LE(byName.size, 10);
end.writeUInt32LE(centralDir.length, 12);
end.writeUInt32LE(offset, 16);
end.writeUInt16LE(0, 20);

const zip = Buffer.concat([...localParts, centralDir, end]);
const distDir = join(root, "dist");
mkdirSync(distDir, { recursive: true });
const outFile = join(distDir, `form-workbench-${manifest.version}.zip`);
writeFileSync(outFile, zip);

console.log(`Packed ${byName.size} files -> ${relative(root, outFile)} (${(zip.length / 1024).toFixed(1)} KB)`);
for (const name of byName.keys()) {
    console.log("  " + name);
}
