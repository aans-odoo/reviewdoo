-- Category is optional: deleting a category simply leaves referencing
-- checklists without one, rather than being blocked.
ALTER TABLE "ReviewChecklist" ALTER COLUMN "category" DROP NOT NULL;
