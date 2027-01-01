# Portal API

Own browser sessions, role checks, approved membership, bank-scoped queries and response projections here. Enforce access before listing, counting or looking up records. Never expose a case action endpoint.

`reports.js` holds the cases that clients open in our own portal. They are kept apart from the City's cases, because the City API takes no case without a City message. A client has a bank but must never use a route that is scoped by bank: guard those with `STAFF`, not `ANY`.
