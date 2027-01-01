import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = path.join(root, "src/components/panel/admin-view.tsx");
const src = fs.readFileSync(file, "utf8");

function fail(msg) {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
}

if (!/onSelect=\{id => \{\s*setTab\(id\);\s*if \(id === "resellers"\) void loadInbounds\(\);/m.test(src)) {
  fail("refresh is not wired into the reseller workspace selection handler");
}
console.log("PASS: resellers tab refreshes inbounds before use");
