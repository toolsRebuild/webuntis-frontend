import { h } from "@/core/dom";
import { icon } from "@/core/icons";
import { defineModule } from "@/core/module";
import type { SettingsStore } from "@/core/settings";
import { openLogin } from "@/ui/login";

const isCLI = (s: SettingsStore) => s.get("backend.provider") === "cli";
const isSample = (s: SettingsStore) => !isCLI(s);

/**
 * Where the data comes from. These settings live under "backend" and are
 * read by untisd itself, which switches providers as soon as they change.
 * The defaults mirror backend/internal/settings.DefaultBackend.
 */
export default defineModule({
  id: "datasource",
  title: "Data source",
  icon: "database",
  commands: [
    { id: "datasource.login", title: "Log in to WebUntis", icon: "login", keywords: ["account", "sign in", "untis init"], run: (ctx) => void openLogin(ctx) },
  ],
  settings: [
    {
      id: "datasource",
      title: "Data source",
      icon: "database",
      order: 5,
      description:
        "Sample data is fully fictional and needs no account. Log in once to see your real timetable; untis is built into the app.",
      fields: [
        {
          key: "datasource.login",
          type: "custom",
          label: "WebUntis account",
          description: "Log in with your school, username and password. The app sets up untis (untis init) and switches to your real timetable.",
          default: null,
          wide: false,
          keywords: ["login", "sign in", "password", "school", "untis init"],
          render: (ctx) => {
            const btn = h("button", { type: "button", class: "btn" }, icon("login", 16), ctx.i18n.t("Log in to WebUntis…"));
            btn.addEventListener("click", () => void openLogin(ctx));
            return btn;
          },
        },
        {
          key: "backend.provider",
          type: "segmented",
          label: "Source",
          default: "sample",
          keywords: ["provider", "demo", "real"],
          options: [
            { value: "sample", label: "Sample data" },
            { value: "cli", label: "untis CLI" },
          ],
        },
        // The backend has the same limits for these three, see settings/backend.go.
        {
          key: "backend.refreshMinutes",
          type: "number",
          label: "Refresh every",
          description: "Background refresh interval. 0 turns automatic refreshes off.",
          default: 10,
          min: 0,
          max: 1440,
          unit: "min",
          keywords: ["interval", "poll", "update"],
        },
        {
          key: "backend.daysBack",
          type: "number",
          label: "History",
          description: "How far back exams, homework and absences are loaded.",
          default: 30,
          min: 0,
          max: 366,
          unit: "days",
        },
        {
          key: "backend.daysAhead",
          type: "number",
          label: "Look ahead",
          description: "How far ahead the dashboard and lists look.",
          default: 60,
          min: 1,
          max: 366,
          unit: "days",
        },
        {
          key: "backend.detectChanges",
          type: "toggle",
          label: "Detect changes",
          description: "Compare each refresh with the previous one and report cancellations, substitutions and more.",
          default: true,
          keywords: ["notifications", "diff"],
        },
        {
          key: "backend.sample.latencyMs",
          type: "range",
          label: "Simulated latency",
          description: "Delay sample answers to see loading states.",
          default: 0,
          min: 0,
          max: 3000,
          step: 100,
          unit: " ms",
          visibleIf: isSample,
        },
        {
          key: "backend.cli.binary",
          type: "text",
          label: "untis executable",
          description: "Empty uses the untis built into the app. A name in PATH or a path runs that program instead, e.g. the Python version for accounts with 2FA or SSO.",
          default: "",
          placeholder: "built in",
          monospace: true,
          visibleIf: isCLI,
        },
        {
          key: "backend.cli.transport",
          type: "select",
          label: "Transport",
          description: "How the CLI talks to WebUntis (--transport).",
          default: "auto",
          options: [ // also in BackendFrom, which takes "auto" for anything else
            { value: "auto", label: "Auto (HTTP, browser as fallback)" },
            { value: "http", label: "HTTP only" },
            { value: "browser", label: "Browser (Playwright, Python version only)" },
          ],
          visibleIf: isCLI,
        },
        {
          key: "backend.cli.maxAge",
          type: "text",
          label: "Use CLI cache up to",
          description: "Passed as --max-age, e.g. 5m or 1h. Empty always fetches. Manual refreshes always fetch.",
          default: "5m",
          monospace: true,
          visibleIf: isCLI,
        },
        {
          key: "backend.cli.offline",
          type: "toggle",
          label: "Offline mode",
          description: "Answer only from the CLI cache and never touch the network (--offline).",
          default: false,
          visibleIf: isCLI,
        },
        {
          key: "backend.cli.configPath",
          type: "text",
          label: "Config file",
          description: "Optional --config path. Empty uses the CLI default.",
          default: "",
          placeholder: "~/.config/untis/config.json",
          monospace: true,
          visibleIf: isCLI,
        },
        {
          key: "backend.cli.envPath",
          type: "text",
          label: "Credentials file",
          description: "Optional --env path. Empty uses the CLI default.",
          default: "",
          placeholder: "~/.config/untis/.env",
          monospace: true,
          visibleIf: isCLI,
        },
        {
          key: "backend.cli.extraArgs",
          type: "list",
          label: "Extra arguments",
          description: "Appended when data is loaded or a code is looked up, for CLI options without a field here. Press Enter to add.",
          default: [],
          placeholder: "--long",
          visibleIf: isCLI,
        },
        {
          key: "backend.cli.timeoutSec",
          type: "number",
          label: "Timeout",
          description: "Give up on a CLI call after this long.",
          default: 120,
          min: 10,
          max: 600,
          unit: "s",
          visibleIf: isCLI,
        },
      ],
    },
  ],
});
