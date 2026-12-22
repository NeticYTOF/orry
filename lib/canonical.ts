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
    doc: 'What is Loadout: "the gear you buy with what they earned becomes your Physical Loadout".',
    source: "Loadout docs",
  },
  {
    // "how much is the raspberry pi 5?" and friends: the price of the thing that was asked about,
    // not the whole table. These sit before the prize-list entry so the specific question wins.
    ask: /\b(?:raspberry pi|pi 5)\b/i,
    answer: "Raspberry Pi 5, 8GB is 400 Ore.",
    doc: 'Prizes: "Raspberry Pi 5, 8GB | 400 Ore".',
    source: "Loadout docs",
  },
  {
    ask: /\bsoldering iron\b/i,
    answer: "The soldering iron kit is 80 Ore.",
    doc: 'Prizes: "Soldering iron kit | 80 Ore".',
    source: "Loadout docs",
  },
  {
    ask: /\besp32\b/i,
    answer: "The ESP32 starter kit is 30 Ore.",
    doc: 'Prizes: "ESP32 starter kit | 30 Ore".',
    source: "Loadout docs",
  },
  {
    ask: /\bsamsung t7\b|\bssd\b/i,
    answer: "The Samsung T7 SSD, 1TB, is 630 Ore.",
    doc: 'Prizes: "Samsung T7 SSD, 1TB | 630 Ore".',
    source: "Loadout docs",
  },
  {
    ask: /\ba domain\b|\bdomain for (?:your|my) project\b/i,
    answer: "A domain for your project is 25 Ore.",
    doc: 'Prizes: "A domain for your project | 25 Ore".',
    source: "Loadout docs",
  },
  {
    ask: /\bbambu\b|\ba1 mini\b/i,
    answer: "The Bambu Lab A1 Mini 3D printer is 505 Ore.",
    doc: 'Prizes: "Bambu Lab A1 Mini 3D printer | 505 Ore".',
    source: "Loadout docs",
  },
  {
    ask: /\bframework 16\b|\bframework laptop\b/i,
    answer: "The Framework 16 laptop, prebuilt, is 4,230 Ore.",
    doc: 'Prizes: "Framework 16 laptop, prebuilt | 4,230 Ore".',
    source: "Loadout docs",
  },  {
    // "what prizes are there?", "how much is the raspberry pi 5?", "what can i buy?"
    ask: /\b(?:what prizes|prize list|what can i buy|how much (?:is|are|does) (?:the )?(?:raspberry pi|pi 5|soldering iron|esp32|a domain|bambu lab)|what does .{0,24} cost)\b/i,
    answer: "The working list has eight items: ESP32 starter kit 30 Ore, soldering iron kit 80 Ore, Raspberry Pi 5 400 Ore, Samsung T7 SSD 630 Ore, a project domain 25 Ore, Bambu Lab A1 Mini 505 Ore, an enclosed 3D printer 710 Ore, and a Framework 16 laptop 4,230 Ore. Prices are provisional examples before discounts, and nothing can be ordered yet.",
    doc: 'Prizes: "ESP32 starter kit | 30 Ore", "Soldering iron kit | 80 Ore", "Raspberry Pi 5, 8GB | 400 Ore", "Samsung T7 SSD, 1TB | 630 Ore", "A domain for your project | 25 Ore", "Bambu Lab A1 Mini 3D printer | 505 Ore", "Enclosed 3D printer | 710 Ore", "Framework 16 laptop, prebuilt | 4,230 Ore".',
    source: "Loadout docs",
  },
  {
    // "how many tracks are there?", "what are the four tracks?"
    ask: /\bhow many (?:builder )?tracks\b|\bwhat (?:are the )?(?:four )?tracks\b/i,
    answer:
      "You build in four tracks (Tools, Systems, Compute, Hardware), level each track up to LV.20, and earn permanent discounts on gear in that track.",
    doc: 'What is Loadout: "You build in four tracks (Tools, Systems, Compute, Hardware), level each track up to LV.20, and earn permanent discounts on gear in that track."',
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
