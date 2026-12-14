import test from "node:test";
import assert from "node:assert/strict";
import { buildPremisesResults, evaluateEvidence, applyAutomaticPremisesSelection } from "../src/matching/evidence.js";
import { extractChargeProperties } from "../src/matching/charge-properties.js";
import { simplifyCompanyName } from "../src/integrations/fsa.js";
import { trackedFetch, createRequestLog } from "../src/integrations/request.js";
import { describeSicCodes, compareBusinessActivity } from "../src/matching/activity.js";

test("simplifies legal company name for FSA search without losing distinctive words", () => {
  assert.equal(simplifyCompanyName("TEUCHTERS (EDINBURGH) LIMITED"), "TEUCHTERS");
  assert.equal(simplifyCompanyName("Example Trading Ltd"), "Example Trading");
});

test("Teuchters establishments receive historical charge evidence without numerical scores", () => {
  const company = {
    company_name: "TEUCHTERS (EDINBURGH) LIMITED",
    registered_office_address: {
      address_line_1: "North Charlotte Street",
      premises: "1",
      locality: "Edinburgh",
      postal_code: "EH2 4HR"
    }
  };
  const charges = { items: [
    {
      charge_number: "0004",
      created_on: "2019-04-09",
      status: "outstanding",
      particulars: { description: "All and whole the subjects known as and forming (first) 1A dock place, edinburgh, (second) 1C dock place, edinburgh, MID64064." }
    },
    {
      charge_number: "0002",
      created_on: "2019-04-09",
      status: "outstanding",
      particulars: { description: "All and whole the subjects known as and forming 26 william street, edinburgh, MID207675." }
    }
  ] };
  const records = [
    { FHRSID: 1391268, BusinessName: "Teuchters Landing", AddressLine1: "1C Dock Place", AddressLine2: "Edinburgh", PostCode: "EH6 6LU" },
    { FHRSID: 127360, BusinessName: "Teuchters & Room In the West End", AddressLine1: "26 William Street", AddressLine2: "Edinburgh", PostCode: "EH3 7NH" },
    { FHRSID: 1918447, BusinessName: "Teachers To You Ltd", AddressLine1: "", PostCode: "B90" }
  ];

  const results = buildPremisesResults(company, charges, records);
  assert.equal(results[0].match.assessmentKey, "potential_association");
  assert.ok(results[0].match.evidence.some((item) => item.label.includes("charge 0004")));
  assert.ok(results[1].match.evidence.some((item) => item.label.includes("charge 0002")));
  const falsePositive = results.find((item) => item.establishment.BusinessName === "Teachers To You Ltd");
  assert.equal(falsePositive.match.assessmentKey, "no_direct_link");
  assert.equal("score" in results[0].match, false);
});

test("registered office requires matching address and postcode", () => {
  const company = {
    company_name: "SGEE LIMITED",
    registered_office_address: {
      address_line_1: "9 Albert Place",
      locality: "Edinburgh",
      postal_code: "EH7 5HN"
    }
  };
  const exact = evaluateEvidence(company, { items: [] }, {
    BusinessName: "Mirin",
    AddressLine1: "9 Albert Place",
    AddressLine2: "Edinburgh",
    PostCode: "EH7 5HN"
  });
  assert.equal(exact.assessmentKey, "potential_association");
  assert.ok(exact.evidence.some((item) => item.type === "registered_office"));

  const postcodeOnly = evaluateEvidence(company, { items: [] }, {
    BusinessName: "Other venue",
    AddressLine1: "7 Albert Place",
    AddressLine2: "Edinburgh",
    PostCode: "EH7 5HN"
  });
  assert.equal(postcodeOnly.assessmentKey, "limited_evidence");
});

test("name similarity and charge evidence are reported separately", () => {
  const company = { company_name: "TEUCHTERS LIMITED", registered_office_address: {} };
  const result = evaluateEvidence(company, { items: [{
    charge_number: "0004",
    created_on: "2019-04-09",
    particulars: { description: "All and whole the subjects known as and forming 1C dock place, edinburgh." }
  }] }, {
    BusinessName: "Teuchters Landing",
    AddressLine1: "1C Dock Place",
    AddressLine2: "Edinburgh",
    PostCode: "EH6 6LU"
  });
  assert.equal(result.assessmentKey, "potential_association");
  assert.ok(result.evidence.some((item) => item.type === "charge_property"));
  assert.ok(result.evidence.some((item) => item.type === "name_similarity"));
});

