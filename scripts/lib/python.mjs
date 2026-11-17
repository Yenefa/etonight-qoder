import { spawnSync } from "node:child_process";

/** Find a Python 3 interpreter on Windows, macOS and Linux. */
export function findPython() {
  const candidates =
    process.platform === "win32"
      ? ["python", "py", "python3"]
      : ["python3", "python"];
  for (const command of candidates) {
    const probe = spawnSync(
      command,
      ["-c", "import sys; print(sys.version_info[0])"],
      { encoding: "utf8" },
    );
    if (probe.status === 0 && probe.stdout.trim() === "3") return command;
  }
  return null;
}
