import { extractChargeProperties } from "./charge-properties.js";

function clean(value = "") {
  return String(value)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9/]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function normalisePostcode(value = "") {
  return String(value).toUpperCase().replace(/\s+/g, "").trim();
}

const STREET_TYPE_ALIASES = {
  st: "street", rd: "road", ave: "avenue", av: "avenue",
  ln: "lane", cl: "close", cres: "crescent", drv: "drive",
  pl: "place", sq: "square", ter: "terrace"
};

function normaliseStreet(value = "") {
  const words = clean(value).split(" ").filter(Boolean);
  while (["the", "a", "an"].includes(words[0])) words.shift();
  if (words.length) {
    const last = words.at(-1);
    if (STREET_TYPE_ALIASES[last]) words[words.length - 1] = STREET_TYPE_ALIASES[last];
  }
  return words.join(" ");
}

function parseNumberedStreet(value = "") {
  const text = String(value).trim();
  const match = text.match(/(?:^|[,;]\s*)(\d+[a-z]?(?:\s*\/\s*\d+[a-z]?)?)\s+(.+)$/i);
  if (!match) return null;
  return {
    number: clean(match[1]).replace(/\s*\/\s*/g, "/"),
    street: normaliseStreet(match[2])
  };
}

function companyAddressParts(address = {}) {
  const lines = [address.address_line_1, address.address_line_2, address.locality, address.region]
    .filter(Boolean).map(String);
  const premises = String(address.premises ?? "").trim();
  let numbered = lines.map(parseNumberedStreet).find(Boolean);
  if (!numbered && /^\d+[a-z]?$/i.test(premises)) {
    const streetLine = lines.find((line) => normaliseStreet(line));
    if (streetLine) numbered = { number: clean(premises), street: normaliseStreet(streetLine) };
  }
  const locality = clean([address.locality, address.region].filter(Boolean).join(" "));
  return { numbered, locality, postcode: normalisePostcode(address.postal_code) };
}

function fsaAddressParts(establishment = {}) {
  const lines = [
    establishment.AddressLine1, establishment.AddressLine2,
    establishment.AddressLine3, establishment.AddressLine4
  ].filter(Boolean).map(String);
  const numbered = lines.map(parseNumberedStreet).find(Boolean) ?? null;
  const locality = clean(lines.slice(1).join(" "));
  return { numbered, locality, postcode: normalisePostcode(establishment.PostCode) };
}

function localityCompatible(left, right) {
  if (!left || !right) return true;
  if (left === right) return true;
  const leftWords = new Set(left.split(" "));
  const rightWords = new Set(right.split(" "));
  const overlap = [...leftWords].filter((word) => rightWords.has(word) && word.length > 2);
  return overlap.length > 0 && overlap.length / Math.min(leftWords.size, rightWords.size) >= 0.6;
}

function sameStreetAddress(left, right, { requirePostcode = false } = {}) {
  if (!left.numbered || !right.numbered) return { matches: false, reason: "A comparable building number and street could not be identified." };
  if (left.numbered.number !== right.numbered.number || left.numbered.street !== right.numbered.street) {
    return { matches: false, reason: "The building number or street differs." };
  }
  if (!localityCompatible(left.locality, right.locality)) {
    return { matches: false, reason: "The street address is similar, but the locality differs." };
  }
  if (left.postcode && right.postcode && left.postcode !== right.postcode) {
    return { matches: false, postcodeConflict: true, reason: "The building number and street match, but the postcodes differ." };
  }
  if (requirePostcode && (!left.postcode || !right.postcode)) {
    return { matches: false, reason: "A postcode is missing, so the registered-office match cannot be confirmed." };
  }
  return { matches: true };
}

function chargeEvidence(charges, establishment) {
  const fsa = fsaAddressParts(establishment);
  if (!fsa.numbered) return [];
  const extracted = extractChargeProperties(charges);
  const matches = [];
  for (const property of extracted.properties) {
    const chargeAddress = {
      numbered: parseNumberedStreet(property.streetAddress),
      locality: clean(property.locality ?? ""),
      postcode: ""
    };
    const comparison = sameStreetAddress(chargeAddress, fsa);
    if (!comparison.matches) continue;
    for (const source of property.sources) {
      matches.push({
        type: "charge_property",
        strength: "historical",
        label: `Property address matches Companies House charge ${source.chargeNumber ?? "number unavailable"}`,
        detail: `The building number and street match a property address extracted from charge particulars${property.locality ? ` in ${property.locality}` : ""}. This is historical security evidence, not proof of current occupation or operation.`,
        sourceText: source.description,
        matchedAddress: property.address,
        date: source.createdOn,
        status: source.status,
        chargeNumber: source.chargeNumber
      });
    }
  }
  return matches;
}

const GENERIC_NAME_TERMS = new Set([
  "limited", "ltd", "company", "co", "plc", "llp", "group", "holdings",
  "services", "service", "trading", "international", "uk", "restaurant",
  "restaurants", "cafe", "cafes", "coffee", "bar", "bars", "pub", "pubs",
  "hotel", "hotels", "takeaway", "takeaways", "sandwich", "shop", "shops",
  "food", "foods", "catering", "caterers", "kitchen", "club", "school",
  "out", "inn", "the"
]);

