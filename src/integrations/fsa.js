import { trackedFetch } from "./request.js";

const BASE = "https://api.ratings.food.gov.uk/Establishments";
const MAX_PAGES_PER_SEARCH = 2;
const MAX_PROPERTY_SEARCHES = 10;

export function normalisePostcode(value) {
  const compact = String(value).replace(/\s+/g, "").toUpperCase();
  const match = compact.match(/^([A-Z]{1,2}\d[A-Z\d]?)(\d[A-Z]{2})$/);
  if (!match) throw new Error("Please enter a valid UK postcode.");
  return `${match[1]} ${match[2]}`;
}

export function simplifyCompanyName(value = "") {
  return String(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’']/g, "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(private limited|public limited company|limited|ltd|plc|llp|limited liability partnership)\b/gi, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function fsaRequest(params, requestLog, operation) {
  const url = new URL(BASE);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }
  const body = await trackedFetch({
    url: url.toString(),
    source: "Food Standards Agency",
    operation,
    headers: { "x-api-version": "2", Accept: "application/json" },
    signal: AbortSignal.timeout(12000),
    requestLog
  });
  if (!body) {
    const error = new Error("Food Standards Agency returned an unreadable response.");
    error.status = 502;
    error.source = "Food Standards Agency";
    throw error;
  }
  return body;
}

async function fetchFirstPage(params, requestLog, operation) {
  const first = await fsaRequest(
    { ...params, pageNumber: 1 },
    requestLog,
    operation
  );
  const meta = first?.meta ?? {};
  const establishments = first?.establishments ?? [];
  const totalPages = Math.max(1, Number(meta.totalPages ?? 1));
  const pageSize = Number(meta.pageSize ?? 5000);
  let pagesFetched = 1;

  // Keep page requests sequential and bounded. Most searches should fit on page one.
  for (let pageNumber = 2; pageNumber <= Math.min(totalPages, MAX_PAGES_PER_SEARCH); pageNumber++) {
    const next = await fsaRequest(
      { ...params, pageNumber, pageSize },
      requestLog,
      `${operation} (page ${pageNumber})`
    );
    establishments.push(...(next?.establishments ?? []));
    pagesFetched++;
  }

  return {
    establishments,
    meta: {
      totalCount: Number(meta.totalCount ?? establishments.length),
      totalPages,
      pagesFetched,
      pageSize,
      extractDate: meta.extractDate ?? null,
      truncated: totalPages > MAX_PAGES_PER_SEARCH
    }
  };
}

function normaliseAddressText(value) {
  return String(value ?? "").toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9/]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function hasRegisteredOfficeAddressMatch(establishment, registeredOfficeAddress = {}) {
  const fsaAddress = normaliseAddressText([
    establishment.AddressLine1, establishment.AddressLine2,
    establishment.AddressLine3, establishment.AddressLine4
  ].filter(Boolean).join(" "));
  const officeAddress = normaliseAddressText([
    registeredOfficeAddress.premises, registeredOfficeAddress.address_line_1,
    registeredOfficeAddress.address_line_2, registeredOfficeAddress.locality,
    registeredOfficeAddress.region
  ].filter(Boolean).join(" "));
  const fsaPostcode = normaliseAddressText(establishment.PostCode).replace(/ /g, "");
  const officePostcode = normaliseAddressText(registeredOfficeAddress.postal_code).replace(/ /g, "");
  return Boolean(fsaAddress && officeAddress && fsaAddress === officeAddress &&
    fsaPostcode && officePostcode && fsaPostcode === officePostcode);
}

function establishmentNameMatches(establishment, terms) {
  const business = String(establishment.BusinessName ?? "").toLowerCase();
  return terms.some((term) => {
    const words = term.toLowerCase().split(/\s+/).filter((word) => word.length >= 4);
    return words.length > 0 && words.some((word) => business.includes(word));
  });
}

