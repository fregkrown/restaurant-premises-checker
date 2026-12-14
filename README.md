# Premises Checker

A small interview-challenge MVP that brings together Companies House company information and Food Standards Agency (FSA) food establishment records. It is a research aid, not an automated insurance risk assessment or proof of ownership/operation.

## Stack

- Plain HTML, CSS and browser JavaScript in `public/`.
- Cloudflare Worker API in `src/`.
- Cloudflare Workers Static Assets serves the UI and the Worker handles `/api/*` on the same origin.
- Wrangler is the local development/deployment tool. No frontend framework or database.

## Configure locally

1. Install dependencies: `npm install`
2. Copy `.dev.vars.example` to `.dev.vars`.
3. Put your Companies House API key in `.dev.vars` as `COMPANIES_HOUSE_API_KEY=...`.
4. Run `npm run dev` and open the local URL Wrangler prints.

`.dev.vars` is ignored by Git. Never put the Companies House key in browser code or commit it.

## Search workflow

The user starts with a Companies House company name or registration number. Trading name and postcode are optional supporting search terms. The Worker searches Companies House first. If multiple legal entities are returned, the user selects the correct company before the enrichment lookup runs. A single result proceeds directly.

After selection, the Worker retrieves the company profile and charges, then searches the FSA using the simplified legal name, optional trading name and optional postcode. Charge-property and registered-office-postcode searches are conditional fallbacks. The application does not attempt reverse discovery from an FSA trading name or address; this is deliberately out of scope for the MVP.

A dissolved company is clearly labelled. Companies House SIC codes are shown with descriptions where available in the built-in lookup. SIC/FSA activity comparison is a review prompt only and does not prove an error or misrepresentation.

The Business View retains the side-by-side Companies House and FSA layout. A premises candidate is automatically selected only when it is the sole relevant candidate and has a sufficiently supported potential-association assessment. If multiple candidates remain, none is automatically selected and the user can choose which to include in the enriched record.

Name similarity alone is not sufficient to make an FSA establishment relevant. It remains visible as supporting diagnostic evidence in Matching Logic, but relevance requires a comparable numbered-street registered-office match with matching postcode, or a comparable numbered-street match to a property address extracted from historical Companies House charge particulars. Generic business descriptors (for example restaurant, cafe, takeaway, shop, bar and hotel) are ignored when comparing distinctive name terms. Name terms are matched as whole tokens, not arbitrary substrings. Charge evidence is historical and is not proof of current operation.

## Three result tabs

- **Business View:** company profile, dissolved status, SIC codes/descriptions, relevant FSA premises and hygiene results, supporting evidence, activity discrepancy prompts, charge property references and premises inclusion/exclusion controls.
- **API Inspector:** expandable upstream requests with endpoint, query parameters, duration, HTTP status, result count and returned response body. Authentication headers and API keys are not logged.
- **Matching Logic:** decision steps, every discovered FSA candidate, evidence and exclusion reasoning, plus expandable raw FSA records. Relevant candidates are shown by default, with filters for all and diagnostic-only candidates.

The enriched business record appears below the tabs. It can be viewed as formatted JSON or exported. The tabs share the same search response and do not call APIs when switching.

## API routes

- `GET /api/search?q=...` — Companies House search; a 6–8 character company number performs a direct profile lookup.
- `GET /api/check?companyNumber=...&postcode=...&tradingName=...` — retrieves a company profile and charges, then performs the company-first FSA searches and matching.


## Matching and limitations

- A postcode-only overlap is diagnostic context, never an exact premises match. It is retained in Matching Logic but excluded from the Business View and enriched record unless another meaningful evidence type is present.
- A registered-office postcode is a fallback discovery query. Returned records are compared using structured address components: building number, normalised street name, compatible locality and postcode. Harmless presentation differences such as a leading article (for example, “The Shore” versus “Shore”) are normalised; different building numbers, conflicting localities or conflicting postcodes do not qualify as a registered-office match.
- Charge-property comparisons use extracted numbered-street addresses and compare building number, normalised street name and compatible locality. A street-name substring alone is not enough. An address in a Companies House charge is historical security evidence, not proof of current occupation or operation.
- Name similarity is diagnostic supporting evidence only; it cannot make a candidate relevant or automatically selected by itself. Generic business descriptors are excluded from distinctive-name comparison, and terms must match as whole words. Matching uses explicit evidence categories, not numerical confidence scores.
- Automatic premises selection requires exactly one relevant candidate with explicit address or charge-property evidence. Supporting-only candidates are never automatically selected; multiple relevant candidates require user review.
- FHIS results (used in Scotland) are shown as scheme-specific outcomes such as `FHIS · Pass`; they are not converted into an FHRS 0–5 score.
- Food hygiene information is not a complete insurance risk assessment.
- FSA pagination is sequential and capped at two pages per search. Searches run sequentially. Charge-property searches are used only when name searches do not return an establishment with a recognisable company/trading-name term. The registered-office postcode is a later fallback if no meaningful name, charge-address or exact registered-office candidate has been found.
- Every upstream request is recorded in `requestActivity` with source, operation, method, endpoint, query parameters, duration, HTTP status, result count, response body, timestamp and any error. Credentials and request headers are never included.
- `enrichedBusiness` contains relevant FSA candidates only. `matchingCandidates` retains all discovered candidates, including unrelated and postcode-only records. Results are in-memory and are not persisted.

## Deploy

1. Authenticate Wrangler: `npx wrangler login`
2. Set the production secret: `npx wrangler secret put COMPANIES_HOUSE_API_KEY`
3. Deploy: `npm run deploy`

Wrangler will print the deployed `workers.dev` URL.

## API details

- Companies House uses Basic authentication with the API key as the username and an empty password.
- FSA requests use `x-api-version: 2` and `Accept: application/json`.
- FSA establishment searches use `/Establishments?name=...` and `/Establishments?address=...`.

## Validation

Run `npm test` for matching/integration-route tests and `npm run check` for JavaScript syntax checks.


### Manual premises association

The Matching Logic view allows users to search all discovered FSA candidates by establishment name, address or postcode and manually add one or more candidates to Business View. This is a human-in-the-loop path for cases where automated evidence is insufficient. It does not change the automated matching result or evidence classification. Manually added candidates are visibly labelled, carry a warning that the operator relationship needs independent verification, and are recorded in the enriched JSON with `selection: "user_confirmed_manual_association"` and `associationMethod: "manual_user_selection"`.


### API error handling

- Transient network failures and upstream HTTP 500/502/503/504 responses are retried once for GET requests.
- Authentication, validation, not-found and rate-limit responses are not automatically retried.
- Each attempt is recorded separately in API request activity. Failed company searches display expandable technical details so a failed API request is not confused with a successful search returning zero companies.


### Registered-office postcode discrepancies

If the registered-office and FSA addresses have the same building number, normalised street and compatible locality but different postcodes, the candidate is retained as a potential association for explicit user review. The postcode conflict is shown as conflicting evidence and prevents automatic selection. A different building number, street or incompatible locality remains a non-match.

### Registered-office address parsing

Registered-office address lines may include a business or premises name before the numbered street address (for example, `Socius, 11 Foundry Place`). The matching parser recognises numbered street addresses after comma/semicolon-separated prefixes, allowing the street and postcode comparison to be made without weakening the postcode-conflict review rule.