test("extracts multiple Scottish property addresses from one charge", () => {
  const result = extractChargeProperties({ items: [{
    charge_number: "0004",
    created_on: "2019-04-09",
    status: "outstanding",
    particulars: { description: "All and whole the subjects known as and forming (first) 1A dock place, edinburgh, (second) 1C dock place, edinburgh, MID64064." }
  }] });
  assert.deepEqual(result.properties.map((property) => property.address), [
    "1A dock place, edinburgh",
    "1C dock place, edinburgh"
  ]);
  assert.equal(result.properties[0].sources[0].chargeNumber, "0004");
});

test("extracts flat-style and conventional numbered addresses", () => {
  const flat = extractChargeProperties({ items: [{
    charge_number: "0003",
    particulars: { description: "All and whole those subjects known as and forming 22/1 william street, edinburgh, MID81724." }
  }] });
  const conventional = extractChargeProperties({ items: [{
    charge_number: "0002",
    particulars: { description: "All and whole the subjects known as and forming 26 william street, edinburgh, MID207675." }
  }] });
  assert.equal(flat.properties[0].address, "22/1 william street, edinburgh");
  assert.equal(conventional.properties[0].address, "26 william street, edinburgh");
});

test("retains unrecognised charge descriptions for review and ignores empty descriptions", () => {
  const result = extractChargeProperties({ items: [
    { charge_number: "0001", created_on: "2019-03-28", particulars: { description: "Security over certain heritable property." } },
    { charge_number: "0002", particulars: { description: null } }
  ] });
  assert.equal(result.properties.length, 0);
  assert.equal(result.chargesForReview.length, 1);
  assert.equal(result.chargesForReview[0].chargeNumber, "0001");
});


test("request activity captures safe request metadata, timing, status and result count", async () => {
  const originalFetch = globalThis.fetch;
  const log = createRequestLog();
  globalThis.fetch = async () => new Response(JSON.stringify({
    establishments: [{ FHRSID: 1 }, { FHRSID: 2 }]
  }), { status: 200, headers: { "Content-Type": "application/json" } });

  try {
    await trackedFetch({
      url: "https://api.ratings.food.gov.uk/Establishments?name=TEUCHTERS&pageNumber=1",
      source: "Food Standards Agency",
      operation: "Establishment search",
      headers: { Accept: "application/json" },
      requestLog: log
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(log.requests.length, 1);
  assert.equal(log.requests[0].source, "Food Standards Agency");
  assert.equal(log.requests[0].status, 200);
  assert.equal(log.requests[0].resultCount, 2);
  assert.equal(log.requests[0].responseBody.establishments.length, 2);
  assert.equal(log.requests[0].parameters.name, "TEUCHTERS");
  assert.equal("headers" in log.requests[0], false);
  assert.equal(typeof log.requests[0].durationMs, "number");
});

test("transient upstream failures are retried and every attempt is logged", async () => {
  const originalFetch = globalThis.fetch;
  const log = createRequestLog();
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) return new Response(JSON.stringify({ error: "temporary failure" }), { status: 502 });
    return new Response(JSON.stringify({ items: [{ company_number: "SC123456" }] }), { status: 200 });
  };
  try {
    const result = await trackedFetch({
      url: "https://api.company-information.service.gov.uk/search/companies?q=Socius",
      source: "Companies House",
      operation: "Company search",
      headers: { Accept: "application/json" },
      requestLog: log
    });
    assert.equal(result.items.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls, 2);
  assert.equal(log.requests.length, 2);
  assert.equal(log.requests[0].status, 502);
  assert.equal(log.requests[0].attempt, 1);
  assert.equal(log.requests[1].status, 200);
  assert.equal(log.requests[1].attempt, 2);
});

test("non-transient upstream failures are not retried", async () => {
  const originalFetch = globalThis.fetch;
  const log = createRequestLog();
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ error: "unauthorised" }), { status: 401 });
  };
  try {
    await assert.rejects(() => trackedFetch({
      url: "https://api.company-information.service.gov.uk/search/companies?q=Socius",
      source: "Companies House",
      operation: "Company search",
      headers: { Accept: "application/json" },
      requestLog: log
    }), /HTTP 401/);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls, 1);
  assert.equal(log.requests.length, 1);
});

