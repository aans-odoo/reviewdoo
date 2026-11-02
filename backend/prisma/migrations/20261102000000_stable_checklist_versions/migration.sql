-- Pin the historical master alias at migration time. Never derive this from live Runbot.
UPDATE "ReviewChecklist" SET
  "minVersion" = CASE WHEN "minVersion" = 'master' THEN 'saas-20.1' ELSE "minVersion" END,
  "maxVersion" = CASE WHEN "maxVersion" = 'master' THEN 'saas-20.1' ELSE "maxVersion" END
WHERE "minVersion" = 'master' OR "maxVersion" = 'master';
ALTER TABLE "ReviewChecklist" DROP CONSTRAINT "ReviewChecklist_version_format";
ALTER TABLE "ReviewChecklist" ADD CONSTRAINT "ReviewChecklist_version_format" CHECK (
  ("minVersion" IS NULL OR "minVersion" ~ '^([1-9][0-9]{0,2}[.]0|saas-[1-9][0-9]{0,2}[.][1-9][0-9]{0,2})$') AND
  ("maxVersion" IS NULL OR "maxVersion" ~ '^([1-9][0-9]{0,2}[.]0|saas-[1-9][0-9]{0,2}[.][1-9][0-9]{0,2})$')
);
