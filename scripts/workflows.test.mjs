// Rules for .github/workflows that actionlint does not know. The release jobs
// build what users download, so nobody else may change what runs there.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

const dir = new URL("../.github/workflows/", import.meta.url);
const workflows = readdirSync(dir).map((name) => [name, readFileSync(new URL(name, dir), "utf8")]);

test("there are workflows to check", () => assert.ok(workflows.length >= 3));

for (const [name, text] of workflows) {
  test(`${name}: every action is pinned to a commit and names its version`, () => {
    const uses = text.split("\n").filter((line) => /^\s*(- )?uses:/.test(line));
    assert.ok(uses.length > 0);
    // A tag can be moved to other code later, a commit cannot.
    for (const line of uses) assert.match(line, /uses: [\w./-]+@[0-9a-f]{40} # \S+$/);
  });

  test(`${name}: limits the token`, () => assert.match(text, /^permissions:\n  contents: read$/m));
}
