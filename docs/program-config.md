## Program config: requireGroundedAnswer

`requireGroundedAnswer` on a program makes every answer come from that program's docs.
With it on, a question the docs cannot answer gets the standard "not in the docs yet"
reply or an escalation, never a conversational answer.

LOADOUT has it on, deliberately. Orry's job in that help channel is to answer from the
LOADOUT docs or not answer. The general chat path was answering program questions from
Orry's own FAQ when nothing was retrieved, which is how a cold start (fresh database,
corpus not loaded yet) replied "/ Why are you greedy?" to "how much ore do i get per
approved hour?". Losing casual replies in that channel is the intended trade.

Other programs keep the default, off, so they still get a conversational answer when the
docs have nothing.

Set it per program in `config/programs.json`:

```json
{ "id": "loadout", "requireGroundedAnswer": true }
```
