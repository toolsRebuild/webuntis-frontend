// The ai-disclosure-checker bot (.github/workflows/ai-disclosure-checker.yml).
//
// A pull request, issue or comment whose last line is @ai-disclosure-checker
// is checked for the AI mark that CONTRIBUTING.md asks for. The answer is a
// reaction and never a text: rocket when the mark is right, confused when it
// is not. The bot sees the form only, not whether the mark tells the truth.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const CALL = "@ai-disclosure-checker";
const MARK = /^> AI involved\.[ \t]*\n> Harness: ([^\n]+), Model: ([^\n]+)\n> Thinking: ([^\n]+)(?:\n|$)/;

const OK = "ROCKET";
const WRONG = "CONFUSED";

/** The reaction a text gets, or null when it does not call the bot. */
export function check(body) {
  const text = (body ?? "").replaceAll("\r\n", "\n");
  if (text.trimEnd().split("\n").at(-1).trim().toLowerCase() !== CALL) return null;
  const values = MARK.exec(text)?.slice(1);
  // "{the model used}" is the template, not an answer.
  const filled = values?.every((v) => v.trim() !== "" && !/^\{.*\}$/.test(v.trim()));
  return filled ? OK : WRONG;
}

/** The text that triggered the workflow. A comment event also carries its issue. */
export function subject(event) {
  return event.comment ?? event.issue ?? event.pull_request;
}

/** Whether the event comes with a token that may react. */
export function mayReact({ pull_request: pr }) {
  return !pr || pr.head.repo?.id === pr.base.repo.id; // the repo of a deleted fork is null
}

/** Leaves only the wanted reaction of the bot on the subject; null removes both. */
export async function react(graphql, id, wanted) {
  const { node } = await graphql("query($id: ID!) { node(id: $id) { ... on Reactable { reactionGroups { content viewerHasReacted } } } }", { id });
  for (const content of [OK, WRONG]) {
    const has = node.reactionGroups.some((g) => g.content === content && g.viewerHasReacted);
    if (has === (content === wanted)) continue;
    const mutation = has ? "removeReaction" : "addReaction";
    await graphql(`mutation($id: ID!, $content: ReactionContent!) { ${mutation}(input: { subjectId: $id, content: $content }) { clientMutationId } }`, { id, content });
  }
}

async function graphql(query, variables) {
  const res = await fetch(process.env.GITHUB_GRAPHQL_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text(); // an outage answers with HTML
  if (!res.ok) throw new Error(`GitHub answered ${res.status}: ${text.slice(0, 500)}`);
  const { data, errors } = JSON.parse(text);
  if (errors) throw new Error(`GitHub refused: ${JSON.stringify(errors)}`);
  return data;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const { node_id: id, body } = subject(event);
  const result = check(body);
  console.log(`result: ${result ?? "not called"}`); // first, so that it is in the log when GitHub fails
  if (mayReact(event)) await react(graphql, id, result);
  // A pull request also shows the result as a check.
  if (result === WRONG && event.pull_request) {
    console.log("::error title=ai-disclosure-checker::The AI mark at the very top is missing or wrong, see CONTRIBUTING.md");
    process.exitCode = 1;
  }
}
