# orry

orry is a orry a slack bot for #loadout a draft ysws but by the time ur reviewing hopefully not a draft its based of pixie
## two models, two jobs
it runs a classifier model like jev and an llm like claude 
the classifier model which is quite dumb decides if the question is even a question and whether its a loadout question or random bs but bcz its bad at its job whenever it decides the questions worth answering it passes onto llm which also reasons whether its worth answering and then it answers

## models

erm so its pointed at vercel token pass currently with 2 hcai api keys as backups
answers and the gate can be pointed at different endpoints:

```
ORRY_ANSWER_BASE_URL
ORRY_ANSWER_API_KEY
ORRY_MODEL
INTENT_CLASSIFIER_BASE_URL
INTENT_CLASSIFIER_API_KEY
INTENT_CLASSIFIER_MODEL
```

the HCAI_* keys and per task models cover the hack club ai defaults.

## the corpus

whatever the programme config lists under sources. for loadout that is the loadout site, the loadout docs, a text dump of the docs channel, and the hack club site, the hack club readme and the hack club page index, so general hack club questions have something to answer from.

url sources are crawled at startup. text sources are used as they are. the result is chunked into passages with their headings, and the index is cached in the sqlite database so a restart does not recrawl everything.

the corpus is hashed, and the hash is part of the answer cache key, so editing a source throws away the answers that were built from the old text.

## running it

you need bun, a slack app with socket mode on and its bot token and app token, and at least one model key.

```
SLACK_BOT_TOKEN
SLACK_APP_TOKEN
```

put those and the model keys in .env, then

```
bun index.ts
```

or

```
./run.sh
```

if you want the loop that restarts it and forwards sigterm, so answers in flight drain instead of dying halfway.

ORRY_DB_PATH points at the sqlite file and defaults to rivet.db in the repo root.

```
bun test
```

runs the suite.

## config

config/programs.json holds the programmes, the channels each one lives in and its sources. .env holds the tokens and the model keys. the sqlite database holds runtime state, the corpus cache and the answer cache, and it is the one file worth backing up.

that is orry. he digs up an answer, or he says he could not find that one.

<img width="527" height="152" alt="image" src="https://github.com/user-attachments/assets/17c1e037-634c-47d2-87fc-d46f755a0f73" />
<img width="524" height="277" alt="image" src="https://github.com/user-attachments/assets/fe66c5df-77bf-47d2-a725-a1543d8807df" />
