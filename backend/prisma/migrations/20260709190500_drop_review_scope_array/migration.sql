-- Drop the abandoned `scopes ReviewScope[]` experiment in favour of the single
-- `scope ChecklistScope` column (added in 20260709190000_add_checklist_scope).
-- The `scopes` column was never wired into the schema or application code.

-- DropColumn
ALTER TABLE "ReviewChecklist" DROP COLUMN IF EXISTS "scopes";

-- DropEnum
DROP TYPE IF EXISTS "ReviewScope";
