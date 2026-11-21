import * as Dialog from "../../components/ui/Dialog";
import { buildNewThreadLink, type LinkedPrompt } from "@t3tools/shared/promptLinks";
import { getMessages, msg, type M } from "gt-react-native";

import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import {
  getComposerDraftSnapshot,
  rememberComposerDraftSelection,
  replaceComposerDraftAttachments,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { requestLinkedComposerFocus } from "./linked-composer-focus";
import { linkedThreadDraftAction, promptLinkNotice } from "./prompt-link-model";

export function showPromptLinkNotice(m: M, notice: string, onDismiss?: () => void): void {
  Dialog.alert(m(msg("Prompt from a link")), notice, [{ text: m(msg("OK")), onPress: onDismiss }]);
}

function replaceDraftWithPrompt(draftKey: string, text: string): void {
  replaceComposerDraftAttachments(draftKey, []);
  setComposerDraftText(draftKey, text);
  // A composer already showing this thread clamps its caret to the old (empty) text otherwise.
  rememberComposerDraftSelection(draftKey, text, { start: text.length, end: text.length });
}

export async function applyLinkedPromptToThreadDraft(
  draftKey: string,
  prompt: LinkedPrompt,
): Promise<void> {
  const m = await getMessages();
  try {
    await waitForComposerDraftsLoaded();
  } catch {
    Dialog.alert(
      m(msg("Could not open link")),
      m(msg("Drafts could not be loaded, so the prompt was not added.")),
    );
    return;
  }
  const notice = promptLinkNotice({ hiddenCharacters: prompt.hiddenCharacters }, m);
  const draft = getComposerDraftSnapshot(draftKey);
  const action = linkedThreadDraftAction(draft.text, prompt.text, draft.attachments.length > 0);
  // Focus waits for the dialog: the keyboard would otherwise open under it.
  const focusComposer = () => requestLinkedComposerFocus(draftKey);
  if (action !== "ask") {
    if (action === "fill") replaceDraftWithPrompt(draftKey, prompt.text);
    showPromptLinkNotice(m, notice, focusComposer);
    return;
  }
  Dialog.alert(m(msg("Linked prompt ready. Replace draft?")), notice, [
    { text: m(msg("Keep mine")), style: "cancel", onPress: focusComposer },
    {
      text: m(msg({ context: "verb, replaces the draft" })`Replace`),
      onPress: () => {
        replaceDraftWithPrompt(draftKey, prompt.text);
        focusComposer();
      },
    },
  ]);
}

export async function copyPromptLink(prompt: string): Promise<void> {
  const m = await getMessages();
  if (!(await tryCopyTextWithHaptic(buildNewThreadLink({ prompt }), { target: "prompt link" }))) {
    Dialog.alert(m(msg("Could not copy")), m(msg("Try again.")));
  }
}
