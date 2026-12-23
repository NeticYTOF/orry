// The curated answers are served with no model in the loop, so a loose ask is a confident wrong
// answer: "how do i join two projects together" got the RSVP line and "how do i submit a ticket"
// got the how-to-submit-a-project answer. These tests hold both ends: every entry still answers its
// own question, and a near miss that looks similar stays unanswered.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const canonical = require("./canonical");

const ANSWERS: Array<[string, string]> = [
  ["how much is the raspberry pi 5", "400 Ore"],
  ["how much is the soldering iron", "80 Ore"],
  ["what are the tracks", "LV.20"],
  ["which track should i pick", "Pick the track that matches the work"],
  ["what discount do i get at level 15", "LV.15 at 178"],
  ["what happens if my teammate gets banned", "frozen with them"],
  ["what happens if my project gets banned", "pending for every teammate"],
  ["when does loadout start", "No start date is confirmed"],
  ["can i work with a team", "four collaborators"],
  ["can i work alone", "work alone"],
  ["do i need a team", "work alone"],
  ["can i do this solo", "work alone"],
  ["how do i submit a project", "public source"],
  ["how do i ship it", "public source"],
  ["how do i join", "rsvp.soon.it/loadout"],
  ["how much does shipping to india cost", "not confirmed"],
  ["do you deliver to brazil", "not confirmed"],
  ["what happens if my project gets rejected", "no minimum hours"],
  ["what is loadout", "Hack Club YSWS"],
  ["whats loadout", "Hack Club YSWS"],
  ["whats the point of loadout", "Hack Club YSWS"],
  ["how many hours do i need to ship", "A first ship has no minimum"],
  ["who can join", "13 to 18"],
  ["can i join if im 19", "13 to 18"],
  ["am i eligible", "Hack Club Auth"],
  ["do i need to be in high school", "13 to 18"],
  ["what are the shop items", "eight items"],
  ["what is hackatime", "planned time tracking tools"],
  ["what happens if i fake my hours", "does not take it away"],
  ["what prizes are there", "eight items"],
  ["what can i spend my ore on", "Physical Loadout"],
];

// These look like the curated questions and are not: the verb matches, the question does not.
const NEAR_MISSES = [
  "how do i join two projects together",
  "how do i submit a ticket",
  "how do i submit a bug report",
  "can i join two projects",
  "what is the shipping checklist",
  "what is the digital loadout",
  "when does the era start",
  "how much does a domain cost in usd",
  "how do i win",
  // One word of these matches a curated question; the rest asks something else.
  "can i use an esp32 in my project",
  "is an ssd required",
  "how many hours does review take",
  "how many hours have i logged",
  "hackatime isnt tracking my hours",
  "why was my project rejected",
  "what is the loadout repo",
  "the rsvp link doesnt work",
  "how do i ship to production",
  "can i switch which track my project is in",
  "eligibility for custom orders",
];

test("every curated answer still answers the question it was written for", () => {
  for (const [question, expected] of ANSWERS) {
    const hit = canonical.canonicalAnswer(question, "loadout");
    assert.ok(hit, `no curated answer for: ${question}`);
    assert.match(hit.answer, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), question);
  }
});

test("a question that only looks like a curated one is left to the answer path", () => {
  for (const question of NEAR_MISSES) {
    const hit = canonical.canonicalAnswer(question, "loadout");
    assert.equal(hit, null, `curated answer fired on: ${question} -> ${hit && hit.answer}`);
  }
});

test("no curated answer is served to another program", () => {
  for (const [question] of ANSWERS) {
    assert.equal(canonical.canonicalAnswer(question, "acme"), null, question);
  }
});

export {};
