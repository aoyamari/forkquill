// Visual-novel component library for OpenUI Lang (spike subset).
// Shared by the browser bundle (parser) and the server (system prompt).
import { createLibrary, defineComponent, action } from '@openuidev/lang-core';
import { z } from 'zod';

const C = (name, props, description) => defineComponent({ name, props: z.object(props), description, component: null });

export const Narration = C('Narration', {
  text: z.string().describe('Narrator text shown in the message window. Max ~3 short sentences.'),
}, 'Narration shown in the native RPG Maker message window.');

export const Speaker = C('Speaker', {
  name: z.string().describe('Character name, shown as the first line of the message.'),
  line: z.string().describe('What the character says.'),
  portrait: z.string().optional().describe('Short visual description of the character, used to generate a portrait image.'),
}, 'A character speaking one line. The portrait appears as an on-screen picture.');

export const Choice = C('Choice', {
  label: z.string().describe('Choice text, max 40 characters.'),
  action: action().optional().describe('Usually @ToAssistant("what the player does", {flag: "Trust"}).'),
}, 'One option in a ChoiceMenu.');

export const ChoiceMenu = C('ChoiceMenu', {
  prompt: z.string().describe('Short question above the choices.'),
  choices: z.array(Choice.ref).describe('2 to 4 choices.'),
}, 'Branching choice menu (native RPG Maker command window).');

export const Scene = C('Scene', {
  title: z.string().describe('Scene title.'),
  beats: z.array(z.union([Narration.ref, Speaker.ref, ChoiceMenu.ref])).describe('Beats in play order. End with exactly one ChoiceMenu.'),
  background: z.string().optional().describe('Short visual description of the location, used to generate a background image.'),
}, 'One visual-novel scene. Always the root.');

export const library = createLibrary({
  root: 'Scene',
  components: [Scene, Narration, Speaker, ChoiceMenu, Choice],
});
export const ROOT = 'Scene';
