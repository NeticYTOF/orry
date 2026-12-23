// Fixed answers and question rewrites are matched by pattern, and a pattern sees only the part it
// matched: "is an ssd required?" matched the SSD price, "how many hours to max a track?" matched
// "how many tracks". Each of them therefore lists the words its question is made of, and a message
// with any other content word is a different question.

// Words that never change what is being asked. "why" and negations are deliberately absent.
const FILLER = new Set(
  (
    "a an the this that these it its is are was were be am do does did will would can could should shall may " +
    "i im ive id me my we us our you your u ur they their there theres here one some any all every each " +
    "to in of for on at and or so if then with about exactly actually really just even also ever " +
    "what whats how hows when whens where wheres who whos which " +
    "have has had get gets got getting need want wanna going gonna know tell explain mean " +
    "hey hi hello yo ok okay pls plz please thanks thx btw um hmm guys anyone everyone someone " +
    "orry loadout loadouts ysws program s re ll"
  ).split(" "),
);

function stem(word: string): string {
  return word.length > 3 ? word.replace(/(?:es|s|e)$/, "") : word;
}

function tokens(text: string): string[] {
  return (
    String(text || "")
      .toLowerCase()
      .replace(/<[^>]*>/g, " ")
      .replace(/['’]/g, "")
      .match(/[a-z0-9]+/g) || []
  );
}

// The content words of the message that the question's own word list does not account for.
function extraWords(text: string, words: string): string[] {
  const known = new Set(tokens(words).map(stem));
  return tokens(text).filter((word) => !FILLER.has(word) && !known.has(stem(word)));
}

export = { extraWords };
