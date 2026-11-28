// Deterministic browser-test server: demo catalog fixture + throwaway SQLite.
// Playwright's webServer starts this; set E2E_BACKEND=sites to exercise the
// Sites state machine through the local shim instead.
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findPython } from "./lib/python.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
if (!existsSync(resolve(root, "dist/index.html"))) {
  console.error("缺少 dist/index.html，请先运行 npm run build。");
  process.exit(1);
}
const env = {
  ...process.env,
  AI_ENABLED: "0",
  PORT: "8787",
  CATALOG_PATH: resolve(root, "tests/fixtures/catalog.demo.json"),
  CAMPUS_PATH: resolve(root, "tests/fixtures/campus.demo.json"),
  CAMPUSES_PATH: resolve(root, "tests/fixtures/campuses.demo.json"),
  CAMPAIGNS_PATH: resolve(root, "tests/fixtures/campaigns.demo.json"),
  COMMUNITY_DB: resolve(root, "data/community-test.sqlite"),
  UPLOADS_DIR: resolve(root, "data/uploads-test"),
  ADMIN_PASSCODE: "test-admin",
  DEV_OTP: "1",
};
for (const file of ["data/community-test.sqlite", "data/community-test.sqlite-wal", "data/community-test.sqlite-shm"]) {
  try {
    rmSync(resolve(root, file), { force: true });
  } catch {}
}
try {
  rmSync(resolve(root, "data/uploads-test"), { recursive: true, force: true });
} catch {}
const workbenchRoot = await mkdtemp(resolve(tmpdir(), "tonight-workbench-"));
await mkdir(resolve(workbenchRoot, "data"), { recursive: true });
await mkdir(resolve(workbenchRoot, "public"), { recursive: true });
await mkdir(resolve(workbenchRoot, "sites/functions"), { recursive: true });
await Promise.all([
  cp(resolve(root, "scripts"), resolve(workbenchRoot, "scripts"), { recursive: true }),
  cp(resolve(root, "public/images"), resolve(workbenchRoot, "public/images"), { recursive: true }),
  cp(resolve(root, "sites/functions/app"), resolve(workbenchRoot, "sites/functions/app"), { recursive: true }),
  ...["vendors.csv", "restaurants.json", "campus.json", "campuses.json", "campaigns.json"].map((file) =>
    cp(resolve(root, "data", file), resolve(workbenchRoot, "data", file)),
  ),
]);
env.WORKBENCH_ROOT = workbenchRoot;
let child;
if (process.env.E2E_BACKEND === "sites") {
  child = spawn(
    process.execPath,
    ["sites/functions/app/local-server.mjs", "8787"],
    { cwd: root, env, stdio: "inherit" },
  );
} else {
  const python = findPython();
  if (!python) {
    console.error("找不到 Python 3.10+，无法启动参考后端。");
    process.exit(1);
  }
  const db = resolve(root, "data/rooms-test.sqlite");
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      rmSync(db + suffix, { force: true });
    } catch {
      // A locked leftover is fine; the server opens its own file.
    }
  }
  child = spawn(
    python,
    [
      "server/main.py",
      "--host",
      "127.0.0.1",
      "--port",
      "8787",
      "--db",
      db,
    ],
    { cwd: root, env, stdio: "inherit" },
  );
}

async function cleanup() {
  await rm(workbenchRoot, { recursive: true, force: true, maxRetries: 3 });
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (!child.killed) child.kill();
    cleanup().finally(() => process.exit(0));
  });
}
child.on("exit", (code, signal) => {
  cleanup().finally(() => process.exit(code ?? (signal ? 1 : 0)));
});
