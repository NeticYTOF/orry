// The handful of questions this program is actually asked, each answered from one docs line.
// Every entry quotes the doc line it comes from so anyone can check it against the docs, and the
// answer is that line verbatim: no model, no sentence chooser, identical every time.
//
// Keep this list small. If it starts growing past the questions people actually ask, that is the
// signal that the general path should be doing the work instead.
interface CanonicalAnswer {
  ask: RegExp;
  answer: string;
  doc: string;
  source: string;
}

const ANSWERS: CanonicalAnswer[] = [
  {
    // "what can i spend ore on?", "what do i spend ore on", "what's ore for"
    ask: /\b(?:what (?:can|do|should) i (?:spend|buy)|spend (?:my )?ore|ore (?:spent )?on|what'?s ore (?:for|used for)|what can ore (?:buy|get me))\b/i,
    answer: "Buy gear for your next build. What you buy is your Physical Loadout.",
    doc: 'Spend your Ore: "Buy gear for your next build. What you buy is your Physical Loadout."',
    source: "Loadout docs",
  },
  {
    // "what prizes are there?", "how much is the raspberry pi 5?", "what can i buy?"
    ask: /\b(?:what prizes|prize list|what can i buy|how much (?:is|are|does) (?:the )?(?:raspberry pi|pi 5|soldering iron|esp32|a domain|bambu lab)|what does .{0,24} cost)\b/i,
    answer: "ESP32 starter kit 30 Ore. Soldering iron kit 80 Ore. Raspberry Pi 5, 8GB 490 Ore.",
    doc: 'Prizes: "ESP32 starter kit 30 Ore", "Soldering iron kit 80 Ore", "Raspberry Pi 5, 8GB 490 Ore".',
    source: "Loadout docs",
  },
  {
    // "can someone help me", "where do i ask", "how do i get help"
    ask: /\b(?:can (?:someone|anyone|somebody) help|someone help|need help|where (?:do|should|can) i ask|how do i get help)\b/i,
    answer:
      "Start by telling us what you're making and where you need a hand. What will you build yourself, and which part are you unsure about?",
    doc: 'Asking about a project: "Start by telling us what you're making and where you need a hand. What will you build yourself, and which part are you unsure about?"',
    source: "Loadout docs",
  },
];

// A money question is never answered from this list: the docs answer those by not answering them.
const MONEY = /\b(?:usd|dollars?|money|cash|paypal|paid|pay|currency|exchange rate)\b/i;

function canonicalAnswer(question: string): CanonicalAnswer | null {
  const asked = String(question || "");
  if (!asked.trim() || MONEY.test(asked)) return null;
  for (const entry of ANSWERS) {
    if (entry.ask.test(asked)) return entry;
  }
  return null;
}

export = { canonicalAnswer, ANSWERS };