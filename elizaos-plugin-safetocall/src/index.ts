import type { Plugin } from "@elizaos/core";
import { CHECK_CONTRACT_DESCRIPTION, checkContractAction } from "./actions/checkContract";

export { checkContractAction, createCheckContractAction, CHECK_CONTRACT_DESCRIPTION } from "./actions/checkContract";
export { guardAction, guardPlugin, type GuardOptions } from "./guard";
export {
  SafeToCallClient,
  malformedReason,
  normalizeAnswer,
  normalizeVerdict,
  SCHEMA_VERSION,
  type AnswerSignature,
  type CheckResult,
  type EvidenceLink,
  type ClientOptions,
  type SafeToCallAnswer,
  type Verdict,
} from "./client";
export { readSettings, type GuardMode, type SafeToCallSettings } from "./settings";
export { targetFromOptions, targetFromText, chainFromText } from "./parse";

/**
 * SafeToCall plugin for ElizaOS: one action (CHECK_CONTRACT_BEFORE_SEND). No provider or evaluator:
 * each check is a paid API call, so it runs only when the action is chosen (or through the optional
 * guard, see guardPlugin).
 */
export const safeToCallPlugin: Plugin = {
  name: "safetocall",
  description: CHECK_CONTRACT_DESCRIPTION,
  actions: [checkContractAction],
};

export default safeToCallPlugin;
