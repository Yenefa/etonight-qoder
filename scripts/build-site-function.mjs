// Assemble the minimal Sites Function package: only the entry point and the
// modules it imports. Local harness files (fake DB, shim, tests, schema) stay out.
import { mkdir, copyFile } from "node:fs/promises";
const from = new URL("../sites/functions/app/", import.meta.url);
const to = new URL("../sites/build/app/", import.meta.url);
await mkdir(to, { recursive: true });
for (const file of ["index.ts", "routes.mjs", "catalog.mjs"]) {
  await copyFile(new URL(file, from), new URL(file, to));
}
console.log("Sites function package ready at sites/build/app");