/**
 * PreToolUse hook: stops Claude from deploying to a Salesforce production org.
 *
 * No org names are configured here. When a tool call would deploy, the hook works out which org
 * it targets and asks that org what it is (Organization.IsSandbox / OrganizationType).
 *
 *   Allowed: sandboxes and scratch orgs (IsSandbox = true), Developer Edition orgs, and
 *            check-only runs (--dry-run, validate), which change nothing.
 *   Blocked: every other org, and any deploy whose target org can't be identified.
 *
 * Exit code 0 lets the call continue to the normal permission rules. Exit code 2 blocks it and
 * shows stderr to Claude. Any other exit code would NOT block, so all failures must exit 2.
 *
 * This is a guard against mistakes, not a security boundary: it reads the command text, so a
 * deploy hidden inside a Node or Python program, for example, is not seen.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync, writeSync } from "node:fs";
import path from "node:path";

// Must stay below the hook timeout in settings.json: a hook that times out does not block.
const TIME_LIMIT_MS = 60_000;
const MAX_DEPTH = 6;
const OPAQUE = "$()"; // stands for a value only the shell can compute

const TARGET_FLAGS = ["--target-org", "--targetusername", "-o", "-u"];
const DRY_RUN_FLAGS = ["--dry-run", "--check-only", "--checkonly"];
const READ_ONLY_DEPLOY = ["preview", "report", "validate", "cancel"];
const NESTED_SHELLS =
  /^(bash|sh|zsh|dash|powershell|pwsh|cmd|eval|iex|invoke-expression|wsl|ssh)$/;
const TEXT_COMMANDS =
  /^(echo|printf|grep|rg|write-output|write-host|man|which)$/;
const CD_COMMANDS = /^(cd|chdir|pushd|set-location|push-location|sl)$/;
const HTTP_CLIENTS =
  /\b(curl|wget|iwr|irm|Invoke-RestMethod|Invoke-WebRequest|https?)\b/i;
const DEPLOY_ENDPOINT = /metadata\/deployRequest|\/services\/Soap\/m\//i;
const ORG_ENV_VARS =
  /\b(SF_TARGET_ORG|SFDX_DEFAULTUSERNAME|SF_ORG_INSTANCE_URL|SFDX_INSTANCE_URL)\b/;

function block(reason) {
  writeSync(
    2,
    `Blocked by the production deploy hook: ${reason}\n` +
      "Do not work around this block. If the deploy is needed, tell the user so they can run it themselves.\n"
  );
  process.exit(2);
}

// ---------------------------------------------------------------- shell parsing

/** Returns the text inside a bracket that opens at `open`, and the index of its closing bracket. */
function balanced(text, open, left, right) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === left) depth++;
    else if (text[i] === right && --depth === 0) {
      return { inner: text.slice(open + 1, i), end: i };
    }
  }
  return { inner: text.slice(open + 1), end: text.length };
}

/** Splits shell text into simple commands (arrays of words) plus any nested command text. */
function parseShell(text, isPowerShell) {
  const commands = [];
  const nested = [];
  const escape = isPowerShell ? "`" : "\\";
  let words = [];
  let word = null;

  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length) commands.push(words);
    words = [];
  };
  const add = (value) => {
    word = (word ?? "") + value;
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];

    if (c === escape && next !== undefined) {
      i++;
      if (next === "\r" && text[i + 1] === "\n") i++;
      else if (next !== "\n") add(next);
    } else if (c === "'") {
      let end = text.indexOf("'", i + 1);
      if (end < 0) end = text.length;
      add(text.slice(i + 1, end));
      i = end;
    } else if (c === '"') {
      let value = "";
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === escape && i + 1 < text.length) i++;
        else if (text[i] === "$" && text[i + 1] === "(") {
          nested.push(balanced(text, i + 1, "(", ")").inner);
        } else if (text[i] === "`") {
          nested.push(text.slice(i + 1).split("`")[0]);
        }
        value += text[i];
      }
      add(value);
    } else if (c === "#" && word === null) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    } else if ((c === "$" || c === "@") && next === "(") {
      const group = balanced(text, i + 1, "(", ")");
      nested.push(group.inner);
      add(OPAQUE);
      i = group.end;
    } else if (c === "$" && next === "{") {
      const group = balanced(text, i + 1, "{", "}");
      add(`\${${group.inner}}`);
      i = group.end;
    } else if (c === "`") {
      let end = text.indexOf("`", i + 1);
      if (end < 0) end = text.length;
      nested.push(text.slice(i + 1, end));
      add(OPAQUE);
      i = end;
    } else if (c === "(" && (words.length || word !== null)) {
      const group = balanced(text, i, "(", ")");
      nested.push(group.inner);
      add(OPAQUE);
      i = group.end;
    } else if (c === "&" && (text[i - 1] === ">" || next === ">")) {
      add(c); // a redirect such as 2>&1, not a separator
    } else if (";|&\n()".includes(c)) {
      endCommand();
    } else if ("{}".includes(c) && (isPowerShell || word === null)) {
      endCommand();
    } else if (/\s/.test(c)) {
      endWord();
    } else {
      add(c);
    }
  }
  endCommand();
  return { commands, nested };
}

