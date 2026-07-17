import { PrismaClient } from '@prisma/client';
import { DEFAULT_INIT_PROMPT } from '../mcp/initTool.js';
import type { AppSettingsInput, AppSettingsResponse } from '../types/api.js';

const prisma = new PrismaClient();

const DEFAULT_TEAM_NAME = 'Odoo';
const DEFAULT_TEAM_LOGO_URL =
  'https://img.utdstc.com/icon/b91/094/b910942e0f76facc665995a68f2c2d9922cda4405b35b24a2fda20bbd1945882:600';

function toAppSettingsResponse(settings: {
  id: string;
  teamName: string;
  teamLogoUrl: string;
  initPrompt: string;
  updatedAt: Date;
}): AppSettingsResponse {
  return {
    id: settings.id,
    teamName: settings.teamName,
    teamLogoUrl: settings.teamLogoUrl,
    initPrompt: settings.initPrompt,
    updatedAt: settings.updatedAt.toISOString(),
  };
}

/**
 * Reads the singleton app settings row, creating a default one on first
 * access so callers never have to handle a missing row.
 */
export async function getAppSettings(): Promise<AppSettingsResponse> {
  const existing = await prisma.appSettings.findFirst();
  if (existing) {
    return toAppSettingsResponse(existing);
  }

  const created = await prisma.appSettings.create({
    data: {
      teamName: DEFAULT_TEAM_NAME,
      teamLogoUrl: DEFAULT_TEAM_LOGO_URL,
      initPrompt: DEFAULT_INIT_PROMPT,
    },
  });
  return toAppSettingsResponse(created);
}

/**
 * Applies a partial update to the singleton settings row. Only the fields
 * present in {@link input} are changed, which lets the frontend save one
 * field at a time (auto-save on blur).
 */
export async function updateAppSettings(
  input: AppSettingsInput,
): Promise<AppSettingsResponse> {
  const existing = await prisma.appSettings.findFirst();

  const data: { teamName?: string; teamLogoUrl?: string; initPrompt?: string } = {};
  if (typeof input.teamName === 'string') data.teamName = input.teamName;
  if (typeof input.teamLogoUrl === 'string') data.teamLogoUrl = input.teamLogoUrl;
  if (typeof input.initPrompt === 'string') data.initPrompt = input.initPrompt;

  const settings = existing
    ? await prisma.appSettings.update({ where: { id: existing.id }, data })
    : await prisma.appSettings.create({
        data: {
          teamName: data.teamName ?? DEFAULT_TEAM_NAME,
          teamLogoUrl: data.teamLogoUrl ?? DEFAULT_TEAM_LOGO_URL,
          initPrompt: data.initPrompt ?? DEFAULT_INIT_PROMPT,
        },
      });

  return toAppSettingsResponse(settings);
}

/**
 * Resolves the current MCP init prompt for the `init` tool. Falls back to the
 * built-in default if the row is missing or the field is empty.
 */
export async function getInitPrompt(): Promise<string> {
  const settings = await prisma.appSettings.findFirst();
  const prompt = settings?.initPrompt;
  return prompt && prompt.trim() ? prompt : DEFAULT_INIT_PROMPT;
}
