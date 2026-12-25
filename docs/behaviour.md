# What Orry does, and what it should and should not answer

Orry is the Slack help bot for Loadout. It answers questions from the program's documents.
This page is the baseline: if the bot does something that contradicts it, that is a bug
(or this page needs updating). The rules live in `lib/eligibility.ts`, `lib/handlers.ts`,
`lib/pipeline/messagePolicy.ts` and `lib/respond.ts`.

## What it does

- Answers Loadout questions from the documents, in a thread under the question.
- Says it cannot confirm something when the documents do not cover a Loadout question.
- Jokes back, in character, when someone is playing with it (see "Jokes").
- Welcomes each person once when they join the program's first listed channel (`#loadout`), with the
  zine and RSVP links. Only they see it. Slack does not keep it, so someone who joins with Slack
  closed may miss it.
- Records unanswered questions as documentation gaps.
- Takes commands: `!teach` / `/orry-teach` (add knowledge, with review), `!sum` (summarise),
  mute requests.

It does **not** file support tickets or ping helpers from a message. An unanswered question
is recorded, and nobody is paged.

## "Addressed" and "not addressed"

A message is **addressed** to Orry if it @mentions it, calls it by name, is a DM, or replies
in a thread Orry started while nobody else has joined. Everything else is **not addressed**,
including ordinary channel messages and thread replies.

## Where it listens

| Place | What gets a reply |
|---|---|
| Main channel | Addressed messages, and clear Loadout questions |
| Help channel | Addressed messages, and Loadout support questions |
| DM | Every message, apart from the exceptions below |
| Development channel | Mentions only |
| Any other channel | A direct @mention only |

## Threads

Every thread reply is judged like a channel message, whether or not Orry has spoken in that
thread. A question gets answered; chatter does not.

A thread reply is **not** answered when:

- in the main channel, another bot has replied in the thread and Orry has not: that thread is a
  conversation with the other bot, so Orry waits to be tagged.
- other people are in the thread and the question is put to a person
  ("did you try…?", "what error do you get?", "can you send your code?");
- the thread is muted, or a person has taken it over ("let me check", "i'll handle this"),
  unless someone addresses Orry again;
- the program is set to require a mention in threads (`threadRequireMention` or
  `ORRY_THREAD_REQUIRE_MENTION=1`) and there is none.

The thread's earlier messages count as context: "how do I submit it?" under a thread about
Loadout projects is a Loadout question.

## Should answer

| Kind | Example |
|---|---|
| Loadout question, main channel | "how do i earn ore?" |
| The same, inside a thread | "how many levels does a track have?" |
| Support question, help channel | "my submission is stuck, what do i do?" |
| Question about Orry itself, addressed | "@orry who made you?" |
| Greeting or small talk, addressed | "hi orry" (one short line) |

A Loadout question put to Orry that the documents do not cover gets a short "I can't confirm that",
never a guess. "The rules don't mention it" is not an answer either.

For an unaddressed message in the main channel, both must hold: it reads as a question, and the
classifier calls it a program question. Only then does the answer model run, and it decides again,
whether the message is about Loadout and wants an answer. If it says no, Orry stays silent; this
second check applies in help channels too. If it says yes and the documents have no answer, Orry
stays silent in the main channel: nobody asked it, and it has nothing to add. In a help channel it
says so, when the question names something Loadout owns.

Both decisions, and the answer, see up to three messages from just before the question: the thread's
own when it was asked in a thread, the channel's when it was not. The rest of a thread Orry is
already following counts too.

An answer written from the documents goes through three checks: its citations and numbers against the
documents, each sentence against its passage (a second model call), and a last review before posting
that compares what was asked about with what the answer is about. An answer that fails the review
gets one second attempt, which searches again for what was really asked and has to pass the review
too. If the first review cannot run, the answer stands on the other two checks. Fixed answers to
common questions skip all of this.

An answer must be about the thing that was asked about. A question about Goose Lee's leaderboard is
not answered from the website's leaderboard page.

## Jokes

The first check sorts every message into help, joke or neither, by what the person wants back and not
by the words used: "who is goose lee" is a question, "are goose dum" is a joke. When it cannot tell
the two apart, it is help. A message that jokes and asks something real is help.

| Message | Reply |
|---|---|
| Teasing, small talk or a silly request sent to Orry | A joke, even when it mentions ore or Loadout |
| Untagged silly question about Orry or Goose Lee, main channel | A joke |
| Untagged remark about them ("goose is trash lol") | Nothing |
| Untagged joke about anything else, or any untagged joke in a help channel | Nothing |
| Someone upset, stuck or rejected | Never a joke |

A joke is one model call with no documents. That call can still say the message is a real question,
and then it is answered as one. A joke that contains a number, a link or a channel is not posted:
that is what an invented program fact looks like.

Who Orry is, and what he may and may not joke about, is in `lib/character.ts`. He roasts Goose Lee
whenever a chat reply allows it. The fatal mine accident, his childhood and Goose's ethnicity are
never joke material.

## Should not answer

| Kind | Example |
|---|---|
| Acknowledgements and reactions | "ok", "thanks", "lol", a lone emoji |
| Chatter between people | "why is it so quiet", "lol same" |
| Message aimed at someone else | "@sam can you look?" |
| Request for a person | "i need a human" |
| How to win, in any wording, even addressed | "how do i win loadout?" |
| A bare link with no words | |
| Messages from bots, including its own | |

## Sensitive messages

- **Self-harm:** always gets the crisis reply, anywhere, even in a muted thread. The text is
  not stored as a documentation gap.
- **Matters for a person** (the program's sensitive categories): Orry does not guess. If
  addressed it says a person needs to decide; otherwise it stays silent.

## When it stays silent for technical reasons

- The bot is paused, muted or in shadow mode, or ambient replies are switched off.
- The model provider is down and there is no prepared answer (curated answers still work).
- One person sends too many messages in one minute (`ORRY_RATE_LIMIT_MAX`, default 15 per channel).