export async function searchFsa({
  name,
  tradingName = "",
  postcode,
  registeredOfficePostcode,
  registeredOfficeAddress = {},
  propertyAddresses = [],
  requestLog
}) {
  const searches = [];
  const establishmentsById = new Map();
  const discoveryById = new Map();
  const searchErrors = [];
  const primaryName = simplifyCompanyName(name);
  const trading = simplifyCompanyName(tradingName);

  const planned = [];
  if (primaryName) {
    planned.push({ type: "company_name", query: primaryName, params: { name: primaryName } });
  }
  if (trading && trading.toLowerCase() !== primaryName.toLowerCase()) {
    planned.push({ type: "trading_name", query: trading, params: { name: trading } });
  }
  if (postcode) {
    const formatted = normalisePostcode(postcode);
    planned.push({ type: "supplied_postcode", query: formatted, params: { address: formatted } });
  }

  async function runSearch(search) {
    try {
      const result = await fetchFirstPage(
        search.params,
        requestLog,
        `Establishment search: ${search.type}`
      );
      searches.push({
        type: search.type,
        query: search.query,
        ...result.meta
      });
      for (const establishment of result.establishments) {
        const id = String(establishment.FHRSID ??
          `${establishment.BusinessName}|${establishment.AddressLine1}|${establishment.PostCode}`);
        establishmentsById.set(id, establishment);
        if (!discoveryById.has(id)) discoveryById.set(id, []);
        discoveryById.get(id).push(search.type);
      }
      return result.establishments;
    } catch (error) {
      searchErrors.push({
        type: search.type,
        query: search.query,
        status: error.status ?? null,
        message: error.message
      });
      return null;
    }
  }

  let primaryResults = [];
  if (planned.length && planned[0].type === "company_name") {
    primaryResults = await runSearch(planned.shift()) ?? [];
  }

  // Trading name and user postcode are explicit, user-relevant searches.
  for (const search of planned) {
    const result = await runSearch(search);
    // A rate limit should stop further calls rather than compound the failure.
    if (searchErrors.some((item) => item.status === 429)) break;
  }

  // Name results are meaningful only when the establishment name shares a
  // distinctive company/trading-name term. Otherwise try extracted charge
  // addresses before falling back to the registered-office postcode.
  const nameTerms = [primaryName, trading].filter(Boolean);
  const hasNameCandidate = () => [...establishmentsById.values()]
    .some((item) => establishmentNameMatches(item, nameTerms));

  let propertySearchesRun = 0;
  let propertySearchesOmitted = 0;
  if (!hasNameCandidate() && propertyAddresses.length && !searchErrors.some((item) => item.status === 429)) {
    propertySearchesOmitted = Math.max(0, propertyAddresses.length - MAX_PROPERTY_SEARCHES);
    for (const property of propertyAddresses.slice(0, MAX_PROPERTY_SEARCHES)) {
      const result = await runSearch({
        type: "charge_property",
        query: property.address,
        params: { address: property.address }
      });
      if (result) propertySearchesRun++;
      if (searchErrors.some((item) => item.status === 429)) break;
    }
  }

  const hasMeaningfulCandidate = () => [...establishmentsById.values()].some((item) => {
    const nameMatch = establishmentNameMatches(item, nameTerms);
    const establishmentAddress = [item.AddressLine1, item.AddressLine2, item.AddressLine3, item.AddressLine4]
      .filter(Boolean).join(" ").toLowerCase();
    const chargeMatch = propertyAddresses.some((property) => {
      const address = String(property.address ?? "").toLowerCase();
      const establishmentStreet = String(item.AddressLine1 ?? "").toLowerCase();
      return address.length > 3 && establishmentStreet.length > 3 &&
        (establishmentAddress.includes(address) || address.includes(establishmentStreet));
    });
    return nameMatch || chargeMatch || hasRegisteredOfficeAddressMatch(item, registeredOfficeAddress);
  });

  // Registered-office postcode is a last-resort discovery mechanism. It is
  // deliberately not treated as a match: full address comparison happens in
  // the evidence layer and postcode-only results remain diagnostic.
  const registeredPostcode = registeredOfficePostcode || "";
  const alreadySearchedPostcodes = searches
    .filter((item) => item.type === "supplied_postcode" || item.type === "registered_office_postcode_fallback")
    .map((item) => normalisePostcode(item.query));
  if (
    !hasMeaningfulCandidate() && registeredPostcode &&
    !alreadySearchedPostcodes.includes(normalisePostcode(registeredPostcode)) &&
    !searchErrors.some((item) => item.status === 429)
  ) {
    await runSearch({
      type: "registered_office_postcode_fallback",
      query: normalisePostcode(registeredPostcode),
      params: { address: normalisePostcode(registeredPostcode) }
    });
  }

  return {
    establishments: [...establishmentsById.values()],
    discoveredBy: Object.fromEntries(discoveryById),
    searches,
    searchErrors,
    propertySearchesRun,
    propertySearchesOmitted,
    registeredOfficePostcodeFallbackUsed: searches.some((item) => item.type === "registered_office_postcode_fallback"),
    truncated: searches.some((search) => search.truncated)
  };
}
