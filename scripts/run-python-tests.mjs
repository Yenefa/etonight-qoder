import { spawnSync } from "node:child_process";
import { findPython } from "./lib/python.mjs";

const python = findPython();
if (!python) {
  console.error("找不到 Python 3.10+。Windows 可安装 Python 后重试。");
  process.exit(1);
}
const result = spawnSync(
  python,
  ["-m", "unittest", "discover", "-s", "server/tests", "-v"],
  { stdio: "inherit" },
);
process.exit(result.status ?? 1);
