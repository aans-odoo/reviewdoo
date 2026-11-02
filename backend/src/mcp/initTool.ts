import { DEFAULT_INIT_PROMPT } from '../prompts/defaultInitPrompt.js';
import { renderInitPrompt } from '../services/initPromptService.js';
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

/**
 * Input schema for the `init` MCP tool. It takes no parameters — it's the
 * single entry point a developer triggers (e.g. `@reviewdoo init`) to start a
 * pre-submit self-check.
 */
export const InitInputSchema = z.object({});

/**
 * The workflow instructions returned by `init`.
 *
 * This is the heart of the simplified UX: instead of the developer manually
 * choosing a prompt type in the Reviewdoo web app, copying the generated
 * prompt, and pasting it into their IDE, they trigger one tool and the IDE
 * agent is handed the entire workflow. The text deliberately:
 *
 *   - instructs the agent to ask the developer for the review scope using an
 *     interactive selection (the agent maps this to whatever picker its host
 *     IDE provides),
 *   - gives the exact git command for each scope so the agent can produce the
 *     diff and the list of changed files without guessing,
 *   - chains the checklist tool, and
 *   - frames the whole thing as a self-check the developer runs *before*
 *     opening a PR — not an authoritative AI review, and
 *   - constrains the reporting step with strict anti-hallucination rules so the
 *     agent only surfaces confirmed, actionable violations on changed lines
 *     instead of waffling, self-contradicting, or listing rules that passed.
 *
 * Kept as a module constant so it's deterministic and trivially testable.
 * Exported as {@link DEFAULT_INIT_PROMPT} so it can be used both as the seed
 * value for the editable `AppSettings.initPrompt` field and as the fallback
 * when no custom prompt has been configured.
 */


/**
 * The built-in workflow instructions. Used to seed the editable
 * `AppSettings.initPrompt` field and as the fallback when no custom prompt is
 * configured (or when loading the custom prompt fails).
 */
export { DEFAULT_INIT_PROMPT } from '../prompts/defaultInitPrompt.js';

/**
 * Builds the handler for the `init` MCP tool.
 *
 * The prompt text is now admin-editable at runtime, so the handler resolves it
 * lazily via the injected {@link loadPrompt} loader on every call. This keeps
 * the tool live — an admin editing the prompt in the web app is reflected on
 * the next `init` invocation without a restart or code change. The loader is
 * expected to fall back to {@link DEFAULT_INIT_PROMPT} on any error, but the
 * handler guards against a falsy result as a final safety net.
 */
export function makeInitHandler(
  loadPrompt: () => Promise<string> = async () => DEFAULT_INIT_PROMPT,
) {
  return async (): Promise<CallToolResult> => {
    let text = DEFAULT_INIT_PROMPT;
    try {
      const loaded = await loadPrompt();
      if (loaded && loaded.trim()) {
        text = loaded;
      }
    } catch {
      // Fall back to the built-in workflow if loading fails.
    }
    try { text = (await renderInitPrompt(text)).text; } catch {
      return { isError: true, content: [{ type: 'text', text: 'Cannot load current Odoo releases from Runbot. Retry init when Runbot is available; do not guess the master release.' }] };
    }
    return {
      content: [{ type: 'text', text }],
    };
  };
}
