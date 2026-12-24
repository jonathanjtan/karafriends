import { strict as assert } from "assert";
import fs from "fs";
// Only importable with the prefix, which this tslint does not know.
import { after, test } from "node:test"; // tslint:disable-line:no-implicit-dependencies
import os from "os";
import path from "path";

import { readJsonFile, writeFileAtomic } from "./persistedFile.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "kf-test-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

function tmpFile(name: string): string {
  return path.join(fs.mkdtempSync(path.join(root, "case-")), name);
}

test("round-trips and creates missing directories", () => {
  const file = path.join(path.dirname(tmpFile("x")), "nested", "db.json");
  writeFileAtomic(file, JSON.stringify({ song: "さくら" }));
  assert.deepEqual(readJsonFile(file), { song: "さくら" });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["db.json"]);
});

test("a write that fails leaves the previous contents alone", () => {
  const file = tmpFile("db.json");
  writeFileAtomic(file, '{"good":true}');
  // A directory where the partial goes makes the write throw part-way.
  fs.mkdirSync(`${file}.partial`);
  assert.throws(() => writeFileAtomic(file, '{"good":false}'));
  assert.deepEqual(readJsonFile(file), { good: true });
});

test("a missing file is null", () => {
  assert.equal(readJsonFile(tmpFile("nope.json")), null);
});

test("an unparseable file is set aside, not left to be overwritten", () => {
  const file = tmpFile("db.json");
  fs.writeFileSync(file, '{"songHistory":[{"so');
  assert.equal(readJsonFile(file), null);
  assert.equal(fs.existsSync(file), false);
  assert.equal(
    fs.readFileSync(`${file}.corrupt`, "utf-8"),
    '{"songHistory":[{"so',
  );
});

test(
  "keeps the permissions and the symlink of the file it replaces",
  { skip: process.platform === "win32" },
  () => {
    const real = tmpFile("config.yaml");
    const link = tmpFile("config.yaml");
    fs.writeFileSync(real, "old", { mode: 0o600 });
    fs.symlinkSync(real, link);
    writeFileAtomic(link, "new");
    assert.equal(fs.readFileSync(real, "utf-8"), "new");
    assert.equal(fs.statSync(real).mode % 0o1000, 0o600);
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  },
);
