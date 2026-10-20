ALTER TABLE "ReviewChecklist" DROP CONSTRAINT "ReviewChecklist_version_range";
ALTER TABLE "ReviewChecklist"
  ALTER COLUMN "minVersion" TYPE TEXT USING CASE WHEN "minVersion" IS NULL THEN NULL ELSE "minVersion"::text || '.0' END,
  ALTER COLUMN "maxVersion" TYPE TEXT USING CASE WHEN "maxVersion" IS NULL THEN NULL ELSE "maxVersion"::text || '.0' END;
ALTER TABLE "ReviewChecklist" ADD CONSTRAINT "ReviewChecklist_version_format" CHECK (
  ("minVersion" IS NULL OR "minVersion" ~ '^(master|[1-9][0-9]{0,2}[.]0|saas-[1-9][0-9]{0,2}[.][1-9][0-9]{0,2})$') AND
  ("maxVersion" IS NULL OR "maxVersion" ~ '^(master|[1-9][0-9]{0,2}[.]0|saas-[1-9][0-9]{0,2}[.][1-9][0-9]{0,2})$')
);
