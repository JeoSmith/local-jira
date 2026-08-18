import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { startServer, type RunningServer } from "../../src/server/http.ts";

const CLI = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
const PASSWORD = "correct horse battery";

interface Session {
  server: RunningServer;
  admin: string;
  member: string;
  repo: string;
  board: string;
}

function git(cwd: string, args: string[]): void {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  }
}

function cli(cwd: string, args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
}

async function makeSession(t: { after: (fn: () => void) => void }): Promise<Session> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "localjira-project-")));
  const repo = path.join(root, "code");
  fs.mkdirSync(repo);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  git(repo, ["init", "--initial-branch=main"]);
  git(repo, ["config", "user.email", "p@example.com"]);
  git(repo, ["config", "user.name", "Project"]);
  fs.writeFileSync(path.join(repo, "README.md"), "# code\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "initial"]);

  cli(repo, ["init", "--project-key", "LJ", "--project-name", "L", "--timezone", "Asia/Seoul"]);
  cli(repo, ["admin", "create", "--id", "owner", "--name", "오너", "--password", PASSWORD]);
  cli(repo, [
    "admin", "create", "--id", "mem", "--name", "멤버", "--password", PASSWORD, "--role", "member",
  ]);

  const session = { repo, board: path.join(repo, ".localjira") } as Session;
  session.server = await startServer({ cwd: repo, port: 0, watch: false });
  t.after(() => session.server.close());

  const signIn = async (id: string): Promise<string> => {
    const login = await fetch(`${session.server.url}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, password: PASSWORD }),
    });
    assert.equal(login.status, 200, `${id} could not sign in`);
    return (login.headers.get("set-cookie") ?? "").split(";")[0];
  };
  session.admin = await signIn("owner");
  session.member = await signIn("mem");
  return session;
}

async function call(
  session: Session,
  method: string,
  route: string,
  options: { body?: unknown; as?: string; ifMatch?: string } = {},
) {
  const response = await fetch(`${session.server.url}${route}`, {
    method,
    headers: {
      "content-type": "application/json",
      cookie: options.as ?? session.admin,
      ...(options.ifMatch === undefined ? {} : { "if-match": options.ifMatch }),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return {
    status: response.status,
    etag: response.headers.get("etag"),
    json: text ? (JSON.parse(text) as Record<string, never>) : ({} as Record<string, never>),
  };
}

test("a project registered on a running board becomes usable immediately", async (t) => {
  const session = await makeSession(t);

  const created = await call(session, "POST", "/projects", {
    body: { key: "ORC", name: "ORCEVOLVES" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.key as unknown as string, "ORC");
  // Inherited rather than asked for again: a second project on a one-person
  // board is almost never in a different timezone from the first.
  assert.equal(created.json.timezone as unknown as string, "Asia/Seoul");

  const file = path.join(session.board, "projects", "ORC.yaml");
  assert.ok(fs.existsSync(file), "the project file was not written");

  // The point of the feature: work can go in without a restart or a reindex.
  const issue = await call(session, "POST", "/issues", {
    body: { project: "ORC", type: "task", title: "첫 이슈" },
  });
  assert.equal(issue.status, 201, JSON.stringify(issue.json));
  assert.equal(issue.json.key as unknown as string, "ORC-1");

  const sprint = await call(session, "POST", "/projects/ORC/sprints", {
    body: {
      name: "Cycle 01",
      start_at: "2026-08-03T09:00:00+09:00",
      end_at: "2026-08-17T18:00:00+09:00",
    },
  });
  assert.equal(sprint.status, 201, JSON.stringify(sprint.json));
  assert.equal(sprint.json.id as unknown as string, "ORC-S1");
});

test("the listing counts what is in each project, not just its name", async (t) => {
  const session = await makeSession(t);
  await call(session, "POST", "/projects", { body: { key: "ORC", name: "ORCEVOLVES" } });
  await call(session, "POST", "/issues", {
    body: { project: "ORC", type: "task", title: "미완료로 남을 것" },
  });
  const done = await call(session, "POST", "/issues", {
    body: { project: "ORC", type: "task", title: "완료될 것" },
  });
  // The real path, one step at a time — BACKLOG does not reach DONE directly
  // (transition.ts). Asserted at every step: an unchecked transition that
  // silently failed is what made this test pass while counting nothing.
  let etag = done.etag!;
  for (const to of ["TODO", "IN_PROGRESS", "IN_REVIEW", "DONE"]) {
    const moved = await call(session, "POST", `/issues/${done.json.key}/transitions`, {
      body: { to },
      // r10: a transition is a write, so it carries the version it is acting on.
      ifMatch: etag,
    });
    assert.equal(moved.status, 200, `${to}: ${JSON.stringify(moved.json)}`);
    etag = moved.etag!;
  }

  const listed = await call(session, "GET", "/projects");
  assert.equal(listed.status, 200);
  const projects = listed.json.projects as unknown as Array<Record<string, unknown>>;
  const orc = projects.find((project) => project.key === "ORC")!;
  assert.equal(orc.issues, 2);
  // The number that matters on a picker: two issues, one of them still to do.
  assert.equal(orc.open, 1);

  // An empty project is still listed. Deriving the list from the issues that
  // exist is what made a new project invisible in its own picker, so its first
  // issue could never be created (the bug this story exists to close).
  await call(session, "POST", "/projects", { body: { key: "EMPTY", name: "빈 것" } });
  const again = await call(session, "GET", "/projects");
  const keys = (again.json.projects as unknown as Array<{ key: string }>).map((p) => p.key);
  assert.deepEqual(keys, ["EMPTY", "LJ", "ORC"]);
});

test("a project key that would be permanent is refused before it is written", async (t) => {
  const session = await makeSession(t);

  const cases: Array<[string, Record<string, unknown>, number, string]> = [
    ["lowercase", { key: "orc", name: "n" }, 400, "E_INVALID_PROJECT_KEY"],
    ["too long", { key: "ABCDEFGHIJK", name: "n" }, 400, "E_INVALID_PROJECT_KEY"],
    ["leading digit", { key: "1ORC", name: "n" }, 400, "E_INVALID_PROJECT_KEY"],
    ["one character", { key: "O", name: "n" }, 400, "E_INVALID_PROJECT_KEY"],
    ["blank name", { key: "ORC", name: "   " }, 400, "E_INVALID_PROJECT_NAME"],
    ["unknown timezone", { key: "ORC", name: "n", timezone: "Mars/Olympus" }, 400,
      "E_INVALID_TIMEZONE"],
    ["duplicate", { key: "LJ", name: "n" }, 409, "E_KEY_COLLISION"],
  ];

  for (const [what, body, status, code] of cases) {
    const response = await call(session, "POST", "/projects", { body });
    assert.equal(response.status, status, `${what}: ${JSON.stringify(response.json)}`);
    assert.equal(
      (response.json.error as unknown as { code: string }).code,
      code,
      `${what} produced the wrong code`,
    );
  }

  // Nothing partial survived any of the refusals.
  const listed = await call(session, "GET", "/projects");
  const keys = (listed.json.projects as unknown as Array<{ key: string }>).map((p) => p.key);
  assert.deepEqual(keys, ["LJ"], "a refused request still left a project behind");
  assert.equal(
    fs.readdirSync(path.join(session.board, "projects")).sort().join(","),
    "LJ.yaml",
  );
});

test("only an admin may mint a project key", async (t) => {
  const session = await makeSession(t);

  const refused = await call(session, "POST", "/projects", {
    body: { key: "ORC", name: "ORCEVOLVES" },
    as: session.member,
  });
  assert.equal(refused.status, 403, JSON.stringify(refused.json));
  assert.equal((refused.json.error as unknown as { code: string }).code, "E_FORBIDDEN");
  assert.ok(
    !fs.existsSync(path.join(session.board, "projects", "ORC.yaml")),
    "a refused request wrote the file anyway",
  );

  // Reading is not the restricted half: a member has to be able to pick a
  // project in order to work in one.
  const listed = await call(session, "GET", "/projects", { as: session.member });
  assert.equal(listed.status, 200);
});

test("a project file dropped in by hand is adopted, not overwritten", async (t) => {
  const session = await makeSession(t);
  await session.server.close();

  // r08b: the filesystem is the source of truth and a rescan is authoritative.
  // Writing over this would destroy work the board never got to index.
  const target = path.join(session.board, "projects", "ORC.yaml");
  fs.writeFileSync(
    target,
    "schema_version: 1\nkey: ORC\nname: 손으로 넣은 것\ntimezone: Asia/Seoul\n" +
      "estimation_unit: story_points\ncreated_at: 2026-08-18T05:00:00Z\n",
  );
  const reconciled = cli(session.repo, ["index", "reconcile", "--json"]);
  assert.equal(reconciled.status, 0, reconciled.stderr);

  const listed = cli(session.repo, ["project", "list", "--json"]);
  const projects = JSON.parse(listed.stdout) as Array<{ key: string; name: string }>;
  assert.deepEqual(projects.map((p) => p.key), ["LJ", "ORC"]);
  assert.equal(
    projects.find((p) => p.key === "ORC")!.name,
    "손으로 넣은 것",
    "the hand-written name was replaced",
  );
});
