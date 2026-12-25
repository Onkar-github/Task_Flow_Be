# Task Flow Be

Backend repository for **AI Task Flow**, a workspace-based task management SaaS (Jira-inspired) with collaborative Kanban, shared notes, and bounded AI assistance.

This repository is the API and realtime server. The UI lives in `Task_Flow_Web`. Shared product documentation is in the parent folder, outside Git: [`../docs/`](../docs/).

## Implementation status

The backend implements Phases 1–6.

## Setup and verification

Use Node.js 24, npm and PostgreSQL. Configure a local `.env` using `.env.example`, including a private session secret, database URL and allowed client origin.

```bash
npm ci
npx prisma generate
npm run typecheck
npm run test:phase4
npm run build
```

The Phase 4 suite creates and removes a disposable PostgreSQL database on the configured server. Use a development account with database creation privileges. Fixtures and migrations run only in the disposable database.

Before deployment, back up the target database and review the workflow mappings and the cleanup of orphaned notifications. The migration aborts on unrecognized columns or missing categories. Apply approved migrations with `npx prisma migrate deploy` before starting the updated code with `npm run dev` or `npm start` after building.

## AI features (Phase 5)

Apply the AI usage migration before enabling AI. Set AI_PROVIDER to disabled (default), stub (deterministic offline fixtures), or gemini. Gemini requires a server-only GEMINI_API_KEY and a GEMINI_MODEL identifier supporting structured JSON output. Missing credentials disable generation. Disabled or unavailable providers return 503.

Use POST with an authenticated session and X-CSRF-Token. Paths below are relative to /api/v1/workspaces/:workspaceId/boards/:boardId.

| Path | JSON body | Result |
| --- | --- | --- |
| /ai/task-draft | `{"prompt":"Fix sign-in errors on mobile"}` | Editable task and acceptance criteria |
| /tasks/:taskId/ai/breakdown | `{}` | Two to five independent suggestions |
| /ai/summary | `{}` | Overview, risks, next actions and calculated metrics |

All roles can request summaries. Only task editors can draft or break down work. Responses identify the provider. Review and edit the returned data.task or data.suggestions[i].task, then submit each approved task to the normal POST /tasks endpoint. Criteria are included in the description. No suggestion is saved automatically.

Live mode sends the prompt or selected task details plus available option names to Gemini for drafting or breakdown. Board summaries send aggregate metrics and up to 40 open task titles with temporary reference numbers. The server calculates risks and resolves suggestions to tasks on the board. Use stub mode for local demos without external calls. Default quotas are 10 per user and 50 per workspace in a rolling hour. Local limits return 429, invalid output 502 and timeout 504.

Run `npm test` to exercise the backend including mocked Gemini responses and concurrency checks in a disposable database. No provider credentials are needed.

## Board queries

Use an authenticated session. All four workspace roles can read active boards. Archived boards return 404.

```http
GET /api/v1/workspaces/:workspaceId/boards/:boardId/tasks?priority=HIGH,URGENT&due=OVERDUE
GET /api/v1/workspaces/:workspaceId/boards/:boardId/analytics?priority=HIGH,URGENT&due=OVERDUE
```

Both endpoints accept the same filters. Separate list values with commas or repeat a parameter. Values in one list match any entry. Different filters must all match. Invalid and unknown parameters return 400.

| Parameter | Accepted values |
| --- | --- |
| `assigneeId`, `columnId`, `labelId` | UUID lists. Use `labelIds` as an alternative to `labelId`. |
| `unassigned` | `true` selects unassigned tasks, `false` selects assigned tasks. Omit `assigneeId` with `true`. |
| `priority` | LOW, MEDIUM, HIGH, URGENT |
| `category` | TODO, IN_PROGRESS, DONE |
| `due` | OVERDUE, TODAY, UPCOMING, NO_DUE_DATE |
| `dueFrom`, `dueTo` | Inclusive ISO timestamps with time zone. Encode the plus sign in positive offsets as `%2B`. |
| `search` | Literal case-insensitive substring of title or description, 1–150 characters. |

