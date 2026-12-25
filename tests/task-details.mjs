import { checkBoardAnalytics } from "./board-analytics.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import argon2 from "argon2";
import { randomUUID } from "node:crypto";
import app from "../src/app.ts";
import { env } from "../src/config/env.ts";
import { closeSessionPool } from "../src/config/session.ts";
import { removeWorkspaceMember } from "../src/modules/workspace/workspace.service.ts";
import { setRealtimeServer } from "../src/modules/realtime/realtime.service.ts";

export async function checkDetails(prisma, w, b, owner, member, viewer, progress, done) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const root = "http://127.0.0.1:" + server.address().port + "/api/v1";
    const origin = env.ALLOWED_ORIGINS[0];
    const password = randomUUID();
    const passwordHash = await argon2.hash(password);
    await prisma.user.updateMany({ where: { id: { in: [owner, member, viewer] } }, data: { passwordHash } });
    async function login(email) {
      const auth = await fetch(root + "/auth/login", {
        method: "POST", headers: { origin, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(auth.status, 200);
      const cookie = auth.headers.get("set-cookie").split(";")[0];
      const token = (await auth.json()).data.csrfToken;
      return async (method, path, body, expected = 200, workspace = w) => {
        const response = await fetch(root + "/workspaces/" + workspace + path, {
          method, headers: { origin, cookie, "X-CSRF-Token": token, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const json = await response.json();
        if (expected === 'race') return response.status;
        assert.equal(response.status, expected, method + " " + path + ": " + json.message);
        return json.data;
      };
    }
    const admin = await login("test@example.org");
    const edit = await login("rahul@example.org");
    const read = await login("viewer@example.org");
    const color = "#123ABC";
    await edit("POST", "/labels", { name:"Bug", color }, 403);
    const label = await admin("POST", "/labels", { name:"Bug", color }, 201);
    await admin("POST", "/labels", { name:"BUG", color }, 409);
    assert.equal((await read("GET", "/labels")).length, 1);
    const foreign = await prisma.label.create({ data: {
      workspace: { create: { name:"Other", slug:"other", taskPrefix:"OTH", counter:{create:{}} } }, name:"Bug", color,
    } });
    const base = "/boards/" + b + "/tasks";
    const input = { title:"Feature", columnId:progress.id, assigneeId:owner, labelId:label.id };
    for (const estimatedHours of [0, -1, 1.33]) {
      await admin("POST", base, { ...input, estimatedHours }, 400);
    }
    const task = await admin("POST", base, { ...input, estimatedHours:2.5 }, 201);
    const path = base + "/" + task.id;
    const { checkAiRoutes } = await import("./ai.mjs");
    await checkAiRoutes(prisma, admin, edit, read, b, task.id);
    const other=await prisma.board.create({data:{name:"AI",workspaceId:w,createdById:owner}});
    const upstream=await prisma.boardColumn.create({data:{boardId:other.id,name:"Doing",category:"IN_PROGRESS"}});
    const apiTask=await prisma.task.create({data:{boardId:other.id,columnId:upstream.id,taskKey:"MOCK-999",title:"API",createdById:owner}});
    const groupBody = { name:"Engineering", zone:"Asia/Kolkata", days:[0,1,2,3,4,5,6],
      time:"10:00", boards:[b,other.id], participants:[owner,member] };
    await read("POST","/standups/groups",groupBody,403);
    const group = await admin("POST","/standups/groups",groupBody,201);
    const session = await prisma.standupMeeting.findFirstOrThrow({where:{groupId:group.id},orderBy:{cutoff:"asc"}});
    const endpoint = "/standups?day="+session.day;
    assert.equal(session.cutoff.toISOString().slice(11,16),"04:30");
    const weekly=await admin("POST","/standups/groups",{...groupBody,name:"Monday",days:[1],reminders:false},201);
    const monday=await prisma.standupMeeting.findFirstOrThrow({where:{groupId:weekly.id}});
    assert.equal(monday.cutoff.getUTCDay(),1);
    assert.equal(monday.cutoff-monday.start,7*86400000);
    await edit("PUT","/standups/groups/"+weekly.id,{...groupBody,name:"Monday",days:[1],time:"11:00"},403);
    await admin("PUT","/standups/groups/"+weekly.id,{...groupBody,name:"Monday sync",days:[1],time:"11:00",reminders:false});
    const changed=await prisma.standupMeeting.findFirstOrThrow({where:{groupId:weekly.id,cutoff:{gt:new Date()}},orderBy:{cutoff:"asc"}});
    assert.equal(changed.cutoff.toISOString().slice(11,16),"05:30");
    await edit("DELETE","/standups/groups/"+weekly.id,undefined,403);
    await admin("DELETE","/standups/groups/"+weekly.id);
    assert.equal(await prisma.standupMeeting.count({where:{groupId:weekly.id}}),0);
    const update = {items:[{boardId:b,progress:"Worked on tests",plan:"Finish",blocker:""}],privateNote:"Private context",version:null};
    await edit("PUT","/standups/meetings/"+session.id,update);
    await edit("PUT","/standups/meetings/"+session.id,update,409);
    assert.doesNotMatch(JSON.stringify(await read("GET",endpoint)),/Private context/);
    assert.match(JSON.stringify(await admin("GET",endpoint)),/Private context/);
    const {aiInput,formatRecap}=await import("../src/modules/standup/report.ts");
    const report=await admin("GET",endpoint);
    assert.doesNotMatch(aiInput(report).input,/Private context/);
    const source=aiInput(report);
    const formatted=formatRecap(source,source.fixture);
    assert.match(formatted,/Executive summary\n- /);
    assert.match(formatted,/Progress\n- .*Worked on tests/);
    assert.doesNotMatch(formatted,/Private context/);
    await edit("PUT","/standups/meetings/"+session.id,{...update,items:[{...update.items[0],boardId:other.id}],version:report.sessions[0].updates[0].revisedAt});
    assert.equal((await admin("GET",endpoint)).sessions[0].updates[0].items.length,2);
    const blocker=await edit("POST","/standups/blockers",{groupId:group.id,taskId:task.id,prerequisiteId:apiTask.id,reason:"Waiting for API"},201);
    assert.equal((await read("GET",endpoint)).handoffs[0].ready,false);
    const blockedSource=aiInput(await read("GET",endpoint));
    assert.match(formatRecap(blockedSource,blockedSource.fixture),/Blockers & dependencies\n- .*Waiting on MOCK-999/);
    await prisma.boardColumn.update({where:{id:upstream.id},data:{category:"DONE"}});
    assert.equal((await read("GET",endpoint)).handoffs[0].ready,true);
    const readySource=aiInput(await read("GET",endpoint));
    const readyText=formatRecap(readySource,readySource.fixture);
    assert.match(readyText,/Ready to verify\n- MOCK-999 is complete/);
    assert.doesNotMatch(readyText,/Waiting on MOCK-999/);
    await edit("PATCH","/standups/blockers/"+blocker.id+"/resolve",{});
    assert.equal((await read("GET",endpoint)).handoffs.length,0);
    await prisma.task.delete({where:{id:apiTask.id}});
    await prisma.boardColumn.delete({where:{id:upstream.id}});
    await prisma.board.delete({where:{id:other.id}});
    const recap = {day:session.day,summary:"Review",notes:"",revision:0};
    await admin("POST","/standups/recaps",recap,201);
    await admin("POST","/standups/recaps",recap,409);
    await admin("POST","/standups/recaps",{...recap,summary:" Review ",revision:1},409);
    const competing = await Promise.all(["First edit","Second edit"].map(notes =>
      admin("POST","/standups/recaps",{...recap,notes,revision:1},"race")));
    assert.deepEqual(competing.sort(),[201,409]);
    assert.deepEqual((await admin("GET",endpoint)).recaps.map(r=>r.revision),[2,1]);
    const {tick}=await import("../src/modules/standup/schedule.ts");
    await prisma.standupMeeting.update({where:{id:session.id},data:{reminded:false,cutoff:new Date(Date.now()-1000)}});
    await Promise.all([tick(),tick()]);
    const reminders=await prisma.notification.findMany({where:{type:"STANDUP_REMINDER"}});
    assert.deepEqual(reminders.map(n=>n.recipientId),[owner]);
    await prisma.notification.deleteMany({where:{type:"STANDUP_REMINDER"}});
    console.log("Standup schedule, reminder deduplication, private notes and revision checks passed");
    const watchers = path + "/watchers";
    assert.equal(task.estimatedHours, 2.5);
    assert.equal(task.label.name, "Bug");
    assert.ok(!("estimatedMinutes" in task));
    assert.equal((await prisma.task.findUniqueOrThrow({where:{id:task.id}})).estimatedMinutes,150);
    await edit("PATCH", path, { labelId:foreign.id }, 404);
    await read("PATCH", path, { estimatedHours:1 }, 403);
    assert.equal((await read("GET", watchers)).length, 1);
    await read("PUT", watchers + "/" + member, undefined, 403);
    await read("PUT", watchers + "/" + viewer);
    await read("DELETE", watchers + "/" + viewer);
    await edit("PUT", watchers + "/" + viewer);
    assert.equal((await edit("PUT", watchers + "/" + viewer)).length,2);
    await edit("DELETE", watchers + "/" + viewer, undefined, 403);
    await admin("DELETE", watchers + "/" + viewer);
    await read("PUT", watchers + "/" + viewer);
    const pushes = [];
    setRealtimeServer({ to: room => ({ emit: (event,payload) => {
      if (event === "notification:new") pushes.push({room,payload});
    } }) });
    await admin("PATCH", path, { assigneeId:member, estimatedHours:0.25 });
    assert.equal(pushes.length, 2);
    assert.equal(pushes.filter(p=>p.payload.recipientId===member && p.payload.type==="TASK_ASSIGNED").length,1);
    assert.equal(pushes.filter(p=>p.payload.recipientId===viewer).length,1);
    assert.equal(await prisma.notification.count({where:{entityId:task.id}}),2);
    assert.equal((await read("GET",watchers)).length,3);
    for (const targetColumnId of [done.id,progress.id]) {
      await admin("PATCH",path+"/move",{targetColumnId,position:0});
    }
    assert.equal(pushes.length,6);
    await admin("PATCH",path+"/move",{targetColumnId:progress.id,position:0});
    assert.equal(pushes.length,6);
    await admin("PATCH",path,{assigneeId:owner});
    assert.equal((await read("GET",watchers)).length,3);
    assert.equal((await edit("PATCH",path,{estimatedHours:null})).estimatedHours,null);
    await prisma.standupMeeting.update({where:{id:session.id},data:{start:new Date(Date.now()-600000),cutoff:new Date(Date.now()+60000)}});
    const snapshot=await read("GET",endpoint);
    const finished=snapshot.sessions[0].completed.find(t=>t.id===task.id);
    assert.equal(finished.assigneeId,member);
    assert.equal(finished.minutes,15);
    const once=aiInput(snapshot).metrics;
    const repeated={...snapshot.sessions[0],completed:[...snapshot.sessions[0].completed,{...finished,rework:true}]};
    assert.equal(aiInput({...snapshot,sessions:[...snapshot.sessions,repeated]}).metrics.estimatedHours,once.estimatedHours);
    await admin("DELETE","/labels/"+label.id);
    assert.equal((await edit("GET",path)).label,null);
    const events = await prisma.activityLog.findMany({where:{entityId:task.id}});
    assert.equal(events.filter(e=>e.action==="WATCHER_ADDED").length,1);
    assert.ok(events.filter(e=>e.action.startsWith("WATCHER_")).every(e=>
      e.metadata.taskKey===task.taskKey && e.metadata.watcherName && e.metadata.taskTitle));
    assert.equal(events.filter(e=>e.action==="WATCHER_REMOVED").length,1);
    assert.ok(events.some(e=>e.metadata.changes?.estimatedHours?.old===2.5));
    assert.ok(events.some(e=>e.metadata.changes?.label?.old==="Bug"));
    await admin("PATCH",path,{assigneeId:member});
    setRealtimeServer(null);
    const { updateWorkspaceMemberRole } = await import("../src/modules/workspace/workspace.service.ts");
    const assignedMember = await prisma.workspaceMember.findFirstOrThrow({where:{userId:member,workspaceId:w}});
    await updateWorkspaceMemberRole(w,owner,assignedMember.id,{role:"VIEWER"});
    assert.equal((await admin("GET",path)).assigneeId,null);
    assert.equal((await read("GET",watchers)).length,3);
    assert.equal(await prisma.notification.count({where:{
      entityId:task.id, recipientId:viewer, title:"Watched task unassigned",
    }}),1);
    const membership = await prisma.workspaceMember.findFirstOrThrow({where:{userId:viewer,workspaceId:w}});
    await removeWorkspaceMember(w,owner,membership.id);
    await read("GET",watchers,undefined,404);
    assert.equal(await prisma.taskWatcher.count({where:{userId:viewer}}),0);
    await admin("DELETE",path);
    assert.equal(await prisma.taskWatcher.count({where:{taskId:task.id}}),0);
    assert.equal(await prisma.notification.count({where:{entityId:task.id}}),0);
    await checkBoardAnalytics(prisma, { admin, edit, read, owner, member, viewer, root, b });
    console.log("Phase 4B authenticated API, history, notification and cleanup tests passed");
  } finally {
    setRealtimeServer(null);
    await new Promise(resolve=>server.close(resolve));
    await closeSessionPool();
  }
}
