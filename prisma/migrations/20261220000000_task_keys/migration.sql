BEGIN;
ALTER TABLE "Workspace" ADD COLUMN "taskPrefix" TEXT;
ALTER TABLE "Task" ADD COLUMN "taskKey" TEXT;
CREATE UNIQUE INDEX "Workspace_taskPrefix_key" ON "Workspace" ("taskPrefix");
CREATE TABLE "TaskCounter" (
  "workspaceId" UUID PRIMARY KEY REFERENCES "Workspace"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "lastNumber" INTEGER NOT NULL DEFAULT 0 CHECK ("lastNumber" >= 0)
);

-- Allocate prefixes in a stable order, including workspaces with no tasks.
DO $$
DECLARE
  w record;
  words text[];
  base text;
  candidate text;
  suffix int;
BEGIN
  FOR w IN SELECT id,name FROM "Workspace" ORDER BY "createdAt",id LOOP
    words := regexp_split_to_array(trim(regexp_replace(upper(w.name),'[^A-Z0-9]+',' ','g')), ' ');
    base := CASE WHEN cardinality(words)>1 THEN
      (SELECT string_agg(left(word,1),'' ORDER BY n) FROM unnest(words) WITH ORDINALITY AS parts(word,n))
      ELSE left(words[1],3) END;
    base := left(CASE WHEN base ~ '^[A-Z]' THEN base ELSE 'WS'||coalesce(base,'') END,8);
    candidate := base;
    suffix := 2;
    WHILE EXISTS (SELECT FROM "Workspace" WHERE "taskPrefix"=candidate) LOOP
      candidate := left(base,10-length(suffix::text))||suffix::text;
      suffix := suffix+1;
    END LOOP;
    UPDATE "Workspace" SET "taskPrefix"=candidate WHERE id=w.id;
  END LOOP;
END $$;

WITH numbered AS (
  SELECT t.id, w."taskPrefix" || '-' || row_number() OVER (
    PARTITION BY w.id ORDER BY t."createdAt",t.id
  ) AS key
  FROM "Task" t JOIN "Board" b ON t."boardId"=b.id JOIN "Workspace" w ON w.id=b."workspaceId"
)
UPDATE "Task" t SET "taskKey"=n.key FROM numbered n WHERE t.id=n.id;
INSERT INTO "TaskCounter" ("workspaceId","lastNumber")
SELECT w.id,count(t.id) FROM "Workspace" w LEFT JOIN "Board" b ON b."workspaceId"=w.id
LEFT JOIN "Task" t ON t."boardId"=b.id GROUP BY w.id;
ALTER TABLE "Workspace" ALTER COLUMN "taskPrefix" SET NOT NULL,
  ADD CONSTRAINT "Workspace_prefix_format" CHECK ("taskPrefix" ~ '^[A-Z][A-Z0-9]{0,9}$');
ALTER TABLE "Task" ALTER COLUMN "taskKey" SET NOT NULL;
CREATE UNIQUE INDEX "Task_taskKey_key" ON "Task" ("taskKey");
COMMIT;
