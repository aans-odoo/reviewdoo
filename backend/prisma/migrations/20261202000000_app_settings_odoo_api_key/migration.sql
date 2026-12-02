-- Odoo API key for the odoo_fetch_task MCP tool, editable by admins at runtime.
ALTER TABLE "AppSettings" ADD COLUMN "odooApiKeyEncrypted" TEXT;
ALTER TABLE "AppSettings" ADD COLUMN "odooApiKeyHint" TEXT;
ALTER TABLE "AppSettings" ADD COLUMN "odooApiKeyUpdatedAt" TIMESTAMP(3);
