import { ServerLang, st } from '../i18n';
import { escapeTelegramHtml } from './rawApi';

export interface TelegramProgressApi {
  sendMessage: (
    chatId: number,
    text: string,
    other?: Record<string, any>
  ) => Promise<{ message_id?: number } | any>;
  editMessageText: (
    chatId: number,
    messageId: number,
    text: string,
    other?: Record<string, any>
  ) => Promise<any>;
  deleteMessage: (chatId: number, messageId: number) => Promise<any>;
  sendChatAction?: (chatId: number, action: any) => Promise<any>;
}

export interface ProgressSubProgress {
  current: number;
  total: number;
}

export type ProgressSubInput = ProgressSubProgress | string | null | undefined;

export interface TelegramProgressTrackerOptions {
  api: TelegramProgressApi;
  chatId: number;
  lang: ServerLang;
  initialSteps?: number;
  throttleMs?: number;
  now?: () => number;
}

export interface ProgressUpdateOptions {
  force?: boolean;
}

const DEFAULT_THROTTLE_MS = 900;
const MIN_TYPING_INTERVAL_MS = 3500;

export function buildProgressBar(stepIndex: number, totalSteps: number): string {
  const safeTotal = Math.max(1, Math.min(10, Math.round(Number(totalSteps) || 1)));
  const safeStep = Math.max(0, Math.min(safeTotal, Math.round(Number(stepIndex) || 0)));
  return `${'▰'.repeat(safeStep)}${'▱'.repeat(safeTotal - safeStep)}`;
}

export function formatLabelWithSubProgress(label: string, subProgress?: ProgressSubInput): string {
  const cleanLabel = String(label || '').trim();
  if (!subProgress) return cleanLabel;

  let suffix = '';
  if (typeof subProgress === 'string') {
    const trimmed = subProgress.trim();
    if (!trimmed) return cleanLabel;
    suffix = trimmed.startsWith('(') ? trimmed : `(${trimmed})`;
  } else if (
    typeof subProgress === 'object' &&
    typeof subProgress.current === 'number' &&
    typeof subProgress.total === 'number'
  ) {
    suffix = `(${subProgress.current}/${subProgress.total})`;
  }

  if (!suffix || cleanLabel.includes(suffix)) return cleanLabel;
  if (cleanLabel.endsWith('…')) {
    return `${cleanLabel.slice(0, -1).trimEnd()} ${suffix}…`;
  }
  if (cleanLabel.endsWith('...')) {
    return `${cleanLabel.slice(0, -3).trimEnd()} ${suffix}…`;
  }
  return `${cleanLabel} ${suffix}`;
}

export function formatProgressHtmlMessage(params: {
  lang: ServerLang;
  stepIndex: number;
  totalSteps: number;
  label: string;
  subProgress?: ProgressSubInput;
}): string {
  const safeTotal = Math.max(1, Math.round(Number(params.totalSteps) || 1));
  const safeStep = Math.max(1, Math.min(safeTotal, Math.round(Number(params.stepIndex) || 1)));
  const bar = buildProgressBar(safeStep, safeTotal);
  const header = st(params.lang, 'tg.progress_step', { step: safeStep, total: safeTotal });
  const textLabel = formatLabelWithSubProgress(params.label, params.subProgress);
  return `⏳ <b>${escapeTelegramHtml(header)}</b>  ${bar}\n${escapeTelegramHtml(textLabel)}`;
}

export class TelegramProgressTracker {
  private readonly api: TelegramProgressApi;
  private readonly chatId: number;
  private readonly lang: ServerLang;
  private readonly throttleMs: number;
  private readonly now: () => number;

  private statusMessageId: number | null = null;
  private totalSteps: number;
  private lastStepIndex = 0;
  private lastRenderedText = '';
  private lastEditAt = 0;
  private lastTypingAt = 0;
  private started = false;
  private cleanedUp = false;
  private startPromise: Promise<void> | null = null;
  private delayTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingStart: {
    stepIndex: number;
    totalSteps: number;
    label: string;
    subProgress?: ProgressSubInput;
  } | null = null;

  constructor(options: TelegramProgressTrackerOptions) {
    this.api = options.api;
    this.chatId = options.chatId;
    this.lang = options.lang;
    this.totalSteps = Math.max(1, Math.round(options.initialSteps ?? 3));
    this.throttleMs =
      typeof options.throttleMs === 'number' && options.throttleMs >= 0
        ? options.throttleMs
        : DEFAULT_THROTTLE_MS;
    this.now = options.now ?? (() => Date.now());
  }

  getStatusMessageId(): number | null {
    return this.statusMessageId;
  }

  hasStarted(): boolean {
    return this.started;
  }

  isCleanedUp(): boolean {
    return this.cleanedUp;
  }

  private async refreshTyping(): Promise<void> {
    if (this.cleanedUp || typeof this.api.sendChatAction !== 'function') return;
    const currentNow = this.now();
    if (currentNow - this.lastTypingAt < MIN_TYPING_INTERVAL_MS) return;
    this.lastTypingAt = currentNow;
    try {
      await this.api.sendChatAction(this.chatId, 'typing');
    } catch {
      // Never fail progress or main action on chat action error
    }
  }

