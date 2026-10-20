ALTER TABLE "ReviewChecklist"
  ADD COLUMN "minVersion" INTEGER,
  ADD COLUMN "maxVersion" INTEGER,
  ADD CONSTRAINT "ReviewChecklist_version_range" CHECK (
    ("minVersion" IS NULL OR "minVersion" BETWEEN 1 AND 999) AND
    ("maxVersion" IS NULL OR "maxVersion" BETWEEN 1 AND 999) AND
    ("minVersion" IS NULL OR "maxVersion" IS NULL OR "minVersion" <= "maxVersion")
  );
