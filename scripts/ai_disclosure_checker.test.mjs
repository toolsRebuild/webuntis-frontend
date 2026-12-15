// Tests for scripts/ai_disclosure_checker.mjs. Nothing here contacts GitHub.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { check, react, subject } from "./ai_disclosure_checker.mjs";

const MARK = "> AI involved.\n> Harness: Claude Code, Model: Claude Opus 5.5\n> Thinking: High";
const CALL = "@ai-disclosure-checker";
const called = (text) => `${text}\n\nSome text.\n\n${CALL}`;

test("accepts the mark", () => {
  for (const text of [
    called(MARK),
    `${MARK}\n${CALL}`,
    called(MARK).replaceAll("\n", "\r\n"), // what the GitHub website sends
    `${called(MARK)}\n\n`,
    called("> AI involved.\n> Harness: Web, Model: Gemini Neon\n> Thinking: unsure"),
    called(MARK.replace("Opus 5.5", "Opus 5.5 and Claude Opus 4.8")),
  ]) assert.equal(check(text), "ROCKET", text);
});

test("rejects a wrong or missing mark", () => {
  for (const text of [
    CALL,
    called("No mark."),
    called("> **AI disclosure:** this comment is fully AI generated."),
    called(`Hello!\n\n${MARK}`), // not at the top
    called(MARK.replaceAll("> ", "")),
    called(MARK.replace("involved.", "involved")),
    called(MARK.replace(", Model: Claude Opus 5.5", "")),
    called(MARK.replace("Claude Code", " ")),
    called(MARK.replace("\n> Thinking: High", "")),
    called(MARK.replace("High", " ")),
    called('> AI involved.\n> Harness: {your particular harness}, Model: {the model used}\n> Thinking: {reasoning level if known, otherwise "unsure"}'),
  ]) assert.equal(check(text), "CONFUSED", text);
});

test("ignores texts that do not call it on the last line", () => {
  for (const text of [null, undefined, "", MARK, `${CALL} is a bot.`, `${CALL}\n\nand more`, `${MARK}\n\n> ${CALL}`, `${MARK}\n\n\`${CALL}\``]) assert.equal(check(text), null, String(text));
});

test("CONTRIBUTING.md shows the mark that is accepted", () => {
  const doc = readFileSync(new URL("../CONTRIBUTING.md", import.meta.url), "utf8");
  const [template, ...examples] = [...doc.matchAll(/```\n(> AI involved\.[^`]*)```/g)].map((m) => m[1]);
  assert.equal(check(called(template)), "CONFUSED"); // still to be filled in
  assert.deepEqual(examples.map(check), ["ROCKET", "ROCKET"]);
});

test("checks the comment, not the issue it belongs to", () => {
  assert.equal(subject({ issue: { body: "i" }, comment: { body: "c" } }).body, "c");
  assert.equal(subject({ issue: { body: "i" } }).body, "i");
  assert.equal(subject({ pull_request: { body: "p" } }).body, "p");
});

/** A stand-in for GitHub that keeps the bot's reactions. */
function fakeGitHub(...reactions) {
  const own = new Set(reactions);
  const graphql = async (query, { content }) => {
    if (query.includes("addReaction")) own.add(content);
    else if (query.includes("removeReaction")) own.delete(content);
    return { node: { reactionGroups: ["THUMBS_UP", "ROCKET", "CONFUSED"].map((c) => ({ content: c, viewerHasReacted: own.has(c) })) } };
  };
  return { own, graphql };
}

test("replaces its reaction after an edit", async () => {
  for (const [before, wanted, after] of [
    [[], "ROCKET", ["ROCKET"]],
    [["CONFUSED"], "ROCKET", ["ROCKET"]],
    [["ROCKET"], "CONFUSED", ["CONFUSED"]],
    [["ROCKET"], "ROCKET", ["ROCKET"]],
    [["CONFUSED"], null, []],
  ]) {
    const { own, graphql } = fakeGitHub(...before);
    await react(graphql, "id", wanted);
    assert.deepEqual([...own], after);
  }
});

test("runs as the workflow does: only a wrong pull request fails", async (t) => {
  const { own, graphql } = fakeGitHub();
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { query, variables } = JSON.parse(body);
    assert.equal(req.headers.authorization, "Bearer t");
    res.end(JSON.stringify({ data: await graphql(query, variables) }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const dir = mkdtempSync(join(tmpdir(), "checker-"));
  t.after(() => { server.close(); rmSync(dir, { recursive: true }); });

  const run = (event) => {
    writeFileSync(join(dir, "event.json"), JSON.stringify(event));
    const env = { ...process.env, GITHUB_TOKEN: "t", GITHUB_EVENT_PATH: join(dir, "event.json"), GITHUB_GRAPHQL_URL: `http://127.0.0.1:${server.address().port}` };
    const script = fileURLToPath(new URL("ai_disclosure_checker.mjs", import.meta.url));
    return new Promise((resolve) => execFile(process.execPath, [script], { env }, (err) => resolve(err?.code ?? 0)));
  };
  assert.equal(await run({ pull_request: { node_id: "p", body: called(MARK) } }), 0);
  assert.deepEqual([...own], ["ROCKET"]);
  assert.equal(await run({ pull_request: { node_id: "p", body: called("no mark") } }), 1);
  assert.deepEqual([...own], ["CONFUSED"]);
  assert.equal(await run({ issue: { node_id: "i", body: MARK }, comment: { node_id: "c", body: called("no mark") } }), 0);
});
