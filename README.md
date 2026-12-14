# Premises Checker

**A lightweight integration of Companies House and Food Standards Agency data to help identify food hygiene premises potentially associated with a UK registered company.**

- **Live application:** https://premises-checker.fehbrown.workers.dev
- **Source code:** https://github.com/fregkrown/restaurant-premises-checker

Premises Checker addresses a mismatch between two public APIs that were not designed to work together. Companies House describes legal entities, registered offices and company information; the Food Standards Agency (FSA) describes food businesses and their physical establishments. There is no reliable shared identifier connecting the two.

The application retrieves data from both sources, applies evidence-based matching, and presents a consolidated view for review. It is a research aid, not an automated insurance risk assessment or proof of ownership or operation.

## Stack and architecture

- Plain HTML, CSS and browser JavaScript in `public/`.
- Cloudflare Worker API in `src/`.
- Cloudflare Workers Static Assets serves the UI, with the Worker handling `/api/*` on the same origin.
- Wrangler is used for local development and deployment.
- No frontend framework, database or user accounts.

The application follows a company-first workflow:

1. The user searches Companies House by company name or registration number, with optional trading name and postcode.
2. The user selects the relevant legal entity if multiple companies are returned.
3. The Worker retrieves the company profile and historical charges.
4. The Worker searches FSA establishment records using relevant company, trading-name, charge-address and postcode information.
5. A matching layer compares the results and classifies the available evidence.
6. The user reviews relevant premises and confirms which should be included in the enriched business record.

The application does not attempt reverse discovery from an FSA trading name or address. This is deliberately outside the MVP scope.

## Configure locally

1. Install dependencies: `npm install`
2. Copy `.dev.vars.example` to `.dev.vars`.
3. Put your Companies House API key in `.dev.vars` as `COMPANIES_HOUSE_API_KEY=...`.
4. Run `npm run dev` and open the local URL Wrangler prints.

`.dev.vars` is ignored by Git. Never put the Companies House key in browser code or commit it.

## Search workflow and results

The user starts with a Companies House company name or registration number. Trading name and postcode are optional supporting search terms. The Worker searches Companies House first. If multiple legal entities are returned, the user selects the correct company before the enrichment lookup runs. A single result proceeds directly.

A dissolved company is clearly labelled. Companies House SIC codes are shown with descriptions where available in the built-in lookup. SIC/FSA activity comparison is a review prompt only and does not prove an error or misrepresentation.

The Business View retains a side-by-side Companies House and FSA layout. A premises candidate is automatically selected only when it is the sole relevant candidate and has sufficiently supported address or charge-property evidence. If multiple candidates remain, none is automatically selected and the user can choose which to include in the enriched record.

The three result tabs share the same search response and do not make additional API calls when switching:

- **Business View:** company profile, dissolved status, SIC codes and descriptions, relevant FSA premises and hygiene results, supporting evidence, activity discrepancy prompts, charge property references and premises inclusion/exclusion controls.
- **Matching Logic:** decision steps, every discovered FSA candidate, evidence and exclusion reasoning, plus expandable raw FSA records. Relevant candidates are shown by default, with filters for all and diagnostic-only candidates.
- **API Inspector:** expandable upstream requests with endpoint, query parameters, duration, HTTP status, result count and returned response body. Authentication headers and API keys are not logged.

The enriched business record appears below the tabs. It can be viewed as formatted JSON or exported.

## Matching methodology

The central challenge is establishing whether an FSA establishment is plausibly associated with a Companies House legal entity without overstating what the available evidence proves.

The matching logic deliberately distinguishes between evidence that supports further investigation and evidence that is sufficiently strong to make a candidate relevant.

- **Registered-office address:** comparisons use structured address components including building number, normalised street name, compatible locality and postcode.
- **Historical charge properties:** numbered-street addresses are extracted from Companies House charge particulars and compared with FSA establishment addresses.
- **Name similarity:** distinctive name terms are supporting diagnostic evidence only. They cannot independently make a candidate relevant.
- **Generic terms:** descriptors such as restaurant, cafe, takeaway, shop, bar and hotel are ignored when comparing distinctive name terms. Terms are matched as whole tokens, not arbitrary substrings.
- **Postcode discrepancies:** where the building number, normalised street and locality match but the postcode differs, the candidate is retained for explicit human review. The conflict prevents automatic selection.
- **Automatic selection:** requires exactly one relevant candidate with sufficiently supported address or charge-property evidence. Supporting-only candidates are never automatically selected.

