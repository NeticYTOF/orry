orry is a slack bot that answers questions about loadout, the hack club you ship we ship programme.

he sits in the loadout channels like any other member, reads what people post and replies when someone asks something. the display name is orry the ore maulwurf. the repo is called orry because that is the name that stuck; the old name rivet still works for the RIVET_* env vars.

there are two models and they do two different jobs. the first one only decides what a message is: a question about loadout or hack club, chatter, or something off topic. it answers help_needed, casual_chat or off_topic, and that verdict is the only thing that decides whether a message is a question for the bot. nothing hardcoded makes that call, so a message the gate calls a question reaches the answer model even when the docs do not cover it.

the second model writes the reply and it only ever sees the docs. before it runs, the question pulls passages out of the corpus and those passages are the whole world it is allowed to answer from. if they do not cover the question it says it does not have that one and points at the help channel instead of guessing. every factual claim has to trace back to a passage, and that check runs before anything is posted, so an answer that cannot be traced is dropped rather than shipped.

it stays quiet on chatter, on anything that is not about loadout or hack club, and on detailed questions about other you ship we ship programmes, like what some other programme pays or when it ends. a message asking a person to do something for them, add me to the org or review my pr, is a request and not a question, so it gets nothing, and neither do greetings. a question about loadout gets a reply whether or not anyone aimed it at him and even when the docs do not cover it, because silence on a real question reads as broken.

the models come from hack club ai at ai.hackclub.com/proxy/v1 by default, with a nine router tier and openrouter keys as the fallbacks when the first one fails or cools down. answers and the gate can be pointed at different endpoints: ORRY_ANSWER_BASE_URL, ORRY_ANSWER_API_KEY and ORRY_MODEL for the answer model, INTENT_CLASSIFIER_BASE_URL, INTENT_CLASSIFIER_API_KEY and INTENT_CLASSIFIER_MODEL for the gate, and the HCAI_* keys and per task models for the hack club ai defaults.

the corpus is whatever the programme config lists under sources. for loadout that is the loadout site, the loadout docs, a text dump of the docs channel, and the hack club site, the hack club readme and the hack club page index, so general hack club questions have something to answer from. url sources are crawled at startup, text sources are used as they are, the result is chunked into passages with their headings, and the index is cached in the sqlite database so a restart does not recrawl everything. the corpus is hashed, and the hash is part of the answer cache key, so editing a source throws away the answers that were built from the old text.

to run it you need bun, a slack app with socket mode on and its bot token and app token, and at least one model key. put SLACK_BOT_TOKEN, SLACK_APP_TOKEN and the model keys in .env and run bun index.ts, or ./run.sh if you want the loop that restarts it and forwards sigterm so answers in flight drain instead of dying halfway. ORRY_DB_PATH points at the sqlite file and defaults to rivet.db in the repo root. bun test runs the suite.

the config that matters is small. config/programs.json holds the programmes, the channels each one lives in and its sources. .env holds the tokens and the model keys. the sqlite database holds runtime state, the corpus cache and the answer cache, and it is the one file worth backing up.

that is orry. he digs up an answer, or he says he could not find that one.
<img width="527" height="152" alt="image" src="https://github.com/user-attachments/assets/17c1e037-634c-47d2-87fc-d46f755a0f73" />


<img width="524" height="277" alt="image" src="https://github.com/user-attachments/assets/fe66c5df-77bf-47d2-a725-a1543d8807df" />
