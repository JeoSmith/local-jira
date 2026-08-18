import fs from "node:fs";
import path from "node:path";

import type { BoardHandle, WritableBoard } from "../storage/board.ts";
import {
  validateProjectKey,
  validateProjectName,
  validateTimezone,
  BootstrapInputError,
} from "../bootstrap/input.ts";
import { renderProjectYaml } from "../bootstrap/scaffold.ts";
import { buildEvent } from "./events.ts";
import { IssueError, timestamp, type Actor } from "./issue.ts";

export interface ProjectInput {
  key: string;
  name: string;
  timezone?: string;
}

export interface ProjectSummary {
  key: string;
  name: string | null;
  timezone: string | null;
  estimationUnit: string | null;
  path: string;
  etag: string;
  /** Issue counts, so the picker can say what is actually in there. */
  issues: number;
  open: number;
  /** The one ACTIVE sprint, when there is exactly one. */
  activeSprint: { id: string; name: string | null } | null;
}

export function projectYamlPath(key: string): string {
  return `projects/${key}.yaml`;
}

/**
 * Every project on the board, with enough context to choose between them.
 *
 * The counts are computed here rather than left to the caller because the
 * project picker's whole job is answering "which one am I looking for", and a
 * list of bare keys does not answer it. `state = 'OK'` throughout: a
 * quarantined issue is not work anybody can act on, so counting it would
 * overstate what the board holds (r11a).
 */
export function listProjects(board: BoardHandle): ProjectSummary[] {
  const rows = board.db
    .prepare(
      `SELECT key, name, timezone, estimation_unit, path, etag
         FROM projects ORDER BY key`,
    )
    .all() as Array<Record<string, string | null>>;

  return rows.map((row) => {
    const key = String(row.key);
    const counts = board.db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status NOT IN ('DONE','CANCELLED') THEN 1 ELSE 0 END) AS open
           FROM issues WHERE project = ? AND state = 'OK'`,
      )
      .get(key) as { total: number; open: number | null };

    // Exactly one, or none. Two ACTIVE sprints is a rule violation the board
    // refuses to resolve on its own (PRD §5.2), and naming one of them here
    // would quietly pick a winner the rest of the product will not honour.
    const active = board.db
      .prepare(
        `SELECT id, name FROM sprints
          WHERE project = ? AND state = 'OK' AND status = 'ACTIVE'`,
      )
      .all(key) as Array<{ id: string; name: string | null }>;

    return {
      key,
      name: row.name,
      timezone: row.timezone,
      estimationUnit: row.estimation_unit,
      path: String(row.path),
      etag: String(row.etag),
      issues: counts.total,
      open: counts.open ?? 0,
      activeSprint: active.length === 1 ? active[0] : null,
    };
  });
}

export function findProject(board: BoardHandle, key: string): ProjectSummary | null {
  return listProjects(board).find((project) => project.key === key) ?? null;
}

/**
 * Registers a project on an existing board.
 *
 * This is the gap `init` left open: bootstrap writes the first project and
 * then refuses to write a second one, pointing at an API that did not exist
 * (bootstrap/execute.ts). The storage layer already indexes any
 * `projects/*.yaml`, so the work here is validation, a file, and an event —
 * not a new shape of record.
 */
export async function createProject(
  writable: WritableBoard,
  input: ProjectInput,
  actor: Actor,
): Promise<ProjectSummary> {
  const board = writable.board;

  let key: string;
  let name: string;
  let timezone: string;
  try {
    key = validateProjectKey(input.key);
    name = validateProjectName(input.name);
    // The board's own timezone is the default, so a second project on a
    // one-person board does not need the question asked again.
    timezone = validateTimezone(input.timezone ?? boardTimezone(board));
  } catch (error) {
    if (error instanceof BootstrapInputError) {
      // Re-raised as an IssueError so the HTTP layer maps it to 400 the same
      // way every other bad field does, rather than escaping as a 500.
      throw new IssueError(error.code, error.message);
    }
    throw error;
  }

  if (findProject(board, key) !== null) {
    throw new IssueError(
      "E_KEY_COLLISION",
      `Project "${key}" already exists on this board.`,
      `Existing projects: ${listProjects(board).map((p) => p.key).join(", ")}`,
    );
  }

  const relative = projectYamlPath(key);
  const absolute = path.join(board.boardRoot, relative);
  // The index and the filesystem can disagree — an untracked file dropped in
  // by hand is exactly the case r08b exists for. Writing over it would destroy
  // work the board never got a chance to index.
  if (fs.existsSync(absolute)) {
    throw new IssueError(
      "E_KEY_COLLISION",
      `${relative} already exists on disk.`,
      "Run `localjira index reconcile` to pick it up instead of creating it again.",
    );
  }

  const now = timestamp(timezone);
  const contents = renderProjectYaml(
    { projectKey: key, projectName: name, timezone },
    now,
  );

  await writable.writer.write({
    kind: "create",
    targetPath: relative,
    contents,
    expectedHash: null,
    event: buildEvent(board.localDirectory, {
      verb: "project.created",
      targetKind: "project",
      targetUid: key,
      actor,
      after: { key, name, timezone },
      at: now,
    }),
    actorId: actor.id,
    actorKind: actor.kind,
  });

  const created = findProject(board, key);
  if (created === null) {
    throw new IssueError(
      "E_KEY_COLLISION",
      `${key} was written but could not be read back.`,
    );
  }
  return created;
}

/** The first project's timezone, which is the board's in practice. */
function boardTimezone(board: BoardHandle): string {
  const row = board.db
    .prepare(
      `SELECT timezone FROM projects
        WHERE key = (SELECT v FROM board_config WHERE k = 'default_project')`,
    )
    .get() as { timezone?: string } | undefined;

  const fallback = board.db
    .prepare("SELECT timezone FROM projects WHERE timezone IS NOT NULL ORDER BY key")
    .get() as { timezone?: string } | undefined;

  return row?.timezone ?? fallback?.timezone ?? "UTC";
}
