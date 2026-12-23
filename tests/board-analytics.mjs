import assert from "node:assert/strict";
import { dueWhere } from "../src/modules/task/task-query.ts";

export async function checkBoardAnalytics(db, { admin, edit, read, owner, member, viewer, root, b }) {
  const { id: workspaceId } = await db.workspace.create({
    data: { name: "Reports", slug: "reports", taskPrefix: "REP", counter: { create: {} }, members: { create: [
      { userId: owner, role: "OWNER" }, { userId: member, role: "MEMBER" },
    ] } },
  });
  const scope = client => (method, path, body, status = 200) =>
    client(method, path, body, status, workspaceId);
  const asOwner = scope(admin);
  const asMember = scope(edit);
  const asViewer = scope(read);
  const createBoard = async name => (await asOwner("POST", "/boards", { name }, 201)).board;
  const board = await createBoard("Reports");
  const [todo, progress, done] = board.columns;
  const path = "/boards/" + board.id;
  const analytics = path + "/analytics";
  const tasks = path + "/tasks";
  const summary = query => asViewer("GET", analytics + (query ? "?" + query : ""));
  const day = 86400000;
  const now = new Date();
  const date = days => new Date(now.getTime() + days * day).toISOString();

  assert.equal((await fetch(root + "/workspaces/" + workspaceId + analytics)).status, 401);
  await asViewer("GET","/analytics",undefined,404);
  await asViewer("GET", analytics, undefined, 404);
  await asViewer("GET", tasks, undefined, 404);
  await asOwner("GET", "/boards/" + b + "/analytics", undefined, 404);
  await db.workspaceMember.create({ data: { workspaceId, userId: viewer, role: "VIEWER" } });
  const trends = analytics + "/completion-trends";
  const workspace = () => asViewer("GET","/analytics");
  assert.equal((await workspace()).summary.completionPercentage,0);
  const empty = await summary();
  assert.equal(empty.summary.totalTasks, 0);
  assert.equal(empty.summary.completionPercentage, 0);
  assert.deepEqual(empty.columns.map(c => c.taskCount), [0, 0, 0]);
  assert.deepEqual(empty.priority, { LOW: 0, MEDIUM: 0, HIGH: 0, URGENT: 0 });
  assert.deepEqual(empty.assigneeWorkload, []);

  const released = await asOwner("POST", path + "/columns", { name:"Released", category:"DONE" }, 201);
  const label = await asOwner("POST", "/labels", { name:"Bug", color:"#CC0000" }, 201);
  const create = (title, columnId, fields) =>
    asOwner("POST", tasks, { title, columnId, ...fields }, 201);

  // Insert out of display order. Both DONE columns count even with past or future due dates.
  const shipped = await create("Release", released.id, { estimatedHours:1.5, dueDate:date(-1) });
  const closed = await create("Closed", done.id, { priority:"LOW", dueDate:date(1), assigneeId:member });
  const past = await create("Fix 50% error", todo.id, {
    estimatedHours:2.5, assigneeId:member, priority:"URGENT", labelId:label.id, dueDate:date(-1),
  });
  const undated = await create("Backlog", todo.id, { description:"ERROR_CASE" });
  const soon = await create("Review", progress.id, {
    estimatedHours:0.25, priority:"HIGH", dueDate:date(1), labelId:label.id,
  });
  const far = await create("Later", progress.id, {
    estimatedHours:4, assigneeId:member, dueDate:date(8),
  });

  const trend = await asViewer("GET",trends);
  assert.equal(trend.days.length,7);
  assert.equal(trend.totalCompletionEvents,2);
  assert.equal(trend.days[0].completionEvents,0);
  const rollup = await workspace();
  assert.equal(rollup.summary.remainingEstimatedHours,6.75);
  assert.equal(rollup.summary.overdueTasks,1);
  assert.equal(rollup.summary.upcomingTasks,1);
  assert.equal(rollup.summary.completionPercentage,33.33);
  const report = await summary();
  assert.deepEqual(report.workflow, { TODO:2, IN_PROGRESS:2, DONE:2 });
  assert.deepEqual(report.priority, { LOW:1, MEDIUM:3, HIGH:1, URGENT:1 });
  assert.deepEqual(report.columns.map(c => c.taskCount), [2,2,1,1]);
  assert.deepEqual(report.summary, {
    totalTasks:6, openTasks:4, completedTasks:2, completionPercentage:33.33,
    unassignedTasks:3, overdueTasks:1, upcomingTasks:1,
  });
  assert.deepEqual(report.estimation, {
    totalEstimatedHours:8.25, remainingEstimatedHours:6.75, completedEstimatedHours:1.5, unestimatedTasks:2,
  });
  const [worker] = report.assigneeWorkload;
  assert.equal(worker.userId, member);
  assert.equal(worker.remainingEstimatedHours, 6.5);
  assert.equal(worker.unestimatedTasks, 1);
  assert.equal(worker.overdueTasks, 1);
  assert.equal(report.unassignedWorkload.remainingEstimatedHours, 0.25);
  assert.equal(report.unassignedWorkload.unestimatedTasks, 1);
  assert.deepEqual((await asMember("GET",analytics)).summary, report.summary);

  for (const [query, matches] of [
    ["", [past,undated,soon,far,closed,shipped]],
    ["due=OVERDUE", [past]], ["due=UPCOMING", [soon]], ["due=NO_DUE_DATE", [undated]],
    ["due=OVERDUE,UPCOMING&priority=URGENT,HIGH", [past,soon]],
    ["category=DONE", [closed,shipped]],
    ["columnId="+progress.id, [soon,far]],
    ["priority=HIGH&priority=LOW", [soon,closed]],
    ["assigneeId="+member+"&category=TODO,IN_PROGRESS", [past,far]],
    ["unassigned=true&labelId="+label.id, [soon]],
    ["unassigned=false&labelIds="+label.id, [past]],
    ["search=error", [past,undated]], ["search=%25", [past]], ["search=_", [undated]],
    ["dueFrom="+date(1)+"&dueTo="+date(1), [soon,closed]],
    ["search=missing", []],
  ]) {
    const rows = await asViewer("GET", tasks + "?" + query);
    assert.deepEqual(rows.map(t=>t.id),matches.map(t=>t.id),query);
    const filtered = await summary(query);
    assert.equal(filtered.summary.totalTasks, rows.length, query);
    assert.equal(filtered.columns.length,4);
    assert.equal(filtered.estimation.totalEstimatedHours,rows.reduce((n,t)=>n+(t.estimatedHours??0),0));
  }
  for (const bad of ["unassigned=maybe","priority=OTHER","labelId=bad","due=BAD","category=REOPENED",
    "dueFrom="+date(2)+"&dueTo="+date(1),"dueTo=no","unknown=field","search=%20"]) {
    for (const route of [tasks,analytics]) await asViewer("GET",route+"?"+bad,undefined,400);
  }

  // Test exact inclusive and exclusive boundaries independently of the HTTP clock.
  const boundary = new Date("2030-01-01T00:00:00.000Z");
  const ids = [past,undated,soon,far].map(t=>t.id);
  for (const [idx,offset] of [-1,0,7*day,7*day+1].entries()) {
    await db.task.update({where:{id:ids[idx]},data:{dueDate:new Date(+boundary+offset)}});
  }
  for (const [kind,count] of [["TODAY",1],["OVERDUE",1],["UPCOMING",2]]) {
    assert.equal(await db.task.count({where:{id:{in:ids},...dueWhere(kind,boundary)}}),count);
  }
  await asMember("PATCH",tasks+"/"+closed.id+"/move",{targetColumnId:todo.id,position:0});
  assert.equal((await summary()).summary.completedTasks,1);
  await asOwner("GET",path+"/note");
  await asOwner("DELETE",path,undefined,409);
  await asOwner("DELETE",tasks+"/"+past.id);
  assert.equal(await db.notification.count({where:{entityId:past.id}}),0);
  assert.equal(await db.taskWatcher.count({where:{taskId:past.id}}),0);
  assert.equal(await db.notification.count({where:{workspaceId,entityId:null,activity:{entityId:past.id}}}),1);
  assert.ok(await db.activityLog.count({where:{entityId:past.id,action:"TASK_DELETED"}}));
  assert.equal((await summary()).summary.totalTasks,5);

  await asMember("PATCH",tasks+"/"+closed.id+"/move",{targetColumnId:done.id,position:0});
  await asMember("PATCH",tasks+"/"+closed.id+"/move",{targetColumnId:released.id,position:0});
  assert.equal((await asViewer("GET",trends)).totalCompletionEvents,3);
  const other = await createBoard("Other");
  const otherTask = await asOwner("POST","/boards/"+other.id+"/tasks",{
    columnId:other.columns[0].id,title:"Keep",assigneeId:member,labelId:label.id,
  },201);
  const combined = await workspace();
  assert.equal(combined.activeBoardCount,2);
  assert.equal(combined.summary.totalTasks,6);
  assert.equal(combined.assigneeWorkload[0].totalTasks,3);
  await asOwner("PATCH",path+"/archive");
  assert.equal((await workspace()).summary.totalTasks,1);
  await asViewer("GET",trends,undefined,404);
  await asViewer("GET",analytics,undefined,404);
  await asViewer("GET",tasks,undefined,404);
  await asOwner("PATCH",path+"/restore");
  assert.equal((await summary()).summary.totalTasks,5);
  await db.workspaceMember.update({
    where:{userId_workspaceId:{userId:member,workspaceId}}, data:{role:"ADMIN"},
  });
  assert.equal((await asMember("GET",analytics)).summary.totalTasks,5);
  await asMember("PATCH",path+"/archive");
  await asMember("DELETE",path,undefined,403);
  await asOwner("DELETE",path);
  await asOwner("GET",analytics,undefined,404);
  for (const model of [db.task,db.boardColumn,db.boardNote]) {
    assert.equal(await model.count({where:{boardId:board.id}}),0);
  }
  assert.equal(await db.taskWatcher.count({where:{taskId:closed.id}}),0);
  assert.ok(await db.activityLog.count({where:{boardId:board.id,action:"TASK_MOVED"}}));
  assert.equal(await db.notification.count({where:{workspaceId,NOT:{entityId:otherTask.id}}}),0);
  assert.equal(await db.notification.count({where:{workspaceId}}),1);
  assert.equal(await db.label.count({where:{workspaceId}}),1);
  assert.equal(await db.task.count({where:{id:otherTask.id}}),1);

  await asOwner("GET","/boards/"+other.id+"/note");
  await asMember("DELETE","",undefined,403);
  await asOwner("DELETE","");
  for (const model of [db.workspaceMember,db.label,db.activityLog,db.notification,db.board,db.boardNote]) {
    assert.equal(await model.count({where:{workspaceId}}),0);
  }
  assert.equal(await db.taskWatcher.count({where:{taskId:otherTask.id}}),0);
  assert.equal(await db.user.count({where:{id:{in:[owner,member,viewer]}}}),3);
  assert.equal(await db.board.count({where:{id:b}}),1);
  console.log("Phase 4C–4E lifecycle, filters, access control and analytics passed");
}