TODAY covers the UTC calendar day. OVERDUE and UPCOMING exclude DONE and undated tasks. Upcoming includes the reference instant through exactly seven days later. A date range alone includes completed tasks.

Analytics returns `data.summary`, `workflow`, `columns`, `priority`, `assigneeWorkload`, `unassignedWorkload` and `estimation` with a common `asOf` timestamp. Completion is a percentage rounded to two decimals. Estimates use decimal hours with unestimated tasks counted separately. Workload includes assignees with matching tasks and a separate unassigned bucket.

## Extended analytics

All workspace roles can use both authenticated GET routes.

- `/api/v1/workspaces/:workspaceId/boards/:boardId/analytics/completion-trends` returns seven UTC calendar days through today, oldest first. Direct creation in DONE and every entry into DONE count once. Moves between DONE columns add nothing. Task deletion preserves events. Days with legacy records lacking workflow metadata carry `incompleteHistory: true`. Display those counts as partial.
- `/api/v1/workspaces/:workspaceId/analytics` returns activeBoardCount, summary, boards, assigneeWorkload and unassignedWorkload. Includes empty active boards. Completion percentage uses total completed tasks divided by total tasks. Hours include known estimates only.

## Engineering constraints

- Modular monolith: domain logic separate from HTTP handlers
- Validate inputs at API boundaries
- Enforce workspace and board authorization on every relevant HTTP and Socket.IO operation
- Persist database changes before publishing realtime events
- Do not expose AI provider keys to the frontend

## Documentation

Read before writing code:

1. This README
2. [`../docs/PRD.md`](../docs/PRD.md)
3. [`../docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md)
4. [`../docs/DECISIONS.md`](../docs/DECISIONS.md)
5. [`Task_Flow_Be_AGENTS.md`](./Task_Flow_Be_AGENTS.md)

## License

Not specified yet.


## Phase 7 task keys

Apply the reviewed migration 20261220000000_task_keys before running this version against an existing database. It assigns keys to existing tasks, including archived boards. Generate the matching client with `npx prisma generate`. The migration is transactional and locks Workspace and Task during backfill. Schedule the deployment accordingly.

POST /api/v1/workspaces accepts an optional taskPrefix, for example ENG. A taken explicit prefix returns 409 with an alternative. Task responses include taskKey. Use the existing board search parameter to find ENG-1 and keep using UUIDs in routes.

## Team standups

Before starting the updated backend, review pending migrations with `npx prisma migrate status`, apply them with `npx prisma migrate deploy` and run `npx prisma generate`. This release requires `20261224000000_team_standups`. The running API server checks for due reminders every 30 seconds. After a restart it can deliver missed reminders less than a day old.

Open **Standups → New group** as an owner or admin. Select active boards, participants, meeting days, local time and time zone. Participants can submit once the previous scheduled meeting time has passed. They can revise a submission later. The group roster determines who owes a submission. Board rows show relevant tasks and updates. People without board activity can still appear in the group's pending list.

The first recorded open-to-Done transition credits the assignee and estimate captured at completion. Later completions appear as rework. Older records without a snapshot remain unknown. Estimated hours measure completed task estimates, not time worked.

Use **Report blocker** to link a task to another board's prerequisite. When the prerequisite reaches Done, the team verifies the handoff and confirms resolution. Open blockers carry over. The dashboard refreshes every 20 seconds.

Shared submissions and published recaps are workspace-readable. The author, owners and admins can read private context. AI drafts use shared updates, group and board names, calculated totals, task keys and blocker details. They use the existing AI provider and quota. Review notes are public when saved. A manual recap can be saved without AI.

Meeting updates and recap revisions expire after 90 days. Resolved blockers expire 90 days after resolution. Deleting the workspace removes its standup records.
