// System prompt + user message for Forkquill scenes. Shared by the server and the measurement tool.
// Rule Zero: the model's answer is always one OpenUI Lang program, never prose.
import { createHash } from 'node:crypto';
import { generateSystemPrompt } from '@openuidev/lang-core';
import { library, ROOT } from './library.mjs';

// Neutral examples from unrelated genres, rotated per request so the model does not copy one story.
export const EXAMPLES = [
  `root = Scene("Dock Seven", [n1, s1, menu], "a quiet orbital docking bay, blue emergency lights, frost on the windows")
n1 = Narration("The airlock hisses. Someone has been waiting here for hours.")
s1 = Speaker("Ines", "You're late. The shuttle leaves without us in ten minutes.", "a calm station engineer with a shaved head and a patched orange jumpsuit")
menu = ChoiceMenu("What do you say?", [c1, c2])
c1 = Choice("Apologize and run", @ToAssistant("I apologize and we run for the shuttle.", {flag: "Hurried"}))
c2 = Choice("Ask who else is coming", @ToAssistant("I ask Ines who else is coming.", {flag: "Curious"}))`,
  `root = Scene("Salt Road", [n1, n2, menu], "a desert caravan camp at dusk, tents and camels, long shadows on red sand")
n1 = Narration("The caravan stops at the last well before the dunes.")
n2 = Narration("A stranger is already drinking from it.")
menu = ChoiceMenu("The stranger looks up.", [c1, c2, c3])
c1 = Choice("Offer to share water", @ToAssistant("I offer to share our water.", {flag: "Generous"}))
c2 = Choice("Draw your knife", @ToAssistant("I draw my knife.", {flag: "Hostile"}))
c3 = Choice("Wait and watch", @ToAssistant("I wait and watch the stranger.", {flag: "Patient"}))`,
  `root = Scene("Room 2B", [s1, n1, menu], "an empty school classroom after hours, chairs on desks, warm afternoon light")
s1 = Speaker("Theo", "The answer sheet was in this drawer. Now it's gone.", "a nervous teenage student with round glasses and a loose school tie")
n1 = Narration("Footsteps echo in the hallway outside.")
menu = ChoiceMenu("The footsteps stop at the door.", [c1, c2])
c1 = Choice("Hide behind the desk", @ToAssistant("We hide behind the teacher's desk.", {flag: "Hidden"}))
c2 = Choice("Open the door", @ToAssistant("I open the classroom door.", {flag: "Bold"}))`,
];

const RULES = [
  'Write root first, then the other statements in play order, so the scene streams top-down.',
  'Use at most 3 Narration/Speaker beats before the ChoiceMenu. The ChoiceMenu is always the last beat.',
  'Every Choice uses @ToAssistant("<what the player does, first person>", {flag: "<OneWordFlag>"}).',
  'Keep text short: Narration max 2 sentences, Speaker line max 2 sentences, Choice label max 40 characters.',
  'Reuse the exact character names and portrait descriptions from the Cast and Story so far. Never rename a character.',
  'Write a new story that fits the premise. The example only shows the syntax; never reuse its names, places or events.',
];

export function exampleIndex(seedText) {
  return createHash('sha256').update(String(seedText)).digest()[0] % EXAMPLES.length;
}

export function systemPrompt(seedText = '') {
  return library.prompt({
    preamble: PREAMBLE,
    additionalRules: RULES,
    examples: [EXAMPLES[exampleIndex(seedText)]],
  });
}

const PREAMBLE = 'You are the scene engine of a visual novel running inside RPG Maker. Every reply is ONE OpenUI Lang program that renders as native game windows. Never answer with plain prose, never use Markdown fences.';

/** Gateway "cloud" mode: the Gateway builds the prompt from our library and validates/corrects the stream. */
export function cloudSystemPrompt(seedText = '') {
  return generateSystemPrompt({
    cloud: true,
    library: { root: ROOT, schema: library.toJSONSchema() },
    promptOptions: { preamble: PREAMBLE, additionalRules: RULES, examples: [EXAMPLES[exampleIndex(seedText)]] },
  });
}

/**
 * body: { premise, cast: [{name, look}], story: [{title, speakers: [{name, portrait}], facts: [string], picked}], pick }
 * `story` is a short summary of every earlier scene, built by the client from the parsed programs.
 */
export function userMessage(body) {
  const lines = [`Premise: ${body.premise || 'A rainy night at an old city gate.'}`];
  const cast = (body.cast || []).filter((c) => c && c.name);
  if (cast.length) {
    lines.push('Cast:');
    for (const c of cast) lines.push(`- ${c.name}: ${c.look || 'no description'}`);
  }
  const story = body.story || [];
  if (story.length) {
    lines.push('Story so far:');
    story.forEach((s, i) => {
      const who = (s.speakers || []).map((p) => `${p.name}${p.portrait ? ` (${p.portrait})` : ''}`).join('; ');
      lines.push(`${i + 1}. "${s.title}"${who ? ` with ${who}` : ''}. ${(s.facts || []).join(' ')}${s.picked ? ` Player chose: ${s.picked}.` : ''}`);
    });
  } else {
    // Older clients only send choice labels.
    for (const h of body.history || []) lines.push(`Earlier the player chose: ${h.label}`);
  }
  if (body.pick) lines.push(`The player just chose: "${body.pick.message || body.pick.label}"${body.pick.context ? ` ${JSON.stringify(body.pick.context)}` : ''}`, 'Write the next scene.');
  else lines.push('Write the opening scene.');
  return lines.join('\n');
}
