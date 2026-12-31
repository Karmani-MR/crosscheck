import { antigravity } from './antigravity';
import { claude } from './claude';
import { codex } from './codex';
import { muse } from './muse';
import { perplexity } from './perplexity';
import type { Provider } from './types';

/** Add a provider here and it appears in settings. */
export const providers: readonly Provider[] = [perplexity, codex, claude, muse, antigravity];
