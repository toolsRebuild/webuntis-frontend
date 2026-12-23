// Rules for .github/workflows that actionlint does not know. The release jobs
// build what users download, so nobody else may change what runs there.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

const dir = new URL("../.github/workflows/", import.meta.url);
const workflows = readdirSync(dir).map((name) => [name, readFileSync(new URL(name, dir), "utf8").replaceAll("\r\n", "\n")]);
/** The lines of all workflows that match, without comments. */
const lines = (pattern) => workflows.flatMap(([, text]) => text.split("\n")).filter((line) => pattern.test(line.replace(/(^|\s)#.*/, "")));

/** Which job may write what ("top" is for all jobs of the file), and nothing else. */
const writes = {
  "ai-disclosure-checker.yml": ["top: issues", "top: pull-requests"],
  "release.yml": ["publish: contents", "publish: id-token", "publish: attestations"],
};

test("every action is pinned to a commit and names its version", () => {
  const uses = lines(/\buses["']?:/);
  assert.ok(uses.length > 10);
  // A tag can be moved to other code later, a commit cannot.
  for (const line of uses) assert.match(line, /^\s*(- )?uses: [\w./-]+@[0-9a-f]{40} # (v\d+\.\d+\.\d+|master)$/);
});

test("tools have one exact version everywhere", () => {
  const versions = (pattern) => new Set(lines(pattern).map((line) => line.trim().split(" ")[1]));
  for (const pattern of [/^\s*toolchain:/, /^\s*version:/]) { // Rust and pnpm
    const found = [...versions(pattern)];
    assert.equal(found.length, 1, `${pattern}: ${found}`);
    assert.match(found[0], /^\d+\.\d+\.\d+$/);
  }
});

for (const [name, text] of workflows) {
  test(`${name}: limits the token`, () => {
    assert.match(text, /^permissions:\n  contents: read$/m);
    let job = "";
    const code = text.split("\n").map((line) => line.replace(/(^|\s)#.*/, "").trimEnd());
    const write = code.flatMap((line) => {
      job = /^\S/.test(line) ? "top" : (line.match(/^  ["']?([\w-]+)["']?:$/)?.[1] ?? job);
      return [...line.matchAll(/([\w-]+)["']?:\s*["']?write\b/g)].map((m) => `${job}: ${m[1]}`);
    });
    assert.deepEqual(write, writes[name] ?? []);
  });
}

test("a release is attested before it is created", () => {
  const release = workflows.find(([name]) => name === "release.yml")[1];
  const steps = release.split(/^ {6}- /m);
  const at = (text) => steps.findIndex((step) => step.includes(text));
  const attest = at("uses: actions/attest@");
  assert.ok(at("release.sh checksums") < attest && attest < at("gh release create"));
  // every file, and never skipped
  assert.match(steps[attest], /^ +subject-path: release\/\*$/m);
  assert.doesNotMatch(steps[attest], /^ *(if|continue-on-error):/m);
});