  async start(stepIndex: number, label: string, subProgress?: ProgressSubInput): Promise<void> {
    if (this.cleanedUp) return;
    if (this.delayTimer !== null) {
      clearTimeout(this.delayTimer);
      this.delayTimer = null;
    }
    if (this.started) {
      await this.update(stepIndex, this.totalSteps, label, subProgress);
      return;
    }

    this.started = true;
    const safeTotal = Math.max(1, this.totalSteps);
    const safeStep = Math.max(1, Math.min(safeTotal, Math.round(stepIndex || 1)));
    const html = formatProgressHtmlMessage({
      lang: this.lang,
      stepIndex: safeStep,
      totalSteps: safeTotal,
      label,
      subProgress,
    });

    this.lastStepIndex = safeStep;
    this.lastRenderedText = html;
    this.lastEditAt = this.now();

    const run = async () => {
      await this.refreshTyping();
      if (this.cleanedUp) return;
      try {
        const res = await this.api.sendMessage(this.chatId, html, {
          parse_mode: 'HTML',
        });
        if (typeof res?.message_id === 'number') {
          this.statusMessageId = res.message_id;
        }
      } catch (err: any) {
        const retryAfterSec =
          err?.parameters?.retry_after ?? err?.error?.parameters?.retry_after;
        if (typeof retryAfterSec === 'number' && Number.isFinite(retryAfterSec)) {
          this.lastEditAt = this.now() + retryAfterSec * 1000;
        }
      }
    };

    this.startPromise = run();
    await this.startPromise;
  }

  startDelayed(
    delayMs: number,
    stepIndex: number,
    label: string,
    subProgress?: ProgressSubInput
  ): void {
    if (this.cleanedUp || this.started || this.delayTimer !== null) return;

    const safeTotal = Math.max(1, this.totalSteps);
    this.pendingStart = {
      stepIndex: Math.max(1, Math.min(safeTotal, Math.round(stepIndex || 1))),
      totalSteps: safeTotal,
      label,
      subProgress,
    };

    void this.refreshTyping();

    if (delayMs <= 0) {
      const snap = this.pendingStart;
      this.pendingStart = null;
      this.totalSteps = snap.totalSteps;
      void this.start(snap.stepIndex, snap.label, snap.subProgress);
      return;
    }

    this.delayTimer = setTimeout(() => {
      this.delayTimer = null;
      if (this.cleanedUp || this.started) return;
      const snap = this.pendingStart;
      this.pendingStart = null;
      if (!snap) return;
      this.totalSteps = snap.totalSteps;
      void this.start(snap.stepIndex, snap.label, snap.subProgress);
    }, delayMs);

    if (typeof (this.delayTimer as any)?.unref === 'function') {
      (this.delayTimer as any).unref();
    }
  }

  async update(
    stepIndex: number,
    totalSteps: number,
    label: string,
    subProgress?: ProgressSubInput,
    options?: ProgressUpdateOptions
  ): Promise<void> {
    if (this.cleanedUp) return;

    const safeTotal = Math.max(1, Math.round(totalSteps || this.totalSteps || 1));
    this.totalSteps = safeTotal;
    const safeStep = Math.max(1, Math.min(safeTotal, Math.round(stepIndex || 1)));

    // If startDelayed is still waiting, just update the latest pending state so it renders fresh if the timer fires
    if (!this.started) {
      if (this.delayTimer !== null) {
        this.pendingStart = {
          stepIndex: safeStep,
          totalSteps: safeTotal,
          label,
          subProgress,
        };
        await this.refreshTyping();
        return;
      }
      await this.start(safeStep, label, subProgress);
      return;
    }

    if (this.startPromise) {
      await this.startPromise.catch(() => {});
    }
    if (this.cleanedUp || this.statusMessageId === null) return;

    const html = formatProgressHtmlMessage({
      lang: this.lang,
      stepIndex: safeStep,
      totalSteps: safeTotal,
      label,
      subProgress,
    });

    // Skip identical text to prevent Telegram "message is not modified" errors and redundant requests
    if (html === this.lastRenderedText) {
      return;
    }

    const nowMs = this.now();
    const stepChanged = safeStep !== this.lastStepIndex;
    const isFinalStep = Boolean(options?.force) || safeStep >= safeTotal;
    const elapsed = nowMs - this.lastEditAt;

    if (!stepChanged && !isFinalStep && elapsed < this.throttleMs) {
      return;
    }

    this.lastStepIndex = safeStep;
    this.lastRenderedText = html;
    this.lastEditAt = nowMs;

    await this.refreshTyping();
    const msgId = this.statusMessageId;
    if (msgId === null || this.cleanedUp) return;

    try {
      await this.api.editMessageText(this.chatId, msgId, html, {
        parse_mode: 'HTML',
      });
    } catch (err: any) {
      const retryAfterSec =
        err?.parameters?.retry_after ?? err?.error?.parameters?.retry_after;
      if (typeof retryAfterSec === 'number' && Number.isFinite(retryAfterSec)) {
        this.lastEditAt = this.now() + retryAfterSec * 1000;
      }
      // Safely ignore Telegram editMessageText failures (429, deleted message, message is not modified, etc.)
    }
  }

  async cleanup(): Promise<void> {
    this.cleanedUp = true;
    if (this.delayTimer !== null) {
      clearTimeout(this.delayTimer);
      this.delayTimer = null;
    }
    this.pendingStart = null;

    if (this.startPromise) {
      await this.startPromise.catch(() => {});
    }

    const msgId = this.statusMessageId;
    if (msgId !== null) {
      this.statusMessageId = null;
      try {
        await this.api.deleteMessage(this.chatId, msgId);
      } catch {
        // Safely ignore Telegram deleteMessage errors
      }
    }
  }
}

export function createTelegramProgressTracker(
  options: TelegramProgressTrackerOptions
): TelegramProgressTracker {
  return new TelegramProgressTracker(options);
}