A postcode-only overlap is diagnostic context, not a premises match. It is retained in Matching Logic but excluded from the Business View and enriched record unless another meaningful evidence type is present.

Charge evidence is historical security information, not proof of current occupation or operation. A registered office is not necessarily a trading location.

Matching uses explicit evidence categories rather than numerical confidence scores. The intention is to make the basis of each decision visible and understandable to the user.

## Manual premises association

The Matching Logic view allows users to search all discovered FSA candidates by establishment name, address or postcode and manually add one or more candidates to Business View.

This provides a human-in-the-loop path where automated evidence is insufficient. It does not change the automated matching result or evidence classification.

Manually added candidates are visibly labelled, carry a warning that the operator relationship needs independent verification, and are recorded in the enriched JSON with:

- `selection: "user_confirmed_manual_association"`
- `associationMethod: "manual_user_selection"`

## API integrations

### Companies House

- Uses Basic authentication with the API key as the username and an empty password.
- Retrieves company search results, company profiles and filing charges.
- Company registration numbers support direct profile lookup.

### Food Standards Agency

- Requests use `x-api-version: 2` and `Accept: application/json`.
- Establishment searches use `/Establishments?name=...` and `/Establishments?address=...`.
- FSA pagination is sequential and capped at two pages per search.

FHIS results (used in Scotland) are shown as scheme-specific outcomes such as `FHIS · Pass`; they are not converted into an FHRS 0–5 score.

### API routes

- `GET /api/search?q=...` — Companies House search; a valid 8-digit or 2-letter/6-digit company number performs a direct profile lookup.
- `GET /api/check?companyNumber=...&postcode=...&tradingName=...` — retrieves a company profile and charges, then performs the company-first FSA searches and matching.

## Error handling and request diagnostics

Transient network failures and upstream HTTP 500/502/503/504 responses are retried once for GET requests.

Authentication, validation, not-found and rate-limit responses are not automatically retried.

Each attempt is recorded separately in API request activity. The API Inspector exposes:

- Source and operation.
- HTTP method, endpoint and query parameters.
- Request duration and HTTP status.
- Result count and returned response body.
- Timestamp and any error.

Credentials and request headers are never included in the diagnostic output. Failed company searches display expandable technical details so an unsuccessful API request is not confused with a successful search returning zero companies.

## Limitations and future improvements

- The application is a research aid, not a definitive record of company ownership, premises operation or insurance risk.
- The matching approach relies on publicly available information and cannot establish legal or operational relationships with certainty.
- Historical charge particulars may refer to properties no longer occupied by the company.
- The application does not perform reverse discovery from FSA names or addresses.
- FSA pagination is capped at two pages per search and searches are performed sequentially.
- Charge-property searches are used only when name searches do not return an establishment with a recognisable company or trading-name term. Registered-office postcode discovery is a later fallback.
- `enrichedBusiness` contains relevant FSA candidates only. `matchingCandidates` retains all discovered candidates, including unrelated and postcode-only records.
- Results are held in memory and are not persisted.

For a production deployment, I would consider caching and rate limiting, more extensive monitoring, validation against a larger independently labelled matching dataset, and stronger operational controls around upstream API availability and usage limits.

## Deploy

1. Authenticate Wrangler: `npx wrangler login`
2. Set the production secret: `npx wrangler secret put COMPANIES_HOUSE_API_KEY`
3. Deploy: `npm run deploy`

Wrangler will print the deployed `workers.dev` URL.

## Validation

Run `npm test` for matching and integration-route tests.

Run `npm run check` for JavaScript syntax checks.

The automated test suite covers address normalisation, historical charge extraction, candidate relevance, postcode conflicts, matching exclusions, automatic selection, SIC/FSA activity comparisons, request diagnostics and upstream retry behaviour.
