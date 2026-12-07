import type { PluginSettings, PluginSettingsState } from "@getpaseo/plugin/server";
import type { CleanupReport, CleanupStatus } from "../shared/rpc";
import type { cleanupSettingsSchema } from "../shared/settings";
import { CleanupAbortedError, runCleanup, type PaseoApi } from "./cleaner";
import { describeError, logError, logInfo } from "./log";

const INITIAL_DELAY_MS = 30_000;
const MINUTE_MS = 60_000;

type Settings = PluginSettings<typeof cleanupSettingsSchema>;
type SettingsState = PluginSettingsState<typeof cleanupSettingsSchema>;

export class CleanupBusyError extends Error {
  constructor() {
    super("A cleanup run is already in progress");
  }
}

type SettingsValues = Extract<SettingsState, { status: "ready" }>["values"];

/**
 * Owns the periodic timer, the run lock, and the last report. Server contribution code
 * has no PaseoApi of its own, so the scheduler keeps the subprocess-lifetime instance
 * handed to the first RPC or lifecycle hook and defers a due run until one arrives.
 */
export class CleanupScheduler {
  private paseo: PaseoApi | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private nextCheckAt: Date | null = null;
  private lastRunAt: string | null = null;
  private lastReport: CleanupReport | null = null;
  /** Set synchronously before any await so concurrent triggers cannot overlap. */
  private inFlight = false;
  private readonly lifetime = new AbortController();
  private initialCheckPending = true;
  private tickWaitingForPaseo = false;
  private scheduleKey: string | null = null;
  private enabled = false;
  private intervalMinutes = 60;
  private stopped = false;

  constructor(private readonly settings: Settings) {}

  async start(): Promise<void> {
    try {
      this.apply(await this.settings.read());
    } catch (error) {
      logError("settings.read_failed", { message: describeError(error) });
    }
  }

  stop(): void {
    this.stopped = true;
    this.clearTimer();
    // An in-flight run checks this signal before each workspace and before archive().
    this.lifetime.abort();
  }

  capture(paseo: PaseoApi): void {
    if (this.paseo) return;
    this.paseo = paseo;
    logInfo("session.ready");
    if (this.tickWaitingForPaseo && !this.stopped) {
      this.tickWaitingForPaseo = false;
      void this.tick();
    }
  }

  /** Settings listener: reschedules only when timing-related values change. */
  apply(state: SettingsState): void {
    if (this.stopped) return;
    if (state.status !== "ready") {
      logError("settings.invalid", { error: state.error });
      this.scheduleKey = null;
      this.enabled = false;
      this.clearTimer();
      return;
    }
    const { enabled, checkIntervalMinutes } = state.values;
    const key = `${enabled}:${checkIntervalMinutes}`;
    if (key === this.scheduleKey) return;
    this.scheduleKey = key;
    this.enabled = enabled;
    this.intervalMinutes = checkIntervalMinutes;
    this.clearTimer();
    this.tickWaitingForPaseo = false;
    if (!enabled) {
      logInfo("schedule.disabled");
      return;
    }
    this.schedule(this.initialCheckPending ? INITIAL_DELAY_MS : checkIntervalMinutes * MINUTE_MS);
  }

  status(): CleanupStatus {
    return {
      lastRunAt: this.lastRunAt,
      nextCheckAt: this.nextCheckAt?.toISOString() ?? null,
      lastReport: this.lastReport,
    };
  }

  /** Manual run from the RPC. Rejects instead of queueing when a run is in flight. */
  async runNow(paseo: PaseoApi, dryRun: boolean): Promise<CleanupReport> {
    if (this.stopped) throw new CleanupAbortedError();
    if (this.inFlight) throw new CleanupBusyError();
    this.inFlight = true;
    // Capture after taking the lock: a deferred tick it wakes sees the lock and reschedules.
    this.capture(paseo);
    try {
      const state = await this.settings.read();
      if (state.status !== "ready") throw new Error(`Settings are invalid: ${state.error}`);
      return await this.execute(paseo, state.values, dryRun, "manual");
    } finally {
      this.inFlight = false;
    }
  }

  /** Caller must hold the inFlight lock. */
  private async execute(
    paseo: PaseoApi,
    values: SettingsValues,
    dryRun: boolean,
    trigger: "manual" | "scheduled",
  ): Promise<CleanupReport> {
    if (this.stopped) throw new CleanupAbortedError();
    logInfo("run.trigger", { trigger, dryRun });
    const report = await runCleanup({
      paseo,
      settings: values,
      dryRun,
      trigger,
      signal: this.lifetime.signal,
    });
    this.lastRunAt = report.ranAt;
    this.lastReport = report;
    return report;
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.clearTimer();
    this.nextCheckAt = new Date(Date.now() + delayMs);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick();
    }, delayMs);
    logInfo("schedule.next", { nextCheckAt: this.nextCheckAt.toISOString() });
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.nextCheckAt = null;
  }

  private async tick(): Promise<void> {
    if (this.stopped) return;
    this.initialCheckPending = false;
    if (this.inFlight) {
      logInfo("run.skipped", { reason: "previous run still in progress" });
      this.rescheduleAfterTick(null);
      return;
    }
    this.inFlight = true;
    let intervalMinutes: number | null = null;
    let reschedule = false;
    try {
      let state: SettingsState;
      try {
        state = await this.settings.read();
      } catch (error) {
        logError("settings.read_failed", { message: describeError(error) });
        reschedule = true;
        return;
      }
      if (this.stopped) return;
      if (state.status !== "ready" || !state.values.enabled) {
        // Let the next settings notification schedule again from scratch.
        if (state.status !== "ready") logError("settings.invalid", { error: state.error });
        this.scheduleKey = null;
        this.enabled = false;
        return;
      }
      intervalMinutes = state.values.checkIntervalMinutes;
      if (!this.paseo) {
        logInfo("run.deferred", { reason: "waiting for the first daemon session" });
        this.nextCheckAt = null;
        this.tickWaitingForPaseo = true;
        return;
      }
      try {
        await this.execute(this.paseo, state.values, false, "scheduled");
      } catch (error) {
        if (error instanceof CleanupAbortedError) {
          logInfo("run.aborted");
          return;
        }
        logError("run.failed", { message: describeError(error) });
      }
      reschedule = true;
    } finally {
      this.inFlight = false;
      if (reschedule) this.rescheduleAfterTick(intervalMinutes);
    }
  }

  private rescheduleAfterTick(intervalMinutes: number | null): void {
    // A settings change during the run already scheduled or cancelled the next check.
    if (this.stopped || this.timer || !this.enabled) return;
    const minutes = intervalMinutes ?? this.intervalMinutes;
    this.schedule(minutes * MINUTE_MS);
  }
}