function distinctiveNameTokens(value = "") {
  return clean(String(value).replace(/\([^)]*\)/g, " "))
    .split(" ")
    .filter((word) => word.length >= 4 && !GENERIC_NAME_TERMS.has(word));
}

function nameEvidence(company, establishment, tradingName) {
  const businessTokens = new Set(distinctiveNameTokens(establishment.BusinessName ?? ""));
  const searchedTokens = [
    ...distinctiveNameTokens(company.company_name ?? ""),
    ...distinctiveNameTokens(tradingName ?? "")
  ];
  const matched = [...new Set(searchedTokens)].filter((word) => businessTokens.has(word));
  return matched.length ? [{
    type: "name_similarity",
    strength: "supporting",
    label: "Establishment name shares a distinctive term",
    detail: `The establishment name contains the distinctive term(s): ${matched.join(", ")}. Generic business descriptions are ignored, and name similarity alone does not establish a company relationship.`,
    matchedTerms: matched
  }] : [];
}

export function evaluateEvidence(company, charges, establishment, options = {}) {
  const registered = company.registered_office_address ?? {};
  const registeredParts = companyAddressParts(registered);
  const fsaParts = fsaAddressParts(establishment);
  const evidence = [];

  const registeredComparison = sameStreetAddress(registeredParts, fsaParts, { requirePostcode: true });
  if (registeredComparison.matches) {
    evidence.push({
      type: "registered_office",
      strength: "address_match",
      label: "Registered-office address matches after normalisation",
      detail: "The building number, normalised street name, compatible locality and postcode match the Companies House registered office. Minor presentation differences such as a leading 'The' or punctuation are ignored. This does not prove that the company operates from the premises."
    });
  } else if (registeredComparison.postcodeConflict) {
    evidence.push({
      type: "address_comparison",
      strength: "conflicting",
      label: "Street address matches but postcode differs — review required",
      detail: `${registeredComparison.reason} The building number, normalised street name and locality match, so this is retained as a potential association for human review. It will not be automatically selected.`
    });
  } else if (registeredParts.postcode && fsaParts.postcode && registeredParts.postcode === fsaParts.postcode) {
    evidence.push({
      type: "postcode",
      strength: "limited",
      label: "Same postcode as registered office",
      detail: "The postcode is shared, but the building number and street have not been established as the same premises."
    });
  }

  evidence.push(...chargeEvidence(charges, establishment));
  evidence.push(...nameEvidence(company, establishment, options.tradingName));

  const hasAddressMatch = evidence.some((item) =>
    item.type === "registered_office" || item.type === "address_comparison"
  );
  const hasPostcodeConflict = evidence.some((item) => item.type === "address_comparison");
  const hasChargeEvidence = evidence.some((item) => item.type === "charge_property");
  const hasNameEvidence = evidence.some((item) => item.type === "name_similarity");
  const hasPostcodeOnly = evidence.some((item) => item.type === "postcode");
  const relevant = hasAddressMatch || hasChargeEvidence;

  let assessment = "No direct link identified";
  let assessmentKey = "no_direct_link";
  if (relevant) {
    assessment = "Potential association — review evidence";
    assessmentKey = "potential_association";
  } else if (hasNameEvidence || hasPostcodeOnly || evidence.some((item) => item.strength === "conflicting")) {
    assessment = "Limited supporting evidence";
    assessmentKey = "limited_evidence";
  }

  return {
    assessment,
    assessmentKey,
    relevant,
    autoSelectable: relevant && !hasPostcodeConflict && (hasAddressMatch || hasChargeEvidence),
    relevance: relevant ? "Relevant candidate — address/property evidence identified" : "Diagnostic only — supporting context or no direct evidence",
    evidence,
    address: [
      establishment.AddressLine1, establishment.AddressLine2,
      establishment.AddressLine3, establishment.AddressLine4,
      establishment.PostCode
    ].filter(Boolean).join(", ")
  };
}

export function buildPremisesResults(company, charges, establishments, options = {}) {
  const order = { potential_association: 0, limited_evidence: 1, no_direct_link: 2 };
  return establishments.map((establishment) => ({
    establishment,
    match: evaluateEvidence(company, charges, establishment, options)
  })).sort((a, b) => order[a.match.assessmentKey] - order[b.match.assessmentKey]);
}

export function applyAutomaticPremisesSelection(candidates) {
  const relevant = candidates.filter((candidate) => candidate.match?.relevant);
  const sufficientlySupported = relevant.filter((candidate) => candidate.match?.autoSelectable === true);
  const autoSelectId = relevant.length === 1 && sufficientlySupported.length === 1
    ? String(relevant[0].establishment?.FHRSID ?? "")
    : null;
  for (const candidate of candidates) {
    candidate.selected = Boolean(autoSelectId && candidate.match?.relevant &&
      String(candidate.establishment?.FHRSID ?? "") === autoSelectId);
  }
  return {
    candidates,
    selected: candidates.filter((candidate) => candidate.selected),
    requiresReview: relevant.length > 0 && !autoSelectId
  };
}