test("postcode-only candidates are diagnostic and excluded from relevant business results", () => {
  const company = {
    company_name: "SGEE LIMITED",
    registered_office_address: {
      address_line_1: "9 Albert Place",
      locality: "Edinburgh",
      postal_code: "EH7 5HN"
    }
  };
  const candidates = buildPremisesResults(company, { items: [] }, [
    { FHRSID: 1, BusinessName: "Mirin", AddressLine1: "9 Albert Place", AddressLine2: "Edinburgh", PostCode: "EH7 5HN" },
    { FHRSID: 2, BusinessName: "Unrelated cafe", AddressLine1: "7 Albert Place", AddressLine2: "Edinburgh", PostCode: "EH7 5HN" },
    { FHRSID: 3, BusinessName: "Another unrelated cafe", AddressLine1: "2 Different Road", AddressLine2: "Edinburgh", PostCode: "EH7 5HN" }
  ]);
  assert.equal(candidates.filter((item) => item.match.relevant).length, 1);
  assert.equal(candidates[0].match.assessmentKey, "potential_association");
  assert.equal(candidates.find((item) => item.establishment.FHRSID === 2).match.relevant, false);
  assert.equal(candidates.find((item) => item.establishment.FHRSID === 3).match.relevant, false);
});

test("registered-office postcode is searched only as a fallback after no meaningful name or charge match", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    calls.push(Object.fromEntries(parsed.searchParams.entries()));
    const isFallback = parsed.searchParams.get("address") === "EH7 5HN";
    return new Response(JSON.stringify({
      meta: { totalCount: isFallback ? 1 : 0, totalPages: 1, pageSize: 5000 },
      establishments: isFallback ? [{ FHRSID: 99, BusinessName: "Mirin", AddressLine1: "9 Albert Place", PostCode: "EH7 5HN" }] : []
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const { searchFsa } = await import("../src/integrations/fsa.js");
    const result = await searchFsa({
      name: "SGEE LIMITED",
      registeredOfficePostcode: "EH7 5HN",
      requestLog: createRequestLog()
    });
    assert.equal(result.registeredOfficePostcodeFallbackUsed, true);
    assert.equal(result.establishments.length, 1);
    assert.equal(result.searches.at(-1).type, "registered_office_postcode_fallback");
    assert.equal(calls.at(-1).address, "EH7 5HN");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("an exact registered-office candidate prevents an unnecessary postcode fallback", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    calls.push(Object.fromEntries(parsed.searchParams.entries()));
    const isNameSearch = parsed.searchParams.has("name");
    return new Response(JSON.stringify({
      meta: { totalCount: isNameSearch ? 1 : 0, totalPages: 1, pageSize: 5000 },
      establishments: isNameSearch ? [{
        FHRSID: 100,
        BusinessName: "Mirin",
        AddressLine1: "9 Albert Place",
        AddressLine2: "Edinburgh",
        PostCode: "EH7 5HN"
      }] : []
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const { searchFsa } = await import("../src/integrations/fsa.js");
    const result = await searchFsa({
      name: "SGEE LIMITED",
      registeredOfficePostcode: "EH7 5HN",
      registeredOfficeAddress: {
        address_line_1: "9 Albert Place",
        locality: "Edinburgh",
        postal_code: "EH7 5HN"
      },
      requestLog: createRequestLog()
    });
    assert.equal(result.registeredOfficePostcodeFallbackUsed, false);
    assert.equal(calls.length, 1);
    assert.equal(result.establishments.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("name similarity alone is not enough to make an FSA candidate relevant", () => {
  const company = { company_name: "SGEE LIMITED", registered_office_address: {
    address_line_1: "9 Albert Place", locality: "Edinburgh", postal_code: "EH7 5HN"
  }};
  const candidate = evaluateEvidence(company, { items: [] }, {
    BusinessName: "St Mirins Out School Club",
    AddressLine1: "School Road",
    AddressLine2: "Glasgow",
    PostCode: "G21 4XX"
  }, { tradingName: "Mirin" });
  assert.equal(candidate.relevant, false);
  assert.equal(candidate.assessmentKey, "no_direct_link");
  assert.equal(candidate.evidence.some((item) => item.type === "name_similarity"), false);
});

test("SIC codes are accompanied by descriptions and food-service classification differences are flagged", () => {
  const sic = describeSicCodes(["56101", "56103", "99999"]);
  assert.equal(sic[0].description, "Licensed restaurants");
  assert.equal(sic[1].description, "Take-away food shops and mobile food stands");
  assert.match(sic[2].description, /not available/);
  const discrepancy = compareBusinessActivity(["56101"], "Takeaway/sandwich shop");
  assert.equal(discrepancy.type, "business_activity_difference");
  assert.equal(discrepancy.severity, "review");
  assert.equal(compareBusinessActivity(["56101"], "Restaurant/Cafe/Canteen"), null);
});


test("automatically selects only one sole, sufficiently supported premises candidate", () => {
  const one = [{ establishment: { FHRSID: 10 }, match: { relevant: true, assessmentKey: "potential_association", autoSelectable: true } }];
  const result = applyAutomaticPremisesSelection(one);
  assert.equal(result.selected.length, 1);
  assert.equal(result.candidates[0].selected, true);
  assert.equal(result.requiresReview, false);

  const ambiguous = [
    { establishment: { FHRSID: 10 }, match: { relevant: true, assessmentKey: "potential_association", autoSelectable: true } },
    { establishment: { FHRSID: 11 }, match: { relevant: true, assessmentKey: "potential_association", autoSelectable: true } }
  ];
  const ambiguousResult = applyAutomaticPremisesSelection(ambiguous);
  assert.equal(ambiguousResult.selected.length, 0);
  assert.equal(ambiguousResult.requiresReview, true);
});


test("company check enriches SIC descriptions, flags activity differences and auto-selects a sole supported premises", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "api.company-information.service.gov.uk") {
      if (parsed.pathname.endsWith("/charges")) {
        return new Response(JSON.stringify({ total_count: 0, items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({
        company_number: "SC653426",
        company_name: "SGEE LIMITED",
        company_status: "active",
        type: "ltd",
        date_of_creation: "2020-01-01",
        registered_office_address: {
          address_line_1: "9 Albert Place",
          locality: "Edinburgh",
          postal_code: "EH7 5HN"
        },
        sic_codes: ["56101"]
      }), { status: 200 });
    }
    if (parsed.hostname === "api.ratings.food.gov.uk") {
      return new Response(JSON.stringify({
        meta: { totalCount: 1, totalPages: 1, pageSize: 5000 },
        establishments: [{
          FHRSID: 7002,
          BusinessName: "Mirin",
          AddressLine1: "9 Albert Place",
          AddressLine2: "Edinburgh",
          PostCode: "EH7 5HN",
          BusinessType: "Takeaway/sandwich shop",
          SchemeType: "FHIS",
          RatingValue: "Pass"
        }]
      }), { status: 200 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
  try {
    const worker = (await import("../src/index.js")).default;
    const response = await worker.fetch(
      new Request("https://premises-checker.test/api/check?companyNumber=SC653426&tradingName=Mirin&postcode=EH7%205HN"),
      { COMPANIES_HOUSE_API_KEY: "test-key", ASSETS: { fetch: async () => new Response("not found", { status: 404 }) } }
    );
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.sicCodeDetails[0].description, "Licensed restaurants");
    assert.equal(data.selectedPremises.length, 1);
    assert.equal(data.enrichedBusiness.fsaEstablishments.length, 1);
    assert.equal(data.discrepancies.length, 1);
    assert.equal(data.enrichedBusiness.discrepancies[0].fsa, "Takeaway/sandwich shop");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("normalises harmless registered-office address differences such as a leading The", () => {
  const company = {
    company_name: "MARTIN WISHART LIMITED",
    registered_office_address: {
      address_line_1: "54 The Shore",
      locality: "Edinburgh",
      postal_code: "EH6 6RA"
    }
  };
  const match = evaluateEvidence(company, { items: [] }, {
    BusinessName: "Martin Wishart",
    AddressLine1: "54 Shore",
    AddressLine2: "Edinburgh",
    PostCode: "EH6 6RA"
  });
  assert.equal(match.assessmentKey, "potential_association");
  assert.equal(match.relevant, true);
  assert.equal(match.autoSelectable, true);
  assert.ok(match.evidence.some((item) => item.type === "registered_office"));
});

test("matching street address with a postcode conflict is retained for human review, not auto-selected", () => {
  const company = {
    company_name: "SOCIUS DINING LTD",
    registered_office_address: {
      address_line_1: "Socius, 11 Foundry Place",
      locality: "Burnham Market",
      region: "King's Lynn",
      postal_code: "PE31 8LG"
    }
  };
  const match = evaluateEvidence(company, { items: [] }, {
    BusinessName: "Socius Dining Ltd",
    AddressLine1: "11 Foundry Place",
    AddressLine2: "Burnham Market",
    AddressLine3: "Norfolk",
    PostCode: "PE31 8HG"
  });

  assert.equal(match.assessmentKey, "potential_association");
  assert.equal(match.relevant, true);
  assert.equal(match.autoSelectable, false);
  assert.ok(match.evidence.some((item) =>
    item.type === "address_comparison" && item.label.includes("postcode differs")
  ));
  const selection = applyAutomaticPremisesSelection([{
    establishment: { FHRSID: 12345 }, match
  }]);
  assert.equal(selection.selected.length, 0);
  assert.equal(selection.requiresReview, true);
});

test("registered-office address normalisation still rejects a different building number", () => {
  const company = {
    company_name: "MARTIN WISHART LIMITED",
    registered_office_address: {
      address_line_1: "54 The Shore",
      locality: "Edinburgh",
      postal_code: "EH6 6RA"
    }
  };
  const match = evaluateEvidence(company, { items: [] }, {
    BusinessName: "Martin Wishart",
    AddressLine1: "56 Shore",
    AddressLine2: "Edinburgh",
    PostCode: "EH6 6RA"
  });
  assert.equal(match.relevant, false);
  assert.equal(match.assessmentKey, "limited_evidence");
});

test("generic business descriptors do not count as distinctive name evidence", () => {
  const company = {
    company_name: "THE KITCHIN RESTAURANT LIMITED",
    registered_office_address: { address_line_1: "78 Commercial Street", locality: "Edinburgh", postal_code: "EH6 6LX" }
  };
  const match = evaluateEvidence(company, { items: [] }, {
    BusinessName: "Coventry Restaurant",
    AddressLine1: "1 High Street",
    AddressLine2: "Coventry",
    PostCode: "CV1 1AA"
  });
  assert.equal(match.relevant, false);
  assert.equal(match.evidence.some((item) => item.type === "name_similarity"), false);
});

test("charge evidence requires a comparable numbered street address and compatible locality", () => {
  const company = { company_name: "THE KITCHIN LIMITED", registered_office_address: {} };
  const charges = { items: [{
    charge_number: "0001",
    particulars: { description: "All and whole the subjects known as and forming 26 William Street, Edinburgh, MID12345." }
  }] };
  const unrelated = evaluateEvidence(company, charges, {
    BusinessName: "Coventry Restaurant",
    AddressLine1: "26 William Street",
    AddressLine2: "Coventry",
    PostCode: "CV1 1AA"
  });
  assert.equal(unrelated.relevant, false);
  assert.equal(unrelated.evidence.some((item) => item.type === "charge_property"), false);

  const genuine = evaluateEvidence(company, charges, {
    BusinessName: "The Kitchin",
    AddressLine1: "26 William Street",
    AddressLine2: "Edinburgh",
    PostCode: "EH3 7NH"
  });
  assert.equal(genuine.relevant, true);
  assert.ok(genuine.evidence.some((item) => item.type === "charge_property"));
});

test("a weak or supporting-only candidate is never automatically selected", () => {
  const candidate = {
    establishment: { FHRSID: 12 },
    match: { relevant: true, assessmentKey: "potential_association", autoSelectable: false }
  };
  const result = applyAutomaticPremisesSelection([candidate]);
  assert.equal(result.selected.length, 0);
  assert.equal(candidate.selected, false);
  assert.equal(result.requiresReview, true);
});

test("distinctive name similarity still remains supporting-only when the candidate is in another city", () => {
  const company = {
    company_name: "THE KITCHIN LIMITED",
    registered_office_address: {
      address_line_1: "78 Commercial Street",
      locality: "Edinburgh",
      postal_code: "EH6 6LX"
    }
  };
  const match = evaluateEvidence(company, { items: [] }, {
    BusinessName: "The Kitchin Restaurant",
    AddressLine1: "10 High Street",
    AddressLine2: "Coventry",
    PostCode: "CV1 1AA"
  });
  assert.equal(match.relevant, false);
  assert.equal(match.autoSelectable, false);
  assert.equal(match.assessmentKey, "limited_evidence");
  assert.ok(match.evidence.some((item) => item.type === "name_similarity"));
});
