# How Golden Hour works

Golden Hour follows stolen money between banks and asks the right bank to freeze it before it is cashed out.

**Core idea:** the LLM only reads language. Code makes every decision about money. PostgreSQL remembers everything, so a crash loses nothing.

## The system

```mermaid
flowchart LR
  City["Byte City"] -->|"event"| Web["web<br/>saves, then answers 200"]
  Web --> DB[("PostgreSQL<br/>events, jobs, cases")]
  DB -->|"job"| Worker["worker<br/>reads, decides, acts"]
  Worker <-->|"aliased text"| LLM["LLM"]
  Worker -->|"look up, freeze, close"| City
  Worker -->|"reasons and results"| DB
  Browser["Admin and bank portal"] <--> Web
```

The web and worker processes are separate, so slow work never delays our answer to the City.

## One theft case

```mermaid
flowchart TD
  A["Read the message"] --> B{"Do bank records<br/>support a theft?"}
  B -->|"unclear"| Q["Ask the caller"] --> B
  B -->|"no"| R["Refuse and explain"]
  B -->|"yes"| C["Trace the money"]
  C --> D{"Is this account<br/>involved?"}
  D -->|"no sign, or clearly honest"| N["Leave it alone"]
  D -->|"weak evidence"| H["Short hold, or wait"]
  D -->|"two different signs"| F["Freeze under the bank's rule"]
  H -->|"look again"| C
  N --> E["Close with reasons"]
  F --> E
```

- **Trace:** we assume stolen money leaves an account first, and record how much of it is uncertain.
- **Judge:** receiving stolen money is not a sign by itself, because thieves also pay honest shops. At least one sign must be about the account itself.
- **Freeze:** every request names the bank's current document and attaches real evidence.
- **Wrong freeze:** the owner can complain. We check the records again and release the money if they no longer support the freeze.

## When something fails

| Problem | What we do |
|---|---|
| Same event twice | Saved once, so it has no second effect |
| Worker crashes | Its job runs again, and we fetch missed events from the City |
| Bank doesn't answer a freeze | Treat it as unknown, check whether it arrived, then resend with the same key |
| LLM is down | Try a second model, then local phrases |
| Bank changes a rule | Stop using the old rule, and check the new one against the document's own words |

## Main decisions

| We chose | Instead of | Why | Cost |
|---|---|---|---|
| Code decides | An LLM agent | Same facts, same answer, easy to explain | We tune the rules ourselves |
| PostgreSQL as the queue | Redis or Kafka | Event and job are saved together | Single point of failure |
| Two signs to keep a freeze | The caller's word | Callers can lie | Some stolen money may escape |
| One worker | Many | Simple rate limits and order | Less room to grow |
| Aliases and OCR on our server | Sending raw text and images | Private data stays with us | Poor scans are harder to read |

## Known limits

- A convincing liar who paid a new seller can still look like a victim.
- A name we don't know from the records may reach the model.
- Officer corrections, the visual money map and row-level security are not built.

More detail: [City API](CONTRACT.md), [full plan](../plan/V3.md), [code map](HANDOFF.md).
