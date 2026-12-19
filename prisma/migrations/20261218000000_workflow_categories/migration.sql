BEGIN;
CREATE TYPE "ColumnCategory" AS ENUM ('TODO', 'IN_PROGRESS', 'DONE');
ALTER TABLE "BoardColumn" ADD COLUMN "category" "ColumnCategory";
ALTER TABLE "Task" ADD COLUMN "completedAt" TIMESTAMP(3);

-- Preserve archived boards. Seed only boards with no previous columns.
INSERT INTO "BoardColumn" ("id", "boardId", "name", "position", "updatedAt")
SELECT gen_random_uuid(), b.id, defaults.name, defaults.pos, CURRENT_TIMESTAMP
FROM "Board" b
CROSS JOIN (VALUES ('To Do', 0), ('In Progress', 1), ('Done', 2)) defaults(name, pos)
WHERE NOT EXISTS (SELECT 1 FROM "BoardColumn" c WHERE c."boardId" = b.id);

UPDATE "BoardColumn" c SET "category" = (CASE
    WHEN c.name = 'To Do' THEN 'TODO'
    WHEN c.name = 'In Progress' THEN 'IN_PROGRESS'
    WHEN c.name = 'Done' THEN 'DONE'
    WHEN b.name = 'Engineering tst project' AND c.name = 'QA Test' THEN 'IN_PROGRESS'
    WHEN b.name = 'Engineering tst project' AND c.name = 'QA Done final' THEN 'DONE'
END)::"ColumnCategory"
FROM "Board" b WHERE b.id = c."boardId";

DO $$
BEGIN
  IF EXISTS (SELECT FROM "BoardColumn" WHERE category IS NULL) THEN
    RAISE EXCEPTION 'Review unmapped board columns before enforcing workflow categories';
  END IF;
  IF EXISTS (SELECT FROM "BoardColumn" GROUP BY "boardId" HAVING count(DISTINCT category) <> 3) THEN
    RAISE EXCEPTION 'Every board needs TODO, IN_PROGRESS and DONE columns';
  END IF;
END $$;

ALTER TABLE "BoardColumn" ALTER COLUMN category SET NOT NULL;
COMMIT;
