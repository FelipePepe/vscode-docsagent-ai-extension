import * as vscode from 'vscode';

/** LmUnavailableReason explains why no model could be used. */
export type LmUnavailableReason = 'no-model' | 'no-consent' | 'quota' | 'blocked' | 'failed';

/** LmResult is either generated prose or the reason there is none. */
export type LmResult =
  | { ok: true; text: string }
  | { ok: false; reason: LmUnavailableReason; detail: string };

/** LmClient wraps model selection and streaming. */
export interface LmClient {
  /** describe names the model in use, for the progress UI. */
  describe(): string;
  send(prompt: string, token: vscode.CancellationToken): Promise<LmResult>;
}

/**
 * selectModel picks the language model to generate with.
 *
 * The configured family is a preference rather than a requirement: a user who
 * pinned a model that their subscription no longer offers should still get
 * documentation from whatever is available, not an error telling them to edit
 * their settings.
 */
export async function selectModel(preferredFamily: string): Promise<LmClient | undefined> {
  let models: vscode.LanguageModelChat[] = [];

  if (preferredFamily.trim() !== '') {
    models = await vscode.lm.selectChatModels({ family: preferredFamily.trim() });
  }
  if (models.length === 0) {
    models = await vscode.lm.selectChatModels({ vendor: 'copilot' });
  }
  if (models.length === 0) {
    models = await vscode.lm.selectChatModels();
  }

  const model = models[0];
  return model ? new ChatModelClient(model) : undefined;
}

class ChatModelClient implements LmClient {
  constructor(private readonly model: vscode.LanguageModelChat) {}

  describe(): string {
    return `${this.model.name} (${this.model.vendor})`;
  }

  async send(prompt: string, token: vscode.CancellationToken): Promise<LmResult> {
    try {
      const response = await this.model.sendRequest(
        [vscode.LanguageModelChatMessage.User(prompt)],
        {},
        token,
      );

      let text = '';
      for await (const chunk of response.text) {
        text += chunk;
      }
      return { ok: true, text: stripCodeFence(text) };
    } catch (error) {
      return { ok: false, ...classifyError(error) };
    }
  }
}

function classifyError(error: unknown): { reason: LmUnavailableReason; detail: string } {
  if (error instanceof vscode.LanguageModelError) {
    // The cause codes are the documented way to tell a refusal apart from a
    // transport failure; the message text is not stable enough to match on.
    if (error.code === vscode.LanguageModelError.NoPermissions.name) {
      return { reason: 'no-consent', detail: 'access to the language model was not granted' };
    }
    if (error.code === vscode.LanguageModelError.Blocked.name) {
      return { reason: 'blocked', detail: 'the request was blocked by the model' };
    }
    if (error.code === vscode.LanguageModelError.NotFound.name) {
      return { reason: 'no-model', detail: 'the selected model is no longer available' };
    }
    return { reason: 'failed', detail: error.message };
  }

  if (error instanceof vscode.CancellationError) {
    return { reason: 'failed', detail: 'cancelled' };
  }

  const message = error instanceof Error ? error.message : String(error);
  // Quota exhaustion arrives as an ordinary error whose only marker is the
  // wording, so this match is a best effort at a more useful message.
  if (/quota|rate limit|too many requests/i.test(message)) {
    return { reason: 'quota', detail: 'the model quota is exhausted' };
  }
  return { reason: 'failed', detail: message };
}

/**
 * stripCodeFence removes a wrapping markdown fence.
 *
 * Models often return a whole document fenced as ```markdown, which would end
 * up rendered as a code block inside the file rather than as the document.
 */
export function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const match = /^```[\w-]*\n([\s\S]*?)\n?```$/.exec(trimmed);
  return match ? (match[1] as string).trim() : trimmed;
}

/**
 * countTokensApprox estimates the tokens a string will occupy.
 *
 * The real count needs the model's tokenizer, which costs a round trip per
 * call. Four characters per token is the usual rule of thumb for English prose
 * and code, and it only has to be good enough to decide what to trim.
 */
export function countTokensApprox(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * fitToBudget trims a context section to a token budget.
 *
 * Truncation is announced in the text rather than silent: a model told that a
 * list continues will say so, while one handed a list that simply stops will
 * describe the repository as if nothing were missing.
 */
export function fitToBudget(text: string, maxTokens: number): string {
  if (countTokensApprox(text) <= maxTokens) {
    return text;
  }

  const maxChars = maxTokens * 4;
  const lines = text.split('\n');
  const kept: string[] = [];
  let used = 0;

  for (const line of lines) {
    if (used + line.length + 1 > maxChars) {
      break;
    }
    kept.push(line);
    used += line.length + 1;
  }

  const omitted = lines.length - kept.length;
  kept.push(`… ${omitted} more line${omitted === 1 ? '' : 's'} omitted for length`);
  return kept.join('\n');
}
