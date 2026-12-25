import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: { "dry-run": { type: "boolean", default: false }, version: { type: "string" } },
});

const root = path.resolve(import.meta.dirname, "..");
const manifest: unknown = JSON.parse(readFileSync(path.join(root, "package.json"), "utf-8"));
if (
  typeof manifest !== "object"
  || manifest === null
  || !("name" in manifest)
  || !("version" in manifest)
  || typeof manifest.name !== "string"
  || typeof manifest.version !== "string"
) {
  console.error("Invalid package.json manifest.");
  process.exit(1);
}

const { name, version } = manifest;
if (values.version !== undefined && version !== values.version) {
  console.error(`${name} has version ${version}, not ${values.version}.`);
  process.exit(1);
}

const isPublished = () => {
  try {
    const out = execFileSync("npm", ["view", `${name}@${version}`, "version"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.trim() === version;
  } catch {
    return false;
  }
};

const packageExists = () => {
  try {
    execFileSync("npm", ["view", name, "name"], { stdio: ["ignore", "ignore", "ignore"] });
    return true;
  } catch {
    return false;
  }
};

if (!packageExists() && !values["dry-run"]) {
  console.error(`${name} is not reserved on npm yet, so it has no trusted publisher. Reserve 0.0.0 and configure trusted publishing first.`);
  process.exit(1);
}

if (isPublished()) {
  console.log(`${name}@${version} is already on npm.`);
  process.exit(0);
}

const destination = mkdtempSync(path.join(tmpdir(), "capnp-typescript-publish-"));
try {
  const packOut = execFileSync("pnpm", ["pack", "--pack-destination", destination], {
    cwd: root,
    encoding: "utf-8",
  }).trim();
  const tarball = packOut.split("\n").map((line) => line.trim()).filter((line) => line.endsWith(".tgz")).at(-1);
  if (tarball === undefined) {
    throw new Error(`pnpm pack did not output a tarball:\n${packOut}`);
  }
  const args = ["publish", tarball, "--access", "public", ...(version.includes("-") ? ["--tag", "next"] : [])];
  if (values["dry-run"]) args.push("--dry-run");
  execFileSync("npm", args, { stdio: "inherit" });
} finally {
  rmSync(destination, { recursive: true, force: true });
}
