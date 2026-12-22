// Rules for .github/workflows that actionlint does not know. The release jobs
// build what users download, so nobody else may change what runs there.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

const dir = new URL("../.github/workflows/", import.meta.url);
const workflows = readdirSync(dir).map((name) => [name, readFileSync(new URL(name, dir), "utf8").replaceAll("\r\n", "\n")]);
/** The lines of all workflows that match, without comments. */
const lines = (pattern) => workflows.flatMap(([, text]) => text.split("\n")).filter((line) => pattern.test(line.replace(/(^|\s)#.*/, "")));

/** What may write, and nothing else. */
const writes = {
  "ai-disclosure-checker.yml": ["issues", "pull-requests"],
  "release.yml": ["contents", "id-token", "attestations"],
};

test("every action is pinned to a commit and names its version", () => {
  const uses = lines(/\buses\b/);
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
    const write = [...text.matchAll(/^\s*([\w-]+):\s*write(-all)?\b/gm)].map((m) => m[1]);
    assert.deepEqual(write, writes[name] ?? []);
  });
}

test("a release is attested before it is created", () => {
  const release = workflows.find(([name]) => name === "release.yml")[1];
  const attested = release.indexOf("uses: actions/attest@");
  assert.ok(attested > 0 && attested < release.indexOf("gh release create"));
});
