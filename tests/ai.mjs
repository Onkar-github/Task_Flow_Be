import assert from "node:assert/strict";
import { z } from "zod";
import { runAi } from "../src/modules/ai/ai.service.ts";
import { GeminiAiProvider, StubAiProvider } from "../src/modules/ai/ai.provider.ts";
import { env } from "../src/config/env.ts";
import { boardSummary } from "../src/modules/ai/suggestions.ts";

export async function testAi(db, workspaceId, boardId, userId, viewer) {
  const scope = { workspaceId, boardId, userId, operation:"TASK_DRAFT" };
  const spec = { instructions:"Generate a test value", fixture:{value:"ok"},
    output:z.strictObject({ value:z.string() }) };
  const stub = new StubAiProvider();
  const call = provider => runAi(scope,spec,"private input",provider);
  const old = {...env};
  try {
    Object.assign(env,{AI_PROVIDER:"disabled",AI_USER_LIMIT:50,AI_WORKSPACE_LIMIT:50});
    await assert.rejects(call(undefined),{statusCode:503});
    await assert.rejects(runAi({...scope,userId:viewer},spec,"input",stub),{statusCode:403});
    const archived = await db.board.findFirstOrThrow({where:{workspaceId, archivedAt:{not:null}}});
    await assert.rejects(runAi({...scope,boardId:archived.id},spec,"input",stub),{statusCode:404});
    assert.equal(await db.aiUsageLog.count(),0);
    assert.deepEqual((await call(stub)).data,spec.fixture);
    const mock = send => new GeminiAiProvider("test-model","fake-key",send);
    const gemini = mock(async (url,opts)=>{
      assert.ok(!url.includes("fake-key"));
      assert.equal(opts.headers["x-goog-api-key"],"fake-key");
      assert.equal(JSON.parse(opts.body).generationConfig.responseMimeType,"application/json");
      return Response.json({candidates:[{finishReason:"STOP",content:{parts:[{text:'{"value":"ok"}'}]}}],
        usageMetadata:{promptTokenCount:3,candidatesTokenCount:2,totalTokenCount:5}});
    });
    assert.deepEqual((await call(gemini)).data,spec.fixture);
    await assert.rejects(call(mock(async()=>new Response("secret",{status:429}))),{statusCode:503});
    await assert.rejects(call(mock(async()=>Response.json({}))),{statusCode:502});
    await assert.rejects(call({name:"stub",generate:async()=>({value:{value:123}})}),{statusCode:502});
    env.AI_TIMEOUT_MS=15;
    await assert.rejects(call(mock((_,{signal})=>new Promise((_,reject)=>{
      signal.addEventListener("abort",()=>reject(new Error("cancelled")));
    }))),{statusCode:504});
    env.AI_TIMEOUT_MS=old.AI_TIMEOUT_MS;
    const logs=await db.aiUsageLog.findMany();
    assert.equal(logs.length,6);
    assert.ok(logs.every(row=>row.finishedAt));
    assert.ok(logs.some(row=>row.totalTokens===5));
    assert.ok(logs.some(row=>row.status==="TIMEOUT"));
    assert.ok(logs.some(row=>row.status==="QUOTA"));
    assert.doesNotMatch(JSON.stringify(logs),/private input|fake-key|secret/);
    env.AI_USER_LIMIT=7;
    const race=await Promise.allSettled([call(stub),call(stub)]);
    assert.equal(race.filter(r=>r.status==="fulfilled").length,1);
    assert.equal(race.find(r=>r.status==="rejected").reason.statusCode,429);
    env.AI_WORKSPACE_LIMIT=7;
    await assert.rejects(runAi({...scope,userId:viewer,operation:"BOARD_SUMMARY"},spec,"input",stub),{statusCode:429});
    console.log("Phase 5A offline provider, access, usage and quota tests passed");
  } finally { Object.assign(env,old); }
}

