import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  FailoverProvider,
  _resetFailoverCooldownsForTesting,
  type FailoverMember,
} from './failoverProvider.js';
import { AIProviderError, AIRateLimitError } from '../utils/errors.js';
import type { AIProvider, ClassifyCommentResult } from './aiProvider.js';
import type { ExtractedInsight } from '../types/domain.js';

const OK_CLASSIFY: ClassifyCommentResult = {
  classification: 'generalizable_insight',
  confidence: 0.9,
  reason: 'ok',
};

const OK_INSIGHT: ExtractedInsight = {
  description: 'd',
  severity: 'minor',
  category: 'other',
  languages: [],
  filePatterns: [],
};

/** Build a fake provider whose `classifyComment` is driven by `impl`. */
function fakeProvider(impl: () => Promise<ClassifyCommentResult>): AIProvider {
  return {
    classifyComment: vi.fn(impl),
    extractInsight: vi.fn(async () => OK_INSIGHT),
    generateEmbedding: vi.fn(async () => [0.1, 0.2]),
  };
}

function member(configId: string, provider: AIProvider): FailoverMember {
  return { configId, label: configId, provider };
}

beforeEach(() => {
  _resetFailoverCooldownsForTesting();
});

describe('FailoverProvider', () => {
  it('returns the first member result when it succeeds', async () => {
    const a = fakeProvider(async () => OK_CLASSIFY);
    const b = fakeProvider(async () => OK_CLASSIFY);
    const fp = new FailoverProvider([member('a', a), member('b', b)]);

    const result = await fp.classifyComment('p');

    expect(result).toEqual(OK_CLASSIFY);
    expect(a.classifyComment).toHaveBeenCalledTimes(1);
    expect(b.classifyComment).not.toHaveBeenCalled();
  });

  it('fails over to the next member on a 429', async () => {
    const a = fakeProvider(async () => {
      throw new AIRateLimitError('a limited', 60_000);
    });
    const b = fakeProvider(async () => OK_CLASSIFY);
    const fp = new FailoverProvider([member('a', a), member('b', b)]);

    const result = await fp.classifyComment('p');

    expect(result).toEqual(OK_CLASSIFY);
    expect(a.classifyComment).toHaveBeenCalledTimes(1);
    expect(b.classifyComment).toHaveBeenCalledTimes(1);
  });

  it('skips a cooling-down member on the next call without calling it', async () => {
    const a = fakeProvider(async () => {
      throw new AIRateLimitError('a limited', 60_000);
    });
    const b = fakeProvider(async () => OK_CLASSIFY);
    const fp = new FailoverProvider([member('a', a), member('b', b)]);

    await fp.classifyComment('p1'); // trips a's cooldown, b answers
    await fp.classifyComment('p2'); // a is cooling down, should be skipped

    // a only called once (first call); the second call skips straight to b.
    expect(a.classifyComment).toHaveBeenCalledTimes(1);
    expect(b.classifyComment).toHaveBeenCalledTimes(2);
  });

  it('fails fast on a non-rate-limit error without trying other members', async () => {
    const a = fakeProvider(async () => {
      throw new AIProviderError('bad json');
    });
    const b = fakeProvider(async () => OK_CLASSIFY);
    const fp = new FailoverProvider([member('a', a), member('b', b)]);

    await expect(fp.classifyComment('p')).rejects.toBeInstanceOf(AIProviderError);
    expect(b.classifyComment).not.toHaveBeenCalled();
  });

  it('throws AIRateLimitError when all members are rate limited with a long reset', async () => {
    // retryAfter beyond MAX_WAIT_MS (15s) → no wait-and-retry, fail fast.
    const a = fakeProvider(async () => {
      throw new AIRateLimitError('a limited', 60 * 60_000);
    });
    const b = fakeProvider(async () => {
      throw new AIRateLimitError('b limited', 60 * 60_000);
    });
    const fp = new FailoverProvider([member('a', a), member('b', b)]);

    await expect(fp.classifyComment('p')).rejects.toBeInstanceOf(AIRateLimitError);
    expect(a.classifyComment).toHaveBeenCalledTimes(1);
    expect(b.classifyComment).toHaveBeenCalledTimes(1);
  });

  it('waits once then retries when the soonest reset is within the wait window', async () => {
    vi.useFakeTimers();
    try {
      let aCalls = 0;
      // a: 429 with a short (5s) reset on first call, then succeeds.
      const a = fakeProvider(async () => {
        aCalls += 1;
        if (aCalls === 1) throw new AIRateLimitError('a limited', 5_000);
        return OK_CLASSIFY;
      });
      const fp = new FailoverProvider([member('a', a)]);

      const promise = fp.classifyComment('p');
      // Let the first attempt (and its cooldown set) run.
      await vi.advanceTimersByTimeAsync(6_500);
      const result = await promise;

      expect(result).toEqual(OK_CLASSIFY);
      expect(aCalls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('requires at least one member', () => {
    expect(() => new FailoverProvider([])).toThrow();
  });
});
