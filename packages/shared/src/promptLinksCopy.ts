import {
  APP_REFERENCE_DETAIL_NAME_MAX_CHARS,
  APP_REFERENCE_DETAIL_VALUE_MAX_CHARS,
  APP_REFERENCE_MAX_DETAILS,
  APP_REFERENCE_TITLE_MAX_CHARS,
  APP_REFERENCE_URL_MAX_CHARS,
} from "@t3tools/contracts/composerContext";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import {
  type LinkedPrompt,
  type NewThreadLink,
  parseNewThreadLink as parseNewThreadLinkWith,
  parseThreadLinkPrompt as parseThreadLinkPromptWith,
  PROMPT_LINK_MAX_PROMPT_LENGTH,
  type PromptLinkError,
  type PromptLinkResult,
  type PromptLinkSourceControl,
} from "./promptLinks.ts";

export interface PromptLinkFormatOptions {
  readonly locale?: string | undefined;
}

export function promptLinkErrorMessage(
  error: PromptLinkError,
  resolve: M,
  options?: PromptLinkFormatOptions,
): string {
  switch (error) {
    case "prompt-too-long": {
      const maxLength = options
        ? PROMPT_LINK_MAX_PROMPT_LENGTH.toLocaleString(options.locale)
        : PROMPT_LINK_MAX_PROMPT_LENGTH.toLocaleString("en-US");
      return resolve(
        msg`This prompt is longer than ${{ maxLength }} characters, so T3 Code did not open it.`,
      );
    }
    case "prompt-only-hidden":
      return resolve(
        msg(
          "This prompt had only hidden characters, so it may be malicious. T3 Code did not open it.",
        ),
      );
    case "unreadable-pull-request":
      return resolve(msg("This link names a pull request T3 Code cannot read."));
    case "missing-prompt":
      return resolve(msg("This link has no prompt."));
    case "unreadable-repository":
      return resolve(msg("This link names a repository T3 Code cannot read."));
    case "reference-too-long":
      return resolve(msg("This link's app reference is too long, so T3 Code did not open it."));
    case "reference-not-json":
      return resolve(
        msg("This link's app reference is not valid JSON, so T3 Code did not open it."),
      );
    case "reference-not-object":
      return resolve(
        msg("This link's app reference is not a JSON object, so T3 Code did not open it."),
      );
    case "reference-no-title":
      return resolve(msg("This link's app reference has no title, so T3 Code did not open it."));
    case "reference-empty-title":
      return resolve(
        msg("This link's app reference has an empty title, so T3 Code did not open it."),
      );
    case "reference-title-too-long":
      return resolve(
        msg`This link's app reference has a title longer than ${{ max: String(APP_REFERENCE_TITLE_MAX_CHARS) }} characters, so T3 Code did not open it.`,
      );
    case "reference-url-not-text":
      return resolve(
        msg("This link's app reference has a link that is not text, so T3 Code did not open it."),
      );
    case "reference-url-too-long":
      return resolve(
        msg`This link's app reference has a link longer than ${{ max: String(APP_REFERENCE_URL_MAX_CHARS) }} characters, so T3 Code did not open it.`,
      );
    case "reference-url-unopenable":
      return resolve(
        msg(
          "This link's app reference has a link T3 Code cannot open, so T3 Code did not open it.",
        ),
      );
    case "reference-url-blocked":
      return resolve(
        msg(
          "This link's app reference has a kind of link T3 Code does not open, so T3 Code did not open it.",
        ),
      );
    case "reference-details-not-list":
      return resolve(
        msg(
          "This link's app reference has details that are not a list, so T3 Code did not open it.",
        ),
      );
    case "reference-too-many-details":
      return resolve(
        msg`This link's app reference has more than ${{ max: String(APP_REFERENCE_MAX_DETAILS) }} details, so T3 Code did not open it.`,
      );
    case "reference-detail-not-pair":
      return resolve(
        msg(
          "This link's app reference has a detail that is not a [name, value] pair of text, so T3 Code did not open it.",
        ),
      );
    case "reference-detail-no-name":
      return resolve(
        msg("This link's app reference has a detail without a name, so T3 Code did not open it."),
      );
    case "reference-detail-name-too-long":
      return resolve(
        msg`This link's app reference has a detail name longer than ${{ max: String(APP_REFERENCE_DETAIL_NAME_MAX_CHARS) }} characters, so T3 Code did not open it.`,
      );
    case "reference-detail-value-too-long":
      return resolve(
        msg`This link's app reference has a detail value longer than ${{ max: String(APP_REFERENCE_DETAIL_VALUE_MAX_CHARS) }} characters, so T3 Code did not open it.`,
      );
  }
}

/** @public */
export function parseNewThreadLink(
  search: string,
  sourceControl: PromptLinkSourceControl,
  resolve: M = mSource,
  options?: PromptLinkFormatOptions,
): PromptLinkResult<NewThreadLink> {
  return parseNewThreadLinkWith(search, sourceControl, (error) =>
    promptLinkErrorMessage(error, resolve, options),
  );
}

/** @public */
export function parseThreadLinkPrompt(
  search: string,
  resolve: M = mSource,
  options?: PromptLinkFormatOptions,
): PromptLinkResult<LinkedPrompt | null> {
  return parseThreadLinkPromptWith(search, (error) =>
    promptLinkErrorMessage(error, resolve, options),
  );
}
