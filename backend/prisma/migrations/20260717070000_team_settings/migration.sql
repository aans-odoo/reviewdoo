-- Rename the header logo column to the team logo column (preserves existing data)
ALTER TABLE "AppSettings" RENAME COLUMN "headerLogoUrl" TO "teamLogoUrl";

-- Point the default at the new team logo
ALTER TABLE "AppSettings" ALTER COLUMN "teamLogoUrl" SET DEFAULT 'https://img.utdstc.com/icon/b91/094/b910942e0f76facc665995a68f2c2d9922cda4405b35b24a2fda20bbd1945882:600';

-- Migrate any row still holding the previous default logo to the new default
UPDATE "AppSettings"
SET "teamLogoUrl" = 'https://img.utdstc.com/icon/b91/094/b910942e0f76facc665995a68f2c2d9922cda4405b35b24a2fda20bbd1945882:600'
WHERE "teamLogoUrl" = 'https://download.odoocdn.com/icons/website/static/description/icon.svg';

-- Add the team name column
ALTER TABLE "AppSettings" ADD COLUMN "teamName" TEXT NOT NULL DEFAULT 'Odoo';
