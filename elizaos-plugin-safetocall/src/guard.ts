/**
 * Optional pre-send guard: wraps actions of another plugin (for example an EVM transfer/swap plugin)
 * so the destination contract is checked with SafeToCall before the wrapped action runs.
 *
 * - warn  (default): the wrapped action always runs; a caution/stop verdict is posted first.
 * - block: a stop verdict on a contract prevents the wrapped action from running. A failed or timed-out check,
 *          a missing chain, an unpaid check (HTTP 402), an unrecognized verdict (for example "safe") or a
 *          malformed answer (for example an empty not_checked[]) also prevents it (fail closed).
 *          Decisions read only the verdict word, never the reason texts.
 * - off:   no check.
 */
import type { Action, ActionResult, HandlerCallback, IAgentRuntime, Memory, Plugin, State } from "@elizaos/core";
import type { CheckResult } from "./client";
import { formatResult } from "./format";
import { type Target, targetFromOptions, targetFromText } from "./parse";
import { clientFor, type GuardMode, readSettings } from "./settings";

export interface GuardOptions {
  /** Overrides SAFETOCALL_GUARD_MODE. */
  mode?: GuardMode;
  /** Finds the destination in the wrapped action's options/message. Default: common option names, then message text. */
  extract?: (options: Record<string, unknown> | undefined, message: Memory) => Target | null;
  /** Fetch override (tests). */
  fetch?: typeof fetch;
}

function defaultExtract(options: Record<string, unknown> | undefined, message: Memory): Target | null {
  return targetFromOptions(options) ?? targetFromText(message.content?.text ?? "");
}

/** No usable verdict: unrecognized value or malformed answer (fail closed). */
function hasNoVerdict(result: CheckResult): boolean {
  return result.kind !== "answer" || result.answer.verdict === null;
}

function isStopOnContract(result: CheckResult): boolean {
  return (
    result.kind === "answer" &&
    result.answer.verdict === "stop" &&
    (result.answer.account?.type === undefined || result.answer.account.type === "contract")
  );
}

export function guardAction(action: Action, opts: GuardOptions = {}): Action {
  const extract = opts.extract ?? defaultExtract;
  return {
    ...action,
    handler: async (
      runtime: IAgentRuntime,
      message: Memory,
      state?: State,
      options?: Record<string, unknown>,
      callback?: HandlerCallback,
      responses?: Memory[],
    ) => {
      const settings = readSettings(runtime);
      const mode: GuardMode = opts.mode ?? settings.guardMode;
      const run = () => action.handler(runtime, message, state, options as never, callback, responses);
      if (mode === "off") return run();

      const target = extract(options, message);
      if (!target) return run(); // nothing to check (no destination address found)

      const chainId = target.chainId ?? settings.defaultChainId;
      if (chainId === undefined) {
        const text = `SafeToCall guard: chain of ${target.address} unknown; not checked.`;
        if (mode === "block") {
          await callback?.({ text: `${text} ${action.name} was not run (guard mode block).` });
          return { success: false, text, error: "safetocall: chain unknown" } satisfies ActionResult;
        }
        await callback?.({ text });
        return run();
      }

      const result = await clientFor(runtime, opts.fetch).check(chainId, target.address);
      const summary = formatResult(result, chainId, target.address);

      if (mode === "block" && (isStopOnContract(result) || hasNoVerdict(result))) {
        const text = `${summary}\n${action.name} was not run (SafeToCall guard mode block).`;
        await callback?.({ text });
        return { success: false, text, data: { safetocall: result }, error: "blocked by SafeToCall guard" } satisfies ActionResult;
      }
      if (result.kind !== "answer" || result.answer.verdict !== "no_flags_found") {
        await callback?.({ text: summary });
      }
      return run();
    },
  };
}

/** Returns a copy of `plugin` whose actions are wrapped with the guard. */
export function guardPlugin(plugin: Plugin, opts: GuardOptions = {}): Plugin {
  return { ...plugin, actions: (plugin.actions ?? []).map((a) => guardAction(a, opts)) };
}