/** "C:\\Program Files\\sf\\bin\\sf.cmd" -> "sf" */
function programName(word) {
  if (/@salesforce[\\/]cli\b/i.test(word)) return "sf";
  return word
    .split(/[\\/]/)
    .pop()
    .toLowerCase()
    .replace(/\.(exe|cmd|bat|ps1)$/, "");
}

/** Resolves a path as written in a command; Git Bash's /c/foo becomes c:/foo on Windows. */
function toPath(cwd, value) {
  const native =
    process.platform === "win32"
      ? value.replace(/^\/([a-z])(?=\/|$)/i, "$1:/")
      : value;
  return path.resolve(cwd, native);
}

const isDirectory = (p) => existsSync(p) && statSync(p).isDirectory();
const isFile = (p) => existsSync(p) && statSync(p).isFile();

// ---------------------------------------------------------------- finding deploys

/**
 * Reads the arguments of one `sf` / `sfdx` call.
 * Returns { changesOrgConfig } or { deploy: true, target } (target null = the default org), or null.
 */
function readSfCall(args, usesXargs) {
  let firstFlag = args.findIndex((a) => a.startsWith("-"));
  if (firstFlag < 0) firstFlag = args.length;
  const positional = args.slice(0, firstFlag);

  if (positional.length && /^[$@%]/.test(positional[0])) {
    block(
      "the sf command is built from a variable, so it can't be checked. Write it out in full."
    );
  }

  // sf accepts "project deploy start", "project:deploy:start", and the words in any order.
  const topics = positional.flatMap((w) => w.toLowerCase().split(":"));
  const has = (...names) => names.every((n) => topics.includes(n));
  if (["help", "which", "search", "commands", "plugins"].includes(topics[0]))
    return null;
  if (args.includes("--help") || args.includes("-h")) return null;

  if (
    ((has("alias") || has("config")) && (has("set") || has("unset"))) ||
    (has("org") && (has("login") || has("create") || has("logout"))) ||
    has("auth")
  ) {
    return { changesOrgConfig: true };
  }

  const isDeploy =
    (has("deploy") && !READ_ONLY_DEPLOY.some((n) => topics.includes(n))) ||
    has("force", "source", "push") ||
    has("delete", "source") ||
    (has("package") &&
      (has("install") || has("uninstall")) &&
      !has("report")) ||
    (has("agent") &&
      ["publish", "activate", "create"].some((n) => topics.includes(n))) ||
    (has("api", "request") && args.some((a) => DEPLOY_ENDPOINT.test(a)));
  if (!isDeploy) return null;

  // "-c" means check-only for the old force commands and for deletes, but NOT for
  // "sf project deploy start", where it means --ignore-conflicts.
  const dryRun =
    args.some((a) => DRY_RUN_FLAGS.includes(a)) ||
    ((has("force") || has("delete")) && args.includes("-c"));
  if (dryRun) return null;

  if (usesXargs)
    block(
      "xargs adds arguments to this deploy, so its target org can't be checked."
    );
  if (args.some((a) => /^--flags-dir\b/.test(a))) {
    block(
      "--flags-dir can change the target org. Pass the flags on the command line instead."
    );
  }
  if (args.some((a) => /^@\w/.test(a))) {
    block(
      "the deploy uses splatted arguments, so its target org can't be checked."
    );
  }

  const targets = [];
  args.forEach((arg, i) => {
    for (const flag of TARGET_FLAGS) {
      if (arg === flag) targets.push(args[i + 1] ?? "");
      else if (flag.startsWith("--") && arg.startsWith(`${flag}=`)) {
        targets.push(arg.slice(flag.length + 1));
      } else if (!flag.startsWith("--") && arg.startsWith(flag)) {
        targets.push(arg.slice(2).replace(/^=/, ""));
      }
    }
  });
  if (new Set(targets).size > 1)
    block("the deploy names more than one target org.");
  return { deploy: true, target: targets[0] ?? null };
}

