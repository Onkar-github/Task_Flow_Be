// Run with node --env-file=.env --import tsx tests/workflow.mjs
// Only the disposable database receives migrations and fixture writes.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { Client } from "pg";

const url = new URL(process.env.DATABASE_URL);
const admin = new Client({ connectionString: url.href });
const db = "workflow_test_" + randomUUID().replaceAll("-", "");
await admin.connect();
await admin.query("CREATE DATABASE " + db);
url.pathname = "/" + db;
url.searchParams.delete("database");
process.env.DATABASE_URL = url.href;
const sql = new Client({ connectionString: url.href });
let prisma;
try {
  await sql.connect();
  assert.equal((await sql.query("SELECT current_database() AS db")).rows[0].db, db);
  const migrations = readdirSync("prisma/migrations").filter(d => /^\d/.test(d)).sort();
  const apply = dir => sql.query(readFileSync("prisma/migrations/" + dir + "/migration.sql", "utf8"));
  for (const dir of migrations) {
    if (dir === "20261218000000_workflow_categories") {
      await sql.query(`
        INSERT INTO "User"(id,name,email,"passwordHash","updatedAt")
          VALUES(gen_random_uuid(),'Onkar','test@example.org','unused',now());
        INSERT INTO "Workspace"(id,name,slug,"updatedAt") VALUES(gen_random_uuid(),'Tests','test',now());
        INSERT INTO "Board"(id,name,"workspaceId","createdById","updatedAt","archivedAt")
          SELECT gen_random_uuid(),v.name,w.id,u.id,now(),v.archived
          FROM "User" u CROSS JOIN "Workspace" w CROSS JOIN
          (VALUES ('Engineering tst project',null),('Empty',null),('Archived',now())) v(name,archived);
        INSERT INTO "BoardColumn"(id,name,"boardId","updatedAt")
          SELECT gen_random_uuid(),v.name,b.id,now() FROM "Board" b CROSS JOIN
          (VALUES ('To Do'),('In Progress'),('Done'),('QA Test'),('QA Done final'),('Unknown')) v(name)
          WHERE b.name='Engineering tst project';
      `);
      await assert.rejects(apply(dir), /unmapped/);
      await sql.query("ROLLBACK");
      await sql.query(`DELETE FROM "BoardColumn" WHERE name='Unknown'`);
    }
    if (dir === "20261218010000_task_details") {
      await sql.query(`
        INSERT INTO "WorkspaceMember"(id,"workspaceId","userId",role)
          SELECT gen_random_uuid(),w.id,u.id,'OWNER' FROM "Workspace" w CROSS JOIN "User" u;
        INSERT INTO "Task"(id,title,"columnId","boardId","createdById","assigneeId","updatedAt")
          SELECT gen_random_uuid(),'Legacy',c.id,c."boardId",u.id,u.id,now()
          FROM "BoardColumn" c CROSS JOIN "User" u WHERE c.name='QA Test';
      `);
    }
    if (dir === "20261219000000_notification_targets") {
      await sql.query(`
        INSERT INTO "Notification"(id, "workspaceId","recipientId",type,title,message,"entityType","entityId")
          SELECT gen_random_uuid(),w.id,u.id,'TASK_ASSIGNED','Migration test','Legacy','TASK',v.id
          FROM "Workspace" w CROSS JOIN "User" u
          CROSS JOIN (SELECT id FROM "Task" UNION ALL SELECT gen_random_uuid()) v;
      `);
    }
    await apply(dir);
    if (dir === "20261219000000_notification_targets") {
      const kept = await sql.query('SELECT n."entityId" = t.id AS valid FROM "Notification" n CROSS JOIN "Task" t');
      assert.deepEqual(kept.rows,[{ valid: true }]);
    }
    if (dir === "20261218010000_task_details") {
      assert.equal((await sql.query('SELECT * FROM "TaskWatcher"')).rowCount,1);
    }
  }
  ({ prisma } = await import("../src/config/database.ts"));
  const { createBoard } = await import("../src/modules/board/board.service.ts");
  const columns = await import("../src/modules/column/column.service.ts");
  const tasks = await import("../src/modules/task/task.service.ts");
  const { getTaskActivity } = await import("../src/modules/activity/activity.service.ts");
  const { createColumnSchema } = await import("../src/modules/column/column.validation.ts");
  assert.equal(createColumnSchema.safeParse({ name: "QA" }).success, false);
  assert.equal(await prisma.boardColumn.count(), 11);
  assert.equal(await prisma.board.count({ where: { archivedAt: { not: null } } }), 1);
  for (const board of await prisma.board.findMany({ include: { columns: true } })) {
    assert.equal(new Set(board.columns.map(c => c.category)).size, 3);
    for (const c of board.columns.filter(c => c.name.startsWith("QA"))) {
      assert.equal(c.category, c.name === "QA Test" ? "IN_PROGRESS" : "DONE");
    }
  }
  assert.equal((await prisma.task.findFirstOrThrow()).taskKey, "TES-1");
  const { id: w } = await prisma.workspace.findFirstOrThrow();
  const { id: owner } = await prisma.user.findFirstOrThrow();
  const user = name => prisma.user.create({ data: { name, email: name.toLowerCase()+"@example.org", passwordHash: "unused" } });
  const { id: member } = await user("Rahul");
  const { id: viewer } = await user("Viewer");
  await prisma.workspaceMember.createMany({ data: [
    { workspaceId:w, userId:member, role:"MEMBER" },
    { workspaceId:w, userId:viewer, role:"VIEWER" },
  ] });
  const { id:b, columns:[todo, progress, done] } = await createBoard(w, owner, { name:"Workflow" });
  const add = (name,category) => columns.createColumn(w,b,owner,{name,category});
  const remove = id => columns.deleteColumn(w,b,id,owner);
  const change = (id,category) => columns.updateColumn(w,b,id,owner,{category});
  await assert.rejects(remove(todo.id), /retain/);
  await assert.rejects(change(done.id,"TODO"), /retain/);
  const extra = await add("Released","DONE");
  const task = await tasks.createTask(w,b,owner,{ title:"Check", columnId:todo.id, assigneeId:member });
  await assert.rejects(remove(todo.id), /Move all/);
  await assert.rejects(change(todo.id,"DONE"), /Move all/);
  assert.equal(task.taskKey, "TES-2");
  const move = (dest,actor=owner) => tasks.moveTask(w,b,task.id,actor,{targetColumnId:dest.id,position:0});
  await assert.rejects(move(done,viewer));
  await move(progress);
  const completed = await move(done);
  assert.ok(completed.completedAt);
  assert.deepEqual((await move(extra)).completedAt,completed.completedAt);
  await move(extra);
  assert.equal((await move(todo)).completedAt,null);
  await move(done);
  await move(progress);
  const history = await getTaskActivity(w,b,task.id,viewer,{limit:50});
  const events = history.items.map(i=>i.metadata);
  assert.ok(events.every(m=>m.taskKey==="TES-2" && m.taskTitle==="Check"));
  const oldMove=history.items.find(e=>e.metadata.transition==="MOVED" && e.metadata.previousColumnId===todo.id);
  const {taskKey,taskTitle,...oldFields}=oldMove.metadata;
  await prisma.activityLog.update({where:{id:oldMove.id},data:{metadata:oldFields}});
  const {getBoardActivity}=await import("../src/modules/activity/activity.service.ts");
  const oldPage=await getBoardActivity(w,b,viewer,{limit:50});
  const recovered=oldPage.items.find(e=>e.id===oldMove.id).metadata;
  assert.equal(recovered.taskTitle,"Check");
  assert.equal(recovered.taskKey,"TES-2");
  assert.equal(recovered.previousColumnName,todo.name);
  assert.equal(events.filter(e=>e.transition==="REOPENED").length,2);
  assert.equal(events.filter(e=>e.completionEvent).length,2);
  assert.equal(events.filter(e=>e.transition==="MOVED").length,2);
  assert.ok(history.items.some(e=>e.actor.name==="Onkar" && e.metadata.newAssigneeName==="Rahul"));
  const direct = await tasks.createTask(w,b,owner,{title:"Ready",columnId:done.id});
  assert.ok(direct.completedAt);
  assert.ok((await getTaskActivity(w,b,direct.id,owner,{limit:10})).items[0].metadata.completionEvent);
  await prisma.user.update({where:{id:owner},data:{name:"Renamed owner"}});
  await prisma.user.update({where:{id:member},data:{name:"Renamed member"}});
  await columns.updateColumn(w,b,extra.id,owner,{name:"Published"});
  const snapshots = (await getTaskActivity(w,b,task.id,viewer,{limit:50})).items;
  assert.ok(snapshots.some(e=>e.metadata.actorName==="Onkar" && e.metadata.newAssigneeName==="Rahul"));
  assert.ok(snapshots.some(e=>e.metadata.previousColumnName==="Released"));
  await prisma.activityLog.update({
    where:{id:snapshots.find(e=>e.action==="TASK_ASSIGNED").id},
    data:{metadata:{newAssigneeId:member}},
  });
  const legacy = await getTaskActivity(w,b,task.id,viewer,{limit:50});
  assert.ok(legacy.items.some(e=>e.metadata.newAssigneeName==="Renamed member"&&e.metadata.taskKey===task.taskKey));
  await change(extra.id,"TODO");
  const race = await Promise.allSettled([remove(todo.id),change(extra.id,"IN_PROGRESS")]);
  assert.equal(race.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(await prisma.boardColumn.count({where:{boardId:b,category:"TODO"}}),1);
  const { testAi } = await import("./ai.mjs");
  await testAi(prisma,w,b,owner,viewer);
  const { checkDetails } = await import("./task-details.mjs");
  await checkDetails(prisma,w,b,owner,member,viewer,progress,done);
  const spaces = await import("../src/modules/workspace/workspace.service.ts");
  const team = await spaces.createWorkspace({ name:"AI Task Flow", taskPrefix:"ATF" }, owner);
  await assert.rejects(spaces.createWorkspace({ name:"Another", taskPrefix:"ATF" }, owner), /ATF2/);
  const boardsForKeys = await Promise.all(["First","Second"].map(name => createBoard(team.id,owner,{name})));
  const created = await Promise.all(boardsForKeys.map(board =>
    tasks.createTask(team.id,board.id,owner,{title:"Same title",columnId:board.columns[0].id})));
  assert.deepEqual(created.map(t=>t.taskKey).sort(),["ATF-1","ATF-2"]);
  await spaces.updateWorkspace(team.id,owner,{name:"Renamed"});
  const found = await tasks.getBoardTasks(team.id,boardsForKeys[0].id,owner,{search:created[0].taskKey.toLowerCase()});
  assert.equal(found[0].id,created[0].id);
  assert.equal((await tasks.getBoardTasks(team.id,boardsForKeys[1].id,owner,{search:created[0].taskKey})).length,0);
  console.log("Workflow migration, permissions, transitions, history and concurrency passed");
} finally {
  await prisma?.$disconnect();
  await sql.end();
  await admin.query("DROP DATABASE " + db);
  await admin.end();
}