export async function checkAiRoutes(db, admin, edit, read, boardId, taskId) {
  const old = {...env};
  const base = "/boards/" + boardId;
  const draft = base + "/ai/task-draft";
  const breakdown = base + "/tasks/" + taskId + "/ai/breakdown";
  const prompt = "Bug in the sign-in screen";
  try {
    Object.assign(env,{ AI_PROVIDER:"disabled", AI_USER_LIMIT:100, AI_WORKSPACE_LIMIT:100 });
    await admin("POST",draft,{prompt},503);
    env.AI_PROVIDER="stub";
    const before = await db.task.count();
    await read("POST",draft,{prompt},403);
    await read("POST",breakdown,{},403);
    await edit("POST",draft,{prompt,workspaceId:"spoof"},400);
    await edit("POST",draft,{prompt:" "},400);
    const other = await db.task.findFirstOrThrow({where:{boardId:{not:boardId}}});
    await edit("POST",base+"/tasks/"+other.id+"/ai/breakdown",{},404);
    const preview = await edit("POST",draft,{prompt});
    assert.equal(preview.provider,"stub");
    assert.equal(preview.task.title,prompt);
    assert.ok(preview.task.labelId);
    const parts = await admin("POST",breakdown,{});
    assert.equal(parts.suggestions.length,2);
    const summary = await read("POST",base+"/ai/summary",{});
    assert.equal(summary.metrics.summary.totalTasks,await db.task.count({where:{boardId}}));
    assert.equal(summary.metrics.reopeningsLastSevenDays,2);
    assert.equal(before,await db.task.count());
    const { workspaceId } = await db.board.findUniqueOrThrow({ where: { id: boardId } });
    const viewer = await db.workspaceMember.findFirstOrThrow({ where: { workspaceId, role: "VIEWER" } });
    const todo = await db.boardColumn.findFirstOrThrow({ where: { boardId, category: "TODO" } });
    const urgent = await edit("POST",base+"/tasks",{
      title:"Build API", columnId:todo.id, priority:"URGENT", description:"Private implementation detail",
    },201);
    const high = await edit("POST",base+"/tasks",{
      title:"Connect client to API", columnId:todo.id, priority:"HIGH",
    },201);
    const grounded = await boardSummary({ workspaceId, boardId, userId: viewer.userId }, {
      name: "stub",
      generate: async ({ input }) => {
        const { taskTitles } = JSON.parse(input);
        assert.ok(taskTitles.every(item => Object.keys(item).sort().join() === "ref,title"));
        assert.ok(!input.includes("Private implementation detail"));
        const prerequisite = taskTitles.find(item => item.title === urgent.title).ref;
        const task = taskTitles.find(item => item.title === high.title).ref;
        return { value: {
          overview: "Two API tasks need ownership review.",
          nextActions: ["Assign owners to open tasks."],
          dependencies: [{ task, prerequisite }, { task: 1000, prerequisite }, { task, prerequisite: task }],
        } };
      },
    });
    assert.equal(grounded.riskTasks[0].priority, "URGENT");
    assert.ok(grounded.riskTasks.some(task => task.id === high.id && task.unassigned));
    assert.deepEqual(grounded.dependencies.map(pair => [pair.task.id, pair.prerequisite.id]), [[high.id, urgent.id]]);
    await edit("DELETE",base+"/tasks/"+high.id);
    await edit("DELETE",base+"/tasks/"+urgent.id);
    const { board: empty } = await admin("POST","/boards",{ name: "Empty summary board" },201);
    const emptySummary = await read("POST","/boards/"+empty.id+"/ai/summary",{});
    assert.equal(emptySummary.metrics.summary.openTasks, 0);
    for (const list of [emptySummary.riskTasks, emptySummary.nextActions, emptySummary.dependencies]) {
      assert.deepEqual(list, []);
    }
    await admin("PATCH","/boards/"+empty.id+"/archive");
    await admin("DELETE","/boards/"+empty.id);
    const created = await edit("POST",base+"/tasks",preview.task,201);
    assert.equal(created.labelId,preview.task.labelId);
    await edit("DELETE",base+"/tasks/"+created.id);
    console.log("AI draft, breakdown, summary, access and explicit creation passed");
  } finally {Object.assign(env,old);}
}
