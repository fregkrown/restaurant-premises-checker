
const STREET_TYPES = [
  "street", "st", "road", "rd", "place", "lane", "ln",
  "avenue", "ave", "crescent", "terrace", "close", "drive",
  "way", "square", "court", "gardens", "parade", "quay",
  "mews", "grove", "row", "walk", "park", "boulevard",
  "esplanade", "hill", "rise", "view", "brae"
].join("|");

const ADDRESS_PATTERN = new RegExp(
  String.raw`(?<![A-Za-z0-9])(?<streetAddress>\d+[A-Za-z]?(?:\s*[-/]\s*\d+[A-Za-z]?)?(?:\s+[A-Za-z][A-Za-z'.-]*){0,5}\s+(?:${STREET_TYPES}))(?<locality>\s*,\s*[A-Za-z][A-Za-z' -]{1,35})?`,
  "gi"
);

function normaliseAddress(value) {
  return value
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\s*([/-])\s*/g, "$1")
    .replace(/[,.]/g, "")
    .trim();
}

export function extractChargeProperties(charges) {
  const propertiesByAddress = new Map();
  const chargesForReview = [];

  for (const charge of charges?.items ?? []) {
    const description = charge.particulars?.description?.trim() ?? "";

    if (!description) {
      continue;
    }

    const matches = [...description.matchAll(ADDRESS_PATTERN)];

    if (matches.length === 0) {
      chargesForReview.push({
        chargeNumber: charge.charge_number ?? null,
        createdOn: charge.created_on ?? null,
        description,
        reason: "No recognisable property address could be extracted."
      });
      continue;
    }

    for (const match of matches) {
      const streetAddress = match.groups.streetAddress
        .replace(/\s+/g, " ")
        .trim();

      const locality = match.groups.locality
        ?.replace(/^,\s*/, "")
        .trim() ?? "";

      const address = [streetAddress, locality].filter(Boolean).join(", ");
      const key = normaliseAddress(address);

      if (!propertiesByAddress.has(key)) {
        propertiesByAddress.set(key, {
          address,
          streetAddress,
          locality: locality || null,
          sources: []
        });
      }

      propertiesByAddress.get(key).sources.push({
        chargeNumber: charge.charge_number ?? null,
        createdOn: charge.created_on ?? null,
        status: charge.status ?? null,
        description,
        matchedText: match[0].trim()
      });
    }
  }

  return {
    properties: [...propertiesByAddress.values()],
    chargesForReview
  };
}