/** Walks a command, including nested shells, npm scripts and shell scripts, collecting deploys. */
function scan(text, isPowerShell, state, depth = 0) {
  if (depth > MAX_DEPTH) {
    // Give up only where a deploy might be hiding.
    if (/\bsf(dx)?\b/i.test(text))
      block("the command is nested too deeply to check.");
    return;
  }
  const recurse = (inner, ps = isPowerShell) =>
    scan(inner, ps, state, depth + 1);

  if (HTTP_CLIENTS.test(text) && DEPLOY_ENDPOINT.test(text)) {
    block(
      "it calls the Salesforce Metadata API directly, so the target org can't be verified."
    );
  }
  if (
    /\b(Start-Process|saps)\b/i.test(text) &&
    /\bsf(dx)?\b/i.test(text) &&
    /\b(deploy|push|install|delete)\b/i.test(text)
  ) {
    block(
      "a deploy started through Start-Process can't be checked. Run sf directly."
    );
  }

  // Heredoc text can contain a lone quote that hides the commands after it, so multi-line
  // commands are also read line by line.
  const joined = text.replace(isPowerShell ? /`\r?\n/g : /\\\r?\n/g, " ");
  const lines = joined.split(/\r?\n/);
  const parsed = [joined, ...(lines.length > 1 ? lines : [])].map((t) =>
    parseShell(t, isPowerShell)
  );

  for (const { commands, nested } of parsed) {
    nested.forEach((inner) => recurse(inner));
    commands.forEach((words) => scanCommand(words, state, recurse));
  }
}

function scanCommand(words, state, recurse) {
  const names = words.map(programName);
  if (TEXT_COMMANDS.test(names[0])) return;

  if (CD_COMMANDS.test(names[0])) {
    const target = words.slice(1).find((w) => !/^-|^\/d$/i.test(w));
    const resolved = target && toPath(state.cwd, target);
    if (resolved && isDirectory(resolved)) {
      state.cwd = resolved;
      state.dirs.add(resolved);
    } else {
      state.unknownDir = true;
    }
    return;
  }

  names.forEach((name, i) => {
    const args = words.slice(i + 1);
    if (name === "sf" || name === "sfdx") {
      const call = readSfCall(args, names.slice(0, i).includes("xargs"));
      if (call?.changesOrgConfig) state.changesOrgConfig = true;
      if (call?.deploy) state.deploys.push(call.target);
    } else if (
      /^[$%]/.test(words[i]) &&
      /^\W*(project|force|package)?[\s:]*deploy[\s:]/i.test(
        `${args.join(" ")} `
      )
    ) {
      block(
        "the program being run is a variable, so this deploy can't be checked."
      );
    } else if (NESTED_SHELLS.test(name)) {
      const ps = /^(powershell|pwsh|cmd|iex|invoke-expression)$/.test(name);
      args.filter((a) => /\s/.test(a)).forEach((a) => recurse(a, ps));
    } else if (
      name === "ant" &&
      args.some((a) => /^[\w.-]*deploy[\w.-]*$/i.test(a))
    ) {
      block(
        "an Ant deploy doesn't show which org it targets. Use sf with --target-org."
      );
    } else if (name === "cci" && args.some((a) => /deploy|install/i.test(a))) {
      block(
        "a CumulusCI deploy can't be checked for its target org. Use sf with --target-org."
      );
    }
  });

  // npm run <script>: read the script from package.json.
  const npm = names.findIndex((n) => /^(npm|pnpm|yarn)$/.test(n));
  if (npm >= 0) {
    const manifest = path.join(state.cwd, "package.json");
    if (isFile(manifest)) {
      const scripts = JSON.parse(readFileSync(manifest, "utf8")).scripts ?? {};
      const args = words.slice(npm + 1);
      const at = args.findIndex((a) => Object.hasOwn(scripts, a));
      if (at >= 0) {
        const extra = args.slice(at + 1).filter((a) => a !== "--");
        for (const script of [`pre${args[at]}`, args[at], `post${args[at]}`]) {
          if (scripts[script]) {
            const suffix = script === args[at] ? ` ${extra.join(" ")}` : "";
            recurse(scripts[script] + suffix, false);
          }
        }
      }
    }
  }

  // Shell scripts, run directly or through a shell.
  const runsScript =
    /^(bash|sh|zsh|dash|source|\.|powershell|pwsh|cmd|call)$/.test(names[0]);
  words.forEach((word, i) => {
    if ((i > 0 && !runsScript) || !/\.(sh|bash|ps1|cmd|bat)$/i.test(word))
      return;
    if (programName(word) === "sf" || programName(word) === "sfdx") return;
    const file = toPath(state.cwd, word);
    if (isFile(file))
      recurse(readFileSync(file, "utf8"), /\.(ps1|cmd|bat)$/i.test(word));
  });
}

// ---------------------------------------------------------------- asking the org

/** Queries the target org (or, if null, the default org for `cwd`) and blocks unless it is safe. */
function checkOrg(target, cwd) {
  const label = target === null ? "the default org" : `"${target}"`;
  if (target !== null && !/^[\w.@+!-][\w.@+! -]*$/.test(target)) {
    block(
      `can't tell which org ${label} is. Use a literal alias or username with --target-org.`
    );
  }
  const soql = "SELECT IsSandbox, OrganizationType FROM Organization LIMIT 1";
  const org = target === null ? "" : ` --target-org "${target}"`;

  return new Promise((resolve) => {
    // shell: true because sf is a .cmd file on Windows. The target is validated above.
    const child = spawn(`sf data query --query "${soql}" --json${org}`, {
      cwd,
      shell: true,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" }
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.on("error", () =>
      block(`couldn't run sf to check what kind of org ${label} is.`)
    );
    child.on("close", () => {
      let record;
      try {
        record = JSON.parse(output.slice(output.indexOf("{"))).result
          .records[0];
      } catch {
        // handled below
      }
      if (typeof record?.IsSandbox !== "boolean") {
        block(
          `couldn't confirm that ${label} is not production (the org query failed).`
        );
      }
      if (
        !record.IsSandbox &&
        record.OrganizationType !== "Developer Edition"
      ) {
        block(
          `${label} is a production org (${record.OrganizationType}, not a sandbox).`
        );
      }
      resolve();
    });
  });
}

// ---------------------------------------------------------------- entry point

function scanMcpTool(name, input, state) {
  const action = `${name.split("__").pop()} ${input.actionName ?? ""}`;
  const orgKey = [
    "usernameOrAlias",
    "targetOrg",
    "target_org",
    "username"
  ].find((key) => typeof input[key] === "string");
  const isSalesforce = orgKey || /salesforce|sf|metadata|sobject/i.test(name);
  if (!isSalesforce || !/deploy|install_?package/i.test(action)) return;
  if (input.checkOnly === true || input.dryRun === true) return;
  if (!orgKey) block("this MCP deploy doesn't say which org it targets.");
  state.deploys.push(input[orgKey]);
}

async function main() {
  const event = JSON.parse(readFileSync(0, "utf8").replace(/^\uFEFF/, ""));
  const input = event.tool_input ?? {};
  const cwd = event.cwd || process.cwd();
  const state = {
    cwd,
    dirs: new Set([cwd]),
    unknownDir: false,
    changesOrgConfig: false,
    deploys: []
  };

  if (event.tool_name.startsWith("mcp__"))
    scanMcpTool(event.tool_name, input, state);
  else if (typeof input.command === "string") {
    scan(input.command, event.tool_name === "PowerShell", state);
  }
  if (!state.deploys.length) return;

  if (state.changesOrgConfig || ORG_ENV_VARS.test(input.command ?? "")) {
    block(
      "the command changes org settings and deploys in one step, so the target can't be checked " +
        "beforehand. Run the deploy as its own command with --target-org."
    );
  }

  for (const target of new Set(state.deploys)) {
    if (target !== null) await checkOrg(target, cwd);
    else if (state.unknownDir) {
      block(
        "the default org depends on the folder, which can't be determined. Add --target-org."
      );
    } else {
      for (const dir of state.dirs) await checkOrg(null, dir);
    }
  }
}

setTimeout(
  () =>
    block("checking the target org took too long, so it couldn't be verified."),
  TIME_LIMIT_MS
).unref();

main().then(
  () => process.exit(0),
  (error) =>
    block(
      `the hook failed (${error.message}), so the call was stopped to be safe.`
    )
);
