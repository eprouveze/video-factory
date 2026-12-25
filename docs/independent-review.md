# Independent review by other AI models (the council)

The agent that wrote the story is bad at seeing what is wrong with it. Before the expensive steps, ask models from **other
companies**, each with a different job, and compare their answers. We call this the council. It advises. The person decides.

## Install

It is a public skill, MIT licence: <https://github.com/eprouveze/agent-skills/tree/main/skills/council>

```bash
git clone https://github.com/eprouveze/agent-skills ~/agent-skills
mkdir -p ~/.claude/skills && ln -s ~/agent-skills/skills/council ~/.claude/skills/council
python3 ~/agent-skills/skills/council/scripts/council.py check     # who can answer here, and what is missing
```

You do not need every model. `check` lists the command-line tools and keys it can use.

| Models available besides the one writing the summary | What you get | Call it |
|---|---|---|
| 2 or more companies | several independent opinions | council |
| 1 other company | one independent opinion | second opinion |
| none | the same model in three roles, each starting without this conversation | same-model review: useful, but it shares the same blind spots |

Never call the last two a council when you report to the person.

## When, for a video

1. **The story is approved, nothing is written yet** (GATE 0r in `commands/music-video.md`, step 0r in `commands/video.md`).
   Send the story only: no script or lyrics, they pull the review away from the story. Ask for: a score and the biggest fix; what is confusing for someone who knows nothing; which shots are essential and
   which are too many; a stronger opening; what the viewer learns; other ideas.
2. **The start pictures are approved, a large paid batch is next.** The council reads text only, so it cannot check pictures. Use the tools that see:
   `critique-video.mjs` and `director-check.mjs` on the film made of still pictures. They need the Antigravity
   CLI (`agy`) and send the film to Google. Without it, the agent looks at every picture at full size itself and the person watches the still-picture film once with
   sound. Say which of the two was done. Send the council the shot list and the clip prompts, and ask which
   shots will probably fail and which can be made without a paid clip.
3. **A choice that is hard to undo:** a new style, a cast change, a long rental.

Not for small fixes, or facts that can be looked up.

## How

```bash
python3 ~/agent-skills/skills/council/scripts/council.py run question.md --out reviews/story-v2
```

1. **Write `question.md`:** the decision, the full text (not a summary), the limits (length, money, date), and numbered questions. Do not
   write what you prefer.
2. **Remove private things,** from the shot list, prompts and film of step 2 above as well. The whole file goes to every company listed by `check`. No real names, addresses, family photos or keys. If it cannot be made
   anonymous, ask the person first or skip the review.
3. **Read every answer,** then write one page: what they agree on (with the count, for example "3 of 4"), where they disagree, what you recommend, who did not
   answer.
4. **Check claims before using them.** Several models can be wrong together. A comment about a picture they did not see is a guess.
5. **The person chooses** which changes to take. If the story changed, they approve it again.
6. Record the cost: seats that use a key are paid per use ([costs](costs.md)).
