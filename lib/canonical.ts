// The handful of questions this program is actually asked, each answered from one docs line.
// Every entry quotes the doc line it comes from so anyone can check it against the docs, and the
// answer is that line verbatim: no model, no sentence chooser, identical every time.
//
// Keep this list small. If it starts growing past the questions people actually ask, that is the
// signal that the general path should be doing the work instead.
import askWords = require("./askWords");

interface CanonicalAnswer {
  ask: RegExp;
  // The content words this question is made of. A message with any other content word is asking
  // something else, and goes to the docs instead: "is an ssd required?" is not a price question.
  words: string;
  // A part that varies freely (a place, an age, a level) and is left out of that check.
  ignore?: RegExp;
  answer: string;
  doc: string;
  source: string;
}

const ANSWERS: CanonicalAnswer[] = [
  {
    // "what is loadout?", "what's loadout?"
    // The model's answer led with the two Loadout nouns instead of what the program is.
    ask: /\bwhat(?:'s|s| is) (?:the )?loadout\b|\bwhat(?:'s|s| is) the (?:point|goal|aim) of (?:loadout|this|the program)\b|\bwhat is this program\b/i,
    words: "point goal aim",
    answer:
      "Loadout is a Hack Club YSWS, a You Ship We Ship program for technical builders. You build in four tracks (Tools, Systems, Compute, Hardware), level each track up to LV.20, and earn permanent discounts on gear in that track.",
    doc: 'FAQ: "A technical builder YSWS, a Hack Club You Ship, We Ship program. You build in four tracks (Tools, Systems, Compute, Hardware), level each track up to LV.20, and earn permanent discounts on gear in that track."',
    source: "Loadout docs",
  },
  {
    // "how many hours do i need to ship?"
    // The docs set no minimum for a first ship; the only hour rule is the five new hours for a
    // later version. The model answered a first-ship question with the repeat-ship rule.
    ask: /\bhow many hours\b(?![\s\S]*\b(?:lv\.?|level)\s*\d)|\bminimum hours\b|\bhours (?:do i|to) (?:need|ship)\b/i,
    words: "many hours minimum need ship submit first project",
    answer:
      "A first ship has no minimum, and neither does a resubmit after changes. An update of an approved project needs new work and at least five new approved hours, and hours already paid do not earn again.",
    doc: 'Shipping checklist: "That five-hour minimum applies only to an update of an approved project. A first ship has no minimum, and neither does a resubmit after changes." Economy: "Hours already paid do not earn again."',
    source: "Loadout docs",
  },
  {
    // "when does loadout start?", "when is loadout starting?", "is there a start date?"
    ask: /\b(?:when (?:does|will|is) (?:loadout|it|(?:this|the) (?:ysws|program)) (?:start|starting|begin|beginning|open|opening|launch|launching)|start date|when do we start)\b/i,
    words: "start starting begin beginning open opening launch launching date",
    answer: "No start date is confirmed. RSVP for updates.",
    doc: 'Timeline: "No start date has been confirmed. Dates will be shared when they are." FAQ: "When does it start? No start date is confirmed. RSVP for updates."',
    source: "Loadout docs",
  },
  {
    // "what happens if my teammate gets banned?", "is my project banned?"
    // "what happens if my teammate gets banned" was answered with the team-and-tracks definition,
    // because the word "teammate" matched that entry and nothing looked at "banned". The bans page
    // has a section for each of these.
    ask: /\b(?:teammates?|team ?mates?|team members?|collaborators?)\b[\s\S]*\bbann?(?:ed|ing)?\b|\bbann?(?:ed|ing)?\b[\s\S]*\b(?:teammates?|team ?mates?|collaborators?)\b/i,
    words: "happens teammate team mate member collaborator ban banned",
    answer:
      "A banned teammate's share is frozen with them. Approving a team ship would confirm their share, so the whole approval waits until their ban is lifted, and the other teammates' pending Ore stays pending meanwhile.",
    doc: 'Bans: "A banned teammate is frozen with them. Approving a team ship would confirm their share, so the whole approval waits until their ban is lifted. The other teammates\' pending Ore stays pending meanwhile."',
    source: "Loadout site",
  },
  {
    // "what happens if my project gets banned?"
    ask: /\bproject (?:gets |is |was )?banned\b|\bbanned project\b/i,
    words: "happens project ban banned",
    answer:
      "A banned project's pending Ore stays pending for every teammate and isn't confirmed while the ban holds, its approved hours stop counting toward levels, Track XP, shop discounts and Requisitions, and there's no route to lift a project ban yet.",
    doc: "Bans: \"Its pending Ore stays pending for every teammate. It isn't confirmed while the project is banned. There's no route to lift a project ban yet. Its approved hours stop counting anywhere: your levels, Track XP, shop discounts and Requisitions, Custom Order eligibility and hours, and the current Era.\"",
    source: "Loadout site",
  },
  {
    // "can i work with a team?", "can i have collaborators?", "can i work across tracks?",
    // "can i work alone?"
    // "can i work alone" got the docs-gap line ("I don't have that one") while the docs answer it:
    // collaborators are something an owner can invite, so solo is the default.
    ask: /\b(?:work (?:with|in) (?:a )?team|with a team|teammates?|collaborators?|work across tracks|two tracks|work (?:alone|solo)|\bsolo\b|by myself|do i need (?:a )?team(?:mates?)?|without a team|no team)\b/i,
    words:
      "team teammate mate work working alone solo myself by collaborator friend without no many across two track together people",
    answer:
      "You can work alone or with a team: collaborators are optional, a project owner can invite up to four collaborators, and the team's Ore is split by each person's approved hours. Each project has one track, so work in two tracks goes into two projects.",
    doc: 'FAQ: "Can I work across tracks or with a team? Yes. Each project has one track, so work in two tracks goes into two projects. A project owner can invite up to four collaborators, and the team Ore is split by each person approved hours."',
    source: "Loadout docs",
  },
  {
    // "how much is shipping to india?", "do you deliver to my country?"
    // 05-eligibility.md is explicit: delivery countries are not confirmed, do not state them as
    // fact. The old answer invented "you can choose a delivery region" and a tax position.
    ask: /^(?!.*\bhow (?:do|can|to)\b(?! you\b)).*\b(?:shipping|ship (?:it )?to|delivery|deliver(?:ed)? to|postage|customs)\b/i,
    words:
      "shipping ship deliver delivered delivery postage customs much cost fee free prize country international internationally worldwide",
    ignore: /\bto (?:the )?[a-z]+(?: [a-z]+)?[\s?!.]*$/i,
    answer:
      "Prize delivery countries are not confirmed yet. When they are, the team will share them, so RSVP for updates.",
    doc: 'Eligibility, Unconfirmed: "Prize delivery countries, participation numbers, sponsors, dates, funding, live shop stock, and final prices are not confirmed. Do not state any of these as fact. If a builder asks, say it is not confirmed yet and point them at the RSVP rather than inventing a number."',
    source: "Loadout docs",
  },
  {
    // "what happens if my project gets rejected?", "can i resubmit?"
    ask: /\b(?:project (?:gets |got )?rejected|gets rejected|rejected|sent back|resubmit)\b/i,
    words: "happens project ship rejected sent back resubmit again after changes now next",
    answer:
      "The team sends it back with a short written reason. Fix the problem and send it back in: your recorded hours stay on file, and a resubmit after changes has no minimum hours.",
    doc: 'Project review: "the written reason explains the problem and what we\'d need to see to check it again. Fix the problem, add any new journal entries, and send it back in. Your recorded hours stay on file while you do that." Shipping: "That five-hour minimum applies only to an update of an approved project. A first ship has no minimum, and neither does a resubmit after changes."',
    source: "Loadout site",
  },
  {
    // "how do i submit a project?", "how do i ship it?"
    ask: /\bhow (?:do|can) i (?:submit|ship|hand in)\b(?!\s+(?:a |an |the )?(?:tickets?|bugs?|reports?|forms?|pull requests?))|\bhow to (?:submit|ship)\b|\bwhere do i submit\b/i,
    words: "submit ship hand project",
    answer:
      "Share a working version with public source, instructions, and evidence, and explain what you built, any AI help, and what still needs work. The team then checks the project and your hours and either accepts it or sends it back with a short written reason.",
    doc: 'The loop: "3. Share a working version with public source, instructions, and evidence. Explain what you built, any AI help, and what still needs work. 4. Get your work reviewed. The team checks the project and your hours, then accepts it or sends it back with a short written reason."',
    source: "Loadout docs",
  },
  {
    // "what is hackatime?", "do i need to track my time?"
    // The model invented what Hackatime does ("records time straight from your editor"), that
    // software projects need it, and that "its connection isn't live yet". The docs say only that
    // it and Lapse are the planned time tracking tools.
    ask: /\bhackatime\b|\blapse\b|\btime track(?:ing|er)\b|\btrack (?:my )?time\b/i,
    words: "hackatime lapse track tracking tracker time journal required",
    answer: "Hackatime (software) and Lapse (hardware) are the planned time tracking tools. A journal is optional.",
    doc: 'The loop: "Hackatime (software) and Lapse (hardware) are the planned time tracking tools." Eligibility: "A journal is optional. Hackatime and Lapse are the planned tracking tools."',
    source: "Loadout docs",
  },
  {
    // "what happens if i fake my hours?", "can i get banned?"
    // The model added "pending Ore is held", which the docs do not say.
    ask: /\bfake (?:my |the )?hours\b|\bpad(?:ded|ding)? (?:my |the )?hours\b|\bfraud\b|\b(?:get|gets|getting) (?:me |you |someone |people )?banned\b|\bban me\b/i,
    words: "happens fake pad padded padding hours fraud ban banned count counts as",
    answer:
      "Fake or padded hours, copied work presented as your own, and invented evidence are fraud and can lead to a ban. A ban freezes your Ore; it does not take it away.",
    doc: 'Economy: "Fake or padded hours, copied work presented as your own, and invented evidence are fraud and can lead to a ban. A ban freezes your Ore; it does not take it away."',
    source: "Loadout docs",
  },
  {
    // "who can join?", "can i join if im 19?", "am i eligible?"
    // The model answered this one with "LOADOUT doesn't ask for your birthday", which is not in the
    // docs. Eligibility is a question people decide by, so it gets the docs' own line.
    ask: /\bwho can join\b|\bcan i (?:join|take part|participate)\b(?![\s\S]*\bprojects?\b)|\bam i eligible\b|\bwhat age\b|\bhow old (?:do|must|should)\b|\beligibility\b|\bneed to be (?:in )?(?:high ?school|a student)\b|\bdo i have to be (?:in )?(?:high ?school|a student)\b/i,
    words: "join take part participate eligible eligibility age old year yr high school highschool student",
    ignore: /\b\d+\b/g,
    answer:
      "High-school students aged 13 to 18, including people who have not shipped a project before. Eligibility is decided from your Hack Club Auth verification status.",
    doc: 'FAQ: "Who can join? High-school students aged 13 to 18, including people who have not shipped a project before. Eligibility is decided from your Hack Club Auth verification status."',
    source: "Loadout docs",
  },
  {
    // "how do i join?", "how do i sign up?", "where do i rsvp?"
    ask: /\bhow (?:do|can) i (?:join|sign up|register)\b(?![\s\S]*\bprojects?\b)|\brsvp\b|\bsign ?up\b/i,
    words: "join sign signup up register rsvp",
    answer:
      "RSVP at rsvp.soon.it/loadout and follow along in the Loadout Slack. RSVP is interest, not acceptance or enrollment.",
    doc: 'FAQ: "How do I join? RSVP at rsvp.soon.it/loadout and follow along in Slack #loadout. RSVP is interest, not acceptance or enrollment."',
    source: "Loadout docs",
  },
  {
    // "what can i spend ore on?", "what do i spend ore on", "what's ore for"
    ask: /\b(?:what (?:can|do|should) i spend|spend (?:my )?ore|ore (?:spent )?on|what'?s ore (?:for|used for)|what can ore (?:buy|get me))\b/i,
    words: "spend spent ore used use buy",
    answer: "Buy gear for your next build. What you buy is your Physical Loadout.",
    doc: 'What is Loadout: "the gear you buy with what they earned becomes your Physical Loadout".',
    source: "Loadout docs",
  },
  {
    // "how much is the raspberry pi 5?" and friends: the price of the thing that was asked about,
    // not the whole table. These sit before the prize-list entry so the specific question wins.
    ask: /(?=.*\b(?:how much|how many|prices?|costs?)\b).*\b(?:raspberry pi|pi 5)\b/i,
    words: "how much many price cost ore in shop raspberry pi 5 8gb",
    answer: "Raspberry Pi 5, 8GB is 400 Ore.",
    doc: 'Prizes: "Raspberry Pi 5, 8GB | 400 Ore".',
    source: "Loadout docs",
  },
  {
    ask: /(?=.*\b(?:how much|how many|prices?|costs?)\b).*\b(?:soldering iron)\b/i,
    words: "how much many price cost ore in shop soldering iron kit",
    answer: "The soldering iron kit is 80 Ore.",
    doc: 'Prizes: "Soldering iron kit | 80 Ore".',
    source: "Loadout docs",
  },
  {
    ask: /(?=.*\b(?:how much|how many|prices?|costs?)\b).*\b(?:esp32)\b/i,
    words: "how much many price cost ore in shop esp32 starter kit",
    answer: "The ESP32 starter kit is 30 Ore.",
    doc: 'Prizes: "ESP32 starter kit | 30 Ore".',
    source: "Loadout docs",
  },
  {
    ask: /(?=.*\b(?:how much|how many|prices?|costs?)\b).*\b(?:samsung t7|ssd)\b/i,
    words: "how much many price cost ore in shop samsung t7 ssd 1tb",
    answer: "The Samsung T7 SSD, 1TB, is 630 Ore.",
    doc: 'Prizes: "Samsung T7 SSD, 1TB | 630 Ore".',
    source: "Loadout docs",
  },
  {
    ask: /(?=.*\b(?:how much|how many|prices?|costs?)\b).*\b(?:domain)\b/i,
    words: "how much many price cost ore in shop domain project",
    answer: "A domain for your project is 25 Ore.",
    doc: 'Prizes: "A domain for your project | 25 Ore".',
    source: "Loadout docs",
  },
  {
    ask: /(?=.*\b(?:how much|how many|prices?|costs?)\b).*\b(?:bambu|a1 mini)\b/i,
    words: "how much many price cost ore in shop bambu lab a1 mini 3d printer",
    answer: "The Bambu Lab A1 Mini 3D printer is 505 Ore.",
    doc: 'Prizes: "Bambu Lab A1 Mini 3D printer | 505 Ore".',
    source: "Loadout docs",
  },
  {
    ask: /(?=.*\b(?:how much|how many|prices?|costs?)\b).*\b(?:framework 16|framework laptop)\b/i,
    words: "how much many price cost ore in shop framework 16 laptop prebuilt",
    answer: "The Framework 16 laptop, prebuilt, is 4,230 Ore.",
    doc: 'Prizes: "Framework 16 laptop, prebuilt | 4,230 Ore".',
    source: "Loadout docs",
  },
  {
    // "what prizes are there?", "how much is the raspberry pi 5?", "what can i buy?"
    ask: /\b(?:what prizes|prize list|what can i buy|what(?:'s|s| are) (?:in )?the (?:shop|prizes)|shop items?|shop list|what items|what can i get)\b/i,
    words: "prize list buy shop item ore available catalog",
    answer:
      "The working list has eight items: ESP32 starter kit 30 Ore, soldering iron kit 80 Ore, Raspberry Pi 5 400 Ore, Samsung T7 SSD 630 Ore, a project domain 25 Ore, Bambu Lab A1 Mini 505 Ore, an enclosed 3D printer 710 Ore, and a Framework 16 laptop 4,230 Ore. Prices are provisional examples before discounts, and nothing can be ordered yet.",
    doc: 'Prizes: "ESP32 starter kit | 30 Ore", "Soldering iron kit | 80 Ore", "Raspberry Pi 5, 8GB | 400 Ore", "Samsung T7 SSD, 1TB | 630 Ore", "A domain for your project | 25 Ore", "Bambu Lab A1 Mini 3D printer | 505 Ore", "Enclosed 3D printer | 710 Ore", "Framework 16 laptop, prebuilt | 4,230 Ore".',
    source: "Loadout docs",
  },
  {
    // "what discount do i get at level 15?", "how many hours for LV.18?"
    // The live docs page carries the milestone table; the answer path only knew the LV.15 and LV.20
    // endpoints and said the steps in between were unset, which understates what is published.
    ask: /\b(?:lv\.?|level)\s*\d{1,2}\b.*\b(?:discount|off|hours|percent)\b|\b(?:discount|hours)\b.*\b(?:lv\.?|level)\s*\d{1,2}\b|\bwhat discount do i get\b|\blevel milestones?\b|\bmax(?:imum)? discount\b|\bmost you can get off\b/i,
    words: "level lv discount off hours percent much many reach max maximum most milestone",
    ignore: /\b(?:lv\.?)?\d+\b/gi,
    answer:
      "The published milestones are LV.5 at 23 approved hours (1.9% off), LV.8 at 58 (4.8%), LV.11 at 104 (8.7%), LV.15 at 178 (15%), LV.18 at 236 (17.9%) and LV.20 at 275 (20%). The site calls these numbers a draft, and the cap is 20% off from your level plus 10% from one Requisition.",
    doc: 'Levels: "LV. 5 23 h 1.9% off / LV. 8 58 h 4.8% off / LV. 11 104 h 8.7% off / LV. 15 178 h 15% off / LV. 18 236 h 17.9% off / LV. 20 275 h 20% off" and "These numbers are a draft." "Up to 30% off - 20% from your level - +10% from one ticket."',
    source: "Loadout site",
  },
  {
    // "which track should i pick?", "what track does my project go in?"
    // "which track should i pick" was answered with the four-track definition, which tells you what
    // the tracks are and nothing about choosing. The site's own examples are the answer to the ask.
    ask: /\bwhich track\b|\bwhat track (?:should|do|does|is|would)\b|\bwhich of the (?:four )?tracks\b|\bhow do i (?:pick|choose) a track\b/i,
    words: "track four pick choose go project best",
    answer:
      "Pick the track that matches the work: Tools (a command-line tool that removes a repeated step), Systems (a small database or chat server others can use), Compute (a program that runs a model on a GPU), or Hardware (a custom circuit board or a robot). One track per project, and all of its approved hours level that track.",
    doc: 'Pick your track: "e.g. A command-line tool that removes a repeated step." / "e.g. A small database or chat server others can use." / "e.g. A program that runs a machine-learning model on a GPU." / "e.g. A custom circuit board or a robot." "One track per project. All of its approved hours level up that track."',
    source: "Loadout site",
  },
  {
    // "how many tracks are there?", "what are the four tracks?"
    ask: /\bhow many (?:builder )?tracks\b|\bwhat (?:are the )?(?:four )?tracks\b/i,
    words: "many builder track four",
    answer:
      "You build in four tracks (Tools, Systems, Compute, Hardware), level each track up to LV.20, and earn permanent discounts on gear in that track.",
    doc: 'What is Loadout: "You build in four tracks (Tools, Systems, Compute, Hardware), level each track up to LV.20, and earn permanent discounts on gear in that track."',
    source: "Loadout docs",
  },
];

// A money question is never answered from this list: the docs answer those by not answering them.
const MONEY = /\b(?:usd|dollars?|money|cash|paypal|paid|pay|currency|exchange rate)\b/i;

function canonicalAnswer(question: string, programId: string | null = null): CanonicalAnswer | null {
  const asked = String(question || "");
  // These answers are Loadout's own numbers and Loadout's own rules. Another program asking
  // "how much is the raspberry pi 5" was answered with Loadout's price list, because nothing
  // checked which program was speaking.
  if (programId && programId !== "loadout") return null;
  if (!asked.trim() || MONEY.test(asked)) return null;
  for (const entry of ANSWERS) {
    if (!entry.ask.test(asked)) continue;
    const checked = entry.ignore ? asked.replace(entry.ignore, " ") : asked;
    if (askWords.extraWords(checked, entry.words).length === 0) return entry;
  }
  return null;
}

export = { canonicalAnswer, ANSWERS };
