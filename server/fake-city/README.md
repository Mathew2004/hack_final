# The fake City

It plays Byte City against our real service and then says what went wrong. Unlike the official Test Runner, it knows the truth: who the thief is, where the money went and which bank rule applies. So it can tell you *why* a run was bad.

It starts our real web and worker processes against a throwaway PostgreSQL server in a temporary folder. It never reads the root `.env`, never touches a shared database, and blocks every host except itself and OpenRouter.

## Once

You need PostgreSQL 16 or newer on your computer (`brew install postgresql@18`, or set `PG_BIN`). Then copy the bank documents from your own Test Runner. They stay in `.library/`, which Git ignores.

```bash
CITY_KEY=<the key of your local runner> node server/fake-city/fetch-library.js
```

**On Windows, or without PostgreSQL:** use Docker instead. It takes the same arguments and needs the bank documents too.

```bash
npm run fake-city:docker -- easy
```

## Every day

```bash
npm run fake-city -- --list                    # what there is
npm run fake-city -- easy                      # three small stories, about 80 seconds
npm run fake-city -- daughter-calls            # one story
npm run fake-city -- fixes                     # the open points of plan/FIXES.md
npm run fake-city -- attacks                   # attacks on POST /events, about 10 seconds
npm run fake-city -- all                       # everything, about 6 minutes
npm run fake-city -- bad-network --restart     # also kill the web and worker processes in the middle
```

Model requests are real by default, so the key must be there: `node --env-file=.env server/fake-city/run.js easy`. The people are invented, so nothing private leaves, but it costs money.

| Option | Meaning |
|---|---|
| `--speed 3` | Real seconds for one city minute. The default is 1. The evaluation uses 9, so a slow model looks nine times worse here. Use 9 before you blame the code |
| `--llm off`, `slow`, `garbage` | The model is down, never answers, or answers nonsense. Every case must still finish |
| `--restart` | Kill the worker at minutes 7, 21 and 33, and the web process at 21 |
| `--seed 2` | Other names, numbers and random faults |
| `--logs` | Also print what the service logged |
| `--json out.json` | Save the findings |
| `--target http://127.0.0.1:3000/events` | Use a service that you started yourself, for example with a debugger. It prints the settings to use |
| `--together 2` | How many problems run at the same time. The default is 4 |

`npm test` skips every database test when there is no database, and so does CI. `npm run test:db` runs all of them against the same kind of throwaway server.

## Reading the result

`FAIL` breaks the brief, the API or a bank document. The command then ends with code 1. `WARN` needs a person: two good services may differ there. Every story ends with the reason and the document it comes from.

## Is the judge right?

`npm run fake-city:test` plays every problem with a good service that knows the truth. It must pass all of them, so every story can be solved. Then it plays 17 services that each make one mistake, and each must be caught. Run it after changing anything here. It takes about 20 seconds and needs no database.

## Adding a story

Add it to `stories.js` and to a problem in `play.js`. Say in `why` which rule decides. Never add code to the service that fits one story: that breaks the contest rules, and the evaluation uses other ones.

## What it cannot tell you

- It is our reading of the public API and the bank documents. Always play the official `test-7` and `test-8` too.
- It does not judge how kind or clear an answer is. Read some answers yourself.
- It does not test the portal.
