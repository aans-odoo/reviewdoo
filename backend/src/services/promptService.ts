import { z } from 'zod';
import { countTokens } from '../utils/tokenCounter.js';
import { ValidationError } from '../utils/errors.js';

/**
 * A registered prompt type. Each entry owns its input schema and a pure
 * markdown builder. The registry lets us add new review scenarios (e.g.
 * `pr-review`, `working-tree-review`) by registering a new entry without
 * touching the core generator code.
 */
export interface PromptType<TInput> {
  /** Stable id, e.g. `single-commit-review`. Used as the registry key. */
  id: string;
  /** Human-readable label shown in the UI. */
  name: string;
  /** Short blurb shown in the UI under the type selector. */
  description: string;
  /** Validates the user-supplied input. Output type is the builder's input. */
  inputSchema: z.ZodType<TInput>;
  /** Pure markdown builder. Same input → same output. */
  build: (input: TInput) => string;
}

/** Form-field hint the UI uses to render the dynamic form. */
export interface PromptFieldDescriptor {
  /** Input key — must match a key in the type's `inputSchema`. */
  name: string;
  /** Form label. */
  label: string;
  placeholder?: string;
  required: boolean;
  helpText?: string;
}

/** What the UI receives from `GET /api/v1/prompt-generator/types`. */
export interface PromptTypeDescriptor {
  id: string;
  name: string;
  description: string;
  fields: PromptFieldDescriptor[];
}

export interface GeneratePromptArgs {
  /** Id of the registered prompt type to use. */
  typeId: string;
  /** Raw JSON from the request body; validated against the type's schema. */
  input?: unknown;
}

/** The literal tuple of MCP tool names the generated prompts drive. */
export type McpToolNames = readonly ['list_guideline_tags', 'get_guidelines_by_tags'];

const MCP_TOOL_NAMES: McpToolNames = ['list_guideline_tags', 'get_guidelines_by_tags'];

export interface GeneratePromptResult {
  prompt: string;
  metadata: {
    promptTypeId: string;
    promptTypeName: string;
    mcpToolNames: McpToolNames;
    tokenCount: number;
    /** Legacy field, zeroed for FE backward-compat. */
    reviewChecklistCount: 0;
    /** Legacy field, zeroed for FE backward-compat. */
    guidelineCount: 0;
    /** Legacy field, kept false for FE backward-compat. */
    truncated: false;
  };
}

interface RegistryEntry {
  type: PromptType<unknown>;
  fields: PromptFieldDescriptor[];
}

/**
 * Internal registry. Populated by {@link registerPromptType}, typically from
 * a single registry-init module imported once at app startup.
 */
const registry = new Map<string, RegistryEntry>();

/**
 * Register a prompt type plus its UI field descriptors. The full
 * {@link PromptTypeDescriptor} is computed by combining the type's
 * id/name/description with the provided `fields`, which minimizes duplication.
 *
 * @param type   The prompt type definition (id, name, description, schema, builder).
 * @param fields The form fields the UI should render for this type.
 */
export function registerPromptType<TInput>(
  type: PromptType<TInput>,
  fields: PromptFieldDescriptor[],
): void {
  // Cast to `PromptType<unknown>` for storage; `generatePrompt` re-validates
  // input via the schema, so the cast is sound at runtime.
  registry.set(type.id, {
    type: type as unknown as PromptType<unknown>,
    fields,
  });
}

/**
 * List every registered prompt type as a UI-facing descriptor.
 * Order is insertion order (Map iteration order is stable in JS).
 */
export function listPromptTypes(): PromptTypeDescriptor[] {
  return Array.from(registry.values()).map(({ type, fields }) => ({
    id: type.id,
    name: type.name,
    description: type.description,
    fields,
  }));
}

/**
 * Generate a prompt for the given `typeId` and raw input.
 *
 * @throws {ValidationError} if `typeId` is not registered or `input` fails the schema.
 */
export function generatePrompt(args: GeneratePromptArgs): GeneratePromptResult {
  const { typeId } = args;
  const rawInput = args.input ?? {};

  const entry = registry.get(typeId);
  if (!entry) {
    throw new ValidationError(`Unknown prompt type: ${typeId}`);
  }

  const { type } = entry;

  const parseResult = type.inputSchema.safeParse(rawInput);
  if (!parseResult.success) {
    throw new ValidationError(parseResult.error.message);
  }

  const prompt = type.build(parseResult.data);
  const tokenCount = countTokens(prompt);

  return {
    prompt,
    metadata: {
      promptTypeId: type.id,
      promptTypeName: type.name,
      mcpToolNames: MCP_TOOL_NAMES,
      tokenCount,
      reviewChecklistCount: 0,
      guidelineCount: 0,
      truncated: false,
    },
  };
}
